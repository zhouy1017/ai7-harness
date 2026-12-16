import type { AgreementAction, AgreementState } from '../../shared/protocol/returned-agreement.js';
import { requireStore } from '../store-records.js';

const transitions: Record<AgreementState | 'initial', Partial<Record<AgreementAction, AgreementState>>> = {
  initial: { propose: 'proposed' },
  proposed: { object: 'objected', agree: 'consensus', retain: 'retained', escalate: 'escalated' },
  objected: { agree: 'consensus', retain: 'retained', escalate: 'escalated' },
  consensus: { reopen: 'proposed' },
  retained: { reopen: 'proposed' },
  escalated: { reopen: 'proposed' },
};

export function agreementActions(state: AgreementState | null): AgreementAction[] {
  return Object.keys(transitions[state ?? 'initial']) as AgreementAction[];
}

export function nextAgreementState(state: AgreementState | null, action: AgreementAction): AgreementState {
  requireStore(agreementActions(state).includes(action), 'AGREEMENT_ACTION_INVALID',
    state === null ? '请先登记送达的编辑提议。' : state === 'proposed' || state === 'objected'
      ? '当前状态不能这样记录，请重新打开协商历史，选择可用的操作。' : '这项已有结论，如需再谈，请先明确重开。');
  return transitions[state ?? 'initial'][action]!;
}
