import { vi } from 'vitest';
import type { NativeWebSwitchApi, NativeWebSwitchProjection, NativeWebSwitchScope } from '../../src/shared/protocol/native-web.js';

/**
 * A synthetic window API for the Runs a Book screen names (Issue #1771): every Run left one search 未能联网核实; a Run mapped to
 * a task kind is offered one switch that would start that Task whole, and a Run mapped to `null` — one a later Run or Task
 * replaced — is offered nothing. No provider, no address.
 */
export function nativeWebRuns(bookId: string, offered: Readonly<Record<string, NativeWebSwitchScope['task'] | null>>) {
  const inspectNativeWebSwitch = vi.fn<NativeWebSwitchApi['inspectNativeWebSwitch']>(async ({ runRecordId }): Promise<NativeWebSwitchProjection> => {
    const task = offered[runRecordId] ?? null;
    return { bookId, runRecordId,
      offers: task === null ? [] : [{ ability: 'search', to: { source: 'configured-backend', backendId: 'search-synthetic' }, digest: 'd'.repeat(64),
        starts: { task, categoryId: null, scope: '全书', units: 2, reference: '不带参考', send: '发送全书正文', usage: '约 2 次模型调用' } }],
      report: { runRecordId, reportDigest: 'a'.repeat(64), firstStep: 0, nextStep: null, nativeWeb: { route: 'synthetic-route', model: 'synthetic-model',
        search: { source: 'model-native', state: 'failed' }, read: { source: 'this-computer', state: null }, charges: { searches: null, reads: null, basis: 'provider-reported' },
        continuations: 0, steps: [], unverified: [{ ability: 'search', reason: 'failed', retried: true, unitOrdinal: 1, claimId: null, findingId: null }] } } };
  });
  const switchFailedNativeWeb = vi.fn<NativeWebSwitchApi['switchFailedNativeWeb']>(async ({ runRecordId }) => ({ outcome: 'started', task: { kind: offered[runRecordId]!, ref: 'task-new' } }));
  return { inspectNativeWebSwitch, switchFailedNativeWeb };
}
