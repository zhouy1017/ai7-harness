import type { ModelServiceSettingsProjection, ModelServiceSupportedEfforts } from '../../shared/protocol.js';
import type { ModelFavourites, PreferenceValues } from '../../shared/preferences.js';
import { resolveRuntimeExecutionConfig, type DispatchTaskKind, type RuntimeExecutionConfig } from '../../shared/runtime-execution-config.js';
import { modelServiceRuntimeBinding } from '../../shared/protocol/model-service.js';
import { MODEL_DEFAULT_EFFORT, effortChoices, paintEffortChoices } from '../model-effort.js';
import { EFFORT_STALE_NOTE, modelEffortWords } from '../model-effort-labels.js';

type DispatchRole = 'main-editorial' | 'fast-interaction';

/** What a start without a choice of its own uses: the role's binding as the settings hold it. */
function roleChoice(settings: ModelServiceSettingsProjection, roleId: DispatchRole): RuntimeExecutionConfig {
  const role = settings.roles.find(role => role.roleId === roleId);
  return { ...(role?.connection === null || role?.connection === undefined ? {} : { modelConnectionId: role.connection.connectionId }),
    ...(role?.binding === null || role?.binding === undefined ? {} : { modelId: role.binding.modelId, reasoningEffort: role.binding.reasoningEffort ?? 'off' }) };
}

/** Why the choice a start would use cannot be used under these settings (#1887); `null` when it can, or when no model is chosen at all. */
export function lostDispatchChoice(settings: ModelServiceSettingsProjection, roleId: DispatchRole, selection: RuntimeExecutionConfig): { readonly label: string; readonly note: string } | null {
  const own = Object.keys(selection).length > 0, config = resolveRuntimeExecutionConfig(roleChoice(settings, roleId), selection);
  if (config.modelId === undefined) return null;
  const held = settings.routeChoice.routes.find(route => route.connection?.connectionId === config.modelConnectionId);
  const model = settings.channels.find(channel => channel.route === held?.route)?.models.find(model => model.modelId === config.modelId);
  const why = held?.connection == null ? '它的渠道已经没有保存的连接' : held.connection.credentialOperationState !== 'ready' ? '它的渠道没有可用的密钥'
    : own && model === undefined || modelServiceRuntimeBinding(held.route, config.modelId, roleId === 'main-editorial' ? 'main' : 'fast') === undefined ? '它已不在这个渠道可用的模型里' : null;
  if (why === null) return effortChoices(model?.supportedEfforts, config.reasoningEffort).stale ? { label: model?.modelLabel ?? config.modelId, note: `${EFFORT_STALE_NOTE}开始不会发送。` } : null;
  return { label: model?.modelLabel ?? config.modelId, note: `${own ? '上次为这类任务选的模型' : '设置里选的模型'}现在不能使用：${why}。开始不会发送，也不会改用其他模型。${own ? '请重新选择，或点「恢复默认」。' : '请在「设置 › 模型服务」里处理，或为本次任务另选模型。'}` };
}

/** What one start reads before it can say who receives it. `selection` is `null` when the editor's last choice could not be read. */
export interface DispatchChoiceReading { readonly settings: ModelServiceSettingsProjection; readonly favourites: ModelFavourites; readonly selection: RuntimeExecutionConfig | null }

/** A new task follows Settings. Only the separate selection-edit shortcut retains its previous choice. */
export async function rememberedDispatchChoice(kind: DispatchTaskKind, settings: () => Promise<ModelServiceSettingsProjection>,
  preferences: () => Promise<{ readonly values: Pick<PreferenceValues, 'model.favourites' | 'model.dispatchChoices'>; readonly notice: string | null }>): Promise<DispatchChoiceReading> {
  const [read, kept] = await Promise.allSettled([(async () => settings())(), (async () => preferences())()]);
  if (read.status === 'rejected') throw read.reason;
  if (kind !== 'scoped-ai-edit') return { settings: read.value, favourites: kept.status === 'fulfilled' ? kept.value.values['model.favourites'] : {}, selection: {} };
  if (kept.status === 'rejected') return { settings: read.value, favourites: {}, selection: null };
  const selection = kept.value.values['model.dispatchChoices'][kind] ?? {};
  return { settings: read.value, favourites: kept.value.values['model.favourites'], selection: kept.value.notice != null && Object.keys(selection).length === 0 ? null : selection };
}

/** Why nothing can be previewed or started yet: who would receive it is not known (#1887). */
export const DISPATCH_CHOICE_UNREAD = {
  reading: '正在读取模型设置，请稍候再试。',
  settings: '没有读到模型设置，还不能确定会发给谁，所以没有开始，也没有发送。请点「重新读取」。',
  choice: '没有读到上次为这类任务选的模型，还不能确定会发给谁，所以没有开始，也没有发送。请选择模型，或点「恢复默认」使用设置里的模型；也可以重新读取。',
} as const;

/** A local choice over settings already read from the instance; it never tests or saves a model binding. */
export function createDispatchChooser(options: { role: DispatchRole; tierLabel?: string; changed(config: RuntimeExecutionConfig): void; /** A reading ended without a recipient. */ unread?(problem: string): void }) {
  const element = document.createElement('details'); element.className = 'dispatch-chooser';
  const summary = document.createElement('summary'); summary.textContent = '模型 读取中 ▾';
  const panel = document.createElement('div'); panel.className = 'dispatch-chooser-panel'; panel.tabIndex = -1;
  // The native top layer escapes scrolling start bars and composers without widening their overflow.
  const topLayer = typeof panel.showPopover === 'function';
  if (topLayer) panel.setAttribute('popover', 'manual');
  const providerLabel = document.createElement('label'); providerLabel.textContent = '服务商';
  const providers = document.createElement('select'); providers.setAttribute('aria-label', '本次任务的服务商');
  providerLabel.append(providers); panel.append(providerLabel);
  const modelLabel = document.createElement('label'); modelLabel.textContent = '模型';
  const models = document.createElement('select'); models.setAttribute('aria-label', '本次任务的模型');
  const effortLabel = document.createElement('label'); effortLabel.textContent = '思考强度';
  const efforts = document.createElement('select'); efforts.setAttribute('aria-label', '本次任务的思考强度');
  const effortNote = document.createElement('p'); effortNote.className = 'field-note dispatch-chooser-effort-note';
  const reset = document.createElement('button'); reset.type = 'button'; reset.textContent = '恢复默认';
  if (options.tierLabel) {
    providers.setAttribute('aria-label', `${options.tierLabel}档服务商`);
    models.setAttribute('aria-label', `${options.tierLabel}档模型`);
    efforts.setAttribute('aria-label', `${options.tierLabel}档思考强度`);
    reset.textContent = '清除这一档';
  }
  const again = document.createElement('button'); again.type = 'button'; again.textContent = '重新读取'; again.dataset['dispatchReread'] = 'true'; again.hidden = true;
  modelLabel.append(models); effortLabel.append(efforts); panel.append(modelLabel, effortLabel, effortNote, reset, again); element.append(summary, panel);
  const placePanel = (): void => {
    if (!topLayer || !element.open) return;
    const anchor = summary.getBoundingClientRect(), bounds = panel.getBoundingClientRect();
    panel.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - bounds.width - 8))}px`;
    panel.style.top = `${Math.max(8, anchor.top >= bounds.height + 8 ? anchor.top - bounds.height : Math.min(anchor.bottom, window.innerHeight - bounds.height - 8))}px`;
  };
  const stopListening = (): void => {
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('scroll', scrolled, true);
    window.removeEventListener('resize', dismiss);
  };
  const dismiss = (): void => { element.open = false; if (topLayer && panel.matches(':popover-open')) panel.hidePopover(); stopListening(); };
  const outside = (event: Event): void => { if (!element.contains(event.target as Node)) dismiss(); };
  const scrolled = (event: Event): void => { if (!panel.contains(event.target as Node)) dismiss(); };
  const refreshPanel = (): void => {
    if (topLayer && element.isConnected && element.open) {
      if (!panel.matches(':popover-open')) panel.showPopover();
      placePanel();
      document.addEventListener('pointerdown', outside, true);
      document.addEventListener('scroll', scrolled, true);
      window.addEventListener('resize', dismiss);
    }
  };
  element.addEventListener('toggle', event => {
    if (!topLayer || event.target !== element) return;
    if (element.open) refreshPanel(); else dismiss();
  });
  let settings: ModelServiceSettingsProjection | null = null;
  let choices: Array<{ config: RuntimeExecutionConfig; label: string; route: string; supported: ModelServiceSupportedEfforts | undefined }> = [];
  const byConnection = new Map<string, { label: string; models: typeof choices; group: HTMLOptGroupElement }>();
  let pendingModel = false, staleEffort = false;
  const chooseProvider = (id?: string): void => {
    const held = byConnection.get(id ?? '');
    providers.value = held ? id! : '';
    if (!held) providers.selectedIndex = -1;
    choices = held?.models ?? [];
    models.replaceChildren(...(held ? [held.group] : []));
    models.disabled = !held;
    models.selectedIndex = -1;
  };
  let defaultChoice: RuntimeExecutionConfig = {};
  let inherited = true;
  let lost: ReturnType<typeof lostDispatchChoice> = null;
  /** What has not been read, so no recipient is known: nothing is shown as chosen and no start may go on. */
  let unread: keyof typeof DISPATCH_CHOICE_UNREAD | null = 'reading';
  const leaveUnread = (state: keyof typeof DISPATCH_CHOICE_UNREAD | null): void => {
    unread = state;
    again.hidden = state === null || state === 'reading';
    providerLabel.hidden = modelLabel.hidden = reset.hidden = state === 'settings' || state === 'reading';
    if (state === null) return;
    models.selectedIndex = -1; effortLabel.hidden = true; effortNote.hidden = false; effortNote.textContent = DISPATCH_CHOICE_UNREAD[state];
    summary.textContent = state === 'reading' ? '模型 读取中 ▾' : state === 'settings' ? '模型 没有读到 ▾' : '模型 请重新选择 ▾';
    if (state !== 'reading') options.unread?.(DISPATCH_CHOICE_UNREAD[state]);
    placePanel();
  };
  /**
   * Shows the choice a start would use. One that cannot be used now is listed as itself, with why, and stays what the start asks for
   * until the editor chooses again or clears it: the list never shows another model in its place (#1887).
   */
  const show = (selection: RuntimeExecutionConfig): void => {
    models.querySelector('option[data-lost-choice]')?.remove();
    const config = resolveRuntimeExecutionConfig(defaultChoice, selection);
    pendingModel = false;
    chooseProvider(config.modelConnectionId);
    const index = choices.findIndex(choice => choice.config.modelConnectionId === config.modelConnectionId && choice.config.modelId === config.modelId);
    lost = index < 0 && settings !== null && config.modelId !== undefined ? lostDispatchChoice(settings, options.role, selection) : null;
    if (lost !== null) {
      const option = document.createElement('option'); option.dataset['lostChoice'] = 'true'; option.disabled = true; option.value = ''; option.textContent = `${lost.label} · 现在不能使用`;
      models.append(option);
    }
    models.selectedIndex = lost === null ? index : choices.length;
    paint(config.reasoningEffort);
  };
  /**
   * Lists the chosen model's own levels. A level the model does not offer now (a role default, or the choice a Task froze) stays
   * shown and stays what the Task would use until the editor chooses again; the chooser never replaces it.
   */
  const paint = (effort?: string): void => {
    staleEffort = false;
    const choice = choices[models.selectedIndex];
    if (choice === undefined && lost !== null) {
      summary.textContent = `模型 ${lost.label} · 现在不能使用 ▾`;
      effortLabel.hidden = true; effortNote.hidden = false; effortNote.textContent = lost.note; placePanel(); return;
    }
    if (choice === undefined) { summary.textContent = '模型 待设置 ▾'; effortLabel.hidden = true; effortNote.hidden = true; return; }
    effortLabel.hidden = false;
    const levels = effortChoices(choice.supported, effort, choice.route);
    staleEffort = levels.stale;
    paintEffortChoices(efforts, effortNote, levels);
    summary.textContent = `模型 ${byConnection.get(providers.value)?.label} · ${efforts.value === MODEL_DEFAULT_EFFORT ? choice.label : modelEffortWords(`${choice.label}@${efforts.value}`)} ▾`;
    placePanel();
  };
  const notify = (): void => {
    if (choices[models.selectedIndex] !== undefined) leaveUnread(null);
    const choice = choices[models.selectedIndex];
    if (choice !== undefined) options.changed(inherited ? {} : { ...choice.config, reasoningEffort: efforts.value });
  };
  providers.addEventListener('change', () => {
    chooseProvider(providers.value); pendingModel = true; lost = null; inherited = false;
    leaveUnread(null); paint(); summary.textContent = '模型 请选择 ▾';
    options.unread?.('请为本次任务选择模型。');
    effortNote.hidden = false; effortNote.textContent = '请为本次任务选择模型。'; placePanel();
  });
  models.addEventListener('change', () => {
    if (!choices[models.selectedIndex]) return;
    inherited = false; pendingModel = false; lost = null; paint(); notify();
  });
  efforts.addEventListener('change', () => { inherited = false; const effort = efforts.value; paint(effort); notify(); });
  reset.addEventListener('click', () => {
    inherited = true; leaveUnread(null);
    show({}); options.changed({});
  });
  element.addEventListener('focusout', event => {
    if (event.relatedTarget !== null && event.relatedTarget !== undefined) {
      if (!element.contains(event.relatedTarget as Node)) dismiss();
      return;
    }
    // A sheet reattaches this same chooser and restores its focus synchronously.
    const settled = (): void => { if (element.isConnected && !element.contains(document.activeElement)) dismiss(); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(settled));
    else queueMicrotask(settled);
  });
  element.addEventListener('keydown', event => { if (event.key === 'Escape' && element.open) { event.preventDefault(); event.stopPropagation(); dismiss(); summary.focus(); } });
  let readings = 0, reread = (): void => undefined;
  again.addEventListener('click', () => reread());
  const chooser = {
    element,
    /** Moving a chooser into a rebuilt sheet dismisses its native popover while retaining the details state. */
    refreshPanel,
    /** The role's own default as it stands on screen, which a start without a choice of its own uses; empty when none is set. */
    shownDefault: (): RuntimeExecutionConfig => defaultChoice,
    /** Why no preview or start may go on yet, in the editor's words; `null` once it is known who receives this one. */
    problem: (): string | null => unread !== null ? DISPATCH_CHOICE_UNREAD[unread]
      : pendingModel ? '请为本次任务选择模型。' : options.role === 'fast-interaction' ? null
        : staleEffort ? EFFORT_STALE_NOTE : lost?.note ?? null,
    /**
     * Reads what this start stands on and hands its choice to `apply`. What cannot be read is said as itself: no role default is shown
     * or used in its place, and 重新读取 asks again. A later reading drops the earlier one's answer.
     */
    async read(load: () => Promise<DispatchChoiceReading>, apply: (config: RuntimeExecutionConfig, remembered: boolean) => void): Promise<void> {
      const reading = ++readings;
      reread = () => void chooser.read(load, apply);
      leaveUnread('reading');
      const next = await load().catch(() => null);
      if (reading !== readings) return;
      if (next === null) { leaveUnread('settings'); return; }
      chooser.render(next.settings, next.favourites, next.selection ?? {});
      if (next.selection === null) leaveUnread('choice'); else apply(next.selection, Object.keys(next.selection).length > 0);
    },
    render(next: ModelServiceSettingsProjection, favourites: ModelFavourites = {}, selection: RuntimeExecutionConfig = {}): void {
      leaveUnread(null);
      settings = next; choices = []; models.replaceChildren(); providers.replaceChildren(); byConnection.clear();
      if (next.launchPolicy?.operationalScope === 'developer-live' && options.role === 'main-editorial') {
        defaultChoice = {}; pendingModel = staleEffort = false; lost = null;
        providerLabel.hidden = modelLabel.hidden = effortLabel.hidden = reset.hidden = effortNote.hidden = true;
        summary.textContent = '模型 开发者指定连接'; return;
      }
      const roleDefault = roleChoice(settings, options.role);
      // Without a saved connection the settings page still suggests a model. It is not a recipient
      // of the local deterministic runner. Explicit choices continue to require a usable connection.
      const localDefault = next.launchPolicy?.operationalScope === 'development-ci' && options.role === 'main-editorial' &&
        (roleDefault.modelConnectionId === undefined || settings.routeChoice.routes.some(route =>
          route.connection?.connectionId === roleDefault.modelConnectionId && route.connection?.credentialOperationState === 'missing'));
      defaultChoice = options.tierLabel || localDefault ? {} : roleDefault;
      for (const channel of settings.channels) {
        const connection = settings.routeChoice.routes.find(route => route.route === channel.route)?.connection;
        if (connection?.credentialOperationState !== 'ready' || channel.route === null) continue;
        const group = document.createElement('optgroup'); group.label = channel.channelLabel;
        const offeredModels: typeof choices = [];
        const starred = favourites[channel.channelId] ?? [];
        const offered = [...channel.models].sort((a, b) => Number(starred.includes(b.modelId)) - Number(starred.includes(a.modelId)));
        for (const model of offered) {
          const runtime = modelServiceRuntimeBinding(channel.route, model.modelId, options.role === 'main-editorial' ? 'main' : 'fast');
          if (runtime === undefined) continue;
          offeredModels.push({ config: { modelConnectionId: connection.connectionId, modelId: model.modelId }, label: model.modelLabel, route: runtime.route, supported: model.supportedEfforts });
          const option = document.createElement('option'); option.value = String(offeredModels.length - 1); option.textContent = `${starred.includes(model.modelId) ? '★ ' : ''}${model.modelLabel}`; group.append(option);
        }
        if (offeredModels.length > 0) {
          byConnection.set(connection.connectionId, { label: channel.channelLabel, models: offeredModels, group });
          const option = document.createElement('option'); option.value = connection.connectionId; option.textContent = channel.channelLabel;
          providers.append(option);
        }
      }
      inherited = Object.keys(selection).length === 0;
      show(selection);
      // A review choice redraws its sheet and reattaches this chooser. Re-enter the native top layer after that move.
      if (topLayer) queueMicrotask(refreshPanel);
    },
  };
  return chooser;
}
