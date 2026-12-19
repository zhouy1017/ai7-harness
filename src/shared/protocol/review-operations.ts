import type { ServiceJobProjection } from '../protocol.js';
import type { ReviewExecutionLaunchInput, TaskExecutionLaunchInput } from '../runtime-execution-config.js';
import type { ServiceWireOutput } from './analysis.js';
import type {
  AuthorizeReviewRunInput,
  CancelReviewRunInput,
  ContinueReviewRunInput,
  GenerateReviewReportInput,
  InspectReviewFindingOfMarkInput,
  InspectReviewFindingOfMarkRendererInput,
  InspectReviewWorkspaceInput,
  PrepareReviewRunInput,
  RecordReviewFindingDispositionInput,
  ReviewFindingOfMarkProjection,
  ReviewWorkspaceProjection,
} from './review-runs.js';

export interface ReviewOperationMap {
  /**
   * 审阅 (Issue #417, plan slice S69). The workspace is one read; preparing a Review Run is a
   * cooperative job; the one approval records the Run's authorization and starts its drive loop at once,
   * so the answer already reads the Run `running`; 继续审阅 drives a stopped Run again. A finding's
   * decisions other than 忽略并说明 go through the mark and Apply operations with the finding's `markId`.
   */
  inspectReviewWorkspace: { input: InspectReviewWorkspaceInput; output: ReviewWorkspaceProjection };
  launchReviewRun: { input: ReviewExecutionLaunchInput; output: ReviewWorkspaceProjection };
  prepareReviewRun: { input: PrepareReviewRunInput; output: ServiceJobProjection };
  authorizeReviewRun: { input: AuthorizeReviewRunInput; output: ReviewWorkspaceProjection };
  continueReviewRun: { input: ContinueReviewRunInput; output: ReviewWorkspaceProjection };
  recordReviewFindingDisposition: { input: RecordReviewFindingDispositionInput; output: ReviewWorkspaceProjection };
  generateReviewReport: { input: GenerateReviewReportInput; output: ReviewWorkspaceProjection };
  /** 生成统合总结 (Issue #1506): the summary alone for a settled Run, under the dispatch choice made now; then driven like the Run. */
  generateReviewSynthesis: { input: GenerateReviewReportInput & TaskExecutionLaunchInput; output: ReviewWorkspaceProjection };
  inspectReviewFindingOfMark: { input: InspectReviewFindingOfMarkInput; output: ReviewFindingOfMarkProjection | null };
  quickStartReviewRun: {
    input: { bookId: string; reviewRunId: string; planEnvelopeDigest: string; ruleVersionId: string };
    output: { outcome: 'started' | 'fell-back'; reasons: ReadonlyArray<string>; projection: ReviewWorkspaceProjection };
  };
  cancelReviewRun: { input: CancelReviewRunInput; output: ReviewWorkspaceProjection };
}

export type ReviewOperation = keyof ReviewOperationMap;

export interface ReviewRendererApi {
  /**
   * 审阅 of the Book the window is showing (Issue #417). Inspecting without a Run opens the latest; a
   * running Run is followed by inspecting it again, and its executing category carries its progress.
   */
  inspectReviewWorkspace(input?: Omit<InspectReviewWorkspaceInput, 'bookId'>): Promise<ReviewWorkspaceProjection>;
  /** 先看计划: a `review-run-preparation` job, followed with `pollServiceJob` and stopped with `cancelServiceJob`. */
  launchReviewRun(input: Omit<ReviewOperationMap['launchReviewRun']['input'], 'bookId'>): Promise<ServiceWireOutput<ReviewWorkspaceProjection>>;
  prepareReviewRun(input: Omit<PrepareReviewRunInput, 'bookId'>): Promise<ServiceWireOutput<ServiceJobProjection>>;
  /**
   * The one approval — the Task Drawer bar's 开始任务 since Issue #420 (S74a); the Run is already being driven
   * when the answer arrives. Refused with `EXECUTION_BUSY`, before anything is written, while other Runs hold
   * every place of the governor (Issue #49, S14).
   */
  authorizeReviewRun(input: Omit<AuthorizeReviewRunInput, 'bookId'>): Promise<ReviewWorkspaceProjection>;
  continueReviewRun(input: Omit<ContinueReviewRunInput, 'bookId'>): Promise<ReviewWorkspaceProjection>;
  /** 忽略并说明; every other decision on a finding is the mark and Apply operations' with its `markId`. */
  recordReviewFindingDisposition(input: Omit<RecordReviewFindingDispositionInput, 'bookId'>): Promise<ReviewWorkspaceProjection>;
  generateReviewReport(input: Omit<GenerateReviewReportInput, 'bookId'>): Promise<ReviewWorkspaceProjection>;
  generateReviewSynthesis(input: Omit<ReviewOperationMap['generateReviewSynthesis']['input'], 'bookId'>): Promise<ServiceWireOutput<ReviewWorkspaceProjection>>;
  /** 查看任务 on a Mark Card: the Run a `review-category` mark came from, `null` for any other mark. */
  inspectReviewFindingOfMark(input: InspectReviewFindingOfMarkRendererInput): Promise<ReviewFindingOfMarkProjection | null>;
  quickStartReviewRun(input: Omit<ReviewOperationMap['quickStartReviewRun']['input'], 'bookId'>): Promise<ReviewOperationMap['quickStartReviewRun']['output']>;
  /** 取消任务 of the current Book's Review Run a Series Retrieval Exclusion stopped (Issue #64, S29b). */
  cancelReviewRun(input: Omit<CancelReviewRunInput, 'bookId'>): Promise<ReviewWorkspaceProjection>;
}
