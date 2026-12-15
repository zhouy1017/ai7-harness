import { technicalLayerVisible, technicalWords, modelLabelWords } from './technical-layer.js';
import {
  MODEL_SERVICE_ROUTE_EFFECT_LABEL,
  type ModelConnectionTestStatus,
  type ModelServiceChannelId,
  type ModelServiceChannelModelProjection,
  type ModelServiceChannelProjection,
  type ModelServiceModelDisposition,
  type ModelServiceRouteId,
  type ModelServiceSettingsProjection,
  type RendererApi,
} from '../shared/protocol.js';
import { MODEL_CONNECTION_TEST_NOTE, modelConnectionTestDisclosure, modelConnectionTestFeedback, modelConnectionTestLabel } from './model-service-roles.js';
import type { ModelFavourites } from '../shared/preferences.js';
import { modelServiceRuntimeBinding } from '../shared/protocol/model-service.js';
import { MODEL_DEFAULT_EFFORT, effortChoices, paintEffortChoices } from './model-effort.js';
import { EFFORT_APPLIES_NOTE, effortValueLabel } from './model-effort-labels.js';

/** Model settings chooses independent role bindings from the account catalogue or a custom model ID. */
export type ModelServiceFlowApi = Pick<RendererApi, 'saveModelServiceCredential' | 'removeModelServiceCredential' | 'selectUnderlyingModel' | 'selectProModel' | 'selectFlashModel' | 'clearFlashModel' | 'refreshModelServiceModels' | 'testModelServiceConnection'>;

export interface ModelServiceFlowOptions {
  readonly api: ModelServiceFlowApi;
  render(next: ModelServiceSettingsProjection): void;
  setStatus(message: string, tone?: 'busy' | 'success' | 'error'): void;
  errorMessage(error: unknown, fallback: string): string;
  /** The channel last chosen on this settings screen, kept across its repaints; `null` opens on the channel in use. */
  readonly channel: ModelServiceChannelId | null;
  chooseChannel(channel: ModelServiceChannelId): void;
  readonly modelId?: string;
  flashModelId?: string;
  /** `channel` names the channel the choice belongs to when an answer sets it after the page moved on; absent, the one on screen. */
  chooseFlashModel?(modelId: string, channel?: ModelServiceChannelId): void;
  /**
   * Called as an action starts on `channel`. The check it returns is asked when the answer arrives: whether the page still shows
   * what the action started on. A late answer repaints nothing, says nothing and moves no focus. Absent, every answer is acted on.
   */
  beginRequest?(channel: ModelServiceChannelId): () => boolean;
  /** The unsaved 思考强度 of a role on this page, kept across its repaints; it belongs to one model and never moves to another. */
  effortDraft?(channel: ModelServiceChannelId, role: 'main' | 'fast', modelId: string): string | undefined;
  setEffortDraft?(channel: ModelServiceChannelId, role: 'main' | 'fast', modelId: string, value: string | undefined): void;
  chooseModel?(modelId: string): void;
  readonly favourites?: ModelFavourites;
  toggleFavourite?(channel: ModelServiceChannelId, modelId: string): Promise<ModelFavourites>;
  readonly filter?: string;
  chooseFilter?(filter: string): void;
}

/** One model both roles can take now: an eligible declaration on a channel whose credential is ready. */
export interface ModelServiceChoice {
  readonly route: ModelServiceRouteId;
  readonly channelLabel: string;
  readonly modelId: string;
  readonly modelLabel: string;
}

export const USE_FOR_BOTH_ROLES_LABEL = '使用这个模型';
export const OPEN_MODEL_SERVICE_LABEL = '打开模型服务设置';

const DISPOSITION_WORDS: Readonly<Record<Exclude<ModelServiceModelDisposition, 'eligible'>, string>> = {
  'family-not-admitted-by-selected-policy': '所选策略未准入此协议',
  'untested:text': '文本回答尚未核验',
  'unsupported:text': '此协议不支持文本回答',
  'channel-not-admitted-by-selected-policy': '当前渠道尚未获准',
  'route-not-served': '这个渠道暂时还不能使用',
};

/** Why a model cannot be chosen for a role, in words with the disposition's name; `可选` when it can. */
export function modelDispositionLabel(disposition: ModelServiceModelDisposition): string {
  return disposition === 'eligible' ? '可选' : `${DISPOSITION_WORDS[disposition]}（${disposition}）`;
}

/** What a model's two dispositions say together, as its line in the list of models that cannot be chosen here. */
export function modelRolesLabel(model: ModelServiceChannelModelProjection): string {
  if (model.main === model.fast) return modelDispositionLabel(model.main);
  return `主编辑角色：${modelDispositionLabel(model.main)}；快速交互角色：${model.fast === 'eligible' ? '可在高级设置中单独指定' : modelDispositionLabel(model.fast)}`;
}

const CAPABILITY_WORDS = { supported: '协议支持', untested: '未核验', unsupported: '不支持' } as const;

/** The declared capabilities of a model, for the one-click feedback beside its connection test. */
export function modelCapabilityLabel(model: ModelServiceChannelModelProjection): string {
  const { text, stream, functionTools } = model.capabilities;
  return `能力：文本回答${CAPABILITY_WORDS[text]} · 流式${CAPABILITY_WORDS[stream]} · 工具调用${CAPABILITY_WORDS[functionTools]}`;
}

const bothEligible = (model: ModelServiceChannelModelProjection): boolean => model.main === 'eligible' && model.fast === 'eligible';

const requestCheck = (options: ModelServiceFlowOptions, channel: ModelServiceChannelProjection): (() => boolean) => options.beginRequest?.(channel.channelId) ?? (() => true);

/**
 * A model's own newest connection test on a route. The main and the lighter model each keep theirs (Issue #1671): the route's
 * single `connectionTest` is only the newest of them, so reading it for both let one test erase the other's result.
 */
export function modelConnectionTest(projection: ModelServiceSettingsProjection, route: ModelServiceRouteId | null, modelId: string | undefined): ModelConnectionTestStatus | null {
  const connection = projection.routeChoice.routes.find((option) => option.route === route)?.connection;
  const tests = connection?.connectionTests ?? (connection?.connectionTest == null ? [] : [connection.connectionTest]);
  return tests.find((test) => test.modelId === modelId) ?? null;
}

function credentialReady(projection: ModelServiceSettingsProjection, route: ModelServiceRouteId | null): boolean {
  return route !== null && projection.routeChoice.routes.find((option) => option.route === route)?.connection?.credentialOperationState === 'ready';
}

/** Every model both roles can take now, channel by channel, in the flow's order. */
export function modelServiceChoices(projection: ModelServiceSettingsProjection): ModelServiceChoice[] {
  return projection.channels.flatMap((channel) => channel.route === null || !credentialReady(projection, channel.route) ? [] : channel.models
    .filter((model) => bothEligible(model))
    .map((model) => ({ route: channel.route!, channelLabel: channel.channelLabel, modelId: model.modelId, modelLabel: model.modelLabel })));
}

/** The inline credential fields keep their existing route identities. */
export function credentialFieldId(route: ModelServiceRouteId): string {
  return route === 'deepseek-open-platform' ? 'main-editorial-connection-name' : `main-editorial-${route}-connection-name`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (tag === 'button') node.className = `${node.className} btn`.trim();
  return node;
}

function initialChannel(projection: ModelServiceSettingsProjection, chosen: ModelServiceChannelId | null): ModelServiceChannelId {
  const inUse = projection.routeChoice.routes.find((option) => option.inUse)?.route;
  const remembered = projection.channels.find((channel) => channel.channelId === chosen);
  return remembered?.channelId ?? projection.channels.find((channel) => channel.route === inUse)?.channelId ?? 'opencode-go';
}

function credentialStep(projection: ModelServiceSettingsProjection, channel: ModelServiceChannelProjection, options: ModelServiceFlowOptions): HTMLElement {
  const step = el('div', 'model-service-flow-step model-route-option');
  step.dataset['flowStep'] = 'credential';
  const heading = el('h4', undefined, '2. 填写密钥并获取模型');
  step.append(heading);
  const option = channel.route === null ? undefined : projection.routeChoice.routes.find((candidate) => candidate.route === channel.route);
  if (option === undefined) {
    heading.append(' · 当前版本尚未接入此渠道');
    return step;
  }
  if (technicalLayerVisible) step.append(el('p', undefined, option.connection === null ? `${channel.channelLabel}：${option.statusLabel}` : `${channel.channelLabel}：${option.statusLabel} · 连接名称：${option.connection.connectionName}`));
  step.dataset['modelRoute'] = option.route;
  step.dataset['modelRouteStatus'] = option.status;
  const form = el('form', 'model-credential-form');
  const name = el('input'); name.type = 'text'; name.maxLength = 80; name.required = true; name.autocomplete = 'off';
  name.id = credentialFieldId(option.route); name.name = 'connection-name';
  name.value = option.connection?.connectionName ?? channel.channelLabel;
  const nameLabel = el('label', undefined, '连接名称'); nameLabel.htmlFor = name.id; nameLabel.append(name);
  const secret = el('input'); secret.type = 'password'; secret.required = true; secret.autocomplete = 'off'; secret.name = 'credential';
  secret.id = name.id.replace('-connection-name', '-credential');
  const secretLabel = el('label', undefined, option.connection === null ? 'API 密钥' : '填写或更新 API 密钥'); secretLabel.htmlFor = secret.id; secretLabel.append(secret);
  const save = el('button', 'primary', '保存并获取模型'); save.type = 'submit'; save.dataset['action'] = 'save-channel-credential'; save.disabled = true;
  const update = (): void => { save.disabled = secret.value.trim().length === 0 || name.value.trim().length === 0; };
  secret.addEventListener('input', update); name.addEventListener('input', update);
  form.addEventListener('submit', (event) => { event.preventDefault(); void (async () => {
    if (save.disabled) return;
    save.disabled = true;
    const live = requestCheck(options, channel);
    const pending = options.api.saveModelServiceCredential({ route: option.route, connectionName: name.value.trim(), secret: secret.value });
    secret.value = '';
    options.setStatus('正在保存密钥并获取模型…', 'busy');
    try {
      const result = await pending;
      if (!live()) return;
      options.render(result);
      const discovery = result.modelDiscovery;
      if (discovery?.status === 'failure') options.setStatus(`密钥已保存，但无法获取模型列表：${discovery.reason}`, 'error');
      else options.setStatus(discovery?.status === 'success'
        ? `密钥已保存；已获取 ${discovery.modelCount} 个模型。`
        : '密钥已保存；可选择账号模型或手动输入模型 ID。', 'success');
    }
    catch (error) { if (!live()) return; update(); options.setStatus(options.errorMessage(error, '无法保存模型服务密钥。'), 'error'); }
  })(); });
  const actions = el('div', 'button-row');
  const ready = credentialReady(projection, channel.route);
  const refresh = el('button', 'secondary', '刷新模型列表'); refresh.type = 'button'; refresh.disabled = !ready; refresh.dataset['action'] = 'retry-model-list';
  refresh.addEventListener('click', () => void (async () => {
    refresh.disabled = true;
    const live = requestCheck(options, channel);
    try {
      const result = await options.api.refreshModelServiceModels({ route: option.route });
      if (!live()) return;
      options.render(result);
      const discovery = result.modelDiscovery;
      if (discovery?.status === 'failure') options.setStatus(discovery.reason, 'error');
      else if (discovery?.status === 'success') options.setStatus(`模型列表已刷新，共 ${discovery.modelCount} 个可用模型。`, 'success');
      else options.setStatus('无法获取模型列表。', 'error');
    }
    catch (error) { if (!live()) return; refresh.disabled = !ready; options.setStatus(options.errorMessage(error, '无法刷新模型列表。'), 'error'); }
  })());
  const remove = el('button', 'quiet', '移除密钥'); remove.type = 'button'; remove.disabled = !ready; remove.dataset['action'] = 'remove-model-service-credential';
  remove.addEventListener('click', () => void (async () => {
    remove.disabled = true;
    const live = requestCheck(options, channel);
    try { const next = await options.api.removeModelServiceCredential({ route: option.route }); if (!live()) return; options.render(next); options.setStatus('密钥已移除。', 'success'); }
    catch (error) { if (!live()) return; remove.disabled = !ready; options.setStatus(options.errorMessage(error, '无法移除模型服务密钥。'), 'error'); }
  })());
  actions.append(save, refresh, remove);
  form.append(...(technicalLayerVisible ? [nameLabel] : []), secretLabel, actions);
  const stored = el('span', undefined, ready ? '密钥已保存' : '需设置密钥');
  if (technicalLayerVisible) stored.append('；密钥只写入操作系统的安全存储，保存后不再显示。');
  stored.dataset['credentialState'] = option.connection?.credentialOperationState ?? 'missing';
  heading.append(' · ', stored);
  step.append(form);
  return step;
}

/** What to do first when no model is chosen yet: only a control the editor can use now is named, in the order the page's own steps unlock. */
function noModelSentence(projection: ModelServiceSettingsProjection, channel: ModelServiceChannelProjection): string {
  if (channel.route === null || !projection.routeChoice.routes.some((option) => option.route === channel.route)) return '尚未选择模型。这个渠道暂时还不能使用，请先在上面的「1. 渠道」里选择其他渠道。';
  if (!credentialReady(projection, channel.route)) return '尚未选择模型。请先在上面的「2. 填写密钥并获取模型」里保存这个渠道的密钥，再选择模型并点击「使用这个模型」。';
  if (channel.models.filter(bothEligible).length === 0) return '尚未选择模型。模型列表还没有取到，请先点击上面的「刷新模型列表」，取到后选择模型并点击「使用这个模型」。';
  return '尚未选择模型，请在上方选择模型并点击「使用这个模型」。';
}

/** The standing ordinary explanation belongs between the main action and the optional choice. */
export function modelServiceSummary(projection: ModelServiceSettingsProjection, channel: ModelServiceChannelProjection): HTMLElement {
  const main = projection.modelRoles.find(role => role.roleId === 'foreground-pro');
  const flash = projection.modelRoles.find(role => role.roleId === 'foreground-flash');
  const name = (role: typeof main): string => role?.binding == null ? '尚未选择' : `${role.binding.providerLabel} / ${modelLabelWords(role.binding)}`;
  // A chosen lighter model that cannot send keeps its tasks: nothing is sent for them, and the main model does not take them (#1887).
  const lost = flash !== undefined && flash.source !== 'follows-foreground-pro' && flash.status !== 'available';
  const lighter = lost ? `对话、润色和 AI 助手选的是：${name(flash)}，现在不能使用，这些任务不会发送，也不会改用主要模型。`
    : flash?.source === 'flash-tier' ? `对话、润色和 AI 助手使用：${name(flash)}。` : '对话、润色和 AI 助手也使用同一个模型。';
  let text: string;
  if (main?.binding == null) text = noModelSentence(projection, channel);
  else if (main.status !== 'available') {
    const reason = main.statusDetail?.split('。')[0];
    text = `${name(main)} · ${main.statusLabel}：${reason ?? (main.status === 'setup-required' ? '请保存这个渠道的密钥，或选择其他模型' : main.status === 'needs-attention' ? '请重新保存这个渠道的密钥，或选择其他模型' : '系统的安全存储暂不可用，请先恢复本机安全存储后重试')}。`;
  } else text = `AI7 当前使用：${name(main)}；${lighter}`;
  if (lost && main?.status !== 'available') text += ` ${lighter}`;
  if (lost) text += ` ${flash.statusDetail === null || flash.statusDetail === undefined ? '请保存对应渠道的密钥，或重新选择较轻的模型' : `${flash.statusDetail.split('。')[0]}。请重新选择较轻的模型`}；想改用主要模型，请点「不单独选择」。`;
  const line = el('p', main?.status === 'available' && !lost ? 'field-note' : 'attention-note', text);
  line.dataset['modelSummary'] = 'true'; return line;
}

function modelStep(projection: ModelServiceSettingsProjection, channel: ModelServiceChannelProjection, options: ModelServiceFlowOptions): HTMLElement {
  const step = el('div', 'model-service-flow-step');
  step.dataset['flowStep'] = 'model';
  step.append(el('h4', undefined, '3. AI7 使用的模型'));
  const ready = credentialReady(projection, channel.route);
  const offered = channel.models.filter(bothEligible);
  const pro = projection.modelRoles.find(role => role.roleId === 'foreground-pro');
  const current = pro?.binding == null ? null : { route: pro.binding.providerId, modelId: pro.binding.modelId };
  const preferred = options.modelId || (current?.route === channel.route ? current.modelId : null);
  const group = el('fieldset', 'model-service-flow-models');
  let favourites = options.favourites ?? {};
  let savingFavourite = false;
  let repaintCatalogue = (): void => undefined;
  const filterLabel = el('label', 'model-service-filter', '筛选模型');
  const filter = el('input'); filter.type = 'search'; filter.setAttribute('aria-label', '筛选模型');
  filter.value = options.filter ?? '';
  filter.addEventListener('input', () => { options.chooseFilter?.(filter.value); repaintCatalogue(); });
  filterLabel.append(filter);
  const legend = el('legend', undefined, '选择要使用的模型');
  if (offered.length === 0) legend.append(` · ${ready ? '正在获取模型列表' : '保存密钥后获取模型'}`);
  group.append(legend);
  let checked: ModelServiceChannelModelProjection | null = null;
  let selectedRadioModel: ModelServiceChannelModelProjection | null = null;
  let testing = false;
  const feedback = el('div', 'model-service-flow-feedback');
  const test = el('button', 'secondary', '用公开消息测试连接');
  test.type = 'button';
  test.dataset['action'] = 'test-flow-connection';
  const testFast = el('button', 'secondary', '测试较轻模型的连接'); testFast.type = 'button'; testFast.dataset['action'] = 'test-fast-flow-connection';
  const use = el('button', 'primary', USE_FOR_BOTH_ROLES_LABEL);
  use.type = 'button';
  use.dataset['action'] = 'use-model-for-both-roles';
  const customLabel = el('label', undefined, '手动输入模型 ID');
  const custom = el('input');
  custom.type = 'text'; custom.maxLength = 128; custom.dataset['customModelId'] = 'true';
  custom.disabled = !ready;
  customLabel.append(custom);
  const flashRole = projection.modelRoles.find(role => role.roleId === 'foreground-flash');
  const flashChosen = flashRole !== undefined && flashRole.source !== 'follows-foreground-pro';
  const flashSelect = el('select'); flashSelect.setAttribute('aria-label', '较轻的模型'); flashSelect.dataset['flashModel'] = 'true'; flashSelect.disabled = !ready || offered.length === 0;
  for (const model of offered) { const option = el('option', undefined, modelLabelWords(model)); option.value = model.modelId; flashSelect.append(option); }
  const savedFlash = flashChosen && flashRole?.binding?.providerId === channel.route ? flashRole.binding.modelId : undefined;
  const recommendedFlash = channel.recommended?.flash.find(id => offered.some(model => model.modelId === id));
  flashSelect.value = options.flashModelId || savedFlash || recommendedFlash || offered[0]?.modelId || '';
  const flashCustom = el('input'); flashCustom.type = 'text'; flashCustom.maxLength = 128; flashCustom.disabled = !ready; flashCustom.dataset['customFlashModelId'] = 'true'; flashCustom.setAttribute('aria-label', '较轻模型的自定义名称');
  const flashCustomLabel = el('label', undefined, '手动输入较轻模型 ID'); flashCustomLabel.append(flashCustom);
  if (options.flashModelId && !offered.some(model => model.modelId === options.flashModelId)) flashCustom.value = options.flashModelId;
  const flashModel = (): ModelServiceChannelModelProjection | null => {
    const id = technicalLayerVisible && flashCustom.value.trim() ? flashCustom.value.trim() : flashSelect.value;
    return offered.find(model => model.modelId === id) ?? (id ? { modelId: id, modelLabel: id, family: '', main: 'eligible', fast: 'eligible', capabilities: { text: 'supported', stream: 'supported', functionTools: 'supported' } } : null);
  };
  const flashFeedback = el('p', 'field-note'); flashFeedback.dataset['flashConnectionTest'] = 'true';
  // 思考强度 lists the levels of the model the role would take, as the model service projects them (0.8.0 stage one): a typed
  // value is not offered, and a level never moves from one model to another.
  const effortSelects = new Map<'main' | 'fast', HTMLSelectElement>();
  const effortNotes = new Map<'main' | 'fast', HTMLElement>();
  const effortChosen = new Map<'main' | 'fast', { modelId: string | undefined; effort: string }>();
  const effortStale = new Map<'main' | 'fast', boolean>();
  const savedEffort = (role: 'main' | 'fast', modelId: string | undefined): string => {
    const binding = role === 'fast' && !flashChosen ? undefined : projection.modelRoles.find(entry => entry.roleId === (role === 'main' ? 'foreground-pro' : 'foreground-flash'))?.binding;
    return binding != null && binding.providerId === channel.route && binding.modelId === modelId ? binding.reasoningEffort ?? MODEL_DEFAULT_EFFORT : MODEL_DEFAULT_EFFORT;
  };
  const effortLabels = (['main', 'fast'] as const).map((role) => {
    const label = role === 'main' ? '思考强度' : '较轻模型的思考强度';
    const wrapper = el('div', 'model-service-effort');
    const field = el('label', undefined, label);
    const select = el('select'); select.setAttribute('aria-label', label); select.disabled = !ready;
    select.dataset['reasoningEffort'] = role;
    const note = el('p', 'field-note model-service-effort-note');
    select.addEventListener('change', () => {
      const modelId = effortChosen.get(role)?.modelId;
      effortChosen.set(role, { modelId, effort: select.value });
      options.setEffortDraft?.(channel.channelId, role, modelId ?? '', select.value);
      paint();
    });
    effortSelects.set(role, select); effortNotes.set(role, note); field.append(select); wrapper.append(field, note);
    return wrapper;
  });
  const chosenEffort = (role: 'main' | 'fast' = 'main'): string => effortChosen.get(role)?.effort ?? MODEL_DEFAULT_EFFORT;
  const effortNote = el('p', 'field-note', EFFORT_APPLIES_NOTE);
  const tierButtons: Array<readonly ['main' | 'fast', HTMLButtonElement]> = [];
  const roleButtons: HTMLButtonElement[] = [];
  const paint = (): void => {
    for (const [role, select] of effortSelects) {
      const model = role === 'main' ? checked : flashModel();
      // Another model starts from its own saved or unsaved choice, else 模型默认: the previous model's level is not carried over.
      if (!effortChosen.has(role) || effortChosen.get(role)!.modelId !== model?.modelId) effortChosen.set(role, { modelId: model?.modelId,
        effort: options.effortDraft?.(channel.channelId, role, model?.modelId ?? '') ?? savedEffort(role, model?.modelId) });
      const runtime = channel.route === null || model === null ? undefined : modelServiceRuntimeBinding(channel.route, model.modelId, role);
      const choices = effortChoices(model?.supportedEfforts, chosenEffort(role), runtime?.route);
      paintEffortChoices(select, effortNotes.get(role)!, choices);
      effortStale.set(role, choices.stale);
    }
    // A level the model no longer offers is neither saved again nor sent in a test: the editor chooses first.
    const stale = (role: 'main' | 'fast'): boolean => effortStale.get(role) === true;
    test.disabled = testing || !ready || checked === null || stale('main');
    testFast.disabled = testing || !ready || flashModel() === null || stale('fast');
    const sameEffort = (pro?.binding?.reasoningEffort ?? MODEL_DEFAULT_EFFORT) === chosenEffort();
    use.disabled = !ready || checked === null || stale('main') || (current?.route === channel.route && current.modelId === checked.modelId && sameEffort);
    for (const [index, button] of roleButtons.entries()) button.disabled = !ready || (index === 0 ? checked : flashModel()) === null || stale(index === 0 ? 'main' : 'fast');
    for (const [tier, button] of tierButtons) button.disabled = !ready || stale(tier);
    const ownFlashTest = modelConnectionTest(projection, channel.route, flashModel()?.modelId);
    flashFeedback.textContent = ownFlashTest == null ? '' : technicalLayerVisible ? modelConnectionTestLabel(ownFlashTest) : ownFlashTest.outcome === 'passed' ? '较轻模型连接成功，可以使用。' : '较轻模型连接未通过，请检查密钥和所选模型后重试。';
    const own = modelConnectionTest(projection, channel.route, checked?.modelId);
    // Ordinary mode reads the test's outcome only (Issue #1431 item 96); the capability matrix and the test's technical scope are developer words.
    const note = el('p', 'field-note', checked === null ? '' : technicalLayerVisible
      ? `${modelCapabilityLabel(checked).replace(/。$/u, '')}；${modelConnectionTestLabel(own).replace(/。$/u, '')}${own === null ? '。' : '；测试仅核验缓冲文本，不核验工具或流式。'}`
      : own === null ? '' : own.outcome === 'passed' ? '连接成功，可以使用。' : '连接失败，请检查密钥和所选模型后重试。');
    if (own !== null) note.dataset['connectionTestOutcome'] = own.outcome;
    feedback.replaceChildren(...(checked === null ? [] : [note, ...modelConnectionTestDisclosure(own)]));
    repaintCatalogue();
  };
  const modelSelect = el('select');
  modelSelect.setAttribute('aria-label', 'AI7 使用的模型'); modelSelect.dataset['showOptionGroups'] = 'true';
  modelSelect.disabled = !ready || offered.length === 0;
  flashSelect.addEventListener('change', () => { flashCustom.value = ''; options.chooseFlashModel?.(flashSelect.value); paint(); });
  flashCustom.addEventListener('input', () => { options.chooseFlashModel?.(flashCustom.value); paint(); });
  const rows = el('div', 'model-service-catalogue');
  const entries: { model: ModelServiceChannelModelProjection; row: HTMLElement; radio: HTMLInputElement; favourite: HTMLButtonElement }[] = [];
  const favouriteButton = (modelId: () => string | undefined): HTMLButtonElement => {
    const button = el('button', 'quiet', '☆ 收藏'); button.type = 'button';
    button.addEventListener('click', () => void (async () => {
      const id = modelId();
      if (id === undefined || savingFavourite || !options.toggleFavourite) return;
      savingFavourite = true; repaintCatalogue();
      const live = requestCheck(options, channel);
      try { favourites = await options.toggleFavourite(channel.channelId, id); }
      catch (error) { if (live()) options.setStatus(options.errorMessage(error, '无法保存模型收藏。'), 'error'); }
      finally { savingFavourite = false; repaintCatalogue(); }
    })());
    return button;
  };
  const selectedFavourite = favouriteButton(() => checked?.modelId);
  for (const model of offered) {
    const label = el('label', 'model-service-flow-choice');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = 'model-service-flow-model';
    radio.value = model.modelId;
    radio.disabled = !ready;
    radio.dataset['modelChoice'] = model.modelId;
    const inUse = current?.route === channel.route && current.modelId === model.modelId;
    if (ready && (checked === null || preferred === model.modelId)) { radio.checked = true; checked = model; selectedRadioModel = model; }
    radio.addEventListener('change', () => { checked = model; selectedRadioModel = model; custom.value = ''; options.chooseModel?.(model.modelId); paint(); });
    label.append(radio, ` ${modelLabelWords(model)}${inUse ? ' · 当前使用中' : !ready ? ' · 需先保存密钥' : ''}`);
    const row = el('div', 'model-service-catalogue-row');
    const favourite = favouriteButton(() => model.modelId);
    row.append(label, favourite);
    entries.push({ model, row, radio, favourite });
    if (technicalLayerVisible) rows.append(row);
  }
  if (!technicalLayerVisible) {
    modelSelect.value = checked?.modelId ?? '';
    modelSelect.addEventListener('change', () => {
      checked = offered.find((model) => model.modelId === modelSelect.value) ?? null;
      selectedRadioModel = checked;
      custom.value = '';
      options.chooseModel?.(modelSelect.value);
      paint();
    });
    group.append(modelSelect, selectedFavourite);
  }
  if (technicalLayerVisible) group.append(rows);
  const matchCount = el('p', 'field-note'); matchCount.setAttribute('aria-live', 'polite');
  const paintFavourite = (button: HTMLButtonElement, modelId: string | undefined): void => {
    const active = modelId !== undefined && (favourites[channel.channelId] ?? []).includes(modelId);
    button.textContent = active ? '★ 已收藏' : '☆ 收藏';
    button.setAttribute('aria-pressed', String(active));
    const named = modelId === undefined ? undefined : channel.models.find((model) => model.modelId === modelId);
    button.setAttribute('aria-label', `${active ? '取消收藏' : '收藏'} ${named === undefined ? technicalWords(modelId ?? '模型', '模型') : modelLabelWords(named)}`);
    button.dataset['favoriteModel'] = modelId ?? '';
    button.disabled = savingFavourite || modelId === undefined;
  };
  repaintCatalogue = (): void => {
    const query = filter.value.trim().toLocaleLowerCase();
    const matches = (model: ModelServiceChannelModelProjection): boolean =>
      `${model.modelId} ${model.modelLabel} ${modelLabelWords(model)}`.toLocaleLowerCase().includes(query);
    const starred = favourites[channel.channelId] ?? [];
    const category = (id: string): number => channel.recommended?.pro.includes(id) ? 0 : channel.recommended?.flash.includes(id) ? 1 : 2;
    const sorted = [...entries].sort((a, b) => category(a.model.modelId) - category(b.model.modelId) || Number(starred.includes(b.model.modelId)) - Number(starred.includes(a.model.modelId)));
    if (technicalLayerVisible) rows.replaceChildren();
    let previousCategory = -1;
    const choices: (HTMLOptionElement | HTMLOptGroupElement)[] = [];
    const recommended = new Set<string>();
    if (!technicalLayerVisible) for (const [tier, label] of [['pro', '推荐 · 主要模型'], ['flash', '推荐 · 较轻模型']] as const) {
      const group = el('optgroup'); group.label = label;
      for (const id of channel.recommended?.[tier] ?? []) {
        const model = offered.find(model => model.modelId === id);
        if (!model || (!matches(model) && id !== checked?.modelId)) continue;
        const option = el('option', undefined, `${starred.includes(id) ? '★ ' : ''}${modelLabelWords(model)}${!matches(model) ? ' · 已选（不匹配筛选）' : ''}`); option.value = id; group.append(option); recommended.add(id);
      }
      if (group.children.length > 0) choices.push(group);
    }
    // After a recommended group the rest needs a heading of its own, as developer mode has; a channel that names none keeps a plain list.
    const otherGroup = el('optgroup'); otherGroup.label = '其他模型';
    const otherOptions: HTMLOptionElement[] = [];
    for (const { model, row, favourite } of sorted) {
      row.hidden = !matches(model);
      paintFavourite(favourite, model.modelId);
      if (technicalLayerVisible) {
        const group = category(model.modelId);
        if (matches(model) && group !== previousCategory) {
          rows.append(el('h5', undefined, group === 0 ? '推荐 · 主要模型' : group === 1 ? '推荐 · 较轻模型' : '其他模型')); previousCategory = group;
        }
        rows.append(row);
      }
      else if (!recommended.has(model.modelId) && (matches(model) || model.modelId === checked?.modelId)) {
        const option = el('option', undefined, `${starred.includes(model.modelId) ? '★ ' : ''}${modelLabelWords(model)}${!matches(model) ? ' · 已选（不匹配筛选）' : ''}`);
        option.value = model.modelId; otherOptions.push(option);
      }
    }
    if (recommended.size > 0) { otherGroup.append(...otherOptions); if (otherOptions.length > 0) choices.push(otherGroup); }
    else choices.push(...otherOptions);
    if (!technicalLayerVisible) { modelSelect.replaceChildren(...choices); modelSelect.value = checked?.modelId ?? ''; }
    paintFavourite(selectedFavourite, checked?.modelId);
    matchCount.textContent = `匹配 ${offered.filter(matches).length} / ${offered.length} 个模型${checked === null ? '' : `；已选：${modelLabelWords(checked)}`}`;
  };
  const chooseCustom = (): void => {
    const modelId = custom.value.trim();
    checked = modelId.length === 0 ? selectedRadioModel : { modelId, modelLabel: modelId, family: '', main: 'eligible', fast: 'eligible', capabilities: { text: 'supported', stream: 'supported', functionTools: 'supported' } };
    options.chooseModel?.(checked?.modelId ?? '');
    for (const radio of Array.from(group.querySelectorAll<HTMLInputElement>('input[data-model-choice]'))) radio.checked = modelId.length === 0 && radio.value === selectedRadioModel?.modelId;
    modelSelect.value = modelId.length === 0 ? selectedRadioModel?.modelId ?? '' : '';
    paint();
  };
  custom.addEventListener('input', chooseCustom);
  if (ready && options.modelId && !offered.some((model) => model.modelId === options.modelId)) {
    custom.value = options.modelId; chooseCustom();
  }
  for (const [role, label, select] of [
    ['main', '用于主要任务', options.api.selectProModel],
    ['fast', '用于较轻的任务', options.api.selectFlashModel],
  ] as const) {
    const button = el('button', 'secondary', label); button.type = 'button'; button.dataset['action'] = `select-${role}-role-model`;
    button.addEventListener('click', () => void (async () => {
      const model = role === 'main' ? checked : flashModel();
      if (model === null || channel.route === null) return;
      button.disabled = true;
      const live = requestCheck(options, channel);
      try { const next = await select({ route: channel.route, modelId: model.modelId, reasoningEffort: chosenEffort(role) }); options.setEffortDraft?.(channel.channelId, role, model.modelId, undefined); if (!live()) return; options.render(next); options.setStatus(`${role === 'main' ? 'AI7' : '对话、润色和 AI 助手'}将使用 ${modelLabelWords(model)}。`, 'success'); }
      catch (error) { if (!live()) return; paint(); options.setStatus(options.errorMessage(error, '无法保存模型选择。'), 'error'); }
    })());
    roleButtons.push(button);
  }
  for (const [role, testButton] of [['main', test], ['fast', testFast]] as const) testButton.addEventListener('click', () => void (async () => {
    const model = role === 'main' ? checked : flashModel();
    if (testing || model === null || channel.route === null) return;
    testing = true;
    test.disabled = testFast.disabled = true;
    const live = requestCheck(options, channel);
    options.setStatus('正在测试连接…', 'busy');
    try {
      const next = await options.api.testModelServiceConnection({ route: channel.route, modelId: model.modelId, reasoningEffort: chosenEffort(role) });
      if (!live()) return;
      // The tested model's own result: the route's newest may be the other role's, tested meanwhile.
      const status = modelConnectionTestFeedback(modelConnectionTest(next, channel.route, model.modelId), channel.channelLabel, modelLabelWords(model));
      options.render(next);
      options.setStatus(status.message, status.tone);
    } catch (error) { if (live()) options.setStatus(options.errorMessage(error, '连接测试没有完成；不会自动重试。'), 'error'); }
    finally { testing = false; paint(); }
  })());
  use.addEventListener('click', () => void (async () => {
    if (checked === null || channel.route === null) return;
    use.disabled = true;
    const live = requestCheck(options, channel);
    options.setStatus('正在保存模型…', 'busy');
    try {
      const next = await options.api.selectProModel({ route: channel.route, modelId: checked.modelId, reasoningEffort: chosenEffort() });
      options.setEffortDraft?.(channel.channelId, 'main', checked.modelId, undefined);
      if (!live()) return;
      options.render(next);
      options.setStatus(`AI7 的主要任务将使用 ${channel.channelLabel} / ${modelLabelWords(checked)}。已在进行的任务不受影响。`, 'success');
    } catch (error) { if (!live()) return; use.disabled = false; options.setStatus(options.errorMessage(error, '无法保存模型选择。'), 'error'); }
  })());
  if (checked !== null) options.chooseModel?.(checked.modelId);
  const actions = el('div', 'button-row');
  actions.append(use);
  const optional = el('section', 'model-service-optional');
  optional.append(el('h4', undefined, '可选：为较轻的任务另选一个模型'), el('p', 'field-note', '对话、润色和 AI 助手可以使用较轻的模型。'), flashSelect, ...(technicalLayerVisible ? [flashCustomLabel] : []), effortLabels[1]!, roleButtons[1]!, ...(flashChosen ? [testFast, flashFeedback] : []));
  const clear = el('button', 'quiet', '不单独选择'); clear.type = 'button'; clear.dataset['action'] = 'clear-flash-model';
  clear.disabled = !flashChosen;
  clear.addEventListener('click', () => void (async () => {
    clear.disabled = true;
    const live = requestCheck(options, channel);
    // The unsaved lighter choice dropped is the one of the channel the press was made on, whichever channel the page shows by now.
    try { const next = await options.api.clearFlashModel(); options.setEffortDraft?.(channel.channelId, 'fast', flashModel()?.modelId ?? '', undefined); options.chooseFlashModel?.('', channel.channelId); if (!live()) return; options.render(next); document.querySelector<HTMLSelectElement>('select[data-flash-model]')?.focus(); options.setStatus('对话、润色和 AI 助手将使用主要模型。', 'success'); }
    catch (error) { if (!live()) return; clear.disabled = false; options.setStatus(options.errorMessage(error, '无法保存模型选择。'), 'error'); }
  })());
  optional.append(clear);
  if (technicalLayerVisible) {
    actions.append(test, roleButtons[0]!);
    for (const [roleId, label, tier] of [['underlying-pro', '用于底层 Pro（学习归纳）', 'main'], ['underlying-flash', '用于底层 Flash（转换与整理）', 'fast']] as const) {
      const button = el('button', 'secondary', label);
      button.type = 'button';
      button.dataset['action'] = 'select-' + roleId;
      tierButtons.push([tier, button]);
      button.addEventListener('click', () => void (async () => {
        const model = tier === 'main' ? checked : flashModel();
        if (model === null || channel.route === null) return;
        button.disabled = true;
        const live = requestCheck(options, channel);
        try {
          const next = await options.api.selectUnderlyingModel({ roleId, route: channel.route, modelId: model.modelId, reasoningEffort: chosenEffort(tier) });
          if (!live()) return;
          options.render(next);
          options.setStatus(label + '：' + modelLabelWords(model), 'success');
        } catch (error) { if (live()) options.setStatus(options.errorMessage(error, '无法保存角色模型。'), 'error'); }
        finally { paint(); }
      })());
      const role = projection.modelRoles.find(entry => entry.roleId === roleId);
      const target = tier === 'main' ? actions : optional;
      const current = role?.binding;
      const summary = el('p', 'field-note', `${role?.roleLabel ?? label}：${current ? current.providerLabel + ' / ' + modelLabelWords(current) : '尚未设置'} · ${effortValueLabel(current?.reasoningEffort)}`);
      const inherit = el('button', 'quiet', tier === 'main' ? '跟随前台 Pro' : '恢复底层 Flash 默认模型');
      inherit.type = 'button';
      inherit.dataset['action'] = 'inherit-' + roleId;
      inherit.addEventListener('click', () => void (async () => {
        inherit.disabled = true;
        const live = requestCheck(options, channel);
        try { const next = await options.api.selectUnderlyingModel({ roleId, inherit: true }); if (live()) options.render(next); }
        catch (error) { if (live()) options.setStatus(options.errorMessage(error, '无法恢复角色默认模型。'), 'error'); }
        finally { inherit.disabled = false; }
      })());
      target.append(summary, button, inherit);
    }
  }
  paint();
  // A manual model ID is the developer layer's (Issue #1431 item 97); ordinary settings choose from the searchable catalogue.
  step.append(filterLabel, group, matchCount, ...(technicalLayerVisible ? [customLabel] : []), effortLabels[0]!, effortNote, actions, modelServiceSummary(projection, channel), optional);
  const testStep = el('div', 'model-service-flow-test');
  if (!technicalLayerVisible) testStep.append(el('h4', undefined, '4. 测试连接'), test);
  testStep.append(feedback, el('p', 'field-note', technicalLayerVisible ? MODEL_CONNECTION_TEST_NOTE : '只发送一条测试消息，不含图书文字。'));
  step.append(testStep);
  const others = channel.models.filter((model) => !bothEligible(model));
  if (technicalLayerVisible && others.length > 0) {
    const details = el('details', 'model-service-flow-ineligible');
    details.append(el('summary', undefined, `不可在此选择的模型（${others.length}）`));
    const list = el('ul');
    for (const model of others) {
      const item = el('li', undefined, `${modelLabelWords(model)} · ${modelRolesLabel(model)}`);
      item.dataset['modelDisposition'] = model.main;
      list.append(item);
    }
    details.append(list);
    step.append(details);
  }
  return step;
}

/** The flow's section, painted from the settings projection; a channel change repaints its own steps only. */
export function modelServiceFlow(projection: ModelServiceSettingsProjection, options: ModelServiceFlowOptions): HTMLElement {
  const section = el('section', 'review-section model-service-flow');
  section.dataset['modelServiceFlow'] = 'true';
  section.dataset['modelServiceMode'] = technicalLayerVisible ? 'developer' : 'ordinary';
  section.setAttribute('aria-label', '选择模型');
  if (technicalLayerVisible) section.append(el('h3', undefined, '选择模型'), el('p', 'field-note', `选择主模型和可选的较轻模型；${MODEL_SERVICE_ROUTE_EFFECT_LABEL}`));
  const channels = el('fieldset', 'model-service-flow-channels');
  channels.append(el('legend', undefined, '1. 渠道'));
  const steps = el('div');
  let channelId = initialChannel(projection, options.channel);
  const paint = (): void => {
    const channel = projection.channels.find((candidate) => candidate.channelId === channelId)!;
    options.chooseChannel(channelId);
    section.dataset['flowChannel'] = channelId;
    const credential = credentialStep(projection, channel, options);
    const models = modelStep(projection, channel, options);
    const test = models.querySelector('[data-action="test-flow-connection"]');
    if (technicalLayerVisible && test !== null) credential.querySelector('.button-row')?.append(test);
    steps.replaceChildren(credential, models);
  };
  const order: readonly ModelServiceChannelId[] = ['opencode-go', 'deepseek-open-platform', 'openai-platform', 'anthropic-claude', 'google-gemini', 'opencode-zen'];
  const channelSelect = el('select');
  channelSelect.setAttribute('aria-label', '渠道');
  for (const channel of [...projection.channels].sort((a, b) => order.indexOf(a.channelId) - order.indexOf(b.channelId))) {
    const label = el('label', 'model-service-flow-choice');
    label.dataset['modelChannel'] = channel.channelId;
    label.dataset['channelCredential'] = channel.route === null ? 'none' : credentialReady(projection, channel.route) ? 'ready' : 'required';
    const radio = el('input');
    radio.type = 'radio';
    radio.name = 'model-service-flow-channel';
    radio.value = channel.channelId;
    radio.checked = channel.channelId === channelId;
    radio.addEventListener('change', () => selectChannel(channel.channelId));
    const offered = channel.models.filter(bothEligible).length;
    label.append(radio, ` ${channel.channelLabel} · ${offered === 0 ? '暂无可选模型' : channel.route !== null && credentialReady(projection, channel.route) ? '密钥已保存' : '需设置密钥'}`);
    if (technicalLayerVisible) channels.append(label);
    else {
      const option = el('option', undefined, channel.channelLabel);
      option.value = channel.channelId;
      channelSelect.append(option);
    }
  }
  if (!technicalLayerVisible) {
    channelSelect.value = channelId;
    channelSelect.addEventListener('change', () => selectChannel(channelSelect.value as ModelServiceChannelId));
    channels.append(channelSelect);
  }
  function selectChannel(selected: ModelServiceChannelId): void {
    channelId = selected;
    paint(); // Records the channel before building any credential or model controls.
  }
  paint();
  section.append(channels, steps);
  return section;
}
