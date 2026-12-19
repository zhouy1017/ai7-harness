import { randomUUID } from 'node:crypto';
import { sanitizeCrashRecord } from '../../src/main/diagnostics.js';
import { ServiceRequestLoop } from '../../src/service/service-request-loop.js';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import type { ServiceResponse } from '../../src/shared/protocol.js';
import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceClient } from '../../src/main/service-client.js';
import { SERVICE_PROTOCOL_VERSION, type ServiceReadiness } from '../../src/shared/protocol.js';

const childProcess = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: childProcess.spawn }));

const readiness: ServiceReadiness = {
  protocolVersion: SERVICE_PROTOCOL_VERSION, state: 'ready',
  runtime: { electron: '43.4.1', node: '24.18.1', modules: '148' },
  harness: { state: 'mounted-dormant', executionReady: false, providerFree: true,
    services: 6, serviceSet: ['agents', 'sessions', 'llm', 'systemPrompt', 'tools', 'agentLoop'],
    configuredAgents: 0, agents: 0, sessions: 0, providers: 0, configurableProviders: 0,
    tools: 0, assembledTools: 0, renderedPrompt: '', renderedRuntimeContext: '' },
};

/** A framed peer with explicit responses: the real client owns ordering, deadlines and faults. */
class Peer extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly input = new PassThrough();
  readonly requests: Array<{ id: string; op: string }> = [];
  exitCode: number | null = null;
  signalCode: string | null = null;
  readonly stdin = new Writable({ write: (frame: Buffer, _encoding, done) => {
    const request = JSON.parse(frame.subarray(4).toString('utf8')) as { id: string; op: string };
    this.requests.push(request);
    if (request.op === 'ready') queueMicrotask(() => this.reply(request, readiness));
    else this.input.write(frame);
    done();
  } });
  readonly kill = vi.fn(() => { this.exitCode = 1; this.emit('exit', 1, null); return true; });

  reply(request: { id: string; op: string }, result: unknown): void {
    this.send({ ...request, ok: true, result });
  }
  send(response: unknown): void {
    const payload = Buffer.from(JSON.stringify(response));
    const frame = Buffer.alloc(4 + payload.length);
    frame.writeUInt32BE(payload.length);
    payload.copy(frame, 4);
    this.stdout.write(frame);
  }
}

function outcome(promise: Promise<unknown>): Promise<unknown> {
  return promise.catch((error: unknown) => error instanceof Error && 'code' in error ? error.code : 'unexpected-error');
}

describe('serial service request execution deadlines', () => {
  let peer: Peer;
  let client: ServiceClient;
  beforeEach(async () => {
    vi.useFakeTimers();
    peer = new Peer();
    childProcess.spawn.mockReturnValue(peer);
    client = await ServiceClient.start(resolve('node'), resolve('service.js'), resolve('data'),
      { trustedOperationalScope: 'development-ci', runBudgetCeiling: null, providerCacheRoot: null, validation: null });
    peer.requests.length = 0;
  });
  afterEach(() => { peer.kill(); vi.useRealTimers(); vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  it.each(['review', 'evaluation', 'marks'] as const)('keeps the first %s timeout distinct from the process kill, even with queued reads', async (first) => {
    const notice = vi.fn();
    client.onUnexpectedExit(notice);
    const requests = {
      review: () => client.call('inspectReviewWorkspace', { bookId: 'private', reviewRunId: 'old' }),
      evaluation: () => client.call('inspectEvaluation', { bookId: 'private', recordId: null }),
      marks: () => client.call('getEditorialMarkCard', { manuscriptId: 'private', branchId: 'other', markId: 'private' }),
    };
    const pending = [outcome(requests[first]()), ...Object.values(requests).map(send => outcome(send()))];
    await vi.runAllTimersAsync();
    expect(await Promise.all(pending)).toEqual(['SERVICE_TIMEOUT', ...Array<string>(3).fill('SERVICE_PROTOCOL_FAILED')]);
    expect(notice).toHaveBeenCalledTimes(1);
    const detail = notice.mock.calls[0]![0];
    expect(detail).toEqual({ reason: 'service-timeout-' + first, exitCode: null });
    expect(sanitizeCrashRecord({ kind: 'service-exit', ...detail }).reason).toBe(detail.reason);
    expect(sanitizeCrashRecord({ kind: 'service-exit', reason: 'service-timeout-private' }).reason).toBe('<redacted>');
  });

  it('keeps the exit code for a real process exit even before the listener attaches', () => {
    peer.emit('exit', 17, null);
    const notice = vi.fn();
    client.onUnexpectedExit(notice);
    expect(notice).toHaveBeenCalledWith({ reason: 'service-process-exit', exitCode: 17 });
  });

  it.each(['pipe', 'frame', 'order'] as const)('identifies a %s failure without recording the payload', (source) => {
    const notice = vi.fn();
    client.onUnexpectedExit(notice);
    if (source === 'pipe') peer.stdout.emit('error', new Error('private'));
    if (source === 'frame') peer.stdout.write(Buffer.alloc(4));
    if (source === 'order') peer.send({ id: 'private', ok: true, op: 'listBooks', result: {} });
    peer.emit('exit', 7, null);
    expect(notice).toHaveBeenCalledTimes(1);
    expect(notice).toHaveBeenCalledWith({ reason: 'service-' + source, exitCode: null });
  });

  it('keeps the service available through a confirmed formatting request and bounds a stalled one', async () => {
    const input = { documentId: 'synthetic', path: 'synthetic', formatConfirmed: true as const };
    const slow = client.call('previewReviewGuidelineVersion', input);
    await vi.advanceTimersByTimeAsync(600_001);
    expect(peer.kill).not.toHaveBeenCalled();
    peer.reply(peer.requests[0]!, {});
    await slow;
    const stalled = outcome(client.call('previewReviewGuidelineVersion', input));
    await vi.runAllTimersAsync();
    expect(await stalled).toBe('SERVICE_TIMEOUT');
    expect(peer.kill).toHaveBeenCalled();
  });

  const question = { reviewRunId: randomUUID(), findingId: 'fnd_' + 'a'.repeat(24),
    clientCommandId: randomUUID(), question: '合成问题', basedOnRevisionId: null };

  function autosave() {
    const blockId = 'blk_' + 'a'.repeat(24);
    return client.call('flushJournalEdit', { clientEditId: randomUUID(), manuscriptId: randomUUID(),
      branchId: randomUUID(), baseRevisionId: randomUUID(), blockId, windowStartBlockId: blockId,
      baseBlockDigest: 'a'.repeat(64), expectedJournalSequence: 1, fromGrapheme: 0, toGrapheme: 0, insertText: '合成' });
  }

  // 换模型试读 (#1937) waits in the one lane a follow-up waits in, past the ordinary deadline, and neither holds a save.
  const trial = () => ({ reviewRunId: randomUUID(), findingId: 'rvf_' + 'a'.repeat(24), clientCommandId: randomUUID(), executionConfig: { modelConnectionId: 'connection', modelId: 'model' }, receipt: 'a'.repeat(64) });
  it.each(['followUpReviewFinding', 'startModelComparison'] as const)('lets journal and inspection pass a slow %s and rejects a competing send', async (slowOperation) => {
    const answer = Promise.withResolvers<void>();
    const events: string[] = [];
    const governor = new ModelRequestGovernor();
    const loop = new ServiceRequestLoop({
      input: peer.input, output: peer.stdout, requestGovernor: governor,
      probe: async () => { throw Error(); }, probeCompleted: async () => {}, onFatal: () => peer.kill(),
      failure: id => ({ id, ok: false, error: { code: 'BUSY', message: 'busy' } }),
      dispatch: async ({ id, op }) => {
        events.push(op);
        if (op === slowOperation) await answer.promise;
        return { id, op, ok: true, result: op } as unknown as ServiceResponse;
      },
    });
    const running = loop.run();
    try {
      const slow = outcome(slowOperation === 'followUpReviewFinding' ? client.call(slowOperation, question) : client.call(slowOperation, trial()));
      const duplicate = outcome(slowOperation === 'followUpReviewFinding' ? client.call('startModelComparison', trial()) : client.call('followUpReviewFinding', question));
      const save = outcome(autosave());
      const read = outcome(client.call('inspectReviewFindingDialogue', question));
      await vi.advanceTimersByTimeAsync(31_000);
      expect(events).toEqual([slowOperation, 'flushJournalEdit', 'inspectReviewFindingDialogue']);
      expect(await Promise.all([duplicate, save, read])).toEqual(['BUSY', 'flushJournalEdit', 'inspectReviewFindingDialogue']);
      answer.resolve();
      expect(await slow).toBe(slowOperation);
      expect(peer.kill).not.toHaveBeenCalled();
    } finally { answer.resolve(); peer.input.end(); await running; governor.close(); }
  });

  it('keeps independent deadlines for finding and ordinary calls', async () => {
    const finding = outcome(client.call('followUpReviewFinding', question));
    await vi.advanceTimersByTimeAsync(31_000);
    const read = outcome(client.call('inspectReviewFindingDialogue', question));
    await vi.advanceTimersByTimeAsync(30_001);
    expect(await read).toBe('SERVICE_TIMEOUT');
    expect(await finding).toBe('SERVICE_PROTOCOL_FAILED');
  });

  it('expires only the model wait, fences a late sender and admits a fresh finding', async () => {
    const late = Promise.withResolvers<void>();
    const fenced = Promise.withResolvers<void>();
    const governor = new ModelRequestGovernor();
    const writes: string[] = [];
    let calls = 0;
    const loop = new ServiceRequestLoop({
      input: peer.input, output: peer.stdout, requestGovernor: governor,
      probe: async () => { throw Error(); }, probeCompleted: async () => {}, onFatal: () => peer.kill(),
      failure: (id, error) => ({ id, ok: false, error: { code: (error as { code: string }).code, message: 'interrupted' } }),
      dispatch: async ({ id, op }, finding) => {
        if (finding) {
          if (++calls === 1) {
            await late.promise;
            expect(finding.signal.aborted).toBe(true);
            expect(() => finding.beforeSend()).toThrow();
            await expect(finding.settle(() => writes.push('obsolete'))).rejects.toThrow();
            fenced.resolve();
          } else {
            finding.beforeSend();
            await finding.settle(() => writes.push('fresh'));
          }
        }
        return { id, op, ok: true, result: op } as unknown as ServiceResponse;
      },
    });
    const running = loop.run();
    try {
      const expired = outcome(client.call('followUpReviewFinding', question));
      await vi.advanceTimersByTimeAsync(601_000);
      expect(await expired).toBe('REVIEW_DIALOGUE_INTERRUPTED');
      await autosave();
      await client.call('inspectReviewFindingDialogue', question);
      await client.call('followUpReviewFinding', { ...question, clientCommandId: randomUUID() });
      late.resolve();
      await fenced.promise;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(writes).toEqual(['fresh']);
      expect(peer.kill).not.toHaveBeenCalled();
    } finally { late.resolve(); peer.input.end(); await running; governor.close(); }
  });

  it('allows ordered finding settlement to wait behind one healthy long effect', async () => {
    const finding = outcome(client.call('followUpReviewFinding', question));
    await vi.advanceTimersByTimeAsync(590_000);
    const ready = outcome(client.call('getStartup', {}));
    await vi.advanceTimersByTimeAsync(120_000);
    peer.reply(peer.requests[1]!, 'ready');
    peer.reply(peer.requests[0]!, 'settled');
    expect(await Promise.all([finding, ready])).toEqual(['settled', 'ready']);
    expect(peer.kill).not.toHaveBeenCalled();
  });

  it('faults a silent channel after the service cancellation grace', async () => {
    const pending = outcome(client.call('followUpReviewFinding', question));
    await vi.runAllTimersAsync();
    expect(await pending).toBe('SERVICE_TIMEOUT');
    expect(peer.kill).toHaveBeenCalledOnce();
  });

  it('rejects a wrong operation even on the detached finding id', async () => {
    const pending = outcome(client.call('followUpReviewFinding', question));
    peer.reply({ ...peer.requests[0]!, op: 'inspectReviewFindingDialogue' }, {});
    expect(await pending).toBe('SERVICE_RESPONSE_INVALID');
    expect(peer.kill).toHaveBeenCalledOnce();
  });

  function closeMarkers(): string[] {
    vi.stubEnv('AI7_E2E_JOURNEY', 'J-01');
    const lines: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((line) => { lines.push(String(line).trimEnd()); return true; });
    return lines;
  }

  it('traces the real shutdown answer then exit without forcing or changing ordering (#1004)', async () => {
    const lines = closeMarkers();
    const stopped = client.stop();
    expect(peer.requests.map((request) => request.op)).toEqual(['shutdown']);
    expect(lines).toEqual(['AI7_CLOSE/service-stop-entry', 'AI7_CLOSE/service-shutdown-request']);
    peer.reply(peer.requests[0]!, {});
    await vi.advanceTimersByTimeAsync(0);
    expect(lines).toEqual([
      'AI7_CLOSE/service-stop-entry', 'AI7_CLOSE/service-shutdown-request',
      'AI7_CLOSE/service-shutdown-answer', 'AI7_CLOSE/service-input-ended',
    ]);
    expect(peer.stdin.writableEnded).toBe(true);
    peer.exitCode = 0;
    peer.emit('exit', 0, null);
    await stopped;
    expect(lines.slice(-2)).toEqual(['AI7_CLOSE/service-exited', 'AI7_CLOSE/service-stop-complete']);
    expect(peer.kill).not.toHaveBeenCalled();
    await client.stop();
    expect(lines.slice(-2)).toEqual(['AI7_CLOSE/service-stop-entry', 'AI7_CLOSE/service-already-stopped']);
  });

  it('traces a service that exited during its shutdown request as a completed stop without forcing it (#1004)', async () => {
    const lines = closeMarkers();
    const stopped = client.stop();
    expect(lines).toEqual(['AI7_CLOSE/service-stop-entry', 'AI7_CLOSE/service-shutdown-request']);
    peer.exitCode = 0;
    peer.emit('exit', 0, null);
    await stopped;
    expect(lines.slice(-3)).toEqual([
      'AI7_CLOSE/service-input-ended', 'AI7_CLOSE/service-exited', 'AI7_CLOSE/service-stop-complete',
    ]);
    expect(lines).not.toContain('AI7_CLOSE/service-force');
    expect(peer.kill).not.toHaveBeenCalled();
  });

  it('traces a shutdown refusal and the unchanged five-second force fallback (#1004)', async () => {
    const lines = closeMarkers();
    const stopped = client.stop();
    peer.send({ id: peer.requests[0]!.id, ok: false, error: { code: 'TEST_REFUSAL', message: 'private error' } });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(peer.kill).not.toHaveBeenCalled();
    expect(lines).toContain('AI7_CLOSE/service-shutdown-failed');
    expect(lines).not.toContain('AI7_CLOSE/service-shutdown-answer');
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    expect(peer.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
    expect(lines.slice(-3)).toEqual([
      'AI7_CLOSE/service-force', 'AI7_CLOSE/service-exited', 'AI7_CLOSE/service-stop-complete',
    ]);
    expect(lines.join('\n')).not.toContain('private');
  });

  it('keeps the 30-second shutdown request deadline and names its failed answer (#1004)', async () => {
    const lines = closeMarkers();
    const stopped = client.stop();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(lines).toEqual(['AI7_CLOSE/service-stop-entry', 'AI7_CLOSE/service-shutdown-request']);
    expect(peer.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    expect(peer.kill).toHaveBeenCalledTimes(1);
    expect(lines.slice(-4)).toEqual([
      'AI7_CLOSE/service-shutdown-failed', 'AI7_CLOSE/service-input-ended', 'AI7_CLOSE/service-exited',
      'AI7_CLOSE/service-stop-complete',
    ]);
  });

  it('keeps failure after both existing five-second exit bounds (#1004)', async () => {
    const lines = closeMarkers();
    peer.kill.mockImplementation(() => true);
    const stopped = outcome(client.stop());
    peer.reply(peer.requests[0]!, {});
    await vi.advanceTimersByTimeAsync(9_999);
    expect(lines).toContain('AI7_CLOSE/service-force');
    expect(lines).not.toContain('AI7_CLOSE/service-stop-timeout');
    await vi.advanceTimersByTimeAsync(1);
    await expect(stopped).resolves.toBe('SERVICE_STOP_TIMEOUT');
    expect(lines.at(-1)).toBe('AI7_CLOSE/service-stop-timeout');
    expect(lines).not.toContain('AI7_CLOSE/service-stop-complete');
  });

  it('does not kill a long operation for a normal read waiting behind it', async () => {
    const long = outcome(client.call('getStartup', {}));
    const read = outcome(client.call('inspectGlobalAttention', {}));
    await vi.advanceTimersByTimeAsync(35_000);
    expect(peer.kill).not.toHaveBeenCalled();
    peer.reply(peer.requests[0]!, { state: 'none' });
    await expect(long).resolves.toEqual({ state: 'none' });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(peer.kill).not.toHaveBeenCalled();
    peer.reply(peer.requests[1]!, { groups: [], running: false });
    await expect(read).resolves.toEqual({ groups: [], running: false });
  });

  it('starts the normal deadline when the preceding long response arrives', async () => {
    const long = outcome(client.call('getStartup', {}));
    const read = outcome(client.call('inspectGlobalAttention', {}));
    await vi.advanceTimersByTimeAsync(35_000);
    peer.reply(peer.requests[0]!, { state: 'none' });
    await long;
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(read).resolves.toBe('SERVICE_TIMEOUT');
    expect(peer.kill).toHaveBeenCalledTimes(1);
  });

  it('keeps the active long deadline and rejects waiting callers on its timeout', async () => {
    const long = outcome(client.call('getStartup', {}));
    const read = outcome(client.call('inspectGlobalAttention', {}));
    await vi.advanceTimersByTimeAsync(600_000);
    await expect(long).resolves.toBe('SERVICE_TIMEOUT');
    await expect(read).resolves.toBe('SERVICE_PROTOCOL_FAILED');
    expect(peer.kill).toHaveBeenCalledTimes(1);
  });

  it('rejects active and waiting callers immediately on service exit', async () => {
    const long = outcome(client.call('getStartup', {}));
    const read = outcome(client.call('inspectGlobalAttention', {}));
    peer.emit('exit', 1, null);
    await expect(long).resolves.toBe('SERVICE_STOPPED');
    await expect(read).resolves.toBe('SERVICE_STOPPED');
    await vi.advanceTimersByTimeAsync(600_000);
    expect(peer.kill).not.toHaveBeenCalled();
  });

  it('advances the deadline after a completed service refusal', async () => {
    const long = outcome(client.call('getStartup', {}));
    const read = outcome(client.call('inspectGlobalAttention', {}));
    await vi.advanceTimersByTimeAsync(35_000);
    peer.send({ id: peer.requests[0]!.id, ok: false, error: { code: 'TEST_REFUSAL', message: 'refused' } });
    await expect(long).resolves.toBe('TEST_REFUSAL');
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(read).resolves.toBe('SERVICE_TIMEOUT');
  });

  it('faults an out-of-order response rather than starting an inconsistent deadline', async () => {
    const long = outcome(client.call('getStartup', {}));
    const read = outcome(client.call('inspectGlobalAttention', {}));
    peer.reply(peer.requests[1]!, { groups: [], running: false });
    await expect(long).resolves.toBe('SERVICE_PROTOCOL_FAILED');
    await expect(read).resolves.toBe('SERVICE_PROTOCOL_FAILED');
    expect(peer.kill).toHaveBeenCalledTimes(1);
  });

  it('clears waiting deadlines after a transport failure', async () => {
    const long = outcome(client.call('getStartup', {}));
    const read = outcome(client.call('inspectGlobalAttention', {}));
    peer.stdout.emit('error', new Error('test transport failure'));
    await expect(long).resolves.toBe('SERVICE_PROTOCOL_FAILED');
    await expect(read).resolves.toBe('SERVICE_PROTOCOL_FAILED');
    await vi.advanceTimersByTimeAsync(600_000);
    expect(peer.kill).toHaveBeenCalledTimes(1);
  });

  it('admits everything an opening manuscript asks for while the service has answered none of it (#1982)', async () => {
    // The reads seen waiting together as a slow computer opened a manuscript, then its cards (four at a time) and the editor's own step.
    const opening = ['getModelServiceStoredState', 'inspectProductionDocuments', 'inspectWritingTask', 'inspectGlobalAttention', 'inspectTaskOverview',
      'getManuscriptRail', 'inspectBookTasks', 'inspectBookSeries', 'getOutline', 'inspectAiEditLocks', 'recordManuscriptEntryPosition',
      'inspectReturnedReview', 'inspectReviewWorkspace', 'listAgreedPlaces', 'inspectProposalWorkspace',
      ...Array.from({ length: 4 }, () => 'getEditorialMarkCard'), 'getManuscriptWindowAt'];
    const asked = opening.map((operation) => outcome(client.call(operation as 'getStartup', {})));
    expect(peer.requests).toHaveLength(opening.length);
    peer.emit('exit', 1, null);
    expect(await Promise.all(asked)).toEqual(opening.map(() => 'SERVICE_STOPPED'));
  });

  it('keeps the thirty-two-request admission bound', async () => {
    const admitted = Array.from({ length: 32 }, () => outcome(client.call('getStartup', {})));
    await expect(outcome(client.call('getStartup', {}))).resolves.toBe('SERVICE_UNAVAILABLE');
    expect(peer.requests).toHaveLength(32);
    peer.emit('exit', 1, null);
    await Promise.all(admitted);
  });

  it('lets M and then cancellation C finish after more than30 seconds while P still waits', async () => {
    const probe = outcome(client.call('testModelServiceConnection', { route: 'opencode-go', modelId: 'deepseek-v4.1-flash' }));
    await vi.advanceTimersByTimeAsync(35_000);
    expect(peer.kill).not.toHaveBeenCalled();
    const mutation = outcome(client.call('selectFastRoleModel', { route: 'opencode-go', modelId: 'deepseek-v4.1-flash' }));
    peer.reply(peer.requests[1]!, undefined);
    await expect(mutation).resolves.toBeUndefined();
    const cancellation = outcome(client.call('cancelBaselineAnalysisRun', {
      bookId: '11111111-1111-4111-8111-111111111111', taskIntentId: '22222222-2222-4222-8222-222222222222',
    }));
    peer.reply(peer.requests[2]!, { state: 'cancelled' });
    await expect(cancellation).resolves.toEqual({ state: 'cancelled' });
    await vi.advanceTimersByTimeAsync(180_000);
    expect(peer.kill).not.toHaveBeenCalled();
    peer.reply(peer.requests[0]!, { outcome: 'passed' });
    await expect(probe).resolves.toEqual({ outcome: 'passed' });
  });

  it('accepts the probe response ahead of an earlier ordinary request without changing its deadline', async () => {
    const ordinary = outcome(client.call('getStartup', {}));
    const probe = outcome(client.call('testModelServiceConnection', { route: 'opencode-go', modelId: 'deepseek-v4.1-flash' }));
    peer.reply(peer.requests[1]!, { outcome: 'passed' });
    await expect(probe).resolves.toEqual({ outcome: 'passed' });
    await vi.advanceTimersByTimeAsync(35_000);
    expect(peer.kill).not.toHaveBeenCalled();
    peer.reply(peer.requests[0]!, { state: 'none' });
    await ordinary;
  });

  it('classifies a probe failure by its pending entry and keeps ordinary FIFO refusals', async () => {
    const probe = outcome(client.call('testModelServiceConnection', { route: 'opencode-go', modelId: 'deepseek-v4.1-flash' }));
    const first = outcome(client.call('getStartup', {}));
    const second = outcome(client.call('inspectGlobalAttention', {}));
    // An untrusted operation field on a failure cannot turn an ordinary response into a probe.
    peer.send({ id: peer.requests[2]!.id, ok: false, op: 'testModelServiceConnection', error: { code: 'FAKE_BUSY', message: 'refused' } });
    await expect(first).resolves.toBe('SERVICE_PROTOCOL_FAILED');
    await expect(second).resolves.toBe('SERVICE_PROTOCOL_FAILED');
    await expect(probe).resolves.toBe('SERVICE_PROTOCOL_FAILED');
    expect(peer.kill).toHaveBeenCalledTimes(1);
  });

  it('allows an untagged failed probe independently while ordinary requests stay pending', async () => {
    const ordinary = outcome(client.call('getStartup', {}));
    const probe = outcome(client.call('testModelServiceConnection', { route: 'opencode-go', modelId: 'deepseek-v4.1-flash' }));
    peer.send({ id: peer.requests[1]!.id, ok: false, error: { code: 'MODEL_CONNECTION_TEST_BUSY', message: 'busy' } });
    await expect(probe).resolves.toBe('MODEL_CONNECTION_TEST_BUSY');
    expect(peer.kill).not.toHaveBeenCalled();
    peer.reply(peer.requests[0]!, { state: 'none' });
    await ordinary;
  });

  it.each(['unknown', 'duplicate', 'mismatch'] as const)('still faults a%s probe response', async (kind) => {
    const probe = outcome(client.call('testModelServiceConnection', { route: 'opencode-go', modelId: 'deepseek-v4.1-flash' }));
    const request = peer.requests[0]!;
    if (kind === 'duplicate') { peer.reply(request, { outcome: 'passed' }); await probe; }
    const ordinary = outcome(client.call('getStartup', {}));
    peer.send({ id: kind === 'unknown' ? 'unknown-probe-id' : request.id, ok: true,
      op: kind === 'mismatch' ? 'getStartup' : 'testModelServiceConnection', result: { outcome: 'passed' } });
    await expect(ordinary).resolves.toBe('SERVICE_PROTOCOL_FAILED');
    if (kind !== 'duplicate') await expect(probe).resolves.toBe(kind === 'mismatch' ? 'SERVICE_RESPONSE_INVALID' : 'SERVICE_PROTOCOL_FAILED');
    expect(peer.kill).toHaveBeenCalledTimes(1);
  });

  it('keeps an ordinary watchdog active while a probe has no Main elapsed watchdog', async () => {
    const probe = outcome(client.call('testModelServiceConnection', { route: 'opencode-go', modelId: 'deepseek-v4.1-flash' }));
    const ordinary = outcome(client.call('inspectGlobalAttention', {}));
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(ordinary).resolves.toBe('SERVICE_TIMEOUT');
    await expect(probe).resolves.toBe('SERVICE_PROTOCOL_FAILED');
    expect(peer.kill).toHaveBeenCalledTimes(1);
  });

  it('keeps the shutdown watchdog with an earlier pending probe', async () => {
    const probe = outcome(client.call('testModelServiceConnection', { route: 'opencode-go', modelId: 'deepseek-v4.1-flash' }));
    const stopped = client.stop();
    await vi.advanceTimersByTimeAsync(30_000);
    await stopped;
    await expect(probe).resolves.toBe('SERVICE_PROTOCOL_FAILED');
    expect(peer.kill).toHaveBeenCalledTimes(1);
  });

  it('includes a pending probe in the existing thirty-two-request memory bound and rejects all on exit', async () => {
    const probe = outcome(client.call('testModelServiceConnection', { route: 'opencode-go', modelId: 'deepseek-v4.1-flash' }));
    const ordinary = Array.from({ length: 31 }, () => outcome(client.call('getStartup', {})));
    await expect(outcome(client.call('getStartup', {}))).resolves.toBe('SERVICE_UNAVAILABLE');
    expect(peer.requests).toHaveLength(32);
    peer.emit('exit', 1, null);
    await expect(probe).resolves.toBe('SERVICE_STOPPED');
    expect(await Promise.all(ordinary)).toEqual(Array(31).fill('SERVICE_STOPPED'));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(peer.kill).not.toHaveBeenCalled();
  });
});
