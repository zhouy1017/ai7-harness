import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReturnedReviewCall } from '../../src/service/returned/review.js';
import { ReturnedLinks } from '../../src/service/returned/review-links.js';
import { EditorialStore } from '../../src/service/store.js';
import type { DeliveryChange, DeliveryDraft, DeliveryKey } from '../../src/shared/protocol/delivery-drafts.js';
import type { ConfirmReturnInput, ReturnedLinkKey, ReturnedReviewOperationMap } from '../../src/shared/protocol/returned-review.js';
import { asEarlierRevision } from '../support/earlier-revision.js';
import { CHAPTERS } from '../support/read-through-book.js';
import { reviewedBook, reviewSeed } from '../support/returned-agreement.js';
import { judged, ReturnedRounds, type Round } from '../support/returned-identity.js';
import { askReturned, damage, exporting, mergeInto, otherRecords, rechecking, reimportInto } from '../support/returned-review.js';
import { answered } from '../support/returned-threads.js';
import { LOCAL_CHECK, type LedgerBook } from '../support/review-ledger.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

const TABLES = ['returned_thread_files', 'returned_thread_reads', 'returned_thread_claims', 'returned_agreement_revisions', 'returned_agreement_acknowledgements', 'returned_review_confirmations', 'returned_review_withdrawals'];
const rowsOf = (db: DatabaseSync) => TABLES.map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
const code = (value: string) => expect.objectContaining({ code: value });
const command = () => ({ clientCommandId: randomUUID() });

/** A new, empty library that takes one Book of a closed one. */
async function merged<T>(source: ServiceTestRoots, bookId: string, expected: unknown, read: (store: EditorialStore) => Promise<T>): Promise<T> {
  const house = await createSeededServiceTestRoots('ai7-returned-house-');
  try {
    (await EditorialStore.open(house.dataRoot, house.codeRoot)).close();
    expect(mergeInto(house.dataRoot, source.dataRoot, bookId, (db) => [rowsOf(db), db.prepare('PRAGMA foreign_key_check').all()])).toEqual([expected, []]);
    const store = await EditorialStore.open(house.dataRoot, house.codeRoot);
    try { return await read(store); } finally { store.close(); }
  } finally { await house.dispose(); }
}

// 确认送达与返稿 (Issue #1912) over a real store: invented words, the product's own import, review, author DOCX, delivery and reimport.
describe('which return answers which delivery', () => {
  const FIRST = ['清晨没有人。', '他停在窗前…', '雨下了一夜。', '灯还亮着。', '海面很静。'], BACK = [...FIRST, '全文完。'];
  let roots: ServiceTestRoots, rounds: ReturnedRounds, book: LedgerBook, first: Round;
  beforeEach(async () => {
    roots = await createSeededServiceTestRoots('ai7-returned-review-');
    rounds = await ReturnedRounds.open(roots);
    book = await rounds.importBook('合成稿', FIRST);
    first = await opening();
  });
  afterEach(async () => { await rounds?.close(); await roots.dispose(); });

  const opening = (of = book): Promise<Round> => rounds.review(of, (place) => [judged('opening', '开头进入太慢', [place(1, '清晨')])]);
  const ask = <Name extends ReturnedReviewCall>(operation: Name, input: ReturnedReviewOperationMap[Name]['input']) => askReturned(rounds.store, operation, input);
  const keyOf = (exportId: string, { reimportRecordId, revisionId }: { reimportRecordId: string; revisionId: string }, { bookId } = book): ReturnedLinkKey => ({ bookId, exportId, reimportRecordId, revisionId });
  const confirm = (key: ReturnedLinkKey, change: Partial<ConfirmReturnInput> = {}) => ask('confirmReturnedLink', { ...key, ...command(), doubts: [], ...change });
  /** The port #1909 and #1911 read, over a connection of its own. */
  const port = (key: ReturnedLinkKey) => new ReturnedLinks(rounds.db, { allowed: () => true }).confirmedReturn(key);
  const view = () => ask('inspectReturnedReview', { bookId: book.bookId });
  /** Only `Date` is held, at the moment `at` names. The timers an import waits on stay real, and the clock is given back whatever happens. */
  async function held<T>(work: (at: (ms: number) => void) => Promise<T>): Promise<T> {
    const from = Date.now();
    vi.useFakeTimers({ toFake: ['Date'], now: from });
    try { return await work((ms) => { vi.setSystemTime(from + ms); }); } finally { vi.useRealTimers(); }
  }

  it('lists what there is, confirms only what the editor names, says it once and never passes to the other delivery', async () => {
    // Two files of one review went to the author. The records fit either, so nothing but the editor can tell them apart.
    // Each is recorded a millisecond after the last: newest first is then the order they were sent in, whatever their ids.
    const { sent, other, back } = await held(async (at) => {
      const sent = await rounds.deliver(book, first, 'opening');
      at(1);
      const other = await rounds.deliver(book, first, 'opening');
      at(2);
      return { sent, other, back: await rounds.reimport(book, BACK) };
    });
    const key = keyOf(sent, back), wrong = { ...key, exportId: other };
    const before = await view(), [otherAt, sentAt] = before.deliveries.map(({ deliveredAt }) => Date.parse(deliveredAt));
    expect([otherAt! - sentAt!, Date.parse(before.returns[0]!.importedAt) - otherAt!]).toEqual([1, 1]);
    expect([before.deliveries.map(({ exportId }) => exportId), before.returns.map(({ reimportRecordId, lineageConfirmed }) => [reimportRecordId, lineageConfirmed]), before.confirmations])
      .toEqual([[other, sent], [[key.reimportRecordId, true]], []]);
    expect([await ask('previewReturnedLink', key), await ask('previewReturnedLink', wrong)]).toMatchObject([{ problems: [], doubts: [], standing: null }, { problems: [], doubts: [], standing: null }]);
    expect([port(key), port(wrong)]).toEqual([null, null]);

    const said = command(), confirmed = await confirm(key, said), [link] = confirmed.confirmations;
    expect(link).toMatchObject({ ...key, state: 'standing', problem: null, withdrawn: null, latestRevisionId: key.revisionId, reviews: [] });
    expect(port(key)).toEqual({ ...key, confirmationId: link!.confirmationId, confirmedAt: link!.confirmedAt });
    // A lost reply, a second window and another connection all come to the one record.
    expect(await confirm(key, said)).toEqual(confirmed);
    expect(await confirm(key)).toEqual(confirmed);
    new ReturnedLinks(rounds.db, { allowed: () => true }).confirm({ ...key, ...command(), doubts: [] });
    expect(await view()).toEqual(confirmed);
    await expect(confirm(wrong, said)).rejects.toEqual(code('RETURN_LINK_CONFLICT'));
    await expect(confirm(wrong)).rejects.toEqual(code('RETURN_LINK_STANDING'));
    expect((await ask('previewReturnedLink', wrong)).standing).toMatchObject({ exportId: sent });
    expect([port(wrong), port({ ...key, reimportRecordId: randomUUID() }), port({ ...key, bookId: randomUUID() })]).toEqual([null, null, null]);
  });

  it('lists deliveries of one moment by their ids and later ones first, whichever of the two was sent first', async () => {
    const pair = async () => [await rounds.deliver(book, first, 'opening', false), await rounds.deliver(book, first, 'opening', false)].sort() as [string, string];
    const send = (exportId: string) => rounds.store.wholeReview('recordAuthorDelivery', { key: { bookId: book.bookId, revisionId: first.revisionId, runId: first.reviewRunId, view: 'outline', audience: 'author' }, exportId }, true);
    const tied = await pair(), tiedBack = await pair(), apart = await pair(), apartBack = await pair();
    await held(async (at) => {
      for (const exportId of tied) await send(exportId);
      at(1);
      for (const exportId of [...tiedBack].reverse()) await send(exportId);
      for (const [index, exportId] of [...apart, ...[...apartBack].reverse()].entries()) { at(2 + index); await send(exportId); }
    });
    const { deliveries } = await view(), from = Date.parse(deliveries.at(-1)!.deliveredAt);
    expect(deliveries.map(({ exportId, deliveredAt }) => [exportId, Date.parse(deliveredAt) - from])).toEqual([
      [apartBack[0], 5], [apartBack[1], 4], [apart[1], 3], [apart[0], 2], [tiedBack[0], 1], [tiedBack[1], 1], [tied[0], 0], [tied[1], 0]]);
  });

  it('refuses a delivery recorded at the moment of the return, writes nothing, and takes it for a later return', async () => {
    const { sent, other, back, later } = await held(async (at) => {
      const sent = await rounds.deliver(book, first, 'opening');
      at(1);
      const other = await rounds.deliver(book, first, 'opening'), back = await rounds.reimport(book, BACK);
      at(2);
      return { sent, other, back, later: await rounds.reimport(book, [...BACK, '又及。']) };
    });
    const key = keyOf(sent, back), tied = { ...key, exportId: other }, next = keyOf(other, later), before = await view();
    expect(before.returns.find(({ reimportRecordId }) => reimportRecordId === key.reimportRecordId)!.importedAt).toBe(before.deliveries.find(({ exportId }) => exportId === other)!.deliveredAt);
    const records = () => [rowsOf(rounds.db), otherRecords(rounds.db)], untouched = records();
    expect(await ask('previewReturnedLink', tied)).toMatchObject({ problems: [{ code: 'return-before-delivery' }], standing: null });
    await expect(confirm(tied)).rejects.toEqual(code('RETURN_LINK_REFUSED'));
    expect([port(tied), records(), await view()]).toEqual([null, untouched, before]);
    // The refusal holds nothing back: the earlier delivery is answered by this return, and the refused one by the next.
    expect((await confirm(key)).confirmations).toMatchObject([{ ...key, state: 'standing' }]);
    expect((await confirm(next)).confirmations).toMatchObject([{ ...next, state: 'standing' }, { ...key, state: 'standing' }]);
    expect([port(key), port(tied), port(next)]).toMatchObject([key, null, next]);
  });

  it('takes a wrong relation back with its reason, keeps both in the history and touches no other record', async () => {
    const sent = await rounds.deliver(book, first, 'opening'), other = await rounds.deliver(book, first, 'opening');
    rounds.decide(book, first, rounds.judgment(book, first, 'opening'), 'accept');
    const key = keyOf(sent, await rounds.reimport(book, BACK)), right = { ...key, exportId: other }, untouched = otherRecords(rounds.db);
    const said = command(), [wrong] = (await confirm(key, said)).confirmations, back = { bookId: book.bookId, confirmationId: wrong!.confirmationId, ...command(), reason: '选错了送达' };
    await expect(ask('withdrawReturnedLink', { ...back, bookId: randomUUID() })).rejects.toEqual(code('RETURN_LINK_NOT_FOUND'));
    const withdrawn = await ask('withdrawReturnedLink', back);
    expect(withdrawn.confirmations).toMatchObject([{ exportId: sent, state: 'withdrawn', withdrawn: { reason: '选错了送达' }, reviews: [] }]);
    // Repeating either command brings nothing back and changes no reason.
    expect(await ask('withdrawReturnedLink', back)).toEqual(withdrawn);
    expect(await ask('withdrawReturnedLink', { ...back, ...command(), reason: '又想了想' })).toEqual(withdrawn);
    expect(await confirm(key, said)).toEqual(withdrawn);
    expect(port(key)).toBeNull();
    const { confirmations } = await confirm(right);
    expect(confirmations.map(({ exportId, state }) => [exportId, state])).toEqual([[other, 'standing'], [sent, 'withdrawn']]);
    expect(confirmations[0]!.confirmationId).not.toBe(wrong!.confirmationId);
    await expect(ask('withdrawReturnedLink', { ...back, confirmationId: confirmations[0]!.confirmationId })).rejects.toEqual(code('RETURN_LINK_CONFLICT'));
    expect([port(key), port(right)?.exportId]).toEqual([null, other]);
    expect(otherRecords(rounds.db)).toEqual(untouched);
    expect(() => rounds.db.exec("UPDATE returned_review_withdrawals SET reason = '改写'")).toThrow('RETURNED_LINK_IMMUTABLE');
    expect(() => rounds.db.exec('DELETE FROM returned_review_confirmations')).toThrow('RETURNED_LINK_IMMUTABLE');
  });

  it('refuses another Book, an unsent file, the wrong order, another source and a manuscript that is not this return’s', async () => {
    const unsent = await rounds.deliver(book, first, 'opening', false), sent = await rounds.deliver(book, first, 'opening');
    const back = await rounds.reimport(book, BACK), key = keyOf(sent, back), second = await opening(), late = await rounds.deliver(book, second, 'opening');
    const other = await rounds.importBook('另一本', [...FIRST, '另一本。']), foreign = await rounds.reimport(other, [...FIRST, '另一本的结尾。']);
    // The next file names the second manuscript as its source.
    const elsewhere = await rounds.reimport(book, [...BACK, '又及。'], back);
    const refusals: Array<[string, ReturnedLinkKey]> = [
      ['not-delivered', { ...key, exportId: unsent }], ['delivery-not-found', { ...key, exportId: randomUUID() }], ['delivery-not-found', { ...key, bookId: other.bookId }],
      ['return-not-found', { ...key, reimportRecordId: foreign.reimportRecordId }], ['return-other-manuscript', { ...key, revisionId: foreign.revisionId }],
      ['return-before-delivery', { ...key, exportId: late }], ['target-not-from-return', { ...key, revisionId: first.revisionId }], ['returned-text-missing', { ...key, revisionId: randomUUID() }],
      ['lineage-elsewhere', keyOf(sent, elsewhere)], ['another-return', { ...key, revisionId: elsewhere.revisionId }],
    ];
    for (const [expected, asked] of refusals) {
      const { problems } = await ask('previewReturnedLink', asked);
      expect([expected, problems[0]?.code, problems[0]!.recovery.length > 0]).toEqual([expected, expected, true]);
      await expect(confirm(asked), expected).rejects.toEqual(code('RETURN_LINK_REFUSED'));
      expect(port(asked), expected).toBeNull();
    }
    expect(rounds.db.prepare('SELECT count(*) n FROM returned_review_confirmations').get()!.n).toBe(0);
    expect((await confirm(key)).confirmations[0]).toMatchObject({ state: 'standing', latestRevisionId: second.revisionId });
    expect(port({ ...key, revisionId: elsewhere.revisionId })).toBeNull();
    await expect(ask('inspectReturnedReview', { bookId: randomUUID() })).rejects.toEqual(code('BOOK_NOT_FOUND'));
  });

  it('asks for the doubts the records leave and keeps which ones the editor answered', async () => {
    const sent = await rounds.deliver(book, first, 'opening'), key = keyOf(sent, await rounds.reimport(book, BACK, 'unconfirmed'));
    expect(await ask('previewReturnedLink', key)).toMatchObject({ problems: [], doubts: [{ code: 'lineage-unconfirmed' }] });
    await expect(confirm(key)).rejects.toEqual(code('RETURN_LINK_DOUBTS'));
    await expect(confirm(key, { doubts: ['lineage-unconfirmed', 'later-delivery'] })).rejects.toEqual(code('RETURN_LINK_DOUBTS'));
    expect((await confirm(key, { doubts: ['lineage-unconfirmed'] })).confirmations[0]).toMatchObject({ state: 'standing', doubts: ['lineage-unconfirmed'] });
    expect(port(key)).toMatchObject(key);
  });

  it('follows this return through the editor’s own revisions and its new review, and stops at the next return', async () => {
    const sent = await rounds.deliver(book, first, 'opening'), key = keyOf(sent, await rounds.reimport(book, BACK));
    await confirm(key);
    rounds.edit(book, 5, '很远。');
    const second = await opening(), standing = (await view()).confirmations[0]!;
    expect(second.revisionId).not.toBe(key.revisionId);
    expect(standing).toMatchObject({ revisionId: key.revisionId, latestRevisionId: second.revisionId, reviews: [{ reviewRunId: second.reviewRunId, ledgerId: second.ledgerId, revisionId: second.revisionId }] });
    expect(port({ ...key, revisionId: second.revisionId })).toMatchObject({ revisionId: second.revisionId, confirmationId: standing.confirmationId });
    const again = await rounds.reimport(book, [...BACK, '再及。']);
    await opening();
    expect((await view()).confirmations[0]).toMatchObject({ state: 'standing', latestRevisionId: second.revisionId, reviews: [{ reviewRunId: second.reviewRunId }] });
    expect([port({ ...key, revisionId: again.revisionId }), port({ ...key, revisionId: second.revisionId })?.revisionId]).toEqual([null, second.revisionId]);
  });

  it('stops standing when a saved record no longer reads as it did, and stands again once it does', async () => {
    const sent = await rounds.deliver(book, first, 'opening'), key = keyOf(sent, await rounds.reimport(book, BACK));
    const confirmationId = (await confirm(key)).confirmations[0]!.confirmationId;
    const doubtful = async (problem: string, refusal: string) => {
      expect((await view()).confirmations[0]).toMatchObject({ confirmationId, state: 'doubtful', problem: { code: problem }, reviews: [] });
      expect(port(key)).toBeNull();
      await expect(confirm(key)).rejects.toEqual(code(refusal));
    };
    const words = rounds.blocks(first.revisionId)[0]!.text, write = (text: string) => rounds.db.prepare('UPDATE manuscript_block_versions SET text = ? WHERE revision_id = ? AND position = 1').run(text, first.revisionId);
    write('有人来过。');
    await doubtful('delivered-text-missing', 'RETURN_LINK_REFUSED');
    write(words);
    expect(port(key)?.confirmationId).toBe(confirmationId);
    const saved = String(rounds.db.prepare('SELECT canonical_json FROM returned_review_confirmations').get()!.canonical_json);
    const rewrite = (json: string) => damage(roots.dataRoot, 'returned_review_confirmations', (db) => { db.prepare('UPDATE returned_review_confirmations SET canonical_json = ?').run(json); });
    rewrite(saved.replace('"doubts":[]', '"doubts":["later-delivery"]'));
    await doubtful('record-damaged', 'RETURN_LINK_STANDING');
    rewrite(saved);
    expect((await view()).confirmations[0]).toMatchObject({ state: 'standing', problem: null });
  });

  it('merges the chosen Book’s relation alone, and nothing of the Book beside it', async () => {
    const other = await rounds.importBook('另一本', [...FIRST, '另一本。']), otherFirst = await opening(other);
    const key = keyOf(await rounds.deliver(book, first, 'opening'), await rounds.reimport(book, BACK));
    const beside = keyOf(await rounds.deliver(other, otherFirst, 'opening'), await rounds.reimport(other, [...FIRST, '另一本的结尾。']), other);
    await confirm(beside);
    const wrong = (await confirm(key)).confirmations[0]!;
    await ask('withdrawReturnedLink', { bookId: book.bookId, confirmationId: wrong.confirmationId, ...command(), reason: '重新核对' });
    await confirm(key);
    const before = await view(), own = rowsOf(rounds.db).map((rows) => rows.filter((row) => row.book_id !== other.bookId));
    expect([before.confirmations.map(({ state }) => state), own[5]!.length, own[6]!.length]).toEqual([['standing', 'withdrawn'], 2, 1]);
    rounds.store.markCleanShutdown();
    await merged(roots, book.bookId, own, async (store) => {
      expect(await askReturned(store, 'inspectReturnedReview', { bookId: book.bookId })).toEqual(before);
      await expect(askReturned(store, 'inspectReturnedReview', { bookId: other.bookId })).rejects.toEqual(code('BOOK_NOT_FOUND'));
    });
  });
});

// One whole exchange through EditorialStore alone, on an invented Book whose review is complete.
describe('from the sent outline to the next round', () => {
  const RETURNED = [...CHAPTERS.flatMap(({ title, paragraphs }) => [{ heading: title }, ...paragraphs]), '作者补记一段。'], TERMS = { appliesTo: '第一章', exceptions: '' };
  const CALL = { kind: 'communication', channel: 'phone', date: '2026-12-16', reference: '来电纪要', words: '就这样。' } as const;
  let seeds: ServiceTestRoots, seed: Awaited<ReturnType<typeof reviewSeed>>, world: Awaited<ReturnType<typeof reviewedBook>>, store: EditorialStore, running = false;
  beforeAll(async () => { seeds = await createSeededServiceTestRoots('ai7-returned-seed-'); seed = await reviewSeed(seeds); });
  afterAll(async () => { await seeds?.dispose(); });
  beforeEach(async () => { world = await reviewedBook(seed); store = world.store; running = true; });
  afterEach(async () => { shut(); if (world.db.isOpen) world.db.close(); await world.roots.dispose(); });

  const ask = <Name extends ReturnedReviewCall>(operation: Name, input: ReturnedReviewOperationMap[Name]['input'], exportAvailable = true) => askReturned(store, operation, input, exporting(exportAvailable));
  const shut = () => { if (running) store.close(); running = false; };
  const reopen = async () => { shut(); store = await EditorialStore.open(world.roots.dataRoot, world.roots.codeRoot); running = true; };

  /** The outline goes out and the author answers one point in Word. */
  async function sent() {
    const { bookId } = world.scope, { key, version, ledgerRevision } = world.readDraft(), ref = { key, version, ledgerRevision };
    const { digest } = await ask('previewReplyOutline', ref), path = join(world.roots.inputRoot, `${randomUUID()}.docx`), returned = join(world.roots.inputRoot, `${randomUUID()}.docx`);
    const { exportId } = await ask('exportReplyOutline', { ref, digest, destination: path });
    await writeFile(returned, answered(await readFile(path), [{ at: 0, body: '可以照改。', author: '林晚' }]));
    return { bookId, ref, path, exportId, receive: () => ask('receiveReturnedOutline', { bookId, exportId, path: returned }),
      deliver: () => store.wholeReview('recordAuthorDelivery', { key, exportId }, true) };
  }
  /** The editor says who wrote the reply, then that both agree. */
  async function agreed({ bookId, exportId, receive }: Awaited<ReturnType<typeof sent>>) {
    const [reply] = (await receive()).replies, { replyId } = reply!, { scope } = world;
    const claimed = await ask('confirmReturnedReply', { bookId, replyId, source: { kind: 'author' }, revision: 0 });
    const agreement = { scope, exportId, threadId: reply!.threadId! };
    expect([claimed.state, await ask('listLockedAgreements', scope), await ask('readAgreement', agreement)]).toMatchObject(['claimed', [], { state: null, locked: false, history: [] }]);
    await ask('recordAgreement', { ref: agreement, action: 'propose', expectedRevision: 0, ...command(), ...TERMS });
    await ask('recordAgreement', { ref: agreement, action: 'agree', expectedRevision: 1, ...command(), ...TERMS, source: { kind: 'reply', replyId, revision: claimed.revision } });
    return agreement;
  }
  /** Then the manuscript comes back. */
  async function settled(round: Awaited<ReturnType<typeof sent>>) {
    const { bookId, exportId } = round, { scope } = world, agreement = await agreed(round), key = await back(bookId, exportId);
    const reads = async () => ({ view: await ask('inspectReturnedReview', { bookId }), sent: await ask('listSentOutlines', { bookId }), replies: await ask('listReturnedReplies', { bookId }),
      agreement: await ask('readAgreement', agreement), locks: await ask('listLockedAgreements', scope),
      compared: await ask('compareReturned', { ...key, subjects: [{ kind: 'judgment', id: seed.ledger.judgments[0]!.judgmentId }] }),
      premises: await ask('readReturnedPremises', { bookId, ledgerId: seed.ledger.key.ledgerId, targetRevisionId: key.revisionId }) });
    return { key, agreement, reads };
  }
  async function back(bookId: string, exportId: string): Promise<ReturnedLinkKey> {
    const { reimportRecordId, revisionId } = await reimportInto(store, world.db, world.roots, seed.book, RETURNED);
    return { bookId, exportId, reimportRecordId, revisionId };
  }

  const settledId = () => `judgment:${seed.ledger.judgments.find(({ standing }) => standing === 'standing')!.judgmentKey}`;
  const draftOf = (of: DeliveryKey) => store.wholeReview('readDeliveryDraft', of, true);
  const asked = (id: string, text: string): DeliveryChange => ({ kind: 'edit', id, field: 'question', text });
  const wordsOf = (draft: DeliveryDraft, id: string) => draft.points.find((point) => point.id === id)!.paragraphs.find(({ field }) => field === 'question')!.handEdit;
  async function change(of: DeliveryKey, next: DeliveryChange): Promise<DeliveryDraft> {
    const { key, version, ledgerRevision } = await draftOf(of);
    return store.wholeReview('changeDeliveryDraft', { ref: { key, version, ledgerRevision }, change: next }, true);
  }

  it('carries the reply, the claim, the agreement, the confirmed return and the comparison through a restart', async () => {
    const round = await sent();
    await expect(ask('previewReplyOutline', round.ref, false)).rejects.toThrow('导出');
    // Exported is not delivered, read is not claimed, and claimed is not agreed.
    await expect(round.receive()).rejects.toEqual(code('RETURN_NOT_DELIVERED'));
    await round.deliver();
    expect([(await round.receive()).replies[0], (await round.receive()).known]).toMatchObject([{ state: 'unidentified', authorLabel: '林晚' }, true]);
    const { key, reads } = await settled(round);
    expect((await ask('confirmReturnedLink', { ...key, ...command(), doubts: [] })).confirmations).toMatchObject([{ ...key, state: 'standing' }]);
    const before = await reads();
    expect(before).toMatchObject({ agreement: { state: 'consensus', locked: true }, locks: [{ state: 'consensus' }], premises: { targetRevisionId: key.revisionId },
      compared: { status: 'compared', trace: { state: 'import-consistent' }, returned: { revisionId: key.revisionId, ledger: null } } });
    // What a window is given names files, never places.
    expect(JSON.stringify(before)).not.toContain(JSON.stringify(world.roots.inputRoot).slice(1, -1));
    await reopen();
    expect(await reads()).toEqual(before);

    // The file itself says nothing of the ledger, the records or this machine.
    const parts = Object.values(unzipSync(await readFile(round.path))).map((part) => strFromU8(part)).join('\n'), { scope } = world;
    const internal = [key.exportId, scope.bookId, scope.runId, scope.revisionId, seed.ledger.key.ledgerId, world.roots.inputRoot,
      ...seed.ledger.judgments.flatMap(({ judgmentId, judgmentKey, claim, risk }) => [judgmentId, judgmentKey, claim, ...risk ? [risk] : []])];
    expect(internal.filter((words) => parts.includes(words))).toEqual([]);
  });

  it('keeps what was settled out of every change of the outline until the exchange is reopened', async () => {
    const round = await sent();
    await round.deliver();
    const agreement = await agreed(round), id = settledId(), { key } = round.ref, locked = code('DELIVERY_AGREEMENT_LOCKED');
    const replyWords = async () => { const { version, ledgerRevision } = await draftOf(key); return (await ask('previewReplyOutline', { key, version, ledgerRevision })).paragraphs; };
    const reads = async () => [await draftOf(key), await replyWords()], before = await reads(), reworded = asked(id, '换个说法再提');
    for (const attempt of [reworded, { kind: 'excerpt', memberId: id, include: true }] as DeliveryChange[]) await expect(change(key, attempt)).rejects.toEqual(locked);
    expect(await reads()).toEqual(before);
    await reopen();
    await expect(change(key, reworded)).rejects.toEqual(locked);
    // Another point of the same outline is nobody's agreement.
    const other = before[0] as DeliveryDraft, free = other.points.find((point) => point.id !== id)!.id;
    expect(wordsOf(await change(key, asked(free, '另一处可以改')), free)).toBe('另一处可以改');

    // Reopened by the editor, the words are free, also in the file the author answers. Settled again, they are held again.
    const { revision } = await ask('recordAgreement', { ref: agreement, action: 'reopen', expectedRevision: 2, ...command(), reason: '作者希望再谈一次。' });
    expect(wordsOf(await change(key, reworded), id)).toBe('换个说法再提');
    expect((await replyWords()).join('\n')).toContain('换个说法再提');
    await ask('recordAgreement', { ref: agreement, action: 'agree', expectedRevision: revision, ...command(), ...TERMS, source: CALL });
    await expect(change(key, asked(id, '又换一个说法'))).rejects.toEqual(locked);
  });

  it('checks the returned manuscript only on a standing confirmation, and carries the lock and the outline into the next round', async () => {
    const round = await sent();
    await round.deliver();
    const agreement = await agreed(round), id = settledId(), { bookId, exportId } = round;
    const confirm = async (key: ReturnedLinkKey) => (await ask('confirmReturnedLink', { ...key, ...command(), doubts: [] })).confirmations[0]!;
    const withdraw = (confirmationId: string) => ask('withdrawReturnedLink', { bookId, confirmationId, ...command(), reason: '重新核对' });
    const key = await back(bookId, exportId), recheck = { ...key, localCheck: LOCAL_CHECK }, unconfirmed = code('RETURNED_UNCONFIRMED');
    const runs = () => world.db.prepare('SELECT count(*) n FROM review_runs').get()!.n, reviewRunId = await rechecking(store, world.roots, async ({ policy, sent, launch, drive }) => {
      const preview = () => askReturned(store, 'previewContinuation', recheck, policy);
      await expect(preview()).rejects.toEqual(unconfirmed);
      const wrong = await confirm(key), before = runs(), shown = await preview(), start = { ...recheck, previewed: shown.plan.startReceipt, ...command() };
      expect((await askReturned(store, 'inspectContinuation', key, policy))).toMatchObject({ coverage: null, returned: { ledger: null } });
      expect(shown.checks.some(({ reused }) => reused.length > 0)).toBe(true);
      // Reading the plan sends and starts nothing. Once the relation is taken back neither does its receipt, also after a new confirmation.
      await withdraw(wrong.confirmationId);
      await expect(launch(start)).rejects.toEqual(unconfirmed);
      await confirm(key);
      await expect(launch(start)).rejects.toEqual(code('REVIEW_PREVIEW_CHANGED'));
      expect([runs(), sent.length]).toEqual([before, 0]);
      // The import record then names the returned file itself as its source: a real version of this Book, and not the one the editor chose.
      const held = (await preview()).plan.startReceipt, relation = await ask('inspectReturnedReview', { bookId }), [own] = relation.confirmations;
      const saved = world.db.prepare('SELECT lineage_source_version_id chosen, source_version_id returned FROM manuscript_reimport_records WHERE reimport_record_id = ?').get(key.reimportRecordId)!;
      const source = (id: unknown) => damage(world.roots.dataRoot, 'manuscript_reimport_records', (db) => {
        expect(db.prepare('UPDATE manuscript_reimport_records SET lineage_source_version_id = ? WHERE reimport_record_id = ?').run(String(id), key.reimportRecordId).changes).toBe(1);
      });
      const counts = () => [...['review_runs', 'analysis_task_intents', 'review_run_authorizations', 'returned_review_confirmations'].map((table) => world.db.prepare(`SELECT count(*) n FROM ${table}`).get()!.n), sent.length];
      const answer = (asked: Promise<unknown>) => asked.then(() => 'accepted', (error: { code?: string }) => error.code);
      const counted = counts();
      expect([own!.state, saved.returned === saved.chosen]).toEqual(['standing', false]);
      try {
        source(saved.returned);
        const [doubted] = (await ask('inspectReturnedReview', { bookId })).confirmations;
        expect([doubted, await answer(askReturned(store, 'inspectContinuation', key, policy)), await answer(preview()), await answer(launch({ ...recheck, previewed: held, ...command() })), counts()])
          .toMatchObject([{ confirmationId: own!.confirmationId, state: 'doubtful', problem: { code: 'record-damaged' } }, 'RETURNED_UNCONFIRMED', 'RETURNED_UNCONFIRMED', 'RETURNED_UNCONFIRMED', counted]);
      } finally { source(saved.chosen); }
      // With the record as it was, the same confirmation stands and the plan is the one already read. It starts below and is carried through.
      expect([await ask('inspectReturnedReview', { bookId }), counts()]).toEqual([relation, counted]);
      const again = { ...recheck, previewed: (await preview()).plan.startReceipt, ...command() };
      expect(again.previewed).toEqual(held);
      const launched = await launch(again), { reviewRunId } = launched.projection.run!;
      expect([launched.repeated, (await launch(again)).repeated, (await launch(again)).projection.run!.reviewRunId]).toEqual([false, true, reviewRunId]);
      await drive(reviewRunId);
      expect(sent.length).toBeGreaterThan(0);
      return reviewRunId;
    });
    const [standing] = (await ask('inspectReturnedReview', { bookId })).confirmations;
    expect(standing).toMatchObject({ state: 'standing', latestRevisionId: key.revisionId, reviews: [{ reviewRunId, revisionId: key.revisionId }] });
    expect(await ask('inspectContinuation', { ...key, reviewRunId })).toMatchObject({ coverage: { complete: true, deliverable: true, gaps: [] } });

    // The same lock holds in the next round's ordinary outline and in the comparison, which asks the confirmation again.
    const scope = { bookId, revisionId: key.revisionId, runId: reviewRunId }, now: DeliveryKey = { ...scope, view: 'outline', audience: 'author' };
    const request = { exportId, reimportRecordId: key.reimportRecordId, scope, claims: [] }, opened = await ask('openReturnedOutline', request), point = opened.points.find(({ lastId }) => lastId === id)!;
    expect([opened.problems, point.lock]).toMatchObject([[], { exportId, threadId: agreement.threadId, state: 'consensus' }]);
    expect(point.fields.flatMap(({ choices }) => choices)).not.toContain('proposal');
    const accept = (digest: string) => ask('confirmReturnedOutline', { request, digest, choices: [], leave: [] }), taken = await accept(opened.digest);
    await expect(accept(opened.digest)).rejects.toEqual(code('RETURN_OUTLINE_STALE'));
    await expect(change(now, asked(point.id, '换个说法再提'))).rejects.toEqual(code('DELIVERY_AGREEMENT_LOCKED'));
    await reopen();
    expect(await draftOf(now)).toEqual(taken);
    const { revision } = await ask('recordAgreement', { ref: agreement, action: 'reopen', expectedRevision: 2, ...command(), reason: '作者希望再谈一次。' });
    const reworded = await change(now, asked(point.id, '换个说法再提'));
    expect([wordsOf(reworded, point.id), revision]).toEqual(['换个说法再提', 3]);

    // A relation taken back leaves the saved round alone, and nothing new rests on it until it is confirmed again.
    await withdraw(standing!.confirmationId);
    const doubtful = await ask('openReturnedOutline', request);
    expect(doubtful.problems).toMatchObject([{ code: 'return-unconfirmed' }]);
    await expect(accept(doubtful.digest)).rejects.toEqual(code('RETURN_OUTLINE_UNVERIFIED'));
    await expect(ask('inspectContinuation', key)).rejects.toEqual(unconfirmed);
    expect(await draftOf(now)).toEqual(reworded);
    await confirm(key);
    expect((await ask('openReturnedOutline', request)).problems).toEqual([]);
  }, 90_000);

  it('opens a revision 122 library, keeps its delivery and lets that delivery be answered', async () => {
    const { bookId, exportId, deliver } = await sent();
    await deliver();
    const key = await back(bookId, exportId);
    shut();
    const kept = () => Object.fromEntries(Object.entries(otherRecords(world.db)).filter(([table]) => /^(?:delivery_|author_outline_|review_ledger|manuscript_re|books)/u.test(table))), before = kept();
    expect(asEarlierRevision(world.db, 122)).toEqual(expect.arrayContaining(TABLES));
    await reopen();
    expect([world.db.prepare('PRAGMA user_version').get()!.user_version, world.db.prepare('PRAGMA foreign_key_check').all(), rowsOf(world.db), kept()]).toEqual([125, [], TABLES.map(() => []), before]);
    // The marks of the replies were the later structure's, so the file is an ordinary outline now. Its delivery is still one.
    expect((await ask('listSentOutlines', { bookId }))[0]).toMatchObject({ exportId, threads: null });
    expect((await ask('confirmReturnedLink', { ...key, ...command(), doubts: [] })).confirmations).toMatchObject([{ ...key, state: 'standing' }]);
  });

  it('comes back whole from a backup, and whole with its Book into another library', async () => {
    const round = await sent();
    await round.deliver();
    const { key, reads } = await settled(round);
    const { confirmationId } = (await ask('confirmReturnedLink', { ...key, ...command(), doubts: [] })).confirmations[0]!;
    const before = await reads(), saved = rowsOf(world.db), destination = join(world.roots.inputRoot, '备份.ai7db');
    const { preparationId } = await store.prepareDatabaseExport(destination, true);
    expect((await store.approveDatabaseExport(preparationId, true)).outcome).toBe('created');
    // The relation is taken back after the backup; restoring brings back what stood then.
    await ask('withdrawReturnedLink', { bookId: key.bookId, confirmationId, ...command(), reason: '备份之后撤回' });
    await store.prepareDatabaseReplacement((await store.inspectDatabaseImport(destination)).previewId, new Date());
    world.db.close();
    await reopen();
    expect(await reads()).toEqual(before);
    shut();
    await merged(world.roots, key.bookId, saved, async (other) => { store = other; expect(await reads()).toEqual(before); });
  });
});
