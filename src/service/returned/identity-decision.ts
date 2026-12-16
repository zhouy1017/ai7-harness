import type { ReviewLedgerCheck, ReviewLedgerDecisionChoice, ReviewLedgerJudgmentProjection, ReviewLedgerMemberProjection } from '../../shared/protocol/review-ledger.js';
import type { ReturnedPlace, ReturnedQuestion, ReturnedReasonCode, ReturnedVerdict } from '../../shared/protocol/returned-identity.js';
import { normalizeLine } from '../analysis/canonical.js';
import type { RevisionWords } from './identity-text.js';

/**
 * The kind of decision on each side (Issue #1903). Pure. A question is the check, the rule's own text and what was proposed or said;
 * no ledger ID takes part: a member's and a judgement's are hashes of a number, a rule's ordinal or a paragraph identity that the
 * next review can give to something else.
 */
export type LedgerItem = ReviewLedgerMemberProjection | ReviewLedgerJudgmentProjection;

/** What one item asked, with the places its own revision bears out. */
export interface AskedItem {
  readonly question: ReturnedQuestion;
  /** Verified places only. `complete` is false when the item names one that is not. */
  readonly places: ReadonlyArray<ReturnedPlace>;
  readonly complete: boolean;
  readonly withdrawn: boolean;
  /** It cites a rule that its own review's records no longer show. */
  readonly ruleLost: boolean;
  /** Paragraphs it names without an exact place. */
  readonly looseBlocks: ReadonlyArray<string>;
}

/** What the reviews' own records say of a finding beyond its ledger member. */
export interface FindingRecords {
  /** A clause number read inside the review that used it. `null` when that review's frozen rules do not hold it. */
  clauseText(item: ReviewLedgerMemberProjection): string | null;
  /** The review withheld its proposal: 本处保留 or a Book rule stood at the place when it was written. */
  held(item: ReviewLedgerMemberProjection): boolean;
}

const LOCAL_RULE = /^([A-Z][A-Z0-9]*)\/v\d+ · /u;
const standingChoice = (choice: ReviewLedgerDecisionChoice | undefined): ReturnedQuestion['choice'] => choice === undefined || choice === 'withdraw' ? null : choice;

export function askedItem(item: LedgerItem, text: RevisionWords, records: FindingRecords): AskedItem {
  const member = 'memberId' in item, anchors = member ? [item.anchor] : item.primaryAnchors;
  const verified = anchors.map((anchor) => text.verified(anchor)), choice = standingChoice(item.decision?.choice);
  // 确定性检查 has no clauses: its rule's id opens the line it records. The rule's version is the consumer's to compare.
  const local = member && item.checkId === 'local-text-check';
  const rule = !member ? null : local ? LOCAL_RULE.exec(item.stateLine ?? '')?.[1] ?? null : item.clauseRef === null ? null : records.clauseText(item);
  return {
    question: member
      ? { subject: { kind: 'member', id: item.memberId }, checkId: item.checkId, checkLabel: item.checkLabel, output: item.output,
        rule, replacement: item.replacement, held: records.held(item), statement: item.note, choice }
      : { subject: { kind: 'judgment', id: item.judgmentId }, checkId: item.producer, checkLabel: item.producer === 'read-through' ? '按章通读' : '统合总结', output: 'judgment',
        rule, replacement: null, held: false, statement: item.claim, choice },
    places: verified.flatMap((range) => range === null ? [] : [text.place(range)]),
    complete: verified.length > 0 && verified.every((range) => range !== null),
    withdrawn: !member && item.standing === 'withdrawn',
    ruleLost: member && rule === null && (local || item.clauseRef !== null),
    looseBlocks: anchors.flatMap((anchor, index) => verified[index] === null && anchor.blockId !== null ? [anchor.blockId] : []),
  };
}

/** Whether two items ask the same thing. `unclear` is not a smaller `changed`: the records do not say. */
export function sameQuestion({ question: left, ...first }: AskedItem, { question: right, ...second }: AskedItem): 'same' | 'changed' | 'unclear' {
  if (left.subject.kind !== right.subject.kind || left.checkId !== right.checkId) return 'changed';
  if (left.rule !== null && right.rule !== null && left.rule !== right.rule) return 'changed';
  const held = left.held || right.held, stated = normalizeLine(left.statement) === normalizeLine(right.statement);
  // A place already kept comes back as a bare annotation, so its missing proposal is the old decision at work and no difference.
  if (!held && (left.output !== right.output || left.replacement !== right.replacement)) return 'changed';
  if (first.ruleLost || second.ruleLost || (left.rule === null) !== (right.rule === null)) return 'unclear';
  // An exact proposal says what is asked. Without one the statement has to, and other wording may still mean the same.
  if (held) return left.rule !== null && stated ? 'same' : 'unclear';
  return left.replacement !== null || stated ? 'same' : 'unclear';
}

const samePlace = (left: ReturnedPlace, right: ReturnedPlace): boolean =>
  left.blockId === right.blockId && left.fromGrapheme === right.fromGrapheme && left.toGrapheme === right.toGrapheme;
const across = (left: ReturnedPlace, right: ReturnedPlace): boolean =>
  left.blockId === right.blockId && left.fromGrapheme < right.toGrapheme && right.fromGrapheme < left.toGrapheme;
/** Exactly these places, whole on both sides. */
const atPlaces = (item: AskedItem, places: ReadonlyArray<ReturnedPlace>): boolean => item.complete && places.length > 0 && item.places.length === places.length &&
  places.every((place) => item.places.some((own) => samePlace(own, place)));

export interface NewReview { readonly items: ReadonlyArray<AskedItem>; readonly checks: ReadonlyArray<ReviewLedgerCheck> }
export interface ComparedType { readonly verdict: ReturnedVerdict; readonly matched: ReturnedQuestion | null; readonly rivals: ReadonlyArray<ReturnedQuestion>; readonly reasons: ReadonlyArray<ReturnedReasonCode> }

/**
 * The kind of decision, judged apart from where it stands. `found` are the settled places, one for each of the old item's. While one
 * is open, every new item about the same words is shown and none is matched; `open` are the closest places to look at.
 */
export function compareType(old: AskedItem, others: ReadonlyArray<AskedItem>, outdated: boolean, review: NewReview | null,
  found: ReadonlyArray<ReturnedPlace> | null, open: ReadonlyArray<ReturnedPlace>): ComparedType {
  const places = found ?? open, words = new Set(old.places.map((place) => place.text));
  const elsewhere = (own: ReturnedPlace): boolean => found === null && words.has(own.text);
  const near = (review?.items ?? []).filter((item) => !item.withdrawn &&
    (item.places.some((own) => elsewhere(own) || places.some((place) => across(own, place))) || item.looseBlocks.some((blockId) => places.some((place) => place.blockId === blockId))));
  const same = near.filter((item) => (found !== null ? atPlaces(item, found) : item.complete && item.places.every(elsewhere)) && sameQuestion(old, item) === 'same');
  const rivals = (matched: AskedItem | null): ReturnedQuestion[] => near.filter((item) => item !== matched).map((item) => item.question);
  const answer = (verdict: ReturnedVerdict, reasons: ReadonlyArray<ReturnedReasonCode>, matched: AskedItem | null = null): ComparedType =>
    ({ verdict, matched: matched?.question ?? null, rivals: rivals(matched), reasons });

  if (old.question.choice === null) return answer('unverified', ['not-decided']);
  if (old.withdrawn) return answer('unverified', ['old-item-withdrawn']);
  if (outdated) return answer('unverified', ['decision-outdated']);
  // Two old items with one question at one place could each claim the new one, whichever of them was decided.
  if (others.some((item) => !item.withdrawn && atPlaces(item, old.places) && sameQuestion(old, item) === 'same')) return answer('ambiguous', ['old-item-repeated']);
  if (review === null) return answer('unverified', ['new-review-missing']);
  if (same.length > 1) return answer('ambiguous', ['new-item-repeated']);
  if (same.length === 1) {
    const { choice } = same[0]!.question;
    return choice === null || choice === old.question.choice ? answer('same', [], found === null ? null : same[0]!) : answer('changed', ['new-decision-differs']);
  }
  // The place itself is what is missing, and its own verdict says so.
  if (places.length === 0) return answer('unverified', []);
  if (near.length > 0) return near.every((item) => sameQuestion(old, item) === 'changed') ? answer('changed', ['type-changed']) : answer('unverified', ['question-unclear']);
  return answer('unverified', [covered(old.question, review, places) ? 'not-reported' : 'new-check-unfinished']);
}

/** Whether the new review really looked at these paragraphs with the same check. Only then is silence an answer. */
function covered(question: ReturnedQuestion, { checks }: NewReview, places: ReadonlyArray<ReturnedPlace>): boolean {
  const check = checks.find((entry) => entry.checkId === question.checkId);
  return check !== undefined && places.length > 0 && places.every(({ position }) =>
    check.intervals.some((interval) => interval.startPosition <= position && interval.endPosition >= position && interval.state.startsWith('done')));
}
