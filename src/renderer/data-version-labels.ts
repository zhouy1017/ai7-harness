import { technicalWords } from './technical-layer.js';
import type { DataVersionProjection, DataVersionUpgradeProjection, StoreVersionProjection } from '../shared/protocol.js';

/**
 * 设置 › 数据与存储's 版本 (Issue #433, plan slice S85a; V2-UX-DSTO-016; ADR 0079 §1): the software version and the Data
 * Version apart, what the Data Version promises and whether it is frozen yet, the latest software update, and the store's
 * version records. Pure, so the unit suite pins every one.
 */

export const DATA_VERSION_HEADING = '版本';
export const DATA_VERSION_MARKER = '数据版本标记';
export const DATA_VERSION_SOFTWARE = '软件版本';
export const DATA_VERSION_DATA = '数据版本';
export const DATA_VERSION_MEANING = '数据版本说明';
export const DATA_VERSION_UPDATE = '最近一次软件更新';
export const DATA_VERSION_RECORDS = '版本记录';
export const DATA_VERSION_UPGRADE = '最近一次数据升级';
export const DATA_VERSION_UNAVAILABLE = '暂时无法核对书库版本。请重新打开「数据与存储」，核对后再导入或回退。';
/** What the Data Version is (ADR 0079 §1.1): it changes only when older software could no longer read the data. */
export const DATA_VERSION_PROMISE = '数据版本相同，旧版 AI7 也可能打不开整理后的书库。需要用旧版打开时，请使用升级前的备份。';

/** Whether the Data Version is frozen yet (ADR 0079 §1.2). */
export function dataVersionStateLine(projection: Pick<DataVersionProjection, 'frozen' | 'dataVersion'>): string {
  return projection.frozen
    ? `数据版本${technicalWords(` ${projection.dataVersion}`)} 已冻结。`
    : `开发阶段：首个正式发布时冻结为数据版本${technicalWords(` ${projection.dataVersion}`)}；在那之前，开发中的数据可以重建。`;
}

/**
 * The latest software change and what it did to the Data Version (DSTO-016): an update, or — when an older build opened the
 * store again — a change to earlier software, never called an update (Issue #433 review).
 */
export function dataVersionUpdateLine(update: DataVersionProjection['update']): string {
  if (update === null) return '这份数据还没有经历过软件更新。';
  const change = update.direction === 'earlier'
    ? `改用较早的软件：从 ${update.from} 改为 ${update.to}`
    : update.direction === 'same' ? `软件从 ${update.from} 换为 ${update.to}` : `软件从 ${update.from} 更新到 ${update.to}`;
  return update.fromDataVersion === update.toDataVersion
    ? `${change}。数据版本仍为 ${update.toDataVersion}。`
    : `${change}；数据版本从 ${update.fromDataVersion} 变为 ${update.toDataVersion}。`;
}

/** The records' summary: how many, and whether only the newest are listed. */
export function dataVersionRecordsLabel(listed: number, truncated: boolean): string {
  return truncated ? `${DATA_VERSION_RECORDS}（最近 ${listed} 条）` : `${DATA_VERSION_RECORDS}（${listed}）`;
}

/**
 * One version record: when, which software, which Data Version — and, for the open that upgraded the data, the backup made
 * before it and whether it is still in the backup location (Issue #967).
 */
export function storeVersionLine(record: Pick<StoreVersionProjection, 'softwareVersion' | 'dataVersion' | 'recordedAt' | 'backup'>, instant: (iso: string) => string): string {
  const line = `${instant(record.recordedAt)} · 软件 ${record.softwareVersion} · 数据版本 ${record.dataVersion}`;
  return record.backup === undefined ? line : `${line} · 升级前备份「${record.backup.fileName}」${record.backup.present ? '备份仍在' : '备份已不在'}`;
}

/** The data root's version marker (Issue #967; ADR 0023): what lets an older AI7 refuse this data rather than open it. */
export function dataVersionMarkerLine(marker: DataVersionProjection['marker'], instant: (iso: string) => string): string {
  return marker.present && marker.writtenAt !== null && marker.softwareVersion !== null
    ? `已写入${technicalWords(` · 软件 ${marker.softwareVersion}`)} · ${instant(marker.writtenAt)}`
    : '未找到：下次打开这份数据时写入。';
}

/** The latest upgrade of the data (Issue #433, S85b; DSTO-016): when, from which Data Version to which, and what changed. */
export function dataVersionUpgradeLine(upgrade: Pick<DataVersionUpgradeProjection, 'recordedAt' | 'fromDataVersion' | 'toDataVersion' | 'changes'>, instant: (iso: string) => string): string {
  return `${instant(upgrade.recordedAt)} · 数据版本从 ${upgrade.fromDataVersion} 升级为 ${upgrade.toDataVersion}：${upgrade.changes.join('；')}。`;
}

/** Where the data as it was before the upgrade is kept (ADR 0079 §1.4): until the editor deletes it. */
export function dataVersionUpgradeBackupLine(upgrade: Pick<DataVersionUpgradeProjection, 'backupFileName' | 'backupPresent'>): string {
  return upgrade.backupPresent
    ? `升级前的数据已备份为「${upgrade.backupFileName}」，在备份位置保留到你删除。`
    : `升级前备份「${upgrade.backupFileName}」已不在备份位置。`;
}

/**
 * How to go back (ADR 0079 §1.3; Issue #433 review): the data only, through the earlier software, which AI7 neither keeps nor
 * runs. The earlier AI7 cannot open data a later one upgraded, so the steps move that data aside first: the earlier AI7 then
 * starts with empty data, and its 导入数据库 replaces that with the backup.
 */
export function dataVersionRollbackSteps(
  upgrade: Pick<DataVersionUpgradeProjection, 'fromSoftwareVersion' | 'backupFileName' | 'rollback'>,
  places: { readonly dataRoot: string; readonly backupLocation: string },
): { readonly lead: string; readonly steps: ReadonlyArray<string> } {
  const rollback = upgrade.rollback;
  if (rollback !== undefined && !rollback.backupPresent) return {
    lead: `本次升级前是一次未完成升级留下的中间状态，它的旧版 AI7 不能导入这份备份；可回退的较早备份「${rollback.backupFileName}」${technicalWords(`（数据版本 ${rollback.dataVersion}）`)}已不在备份位置，无法按此记录回退。`, steps: [],
  };
  const version = rollback === undefined ? upgrade.fromSoftwareVersion : rollback.softwareVersion;
  const earlier = version === null ? '升级前的 AI7' : `升级前的 AI7${technicalWords(`（${version}）`, ` · ${version}`)}`;
  const fileName = rollback?.backupFileName ?? upgrade.backupFileName;
  return {
    lead: `${rollback === undefined ? '' : `本次升级前是未完成升级的中间状态；回退使用较早的完整备份${technicalWords(`（数据版本 ${rollback.dataVersion}）`)}；`}回退只恢复升级前的数据，AI7 不保留、也不运行旧版软件；${earlier}打不开升级后的数据，所以先把它挪开：`,
    steps: [
      `关闭 AI7，把数据文件夹「${places.dataRoot}」改名，例如在名字后面加上「-升级后」；不要删除它，升级后的数据都在里面。`,
      `安装并启动${earlier}：它以空白数据启动。`,
      `在它的「设置 › 数据与存储」里选「导入数据库…」，选「${places.backupLocation}」里的「${fileName}」，再选「替换本机全部数据」。`,
    ],
  };
}
