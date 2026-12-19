import { appendOnly } from './append-only.js';
import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { canonicalJson, canonicalRecord, isRecord, sha256Hex } from './analysis/canonical.js';
import { readSmallFile, writeAtomic } from './database-replacement.js';
import { DATA_VERSION_MARKER_UNREADABLE, DATA_VERSION_TRANSITION_REQUIRED, FOREIGN_DATABASE, newerDataVersionMessage, olderDataVersionMessage } from '../shared/data-version-labels.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * 数据版本 (Issue #433, plan slice S85a; V2-UX-DSTO-016; ADR 0079 §1). The Data Version is a compatibility contract, an
 * editor-visible integer apart from the software version: it changes only when older software could no longer read the
 * store, so an additive schema revision stays inside it. Before the freeze (§1.2) development stores were disposable; Data
 * Version 1 is the one the 1.0.0 development milestone boundary froze (Issue #967, below).
 *
 * Every store records it: schema revision 54 owns one ledger of the versions that opened the store — the software, the
 * Data Version and the schema revision — appended whenever one of them differs from the last, so a software update that
 * keeps the Data Version can say so. Each record is canonical and digested, appended once and never rewritten.
 *
 * S85b (ADR 0079 §1.1, §1.3, §1.4): every schema revision after the first release is classified additive or breaking, and a
 * breaking one raises the Data Version. An open that must raise it backs the data up first (`upgrade-backup.ts`), and the
 * record of that open carries the upgrade — from which Data Version, what changed, and the backup made — for the 版本 row.
 *
 * Issue #967 (wave 14 decision 2; ADR 0079 §1.2): Data Version 1 is frozen at the 1.0.0 development milestone boundary, at schema
 * revision 83. Every later revision is classified here, and a version number never authorizes a destructive migration: a
 * `breaking` class only changes the number and the words, while every migration stays forward and additive in code. The data
 * root also carries a version marker beside the store (ADR 0023), so an older build refuses newer data before it opens it.
 */

/** The Data Version this software reads and writes. A breaking migration — one older software could not read — raises it. */
export const DATA_VERSION = packageMetadata.ai7.dataVersion;
/** Whether the Data Version is frozen: since the 1.0.0 development milestone boundary (Issue #967; ADR 0079 §1.2). */
export const DATA_VERSION_FROZEN = true as const;

/** How a schema revision stands against the Data Version (ADR 0079 §1.1): additive stays inside it; breaking raises it by one. */
export type SchemaRevisionClass = 'additive' | 'breaking';

export interface ClassifiedSchemaRevision {
  readonly revision: number;
  readonly class: SchemaRevisionClass;
  /** What a breaking revision changes, in the editor's words: the 版本 row states it after the upgrade. */
  readonly change?: string;
}

/**
 * The last schema revision of Data Version 1 as the 1.0.0 development milestone boundary freezes it (Issue #967; ADR 0079 §1.2).
 * The revisions up to it were development stores and are never classified; it is a literal, so no later revision moves it.
 */
export const DATA_VERSION_BASELINE_REVISION: number = 83;

/**
 * Every schema revision after the baseline, classified (ADR 0079 §1.1): this list is what 「非必要不改」 means in code. Each new
 * revision from the freeze on is added here as additive or breaking, and a breaking one raises `DATA_VERSION` by one, which the
 * unit suite holds; a `breaking` class is the Owner's decision alone. Revision 84 adds independent model selections and
 * append-only translation-attempt metadata without rewriting existing records, so it remains inside Data Version 1. Revision 86
 * (Issue #1082) only adds the append-only learning signal, control and explicit memory relations, so it stays inside it too.
 * Revision 88 (Issue #1084) widens the review contract CHECKs over unchanged rows and adds append-only excluded findings.
 */
export const SCHEMA_REVISION_CLASSES: ReadonlyArray<ClassifiedSchemaRevision> = [
  { revision: 84, class: 'additive' },
  { revision: 85, class: 'additive' },
  { revision: 86, class: 'additive' },
  { revision: 87, class: 'additive' },
  { revision: 88, class: 'additive' },
  { revision: 89, class: 'additive' },
  { revision: 90, class: 'additive' },
  { revision: 91, class: 'additive' },
  { revision: 92, class: 'additive' },
  { revision: 93, class: 'additive' },
  { revision: 94, class: 'additive' },
  { revision: 95, class: 'additive' }, // #1164: append-only House word-list relation.
  { revision: 96, class: 'additive' }, // #1165: typed curation Task and enabled-learning origin CHECKs.
  { revision: 97, class: 'additive' }, // #1168: factual claim membership, reservations and recheck task modes.
  { revision: 98, class: 'additive' }, // #1170: editable version lineage, stops, choices and portable Plan snapshots.
  { revision: 99, class: 'additive' }, // #1173: the pre-installed composite 全文审校 v1 row.
  { revision: 100, class: 'additive' }, // #1175: structural edit kinds, the Apply kind and block lineage.
  { revision: 101, class: 'additive' }, // #1204: the note block kind and the note sources of imports.
  { revision: 102, class: 'additive' }, // #1205: split-paragraph pieces, structure choices and import lineage.
  { revision: 103, class: 'additive' }, // #1225: Zen, Claude 官方 and Gemini 官方 connection rows; every v32 production dialogue route.
  { revision: 104, class: 'additive' }, // #1226: the one 备用来源 selection row (103 is W22b-A2 #1225's).
  { revision: 105, class: 'additive' }, // #1282: independent role model and account catalogue columns.
  { revision: 106, class: 'additive' }, // #1284: deliverable draft target and origin checks.
  { revision: 107, class: 'additive' }, // #1290: immutable evidence summary successors after continuation.
  { revision: 108, class: 'additive' }, // #1312: persisted search source override, off by default.
  { revision: 109, class: 'additive' }, // #1378: remove per-type uniqueness without changing historical rows.
  { revision: 110, class: 'additive' }, // #1401: permit first factual range tasks without rewriting prior records.
  { revision: 111, class: 'additive' }, // #1412: the append-only 🔒 AI edit lock ledger; a store without locks reads as before.
  { revision: 112, class: 'additive' }, // #1427: editable derivative categories and workspace metadata.
  { revision: 113, class: 'additive' }, // #1428: inline revision journal/card links.
  { revision: 114, class: 'additive' }, // #1453: nullable independent role-default efforts.
  { revision: 115, class: 'additive' }, // #1455: instance-local immutable launch snapshots.
  { revision: 116, class: 'additive' }, // #1433: Book-owned review-run synthesis.
  // #1634 (ADR 0105 §4; Owner D3 and item 10): the folded baseline. Earlier AI7 cannot read it, so it is Data Version 2.
  { revision: 117, class: 'breaking', change: '数据整理为新的存储格式' },
  { revision: 118, class: 'additive' }, // #1768: background learning and review finding dialogue ledgers.
  { revision: 119, class: 'additive' }, // #1772: imported Skill execution events.
  { revision: 120, class: 'additive' }, // #1772: local drafts and retirement.
  { revision: 121, class: 'additive' }, // #1872: the Book's five-field editorial brief.
  { revision: 122, class: 'additive' }, // #1880, #1881, #1882: the review ledger, delivery drafts and built-in content choices.
  { revision: 123, class: 'additive' }, // #1905, #1908, #1912: Word replies, author agreements and the confirmed return.
  { revision: 124, class: 'additive' }, // #1934: confirmed authors and editors, their links to Books, merges and splits.
  { revision: 125, class: 'additive' }, // #1937: the two relations of 换模型试读.
];

/**
 * The schema revisions after the baseline that the classification does not name (Issue #967): each must be classified before
 * it ships. The unit suite runs it over every `*_SCHEMA_VERSION` constant of the service.
 */
export function unclassifiedRevisions(
  revisions: Iterable<number>,
  baseline: number = DATA_VERSION_BASELINE_REVISION,
  classes: ReadonlyArray<ClassifiedSchemaRevision> = SCHEMA_REVISION_CLASSES,
): number[] {
  const classified = new Set(classes.map((entry) => entry.revision));
  return [...new Set(revisions)].filter((revision) => revision > baseline && !classified.has(revision)).sort((a, b) => a - b);
}

/** The Data Version a store at `revision` holds: one more than 1 for every breaking revision it has passed. */
export function dataVersionAt(revision: number, classes: ReadonlyArray<ClassifiedSchemaRevision> = SCHEMA_REVISION_CLASSES): number {
  return 1 + classes.filter((entry) => entry.class === 'breaking' && entry.revision <= revision).length;
}

/** What each breaking revision after `fromRevision`, up to `toRevision`, changes: the upgrade the 版本 row states. */
export function breakingChanges(fromRevision: number, toRevision: number, classes: ReadonlyArray<ClassifiedSchemaRevision> = SCHEMA_REVISION_CLASSES): string[] {
  return classes.filter((entry) => entry.class === 'breaking' && entry.revision > fromRevision && entry.revision <= toRevision)
    .map((entry) => entry.change ?? '');
}

/** The one name form of a pre-upgrade backup (S85b), which a version record may name. */
export const PRE_UPGRADE_BACKUP_NAME = /^AI7 升级前备份 \d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2}\.ai7db$/u;

/** An upgrade of the data to a later Data Version (S85b): from where, what changed, and the backup made before it. */
export interface DataVersionUpgrade {
  readonly fromDataVersion: number;
  readonly fromSchemaRevision: number;
  /** The software that last opened the data before the upgrade; `null` for data from before its versions were recorded. */
  readonly fromSoftwareVersion: string | null;
  /** A compatible earlier backup when the immediate predecessor left an intermediate Data Version. */
  readonly rollback?: { readonly softwareVersion: string | null; readonly dataVersion: number; readonly schemaRevision: number;
    readonly backup: DataVersionUpgrade['backup'] };
  readonly changes: ReadonlyArray<string>;
  readonly backup: { readonly fileName: string; readonly byteLength: number; readonly sha256: string };
}
/** How many version records the answer lists, newest first. */
export const MAX_STORE_VERSIONS_LISTED = 20;

export const DATA_VERSION_SCHEMA_SQL = {
  store_versions: `CREATE TABLE store_versions (
  record_id TEXT PRIMARY KEY,
  ordinal INTEGER NOT NULL UNIQUE CHECK(ordinal >= 1),
  software_version TEXT NOT NULL CHECK(length(software_version) BETWEEN 1 AND 64),
  data_version INTEGER NOT NULL CHECK(data_version >= 1),
  schema_revision INTEGER NOT NULL CHECK(schema_revision >= 1),
  supersedes_record_id TEXT REFERENCES store_versions(record_id),
  recorded_at TEXT NOT NULL,
  canonical_json TEXT NOT NULL,
  sha256 TEXT NOT NULL UNIQUE CHECK(length(sha256) = 64),
  CHECK((ordinal = 1) = (supersedes_record_id IS NULL))
) STRICT`,
} as const;

export const DATA_VERSION_TRIGGER_SQL: Readonly<Record<string, string>> = appendOnly({
  store_versions: 'STORE_VERSIONS_IMMUTABLE',
});

export class DataVersionError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'DataVersionError';
  }
}

function requireDataVersion(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new DataVersionError(code, message);
}

type SqlRow = Record<string, SQLOutputValue>;

const RECORD_SCHEMA = 'ai7.store-version/1';
const INVALID = '数据版本记录已损坏。';
/**
 * A released or development software version: `0.1.0`, `0.1.0-beta.2`, or either with build metadata, `0.1.0+build.7` —
 * which SemVer allows and a release may carry (Issue #433 review).
 */
export const SOFTWARE_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,32})?(?:\+[0-9A-Za-z.-]{1,32})?$/u;

/**
 * How two software versions order by SemVer precedence (Issue #433 review): by major, minor and patch, a pre-release below
 * its release, pre-release identifiers numerically where both are numbers, and build metadata never counted.
 */
export function compareSoftwareVersions(left: string, right: string): number {
  const parse = (version: string): { core: number[]; pre: string[] } => {
    const [withoutBuild] = version.split('+');
    const dash = withoutBuild!.indexOf('-');
    const core = (dash < 0 ? withoutBuild! : withoutBuild!.slice(0, dash)).split('.').map(Number);
    return { core, pre: dash < 0 ? [] : withoutBuild!.slice(dash + 1).split('.') };
  };
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < 3; index += 1) {
    const difference = (a.core[index] ?? 0) - (b.core[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  if (a.pre.length === 0 || b.pre.length === 0) return a.pre.length === b.pre.length ? 0 : a.pre.length === 0 ? 1 : -1;
  for (let index = 0; index < Math.max(a.pre.length, b.pre.length); index += 1) {
    const x = a.pre[index];
    const y = b.pre[index];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const numeric = /^\d+$/u;
    if (numeric.test(x) && numeric.test(y)) {
      const difference = BigInt(x) - BigInt(y);
      if (difference !== 0n) return difference > 0n ? 1 : -1;
    } else if (numeric.test(x) !== numeric.test(y)) {
      return numeric.test(x) ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/** The software version this build is, from the package it ships in; refused when the package does not name one. */
export async function readSoftwareVersion(codeRoot: string): Promise<string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(join(codeRoot, 'package.json'), 'utf8')) as unknown;
  } catch {
    throw new DataVersionError('SOFTWARE_VERSION_UNAVAILABLE', '无法读取软件版本。');
  }
  const version = isRecord(parsed) ? parsed.version : undefined;
  requireDataVersion(typeof version === 'string' && SOFTWARE_VERSION.test(version), 'SOFTWARE_VERSION_UNAVAILABLE', '无法读取软件版本。');
  return version;
}

/** One version record: the software, the Data Version and the schema revision that opened the store, and when. */
export interface StoredVersion {
  readonly recordId: string;
  readonly ordinal: number;
  readonly softwareVersion: string;
  readonly dataVersion: number;
  readonly schemaRevision: number;
  readonly recordedAt: string;
  /** The upgrade this open made, when it raised the Data Version (S85b); `null` for every other record. */
  readonly upgrade: DataVersionUpgrade | null;
}

const DIGEST = /^[0-9a-f]{64}$/u;
const MAX_UPGRADE_CHANGES = 20;
const MAX_UPGRADE_CHANGE_CHARACTERS = 200;

/**
 * An upgrade as a record carries it, whole: its fields and no others, each of its kind, and below the record's Data Version. The
 * note an open leaves beside the store is read the same way (`upgrade-backup.ts`). A `rollback` names the earlier complete backup
 * that an unfinished upgrade's middle state falls back to, and that middle state does not share the Data Version (Issue #644):
 * the rollback's Data Version and schema revision are each strictly below the upgrade's own `fromDataVersion` and
 * `fromSchemaRevision`, as `predecessor` in `upgrade-backup.ts` always writes them.
 */
export function readUpgrade(value: unknown, dataVersion: number): DataVersionUpgrade {
  const keys = ['backup', 'changes', 'fromDataVersion', 'fromSchemaRevision', 'fromSoftwareVersion'];
  requireDataVersion(isRecord(value) && Object.keys(value).filter((key) => key !== 'rollback').sort().join(',') === keys.join(','), 'STORE_VERSION_RECORD_INVALID', INVALID);
  const { fromDataVersion, fromSchemaRevision, fromSoftwareVersion, changes, backup } = value;
  requireDataVersion(typeof fromDataVersion === 'number' && Number.isSafeInteger(fromDataVersion) && fromDataVersion >= 1 && fromDataVersion < dataVersion &&
    typeof fromSchemaRevision === 'number' && Number.isSafeInteger(fromSchemaRevision) && fromSchemaRevision >= 1 &&
    (fromSoftwareVersion === null || (typeof fromSoftwareVersion === 'string' && SOFTWARE_VERSION.test(fromSoftwareVersion))) &&
    Array.isArray(changes) && changes.length >= 1 && changes.length <= MAX_UPGRADE_CHANGES &&
    changes.every((change) => typeof change === 'string' && change.length >= 1 && change.length <= MAX_UPGRADE_CHANGE_CHARACTERS) &&
    isRecord(backup) && Object.keys(backup).sort().join(',') === 'byteLength,fileName,sha256' &&
    typeof backup.fileName === 'string' && PRE_UPGRADE_BACKUP_NAME.test(backup.fileName) &&
    typeof backup.byteLength === 'number' && Number.isSafeInteger(backup.byteLength) && backup.byteLength > 0 &&
    typeof backup.sha256 === 'string' && DIGEST.test(backup.sha256),
  'STORE_VERSION_RECORD_INVALID', INVALID);
  let rollback: DataVersionUpgrade['rollback'];
  if (Object.hasOwn(value, 'rollback')) {
    const prior = value.rollback;
    requireDataVersion(isRecord(prior) && Object.keys(prior).sort().join(',') === 'backup,dataVersion,schemaRevision,softwareVersion' &&
      typeof prior.dataVersion === 'number' && Number.isSafeInteger(prior.dataVersion) && prior.dataVersion >= 1 && prior.dataVersion < fromDataVersion &&
      typeof prior.schemaRevision === 'number' && Number.isSafeInteger(prior.schemaRevision) && prior.schemaRevision >= 1 && prior.schemaRevision < fromSchemaRevision &&
      (prior.softwareVersion === null || (typeof prior.softwareVersion === 'string' && SOFTWARE_VERSION.test(prior.softwareVersion))) &&
      isRecord(prior.backup) && Object.keys(prior.backup).sort().join(',') === 'byteLength,fileName,sha256' &&
      typeof prior.backup.fileName === 'string' && PRE_UPGRADE_BACKUP_NAME.test(prior.backup.fileName) &&
      typeof prior.backup.byteLength === 'number' && Number.isSafeInteger(prior.backup.byteLength) && prior.backup.byteLength > 0 &&
      typeof prior.backup.sha256 === 'string' && DIGEST.test(prior.backup.sha256), 'STORE_VERSION_RECORD_INVALID', INVALID);
    rollback = { softwareVersion: prior.softwareVersion, dataVersion: prior.dataVersion, schemaRevision: prior.schemaRevision,
      backup: { fileName: prior.backup.fileName, byteLength: prior.backup.byteLength, sha256: prior.backup.sha256 } };
  }
  return {
    fromDataVersion,
    fromSchemaRevision,
    fromSoftwareVersion,
    changes: [...(changes as string[])],
    backup: { fileName: backup.fileName, byteLength: backup.byteLength, sha256: backup.sha256 },
    ...(rollback === undefined ? {} : { rollback }),
  };
}

export class DataVersionLedger {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /** Every record in order, each verified: its digest, its record against its row, and its place in the chain. */
  *history(): IterableIterator<StoredVersion> {
    const rows = this.#db.prepare('SELECT * FROM store_versions ORDER BY ordinal').iterate() as IterableIterator<SqlRow>;
    let before: StoredVersion | null = null;
    for (const row of rows) {
      const json = String(row.canonical_json);
      requireDataVersion(sha256Hex(json) === String(row.sha256), 'STORE_VERSION_RECORD_INVALID', INVALID);
      const record = JSON.parse(json) as unknown;
      const ordinal = Number(row.ordinal);
      requireDataVersion(isRecord(record) && record.schema === RECORD_SCHEMA && record.recordId === row.record_id && record.ordinal === ordinal &&
        record.softwareVersion === row.software_version && record.dataVersion === Number(row.data_version) &&
        record.schemaRevision === Number(row.schema_revision) && record.recordedAt === row.recorded_at &&
        (record.supersedes ?? null) === (row.supersedes_record_id ?? null) && (record.supersedes ?? null) === (before?.recordId ?? null) &&
        ordinal === (before?.ordinal ?? 0) + 1,
      'STORE_VERSION_RECORD_INVALID', INVALID);
      const dataVersion = Number(row.data_version);
      const upgrade = 'upgrade' in record ? readUpgrade(record.upgrade, dataVersion) : null;
      // An upgrade is made by the open that raised the Data Version, from the Data Version the record before it holds — or, for
      // data whose earlier versions were never recorded, from what its schema revision held.
      requireDataVersion(upgrade === null || before === null || before.dataVersion === upgrade.fromDataVersion,
        'STORE_VERSION_RECORD_INVALID', INVALID);
      const entry: StoredVersion = {
        recordId: String(row.record_id),
        ordinal,
        softwareVersion: String(row.software_version),
        dataVersion,
        schemaRevision: Number(row.schema_revision),
        recordedAt: String(row.recorded_at),
        upgrade,
      };
      before = entry;
      yield entry;
    }
  }

  /**
   * Validate the whole ledger, retaining only the current record, latest software transition, newest twenty records and newest
   * twenty upgrades (S85b).
   */
  standing(): {
    latest: StoredVersion | null;
    recent: StoredVersion[];
    upgrades: StoredVersion[];
    update: ReturnType<typeof latestSoftwareUpdate>;
    count: number;
  } {
    let latest: StoredVersion | null = null;
    let update: ReturnType<typeof latestSoftwareUpdate> = null;
    const recent: StoredVersion[] = [];
    const upgrades: StoredVersion[] = [];
    for (const entry of this.history()) {
      if (latest !== null && latest.softwareVersion !== entry.softwareVersion) update = latestSoftwareUpdate([latest, entry]);
      latest = entry;
      recent.push(entry);
      if (recent.length > MAX_STORE_VERSIONS_LISTED) recent.shift();
      if (entry.upgrade !== null) {
        upgrades.push(entry);
        if (upgrades.length > MAX_STORE_VERSIONS_LISTED) upgrades.shift();
      }
    }
    return { latest, recent: recent.reverse(), upgrades: upgrades.reverse(), update, count: latest?.ordinal ?? 0 };
  }

  /**
   * Whether a record already holds exactly `upgrade`, the ledger read as a stream: the whole upgrade is compared, never its
   * backup's digest alone, so no other upgrade is ever taken for it.
   */
  #holds(upgrade: DataVersionUpgrade): boolean {
    const wanted = canonicalJson(upgrade);
    for (const entry of this.history()) {
      if (entry.upgrade !== null && canonicalJson(entry.upgrade) === wanted) return true;
    }
    return false;
  }

  /**
   * An upgrade another open made and never recorded, inside the caller's transaction: appended as the record that open would
   * have written. When a record already holds it, nothing is appended at all: that record is the open's that made it, and this
   * open is recorded by its own (Issue #433 review). Answers whether it appended.
   */
  recordCarried(input: {
    readonly softwareVersion: string;
    readonly dataVersion: number;
    readonly schemaRevision: number;
    readonly upgrade: DataVersionUpgrade;
  }): boolean {
    return !this.#holds(input.upgrade) && this.recordOpen(input);
  }

  /**
   * The versions that opened the store now, inside the caller's transaction: appended when the software, the Data Version or
   * the schema revision differs from the last record, and nothing otherwise. An open that raised the Data Version names the
   * upgrade it made (S85b). Answers whether it appended.
   */
  recordOpen(input: {
    readonly softwareVersion: string;
    readonly dataVersion: number;
    readonly schemaRevision: number;
    readonly upgrade?: DataVersionUpgrade | null;
  }): boolean {
    requireDataVersion(SOFTWARE_VERSION.test(input.softwareVersion) && Number.isSafeInteger(input.dataVersion) && input.dataVersion >= 1 &&
      Number.isSafeInteger(input.schemaRevision) && input.schemaRevision >= 1, 'STORE_VERSION_INVALID', '数据版本记录无效。');
    // An upgrade already recorded is not recorded twice: an open stopped after recording it and before clearing its note brings
    // the same upgrade again, perhaps with earlier ones it recorded before it (Issue #433 review).
    const given = input.upgrade ?? null;
    const upgrade = given !== null && this.#holds(given) ? null : given;
    const { latest, count } = this.standing();
    if (upgrade !== null) readUpgrade(upgrade, input.dataVersion);
    if (upgrade === null && latest !== null && latest.softwareVersion === input.softwareVersion && latest.dataVersion === input.dataVersion &&
      latest.schemaRevision === input.schemaRevision) return false;
    const recordId = randomUUID();
    const ordinal = count + 1;
    const recordedAt = new Date().toISOString();
    const record = canonicalRecord({
      schema: RECORD_SCHEMA,
      recordId,
      ordinal,
      softwareVersion: input.softwareVersion,
      dataVersion: input.dataVersion,
      schemaRevision: input.schemaRevision,
      supersedes: latest?.recordId ?? null,
      recordedAt,
      ...(upgrade === null ? {} : { upgrade }),
    });
    this.#db.prepare(
      `INSERT INTO store_versions(record_id, ordinal, software_version, data_version, schema_revision, supersedes_record_id, recorded_at, canonical_json, sha256)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(recordId, ordinal, input.softwareVersion, input.dataVersion, input.schemaRevision, latest?.recordId ?? null, recordedAt, record.json, record.digest);
    return true;
  }
}

/**
 * The latest software change the store has seen, if any (DSTO-016): from which version to which, and whether the Data
 * Version stayed — as it does for every update of this software, which has only one.
 */
export function latestSoftwareUpdate(history: ReadonlyArray<StoredVersion>): {
  readonly from: string;
  readonly to: string;
  /** Whether the later software is newer, earlier — an older build opened the store again — or of the same precedence. */
  readonly direction: 'newer' | 'earlier' | 'same';
  readonly fromDataVersion: number;
  readonly toDataVersion: number;
  readonly recordedAt: string;
} | null {
  for (let index = history.length - 1; index > 0; index -= 1) {
    const now = history[index]!;
    const before = history[index - 1]!;
    if (now.softwareVersion !== before.softwareVersion) {
      const order = compareSoftwareVersions(now.softwareVersion, before.softwareVersion);
      return {
        from: before.softwareVersion,
        to: now.softwareVersion,
        direction: order > 0 ? 'newer' : order < 0 ? 'earlier' : 'same',
        fromDataVersion: before.dataVersion,
        toDataVersion: now.dataVersion,
        recordedAt: now.recordedAt,
      };
    }
  }
  return null;
}

// ---- 数据版本标记 (Issue #967; ADR 0023 "the data root carries a version marker so an older build refuses newer data") ----

/**
 * The data root's version marker, beside the store it describes: `store/ai7-data-version.json`. It names the Data Version, the
 * schema revision and the software that last opened the data, and when — never a secret, never a path. Each open writes it
 * whole, create or replace, once the store has opened; the next open reads it before anything touches the store, so an older
 * build facing newer data refuses it rather than opening it. A database package carries only `store/ai7.sqlite` under `store/`: its
 * package's manifest is its own version marker, and the open after an import writes the data root's afresh.
 */
export const DATA_VERSION_MARKER_FILE = 'ai7-data-version.json' as const;
/** No marker AI7 writes comes near this: four short fields. */
const MAX_MARKER_BYTES = 4096;
const MARKER_KEYS = 'dataVersion,schemaRevision,softwareVersion,writtenAt';
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

export interface DataVersionMarker {
  readonly dataVersion: number;
  readonly schemaRevision: number;
  readonly softwareVersion: string;
  readonly writtenAt: string;
}

export function dataVersionMarkerPath(dataRoot: string): string {
  return join(dataRoot, 'store', DATA_VERSION_MARKER_FILE);
}

function unreadableMarker(): DataVersionError {
  return new DataVersionError('DATA_VERSION_MARKER_UNREADABLE', DATA_VERSION_MARKER_UNREADABLE);
}

/** A marker as AI7 writes it: its four fields and no others, each of its kind. Anything else is refused, never taken as none. */
export function readDataVersionMarkerText(text: string): DataVersionMarker {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw unreadableMarker();
  }
  if (!isRecord(value) || Object.keys(value).sort().join(',') !== MARKER_KEYS) throw unreadableMarker();
  const { dataVersion, schemaRevision, softwareVersion, writtenAt } = value;
  if (typeof dataVersion !== 'number' || !Number.isSafeInteger(dataVersion) || dataVersion < 1 ||
    typeof schemaRevision !== 'number' || !Number.isSafeInteger(schemaRevision) || schemaRevision < 1 ||
    typeof softwareVersion !== 'string' || !SOFTWARE_VERSION.test(softwareVersion) ||
    typeof writtenAt !== 'string' || !INSTANT.test(writtenAt) || Number.isNaN(Date.parse(writtenAt)) ||
    new Date(writtenAt).toISOString() !== writtenAt) throw unreadableMarker();
  return { dataVersion, schemaRevision, softwareVersion, writtenAt };
}

/** The data root's marker, `null` only when there is none; one that is not a small regular file AI7 wrote is refused. */
export async function readDataVersionMarker(dataRoot: string): Promise<DataVersionMarker | null> {
  let text: string | null;
  try {
    text = await readSmallFile(dataVersionMarkerPath(dataRoot), MAX_MARKER_BYTES);
  } catch {
    throw unreadableMarker();
  }
  return text === null ? null : readDataVersionMarkerText(text);
}

/**
 * Refuse data a newer AI7 wrote, before anything opens it (ADR 0023): a marker of a later Data Version than this software's, or
 * of a schema revision this software does not know. A marker of the same or an earlier Data Version opens as ever.
 */
export function refuseNewerDataVersion(marker: DataVersionMarker, reader: { readonly dataVersion: number; readonly schemaRevision: number }): void {
  if (marker.dataVersion > reader.dataVersion || marker.schemaRevision > reader.schemaRevision) {
    throw new DataVersionError('DATA_VERSION_NEWER',
      newerDataVersionMessage(marker.dataVersion, marker.schemaRevision));
  }
}

/**
 * Refuse data an earlier AI7 wrote (#1634; ADR 0105 §4): a store of an earlier Data Version is no longer brought up to date as it
 * opens, so it is refused before anything touches it — by its marker, or, for a store without one, by the revision its own files
 * hold. Nothing is created, converted, backed up or marked.
 */
export function refuseOlderDataVersion(
  marker: DataVersionMarker | null,
  revisionOnDisk: number | null,
  reader: { readonly dataVersion: number },
  classes: ReadonlyArray<ClassifiedSchemaRevision> = SCHEMA_REVISION_CLASSES,
): void {
  const older = marker !== null && marker.dataVersion < reader.dataVersion ? marker.dataVersion
    : revisionOnDisk !== null && revisionOnDisk > 0 && dataVersionAt(revisionOnDisk, classes) < reader.dataVersion
      ? dataVersionAt(revisionOnDisk, classes) : null;
  if (older !== null) {
    if (revisionOnDisk !== null && revisionOnDisk > 0 && revisionOnDisk < 116) {
      throw new DataVersionError('DATA_VERSION_TRANSITION_REQUIRED', DATA_VERSION_TRANSITION_REQUIRED);
    }
    if (revisionOnDisk !== 116) throw unreadableMarker();
    throw new DataVersionError('DATA_VERSION_OLDER', olderDataVersionMessage(older));
  }
}

const SQLITE_MAGIC = 'SQLite format 3' + String.fromCharCode(0);
const USER_VERSION_OFFSET = 60;

/**
 * The schema revision a store's own files hold, read as bytes without opening SQLite, so reading it changes nothing (#1634): the
 * `user_version` of page 1 — from the last committed copy of page 1 in the write-ahead log when the log holds one (a store whose
 * writer stopped before a checkpoint), else from the database file. `0` for an absent or empty store; `null` when the file is
 * not an SQLite database, which the open itself then refuses. A database that holds any schema object but no revision was not
 * made by AI7 — every store AI7 makes is stamped in the transaction that builds it — and is refused here, as it lies.
 */
export function storeRevisionOnDisk(databasePath: string): number | null {
  const header = readPrefix(databasePath, PAGE_ONE_PREFIX);
  if (header !== null && header.length > 0 && (header.length < 100 || header.toString('latin1', 0, 16) !== SQLITE_MAGIC)) return null;
  const page = committedPageOne(`${databasePath}-wal`) ?? (header === null || header.length === 0 ? null : header);
  if (page === null) return 0;
  const revision = page.readUInt32BE(USER_VERSION_OFFSET);
  if (revision === 0 && !emptySchema(page)) throw new DataVersionError('DATA_STORE_FOREIGN', FOREIGN_DATABASE);
  return revision;
}

/** The 100-byte header and page 1's b-tree header: enough to read the revision and whether the schema holds anything. */
const PAGE_ONE_PREFIX = 108;

/** Page 1 is the schema's b-tree: empty while it is a leaf with no cell. */
function emptySchema(page: Buffer): boolean {
  return page.length >= PAGE_ONE_PREFIX && page[100] === 0x0d && page.readUInt16BE(103) === 0;
}

function readPrefix(path: string, length: number): Buffer | null {
  let handle: number;
  try { handle = openSync(path, 'r'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    const buffer = Buffer.alloc(length);
    return buffer.subarray(0, readSync(handle, buffer, 0, length, 0));
  } finally {
    closeSync(handle);
  }
}

/**
 * The last committed copy of page 1 in the write-ahead log, its frames read as SQLite itself validates them: their salts, and
 * the running checksum from the log header on. `null` when the log is absent, empty, or commits no page 1.
 */
function committedPageOne(walPath: string): Buffer | null {
  let handle: number;
  try { handle = openSync(walPath, 'r'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    const header = Buffer.alloc(32);
    if (readSync(handle, header, 0, 32, 0) < 32) return null;
    const magic = header.readUInt32BE(0);
    if (magic !== 0x377f0682 && magic !== 0x377f0683) return null;
    const bigEndian = magic === 0x377f0683;
    const pageSize = header.readUInt32BE(8) === 1 ? 65536 : header.readUInt32BE(8);
    if (pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0) return null;
    let sum = walChecksum(header.subarray(0, 24), bigEndian, [0, 0]);
    if (sum[0] !== header.readUInt32BE(24) || sum[1] !== header.readUInt32BE(28)) return null;
    const frame = Buffer.alloc(24 + pageSize);
    let pending: Buffer | null = null;
    let committed: Buffer | null = null;
    for (let offset = 32; readSync(handle, frame, 0, frame.length, offset) === frame.length; offset += frame.length) {
      if (frame.readUInt32BE(8) !== header.readUInt32BE(16) || frame.readUInt32BE(12) !== header.readUInt32BE(20)) break;
      sum = walChecksum(frame.subarray(24), bigEndian, walChecksum(frame.subarray(0, 8), bigEndian, sum));
      if (sum[0] !== frame.readUInt32BE(16) || sum[1] !== frame.readUInt32BE(20)) break;
      if (frame.readUInt32BE(0) === 1) pending = Buffer.from(frame.subarray(24, 24 + PAGE_ONE_PREFIX));
      if (frame.readUInt32BE(4) !== 0) { if (pending !== null) committed = pending; pending = null; }
    }
    return committed;
  } finally {
    closeSync(handle);
  }
}

function walChecksum(data: Buffer, bigEndian: boolean, [first, second]: readonly [number, number] | number[]): [number, number] {
  let s0 = first; let s1 = second;
  for (let index = 0; index < data.length; index += 8) {
    const x0 = bigEndian ? data.readUInt32BE(index) : data.readUInt32LE(index);
    const x1 = bigEndian ? data.readUInt32BE(index + 4) : data.readUInt32LE(index + 4);
    s0 = (s0 + x0 + s1) >>> 0;
    s1 = (s1 + x1 + s0) >>> 0;
  }
  return [s0, s1];
}

/**
 * The marker as it stands now, for the 版本 row (Issue #967): `present` only while a marker AI7 wrote is there — a regular file,
 * small, that reads whole — and then when and by which software it was written.
 */
export function inspectDataVersionMarker(dataRoot: string): { present: boolean; writtenAt: string | null; softwareVersion: string | null } {
  try {
    const path = dataVersionMarkerPath(dataRoot);
    const held = lstatSync(path);
    if (!held.isFile() || held.size > MAX_MARKER_BYTES) return { present: false, writtenAt: null, softwareVersion: null };
    const marker = readDataVersionMarkerText(readFileSync(path, 'utf8'));
    return { present: true, writtenAt: marker.writtenAt, softwareVersion: marker.softwareVersion };
  } catch {
    return { present: false, writtenAt: null, softwareVersion: null };
  }
}

/** Write the marker whole, create or replace, once the store has opened: a marker half written is never left in its place. */
export async function writeDataVersionMarker(dataRoot: string, marker: DataVersionMarker): Promise<void> {
  readDataVersionMarkerText(JSON.stringify(marker));
  await writeAtomic(dataVersionMarkerPath(dataRoot), `${canonicalJson(marker)}\n`);
}
