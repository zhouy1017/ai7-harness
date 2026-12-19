import {
  LEARNING_INFLUENCE_WITHDRAWN_LABEL,
  SERIES_RETRIEVAL_SCOPE_CHANGED_LABEL,
  type EditorialMarkKind,
  type ReviewFindingStatus,
  type ReviewRunCategoryState,
  type ReviewRunState,
} from '../../shared/protocol.js';
import { PLAN_MOVED_LABEL } from '../reconnect-preflight.js';

/**
 * What a Review Run, its categories and its findings read as (Issue #417; V2-UX-REV-004, REV-008,
 * MARK-010, FIND-002). Every one of these is derived from records and never stored beside them: a
 * finding's status is its mark's, a category's state is its last event, and a Run's state is its
 * categories'. The derivations are pure so the projection, the Report and the unit suite read them the
 * same way.
 */

/** What a finding says when the words it points at no longer stand where the review found them. */
export const ANCHOR_CHANGED_STATE_LINE = '原文已变，未能在稿件上标出' as const;

export type ReviewMarkStatus = 'open' | 'resolved' | 'applied' | 'removed' | 'converted';

export interface ReviewFindingStatusInput {
  /** An `ignored` disposition is recorded for the finding. */
  readonly ignored: boolean;
  readonly markId: string | null;
  readonly markStatus: ReviewMarkStatus | null;
  /** The latest Proposal Decision on the mark's item that is not withdrawn; `null` when there is none. */
  readonly decision: 'accepted' | 'accepted-with-edit' | 'rejected' | null;
  /** What the mark became when it was converted; `null` when it was not. */
  readonly convertedTo: EditorialMarkKind | null;
}

/**
 * B7: ignored wins; a finding that never became a mark is pending and says why; an open mark with no
 * decision is pending; everything else — resolved, applied, converted, removed, or a decision recorded —
 * is handled, and the detail says which.
 */
export function reviewFindingStatus(input: ReviewFindingStatusInput): { status: ReviewFindingStatus; statusDetail: string } {
  if (input.ignored) return { status: 'ignored', statusDetail: '已忽略并说明原因' };
  if (input.markId === null) return { status: 'pending', statusDetail: ANCHOR_CHANGED_STATE_LINE };
  if (input.decision === 'rejected') return { status: 'handled', statusDetail: '已拒绝这条修改建议' };
  if (input.markStatus === 'applied') return { status: 'handled', statusDetail: '已接受并应用' };
  if (input.decision === 'accepted-with-edit') return { status: 'handled', statusDetail: '已修改后接受，尚未应用' };
  if (input.decision === 'accepted') return { status: 'handled', statusDetail: '已接受' };
  switch (input.markStatus) {
    case 'resolved':
      return { status: 'handled', statusDetail: '已标记为已处理' };
    case 'converted':
      return { status: 'handled', statusDetail: input.convertedTo === 'change-suggestion' ? '已转为修改建议' : '已转为批注' };
    case 'removed':
      return { status: 'handled', statusDetail: '稿件上的标记已删除' };
    default:
      return { status: 'pending', statusDetail: '待处理' };
  }
}

/**
 * The version of a finding's 修改建议 the finding reads (Issue #57; MARK-010). Saving the Resolution Draft of
 * a Three-way Proposal Conflict retires a 修改建议 as `converted` into its next version, and that version is
 * the same finding's suggestion — not a conversion into something else — so the finding follows every such
 * step to the newest version and reads that one's state, never 已转为修改建议. A conversion into a 批注, or
 * from one, stays a conversion. `next` answers the 修改建议 made from a mark as its next version, or `null`;
 * at most `limit` steps are taken.
 */
export function newestSuggestionVersion<T extends { readonly kind: EditorialMarkKind | null; readonly markStatus: ReviewMarkStatus | null }>(
  start: T,
  next: (mark: T) => T | null,
  limit = 64,
): T {
  let mark = start;
  for (let step = 0; step < limit && mark.kind === 'change-suggestion' && mark.markStatus === 'converted'; step += 1) {
    const version = next(mark);
    if (version === null || version.kind !== 'change-suggestion') break;
    mark = version;
  }
  return mark;
}

/** The events a category of a Review Run records, in the order they can happen. */
export type ReviewRunCategoryEventState = 'dispatched' | 'settled' | 'failed' | 'interrupted' | 'refused' | 'materialized';
export const REVIEW_RUN_CATEGORY_EVENT_STATES: readonly ReviewRunCategoryEventState[] =
  ['dispatched', 'settled', 'failed', 'interrupted', 'refused', 'materialized'];

/** A category is finished exactly when its last event is one of these; 继续审阅 never repeats one. */
export const TERMINAL_CATEGORY_EVENTS: ReadonlySet<ReviewRunCategoryEventState> = new Set(['materialized', 'failed', 'interrupted', 'refused']);

export const REVIEW_RUN_CATEGORY_STATE_LABELS = {
  prepared: '计划已冻结 · 待授权',
  waiting: '等待审阅',
  running: '正在审阅',
  settled: '已完成 · 发现可处理',
  failed: '运行失败',
  interrupted: '已中断',
  refused: '未能开始',
} as const satisfies Record<ReviewRunCategoryState, string>;

/** A settled 跨交付物一致性 that did not compare everything (Issue #1938): its findings stand, and it is not done. */
export const REVIEW_DELIVERABLES_OPEN_LABEL = '没有比完 · 发现可处理' as const;

/**
 * A category whose turn came while every place of the governor is taken (Issue #632; V2-UX-CONC-007): it waits for a place
 * behind the starts already waiting for one, and reads so rather than 等待审阅. Nothing of it is sent meanwhile.
 */
export const REVIEW_CATEGORY_PLACE_WAIT_LABEL = '等待运行名额' as const;
export const REVIEW_CATEGORY_PLACE_WAIT_DETAIL = '运行名额已满：等待运行名额的任务先开始，有名额空出时这一类接着审；在此之前这一类什么都没有发送。' as const;

/** A category's state in words: its state's, unless it is the category waiting for a place now. */
export function reviewRunCategoryStateLabel(state: ReviewRunCategoryState, waitingForPlace: boolean, noFindings = false): string {
  if (state === 'settled' && noFindings) return '已完成 · 本次无新发现';
  return state === 'waiting' && waitingForPlace ? REVIEW_CATEGORY_PLACE_WAIT_LABEL : REVIEW_RUN_CATEGORY_STATE_LABELS[state];
}

/**
 * The codes a category's terminal event carries when the Run stopped for a Series Retrieval Exclusion (Issue #64, S29b;
 * SER-023, SER-024), and when the editor then cancelled it. Each is kept in the event's canonical record, so the stop and the
 * cancellation are durable: ending the exclusion later restores neither (SER-027).
 */
export const SERIES_RETRIEVAL_SCOPE_CHANGED = 'SERIES_RETRIEVAL_SCOPE_CHANGED' as const;
/**
 * The code a category's terminal event carries when a Learning Material its pinned 本社审阅偏好 version read was 停止今后使用
 * (Issue #912; LAUD-008). It stops the Run as a scope change does — 重新执行（不含该影响） or 取消任务, never 继续审阅 — in its own
 * words; a later re-inclusion restores neither the Run nor its approval.
 */
export const LEARNING_INFLUENCE_WITHDRAWN = 'LEARNING_INFLUENCE_WITHDRAWN' as const;
export const REVIEW_RUN_CANCELLED = 'REVIEW_RUN_CANCELLED' as const;
export const REVIEW_RUN_CANCELLED_LABEL = '已取消' as const;
/**
 * The codes every category of a Run waiting in Connectivity Wait records when Reconnect Preflight stops it before anything was
 * sent (Issue #760, S74c; OFF-008): its plan moved meanwhile, or this launch cannot start it. Durable in each event's record.
 */
export const REVIEW_RUN_PLAN_MOVED = 'REVIEW_RUN_PLAN_MOVED' as const;
export const REVIEW_RUN_LAUNCH_BLOCKED = 'REVIEW_RUN_LAUNCH_BLOCKED' as const;
/** 需要重新确认计划 (OFF-008), as `reconnect-preflight.ts` names the state for every kind. */
export const REVIEW_RUN_PLAN_MOVED_LABEL = PLAN_MOVED_LABEL;
/** A Run waiting to start once online (Issue #760, S74c), in the words a waiting baseline Run reads in: nothing has begun. */
export const REVIEW_RUN_WAITING_LABEL = '等待网络 · 未启动' as const;

/** How a stopped category reads: the stop's own words, never 未能开始 or 已中断 (SER-024). */
export function reviewRunCategoryStopLabel(code: unknown): string | null {
  return code === SERIES_RETRIEVAL_SCOPE_CHANGED ? SERIES_RETRIEVAL_SCOPE_CHANGED_LABEL
    : code === LEARNING_INFLUENCE_WITHDRAWN ? LEARNING_INFLUENCE_WITHDRAWN_LABEL
    : code === REVIEW_RUN_CANCELLED ? REVIEW_RUN_CANCELLED_LABEL
      : code === REVIEW_RUN_PLAN_MOVED ? REVIEW_RUN_PLAN_MOVED_LABEL : null;
}

export const REVIEW_RUN_STATE_LABELS = {
  prepared: '计划已冻结 · 待授权',
  waiting: REVIEW_RUN_WAITING_LABEL,
  running: '正在审阅',
  settled: '已完成',
  partial: '部分完成',
  failed: '未能完成',
  'scope-changed': SERIES_RETRIEVAL_SCOPE_CHANGED_LABEL,
  'plan-moved': REVIEW_RUN_PLAN_MOVED_LABEL,
  cancelled: REVIEW_RUN_CANCELLED_LABEL,
} as const satisfies Record<ReviewRunState, string>;

/**
 * What a dispatched category's ledger Run came to, as far as a Review Run needs to know before it has
 * recorded it: it completed (a revision to write), it failed, or it did not finish — interrupted, or
 * left executing by a service that stopped under it.
 */
export type ReviewLedgerRunOutcome = 'completed' | 'failed' | 'unfinished';

export interface ReviewRunCategoryStateInput {
  readonly authorized: boolean;
  /** The Run is being driven in this service lifetime. */
  readonly driving: boolean;
  readonly lastEvent: ReviewRunCategoryEventState | null;
  /** For a dispatched category: what its ledger Run came to. */
  readonly ledgerRun: ReviewLedgerRunOutcome;
}

/**
 * One category's state as an editor reads it. While the Run is driven, a category between dispatch
 * and materialization is running. When it is not — the service stopped — a dispatched category reads
 * what its ledger Run came to: `waiting` when it completed and only its findings are left to write,
 * which 继续审阅 does, `failed` when it failed, and `interrupted` when it never finished. `pending` says
 * the category has no terminal event yet.
 */
export function reviewRunCategoryState(input: ReviewRunCategoryStateInput): { state: ReviewRunCategoryState; pending: boolean } {
  switch (input.lastEvent) {
    case null:
      return { state: input.authorized ? 'waiting' : 'prepared', pending: true };
    case 'dispatched':
      if (input.driving) return { state: 'running', pending: true };
      return { state: input.ledgerRun === 'completed' ? 'waiting' : input.ledgerRun === 'failed' ? 'failed' : 'interrupted', pending: true };
    case 'settled':
      return { state: input.driving ? 'running' : 'waiting', pending: true };
    case 'materialized':
      return { state: 'settled', pending: false };
    default:
      return { state: input.lastEvent, pending: false };
  }
}

/**
 * What stopped a Run for good (Issue #64, S29b; Issue #760): a Series Retrieval Exclusion, the editor's 取消任务 after one or while
 * the Run waited to start, or Reconnect Preflight finding its plan moved while it waited.
 */
export type ReviewRunStop = 'scope-changed' | 'cancelled' | 'plan-moved';

/**
 * The Run's state from its categories': prepared until approved; running while driven with anything
 * left; `partial` with 继续审阅 when it stopped with categories left; once every category is finished,
 * `settled` if all completed successfully, `failed` if none has output, and `partial` otherwise.
 */
export function reviewRunState(input: {
  readonly authorized: boolean;
  readonly driving: boolean;
  /** `incomplete`: written, with part of what it compares never compared, so the Run is never 已完成 (Issue #1938). */
  readonly categories: ReadonlyArray<{ readonly pending: boolean; readonly materialized: boolean; readonly retained?: boolean; readonly incomplete?: boolean }>;
  /**
   * What stopped the Run for good, from its categories' events (Issue #64, S29b): a Series Retrieval Exclusion, which leaves
   * only 修改计划并重新授权 and 取消任务 — never 继续审阅 (SER-024) — or the editor's 取消任务 after it. Absent, nothing did.
   */
  readonly stop?: ReviewRunStop | null;
  /**
   * Approved with 联网后开始任务 and nothing of it begun (Issue #760, S74c): it waits in Connectivity Wait for Reconnect Preflight,
   * and nothing — never 继续审阅 — starts it meanwhile. Absent, it does not wait.
   */
  readonly waiting?: boolean;
}): { state: ReviewRunState; canContinue: boolean } {
  if (!input.authorized) return { state: 'prepared', canContinue: false };
  if (input.stop === 'cancelled') return { state: 'cancelled', canContinue: false };
  if (input.waiting === true) return { state: 'waiting', canContinue: false };
  // Reconnect Preflight stopped it before anything was sent (OFF-008): every category records why, so none is left to drive.
  if (input.stop === 'plan-moved') return { state: 'plan-moved', canContinue: false };
  // A Run still driven finishes its own step first; once it is not, it reads the stop, whatever categories are left.
  if (input.stop === 'scope-changed' && !input.driving) return { state: 'scope-changed', canContinue: false };
  if (input.categories.some((category) => category.pending)) {
    return input.driving ? { state: 'running', canContinue: false } : { state: 'partial', canContinue: true };
  }
  const materialized = input.categories.filter((category) => category.materialized).length;
  if (materialized === input.categories.length && !input.categories.some((category) => category.incomplete === true)) return { state: 'settled', canContinue: false };
  // Retained terminal findings are useful output, never complete coverage or authority to continue.
  return { state: materialized === 0 && !input.categories.some((category) => category.retained === true) ? 'failed' : 'partial', canContinue: false };
}

export function reviewRunStateLabel(state: ReviewRunState, canContinue: boolean, scopeStop: 'series-knowledge' | 'house-review-preference' | null = null): string {
  if (state === 'scope-changed' && scopeStop === 'house-review-preference') return LEARNING_INFLUENCE_WITHDRAWN_LABEL;
  return state === 'partial' && canContinue ? '部分完成 · 可继续审阅' : REVIEW_RUN_STATE_LABELS[state];
}
