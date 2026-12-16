import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { vi } from 'vitest';
import { DeliveryDrafts } from '../../src/service/delivery-drafts.js';
import { freshBodyPackage } from '../../src/service/docx-export.js';
import { EditorialContentService } from '../../src/service/editorial-content/service.js';
import { ManuscriptExportStore } from '../../src/service/manuscript-export.js';
import * as readThroughContent from '../../src/service/review/read-through-content.js';
import { ReviewLedgers } from '../../src/service/review/review-ledger.js';
import type { EditorialStore } from '../../src/service/store.js';
import type { DeliveryKey } from '../../src/shared/protocol/delivery-drafts.js';
import type { ReviewLedgerDecisionChoice, ReviewLedgerJudgmentInput, ReviewLedgerProjection, ReviewLedgerSubject } from '../../src/shared/protocol/review-ledger.js';
import { LedgerSession, ledgerDatabase, type LedgerBook } from './review-ledger.js';
import type { ServiceTestRoots } from './temp-data-root.js';

/**
 * Two rounds of one authored manuscript through the product's own store: import, the real 确定性检查, the persisted ledger and its
 * decisions, a real author DOCX exported and recorded as delivered, and the file imported again. Only two things are supplied: the
 * judgements a read-through would hand over, and the completeness a delivery asks for, which no offline Run of invented text reaches.
 */
export interface Round { readonly reviewRunId: string; readonly revisionId: string; readonly ledgerId: string }
export type Passage = string | { readonly heading: string };
type Lineage = 'first-source' | 'unconfirmed' | { readonly sourceVersionId: string };

async function manuscript(roots: ServiceTestRoots, passages: ReadonlyArray<Passage>): Promise<string> {
  const path = join(roots.inputRoot, '合成稿.docx');
  await writeFile(path, freshBodyPackage('合成稿', passages.map((passage) => typeof passage === 'string' ? `<w:p><w:r><w:t>${passage}</w:t></w:r></w:p>`
    : `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${passage.heading}</w:t></w:r></w:p>`).join('')));
  return path;
}

export class ReturnedRounds {
  /** What the read-through of each revision hands over, by manuscript revision. */
  readonly judgments = new Map<string, ReviewLedgerJudgmentInput[]>();
  readonly ledgers: ReviewLedgers;

  private constructor(readonly roots: ServiceTestRoots, readonly session: LedgerSession, readonly db: DatabaseSync) {
    this.ledgers = new ReviewLedgers(db, { readThrough: (_db, _bookId, reviewRunId, manuscriptRevisionId) => {
      const judgments = this.judgments.get(manuscriptRevisionId);
      return judgments === undefined ? null : { reviewRunId, manuscriptRevisionId, state: 'completed', detail: '通读已结束。', resume: 'supplement-run', obligations: [], judgments,
        blocks: this.blocks(manuscriptRevisionId).map(({ blockId, digest }) => ({ blockId, digest, basis: 'source-text' as const })) };
    } });
  }

  static async open(roots: ServiceTestRoots): Promise<ReturnedRounds> {
    return new ReturnedRounds(roots, await LedgerSession.open(roots, 'sample1-review-cross-chapter-authored'), ledgerDatabase(roots));
  }
  async close(): Promise<void> { this.db.close(); await this.session.close(); }
  get store(): EditorialStore { return this.session.store; }

  async importBook(title: string, passages: ReadonlyArray<Passage>): Promise<LedgerBook> {
    const staged = await this.store.stageSelectedManuscript(randomUUID(), await manuscript(this.roots, passages));
    const review = this.store.prepareNewBookReview(staged.draftId, staged.draftVersion, { kind: 'new-book', choiceId: staged.targetChoices.find((choice) => choice.kind === 'new-book')!.id as 'new-book', confirmedTitle: title }, false);
    const commitId = randomUUID();
    const { bookId, manuscriptId, branchId } = await this.store.commitNewBookImport({ draftId: staged.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest!, commitId });
    await this.store.acknowledgeImportCompletion(commitId);
    return { bookId, manuscriptId, branchId };
  }

  /** The author's file comes back: changed paragraphs keep the identity the import gives them, as `rewrite` does. */
  async reimport(book: LedgerBook, returned: ReadonlyArray<Passage> | string, lineage: Lineage = 'first-source') {
    const result = await ReturnedRounds.prototype.receive.call(this, book, returned, lineage);
    return { reimportRecordId: result.reimportRecordId, revisionId: result.resultingRevisionId ?? result.previousRevisionId, sourceVersionId: result.sourceVersionId };
  }

  /** The actual commit result, including the source name and provenance of this submission. */
  async receive(book: LedgerBook, returned: ReadonlyArray<Passage> | string, lineage: Lineage = 'first-source') {
    const { store } = this;
    const sourceVersionId = lineage === 'unconfirmed' ? null : lineage !== 'first-source' ? lineage.sourceVersionId
      : String(this.db.prepare('SELECT source_version_id id FROM manuscript_import_records WHERE book_id = ?').get(book.bookId)!.id);
    const staged = await store.stageSelectedManuscript(randomUUID(), typeof returned === 'string' ? returned : await manuscript(this.roots, returned));
    const known = this.db.prepare(`SELECT v.source_version_id id FROM source_versions v JOIN staged_import_snapshots s ON s.source_digest = v.source_digest WHERE v.book_id = ? AND s.draft_id = ?`).get(book.bookId, staged.draftId);
    const started = store.createManuscriptReimportPreparationWork(staged.draftId, staged.draftVersion, { kind: 'existing-book', bookId: book.bookId, relationship: 'reimport',
      lineage: sourceVersionId === null ? { kind: 'unconfirmed' } : { kind: 'verified-source-version', sourceVersionId }, reuseSourceVersionId: known === undefined ? null : String(known.id) });
    let prepared = store.advanceManuscriptReimportPreparationWork(started.workId);
    while (!prepared.done) prepared = store.advanceManuscriptReimportPreparationWork(started.workId);
    let review = prepared.review!;
    for (const row of store.getReimportMappingPage(review.draftId, review.draftVersion, null).items) {
      const work = store.createReimportResolutionWork(review.draftId, review.draftVersion, row.groupId, row.verbs.includes('rewrite') ? 'rewrite' : 'delete');
      let progress = store.advanceReimportResolutionWork(work.workId);
      while (!progress.done) progress = store.advanceReimportResolutionWork(work.workId);
      review = progress.review!;
    }
    const commitId = randomUUID();
    const work = await store.createManuscriptReimportCommitWork({ draftId: review.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest, commitId });
    let { result } = work;
    while (!result) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      ({ result } = await store.advanceManuscriptReimportCommitWork(work.workId!));
    }
    await store.acknowledgeImportCompletion(commitId);
    return result;
  }

  /** 确定性检查 of the manuscript as it stands, or the named model checks, with the judgements handed over for its revision. */
  async review(book: LedgerBook, judge?: (place: (position: number, words: string) => ReviewLedgerJudgmentInput['primaryAnchors'][number]) => ReviewLedgerJudgmentInput[], modelChecks: ReadonlyArray<string> = []): Promise<Round> {
    const reviewRunId = await (modelChecks.length === 0 ? this.session.reviewLocally(book.bookId) : this.session.review(book.bookId, modelChecks));
    const revisionId = String(this.db.prepare('SELECT manuscript_revision_id id FROM review_runs WHERE review_run_id = ?').get(reviewRunId)!.id);
    const blocks = this.blocks(revisionId);
    if (judge !== undefined) this.judgments.set(revisionId, judge((position, words) => {
      const { blockId, text } = blocks[position - 1]!, from = [...text.slice(0, text.indexOf(words))].length;
      return { blockId, fromGrapheme: from, toGrapheme: from + [...words].length, expectedText: words };
    }));
    const { ledgerId, revision } = this.ledgers.open(book.bookId, reviewRunId);
    this.ledgers.refresh({ bookId: book.bookId, ledgerId, expectedRevision: revision });
    return { reviewRunId, revisionId, ledgerId };
  }

  /** The editor types at the end of one paragraph, and preparing a model check saves the manuscript as its next revision. Nothing is sent. */
  edit(book: LedgerBook, position: number, insertText: string): void {
    this.session.append(book, position, insertText);
    this.session.prepare(book.bookId, ['typos-and-usage']);
  }

  blocks(revisionId: string): Array<{ blockId: string; position: number; text: string; digest: string }> {
    return this.db.prepare('SELECT block_id, position, text, digest FROM manuscript_block_versions WHERE revision_id = ? ORDER BY position').all(revisionId)
      .map((row) => ({ blockId: String(row.block_id), position: Number(row.position), text: String(row.text), digest: String(row.digest) }));
  }
  ledger(book: LedgerBook, round: Round): ReviewLedgerProjection { return this.ledgers.read(book.bookId, round.ledgerId); }

  /** The finding on one paragraph's 「…」: a single ellipsis the local rule proposes to write in full. */
  member(book: LedgerBook, round: Round, position: number): ReviewLedgerSubject {
    const found = this.ledger(book, round).members.filter((member) => member.anchor.position === position && member.anchor.text === '…');
    if (found.length !== 1) throw new Error(`第 ${position} 段有 ${found.length} 项发现`);
    return { kind: 'member', id: found[0]!.memberId };
  }
  judgment(book: LedgerBook, round: Round, key: string): ReviewLedgerSubject {
    return { kind: 'judgment', id: this.ledger(book, round).judgments.find((judgment) => judgment.judgmentKey === key)!.judgmentId };
  }
  decide(book: LedgerBook, round: Round, subject: ReviewLedgerSubject, choice: ReviewLedgerDecisionChoice, note: string | null = null): void {
    this.ledgers.decide({ bookId: book.bookId, ledgerId: round.ledgerId, expectedRevision: this.ledger(book, round).latestRevision, clientCommandId: randomUUID(), subject, choice, note });
  }

  /** The author's outline with one selected judgement, exported as DOCX; `delivered` records it as sent, which is a step of its own. */
  async deliver(book: LedgerBook, round: Round, judgmentKey: string, delivered = true): Promise<string> {
    const { db, roots } = this, work = (): never => { throw new Error('unused'); };
    vi.spyOn(readThroughContent, 'pinnedEditorialContent').mockReturnValue(new EditorialContentService(db).freeze(book.bookId));
    try {
      const complete = (ledger: ReviewLedgerProjection): ReviewLedgerProjection => ({ ...ledger, complete: true, gaps: [], delivery: { deliverable: true, blockers: [], disclosures: [] },
        checks: ledger.checks.map((check) => check.required ? { ...check, state: 'done-no-findings', reason: null } : check) });
      const drafts = new DeliveryDrafts(db, { dataRoot: roots.dataRoot, allowed: () => true, readLedger: () => complete(this.ledger(book, round)),
        manuscriptExport: new ManuscriptExportStore(db, { dataRoot: roots.dataRoot, readObject: work, checkpointOwner: {
          createManuscriptCheckpointWork: work, advanceManuscriptCheckpointWork: work, finalizeManuscriptCheckpointWork: work, cancelManuscriptCheckpointWork: work } }) });
      const key: DeliveryKey = { bookId: book.bookId, revisionId: round.revisionId, runId: round.reviewRunId, view: 'outline', audience: 'author' };
      const ref = () => { const { version, ledgerRevision } = drafts.readDeliveryDraft(key); return { key, version, ledgerRevision }; };
      const id = `judgment:${judgmentKey}`;
      drafts.changeDeliveryDraft({ ref: ref(), change: { kind: 'select', id, selected: true } });
      drafts.changeDeliveryDraft({ ref: ref(), change: { kind: 'edit', id, field: 'topic', text: '顺序' } });
      const preview = drafts.previewAuthorOutline(ref());
      const { exportId } = await drafts.exportAuthorOutline(preview, join(roots.inputRoot, `提纲-${randomUUID()}.docx`));
      if (delivered) drafts.recordAuthorDelivery({ key, exportId });
      return exportId;
    } finally { vi.restoreAllMocks(); }
  }
}

/** A judgement as the read-through hands it over. */
export const judged = (judgmentKey: string, claim: string, primaryAnchors: ReviewLedgerJudgmentInput['primaryAnchors'], more: Partial<ReviewLedgerJudgmentInput> = {}): ReviewLedgerJudgmentInput => ({
  judgmentKey, standing: 'standing', standingReason: null, severity: 'should', claim, primaryAnchors, findings: [], premises: [], counterexample: null, risk: null, outwardWording: '是否考虑换个叙述顺序？', ...more });
