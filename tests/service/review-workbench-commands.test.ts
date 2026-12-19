import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { workbenchCommands, type WorkbenchApi } from '../../src/renderer/workbench/adapters.js';
import { coverageOf, judgedMarks, leadOf } from '../../src/renderer/workbench/facts.js';
import { localMemory } from '../../src/renderer/workbench/memory.js';
import { WorkbenchStore } from '../../src/renderer/workbench/store.js';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { SEARCH_BACKENDS } from '../../src/service/provider/search-backends.js';
import { selectedProcedureForBook, withProcedureForRun } from '../../src/service/procedures/editable.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore } from '../../src/service/store.js';
import type { StartReady } from '../../src/renderer/workbench/contract.js';
import type { LaunchPolicyProjection, ProcedureDefinitionPin, ServiceOperationMap } from '../../src/shared/protocol.js';
import type { WholeReviewOperation, WholeReviewOperationMap } from '../../src/shared/protocol/whole-review.js';
import { capturedOrdinaryExecution } from '../support/captured-ordinary-transport.js';
import { CHAPTERS, importReadThroughBook, readThroughAnswer } from '../support/read-through-book.js';
import { importSample1Book, pinEditorialWorkspaceProfileRevision2 } from '../support/sample1-baseline.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

// The workbench's own commands and store over the real service store (Issue #1886): the offer, the brief, the start, the read-through's
// ledger and the decisions it shows are the records. The model is an in-process schedule; nothing opens a socket.
const SIX = ['local-text-check', 'typos-and-usage', 'style-and-format', 'plot-consistency', 'factual-review', 'read-through'];
let roots: ServiceTestRoots, governor: ModelRequestGovernor;
let closing: Array<() => Promise<void>>;
beforeEach(async () => { roots = await createSeededServiceTestRoots('ai7-review-workbench-'); governor = new ModelRequestGovernor(); closing = []; });
afterEach(async () => { for (const close of closing.reverse()) await close(); governor.close(); await governor.whenIdle(); await roots.dispose(); });

async function open() {
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, readThroughAnswer);
  const driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner);
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    const stopped = driver.dispose(); await capture.owner.dispose(); await stopped;
    try { store.markCleanShutdown(); } finally { store.close(); }
  };
  closing.push(close);
  return { store, driver, close, policy: capture.policy as LaunchPolicyProjection };
}
type Session = Awaited<ReturnType<typeof open>>;

/** 事实核查 needs a search service before a whole review may start; a synthetic one is bound and never called. */
function bindSearch(store: EditorialStore): void {
  const search = SEARCH_BACKENDS.find((entry) => entry.id === 'search-tinyfish')!;
  store.saveSearchBackendCredential(search.id, store.getSearchBackendConnections().find((entry) => entry.backendId === search.id)?.credentialReference ?? null, 'ready');
  store.selectSearchBackend(search.id);
}

/** The calls the window makes, answered by the same store operations the service's request loop calls. */
function apiOf({ store, policy }: Session, bookId: string, connectivity?: 'offline'): WorkbenchApi {
  const whole = <Name extends WholeReviewOperation>(name: Name) => async (input: WholeReviewOperationMap[Name]['input']) => await store.wholeReview(name, input as never, false) as WholeReviewOperationMap[Name]['output'];
  return {
    inspectReviewWorkspace: async (input) => ({ ...store.inspectReviewWorkspace(bookId, input?.reviewRunId ?? null, undefined, { findingsAfterOrdinal: input?.findingsAfterOrdinal ?? null, categoryId: null, severity: null, status: null, chapterBlockId: null }), ...(connectivity === undefined ? {} : { connectivity }) }),
    previewTaskLaunch: async (input) => store.previewTaskLaunch({ ...input, bookId }, policy),
    launchReviewRun: async (input) => store.launchReviewRun({ ...input, bookId } as ServiceOperationMap['launchReviewRun']['input'], policy).projection,
    continueReviewRun: async () => { throw new Error('nothing here is continued'); },
    inspectBookBrief: async (input) => store.inspectBookBrief(input), updateBookBrief: async (input) => store.updateBookBrief(input),
    offerComprehensiveReview: whole('offerComprehensiveReview'), inspectReviewLedger: whole('inspectReviewLedger'), syncReviewLedger: whole('syncReviewLedger'), decideReviewLedger: whole('decideReviewLedger'),
  } as WorkbenchApi;
}
const counts = (): unknown => {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try { return { ...db.prepare('SELECT (SELECT count(*) FROM review_runs) runs, (SELECT count(*) FROM task_launch_snapshots) launches').get() }; } finally { db.close(); }
};

async function bench(session: Session, bookId: string, connectivity?: 'offline') {
  const commands = workbenchCommands(apiOf(session, bookId, connectivity), bookId), { manuscript } = await commands.readReview(null), noop = vi.fn(), started = vi.fn();
  const store = new WorkbenchStore({ scope: { bookId, manuscriptId: manuscript!.manuscriptId, branchId: manuscript!.branchId }, commands, memory: localMemory(undefined),
    host: { settle: async () => true, jump: async () => true, openComments: noop, openOutline: noop, openRun: noop, openSettings: noop, reimport: noop, started, setStatus: noop,
      errorMessage: (error, fallback) => (error as Error).message || fallback, errorCode: (error) => (error as { code?: string }).code ?? null } });
  closing.push(async () => store.destroy());
  store.setExecution({}, false);
  await store.refresh();
  return { store, commands, started };
}

/** The Book's everyday procedure choices as stored, and its own version of one check the editor wrote and chose. */
const choices = (): unknown[] => {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try { return db.prepare('SELECT book_id, executor_kind, version_id FROM procedure_run_choices ORDER BY 1, 2').all().map((row) => ({ ...row })); } finally { db.close(); }
};
/** The versions one Run is frozen under: its own snapshot's, and each model member's plan pin. */
function pinnedVersions(reviewRunId: string): { composite?: ProcedureDefinitionPin; local?: ProcedureDefinitionPin; members: Record<string, ProcedureDefinitionPin> } {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try {
    const run = JSON.parse(String(db.prepare('SELECT canonical_json FROM review_runs WHERE review_run_id = ?').get(reviewRunId)!.canonical_json)) as
      { composite?: { procedure: ProcedureDefinitionPin }; localPlan?: { procedure: ProcedureDefinitionPin }; categories: Array<{ categoryId: string; task: null | { taskIntentId: string } }> };
    const members = run.categories.filter((category) => category.task !== null && category.categoryId !== 'run-synthesis').map((category) => [category.categoryId,
      (JSON.parse(String(db.prepare('SELECT canonical_json FROM procedure_plan_pins WHERE task_intent_id = ?').get(category.task!.taskIntentId)!.canonical_json)) as { procedure: ProcedureDefinitionPin }).procedure] as const);
    return { ...(run.composite === undefined ? {} : { composite: run.composite.procedure }), ...(run.localPlan === undefined ? {} : { local: run.localPlan.procedure }), members: Object.fromEntries(members) };
  } finally { db.close(); }
}
const startInput = (plan: StartReady) => ({ procedureDefinition: plan.procedure, categoryIds: plan.categoryIds, scope: plan.scope, localCheck: plan.localCheck });
function ownVersion({ store }: Session, bookId: string, procedureId = 'ai7-procedure/review-typos-and-usage', editorInstruction = '方言对白不算语病。'): ProcedureDefinitionPin {
  const entry = store.procedureLibrary({ action: 'inspect' }).procedures.find((procedure) => procedure.procedureId === procedureId)!;
  const saved = store.procedureLibrary({ action: 'save', input: { procedureId, basedOn: { procedureId, version: entry.version, digest: entry.digest }, title: entry.document.title, editorInstruction, stages: entry.document.stages } })
    .procedures.find((procedure) => procedure.procedureId === procedureId)!;
  const pin = { procedureId, version: saved.version, digest: saved.digest };
  store.procedureLibrary({ action: 'select', bookId, procedure: pin });
  return pin;
}

describe('the review workbench on the real store', () => {
  it('leaves the Book’s own procedure choices as they were when the commission is opened, refused or closed', async () => {
    const session = await open(); bindSearch(session.store);
    const { bookId } = await importReadThroughBook(session.store, roots.inputRoot);
    ownVersion(session, bookId);
    const before = choices(), { store } = await bench(session, bookId);
    expect(before).toHaveLength(1);
    await store.openCommission();
    expect([store.get().commission.preview.state, choices()]).toEqual(['ready', before]);
    await expect(store.options.commands.previewStart({ plan: store.get().plan as StartReady, brief: { expectedVersion: 7 }, maxTotalTokens: null, executionConfig: {}, rememberedChoice: false, waitForNetwork: false })).rejects.toThrow();
    store.destroy();
    expect(choices()).toEqual(before);
  });

  it('asks before a book without chapter titles, previews without a record and starts five scans and the read-through once', async () => {
    const session = await open(); bindSearch(session.store);
    const { bookId } = await importSample1Book(session.store, roots.codeRoot, '工作台公开样书');
    await pinEditorialWorkspaceProfileRevision2(session.store, bookId);
    const { store, started } = await bench(session, bookId), before = counts();
    expect(store.lead()).toMatchObject({ action: 'full-review' });
    // sample1 has no chapter titles: nothing is planned until the editor says that is how the book is.
    await store.openCommission();
    expect([store.get().plan!.state, await store.start(), counts()]).toEqual(['needs-confirmation', false, before]);
    await store.confirmWithoutChapters();
    const { plan, commission } = store.get();
    expect([commission.problem, commission.preview.problem, commission.preview.state, counts()]).toEqual([null, null, 'ready', before]);
    expect(plan).toMatchObject({ state: 'ready', categoryIds: SIX, readThrough: true, scope: { kind: 'whole' } });
    store.setBudget(50_000);
    // The plan on screen is being read again for the new limit: a press before it stands starts nothing.
    expect([await store.start(), counts()]).toEqual([false, before]);
    await vi.waitFor(() => expect(store.get().commission.preview.state).toBe('ready'));
    const [pressed, again] = await Promise.all([store.start(), store.start()]);
    expect([store.get().commission.problem, pressed, again, started.mock.calls.length, counts()]).toEqual([null, true, false, 1, { runs: 1, launches: 1 }]);
    expect(store.get().full!.categories.map((category) => category.categoryId).sort()).toEqual([...SIX].sort());
    const view = coverageOf(store.get().full!, null);
    expect([view.scans.map((row) => row.checkId), view.reading.map((row) => row.checkId), view.complete]).toEqual([SIX.slice(0, 5), ['read-through'], false]);
  });

  it('starts under the brief its editor read, refuses an older one by name and keeps the words', async () => {
    const session = await open(); bindSearch(session.store);
    const { bookId } = await importReadThroughBook(session.store, roots.inputRoot), { store } = await bench(session, bookId);
    await store.openCommission();
    expect([store.get().plan!.state, store.get().brief!.view.version]).toEqual(['ready', 0]);
    store.editBrief({ genre: '长篇小说', stage: 'line-edit' });
    const other = store.get().brief!.view;
    session.store.updateBookBrief({ bookId, expectedVersion: 0, fields: { ...other.fields, protectedStyle: '保留有意断句' } });
    expect(await store.start()).toBe(false);
    expect([store.get().commission.problem, store.get().brief!.view.version, store.get().brief!.edited, counts()]).toEqual([expect.stringContaining('简报刚有了新版本'), 1, expect.objectContaining({ genre: '长篇小说' }), { runs: 0, launches: 0 }]);
    expect(await store.start()).toBe(true);
    const { run } = session.store.inspectBookBrief({ bookId, reviewRunId: store.get().full!.reviewRunId });
    expect(run!.use).toMatchObject({ version: 1, onlyThisRun: ['genre'], fields: { genre: '长篇小说', protectedStyle: '保留有意断句', stage: null } });
  });

  it('shows each judgement of the read-through once, records a decision and reads it back after a reopen', async () => {
    const session = await open(); bindSearch(session.store);
    const { bookId } = await importReadThroughBook(session.store, roots.inputRoot), { store } = await bench(session, bookId);
    await store.openCommission();
    expect(await store.start()).toBe(true);
    const reviewRunId = store.get().full!.reviewRunId;
    await session.driver.drive(reviewRunId);
    await store.refresh();
    const { ledger, full } = store.get();
    expect([store.get().readProblem, full!.reviewRunId, ledger?.key.primaryReviewRunId]).toEqual([null, reviewRunId, reviewRunId]);
    expect(coverageOf(full!, ledger).reading).toHaveLength(CHAPTERS.length);
    const named = (claim: string) => store.get().ledger!.judgments.find((judgment) => judgment.claim.startsWith(claim))!;
    expect(store.get().order).toHaveLength(ledger!.judgments.length);
    expect(named('她从未出镇')).toMatchObject({ standing: 'withdrawn', counterexample: { anchor: { state: 'verbatim', text: '十二岁那年在省城住过两年' } } });
    // The cards the read-through left on the text are these judgements, each once.
    const cards = session.store.inspectReviewWorkspace(bookId, reviewRunId).run!.findings.filter((finding) => finding.categoryId === 'read-through').map((finding) => finding.markId);
    expect([...judgedMarks(ledger).keys()].sort()).toEqual([...cards].sort());
    expect(new Set(judgedMarks(ledger).values())).toEqual(new Set([named('钥匙只有一把').judgmentId, named('旧账的十七笔').judgmentId]));
    expect(store.lead()).toMatchObject({ action: 'view-gaps' });

    const kept = named('旧账的十七笔').judgmentId;
    expect([named('旧账的十七笔').decision, store.canDecide()]).toEqual([null, true]);
    await store.decide(kept, 'keep-here');
    expect([store.get().deciding, store.judgment(kept)!.decision?.choice]).toEqual([null, 'keep-here']);
    expect(session.store.inspectReviewWorkspace(bookId, reviewRunId).run!.findings.every((finding) => finding.markStatus === 'open')).toBe(true);
    await session.close();

    const reopened = await open(), { store: second } = await bench(reopened, bookId);
    expect([second.get().readProblem, second.judgment(kept)!.decision?.choice, second.get().order.length]).toEqual([null, 'keep-here', ledger!.judgments.length]);
    // A choice made on the ledger as it stood before is refused by the service and never shown as recorded.
    const stale = second.get().ledger!;
    await second.options.commands.ledger!.decide({ ledgerId: stale.key.ledgerId, expectedRevision: stale.revision, clientCommandId: crypto.randomUUID(), subject: { kind: 'judgment', id: kept }, choice: 'withdraw', note: null });
    await second.decide(kept, 'reject');
    expect([second.get().deciding, second.judgment(kept)!.decision?.choice]).toEqual([{ id: kept, choice: 'reject', problem: expect.any(String) }, 'withdraw']);
  });

  it('keeps an offline start for the network, and a local check never counts as a whole review', async () => {
    const session = await open(); bindSearch(session.store);
    const { bookId } = await importReadThroughBook(session.store, roots.inputRoot), { store, commands } = await bench(session, bookId, 'offline');
    const local = await commands.startLocalCheck(store.get().workspace!, crypto.randomUUID());
    expect(local.run!.categories.map((category) => category.categoryId)).toEqual(['local-text-check']);
    await session.driver.drive(local.run!.reviewRunId);
    await store.refresh();
    expect(store.lead()).toMatchObject({ action: 'complete-review', line: '已查全书 1 类、1 待看、尚未全面审阅' });
    expect(leadOf({ ...store.get(), canDeliver: true })!.action).not.toBe('prepare-delivery');
    await store.openCommission();
    expect([await store.start(), store.get().commission.problem, store.get().full?.state, store.lead()?.line]).toEqual([true, null, 'waiting', '全面审阅已经保存，联网后开始']);
  });

  it('points at a chapter that is missing and starts nothing on it', async () => {
    const session = await open();
    const { bookId } = await importReadThroughBook(session.store, roots.inputRoot, '缺章样书', CHAPTERS.filter((_, index) => index !== 2)), { store } = await bench(session, bookId);
    expect(store.lead()).toMatchObject({ action: 'check-import', line: expect.stringContaining('缺少第 3 章') });
    await store.openCommission();
    const { plan } = store.get();
    expect(plan!.state === 'blocked' && plan!.problems[0]!.blockId).toEqual(expect.any(String));
    expect([await store.start(), counts()]).toEqual([false, { runs: 0, launches: 0 }]);
  });

  it('runs all six members under the offered version once, then gives the next single check the Book’s own version, also after a reopen', async () => {
    const session = await open(); bindSearch(session.store);
    const { bookId } = await importReadThroughBook(session.store, roots.inputRoot), own = ownVersion(session, bookId, 'ai7-procedure/review-style-and-format'), before = choices(), { store } = await bench(session, bookId);
    await store.openCommission();
    const offered = (store.get().plan as StartReady).procedure, input = { ...startInput(store.get().plan as StartReady), previewed: store.get().commission.preview.value!.startReceipt!, clientCommandId: crypto.randomUUID() };
    const run = session.store.launchReviewRun({ ...input, bookId }, session.policy);
    const again = session.store.launchReviewRun({ ...input, bookId }, session.policy);
    expect([again.repeated, again.projection.run!.reviewRunId === run.projection.run!.reviewRunId, counts(), choices()]).toEqual([true, true, { runs: 1, launches: 1 }, before]);
    const reviewRunId = run.projection.run!.reviewRunId;
    // 确定性检查 runs its member's own version, as every composite's does.
    expect(pinnedVersions(reviewRunId)).toEqual({ composite: offered, local: expect.objectContaining({ procedureId: 'ai7-procedure/local-text-check' }), members: Object.fromEntries(SIX.slice(1).map((categoryId) => [categoryId, offered])) });
    await session.driver.drive(reviewRunId);
    expect(session.store.inspectReviewWorkspace(bookId, reviewRunId).run!.categories.find((category) => category.categoryId === 'read-through')!.state).toBe('settled');
    await session.close();

    const reopened = await open();
    expect(choices()).toEqual(before);
    const single = reopened.store.launchReviewRun({ bookId, clientCommandId: crypto.randomUUID(), categoryIds: ['style-and-format'], scope: input.scope }, reopened.policy).projection.run!;
    expect([pinnedVersions(single.reviewRunId).members, choices()]).toEqual([{ 'style-and-format': own }, before]);
  });

  it('never lets a named version stand in for the Book’s choice outside that exact offer', async () => {
    const session = await open(); bindSearch(session.store);
    const { bookId } = await importReadThroughBook(session.store, roots.inputRoot), other = (await importReadThroughBook(session.store, roots.inputRoot, '另一本')).bookId;
    ownVersion(session, bookId);
    const before = choices(), { commands } = await bench(session, bookId), plan = await commands.readPlan(await commands.readReview(null), null) as StartReady;
    const library = session.store.procedureLibrary({ action: 'inspect' }).procedures, old = library.find((entry) => entry.procedureId === 'ai7-procedure/full-review')!;
    // A receipt is compared last, so each of these is refused for what it names and not for the plan nobody read.
    const attempt = (change: object, book = bookId) => () => session.store.launchReviewRun({ ...startInput(plan), previewed: '0'.repeat(64), ...change, bookId: book, clientCommandId: crypto.randomUUID() }, session.policy);
    const preview = (change: object) => () => session.store.previewTaskLaunch({ bookId, launch: { operation: 'launchReviewRun', input: { ...startInput(plan), ...change, clientCommandId: crypto.randomUUID() } } }, session.policy);
    const full = { procedureDefinition: { procedureId: old.procedureId, version: old.version, digest: old.digest }, categoryIds: old.document.members!.map((member) => member.categoryId) };
    for (const refused of [attempt(full), preview(full)]) expect(refused).toThrow(/改选其他工序版本/u);
    expect(attempt({ procedureDefinition: { ...plan.procedure, digest: '0'.repeat(64) } })).toThrow();
    expect(attempt({ procedureDefinition: { ...plan.procedure, version: 99 } })).toThrow();
    expect(attempt({ categoryIds: [...plan.categoryIds].reverse() })).toThrow(/全部成员/u);
    const chapter = session.store.inspectReviewWorkspace(bookId, null).scopeOptions.chapters.chapters[0]!.blockId;
    expect(attempt({ scope: { kind: 'chapters', fromChapterBlockId: chapter, toChapterBlockId: chapter } })).toThrow(/改选其他工序版本/u);
    expect([choices(), counts()]).toEqual([before, { runs: 0, launches: 0 }]);

    // A refusal leaves nothing behind for the next call, in this Book or another.
    expect(attempt({ brief: { expectedVersion: 7 } })).toThrow();
    expect(attempt(full, other)).toThrow(/改选其他工序版本/u);

    // An editor's newer version is what is offered from then on: the earlier one no longer runs by name, and a stopped one never does.
    const entry = library.find((candidate) => candidate.procedureId === plan.procedure.procedureId)!;
    const saved = session.store.procedureLibrary({ action: 'save', input: { procedureId: entry.procedureId, basedOn: plan.procedure, title: entry.document.title, editorInstruction: '方言对白不算语病。', stages: entry.document.stages } }).procedures.find((candidate) => candidate.procedureId === entry.procedureId)!;
    expect(attempt({})).toThrow(/改选其他工序版本/u);
    const newer = { procedureId: saved.procedureId, version: saved.version, digest: saved.digest };
    expect((await commands.readPlan(await commands.readReview(null), null) as StartReady).procedure).toEqual(newer);
    session.store.procedureLibrary({ action: 'stop', procedure: newer });
    expect(attempt({ procedureDefinition: newer })).toThrow(/已停用/u);
    expect([choices(), counts()]).toEqual([before, { runs: 0, launches: 0 }]);
  });

  it('holds one run’s version for that Book and that call only, and lets go of it when the call fails', async () => {
    const session = await open(); bindSearch(session.store);
    const { bookId } = await importReadThroughBook(session.store, roots.inputRoot), other = (await importReadThroughBook(session.store, roots.inputRoot, '另一本')).bookId, own = ownVersion(session, bookId);
    const { commands } = await bench(session, bookId), { procedure } = await commands.readPlan(await commands.readReview(null), null) as StartReady;
    const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true }), kind = 'editorial-review/typos-and-usage';
    const read = () => [selectedProcedureForBook(db, bookId, kind), selectedProcedureForBook(db, other, kind), selectedProcedureForBook(db, bookId, 'local-text-check'), selectedProcedureForBook(db, bookId, 'ai7.baseline-analysis')];
    try {
      expect(withProcedureForRun(db, bookId, procedure, read)).toEqual([procedure, null, null, null]);
      expect(() => withProcedureForRun(db, bookId, procedure, () => { throw new Error('refused inside'); })).toThrow('refused inside');
      expect(read()).toEqual([own, null, null, null]);
      expect(() => withProcedureForRun(db, bookId, { ...procedure, digest: '0'.repeat(64) }, read)).toThrow(/已变化/u);
    } finally { db.close(); }
  });

  it('refuses a missing chapter at the start itself, and a local check keeps its own procedure', async () => {
    const session = await open(); bindSearch(session.store);
    const whole = (await importReadThroughBook(session.store, roots.inputRoot)).bookId, broken = (await importReadThroughBook(session.store, roots.inputRoot, '缺章样书', CHAPTERS.filter((_, index) => index !== 2))).bookId;
    const own = ownVersion(session, whole, 'ai7-procedure/local-text-check', ''), before = choices(), { commands, store } = await bench(session, whole);
    const plan = await commands.readPlan(await commands.readReview(null), null) as StartReady;
    // Nobody previewed this one: the start alone reads the manuscript again.
    expect(() => session.store.launchReviewRun({ ...startInput(plan), previewed: '0'.repeat(64), bookId: broken, clientCommandId: crypto.randomUUID() }, session.policy)).toThrow(/缺少第 3 章/u);
    expect(counts()).toEqual({ runs: 0, launches: 0 });
    await commands.previewStart({ plan, brief: null, maxTotalTokens: null, executionConfig: {}, rememberedChoice: false, waitForNetwork: false });
    const local = await commands.startLocalCheck(store.get().workspace!, crypto.randomUUID());
    expect([pinnedVersions(local.run!.reviewRunId).local, choices()]).toEqual([own, before]);
  });
});
