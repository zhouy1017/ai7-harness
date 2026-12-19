/** Startup refusals that may cross the service boundary: fixed words and version numbers only, never arbitrary error text. */
export const DATA_VERSION_STARTUP_TITLE = '无法打开数据';
export const DATA_VERSION_STARTUP_CLOSE = '关闭';
export const DATA_VERSION_TRANSITION_REQUIRED = '这份书库需要先用 AI7 0.7.3 过渡。请保留原件，用 0.7.3 打开副本并关闭，再用当前版本打开升级后的副本。';
export const NEWER_LIBRARY = '这份书库需要更新的 AI7。请使用上次保存它的版本或更新版本打开，保留现有书库。';
export const UNREADABLE_LIBRARY = '无法核对这份书库的内容。请保留原件，确认书库文件完整且可以读取，或换用已核对的备份。';

export const STORAGE_FAILURES = {
  source: '无法核对这份旧书库的格式。请保留原件，检查是否复制完整，或换用其他备份。',
  changed: '书库在准备期间发生了变化。请先关闭其他版本的 AI7，再重新打开书库。',
  files: '书库中有文件缺失或无法核对。请检查原来的书库是否完整，或换用已核对的备份。',
  backup: '无法新建或核对升级前备份。请检查备份位置的可用空间和写入权限，再重新启动 AI7。',
  space: '可用空间不足。请腾出磁盘空间，再重新启动 AI7。',
  interrupted: '上次书库操作未完成。请保留现有书库和备份，确认文件没有被移动，再重新启动 AI7。',
} as const;

export function storageFailureMessage(message: string): string {
  return Object.values(STORAGE_FAILURES).some(value => message === value) ||
    /^(?:磁盘空间不足，还差 \d{1,12} MB。释放空间后再(?:继续)?升级。|回退的临时文件空间不足，还差 \d{1,12} MB。)$/u.test(message)
    ? message : STORAGE_FAILURES.interrupted;
}
export const DATA_VERSION_MARKER_UNREADABLE = '这份数据的数据版本标记无法读取：AI7 没有打开这份数据，也没有改动它。请使用写入这份数据的 AI7 打开，或从备份恢复。';
export const DATA_VERSION_MARKER_UNWRITABLE = '无法写入这份数据的数据版本标记：AI7 没有打开这份数据。请确认数据文件夹可以写入，再启动 AI7。';
export const FOREIGN_DATABASE = '数据文件夹里有一个不是 AI7 建立的数据库：AI7 没有打开它，也没有改动它。';
export const UPGRADE_BACKUP_FAILED = '升级前备份没有完成：AI7 没有升级这份数据，也没有打开它。请确认备份位置可以写入、空间足够，再启动 AI7。';
export const UPGRADE_BACKUP_EXISTS = '备份位置里已经有一个同名的文件，升级前备份没有完成：AI7 没有升级这份数据，也没有打开它。请稍后再启动 AI7。';
export const UPGRADE_BACKUP_UNSUPPORTED = '备份位置所在的磁盘不能安全地新建文件，升级前备份没有完成：AI7 没有升级这份数据，也没有打开它。';

export function newerDataVersionMessage(dataVersion: number, schemaRevision: number): string {
  return `这份数据来自更新的 AI7（数据版本 ${dataVersion} / 数据库修订 ${schemaRevision}），请使用更新的 AI7 打开。`;
}

/** Data an earlier AI7 wrote, refused before anything touches it (#1634). */
export function olderDataVersionMessage(dataVersion: number): string {
  return `这份书库的数据版本是 ${dataVersion}，需要升级才能打开。早于 0.7.2 的书库请先用 0.7.3 打开。`;
}

/** Accept only the exact, bounded storage refusals owned here, on both sides of startup IPC. */
export function dataVersionStartupRefusal(code: unknown, message: unknown): { code: string; message: string } | null {
  if (typeof code !== 'string' || typeof message !== 'string') return null;
  if ((code === 'DATA_VERSION_MARKER_UNREADABLE' && message === DATA_VERSION_MARKER_UNREADABLE) ||
    (code === 'DATA_VERSION_TRANSITION_REQUIRED' && message === DATA_VERSION_TRANSITION_REQUIRED) ||
    (code === 'SCHEMA_UNSUPPORTED' && message === NEWER_LIBRARY) ||
    (code === 'SCHEMA_INVALID' && message === UNREADABLE_LIBRARY) ||
    (code === 'DATA_VERSION_MARKER_UNWRITABLE' && message === DATA_VERSION_MARKER_UNWRITABLE) ||
    (code === 'DATA_STORE_FOREIGN' && message === FOREIGN_DATABASE) ||
    (code === 'UPGRADE_BACKUP_FAILED' && message === UPGRADE_BACKUP_FAILED) ||
    (code === 'UPGRADE_BACKUP_EXISTS' && message === UPGRADE_BACKUP_EXISTS) ||
    (code === 'UPGRADE_BACKUP_UNSUPPORTED' && message === UPGRADE_BACKUP_UNSUPPORTED)) return { code, message };
  if (code === 'DATA_VERSION_OLDER') {
    const older = /^这份书库的数据版本是 ([1-9]\d{0,15})，/u.exec(message);
    return older !== null && Number.isSafeInteger(Number(older[1])) && message === olderDataVersionMessage(Number(older[1])) ? { code, message } : null;
  }
  if (code !== 'DATA_VERSION_NEWER') return null;
  const numbers = /^这份数据来自更新的 AI7（数据版本 ([1-9]\d{0,15}) \/ 数据库修订 ([1-9]\d{0,15})），请使用更新的 AI7 打开。$/u.exec(message);
  if (numbers === null || !numbers.slice(1).every((value) => Number.isSafeInteger(Number(value)))) return null;
  return { code, message };
}

/** Only a validated older-version refusal can enter the converter's read-only preflight. */
export function storageStartupAction(code: unknown, message: unknown) {
  const refusal = dataVersionStartupRefusal(code, message);
  if (!refusal) return null;
  switch (refusal.code) {
    case 'DATA_VERSION_OLDER':
      return { kind: 'upgrade' as const };
    case 'DATA_VERSION_TRANSITION_REQUIRED':
      return { kind: 'close' as const, title: '请先用过渡版本打开', message: DATA_VERSION_TRANSITION_REQUIRED };
    case 'DATA_VERSION_NEWER':
    case 'SCHEMA_UNSUPPORTED':
      return { kind: 'close' as const, title: '请更新 AI7', message: NEWER_LIBRARY };
    case 'DATA_VERSION_MARKER_UNREADABLE':
      return { kind: 'close' as const, title: '无法核对书库版本',
        message: '书库的版本标记缺失内容或无法读取。AI7 没有改动书库。请保留原件，核对文件是否复制完整，或从备份恢复。' };
    case 'DATA_VERSION_MARKER_UNWRITABLE':
      return { kind: 'close' as const, title: '书库版本未能保存',
        message: '请确认书库所在位置可以写入并有可用空间，然后重新启动 AI7。请保留升级前的备份。' };
    default:
      return { kind: 'close' as const, title: DATA_VERSION_STARTUP_TITLE, message: refusal.message };
  }
}
