import type { NativeWebSourceRecord, RunReportNativeWebProjection } from '../shared/protocol/native-web.js';
import { sourceLinkControls, type SourceLinkApi } from './source-link.js';
import { technicalDisclosure } from './technical-layer.js';
import {
  NATIVE_WEB_HEADING,
  NATIVE_WEB_SOURCES_NOTE,
  NATIVE_WEB_STEPS_HEADING,
  NATIVE_WEB_SUGGESTIONS_MISSING,
  NATIVE_WEB_SUGGESTIONS_UNAVAILABLE,
  NATIVE_WEB_SWITCH,
  NATIVE_WEB_UNVERIFIED,
  NATIVE_WEB_UNVERIFIED_NOTE,
  nativeAbilityFailed,
  nativeAbilityLine,
  nativeChargesLine,
  nativeCitedLine,
  nativeSourceKindNote,
  nativeSourceName,
  nativeStepPlace,
  nativeStepStates,
  nativeUnreadPageLine,
  nativeUnverifiedLine,
  type NativeWebAbilityName,
  type NativeWebStep,
  type NativeWebUnverifiedLine,
} from './native-web-labels.js';

/**
 * The Run Report's section on the model's own web search and page reading (ADR 0110, Issue #1771): where each came from and
 * how it fared, the parts that stay 未能联网核实, what the tools were charged for, and each step's sources under the part of
 * the work it answered. Nothing here opens an address or sends anything by itself. The one thing that starts work is the
 * editor's press on a switch the service offered for this Run, and that starts a task of its own.
 */
export type NativeWebSwitchTarget =
  | { readonly source: 'configured-backend'; readonly backendId: string }
  | { readonly source: 'this-computer' }
  | { readonly source: 'setup-required'; readonly backendId: string | null };

export interface NativeWebSwitchOffer {
  readonly ability: NativeWebAbilityName;
  readonly to: NativeWebSwitchTarget;
  /** The offer exactly as read; it goes back with the press. */
  readonly digest: string;
}

export type NativeWebSwitchResult =
  | { readonly outcome: 'started'; readonly task: { readonly kind: string; readonly ref: string } }
  | { readonly outcome: 'stale' }
  | { readonly outcome: 'not-permitted' }
  | { readonly outcome: 'setup-required'; readonly backendId: string | null };

export interface NativeWebSwitching {
  /** What pressing would do now, read when the report is opened. */
  inspect(runRecordId: string): Promise<{ readonly offers: ReadonlyArray<NativeWebSwitchOffer> }>;
  /** One deliberate press. Repeating `clientCommandId` answers as the first press did. */
  switchTo(input: { runRecordId: string; ability: NativeWebAbilityName; digest: string; clientCommandId: string }): Promise<NativeWebSwitchResult>;
  openSearchSettings?(): void;
  onStarted?(task: { readonly kind: string; readonly ref: string }): void;
}

/** Google's Search Suggestions for one step, handed whole to the owner of their isolated display. This module never parses or inserts `html`. */
export interface SearchSuggestionsMountInput {
  readonly html: string;
  readonly runRecordId: string;
  readonly stepIndex: number;
  readonly unitOrdinal: number | null;
  readonly claimId: string | null;
  readonly attemptIndex: number;
}
/** Answers the element that shows the suggestions in isolation, or `null` when it cannot show them. */
export type SearchSuggestionsMount = (input: SearchSuggestionsMountInput) => HTMLElement | null;

export interface NativeWebReportOptions {
  /** The Run the report records: a review category's own ledger Run, never the review as a whole. */
  readonly runRecordId: string;
  readonly report: Omit<RunReportNativeWebProjection, 'steps'> & {
    /** Absent in a report recorded before failures were listed part by part. */
    readonly unverified?: ReadonlyArray<NativeWebUnverifiedLine>;
    readonly steps: ReadonlyArray<NativeWebStep & { readonly retries?: ReadonlyArray<NativeWebAbilityName> }>;
  };
  readonly switching?: NativeWebSwitching;
  readonly mountSearchSuggestions?: SearchSuggestionsMount;
  readonly api?: SourceLinkApi;
}

const STEPS_PER_PAGE = 30;
const ABILITIES = ['search', 'read'] as const;

type Settled = NativeWebSwitchResult | { readonly outcome: 'failed' };
// A press in flight, by Run and ability: a control drawn again while it runs starts disabled and hears the same answer.
const presses = new Map<string, Set<(settled: Settled) => void>>();
// One command id per offer until the service answers, so a press repeated after a lost answer is the same command.
const commands = new Map<string, string>();
// A switch that started its task stays pressed however often the report is drawn again.
const started = new Set<string>();

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (tag === 'button') node.className = `${node.className} btn`.trim();
  return node;
}

const sameSource = (left: NativeWebSourceRecord, right: NativeWebSourceRecord): boolean =>
  left.url === right.url && left.title === right.title && left.kind === right.kind;

function sourceItem(source: NativeWebSourceRecord, ranges: ReadonlyArray<{ readonly start: number; readonly end: number } | null>, api: SourceLinkApi | undefined): HTMLElement {
  const item = el('li', 'native-web-source');
  item.dataset['sourceKind'] = source.kind;
  const kind = nativeSourceKindNote(source.kind);
  const heading = el('p', 'native-web-source-heading');
  heading.append(el('strong', undefined, nativeSourceName(source)));
  if (kind !== null) heading.append(' · ', el('span', 'field-note', kind));
  item.append(heading);
  // Only a page's own address is offered, through the guarded controls; a redirect or a feed is named and nothing more.
  if (source.kind === 'page' && source.url !== null) item.append(sourceLinkControls({ address: source.url, identity: null, ...(api === undefined ? {} : { api }) }));
  if (ranges.length > 0) {
    const cited = el('p', 'native-web-cited', nativeCitedLine(ranges));
    cited.dataset['citationRanges'] = ranges.map((range) => range === null ? 'unplaced' : `${range.start}-${range.end}`).join(',');
    item.append(cited);
  }
  return item;
}

function stepItem(step: NativeWebReportOptions['report']['steps'][number], stepIndex: number, options: NativeWebReportOptions): HTMLElement {
  const item = el('li', 'native-web-step');
  item.dataset['nativeWebStep'] = String(stepIndex);
  if (step.unitOrdinal !== null) item.dataset['unitOrdinal'] = String(step.unitOrdinal);
  if (step.claimId !== null) item.dataset['claimId'] = step.claimId;
  const heading = el('p', 'native-web-step-heading');
  heading.append(el('strong', undefined, nativeStepPlace(step)), ` · ${nativeStepStates(step)}`);
  item.append(heading);
  for (const failure of step.failures) {
    const line = nativeUnreadPageLine(failure);
    if (line !== null) item.append(el('p', 'native-web-unread', line));
  }
  // Every source once, each with the places the answer cites it; a citation of a source the step did not list keeps its own row.
  const sources = [...step.sources];
  for (const citation of step.citations) if (!sources.some((source) => sameSource(source, citation.source))) sources.push(citation.source);
  if (sources.length > 0) {
    const list = el('ul', 'native-web-sources');
    for (const source of sources) list.append(sourceItem(source, step.citations.filter((citation) => sameSource(citation.source, source)).map((citation) => citation.answer), options.api));
    item.append(list);
  }
  const suggestions = step.searchSuggestions;
  if (suggestions?.state === 'missing') {
    const missing = el('p', 'field-note native-web-suggestions', NATIVE_WEB_SUGGESTIONS_MISSING);
    missing.dataset['nativeWebSuggestions'] = 'missing';
    item.append(missing);
  } else if (suggestions?.state === 'provided') {
    let shown: HTMLElement | null = null;
    try {
      shown = options.mountSearchSuggestions?.({ html: suggestions.html, runRecordId: options.runRecordId, stepIndex,
        unitOrdinal: step.unitOrdinal, claimId: step.claimId, attemptIndex: step.attemptIndex }) ?? null;
    } catch { shown = null; }
    const holder = shown === null ? el('p', 'field-note native-web-suggestions', NATIVE_WEB_SUGGESTIONS_UNAVAILABLE) : el('div', 'native-web-suggestions');
    holder.dataset['nativeWebSuggestions'] = shown === null ? 'unavailable' : 'provided';
    if (shown !== null) holder.append(shown);
    item.append(holder);
  }
  return item;
}

/** A step is listed when it says more than that it ran: a state other than success, an unread page, a source or a suggestion duty. */
function worthListing(step: NativeWebReportOptions['report']['steps'][number]): boolean {
  return step.sources.length > 0 || step.citations.length > 0 || step.failures.length > 0 || step.searchSuggestions !== null ||
    ABILITIES.some((name) => step.states[name] !== undefined && step.states[name] !== 'worked');
}

export function nativeWebReport(options: NativeWebReportOptions): { readonly node: HTMLElement; opened(): void } {
  const { report, runRecordId, switching } = options;
  const section = el('section', 'native-web-report');
  section.dataset['nativeWebReport'] = runRecordId;
  section.append(el('h5', undefined, NATIVE_WEB_HEADING));
  for (const name of ABILITIES) {
    const line = el('p', 'native-web-ability', nativeAbilityLine(name, report[name]));
    line.dataset['nativeWebAbility'] = name;
    line.dataset['nativeWebSource'] = report[name].source;
    if (report[name].state !== null) line.dataset['nativeWebState'] = report[name].state;
    section.append(line);
  }

  // 未能联网核实 is said once, for the parts the report lists; an older report lists none, so its failed abilities stand for them.
  const parts = report.unverified?.map(nativeUnverifiedLine)
    ?? ABILITIES.filter((name) => nativeAbilityFailed(report[name])).map((name) => nativeAbilityLine(name, report[name]));
  let switchArea: HTMLElement | null = null;
  if (parts.length > 0) {
    const block = el('div', 'attention-note native-web-unverified');
    block.dataset['nativeWebUnverified'] = String(parts.length);
    const lead = el('p');
    lead.append(el('strong', undefined, NATIVE_WEB_UNVERIFIED), `：${NATIVE_WEB_UNVERIFIED_NOTE}`);
    const list = el('ul');
    for (const part of parts) list.append(el('li', undefined, part));
    block.append(lead, list);
    if (switching !== undefined) {
      switchArea = el('div', 'native-web-switch');
      switchArea.dataset['nativeWebSwitch'] = 'unread';
      block.append(switchArea);
    }
    section.append(block);
  }

  const charges = nativeChargesLine(report);
  if (charges !== null) section.append(el('p', 'native-web-charges', charges));

  const steps = report.steps.map((step, index) => ({ step, index })).filter(({ step }) => worthListing(step));
  if (steps.length > 0) {
    section.append(el('p', 'native-web-steps-heading', NATIVE_WEB_STEPS_HEADING));
    if (steps.some(({ step }) => step.sources.length + step.citations.length > 0)) section.append(el('p', 'field-note', NATIVE_WEB_SOURCES_NOTE));
    const list = el('ol', 'native-web-steps');
    section.append(list);
    let shown = 0;
    const more = el('button', 'quiet');
    more.type = 'button';
    more.dataset['nativeWebAction'] = 'more-steps';
    const page = (): void => {
      for (const { step, index } of steps.slice(shown, shown + STEPS_PER_PAGE)) list.append(stepItem(step, index, options));
      shown = Math.min(steps.length, shown + STEPS_PER_PAGE);
      list.dataset['nativeWebStepsShown'] = String(shown);
      more.textContent = `再看 ${Math.min(STEPS_PER_PAGE, steps.length - shown)} 部分（还有 ${steps.length - shown} 部分）`;
      if (shown === steps.length) more.remove();
    };
    more.addEventListener('click', page);
    section.append(more);
    page();
  }

  const facts = el('details', 'technical-details');
  facts.append(el('summary', undefined, '查看技术详情'));
  const rows = el('dl');
  rows.append(el('dt', undefined, '服务商暂停后续接'), el('dd', 'technical-identity', `${report.continuations} 次`));
  facts.append(rows);
  section.append(technicalDisclosure(facts));

  const key = (ability: NativeWebAbilityName): string => `${runRecordId}\n${ability}`;

  function drawOffers(area: HTMLElement, offers: ReadonlyArray<NativeWebSwitchOffer>, message: string | null): void {
    const nodes: HTMLElement[] = [];
    if (message !== null) {
      const status = el('p', 'native-web-switch-status', message);
      status.setAttribute('role', 'status');
      nodes.push(status);
    }
    // What a press would start is said before the control that starts it.
    if (offers.some((offer) => offer.to.source !== 'setup-required')) nodes.push(el('p', 'field-note native-web-switch-scope', NATIVE_WEB_SWITCH.scope));
    for (const offer of offers) nodes.push(offerControl(area, offers, offer));
    area.dataset['nativeWebSwitch'] = String(offers.length);
    area.replaceChildren(...nodes);
  }

  async function readOffers(area: HTMLElement, message: string | null): Promise<void> {
    try {
      const answer = await switching!.inspect(runRecordId);
      if (area.isConnected) drawOffers(area, answer.offers, message);
    } catch {
      if (area.isConnected) drawOffers(area, [], message ?? NATIVE_WEB_SWITCH.unreadable);
    }
  }

  function offerControl(area: HTMLElement, offers: ReadonlyArray<NativeWebSwitchOffer>, offer: NativeWebSwitchOffer): HTMLElement {
    const row = el('div', 'native-web-switch-offer');
    row.dataset['switchAbility'] = offer.ability;
    row.dataset['switchTo'] = offer.to.source;
    if (offer.to.source === 'setup-required') {
      row.append(el('p', undefined, NATIVE_WEB_SWITCH.setup));
      if (switching!.openSearchSettings !== undefined) {
        const settings = el('button', 'quiet', NATIVE_WEB_SWITCH.openSettings);
        settings.type = 'button';
        settings.dataset['nativeWebAction'] = 'open-search-settings';
        settings.addEventListener('click', () => switching!.openSearchSettings!());
        row.append(settings);
      }
      return row;
    }
    const words = NATIVE_WEB_SWITCH[offer.ability];
    const press = el('button', 'secondary', words.action);
    press.type = 'button';
    press.dataset['nativeWebAction'] = 'switch';
    const status = el('span', 'native-web-switch-status');
    status.setAttribute('role', 'status');
    const others = (): NativeWebSwitchOffer[] => offers.filter((entry) => entry !== offer);
    const settle = (settled: Settled): void => {
      // A late answer paints only a control still on screen; one removed meanwhile is left as it was.
      if (!area.isConnected) return;
      if (settled.outcome === 'started') { status.textContent = NATIVE_WEB_SWITCH.started; return; }
      if (settled.outcome === 'failed') { press.disabled = false; status.textContent = NATIVE_WEB_SWITCH.failed; return; }
      // The offers are read again and shown; nothing is pressed for the editor.
      if (settled.outcome === 'stale') { void readOffers(area, NATIVE_WEB_SWITCH.stale); return; }
      if (settled.outcome === 'not-permitted') { drawOffers(area, others(), NATIVE_WEB_SWITCH.notPermitted); return; }
      drawOffers(area, offers.map((entry) => entry === offer ? { ...offer, to: { source: 'setup-required' as const, backendId: settled.backendId } } : entry), null);
    };
    const running = presses.get(key(offer.ability));
    if (started.has(key(offer.ability))) { press.disabled = true; status.textContent = NATIVE_WEB_SWITCH.started; }
    else if (running !== undefined) { press.disabled = true; status.textContent = NATIVE_WEB_SWITCH.running; running.add(settle); }
    press.addEventListener('click', () => {
      const pressKey = key(offer.ability);
      if (press.disabled || presses.has(pressKey) || started.has(pressKey)) return;
      const listeners = new Set([settle]);
      presses.set(pressKey, listeners);
      press.disabled = true;
      status.textContent = NATIVE_WEB_SWITCH.running;
      const commandKey = `${pressKey}\n${offer.digest}`;
      const clientCommandId = commands.get(commandKey) ?? crypto.randomUUID();
      commands.set(commandKey, clientCommandId);
      const finish = (settled: Settled): void => {
        presses.delete(pressKey);
        if (settled.outcome !== 'failed') commands.delete(commandKey);
        if (settled.outcome === 'started') { started.add(pressKey); switching!.onStarted?.(settled.task); }
        for (const listener of listeners) listener(settled);
      };
      void switching!.switchTo({ runRecordId, ability: offer.ability, digest: offer.digest, clientCommandId }).then(finish, () => finish({ outcome: 'failed' }));
    });
    row.append(press, el('span', 'field-note', words.note), status);
    return row;
  }

  let read = false;
  return { node: section, opened: () => {
    if (read || switchArea === null) return;
    read = true;
    void readOffers(switchArea, null);
  } };
}
