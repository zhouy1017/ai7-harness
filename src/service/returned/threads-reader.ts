import { posix } from 'node:path';
import { Unzip, UnzipInflate, UnzipPassThrough } from 'fflate';
import { SaxesParser, type SaxesTagNS } from 'saxes';
import { compileWordTrackedDocxBytes } from '../docx.js';
import { MAX_COMMENT_PART_BYTES, MAX_IMPORTED_MARKS } from '../docx-marks.js';
import { canonicalRecord } from '../analysis/canonical.js';
import { REPLY_PROMPT, type ReplyProblemCode, type SentThread } from '../../shared/protocol/returned-threads.js';
import { requireStore, StoreError } from '../store-records.js';
import { threadBookmark } from './threads-docx.js';

/** What one returned file says. Nothing here trusts a name, a comment number or equal wording as a link. */
export interface ReadReply {
  replyId: string;
  threadId: string | null;
  parentId: string | null;
  authorLabel: string | null;
  writtenAt: string | null;
  body: string;
  incomplete: boolean;
  problems: ReplyProblemCode[];
}

interface Paragraph { from: number; text: string }
interface Range { from: number; to: number }
interface Comment {
  rawId: string; author: string | null; date: string | null; body: string; incomplete: boolean;
  paraId: string | null; parentParaId: string | null; repeated: boolean;
}
export interface ReturnedDocument {
  fileMarks: string[];
  paragraphs: Paragraph[];
  bookmarks: Map<string, Range[]>;
  anchors: Map<string, Range[]>;
  comments: Comment[];
}

const MAX_DEPTH = 128;
const MAX_RELATIONSHIP_BYTES = 1024 * 1024;
const WORD = new Set(['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'http://purl.oclc.org/ooxml/wordprocessingml/main']);
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const W15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
const COMPATIBILITY = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
/** Text these carry is not in the words as they were sent: a tracked insertion, or the other copy of the same content. */
const INSERTED = new Set(['ins', 'moveTo']);
const UNSHOWN = new Set(['drawing', 'pict', 'object', 'altChunk', 'oMath']);
const CHARACTERS: Readonly<Record<string, string>> = { tab: '\t', br: '\n', cr: '\n', noBreakHyphen: '‑', softHyphen: '­' };

function requirePackage(condition: unknown): asserts condition {
  requireStore(condition, 'RETURN_FILE_INVALID', '这个文件损坏，或不是可以安全读取的 DOCX。请让作者用 Word 另存一份 DOCX 后再取回。');
}

function scan(xml: string, handlers: { open(tag: SaxesTagNS, path: readonly SaxesTagNS[]): void; text?(text: string): void; close?(tag: SaxesTagNS): void }): void {
  const parser = new SaxesParser({ xmlns: true });
  const path: SaxesTagNS[] = [];
  parser.on('doctype', () => requirePackage(false));
  parser.on('processinginstruction', () => requirePackage(false));
  parser.on('opentag', (tag) => {
    requirePackage(path.length < MAX_DEPTH);
    handlers.open(tag, path);
    path.push(tag);
  });
  if (handlers.text) {
    parser.on('text', handlers.text);
    parser.on('cdata', handlers.text);
  }
  parser.on('closetag', (tag) => {
    path.pop();
    handlers.close?.(tag);
  });
  parser.write(xml).close();
}

const attribute = (tag: SaxesTagNS, local: string, uris: { has(uri: string): boolean } = WORD): string | null =>
  Object.values(tag.attributes).find((entry) => entry.local === local && uris.has(entry.uri))?.value ?? null;

/** The same streaming reader as the bounded intake, over bytes that intake has already accepted. */
function partsOf(bytes: Uint8Array, limits: Readonly<Record<string, number>>): Map<string, string> {
  const parts = new Map<string, string>();
  let failure: unknown;
  const unzip = new Unzip((file) => {
    const limit = limits[file.name];
    if (limit === undefined) return;
    const chunks: Uint8Array[] = [];
    let size = 0;
    file.ondata = (error, chunk, final) => {
      if (failure) return;
      if (error) { failure = error; return; }
      size += chunk.byteLength;
      if (size > limit) { failure = new Error('part too large'); return; }
      chunks.push(chunk);
      if (!final) return;
      try {
        parts.set(file.name, new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
      } catch (cause) { failure = cause; }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  unzip.register(UnzipPassThrough);
  for (let offset = 0; offset < bytes.byteLength; offset += 64 * 1024) unzip.push(bytes.subarray(offset, offset + 64 * 1024), false);
  unzip.push(new Uint8Array(0), true);
  requirePackage(!failure);
  return parts;
}

/** The package must name this part exactly once, inside itself, whenever it carries the part. */
function requireRelationship(parts: ReadonlyMap<string, string>, source: string, base: string, kind: string, target: string): void {
  const found: string[] = [];
  const xml = parts.get(source);
  if (xml !== undefined) scan(xml, { open: (tag) => {
    const value = (name: string): string => Object.values(tag.attributes).find((entry) => entry.local === name)?.value ?? '';
    if (tag.local !== 'Relationship' || !value('Type').endsWith('/' + kind)) return;
    requirePackage(value('TargetMode') !== 'External');
    found.push(value('Target').startsWith('/') ? posix.normalize(value('Target').slice(1)) : posix.join(base, value('Target')));
  } });
  requirePackage(parts.has(target) ? found.length === 1 && found[0] === target : found.length === 0);
}

/** The words as sent: what the author deleted under tracking is still there, what the author inserted under tracking is not. */
function readBody(xml: string): Pick<ReturnedDocument, 'fileMarks' | 'paragraphs' | 'bookmarks' | 'anchors'> {
  const paragraphs: Paragraph[] = [];
  const bookmarks = new Map<string, Range[]>();
  const anchors = new Map<string, Range[]>();
  const open = { bookmark: new Map<string, Range>(), comment: new Map<string, Range>() };
  let paragraph: Paragraph | null = null;
  let outside = 0;
  let inserted = 0;
  let words = 0;
  let at = 0;
  const write = (text: string): void => {
    if (!paragraph || outside || inserted) return;
    paragraph.text += text;
    at += text.length;
  };
  const skipped = (tag: SaxesTagNS): boolean => (WORD.has(tag.uri) && tag.local === 'txbxContent') || (tag.uri === COMPATIBILITY && tag.local === 'Fallback');
  const isText = (tag: SaxesTagNS): boolean => WORD.has(tag.uri) && (tag.local === 't' || tag.local === 'delText');
  const start = (from: Map<string, Range>, into: Map<string, Range[]>, id: string, name: string): void => {
    const range = { from: at, to: -1 };
    requirePackage(!from.has(id));
    from.set(id, range);
    into.set(name, [...(into.get(name) ?? []), range]);
  };
  scan(xml, {
    open(tag) {
      if (skipped(tag)) outside += 1;
      if (outside || !WORD.has(tag.uri)) return;
      if (tag.local === 'p') paragraphs.push(paragraph = { from: at, text: '' });
      else if (INSERTED.has(tag.local)) inserted += 1;
      else if (isText(tag)) words += 1;
      else if (tag.local in CHARACTERS) write(CHARACTERS[tag.local]!);
      else if (tag.local === 'bookmarkStart') {
        const name = attribute(tag, 'name') ?? '';
        if (/^_[fr][0-9a-f]{32}$/u.test(name)) start(open.bookmark, bookmarks, attribute(tag, 'id') ?? '', name);
      } else if (tag.local === 'commentRangeStart') {
        const id = attribute(tag, 'id') ?? '';
        start(open.comment, anchors, id, id);
      } else if (tag.local === 'bookmarkEnd' || tag.local === 'commentRangeEnd') {
        const ranges = open[tag.local === 'bookmarkEnd' ? 'bookmark' : 'comment'];
        const id = attribute(tag, 'id') ?? '';
        const range = ranges.get(id);
        if (range) range.to = at;
        ranges.delete(id);
      }
    },
    text: (text) => { if (words) write(text); },
    close(tag) {
      if (skipped(tag)) outside -= 1;
      else if (!outside && WORD.has(tag.uri)) {
        if (tag.local === 'p') paragraph = null;
        else if (INSERTED.has(tag.local)) inserted -= 1;
        else if (isText(tag)) words -= 1;
      }
    },
  });
  return { fileMarks: [...bookmarks.keys()].filter((name) => name.startsWith('_f')).map((name) => name.slice(2)), paragraphs, bookmarks, anchors };
}

function readComments(xml: string | undefined, extended: string | undefined): Comment[] {
  const comments: Comment[] = [];
  if (xml === undefined) return comments;
  let comment: Comment | null = null;
  let lines: string[] = [];
  let words = 0;
  let fallback = 0;
  const write = (text: string): void => { if (lines.length) lines[lines.length - 1] += text; };
  scan(xml, {
    open(tag) {
      if (tag.uri === COMPATIBILITY && tag.local === 'Fallback') fallback += 1;
      if (fallback) return;
      if (comment && UNSHOWN.has(tag.local)) comment.incomplete = true;
      if (!WORD.has(tag.uri)) return;
      if (tag.local === 'comment') {
        requirePackage(!comment && comments.length < MAX_IMPORTED_MARKS);
        lines = [];
        comments.push(comment = { rawId: attribute(tag, 'id') ?? '', author: attribute(tag, 'author'), date: attribute(tag, 'date'), body: '',
          incomplete: false, paraId: null, parentParaId: null, repeated: false });
      } else if (comment && tag.local === 'p') {
        lines.push('');
        // The last paragraph's identity is the one a thread names.
        comment.paraId = attribute(tag, 'paraId', new Set([W14]));
      } else if (tag.local === 't') words += 1;
      else if (tag.local in CHARACTERS) write(CHARACTERS[tag.local]!);
    },
    text: (text) => { if (words && !fallback) write(text); },
    close(tag) {
      if (tag.uri === COMPATIBILITY && tag.local === 'Fallback') fallback -= 1;
      else if (!fallback && WORD.has(tag.uri)) {
        if (tag.local === 't') words -= 1;
        else if (tag.local === 'comment') {
          comment!.body = lines.join('\n').trim();
          comment = null;
        }
      }
    },
  });
  const named = (key: 'rawId' | 'paraId'): Map<string, Comment[]> => {
    const groups = new Map<string, Comment[]>();
    for (const entry of comments) if (entry[key]) groups.set(entry[key], [...(groups.get(entry[key]) ?? []), entry]);
    for (const group of groups.values()) if (group.length > 1) for (const entry of group) entry.repeated = true;
    return groups;
  };
  named('rawId');
  const byParagraph = named('paraId');
  const linked = new Set<string>();
  if (extended !== undefined) scan(extended, { open(tag) {
    if (tag.uri !== W15 || tag.local !== 'commentEx') return;
    const uris = new Set([W15]);
    const paraId = attribute(tag, 'paraId', uris) ?? '';
    for (const entry of byParagraph.get(paraId) ?? []) {
      if (linked.has(paraId)) entry.repeated = true;
      entry.parentParaId = attribute(tag, 'paraIdParent', uris);
    }
    linked.add(paraId);
  } });
  return comments;
}

/** Refuses an unsafe or broken package as the manuscript intake does, then reads the marks and comments from it. */
export function readReturnedDocx(bytes: Uint8Array): ReturnedDocument {
  try {
    compileWordTrackedDocxBytes(bytes);
    const parts = partsOf(bytes, { 'word/document.xml': 64 * 1024 * 1024, 'word/comments.xml': MAX_COMMENT_PART_BYTES,
      'word/commentsExtended.xml': MAX_COMMENT_PART_BYTES, 'word/_rels/document.xml.rels': MAX_RELATIONSHIP_BYTES, '_rels/.rels': MAX_RELATIONSHIP_BYTES });
    requireRelationship(parts, '_rels/.rels', '', 'officeDocument', 'word/document.xml');
    requireRelationship(parts, 'word/_rels/document.xml.rels', 'word', 'comments', 'word/comments.xml');
    requireRelationship(parts, 'word/_rels/document.xml.rels', 'word', 'commentsExtended', 'word/commentsExtended.xml');
    return { ...readBody(parts.get('word/document.xml')!), comments: readComments(parts.get('word/comments.xml'), parts.get('word/commentsExtended.xml')) };
  } catch (error) {
    if (error instanceof StoreError) throw error;
    requirePackage(false);
  }
}

const same = (left: Range, right: Range): boolean => left.from === right.from && left.to === right.to;
const filled = (texts: readonly string[]): string[] => texts.filter((text) => text.trim().length > 0);

/** The words under one range, and the nearest words on each side of it. Blank paragraphs the author added change nothing. */
function surroundings({ paragraphs }: ReturnedDocument, { from, to }: Range): { words: string[]; before: string | null; after: string | null } {
  const part = (start: number, end: number): string[] => filled(paragraphs.map((paragraph) =>
    paragraph.text.slice(Math.max(0, start - paragraph.from), Math.max(0, end - paragraph.from))));
  return { words: part(from, to), before: part(0, from).at(-1) ?? null, after: part(to, Infinity)[0] ?? null };
}

function threadProblems(document: ReturnedDocument, thread: SentThread, ranges: readonly Range[], roots: readonly Comment[]): ReplyProblemCode[] {
  if (ranges.length > 1 || roots.length > 1) return ['thread-copied'];
  const found = surroundings(document, ranges[0]!);
  const problems: ReplyProblemCode[] = [];
  if (JSON.stringify(found.words) !== JSON.stringify(filled(thread.words))) problems.push('words-changed');
  if (found.before !== thread.before || (thread.after !== null && found.after !== thread.after)) problems.push('context-changed');
  return problems;
}

/** Links each comment of the file to a sent exchange, or says why it cannot be linked. No comment by anyone is dropped. */
export function readReplies(document: ReturnedDocument, exportId: string, threads: readonly SentThread[]): { replies: ReadReply[]; missingThreadIds: string[] } {
  const { comments, anchors, bookmarks } = document;
  const byParagraph = new Map(comments.filter((comment) => comment.paraId !== null).map((comment) => [comment.paraId!, comment]));
  const standing = new Map<Comment, { thread: SentThread; range: Range; problems: ReplyProblemCode[] }>();
  const missingThreadIds: string[] = [];
  for (const thread of threads) {
    const ranges = bookmarks.get(threadBookmark(thread.threadId)) ?? [];
    const roots = comments.filter((comment) => {
      const own = anchors.get(comment.rawId) ?? [];
      return comment.parentParaId === null && !comment.repeated && comment.body === REPLY_PROMPT && own.length === 1 && ranges.some((range) => same(range, own[0]!));
    });
    if (!roots.length) { missingThreadIds.push(thread.threadId); continue; }
    const problems = threadProblems(document, thread, ranges, roots);
    for (const root of roots) standing.set(root, { thread, range: anchors.get(root.rawId)![0]!, problems });
  }
  const drafts = comments.filter((comment) => !standing.has(comment) && (comment.parentParaId !== null || comment.body !== REPLY_PROMPT)).map((comment) => {
    const problems = new Set<ReplyProblemCode>();
    const ancestors: Comment[] = [];
    const seen = new Set([comment]);
    let root = comment;
    while (root.parentParaId !== null) {
      const parent = byParagraph.get(root.parentParaId);
      if (!parent) { problems.add('parent-missing'); break; }
      if (seen.has(parent)) { problems.add('parent-loop'); break; }
      if (parent.repeated) problems.add('identity-repeated');
      seen.add(parent);
      ancestors.push(root = parent);
    }
    if (comment.repeated) problems.add('identity-repeated');
    // An uncertain chain names no exchange at all, not its likeliest one.
    const link = problems.size ? undefined : standing.get(root);
    if (comment.parentParaId === null) problems.add('not-a-reply');
    else if (!link && !problems.size) problems.add('thread-altered');
    for (const problem of link?.problems ?? []) problems.add(problem);
    const own = anchors.get(comment.rawId) ?? [];
    if (link && (own.length !== 1 || !same(own[0]!, link.range))) problems.add('misplaced');
    if (!comment.body && !comment.incomplete) problems.add('empty');
    const identity = (entry: Comment) => [entry.author, entry.date, entry.body];
    return { comment, problems: [...problems], threadId: link?.thread.threadId ?? null,
      parent: ancestors[0] && !standing.has(ancestors[0]) ? ancestors[0] : null,
      base: canonicalRecord({ schema: 'ai7.returned-reply/1', exportId, threadId: link?.thread.threadId ?? null, reply: identity(comment) }).digest,
      // Only orders replies that are otherwise the same, so that reordering the file cannot swap them.
      ancestry: canonicalRecord(ancestors.map(identity)).digest };
  });
  const groups = new Map<string, typeof drafts>();
  for (const draft of drafts) groups.set(draft.base, [...(groups.get(draft.base) ?? []), draft]);
  const ids = new Map<Comment, string>();
  for (const [base, group] of groups) {
    [...group].sort((left, right) => (left.ancestry < right.ancestry ? -1 : left.ancestry > right.ancestry ? 1 : 0))
      .forEach((draft, index) => ids.set(draft.comment, canonicalRecord({ base, ordinal: index + 1 }).digest));
  }
  return { missingThreadIds, replies: drafts.map(({ comment, problems, threadId, parent }) => ({
    replyId: ids.get(comment)!, threadId, parentId: parent ? ids.get(parent) ?? null : null, authorLabel: comment.author, writtenAt: comment.date,
    body: comment.body, incomplete: comment.incomplete, problems,
  })) };
}
