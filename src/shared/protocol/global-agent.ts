import type { BookPersonRole, BookSignature } from './person-identity.js';
import type { DialogueAttemptProjection, SelectedPolicyIdentity, TrustedOperationalScope, MODEL_SERVICE_SETUP_REQUIRED_REASON } from '../protocol.js';

export const GLOBAL_AGENT_POLICY_BLOCKED = '当前处理策略未允许' as const;
export const GLOBAL_AGENT_TITLE = '全域智能体（记忆与全局指导）' as const;
export type LearningSupervisionScope =
  | { readonly kind: 'house' }
  | { readonly kind: 'book'; readonly bookId: string }
  | { readonly kind: 'category'; readonly categoryId: string };
/** The confirmed person a rule belongs to (Issue #1935; ADR 0116 §4). It reaches the Books that person signs, from this time on. */
export interface RulePerson { readonly role: BookPersonRole; readonly personId: string; readonly attachedAt: string }
/** A signature the editor picked: the service reads whose it is. `null` on a correction leaves the rule with the person it has. */
export interface PersonRuleScopeInput { readonly kind: 'person'; readonly role: BookPersonRole; readonly signature: BookSignature | null }
/** A person a rule can be written for, and the Books it would reach. */
export interface RulePersonChoice { readonly role: BookPersonRole; readonly signature: BookSignature; readonly names: ReadonlyArray<string>; readonly books: ReadonlyArray<string>;
  /** Books this person signs with somebody else, where who is responsible is not settled: no rule of theirs is used there. */
  readonly unclear: ReadonlyArray<string> }
export interface GlobalMemoryPin {
  readonly itemId: string;
  readonly revisionId: string;
}
export interface GlobalMemoryItem extends GlobalMemoryPin {
  readonly kind: 'preference' | 'memory';
  readonly text: string;
  readonly categoryId: string;
  readonly bookId: string | null;
  readonly state: 'proposed' | 'active' | 'inactive' | 'frozen';
  /** Only a rule the editor wrote for a person; then `bookId` is `null` and it is no House rule. */
  readonly person?: RulePerson;
  /** On `inspectGlobalAgent`'s items only: who that is, and the Books the rule holds in now. No Book means it is paused. */
  readonly reach?: Pick<RulePersonChoice, 'names' | 'books' | 'unclear'>;
  readonly lineage: ReadonlyArray<GlobalMemoryPin>;
  /** 审阅偏好's row facts (Issue #1655), on `preference` items of `inspectGlobalAgent` only; never sent with a question. */
  readonly row?: import('./learning.js').ReviewPreferenceRow;
}
export interface RecordLearningSupervisionInput {
  /** Required for memory /2 targets; legacy preference actions keep their historical contract. */
  readonly actionId?: string;
  readonly operation: 'create' | 'merge' | 'correct' | 'deactivate' | 'supervise';
  readonly targets: ReadonlyArray<GlobalMemoryPin>;
  readonly scope: LearningSupervisionScope | PersonRuleScopeInput;
  readonly text: string;
  readonly categoryId: string;
  readonly effect: 'guide' | 'freeze' | 'correct';
}
/** A stored directive may also hold 重新启用 / 删除 of one preference line, written only by those requests (Issue #1655). */
export interface StoredLearningSupervisionInput extends Omit<RecordLearningSupervisionInput, 'operation' | 'scope'> {
  readonly scope: LearningSupervisionScope | ({ readonly kind: 'person' } & RulePerson);
  readonly operation: RecordLearningSupervisionInput['operation'] | 'reactivate' | 'retire';
}
export interface LearningSupervisionDirective extends StoredLearningSupervisionInput {
  readonly schema: 'ai7.learning-supervision-directive/1';
  readonly actor: 'editor';
  readonly directiveId: string;
  readonly ordinal: number;
  readonly supersedes: string | null;
  readonly operationalScope: TrustedOperationalScope;
  readonly recordedAt: string;
}
/** An exact procedure-library version the editor lists for one scoped turn (#1171). */
export interface GlobalAgentProcedurePin {
  readonly procedureId: string;
  readonly version: number;
  readonly digest: string;
}
/** What the editor explicitly lists beyond memory: Books by id, procedures by exact version. Absent: the no-tools dialogue. */
export interface GlobalAgentScopeInput {
  readonly bookIds: ReadonlyArray<string>;
  readonly procedures: ReadonlyArray<GlobalAgentProcedurePin>;
}
/** The scope as pinned and sent: each Book at its exact current revision, each procedure at its listed version. */
export interface GlobalAgentScope {
  readonly books: ReadonlyArray<{ readonly bookId: string; readonly title: string; readonly manuscriptId: string; readonly revisionId: string }>;
  readonly procedures: ReadonlyArray<GlobalAgentProcedurePin & { readonly title: string }>;
}
export interface GlobalAgentProcedure extends GlobalAgentProcedurePin {
  readonly title: string;
  readonly editorInstruction: string;
  readonly stages: ReadonlyArray<{ readonly stageType: string; readonly label: string }>;
}
/** One local tool call of a scoped attempt, read back from the Harness Session Ledger. */
export interface GlobalAgentToolCall {
  readonly attemptId: string;
  readonly callId: string;
  readonly tool: string;
  readonly arguments: string;
  readonly outcome: 'returned' | 'refused' | 'pending';
  readonly result: string | null;
}
/** A proposal the model returned through `propose_learning_supervision`; only the editor's confirmation records it. */
export interface GlobalAgentSupervisionProposal {
  readonly attemptId: string;
  readonly callId: string;
  readonly input: RecordLearningSupervisionInput;
}
export interface GlobalAgentDialogueProjection {
  readonly scope?: GlobalAgentScope;
  readonly toolCalls?: ReadonlyArray<GlobalAgentToolCall>;
  readonly supervisionProposals?: ReadonlyArray<GlobalAgentSupervisionProposal>;
  readonly dialogueId: string;
  readonly bookId: null;
  readonly question: string | null;
  readonly sources: ReadonlyArray<GlobalMemoryPin>;
  readonly askedAt: string;
  /** Read from the Harness message, never a second transcript. */
  readonly sentSources?: ReadonlyArray<GlobalMemoryPin & { readonly text: string }>;
  readonly provider?: { readonly route: string; readonly model: string; readonly policyRuleId: string } | null;
  readonly submissions?: ReadonlyArray<{
    readonly attemptId: string;
    readonly question: string;
    readonly sources: ReadonlyArray<GlobalMemoryPin & { readonly text: string }>;
    readonly kept: string | null;
    readonly provider: { readonly route: string; readonly model: string; readonly policyRuleId: string } | null;
  }>;
  readonly attempts: ReadonlyArray<DialogueAttemptProjection>;
  readonly actions: { readonly stop: boolean; readonly continue: boolean; readonly regenerate: boolean };
}
export interface GlobalAgentProjection {
  readonly operationalScope: TrustedOperationalScope;
  readonly dialogueState: typeof GLOBAL_AGENT_POLICY_BLOCKED | typeof MODEL_SERVICE_SETUP_REQUIRED_REASON | 'available';
  /** Whether the scoped tool dialogue is admitted for this launch; it never falls back to the no-tools rule. */
  readonly scopedDialogueState?: typeof GLOBAL_AGENT_POLICY_BLOCKED | typeof MODEL_SERVICE_SETUP_REQUIRED_REASON | 'available';
  /** The procedure library's current enabled versions, for inspection and explicit listing. */
  readonly procedures?: ReadonlyArray<GlobalAgentProcedure>;
  readonly explanation: string;
  readonly categories: ReadonlyArray<{ readonly categoryId: string; readonly label: string }>;
  readonly books: ReadonlyArray<{ readonly bookId: string; readonly title: string }>;
  readonly items: ReadonlyArray<GlobalMemoryItem>;
  readonly people?: ReadonlyArray<RulePersonChoice>;
  readonly sourceCandidates?: ReadonlyArray<GlobalAgentSourceCandidate>;
  readonly directives: ReadonlyArray<LearningSupervisionDirective>;
  readonly history: ReadonlyArray<GlobalAgentDialogueProjection>;
}
export interface AskGlobalAgentInput {
  readonly question: string;
  readonly sources: ReadonlyArray<GlobalMemoryPin>;
  readonly scope?: GlobalAgentScopeInput;
  readonly disclosureSha256?: string;
}
export interface GlobalAgentSourceCandidate extends GlobalMemoryPin {
  readonly kind: 'preference' | 'memory' | 'supervision';
  readonly title: string;
  readonly text: string;
}
export type PrepareGlobalAgentTurnInput =
  | { readonly kind: 'ask'; readonly question: string; readonly sources: ReadonlyArray<GlobalMemoryPin>; readonly scope?: GlobalAgentScopeInput }
  | { readonly kind: 'continue' | 'regenerate'; readonly dialogueId: string; readonly attemptId: string; readonly sources?: ReadonlyArray<GlobalMemoryPin> };
export interface GlobalAgentDisclosure {
  /** A scoped turn: the pinned Books and procedures, and the exact local tools the model may call (no shell, file or network tool). */
  readonly scope?: GlobalAgentScope & { readonly tools: ReadonlyArray<string> };
  readonly textProcessing?: 'qualified-original-fields';
  readonly selectedPolicyIdentity?: SelectedPolicyIdentity;
  readonly retainedInfluences?: ReadonlyArray<GlobalMemoryPin & { readonly textSha256: string; readonly title: string;
    readonly kind: GlobalAgentSourceCandidate['kind'] }>;
  readonly question: string;
  readonly sources: ReadonlyArray<GlobalAgentSourceCandidate>;
  readonly kept: string | null;
  readonly provider: { readonly route: string; readonly model: string; readonly policyRuleId: string };
  readonly sha256: string;
}
export interface GlobalAgentAttemptInput { readonly dialogueId: string; readonly attemptId: string; readonly disclosureSha256?: string; readonly sources?: ReadonlyArray<GlobalMemoryPin> }
export interface GlobalAgentOperations {
  prepareGlobalAgentTurn: { input: PrepareGlobalAgentTurnInput; output: GlobalAgentDisclosure };
  inspectGlobalAgentDialogue: { input: { dialogueId: string }; output: GlobalAgentDialogueProjection };
  stopGlobalAgentAnswer: { input: GlobalAgentAttemptInput; output: GlobalAgentDialogueProjection };
  continueGlobalAgentAnswer: { input: GlobalAgentAttemptInput; output: GlobalAgentDialogueProjection };
  regenerateGlobalAgentAnswer: { input: GlobalAgentAttemptInput; output: GlobalAgentDialogueProjection };
  inspectGlobalAgent: { input: Record<string, never>; output: GlobalAgentProjection };
  recordLearningSupervision: { input: RecordLearningSupervisionInput; output: GlobalAgentProjection };
  askGlobalAgent: { input: AskGlobalAgentInput; output: GlobalAgentDialogueProjection };
}
export interface GlobalAgentRendererApi {
  prepareGlobalAgentTurn(input: PrepareGlobalAgentTurnInput): Promise<GlobalAgentDisclosure>;
  inspectGlobalAgentDialogue(input: { dialogueId: string }): Promise<GlobalAgentDialogueProjection>;
  stopGlobalAgentAnswer(input: GlobalAgentAttemptInput): Promise<GlobalAgentDialogueProjection>;
  continueGlobalAgentAnswer(input: GlobalAgentAttemptInput): Promise<GlobalAgentDialogueProjection>;
  regenerateGlobalAgentAnswer(input: GlobalAgentAttemptInput): Promise<GlobalAgentDialogueProjection>;
  inspectGlobalAgent(): Promise<GlobalAgentProjection>;
  recordLearningSupervision(input: RecordLearningSupervisionInput): Promise<GlobalAgentProjection>;
  askGlobalAgent(input: AskGlobalAgentInput): Promise<GlobalAgentDialogueProjection>;
}
