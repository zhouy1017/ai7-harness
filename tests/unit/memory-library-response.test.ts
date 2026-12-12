import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceClient } from '../../src/main/service-client.js';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { HouseReviewPreferenceLedger } from '../../src/service/house-review-preference.js';
import { encodeServiceResponse, serviceResponseFrames } from '../../src/service/request-frames.js';
import { oversizedResponsePayloads } from '../../src/service/response-parts.js';
import { ServiceRequestLoop } from '../../src/service/service-request-loop.js';
import { MAX_FRAME_BYTES, SERVICE_PROTOCOL_VERSION, type RecordLearningSupervisionInput, type ServiceReadiness, type ServiceResponse } from '../../src/shared/protocol.js';
import { MAX_PARTED_RESPONSE_BYTES, RESPONSE_PART_BYTES, RESPONSE_PART_OP, type ServiceResponsePart } from '../../src/shared/protocol/response-parts.js';
import { memoryDomainFixture } from '../support/domain/memory-source-projection.js';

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
const LAUNCH = { trustedOperationalScope: 'development-ci', runBudgetCeiling: null, providerCacheRoot: null, validation: null } as const;
const decode = (frame: Buffer) => JSON.parse(frame.subarray(4).toString('utf8')) as ServiceResponse | ServiceResponsePart;
const framed = (value: unknown): Buffer => {
  const payload = Buffer.from(JSON.stringify(value)); const frame = Buffer.alloc(4 + payload.length);
  frame.writeUInt32BE(payload.length); payload.copy(frame, 4); return frame;
};
const outcome = (promise: Promise<unknown>): Promise<unknown> => promise.catch((error: unknown) => (error as { code?: string }).code ?? 'unexpected-error');
const opened = async (child: EventEmitter): Promise<ServiceClient> => {
  childProcess.spawn.mockReturnValue(child);
  return ServiceClient.start(resolve('node'), resolve('service.js'), resolve('data'), LAUNCH);
};

/** The real client and the real request loop, joined by their own frames, over the real memory operations. */
class ServiceProcess extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly frames: Buffer[] = [];
  readonly effects: string[] = [];
  exitCode: number | null = null;
  signalCode: string | null = null;
  readonly kill = vi.fn(() => { this.exitCode = 1; this.emit('exit', 1, null); return true; });
  constructor(operation: (op: string, input: never) => unknown) {
    super();
    void new ServiceRequestLoop({
      input: this.stdin, requestGovernor: new ModelRequestGovernor({ globalCapacity: 1 }),
      output: new Writable({ highWaterMark: 1, write: (frame: Buffer, _encoding, done) => { this.frames.push(frame); this.stdout.write(frame); setImmediate(done); } }),
      probe: () => Promise.reject(new Error('no probe')), probeCompleted: async () => undefined, onFatal: () => undefined,
      dispatch: async (request) => {
        this.effects.push(request.op);
        try {
          return { id: request.id, ok: true, op: request.op, result: request.op === 'ready' ? readiness : operation(request.op, request.input as never) } as ServiceResponse;
        } catch (error) { return { id: request.id, ok: false, error: { code: (error as { code?: string }).code ?? 'FAILED', message: '请求未完成。' } }; }
      },
      failure: (id, error) => ({ id, ok: false, error: { code: (error as { code?: string }).code ?? 'FAILED', message: '请求未完成。' } }),
    }).run();
  }
}

describe('a preference library larger than one frame', () => {
  let fixture: Awaited<ReturnType<typeof memoryDomainFixture>>;
  let service: ServiceProcess;
  let client: ServiceClient;
  // Wide, escaped and astral characters, so a part boundary falls inside all of them.
  const text = (index: number) => `合成偏好${index}："𠀀é\\${'界'.repeat(2_500)}`;
  const addition = (value: string): RecordLearningSupervisionInput => ({ operation: 'create', targets: [], scope: { kind: 'house' },
    categoryId: 'typos-and-usage', text: value, effect: 'guide' });
  beforeEach(async () => {
    fixture = await memoryDomainFixture();
    fixture.seedPreferences(Array.from({ length: 80 }, (_, index) => text(index)));
    service = new ServiceProcess((op, input) => (fixture.subject as unknown as Record<string, (value: never) => unknown>)[op]!(input));
    client = await opened(service);
    service.frames.length = 0; service.effects.length = 0;
  });
  afterEach(() => { service.kill(); fixture.db.close(); vi.clearAllMocks(); });

  it('reads whole through the unchanged frame bound, in the shape the service holds', async () => {
    for (const [received, held] of [[await client.call('inspectGlobalAgent', {}), fixture.subject.inspectGlobalAgent()],
      [await client.call('inspectHouseReviewPreference', {}), fixture.subject.inspectHouseReviewPreference()]] as const) {
      expect(Buffer.byteLength(JSON.stringify(held))).toBeGreaterThan(MAX_FRAME_BYTES);
      expect(received).toEqual(JSON.parse(JSON.stringify(held)));
    }
    expect(service.frames.length).toBeGreaterThan(3);
    expect(service.frames.every((frame) => frame.length <= MAX_FRAME_BYTES + 4)).toBe(true);
    expect(service.effects).toEqual(['inspectGlobalAgent', 'inspectHouseReviewPreference']);
  });

  it('answers a saved rule with the whole library, records it once and lets a request use it', async () => {
    const latest = `最新${'合'.repeat(1_300)}末`;
    const projection = await client.call('recordLearningSupervision', addition(latest));
    expect(service.effects).toEqual(['recordLearningSupervision']);
    expect(projection.items.filter((item) => item.text === latest)).toHaveLength(1);
    expect(projection.directives.filter((directive) => directive.text === latest)).toHaveLength(1);
    const reloaded = new HouseReviewPreferenceLedger(fixture.db).use('ordinary-production', fixture.book.bookId, 'typos-and-usage')!;
    expect(reloaded.lines).toContain(latest);
    const item = projection.items.find((entry) => entry.text === latest)!;
    const corrected = await client.call('recordLearningSupervision', { ...addition(`更正${latest}`), operation: 'correct',
      targets: [{ itemId: item.itemId, revisionId: item.revisionId }] });
    expect(corrected.items.filter((entry) => entry.text.endsWith(latest)).map((entry) => entry.text)).toEqual([`更正${latest}`]);
    // The pin the first answer gave is stale now: refused, and the library keeps the correction.
    expect(await outcome(client.call('recordLearningSupervision', { ...addition('过期'), operation: 'correct',
      targets: [{ itemId: item.itemId, revisionId: item.revisionId }] }))).toBe('LEARNING_SUPERVISION_STALE');
    expect((await client.call('inspectGlobalAgent', {})).items.some((entry) => entry.text === `更正${latest}`)).toBe(true);
  });

  it('refuses one rule too large to send before anything runs, and keeps the library', async () => {
    const before = fixture.subject.inspectGlobalAgent();
    await expect(client.call('recordLearningSupervision', addition('界'.repeat(MAX_FRAME_BYTES / 3))))
      .rejects.toMatchObject({ code: 'SERVICE_REQUEST_TOO_LARGE', message: '内容太长，没有发送，也没有保存。请缩短后重试。' });
    expect(service.effects).toEqual([]);
    expect(await client.call('inspectGlobalAgent', {})).toEqual(JSON.parse(JSON.stringify(before)));
  });
});

describe('the parts of one answer', () => {
  const id: string = randomUUID();
  const library = { items: [{ text: '"界𠀀\n'.repeat(160_000) }] };
  const answer = (op: string, result: unknown, request = id) => ({ id: request, ok: true, op, result }) as unknown as ServiceResponse;

  it('keeps a small answer and every other operation exactly as they were', () => {
    const small = answer('inspectGlobalAgent', { items: [] });
    expect([...serviceResponseFrames(small)]).toEqual([framed(small)]);
    expect(decode(encodeServiceResponse(answer('inspectDialogue', library)))).toMatchObject({ ok: false, error: { code: 'RESPONSE_TOO_LARGE' } });
    expect(decode(encodeServiceResponse(answer('inspectGlobalAgentDialogue', library)))).toMatchObject({ ok: false, error: { code: 'RESPONSE_TOO_LARGE' } });
  });

  it('bounds the whole transfer, and that refusal says a save already made stands', () => {
    const payloads = [...oversizedResponsePayloads(answer('recordLearningSupervision', null) as Extract<ServiceResponse, { ok: true }>,
      Buffer.alloc(MAX_PARTED_RESPONSE_BYTES + 1))];
    expect(payloads).toHaveLength(1);
    expect(JSON.parse(payloads[0]!.toString('utf8'))).toMatchObject({ ok: false, error: { code: 'RESPONSE_TOO_LARGE', message: expect.stringContaining('已经保存') } });
  });

  /** A framed peer that sends exactly the frames a case gives it. */
  class Peer extends EventEmitter {
    readonly stdout = new PassThrough();
    readonly stderr = new PassThrough();
    readonly requests: Array<{ id: string; op: string }> = [];
    exitCode: number | null = null;
    signalCode: string | null = null;
    readonly stdin = new Writable({ write: (frame: Buffer, _encoding, done) => {
      const request = decode(frame) as { id: string; op: string };
      this.requests.push(request);
      if (request.op === 'ready') queueMicrotask(() => this.stdout.write(framed({ ...request, ok: true, result: readiness })));
      done();
    } });
    readonly kill = vi.fn(() => { this.exitCode = 1; this.emit('exit', 1, null); return true; });
  }
  let peer: Peer;
  let client: ServiceClient;
  beforeEach(async () => { vi.useFakeTimers(); peer = new Peer(); client = await opened(peer); peer.requests.length = 0; });
  afterEach(() => { peer.kill(); vi.useRealTimers(); vi.clearAllMocks(); });
  const partsOf = (op = 'inspectGlobalAgent', request = peer.requests[0]!.id) =>
    [...serviceResponseFrames(answer(op, library, request))].map((frame) => decode(frame) as ServiceResponsePart);
  const send = (...values: unknown[]) => { for (const value of values) peer.stdout.write(framed(value)); };
  const changed = (part: ServiceResponsePart, change: Partial<ServiceResponsePart['part']>): ServiceResponsePart => ({ ...part, part: { ...part.part, ...change } });

  it('joins them into the one answer, lets a detached answer pass between them and then serves the next request', async () => {
    const read = client.call('inspectGlobalAgent', {});
    const probe = client.call('testModelServiceConnection', { route: 'opencode-go', modelId: 'deepseek-v4.1-flash' });
    const next = client.call('inspectHouseReviewPreference', {});
    const [first, ...rest] = partsOf();
    send(first, { ...peer.requests[1], ok: true, result: { outcome: 'passed' } }, ...rest, { ...peer.requests[2], ok: true, result: { current: null } });
    expect(await probe).toEqual({ outcome: 'passed' });
    expect(await read).toEqual(library);
    expect(await next).toEqual({ current: null });
  });

  it('is never a success to a client that does not know parts', () => {
    void outcome(client.call('inspectGlobalAgent', {}));
    for (const part of partsOf()) {
      // What the client before parts decides on: a success must name the pending operation.
      expect(part.op).toBe(RESPONSE_PART_OP);
      expect(part.op).not.toBe(peer.requests[0]!.op);
      expect(part).not.toHaveProperty('result');
    }
  });

  it.each<[string, (parts: ServiceResponsePart[]) => unknown[]]>([
    ['reordered', ([first, second]) => [second, first]],
    ['repeated', ([first]) => [first, first]],
    ['missing', ([first, , third]) => [first, third]],
    ['altered', (parts) => parts.map((part, index) => index === 0 ? changed(part, { base64: Buffer.from(part.part.base64, 'base64').fill(32, 100, 103).toString('base64') }) : part)],
    ['shortened', ([first]) => [changed(first!, { base64: first!.part.base64.slice(0, -4) })]],
    ['announced with another digest', ([first, second]) => [first, changed(second!, { sha256: '0'.repeat(64) })]],
    ['announced with another total', ([first, second]) => [first, changed(second!, { totalBytes: second!.part.totalBytes - 1 })]],
    ['announced with an impossible count', ([first]) => [changed(first!, { count: 1_000_000 })]],
    ['announced beyond the transfer bound', ([first]) => [changed(first!, { totalBytes: MAX_PARTED_RESPONSE_BYTES + 1, count: Math.ceil((MAX_PARTED_RESPONSE_BYTES + 1) / RESPONSE_PART_BYTES) })]],
    ['of another request', ([first, second]) => [first, { ...second, id: randomUUID() }]],
    ['of another operation', () => partsOf('recordLearningSupervision')],
    ['joined into another request\'s answer', () => partsOf('inspectGlobalAgent', randomUUID()).map((part) => ({ ...part, id: peer.requests[0]!.id }))],
    ['followed by a plain success', ([first]) => [first, { ...peer.requests[0], ok: true, result: { items: [] } }]],
  ])('refuses an answer whose parts are %s', async (_case, altered) => {
    const read = outcome(client.call('inspectGlobalAgent', {}));
    send(...altered(partsOf()));
    expect(await read).toBe('SERVICE_PROTOCOL_FAILED');
    expect(peer.kill).toHaveBeenCalledTimes(1);
  });

  it('refuses parts for an operation that never has them', async () => {
    const read = outcome(client.call('inspectDialogue', { bookId: id, dialogueId: id, afterFragment: 0 }));
    send(...partsOf('inspectGlobalAgent').map((part) => changed(part, { op: 'inspectDialogue' })));
    expect(await read).toBe('SERVICE_PROTOCOL_FAILED');
  });

  it('keeps the request\'s own deadline, which a part does not renew', async () => {
    const read = outcome(client.call('inspectGlobalAgent', {}));
    await vi.advanceTimersByTimeAsync(29_000);
    send(partsOf()[0]);
    await vi.advanceTimersByTimeAsync(999);
    expect(peer.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await read).toBe('SERVICE_TIMEOUT');
  });

  it('settles the request when the service stops between parts', async () => {
    const read = outcome(client.call('inspectGlobalAgent', {}));
    send(partsOf()[0]);
    peer.emit('exit', 1, null);
    expect(await read).toBe('SERVICE_STOPPED');
  });
});

describe('the writer of one answer in parts', () => {
  const request = (op: string) => framed({ id: randomUUID(), op, input: {} });
  function running(write: (index: number, done: (error?: Error) => void) => void) {
    const input = new PassThrough(); const sent: string[] = []; const effects: string[] = [];
    const loop = new ServiceRequestLoop({
      input, requestGovernor: new ModelRequestGovernor({ globalCapacity: 1 }),
      output: new Writable({ highWaterMark: 1, write: (frame: Buffer, _encoding, done) => { sent.push((decode(frame) as { op: string }).op); write(sent.length, done); } }),
      probe: () => Promise.reject(new Error('no probe')), probeCompleted: async () => undefined, onFatal: () => undefined,
      dispatch: async ({ id, op }) => { effects.push(op); return { id, ok: true, op, result: op === 'shutdown' ? {} : '界'.repeat(400_000) } as unknown as ServiceResponse; },
      failure: (id) => ({ id, ok: false, error: { code: 'FAILED', message: '请求未完成。' } }),
    });
    return { input, sent, effects, done: loop.run() };
  }

  it('waits for each part to drain, finishes the answer and only then runs the shutdown behind it', async () => {
    let release!: () => void;
    const { input, sent, effects, done } = running((index, finish) => { if (index === 1) release = finish; else finish(); });
    input.write(Buffer.concat([request('inspectGlobalAgent'), request('shutdown')]));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await new Promise((settled) => setTimeout(settled, 5));
    expect(sent).toEqual([RESPONSE_PART_OP]); expect(effects).toEqual(['inspectGlobalAgent']);
    release(); await done;
    expect(sent).toEqual([RESPONSE_PART_OP, RESPONSE_PART_OP, RESPONSE_PART_OP, RESPONSE_PART_OP, 'shutdown']);
    expect(effects).toEqual(['inspectGlobalAgent', 'shutdown']);
  });

  it('stops at a failed part after the effect, sends no later part and never runs the effect again', async () => {
    const { input, sent, effects, done } = running((index, finish) => finish(index === 2 ? new Error('synthetic write failure') : undefined));
    input.write(Buffer.concat([request('inspectGlobalAgent'), request('inspectGlobalAgent')]));
    await expect(done).rejects.toThrow('synthetic write failure');
    expect(sent).toHaveLength(2); expect(effects).toEqual(['inspectGlobalAgent']);
  });
});
