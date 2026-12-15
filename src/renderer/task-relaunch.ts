import { createLaunchBarPresentation, launchEstimateLines, mountLaunchBar, PLAN_CHANGED_CODES, PLAN_UNREAD_AGAIN, PLAN_WITHOUT_RECEIPT, syncLaunchModelSettings, type LaunchBar, type LaunchBarApi, type MountLaunchBarOptions, type TaskLaunchRequest } from './components/launch-bar.js';
import { createDispatchChooser, lostDispatchChoice, rememberedDispatchChoice } from './components/dispatch-chooser.js';
import { createTaskSkillChoices } from './components/task-skill-choices.js';
import { taskSkillPreviewLines } from './skill-library-labels.js';
import { modelEffortWords } from './model-effort-labels.js';
import type { RendererApi, TaskLaunchPreviewInput, TaskPlanKind, TaskPlanProjection } from '../shared/protocol.js';
import type { TaskPlanRelaunchProjection, TaskRelaunchCancellation } from '../shared/protocol/task-plan.js';
import type { RuntimeExecutionConfig } from '../shared/runtime-execution-config.js';
import { COMPREHENSIVE_REVIEW_PROCEDURE_ID } from '../shared/protocol/whole-review.js';

/**
 * 重新开始… (Issue #1680; item 5.6 of #1539): a new Task from the plan's `relaunch` recipe, in the shared launch bar with the
 * 模型 / 思考强度 chooser, 选项 and 先看计划. The recipe's source is copied unchanged; its `cancelsFirst` request is sent only when
 * 开始 is pressed (once, also across a transport retry), and a recipe that carries finished work and is refused a preview before
 * that cancellation offers the cancellation first, then the preview. Nothing is cancelled before the editor asks.
 *
 * Issue #1772 (K6): a new 分析 or 审阅 started here offers the Skills this Book has enabled now, exactly as a fresh start does (the
 * shared launch bar for 分析, the same field below for 审阅). Nothing of the stopped Task's own choice is read or carried: each Skill
 * follows its current setting unless the editor names or turns it off for this one new Task. The plan preview and the start send the
 * same choice. The 工序 of the new Task may name Skills too, whatever the editor chose, so every start of a 分析 or a 审阅 asks the plan
 * before it sends the cancellation the recipe needs. Where that plan can be read only after the cancellation and Skills are in question,
 * the start cancels nothing: it raises the same 取消任务 step with the reason, and waits for it.
 */
export const RELAUNCH_PREVIEW_CANCEL_REQUIRED = 'TASK_RELAUNCH_PREVIEW_CANCEL_REQUIRED';
/** The same refusal for a recipe whose 工序 names Skills: they can be checked only once the source Task is cancelled. */
export const RELAUNCH_SKILLS_PREVIEW_CANCEL_REQUIRED = 'TASK_RELAUNCH_SKILLS_PREVIEW_CANCEL_REQUIRED';
export const RELAUNCH_STALE = 'TASK_RELAUNCH_STALE';
export const TASK_RELAUNCH_START = '开始';
export const TASK_RELAUNCH_KEPT_HEADING = '重新开始后';
export const TASK_RELAUNCH_CANCEL_FIRST = '取消任务';
export const TASK_RELAUNCH_CANCELLED = '已取消这项任务，可以查看重新开始后的计划。';
export const TASK_RELAUNCH_SKILLS_CANCEL_FIRST = '要先取消这项任务，才能核对本次任务的技能；取消后，这些技能仍可能不能使用。';
export const TASK_RELAUNCH_MODEL_UNREAD = '没有读到模型设置，还不能确定会发给谁。尚未开始，也没有取消任何任务；请稍后再试。';
export const TASK_RELAUNCH_PLAN_FIRST = '尚未开始，也没有取消任何任务。请先展开计划，看过之后再开始。';
export const TASK_RELAUNCH_PLAN_MOVED = '看过计划之后，模型、连接或接收方有了变化。尚未开始，也没有取消任何任务；请更新计划再开始。';
export const TASK_RELAUNCH_SKILLS_HELD = '尚未开始，这项任务也没有取消。请先确认「取消任务」，查看计划后再开始。';

export type RelaunchApi = LaunchBarApi & Pick<RendererApi, 'launchReviewRun' | 'cancelReviewRun' | 'cancelBaselineAnalysisRun' | 'cancelWaitingBaselineAnalysis' | 'cancelWaitingTask' | 'controlTaskRun' | 'inspectTaskPlan'>;

const isComprehensive = (relaunch: TaskPlanRelaunchProjection): boolean => relaunch.operation === 'launchReviewRun' && relaunch.input.procedureDefinition?.procedureId === COMPREHENSIVE_REVIEW_PROCEDURE_ID;

export interface MountRelaunchOptions extends Omit<MountLaunchBarOptions, 'api' | 'request'> {
  readonly api: RelaunchApi;
  readonly plan: TaskPlanProjection;
  readonly relaunch: TaskPlanRelaunchProjection;
  readonly title: string;
  /** The source moved (`TASK_RELAUNCH_STALE`): the plan is read again, the refusal said beside it. */
  onStale(message: string): void;
}

export interface Relaunch {
  /** Above the bar's own body: what the new Task keeps, and the cancellation a refused preview asks for first. */
  readonly lead: ReadonlyArray<HTMLElement>;
  readonly bar: LaunchBar;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (tag === 'button') { node.className = `${node.className} btn`.trim(); (node as HTMLButtonElement).type = 'button'; }
  return node;
}

/** The recipe's own cancellation, through the Book route that names the Book (the recipe's `bookId` is the route's). */
export async function sendRelaunchCancellation(api: RelaunchApi, cancellation: TaskRelaunchCancellation): Promise<void> {
  const { bookId: _book, ...input } = cancellation.input as typeof cancellation.input & { bookId: string };
  switch (cancellation.operation) {
    case 'cancelReviewRun': await api.cancelReviewRun(input as Parameters<RelaunchApi['cancelReviewRun']>[0]); return;
    case 'cancelBaselineAnalysisRun': await api.cancelBaselineAnalysisRun(input as Parameters<RelaunchApi['cancelBaselineAnalysisRun']>[0]); return;
    case 'cancelWaitingBaselineAnalysis': await api.cancelWaitingBaselineAnalysis(input as Parameters<RelaunchApi['cancelWaitingBaselineAnalysis']>[0]); return;
    case 'cancelWaitingTask': await api.cancelWaitingTask(input as Parameters<RelaunchApi['cancelWaitingTask']>[0]); return;
    case 'controlTaskRun': await api.controlTaskRun(input as Parameters<RelaunchApi['controlTaskRun']>[0]); return;
  }
}

/** The stopped plan's ceiling, so 本次用量 opens where it was. */
function previousCeiling(plan: TaskPlanProjection): number | null {
  if (plan.budgetStop !== null) return plan.budgetStop.maxTotalTokens;
  const ceiling = plan.edit.budget?.ceiling;
  return ceiling === undefined || ceiling === 'unset' ? null : ceiling.maxTotalTokens;
}

export function mountRelaunch(options: MountRelaunchOptions): Relaunch {
  const { api, relaunch } = options;
  let disposed = false;
  let cancelAccepted = false;
  let cancelled = false;
  let cancelling: Promise<void> | null = null;
  /**
   * The cancellation the recipe needs, sent at most once; the launch waits until it has settled — a Run that stops at its next
   * boundary reads 正在取消 a moment first, and the service accepts the recipe only once the source is terminal.
   */
  const settled = async (): Promise<void> => {
    for (let turn = 0; turn < 120; turn += 1) {
      if (disposed) throw new Error('发起栏已关闭。');
      const current = await api.inspectTaskPlan({ kind: options.plan.kind, ref: options.plan.ref });
      if (current.state.key === 'cancelled' || current.state.key === 'cancelled-after-start' ||
          current.kind === 'review-run' && current.state.key === 'stopped' && current.state.label === '已取消') return;
      if (current.state.key !== 'cancelling' && !current.runControl?.cancelling) {
        throw Object.assign(new Error('这项任务已经变化，请重新打开任务后再开始。'), { code: RELAUNCH_STALE });
      }
      await new Promise((resolve) => window.setTimeout(resolve, 250));
    }
    throw new Error('任务仍在取消，请稍后重试。');
  };
  const cancelFirst = (): Promise<void> => {
    if (relaunch.cancelsFirst === null || cancelled) return Promise.resolve();
    const cancellation = relaunch.cancelsFirst;
    cancelling ??= (async () => {
      if (!cancelAccepted) {
        await sendRelaunchCancellation(api, cancellation);
        cancelAccepted = true;
      }
      await settled();
      cancelled = true;
    })().finally(() => { cancelling = null; });
    return cancelling;
  };
  const stale = (error: unknown): void => { if (!disposed && options.errorCode(error) === RELAUNCH_STALE) options.onStale(options.errorMessage(error, '这项任务已经变化，请重新打开任务后再开始。')); };
  /**
   * Before the recipe's cancellation is sent for a 分析 or a 审阅: the plan is asked what this exact request comes to, also when the
   * editor chose no Skill, because the 工序 of the new Task may name some. A Skill the service refuses, a source that moved or a plan
   * that cannot be read stops here, with the stopped Task as it was. A recipe that carries finished work is previewed only after its
   * cancellation. When Skills are in question there (the editor chose among them, or the service says the 工序 names some) they
   * cannot be checked while the Task runs, so this start stops too and raises the 取消任务 step with that reason. Only that step,
   * pressed by the editor, cancels and reads the plan; a start pressed after it answers for the Skills itself. With no choice and no
   * Skill named, nothing is in question and 开始 cancels and starts in the recipe's own order (#1680). Other kinds take no Skills.
   */
  const skillsProceed = async (launch: TaskLaunchPreviewInput['launch']): Promise<void> => {
    if (relaunch.cancelsFirst !== null && !cancelAccepted && 'executionConfig' in launch.input) {
      // A model that cannot be used now would refuse the start after the old Task is gone (#1887): it stops here, with that Task as it was.
      const settings = await api.getModelServiceSettings().catch(() => { throw new Error(TASK_RELAUNCH_MODEL_UNREAD); });
      const lost = lostDispatchChoice(settings, 'main-editorial', launch.input.executionConfig ?? {});
      if (lost !== null) throw new Error(lost.note);
    }
    const seen = 'previewed' in launch.input ? launch.input.previewed : undefined;
    // 全面审阅 starts only as its plan was read.
    if (seen === undefined && isComprehensive(relaunch)) throw new Error(TASK_RELAUNCH_PLAN_FIRST);
    // A start the service would refuse for other recipients than the plan's is stopped before anything is cancelled for it. What is read
    // here is only compared: it never takes the place of the plan the editor read.
    if (seen !== undefined && relaunch.cancelsFirst !== null && !cancelAccepted && (await api.previewTaskLaunch({ launch })).startReceipt !== seen) {
      throw Object.assign(new Error(TASK_RELAUNCH_PLAN_MOVED), { code: launch.operation === 'launchReviewRun' ? 'REVIEW_PREVIEW_CHANGED' : 'TASK_PREVIEW_CHANGED' });
    }
    if (relaunch.cancelsFirst === null || cancelAccepted || (launch.operation !== 'launchBaselineAnalysis' && launch.operation !== 'launchReviewRun')) return;
    const chosen = 'skills' in launch.input && launch.input.skills !== undefined;
    let shown: Awaited<ReturnType<RelaunchApi['previewTaskLaunch']>>;
    try { shown = await api.previewTaskLaunch({ launch }); } catch (error) {
      const code = options.errorCode(error);
      if (code === RELAUNCH_PREVIEW_CANCEL_REQUIRED && !chosen) return;
      if (code !== RELAUNCH_PREVIEW_CANCEL_REQUIRED && code !== RELAUNCH_SKILLS_PREVIEW_CANCEL_REQUIRED) throw error;
      if (!disposed) { firstWhy.textContent = TASK_RELAUNCH_SKILLS_CANCEL_FIRST; first.hidden = false; }
      throw new Error(TASK_RELAUNCH_SKILLS_HELD);
    }
    const problem = shown.skills?.problem ?? null;
    if (problem !== null) throw Object.assign(new Error(problem.message), { code: problem.code });
  };

  const kept = el('section', 'task-relaunch-summary');
  kept.dataset['taskRelaunchSummary'] = '';
  const list = el('ul');
  for (const line of relaunch.summary) list.append(el('li', undefined, line));
  kept.append(el('h4', undefined, TASK_RELAUNCH_KEPT_HEADING), list);
  const first = el('section', 'task-relaunch-cancel-first');
  first.dataset['taskRelaunchCancelFirst'] = '';
  first.hidden = true;
  first.setAttribute('role', 'group');
  const firstWhy = el('p');
  const firstButton = el('button', 'secondary', TASK_RELAUNCH_CANCEL_FIRST);
  firstButton.dataset['taskDrawerControl'] = 'relaunch-cancel-first';
  first.append(firstWhy, firstButton);

  const preview = async (input: Omit<TaskLaunchPreviewInput, 'bookId'>): Promise<Awaited<ReturnType<RelaunchApi['previewTaskLaunch']>>> => {
    try { return await api.previewTaskLaunch(input); } catch (error) {
      const code = options.errorCode(error);
      if (!disposed && (code === RELAUNCH_PREVIEW_CANCEL_REQUIRED || code === RELAUNCH_SKILLS_PREVIEW_CANCEL_REQUIRED) && relaunch.cancelsFirst !== null && !cancelled) {
        // 先看计划 raises the same step: with the service's own reason, or told that Skills wait on it and may still not be usable.
        firstWhy.textContent = code === RELAUNCH_SKILLS_PREVIEW_CANCEL_REQUIRED ? TASK_RELAUNCH_SKILLS_CANCEL_FIRST : options.errorMessage(error, '先取消这项任务，才能查看重新开始后的计划。');
        first.hidden = false;
      }
      stale(error);
      throw error;
    }
  };

  const bar = relaunch.operation === 'launchReviewRun' ? mountReviewRelaunch(options, relaunch, cancelFirst, preview, stale, skillsProceed) : (() => {
    const launch = relaunch.operation;
    const launchApi = new Proxy(api, { get(target, key) {
      if (key === 'previewTaskLaunch') return preview;
      if (key !== launch) return Reflect.get(target, key);
      return async (input: unknown) => {
        if (disposed) throw new Error('发起栏已关闭。');
        try {
          await skillsProceed({ operation: launch, input } as TaskLaunchPreviewInput['launch']);
          if (disposed) throw new Error('发起栏已关闭。');
          await cancelFirst();
          if (disposed) throw new Error('发起栏已关闭。');
          return await (Reflect.get(target, key) as (value: unknown) => Promise<unknown>)(input);
        } catch (error) { stale(error); throw error; }
      };
    } });
    const { bookId: _book, ...input } = relaunch.input as typeof relaunch.input & { bookId: string };
    const ceiling = previousCeiling(options.plan);
    const request = { bookId: options.plan.bookId, operation: launch, title: options.title, startLabel: TASK_RELAUNCH_START,
      input: { ...input, ...(ceiling === null ? {} : { planEdits: { removedSteps: [], disallowedAdaptations: [], runBudgetCeiling: { kind: 'tokens', maxTotalTokens: ceiling } } }) } } as TaskLaunchRequest;
    return mountLaunchBar({ ...options, api: launchApi, request });
  })();

  firstButton.addEventListener('click', () => {
    if (disposed || firstButton.disabled) return;
    firstButton.disabled = true;
    void cancelFirst().then(() => {
      if (disposed) return;
      first.hidden = true;
      options.setStatus(TASK_RELAUNCH_CANCELLED, 'success');
      options.onRecorded(options.plan.kind, options.plan.bookId, options.plan.ref);
      return bar.openPlan();
    }, (error: unknown) => { if (disposed) return; firstWhy.textContent = options.errorMessage(error, '无法取消这项任务。'); stale(error); }).finally(() => { firstButton.disabled = false; });
  });
  return { lead: [kept, first], bar: { ...bar,
    dispose() { disposed = true; bar.dispose(); },
    interrupt() { disposed = true; bar.interrupt(); },
  } };
}

/** 审阅's relaunch: the same bar, composed from the shared presentation and chooser, for `launchReviewRun`. */
function mountReviewRelaunch(options: MountRelaunchOptions, relaunch: Extract<TaskPlanRelaunchProjection, { operation: 'launchReviewRun' }>, cancelFirst: () => Promise<void>,
  preview: (input: Omit<TaskLaunchPreviewInput, 'bookId'>) => ReturnType<RelaunchApi['previewTaskLaunch']>, stale: (error: unknown) => void,
  skillsProceed: (launch: TaskLaunchPreviewInput['launch']) => Promise<void>): LaunchBar {
  const { api } = options;
  let stopped = false, launching = false, settingsRead = false, previewVersion = 0, planShown = false, previewed: string | undefined, readAgain: string | null = null, attemptedId: string | null = null;
  let executionConfig: RuntimeExecutionConfig = {}; let rememberedChoice = false; let commandId = crypto.randomUUID();
  const description = el('p', undefined, '开始时使用当前稿件，并固定本次任务的模型与思考强度。');
  const usage = el('div'); usage.textContent = '计划预览按当前稿件和本次选项计算，不记录任务；开始时固定当前稿件。';
  const refreshPreview = el('button', '', '更新计划'); refreshPreview.dataset['taskDrawerControl'] = 'preview-launch';
  const planContent = el('div'); planContent.append(usage, refreshPreview);
  const timing = el('select'); timing.dataset['taskStartWhen'] = ''; timing.setAttribute('aria-label', '开始时间');
  for (const [value, label] of [['now', '立即'], ['when-online', '联网后开始任务']] as const) { const option = el('option', undefined, label); option.value = value; timing.append(option); }
  const timingRow = el('label', undefined, '开始时间'); timingRow.append(timing, el('small', undefined, '只安排这一次任务的开始时间。'));
  /** An option changed: the plan on show, and what it said of the Skills, no longer answers for the request a start would send. */
  const changed = (): void => {
    commandId = crypto.randomUUID(); previewVersion += 1;
    // 全面审阅 starts only from the plan on show; every other review keeps naming who it was read for.
    if (isComprehensive(relaunch)) previewed = undefined;
    skills?.showPreview(undefined);
    if (planShown) { planShown = false; usage.replaceChildren(el('p', 'task-launch-preview-stale', '选项已变化，请更新计划。')); }
  };
  // The Skills this Book has enabled now, for the recipe's own categories; the service says which of them this review may take.
  const categoryIds = relaunch.input.categoryIds;
  const skillLibrary = api.skillLibrary;
  const skills = skillLibrary === undefined ? null : createTaskSkillChoices({ api: { skillLibrary }, bookId: options.plan.bookId, changed });
  if (skills !== null) void skills.refresh({ kind: 'review', categoryIds });
  /** A category as the stopped plan names it; a part the recipe does not name (the closing summary) is left unsaid. */
  const categoryName = (categoryId: string): string | null => {
    if (!categoryIds.includes(categoryId)) return null;
    const label = options.plan.steps.find(step => step.id === `category:${categoryId}`)?.label ?? '';
    return label.slice(label.indexOf('：') + 1).replace(/（[^（）]*）$/u, '');
  };
  const optionRows = el('div', 'task-launch-option-rows'); optionRows.append(timingRow, ...(skills === null ? [] : [skills.element]));
  const chooser = createDispatchChooser({ role: 'main-editorial', changed(config) { executionConfig = config; rememberedChoice = false; previewed = undefined; changed(); } });
  const start = el('button', 'primary', TASK_RELAUNCH_START); start.dataset['taskDrawerControl'] = 'launch'; start.disabled = true;
  const problem = el('p', 'task-bar-refusal'); problem.setAttribute('role', 'status');
  const syncStart = (): void => { start.disabled = stopped || options.interrupted || !settingsRead || launching; };
  timing.addEventListener('change', changed);
  /** What the plan preview and the start both send: the recipe, this form's options and the Skills chosen in it, read at one moment. */
  const input = () => {
    const { bookId: _book, ...rest } = relaunch.input;
    const chosen = skills?.read();
    return { ...rest, ...(timing.value === 'when-online' ? { startWhen: 'when-online' as const } : {}), ...(chosen === undefined ? {} : { skills: chosen }),
      clientCommandId: commandId, executionConfig, rememberedChoice };
  };
  const openPlan = async (): Promise<void> => {
    if (stopped || launching || refreshPreview.disabled) return;
    estimate.open = true;
    await choiceRead;
    if (stopped || launching || refreshPreview.disabled) return;
    const unread = chooser.problem();
    if (unread !== null) { usage.textContent = unread; return; }
    const version = previewVersion;
    refreshPreview.disabled = true;
    try {
      if (!await options.settle() || stopped || version !== previewVersion) return;
      const shown = await preview({ launch: { operation: 'launchReviewRun', input: input() } });
      if (stopped || version !== previewVersion) return;
      const steps = el('ol'); for (const step of shown.steps) steps.append(el('li', undefined, step));
      usage.replaceChildren(el('p', undefined, `处理范围：${shown.scope}`), steps, ...shown.reference.map(line => el('p', undefined, `允许参考：${line}`)),
        el('p', undefined, `会发送：${modelEffortWords(shown.send)}`), ...launchEstimateLines(shown), ...shown.adaptations.map(line => el('p', undefined, line)),
        ...(shown.skills === undefined ? [] : taskSkillPreviewLines(shown.skills, categoryName).map(line => el('p', shown.skills!.problem === null ? 'task-launch-skills' : 'task-launch-skills attention-note', line))));
      planShown = true;
      if (problem.textContent === readAgain) problem.textContent = '';
      readAgain = shown.startReceipt === undefined ? PLAN_WITHOUT_RECEIPT : null;
      if (readAgain !== null) usage.replaceChildren(el('p', 'task-launch-preview-stale', readAgain));
      if (previewed !== shown.startReceipt && attemptedId === commandId) commandId = crypto.randomUUID();
      previewed = shown.startReceipt;
      skills?.showPreview(shown.skills, categoryName);
    } catch (error) { if (!stopped && version === previewVersion) usage.textContent = options.errorMessage(error, readAgain === null ? '计划暂时无法读取；仍可直接开始任务。' : PLAN_UNREAD_AGAIN); }
    finally { refreshPreview.disabled = stopped || launching; }
  };
  refreshPreview.addEventListener('click', () => void openPlan());
  const begin = async (): Promise<void> => {
    if (stopped || start.disabled) return;
    const unread = chooser.problem();
    if (unread !== null) { problem.textContent = unread; return; }
    if (readAgain !== null) { problem.textContent = readAgain; return; }
    attemptedId = commandId;
    const request = { ...input(), ...(previewed === undefined ? {} : { previewed }) };
    const controls = [timing, refreshPreview, ...chooser.element.querySelectorAll<HTMLSelectElement | HTMLButtonElement>('select,button,input'),
      ...(skills === null ? [] : skills.element.querySelectorAll<HTMLSelectElement | HTMLInputElement>('select,input'))];
    const disabled = controls.map(control => control.disabled);
    for (const control of controls) control.disabled = true;
    launching = true; syncStart(); problem.textContent = '';
    const restore = (): void => {
      controls.forEach((control, index) => { control.disabled = disabled[index]!; });
      refreshPreview.disabled = false;
      launching = false; syncStart();
    };
    try {
      if (!(await options.settle())) { if (!stopped) restore(); return; }
      if (stopped) return;
      await skillsProceed({ operation: 'launchReviewRun', input: request });
      if (stopped) return;
      await cancelFirst();
      if (stopped) return;
      const result = await api.launchReviewRun(request);
      if (stopped) return;
      const reviewRunId = result.run?.reviewRunId;
      if (reviewRunId === undefined) throw new Error('无法开始任务。');
      options.onRecorded('review-run' as TaskPlanKind, options.plan.bookId, reviewRunId);
      options.setStatus(result.launchNotice ?? '已开始任务', 'success');
      if (!stopped) options.openRun(options.plan.bookId, 'review-run', reviewRunId, result.launchNotice);
    } catch (error) {
      stale(error);
      if (stopped) return;
      restore();
      problem.textContent = options.errorMessage(error, '无法开始任务。');
      if (!PLAN_CHANGED_CODES.has(options.errorCode(error))) return;
      readAgain = problem.textContent; planShown = false;
      skills?.showPreview(undefined);
      usage.replaceChildren(el('p', 'task-launch-preview-stale', readAgain));
    }
  };
  start.addEventListener('click', () => void begin());
  const presentation = createLaunchBarPresentation(chooser.element, start, { title: '选项', content: optionRows }, planContent, options.openSettings);
  const estimate = presentation.querySelector<HTMLDetailsElement>('.task-launch-estimate')!;
  estimate.addEventListener('toggle', () => { if (estimate.open && !refreshPreview.disabled) void openPlan(); });
  const choiceRead = chooser.read(() => rememberedDispatchChoice('review-run', () => api.getModelServiceSettings(), () => api.getPreferences()), (config, remembered) => {
    if (stopped) return;
    executionConfig = config; rememberedChoice = remembered; commandId = crypto.randomUUID();
    problem.textContent = '';
    syncLaunchModelSettings(presentation);
    if (settingsRead && estimate.open) void openPlan();
  });
  void choiceRead.finally(() => { settingsRead = true; syncStart(); });
  return {
    body: [description], bar: [presentation, problem], start: begin, openPlan,
    interrupt() { stopped = true; start.disabled = true; refreshPreview.disabled = true; },
    sync() { syncStart(); },
    dispose() { stopped = true; },
  };
}
