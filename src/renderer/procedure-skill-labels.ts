import type { SkillLibraryEntry, TaskProcedureSkill } from '../shared/protocol.js';
import type { ProcedureSkillInput } from '../shared/protocol/procedures.js';

/**
 * Issue #1772 (K6): the words for the Skills a 工序 names, in the library's form and cards and on the Skill field of one task. A
 * reference is a name for a Skill: it enables nothing and gives no permission, and no sentence here says more than that. What a Skill
 * says of itself is upstream text and is only ever set as text; every `message` the service sends is shown as it is.
 */
export const PROCEDURE_SKILLS_HEADING = '引用的技能';
export const PROCEDURE_SKILLS_NOTE = '技能是工序可以引用的方法资料。引用不会启用技能，也不授予任何权限：每次任务开始前，按技能自己的启用状态核对，不能用的会在开始前说明。';
export const PROCEDURE_SKILLS_NONE = '这一版没有引用技能。';
export const PROCEDURE_SKILLS_LOCAL = '确定性检查只在本机运行，不使用技能。';
export const PROCEDURE_SKILLS_KEPT = '暂时无法读取技能库：不能添加技能，已引用的技能保存时保持不变。';
export const PROCEDURE_SKILLS_MORE_FAILED = '没能读取更多技能，可以再试一次；已读出的仍可添加。';
export const PROCEDURE_SKILLS_READING = '正在读取技能库…';
export const PROCEDURE_SKILLS_LIBRARY_EMPTY = '技能库里没有可添加的技能。可在「知识库 › 技能库」安装或导入。';
export const PROCEDURE_SKILL_ACTIONS = { add: '添加', more: '读取更多技能', remove: '移除', pick: '添加技能' } as const;
export const PROCEDURE_SKILL_ALL_MEMBERS = '全部可使用技能的成员';
export const PROCEDURE_SKILL_CHECKING = '正在核对这个技能…';
export const PROCEDURE_SKILL_UPDATED = '技能在这一版保存之后有了新版本；任务使用开始时已启用的版本。';

export const procedureSkillMembersLabel = (name: string): string => `${name}：用于哪些成员`;
export const procedureSkillFilesLabel = (name: string): string => `${name}：一并带上的参考文件`;
export const procedureSkillRemoveLabel = (name: string): string => `移除${name}`;
export const procedureSkillStaleFile = (path: string): string => `${path}（技能现在的版本里没有这个文件）`;
export const procedureSkillRenamed = (saved: string): string => `保存这一版时名为「${saved}」。`;
export const procedureSkillNoMember = (name: string): string => `请为技能「${name}」至少选择一个成员，或选「${PROCEDURE_SKILL_ALL_MEMBERS}」。`;
/** A Skill the library no longer gives: the service's own sentence, then what the editor can still do with the reference. */
export const procedureSkillUnreadable = (reason: string): string => `现在读不到这个技能（${reason}）。可以保留原样或移除，不能更改它的成员和参考文件。`;

/** Where a Skill came from, as the editor knows it: the GitHub repository and directory, or that it was kept on this computer. */
export function procedureSkillOrigin(origin: SkillLibraryEntry['origin']): string {
  return origin.kind === 'github' ? `GitHub · ${origin.label}` : origin.label;
}
/** How a Skill stands in the library now, in the library's own words: its opt-in and its check. */
export function procedureSkillAvailability(entry: Pick<SkillLibraryEntry, 'useLabel' | 'verdictLabel'>): string {
  return `${entry.useLabel} · ${entry.verdictLabel}`;
}

/** One saved reference as a card reads it: the name, the members it is for and the files handed over with it. No identifier is said. */
export function procedureSkillLine(skill: ProcedureSkillInput & { readonly name: string }, member: (categoryId: string) => string, composite: boolean): string {
  const scope = !composite ? '' : ` · 用于：${skill.categoryIds === undefined ? PROCEDURE_SKILL_ALL_MEMBERS : skill.categoryIds.map(member).join('、')}`;
  const files = skill.references === undefined || skill.references.length === 0 ? '' : ` · 参考文件：${skill.references.join('、')}`;
  return `${skill.name}${scope}${files}`;
}

/**
 * Names that would read alike in one list, told apart: by where the Skill came from, then by the day it was kept. Two Skills that
 * still read alike are numbered in the order given, so that a choice is never between two identical lines.
 */
export function distinctSkillNames(entries: readonly Pick<SkillLibraryEntry, 'skillId' | 'name' | 'origin' | 'createdAt'>[]): ReadonlyMap<string, string> {
  const labels = new Map<string, string>(entries.map((entry) => [entry.skillId, entry.name]));
  const clashing = (): Map<string, string[]> => {
    const groups = new Map<string, string[]>();
    for (const [skillId, label] of labels) groups.set(label, [...(groups.get(label) ?? []), skillId]);
    return new Map([...groups].filter(([, ids]) => ids.length > 1));
  };
  const byId = new Map(entries.map((entry) => [entry.skillId, entry]));
  const narrow = (words: (entry: (typeof entries)[number]) => string): void => {
    for (const ids of clashing().values()) for (const skillId of ids) labels.set(skillId, `${labels.get(skillId)!} · ${words(byId.get(skillId)!)}`);
  };
  narrow((entry) => procedureSkillOrigin(entry.origin));
  narrow((entry) => `${entry.createdAt.slice(0, 10)} 保存`);
  for (const ids of clashing().values()) ids.forEach((skillId, index) => labels.set(skillId, `${labels.get(skillId)!}（${index + 1}）`));
  return labels;
}

// ---- The Skills a task's 工序 names, on the task's own Skill field ---------------------------------------------------------------
export const TASK_PROCEDURE_SKILLS_HEADING = '工序引用的技能';
export const TASK_PROCEDURE_SKILLS_NOTE = '这些技能由工序引用，不会因此启用。不能使用的要先处理才能开始：到技能库启用，或在这里选「本次不用」；选择只对这一次任务有效。';
export const TASK_PROCEDURE_SKILLS_STALE = '选项已变化；更新计划后重新核对这些技能。';
export const TASK_PROCEDURE_SKILL_CHOICES = { follow: '按工序引用', use: '本次使用（由我指定）', skip: '本次不用' } as const;
export const taskProcedureSkillChoiceLabel = (name: string, part: string): string => `${part === '' ? '' : `${part}：`}${name}：本次任务`;

/** What the editor reads apart at a glance: in use, in use at a newer version, turned off for this once, gone from the library, or blocked. */
export type TaskProcedureSkillStanding = 'usable' | 'updated' | 'excluded' | 'missing' | 'manual-only' | 'blocked';
const MISSING_CODES: ReadonlySet<string> = new Set(['SKILL_NOT_FOUND', 'IMPORTED_SKILL_NOT_FOUND']);
export function taskProcedureSkillStanding(skill: Pick<TaskProcedureSkill, 'state' | 'updated' | 'code'>): TaskProcedureSkillStanding {
  if (skill.state === 'excluded') return 'excluded';
  if (skill.state === 'usable') return skill.updated ? 'updated' : 'usable';
  return skill.code !== null && MISSING_CODES.has(skill.code) ? 'missing' : skill.code === 'SKILL_MANUAL_ONLY' ? 'manual-only' : 'blocked';
}
/** The standing in words. A blocker is the service's own sentence, with what the editor can do about it. */
export function taskProcedureSkillWords(skill: Pick<TaskProcedureSkill, 'state' | 'updated' | 'code' | 'message'>): string {
  const standing = taskProcedureSkillStanding(skill);
  const reason = skill.message ?? '现在不能使用。';
  if (standing === 'usable') return '本次会使用。';
  if (standing === 'updated') return '本次会使用；技能在工序保存后已更新，用的是现在启用的版本。';
  if (standing === 'excluded') return '本次不用：只对这一次任务有效，工序和技能的设置都不变。';
  if (standing === 'missing') return `缺失，不能开始：${reason}请选「本次不用」，或在工序里移除这项引用。`;
  if (standing === 'manual-only') return `还不能开始：${reason}要使用请选「本次使用（由我指定）」，否则选「本次不用」。`;
  return `不能使用，不能开始：${reason}${skill.updated ? '技能在工序保存后已更新。' : ''}处理后再更新计划，或选「本次不用」。`;
}
