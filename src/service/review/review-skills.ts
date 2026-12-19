import type { DatabaseSync } from 'node:sqlite';
import type { AnalysisProjection } from '../../shared/protocol.js';
import type { BaselineAnalysisStore, LaunchBinding } from '../analysis/baseline-analysis-store.js';
import { isRecord } from '../analysis/canonical.js';
import { plannedTaskTakesSkills, previewLaunchSkills, type EditorSkillChoices, type PlannedSkillTask } from '../analysis/task-skills.js';
import { planProcedureSkills } from '../procedures/composite.js';
import { requireReview } from './review-errors.js';

/** The imported Skills of one 审阅 (Issue #1772): each category on its own frozen plan, under the one approval of the whole Run. */

/** One category as its ledger froze it, with the procedure version that plan pins; nothing to check when neither that nor the editor names a Skill. */
export function reviewSkillTask(db: DatabaseSync, ledger: BaselineAnalysisStore, categoryId: string, projection: AnalysisProjection, background: boolean,
  choices: EditorSkillChoices | undefined): readonly PlannedSkillTask[] {
  const { taskIntent, planEnvelope } = projection;
  if (choices === undefined && planProcedureSkills(db, planEnvelope!.digest, ledger.definition.kind).length === 0) return [];
  return [{ categoryId, background, kind: ledger.definition.kind, goal: taskIntent!.goal, provider: projection.providerResolutionPlan, procedure: planEnvelope!.procedure,
    envelope: ledger.frozenPlan(taskIntent!.taskIntentId, planEnvelope!.digest).components['plan-envelope'] }];
}

/** Every part is checked against its frozen plan before anything starts: a refusal here leaves nothing of the Run begun. */
export function requireReviewSkills(db: DatabaseSync, bookId: string, tasks: readonly PlannedSkillTask[], launch: LaunchBinding, choices: EditorSkillChoices | undefined): void {
  const problem = previewLaunchSkills(db, bookId, tasks, launch, choices)?.problem ?? null;
  requireReview(problem === null, problem?.code ?? '', problem?.message ?? '');
}

/**
 * The Skills the editor chose for the whole review, as one category may use them: a category that takes none keeps only what was turned
 * off. What the category's procedure names is not among them; the ledger reads that from the frozen plan.
 */
export function categorySkillChoices(approval: Readonly<Record<string, unknown>>, task: { readonly kind: string; readonly taskIntentId: string; readonly planEnvelopeDigest: string },
  ledger: BaselineAnalysisStore, background: boolean): EditorSkillChoices | undefined {
  const choices = approval.skills as EditorSkillChoices | undefined;
  const envelope = ledger.frozenPlan(task.taskIntentId, task.planEnvelopeDigest).components['plan-envelope'];
  if (isRecord(envelope) && envelope.compositionVersion === 4) {
    // Older mixed approvals explicitly left these units out, even when another category used Skills.
    if (background || approval.unitSkillPlanDigest !== task.planEnvelopeDigest) return undefined;
    return { requestedSkillIds: [], excludedSkillIds: [], ...choices, unitSkillPlanDigest: task.planEnvelopeDigest };
  }
  if (choices === undefined) return undefined;
  return plannedTaskTakesSkills({ kind: task.kind, envelope, background }, ledger.launch) ? choices : { requestedSkillIds: [], excludedSkillIds: choices.excludedSkillIds };
}
