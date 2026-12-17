import type { DatabaseSync } from 'node:sqlite';
import { BOOK_PERSON_GAP_REASONS, type BookPersonAnswer, type BookPersonGap, type BookPersonRole, type PersonRecordReach } from '../../shared/protocol/person-identity.js';
import { PersonRecords, type PersonLink } from './person-records.js';

/**
 * The one reading point for who signed a Book (Issue #1934; ADR 0116 §2). A rule that follows a person asks here and nowhere
 * else, and compares no names. `blockId` names the place in the Book's manuscript the rule would act on; a co-signed Book has a
 * known person at a place only where the editor confirmed who is responsible for that chapter. It reads inside the caller's
 * transaction, so a link withdrawn before a write is already gone here.
 */
export function readBookPerson(db: DatabaseSync, { bookId, role, blockId }: { readonly bookId: string; readonly role: BookPersonRole; readonly blockId?: string | null }): BookPersonAnswer {
  const gap = (state: BookPersonGap): BookPersonAnswer => ({ state, role, reason: BOOK_PERSON_GAP_REASONS[state] });
  if (!PersonRecords.present(db)) return gap('unlinked');
  const records = new PersonRecords(db), graph = records.graph(role);
  const links = records.signatures(bookId, role).map((name) => records.standing(bookId, role, name));
  const confirmed = links.filter((link): link is PersonLink => link?.state === 'confirmed');
  const one = (standing: ReadonlyArray<PersonLink>): BookPersonAnswer | null => {
    const paths = standing.map((link) => graph.path(link.personId)), personId = paths[0]?.at(-1)!.personId;
    if (personId === undefined || paths.some((path) => path.at(-1)!.personId !== personId)) return null;
    const reach = new Map<string, PersonRecordReach>();
    for (const entry of paths.flat()) {
      const known = reach.get(entry.personId);
      if (known === undefined || entry.rulesFrom === null || (known.rulesFrom !== null && entry.rulesFrom < known.rulesFrom)) reach.set(entry.personId, entry);
    }
    return { state: 'confirmed', role, personId, signatures: standing.map((link) => link.signature), records: [...reach.values()] };
  };
  const whole = confirmed.length === links.length ? one(confirmed) : null;
  if (whole !== null) return whole;
  if (links.length > 1) {
    const chapters = blockId == null ? [] : chaptersAround(db, bookId, blockId);
    const responsible = one(confirmed.filter((link) => link.chapters.some((chapter) => chapters.includes(chapter.blockId))));
    if (responsible !== null) return responsible;
    if (links.some((link) => link?.state === 'confirmed' || link?.state === 'unsettled')) return gap(role === 'author' ? 'coauthors-unclear' : 'ambiguous');
  }
  if (links.some((link) => link?.state === 'unsettled')) return gap('ambiguous');
  return gap(links.some((link) => link?.state === 'withdrawn') ? 'withdrawn' : 'unlinked');
}

/** The headings the place stands under in the Book's own manuscript, nearest first; none for a place that is not in it. */
function chaptersAround(db: DatabaseSync, bookId: string, blockId: string): string[] {
  const rows = db.prepare(`SELECT o.block_id, o.level FROM working_blocks w JOIN manuscript_branches b ON b.branch_id = w.branch_id
    JOIN manuscripts m ON m.manuscript_id = b.manuscript_id JOIN manuscript_outline o ON o.branch_id = w.branch_id AND o.order_key <= w.order_key
    WHERE w.block_id = ? AND m.book_id = ? AND m.role = 'primary' AND o.kind = 'heading' ORDER BY o.order_key DESC`).all(blockId, bookId);
  const around: string[] = [];
  let level = Number.POSITIVE_INFINITY;
  for (const row of rows) if (Number(row.level) < level) { around.push(String(row.block_id)); level = Number(row.level); }
  return around;
}
