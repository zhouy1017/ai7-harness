import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BRIEF_LOCAL_CHECK_REASON, BRIEF_ROUTE_REASON, EMPTY_BOOK_BRIEF, type BookBriefFields, type BookBriefLaunchChoice } from '../../src/shared/protocol/book-brief.js';
import { BaselineAnalysisExecutionOwner, ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { canonicalJson, sha256Hex } from '../../src/service/analysis/canonical.js';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore, StoreError } from '../../src/service/store.js';
import { configureDatabase } from '../../src/service/store-schema.js';
import { ADMITTED_BASELINE_DOCX, composeManuscriptDocx } from '../support/composed-fixture.js';
import { asEarlierRevision } from '../support/earlier-revision.js';
import { importSample1Book, pinEditorialWorkspaceProfileRevision2 } from '../support/sample1-baseline.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

// 本书编辑简报 (Issue #1872) over the real store, launch, policy, gate and driver. What a request carried is read from the body handed
// to a local transport, never from a label. The Books are admitted sample1 text; every name and every answer is authored here.

const WHOLE = { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } as const;
const LOCAL = { punctuation: 'chinese-prose', numerals: 'off', publication: 'unknown', numeralRules: [], numeralsConfirmed: false, excludedRanges: [],
  doubledEllipsisBlockIds: [], tables: { characters: true, variantWords: true, houseWordList: null, bookTerms: [] } } as const;
const BRIEF: BookBriefFields = { genre: '历史小说，兼有书信体', period: { background: '民国初年江南', scale: 'original' }, protectedStyle: '保留方言对白与有意断句', stage: 'proof', people: [] };

let roots: ServiceTestRoots, store: EditorialStore, governor: ModelRequestGovernor;
let owners: BaselineAnalysisExecutionOwner[], systems: string[];

beforeEach(async () => {
  roots = await createSeededServiceTestRoots('ai7-book-brief-');
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  governor = new ModelRequestGovernor(); owners = []; systems = [];
});
afterEach(async () => {
  for (const owner of owners) await owner.dispose();
  governor.close(); await governor.whenIdle(); store.close(); await roots.dispose();
});

const code = (operation: () => unknown): string => {
  try { operation(); } catch (error) { if (error instanceof StoreError) return error.code; throw error; }
  return 'no-error';
};
const briefOf = (bookId: string) => store.inspectBookBrief({ bookId, reviewRunId: null }).brief;
const save = (bookId: string, expectedVersion: number, fields: BookBriefFields) => store.updateBookBrief({ bookId, expectedVersion, fields });
const usedBy = (bookId: string, reviewRunId: string) => store.inspectBookBrief({ bookId, reviewRunId }).run!.use;
async function reopen(): Promise<void> { store.close(); store = await EditorialStore.open(roots.dataRoot, roots.codeRoot); }
function database<Value>(work: (db: DatabaseSync) => Value): Value {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
  try { configureDatabase(db); return work(db); } finally { db.close(); }
}

async function shortBook(title: string, startBlock = 1): Promise<string> {
  const path = join(roots.inputRoot, `${randomUUID()}.docx`);
  await composeManuscriptDocx(path, { source: ADMITTED_BASELINE_DOCX, startBlock, blocks: 8, title });
  const staged = await store.stageSelectedManuscript(randomUUID(), path);
  const review = store.prepareNewBookReview(staged.draftId, staged.draftVersion, { kind: 'new-book', choiceId: 'new-book', confirmedTitle: title }, false);
  const commitId = randomUUID();
  const commit = await store.commitNewBookImport({ draftId: staged.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest!, commitId });
  await store.acknowledgeImportCompletion(commitId);
  return commit.bookId;
}

/** Answers each unit with one finding that asks, with no replacement, as 原貌保留 tells the model to. */
async function transport(_url: string, init: { body: string }): Promise<Response> {
  const body = JSON.parse(init.body) as { model: string; messages: Array<{ role: string; content: string }> };
  systems.push(body.messages[0]!.content);
  const message = body.messages.findLast((entry) => entry.role === 'user')!.content;
  const header = parseReviewCategoryUnitMessageHeader(message);
  const line = message.split('\n').map((text) => /^\[([1-9][0-9]*)\] \[blk_[0-9a-f]{24}\] \(paragraph\) (.{10,80})$/u.exec(text)).find((match) => match != null);
  const content = header === null ? '{}' : JSON.stringify({ schema: 'ai7.editorial-review.unit-result/2', unitOrdinal: header.ordinal,
    findings: header.ordinal !== 1 || line == null ? [] : [{ quote: line[2], blockOrdinal: Number(line[1]), severity: 'note', note: '此处写法是否为当时用语，请向作者核对。' }] });
  return Response.json({ model: body.model, choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 40, completion_tokens: 20 } });
}

function policyNow() { return store.baselineAnalysisLedger.launch.policy!; }
function bindProduction(): void {
  const allowed = ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find((entry) => entry.route === 'opencode-go')!;
  const connection = store.getModelServiceRouteConnection(allowed.route) ?? store.saveModelServiceConnection('合成简报连接', null, 'ready', allowed.route);
  store.selectModelServiceRoute(allowed.route);
  const binding = { ...allowed, credentialReference: connection.credentialReference };
  const launch = { operationalScope: 'ordinary-production' as const, policy: resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', binding),
    live: { ...binding, scope: 'ordinary-production' as const, runBudgetCeiling: 'unset' as const } };
  store.baselineAnalysisLedger.bindLaunch(launch);
  store.factualReviewLedger.bindLaunch(launch);
}
async function productionBook(title = '合成简报之书'): Promise<string> {
  const book = await importSample1Book(store, roots.codeRoot, title);
  await pinEditorialWorkspaceProfileRevision2(store, book.bookId);
  bindProduction();
  return book.bookId;
}
const launchInput = (brief?: BookBriefLaunchChoice) => ({ clientCommandId: randomUUID(), categoryIds: ['typos-and-usage'], scope: WHOLE, ...(brief === undefined ? {} : { brief }) });
const launch = (bookId: string, brief?: BookBriefLaunchChoice): string => store.launchReviewRun({ ...launchInput(brief), bookId }, policyNow()).projection.run!.reviewRunId;
async function drive(reviewRunId: string): Promise<string[]> {
  const before = systems.length;
  const owner = new BaselineAnalysisExecutionOwner({ requestGovernor: governor, ledger: store.baselineAnalysisLedger, launchPolicy: policyNow(), fixture: null,
    secretResolver: { resolve: async () => 'synthetic-brief-placeholder' }, production: { scope: 'ordinary-production', nativeFetch: transport as unknown as typeof fetch },
    productionPolicyFor: (binding) => resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', binding) });
  owners.push(owner);
  const driver = new ReviewRunDriver(store.reviewRunDriveSteps, owner);
  try { await driver.drive(reviewRunId); } finally { await driver.dispose(); }
  return systems.slice(before);
}
const block = (system: string): string => /『本书编辑简报』[\s\S]*『本书编辑简报结束』/u.exec(system)?.[0] ?? '';

describe('the Book’s five fields', () => {
  it('opens with every field 未定, keeps each saved version through a restart, and refuses a save over a newer one', async () => {
    const bookId = await shortBook('当代都市爱情');
    expect(briefOf(bookId)).toEqual({ bookId, version: 0, recordedAt: null, fields: EMPTY_BOOK_BRIEF, offeredPeople: [] });
    expect(save(bookId, 0, EMPTY_BOOK_BRIEF)).toMatchObject({ outcome: 'unchanged', brief: { version: 0 } });
    expect(save(bookId, 0, { ...BRIEF, genre: '  历史小说，兼有书信体 ' })).toMatchObject({ outcome: 'recorded', completionLabel: '编辑简报已保存，下次启动生效' });
    expect(save(bookId, 1, BRIEF)).toMatchObject({ outcome: 'unchanged', brief: { version: 1 } });
    await reopen();
    expect(briefOf(bookId)).toMatchObject({ version: 1, fields: BRIEF });
    expect(save(bookId, 1, { ...BRIEF, stage: null })).toMatchObject({ outcome: 'recorded', brief: { version: 2 } });
    expect(code(() => save(bookId, 1, EMPTY_BOOK_BRIEF))).toBe('BOOK_BRIEF_CHANGED');
    expect(briefOf(bookId).fields).toEqual({ ...BRIEF, stage: null });
    database((db) => {
      expect(db.prepare('SELECT count(*) n FROM book_brief_versions').get()!.n).toBe(2);
      expect(() => db.prepare("UPDATE book_brief_versions SET recorded_at = 'x'").run()).toThrow(/BOOK_BRIEF_LEDGER_IMMUTABLE/u);
      expect(() => db.prepare('DELETE FROM book_brief_versions').run()).toThrow(/BOOK_BRIEF_LEDGER_IMMUTABLE/u);
    });
  });

  it('links only this Book’s own people, so an equal name in another Book links nothing', async () => {
    const first = await shortBook('简报之书甲'), second = await shortBook('简报之书乙', 20);
    store.updateBookPeople({ bookId: first, expectedVersion: 0, authors: ['周一', '吴二'], editors: ['周一'], related: [{ roleId: 'proofreader', name: '郑三' }] });
    const both: BookBriefFields = { ...EMPTY_BOOK_BRIEF, people: [{ field: 'authors', name: '周一' }, { field: 'editors', name: '周一' }] };
    expect(save(first, 0, both).brief).toMatchObject({ version: 1, offeredPeople: [{ field: 'authors', name: '周一' }, { field: 'authors', name: '吴二' }, { field: 'editors', name: '周一' }] });
    expect(code(() => save(second, 0, both))).toBe('BOOK_BRIEF_PERSON_INVALID');
    expect(code(() => save(first, 1, { ...EMPTY_BOOK_BRIEF, people: [{ field: 'editors', name: '郑三' }] }))).toBe('BOOK_BRIEF_PERSON_INVALID');
    expect(briefOf(second)).toMatchObject({ version: 0, fields: EMPTY_BOOK_BRIEF });
    // A name since taken off the Book’s people stays in the record and must be chosen again before the next save.
    store.updateBookPeople({ bookId: first, expectedVersion: 1, authors: ['吴二'], editors: [], related: [] });
    expect(briefOf(first).fields).toEqual(both);
    expect(code(() => save(first, 1, { ...both, stage: 'structure' }))).toBe('BOOK_BRIEF_PERSON_INVALID');
  });

  it('opens a library from before the brief, its Book and earlier review whole, and refuses a damaged version', async () => {
    const bookId = await shortBook('旧版之书');
    const local = { clientCommandId: randomUUID(), bookId, categoryIds: ['local-text-check'], scope: WHOLE, localCheck: LOCAL };
    const run = store.launchReviewRun(local, resolveSourceCheckoutLaunchPolicySync(roots.codeRoot)).projection.run!.reviewRunId;
    store.close();
    database((db) => {
      // Exactly a revision 120 store: no relation, and a launch record that names no brief.
      expect(asEarlierRevision(db, 120)).toContain('book_brief_versions');
      const guard = String(db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'task_launch_snapshots_no_update'").get()!.sql);
      db.exec('DROP TRIGGER task_launch_snapshots_no_update');
      const { bookBrief, ...earlier } = JSON.parse(String(db.prepare('SELECT canonical_json FROM task_launch_snapshots').get()!.canonical_json)) as Record<string, unknown>;
      expect(bookBrief).toMatchObject({ version: 0 });
      db.prepare('UPDATE task_launch_snapshots SET canonical_json = ?, sha256 = ?').run(canonicalJson(earlier), sha256Hex(canonicalJson(earlier)));
      db.exec(guard);
    });
    store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    expect(store.getBookOverview(bookId).book.title).toBe('旧版之书');
    expect(store.inspectReviewWorkspace(bookId, run).run!.reviewRunId).toBe(run);
    expect(store.inspectBookBrief({ bookId, reviewRunId: run })).toMatchObject({ brief: { version: 0, fields: EMPTY_BOOK_BRIEF }, run: { reviewRunId: run, use: null } });
    expect(save(bookId, 0, BRIEF).brief.version).toBe(1);
    store.close();
    database((db) => {
      const guard = String(db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'book_brief_versions_no_update'").get()!.sql);
      db.exec('DROP TRIGGER book_brief_versions_no_update');
      db.prepare("UPDATE book_brief_versions SET canonical_json = replace(canonical_json, 'original', 'contemporary')").run();
      db.exec(guard);
    });
    store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    expect(code(() => briefOf(bookId))).toBe('BOOK_BRIEF_RECORD_INVALID');
    expect(code(() => store.launchReviewRun({ ...local, clientCommandId: randomUUID() }, resolveSourceCheckoutLaunchPolicySync(roots.codeRoot)))).toBe('BOOK_BRIEF_RECORD_INVALID');
    expect(store.getBookOverview(bookId).book.title).toBe('旧版之书');
  });
});

describe('what a review is started under', () => {
  it('sends every unit the version the start froze, keeps names and stage home, and gives the next start the edited one', async () => {
    const bookId = await productionBook();
    const people = store.getBookOverview(bookId).people;
    store.updateBookPeople({ bookId, expectedVersion: people.version, authors: ['合成作者周一'], editors: ['合成责编郑三'], related: [] });
    const fields: BookBriefFields = { ...BRIEF, people: [{ field: 'authors', name: '合成作者周一' }, { field: 'editors', name: '合成责编郑三' }] };
    save(bookId, 0, fields);
    const first = launch(bookId, { expectedVersion: 1 });
    // Edited between the start and the first request: the started review keeps its own.
    save(bookId, 1, { ...fields, genre: '科普随笔', period: { background: null, scale: 'contemporary' }, protectedStyle: null });
    const sent = await drive(first);
    expect(sent.length).toBeGreaterThan(1);
    for (const system of sent) {
      expect(block(system)).toContain('作品体裁：历史小说，兼有书信体\n- 年代与语体尺度：民国初年江南 · 原貌保留\n- 作者风格禁区：保留方言对白与有意断句');
      expect(block(system)).toContain('原貌保留：保留旧时用语');
      expect(block(system)).toContain('不减少检查');
      expect(system).not.toMatch(/合成作者周一|合成责编郑三|科普随笔|校样/u);
    }
    // The question the model put instead of a replacement is kept as an annotation the editor can read.
    const finding = store.inspectReviewWorkspace(bookId, first).run!.findings[0]!;
    expect(finding).toMatchObject({ output: 'annotation', replacement: null });

    // 只审改动过的章 would keep the first review's results for the rest: said before it starts, and only there.
    const shownFor = (kind: 'changed' | 'whole') => store.previewTaskLaunch({ bookId, launch: { operation: 'launchReviewRun',
      input: { ...launchInput(), scope: { ...WHOLE, kind } } } }, policyNow()).bookBrief!.notices.map(({ text }) => text).join('');
    expect(shownFor('whole')).not.toContain('沿用上次审阅的结果');
    const { manuscriptId, branchId } = store.getBookOverview(bookId).manuscriptAnchor!;
    const { revisionId, journalSequence, blocks } = store.getManuscriptWindow(manuscriptId, branchId, null);
    const paragraph = blocks.find((entry) => entry.kind === 'paragraph')!;
    store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId, branchId, baseRevisionId: revisionId, blockId: paragraph.blockId, windowStartBlockId: blocks[0]!.blockId,
      baseBlockDigest: paragraph.digest, expectedJournalSequence: journalSequence, fromGrapheme: 0, toGrapheme: 0, insertText: '合成' });
    expect(shownFor('changed')).toContain('「错别字与规范用语」没有改动的章沿用上次审阅的结果');

    const second = launch(bookId);
    const next = await drive(second);
    expect(next.length).toBeGreaterThan(0);
    for (const system of next) {
      expect(block(system)).toContain('作品体裁：科普随笔\n- 年代与语体尺度：当代标准\n- 作者风格禁区：未定');
      expect(system).not.toContain('民国初年江南');
    }
    await reopen();
    expect(usedBy(bookId, first)).toMatchObject({ version: 1, fields, onlyThisRun: [], categories: expect.arrayContaining([{ categoryId: 'typos-and-usage', label: '错别字与规范用语', carried: true, reason: null }]) });
    expect(usedBy(bookId, first)!.notices.map(({ text }) => text).join('')).toMatch(/以原貌保留为准.*不减少检查.*姓名不随请求发出/u);
    expect(usedBy(bookId, second)).toMatchObject({ version: 2, fields: { genre: '科普随笔' } });
    expect(briefOf(bookId).version).toBe(2);
  }, 60_000);

  it('holds one run to what was set for it alone and leaves the Book’s brief and the next start as they were', async () => {
    const bookId = await productionBook();
    save(bookId, 0, BRIEF);
    const onlyThisRun = { period: { background: '民国初年江南', scale: 'light' as const } };
    const shown = store.previewTaskLaunch({ bookId, launch: { operation: 'launchReviewRun', input: launchInput({ expectedVersion: 1, onlyThisRun }) } }, policyNow());
    expect(shown.bookBrief).toMatchObject({ version: 1, onlyThisRun: ['period'], fields: { ...BRIEF, ...onlyThisRun }, categories: [{ categoryId: 'typos-and-usage', carried: true }] });
    const run = launch(bookId, { expectedVersion: 1, onlyThisRun });
    for (const system of await drive(run)) expect(block(system)).toContain('民国初年江南 · 轻度规范');
    expect(usedBy(bookId, run)).toMatchObject({ version: 1, onlyThisRun: ['period'], fields: { period: { scale: 'light' } } });
    expect(briefOf(bookId)).toMatchObject({ version: 1, fields: BRIEF });
    const next = await drive(launch(bookId));
    expect(next.length).toBeGreaterThan(0);
    for (const system of next) expect(block(system)).toContain('民国初年江南 · 原貌保留');
  }, 60_000);

  it('starts nothing under a brief the editor did not see, and starts once when the same command repeats', async () => {
    const bookId = await productionBook();
    save(bookId, 0, BRIEF);
    const rows = () => database((db) => db.prepare(`SELECT (SELECT count(*) FROM review_runs) runs, (SELECT count(*) FROM analysis_plan_records) plans,
      (SELECT count(*) FROM task_launch_snapshots) launches`).get());
    const before = rows();
    const input = { ...launchInput({ expectedVersion: 0 }), bookId };
    expect(code(() => store.launchReviewRun(input, policyNow()))).toBe('BOOK_BRIEF_CHANGED');
    expect(code(() => store.previewTaskLaunch({ bookId, launch: { operation: 'launchReviewRun', input: launchInput({ expectedVersion: 0 }) } }, policyNow()))).toBe('BOOK_BRIEF_CHANGED');
    expect(rows()).toEqual(before);
    expect(systems).toEqual([]);
    // Read again and started: the same command answers the same Run, also after the brief moved on.
    const seen = { ...input, brief: { expectedVersion: 1 } };
    const started = store.launchReviewRun(seen, policyNow()).projection.run!.reviewRunId;
    save(bookId, 1, EMPTY_BOOK_BRIEF);
    expect(store.launchReviewRun(seen, policyNow())).toMatchObject({ repeated: true, projection: { run: { reviewRunId: started } } });
    expect(rows()).toMatchObject({ runs: 1, launches: 1 });
    expect(usedBy(bookId, started)).toMatchObject({ version: 1, fields: BRIEF });
  }, 60_000);

  it('tells the model not to modernize when nothing was filled in, whatever the title suggests', async () => {
    const bookId = await productionBook('现代汉语规范读本');
    const run = launch(bookId);
    const sent = await drive(run);
    expect(sent.length).toBeGreaterThan(1);
    for (const system of sent) {
      expect(block(system)).toContain('- 作品体裁：未定\n- 年代与语体尺度：未定\n- 作者风格禁区：未定');
      expect(block(system)).toContain('不得凭书名或文风推断年代，不得把旧时用语、方言或异形写法改成当代标准');
      expect(system).not.toContain('现代汉语规范读本');
    }
    expect(usedBy(bookId, run)).toMatchObject({ version: 0, notices: [{ kind: 'undecided', text: expect.stringContaining('年代与语体尺度未定') }] });
  }, 60_000);

  it('keeps two Books’ briefs apart in the requests of each', async () => {
    const first = await productionBook('简报隔离甲'), second = await productionBook('简报隔离乙');
    save(first, 0, BRIEF);
    const sent = await drive(launch(second));
    expect(sent.length).toBeGreaterThan(1);
    for (const system of sent) expect(system).not.toMatch(/民国初年江南|历史小说|方言对白与有意断句/u);
  }, 60_000);

  it('freezes one version across the steps of a prepared review', async () => {
    const bookId = await productionBook();
    save(bookId, 0, BRIEF);
    let work = store.createReviewRunPreparationWork(bookId, ['typos-and-usage', 'style-and-format'], WHOLE, policyNow());
    expect(work.done).toBe(false);
    save(bookId, 1, { ...BRIEF, genre: '科普随笔' });
    while (!work.done) work = store.advanceReviewRunPreparationWork(work.workId!);
    const run = work.projection!.run!.reviewRunId;
    expect(usedBy(bookId, run)).toMatchObject({ version: 1, fields: { genre: BRIEF.genre } });
    expect(usedBy(bookId, run)!.categories.filter((entry) => entry.carried).map((entry) => entry.categoryId)).toEqual(expect.arrayContaining(['typos-and-usage', 'style-and-format']));
    const pinned = database((db) => db.prepare(`SELECT DISTINCT json_extract(canonical_json, '$.bookBrief.pin.version') version FROM analysis_plan_records WHERE component = 'plan-envelope'`).all());
    expect(pinned).toEqual([{ version: 1 }]);
  }, 60_000);

  it('says the local check reads no brief, and which of its suggestions that leaves to the editor', async () => {
    const bookId = await productionBook();
    save(bookId, 0, BRIEF);
    const local = store.launchReviewRun({ clientCommandId: randomUUID(), bookId, categoryIds: ['local-text-check'], scope: WHOLE, localCheck: LOCAL }, policyNow()).projection.run!.reviewRunId;
    const use = usedBy(bookId, local)!;
    expect(use).toMatchObject({ version: 1, categories: [{ categoryId: 'local-text-check', carried: false, reason: BRIEF_LOCAL_CHECK_REASON }] });
    expect(use.notices.map(({ text }) => text).join('')).toContain('请逐条核对');
    expect(systems).toEqual([]);
  }, 60_000);

  it('freezes no brief into a plan whose route may not send one, and says so', async () => {
    const { bookId } = await importSample1Book(store, roots.codeRoot, '合成开发路线之书');
    await pinEditorialWorkspaceProfileRevision2(store, bookId);
    store.saveModelServiceConnection('合成开发连接', null, 'needs-attention');
    save(bookId, 0, BRIEF);
    const development = resolveSourceCheckoutLaunchPolicySync(roots.codeRoot);
    let work = store.createReviewRunPreparationWork(bookId, ['typos-and-usage'], WHOLE, development);
    while (!work.done) work = store.advanceReviewRunPreparationWork(work.workId!);
    expect(database((db) => db.prepare("SELECT count(*) n FROM analysis_plan_records WHERE json_extract(canonical_json, '$.bookBrief') IS NOT NULL").get()!.n)).toBe(0);
    const shown = store.previewTaskLaunch({ bookId, launch: { operation: 'launchReviewRun', input: launchInput() } }, development);
    expect(shown.bookBrief).toMatchObject({ version: 1, categories: [{ carried: false, reason: BRIEF_ROUTE_REASON }] });
    expect(shown.bookBrief!.notices.map(({ text }) => text).join('')).toContain('「错别字与规范用语」未携带简报');
  }, 60_000);
});
