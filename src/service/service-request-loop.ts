import type { FindingExecution } from './review/finding-operations.js';
import { StoreError } from './store-records.js';
import { randomUUID } from 'node:crypto';
import type { Writable } from 'node:stream';
import { MAX_FRAME_BYTES, type FastModelSelectionInput, type ModelConnectionTestStatus, type ReviewFindingIdentity, type ServiceFailureResponse, type ServiceRequest, type ServiceResponse } from '../shared/protocol.js';
import type { ModelRequestGovernor, ModelRequestProducer } from './analysis/execution.js';
import type { ModelConnectionTestExecution } from './fast-role/fast-role-execution.js';
import { FastRoleError } from './fast-role/fast-role-error.js';
import { decodeRequest, serviceResponseFrames, ProtocolError } from './request-frames.js';

// Includes permit admission. Main allows a further ordinary response interval for publication.
const FINDING_WAIT_MS = 10 * 60_000;

export interface ServiceRequestLoopOptions {
  readonly input: AsyncIterable<Uint8Array>;
  readonly output: Writable;
  readonly requestGovernor: ModelRequestGovernor;
  readonly dispatch: (request: Exclude<ServiceRequest, { op: 'testModelServiceConnection' }>, finding?: FindingExecution) => Promise<ServiceResponse>;
  readonly probe: (input: FastModelSelectionInput, execution: ModelConnectionTestExecution) => Promise<ModelConnectionTestStatus>;
  readonly probeCompleted: () => Promise<void>;
  /** The ordinary lane's own admission gate, applied in order before a probe registers; throws to refuse it. */
  readonly admitProbe?: () => void;
  readonly failure: (id: string, error: unknown) => ServiceFailureResponse;
  readonly afterResponse?: (request: ServiceRequest, response: ServiceResponse) => void;
  readonly onFatal: (error: unknown) => void;
}

interface ActiveProbe {
  readonly cancellation: AbortController;
  readonly producer: ModelRequestProducer;
  done: Promise<void>;
}

/** The two requests about one finding that wait for a model outside the effect lane, one at a time. */
type FindingRequest = Extract<ServiceRequest, { op: 'followUpReviewFinding' | 'startModelComparison' }>;
const waitsForFinding = (request: ServiceRequest): request is FindingRequest => request.op === 'followUpReviewFinding' || request.op === 'startModelComparison';

/** The existing length-prefixed service input, including split/coalesced frames and truncated EOF. */
async function* readFrames(input: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const header = Buffer.allocUnsafe(4);
  let headerOffset = 0;
  let payload: Buffer | undefined;
  let payloadOffset = 0;
  for await (const incoming of input) {
    const chunk = Buffer.isBuffer(incoming) ? incoming : Buffer.from(incoming);
    let chunkOffset = 0;
    while (chunkOffset < chunk.length) {
      if (payload === undefined) {
        const length = Math.min(4 - headerOffset, chunk.length - chunkOffset);
        chunk.copy(header, headerOffset, chunkOffset, chunkOffset + length);
        headerOffset += length; chunkOffset += length;
        if (headerOffset < 4) continue;
        const size = header.readUInt32BE(0);
        if (size === 0 || size > MAX_FRAME_BYTES) throw new ProtocolError();
        payload = Buffer.allocUnsafe(size);
        payloadOffset = 0;
      }
      const length = Math.min(payload.length - payloadOffset, chunk.length - chunkOffset);
      chunk.copy(payload, payloadOffset, chunkOffset, chunkOffset + length);
      payloadOffset += length; chunkOffset += length;
      if (payloadOffset === payload.length) {
        yield payload;
        payload = undefined; payloadOffset = 0; headerOffset = 0;
      }
    }
  }
  if (headerOffset !== 0 || payload !== undefined) throw new ProtocolError();
}

/**
 * One detached connection probe, one finding, one serial ordinary effect lane and one complete-frame writer.
 * The read loop still awaits each ordinary response; the probe stays owned through its final write.
 */
export class ServiceRequestLoop {
  readonly #options: ServiceRequestLoopOptions;
  #probe: ActiveProbe | null = null;
  #finding: { readonly request: FindingRequest; readonly cancellation: AbortController; stopped: boolean; done: Promise<void> } | null = null;
  #pendingEffects = 0;
  #effects = Promise.resolve();
  #writes = Promise.resolve();
  #closing = false;
  #disposed = false;
  #failure: { readonly error: unknown } | null = null;

  constructor(options: ServiceRequestLoopOptions) { this.#options = options; }

  /** Whether a probe is registered: from its ordered start through its final response write. */
  get probing(): boolean { return this.#probe !== null; }

  get detached(): boolean { return this.probing || this.#finding !== null; }

  close(): void {
    this.#closing = true;
    this.#probe?.cancellation.abort();
    this.#finding?.cancellation.abort();
  }

  #fatal(error: unknown): void {
    if (this.#failure !== null) return;
    this.#failure = { error };
    this.close();
    this.#options.onFatal(error);
  }

  #effect<Result>(operation: () => Result | Promise<Result>): Promise<Result> {
    this.#pendingEffects++;
    const result = this.#effects.then(async () => {
      try {
        const result = operation();
        return result instanceof Promise ? await result : result;
      } finally { this.#pendingEffects--; }
    });
    this.#effects = result.then(() => undefined, () => undefined);
    return result;
  }

  #requireOpenStore(): void {
    if (this.#disposed || this.#failure !== null) throw new Error('SERVICE_REQUEST_LOOP_CLOSED');
  }

  async #write(response: ServiceResponse): Promise<void> {
    const writing = this.#writes.then(async () => {
      this.#requireOpenStore();
      // One writer job per answer: its frames leave together, each once the one before it has drained.
      for (const frame of serviceResponseFrames(response)) {
        this.#requireOpenStore();
        await this.#send(frame);
      }
    });
    // Observe every writer immediately; the actual caller still receives and reports its rejection.
    this.#writes = writing.then(() => undefined, () => undefined);
    return writing;
  }

  #send(frame: Buffer): Promise<void> {
    const output = this.#options.output;
    return new Promise<void>((resolve, reject) => {
      let returned = false;
      let completed = false;
      let drained = false;
      let settled = false;
      const cleanup = (): void => {
        output.removeListener('drain', drain);
        output.removeListener('error', fail);
        output.removeListener('close', closed);
      };
      const finish = (): void => {
        if (!returned || !completed || !drained || settled) return;
        settled = true; cleanup(); resolve();
      };
      const fail = (error: Error): void => { if (settled) return; settled = true; cleanup(); reject(error); };
      const drain = (): void => { drained = true; finish(); };
      const closed = (): void => fail(new Error('SERVICE_RESPONSE_WRITER_CLOSED'));
      output.once('drain', drain);
      output.once('error', fail);
      output.once('close', closed);
      try {
        const accepted = output.write(frame, (error) => { if (error) fail(error); else { completed = true; finish(); } });
        returned = true;
        if (accepted) drained = true;
        finish();
      } catch (error) { fail(error instanceof Error ? error : new Error('SERVICE_RESPONSE_WRITE_FAILED')); }
    });
  }

  async #executeProbe(request: Extract<ServiceRequest, { op: 'testModelServiceConnection' }>, probe: ActiveProbe): Promise<void> {
    let response: ServiceResponse;
    try {
      const result = await this.#options.probe(request.input, {
        requestGovernor: this.#options.requestGovernor, producer: probe.producer, signal: probe.cancellation.signal,
        settle: (operation) => this.#effect(() => { this.#requireOpenStore(); return operation(); }),
      });
      await this.#effect(async () => { this.#requireOpenStore(); await this.#options.probeCompleted(); });
      response = { id: request.id, ok: true, op: request.op, result };
    } catch (error) {
      response = this.#options.failure(request.id, error);
    }
    if (!this.#disposed && this.#failure === null) await this.#write(response);
  }

  async #startProbe(request: Extract<ServiceRequest, { op: 'testModelServiceConnection' }>): Promise<void> {
    let refusal: ServiceFailureResponse | null = null;
    await this.#effect(() => {
      if (this.#closing || this.#disposed) {
        refusal = this.#options.failure(request.id, new FastRoleError('MODEL_CONNECTION_TEST_UNAVAILABLE', 'AI7 正在关闭；没有发送任何内容。'));
        return;
      }
      // A probe outside the dispatcher still takes the dispatcher's gate, as it did inside it.
      this.#options.admitProbe?.();
      if (this.#probe !== null) {
        refusal = this.#options.failure(request.id, new FastRoleError('MODEL_CONNECTION_TEST_BUSY', '另一项文本连接测试正在进行；请等它完成。'));
        return;
      }
      // Registration precedes construction/readiness, and its key survives final publication/writing.
      const producer = this.#options.requestGovernor.registerProducer({ key: `connection-test:${randomUUID()}`, kind: 'connection-test', lane: 'foreground' });
      const probe: ActiveProbe = { producer, cancellation: new AbortController(), done: Promise.resolve() };
      this.#probe = probe;
      probe.done = this.#executeProbe(request, probe).catch((error: unknown) => this.#fatal(error)).finally(() => {
        this.#options.requestGovernor.unregisterProducer(producer);
        if (this.#probe === probe) this.#probe = null;
      });
      void probe.done.catch((error: unknown) => this.#fatal(error));
    }).catch((error: unknown) => { refusal = this.#options.failure(request.id, error); });
    if (refusal !== null) await this.#write(refusal);
  }

  async #startFinding(request: FindingRequest): Promise<void> {
    await this.#effect(() => {
      const busy = () => new StoreError('REVIEW_DIALOGUE_BUSY', '请等待上一条操作完成。');
      if (this.#finding || this.#closing) return this.#write(this.#options.failure(request.id, busy()));
      const cancellation = new AbortController();
      const { signal } = cancellation;
      const active = { request, cancellation, stopped: false, done: Promise.resolve() };
      const check = () => {
        signal.throwIfAborted();
        this.#requireOpenStore();
        this.#options.admitProbe?.();
      };
      const timer = setTimeout(() => cancellation.abort(), FINDING_WAIT_MS);
      timer.unref();
      // Dispatch performs synchronous admission here. Only the model wait escapes this effect.
      const response = this.#options.dispatch(request, {
        signal,
        beforeSend: () => {
          // The native send hook is synchronous. Never interleave a marker with a suspended effect.
          if (this.#finding && this.#pendingEffects > 0) throw busy();
          check();
        },
        settle: operation => {
          clearTimeout(timer);
          return this.#effect(() => { check(); return operation(); });
        },
      });
      const stopped = new Promise<null>(resolve => signal.addEventListener('abort', () => resolve(null), { once: true }));
      active.done = Promise.race([response, stopped]).then(async result => {
        clearTimeout(timer);
        if (this.#failure) return;
        if (!result) {
          const interrupted = active.stopped ? new StoreError('MODEL_COMPARISON_STOPPED', '试读已停止，不会自动重发。')
            : request.op === 'startModelComparison' ? new StoreError('MODEL_COMPARISON_INTERRUPTED', '试读中断了，结果不明，不会自动重发。')
            : new StoreError('REVIEW_DIALOGUE_INTERRUPTED', '追问已中断，请核对对话记录。');
          return this.#write(this.#options.failure(request.id, interrupted));
        }
        await this.#write(result);
        await this.#effect(() => this.#options.afterResponse?.(request, result));
      }).catch((error: unknown) => this.#fatal(error)).finally(() => { clearTimeout(timer); this.#finding = null; });
      this.#finding = active;
    });
  }

  /** 停止试读 (#1937): the cancellation a close or the deadline uses, for the one trial named. The read loop answers once it has ended. */
  async #stopTrial({ reviewRunId, findingId }: ReviewFindingIdentity): Promise<void> {
    const active = this.#finding;
    if (active?.request.op !== 'startModelComparison' || active.request.input.reviewRunId !== reviewRunId || active.request.input.findingId !== findingId) return;
    active.stopped = true;
    active.cancellation.abort();
    await active.done;
  }

  async run(): Promise<void> {
    const writerFailure = (error: Error): void => this.#fatal(error);
    this.#options.output.on('error', writerFailure);
    try {
      for await (const frame of readFrames(this.#options.input)) {
        if (this.#closing) break;
        let request: ServiceRequest;
        try { request = decodeRequest(frame); }
        catch (error) {
          await this.#write(this.#options.failure(error instanceof ProtocolError ? error.requestId : 'invalid', error));
          continue;
        }
        if (waitsForFinding(request)) { await this.#startFinding(request); continue; }
        if (request.op === 'testModelServiceConnection') { await this.#startProbe(request); continue; }
        if (request.op === 'shutdown') {
          this.close();
          // Completion can re-enter the effect lane; never await it while holding that lane.
          await Promise.all([this.#probe?.done, this.#finding?.done]);
        }
        if (request.op === 'stopModelComparison') await this.#stopTrial(request.input);
        const response = await this.#effect(() => this.#options.dispatch(request));
        await this.#write(response);
        this.#options.afterResponse?.(request, response);
        if (request.op === 'shutdown') break;
      }
    } catch (error) {
      this.#fatal(error);
    } finally {
      this.close();
      await Promise.all([this.#probe?.done, this.#finding?.done]);
      await this.#effects;
      await this.#writes;
      this.#disposed = true;
      this.#options.output.removeListener('error', writerFailure);
    }
    if (this.#failure !== null) throw this.#failure.error;
  }
}
