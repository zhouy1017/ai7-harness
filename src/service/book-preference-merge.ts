import type { DatabaseSync } from 'node:sqlite';
import type { LearningSupervisionDirective } from '../shared/protocol.js';
import { canonicalJson, canonicalRecord, sha256Hex } from './analysis/canonical.js';
import type { MergeBookPlan } from './database-merge.js';
import { BookPeople } from './book-people.js';
import { openPackageStore } from './database-exports.js';
import { HouseReviewPreferenceLedger, housePreferencePeopleNames } from './house-review-preference.js';
import { governedPreferences, SupervisionDirectives } from './learning/supervision-directives.js';

type Directive = LearningSupervisionDirective;
const scopes = ['development-ci', 'developer-live', 'ordinary-production'] as const;
const conflict = '本书例外或指导与本机已有记录冲突。请核对原来的数据库文件，本机设置会保留。';
const missing = '本书例外或指导缺少原来的图书或规则，不能合并。请重新导出完整的数据库文件。';

export interface BookPreferences {
  readonly additions: Directive[];
  readonly refusal: string | null;
  readonly total: number;
  readonly unmatched: number;
  readonly repairs: Map<string, MergeBookPlan>;
}

// Re-chaining changes only the ordinal, predecessor and the suffix of editor pins.
function identityOf(entry: Directive) {
  const { ordinal, supersedes, targets, ...identity } = entry;
  return { ...identity, targets: targets.map(pin => ({ ...pin,
    revisionId: pin.revisionId.endsWith(`@${supersedes}`) ? pin.revisionId.split('@')[0] : pin.revisionId })) };
}

export function repairDigest(plan: BookPreferences): string | null {
  return plan.repairs.size ? sha256Hex(canonicalJson(plan.additions.map(identityOf))) : null;
}

/** Only editor instructions whose whole lineage belongs to one Book can travel. Rebuild the publication
 * locally, keeping the destination's own derived lines, people, memory, and house instructions. */
export function planBookPreferences(db: DatabaseSync, selected?: (bookId: string) => boolean, packageSha256?: string): BookPreferences {
  const additions: Directive[] = [];
  const repairs = new Map<string, MergeBookPlan>();
  let total = 0;
  let unmatched = 0;
  const refuse = (refusal: string): BookPreferences => ({ total, unmatched, repairs: new Map(), additions: [], refusal });
  if (!db.prepare("SELECT 1 FROM src.sqlite_schema WHERE type = 'table' AND name = 'learning_supervision_directives'").get() ||
    !db.prepare('SELECT 1 FROM src.learning_supervision_directives LIMIT 1').get()) return { total, unmatched, repairs, additions, refusal: null };
  const path = db.location('src');
  if (!path) return refuse(missing);
  const reader = openPackageStore(path);
  try {
    const source = new SupervisionDirectives(reader);
    const local = new SupervisionDirectives(db);
    const history = scopes.flatMap(scope => local.history(scope));
    const ids = new Map(history.map(record => [record.directiveId, record]));
    const actions = new Set(history.flatMap(record => record.actionId ? [record.actionId] : []));
    const identity = db.prepare(`SELECT b.title, m.book_id, m.stable_identity = b.stable_identity AS same
      FROM src.books b LEFT JOIN main.books m ON m.book_id = b.book_id OR m.stable_identity = b.stable_identity
      WHERE b.book_id = ?`);
    const sameTitle = db.prepare('SELECT 1 FROM main.books WHERE title = ?');
    const memory = db.prepare('SELECT 1 FROM main.global_editorial_memory_items WHERE item_id = ?');
    const previousMerge = db.prepare(`SELECT b.status, b.internal_number_cleared FROM main.database_merge_books b
      JOIN main.database_merges m ON m.merge_id = b.merge_id
      WHERE m.outcome = 'applied' AND m.package_sha256 = ? AND b.book_id = ? LIMIT 1`);
    const records = scopes.map(scope => ({ scope, entries: source.history(scope) }));
    total = records.reduce((sum, group) => sum + group.entries.filter(entry => entry.scope.kind === 'book').length, 0);
    for (const { scope, entries } of records) {
      const chain = history.filter(entry => entry.operationalScope === scope);
      const carried = new Set<string>();
      for (const entry of entries) {
        if (entry.targets.some(pin => carried.has(pin.itemId)) && entry.scope.kind !== 'book' &&
          !(entry.operation === 'supervise' && entry.effect === 'guide')) return refuse(missing);
        if (entry.scope.kind !== 'book') continue;
        const { bookId } = entry.scope;
        if (selected && !selected(bookId)) continue;
        const book = identity.get(bookId);
        if (!book) return refuse(missing);
        if (book.book_id !== null) {
          if (book.book_id !== bookId || !book.same) return refuse(conflict);
          const present = ids.get(entry.directiveId);
          if (present) {
            if (canonicalJson(identityOf(present)) !== canonicalJson(identityOf(entry))) return refuse(conflict);
            carried.add(entry.directiveId);
            continue;
          }
          const receipt = packageSha256 && previousMerge.get(packageSha256, bookId);
          if (!receipt) { unmatched++; continue; }
          repairs.set(bookId, { bookId, title: String(book.title), status: receipt.status === 'same-title' ? 'same-title' : 'new',
            internalNumberCleared: receipt.internal_number_cleared === 1 });
        } else if (sameTitle.get(book.title!)) return refuse('有同名的另一本书，不能按书名合并本书例外或指导。请先区分两本书的书名。');
        if (ids.has(entry.directiveId) || memory.get(entry.directiveId) || (entry.actionId && actions.has(entry.actionId))) return refuse(conflict);
        const supersedes = chain.at(-1)?.directiveId ?? null;
        const targets = [];
        if (entry.targets.length) {
          const replay = governedPreferences([], chain);
          for (const pin of entry.targets) {
            if (!carried.has(pin.itemId)) return refuse(missing);
            const target = replay.get(pin.itemId);
            if (!target || target.retired || target.item.bookId !== bookId || memory.get(pin.itemId)) return refuse(missing);
            // The global editor pins the item revision and the source ledger head together.
            // Lifecycle actions pin just the item. Only the ledger head changes on import.
            const revision = target.item.revisionId;
            if (pin.revisionId === revision) targets.push(pin);
            else if (pin.revisionId === `${revision}@${entry.supersedes}`) {
              targets.push({ ...pin, revisionId: `${revision}@${supersedes}` });
            } else return refuse(conflict);
          }
        }
        const next = { ...entry, ordinal: chain.length + 1, supersedes, targets };
        ids.set(next.directiveId, next);
        carried.add(next.directiveId);
        if (next.actionId) actions.add(next.actionId);
        chain.push(next);
        additions.push(next);
      }
    }
    return { total, unmatched, repairs, additions, refusal: null };
  } finally { reader.close(); }
}

/** Called in the merge transaction, after the selected Books and their people have arrived. */
export function appendBookPreferences(db: DatabaseSync, additions: Directive[]): number {
  if (!additions.length) return 0;
  const insert = db.prepare('INSERT INTO main.learning_supervision_directives VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const entry of additions) {
    const { json, digest } = canonicalRecord(entry);
    insert.run(entry.directiveId, entry.operationalScope, entry.ordinal, entry.supersedes, entry.recordedAt, json, digest);
  }
  const ledger = new HouseReviewPreferenceLedger(db);
  const names = housePreferencePeopleNames({ authority: db, bookPeople: new BookPeople(db) });
  for (const scope of new Set(additions.map(entry => entry.operationalScope))) ledger.refreshGovernance(scope, names);
  return additions.length;
}
