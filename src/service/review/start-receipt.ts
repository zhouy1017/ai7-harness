import type { DatabaseSync } from 'node:sqlite';
import { canonicalJson, sha256Hex } from '../analysis/canonical.js';
import type { LaunchChoice } from '../task-launch-snapshots.js';

const reading = new WeakMap<DatabaseSync, Map<string, unknown>>();

/** The provider plan one Task freezes: who receives it, on which connection, as which role, at what effort, with which search. */
export function noteProviderPlan(db: DatabaseSync, kind: string, providerPlan: unknown): void {
  reading.get(db)?.set(kind, providerPlan);
}

/** Said of every start, a review's or a task's, whose recipients are no longer the ones its editor read. */
export const PREVIEW_CHANGED_REASON = '看过计划之后，模型、连接或接收方有了变化，这次没有开始，也没有发送。请重新看计划再开始。';

/** The connection a launch resolved to, by its own generation: the same name with another key saved under it is another recipient. */
export function chosenConnection(db: DatabaseSync, choice: LaunchChoice): unknown {
  const reference = choice.binding?.credentialReference;
  const row = reference === undefined ? undefined : db.prepare('SELECT credential_updated_at FROM model_service_connections WHERE credential_reference = ?').get(reference);
  return { execution: choice.executionConfig, credentialUpdatedAt: row?.credential_updated_at ?? null };
}

/**
 * Runs `work` and names every recipient its Tasks froze, with the launch's own `chosen` connection, model and effort, as one digest. A
 * preview answers with it and the start of the same request is held to it: both freeze through the one plan owner, so the two agree
 * exactly when nothing about a recipient moved in between. Synchronous and per connection, like the brief a launch runs under, so
 * nothing else freezes a plan meanwhile.
 *
 * `recipientsOnly` leaves out the 用量 ceiling, which is an option of the request and no recipient: a 启动栏 keeps its options open
 * beside the plan, and changing that one does not make who was read another.
 */
export function withStartReceipt<Value>(db: DatabaseSync, chosen: unknown, work: () => Value, recipientsOnly = false): { readonly value: Value; readonly receipt: string } {
  const outer = reading.get(db), plans = new Map<string, unknown>();
  const named = (plan: unknown): unknown => { if (!recipientsOnly) return plan; const { runBudgetCeiling: _ceiling, ...recipient } = plan as Record<string, unknown>; return recipient; };
  reading.set(db, plans);
  try {
    const value = work();
    return { value, receipt: sha256Hex(canonicalJson({ choice: chosen, plans: [...plans].sort(([a], [b]) => a < b ? -1 : 1).map(([kind, plan]) => [kind, named(plan)]) })) };
  } finally {
    if (outer === undefined) reading.delete(db); else reading.set(db, outer);
  }
}
