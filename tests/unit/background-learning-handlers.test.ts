import { beforeEach, describe, expect, it, vi } from 'vitest';
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>());
vi.mock('electron', () => ({ ipcMain: { handle: (key: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(key, handler) } }));
import { registerLibraryLearningHandlers } from '../../src/main/library-learning-handlers.js';
import { BACKGROUND_LEARNING_CHANNELS, IPC_CHANNELS } from '../../src/shared/protocol.js';
import { ServiceCallError } from '../../src/main/service-client.js';

// Issue #1768 S4: 质量与学习 › 自动学习 reaches background learning through five handlers. Each needs an owned window and the
// authority, takes its input only in the closed shape, and names no Book: main always asks for every Book's rules with 本社's.

const ITEM = 'a0000000-0000-4000-8000-000000000001';
const VERSION = 'a0000000-0000-4000-8000-000000000002';
const BUDGET = { maxPasses: 3, totalTokens: 60_000, perPassTokens: 20_000 };
const GRANT = { expectedEntries: 4, offerDigest: 'd'.repeat(64), budget: BUDGET };
const VALID: Record<keyof typeof BACKGROUND_LEARNING_CHANNELS, unknown> = {
  inspectLearningQueue: undefined, authorizeBackgroundLearning: GRANT, inspectBackgroundLearningMemory: {},
  inspectBackgroundLearningMemoryHistory: { itemId: ITEM }, changeBackgroundLearningMemory: { itemId: ITEM, expectedVersionId: VERSION, action: 'freeze' },
};
const OPERATIONS = Object.keys(VALID) as Array<keyof typeof VALID>;

function register(options: { authority?: boolean; owned?: boolean } = {}) {
  const call = vi.fn(async (operation: string) => ({ operation }));
  let queue: Promise<unknown> = Promise.resolve();
  registerLibraryLearningHandlers({
    requireSender: () => { if (options.owned === false) throw new ServiceCallError('AI7_SENDER_REFUSED', 'not owned'); return {}; },
    requireAuthority: () => { if (options.authority === false) throw new ServiceCallError('AI7_AUTHORITY_REFUSED', 'no authority'); },
    serializeEffect: (effect: () => Promise<unknown>) => { const next = queue.then(effect, effect); queue = next.catch(() => undefined); return next; },
    service: { call }, chooseLibraryMaterialFile: vi.fn(), preferences: {},
  } as unknown as Parameters<typeof registerLibraryLearningHandlers>[0]);
  return { call, hold: (until: Promise<unknown>) => { queue = queue.then(() => until); },
    ask: (operation: keyof typeof VALID, input: unknown = VALID[operation]) => handlers.get(IPC_CHANNELS[operation])!({ sender: {} }, input) };
}

beforeEach(() => handlers.clear());

describe('the background learning handlers', () => {
  it('are the five the page uses, and never the read of which rules a task carried', () => {
    expect(OPERATIONS).toEqual(Object.keys(BACKGROUND_LEARNING_CHANNELS));
    expect(Object.keys(IPC_CHANNELS)).not.toContain('inspectLearningMemoryUse');
    register();
    for (const operation of OPERATIONS) expect(handlers.has(IPC_CHANNELS[operation])).toBe(true);
  });

  it('refuse without the authority, and from a sender that is no owned window, before the service is asked', async () => {
    for (const options of [{ authority: false }, { owned: false }]) {
      handlers.clear();
      const { call, ask } = register(options);
      const code = options.authority === false ? 'AI7_AUTHORITY_REFUSED' : 'AI7_SENDER_REFUSED';
      for (const operation of OPERATIONS) await expect(ask(operation)).resolves.toMatchObject({ ok: false, error: { code } });
      expect(call).not.toHaveBeenCalled();
    }
  });

  it('read every Book\'s rules with 本社\'s whatever the page sends, and let it name no Book', async () => {
    const { call, ask } = register();
    await expect(ask('inspectBackgroundLearningMemory', { state: 'held', after: ITEM })).resolves.toMatchObject({ ok: true });
    expect(call).toHaveBeenLastCalledWith('inspectBackgroundLearningMemory', { bookId: null, state: 'held', after: ITEM });
    await ask('inspectBackgroundLearningMemory');
    expect(call).toHaveBeenLastCalledWith('inspectBackgroundLearningMemory', { bookId: null });
    call.mockClear();
    for (const input of [{ bookId: ITEM }, { bookId: null }, { state: 'proposed' }, { after: 'not-an-id' }, null, []]) {
      await expect(ask('inspectBackgroundLearningMemory', input)).resolves.toMatchObject({ ok: false, error: { code: 'DESKTOP_REQUEST_FAILED' } });
    }
    expect(call).not.toHaveBeenCalled();
  });

  it('pass a grant, a history page and a change on in their closed shapes only', async () => {
    const { call, ask } = register();
    await ask('authorizeBackgroundLearning');
    expect(call).toHaveBeenLastCalledWith('authorizeBackgroundLearning', GRANT);
    await ask('inspectBackgroundLearningMemoryHistory', { itemId: ITEM, beforeOrdinal: 3 });
    expect(call).toHaveBeenLastCalledWith('inspectBackgroundLearningMemoryHistory', { itemId: ITEM, beforeOrdinal: 3 });
    // More sources of one exact version: its own cursor (ordinal + 1) with the offset the service gave.
    await ask('inspectBackgroundLearningMemoryHistory', { itemId: ITEM, beforeOrdinal: 3, sourceOffset: 8 });
    expect(call).toHaveBeenLastCalledWith('inspectBackgroundLearningMemoryHistory', { itemId: ITEM, beforeOrdinal: 3, sourceOffset: 8 });
    await ask('inspectBackgroundLearningMemoryHistory', { itemId: ITEM, beforeOrdinal: 2, sourceOffset: 0 });
    expect(call).toHaveBeenLastCalledWith('inspectBackgroundLearningMemoryHistory', { itemId: ITEM, beforeOrdinal: 2, sourceOffset: 0 });
    await ask('changeBackgroundLearningMemory', { itemId: ITEM, expectedVersionId: VERSION, action: 'edit', rule: '合成规则', conditions: ['条件'], exceptions: [] });
    expect(call).toHaveBeenLastCalledWith('changeBackgroundLearningMemory', { itemId: ITEM, expectedVersionId: VERSION, action: 'edit', rule: '合成规则', conditions: ['条件'], exceptions: [] });
    call.mockClear();
    const refused: Array<[keyof typeof VALID, unknown]> = [
      ['authorizeBackgroundLearning', { ...GRANT, operationalScope: 'ordinary-production' }],
      ['authorizeBackgroundLearning', { ...GRANT, budget: { ...BUDGET, activation: 'automatic' } }],
      ['authorizeBackgroundLearning', { ...GRANT, expectedEntries: '4' }],
      ['authorizeBackgroundLearning', { expectedEntries: 4, offerDigest: 'd'.repeat(64) }],
      ['inspectBackgroundLearningMemoryHistory', { itemId: 'x' }],
      ['inspectBackgroundLearningMemoryHistory', { itemId: ITEM, beforeOrdinal: 1 }],
      ['inspectBackgroundLearningMemoryHistory', { itemId: ITEM, bookId: ITEM }],
      ['inspectBackgroundLearningMemoryHistory', { itemId: ITEM, sourceOffset: 8 }],
      ['inspectBackgroundLearningMemoryHistory', { itemId: ITEM, beforeOrdinal: 3, sourceOffset: -1 }],
      ['inspectBackgroundLearningMemoryHistory', { itemId: ITEM, beforeOrdinal: 3, sourceOffset: 1.5 }],
      ['inspectBackgroundLearningMemoryHistory', { itemId: ITEM, beforeOrdinal: 3, sourceOffset: '8' }],
      ['inspectBackgroundLearningMemoryHistory', { itemId: ITEM, beforeOrdinal: 3, sourceOffset: 8, materialKey: 'x' }],
      ['changeBackgroundLearningMemory', { itemId: ITEM, expectedVersionId: VERSION, action: 'activate' }],
      ['changeBackgroundLearningMemory', { itemId: ITEM, expectedVersionId: VERSION, action: 'restore', origin: 'automatic' }],
      ['changeBackgroundLearningMemory', { itemId: ITEM, expectedVersionId: VERSION, action: 'edit', rule: '合成规则', conditions: '条件', exceptions: [] }],
      ['changeBackgroundLearningMemory', { itemId: ITEM, expectedVersionId: VERSION, action: 'edit', rule: '合成规则', conditions: [], exceptions: [], state: 'active' }],
      ['changeBackgroundLearningMemory', { itemId: ITEM, action: 'freeze' }],
    ];
    for (const [operation, input] of refused) await expect(ask(operation, input)).resolves.toMatchObject({ ok: false, error: { code: 'DESKTOP_REQUEST_FAILED' } });
    expect(call).not.toHaveBeenCalled();
  });

  it('run the grant and a change inside the effect queue, behind a held effect, and the reads outside it', async () => {
    const { call, hold, ask } = register();
    let release!: () => void;
    hold(new Promise<void>((resolve) => { release = resolve; }));
    const writes = [ask('authorizeBackgroundLearning'), ask('changeBackgroundLearningMemory')];
    for (const read of ['inspectLearningQueue', 'inspectBackgroundLearningMemory', 'inspectBackgroundLearningMemoryHistory'] as const) await expect(ask(read)).resolves.toMatchObject({ ok: true });
    await new Promise((resolve) => setImmediate(resolve));
    expect(call.mock.calls.map(([operation]) => operation)).toEqual(['inspectLearningQueue', 'inspectBackgroundLearningMemory', 'inspectBackgroundLearningMemoryHistory']);
    release();
    await expect(Promise.all(writes)).resolves.toMatchObject([{ ok: true }, { ok: true }]);
    expect(call.mock.calls.map(([operation]) => operation).slice(3)).toEqual(['authorizeBackgroundLearning', 'changeBackgroundLearningMemory']);
  });
});
