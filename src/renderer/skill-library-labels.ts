import type {
  GitHubSkillInstalledItem, GitHubSkillPreviewView, SkillCompatibilityVerdict, SkillDetail, SkillLibraryFilter, SkillOriginView, SkillToolNeedView,
  SkillUseMode, SkillUseStatus, TaskSkillOption, TaskSkillsPreview,
} from '../shared/protocol.js';
import type { StateTone } from './components/controls.js';

/**
 * 知识库 › 技能库 (Issue #1772, K3): the page's own words. Every sentence the service sends (`message`, `label`, `limits`, `question`) is
 * shown as it is; what a Skill says of itself is upstream text and is only ever set as text.
 */
export const SKILL_LIBRARY_STATUS = { loading: '正在读取技能库…', opened: '技能库已打开', unavailable: '无法读取技能库。' } as const;
export const SKILL_LIBRARY_EMPTY = '还没有技能。可以从 GitHub 安装，或从本机导入技能包。';
export const SKILL_LIBRARY_FILTER_EMPTY = '没有符合条件的技能。';
export const SKILL_FILTERS: ReadonlyArray<readonly [SkillLibraryFilter, string]> = [
  // 待处理, not 待确认: a use to confirm again or an update that waits. 待确认草稿 is a collection of its own (K5).
  ['all', '全部'], ['in-use', '使用中'], ['not-in-use', '未启用'], ['needs-review', '待处理'], ['unusable', '不能使用'],
];
export const SKILL_MODE_LABELS: Readonly<Record<SkillUseMode, string>> = { automatic: '自动使用', manual: '仅在我指定时使用' };
export const SKILL_MODE_NOTES: Readonly<Record<SkillUseMode, string>> = {
  automatic: '任务内容与它相关时，AI7 会自动带上它。', manual: '只有你在开始任务时选中它，才会使用。',
};
export const SKILL_MANUAL_ONLY_NOTE = '作者要求这个技能只在你指定时使用，不能设为自动使用。';

/** Where a Skill came from. One of this machine is said in the service's own plain word for it (本地创建, 本机导入), as it is. */
export function skillOriginLine(origin: SkillOriginView): string {
  return origin.kind === 'github' ? `GitHub · ${origin.label}` : origin.label;
}
/** A commit as an editor reads it: its first seven characters; the whole of it stays in the technical details. */
export const shortCommit = (commit: string): string => commit.slice(0, 7);

export function skillVerdictTone(verdict: SkillCompatibilityVerdict): StateTone {
  return verdict === 'compatible' ? 'good' : verdict === 'partial' ? 'attention' : 'blocked';
}
export function skillUseTone(use: SkillUseStatus): StateTone {
  return use.state === 'active' ? 'good' : use.state === 'revision-changed' || use.state === 'revalidation-required' ? 'attention' : 'neutral';
}
/** The service's own words for an opt-in, for the places that hold only the status (an installation's answer). */
export function skillUseWords({ state, mode, scope }: SkillUseStatus): string {
  if (state === 'never') return '未启用';
  if (state === 'withdrawn') return '已停用';
  if (state === 'revision-changed') return '已换版本，需要重新确认';
  if (state === 'revalidation-required') return '检查规则已更新，需要重新确认';
  return `${mode === 'manual' ? '仅在指定时使用' : '自动使用'} · ${scope?.kind === 'books' ? `${scope.bookIds.length} 本书` : '全部图书'}`;
}
export function skillUpdatesLine(openUpdates: number): string {
  return `有 ${openUpdates} 个更新待处理`;
}
/**
 * Kept is not in use: what tasks do with this Skill now, said in one sentence. A Book an earlier AI7 marked 已启用 gives no permission,
 * and the sentence says so wherever such a mark exists.
 */
export function skillAuthorizationLine(detail: Pick<SkillDetail, 'use' | 'verdict' | 'earlierBooks' | 'scopeBooks'>): string {
  const { use } = detail;
  const legacy = detail.earlierBooks.length > 0 ? '旧版本为图书登记的「已启用」不再生效。' : '';
  if (use.state === 'active') {
    const scope = use.scope?.kind === 'books' ? `指定的 ${use.scope.bookIds.length} 本书` : '全部图书';
    return use.mode === 'manual' ? `已启用：只在你开始任务时选中它才会使用，适用于${scope}。` : `已启用：与任务相关时自动使用，适用于${scope}。`;
  }
  if (use.state === 'withdrawn') return '已停用：任务不会使用它，记录仍然保留。';
  if (use.state === 'revision-changed') return '这个技能已换了版本，原来的启用不再生效。请查看后重新启用。';
  if (use.state === 'revalidation-required') return '检查规则已更新，原来的启用不再生效。请查看后重新启用。';
  if (detail.verdict !== 'compatible' && detail.verdict !== 'partial') return `已保存，但现在不能启用：任务不会使用它。${legacy}`;
  return `已保存，尚未启用：任务不会使用它。${legacy}${legacy === '' ? '' : '请在这里重新启用。'}`;
}
export function skillEarlierBooksLine(books: SkillDetail['earlierBooks']): string {
  return `旧版本登记过的图书（仅供参考，不代表已授权）：${books.map((book) => `《${book.title}》`).join('、')}`;
}
export function skillToolLine(tool: SkillToolNeedView): string {
  return `${tool.declared}（${tool.tool === 'websearch' ? '联网搜索' : '读取网页'}，${tool.required ? '必需' : '可选'}）`;
}
export function skillGapLine(gap: GitHubSkillPreviewView['gaps'][number]): string {
  return `${gap.path}：${gap.reason === 'missing' ? '来源里没有这个文件' : '没有取得'}，${gap.neededBy} 要用到（${gap.core ? '必要' : '非必要'}）`;
}
export function skillFileLine(file: SkillDetail['files'][number]): string {
  return file.readable ? file.path : `${file.path}（不能作为文字查看）`;
}

// ---- Installing from GitHub (the library page and AI 助手 share one card) ----------------------------------------------------------
export const SKILL_INSTALL_HEADING = '从 GitHub 安装技能';
export const SKILL_INSTALL_FIELD = '粘贴 GitHub 公开地址，也可以写下要求';
export const SKILL_INSTALL_EXAMPLE = '例如：https://github.com/所有者/仓库 只装参考文献核查的技能，仅用于《书名》。AI7 只读取公开仓库里的文字，不会发送稿件或审阅偏好。';
export const SKILL_INSTALL_ACTIONS = {
  find: '查找技能', cancel: '取消', preview: '预览所选', back: '重新选择', installUse: '安装并启用', install: '只安装，暂不启用', discard: '不安装', again: '继续安装其他技能',
  open: '查看', checkUpdate: '检查 GitHub 上的更新', moreBooks: '更多图书', confirmBooks: '就用下面勾选的图书',
} as const;
export const SKILL_INSTALL_STATUS = {
  finding: '正在读取 GitHub…', previewing: '正在读取所选技能…', installing: '正在安装…', checking: '正在检查更新…',
  installed: '已安装技能', discarded: '已放弃，没有保存任何内容', changed: '来源内容有变化，已重新预览；没有保存任何内容',
  matchingBooks: '正在核对你写的图书…', cancelled: '已取消，没有保存任何内容。',
} as const;
export const SKILL_INSTALL_NOTHING_FOUND = '这个地址里没有找到技能。';
export const SKILL_INSTALL_PICK_NONE = '请先勾选要预览的技能。';
export const SKILL_INSTALL_USE_HEADING = '安装后的使用方式';
export const SKILL_INSTALL_USE_INCOMPLETE = '要「安装并启用」，请先选择使用方式和适用图书。';
export const SKILL_INSTALL_OMISSIONS_ACCEPT = '「安装并启用」表示你接受上面列出的缺失内容。';
export const SKILL_INSTALL_MANUAL_ONLY_SKIPPED = '作者要求只在你指定时使用：选择「自动使用」时这一项只安装，不启用。';
export const SKILL_SCOPE_LABELS = { 'all-books': '全部图书', books: '指定图书' } as const;
export function skillSuggestedLine(matched: readonly string[]): string {
  return matched.length === 0 ? '可能符合你的要求' : `可能符合你的要求：${matched.join('、')}`;
}
export function skillFoundLine(repository: string, count: number): string {
  return `在 ${repository} 找到 ${count} 个技能。勾选后先预览，确认前不会保存任何内容。`;
}
export function skillPreviewSourceLine(source: GitHubSkillPreviewView['source']): string {
  return `来源：GitHub · ${source.repository}${source.directory === '' ? '' : ` / ${source.directory}`}（提交 ${shortCommit(source.commit)}）`;
}
const titleList = (titles: readonly string[]): string => titles.map((title) => `《${title}》`).join('、');
export function skillMissingTitlesLine(titles: readonly string[]): string {
  return `没有找到你写的图书：${titleList(titles)}。书名要和书库里的完全一样才会替你勾选。`;
}
export function skillRepeatedTitlesLine(titles: readonly string[]): string {
  return `书库里不止一本书叫${titleList(titles)}，没有替你选。`;
}
export const SKILL_INSTALL_BOOKS_INCOMPLETE = '图书较多，没能全部读出，所以没有替你勾选图书。';
export const SKILL_INSTALL_BOOKS_CHOOSE = '请在下面勾选适用的图书；如果已勾选的就是你要的，点「就用下面勾选的图书」。';
export const SKILL_INSTALL_BOOKS_UNCONFIRMED = '你写的图书没有全部对上，还没有替你启用。请先在下面确认适用图书。';
const OUTCOMES: Readonly<Record<GitHubSkillInstalledItem['outcome'], string>> = {
  added: '已安装', 'already-kept': '已有这个版本', 'update-waiting': '已保存为更新，等你采纳', 'updated-by-rule': '已按你的更新规则采纳',
};
export function skillInstalledLine(item: GitHubSkillInstalledItem): string {
  return `${item.name} · ${OUTCOMES[item.outcome]} · ${skillUseWords(item.use)}`;
}

// ---- Skills in one task ------------------------------------------------------------------------------------------------------------
export const TASK_SKILLS_HEADING = '技能';
export const TASK_SKILLS_NONE = '这本书还没有启用的技能。可在「知识库 › 技能库」安装并启用。';
export const TASK_SKILLS_UNREADABLE = '暂时无法读取可用的技能；本次任务不指定技能。';
/** Said once by the field: the plan names the Skills chosen at the start, and a Run may add an enabled automatic one where a part calls for it. */
export const TASK_SKILLS_AS_NEEDED = '计划里写的是开始时选定的技能和字数。处理过程中，已启用并设为自动使用的技能可能按需要加入；没有启用的技能和选了「本次不用」的技能不会使用。';
/** For a 分析 only: Skills reach what this Run reads anew, never results carried over; the task's own range is not widened. */
export const TASK_SKILLS_ANALYSIS_SCOPE = '技能只影响这次新分析的部分，沿用的已有结果不变；重新分析全书时对全书生效。';
export const TASK_SKILL_CHOICES = { default: '按设置', use: '本次使用', skip: '本次不用' } as const;
export function taskSkillDefaultLabel(mode: SkillUseMode): string {
  return mode === 'automatic' ? '按设置（相关时自动使用）' : '按设置（不使用）';
}
export function taskSkillLimitLine(limit: TaskSkillsPreview['limit']): string {
  return `一次任务最多使用 ${limit.skills} 个技能，正文和参考文件合计不超过 ${limit.characters} 字。`;
}
export function taskSkillOptionLine(option: TaskSkillOption): string {
  return `${option.characters} 字${option.omissions.length === 0 ? '' : ` · 缺少 ${option.omissions.length} 项内容`}`;
}
export function taskSkillReferenceLabel(reference: TaskSkillOption['references'][number]): string {
  return `${reference.path}（${reference.characters} 字）`;
}
/**
 * What the choice comes to under the plan on show; a problem is said as a problem and never as a list of Skills in use. `category`
 * names a part of the task the editor chose; a part they did not choose (a review's closing summary) has no name and is left unsaid.
 * Why each Skill is used is said once, the editor's own word first: 你指定, then 工序引用 for one the part's 工序 names (K6), else 自动.
 * A Skill of the 工序 turned off for this task is named as not used, never left out unsaid.
 */
export function taskSkillPreviewLines(preview: TaskSkillsPreview, category: (categoryId: string) => string | null): string[] {
  if (preview.problem !== null) return [`技能：现在不能这样开始 · ${preview.problem.message}`];
  return preview.tasks.flatMap((task) => {
    const label = task.categoryId === null ? '' : category(task.categoryId);
    if (label === null) return [];
    const name = label === '' ? '' : `${label}：`;
    const referred = task.procedureSkills ?? [];
    const off = referred.filter((skill) => skill.state === 'excluded').map((skill) => skill.name);
    const skipped = off.length === 0 ? '' : `工序引用的${off.join('、')}本次不用。`;
    if (!task.usable) return [`技能：${name}这项任务不能使用技能。${skipped}`];
    // Nothing chosen at the start is no promise that none is used: an automatic Skill may still be added as a part is prepared.
    if (task.selected.length === 0) return [`技能：${name}计划中暂未选定技能。${skipped}`];
    const why = (skill: (typeof task.selected)[number]): string => skill.requested ? '（你指定）' : referred.some((item) => item.skillId === skill.skillId) ? '（工序引用）' : '（自动）';
    const used = task.selected.map((skill) => `${skill.name}${why(skill)}${skill.references.length === 0 ? '' : `，含参考文件 ${skill.references.join('、')}`}`);
    return [`技能：${name}${used.join('；')}，共 ${task.characters} 字。${skipped}`];
  });
}
