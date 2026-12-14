import type { AnalysisProjection, TaskPlanProjection, TaskSkillChoices } from '../shared/protocol.js';
import type { ManifestBlockInput } from './analysis/coverage-manifest.js';
import type { BaselineAnalysisStore, BaselineAnalysisPrepareInput, BaselineAnalysisPreparationResult, LaunchBinding } from './analysis/baseline-analysis-store.js';
import type { PlanEditsProjection } from '../shared/protocol/analysis-plan.js';
import type { TaskLaunchPreviewProjection } from '../shared/runtime-execution-config.js';

/** Stops the shared contract builder before its persistence callback, carrying only the read-only projection. */
export class TaskLaunchPreview {
  constructor(readonly projection: TaskLaunchPreviewProjection) {}
}

export type TaskPlanDescription = (projection: AnalysisProjection, blocks: ReadonlyArray<ManifestBlockInput>, bookTitle: string) => TaskPlanProjection;

/** Shared validation/contract builders choose their writer; a launch never enters preparation. */
export type TaskPlanCreator = ((ledger: BaselineAnalysisStore, input: Extract<BaselineAnalysisPrepareInput, { phase: 'start' }>, describe?: TaskPlanDescription) => BaselineAnalysisPreparationResult) & { readonly previewAfterCancellation?: boolean };

export interface TaskLaunchContext {
  readonly snapshotId: string;
  readonly execution: LaunchBinding;
  readonly planEdits?: PlanEditsProjection;
  /** The editor's choice of imported Skills (Issue #1772), frozen with the Run this launch writes. */
  readonly skills?: TaskSkillChoices;
  readonly startWhen?: 'now' | 'idle' | 'when-online';
  readonly previewAfterCancellation?: boolean;
  readonly preview?: (ledger: BaselineAnalysisStore, input: Extract<BaselineAnalysisPrepareInput, { phase: 'start' }>, describe?: TaskPlanDescription) => never;
}

export function launchedTaskPlan(context: TaskLaunchContext): TaskPlanCreator {
  const create: TaskPlanCreator = (ledger, input, describe) => {
    // Cached kind ledgers own contracts, not this start's execution choice.
    const bound = ledger.forkForLaunch(context.execution);
    if (context.preview !== undefined) return context.preview(bound, input, describe);
    return { done: true, workId: null, completed: 1, total: 1,
      projection: bound.launchTask({ ...input, launchStartWhen: context.startWhen ?? 'now' }, context.snapshotId, context.execution, false, context.planEdits, context.skills) };
  };
  return Object.assign(create, { previewAfterCancellation: context.preview !== undefined && context.previewAfterCancellation === true });
}
