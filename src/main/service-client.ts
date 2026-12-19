import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { ServiceFailure } from './diagnostics.js';
import { once } from 'node:events';
import { delimiter, dirname, isAbsolute, resolve } from 'node:path';
import { GUIDELINE_FORMAT_TIMEOUT_MS } from '../shared/protocol/transport-settings.js';
import { dataVersionStartupRefusal } from '../shared/data-version-labels.js';
import type { ServiceResponsePart } from '../shared/protocol/response-parts.js';
import { isResponsePart, ServiceResponseParts } from './service-response-parts.js';
import {
  MAX_FRAME_BYTES,
  SERVICE_PROTOCOL_VERSION,
  PROVIDER_CACHE_ROOT_ARGUMENT,
  RUN_BUDGET_CEILING_ARGUMENT,
  BACKGROUND_QUIET_ARGUMENT,
  CALIBRATION_MIN_BOOKS_ARGUMENT,
  EDIT_JOURNAL_FAULT_CONTROL_ARGUMENT,
  TRUSTED_SCOPE_ARGUMENT,
  VALIDATION_CASE_ARGUMENT,
  VALIDATION_DELTA_ARGUMENT,
  type J01ImportControl,
  type J03ForegroundExecutionControl,
  type J04ModelAdapterControl,
  type J08RecoveryControl,
  type ServiceOperation,
  type WireServiceOperationMap as ServiceOperationMap,
  type ServiceReadiness,
  type ServiceResponse,
  type TrustedLaunchForm,
} from '../shared/protocol.js';

// A memory bound, not a pace: the service answers ordinary requests one at a time however many wait. Opening a manuscript asks for about
// fifteen different things at once and then for its cards, so at sixteen a slow computer refused reads of its own page (#1982).
const MAX_PENDING_REQUESTS = 32;
const REQUEST_TIMEOUT_MS = 30_000;
const LONG_REQUEST_TIMEOUT_MS = 10 * 60_000;
// The startup readiness call waits for the service to open a store whose schema work grows with the
// stored manuscript, so it is bounded separately from an ordinary request and never by a deadline
// shorter than the launch wait a caller applies to the window it is starting. A service that fails
// or exits still rejects this call at once, so startup failure remains immediate.
const STARTUP_READY_TIMEOUT_MS = 2 * 60_000;
const SERVICE_STOP_GRACE_MS = 5_000;
const SERVICE_STOP_FORCE_MS = 5_000;

/**
 * How far the service's startup came (Issue #675): `spawned` once its process exists, which the client sees itself, then
 * the steps the service names on its stderr as it enters them, and `stopped` if it stopped before it was ready. Only these
 * fixed steps are relayed; bounded storage refusals also reach the pending ready call. Everything else is discarded.
 */
export type ServiceStartupStep = 'spawned' | 'process' | 'store' | 'owners' | 'serving' | 'stopped';
const SERVICE_STARTUP_LINE = /^AI7_SERVICE_(?:STARTUP\/(process|store|owners|serving)|(STOPPED)\/[A-Z][A-Z0-9_]{0,63})$/u;
// Enough for the fixed Chinese storage refusals as UTF-8 JSON; longer lines are dropped, including a single oversized chunk.
const MAX_STARTUP_LINE_BYTES = 4096;

/**
 * Main's relay of the service's startup steps (Issue #675): under an E2E Journey only, the same switch as main's own
 * `AI7_STARTUP/` steps, each step one fixed line on main's stderr; otherwise no relay at all, and the service's stderr is
 * never relayed. Storage refusal parsing is independent of this optional Journey trace.
 */
export function journeyStartupRelay(
  env: NodeJS.ProcessEnv,
  write: (line: string) => void,
): ((step: ServiceStartupStep) => void) | undefined {
  if (env.AI7_E2E_JOURNEY === undefined) return undefined;
  return (step) => write(`AI7_SERVICE_STARTUP/${step}\n`);
}

/** Issue #1004: fixed shutdown facts on the existing Journey-only readiness trace channel. */
export type JourneyCloseStep =
  | 'before-quit' | 'quit-ready' | 'close-risk-blocked' | 'close-risk-allowed' | 'quit-pending'
  | 'stop-entry' | 'stop-complete' | 'app-quit' | 'will-quit' | 'app-exit'
  | 'service-stop-entry' | 'service-already-stopped' | 'service-shutdown-request' | 'service-shutdown-answer'
  | 'service-shutdown-failed' | 'service-faulted' | 'service-input-ended' | 'service-exited'
  | 'service-force' | 'service-stop-timeout' | 'service-stop-complete';

export function journeyClose(
  step: JourneyCloseStep,
  env: NodeJS.ProcessEnv = process.env,
  write: (line: string) => void = (line) => { process.stderr.write(line); },
): void {
  if (env.AI7_E2E_JOURNEY !== undefined) write(`AI7_CLOSE/${step}\n`);
}

/**
 * How long one request may take before the service is treated as hung and stopped: startup's readiness, the operations
 * whose work grows with a file or a manuscript, and every other request, each as the reason beside it says.
 */
export function requestTimeoutMs(operation: 'testModelServiceConnection'): null;
export function requestTimeoutMs(operation: Exclude<ServiceOperation, 'testModelServiceConnection'>): number;
export function requestTimeoutMs(operation: ServiceOperation, input?: unknown): number | null;
export function requestTimeoutMs(operation: ServiceOperation, input?: unknown): number | null {
  if (operation === 'previewReviewGuidelineVersion' && typeof input === 'object' && input !== null &&
      'formatConfirmed' in input && input.formatConfirmed === true) return GUIDELINE_FORMAT_TIMEOUT_MS + REQUEST_TIMEOUT_MS;
  // The unchanged single-response protocol has no permit-granted signal. The service owns this
  // probe's post-grant model deadline; ordinary/startup/shutdown watchdogs remain independent.
  if (operation === 'testModelServiceConnection') return null;
  if (operation === 'ready') return STARTUP_READY_TIMEOUT_MS;
  // The service cancels the finding after ten minutes including governor admission.
  if (operation === 'followUpReviewFinding' || operation === 'startModelComparison') return LONG_REQUEST_TIMEOUT_MS + REQUEST_TIMEOUT_MS;
  const long =
    operation === 'stageSelectedManuscript' || operation === 'commitNewBookImport' || operation === 'commitSourceImport' ||
    operation === 'commitManuscriptReimport' || operation === 'commitReplacement' || operation === 'commitReplacementRevisions' ||
    operation === 'saveMilestone' || operation === 'getStartup' || operation === 'getRecoveryComparison' ||
    operation === 'viewRecoveryCandidate' || operation === 'restoreRecovery' ||
    operation === 'authorizeBaselineAnalysis' ||
    // A Review Run's drive loop starts inside these two answers, and it writes at once whatever
    // needs no model: the leads, or a category whose Run finished before a restart.
    operation === 'launchBaselineAnalysis' || operation === 'launchCustomAnalysis' || operation === 'launchWritingTask' || operation === 'launchInitialEvaluation' || operation === 'launchReadersReport' || operation === 'launchEvaluationRewrite' || operation === 'launchReviewRun' || operation === 'launchContinuation' || operation === 'generateReviewSynthesis' || operation === 'switchFailedNativeWeb' || operation === 'authorizeReviewRun' || operation === 'continueReviewRun' ||
    // An export renders the whole file for its review, its staging, its preparation and its approval; a timeout
    // would stop the service mid-write and leave its stage behind.
    operation === 'reviewManuscriptExport' || operation === 'stageManuscriptExport' ||
    operation === 'prepareManuscriptExport' || operation === 'approveManuscriptExport' ||
    // A 图书交付包 export (Issue #416, S67b) does the same for every file of the version, one after another.
    operation === 'reviewBookDeliveryPackageExport' || operation === 'prepareBookDeliveryPackageExport' ||
    operation === 'approveBookDeliveryPackageExport' || operation === 'prepareBookDeliveryPackageArchiveExport' ||
    operation === 'approveBookDeliveryPackageArchiveExport' ||
    // 资料库 (Issue #427, S79c) reads a file of up to 1 GiB whole to digest it, and 放入资料库 copies, syncs and checks
    // it; from a slow disk or share that takes minutes, and a timeout would stop the service mid-copy.
    operation === 'previewLibraryMaterial' || operation === 'addLibraryMaterial' ||
    // 导入数据库 (Issue #434, S86c) reads and verifies a whole package for its preview; 替换 and 回退 extract one whole and back
    // the data up as another, and 取消替换 removes the extracted copy: each grows with the data. 合并 (S86d) extracts, opens
    // and checks the package as a store of its own, and backs the data up, likewise.
    operation === 'inspectDatabaseImport' || operation === 'prepareDatabaseReplacement' ||
    operation === 'rollBackDatabaseReplacement' || operation === 'cancelDatabaseReplacement' || operation === 'prepareDatabaseMerge';
  return long ? LONG_REQUEST_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
}

interface PendingRequest {
  readonly operation: ServiceOperation;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timeoutMs: number | null;
  timeout: NodeJS.Timeout | undefined;
  settlementBlockedBy?: string;
}

export class ServiceCallError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ServiceCallError';
  }
}

async function exitsBefore(
  exit: Promise<true>,
  timeoutMs: number,
): Promise<boolean> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      exit,
      new Promise<false>((resolveTimeout) => {
        timeout = setTimeout(() => resolveTimeout(false), timeoutMs);
        timeout.unref();
      }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

function serviceEnvironment(
  executable: string,
  importControl: J01ImportControl | undefined,
  foregroundExecutionControl: J03ForegroundExecutionControl | undefined,
  recoveryControl: J08RecoveryControl | undefined,
  modelAdapterControl: J04ModelAdapterControl | undefined,
  journalFaultArmed = false,
): NodeJS.ProcessEnv {
  const selected: NodeJS.ProcessEnv = { ELECTRON_RUN_AS_NODE: '1' };
  // J-02's Edit Journal write-failure injection (Issue #951, T0-1): the service admits its argument only as J-02's.
  if (journalFaultArmed) selected.AI7_E2E_JOURNEY = 'J-02';
  if (importControl) selected.AI7_E2E_JOURNEY = 'J-01';
  if (foregroundExecutionControl) selected.AI7_E2E_JOURNEY = 'J-03';
  if (recoveryControl) selected.AI7_E2E_JOURNEY = 'J-08';
  // The model adapter binds J-04's Runs, J-09's (Issue #424), J-10's (Issue #422), J-16's (Issue #423), J-11's (Issue #94) and J-13's,
  // whose unit hold the service admits for J-13 only as itself (Issue #64, S29b); main admitted it for exactly one.
  if (modelAdapterControl) {
    const journey = process.env.AI7_E2E_JOURNEY;
    selected.AI7_E2E_JOURNEY = journey === 'J-09' || journey === 'J-10' || journey === 'J-16' || journey === 'J-11' || journey === 'J-13' ? journey : 'J-04';
  }
  const names =
    process.platform === 'win32'
      ? ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT', 'ComSpec', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE']
      : ['HOME', 'TMPDIR', 'LANG', 'LC_ALL'];
  for (const name of names) {
    const value = process.env[name];
    if (value !== undefined) selected[name] = value;
  }
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
    if (!systemRoot || !isAbsolute(systemRoot)) throw new ServiceCallError('SERVICE_LAUNCH_INVALID', '本地业务服务启动参数无效。');
    selected.PATH = [dirname(executable), resolve(systemRoot, 'System32'), resolve(systemRoot)].join(delimiter);
  } else {
    selected.PATH = [dirname(executable), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter);
  }
  return selected;
}

function readinessIsExact(value: ServiceReadiness): boolean {
  return (
    value.protocolVersion === SERVICE_PROTOCOL_VERSION &&
    value.state === 'ready' &&
    value.runtime.electron === '43.4.1' &&
    value.runtime.node === '24.18.1' &&
    value.runtime.modules === '148' &&
    value.harness.state === 'mounted-dormant' &&
    value.harness.executionReady === false &&
    value.harness.providerFree === true &&
    value.harness.services === 6 &&
    value.harness.serviceSet.join(',') === 'agents,sessions,llm,systemPrompt,tools,agentLoop' &&
    value.harness.configuredAgents === 0 &&
    value.harness.agents === 0 &&
    value.harness.sessions === 0 &&
    value.harness.providers === 0 &&
    value.harness.configurableProviders === 0 &&
    value.harness.tools === 0 &&
    value.harness.assembledTools === 0 &&
    value.harness.renderedPrompt === '' &&
    value.harness.renderedRuntimeContext === ''
  );
}

function detached(operation: ServiceOperation): boolean {
  return operation === 'testModelServiceConnection' || operation === 'followUpReviewFinding' || operation === 'startModelComparison';
}

export class ServiceClient {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #pending = new Map<string, PendingRequest>();
  #stdoutBuffer = Buffer.alloc(0);
  /** The one answer being received in parts; its request's deadline keeps running, and settling or stopping drops it. */
  #parts: ServiceResponseParts | undefined;
  #expectedExit = false;
  #stopped = false;
  #faulted = false;
  #terminalUnexpected: ServiceFailure | undefined;
  #unexpectedExit: ((failure: ServiceFailure) => void) | undefined;
  #endStartupTrace: (() => void) | undefined;
  #startupFailure: ServiceCallError | undefined;

  private constructor(child: ChildProcessWithoutNullStreams, onStartupStep?: (step: ServiceStartupStep) => void) {
    this.#child = child;
    this.#traceStartup(onStartupStep);
    child.stdout.on('data', (chunk: Buffer) => this.#acceptStdout(chunk));
    child.stdout.on('error', () => this.#fault('service-pipe'));
    child.stdin.on('error', () => this.#fault('service-pipe'));
    child.on('error', () => this.#fault('service-process-error'));
    child.on('exit', (code) => {
      const unexpected = !this.#expectedExit;
      this.#stopped = true;
      const finish = (): void => {
        child.stderr.off('end', finish);
        child.stderr.off('close', finish);
        this.#rejectPending(this.#startupFailure ?? new ServiceCallError('SERVICE_STOPPED', '本地业务服务已停止。'));
        this.#endStartupTrace?.();
        if (unexpected) this.#reportUnexpectedExit({ reason: 'service-process-exit', exitCode: code });
      };
      // Process exit may precede the last stderr bytes. Drain the startup refusal before settling ready; once ready,
      // unexpected exits retain their immediate behavior. The existing ready deadline still bounds startup.
      if (this.#endStartupTrace !== undefined && !child.stderr.readableEnded && !child.stderr.destroyed) {
        child.stderr.once('end', finish);
        child.stderr.once('close', finish);
      } else finish();
    });
  }

  static async start(
    executable: string,
    serviceEntry: string,
    dataRoot: string,
    launchForm: TrustedLaunchForm,
    importControl?: J01ImportControl,
    foregroundExecutionControl?: J03ForegroundExecutionControl,
    recoveryControl?: J08RecoveryControl,
    modelAdapterControl?: J04ModelAdapterControl,
    connectivityPath?: string,
    unitHoldPath?: string,
    answerHoldPath?: string,
    onStartupStep?: (step: ServiceStartupStep) => void,
    /** J-09 only (Issue #95, S39): the 后台分析登记 quiet period, in milliseconds, so the Journey waits on progress, not a clock. */
    backgroundQuietMs?: number,
    /** J-11 only (Issue #429, EVAL-011a): the calibration gate in Books, so the Journey proves the house offset with two Books. */
    calibrationMinBooks?: number,
    /** J-02 only (Issue #951, T0-1): arm the Edit Journal write-failure injection, which every other launch refuses. */
    journalFaultArmed?: boolean,
  ): Promise<ServiceClient> {
    if (!isAbsolute(executable) || !isAbsolute(serviceEntry) || !isAbsolute(dataRoot)) {
      throw new ServiceCallError('SERVICE_LAUNCH_INVALID', '本地业务服务启动参数无效。');
    }
    const args = [serviceEntry, '--data-root', dataRoot, '--parent-pid', String(process.pid)];
    // The trusted launch form travels as argv, exactly as main received it; the service re-parses it.
    if (launchForm.trustedOperationalScope !== 'development-ci') args.push(TRUSTED_SCOPE_ARGUMENT, launchForm.trustedOperationalScope);
    if (launchForm.runBudgetCeiling !== null) args.push(RUN_BUDGET_CEILING_ARGUMENT, String(launchForm.runBudgetCeiling));
    if (launchForm.providerCacheRoot !== null) args.push(PROVIDER_CACHE_ROOT_ARGUMENT, launchForm.providerCacheRoot);
    if (launchForm.validation !== null) {
      args.push(VALIDATION_CASE_ARGUMENT, `${launchForm.validation.family}/${launchForm.validation.case}`);
      const delta = launchForm.validation.delta;
      if (delta !== null) args.push(VALIDATION_DELTA_ARGUMENT, `${delta.kind}:${delta.rationale}`);
    }
    if (importControl) args.push('--j01-import-control', importControl);
    if (foregroundExecutionControl) {
      args.push('--j03-foreground-execution-control', foregroundExecutionControl);
    }
    if (recoveryControl) args.push('--j08-recovery-control', recoveryControl);
    if (modelAdapterControl) args.push('--j04-model-adapter', modelAdapterControl);
    // J-04's connectivity control (Issue #502) rides beside the adapter: the file the Journey writes to go offline.
    if (connectivityPath !== undefined) args.push('--j04-connectivity-path', connectivityPath);
    // J-10's unit hold (Issue #422) rides beside the adapter as well: the file whose number lets units settle.
    if (unitHoldPath !== undefined) args.push('--j10-unit-hold-path', unitHoldPath);
    // J-16's answer hold (Issue #52, S17a) likewise: the file whose number lets a dialogue answer's deltas through.
    if (answerHoldPath !== undefined) args.push('--j16-answer-hold-path', answerHoldPath);
    // J-09's 后台分析登记 pace (Issue #95, S39): a shorter quiet period beside the adapter.
    if (backgroundQuietMs !== undefined) args.push(BACKGROUND_QUIET_ARGUMENT, String(backgroundQuietMs));
    // J-11's calibration gate (Issue #429, EVAL-011a): the Books the house offset waits on, beside the adapter.
    if (calibrationMinBooks !== undefined) args.push(CALIBRATION_MIN_BOOKS_ARGUMENT, String(calibrationMinBooks));
    // J-02's Edit Journal write-failure injection (Issue #951, T0-1): the service decides it again by the same rule.
    if (journalFaultArmed === true) args.push(EDIT_JOURNAL_FAULT_CONTROL_ARGUMENT, 'armed');
    const child = spawn(
      executable,
      args,
      {
        cwd: dirname(serviceEntry),
        env: serviceEnvironment(executable, importControl, foregroundExecutionControl, recoveryControl, modelAdapterControl, journalFaultArmed === true),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    const client = new ServiceClient(child, onStartupStep);
    try {
      const readiness = await client.call('ready', {});
      if (!readinessIsExact(readiness)) throw new ServiceCallError('SERVICE_READINESS_INVALID', '本地业务服务就绪校验失败。');
      client.#startupFailure = undefined;
      client.#endStartupTrace?.();
      return client;
    } catch (error) {
      await client.stop();
      throw error;
    }
  }

  /** Read fixed startup steps and bounded storage refusals until ready; never relay arbitrary stderr to the editor. */
  #traceStartup(onStartupStep?: (step: ServiceStartupStep) => void): void {
    const child = this.#child;
    let line = '';
    let overlong = false;
    const read = (chunk: Buffer): void => {
      const parts = chunk.toString('latin1').split('\n');
      for (let index = 0; index < parts.length; index += 1) {
        const part = parts[index] ?? '';
        if (index < parts.length - 1) {
          const complete = line + part;
          const text = overlong || complete.length > MAX_STARTUP_LINE_BYTES ? '' : Buffer.from(complete, 'latin1').toString('utf8').replace(/\r$/u, '');
          const found = SERVICE_STARTUP_LINE.exec(text);
          if (found !== null) onStartupStep?.(found[2] === 'STOPPED' ? 'stopped' : (found[1] as ServiceStartupStep));
          const reason = /^AI7_SERVICE_STOPPED\/([A-Z][A-Z0-9_]{0,63})\/(.+)$/u.exec(text);
          if (reason !== null) {
            try {
              const refusal = dataVersionStartupRefusal(reason[1], JSON.parse(reason[2]!) as unknown);
              if (refusal !== null) {
                this.#startupFailure = new ServiceCallError(refusal.code, refusal.message);
                onStartupStep?.('stopped');
              }
            } catch { /* An unrecognized line is discarded, as before. */ }
          }
          line = '';
          overlong = false;
        } else if (!overlong) {
          line += part;
          if (line.length > MAX_STARTUP_LINE_BYTES) {
            line = '';
            overlong = true;
          }
        }
      }
    };
    const spawned = (): void => onStartupStep?.('spawned');
    child.once('spawn', spawned);
    child.stderr.on('data', read);
    this.#endStartupTrace = () => {
      this.#endStartupTrace = undefined;
      child.off('spawn', spawned);
      child.stderr.off('data', read);
      child.stderr.resume();
    };
  }

  onUnexpectedExit(callback: (failure: ServiceFailure) => void): void {
    this.#unexpectedExit = callback;
    if (this.#terminalUnexpected) callback(this.#terminalUnexpected);
  }

  call<Operation extends ServiceOperation>(
    operation: Operation,
    input: ServiceOperationMap[Operation]['input'],
  ): Promise<ServiceOperationMap[Operation]['output']> {
    if (this.#stopped || this.#faulted || this.#pending.size >= MAX_PENDING_REQUESTS) {
      return Promise.reject(new ServiceCallError('SERVICE_UNAVAILABLE', '本地业务服务当前不可用。'));
    }
    const id = randomUUID();
    const payload = Buffer.from(JSON.stringify({ id, op: operation, input }), 'utf8');
    if (payload.length === 0 || payload.length > MAX_FRAME_BYTES) {
      return Promise.reject(new ServiceCallError('SERVICE_REQUEST_TOO_LARGE', '内容太长，没有发送，也没有保存。请缩短后重试。'));
    }
    const frame = Buffer.allocUnsafe(4 + payload.length);
    frame.writeUInt32BE(payload.length, 0);
    payload.copy(frame, 4);
    return new Promise<ServiceOperationMap[Operation]['output']>((resolve, reject) => {
      const timeoutMs = requestTimeoutMs(operation, input);
      this.#pending.set(id, {
        operation,
        resolve: (value) => resolve(value as ServiceOperationMap[Operation]['output']),
        reject,
        timeoutMs,
        timeout: undefined,
      });
      this.#armFirstDeadline();
      this.#child.stdin.write(frame, (error) => {
        if (!error) return;
        const pending = this.#pending.get(id);
        if (!pending) return;
        clearTimeout(pending.timeout);
        this.#pending.delete(id);
        pending.reject(new ServiceCallError('SERVICE_WRITE_FAILED', '无法写入本地业务服务。'));
        this.#fault('service-write');
      });
    });
  }

  /** Each finding has a finite watchdog. Only the FIFO head consumes ordinary time. */
  #armFirstDeadline(): void {
    for (const [id, pending] of this.#pending) {
      this.#armDeadline(id, pending);
      if (!detached(pending.operation)) break;
    }
  }

  #armDeadline(id: string, pending: PendingRequest): void {
    if (pending.timeout !== undefined || pending.timeoutMs === null) return;
    const blocker = pending.settlementBlockedBy;
    if (blocker && this.#pending.has(blocker)) return;
    pending.timeout = setTimeout(() => {
      // A reply may have rejoined the effect lane behind one long ordinary operation.
      // Its own FIFO watchdog bounds that wait. Grant one write grace, never a rolling reset.
      if ((pending.operation === 'followUpReviewFinding' || pending.operation === 'startModelComparison') && !blocker) {
        const first = [...this.#pending].find(([, entry]) => !detached(entry.operation));
        if (first) {
          pending.settlementBlockedBy = first[0];
          pending.timeout = undefined;
          return;
        }
      }
      this.#pending.delete(id);
      pending.reject(new ServiceCallError('SERVICE_TIMEOUT', '本地业务服务响应超时。'));
      this.#fault(pending.operation === 'inspectReviewWorkspace' || pending.operation === 'inspectReviewLedger' ? 'service-timeout-review'
        : pending.operation === 'inspectEvaluation' ? 'service-timeout-evaluation'
        : pending.operation === 'getEditorialMarkCard' || pending.operation === 'inspectReviewFindingOfMark' ? 'service-timeout-marks'
        : 'service-timeout-other');
    }, blocker ? REQUEST_TIMEOUT_MS : pending.timeoutMs);
    pending.timeout.unref();
  }

  async stop(): Promise<void> {
    journeyClose('service-stop-entry');
    if (this.#stopped) {
      journeyClose('service-already-stopped');
      return;
    }
    this.#expectedExit = true;
    try {
      if (!this.#faulted) {
        journeyClose('service-shutdown-request');
        await this.call('shutdown', {});
        journeyClose('service-shutdown-answer');
      } else journeyClose('service-faulted');
    } catch {
      journeyClose('service-shutdown-failed');
      // The exact child remains scoped below and is terminated after its grace interval.
    }
    this.#child.stdin.end();
    journeyClose('service-input-ended');
    if (this.#stopped || this.#child.exitCode !== null || this.#child.signalCode !== null) {
      this.#stopped = true;
      journeyClose('service-exited');
      journeyClose('service-stop-complete');
      return;
    }
    const exited = once(this.#child, 'exit').then(() => {
      journeyClose('service-exited');
      return true as const;
    });
    if (!(await exitsBefore(exited, SERVICE_STOP_GRACE_MS))) {
      journeyClose('service-force');
      this.#child.kill('SIGKILL');
      if (!(await exitsBefore(exited, SERVICE_STOP_FORCE_MS))) {
        journeyClose('service-stop-timeout');
        throw new ServiceCallError('SERVICE_STOP_TIMEOUT', '本地业务服务未能在强制终止期限内停止。');
      }
    }
    this.#stopped = true;
    journeyClose('service-stop-complete');
  }

  #acceptStdout(chunk: Buffer): void {
    if (this.#faulted) return;
    this.#stdoutBuffer = Buffer.concat([this.#stdoutBuffer, chunk]);
    while (this.#stdoutBuffer.length >= 4) {
      const length = this.#stdoutBuffer.readUInt32BE(0);
      if (length === 0 || length > MAX_FRAME_BYTES) {
        this.#fault('service-frame');
        return;
      }
      if (this.#stdoutBuffer.length < 4 + length) return;
      const payload = this.#stdoutBuffer.subarray(4, 4 + length);
      this.#stdoutBuffer = this.#stdoutBuffer.subarray(4 + length);
      let response: ServiceResponse;
      try {
        const whole = this.#whole(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload)) as ServiceResponse | ServiceResponsePart);
        if (whole === null) continue;
        response = whole;
      } catch {
        this.#fault('service-response');
        return;
      }
      const pending = this.#pending.get(response.id);
      // Failure frames carry no trusted operation tag: only the pending entry selects this exception.
      const firstOrdinary = [...this.#pending.entries()].find(([, entry]) => !detached(entry.operation));
      if (!pending || !detached(pending.operation) && firstOrdinary?.[0] !== response.id) {
        this.#fault('service-order');
        return;
      }
      clearTimeout(pending.timeout);
      this.#pending.delete(response.id);
      if (!response.ok) {
        pending.reject(new ServiceCallError(response.error.code, response.error.message));
      } else if (response.op !== pending.operation) {
        pending.reject(new ServiceCallError('SERVICE_RESPONSE_INVALID', '本地业务服务响应不匹配。'));
        this.#fault('service-operation');
        return;
      } else {
        pending.resolve(response.result);
      }
      this.#armFirstDeadline();
    }
  }

  /** A one-frame response as it is, or the one its last part completes; `null` while parts are still to come. */
  #whole(received: ServiceResponse | ServiceResponsePart): ServiceResponse | null {
    if (!isResponsePart(received)) {
      if (this.#parts?.id === received.id) throw new Error('SERVICE_RESPONSE_PART_INVALID');
      return received;
    }
    const operation = this.#pending.get(received.id)?.operation;
    if (operation === undefined) throw new Error('SERVICE_RESPONSE_PART_INVALID');
    const response = (this.#parts ??= new ServiceResponseParts(received.id, operation, received.part)).accept(received);
    if (response !== null) this.#parts = undefined;
    return response;
  }

  #fault(reason: ServiceFailure['reason']): void {
    if (this.#faulted) return;
    const unexpected = !this.#expectedExit;
    this.#faulted = true;
    this.#expectedExit = true;
    this.#rejectPending(new ServiceCallError('SERVICE_PROTOCOL_FAILED', '本地业务服务边界失效。'));
    this.#child.stdin.destroy();
    this.#child.kill();
    if (unexpected) this.#reportUnexpectedExit({ reason, exitCode: null });
  }

  #reportUnexpectedExit(failure: ServiceFailure): void {
    if (this.#terminalUnexpected) return;
    this.#terminalUnexpected = failure;
    this.#unexpectedExit?.(failure);
  }

  #rejectPending(error: Error): void {
    this.#parts = undefined;
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.#pending.clear();
  }
}
