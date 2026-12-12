import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { COMPOSITE_PROCEDURE_EXECUTOR, procedureStageUsesModel, type ProcedureDefinitionDocument, type ProcedureSkillInput, type ProcedureSkillReference } from '../../shared/protocol/procedures.js';
import { BASELINE_ANALYSIS_KIND } from '../../shared/protocol.js';
import { canonicalJson, requireAnalysis } from '../analysis/canonical.js';
import { assessSkillText } from '../imported-skill-compatibility.js';
import { ImportedSkills } from '../imported-skills.js';
import type { CompositeMember } from './composite.js';

/**
 * Issue #1772 (K6): the imported Skills one procedure version names as its methods. A reference is a name for a Skill and nothing more:
 * it opts in to none, turns none on for a Book, adds no tool and is no step of the procedure. Whether a task may use it is decided by
 * the Skill's own opt-in when the task is previewed and again when it is authorized (`analysis/task-skills.ts`).
 */

/** The most Skills one task uses, whoever names them. */
export const MAX_TASK_SKILLS = 4;

const input: z.ZodType<readonly ProcedureSkillInput[]> = z.array(z.object({
  skillId: z.uuid(),
  categoryIds: z.array(z.string().min(1).max(80)).min(1).max(16).optional(),
  references: z.array(z.string().min(1).max(240)).min(1).max(16).optional(),
}).strict()).max(16);
export const validProcedureSkills = (value: unknown): boolean => value === undefined || input.safeParse(value).success;

/** The kinds of task that can take Skills at all; a launch policy may allow fewer (`taskSkillsPermitted`). */
export const kindTakesSkills = (kind: string): boolean => kind === BASELINE_ANALYSIS_KIND || kind.startsWith('editorial-review/');

/** What one member of a composite is given: the references for it, or for every member, when it can take Skills. */
export function memberSkills(document: ProcedureDefinitionDocument, categoryId: string, kind: string, deferred: boolean): readonly ProcedureSkillReference[] {
  return deferred || !kindTakesSkills(kind) ? [] : (document.skills ?? []).filter((entry) => entry.categoryIds === undefined || entry.categoryIds.includes(categoryId));
}

const sameSet = (left: readonly string[] | undefined, right: readonly string[] | undefined): boolean =>
  canonicalJson(left === undefined ? null : [...left].sort()) === canonicalJson(right === undefined ? null : [...right].sort());
const distinct = (values: readonly string[]): boolean => new Set(values).size === values.length;

/**
 * The references of the next version. A Skill in the library is recorded as it is now. One deleted meanwhile keeps its record word for word
 * when neither its members nor its files are changed, so that it stands in the way of no other edit; otherwise it can only be taken out.
 */
export function resolveProcedureSkills(db: DatabaseSync, earlier: readonly ProcedureSkillReference[] | undefined, next: readonly ProcedureSkillInput[] | undefined): readonly ProcedureSkillReference[] {
  if (next === undefined) return earlier ?? [];
  requireAnalysis(validProcedureSkills(next) && distinct(next.map((entry) => entry.skillId)), 'PROCEDURE_SKILLS_INVALID', '请核对工序引用的技能。');
  const skills = new ImportedSkills(db);
  return next.map(({ skillId, categoryIds, references }): ProcedureSkillReference => {
    requireAnalysis(distinct(categoryIds ?? []) && distinct(references ?? []), 'PROCEDURE_SKILLS_INVALID', '请核对工序引用的技能。');
    const choice = { ...(categoryIds === undefined ? {} : { categoryIds: [...categoryIds] }), ...(references === undefined ? {} : { references: [...references] }) };
    const known = earlier?.find((entry) => entry.skillId === skillId);
    const live = db.prepare('SELECT 1 FROM imported_skills WHERE skill_id = ?').get(skillId) !== undefined && skills.isLive(skillId);
    if (!live && known !== undefined && sameSet(known.categoryIds, categoryIds) && sameSet(known.references, references)) return known;
    requireAnalysis(live, 'PROCEDURE_SKILL_NOT_FOUND', known === undefined ? '要引用的技能不存在或已删除。' : `技能《${known.name}》已删除：可以保留原样或从工序中移除，不能更改它的成员或参考文件。`);
    const revision = skills.revision(skills.currentRevisionId(skillId));
    const files = references === undefined ? [] : assessSkillText(revision.workingFiles, skills.snapshot(revision.snapshotId).origin).references.map(({ path }) => path);
    requireAnalysis((references ?? []).every((path) => files.includes(path)), 'PROCEDURE_SKILL_REFERENCE_INVALID', `技能《${revision.name}》没有所选的参考文件。`);
    return { skillId, revisionId: revision.revisionId, name: revision.name, ...choice };
  });
}

/** What can be told from the procedure alone, so that a version never carries a reference no task of it could use. */
export function validateProcedureSkills(document: ProcedureDefinitionDocument, executorKind: string, members: readonly CompositeMember[]): void {
  const skills = document.skills ?? [];
  if (skills.length === 0) return;
  if (executorKind !== COMPOSITE_PROCEDURE_EXECUTOR) {
    // 统合总结 reads the other categories' records and is no task the editor chooses.
    requireAnalysis(kindTakesSkills(executorKind) && executorKind !== 'editorial-review/run-synthesis' && document.stages.some((stage) => procedureStageUsesModel(stage, document.stages)), 'PROCEDURE_SKILLS_UNSUPPORTED', '这类任务不能使用技能。');
    requireAnalysis(skills.every((entry) => entry.categoryIds === undefined), 'PROCEDURE_SKILLS_INVALID', '只有组合工序可以为成员分别引用技能。');
    requireAnalysis(skills.length <= MAX_TASK_SKILLS, 'PROCEDURE_SKILLS_TOO_MANY', `一项任务最多使用 ${MAX_TASK_SKILLS} 个技能。`);
    return;
  }
  for (const { skillId, name, categoryIds } of skills) {
    const takes = members.filter((entry) => (entry.view.skills ?? []).some((skill) => skill.skillId === skillId)).map((entry) => entry.member.categoryId);
    requireAnalysis(takes.length > 0 && (categoryIds ?? []).every((categoryId) => takes.includes(categoryId)), 'PROCEDURE_SKILLS_UNSUPPORTED',
      `技能《${name}》所选的成员不能使用技能：确定性检查、事实核查和空闲时处理的成员都不使用。`);
  }
  requireAnalysis(members.every((entry) => (entry.view.skills ?? []).length <= MAX_TASK_SKILLS), 'PROCEDURE_SKILLS_TOO_MANY', `每个成员最多使用 ${MAX_TASK_SKILLS} 个技能。`);
}
