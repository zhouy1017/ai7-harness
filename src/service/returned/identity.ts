import type { DatabaseSync } from 'node:sqlite';
import type { ReviewLedgerProjection, ReviewLedgerSubject } from '../../shared/protocol/review-ledger.js';
import type {
  ReturnedIdentityComparison, ReturnedIdentityInput, ReturnedIdentityItem, ReturnedIdentityResult, ReturnedIdentitySources, ReturnedLedgerRef, ReturnedReason, ReturnedReasonCode, ReturnedVerdict,
} from '../../shared/protocol/returned-identity.js';
import { AnalysisError } from '../analysis/canonical.js';
import { ReviewLedgerError, ReviewLedgers } from '../review/review-ledger.js';
import { readLedgerRun } from '../review/review-ledger-facts.js';
import { StoreError } from '../store-records.js';
import { askedItem, compareType, type AskedItem, type FindingRecords, type LedgerItem, type NewReview } from './identity-decision.js';
import { deliveredScope, refusalOf, refuse, returnedScope, returnedSources, ReturnedRefusal, type DeliveredScope, type SavedRevision } from './identity-scope.js';
import { comparePlace, RevisionWords } from './identity-text.js';

/**
 * Finds the old decisions of a delivered review in the manuscript that came back (Issue #1903; ADR 0113 §5). Read-only: it opens,
 * refreshes and decides no ledger. `new ReturnedIdentity(db)` is the whole construction; a composition root that already holds its
 * ledgers hands them in. The protocol file says what a `local-match` still owes.
 */
export interface ReturnedIdentityPorts { readonly ledgers?: Pick<ReviewLedgers, 'find' | 'read'> }

const REASONS: Readonly<Record<ReturnedReasonCode, readonly [detail: string, recovery: string]>> = {
  'return-unproven': ['导入记录不能说明这份返稿来自这次送达。', '请核对所选的送达和导入，或由编辑确认二者的关系。'],
  'old-place-unverified': ['上一稿没有可逐字核对的位置。', '请在上一稿底账中看过原处，再对新稿决定。'],
  'words-missing': ['返稿中已没有这处原字。', '请对照原处看改写或删除后的文字，再决定。'],
  'old-place-repeated': ['上一稿有多处文字和前后文都相同，分不出原来指哪一处。', '请逐处查看后在新稿重新决定。'],
  'place-repeated': ['返稿有多处文字和前后文都相同。', '请从列出的位置中认定一处。'],
  'context-changed': ['原字还在，所在段落或相邻段落已不同。', '请对照列出的位置，确认是否仍是同一处。'],
  'not-decided': ['上一稿没有对这一项作出仍有效的决定。', '请在新稿中决定。'],
  'decision-outdated': ['上一稿的决定作出后，这一项的内容又有了新版本。', '请看过上一稿的新版本，再对新稿决定。'],
  'old-item-withdrawn': ['上一稿的这项判断已撤回。', '无须沿用；如仍有疑问，请在新稿重新提出。'],
  'old-item-repeated': ['上一稿在同一处有多项相同的问题，分不出哪一项对应新稿。', '请合看这些项目后在新稿决定。'],
  'new-review-missing': ['返稿还没有新的审阅底账，不能核对是不是同一种决定。', '请先对返稿补检，再对照。'],
  'new-check-unfinished': ['返稿的同一项检查还没有查完这一处。', '请先补齐这项检查，再对照。'],
  'not-reported': ['返稿的同一项检查已查过，没有再报告这一处。', '原决定留在上一稿底账；新稿暂无须决定。'],
  'type-changed': ['返稿这一处是另一种问题：检查、条款、建议或处理方式不同。', '请把它作为新的问题决定。'],
  'question-unclear': ['返稿这一处有相近的项目，记录不足以认定是同一个问题。', '请对照两稿的说明，由编辑决定。'],
  'new-item-repeated': ['返稿有多项与这一项相同的问题。', '请从列出的项目中逐项决定。'],
  'new-decision-differs': ['编辑已在返稿对这一处作出不同的决定。', '以返稿的决定为准；如需改变，请在返稿底账修改。'],
};
const reasonOf = (code: ReturnedReasonCode): ReturnedReason => ({ code, detail: REASONS[code][0], recovery: REASONS[code][1] });

/** The least certain of several places speaks for the item. */
const ORDER: ReadonlyArray<ReturnedVerdict> = ['changed', 'ambiguous', 'unverified', 'same'];
const together = (verdicts: ReadonlyArray<ReturnedVerdict>): ReturnedVerdict => ORDER.find((verdict) => verdicts.includes(verdict)) ?? 'unverified';

interface LedgerSide { readonly ledger: ReviewLedgerProjection; readonly asked: ReadonlyArray<AskedItem> }
const itemsOf = (ledger: ReviewLedgerProjection): LedgerItem[] => [...ledger.members, ...ledger.judgments];
const refOf = ({ key, revision }: ReviewLedgerProjection): ReturnedLedgerRef => ({ ledgerId: key.ledgerId, revision, reviewRunId: key.primaryReviewRunId });
const ordinalOf = (ledger: ReviewLedgerProjection): number => ledger.contributors.find((run) => run.primary)!.runOrdinal;
const named = (left: ReviewLedgerSubject, right: ReviewLedgerSubject): boolean => left.kind === right.kind && left.id === right.id;

export class ReturnedIdentity {
  readonly #db: DatabaseSync;
  readonly #ledgers: Pick<ReviewLedgers, 'find' | 'read'>;

  constructor(db: DatabaseSync, ports: ReturnedIdentityPorts = {}) {
    this.#db = db;
    this.#ledgers = ports.ledgers ?? new ReviewLedgers(db);
  }

  /** The deliveries and returns there are. {@link compare} judges whether two of them belong together. */
  sources(bookId: string): ReturnedIdentitySources { return returnedSources(this.#db, bookId); }

  /** The same records always give the same answer. A record its owner refuses is a refusal here, never an empty result. */
  compare(input: ReturnedIdentityInput): ReturnedIdentityResult {
    try {
      return this.#compare(input);
    } catch (error) {
      if (error instanceof ReturnedRefusal) return error.refusal;
      if (error instanceof ReviewLedgerError || error instanceof AnalysisError || error instanceof StoreError) return refusalOf('record-damaged');
      throw error;
    }
  }

  #compare(input: ReturnedIdentityInput): ReturnedIdentityComparison {
    const delivered = deliveredScope(this.#db, input.bookId, input.exportId);
    const { revision, importedAt, trace } = returnedScope(this.#db, delivered, input.revisionId, input.reimportRecordId);
    const before = new RevisionWords(delivered.revision.blocks), after = new RevisionWords(revision.blocks);
    const old = this.#side(this.#oldLedger(delivered), before);
    const ledger = this.#newLedger(delivered, revision, old.ledger, input.reviewRunId);
    const now = ledger === null ? null : this.#side(ledger, after), review: NewReview | null = now === null ? null : { items: now.asked, checks: now.ledger.checks };
    const items = itemsOf(old.ledger), subjects = input.subjects;
    if (subjects?.some((subject) => !old.asked.some((asked) => named(asked.question.subject, subject)))) refuse('subject-not-found');

    const compared = items.flatMap((item, index): ReturnedIdentityItem[] => {
      const asked = old.asked[index]!, { subject, choice } = asked.question;
      if (subjects === undefined ? choice === null : !subjects.some((wanted) => named(wanted, subject))) return [];
      const placed = ('memberId' in item ? [item.anchor] : item.primaryAnchors).map((anchor) => comparePlace(anchor, before, after));
      const settled = placed.length > 0 && placed.every((place) => place.found !== null);
      const type = compareType(asked, old.asked.filter((other) => other !== asked), item.recheck.some((recheck) => recheck.cause === 'judgment-revised'), review,
        settled ? placed.map((place) => place.found!) : null, placed.flatMap((place) => place.found ?? place.candidates));
      const words = together(placed.map((place) => place.words)), context = together(placed.map((place) => place.context));
      const codes = new Set<ReturnedReasonCode>([...trace.state === 'unproven' ? ['return-unproven' as const] : [],
        ...placed.length === 0 ? ['old-place-unverified' as const] : [], ...placed.flatMap((place) => place.reasons), ...type.reasons]);
      const decision = choice === null ? null : item.decision;
      return [{ old: { ...asked.question, note: decision?.note ?? null, decidedInRevision: decision?.revision ?? null, decidedAfterDelivery: (decision?.revision ?? 0) > delivered.ledgerRevision },
        places: placed.map(({ reasons: _reasons, ...place }) => place), words, context, decisionType: type.verdict, matched: type.matched, rivals: type.rivals,
        state: codes.size === 0 && words === 'same' && context === 'same' && type.verdict === 'same' ? 'local-match' : 'review', reasons: [...codes].map(reasonOf) }];
    });
    return { status: 'compared', bookId: delivered.bookId, manuscriptId: delivered.manuscriptId, branchId: delivered.branchId,
      delivered: { exportId: delivered.exportId, deliveredAt: delivered.deliveredAt, revisionId: delivered.revision.revisionId, revisionLabel: delivered.revision.label,
        ledger: refOf(old.ledger), deliveredLedgerRevision: delivered.ledgerRevision },
      returned: { revisionId: revision.revisionId, revisionLabel: revision.label, reimportRecordId: input.reimportRecordId, importedAt, ledger: now === null ? null : refOf(now.ledger) },
      trace, items: compared };
  }

  /** The ledger the delivery was made from, with the decisions that stand in it now. */
  #oldLedger({ bookId, revision, reviewRunId, ledgerRevision }: DeliveredScope): ReviewLedgerProjection {
    const standing = this.#ledgers.find(bookId, revision.revisionId, reviewRunId);
    if (standing === null || standing.revision < ledgerRevision) refuse('old-ledger-missing');
    return this.#ledgers.read(bookId, standing.ledgerId);
  }

  /** A later review of the returned text only: the old review never answers for itself. */
  #newLedger({ bookId }: DeliveredScope, { revisionId }: SavedRevision, old: ReviewLedgerProjection, reviewRunId: string | undefined): ReviewLedgerProjection | null {
    const standing = this.#ledgers.find(bookId, revisionId, reviewRunId);
    const ledger = standing === null ? null : this.#ledgers.read(bookId, standing.ledgerId);
    if (ledger !== null && ordinalOf(ledger) > ordinalOf(old)) return ledger;
    if (reviewRunId !== undefined) refuse('new-review-mismatch');
    return null;
  }

  #side(ledger: ReviewLedgerProjection, text: RevisionWords): LedgerSide {
    const records = this.#records(ledger.key.bookId);
    return { ledger, asked: itemsOf(ledger).map((item) => askedItem(item, text, records)) };
  }

  /** Every review that recorded a hit is asked itself. Reviews that disagree on its clause leave the clause unknown. */
  #records(bookId: string): FindingRecords {
    const runs = new Map<string, ReadonlyMap<string, FrozenRules>>();
    const withheld = this.#db.prepare("SELECT 1 FROM review_findings WHERE review_run_id = ? AND finding_id = ? AND json_type(canonical_json, '$.constraintReason') IS NOT NULL");
    return {
      clauseText: (item) => {
        const cited = new Set(item.sources.map(({ reviewRunId }) => {
          let run = runs.get(reviewRunId);
          if (run === undefined) runs.set(reviewRunId, run = new Map(readLedgerRun(this.#db, bookId, reviewRunId).categories.map((category) => [category.categoryId, category.entry as FrozenRules])));
          return clauseOf(run.get(item.checkId), item.clauseRef!);
        }));
        return cited.size === 1 ? [...cited][0]! : null;
      },
      held: (item) => item.sources.some(({ reviewRunId, findingId }) => withheld.get(reviewRunId, findingId) !== undefined),
    };
  }
}

/** The part of a frozen check that its findings cite: rule documents, or the paragraphs of finalized deliverables. */
interface FrozenRules {
  readonly guidelineDocuments?: ReadonlyArray<{ readonly clauses: ReadonlyArray<{ readonly clauseId: string; readonly text: string }> }>;
  readonly deliverables?: { readonly participants: ReadonlyArray<{ readonly documentId: string; readonly paragraphs: ReadonlyArray<{ readonly ref: string; readonly text: string }> }> };
}

export function clauseOf(entry: FrozenRules | undefined, clauseRef: string): string | null {
  for (const { documentId, paragraphs } of entry?.deliverables?.participants ?? []) {
    const paragraph = paragraphs.find((candidate) => candidate.ref === clauseRef);
    if (paragraph !== undefined) return `${documentId}\n${paragraph.text}`;
  }
  for (const { clauses } of entry?.guidelineDocuments ?? []) {
    // A long clause is split into numbered parts, and a finding may cite the whole of it.
    const cited = clauses.filter(({ clauseId }) => clauseId === clauseRef || clauseId.startsWith(`${clauseRef}.`));
    if (cited.length > 0) return cited.map((clause) => clause.text).join('\n');
  }
  return null;
}
