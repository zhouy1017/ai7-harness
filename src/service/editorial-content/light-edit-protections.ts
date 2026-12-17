import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { validBookTerms } from '../../shared/protocol/deterministic.js';
import type { ConfirmedSpeaker, ContentException } from '../../shared/protocol/editorial-content.js';
import type { LightEditScope } from '../../shared/protocol/light-edit.js';
import { isRecord, sha256Hex } from '../analysis/canonical.js';
import { BookBriefs, pinnedBookBrief } from '../book-brief.js';
import { isManuscriptObjectKey } from '../manuscript-format.js';
import { readManuscriptSource, type SourceParagraph } from './manuscript-source.js';
import { readParagraphLayouts, type ParagraphLayout } from './paragraph-layout.js';

/** The part of K02's context that says what a batch must leave alone (Issues #1882, #1885). */
export interface LightEditProtections {
  readonly speakers: readonly ConfirmedSpeaker[];
  readonly exceptions: readonly ContentException[];
  /** Every paragraph only a person may judge: verse, special layout, and text whose layout cannot be established. */
  readonly verseBlockIds: readonly string[];
}
export type ManualReason = 'special-layout' | 'line-breaks' | 'short-lines' | 'regular-lines' | 'layout-unknown' | 'editor-note' | 'imported-note';
export type LightEditProtectionReading =
  | { readonly state: 'known'; readonly protections: LightEditProtections;
      /** The authorized local check whose 人名 rows name the speakers; null when the editor has confirmed nobody. */
      readonly speakersFrom: string | null;
      readonly manual: readonly { readonly blockId: string; readonly reason: ManualReason }[] }
  | { readonly state: 'unknown'; readonly code: 'SCOPE_STALE' | 'SOURCE_UNREADABLE' | 'SOURCE_NOT_CHECKED' | 'STYLE_SCOPE_UNCLEAR' | 'RECORD_DAMAGED'; readonly message: string };

class Unknown extends Error {
  constructor(readonly code: Extract<LightEditProtectionReading, { state: 'unknown' }>['code'], message: string) { super(message); }
}

/**
 * For `ports.protections` of 轻改: read-only and synchronous. Null means the whole Book's protection is not established.
 *
 * Call it once before taking the write lock: that call reads and checks the imported original. A call inside the transaction
 * uses that reading after looking at the same file again, and reads everything that can change (the Book's people, notes, brief,
 * text and position) anew.
 */
export function lightEditProtections(db: DatabaseSync, scope: LightEditScope): LightEditProtections | null {
  const reading = readLightEditProtections(db, scope);
  return reading.state === 'known' ? reading.protections : null;
}

/** The same reading with where each part came from, or why there is none. */
export function readLightEditProtections(db: DatabaseSync, scope: LightEditScope): LightEditProtectionReading {
  try {
    requireCurrentScope(db, scope);
    requireClearStyle(db, scope);
    const { speakers, speakersFrom } = confirmedSpeakers(db, scope.bookId);
    const paragraphs = readManuscriptSource(db, scope.branchId).paragraphs;
    const manual = new Map<string, ManualReason>(paragraphReasons(paragraphs, layoutsOf(db, scope, paragraphs)));
    const exceptions = notedPlaces(db, scope.branchId, manual);
    return { state: 'known', speakersFrom, protections: { speakers, exceptions, verseBlockIds: [...manual.keys()] }, manual: [...manual].map(([blockId, reason]) => ({ blockId, reason })) };
  } catch (error) {
    if (error instanceof Unknown) return { state: 'unknown', code: error.code, message: error.message };
    throw error;
  }
}

function requireCurrentScope(db: DatabaseSync, scope: LightEditScope): void {
  const current = db.prepare(`SELECT 1 FROM review_runs r
    JOIN manuscripts m ON m.manuscript_id = r.manuscript_id AND m.book_id = r.book_id AND m.role = 'primary'
    JOIN branch_working_state w ON w.branch_id = r.branch_id AND w.manuscript_id = r.manuscript_id
    WHERE r.review_run_id = ? AND r.book_id = ? AND r.manuscript_id = ? AND r.branch_id = ? AND r.manuscript_revision_id = ?
      AND w.base_revision_id = r.manuscript_revision_id AND w.journal_sequence = r.journal_sequence AND w.working_digest = r.working_digest`)
    .get(scope.reviewRunId, scope.bookId, scope.manuscriptId, scope.branchId, scope.revisionId);
  if (current === undefined) throw new Unknown('SCOPE_STALE', '这次审阅与本书当前稿次不符，保护范围需要重新核对。');
}

/** 作者风格禁区 is the editor's own sentence. Only one whose every part speaks of dialogue is settled, because K02 never edits speech. */
const DIALOGUE_ONLY = /^(?:请)?(?:保留|保护|尊重|不改|不动)?(?:所有|全部)?(?:人物|角色)?的?(?:方言|口语|口头禅|土话)?的?(?:对白|对话|人物话语)(?:中的|里的)?(?:方言|口语|口头禅|土话)?(?:原样|原貌)?$/u;

/** Whether an editor's 作者风格禁区 names dialogue and nothing else, so a program can tell the places it protects. */
export function protectsDialogueOnly(text: string): boolean {
  const parts = text.split(/[，,、；;。]|以及|和|与|及/u).map((part) => part.trim()).filter((part) => part !== '');
  return parts.length > 0 && parts.every((part) => DIALOGUE_ONLY.test(part));
}

function requireClearStyle(db: DatabaseSync, scope: LightEditScope): void {
  let written: (string | null | undefined)[];
  // What the review was started under and what the Book's brief says now both hold.
  try { written = [new BookBriefs(db).current(scope.bookId).fields.protectedStyle, pinnedBookBrief(db, scope.reviewRunId)?.fields.protectedStyle]; }
  catch (error) { throw damaged(error, '本书编辑简报的记录无法核对，保护范围不明。'); }
  const unclear = written.find((text) => text != null && text.trim() !== '' && !protectsDialogueOnly(text));
  if (unclear != null) throw new Unknown('STYLE_SCOPE_UNCLEAR', `本书编辑简报写明“${unclear}”，程序不能确定保护哪些段落，请逐处核对。`);
}

/** A record whose own owner refuses it is unknown protection; any other failure is a fault and is not hidden. */
function damaged(error: unknown, message: string): unknown {
  return error instanceof SyntaxError || error instanceof Error && 'code' in error && typeof error.code === 'string' && error.code.endsWith('_INVALID') ? new Unknown('RECORD_DAMAGED', message) : error;
}

/**
 * The people of the story the editor confirmed: the 人名 rows of this Book's own word list, as the newest local check the editor
 * started kept them. An author, a responsible editor, a name the analysis or the read-through found is none of them.
 */
function confirmedSpeakers(db: DatabaseSync, bookId: string): { speakers: ConfirmedSpeaker[]; speakersFrom: string | null } {
  const row = db.prepare(`SELECT r.review_run_id AS id, r.canonical_json AS json, r.sha256 AS digest FROM review_runs r
    JOIN review_run_authorizations a ON a.review_run_id = r.review_run_id
    WHERE r.book_id = ? AND json_type(r.canonical_json, '$.localPlan.options.tables') = 'object' ORDER BY r.ordinal DESC LIMIT 1`).get(bookId) as { id: string; json: string; digest: string } | undefined;
  if (row === undefined) return { speakers: [], speakersFrom: null };
  const terms = sha256Hex(row.json) === row.digest ? (JSON.parse(row.json) as { localPlan: { options: { tables: { bookTerms: unknown } } } }).localPlan.options.tables.bookTerms : null;
  if (!validBookTerms(terms)) throw new Unknown('RECORD_DAMAGED', '本书词表的记录无法核对，保护范围不明。');
  const speakers = terms.filter((term) => term.kind === 'person').map((term) => ({ name: term.preferred, aliases: term.variants }));
  return { speakers, speakersFrom: speakers.length === 0 ? null : row.id };
}

const VERSE_NOTE = /诗|词牌|歌词|唱词|韵文|对联|楹联|碑文|铭文|版式|排版|分行|分栏/u;
const KEEP_NOTE = /保留|保持|勿改|别改|不改|不要改|不动|原样|原貌|有意/u;

/** The editor's own notes on the manuscript. One that keeps an exact place protects that place; one about verse, its paragraph. */
function notedPlaces(db: DatabaseSync, branchId: string, manual: Map<string, ManualReason>): ContentException[] {
  const notes = db.prepare(`SELECT mark_id AS id, block_id AS blockId, source_kind AS source, body, anchor_state AS anchor, from_grapheme AS fromGrapheme, to_grapheme AS toGrapheme
    FROM editorial_marks WHERE branch_id = ? AND kind IN ('annotation', 'editor-note') AND source_kind IN ('editor', 'imported-author') AND status IN ('open', 'resolved')
    ORDER BY created_at, mark_id`).all(branchId) as unknown as { id: string; blockId: string; source: 'editor' | 'imported-author'; body: string; anchor: string; fromGrapheme: number; toGrapheme: number }[];
  return notes.flatMap((note): ContentException[] => {
    const keeps = KEEP_NOTE.test(note.body);
    // A comment the file brought is somebody's word, not the editor's decision: it asks for a look and confirms nothing.
    const exact = note.source === 'editor' && note.anchor === 'exact' && note.toGrapheme > note.fromGrapheme;
    if ((VERSE_NOTE.test(note.body) || keeps && !exact) && !manual.has(note.blockId)) manual.set(note.blockId, note.source === 'editor' ? 'editor-note' : 'imported-note');
    return keeps && exact ? [{ exceptionId: `mark:${note.id}`, ruleId: null, literal: null, range: { blockId: note.blockId, fromGrapheme: note.fromGrapheme, toGrapheme: note.toGrapheme }, speaker: null }] : [];
  });
}

const SHORT_LINE = 16;
const han = (text: string): number => [...text].filter((char) => /\p{Script=Han}/u.test(char)).length;
/** Clauses of one length, as a couplet or a regular poem has them: two of five or seven characters, or four of four or six. */
const isMetred = (text: string): boolean => {
  const lengths = text.split(/[，。！？；\s]+/u).map(han).filter((length) => length > 0);
  return lengths.every((length) => length === lengths[0]) && ([5, 7].includes(lengths[0]!) && lengths.length >= 2 || [4, 6].includes(lengths[0]!) && lengths.length >= 4);
};
/** A paragraph that by its own words is running prose: one line, long enough, ended by a full stop. */
const isProse = (paragraph: SourceParagraph): boolean => paragraph.graphemes.length >= 24 && /[。！？][”」』）]?$/u.test(paragraph.text);

function* paragraphReasons(paragraphs: readonly SourceParagraph[], layouts: ReadonlyMap<string, ParagraphLayout>): Generator<readonly [string, ManualReason]> {
  const short = (at: number): boolean => { const item = paragraphs[at]; return item?.kind === 'paragraph' && item.graphemes.length <= SHORT_LINE; };
  for (const [at, paragraph] of paragraphs.entries()) {
    if (paragraph.kind !== 'paragraph') continue;
    const layout = layouts.get(paragraph.blockId) ?? 'unknown';
    let from = at; while (short(from - 1)) from--;
    let to = at; while (short(to + 1)) to++;
    const paired = [at - 1, at + 1].some((next) => short(next) && han(paragraphs[next]!.text) === han(paragraph.text));
    const reason: ManualReason | null = layout === 'special' ? 'special-layout' : paragraph.text.includes('\n') ? 'line-breaks'
      : short(at) && (to - from >= 2 || paired) ? 'short-lines' : isMetred(paragraph.text) ? 'regular-lines' : layout === 'unknown' && !isProse(paragraph) ? 'layout-unknown' : null;
    if (reason !== null) yield [paragraph.blockId, reason];
  }
}

interface SourceRow { readonly id: string; readonly original: string; readonly working: string | null; readonly converter: string | null; readonly format: string }
const UNREADABLE = '读不出这一稿导入时的 Word 原件，不能确认哪些段落是诗行或特殊版式。';

/** Each paragraph's layout in the Word file it was imported from. A paragraph without that link is simply absent here. */
function layoutsOf(db: DatabaseSync, scope: LightEditScope, paragraphs: readonly SourceParagraph[]): ReadonlyMap<string, ParagraphLayout> {
  const source = db.prepare(`SELECT s.source_version_id AS id, s.object_digest AS original, s.working_object_digest AS working, s.converter_identity AS converter, s.format
    FROM manuscript_revisions r JOIN source_versions s ON s.source_version_id = r.source_version_id WHERE r.revision_id = ?`).get(scope.revisionId) as unknown as SourceRow | undefined;
  if (source === undefined) throw new Unknown('SOURCE_UNREADABLE', '找不到这一稿的导入来源，保护范围不明。');
  // A converted file kept its words and not how they were set, so no paragraph of it has a layout on record.
  if (source.format !== 'DOCX' || source.converter !== null) return new Map();
  const layouts = originalLayouts(db, source.original);
  const placed = db.prepare(`WITH RECURSIVE ancestors(revision_id, parent_revision_id, depth) AS (
      SELECT revision_id, parent_revision_id, 0 FROM manuscript_revisions WHERE revision_id = ?
      UNION ALL SELECT r.revision_id, r.parent_revision_id, a.depth + 1 FROM manuscript_revisions r JOIN ancestors a ON r.revision_id = a.parent_revision_id
        WHERE r.source_version_id = ? AND a.depth < 100000),
    nearest AS (SELECT a.revision_id FROM ancestors a WHERE EXISTS(SELECT 1 FROM manuscript_block_sources x WHERE x.revision_id = a.revision_id)
      OR EXISTS(SELECT 1 FROM word_manuscript_source_segments w WHERE w.revision_id = a.revision_id) ORDER BY a.depth LIMIT 1)
    SELECT s.block_id AS blockId, s.source_paragraph_index AS paragraph, s.source_part AS part FROM manuscript_block_sources s
      WHERE s.revision_id = (SELECT revision_id FROM nearest) AND s.source_version_id = ?
    UNION ALL SELECT w.block_id, CAST(json_extract(w.canonical_json, '$.fragment.paragraphIndex') AS INTEGER),
        CASE json_extract(w.canonical_json, '$.fragment.part') WHEN 'word/document.xml' THEN 'body' ELSE 'other' END
      FROM word_manuscript_source_segments w WHERE w.revision_id = (SELECT revision_id FROM nearest) AND w.source_version_id = ?`)
    .all(scope.revisionId, source.id, source.id, source.id) as unknown as { blockId: string; paragraph: number; part: string }[];
  const found = new Map<string, ParagraphLayout[]>();
  for (const { blockId, paragraph, part } of placed) found.set(blockId, [...(found.get(blockId) ?? []), part === 'body' ? layouts[paragraph] ?? 'unknown' : 'special']);
  // A paragraph the editor split off, or joined others into, keeps the layout of everything its words came from.
  const related = new Map<string, string[]>();
  for (const row of db.prepare(`SELECT l.block_id AS block, l.related_block_id AS other, l.relation FROM manuscript_block_lineage l
      JOIN manuscript_command_groups g ON g.command_group_id = l.command_group_id WHERE g.branch_id = ?`).all(scope.branchId) as unknown as { block: string; other: string; relation: string }[]) {
    const [to, from] = row.relation === 'split-from' ? [row.block, row.other] : [row.other, row.block];
    related.set(to, [...(related.get(to) ?? []), from]);
  }
  return new Map(paragraphs.flatMap(({ blockId }): [string, ParagraphLayout][] => {
    const reached = new Set([blockId]);
    for (const id of reached) for (const next of related.get(id) ?? []) reached.add(next);
    const all = [...reached].flatMap((id) => found.get(id) ?? []);
    return all.length === 0 ? [] : [[blockId, all.includes('special') ? 'special' : all.includes('unknown') ? 'unknown' : 'plain']];
  }));
}

interface ReadOriginal { readonly file: string; readonly layouts: readonly ParagraphLayout[] }
const readOriginals = new WeakMap<DatabaseSync, Map<string, ReadOriginal>>();
const KEPT_ORIGINALS = 4;

/**
 * The retained file, found beside this store. Its bytes never change under one digest, so a reading that was checked against the
 * digest is used again. Each call still looks at the file. Inside a transaction that look is all there is: an original not read
 * before, or touched since, refuses there, and the next reading outside the transaction checks the bytes again.
 */
function originalLayouts(db: DatabaseSync, digest: string): readonly ParagraphLayout[] {
  const object = db.prepare('SELECT relative_key AS key, byte_length AS size FROM content_objects WHERE object_digest = ?').get(digest);
  const store = db.location();
  if (store === null || typeof object?.key !== 'string' || !isManuscriptObjectKey(digest, object.key)) throw new Unknown('SOURCE_UNREADABLE', UNREADABLE);
  const path = resolve(dirname(dirname(store)), 'objects', ...object.key.split('/'));
  const look = (): string => {
    const file = statSync(path, { bigint: true, throwIfNoEntry: false });
    if (file === undefined || !file.isFile() || file.size !== BigInt(Number(object.size))) throw new Unknown('SOURCE_UNREADABLE', UNREADABLE);
    return `${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`;
  };
  const kept = readOriginals.get(db) ?? new Map<string, ReadOriginal>();
  readOriginals.set(db, kept);
  const file = look();
  const known = kept.get(digest);
  if (known?.file === file) return known.layouts;
  kept.delete(digest);
  if (db.isTransaction) throw new Unknown('SOURCE_NOT_CHECKED', '这一稿的 Word 原件还没有核对，或在预览后有变动，请重新预览。');
  let layouts: readonly ParagraphLayout[];
  try {
    const bytes = readFileSync(path);
    if (sha256Hex(bytes) !== digest) throw new Error('the retained original does not match its digest');
    layouts = readParagraphLayouts(bytes);
  } catch { throw new Unknown('SOURCE_UNREADABLE', UNREADABLE); }
  // Touched while it was being read: say so now instead of keeping a reading of neither version.
  if (look() !== file) throw new Unknown('SOURCE_UNREADABLE', UNREADABLE);
  kept.set(digest, { file, layouts });
  if (kept.size > KEPT_ORIGINALS) kept.delete(kept.keys().next().value!);
  return layouts;
}
