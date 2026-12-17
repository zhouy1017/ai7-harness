import { beforeEach, describe, expect, it, vi } from 'vitest';
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>());
vi.mock('electron', () => ({ ipcMain: { handle: (key: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(key, handler) } }));
import { registerSearchAndReplacementHandlers } from '../../src/main/editor-search-handlers.js';
import { IPC_CHANNELS } from '../../src/shared/protocol.js';

// 查找与替换 only ever answers for what this window started, and only with the answer to the question it asked.

const CAPABILITY = { bookId: 'b', manuscriptId: 'm', branchId: 'br', operation: 'search' };

function setup(answer: (operation: string) => unknown) {
  const call = vi.fn(async (operation: string) => answer(operation));
  const rememberEditorResource = vi.fn(), captureReimportJob = vi.fn();
  registerSearchAndReplacementHandlers({
    requireSender: () => ({ editorResourceCapabilities: new Map() }), requireAuthority: () => undefined, requireManuscriptCapability: () => CAPABILITY,
    requireEditorResource: () => CAPABILITY, requireResourceIdentity: () => undefined, rememberEditorResource, rememberJobResources: () => undefined,
    resourceSeed: (_capability: unknown, operation?: string) => ({ ...CAPABILITY, operation: operation ?? 'search' }), resourceCapabilityKey: (kind: string, id: string) => `${kind}:${id}`,
    captureReimportJob, requireCurrentRouteReadEpoch: () => undefined, service: { call }, serializeEffect: (effect: () => Promise<unknown>) => effect(),
  } as unknown as Parameters<typeof registerSearchAndReplacementHandlers>[0]);
  const run = (channel: string, input: unknown) => handlers.get(channel)!({}, input) as Promise<{ ok: boolean; error?: { code?: string } }>;
  return { call, run, rememberEditorResource, captureReimportJob };
}

beforeEach(() => handlers.clear());

describe('a replacement preview', () => {
  it('is remembered for this window under the manuscript and branch it is about', async () => {
    const { run, rememberEditorResource } = setup(() => ({ searchId: 's', previewId: 'p', manuscriptId: 'm2', branchId: 'br2' }));
    expect((await run(IPC_CHANNELS.prepareReplacement, { searchId: 's' })).ok).toBe(true);
    expect(rememberEditorResource).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'preview', 'p', { ...CAPABILITY, operation: 'replacement', manuscriptId: 'm2', branchId: 'br2' });
  });

  it('is refused when the answer is for a different search than the one asked', async () => {
    const { run, rememberEditorResource } = setup(() => ({ searchId: 'other', previewId: 'p', manuscriptId: 'm', branchId: 'br' }));
    const answer = await run(IPC_CHANNELS.prepareReplacement, { searchId: 's' });
    expect(answer.ok).toBe(false);
    expect(answer.error?.code).toBe('AI7_EDITOR_CAPABILITY_INVALID');
    expect(rememberEditorResource).not.toHaveBeenCalled();
  });
});

describe('a background editing job', () => {
  it('is refused when the answer names another job, and a reimport job is read for what it settles', async () => {
    const wrong = setup(() => ({ jobId: 'other' }));
    expect((await wrong.run(IPC_CHANNELS.pollServiceJob, { jobId: 'j' })).error?.code).toBe('AI7_EDITOR_CAPABILITY_INVALID');
    expect(wrong.captureReimportJob).not.toHaveBeenCalled();
    handlers.clear();
    const right = setup(() => ({ jobId: 'j' }));
    expect((await right.run(IPC_CHANNELS.pollServiceJob, { jobId: 'j' })).ok).toBe(true);
    expect(right.captureReimportJob).toHaveBeenCalledOnce();
  });
});
