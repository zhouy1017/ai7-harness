import { createButton, filterChoices, stateTerm } from './components/controls.js';
import { rendererErrorCode, rendererErrorMessage } from './error-words.js';
import { localInstantLabel } from './plan-preview-labels.js';
import { technicalLayerVisible, technicalWords } from './technical-layer.js';
import type { RendererApi } from '../shared/protocol.js';
import type { BackgroundLearningMemoryState, BackgroundLearningMemoryVersion, LearningCurationBudget, LearningMemoryProvenance, LearningMemorySource,
  LearningQueueProjection } from '../shared/protocol/learning.js';
import {
  learningDisclosureWords,
  AUTOMATIC_RULES_HEADING,
  AUTOMATIC_RULES_NOTE,
  EXCLUSION_LABELS,
  LEARNING_ACTIONS,
  LEARNING_BUDGET_LABELS,
  LEARNING_ENABLES_SWITCH_NOTE,
  LEARNING_MANAGEMENT_HEADING,
  LEARNING_OFFER_UNAVAILABLE,
  LEARNING_OFF_SWITCH_NOTE,
  LEARNING_QUEUE_STATUS,
  LEARNING_RENEWAL_NOTE,
  LEARNING_REPLACES_PRIOR_NOTE,
  MEMORY_ACTION_DONE,
  MEMORY_ACTION_EFFECTS,
  MEMORY_EDIT_LABELS,
  MEMORY_STATE_FILTERS,
  MEMORY_STATUS,
  SOURCE_LABELS,
  learningBudgetSentence,
  learningNextLine,
  learningPassLine,
  learningQueueFacts,
  learningQueueSentence,
  learningQueueTerm,
  learningUsageSentence,
  memoryActionLabel,
  memoryActions,
  memoryBasisLine,
  memoryLastReviewLine,
  memoryProvenanceLine,
  memoryRefusalSentence,
  memorySourceLine,
  memoryOriginLabel,
  memoryStateTerm,
  readLearningBudget,
  startingLearningBudget,
  type MemoryAction,
} from './learning-management-labels.js';

type Memory = BackgroundLearningMemoryVersion;
type Provenance = ReadonlyMap<string, LearningMemoryProvenance>;
/** What each version of a page rests on, by version: the service gives one for each, in order. */
const provenanceOf = (versions: readonly Memory[], given: readonly LearningMemoryProvenance[] | undefined): Provenance =>
  new Map((given ?? []).filter((entry, index) => entry.versionId === versions[index]?.versionId).map((entry) => [entry.versionId, entry]));
type Filter = BackgroundLearningMemoryState | '';

export type LearningManagementApi = Pick<RendererApi, 'inspectLearningQueue' | 'authorizeBackgroundLearning' | 'inspectBackgroundLearningMemory'
  | 'inspectBackgroundLearningMemoryHistory' | 'changeBackgroundLearningMemory' | 'changeEditorialLearning' | 'inspectEditorialLearning' | 'inspectGlobalAgent'>;

export interface MountLearningManagementOptions {
  readonly root: HTMLElement;
  readonly api: LearningManagementApi;
  /** The grant or an exclusion changed here, so the page's other learning section reads its switch and entries again. */
  readonly changed?: () => void;
  /** The limits of an earlier candidate-only 空闲时整理 consent that still stands on the learning record, when the page knows one. */
  readonly prior?: () => LearningCurationBudget | null;
  /** Opens one piece of material in 学习回溯, where it is inspected and decided. Only a source the service gave an entrance to is passed. */
  readonly openMaterial?: (bookId: string, materialKey: string) => void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label: string, tone: 'primary' | 'secondary' | 'quiet' | 'danger', name: string, run: () => void): HTMLButtonElement {
  const node = createButton();
  node.classList.add(tone);
  node.textContent = label;
  node.dataset['learningManage'] = name;
  // A held key never repeats an action that writes a record.
  node.addEventListener('keydown', (event) => { if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault(); });
  node.addEventListener('click', run);
  return node;
}

const lines = (text: string): string[] => text.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line !== '');

/**
 * 质量与学习 › 自动学习 (Issue #1768 S4; ADR 0109 §2–§3): whether background learning is granted and what waits for it, the rules
 * it formed with their basis and history, and the Books left out. One action with the service's own disclosure grants it; nothing
 * here asks again or interrupts other work, and 本机学习 stays the switch that stops everything.
 *
 * Every write names the version or the entry count it was read at, so a state that moved meanwhile is refused and read again.
 * The section fails by itself: a read that cannot be made leaves the rest of the page as it was.
 */
export function mountLearningManagement(options: MountLearningManagementOptions): { granted(): boolean; load(): Promise<void>; refresh(): Promise<void> } {
  const { root, api } = options;
  const section = el('section', 'learning-management');
  section.dataset['learningManagement'] = '';
  root.append(section);
  const status = el('p', 'learning-management-status');
  status.setAttribute('role', 'status');

  let queue: LearningQueueProjection | null = null;
  let rules: { readonly items: readonly Memory[]; readonly next: string | null; readonly provenance: Provenance } | null = null;
  let exclusions: { readonly books: ReadonlyArray<{ bookId: string; title: string }>; readonly materials: boolean; readonly next: number | null; readonly offset: number } | null | undefined;
  let names: { books: ReadonlyArray<{ bookId: string; title: string }>; categories: ReadonlyArray<{ categoryId: string; label: string }> } = { books: [], categories: [] };
  let filter: Filter = '';
  /** The cursors of the pages before the one shown; a page replaces the one before it. */
  let earlier: Array<string | undefined> = [];
  let after: string | undefined;
  let busy = false;
  let open: { readonly itemId: string; readonly kind: 'edit' | 'freeze' | 'retire' | 'history' } | null = null;
  let draft = { rule: '', conditions: '', exceptions: '' };
  let refusal: string | null = null;
  let history: { readonly versions: readonly Memory[]; readonly next: number | null; readonly newer: Array<number | undefined>; readonly before: number | undefined;
    readonly provenance: Provenance } | null = null;
  /** Sources read after a version's first page, by version. Any re-read of rules or history drops them, so none outlives what it continued. */
  let continued = new Map<string, { readonly sources: readonly LearningMemorySource[]; readonly next: number | null }>();
  const sourcesOpen = new Set<string>();
  let stopping: { readonly versionId: string; readonly index: number } | null = null;
  let exclusionsOpen = false;
  /** The three limits as the editor left them; `null` until touched, so the terms open with the starting limits. */
  let limits: { maxPasses: string; totalTokens: string; perPassTokens: string } | null = null;
  let limitsOpen = false;
  let excludeChoice = '';

  /** A read that cannot be made, or is not offered, leaves its part saying so; it never takes the page down. */
  const attempt = <T>(read: () => Promise<T>): Promise<T | null> => Promise.resolve().then(read).catch(() => null);
  const readQueue = async (): Promise<void> => { queue = await attempt(() => api.inspectLearningQueue()); };
  const readRules = async (): Promise<void> => {
    const page = await attempt(() => api.inspectBackgroundLearningMemory({ ...(filter === '' ? {} : { state: filter }), ...(after === undefined ? {} : { after }) }));
    rules = page === null ? null : { items: page.items, next: page.nextCursor, provenance: provenanceOf(page.items, page.provenance) };
    continued = new Map(); stopping = null;
    // A history that was open is of the rules as they were read before: it closes with them, so no version shows what it rested on then.
    if (open?.kind === 'history') { open = null; history = null; }
  };
  const readExclusions = async (offset = 0): Promise<void> => {
    const page = await attempt(() => api.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0, exclusionOffset: offset }));
    exclusions = page === null ? null : { books: page.excludedBooks, materials: page.excludedMaterials.length > 0, next: page.nextExclusionOffset, offset };
  };
  /** The excluded Books are read when their block is first opened (`undefined` until then), and again with everything after that. */
  const readAll = (): Promise<unknown> => Promise.all([readQueue(), readRules(), ...(exclusions === undefined ? [] : [readExclusions(exclusions?.offset ?? 0)])]);

  const paint = (focus?: string, otherwise = '[data-background-memories] h4'): void => {
    // The developer layer's own section below already lists 学习排除范围 with every excluded material.
    section.replaceChildren(queueNode(), status, rulesNode(), ...(technicalLayerVisible ? [] : [exclusionsNode()]));
    if (focus !== undefined) (section.querySelector<HTMLElement>(focus) ?? section.querySelector<HTMLElement>(otherwise))?.focus();
  };

  /** One write at a time: what it changed is read again whether it was taken or refused. */
  const act = (work: () => Promise<unknown>, doing: string, done: string, failed: (error: unknown) => string, focus: string | (() => string), notify = false): void => {
    if (busy) return;
    busy = true;
    status.textContent = doing;
    paint();
    void work().then(async () => {
      await readAll();
      status.textContent = done;
      if (notify) options.changed?.();
    }, async (error: unknown) => {
      // The refusal is worded against what was just read again: whether the record moved is seen, not guessed from a code.
      await readAll();
      status.textContent = failed(error);
    }).finally(() => {
      busy = false;
      if (section.isConnected) paint(typeof focus === 'string' ? focus : focus());
    });
  };
  const queueFailure = (error: unknown): string => rendererErrorCode(error) === 'LEARNING_OFFER_CHANGED' || rendererErrorCode(error) === 'LEARNING_ENVELOPE_UNAVAILABLE'
    ? rendererErrorMessage(error, LEARNING_QUEUE_STATUS.failed) : LEARNING_QUEUE_STATUS.changed;
  const prior = (): LearningCurationBudget | null => options.prior?.() ?? null;

  /** Reads the section again and changes nothing: a pass that ended, or one whose outcome is unknown, is never sent again from here. */
  const again = (tone: 'secondary' | 'quiet'): HTMLButtonElement => {
    const node = button(LEARNING_ACTIONS.refresh, tone, 'refresh', () => {
      if (busy) return;
      busy = true;
      paint();
      void readAll().finally(() => { busy = false; if (section.isConnected) paint('[data-learning-manage="refresh"]'); });
    });
    node.disabled = busy;
    return node;
  };

  const queueNode = (): HTMLElement => {
    const node = el('div', 'learning-queue');
    node.dataset['learningQueue'] = '';
    const head = el('div', 'learning-queue-head');
    const heading = el('h3', undefined, LEARNING_MANAGEMENT_HEADING);
    heading.tabIndex = -1;
    head.append(heading);
    node.append(head);
    if (queue === null) {
      node.dataset['queueState'] = 'unavailable';
      node.append(el('p', 'attention-note', LEARNING_QUEUE_STATUS.unavailable), again('secondary'));
      return node;
    }
    const current = queue;
    node.dataset['queueState'] = current.state;
    if (current.blockedBy !== null) node.dataset['queueBlocked'] = current.blockedBy;
    const term = learningQueueTerm(current);
    head.append(stateTerm(term.label, term.tone));
    node.append(el('p', 'learning-queue-sentence', learningQueueSentence({ ...current, priorConsent: prior() !== null })));
    const facts = learningQueueFacts(current);
    if (current.state === 'waiting' && current.queued > 0 && current.nextEligibleAt !== null) facts.push(learningNextLine(current.nextEligibleAt, Date.now(), localInstantLabel));
    if (current.grant !== null) facts.push(learningUsageSentence(current.grant));
    if (facts.length > 0) {
      const list = el('ul', 'learning-queue-facts');
      for (const fact of facts) list.append(el('li', undefined, fact));
      node.append(list);
    }
    const statuses = current.passStatus ?? [];
    if (statuses.length > 0) {
      // Each pass in facts. Nothing here sends one again: an unknown outcome stays unknown until the service settles it.
      const passes = el('details', 'learning-queue-passes');
      passes.append(el('summary', undefined, '最近的整理'));
      for (const pass of statuses) {
        const line = el('p', 'field-note', `${learningPassLine(pass, localInstantLabel)}${technicalWords(` · ${pass.runId}`)}`);
        line.dataset['learningPass'] = pass.outcome;
        passes.append(line);
      }
      node.append(passes);
    }
    const granted = current.state === 'waiting' || current.state === 'running' || current.state === 'blocked';
    const offer = current.offer;
    // A grant that stands asks for nothing, so limits left half-written for an earlier one are dropped with it.
    if (granted && current.blockedBy !== 'budget') { limits = null; limitsOpen = false; }
    const starting = startingLearningBudget(current.grant?.budget ?? null, prior());
    const chosen = (): LearningCurationBudget | null => limits === null ? starting.budget : readLearningBudget(limits);
    const grant = (): void => {
      const budget = chosen();
      if (offer === null || budget === null) return;
      // The limits sent are the ones shown above the action. The service judges them; a refusal keeps what the editor wrote.
      act(async () => { queue = await api.authorizeBackgroundLearning({ expectedEntries: current.controlEntries, offerDigest: offer.digest, budget }); limits = null; limitsOpen = false; },
        LEARNING_QUEUE_STATUS.authorizing, LEARNING_QUEUE_STATUS.authorized,
        (error) => { if (rendererErrorCode(error) !== 'LEARNING_INPUT_INVALID') return queueFailure(error); limitsOpen = true; return LEARNING_BUDGET_LABELS.refused; },
        () => limitsOpen ? '[data-learning-limit="maxPasses"]' : '[data-learning-queue] h3', true);
    };
    if (!granted || current.blockedBy === 'budget') {
      if (offer === null) {
        const unavailable = el('p', 'field-note', LEARNING_OFFER_UNAVAILABLE);
        unavailable.dataset['learningUnavailable'] = '';
        node.append(unavailable);
      } else {
        // The terms are the service's own sentence, as the grant records it; the digest sent is this offer's.
        const terms = el('div', 'learning-terms');
        terms.dataset['learningTerms'] = '';
        if (!granted) terms.append(el('p', undefined, LEARNING_RENEWAL_NOTE));
        if (current.state === 'disabled') terms.append(el('p', undefined, LEARNING_ENABLES_SWITCH_NOTE));
        if (!granted && prior() !== null) terms.append(el('p', undefined, LEARNING_REPLACES_PRIOR_NOTE));
        const start = button(granted ? LEARNING_ACTIONS.resume : LEARNING_ACTIONS.authorize, 'primary', 'authorize', grant);
        // All three limits stand above the one action, and what is sent is what they say. Adjusting them is offered, never required.
        const summary = el('p', 'learning-budget');
        summary.dataset['learningBudget'] = '';
        const say = (): void => {
          const budget = chosen();
          summary.textContent = budget === null ? LEARNING_BUDGET_LABELS.incomplete : learningBudgetSentence(budget, technicalWords(' tokens'));
          summary.dataset['budgetValid'] = String(budget !== null);
          start.disabled = busy || budget === null;
        };
        const adjust = el('details', 'learning-budget-adjust');
        adjust.dataset['learningBudgetAdjust'] = '';
        adjust.open = limitsOpen;
        adjust.addEventListener('toggle', () => { limitsOpen = adjust.open; });
        adjust.append(el('summary', undefined, LEARNING_BUDGET_LABELS.adjust));
        if (starting.from !== 'default') adjust.append(el('p', 'field-note', starting.from === 'grant' ? LEARNING_BUDGET_LABELS.fromGrant : LEARNING_BUDGET_LABELS.fromPrior));
        for (const key of ['maxPasses', 'totalTokens', 'perPassTokens'] as const) {
          const label = el('label', undefined, LEARNING_BUDGET_LABELS[key]);
          const input = el('input');
          input.type = 'number'; input.min = '1'; input.step = '1'; input.inputMode = 'numeric'; input.disabled = busy;
          input.value = limits?.[key] ?? String(starting.budget[key]);
          input.dataset['learningLimit'] = key;
          input.addEventListener('input', () => {
            limits = { ...(limits ?? { maxPasses: String(starting.budget.maxPasses), totalTokens: String(starting.budget.totalTokens), perPassTokens: String(starting.budget.perPassTokens) }), [key]: input.value };
            say();
          });
          label.append(input);
          adjust.append(label);
        }
        adjust.append(el('p', 'field-note', LEARNING_BUDGET_LABELS.bounds));
        say();
        terms.append(el('p', 'learning-disclosure', learningDisclosureWords(offer.disclosure)), summary, adjust, start);
        node.append(terms);
      }
    }
    if (granted) {
      const pause = button(LEARNING_ACTIONS.pause, 'secondary', 'pause', () => act(
        () => api.changeEditorialLearning({ kind: 'switch', enabled: true, expectedEntries: current.controlEntries }),
        LEARNING_QUEUE_STATUS.pausing, LEARNING_QUEUE_STATUS.paused, queueFailure, '[data-learning-queue] h3', true));
      pause.disabled = busy;
      const row = el('div', 'button-row');
      row.append(pause, again('quiet'));
      node.append(row);
    }
    if (current.state !== 'disabled') node.append(el('p', 'field-note', LEARNING_OFF_SWITCH_NOTE));
    return node;
  };

  const dimension = (id: string): string => names.categories.find((entry) => entry.categoryId === id)?.label ?? technicalWords(id, '其他编辑维度');
  const scope = (memory: Memory): string => memory.scope.kind === 'house' ? '本社'
    : `《${names.books.find((book) => book.bookId === (memory.scope as { bookId: string }).bookId)?.title ?? '一本书'}》`;
  const row = (itemId: string): string => `[data-background-memory="${itemId}"]`;

  const change = (memory: Memory, action: MemoryAction): void => {
    const edited = { rule: draft.rule.trim(), conditions: lines(draft.conditions), exceptions: lines(draft.exceptions) };
    if (action === 'edit' && edited.rule === '') return;
    const kept = open;
    refusal = null;
    act(async () => {
      await api.changeBackgroundLearningMemory(action === 'edit' ? { itemId: memory.itemId, expectedVersionId: memory.versionId, action, ...edited }
        : { itemId: memory.itemId, expectedVersionId: memory.versionId, action });
      open = null;
    }, MEMORY_STATUS.loading, MEMORY_ACTION_DONE[action], (error) => {
      // Each refusal the service names is said in its own sentence; any other failure keeps its own words. An edit keeps what
      // the editor wrote whatever was refused, over the version just read again; anything else open on the row closes.
      open = action === 'edit' ? kept : null;
      refusal = memoryRefusalSentence(rendererErrorCode(error)) ?? rendererErrorMessage(error, MEMORY_STATUS.failed);
      return refusal;
    }, () => `${row(memory.itemId)} ${open?.kind === 'edit' ? '[data-memory-field="rule"]' : 'button'}`);
  };

  const readHistory = (itemId: string, before: number | undefined, newer: Array<number | undefined>): void => {
    if (busy) return;
    busy = true;
    paint();
    void api.inspectBackgroundLearningMemoryHistory({ itemId, ...(before === undefined ? {} : { beforeOrdinal: before }) }).then((page) => {
      open = { itemId, kind: 'history' };
      history = { versions: page.versions, next: page.nextBeforeOrdinal, newer, before, provenance: provenanceOf(page.versions, page.provenance) };
      continued = new Map(); stopping = null;
      status.textContent = '';
    }, () => { status.textContent = MEMORY_STATUS.historyUnavailable; }).finally(() => {
      busy = false;
      if (section.isConnected) paint(`${row(itemId)} ${open?.kind === 'history' && open.itemId === itemId ? '[data-memory-history] h5' : '[data-learning-manage="history"]'}`);
    });
  };

  /** Where one exact version stands: on the page of rules, or in the history that is open. Sources are only ever continued for it. */
  const versionAt = (versionId: string): string => `[data-evidence-version="${versionId}"]`;

  /**
   * More sources of one exact version, by that version's own cursor and the offset the service gave. An answer for another
   * version, or one whose counts no longer match what is shown, is not appended: the rules are read again instead.
   */
  const moreSources = (version: Memory, shown: LearningMemoryProvenance, offset: number): void => {
    if (busy) return;
    busy = true;
    paint();
    void api.inspectBackgroundLearningMemoryHistory({ itemId: version.itemId, beforeOrdinal: version.ordinal + 1, sourceOffset: offset }).then(async (page) => {
      const more = page.provenance?.[0];
      const same = page.versions[0]?.versionId === version.versionId && more?.versionId === version.versionId && more.observations === shown.observations &&
        more.counted === shown.counted && JSON.stringify(more.independent) === JSON.stringify(shown.independent);
      if (!same || more === undefined) {
        await readRules();
        status.textContent = SOURCE_LABELS.moved;
        return;
      }
      continued.set(version.versionId, { sources: [...(continued.get(version.versionId)?.sources ?? []), ...more.sources], next: more.nextSourceOffset });
      status.textContent = '';
    }, () => { status.textContent = SOURCE_LABELS.unavailable; }).finally(() => {
      busy = false;
      if (section.isConnected) paint(`${versionAt(version.versionId)} [data-learning-manage="sources-more"]`, `${versionAt(version.versionId)} summary`);
    });
  };

  /** What a version rests on today, then its sources one by one. A source has an action only where the service gave it an entrance. */
  const evidenceNodes = (version: Memory, provenance: LearningMemoryProvenance | undefined): HTMLElement[] => {
    if (provenance === undefined) return [];
    const line = el('p', 'learning-rule-evidence', memoryProvenanceLine(provenance));
    if (provenance.observations === 0) return [line];
    const block = el('details', 'learning-sources');
    block.dataset['evidenceVersion'] = version.versionId;
    block.open = sourcesOpen.has(version.versionId);
    block.addEventListener('toggle', () => { if (block.open) sourcesOpen.add(version.versionId); else sourcesOpen.delete(version.versionId); });
    block.append(el('summary', undefined, SOURCE_LABELS.summary));
    const further = continued.get(version.versionId);
    const sources = [...provenance.sources, ...(further?.sources ?? [])];
    const next = further === undefined ? provenance.nextSourceOffset : further.next;
    if (sources.length === 0) block.append(el('p', 'field-note', SOURCE_LABELS.none));
    else if (provenance.counted > provenance.independent.supporting + provenance.independent.opposing) block.append(el('p', 'field-note', SOURCE_LABELS.groups));
    const list = el('ol', 'learning-source-list');
    sources.forEach((source, index) => {
      const item = el('li', 'learning-source');
      item.dataset['sourceStanding'] = source.standing;
      item.dataset['sourceWeight'] = source.weight;
      item.append(el('p', undefined, memorySourceLine(source, localInstantLabel)));
      // The key of the material or signal stays in this closure: it is passed to the existing entrance and never drawn.
      const entrance = source.standing === 'counted' && source.book !== null ? source.entrance : null;
      if (source.standing === 'counted' && source.book !== null && entrance?.kind === 'material' && options.openMaterial !== undefined) {
        const { bookId } = source.book;
        const view = button(SOURCE_LABELS.open, 'quiet', 'source-open', () => options.openMaterial?.(bookId, entrance.materialKey));
        view.disabled = busy;
        item.append(view);
      } else if (entrance?.kind === 'signal') {
        const asked = stopping?.versionId === version.versionId && stopping.index === index;
        const at = `${versionAt(version.versionId)} [data-source-index="${index}"]`;
        item.dataset['sourceIndex'] = String(index);
        if (!asked) {
          const stop = button(SOURCE_LABELS.stop, 'quiet', 'source-stop', () => { stopping = { versionId: version.versionId, index }; paint(`${at} [data-learning-manage="cancel"]`); });
          stop.disabled = busy;
          item.append(stop);
        } else {
          const strip = el('div', 'learning-rule-confirm');
          strip.setAttribute('role', 'group');
          strip.setAttribute('aria-label', SOURCE_LABELS.stop);
          const confirm = button(SOURCE_LABELS.stopConfirm, 'primary', 'confirm', () => act(
            () => api.changeEditorialLearning({ kind: 'material', signalId: entrance.signalId }),
            MEMORY_STATUS.loading, SOURCE_LABELS.stopped, (error) => rendererErrorMessage(error, MEMORY_STATUS.failed), `${row(version.itemId)} button`, true));
          const cancel = button('取消', 'quiet', 'cancel', () => { stopping = null; paint(`${at} [data-learning-manage="source-stop"]`); });
          confirm.disabled = busy; cancel.disabled = busy;
          const buttons = el('div', 'button-row');
          buttons.append(confirm, cancel);
          strip.append(el('p', undefined, SOURCE_LABELS.stopEffect), buttons);
          strip.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel.click(); } });
          item.append(strip);
        }
      }
      list.append(item);
    });
    block.append(list);
    if (next !== null) {
      const more = button(SOURCE_LABELS.more, 'quiet', 'sources-more', () => moreSources(version, provenance, next));
      more.disabled = busy;
      block.append(more);
    }
    return [line, block];
  };

  const historyNode = (memory: Memory): HTMLElement => {
    const node = el('div', 'learning-rule-history');
    node.dataset['memoryHistory'] = '';
    const heading = el('h5', undefined, '历史');
    heading.tabIndex = -1;
    const list = el('ol', 'learning-rule-versions');
    for (const version of history?.versions ?? []) {
      const item = el('li');
      item.dataset['memoryVersion'] = String(version.ordinal);
      item.append(el('p', undefined, `${localInstantLabel(version.recordedAt)} · ${memoryOriginLabel(version)} · ${memoryStateTerm(version.state).label}${technicalWords(` · v${version.ordinal}`)}`),
        el('p', 'field-note', memoryBasisLine(version)));
      if (version.rule !== memory.rule) item.append(el('p', 'field-note', `当时的内容：${version.rule}`));
      item.append(...evidenceNodes(version, history?.provenance.get(version.versionId)));
      list.append(item);
    }
    const steps = el('div', 'button-row');
    const current = history;
    if (current !== null && current.newer.length > 0) steps.append(button('较新的记录', 'quiet', 'history-newer', () => readHistory(memory.itemId, current.newer.at(-1), current.newer.slice(0, -1))));
    if (current !== null && current.next !== null) steps.append(button('更早的记录', 'quiet', 'history-earlier', () => readHistory(memory.itemId, current.next!, [...current.newer, current.before])));
    steps.append(button('收起历史', 'quiet', 'history-close', () => { open = null; history = null; paint(`${row(memory.itemId)} [data-learning-manage="history"]`); }));
    for (const step of Array.from(steps.querySelectorAll('button'))) step.disabled = busy;
    node.append(heading, list, steps);
    return node;
  };

  const editNode = (memory: Memory): HTMLElement => {
    const form = el('form', 'learning-rule-edit');
    form.dataset['memoryEdit'] = '';
    const field = (label: string, key: keyof typeof draft, rows: number, required: boolean): HTMLTextAreaElement => {
      const wrapper = el('label', undefined, label);
      const input = el('textarea');
      input.rows = rows; input.required = required; input.value = draft[key]; input.disabled = busy;
      input.dataset['memoryField'] = key;
      input.addEventListener('input', () => { draft[key] = input.value; });
      wrapper.append(input);
      form.append(wrapper);
      return input;
    };
    field(MEMORY_EDIT_LABELS.rule, 'rule', 2, true);
    field(MEMORY_EDIT_LABELS.conditions, 'conditions', 2, false);
    field(MEMORY_EDIT_LABELS.exceptions, 'exceptions', 2, false);
    const save = el('button', 'btn primary', MEMORY_EDIT_LABELS.save);
    save.type = 'submit'; save.disabled = busy;
    const cancel = button(MEMORY_EDIT_LABELS.cancel, 'quiet', 'cancel', () => { open = null; refusal = null; paint(`${row(memory.itemId)} [data-learning-manage="edit"]`); });
    cancel.disabled = busy;
    const buttons = el('div', 'button-row');
    buttons.append(save, cancel);
    form.append(el('p', 'field-note', MEMORY_ACTION_EFFECTS.edit), buttons);
    form.addEventListener('submit', (event) => { event.preventDefault(); change(memory, 'edit'); });
    form.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault(); event.stopPropagation(); cancel.click();
    });
    return form;
  };

  const confirmNode = (memory: Memory, action: 'freeze' | 'retire'): HTMLElement => {
    const strip = el('div', 'learning-rule-confirm');
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', action === 'retire' ? '删除审阅偏好' : '冻结审阅偏好');
    const confirm = button(action === 'retire' ? '确认删除' : '确认冻结', action === 'retire' ? 'danger' : 'primary', 'confirm', () => change(memory, action));
    const cancel = button('取消', 'quiet', 'cancel', () => { open = null; paint(`${row(memory.itemId)} [data-learning-manage="${action}"]`); });
    confirm.disabled = busy; cancel.disabled = busy;
    const buttons = el('div', 'button-row');
    buttons.append(confirm, cancel);
    strip.append(el('p', undefined, MEMORY_ACTION_EFFECTS[action]), buttons);
    strip.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel.click(); } });
    return strip;
  };

  const ruleNode = (memory: Memory): HTMLElement => {
    const item = el('article', 'learning-rule');
    item.dataset['backgroundMemory'] = memory.itemId;
    item.dataset['memoryState'] = memory.state;
    const head = el('div', 'learning-rule-head');
    const term = memoryStateTerm(memory.state);
    head.append(el('p', 'learning-rule-text', memory.rule), stateTerm(term.label, term.tone));
    item.append(head, el('p', 'learning-rule-meta', `${dimension(memory.editorialDimension)} · ${scope(memory)} · ${memoryOriginLabel(memory)}${technicalWords(` · ${memory.itemId} v${memory.ordinal}`)}`));
    if (memory.conditions.length > 0) item.append(el('p', 'learning-rule-detail', `适用条件：${memory.conditions.join('；')}`));
    if (memory.exceptions.length > 0) item.append(el('p', 'learning-rule-detail', `例外：${memory.exceptions.join('；')}`));
    const provenance = rules?.provenance.get(memory.versionId);
    item.append(el('p', 'field-note learning-rule-basis', `${memoryBasisLine(memory)} · ${localInstantLabel(memory.recordedAt)}`));
    if (provenance?.lastReview) item.append(el('p', 'field-note learning-rule-use', memoryLastReviewLine(provenance.lastReview, localInstantLabel)));
    item.append(...evidenceNodes(memory, provenance));
    const mine = open?.itemId === memory.itemId ? open.kind : null;
    const actions = el('div', 'button-row learning-rule-actions');
    for (const action of memoryActions(memory.state)) {
      const node = button(memoryActionLabel(action, memory.state), 'secondary', action, () => {
        refusal = null;
        if (action === 'deactivate' || action === 'restore') { change(memory, action); return; }
        open = { itemId: memory.itemId, kind: action };
        history = null;
        if (action === 'edit') draft = { rule: memory.rule, conditions: memory.conditions.join('\n'), exceptions: memory.exceptions.join('\n') };
        paint(action === 'edit' ? `${row(memory.itemId)} [data-memory-field="rule"]` : `${row(memory.itemId)} [data-learning-manage="cancel"]`);
      });
      node.title = MEMORY_ACTION_EFFECTS[action];
      node.disabled = busy;
      actions.append(node);
    }
    const past = button('查看历史', 'quiet', 'history', () => readHistory(memory.itemId, undefined, []));
    past.disabled = busy;
    actions.append(past);
    item.append(actions);
    if (mine === 'edit') item.append(editNode(memory));
    else if (mine === 'freeze' || mine === 'retire') item.append(confirmNode(memory, mine));
    else if (mine === 'history') item.append(historyNode(memory));
    if (mine !== null && mine !== 'history' && refusal !== null) {
      const alert = el('p', 'attention-note', refusal);
      alert.setAttribute('role', 'alert');
      item.append(alert);
    }
    return item;
  };

  const page = (next: string | undefined, before: Array<string | undefined>): void => {
    if (busy) return;
    busy = true;
    paint();
    const kept = { after, earlier };
    after = next; earlier = before; open = null; history = null;
    void readRules().then(() => {
      if (rules === null) { ({ after, earlier } = kept); status.textContent = MEMORY_STATUS.unavailable; }
    }).finally(() => { busy = false; if (section.isConnected) paint('[data-background-memories] h4'); });
  };

  const rulesNode = (): HTMLElement => {
    const node = el('div', 'learning-rules');
    node.dataset['backgroundMemories'] = '';
    node.dataset['memoryFilter'] = filter;
    const heading = el('h4', undefined, AUTOMATIC_RULES_HEADING);
    heading.tabIndex = -1;
    node.append(heading, el('p', 'field-note', AUTOMATIC_RULES_NOTE), filterChoices({
      label: '按状态查看', choices: MEMORY_STATE_FILTERS, value: filter, disabled: busy,
      change: (value) => { filter = value as Filter; page(undefined, []); },
    }));
    if (rules === null) {
      node.append(el('p', 'attention-note', MEMORY_STATUS.unavailable));
      return node;
    }
    if (rules.items.length === 0) {
      const empty = el('p', 'field-note', filter === '' && earlier.length === 0 ? MEMORY_STATUS.empty : MEMORY_STATUS.noneMatch);
      empty.dataset['learningEmpty'] = '';
      node.append(empty);
    }
    for (const memory of rules.items) node.append(ruleNode(memory));
    const next = rules.next;
    if (next !== null || earlier.length > 0) {
      const steps = el('div', 'button-row learning-rules-pages');
      if (earlier.length > 0) steps.append(button('上一页', 'secondary', 'rules-previous', () => page(earlier.at(-1), earlier.slice(0, -1))));
      if (next !== null) steps.append(button('下一页', 'secondary', 'rules-next', () => page(next, [...earlier, after])));
      for (const step of Array.from(steps.querySelectorAll('button'))) step.disabled = busy;
      node.append(steps);
    }
    return node;
  };

  const exclusionsNode = (): HTMLElement => {
    const node = el('details', 'learning-exclusions');
    node.dataset['learningExclusions'] = '';
    node.open = exclusionsOpen;
    node.dataset['exclusionsState'] = exclusions === undefined ? 'unread' : exclusions === null || queue === null ? 'unavailable' : 'ready';
    node.addEventListener('toggle', () => {
      exclusionsOpen = node.open;
      if (!node.open || exclusions !== undefined || node.dataset['exclusionsState'] === 'reading') return;
      node.dataset['exclusionsState'] = 'reading';
      void readExclusions().finally(() => { if (section.isConnected && !busy) paint(); });
    });
    node.append(el('summary', undefined, EXCLUSION_LABELS.summary));
    if (exclusions === undefined) {
      node.append(el('p', 'field-note', MEMORY_STATUS.loading));
      return node;
    }
    if (exclusions === null || queue === null) {
      node.append(el('p', 'attention-note', EXCLUSION_LABELS.unavailable));
      return node;
    }
    const shown = exclusions;
    const entries = queue.controlEntries;
    const set = (bookId: string, excluded: boolean, focus: string): void => act(
      () => api.changeEditorialLearning({ kind: 'book', bookId, excluded, expectedEntries: entries }),
      MEMORY_STATUS.loading, excluded ? EXCLUSION_LABELS.excluded : EXCLUSION_LABELS.restored, queueFailure, focus, true);
    if (shown.books.length === 0 && shown.offset === 0) node.append(el('p', 'field-note', EXCLUSION_LABELS.none));
    for (const book of shown.books) {
      const line = el('p', 'learning-exclusion', `《${book.title}》`);
      line.dataset['excludedBook'] = book.bookId;
      const restore = button(EXCLUSION_LABELS.restore, 'secondary', 'restore-book', () => set(book.bookId, false, '[data-learning-exclusions] summary'));
      restore.disabled = busy;
      line.append(restore);
      node.append(line);
    }
    if (shown.materials) node.append(el('p', 'field-note', EXCLUSION_LABELS.materials));
    if (shown.next !== null || shown.offset > 0) {
      const steps = el('div', 'button-row');
      const turn = (offset: number): void => { if (busy) return; busy = true; paint(); void readExclusions(offset).finally(() => { busy = false; if (section.isConnected) paint('[data-learning-exclusions] summary'); }); };
      if (shown.offset > 0) steps.append(button(EXCLUSION_LABELS.first, 'quiet', 'exclusions-first', () => turn(0)));
      if (shown.next !== null) steps.append(button(EXCLUSION_LABELS.more, 'quiet', 'exclusions-more', () => turn(shown.next!)));
      for (const step of Array.from(steps.querySelectorAll('button'))) step.disabled = busy;
      node.append(steps);
    }
    const candidates = names.books.filter((book) => !shown.books.some((excluded) => excluded.bookId === book.bookId));
    if (candidates.length > 0) {
      const form = el('div', 'learning-exclude');
      const choice = el('select');
      choice.setAttribute('aria-label', EXCLUSION_LABELS.choose);
      const none = el('option', undefined, EXCLUSION_LABELS.choose); none.value = ''; choice.append(none);
      for (const book of candidates) { const option = el('option', undefined, `《${book.title}》`); option.value = book.bookId; choice.append(option); }
      choice.value = candidates.some((book) => book.bookId === excludeChoice) ? excludeChoice : '';
      choice.disabled = busy;
      const exclude = button(EXCLUSION_LABELS.exclude, 'secondary', 'exclude-book', () => { const bookId = choice.value; excludeChoice = ''; set(bookId, true, '[data-learning-exclusions] summary'); });
      exclude.disabled = busy || choice.value === '';
      choice.addEventListener('change', () => { excludeChoice = choice.value; exclude.disabled = busy || choice.value === ''; });
      form.append(choice, exclude);
      node.append(form, el('p', 'field-note', EXCLUSION_LABELS.effect));
    }
    return node;
  };

  const refresh = async (): Promise<void> => {
    if (!section.isConnected) return;
    await readAll();
    if (section.isConnected && !busy) paint();
  };

  return {
    /** Whether a grant for automatic learning stands, as last read. */
    granted: (): boolean => queue !== null && queue.grant !== null && queue.state !== 'disabled' && queue.state !== 'awaiting-authorization',
    async load(): Promise<void> {
      section.replaceChildren(el('p', 'field-note', MEMORY_STATUS.loading));
      const [, global] = await Promise.all([readAll(), attempt(() => api.inspectGlobalAgent())]);
      if (global !== null) names = { books: global.books, categories: global.categories };
      if (section.isConnected) paint();
    },
    refresh,
  };
}
