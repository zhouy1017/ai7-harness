import { expect, it, vi } from 'vitest';
import { registerReviewHandlers } from '../../src/main/review-handlers.js';
import { ServiceCallError } from '../../src/main/service-client.js';
import { IPC_CHANNELS } from '../../src/shared/protocol.js';

const handlers = vi.hoisted(() => new Map<string, (event: unknown, input: unknown) => Promise<unknown>>());
vi.mock('electron', () => ({ ipcMain: {
  on: () => undefined,
  handle: (key: string, handler: (event: unknown, input: unknown) => Promise<unknown>) => handlers.set(key, handler),
} }));

function setup() {
  handlers.clear();
  const sender = {}, owned = { routeGeneration: 3 };
  const input = { bookId: 'forged', reviewRunId: 'run', planEnvelopeDigest: 'a'.repeat(64), ruleVersionId: 'rule' };
  const result = { outcome: 'started', reasons: [], projection: { bookId: 'owned', run: { reviewRunId: 'run' } } };
  const call = vi.fn(async () => result);
  const requireAuthority = vi.fn();
  const serializeEffect = vi.fn(async (effect: () => Promise<unknown>) => effect());
  registerReviewHandlers({
    requireSender: (event: unknown) => {
      if (event !== sender) throw new Error('foreign sender');
      return owned;
    },
    serializeEffect, requireAuthority, service: { call },
    requireCurrentBookRoute: () => ({ kind: 'book', bookId: 'owned' }),
    requireCurrentRouteGeneration: (window: typeof owned, generation: number) => {
      if (window !== owned || generation !== owned.routeGeneration) throw new ServiceCallError('AI7_SERVICE_ROUTE_INVALID', '窗口已切换图书。');
    },
  } as unknown as Parameters<typeof registerReviewHandlers>[0]);
  const start = (event = sender) => handlers.get(IPC_CHANNELS.quickStartReviewRun)!(event, input);
  return { start, input, result, owned, call, serializeEffect, requireAuthority };
}

it('orders quick start under the sender’s serialized authority and uses only its Book', async () => {
  const { start, input, result, call, serializeEffect, requireAuthority } = setup();
  expect(await start({})).toMatchObject({ ok: false });
  expect(serializeEffect).not.toHaveBeenCalled();
  requireAuthority.mockImplementationOnce(() => { throw new Error('closing'); });
  expect(await start()).toMatchObject({ ok: false });
  expect(call).not.toHaveBeenCalled();
  expect(await start()).toEqual({ ok: true, result });
  expect(serializeEffect).toHaveBeenCalledBefore(requireAuthority);
  expect(call).toHaveBeenCalledExactlyOnceWith('quickStartReviewRun', { ...input, bookId: 'owned' });
});

it('withholds a quick start answer from a stale window or for a different Book or Run', async () => {
  const { start, result, owned, call } = setup();
  call.mockResolvedValueOnce({ ...result, projection: { ...result.projection, bookId: 'another' } })
    .mockResolvedValueOnce({ ...result, projection: { ...result.projection, run: { reviewRunId: 'another' } } })
    .mockImplementationOnce(async () => { owned.routeGeneration++; return result; });
  for (let i = 0; i < 3; i++) {
    expect(await start()).toMatchObject({ ok: false, error: { code: 'AI7_SERVICE_ROUTE_INVALID' } });
  }
  expect(call).toHaveBeenCalledTimes(3);
});
