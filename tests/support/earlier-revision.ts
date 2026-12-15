import type { DatabaseSync } from 'node:sqlite';
import { baselineSchemaObjects, type BaselineSchemaRevision } from '../../src/service/baseline-schema.js';

/**
 * Takes a store back to the exact structure of an earlier additive revision: every object a later revision added is dropped with
 * what it held, and the version is the earlier one. The product's own steps then bring it forward, as they do for an editor's file.
 */
export function asEarlierRevision(db: DatabaseSync, revision: BaselineSchemaRevision): string[] {
  const kept = new Set(baselineSchemaObjects(revision).map((object) => object.name));
  const later = baselineSchemaObjects().filter((object) => !kept.has(object.name)).reverse();
  db.exec('PRAGMA foreign_keys = OFF');
  for (const object of later) db.exec(`DROP ${object.type.toUpperCase()} ${object.name}`);
  db.exec(`PRAGMA user_version = ${revision}`);
  return later.filter((object) => object.type === 'table').map((object) => object.name);
}
