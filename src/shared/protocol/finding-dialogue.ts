import type { BaselineAnalysisExecutionBindingProjection } from './analysis-plan.js';

export interface ReviewFindingIdentity {
  readonly reviewRunId: string;
  readonly findingId: string;
}

interface ReviewFindingDialogueTurnBase extends ReviewFindingIdentity {
  readonly turnId: string;
  readonly ordinal: number;
  readonly clientCommandId: string;
  readonly basedOnRevisionId: string | null;
  readonly binding: BaselineAnalysisExecutionBindingProjection;
  readonly usage?: import('./model-roles.js').ModelTextAttemptProvenance['usage'];
  readonly question: string;
  readonly recordedAt: string;
}

export type ReviewFindingDialogueTurn = ReviewFindingDialogueTurnBase & (
  { readonly outcome: 'explanation' | 'revision'; readonly answer: string } |
  { readonly outcome: 'outcome-unknown'; readonly answer: null }
);

export interface ReviewFindingRevision extends ReviewFindingIdentity {
  readonly revisionId: string;
  readonly ordinal: number;
  readonly turnId: string;
  readonly previousRevisionId: string | null;
  readonly observation: string;
  readonly replacement: string | null;
  readonly recordedAt: string;
}

export interface ReviewFindingAdoption extends ReviewFindingIdentity {
  /** null identifies the original finding. */
  readonly revisionId: string | null;
  readonly effectId: string;
  readonly recordedAt: string;
}

export type ReviewFindingFeedbackTarget =
  | { readonly kind: 'turn'; readonly turnId: string }
  | { readonly kind: 'revision'; readonly revisionId: string };

export interface ReviewFindingDialogueProjection {
  readonly finding: ReviewFindingIdentity;
  readonly turns: readonly ReviewFindingDialogueTurn[];
  readonly revisions: readonly ReviewFindingRevision[];
  readonly adoption: ReviewFindingAdoption | null;
  /** The words that adoption wrote where they were neither 原建议 nor a 修正 (#1958 B1), an undone one included. */
  readonly adoptedWording?: import('./review-runs.js').ReviewFindingWritten;
  readonly stale: boolean;
  readonly pending: boolean;
  readonly rememberUnavailable: string | null;
  readonly rememberedTarget: ReviewFindingFeedbackTarget | null;
  readonly nextTurnOrdinal: number | null;
}

export interface FindingDialogueOperations {
  inspectReviewFindingDialogue: {
    input: ReviewFindingIdentity & { afterTurnOrdinal?: number };
    output: ReviewFindingDialogueProjection;
  };
  followUpReviewFinding: {
    input: ReviewFindingIdentity & { clientCommandId: string; question: string; basedOnRevisionId: string | null };
    output: ReviewFindingDialogueProjection;
  };
  adoptReviewFindingRevision: {
    input: ReviewFindingIdentity & { clientCommandId: string; revisionId: string | null };
    output: ReviewFindingAdoption;
  };
  rememberReviewFindingFeedback: {
    input: ReviewFindingIdentity & { target: ReviewFindingFeedbackTarget };
    output: { state: 'recorded' | 'already-recorded' | 'ineligible'; target: ReviewFindingFeedbackTarget };
  };
}

export const FINDING_DIALOGUE_OPERATIONS = [
  'inspectReviewFindingDialogue', 'followUpReviewFinding', 'adoptReviewFindingRevision', 'rememberReviewFindingFeedback',
] as const satisfies readonly (keyof FindingDialogueOperations)[];

/** The card's four members (#1770 C2): the operations exactly as typed; the main process holds each to the window's Book. */
export type FindingDialogueRendererApi = {
  [K in keyof FindingDialogueOperations]: (input: FindingDialogueOperations[K]['input']) => Promise<FindingDialogueOperations[K]['output']>;
};

export const FINDING_DIALOGUE_CHANNELS = {
  inspectReviewFindingDialogue: 'ai7:review-finding:inspect', followUpReviewFinding: 'ai7:review-finding:follow-up',
  adoptReviewFindingRevision: 'ai7:review-finding:adopt', rememberReviewFindingFeedback: 'ai7:review-finding:remember',
} as const satisfies Record<keyof FindingDialogueOperations, string>;
