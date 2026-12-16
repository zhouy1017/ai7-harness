import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { strToU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { DeliveryDrafts } from '../../src/service/delivery-drafts.js';
import * as manuscriptExport from '../../src/service/manuscript-export.js';
import { EditorialContentService } from '../../src/service/editorial-content/service.js';
import * as readThroughContent from '../../src/service/review/read-through-content.js';
import { installReturnedThreadsSchema, ReturnedThreads } from '../../src/service/returned/threads.js';
import type { DeliveryChange, DeliveryKey, DeliveryRef } from '../../src/shared/protocol/delivery-drafts.js';
import type { ConfirmReplyInput } from '../../src/shared/protocol/returned-threads.js';
import { answered, CANARIES, edited, partsOf, renumbered, ReplyWorld } from '../support/returned-threads.js';

// A real temporary store, real outline files and real delivery records. Only the finished review behind them is synthetic.
let world: ReplyWorld;
let threads: ReturnedThreads;
let drafts: DeliveryDrafts;
let folder: string;
let key: DeliveryKey;
const open = () => { threads = new ReturnedThreads(world.db, world.env()); drafts = new DeliveryDrafts(world.db, world.env()); };
const code = (value: string) => expect.objectContaining({ code: value });
const author = { kind: 'author' } as const;

beforeAll(async () => {
  world = await ReplyWorld.open();
  world.db.exec('BEGIN');
  installReturnedThreadsSchema(world.db);
  world.db.exec('COMMIT');
});
afterAll(async () => { vi.restoreAllMocks(); await world?.close(); });
beforeEach(async () => {
  vi.restoreAllMocks();
  world.denied = null;
  vi.spyOn(readThroughContent, 'pinnedEditorialContent').mockImplementation(() => new EditorialContentService(world.db).freeze(world.books[0].key.bookId));
  folder = await mkdtemp(join(world.roots.inputRoot, 'reply-'));
  // Each test reviews the same Book again, so its drafts and deliveries are its own.
  for (const book of world.books) {
    book.key = { ...book.key, runId: randomUUID() };
    book.ledger = { ...book.ledger, key: { ...book.ledger.key, primaryReviewRunId: book.key.runId } };
  }
  key = world.books[0].key;
  open();
});

function prepared(target: DeliveryKey = key): DeliveryRef {
  const change = (action: DeliveryChange) => {
    const { key: current, ledgerRevision, version } = drafts.readDeliveryDraft(target);
    drafts.changeDeliveryDraft({ ref: { key: current, ledgerRevision, version }, change: action });
  };
  if (drafts.readDeliveryDraft(target).version === 0) for (const [id, text] of [['judgment:3', '色彩'], ['judgment:1', '开头']] as const) {
    change({ kind: 'select', id, selected: true });
    change({ kind: 'edit', id, field: 'topic', text });
  }
  const { ledgerRevision, version } = drafts.readDeliveryDraft(target);
  return { key: target, ledgerRevision, version };
}
async function exported(target: DeliveryKey = key) {
  const preview = threads.previewReplyOutline(prepared(target));
  const path = join(folder, `${randomUUID()}.docx`);
  const receipt = await threads.exportReplyOutline(preview, path);
  return { receipt, path, preview, bytes: new Uint8Array(await readFile(path)) };
}
async function delivered(target: DeliveryKey = key) {
  const file = await exported(target);
  drafts.recordAuthorDelivery({ key: target, exportId: file.receipt.exportId });
  return file;
}
async function returned(bytes: Uint8Array, input: { bookId?: string; exportId?: string } = {}) {
  const path = join(folder, `${randomUUID()}.docx`);
  await writeFile(path, bytes);
  return threads.receive({ bookId: key.bookId, ...input }, path);
}
const confirm = (input: Partial<ConfirmReplyInput> & { replyId: string }) => threads.confirmReply({ bookId: key.bookId, source: author, revision: 0, ...input });
const reads = () => world.db.prepare('SELECT count(*) n FROM returned_thread_reads').get()!.n;
const claims = (replyId: string) => world.db.prepare('SELECT count(*) n FROM returned_thread_claims WHERE reply_id=?').get(replyId)!.n;

it('sends only what the editor chose, records delivery apart from export, and claims a reply after the editor names its writer', async () => {
  const { receipt, bytes, preview } = await exported();
  expect(receipt).toMatchObject({ outcome: 'created', deliveredAt: null });
  expect(preview.comments).toEqual([{ from: 1, to: 4 }, { from: 4, to: 7 }]);
  const parts = partsOf(bytes);
  expect(Object.keys(parts).sort()).toEqual(['[Content_Types].xml', '_rels/.rels', 'docProps/core.xml', 'word/_rels/document.xml.rels', 'word/comments.xml',
    'word/commentsExtended.xml', 'word/document.xml', 'word/styles.xml']);
  const [sent] = threads.listSentOutlines(key.bookId);
  for (const xml of Object.values(parts)) {
    expect(xml).not.toMatch(CANARIES);
    for (const internal of [receipt.exportId, key.bookId, key.runId, key.revisionId, world.roots.dataRoot, ...sent!.threads!.map(({ members }) => members[0]!.anchor.blockId)]) expect(xml).not.toContain(internal);
  }
  expect(sent).toMatchObject({ exportId: receipt.exportId, deliveredAt: null, version: receipt.version });
  expect(sent!.threads!.map(({ words, before, after, members }) => ({ words, before, after, quote: members[0]!.anchor.quote }))).toEqual([
    { words: preview.paragraphs.slice(1, 4), before: '作者讨论提纲', after: preview.paragraphs[4], quote: '小径' },
    { words: preview.paragraphs.slice(4), before: preview.paragraphs[3], after: null, quote: '花园' }]);

  const answer = answered(bytes, [{ at: 0, body: '可以保留。' }, { at: 0, body: '只限第一章。', parent: 0 }]);
  await expect(returned(answer)).rejects.toEqual(code('RETURN_NOT_DELIVERED'));
  expect(reads()).toBe(0);
  drafts.recordAuthorDelivery({ key, exportId: receipt.exportId });
  const file = await returned(answer);
  expect(file).toMatchObject({ known: false, exportId: receipt.exportId, missingThreadIds: [] });
  const [first, second] = file.replies;
  expect(first).toMatchObject({ state: 'unidentified', body: '可以保留。', authorLabel: '沈舟', source: null, problems: [], threadId: sent!.threads![0]!.threadId });
  expect(second).toMatchObject({ state: 'unidentified', parentId: first!.replyId });
  expect(() => threads.claimedReply({ bookId: key.bookId, replyId: first!.replyId })).toThrow(code('RETURN_REPLY_UNCLAIMED'));

  expect(confirm({ replyId: first!.replyId })).toMatchObject({ state: 'claimed', source: author, revision: 1 });
  world.reopen();
  open();
  expect(threads.claimedReply({ bookId: key.bookId, replyId: first!.replyId })).toMatchObject({
    reply: { body: '可以保留。', revision: 1 }, thread: { pointId: 'judgment:3', members: [{ id: 'judgment:3', location: '第3段', anchor: { quote: '小径' } }] },
    delivery: { exportId: receipt.exportId, deliveredAt: expect.any(String) } });
  // The other reply by the same displayed name is still the editor's to identify.
  expect(threads.listReplies({ bookId: key.bookId }).find(({ replyId }) => replyId === second!.replyId)!.state).toBe('unidentified');
});

it('records a reply once through repeated, renumbered and extended files, and asks before claiming equal words again', async () => {
  const { bytes } = await delivered();
  const answer = answered(bytes, [{ at: 0, body: '同意' }]);
  const first = await returned(answer);
  const { replyId } = first.replies[0]!;
  confirm({ replyId });
  expect(await returned(answer)).toMatchObject({ known: true, returnId: first.returnId, replies: [{ replyId, state: 'claimed' }] });
  expect((await returned(renumbered(answer))).replies).toMatchObject([{ replyId, state: 'claimed', returnId: first.returnId }]);
  // A second click, or a second window, changes nothing.
  expect(confirm({ replyId })).toMatchObject({ revision: 1 });
  expect(claims(replyId)).toBe(1);

  const more = await returned(answered(bytes, [{ at: 0, body: '同意' }, { at: 0, body: '同意' }, { at: 1, body: '同意' }]));
  expect(more.replies.map(({ state }) => state)).toEqual(['claimed', 'unidentified', 'unidentified']);
  const [, again, elsewhere] = more.replies;
  expect(again!.repeats).toEqual([replyId]);
  expect(elsewhere!.repeats).toEqual([]);
  expect(() => confirm({ replyId: again!.replyId })).toThrow(code('RETURN_REPLY_REPEATED'));
  expect(confirm({ replyId: again!.replyId, distinct: true }).state).toBe('claimed');
  expect(threads.listReplies({ bookId: key.bookId, exportId: more.exportId })).toHaveLength(3);
});

it('corrects and takes back a confirmation without losing its history, and refuses an old view of it', async () => {
  const { bytes } = await delivered();
  const { replies: [reply] } = await returned(answered(bytes, [{ at: 0, body: '由我转达。' }]));
  const { replyId } = reply!;
  for (const source of [{ kind: 'other', label: ' ' }, { kind: 'someone' }] as ConfirmReplyInput['source'][]) expect(() => confirm({ replyId, source })).toThrow(code('RETURN_SOURCE_INVALID'));
  confirm({ replyId });
  const agent = { kind: 'other', label: '作者经纪' } as const;
  expect(() => confirm({ replyId, source: agent })).toThrow(code('RETURN_REPLY_CONFLICT'));
  expect(confirm({ replyId, source: agent, revision: 1 })).toMatchObject({ source: agent, revision: 2, state: 'claimed' });
  expect(confirm({ replyId, source: null, revision: 2 })).toMatchObject({ source: null, revision: 3, state: 'unidentified' });
  expect(confirm({ replyId, revision: 3 }).revision).toBe(4);
  expect(claims(replyId)).toBe(4);
  for (const table of ['returned_thread_files', 'returned_thread_reads', 'returned_thread_claims']) {
    expect(() => world.db.exec(`DELETE FROM ${table}`)).toThrow(/RETURNED_HISTORY_IMMUTABLE/);
  }
  expect(() => threads.confirmReply({ bookId: world.books[1].key.bookId, replyId, source: author, revision: 4 })).toThrow(code('RETURN_REPLY_MISSING'));
});

it('refuses another Book, another delivery, a mixed file, an unknown file and an ordinary outline, and records none of them', async () => {
  const [, other] = world.books;
  const mine = await delivered();
  const later = await delivered();
  const foreign = await delivered(other.key);
  const answer = answered(mine.bytes, [{ at: 0, body: '可以。' }]);
  const before = reads();
  await expect(returned(answered(foreign.bytes, [{ at: 0, body: '可以。' }]))).rejects.toEqual(code('RETURN_WRONG_BOOK'));
  await expect(returned(answer, { bookId: other.key.bookId })).rejects.toEqual(code('RETURN_WRONG_BOOK'));
  await expect(returned(answer, { exportId: later.receipt.exportId })).rejects.toEqual(code('RETURN_WRONG_VERSION'));
  const markOf = (bytes: Uint8Array) => /_f[0-9a-f]{32}/u.exec(partsOf(bytes)['word/document.xml']!)![0];
  await expect(returned(edited(answer, 'word/document.xml', (xml) => xml.replace('<w:sectPr>', `<w:p><w:bookmarkStart w:id="90" w:name="${markOf(later.bytes)}"/><w:bookmarkEnd w:id="90"/></w:p><w:sectPr>`))))
    .rejects.toEqual(code('RETURN_FILE_CONFLICT'));
  await expect(returned(edited(answer, 'word/document.xml', (xml) => xml.replace(markOf(mine.bytes), '_f' + '0'.repeat(32))))).rejects.toEqual(code('RETURN_FILE_UNKNOWN'));
  await expect(returned(strToU8('不是文档'))).rejects.toEqual(code('RETURN_FILE_INVALID'));
  await expect(threads.receive({ bookId: key.bookId }, join(folder, '没有.docx'))).rejects.toEqual(code('RETURN_FILE_UNREADABLE'));

  // An ordinary outline was really delivered, yet nothing in it names an exchange: the same name and words are no evidence.
  const path = join(folder, '作者讨论提纲.docx');
  const ordinary = await drafts.exportAuthorOutline(drafts.previewAuthorOutline(prepared()), path);
  drafts.recordAuthorDelivery({ key, exportId: ordinary.exportId });
  expect(threads.listSentOutlines(key.bookId)[0]).toMatchObject({ exportId: ordinary.exportId, threads: null, deliveredAt: expect.any(String) });
  await expect(threads.receive({ bookId: key.bookId, exportId: ordinary.exportId }, path)).rejects.toEqual(code('RETURN_NO_EVIDENCE'));
  expect(Object.keys(unzipSync(await readFile(path)))).toHaveLength(6);

  // An exchange copied from one delivery into another of the same Book stays unmatched there.
  const threadOf = (bytes: Uint8Array) => /_r[0-9a-f]{32}/u.exec(partsOf(bytes)['word/document.xml']!)![0];
  const forged = await returned(edited(answer, 'word/document.xml', (xml) => xml.replace(threadOf(mine.bytes), threadOf(later.bytes))));
  expect(forged.replies).toMatchObject([{ state: 'held', threadId: null, problems: [{ code: 'thread-altered' }] }]);
  expect(reads()).toBe(Number(before) + 1);
  expect((await returned(answer, { exportId: mine.receipt.exportId })).replies[0]!.state).toBe('unidentified');
});

it('holds a reply whose words moved, gives the reason, and lets the right file recover it for good', async () => {
  const { bytes } = await delivered();
  const answer = answered(bytes, [{ at: 0, body: '可以。' }]);
  const changed = edited(answer, 'word/document.xml', (xml) => xml.replace('讨论点：色彩', '讨论点：声音'));
  const { replies: [held] } = await returned(changed);
  expect(held).toMatchObject({ state: 'held', problems: [{ code: 'words-changed', message: expect.stringContaining('送出时不同'), next: expect.stringContaining('原文件') }] });
  expect(() => confirm({ replyId: held!.replyId })).toThrow(code('RETURN_REPLY_HELD'));
  expect((await returned(answer)).replies).toMatchObject([{ replyId: held!.replyId, state: 'unidentified' }]);
  // Reading the changed copy again, under new numbers, does not undo the checked reading.
  expect((await returned(renumbered(changed))).replies).toMatchObject([{ replyId: held!.replyId, state: 'unidentified' }]);
  confirm({ replyId: held!.replyId });
  // A later damaged copy does not take the claim back, and its own new reply is still listed.
  const { replies } = await returned(edited(answered(bytes, [{ at: 0, body: '可以。' }, { at: 0, body: '另有想法。' }]), 'word/document.xml', (xml) => xml.replace('讨论点：色彩', '讨论点：光影')));
  expect(replies.map(({ body, state }) => [body, state])).toEqual([['可以。', 'claimed'], ['另有想法。', 'held']]);
});

it('stays readable after the manuscript moves on, and stops claims when the sent passage cannot be checked or the right is gone', async () => {
  const { bytes } = await delivered();
  const [book] = world.books;
  const ledger = book.ledger;
  book.ledger = { ...ledger, freshness: { state: 'manuscript-changed', label: '已改稿', changedBlocks: 1 } };
  const { replies: [reply] } = await returned(answered(bytes, [{ at: 0, body: '可以。' }]));
  expect(confirm({ replyId: reply!.replyId }).state).toBe('claimed');
  book.ledger = ledger;

  const claimed = () => threads.claimedReply({ bookId: key.bookId, replyId: reply!.replyId });
  const { blockId } = claimed().thread.members[0]!.anchor;
  world.db.exec('SAVEPOINT damage');
  try {
    for (const { name } of world.db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND tbl_name='manuscript_block_versions'").all()) world.db.exec(`DROP TRIGGER "${String(name)}"`);
    world.db.prepare("UPDATE manuscript_block_versions SET text='大路' WHERE revision_id=? AND block_id=?").run(key.revisionId, blockId);
    expect(claimed).toThrow(code('RETURN_REPLY_UNCLAIMED'));
    expect(threads.listReplies({ bookId: key.bookId }).find(({ replyId }) => replyId === reply!.replyId)!.problems[0]!.code).toBe('passage-unverified');
  } finally { world.db.exec('ROLLBACK TO damage; RELEASE damage'); }
  expect(claimed().reply.state).toBe('claimed');

  for (const action of ['read', 'author'] as const) {
    world.denied = action;
    expect(claimed).toThrow(code('DELIVERY_NOT_ALLOWED'));
    await expect(returned(bytes)).rejects.toEqual(code('DELIVERY_NOT_ALLOWED'));
  }
  world.denied = null;
  expect((await returned(bytes)).replies).toEqual([]);
});

it('saves the marks with the approval or not at all, and never delivers an unknown or stale export', async () => {
  const ref = prepared();
  const preview = threads.previewReplyOutline(ref);
  const path = join(folder, '可回复.docx');
  const rows = () => world.db.prepare('SELECT (SELECT count(*) FROM author_outline_exports) e, (SELECT count(*) FROM returned_thread_files) f').get();
  const before = rows();
  // Neither preview stands for the other file.
  await expect(threads.exportReplyOutline(drafts.previewAuthorOutline(ref), path)).rejects.toEqual(code('DELIVERY_PREVIEW_STALE'));
  await expect(drafts.exportAuthorOutline(preview, path)).rejects.toEqual(code('DELIVERY_PREVIEW_STALE'));
  world.db.exec("CREATE TEMP TRIGGER fail_marks BEFORE INSERT ON returned_thread_files BEGIN SELECT RAISE(ABORT,'marks'); END");
  await expect(threads.exportReplyOutline(preview, path)).rejects.toThrow('marks');
  world.db.exec('DROP TRIGGER fail_marks');
  expect(rows()).toEqual(before);

  // The draft changes after the bytes were made and before they are approved.
  const late = threads.exportReplyOutline(preview, path);
  drafts.changeDeliveryDraft({ ref, change: { kind: 'edit', id: 'judgment:3', field: 'topic', text: '新的色彩' } });
  await expect(late).rejects.toEqual(code('DELIVERY_CONFLICT'));
  await expect(threads.exportReplyOutline(preview, path)).rejects.toEqual(code('DELIVERY_CONFLICT'));
  await expect(readFile(path)).rejects.toThrow();
  expect(rows()).toEqual(before);

  vi.spyOn(manuscriptExport, 'writeAtomically').mockResolvedValueOnce({ outcome: 'ambiguous', code: 'EXPORT_RENAME_UNKNOWN' } as never);
  const unknown = await threads.exportReplyOutline(threads.previewReplyOutline(prepared()), path);
  expect(unknown).toMatchObject({ outcome: 'ambiguous', deliveredAt: null });
  expect(() => drafts.recordAuthorDelivery({ key, exportId: unknown.exportId })).toThrow(code('DELIVERY_EXPORT_REQUIRED'));
  // Both forms wait for that one result.
  await expect(threads.exportReplyOutline(threads.previewReplyOutline(prepared()), path)).rejects.toEqual(code('DELIVERY_EXPORT_UNCERTAIN'));
  await expect(drafts.exportAuthorOutline(drafts.previewAuthorOutline(prepared()), path)).rejects.toEqual(code('DELIVERY_EXPORT_UNCERTAIN'));
});
