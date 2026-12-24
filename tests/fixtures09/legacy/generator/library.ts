// 用某一代旧服务自己的代码造一个小旧库。参数：<数据目录> <旧代码目录> <输入目录> <版本>
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { EditorialStore as Store } from '@old/src/service/store.js';
import * as execution from '@old/src/service/analysis/execution.js';
import { ReviewRunDriver } from '@old/src/service/review/review-run-driver.js';
import { fixtureEntryKey, loadModelFixture } from '@old/src/service/provider/model-fixture.js';
import { resolveSourceCheckoutLaunchPolicy } from '@old/src/service/launch-policy.js';
import { initialEvaluationObservationSetDigest, initialEvaluationSynthesisRequestDigest } from '@old/src/service/evaluation/initial-evaluation-contract.js';
import { taskSynopsisRequestDigest } from '@old/src/service/analysis/baseline-synopsis.js';
import { BASELINE_ANALYSIS_TASK_GOAL } from '@old/src/shared/protocol.js';
import { buildCorpusSource } from '@old/tests/fixtures/docx-fidelity/builder.js';
import { importSample1Book, pinEditorialWorkspaceProfileRevision2, recordMissingCredentialConnection } from '@old/tests/support/sample1-baseline.js';
import { writeSyntheticDocx } from '@old/tests/support/synthetic-docx.js';
import { extra } from './extra.js';
import { returned } from './returned.js';
import { tally } from './tally.js';

const EditorialStore: any = Store;
const [dataRoot, codeRoot, inputRoot, version, killed] = process.argv.slice(2) as [string, string, string, string, string?];
/** 异常退出样本：分析跑到第三个单元、请求已经发出时，整个进程被强行结束。 */
const crash = killed === 'crash'; let armed = false;
await mkdir(inputRoot, { recursive: true });
const fixtures = join(codeRoot, 'tests', 'fixtures', 'model');
const fixtureOf = (name: string): Promise<any> => loadModelFixture(fixtures, name) as any;
export const graphemes = (text: string) => [...new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(text)].map(s => s.segment);

const outcome: { step: string; ok: boolean; error?: string }[] = [];
export async function step(name: string, run: () => unknown): Promise<any> {
  try { const value = await run(); outcome.push({ step: name, ok: true }); return value; }
  catch (error: any) {
    outcome.push({ step: name, ok: false, error: `${error?.code ?? ''} ${error?.message ?? error}`.slice(0, 400) });
    if (process.env.TRACE) console.error(name, error);
    return undefined;
  }
}

const [baseline, review, evaluation, editorialReview] = await Promise.all([
  'sample1-recorded-v41-baseline', 'sample1-recorded-v41-review-typos-and-usage', 'sample1-recorded-v41-evaluation-initial', 'sample1-recorded-v2-editorial-quality-review',
].map(name => fixtureOf(name).catch(() => null)));
/** 先按请求摘要找录好的应答；找不到时，从 pool 里按单元序号依次取，好让换了书名、换了上下文的同一类任务也能走完。 */
class Answers extends Map<string, any> {
  pool: any[] = []; #used = new Map<any, string>(); #asked = '';
  override get(key: string) {
    if (armed && key.startsWith('3:')) process.kill(process.pid, 'SIGKILL');
    const exact = super.get(key); const before = this.#asked; this.#asked = key;
    // 真正取应答时，旧代码总是先问带次数的键、再问不带次数的键；只问后者的是探测，不能消耗应答。
    if (exact !== undefined || key.includes('#') || this.pool.length === 0 || !before.startsWith(`${key}#`)) return exact;
    const [ordinal, requestDigest] = key.split(':');
    const candidates = this.pool.filter(e => String(e.unitOrdinal) === ordinal);
    
    const entry = candidates.find(e => this.#used.get(e) === key) ?? candidates.find(e => !this.#used.has(e)) ?? (ordinal === '0' ? undefined : candidates.at(-1));
    if (entry === undefined) return undefined;
    
    this.#used.set(entry, key); const { capture: _c, ...rest } = entry; return { ...rest, requestDigest };
  }
  refill(entries: Iterable<any>) { this.pool = [...entries]; this.#used.clear(); }
}
const fixture: any = { ...baseline, entries: new Answers(baseline.entries) };
const bind = (entry: any, requestDigest: string) => {
  const { capture: _capture, ...rest } = entry;
  fixture.entries.set((fixtureEntryKey as any)(rest.unitOrdinal, requestDigest, rest.attempt), { ...rest, requestDigest });
};
for (const entry of review.entries.values()) bind(entry, entry.requestDigest);
const policy: any = await resolveSourceCheckoutLaunchPolicy(codeRoot);

if (crash) { const first = await EditorialStore.open(dataRoot, codeRoot); first.markCleanShutdown(); first.close(); }
const store: any = await EditorialStore.open(dataRoot, codeRoot, {
  induceUnprovableReconciliation: false, persistLegacyReviewedDraft: false, induceReimportProofTamper: false,
  induceAbandonObjectRemovalFailure: false, interruptAfterAbandonObjectRemoval: false,
  baselineAnalysisRoute: { fixtureIdentity: fixture.identity, fixtureSha256: fixture.sha256, fixtureLineage: fixture.lineage, reviewContractVersion: 1 },
});
const requestGovernor = new (execution as any).ModelRequestGovernor();
const owner = new (execution as any).BaselineAnalysisExecutionOwner({
  requestGovernor, ledger: store.baselineAnalysisLedger, launchPolicy: policy, fixture,
  secretResolver: { resolve: async () => null },
});
const steps = store.reviewRunDriveSteps;
const summaryEntry = [...(editorialReview?.entries.values() ?? [])].find((e: any) => e.response.kind === 'unit-result' && e.response.text.includes('ai7.review.run-synthesis-result/1')) as any;
const driver = new (ReviewRunDriver as any)({ ...steps, start(reviewRunId: string, categoryId: string) {
  const handoff = steps.start(reviewRunId, categoryId);
  if (categoryId === 'run-synthesis' && handoff !== null && summaryEntry) bind(summaryEntry, handoff.ledger.definition.crossUnit.step.requestDigest([]));
  return handoff;
} }, owner);

async function finish(create: () => any, advance: (id: string) => any) { let work = create(); while (!work.done) work = advance(work.workId); return work.projection; }
export const context: any = { baseline, goal: BASELINE_ANALYSIS_TASK_GOAL, store, owner, driver, fixture, bind, fixtureOf, policy, dataRoot, codeRoot, inputRoot, version, step, finish, graphemes, requestGovernor };

const windowOf = (doc: any) => store.getManuscriptWindow(doc.manuscriptId, doc.branchId, null);
export function type(doc: any, blockId: string, from: number, to: number, insertText: string) {
  const w = windowOf(doc); const block = w.blocks.find((b: any) => b.blockId === blockId);
  return store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: doc.manuscriptId, branchId: doc.branchId, baseRevisionId: w.revisionId,
    expectedJournalSequence: w.journalSequence, windowStartBlockId: w.blocks[0].blockId, blockId, baseBlockDigest: block.digest, fromGrapheme: from, toGrapheme: to, insertText });
}
export function mark(doc: any, blockId: string, from: number, to: number, kind: string, more: any = {}) {
  const w = windowOf(doc); const block = w.blocks.find((b: any) => b.blockId === blockId);
  return store.createEditorialMark({ manuscriptId: doc.manuscriptId, branchId: doc.branchId, windowStartBlockId: w.blocks[0].blockId, clientMarkId: randomUUID(),
    baseRevisionId: w.revisionId, expectedJournalSequence: w.journalSequence, blockId, baseBlockDigest: block.digest, fromGrapheme: from, toGrapheme: to,
    selectedText: graphemes(block.text).slice(from, to).join(''), kind, highlightColor: null, body: '', proposedText: null, rationale: null, ...more });
}
export async function importBook(path: string, title: string) {
  const commitId = randomUUID();
  const staged = await store.stageSelectedManuscript(randomUUID(), path);
  const choice = staged.targetChoices.find((c: any) => c.kind === 'new-book');
  const tracked = staged.wordTrackedChanges === undefined ? undefined : { mode: 'suggestions', learnFromEdits: true, acceptedBaselineConfirmed: false };
  const prepared = store.prepareNewBookReview(staged.draftId, staged.draftVersion, { kind: 'new-book', choiceId: choice.id, confirmedTitle: title }, true, 'retain', tracked);
  const done = await store.commitNewBookImport({ draftId: staged.draftId, expectedDraftVersion: prepared.draftVersion, reviewDigest: prepared.reviewDigest, commitId });
  await store.acknowledgeImportCompletion(commitId);
  return done;
}
export async function importSource(bookId: string, path: string) {
  const staged = await store.stageSelectedManuscript(randomUUID(), path);
  const prepared = store.prepareSourceImportReview(staged.draftId, staged.draftVersion, { kind: 'existing-book', bookId, relationship: 'source-only', reuseSourceVersionId: null });
  const commitId = randomUUID();
  const done = await store.commitSourceImport({ draftId: staged.draftId, expectedDraftVersion: prepared.draftVersion, reviewDigest: prepared.reviewDigest, commitId });
  await store.acknowledgeImportCompletion(commitId);
  return done.sourceVersionId;
}
Object.assign(context, { windowOf, type, mark, importBook, importSource });

/** 乙：带图片、脚注、批注、修订、表格的合成 Word。 */
async function illustratedSource() { const path = join(inputRoot, 'illustrated.docx'); await writeFile(path, await buildCorpusSource('synthetic')); return path; }
/** 丙：自拟短稿，有表情、组合字和多级标题。 */
async function importShort() {
  const smallPath = context.smallPath = join(inputRoot, 'small.docx');
  await writeSyntheticDocx(smallPath, { coreTitle: '样例书丙', paragraphs: [
    { text: '样例书丙', style: 'Title' }, { text: '第一章 码头', style: 'Heading1' },
    { text: '清晨的码头上，老船工把缆绳绕了三圈，才抬头去看远处的灯塔。' },
    { text: '表情👩‍👩‍👧与组合字e\u0301、𠮷野家的𠮷，都按一个字来数。' },
    { text: '第一节 缆绳', style: 'Heading2' }, { text: '缆绳是新换的，麻丝里还留着桐油的气味，摸上去有些粘手。' }, { text: '他说这根绳子至少能用三年，三年以后再说三年以后的事。' },
    { text: '第二节 灯塔', style: 'Heading2' }, { text: '灯塔在雾里亮了一下，又暗下去，像有人在很远的地方眨眼睛。' },
    { text: '第二章 归航', style: 'Heading1' }, { text: '傍晚船队陆续回来，码头上渐渐有了人声、秤声和孩子的笑声。' }, { text: '老船工数了数桅杆，一根不少，这才慢慢往家里走去。' },
  ] });
  return importBook(smallPath, '样例书丙');
}

let failure: unknown;
try {
  // 甲：公开样书 sample1，走完基线分析、审阅、初评
  const book: any = context.book = await importSample1Book(store, codeRoot, '样例书甲');
  await pinEditorialWorkspaceProfileRevision2(store, book.bookId);
  recordMissingCredentialConnection(store, '样例连接');
  await step('基线分析', async () => {
    const p = await finish(() => store.createBaselineAnalysisPreparationWork(book.bookId, BASELINE_ANALYSIS_TASK_GOAL, null, policy), id => store.advanceBaselineAnalysisPreparationWork(id));
    for (const unit of p.coverageManifest.units) {
      const entry = [...baseline.entries.values()].find((a: any) => a.unitOrdinal === unit.ordinal);
      bind(entry, store.baselineAnalysisLedger.definition.requestDigest(unit.ordinal, unit.digest));
    }
    const started = store.authorizeBaselineAnalysis(book.bookId, p.taskIntent.taskIntentId, p.planEnvelope.digest);
    if (crash) {
      const d = await importShort(); const w = windowOf(d); const b = w.blocks.find((x: any) => x.text.includes('清晨的码头')); type(d, b.blockId, 0, 0, '那天，');
      mark(d, b.blockId, 3, 5, 'annotation', { body: '强行结束前刚写的批注。' });
      await store.stageSelectedManuscript(randomUUID(), await illustratedSource());
      armed = true;
    }
    owner.admitAndDispatch(started.dispatchRunRecordId); await owner.whenIdle();
    if (!store.inspectBaselineAnalysis(book.bookId).resultSetRevision) throw Error('没有结果');
  });
  context.reviewRunId = await step('审阅并出报告', async () => {
    const p = await finish(() => store.createReviewRunPreparationWork(book.bookId, ['typos-and-usage'], { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, policy), id => store.advanceReviewRunPreparationWork(id));
    const run = p.run;
    store.authorizeReviewRun(book.bookId, run.reviewRunId, run.categories.flatMap((c: any) => c.planEnvelopeDigest === null ? [] : [{ categoryId: c.categoryId, planEnvelopeDigest: c.planEnvelopeDigest }]));
    await driver.drive(run.reviewRunId);
    const done = store.generateReviewReport(book.bookId, run.reviewRunId).run;
    if (done.findings.length === 0) throw Error('没有发现');
    return run.reviewRunId;
  });
  await step('初评', async () => {
    const p = await finish(() => store.createInitialEvaluationPreparationWork(book.bookId, policy), id => store.advanceInitialEvaluationPreparationWork(id));
    const definition = store.initialEvaluationLedger.definition;
    const closed = p.coverageManifest.units.map((unit: any) => {
      const entry: any = [...evaluation.entries.values()].find((a: any) => a.unitOrdinal === unit.ordinal);
      bind(entry, definition.requestDigest(unit.ordinal, unit.digest));
      return { unitOrdinal: unit.ordinal, result: JSON.parse(entry.response.text) };
    });
    const synthesis = [...evaluation.entries.values()].find((e: any) => e.unitOrdinal === 0 && e.response.kind === 'unit-result' && e.response.text.includes('ai7.evaluation.synthesis-result/2'));
    const base = (initialEvaluationSynthesisRequestDigest as any)(p.planEnvelope.promptContractDigest, (initialEvaluationObservationSetDigest as any)(closed));
    bind(synthesis, base);
    try { bind(synthesis, (taskSynopsisRequestDigest as any)(base, p.executionPlan?.baselineSynopsisContext)); } catch { /* 旧一些的版本没有这一层 */ }
    const started = store.authorizeInitialEvaluation(book.bookId, p.taskIntent.taskIntentId, p.planEnvelope.digest);
    owner.admitOrQueue(started.dispatchRunRecordId, store.initialEvaluationLedger); await owner.whenIdle();
    if (!store.inspectEvaluation(book.bookId, null).initial.latest) throw Error('没有初评');
  });
  context.illustrated = await step('导入带批注和修订的 Word', async () => importBook(context.illustratedPath = await illustratedSource(), '样例书乙'));
  context.small = await step('导入自拟短稿', importShort);
  await extra(context);
} catch (error) { failure = error; }
finally {
  const stopped = driver.dispose(); await owner.dispose(); await stopped; requestGovernor.close(); await requestGovernor.whenIdle();
  store.markCleanShutdown(); store.close();
}
if (failure) console.error('FATAL', failure);
try { await returned(context); } catch (error: any) { await step('返稿往来收尾', () => { throw error; }); }
await tally(dataRoot, inputRoot, version, outcome);
if (failure) process.exitCode = 1;
