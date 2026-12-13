import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BaselineAnalysisExecutionOwner, ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { parseFactualReviewUnitMessageHeader } from '../../src/service/analysis/factual-review-contract.js';
import { INITIAL_EVALUATION_SYNTHESIS_RESULT_SCHEMA, INITIAL_EVALUATION_UNIT_RESULT_SCHEMA, parseInitialEvaluationUnitMessageHeader } from '../../src/service/evaluation/initial-evaluation-contract.js';
import { READERS_REPORT_SYNTHESIS_RESULT_SCHEMA, READERS_REPORT_UNIT_RESULT_SCHEMA, parseReadersReportSynthesisMessageHeader, parseReadersReportUnitMessageHeader } from '../../src/service/evaluation/readers-report-contract.js';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { SEARCH_BACKENDS } from '../../src/service/provider/search-backends.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore } from '../../src/service/store.js';
import type { LaunchPolicyProjection, RunReportProjection, ServiceOperationMap } from '../../src/shared/protocol.js';
import { parseWritingSynthesisMessageHeader, parseWritingUnitMessageHeader, WRITING_SYNTHESIS_RESULT_SCHEMA, WRITING_UNIT_RESULT_SCHEMA } from '../../src/service/writing/writing-contract.js';
import { answerWire, readWire, WIRE_USAGE, type NativeRoute, type WireAnswer, type WireRequest } from './native-web-run.js';
import { sample1Seed } from './sample1-seed.js';
import { createServiceTestRoots, type ServiceTestRoots } from './temp-data-root.js';

/** The synthetic public page a claim is checked against, and the words it holds. */
export const PAGE = 'https://museum.example.org/zun';
export const HELD = '它现藏湖北省博物馆';
const SERVICE = SEARCH_BACKENDS.find((entry) => entry.id === 'search-tinyfish')!;
const seeded = sample1Seed({ title: 'sample1 联网失败与改用' });

export type Turn = 'extraction' | 'claim' | 'unit' | 'other';
/** What a request is answered with: one synthetic answer, a ready response, or an error the transport throws. */
export type Reply = WireAnswer | Response | Error | null;

/**
 * #1771 W3: one admitted sample1 Book with the real store, v39 policy, harness, gate, ledger and evidence. Only the transport
 * is captured: every provider answer, page and credential is synthetic, and an address nobody registered is refused.
 */
export class NativeWebBook {
  sent: Array<{ readonly kind: Turn; readonly wire: WireRequest }> = [];
  pages: string[] = [];
  searchServices: string[] = [];
  /** Answers the nth request of its kind; `null` takes the ordinary answer. */
  reply: (wire: WireRequest, nth: number, kind: Turn) => Reply = () => null;
  evidence: Array<Parameters<EditorialStore['recordResearchEvidence']>[0]> = [];
  readonly #governor = new ModelRequestGovernor();
  #owner: BaselineAnalysisExecutionOwner | null = null;

  private constructor(readonly roots: ServiceTestRoots, readonly store: EditorialStore, readonly bookId: string, readonly route: NativeRoute, readonly policy: LaunchPolicyProjection) {}

  static async open(route: NativeRoute, settings: { readonly saved?: boolean } = {}): Promise<NativeWebBook> {
    const roots = await createServiceTestRoots('ai7-native-web-w3-'), seed = await seeded();
    seed.place(roots.dataRoot);
    const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    const { credentialReference } = store.saveModelServiceConnection('合成模型连接', null, 'ready', route);
    store.selectModelServiceRoute(route);
    const allowed = ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find((entry) => entry.route === route)!, binding = { ...allowed, credentialReference };
    const policy = resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', binding);
    const book = new NativeWebBook(roots, store, seed.book.bookId, route, policy);
    if (settings.saved === true) book.saveService();
    const launch = { operationalScope: 'ordinary-production' as const, policy, live: { ...binding, scope: 'ordinary-production' as const, runBudgetCeiling: 'unset' as const } };
    for (const ledger of [store.baselineAnalysisLedger, store.factualReviewLedger, store.initialEvaluationLedger]) ledger.bindLaunch(launch);
    book.#owner = new BaselineAnalysisExecutionOwner({ requestGovernor: book.#governor, ledger: store.factualReviewLedger, launchPolicy: policy, fixture: null,
      secretResolver: { resolve: async () => 'placeholder-not-a-credential' }, production: { scope: 'ordinary-production', nativeFetch: book.#fetch }, currentLaunchPolicy: () => policy,
      productionPolicyFor: (frozen) => resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', frozen),
      researchEvidence: (evidence) => { book.evidence.push(evidence); store.recordResearchEvidence(evidence); },
      factualRunStart: (start) => { store.recordFactualRunAssurance({ ...start, offline: false }); } });
    return book;
  }

  async close(): Promise<void> {
    await this.#owner?.dispose(); this.store.close(); this.#governor.close(); await this.#governor.whenIdle(); await this.roots.dispose();
  }

  get model(): string { return String(ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find((entry) => entry.route === this.route)!.model); }
  get owner(): BaselineAnalysisExecutionOwner { return this.#owner!; }

  /** Save the one search service a switch may go to. */
  saveService(): void {
    const { credentialReference } = this.store.getSearchBackendConnections().find((entry) => entry.backendId === 'search-tinyfish')!;
    this.store.saveSearchBackendCredential('search-tinyfish', credentialReference, 'ready');
    this.store.selectSearchBackend('search-tinyfish', undefined, false);
  }

  readonly #fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.href === PAGE) { this.pages.push(url.href); return new Response(`<html><head><meta charset="utf-8"></head><body><p>${HELD}。</p></body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8' } }); }
    if (url.hostname === SERVICE.host) { this.searchServices.push(SERVICE.id); return Response.json({ results: [{ title: '馆藏', url: PAGE, snippet: '馆藏页。' }] }); }
    if (init?.body === undefined) { this.pages.push(url.href); return new Response('', { status: 404 }); }
    const wire = readWire(this.route, JSON.parse(String(init.body)) as Record<string, unknown>);
    const { kind, ordinary } = ordinaryAnswer(wire);
    const nth = this.of(kind).length;
    this.sent.push({ kind, wire });
    const reply = this.reply(wire, nth, kind) ?? ordinary;
    if (reply instanceof Error) throw reply;
    return reply instanceof Response ? reply : answerWire(this.route, this.model, reply);
  };

  of(kind: Turn): WireRequest[] { return this.sent.filter((entry) => entry.kind === kind).map((entry) => entry.wire); }

  launch(categoryIds: readonly string[] = ['factual-review'], extra: Partial<ServiceOperationMap['launchReviewRun']['input']> = {}): string {
    return this.store.launchReviewRun({ bookId: this.bookId, clientCommandId: randomUUID(), categoryIds, scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null },
      ...(categoryIds.includes('factual-review') ? { evidenceAssuranceLevel: 'standard' as const } : {}), ...extra }, this.policy).projection.run!.reviewRunId;
  }

  /** Drive one launched review to its end and read the account of one category's Run. */
  async drive(reviewRunId: string, categoryId = 'factual-review'): Promise<SettledReview> {
    const driver = new ReviewRunDriver(this.store.reviewRunDriveSteps, this.owner);
    try { await driver.driveLaunch(reviewRunId); } finally { await driver.dispose(); }
    const runRecordId = this.read<string>('SELECT run_record_id FROM review_run_category_events WHERE review_run_id = ? AND category_id = ? AND run_record_id IS NOT NULL ORDER BY rowid DESC LIMIT 1', reviewRunId, categoryId);
    const outcome = this.store.executionLedgerForRun(runRecordId).inspect(this.bookId).taskOutcome!;
    const { results } = this.store.inspectFactualVerification({ bookId: this.bookId, reviewRunId, after: null, chapterBlockId: null, outcome: null, severity: null, sourceCondition: null, actionNeed: null });
    return { reviewRunId, runRecordId, report: outcome.report!, verdicts: results.map((result) => result.states.factualVerification), findingIds: results.map((result) => result.findingId) };
  }
  async check(categoryId = 'factual-review'): Promise<SettledReview> { return this.drive(this.launch([categoryId]), categoryId); }

  /** One 初评, or the same Task started by a switch, settled; its Run's id. */
  async evaluate(input: Omit<ServiceOperationMap['launchInitialEvaluation']['input'], 'bookId'> = { seriesId: null, materialIds: [], clientCommandId: randomUUID() }): Promise<string> {
    return this.settle(this.store.launchInitialEvaluation({ ...input, bookId: this.bookId }, this.policy));
  }
  /** One 审稿意见 over the latest 定稿 version, settled; its Run's id. */
  async report(template: ServiceOperationMap['launchReadersReport']['input']['template']): Promise<string> {
    return this.settle(this.store.launchReadersReport({ bookId: this.bookId, template, materialIds: [], clientCommandId: randomUUID() }, this.policy));
  }
  /** One writing Task of one type, settled; its Run's id. */
  async write(typeId: string): Promise<string> {
    return this.settle(this.store.launchWritingTask({ bookId: this.bookId, typeId, audience: '普通读者', channel: '合成渠道', requirements: null, materialIds: [], clientCommandId: randomUUID() }, this.policy));
  }
  private async settle({ runRecordId }: { readonly runRecordId: string }): Promise<string> {
    this.owner.admitAndDispatch(runRecordId, this.store.executionLedgerForRun(runRecordId));
    await this.owner.whenIdle();
    return runRecordId;
  }

  read<Value>(sql: string, ...values: string[]): Value {
    const db = new DatabaseSync(join(this.roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
    try { return Object.values(db.prepare(sql).get(...values) ?? [undefined])[0] as Value; } finally { db.close(); }
  }

  /** The frozen provider plan of one Run. */
  plan(runRecordId: string): string {
    return this.read("SELECT p.canonical_json FROM analysis_plan_records p JOIN analysis_run_records r USING(task_intent_id) WHERE r.run_record_id = ? AND p.component = 'provider-resolution-plan'", runRecordId);
  }

  /**
   * What one Run was charged: the requests its ledger admitted, and the requests its report's tokens pay for. Every synthetic
   * answer costs the same, so the second is a whole number and equals the answered requests exactly when nothing is counted twice.
   */
  charged({ runRecordId, report }: SettledReview): { readonly admitted: number; readonly paid: number } {
    const admitted = this.read<number>("SELECT count(*) FROM analysis_run_states WHERE run_record_id = ? AND json_extract(canonical_json, '$.requestAdmission.data.event.kind') = 'admit'", runRecordId);
    const tokens = Object.entries(report.usagePerStage).filter(([stage]) => stage !== 'platform-tools').reduce((sum, [, usage]) => sum + (usage as { inputTokens: number }).inputTokens, 0);
    return { admitted, paid: tokens / WIRE_USAGE.input };
  }
  /** The requests of the factual Run itself: the review's closing summary is a Run of its own. */
  get requests(): number { return this.sent.filter(({ wire }) => !wire.user.includes('ai7.review.run-synthesis-input/1')).length; }
}

export interface SettledReview {
  readonly reviewRunId: string;
  readonly runRecordId: string;
  readonly report: RunReportProjection;
  readonly verdicts: readonly string[];
  readonly findingIds: readonly string[];
}

/** One exact quotation from the unit's own blocks, cut while the case runs. */
function quoteOf(unit: string): { quote: string; blockOrdinal: number } {
  const lines = unit.split('\n').filter((line) => /^\[blk_/u.test(line)), own = unit.slice(unit.indexOf('以下为本单元需要核查的内容块'));
  for (const [index, line] of lines.entries()) {
    const text = /^\[blk_[0-9a-f]{24}\] \([a-z]+(?: h\d)?\) (.{12,})$/u.exec(line)?.[1];
    if (text !== undefined && own.includes(line)) return { quote: text.slice(0, 8), blockOrdinal: index + 1 };
  }
  throw new Error('no synthetic quotation');
}

/** The claim a verification request names, whatever the native steps added after the frozen words. */
export const claimOf = (user: string): string | null => /^\{"[^\n]*?"claimId":"([^"]+)"/u.exec(user)?.[1] ?? null;

/** A claim's answer that names these pages as its support. */
export const claimText = (wire: WireRequest, pages: readonly string[]): string => JSON.stringify({ schema: 'ai7.factual-claim-verification-result/1', claimId: claimOf(wire.user),
  evidenceRelations: pages.map((sourceRef) => ({ sourceRef, relation: '支持', excerptRef: HELD, lineage: 'original' })), corrections: [] });

export function ordinaryAnswer(wire: WireRequest): { readonly kind: Turn; readonly ordinary: WireAnswer } {
  const header = parseFactualReviewUnitMessageHeader(wire.user);
  if (header !== null) return { kind: 'extraction', ordinary: { text: JSON.stringify({ schema: 'ai7.factual-claim-extraction/1', unitOrdinal: header.ordinal,
    assertions: header.ordinal !== 1 ? [] : [{ ...quoteOf(wire.user), assertionClass: 'real-world-fact', category: '机构', severity: 'A', question: '该器物现藏何处？', basis: '合成依据。' }] }) } };
  if (claimOf(wire.user) !== null) return { kind: 'claim', ordinary: { ...(wire.native.some((name) => /search/u.test(name)) ? { native: 'found' as const, page: PAGE } : {}), text: claimText(wire, [PAGE]) } };
  const evaluated = parseInitialEvaluationUnitMessageHeader(wire.user);
  if (evaluated !== null) return { kind: 'unit', ordinary: { text: JSON.stringify({ schema: INITIAL_EVALUATION_UNIT_RESULT_SCHEMA, unitOrdinal: evaluated.ordinal, observations: [] }) } };
  const passages = parseReadersReportUnitMessageHeader(wire.user);
  if (passages !== null) return { kind: 'unit', ordinary: { text: JSON.stringify({ schema: READERS_REPORT_UNIT_RESULT_SCHEMA, unitOrdinal: passages.ordinal, passages: [] }) } };
  if (parseReadersReportSynthesisMessageHeader(wire.user) !== null) return { kind: 'other', ordinary: { text: JSON.stringify({ schema: READERS_REPORT_SYNTHESIS_RESULT_SCHEMA,
    overall: '合成总体评价。', strengths: ['合成优点。'], problems: [], suggestions: [], conclusion: '修改后再议' }) } };
  const written = parseWritingUnitMessageHeader(wire.user);
  if (written !== null) return { kind: 'unit', ordinary: { text: JSON.stringify({ schema: WRITING_UNIT_RESULT_SCHEMA, unitOrdinal: written.ordinal, passages: [] }) } };
  if (parseWritingSynthesisMessageHeader(wire.user) !== null) return { kind: 'other', ordinary: { text: JSON.stringify({ schema: WRITING_SYNTHESIS_RESULT_SCHEMA,
    title: '合成标题', sections: [{ heading: '合成小标题', paragraphs: ['合成段落。'] }] }) } };
  const unit = parseReviewCategoryUnitMessageHeader(wire.user);
  if (unit !== null) return { kind: 'unit', ordinary: { text: JSON.stringify({ schema: 'ai7.editorial-review.unit-result/2', unitOrdinal: unit.ordinal, findings: [] }) } };
  if (wire.user.startsWith('评估综合')) return { kind: 'other', ordinary: { text: JSON.stringify({ schema: INITIAL_EVALUATION_SYNTHESIS_RESULT_SCHEMA,
    items: [...wire.user.matchAll(/([a-z-]+)（满分 (\d+)）/gu)].map(([, itemId, full]) => ({ itemId, score: Math.floor(Number(full) / 2), comment: '合成评语。' })), strengths: ['合成优点。'], weaknesses: [], nextStep: null, suggestedConclusion: null, market: null }) } };
  return { kind: 'other', ordinary: { text: JSON.stringify({ schema: 'ai7.analysis.run-report-reflection-result/1', items: [{ suggestion: '复查核查结果。', basis: '合成回归账目。' }] }) } };
}

/** One Claude answer from blocks written by hand, for what one response can hold at once. */
export function claudeAnswer(model: string, content: readonly Record<string, unknown>[], charges: { readonly searches?: number; readonly reads?: number; readonly paused?: boolean } = {}): Response {
  return Response.json({ model, role: 'assistant', stop_reason: charges.paused === true ? 'pause_turn' : 'end_turn', content,
    usage: { input_tokens: WIRE_USAGE.input, output_tokens: WIRE_USAGE.output, server_tool_use: { web_search_requests: charges.searches ?? 0, web_fetch_requests: charges.reads ?? 0 } } });
}
const called = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'server_tool_use', id, name, input });
/** One Claude search call with its result; `page: null` is a failure inside the answer. */
export const claudeSearch = (id: string, page: string | null): Record<string, unknown>[] => [called(id, 'web_search', { query: '合成查询' }),
  { type: 'web_search_tool_result', tool_use_id: id, content: page === null ? { type: 'web_search_tool_result_error', error_code: 'unavailable' } : [{ type: 'web_search_result', url: page, title: '合成页面', encrypted_content: 'ENCRYPTED' }] }];
/** One Claude page reading with its result. */
export const claudeRead = (id: string, url: string, works: boolean): Record<string, unknown>[] => [called(id, 'web_fetch', { url }),
  { type: 'web_fetch_tool_result', tool_use_id: id, content: works ? { type: 'web_fetch_result', url, content: { type: 'document', source: { type: 'text', media_type: 'text/plain', data: HELD }, title: '合成页面' } }
    : { type: 'web_fetch_tool_result_error', error_code: 'url_not_accessible' } }];
export const claudeText = (text: string): Record<string, unknown> => ({ type: 'text', text });
