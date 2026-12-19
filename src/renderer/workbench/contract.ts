import type { ReviewRunScopeRequest, ReviewWorkspaceProjection } from '../../shared/protocol.js';
import type { ReturnedReviewRendererApi } from '../../shared/protocol/returned-review.js';
import type { DeliveryDraftApi } from '../../shared/protocol/delivery-drafts.js';
import type { BookBriefFields, BookBriefLaunchChoice, BookBriefProjection } from '../../shared/protocol/book-brief.js';
import type { LocalCheckOptions, ProcedureDefinitionPin } from '../../shared/protocol/procedures.js';
import type { ReviewLedgerDecisionChoice, ReviewLedgerProjection, ReviewLedgerSubject, ReviewLedgerWriteResult } from '../../shared/protocol/review-ledger.js';
import type { RuntimeExecutionConfig, TaskLaunchPreviewProjection } from '../../shared/runtime-execution-config.js';

/**
 * The review workbench's own boundary (Issue #1886; editor-surfaces §14). The store, the Preact view and the native view know only
 * these commands and this host: no view reaches the service, the store of the Book, the manuscript's DOM or an authorization. An
 * optional command that is absent is a capability this build does not have, and no control is shown for it.
 */
export interface WorkbenchScope {
  readonly bookId: string;
  readonly manuscriptId: string;
  readonly branchId: string;
}

/** 本书编辑简报 as the Book's record keeps it (#1872). Typed words stay raw here until a save or a start reads them. */
export type BriefView = Pick<BookBriefProjection, 'version' | 'fields' | 'offeredPeople'>;

export interface StartReady {
  readonly state: 'ready';
  readonly procedure: ProcedureDefinitionPin;
  readonly checks: ReadonlyArray<{ readonly checkId: string; readonly label: string; readonly unavailable: string | null }>;
  readonly readThrough: boolean;
  readonly categoryIds: ReadonlyArray<string>;
  readonly scope: ReviewRunScopeRequest;
  readonly localCheck: LocalCheckOptions;
  /** The exact text the editor confirmed has no chapter titles; the preview and the start carry it back. */
  readonly confirmedWithoutChapters?: string;
}

export interface ImportProblem { readonly message: string; readonly blockId: string | null }

/** Whether the whole Book may be reviewed as it stands (§13.1). */
export type StartPlan =
  | StartReady
  | { readonly state: 'needs-confirmation'; readonly message: string; /** What a confirmation names: the text this answer read. */ readonly manuscript: string | null }
  | { readonly state: 'blocked'; readonly problems: ReadonlyArray<ImportProblem> };

export interface StartRequest {
  readonly reviewModelTiers?: import('../../shared/runtime-execution-config.js').ReviewModelTiers;
  readonly plan: StartReady;
  /** The version the editor read, and what holds for this review alone. */
  readonly brief: BookBriefLaunchChoice | null;
  readonly maxTotalTokens: number | null;
  readonly executionConfig: RuntimeExecutionConfig;
  readonly rememberedChoice: boolean;
  readonly waitForNetwork: boolean;
}

export interface ReworkOffer {
  /** What it reads again, what it may cost and who receives it, said before anything is sent. */
  readonly statement: string;
  readonly permitted: boolean;
}

export interface WorkbenchCommands {
  readReview(reviewRunId: string | null): Promise<ReviewWorkspaceProjection>;
  readPlan(workspace: ReviewWorkspaceProjection, confirmedWithoutChapters: string | null): Promise<StartPlan>;
  previewStart(request: StartRequest): Promise<TaskLaunchPreviewProjection>;
  /** `previewed` is the `startReceipt` of the plan on screen: the service starts nothing when its recipients have moved. */
  start(request: StartRequest & { readonly previewed: string }, clientCommandId: string): Promise<ReviewWorkspaceProjection>;
  /** 先做本地检查: the local text check alone, which reads on this computer and sends nothing. */
  startLocalCheck(workspace: ReviewWorkspaceProjection, clientCommandId: string): Promise<ReviewWorkspaceProjection>;
  continueRun(reviewRunId: string): Promise<ReviewWorkspaceProjection>;
  readonly brief?: {
    read(): Promise<BriefView>;
    save(fields: BookBriefFields, expectedVersion: number): Promise<BriefView>;
  };
  readonly ledger?: {
    read(input: { readonly revisionId: string; readonly reviewRunId: string }): Promise<(ReviewLedgerProjection & { readonly syncPending?: boolean }) | null>;
    decide(input: {
      readonly ledgerId: string; readonly expectedRevision: number; readonly clientCommandId: string;
      readonly subject: ReviewLedgerSubject; readonly choice: ReviewLedgerDecisionChoice; readonly note: string | null;
    }): Promise<ReviewLedgerWriteResult>;
    /** Asks for another version of one judgement; `offer` reads nothing outside this computer. */
    readonly rework?: {
      offer(judgmentId: string, feedback: string): Promise<ReworkOffer>;
      send(judgmentId: string, feedback: string, clientCommandId: string): Promise<void>;
    };
  };
}

/** A part another owner mounts in the workbench, for exactly one Book, revision and review. */
export interface WorkbenchPartScope { readonly bookId: string; readonly revisionId: string; readonly runId: string }
/** Where the editor was inside the part, in the owner's own words; kept for them and handed back after a restart. */
export type WorkbenchPartPlace = Readonly<Record<string, string>>;
export interface WorkbenchPart {
  /** Writes what is unsaved. The workbench destroys the part only after this answers anything but `false`. */
  flush?(): Promise<unknown>;
  place?(): WorkbenchPartPlace | undefined;
  /** The ledger this part reads has a newer revision. */
  changed?(): void;
  /** A confirmed return changed the author draft while it was folded. */
  refresh?(): void;
  destroy(): void;
}
export type MountWorkbenchPart = (root: HTMLElement, scope: WorkbenchPartScope, resume: WorkbenchPartPlace | null) => WorkbenchPart;

export interface WorkbenchHost {
  /** Writes the manuscript's own edits; `false` while that cannot be done, for example during a composition. */
  settle(): Promise<boolean>;
  jump(blockId: string): Promise<boolean>;
  openComments(): void;
  /** The whole-Book outline tab: where a chapter problem is read in place. */
  openOutline(): void;
  openRun(reviewRunId: string): void;
  openSettings(): void;
  reimport(purpose?: 'return'): void;
  started(reviewRunId: string): void;
  setStatus(message: string, tone?: 'busy' | 'success' | 'error'): void;
  errorMessage(error: unknown, fallback: string): string;
  errorCode(error: unknown): string | null;
  /** 整理交付 (#1881) and 正文旁轻改 (#1885). Absent: no control is offered for them. */
  readonly mountDelivery?: MountWorkbenchPart;
  readonly returned?: (ReturnedReviewRendererApi & Pick<DeliveryDraftApi, 'changeDeliveryDraft'>) | undefined;
  readonly mountLightEdit?: MountWorkbenchPart;
}
