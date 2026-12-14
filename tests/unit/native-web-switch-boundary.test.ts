import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>());
vi.mock('electron', () => ({ ipcMain: { on: () => undefined, handle: (key: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(key, handler) } }));
import { registerReviewHandlers } from '../../src/main/review-handlers.js';
import { ServiceCallError } from '../../src/main/service-client.js';
import { decodeRequest, ProtocolError } from '../../src/service/request-frames.js';
import { IPC_CHANNELS } from '../../src/shared/protocol.js';

// #1771 W3: what may cross the wire for a switch, and that the window's own route names the Book, never the renderer.

const BOOK = randomUUID(), OTHER = randomUUID(), runRecordId = randomUUID();
const PRESS = { runRecordId, ability: 'search', digest: 'a'.repeat(64), clientCommandId: randomUUID() };
const decode = (op: string, input: unknown) => decodeRequest(new TextEncoder().encode(JSON.stringify({ id: randomUUID(), op, input }))).input;
const refused = (op: string, input: unknown): void => { expect(() => decode(op, input), JSON.stringify(input)).toThrow(ProtocolError); };

it('reads one Run from one step on and takes nothing beside it', () => {
  for (const input of [{ bookId: BOOK, runRecordId }, { bookId: BOOK, runRecordId, fromStep: 3 }]) expect(decode('inspectNativeWebSwitch', input)).toEqual(input);
  for (const bad of [{ runRecordId }, { bookId: BOOK, runRecordId: 'x' }, { bookId: BOOK, runRecordId, fromStep: -1 }, { bookId: BOOK, runRecordId, fromStep: 1.5 },
    { bookId: BOOK, runRecordId, query: 'x' }]) refused('inspectNativeWebSwitch', bad);
});

it('takes a press of one ability against one digest, and no destination, address or plan from the renderer', () => {
  const press = { ...PRESS, bookId: BOOK };
  expect(decode('switchFailedNativeWeb', press)).toEqual(press);
  for (const bad of [{ ...press, ability: 'both' }, { ...press, digest: 'A'.repeat(64) }, { ...press, digest: 'a'.repeat(63) }, { ...press, clientCommandId: '1' },
    { ...press, backendId: 'search-tinyfish' }, { ...press, url: 'https://museum.example.org/' }, { ...press, launch: {} }]) refused('switchFailedNativeWeb', bad);
});

it('takes no switch on an ordinary launch or preview', () => {
  const nativeWebSwitch = { runRecordId, kind: 'factual-review', abilities: ['search'] }, clientCommandId = randomUUID();
  const review = { categoryIds: ['typos-and-usage'], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, clientCommandId };
  const writing = { typeId: 'promotion-article', audience: '读者', channel: '本社', requirements: null, clientCommandId };
  for (const [operation, input] of [['launchReviewRun', review], ['launchWritingTask', writing], ['launchInitialEvaluation', { clientCommandId }]] as const) {
    expect(decode(operation, { ...input, bookId: BOOK })).toMatchObject({ bookId: BOOK });
    refused(operation, { ...input, bookId: BOOK, nativeWebSwitch });
    refused('previewTaskLaunch', { bookId: BOOK, launch: { operation, input: { ...input, nativeWebSwitch } } });
  }
});

function setup(route: { kind: 'book'; bookId: string } | { kind: 'library' } = { kind: 'book', bookId: BOOK }) {
  const owned = { route, routeGeneration: 3, routeRequestSequence: 7 };
  const requireGeneration = (_owned: unknown, generation: number): void => { if (owned.routeGeneration !== generation) throw new ServiceCallError('AI7_SERVICE_ROUTE_INVALID', '窗口已离开这本书。'); };
  const call = vi.fn(async (operation: string, input: { bookId: string; runRecordId: string }): Promise<Record<string, unknown>> =>
    operation === 'inspectNativeWebSwitch' ? { bookId: input.bookId, runRecordId: input.runRecordId, offers: [], report: null } : { outcome: 'stale' });
  registerReviewHandlers({ requireSender: () => owned, requireAuthority: () => undefined, serializeEffect: (effect: () => Promise<unknown>) => effect(),
    requireCurrentBookRoute: () => { if (owned.route.kind !== 'book') throw new ServiceCallError('AI7_EDITOR_ROUTE_INVALID', '当前没有打开图书。'); return owned.route; },
    requireCurrentRouteGeneration: requireGeneration, requireCurrentRouteReadEpoch: requireGeneration, service: { call } } as unknown as Parameters<typeof registerReviewHandlers>[0]);
  const invoke = (channel: 'inspectNativeWebSwitch' | 'switchFailedNativeWeb', input: unknown) => handlers.get(IPC_CHANNELS[channel])!({}, input) as Promise<{ ok: boolean }>;
  return { owned, call, invoke };
}
beforeEach(() => handlers.clear());

it('names the Book of the window\'s route, whatever Book the renderer names', async () => {
  const { call, invoke } = setup();
  expect((await invoke('inspectNativeWebSwitch', { runRecordId, bookId: OTHER })).ok).toBe(true);
  expect((await invoke('switchFailedNativeWeb', { ...PRESS, bookId: OTHER })).ok).toBe(true);
  expect(call.mock.calls).toEqual([['inspectNativeWebSwitch', { runRecordId, bookId: BOOK }], ['switchFailedNativeWeb', { ...PRESS, bookId: BOOK }]]);
});

it('asks nothing for a window without a Book and shows nothing to one that left it', async () => {
  const library = setup({ kind: 'library' });
  for (const [channel, input] of [['inspectNativeWebSwitch', { runRecordId }], ['switchFailedNativeWeb', PRESS]] as const) {
    expect((await library.invoke(channel, input)).ok).toBe(false);
    expect(library.call).not.toHaveBeenCalled();
  }
  handlers.clear();
  const left = setup();
  left.call.mockImplementation(async (_operation, input) => { left.owned.routeGeneration += 1; return { bookId: input.bookId, runRecordId: input.runRecordId, offers: [], report: null }; });
  for (const [channel, input] of [['inspectNativeWebSwitch', { runRecordId }], ['switchFailedNativeWeb', PRESS]] as const) expect((await left.invoke(channel, input)).ok).toBe(false);
});

it('shows no account of another Run than the one asked for', async () => {
  const { call, invoke } = setup();
  call.mockResolvedValue({ bookId: BOOK, runRecordId: randomUUID(), offers: [], report: null });
  expect((await invoke('inspectNativeWebSwitch', { runRecordId })).ok).toBe(false);
});
