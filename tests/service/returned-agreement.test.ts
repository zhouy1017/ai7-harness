import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { ReturnedAgreements } from '../../src/service/returned/agreement.js';
import { ReviewLedgers } from '../../src/service/review/review-ledger.js';
import type { AgreementRef } from '../../src/shared/protocol/returned-agreement.js';
import { importReadThroughBook, SPARE_KEY_LINE } from '../support/read-through-book.js';
import { reviewedBook, reviewSeed } from '../support/returned-agreement.js';
import { ledgerDatabase } from '../support/review-ledger.js';
import { createServiceTestRoots, type ServiceTestRoots } from '../support/temp-data-root.js';

let roots: ServiceTestRoots;
let seed: Awaited<ReturnType<typeof reviewSeed>>;
let world: Awaited<ReturnType<typeof reviewedBook>>;
let agreements: ReturnedAgreements;
beforeAll(async () => {
  roots = await createServiceTestRoots('ai7-agreement-seed-');
  seed = await reviewSeed(roots);
});
afterAll(async () => { await roots?.dispose(); });
beforeEach(async () => {
  world = await reviewedBook(seed);
  agreements = new ReturnedAgreements(world.db, world.env(world.db));
});
afterEach(async () => { await world?.close(); });

const code = (value: string) => expect.objectContaining({ code: value });
const terms = { appliesTo: '第一章', exceptions: '题注除外' };
const propose = (ref: AgreementRef) => ({ ref, action: 'propose', expectedRevision: 0, clientCommandId: randomUUID(), ...terms } as const);
const communication = { kind: 'communication', channel: 'phone', date: '2026-12-12', reference: '作者来电纪要第三条', words: '这里按原稿保留。' } as const;
const retain = (ref: AgreementRef) => ({ ...propose(ref), expectedRevision: 1, action: 'retain', source: communication } as const);
const reopen = (ref: AgreementRef, expectedRevision: number) => agreements.recordAgreement({
  ref, expectedRevision, clientCommandId: randomUUID(), action: 'reopen', reason: '作者希望再谈一次。',
});

it('refuses a claimed reply from another reader, pins the corrected author claim and exposes any later mismatch without unlocking', async () => {
  const { send, scope: { bookId }, threads } = world;
  const { refs, receive, sent } = await send(), ref = refs[0]!;
  const reply = [{ at: 0, body: '同意。', author: '作者' }];
  const { replyId } = (await receive(reply)).replies[0]!;
  const agree = (revision: number) => ({ ...propose(ref), action: 'agree', expectedRevision: 1, source: { kind: 'reply', replyId, revision } } as const);
  expect(agreements.readAgreement(ref)).toMatchObject({ state: null, actions: ['propose'], history: [] });
  agreements.recordAgreement(propose(ref));
  expect(() => agreements.recordAgreement(agree(0))).toThrow(code('RETURN_REPLY_UNCLAIMED'));
  const other = threads.confirmReply({ bookId, replyId, revision: 0, source: { kind: 'other', label: '同事' } });
  expect(threads.claimedReply({ bookId, replyId }).reply).toMatchObject({ state: 'claimed', source: { kind: 'other' } });
  expect(() => agreements.recordAgreement(agree(other.revision))).toThrow(code('AGREEMENT_NOT_AUTHOR'));
  const author = threads.confirmReply({ bookId, replyId, revision: other.revision, source: { kind: 'author' } });
  expect(() => agreements.recordAgreement(agree(other.revision))).toThrow(code('AGREEMENT_REPLY_MISMATCH'));
  expect(agreements.listLockedAgreements(ref.scope)).toEqual([]);
  const command = agree(author.revision);
  const saved = agreements.recordAgreement(command);
  expect(saved).toMatchObject({ state: 'consensus', actions: ['reopen'], revision: 2, locked: true, thread: sent.threads![0],
    delivery: { version: sent.version, ledgerRevision: sent.ledgerRevision, deliveredAt: sent.deliveredAt } });
  expect(saved.history[1]).toMatchObject({ ...terms, actor: '本机编辑', sourceProblem: null,
    source: { ...command.source, body: reply[0]!.body, returnId: author.returnId } });
  expect((await receive(reply)).known).toBe(true);
  expect(agreements.recordAgreement(command)).toEqual(saved);
  expect(agreements.recordAgreement(agree(author.revision))).toEqual(saved);
  threads.confirmReply({ bookId, replyId, revision: author.revision, source: null });
  expect(() => agreements.recordAgreement(command)).toThrow(code('RETURN_REPLY_UNCLAIMED'));
  const corrected = threads.confirmReply({ bookId, replyId, revision: author.revision + 1, source: { kind: 'author' } });
  const current = agreements.readAgreement(ref);
  expect(current.history[1]!.sourceProblem).toContain('认领已变');
  expect(current).toMatchObject({ revision: 2, state: 'consensus', locked: true, actions: ['reopen'] });
  expect(() => agreements.recordAgreement(command)).toThrow(code('AGREEMENT_REPLY_MISMATCH'));
  expect(() => agreements.recordAgreement(agree(corrected.revision))).toThrow(code('AGREEMENT_CONFLICT'));
  expect(reopen(ref, 2)).toMatchObject({ state: 'proposed', locked: false, revision: 3 });
  expect(agreements.listLockedAgreements(ref.scope)).toEqual([]);
});

it('refuses self-certified outcomes and incomplete communication details before recording a traceable author objection', async () => {
  const { refs } = await world.send(), ref = refs[0]!;
  agreements.recordAgreement(propose(ref));
  const objection = { ...retain(ref), action: 'object' } as const;
  const forged = { ...objection, actor: '模型', state: 'consensus', confirmed: true };
  expect(() => agreements.recordAgreement(forged)).toThrow(code('AGREEMENT_COMMAND_INVALID'));
  for (const source of [{ ...communication, reference: ' ' }, { ...communication, date: '2026-02-30' }, { ...communication, words: '' }]) {
    expect(() => agreements.recordAgreement({ ...objection, source })).toThrow(code('AGREEMENT_SOURCE_INVALID'));
  }
  const result = agreements.recordAgreement(objection);
  expect(result).toMatchObject({ revision: 2, state: 'objected', locked: false, actions: ['agree', 'retain', 'escalate'] });
  expect(result.history[1]).toMatchObject({ source: communication, ...terms });
  const escalated = agreements.recordAgreement({ ...retain(ref), expectedRevision: 2, action: 'escalate',
    source: { ...communication, channel: 'email', reference: '作者来信第四封', words: '仍有分歧。' } });
  expect(escalated).toMatchObject({ state: 'escalated', revision: 3, actions: ['reopen'] });
  expect(reopen(ref, 3).history.map((entry) => entry.state)).toEqual(['proposed', 'objected', 'escalated', 'proposed']);
});

it('requires the exact Book, delivery, thread and claim and protects the same member on a renamed proposal', async () => {
  const { store, roots, scope, threads, send, db, env } = world;
  const { bookId } = scope;
  const other = await importReadThroughBook(store, roots.inputRoot, '合成乙');
  const unsent = await send('只导出', false);
  expect(() => agreements.recordAgreement(propose(unsent.refs[0]!))).toThrow(code('AGREEMENT_DELIVERY_MISSING'));
  const first = await send(), ref = first.refs[0]!;
  for (const scope of [{ ...ref.scope, bookId: other.bookId }, { ...ref.scope, revisionId: randomUUID() }, { ...ref.scope, runId: randomUUID() }]) {
    expect(() => agreements.recordAgreement(propose({ ...ref, scope }))).toThrow(code('AGREEMENT_DELIVERY_MISSING'));
  }
  const denied = new ReturnedAgreements(db, { ...env(db), allowed: (_, action) => action !== 'author' });
  expect(() => denied.recordAgreement(propose(ref))).toThrow(code('DELIVERY_NOT_ALLOWED'));
  expect(() => agreements.readAgreement({ ...ref, threadId: first.refs[1]!.threadId + '0' })).toThrow(code('AGREEMENT_THREAD_MISSING'));
  const next = await send('改名又重提'), renamed = next.refs[0]!;
  agreements.recordAgreement(propose(ref));
  for (const [file, at] of [[first, 1], [next, 0]] as const) {
    const { replyId } = (await file.receive([{ at, body: '可以。' }])).replies[0]!;
    const { revision } = threads.confirmReply({ bookId, replyId, revision: 0, source: { kind: 'author' } });
    expect(() => agreements.recordAgreement({ ...retain(ref), source: { kind: 'reply', replyId, revision } }))
      .toThrow(code('AGREEMENT_REPLY_MISMATCH'));
  }
  expect(() => agreements.recordAgreement({ ...retain(ref), source: { kind: 'reply', replyId: '0'.repeat(64), revision: 1 } }))
    .toThrow(code('RETURN_REPLY_MISSING'));
  const locked = agreements.recordAgreement(retain(ref));
  expect(locked.thread.words.join('')).toContain('原提议');
  expect(agreements.listLockedAgreements(scope)).toEqual([{ ...ref, ...terms, revision: 2, state: 'retained', members: locked.thread.members }]);
  expect(agreements.listLockedAgreements({ ...scope, bookId: other.bookId })).toEqual([]);
  expect(agreements.readAgreement(renamed)).toMatchObject({ actions: [], locked: true, lockedBy: ref });
  expect(() => agreements.recordAgreement(propose(renamed))).toThrow(code('AGREEMENT_LOCKED'));
  expect(agreements.readAgreement(next.refs[1]!)).toMatchObject({ actions: ['propose'], locked: false });
  expect(() => agreements.recordAgreement({ ...retain(ref), expectedRevision: 2 })).toThrow(code('AGREEMENT_ACTION_INVALID'));
  expect(reopen(ref, 2).locked).toBe(false);
  expect(agreements.recordAgreement(propose(renamed)).state).toBe('proposed');
});

it('refuses a racing editor and a changed command atomically without changing the ledger or draft', async () => {
  const { roots, env, db, scope, ledger, send, readDraft } = world;
  const { refs, sent } = await send(), ref = refs[0]!;
  const ledgers = new ReviewLedgers(db);
  const before = ledgers.history(scope.bookId, ledger.key.ledgerId);
  const draft = readDraft();
  const second = ledgerDatabase(roots);
  try {
    const concurrent = new ReturnedAgreements(second, env(second));
    const command = propose(ref);
    const saved = agreements.recordAgreement({ ...command, ref: { ...ref, scope: sent.key } });
    expect(saved.ref).toEqual(ref);
    expect(concurrent.recordAgreement(command)).toEqual(saved);
    const expectedRevision = concurrent.readAgreement(ref).revision;
    expect(() => concurrent.recordAgreement({ ...command, exceptions: '另一处' })).toThrow(code('AGREEMENT_CONFLICT'));
    const locked = agreements.recordAgreement(retain(ref));
    expect(() => concurrent.recordAgreement({ ...retain(ref), expectedRevision, action: 'agree' })).toThrow(code('AGREEMENT_STALE'));
    expect(concurrent.readAgreement(ref)).toEqual(locked);
    expect(() => reopen(ref, expectedRevision)).toThrow(code('AGREEMENT_STALE'));
    expect(reopen(ref, locked.revision).history).toHaveLength(3);
    expect(ledgers.history(scope.bookId, ledger.key.ledgerId)).toEqual(before);
    expect(readDraft()).toEqual(draft);
  } finally { second.close(); }
});

it('shows both passages only to dependents, remembers an acknowledgement across reimport and restart and never clears the lock', async () => {
  const { roots, env, edit, send, scope, ledger, db } = world;
  const { refs, receive } = await send(), ref = refs[0]!, other = refs[1]!;
  const replies = [{ at: 0, body: '再看一下。' }];
  await receive(replies);
  for (const proposal of refs) {
    agreements.recordAgreement(propose(proposal));
    agreements.recordAgreement(retain(proposal));
  }
  const original = agreements.readAgreement(ref).premises[0]!;
  const remote = original.evidence.find((entry) => entry.role === 'counterexample')!;
  new ReviewLedgers(db).decide({ bookId: scope.bookId, ledgerId: ledger.key.ledgerId, expectedRevision: ledger.revision,
    clientCommandId: randomUUID(), subject: original.subject, choice: 'reject', note: '新底账决定' });
  edit(remote.blockId, '再没找到第二把钥匙。');
  const changed = agreements.readAgreement(ref), changeId = changed.reminders[0]!;
  expect(changeId).toBeTruthy();
  expect(changed.premises[0]).toMatchObject({ changeId, state: 'review', decision: null, primary: [{ text: '钥匙只有一把' }],
    changes: [{ cause: 'passage-removed', anchor: remote, after: { blockId: remote.blockId } }] });
  expect(agreements.readAgreement(other)).toMatchObject({ reminders: [], locked: true,
    premises: [{ state: 'unrecorded', changes: [{ detail: '未记录依据' }] }] });
  const ack = { ref, expectedRevision: changed.revision, changeId };
  expect(() => agreements.acknowledgeAgreement({ ...ack, expectedRevision: 1 })).toThrow(code('AGREEMENT_STALE'));
  expect(() => agreements.acknowledgeAgreement({ ...ack, ref: other })).toThrow(code('AGREEMENT_CHANGE_MISSING'));
  expect(agreements.readAgreement(ref)).toEqual(changed);
  const seen = agreements.acknowledgeAgreement(ack);
  expect(seen).toEqual({ ...changed, reminders: [] });
  expect(agreements.acknowledgeAgreement(ack)).toEqual(seen);
  expect((await receive(replies)).known).toBe(true);
  db.close();
  const connection = ledgerDatabase(roots);
  try {
    const restored = new ReturnedAgreements(connection, env(connection));
    expect(restored.readAgreement(ref)).toEqual(seen);
    expect(restored.listLockedAgreements(scope)).toHaveLength(2);
    edit(remote.blockId, '柜子已经空了。');
    const another = restored.readAgreement(ref);
    expect(another.reminders).toHaveLength(1);
    expect(another.reminders[0]).not.toBe(changeId);
    expect(() => restored.acknowledgeAgreement(ack)).toThrow(code('AGREEMENT_CHANGE_MISSING'));
    edit(remote.blockId, SPARE_KEY_LINE);
    expect(restored.readAgreement(ref)).toMatchObject({ state: 'retained', locked: true, reminders: [], premises: [{ state: 'unchanged' }] });
  } finally { connection.close(); }
});
