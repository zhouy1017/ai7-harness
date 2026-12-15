import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { parseAssuranceSamplingListedRefs } from '../../src/service/analysis/assurance-sampling-contract.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore } from '../../src/service/store.js';
import { graphemesOf } from '../../src/shared/mark-anchor.js';
import { DEFAULT_MANUSCRIPT_EXPORT_OPTIONS, type ManuscriptExportTargetInput, type ReviewRunProjection } from '../../src/shared/protocol.js';
import { HOUSE_COUNTS, isExplicitOverflow, refuseCarried } from './binding-exceptions.js';
import { capturedOrdinaryExecution } from './captured-ordinary-transport.js';
import { readDocx } from './outward-docx.js';
import { sample1SynthesisAnswer } from './review-synthesis-answer.js';
import { EARLIER_TEXTS, PINNED_TEXTS, QUOTATION_CASES, modelFindings } from './quotation-chain.js';
import { importSample1Book, pinEditorialWorkspaceProfileRevision2, sample1Path } from './sample1-baseline.js';
import { createServiceTestRoots, type ServiceTestRoots } from './temp-data-root.js';

// The long half of Issue #1847: real store, plan, review Run, report and export ledger over exact sample1 and the authored words typed
// into it, with the captured transport that opens no socket. Facts a check rests on are read here by SQL on a second connection or
// from the written file, so the product never vouches for itself.

const TYPOS = 'typos-and-usage';
export type ReviewBook = Awaited<ReturnType<typeof importSample1Book>>;
/** What the offline model lists for the first unit; it sees the numbered blocks of its own message. */
export type Answer = (blocks: ReadonlyArray<{ ordinal: number; text: string }>) => ReadonlyArray<Readonly<Record<string, unknown>>>;

export class CounterexampleReview {
  store!: EditorialStore;
  answer: Answer = () => [];
  /** One entry per request body handed to the transport since the session opened, restarts included. */
  readonly bodies: string[] = [];
  #capture!: ReturnType<typeof capturedOrdinaryExecution>;
  #driver!: ReviewRunDriver;
  #running = false;
  readonly #governor = new ModelRequestGovernor();
  private constructor(readonly roots: ServiceTestRoots) {}

  static async open(): Promise<CounterexampleReview> {
    const session = new CounterexampleReview(await createServiceTestRoots('ai7-counterexample-'));
    await session.#start();
    return session;
  }

  async #start(): Promise<void> {
    const { dataRoot, codeRoot } = this.roots;
    this.store = await EditorialStore.open(dataRoot, codeRoot);
    this.#running = true;
    const store = this.store;
    this.#capture = capturedOrdinaryExecution(store, codeRoot, dataRoot, this.#governor, (request, message) => {
      this.bodies.push(JSON.stringify(this.#capture.wireRequests.at(-1)));
      const synthesis = sample1SynthesisAnswer(message);
      if (synthesis !== undefined) return synthesis;
      const header = parseReviewCategoryUnitMessageHeader(message);
      const blocks = [...message.matchAll(/^\[([1-9][0-9]*)\] \[blk_[0-9a-f]{24}\] \(\w+(?: h[1-6])?\) (.*)$/gmu)].map((match) => ({ ordinal: Number(match[1]), text: match[2]! }));
      const content = header !== null ? { schema: 'ai7.editorial-review.unit-result/2', unitOrdinal: header.ordinal, findings: header.ordinal === 1 ? this.answer(blocks) : [] }
        : request.stage === 'assurance-sampling' ? { schema: 'ai7.analysis.assurance-sampling-result/1',
          dispositions: parseAssuranceSamplingListedRefs(message).map((ref) => ({ ref, disposition: '成立', reason: '合成抽样。' })) }
        : request.stage === 'run-report-reflection' ? { schema: 'ai7.analysis.run-report-reflection-result/1', items: [] } : undefined;
      return content === undefined ? undefined : { kind: 'unit-result', text: JSON.stringify(content), usage: { inputTokens: 10, outputTokens: 5 } };
    }, { influenceGuard: (id) => store.learningInfluenceGuard(id) });
    this.#driver = new ReviewRunDriver(store.reviewRunDriveSteps, this.#capture.owner);
  }

  async #stop(clean: boolean): Promise<void> {
    if (!this.#running) return;
    this.#running = false;
    const stopped = this.#driver.dispose();
    await this.#capture.owner.dispose();
    await stopped;
    try {
      // Every request that reached the transport is one of `bodies`; anything else fails here.
      this.#capture.assertMatched();
      if (clean) this.store.markCleanShutdown();
    } finally { this.store.close(); }
  }

  async restart(clean = true): Promise<void> { await this.#stop(clean); await this.#start(); }
  /** Hand the data root to another process, then take it back. */
  async lend<T>(use: () => Promise<T>): Promise<T> { await this.#stop(true); try { return await use(); } finally { await this.#start(); } }
  async close(): Promise<void> {
    try { await this.#stop(true); } finally { this.#governor.close(); await this.#governor.whenIdle(); await this.roots.dispose(); }
  }

  async importBook(title: string): Promise<ReviewBook> {
    const book = await importSample1Book(this.store, this.roots.codeRoot, title);
    await pinEditorialWorkspaceProfileRevision2(this.store, book.bookId);
    return book;
  }

  /** A read of the stored records that uses no product reader. */
  rows(sql: string, ...values: string[]): Array<Record<string, unknown>> {
    const db = new DatabaseSync(join(this.roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
    try { return db.prepare(sql).all(...values); } finally { db.close(); }
  }
  revisionTexts(revisionId: string): string[] {
    return this.rows('SELECT text FROM manuscript_block_versions WHERE revision_id = ? ORDER BY position', revisionId).map((row) => String(row.text));
  }
  workingText(book: ReviewBook, blockId: string): string {
    return String(this.rows('SELECT text FROM working_blocks WHERE branch_id = ? AND block_id = ?', book.branchId, blockId)[0]!.text);
  }

  /** The first paragraphs of the Book that are long enough to take a mark, as they stand now. */
  paragraphs(book: ReviewBook) {
    return this.store.getManuscriptWindow(book.manuscriptId, book.branchId, null).blocks.filter((block) => block.kind === 'paragraph' && graphemesOf(block.text).length >= 10);
  }
  /** The editor's own typing over `remove` characters at the start of one paragraph. */
  type(book: ReviewBook, blockId: string, remove: number, insertText: string): void {
    const view = this.store.getManuscriptWindow(book.manuscriptId, book.branchId, null);
    this.store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: book.manuscriptId, branchId: book.branchId, baseRevisionId: view.revisionId, blockId,
      windowStartBlockId: view.blocks[0]!.blockId, baseBlockDigest: view.blocks.find((block) => block.blockId === blockId)!.digest, expectedJournalSequence: view.journalSequence,
      fromGrapheme: 0, toGrapheme: remove, insertText });
  }
  async milestone(book: ReviewBook, label: string): Promise<void> { await this.store.saveMilestone(book.manuscriptId, book.branchId, label, 'stage-archive', null, ''); }

  prefer(text: string, bookId: string | null = null, categoryId = TYPOS): void {
    this.store.recordLearningSupervision({ operation: 'create', targets: [], scope: bookId === null ? { kind: 'house' } : { kind: 'book', bookId }, categoryId, text, effect: 'guide' });
  }

  prepare(book: ReviewBook): ReviewRunProjection {
    let work = this.store.createReviewRunPreparationWork(book.bookId, [TYPOS], { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, this.#capture.policy);
    while (!work.done) work = this.store.advanceReviewRunPreparationWork(work.workId!);
    return work.projection!.run!;
  }
  authorize(book: ReviewBook, run: ReviewRunProjection): void {
    this.store.authorizeReviewRun(book.bookId, run.reviewRunId, run.categories.map(({ categoryId, planEnvelopeDigest }) => ({ categoryId, planEnvelopeDigest: planEnvelopeDigest! })));
  }
  async drive(book: ReviewBook, run: ReviewRunProjection): Promise<ReviewRunProjection> {
    await this.#driver.drive(run.reviewRunId);
    return this.store.inspectReviewWorkspace(book.bookId, run.reviewRunId).run!;
  }
  async review(book: ReviewBook): Promise<ReviewRunProjection> { const run = this.prepare(book); this.authorize(book, run); return this.drive(book, run); }
  /** The rule lines frozen for one prepared Run, as its own record holds them. */
  frozenRules(run: ReviewRunProjection): string[] {
    return this.rows('SELECT canonical_json FROM review_run_preference_pins WHERE review_run_id = ?', run.reviewRunId)
      .flatMap((row) => (JSON.parse(String(row.canonical_json)) as { preference: { lines: string[] } }).preference.lines);
  }

  /** Through the export ledger to a real file, read back from disk. */
  async export(book: ReviewBook, target: ManuscriptExportTargetInput, fileName: string): Promise<Uint8Array> {
    const folder = join(this.roots.inputRoot, 'outbox');
    await mkdir(folder, { recursive: true });
    const destination = join(folder, fileName), options = { ...DEFAULT_MANUSCRIPT_EXPORT_OPTIONS };
    const reviewed = await this.store.reviewManuscriptExport({ bookId: book.bookId, target, options }, true);
    const { preparationId } = await this.store.prepareManuscriptExport({ bookId: book.bookId, revisionId: reviewed.target.revisionId, target, options, reviewDigest: reviewed.reviewDigest, destination }, true);
    await this.store.approveManuscriptExport({ bookId: book.bookId, preparationId }, true);
    return new Uint8Array(await readFile(destination));
  }
  /** The parts sample1 itself is made of: what its export may hold without adding anything. */
  async sourceParts(): Promise<readonly string[]> { return readDocx(new Uint8Array(await readFile(sample1Path(this.roots.codeRoot)))).parts; }

  applyFinding(book: ReviewBook, finding: ReviewRunProjection['findings'][number]): void { this.store.applyChangeSuggestion(applyInput(book, finding)); }
}

export function applyInput(book: ReviewBook, finding: ReviewRunProjection['findings'][number]) {
  return { manuscriptId: book.manuscriptId, branchId: book.branchId, windowStartBlockId: finding.blockId, markId: finding.markId!, clientEffectId: randomUUID(),
    interaction: 'accept-and-apply' as const, editedText: null, reason: null };
}

/** The store's own refusal code, or `accepted`. Anything that is not a coded refusal is an unknown failure and is thrown on. */
export function refusalCode(action: () => unknown): string {
  try { action(); } catch (error) {
    if (error instanceof Error && 'code' in error && /^[A-Z][A-Z_]+$/u.test(String(error.code)) && !String(error.code).startsWith('ERR_')) return String(error.code);
    throw error;
  }
  return 'accepted';
}

/**
 * One review whose manuscript holds the authored words at the pinned revision, changed once before it and once after, then a restart
 * and the report's file. `cases` is what the model quotes.
 */
export async function quotationFile(session: CounterexampleReview, cases: typeof QUOTATION_CASES) {
  const book = await session.importBook('合成引文链');
  const targets = session.paragraphs(book).slice(0, PINNED_TEXTS.length).map(({ blockId }) => blockId);
  targets.forEach((blockId, index) => session.type(book, blockId, 0, EARLIER_TEXTS[index]!));
  await session.milestone(book, '合成旧稿');
  session.type(book, targets[0]!, graphemesOf(EARLIER_TEXTS[0]!).length, PINNED_TEXTS[0]!);
  await session.milestone(book, '合成定稿');
  session.answer = (blocks) => modelFindings(cases).map(({ blockOrdinal, ...finding }) =>
    ({ ...finding, blockOrdinal: blocks.find((block) => block.text.startsWith(PINNED_TEXTS[blockOrdinal - 1]!))!.ordinal }));
  const run = await session.review(book);
  // The editor goes on writing: the report still answers for the revision it was pinned to.
  session.type(book, targets[0]!, 4, '合成后来改写');
  await session.milestone(book, '合成新稿');
  await session.restart();
  const report = session.store.generateReviewReport(book.bookId, run.reviewRunId).run!.report!;
  const pinnedRevision = String(session.rows("SELECT json_extract(canonical_json, '$.manuscript.revisionId') AS id FROM review_runs WHERE review_run_id = ?", run.reviewRunId)[0]!.id);
  return { book, run, docx: await session.export(book, { kind: 'report', reportId: report.reportId }, '合成审阅报告.docx'), pinned: session.revisionTexts(pinnedRevision),
    revisions: session.rows('SELECT DISTINCT revision_id FROM manuscript_block_versions').map((row) => session.revisionTexts(String(row.revision_id))) };
}

export const EXCEPTION_TEXTS = { 'same-dimension': '合成本书同维例外', 'cross-dimension': '合成本书跨维例外' } as const;
type ExceptionName = keyof typeof EXCEPTION_TEXTS;
/** Each Book's own rules are told apart by its title, so one Book's can be looked for in another's task. */
export const bookRule = (title: string, name: ExceptionName): string => `${EXCEPTION_TEXTS[name]}（${title}）`;
const RULED_BOOKS: ReadonlyArray<{ title: string; exceptions: readonly ExceptionName[] }> = [
  { title: '甲书', exceptions: ['same-dimension'] }, { title: '乙书', exceptions: ['cross-dimension'] }, { title: '丙书', exceptions: ['same-dimension', 'cross-dimension'] }];

/**
 * The task layer of 本书例外 over three Books of one store: the rules frozen for each prepared Run while the house list grows from 19 to
 * 21. `exceptionsFirst` is the order the editor recorded them in.
 */
export async function frozenRuleRefusals(session: CounterexampleReview, exceptionsFirst: boolean, only: readonly ExceptionName[] = ['same-dimension', 'cross-dimension']) {
  const books: Array<{ book: ReviewBook; title: string; exceptions: readonly ExceptionName[] }> = [];
  for (const entry of RULED_BOOKS.filter(({ exceptions }) => exceptions.every((name) => only.includes(name)))) books.push({ ...entry, book: await session.importBook(entry.title) });
  const recordExceptions = (): void => { for (const { book, title, exceptions } of books) for (const name of exceptions) session.prefer(bookRule(title, name), book.bookId, name === 'same-dimension' ? TYPOS : 'style-and-format'); };
  if (exceptionsFirst) recordExceptions();
  let house = 0;
  const refusals = new Set<string>();
  for (const count of HOUSE_COUNTS) {
    for (; house < count; house += 1) session.prefer(`合成社规${house}`);
    if (!exceptionsFirst && count === HOUSE_COUNTS[0]) recordExceptions();
    for (const { book, title, exceptions } of books) {
      let run: ReviewRunProjection;
      try { run = session.prepare(book); } catch (error) { if (isExplicitOverflow(error)) continue; throw error; }
      const foreign = books.filter((other) => other.title !== title).flatMap((other) => other.exceptions.map((name) => bookRule(other.title, name)));
      for (const code of refuseCarried(session.frozenRules(run), exceptions.map((name) => ({ name, text: bookRule(title, name) })), foreign, JSON.stringify(run))) {
        refusals.add(`${code}@${count}-house${exceptions.length > 1 ? '-both' : ''}`);
      }
    }
  }
  return { refusals: [...refusals].sort() };
}

/** One Book's exception followed down the layers of one Run beside `house` 本社规则: frozen task, sent requests, then Apply. */
export async function exceptionTrail(session: CounterexampleReview, name: ExceptionName, house: number): Promise<{ refusals: string[]; sent: number }> {
  const book = await session.importBook('合成例外链');
  const rule = bookRule('合成例外链', name);
  session.prefer(rule, book.bookId, name === 'same-dimension' ? TYPOS : 'style-and-format');
  for (let index = 0; index < house; index += 1) session.prefer(`合成社规${index}`);
  const binding = [{ name, text: rule }], refusals: string[] = [];
  session.answer = suggestions(1);
  const before = session.bodies.length;
  let run: ReviewRunProjection;
  try { run = session.prepare(book); } catch (error) { if (isExplicitOverflow(error)) return { refusals, sent: 0 }; throw error; }
  const frozen = refuseCarried(session.frozenRules(run), binding, [], JSON.stringify(run));
  refusals.push(...frozen.map((code) => `task:${code}`));
  session.authorize(book, run);
  const settled = await session.drive(book, run);
  const bodies = session.bodies.slice(before);
  if (bodies.length === 0) refusals.push('request:NOTHING_SENT');
  refusals.push(...new Set(bodies.filter((body) => parseReviewCategoryUnitMessageHeader((JSON.parse(body) as { messages: Array<{ role: string; content: string }> }).messages.findLast(({ role }) => role === 'user')!.content) !== null)
    .flatMap((body) => refuseCarried([body], binding, [], JSON.stringify(run)).map((code) => `request:${code}`))));
  // The last place to notice: writing a suggestion made without the exception, with nothing said to the editor.
  const finding = settled.findings[0];
  if (finding === undefined) refusals.push('apply:NO_FINDING');
  else if (refusalCode(() => session.applyFinding(book, finding)) === 'accepted' && frozen.length > 0) refusals.push(`apply:EXCEPTION_UNCHECKED:${name}`);
  return { refusals, sent: bodies.length };
}

/** `count` plain suggestions, each on the first characters of its own paragraph. */
export function suggestions(count: number): Answer {
  return (blocks) => blocks.filter(({ text }) => text.length >= 10).slice(0, count).map(({ ordinal, text }, index) => ({ blockOrdinal: ordinal, quote: text.slice(0, 10), severity: 'should',
    note: `合成建议${index + 1}。`, replacement: `${text.slice(0, 10)}合成改字${index + 1}` }));
}

const losses = (both: string): string[] => ['20-house', '21-house', ...HOUSE_COUNTS.map((count) => `${count}-house${both}`)].map((at) => `EXCEPTION_DROPPED:cross-dimension@${at}`).sort();
/** The task and later layers of the known selection defect; see `binding-exceptions.ts`. Emptied by the repair slice. */
export const KNOWN_TASK_DEFECT: readonly string[] = losses('-both');
export const KNOWN_TRAIL_DEFECT: readonly string[] = ['task:EXCEPTION_DROPPED:cross-dimension', 'request:EXCEPTION_DROPPED:cross-dimension', 'apply:EXCEPTION_UNCHECKED:cross-dimension'];
