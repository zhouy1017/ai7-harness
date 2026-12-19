import { REVIEW_FINDING_SEVERITY_LABELS } from '../../shared/protocol.js';
import { REVIEW_LEDGER_DECISION_LABELS, type ReviewLedgerDecisionChoice, type ReviewLedgerJudgmentProjection, type ReviewLedgerProjection, type ReviewLedgerResume } from '../../shared/protocol/review-ledger.js';
import { LAUNCH_BUDGET_TIERS } from '../components/launch-bar.js';
import { modelEffortWords } from '../model-effort-labels.js';
import { serviceWords } from '../service-wording.js';
import { technicalWords } from '../technical-layer.js';
import { BOOK_BRIEF_UNDECIDED, MAX_BOOK_BRIEF_GENRE_CHARACTERS, MAX_BOOK_BRIEF_PERIOD_CHARACTERS, MAX_BOOK_BRIEF_STYLE_CHARACTERS, bookBriefPersonText, type BookBriefFields, type BookBriefPerson } from '../../shared/protocol/book-brief.js';
import { briefNeedsSaving, briefOverride, chapterCount, isUnderWay, LEAD_LABELS, readsCurrentText, sendBlock, reviewScopeLine, revisionWords, type CoverageView } from './facts.js';
import { REWORK_RECOMMENDATION_LIMIT, type FeedbackStep } from './facts.js';
import type { WorkbenchState } from './store.js';

/** Every sentence of the workbench, chosen once, so the Preact view and the native view say the same. */
export const UNDECIDED = BOOK_BRIEF_UNDECIDED;
export function briefChangeWords(saved: BookBriefFields, edited: BookBriefFields): string {
  const once = briefOverride(saved, edited) !== null;
  return briefNeedsSaving(saved, edited) ? `${once ? '体裁、年代尺度和风格禁区的改动只用于这一次。' : ''}当前阶段和人员要保存到书本档案才会记下。` : once ? '改动只用于这一次。' : '和书本档案里的一样。';
}
export const BRIEF_FIELD_LIMITS = { genre: MAX_BOOK_BRIEF_GENRE_CHARACTERS, background: MAX_BOOK_BRIEF_PERIOD_CHARACTERS, protectedStyle: MAX_BOOK_BRIEF_STYLE_CHARACTERS } as const;
export const personKey = (person: BookBriefPerson): string => `${person.field}:${person.name}`;
export const personWords = bookBriefPersonText;
/** What the brief records of an offered person: the Book's own signature, never what stands behind it. */
export const signatureOf = ({ field, name }: BookBriefPerson): BookBriefPerson => ({ field, name });
export const DECISIONS: readonly Exclude<ReviewLedgerDecisionChoice, 'withdraw'>[] = ['accept', 'keep-here', 'reject'];
export const DECISION_LABELS = REVIEW_LEDGER_DECISION_LABELS;
export const FEEDBACK_STEP_LABELS = { 'view-text': '看上下文', get 'view-gaps'() { return LEAD_LABELS['view-gaps']; }, 'keep-here': '本处保留', decide: null } as const satisfies Record<FeedbackStep, string | null>;
export const restartReviewLabel = (): string => technicalWords('再做一次全面审阅…', '重新开始全面审阅…');
export const unfinishedHeading = (): string => technicalWords('缺口', '未完成的部分');
export const LEFT_TO_YOU = '已经试过两版，先由你定。手改、保留或以后再开都可以。';
export const STANDING_LABELS = { standing: null, candidate: '尚未反查', downgraded: '已降级', withdrawn: '已撤回' } as const;
export const BUDGET_TIERS = LAUNCH_BUDGET_TIERS;

export interface CommissionWords {
  readonly manuscript: string;
  readonly structure: string;
  readonly previous: string | null;
  readonly reads: ReadonlyArray<string>;
  readonly sends: string;
  readonly usage: ReadonlyArray<string>;
  /** What the service says this brief does to the checks, where it was asked. */
  readonly brief: ReadonlyArray<string>;
  readonly start: string;
  /** The plan could not be read, or what it said no longer holds: the editor asks for it again. */
  readonly planAgain: boolean;
  /** Why 开始全面审阅 cannot be pressed now; `null` when it can. */
  readonly refusal: string | null;
  /** The start cannot be made whole: the local check alone is offered as something to do first. */
  readonly localFirst: boolean;
}

export function commissionWords(state: WorkbenchState): CommissionWords | null {
  const { workspace, plan, commission, full } = state;
  if (workspace?.manuscript == null) return null;
  const { chapters } = workspace.scopeOptions;
  const offline = workspace.connectivity === 'offline';
  const value = commission.preview.value;
  const unavailable = plan?.state === 'ready' ? plan.checks.filter((check) => check.unavailable !== null) : [];
  const running = full !== null && (full.state === 'running' || full.state === 'waiting');
  const refusal = commission.launching ? null : sendBlock(state) ?? (running ? '这本书的全面审阅正在进行。'
    : plan === null ? '正在核对这份稿件…' : plan.state === 'blocked' ? '稿件结构核对清楚之后才能开始，原文件和现在的正文都会保留。'
      : plan.state === 'needs-confirmation' ? '先确认这本书没有章名。'
        : unavailable.length > 0 ? unavailable.map((check) => `${check.label}：${serviceWords(check.unavailable)}`).join('；')
          : !workspace.newReview.available ? serviceWords(workspace.newReview.unavailableReason) ?? '现在不能新建审阅。'
            : !commission.modelRead ? commission.modelProblem ?? '正在读取模型设置…'
              : commission.preview.state === 'ready' ? null : commission.preview.state === 'reading' ? '正在读取这次的计划…' : '请重新看计划，看过之后再开始。');
  return {
    manuscript: revisionWords(workspace.manuscript.revisionLabel),
    previous: full === null ? reviewScopeLine(workspace) : null,
    structure: chapters.basis === 'outline' ? `全书 ${chapterCount(chapters.chapters)} 章，${workspace.manuscript.totalBlocks} 段` : `${workspace.manuscript.totalBlocks} 段，没有章名`,
    reads: value === null ? [] : [serviceWords(value.scope), ...value.reference.map((line) => `允许参考：${serviceWords(line)}`)],
    sends: value === null ? commission.preview.problem ?? commission.modelProblem ?? '正在读取这次会读什么、发往哪里…' : modelEffortWords(serviceWords(value.send)),
    usage: value === null ? [] : [...(value.reviewAssignments ?? []).map(line => modelEffortWords(serviceWords(line))),
      value.estimate?.sentence ?? '用时暂无可靠估计。'],
    brief: value?.bookBrief?.notices.map((notice) => notice.text) ?? [],
    start: commission.launching ? '正在开始…' : offline ? '保存，联网后开始' : '开始全面审阅',
    planAgain: plan?.state === 'ready' && commission.preview.state === 'failed' && !commission.launching,
    refusal,
    localFirst: !running && (offline || unavailable.length > 0 || commission.modelProblem !== null) && workspace.categories.some((category) => category.categoryId === 'local-text-check' && category.available),
  };
}

export function progressWords({ workspace, full }: WorkbenchState, view?: CoverageView): string {
  if (!workspace) return '正在读取审阅记录…';
  if (!full || !view) return reviewScopeLine(workspace) ?? '尚未确认全面审阅结果。';
  const status = !readsCurrentText(full, workspace) ? '这是旧稿，当前稿需重新核对'
    : full.state === 'waiting' ? '已保存，等待开始。无需重复提交' : isUnderWay(full) ? full.stateLabel : view.complete ? '已完成全面审阅' : '尚未完成全面审阅';
  return `读的是${revisionWords(view.revisionLabel)}。${status}。`;
}

export const RESUME_ACTIONS = {
  'continue-run': '续审', 'supplement-run': '重新开始全面审阅…', 'new-review': '对当前稿审阅', 'reconcile-first': '查看发送记录', wait: null, unavailable: null,
} as const satisfies Record<ReviewLedgerResume, string | null>;

export function judgmentPlace(judgment: ReviewLedgerJudgmentProjection, ledger: ReviewLedgerProjection): string {
  const position = judgment.primaryAnchors[0]?.position ?? null;
  if (position === null) return '没有原文位置';
  const chapter = ledger.chapters.find((entry) => position >= entry.startPosition && position <= entry.endPosition);
  return `${chapter?.title ?? ''} 第 ${position + (position === 0 ? 1 : 0)} 段`.trim();
}

export const severityWords = (judgment: ReviewLedgerJudgmentProjection): string => REVIEW_FINDING_SEVERITY_LABELS[judgment.severity];
export function decisionWords(judgment: ReviewLedgerJudgmentProjection): string | null {
  return judgment.decision === null || judgment.decision.choice === 'withdraw' ? null : REVIEW_LEDGER_DECISION_LABELS[judgment.decision.choice];
}
export const recommendsRework = (reworks: number): boolean => reworks < REWORK_RECOMMENDATION_LIMIT;

/** The ledger's own line above the judgements: which manuscript it speaks for, and why nothing can be decided when so. */
export function ledgerNotice(state: WorkbenchState): string | null {
  const { ledger, workspace } = state;
  if (ledger === null) return null;
  if (ledger.freshness.state !== 'current') {
    return `这是${revisionWords(ledger.key.manuscriptRevisionLabel)}的意见，${workspace?.manuscript == null ? '当前稿已经改过' : `当前是${revisionWords(workspace.manuscript.revisionLabel)}`}。可以对照阅读，不能再作决定。`;
  }
  if (ledger.revision === 0) return '这一轮还没有建立底账，可以阅读，暂时不能作决定。';
  return ledger.revision === ledger.latestRevision ? null : '这是较早的一版底账，只供回看。';
}
