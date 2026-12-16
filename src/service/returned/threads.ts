import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';
import type { ChooseAuthorOutlineInput, DeliveryRef, DeliveryScope, OutlineReceipt } from '../../shared/protocol/delivery-drafts.js';
import {
  REPLY_PROMPT, type ClaimedReply, type ConfirmReplyInput, type ReceiveReturnedInput, type ReplyOutlinePreview, type ReplyProblemCode,
  type ReplySource, type ReturnedFile, type ReturnedReply, type SentOutline, type SentThread,
} from '../../shared/protocol/returned-threads.js';
import { canonicalJson, canonicalRecord } from '../analysis/canonical.js';
import { sliceGraphemes } from '../analysis/factual-review-contract.js';
import { authorPreview } from '../author-outline.js';
import { DeliveryDrafts, type DeliveryEnvironment } from '../delivery-drafts.js';
import { exportOutline } from '../delivery-outline-export.js';
import { deliveryCandidates } from '../delivery-source.js';
import { MAX_ARCHIVE_BYTES } from '../docx.js';
import { transact } from '../manuscript/bounded-kernel.js';
import { requireStore, sha256, StoreError } from '../store-records.js';
import { replyOutlineDocx, type ReplyOutlinePlan } from './threads-docx.js';
import { readReplies, readReturnedDocx, type ReadReply } from './threads-reader.js';
import {
  latestClaim, revisionBlockText, saveClaim, savedReturns, saveReturn, saveSentThreads, sentOutlineByMark, sentOutlines, type SavedClaim,
} from './threads-store.js';

export { installReturnedThreadsSchema, RETURNED_THREADS_SCHEMA_SQL, RETURNED_THREADS_TRIGGER_SQL } from './threads-store.js';

const AGAIN = '请作者在送出的原文件里，直接回复对应的批注，再取回。';
const PROBLEMS: Record<ReplyProblemCode, readonly [message: string, next: string]> = {
  'thread-copied': ['这处批注在文件里出现了不止一次，无法确定回复的是哪一处。', AGAIN],
  'thread-altered': ['回复所在的批注与送出的对不上，可能被改动、复制或移走。', AGAIN],
  'words-changed': ['批注所指的文字与送出时不同。', '请对照送出的提纲。需要认领时，' + AGAIN],
  'context-changed': ['批注前后的文字与送出时不同。', '请对照送出的提纲。需要认领时，' + AGAIN],
  'passage-unverified': ['送出时所依据的稿件原文现在无法核对。', '请先检查或恢复本书数据，再重新打开。'],
  'not-a-reply': ['这是作者另写的批注，没有回复任何一条送出的批注。', '请阅读后另行沟通。需要认领时，' + AGAIN],
  'parent-missing': ['这条回复所回复的批注不在文件里。', AGAIN],
  'parent-loop': ['文件里的回复关系互相循环，无法确定先后。', AGAIN],
  'identity-repeated': ['文件里有几条批注使用了同一个标识，无法确定是哪一条。', AGAIN],
  misplaced: ['这条回复标注的位置与它回复的批注不同。', AGAIN],
  empty: ['这条回复没有文字。', '请向作者确认想说的内容。'],
};

const mark = (): string => randomBytes(16).toString('hex');
const sameSource = (left: ReplySource | null, right: ReplySource | null): boolean => canonicalJson(left) === canonicalJson(right);

/** Sends an outline the author can answer in Word, and reads the answers back (Issue #1905). It never edits a manuscript or a ledger. */
export class ReturnedThreads {
  private readonly drafts: DeliveryDrafts;

  constructor(private readonly db: DatabaseSync, private readonly env: DeliveryEnvironment) {
    this.drafts = new DeliveryDrafts(db, env);
  }

  private allow(scope: DeliveryScope): void {
    requireStore(this.env.allowed(scope, 'read') === true && this.env.allowed(scope, 'author') === true,
      'DELIVERY_NOT_ALLOWED', '当前权限不足，请检查本书的权限后重试。');
  }

  previewReplyOutline(ref: DeliveryRef): ReplyOutlinePreview {
    const outline = this.drafts.previewAuthorOutline(ref);
    const draft = this.drafts.readDeliveryDraft(ref.key);
    let at = 1;
    const comments = draft.points.filter((point) => point.selected).map((point) => {
      const from = at;
      at += authorPreview({ ...draft, points: [point] }, ref).paragraphs.length - 1;
      return { from, to: at };
    });
    requireStore(at === outline.paragraphs.length, 'DELIVERY_CONFLICT', '草稿已变，请重新打开。');
    const preview = { ...outline, prompt: REPLY_PROMPT, comments };
    return { ...preview, digest: canonicalRecord(preview).digest };
  }

  private sentThreads(ref: DeliveryRef, { paragraphs, comments }: ReplyOutlinePreview): SentThread[] {
    const { key } = ref;
    const ledger = this.env.readLedger({ bookId: key.bookId, revisionId: key.revisionId, runId: key.runId });
    requireStore(ledger, 'DELIVERY_LEDGER_MISSING', '请先打开这次全面审阅的底账。');
    const anchors = new Map(deliveryCandidates(key, ledger).map((item) => [item.id, item.anchor]));
    const spoken = (texts: readonly string[]): string[] => texts.filter((text) => text.trim());
    return this.drafts.readDeliveryDraft(key).points.filter((point) => point.selected).map((point, index) => {
      const { from, to } = comments[index]!;
      return {
        threadId: mark(), pointId: point.id, words: paragraphs.slice(from, to),
        before: spoken(paragraphs.slice(0, from)).at(-1)!, after: spoken(paragraphs.slice(to))[0] ?? null,
        members: point.members.map(({ id, kind, memberIds, location }) => {
          const anchor = anchors.get(id);
          requireStore(anchor, 'DELIVERY_MEMBER_BLOCKED', '缺少已核对的主依据。');
          return { id, kind, memberIds, location, anchor };
        }),
      };
    });
  }

  /** As with the ordinary outline, only main's resolved native choice may call this, and it never records delivery. */
  exportReplyOutline(input: ChooseAuthorOutlineInput, destination: string): Promise<OutlineReceipt> {
    const fileMark = mark();
    let threads: SentThread[] = [];
    return exportOutline(this.db, this.env.dataRoot, input, destination, {
      preview: () => this.previewReplyOutline(input.ref),
      write: (preview) => {
        threads = this.sentThreads(input.ref, preview);
        const plan: ReplyOutlinePlan = { paragraphs: preview.paragraphs, fileMark,
          threads: threads.map(({ threadId }, index) => ({ threadId, ...preview.comments[index]! })) };
        return replyOutlineDocx(plan);
      },
      register: (exportId) => saveSentThreads(this.db, exportId, fileMark, threads),
    });
  }

  listSentOutlines(bookId: string): SentOutline[] {
    const sent = sentOutlines(this.db, bookId);
    for (const { key } of sent) this.allow(key);
    return sent;
  }

  /** Which delivered outline of this Book the file is. Its name, its size and its wording decide nothing. */
  private deliveryOf({ bookId, exportId }: ReceiveReturnedInput, fileMarks: readonly string[]): SentOutline & { threads: readonly SentThread[] } {
    requireStore(fileMarks.length > 0, 'RETURN_NO_EVIDENCE',
      '文件里没有可回复版提纲的标识，AI7 不会猜测它回复的是哪一次。请取回从「可回复」版送出的文件，或在 Word 里阅读后自行记录。');
    requireStore(fileMarks.length === 1, 'RETURN_FILE_CONFLICT', '文件里混有几份提纲的标识。请让作者在送出的原文件里回复后再取回。');
    const sent = sentOutlineByMark(this.db, fileMarks[0]!);
    requireStore(sent, 'RETURN_FILE_UNKNOWN', '没有找到与这个文件对应的导出记录。请核对文件，或恢复当时的数据后再取回。');
    requireStore(sent.key.bookId === bookId, 'RETURN_WRONG_BOOK', '这是另一本书送出的提纲。请回到那本书再取回。');
    this.allow(sent.key);
    requireStore(exportId === undefined || exportId === sent.exportId, 'RETURN_WRONG_VERSION', '这个文件不是所选的那次送达。请改选对应的送达记录。');
    requireStore(sent.deliveredAt, 'RETURN_NOT_DELIVERED', '这份提纲还没有记录送达。请先核对并记录送达，再取回。');
    return { ...sent, threads: sent.threads! };
  }

  /** Reads one returned file. The path is main's native choice. Reading the same bytes again records nothing. */
  async receive(input: ReceiveReturnedInput, path: string): Promise<ReturnedFile> {
    let bytes: Uint8Array;
    try {
      const file = await stat(path);
      requireStore(file.isFile() && file.size > 0 && file.size <= MAX_ARCHIVE_BYTES, 'RETURN_FILE_INVALID', '请选择一份不超过 64 MB 的 DOCX 文件。');
      bytes = await readFile(path);
    } catch (error) {
      if (error instanceof StoreError) throw error;
      throw new StoreError('RETURN_FILE_UNREADABLE', '文件无法读取。请确认它没有被其他程序占用，再试一次。');
    }
    const document = readReturnedDocx(bytes);
    const digest = sha256(bytes);
    return transact(this.db, () => {
      const sent = this.deliveryOf(input, document.fileMarks);
      const find = () => savedReturns(this.db, sent.exportId).find((entry) => entry.sha256 === digest);
      const known = find();
      if (!known) {
        saveReturn(this.db, sent.exportId, { returnId: randomUUID(), sha256: digest, bytes: bytes.byteLength, receivedAt: new Date().toISOString(),
          ...readReplies(document, sent.exportId, sent.threads) });
      }
      const { replies, ...file } = known ?? find()!;
      const current = new Map(this.repliesOf(sent).map((reply) => [reply.replyId, reply]));
      return { ...file, exportId: sent.exportId, known: known !== undefined, replies: replies.map((reply) => current.get(reply.replyId)!) };
    });
  }

  /** The replies to one delivery, each once. A checked reading is never replaced by a later file in which it no longer checks out. */
  private repliesOf(sent: SentOutline): ReturnedReply[] {
    const threads = new Map((sent.threads ?? []).map((thread) => [thread.threadId, thread]));
    const unverified = new Set([...threads.values()].filter((thread) => thread.members.some(({ anchor }) => {
      const text = revisionBlockText(this.db, sent.key, anchor.blockId);
      return text === null || sliceGraphemes(text, anchor.fromGrapheme, anchor.toGrapheme) !== anchor.quote;
    })).map((thread) => thread.threadId));
    const readings = new Map<string, { reply: ReadReply; returnId: string; claim: SavedClaim | null }>();
    for (const { returnId, replies } of savedReturns(this.db, sent.exportId)) {
      for (const reply of replies) {
        const held = readings.get(reply.replyId);
        const claim = held ? held.claim : latestClaim(this.db, reply.replyId);
        // A confirmation keeps the file the editor saw.
        if (!held || (held.claim?.source ? held.claim.returnId === returnId : held.reply.problems.length > 0 || !reply.problems.length)) {
          readings.set(reply.replyId, { reply, returnId, claim });
        }
      }
    }
    const claimed = [...readings.values()].filter(({ claim }) => claim?.source);
    return [...readings.values()].map(({ reply, returnId, claim }) => {
      const codes = [...reply.problems, ...(reply.threadId && unverified.has(reply.threadId) ? ['passage-unverified' as const] : [])];
      const source = claim?.source ?? null;
      return {
        ...reply, exportId: sent.exportId, returnId, source, revision: claim?.revision ?? 0,
        state: codes.length ? 'held' : source ? 'claimed' : 'unidentified',
        problems: codes.map((code) => ({ code, message: PROBLEMS[code][0], next: PROBLEMS[code][1] })),
        repeats: claimed.filter(({ reply: other }) => other.replyId !== reply.replyId && other.threadId !== null &&
          other.threadId === reply.threadId && other.body === reply.body).map(({ reply: other }) => other.replyId),
      };
    });
  }

  listReplies({ bookId, exportId }: { bookId: string; exportId?: string }): ReturnedReply[] {
    return this.listSentOutlines(bookId).filter((sent) => exportId === undefined || sent.exportId === exportId).flatMap((sent) => this.repliesOf(sent));
  }

  private find(bookId: string, replyId: string): { sent: SentOutline; reply: ReturnedReply } {
    for (const sent of this.listSentOutlines(bookId)) {
      const reply = this.repliesOf(sent).find((entry) => entry.replyId === replyId);
      if (reply) return { sent, reply };
    }
    throw new StoreError('RETURN_REPLY_MISSING', '本书没有这条回复，请重新打开往来记录。');
  }

  /** The editor says who wrote a checked reply, corrects that, or takes it back. It says nothing about agreement. */
  confirmReply({ bookId, replyId, source, revision, distinct }: ConfirmReplyInput): ReturnedReply {
    return transact(this.db, () => {
      const { reply } = this.find(bookId, replyId);
      requireStore(source === null || source.kind === 'author' || (source.kind === 'other' && typeof source.label === 'string' &&
        source.label.isWellFormed() && source.label.trim().length > 0 && source.label.length <= 200),
      'RETURN_SOURCE_INVALID', '请确认回复来自作者，或写明是谁。');
      const chosen: ReplySource | null = source?.kind === 'other' ? { kind: 'other', label: source.label.trim() } : source && { kind: 'author' };
      if (sameSource(reply.source, chosen)) return reply;
      requireStore(reply.revision === revision, 'RETURN_REPLY_CONFLICT', '这条回复的来源已在别处更改，未覆盖。请重新打开并核对。');
      if (chosen) {
        requireStore(reply.state !== 'held', 'RETURN_REPLY_HELD', reply.problems.map(({ message }) => message).join('') + (reply.problems[0]?.next ?? ''));
        requireStore(reply.source || distinct === true || !reply.repeats.length, 'RETURN_REPLY_REPEATED',
          '同一处已认领过一条文字相同的回复。请核对是否为同一条；确是另一条时再认领。');
      }
      saveClaim(this.db, replyId, { revision: revision + 1, returnId: reply.returnId, source: chosen });
      return this.find(bookId, replyId).reply;
    });
  }

  /** The one entry for the Author Agreement Record: a reply that checks out now and whose writer the editor confirmed. */
  claimedReply({ bookId, replyId }: { bookId: string; replyId: string }): ClaimedReply {
    const { sent: { threads, ...delivery }, reply } = this.find(bookId, replyId);
    const thread = threads?.find((entry) => entry.threadId === reply.threadId);
    requireStore(reply.state === 'claimed' && thread, 'RETURN_REPLY_UNCLAIMED', '这条回复还没有认领，请先核对并确认来源。');
    return { reply, thread, delivery };
  }
}
