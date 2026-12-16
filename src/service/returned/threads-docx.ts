import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { fixedArchiveTime } from '../../shared/archive-time.js';
import { REPLY_PROMPT } from '../../shared/protocol/returned-threads.js';
import { authorDocx } from '../author-outline.js';
import { EDITOR_AUTHOR_LABEL } from '../docx-export.js';
import { requireStore, StoreError } from '../store-records.js';

/**
 * The author outline with one comment on each discussion point, for the author to answer in Word. Its words are the ordinary
 * outline's, written and checked by that outline's own strict writer. This file adds fixed comment markup and random marks, and
 * nothing else; the ordinary check keeps refusing the result.
 */
export interface ReplyOutlinePlan {
  paragraphs: readonly string[];
  /** A random mark that names this one file, and one that names each exchange. They mean nothing outside this installation. */
  fileMark: string;
  threads: readonly { threadId: string; from: number; to: number }[];
}

/** Word keeps a bookmark through saving, while it renumbers comments and paragraphs. A leading underscore hides it in Word's list. */
export const fileBookmark = (mark: string): string => '_f' + mark;
export const threadBookmark = (mark: string): string => '_r' + mark;

const DOCUMENT = 'word/document.xml';
const RELATIONSHIPS = 'word/_rels/document.xml.rels';
const TYPES = '[Content_Types].xml';
const COMMENTS = 'word/comments.xml';
const COMMENTS_EXTENDED = 'word/commentsExtended.xml';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const W15 = 'http://schemas.microsoft.com/office/word/2012/wordml';

const bookmarkStart = (id: number, name: string): string => `<w:bookmarkStart w:id="${id}" w:name="${name}"/>`;
const bookmarkEnd = (id: number): string => `<w:bookmarkEnd w:id="${id}"/>`;
const paraId = (index: number): string => (0x10000001 + index).toString(16).toUpperCase();

/** Every part of the file, as text, from the plan alone. */
function partsOf({ paragraphs, fileMark, threads }: ReplyOutlinePlan): Record<string, string> {
  const marks = [fileMark, ...threads.map((thread) => thread.threadId)];
  let end = 1;
  requireStore(marks.every((mark) => /^[0-9a-f]{32}$/u.test(mark)) && new Set(marks).size === marks.length && threads.length > 0 &&
    threads.every(({ from, to }) => { const next = from === end && to > from; end = to; return next; }) && end === paragraphs.length,
  'REPLY_OUTLINE_INVALID', '提纲的批注位置无法核对，请重新预览。');
  const parts = Object.fromEntries(Object.entries(unzipSync(authorDocx(paragraphs))).map(([name, part]) => [name, strFromU8(part)]));
  const opening = new Map([[0, bookmarkStart(0, fileBookmark(fileMark))]]);
  const closing = new Map([[0, bookmarkEnd(0)]]);
  threads.forEach(({ threadId, from, to }, index) => {
    opening.set(from, bookmarkStart(index + 1, threadBookmark(threadId)) + `<w:commentRangeStart w:id="${index}"/>`);
    closing.set(to - 1, `<w:commentRangeEnd w:id="${index}"/>` + bookmarkEnd(index + 1) + `<w:r><w:commentReference w:id="${index}"/></w:r>`);
  });
  let written = 0;
  // The strict writer puts exactly one run in each paragraph and escapes every angle bracket in the words.
  parts[DOCUMENT] = parts[DOCUMENT]!.replace(/<w:r>.*?<\/w:r><\/w:p>/gsu, (run) => {
    const index = written++;
    return (opening.get(index) ?? '') + run.slice(0, -'</w:p>'.length) + (closing.get(index) ?? '') + '</w:p>';
  });
  requireStore(written === paragraphs.length, 'REPLY_OUTLINE_INVALID', '提纲的批注位置无法核对，请重新预览。');
  parts[COMMENTS] = `${XML}<w:comments xmlns:w="${W}" xmlns:w14="${W14}">` + threads.map((_, index) =>
    `<w:comment w:id="${index}" w:author="${EDITOR_AUTHOR_LABEL}" w:initials="编"><w:p w14:paraId="${paraId(index)}">` +
    `<w:r><w:annotationRef/></w:r><w:r><w:t xml:space="preserve">${REPLY_PROMPT}</w:t></w:r></w:p></w:comment>`).join('') + '</w:comments>';
  parts[COMMENTS_EXTENDED] = `${XML}<w15:commentsEx xmlns:w15="${W15}">` +
    threads.map((_, index) => `<w15:commentEx w15:paraId="${paraId(index)}" w15:done="0"/>`).join('') + '</w15:commentsEx>';
  parts[RELATIONSHIPS] = parts[RELATIONSHIPS]!.replace('</Relationships>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>' +
    '<Relationship Id="rId3" Type="http://schemas.microsoft.com/office/2011/relationships/commentsExtended" Target="commentsExtended.xml"/></Relationships>');
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
  parts[TYPES] = parts[TYPES]!.replace('</Types>', `<Override PartName="/word/comments.xml" ContentType="${type}comments+xml"/>` +
    `<Override PartName="/word/commentsExtended.xml" ContentType="${type}commentsExtended+xml"/></Types>`);
  return parts;
}

/** Compares every unpacked part with what the plan allows. A part, word, property or link beyond it is refused. */
export function verifyReplyOutline(bytes: Uint8Array, plan: ReplyOutlinePlan): void {
  const expected = partsOf(plan);
  try {
    let count = 0;
    const parts = unzipSync(bytes, { filter: () => { count += 1; return true; } });
    if (count !== Object.keys(expected).length) throw new Error();
    for (const [name, text] of Object.entries(expected)) {
      if (!parts[name] || !Buffer.from(text).equals(parts[name])) throw new Error();
    }
  } catch {
    throw new StoreError('DELIVERY_DOCX_INVALID', '文档损坏或与预览不符，未写入。请重新预览。');
  }
}

export function replyOutlineDocx(plan: ReplyOutlinePlan): Uint8Array {
  const parts = Object.fromEntries(Object.entries(partsOf(plan)).map(([name, text]) => [name, strToU8(text)]));
  const bytes = zipSync(parts, { level: 6, mtime: fixedArchiveTime() });
  verifyReplyOutline(bytes, plan);
  return bytes;
}
