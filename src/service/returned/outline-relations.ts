import type { DatabaseSync } from 'node:sqlite';
import type { LockedAgreement } from '../../shared/protocol/returned-agreement.js';
import type { ReturnedIdentityComparison } from '../../shared/protocol/returned-identity.js';
import type { ReturnedOutlineCandidate, ReturnedOutlineClaim, ReturnedOutlineReason } from '../../shared/protocol/returned-outline.js';
import type { ReturnedPremiseItem } from '../../shared/protocol/returned-premises.js';
import type { ReviewLedgerProjection } from '../../shared/protocol/review-ledger.js';
import { canonicalJson } from '../analysis/canonical.js';
import type { DeliveryCandidate, DraftContent } from '../delivery-draft-edit.js';
import { pinnedEditorialContent } from '../review/read-through-content.js';
import { requireStore } from '../store-records.js';
import { judgmentId, questionsAt, type LockOf } from './outline-locks.js';
import { heldBy, isAside } from './outline-plan.js';

const REASONS = {
  'return-unconfirmed': ['还没有确认这份返稿是对这次送达的答复。', '请先在返稿来源中确认，再重新打开对照。'],
  'locks-unchecked': ['协商记录没有核对，不知道哪些条目已有共识或约定保留。', '请先打开本书的协商记录，再重新打开对照。'],
  'draft-stale': ['本轮提纲早于现在的底账。', '请先在本轮提纲中刷新并保存，再重新打开对照。'],
  'manuscript-stale': ['稿件在这次审阅之后又改动过。', '请先对当前稿补检，再重新打开对照。'],
  'identity-unchecked': ['这一项指的是本轮哪里，还没有核对。', '请对照两轮的说明，由编辑认领，或先留在一旁。'],
  'premises-unchecked': ['这一项的依据没有核对。', '请先恢复上轮审阅的记录；也可以由编辑核对后认领。'],
  'premises-unrecorded': ['上轮没有记录这一项的依据，不能说它没有变化。', '请重新查看原文，再由编辑认领。'],
  'versions-differ': ['两次审阅所用的通读方法或内容版本不同，或没有记录。', '请对照两轮的说明，再由编辑认领。'],
  'target-taken': ['本轮的同一项已对应另一条。', '请核对两条是否重复，再由编辑处理。'],
  'locked-place': ['本轮这一处属于另一条已有共识或约定保留的讨论。', '需要改动时，请先在协商记录中重开。'],
  regrouped: ['上轮合并的几条，本轮已另行合并，所以没有带过来。', '合并时写的文字仍在上轮提纲。需要时请先拆分本轮的合并。'],
  grouped: ['合并中有条目在本轮没有对应，整条不能外发。', '请认领这些条目，或带过来后拆分。'],
  'own-words': ['这里的文字含有上轮的内部意见，已取消选入。', '请先改写成给作者的措辞，再选入。'],
} as const satisfies Record<string, readonly [detail: string, recovery: string]>;
export const reason = (code: keyof typeof REASONS): ReturnedOutlineReason => ({ code, detail: REASONS[code][0], recovery: REASONS[code][1] });

export interface RelationInput {
  claims: readonly ReturnedOutlineClaim[];
  runId: string;
  last: DraftContent;
  now: DraftContent;
  items: readonly DeliveryCandidate[];
  before: ReviewLedgerProjection;
  after: ReviewLedgerProjection;
  /** Null when the two rounds could not be compared. */
  compared: ReturnedIdentityComparison | null;
  /** By the old judgement's ledger ID; null when last round's evidence could not be read. */
  premises: ReadonlyMap<string, ReturnedPremiseItem> | null;
  /** Both readings used the same recorded method. */
  compatible: boolean;
  lockLast: LockOf;
  lockNow: LockOf;
}

export interface Relations {
  settled: ReadonlyMap<string, { to: string; claimed: boolean }>;
  locksOnLast(id: string): LockedAgreement[];
  /** Why the checks did not settle an item, or what changed under one the editor claimed. */
  reasons(id: string): ReturnedOutlineReason[];
  candidates(id: string): ReturnedOutlineCandidate[];
}

/**
 * Which item of this round answers each of last round's (Issue #1909). Words, context and kind of decision (#1903), the recorded
 * premises (#1904) and the method of both readings have to agree; an equal number or title says nothing. The rest is the editor's
 * to claim, and stays apart until then.
 */
export function relate({ claims, runId, last, now, items, before, after, compared, premises, compatible, lockLast, lockNow }: RelationInput): Relations {
  const old = new Map(before.judgments.map((judgment) => [judgmentId(judgment.judgmentKey), judgment.judgmentId]));
  const answers = new Map(compared?.items.map((item) => [item.old.subject.id, item]));
  const names = new Map(after.judgments.map((judgment) => [judgment.judgmentId, judgmentId(judgment.judgmentKey)]));
  const members = new Map(last.members.map((member) => [member.id, member])), named = new Set(items.map(({ id }) => id));
  const answerOf = (id: string) => answers.get(old.get(id) ?? ''), basisOf = (id: string) => premises?.get(old.get(id) ?? '');

  const locksOnLast = (id: string): LockedAgreement[] => { const member = members.get(id); return member ? lockLast(member) : []; };
  const beyond = (locks: readonly LockedAgreement[], id: string): boolean =>
    locks.some((lock) => !locksOnLast(id).some((own) => own.exportId === lock.exportId && own.threadId === lock.threadId));
  const originsOf = (id: string) => [{ runId, id, claimed: false }, ...members.get(id)?.origins ?? []];

  // An item that already stands for another one is not free, whether this draft or the checks say so.
  const taken = new Set(now.members.filter(({ origins }) => origins?.[0]?.runId === runId).map(({ id }) => id));
  const open = (id: string): boolean => { const held = heldBy(now.members, runId, id); return !held || isAside(held.id); };
  const settled = new Map<string, { to: string; claimed: boolean }>(), conflicts = new Map<string, ReturnedOutlineReason>();

  const automatic = last.members.flatMap(({ id }) => {
    const item = answerOf(id), to = item?.state === 'local-match' && item.matched ? names.get(item.matched.subject.id) : undefined;
    return to !== undefined && open(id) && named.has(to) && compatible && basisOf(id)?.state === 'unchanged' ? [{ id, to }] : [];
  });
  for (const { id, to } of automatic) {
    if (taken.has(to) || automatic.some((other) => other.id !== id && other.to === to)) conflicts.set(id, reason('target-taken'));
    else if (beyond(lockNow({ id: to, origins: originsOf(id) }), id)) conflicts.set(id, reason('locked-place'));
    else settled.set(id, { to, claimed: false });
  }
  for (const { to } of settled.values()) taken.add(to);

  const grouped = ({ groups }: DraftContent, id: string): boolean => groups.some(({ memberIds }) => memberIds.includes(id));
  for (const { lastId, toId } of claims) {
    requireStore(members.has(lastId) && open(lastId) && !settled.has(lastId) && named.has(toId) && !taken.has(toId),
      'RETURN_OUTLINE_CLAIM_INVALID', '认领的条目不存在、已有对应，或已被认领。请重新打开对照再选。');
    // The passage has a concluded exchange of its own; calling its item another one would change it without reopening.
    requireStore(!beyond(lockNow({ id: toId }), lastId), 'RETURN_OUTLINE_LOCKED', REASONS['locked-place'].join(''));
    const held = heldBy(now.members, runId, lastId);
    requireStore(!(held && grouped(now, held.id) && grouped(now, toId)), 'RETURN_OUTLINE_GROUPED', '两边都在合并的讨论点里。请先在本轮提纲中拆分，再认领。');
    settled.set(lastId, { to: toId, claimed: true });
    taken.add(toId);
  }

  return {
    settled, locksOnLast,
    reasons: (id) => {
      const item = answerOf(id), basis = basisOf(id);
      return [...item ? item.reasons.map(({ code, detail, recovery }) => ({ code, detail, recovery })) : [reason('identity-unchecked')],
        ...!basis ? [reason('premises-unchecked')] : basis.state === 'unrecorded' ? [reason('premises-unrecorded')]
          : basis.changes.filter(({ cause }) => cause !== 'unrecorded').map(({ cause, detail, recovery }) => ({ code: cause, detail, recovery })),
        ...compatible ? [] : [reason('versions-differ')], ...conflicts.has(id) ? [conflicts.get(id)!] : []];
    },
    candidates: (id) => {
      const near = new Set(questionsAt(answerOf(id)).map((subject) => names.get(subject)));
      return items.filter((item) => !taken.has(item.id) && !beyond(lockNow({ id: item.id }), id))
        .map((item) => ({ id: item.id, location: item.location, excerpt: item.verifiedExcerpt, question: item.words.question ?? '', suggested: near.has(item.id) }))
        .sort((a, b) => Number(b.suggested) - Number(a.suggested));
    },
  };
}

/** Both readings ran the same recorded method over the same built-in content. Nothing recorded is not the same. */
export function sameMethod(db: DatabaseSync, before: ReviewLedgerProjection, after: ReviewLedgerProjection): boolean {
  const method = ({ checks, key }: ReviewLedgerProjection): string | null => {
    const run = checks.find(({ track }) => track === 'read-through')?.contributors.at(-1);
    const pin = pinnedEditorialContent(db, key.bookId, key.primaryReviewRunId, key.manuscriptRevisionId);
    return run?.contractVersion && pin ? canonicalJson([run.contractVersion, run.procedure, pin.digest]) : null;
  };
  const was = method(before);
  return was !== null && was === method(after);
}
