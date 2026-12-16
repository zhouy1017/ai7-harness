import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

const source = readFileSync(new URL('../../e2e/run-j10.mjs', import.meta.url), 'utf8');
const controller = await import(new URL('../../e2e/controller.mjs', import.meta.url).href);
const page = { type: 'page', attached: true, targetId: 'owned' };
const never = () => new Promise<never>(() => {});

// Run the actual fixture boundary and its cleanup with only the launch and CDP peer replaced.
async function setup(pages: typeof page[] | Promise<typeof page[]> = [page], reply: unknown = { success: true }) {
  const root = new EventEmitter();
  const calls: string[] = [];
  let reads = 0, live = true;
  const disconnect = () => { live = false; browser.emit('disconnected'); };
  const browser = Object.assign(new EventEmitter(), {
    isConnected: () => live, close: vi.fn(never),
    newBrowserCDPSession: async () => Object.assign(root, {
      async send(method: string, params: { message: string; targetId: string }) {
        if (method === 'Target.getTargets') return { targetInfos: reads++ ? await pages : [page] };
        if (method === 'Target.attachToTarget') return { sessionId: 'attached' };
        if (method === 'Target.sendMessageToTarget') {
          const { id } = JSON.parse(params.message);
          root.emit('Target.receivedMessageFromTarget', { sessionId: 'attached', message: JSON.stringify({ id }) });
          return {};
        }
        if (method !== 'Target.closeTarget') throw new Error('unexpected call');
        calls.push(params.targetId);
        return reply;
      },
    }),
  });
  const part = (start: string, end: string) => {
    const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
    if (a < 0 || b < 0) throw new Error('missing runner boundary');
    return source.slice(a, b);
  };
  const make = new Function('peer', 'controller', `
    const { journeyCheckFailure, settleOnBrowserDisconnect, localDebugEnabled } = controller;
    ${part('const BROWSER_CLOSE_TIMEOUT_MS', 'function inside(')}
    ${part('async function awaitFixedOperation', 'async function createLoopbackSentinel')}
    ${part('async function attachRenderer', 'async function waitFor(')}
    return (async () => {
      ${part('  let browser;', '  const interruptOwnedBrowser')}
      browser = peer;
      renderer = await attachRenderer(browser);
      return { cleanup, run: async () => {
        try {
          ${part("    at('relaunch-for-account-limit')", '    cancellation.throwIfRequested();')}
        } finally { await cleanup(); }
      }};
    })();
  `);
  const journey = await make(browser, { ...controller, localDebugEnabled: () => false }) as { run(): Promise<void> };
  const listeners = browser.listeners('disconnected');
  return { ...journey, disconnect, calls, browser, listeners };
}

afterEach(() => vi.useRealTimers());
describe('J-10 fixture change', () => {
  it('requests only the attached page once and waits for its browser to disconnect', async () => {
    vi.useFakeTimers();
    const { run, calls, browser, listeners, disconnect } = await setup();
    let done = false;
    const closing = run().then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toEqual(['owned']);
    expect(done).toBe(false);
    disconnect();
    await vi.advanceTimersByTimeAsync(25_000);
    await closing;
    expect(browser.close).not.toHaveBeenCalled();
    expect(browser.listeners('disconnected')).toEqual(listeners);
  });

  it.each([[{ ...page, targetId: 'other' }], [{ ...page, attached: false }], [page, { ...page, targetId: 'other' }]].map(pages => ({ pages })))(
    'refuses a changed, detached or extra page ($#) before sending', async ({ pages }) => {
      const { run, calls, browser, listeners } = await setup(pages);
      await expect(run()).rejects.toThrow('J-10/fixture-window-identity');
      expect(calls).toEqual([]);
      expect(browser.listeners('disconnected')).toEqual(listeners);
      expect(browser.close).not.toHaveBeenCalled();
    });

  it('does not close a page discovered after the deadline', async () => {
    vi.useFakeTimers();
    const late = Promise.withResolvers<typeof page[]>();
    const { run, calls } = await setup(late.promise);
    const result = run().catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(await result).toBe('J-10/fixture-window-query');
    late.resolve([page]);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toEqual([]);
  });

  it('preserves the exact refusal through final cleanup', async () => {
    const { run, calls, browser, listeners } = await setup([page], { success: 1 });
    await expect(run()).rejects.toThrow('J-10/fixture-close-refused');
    expect(calls).toEqual(['owned']);
    expect(browser.listeners('disconnected')).toEqual(listeners);
  });

  it.each([true, false])('shares the original 25s limit across acknowledgement and disconnect (hang = %s)', async (hang) => {
    vi.useFakeTimers();
    const reply = new Promise(resolve => { if (!hang) setTimeout(() => resolve({ success: true }), 24_000); });
    const { run, calls, browser, listeners } = await setup([page], reply);
    const result = run().catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(await result).toBe(hang ? 'J-10/fixture-close-answer' : 'J-10/fixture-close-disconnect');
    expect(calls).toEqual(['owned']);
    expect(browser.listeners('disconnected')).toEqual(listeners);
  });
});
