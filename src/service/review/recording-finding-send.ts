import type { FastRoleExecutionOwner } from '../fast-role/fast-role-execution.js';
import { fastRoleLiveRoutes } from '../fast-role/fast-role-execution.js';
import { isRecord } from '../analysis/canonical.js';
import type { DeveloperLiveRuntime } from '../launch-policy.js';
import type { SecretResolver } from '../provider/credential-broker.js';
import { recordingEntryAdmitted } from '../recording-entries.js';
import { StoreError } from '../store-records.js';
import type { LaunchPolicyProjection } from '../../shared/protocol.js';
import { FINDING_TASK } from './finding-contract.js';
import type { FindingSend } from './finding-operations.js';

/** The two follow-ups a recording may ask on a card it reviewed itself (ADR 0108, Issue #1829), in any order. */
export const RECORDING_FOLLOW_UPS: readonly string[] = ['请说明这样判断的依据。', '请给出一处更稳妥的修改。'];

/** The ordinal of this question when it and every earlier one are the fixed ones; `null` otherwise. */
function followUpOrdinal(message: string): number | null {
  try {
    const { question, turns } = JSON.parse(message) as { question?: unknown; turns?: unknown };
    const asked = Array.isArray(turns) ? [...turns.map((turn: unknown) => isRecord(turn) ? turn.question : null), question] : [];
    return asked.length > 0 && asked.every((words) => typeof words === 'string' && RECORDING_FOLLOW_UPS.includes(words)) ? asked.length : null;
  } catch { return null; }
}

/**
 * 追问 under a recording launch: the review's own frozen binding, the named case and the fixed questions, through the same owner,
 * gate and protected ledger. A refusal sends nothing and is final; it never reaches the ordinary sender beside it.
 */
export function recordingFindingSend(deps: { readonly runtime: DeveloperLiveRuntime; readonly policy: LaunchPolicyProjection; readonly owner: Pick<FastRoleExecutionOwner, 'fork'>;
  readonly secretResolver: SecretResolver }): FindingSend {
  return async (binding, message, beforeSend, signal) => {
    const { runtime, policy } = deps, ordinal = followUpOrdinal(message);
    if (ordinal === null || !recordingEntryAdmitted(runtime.launch, policy, FINDING_TASK, binding)) {
      throw new StoreError('REVIEW_MODEL_UNAVAILABLE', '这次录制没有准入这条追问，未发送任何内容。');
    }
    const owner = deps.owner.fork(fastRoleLiveRoutes(runtime, policy, deps.secretResolver), () => beforeSend());
    const stop = (): void => owner.dispose();
    signal?.addEventListener('abort', stop, { once: true });
    try {
      signal?.throwIfAborted();
      return await owner.ask(FINDING_TASK, message, `question-${ordinal}`);
    } finally { signal?.removeEventListener('abort', stop); stop(); }
  };
}
