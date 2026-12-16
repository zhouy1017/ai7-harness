import type { DatabaseSync } from 'node:sqlite';
import type { ContinuationDecision } from '../../shared/protocol/returned-continuation.js';
import type { ReturnedIdentityComparison, ReturnedIdentityItem } from '../../shared/protocol/returned-identity.js';
import type { ReturnedPremiseItem, ReturnedPremises } from '../../shared/protocol/returned-premises.js';
import type { ReviewLedgerProjection, ReviewLedgerSubject } from '../../shared/protocol/review-ledger.js';
import { canonicalJson } from '../analysis/canonical.js';
import type { LedgerRun } from '../review/review-ledger-facts.js';
import { checkVersion } from './continuation-evidence.js';
import type { LockedAgreement } from '../../shared/protocol/returned-agreement.js';

interface Evidence {
  readonly comparison: ReturnedIdentityComparison;
  readonly premises: ReturnedPremises;
  readonly run: LedgerRun;
  readonly old: ReviewLedgerProjection;
  readonly nextRun: LedgerRun | null;
  readonly next: ReviewLedgerProjection | null;
  readonly currentPremises: ReturnedPremises | null;
  readonly confirmationId: string;
  readonly locks: readonly LockedAgreement[];
}

function item(ledger: ReviewLedgerProjection, subject: ReviewLedgerSubject) {
  return subject.kind === 'member' ? ledger.members.find(m => m.memberId === subject.id) : ledger.judgments.find(j => j.judgmentId === subject.id);
}

function locksOf(identity: ReturnedIdentityItem, { locks, old }: Evidence) {
  const original = item(old, identity.old.subject)!;
  const members = 'memberId' in original ? [original.memberId] : original.memberIds;
  return locks.filter(lock => lock.members.some(sent =>
    ('judgmentKey' in original && sent.id === 'judgment:' + original.judgmentKey) ||
    sent.memberIds.some(id => members.includes(id)) ||
    identity.places.some(({ old: place }) => place && place.blockId === sent.anchor.blockId &&
      place.fromGrapheme < sent.anchor.toGrapheme && place.toGrapheme > sent.anchor.fromGrapheme)))
    .map(({ exportId, threadId, revision }) => ({ exportId, threadId, revision }));
}

// Position and time can move between reviews. The quoted words, kind of evidence and source pins must still match.
function basis(item: ReturnedPremiseItem) {
  return canonicalJson({ evidence: item.evidence.map(({ position: _, ...quote }) => quote),
    sources: item.sources.map(({ usedAt: _, ...source }) => source) });
}

export function decisionsOf(db: DatabaseSync, evidence: Evidence): ContinuationDecision[] {
  const { run, old, nextRun, next, currentPremises, comparison } = evidence;
  const versions = new Map<string, boolean>();
  function sameVersion(id: string) {
    if (!currentPremises || !next || !nextRun) return false;
    if (!versions.has(id)) {
      const from = checkVersion(db, run, old, id), to = checkVersion(db, nextRun, next, id);
      versions.set(id, !!from && !!to && from.version === to.version && from.prompt === to.prompt && from.schema === to.schema && from.provider === to.provider);
    }
    return versions.get(id);
  }
  return comparison.items.map(identity => {
    const subject = identity.old.subject, locks = locksOf(identity, evidence);
    const premises = evidence.premises.items.find(p => p.subject.kind === subject.kind && p.subject.id === subject.id)!;
    const answer = (state: ContinuationDecision['state'], reason: string, step: string): ContinuationDecision =>
      ({ identity, premises, locks, state, reason, next: step });
    const review = (reason: string, step = '请对照原处与依据，在新稿复核。') => answer('review', reason, step);
    if (locks.length) return answer('locked', '这一处已有协商决定。', '请查看协商记录，依据变化只供复核。');
    if (premises.state !== 'unchanged') return review(premises.changes[0]!.detail, premises.changes[0]!.recovery);
    if (identity.state !== 'local-match' || !identity.matched || !next) return review(identity.reasons[0]?.detail ?? '尚未核对同一问题。', identity.reasons[0]?.recovery);
    const current = item(next, identity.matched.subject);
    if (!current || current.recheck.length || next.freshness.state !== 'current') return review('新稿中这一项还需要复核。');
    if (!sameVersion(identity.old.checkId)) return review('两稿的工序、版本或来源权限不同，或检查还不完整。');
    const matched = identity.matched.subject;
    const now = currentPremises?.items.find(p => p.subject.kind === matched.kind && p.subject.id === matched.id);
    if (now?.state !== 'unchanged' || basis(premises) !== basis(now)) return review('新稿这一项的依据与原决定不一致或无法核对。');
    const carried = current.decision?.carriedFrom;
    if (carried?.ledgerId === old.key.ledgerId && carried.revision === identity.old.decidedInRevision &&
      carried.exportId === comparison.delivered.exportId && carried.reimportRecordId === comparison.returned.reimportRecordId &&
      carried.confirmationId === evidence.confirmationId && canonicalJson(carried.subject) === canonicalJson(subject))
      return answer('carried', '已沿用上轮决定。', '可在新稿底账改变决定。');
    if (current.decision) return answer('decided', '新稿已有编辑决定。', '请在新稿底账查看或改变决定。');
    return answer('eligible', '原字、上下文、问题及已记录的依据相符。', '可沿用上轮决定，或在新稿另作决定。');
  });
}
