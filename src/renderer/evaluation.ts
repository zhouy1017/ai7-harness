import type { TaskLaunchRequest } from './task-drawer.js';
import { serviceWords } from './service-wording.js';
import { retainPollInteraction, pollControlEngaged, onPollControlEnd } from './poll-interaction.js';
import { filterChoices, menuPanel, stateTerm } from './components/controls.js';
import { identityWords, technicalWords } from './technical-layer.js';
import { modelEffortWords } from './model-effort-labels.js';
import { copyPlainText } from './clipboard-text.js';
import type {
  EvaluationAdjustment,
  EvaluationAdjustmentReasonId,
  EvaluationConclusion,
  EvaluationContent,
  EvaluationInitialDraftProjection,
  EvaluationReadersReportTemplateProjection,
  EvaluationRecordProjection,
  EvaluationRecordSummaryProjection,
  EvaluationRewriteDecision,
  EvaluationWorkspaceProjection,
  ProductionDocumentProjection,
  ReadersReportTemplate,
  RendererApi,
  ServiceWireJobProjection as ServiceJobProjection,
} from '../shared/protocol.js';
import { MAX_WRITING_MATERIALS, MAX_WRITING_MATERIAL_GRAPHEMES, MAX_WRITING_MATERIALS_TOTAL_GRAPHEMES, READERS_REPORT_TEMPLATE_LABELS } from '../shared/protocol.js';
import { mountManuscriptExport } from './manuscript-export.js';
import { documentExportLabel } from './production-document-labels.js';
import {
  EVALUATION_ADJUSTMENT_REASONS,
  evaluationItemAdjusted,
  evaluationTotal,
  finalizationNeedsScore,
  recommendationBlocked,
  validEvaluationScore,
  type EvaluationRiskLevel,
} from '../shared/evaluation-scoring.js';
import {
  EVALUATION_ADJUSTMENT_LEGEND,
  EVALUATION_ADJUSTMENT_NOTE,
  EVALUATION_ADJUSTMENT_REASON_LABELS,
  EVALUATION_AI7_HEADING,
  EVALUATION_AI7_NONE,
  EVALUATION_AI7_OPEN_TASK,
  EVALUATION_AI7_STATUS,
  EVALUATION_AI7_SUGGESTED,
  EVALUATION_GENERATE,
  EVALUATION_MANUAL_START,
  EVALUATION_REGENERATE,
  EVALUATION_REPORT_EDIT,
  EVALUATION_REPORT_HEADING,
  EVALUATION_REPORT_NEXT_STEP,
  EVALUATION_REPORT_UNSAVED,
  EVALUATION_SHOW_LATEST_REPORT,
  evaluationReportEditReason,
  evaluationAi7CalibrationLine,
  evaluationAi7ConclusionLine,
  evaluationAi7ItemLine,
  evaluationAi7LatestLine,
  evaluationAi7RecordLine,
  evaluationAi7TaskLine,
  evaluationAi7EvidenceLine,
  evaluationAi7EvidenceSummary,
  evaluationAi7UnreadLine,
  EVALUATION_AI7_PENDING,
  EVALUATION_COMMENT,
  EVALUATION_CONCLUSION_LEGEND,
  EVALUATION_FINALIZE,
  EVALUATION_FINALIZE_NEEDS_SCORE,
  EVALUATION_NOT_RATED,
  EVALUATION_NOT_RATED_REASON,
  EVALUATION_READINESS,
  EVALUATION_RECOMMEND_BLOCKED,
  EVALUATION_RISK_LEVELS,
  EVALUATION_RISK_REVIEWED,
  EVALUATION_RISK_STATEMENT,
  EVALUATION_RISKS_HEADING,
  EVALUATION_SAVE,
  EVALUATION_SCORE,
  evaluationSkipDamagedLine,
  evaluationSkippedRecordsLine,
  evaluationStartLabel,
  evaluationStartingScore,
  EVALUATION_STATUS,
  EVALUATION_STAY,
  EVALUATION_STRENGTHS,
  EVALUATION_VERDICT,
  EVALUATION_VERSIONS_HEADING,
  EVALUATION_WEAKNESSES,
  READERS_REPORT_ACTIONS,
  READERS_REPORT_HEADING,
  READERS_REPORT_LEDE,
  READERS_REPORT_STATUS,
  readersReportBasisLine,
  readersReportDraftLine,
  readersReportDraftedLine,
  readersReportTaskLine,
  EVALUATION_COMPARABLE_SOURCE_SERIES,
  EVALUATION_COMPARABLES_EMPTY_SERIES,
  EVALUATION_COMPARABLES_HEADING,
  EVALUATION_COMPARABLES_NO_SERIES,
  EVALUATION_COMPARABLES_NO_WEB,
  EVALUATION_COMPARABLES_UNREADABLE,
  EVALUATION_MARKET_AI7,
  EVALUATION_MARKET_HEADING,
  EVALUATION_MARKET_LEDE,
  EVALUATION_MARKET_LISTS,
  EVALUATION_MARKET_NONE_ALONE,
  EVALUATION_MARKET_NONE_INITIAL,
  EVALUATION_MARKET_OFFLINE,
  EVALUATION_PREDICTION_HEADING,
  EVALUATION_PREDICTION_LABELS,
  EVALUATION_PREDICTION_NONE,
  EVALUATION_PREDICTION_NOT_PROMISE,
  EVALUATION_REWRITE_ACTIONS,
  EVALUATION_REWRITE_AFTER,
  EVALUATION_REWRITE_BEFORE,
  EVALUATION_REWRITE_EMPTY,
  EVALUATION_REWRITE_HEADING,
  EVALUATION_REWRITE_STALE,
  EVALUATION_REWRITE_STATUS,
  EVALUATION_REWRITE_VERDICT,
  evaluationComparableLine,
  evaluationComparablesMoreLine,
  evaluationPredictionLine,
  evaluationPricingLines,
  evaluationRewriteDecidedLine,
  evaluationRewriteProposalLine,
  evaluationRewriteReadingLine,
  evaluationRewriteTaskLine,
  evaluationBandLabel,
  evaluationComparisonLines,
  evaluationDayTells,
  evaluationDiscardAndOpen,
  evaluationFinalized,
  evaluationFinalizedLine,
  evaluationHeading,
  evaluationReportDay,
  evaluationItemLegend,
  evaluationRevisionLine,
  evaluationUnreadableLine,
  evaluationScoreFeedback,
  evaluationScoreInvalidLine,
  evaluationStarted,
  evaluationTotalLine,
  evaluationUnsavedLine,
  evaluationVersionLine,
} from './evaluation-labels.js';
import { taskMaterialSelection, taskMaterialSelectionReason, taskMaterialSendLine, taskMaterialSizeText, reconcileTaskMaterialSelection, acknowledgeTaskMaterialRemovals, similarMaterialsField } from './task-material-selection.js';
import { localInstantLabel } from './plan-preview-labels.js';
import { NATIVE_WEB_SWITCH, NATIVE_WEB_TASK_RUN } from './native-web-labels.js';
import { createNativeWebNotices } from './native-web-report.js';
import type { NativeWebRunReference, NativeWebSwitchApi } from '../shared/protocol/native-web.js';

/**
 * ②C 评估 (Issue #429, plan slice S81a; editor-surfaces §5, V2-UX-EVAL-001 to EVAL-005, EVAL-007, EVAL-012): the Book's
 * versions, and the one on show as a form the editor fills in — each item's 得分 out of its 满分 or `不评` with a reason, with
 * its band and 评语; the two risk items at 低 / 中 / 高 with a statement, and a person's review of a 高 one; what is still
 * missing, the strengths, the weaknesses and 总评; and the conclusion, chosen by the editor, `推荐出版` waiting on every
 * unreviewed 高. The total follows as the editor types. `保存评估` records the form; `定稿` closes the version, which then reads
 * as it was; `重新评估` begins the next, compared with it item by item.
 */
export interface MountEvaluationOptions {
  readonly root: HTMLElement;
  readonly api: Pick<RendererApi, 'searchReferableMaterials' | 'inspectEvaluation' | 'startEvaluation' | 'saveEvaluation' | 'prepareInitialEvaluation' | 'prepareReadersReport' |
    'createReadersReportDraft' | 'prepareEvaluationRewrite' | 'decideEvaluationRewrite' | 'reviewManuscriptExport' | 'chooseManuscriptExportDestination' | 'approveManuscriptExport' | 'revealManuscriptExport' | 'runEditorClipboardCommand'> &
    // The record of a Run's own web tools and the editor's switch after a failed one (Issue #1771): a host without them shows neither.
    Partial<NativeWebSwitchApi>;
  readonly setStatus: (message: string, tone?: 'busy' | 'success' | 'error') => void;
  readonly errorMessage: (error: unknown, fallback: string) => string;
  readonly technicalDetails: (key: string, ...rows: HTMLElement[]) => HTMLElement;
  /** The shell's own follow of a cooperative job: AI7 初评's preparation (Issue #429, S81b1). */
  readonly awaitServiceJob: (initial: ServiceJobProjection, onProgress: (job: ServiceJobProjection) => void) => Promise<ServiceJobProjection>;
  /** Open AI7 初评's plan in the Task Drawer, whose bar starts it. */
  readonly openPlan: (taskIntentId: string) => void;
  /** The route's Book, which 审稿意见's export card binds every answer to (Issue #429, S81c). */
  readonly bookId: string;
  openLaunch(request: TaskLaunchRequest): void;
  /** Open 审稿意见's plan in the Task Drawer (Issue #429, S81c). */
  readonly openReadersReportPlan: (taskIntentId: string) => void;
  /** Open 按我的评分重写评语's plan in the Task Drawer (Issue #429, S81b2). */
  readonly openRewritePlan: (taskIntentId: string) => void;
  /** Open a 审稿意见 draft on the manuscript surface, as 交付物 opens a document. */
  readonly openDraft: (draft: { typeId: string; typeLabel: string; document: ProductionDocumentProjection }) => Promise<void>;
}

/** The states in which AI7's 初评 is still under way or waiting: 评估 reads it again until it settles. */
const INITIAL_UNDER_WAY: ReadonlySet<string> = new Set(['waiting', 'admitted', 'executing', 'cancelling', 'pausing', 'queued']);
/** How often 评估 reads a 初评 under way again. */
const INITIAL_POLL_MS = 1000;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = identityWords(text, className);
  if (tag === 'button') node.className = `${node.className} btn`.trim();
  return node;
}

function action(label: string, tone: 'primary' | 'secondary' | 'quiet', name: string, run: () => void): HTMLButtonElement {
  const node = el('button', `button ${tone}`, label);
  node.type = 'button';
  node.dataset['evaluationAction'] = name;
  node.addEventListener('click', run);
  return node;
}

/** 🔒 锁定（AI 不修改）on 评估 (Issue #1412): what each lock toggle says, locked or not, and what it does. */
export const EVALUATION_AI_LOCK_WORDS = {
  item: '🔒 锁定本项',
  part: '🔒 锁定本节',
  locked: '🔒 已锁定',
  hint: '锁定后，按我的修改重新生成时这部分保持你的原文；点击解锁。',
  unlockedHint: '锁定后，按我的修改重新生成时这部分保持你的原文。',
} as const;

/** One lock toggle of a version: an item by its id, or 总评 / 主要优点 / 主要问题 by their key. */
function aiLockToggle(key: string, locked: boolean, part: boolean, run: () => void): HTMLButtonElement {
  const node = el('button', 'button quiet evaluation-ai-lock', locked ? EVALUATION_AI_LOCK_WORDS.locked : part ? EVALUATION_AI_LOCK_WORDS.part : EVALUATION_AI_LOCK_WORDS.item);
  node.type = 'button';
  node.dataset['evaluationAiLock'] = key;
  node.setAttribute('aria-pressed', String(locked));
  node.title = locked ? EVALUATION_AI_LOCK_WORDS.hint : EVALUATION_AI_LOCK_WORDS.unlockedHint;
  node.addEventListener('click', run);
  return node;
}

function field<T extends HTMLInputElement | HTMLTextAreaElement>(label: string, control: T): HTMLLabelElement {
  const wrapper = el('label', 'evaluation-field');
  wrapper.append(el('span', undefined, label), control);
  return wrapper;
}

function textarea(value: string, name: string, rows = 2): HTMLTextAreaElement {
  const node = el('textarea');
  node.rows = rows;
  node.value = value;
  node.dataset['evaluationField'] = name;
  return node;
}

function radio(name: string, value: string, label: string, checked: boolean, disabled: boolean): HTMLLabelElement {
  const wrapper = el('label', 'evaluation-choice');
  const input = el('input');
  input.type = 'radio';
  input.name = name;
  input.value = value;
  input.checked = checked;
  input.disabled = disabled;
  wrapper.append(input, el('span', undefined, label));
  return wrapper;
}

/**
 * 评估's 允许参考 fieldset (Issue #428, #795 item 7): the statement and background note, one choice per offered 资料库 item with
 * its extracted length, why a choice is off, the send line for a bounded selection, and the latest Tasks' frozen rows. Ticking
 * one updates `selected` and asks the page to repaint its fieldset. Exported so the real rows run under a DOM stub in tests.
 */
export function evaluationMaterialsField(
  page: Pick<EvaluationWorkspaceProjection, 'materials' | 'materialReferences'>,
  kind: 'initial' | 'readersReport',
  selected: Set<string>,
  available: boolean,
  busy: boolean,
  repaint: (materialId: string) => void,
  templateLabel?: string,
): HTMLElement {
  const fieldset = el('fieldset', 'evaluation-materials');
  fieldset.dataset['evaluationMaterials'] = kind;
  const legend = el('legend', undefined, templateLabel === undefined ? '允许参考 · 资料库' : `允许参考 · 资料库 · 「${templateLabel}」`);
  if ((page.materials?.more ?? 0) > 0) legend.append(el('span', undefined, ' · '), el('span', undefined, `另有 ${page.materials!.more} 份资料未列出。`));
  fieldset.append(legend);
  const items = page.materials?.items ?? [];
  const guidance = items.length === 0 ? page.materials?.statement ?? '暂无可参考的资料库资料。'
    : `最多参考 ${MAX_WRITING_MATERIALS} 份，每份不超过 ${MAX_WRITING_MATERIAL_GRAPHEMES.toLocaleString('zh-CN')} 字、合计不超过 ${MAX_WRITING_MATERIALS_TOTAL_GRAPHEMES.toLocaleString('zh-CN')} 字；只参照、不照抄，不改变评估方案或${kind === 'readersReport' ? '定稿' : '初评'}的分数、评语与结论。`;
  if (items.length === 0) legend.append(el('span', undefined, ' · '), el('span', undefined, serviceWords(guidance)));
  else fieldset.append(el('p', 'field-note', guidance));
  // A choice the page no longer offers, or no longer lets be ticked, leaves the selection with its reason (Issue #759).
  const { kept: retained, removals } = reconcileTaskMaterialSelection(selected, items, selected);
  selected.clear();
  for (const id of retained) selected.add(id);
  if (removals.length > 0) {
    const removed = el('ul');
    for (const note of removals) removed.append(el('li', 'evaluation-material-removed', note));
    fieldset.append(removed);
  }
  for (const item of items) {
    const label = el('label', 'evaluation-choice');
    const input = el('input');
    input.type = 'checkbox';
    input.dataset['evaluationMaterial'] = item.materialId;
    input.checked = selected.has(item.materialId);
    const reason = taskMaterialSelectionReason(item, items, selected);
    input.disabled = busy || !available || (reason !== null && !input.checked);
    input.addEventListener('change', () => {
      acknowledgeTaskMaterialRemovals(selected);
      if (input.checked) selected.add(item.materialId);
      else selected.delete(item.materialId);
      repaint(item.materialId);
    });
    const name = el('span', undefined, `《${item.title}》 · ${taskMaterialSizeText(item)}`);
    if (reason !== null) name.append(el('span', undefined, ' · '), el('span', undefined, serviceWords(reason)));
    label.append(input, name);
    fieldset.append(label);
  }
  const sending = taskMaterialSendLine(items, selected);
  if (sending !== null) fieldset.append(el('p', 'field-note evaluation-material-send', sending));
  const frozen = page.materialReferences?.[kind] ?? [];
  if (frozen.length > 0) {
    const list = el('ul', 'evaluation-material-pins');
    for (const line of frozen) list.append(el('li', 'evaluation-material-pin', line));
    fieldset.append(el('strong', undefined, '这份计划允许参考：'), list);
  }
  return fieldset;
}

/** Optional reference choices belong to segment 2 of the full plan, never the evaluation page. */
export function evaluationPlanReferenceField(options: {
  api: Pick<RendererApi, 'inspectEvaluation' | 'prepareInitialEvaluation' | 'prepareReadersReport' | 'searchReferableMaterials'>;
  bookId: string; ref: string; kind: 'initial-evaluation' | 'readers-report'; editable: boolean;
  reference: ReadonlyArray<string>;
  awaitJob(job: ServiceJobProjection): Promise<ServiceJobProjection>;
  change(operation: () => Promise<string>): void;
}): HTMLElement {
  const host = el('div', 'task-reference-chips');
  host.dataset['evaluationPlanReferences'] = '';
  for (const text of options.reference) host.append(stateTerm(text));
  if (options.reference.length === 0) host.append(el('span', undefined, '不参考其他材料'));
  if (!options.editable) return host;
  void options.api.inspectEvaluation({ recordId: null }).then((page) => {
    if (!host.isConnected || page.bookId !== options.bookId) return;
    const initial = options.kind === 'initial-evaluation';
    const task = initial ? page.initial.task : page.readersReport.task;
    if (task?.taskIntentId !== options.ref || task.state !== 'prepared') return;
    const template = page.readersReport.task?.template;
    const input = initial ? page.materialReferences?.initialInput : page.materialReferences?.readersReportInput;
    const selected = new Set(input?.materialIds ?? []);
    let seriesId = initial ? page.materialReferences?.initialInput?.seriesId ?? null : null;
    const update = (): void => options.change(async () => {
      const materialIds = taskMaterialSelection(page.materials?.items ?? [], selected);
      const job = initial ? await options.api.prepareInitialEvaluation({ materialIds, seriesId })
        : await options.api.prepareReadersReport({ template: template!, materialIds });
      const completed = await options.awaitJob(job);
      const result = completed.result;
      if (completed.state !== 'completed' || !result || !('initial' in result)) throw new Error('未能更新参考资料。');
      const ref = (initial ? result.initial.task : result.readersReport.task)?.taskIntentId;
      if (!ref) throw new Error('未能更新参考资料。');
      return ref;
    });
    const materialLines = page.materialReferences?.[initial ? 'initial' : 'readersReport'] ?? [];
    const basis = options.reference.filter((line) => !materialLines.includes(line));
    host.replaceChildren(...basis.map((line) => stateTerm(serviceWords(line))), evaluationMaterialsField(page, initial ? 'initial' : 'readersReport', selected, true, false, update));
    host.append(similarMaterialsField(options.api, page.bookId, page.materials?.items ?? [], selected, (id) => { selected.add(id); update(); }));
    if (initial && page.market.series.length > 0) host.append(filterChoices({ label: '书系参考',
      choices: [['', '仅本书'], ...page.market.series.map((series) => [series.seriesId, `书系《${series.title}》`] as const)],
      value: seriesId ?? '', change: (value) => { seriesId = value || null; update(); },
    }));
  }).catch(() => { if (host.isConnected) host.append(el('p', undefined, '参考资料读取失败，请重新打开计划。')); });
  return host;
}

export function mountEvaluation(options: MountEvaluationOptions): { load(): Promise<void>; refresh(): void } {
  const { root, api, setStatus, errorMessage, technicalDetails } = options;
  root.classList.add('evaluation');
  const pageHeading = el('h2', 'evaluation-title', '评估'); pageHeading.tabIndex = -1;
  root.append(pageHeading);
  let busy = false;
  let workspace: EvaluationWorkspaceProjection | null = null;
  let refusal: string | null = null;
  let poll: number | null = null;
  let paintDeferred = false;
  /**
   * The AI7 report the editor set aside by opening a version from the list or beginning one alone (Issue #1406): the page stays
   * on that version while this report is the latest — `'none'` when there was none — and a newer report leads again.
   */
  let pickedOver: string | null = null;
  // The model's own web tools, beside the output whose Run used them (ADR 0110, Issue #1771). A Run is drawn once per drawing:
  // a result is placed before the task line that names the same Run. Nothing starts here but by the editor's press.
  const nativeWeb = createNativeWebNotices({ bookId: options.bookId, api,
    onStarted: () => { setStatus(NATIVE_WEB_SWITCH.started, 'success'); surface.refresh(); } });
  const placedRuns = new Set<string>();
  const placeNativeWeb = (parent: HTMLElement, reference: NativeWebRunReference | null | undefined, label?: string): void => {
    const runRecordId = reference?.nativeWebRunRecordId;
    const notice = runRecordId === undefined || placedRuns.has(runRecordId) ? null : nativeWeb.notice(runRecordId, label);
    if (notice === null) return;
    placedRuns.add(runRecordId!);
    parent.append(notice);
  };
  const pick = (): void => { pickedOver = workspace?.initial.latest?.revisionId ?? 'none'; };

  /** Copy the report on show, including unsaved form values, through the editor's existing clipboard path. */
  const copyReportButton = (page: EvaluationWorkspaceProjection, record: EvaluationRecordProjection | null): HTMLButtonElement => {
    const copy = action('复制评估报告', 'secondary', 'copy-report', () => {
      const form = root.querySelector<HTMLElement>('.evaluation-record');
      const content = record === null ? null : form === null ? record.content : collect(form, record);
      const initial = record === null ? page.initial.latest : record.initial;
      const profile = record?.profile ?? page.initial.latest?.profile ?? page.profile;
      const total = content === null ? initial!.total : evaluationTotal(profile.items.map((item, index) => ({
        fullMarks: item.fullMarks, score: content.items[index]!.score !== null && validEvaluationScore(content.items[index]!.score!, item.fullMarks) ? content.items[index]!.score : null,
        notRated: content.items[index]!.notRated !== null,
      })));
      const lines = [`${page.bookTitle} · 评估报告`, evaluationTotalLine(profile, total)];
      if (initial?.modelLabel) lines.push(`模型 ${modelEffortWords(initial.modelLabel)}`);
      const unread = initial === null ? null : evaluationAi7UnreadLine(initial);
      if (unread !== null) lines.push(unread);
      if (record !== null && unsaved()) lines.push('包含尚未保存的修改');
      for (const item of profile.items) {
        const entry = content?.items.find(value => value.itemId === item.itemId) ?? initial?.items.find(value => value.itemId === item.itemId);
        if (entry === undefined) continue;
        lines.push('', `${item.label}：${entry.score ?? EVALUATION_NOT_RATED}${entry.score === null ? '' : ` / ${item.fullMarks}`}`, entry.comment ?? '');
        if ('notRated' in entry && entry.notRated !== null) lines.push(`${EVALUATION_NOT_RATED_REASON}：${entry.notRated}`);
        for (const evidence of initial?.items.find(value => value.itemId === item.itemId)?.evidence ?? []) lines.push(`原文依据：${evidence.note}`);
      }
      for (const risk of content?.risks ?? []) {
        const label = profile.risks.find(value => value.riskId === risk.riskId)!.label;
        lines.push('', `${label}：${risk.level === null ? '尚未评定' : EVALUATION_RISK_LEVELS[risk.level]}`, risk.statement ?? '', risk.reviewed ? EVALUATION_RISK_REVIEWED : '');
      }
      for (const [label, values] of [
        [EVALUATION_READINESS, content?.readiness ?? []],
        [EVALUATION_STRENGTHS, content?.strengths ?? initial?.strengths ?? []],
        [EVALUATION_WEAKNESSES, content?.weaknesses ?? initial?.weaknesses ?? []],
        [EVALUATION_VERDICT, content?.verdict ? [content.verdict] : []],
        [EVALUATION_REPORT_NEXT_STEP, initial?.nextStep ? [initial.nextStep] : []],
      ] as const) if (values.length > 0) lines.push('', label, ...values);
      const conclusion = content === null ? initial?.suggestedConclusion : content.conclusion;
      lines.push('', `${content === null ? 'AI7 建议结论' : EVALUATION_CONCLUSION_LEGEND}：${profile.conclusions.find(value => value.conclusion === conclusion)?.label ?? '尚未选择'}`);
      const market = marketNode(page, initial);
      for (const part of market.querySelectorAll('h3, h4, p, dt, li')) if (part.textContent) lines.push(part.textContent);
      copy.disabled = true;
      void copyPlainText(api, lines.filter(line => line.length > 0).join('\n')).then(
        () => setStatus('评估报告已复制。', 'success'),
        (error: unknown) => setStatus(errorMessage(error, '无法复制评估报告。'), 'error'),
      ).finally(() => { copy.disabled = busy; });
    });
    copy.disabled = busy;
    return copy;
  };

  // 审稿意见's DOCX export (Issue #429, S81c): ④ 导出's own card, drawn into one slot every paint of the 审稿意见 block takes
  // back, so a card open across a repaint keeps its state.
  const exportSlot = el('div', 'readers-report-export-slot');
  const exporter = mountManuscriptExport({
    root: exportSlot,
    bookId: options.bookId,
    api,
    technicalDetails: (gridClass, ...rows) => technicalDetails(gridClass ?? '', ...rows),
    setStatus,
    errorMessage,
    onChanged: () => undefined,
    openerOf: (target) => target.kind === 'document'
      ? root.querySelector<HTMLElement>(`.evaluation-readers-report li[data-document-id="${CSS.escape(target.documentId)}"] [data-export-menu] > summary`)
      : null,
  });

  /**
   * 审稿意见 (Issue #429, S81c; EVAL-013): the 定稿 version it drafts from, that the house has no 审稿意见 among its 范例 yet,
   * the latest Task, and per template — 起草, its plan, its drafted result to open, or its draft with its versions and 导出….
   */
  const readersReportNode = (page: EvaluationWorkspaceProjection): HTMLElement => {
    const report = page.readersReport;
    const section = el('section', 'evaluation-readers-report');
    section.dataset['readersReportState'] = report.task?.state ?? 'none';
    const heading = el('h3', undefined, READERS_REPORT_HEADING);
    heading.tabIndex = -1;
    const context = el('p', 'field-note', `${READERS_REPORT_LEDE.replace(/。$/u, '')}；`);
    context.append(el('span', 'readers-report-exemplars', `${serviceWords(report.exemplars.statement).replace(/。$/u, '')}。`));
    section.append(heading, context);
    const basis = readersReportBasisLine(report.basis);
    if (basis !== null) section.append(el('p', 'readers-report-basis', basis));
    const task = report.task;
    if (task !== null) section.append(el('p', 'readers-report-task', `${readersReportTaskLine(task, READERS_REPORT_TEMPLATE_LABELS[task.template])}${task.modelLabel ? ` · ${modelEffortWords(task.modelLabel)}` : ''}`));
    // A prepared plan whose frozen reference went away can never start: 评估 offers its preparation again, as the plan says.
    const reportBlocked = page.materialReferences?.blocked.readersReport === true;
    // The bar is bound to one named template that may start now (the first whose row offers 起草); a row's 起草 binds it to its own.
    const startable = report.templates.filter(entry => entry.draft === null && entry.drafted === null
      && (entry.prepare.allowed || task !== null && task.template === entry.template && task.state === 'prepared' && !reportBlocked));
    const reportBar = el('div', 'evaluation-readers-report-launch');
    const bindTemplate = (entry: EvaluationReadersReportTemplateProjection): void => options.openLaunch({ bookId: page.bookId, operation: 'launchReadersReport',
      title: '审稿意见', mount: reportBar, inputEvents: root, startLabel: `${READERS_REPORT_ACTIONS.prepare}${entry.label}`, startDisabled: busy,
      input: { template: entry.template }, readInput: () => ({ template: entry.template }) });
    if (startable[0] !== undefined) { bindTemplate(startable[0]); section.append(reportBar); }
    const startTemplate = (template: ReadersReportTemplate): void => {
      const entry = startable.find(candidate => candidate.template === template);
      if (entry === undefined || busy) return;
      bindTemplate(entry);
      reportBar.querySelector<HTMLButtonElement>('[data-task-drawer-control="launch"]')?.click();
    };
    const list = el('ul', 'readers-report-templates');
    for (const entry of report.templates) {
      const item = el('li');
      item.dataset['template'] = entry.template;
      const template = el('div', 'readers-report-template-heading');
      template.append(el('h4', 'readers-report-template', entry.label));
      item.append(template);
      const row = el('div', 'button-row');
      const own = task !== null && task.template === entry.template;
      if (entry.draft !== null) {
        const draft = entry.draft;
        item.dataset['documentId'] = draft.document.documentId;
        template.append(' · ', el('span', 'readers-report-draft', readersReportDraftLine(draft)));
        const open = action(READERS_REPORT_ACTIONS.openDraft, 'primary', 'open-draft', () => void openDraft(draft));
        open.dataset['readersReportAction'] = 'open-draft';
        open.disabled = busy;
        row.append(open);
        const latest = draft.document.versions[0];
        if (latest !== undefined) {
          const menu = exporter.menu({ kind: 'document', documentId: draft.document.documentId, revisionId: latest.revisionId },
            documentExportLabel(draft.typeLabel, latest.label));
          menu.dataset['readersReportExport'] = '';
          for (const button of menu.querySelectorAll('button')) button.disabled = busy || exporter.busy();
          row.append(menu);
        }
      } else if (entry.drafted !== null) {
        const drafted = entry.drafted;
        template.append(' · ', el('span', 'readers-report-drafted', readersReportDraftedLine(drafted)));
        const create = action(READERS_REPORT_ACTIONS.createDraft, 'primary', 'create-draft', () => void createDraft(drafted.revisionId));
        create.dataset['readersReportAction'] = 'create-draft';
        create.disabled = busy;
        row.append(create);
      } else if (own && task.state === 'prepared' && !reportBlocked) {
        // A plan prepared but not started (Issue #1410 item 11): 起草 starts it; the plan stays one disclosure away.
        const start = action(READERS_REPORT_ACTIONS.prepare, 'primary', 'prepare-readers-report', () => startTemplate(entry.template));
        start.dataset['readersReportAction'] = 'prepare';
        const open = action(READERS_REPORT_ACTIONS.openPlan, 'quiet', 'open-readers-report-plan', () => options.openReadersReportPlan(task.taskIntentId));
        open.dataset['readersReportAction'] = 'open-plan';
        start.disabled = open.disabled = busy;
        row.append(start, open);
      } else if (entry.prepare.allowed) {
        const prepare = action(READERS_REPORT_ACTIONS.prepare, 'secondary', 'prepare-readers-report', () => startTemplate(entry.template));
        prepare.dataset['readersReportAction'] = 'prepare';
        prepare.disabled = busy;
        row.append(prepare);
      } else {
        template.append(' · ', el('span', 'readers-report-reason', serviceWords(entry.prepare.reason)));
      }
      const modelLabel = entry.draft?.modelLabel ?? entry.drafted?.modelLabel;
      if (modelLabel) template.append(' · ', el('span', 'evaluation-report-model', modelEffortWords(modelLabel)));
      if (own && (task.state !== 'prepared' || reportBlocked)) {
        const open = action(READERS_REPORT_ACTIONS.openTask, 'quiet', 'open-readers-report-task', () => options.openReadersReportPlan(task.taskIntentId));
        open.dataset['readersReportAction'] = 'open-task';
        open.disabled = busy;
        row.append(open);
      }
      if (row.childElementCount > 0) item.append(row);
      // Beside the result it belongs to, in the Book's own page: never inside the draft document's text.
      placeNativeWeb(item, entry.draft ?? entry.drafted);
      list.append(item);
    }
    section.append(list, exportSlot);
    placeNativeWeb(section, task, NATIVE_WEB_TASK_RUN);
    return section;
  };

  /** Read the page again after a Task started, keeping the version the editor is in. */
  const reread = async (): Promise<void> => {
    if (workspace !== null) workspace = { ...await api.inspectEvaluation({ recordId: workspace.record?.recordId ?? null, recordsBefore: workspace.recordsBefore }), record: workspace.record };
  };

  /** 打开草稿 of a drafted result: the draft document is made, then opened on the manuscript surface. */
  const createDraft = async (revisionId: string): Promise<void> => {
    if (busy || workspace === null) return;
    busy = true;
    refusal = null;
    setStatus(READERS_REPORT_STATUS.creating, 'busy');
    paint(null, true);
    const template = workspace.readersReport.templates.find((entry) => entry.drafted?.revisionId === revisionId)?.template ?? null;
    try {
      const page = await api.createReadersReportDraft({ revisionId });
      busy = false;
      workspace = { ...page, record: workspace.record };
      const draft = page.readersReport.templates.find((entry) => entry.template === template)?.draft ?? null;
      paint(null, true);
      if (draft === null) throw new Error(READERS_REPORT_STATUS.openFailed);
      await options.openDraft(draft);
    } catch (error) {
      busy = false;
      refusal = errorMessage(error, READERS_REPORT_STATUS.openFailed);
      setStatus(refusal, 'error');
      if (root.isConnected) paint('.evaluation-readers-report h3', true);
    }
  };

  const openDraft = async (draft: { typeId: string; typeLabel: string; document: ProductionDocumentProjection }): Promise<void> => {
    if (busy) return;
    try {
      await options.openDraft(draft);
    } catch (error) {
      refusal = errorMessage(error, READERS_REPORT_STATUS.openFailed);
      setStatus(refusal, 'error');
      if (root.isConnected) paint('.evaluation-readers-report h3', true);
    }
  };

  /**
   * AI7's 评估 Task (Issue #429, S81b1; Issue #1406): its state, the latest report in one line, and the one action — 生成评估报告
   * before any report, 重新生成评估报告 after. The report itself reads below it, never behind a manual start.
   */
  const initialNode = (page: EvaluationWorkspaceProjection, reportHidden: boolean, offerEdit: boolean): HTMLElement => {
    const initial = page.initial;
    const section = el('section', 'evaluation-initial');
    if (page.recordCount === 0 && initial.latest === null) section.classList.add('surface-empty');
    section.dataset['initialState'] = initial.task?.state ?? 'none';
    const heading = el('h3', undefined, EVALUATION_AI7_HEADING);
    heading.tabIndex = -1;
    section.append(heading);
    const latest = initial.latest;
    if (latest === null) section.append(el('p', 'lede evaluation-initial-none', EVALUATION_AI7_NONE));
    const initialBlocked = page.materialReferences?.blocked.initial === true;
    if (initial.task?.historicalMarker !== undefined) section.append(el('p', 'attention-note', initial.task.historicalMarker));
    if (initial.task !== null) {
      const taskLine = el('p', 'evaluation-initial-task', evaluationAi7TaskLine(initial.task));
      if (initial.task.modelLabel) taskLine.append(` · ${modelEffortWords(initial.task.modelLabel)}`);
      if (initial.task.historicalMarker !== undefined) taskLine.append(` · ${initial.task.historicalMarker}`);
      section.append(taskLine);
    }
    if (latest !== null) {
      section.dataset['initialRevision'] = latest.revisionId;
      section.dataset['initialCurrent'] = String(latest.current);
      section.append(el('p', 'evaluation-initial-latest', evaluationAi7LatestLine(latest.profile ?? page.profile, latest)));
    }
    placeNativeWeb(section, latest);
    placeNativeWeb(section, initial.task, NATIVE_WEB_TASK_RUN);
    const row = el('div', 'button-row evaluation-initial-actions');
    const task = initial.task;
    const canStart = initial.prepare.allowed || (task?.state === 'prepared' && !initialBlocked);
    const start = action(latest === null ? EVALUATION_GENERATE : EVALUATION_REGENERATE, latest === null ? 'primary' : 'secondary', 'start-initial', () => void prepareInitial());
    const preview = action('先看计划', 'quiet', 'prepare-initial', () => void prepareInitial(true));
    preview.classList.add('text-link');
    start.disabled = preview.disabled = busy || !canStart;
    if (canStart) {
      options.openLaunch({ bookId: page.bookId, operation: 'launchInitialEvaluation', title: '评估报告', mount: row, inputEvents: root, startLabel: latest === null ? EVALUATION_GENERATE : EVALUATION_REGENERATE, startDisabled: busy, input: {} });
      row.querySelector<HTMLElement>('[data-task-drawer-control="launch"]')?.setAttribute('data-evaluation-action', 'start-initial');
      row.querySelector<HTMLElement>('.task-launch-estimate summary button')?.setAttribute('data-evaluation-action', 'prepare-initial');
    } else row.append(start, preview);
    if (!canStart && !initial.prepare.allowed) section.append(el('p', 'evaluation-initial-reason', serviceWords(initial.prepare.reason)));
    if (task !== null && task.state !== 'prepared') {
      const open = action(EVALUATION_AI7_OPEN_TASK, 'quiet', 'open-initial-task', () => options.openPlan(task.taskIntentId));
      open.disabled = busy;
      row.append(open);
    }
    // The report on show was 定稿 or the page shows another version: 修改报告 begins the next version from AI7's latest report.
    if (offerEdit) {
      const edit = action(technicalWords(EVALUATION_REPORT_EDIT, '修改评估报告'), 'secondary', 'edit-report', () => void begin_(true));
      edit.disabled = busy;
      row.append(edit);
    }
    // A version opened from the list keeps the page on it; the newest report is one click back (Issue #1406).
    if (reportHidden) {
      const back = action(EVALUATION_SHOW_LATEST_REPORT, 'quiet', 'show-latest-report', () => void showLatestReport());
      back.disabled = busy;
      row.append(back);
    }
    section.append(row);
    return section;
  };

  /** AI7's evidence toward one item (EVAL-006): each note with the range it was read in, folded under its count. */
  const evidenceNode = (evidence: ReadonlyArray<{ unitOrdinal: number; note: string; blockIds: ReadonlyArray<string> }>, count: number, className: string): HTMLElement => {
    const node = el('details', className);
    const list = el('ul');
    for (const entry of evidence) {
      const line = el('li', undefined, evaluationAi7EvidenceLine(entry));
      line.dataset['unitOrdinal'] = String(entry.unitOrdinal);
      line.dataset['blockIds'] = entry.blockIds.join(' ');
      list.append(line);
    }
    node.append(el('summary', undefined, evaluationAi7EvidenceSummary(evidence.length, count)), list);
    return node;
  };

  /**
   * The full report AI7 returned (Issue #1406, #1407): the total and the conclusion it suggests, each item's score with its 评语
   * and the passages it rests on, the strengths, the problems and the next step — and below it the market section. 修改报告 makes
   * it the editor's version to change and save, whatever older version is still unfinished.
   */
  const reportNode = (page: EvaluationWorkspaceProjection, latest: NonNullable<EvaluationWorkspaceProjection['initial']['latest']>): HTMLElement => {
    const profile = latest.profile ?? page.profile;
    const node = el('article', 'evaluation-report');
    node.dataset['initialRevision'] = latest.revisionId;
    const heading = el('h3', undefined, technicalWords(EVALUATION_REPORT_HEADING, '评估报告'));
    heading.tabIndex = -1;
    node.append(heading, el('p', 'evaluation-report-line', evaluationAi7LatestLine(profile, latest)));
    if (latest.modelLabel) node.append(el('p', 'evaluation-report-model', `模型 ${modelEffortWords(latest.modelLabel)}`));
    if (!latest.complete) {
      node.append(el('p', 'attention-note', '这里只保留已读部分的意见。全书综合未完成，暂时不能评分或据此建立评估版本。请先在任务中核对未完成的步骤。'));
    }
    const unread = evaluationAi7UnreadLine(latest);
    if (unread !== null) node.append(el('p', 'field-note evaluation-initial-unread', unread));
    node.append(el('p', 'evaluation-report-conclusion', evaluationAi7ConclusionLine(profile, latest.suggestedConclusion)));
    const items = el('div', 'evaluation-report-items');
    for (const item of profile.items) {
      const ai7 = latest.items.find((entry) => entry.itemId === item.itemId);
      if (ai7 === undefined) continue;
      const entry = el('section', 'evaluation-report-item');
      entry.dataset['itemId'] = item.itemId;
      entry.dataset['sufficiency'] = ai7.sufficiency;
      entry.append(el('h4', undefined, item.label), el('p', 'evaluation-item-ai7', evaluationAi7ItemLine(ai7, item.fullMarks)));
      if (ai7.comment !== null) entry.append(el('blockquote', 'evaluation-report-comment', ai7.comment));
      if (ai7.evidence.length > 0) entry.append(evidenceNode(ai7.evidence, ai7.evidenceCount, 'evaluation-item-ai7-evidence'));
      items.append(entry);
    }
    node.append(items);
    const lists = el('dl', 'evaluation-report-lists');
    for (const [label, key, lines] of [
      [EVALUATION_STRENGTHS, 'strengths', latest.strengths],
      [EVALUATION_WEAKNESSES, 'weaknesses', latest.weaknesses],
      [EVALUATION_REPORT_NEXT_STEP, 'next-step', latest.nextStep === null ? [] : [latest.nextStep]],
    ] as const) {
      if (lines.length === 0) continue;
      const value = el('dd');
      value.dataset['reportList'] = key;
      const list = el('ul');
      for (const line of lines) list.append(el('li', undefined, line));
      value.append(list);
      lists.append(el('dt', undefined, label), value);
    }
    if (lists.childElementCount > 0) node.append(lists);
    const reason = evaluationReportEditReason(page.start, latest);
    const row = el('div', 'button-row evaluation-report-actions evaluation-action-bar');
    if (reason === null) {
      const edit = action(technicalWords(EVALUATION_REPORT_EDIT, '修改评估报告'), 'primary', 'edit-report', () => void begin_(true));
      edit.disabled = busy;
      row.append(edit);
    } else node.append(el('p', 'field-note evaluation-report-reason', reason));
    row.append(copyReportButton(page, null));
    node.append(row);
    return node;
  };

  /**
   * The market section of the version on show (Issue #429, S81b2; EVAL-009, EVAL-010): AI7's 目标读者, 差异化卖点 and 渠道与策略
   * from the 初评 the version began from, marked as AI7's and resting on the Book alone; the 书系 comparables tagged `书系`; and
   * the `预测 · 低确定性` block — 市场回报 and 评奖可能性 as AI7 wrote them or `暂无法预测`, and 定价与首印 from house data, or what
   * it waits for. Nothing here is chosen for the editor, and nothing claims the web.
   */
  const marketNode = (page: EvaluationWorkspaceProjection, initial: Pick<EvaluationInitialDraftProjection, 'market'> | null): HTMLElement => {
    const section = el('section', 'evaluation-market');
    const heading = el('h3', undefined, EVALUATION_MARKET_HEADING);
    heading.tabIndex = -1;
    const market = initial?.market ?? null;
    const context = el('p', 'field-note');
    context.append(EVALUATION_MARKET_LEDE.replace(/。$/u, ''), '；', el('span', 'evaluation-market-basis', EVALUATION_MARKET_OFFLINE.replace(/。$/u, '')), '；',
      el('span', 'evaluation-comparables-web', market === null ? EVALUATION_COMPARABLES_NO_WEB.replace(/。$/u, '') : EVALUATION_COMPARABLES_NO_WEB));
    if (market === null) context.append('；', el('span', 'evaluation-market-none', initial === null ? EVALUATION_MARKET_NONE_ALONE : EVALUATION_MARKET_NONE_INITIAL));
    section.append(heading, context);
    section.dataset['marketAi7'] = String(market !== null);
    if (market !== null) {
      const lists = el('div', 'evaluation-market-lists');
      for (const key of ['readers', 'sellingPoints', 'channels'] as const) {
        const card = el('div', 'evaluation-market-list');
        card.dataset['marketList'] = key;
        const title = el('h4', undefined, EVALUATION_MARKET_LISTS[key]);
        title.append(' ', el('span', 'state-term status-pill evaluation-market-ai7', EVALUATION_MARKET_AI7));
        const list = el('ul');
        for (const line of market[key]) list.append(el('li', undefined, line));
        card.append(title, list);
        lists.append(card);
      }
      section.append(lists);
      // What AI7 wrote but the page does not show, and why: a quantity it cannot support, or a part out of shape (S81b2).
      if (market.withheld.length > 0) {
        const withheld = el('ul', 'evaluation-market-warnings');
        for (const reason of market.withheld) withheld.append(el('li', 'evaluation-market-withheld', reason));
        section.append(withheld);
      }
    }
    // Comparable books from house data, each tagged with its source (EVAL-009); no other house's book while the web is not connected.
    const comparables = el('div', 'evaluation-comparables');
    const comparablesHeading = el('h4', undefined, EVALUATION_COMPARABLES_HEADING);
    comparables.append(comparablesHeading);
    if (page.market.seriesUnreadable || page.market.comparables.length === 0) {
      const none = page.market.seriesUnreadable ? EVALUATION_COMPARABLES_UNREADABLE : page.market.series.length === 0 ? EVALUATION_COMPARABLES_NO_SERIES : EVALUATION_COMPARABLES_EMPTY_SERIES;
      comparablesHeading.append(' · ', el('span', 'evaluation-comparables-none', none));
    } else {
      const list = el('ul', 'evaluation-comparable-list');
      for (const comparable of page.market.comparables) {
        const item = el('li', undefined, evaluationComparableLine(comparable));
        item.dataset['bookId'] = comparable.bookId;
        item.dataset['source'] = comparable.source;
        item.append(' ', el('span', 'status-pill evaluation-comparable-source', EVALUATION_COMPARABLE_SOURCE_SERIES));
        list.append(item);
      }
      comparables.append(list);
      const more = evaluationComparablesMoreLine(page.market);
      if (more !== null) comparablesHeading.append(` · ${more}`);
    }
    section.append(comparables);
    // 预测 · 低确定性 (EVAL-009, EVAL-010): a block of its own, never a promise.
    const prediction = el('div', 'evaluation-prediction');
    const title = el('h4', undefined, EVALUATION_PREDICTION_HEADING);
    title.append(' ', el('span', 'state-term status-pill evaluation-prediction-pill', EVALUATION_PREDICTION_NOT_PROMISE));
    const rows = el('dl', 'evaluation-prediction-rows');
    const row = (key: keyof typeof EVALUATION_PREDICTION_LABELS, lines: ReadonlyArray<string>): void => {
      const term = el('dt', undefined, EVALUATION_PREDICTION_LABELS[key]);
      const value = el('dd');
      value.dataset['prediction'] = key;
      for (const line of lines) value.append(el('p', undefined, line));
      rows.append(term, value);
    };
    row('marketReturn', [market === null ? EVALUATION_PREDICTION_NONE : evaluationPredictionLine(market.marketReturn)]);
    row('awards', [market === null ? EVALUATION_PREDICTION_NONE : evaluationPredictionLine(market.awards)]);
    row('pricing', evaluationPricingLines(page.market.pricing));
    prediction.append(title, rows);
    section.append(prediction);
    return section;
  };

  /**
   * 按我的评分重写评语 of the version on show (Issue #429, S81b2; EVAL-008): the action — or why it cannot be asked now — the Book's
   * latest rewrite Task, and the rewrite waiting for the editor: each item's 评语 and the 总评 as they stand beside AI7's rewritten
   * words, with 采用重写 and 放弃. Nothing is written into the version until the editor 采用 it, and no score ever moves.
   */
  const rewriteNode = (page: EvaluationWorkspaceProjection, record: EvaluationRecordProjection, actionBar: HTMLElement): HTMLElement => {
    const rewrite = page.rewrite;
    const section = el('section', 'evaluation-rewrite');
    section.dataset['rewriteState'] = rewrite.task?.state ?? 'none';
    const heading = el('h3', undefined, technicalWords(EVALUATION_REWRITE_HEADING, '重新生成评估报告'));
    heading.tabIndex = -1;
    section.append(heading);
    const task = rewrite.task !== null && rewrite.task.recordId === record.recordId ? rewrite.task : null;
    if (task !== null) section.append(el('p', 'evaluation-rewrite-task', evaluationRewriteTaskLine(task)));
    if (task?.modelLabel) section.append(el('p', 'evaluation-task-model', `模型 ${modelEffortWords(task.modelLabel)}`));
    const proposal = rewrite.proposal;
    if (proposal !== null) {
      const card = el('div', 'evaluation-rewrite-proposal');
      if (proposal.modelLabel) card.append(el('p', 'evaluation-report-model', `模型 ${modelEffortWords(proposal.modelLabel)}`));
      card.dataset['revisionId'] = proposal.revisionId;
      card.dataset['current'] = String(proposal.current);
      const line = el('p', 'evaluation-rewrite-proposal-line', evaluationRewriteProposalLine(proposal));
      const reading = el('span', 'evaluation-rewrite-reading', evaluationRewriteReadingLine(proposal.reading));
      reading.dataset['unitsRead'] = String(proposal.reading.unitsRead);
      reading.dataset['unitsTotal'] = String(proposal.reading.unitsTotal);
      line.append(' · ', reading);
      card.append(line);
      const list = el('dl', 'evaluation-rewrite-items');
      const pair = (label: string, before: string | null, after: string, itemId: string | null, evidence: NonNullable<typeof proposal>['items'][number]['evidence'], evidenceCount: number): void => {
        const value = el('dd');
        if (itemId !== null) value.dataset['itemId'] = itemId;
        value.append(
          el('p', 'evaluation-rewrite-before', `${EVALUATION_REWRITE_BEFORE}：${before ?? EVALUATION_REWRITE_EMPTY}`),
          el('p', 'evaluation-rewrite-after', `${EVALUATION_REWRITE_AFTER}：${after}`),
        );
        // What the rewritten 评语 rests on (EVAL-006): each note AI7 made toward the editor's score, with the range and blocks.
        if (evidence.length > 0) value.append(evidenceNode(evidence, evidenceCount, 'evaluation-rewrite-evidence'));
        list.append(el('dt', undefined, label), value);
      };
      for (const item of proposal.items) {
        const label = record.profile.items.find((entry) => entry.itemId === item.itemId)?.label ?? item.itemId;
        pair(label, item.before, item.after, item.itemId, item.evidence, item.evidenceCount);
      }
      if (proposal.verdict !== null) pair(EVALUATION_REWRITE_VERDICT, proposal.verdict.before, proposal.verdict.after, null, [], 0);
      // The regenerated strengths and problems beside the version's own (Issue #1407), one line each as the form holds them.
      const lines = (label: string, key: string, change: NonNullable<typeof proposal>['strengths']): void => {
        if (change === null) return;
        pair(label, change.before.length === 0 ? null : change.before.join('；'), change.after.join('；'), null, [], 0);
        list.lastElementChild?.setAttribute('data-rewrite-list', key);
      };
      lines(EVALUATION_STRENGTHS, 'strengths', proposal.strengths);
      lines(EVALUATION_WEAKNESSES, 'weaknesses', proposal.weaknesses);
      card.append(list);
      // What AI7 wrote but does not offer, and why: a 评语 or the 总评 that stated a score or a conclusion.
      if (proposal.withheld.length > 0 || !proposal.current) {
        const warnings = el('ul', 'evaluation-rewrite-warnings');
        for (const reason of proposal.withheld) warnings.append(el('li', 'evaluation-rewrite-withheld', reason));
        if (!proposal.current) warnings.append(el('li', 'evaluation-rewrite-stale', EVALUATION_REWRITE_STALE));
        card.append(warnings);
      }
      const actions = el('div', 'button-row evaluation-rewrite-actions');
      const accept = action(technicalWords(EVALUATION_REWRITE_ACTIONS.accept, '采用新版评估报告'), 'primary', 'rewrite-accept', () => void decideRewrite(proposal.revisionId, 'accept'));
      accept.disabled = busy || !proposal.current || (proposal.items.length === 0 && proposal.verdict === null && proposal.strengths === null && proposal.weaknesses === null);
      const discard = action(EVALUATION_REWRITE_ACTIONS.discard, 'secondary', 'rewrite-discard', () => void decideRewrite(proposal.revisionId, 'discard'));
      discard.disabled = busy;
      actions.append(accept, discard);
      card.append(actions);
      placeNativeWeb(card, proposal);
      section.append(card);
    } else if (rewrite.decided !== null) {
      heading.append(' · ', el('span', 'evaluation-rewrite-decided', evaluationRewriteDecidedLine(rewrite.decided)));
      if (rewrite.decided.modelLabel) section.append(el('p', 'evaluation-report-model', `模型 ${modelEffortWords(rewrite.decided.modelLabel)}`));
    }
    const row = el('div', 'button-row evaluation-rewrite-start');
    if (rewrite.prepare.allowed || task?.state === 'prepared') {
      options.openLaunch({ bookId: page.bookId, operation: 'launchEvaluationRewrite', title: '评估报告', mount: row, inputEvents: root, startLabel: technicalWords(EVALUATION_REWRITE_ACTIONS.prepare, '按我的修改重新生成评估报告'),
        startDisabled: busy, input: { recordId: record.recordId }, beforeLaunch: async () => !unsaved() || await save(record, false) });
      row.querySelector<HTMLElement>('[data-task-drawer-control="launch"]')?.setAttribute('data-evaluation-action', 'prepare-rewrite');
      row.querySelector<HTMLElement>('.task-launch-estimate summary button')?.setAttribute('data-evaluation-action', 'preview-rewrite');
    } else heading.append(' · ', el('span', 'evaluation-rewrite-reason', serviceWords(rewrite.prepare.reason)));
    if (task !== null) {
      // A prepared plan stays one click away (Issue #1407), as 审稿意见's 查看计划; a started one opens as its Task.
      const open = task.state === 'prepared'
        ? action(READERS_REPORT_ACTIONS.openPlan, 'quiet', 'open-rewrite-plan', () => options.openRewritePlan(task.taskIntentId))
        : action(EVALUATION_REWRITE_ACTIONS.openTask, 'quiet', 'open-rewrite-task', () => options.openRewritePlan(task.taskIntentId));
      open.disabled = busy;
      row.append(open);
    }
    actionBar.append(row);
    placeNativeWeb(section, task, NATIVE_WEB_TASK_RUN);
    return section;
  };

  /**
   * 采用重写 or 放弃 (EVAL-008). 采用 records AI7's words as a new entry of the version and draws the form anew from it — refused
   * while the form holds unsaved edits, which the new entry would otherwise drop; 放弃 keeps the form as it is.
   */
  const decideRewrite = async (revisionId: string, decision: EvaluationRewriteDecision): Promise<void> => {
    if (busy || workspace === null) return;
    if (decision === 'accept' && unsaved()) {
      refusal = EVALUATION_REWRITE_STATUS.unsavedAccept;
      setStatus(refusal, 'error');
      paint('.evaluation-rewrite h3', true);
      return;
    }
    busy = true;
    refusal = null;
    setStatus(decision === 'accept' ? EVALUATION_REWRITE_STATUS.accepting : EVALUATION_REWRITE_STATUS.discarding, 'busy');
    paint(null, true);
    try {
      const page = await api.decideEvaluationRewrite({ revisionId, decision });
      busy = false;
      if (decision === 'accept') {
        workspace = page;
        setStatus(EVALUATION_REWRITE_STATUS.accepted, 'success');
        paint('.evaluation-record h3');
      } else {
        workspace = { ...page, record: workspace.record };
        setStatus(EVALUATION_REWRITE_STATUS.discarded, 'success');
        paint('.evaluation-rewrite h3', true);
      }
    } catch (error) {
      busy = false;
      refusal = errorMessage(error, EVALUATION_REWRITE_STATUS.decideFailed);
      setStatus(refusal, 'error');
      paint('.evaluation-rewrite h3', true);
    }
  };

  /** While AI7's 初评 is under way, 评估 reads it again — and keeps the form the editor is filling in as it is. */
  const follow = (): void => {
    if (poll !== null || workspace === null ||
      (!INITIAL_UNDER_WAY.has(workspace.initial.task?.state ?? '') && !INITIAL_UNDER_WAY.has(workspace.readersReport.task?.state ?? '') &&
        !INITIAL_UNDER_WAY.has(workspace.rewrite.task?.state ?? ''))) return;
    poll = window.setTimeout(() => {
      poll = null;
      if (!root.isConnected || busy || workspace === null) return;
      void api.inspectEvaluation({ recordId: workspace.record?.recordId ?? null, recordsBefore: workspace.recordsBefore }).then((page) => {
        if (!root.isConnected || workspace === null || busy) return;
        workspace = { ...page, record: workspace.record };
        paint(null, true);
      }).catch(() => undefined).finally(() => follow());
    }, INITIAL_POLL_MS);
  };

  /** The version asked for from the list while the open one had unsaved edits: the page asks before it opens it (Issue #638). */
  let leaving: EvaluationRecordSummaryProjection | null = null;
  /** What each version's form held when it was drawn, in the record's shape: anything else in it is not saved yet. */
  const drawn = new WeakMap<HTMLElement, string>();

  const paint = (focus: string | null, preserveForm = false): void => {
    if (workspace === null) return;
    if (preserveForm && pollControlEngaged(root, false)) { paintDeferred = true; follow(); return; }
    paintDeferred = false;
    const restoreInteraction = retainPollInteraction(root, preserveForm);
    const latest = workspace.initial.latest;
    const holdsLatest = latest !== null && workspace.record?.initial?.revisionId === latest.revisionId;
    // AI7's newest report leads (Issue #1406) — unless the editor opened a version from the list, or is typing in one.
    if (latest !== null && !holdsLatest && pickedOver !== latest.revisionId && unsaved()) pickedOver = latest.revisionId;
    const reportFirst = latest !== null && !holdsLatest && pickedOver !== latest.revisionId;
    const record = reportFirst ? null : workspace.record;
    const keptForm = preserveForm && record !== null ? root.querySelector<HTMLElement>('.evaluation-record') : null;
    placedRuns.clear();
    for (const kept of keptForm?.querySelectorAll<HTMLElement>('[data-native-web-run]') ?? []) placedRuns.add(kept.dataset['nativeWebRun']!);
    root.dataset['evaluationRecords'] = String(workspace.recordCount);
    root.dataset['evaluationView'] = reportFirst ? 'report' : record === null ? 'none' : 'record';
    const offerEdit = !reportFirst && latest !== null && evaluationReportEditReason(workspace.start, latest) === null;
    const parts: HTMLElement[] = [initialNode(workspace, latest !== null && !holdsLatest && !reportFirst, offerEdit)];
    const start = el('div', 'button-row evaluation-start');
    // The versions, newest first; each opens as it was recorded.
    if (workspace.records.length > 0) {
      const versions = el('section', 'evaluation-versions');
      const heading = el('h3', undefined, technicalWords(EVALUATION_VERSIONS_HEADING, '评估报告历史'));
      heading.tabIndex = -1;
      versions.append(heading);
      const list = el('ol', 'evaluation-version-list');
      for (const summary of workspace.records) {
        const item = el('li');
        item.dataset['recordId'] = summary.recordId;
        item.dataset['evaluationState'] = summary.state;
        // Two versions of one day read their time too, and of one minute their order (review S7, N8).
        const open = action(evaluationVersionLine(workspace.profile, summary, evaluationDayTells(workspace.records).get(summary.recordId)), 'quiet', 'open-version', () => openVersion(summary));
        open.disabled = busy;
        open.setAttribute('aria-current', String(workspace.record?.recordId === summary.recordId));
        item.append(open);
        list.append(item);
      }
      versions.append(list);
      const unreadable = evaluationUnreadableLine(workspace.unreadableRecords);
      if (unreadable !== null) heading.append(' · ', el('span', 'evaluation-unreadable', unreadable));
      if (leaving !== null && workspace.record !== null) {
        // Typed work is never lost by a click on the list: staying is the first way, and the discard says what it does.
        const target = leaving;
        const guard = el('div', 'attention-note evaluation-unsaved');
        guard.setAttribute('role', 'alert');
        const row = el('div', 'button-row');
        row.append(
          action(EVALUATION_STAY, 'secondary', 'stay', () => {
            leaving = null;
            paint('.evaluation-record h3', true);
          }),
          action(evaluationDiscardAndOpen(target.ordinal), 'quiet', 'discard-and-open', () => {
            leaving = null;
            void show(target.recordId);
          }),
        );
        guard.append(el('p', undefined, evaluationUnsavedLine(workspace.record.ordinal, target.ordinal)), row);
        versions.append(guard);
      }
      if (workspace.recordCount > workspace.records.length) {
        const controls = el('div', 'button-row');
        const latest = action('最新版本', 'quiet', 'versions-latest', () => void turn(null));
        const older = action('更早版本', 'secondary', 'versions-older', () => void turn(workspace?.recordsNext ?? null));
        latest.disabled = busy || workspace.recordsBefore === null;
        older.disabled = busy || workspace.recordsNext === null;
        controls.append(latest, older);
        versions.append(controls);
      }
      parts.push(versions);
    } else {
      // No version reads: either none was begun, or every one is damaged — then say which, never 「no version yet」 (Issue #708).
      const unreadable = evaluationUnreadableLine(workspace.unreadableRecords, false);
      if (unreadable !== null) parts[0]!.append(el('p', 'field-note evaluation-unreadable', unreadable));
    }
    start.dataset['skipDamaged'] = String(workspace.start.allowed && workspace.start.skipDamaged !== null);
    // Filling a form in alone is the secondary way, folded under 更多 (Issue #1407); AI7's report is the main one.
    if (workspace.start.allowed && workspace.start.blankReason === undefined) {
      // While the latest version cannot be read (Issue #726), the start names the 定稿 it will seed from and says what it skips.
      const begin = action(workspace.start.kind === 'first' ? technicalWords(EVALUATION_MANUAL_START, '自行填写评估报告') : evaluationStartLabel(workspace.start), 'quiet', 'start', () => void begin_(false));
      begin.disabled = busy;
      if (workspace.start.skipDamaged !== null) begin.append(' · ', el('span', 'evaluation-skip-damaged', evaluationSkipDamagedLine(workspace.start.skipDamaged)));
      start.append(begin);
    } else {
      start.append(el('p', 'field-note evaluation-start-reason', serviceWords(workspace.start.allowed ? workspace.start.blankReason! : workspace.start.reason)));
    }
    const more = el('details', 'evaluation-more');
    more.append(el('summary', undefined, '更多 ▾'), menuPanel(start));
    parts[0]!.append(more);
    if (workspace.readersReport.basis !== null) parts.push(readersReportNode(workspace));
    const form = record === null ? null : keptForm ?? recordNode(record);
    // Keep the same form attached during polling; only its task launch controls are refreshed.
    form?.querySelector('.evaluation-rewrite-start')?.remove();
    const after: HTMLElement[] = reportFirst ? [marketNode(workspace, latest)] : record === null ? [] : [marketNode(workspace, record.initial)];
    if (record !== null && (record.initial !== null || workspace.rewrite.proposal !== null || workspace.rewrite.task?.recordId === record.recordId)) {
      after.push(rewriteNode(workspace, record, form!.querySelector<HTMLElement>('.evaluation-action-bar')!));
    }
    if (refusal !== null) {
      const note = el('p', 'attention-note evaluation-refusal', refusal);
      note.setAttribute('role', 'alert');
      after.unshift(note);
    }
    // The report and its market section lead; setup, history and derived documents follow.
    if (keptForm !== null && record !== null && keptForm.parentElement === root) {
      // The form the editor is filling in never leaves the page — a 初评 read again while they type keeps their focus and
      // their place — and everything around it is drawn anew.
      for (const child of Array.from(root.children)) if (child !== keptForm && child !== pageHeading) child.remove();
      keptForm.after(...after, ...parts);
    } else {
      root.replaceChildren(pageHeading, ...(reportFirst ? [reportNode(workspace, latest!)] : form === null ? [] : [form]), ...after, ...parts);
    }
    if (keptForm !== null && record !== null) refresh(keptForm, record);
    restoreInteraction();
    if (focus !== null) root.querySelector<HTMLElement>(focus)?.focus();
    follow();
  };

  /** 准备 AI7 初评: the Task's plan prepared as one cooperative job, then opened in the Task Drawer, whose bar starts it. */
  const prepareInitial = async (preview = false): Promise<void> => {
    if (busy || workspace === null) return;
    if (!preview) pickedOver = null;
    options.openLaunch({ bookId: workspace.bookId, operation: 'launchInitialEvaluation', title: '评估报告', input: {} });
  };

  const turn = async (recordsBefore: number | null): Promise<void> => {
    if (busy || workspace === null) return;
    busy = true;
    // The completion owns only the summary page; the current form and its save version remain pinned.
    await api.inspectEvaluation({ recordId: workspace.record?.recordId ?? null, recordsBefore }).then((page) => {
      if (!root.isConnected || workspace === null) return;
      workspace = { ...page, record: workspace.record };
      refusal = null;
    }).catch((error: unknown) => {
      if (!root.isConnected) return;
      refusal = errorMessage(error, EVALUATION_STATUS.unavailable);
      setStatus(refusal, 'error');
    }).finally(() => {
      busy = false;
      if (root.isConnected) paint('.evaluation-versions h3', true);
    });
  };

  /** 调分原因 of one item (EVAL-006): the five, none ticked until the editor ticks one, `自行输入` with their own words. */
  const adjustmentNode = (record: EvaluationRecordProjection, itemId: string, adjustment: EvaluationAdjustment | null, readOnly: boolean): HTMLElement => {
    const set = el('fieldset', 'evaluation-adjustment');
    set.dataset['itemId'] = itemId;
    set.append(el('legend', undefined, EVALUATION_ADJUSTMENT_LEGEND));
    const choices = el('div', 'evaluation-adjustment-reasons');
    for (const reason of EVALUATION_ADJUSTMENT_REASONS) {
      const wrapper = el('label', 'evaluation-choice');
      const input = el('input');
      input.type = 'checkbox';
      input.value = reason;
      input.checked = adjustment?.reasons.includes(reason) ?? false;
      input.disabled = readOnly;
      input.dataset['evaluationField'] = 'adjustment-reason';
      wrapper.append(input, el('span', undefined, EVALUATION_ADJUSTMENT_REASON_LABELS[reason]));
      choices.append(wrapper);
    }
    const note = el('input');
    note.type = 'text';
    note.value = adjustment?.note ?? '';
    note.disabled = readOnly;
    note.dataset['evaluationField'] = 'adjustment-note';
    note.id = `evaluation-adjustment-note-${record.recordId}-${itemId}`;
    const noteField = field(EVALUATION_ADJUSTMENT_NOTE, note);
    noteField.hidden = !(adjustment?.reasons.includes('own') ?? false);
    choices.addEventListener('change', () => {
      const own = choices.querySelector<HTMLInputElement>('input[value="own"]')!.checked;
      noteField.hidden = !own;
      if (own) note.focus();
    });
    set.append(choices, noteField);
    return set;
  };

  const recordNode = (record: EvaluationRecordProjection): HTMLElement => {
    const profile = record.profile;
    const readOnly = record.state === 'finalized' || busy;
    const node = el('article', 'evaluation-record');
    node.dataset['recordId'] = record.recordId;
    node.dataset['evaluationState'] = record.state;
    node.dataset['entries'] = String(record.entries);
    // The record's day is its row's: the summary's createdAt, never the last save (review S7); a draft is the report itself.
    const row = workspace?.records.find((summary) => summary.recordId === record.recordId);
    const dated = { ...record, ...(row === undefined ? {} : { createdAt: row.createdAt }), finalizedAt: record.finalized?.at ?? null };
    // The open record says what its row says (review N8): its time and order when the list needs them.
    const tell = evaluationDayTells(workspace?.records ?? []).get(record.recordId);
    const heading = el('h3', undefined, technicalWords(record.initial === null ? evaluationHeading(dated, tell) : `${EVALUATION_REPORT_HEADING} · ${record.state === 'draft' ? evaluationReportDay(dated, tell) : evaluationHeading(dated, tell)}`,
      `评估报告 · ${record.state === 'draft' ? evaluationReportDay(dated, tell) : evaluationHeading(dated, tell)}`));
    heading.tabIndex = -1;
    heading.append(' · ', el('span', 'evaluation-revision', evaluationRevisionLine(record)));
    node.append(heading);
    if (record.initial?.modelLabel) node.append(el('p', 'evaluation-report-model', `评估报告模型 ${modelEffortWords(record.initial.modelLabel)}`));
    // An older version keeps the record of the Run that wrote its own report, never a later one's.
    placeNativeWeb(node, record.initial);
    // Preserve the notices about attribution and damaged versions with the record they qualify.
    const skipped = evaluationSkippedRecordsLine(record);
    if (record.ai7WordsNotice !== null || skipped !== null) {
      const notices = el('p', 'field-note');
      if (record.ai7WordsNotice !== null) notices.append(el('span', 'evaluation-ai7-words-notice', skipped === null ? record.ai7WordsNotice : record.ai7WordsNotice.replace(/。$/u, '')));
      if (skipped !== null) {
        if (record.ai7WordsNotice !== null) notices.append('；');
        notices.append(el('span', 'evaluation-skipped', skipped));
      }
      node.append(notices);
    }
    const finalized = evaluationFinalizedLine(record, localInstantLabel);
    if (finalized !== null) node.append(el('p', 'evaluation-finalized', finalized));
    const initial = record.initial;
    node.dataset['initial'] = String(initial !== null);
    node.dataset['calibrated'] = String(record.calibration !== null);
    const calibrated = evaluationAi7CalibrationLine(record.calibration);
    const unread = initial === null ? null : evaluationAi7UnreadLine(initial);
    const initialLine = el('p', 'field-note evaluation-initial-summary');
    let firstFragment = true;
    const fragment = (className: string, text: string): void => {
      if (!firstFragment) initialLine.append('；');
      firstFragment = false;
      initialLine.append(el('span', className, text.replace(/。$/u, '')));
    };
    fragment('evaluation-ai7', initial === null ? EVALUATION_AI7_PENDING : evaluationAi7RecordLine(initial));
    if (calibrated !== null) fragment('evaluation-ai7-calibration', calibrated);
    if (unread !== null) fragment('evaluation-ai7-unread', unread);
    initialLine.append('。');
    node.append(initialLine);
    const total = el('p', 'evaluation-total', evaluationTotalLine(profile, record.total));
    total.setAttribute('aria-live', 'polite');
    node.append(total);
    // The report's own suggestion and next step stay in view beside the editor's version of it (Issue #1406).
    if (initial !== null) {
      node.append(el('p', 'evaluation-report-conclusion', evaluationAi7ConclusionLine(profile, initial.suggestedConclusion)));
      if (initial.nextStep !== null) node.append(el('p', 'evaluation-report-next-step', `${EVALUATION_REPORT_NEXT_STEP}：${initial.nextStep}`));
    }
    if (record.comparison !== null) {
      const { heading: compareHeading, lines } = evaluationComparisonLines(profile, record.comparison);
      const section = el('section', 'evaluation-comparison');
      const list = el('ul');
      for (const line of lines) list.append(el('li', undefined, line));
      section.append(el('h4', undefined, compareHeading), list);
      node.append(section);
    }
    // Each scored item: 得分 out of 满分, or 不评 with its reason; its band; its 评语.
    const items = el('div', 'evaluation-items');
    const lockedParts = new Set(record.content.aiLocked ?? []);
    record.profile.items.forEach((item, index) => {
      const content = record.content.items[index]!;
      const set = el('fieldset', 'evaluation-item');
      set.dataset['itemId'] = item.itemId;
      const legend = el('legend', undefined, evaluationItemLegend(item));
      if (item.description) legend.append(' · ', el('span', 'evaluation-item-description', item.description));
      set.append(legend);
      // 🔒 锁定本项 (Issue #1412): one click locks the item's 评语 against 按我的修改重新生成, saved at once.
      if (record.state !== 'finalized') set.append(aiLockToggle(item.itemId, lockedParts.has(item.itemId), false, () => void toggleAiLock(record, item.itemId)));
      const score = el('input');
      score.type = 'number';
      score.min = '0';
      score.max = String(item.fullMarks);
      score.step = '0.5';
      score.inputMode = 'decimal';
      score.value = content.score === null ? '' : String(content.score);
      score.disabled = readOnly || content.notRated !== null;
      score.dataset['evaluationField'] = 'score';
      const band = el('span', 'state-term status-pill evaluation-band', content.score === null ? '' : evaluationBandLabel(profile, content.score, item.fullMarks));
      band.hidden = content.score === null;
      const invalid = el('span', 'evaluation-score-invalid', evaluationScoreInvalidLine(item.fullMarks));
      invalid.id = `evaluation-score-invalid-${record.recordId}-${item.itemId}`;
      invalid.hidden = true;
      const notRated = el('input');
      notRated.type = 'checkbox';
      notRated.checked = content.notRated !== null;
      notRated.disabled = readOnly;
      notRated.dataset['evaluationField'] = 'not-rated';
      const reason = el('input');
      reason.type = 'text';
      reason.value = content.notRated ?? '';
      reason.disabled = readOnly || content.notRated === null;
      reason.dataset['evaluationField'] = 'not-rated-reason';
      const scoreRow = el('div', 'evaluation-score-row');
      const notRatedLabel = el('label', 'evaluation-choice');
      notRatedLabel.append(notRated, el('span', undefined, EVALUATION_NOT_RATED));
      const scoreField = field(`${EVALUATION_SCORE} · 0–${item.fullMarks}`, score);
      scoreField.append(invalid);
      scoreRow.append(scoreField, band, notRatedLabel);
      const reasonField = field(EVALUATION_NOT_RATED_REASON, reason);
      reasonField.hidden = content.notRated === null;
      // AI7's score beside the editor's (EVAL-006): the record keeps the editor's, and where they differ the editor may say why.
      const ai7 = initial?.items.find((entry) => entry.itemId === item.itemId) ?? null;
      const beside: HTMLElement[] = [];
      if (ai7 !== null) {
        // The house calibration's adjusted start, where it moved this item (EVAL-011a); AI7's raw score stays on the line.
        const calibrated = record.calibration?.items.find((entry) => entry.itemId === item.itemId) ?? null;
        const line = el('p', 'evaluation-item-ai7', evaluationAi7ItemLine(ai7, item.fullMarks, calibrated));
        line.dataset['sufficiency'] = ai7.sufficiency;
        if (calibrated !== null) line.dataset['calibrated'] = String(calibrated.adjusted);
        beside.push(line);
        // AI7's 评语 shows beside the item once the editor's own differs from it; until then the 评语 field holds it.
        if (ai7.comment !== null && ai7.comment !== content.comment) {
          const comment = el('figure', 'evaluation-item-ai7-comment');
          comment.append(el('figcaption', undefined, 'AI7 评语'), el('blockquote', undefined, ai7.comment));
          beside.push(comment);
        }
        // What AI7's score rests on (EVAL-006): each note it made toward the item, with the range it read it in.
        if (ai7.evidence.length > 0) beside.push(evidenceNode(ai7.evidence, ai7.evidenceCount, 'evaluation-item-ai7-evidence'));
        beside.push(adjustmentNode(record, item.itemId, content.adjustment ?? null, readOnly));
      }
      set.append(scoreRow, ...beside, reasonField, field(EVALUATION_COMMENT, textarea(content.comment ?? '', 'comment')));
      set.querySelector<HTMLTextAreaElement>('[data-evaluation-field="comment"]')!.disabled = readOnly;
      // Only a score the scale admits reaches a band; any other says why and counts for nothing until it is corrected,
      // while the form keeps it as typed for the service's own refusal (Issue #638).
      const showScore = (): void => {
        const typed = evaluationScoreFeedback(score.value, score.validity.badInput, item.fullMarks);
        band.hidden = typed.score === null;
        band.textContent = typed.score === null ? '' : evaluationBandLabel(profile, typed.score, item.fullMarks);
        invalid.hidden = typed.line === null;
        invalid.textContent = typed.line ?? '';
        if (typed.line !== null) {
          score.setAttribute('aria-invalid', 'true');
          score.setAttribute('aria-describedby', invalid.id);
        } else {
          score.removeAttribute('aria-invalid');
          score.removeAttribute('aria-describedby');
        }
      };
      score.addEventListener('input', () => {
        showScore();
        refresh(node, record);
      });
      notRated.addEventListener('change', () => {
        score.disabled = notRated.checked;
        reason.disabled = !notRated.checked;
        reasonField.hidden = !notRated.checked;
        if (notRated.checked) {
          score.value = '';
          showScore();
          reason.focus();
        }
        refresh(node, record);
      });
      items.append(set);
    });
    node.append(items);
    // The risk items: 低 / 中 / 高 with a statement; a 高 one waits on a person's review before 推荐出版.
    const risks = el('section', 'evaluation-risks');
    risks.append(el('h4', undefined, EVALUATION_RISKS_HEADING));
    record.profile.risks.forEach((risk, index) => {
      const content = record.content.risks[index]!;
      const set = el('fieldset', 'evaluation-risk');
      set.dataset['riskId'] = risk.riskId;
      set.append(el('legend', undefined, risk.label));
      const levels = el('div', 'evaluation-levels');
      for (const level of ['low', 'medium', 'high'] as const) {
        levels.append(radio(`evaluation-risk-${record.recordId}-${risk.riskId}`, level, EVALUATION_RISK_LEVELS[level], content.level === level, readOnly));
      }
      const reviewed = el('input');
      reviewed.type = 'checkbox';
      reviewed.checked = content.reviewed;
      reviewed.disabled = readOnly || content.level !== 'high';
      reviewed.dataset['evaluationField'] = 'reviewed';
      const reviewedLabel = el('label', 'evaluation-choice');
      reviewedLabel.append(reviewed, el('span', undefined, EVALUATION_RISK_REVIEWED));
      const statement = textarea(content.statement ?? '', 'statement');
      statement.disabled = readOnly;
      set.append(levels, field(EVALUATION_RISK_STATEMENT, statement), reviewedLabel);
      levels.addEventListener('change', () => {
        const level = levels.querySelector<HTMLInputElement>('input:checked')?.value;
        reviewed.disabled = level !== 'high';
        refresh(node, record);
      });
      reviewed.addEventListener('change', () => refresh(node, record));
      risks.append(set);
    });
    node.append(risks);
    const lists = el('div', 'evaluation-lists');
    for (const [label, name, lines] of [
      [EVALUATION_READINESS, 'readiness', record.content.readiness],
      [EVALUATION_STRENGTHS, 'strengths', record.content.strengths],
      [EVALUATION_WEAKNESSES, 'weaknesses', record.content.weaknesses],
    ] as const) {
      const control = textarea(lines.join('\n'), name, 3);
      control.disabled = readOnly;
      const wrapper = field(label, control);
      if (name !== 'readiness' && record.state !== 'finalized') wrapper.append(aiLockToggle(name, lockedParts.has(name), true, () => void toggleAiLock(record, name)));
      lists.append(wrapper);
    }
    const verdict = textarea(record.content.verdict ?? '', 'verdict', 3);
    verdict.disabled = readOnly;
    const verdictField = field(EVALUATION_VERDICT, verdict);
    if (record.state !== 'finalized') verdictField.append(aiLockToggle('verdict', lockedParts.has('verdict'), true, () => void toggleAiLock(record, 'verdict')));
    lists.append(verdictField);
    node.append(lists);
    // The conclusion: none chosen until the editor chooses (EVAL-007).
    const conclusion = el('fieldset', 'evaluation-conclusion');
    const conclusionLegend = el('legend', undefined, EVALUATION_CONCLUSION_LEGEND);
    if (initial !== null && initial.suggestedConclusion === null) conclusionLegend.append(' · ', el('span', 'evaluation-ai7-conclusion', evaluationAi7ConclusionLine(record.profile, null)));
    conclusion.append(conclusionLegend);
    const blocked = el('span', 'evaluation-recommend-blocked', EVALUATION_RECOMMEND_BLOCKED);
    blocked.id = `evaluation-blocked-${record.recordId}`;
    blocked.hidden = true;
    for (const option of record.profile.conclusions) {
      const choice = radio(`evaluation-conclusion-${record.recordId}`, option.conclusion, option.label, record.content.conclusion === option.conclusion, readOnly);
      choice.dataset['conclusion'] = option.conclusion;
      // AI7's suggestion is marked as AI7's and never chosen for the editor (EVAL-007).
      if (initial?.suggestedConclusion === option.conclusion) choice.append(el('span', 'status-pill evaluation-ai7-suggested', EVALUATION_AI7_SUGGESTED));
      if (option.conclusion === 'recommend') choice.append(blocked);
      conclusion.append(choice);
    }
    node.append(conclusion);
    const actionBar = el('footer', 'evaluation-action-bar button-row');
    actionBar.setAttribute('aria-label', '评估报告操作');
    if (record.state !== 'finalized') {
      const row = el('div', 'button-row evaluation-actions');
      const saveButton = action(EVALUATION_SAVE, 'secondary', 'save', () => void save(record, false));
      const finalize = action(EVALUATION_FINALIZE, 'primary', 'finalize', () => void save(record, true));
      saveButton.disabled = busy;
      finalize.disabled = busy;
      const needsScore = el('span', 'evaluation-finalize-blocked', EVALUATION_FINALIZE_NEEDS_SCORE);
      needsScore.id = `evaluation-finalize-blocked-${record.recordId}`;
      needsScore.hidden = true;
      row.append(saveButton, finalize, needsScore);
      actionBar.append(row);
    }
    actionBar.append(copyReportButton(workspace!, record));
    node.append(technicalDetails('evaluation-facts',
      el('dt', undefined, '评估版本'), el('dd', 'technical-identity', record.recordId),
      el('dt', undefined, '修订版'), el('dd', 'technical-identity', record.revisionId),
      el('dt', undefined, '评估方案摘要'), el('dd', 'technical-identity', record.profile.sha256)));
    node.append(actionBar);
    refresh(node, record);
    drawn.set(node, JSON.stringify(collect(node, record)));
    return node;
  };

  /**
   * The score one item started at in the version on show — AI7's score after the house calibration where it moved it, else
   * AI7's raw score (EVAL-011a; the service reads departures against the same start) — `null` when the version began without
   * AI7's 初评 or AI7 gave none.
   */
  const ai7ScoreOf = (record: EvaluationRecordProjection, itemId: string): number | null => evaluationStartingScore(record, itemId);

  /** The reasons ticked for one item, kept only while the editor's score departs from AI7's. */
  const adjustmentOf = (set: HTMLElement, record: EvaluationRecordProjection, itemId: string, score: number | null, notRated: boolean): EvaluationAdjustment | null => {
    const group = set.querySelector<HTMLElement>('.evaluation-adjustment');
    if (group === null || !evaluationItemAdjusted({ score: score !== null && Number.isFinite(score) ? score : null, notRated }, ai7ScoreOf(record, itemId))) return null;
    const reasons = Array.from(group.querySelectorAll<HTMLInputElement>('[data-evaluation-field="adjustment-reason"]:checked'), (input) => input.value as EvaluationAdjustmentReasonId);
    if (reasons.length === 0) return null;
    const note = group.querySelector<HTMLInputElement>('[data-evaluation-field="adjustment-note"]')!.value.trim();
    return { reasons, note: reasons.includes('own') && note.length > 0 ? note : null };
  };

  /** The open version's form holds edits not yet saved: a finalized version holds none. */
  const unsaved = (): boolean => {
    const record = workspace?.record ?? null;
    const node = root.querySelector<HTMLElement>('.evaluation-record');
    return record !== null && node !== null && record.state !== 'finalized' && JSON.stringify(collect(node, record)) !== drawn.get(node);
  };

  /**
   * A version from the list (Issue #638). With nothing unsaved it opens at once; with unsaved edits the open version stays as
   * typed — reopening it changes nothing — and another is opened only once the editor chooses to discard them.
   */
  const openVersion = (summary: EvaluationRecordSummaryProjection): void => {
    if (busy || workspace === null) return;
    if (!unsaved()) {
      leaving = null;
      void show(summary.recordId);
      return;
    }
    leaving = summary.recordId === workspace.record?.recordId ? null : summary;
    paint(leaving === null ? '.evaluation-record h3' : '[data-evaluation-action="stay"]', true);
  };

  /** What the form holds now, in the record's shape. */
  const collect = (node: HTMLElement, record: EvaluationRecordProjection): EvaluationContent => {
    const lines = (name: string): string[] =>
      (node.querySelector<HTMLTextAreaElement>(`.evaluation-lists [data-evaluation-field="${name}"]`)?.value ?? '').split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
    const optional = (value: string | undefined): string | null => (value === undefined || value.trim().length === 0 ? null : value);
    const risks = record.profile.risks.map((risk) => {
      const set = node.querySelector<HTMLElement>(`.evaluation-risk[data-risk-id="${risk.riskId}"]`)!;
      const level = (set.querySelector<HTMLInputElement>('.evaluation-levels input:checked')?.value ?? null) as EvaluationRiskLevel | null;
      return { riskId: risk.riskId, level,
        statement: optional(set.querySelector<HTMLTextAreaElement>('[data-evaluation-field="statement"]')!.value),
        reviewed: level === 'high' && set.querySelector<HTMLInputElement>('[data-evaluation-field="reviewed"]')!.checked };
    });
    const conclusion = (node.querySelector<HTMLInputElement>('.evaluation-conclusion input:checked')?.value ?? null) as EvaluationConclusion | null;
    return {
      items: record.profile.items.map((item) => {
        const set = node.querySelector<HTMLElement>(`.evaluation-item[data-item-id="${item.itemId}"]`)!;
        const notRated = set.querySelector<HTMLInputElement>('[data-evaluation-field="not-rated"]')!.checked;
        const raw = set.querySelector<HTMLInputElement>('[data-evaluation-field="score"]')!.value;
        const score = notRated || raw === '' ? null : Number(raw);
        return {
          itemId: item.itemId,
          score,
          notRated: notRated ? set.querySelector<HTMLInputElement>('[data-evaluation-field="not-rated-reason"]')!.value : null,
          comment: optional(set.querySelector<HTMLTextAreaElement>('[data-evaluation-field="comment"]')!.value),
          adjustment: adjustmentOf(set, record, item.itemId, score, notRated),
        };
      }),
      risks,
      readiness: lines('readiness'),
      strengths: lines('strengths'),
      weaknesses: lines('weaknesses'),
      verdict: optional(node.querySelector<HTMLTextAreaElement>('.evaluation-lists [data-evaluation-field="verdict"]')?.value),
      conclusion: conclusion === 'recommend' && recommendationBlocked(risks) ? null : conclusion,
      // 🔒 锁定 (Issue #1412): the parts whose toggle is pressed; none leaves the key out, as an entry without locks has none.
      ...lockedOf(node),
    };
  };
  const lockedOf = (node: HTMLElement): { aiLocked?: string[] } => {
    const locked = Array.from(node.querySelectorAll<HTMLButtonElement>('[data-evaluation-ai-lock]'))
      .filter((toggle) => toggle.getAttribute('aria-pressed') === 'true').map((toggle) => toggle.dataset['evaluationAiLock']!);
    return locked.length === 0 ? {} : { aiLocked: locked };
  };
  /** One click on a lock toggle: it flips and the version is saved at once with the editor's current words (Issue #1412). */
  const toggleAiLock = async (record: EvaluationRecordProjection, key: string): Promise<void> => {
    if (busy) return;
    const node = root.querySelector<HTMLElement>(`.evaluation-record[data-record-id="${record.recordId}"]`);
    const toggle = node?.querySelector<HTMLButtonElement>(`[data-evaluation-ai-lock="${key}"]`) ?? null;
    if (node === null || node === undefined || toggle === null) return;
    toggle.setAttribute('aria-pressed', String(toggle.getAttribute('aria-pressed') !== 'true'));
    await save(record, false);
  };

  /** The total as the editor types, and 推荐出版 open only while no 高 risk waits for a person's review. */
  const refresh = (node: HTMLElement, record: EvaluationRecordProjection): void => {
    const content = collect(node, record);
    const total = evaluationTotal(record.profile.items.map((item, index) => ({
      fullMarks: item.fullMarks,
      score: content.items[index]!.score !== null && validEvaluationScore(content.items[index]!.score!, item.fullMarks) ? content.items[index]!.score : null,
      notRated: content.items[index]!.notRated !== null,
    })));
    node.querySelector('.evaluation-total')!.textContent = evaluationTotalLine(record.profile, total);
    // 调分原因 is offered only while the editor's score departs from AI7's (EVAL-006).
    record.profile.items.forEach((item, index) => {
      const group = node.querySelector<HTMLElement>(`.evaluation-item[data-item-id="${item.itemId}"] .evaluation-adjustment`);
      if (group === null) return;
      const entry = content.items[index]!;
      const score = entry.score !== null && Number.isFinite(entry.score) ? entry.score : null;
      group.hidden = !evaluationItemAdjusted({ score, notRated: entry.notRated !== null }, ai7ScoreOf(record, item.itemId));
    });
    // 定稿 waits while every item is 不评, and says why (Issue #638; the Owner's answer of 2026-10-07).
    const finalize = node.querySelector<HTMLButtonElement>('[data-evaluation-action="finalize"]');
    const needsScore = node.querySelector<HTMLElement>('.evaluation-finalize-blocked');
    if (finalize !== null && needsScore !== null) {
      const waits = finalizationNeedsScore(content.items.map((item) => ({ score: item.score, notRated: item.notRated !== null })));
      finalize.disabled = busy || waits;
      needsScore.hidden = !waits;
      if (waits) finalize.setAttribute('aria-describedby', needsScore.id);
      else finalize.removeAttribute('aria-describedby');
    }
    const blocked = recommendationBlocked(content.risks);
    const recommend = node.querySelector<HTMLInputElement>('.evaluation-conclusion [data-conclusion="recommend"] input');
    const note = node.querySelector<HTMLElement>('.evaluation-recommend-blocked');
    if (recommend !== null && note !== null) {
      recommend.disabled = record.state === 'finalized' || busy || blocked;
      note.hidden = !blocked;
      if (blocked) recommend.setAttribute('aria-describedby', note.id);
      else recommend.removeAttribute('aria-describedby');
    }
  };

  const show = async (recordId: string | null): Promise<void> => {
    if (busy) return;
    busy = true;
    refusal = null;
    leaving = null;
    setStatus(EVALUATION_STATUS.loading, 'busy');
    try {
      workspace = await api.inspectEvaluation({ recordId });
      busy = false;
      if (recordId === null) pickedOver = null; else pick();
      setStatus(EVALUATION_STATUS.opened);
      paint(recordId !== null ? '.evaluation-record h3' : '.evaluation-report h3, .evaluation-record h3');
    } catch (error) {
      busy = false;
      refusal = errorMessage(error, EVALUATION_STATUS.unavailable);
      setStatus(refusal, 'error');
      paint(null);
    }
  };

  /** 查看最新评估报告: back from a version opened from the list to the newest, with AI7's latest report leading. */
  const showLatestReport = async (): Promise<void> => {
    if (busy) return;
    if (unsaved()) {
      refusal = EVALUATION_REPORT_UNSAVED;
      setStatus(refusal, 'error');
      paint('.evaluation-initial h3', true);
      return;
    }
    await show(null);
  };

  const begin_ = async (fromInitial: boolean): Promise<void> => {
    if (busy) return;
    // Typed work is never dropped by opening the report as a new version: it is saved or discarded first.
    if (fromInitial && unsaved()) {
      refusal = EVALUATION_REPORT_UNSAVED;
      setStatus(refusal, 'error');
      paint('.evaluation-initial h3', true);
      return;
    }
    // A version begun alone stays on show; one begun from the report is the report.
    if (fromInitial) pickedOver = null; else pick();
    busy = true;
    refusal = null;
    setStatus(fromInitial ? EVALUATION_AI7_STATUS.startingFromInitial : EVALUATION_STATUS.starting, 'busy');
    paint(null);
    try {
      // The start says whether the editor saw the latest version skipped (Issue #726): the page offered it so only then.
      const skipDamaged = workspace?.start.allowed === true && workspace.start.skipDamaged !== null;
      workspace = await api.startEvaluation({ fromInitial, skipDamaged });
      busy = false;
      setStatus(evaluationStarted(workspace.record?.ordinal ?? 1), 'success');
      paint('.evaluation-record h3');
    } catch (error) {
      busy = false;
      refusal = errorMessage(error, EVALUATION_STATUS.failed);
      setStatus(refusal, 'error');
      paint(fromInitial ? '[data-evaluation-action="edit-report"]' : '[data-evaluation-action="start"]');
    }
  };

  /** Save the form as a new entry of the version (or finalize it); answers whether the save was recorded. */
  const save = async (record: EvaluationRecordProjection, finalize: boolean): Promise<boolean> => {
    if (busy) return false;
    const node = root.querySelector<HTMLElement>(`.evaluation-record[data-record-id="${record.recordId}"]`);
    if (node === null) return false;
    const content = collect(node, record);
    busy = true;
    refusal = null;
    setStatus(finalize ? EVALUATION_STATUS.finalizing : EVALUATION_STATUS.saving, 'busy');
    // The submitted content is now fixed. Keep later typing out of the pending save, and retain each control's own
    // disabled state so a refusal restores the draft without enabling a score marked 不评 or another closed choice.
    const controls = Array.from(node.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement>('input, select, textarea, button'),
      (control) => ({ control, disabled: control.disabled }));
    for (const { control } of controls) control.disabled = true;
    try {
      workspace = await api.saveEvaluation({ recordId: record.recordId, expectedEntries: record.entries, content, finalize });
      busy = false;
      leaving = null;
      setStatus(finalize ? evaluationFinalized(record.ordinal) : EVALUATION_STATUS.saved, 'success');
      paint(finalize ? '.evaluation-record h3' : '[data-evaluation-action="save"]');
      return true;
    } catch (error) {
      // The form keeps what the editor wrote, so a refused save can be corrected where it stands.
      busy = false;
      refusal = errorMessage(error, EVALUATION_STATUS.failed);
      setStatus(refusal, 'error');
      for (const { control, disabled } of controls) control.disabled = disabled;
      const note = el('p', 'attention-note evaluation-refusal', refusal);
      note.setAttribute('role', 'alert');
      root.querySelector('.evaluation-refusal')?.remove();
      node.before(note);
      return false;
    }
  };

  onPollControlEnd(root, () => {
    if (paintDeferred && workspace !== null && root.isConnected && !busy && !pollControlEngaged(root, false)) paint(null, true);
  });

  const surface = {
    /** The drawer's bar started AI7's 初评: read it again now, keeping the form the editor is filling in. */
    refresh(): void {
      if (busy || workspace === null || !root.isConnected) return;
      const current = workspace;
      void api.inspectEvaluation({ recordId: current.record?.recordId ?? null, recordsBefore: current.recordsBefore }).then((page) => {
        if (!root.isConnected || workspace === null || busy) return;
        workspace = { ...page, record: workspace.record };
        paint(null, true);
      }).catch(() => undefined);
    },
    async load(): Promise<void> {
      root.dataset['evaluation'] = 'loading';
      try {
        const mounted = root.isConnected;
        const latest = await api.inspectEvaluation({ recordId: null });
        if (mounted && !root.isConnected) return;
        if (latest.bookId !== options.bookId) throw new Error('评估与当前图书不符，请回到书库核对图书。');
        workspace = latest;
        pickedOver = null;
        root.dataset['evaluation'] = 'ready';
        paint(null);
      } catch (error) {
        workspace = null;
        root.dataset['evaluation'] = 'failed';
        // The first read may have targeted an older version. A fresh read must never repeat a launch action.
        const read = action('查看本书最新评估', 'secondary', 'read-latest', () => {
          if (!read.isConnected || read.disabled) return;
          read.disabled = true;
          setStatus(EVALUATION_STATUS.loading, 'busy');
          void surface.load().then(() => {
            if (root.isConnected) {
              setStatus(EVALUATION_STATUS.opened);
              pageHeading.focus();
            }
          }, () => { if (root.isConnected) setStatus(''); });
        });
        const problem = el('p', 'attention-note', errorMessage(error, EVALUATION_STATUS.unavailable));
        problem.setAttribute('role', 'alert');
        root.replaceChildren(pageHeading, problem, read);
        throw error;
      }
    },
  };
  return surface;
}
