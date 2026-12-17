import type { ContentGap } from './editorial-content.js';
import type { RuleNote } from './rule-note.js';

/** One review of one version. Commands on this view carry only service-issued identities and the editor's choices. */
export interface LightEditScope {
  readonly bookId: string;
  readonly manuscriptId: string;
  readonly branchId: string;
  readonly reviewRunId: string;
  readonly revisionId: string;
}

export interface LightEditRange {
  readonly blockId: string;
  readonly fromGrapheme: number;
  readonly toGrapheme: number;
}

export interface LightEditRow extends LightEditRange {
  readonly id: string;
  readonly paragraph: number | null;
  /** Only the reviewed version's verified words. */
  readonly original: string | null;
  readonly proposed: string | null;
  readonly basis: string;
  readonly exclusion: string | null;
  /** The rules behind the exclusion, when one is (Issue #1935). */
  readonly ruleNote?: RuleNote;
}

export interface LightEditPreview {
  readonly previewId: string;
  readonly revisionLabel: string;
  readonly rows: readonly LightEditRow[];
  readonly batchUnavailable: string | null;
  readonly gaps: readonly ContentGap[];
}

export interface LightEditChoice {
  readonly previewId: string;
  readonly selectedIds: readonly string[];
}

export interface LightEditConfirmation {
  /** Also the idempotency key for the existing Apply receipt lookup. */
  readonly confirmationId: string;
  readonly selected: readonly LightEditRow[];
}

export interface LightEditChange extends LightEditScope {
  readonly ledgerRevisionId: string;
  readonly stepId: string;
  readonly effectId: string;
  readonly newRevisionId: string;
  readonly workingDigest: string;
  readonly journalSequence: number;
  readonly changes: readonly (LightEditRange & {
    readonly id: string;
    readonly markId: string;
    readonly resultingFromGrapheme: number;
    readonly resultingToGrapheme: number;
  })[];
}

export interface LightEditCommands {
  preview(): Promise<LightEditPreview>;
  prepare(choice: LightEditChoice): Promise<LightEditConfirmation>;
  confirm(confirmationId: string): Promise<LightEditChange>;
}
