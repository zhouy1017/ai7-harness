import type { ModelServiceSettingsProjection, ModelServiceSupportedEfforts, ReviewFindingProjection } from '../shared/protocol.js';
import type { ModelComparisonCondition, ModelComparisonItem, ModelComparisonPassage, ModelComparisonPreviewProjection, ModelComparisonProjection,
  ModelComparisonRendererApi } from '../shared/protocol/model-comparison.js';
import { modelServiceRuntimeBinding } from '../shared/protocol/model-service.js';
import { technicalLayerVisible } from './technical-layer.js';
import { graphemesOf } from '../shared/mark-anchor.js';
import type { RuntimeExecutionConfig } from '../shared/runtime-execution-config.js';
import { createSheet, sheetContent } from './components/sheet.js';
import { computeInlineRevisionDiff } from '../shared/inline-revision-diff.js';
import { effortChoices, MODEL_DEFAULT_EFFORT, paintEffortChoices } from './model-effort.js';
import { effortValueLabel, MODEL_DEFAULT_EFFORT_LABEL } from './model-effort-labels.js';
import * as words from './model-comparison-labels.js';
import type { StatusSetter } from './notifications.js';

/**
 * 换模型试读 (#1937; editor-surfaces §13.9, §14.2): a deliberate action beside a model finding. It opens one side panel that
 * says what would be read, by whom and under which conditions, sends only on 开始试读, and then shows both results beside each other.
 * Nothing here writes: 用这一条 hands the words to the card's own writing step, 对所选章节重做… opens the review sheet, and the chosen
 * model is this one reading's alone, never kept as a default or as the last choice.
 */
export type ComparedFinding = Pick<ReviewFindingProjection, 'findingId' | 'categoryId' | 'status' | 'chapterBlockId'>;

export interface ModelComparisonOptions {
  readonly api: ModelComparisonRendererApi;
  readonly root: HTMLElement;
  readonly settings: () => Promise<ModelServiceSettingsProjection>;
  readonly setStatus: StatusSetter;
  errorMessage(error: unknown, fallback: string): string;
  /** Opens the card's own writing step with these words; the editor changes or confirms them there. */
  use(finding: ComparedFinding, text: string, note: string): void;
  /** Puts focus on the card, whose own buttons still carry the first result. */
  returnToCard(finding: ComparedFinding): void;
  /** Draws the card again: a trial on its way or read there (`notice`), or its suggestion put aside while the names are hidden (`conceals`). */
  changed(findingId: string): void;
  /** Opens 新建审阅 for the finding's chapter and category, which estimates and asks again. */
  redo(finding: ComparedFinding): void;
}

export interface ModelComparison {
  /** The entry for the card's 「⋯」. */
  entry(reviewRunId: string, finding: ComparedFinding): HTMLButtonElement;
  /** What the card itself says of a trial the editor put aside: on its way, or read and not looked at yet. */
  notice(reviewRunId: string, finding: ComparedFinding): HTMLElement | null;
  /** Whether the card would tell which hidden reading is the first. */
  conceals(findingId: string): boolean;
  destroy(): void;
}

type Side = 'first' | 'second';
/** Trials by finding for the life of the window's document, so a card drawn again after leaving the page still shows one on its way. */
interface Trials { readonly states: Map<string, 'running' | 'ready'>; readonly watchers: Set<(findingId: string) => void> }
const trialsByDocument = new WeakMap<Document, Trials>();
interface Choice { readonly config: RuntimeExecutionConfig; readonly supported: ModelServiceSupportedEfforts | undefined; readonly route: string }

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(className: string, label: string, action: string, press: () => void): HTMLButtonElement {
  const control = el('button', className, label);
  control.type = 'button';
  control.dataset['modelComparison'] = action;
  control.addEventListener('click', press);
  return control;
}
function note(text: string, kind: string, attention = false): HTMLElement {
  const line = el('p', attention ? 'model-comparison-note is-attention' : 'model-comparison-note', text);
  line.dataset['modelComparison'] = kind;
  return line;
}
function field(label: string, control: HTMLElement): HTMLElement {
  const wrap = el('label', 'model-comparison-field');
  wrap.append(el('span', undefined, label), control);
  return wrap;
}

function passages(list: readonly ModelComparisonPassage[], omitted: number, title: string): HTMLElement {
  const section = el('section', 'model-comparison-passages');
  section.dataset['modelComparison'] = 'passages';
  section.append(el('h4', undefined, title));
  for (const passage of list) section.append(el('p', 'model-comparison-quiet', words.comparisonPassageName(passage.position, passage.role === 'related')), el('blockquote', undefined, passage.text));
  if (omitted > 0) section.append(note(words.comparisonOmitted(omitted), 'omitted', true));
  return section;
}

/** One passage with a change marked in place: what goes struck through, what comes underlined (#1958). */
function changedWords(before: string, after: string): Node[] {
  const nodes: Node[] = [], words = graphemesOf(before);
  let at = 0;
  for (const diff of computeInlineRevisionDiff(before, after)) {
    if (diff.fromGrapheme > at) nodes.push(document.createTextNode(words.slice(at, diff.fromGrapheme).join('')));
    if (diff.beforeText !== '') nodes.push(el('del', 'finding-feedback-removed', diff.beforeText));
    if (diff.afterText !== '') nodes.push(el('ins', 'finding-feedback-added', diff.afterText));
    at = diff.toGrapheme;
  }
  if (at < words.length) nodes.push(document.createTextNode(words.slice(at).join('')));
  return nodes;
}

const conditionWords = (condition: ModelComparisonCondition, side: Side): string =>
  condition.id !== 'effort' || condition[side] === MODEL_DEFAULT_EFFORT_LABEL ? condition[side] : effortValueLabel(condition[side]);

function conditionTable(entries: readonly ModelComparisonCondition[]): HTMLElement {
  const rows = el('dl', 'model-comparison-facts');
  for (const entry of entries) {
    const detail = el('dd'), first = conditionWords(entry, 'first'), second = conditionWords(entry, 'second');
    detail.dataset['condition'] = entry.id;
    detail.dataset['state'] = entry.state;
    detail.append(...(first === second ? [el('span', undefined, first)] : [el('span', undefined, `${words.COMPARISON_FIRST}：${first}`), el('span', undefined, `${words.COMPARISON_SECOND}：${second}`)]),
      el('span', 'model-comparison-state', words.COMPARISON_CONDITION_STATES[entry.state]));
    rows.append(el('dt', undefined, entry.label), detail);
  }
  return rows;
}

/** What differs is listed where it is read; the whole record of both readings stays one step away. */
function conditions(facts: Pick<ModelComparisonPreviewProjection, 'conditions' | 'verdict'>): HTMLElement {
  const section = el('section', 'model-comparison-conditions');
  section.dataset['verdict'] = facts.verdict;
  section.append(note(words.COMPARISON_VERDICTS[facts.verdict], 'verdict', facts.verdict === 'not-comparable'));
  if (facts.verdict === 'not-comparable') section.append(el('p', 'model-comparison-quiet', words.COMPARISON_NOT_COMPARABLE_WHY));
  const listed = facts.conditions.filter((entry) => entry.state === 'different' || entry.state === 'to-check');
  if (listed.length > 0) section.append(conditionTable(listed));
  const all = el('details');
  all.append(el('summary', undefined, words.COMPARISON_CONDITIONS), conditionTable(facts.conditions));
  section.append(all);
  return section;
}

export function createModelComparison(options: ModelComparisonOptions): ModelComparison {
  const { api } = options;
  const sheet = createSheet('model-comparison');
  sheet.setAttribute('aria-label', words.COMPARISON_HEADING);
  options.root.append(sheet);
  let destroyed = false, hideNames = false, concealed: string | null = null;
  const shared: Trials = trialsByDocument.get(document) ?? { states: new Map(), watchers: new Set() }, trials = shared.states;
  trialsByDocument.set(document, shared);
  const redraw = (findingId: string): void => options.changed(findingId);
  shared.watchers.add(redraw);
  const trialKey = (reviewRunId: string, findingId: string): string => `${reviewRunId}/${findingId}`;
  const conceal = (findingId: string | null): void => {
    const before = concealed;
    concealed = findingId;
    for (const id of new Set([before, findingId])) if (id !== null && before !== findingId) options.changed(id);
  };
  const setTrial = (reviewRunId: string, findingId: string, state: 'running' | 'ready' | null): void => {
    const key = trialKey(reviewRunId, findingId);
    if ((trials.get(key) ?? null) === state) return;
    if (state === null) trials.delete(key); else trials.set(key, state);
    // Whichever page shows the card now is told, the one the trial was started from or the one drawn since.
    for (const watcher of shared.watchers) watcher(findingId);
  };
  /** Advances with every opening, choice and close: an answer that belongs to an earlier one paints nothing. */
  let generation = 0;
  const here = (ticket: number): boolean => !destroyed && generation === ticket && sheet.open;
  let shownFor: ComparedFinding | null = null;
  /** `next` takes the focus itself where something on the card or another sheet follows. */
  const close = (next = false): void => {
    generation += 1;
    // Where the card was drawn again meanwhile, the control the panel was opened from is gone: its card takes the focus.
    const held = sheet.contains(document.activeElement);
    conceal(null);
    sheet.close();
    // The page still names the hidden control as focused until it is drawn again, so a focus left inside the closed panel is a lost one.
    const now = document.activeElement;
    if (!next && held && shownFor !== null && (now === null || now === document.body || sheet.contains(now))) options.returnToCard(shownFor);
  };
  sheet.addEventListener('cancel', (event) => { event.preventDefault(); close(); });

  const paint = (body: readonly HTMLElement[], controls: readonly HTMLElement[]): void => {
    const foot = el('div', 'button-row');
    foot.append(...controls);
    // The control just pressed goes with what it belonged to. The panel itself takes the focus then: never the page, and never a
    // button a repeated key would press. Focus the editor has meanwhile put elsewhere stays there.
    const held = sheet.contains(document.activeElement);
    sheetContent(sheet, el('h3', undefined, words.COMPARISON_HEADING), body, foot);
    if (held && !sheet.contains(document.activeElement)) sheet.focus({ preventScroll: true });
  };

  // ---- before a start --------------------------------------------------------------------------------

  /** The models of every usable connection but the one that read first. */
  function modelChoices(settings: ModelServiceSettingsProjection, first: ModelComparisonPreviewProjection['first']): { select: HTMLSelectElement; choices: Choice[] } {
    const select = el('select'), choices: Choice[] = [], none = el('option', undefined, words.COMPARISON_MODEL_PLACEHOLDER);
    select.dataset['modelComparison'] = 'model';
    none.value = '';
    select.append(none);
    for (const { route, channelLabel, models } of settings.channels) {
      const connection = route === null ? undefined : settings.routeChoice.routes.find((entry) => entry.route === route)?.connection;
      if (route === null || connection == null || connection.credentialOperationState !== 'ready') continue;
      const group = el('optgroup');
      group.label = channelLabel;
      for (const model of models) {
        const runtime = modelServiceRuntimeBinding(route, model.modelId, 'main');
        if (runtime === undefined || channelLabel === first.providerLabel && model.modelLabel === first.modelLabel) continue;
        // Two connections may carry a model of one name: the one who receives the words is told before the choice, not after it.
        const option = el('option', undefined, words.comparisonModelOption(model.modelLabel, channelLabel));
        option.value = String(choices.length);
        choices.push({ config: { modelConnectionId: connection.connectionId, modelId: model.modelId }, supported: model.supportedEfforts, route: runtime.route });
        group.append(option);
      }
      if (group.children.length > 0) select.append(group);
    }
    return { select, choices };
  }

  async function prepare(reviewRunId: string, finding: ComparedFinding): Promise<void> {
    const ticket = ++generation, identity = { reviewRunId, findingId: finding.findingId };
    const cancel = button('quiet', words.COMPARISON_CANCEL, 'cancel', () => close());
    paint([note(words.COMPARISON_LOADING, 'loading')], [cancel]);
    let settings: ModelServiceSettingsProjection, preview: ModelComparisonPreviewProjection;
    try { [settings, preview] = await Promise.all([options.settings(), api.previewModelComparison(identity)]); } catch (error) {
      if (here(ticket)) paint([note(options.errorMessage(error, words.COMPARISON_LOAD_FAILED), 'load-failed', true)], [button('secondary', words.COMPARISON_REREAD, 'reread', () => void prepare(reviewRunId, finding)), cancel]);
      return;
    }
    if (!here(ticket)) return;
    const { select, choices } = modelChoices(settings, preview.first);
    const efforts = el('select'), effortNote = el('p', 'model-comparison-quiet'), effortField = field(words.COMPARISON_EFFORT, efforts), facts = el('div', 'model-comparison-chosen');
    efforts.dataset['modelComparison'] = 'effort';
    const hide = el('label', 'model-comparison-hide'), box = el('input');
    box.type = 'checkbox';
    box.checked = hideNames;
    box.dataset['modelComparison'] = 'hide-names';
    box.addEventListener('change', () => { hideNames = box.checked; });
    hide.append(box, el('span', undefined, words.COMPARISON_HIDE_NAMES));
    let ready: { readonly config: RuntimeExecutionConfig; readonly receipt: string } | null = null;
    const start = button('primary', words.COMPARISON_START, 'start', () => { if (ready !== null) void read(reviewRunId, finding, ready.config, ready.receipt); });
    const show = (next: ModelComparisonPreviewProjection, config: RuntimeExecutionConfig | null): void => {
      ready = config !== null && next.receipt !== null ? { config, receipt: next.receipt } : null;
      start.disabled = ready === null;
      facts.replaceChildren(...(next.blocked === null ? [] : [note(next.blocked, 'blocked', config !== null)]), ...(next.second === null ? [] : [note(words.comparisonRecipientLine(next.second.providerLabel, next.second.modelLabel), 'recipient'),
        note(words.comparisonUsageLine(next.expectedUsage === null ? null : next.expectedUsage.toLocaleString('zh-CN')), 'usage'), conditions(next)]));
    };
    const choose = async (): Promise<void> => {
      const choice = select.value === '' ? undefined : choices[Number(select.value)], asked = ++generation;
      effortField.hidden = effortNote.hidden = choice === undefined;
      if (choice === undefined) { show(preview, null); return; }
      ready = null;
      start.disabled = true;
      facts.replaceChildren(note(words.COMPARISON_LOADING, 'loading'));
      const config = { ...choice.config, reasoningEffort: efforts.value === '' ? MODEL_DEFAULT_EFFORT : efforts.value };
      try {
        const next = await api.previewModelComparison({ ...identity, executionConfig: config });
        if (here(asked)) show(next, config);
      } catch (error) { if (here(asked)) facts.replaceChildren(note(options.errorMessage(error, words.COMPARISON_LOAD_FAILED), 'load-failed', true)); }
    };
    select.addEventListener('change', () => {
      const choice = select.value === '' ? undefined : choices[Number(select.value)];
      if (choice !== undefined) paintEffortChoices(efforts, effortNote, effortChoices(choice.supported, null, choice.route));
      void choose();
    });
    efforts.addEventListener('change', () => void choose());
    effortField.hidden = effortNote.hidden = true;
    const chooser = el('section', 'model-comparison-choice');
    if (choices.length === 0) chooser.append(note(words.COMPARISON_NO_MODEL, 'no-model', true)); else chooser.append(field(words.COMPARISON_MODEL, select), effortField, effortNote, hide);
    paint([note(words.COMPARISON_SCOPE, 'scope'), passages(preview.passages, preview.omittedPassages, words.COMPARISON_PASSAGES), chooser, facts], [start, cancel]);
    show(preview, null);
    if (choices.length > 0 && (sheet.contains(document.activeElement) || document.activeElement === document.body)) select.focus({ preventScroll: true });
  }

  // ---- the one request -------------------------------------------------------------------------------

  /** Findings whose trial the editor stopped: the stop's own answer says what came of it, not the refusal of the start it ended, in whichever order they arrive. */
  const stopping = new Set<string>();

  /** A trial on its way since `since`, with its one way to stop. */
  function running(reviewRunId: string, finding: ComparedFinding, since: number, after: readonly HTMLElement[] = []): void {
    const status = note(words.COMPARISON_RUNNING, 'running');
    status.setAttribute('role', 'status');
    const halt = button('secondary', words.COMPARISON_STOP, 'stop', () => void stop(halt, reviewRunId, finding, since));
    paint([note(words.COMPARISON_SCOPE, 'scope'), status, el('p', 'model-comparison-quiet', words.COMPARISON_STOP_NOTE), ...after], [halt, button('quiet', words.COMPARISON_CLOSE, 'close', () => close())]);
  }

  async function stop(halt: HTMLButtonElement, reviewRunId: string, finding: ComparedFinding, since: number): Promise<void> {
    if (halt.getAttribute('aria-disabled') === 'true') return;
    const ticket = generation;
    halt.setAttribute('aria-disabled', 'true');
    halt.textContent = words.COMPARISON_STOPPING;
    stopping.add(finding.findingId);
    try {
      const { comparison } = await api.stopModelComparison({ reviewRunId, findingId: finding.findingId });
      if (destroyed) return;
      // It may have finished before the press was heard: then its own answer has been shown or announced.
      if (!here(ticket)) { if (comparison?.outcome !== 'completed') options.setStatus(words.COMPARISON_STOPPED); else if (!sheet.open) options.setStatus(words.COMPARISON_READY); }
      else if (comparison !== null && Date.parse(comparison.startedAt) >= since) result(reviewRunId, finding, comparison);
      else paint([note(words.COMPARISON_STOPPED_UNSENT, 'stopped')], [button('secondary', words.COMPARISON_AGAIN, 'again', () => void prepare(reviewRunId, finding)), button('quiet', words.COMPARISON_CLOSE, 'close', () => close())]);
    } catch (error) {
      stopping.delete(finding.findingId);
      if (destroyed) return;
      halt.removeAttribute('aria-disabled');
      halt.textContent = words.COMPARISON_STOP;
      options.setStatus(options.errorMessage(error, words.COMPARISON_STOP_FAILED), 'error');
    }
  }

  async function read(reviewRunId: string, finding: ComparedFinding, executionConfig: RuntimeExecutionConfig, receipt: string): Promise<void> {
    const ticket = ++generation, identity = { reviewRunId, findingId: finding.findingId }, startedAt = Date.now();
    stopping.delete(finding.findingId);
    running(reviewRunId, finding, startedAt);
    setTrial(reviewRunId, finding.findingId, 'running');
    let seen = false;
    try {
      const comparison = await api.startModelComparison({ ...identity, clientCommandId: crypto.randomUUID(), executionConfig, receipt });
      seen = here(ticket) || stopping.has(finding.findingId) && sheet.open;
      setTrial(reviewRunId, finding.findingId, seen ? null : 'ready');
      if (destroyed) return;
      if (here(ticket)) result(reviewRunId, finding, comparison); else if (!stopping.has(finding.findingId)) options.setStatus(words.COMPARISON_READY);
    } catch (error) {
      setTrial(reviewRunId, finding.findingId, null);
      if (destroyed || stopping.has(finding.findingId)) return;
      const said = options.errorMessage(error, words.COMPARISON_START_FAILED);
      if (!here(ticket)) { options.setStatus(said, 'error'); return; }
      // What was sent is the record's to say: it is read back, and nothing is asked again from here.
      const latest = await api.inspectModelComparison(identity).catch(() => null);
      if (!here(ticket)) return;
      if (latest?.comparison != null && Date.parse(latest.comparison.startedAt) >= startedAt) result(reviewRunId, finding, latest.comparison);
      else paint([note(said, 'start-failed', true)], [button('secondary', words.COMPARISON_AGAIN, 'again', () => void prepare(reviewRunId, finding)), button('quiet', words.COMPARISON_CLOSE, 'close', () => close())]);
    }
  }

  // ---- both results ----------------------------------------------------------------------------------

  function result(reviewRunId: string, finding: ComparedFinding, comparison: ModelComparisonProjection): void {
    generation += 1;
    const again = button('secondary', words.COMPARISON_AGAIN, 'again', () => void prepare(reviewRunId, finding)), end = button('quiet', words.COMPARISON_END, 'end', () => close());
    const readPassages = passages(comparison.passages, comparison.omittedPassages, words.COMPARISON_PASSAGES_READ);
    if (comparison.outcome === 'running') { running(reviewRunId, finding, Date.parse(comparison.startedAt), [readPassages]); return; }
    if (comparison.outcome !== 'completed') {
      const said = { 'outcome-unknown': words.COMPARISON_UNKNOWN, unreadable: words.COMPARISON_UNREADABLE, failed: words.comparisonFailed(comparison.failure) }[comparison.outcome];
      paint([note(said, comparison.outcome, true), readPassages], comparison.outcome === 'outcome-unknown' ? [end] : [again, end]);
      return;
    }
    const hidden = hideNames, sameName = comparison.first.recipient.modelLabel === comparison.second.recipient.modelLabel;
    conceal(hidden ? finding.findingId : null);
    // Hidden names say nothing by their place either: which reading stands left follows the record's own random identity.
    const sides: readonly Side[] = hidden && Number.parseInt(comparison.comparisonId.slice(0, 1), 16) % 2 === 1 ? ['second', 'first'] : ['first', 'second'];
    const nameOf = (side: Side): string => hidden ? words.COMPARISON_HIDDEN_NAMES[sides.indexOf(side) === 0 ? 0 : 1]
      : `${side === 'first' ? words.COMPARISON_FIRST : words.COMPARISON_SECOND} · ${sameName ? words.comparisonModelOption(comparison[side].recipient.modelLabel, comparison[side].recipient.providerLabel) : comparison[side].recipient.modelLabel}`;
    const itemOf = (side: Side, id: string): ModelComparisonItem | undefined => comparison[side].items.find((item) => item.itemId === id);

    const useControl = (side: Side, item: ModelComparisonItem): HTMLElement | null => {
      if (comparison.stale || finding.status !== 'pending') return null;
      if (side === 'first') return item.itemId !== finding.findingId ? null : button('secondary', words.COMPARISON_USE, 'use-first', () => { close(true); options.returnToCard(finding); });
      if (comparison.usable.some((entry) => entry.itemId === item.itemId)) return button('secondary', words.COMPARISON_USE, 'use', () => void use(reviewRunId, finding, comparison.comparisonId, item.itemId));
      return item.replacement === null ? null : el('p', 'model-comparison-quiet', words.COMPARISON_NOT_USABLE);
    };
    /** `item`'s proposal over the words the row quotes, so a shorter quotation of the same place still reads as that place. */
    const over = (item: ModelComparisonItem, quoted: ModelComparisonItem): string => {
      const quote = graphemesOf(quoted.quote), at = item.fromGrapheme - quoted.fromGrapheme;
      return item.blockId !== quoted.blockId || at < 0 || item.toGrapheme > quoted.toGrapheme ? item.replacement! : [...quote.slice(0, at), item.replacement!, ...quote.slice(at + item.toGrapheme - item.fromGrapheme)].join('');
    };
    const cell = (side: Side, item: ModelComparisonItem | undefined, quoted: ModelComparisonItem): HTMLElement => {
      const column = el('div', 'model-comparison-side');
      if (!hidden) column.dataset['side'] = side;
      column.append(el('p', 'model-comparison-side-name', nameOf(side)));
      if (item === undefined) { column.append(el('p', 'model-comparison-quiet', words.COMPARISON_NOT_MENTIONED)); return column; }
      const text = el('p', 'model-comparison-replacement');
      if (item.replacement === null) text.append(words.COMPARISON_NO_REPLACEMENT);
      else if (over(item, quoted) === '') text.append(words.COMPARISON_DELETE);
      // What this reading changes in the manuscript's own words, marked as the feedback comparison marks it.
      else text.append(...changedWords(quoted.quote, over(item, quoted)));
      column.append(el('p', 'model-comparison-quiet', item.severityLabel), text, el('p', 'model-comparison-reason', item.note));
      if (item.touchesKept !== null) column.append(note(words.comparisonTouches(item.touchesKept), 'touches-kept', true));
      const control = useControl(side, item);
      if (control !== null) column.append(control);
      return column;
    };
    const row = (first: ModelComparisonItem | undefined, second: ModelComparisonItem | undefined, sameWording: boolean): HTMLElement => {
      const section = el('section', 'model-comparison-row'), columns = el('div', 'model-comparison-columns'), pair = { first, second };
      section.dataset['modelComparison'] = 'row';
      const quoted = [first, second].filter((item) => item !== undefined).sort((a, b) => b.quote.length - a.quote.length)[0]!;
      columns.append(...sides.map((side) => cell(side, pair[side], quoted)));
      section.append(el('p', 'model-comparison-quiet', words.COMPARISON_QUOTE), el('blockquote', undefined, quoted.quote), columns);
      if (sameWording && first?.replacement != null) section.append(el('p', 'model-comparison-quiet', words.COMPARISON_SAME_WORDING));
      return section;
    };
    const rows = [...comparison.pairs.map((pair) => row(itemOf('first', pair.firstItemId), itemOf('second', pair.secondItemId), pair.sameWording)),
      ...comparison.onlyFirst.map((id) => row(itemOf('first', id), undefined, false)), ...comparison.onlySecond.map((id) => row(undefined, itemOf('second', id), false))];
    const all = [...comparison.first.items, ...comparison.second.items];
    const manual = el('section', 'model-comparison-manual');
    if (comparison.manualSteps.length > 0) {
      const list = el('ul');
      for (const step of comparison.manualSteps) list.append(el('li', undefined, step));
      manual.append(el('h4', undefined, words.COMPARISON_MANUAL), list);
    }
    paint([note(words.COMPARISON_SCOPE, 'scope'), ...(comparison.stale ? [note(words.COMPARISON_STALE, 'stale', true)] : []),
      // The conditions and what is left to do speak of 第一次 and 这次, so they wait for the names too.
      ...(hidden ? [] : [conditions(comparison)]),
      ...(!hidden && technicalLayerVisible ? [note(comparison.usage == null ? '本次实际用量未提供' : `本次实际用量 ${(comparison.usage.inputTokens + comparison.usage.outputTokens).toLocaleString('zh-CN')} Token（读入 ${comparison.usage.inputTokens}，回答 ${comparison.usage.outputTokens}）`, 'actual')] : []), ...(rows.length === 0 ? [note(words.COMPARISON_NOTHING_FOUND, 'nothing')] : rows),
      ...(all.some((item) => item.replacement !== null) && all.every((item) => item.touchesKept === null) ? [note(words.COMPARISON_KEPT_ALONE, 'kept')] : []), ...(hidden ? [] : [manual]), readPassages],
    [...(hidden ? [button('secondary', words.COMPARISON_SHOW_NAMES, 'show-names', () => { hideNames = false; result(reviewRunId, finding, comparison); })] : []),
      ...(finding.chapterBlockId === null ? [] : [button('secondary', words.COMPARISON_REDO, 'redo', () => { close(true); options.redo(finding); })]), again, end]);
  }

  /** The record is read once more before its words reach the card, so nothing of an earlier text is handed on. */
  async function use(reviewRunId: string, finding: ComparedFinding, comparisonId: string, itemId: string): Promise<void> {
    const ticket = generation, latest = await api.inspectModelComparison({ reviewRunId, findingId: finding.findingId }).catch(() => null);
    if (!here(ticket)) return;
    const comparison = latest?.comparison ?? null, entry = comparison?.comparisonId === comparisonId ? comparison.usable.find((candidate) => candidate.itemId === itemId) : undefined;
    if (entry !== undefined) { close(true); options.use(finding, entry.text, entry.note); return; }
    options.setStatus(words.COMPARISON_USE_MOVED, 'error');
    if (comparison !== null) result(reviewRunId, finding, comparison);
  }

  async function open(reviewRunId: string, finding: ComparedFinding): Promise<void> {
    if (destroyed) return;
    const ticket = ++generation;
    shownFor = finding;
    conceal(null);
    paint([note(words.COMPARISON_LOADING, 'loading')], [button('quiet', words.COMPARISON_CANCEL, 'cancel', () => close())]);
    sheet.show();
    const latest = await api.inspectModelComparison({ reviewRunId, findingId: finding.findingId }).catch(() => null);
    if (!here(ticket)) return;
    if (trials.get(trialKey(reviewRunId, finding.findingId)) === 'ready') setTrial(reviewRunId, finding.findingId, null);
    if (latest?.comparison != null) result(reviewRunId, finding, latest.comparison); else await prepare(reviewRunId, finding);
  }

  return {
    entry: (reviewRunId, finding) => button('quiet', words.COMPARISON_ENTRY, 'entry', () => void open(reviewRunId, finding)),
    notice: (reviewRunId, finding) => {
      const state = trials.get(trialKey(reviewRunId, finding.findingId));
      if (state === undefined) return null;
      const line = el('p', 'review-finding-state review-finding-trial', state === 'running' ? words.COMPARISON_CARD_RUNNING : words.COMPARISON_CARD_READY);
      line.append(' ', button('quiet', words.COMPARISON_CARD_OPEN, 'card-open', () => void open(reviewRunId, finding)));
      return line;
    },
    conceals: (findingId) => concealed === findingId,
    destroy() { destroyed = true; shared.watchers.delete(redraw); generation += 1; if (sheet.open) sheet.close(); sheet.remove(); },
  };
}
