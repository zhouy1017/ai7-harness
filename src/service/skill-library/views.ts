import type {
  GitHubSkillPreviewView, GitHubSkillProblem, GitHubSkillRelation, SkillCompatibilityVerdict, SkillCompatibilityView, SkillDraftLearning, SkillLibraryEntry, SkillOriginView, SkillUseStatus,
} from '../../shared/protocol/skill-library.js';
import { TASK_SKILL_LIMIT } from '../analysis/task-skills.js';
import type { SkillCompatibility } from '../imported-skill-compatibility.js';
import type { SkillOrigin } from '../imported-skills.js';
import { namesGitHubCommit, type GitHubSkillFailure } from '../skill-github/index.js';
import type { GitHubSkillPreview } from '../skill-github/install.js';

/** Issue #1772 (K4c): the fixed Chinese sentences of the Skill library. No model writes them, and upstream text is never one of them. */
const VERDICTS: Readonly<Record<SkillCompatibilityVerdict, string>> = {
  compatible: '可以使用', partial: '可以使用一部分', 'needs-adaptation': '需要改写后才能用', 'missing-core': '缺少必要内容', rejected: '不能使用',
};
export const verdictLabel = (verdict: SkillCompatibilityVerdict): string => VERDICTS[verdict];
export const usable = (verdict: SkillCompatibilityVerdict): boolean => verdict === 'compatible' || verdict === 'partial';

export function useLabel({ state, mode, scope }: SkillUseStatus): string {
  if (state === 'never') return '未启用';
  if (state === 'withdrawn') return '已停用';
  if (state === 'revision-changed') return '已换版本，需要重新确认';
  if (state === 'revalidation-required') return '检查规则已更新，需要重新确认';
  return `${mode === 'manual' ? '仅在指定时使用' : '自动使用'} · ${scope?.kind === 'books' ? `${scope.bookIds.length} 本书` : '全部图书'}`;
}

/** The public page of one directory at one commit. */
export const gitHubPage = ({ repository, directory, commit }: Pick<SkillOrigin, 'repository' | 'directory' | 'commit'>): string =>
  `https://github.com/${repository}/tree/${commit}${directory === '' ? '' : `/${directory.split('/').map(encodeURIComponent).join('/')}`}`;

export function originView(origin: SkillOrigin | null, authored: boolean): SkillOriginView {
  if (origin === null) return { kind: 'local', label: authored ? '本地创建' : '本机导入' };
  const { repository, directory, commit } = origin;
  return { kind: 'github', label: directory === '' ? repository : `${repository} / ${directory}`, repository, directory, commit, url: gitHubPage(origin) };
}

/** What a draft of background learning may say of where it came from: how many experiences and their versions, never which. */
export function learningView(memories: readonly { readonly version: number }[], holds: () => boolean): SkillDraftLearning | null {
  if (memories.length === 0) return null;
  const eligible = holds();
  return { origin: '后台学习 · 本社审阅经验', count: memories.length, versions: memories.map(({ version }) => version), eligible,
    message: eligible ? null : '这份草稿所依据的经验或学习授权已经变化，不能再保存为技能。可以放弃这份草稿。' };
}

export function compatibilityView(compatibility: SkillCompatibility): SkillCompatibilityView {
  const { verdict, manualOnly, instructions, references, tools, blocking, omissions } = compatibility;
  const needed = tools.filter((tool) => tool.required).map((tool) => tool.declared);
  return {
    verdict, label: VERDICTS[verdict], manualOnly, instructionCharacters: instructions?.characters ?? null, blocking, omissions, tools,
    references: references.map(({ path, characters }) => ({ path, characters })),
    limits: [
      '只作为文字参考交给任务，不会运行其中的脚本、命令或插件。',
      '不会增加联网、读取图书或修改稿件的权限。',
      ...(needed.length === 0 ? [] : [`只能用于已开启联网检索的任务：它需要 ${needed.join('、')}。`]),
      ...(manualOnly ? ['作者要求只在你指定时使用。'] : []),
      ...(instructions !== null && instructions.characters > TASK_SKILL_LIMIT.characters
        ? [`正文有 ${instructions.characters} 字，超过一次任务能带入的 ${TASK_SKILL_LIMIT.characters} 字，现在还不能用于任务。`] : []),
    ],
  };
}

const PROBLEMS: Readonly<Record<GitHubSkillProblem['status'], string>> = {
  unavailable: '当前运行方式不读取 GitHub。',
  busy: '正在读取另一个 GitHub 地址。请等它完成，或先取消。',
  unsupported: '这个地址或其中的内容不能安装。只支持 GitHub 公开仓库里的普通文字文件。',
  'ambiguous-ref': '这个名字既是分支又是标签。请改用提交号，或换一个明确的地址。',
  'not-found': '在 GitHub 上没有找到。请核对仓库、版本和目录；私有仓库不能读取。',
  limit: '内容太多，超过一次能处理的范围。请把地址缩小到某一个 Skill 的目录。',
  'rate-limited': 'GitHub 限制了每小时的读取次数。请稍后再试。',
  cancelled: '已取消，没有保存任何内容。',
  error: '没能读取 GitHub。请检查网络后再试。',
};
export function gitHubProblem(status: GitHubSkillProblem['status'], path?: string): GitHubSkillProblem {
  return { status, message: PROBLEMS[status], ...(path === undefined ? {} : { path }) };
}
export const problemOf = (failure: GitHubSkillFailure): GitHubSkillProblem => gitHubProblem(failure.status, failure.path);

const RELATIONS: Readonly<Record<GitHubSkillRelation, string>> = {
  new: '新的 Skill', unchanged: '和现在的版本相同', update: '已有 Skill 的另一个版本', earlier: '以前保留过的版本', 'other-source': '已从别处保留了同样的内容',
};
interface PreviewFacts {
  readonly previewId: string;
  readonly reviewDigest: string;
  /** The current version holds exactly these bytes, and not the editor's own changes to them. */
  readonly current: boolean;
  /** An earlier item of the same list with the same bytes. */
  readonly twin: string | null;
}
function messageOf(shown: GitHubSkillPreview, { twin, current }: PreviewFacts): string {
  const { standing: { relation }, compatibility: { blocking } } = shown;
  const missing = shown.gaps.filter((gap) => gap.core).map((gap) => gap.path);
  if (twin !== null) return `和「${twin}」的内容完全相同，装一个就够了。`;
  if (shown.verdict === 'rejected') return `不能安装：${blocking.map((finding) => finding.message).join('；')}`;
  if (missing.length > 0) return `不能安装：正文要用到的内容没有取得（${missing.join('、')}）。`;
  if (relation === 'other-source') return 'AI7 已从别处保留了同样的内容，不用再装。';
  if (relation === 'earlier') return 'AI7 保留过这个版本。要用它，请在版本历史里回到此版本。';
  if (relation === 'update') return '会作为更新放在现在的版本旁边，你采纳后才会换版本。';
  if (!usable(shown.verdict)) return '可以先保存下来，改写后才能启用。';
  if (relation === 'new') return '可以安装，并在安装时启用。';
  return current ? '已经是这个版本，可以直接启用。' : '已经是这个来源的版本，并且有你自己的修改。要启用请到它的详情里确认。';
}

export function previewView(shown: GitHubSkillPreview, facts: PreviewFacts): GitHubSkillPreviewView {
  const { source, standing, gaps, files, license, notices, compatibility } = shown;
  const { relation } = standing;
  const installable = facts.twin === null && shown.installable && relation !== 'other-source' && relation !== 'earlier';
  return {
    previewId: facts.previewId, reviewDigest: facts.reviewDigest, name: shown.name, description: compatibility.description,
    source: { ...source, url: gitHubPage(source) },
    originNote: namesGitHubCommit(shown.url) ? '地址直接指定了提交。GitHub 也会这样显示只存在于他人复刻仓库（fork）里的提交，请确认来源可信。' : null,
    license, notices, files, compatibility: compatibilityView(compatibility), gaps, relation, relationLabel: RELATIONS[relation], skillId: standing.skillId,
    installable, canOptIn: installable && usable(shown.verdict) && (relation === 'new' || (relation === 'unchanged' && facts.current)), message: messageOf(shown, facts),
  };
}

export const needsReview = (entry: SkillLibraryEntry): boolean => entry.use.state === 'revision-changed' || entry.use.state === 'revalidation-required' || entry.openUpdates > 0;
