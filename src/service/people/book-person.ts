import type { DatabaseSync } from 'node:sqlite';
import { BOOK_PERSON_GAP_REASONS, type BookPersonAnswer, type BookPersonRole } from '../../shared/protocol/person-identity.js';

/**
 * The one reading point for who signed a Book (Issue #1934; ADR 0116 §2). A rule that follows a person asks here and nowhere
 * else, and compares no names. `blockId` names the place in the Book's manuscript the rule would act on; a co-signed Book has a
 * known person at a place only where the editor confirmed who is responsible for that chapter. It reads inside the caller's
 * transaction, so a link withdrawn before a write is already gone here.
 */
export function readBookPerson(_db: DatabaseSync, input: { readonly bookId: string; readonly role: BookPersonRole; readonly blockId?: string | null }): BookPersonAnswer {
  // No store holds a link yet: every signature is unlinked until the records of this Issue land with it.
  return { state: 'unlinked', role: input.role, reason: BOOK_PERSON_GAP_REASONS.unlinked };
}
