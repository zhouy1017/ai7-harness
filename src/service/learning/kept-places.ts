import type { DatabaseSync } from 'node:sqlite';
import { graphemesOf, type GraphemeRange } from '../../shared/mark-anchor.js';
import type { ReviewLedgerKeptPlace, ReviewLedgerProjection } from '../../shared/protocol/review-ledger.js';
import { canonicalSchemaSql } from '../manuscript/bounded-kernel.js';
import { blockReachesThroughLineage } from '../manuscript/structural-edits.js';
import { REVIEW_LEDGER_SCHEMA_SQL, REVIEW_LEDGER_TRIGGER_SQL } from '../review/review-ledger-schema.js';
import { ReviewLedgers } from '../review/review-ledger.js';
import { requireStore } from '../store-records.js';

type Place = GraphemeRange & { readonly blockId: string };
const KEPT = '编辑已在审阅底账选择本处保留。请先核对或撤回该决定。';
const DRIFT = '本处保留的位置已变化，无法核实范围。请先在审阅底账复核。';
const UNAVAILABLE = '无法核实审阅底账的本处保留决定，已停止应用。';
const definitions = Object.entries({ ...REVIEW_LEDGER_SCHEMA_SQL, ...REVIEW_LEDGER_TRIGGER_SQL })
  .map(([name, sql]) => [name, canonicalSchemaSql(sql)] as const);

const verified = new WeakMap<DatabaseSync, number>();

/**
 * Only a pre-ledger database can have no ledger relations. Partial installations never authorize a write. A replacement asks once
 * per place, so a verified schema is read again only after SQLite counts a change to it.
 */
function installed(db: DatabaseSync, required: boolean): boolean {
  const version = Number(db.prepare('PRAGMA schema_version').get()!.schema_version);
  if (verified.get(db) === version) return true;
  const actual = new Map(db.prepare("SELECT name,sql FROM sqlite_schema WHERE name GLOB 'review_ledger*' AND sql IS NOT NULL")
    .all().map(row => [String(row.name), canonicalSchemaSql(String(row.sql))]));
  if (!required && !actual.size && Number(db.prepare('PRAGMA user_version').get()?.user_version) < 122) return false;
  requireStore(definitions.every(([name, sql]) => actual.get(name) === sql), 'REVIEW_LEDGER_UNAVAILABLE', UNAVAILABLE);
  verified.set(db, version);
  return true;
}

function overlaps(kept: GraphemeRange, target: GraphemeRange): boolean {
  return target.fromGrapheme < kept.toGrapheme && target.toGrapheme > kept.fromGrapheme;
}

/** A moved mark is evidence only for its own ledger member. Never search for equal words elsewhere. */
function followed(db: DatabaseSync, ledger: ReviewLedgerProjection, place: ReviewLedgerKeptPlace): Place | null {
  if (place.subject.kind !== 'member') return null;
  const member = ledger.members.find(item => item.memberId === place.subject.id);
  const positions = new Map<string, Place>();
  for (const source of member?.sources ?? []) {
    if (!source.markId) continue;
    const row = db.prepare(`SELECT m.block_id, m.from_grapheme, m.to_grapheme, w.text
      FROM editorial_marks m JOIN working_blocks w USING(branch_id,block_id)
      WHERE m.mark_id=? AND m.book_id=? AND m.branch_id=? AND m.anchor_state='exact'`)
      .get(source.markId, ledger.key.bookId, ledger.key.branchId);
    if (!row) continue;
    const blockId = String(row.block_id), fromGrapheme = Number(row.from_grapheme), toGrapheme = Number(row.to_grapheme);
    if (graphemesOf(String(row.text)).slice(fromGrapheme, toGrapheme).join('') !== place.anchor.text) continue;
    positions.set(`${blockId}/${fromGrapheme}/${toGrapheme}`, { blockId, fromGrapheme, toGrapheme });
  }
  return positions.size === 1 ? [...positions.values()][0]! : null;
}

/** Build once per synchronous projection or write transaction. The decisions remain solely in ReviewLedgers. */
export function keptPlaceCheck(db: DatabaseSync, bookId: string, branchId: string, required = false): (target: Place) => string | null {
  if (!installed(db, required)) return () => null;
  const ledgers = new ReviewLedgers(db);
  const projections = new Map<string, ReviewLedgerProjection>();
  const places = ledgers.keptPlaces(bookId).flatMap(place => {
    const { blockId, fromGrapheme, toGrapheme, text } = place.anchor;
    const source = db.prepare(`SELECT r.branch_id, b.text, w.text AS current_text
      FROM manuscript_revisions r JOIN manuscripts m USING(manuscript_id)
      JOIN manuscript_block_versions b ON b.revision_id=r.revision_id
      LEFT JOIN working_blocks w ON w.branch_id=r.branch_id AND w.block_id=b.block_id
      WHERE r.revision_id=? AND m.book_id=? AND b.block_id=?`).get(place.manuscriptRevisionId, bookId, blockId);
    requireStore(source && blockId, 'REVIEW_LEDGER_UNAVAILABLE', UNAVAILABLE);
    if (source.branch_id !== branchId) return [];
    let exact: Place | null = null;
    if (place.anchor.state === 'verbatim' && fromGrapheme !== null && toGrapheme !== null && text &&
        graphemesOf(String(source.text)).slice(fromGrapheme, toGrapheme).join('') === text) {
      if (source.text === source.current_text) exact = { blockId, fromGrapheme, toGrapheme };
      else {
        let ledger = projections.get(place.ledgerId);
        if (!ledger) {
          ledger = ledgers.read(bookId, place.ledgerId);
          projections.set(place.ledgerId, ledger);
        }
        exact = followed(db, ledger, place);
      }
    }
    return [{ blockId, exact }];
  });
  return target => {
    for (const { blockId, exact } of places) {
      if (exact) {
        if (target.blockId === exact.blockId && overlaps(exact, target)) return KEPT;
      } else if (blockReachesThroughLineage(db, branchId, blockId, target.blockId)) return DRIFT;
    }
    return null;
  };
}
