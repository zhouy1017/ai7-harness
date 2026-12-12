import type {
  ImportedSkillUpdateFileReport, SkillCollection, SkillDraftSummary, SkillLibraryEntry, SkillLibraryPage, SkillRetirementReview, SkillUseStatus,
} from '../shared/protocol.js';
import { localDayTimeLabel } from '../shared/report-wording.js';
import { skillUseWords } from './skill-library-labels.js';

/**
 * 知识库 › 技能库, managing what is kept (Issue #1772, K5): the page's own words for the collections, a draft and its versions, the
 * reviewed saving, the file-by-file merge of an update, an export and a deletion. A sentence the service sends is shown as it is.
 */
export type SkillLibraryView = SkillCollection | 'pending';
const VIEWS: ReadonlyArray<readonly [SkillLibraryView, string]> = [
  ['all', '全部'], ['built-in', '官方内置'], ['local', '我的技能'], ['external', '外部导入'], ['pending', '待确认草稿'],
];
/** Each collection with how many it holds. The first four count kept Skills only; a draft is counted by 待确认草稿 alone. */
export function skillViewChoices(counts: SkillLibraryPage['counts'] | null): Array<readonly [SkillLibraryView, string]> {
  return VIEWS.map(([view, label]) => [view, counts === null ? label : `${label} ${counts[view]}`] as const);
}
export const SKILL_VIEW_EMPTY: Readonly<Record<Exclude<SkillLibraryView, 'all'>, string>> = {
  'built-in': '这个版本的 AI7 还没有官方内置的技能。',
  local: '还没有你自己的技能。可以「新建技能」，或把已有的技能「复制为我的技能」。',
  external: '还没有外部导入的技能。可以从 GitHub 安装，或从本机导入技能包。',
  pending: '没有待确认的草稿。',
};
export const SKILL_DRAFTS_HEADING = '待确认草稿';
export const SKILL_DRAFTS_NOTE = '草稿还不是技能：保存之前任务不会使用它，也不计入上面几类的数量。';
export const SKILL_DRAFT_SEARCH = '按名称或简介查找草稿';

export function skillWhenLine(entry: Pick<SkillLibraryEntry, 'createdAt' | 'revisionCreatedAt'>): string {
  const added = localDayTimeLabel(entry.createdAt);
  const version = localDayTimeLabel(entry.revisionCreatedAt);
  return added === version ? `添加于 ${added}` : `添加于 ${added} · 当前版本保存于 ${version}`;
}

// ---- Drafts ------------------------------------------------------------------------------------------------------------------------
export const SKILL_MANAGE_HEADING = '编辑、复制、导出与删除';
export const SKILL_MANAGE_NOTE = '编辑和复制都先生成草稿，保存前不会改动这个技能。完整可用或部分可用的技能可以导出为技能包。也可以在页面上方用自己的话让模型代写、修改或翻译，结果同样只是草稿。';
export const SKILL_DRAFT_ACTIONS = {
  create: '新建技能…', edit: '编辑…', copy: '复制为我的技能…', retire: '删除…', open: '查看', startCreate: '生成草稿', cancel: '取消', revise: '修改文字',
  saveRevision: '保存为新的草稿版本', addFile: '添加参考文件', removeFile: '移除这个文件', review: '预览并保存…', discard: '放弃草稿', confirmDiscard: '确认放弃',
  close: '关闭', view: '查看这一版', compare: '和当前版对比', restore: '恢复为这一版', closeVersion: '收起', olderVersions: '更早的版本',
  saveOnly: '只保存，暂不启用', saveUse: '保存并启用', backToDraft: '返回草稿', read: '查看', hide: '收起',
} as const;
export const SKILL_DRAFT_STATUS = {
  started: '已生成草稿，尚未保存为技能', revised: '已保存为新的草稿版本', restored: '已恢复为所选版本，并记为新的草稿版本', discarded: '已放弃草稿；记录仍然保留',
  saved: '已保存为技能，尚未启用：任务不会使用它', savedUse: '已保存为技能并启用', previewed: '已预览，确认前不会保存为技能',
  gone: '这份草稿已经结束（已保存或已放弃），不能继续处理。', moved: '这份草稿已有更新的版本，下面是最新一版，请重新预览。',
  changed: '内容有变化，下面是最新内容，请查看后再确认。', useIncomplete: '要「保存并启用」，请先选择使用方式和适用图书。',
} as const;
export const SKILL_CREATE_HEADING = '新建技能';
export const SKILL_CREATE_NOTE = '写下名称、什么时候用它，以及要它怎么做。生成的是草稿，预览并保存后才成为技能；保存也不等于启用。';
export const SKILL_CREATE_FIELDS = { name: '名称', description: '简介（什么时候用它）', body: '正文（要它怎么做）' } as const;
export const SKILL_CREATE_INCOMPLETE = '请先写好名称、简介和正文。';
export const SKILL_EDITOR_NOTE = 'SKILL.md 开头两条横线之间的 name 和 description 是名称和简介，下面是正文。只能使用文字文件；参考文件的路径用「/」分隔。';
export const SKILL_EDITOR_PATH = '文件路径，例如 references/体例.md';
export const SKILL_DISCARD_NOTE = '放弃后这份草稿不能继续使用；已保存的技能不受影响。';
export const SKILL_REVIEW_HEADING = '保存前预览';
export const SKILL_REVIEW_USE_HEADING = '保存后的使用方式（可不选）';
export const SKILL_REVIEW_USE_NOTE = '「只保存，暂不启用」不需要选择。要「保存并启用」，请自己选定使用方式和适用图书。';
export const SKILL_REVIEW_OMISSIONS_ACCEPT = '「保存并启用」表示你接受上面列出的缺失内容。';
export const SKILL_REVIEW_BLOCKED = '现在不能保存为技能。请先「返回草稿」修改文字。';

const DRAFT_CHANGES: Readonly<Record<SkillDraftSummary['change'], string>> = {
  create: '新建', copy: '复制得到', edit: '从现有技能开始编辑', translate: '翻译', revise: '修改了文字', restore: '恢复',
};
export function skillDraftVersionLine(draft: Pick<SkillDraftSummary, 'version' | 'change' | 'restoredFrom' | 'recordedAt'>): string {
  const change = draft.change === 'restore' && draft.restoredFrom !== null ? `恢复自第 ${draft.restoredFrom} 版` : DRAFT_CHANGES[draft.change];
  return `第 ${draft.version} 版 · ${change} · ${localDayTimeLabel(draft.recordedAt)}`;
}
/** What saving this draft makes: a new Skill, or the next version of the one it edits. `base` is that Skill's name when the page knows it. */
export function skillDraftKindLine(draft: Pick<SkillDraftSummary, 'source'>, base: string | null): string {
  const named = base === null ? '' : `「${base}」`;
  if (draft.source === null) return '新建的草稿：保存后成为一个新的「我的技能」。';
  if (draft.source.kind === 'copy') return `复制${named}得到的草稿：保存后成为一个新的「我的技能」，原来的技能不变。`;
  return `编辑${named}的草稿：保存后成为它的新版本；原来的启用不会沿用到新版本。`;
}
export const skillDraftName = (draft: Pick<SkillDraftSummary, 'name'>): string => draft.name === '' ? '未命名草稿' : draft.name;
export function skillBaseDraftsLine(count: number): string {
  return `有 ${count} 份基于这个版本的草稿还没有保存：`;
}
/** A change between two sets of files, the later one compared with the earlier: 新增, 已删除, 已修改 or 未变化. */
export function skillFileChangeLabel(file: ImportedSkillUpdateFileReport): string {
  if (file.priorSha256 === null && file.incomingSha256 !== null) return '新增';
  if (file.incomingSha256 === null) return '已删除';
  return file.change === 'unchanged' ? '未变化' : '已修改';
}
export function skillReviewCurrentLine(current: SkillUseStatus | null, edits: boolean): string | null {
  if (!edits || current === null) return null;
  return current.state === 'active' ? `它现在的版本已启用（${skillUseWords(current)}）。保存后换成新版本，原来的启用不再生效，除非你在下面为新版本选定使用方式。`
    : '它现在没有启用。保存后换成新版本，仍然不会被任务使用，除非你在下面选定使用方式。';
}

// ---- An update, file by file ---------------------------------------------------------------------------------------------------------
export const SKILL_MERGE_SIDES = { original: '原来的来源', local: '你现在的版本', upstream: '新的来源' } as const;
export const SKILL_MERGE_CHOICES = { local: '保留我现在的版本', upstream: '改用新的来源' } as const;
export const SKILL_MERGE_ACTIONS = { texts: '对照三份内容', hide: '收起对照' } as const;
export const SKILL_MERGE_MISSING = '（没有这个文件）';
export const SKILL_MERGE_UNRESOLVED = '请先为每个冲突的文件选定保留哪一边。';
export const SKILL_MERGE_OUTCOMES: Readonly<Record<ImportedSkillUpdateFileReport['change'], string>> = {
  unchanged: '采纳后不变', upstream: '采纳后改用新的来源', local: '采纳后保留你的修改', conflict: '两边都改了，需要你选定',
};
export const SKILL_MERGE_CHANGED = '这个更新或技能有了变化，下面是最新的对照，请重新选定后再采纳。';
export const SKILL_MERGE_CLOSED = '这个更新已经不能采纳。请重新检查更新。';

// ---- Deleting ----------------------------------------------------------------------------------------------------------------------
export const SKILL_RETIRE_HEADING = '删除这个技能会发生什么';
export const SKILL_RETIRE_ACTIONS = { confirm: '确认删除', cancel: '不删除' } as const;
export const SKILL_RETIRE_CHANGED = '情况有变化，下面是最新的影响，请查看后再确认。';
export function skillRetireLines(review: SkillRetirementReview, drafts: readonly string[]): string[] {
  return [
    review.use.state === 'active' ? `它现在已启用（${skillUseWords(review.use)}）。删除后任务立即不再使用它，正在进行的任务也一样。` : '它现在没有启用，任务本来就不会使用它。',
    ...(review.activeRule ? ['它的自动采纳规则会一并撤销。'] : []),
    review.drafts.length === 0 ? '没有基于它的待确认草稿。' : `基于它的 ${review.drafts.length} 份待确认草稿会一并放弃：${drafts.join('、')}。`,
    '它不再出现在技能库里。它的版本、来源和使用记录仍然保留在本机。',
    '删除不能撤销，同一来源或同样内容的技能也不能再次安装。以后还想用它的内容，请先「复制为我的技能」。',
  ];
}
export function skillRetiredLine(name: string): string {
  return `已删除「${name}」：任务不再使用它，记录仍然保留`;
}

// ---- Exporting -----------------------------------------------------------------------------------------------------------------------
export const SKILL_EXPORT_HEADING = '导出这个版本的技能包';
export const SKILL_EXPORT_ACTIONS = { open: '导出…', confirm: '选择位置并导出…', cancel: '不导出' } as const;
export const SKILL_EXPORT_LINES: readonly string[] = [
  '导出的是这个版本现在可用的文字和参考文件，打包成一个 ZIP 技能包。',
  '不会带走：启用设置和适用图书、使用记录、历史版本和草稿。导出不改变它现在是否启用。',
  '接下来请选择保存位置，并起一个新的文件名；已有的文件不会被覆盖。',
];
export const SKILL_EXPORT_PARTIAL = '这个技能只是部分可用。下面这些缺少的内容不在包里，导出也不会补上：';
export const SKILL_EXPORT_RESULTS = {
  saved: '已导出技能包。', cancelled: '没有导出：你取消了选择。', failed: '未能导出技能包。', stale: '上面已是最新内容；要导出请查看后再按「导出…」。',
} as const;
