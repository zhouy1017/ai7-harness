import type { ReviewChapterOptionProjection, ReviewRunCategoryProjection, ReviewRunProjection, ReviewWorkspaceProjection } from '../../shared/protocol.js';
import {
  REVIEW_LEDGER_CHAPTER_LABELS, REVIEW_LEDGER_COVERAGE_LABELS, REVIEW_LEDGER_READ_THROUGH, REVIEW_LEDGER_REQUIRED_SCANS, REVIEW_LEDGER_RESUME_LABELS,
  REVIEW_LEDGER_UNRECORDED_PREMISES,
  type ReviewLedgerAnchor, type ReviewLedgerCoverageState, type ReviewLedgerJudgmentProjection, type ReviewLedgerProjection, type ReviewLedgerResume,
} from '../../shared/protocol/review-ledger.js';
import { quotationLine } from '../../shared/quotation-wording.js';
import type { BookBriefFields, BookBriefOverride } from '../../shared/protocol/book-brief.js';
import { serviceWords } from '../service-wording.js';
import { technicalWords } from '../technical-layer.js';
import type { StartPlan } from './contract.js';

/** Pure readings of the records the workbench holds. Nothing here asks the service or draws anything. */

const DIGITS: Readonly<Record<string, number>> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNITS: Readonly<Record<string, number>> = { 十: 10, 百: 100, 千: 1000 };

/** 第十二章 → 12. `null` for a title that does not number itself. */
export function chapterNumber(title: string): number | null {
  const match = /^\s*第\s*([0-9０-９]+|[零〇一二两三四五六七八九十百千]+)\s*[章回]/u.exec(title);
  if (match === null) return null;
  const words = match[1]!;
  if (/^[0-9０-９]+$/u.test(words)) return Number(words.normalize('NFKC'));
  if (!/[十百千]/u.test(words)) return Number([...words].map((letter) => DIGITS[letter]).join(''));
  let total = 0, digit = 0;
  for (const letter of words) {
    const unit = UNITS[letter];
    if (unit === undefined) { digit = DIGITS[letter]!; continue; }
    total += (digit === 0 ? 1 : digit) * unit;
    digit = 0;
  }
  return total + digit;
}

export function chapterCount(chapters: ReadonlyArray<Pick<ReviewChapterOptionProjection, 'title'>>): number {
  return chapters.filter((chapter) => chapterNumber(chapter.title) !== null).length || chapters.length;
}

/** The last number of the revision's own label, as 第 N 稿 says it. */
export function revisionWords(label: string): string {
  const number = /(\d+)\s*$/u.exec(label)?.[1];
  return number === undefined ? '当前稿' : `第 ${number} 稿`;
}

/** A review that read the whole manuscript with every required scan; anything narrower never counts as one (§13.8). */
export function isFullReview(run: Pick<ReviewRunProjection, 'scope' | 'categories' | 'state'>): boolean {
  return run.scope.kind === 'whole' && run.state !== 'prepared' && REVIEW_LEDGER_REQUIRED_SCANS.every((scan) => run.categories.some((category) => category.categoryId === scan.checkId));
}

/** The newest listed review that may be a full one, by what the list says of it; opening it decides. */
export function fullReviewCandidates(workspace: ReviewWorkspaceProjection): string[] {
  const labels = REVIEW_LEDGER_REQUIRED_SCANS.map((scan) => workspace.categories.find((category) => category.categoryId === scan.checkId)?.label ?? scan.label);
  return workspace.runs.filter((run) => run.state !== 'prepared' && labels.every((label) => run.categoryLabels.includes(label))).map((run) => run.reviewRunId);
}

export function sendBlock({ ledger, readProblem }: { ledger: (ReviewLedgerProjection & { syncPending?: boolean }) | null; readProblem: string | null }): string | null {
  if (readProblem || ledger?.syncPending || (ledger && ledger.revision !== ledger.latestRevision)) return '请重新读取审阅记录，核实后再开始。';
  return ledger?.gaps.some(gap => gap.resume === 'reconcile-first') ? '上次发送的结果还不确定。请先查看发送记录，避免重复计费。' : null;
}

export function readsCurrentText(run: Pick<ReviewRunProjection, 'manuscript'>, workspace: ReviewWorkspaceProjection): boolean {
  const head = workspace.manuscript;
  return head !== null && run.manuscript.manuscriptId === head.manuscriptId && run.manuscript.branchId === head.branchId &&
    run.manuscript.revisionId === head.revisionId && run.manuscript.workingDigest === head.workingDigest;
}

export const isUnderWay = (run: Pick<ReviewRunProjection, 'state'>): boolean => run.state === 'running' || run.state === 'waiting';

export interface CoverageRow {
  readonly checkId: string;
  readonly label: string;
  readonly state: ReviewLedgerCoverageState;
  readonly stateLabel: string;
  readonly detail: string | null;
}

export interface GapRow {
  readonly key: string;
  readonly label: string;
  readonly detail: string;
  readonly resume: ReviewLedgerResume;
  readonly resumeLabel: string;
  readonly chapters: ReadonlyArray<string>;
}

export interface CoverageView {
  readonly revisionLabel: string;
  readonly scans: ReadonlyArray<CoverageRow>;
  readonly reading: ReadonlyArray<CoverageRow>;
  readonly gaps: ReadonlyArray<GapRow>;
  /** Every required check ended in a stated result and every chapter was read: only a ledger can say so. */
  readonly complete: boolean;
  /** 编辑自己的处理进度, never added to the coverage above. */
  readonly handled: { readonly done: number; readonly total: number };
}

const ROW = (checkId: string, label: string, state: ReviewLedgerCoverageState, detail: string | null): CoverageRow =>
  ({ checkId, label, state, stateLabel: REVIEW_LEDGER_COVERAGE_LABELS[state], detail });

function categoryState(category: ReviewRunCategoryProjection): ReviewLedgerCoverageState {
  switch (category.state) {
    case 'prepared': case 'waiting': return 'planned';
    case 'running': return 'running';
    case 'settled': return (category.plan?.unreviewed ?? 0) > 0 || category.deliverableCoverage?.complete === false ? 'unfinished' : category.findingsCount + category.excludedCount > 0 ? 'done-with-findings' : 'done-no-findings';
    default: return 'unfinished';
  }
}

/** An individual check can finish the entire book. Only its own run supplies scope, completion and pending counts. */
export function reviewScopeLine(workspace: ReviewWorkspaceProjection): string | null {
  const { run } = workspace;
  if (run === null || run.state === 'prepared' || isFullReview(run) || !run.categories.length) return null;
  const current = readsCurrentText(run, workspace);
  const done = run.state === 'settled' && run.categories.every(category => categoryState(category).startsWith('done'));
  const extent = run.scope.kind === 'whole' ? '全书' : '局部';
  const count = new Set(run.categories.map(category => category.categoryId)).size;
  const checked = done ? `已查${extent} ${count} 类` : `${extent} ${count} 类${isUnderWay(run) ? '进行中' : '未查完'}`;
  const conclusion = !current ? '当前稿需重新核对' : workspace.runsTruncated || fullReviewCandidates(workspace).length
    ? '本次为单项审阅' : '尚未全面审阅';
  return `${current ? '' : '旧稿'}${checked}、${run.findingCounts.pending} 待看、${conclusion}`;
}

function categoryDetail(category: ReviewRunCategoryProjection): string | null {
  if (category.state === 'running' && category.progress !== null) return `已完成 ${category.progress.unitsSettled}/${category.progress.unitsTotal} ${technicalWords('段', '个部分')}`;
  if (category.state === 'settled') {
    if ((category.plan?.unreviewed ?? 0) > 0) return `还有 ${category.plan!.unreviewed} ${technicalWords('段', '个部分')}没有读`;
    if (category.deliverableCoverage?.complete === false) return serviceWords(category.detail);
    const found = [...(category.findingsCount > 0 ? [`${category.findingsCount} 条发现`] : []), ...(category.excludedCount > 0 ? [`${category.excludedCount} 条没能对上原文`] : [])];
    return found.length === 0 ? null : found.join('，');
  }
  return serviceWords(category.detail);
}

/** Coverage as the ledger states it, or — before there is one — what the review's own record proves and no more. */
export function coverageOf(run: ReviewRunProjection, ledger: ReviewLedgerProjection | null, plan: StartPlan | null = null): CoverageView {
  const counts = run.findingCounts;
  const handled = { done: counts.handled + counts.ignored, total: counts.pending + counts.handled + counts.ignored };
  if (ledger !== null) {
    const row = (check: ReviewLedgerProjection['checks'][number]): CoverageRow => ROW(check.checkId, check.label, check.state,
      serviceWords(check.reason) ?? (check.track === 'scan' && check.findingCount > 0 ? `${check.findingCount} 条发现` : null));
    const taken = (item: { readonly decision: { readonly choice: string } | null }): boolean => item.decision !== null && item.decision.choice !== 'withdraw';
    const others = otherMembers(ledger);
    const decided = ledger.judgments.filter(taken).length + others.filter((member) => taken(member) || member.handling !== null && member.handling.status !== 'pending').length;
    return {
      revisionLabel: ledger.key.manuscriptRevisionLabel,
      scans: ledger.checks.filter((check) => check.track === 'scan').map(row),
      reading: ledger.chapters.length > 0
        ? ledger.chapters.map((chapter, index) => ({ checkId: chapter.chapterBlockId, label: chapter.title ?? `第 ${index + 1} 部分`,
          state: chapter.state === 'read' ? 'done-no-findings' : 'unfinished', stateLabel: REVIEW_LEDGER_CHAPTER_LABELS[chapter.state],
          detail: chapter.state === 'partly-read' ? `${chapter.readBlocks}/${chapter.blocks} 段` : null }))
        : ledger.checks.filter((check) => check.track === 'read-through').map(row),
      gaps: ledger.gaps.map((gap, index) => ({ key: `${gap.checkId}:${gap.startPosition}:${index}`, label: gap.checkLabel, detail: serviceWords(gap.reason), resume: gap.resume, resumeLabel: gap.resumeLabel, chapters: gap.chapterTitles })),
      complete: ledger.complete && ledger.gaps.length === 0 && ledger.freshness.state === 'current',
      handled: { done: decided, total: ledger.judgments.length + others.length },
    };
  }
  const scans = REVIEW_LEDGER_REQUIRED_SCANS.map((scan) => {
    const category = run.categories.find((entry) => entry.categoryId === scan.checkId);
    return category === undefined ? ROW(scan.checkId, scan.label, 'unfinished', '这一轮没有包含这一项') : ROW(scan.checkId, category.label, categoryState(category), categoryDetail(category));
  });
  const readCategory = run.categories.find((entry) => entry.categoryId === REVIEW_LEDGER_READ_THROUGH.checkId);
  // Scans never stand in for the read-through: a review without it says so.
  const reading = [readCategory === undefined ? ROW(REVIEW_LEDGER_READ_THROUGH.checkId, REVIEW_LEDGER_READ_THROUGH.label, 'unfinished', '这一轮没有按章通读，跨章判断还没有依据')
    : ROW(readCategory.categoryId, readCategory.label, categoryState(readCategory), categoryDetail(readCategory))];
  const gaps = isUnderWay(run) ? [] : [...scans, ...reading].filter((row) => row.state === 'unfinished' || row.state === 'planned').map((row) => {
    // Continuing a review finishes its own checks only. One it never had needs a review that has it, if this build holds one.
    const inRun = run.categories.some((entry) => entry.categoryId === row.checkId);
    const resume: ReviewLedgerResume = inRun ? run.canContinue ? 'continue-run' : 'supplement-run' : plan?.state === 'ready' && !plan.categoryIds.includes(row.checkId) ? 'unavailable' : 'supplement-run';
    return { key: row.checkId, label: row.label, detail: row.detail ?? row.stateLabel, resume, resumeLabel: REVIEW_LEDGER_RESUME_LABELS[resume], chapters: [] };
  });
  return { revisionLabel: run.manuscript.revisionLabel, scans, reading, gaps, complete: false, handled };
}

export type LeadAction = 'full-review' | 'complete-review' | 'check-import' | 'view-gaps' | 'view-progress' | 'prepare-delivery' | 'compare-return';
export interface Lead { readonly action: LeadAction; readonly label: string; readonly line: string; readonly runId?: string }

export const LEAD_LABELS = {
  'full-review': '全面审阅', 'complete-review': '开始全面审阅…', 'check-import': '检查导入',
  get 'view-gaps'() { return technicalWords('查看缺口', '查看未完成的部分'); }, 'view-progress': '查看进度', 'prepare-delivery': '整理交付',
  'compare-return': '对照上稿',
} as const satisfies Record<LeadAction, string>;

/** The one action beside the text, from this manuscript's own records (§13.1). `null` until they are read. */
export function leadOf(input: {
  readonly workspace: ReviewWorkspaceProjection | null;
  readonly full: ReviewRunProjection | null;
  readonly ledger: ReviewLedgerProjection | null;
  readonly plan: StartPlan | null;
  readonly canDeliver: boolean;
  readonly hasReturn?: boolean;
}): Lead | null {
  const { workspace, full, ledger, plan } = input;
  if (workspace === null || workspace.manuscript === null) return null;
  const lead = (action: LeadAction, line: string): Lead => ({ action, label: LEAD_LABELS[action], line });
  if (full !== null && isUnderWay(full)) {
    if (full.state === 'waiting') return lead('view-progress', '全面审阅已经保存，联网后开始');
    const view = coverageOf(full, null);
    const done = view.scans.filter((row) => row.state.startsWith('done')).length;
    return lead('view-progress', `正在审阅${revisionWords(full.manuscript.revisionLabel)}，已完成 ${done}/${view.scans.length} 项检查`);
  }
  const active = workspace.run && isUnderWay(workspace.run) ? workspace.run : workspace.runs.find(isUnderWay);
  if (active) return { ...lead('view-progress', active.state === 'waiting' ? '审阅正在等待开始' : '审阅进行中'), runId: active.reviewRunId };
  if (input.hasReturn) return lead('compare-return', '本书有重新导入的稿件，请核对送达记录和作者回复');
  if (full !== null && readsCurrentText(full, workspace)) {
    const view = coverageOf(full, ledger, plan);
    if (view.complete && ledger?.delivery.deliverable) {
      return input.canDeliver ? lead('prepare-delivery', '这一稿的全面审阅已经完成') : lead('view-progress', '这一稿的全面审阅已经完成');
    }
    const chapters = new Set(view.gaps.flatMap((gap) => gap.chapters)).size;
    return lead('view-gaps', view.gaps.length === 0 ? '检查已经停下，还不能说完成了全面审阅' : chapters > 0 ? `还有 ${view.gaps.length} 处没有完成，涉及 ${chapters} 章` : `还有 ${view.gaps.length} 项没有完成`);
  }
  if (plan === null) return null;
  if (plan.state === 'blocked') return lead('check-import', plan.problems[0]?.message ?? '稿件结构需要先核对');
  if (full !== null) return lead('complete-review', `上次全面审阅读的是${revisionWords(full.manuscript.revisionLabel)}，之后稿件又有改动`);
  const scope = reviewScopeLine(workspace);
  if (scope) return lead('complete-review', scope);
  if (workspace.runs.some(run => run.state !== 'prepared')) return lead('complete-review', '已有审阅记录，尚未确认全面审阅结果');
  const { basis, chapters } = workspace.scopeOptions.chapters;
  return lead('full-review', basis === 'outline' ? `全书 ${chapterCount(chapters)} 章，尚未开始` : '全书尚未审阅');
}

/** The card the read-through put on the text for one of its own judgements. The two are one item, and the judgement is where it is decided. */
export function judgedMarks(ledger: ReviewLedgerProjection | null): ReadonlyMap<string, string> {
  const members = new Map(ledger?.members.map((member) => [member.memberId, member]));
  return new Map((ledger?.judgments ?? []).filter((judgment) => judgment.producer === 'read-through').flatMap((judgment) => judgment.memberIds.flatMap((memberId) => {
    const member = members.get(memberId);
    return member?.checkId !== REVIEW_LEDGER_READ_THROUGH.checkId ? [] : member.sources.flatMap((source) => source.markId === null ? [] : [[source.markId, judgment.judgmentId] as const]);
  })));
}
/** Every hit that is not already there as a judgement. A finding another check made stays its own, also when a judgement cites it. */
export function otherMembers(ledger: ReviewLedgerProjection): ReviewLedgerProjection['members'] {
  const told = new Set(ledger.judgments.filter((judgment) => judgment.producer === 'read-through').flatMap((judgment) => judgment.memberIds));
  return ledger.members.filter((member) => member.checkId !== REVIEW_LEDGER_READ_THROUGH.checkId || !told.has(member.memberId));
}

const SEVERITY = { must: 0, should: 1, note: 2 } as const;
const STANDING = { standing: 0, candidate: 1, downgraded: 2, withdrawn: 3 } as const;

/** Most consequential first; nothing is dropped. */
export function judgmentOrder(judgments: ReadonlyArray<ReviewLedgerJudgmentProjection>): string[] {
  const place = (judgment: ReviewLedgerJudgmentProjection): number => judgment.primaryAnchors[0]?.position ?? Number.MAX_SAFE_INTEGER;
  return [...judgments].sort((left, right) => STANDING[left.standing] - STANDING[right.standing] || SEVERITY[left.severity] - SEVERITY[right.severity] || place(left) - place(right)).map((judgment) => judgment.judgmentId);
}

export interface AnchorWords { readonly kind: 'quotation' | 'candidates' | 'context' | 'none'; readonly text: string | null; readonly note: string | null }
/** Only text the program fetched and matched is shown as 原文 (#1862). */
export function anchorWords(anchor: ReviewLedgerAnchor | null): AnchorWords {
  if (anchor === null) return { kind: 'none', text: null, note: '没有记录原文位置。' };
  const note = quotationLine(anchor.quotation);
  switch (anchor.state) {
    case 'verbatim': return { kind: 'quotation', text: anchor.text, note };
    // The words stand in the manuscript more than once. They are shown as a choice still to be made, never as the passage meant.
    case 'candidates': return { kind: 'candidates', text: anchor.text, note };
    case 'context': return { kind: 'context', text: anchor.quotation.context ?? null, note };
    case 'unlocated': return { kind: 'none', text: null, note };
  }
}

export type FeedbackStep = 'view-text' | 'view-gaps' | 'keep-here' | 'decide';
export interface FeedbackAnswer { readonly fact: string; readonly step: FeedbackStep }

/**
 * 反馈条's first answer, from records on this computer alone: one fact that can be proved and one step. It never judges the editor's
 * words, and says so plainly when no record explains the judgement.
 */
export function explainFeedback(judgment: ReviewLedgerJudgmentProjection, ledger: ReviewLedgerProjection, brief: BookBriefFields | null): FeedbackAnswer {
  const recheck = judgment.recheck[0];
  if (recheck !== undefined) return { fact: `${recheck.detail}${recheck.recovery}`, step: 'view-text' };
  const loose = judgment.primaryAnchors.find((anchor) => anchor.state !== 'verbatim');
  if (judgment.primaryAnchors.length === 0 || loose !== undefined) {
    const fact = loose?.state === 'candidates' ? '这条判断引的文字在稿件里不止一处，还没有确定是哪一处' : loose?.state === 'context' ? '这条判断的依据只能定位到段，没有逐字对上原文' : '这条判断没有能在稿件里核对的原文依据';
    return { fact, step: loose?.blockId == null ? 'decide' : 'view-text' };
  }
  const places = [...judgment.primaryAnchors, judgment.counterexample?.anchor ?? null].flatMap((anchor) => anchor?.position ?? []);
  const unread = ledger.chapters.find((chapter) => chapter.state !== 'read' && places.some((position) => position >= chapter.startPosition && position <= chapter.endPosition));
  if (unread !== undefined) return { fact: `「${unread.title ?? '这一章'}」${REVIEW_LEDGER_CHAPTER_LABELS[unread.state]}，涉及它的判断暂不成立`, step: 'view-gaps' };
  if (brief !== null && brief.protectedStyle !== null) return { fact: `简报写明要保留：${brief.protectedStyle}`, step: 'keep-here' };
  if (judgment.premises === null) return { fact: `这条判断${REVIEW_LEDGER_UNRECORDED_PREMISES}，说不出它凭什么这样看`, step: 'decide' };
  return { fact: '引文、覆盖和带入的要求都核对过，没有记录能解释这条判断为什么不合适', step: 'decide' };
}

const words = (text: string | null): string | null => { const line = (text ?? '').normalize('NFC').replace(/\s+/gu, ' ').trim(); return line === '' ? null : line; };
/** The typed fields as the Book's record keeps them: one trimmed line each, and nothing typed is 未定. */
export function recordedBrief(fields: BookBriefFields): BookBriefFields {
  return { ...fields, genre: words(fields.genre), protectedStyle: words(fields.protectedStyle), period: { ...fields.period, background: words(fields.period.background) } };
}
/** The editor's changes over a newer saved brief: only what they changed here stays theirs, and every other field is the newer one's. */
export function rebasedBrief(before: BookBriefFields, saved: BookBriefFields, edited: BookBriefFields): BookBriefFields {
  const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);
  return { genre: same(edited.genre, before.genre) ? saved.genre : edited.genre, protectedStyle: same(edited.protectedStyle, before.protectedStyle) ? saved.protectedStyle : edited.protectedStyle,
    period: { background: same(edited.period.background, before.period.background) ? saved.period.background : edited.period.background, scale: edited.period.scale === before.period.scale ? saved.period.scale : edited.period.scale },
    stage: edited.stage === before.stage ? saved.stage : edited.stage, people: same(edited.people, before.people) ? saved.people : edited.people };
}
/** What this review alone would carry: the changed ones among the three fields a start may set. */
export function briefOverride(saved: BookBriefFields, edited: BookBriefFields): BookBriefOverride | null {
  const next = recordedBrief(edited);
  const override: BookBriefOverride = { ...(next.genre === saved.genre ? {} : { genre: next.genre }), ...(next.protectedStyle === saved.protectedStyle ? {} : { protectedStyle: next.protectedStyle }),
    ...(next.period.background === saved.period.background && next.period.scale === saved.period.scale ? {} : { period: next.period }) };
  return Object.keys(override).length === 0 ? null : override;
}
/** 当前阶段 or people were changed: they hold only once saved to the Book. */
export function briefNeedsSaving(saved: BookBriefFields, edited: BookBriefFields): boolean {
  const name = (person: BookBriefFields['people'][number]): string => `${person.field}:${person.name}`;
  return saved.stage !== edited.stage || saved.people.map(name).sort().join() !== edited.people.map(name).sort().join();
}

/** After this many versions the editor did not take, another is no longer recommended (§13.4). */
export const REWORK_RECOMMENDATION_LIMIT = 2;
