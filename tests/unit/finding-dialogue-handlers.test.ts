import { describe, expect, it, vi } from 'vitest';
import { registerFindingDialogueHandlers } from '../../src/main/finding-dialogue-handlers.js';
import { ServiceCallError } from '../../src/main/service-client.js';
import { FINDING_DIALOGUE_CHANNELS, MODEL_COMPARISON_CHANNELS, type RendererCallResult, type ReviewFindingDialogueProjection } from '../../src/shared/protocol.js';

type Event = { readonly sender: number };
interface Owned { routeGeneration: number; routeRequestSequence: number; bookId: string | null }
const CHANNELS = { ...FINDING_DIALOGUE_CHANNELS, ...MODEL_COMPARISON_CHANNELS };
type Operation = keyof typeof CHANNELS;

const CARD = { reviewRunId: 'run-a', findingId: 'finding-1' };
const MANUSCRIPT = { manuscriptId: 'manuscript-a', branchId: 'branch-a' };
const FOLLOW = { ...CARD, clientCommandId: 'c0000000-0000-4000-8000-000000000001', question: '请说明理由', basedOnRevisionId: null };
const dialogue = (finding = CARD): ReviewFindingDialogueProjection => ({ finding, turns: [], revisions: [], adoption: null, stale: false,
  pending: true, rememberUnavailable: null, rememberedTarget: null, nextTurnOrdinal: null });
const refusal = (code: string) => ({ ok: false, error: { code } });

function subject(answers: Partial<Record<Operation, (input: unknown) => Promise<unknown>>> = {}) {
  const handlers = new Map<string, (event: Event, input: unknown) => Promise<RendererCallResult<unknown>>>();
  const owned: Owned = { routeGeneration: 1, routeRequestSequence: 1, bookId: 'book-a' };
  const state = { authority: true, capable: true };
  const asked: Operation[] = [];
  let tail = Promise.resolve();
  // Main's effect queue: one lane, a failure releases it, and a promise an effect returns is adopted.
  const serializeEffect = <Result>(operation: () => Promise<Result>): Promise<Result> => {
    const result = tail.then(operation, operation);
    tail = result.then(() => undefined, () => undefined);
    return result;
  };
  const stale = (): never => { throw new ServiceCallError('AI7_SERVICE_ROUTE_STALE', 'route moved'); };
  registerFindingDialogueHandlers<Event, Owned>({
    ipc: { handle: (channel, handler) => { handlers.set(channel, handler); } },
    envelope: async (operation) => {
      try { return { ok: true, result: await operation() }; }
      catch (error) { return { ok: false, error: { code: error instanceof ServiceCallError ? error.code : 'DESKTOP_REQUEST_FAILED', message: 'refused' } }; }
    },
    requireSender: (event) => { if (event.sender !== 1) throw new ServiceCallError('AI7_RENDERER_BOUNDARY_INVALID', 'sender refused'); return owned; },
    requireAuthority: () => { if (!state.authority) throw new ServiceCallError('SERVICE_INTERRUPTED', 'authority ended'); },
    serializeEffect,
    requireBook: (window) => window.bookId ?? (() => { throw new ServiceCallError('AI7_EDITOR_ROUTE_INVALID', 'no book'); })(),
    requireCurrentRouteGeneration: (window, generation) => { if (window.routeGeneration !== generation) stale(); },
    requireCurrentRouteReadEpoch: (window, generation, sequence) => { if (window.routeGeneration !== generation || window.routeRequestSequence !== sequence) stale(); },
    requireManuscriptCapability: () => { if (!state.capable) throw new ServiceCallError('AI7_EDITOR_CAPABILITY_INVALID', 'no capability'); },
    readRun: async (bookId, reviewRunId) => bookId === 'book-a' && reviewRunId === CARD.reviewRunId ? MANUSCRIPT : null,
    call: (async (operation: Operation, input: unknown) => {
      asked.push(operation);
      return (answers[operation] ?? (async () => operation === 'adoptReviewFindingRevision' ? { ...CARD, revisionId: null, effectId: 'effect-1', recordedAt: 'now' }
        : operation === 'rememberReviewFindingFeedback' ? { state: 'recorded', target: { kind: 'turn', turnId: 'turn-1' } } : dialogue()))(input);
    }) as never,
  });
  const invoke = (operation: Operation, input: unknown, event: Event = { sender: 1 }) => handlers.get(CHANNELS[operation])!(event, input);
  return { invoke, owned, state, asked, serializeEffect };
}

describe('the review card feedback bridge', () => {
  it('admits a follow-up in order, then lets later effects finish while its answer is pending', async () => {
    const answer = Promise.withResolvers<ReviewFindingDialogueProjection>();
    const earlier = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const events: string[] = [];
    const bridge = subject({ followUpReviewFinding: () => { events.push('send'); started.resolve(); return answer.promise; } });
    const first = bridge.serializeEffect(async () => { events.push('earlier:start'); await earlier.promise; events.push('earlier:end'); });
    const reply = bridge.invoke('followUpReviewFinding', FOLLOW);
    const save = bridge.serializeEffect(async () => { events.push('save'); });
    expect(events).toEqual([]);
    earlier.resolve();
    await first; await started.promise; await save;
    await bridge.invoke('adoptReviewFindingRevision', { ...CARD, clientCommandId: FOLLOW.clientCommandId, revisionId: null });
    expect(events).toEqual(['earlier:start', 'earlier:end', 'send', 'save']);
    expect(bridge.asked).toEqual(['followUpReviewFinding', 'adoptReviewFindingRevision']);
    answer.resolve(dialogue());
    await expect(reply).resolves.toEqual({ ok: true, result: dialogue() });
  });

  // A trial reading (#1937) waits as a follow-up does: after the window left the Book its result is for nobody's screen.
  it.each((['followUpReviewFinding', 'startModelComparison'] as const).flatMap((operation) => (['route', 'book', 'authority', 'other-finding'] as const).map((change) => [operation, change] as const)))('does not show a late %s answer after a changed %s', async (operation, change) => {
    const answer = Promise.withResolvers<ReviewFindingDialogueProjection>();
    const started = Promise.withResolvers<void>();
    const bridge = subject({ [operation]: () => { started.resolve(); return answer.promise; } });
    const reply = bridge.invoke(operation, FOLLOW);
    await started.promise;
    if (change === 'route') bridge.owned.routeGeneration = 2;
    if (change === 'book') bridge.owned.bookId = 'book-b';
    if (change === 'authority') bridge.state.authority = false;
    answer.resolve(dialogue(change === 'other-finding' ? { ...CARD, findingId: 'finding-2' } : CARD));
    await expect(reply).resolves.toMatchObject(refusal(change === 'authority' ? 'SERVICE_INTERRUPTED' : change === 'other-finding' ? 'AI7_SERVICE_ROUTE_INVALID' : 'AI7_SERVICE_ROUTE_STALE'));
  });

  it('passes a stop of the trial while its answer is still awaited, for the window’s own Book alone', async () => {
    const answer = Promise.withResolvers<never>(), started = Promise.withResolvers<void>(), stopped = { finding: CARD, comparison: null };
    const bridge = subject({ startModelComparison: () => { started.resolve(); return answer.promise; }, stopModelComparison: async () => stopped });
    const reply = bridge.invoke('startModelComparison', FOLLOW);
    await started.promise;
    await expect(bridge.invoke('stopModelComparison', CARD)).resolves.toMatchObject({ ok: true, result: stopped });
    answer.reject(new ServiceCallError('MODEL_COMPARISON_STOPPED', '试读已停止。'));
    await expect(reply).resolves.toMatchObject(refusal('MODEL_COMPARISON_STOPPED'));
    bridge.owned.bookId = 'book-b';
    await expect(bridge.invoke('stopModelComparison', CARD)).resolves.toMatchObject(refusal('AI7_SERVICE_ROUTE_INVALID'));
    expect(bridge.asked).toEqual(['startModelComparison', 'stopModelComparison']);
  });

  it('reports a rejected send without resending or holding later effects', async () => {
    const answer = Promise.withResolvers<ReviewFindingDialogueProjection>();
    const started = Promise.withResolvers<void>();
    const bridge = subject({ followUpReviewFinding: () => { started.resolve(); return answer.promise; } });
    const reply = bridge.invoke('followUpReviewFinding', FOLLOW);
    await started.promise;
    await bridge.serializeEffect(async () => undefined);
    answer.reject(new ServiceCallError('SERVICE_TIMEOUT', 'no answer'));
    await expect(reply).resolves.toMatchObject(refusal('SERVICE_TIMEOUT'));
    expect(bridge.asked).toEqual(['followUpReviewFinding']);
  });

  it.each(['close', 'sender'] as const)('rechecks %s when a queued follow-up reaches its turn', async (how) => {
    const earlier = Promise.withResolvers<void>();
    const bridge = subject();
    const first = bridge.serializeEffect(async () => earlier.promise);
    const reply = how === 'sender' ? bridge.invoke('followUpReviewFinding', FOLLOW, { sender: 2 }) : bridge.invoke('followUpReviewFinding', FOLLOW);
    bridge.state.authority = how === 'sender';
    earlier.resolve(); await first;
    await expect(reply).resolves.toMatchObject(refusal(how === 'sender' ? 'AI7_RENDERER_BOUNDARY_INVALID' : 'SERVICE_INTERRUPTED'));
    expect(bridge.asked).toEqual([]);
  });

  it.each(Object.keys(CHANNELS) as Operation[])('refuses %s for a Run of another Book before the service is asked', async (operation) => {
    const bridge = subject();
    const input = { ...FOLLOW, reviewRunId: 'run-of-another-book', revisionId: null, target: { kind: 'turn', turnId: 'turn-1' } };
    await expect(bridge.invoke(operation, input)).resolves.toMatchObject(refusal('AI7_SERVICE_ROUTE_INVALID'));
    await expect(bridge.invoke(operation, { findingId: 'finding-1' })).resolves.toMatchObject(refusal('AI7_RENDERER_BOUNDARY_INVALID'));
    bridge.owned.bookId = null;
    await expect(bridge.invoke(operation, { ...input, ...CARD })).resolves.toMatchObject(refusal('AI7_EDITOR_ROUTE_INVALID'));
    expect(bridge.asked).toEqual([]);
  });

  it('holds adoption to the manuscript capability and keeps the short writes in their order', async () => {
    const bridge = subject();
    const adopt = { ...CARD, clientCommandId: FOLLOW.clientCommandId, revisionId: null };
    bridge.state.capable = false;
    await expect(bridge.invoke('adoptReviewFindingRevision', adopt)).resolves.toMatchObject(refusal('AI7_EDITOR_CAPABILITY_INVALID'));
    expect(bridge.asked).toEqual([]);
    bridge.state.capable = true;
    const remember = bridge.invoke('rememberReviewFindingFeedback', { ...CARD, target: { kind: 'turn', turnId: 'turn-1' } });
    const adopted = bridge.invoke('adoptReviewFindingRevision', adopt);
    await expect(adopted).resolves.toMatchObject({ ok: true, result: { ...CARD, revisionId: null } });
    await expect(remember).resolves.toMatchObject({ ok: true, result: { state: 'recorded' } });
    expect(bridge.asked).toEqual(['rememberReviewFindingFeedback', 'adoptReviewFindingRevision']);
  });

  it('answers a dialogue read only within the route epoch it was asked in', async () => {
    const answer = Promise.withResolvers<ReviewFindingDialogueProjection>();
    const bridge = subject({ inspectReviewFindingDialogue: () => answer.promise });
    const read = bridge.invoke('inspectReviewFindingDialogue', CARD);
    bridge.owned.routeRequestSequence = 2;
    answer.resolve(dialogue());
    await expect(read).resolves.toMatchObject(refusal('AI7_SERVICE_ROUTE_STALE'));
    await expect(bridge.invoke('inspectReviewFindingDialogue', CARD)).resolves.toEqual({ ok: true, result: dialogue() });
  });
});
