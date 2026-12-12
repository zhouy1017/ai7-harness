import type { NativeWebSourceRecord, RunReportNativeWebProjection } from '../shared/protocol/native-web.js';
import { sourceLinkControls, type SourceLinkApi } from './source-link.js';
import { technicalDisclosure } from './technical-layer.js';
import {
  NATIVE_WEB_HEADING,
  NATIVE_WEB_SOURCES_NOTE,
  NATIVE_WEB_STEPS_HEADING,
  NATIVE_WEB_SUGGESTIONS_MISSING,
  NATIVE_WEB_SUGGESTIONS_NOT_SHOWN,
  NATIVE_WEB_SWITCH,
  NATIVE_WEB_UNVERIFIED,
  NATIVE_WEB_UNVERIFIED_NOTE,
  nativeAbilityFailed,
  nativeAbilityLine,
  nativeChargesLine,
  nativeCitedLine,
  nativePageAddress,
  nativeSourceName,
  nativeSourceNote,
  nativeStepPlace,
  nativeStepStates,
  nativeSwitchPlanRows,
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

/** What one press would start, in the words of 先看计划: the same task from its beginning, or one review category of it. */
export interface NativeWebSwitchScope {
  readonly task: string;
  /** The one review category the new Run covers; `null` for a task that runs whole. */
  readonly categoryId: string | null;
  readonly scope: string;
  readonly units: number;
  readonly reference: string;
  readonly send: string;
  readonly usage: string;
}

export interface NativeWebSwitchOffer {
  readonly ability: NativeWebAbilityName;
  readonly to: NativeWebSwitchTarget;
  /** `null` only where setup comes first and a press starts nothing. */
  readonly starts: NativeWebSwitchScope | null;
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

export interface NativeWebReportOptions {
  /** The Run the report records: a review category's own ledger Run, never the review as a whole. */
  readonly runRecordId: string;
  readonly report: Omit<RunReportNativeWebProjection, 'steps'> & {
    /** Absent in a report recorded before failures were listed part by part. */
    readonly unverified?: ReadonlyArray<NativeWebUnverifiedLine>;
    readonly steps: ReadonlyArray<NativeWebStep & { readonly retries?: ReadonlyArray<NativeWebAbilityName> }>;
  };
  readonly switching?: NativeWebSwitching;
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
  // Only a public page's own address is offered, through the guarded controls. A redirect, a feed and any other address are
  // named and nothing more: no link, nothing to copy.
  const address = nativePageAddress(source);
  const note = nativeSourceNote(source);
  const heading = el('p', 'native-web-source-heading');
  heading.append(el('strong', undefined, nativeSourceName(source)));
  if (note !== null) heading.append(' · ', el('span', 'field-note', note));
  item.append(heading);
  if (address !== null) item.append(sourceLinkControls({ address, identity: null, ...(api === undefined ? {} : { api }) }));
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
  // Google's Search Suggestions are third-party markup: it is never read, parsed or put in the page here. Only whether the
  // provider sent it is said.
  if (step.searchSuggestions !== null) {
    const state = step.searchSuggestions.state === 'provided' ? 'not-shown' : 'missing';
    const line = el('p', 'field-note native-web-suggestions', state === 'missing' ? NATIVE_WEB_SUGGESTIONS_MISSING : NATIVE_WEB_SUGGESTIONS_NOT_SHOWN);
    line.dataset['nativeWebSuggestions'] = state;
    item.append(line);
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
      more.textContent = `再看 ${Math.min(STEPS_PER_PAGE, steps.length - shown)} 条（还有 ${steps.length - shown} 条）`;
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
    const { starts } = offer;
    if (offer.to.source === 'setup-required' || starts === null) {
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
    // What a press would start stands before the control that starts it: the whole task again, or one review category of it.
    const words = NATIVE_WEB_SWITCH[offer.ability];
    row.dataset['switchScope'] = starts.categoryId === null ? 'whole-task' : 'category';
    const plan = el('dl', 'native-web-switch-plan');
    for (const [term, value] of nativeSwitchPlanRows(starts)) plan.append(el('dt', undefined, term), el('dd', undefined, value));
    row.append(el('p', 'native-web-switch-scope', `${words.note}${starts.categoryId === null ? NATIVE_WEB_SWITCH.wholeTask : NATIVE_WEB_SWITCH.category}`), plan);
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
      drawOffers(area, offers.map((entry) => entry === offer ? { ...offer, starts: null, to: { source: 'setup-required' as const, backendId: settled.backendId } } : entry), null);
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
    const actions = el('div', 'button-row');
    actions.append(press, status);
    row.append(actions);
    return row;
  }

  let read = false;
  return { node: section, opened: () => {
    if (read || switchArea === null) return;
    read = true;
    void readOffers(switchArea, null);
  } };
}
