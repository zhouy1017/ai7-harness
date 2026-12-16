import type { ReviewExecutionLaunchInput, TaskLaunchPreviewProjection } from '../runtime-execution-config.js';
import type { LocalCheckOptions } from './procedures.js';
import type { ReturnedIdentityComparison, ReturnedIdentityItem } from './returned-identity.js';
import type { ReturnedPremiseItem } from './returned-premises.js';
import type { ReviewLedgerGap, ReviewLedgerSubject, ReviewLedgerWriteResult } from './review-ledger.js';
import type { ReviewWorkspaceProjection } from './review-runs.js';

/** The four identities of the editor's confirmation. None of the evidence, scope or locks comes from the caller. */
export interface ContinuationKey {
  readonly bookId: string;
  readonly exportId: string;
  readonly reimportRecordId: string;
  readonly revisionId: string;
}

export interface ContinuationDecision {
  readonly identity: ReturnedIdentityItem;
  readonly premises: ReturnedPremiseItem;
  readonly state: 'review' | 'locked' | 'eligible' | 'carried' | 'decided';
  readonly reason: string;
  readonly next: string;
  readonly locks: readonly { exportId: string; threadId: string; revision: number }[];
}

export interface ContinuationInspection {
  readonly delivered: ReturnedIdentityComparison['delivered'];
  readonly returned: ReturnedIdentityComparison['returned'];
  readonly decisions: readonly ContinuationDecision[];
  /** One-based paragraph positions, including neighbours and the primary places of affected decisions. */
  readonly affected: { readonly before: readonly number[]; readonly after: readonly number[] };
  /** Only a new whole review can answer for delivery. Null until there is one. */
  readonly coverage: null | { readonly complete: boolean; readonly deliverable: boolean; readonly gaps: readonly ReviewLedgerGap[] };
  readonly next: string;
}

export type InspectContinuationInput = ContinuationKey & { readonly reviewRunId?: string };
export type PreviewContinuationInput = ContinuationKey & Pick<ReviewExecutionLaunchInput,
  'executionConfig' | 'rememberedChoice' | 'brief' | 'evidenceAssuranceLevel' | 'planEdits' | 'skills' | 'startWhen' | 'confirmedWithoutChapters'> &
  { readonly localCheck: LocalCheckOptions };
export type LaunchContinuationInput = PreviewContinuationInput & { readonly clientCommandId: string; readonly previewed: string };
export interface CarryContinuationInput extends ContinuationKey {
  readonly reviewRunId: string;
  readonly subject: ReviewLedgerSubject;
  readonly expectedOldRevision: number;
  readonly expectedRevision: number;
  readonly clientCommandId: string;
}

export interface ContinuationCheck {
  readonly checkId: string;
  readonly label: string;
  readonly reason: string;
  readonly recomputed: readonly number[];
  readonly reused: readonly { unitOrdinal: number; revisionId: string; sourceUnitOrdinal: number }[];
}

export interface ContinuationPreview {
  readonly plan: TaskLaunchPreviewProjection & { readonly startReceipt: string };
  readonly checks: readonly ContinuationCheck[];
}

export interface ContinuationOperationMap {
  inspectContinuation: { input: InspectContinuationInput; output: ContinuationInspection };
  previewContinuation: { input: PreviewContinuationInput; output: ContinuationPreview };
  launchContinuation: { input: LaunchContinuationInput; output: ReviewWorkspaceProjection };
  carryContinuation: { input: CarryContinuationInput; output: ReviewLedgerWriteResult };
}
