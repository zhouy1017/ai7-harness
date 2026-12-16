import type { DatabaseSync } from 'node:sqlite';
import type { DeliveryScope } from '../../shared/protocol/delivery-drafts.js';
import type { ReturnedIdentityItem } from '../../shared/protocol/returned-identity.js';
import type { ReturnedOutlineLock } from '../../shared/protocol/returned-outline.js';
import type { SentMember, SentOutline } from '../../shared/protocol/returned-threads.js';
import type { ReviewLedgerProjection } from '../../shared/protocol/review-ledger.js';
import type { DraftMember } from '../delivery-draft-edit.js';
import { loadDraft } from '../delivery-draft-store.js';
import type { ReviewLedgers } from '../review/review-ledger.js';
import { requireStore, StoreError } from '../store-records.js';
import type { ReturnedIdentity } from './identity.js';
import { sentOutlines } from './threads-store.js';

/** The records the locks are read from. `agreements` is `ReturnedAgreements` of Issue #1908. */
export interface OutlineLocksPorts {
  ledgers: Pick<ReviewLedgers, 'find' | 'read'>;
  identity: Pick<ReturnedIdentity, 'compare'>;
  agreements: { listLockedAgreements(scope: DeliveryScope): readonly ReturnedOutlineLock[] };
}

export type LockedPoint = Pick<DraftMember, 'id' | 'origins'>;
export type LockOf = (point: LockedPoint) => ReturnedOutlineLock[];
export const judgmentId = (key: string): string => `judgment:${key}`;

export function ledgerOf(ledgers: OutlineLocksPorts['ledgers'], { bookId, revisionId, runId }: DeliveryScope): ReviewLedgerProjection {
  const saved = ledgers.find(bookId, revisionId, runId);
  requireStore(saved, 'DELIVERY_LEDGER_MISSING', '请先打开这次全面审阅的底账。');
  return ledgers.read(bookId, saved.ledgerId);
}

interface Place { blockId: string | null; fromGrapheme: number | null; toGrapheme: number | null }
/** A place without an exact range stands for its whole paragraph. */
const across = (a: Place, b: Place): boolean => a.blockId !== null && a.blockId === b.blockId &&
  (a.fromGrapheme === null || b.fromGrapheme === null || (a.fromGrapheme < b.toGrapheme! && b.fromGrapheme < a.toGrapheme!));
const standingAt = (ledger: ReviewLedgerProjection, places: readonly Place[]): string[] => ledger.judgments
  .filter(({ primaryAnchors }) => primaryAnchors.some((anchor) => places.some((place) => across(anchor, place))))
  .map(({ judgmentKey }) => judgmentId(judgmentKey));

/**
 * What 双方共识 and 尊重作者保留 protect in one review's author outline (ADR 0113 §5). The sent members and their passages decide, so a
 * new name, other wording or a new merge does not get around a lock; only reopening the exchange lifts it. It writes nothing.
 */
export class OutlineLocks {
  constructor(private readonly db: DatabaseSync, private readonly ports: OutlineLocksPorts) {}

  /** For `DeliveryEnvironment.protectedMembers`. It throws when a lock cannot be checked, and nothing is then changed. */
  protectedMembers(scope: DeliveryScope, members: readonly LockedPoint[]): ReadonlySet<string> {
    const { lockOf } = this.read(scope);
    return new Set(members.filter((member) => lockOf(member).length > 0).map(({ id }) => id));
  }

  /** Every lock on this Book's deliveries, and which of them protect a point of the draft of `scope`. */
  read({ bookId, revisionId, runId }: DeliveryScope): { locks: readonly ReturnedOutlineLock[]; lockOf: LockOf } {
    const sent = sentOutlines(this.db, bookId).filter(({ deliveredAt }) => deliveredAt !== null);
    const scopes = new Map(sent.map(({ key }) => [JSON.stringify([key.revisionId, key.runId]), key]));
    const locks = [...scopes.values()].flatMap((key) => this.ports.agreements.listLockedAgreements({ bookId, revisionId: key.revisionId, runId: key.runId }));
    const checks = [...new Set(locks.map(({ exportId }) => exportId))].map((exportId) => {
      const outline = sent.find((entry) => entry.exportId === exportId), held = locks.filter((lock) => lock.exportId === exportId);
      requireStore(outline && held.every(({ scope }) => scope.bookId === bookId && scope.runId === outline.key.runId && scope.revisionId === outline.key.revisionId),
        'RETURN_OUTLINE_UNVERIFIED', '协商记录与送达记录不符。请核对本书的协商记录后再试。');
      return this.#protect(outline, held, { bookId, revisionId, runId });
    });
    return { locks, lockOf: (point) => checks.flatMap((check) => check(point)) };
  }

  #protect(outline: SentOutline, held: readonly ReturnedOutlineLock[], scope: DeliveryScope): LockOf {
    const { key } = outline, before = ledgerOf(this.ports.ledgers, key);
    const known = new Set(loadDraft(this.db, key, outline.version)?.content.members.map(({ id }) => id));
    const found = key.runId === scope.runId ? null : this.#found(outline, held, before, scope);
    const checks = held.map((lock) => ({ lock,
      ids: new Set(lock.members.flatMap(({ id, memberIds }) => [id, ...memberIds.map((member) => `member:${member}`)])),
      // Raised later at the same passage of the same review. What stood beside it when it was sent is known to be another question.
      renamed: new Set(standingAt(before, lock.members.map(({ anchor }) => anchor)).filter((id) => !known.has(id))),
      now: found?.(lock) ?? new Set<string>() }));
    return ({ id, origins = [] }) => {
      const own = [{ runId: scope.runId, id }, ...origins].find((origin) => origin.runId === key.runId);
      return checks.filter(({ ids, renamed, now }) => own && (ids.has(own.id) || renamed.has(own.id)) ? true : !(own && known.has(own.id)) && now.has(id))
        .map(({ lock }) => lock);
    };
  }

  /** This review's items on a locked passage. While the passage is not settled, every place it may stand at counts. */
  #found({ exportId, key }: SentOutline, held: readonly ReturnedOutlineLock[], before: ReviewLedgerProjection, scope: DeliveryScope): ((lock: ReturnedOutlineLock) => Set<string>) | null {
    const after = ledgerOf(this.ports.ledgers, scope);
    if (key.revisionId === scope.revisionId) return (lock) => new Set(standingAt(after, lock.members.map(({ anchor }) => anchor)));
    const old = new Map(before.judgments.map((judgment) => [judgmentId(judgment.judgmentKey), judgment.judgmentId]));
    const subjects = [...new Set(held.flatMap(({ members }) => members.flatMap(({ id }) => old.get(id) ?? [])))].map((id) => ({ kind: 'judgment' as const, id }));
    const result = this.ports.identity.compare({ bookId: scope.bookId, exportId, revisionId: scope.revisionId, reimportRecordId: null, reviewRunId: scope.runId, subjects });
    if (result.status === 'refused') {
      // An exchange about a later manuscript says nothing of an earlier one.
      if (result.code === 'return-before-delivery') return null;
      throw new StoreError('RETURN_OUTLINE_UNVERIFIED', `共识或约定保留的位置无法核对。${result.reason}${result.recovery}`);
    }
    const items = new Map(result.items.map((item) => [item.old.subject.id, item]));
    const names = new Map(after.judgments.map((judgment) => [judgment.judgmentId, judgmentId(judgment.judgmentKey)]));
    return (lock) => new Set(lock.members.flatMap((member) => {
      const item = items.get(old.get(member.id) ?? '');
      return [...standingAt(after, placesOf(item, member)), ...questionsAt(item).flatMap((id) => names.get(id) ?? [])];
    }));
  }
}

/** The new items the comparison found at or across the old one's words. */
export const questionsAt = (item: ReturnedIdentityItem | undefined): string[] =>
  [...item?.matched ? [item.matched] : [], ...item?.rivals ?? []].map(({ subject }) => subject.id);

function placesOf(item: ReturnedIdentityItem | undefined, { anchor: { blockId } }: SentMember): Place[] {
  const paragraph: Place = { blockId, fromGrapheme: null, toGrapheme: null };
  return item?.places.length ? item.places.flatMap((place): Place[] => place.found ? [place.found] : [...place.candidates, paragraph]) : [paragraph];
}
