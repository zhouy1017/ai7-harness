import type { DatabaseSync } from 'node:sqlite';
import { MAX_WINDOW_BLOCKS, type ManuscriptWindowProjection, type ManuscriptWindowTarget } from '../../shared/protocol.js';
import { aiLocksOfWindow } from '../ai-edit-locks.js';
import { marksOfWindow } from '../editorial-marks.js';
import { asNumber, asString, BLOCK_PATTERN, one, requireBounded, type SqlRow } from './bounded-kernel.js';
import { withNoteReferences } from './note-blocks.js';
import { headingAt, type ManuscriptPage } from './outline-reader.js';
import type { ManuscriptSourceObjects } from './source-objects.js';
import { blockAtCharacter, offsetBefore, paragraphCount, rowsFrom, workingBlock } from './working-positions.js';

export const WINDOW_STRIDE = Math.floor(MAX_WINDOW_BLOCKS / 2);
type WindowPage = ManuscriptPage & Readonly<Pick<ManuscriptWindowProjection, 'bookId' | 'revisionLabel' | 'journalSequence'>>;

function recoveredStateReview(db: DatabaseSync, branchId: string): ManuscriptWindowProjection['recoveredStateReview'] {
  const row = db.prepare(
    `SELECT restoration_id, recovered_revision_id FROM manuscript_recovery_review_status
     WHERE branch_id = ? AND state = 'awaiting-milestone-review'`,
  ).get(branchId) as SqlRow | undefined;
  return row === undefined ? null : {
    restorationId: asString(row.restoration_id),
    recoveredRevisionId: asString(row.recovered_revision_id),
    label: '当前为恢复的工作状态',
  };
}

/** A page start keeps the first row as its anchor. A focused target centres the window on that block. */
function locate(db: DatabaseSync, page: WindowPage, target: ManuscriptWindowTarget) {
  const { branchId } = page;
  const atCharacter = (character: number, refusal: string) => {
    const resolved = blockAtCharacter(db, branchId, character);
    const row = one(db.prepare('SELECT block_id, grapheme_length FROM working_blocks WHERE branch_id = ? AND order_key = ?')
      .all(branchId, resolved.key) as SqlRow[], 'WINDOW_NOT_FOUND', '全稿位置不存在。');
    const blockId = asString(row.block_id);
    const grapheme = character - resolved.startCharacter;
    requireBounded(grapheme >= 0 && grapheme < asNumber(row.grapheme_length), 'WINDOW_INVALID', refusal);
    return { position: resolved.position, focus: { key: resolved.key, blockId, grapheme, character } };
  };
  if (target.kind === 'cursor') {
    return { position: page.positionOf(target.cursor), focus: null };
  } else if (target.kind === 'block' || target.kind === 'window-start') {
    requireBounded(BLOCK_PATTERN.test(target.blockId), 'WINDOW_INVALID', '稿件位置无效。');
    const row = workingBlock(db, branchId, target.blockId);
    requireBounded(row !== undefined, 'WINDOW_NOT_FOUND', '稿件位置不存在。');
    const focus = target.kind === 'block' ? { key: row.key, blockId: target.blockId, grapheme: 0, character: null } : null;
    return { position: row.position, focus };
  } else if (target.kind === 'character') {
    requireBounded(
      Number.isSafeInteger(target.character) && target.character >= 0 && target.character < page.totalCharacters,
      'WINDOW_INVALID',
      '全稿位置超出稿件范围。',
    );
    return atCharacter(target.character, '全稿位置无法精确解析到内容块。');
  } else if (target.kind === 'proportion') {
    requireBounded(Number.isFinite(target.proportion) && target.proportion >= 0 && target.proportion <= 1, 'WINDOW_INVALID', '全稿比例无效。');
    if (page.totalCharacters > 0) {
      return atCharacter(Math.min(page.totalCharacters - 1, Math.floor(page.totalCharacters * target.proportion)), '全稿比例无法精确解析到内容块。');
    }
  }
  return { position: 1, focus: null };
}

export function readWindow(
  db: DatabaseSync, page: WindowPage, target: ManuscriptWindowTarget,
  marks?: { afterOrdinal: number; digest: string }, sourceObjects?: Pick<ManuscriptSourceObjects, 'project'>,
): ManuscriptWindowProjection {
  const { manuscriptId, branchId } = page;
  const { position, focus } = locate(db, page, target);
  const totalBlocks = paragraphCount(db, branchId);
  requireBounded(totalBlocks > 0, 'WINDOW_NOT_FOUND', '稿件窗口为空。');
  const startPosition = Math.min(Math.max(1, position - (focus ? WINDOW_STRIDE : 0)), Math.max(1, totalBlocks - MAX_WINDOW_BLOCKS + 1));
  const rows = rowsFrom(db, branchId, startPosition, MAX_WINDOW_BLOCKS + 1);
  const visible = rows.slice(0, MAX_WINDOW_BLOCKS);
  let blocks = withNoteReferences(db, branchId, page.revisionId, visible.map((row) => ({
    blockId: row.blockId, position: row.position, kind: row.kind, level: row.level, text: row.text, digest: row.digest,
  })));
  blocks = sourceObjects?.project(page.revisionId, blocks, branchId) ?? blocks;
  requireBounded(blocks.length > 0 && blocks.length <= MAX_WINDOW_BLOCKS, 'WINDOW_NOT_FOUND', '稿件窗口为空。');
  const first = visible[0]!;
  const last = visible.at(-1)!;
  const startCharacter = offsetBefore(db, branchId, first.key);
  const endCharacter = offsetBefore(db, branchId, last.key) + last.graphemeLength;
  const resolvedCharacter = focus === null ? startCharacter : focus.character ?? offsetBefore(db, branchId, focus.key);
  const structureLabel = headingAt(db, branchId, focus?.key ?? first.key);
  const proportion = page.totalCharacters === 0 ? 0 : resolvedCharacter / page.totalCharacters;
  return {
    bookId: page.bookId,
    manuscriptId,
    branchId,
    revisionId: page.revisionId,
    revisionLabel: page.revisionLabel,
    journalSequence: page.journalSequence,
    workingDigest: page.workingDigest,
    recoveredStateReview: recoveredStateReview(db, branchId),
    focusBlockId: focus?.blockId ?? null,
    focusGrapheme: focus?.grapheme ?? null,
    previousCursor: startPosition > 1 ? page.cursorAt(Math.max(1, startPosition - WINDOW_STRIDE)) : null,
    nextCursor: rows.length > MAX_WINDOW_BLOCKS ? page.cursorAt(startPosition + WINDOW_STRIDE) : null,
    position: {
      startBlock: first.position,
      endBlock: last.position,
      totalBlocks,
      startCharacter,
      endCharacter,
      totalCharacters: page.totalCharacters,
      proportion,
      structureLabel,
      label: `${structureLabel !== null ? `${structureLabel} · ` : ''}全稿 ${(proportion * 100).toFixed(3)}%`,
    },
    blocks,
    ...marksOfWindow(db, branchId, first.position, marks),
    ...aiLocksOfWindow(db, branchId, first.position),
    // A Production Document says so on every window of it, whichever way it was reached (Issue #415, S66).
    ...((db.prepare('SELECT role FROM manuscripts WHERE manuscript_id = ?').get(manuscriptId) as SqlRow | undefined)?.role === 'production-document'
      ? { deliverable: 'production-document' as const }
      : {}),
  };
}
