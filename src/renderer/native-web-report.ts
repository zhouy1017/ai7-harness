import { nativePageIdentity } from '../shared/native-source-link.js';
import type { SourceIdentityInput } from '../shared/protocol.js';
import type {
  NativeWebAbility,
  NativeWebReviewStep,
  NativeWebSourceRecord,
  NativeWebSwitchApi,
  NativeWebSwitchOffer,
  NativeWebSwitchProjection,
  NativeWebSwitchResult,
  NativeWebUnverifiedPart,
  RunReportNativeWebProjection,
} from '../shared/protocol/native-web.js';
import { sourceLinkControls, type SourceLinkApi } from './source-link.js';
import { forgetNativeWebSuggestions, nativeWebSuggestionsBlock, windowSuggestionsApi, type NativeWebSuggestionsApi } from './native-web-suggestions.js';
import { technicalDisclosure } from './technical-layer.js';
import {
  NATIVE_WEB_HEADING,
  NATIVE_WEB_MORE_STEPS,
  NATIVE_WEB_RUN_READ_AGAIN,
  NATIVE_WEB_RUN_UNREADABLE,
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
} from './native-web-labels.js';

/**
 * The Run Report's section on the model's own web search and page reading (ADR 0110, Issue #1771): where each came from and
 * how it fared, the parts that stay 未能联网核实, what the tools were charged for, and each step's sources under the part of
 * the work it answered. Nothing here opens an address or sends anything by itself. The one thing that starts work is the
 * editor's press on a switch the service offered for this Run, and that starts a task of its own.
 */
export interface NativeWebSwitching extends NativeWebSwitchApi {
  openSearchSettings?(): void;
  onStarted?(task: Extract<NativeWebSwitchResult, { outcome: 'started' }>['task']): void;
}

export interface NativeWebReportOptions {
  /** The Run the report records: a review category's own ledger Run, never the review as a whole. */
  readonly runRecordId: string;
  readonly report: Omit<RunReportNativeWebProjection, 'steps' | 'unverified'> & {
    /** Absent in a report recorded before failures were listed part by part. */
    readonly unverified?: ReadonlyArray<NativeWebUnverifiedPart>;
    /** In the sealed report's own order from its first step on: a listed page is opened by its position here. */
    readonly steps: ReadonlyArray<NativeWebReviewStep>;
  };
  readonly switching?: NativeWebSwitching;
  /** Offers read together with the report: they are drawn as they are and none are read on opening. */
  readonly offers?: ReadonlyArray<NativeWebSwitchOffer>;
  /** The Book and the sealed report a listed page is opened through. Without them a page can be copied and not opened. */
  readonly page?: { readonly bookId: string; readonly reportDigest: string };
  /** The caller places the heading and the 未能联网核实 block itself, so both can stand outside a folded section. */
  readonly apart?: boolean;
  /** The steps come from the service page by page: every step in hand is listed, and `more` reads the next page; `null` at the end. */
  readonly pages?: { readonly more: (() => void) | null };
  readonly api?: SourceLinkApi;
  /** The calls Google's search suggestions are drawn and opened through: the window's own unless given; `null` draws none. */
  readonly suggestions?: NativeWebSuggestionsApi | null;
  /** The part of the page this report is drawn into again and again: a strip standing in it is kept, one standing elsewhere is left there. */
  readonly home?: HTMLElement;
  /** Which of the page's places this is, where one screen shows the same Run in more than one: each keeps its own strips. */
  readonly slot?: string | undefined;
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

function sourceItem(source: NativeWebSourceRecord, ranges: ReadonlyArray<{ readonly start: number; readonly end: number } | null>, identity: SourceIdentityInput | null, api: SourceLinkApi | undefined): HTMLElement {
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
  if (address !== null) item.append(sourceLinkControls({ address, identity, ...(api === undefined ? {} : { api }) }));
  if (ranges.length > 0) {
    const cited = el('p', 'native-web-cited', nativeCitedLine(ranges));
    cited.dataset['citationRanges'] = ranges.map((range) => range === null ? 'unplaced' : `${range.start}-${range.end}`).join(',');
    item.append(cited);
  }
  return item;
}

function stepItem(step: NativeWebReportOptions['report']['steps'][number], stepIndex: number, options: NativeWebReportOptions, suggestionsBeside: boolean): HTMLElement {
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
  // A listed source is opened by its place in the sealed report, so it keeps the position the report gave it; a source known
  // only from a citation has no such place and no open button.
  const sources: Array<{ readonly source: NativeWebSourceRecord; readonly position: number | null }> = step.sources.map((source, position) => ({ source, position }));
  for (const citation of step.citations) if (!sources.some((entry) => sameSource(entry.source, citation.source))) sources.push({ source: citation.source, position: null });
  if (sources.length > 0) {
    const { page, runRecordId, report } = options;
    const list = el('ul', 'native-web-sources');
    for (const { source, position } of sources) {
      const identity = page === undefined || position === null ? null
        : nativePageIdentity(page.bookId, { runRecordId, reportDigest: page.reportDigest, nativeWeb: report }, stepIndex, position);
      list.append(sourceItem(source, step.citations.filter((citation) => sameSource(citation.source, source)).map((citation) => citation.answer), identity, options.api));
    }
    item.append(list);
  }
  // Google's Search Suggestions are third-party markup: it is never read, parsed or put in the page here. Where the window can
  // show them they stand once, in the open beside the result, and nothing is said of them again here; elsewhere only whether
  // the provider sent them is said.
  if (step.searchSuggestions !== null && !(suggestionsBeside && step.searchSuggestions.state === 'provided')) {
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

/**
 * `suggestions` is Google's search suggestions for the steps in hand, one strip a step. It belongs in the open beside the
 * result the Run produced, outside this section and any fold around it: the caller places it. `null` when no step came with
 * any, or when this page cannot show them and each step says so itself.
 */
export function nativeWebReport(options: NativeWebReportOptions): { readonly node: HTMLElement; readonly unverified: HTMLElement | null; readonly suggestions: HTMLElement | null; opened(): void } {
  const { report, runRecordId, switching } = options;
  const section = el('section', 'native-web-report');
  section.dataset['nativeWebReport'] = runRecordId;
  if (options.apart !== true) section.append(el('h5', undefined, NATIVE_WEB_HEADING));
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
  let unverified: HTMLElement | null = null;
  if (parts.length > 0) {
    const block = unverified = el('div', 'attention-note native-web-unverified');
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
    if (options.apart !== true) section.append(block);
  }

  const charges = nativeChargesLine(report);
  if (charges !== null) section.append(el('p', 'native-web-charges', charges));

  // A step is named by its place in the sealed report, so a strip stays the same step's however many pages were joined on.
  const { page } = options;
  const provided = page === undefined ? [] : report.steps.flatMap((step, index) => step.searchSuggestions?.state !== 'provided' ? []
    : [{ identity: { bookId: page.bookId, runRecordId, reportDigest: page.reportDigest, step: index }, place: nativeStepPlace(step) }]);
  const drawing = provided.length === 0 ? null : options.suggestions === undefined ? windowSuggestionsApi() : options.suggestions;
  const beside = drawing === null ? null : nativeWebSuggestionsBlock(provided, drawing, { home: options.home, slot: options.slot });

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
    const perPage = options.pages === undefined ? STEPS_PER_PAGE : steps.length;
    const page = (): void => {
      for (const { step, index } of steps.slice(shown, shown + perPage)) list.append(stepItem(step, index, options, drawing !== null));
      shown = Math.min(steps.length, shown + perPage);
      list.dataset['nativeWebStepsShown'] = String(shown);
      more.textContent = `再看 ${Math.min(STEPS_PER_PAGE, steps.length - shown)} 条（还有 ${steps.length - shown} 条）`;
      if (shown === steps.length) more.remove();
    };
    more.addEventListener('click', page);
    section.append(more);
    page();
  }
  const later = options.pages?.more ?? null;
  if (later !== null) {
    const next = el('button', 'quiet', NATIVE_WEB_MORE_STEPS);
    next.type = 'button';
    next.dataset['nativeWebAction'] = 'later-steps';
    next.addEventListener('click', () => { next.disabled = true; later(); });
    section.append(next);
  }

  const facts = el('details', 'technical-details');
  facts.append(el('summary', undefined, '查看技术详情'));
  const rows = el('dl');
  rows.append(el('dt', undefined, '服务商暂停后续接'), el('dd', 'technical-identity', `${report.continuations} 次`));
  facts.append(rows);
  section.append(technicalDisclosure(facts));

  const key = (ability: NativeWebAbility): string => `${runRecordId}\n${ability}`;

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
      const answer = await switching!.inspectNativeWebSwitch({ runRecordId });
      // An answer about another Run offers nothing here.
      if (area.isConnected) drawOffers(area, answer.runRecordId === runRecordId ? answer.offers : [], message);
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
      void switching!.switchFailedNativeWeb({ runRecordId, ability: offer.ability, digest: offer.digest, clientCommandId }).then(finish, () => finish({ outcome: 'failed' }));
    });
    const actions = el('div', 'button-row');
    actions.append(press, status);
    row.append(actions);
    return row;
  }

  let read = options.offers !== undefined;
  if (switchArea !== null && options.offers !== undefined) drawOffers(switchArea, options.offers, null);
  return { node: section, unverified, suggestions: beside, opened: () => {
    if (read || switchArea === null) return;
    read = true;
    void readOffers(switchArea, null);
  } };
}

/** What an open workspace keeps of one Run: its read, with every later page joined on, and whether its fold stands open. */
interface NativeWebRunKept {
  reading: Promise<NativeWebSwitchProjection>;
  open: boolean;
  /** Whether anything of the Run stays 未能联网核实, known once the read answered. */
  unverified: boolean;
  /** The findings whose claim stays 未能联网核实, known once the read answered. */
  findings: ReadonlySet<string>;
}

/**
 * The reads of one open workspace, by Run: a workspace that redraws often reads each Run once. Each opening of a workspace
 * starts with an empty one, so no offer is carried over from an earlier opening, another Book or another route.
 */
export type NativeWebReads = Map<string, NativeWebRunKept>;

/** The findings of one Run whose claim stays 未能联网核实, as far as this opening has read; none before its read answered. */
export function nativeUnverifiedFindings(reads: NativeWebReads, runRecordId: string): ReadonlySet<string> {
  return reads.get(runRecordId)?.findings ?? new Set();
}

export interface NativeWebRunNoticeOptions {
  /** The Book the window's route names: the one the service reads the Run under. */
  readonly bookId: string;
  /** The category's own ledger Run, never the review as a whole. */
  readonly runRecordId: string;
  /** What the Run is called where several stand together: a review category's name. */
  readonly label?: string;
  readonly reads: NativeWebReads;
  readonly switching: NativeWebSwitching;
  /** Called when the Run's record is in hand or changed, so findings already drawn can be marked. */
  readonly onRecord?: () => void;
  readonly api?: SourceLinkApi;
  readonly suggestions?: NativeWebSuggestionsApi | null;
}

/**
 * One Run's web record on a surface that holds no Run Report (a review category): 未能联网核实, what the editor may switch and
 * Google's search suggestions stand in the open, the rest under a fold. It draws nothing for a Run that recorded no web use,
 * and nothing from an answer that is not this Book's and this Run's.
 */
export function nativeWebRunNotice(options: NativeWebRunNoticeOptions): HTMLElement {
  const { bookId, runRecordId, reads } = options;
  const node = el('div', 'native-web-run-notice');
  node.dataset['nativeWebRun'] = runRecordId;
  const show = (state: 'reading' | 'none' | 'recorded' | 'unverified' | 'unreadable', ...nodes: HTMLElement[]): void => {
    node.dataset['nativeWebRead'] = state;
    node.hidden = nodes.length === 0;
    node.replaceChildren(...nodes);
  };
  // The answer must be this Book's and this Run's, and its steps must start where the sealed report starts: a page is opened
  // by its position there.
  const own = (answer: NativeWebSwitchProjection): NativeWebSwitchProjection => {
    if (answer.bookId !== bookId || answer.runRecordId !== runRecordId || (answer.report !== null && (answer.report.runRecordId !== runRecordId || answer.report.firstStep !== 0))) throw new Error('NATIVE_WEB_READ_MISMATCH');
    return answer;
  };
  const read = (): NativeWebRunKept => {
    const kept: NativeWebRunKept = { reading: options.switching.inspectNativeWebSwitch({ runRecordId }).then(own), open: reads.get(runRecordId)?.open ?? false, unverified: false, findings: new Set() };
    reads.set(runRecordId, kept);
    kept.reading.then((answer) => {
      kept.findings = new Set((answer.report?.nativeWeb.unverified ?? []).flatMap((part) => part.findingId ?? []));
      kept.unverified = (answer.report?.nativeWeb.unverified.length ?? 0) > 0;
      if (reads.get(runRecordId) === kept) options.onRecord?.();
      // A read that failed stays the Run's read for this opening: only 再读一次 asks again, never a later drawing.
    }, () => undefined);
    return kept;
  };
  const switching: NativeWebSwitching = {
    // After a stale answer the offers are read afresh, and that read replaces the kept one.
    inspectNativeWebSwitch: () => read().reading,
    switchFailedNativeWeb: (input) => options.switching.switchFailedNativeWeb(input),
    ...(options.switching.openSearchSettings === undefined ? {} : { openSearchSettings: () => options.switching.openSearchSettings!() }),
    // A started switch changes what may be offered: the next drawing reads again.
    onStarted: (task) => { reads.delete(runRecordId); options.switching.onStarted?.(task); },
  };
  const draw = (answer: NativeWebSwitchProjection): void => {
    const record = answer.report;
    if (record === null) { show('none'); return; }
    // The next page is joined only where it continues this very report; anything else is read again from its first step.
    const more = record.nextStep === null ? null : (): void => {
      const from = record.nextStep!;
      void options.switching.inspectNativeWebSwitch({ runRecordId, fromStep: from }).then((page) => {
        const next = page.report;
        if (page.bookId !== bookId || page.runRecordId !== runRecordId || next === null || next.reportDigest !== record.reportDigest || next.firstStep !== from) { load(read()); return; }
        const joined: NativeWebSwitchProjection = { ...page, report: { ...record, nextStep: next.nextStep, nativeWeb: { ...record.nativeWeb, steps: [...record.nativeWeb.steps, ...next.nativeWeb.steps] } } };
        const kept = reads.get(runRecordId);
        if (kept !== undefined) kept.reading = Promise.resolve(joined);
        draw(joined);
      }, () => { draw(answer); });
    };
    const view = nativeWebReport({ runRecordId, report: record.nativeWeb, switching, offers: answer.offers, page: { bookId, reportDigest: record.reportDigest },
      apart: true, home: node, pages: { more }, ...(options.api === undefined ? {} : { api: options.api }), ...(options.suggestions === undefined ? {} : { suggestions: options.suggestions }) });
    const fold = el('details', 'native-web-run-details');
    // The fold stays as the editor left it however often the workspace draws this Run again.
    fold.open = reads.get(runRecordId)?.open ?? false;
    fold.addEventListener('toggle', () => { const kept = reads.get(runRecordId); if (kept !== undefined) kept.open = fold.open; });
    fold.append(el('summary', undefined, NATIVE_WEB_HEADING), view.node);
    const named = options.label === undefined ? [] : [el('p', 'native-web-run-label', options.label)];
    const beside = view.suggestions === null ? [] : [view.suggestions];
    if (view.unverified === null) show('recorded', ...named, ...beside, fold); else show('unverified', ...named, view.unverified, ...beside, fold);
  };
  function load(kept: NativeWebRunKept): void {
    show('reading');
    void kept.reading.then((answer) => { if (reads.get(runRecordId) === kept) draw(answer); }, () => {
      if (reads.get(runRecordId) !== kept) return;
      // Not knowing is said, with a way to ask again; it is never left looking like a Run that checked everything.
      const again = el('button', 'quiet', NATIVE_WEB_RUN_READ_AGAIN);
      again.type = 'button';
      again.dataset['nativeWebAction'] = 'read-again';
      again.addEventListener('click', () => load(read()));
      const line = el('p', 'field-note', NATIVE_WEB_RUN_UNREADABLE);
      line.setAttribute('role', 'status');
      show('unreadable', line, again);
    });
  }
  load(reads.get(runRecordId) ?? read());
  return node;
}

let searchSettingsRoute: (() => void) | null = null;
/** The shell lends its route to 设置 › 联网检索 once: an offer where setup comes first leads there from whichever screen shows it. */
export function lendNativeWebSettingsRoute(open: () => void): void { searchSettingsRoute = open; }

export interface NativeWebNoticesOptions {
  /** The Book the window's route names. */
  readonly bookId: string;
  /** The window's two calls. A screen that was given neither shows no record and offers no switch. */
  readonly api: Partial<NativeWebSwitchApi>;
  readonly openSearchSettings?: (() => void) | undefined;
  /** A switch started its task: the screen says so and reads itself again. */
  readonly onStarted: (task: Extract<NativeWebSwitchResult, { outcome: 'started' }>['task']) => void;
  readonly onRecord?: (runRecordId: string) => void;
}

/**
 * The notices of one Book screen for one opening of it: one read per Run however often the screen draws, and none carried to
 * another opening. A screen names a Run only where the service told it that Run's sealed report speaks of the model's own
 * web tools, so an output without that name draws nothing and reads nothing.
 */
export interface NativeWebNotices {
  notice(runRecordId: string | undefined, label?: string): HTMLElement | null;
  unverifiedFindings(runRecordId: string | undefined): ReadonlySet<string>;
  /** Whether the Run left anything 未能联网核实, as far as this opening has read it. */
  unverified(runRecordId: string | undefined): boolean;
  /** Whether this opening already asked for the Run's record, so that telling it again asks nothing. */
  asked(runRecordId: string): boolean;
  forget(): void;
}

export function createNativeWebNotices(options: NativeWebNoticesOptions): NativeWebNotices {
  // A new opening draws its search suggestions again before any of them can be pressed.
  forgetNativeWebSuggestions();
  const reads: NativeWebReads = new Map();
  const none: ReadonlySet<string> = new Set();
  return {
    notice: (runRecordId, label) => {
      const { inspectNativeWebSwitch, switchFailedNativeWeb } = options.api;
      if (runRecordId === undefined || inspectNativeWebSwitch === undefined || switchFailedNativeWeb === undefined) return null;
      const open = options.openSearchSettings ?? searchSettingsRoute;
      return nativeWebRunNotice({ bookId: options.bookId, runRecordId, reads, ...(label === undefined ? {} : { label }),
        switching: { inspectNativeWebSwitch: (input) => inspectNativeWebSwitch(input), switchFailedNativeWeb: (input) => switchFailedNativeWeb(input),
          ...(open === null ? {} : { openSearchSettings: open }), onStarted: options.onStarted },
        ...(options.onRecord === undefined ? {} : { onRecord: () => options.onRecord!(runRecordId) }) });
    },
    unverifiedFindings: (runRecordId) => runRecordId === undefined ? none : nativeUnverifiedFindings(reads, runRecordId),
    unverified: (runRecordId) => runRecordId !== undefined && reads.get(runRecordId)?.unverified === true,
    asked: (runRecordId) => reads.has(runRecordId),
    forget: () => reads.clear(),
  };
}
