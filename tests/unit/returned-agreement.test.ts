import { expect, it } from 'vitest';
import { agreementActions, nextAgreementState } from '../../src/service/returned/agreement-state.js';
import type { AgreementAction, AgreementState } from '../../src/shared/protocol/returned-agreement.js';

const actions: AgreementAction[] = ['propose', 'object', 'agree', 'retain', 'escalate', 'reopen'];

it('requires the editor to propose first, and makes reopening the only way out of either lock', () => {
  const cases: [AgreementState | null, Partial<Record<AgreementAction, AgreementState>>][] = [
    [null, { propose: 'proposed' }],
    ['proposed', { object: 'objected', agree: 'consensus', retain: 'retained', escalate: 'escalated' }],
    ['objected', { agree: 'consensus', retain: 'retained', escalate: 'escalated' }],
    ['consensus', { reopen: 'proposed' }],
    ['retained', { reopen: 'proposed' }],
    ['escalated', { reopen: 'proposed' }],
  ];
  for (const [state, allowed] of cases) {
    expect(agreementActions(state)).toEqual(Object.keys(allowed));
    for (const action of actions) {
      if (allowed[action]) expect(nextAgreementState(state, action)).toBe(allowed[action]);
      else expect(() => nextAgreementState(state, action)).toThrow(expect.objectContaining({ code: 'AGREEMENT_ACTION_INVALID' }));
    }
  }
});
