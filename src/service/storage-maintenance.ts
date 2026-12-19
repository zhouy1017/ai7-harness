import { createCanonicalExternalDataRoot } from '../shared/data-root.js';
import { readBuiltIdentity } from '../shared/read-build-identity.js';
import { STORAGE_FAILURES, storageFailureMessage } from '../shared/data-version-labels.js';
import { beginUpgrade, beginUpgradeRollback, checkUpgradeRollback, resumeUpgrade, upgradePreflight } from './in-app-upgrade.js';

export async function runStorageMaintenance(args: string[], codeRoot: string): Promise<void> {
  try {
    if (args.length !== 2) throw new Error('Invalid maintenance arguments');
    const root = await createCanonicalExternalDataRoot(args[1]!, codeRoot);
    const { softwareVersion } = await readBuiltIdentity(codeRoot);
    const reportStage = (stage: string) => process.stderr.write(`AI7_UPGRADE_STAGE/${stage}\n`);
    let result = { restored: false, message: '' };
    switch (args[0]) {
      case 'preflight': {
        const counts = await upgradePreflight(root);
        process.stdout.write(JSON.stringify({ ok: true, ...result, counts }));
        return;
      }
      case 'check-rollback': await checkUpgradeRollback(root); break;
      case 'rollback':
        await beginUpgradeRollback(root);
        result = await resumeUpgrade(root, softwareVersion) ?? result;
        break;
      case 'upgrade':
      case 'resume':
        if (args[0] === 'upgrade') await beginUpgrade(root);
        result = await resumeUpgrade(root, softwareVersion, undefined, undefined, reportStage) ?? result;
        break;
      default: throw new Error('Invalid maintenance operation');
    }
    process.stdout.write(JSON.stringify({ ok: true, ...result }));
  } catch (error) {
    const code = (error as { code?: string } | null)?.code ?? '';
    const message = maintenanceFailure(code, error instanceof Error ? error.message : '');
    process.stdout.write(JSON.stringify({ ok: false, message }));
  }
}

function maintenanceFailure(code: string, detail: string): string {
  switch (code) {
    case 'UPGRADE_SPACE': {
      const message = storageFailureMessage(detail);
      return message === STORAGE_FAILURES.interrupted ? STORAGE_FAILURES.space : message;
    }
    case 'UPGRADE_SOURCE_INVALID':
    case 'PROCEDURE_RECORD_INVALID': return STORAGE_FAILURES.source;
    case 'UPGRADE_SOURCE_CHANGED': return STORAGE_FAILURES.changed;
    case 'UPGRADE_STORE_MISSING':
    case 'UPGRADE_FILES_INVALID':
    case 'UPGRADE_MISMATCH':
    case 'DATABASE_SOURCE_DAMAGED': return STORAGE_FAILURES.files;
    case 'UPGRADE_BACKUP_FAILED':
    case 'UPGRADE_BACKUP_EXISTS':
    case 'UPGRADE_BACKUP_UNSUPPORTED': return STORAGE_FAILURES.backup;
    default: return STORAGE_FAILURES.interrupted;
  }
}
