import { preferenceDefaults } from '../../src/shared/preferences.js';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_BOOK_BRIEF, readBookBriefLaunchChoice, type BookBriefFields, type BookBriefPin, type BookBriefProjection } from '../../src/shared/protocol/book-brief.js';
import { createBookBrief, createRunBrief, type BookBriefOptions } from '../../src/renderer/book-brief.js';
import { mountReviewWorkspace, type MountReviewWorkspaceOptions } from '../../src/renderer/review-workspace.js';
import { DEFAULT_QUICK_ACTIONS } from '../../src/shared/preferences.js';
import { BOOK_BRIEF_OUTBOUND_CATEGORY, carriesBookBrief, composeBookBrief, withBookBrief } from '../../src/service/book-brief-contract.js';
import { liveKindAdmission, liveKindContractCategories, liveKindRule } from '../../src/service/analysis/live-kind-admission.js';
import type { AnalysisKindDefinition } from '../../src/service/analysis/kind-definition.js';
import { withEditorialMemoryDefinition } from '../../src/service/learning/editorial-memory.js';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { reviewCategoryContractInput, reviewCategoryEntry } from '../../src/service/review/category-configuration.js';
import { reviewCategoryKindDefinition } from '../../src/service/review/review-category-kind.js';
import { ProtocolError, decodeRequest } from '../../src/service/request-frames.js';
import type { ReviewWorkspaceProjection } from '../../src/shared/protocol.js';
import { installMiniDom, miniDocument, MiniElement } from '../support/mini-dom.js';

// 本书编辑简报 (Issue #1872): the closed frames, the contract a request may be admitted under, and what the editor can do on screen.

const BOOK = '11111111-1111-4111-8111-111111111111';
const BRIEF: BookBriefFields = { genre: '历史小说、书信体', period: { background: '民国初年江南', scale: 'original' }, protectedStyle: '保留方言对白', stage: null, people: [] };
const encoder = new TextEncoder();
const decode = (op: string, input: unknown) => decodeRequest(encoder.encode(JSON.stringify({ id: randomUUID(), op, input })));

describe('the frames', () => {
  it('takes exactly the five fields and one launch’s three, and no purpose, people or extra key beside them', () => {
    const save = { bookId: BOOK, expectedVersion: 0, fields: { ...BRIEF, stage: 'structure', people: [{ field: 'authors', name: '周一' }] } };
    expect(decode('updateBookBrief', save).input).toEqual(save);
    expect(decode('inspectBookBrief', { bookId: BOOK, reviewRunId: null }).input).toEqual({ bookId: BOOK, reviewRunId: null });
    const { stage: _stage, ...four } = BRIEF;
    for (const fields of [{ ...BRIEF, purpose: '终校核红' }, four, { ...BRIEF, genre: '' }, { ...BRIEF, genre: '字'.repeat(61) }, { ...BRIEF, protectedStyle: '一行\n二行' },
      { ...BRIEF, period: { background: null, scale: 'modern' } }, { ...BRIEF, stage: 'delivery' }, { ...BRIEF, people: [{ field: 'related', name: '周一' }] },
      { ...BRIEF, people: [{ field: 'authors', name: '周一' }, { field: 'authors', name: '周一' }] }]) {
      expect(() => decode('updateBookBrief', { ...save, fields }), JSON.stringify(fields)).toThrow(ProtocolError);
    }
    const launch = { bookId: BOOK, clientCommandId: randomUUID(), categoryIds: ['typos-and-usage'], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } };
    const brief = { expectedVersion: 2, onlyThisRun: { period: { background: null, scale: 'light' } } };
    expect(decode('launchReviewRun', { ...launch, brief }).input).toEqual({ ...launch, brief });
    expect(() => decode('prepareReviewRun', { bookId: BOOK, categoryIds: launch.categoryIds, scope: launch.scope, brief })).toThrow(ProtocolError);
    for (const refused of [{}, { expectedVersion: -1 }, { expectedVersion: 1, onlyThisRun: {} }, { expectedVersion: 1, onlyThisRun: { stage: 'proof' } },
      { expectedVersion: 1, onlyThisRun: { people: [] } }, { expectedVersion: 1, purpose: 'x' }]) {
      expect(readBookBriefLaunchChoice(refused), JSON.stringify(refused)).toBeNull();
      expect(() => decode('launchReviewRun', { ...launch, brief: refused })).toThrow(ProtocolError);
    }
  });
});

describe('the contract a request is admitted under', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const binding = { ...ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find((entry) => entry.route === 'opencode-go')!, credentialReference: randomUUID() };
  const policy = resolveSourceCheckoutLaunchPolicySync(root, 'ordinary-production', binding);
  const base = reviewCategoryKindDefinition(reviewCategoryContractInput(reviewCategoryEntry('style-and-format')!), 2);
  const pin = (fields: BookBriefFields): BookBriefPin => ({ schema: 'ai7.book-brief-pin/1', bookId: BOOK, versionId: null, version: 1, digest: null, fields, onlyThisRun: [] });
  const admitted = (definition: AnalysisKindDefinition) => liveKindAdmission(policy, definition, binding);

  it('admits the frozen brief over the kind’s own contract and refuses words that are not the pinned ones', () => {
    const envelope = composeBookBrief(pin(BRIEF));
    const briefed = withBookBrief(base, envelope);
    expect(admitted(base)).not.toBeNull();
    expect(admitted(briefed)).not.toBeNull();
    expect(liveKindContractCategories(base.kind, briefed)).toContain(BOOK_BRIEF_OUTBOUND_CATEGORY);
    // Output shape is the kind's, so an earlier result stays readable; the contract and each request's identity are not.
    expect([briefed.schemaDigest === base.schemaDigest, briefed.promptContractDigest === base.promptContractDigest]).toEqual([true, false]);
    expect(briefed.requestDigest(1, 'a'.repeat(64))).not.toBe(base.requestDigest(1, 'a'.repeat(64)));
    const tampered = withBookBrief(base, envelope);
    Object.assign(tampered, { systemPrompt: briefed.systemPrompt.replace('原貌保留', '当代标准') });
    expect(admitted(tampered)).toBeNull();
    const memory = withEditorialMemoryDefinition(briefed, { schema: 'ai7.editorial-memory-envelope/1', block: '『偏好』', lines: [{ versionId: randomUUID(), ordinal: 1, lineIndex: 0,
      bookId: null, categoryId: 'style-and-format', active: true, confidence: 0, recordedAt: '2026-12-15T00:00:00.000Z', text: '统一连接词' }] });
    expect(admitted(memory)).not.toBeNull();
    expect(memory.systemPrompt.indexOf('『本书编辑简报』')).toBeLessThan(memory.systemPrompt.indexOf('『偏好』'));
  });

  it('carries the brief only where the rule names its category, and only to review kinds', () => {
    const rule = liveKindRule(policy, base.kind)!;
    expect(carriesBookBrief(policy, base.kind, rule)).toBe(true);
    expect(carriesBookBrief(policy, base.kind, { outboundDataCategories: ['public-or-synthetic'] })).toBe(false);
    expect(carriesBookBrief(policy, 'writing', rule)).toBe(false);
    expect(carriesBookBrief(resolveSourceCheckoutLaunchPolicySync(root), base.kind, rule)).toBe(false);
  });

  it('writes 未定 as a limit rather than a default, and keeps names and stage out', () => {
    const { block } = composeBookBrief(pin({ ...EMPTY_BOOK_BRIEF, stage: 'proof', people: [{ field: 'authors', name: '合成作者周一' }] }));
    expect(block).toContain('年代与语体尺度：未定');
    expect(block).toContain('不得把旧时用语、方言或异形写法改成当代标准');
    expect(block).toContain('不得当作整本豁免');
    expect(block).not.toMatch(/周一|校样|当前阶段/u);
  });
});

// ---- On screen ------------------------------------------------------------------------------------------------------------

vi.mock('../../src/renderer/action-defaults.js', () => ({
  readActionDefaults: async () => ({ ...DEFAULT_QUICK_ACTIONS, reviewCategories: ['typos-and-usage'] }), rememberActionDefaults: async () => undefined,
  readEvidenceAssuranceLevel: async () => 'standard', rememberEvidenceAssuranceLevel: async () => undefined,
}));

const flush = async (): Promise<void> => { for (let count = 0; count < 25; count += 1) await Promise.resolve(); };
let restoreDom: () => void;
beforeEach(() => {
  restoreDom = installMiniDom();
  vi.stubGlobal('window', { setTimeout, clearTimeout, getSelection: () => null, addEventListener: () => undefined, removeEventListener: () => undefined, ai7: { getPreferences: async () => ({ values: preferenceDefaults(), notice: null }) } });
  Object.defineProperty(MiniElement.prototype, 'options', { configurable: true, get(this: MiniElement) { return this.querySelectorAll('option'); } });
  vi.stubGlobal('Option', class extends MiniElement { constructor(text: string, value: string) { super('option'); this.textContent = text; this.value = value; } });
  Object.defineProperty(MiniElement.prototype, 'replaceWith', { configurable: true, value(this: MiniElement, node: MiniElement) {
    const parent = this.parentElement;
    if (parent !== null) parent.replaceChildren(...parent.children.map((child) => child === this ? node : child));
  } });
});
afterEach(() => {
  Reflect.deleteProperty(MiniElement.prototype, 'options');
  Reflect.deleteProperty(MiniElement.prototype, 'replaceWith');
  restoreDom();
  vi.unstubAllGlobals();
});

function service(fields: BookBriefFields = BRIEF, version = 1) {
  const state = { brief: { bookId: BOOK, version, recordedAt: null, fields, offeredPeople: [{ field: 'authors', name: '周一' }] } as BookBriefProjection };
  const inspectBookBrief = vi.fn(async () => ({ brief: state.brief, run: null }));
  const updateBookBrief = vi.fn(async (input: { expectedVersion: number; fields: BookBriefFields }) => {
    if (input.expectedVersion !== state.brief.version) throw new Error('这本书的简报在查看后有了新版本，请看过再保存。');
    state.brief = { ...state.brief, version: state.brief.version + 1, fields: input.fields };
    return { outcome: 'recorded' as const, completionLabel: '编辑简报已保存，下次启动生效' as const, brief: state.brief };
  });
  return { state, inspectBookBrief, updateBookBrief };
}
async function mounted(mode: BookBriefOptions['mode'], calls = service()) {
  const changed = vi.fn(), setStatus = vi.fn();
  const view = createBookBrief({ bookId: BOOK, mode, api: calls as unknown as BookBriefOptions['api'], setStatus, errorMessage: (error) => (error as Error).message, changed });
  const element = view.element as unknown as MiniElement;
  miniDocument.body.append(element);
  await flush();
  const find = (selector: string): MiniElement => element.querySelector(selector)!;
  const press = async (action: string): Promise<void> => { find(`[data-brief-action="${action}"]`).click(); await flush(); };
  const type = (name: string, value: string): void => {
    const control = find(`[data-brief-input="${name}"]`);
    control.value = value;
    control.dispatchEvent({ type: control.tagName === 'SELECT' ? 'change' : 'input', bubbles: true });
  };
  return { view, element, find, press, type, changed, setStatus, ...calls };
}

describe('the five fields on a Book’s 工作概览', () => {
  it('shows 未定 for what was never filled, saves what was typed against the version read, and shows what came back', async () => {
    const { find, press, type, updateBookBrief, setStatus } = await mounted('book', service(EMPTY_BOOK_BRIEF, 0));
    expect(['genre', 'period', 'protectedStyle', 'stage', 'people'].map((field) => find(`[data-brief-field="${field}"]`).textContent)).toEqual(['未定', '未定', '未定', '未定', '未关联']);
    await press('edit');
    type('genre', '历史小说、书信体');
    type('background', '民国初年江南');
    type('scale', 'original');
    type('stage', 'structure');
    const person = find('[data-brief-person="authors:周一"]');
    person.checked = true;
    person.dispatchEvent({ type: 'change', bubbles: true });
    await press('save');
    expect(updateBookBrief).toHaveBeenCalledExactlyOnceWith({ bookId: BOOK, expectedVersion: 0, fields: { genre: '历史小说、书信体',
      period: { background: '民国初年江南', scale: 'original' }, protectedStyle: null, stage: 'structure', people: [{ field: 'authors', name: '周一' }] } });
    expect(find('[data-brief-field="period"]').textContent).toBe('民国初年江南 · 原貌保留');
    expect(setStatus).toHaveBeenLastCalledWith('编辑简报已保存，下次启动生效', 'success');
  });

  it('keeps what was typed when another save came first, and cannot save what is too long', async () => {
    const { find, press, type, state, updateBookBrief } = await mounted('book');
    await press('edit');
    type('protectedStyle', '字'.repeat(201));
    expect(find('[data-brief-action="save"]').disabled).toBe(true);
    type('protectedStyle', '保留有意断句');
    state.brief = { ...state.brief, version: 5 };
    await press('save');
    expect(updateBookBrief).toHaveBeenCalledOnce();
    expect(find('[role="alert"]').textContent).toContain('有了新版本');
    expect(find('[data-brief-input="protectedStyle"]').value).toBe('保留有意断句');
  });
});

describe('the launch form’s brief', () => {
  it('sets a scale for this review alone, says so, saves nothing, and drops it again', async () => {
    const { view, element, press, type, changed, updateBookBrief } = await mounted('launch');
    expect(view.launchChoice()).toEqual({ expectedVersion: 1 });
    await press('edit');
    expect(view.blocker()).toContain('未保存的修改');
    type('scale', 'light');
    await press('only-this-run');
    expect(view.blocker()).toBeNull();
    expect(view.launchChoice()).toEqual({ expectedVersion: 1, onlyThisRun: { period: { background: '民国初年江南', scale: 'light' } } });
    expect(element.textContent).toContain('民国初年江南 · 轻度规范（只用于这一次）');
    await press('drop-only-this-run');
    expect(view.launchChoice()).toEqual({ expectedVersion: 1 });
    expect(changed).toHaveBeenCalledTimes(2);
    expect(updateBookBrief).not.toHaveBeenCalled();
  });

  it('names the conflict and the check that reads no brief before anything starts', async () => {
    const { view, element } = await mounted('launch');
    view.showCategories([{ categoryId: 'typos-and-usage', label: '错别字与规范用语' }]);
    expect(element.querySelector('[data-brief-notice="conflict"]')!.textContent).toContain('以原貌保留为准');
    view.showCategories([{ categoryId: 'local-text-check', label: '本地文字检查' }]);
    expect(element.querySelector('[data-brief-notice="conflict"]')).toBeNull();
    expect(element.querySelector('[data-brief-notice="not-carried"]')!.textContent).toContain('「本地文字检查」在本机按规则比对，不读取简报');
  });

  it('reads one Run’s own brief back beside the Book’s later version, and an earlier Run’s as having none', async () => {
    const use = { version: 1, fields: BRIEF, onlyThisRun: [], categories: [{ categoryId: 'typos-and-usage', label: '错别字与规范用语', carried: true, reason: null }], notices: [] };
    for (const [run, expected] of [[use, /第 1 版；本书简报现在是第 3 版，不影响这次结果.*携带了简报的检查：错别字与规范用语/u], [null, /还没有编辑简报/u]] as const) {
      const inspectBookBrief = vi.fn(async () => ({ brief: { ...service().state.brief, version: 3 }, run: { reviewRunId: 'run', use: run } }));
      const fold = createRunBrief({ bookId: BOOK, reviewRunId: 'run', api: { inspectBookBrief } as never, errorMessage: (_error, fallback) => fallback }) as unknown as MiniElement;
      expect(inspectBookBrief).not.toHaveBeenCalled();
      fold.open = true;
      fold.dispatchEvent({ type: 'toggle' });
      await flush();
      expect(inspectBookBrief).toHaveBeenCalledExactlyOnceWith({ bookId: BOOK, reviewRunId: 'run' });
      expect(fold.textContent).toMatch(expected);
    }
  });

  it('starts a review with the version on screen, holds an unfinished edit back, and reads again after a newer save', async () => {
    const on = { available: true, unavailableReason: null };
    const typos = { categoryId: 'typos-and-usage', label: '错别字与规范用语', description: '说明。', output: 'change-suggestion', riskPointsOnly: false, batchApply: true, searchEngine: false, modelFree: false,
      materialReferencesAllowed: false, ...on, basis: { categoryId: 'typos-and-usage', executor: 'review-category-contract', searchEngine: false, guidelineDocuments: [], procedure: { title: '工序', version: '1' } },
      guidelineDocuments: [], procedure: { title: '工序', version: '1' }, scopes: { whole: on, chapters: on, changed: on, selection: on } };
    const ws = { bookId: BOOK, manuscript: { manuscriptId: 'm', branchId: 'b', revisionId: 'r', revisionLabel: 'Revision 1', journalSequence: 0, workingDigest: 'b'.repeat(64), totalBlocks: 1 },
      configuration: { schema: 'ai7.review/1', version: '1', digest: 'a'.repeat(64) }, categories: [typos], coverage: [],
      scopeOptions: { whole: on, changed: on, selection: on, chapters: { ...on, basis: 'outline', chapters: [] } }, scopeUnitCounts: { whole: 1, units: [{ startPosition: 0, endPosition: 1 }] },
      newReview: on, runsTruncated: false, runs: [], run: null, connectivity: 'online' } as unknown as ReviewWorkspaceProjection;
    const calls = service();
    const launchReviewRun = vi.fn(async (_input: { brief?: unknown }) => { throw Object.assign(new Error('这本书的简报在查看后有了新版本，请看过再启动；没有启动任务。'), { code: 'BOOK_BRIEF_CHANGED' }); });
    const unexpected = vi.fn(async () => { throw new Error('unexpected'); });
    const api = new Proxy({ ...calls, inspectReviewWorkspace: async () => ws, launchReviewRun, getModelServiceSettings: async () => ({ channels: [], roles: [], routeChoice: { routes: [] } }) }, { get: (target, key) => Reflect.get(target, key) ?? unexpected });
    const root = new MiniElement('main');
    miniDocument.body.append(root);
    const surface = mountReviewWorkspace({ root: root as unknown as HTMLElement, bookId: BOOK, bookTitle: '公开合成图书', focus: null, api: api as unknown as MountReviewWorkspaceOptions['api'], procedureId: null,
      awaitServiceJob: async (initial) => initial, technicalDetails: () => miniDocument.createElement('div') as unknown as HTMLElement, setStatus: Object.assign(vi.fn(), { settle: vi.fn() }),
      errorMessage: (error, fallback) => error instanceof Error ? error.message : fallback, errorCode: (error) => (error as { code?: string }).code ?? null, openManuscript: async () => undefined,
      goToText: async () => undefined, openPlan: () => undefined, openSearchSettings: () => undefined, planChanged: () => undefined });
    const press = async (selector: string): Promise<void> => { root.querySelector(selector)!.click(); await flush(); };
    try {
      surface.start(); await flush();
      await press('[data-review-action="new-review"]');
      expect(root.querySelector('.book-brief summary')!.textContent).toContain('历史小说、书信体 · 民国初年江南 · 原貌保留 · 保留方言对白');
      expect(root.textContent).not.toMatch(/初审提纲|逐章精编|终校核红/u);
      await press('[data-brief-action="edit"]');
      await press('[data-review-action="start"]');
      expect(launchReviewRun).not.toHaveBeenCalled();
      expect(root.querySelector('.review-sheet-problem')!.textContent).toContain('简报有未保存的修改');
      await press('[data-brief-action="cancel"]');
      calls.state.brief = { ...calls.state.brief, version: 2, fields: { ...BRIEF, genre: '科普随笔' } };
      await press('[data-review-action="start"]');
      expect(launchReviewRun.mock.calls[0]![0]).toMatchObject({ categoryIds: ['typos-and-usage'], brief: { expectedVersion: 1 } });
      // Nothing started; the newer brief is now what the form shows and what the next press starts under.
      expect(root.querySelector('.review-sheet-problem')!.textContent).toContain('没有启动任务');
      expect(root.querySelector('.book-brief summary')!.textContent).toContain('科普随笔');
      await press('[data-review-action="start"]');
      expect(launchReviewRun.mock.calls[1]![0]).toMatchObject({ brief: { expectedVersion: 2 } });
    } finally { surface.destroy(); }
  });
});
