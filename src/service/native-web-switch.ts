import type { DatabaseSync } from 'node:sqlite';
import { EVALUATION_REWRITE_KIND, FACTUAL_REVIEW_KIND, INITIAL_EVALUATION_KIND, MAX_FRAME_BYTES, READERS_REPORT_KIND, WRITING_KIND, isReviewCategoryKindId,
  type InspectTaskPlanInput, type TaskLaunchPreviewInput, type TaskPlanProjection } from '../shared/protocol.js';
import type { PlanEditsProjection } from '../shared/protocol/analysis-plan.js';
import type { NativeWebAbility, NativeWebReviewReport, NativeWebReviewStep, NativeWebSourceRecord, NativeWebSwitchOffer, NativeWebSwitchOperations, NativeWebSwitchProjection, NativeWebSwitchResult, NativeWebSwitchScope, RunReportNativeWebProjection } from '../shared/protocol/native-web.js';
import type { RuntimeExecutionConfig, TaskLaunchPreviewProjection } from '../shared/runtime-execution-config.js';
import { runReportDigest, type RunReportRecord } from './analysis/run-report.js';
import { canonicalPublicUrl } from './provider/platform-tools.js';
import { readSearchBackendConnections, readSearchOverride } from './provider/search-backend-settings.js';
import { afterNativeFailure, type NativeWebSwitchChoice, type WebAccessChoice } from './provider/web-access.js';
import { StoreError, asString, canonicalJson, requireStore, sha256 } from './store-records.js';

/** What the switch reads and starts through: the ordinary plan, preview and launch owners. It has no path of its own to a model. */
export interface NativeWebSwitchHost {
  readonly authority: DatabaseSync;
  readonly plan: (input: InspectTaskPlanInput) => TaskPlanProjection;
  readonly preview: (input: TaskLaunchPreviewInput) => TaskLaunchPreviewProjection;
}

type Launch = TaskLaunchPreviewInput['launch'];
/** A press that may start: the ordinary launch to make, with the switch its plan freezes. */
export interface NativeWebSwitchLaunch { readonly outcome: 'launch'; readonly kind: NativeWebSwitchScope['task']; readonly launch: Launch }

interface FailedRun {
  readonly runRecordId: string;
  readonly taskIntentId: string;
  readonly kind: string;
  readonly choice: WebAccessChoice;
  readonly edits: PlanEditsProjection | undefined;
  readonly failed: ReadonlySet<NativeWebAbility>;
  readonly report: { readonly digest: string; readonly nativeWeb: RunReportNativeWebProjection } | null;
}

const record = (value: Parameters<typeof asString>[0]): Record<string, unknown> => JSON.parse(asString(value)) as Record<string, unknown>;

/** The settled Run as it was recorded: its frozen choice, the editor's plan edits and what its report left 未能联网核实. */
function failedRun(db: DatabaseSync, bookId: string, runRecordId: string): FailedRun {
  const row = db.prepare(`SELECT r.task_intent_id, t.kind, a.plan_envelope_sha256, o.canonical_json outcome FROM analysis_run_records r
    JOIN analysis_task_intents t USING(task_intent_id) JOIN analysis_run_authorizations a USING(authorization_id, task_intent_id)
    LEFT JOIN analysis_task_outcomes o ON o.run_record_id = r.run_record_id WHERE r.run_record_id = ? AND t.book_id = ?`).get(runRecordId, bookId);
  requireStore(row !== undefined, 'NATIVE_WEB_SWITCH_RUN_NOT_FOUND', '没有这次运行的记录，或它不属于这本书。');
  const component = (digest: unknown): Record<string, unknown> =>
    record(db.prepare('SELECT canonical_json FROM analysis_plan_records WHERE task_intent_id = ? AND sha256 = ?').get(asString(row.task_intent_id), String(digest))!.canonical_json);
  const envelope = component(row.plan_envelope_sha256);
  const outcome = row.outcome === null ? null : record(row.outcome);
  const sealed = (outcome?.report ?? null) as RunReportRecord | null;
  requireStore(sealed === null || runReportDigest(sealed) === outcome!.reportDigest, 'ANALYSIS_RECORD_INVALID', '运行报告与其记录的摘要不一致。');
  const report = sealed?.nativeWeb;
  return { runRecordId, taskIntentId: asString(row.task_intent_id), kind: asString(row.kind),
    choice: component(envelope.providerResolutionPlanDigest).webAccess as WebAccessChoice, edits: component(envelope.executionPlanDigest).editorEdits as PlanEditsProjection | undefined,
    failed: new Set((report?.unverified ?? []).filter((part) => report![part.ability].source === 'model-native').map((part) => part.ability)),
    report: report === undefined ? null : { digest: String(outcome!.reportDigest), nativeWeb: report } };
}

const PAGE_BYTES = MAX_FRAME_BYTES / 2;
const pageAddress = (url: string | null): string | null => url === null ? null : canonicalPublicUrl(url);

/** The sealed account without any third-party HTML, its steps from one position on as far as one answer carries them. */
export function reviewReport(runRecordId: string, { digest, nativeWeb }: NonNullable<FailedRun['report']>, firstStep = 0): NativeWebReviewReport {
  const source = (entry: NativeWebSourceRecord): NativeWebSourceRecord => ({ ...entry, url: pageAddress(entry.url) });
  const steps: NativeWebReviewStep[] = [];
  let bytes = 0;
  for (const step of nativeWeb.steps.slice(firstStep)) {
    const shown: NativeWebReviewStep = { ...step, searchSuggestions: step.searchSuggestions === null ? null : { state: step.searchSuggestions.state },
      failures: step.failures.map((failure) => ({ ...failure, address: pageAddress(failure.address) })), sources: step.sources.map(source),
      citations: step.citations.map((citation) => ({ ...citation, source: source(citation.source) })) };
    bytes += Buffer.byteLength(JSON.stringify(shown), 'utf8');
    if (steps.length > 0 && bytes > PAGE_BYTES) break;
    steps.push(shown);
  }
  const next = firstStep + steps.length;
  return { runRecordId, reportDigest: digest, firstStep, nextStep: next < nativeWeb.steps.length ? next : null, nativeWeb: { ...nativeWeb, steps,
    unverified: (nativeWeb.unverified ?? []).map((part) => ({ ...part, findingId: part.claimId === null ? null : `fnd_${part.claimId.slice(0, 24)}` })) } };
}

/** The Task this Run belongs to, when an ordinary start can make it again; `null` once a later Run or Task took its place. */
function taskOf(db: DatabaseSync, run: FailedRun): { readonly kind: NativeWebSwitchScope['task']; readonly ref: string; readonly launchId: string; readonly categoryId: string | null } | null {
  const later = db.prepare('SELECT 1 FROM analysis_run_records WHERE task_intent_id = ? AND rowid > (SELECT rowid FROM analysis_run_records WHERE run_record_id = ?)').get(run.taskIntentId, run.runRecordId);
  if (later !== undefined) return null;
  if (run.kind === FACTUAL_REVIEW_KIND || isReviewCategoryKindId(run.kind)) {
    const event = db.prepare('SELECT review_run_id, category_id FROM review_run_category_events WHERE run_record_id = ? ORDER BY rowid DESC LIMIT 1').get(run.runRecordId);
    return event === undefined ? null : { kind: 'review-run', ref: asString(event.review_run_id), launchId: asString(event.review_run_id), categoryId: asString(event.category_id) };
  }
  const kind = run.kind === WRITING_KIND ? 'writing' : run.kind === INITIAL_EVALUATION_KIND ? 'initial-evaluation' : run.kind === READERS_REPORT_KIND ? 'readers-report'
    : run.kind === EVALUATION_REWRITE_KIND ? 'evaluation-rewrite' : null;
  return kind === null ? null : { kind, ref: run.taskIntentId, launchId: run.runRecordId, categoryId: null };
}

/** How this Task starts again, or `null` for one a later Task of its kind took the place of: its account is still read. */
function relaunchOf(host: NativeWebSwitchHost, bookId: string, task: Pick<NonNullable<ReturnType<typeof taskOf>>, 'kind' | 'ref'>): NonNullable<TaskPlanProjection['relaunch']> | null {
  try { return host.plan({ bookId, kind: task.kind, ref: task.ref }).relaunch ?? null; } catch (error) {
    if (error instanceof StoreError && error.code === 'TASK_PLAN_NOT_CURRENT') return null;
    throw error;
  }
}

/**
 * The same Task once more: its own request, the model the failed Run used, the editor's plan edits and, beside them, the one
 * ability that goes elsewhere. An ability this Task was already switched away from stays switched.
 */
function launchOf(host: NativeWebSwitchHost, bookId: string, run: FailedRun, ability: NativeWebAbility): { readonly launch: Launch; readonly kind: NativeWebSwitchScope['task']; readonly categoryId: string | null } | null {
  const task = taskOf(host.authority, run);
  const relaunch = task === null ? null : relaunchOf(host, bookId, task);
  if (task === null || relaunch === null || relaunch.cancelsFirst !== null) return null;
  const snapshot = host.authority.prepare('SELECT canonical_json FROM task_launch_snapshots WHERE run_id = ?').get(task.launchId);
  const executionConfig = snapshot === undefined ? {} : record(snapshot.canonical_json).executionConfig as RuntimeExecutionConfig;
  const { evidenceAssuranceLevel, ...planEdits } = run.edits ?? { removedSteps: [], disallowedAdaptations: [] };
  const nativeWebSwitch: NativeWebSwitchChoice = { runRecordId: run.runRecordId, kind: run.kind, abilities: [...new Set([...run.choice.switched?.abilities ?? [], ability])].sort() };
  const { input } = relaunch;
  // A composite procedure is one Task and runs whole; any other review starts the failed category alone.
  const alone = task.categoryId !== null && 'capturedProcedure' in input && (input.capturedProcedure ?? null) === null && (input.procedureDefinition ?? null) === null;
  return { kind: task.kind, categoryId: alone ? task.categoryId : null, launch: { operation: relaunch.operation, input: { ...input, executionConfig,
    ...(run.edits === undefined ? {} : { planEdits }), ...(evidenceAssuranceLevel === undefined ? {} : { evidenceAssuranceLevel }),
    ...(alone ? { categoryIds: [task.categoryId] } : {}), nativeWebSwitch } } as unknown as Launch };
}

function offerOf(host: NativeWebSwitchHost, bookId: string, run: FailedRun, ability: NativeWebAbility): { readonly offer: NativeWebSwitchOffer; readonly launch: Launch; readonly kind: NativeWebSwitchScope['task'] } | null {
  const again = launchOf(host, bookId, run, ability);
  if (again === null) return null;
  const next = afterNativeFailure({ choice: run.choice, ability, failures: 2, editorSwitched: true,
    settings: { connections: readSearchBackendConnections(host.authority), alwaysUseSelected: readSearchOverride(host.authority) } });
  const to = next.next === 'switch' ? next.to : next.next === 'continue-unverified' ? next.offer : null;
  if (to === null) return null;
  let starts: NativeWebSwitchScope | null = null, launch = again.launch;
  if (to.source !== 'setup-required') {
    try {
      const { scope, units, reference, send, usage, startReceipt } = host.preview({ bookId, launch });
      starts = { task: again.kind, categoryId: again.categoryId, scope, units, reference: reference.join('；'), send, usage };
      // The press starts exactly what this offer shows, and the digest below covers it.
      if (startReceipt !== undefined) launch = { ...launch, input: { ...launch.input, previewed: startReceipt } } as Launch;
    } catch (error) {
      // The ordinary start would refuse this Task now, a withdrawn model or material for one: there is nothing to offer.
      if (error instanceof StoreError) return null;
      throw error;
    }
  }
  return { offer: { ability, to, starts, digest: sha256(canonicalJson({ runRecordId: run.runRecordId, ability, to, starts, launch })) }, launch, kind: again.kind };
}

/** What the editor may do about each native ability that failed in one settled Run. Read-only, and read again at the press. */
export function inspectNativeWebSwitch(host: NativeWebSwitchHost, { bookId, runRecordId, fromStep }: NativeWebSwitchOperations['inspectNativeWebSwitch']['input']): NativeWebSwitchProjection {
  const run = failedRun(host.authority, bookId, runRecordId);
  return { bookId, runRecordId, offers: (['search', 'read'] as const).flatMap((ability) => run.failed.has(ability) ? offerOf(host, bookId, run, ability)?.offer ?? [] : []),
    report: run.report === null ? null : reviewReport(runRecordId, run.report, fromStep) };
}

/**
 * One press of 改用 (ADR 0110 §3). Whatever moved since the offer was read makes it stale, and nothing starts. The caller makes
 * the returned launch through the ordinary owner, whose own checks and whose one record per command still apply.
 */
export function pressNativeWebSwitch(host: NativeWebSwitchHost, input: NativeWebSwitchOperations['switchFailedNativeWeb']['input']): NativeWebSwitchResult | NativeWebSwitchLaunch {
  const { bookId, runRecordId, ability } = input;
  const run = failedRun(host.authority, bookId, runRecordId);
  const earlier = host.authority.prepare('SELECT book_id, task_kind, run_id, canonical_json FROM task_launch_snapshots WHERE client_command_id = ?').get(input.clientCommandId);
  if (earlier !== undefined) {
    const made = record(earlier.canonical_json).nativeWebSwitch as NativeWebSwitchChoice | undefined;
    requireStore(earlier.book_id === bookId && made?.runRecordId === runRecordId && made.abilities.includes(ability), 'TASK_LAUNCH_COMMAND_CHANGED', '这次启动标识已用于另一项任务；请重新发起。');
    const kind = asString(earlier.task_kind) as NativeWebSwitchScope['task'], runId = asString(earlier.run_id);
    return { outcome: 'started', task: { kind, ref: kind === 'review-run' ? runId
      : asString(host.authority.prepare('SELECT task_intent_id FROM analysis_run_records WHERE run_record_id = ?').get(runId)!.task_intent_id) } };
  }
  if (!run.failed.has(ability)) return { outcome: 'not-permitted' };
  const current = offerOf(host, bookId, run, ability);
  if (current === null || current.offer.digest !== input.digest) return { outcome: 'stale' };
  if (current.offer.to.source === 'setup-required') return { outcome: 'setup-required', backendId: current.offer.to.backendId };
  return { outcome: 'launch', kind: current.kind, launch: { ...current.launch, input: { ...current.launch.input, clientCommandId: input.clientCommandId } } as Launch };
}
