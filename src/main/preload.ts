import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { DiagnosticsApi } from './diagnostics.js';
import {
  FINDING_DIALOGUE_CHANNELS,
  MODEL_COMPARISON_CHANNELS,
  IPC_CHANNELS,
  isNonActivatingBookOpen,
  MAIN_EVENTS,
  type CommitNewBookRendererInput,
  type CommitManuscriptReimportRendererInput,
  type CommitSourceImportRendererInput,
  type EditorClipboardCommand,
  type InspectReviewFindingOfMarkRendererInput,
  type PickerReselectResult,
  type PickerStageResult,
  type RendererApi,
  type TaskOverviewCall,
  type TaskOverviewCallResult,
  type ServiceWireOutput,
  type RendererCallResult,
  type WireServiceOperationMap as ServiceOperationMap,
} from '../shared/protocol.js';
import {
  PREFERENCE_IPC_CHANNELS,
  type PreferencesProjection,
  type PreferencesRendererApi,
  type NotificationsRendererApi,
  type NotificationNavigation,
  type SavePreferenceInput,
} from '../shared/preferences.js';
import { APPEARANCE_IPC_CHANNEL, appearanceFromArguments, decorateRoot, type AppearanceRendererApi, type AppearanceState } from '../shared/appearance.js';

function markServiceInterrupted(): void {
  const mark = (): void => {
    document.documentElement.dataset['ai7ServiceState'] = 'interrupted';
  };
  if (document.documentElement) mark();
  else window.addEventListener('DOMContentLoaded', mark, { once: true });
}

function markCloseBlocked(): void {
  const mark = (): void => {
    document.documentElement.dataset['ai7CloseState'] = 'blocked';
  };
  if (document.documentElement) mark();
  else window.addEventListener('DOMContentLoaded', mark, { once: true });
}

function markProductReady(): void {
  const mark = (): void => {
    document.documentElement.dataset['ai7ProductReady'] = 'true';
  };
  if (document.documentElement) mark();
  else window.addEventListener('DOMContentLoaded', mark, { once: true });
}

let bookWorkbenchRouteGeneration = 0;
function markBookWorkbenchRouteChanged(): void {
  const mark = (): void => {
    bookWorkbenchRouteGeneration += 1;
    document.documentElement.dataset['ai7BookWorkbenchRouteGeneration'] = String(bookWorkbenchRouteGeneration);
  };
  if (document.documentElement) mark();
  else window.addEventListener('DOMContentLoaded', mark, { once: true });
}

function reportCloseRisk(): void {
  ipcRenderer.send(MAIN_EVENTS.closeRiskChanged, document.documentElement.dataset['ai7CloseRisk'] === 'true');
}

type J02ObservedOperation =
  | 'startSearch'
  | 'startReplacementCommit'
  | 'cancelServiceJob'
  | 'flushJournalEdit'
  | 'commitReplacement'
  | 'saveMilestone'
  | 'undoManuscript'
  | 'redoManuscript';

interface J02IpcEvent {
  ordinal: number;
  operation: J02ObservedOperation;
  phase: 'invoke' | 'result' | 'error';
  jobId?: string;
  kind?: string;
  state?: string;
}

const J02_OBSERVED_CHANNELS = new Map<string, J02ObservedOperation>([
  [IPC_CHANNELS.startSearch, 'startSearch'],
  [IPC_CHANNELS.startReplacementCommit, 'startReplacementCommit'],
  [IPC_CHANNELS.cancelServiceJob, 'cancelServiceJob'],
  [IPC_CHANNELS.flushJournalEdit, 'flushJournalEdit'],
  [IPC_CHANNELS.commitReplacement, 'commitReplacement'],
  [IPC_CHANNELS.saveMilestone, 'saveMilestone'],
  [IPC_CHANNELS.undoManuscript, 'undoManuscript'],
  [IPC_CHANNELS.redoManuscript, 'redoManuscript'],
]);
const j02IpcEvents: J02IpcEvent[] = [];
const j02IpcCounts = new Map<J02ObservedOperation, number>();
let j02IpcOrdinal = 0;
const j02ObservationEnabled = process.env['AI7_E2E_JOURNEY'] === 'J-02';

function jobTruth(value: unknown): Pick<J02IpcEvent, 'jobId' | 'kind' | 'state'> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  return {
    ...(typeof record['jobId'] === 'string' ? { jobId: record['jobId'] } : {}),
    ...(typeof record['kind'] === 'string' ? { kind: record['kind'] } : {}),
    ...(typeof record['state'] === 'string' ? { state: record['state'] } : {}),
  };
}

function observeJ02Ipc(
  operation: J02ObservedOperation,
  phase: J02IpcEvent['phase'],
  value: unknown,
): void {
  if (!j02ObservationEnabled) return;
  const inputJobId = value !== null && typeof value === 'object' && !Array.isArray(value) &&
      typeof (value as Record<string, unknown>)['jobId'] === 'string'
    ? String((value as Record<string, unknown>)['jobId'])
    : undefined;
  j02IpcEvents.push({
    ordinal: ++j02IpcOrdinal,
    operation,
    phase,
    ...(inputJobId === undefined ? {} : { jobId: inputJobId }),
    ...jobTruth(value),
  });
  if (j02IpcEvents.length > 128) j02IpcEvents.splice(0, j02IpcEvents.length - 128);
}

if (j02ObservationEnabled) {
  const observation = Object.freeze({
    snapshot: () => ({
      counts: Object.fromEntries(j02IpcCounts),
      events: structuredClone(j02IpcEvents),
    }),
  });
  Object.defineProperty(globalThis, '__ai7J02IpcObservation', {
    value: observation,
    configurable: false,
    enumerable: false,
    writable: false,
  });
}

// J-02's Edit Journal write-failure injection (Issue #951, T0-1): a J-02-only global of this isolated world, never a `window.ai7`
// member, so no other launch's page can reach it; main and the service refuse it anyway unless the launch armed it.
if (j02ObservationEnabled) {
  Object.defineProperty(globalThis, '__ai7J02JournalFault', {
    value: Object.freeze({
      set: (mode: ServiceOperationMap['setEditJournalFault']['input']['mode']) =>
        invoke<ServiceOperationMap['setEditJournalFault']['output']>(IPC_CHANNELS.setEditJournalFault, { mode }),
    }),
    configurable: false,
    enumerable: false,
    writable: false,
  });
}

ipcRenderer.on(MAIN_EVENTS.serviceInterrupted, markServiceInterrupted);
ipcRenderer.on(MAIN_EVENTS.closeBlocked, markCloseBlocked);
ipcRenderer.on(MAIN_EVENTS.productReady, markProductReady);
ipcRenderer.on(MAIN_EVENTS.bookWorkbenchRouteChanged, markBookWorkbenchRouteChanged);

const closeRiskObserver = new MutationObserver(reportCloseRisk);
const observeCloseRisk = (): void => {
  closeRiskObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-ai7-close-risk'],
  });
  reportCloseRisk();
};
if (document.documentElement) observeCloseRisk();
else window.addEventListener('DOMContentLoaded', observeCloseRisk, { once: true });

// Issue #1769: the appearance this window was created with decorates the root as soon as the parser has made it — before
// the stylesheet applies and anything is painted — so no window opens in another palette's colours. The appearance event
// that follows is the authority from then on.
const openingAppearance = appearanceFromArguments(process.argv);
if (openingAppearance) {
  const decorate = (): boolean => {
    if (!document.documentElement) return false;
    decorateRoot(document.documentElement, openingAppearance);
    return true;
  };
  if (!decorate()) new MutationObserver((_records, observer) => { if (decorate()) observer.disconnect(); }).observe(document, { childList: true });
}

async function invoke<Result>(channel: string, input?: unknown): Promise<Result> {
  const observedOperation = J02_OBSERVED_CHANNELS.get(channel);
  if (observedOperation && j02ObservationEnabled) {
    j02IpcCounts.set(observedOperation, (j02IpcCounts.get(observedOperation) ?? 0) + 1);
    observeJ02Ipc(observedOperation, 'invoke', input);
  }
  try {
    const envelope = (await ipcRenderer.invoke(channel, input)) as RendererCallResult<Result>;
    if (envelope.ok) {
      if (observedOperation) observeJ02Ipc(observedOperation, 'result', envelope.result);
      return envelope.result;
    }
    if (observedOperation) observeJ02Ipc(observedOperation, 'error', input);
    throw Object.freeze({ code: envelope.error.code, message: envelope.error.message });
  } catch (error) {
    const bridgedFailure = typeof error === 'object' && error !== null &&
      'code' in error && typeof error.code === 'string' &&
      'message' in error && typeof error.message === 'string';
    if (observedOperation && !bridgedFailure) observeJ02Ipc(observedOperation, 'error', input);
    throw error;
  }
}

if (process.platform !== 'win32' && process.platform !== 'darwin') throw new Error('Unsupported renderer platform.');

// Local view and input configuration (Issue #934, slice 11a) rides beside the service's members: main-owned, no protocol op.
const api: RendererApi & PreferencesRendererApi & AppearanceRendererApi & NotificationsRendererApi = Object.freeze({
  listCrashRecords: () => invoke<Awaited<ReturnType<DiagnosticsApi['listCrashRecords']>>>('ai7:diagnostics:list-crashes'),
  exportDiagnosticsBundle: () => invoke<Awaited<ReturnType<DiagnosticsApi['exportDiagnosticsBundle']>>>('ai7:diagnostics:export'),
  revealDiagnosticsLocation: () => invoke<Awaited<ReturnType<DiagnosticsApi['revealDiagnosticsLocation']>>>('ai7:diagnostics:reveal'),
  platform: process.platform,
  getStartup: () => invoke<ServiceOperationMap['getStartup']['output']>(IPC_CHANNELS.getStartup),
  getRecoveryComparison: (input: ServiceOperationMap['getRecoveryComparison']['input']) =>
    invoke<ServiceOperationMap['getRecoveryComparison']['output']>(IPC_CHANNELS.getRecoveryComparison, input),
  viewRecoveryCandidate: (input: ServiceOperationMap['viewRecoveryCandidate']['input']) =>
    invoke<ServiceOperationMap['viewRecoveryCandidate']['output']>(IPC_CHANNELS.viewRecoveryCandidate, input),
  deferRecovery: (input: ServiceOperationMap['deferRecovery']['input']) =>
    invoke<ServiceOperationMap['deferRecovery']['output']>(IPC_CHANNELS.deferRecovery, input),
  restoreRecovery: (input: Omit<ServiceOperationMap['restoreRecovery']['input'], 'restorationId'>) =>
    invoke<ServiceOperationMap['restoreRecovery']['output']>(IPC_CHANNELS.restoreRecovery, input),
  importBundledSampleBook: () => invoke<PickerStageResult>(IPC_CHANNELS.importBundledSampleBook),
  getImportStartup: () =>
    invoke<ServiceOperationMap['getImportStartup']['output']>(IPC_CHANNELS.getImportStartup),
  selectAndStageManuscript: () => invoke<PickerStageResult>(IPC_CHANNELS.selectAndStageManuscript),
  stageDroppedManuscript: (file: File) => invoke<PickerStageResult>(IPC_CHANNELS.selectAndStageManuscript, { droppedPath: webUtils.getPathForFile(file) }),
  returnImportToEditing: (input: ServiceOperationMap['returnImportToEditing']['input']) => invoke<ServiceOperationMap['returnImportToEditing']['output']>(IPC_CHANNELS.returnImportToEditing, input),
  continueImportDraft: (input: ServiceOperationMap['continueImportDraft']['input']) =>
    invoke<ServiceOperationMap['continueImportDraft']['output']>(IPC_CHANNELS.continueImportDraft, input),
  reselectImportDraft: (input: { draftId: string; expectedDraftVersion: number }) =>
    invoke<PickerReselectResult>(IPC_CHANNELS.reselectImportDraft, input),
  abandonImportDraft: (input: Parameters<RendererApi['abandonImportDraft']>[0]) =>
    invoke<ServiceOperationMap['abandonImportDraft']['output']>(IPC_CHANNELS.abandonImportDraft, input),
  prepareBookCreation: (input: ServiceOperationMap['prepareBookCreation']['input']) =>
    invoke<ServiceOperationMap['prepareBookCreation']['output']>(IPC_CHANNELS.prepareBookCreation, input),
  commitBookCreation: (input: ServiceOperationMap['commitBookCreation']['input']) =>
    invoke<ServiceOperationMap['commitBookCreation']['output']>(IPC_CHANNELS.commitBookCreation, input),
  getBookOverview: (input: ServiceOperationMap['getBookOverview']['input']) =>
    invoke<ServiceOperationMap['getBookOverview']['output']>(IPC_CHANNELS.getBookOverview, input),
  inspectEditorialWorkspaceProfile: () =>
    invoke<ServiceOperationMap['inspectEditorialWorkspaceProfile']['output']>(IPC_CHANNELS.inspectEditorialWorkspaceProfile),
  installEditorialWorkspaceProfile: () =>
    invoke<ServiceOperationMap['installEditorialWorkspaceProfile']['output']>(IPC_CHANNELS.installEditorialWorkspaceProfile),
  enableEditorialWorkspaceProfile: () =>
    invoke<ServiceOperationMap['enableEditorialWorkspaceProfile']['output']>(IPC_CHANNELS.enableEditorialWorkspaceProfile),
  inspectTaskAuthorization: () =>
    invoke<ServiceOperationMap['inspectTaskAuthorization']['output']>(IPC_CHANNELS.inspectTaskAuthorization),
  inspectTaskPlan: (input: Omit<ServiceOperationMap['inspectTaskPlan']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['inspectTaskPlan']['output']>(IPC_CHANNELS.inspectTaskPlan, input),
  resolveUnconfirmedOutcomes: (input: Omit<ServiceOperationMap['resolveUnconfirmedOutcomes']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['resolveUnconfirmedOutcomes']['output']>(IPC_CHANNELS.resolveUnconfirmedOutcomes, input),
  inspectForegroundExecutionBoundary: (input: Omit<
    ServiceOperationMap['inspectForegroundExecutionBoundary']['input'],
    'bookId'
  >) => invoke<ServiceOperationMap['inspectForegroundExecutionBoundary']['output']>(
    IPC_CHANNELS.inspectForegroundExecutionBoundary,
    input,
  ),
  prepareTaskAuthorization: (input: Omit<ServiceOperationMap['prepareTaskAuthorization']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['prepareTaskAuthorization']['output']>(IPC_CHANNELS.prepareTaskAuthorization, input),
  authorizeTaskAuthorization: (input: Omit<ServiceOperationMap['authorizeTaskAuthorization']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['authorizeTaskAuthorization']['output']>(IPC_CHANNELS.authorizeTaskAuthorization, input),
  getTaskPlanPage: (input: Omit<ServiceOperationMap['getTaskPlanPage']['input'], 'bookId'>) => invoke<ServiceOperationMap['getTaskPlanPage']['output']>(IPC_CHANNELS.getTaskPlanPage, input),
  getBaselineAnalysisPage: (input: Omit<ServiceOperationMap['getBaselineAnalysisPage']['input'], 'bookId'>) => invoke<ServiceOperationMap['getBaselineAnalysisPage']['output']>(IPC_CHANNELS.getBaselineAnalysisPage, input),
  getCoverageManifestUnits: (input: Omit<ServiceOperationMap['getCoverageManifestUnits']['input'], 'bookId'>) => invoke<ServiceOperationMap['getCoverageManifestUnits']['output']>(IPC_CHANNELS.getCoverageManifestUnits, input),
  getAnalysisRevisionUnits: (input: Omit<ServiceOperationMap['getAnalysisRevisionUnits']['input'], 'bookId'>) => invoke<ServiceOperationMap['getAnalysisRevisionUnits']['output']>(IPC_CHANNELS.getAnalysisRevisionUnits, input),
  getAnalysisRevisionOverview: (input: Omit<ServiceOperationMap['getAnalysisRevisionOverview']['input'], 'bookId'>) => invoke<ServiceOperationMap['getAnalysisRevisionOverview']['output']>(IPC_CHANNELS.getAnalysisRevisionOverview, input),
  getAnalysisRunReportRows: (input: Omit<ServiceOperationMap['getAnalysisRunReportRows']['input'], 'bookId'>) => invoke<ServiceOperationMap['getAnalysisRunReportRows']['output']>(IPC_CHANNELS.getAnalysisRunReportRows, input),
  getBaselineAnalysisRangePlan: (input: Omit<ServiceOperationMap['getBaselineAnalysisRangePlan']['input'], 'bookId'>) => invoke<ServiceOperationMap['getBaselineAnalysisRangePlan']['output']>(IPC_CHANNELS.getBaselineAnalysisRangePlan, input),
  inspectBaselineAnalysis: (input?: Omit<ServiceOperationMap['inspectBaselineAnalysis']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['inspectBaselineAnalysis']['output']>(IPC_CHANNELS.inspectBaselineAnalysis, input ?? { revisionId: null }),
  inspectBookFindings: (input?: Parameters<RendererApi['inspectBookFindings']>[0]) =>
    invoke<ServiceOperationMap['inspectBookFindings']['output']>(IPC_CHANNELS.inspectBookFindings, input ?? { offset: 0 }),
  inspectParagraphAnalysis: (input: Omit<ServiceOperationMap['inspectParagraphAnalysis']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['inspectParagraphAnalysis']['output']>(IPC_CHANNELS.inspectParagraphAnalysis, input),
  previewTaskLaunch: (input: Omit<ServiceOperationMap['previewTaskLaunch']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['previewTaskLaunch']['output']>(IPC_CHANNELS.previewTaskLaunch, input),
  launchBaselineAnalysis: (input: Omit<ServiceOperationMap['launchBaselineAnalysis']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['launchBaselineAnalysis']['output']>(IPC_CHANNELS.launchBaselineAnalysis, input),
  launchCustomAnalysis: (input: Omit<ServiceOperationMap['launchCustomAnalysis']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['launchCustomAnalysis']['output']>(IPC_CHANNELS.launchCustomAnalysis, input),
  launchWritingTask: (input: Omit<ServiceOperationMap['launchWritingTask']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['launchWritingTask']['output']>(IPC_CHANNELS.launchWritingTask, input),
  launchInitialEvaluation: (input: Omit<ServiceOperationMap['launchInitialEvaluation']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['launchInitialEvaluation']['output']>(IPC_CHANNELS.launchInitialEvaluation, input),
  launchReadersReport: (input: Omit<ServiceOperationMap['launchReadersReport']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['launchReadersReport']['output']>(IPC_CHANNELS.launchReadersReport, input),
  launchEvaluationRewrite: (input: Omit<ServiceOperationMap['launchEvaluationRewrite']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['launchEvaluationRewrite']['output']>(IPC_CHANNELS.launchEvaluationRewrite, input),
  prepareBaselineAnalysis: (input: Omit<ServiceOperationMap['prepareBaselineAnalysis']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['prepareBaselineAnalysis']['output']>(IPC_CHANNELS.prepareBaselineAnalysis, input),
  authorizeBaselineAnalysis: (input: Omit<ServiceOperationMap['authorizeBaselineAnalysis']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['authorizeBaselineAnalysis']['output']>(IPC_CHANNELS.authorizeBaselineAnalysis, input),
  startBaselineAnalysisWhenOnline: (input: Omit<ServiceOperationMap['startBaselineAnalysisWhenOnline']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['startBaselineAnalysisWhenOnline']['output']>(IPC_CHANNELS.startBaselineAnalysisWhenOnline, input),
  cancelWaitingBaselineAnalysis: (input: Omit<ServiceOperationMap['cancelWaitingBaselineAnalysis']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['cancelWaitingBaselineAnalysis']['output']>(IPC_CHANNELS.cancelWaitingBaselineAnalysis, input),
  startTaskWhenIdle: (input: Omit<ServiceOperationMap['startTaskWhenIdle']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['startTaskWhenIdle']['output']>(IPC_CHANNELS.startTaskWhenIdle, input),
  startTaskWhenOnline: (input: Omit<ServiceOperationMap['startTaskWhenOnline']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['startTaskWhenOnline']['output']>(IPC_CHANNELS.startTaskWhenOnline, input),
  cancelWaitingTask: (input: Omit<ServiceOperationMap['cancelWaitingTask']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['cancelWaitingTask']['output']>(IPC_CHANNELS.cancelWaitingTask, input),
  cancelBaselineAnalysisRun: (input: Omit<ServiceOperationMap['cancelBaselineAnalysisRun']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['cancelBaselineAnalysisRun']['output']>(IPC_CHANNELS.cancelBaselineAnalysisRun, input),
  pauseBaselineAnalysisRun: (input: Omit<ServiceOperationMap['pauseBaselineAnalysisRun']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['pauseBaselineAnalysisRun']['output']>(IPC_CHANNELS.pauseBaselineAnalysisRun, input),
  controlTaskRun: (input: Omit<ServiceOperationMap['controlTaskRun']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['controlTaskRun']['output']>(IPC_CHANNELS.controlTaskRun, input),
  editTaskPlan: (input: Omit<ServiceOperationMap['editTaskPlan']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['editTaskPlan']['output']>(IPC_CHANNELS.editTaskPlan, input),
  redoTaskPlan: (input: Omit<ServiceOperationMap['redoTaskPlan']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['redoTaskPlan']['output']>(IPC_CHANNELS.redoTaskPlan, input),
  quickStartReviewRun: (input: Omit<ServiceOperationMap['quickStartReviewRun']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['quickStartReviewRun']['output']>(IPC_CHANNELS.quickStartReviewRun, input),
  resumeBaselineAnalysisRun: (input: Omit<ServiceOperationMap['resumeBaselineAnalysisRun']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['resumeBaselineAnalysisRun']['output']>(IPC_CHANNELS.resumeBaselineAnalysisRun, input),
  editBaselineAnalysisPlan: (input: Omit<ServiceOperationMap['editBaselineAnalysisPlan']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['editBaselineAnalysisPlan']['output']>(IPC_CHANNELS.editBaselineAnalysisPlan, input),
  answerBaselineAnalysisClarification: (input: Omit<ServiceOperationMap['answerBaselineAnalysisClarification']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['answerBaselineAnalysisClarification']['output']>(IPC_CHANNELS.answerBaselineAnalysisClarification, input),
  runReconnectPreflight: () =>
    invoke<ServiceOperationMap['runReconnectPreflight']['output']>(IPC_CHANNELS.runReconnectPreflight),
  quickStartBaselineAnalysis: (input: Omit<ServiceOperationMap['quickStartBaselineAnalysis']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['quickStartBaselineAnalysis']['output']>(IPC_CHANNELS.quickStartBaselineAnalysis, input),
  setDefaultExecutionRule: (input: Omit<ServiceOperationMap['setDefaultExecutionRule']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['setDefaultExecutionRule']['output']>(IPC_CHANNELS.setDefaultExecutionRule, input),
  inspectDefaultExecutionRules: () =>
    invoke<ServiceOperationMap['inspectDefaultExecutionRules']['output']>(IPC_CHANNELS.inspectDefaultExecutionRules),
  deactivateDefaultExecutionRule: (input: ServiceOperationMap['deactivateDefaultExecutionRule']['input']) =>
    invoke<ServiceOperationMap['deactivateDefaultExecutionRule']['output']>(IPC_CHANNELS.deactivateDefaultExecutionRule, input),
  inspectBackgroundAnalysisEnrollment: (input?: { kind?: string }) =>
    invoke<ServiceOperationMap['inspectBackgroundAnalysisEnrollment']['output']>(IPC_CHANNELS.inspectBackgroundAnalysisEnrollment, input),
  enrollBackgroundAnalysis: (input: Omit<ServiceOperationMap['enrollBackgroundAnalysis']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['enrollBackgroundAnalysis']['output']>(IPC_CHANNELS.enrollBackgroundAnalysis, input),
  revokeBackgroundAnalysisEnrollment: (input: Omit<ServiceOperationMap['revokeBackgroundAnalysisEnrollment']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['revokeBackgroundAnalysisEnrollment']['output']>(IPC_CHANNELS.revokeBackgroundAnalysisEnrollment, input),
  holdBackgroundAnalysisEnrollment: (input: Omit<ServiceOperationMap['holdBackgroundAnalysisEnrollment']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['holdBackgroundAnalysisEnrollment']['output']>(IPC_CHANNELS.holdBackgroundAnalysisEnrollment, input),
  inspectStandardTables: (input: Parameters<RendererApi['inspectStandardTables']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['inspectStandardTables']>>>(IPC_CHANNELS.inspectStandardTables, input),
  inspectStandardTable: (input: Parameters<RendererApi['inspectStandardTable']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['inspectStandardTable']>>>(IPC_CHANNELS.inspectStandardTable, input),
  previewStandardTableImport: (input: Parameters<RendererApi['previewStandardTableImport']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['previewStandardTableImport']>>>(IPC_CHANNELS.previewStandardTableImport, input),
  commitStandardTableImport: (input: Parameters<RendererApi['commitStandardTableImport']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['commitStandardTableImport']>>>(IPC_CHANNELS.commitStandardTableImport, input),
  saveStandardTable: (input: Parameters<RendererApi['saveStandardTable']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['saveStandardTable']>>>(IPC_CHANNELS.saveStandardTable, input),
  setStandardTableEnabled: (input: Parameters<RendererApi['setStandardTableEnabled']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['setStandardTableEnabled']>>>(IPC_CHANNELS.setStandardTableEnabled, input),
  deleteStandardTable: (input: Parameters<RendererApi['deleteStandardTable']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['deleteStandardTable']>>>(IPC_CHANNELS.deleteStandardTable, input),
  restorePreinstalledStandardTables: (input: Parameters<RendererApi['restorePreinstalledStandardTables']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['restorePreinstalledStandardTables']>>>(IPC_CHANNELS.restorePreinstalledStandardTables, input),
  inspectReviewGuidelines: (input?: ServiceOperationMap['inspectReviewGuidelines']['input']) =>
    invoke<ServiceOperationMap['inspectReviewGuidelines']['output']>(IPC_CHANNELS.inspectReviewGuidelines, input ?? {}),
  previewReviewGuidelineVersion: (input: { documentId: string; previewId?: string; clausePage?: number }) =>
    invoke<ServiceOperationMap['previewReviewGuidelineVersion']['output'] | null>(IPC_CHANNELS.previewReviewGuidelineVersion, input),
  importReviewGuidelineVersion: (input: ServiceOperationMap['importReviewGuidelineVersion']['input']) =>
    invoke<ServiceOperationMap['importReviewGuidelineVersion']['output']>(IPC_CHANNELS.importReviewGuidelineVersion, input),
  previewImportedExemplar: () => invoke<ServiceOperationMap['previewImportedExemplar']['output'] | null>(IPC_CHANNELS.previewImportedExemplar),
  importEarlierExemplar: (input: ServiceOperationMap['importEarlierExemplar']['input']) =>
    invoke<ServiceOperationMap['importEarlierExemplar']['output']>(IPC_CHANNELS.importEarlierExemplar, input),
  decideImportedExemplar: (input: ServiceOperationMap['decideImportedExemplar']['input']) =>
    invoke<ServiceOperationMap['decideImportedExemplar']['output']>(IPC_CHANNELS.decideImportedExemplar, input),
  inspectExemplars: (input?: ServiceOperationMap['inspectExemplars']['input']) =>
    invoke<ServiceOperationMap['inspectExemplars']['output']>(IPC_CHANNELS.inspectExemplars, input ?? { after: null }),
  admitReadersReportExemplar: (input: ServiceOperationMap['admitReadersReportExemplar']['input']) =>
    invoke<ServiceOperationMap['admitReadersReportExemplar']['output']>(IPC_CHANNELS.admitReadersReportExemplar, input),
  procedureLibrary: (input: Parameters<RendererApi['procedureLibrary']>[0]) => invoke<ServiceOperationMap['procedureLibrary']['output']>(IPC_CHANNELS.procedureLibrary, input),
  inspectKnowledgeProcedures: () => invoke<ServiceOperationMap['inspectKnowledgeProcedures']['output']>(IPC_CHANNELS.inspectKnowledgeProcedures),
  // 可复用工序 and 开发建议 (Issue #65, S30; ADR 0087).
  inspectCapturedProcedures: () => invoke<ServiceOperationMap['inspectCapturedProcedures']['output']>(IPC_CHANNELS.inspectCapturedProcedures),
  // 外部 Skill and 工序推荐 (Issue #66; ADR 0090): the picker opens in main; nothing here names a path.
  skillLibrary: ((command) => invoke(IPC_CHANNELS.skillLibrary, command)) as RendererApi['skillLibrary'],
  importSkillPackage: (input?: Parameters<RendererApi['importSkillPackage']>[0]) => invoke<Awaited<ReturnType<RendererApi['importSkillPackage']>>>(IPC_CHANNELS.importSkillPackage, input),
  validateImportedSkill: (input: Parameters<RendererApi['validateImportedSkill']>[0]) => invoke<ServiceOperationMap['validateImportedSkill']['output']>(IPC_CHANNELS.validateImportedSkill, input),
  installImportedSkill: (input: Parameters<RendererApi['installImportedSkill']>[0]) => invoke<ServiceOperationMap['installImportedSkill']['output']>(IPC_CHANNELS.installImportedSkill, input),
  enableImportedSkill: (input: Parameters<RendererApi['enableImportedSkill']>[0]) => invoke<ServiceOperationMap['enableImportedSkill']['output']>(IPC_CHANNELS.enableImportedSkill, input),
  inspectImportedSkills: (input: Parameters<RendererApi['inspectImportedSkills']>[0]) => invoke<ServiceOperationMap['inspectImportedSkills']['output']>(IPC_CHANNELS.inspectImportedSkills, input),
  // 外部 Skill updates (Issue #89; ADR 0090 §3): the picker opens in main; nothing here names a path.
  checkImportedSkillUpdate: (input: Parameters<RendererApi['checkImportedSkillUpdate']>[0]) => invoke<Awaited<ReturnType<RendererApi['checkImportedSkillUpdate']>>>(IPC_CHANNELS.checkImportedSkillUpdate, input),
  inspectImportedSkillUpdate: (input: Parameters<RendererApi['inspectImportedSkillUpdate']>[0]) => invoke<ServiceOperationMap['inspectImportedSkillUpdate']['output']>(IPC_CHANNELS.inspectImportedSkillUpdate, input),
  adoptImportedSkillUpdate: (input: Parameters<RendererApi['adoptImportedSkillUpdate']>[0]) => invoke<ServiceOperationMap['adoptImportedSkillUpdate']['output']>(IPC_CHANNELS.adoptImportedSkillUpdate, input),
  dismissImportedSkillUpdate: (input: Parameters<RendererApi['dismissImportedSkillUpdate']>[0]) => invoke<ServiceOperationMap['dismissImportedSkillUpdate']['output']>(IPC_CHANNELS.dismissImportedSkillUpdate, input),
  createImportedSkillUpdateRule: (input: Parameters<RendererApi['createImportedSkillUpdateRule']>[0]) => invoke<ServiceOperationMap['createImportedSkillUpdateRule']['output']>(IPC_CHANNELS.createImportedSkillUpdateRule, input),
  revokeImportedSkillUpdateRule: (input: Parameters<RendererApi['revokeImportedSkillUpdateRule']>[0]) => invoke<ServiceOperationMap['revokeImportedSkillUpdateRule']['output']>(IPC_CHANNELS.revokeImportedSkillUpdateRule, input),
  rollbackImportedSkill: (input: Parameters<RendererApi['rollbackImportedSkill']>[0]) => invoke<ServiceOperationMap['rollbackImportedSkill']['output']>(IPC_CHANNELS.rollbackImportedSkill, input),
  recommendProcedures: (input: Parameters<RendererApi['recommendProcedures']>[0]) => invoke<ServiceOperationMap['recommendProcedures']['output']>(IPC_CHANNELS.recommendProcedures, input),
  inspectCapturedProcedure: (input: Parameters<RendererApi['inspectCapturedProcedure']>[0]) =>
    invoke<ServiceOperationMap['inspectCapturedProcedure']['output']>(IPC_CHANNELS.inspectCapturedProcedure, input),
  inspectDeveloperProposal: (input: Parameters<RendererApi['inspectDeveloperProposal']>[0]) =>
    invoke<ServiceOperationMap['inspectDeveloperProposal']['output']>(IPC_CHANNELS.inspectDeveloperProposal, input),
  inspectProcedureCapture: (input: Parameters<RendererApi['inspectProcedureCapture']>[0]) =>
    invoke<ServiceOperationMap['inspectProcedureCapture']['output']>(IPC_CHANNELS.inspectProcedureCapture, input),
  saveCapturedProcedure: (input: Parameters<RendererApi['saveCapturedProcedure']>[0]) =>
    invoke<ServiceOperationMap['saveCapturedProcedure']['output']>(IPC_CHANNELS.saveCapturedProcedure, input),
  previewCapturedProcedureValidation: (input: Parameters<RendererApi['previewCapturedProcedureValidation']>[0]) =>
    invoke<ServiceOperationMap['previewCapturedProcedureValidation']['output']>(IPC_CHANNELS.previewCapturedProcedureValidation, input),
  enableCapturedProcedure: (input: Parameters<RendererApi['enableCapturedProcedure']>[0]) =>
    invoke<ServiceOperationMap['enableCapturedProcedure']['output']>(IPC_CHANNELS.enableCapturedProcedure, input),
  previewCapturedProcedureStop: (input: Parameters<RendererApi['previewCapturedProcedureStop']>[0]) =>
    invoke<ServiceOperationMap['previewCapturedProcedureStop']['output']>(IPC_CHANNELS.previewCapturedProcedureStop, input),
  stopCapturedProcedure: (input: Parameters<RendererApi['stopCapturedProcedure']>[0]) =>
    invoke<ServiceOperationMap['stopCapturedProcedure']['output']>(IPC_CHANNELS.stopCapturedProcedure, input),
  inspectCustomAnalysisDimensions: (input: Parameters<RendererApi['inspectCustomAnalysisDimensions']>[0]) =>
    invoke<ServiceOperationMap['inspectCustomAnalysisDimensions']['output']>(IPC_CHANNELS.inspectCustomAnalysisDimensions, input),
  saveCustomAnalysisDimension: (input: Parameters<RendererApi['saveCustomAnalysisDimension']>[0]) =>
    invoke<ServiceOperationMap['saveCustomAnalysisDimension']['output']>(IPC_CHANNELS.saveCustomAnalysisDimension, input),
  enableCustomAnalysisDimension: (input: Parameters<RendererApi['enableCustomAnalysisDimension']>[0]) =>
    invoke<ServiceOperationMap['enableCustomAnalysisDimension']['output']>(IPC_CHANNELS.enableCustomAnalysisDimension, input),
  stopCustomAnalysisDimension: (input: Parameters<RendererApi['stopCustomAnalysisDimension']>[0]) =>
    invoke<ServiceOperationMap['stopCustomAnalysisDimension']['output']>(IPC_CHANNELS.stopCustomAnalysisDimension, input),
  prepareCustomAnalysis: (input: Parameters<RendererApi['prepareCustomAnalysis']>[0]) =>
    invoke<ServiceOperationMap['prepareCustomAnalysis']['output']>(IPC_CHANNELS.prepareCustomAnalysis, input),
  inspectCapturedProcedureApplicability: (input?: Parameters<RendererApi['inspectCapturedProcedureApplicability']>[0]) =>
    invoke<ServiceOperationMap['inspectCapturedProcedureApplicability']['output']>(IPC_CHANNELS.inspectCapturedProcedureApplicability, input ?? {}),
  inspectCapturedProcedureRun: (input: Parameters<RendererApi['inspectCapturedProcedureRun']>[0]) =>
    invoke<ServiceOperationMap['inspectCapturedProcedureRun']['output']>(IPC_CHANNELS.inspectCapturedProcedureRun, input),
  saveDeveloperProposal: (input: Parameters<RendererApi['saveDeveloperProposal']>[0]) =>
    invoke<ServiceOperationMap['saveDeveloperProposal']['output']>(IPC_CHANNELS.saveDeveloperProposal, input),
  saveDeveloperProposalFile: (input: Parameters<RendererApi['saveDeveloperProposalFile']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['saveDeveloperProposalFile']>>>(IPC_CHANNELS.saveDeveloperProposalFile, input),
  inspectLibraryMaterials: (input?: ServiceOperationMap['inspectLibraryMaterials']['input']) =>
    invoke<ServiceOperationMap['inspectLibraryMaterials']['output']>(IPC_CHANNELS.inspectLibraryMaterials, input ?? { after: null }),
  inspectLibraryMaterial: (input: ServiceOperationMap['inspectLibraryMaterial']['input']) =>
    invoke<ServiceOperationMap['inspectLibraryMaterial']['output']>(IPC_CHANNELS.inspectLibraryMaterial, input),
  readLibraryDecisionReason: (input: ServiceOperationMap['readLibraryDecisionReason']['input']) =>
    invoke<ServiceOperationMap['readLibraryDecisionReason']['output']>(IPC_CHANNELS.readLibraryDecisionReason, input),
  inspectLibraryMaterialSegments: (input: ServiceOperationMap['inspectLibraryMaterialSegments']['input']) =>
    invoke<ServiceOperationMap['inspectLibraryMaterialSegments']['output']>(IPC_CHANNELS.inspectLibraryMaterialSegments, input),
  searchReferableMaterials: (input: ServiceOperationMap['searchReferableMaterials']['input']) =>
    invoke<ServiceOperationMap['searchReferableMaterials']['output']>(IPC_CHANNELS.searchReferableMaterials, input),
  queryMaterialVectors: (input: ServiceOperationMap['queryMaterialVectors']['input']) =>
    invoke<ServiceOperationMap['queryMaterialVectors']['output']>(IPC_CHANNELS.queryMaterialVectors, input),
  requestMaterialTranslation: (input: ServiceOperationMap['requestMaterialTranslation']['input']) =>
    invoke<ServiceOperationMap['requestMaterialTranslation']['output']>(IPC_CHANNELS.requestMaterialTranslation, input),
  previewLibraryMaterial: () =>
    invoke<ServiceOperationMap['previewLibraryMaterial']['output'] | null>(IPC_CHANNELS.previewLibraryMaterial),
  addLibraryMaterial: (input: ServiceOperationMap['addLibraryMaterial']['input']) =>
    invoke<ServiceOperationMap['addLibraryMaterial']['output']>(IPC_CHANNELS.addLibraryMaterial, input),
  inspectResearchEvidence: (input: Parameters<RendererApi['inspectResearchEvidence']>[0]) =>
    invoke<ServiceOperationMap['inspectResearchEvidence']['output']>(IPC_CHANNELS.inspectResearchEvidence, input),
  saveEvidenceAsMaterial: (input: { bookId: string; evidenceId: string; title?: string | null }) =>
    invoke<ServiceOperationMap['saveEvidenceAsMaterial']['output']>(IPC_CHANNELS.saveEvidenceAsMaterial, input),
  inspectFactualVerification: (input: Parameters<RendererApi['inspectFactualVerification']>[0]) =>
    invoke<ServiceOperationMap['inspectFactualVerification']['output']>(IPC_CHANNELS.inspectFactualVerification, input),
  inspectEvidenceWorkspace: (input: Parameters<RendererApi['inspectEvidenceWorkspace']>[0]) =>
    invoke<ServiceOperationMap['inspectEvidenceWorkspace']['output']>(IPC_CHANNELS.inspectEvidenceWorkspace, input),
  openSourceInBrowser: (input: Parameters<RendererApi['openSourceInBrowser']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['openSourceInBrowser']>>>(IPC_CHANNELS.openSourceInBrowser, input),
  renderSearchSuggestions: (input: Parameters<RendererApi['renderSearchSuggestions']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['renderSearchSuggestions']>>>(IPC_CHANNELS.renderSearchSuggestions, input),
  recordVerificationReviewDecision: (input: Parameters<RendererApi['recordVerificationReviewDecision']>[0]) =>
    invoke<ServiceOperationMap['recordVerificationReviewDecision']['output']>(IPC_CHANNELS.recordVerificationReviewDecision, input),
  prepareCorrectionProposal: (input: Parameters<RendererApi['prepareCorrectionProposal']>[0]) =>
    invoke<ServiceOperationMap['prepareCorrectionProposal']['output']>(IPC_CHANNELS.prepareCorrectionProposal, input),
  saveCorrectionProposal: (input: Parameters<RendererApi['saveCorrectionProposal']>[0]) =>
    invoke<ServiceOperationMap['saveCorrectionProposal']['output']>(IPC_CHANNELS.saveCorrectionProposal, input),
  decideLibraryMaterial: (input: ServiceOperationMap['decideLibraryMaterial']['input']) =>
    invoke<ServiceOperationMap['decideLibraryMaterial']['output']>(IPC_CHANNELS.decideLibraryMaterial, input),
  inspectEvaluationProfiles: (input?: { before: number | null }) => invoke<ServiceOperationMap['inspectEvaluationProfiles']['output']>(IPC_CHANNELS.inspectEvaluationProfiles, input ?? {}),
  saveEvaluationProfile: (input: ServiceOperationMap['saveEvaluationProfile']['input']) => invoke<ServiceOperationMap['saveEvaluationProfile']['output']>(IPC_CHANNELS.saveEvaluationProfile, input),
  inspectEvaluation: (input: { recordId: string | null; recordsBefore?: number | null }) =>
    invoke<ServiceOperationMap['inspectEvaluation']['output']>(IPC_CHANNELS.inspectEvaluation, input),
  startEvaluation: (input?: { fromInitial: boolean; skipDamaged?: boolean }) =>
    invoke<ServiceOperationMap['startEvaluation']['output']>(IPC_CHANNELS.startEvaluation, input),
  saveEvaluation: (input: Omit<ServiceOperationMap['saveEvaluation']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['saveEvaluation']['output']>(IPC_CHANNELS.saveEvaluation, input),
  prepareInitialEvaluation: (input?: { materialIds?: ReadonlyArray<string>; seriesId?: string | null }) => invoke<ServiceOperationMap['prepareInitialEvaluation']['output']>(IPC_CHANNELS.prepareInitialEvaluation, input),
  authorizeInitialEvaluation: (input: Omit<ServiceOperationMap['authorizeInitialEvaluation']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['authorizeInitialEvaluation']['output']>(IPC_CHANNELS.authorizeInitialEvaluation, input),
  prepareReadersReport: (input: Omit<ServiceOperationMap['prepareReadersReport']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['prepareReadersReport']['output']>(IPC_CHANNELS.prepareReadersReport, input),
  authorizeReadersReport: (input: Omit<ServiceOperationMap['authorizeReadersReport']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['authorizeReadersReport']['output']>(IPC_CHANNELS.authorizeReadersReport, input),
  createReadersReportDraft: (input: Omit<ServiceOperationMap['createReadersReportDraft']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['createReadersReportDraft']['output']>(IPC_CHANNELS.createReadersReportDraft, input),
  prepareEvaluationRewrite: (input: Omit<ServiceOperationMap['prepareEvaluationRewrite']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['prepareEvaluationRewrite']['output']>(IPC_CHANNELS.prepareEvaluationRewrite, input),
  authorizeEvaluationRewrite: (input: Omit<ServiceOperationMap['authorizeEvaluationRewrite']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['authorizeEvaluationRewrite']['output']>(IPC_CHANNELS.authorizeEvaluationRewrite, input),
  decideEvaluationRewrite: (input: Omit<ServiceOperationMap['decideEvaluationRewrite']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['decideEvaluationRewrite']['output']>(IPC_CHANNELS.decideEvaluationRewrite, input),
  // 新建文档 · 写作任务 (Issue #432, S84a).
  inspectWritingTask: () => invoke<ServiceOperationMap['inspectWritingTask']['output']>(IPC_CHANNELS.inspectWritingTask),
  prepareWritingTask: (input: Omit<ServiceOperationMap['prepareWritingTask']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['prepareWritingTask']['output']>(IPC_CHANNELS.prepareWritingTask, input),
  authorizeWritingTask: (input: Omit<ServiceOperationMap['authorizeWritingTask']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['authorizeWritingTask']['output']>(IPC_CHANNELS.authorizeWritingTask, input),
  quickStartWritingTask: (input: Omit<ServiceOperationMap['quickStartWritingTask']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['quickStartWritingTask']['output']>(IPC_CHANNELS.quickStartWritingTask, input),
  createWritingDraft: (input: Omit<ServiceOperationMap['createWritingDraft']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['createWritingDraft']['output']>(IPC_CHANNELS.createWritingDraft, input),
  inspectAnalysisFeedback: (input: { revisionId: string }) =>
    invoke<ServiceOperationMap['inspectAnalysisFeedback']['output']>(IPC_CHANNELS.inspectAnalysisFeedback, input),
  recordAnalysisFeedback: (input: Omit<ServiceOperationMap['recordAnalysisFeedback']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['recordAnalysisFeedback']['output']>(IPC_CHANNELS.recordAnalysisFeedback, input),
  inspectHouseWordList: (input: ServiceOperationMap['inspectHouseWordList']['input']) => invoke<ServiceOperationMap['inspectHouseWordList']['output']>(IPC_CHANNELS.inspectHouseWordList, input),
  saveHouseWordList: (input: ServiceOperationMap['saveHouseWordList']['input']) => invoke<ServiceOperationMap['saveHouseWordList']['output']>(IPC_CHANNELS.saveHouseWordList, input),
  inspectReviewWorkspace: (input?: Omit<ServiceOperationMap['inspectReviewWorkspace']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['inspectReviewWorkspace']['output']>(IPC_CHANNELS.inspectReviewWorkspace, input ?? { reviewRunId: null }),
  launchReviewRun: (input: Omit<ServiceOperationMap['launchReviewRun']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['launchReviewRun']['output']>(IPC_CHANNELS.launchReviewRun, input),
  prepareReviewRun: (input: Omit<ServiceOperationMap['prepareReviewRun']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['prepareReviewRun']['output']>(IPC_CHANNELS.prepareReviewRun, input),
  authorizeReviewRun: (input: Omit<ServiceOperationMap['authorizeReviewRun']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['authorizeReviewRun']['output']>(IPC_CHANNELS.authorizeReviewRun, input),
  continueReviewRun: (input: Omit<ServiceOperationMap['continueReviewRun']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['continueReviewRun']['output']>(IPC_CHANNELS.continueReviewRun, input),
  recordReviewFindingDisposition: (input: Omit<ServiceOperationMap['recordReviewFindingDisposition']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['recordReviewFindingDisposition']['output']>(IPC_CHANNELS.recordReviewFindingDisposition, input),
  generateReviewReport: (input: Omit<ServiceOperationMap['generateReviewReport']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['generateReviewReport']['output']>(IPC_CHANNELS.generateReviewReport, input),
  generateReviewSynthesis: (input: Omit<ServiceOperationMap['generateReviewSynthesis']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['generateReviewSynthesis']['output']>(IPC_CHANNELS.generateReviewSynthesis, input),
  inspectNativeWebSwitch: (input: Omit<ServiceOperationMap['inspectNativeWebSwitch']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['inspectNativeWebSwitch']['output']>(IPC_CHANNELS.inspectNativeWebSwitch, input),
  switchFailedNativeWeb: (input: Omit<ServiceOperationMap['switchFailedNativeWeb']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['switchFailedNativeWeb']['output']>(IPC_CHANNELS.switchFailedNativeWeb, input),
  inspectReviewFindingOfMark: (input: InspectReviewFindingOfMarkRendererInput) =>
    invoke<ServiceOperationMap['inspectReviewFindingOfMark']['output']>(IPC_CHANNELS.inspectReviewFindingOfMark, input),
  // The review card's feedback (#1770 C2): the four finding-dialogue operations as typed; the Book is the window's route.
  inspectReviewFindingDialogue: (input: ServiceOperationMap['inspectReviewFindingDialogue']['input']) =>
    invoke<ServiceOperationMap['inspectReviewFindingDialogue']['output']>(FINDING_DIALOGUE_CHANNELS.inspectReviewFindingDialogue, input),
  followUpReviewFinding: (input: ServiceOperationMap['followUpReviewFinding']['input']) =>
    invoke<ServiceOperationMap['followUpReviewFinding']['output']>(FINDING_DIALOGUE_CHANNELS.followUpReviewFinding, input),
  adoptReviewFindingRevision: (input: ServiceOperationMap['adoptReviewFindingRevision']['input']) =>
    invoke<ServiceOperationMap['adoptReviewFindingRevision']['output']>(FINDING_DIALOGUE_CHANNELS.adoptReviewFindingRevision, input),
  rememberReviewFindingFeedback: (input: ServiceOperationMap['rememberReviewFindingFeedback']['input']) =>
    invoke<ServiceOperationMap['rememberReviewFindingFeedback']['output']>(FINDING_DIALOGUE_CHANNELS.rememberReviewFindingFeedback, input),
  // 换模型试读 (#1937): preview, the editor's one start, and the record; the Book is the window's route.
  previewModelComparison: (input: ServiceOperationMap['previewModelComparison']['input']) =>
    invoke<ServiceOperationMap['previewModelComparison']['output']>(MODEL_COMPARISON_CHANNELS.previewModelComparison, input),
  startModelComparison: (input: ServiceOperationMap['startModelComparison']['input']) =>
    invoke<ServiceOperationMap['startModelComparison']['output']>(MODEL_COMPARISON_CHANNELS.startModelComparison, input),
  stopModelComparison: (input: ServiceOperationMap['stopModelComparison']['input']) =>
    invoke<ServiceOperationMap['stopModelComparison']['output']>(MODEL_COMPARISON_CHANNELS.stopModelComparison, input),
  inspectModelComparison: (input: ServiceOperationMap['inspectModelComparison']['input']) =>
    invoke<ServiceOperationMap['inspectModelComparison']['output']>(MODEL_COMPARISON_CHANNELS.inspectModelComparison, input),
  listBooks: (input: ServiceOperationMap['listBooks']['input']) =>
    invoke<ServiceOperationMap['listBooks']['output']>(IPC_CHANNELS.listBooks, input),
  updateBookPeople: (input: Parameters<RendererApi['updateBookPeople']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['updateBookPeople']>>>(IPC_CHANNELS.updateBookPeople, input),
  inspectBookPersons: (input: Parameters<RendererApi['inspectBookPersons']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['inspectBookPersons']>>>(IPC_CHANNELS.inspectBookPersons, input),
  inspectPersonProfile: (input: Parameters<RendererApi['inspectPersonProfile']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['inspectPersonProfile']>>>(IPC_CHANNELS.inspectPersonProfile, input),
  findPersonSignatures: (input: Parameters<RendererApi['findPersonSignatures']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['findPersonSignatures']>>>(IPC_CHANNELS.findPersonSignatures, input),
  changeBookPerson: (input: Parameters<RendererApi['changeBookPerson']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['changeBookPerson']>>>(IPC_CHANNELS.changeBookPerson, input),
  inspectBookBrief: (input: Parameters<RendererApi['inspectBookBrief']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['inspectBookBrief']>>>(IPC_CHANNELS.inspectBookBrief, input),
  updateBookBrief: (input: Parameters<RendererApi['updateBookBrief']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['updateBookBrief']>>>(IPC_CHANNELS.updateBookBrief, input),
  offerComprehensiveReview: (input: Parameters<RendererApi['offerComprehensiveReview']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['offerComprehensiveReview']>>>(IPC_CHANNELS.offerComprehensiveReview, input),
  inspectReviewLedger: (input: Parameters<RendererApi['inspectReviewLedger']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['inspectReviewLedger']>>>(IPC_CHANNELS.inspectReviewLedger, input),
  syncReviewLedger: (input: Parameters<RendererApi['syncReviewLedger']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['syncReviewLedger']>>>(IPC_CHANNELS.syncReviewLedger, input),
  attachReviewLedgerRun: (input: Parameters<RendererApi['attachReviewLedgerRun']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['attachReviewLedgerRun']>>>(IPC_CHANNELS.attachReviewLedgerRun, input),
  decideReviewLedger: (input: Parameters<RendererApi['decideReviewLedger']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['decideReviewLedger']>>>(IPC_CHANNELS.decideReviewLedger, input),
  inspectDelivery: (input: Parameters<RendererApi['inspectDelivery']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['inspectDelivery']>>>(IPC_CHANNELS.inspectDelivery, input),
  readDeliveryDraft: (input: Parameters<RendererApi['readDeliveryDraft']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['readDeliveryDraft']>>>(IPC_CHANNELS.readDeliveryDraft, input),
  changeDeliveryDraft: (input: Parameters<RendererApi['changeDeliveryDraft']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['changeDeliveryDraft']>>>(IPC_CHANNELS.changeDeliveryDraft, input),
  previewAuthorOutline: (input: Parameters<RendererApi['previewAuthorOutline']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['previewAuthorOutline']>>>(IPC_CHANNELS.previewAuthorOutline, input),
  chooseAuthorOutlineExport: (input: Parameters<RendererApi['chooseAuthorOutlineExport']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['chooseAuthorOutlineExport']>>>(IPC_CHANNELS.chooseAuthorOutlineExport, input),
  recordAuthorDelivery: (input: Parameters<RendererApi['recordAuthorDelivery']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['recordAuthorDelivery']>>>(IPC_CHANNELS.recordAuthorDelivery, input),
  inspectEditorialContent: (input: Parameters<RendererApi['inspectEditorialContent']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['inspectEditorialContent']>>>(IPC_CHANNELS.inspectEditorialContent, input),
  chooseEditorialContent: (input: Parameters<RendererApi['chooseEditorialContent']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['chooseEditorialContent']>>>(IPC_CHANNELS.chooseEditorialContent, input),
  previewLightEdit: (input: Parameters<RendererApi['previewLightEdit']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['previewLightEdit']>>>(IPC_CHANNELS.previewLightEdit, input),
  prepareLightEdit: (input: Parameters<RendererApi['prepareLightEdit']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['prepareLightEdit']>>>(IPC_CHANNELS.prepareLightEdit, input),
  confirmLightEdit: (input: Parameters<RendererApi['confirmLightEdit']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['confirmLightEdit']>>>(IPC_CHANNELS.confirmLightEdit, input),
  inspectReturnedReview: (input: Parameters<RendererApi['inspectReturnedReview']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['inspectReturnedReview']>>>(IPC_CHANNELS.inspectReturnedReview, input),
  previewReturnedLink: (input: Parameters<RendererApi['previewReturnedLink']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['previewReturnedLink']>>>(IPC_CHANNELS.previewReturnedLink, input),
  confirmReturnedLink: (input: Parameters<RendererApi['confirmReturnedLink']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['confirmReturnedLink']>>>(IPC_CHANNELS.confirmReturnedLink, input),
  withdrawReturnedLink: (input: Parameters<RendererApi['withdrawReturnedLink']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['withdrawReturnedLink']>>>(IPC_CHANNELS.withdrawReturnedLink, input),
  compareReturned: (input: Parameters<RendererApi['compareReturned']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['compareReturned']>>>(IPC_CHANNELS.compareReturned, input),
  readReturnedPremises: (input: Parameters<RendererApi['readReturnedPremises']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['readReturnedPremises']>>>(IPC_CHANNELS.readReturnedPremises, input),
  previewReplyOutline: (input: Parameters<RendererApi['previewReplyOutline']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['previewReplyOutline']>>>(IPC_CHANNELS.previewReplyOutline, input),
  listSentOutlines: (input: Parameters<RendererApi['listSentOutlines']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['listSentOutlines']>>>(IPC_CHANNELS.listSentOutlines, input),
  listReturnedReplies: (input: Parameters<RendererApi['listReturnedReplies']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['listReturnedReplies']>>>(IPC_CHANNELS.listReturnedReplies, input),
  confirmReturnedReply: (input: Parameters<RendererApi['confirmReturnedReply']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['confirmReturnedReply']>>>(IPC_CHANNELS.confirmReturnedReply, input),
  readAgreement: (input: Parameters<RendererApi['readAgreement']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['readAgreement']>>>(IPC_CHANNELS.readAgreement, input),
  listLockedAgreements: (input: Parameters<RendererApi['listLockedAgreements']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['listLockedAgreements']>>>(IPC_CHANNELS.listLockedAgreements, input),
  listAgreedPlaces: (input: Parameters<RendererApi['listAgreedPlaces']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['listAgreedPlaces']>>>(IPC_CHANNELS.listAgreedPlaces, input),
  recordAgreement: (input: Parameters<RendererApi['recordAgreement']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['recordAgreement']>>>(IPC_CHANNELS.recordAgreement, input),
  acknowledgeAgreement: (input: Parameters<RendererApi['acknowledgeAgreement']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['acknowledgeAgreement']>>>(IPC_CHANNELS.acknowledgeAgreement, input),
  openReturnedOutline: (input: Parameters<RendererApi['openReturnedOutline']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['openReturnedOutline']>>>(IPC_CHANNELS.openReturnedOutline, input),
  confirmReturnedOutline: (input: Parameters<RendererApi['confirmReturnedOutline']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['confirmReturnedOutline']>>>(IPC_CHANNELS.confirmReturnedOutline, input),
  inspectContinuation: (input: Parameters<RendererApi['inspectContinuation']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['inspectContinuation']>>>(IPC_CHANNELS.inspectContinuation, input),
  previewContinuation: (input: Parameters<RendererApi['previewContinuation']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['previewContinuation']>>>(IPC_CHANNELS.previewContinuation, input),
  launchContinuation: (input: Parameters<RendererApi['launchContinuation']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['launchContinuation']>>>(IPC_CHANNELS.launchContinuation, input),
  carryContinuation: (input: Parameters<RendererApi['carryContinuation']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['carryContinuation']>>>(IPC_CHANNELS.carryContinuation, input),
  chooseReplyOutlineExport: (input: Parameters<RendererApi['chooseReplyOutlineExport']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['chooseReplyOutlineExport']>>>(IPC_CHANNELS.chooseReplyOutlineExport, input),
  chooseReturnedOutline: (input: Parameters<RendererApi['chooseReturnedOutline']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['chooseReturnedOutline']>>>(IPC_CHANNELS.chooseReturnedOutline, input),
  prepareNewBookReview: (input: ServiceOperationMap['prepareNewBookReview']['input']) =>
    invoke<ServiceOperationMap['prepareNewBookReview']['output']>(IPC_CHANNELS.prepareNewBookReview, input),
  commitNewBookImport: (input: CommitNewBookRendererInput) =>
    invoke<ServiceOperationMap['commitNewBookImport']['output']>(IPC_CHANNELS.commitNewBookImport, input),
  prepareSourceImportReview: (input: ServiceOperationMap['prepareSourceImportReview']['input']) =>
    invoke<ServiceOperationMap['prepareSourceImportReview']['output']>(IPC_CHANNELS.prepareSourceImportReview, input),
  commitSourceImport: (input: CommitSourceImportRendererInput) =>
    invoke<ServiceOperationMap['commitSourceImport']['output']>(IPC_CHANNELS.commitSourceImport, input),
  prepareManuscriptReimport: (input: ServiceOperationMap['prepareManuscriptReimport']['input']) =>
    invoke<ServiceOperationMap['prepareManuscriptReimport']['output']>(IPC_CHANNELS.prepareManuscriptReimport, input),
  getReimportMappingPage: (input: ServiceOperationMap['getReimportMappingPage']['input']) =>
    invoke<ServiceOperationMap['getReimportMappingPage']['output']>(IPC_CHANNELS.getReimportMappingPage, input),
  getReimportLineageSourceVersionPage: (input: ServiceOperationMap['getReimportLineageSourceVersionPage']['input']) =>
    invoke<ServiceOperationMap['getReimportLineageSourceVersionPage']['output']>(IPC_CHANNELS.getReimportLineageSourceVersionPage, input),
  acceptReimportDegradation: (input: ServiceOperationMap['acceptReimportDegradation']['input']) =>
    invoke<ServiceOperationMap['acceptReimportDegradation']['output']>(IPC_CHANNELS.acceptReimportDegradation, input),
  resolveReimportMapping: (input: ServiceOperationMap['resolveReimportMapping']['input']) =>
    invoke<ServiceOperationMap['resolveReimportMapping']['output']>(IPC_CHANNELS.resolveReimportMapping, input),
  commitManuscriptReimport: (input: CommitManuscriptReimportRendererInput) =>
    invoke<ServiceOperationMap['commitManuscriptReimport']['output']>(IPC_CHANNELS.commitManuscriptReimport, input),
  acknowledgeImportCompletion: (input: ServiceOperationMap['acknowledgeImportCompletion']['input']) =>
    invoke<ServiceOperationMap['acknowledgeImportCompletion']['output']>(IPC_CHANNELS.acknowledgeImportCompletion, input),
  getManuscriptWindow: (input: ServiceOperationMap['getManuscriptWindow']['input']) =>
    invoke<ServiceOperationMap['getManuscriptWindow']['output']>(IPC_CHANNELS.getManuscriptWindow, input),
  readManuscriptImageChunk: (input: ServiceOperationMap['readManuscriptImageChunk']['input']) =>
    invoke<ServiceOperationMap['readManuscriptImageChunk']['output']>(IPC_CHANNELS.readManuscriptImageChunk, input),
  flushJournalEdit: (input: ServiceOperationMap['flushJournalEdit']['input']) =>
    invoke<ServiceOperationMap['flushJournalEdit']['output']>(IPC_CHANNELS.flushJournalEdit, input),
  listPriorWork: () => invoke<ServiceOperationMap['listPriorWork']['output']>(IPC_CHANNELS.listPriorWork, {}),
  getManuscriptWindowAt: (input: ServiceOperationMap['getManuscriptWindowAt']['input']) =>
    invoke<ServiceOperationMap['getManuscriptWindowAt']['output']>(IPC_CHANNELS.getManuscriptWindowAt, input),
  createEditorialMark: (input: ServiceOperationMap['createEditorialMark']['input']) =>
    invoke<ServiceOperationMap['createEditorialMark']['output']>(IPC_CHANNELS.createEditorialMark, input),
  getEditorialMarkCard: (input: ServiceOperationMap['getEditorialMarkCard']['input']) =>
    invoke<ServiceOperationMap['getEditorialMarkCard']['output']>(IPC_CHANNELS.getEditorialMarkCard, input),
  updateEditorialMark: (input: ServiceOperationMap['updateEditorialMark']['input']) =>
    invoke<ServiceOperationMap['updateEditorialMark']['output']>(IPC_CHANNELS.updateEditorialMark, input),
  recordChangeSuggestionDecision: (input: ServiceOperationMap['recordChangeSuggestionDecision']['input']) =>
    invoke<ServiceOperationMap['recordChangeSuggestionDecision']['output']>(IPC_CHANNELS.recordChangeSuggestionDecision, input),
  recordProposalDecisionReason: (input: ServiceOperationMap['recordProposalDecisionReason']['input']) =>
    invoke<ServiceOperationMap['recordProposalDecisionReason']['output']>(IPC_CHANNELS.recordProposalDecisionReason, input),
  recordProposalDecisionFeedback: (input: ServiceOperationMap['recordProposalDecisionFeedback']['input']) =>
    invoke<ServiceOperationMap['recordProposalDecisionFeedback']['output']>(IPC_CHANNELS.recordProposalDecisionFeedback, input),
  inspectEditorialLearning: (input: ServiceOperationMap['inspectEditorialLearning']['input']) => invoke<ServiceOperationMap['inspectEditorialLearning']['output']>(IPC_CHANNELS.inspectEditorialLearning, input),
  inspectWordTrackedEditSample: (input: ServiceOperationMap['inspectWordTrackedEditSample']['input']) =>
    invoke<ServiceOperationMap['inspectWordTrackedEditSample']['output']>(IPC_CHANNELS.inspectWordTrackedEditSample, input),
  recordLearningReasonAsk: (input: Parameters<RendererApi['recordLearningReasonAsk']>[0]) => invoke<ServiceOperationMap['recordLearningReasonAsk']['output']>(IPC_CHANNELS.recordLearningReasonAsk, input),
  changeEditorialLearning: (input: ServiceOperationMap['changeEditorialLearning']['input']) => invoke<ServiceOperationMap['changeEditorialLearning']['output']>(IPC_CHANNELS.changeEditorialLearning, input),
  createEditorialMemory: (input: ServiceOperationMap['createEditorialMemory']['input']) => invoke<ServiceOperationMap['createEditorialMemory']['output']>(IPC_CHANNELS.createEditorialMemory, input),
  acceptEditorialMemory: (input: ServiceOperationMap['acceptEditorialMemory']['input']) => invoke<ServiceOperationMap['acceptEditorialMemory']['output']>(IPC_CHANNELS.acceptEditorialMemory, input),
  deactivateEditorialMemory: (input: ServiceOperationMap['deactivateEditorialMemory']['input']) => invoke<ServiceOperationMap['deactivateEditorialMemory']['output']>(IPC_CHANNELS.deactivateEditorialMemory, input),
  reenableReviewPreference: (input: ServiceOperationMap['reenableReviewPreference']['input']) => invoke<ServiceOperationMap['reenableReviewPreference']['output']>(IPC_CHANNELS.reenableReviewPreference, input),
  deleteReviewPreference: (input: ServiceOperationMap['deleteReviewPreference']['input']) => invoke<ServiceOperationMap['deleteReviewPreference']['output']>(IPC_CHANNELS.deleteReviewPreference, input),
  inspectLearningQueue: () => invoke<ServiceOperationMap['inspectLearningQueue']['output']>(IPC_CHANNELS.inspectLearningQueue, {}),
  authorizeBackgroundLearning: (input: ServiceOperationMap['authorizeBackgroundLearning']['input']) => invoke<ServiceOperationMap['authorizeBackgroundLearning']['output']>(IPC_CHANNELS.authorizeBackgroundLearning, input),
  inspectBackgroundLearningMemory: (input: Parameters<RendererApi['inspectBackgroundLearningMemory']>[0]) => invoke<ServiceOperationMap['inspectBackgroundLearningMemory']['output']>(IPC_CHANNELS.inspectBackgroundLearningMemory, input),
  inspectBackgroundLearningMemoryHistory: (input: ServiceOperationMap['inspectBackgroundLearningMemoryHistory']['input']) => invoke<ServiceOperationMap['inspectBackgroundLearningMemoryHistory']['output']>(IPC_CHANNELS.inspectBackgroundLearningMemoryHistory, input),
  changeBackgroundLearningMemory: (input: ServiceOperationMap['changeBackgroundLearningMemory']['input']) => invoke<ServiceOperationMap['changeBackgroundLearningMemory']['output']>(IPC_CHANNELS.changeBackgroundLearningMemory, input),
  inspectHouseReviewPreference: () => invoke<ServiceOperationMap['inspectHouseReviewPreference']['output']>(IPC_CHANNELS.inspectHouseReviewPreference, {}),
  rebuildHouseReviewPreference: () => invoke<ServiceOperationMap['rebuildHouseReviewPreference']['output']>(IPC_CHANNELS.rebuildHouseReviewPreference, {}),
  inspectEditQualitySignals: (input: ServiceOperationMap['inspectEditQualitySignals']['input']) => invoke<ServiceOperationMap['inspectEditQualitySignals']['output']>(IPC_CHANNELS.inspectEditQualitySignals, input),
  inspectLearningMaterials: (input: ServiceOperationMap['inspectLearningMaterials']['input']) =>
    invoke<ServiceOperationMap['inspectLearningMaterials']['output']>(IPC_CHANNELS.inspectLearningMaterials, input),
  inspectLearningMaterial: (input: ServiceOperationMap['inspectLearningMaterial']['input']) =>
    invoke<ServiceOperationMap['inspectLearningMaterial']['output']>(IPC_CHANNELS.inspectLearningMaterial, input),
  decideLearningMaterial: (input: ServiceOperationMap['decideLearningMaterial']['input']) =>
    invoke<ServiceOperationMap['decideLearningMaterial']['output']>(IPC_CHANNELS.decideLearningMaterial, input),
  inspectFeedbackHistory: (input = {}) =>
    invoke<ServiceOperationMap['inspectFeedbackHistory']['output']>(IPC_CHANNELS.inspectFeedbackHistory, input),
  inspectLearningAudit: (input = {}) =>
    invoke<ServiceOperationMap['inspectLearningAudit']['output']>(IPC_CHANNELS.inspectLearningAudit, input),
  inspectLearningLineage: (input: ServiceOperationMap['inspectLearningLineage']['input']) =>
    invoke<ServiceOperationMap['inspectLearningLineage']['output']>(IPC_CHANNELS.inspectLearningLineage, input),
  previewLearningRemediation: (input: ServiceOperationMap['previewLearningRemediation']['input']) =>
    invoke<ServiceOperationMap['previewLearningRemediation']['output']>(IPC_CHANNELS.previewLearningRemediation, input),
  recordLearningRemediation: (input: ServiceOperationMap['recordLearningRemediation']['input']) =>
    invoke<ServiceOperationMap['recordLearningRemediation']['output']>(IPC_CHANNELS.recordLearningRemediation, input),
  inspectEvaluationCalibration: (input: ServiceOperationMap['inspectEvaluationCalibration']['input'] = { after: null, focusBookId: null }) =>
    invoke<ServiceOperationMap['inspectEvaluationCalibration']['output']>(IPC_CHANNELS.inspectEvaluationCalibration, input),
  recordPublicationActuals: (input: ServiceOperationMap['recordPublicationActuals']['input']) =>
    invoke<ServiceOperationMap['recordPublicationActuals']['output']>(IPC_CHANNELS.recordPublicationActuals, input),
  setEvaluationPreferences: (input: ServiceOperationMap['setEvaluationPreferences']['input']) =>
    invoke<ServiceOperationMap['setEvaluationPreferences']['output']>(IPC_CHANNELS.setEvaluationPreferences, input),
  inspectSeriesList: (input?: { after?: ServiceOperationMap['inspectSeriesList']['input']['after'] }) =>
    invoke<ServiceOperationMap['inspectSeriesList']['output']>(IPC_CHANNELS.inspectSeriesList, { after: input?.after ?? null }),
  createSeries: (input: ServiceOperationMap['createSeries']['input']) =>
    invoke<ServiceOperationMap['createSeries']['output']>(IPC_CHANNELS.createSeries, input),
  inspectSeries: (input: ServiceOperationMap['inspectSeries']['input']) =>
    invoke<ServiceOperationMap['inspectSeries']['output']>(IPC_CHANNELS.inspectSeries, input),
  previewSeriesMembershipChange: (input: ServiceOperationMap['previewSeriesMembershipChange']['input']) =>
    invoke<ServiceOperationMap['previewSeriesMembershipChange']['output']>(IPC_CHANNELS.previewSeriesMembershipChange, input),
  changeSeriesMembership: (input: ServiceOperationMap['changeSeriesMembership']['input']) =>
    invoke<ServiceOperationMap['changeSeriesMembership']['output']>(IPC_CHANNELS.changeSeriesMembership, input),
  inspectBookSeries: (input: ServiceOperationMap['inspectBookSeries']['input']) =>
    invoke<ServiceOperationMap['inspectBookSeries']['output']>(IPC_CHANNELS.inspectBookSeries, input),
  inspectSeriesMembers: (input: ServiceOperationMap['inspectSeriesMembers']['input']) =>
    invoke<ServiceOperationMap['inspectSeriesMembers']['output']>(IPC_CHANNELS.inspectSeriesMembers, input),
  inspectSeriesCandidates: (input: ServiceOperationMap['inspectSeriesCandidates']['input']) =>
    invoke<ServiceOperationMap['inspectSeriesCandidates']['output']>(IPC_CHANNELS.inspectSeriesCandidates, input),
  inspectSeriesHistory: (input: ServiceOperationMap['inspectSeriesHistory']['input']) =>
    invoke<ServiceOperationMap['inspectSeriesHistory']['output']>(IPC_CHANNELS.inspectSeriesHistory, input),
  inspectDataVersion: () => invoke<ServiceOperationMap['inspectDataVersion']['output']>(IPC_CHANNELS.inspectDataVersion, {}),
  chooseDatabaseExportDestination: () =>
    invoke<Awaited<ReturnType<RendererApi['chooseDatabaseExportDestination']>>>(IPC_CHANNELS.chooseDatabaseExportDestination, {}),
  approveDatabaseExport: (input: Parameters<RendererApi['approveDatabaseExport']>[0]) =>
    invoke<ServiceOperationMap['approveDatabaseExport']['output']>(IPC_CHANNELS.approveDatabaseExport, input),
  inspectDatabaseExports: () => invoke<ServiceOperationMap['inspectDatabaseExports']['output']>(IPC_CHANNELS.inspectDatabaseExports, {}),
  inspectScheduledBackups: () => invoke<ServiceOperationMap['inspectScheduledBackups']['output']>(IPC_CHANNELS.inspectScheduledBackups, {}),
  inspectUsage: (input: Parameters<RendererApi['inspectUsage']>[0]) =>
    invoke<ServiceOperationMap['inspectUsage']['output']>(IPC_CHANNELS.inspectUsage, input),
  exportUsageCsv: (input: Parameters<RendererApi['exportUsageCsv']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['exportUsageCsv']>>>(IPC_CHANNELS.exportUsageCsv, input),
  setScheduledBackup: (input: Parameters<RendererApi['setScheduledBackup']>[0]) =>
    invoke<ServiceOperationMap['setScheduledBackup']['output']>(IPC_CHANNELS.setScheduledBackup, input),
  chooseDatabaseImportFile: () =>
    invoke<Awaited<ReturnType<RendererApi['chooseDatabaseImportFile']>>>(IPC_CHANNELS.chooseDatabaseImportFile, {}),
  prepareDatabaseReplacement: (input: Parameters<RendererApi['prepareDatabaseReplacement']>[0]) =>
    invoke<ServiceOperationMap['prepareDatabaseReplacement']['output']>(IPC_CHANNELS.prepareDatabaseReplacement, input),
  cancelDatabaseReplacement: (input: Parameters<RendererApi['cancelDatabaseReplacement']>[0]) =>
    invoke<ServiceOperationMap['cancelDatabaseReplacement']['output']>(IPC_CHANNELS.cancelDatabaseReplacement, input),
  inspectDatabaseReplacements: () =>
    invoke<ServiceOperationMap['inspectDatabaseReplacements']['output']>(IPC_CHANNELS.inspectDatabaseReplacements, {}),
  rollBackDatabaseReplacement: (input: Parameters<RendererApi['rollBackDatabaseReplacement']>[0]) =>
    invoke<ServiceOperationMap['rollBackDatabaseReplacement']['output']>(IPC_CHANNELS.rollBackDatabaseReplacement, input),
  prepareDatabaseMerge: (input: Parameters<RendererApi['prepareDatabaseMerge']>[0]) =>
    invoke<ServiceOperationMap['prepareDatabaseMerge']['output']>(IPC_CHANNELS.prepareDatabaseMerge, input),
  quitApplication: (action?: 'rollback-upgrade') => invoke<Awaited<ReturnType<RendererApi['quitApplication']>>>(IPC_CHANNELS.quitApplication, action === 'rollback-upgrade' ? { rollbackUpgrade:true } : {}),
  cancelDatabaseExport: (input: Parameters<RendererApi['cancelDatabaseExport']>[0]) =>
    invoke<ServiceOperationMap['cancelDatabaseExport']['output']>(IPC_CHANNELS.cancelDatabaseExport, input),
  proposeSeriesKnowledge: (input: ServiceOperationMap['proposeSeriesKnowledge']['input']) =>
    invoke<ServiceOperationMap['proposeSeriesKnowledge']['output']>(IPC_CHANNELS.proposeSeriesKnowledge, input),
  inspectSeriesKnowledgeReview: (input: ServiceOperationMap['inspectSeriesKnowledgeReview']['input']) =>
    invoke<ServiceOperationMap['inspectSeriesKnowledgeReview']['output']>(IPC_CHANNELS.inspectSeriesKnowledgeReview, input),
  editSeriesKnowledgeCandidate: (input: ServiceOperationMap['editSeriesKnowledgeCandidate']['input']) =>
    invoke<ServiceOperationMap['editSeriesKnowledgeCandidate']['output']>(IPC_CHANNELS.editSeriesKnowledgeCandidate, input),
  promoteSeriesKnowledge: (input: ServiceOperationMap['promoteSeriesKnowledge']['input']) =>
    invoke<ServiceOperationMap['promoteSeriesKnowledge']['output']>(IPC_CHANNELS.promoteSeriesKnowledge, input),
  inspectSeriesKnowledgeItems: (input: ServiceOperationMap['inspectSeriesKnowledgeItems']['input']) =>
    invoke<ServiceOperationMap['inspectSeriesKnowledgeItems']['output']>(IPC_CHANNELS.inspectSeriesKnowledgeItems, input),
  inspectSeriesKnowledgeCandidates: (input: ServiceOperationMap['inspectSeriesKnowledgeCandidates']['input']) =>
    invoke<ServiceOperationMap['inspectSeriesKnowledgeCandidates']['output']>(IPC_CHANNELS.inspectSeriesKnowledgeCandidates, input),
  inspectSeriesKnowledgeConflicts: (input: ServiceOperationMap['inspectSeriesKnowledgeConflicts']['input']) =>
    invoke<ServiceOperationMap['inspectSeriesKnowledgeConflicts']['output']>(IPC_CHANNELS.inspectSeriesKnowledgeConflicts, input),
  inspectSeriesKnowledgeRevisions: (input: ServiceOperationMap['inspectSeriesKnowledgeRevisions']['input']) =>
    invoke<ServiceOperationMap['inspectSeriesKnowledgeRevisions']['output']>(IPC_CHANNELS.inspectSeriesKnowledgeRevisions, input),
  inspectSeriesExclusionTargets: (input: ServiceOperationMap['inspectSeriesExclusionTargets']['input']) =>
    invoke<ServiceOperationMap['inspectSeriesExclusionTargets']['output']>(IPC_CHANNELS.inspectSeriesExclusionTargets, input),
  inspectSeriesExclusionHistory: (input: ServiceOperationMap['inspectSeriesExclusionHistory']['input']) =>
    invoke<ServiceOperationMap['inspectSeriesExclusionHistory']['output']>(IPC_CHANNELS.inspectSeriesExclusionHistory, input),
  previewSeriesExclusion: (input: ServiceOperationMap['previewSeriesExclusion']['input']) =>
    invoke<ServiceOperationMap['previewSeriesExclusion']['output']>(IPC_CHANNELS.previewSeriesExclusion, input),
  recordSeriesExclusion: (input: ServiceOperationMap['recordSeriesExclusion']['input']) =>
    invoke<ServiceOperationMap['recordSeriesExclusion']['output']>(IPC_CHANNELS.recordSeriesExclusion, input),
  cancelReviewRun: (input: Omit<ServiceOperationMap['cancelReviewRun']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['cancelReviewRun']['output']>(IPC_CHANNELS.cancelReviewRun, input),
  applyChangeSuggestion: (input: ServiceOperationMap['applyChangeSuggestion']['input']) =>
    invoke<ServiceOperationMap['applyChangeSuggestion']['output']>(IPC_CHANNELS.applyChangeSuggestion, input),
  applyChangeSuggestionBatch: (input: ServiceOperationMap['applyChangeSuggestionBatch']['input']) =>
    invoke<ServiceOperationMap['applyChangeSuggestionBatch']['output']>(IPC_CHANNELS.applyChangeSuggestionBatch, input),
  reverseAppliedChangeSuggestion: (input: ServiceOperationMap['reverseAppliedChangeSuggestion']['input']) =>
    invoke<ServiceOperationMap['reverseAppliedChangeSuggestion']['output']>(IPC_CHANNELS.reverseAppliedChangeSuggestion, input),
  inspectProposalWorkspace: (input: ServiceOperationMap['inspectProposalWorkspace']['input']) => invoke<ServiceOperationMap['inspectProposalWorkspace']['output']>(IPC_CHANNELS.inspectProposalWorkspace, input),
  saveProposalDecisionDraft: (input: ServiceOperationMap['saveProposalDecisionDraft']['input']) => invoke<ServiceOperationMap['saveProposalDecisionDraft']['output']>(IPC_CHANNELS.saveProposalDecisionDraft, input),
  batchProposalDecisionDraft: (input: ServiceOperationMap['batchProposalDecisionDraft']['input']) => invoke<ServiceOperationMap['batchProposalDecisionDraft']['output']>(IPC_CHANNELS.batchProposalDecisionDraft, input),
  recordProposalDecision: (input: ServiceOperationMap['recordProposalDecision']['input']) => invoke<ServiceOperationMap['recordProposalDecision']['output']>(IPC_CHANNELS.recordProposalDecision, input),
  inspectApplyReceipt: (input: ServiceOperationMap['inspectApplyReceipt']['input']) => invoke<ServiceOperationMap['inspectApplyReceipt']['output']>(IPC_CHANNELS.inspectApplyReceipt, input),
  prepareReverseApply: (input: ServiceOperationMap['prepareReverseApply']['input']) => invoke<ServiceOperationMap['prepareReverseApply']['output']>(IPC_CHANNELS.prepareReverseApply, input),
  getManuscriptApplyOutcome: (input: ServiceOperationMap['getManuscriptApplyOutcome']['input']) =>
    invoke<ServiceOperationMap['getManuscriptApplyOutcome']['output']>(IPC_CHANNELS.getManuscriptApplyOutcome, input),
  inspectProposalConflict: (input: ServiceOperationMap['inspectProposalConflict']['input']) =>
    invoke<ServiceOperationMap['inspectProposalConflict']['output']>(IPC_CHANNELS.inspectProposalConflict, input),
  saveProposalConflictDraft: (input: ServiceOperationMap['saveProposalConflictDraft']['input']) =>
    invoke<ServiceOperationMap['saveProposalConflictDraft']['output']>(IPC_CHANNELS.saveProposalConflictDraft, input),
  resolveProposalConflict: (input: ServiceOperationMap['resolveProposalConflict']['input']) =>
    invoke<ServiceOperationMap['resolveProposalConflict']['output']>(IPC_CHANNELS.resolveProposalConflict, input),
  regenerateProposalConflictUnit: (input: ServiceOperationMap['regenerateProposalConflictUnit']['input']) =>
    invoke<ServiceOperationMap['regenerateProposalConflictUnit']['output']>(IPC_CHANNELS.regenerateProposalConflictUnit, input),
  getManuscriptRail: (input: ServiceOperationMap['getManuscriptRail']['input']) =>
    invoke<ServiceOperationMap['getManuscriptRail']['output']>(IPC_CHANNELS.getManuscriptRail, input),
  findPendingMark: (input: ServiceOperationMap['findPendingMark']['input']) =>
    invoke<ServiceOperationMap['findPendingMark']['output']>(IPC_CHANNELS.findPendingMark, input),
  runEditorClipboardCommand: (input: { command: EditorClipboardCommand }) =>
    invoke<{ state: 'done' }>(IPC_CHANNELS.runEditorClipboardCommand, input),
  recordManuscriptEntryPosition: (input: ServiceOperationMap['recordManuscriptEntryPosition']['input']) =>
    invoke<ServiceOperationMap['recordManuscriptEntryPosition']['output']>(
      IPC_CHANNELS.recordManuscriptEntryPosition,
      input,
    ),
  getOutline: (input: ServiceOperationMap['getOutline']['input']) =>
    invoke<ServiceOperationMap['getOutline']['output']>(IPC_CHANNELS.getOutline, input),
  startSearch: (input: ServiceOperationMap['startSearch']['input']) =>
    invoke<ServiceOperationMap['startSearch']['output']>(IPC_CHANNELS.startSearch, input),
  pollServiceJob: (input: ServiceOperationMap['pollServiceJob']['input']) =>
    invoke<ServiceOperationMap['pollServiceJob']['output']>(IPC_CHANNELS.pollServiceJob, input),
  cancelServiceJob: (input: ServiceOperationMap['cancelServiceJob']['input']) =>
    invoke<ServiceOperationMap['cancelServiceJob']['output']>(IPC_CHANNELS.cancelServiceJob, input),
  getSearchResults: (input: ServiceOperationMap['getSearchResults']['input']) =>
    invoke<ServiceOperationMap['getSearchResults']['output']>(IPC_CHANNELS.getSearchResults, input),
  prepareReplacement: (input: ServiceOperationMap['prepareReplacement']['input']) =>
    invoke<ServiceOperationMap['prepareReplacement']['output']>(IPC_CHANNELS.prepareReplacement, input),
  freezeReplacement: (input: ServiceOperationMap['freezeReplacement']['input']) =>
    invoke<ServiceOperationMap['freezeReplacement']['output']>(IPC_CHANNELS.freezeReplacement, input),
  dismissReplacementPreview: (input: ServiceOperationMap['dismissReplacementPreview']['input']) =>
    invoke<ServiceOperationMap['dismissReplacementPreview']['output']>(IPC_CHANNELS.dismissReplacementPreview, input),
  startReplacementCommit: (input: ServiceOperationMap['startReplacementCommit']['input']) =>
    invoke<ServiceOperationMap['startReplacementCommit']['output']>(IPC_CHANNELS.startReplacementCommit, input),
  commitReplacement: (input: ServiceOperationMap['commitReplacement']['input']) =>
    invoke<ServiceOperationMap['commitReplacement']['output']>(IPC_CHANNELS.commitReplacement, input),
  commitReplacementRevisions: (input: ServiceOperationMap['commitReplacementRevisions']['input']) =>
    invoke<ServiceOperationMap['commitReplacementRevisions']['output']>(IPC_CHANNELS.commitReplacementRevisions, input),
  saveMilestone: (input: ServiceOperationMap['saveMilestone']['input']) =>
    invoke<ServiceOperationMap['saveMilestone']['output']>(IPC_CHANNELS.saveMilestone, input),
  inspectDeliverables: () =>
    invoke<ServiceOperationMap['inspectDeliverables']['output']>(IPC_CHANNELS.inspectDeliverables),
  listBookVersions: (input: ServiceOperationMap['listBookVersions']['input']) => invoke<ServiceOperationMap['listBookVersions']['output']>(IPC_CHANNELS.listBookVersions, input),
  viewBookVersion: (input: ServiceOperationMap['viewBookVersion']['input']) => invoke<ServiceOperationMap['viewBookVersion']['output']>(IPC_CHANNELS.viewBookVersion, input),
  restoreBookVersion: (input: ServiceOperationMap['restoreBookVersion']['input']) => invoke<ServiceOperationMap['restoreBookVersion']['output']>(IPC_CHANNELS.restoreBookVersion, input),
  designatePublicationVersion: (input: Omit<ServiceOperationMap['designatePublicationVersion']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['designatePublicationVersion']['output']>(IPC_CHANNELS.designatePublicationVersion, input),
  inspectProductionDocuments: () =>
    invoke<ServiceOperationMap['inspectProductionDocuments']['output']>(IPC_CHANNELS.inspectProductionDocuments),
  inspectBookTasks: () =>
    invoke<ServiceOperationMap['inspectBookTasks']['output']>(IPC_CHANNELS.inspectBookTasks),
  askAboutSelection: (input: Parameters<RendererApi['askAboutSelection']>[0]) =>
    invoke<ServiceOperationMap['askAboutSelection']['output']>(IPC_CHANNELS.askAboutSelection, input),
  inspectDialogue: (input: Parameters<RendererApi['inspectDialogue']>[0]) =>
    invoke<ServiceOperationMap['inspectDialogue']['output']>(IPC_CHANNELS.inspectDialogue, input),
  stopDialogueAnswer: (input: Parameters<RendererApi['stopDialogueAnswer']>[0]) =>
    invoke<ServiceOperationMap['stopDialogueAnswer']['output']>(IPC_CHANNELS.stopDialogueAnswer, input),
  continueDialogueAnswer: (input: Parameters<RendererApi['continueDialogueAnswer']>[0]) =>
    invoke<ServiceOperationMap['continueDialogueAnswer']['output']>(IPC_CHANNELS.continueDialogueAnswer, input),
  regenerateDialogueAnswer: (input: Parameters<RendererApi['regenerateDialogueAnswer']>[0]) =>
    invoke<ServiceOperationMap['regenerateDialogueAnswer']['output']>(IPC_CHANNELS.regenerateDialogueAnswer, input),
  convertDialogueToChangeSuggestion: (input: Parameters<RendererApi['convertDialogueToChangeSuggestion']>[0]) =>
    invoke<ServiceOperationMap['convertDialogueToChangeSuggestion']['output']>(IPC_CHANNELS.convertDialogueToChangeSuggestion, input),
  inspectTaskIntentDrafts: (input: Parameters<RendererApi['inspectTaskIntentDrafts']>[0]) =>
    invoke<ServiceOperationMap['inspectTaskIntentDrafts']['output']>(IPC_CHANNELS.inspectTaskIntentDrafts, input),
  saveTaskIntentDraft: (input: Parameters<RendererApi['saveTaskIntentDraft']>[0]) =>
    invoke<ServiceOperationMap['saveTaskIntentDraft']['output']>(IPC_CHANNELS.saveTaskIntentDraft, input),
  promoteTaskIntentDraft: (input: Parameters<RendererApi['promoteTaskIntentDraft']>[0]) =>
    invoke<ServiceOperationMap['promoteTaskIntentDraft']['output']>(IPC_CHANNELS.promoteTaskIntentDraft, input),
  promoteAnswerToTaskIntentDraft: (input: Parameters<RendererApi['promoteAnswerToTaskIntentDraft']>[0]) =>
    invoke<ServiceOperationMap['promoteAnswerToTaskIntentDraft']['output']>(IPC_CHANNELS.promoteAnswerToTaskIntentDraft, input),
  inspectAgentWorkspace: () =>
    invoke<ServiceOperationMap['inspectAgentWorkspace']['output']>(IPC_CHANNELS.inspectAgentWorkspace),
  proposeAgentWorkspaceChangeSet: (input: Parameters<RendererApi['proposeAgentWorkspaceChangeSet']>[0]) =>
    invoke<ServiceOperationMap['proposeAgentWorkspaceChangeSet']['output']>(IPC_CHANNELS.proposeAgentWorkspaceChangeSet, input),
  promoteAgentWorkspaceProposals: (input: Parameters<RendererApi['promoteAgentWorkspaceProposals']>[0]) =>
    invoke<ServiceOperationMap['promoteAgentWorkspaceProposals']['output']>(IPC_CHANNELS.promoteAgentWorkspaceProposals, input),
  discardAgentWorkspaceProposals: (input: Parameters<RendererApi['discardAgentWorkspaceProposals']>[0]) =>
    invoke<ServiceOperationMap['discardAgentWorkspaceProposals']['output']>(IPC_CHANNELS.discardAgentWorkspaceProposals, input),
  inspectFastInteractionRoutes: () =>
    invoke<ServiceOperationMap['inspectFastInteractionRoutes']['output']>(IPC_CHANNELS.inspectFastInteractionRoutes),
  polishSelection: (input: Parameters<RendererApi['polishSelection']>[0]) =>
    invoke<ServiceOperationMap['polishSelection']['output']>(IPC_CHANNELS.polishSelection, input),
  inspectFastInteractionRequest: (input: Parameters<RendererApi['inspectFastInteractionRequest']>[0]) =>
    invoke<ServiceOperationMap['inspectFastInteractionRequest']['output']>(IPC_CHANNELS.inspectFastInteractionRequest, input),
  inspectAiEditLocks: (input: Parameters<RendererApi['inspectAiEditLocks']>[0]) =>
    invoke<ServiceOperationMap['inspectAiEditLocks']['output']>(IPC_CHANNELS.inspectAiEditLocks, input),
  setAiEditLocks: (input: Parameters<RendererApi['setAiEditLocks']>[0]) =>
    invoke<ServiceOperationMap['setAiEditLocks']['output']>(IPC_CHANNELS.setAiEditLocks, input),
  startScopedAiEdit: (input: Parameters<RendererApi['startScopedAiEdit']>[0]) =>
    invoke<ServiceOperationMap['startScopedAiEdit']['output']>(IPC_CHANNELS.startScopedAiEdit, input),
  inspectScopedAiEdit: (input: Parameters<RendererApi['inspectScopedAiEdit']>[0]) =>
    invoke<ServiceOperationMap['inspectScopedAiEdit']['output']>(IPC_CHANNELS.inspectScopedAiEdit, input),
  inspectBookDeliveryPackage: (input?: Parameters<RendererApi['inspectBookDeliveryPackage']>[0]) =>
    invoke<ServiceOperationMap['inspectBookDeliveryPackage']['output']>(IPC_CHANNELS.inspectBookDeliveryPackage, input ?? {}),
  prepareBookDeliveryPackage: (input: Omit<ServiceOperationMap['prepareBookDeliveryPackage']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['prepareBookDeliveryPackage']['output']>(IPC_CHANNELS.prepareBookDeliveryPackage, input),
  reviewBookDeliveryPackageExport: (input: Parameters<RendererApi['reviewBookDeliveryPackageExport']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['reviewBookDeliveryPackageExport']>>>(IPC_CHANNELS.reviewBookDeliveryPackageExport, input),
  chooseBookDeliveryPackageExportFolder: (input: Parameters<RendererApi['chooseBookDeliveryPackageExportFolder']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['chooseBookDeliveryPackageExportFolder']>>>(IPC_CHANNELS.chooseBookDeliveryPackageExportFolder, input),
  chooseBookDeliveryPackageArchiveDestination: (input: Parameters<RendererApi['chooseBookDeliveryPackageArchiveDestination']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['chooseBookDeliveryPackageArchiveDestination']>>>(IPC_CHANNELS.chooseBookDeliveryPackageArchiveDestination, input),
  approveBookDeliveryPackageArchiveExport: (input: Parameters<RendererApi['approveBookDeliveryPackageArchiveExport']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['approveBookDeliveryPackageArchiveExport']>>>(IPC_CHANNELS.approveBookDeliveryPackageArchiveExport, input),
  cancelBookDeliveryPackageArchiveExport: (input: Parameters<RendererApi['cancelBookDeliveryPackageArchiveExport']>[0]) =>
    invoke<boolean>(IPC_CHANNELS.cancelBookDeliveryPackageArchiveExport, input),
  cancelBookDeliveryPackageExport: (input: Parameters<RendererApi['cancelBookDeliveryPackageExport']>[0]) =>
    invoke<boolean>(IPC_CHANNELS.cancelBookDeliveryPackageExport, input),
  approveBookDeliveryPackageExport: (input: Parameters<RendererApi['approveBookDeliveryPackageExport']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['approveBookDeliveryPackageExport']>>>(IPC_CHANNELS.approveBookDeliveryPackageExport, input),
  inspectMaintenanceCase: (input: Parameters<RendererApi['inspectMaintenanceCase']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['inspectMaintenanceCase']>>>(IPC_CHANNELS.inspectMaintenanceCase, input),
  listMaintenanceCases: (input: Parameters<RendererApi['listMaintenanceCases']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['listMaintenanceCases']>>>(IPC_CHANNELS.listMaintenanceCases, input),
  recordMaintenanceCase: (input: Parameters<RendererApi['recordMaintenanceCase']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['recordMaintenanceCase']>>>(IPC_CHANNELS.recordMaintenanceCase, input),
  appendMaintenanceCaseRevision: (input: Parameters<RendererApi['appendMaintenanceCaseRevision']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['appendMaintenanceCaseRevision']>>>(IPC_CHANNELS.appendMaintenanceCaseRevision, input),
  saveMaintenanceErrata: (input: Parameters<RendererApi['saveMaintenanceErrata']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['saveMaintenanceErrata']>>>(IPC_CHANNELS.saveMaintenanceErrata, input),
  saveProductionDocumentType: (input: Parameters<RendererApi['saveProductionDocumentType']>[0]) =>
    invoke<ServiceOperationMap['saveProductionDocumentType']['output']>(IPC_CHANNELS.saveProductionDocumentType, input),
  deleteProductionDocumentType: (input: Parameters<RendererApi['deleteProductionDocumentType']>[0]) =>
    invoke<ServiceOperationMap['deleteProductionDocumentType']['output']>(IPC_CHANNELS.deleteProductionDocumentType, input),
  reorderProductionDocumentTypes: (input: Parameters<RendererApi['reorderProductionDocumentTypes']>[0]) =>
    invoke<ServiceOperationMap['reorderProductionDocumentTypes']['output']>(IPC_CHANNELS.reorderProductionDocumentTypes, input),
  updateProductionDocumentMeta: (input: Parameters<RendererApi['updateProductionDocumentMeta']>[0]) =>
    invoke<ServiceOperationMap['updateProductionDocumentMeta']['output']>(IPC_CHANNELS.updateProductionDocumentMeta, input),
  renameProductionDocument: (input: Omit<ServiceOperationMap['renameProductionDocument']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['renameProductionDocument']['output']>(IPC_CHANNELS.renameProductionDocument, input),
  createProductionDocument: (input: Omit<ServiceOperationMap['createProductionDocument']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['createProductionDocument']['output']>(IPC_CHANNELS.createProductionDocument, input),
  transitionProductionDocumentPhase: (input: Omit<ServiceOperationMap['transitionProductionDocumentPhase']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['transitionProductionDocumentPhase']['output']>(IPC_CHANNELS.transitionProductionDocumentPhase, input),
  decideProductionDocumentType: (input: Omit<ServiceOperationMap['decideProductionDocumentType']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['decideProductionDocumentType']['output']>(IPC_CHANNELS.decideProductionDocumentType, input),
  saveProductionDocumentVersion: (input: Omit<ServiceOperationMap['saveProductionDocumentVersion']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['saveProductionDocumentVersion']['output']>(IPC_CHANNELS.saveProductionDocumentVersion, input),
  recordProductionDocumentDelivery: (input: Omit<ServiceOperationMap['recordProductionDocumentDelivery']['input'], 'bookId'>) =>
    invoke<ServiceOperationMap['recordProductionDocumentDelivery']['output']>(IPC_CHANNELS.recordProductionDocumentDelivery, input),
  inspectGlobalAgentDialogue: (input: ServiceOperationMap['inspectGlobalAgentDialogue']['input']) => invoke<ServiceOperationMap['inspectGlobalAgentDialogue']['output']>(IPC_CHANNELS.inspectGlobalAgentDialogue, input),
  stopGlobalAgentAnswer: (input: ServiceOperationMap['stopGlobalAgentAnswer']['input']) => invoke<ServiceOperationMap['stopGlobalAgentAnswer']['output']>(IPC_CHANNELS.stopGlobalAgentAnswer, input),
  continueGlobalAgentAnswer: (input: ServiceOperationMap['continueGlobalAgentAnswer']['input']) => invoke<ServiceOperationMap['continueGlobalAgentAnswer']['output']>(IPC_CHANNELS.continueGlobalAgentAnswer, input),
  regenerateGlobalAgentAnswer: (input: ServiceOperationMap['regenerateGlobalAgentAnswer']['input']) => invoke<ServiceOperationMap['regenerateGlobalAgentAnswer']['output']>(IPC_CHANNELS.regenerateGlobalAgentAnswer, input),
  inspectGlobalAgent: () => invoke<ServiceOperationMap['inspectGlobalAgent']['output']>(IPC_CHANNELS.inspectGlobalAgent, {}),
  recordLearningSupervision: (input: ServiceOperationMap['recordLearningSupervision']['input']) => invoke<ServiceOperationMap['recordLearningSupervision']['output']>(IPC_CHANNELS.recordLearningSupervision, input),
  askGlobalAgent: (input: ServiceOperationMap['askGlobalAgent']['input']) => invoke<ServiceOperationMap['askGlobalAgent']['output']>(IPC_CHANNELS.askGlobalAgent, input),
  prepareGlobalAgentTurn: (input: ServiceOperationMap['prepareGlobalAgentTurn']['input']) => invoke<ServiceOperationMap['prepareGlobalAgentTurn']['output']>(IPC_CHANNELS.prepareGlobalAgentTurn, input),
  inspectGlobalAttention: () =>
    invoke<ServiceOperationMap['inspectGlobalAttention']['output']>(IPC_CHANNELS.inspectGlobalAttention, {}),
  taskOverviewCall: <C extends TaskOverviewCall>(input: C) => invoke<ServiceWireOutput<TaskOverviewCallResult<C>>>(IPC_CHANNELS.taskOverviewCall, input),
  controlAllTasks: (input: { action: 'pause' | 'resume' }) => invoke<ServiceOperationMap['controlAllTasks']['output']>(IPC_CHANNELS.controlAllTasks, input),
  inspectTaskOverview: () =>
    invoke<ServiceOperationMap['inspectTaskOverview']['output']>(IPC_CHANNELS.inspectTaskOverview, {}),
  reorderQueuedRun: (input: ServiceOperationMap['reorderQueuedRun']['input']) =>
    invoke<ServiceOperationMap['reorderQueuedRun']['output']>(IPC_CHANNELS.reorderQueuedRun, input),
  startQuickTasks: (input: ServiceOperationMap['startQuickTasks']['input']) =>
    invoke<import('../shared/protocol.js').StartQuickTasksResult>(IPC_CHANNELS.startQuickTasks, input),
  reviewManuscriptExport: (input: Parameters<RendererApi['reviewManuscriptExport']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['reviewManuscriptExport']>>>(IPC_CHANNELS.reviewManuscriptExport, input),
  chooseManuscriptExportDestination: (input: Parameters<RendererApi['chooseManuscriptExportDestination']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['chooseManuscriptExportDestination']>>>(IPC_CHANNELS.chooseManuscriptExportDestination, input),
  approveManuscriptExport: (input: Parameters<RendererApi['approveManuscriptExport']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['approveManuscriptExport']>>>(IPC_CHANNELS.approveManuscriptExport, input),
  revealManuscriptExport: (input: Parameters<RendererApi['revealManuscriptExport']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['revealManuscriptExport']>>>(IPC_CHANNELS.revealManuscriptExport, input),
  undoManuscript: (input: ServiceOperationMap['undoManuscript']['input']) =>
    invoke<ServiceOperationMap['undoManuscript']['output']>(IPC_CHANNELS.undoManuscript, input),
  redoManuscript: (input: ServiceOperationMap['redoManuscript']['input']) =>
    invoke<ServiceOperationMap['redoManuscript']['output']>(IPC_CHANNELS.redoManuscript, input),
  inspectEditorHistory: (input: ServiceOperationMap['inspectEditorHistory']['input']) =>
    invoke<ServiceOperationMap['inspectEditorHistory']['output']>(IPC_CHANNELS.inspectEditorHistory, input),
  openBookWorkbench: (input: Parameters<RendererApi['openBookWorkbench']>[0]) => {
    isNonActivatingBookOpen(input);
    return invoke<Awaited<ReturnType<RendererApi['openBookWorkbench']>>>(IPC_CHANNELS.openBookWorkbench, input);
  },
  getBookWorkbenchRoute: () =>
    invoke<Awaited<ReturnType<RendererApi['getBookWorkbenchRoute']>>>(IPC_CHANNELS.getBookWorkbenchRoute),
  leaveBookWorkbench: () =>
    invoke<Awaited<ReturnType<RendererApi['leaveBookWorkbench']>>>(IPC_CHANNELS.leaveBookWorkbench),
  getHistoricalRevision: (input: ServiceOperationMap['getHistoricalRevision']['input']) =>
    invoke<ServiceOperationMap['getHistoricalRevision']['output']>(IPC_CHANNELS.getHistoricalRevision, input),
  getProductDataLocation: () =>
    invoke<Awaited<ReturnType<RendererApi['getProductDataLocation']>>>(IPC_CHANNELS.getProductDataLocation),
  getPreferences: () => invoke<PreferencesProjection>(PREFERENCE_IPC_CHANNELS.getPreferences),
  notify: (input: { bookId: string | null; eventId: string }) => invoke<void>('ai7:notify', input),
  onNotificationNavigate: (listener: (target: NotificationNavigation) => void) => {
    const receive = (_event: unknown, target: NotificationNavigation): void => listener(target);
    ipcRenderer.on('ai7:notification-navigate', receive);
    return () => { ipcRenderer.removeListener('ai7:notification-navigate', receive); };
  },
  savePreference: (input: SavePreferenceInput) => invoke<PreferencesProjection>(PREFERENCE_IPC_CHANNELS.savePreference, input),
  // Issue #935: the initial main-process appearance state, then every change; a push that arrives first wins over the read.
  onAppearanceChanged: (listener: (state: AppearanceState) => void) => {
    let active = true;
    let generation = 0;
    const changed = (_event: unknown, state: AppearanceState): void => { generation += 1; if (active) listener(state); };
    ipcRenderer.on(APPEARANCE_IPC_CHANNEL, changed);
    const initialGeneration = generation;
    void invoke<AppearanceState>(APPEARANCE_IPC_CHANNEL).then((state) => {
      if (active && generation === initialGeneration) listener(state);
    }).catch(() => {
      if (active && generation === initialGeneration) listener({ preference: 'system', palette: 'default', systemDark: window.matchMedia('(prefers-color-scheme: dark)').matches });
    });
    return () => { active = false; ipcRenderer.removeListener(APPEARANCE_IPC_CHANNEL, changed); };
  },
  revealProductDataLocation: () =>
    invoke<Awaited<ReturnType<RendererApi['revealProductDataLocation']>>>(IPC_CHANNELS.revealProductDataLocation),
  selectSearchBackend: (input: Parameters<RendererApi['selectSearchBackend']>[0]) => invoke<Awaited<ReturnType<RendererApi['selectSearchBackend']>>>(IPC_CHANNELS.selectSearchBackend, input),
  probeSearchBackend: (input: Parameters<RendererApi['probeSearchBackend']>[0]) => invoke<Awaited<ReturnType<RendererApi['probeSearchBackend']>>>(IPC_CHANNELS.probeSearchBackend, input),
  saveSearchBackendCredential: (input: Parameters<RendererApi['saveSearchBackendCredential']>[0]) => invoke<Awaited<ReturnType<RendererApi['saveSearchBackendCredential']>>>(IPC_CHANNELS.saveSearchBackendCredential, input),
  removeSearchBackendCredential: (input: Parameters<RendererApi['removeSearchBackendCredential']>[0]) => invoke<Awaited<ReturnType<RendererApi['removeSearchBackendCredential']>>>(IPC_CHANNELS.removeSearchBackendCredential, input),
  selectMainRoleModel: (input: Parameters<RendererApi['selectMainRoleModel']>[0]) => invoke<Awaited<ReturnType<RendererApi['selectMainRoleModel']>>>(IPC_CHANNELS.selectMainRoleModel, input),
  selectBothRoleModels: (input: Parameters<RendererApi['selectBothRoleModels']>[0]) => invoke<Awaited<ReturnType<RendererApi['selectBothRoleModels']>>>(IPC_CHANNELS.selectBothRoleModels, input),
  refreshModelServiceModels: (input: Parameters<RendererApi['refreshModelServiceModels']>[0]) => invoke<Awaited<ReturnType<RendererApi['refreshModelServiceModels']>>>(IPC_CHANNELS.refreshModelServiceModels, input),
  selectFastRoleModel: (input: Parameters<RendererApi['selectFastRoleModel']>[0]) => invoke<Awaited<ReturnType<RendererApi['selectFastRoleModel']>>>(IPC_CHANNELS.selectFastRoleModel, input),
  selectUnderlyingModel: (input: Parameters<RendererApi['selectUnderlyingModel']>[0]) => invoke<Awaited<ReturnType<RendererApi['selectUnderlyingModel']>>>(IPC_CHANNELS.selectUnderlyingModel, input),
  selectProModel: (input: Parameters<RendererApi['selectProModel']>[0]) => invoke<Awaited<ReturnType<RendererApi['selectProModel']>>>(IPC_CHANNELS.selectProModel, input),
  selectFlashModel: (input: Parameters<RendererApi['selectFlashModel']>[0]) => invoke<Awaited<ReturnType<RendererApi['selectFlashModel']>>>(IPC_CHANNELS.selectFlashModel, input),
  clearFlashModel: () => invoke<Awaited<ReturnType<RendererApi['clearFlashModel']>>>(IPC_CHANNELS.clearFlashModel, {}),
  testModelServiceConnection: (input: Parameters<RendererApi['testModelServiceConnection']>[0]) => invoke<Awaited<ReturnType<RendererApi['testModelServiceConnection']>>>(IPC_CHANNELS.testModelServiceConnection, input),
  getModelServiceSettings: () =>
    invoke<Awaited<ReturnType<RendererApi['getModelServiceSettings']>>>(IPC_CHANNELS.getModelServiceSettings),
  saveModelServiceProxy: (input: Parameters<RendererApi['saveModelServiceProxy']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['saveModelServiceProxy']>>>(IPC_CHANNELS.saveModelServiceProxy, input),
  saveModelServiceCredential: (input: Parameters<RendererApi['saveModelServiceCredential']>[0]) =>
    invoke<Awaited<ReturnType<RendererApi['saveModelServiceCredential']>>>(IPC_CHANNELS.saveModelServiceCredential, input),
  removeModelServiceCredential: (input?: Parameters<RendererApi['removeModelServiceCredential']>[0]) =>
    input === undefined
      ? invoke<Awaited<ReturnType<RendererApi['removeModelServiceCredential']>>>(IPC_CHANNELS.removeModelServiceCredential)
      : invoke<Awaited<ReturnType<RendererApi['removeModelServiceCredential']>>>(IPC_CHANNELS.removeModelServiceCredential, input),
});

contextBridge.exposeInMainWorld('ai7', api);
