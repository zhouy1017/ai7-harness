import type { DatabaseSync } from 'node:sqlite';
import type { ManuscriptBlockProjection } from '../../shared/protocol.js';
import type { ParsedDocxBlock } from '../docx.js';
import type { ParsedNoteSource } from '../docx-notes.js';
import { asNumber, asString, REVISION_IMPORT_LINEAGE, type SqlRow } from './bounded-kernel.js';
import { paragraphAtKey } from './working-positions.js';
import type { StagedParagraphPiece } from './import-structure.js';

/**
 * The note blocks of a manuscript (Issue #1204; ADR 0096 §1). The native DOCX reading appends one block of kind `note` per
 * footnote or endnote the body refers to, after the last body paragraph. Each staged note block records which note of the file
 * it reads, and each committed Revision's note blocks record the same beside the body's source paragraphs, so export can put a
 * note back into its own part. A note block is edited like a paragraph and is never split or merged; it opens no chapter and
 * stands outside every chapter's range.
 */
export interface StagedNoteSource extends ParsedNoteSource {
  position: number;
}

/** Stage the note sources of a parse beside its staged blocks, in the caller's transaction. */
export function stageNoteSources(db: DatabaseSync, draftId: string, notes: ReadonlyArray<StagedNoteSource>): void {
  const insert = db.prepare(`INSERT INTO staged_import_note_sources(draft_id, position, note_part, note_id, note_ordinal, reference_position)
    VALUES (?, ?, ?, ?, ?, ?)`);
  for (const note of notes) insert.run(draftId, note.position, note.part, note.noteId, note.ordinal, note.referencePosition);
}

/** Whether a fresh parse's note sources are exactly the staged ones. */
export function stagedNoteSourcesMatch(db: DatabaseSync, draftId: string, notes: ReadonlyArray<StagedNoteSource>): boolean {
  const rows = db.prepare(`SELECT position, note_part, note_id, note_ordinal, reference_position FROM staged_import_note_sources
    WHERE draft_id = ? ORDER BY position`).all(draftId) as SqlRow[];
  return rows.length === notes.length && rows.every((row, index) => {
    const note = notes[index]!;
    return asNumber(row.position) === note.position && row.note_part === note.part && row.note_id === note.noteId &&
      asNumber(row.note_ordinal) === note.ordinal && (row.reference_position === null ? null : asNumber(row.reference_position)) === note.referencePosition;
  });
}

/** How many of a draft's staged blocks are note blocks. */
export function stagedNoteCount(db: DatabaseSync, draftId: string): number {
  return asNumber((db.prepare('SELECT count(*) total FROM staged_import_note_sources WHERE draft_id = ?').get(draftId) as SqlRow).total);
}

/**
 * Record the note sources of the Revision an import or reimport commits, in its transaction. `blocks` names where the
 * Revision's block ids stand: the staged blocks an import keeps, or the rows a reimport commits. Returns how many it wrote.
 */
export function commitNoteSources(db: DatabaseSync, input: { revisionId: string; sourceVersionId: string; draftId: string; createdAt: string;
  reimportWorkId?: string }): number {
  const blocks = input.reimportWorkId === undefined
    ? { sql: 'SELECT staged_block_id block_id, position, digest FROM staged_import_blocks WHERE draft_id = ?', id: input.draftId }
    : { sql: 'SELECT block_id, position, digest FROM temp.reimport_commit_rows WHERE work_id = ?', id: input.reimportWorkId };
  return Number(db.prepare(`WITH blocks AS (${blocks.sql})
    INSERT INTO manuscript_note_sources(revision_id, block_id, source_version_id, note_part, note_id, note_ordinal, reference_block_id,
      source_note_digest, created_at)
    SELECT ?, b.block_id, ?, n.note_part, n.note_id, n.note_ordinal, ref.block_id, b.digest, ?
    FROM staged_import_note_sources n JOIN blocks b ON b.position = n.position
    LEFT JOIN blocks ref ON ref.position = n.reference_position
    WHERE n.draft_id = ? ORDER BY n.position`).run(blocks.id, input.revisionId, input.sourceVersionId, input.createdAt, input.draftId).changes);
}

interface NoteOrigin { revisionId: string; branchId: string; sourceId: string; notesAt: string | null }
const lastCommittedOrigin = new WeakMap<DatabaseSync, NoteOrigin>();

function notesAtRevision(db: DatabaseSync, branchId: string, revisionId: string): string | null {
  const prior = lastCommittedOrigin.get(db);
  if (prior?.branchId === branchId && prior.revisionId === revisionId) return prior.notesAt;
  const current = db.prepare(`SELECT source_version_id, parent_revision_id, (
    EXISTS(SELECT 1 FROM manuscript_block_sources WHERE revision_id = r.revision_id) OR
    EXISTS(SELECT 1 FROM manuscript_note_sources WHERE revision_id = r.revision_id)) imported
    FROM manuscript_revisions r WHERE r.revision_id = ? AND r.branch_id = ?`).get(revisionId, branchId);
  if (!current) return null;
  const sourceId = asString(current.source_version_id);
  let notesAt: string | null = null;
  if (current.parent_revision_id === null || current.imported === 1) {
    if (db.prepare('SELECT 1 FROM manuscript_note_sources WHERE revision_id = ? LIMIT 1').get(revisionId)) notesAt = revisionId;
  } else if (prior?.branchId === branchId && prior.revisionId === current.parent_revision_id && prior.sourceId === sourceId) {
    notesAt = prior.notesAt;
  } else if (db.prepare('SELECT kind FROM manuscript_block_versions WHERE revision_id = ? ORDER BY position DESC LIMIT 1').get(revisionId)?.kind === 'note') {
    // Notes follow every body block, so the last block answers for the whole revision.
    const origin = db.prepare(`WITH RECURSIVE ${REVISION_IMPORT_LINEAGE} SELECT revision_id FROM lineage child
      WHERE NOT EXISTS (SELECT 1 FROM lineage parent WHERE parent.revision_id = child.parent_revision_id)
      AND EXISTS (SELECT 1 FROM manuscript_note_sources WHERE revision_id = child.revision_id)`).get(revisionId, branchId);
    if (origin) notesAt = asString(origin.revision_id);
  }
  if (!db.isTransaction) lastCommittedOrigin.set(db, { revisionId, branchId, sourceId, notesAt });
  return notesAt;
}

/** The window's note blocks with what they say about themselves: part, number and the paragraph that refers to them. */
export function withNoteReferences(db: DatabaseSync, branchId: string, revisionId: string, blocks: ManuscriptBlockProjection[]): ManuscriptBlockProjection[] {
  const sourceRevision = notesAtRevision(db, branchId, revisionId);
  if (sourceRevision === null) return blocks;
  const links = db.prepare(`WITH RECURSIVE refs(block_id, depth) AS (SELECT ?, 0 UNION ALL
    SELECT l.block_id, r.depth + 1 FROM refs r JOIN manuscript_block_lineage l ON l.related_block_id = r.block_id
    JOIN manuscript_command_groups g ON g.command_group_id = l.command_group_id
    WHERE l.relation = 'merged-into' AND g.branch_id = ? AND g.status = 'applied' AND r.depth < 100000)
    SELECT ns.block_id, ns.note_part, ns.note_ordinal FROM manuscript_note_sources ns
    JOIN working_blocks wb ON wb.branch_id = ? AND wb.block_id = ns.block_id WHERE ns.reference_block_id IN (SELECT block_id FROM refs)
    AND ns.revision_id = ?
    ORDER BY ns.note_ordinal`);
  const source = db.prepare(`SELECT ns.note_part, ns.note_ordinal, ns.reference_block_id, wb.order_key reference_key
    FROM manuscript_note_sources ns LEFT JOIN working_blocks wb ON wb.branch_id = ? AND wb.block_id = ns.reference_block_id
    WHERE ns.block_id = ? AND ns.revision_id = ?`);
  const mergedReference = db.prepare(`WITH RECURSIVE refs(block_id, depth) AS (SELECT ?, 0 UNION ALL
    SELECT l.related_block_id, r.depth + 1 FROM refs r JOIN manuscript_block_lineage l ON l.block_id = r.block_id
    JOIN manuscript_command_groups g ON g.command_group_id = l.command_group_id
    WHERE l.relation = 'merged-into' AND g.branch_id = ? AND g.status = 'applied' AND r.depth < 100000)
    SELECT wb.block_id, wb.order_key FROM refs r JOIN working_blocks wb ON wb.branch_id = ? AND wb.block_id = r.block_id ORDER BY r.depth DESC LIMIT 1`);
  return blocks.map((block) => {
    if (block.kind !== 'note') {
      const notes = links.all(block.blockId, branchId, branchId, sourceRevision) as SqlRow[];
      return notes.length === 0 ? block : { ...block, noteLinks: notes.map((note) => ({ blockId: asString(note.block_id),
        part: note.note_part === 'endnote' ? 'endnote' as const : 'footnote' as const, ordinal: asNumber(note.note_ordinal) })) };
    }
    const row = source.get(branchId, block.blockId, sourceRevision) as SqlRow | undefined;
    if (row === undefined) return block;
    const merged = row.reference_block_id !== null && row.reference_key === null
      ? mergedReference.get(asString(row.reference_block_id), branchId, branchId) as SqlRow | undefined : undefined;
    return { ...block, note: {
      part: asString(row.note_part) === 'endnote' ? 'endnote' : 'footnote',
      ordinal: asNumber(row.note_ordinal),
      referenceBlockId: merged ? asString(merged.block_id) : row.reference_block_id === null ? null : asString(row.reference_block_id),
      referencePosition: merged ? paragraphAtKey(db, branchId, asNumber(merged.order_key))
        : row.reference_key === null ? null : paragraphAtKey(db, branchId, asNumber(row.reference_key)),
    } };
  });
}

/** One committed note block's source, as export restores it. */
export interface NoteSourceRow {
  blockId: string;
  part: 'footnote' | 'endnote';
  noteId: string;
  sourceNoteDigest: string;
}

/** The note sources of exactly the Revision that recorded the export's body mapping. */
export function revisionNoteSources(db: DatabaseSync, revisionId: string, sourceVersionId: string): NoteSourceRow[] {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'manuscript_note_sources'").get() === undefined) return [];
  return (db.prepare(`SELECT block_id, note_part, note_id, source_note_digest FROM manuscript_note_sources
    WHERE revision_id = ? AND source_version_id = ? ORDER BY rowid`).all(revisionId, sourceVersionId) as SqlRow[]).map((row) => ({
    blockId: asString(row.block_id),
    part: asString(row.note_part) === 'endnote' ? 'endnote' : 'footnote',
    noteId: asString(row.note_id),
    sourceNoteDigest: asString(row.source_note_digest),
  }));
}

/** The first position of the working manuscript's notes, which follow every body block; null when it has none. */
export function firstNotePosition(db: DatabaseSync, branchId: string): number | null {
  const row = db.prepare("SELECT min(order_key) order_key FROM working_blocks WHERE branch_id = ? AND kind = 'note'").get(branchId) as SqlRow | undefined;
  return row === undefined || row.order_key === null ? null : paragraphAtKey(db, branchId, asNumber(row.order_key));
}

/**
 * The staged sources a legacy parse's blocks carry: a body block's paragraph, or a note block's note. A piece of a split paragraph
 * (Issue #1205) also names its place in that paragraph; only the first piece's paragraph is staged as a block source.
 */
export interface LegacyBlockSources {
  blockSourceIndexes: number[];
  notes: StagedNoteSource[];
  pieces: StagedParagraphPiece[];
}

type RoutedBlock = { position: number; sourceParagraphIndex: number; note?: ParsedNoteSource; piece?: ParsedDocxBlock['piece'] };

export function routeBlockSource(block: RoutedBlock, sources: LegacyBlockSources): void {
  if (block.note === undefined) sources.blockSourceIndexes.push(block.sourceParagraphIndex);
  else sources.notes.push({ position: block.position, ...block.note });
  if (block.piece !== undefined) sources.pieces.push({ position: block.position, sourceParagraphIndex: block.sourceParagraphIndex,
    pieceOrdinal: block.piece.ordinal, joint: block.piece.joint, sourceParagraphDigest: block.piece.sourceDigest });
}

export function legacyBlockSources(blocks: ReadonlyArray<RoutedBlock>): LegacyBlockSources {
  const sources: LegacyBlockSources = { blockSourceIndexes: [], notes: [], pieces: [] };
  for (const block of blocks) routeBlockSource(block, sources);
  return sources;
}
