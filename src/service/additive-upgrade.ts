import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { UPGRADE_BACKUP_EXISTS, UPGRADE_BACKUP_FAILED, UPGRADE_BACKUP_UNSUPPORTED } from '../shared/data-version-labels.js';
import { BASELINE_SCHEMA_REVISION, isBaselineRevision, requireBaselineSchema, upgradeBaselineSchema, type BaselineSchemaRevision } from './baseline-schema.js';
import { DATA_VERSION, DataVersionLedger } from './data-version.js';
import { openPackageStore, writeDatabasePackage } from './database-exports.js';
import { verifyDatabasePackage } from './database-package-reader.js';
import { fileDigest, takeFreeName } from './manuscript-export.js';
import { ensureBackupLocation } from './scheduled-backups.js';
import { requireStore, StoreError } from './store-records.js';
import { preUpgradeBackupFileName } from './upgrade-backup.js';

async function saveOriginal(root: string, revision: BaselineSchemaRevision, softwareVersion: string): Promise<void> {
  const location = await ensureBackupLocation(root);
  const now = new Date();
  const partial = join(location, `.${randomUUID()}.ai7db.partial`);
  const reader = openPackageStore(join(root, 'store', 'ai7.sqlite'));
  try {
    const written = await writeDatabasePackage(reader, root, partial, () => ({
      origin: 'pre-upgrade-backup', createdAt: now.toISOString(),
      schemaRevision: revision, softwareVersion, dataVersion: DATA_VERSION,
    }));
    // Exercise the importer on the actual archive, including every external file and the old schema.
    await verifyDatabasePackage(partial, {
      dataRoot: root, expectedSha256: written.sha256,
      checkStore(copy) {
        requireBaselineSchema(copy, revision);
        requireStore(copy.prepare('PRAGMA integrity_check').get()?.integrity_check === 'ok' &&
          !copy.prepare('PRAGMA foreign_key_check').get(), 'UPGRADE_BACKUP_FAILED', UPGRADE_BACKUP_FAILED);
      },
    });
    // A converter or an interrupted first open may already own this second's name.
    for (let offset = 0; offset < 60; offset++) {
      const path = join(location, preUpgradeBackupFileName(new Date(now.getTime() + offset * 1000)));
      const result = await takeFreeName(partial, path);
      if (result === 'exists') continue;
      requireStore(result !== 'unsupported', 'UPGRADE_BACKUP_UNSUPPORTED', UPGRADE_BACKUP_UNSUPPORTED);
      requireStore(result === 'taken' && (await fileDigest(path))?.sha256 === written.sha256, 'UPGRADE_BACKUP_FAILED', UPGRADE_BACKUP_FAILED);
      return;
    }
    throw new StoreError('UPGRADE_BACKUP_EXISTS', UPGRADE_BACKUP_EXISTS);
  } finally {
    reader.close();
    await rm(partial, { force: true }).catch(() => undefined);
  }
}

/** SQLite publishes the additions and version together. Before commit a restart takes a fresh backup.
 * After commit the ordinary open can finish the marker, even if it still names the old revision. */
export async function upgradeAdditiveStore(db: DatabaseSync, root: string, softwareVersion: string): Promise<void> {
  db.exec('PRAGMA trusted_schema = OFF; PRAGMA synchronous = FULL; BEGIN IMMEDIATE');
  try {
    const revision = Number(db.prepare('PRAGMA user_version').get()?.user_version);
    requireStore(isBaselineRevision(revision), 'SCHEMA_UNSUPPORTED', '数据库版本不受支持。');
    requireBaselineSchema(db, revision);
    if (revision < BASELINE_SCHEMA_REVISION) {
      const versions = new DataVersionLedger(db);
      const previous = versions.standing().latest;
      try {
        await saveOriginal(root, revision, previous?.softwareVersion ?? softwareVersion);
      } catch (error) {
        if (error instanceof StoreError) throw error;
        throw new StoreError('UPGRADE_BACKUP_FAILED', UPGRADE_BACKUP_FAILED);
      }
      upgradeBaselineSchema(db, revision);
      versions.recordOpen({ softwareVersion, dataVersion: DATA_VERSION, schemaRevision: BASELINE_SCHEMA_REVISION });
    }
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}
