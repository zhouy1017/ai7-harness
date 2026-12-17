import type { AgreementRef } from './returned-agreement.js';

/** Why one place was left as it is (Issue #1935; ADR 0115 §3; editor surfaces §13.9): one sentence, and the rules behind it. */
export interface RuleNoteEntry {
  /** `open` waits for the editor; `advice` could not be checked by the program. */
  readonly standing: 'governing' | 'overridden' | 'open' | 'advice';
  /** Where the rule comes from, in the editor's words. */
  readonly source: string;
  readonly text: string;
  readonly why: string | null;
}
export interface RuleNote {
  readonly outcome: 'hold' | 'undecided' | 'escalate' | 'ask-reopen' | 'ask-replace' | 'check-fact' | 'unclear';
  readonly reason: string;
  readonly entries: readonly RuleNoteEntry[];
  /** The exchange with the author that settled this place, which only the editor reopens. */
  readonly agreement: AgreementRef | null;
}

export const RULE_NOTE_SENTENCES = {
  overridden: '按本书例外保留，这次没有采用本社的通用写法。',
  kept: '按本书例外保留，这处先不改。',
  undecided: '两条要求互相矛盾，这里先不动。',
  escalate: '这处与强制规定不一致。原文已保留，请你裁定。',
  agreed: '这处和作者已经谈定。要重新打开吗？',
  settled: '这处和作者已经谈定。',
  reopened: '这处协商已重新打开。可以把原来的改法转为修改建议，再决定要不要用。',
  reopenedLater: '这处协商后来重新打开了。',
  unclear: '不能确定这条要求是否适用，批量修改先跳过这里。',
  fact: '这处与查到的事实不一致，请先核查，原文没有改动。',
} as const;
export const AGREEMENT_SETTLED = 'AGREEMENT_SETTLED';
