import type { ModelServiceSettingsProjection, RendererApi, SearchBackendCandidateProjection, SearchBackendProbeProjection, SearchCandidateProbeOutcome } from '../shared/protocol.js';
import { technicalLayerVisible, technicalWords } from './technical-layer.js';

/**
 * 设置 › 模型服务 › 联网检索 (Issue #883): the shipped backends in rank order with 选择后端 and 测试检索, and (Issue #1055) the
 * declared direct-search candidate disclosed as 未实测, never selectable, with one explicit 测试连接; and (Issue #1226) at most one
 * 备用来源 among the ranked backends whose key is saved, never the default, clearable. Every probe result lives
 * only in this section's DOM: a repaint, leaving 设置 or restarting AI7 clears it, and nothing is stored.
 */
export type SearchBackendSettingsApi = Pick<RendererApi, 'selectSearchBackend' | 'probeSearchBackend' | 'saveSearchBackendCredential' | 'removeSearchBackendCredential'>;

export interface SearchBackendSettingsOptions {
  readonly api: SearchBackendSettingsApi;
  render(next: ModelServiceSettingsProjection): void;
  setStatus(message: string, tone?: 'busy' | 'success' | 'error'): void;
  errorMessage(error: unknown, fallback: string): string;
}

export const SEARCH_CANDIDATE_PROBE_LABEL = '测试连接';
export const SEARCH_FALLBACK_NOTE = '设置备用来源后，连接或服务出错、限流时最多重试一次再切换；博查明确返回余额或套餐额度不足时，直接切换一次，其他认证错误不会切换；备用只能选一个，须已保存密钥且不同于默认来源，未实测候选不可选；模型自带搜索不切换，始终使用选定后端时按此规则切换。';
export const SEARCH_CANDIDATE_OUTCOME_LABELS: Readonly<Record<SearchCandidateProbeOutcome, string>> = Object.freeze({
  succeeded: '连接成功',
  'succeeded-empty': '连接成功 · 没有结果',
  'malformed-response': '响应不是文档所述的格式',
  'http-rejected': '服务拒绝了请求',
  'transport-interrupted': '传输中断',
  'transport-unknown': '传输结果未知',
});

/** The default rule of ADR 0110 in the editor's words: said once, above the services, in both layers. */
export const SEARCH_RULE_NOTE = '原本不联网的任务仍然不联网。获准联网的任务，搜索和读网页分别判断：模型自带哪一项，就用自带的那一项；没有自带搜索时用已保存密钥的检索服务，没有自带读网页时由本机打开网页。自带的搜索或读网页出错时重试一次，仍不成功会标明「未能联网核实」，由你决定是否改用，不会自动切换。';
export const SEARCH_OVERRIDE_NOTE = '默认关闭。打开后，搜索一律使用选定的检索服务；读网页不受影响。';
export const SEARCH_FALLBACK_ORDINARY_NOTE = '可设一个备用来源：所用的检索服务出错时接替它，不接替模型自带的搜索。';

const STANDING_WORDS = { verified: '（已实测）', untested: '（未实测）' } as const;

/**
 * Where a new task's search and page reading would come from, each said apart: the editor's forced service, the selected
 * model's own ability as the service states it for that exact model, or the saved service a model without its own search
 * falls to. Without that statement nothing is said about the model, and never that it has no ability.
 */
export function effectiveSearchSourceLine(projection: ModelServiceSettingsProjection): string {
  const { backends, selectedBackendId, alwaysUseSelectedBackend, nativeWeb } = projection.searchBackends;
  const ready = backends.filter((backend) => backend.connection.credentialOperationState === 'ready');
  const chosen = ready.find((backend) => backend.backendId === selectedBackendId);
  const saved = chosen ?? ready[0];
  // A service the editor insisted on has no substitute (ADR 0110 §2), and it replaces the search only, never the reading.
  const search = alwaysUseSelectedBackend === true
    ? chosen === undefined
      ? `搜索暂不可用 · 你指定的检索服务还没有保存密钥，${technicalWords('请在 设置 › 联网检索 保存这个后端的密钥，或关闭这一选项', '请为它保存密钥，或关闭「总是使用选定的检索服务」')}`
      : `搜索按你的指定用 ${chosen.name}`
    : nativeWeb !== undefined && nativeWeb.search !== 'none' ? `搜索用所选模型自带的${STANDING_WORDS[nativeWeb.search]}`
    : `${nativeWeb === undefined ? '' : '所选模型没有自带搜索，'}${saved === undefined
      ? `搜索暂不可用 · ${technicalWords('请在 设置 › 联网检索 保存一个后端密钥', '请在下面的检索服务里，为其中一个保存密钥')}` : `搜索用 ${saved.name}`}`;
  const read = nativeWeb === undefined ? null : nativeWeb.read === 'none' ? '读网页由本机打开' : `读网页用所选模型自带的${STANDING_WORDS[nativeWeb.read]}`;
  return `当前生效来源：${read === null ? search : `${search}；${read}`}`;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (tag === 'button') node.className = `${node.className} btn`.trim();
  return node;
}

function button(label: string, className: 'primary' | 'secondary' | 'quiet', action: () => void | Promise<void>): HTMLButtonElement {
  const node = element('button', className, label);
  node.type = 'button';
  node.addEventListener('click', () => void action());
  return node;
}

/** At most three bounded titles with their public URLs, as links that open outside AI7. */
function resultList(result: SearchBackendProbeProjection): HTMLElement {
  const list = element('ul');
  for (const hit of result.results.slice(0, 3)) {
    const item = element('li');
    const link = element('a', undefined, hit.title);
    link.href = hit.url; link.target = '_blank'; link.rel = 'noopener noreferrer';
    if (technicalLayerVisible) link.append(` · ${hit.url}`);
    item.append(link); list.append(item);
  }
  return list;
}

/** One candidate connection test's sanitized outcome, qualified by the exact endpoint, protocol and configuration digest. */
export function candidateProbeLines(result: SearchBackendProbeProjection): string[] {
  const candidate = result.candidate;
  if (candidate === undefined) return [];
  const outcome = SEARCH_CANDIDATE_OUTCOME_LABELS[candidate.outcome] + (candidate.outcome === 'http-rejected' && candidate.httpStatus !== null ? `（HTTP ${candidate.httpStatus}）` : '');
  if (!technicalLayerVisible) return [outcome];
  if (candidate.protocol !== 'deepseek-direct-search') return [`${outcome} · 延迟 ${result.latencyMs} ms · 结果数 ${result.resultCount}`];
  return [`${outcome} · 延迟 ${result.latencyMs} ms · 结果数 ${result.resultCount}`,
    `只说明这一次请求：${candidate.endpoint} · ${candidate.protocol} · 配置摘要 ${candidate.configurationDigest.slice(0, 12)}`];
}

function candidateCard(candidate: SearchBackendCandidateProjection, options: SearchBackendSettingsOptions, keyed: boolean): HTMLElement {
  const card = element('article', 'model-role-card');
  card.dataset['searchCandidate'] = candidate.candidateId;
  card.dataset['measurement'] = candidate.measurement;
  card.append(element('h4', undefined, `${candidate.name} · 未实测`));
  const price = `单价 ${candidate.price} · 不可选择`;
  const disclosure = candidate.disclosure.map((line) => (technicalLayerVisible ? line : line.replace(/（\/[^）]+）/gu, '')).replace(/。$/u, '')).join('；');
  card.append(element('p', 'field-note', !technicalLayerVisible || disclosure === '' ? price : `${price}；${disclosure}。`));
  if (technicalLayerVisible) card.append(element('p', 'field-note search-candidate-technical', `接口 ${candidate.endpoint} · 协议 ${candidate.protocol} · 配置摘要 ${candidate.configurationDigest}`));
  const output = element('div');
  output.dataset['searchCandidateProbe'] = candidate.candidateId;
  const probe = button(SEARCH_CANDIDATE_PROBE_LABEL, 'quiet', async () => {
    probe.disabled = true;
    try {
      const result = await options.api.probeSearchBackend({ backendId: candidate.backendId, candidateId: candidate.candidateId });
      output.replaceChildren(...candidateProbeLines(result).map((line) => element('p', undefined, line)), resultList(result));
    } catch (error) { output.replaceChildren(element('p', 'attention-note', options.errorMessage(error, '连接测试未完成。'))); }
    finally { probe.disabled = !keyed; }
  });
  probe.dataset['action'] = 'probe-search-candidate';
  probe.disabled = !keyed;
  const actions = element('div', 'button-row');
  actions.append(probe);
  card.append(actions, output);
  return card;
}

export function renderSearchBackendSettings(projection: ModelServiceSettingsProjection, options: SearchBackendSettingsOptions): HTMLElement {
  const { api, render, setStatus, errorMessage } = options;
  const section = element('section', 'review-section');
  section.setAttribute('aria-label', '联网检索');
  section.dataset['searchBackends'] = 'true';
  const heading = element('h3', undefined, '联网检索');
  heading.tabIndex = -1;
  const rule = element('p', 'field-note', SEARCH_RULE_NOTE);
  rule.dataset['searchRule'] = 'true';
  const source = element('p', 'field-note', `${effectiveSearchSourceLine(projection)}；${technicalLayerVisible ? `已开始的任务继续使用原来源；${SEARCH_FALLBACK_NOTE}` : SEARCH_FALLBACK_ORDINARY_NOTE}`);
  source.dataset['searchEffectiveSource'] = 'true';
  section.append(heading, rule, source);
  const { selectedBackendId, fallbackBackendId } = projection.searchBackends;
  const override = element('input'); override.type = 'checkbox'; override.checked = projection.searchBackends.alwaysUseSelectedBackend ?? false;
  override.dataset['action'] = 'always-use-selected-search-backend';
  const label = element('label', 'field-note'); label.append(override, element('span', undefined, technicalWords('总是使用联网检索里选定的后端', '总是使用选定的检索服务')));
  override.addEventListener('change', async () => {
    override.disabled = true;
    try { render(await api.selectSearchBackend({ backendId: selectedBackendId, alwaysUseSelectedBackend: override.checked })); setStatus('联网检索来源偏好已保存。', 'success'); }
    catch (error) { override.checked = projection.searchBackends.alwaysUseSelectedBackend ?? false; setStatus(errorMessage(error, '无法保存联网检索来源偏好。'), 'error'); }
    finally { override.disabled = false; }
  });
  section.append(label, element('p', 'field-note', SEARCH_OVERRIDE_NOTE));

  const saveFallback = (backendId: string | null, done: string): void => void (async () => {
    try { render(await api.selectSearchBackend({ backendId, role: 'fallback' })); setStatus(done, 'success'); }
    catch (error) { setStatus(errorMessage(error, '无法保存备用来源。'), 'error'); }
  })();
  for (const backend of projection.searchBackends.backends) {
    const keyed = backend.connection.credentialOperationState === 'ready';
    const selected = keyed && backend.backendId === selectedBackendId;
    const card = element('article', 'model-role-card');
    card.dataset['searchBackend'] = backend.backendId;
    card.dataset['selected'] = String(selected);
    card.dataset['fallback'] = String(backend.backendId === fallbackBackendId);
    card.append(element('h4', undefined, `${backend.rank}. ${backend.name}${selected ? ' · 已选择' : ''}${backend.backendId === fallbackBackendId ? ' · 备用来源' : ''}`),
      element('p', 'field-note', `${keyed ? '密钥已保存，可测试当前连接' : '未配置密钥'}；${technicalLayerVisible
        ? `评测参考：延迟 p50 ${backend.p50Ms === null ? '未知' : `${backend.p50Ms} ms`} · 单价 ${backend.price} · 中文命中率 ${(backend.chineseHitRate * 100).toFixed(1)}% · 国际命中率 ${(backend.internationalHitRate * 100).toFixed(1)}%`
        : '可配置为检索来源或备用来源'}${!technicalLayerVisible || backend.note === null ? '' : `；${backend.note.replace(/。/gu, '；').replace(/；$/u, '。')}`}`));
    const actions = element('div', 'button-row');
    // Ordinary mode says 检索服务 for a backend (Issue #1431 item 101).
    const choose = button(technicalWords('选择后端', '选择检索服务'), 'quiet', () => void (async () => {
      try { render(await api.selectSearchBackend({ backendId: backend.backendId })); setStatus(technicalWords('联网检索后端已保存', '检索服务已保存'), 'success'); }
      catch (error) { setStatus(errorMessage(error, technicalWords('无法保存联网检索后端。', '无法保存检索服务。')), 'error'); }
    })());
    choose.disabled = selected || !keyed;
    const output = element('div');
    output.dataset['searchProbe'] = backend.backendId;
    const probe = button('测试检索', 'quiet', () => void (async () => {
      probe.disabled = true;
      try {
        const result = await api.probeSearchBackend({ backendId: backend.backendId });
        output.replaceChildren(element('p', undefined, `${result.reachable ? '可达' : '不可达'}${technicalLayerVisible ? ` · 延迟 ${result.latencyMs} ms · 结果数 ${result.resultCount}` : ''}${result.failure === null ? '' : ` · ${result.failure}`}`));
        output.append(resultList(result));
      } catch (error) { output.replaceChildren(element('p', 'attention-note', errorMessage(error, '测试检索未完成。'))); }
      finally { probe.disabled = !keyed; }
    })());
    probe.disabled = !keyed;
    const fallback = button(backend.backendId === fallbackBackendId ? '清除备用来源' : '设为备用来源', 'quiet', () => saveFallback(
      backend.backendId === fallbackBackendId ? null : backend.backendId, backend.backendId === fallbackBackendId ? '备用来源已清除' : '备用来源已保存'));
    fallback.dataset['action'] = backend.backendId === fallbackBackendId ? 'clear-search-fallback' : 'select-search-fallback';
    fallback.disabled = backend.backendId !== fallbackBackendId && (backend.backendId === selectedBackendId || !keyed);
    fallback.title = backend.backendId === selectedBackendId ? technicalWords('默认后端不能同时作为备用来源', '默认检索服务不能同时作为备用服务')
      : keyed ? '' : technicalWords('需先保存这个后端的密钥', '需先保存这个检索服务的密钥');
    actions.append(choose, probe, fallback);
    if (projection.launchPolicy.operationalScope === 'ordinary-production') {
      const secret = element('input'); secret.type = 'password'; secret.autocomplete = 'off';
      secret.setAttribute('aria-label', `${backend.name} 密钥`);
      const save = button('保存密钥', 'quiet', () => void (async () => {
        if (secret.value.trim().length === 0) return;
        const value = secret.value; secret.value = '';
        save.disabled = true;
        try { render(await api.saveSearchBackendCredential({ backendId: backend.backendId, secret: value })); setStatus('联网检索密钥已保存。', 'success'); }
        catch (error) { setStatus(errorMessage(error, '无法保存联网检索密钥。'), 'error'); }
      })());
      const remove = button('移除密钥', 'quiet', () => void (async () => {
        remove.disabled = true;
        try { render(await api.removeSearchBackendCredential({ backendId: backend.backendId })); setStatus('联网检索密钥已移除。', 'success'); }
        catch (error) { remove.disabled = !keyed; setStatus(errorMessage(error, '无法移除联网检索密钥。'), 'error'); }
      })());
      save.disabled = true; remove.disabled = !keyed;
      secret.addEventListener('input', () => { save.disabled = secret.value.trim().length === 0; });
      card.append(secret);
      actions.append(save, remove);
      const service = backend.backendId.slice('search-'.length);
      const source = projection.routeChoice.routes.find((route) => route.route.startsWith(`${service}-`))?.connection;
      if (source != null) {
        const reuse = button(`复用${source.connectionName}模型密钥`, 'secondary', async () => {
          reuse.disabled = true;
          try { render(await api.saveSearchBackendCredential({ backendId: backend.backendId, reuseModelCredential: true })); setStatus('模型渠道密钥已同步到联网检索。', 'success'); }
          catch (error) { reuse.disabled = source.credentialOperationState !== 'ready'; setStatus(errorMessage(error, '无法同步模型渠道密钥。'), 'error'); }
        });
        reuse.dataset['action'] = 'reuse-model-credential'; reuse.disabled = source.credentialOperationState !== 'ready';
        actions.append(reuse);
      }
    }
    card.append(actions, output); section.append(card);
  }
  if (projection.searchBackends.candidates.length > 0) {
    section.append(element('h4', undefined, '候选接口 · 未实测'));
    for (const candidate of projection.searchBackends.candidates) section.append(candidateCard(candidate, options,
      candidate.protocol === 'deepseek-direct-search'
        ? projection.searchBackends.backends.some((backend) => backend.backendId === candidate.backendId && backend.connection.credentialOperationState === 'ready') ||
          (projection.launchPolicy.providerProcessing?.searchConnectionTest?.credentialFallbackSlot !== undefined && projection.routeChoice.routes.some((route) => route.route === 'deepseek-open-platform' && route.connection?.credentialOperationState === 'ready'))
        : projection.routeChoice.routes.some((route) => route.route.startsWith(`${candidate.backendId.slice('search-'.length)}-`) && route.connection?.credentialOperationState === 'ready')));
  }
  return section;
}
