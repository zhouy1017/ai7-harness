import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const electron = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(), openExternal: vi.fn(async () => undefined) }));
vi.mock('electron', () => ({ ipcMain: { on: () => undefined, handle: (key: string, handler: (...args: unknown[]) => Promise<unknown>) => electron.handlers.set(key, handler) }, shell: { openExternal: electron.openExternal } }));
import { registerReviewHandlers } from '../../src/main/review-handlers.js';
import { ServiceCallError } from '../../src/main/service-client.js';
import { BROWSER_RECORD_DIRECTORY, BROWSER_RECORD_FILE, createSourceOpener, registerSourceBrowserHandler } from '../../src/main/source-browser.js';
import { mountReviewWorkspace, type MountReviewWorkspaceOptions, type ReviewWorkspaceSurface } from '../../src/renderer/review-workspace.js';
import { nativeSwitchPlanRows } from '../../src/renderer/native-web-labels.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { inspectNativeWebSwitch, pressNativeWebSwitch } from '../../src/service/native-web-switch.js';
import { decodeRequest } from '../../src/service/request-frames.js';
import { armPerTicketHostAdmission } from '../../src/shared/network-denial.js';
import { IPC_CHANNELS, type RendererCallResult, type ServiceOperationMap } from '../../src/shared/protocol.js';
import { installMiniDom, miniDocument, MiniElement } from '../support/mini-dom.js';
import { WIRE_USAGE } from '../support/native-web-run.js';
import { claimText, NativeWebBook, PAGE, type SettledReview } from '../support/native-web-suite.js';

// #1771 W5: the editor's whole path in one piece. The real review workspace on the minimal DOM presses through the real window
// handlers and request frames into the real store, plan, launch and driver on the admitted sample1, and an opened page ends in
// the Journey's own record file. Simulated: the process boundary (`serve` answers for the service's dispatcher), layout and
// pointer, and the captured transport, whose every answer is synthetic.
armPerTicketHostAdmission();

const SWITCH = '[data-native-web-action="switch"]';
const OPEN = '[data-source-action="open-in-browser"]';
let book: NativeWebBook;
let surface: ReviewWorkspaceSurface | undefined;
let restoreDom: () => void;
/** Every request the window sent on to the service, in order. */
let asked: Array<{ readonly op: string; readonly input: Record<string, unknown> }>;
/** Loses the answer of the next switch after the service has done its work. */
let loseAnswer: boolean;

beforeEach(() => {
  restoreDom = installMiniDom();
  vi.stubGlobal('window', { ai7: bridge, setTimeout, clearTimeout, getSelection: () => null, addEventListener: () => undefined, removeEventListener: () => undefined });
  vi.stubGlobal('Option', class extends MiniElement { constructor(text: string, value: string) { super('option'); this.textContent = text; this.value = value; } });
  Object.defineProperty(MiniElement.prototype, 'options', { configurable: true, get(this: MiniElement) { return this.querySelectorAll('option'); } });
  setTechnicalLayerVisible(false);
  electron.handlers.clear(); electron.openExternal.mockClear();
  asked = []; loseAnswer = false;
});
afterEach(async () => {
  surface?.destroy(); surface = undefined;
  setTechnicalLayerVisible(true);
  Reflect.deleteProperty(MiniElement.prototype, 'options');
  restoreDom(); vi.unstubAllGlobals();
  // No page ever reached a system browser.
  expect(electron.openExternal).not.toHaveBeenCalled();
  await book?.close(); book = undefined!;
});

/** The service's answer to one decoded request, as its dispatcher gives it for these reads and for the switch. */
function serve({ op, input }: { readonly op: string; readonly input: unknown }): unknown {
  const { store, policy } = book, of = <Name extends keyof ServiceOperationMap>(_name: Name) => input as ServiceOperationMap[Name]['input'];
  switch (op) {
    case 'inspectReviewWorkspace': { const read = of(op); return store.inspectReviewWorkspace(read.bookId, read.reviewRunId); }
    case 'inspectFactualVerification': return store.inspectFactualVerification(of(op));
    case 'inspectResearchEvidence': return store.inspectResearchEvidence(of(op));
    case 'inspectEvidenceWorkspace': return store.inspectEvidenceWorkspace(of(op));
    case 'inspectSourceAddress': return store.inspectSourceAddress(of(op));
    case 'inspectNativeWebSwitch': return inspectNativeWebSwitch(store.nativeWebSwitchHost(policy), of(op));
    case 'switchFailedNativeWeb': {
      const pressed = pressNativeWebSwitch(store.nativeWebSwitchHost(policy), of(op));
      if (pressed.outcome !== 'launch') return pressed;
      const { projection } = store.launchReviewRun({ ...pressed.launch.input, bookId: book.bookId } as ServiceOperationMap['launchReviewRun']['input'], policy);
      return { outcome: 'started', task: { kind: pressed.kind, ref: projection.run!.reviewRunId } };
    }
    default: throw new Error(`unexpected operation ${op}`);
  }
}
async function call(op: string, input: unknown): Promise<unknown> {
  const request = decodeRequest(new TextEncoder().encode(JSON.stringify({ id: randomUUID(), op, input })));
  asked.push({ op, input: request.input as Record<string, unknown> });
  const answer = JSON.parse(JSON.stringify(serve(request))) as unknown;
  if (op === 'switchFailedNativeWeb' && loseAnswer) { loseAnswer = false; throw new ServiceCallError('AI7_SERVICE_LOST', '合成：回答没有回来。'); }
  return answer;
}
const of = (op: string) => asked.filter((entry) => entry.op === op).map((entry) => entry.input);

/** The review workspace of one Review Run in a window that holds this Book. */
async function openReview(reviewRunId: string): Promise<MiniElement> {
  surface?.destroy();
  miniDocument.body.replaceChildren();
  electron.handlers.clear();
  const owned = { route: { kind: 'book', bookId: book.bookId }, bookId: book.bookId, routeGeneration: 1, routeRequestSequence: 1 };
  const context = { requireSender: () => owned, requireAuthority: () => undefined, requireCurrentBookRoute: () => owned.route, requireCurrentRouteGeneration: () => undefined,
    requireCurrentRouteReadEpoch: () => undefined, serializeEffect: (effect: () => Promise<unknown>) => effect(), service: { call } };
  registerReviewHandlers(context as unknown as Parameters<typeof registerReviewHandlers>[0]);
  registerSourceBrowserHandler({ ...context, opener: await createSourceOpener(book.roots.dataRoot, true) } as unknown as Parameters<typeof registerSourceBrowserHandler>[0]);
  const root = new MiniElement('main');
  miniDocument.body.append(root);
  surface = mountReviewWorkspace({ root: root as unknown as HTMLElement, bookId: book.bookId, bookTitle: '公开样书', focus: { reviewRunId, findingId: null }, api: bridge,
    awaitServiceJob: async (initial) => initial, technicalDetails: () => new MiniElement('dl') as unknown as HTMLElement, setStatus: Object.assign(vi.fn(), { settle: vi.fn() }), errorMessage: (_error, fallback) => fallback,
    errorCode: () => null, openManuscript: async () => undefined, goToText: async () => undefined, openPlan: () => undefined, openSearchSettings: () => undefined, planChanged: () => undefined });
  surface.start();
  await vi.waitFor(() => { expect(root.querySelector('[data-native-web-run]')?.dataset['nativeWebRead']).toMatch(/^(?:unverified|recorded)$/u); }, { timeout: 10_000 });
  return root;
}
/** One call of the window's bridge: the handler's answer, or its refusal as the bridge throws it. */
async function invoke(name: keyof typeof IPC_CHANNELS, input: unknown): Promise<unknown> {
  const answer = await electron.handlers.get(IPC_CHANNELS[name])!({}, input) as RendererCallResult<unknown>;
  if (!answer.ok) throw Object.assign(new Error(answer.error.message), { code: answer.error.code });
  return answer.result;
}
/**
 * `window.ai7`: a call the registered window handlers own goes through them, any other straight on to the service. Only the
 * summary row beside the notice reads the editor's preferences, which are no part of this path.
 */
const bridge = new Proxy({ getPreferences: async () => ({ values: { 'actions.defaults': {}, 'model.favourites': {} } }) } as Record<string, unknown>, { get: (target, name: string) => target[name]
  ?? (electron.handlers.has(IPC_CHANNELS[name as keyof typeof IPC_CHANNELS]) ? (input: unknown) => invoke(name as keyof typeof IPC_CHANNELS, input) : (input: unknown) => call(name, input)) }) as unknown as MountReviewWorkspaceOptions['api'];
const settled = async (root: MiniElement, words: string): Promise<void> => { await vi.waitFor(() => { expect(root.querySelector('.native-web-switch-offer .native-web-switch-status')!.textContent).toBe(words); }); };
const reviewRuns = (): number => book.read<number>('SELECT count(*) FROM review_runs');

/** One factual review whose own search fails, beside one saved search service the editor has not asked for. */
async function failedSearch(): Promise<SettledReview> {
  book = await NativeWebBook.open('anthropic-claude', { saved: true });
  book.reply = (wire, _nth, kind) => kind === 'claim' ? { native: 'failed', text: claimText(wire, []) } : null;
  return book.check();
}
/** What must not move when another task starts: the failed Run's plan and sealed outcome, its verdicts and the settings. */
const unchanged = ({ runRecordId, reviewRunId }: SettledReview) => ({ plan: book.plan(runRecordId),
  outcome: book.read<string>('SELECT canonical_json FROM analysis_task_outcomes WHERE run_record_id = ?', runRecordId),
  findings: JSON.stringify(book.store.inspectReviewWorkspace(book.bookId, reviewRunId).run!.findings), settings: JSON.stringify(book.store.getSearchBackendSettings()) });

it('shows a search that failed twice as 未能联网核实, says what a switch starts, and sends nothing until the editor presses', async () => {
  const failed = await failedSearch();
  // Exactly one retry: two requests carried the model's own search, and the saved service heard nothing.
  expect(book.of('claim').filter((wire) => wire.native.includes('web_search'))).toHaveLength(2);
  expect(book.searchServices).toEqual([]);
  book.sent = [];
  const root = await openReview(failed.reviewRunId);
  const notice = root.querySelector('[data-native-web-run]')!;
  expect([notice.dataset['nativeWebRun'], notice.dataset['nativeWebRead']]).toEqual([failed.runRecordId, 'unverified']);
  expect(notice.querySelector('[data-native-web-unverified] strong')!.textContent).toBe('未能联网核实');
  expect(notice.querySelectorAll('[data-native-web-unverified] li').map((line) => line.textContent)).toEqual(['事实核查的一条说法 · 搜索：已重试一次，仍没有成功']);
  // The claim's own folded card says it too, and its verdict never reads as checked.
  const row = root.querySelector('li.fact-lens-row[data-fact-finding-id]')!;
  expect(row.dataset['factFindingId']).toBe(failed.findingIds[0]);
  expect(row.querySelector('.fact-card-head .review-web-unverified')!.textContent).toBe('未能联网核实');
  expect(failed.verdicts).not.toContain('证据支持');

  // What the new task covers, sends and uses stands before its button, word for word as the store's own plan states it.
  const { offers: [offer] } = inspectNativeWebSwitch(book.store.nativeWebSwitchHost(book.policy), { bookId: book.bookId, runRecordId: failed.runRecordId });
  const shown = root.querySelector('.native-web-switch-offer')!;
  expect(shown.children.map((child) => child.className)).toEqual(['native-web-switch-scope', 'native-web-switch-plan', 'button-row']);
  expect(shown.querySelector('.native-web-switch-plan')!.children.map((child) => child.textContent)).toEqual(nativeSwitchPlanRows(offer!.starts!).flat());
  expect(shown.querySelector(SWITCH)!.textContent).toBe('改用检索服务重新做');
  // Reading all of this sent nothing, opened nothing and started nothing.
  expect({ sent: book.sent, services: book.searchServices, presses: of('switchFailedNativeWeb'), runs: reviewRuns() }).toEqual({ sent: [], services: [], presses: [], runs: 1 });
});

it('starts one new task for a double press, searches with the saved service there, and leaves the failed task as it was', async () => {
  const failed = await failedSearch(), before = unchanged(failed);
  const root = await openReview(failed.reviewRunId);
  const press = root.querySelector(SWITCH)!;
  press.click(); press.click(); press.dispatchEvent({ type: 'click' });
  await vi.waitFor(() => { expect(reviewRuns()).toBe(2); });
  expect(of('switchFailedNativeWeb')).toEqual([{ bookId: book.bookId, runRecordId: failed.runRecordId, ability: 'search', digest: expect.stringMatching(/^[0-9a-f]{64}$/u), clientCommandId: expect.any(String) }]);
  // Once its task is open the failed Run offers no second start.
  await vi.waitFor(() => { expect(root.querySelector('[data-native-web-run]')!.dataset['nativeWebRead']).toBe('unverified'); expect(root.querySelector(SWITCH)).toBeNull(); });

  book.sent = [];
  book.reply = (wire, _nth, kind) => kind === 'claim' && wire.functionResults === 0 ? { call: { id: 'c1', name: 'websearch', arguments: { query: 'public museum collection fact' } } } : null;
  const again = await book.drive(book.read<string>('SELECT review_run_id FROM review_runs ORDER BY rowid DESC LIMIT 1'));
  expect(book.searchServices).toEqual(['search-tinyfish']);
  expect(book.of('claim').flatMap((wire) => wire.native)).not.toContain('web_search');
  expect(JSON.parse(book.plan(again.runRecordId))).toMatchObject({ webAccess: { search: { source: 'configured-backend' }, switched: { runRecordId: failed.runRecordId, abilities: ['search'] } } });
  expect(again.verdicts).toEqual(['证据支持']);
  expect(unchanged(failed)).toEqual(before);

  // The new task's own page says where its search came from and no longer reads 未能联网核实.
  const after = await openReview(again.reviewRunId);
  expect(after.querySelector('[data-native-web-ability="search"]')!.textContent).toBe('搜索：用的是已保存的检索服务。');
  expect(after.querySelectorAll('[data-native-web-unverified], .review-web-unverified')).toHaveLength(0);
});

it('answers a press repeated after a lost answer with the task the first one started', async () => {
  const failed = await failedSearch();
  const root = await openReview(failed.reviewRunId);
  loseAnswer = true;
  root.querySelector(SWITCH)!.click();
  await settled(root, '没有记录下你的决定，没有改用。可以再按一次。');
  expect(reviewRuns()).toBe(2);
  root.querySelector(SWITCH)!.click();
  await vi.waitFor(() => { expect(of('switchFailedNativeWeb')).toHaveLength(2); });
  const [first, second] = of('switchFailedNativeWeb');
  expect(second).toEqual(first);
  await vi.waitFor(() => { expect(root.querySelector(SWITCH)).toBeNull(); });
  expect(reviewRuns()).toBe(2);
  expect(book.searchServices).toEqual([]);
});

it('opens a kept page only by its source, through the window\'s guard, and only into the record file', async () => {
  // OpenAI's search lists one public page and one data feed without an address; this computer keeps the page's original.
  book = await NativeWebBook.open('openai-platform');
  book.reply = (wire, _nth, kind) => kind !== 'claim' ? null : Response.json({ model: book.model, status: 'completed', output: [
    { type: 'web_search_call', id: 'ws_1', status: 'completed', action: { type: 'search', query: '合成查询', sources: [{ type: 'url', url: PAGE }, { type: 'api', name: 'oai-synthetic' }] } },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: claimText(wire, [PAGE]), annotations: [{ type: 'url_citation', url: PAGE, title: '合成页面', start_index: 0, end_index: 1 }] }] },
  ], usage: { input_tokens: WIRE_USAGE.input, output_tokens: WIRE_USAGE.output }, tool_usage: { web_search: { num_requests: 1 } } });
  const run = await book.check();
  expect(run.verdicts).toEqual(['证据支持']);
  const fetched = [...book.pages];
  const record = () => readFile(join(book.roots.dataRoot, BROWSER_RECORD_DIRECTORY, BROWSER_RECORD_FILE), 'utf8');
  const root = await openReview(run.reviewRunId);
  const [page, feed] = root.querySelectorAll('[data-native-web-run] .native-web-source');
  expect([page!.dataset['sourceKind'], feed!.dataset['sourceKind']]).toEqual(['page', 'provider-feed']);
  expect(feed!.querySelectorAll('button, a')).toHaveLength(0);
  expect(await record()).toBe('');
  page!.querySelector(OPEN)!.click();
  await vi.waitFor(() => { expect(page!.querySelector('.source-link-status')!.textContent).toBe('已在浏览器中打开。'); });
  const identity = { bookId: book.bookId, runRecordId: run.runRecordId, reportDigest: run.report.reportDigest, step: expect.any(Number), source: 0 };
  expect(of('inspectSourceAddress')).toEqual([identity]);

  // The same page as the claim's own kept evidence: its card names the result and the card, never an address.
  root.querySelector('article.fact-card [data-fact-action="fact-workspace"]')!.click();
  await vi.waitFor(() => { expect(root.querySelector(`.evidence-card ${OPEN}`)).not.toBeNull(); });
  root.querySelector(`.evidence-card ${OPEN}`)!.click();
  await vi.waitFor(async () => { expect(await record()).toBe(`${PAGE}\n${PAGE}\n`); });
  const { resultId, cardId, ...more } = of('inspectSourceAddress')[1]! as { bookId: string; resultId: string; cardId: string };
  expect(more).toEqual({ bookId: book.bookId });
  expect(book.store.inspectEvidenceWorkspace({ bookId: book.bookId, resultId, sourcesAfter: null }).sources.find((card) => card.cardId === cardId))
    .toMatchObject({ sourceRef: PAGE, integrity: 'located', sourceVersion: expect.stringMatching(/^[0-9a-f]{64}$/u), evidenceId: expect.any(String) });

  // An address from the interface never reaches the service, and the feed's own place is refused there.
  const named = of('inspectSourceAddress')[0]!;
  for (const forged of [PAGE, { bookId: book.bookId, url: PAGE }, { ...named, address: 'https://redirect.example.net/grounding/synthetic' }]) await expect(invoke('openSourceInBrowser', forged)).rejects.toThrow();
  expect(of('inspectSourceAddress')).toHaveLength(2);
  await expect(invoke('openSourceInBrowser', { ...named, source: 1 })).rejects.toThrow();
  expect(await record()).toBe(`${PAGE}\n${PAGE}\n`);
  expect(book.pages).toEqual(fetched);
});
