import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { mergeBooks } from '../../src/service/database-merge.js';
import { decodeRequest } from '../../src/service/request-frames.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import type { ReturnedReviewCall } from '../../src/service/returned/review.js';
import type { EditorialStore } from '../../src/service/store.js';
import type { LaunchPolicyProjection } from '../../src/shared/protocol.js';
import type { LaunchContinuationInput } from '../../src/shared/protocol/returned-continuation.js';
import type { ReturnedReviewOperationMap } from '../../src/shared/protocol/returned-review.js';
import { capturedOrdinaryExecution, type CapturedOrdinaryAnswer } from './captured-ordinary-transport.js';
import { answered, readThroughAnswer } from './read-through-book.js';
import { ReturnedRounds, type Passage } from './returned-identity.js';
import type { LedgerBook } from './review-ledger.js';
import type { ServiceTestRoots } from './temp-data-root.js';

const selected = resolveSourceCheckoutLaunchPolicySync(process.cwd());
/** The checkout's own policy, with the External Export answer this call needs. */
export const exporting = (currentExportEffectAvailable: boolean, policy: LaunchPolicyProjection = selected): LaunchPolicyProjection =>
  ({ ...policy, externalExport: { ...policy.externalExport, currentExportEffectAvailable } });

/**
 * 返稿续审 as main asks for it (Issue #1912): the request crosses the real frame decoder, goes through `EditorialStore`, and the answer
 * crosses as JSON. Nothing is stood in for between the two.
 */
export async function askReturned<Name extends ReturnedReviewCall>(store: EditorialStore, operation: Name, input: ReturnedReviewOperationMap[Name]['input'], policy = exporting(true)): Promise<ReturnedReviewOperationMap[Name]['output']> {
  const request = decodeRequest(Buffer.from(JSON.stringify({ id: randomUUID(), op: operation, input })));
  return JSON.parse(JSON.stringify(await store.returnedReview(operation, request.input as typeof input, policy))) as ReturnedReviewOperationMap[Name]['output'];
}

export const storeFile = (dataRoot: string): string => join(dataRoot, 'store', 'ai7.sqlite');

/** The author's file imported again into a Book of any open store, with the source the first import recorded. */
export function reimportInto(store: EditorialStore, db: DatabaseSync, roots: ServiceTestRoots, book: LedgerBook, returned: readonly Passage[]): ReturnType<ReturnedRounds['reimport']> {
  return ReturnedRounds.prototype.reimport.call({ store, db, roots } as unknown as ReturnedRounds, book, returned);
}

/** Every scan finds nothing and the read-through raises its own judgements, none of them in the fourth chapter's invented words: no gap is left. */
const complete: CapturedOrdinaryAnswer = (request, message, results = []) => {
  const header = parseReviewCategoryUnitMessageHeader(message), { unitOrdinal } = request;
  if (message.includes('ai7.editorial-review.cross-chapter-input/1')) return answered({ schema: 'ai7.editorial-review.cross-chapter-result/1', findings: [] });
  if (request.stage !== 'units' || (header?.categoryId === 'read-through' && unitOrdinal !== 4)) return readThroughAnswer(request, message, results);
  if (header === null) return answered({ schema: 'ai7.factual-review.unit-result/2', unitOrdinal, assertions: [], corrections: [] });
  return header.categoryId === 'read-through' ? answered({ schema: 'ai7.read-through.window-result/1', unitOrdinal, ledger: [], candidates: [] })
    : answered({ schema: 'ai7.editorial-review.unit-result/2', unitOrdinal, findings: [] });
};

/** One start of the service for 返稿补检: the ordinary policy and driver, answered offline, with every unit that was really sent. */
export async function rechecking<T>(store: EditorialStore, roots: ServiceTestRoots, work: (check: { readonly policy: LaunchPolicyProjection; readonly sent: readonly unknown[];
  launch(input: LaunchContinuationInput): ReturnType<EditorialStore['launchContinuation']>; drive(reviewRunId: string): Promise<void> }) => Promise<T>): Promise<T> {
  const governor = new ModelRequestGovernor(), sent: unknown[] = [];
  const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, (...asked) => { sent.push(asked[0]); return complete(...asked); }), driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner);
  const policy = exporting(true, capture.policy);
  try {
    return await work({ policy, sent, drive: (reviewRunId) => driver.drive(reviewRunId),
      launch: (input) => store.launchContinuation(decodeRequest(Buffer.from(JSON.stringify({ id: randomUUID(), op: 'launchContinuation', input }))).input as LaunchContinuationInput, policy) });
  } finally {
    const stopped = driver.dispose();
    await capture.owner.dispose();
    await stopped;
    governor.close();
    await governor.whenIdle();
  }
}

/** Every row of every relation but the two of the confirmation itself: what a confirmation or a withdrawal may not touch. */
export function otherRecords(db: DatabaseSync): Record<string, unknown> {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'working_block_search%' ORDER BY name").all().map((row) => String(row.name));
  return Object.fromEntries(tables.filter((table) => !/^returned_review_/u.test(table)).map((table) => [table, db.prepare(`SELECT * FROM "${table}"`).all()]));
}

/** Changes a saved row as no product path can, and gives the store its guards back. */
export function damage(dataRoot: string, table: string, change: (db: DatabaseSync) => void): void {
  const db = new DatabaseSync(storeFile(dataRoot));
  try {
    const guards = db.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = ?").all(table);
    for (const { name } of guards) db.exec(`DROP TRIGGER "${String(name)}"`);
    change(db);
    for (const { sql } of guards) db.exec(String(sql));
  } finally { db.close(); }
}

/** The product's own merge of one Book of a closed store into another closed one. */
export function mergeInto<T>(target: string, source: string, bookId: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(storeFile(target));
  try {
    db.prepare('ATTACH DATABASE ? AS src').run(storeFile(source));
    mergeBooks(db, [bookId], { source, target });
    db.exec('DETACH DATABASE src');
    return read(db);
  } finally { db.close(); }
}
