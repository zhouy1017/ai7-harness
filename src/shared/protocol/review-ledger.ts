import type { ReviewFindingSeverity, ReviewFindingStatus, ReviewScopeKind } from './review-runs.js';
import type { ReviewQuotationLevel, ReviewQuotationProjection } from './review-quotation.js';
import type { EditorialMarkBasisProjection } from './editorial-marks.js';

/**
 * 统一审阅底账 (Issue #1880; ADR 0113 §§3–5): what the three delivery views, the read-through and the workbench read of one Full
 * Manuscript Review. Import this file directly; `protocol.ts` does not re-export it until the IPC slice does.
 *
 * Keys. One ledger is one whole-manuscript review: it is named by `ledgerId`, and by `(bookId, primaryReviewRunId)`. It is bound
 * to one `manuscriptRevisionId` and never moves to another. A later Run on the same revision may fill its gaps and is then one of
 * its `contributors`. Members keep their own `(reviewRunId, findingId)`; `memberId` only names them inside the ledger.
 */
export const REVIEW_LEDGER_SCHEMA = 'ai7.review-ledger/1' as const;

/** The five members of 全文审校 v1 (docs/development/builtin-content.md) that every Full Manuscript Review owes. */
export const REVIEW_LEDGER_REQUIRED_SCANS = [
  { checkId: 'local-text-check', label: '确定性检查' },
  { checkId: 'typos-and-usage', label: '错别字与规范用语' },
  { checkId: 'style-and-format', label: '体例与格式' },
  { checkId: 'plot-consistency', label: '情节逻辑与前后一致' },
  { checkId: 'factual-review', label: '事实核查' },
] as const;
/** Offered only where the Book gives them something to compare. They are reported beside the required set and decide nothing in it. */
export const REVIEW_LEDGER_CONDITIONAL_SCANS = [
  { checkId: 'series-consistency', label: '书系一致性' },
  { checkId: 'cross-deliverable-consistency', label: '跨交付物一致性' },
] as const;
/** The second track: every chapter read as manuscript text. */
export const REVIEW_LEDGER_READ_THROUGH = { checkId: 'read-through', label: '按章通读' } as const;

export type ReviewLedgerCoverageState =
  | 'planned' | 'running' | 'done-with-findings' | 'done-no-findings' | 'not-applicable' | 'needs-verification' | 'unfinished';

export const REVIEW_LEDGER_COVERAGE_LABELS = {
  planned: '尚未开始',
  running: '正在检查',
  'done-with-findings': '完成，有发现',
  'done-no-findings': '完成，没有发现',
  'not-applicable': '不适用',
  'needs-verification': '待核',
  unfinished: '未完成',
} as const satisfies Record<ReviewLedgerCoverageState, string>;

/** A check in one of these has a stated result. 待核 is one of them and is always disclosed with the delivery. */
export const REVIEW_LEDGER_TERMINAL_STATES: readonly ReviewLedgerCoverageState[] =
  ['done-with-findings', 'done-no-findings', 'not-applicable', 'needs-verification'];

/** How a gap may be continued. Only the first two send anything, and only after the editor starts them. */
export type ReviewLedgerResume = 'continue-run' | 'supplement-run' | 'wait' | 'reconcile-first' | 'new-review' | 'unavailable';

export const REVIEW_LEDGER_RESUME_LABELS = {
  'continue-run': '可在原审阅中继续，只做没有完成的部分',
  'supplement-run': '原审阅的这一部分已结束；需对同一稿次补审',
  wait: '正在进行，完成后自动计入',
  'reconcile-first': '上次请求的结果未知；先核对结果，不自动重发',
  'new-review': '稿件已改动；需对当前稿件新建全面审阅',
  unavailable: '这一项还没有可用的执行入口',
} as const satisfies Record<ReviewLedgerResume, string>;

/** One contiguous run of paragraphs of the bound revision, with what one check made of it. */
export interface ReviewLedgerInterval {
  readonly startPosition: number;
  readonly endPosition: number;
  readonly fromBlockId: string;
  readonly toBlockId: string;
  readonly blocks: number;
  readonly graphemes: number;
  readonly state: ReviewLedgerCoverageState;
  /** Why it is not simply done; `null` for a finished interval. */
  readonly reason: string | null;
  /** A classified code for a gap, as the owner recorded it; `null` elsewhere. */
  readonly code: string | null;
  readonly resume: ReviewLedgerResume | null;
  /** The Run whose result covers the interval; `null` when none does. */
  readonly source: null | { readonly reviewRunId: string; readonly resultSetRevisionId: string | null; readonly unitOrdinal: number | null; readonly reused: boolean;
    readonly reusedFrom?: { readonly revisionId: string; readonly unitOrdinal: number } };
}

/** One Run's part in a check: which Task, result and versions answered for it. */
export interface ReviewLedgerContributor {
  readonly reviewRunId: string;
  readonly runOrdinal: number;
  readonly scopeKind: ReviewScopeKind;
  readonly categoryId: string;
  readonly runRecordId: string | null;
  readonly resultSetRevisionId: string | null;
  readonly contractVersion: string | null;
  readonly configurationDigest: string;
  readonly procedure: null | { readonly procedureId: string; readonly version: number; readonly digest: string };
}

export interface ReviewLedgerCheck {
  readonly checkId: string;
  readonly label: string;
  readonly track: 'scan' | 'read-through';
  /** A check outside the required set is kept and shown, and never decides whether the review is complete. */
  readonly required: boolean;
  readonly state: ReviewLedgerCoverageState;
  readonly reason: string | null;
  readonly findingCount: number;
  /** Every paragraph of the revision exactly once, in order. */
  readonly intervals: ReadonlyArray<ReviewLedgerInterval>;
  readonly coverage: { readonly blocks: number; readonly coveredBlocks: number; readonly graphemes: number; readonly coveredGraphemes: number };
  readonly contributors: ReadonlyArray<ReviewLedgerContributor>;
}

/** 按章通读 of one chapter. Search hits, scan units and synopses never make it `read`. */
export interface ReviewLedgerChapter {
  readonly chapterBlockId: string;
  readonly title: string | null;
  readonly level: number | null;
  readonly startPosition: number;
  readonly endPosition: number;
  readonly state: 'read' | 'partly-read' | 'summary-only' | 'unread';
  readonly stateLabel: string;
  readonly blocks: number;
  readonly readBlocks: number;
}

export const REVIEW_LEDGER_CHAPTER_LABELS = {
  read: '已通读原文', 'partly-read': '只读了一部分原文', 'summary-only': '只读到摘要', unread: '未通读',
} as const satisfies Record<ReviewLedgerChapter['state'], string>;

/** A place named by a finding, judgement, premise or counterexample, before the ledger fetched its text. */
export interface ReviewLedgerAnchorInput {
  readonly blockId: string;
  readonly fromGrapheme: number;
  readonly toGrapheme: number;
  /** What the producer says stands there. It is compared and never shown as 原文. */
  readonly expectedText?: string;
}

/**
 * A place with the words the program fetched from the bound revision, judged as every other surface judges them (Issue #1862).
 * Only `verbatim` may be presented as 原文 or carry a delivery. `candidates` stand in the manuscript more than once and wait for the
 * editor's choice, `context` knows the paragraph only, and `unlocated` has nothing to show; `quotation` says which places, what
 * paragraph or why.
 */
export interface ReviewLedgerAnchor {
  readonly state: ReviewQuotationLevel;
  readonly blockId: string | null;
  readonly position: number | null;
  readonly fromGrapheme: number | null;
  readonly toGrapheme: number | null;
  /** The manuscript's words for `verbatim` and `candidates`; `null` for the other two. */
  readonly text: string | null;
  readonly quotation: ReviewQuotationProjection;
}

/** One check hit. An excluded one was reported by the check but could not be placed on the manuscript; it stays a member. */
export interface ReviewLedgerMember {
  readonly memberId: string;
  readonly kind: 'finding' | 'excluded';
  readonly checkId: string;
  readonly checkLabel: string;
  /** Every Run of this ledger, or the earlier Run a reused result came from, that recorded the same hit. Never empty for a finding. */
  readonly sources: ReadonlyArray<{ readonly reviewRunId: string; readonly findingId: string; readonly ordinal: number; readonly markId: string | null }>;
  readonly severity: ReviewFindingSeverity | null;
  readonly output: 'change-suggestion' | 'annotation';
  readonly riskPoint: boolean;
  /** 可确认的机械项: an exact, unambiguous replacement of a check whose suggestions may be applied together. */
  readonly mechanical: boolean;
  readonly note: string;
  readonly replacement: string | null;
  readonly clauseRef: string | null;
  readonly stateLine: string | null;
  readonly basis: ReadonlyArray<EditorialMarkBasisProjection>;
  readonly anchor: ReviewLedgerAnchor;
  /** Other passages the hit's own record names, so that changing one of them asks for the hit again. */
  readonly relatedBlockIds: ReadonlyArray<string>;
  /** The outside materials its check was given or its result cites, as the Task and the result record them. */
  readonly relies: ReadonlyArray<ReviewLedgerSourceRef>;
  /** Earlier records kept no premises: `null` reads 「未记录依据」 and nothing is filled in. */
  readonly premises: null;
}

export interface ReviewLedgerStatement<Anchor = ReviewLedgerAnchor> {
  readonly statement: string;
  readonly anchor: Anchor | null;
}

/**
 * A material outside the manuscript that a premise or a check's result rests on. Its owner is asked on every read whether this Book
 * may still use it; one that is withdrawn, moved, another Book's or unreadable sends back whatever rests on it.
 */
export interface ReviewLedgerSourceRef {
  /** A 资料库 item, one 书系知识 revision, the whole 书系 scope a Task was given (`id` is its Task Intent), or one retained external source. */
  readonly kind: 'library-material' | 'series-knowledge' | 'series-scope' | 'research-evidence';
  readonly id: string;
  /** The exact version used, by digest: the material's index, or the source's captured text. */
  readonly pin?: string;
  /** When it was used; a restriction recorded after that reaches the result. Without it, the review's own start counts. */
  readonly usedAt?: string;
}

export type ReviewLedgerPremise<Anchor = ReviewLedgerAnchor> = ReviewLedgerStatement<Anchor> & { readonly source: ReviewLedgerSourceRef | null };

/** What a producer (the read-through, #1884) hands over. `judgmentKey` is stable: the same key later is a new version of it. */
export interface ReviewLedgerJudgmentInput {
  readonly judgmentKey: string;
  /** `candidate` is a proposal nobody has tested; `downgraded` and `withdrawn` keep the judgement and say what became of it. */
  readonly standing: 'standing' | 'candidate' | 'downgraded' | 'withdrawn';
  readonly standingReason: string | null;
  readonly severity: ReviewFindingSeverity;
  /** 主张 */
  readonly claim: string;
  readonly primaryAnchors: ReadonlyArray<ReviewLedgerAnchorInput>;
  /** The findings it rests on, by Run identity; none is valid. */
  readonly findings: ReadonlyArray<{ readonly reviewRunId: string; readonly findingId: string }>;
  /** 前提; `null` when the producer recorded none, which is shown as such. */
  readonly premises: ReadonlyArray<ReviewLedgerPremise<ReviewLedgerAnchorInput>> | null;
  /** 最强反例 */
  readonly counterexample: ReviewLedgerStatement<ReviewLedgerAnchorInput> | null;
  /** 不改会怎样 */
  readonly risk: string | null;
  /** 对外措辞, kept apart from everything above and never derived from it. */
  readonly outwardWording: string | null;
}

export interface ReviewLedgerJudgment {
  readonly judgmentId: string;
  readonly judgmentKey: string;
  readonly producer: 'read-through' | 'run-synthesis';
  /** The outside materials its producing Task was given. The ones of its premises and its findings count as well. */
  readonly relies: ReadonlyArray<ReviewLedgerSourceRef>;
  readonly standing: ReviewLedgerJudgmentInput['standing'];
  readonly standingReason: string | null;
  readonly severity: ReviewFindingSeverity;
  readonly claim: string;
  readonly primaryAnchors: ReadonlyArray<ReviewLedgerAnchor>;
  readonly memberIds: ReadonlyArray<string>;
  readonly premises: ReadonlyArray<ReviewLedgerPremise> | null;
  readonly counterexample: ReviewLedgerStatement | null;
  readonly risk: string | null;
  readonly outwardWording: string | null;
}

export const REVIEW_LEDGER_UNRECORDED_PREMISES = '未记录依据' as const;

export interface ReviewLedgerSubject {
  readonly kind: 'member' | 'judgment';
  readonly id: string;
}

/** `withdraw` returns the item to 未决定; the decision it withdraws stays in the history. None of these writes the manuscript. */
export type ReviewLedgerDecisionChoice = 'accept' | 'keep-here' | 'reject' | 'withdraw';

export const REVIEW_LEDGER_DECISION_LABELS = {
  accept: '接受', 'keep-here': '本处保留', reject: '拒绝', withdraw: '撤回决定',
} as const satisfies Record<ReviewLedgerDecisionChoice, string>;

export interface ReviewLedgerDecision {
  readonly carriedFrom?: { readonly ledgerId: string; readonly revision: number; readonly subject: ReviewLedgerSubject;
    readonly exportId: string; readonly reimportRecordId: string; readonly confirmationId: string };
  readonly choice: ReviewLedgerDecisionChoice;
  readonly note: string | null;
  readonly revision: number;
  readonly recordedAt: string;
  readonly previous: ReviewLedgerDecisionChoice | null;
}

/** Why an item asks to be looked at again. The item, its text and its decision all stay. */
export interface ReviewLedgerRecheck {
  readonly cause: 'manuscript-changed' | 'neighbour-changed' | 'premise-changed' | 'scope-unknown' | 'source-withdrawn' | 'premise-unverified' | 'judgment-revised';
  readonly detail: string;
  /** What lets the item stand again. */
  readonly recovery: string;
}

/** An item with everything the ledger adds to it. `decision` is `null` until the editor chooses: nothing is preselected. */
export interface ReviewLedgerStanding {
  readonly decision: ReviewLedgerDecision | null;
  readonly recheck: ReadonlyArray<ReviewLedgerRecheck>;
  /** May the item go into a delivery, and if not, why not. A rejected or kept item is simply not offered. */
  readonly delivery: { readonly eligible: boolean; readonly reason: string | null };
}

export type ReviewLedgerMemberProjection = ReviewLedgerMember & ReviewLedgerStanding & {
  /** What the existing card already records for the finding, read now and owned there: muting it removes no member. */
  readonly handling: null | { readonly status: ReviewFindingStatus; readonly detail: string;
    /** The words the editor decided on where they are not `replacement` (#1958 B1). */
    readonly written?: import('./review-runs.js').ReviewFindingWritten };
};
export type ReviewLedgerJudgmentProjection = ReviewLedgerJudgment & ReviewLedgerStanding;

export interface ReviewLedgerGap {
  readonly checkId: string;
  readonly checkLabel: string;
  readonly startPosition: number;
  readonly endPosition: number;
  readonly chapterTitles: ReadonlyArray<string>;
  readonly state: ReviewLedgerCoverageState;
  readonly reason: string;
  readonly resume: ReviewLedgerResume;
  readonly resumeLabel: string;
}

export interface ReviewLedgerKey {
  readonly ledgerId: string;
  readonly bookId: string;
  readonly manuscriptId: string;
  readonly branchId: string;
  readonly manuscriptRevisionId: string;
  readonly manuscriptRevisionLabel: string;
  readonly primaryReviewRunId: string;
}

export interface ReviewLedgerProjection {
  readonly schema: typeof REVIEW_LEDGER_SCHEMA;
  readonly key: ReviewLedgerKey;
  /** The ledger revision read. `0` is a projection of a Run that has no persisted ledger: it can be read and not decided. */
  readonly revision: number;
  readonly latestRevision: number;
  readonly contributors: ReadonlyArray<{ readonly reviewRunId: string; readonly runOrdinal: number; readonly scopeKind: ReviewScopeKind; readonly primary: boolean }>;
  readonly checks: ReadonlyArray<ReviewLedgerCheck>;
  readonly chapters: ReadonlyArray<ReviewLedgerChapter>;
  readonly members: ReadonlyArray<ReviewLedgerMemberProjection>;
  readonly judgments: ReadonlyArray<ReviewLedgerJudgmentProjection>;
  readonly gaps: ReadonlyArray<ReviewLedgerGap>;
  /** 已完成全面审阅 of this revision: every required check ended in a stated result and every chapter was read as text. */
  readonly complete: boolean;
  readonly delivery: { readonly deliverable: boolean; readonly blockers: ReadonlyArray<string>; readonly disclosures: ReadonlyArray<string> };
  /** Against the manuscript now. A changed manuscript never makes this ledger speak for the new text. */
  readonly freshness: { readonly state: 'current' | 'manuscript-changed' | 'manuscript-unreadable'; readonly changedBlocks: number; readonly label: string };
}

/** 5–12 items worth reading first (ADR 0113 §4). Fewer, or none, is an answer; `remaining` items stay in the projection. */
export interface ReviewLedgerHighlights {
  readonly items: ReadonlyArray<ReviewLedgerSubject>;
  readonly remaining: number;
}

export type ReviewLedgerRevisionCause = 'opened' | 'facts-refreshed' | 'run-attached' | 'decided' | 'rechecked';

export interface ReviewLedgerRevisionSummary {
  readonly revision: number;
  readonly cause: ReviewLedgerRevisionCause;
  readonly detail: string;
  readonly recordedAt: string;
  readonly changed: { readonly checks: number; readonly members: number; readonly judgments: number; readonly decisions: number; readonly rechecks: number };
}

/** A place the editor chose to keep (本处保留), in force from the moment it is recorded until the decision changes. */
export interface ReviewLedgerKeptPlace {
  readonly ledgerId: string;
  readonly manuscriptRevisionId: string;
  readonly revision: number;
  readonly subject: ReviewLedgerSubject;
  readonly checkId: string | null;
  readonly anchor: ReviewLedgerAnchor;
  readonly note: string | null;
}

/**
 * What the read-through (#1884) answers for one whole review. The ledger checks every digest against the bound revision itself: a
 * block whose digest does not match counts as unread, and a chapter is read only when every paragraph of it was.
 */
export interface ReviewLedgerReading {
  readonly reviewRunId: string;
  readonly manuscriptRevisionId: string;
  readonly state: 'running' | 'stopped' | 'completed';
  readonly detail: string;
  readonly resume: ReviewLedgerResume;
  readonly blocks: ReadonlyArray<{ readonly blockId: string; readonly digest: string; readonly basis: 'source-text' | 'summary-only' }>;
  /** Declared obligations beyond reading every chapter; an unsettled one leaves the read-through unfinished. */
  readonly obligations: ReadonlyArray<{ readonly obligationId: string; readonly label: string; readonly settled: boolean; readonly reason: string | null }>;
  readonly judgments: ReadonlyArray<ReviewLedgerJudgmentInput>;
}

/** Every write names the revision it was made on; the ledger refuses one made on an older revision. */
export interface ReviewLedgerWriteTarget {
  readonly bookId: string;
  readonly ledgerId: string;
  readonly expectedRevision: number;
}

export interface DecideReviewLedgerInput extends ReviewLedgerWriteTarget {
  /** One UUID per click. The same one again answers the first result; with other content it is refused. */
  readonly clientCommandId: string;
  readonly subject: ReviewLedgerSubject;
  readonly choice: ReviewLedgerDecisionChoice;
  readonly note: string | null;
}

export interface ReviewLedgerWriteResult {
  readonly ledgerId: string;
  readonly revision: number;
  readonly outcome: 'recorded' | 'unchanged' | 'repeated';
}
