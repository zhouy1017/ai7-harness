import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { driveLaunchedLedgerRun, ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { EditorialStore } from '../../src/service/store.js';
import { BASELINE_ANALYSIS_TASK_GOAL } from '../../src/shared/protocol.js';
import { capturedOrdinaryExecution } from '../support/captured-ordinary-transport.js';
import { importSample1Book, pinEditorialWorkspaceProfileRevision2 } from '../support/sample1-baseline.js';
import { createServiceTestRoots, type ServiceTestRoots } from '../support/temp-data-root.js';

// 取消任务 at each moment a Run can be waiting (#1977): whatever it waits for, the Run lets go and ends 已取消.
// The wait before a safe retry has its own case in account-limit.test.ts.
let roots: ServiceTestRoots;
let store: EditorialStore;
beforeAll(async () => {
  roots = await createServiceTestRoots('ai7-cancel-moments-');
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
});
afterAll(async () => { store?.close(); await roots?.dispose(); });

const never = <T>(): Promise<T> => new Promise<T>(() => {});
const turn = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

interface Moment {
  readonly name: string;
  /** How many requests had left when the editor cancelled; none leaves after it. */
  readonly sent: 0 | 1;
  /** Which credential read is never answered: the one before the Run begins, or the one at its send. */
  readonly unansweredRead?: 1 | 2;
  readonly slotTaken?: true;
  readonly cancelAt: 'start' | 'read' | 'queued' | 'granted' | 'sending' | 'held';
}

it.each<Moment>([
  { name: 'in the same turn as its start', sent: 0, cancelAt: 'start' },
  { name: 'while the credential store has not answered whether a key exists', sent: 0, unansweredRead: 1, cancelAt: 'read' },
  { name: 'while the credential store has not released the key for the send', sent: 0, unansweredRead: 2, cancelAt: 'read' },
  { name: 'while it waits for a request slot', sent: 0, slotTaken: true, cancelAt: 'queued' },
  { name: 'in the same turn as it is given the slot', sent: 0, slotTaken: true, cancelAt: 'granted' },
  { name: 'as its request is handed over, before anything listens for the stop', sent: 1, cancelAt: 'sending' },
  { name: 'while the model service holds its request', sent: 1, cancelAt: 'held' },
])('stops a Run cancelled $name', async ({ sent, unansweredRead, slotTaken, cancelAt }) => {
  const { bookId } = await importSample1Book(store, roots.codeRoot, `取消时刻 ${randomUUID()}`);
  await pinEditorialWorkspaceProfileRevision2(store, bookId);
  const governor = new ModelRequestGovernor({ globalCapacity: 1 });
  const other = governor.registerProducer({ key: 'other', kind: 'dialogue', lane: 'foreground' });
  const slot = slotTaken ? await governor.acquire(other, new AbortController().signal) : null;
  let reads = 0;
  let cancel = (): void => {};
  const run = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, () => undefined, {
    secretResolver: { resolve: () => { reads += 1; return reads === unansweredRead ? never() : Promise.resolve('synthetic-placeholder'); } },
    transportHold: () => { if (cancelAt === 'sending') cancel(); return never(); },
  });
  const launched = store.launchBaselineAnalysis({ bookId, goal: BASELINE_ANALYSIS_TASK_GOAL, update: null, clientCommandId: randomUUID(),
    planEdits: { removedSteps: [], disallowedAdaptations: [], runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 50_000 } } }, run.policy);
  cancel = () => {
    expect(store.requestBaselineAnalysisCancel(bookId, launched.taskIntentId)).toBe(launched.runRecordId);
    expect(run.owner.cancelRun(launched.runRecordId, launched.ledger)).toBe('stopping');
  };
  const reached = { start: () => true, read: () => reads === unansweredRead, queued: () => governor.snapshot().waiting === 1,
    granted: () => governor.snapshot().waiting === 1, sending: () => run.requests.length === 1, held: () => run.requests.length === 1 }[cancelAt];

  driveLaunchedLedgerRun(run.owner, launched);
  while (!reached()) await turn();
  if (cancelAt === 'granted') slot!.release();
  if (cancelAt !== 'sending') cancel();

  const stopped = await Promise.race([run.owner.whenIdle().then(() => true), new Promise<false>((resolve) => { setTimeout(resolve, 5_000, false); })]);
  expect(stopped).toBe(true);
  expect(launched.ledger.currentRunState(launched.runRecordId)).toBe('cancelled');
  expect(run.requests).toHaveLength(sent);
  slot?.release();
  expect(governor.snapshot()).toMatchObject({ waiting: 0, inFlight: 0 });
  governor.close();
});
