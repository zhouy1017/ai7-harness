import { renderReviewPreferenceGroups, type PreferenceLifecycleState } from './review-preference-groups.js';
import { rendererErrorCode, rendererErrorMessage } from './error-words.js';
import { technicalLayerVisible, technicalWords } from './technical-layer.js';
import { localInstantLabel } from './plan-preview-labels.js';
import type { EditorialLearningProjection, HouseReviewPreferenceProjection, LearningSignal, RecordLearningSupervisionInput, RendererApi } from '../shared/protocol.js';
import { learningChoiceLabel, REVIEW_PREFERENCES_NOTE } from './quality-learning-labels.js';
import { editorialPreferenceEditor, mountWordTrackedEditDetail, restorePreferenceDraft } from './quality-learning.js';
import { mountLearningManagement } from './learning-management.js';
import { DEFAULT_LEARNING_BUDGET } from './learning-management-labels.js';
import { editorialContentPanel } from './editorial-content.js';

/** A retired entry (Issue #1655) is never listed, so its history never reaches these labels. */
type ListedState = 'proposed' | 'active' | 'inactive' | 'frozen';

/** Both entrances use the same controls and current preference/memory owners (#1377). */
export async function mountReviewPreferences(root: HTMLElement, api: RendererApi,
  openSourceVersion: (bookId: string, sourceVersionId: string) => Promise<void>, openLearningMaterial?: (bookId: string, materialKey: string) => void): Promise<void> {
  root.append(editorialContentPanel(api, null));
  if (technicalLayerVisible) {
    const house = el('div', ''); root.append(house);
    renderHouseReviewPreference(house, await api.inspectHouseReviewPreference(), api);
  }
  // 自动学习 stands above the switch it depends on. The two sections share one learning record: each reads again after the other
  // changes it, the list tells 自动学习 the limits of an earlier candidate-only consent, and 自动学习 tells the list whether a
  // grant stands, so the earlier consent's panel never speaks for a state it no longer describes.
  const link: LearningSectionLink = { automatic: () => management.granted(), changed: () => management.refresh(), reload: () => {}, prior: () => null };
  const management = mountLearningManagement({ root, api, changed: () => link.reload(), prior: () => link.prior(), ...(openLearningMaterial ? { openMaterial: openLearningMaterial } : {}) });
  // 自动学习 loads second, so it opens with the earlier consent's limits; it loads even when the list below could not.
  try { await mountEditorialMemory(root, api, openSourceVersion, link); } finally { await management.load(); }
  if (management.granted()) link.reload();
}

/**
 * How the page's two learning sections keep one another current. 自动学习 supplies `automatic` and `changed`; the list sets
 * `reload` (read its records again) and `prior` (the limits of the candidate-only consent on the last switch entry, if any).
 */
export interface LearningSectionLink {
  automatic(): boolean;
  changed(): Promise<void>;
  reload: () => void;
  prior: () => import('../shared/protocol/learning.js').LearningCurationBudget | null;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = text;
  if (tag === 'button') node.className = `${node.className} btn`.trim();
  return node;
}

/** What the editor did, in the words of the decision itself (Issue #1082). */
const SIGNAL_KIND_LABELS: Readonly<Record<LearningSignal['kind'], string>> = {
  accepted: '接受', 'accepted-with-edit': '修改后接受', rejected: '拒绝并说明原因', 'review-finding-ignored': '忽略并说明',
  'proactive-reason': '学习询问原因',
  'word-tracked-edit': 'Word 文件修订', 'manual-edit-journal': '直接修改稿件',
};

/** A signal the opt-out default admitted is never shown as the editor's own 纳入 choice (ADR 0094 §3; the policy's rule 2). */
function signalStandingLabel(signal: EditorialLearningProjection['signals'][number]): string {
  if (signal.currentEligibility === 'superseded') return '已被后来的决定或原因取代';
  if (signal.currentEligibility === 'house' && signal.eligibility.decisionId === null) return '默认纳入本机学习';
  return learningChoiceLabel(signal.currentEligibility);
}

/** Explicit, reference-only memory management alongside the existing 本社审阅偏好. */
export async function mountEditorialMemory(root: HTMLElement, api: RendererApi,
  openSourceVersion: (bookId: string, sourceVersionId: string) => Promise<void>, link?: LearningSectionLink): Promise<void> {
  const section = el('section', '');
  section.dataset['editorialMemory'] = '';
  section.className = 'learning-materials';
  root.append(section);
  let page = await api.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 });
  let global = await api.inspectGlobalAgent();
  let house = technicalLayerVisible ? null : await api.inspectHouseReviewPreference();
  // The Book a new rule starts on (Issue #1410 item 28): the Book being worked on, else the only Book there is; otherwise 全社.
  const workingBookId = await (api.getBookWorkbenchRoute?.() ?? Promise.resolve(null)).then((route) => route?.bookId ?? null, () => null);
  const defaultBookId = (): string | null => global.books.some((book) => book.bookId === workingBookId) ? workingBookId
    : global.books.length === 1 ? global.books[0]!.bookId : null;
  let signalOffset = 0; let itemOffset = 0; let exclusionOffset = 0;
  let busy = false; let refreshFailed = false;
  const selected = new Map<string, EditorialLearningProjection['signals'][number]>();
  const status = el('p', ''); status.setAttribute('role', 'status');
  const lifecycleState: PreferenceLifecycleState = { confirmId: null, confirmSentence: '', confirmError: '', focusId: null, focusLabel: '', refusalLabel: '' };
  const named = (root: Element, name: string) => Array.from(root.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select')).find((node) => node.name === name);
  /** The Books a saved rule is used in, as the records just read say; a person's rule may reach none. */
  const usedIn = ({ scope, text, categoryId }: RecordLearningSupervisionInput): string => {
    if (scope.kind === 'book') return `，用于《${global.books.find(({ bookId }) => bookId === scope.bookId)?.title ?? '本书'}》`;
    if (scope.kind !== 'person') return '，用于本社所有的书';
    const books = global.items.findLast((item) => item.person?.role === scope.role && item.text === text && item.categoryId === categoryId)?.reach?.books ?? [];
    return books.length === 0 ? '，现在还没有用在任何书上' : `，用于${books.map((title) => `《${title}》`).join('、')}`;
  };
  /** `refused` runs after a refusal has been drawn: it puts back what the editor had written, which the redraw would drop. `saved` runs after a success has. */
  const run = (operation: () => Promise<EditorialLearningProjection>, message: string | (() => string) = '学习记录已更新。', deleteItemId?: string, refused?: () => void, saved?: () => void): void => {
    if (busy || refreshFailed || !section.isConnected) return;
    busy = true; paint();
    let changed = false; let completed = false;
    void operation().then(async (next) => {
      if (!section.isConnected) return;
      changed = true; page = next;
      [global, house] = await Promise.all([api.inspectGlobalAgent(), api.inspectHouseReviewPreference()]);
      if (!section.isConnected) return;
      lifecycleState.confirmId = null; lifecycleState.confirmError = '';
      selected.clear(); signalOffset = 0; itemOffset = 0; exclusionOffset = 0; status.textContent = typeof message === 'string' ? message : message(); completed = true;
      // 自动学习 has read the record again before this section draws, so both show the same state.
      await link?.changed().catch(() => {});
    })
      .catch(async (error: unknown) => {
        if (!section.isConnected) return;
        status.textContent = changed ? '记录已更新，请重新打开此页以读取最新状态。'
          : !technicalLayerVisible && rendererErrorCode(error) === 'LEARNING_SUPERVISION_INVALID'
            ? '无法更新学习记录，请重新查看。' : rendererErrorMessage(error, '无法更新学习记录，请重新查看。');
        if (!changed && deleteItemId === lifecycleState.confirmId) lifecycleState.confirmError = status.textContent;
        try {
          const next = await Promise.all([api.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 }), api.inspectGlobalAgent(), api.inspectHouseReviewPreference()]);
          if (section.isConnected) {
            [page, global, house] = next; signalOffset = 0; itemOffset = 0; exclusionOffset = 0;
            // What was chosen as a source stays chosen only where the list just read still shows that same source, as eligible as it
            // was: anything else is unchosen and said, so nothing unseen is sent with the next save.
            let dropped = 0;
            for (const [signalId, chosen] of [...selected]) {
              const shown = page.signals.find((signal) => signal.signalId === signalId);
              if (shown?.memoryCandidate != null && shown.memoryCandidate.editorialDimension === chosen.memoryCandidate?.editorialDimension && shown.source.bookId === chosen.source.bookId &&
                shown.currentEligibility === chosen.currentEligibility) selected.set(signalId, shown);
              else { selected.delete(signalId); dropped += 1; }
            }
            if (dropped > 0) status.textContent += ` 有 ${dropped} 条所选来源已有变化或不在当前列表里，已取消勾选，请重新确认。`;
          }
        } catch { refreshFailed = changed && !technicalLayerVisible; }
      })
      .finally(() => { busy = false; if (section.isConnected) {
        paint();
        if (lifecycleState.focusId) {
          const row = Array.from(section.querySelectorAll<HTMLElement>('article')).find((node) => node.dataset['memoryItem'] === lifecycleState.focusId || node.dataset['reviewPreference'] === lifecycleState.focusId);
          const buttons = Array.from(row?.querySelectorAll('button') ?? []);
          const label = completed ? lifecycleState.focusLabel : lifecycleState.refusalLabel;
          const target = !completed && deleteItemId ? section.querySelector<HTMLButtonElement>('[data-delete-cancel]')
            : label === '' ? buttons[0] : buttons.find((button) => button.textContent === label) ?? buttons.find((button) => button.textContent === '删除…');
          (target ?? section.querySelector<HTMLElement>('[data-disabled-preferences] h4') ?? section.querySelector<HTMLElement>('[data-memory-preferences] h4'))?.focus();
          lifecycleState.focusId = null;
        }
        if (!changed) refused?.();
        if (completed) saved?.();
      } });
  };
  const action = (label: string, operation: () => void): HTMLButtonElement => {
    const button = el('button', label); button.type = 'button'; button.className = 'btn ' + ('secondary'); button.disabled = busy || refreshFailed;
    button.addEventListener('keydown', (event) => { if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault(); });
    button.addEventListener('click', operation); return button;
  };
  const paint = (): void => {
    const heading = el('div', ''); heading.className = 'review-preferences-heading';
    heading.append(el('h3', technicalLayerVisible ? '编辑记忆' : '审阅偏好'));
    section.replaceChildren(heading);
    if (technicalLayerVisible) section.append(el('p', page.basis));
    const switchLabel = el('label', '本机学习');
    const enabled = el('input', ''); enabled.type = 'checkbox'; enabled.checked = page.enabled; enabled.disabled = busy || refreshFailed;
    enabled.dataset['learningEnabled'] = '';
    enabled.addEventListener('change', () => run(() => api.changeEditorialLearning({ kind: 'switch', enabled: enabled.checked, expectedEntries: page.controlEntries })));
    switchLabel.prepend(enabled);
    if (technicalLayerVisible) section.append(switchLabel); else heading.append(switchLabel);
    section.append(status);
    const savePreference = (input: RecordLearningSupervisionInput) => run(async () => {
      await api.recordLearningSupervision(input);
      return api.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 });
    }, () => `${input.operation === 'create' ? '已新增并启用' : '已保存这条审阅偏好'}${usedIn(input)}。`, undefined, () => {
      // A refused rule goes back into its editor, whole: the one for a new rule, or the row's own, opened again. The row is found
      // by the rule's own identity, and a rule that moved meanwhile says so beside the draft.
      const target = input.targets[0];
      if (target !== undefined) Array.from(section.querySelectorAll<HTMLElement>('article')).find((node) => node.dataset['memoryItem'] === target.itemId || node.dataset['reviewPreference'] === target.itemId)
        ?.querySelector<HTMLButtonElement>('[data-preference-edit]')?.click();
      const form = Array.from(section.querySelectorAll<HTMLFormElement>('form')).find((node) => node.dataset['preferenceEditor'] === (target?.itemId ?? 'new'));
      if (form === undefined) { status.textContent += ' 这条审阅偏好现在不能编辑，刚才写的内容没有保存。'; return; }
      const now = target === undefined ? undefined : page.items.find((item) => item.current.itemId === target.itemId)?.current.versionId ?? global?.items.find((item) => item.itemId === target.itemId)?.revisionId;
      restorePreferenceDraft(form, { text: input.text, moved: target !== undefined && now !== target.revisionId,
        choices: target !== undefined ? null : { categoryId: input.categoryId, bookId: input.scope.kind === 'book' ? input.scope.bookId : null },
        ...(input.scope.kind === 'person' ? { person: input.scope } : {}) });
    }, () => {
      const target = input.targets[0];
      if (target !== undefined) {
        (Array.from(section.querySelectorAll<HTMLElement>('article')).find((node) => node.dataset['memoryItem'] === target.itemId || node.dataset['reviewPreference'] === target.itemId)
          ?.querySelector<HTMLElement>('[data-preference-edit]') ?? section.querySelector<HTMLElement>('[data-memory-preferences] h4'))?.focus();
        return;
      }
      // The next rule is usually for the same people and the same dimension, so both choices stay and the words start again.
      const form = Array.from(section.querySelectorAll<HTMLFormElement>('form')).find((node) => node.dataset['preferenceEditor'] === 'new');
      if (form !== undefined) restorePreferenceDraft(form, { text: '', moved: false, choices: { categoryId: input.categoryId, bookId: input.scope.kind === 'book' ? input.scope.bookId : null },
        ...(input.scope.kind === 'person' ? { person: input.scope } : {}) });
    });
    section.append(editorialPreferenceEditor({ categories: global.categories, books: global.books, ...(global.people === undefined ? {} : { people: global.people }), defaultBookId: defaultBookId(), save: savePreference }));
    if (!technicalLayerVisible && global !== null) {
      section.classList.add('review-preferences-ordinary');
      section.append(el('p', REVIEW_PREFERENCES_NOTE));
      renderReviewPreferenceGroups({ section, page, global, house, api, lifecycleState, paint, run, action, savePreference,
        read: (input, fallback) => {
          void api.inspectEditorialLearning({ signalOffset, itemOffset, exclusionOffset, ...input }).then((next) => {
            if (section.isConnected) { lifecycleState.confirmId = null; lifecycleState.confirmError = ''; page = next; if (input.itemOffset !== undefined) itemOffset = input.itemOffset; paint(); }
          }).catch(async (error: unknown) => {
            if (!section.isConnected) return;
            status.textContent = rendererErrorMessage(error, fallback);
            if (rendererErrorCode(error) === 'REVIEW_PREFERENCE_DELETED') {
              const next = await Promise.all([api.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 }), api.inspectGlobalAgent(), api.inspectHouseReviewPreference()]).catch(() => null);
              if (section.isConnected && next) { [page, global, house] = next; itemOffset = 0; lifecycleState.confirmId = null; paint(); }
            }
          });
        } });
      return;
    }
    if (page.curation !== undefined) {
      const curation = page.curation;
      // The earlier consent: candidates only. While 自动学习 holds a grant this range is not the one in use, and enabling it here
      // would end that grant, so the panel says so and offers its form only once automatic learning is paused.
      const automatic = link?.automatic() ?? false;
      const panel = el('details', ''); panel.dataset['candidateCuration'] = automatic ? 'superseded' : 'current';
      panel.append(el('summary', '空闲时整理学习记录（早先的方式：只生成待接受的候选）'), el('p', '这里是自动学习之前的整理方式：只生成待你接受的候选，不会自动启用。自动启用及其上限见上方「自动学习」。'), el('p', curation.disclosure));
      panel.append(el('p', automatic ? '自动学习已开启：学习内容正按上方「自动学习」的说明发送和整理，这个候选整理范围现在不在使用。以前的整理记录仍列在下面。'
        : curation.envelope === null ? '尚未设置模型整理范围；现有学习记录只保留在本机。'
        : technicalWords(`已预留 ${curation.passesUsed} / ${curation.envelope.budget.maxPasses} 次整理，${curation.reservedTokens} / ${curation.envelope.budget.totalTokens} tokens。重启不重置；不确定的发送也保留预算。`,
          `已预留 ${curation.passesUsed} / ${curation.envelope.budget.maxPasses} 次整理。重启不重置；不确定的发送也保留用量。`)));
      for (const entry of curation.recentRuns) panel.append(el('p', entry.summary));
      if (curation.available && automatic) panel.append(el('p', '启用这个候选整理范围会结束自动学习。如要改用它，请先在上方暂停自动学习。'));
      else if (curation.available) {
        const form = el('form', '');
        const number = (label: string, value: number): HTMLInputElement => {
          const input = el('input', ''); input.type = 'number'; input.min = '1'; input.required = true; input.value = String(value); input.disabled = busy;
          const row = el('label', label); row.append(input); form.append(row); return input;
        };
        const passes = number('最多整理次数', curation.envelope?.budget.maxPasses ?? DEFAULT_LEARNING_BUDGET.maxPasses); passes.max = '100';
        const total = number('本次启用范围的总 token 预算', curation.envelope?.budget.totalTokens ?? DEFAULT_LEARNING_BUDGET.totalTokens); total.max = '10000000';
        const perPass = number('每次整理的 token 上限', curation.envelope?.budget.perPassTokens ?? DEFAULT_LEARNING_BUDGET.perPassTokens);
        const save = el('button', '启用这个学习整理范围'); save.type = 'submit'; save.disabled = busy; form.append(save);
        form.addEventListener('submit', (event) => { event.preventDefault(); run(() => api.changeEditorialLearning({
          kind: 'switch', enabled: true, expectedEntries: page.controlEntries, offerDigest: curation.offerDigest!,
          curation: { maxPasses: Number(passes.value), totalTokens: Number(total.value), perPassTokens: Number(perPass.value) } })); });
        panel.append(form);
      }
      section.append(panel);
    }
    const exclusions = el('details', ''); exclusions.append(el('summary', '学习排除范围'));
    if (page.excludedBooks.length + page.excludedMaterials.length === 0) exclusions.append(el('p', '尚无排除记录。'));
    for (const book of page.excludedBooks) {
      const row = el('p', `已排除《${book.title}》`);
      row.append(action('恢复本书学习', () => run(() => api.changeEditorialLearning({ kind: 'book', bookId: book.bookId, excluded: false, expectedEntries: page.controlEntries }))));
      exclusions.append(row);
    }
    for (const material of page.excludedMaterials) exclusions.append(el('p', `已排除材料 · ${material.bookId} · ${material.materialKey}`));
    if (page.nextExclusionOffset !== null) exclusions.append(action('更多排除范围', () => {
      exclusionOffset = page.nextExclusionOffset!;
      void api.inspectEditorialLearning({ signalOffset, itemOffset, exclusionOffset }).then((next) => { page = next; paint(); }).catch(() => { status.textContent = '无法读取更多排除范围。'; });
    }));
    section.append(exclusions, el('h4', '记忆条目'));
    if (page.items.length === 0) section.append(el('p', '尚无编辑记忆。可从下方处理记录新建记忆。'));
    for (const { current, usable, history, sources, nextHistoryOffset, nextSourceOffset } of page.items) {
      const item = el('article', ''); item.className = 'learning-material'; item.dataset['memoryItem'] = current.itemId;
      const state = current.schema === 'ai7.global-editorial-memory/2' ? current.state : current.activation;
      item.append(el('h4', current.title), el('p', `${current.editorialDimension} · 信心 ${Math.round(current.confidence * 100)}% · ${state === 'proposed' ? current.actor === 'AI7' ? 'AI7 整理，待接受' : '编辑撰写，待接受' : state === 'frozen' ? '已冻结' : state === 'inactive' ? '已停用' : usable ? '已启用' : '来源受限，暂停使用'}`));
      const lineage = el('details', ''); lineage.append(el('summary', '来源与版本历史'));
      for (const source of [...current.positiveExamples, ...current.negativeExamples]) {
        lineage.append(el('p', technicalWords(`图书 ${source.bookId} · 标记 ${source.markId ?? '无'} · 决定 ${source.decisionId} · 修订 ${source.revisionId} · 日志 ${source.journalSequence} · 原因版本 ${source.reasonRevision}`)));
      }
      for (const source of sources ?? []) lineage.append(el('p', technicalWords(`来源 ${source.sourceKey} · 图书 ${source.source.bookId} · ${source.admission.kind === 'automatic' ? '默认本机准入' : `编辑准入 ${source.admission.decisionId}`} · ${source.sourceKind === undefined ? `决定 ${source.source.decisionId}` : source.sourceKind === 'manual-edit-journal' ? '手动修改观察' : 'Word 修改样本'}`)));
      for (const version of history) lineage.append(el('p', `${technicalWords(`v${version.ordinal} · `)}${version.schema === 'ai7.global-editorial-memory/2' && version.action === 'reactivate' ? '重新启用' : { proposed: '候选', active: '启用', inactive: '停用', frozen: '冻结' }[(version.schema === 'ai7.global-editorial-memory/2' ? version.state : version.activation) as ListedState]} · ${localInstantLabel(version.recordedAt)}`));
      if (nextHistoryOffset != null) lineage.append(action('更早版本', () => {
        void api.inspectEditorialLearning({ signalOffset, itemOffset, detailItemId: current.itemId, historyOffset: nextHistoryOffset })
          .then((next) => { page = next; paint(); }).catch(() => { status.textContent = '无法读取更早版本。'; });
      }));
      if (nextSourceOffset != null) lineage.append(action('更多祖先来源', () => {
        void api.inspectEditorialLearning({ signalOffset, itemOffset, detailItemId: current.itemId, sourceOffset: nextSourceOffset })
          .then((next) => { page = next; paint(); }).catch(() => { status.textContent = '无法读取更多来源。'; });
      }));
      item.append(lineage);
      if (current.schema === 'ai7.global-editorial-memory/2' && current.state === 'proposed') item.append(action('接受记忆', () => run(() => api.acceptEditorialMemory({ itemId: current.itemId, expectedVersionId: current.versionId, actionId: crypto.randomUUID() }))));
      if (state === 'active') item.append(action('停用', () => run(() => api.deactivateEditorialMemory({ itemId: current.itemId, expectedVersionId: current.versionId,
        ...(current.schema === 'ai7.global-editorial-memory/2' ? { actionId: crypto.randomUUID() } : {}) }))));
      const bookId = sources?.[0]?.source.bookId ?? [...current.positiveExamples, ...current.negativeExamples][0]?.bookId;
      if (bookId !== undefined && !page.excludedBooks.some((book) => book.bookId === bookId)) item.append(action('排除本书', () => run(() => api.changeEditorialLearning({ kind: 'book', bookId, excluded: true, expectedEntries: page.controlEntries }))));
      section.append(item);
    }
    if (page.nextItemOffset !== null) section.append(action('更多记忆', () => {
      itemOffset = page.nextItemOffset!;
      void api.inspectEditorialLearning({ signalOffset, itemOffset, exclusionOffset }).then((next) => { page = next; paint(); }).catch(() => { status.textContent = '无法读取更多记忆。'; });
    }));
    const wordOnly = page.signals.length > 0 && page.signals.every((signal) => signal.kind === 'word-tracked-edit');
    section.append(el('h4', wordOnly ? '学习信号 · Word 原始修改对' : '学习信号 · 从处理记录新建记忆'), el('p', wordOnly
      ? '查看原始修改对及其导入依据，或排除今后的学习使用；尚未用于编辑记忆、审阅偏好或模型任务。'
      : '勾选同一审阅类别的 1–10 条来源，撰写记忆候选；接受后，符合范围的审阅可参考它。原文与改写留在原处理记录中。'));
    const batch = el('form', ''); batch.className = 'memory-candidate-form'; batch.dataset['memoryCandidateForm'] = '';
    // The candidate's content is the rule itself, so it carries no length cap here (#1768).
    const title = el('input', ''); title.name = 'candidate-title'; title.required = true;
    const titleLabel = el('label', '候选记忆内容'); titleLabel.append(title);
    // The sources' own Book is the scope to begin with (Issue #1410 item 28); sources from more than one Book are refused under
    // it with the reason, and 本社 takes them.
    const scope = el('select', ''); scope.name = 'candidate-scope';
    for (const [value, label] of [['book', '所选来源的图书（推荐）'], ['house', '本社']]) { const option = el('option', label!); option.value = value!; scope.append(option); }
    scope.value = 'book';
    const scopeLabel = el('label', '适用范围'); scopeLabel.append(scope);
    const confidence = el('input', ''); confidence.type = 'number'; confidence.name = 'candidate-confidence'; confidence.min = '0'; confidence.max = '100'; confidence.value = '50'; confidence.required = true;
    const confidenceLabel = el('label', '编辑信心（0–100）'); confidenceLabel.append(confidence);
    const create = el('button', '创建候选记忆'); create.type = 'submit'; create.disabled = busy;
    batch.append(titleLabel, scopeLabel, confidenceLabel, create);
    batch.addEventListener('submit', (event) => {
      event.preventDefault(); if (!batch.reportValidity()) return;
      const sources = [...selected.values()]; const first = sources[0];
      if (first?.memoryCandidate == null || sources.length > 10 || sources.some((signal) => signal.memoryCandidate?.editorialDimension !== first.memoryCandidate!.editorialDimension ||
        scope.value === 'book' && signal.source.bookId !== first.source.bookId)) {
        status.textContent = scope.value === 'book' && sources.some((signal) => signal.source.bookId !== first?.source.bookId)
          ? '所选来源来自不止一本书：请只选同一本书的来源，或把适用范围改为本社。' : '请选择 1–10 条同一审阅类别、符合适用范围的来源。';
        return;
      }
      const kept = { title: title.value, scope: scope.value, confidence: confidence.value };
      run(() => api.createEditorialMemory({ schema: 'ai7.global-editorial-memory/2', actionId: crypto.randomUUID(), signalIds: sources.map((signal) => signal.signalId),
        applicability: scope.value === 'book' ? { kind: 'book', bookId: first.source.bookId } : { kind: 'house' },
        title: title.value, editorialDimension: first.memoryCandidate!.editorialDimension, confidence: Number(confidence.value) / 100 }), undefined, undefined, () => {
        // Refused: the chosen sources are still chosen, and the form opens again with what was written.
        const form = section.querySelector<HTMLFormElement>('[data-memory-candidate-form]'); const again = form == null ? undefined : named(form, 'candidate-title');
        if (form == null || again === undefined) return;
        const composer = form.closest('details'); if (composer) composer.open = true;
        again.value = kept.title; named(form, 'candidate-scope')!.value = kept.scope; named(form, 'candidate-confidence')!.value = kept.confidence; again.focus();
      });
    }); if (!wordOnly) {
      const composer = el('details', ''); composer.className = 'memory-composer';
      composer.append(el('summary', '从所选来源新建记忆…'), batch); section.append(composer);
    }
    if (page.signals.length === 0) section.append(el('p', '尚无符合准入的学习信号。'));
    for (const signal of page.signals) {
      const row = el('article', ''); row.className = 'learning-material'; row.dataset['learningSignal'] = signal.signalId;
      row.append(el('p', `《${signal.bookTitle}》 · ${SIGNAL_KIND_LABELS[signal.kind]} · ${localInstantLabel(signal.recordedAt)}`),
        el('p', `作者：${signal.attribution.authors.join('、') || '未记录'} · 责编：${signal.attribution.editors.join('、') || '未记录'} · ${signalStandingLabel(signal)}`));
      if (signal.kind === 'word-tracked-edit') {
        row.append(el('p', 'Word 修改对已在本机保留；尚未用于编辑记忆、审阅偏好或模型任务。'));
        const provenance = el('details', ''); provenance.append(el('summary', '来源与导入记录'),
          el('p', `原始来源 ${signal.source.sourceVersionId} · 导入 ${signal.source.importCommitId}`)); row.append(provenance);
        const detail = el('div', '');
        row.append(action('查看完整 Word 修改对', () => {
          detail.replaceChildren();
          void mountWordTrackedEditDetail({ root: detail, api, ...signal.source, openSourceVersion }).load();
        }), detail);
      } else if (signal.kind === 'manual-edit-journal') {
        row.append(el('p', `手动编辑 · 日志 ${signal.source.journalSequence} · ${signal.source.memberCount} 个段落；不代表采纳建议。`));
      } else row.append(el('p', technicalWords(`决定 ${signal.source.decisionId} · 修订 ${signal.source.revisionId} · 日志 ${signal.source.journalSequence}${signal.rewriteDistance === null ? '' : ` · 改写距离 ${signal.rewriteDistance}`}`)));
      if (signal.kind !== 'word-tracked-edit' && signal.kind !== 'manual-edit-journal' && signal.memoryCandidate != null) {
        const checkbox = el('input', ''); checkbox.type = 'checkbox'; checkbox.dataset['memorySource'] = signal.signalId; checkbox.checked = selected.has(signal.signalId); checkbox.disabled = busy;
        checkbox.addEventListener('change', () => { if (checkbox.checked) selected.set(signal.signalId, signal); else selected.delete(signal.signalId); });
        const label = el('label', `选为候选来源 · ${signal.memoryCandidate.editorialDimension}`); label.prepend(checkbox); row.append(label);
      }
      if (signal.currentEligibility !== 'excluded' && signal.currentEligibility !== 'superseded') row.append(action('排除此材料', () => run(() => api.changeEditorialLearning({ kind: 'material', signalId: signal.signalId }))));
      if (!page.excludedBooks.some((book) => book.bookId === signal.source.bookId)) row.append(action('排除本书', () => run(() => api.changeEditorialLearning({ kind: 'book', bookId: signal.source.bookId, excluded: true, expectedEntries: page.controlEntries }))));
      if (signal.kind !== 'word-tracked-edit' && signal.kind !== 'manual-edit-journal' && signal.currentEligibility === 'house') {
        const slot = el('div', ''); slot.className = 'memory-form-slot';
        const open = action('新建记忆…', () => {
          const form = el('form', ''); form.className = 'memory-create-form';
          // 记忆标题 is the whole of this memory's rule (there is no other content), so it is not capped either; 编辑维度 below is a label and keeps its limit.
          const titleLabel = el('label', '记忆标题'); const title = el('input', ''); title.required = true; title.name = 'memory-title'; titleLabel.append(title);
          const dimensionLabel = el('label', '编辑维度'); const dimension = el('input', ''); dimension.maxLength = 80; dimension.required = true; dimension.name = 'memory-dimension'; dimensionLabel.append(dimension);
          const confidenceLabel = el('label', '信心（0–100）'); const confidence = el('input', ''); confidence.type = 'number'; confidence.name = 'memory-confidence'; confidence.min = '0'; confidence.max = '100'; confidence.value = '50'; confidence.required = true; confidenceLabel.append(confidence);
          const create = el('button', '新建记忆'); create.type = 'submit'; create.disabled = busy;
          form.append(titleLabel, dimensionLabel, confidenceLabel, create);
          form.addEventListener('submit', (event) => {
            event.preventDefault(); if (!form.reportValidity()) return;
            const kept = { title: title.value, dimension: dimension.value, confidence: confidence.value };
            run(() => api.createEditorialMemory({ clientMemoryId: crypto.randomUUID(), signalId: signal.signalId, title: title.value, editorialDimension: dimension.value, confidence: Number(confidence.value) / 100 }), undefined, undefined, () => {
              const row = Array.from(section.querySelectorAll<HTMLElement>('article')).find((node) => node.dataset['learningSignal'] === signal.signalId);
              row?.querySelector<HTMLButtonElement>('[data-memory-action="new"]')?.click();
              const again = row == null ? undefined : named(row, 'memory-title');
              if (row == null || again === undefined) { status.textContent += ' 这条来源现在不能新建记忆，刚才写的内容没有保存。'; return; }
              again.value = kept.title; named(row, 'memory-dimension')!.value = kept.dimension; named(row, 'memory-confidence')!.value = kept.confidence; again.focus();
            });
          });
          const cancel = action('取消', () => { slot.replaceChildren(); open.hidden = false; open.focus(); });
          form.append(cancel); slot.replaceChildren(form); open.hidden = true; title.focus();
        });
        open.dataset['memoryAction'] = 'new'; row.append(open, slot);
      }
      section.append(row);
    }
    if (page.nextSignalOffset !== null) section.append(action('更多学习信号', () => {
      signalOffset = page.nextSignalOffset!;
      void api.inspectEditorialLearning({ signalOffset, itemOffset, exclusionOffset }).then((next) => { page = next; paint(); }).catch(() => { status.textContent = '无法读取更多学习信号。'; });
    }));
  };
  if (link) link.prior = () => page.curation?.envelope?.budget ?? null;
  if (link) link.reload = () => {
    if (busy || refreshFailed || !section.isConnected) return;
    void Promise.all([api.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 }), api.inspectGlobalAgent(), api.inspectHouseReviewPreference()]).then((next) => {
      if (busy || !section.isConnected) return;
      [page, global, house] = next; signalOffset = 0; itemOffset = 0; exclusionOffset = 0; paint();
    }, () => {});
  };
  if (section.isConnected) paint();
}

/** A local record, with its explicit eligibility basis and attribution; rebuilding never calls a model. */
export function renderHouseReviewPreference(root: HTMLElement, projection: HouseReviewPreferenceProjection, api: Pick<RendererApi, 'rebuildHouseReviewPreference'>,
  announce: string | null = null): void {
  root.replaceChildren();
  const section = el('section', '');
  section.dataset['houseReviewPreference'] = '';
  // The house preference record is the developer layer's (mountReviewPreferences shows it only there), so its words are too.
  section.append(el('h3', technicalWords('本社审阅偏好', '审阅偏好')), el('p', '已判定反馈形成的偏好，供后续审阅参考；不改变审阅规范或编辑定稿。'), el('p', projection.basis));
  const update = el('button', technicalWords('更新本社审阅偏好', '更新审阅偏好'));
  update.type = 'button';
  const status = el('p', announce ?? '');
  status.setAttribute('role', 'status');
  update.addEventListener('click', () => {
    update.disabled = true;
    status.textContent = technicalWords('正在更新本社审阅偏好…', '正在更新审阅偏好…');
    void api.rebuildHouseReviewPreference().then((next) => {
      const changed = next.current?.versionId !== projection.current?.versionId;
      renderHouseReviewPreference(root, next, api, changed ? technicalWords(`已更新为本社审阅偏好 v${next.current!.ordinal}。`, '审阅偏好已更新。') : technicalWords('本社审阅偏好没有变化。', '审阅偏好没有变化。'));
      // The new rendering's own button keeps the keyboard where the editor left it.
      root.querySelector<HTMLButtonElement>('[data-house-review-preference] button')?.focus();
    }).catch(() => {
      update.disabled = false;
      status.textContent = technicalWords('无法更新本社审阅偏好，请稍后重试。', '无法更新审阅偏好，请稍后重试。');
    });
  });
  section.append(update, status);
  if (projection.current === null || projection.current.lines.length === 0) section.append(el('p', technicalWords('尚无符合学习准入的审阅反馈。', '尚无可用于学习的审阅反馈。')));
  if (projection.current !== null) {
    const version = projection.current;
    section.append(el('h4', technicalWords(`本社审阅偏好 v${version.ordinal}`, '审阅偏好')), el('p', `来源：${version.sourceCount} 条已判定反馈 · ${localInstantLabel(version.recordedAt)}`));
    const lines = el('ul', '');
    for (const line of version.lines) {
      const item = el('li', line.text);
      const bookTitle = line.bookId === null ? null : line.sources.find((source) => source.bookId === line.bookId)?.bookTitle ?? null;
      item.append(el('p', `${technicalWords('学习准入', '可用于学习')}：${line.person !== undefined ? line.person.role === 'author' ? '作者的规则' : '责编的规则' : learningChoiceLabel(line.bookId === null ? 'house' : 'book')}${bookTitle === null ? '' : `《${bookTitle}》`}`));
      const books = new Map<string, Set<string>>();
      const authors = new Map<string, Set<string>>();
      const editors = new Map<string, Set<string>>();
      for (const source of line.sources) {
        const count = (map: Map<string, Set<string>>, key: string) => map.set(key, new Set([...(map.get(key) ?? []), source.kind === 'editorial-memory' ? source.feedbackKey : source.eligibilityDecisionId]));
        count(books, source.bookId);
        for (const name of source.attribution.authors) count(authors, name);
        for (const name of source.attribution.editors) count(editors, name);
      }
      item.append(el('p', `图书来源：${[...books].map(([id, ids]) => `《${line.sources.find((source) => source.bookId === id)!.bookTitle}》（${ids.size} 条）`).join('、')}`),
        el('p', `作者：${[...authors].map(([name, ids]) => `${name}（${ids.size} 条）`).join('、') || '未记录'}`),
        el('p', `责编：${[...editors].map(([name, ids]) => `${name}（${ids.size} 条）`).join('、') || '未记录'}`));
      lines.append(item);
    }
    section.append(lines);
  }
  const history = el('details', '');
  history.append(el('summary', '版本历史'));
  for (const version of [...projection.history].reverse()) history.append(el('p', `${technicalWords(`v${version.ordinal} · `)}${version.sourceCount} 条反馈 · ${localInstantLabel(version.recordedAt)}`));
  section.append(history);
  root.append(section);
}
