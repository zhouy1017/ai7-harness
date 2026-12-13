import { technicalWords } from './technical-layer.js';
import type {
  ImportedSkillAcquisitionProjection, ImportedSkillCeiling, ImportedSkillHistoryEntry, ImportedSkillRevisionProjection, ImportedSkillUpdateCandidateProjection, ImportedSkillUpdateCandidateSummary,
  ImportedSkillUpdateCheckProjection, ImportedSkillUpdateDisposition, ImportedSkillUpdateFileChange,
} from '../shared/protocol.js';

/** What keeping or using a Skill never does (ADR 0045, ADR 0090 as amended for #1772): it is text handed to a task the editor starts. */
export const IMPORTED_SKILL_NO_AUTHORITY = '保存或启用技能不会发起任务，也不增加稿件访问、模型调用、密钥、联网、外部操作、后台分析或应用修改的权限。';
export function importedSkillIdentityLine(skill: Pick<ImportedSkillRevisionProjection, 'name' | 'sourceRevision' | 'ordinal' | 'stateLabel'>): string {
  return `${skill.name} · DSH Skill${technicalWords(` · 来源 ${skill.sourceRevision} · 本地修订 ${skill.ordinal}`)} · ${skill.stateLabel}`;
}
export function importedSkillCeilingLines(ceiling: ImportedSkillCeiling): string[] {
  return [
    `请求的能力：${ceiling.requestedCapabilities.length === 0 ? '未声明' : ceiling.requestedCapabilities.join('；')}`,
    '启用后只作为文字参考交给你开始的任务；不运行其中的脚本、命令或插件。',
    IMPORTED_SKILL_NO_AUTHORITY,
  ];
}

// 外部 Skill 的更新 (Issue #89; ADR 0090 §3): a local file, an inert candidate, an explicit adoption.
export const IMPORTED_SKILL_UPDATE_CHECK_LABEL = '检查更新（从文件）…';
export const IMPORTED_SKILL_UPDATE_CHECK_DIRECTORY_LABEL = '从目录检查更新…';
export const IMPORTED_SKILL_UPDATE_BOUNDARY = '从文件检查更新只读取你选的本机文件或文件夹，不联网，不读取图书内容，不运行任何内容。读到的新版本先放在一旁，你采纳后才换版本；换版本后需要重新启用。';
export const IMPORTED_SKILL_UPDATE_NOT_ENABLED = '采纳只是换到新版本，不会沿用原来的启用；换版本后请重新启用。';
export const IMPORTED_SKILL_UPDATE_NONE = '还没有检查过更新。';
export function importedSkillUpdateRelationLine(relation: ImportedSkillUpdateCheckProjection['relation']): string {
  return relation === 'newer' ? '这是一个新的版本：保留后生成一个更新，待处理。'
    : relation === 'same-as-current' ? '这就是已保留的文件，没有新的更新。'
      : '这个版本已经在此 Skill 的版本历史里；请用「回到此版本」，不会再生成更新。';
}
export const IMPORTED_SKILL_UPDATE_DISPOSITION_LABELS: Readonly<Record<ImportedSkillUpdateDisposition, string>> = {
  clean: '无冲突、校验通过、未扩权',
  conflict: '有文件冲突，需要你逐项决定',
  'validator-failed': '没有通过校验',
  'authority-change': '要求了更多的脚本、资源或声明',
};
export const IMPORTED_SKILL_UPDATE_FILE_LABELS: Readonly<Record<ImportedSkillUpdateFileChange, string>> = {
  unchanged: '未变化', upstream: '上游已更改', local: '本地已更改', conflict: '两边都改了（冲突）',
};
export function importedSkillUpdateStatusLine(candidate: Pick<ImportedSkillUpdateCandidateSummary, 'status' | 'stale' | 'adoptedBy'>): string {
  return candidate.status === 'adopted' ? `已采纳（${candidate.adoptedBy === 'rule' ? '由更新规则自动采纳' : '你亲自采纳'}）`
    : candidate.status === 'dismissed' ? '已忽略' : candidate.stale ? '待处理，但这个 Skill 已换了修订，需重新检查更新' : '待处理';
}
export function importedSkillUpdateCandidateLine(candidate: ImportedSkillUpdateCandidateSummary): string {
  return `${candidate.incomingName}${technicalWords(` · 来源 ${candidate.incomingSourceRevision}`)} · ${IMPORTED_SKILL_UPDATE_DISPOSITION_LABELS[candidate.disposition]} · ${importedSkillUpdateStatusLine(candidate)}`;
}
export const IMPORTED_SKILL_UPDATE_ACCEPT_LABEL = '我已逐项查看并接受以上事项';
/**
 * A change of authority as an editor reads it. The record of a file of this machine put in place of a GitHub source names both
 * sources, the second a place on this machine: ordinary reading says what changed, in the words of the reviewed reading
 * (`update-preview`), and the recorded line is the technical layer's.
 */
export function importedSkillAuthorityLine(recorded: string): string {
  return recorded.startsWith('来源改变：') ? technicalWords(recorded, '来源改变：从 GitHub 改为本机文件') : recorded;
}
export const IMPORTED_SKILL_UPDATE_CONFLICT_NOTE = '冲突的文件不会自动合并，也不替你选：请逐个文件选定保留你现在的版本，还是改用新的来源。';

export const IMPORTED_SKILL_RULE_HEADING = '自动采纳规则';
export const IMPORTED_SKILL_RULE_SCOPE = '这条规则只管这一个技能。它只自动采纳无冲突、校验通过、未扩权的更新，其余仍回到你面前；它不会启用任何东西。';
export const IMPORTED_SKILL_RULE_CREATE_LABEL = '创建自动采纳规则';
export const IMPORTED_SKILL_RULE_REVOKE_LABEL = '撤销';
export function importedSkillRuleActiveLine(since: string | null): string {
  return `规则已生效${since === null ? '' : `（自 ${since.slice(0, 16).replace('T', ' ')} 起）`}：无冲突、校验通过、未扩权的更新会自动采纳；撤销后恢复逐项审阅。`;
}
export const IMPORTED_SKILL_RULE_INACTIVE = '没有生效的规则：每个更新都由你逐项审阅。';

export const IMPORTED_SKILL_HISTORY_HEADING = '版本历史';
export const IMPORTED_SKILL_HISTORY_NOT_RESTORED = '回到此版本只把它设为当前版本；不改写历史，也不恢复它之前的启用，需要时请重新启用。';
/** How a version was made, in the history's own words: the act that made it, never where the Skill came from. */
const IMPORTED_SKILL_HISTORY_ORIGINS: Readonly<Record<ImportedSkillHistoryEntry['origin'], string>> = {
  import: '导入', draft: '从草稿保存', adopt: '由你采纳', rule: '由更新规则采纳',
};
/** A version by its number alone, for where its history row is not at hand: how it was made is then left unsaid, never guessed. */
export function importedSkillRevisionLine(revision: Pick<ImportedSkillHistoryEntry, 'ordinal' | 'sourceRevision' | 'stateLabel'>): string {
  // The stored lifecycle word (待验证, 已安装…) is the import record's own and says nothing of use: the developer layer's alone.
  return `第 ${revision.ordinal} 版${technicalWords(` · 来源 ${revision.sourceRevision} · ${revision.stateLabel}`)}`;
}
export function importedSkillHistoryLine(entry: ImportedSkillHistoryEntry): string {
  return `${importedSkillRevisionLine(entry)} · ${IMPORTED_SKILL_HISTORY_ORIGINS[entry.origin]}${entry.current ? ' · 当前' : ''}`;
}

// The update card's own words: actions, headings, the status line each act answers, and the sentences built from a candidate.
export const IMPORTED_SKILL_UPDATE_HEADING = '检查更新';
export const IMPORTED_SKILL_UPDATE_ACTIONS = {
  keep: '保留此更新', discard: '不保留', open: '查看更新', adopt: '采纳', dismiss: '忽略', close: '关闭', inspectRevision: '查看此修订', rollback: '回到此版本',
} as const;
export const IMPORTED_SKILL_UPDATE_HEADINGS = {
  files: '所选文件', conversion: '转换报告', threeWay: '三方对照', perFile: '逐个文件', validation: '校验', authority: '新增的要求', conflicts: '冲突',
} as const;
export function importedSkillDisclosureLines(read: ImportedSkillAcquisitionProjection): string[] {
  return [
    `声明文件：${read.notices.join('、') || '未提供'}`,
    ...([['preserved', '保留'], ['mapped', '确定性映射'], ['reviewRequired', '需要审查'], ['unsupported', '不支持']] as const)
      .map(([key, label]) => `${label}：${read.conversion[key].join('；') || '无'}`),
  ];
}
export function importedSkillUpdateValidatorLine(state: ImportedSkillUpdateCandidateProjection['validator']['state']): string {
  return `校验结果：${state === 'validated' ? '通过' : state === 'restricted' ? '受限' : '未通过'}`;
}
export const IMPORTED_SKILL_UPDATE_STATUS = {
  disclosed: '已读取所选更新，尚未保留',
  keptOpen: '已保留更新，等你处理；没有改动任何现有修订',
  keptAdopted: '已保留更新，并由更新规则采纳为新版本（需要重新启用）',
  discarded: '已放弃所选更新，没有保留任何内容',
  adopted: '已采纳为新版本；原来的启用不再沿用，请重新启用',
  dismissed: '已忽略这个更新；记录仍然保留',
  ruleCreated: '已创建自动采纳规则',
  ruleRevoked: '已撤销自动采纳规则；记录仍然保留',
  rolledBack: '已回到所选版本；没有恢复它之前的启用',
} as const;
export function importedSkillUpdateSourceLines(read: ImportedSkillAcquisitionProjection): string[] {
  // Where the file lies on this machine is the developer layer's alone.
  return [technicalWords(`来源：${read.sourcePath}`), `许可：${read.license ?? '未提供'}`, technicalWords(`内容 SHA-256 ${read.contentSha256}`)];
}
export function importedSkillUpdateSourceFileLine(file: ImportedSkillAcquisitionProjection['files'][number]): string {
  return `${file.path}${technicalWords(` · ${file.bytes} 字节 · SHA-256 ${file.sha256}`)}`;
}
export function importedSkillUpdateCheckTitle(read: ImportedSkillUpdateCheckProjection): string {
  return `${read.acquisition.name} · ${read.acquisition.kind}${technicalWords(` · 来源 ${read.acquisition.sourceRevision}`)} · 尚未保留`;
}
export function importedSkillThreeWayLines(read: ImportedSkillUpdateCandidateProjection): string[] {
  return [
    `之前的来源快照${technicalWords(`：来源 ${read.prior.sourceRevision} · SHA-256 ${read.prior.sha256}`)}`,
    `当前工作修订${technicalWords(`：本地修订 ${read.working.ordinal} · SHA-256 ${read.working.sha256}`)}`,
    `新的来源快照${technicalWords(`：来源 ${read.incomingSourceRevision} · SHA-256 ${read.incoming.sha256}`)}`,
  ];
}
export function importedSkillUpdateFileLine(path: string, change: ImportedSkillUpdateFileChange): string {
  return `${path} · ${IMPORTED_SKILL_UPDATE_FILE_LABELS[change]}`;
}
export function importedSkillUpdateDispositionLine(disposition: ImportedSkillUpdateDisposition): string {
  return `结论：${IMPORTED_SKILL_UPDATE_DISPOSITION_LABELS[disposition]}`;
}
export function importedSkillRuleConfirmLine(confirmation: string): string {
  return ` 我确认：${confirmation}`;
}
