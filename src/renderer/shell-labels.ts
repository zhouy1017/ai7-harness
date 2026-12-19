import type { IconId } from './components/icon-sprite.js';
import type { ShellBookSection } from '../shared/preferences.js';
import type { DialogueAttemptProjection } from '../shared/protocol.js';
import { dialogueIncompleteLine } from './dialogue-labels.js';
import { technicalWords } from './technical-layer.js';

export function globalAgentAnswerStatus(attempt: DialogueAttemptProjection | undefined): string {
  if (attempt?.causeCode === 'QUOTA') return '模型服务按账户限额拒绝了请求，回答已停下，已收到的内容已保存；处理好模型服务、限额解除后可重新回答。';
  return attempt === undefined ? '尚无回答' : attempt.state === 'answering' ? '正在回答 · 内容尚未完成'
    : attempt.state === 'completed' ? '回答已完成' : dialogueIncompleteLine(attempt) ?? '回答不完整';
}

// The shell's words (Issue #934, wave 11 slice 11a; Issue #1002, wave 16 slice 16a; editor-surfaces §0.3, §8; IA-006 to IA-013, ADR 0092):
// the two-level sidebar, the searchable multi-book switcher, the context header and the 设置 hub. Each row uses an
// SVG symbol from the fixed A4 sprite, so a row's text is exactly its label and a
// collapsed row keeps that label as its accessible name.

export type ShellDestination = 'attention' | 'tasks' | 'library' | 'series' | 'knowledge' | 'quality' | 'global-agent';

interface NavigationRow<Key extends string> {
  readonly key: Key;
  readonly label: string;
  readonly icon: IconId;
  readonly short: string;
}

/** The global groups above the persistent Settings entry (editor-surfaces §14.1). */
export const SHELL_GLOBAL_GROUPS: ReadonlyArray<NavigationRow<string> & {
  readonly destinations: ReadonlyArray<NavigationRow<ShellDestination>>;
}> = Object.freeze([
  { key: 'collection', label: '书库与书系', short: '图书', icon: 'i-bookshelf', destinations: [
    { key: 'library', label: '书库', short: '书库', icon: 'i-library' },
    { key: 'series', label: '书系', short: '书系', icon: 'i-series' },
  ] },
  { key: 'attention', label: '待我处理', short: '待处理', icon: 'i-bell', destinations: [
    { key: 'attention', label: '待我处理', short: '待我办', icon: 'i-inbox' },
    { key: 'tasks', label: '任务', short: '任务', icon: 'i-checklist' },
  ] },
  { key: 'practice', label: '编辑经验与规范', short: '规范', icon: 'i-guide', destinations: [
    { key: 'knowledge', label: '知识库', short: '知识库', icon: 'i-kb' },
    { key: 'quality', label: '质量与学习', short: '学习', icon: 'i-learn' },
    { key: 'global-agent', label: 'AI 助手', short: '助手', icon: 'i-agent' },
  ] },
]);

export const SHELL_DESTINATIONS = SHELL_GLOBAL_GROUPS.flatMap((group) => group.destinations);

/** The stored history section still points to 工作概览 › 导入记录. */
export const SHELL_BOOK_GROUPS: ReadonlyArray<NavigationRow<string> & {
  readonly sections: ReadonlyArray<NavigationRow<ShellBookSection>>;
}> = Object.freeze([
  { key: 'manuscripts', label: '文稿', short: '文稿', icon: 'i-drafts', sections: [
    { key: 'manuscript', label: '主稿件', short: '主稿件', icon: 'i-ms' },
    { key: 'derivatives', label: '衍生稿件', short: '衍生稿', icon: 'i-derivative' },
  ] },
  { key: 'reading', label: '审读与待办', short: '审读', icon: 'i-read', sections: [
    { key: 'review', label: '审阅', short: '审阅', icon: 'i-review' },
    { key: 'findings', label: '待办汇总', short: '待办', icon: 'i-flag' },
  ] },
  { key: 'delivery', label: '评估与交付', short: '交付', icon: 'i-delivery', sections: [
    { key: 'evaluation', label: '评估', short: '评估', icon: 'i-star' },
    { key: 'deliverables', label: '交付物', short: '交付物', icon: 'i-box' },
  ] },
  { key: 'records', label: '书本档案', short: '档案', icon: 'i-folder', sections: [
    { key: 'analysis', label: '分析', short: '分析', icon: 'i-analysis' },
    { key: 'sources', label: '来源与证据', short: '来源', icon: 'i-source' },
    { key: 'overview', label: '工作概览', short: '概览', icon: 'i-overview' },
  ] },
]);

/**
 * AI 改稿 (AGENT-001, 004), developer name Agent 工作区: the 文稿 group's
 * one row that is no Book section. It is an explicit choice of a work surface for the current Book, entered on the Book's own
 * route; it records no recent section, and nothing opens it on its own.
 */
export const SHELL_AGENT_WORKSPACE_ROW = Object.freeze({ group: 'manuscripts' as const, get label(): string { return technicalWords('Agent 工作区', 'AI 改稿'); },
  short: '改稿', icon: 'i-workspace' as const, state: 'agent-workspace' as const });

export const SHELL_SETTINGS = Object.freeze({ label: '设置', short: '设置', icon: 'i-settings' });

/** 更多图书 (Issue #1554): a destination of its own, so it no longer borrows 书库's symbol. */
export const SHELL_MORE_BOOKS_ICON: IconId = 'i-more';

export const SHELL_LABELS = Object.freeze({
  navigation: '主导航',
  books: '置顶与最近打开',
  pinnedHeading: '置顶',
  recentHeading: '最近打开',
  noBooks: '打开过的图书会列在这里。',
  moreBooks: (count: number) => `更多图书（${count}）`,
  moreBooksHint: (shortcut: string | null) => `其余置顶与最近打开的图书${shortcut === null ? '' : `；也可按 ${shortcut} 快速切换`}`,
  currentBook: '当前图书',
  application: 'AI7 编辑工作台',
  collapse: '收起侧栏',
  expand: '展开侧栏',
  openNavigation: '展开导航 ›',
  closeNavigation: '‹ 收起导航',
  pin: (title: string) => `置顶《${title}》`,
  unpin: (title: string) => `取消置顶《${title}》`,
  pinned: '已置顶',
  bookRowName: (title: string, state: string) => `《${title}》 · ${state}`,
  importing: '导入稿件',
  untitledBook: '未命名图书',
  bookIcon: '书',
  openingBook: '正在打开图书工作台…',
  get bookUnavailable() { return technicalWords('无法打开精确图书工作台。', '无法打开这本书，请重试。'); },
  preferenceWriteFailed: '本机界面设置未能保存，界面仍按原来的设置显示。',
  preferenceReadFailed: '本机界面设置无法读取，已按默认设置显示。',
  library: '书库',
  libraryTitle: '图书与稿件',
  allBooks: '全部图书',
});

export const SETTINGS_PAGE_TITLES: Readonly<Record<string, string>> = Object.freeze({
  'model-service': '服务 · 模型服务',
  'data-storage': '本机 · 数据与存储',
  'evaluation-calibration': '编辑工作 · 评估校准与预测',
  appearance: '本机 · 外观',
  diagnostics: '本机 · 诊断',
  usage: '服务 · 用量',
  'usage-run': '服务 · 用量 · 运行详情',
  keyboard: '本机 · 键盘与无障碍',
  notifications: '本机 · 通知',
  help: '本机 · 帮助',
});

/** A section the preference file may still hold but the sidebar no longer has: 历史与恢复 was folded into 工作概览 (#1521). */
const FOLDED_SECTIONS: Readonly<Partial<Record<ShellBookSection, ShellBookSection>>> = Object.freeze({ history: 'overview' });
export const shownSection = (section: ShellBookSection): ShellBookSection => FOLDED_SECTIONS[section] ?? section;

const SECTION_LABELS: Readonly<Partial<Record<ShellBookSection, string>>> = Object.freeze(Object.fromEntries(
  SHELL_BOOK_GROUPS.flatMap((group) => group.sections.map((section) => [section.key, section.label])),
));

export function shellSectionLabel(section: ShellBookSection): string {
  return SECTION_LABELS[shownSection(section)]!;
}

export function shellSectionGroupLabel(section: ShellBookSection): string {
  return SHELL_BOOK_GROUPS.find((group) => group.sections.some((entry) => entry.key === shownSection(section)))!.label;
}

/** A recent Book's one-line state: where it was last seen. */
export function shellRecentStateLine(section: ShellBookSection): string {
  return `上次在「${shellSectionLabel(section)}」`;
}

export function shellDestinationLabel(destination: ShellDestination): string {
  return SHELL_DESTINATIONS.find((entry) => entry.key === destination)!.label;
}

export type SettingsRoute = 'model-service' | 'usage' | 'evaluation-calibration' | 'data-storage' | 'appearance' | 'keyboard' | 'notifications' | 'diagnostics' | 'help';

/**
 * 设置 (editor-surfaces §8.6; MSET, DSTO, VIEW, KEY, NOTIF): 服务 · 编辑工作 · 本机. A row whose page another slice of wave 11
 * brings is shown, unavailable, with 即将提供 — 11b 外观, 11c 用量 and 键盘与无障碍, 11d 通知, 11e 诊断 replace their own row.
 */
export const SETTINGS_HUB_GROUPS: ReadonlyArray<{
  readonly key: 'service' | 'editorial' | 'local';
  readonly label: string;
  readonly rows: ReadonlyArray<{ readonly route: SettingsRoute; readonly label: string; readonly note: string; readonly developerOnly?: true }>;
}> = Object.freeze([
  { key: 'service', label: '服务', rows: [
    { route: 'model-service', label: '模型服务', note: '渠道、密钥、模型、网络代理与连接测试。' },
    { route: 'usage', label: '用量', note: '按图书、任务与时间汇总的用量。', developerOnly: true },
  ] },
  { key: 'editorial', label: '编辑工作', rows: [
    { route: 'evaluation-calibration', label: '评估校准与预测', note: '校准进度、预测开关与定价、首印实际数据。' },
  ] },
  { key: 'local', label: '本机', rows: [
    { route: 'data-storage', label: '数据与存储', note: '数据位置、定期自动备份、导出与导入数据库。' },
    { route: 'appearance', label: '外观', note: '明暗与配色。' },
    { route: 'keyboard', label: '键盘与无障碍', note: '快捷键列表与减少动效。' },
    { route: 'notifications', label: '通知', note: '窗口不在前台时的系统通知。' },
    { route: 'diagnostics', label: '诊断', note: '崩溃记录与诊断包。', developerOnly: true },
    { route: 'help', label: '帮助', note: '使用说明、隐私说明与第三方许可。' },
  ] },
]);

/** The line 数据与存储 states about the shell's own file (Issue #934 brief, Outcome 5). */
export const PREFERENCES_LOCAL_LINE = '界面设置（侧栏收起状态、置顶与最近打开的图书等）只保存在本机，不随稿件、交付包或导出数据库带走。';
