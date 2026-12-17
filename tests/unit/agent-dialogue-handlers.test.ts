import { beforeEach, describe, expect, it, vi } from 'vitest';
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>());
vi.mock('electron', () => ({ ipcMain: { handle: (key: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(key, handler) } }));
import { registerDialogueAndAgentHandlers } from '../../src/main/agent-dialogue-handlers.js';
import { IPC_CHANNELS } from '../../src/shared/protocol.js';

// The route's Book answers; another Book's answer is never shown, and a started preparation can be polled afterwards.

const BOOK = 'b0000000-0000-4000-8000-000000000001';
const OTHER_BOOK = 'b0000000-0000-4000-8000-000000000002';
const SELECTION = { manuscriptId: 'a0000000-0000-4000-8000-000000000001', branchId: 'c0000000-0000-4000-8000-000000000001' };

function setup(answer: (operation: string) => unknown) {
  const owned = { routeGeneration: 3, routeRequestSequence: 1 };
  const call = vi.fn(async (operation: string) => answer(operation));
  const requireManuscriptCapability = vi.fn();
  const rememberEditorResource = vi.fn();
  registerDialogueAndAgentHandlers({
    requireSender: () => owned, requireAuthority: () => undefined, requireCurrentBookRoute: () => ({ kind: 'book', bookId: BOOK }),
    requireCurrentRouteReadEpoch: () => undefined, requireCurrentRouteGeneration: () => undefined, requireManuscriptCapability, rememberEditorResource,
    rememberDispatchChoice: () => undefined, service: { call }, serializeEffect: (effect: () => Promise<unknown>) => effect(),
  } as unknown as Parameters<typeof registerDialogueAndAgentHandlers>[0]);
  const run = (channel: string, input: unknown) => handlers.get(channel)!({}, input) as Promise<{ ok: boolean; error?: { code?: string } }>;
  return { call, run, requireManuscriptCapability, rememberEditorResource };
}

beforeEach(() => handlers.clear());

describe('asking about a selection', () => {
  const ask = { selection: SELECTION, question: '这句话通顺吗？' };

  it('answers with the dialogue of the route\'s Book, for a manuscript this window holds', async () => {
    const { run, call, requireManuscriptCapability } = setup(() => ({ bookId: BOOK, dialogueId: 'd' }));
    expect((await run(IPC_CHANNELS.askAboutSelection, ask)).ok).toBe(true);
    expect(requireManuscriptCapability).toHaveBeenCalledWith(expect.anything(), SELECTION);
    expect(call).toHaveBeenCalledExactlyOnceWith('askAboutSelection', { bookId: BOOK, selection: SELECTION, question: ask.question });
  });

  it('never shows a dialogue that belongs to another Book', async () => {
    const { run } = setup(() => ({ bookId: OTHER_BOOK, dialogueId: 'd' }));
    const answer = await run(IPC_CHANNELS.askAboutSelection, ask);
    expect(answer.ok).toBe(false);
    expect(answer.error?.code).toBe('AI7_SERVICE_ROUTE_INVALID');
  });
});

describe('making a Task Intent Draft into a plan', () => {
  it('remembers the preparation job, so the window may poll it', async () => {
    const { run, rememberEditorResource } = setup(() => ({ kind: 'review-run-preparation', jobId: 'job-1' }));
    expect((await run(IPC_CHANNELS.promoteTaskIntentDraft, { draftId: 'draft', versionId: 'v', choice: 'prepare' })).ok).toBe(true);
    expect(rememberEditorResource).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'job', 'job-1', { operation: 'review-run', bookId: BOOK, manuscriptId: null, branchId: null });
  });
});
