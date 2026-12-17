import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type { BookPersonRole, PersonRecordReach, ResponsibleChapter } from '../../shared/protocol/person-identity.js';
import { canonicalRecord, isRecord, sha256Hex } from '../analysis/canonical.js';
import { appendOnly } from '../append-only.js';
import { BookPeople, type BookPeopleVersion } from '../book-people.js';
import { schemaHas } from '../statement-cache.js';
import { requireStore } from '../store-records.js';

/**
 * The records behind 跨书身份 (Issue #1934; ADR 0116 §1). `Author` and `EditorProfile` are two kinds that never meet. A link ties one
 * signature of one Book to one of them and is never rewritten: each act appends the next link of that signature. Merging and dividing
 * are events over the person records themselves, so no link changes when a merge is made or undone. A Book's people record stays the
 * owner of its signatures and their order.
 *
 * Schema revision 124 owns these four relations.
 */
const personTable = (table: string, id: string): string => `CREATE TABLE ${table} (
  ${id} TEXT PRIMARY KEY,
  recorded_at TEXT NOT NULL,
  canonical_json TEXT NOT NULL,
  sha256 TEXT NOT NULL UNIQUE CHECK(length(sha256) = 64)
) STRICT`;

export const PERSON_IDENTITY_SCHEMA_SQL = {
  authors: personTable('authors', 'author_id'),
  editor_profiles: personTable('editor_profiles', 'editor_profile_id'),
  book_person_links: `CREATE TABLE book_person_links (
  link_id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(book_id),
  role TEXT NOT NULL CHECK(role IN ('author', 'editor')),
  signature TEXT NOT NULL CHECK(length(signature) >= 1),
  ordinal INTEGER NOT NULL CHECK(ordinal >= 1),
  people_version INTEGER NOT NULL CHECK(people_version >= 1),
  position INTEGER NOT NULL CHECK(position >= 1),
  author_id TEXT REFERENCES authors(author_id),
  editor_profile_id TEXT REFERENCES editor_profiles(editor_profile_id),
  state TEXT NOT NULL CHECK(state IN ('confirmed', 'unsettled', 'withdrawn', 'ended')),
  from_revision_id TEXT REFERENCES manuscript_revisions(revision_id),
  through_revision_id TEXT REFERENCES manuscript_revisions(revision_id),
  recorded_at TEXT NOT NULL,
  canonical_json TEXT NOT NULL,
  sha256 TEXT NOT NULL UNIQUE CHECK(length(sha256) = 64),
  UNIQUE(book_id, role, signature, ordinal),
  CHECK((role = 'author') = (author_id IS NOT NULL) AND (role = 'editor') = (editor_profile_id IS NOT NULL))
) STRICT`,
  person_identity_events: `CREATE TABLE person_identity_events (
  sequence INTEGER PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK(role IN ('author', 'editor')),
  kind TEXT NOT NULL CHECK(kind IN ('merge', 'merge-undone', 'distinct', 'split')),
  recorded_at TEXT NOT NULL,
  canonical_json TEXT NOT NULL,
  sha256 TEXT NOT NULL UNIQUE CHECK(length(sha256) = 64)
) STRICT`,
} as const;
export const PERSON_IDENTITY_TRIGGER_SQL: Readonly<Record<string, string>> = appendOnly(Object.fromEntries(
  Object.keys(PERSON_IDENTITY_SCHEMA_SQL).map((table) => [table, 'BOOK_PERSON_LEDGER_IMMUTABLE'])));

type SqlRow = Record<string, SQLOutputValue>;
const ACTOR = '本机编辑';
const INVALID = '书与人员的关联记录无效。';
const PERSON_TABLE = { author: ['authors', 'author_id'], editor: ['editor_profiles', 'editor_profile_id'] } as const;
const LIST = { author: 'authors', editor: 'editors' } as const;

export type LinkAct = 'confirmed' | 'distinguished' | 'chapters' | 'split' | 'withdrawn' | 'ended';
export interface PersonLink {
  readonly linkId: string; readonly bookId: string; readonly role: BookPersonRole; readonly signature: string; readonly ordinal: number;
  readonly peopleVersion: number; readonly position: number; readonly personId: string;
  readonly state: 'confirmed' | 'unsettled' | 'withdrawn' | 'ended'; readonly act: LinkAct;
  readonly chapters: ReadonlyArray<ResponsibleChapter>;
  readonly fromRevisionId: string | null; readonly throughRevisionId: string | null; readonly recordedAt: string; readonly digest: string;
}
type LinkFacts = Omit<PersonLink, 'digest'>;

export type PersonEvent = { readonly eventId: string; readonly recordedAt: string } & (
  | { readonly kind: 'merge'; readonly keptId: string; readonly joinedId: string; readonly kept: ReadonlyArray<string>; readonly joined: ReadonlyArray<string> }
  | { readonly kind: 'merge-undone'; readonly mergeId: string }
  /** Two signatures the editor told apart (`apart`), or the withdrawal of that word. It confirms neither of them. */
  | { readonly kind: 'distinct'; readonly signatures: readonly [PairedSignature, PairedSignature]; readonly apart: boolean; readonly personIds?: undefined }
  /** The earlier form, which had made a record for each side. */
  | { readonly kind: 'distinct'; readonly personIds: ReadonlyArray<string>; readonly signatures?: undefined }
  | { readonly kind: 'split'; readonly personIds: ReadonlyArray<string> });
export interface PairedSignature { readonly bookId: string; readonly name: string; readonly peopleVersion: number }
const pairKey = (pair: readonly PairedSignature[]): string => JSON.stringify(pair.map(({ bookId, name }) => [bookId, name]).sort());
type Act<Event> = Event extends PersonEvent ? Omit<Event, 'eventId' | 'recordedAt'> : never;
export type PersonEventAct = Act<PersonEvent>;

const linkRecord = (facts: LinkFacts, prior: string | null) => canonicalRecord({ schema: 'ai7.book-person-link/1', ...facts, actor: ACTOR, prior });
const eventRecord = (role: BookPersonRole, event: PersonEvent) => canonicalRecord({ schema: 'ai7.person-identity-event/1', role, ...event, actor: ACTOR });

/** The consecutive people versions, up to the newest or the given one, that carry a signature. */
export interface SignatureRun { readonly first: BookPeopleVersion; readonly last: BookPeopleVersion; readonly next: BookPeopleVersion | null }

/** How the person records of one kind hang together now: what was merged, divided and told apart. */
export class PersonGraph {
  readonly events: ReadonlyArray<PersonEvent>;
  readonly #parent = new Map<string, { id: string; at: string; mergeId: string }>();
  readonly #split = new Map<string, string>();
  /** Records told apart, and signatures told apart by the editor's last word on that pair. */
  readonly distinctRecords: Array<ReadonlyArray<string>> = [];
  readonly #apart = new Map<string, readonly [PairedSignature, PairedSignature]>();

  constructor(db: DatabaseSync, readonly role: BookPersonRole, schema: 'main' | 'src' = 'main') {
    this.events = (db.prepare(`SELECT * FROM ${schema}.person_identity_events WHERE role = ? ORDER BY sequence`).all(role) as SqlRow[]).map((row) => {
      const json = String(row.canonical_json);
      const { schema: _schema, role: _role, actor: _actor, ...event } = JSON.parse(json) as Record<string, unknown>;
      requireStore(sha256Hex(json) === row.sha256 && _role === role && event.eventId === row.event_id && event.kind === row.kind && event.recordedAt === row.recorded_at,
        'BOOK_PERSON_RECORD_INVALID', INVALID);
      return event as unknown as PersonEvent;
    });
    for (const event of this.events) {
      if (event.kind === 'merge') this.#parent.set(event.joinedId, { id: event.keptId, at: event.recordedAt, mergeId: event.eventId });
      else if (event.kind === 'merge-undone') { for (const [id, { mergeId }] of this.#parent) if (mergeId === event.mergeId) this.#parent.delete(id); }
      else if (event.kind === 'split') for (const id of event.personIds) this.#split.set(id, event.recordedAt);
      else if (event.personIds !== undefined) this.distinctRecords.push(event.personIds);
      else if (event.apart) this.#apart.set(pairKey(event.signatures), event.signatures);
      else this.#apart.delete(pairKey(event.signatures));
    }
  }

  /** From a link's own record to the one it stands for now, each with the time its earlier rules stop short of this Book. */
  path(personId: string): PersonRecordReach[] {
    const path: PersonRecordReach[] = [];
    let from: string | null = null;
    for (let id: string | undefined = personId; id !== undefined;) {
      const split: string | null = this.#split.get(id) ?? null;
      path.push({ personId: id, rulesFrom: from !== null && (split === null || from > split) ? from : split });
      const next = this.#parent.get(id);
      if (next !== undefined && (from === null || next.at > from)) from = next.at;
      id = next?.id;
      requireStore(path.length <= this.events.length + 1, 'BOOK_PERSON_RECORD_INVALID', INVALID);
    }
    return path;
  }
  root(personId: string): string { return this.path(personId).at(-1)!.personId; }
  parent(personId: string): { id: string; mergeId: string } | undefined { return this.#parent.get(personId); }
  standingMerge(mergeId: string): boolean { return [...this.#parent.values()].some((edge) => edge.mergeId === mergeId); }
  /** Every record that stands for this person now. */
  members(root: string): ReadonlySet<string> {
    return new Set([root, ...[...this.#parent.keys()].filter((id) => this.root(id) === root)]);
  }
  get distinctSignatures(): Iterable<readonly [PairedSignature, PairedSignature]> { return this.#apart.values(); }
  saidApart(pair: readonly [PairedSignature, PairedSignature]): boolean { return this.#apart.has(pairKey(pair)); }
}

/** One call's reading of the person records, each verified against its digest and the one before it. */
export class PersonRecords {
  readonly #versions = new Map<string, ReadonlyArray<BookPeopleVersion>>();
  readonly #links = new Map<string, ReadonlyArray<PersonLink>>();
  readonly #graphs = new Map<BookPersonRole, PersonGraph>();

  constructor(readonly db: DatabaseSync) {}

  /** A library read before its additive step holds no link: every signature is unlinked. */
  static present(db: DatabaseSync): boolean { return schemaHas(db, 'book_person_links'); }

  graph(role: BookPersonRole): PersonGraph {
    let graph = this.#graphs.get(role);
    if (graph === undefined) this.#graphs.set(role, graph = new PersonGraph(this.db, role));
    return graph;
  }
  versions(bookId: string): ReadonlyArray<BookPeopleVersion> {
    let versions = this.#versions.get(bookId);
    if (versions === undefined) this.#versions.set(bookId, versions = new BookPeople(this.db).versions(bookId));
    return versions;
  }
  signatures(bookId: string, role: BookPersonRole): ReadonlyArray<string> { return this.versions(bookId).at(-1)?.[LIST[role]] ?? []; }

  /** The run of versions that ends at `at` (the newest when left out), or `null` when that version does not carry the name. */
  run(bookId: string, role: BookPersonRole, name: string, at: number = this.versions(bookId).length - 1): SignatureRun | null {
    const versions = this.versions(bookId), carries = (index: number): boolean => versions[index]?.[LIST[role]].includes(name) ?? false;
    if (!carries(at)) return null;
    let first = at;
    while (carries(first - 1)) first -= 1;
    return { first: versions[first]!, last: versions[at]!, next: versions[at + 1] ?? null };
  }

  /** Every link of the Book, oldest first within a signature. */
  links(bookId: string): ReadonlyArray<PersonLink> {
    let links = this.#links.get(bookId);
    if (links === undefined) this.#links.set(bookId, links = this.#read('WHERE book_id = ?', bookId));
    return links;
  }
  /** Every link of one kind to any of these person records. */
  linkedBooks(role: BookPersonRole, personIds: ReadonlySet<string>): string[] {
    const [, id] = PERSON_TABLE[role];
    return this.db.prepare(`SELECT DISTINCT l.book_id FROM book_person_links l JOIN books b ON b.book_id = l.book_id
      WHERE l.${id} IN (SELECT value FROM json_each(?)) ORDER BY b.created_at, b.book_id`).all(JSON.stringify([...personIds])).map((row) => String(row.book_id));
  }
  #read(where: string, ...parameters: string[]): PersonLink[] {
    let before: PersonLink | null = null;
    return (this.db.prepare(`SELECT * FROM book_person_links ${where} ORDER BY role, signature, ordinal`).all(...parameters) as SqlRow[]).map((row) => {
      const json = String(row.canonical_json), record = JSON.parse(json) as Record<string, unknown>;
      const follows: PersonLink | null = before !== null && before.role === row.role && before.signature === row.signature ? before : null;
      requireStore(isRecord(record) && sha256Hex(json) === row.sha256 && record.linkId === row.link_id && record.bookId === row.book_id && record.role === row.role &&
        record.signature === row.signature && record.ordinal === row.ordinal && record.ordinal === (follows?.ordinal ?? 0) + 1 && record.prior === (follows?.digest ?? null) &&
        record.peopleVersion === row.people_version && record.position === row.position && record.personId === (row.author_id ?? row.editor_profile_id) &&
        record.state === row.state && record.recordedAt === row.recorded_at, 'BOOK_PERSON_RECORD_INVALID', INVALID);
      const { schema: _schema, actor: _actor, prior: _prior, ...facts } = record;
      return before = { ...(facts as unknown as LinkFacts), digest: String(row.sha256) };
    });
  }

  /** The link that holds for a signature now: the newest of the stretch the Book's people carry it, never one from before it left. */
  standing(bookId: string, role: BookPersonRole, name: string): PersonLink | null {
    const run = this.run(bookId, role, name);
    return run === null ? null : this.links(bookId).findLast((link) => link.role === role && link.signature === name && link.peopleVersion >= run.first.version) ?? null;
  }

  // ---- Appending, inside the caller's transaction ---------------------------------------------------------------------

  newPerson(role: BookPersonRole): string {
    const [table] = PERSON_TABLE[role], personId = randomUUID(), recordedAt = new Date().toISOString();
    const saved = canonicalRecord({ schema: role === 'author' ? 'ai7.author/1' : 'ai7.editor-profile/1', personId, actor: ACTOR, recordedAt });
    this.db.prepare(`INSERT INTO ${table} VALUES (?, ?, ?, ?)`).run(personId, recordedAt, saved.json, saved.digest);
    return personId;
  }

  link(bookId: string, role: BookPersonRole, name: string, next: { personId: string; state: PersonLink['state']; act: LinkAct; chapters?: ReadonlyArray<ResponsibleChapter>; run?: SignatureRun }): void {
    const run = next.run ?? this.run(bookId, role, name);
    requireStore(run !== null, 'BOOK_PERSON_GONE', '这位署名已不在本书人员中，请重新查看。');
    const prior = this.links(bookId).findLast((link) => link.role === role && link.signature === name);
    const { from, until } = this.held(bookId, run);
    const facts: LinkFacts = { linkId: randomUUID(), bookId, role, signature: name, ordinal: (prior?.ordinal ?? 0) + 1, peopleVersion: run.last.version,
      position: run.last[LIST[role]].indexOf(name) + 1, personId: next.personId, state: next.state, act: next.act, chapters: next.chapters ?? [],
      fromRevisionId: from?.revisionId ?? null, throughRevisionId: until?.revisionId ?? null, recordedAt: new Date().toISOString() };
    const saved = linkRecord(facts, prior?.digest ?? null);
    this.db.prepare('INSERT INTO book_person_links VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(facts.linkId, bookId, role, name, facts.ordinal, facts.peopleVersion,
      facts.position, role === 'author' ? next.personId : null, role === 'editor' ? next.personId : null, next.state, facts.fromRevisionId, facts.throughRevisionId,
      facts.recordedAt, saved.json, saved.digest);
    this.#links.delete(bookId);
  }

  append(role: BookPersonRole, act: PersonEventAct): void {
    const event = { ...act, eventId: randomUUID(), recordedAt: new Date().toISOString() } as PersonEvent, saved = eventRecord(role, event);
    this.db.prepare('INSERT INTO person_identity_events(event_id, role, kind, recorded_at, canonical_json, sha256) VALUES (?, ?, ?, ?, ?, ?)')
      .run(event.eventId, role, event.kind, event.recordedAt, saved.json, saved.digest);
    this.#graphs.delete(role);
  }

  /** The first and last manuscript version made while a run stood, the way the Book's people are read at a version's time. */
  held(bookId: string, run: SignatureRun): { from: { revisionId: string; createdAt: string } | null; until: { revisionId: string; createdAt: string } | null } {
    const revision = (where: string, order: 'ASC' | 'DESC', ...at: string[]) => {
      const row = this.db.prepare(`SELECT r.revision_id, r.created_at FROM manuscript_revisions r JOIN manuscripts m ON m.manuscript_id = r.manuscript_id
        WHERE m.book_id = ? AND m.role = 'primary' ${where} ORDER BY r.ordinal ${order} LIMIT 1`).get(bookId, ...at);
      return row === undefined ? null : { revisionId: String(row.revision_id), createdAt: String(row.created_at) };
    };
    // The first list a Book was given stands for the manuscript from its beginning.
    return { from: run.first.version === 1 ? revision('', 'ASC') : revision('AND r.created_at >= ?', 'ASC', run.first.recordedAt),
      until: run.next === null ? null : revision('AND r.created_at < ?', 'DESC', run.next.recordedAt) };
  }
}

/** 保存人员 took a name off the Book: the link that stood for it ends at the version the manuscript had reached. */
export function endLeftSignatures(db: DatabaseSync, bookId: string): void {
  const records = new PersonRecords(db), before = records.versions(bookId).length - 2;
  for (const role of ['author', 'editor'] as const) {
    for (const name of records.versions(bookId)[before]?.[LIST[role]] ?? []) {
      if (records.signatures(bookId, role).includes(name)) continue;
      const run = records.run(bookId, role, name, before)!;
      const link = records.links(bookId).findLast((entry) => entry.role === role && entry.signature === name && entry.peopleVersion >= run.first.version);
      if (link?.state === 'confirmed') records.link(bookId, role, name, { personId: link.personId, state: 'ended', act: 'ended', chapters: link.chapters, run });
    }
  }
}

/**
 * 合并图书: the person records a Book's links name come with it. The editor's merges and distinctions come only between records that are
 * all new here, or between Books that arrive together; nobody already in this library is joined to an arriving person by a file, or by a name (ADR 0116 §5). Called before the
 * rows are taken, it adds the records those merges pass through; what it answers appends the events once the rows are in.
 */
export function carryPersonEvents(db: DatabaseSync): () => number {
  const events: string[] = [];
  if (db.prepare("SELECT 1 FROM src.sqlite_schema WHERE type = 'table' AND name = 'person_identity_events'").get() === undefined) return () => 0;
  for (const role of ['author', 'editor'] as const) {
    const [table, id] = PERSON_TABLE[role], graph = new PersonGraph(db, role, 'src');
    const here = db.prepare(`SELECT 1 FROM main.${table} WHERE ${id} = ?`);
    const take = db.prepare(`INSERT OR IGNORE INTO temp.merge_rows (tbl, r) SELECT '${table}', rowid FROM src.${table} WHERE ${id} = ?`);
    const arriving = new Set(db.prepare(`SELECT p.${id} id FROM src.${table} p JOIN temp.merge_rows m ON m.tbl = '${table}' AND m.r = p.rowid`).all()
      .map((row) => String(row.id)).filter((personId) => here.get(personId) === undefined));
    const book = db.prepare('SELECT 1 FROM temp.merge_books WHERE book_id = ?');
    const merges = new Set<string>();
    for (const start of [...arriving]) {
      for (let edge = graph.parent(start); edge !== undefined && here.get(edge.id) === undefined; edge = graph.parent(edge.id)) {
        take.run(edge.id); arriving.add(edge.id); merges.add(edge.mergeId);
      }
    }
    for (const event of graph.events) {
      if (merges.has(event.eventId) || (event.kind === 'distinct' && (event.personIds?.every((personId) => arriving.has(personId)) ?? event.signatures!.every(({ bookId }) => book.get(bookId) !== undefined)))) events.push(event.eventId);
    }
  }
  return () => {
    for (const eventId of events) {
      db.prepare(`INSERT INTO main.person_identity_events(event_id, role, kind, recorded_at, canonical_json, sha256)
        SELECT event_id, role, kind, recorded_at, canonical_json, sha256 FROM src.person_identity_events WHERE event_id = ?`).run(eventId);
    }
    return events.length;
  };
}
