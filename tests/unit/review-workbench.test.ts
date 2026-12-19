import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewLedgerProjection } from '../../src/shared/protocol/review-ledger.js';
import { setTechnicalLayerVisible, technicalLayerVisible } from '../../src/renderer/technical-layer.js';
import type { WorkbenchCommands } from '../../src/renderer/workbench/contract.js';
import { localMemory } from '../../src/renderer/workbench/memory.js';
import { mountNativeView } from '../../src/renderer/workbench/native-view.js';
import { installMiniDom, miniDocument, MiniElement } from '../support/mini-dom.js';
import { installPreactDom } from '../support/preact-dom.js';
import { bench, bridgeError, briefOf, judgmentOf, key, ledgerOf, manuscript, quotation, READY, RECEIPT, REQUIRED, runOf, settled, workspaceOf, type Bench, type BenchInput } from '../support/review-workbench.js';

// The review workbench on its real mount and store, over offline commands (Issue #1886). Both views answer the same cases: the
// native one is the way back from the component trial, so it may not behave differently.
let restore: () => void;
let standing: Bench[];
const initialLayer = technicalLayerVisible;
beforeEach(() => { restore = installMiniDom(); installPreactDom(); standing = []; });
afterEach(() => { for (const entry of standing) entry.surface.destroy(); setTechnicalLayerVisible(initialLayer); restore(); });

async function open(input: BenchInput = {}): Promise<Bench> {
  const made = bench(input);
  standing.push(made);
  made.surface.start();
  await settled();
  return made;
}
async function press(made: Bench, selector: string): Promise<void> { made.find(selector).click(); await settled(); }
const judged = (read: () => ReviewLedgerProjection, decide: NonNullable<WorkbenchCommands['ledger']>['decide'] = vi.fn(async () => ({ ledgerId: 'ledger-1', revision: 2, outcome: 'recorded' as const })), more: object = {}): BenchInput =>
  ({ review: () => workspaceOf({ run: runOf() }), commands: { ledger: { read: vi.fn(async () => read()), decide, ...more } } });

describe.each(['preact', 'native'] as const)('the commission in the %s view', (view) => {
  it('shows a safe retry after sync loss and never writes or starts from stale data', async () => {
    let failed = true;
    const decide = vi.fn();
    const made = await open({ view, ...judged(() => ({ ...ledgerOf([judgmentOf('one')]), syncPending: failed }), decide) });
    made.surface.openTab('comments');
    await settled();
    expect(made.find('[data-workbench-close]').textContent).toBe('关闭面板');
    await made.surface.store.decide('one', 'keep-here');
    expect(decide).not.toHaveBeenCalled();
    failed = false;
    await press(made, '[data-ledger-refresh]');
    expect(made.surface.store.canDecide()).toBe(true);
    expect(made.commands.start).not.toHaveBeenCalled();
    expect(made.commands.continueRun).not.toHaveBeenCalled();
    made.surface.destroy();
    made.surface.destroy();
  });
  it('refuses to resume an unsettled send and rejects an answer for a different run', async () => {
    const run = runOf({ state: 'partial', canContinue: true });
    const resume = vi.fn(async () => workspaceOf({ run: runOf({ reviewRunId: 'foreign' }) }));
    let blocked = true;
    const made = await open({ view, review: () => workspaceOf({ run }), commands: { continueRun: resume,
      ledger: { read: async () => ledgerOf([], { gaps: blocked ? [{ checkId: 'read-through', checkLabel: '通读', startPosition: 1, endPosition: 2, state: 'needs-verification', resume: 'reconcile-first', resumeLabel: '核实', reason: '请先核实', chapterTitles: [] }] : [] }), decide: vi.fn() } } });
    const store = made.surface.store;
    await store.continueRun();
    expect(resume).not.toHaveBeenCalled();
    blocked = false;
    await store.refresh();
    await store.continueRun();
    expect(resume).toHaveBeenCalledTimes(1);
    expect(store.get().full?.reviewRunId).toBe('run-1');
    expect(store.get().continuing).toBe(false);
    expect(store.get().readProblem).toContain('核实');
    await store.continueRun();
    expect(resume).toHaveBeenCalledTimes(1);
  });
  it('keeps a whole-book single check distinct from a full review in the lead, commission and progress', async () => {
    const run = runOf({ categories: runOf().categories.slice(1, 2), findingCounts: { ...runOf().findingCounts, pending: 8 } });
    const made = await open({ view, review: () => workspaceOf({ run }) });
    const scope = '已查全书 1 类、8 待看、尚未全面审阅';
    expect(made.find('[data-lead-line]').textContent).toBe(scope);
    await press(made, '[data-lead-action="complete-review"]');
    expect(made.find('[data-workbench-surface="commission"]').textContent).toContain(scope);
    made.surface.store.show('tasks', 'progress');
    await settled();
    expect(made.find('[data-workbench-surface="progress"]').textContent).toContain(scope);
    expect(made.commands.start).not.toHaveBeenCalled();
    expect(made.commands.continueRun).not.toHaveBeenCalled();
  });
  it('withdraws a plan while switching provider and shows each smart assignment before approval (#2013, #2014)', async () => {
    const tiers = { low: { modelConnectionId: 'connection', modelId: 'low-model', reasoningEffort: 'off' } };
    const previewStart = vi.fn(async () => ({ steps: [], scope: '全书', units: 3, reference: [], send: '合成', usage: '', adaptations: [],
      reviewAssignments: ['校对 · low-model · 外发全书 · 预计阅读 3 个范围'], startReceipt: RECEIPT }));
    const made = await open({ view, commands: { previewStart } });
    await press(made, '[data-lead-action="full-review"]');
    made.surface.store.setModelProblem('请为本次任务选择模型。');
    await settled();
    expect((made.find('[data-commission-action="start"]') as HTMLButtonElement).disabled).toBe(true);
    expect(await made.surface.store.start()).toBe(false);
    expect(made.commands.start).not.toHaveBeenCalled();
    made.surface.store.setExecution({}, false, async () => tiers);
    await settled();
    expect(made.text()).toContain('校对 · low-model · 外发全书');
    expect(previewStart).toHaveBeenLastCalledWith(expect.objectContaining({ reviewModelTiers: tiers }));
    await press(made, '[data-commission-action="start"]');
    expect(made.commands.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reviewModelTiers: tiers, previewed: RECEIPT }), expect.any(String));
  });
  it('opens from the one action beside the text, shows what will be read and sent, and starts exactly once', async () => {
    setTechnicalLayerVisible(false);
    const started = Promise.withResolvers<ReturnType<typeof workspaceOf>>();
    const previewStart = vi.fn(async () => ({ steps: [], scope: '《缺口》全书 · 120,000 字 · 8 个阅读范围', units: 8,
      reference: ['资料库资料《再做一次》：已提取 40 字，按计划冻结的索引版本读取（只参照，不照抄）'], send: '发往合成服务', usage: '', adaptations: [], startReceipt: RECEIPT }));
    const made = await open({ view, commands: { previewStart, start: vi.fn(() => started.promise), brief: { read: async () => briefOf(3, { protectedStyle: '保留方言对白' }), save: vi.fn() } } });
    const lead = made.find('[data-lead-action="full-review"]');
    expect([lead.textContent, made.find('[data-lead-line]').textContent]).toEqual(['全面审阅', '全书 3 章，尚未开始']);
    await press(made, '[data-lead-action="full-review"]');
    expect(made.find('[data-workbench-surface="commission"]').textContent).toContain('第 1 稿，全书 3 章');
    expect(made.root.querySelectorAll('[data-required-check]')).toHaveLength(5);
    expect(made.text()).toContain('《缺口》全书 · 120,000 字 · 8 个部分');
    expect(made.text()).toContain('允许参考：资料库资料《再做一次》：已提取 40 字，按任务开始时的资料内容读取（只参照，不照抄）');
    expect(made.find('[data-commission-sends]').textContent).toBe('发往合成服务');
    expect(made.text()).not.toMatch(/初审提纲|逐章精编|终校核红|用途|受众/u);
    const start = made.find('[data-commission-action="start"]') as HTMLButtonElement;
    start.click(); start.click();
    await settled();
    expect(made.commands.start).toHaveBeenCalledTimes(1);
    expect(made.commands.start.mock.calls[0]![0]).toMatchObject({ plan: { categoryIds: [...REQUIRED, 'read-through'] }, brief: { expectedVersion: 3 }, waitForNetwork: false, previewed: RECEIPT });
    started.resolve(workspaceOf({ run: runOf({ state: 'running' }) }));
    await settled();
    expect(made.host.started).toHaveBeenCalledExactlyOnceWith('run-1');
    expect(made.has('[data-workbench-surface="progress"]')).toBe(true);
    expect(made.find('[data-lead-action]').dataset['leadAction']).toBe('view-progress');
  });

  it('names the same start again after a lost answer, and a new one once the choices change', async () => {
    const made = await open({ view, commands: { start: vi.fn(async () => { throw bridgeError('SERVICE_INTERRUPTED', '没有收到回复'); }) } });
    await press(made, '[data-lead-action]');
    await press(made, '[data-commission-action="start"]');
    expect(made.text()).toContain('不会重复开始');
    await press(made, '[data-commission-action="start"]');
    made.surface.store.setBudget(100_000);
    await settled();
    await press(made, '[data-commission-action="start"]');
    const ids = made.commands.start.mock.calls.map((call) => call[1]);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).not.toBe(ids[0]);
    expect(made.commands.start.mock.calls[2]![0]).toMatchObject({ maxTotalTokens: 100_000 });
  });

  it('plans and starts nothing while it cannot be read who would receive the review, keeps the local check, and plans once it is (#1887)', async () => {
    const problem = '没有读到模型设置，还不能确定会发给谁，所以没有开始，也没有发送。请点「重新读取」。';
    const made = await open({ view, modelProblem: problem });
    await press(made, '[data-lead-action]');
    expect((made.find('[data-commission-action="start"]') as HTMLButtonElement).disabled).toBe(true);
    expect(made.find('[data-commission-refusal]').textContent).toContain('没有读到模型设置');
    await made.surface.store.preview(); await made.surface.store.start();
    expect([made.commands.previewStart.mock.calls, made.commands.start.mock.calls]).toEqual([[], []]);
    await press(made, '[data-commission-action="local-first"]');
    expect(made.commands.startLocalCheck).toHaveBeenCalledOnce();
    made.surface.store.show('tasks', 'commission'); made.surface.store.setExecution({}, false); await settled();
    expect(made.commands.previewStart).toHaveBeenCalled();
    expect((made.find('[data-commission-action="start"]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('refuses to start without permission, names the next step and offers the local check alone', async () => {
    const checks = READY.checks.map((check) => check.checkId === 'plot-consistency' ? { ...check, unavailable: '还没有设置模型服务' } : check);
    const made = await open({ view, commands: { readPlan: vi.fn(async () => ({ ...READY, checks })) } });
    await press(made, '[data-lead-action]');
    expect((made.find('[data-commission-action="start"]') as HTMLButtonElement).disabled).toBe(true);
    expect(made.find('[data-commission-refusal]').textContent).toContain('还没有设置模型服务');
    await made.surface.store.start();
    await press(made, '[data-commission-action="local-first"]');
    expect([made.commands.start.mock.calls.length, made.commands.startLocalCheck.mock.calls.length]).toEqual([0, 1]);
  });

  it.each([false, true])('keeps the refusal and recovery on both the required check and the start message (technical layer %s)', async (technical) => {
    setTechnicalLayerVisible(technical);
    const reason = '模型服务需设置：请先在设置 › 模型服务中配置模型凭据；这次没有发送任何内容。';
    const checks = READY.checks.map((check) => check.checkId === 'plot-consistency' ? { ...check, unavailable: reason } : check);
    const made = await open({ view, commands: { readPlan: vi.fn(async () => ({ ...READY, checks })) } });
    await press(made, '[data-lead-action]');
    const expected = technical ? reason : '模型服务需设置：请先在设置 › 模型服务中配置模型密钥；这次没有发送任何内容。';
    expect(made.find('[data-required-check="plot-consistency"]').textContent).toContain(expected);
    expect(made.find('[data-commission-refusal]').textContent).toContain(expected);
    expect((made.find('[data-commission-action="start"]') as HTMLButtonElement).disabled).toBe(true);
    expect(checks.find((check) => check.checkId === 'plot-consistency')!.unavailable).toBe(reason);
  });

  it('points at a missing chapter instead of starting, and lets a book without chapter titles be confirmed', async () => {
    const blocked = await open({ view, commands: { readPlan: vi.fn(async () => ({ state: 'blocked' as const, problems: [{ message: '「第三章」之前少一章', blockId: 'chapter-3' }] })) } });
    expect([blocked.find('[data-lead-action]').dataset['leadAction'], blocked.find('[data-lead-line]').textContent]).toEqual(['check-import', '「第三章」之前少一章']);
    await press(blocked, '[data-lead-action]');
    await press(blocked, '[data-commission-action="locate"]');
    await press(blocked, '[data-commission-action="reimport"]');
    expect([blocked.host.jump.mock.calls, blocked.host.reimport.mock.calls.length]).toEqual([[['chapter-3']], 1]);
    expect((blocked.find('[data-commission-action="start"]') as HTMLButtonElement).disabled).toBe(true);
    blocked.surface.destroy();

    const readPlan = vi.fn(async (_workspace: unknown, confirmed: string | null) => confirmed === 'text-1' ? { ...READY, confirmedWithoutChapters: 'text-1' } : { state: 'needs-confirmation' as const, message: '没有章名', manuscript: 'text-1' });
    const plain = await open({ view, commands: { readPlan } });
    await press(plain, '[data-lead-action]');
    expect((plain.find('[data-commission-action="start"]') as HTMLButtonElement).disabled).toBe(true);
    await press(plain, '[data-commission-action="confirm-continuous"]');
    expect((plain.find('[data-commission-action="start"]') as HTMLButtonElement).disabled).toBe(false);
    await press(plain, '[data-commission-action="start"]');
    expect(plain.commands.start.mock.calls[0]![0]).toMatchObject({ plan: { confirmedWithoutChapters: 'text-1' }, previewed: RECEIPT });
  });

  it('starts only what the plan on screen says, and asks for the plan again once the service finds it changed', async () => {
    const reads = [Promise.withResolvers<object>(), Promise.withResolvers<object>(), Promise.withResolvers<object>()], plan = (send: string, startReceipt: string) => ({ steps: [], scope: '全书', units: 1, reference: [], send, usage: '', adaptations: [], startReceipt });
    let read = 0;
    const start = vi.fn(async (request: { previewed: string }) => { if (request.previewed === 'old') throw bridgeError('REVIEW_PREVIEW_CHANGED', '接收方有了变化，请重新看计划再开始。'); return workspaceOf({ run: runOf({ state: 'running' }) }); });
    const made = await open({ view, commands: { previewStart: vi.fn(async () => await reads[read++]!.promise) as never, start: start as never } });
    const button = () => made.find('[data-commission-action="start"]') as HTMLButtonElement;
    await press(made, '[data-lead-action]');
    expect([button().disabled, await made.surface.store.start()]).toEqual([true, false]);
    for (const waiting of reads.slice(0, read)) waiting.resolve(plan('发往旧服务', 'old'));
    await settled();
    await press(made, '[data-commission-action="start"]');
    expect([made.text().includes('接收方有了变化'), made.text().includes('发往旧服务'), made.text().includes('再按一次'), button().disabled, made.host.started.mock.calls.length]).toEqual([true, false, false, true, 0]);
    await made.surface.store.start();
    expect(start).toHaveBeenCalledTimes(1);
    reads[read]!.resolve(plan('发往新服务', 'new'));
    await press(made, '[data-commission-action="preview"]');
    expect([made.find('[data-commission-sends]').textContent, made.has('[data-commission-action="preview"]')]).toEqual(['发往新服务', false]);
    await press(made, '[data-commission-action="start"]');
    expect([start.mock.calls.map((call) => (call[0] as { previewed: string }).previewed), made.host.started.mock.calls.length]).toEqual([['old', 'new'], 1]);
  });

  it('says a plan without a receipt is none, starts nothing from it, keeps what was filled in and starts once after another reading', async () => {
    let startReceipt: string | undefined;
    const made = await open({ view, commands: { brief: { read: async () => briefOf(3), save: vi.fn() }, previewStart: vi.fn(async () => ({ steps: [], scope: '全书', units: 1, reference: [], send: '发往合成服务', usage: '', adaptations: [], ...(startReceipt === undefined ? {} : { startReceipt }) })) } });
    const button = () => made.find('[data-commission-action="start"]') as HTMLButtonElement;
    await press(made, '[data-lead-action]');
    made.type('genre', '长篇小说');
    made.surface.store.setBudget(100_000);
    await settled();
    expect([made.find('[data-commission-sends]').textContent, button().disabled]).toEqual(['这次没有取得有效的计划，还不能开始。你填的内容都在，请重新看计划。', true]);
    expect(made.text()).not.toContain('发往合成服务');
    button().click();
    expect([await made.surface.store.start(), made.commands.start.mock.calls.length, made.host.started.mock.calls.length]).toEqual([false, 0, 0]);
    // Read again while still without one, and then with one.
    await press(made, '[data-commission-action="preview"]');
    expect([button().disabled, made.has('[data-commission-action="preview"]')]).toEqual([true, true]);
    startReceipt = RECEIPT;
    await press(made, '[data-commission-action="preview"]');
    expect([button().disabled, (made.find('[data-workbench-field="genre"]') as HTMLTextAreaElement).value, made.surface.store.get().commission.maxTotalTokens]).toEqual([false, '长篇小说', 100_000]);
    await press(made, '[data-commission-action="start"]');
    expect([made.commands.start.mock.calls.length, made.host.started.mock.calls.length]).toEqual([1, 1]);
    expect(made.commands.start.mock.calls[0]![0]).toMatchObject({ previewed: RECEIPT, maxTotalTokens: 100_000, brief: { expectedVersion: 3, onlyThisRun: { genre: '长篇小说' } } });
  });

  it('takes a confirmation back when the manuscript it was given for has changed', async () => {
    let text = 'text-1';
    const readPlan = vi.fn(async (_workspace: unknown, confirmed: string | null) => confirmed === text ? { ...READY, confirmedWithoutChapters: text } : { state: 'needs-confirmation' as const, message: '没有章名', manuscript: text });
    const start = vi.fn(async (request: { plan: { confirmedWithoutChapters?: string } }) => { if (request.plan.confirmedWithoutChapters !== text) throw bridgeError('COMPREHENSIVE_REVIEW_UNCONFIRMED', '确认没有章名之后稿件有改动。'); return workspaceOf({ run: runOf({ state: 'running' }) }); });
    const made = await open({ view, commands: { readPlan, start: start as never } });
    await press(made, '[data-lead-action]');
    await press(made, '[data-commission-action="confirm-continuous"]');
    text = 'text-2';
    await press(made, '[data-commission-action="start"]');
    expect([made.text().includes('确认没有章名之后稿件有改动'), made.has('[data-commission-action="confirm-continuous"]'), (made.find('[data-commission-action="start"]') as HTMLButtonElement).disabled]).toEqual([true, true, true]);
    await press(made, '[data-commission-action="confirm-continuous"]');
    await press(made, '[data-commission-action="start"]');
    expect([start.mock.calls.length, made.host.started.mock.calls.length]).toEqual([2, 1]);
  });

  it('keeps the words typed into the brief when another window saved a newer one, and fixes them for this review only', async () => {
    let version = 3;
    const start = vi.fn(async (_request: unknown): Promise<ReturnType<typeof workspaceOf>> => { if (version === 3) { version = 4; throw bridgeError('BOOK_BRIEF_CHANGED', '简报已更新'); } return workspaceOf({ run: runOf({ state: 'running' }) }); });
    const save = vi.fn();
    const made = await open({ view, commands: { start, brief: { read: async () => briefOf(version, { genre: version === 4 ? '散文' : null }), save } } });
    await press(made, '[data-lead-action]');
    made.type('genre', ' 长篇小说，夹书信 ');
    made.surface.store.editBrief({ stage: 'proof' });
    await settled();
    // 当前阶段 is the Book's own: a start never carries it for one review, and says where it would be kept.
    expect(made.find('[data-brief-change]').textContent).toContain('当前阶段和人员要保存到书本档案才会记下');
    await press(made, '[data-commission-action="start"]');
    expect((made.find('[data-workbench-field="genre"]') as HTMLTextAreaElement).value).toBe(' 长篇小说，夹书信 ');
    expect([made.text().includes('请核对'), made.host.started.mock.calls.length, save.mock.calls.length]).toEqual([true, 0, 0]);
    await press(made, '[data-commission-action="start"]');
    expect((start.mock.calls[1]![0] as { brief: unknown }).brief).toEqual({ expectedVersion: 4, onlyThisRun: { genre: '长篇小说，夹书信' } });
  });

  it('leaves a composition alone: no node changes and nothing arrives until the words are on the page', async () => {
    let revision = 1;
    const made = await open({ view, review: () => workspaceOf({ manuscript: { ...manuscript(revision), totalBlocks: 40 } }) });
    await press(made, '[data-lead-action]');
    const field = made.find('[data-workbench-field="note"]') as HTMLTextAreaElement;
    (field as unknown as MiniElement).dispatchEvent({ type: 'compositionstart', bubbles: true });
    made.type('note', 'zhe', { isComposing: true });
    revision = 2;
    await made.surface.store.refresh();
    await settled();
    expect([made.find('[data-workbench-field="note"]') === field, field.value, document.activeElement === field, made.surface.store.draft('note')]).toEqual([true, 'zhe', true, '']);
    expect(made.text()).toContain('第 1 稿，');
    key(field, 'Escape', { isComposing: true });
    expect(made.column.hideWorkbench).not.toHaveBeenCalled();
    field.value = '这周只交核红单';
    (field as unknown as MiniElement).dispatchEvent({ type: 'compositionend', bubbles: true });
    await settled();
    expect([made.surface.store.draft('note'), made.find('[data-workbench-field="note"]') === field, document.activeElement === field]).toEqual(['这周只交核红单', true, true]);
    expect(made.text()).toContain('第 2 稿，');
    expect(JSON.stringify(made.commands.previewStart.mock.calls)).not.toContain('核红单');
  });
});

describe.each(['preact', 'native'] as const)('progress, gaps and judgements in the %s view', (view) => {
  it.each([false, true])('tells scanning from reading, keeps the editor’s own progress apart and continues only what is unfinished (technical layer %s)', async (technical) => {
    setTechnicalLayerVisible(technical);
    const run = runOf({ state: 'partial', stateLabel: '部分完成', canContinue: true, findingCounts: { must: 0, should: 14, note: 0, pending: 11, handled: 2, ignored: 1 } },
      { 'typos-and-usage': { findingsCount: 14 }, 'factual-review': { state: 'interrupted', detail: '联网取证中断' } });
    const made = await open({ view, review: () => workspaceOf({ run }) });
    expect(made.find('[data-lead-action]').dataset['leadAction']).toBe('view-gaps');
    expect(made.find('[data-lead-action]').textContent).toBe(technical ? '查看缺口' : '查看未完成的部分');
    await press(made, '[data-lead-action]');
    expect(made.find('[data-progress-action="commission"]').textContent).toBe(technical ? '再做一次全面审阅…' : '重新开始全面审阅…');
    expect(made.find('[data-workbench-gap="factual-review"]').textContent).toContain('联网取证中断');
    if (!technical) expect(made.text()).not.toContain('缺口');
    const states = Object.fromEntries(made.root.querySelectorAll('[data-check]').map((row) => [row.dataset['check'], row.dataset['checkState']]));
    expect(states).toEqual({ 'local-text-check': 'done-no-findings', 'typos-and-usage': 'done-with-findings', 'style-and-format': 'done-no-findings', 'plot-consistency': 'done-no-findings', 'factual-review': 'unfinished', 'read-through': 'unfinished' });
    expect(made.find('[data-editor-progress]').textContent).toBe('已处理 3/14 条');
    expect(made.text()).not.toContain('已完成全面审阅');
    expect(made.has('[data-lead-action="prepare-delivery"]')).toBe(false);
    expect(made.root.querySelectorAll('[data-workbench-gap]').map((gap) => [gap.dataset['workbenchGap'], gap.dataset['gapResume']])).toEqual([['factual-review', 'continue-run'], ['read-through', 'supplement-run']]);
    await press(made, '[data-workbench-gap="factual-review"] [data-gap-action]');
    expect(made.commands.continueRun).toHaveBeenCalledExactlyOnceWith('run-1');
  });

  it('records a choice as a decision only, with nothing chosen beforehand, and can take it back', async () => {
    let current = ledgerOf([judgmentOf('j1')]);
    const decide = vi.fn(async (input: Parameters<NonNullable<WorkbenchCommands['ledger']>['decide']>[0]) => {
      current = ledgerOf([judgmentOf('j1', { decision: { choice: input.choice, note: null, revision: current.revision + 1, recordedAt: '', previous: null } })], { revision: current.revision + 1 });
      return { ledgerId: 'ledger-1', revision: current.revision, outcome: 'recorded' as const };
    });
    const made = await open({ view, ...judged(() => current, decide) });
    made.surface.openTab('comments');
    await settled();
    await press(made, '[data-judgment-action="toggle"]');
    expect(made.root.querySelectorAll('[data-judgment-decision]').map((button) => button.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false']);
    await press(made, '[data-judgment-decision="keep-here"]');
    expect(decide.mock.calls[0]![0]).toMatchObject({ ledgerId: 'ledger-1', expectedRevision: 1, subject: { kind: 'judgment', id: 'j1' }, choice: 'keep-here' });
    expect([made.find('[data-judgment-decision="keep-here"]').getAttribute('aria-pressed'), made.find('[data-judgment-id="j1"]').dataset['decision']]).toEqual(['true', 'keep-here']);
    await press(made, '[data-judgment-decision="withdraw"]');
    expect(made.root.querySelectorAll('[data-judgment-decision]').map((button) => button.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false']);
    expect(decide.mock.calls[1]![0]).toMatchObject({ expectedRevision: 2, choice: 'withdraw' });
  });

  it('says a refused choice was not recorded and leaves it to the editor; an older manuscript’s ledger is only read', async () => {
    let current = ledgerOf([judgmentOf('j1')]);
    const decide = vi.fn(async () => { current = ledgerOf([judgmentOf('j1', { claim: '改过的判断' })], { revision: 2 }); throw bridgeError('REVIEW_LEDGER_CHANGED', '底账刚有新修订。'); });
    const made = await open({ view, ...judged(() => current, decide) });
    made.surface.openTab('comments');
    await settled();
    await press(made, '[data-judgment-action="toggle"]');
    await press(made, '[data-judgment-decision="accept"]');
    expect(made.text()).toContain('底账刚有新修订。 你刚才选的是「接受」，还没有记录');
    expect([made.text().includes('改过的判断'), made.find('[data-judgment-decision="accept"]').getAttribute('aria-pressed'), decide.mock.calls.length]).toEqual([true, 'false', 1]);

    current = ledgerOf([judgmentOf('j1')], { revision: 2, freshness: { state: 'manuscript-changed', changedBlocks: 3, label: '' } });
    await made.surface.store.refresh();
    await settled();
    expect(made.find('[data-ledger-notice]').textContent).toContain('不能再作决定');
    expect((made.find('[data-judgment-decision="accept"]') as HTMLButtonElement).disabled).toBe(true);
    await made.surface.store.decide('j1', 'accept');
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it('shows matched words as a quotation, never an unmatched one, and goes to both places', async () => {
    const context = { ...quotation('', 31, 'block-31'), state: 'context' as const, text: null, quotation: { level: 'context' as const, reason: 'not-in-text' as const, context: '整段文字' } };
    const candidates = { ...quotation('他笑了。', 8, 'block-8'), state: 'candidates' as const, quotation: { level: 'candidates' as const, reason: 'repeated' as const, places: [{ position: 8, occurrence: 1 }, { position: 19, occurrence: 1 }], placeCount: 2 } };
    const made = await open({ view, ...judged(() => ledgerOf([judgmentOf('j1', { primaryAnchors: [quotation('雨下了一夜。'), candidates, context] })])) });
    made.surface.openTab('comments');
    await settled();
    await press(made, '[data-judgment-action="toggle"]');
    expect(made.root.querySelectorAll('[data-anchor="primary"]').map((node) => [node.dataset['anchorKind'], node.querySelector('blockquote')?.textContent ?? null])).toEqual([['quotation', '雨下了一夜。'], ['candidates', null], ['context', null]]);
    expect(made.text()).toContain('尚未确定是哪一处');
    if (view === 'preact') await press(made, '[data-judgment-side="counterexample"]');
    expect(made.find('[data-anchor="counterexample"]').textContent).toContain('那夜月色很好。');
    await press(made, '[data-anchor="counterexample"] [data-judgment-action="locate"]');
    expect(made.host.jump).toHaveBeenCalledExactlyOnceWith('block-25');
  });

  it('answers feedback from local records, sends nothing without permission and stops recommending after two versions', async () => {
    setTechnicalLayerVisible(false);
    const send = vi.fn(async () => undefined);
    let permitted = false;
    const rework = { offer: vi.fn(async () => ({ statement: permitted ? '会重读第二章，约 2 次调用。' : '重新生成要多读第三章，需先同意。', permitted })), send };
    const made = await open({ view, ...judged(() => ledgerOf([judgmentOf('j1')], { chapters: [{ chapterBlockId: 'c2', title: '第二章', level: 1, startPosition: 11, endPosition: 20, state: 'summary-only', stateLabel: '', blocks: 10, readBlocks: 0 }] }), undefined, { rework }) });
    made.surface.openTab('comments');
    await settled();
    await press(made, '[data-judgment-action="toggle"]');
    const ask = async (): Promise<void> => { made.type('feedback:j1', '别把悬念解释掉'); await press(made, '[data-feedback-action="check"]'); };
    await ask();
    expect(made.find('[data-feedback-fact]').textContent).toContain('「第二章」只读到摘要，涉及它的判断暂不成立');
    expect(made.find(view === 'preact' ? '[data-feedback-action="step"]' : '[data-feedback-fact]').textContent).toContain('查看未完成的部分');
    expect([made.has('[data-feedback-action="rework"]'), made.find('[data-rework-offer]').textContent]).toEqual([false, '重新生成要多读第三章，需先同意。']);
    await made.surface.store.rework('j1');
    expect(send).not.toHaveBeenCalled();
    permitted = true;
    for (let version = 0; version < 2; version += 1) { expect(made.has('[data-left-to-editor]')).toBe(false); await ask(); await press(made, '[data-feedback-action="rework"]'); }
    expect(made.find('[data-left-to-editor]').textContent).toContain('先由你定');
    expect([send.mock.calls.length, made.surface.store.draft('feedback:j1')]).toEqual([2, '']);
  });

  it('keeps the reading order, the open judgement and the focus when a newer ledger arrives', async () => {
    let current = ledgerOf([judgmentOf('j1'), judgmentOf('j2')]);
    const made = await open({ view, ...judged(() => current) });
    made.surface.openTab('comments');
    await settled();
    await press(made, '[data-judgment-id="j2"] [data-judgment-action="toggle"]');
    made.type('feedback:j2', '还没写完');
    const field = made.find('[data-workbench-field="feedback:j2"]') as HTMLTextAreaElement;
    current = ledgerOf([judgmentOf('j0', { severity: 'must' }), judgmentOf('j1'), judgmentOf('j2', { claim: '更准确的说法' })], { revision: 2 });
    await made.surface.store.refresh();
    await settled();
    const order = (): Array<string | undefined> => made.root.querySelectorAll('[data-judgment-id]').map((node) => node.dataset['judgmentId']);
    expect([order(), made.find('[data-judgment-id="j2"]').dataset['expanded'], field.value, made.find('[data-workbench-field="feedback:j2"]') === field, document.activeElement === field]).toEqual([['j1', 'j2'], 'true', '还没写完', true, true]);
    expect(made.text()).toContain('有 1 条新判断');
    await press(made, '[data-judgments-action="take-arrived"]');
    expect(order()).toEqual(['j0', 'j1', 'j2']);
  });
});

describe('the workbench on its own container', () => {
  it.each(['preact', 'native'] as const)('gives a card its letters only while the card itself has the focus (%s)', async (view) => {
    const decide = vi.fn(async () => ({ ledgerId: 'ledger-1', revision: 2, outcome: 'recorded' as const }));
    const made = await open({ view, ...judged(() => ledgerOf([judgmentOf('j1')]), decide) });
    made.surface.openTab('comments');
    await settled();
    const card = made.find('[data-judgment-id="j1"]');
    card.focus();
    key(card, 'a');
    key(card, 'Enter');
    await settled();
    const shown = made.find('[data-judgment-id="j1"]');
    expect(document.activeElement === shown).toBe(true);
    key(made.find('[data-workbench-field="feedback:j1"]'), 'a');
    key(made.find('[data-judgment-decision="reject"]'), 'r');
    key(shown, 'a', { isComposing: true });
    key(shown, 'a', { keyCode: 229 });
    key(shown, 'a', { ctrlKey: true });
    await settled();
    expect(decide).not.toHaveBeenCalled();
    key(shown, 'A');
    await settled();
    expect(decide).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ choice: 'accept' }));
  });

  it('moves between the three tabs by arrow keys and gives the focus back to what opened it', async () => {
    const made = await open();
    made.find('[data-lead-action]').focus();
    await press(made, '[data-lead-action]');
    expect(document.activeElement?.getAttribute('data-workbench-title')).toBe('');
    expect(made.find('[data-lead-action]').className).toBe('btn secondary');
    const tasks = made.find('[data-workbench-tab="tasks"]');
    expect([tasks.getAttribute('aria-selected'), tasks.textContent]).toEqual(['true', '任务']);
    tasks.focus();
    key(tasks, 'ArrowRight');
    expect([document.activeElement === made.find('[data-workbench-tab="outline"]'), made.column.showOutline.mock.calls.length]).toEqual([true, 1]);
    key(made.find('[data-workbench-tab="outline"]'), 'ArrowRight');
    expect(made.column.showComments).toHaveBeenCalledTimes(1);
    made.surface.openTab('tasks');
    key(made.find('[data-workbench-title]'), 'Escape');
    expect([made.surface.panel.hidden, document.activeElement === made.find('[data-lead-action]')]).toEqual([true, true]);
  });

  it('comes back to the same words, judgement and budget after the window was closed', async () => {
    const kept = new Map<string, string>(), storage = { getItem: (name: string) => kept.get(name) ?? null, setItem: (name: string, value: string) => { kept.set(name, value); } };
    const input = judged(() => ledgerOf([judgmentOf('j1'), judgmentOf('j2')]));
    const first = await open({ ...input, memory: localMemory(storage) });
    first.surface.openTab('comments');
    await settled();
    await press(first, '[data-judgment-id="j2"] [data-judgment-action="toggle"]');
    first.type('feedback:j2', '别把悬念解释掉');
    first.surface.store.setBudget(50_000);
    first.surface.store.setDraft('note', '大'.repeat(200_001));
    expect(first.surface.store.draft('note')).toHaveLength(200_001);
    expect(first.surface.store.host.setStatus).toHaveBeenCalledWith(expect.stringContaining('仅在当前窗口'), 'error');
    first.surface.store.setDraft('note', '');
    first.surface.destroy();
    miniDocument.body.replaceChildren();
    const second = await open({ ...input, memory: localMemory(storage) });
    second.surface.openTab('comments');
    await settled();
    expect([second.find('[data-judgment-id="j2"]').dataset['expanded'], (second.find('[data-workbench-field="feedback:j2"]') as HTMLTextAreaElement).value, second.surface.store.get().commission.maxTotalTokens]).toEqual(['true', '别把悬念解释掉', 50_000]);
    kept.set('ai7.workbench.book-a', '{"drafts":3');
    expect(localMemory(storage).read('book-a')).toBeNull();
  });

  it('drops an answer for another Book and lets go of everything when it is destroyed', async () => {
    const late = Promise.withResolvers<ReturnType<typeof workspaceOf>>();
    let answers = 0;
    const made = await open({ commands: { readReview: vi.fn(async () => { answers += 1; return answers === 1 ? workspaceOf({ bookId: 'book-b' }) : late.promise; }) } });
    expect([made.surface.store.get().workspace, made.find('[data-lead-line]').textContent]).toEqual([null, '']);
    const reading = made.surface.store.refresh();
    made.surface.destroy();
    late.resolve(workspaceOf());
    await reading;
    await settled();
    expect([made.surface.store.get().workspace, made.surface.store.subscribers, made.root.children.length]).toEqual([null, 0, 0]);
  });

  it('withdraws a failing component view to the native one with the same store and typed words', async () => {
    const preact = vi.fn((options: Parameters<typeof mountNativeView>[0]) => { queueMicrotask(() => options.failed(new Error('drawing failed'))); return { destroy: vi.fn() }; });
    const made = await open({ views: { preact, native: mountNativeView } });
    made.surface.store.setDraft('note', '先看第二章');
    await press(made, '[data-lead-action]');
    expect([made.surface.viewInUse(), (made.find('[data-workbench-field="note"]') as HTMLTextAreaElement).value]).toEqual(['native', '先看第二章']);
    await press(made, '[data-commission-action="start"]');
    expect([made.commands.start.mock.calls.length, preact.mock.calls.length]).toEqual([1, 1]);
  });

  it('offers delivery only when its part exists, keeps it across tabs and never drops words it could not write', async () => {
    const without = await open(judged(() => ledgerOf([])));
    expect(without.find('[data-lead-action]').dataset['leadAction']).toBe('view-progress');
    without.surface.destroy();
    let writes = true, revisionId = 'revision-1';
    const part = { flush: vi.fn(async () => writes), place: () => ({ view: 'outline' }), destroy: vi.fn() };
    const mountDelivery = vi.fn(() => part);
    const read = (): ReviewLedgerProjection => ({ ...ledgerOf([judgmentOf('j1')]), key: { ...ledgerOf([]).key, manuscriptRevisionId: revisionId } });
    const made = await open({ ...judged(read), host: { mountDelivery } });
    await press(made, '[data-lead-action="prepare-delivery"]');
    expect(mountDelivery).toHaveBeenCalledExactlyOnceWith(expect.anything(), { bookId: 'book-a', revisionId: 'revision-1', runId: 'run-1' }, null);
    await press(made, '[data-workbench-tab="comments"]');
    await press(made, '[data-lead-action="prepare-delivery"]');
    expect([mountDelivery.mock.calls.length, part.destroy.mock.calls.length, made.find('[data-workbench-surface="delivery"]').hidden]).toEqual([1, 0, false]);
    writes = false;
    expect(await made.surface.settle()).toBe(false);
    revisionId = 'revision-2';
    await made.surface.store.refresh();
    await settled();
    expect([mountDelivery.mock.calls.length, part.destroy.mock.calls.length]).toEqual([1, 0]);
    writes = true;
    await made.surface.store.refresh();
    await settled();
    expect([mountDelivery.mock.calls.length, part.destroy.mock.calls.length]).toEqual([2, 1]);
    expect(await made.surface.settle()).toBe(true);
  });
});
