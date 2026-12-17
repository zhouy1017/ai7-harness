import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import {
  BOOK_BRIEF_CARRIED_FIELDS, BRIEF_LOCAL_CHECK_REASON, BRIEF_ROUTE_REASON, EMPTY_BOOK_BRIEF, bookBriefNotices, readBookBriefFields, readBookBriefLaunchChoice,
  type BookBriefCategoryUse, type BookBriefFields, type BookBriefLaunchChoice, type BookBriefOfferedPerson, type BookBriefOperationMap, type BookBriefPerson, type BookBriefPin,
  type BookBriefProjection, type BookBriefUseProjection,
} from '../shared/protocol/book-brief.js';
import { UUID_PATTERN, canonicalJson, canonicalRecord, isRecord, sha256Hex } from './analysis/canonical.js';
import { appendOnly } from './append-only.js';
import { BookPeople } from './book-people.js';
import { PersonIdentities } from './people/person-identities.js';
import { PersonRecords } from './people/person-records.js';
import { schemaHas } from './statement-cache.js';
import { requireStore } from './store-records.js';

/**
 * 本书编辑简报 (Issue #1872; ADR 0113): one Book's five optional fields as an append-only chain of versions. A save appends the
 * next version and changes no earlier task: each launch keeps the {@link BookBriefPin} it was made under, and each plan the exact
 * words its requests carry (`book-brief-contract.ts`).
 *
 * Schema revision 121 owns one relation.
 */
export const BOOK_BRIEF_SCHEMA_SQL = {
  book_brief_versions: `CREATE TABLE book_brief_versions (
  version_id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(book_id),
  version INTEGER NOT NULL CHECK(version >= 1),
  recorded_at TEXT NOT NULL,
  canonical_json TEXT NOT NULL,
  sha256 TEXT NOT NULL UNIQUE CHECK(length(sha256) = 64),
  UNIQUE(book_id, version)
) STRICT`,
} as const;
export const BOOK_BRIEF_TRIGGER_SQL: Readonly<Record<string, string>> = appendOnly({ book_brief_versions: 'BOOK_BRIEF_LEDGER_IMMUTABLE' });

interface StoredVersion { versionId: string; version: number; digest: string; recordedAt: string; fields: BookBriefFields }

export class BookBriefs {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) { this.#db = db; }

  current(bookId: string): BookBriefProjection {
    const latest = this.#latest(bookId);
    return { bookId, version: latest?.version ?? 0, recordedAt: latest?.recordedAt ?? null, fields: latest?.fields ?? EMPTY_BOOK_BRIEF,
      offeredPeople: this.#offered(bookId) };
  }

  /** `保存简报`: all five fields against the version the editor read. The caller holds the transaction. */
  update(input: BookBriefOperationMap['updateBookBrief']['input']): BookBriefOperationMap['updateBookBrief']['output'] {
    requireStore(UUID_PATTERN.test(input.bookId) && this.#db.prepare('SELECT 1 FROM books WHERE book_id = ?').get(input.bookId) !== undefined,
      'BOOK_NOT_FOUND', '图书不存在。');
    const fields = readBookBriefFields(input.fields);
    requireStore(fields !== null && Number.isSafeInteger(input.expectedVersion), 'BOOK_BRIEF_INVALID', '简报内容无效，请检查字数与选项。');
    const latest = this.#latest(input.bookId);
    requireStore((latest?.version ?? 0) === input.expectedVersion, 'BOOK_BRIEF_CHANGED', '这本书的简报在查看后有了新版本，请看过再保存。');
    // Only this Book's own people can be named, as its people record names them now; the same name in another Book proves nothing.
    const offered = this.#people(input.bookId);
    requireStore(fields.people.every((person) => offered.some((entry) => entry.field === person.field && entry.name === person.name)),
      'BOOK_BRIEF_PERSON_INVALID', '所选作者或责编已不在本书人员中，请重新选择。');
    if (canonicalJson(latest?.fields ?? EMPTY_BOOK_BRIEF) === canonicalJson(fields)) {
      return { outcome: 'unchanged', completionLabel: '编辑简报没有变化', brief: this.current(input.bookId) };
    }
    const versionId = randomUUID();
    const version = (latest?.version ?? 0) + 1;
    const recordedAt = new Date().toISOString();
    const saved = versionRecord(versionId, input.bookId, version, fields, recordedAt, latest?.digest ?? null);
    this.#db.prepare('INSERT INTO book_brief_versions VALUES (?, ?, ?, ?, ?, ?)').run(versionId, input.bookId, version, recordedAt, saved.json, saved.digest);
    return { outcome: 'recorded', completionLabel: '编辑简报已保存，下次启动生效', brief: this.current(input.bookId) };
  }

  /** The brief a launch made now is held to: the Book's current version, with what the editor set for this one task alone. */
  pin(bookId: string, choice?: BookBriefLaunchChoice): BookBriefPin {
    const latest = this.#latest(bookId);
    const base = latest?.fields ?? EMPTY_BOOK_BRIEF;
    const read = choice === undefined ? null : readBookBriefLaunchChoice(choice);
    requireStore(choice === undefined || read !== null, 'BOOK_BRIEF_INVALID', '本次使用的简报内容无效，请检查后再启动。');
    requireStore(read === null || read.expectedVersion === (latest?.version ?? 0), 'BOOK_BRIEF_CHANGED',
      '这本书的简报在查看后有了新版本，请看过再启动；没有启动任务。');
    const override = read?.onlyThisRun ?? {};
    return { schema: 'ai7.book-brief-pin/1', bookId, versionId: latest?.versionId ?? null, version: latest?.version ?? 0, digest: latest?.digest ?? null,
      fields: { ...base, ...override },
      onlyThisRun: BOOK_BRIEF_CARRIED_FIELDS.filter((field) => Object.hasOwn(override, field) && canonicalJson(override[field]) !== canonicalJson(base[field])) };
  }

  /** The same people with what the editor confirmed behind them (#1934): a withdrawn link is gone here at once, and no name adds one. */
  #offered(bookId: string): BookBriefOfferedPerson[] {
    const people = this.#people(bookId);
    if (!PersonRecords.present(this.#db)) return people;
    const identities = new PersonIdentities(this.#db);
    return people.map((person) => {
      const sharedWith = identities.sharedWith(bookId, person.field === 'authors' ? 'author' : 'editor', person.name);
      return sharedWith === null ? person : { ...person, sharedWith };
    });
  }

  #people(bookId: string): BookBriefPerson[] {
    const people = new BookPeople(this.#db).current(bookId);
    return [...people.authors.map((name) => ({ field: 'authors' as const, name })), ...people.editors.map((name) => ({ field: 'editors' as const, name }))];
  }

  /** The newest version, every version before it verified against its digest and the one it follows. */
  #latest(bookId: string): StoredVersion | null {
    // A library read before its additive step has no brief: every field reads 未定.
    if (!schemaHas(this.#db, 'book_brief_versions')) return null;
    let latest: StoredVersion | null = null;
    for (const row of this.#db.prepare('SELECT * FROM book_brief_versions WHERE book_id = ? ORDER BY version').iterate(bookId) as Iterable<Record<string, SQLOutputValue>>) {
      let parsed: unknown = null;
      try { parsed = JSON.parse(String(row.canonical_json)); } catch { /* refused below */ }
      const fields = isRecord(parsed) ? readBookBriefFields(parsed.fields) : null;
      const version: number = (latest?.version ?? 0) + 1;
      requireStore(fields !== null && row.version === version, 'BOOK_BRIEF_RECORD_INVALID', '本书编辑简报记录无效。');
      const expected = versionRecord(String(row.version_id), bookId, version, fields, String(row.recorded_at), latest?.digest ?? null);
      requireStore(expected.json === row.canonical_json && expected.digest === row.sha256, 'BOOK_BRIEF_RECORD_INVALID', '本书编辑简报记录与其摘要不一致。');
      latest = { versionId: String(row.version_id), version, digest: expected.digest, recordedAt: String(row.recorded_at), fields };
    }
    return latest;
  }
}

function versionRecord(versionId: string, bookId: string, version: number, fields: BookBriefFields, recordedAt: string, prior: string | null) {
  return canonicalRecord({ schema: 'ai7.book-brief/1', versionId, bookId, version, fields, actor: '本机编辑', recordedAt, prior });
}

// ---- One launch ---------------------------------------------------------------------------------------------------------

const launching = new WeakMap<DatabaseSync, BookBriefPin>();

/** Every plan frozen inside `work` uses this one pin. The launch's transaction is synchronous, so nothing else reads it. */
export function launchingWithBrief<Value>(db: DatabaseSync, pin: BookBriefPin, work: () => Value): Value {
  const outer = launching.get(db);
  launching.set(db, pin);
  try { return work(); } finally {
    if (outer === undefined) launching.delete(db); else launching.set(db, outer);
  }
}

/** The brief a plan freezes now: its launch's own, else the Book's current version. */
export function briefForNewPlan(db: DatabaseSync, bookId: string): BookBriefPin {
  const pin = launching.get(db);
  return pin?.bookId === bookId ? pin : new BookBriefs(db).pin(bookId);
}

/** The pin a Review Run was launched with; `null` for a Run from before the brief existed. A record that fails its digest is refused. */
export function pinnedBookBrief(db: DatabaseSync, reviewRunId: string): BookBriefPin | null {
  const row = db.prepare(`SELECT s.canonical_json, s.sha256 FROM review_run_authorizations a
    JOIN task_launch_snapshots s ON s.snapshot_id = json_extract(a.canonical_json, '$.launchSnapshotId') WHERE a.review_run_id = ?`).get(reviewRunId);
  if (row !== undefined) {
    requireStore(sha256Hex(String(row.canonical_json)) === row.sha256, 'BOOK_BRIEF_RECORD_INVALID', '这次审阅的启动记录与其摘要不一致。');
    const pin = (JSON.parse(String(row.canonical_json)) as { bookBrief?: BookBriefPin }).bookBrief;
    if (pin !== undefined) return pin;
  }
  // A Run prepared first and started later froze the brief with its plans.
  return carriedPlans(db, reviewRunId).find((plan) => plan.pin !== null)?.pin ?? null;
}

/** Whether the last Run of this check was started under other words than `pin` would carry now. A Run with no brief on record was. */
export function reviewedUnderAnotherBrief(db: DatabaseSync, pin: BookBriefPin, categoryId: string): boolean {
  const last = db.prepare(`SELECT v.review_run_id FROM review_runs v, json_each(v.canonical_json, '$.categories') c
    WHERE v.book_id = ? AND json_extract(c.value, '$.categoryId') = ? ORDER BY v.ordinal DESC LIMIT 1`).get(pin.bookId, categoryId);
  if (last === undefined) return false;
  const used = pinnedBookBrief(db, String(last.review_run_id))?.fields ?? EMPTY_BOOK_BRIEF;
  return BOOK_BRIEF_CARRIED_FIELDS.some((field) => canonicalJson(used[field]) !== canonicalJson(pin.fields[field]));
}

/** Each check of a Review Run and the brief its own frozen plan carries. */
function carriedPlans(db: DatabaseSync, reviewRunId: string): Array<{ categoryId: string; label: string; model: boolean; pin: BookBriefPin | null }> {
  return db.prepare(`SELECT json_extract(c.value, '$.categoryId') category_id, json_extract(c.value, '$.entry.label') label,
      json_extract(c.value, '$.task.taskIntentId') task_intent_id, p.canonical_json, p.sha256
    FROM review_runs v, json_each(v.canonical_json, '$.categories') c
    LEFT JOIN analysis_plan_records p ON p.task_intent_id = json_extract(c.value, '$.task.taskIntentId') AND p.component = 'plan-envelope'
      AND p.plan_version = (SELECT max(plan_version) FROM analysis_plan_records WHERE task_intent_id = p.task_intent_id)
    WHERE v.review_run_id = ? ORDER BY c.key`).all(reviewRunId).map((row) => {
    const json = row.canonical_json === null ? null : String(row.canonical_json);
    requireStore(json === null || sha256Hex(json) === row.sha256, 'BOOK_BRIEF_RECORD_INVALID', '这次审阅的计划记录与其摘要不一致。');
    return { categoryId: String(row.category_id), label: String(row.label), model: row.task_intent_id !== null,
      pin: json === null ? null : (JSON.parse(json) as { bookBrief?: { pin: BookBriefPin } }).bookBrief?.pin ?? null };
  });
}

/** What one launch carries, said before it starts and read back after: never only a label, always what the plans hold. */
export function briefUse(pin: BookBriefPin, categories: ReadonlyArray<BookBriefCategoryUse>): BookBriefUseProjection {
  return { version: pin.version, fields: pin.fields, onlyThisRun: pin.onlyThisRun, categories, notices: bookBriefNotices(pin.fields, categories) };
}

/** 回查本轮尺度: read from the Run's launch and its frozen plans, so a later edit of the Book's brief changes nothing here. */
export function reviewRunBriefUse(db: DatabaseSync, bookId: string, reviewRunId: string): BookBriefUseProjection | null {
  requireStore(db.prepare('SELECT 1 FROM review_runs WHERE review_run_id = ? AND book_id = ?').get(reviewRunId, bookId) !== undefined,
    'REVIEW_RUN_NOT_FOUND', '这本书没有这次审阅。');
  const pin = pinnedBookBrief(db, reviewRunId);
  if (pin === null) return null;
  return briefUse(pin, carriedPlans(db, reviewRunId).map((plan) => ({ categoryId: plan.categoryId, label: plan.label, carried: plan.pin !== null,
    reason: plan.pin !== null ? null : plan.model ? BRIEF_ROUTE_REASON : BRIEF_LOCAL_CHECK_REASON })));
}
