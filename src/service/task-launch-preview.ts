import type { EditorialStore } from './store.js';
import { StoreError } from './store-records.js';
import { TaskLaunchPreview, type TaskLaunchContext } from './task-plan-creation.js';
import { baselineAnalysisPlan, withLedgerRunControls } from './task-plan.js';
import type { TaskWorkReader } from './task-work.js';
import type { BaselineAnalysisProjection, LaunchPolicyProjection } from '../shared/protocol.js';
import type { TaskLaunchPreviewInput, TaskLaunchPreviewProjection, ReviewExecutionLaunchInput } from '../shared/runtime-execution-config.js';

export function previewTaskLaunch(store: EditorialStore, input: TaskLaunchPreviewInput, policy: LaunchPolicyProjection,
  title: (bookId: string) => string, review: (input: ReviewExecutionLaunchInput) => TaskLaunchPreviewProjection, work: TaskWorkReader): TaskLaunchPreviewProjection {
  const preview: NonNullable<TaskLaunchContext['preview']> = (ledger, task, describe) => ledger.previewLaunch(task,
    'planEdits' in input.launch.input ? input.launch.input.planEdits : undefined, (projection, blocks, components) => {
      const skills = input.launch.operation === 'launchBaselineAnalysis' ? input.launch.input.skills : undefined;
      const plan = describe === undefined ? baselineAnalysisPlan({ projection: projection as BaselineAnalysisProjection, bookTitle: title(input.bookId), blocks })
        : describe(projection, blocks, title(input.bookId));
      const shown = work.previewRead(launchPreviewProjection(withLedgerRunControls(plan, projection as BaselineAnalysisProjection, blocks), projection.coverageManifest!.units.length), ledger.definition.kind);
      // Read without a choice too: the procedure this plan pins may name Skills, and the start checks them either way.
      const used = store.skillLibrary.previewTask(input.bookId, [{ categoryId: null, kind: ledger.definition.kind, procedure: projection.planEnvelope!.procedure,
        goal: projection.taskIntent!.goal, envelope: components['plan-envelope'], provider: components['provider-resolution-plan'], background: 'startWhen' in input.launch.input && input.launch.input.startWhen === 'idle' }], ledger.launch, skills);
      throw new TaskLaunchPreview(used === undefined ? shown : { ...shown, skills: used });
    }, 'relaunchOf' in input.launch.input && input.launch.input.relaunchOf?.cancelsFirst === true);
  const launch = input.launch;
  try {
    switch (launch.operation) {
      case 'launchReviewRun': return review({ ...launch.input, bookId: input.bookId });
      case 'startScopedAiEdit': throw new StoreError('TASK_PREVIEW_FAILED', '这次计划暂时无法读取。');
      case 'launchBaselineAnalysis': store.launchBaselineAnalysis({ ...launch.input, bookId: input.bookId }, policy, 'now', preview); break;
      case 'launchCustomAnalysis': store.launchCustomAnalysis({ ...launch.input, bookId: input.bookId }, policy, 'now', preview); break;
      case 'launchWritingTask': store.launchWritingTask({ ...launch.input, bookId: input.bookId }, policy, 'now', preview); break;
      case 'launchInitialEvaluation': store.launchInitialEvaluation({ ...launch.input, bookId: input.bookId }, policy, 'now', preview); break;
      case 'launchReadersReport': store.launchReadersReport({ ...launch.input, bookId: input.bookId }, policy, 'now', preview); break;
      case 'launchEvaluationRewrite': store.launchEvaluationRewrite({ ...launch.input, bookId: input.bookId }, policy, 'now', preview); break;
    }
  } catch (result) { if (result instanceof TaskLaunchPreview) return result.projection; throw result; }
  throw new StoreError('TASK_PREVIEW_FAILED', '这次计划暂时无法读取。');
}

export function launchPreviewProjection(plan: import('../shared/protocol.js').TaskPlanProjection, units: number): TaskLaunchPreviewProjection {
  return { steps: plan.steps.map(step => `${step.label}${step.removed ? '（本次不做）' : ''}`),
    scope: plan.scope.process, units, reference: plan.scope.reference, send: plan.kind === 'review-run' ? plan.service.send : `${plan.scope.send}；${plan.service.send}`, usage: plan.service.usage,
    adaptations: plan.boundary.adaptable.map(entry => entry.id === 'factual-tool-retry' ? entry.label
      : `${entry.label}：${entry.removed ? '不允许' : entry.askFirst ? '先问我' : '允许'}`),
    ...(plan.estimate === undefined ? {} : { estimate: plan.estimate }) };
}
