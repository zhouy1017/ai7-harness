import type { ReviewLedgerHighlights, ReviewLedgerProjection, ReviewLedgerStanding, ReviewLedgerSubject } from './protocol/review-ledger.js';

export const MIN_REVIEW_LEDGER_HIGHLIGHTS = 5;
export const MAX_REVIEW_LEDGER_HIGHLIGHTS = 12;

/**
 * What to read first (Issue #1880; ADR 0113 §4): judgements before single hits, `must` before `should`, then manuscript order. It
 * only orders. Nothing is added to reach five, and everything left out is counted and stays in the projection.
 */
export function reviewLedgerHighlights(ledger: Pick<ReviewLedgerProjection, 'members' | 'judgments'>, limit = MAX_REVIEW_LEDGER_HIGHLIGHTS): ReviewLedgerHighlights {
  const shown = Math.min(MAX_REVIEW_LEDGER_HIGHLIGHTS, Math.max(MIN_REVIEW_LEDGER_HIGHLIGHTS, Math.trunc(limit)));
  const settled = (item: ReviewLedgerStanding): boolean => item.decision !== null && item.decision.choice !== 'withdraw' && item.decision.choice !== 'accept';
  const open: Array<{ subject: ReviewLedgerSubject; rank: number; position: number }> = [];
  for (const judgment of ledger.judgments) {
    if (judgment.severity === 'note' || judgment.standing === 'withdrawn' || settled(judgment)) continue;
    const rank = (judgment.severity === 'must' ? 0 : 2) + (judgment.standing === 'candidate' ? 1 : 0);
    open.push({ subject: { kind: 'judgment', id: judgment.judgmentId }, rank, position: judgment.primaryAnchors[0]?.position ?? Number.MAX_SAFE_INTEGER });
  }
  for (const member of ledger.members) {
    if (member.severity !== 'must' || settled(member)) continue;
    open.push({ subject: { kind: 'member', id: member.memberId }, rank: 4, position: member.anchor.position ?? Number.MAX_SAFE_INTEGER });
  }
  open.sort((left, right) => left.rank - right.rank || left.position - right.position);
  return { items: open.slice(0, shown).map((entry) => entry.subject), remaining: ledger.members.length + ledger.judgments.length - Math.min(shown, open.length) };
}
