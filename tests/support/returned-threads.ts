import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { vi } from 'vitest';
import type { DeliveryEnvironment } from '../../src/service/delivery-drafts.js';
import { freshBodyPackage } from '../../src/service/docx-export.js';
import { ManuscriptExportStore } from '../../src/service/manuscript-export.js';
import { EditorialStore } from '../../src/service/store.js';
import { fixedArchiveTime } from '../../src/shared/archive-time.js';
import type { DeliveryKey } from '../../src/shared/protocol/delivery-drafts.js';
import { REVIEW_LEDGER_READ_THROUGH, REVIEW_LEDGER_REQUIRED_SCANS, REVIEW_LEDGER_SCHEMA, type ReviewLedgerProjection } from '../../src/shared/protocol/review-ledger.js';
import { createServiceTestRoots, type ServiceTestRoots } from './temp-data-root.js';

/** What Word does to a sent outline when the author answers it, written part by part so a test can also do what Word never would. */
export interface AuthorReply {
  /** Index of the sent comment whose range the reply stands on. */
  at: number;
  body: string;
  author?: string;
  date?: string | null;
  /** Index of an earlier reply it answers; a string names a paragraph identity directly; null makes it a comment of its own. */
  parent?: number | string | null;
}

export const partsOf = (bytes: Uint8Array): Record<string, string> =>
  Object.fromEntries(Object.entries(unzipSync(bytes)).map(([name, part]) => [name, strFromU8(part)]));
export const packed = (parts: Readonly<Record<string, string>>): Uint8Array =>
  zipSync(Object.fromEntries(Object.entries(parts).map(([name, text]) => [name, strToU8(text)])), { mtime: fixedArchiveTime() });
export const edited = (bytes: Uint8Array, part: string, change: (xml: string) => string): Uint8Array => {
  const parts = partsOf(bytes);
  const before = parts[part]!;
  parts[part] = change(before);
  if (parts[part] === before) throw new Error('the edit changed nothing');
  return packed(parts);
};

export function answered(bytes: Uint8Array, replies: readonly AuthorReply[]): Uint8Array {
  const parts = partsOf(bytes);
  const roots = [...parts['word/comments.xml']!.matchAll(/w14:paraId="([0-9A-F]+)"/gu)].map((match) => match[1]!);
  const paraId = (index: number): string => (0x20000001 + index).toString(16).toUpperCase();
  let comments = '', threads = '', body = parts['word/document.xml']!;
  replies.forEach(({ at, body: text, author = '沈舟', date = '2026-12-01T09:30:00Z', parent }, index) => {
    const id = 100 + index;
    const parentId = parent === null ? null : typeof parent === 'number' ? paraId(parent) : parent ?? roots[at]!;
    comments += `<w:comment w:id="${id}" w:author="${author}"${date === null ? '' : ` w:date="${date}"`} w:initials="沈"><w:p w14:paraId="${paraId(index)}">` +
      `<w:r><w:annotationRef/></w:r>${text ? `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>` : ''}</w:p></w:comment>`;
    threads += `<w15:commentEx w15:paraId="${paraId(index)}"${parentId === null ? '' : ` w15:paraIdParent="${parentId}"`} w15:done="0"/>`;
    body = body.replace(`<w:commentRangeStart w:id="${at}"/>`, (found) => `${found}<w:commentRangeStart w:id="${id}"/>`)
      .replace(`<w:commentRangeEnd w:id="${at}"/>`, (found) => `${found}<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`);
  });
  parts['word/document.xml'] = body;
  parts['word/comments.xml'] = parts['word/comments.xml']!.replace('</w:comments>', () => comments + '</w:comments>');
  parts['word/commentsExtended.xml'] = parts['word/commentsExtended.xml']!.replace('</w15:commentsEx>', () => threads + '</w15:commentsEx>');
  return packed(parts);
}

/** Saved again elsewhere: every comment and paragraph number is new, and the comments are stored in the opposite order. */
export function renumbered(bytes: Uint8Array): Uint8Array {
  const parts = partsOf(bytes);
  const paraIds = (xml: string): string => xml.replace(/(paraId(?:Parent)?=")([0-9A-F]{8})"/gu, (_, name: string, id: string) =>
    `${name}${(0x7fffffff - Number.parseInt(id, 16)).toString(16).toUpperCase().padStart(8, '0')}"`);
  const ids = (xml: string): string => xml.replace(/(<w:comment(?:RangeStart|RangeEnd|Reference)? w:id=")(\d+)"/gu, (_, name: string, id: string) => `${name}${900 - Number(id)}"`);
  parts['word/document.xml'] = ids(parts['word/document.xml']!);
  parts['word/comments.xml'] = paraIds(ids(parts['word/comments.xml']!)).replace(/(<w:comments [^>]*>)(.*)(<\/w:comments>)/su, (_, open: string, all: string, close: string) =>
    open + all.match(/<w:comment .*?<\/w:comment>/gsu)!.reverse().join('') + close);
  parts['word/commentsExtended.xml'] = paraIds(parts['word/commentsExtended.xml']!);
  return packed(parts);
}

// ---- A real store with two Books, and a synthetic finished review of each -------------------------------------------------

const PASSAGES = ['花园', '湖面', '小径', '山坡'] as const;
/** Words of the review that no outward file may carry. */
export const CANARIES = /内部分析|风险暗记|未选条目|编辑部备注|私人理由|湖面|山坡|judgment|模型/u;

export interface ReplyBook { key: DeliveryKey; ledger: ReviewLedgerProjection }

async function importBook(store: EditorialStore, roots: ServiceTestRoots, title: string): Promise<ReplyBook> {
  const path = join(roots.inputRoot, `${title}.docx`);
  await writeFile(path, freshBodyPackage(title, [...PASSAGES, title].map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')));
  const staged = await store.stageSelectedManuscript(randomUUID(), path);
  const review = store.prepareNewBookReview(staged.draftId, staged.draftVersion, { kind: 'new-book', choiceId: 'new-book', confirmedTitle: title }, false);
  const commitId = randomUUID();
  const { bookId, manuscriptId, branchId } = await store.commitNewBookImport({ draftId: staged.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest!, commitId });
  await store.acknowledgeImportCompletion(commitId);
  const { blocks, revisionId } = store.getManuscriptWindow(manuscriptId, branchId, null);
  const key: DeliveryKey = { bookId, revisionId, runId: randomUUID(), view: 'outline', audience: 'author' };
  const judgment = (position: number, severity: 'must' | 'should', outwardWording: string): ReviewLedgerProjection['judgments'][number] => ({
    judgmentId: randomUUID(), judgmentKey: String(position), producer: 'read-through', standing: 'standing', standingReason: null, severity,
    claim: '讨论色彩（内部分析）', relies: [], memberIds: ['编辑部备注'], premises: null, counterexample: null, risk: '风险暗记', outwardWording, decision: null, recheck: [],
    primaryAnchors: [{ state: 'verbatim', blockId: blocks[position - 1]!.blockId, position, fromGrapheme: 0, toGrapheme: 2, text: PASSAGES[position - 1]!, quotation: { level: 'verbatim' } }],
    delivery: { eligible: true, reason: null },
  });
  return { key, ledger: {
    schema: REVIEW_LEDGER_SCHEMA, revision: 1, latestRevision: 1,
    key: { ledgerId: randomUUID(), primaryReviewRunId: key.runId, bookId, manuscriptId, manuscriptRevisionId: revisionId, manuscriptRevisionLabel: '第一稿', branchId },
    contributors: [{ reviewRunId: key.runId, runOrdinal: 1, scopeKind: 'whole', primary: true }],
    checks: [...REVIEW_LEDGER_REQUIRED_SCANS, REVIEW_LEDGER_READ_THROUGH].map((check) => ({ ...check, track: check.checkId === 'read-through' ? 'read-through' : 'scan', required: true,
      state: 'done-no-findings', reason: null, findingCount: 0, intervals: [], coverage: { blocks: 5, coveredBlocks: 5, graphemes: 12, coveredGraphemes: 12 }, contributors: [] })),
    chapters: [{ chapterBlockId: blocks[0]!.blockId, title: '第一章', level: 1, startPosition: 1, endPosition: 5, state: 'read', stateLabel: '已通读原文', blocks: 5, readBlocks: 5 }],
    members: [], judgments: [judgment(3, 'must', '这里保留原色吗？'), judgment(1, 'should', '花园是否留白？'), judgment(2, 'should', '未选条目')],
    complete: true, gaps: [], delivery: { deliverable: true, blockers: [], disclosures: [] }, freshness: { state: 'current', changedBlocks: 0, label: '当前稿' },
  } };
}

export class ReplyWorld {
  denied: Parameters<DeliveryEnvironment['allowed']>[1] | null = null;
  private constructor(readonly roots: ServiceTestRoots, public db: DatabaseSync, readonly books: readonly [ReplyBook, ReplyBook]) {}

  static async open(): Promise<ReplyWorld> {
    const roots = await createServiceTestRoots();
    const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    try {
      const books = [await importBook(store, roots, '合成甲'), await importBook(store, roots, '合成乙')] as const;
      store.markCleanShutdown();
      return new ReplyWorld(roots, new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite')), books);
    } finally { store.close(); }
  }

  /** A fresh connection to the same file: whatever is read next was really saved. */
  reopen(): void {
    this.db.close();
    this.db = new DatabaseSync(join(this.roots.dataRoot, 'store', 'ai7.sqlite'));
  }

  env(): DeliveryEnvironment {
    return {
      dataRoot: this.roots.dataRoot, allowed: (_, action) => this.denied !== action,
      readLedger: ({ runId }) => this.books.find(({ key }) => key.runId === runId)?.ledger ?? null,
      manuscriptExport: new ManuscriptExportStore(this.db, { dataRoot: this.roots.dataRoot, readObject: vi.fn(), checkpointOwner: {
        createManuscriptCheckpointWork: vi.fn(), advanceManuscriptCheckpointWork: vi.fn(), finalizeManuscriptCheckpointWork: vi.fn(), cancelManuscriptCheckpointWork: vi.fn() } }),
    };
  }

  async close(): Promise<void> {
    this.db.close();
    await this.roots.dispose();
  }
}
