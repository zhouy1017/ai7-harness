import type { CoverageManifestUnitProjection, ReviewFindingSeverity } from '../../shared/protocol.js';
import { sha256Hex } from '../analysis/canonical.js';
import type { ManifestBlockInput } from '../analysis/coverage-manifest.js';
import type { RevealCandidate, RevealJudgement } from '../../shared/protocol/editorial-content.js';
import { judgeReveal } from '../editorial-content/reveal-timing.js';
import { contentGapReason, pinnedContentRule, type ReadThroughContent } from './read-through-content.js';
import type { CrossUnitOutcome } from '../analysis/reducers.js';
import type { DynamicStageReadBack } from '../provider/dynamic-stage.js';
import { contentAnchor, judgmentKeyOf, pinnedSource, readingAnchor, type CheckedReveal, type FactClaim, type JudgmentSubject, type CheckedQuote, type ReadingAnchor, type ReadingState, type ReadThroughCheckResult, type ReadThroughPremise, type ReadThroughStanding } from './read-through-contract.js';

/** One judgement with what the program could prove about it. A `candidate` is 待核 and never becomes a card on the manuscript. */
export interface ReadThroughJudgment {
  readonly judgmentKey: string;
  readonly origin: 'window' | 'cross-check';
  readonly standing: ReadThroughStanding;
  readonly standingReason: string | null;
  /** The check owed on it ended, one way or another. */
  readonly settled: boolean;
  readonly severity: ReviewFindingSeverity;
  /** What the window first gave it, kept beside a downgrade. */
  readonly proposedSeverity: ReviewFindingSeverity;
  readonly about: JudgmentSubject;
  /** K03's own reading of a timing judgement, with the passages it rested on for a later recheck. */
  readonly reveal: RevealJudgement | null;
  /** What a factual judgement claims, for K04 to hold against the pages kept for this Book. */
  readonly fact: FactClaim | null;
  readonly claim: string;
  readonly clauseId: string | null;
  readonly unitOrdinal: number;
  readonly primary: ReadingAnchor | null;
  readonly premises: readonly ReadThroughPremise[] | null;
  readonly counterexample: { readonly statement: string; readonly anchor: ReadingAnchor } | null;
  readonly checkedBlocks: readonly string[];
  readonly risk: string | null;
  readonly outwardWording: string | null;
  /** The card's own identity in the Result Set; `null` for a judgement that has none. */
  readonly findingId: string | null;
}

export const UNLOCATED_PRIMARY = '主依据没有在读到的原文中唯一定位，尚待核对。';
export const NOT_CHECKED = '没有完成跨章反向核对，尚待核对。';
export const NO_READ_BACK = '没有为这条判断回读原文，尚待核对。';
export const FACT_OPEN = '涉及真实世界的断言；通读不取外部证据，须由事实核查留存原页后再下结论。';
export const COUNTER_UNPROVED = '所称的反例没有在回读的原文中找到，原判断保留待核。';

const LOWER: Readonly<Record<ReviewFindingSeverity, ReviewFindingSeverity>> = { must: 'should', should: 'note', note: 'note' };
const RANK: Readonly<Record<ReviewFindingSeverity, number>> = { must: 2, should: 1, note: 0 };

type Blocks = ReadonlyMap<string, Pick<ManifestBlockInput, 'text' | 'position' | 'kind'>>;

/** The blocks fetched in the stage whose words are still the pinned revision's. A receipt that no longer matches proves nothing. */
function fetchedBlocks(readBack: DynamicStageReadBack | null, blocks: Blocks): ReadonlySet<string> {
  return new Set((readBack?.blocks ?? []).filter((entry) => { const block = blocks.get(entry.blockId); return block !== undefined && sha256Hex(block.text) === entry.digest; })
    .map((entry) => entry.blockId));
}

/** Keep, downgrade or withdraw each judgement from the stage's answer and from what was provably fetched — never from the answer alone. */
export function resolveReadThroughJudgments(state: ReadingState, crossUnit: CrossUnitOutcome, units: readonly CoverageManifestUnitProjection[], blocks: Blocks,
  content: ReadThroughContent | null): readonly ReadThroughJudgment[] {
  const check = crossUnit.state === 'closed' ? crossUnit.result as ReadThroughCheckResult : null;
  const source = pinnedSource(blocks);
  const fetched = fetchedBlocks(check?.readBack ?? null, blocks);
  const proved = (quote: CheckedQuote | null): { statement: string; anchor: ReadingAnchor } | null => {
    const anchor = quote === null || !fetched.has(quote.blockId) ? null : readingAnchor(blocks, quote.blockId, quote.quote);
    return anchor === null ? null : { statement: quote!.statement, anchor };
  };
  // A premise stays recorded when its place is not proved, and then names none.
  const premisesOf = (window: readonly ReadThroughPremise[], checked: readonly CheckedQuote[]): readonly ReadThroughPremise[] | null => {
    const all = [...window, ...checked.map((premise) => ({ statement: premise.statement, anchor: proved(premise)?.anchor ?? null }))];
    return all.length === 0 ? null : all;
  };
  /**
   * A timing judgement stands only as the pinned K03 rule reads it: its places read back, its far premise named and the three
   * explanations answered. One explanation that still holds keeps the author's words, and a rule that did not run settles nothing.
   */
  const timing = (judgment: ReadThroughJudgment, reveal: CheckedReveal | null): ReadThroughJudgment => {
    if (judgment.about !== 'reveal' || judgment.primary === null || judgment.standing !== 'standing' && judgment.standing !== 'downgraded') return judgment;
    const back = (reason: string, judged: RevealJudgement | null): ReadThroughJudgment => ({ ...judgment, reveal: judged, standing: 'candidate', standingReason: reason, settled: false, findingId: null });
    const rule = pinnedContentRule(content, 'K03', 'strongest-counterexample');
    if (rule === null) return back(contentGapReason(content, 'K03'), null);
    const candidate: RevealCandidate = { claim: judgment.claim, primary: contentAnchor(judgment.primary), premises: (judgment.premises ?? []).flatMap((premise) => premise.anchor === null ? [] : [contentAnchor(premise.anchor)]),
      counterexamples: (reveal?.counterexamples ?? []).map((item) => {
        const anchor = item.blockId === null || item.quote === null || !fetched.has(item.blockId) ? null : readingAnchor(blocks, item.blockId, item.quote);
        return { kind: item.kind, result: item.result, reason: item.reason, anchor: anchor === null ? null : contentAnchor(anchor) };
      }), smallestChange: reveal?.smallestChange ?? '', costOfLeaving: judgment.risk ?? '', authorQuestion: judgment.outwardWording ?? '', readFrom: 'manuscript' };
    const judged = judgeReveal(rule, candidate, source);
    if (judged.state === 'raise') return { ...judgment, reveal: judged };
    return judged.state === 'pending' ? back(judged.reasons.join(''), judged) : { ...judgment, reveal: judged, standing: 'withdrawn', standingReason: judged.reasons.join(''), settled: true, findingId: null };
  };
  /** Reading a book proves what it says, never that the world is so. A fictional matter is judged as text. */
  const factual = (judgment: ReadThroughJudgment): ReadThroughJudgment => judgment.about !== 'fact' || judgment.fact?.context === 'fiction' || judgment.standing === 'withdrawn' ? judgment
    : { ...judgment, standing: 'candidate', standingReason: pinnedContentRule(content, 'K04', 'proposition-evidence') === null ? contentGapReason(content, 'K04') : FACT_OPEN, settled: false, findingId: null };
  const answers = new Map((check?.judgments ?? []).map((judgment) => [judgment.ref, judgment] as const));
  const cardId = (key: string): string => `rfd_${sha256Hex(`read-through/${key}`).slice(0, 24)}`;
  const resolved: ReadThroughJudgment[] = state.candidates.map((candidate) => {
    const answer = answers.get(candidate.ref);
    const checkedBlocks = (answer?.checkedBlocks ?? []).filter((id) => fetched.has(id));
    const counterexample = proved(answer?.counter ?? null);
    const finish = (judgment: ReadThroughJudgment): ReadThroughJudgment => factual(timing(judgment, answer?.reveal ?? null));
    const base = { judgmentKey: candidate.judgmentKey, origin: 'window' as const, about: candidate.about, reveal: null, fact: candidate.fact, proposedSeverity: candidate.severity, claim: candidate.claim, clauseId: candidate.clauseId,
      unitOrdinal: candidate.unitOrdinal, primary: candidate.primary, premises: premisesOf(candidate.premises, answer?.premises ?? []), counterexample, checkedBlocks,
      risk: candidate.risk, outwardWording: answer?.outwardWording ?? null };
    const open = (reason: string): ReadThroughJudgment => ({ ...base, standing: 'candidate', standingReason: reason, settled: false, severity: candidate.severity, findingId: null });
    if (candidate.primary === null) return open(UNLOCATED_PRIMARY);
    if (answer === undefined) return open(crossUnit.state === 'closed' ? NOT_CHECKED : `${NOT_CHECKED}${crossUnit.reason}`);
    if (answer.outcome === 'unsettled') return open(answer.reason ?? NOT_CHECKED);
    if (answer.outcome === 'keep') return checkedBlocks.length === 0 && counterexample === null ? open(NO_READ_BACK)
      : finish({ ...base, standing: 'standing', standingReason: answer.reason, settled: true, severity: candidate.severity, findingId: cardId(candidate.judgmentKey) });
    if (counterexample === null) return open(COUNTER_UNPROVED);
    if (answer.outcome === 'withdraw') return { ...base, standing: 'withdrawn', standingReason: answer.reason ?? counterexample.statement, settled: true, severity: candidate.severity, findingId: null };
    const severity = answer.severity !== null && RANK[answer.severity] < RANK[candidate.severity] ? answer.severity : LOWER[candidate.severity];
    return finish({ ...base, standing: 'downgraded', standingReason: answer.reason ?? counterexample.statement, settled: true, severity, findingId: cardId(candidate.judgmentKey) });
  });
  const keys = new Set(resolved.map((judgment) => judgment.judgmentKey));
  for (const added of check?.added ?? []) {
    const primary = fetched.has(added.blockId) ? readingAnchor(blocks, added.blockId, added.quote) : null;
    const judgmentKey = judgmentKeyOf(added.clauseId, primary, added.claim);
    const unitOrdinal = units.find((unit) => unit.blockIds.includes(added.blockId))?.ordinal;
    // Without a paragraph of this manuscript there is nothing to show and nothing to check again.
    if (keys.has(judgmentKey) || unitOrdinal === undefined) continue;
    keys.add(judgmentKey);
    const counterexample = proved(added.counter), checkedBlocks = added.checkedBlocks.filter((id) => fetched.has(id) && id !== added.blockId);
    const reason = primary === null ? UNLOCATED_PRIMARY : checkedBlocks.length === 0 && counterexample === null ? NO_READ_BACK : null;
    const fact: FactClaim | null = added.about !== 'fact' ? null : { context: 'uncertain-speaker', propositions: [{ statement: added.claim, time: null, place: null }] };
    resolved.push(factual(timing({ judgmentKey, origin: 'cross-check', about: added.about, reveal: null, fact, standing: reason === null ? 'standing' : 'candidate', standingReason: reason ?? added.reason, settled: reason === null,
      severity: added.severity, proposedSeverity: added.severity, claim: added.claim, clauseId: added.clauseId, unitOrdinal, primary,
      premises: premisesOf([], added.premises), counterexample, checkedBlocks, risk: added.risk, outwardWording: added.outwardWording, findingId: reason === null ? cardId(judgmentKey) : null }, added.reveal)));
  }
  return resolved;
}
