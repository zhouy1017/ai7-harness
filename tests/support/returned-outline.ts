import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { DeliveryDrafts, type DeliveryEnvironment } from '../../src/service/delivery-drafts.js';
import { ManuscriptExportStore } from '../../src/service/manuscript-export.js';
import { installReturnedAgreementSchema, ReturnedAgreements } from '../../src/service/returned/agreement.js';
import { OutlineLocks, ReturnedOutlines, type ConfirmedReturn, type ReturnedOutlinePorts } from '../../src/service/returned/outline.js';
import { ReturnedIdentity } from '../../src/service/returned/identity.js';
import { installReturnedThreadsSchema, ReturnedThreads } from '../../src/service/returned/threads.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { parseReadThroughCheckMessage, READ_THROUGH_CHECK_RESULT_SCHEMA, READ_THROUGH_WINDOW_RESULT_SCHEMA } from '../../src/service/review/read-through-contract.js';
import { ReviewLedgers } from '../../src/service/review/review-ledger.js';
import { driveLaunchedReviewRun, ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import type { DeliveryChange, DeliveryDraft, DeliveryField, DeliveryKey } from '../../src/shared/protocol/delivery-drafts.js';
import type { AgreementRef } from '../../src/shared/protocol/returned-agreement.js';
import type { ReturnedOutlineRequest } from '../../src/shared/protocol/returned-outline.js';
import type { ReviewLedgerProjection } from '../../src/shared/protocol/review-ledger.js';
import { capturedOrdinaryExecution, type CapturedOrdinaryAnswer } from './captured-ordinary-transport.js';
import { answered, called, refOf } from './read-through-book.js';
import { ReturnedRounds, type Passage, type Round } from './returned-identity.js';
import { ledgerDatabase, type LedgerBook } from './review-ledger.js';
import type { ServiceTestRoots } from './temp-data-root.js';

/** Authored words only: three chapters, each with one passage a judgement stands on and the far passage it was checked against. */
export const FIRST: readonly Passage[] = [
  { heading: '第一章 雨夜' }, '林晚把门闩好，听见雨落在瓦上。', '镇上人都说她从没有出过青石镇。', '仓房的钥匙只有一把，一直挂在她的颈上。', '她吹熄了灯。',
  { heading: '第二章 老街' }, '第二天清早，她搭船到了省城。', '她熟门熟路地穿过省城的老街，没有问过一个人。', '街口有人卖花。',
  { heading: '第三章 旧账' }, '账房先生说，这一年是民国二十年。', '她翻开旧账，上头记着十七笔欠款。', '窗外的雨停了。',
];
const FAR = '账房先生说，这一年是民国二十年。';

/** One judgement the stand-in model raises: where, what it says inside, and the words meant for the author. */
export interface Raised { readonly unit: number; readonly quote: string; readonly claim: string; readonly wording: string; readonly block?: number }
export const KEY: Raised = { unit: 1, quote: '钥匙只有一把', claim: '钥匙只有一把，后文却有人另行开门。', wording: '第一章写钥匙只有一把，是否考虑提前埋下备用钥匙？' };
export const TOWN: Raised = { unit: 2, quote: '她熟门熟路地穿过省城的老街', claim: '她从未出镇，却熟悉省城的老街。', wording: '她为什么熟悉省城，是否打算交代？' };
export const DEBT: Raised = { unit: 3, quote: '上头记着十七笔欠款', claim: '旧账的十七笔欠款没有下文。', wording: '十七笔欠款后文会用到吗？' };

/** A whole read-through in the recorded shape. Every judgement is checked against the far paragraph, and none is overturned. */
const reading = (raised: readonly Raised[]): CapturedOrdinaryAnswer => (_request, message, results = []) => {
  const header = parseReviewCategoryUnitMessageHeader(message);
  if (header?.categoryId === 'read-through') {
    return answered({ schema: READ_THROUGH_WINDOW_RESULT_SCHEMA, unitOrdinal: header.ordinal, ledger: [], candidates: raised.filter(({ unit }) => unit === header.ordinal)
      .map(({ quote, claim, block = header.ordinal === 1 ? 4 : 3 }) => ({ claim, severity: 'should', clauseId: 'read-through/1', block, quote, risk: '风险暗记', premises: [], ask: '核对远处' })) });
  }
  const input = parseReadThroughCheckMessage(message);
  if (input === null) return { kind: 'adapter-failure', code: 'CAPTURED_OTHER_STEP', message: 'not part of the read-through', status: 400 };
  if (results.length === 0) return called(['search_manuscript', { query: '账房先生', mode: 'exact' }]);
  const { blockId } = (JSON.parse(results[0]!) as { blockId: string; lead: string }[]).find(({ lead }) => FAR.startsWith(lead.slice(0, 8)))!;
  if (results.length === 1) return called(['read_blocks', { blockId, radius: 0 }]);
  return answered({ schema: READ_THROUGH_CHECK_RESULT_SCHEMA, added: [], judgments: raised.map(({ claim, wording }) =>
    ({ ref: refOf(input, claim), outcome: 'keep', reason: '查过全书，判断仍成立。', checkedBlocks: [blockId], outwardWording: wording })) });
};

/**
 * Two rounds over one real store: import, a whole read-through through the ordinary driver, the persisted ledger, the ordinary outline,
 * a real DOCX, its recorded delivery and the file imported again. Two things are supplied: the completeness of the other required
 * checks, which no offline Run of invented text reaches, and the record that the import answers the delivery, whose owner comes later.
 */
export class OutlineWorld {
  readonly ledgers: ReviewLedgers;
  links: ConfirmedReturn[] = [];
  denied: Parameters<DeliveryEnvironment['allowed']>[1] | null = null;
  book!: LedgerBook;

  private constructor(readonly rounds: ReturnedRounds) { this.ledgers = new ReviewLedgers(rounds.db); }

  static async open(roots: ServiceTestRoots): Promise<OutlineWorld> {
    const world = new OutlineWorld(await ReturnedRounds.open(roots));
    world.db.exec('BEGIN');
    installReturnedThreadsSchema(world.db);
    installReturnedAgreementSchema(world.db);
    world.db.exec('COMMIT');
    world.book = await world.rounds.importBook('合成长篇', FIRST);
    return world;
  }
  close(): Promise<void> { return this.rounds.close(); }
  get db() { return this.rounds.db; }
  get roots(): ServiceTestRoots { return this.rounds.roots; }

  /** One whole read-through of the manuscript as it stands. */
  async #read(raised: readonly Raised[]): Promise<string> {
    const { rounds: { store }, roots, book: { bookId } } = this, governor = new ModelRequestGovernor();
    const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, reading(raised));
    const driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner);
    try {
      const launched = store.launchReviewRun({ bookId, clientCommandId: randomUUID(), categoryIds: ['read-through'], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } }, capture.policy);
      const { reviewRunId } = launched.projection.run!;
      await driveLaunchedReviewRun(driver, launched);
      return reviewRunId;
    } finally {
      const stopped = driver.dispose();
      await capture.owner.dispose();
      await stopped;
      governor.close();
      await governor.whenIdle();
    }
  }

  async review(raised: readonly Raised[]): Promise<Round> {
    const { book: { bookId } } = this, reviewRunId = await this.#read(raised), { ledgerId } = this.ledgers.open(bookId, reviewRunId);
    return { reviewRunId, ledgerId, revisionId: this.ledgers.read(bookId, ledgerId).key.manuscriptRevisionId };
  }
  /** A later reading of the same saved revision joins the round's ledger and speaks for it from then on. */
  async supplement(round: Round, raised: readonly Raised[]): Promise<void> {
    const reviewRunId = await this.#read(raised);
    this.ledgers.attachRun({ bookId: this.book.bookId, ledgerId: round.ledgerId, expectedRevision: this.ledger(round).latestRevision, reviewRunId });
  }

  ledger(round: Round): ReviewLedgerProjection { return this.ledgers.read(this.book.bookId, round.ledgerId); }
  /** The outline point of one raised judgement in one round. */
  idOf(round: Round, { claim }: Raised): string { return `judgment:${this.ledger(round).judgments.find((judgment) => judgment.claim === claim)!.judgmentKey}`; }
  decide(round: Round, ...raised: ReadonlyArray<Raised | 'withdraw'>): void {
    const choice = raised.includes('withdraw') ? 'withdraw' : 'accept';
    for (const item of raised) {
      if (item === 'withdraw') continue;
      const { latestRevision, judgments } = this.ledger(round);
      this.ledgers.decide({ bookId: this.book.bookId, ledgerId: round.ledgerId, expectedRevision: latestRevision, clientCommandId: randomUUID(),
        subject: { kind: 'judgment', id: judgments.find((judgment) => judgment.claim === item.claim)!.judgmentId }, choice, note: null });
    }
  }

  agreements(): ReturnedAgreements { return new ReturnedAgreements(this.db, this.env()); }
  env(): DeliveryEnvironment {
    const { db, roots } = this, work = (): never => { throw new Error('unused'); };
    const env: DeliveryEnvironment = {
      dataRoot: roots.dataRoot, allowed: (_, action) => this.denied !== action, protectedMembers: (scope, members) => locks.protectedMembers(scope, members),
      readLedger: ({ bookId, revisionId, runId }) => {
        const found = this.ledgers.find(bookId, revisionId, runId), ledger = found && this.ledgers.read(bookId, found.ledgerId);
        return ledger && { ...ledger, complete: true, gaps: [], delivery: { deliverable: true, blockers: [], disclosures: [] },
          checks: ledger.checks.map((check) => check.required ? { ...check, state: 'done-no-findings', reason: null } : check) };
      },
      manuscriptExport: new ManuscriptExportStore(db, { dataRoot: roots.dataRoot, readObject: work, checkpointOwner: {
        createManuscriptCheckpointWork: work, advanceManuscriptCheckpointWork: work, finalizeManuscriptCheckpointWork: work, cancelManuscriptCheckpointWork: work } }),
    };
    const locks = new OutlineLocks(db, { ledgers: this.ledgers, identity: new ReturnedIdentity(db, { ledgers: this.ledgers }), agreements: new ReturnedAgreements(db, env) });
    return env;
  }
  drafts(): DeliveryDrafts { return new DeliveryDrafts(this.db, this.env()); }
  outlines(ports: Partial<ReturnedOutlinePorts> = {}): ReturnedOutlines {
    return new ReturnedOutlines(this.db, this.env(), { ledgers: this.ledgers, agreements: this.agreements(),
      confirmedReturn: (link) => this.links.find((entry) => entry.exportId === link.exportId && entry.reimportRecordId === link.reimportRecordId && entry.revisionId === link.revisionId) ?? null, ...ports });
  }

  key(round: Round): DeliveryKey { return { bookId: this.book.bookId, revisionId: round.revisionId, runId: round.reviewRunId, view: 'outline', audience: 'author' }; }
  draft(round: Round): DeliveryDraft { return this.drafts().readDeliveryDraft(this.key(round)); }
  change(round: Round, ...changes: readonly DeliveryChange[]): DeliveryDraft {
    for (const change of changes) {
      const { key, version, ledgerRevision } = this.draft(round);
      this.drafts().changeDeliveryDraft({ ref: { key, version, ledgerRevision }, change });
    }
    return this.draft(round);
  }
  write(round: Round, id: string, words: Partial<Record<DeliveryField, string>>): DeliveryDraft {
    return this.change(round, ...Object.entries(words).map(([field, text]): DeliveryChange => ({ kind: 'edit', id, field: field as DeliveryField, text })));
  }

  /** The ordinary author outline as a real file. */
  async exported(round: Round) {
    const { key, version, ledgerRevision } = this.draft(round), path = join(this.roots.inputRoot, `提纲-${randomUUID()}.docx`);
    const preview = this.drafts().previewAuthorOutline({ key, version, ledgerRevision });
    const { exportId } = await this.drafts().exportAuthorOutline(preview, path);
    const parts = Object.fromEntries(Object.entries(unzipSync(await readFile(path))).map(([name, bytes]) => [name, strFromU8(bytes)]));
    return { exportId, path, paragraphs: preview.paragraphs, parts };
  }
  /** The answerable form of #1905, so that an exchange can be recorded on it. */
  async deliver(round: Round): Promise<string> {
    const { key, version, ledgerRevision } = this.draft(round), threads = new ReturnedThreads(this.db, this.env());
    const { exportId } = await threads.exportReplyOutline(threads.previewReplyOutline({ key, version, ledgerRevision }), join(this.roots.inputRoot, `可回复-${randomUUID()}.docx`));
    this.drafts().recordAuthorDelivery({ key, exportId });
    return exportId;
  }
  /** The file comes back, the editor confirms what it answers, and the returned manuscript is read again. */
  async back(exportId: string, passages: readonly Passage[], raised: readonly Raised[]): Promise<{ round: Round; request: ReturnedOutlineRequest }> {
    const { reimportRecordId } = await this.rounds.reimport(this.book, passages);
    const round = await this.review(raised), scope = { bookId: this.book.bookId, revisionId: round.revisionId, runId: round.reviewRunId };
    this.links.push({ bookId: scope.bookId, exportId, reimportRecordId, revisionId: round.revisionId, confirmationId: randomUUID(), confirmedAt: '2026-12-16T08:00:00.000Z' });
    return { round, request: { exportId, reimportRecordId, scope, claims: [] } };
  }

  /** 双方共识 on one sent judgement, recorded by the editor from a talk with the author. */
  agree(exportId: string, round: Round, raised: Raised): AgreementRef {
    const { bookId, revisionId, runId } = this.key(round), id = this.idOf(round, raised);
    const sent = new ReturnedThreads(this.db, this.env()).listSentOutlines(bookId).find((outline) => outline.exportId === exportId)!;
    const ref = { scope: { bookId, revisionId, runId }, exportId, threadId: sent.threads!.find(({ members }) => members.some((member) => member.id === id))!.threadId };
    const agreements = this.agreements(), { revision } = agreements.readAgreement(ref), terms = { appliesTo: '全书', exceptions: '' };
    if (revision === 0) agreements.recordAgreement({ ref, action: 'propose', expectedRevision: 0, clientCommandId: randomUUID(), ...terms });
    agreements.recordAgreement({ ref, action: 'agree', expectedRevision: revision || 1, clientCommandId: randomUUID(), ...terms,
      source: { kind: 'communication', channel: 'phone', date: '2026-12-10', reference: '编辑通话记录', words: '就照现在这样。' } });
    return ref;
  }
  reopenExchange(ref: AgreementRef): void {
    const { revision } = this.agreements().readAgreement(ref);
    this.agreements().recordAgreement({ ref, action: 'reopen', expectedRevision: revision, clientCommandId: randomUUID(), reason: '作者来信要求再谈。' });
  }
  /** The same file through a new connection: what it reads was really saved. */
  reopen(): OutlineWorld {
    const again = Object.create(this) as OutlineWorld, db = ledgerDatabase(this.roots);
    Object.defineProperties(again, { db: { value: db }, ledgers: { value: new ReviewLedgers(db) } });
    return again;
  }
}
