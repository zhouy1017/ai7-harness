import type { DatabaseSync } from 'node:sqlite';
import { MAX_FRAME_BYTES, MAX_OUTLINE_RESULTS, type OutlineProjection } from '../../shared/protocol.js';
import { asNumber, asString, requireBounded, type SqlRow } from './bounded-kernel.js';
import { keyAtParagraph, placesOfKeys } from './working-positions.js';

/** The store binds both operations to one branch, working digest and cursor kind before a reader sees them. */
export type ManuscriptPage = Readonly<Pick<OutlineProjection, 'manuscriptId' | 'branchId' | 'revisionId' | 'workingDigest'> & {
  totalCharacters: number;
  positionOf: (cursor: string) => number;
  cursorAt: (position: number) => string;
}>;

/** Window labels use the complete heading. Truncation is specific to the paged outline. */
export function headingAt(db: DatabaseSync, branchId: string, key: number): string | null {
  const row = db.prepare('SELECT text FROM manuscript_outline WHERE branch_id = ? AND order_key <= ? ORDER BY order_key DESC LIMIT 1')
    .get(branchId, key);
  return row ? asString(row.text) : null;
}

export function readOutline(
  db: DatabaseSync, page: ManuscriptPage, cursor: string | null,
  displayText: (text: string) => { text: string; truncated: boolean },
): OutlineProjection {
  const { manuscriptId, branchId } = page;
  // The cursor carries the paragraph number of the last heading shown; its key is read back under the same working digest.
  const position = cursor === null ? 0 : page.positionOf(cursor);
  const afterKey = position === 0 ? 0 : keyAtParagraph(db, branchId, position);
  const rows = db.prepare(
    `SELECT block_id, order_key, kind, level, text FROM manuscript_outline
     WHERE branch_id = ? AND order_key > ? ORDER BY order_key LIMIT ?`,
  ).all(branchId, afterKey, MAX_OUTLINE_RESULTS + 1) as SqlRow[];
  const visible = rows.slice(0, MAX_OUTLINE_RESULTS);
  const earlier = position === 0 ? undefined : db.prepare(
    `SELECT order_key FROM manuscript_outline WHERE branch_id = ? AND order_key <= ? ORDER BY order_key DESC LIMIT 1 OFFSET ?`,
  ).get(branchId, afterKey, MAX_OUTLINE_RESULTS) as SqlRow | undefined;
  const places = placesOfKeys(db, branchId, [...visible.map((row) => asNumber(row.order_key)), ...(earlier === undefined ? [] : [asNumber(earlier.order_key)])]);
  const projection: OutlineProjection = {
    manuscriptId,
    branchId,
    revisionId: page.revisionId,
    workingDigest: page.workingDigest,
    entries: visible.map((row) => {
      const display = displayText(asString(row.text));
      const character = places.get(asNumber(row.order_key))!.offset;
      return {
        outlineId: `${branchId}:${asString(row.block_id)}`,
        blockId: asString(row.block_id),
        kind: asString(row.kind) as 'title' | 'heading',
        level: asNumber(row.level),
        text: display.text,
        displayTextTruncated: display.truncated,
        character,
        proportion: page.totalCharacters === 0 ? 0 : character / page.totalCharacters,
      };
    }),
    previousCursor: position === 0
      ? null
      : page.cursorAt(earlier === undefined ? 0 : places.get(asNumber(earlier.order_key))!.position),
    nextCursor: rows.length > MAX_OUTLINE_RESULTS
      ? page.cursorAt(places.get(asNumber(visible.at(-1)!.order_key))!.position)
      : null,
  };
  requireBounded(
    Buffer.byteLength(JSON.stringify(projection), 'utf8') < MAX_FRAME_BYTES - 4_096,
    'OUTLINE_FRAME_INVALID',
    '结构导航响应超出协议范围。',
  );
  return projection;
}
