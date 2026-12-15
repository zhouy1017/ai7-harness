import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mountReviewWorkspace, type MountReviewWorkspaceOptions, type ReviewWorkspaceSurface } from '../../src/renderer/review-workspace.js';
import { setTechnicalLayerVisible, technicalDisclosure, technicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { researchFindingOf } from '../../src/renderer/research-evidence-labels.js';
import { DEFAULT_QUICK_ACTIONS } from '../../src/shared/preferences.js';
import type { RendererApi, ResearchEvidenceBookProjection, ReviewFindingProjection, ReviewWorkspaceProjection } from '../../src/shared/protocol.js';
import { standingBatchSuggestions } from '../../src/shared/review-basis.js';
import { installMiniDom, miniDocument, MiniElement } from '../support/mini-dom.js';

vi.mock('../../src/renderer/action-defaults.js', () => ({ readActionDefaults: async () => ({ ...DEFAULT_QUICK_ACTIONS }), rememberActionDefaults: async () => undefined, readEvidenceAssuranceLevel: async () => 'standard', rememberEvidenceAssuranceLevel: async () => undefined }));

// What a 审阅 card says of a finding's words (#1862) and of a held proposal (#1863), and which of them leaves an Apply to press.
const BOOK = '11111111-1111-4111-8111-111111111111', RUN = '22222222-2222-4222-8222-222222222222', AT = '2026-12-15T00:00:00.000Z', DIGEST = 'a'.repeat(64);
const COUNTS = { must: 0, should: 1, note: 0, pending: 1, handled: 0, ignored: 0 };
const MANUSCRIPT = { manuscriptId: 'm', branchId: 'b', revisionId: 'r', revisionLabel: 'r1', journalSequence: 0, workingDigest: DIGEST };
const closed = { available: false, unavailableReason: '未开放' };
const HELD = '本书例外或本次采用的偏好已变化，请重新准备这一类审阅。', SHOWN = '本书例外或本次采用的偏好已变化，请为这一类审阅另做一份计划。';

const suggestion = (id: string, over: Partial<ReviewFindingProjection> = {}): ReviewFindingProjection => ({ findingId: id, categoryId: 'typos-and-usage', categoryLabel: '错别字与规范用语', ordinal: 1,
  severity: 'should', severityLabel: '建议处理', output: 'change-suggestion', riskPoint: false, status: 'pending', statusLabel: '待处理', statusDetail: '待处理', blockId: `blk_${'7'.repeat(24)}`,
  fromGrapheme: 0, toGrapheme: 2, blockPosition: 1, chapterBlockId: null, chapterTitle: null, quote: '合成原字', quotation: { level: 'verbatim' }, note: '合成意见。', replacement: '合成改字', clauseRefs: [],
  stateLine: null, markId: `mark-${id}`, markStatus: 'open', anchorState: 'exact', ignoreReason: null, historicalMarker: null, ...over });

function workspace(findings: ReviewFindingProjection[]): ReviewWorkspaceProjection {
  return { bookId: BOOK, manuscript: { ...MANUSCRIPT, totalBlocks: 1 }, configuration: { schema: 'ai7.review/1', version: '1', digest: DIGEST }, categories: [], coverage: [],
    scopeOptions: { whole: closed, changed: closed, selection: closed, chapters: { ...closed, basis: 'outline', chapters: [] } }, newReview: closed, runsTruncated: false,
    runs: [{ reviewRunId: RUN, ordinal: 1, label: '第 1 次', createdAt: AT, scopeLabel: '全书', categoryLabels: ['错别字与规范用语'], state: 'settled', stateLabel: '已完成', findingCounts: COUNTS, reportVersion: null, historicalMarker: null }],
    run: { reviewRunId: RUN, ordinal: 1, label: '第 1 次', createdAt: AT, state: 'settled', stateLabel: '已完成', canContinue: false, scope: { kind: 'whole', label: '全书', selectedRange: null, selection: null },
      manuscript: MANUSCRIPT, configurationDigest: DIGEST, authorization: { authorizedAt: AT }, findings, findingsTotal: findings.length, findingsTruncated: false, findingCounts: COUNTS, report: null, reportVersions: [],
      categories: [{ categoryId: 'typos-and-usage', label: '错别字与规范用语', position: 1, output: 'change-suggestion', riskPointsOnly: false, batchApply: true, state: 'settled', stateLabel: '已完成', detail: null,
        basis: { categoryId: 'typos-and-usage', executor: 'review-category-contract', searchEngine: false, guidelineDocuments: [], procedure: { title: '审阅', version: '1' } },
        taskIntentId: null, planEnvelopeDigest: DIGEST, modeLabel: null, plan: null, progress: null, findingsCount: findings.length, excludedCount: 0 }],
      historicalMarker: null, influence: [], scopeStop: null, procedure: null, capture: closed } };
}

const technical = technicalLayerVisible;
let restoreDom: () => void, surface: ReviewWorkspaceSurface | undefined;
beforeEach(() => {
  // The ordinary mode, whose words an editor reads.
  setTechnicalLayerVisible(false);
  restoreDom = installMiniDom();
  vi.stubGlobal('window', { setTimeout, clearTimeout, getSelection: () => null, requestAnimationFrame: () => 0, addEventListener: () => undefined, removeEventListener: () => undefined });
  Object.defineProperty(MiniElement.prototype, 'options', { configurable: true, get(this: MiniElement) { return this.querySelectorAll('option'); } });
  vi.stubGlobal('Option', class extends MiniElement { constructor(text: string, value: string) { super('option'); this.textContent = text; this.value = value; } });
  Object.defineProperty(MiniElement.prototype, 'prepend', { configurable: true, value(this: MiniElement, ...nodes: MiniElement[]) { const previous = [...this.children]; this.replaceChildren(...nodes, ...previous); } });
});
afterEach(() => {
  surface?.destroy(); surface = undefined;
  Reflect.deleteProperty(MiniElement.prototype, 'options');
  Reflect.deleteProperty(MiniElement.prototype, 'prepend');
  setTechnicalLayerVisible(technical);
  restoreDom(); vi.unstubAllGlobals();
});

async function cards(findings: ReviewFindingProjection[]): Promise<(id: string) => MiniElement> {
  const root = new MiniElement('main'); miniDocument.body.append(root);
  const unexpected = vi.fn(async () => { throw new Error('unexpected API operation'); });
  const calls = { inspectReviewWorkspace: vi.fn(async () => workspace(findings)), inspectEditorHistory: vi.fn(async () => ({ branchId: 'b', undo: null, redo: null })) };
  const api = new Proxy(calls, { get: (target, key) => Reflect.get(target, key) ?? unexpected }) as unknown as MountReviewWorkspaceOptions['api'] & RendererApi;
  surface = mountReviewWorkspace({ root: root as unknown as HTMLElement, bookId: BOOK, bookTitle: '公开合成图书', focus: { reviewRunId: RUN, findingId: null }, api, awaitServiceJob: async (initial) => initial,
    technicalDetails: (_className, ...rows) => { const node = new MiniElement('dl'); node.append(...rows as unknown as MiniElement[]); return technicalDisclosure(node as unknown as HTMLElement); },
    setStatus: Object.assign(vi.fn(), { settle: vi.fn() }), errorMessage: (_error, fallback) => fallback, errorCode: () => null, openManuscript: async () => undefined, goToText: async () => undefined,
    openPlan: () => undefined, openSearchSettings: () => undefined, planChanged: () => undefined });
  surface.start();
  for (let turn = 0; turn < 25; turn += 1) await Promise.resolve();
  return (id) => root.querySelector(`article[data-finding-id="${id}"]`)!;
}
const apply = (card: MiniElement): MiniElement | null => card.querySelector('[data-review-action="accept-apply"]');
const quoted = (card: MiniElement): string[] => card.querySelectorAll('.review-finding-quote').map((node) => node.textContent);

it('quotes only proved words, names the places of a guess and labels a paragraph as context', async () => {
  const noted = { output: 'annotation' as const, replacement: null };
  const card = await cards([suggestion('settled'),
    suggestion('guess', { ...noted, note: '【锚点不唯一】合成意见。', quotation: { level: 'candidates', reason: 'repeated', places: [{ position: 2, occurrence: 1 }, { position: 2, occurrence: 2 }], placeCount: 2 } }),
    suggestion('context', { ...noted, quote: '', note: '【引文未逐字匹配】合成意见。', quotation: { level: 'context', reason: 'not-in-text', context: '合成整段原文。' } }),
    suggestion('missing', { ...noted, quote: '', quotation: { level: 'unlocated', reason: 'revision-missing' } })]);
  expect(quoted(card('settled'))).toEqual(['「合成原字」']);
  expect(card('settled').textContent).not.toContain('原文核对');
  expect(apply(card('settled'))!.disabled).toBe(false);
  expect(quoted(card('guess'))).toEqual(['「合成原字」']);
  expect(card('guess').textContent).toContain('原文核对：待选位置：第 2 段第 1、2 处');
  expect(quoted(card('context'))).toEqual([]);
  expect(card('context').textContent).toContain('只能定位到这一段');
  expect(card('context').textContent).toContain('所在段落（上下文，非引文）：合成整段原文。');
  expect(card('context').textContent).not.toContain('引文未逐字匹配');
  expect(quoted(card('missing'))).toEqual([]);
  expect(card('missing').textContent).toContain('所审的稿件版本已无法读取');
  for (const id of ['guess', 'context', 'missing']) expect(apply(card(id))).toBeNull();
});

it('holds a proposal with the rule’s own reason, beside whatever is said of its words', async () => {
  const card = await cards([suggestion('held', { constraintReason: HELD }),
    suggestion('both', { constraintReason: HELD, output: 'annotation', replacement: null, quotation: { level: 'candidates', reason: 'repeated', places: [{ position: 3, occurrence: 1 }], placeCount: 2 } })]);
  expect(apply(card('held'))!.disabled).toBe(true);
  expect(card('held').textContent).toContain(`本书规则与本处决定：${SHOWN}`);
  expect(card('held').textContent).not.toContain('原文核对');
  expect(card('both').textContent).toContain('原文核对：待选位置：第 3 段第 1 处，共 2 处');
  expect(card('both').textContent).toContain(`本书规则与本处决定：${SHOWN}`);
});

it('takes every unsettled or held proposal out of a batch', () => {
  const rows = [suggestion('a'), suggestion('b', { quotation: { level: 'candidates', reason: 'repeated' } }), suggestion('c', { constraintReason: HELD })];
  for (const local of [true, false]) expect(standingBatchSuggestions(rows.map((row, index) => ({ ...row, blockId: `blk-${index}` })), local).map((row) => row.findingId)).toEqual(['a']);
});

it('joins retained sources by the result identity, also where the model wrote the quotation in another width', () => {
  const findings = [{ findingId: 'other', blockId: 'blk', quote: '合成（甲）' }, { findingId: 'own', blockId: 'blk', quote: '合成(甲)' }] as unknown as ResearchEvidenceBookProjection['findings'];
  expect(researchFindingOf({ findings }, { blockId: 'blk', quote: '合成（甲）', sourceFindingId: 'own' })!.findingId).toBe('own');
  expect(researchFindingOf({ findings }, { blockId: 'blk', quote: '合成（甲）' })!.findingId).toBe('other');
});
