import { afterEach, beforeEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { ReturnedContinuation } from '../../src/service/returned/continuation.js';
import { continuationSession } from '../support/returned-continuation.js';
import { CHAPTERS } from '../support/read-through-book.js';
import { EMPTY_BOOK_BRIEF } from '../../src/shared/protocol/book-brief.js';

let session: Awaited<ReturnType<typeof continuationSession>>;
beforeEach(async () => { session = await continuationSession(); });
afterEach(async () => { await session.close(); });

it('sends only the fifth scan unit, runs the cross-chapter reading, and carries only a fully verified decision', async () => {
  const { input, scope, account, key, read } = await session.returned();
  const api = new ReturnedContinuation(session.db, session.ports);
  const { bookId } = input;
  const old = await read(scope.runId);
  const inspection = api.inspectContinuation(input);
  expect(inspection.coverage).toBeNull();
  expect(inspection.decisions.find(d => d.identity.old.subject.id === key.subject.id)).toMatchObject({
    state: 'review', identity: { words: 'same', context: 'same' }, premises: { state: 'review' } });
  expect(inspection.affected.after).toContain(key.item.primaryAnchors[0]!.position);
  const { plan, checks } = api.previewContinuation(input);
  const factual = checks.find(c => c.checkId === 'factual-review')!;
  expect(factual.recomputed).toEqual([5]);
  expect(factual.reused.map(u => u.unitOrdinal)).toEqual([1, 2, 3, 4]);
  const request = { ...input, clientCommandId: randomUUID(), previewed: plan.startReceipt };
  const run = api.launchContinuation(request).projection.run!;
  expect(api.launchContinuation(request).repeated).toBe(true);
  expect(session.calls).toHaveLength(0);
  await session.driver.drive(run.reviewRunId);
  for (const check of checks.filter(c => c.checkId !== 'local-text-check')) {
    expect(session.calls.filter(x => x.check === check.checkId).map(x => x.unit).sort()).toEqual(check.recomputed);
  }
  const ledger = await read(run.reviewRunId), now = api.inspectContinuation(input);
  expect(ledger.key.manuscriptRevisionId).toBe(input.revisionId);
  expect(ledger.checks.find(c => c.checkId === 'factual-review')!.intervals[0]!.source).toMatchObject({
    reused: true, unitOrdinal: 1, reusedFrom: { revisionId: factual.reused[0]!.revisionId, unitOrdinal: 1 } });
  expect(now.coverage).toEqual({ complete: true, deliverable: true, gaps: [] });
  const decision = now.decisions.find(d => d.identity.old.subject.id === account.subject.id)!;
  expect(decision.state, decision.reason).toBe('eligible');
  const carry = { ...input, reviewRunId: run.reviewRunId, subject: account.subject, clientCommandId: randomUUID(),
    expectedOldRevision: old.revision, expectedRevision: ledger.revision };
  expect(() => api.carryContinuation({ ...carry, subject: key.subject })).toThrow();
  expect(api.carryContinuation(carry).outcome).toBe('recorded');
  expect(api.carryContinuation(carry).outcome).toBe('repeated');
  const next = await read(run.reviewRunId);
  expect(next.judgments.find(j => j.judgmentId === decision.identity.matched!.subject.id)?.decision).toMatchObject({
    choice: 'accept', note: '合成决定', carriedFrom: { ledgerId: old.key.ledgerId, subject: account.subject } });
  await session.store.wholeReview('decideReviewLedger', { bookId, ledgerId: next.key.ledgerId, expectedRevision: next.revision,
    clientCommandId: randomUUID(), subject: decision.identity.matched!.subject, choice: 'withdraw', note: null }, false);
  expect(() => api.carryContinuation(carry)).toThrow();
  expect((await read(scope.runId)).revision).toBe(old.revision);
}, 60000);

it('rejects the wrong import, a revoked confirmation, scope edits and a stale preview without leaving a run', async () => {
  const { input, scope, read } = await session.returned();
  const api = new ReturnedContinuation(session.db, session.ports);
  const { plan } = api.previewContinuation(input);
  const request = { ...input, clientCommandId: randomUUID(), previewed: plan.startReceipt };
  expect(() => api.previewContinuation({ ...input, reimportRecordId: randomUUID() })).toThrow();
  expect(() => api.inspectContinuation({ ...input, bookId: randomUUID() })).toThrow();
  session.controls.confirmed = false;
  expect(() => api.launchContinuation(request)).toThrow();
  session.controls.confirmed = true;
  session.controls.allowed = false;
  expect(() => api.launchContinuation(request)).toThrow();
  session.controls.allowed = true;
  const wider = { ...request, materialIds: [randomUUID()] };
  expect(() => api.launchContinuation(wider)).toThrow();
  expect(() => api.launchContinuation({ ...request, previewed: '' })).toThrow();
  const ledger = await read(scope.runId);
  await session.store.wholeReview('decideReviewLedger', { bookId: input.bookId, ledgerId: ledger.key.ledgerId, expectedRevision: ledger.revision,
    clientCommandId: randomUUID(), subject: { kind: 'judgment', id: ledger.judgments[0]!.judgmentId }, choice: 'reject', note: null }, false);
  expect(() => api.launchContinuation(request)).toThrow(/计划/);
  expect(api.inspectContinuation(input).coverage).toBeNull();
  const another = api.previewContinuation(input);
  session.store.updateBookBrief({ bookId: input.bookId, expectedVersion: 0, fields: { ...EMPTY_BOOK_BRIEF, genre: '地方史' } });
  expect(() => api.launchContinuation({ ...request, previewed: another.plan.startReceipt })).toThrow(/计划/);
  expect(api.previewContinuation(input).checks.every(c => c.reused.length === 0)).toBe(true);
  expect(session.calls).toHaveLength(0);
  expect(session.store.inspectReviewWorkspace(input.bookId, null).run!.reviewRunId).toBe(scope.runId);
}, 60000);

it('refuses a manuscript missing a chapter even with a no-heading confirmation', async () => {
  const { input } = await session.returned(CHAPTERS.filter((_, index) => index !== 2));
  const api = new ReturnedContinuation(session.db, session.ports);
  expect(() => api.previewContinuation({ ...input, confirmedWithoutChapters: 'unrelated' })).toThrow(/缺少/);
  expect(session.calls).toHaveLength(0);
}, 60000);

it('holds delivery on a failed required check and recovers on an explicitly approved new plan', async () => {
  const { input, scope, read } = await session.returned();
  const api = new ReturnedContinuation(session.db, session.ports);
  async function review() {
    const { plan } = api.previewContinuation(input);
    const run = api.launchContinuation({ ...input, previewed: plan.startReceipt, clientCommandId: randomUUID() }).projection.run!;
    await session.driver.drive(run.reviewRunId);
    return read(run.reviewRunId);
  }
  session.controls.fail = 'typos-and-usage';
  const failed = await review();
  expect(failed.delivery.deliverable).toBe(false);
  expect(failed.gaps.some(g => g.checkId === session.controls.fail)).toBe(true);
  const key = { bookId: input.bookId, revisionId: input.revisionId, runId: failed.key.primaryReviewRunId, view: 'outline' as const, audience: 'author' as const };
  await expect(session.store.wholeReview('readDeliveryDraft', key, true)).rejects.toMatchObject({ code: 'DELIVERY_GAPS' });
  session.controls.fail = '';
  const recovered = await review();
  expect(recovered.delivery.deliverable).toBe(true);
  expect((await read(failed.key.primaryReviewRunId)).delivery.deliverable).toBe(false);
  expect(api.inspectContinuation(input).returned.ledger?.ledgerId).toBe(recovered.key.ledgerId);
  expect((await read(scope.runId)).key.manuscriptRevisionId).toBe(scope.revisionId);
}, 60000);
