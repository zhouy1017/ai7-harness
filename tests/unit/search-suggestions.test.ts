import { beforeEach, describe, expect, it, vi } from 'vitest';
const electron = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(), theme: { shouldUseDarkColors: false } }));
vi.mock('electron', () => ({ ipcMain: { handle: (key: string, handler: (...args: unknown[]) => Promise<unknown>) => electron.handlers.set(key, handler) }, nativeTheme: electron.theme, shell: {}, session: {}, BrowserWindow: class {} }));
import { registerSearchSuggestionsHandler, SEARCH_SUGGESTIONS_REFUSALS } from '../../src/main/search-suggestions.js';
import type { DrawSearchSuggestions, SuggestionsDrawing } from '../../src/main/search-suggestions-surface.js';
import { registerSourceBrowserHandler } from '../../src/main/source-browser.js';
import { ServiceCallError } from '../../src/main/service-client.js';
import { IPC_CHANNELS } from '../../src/shared/protocol.js';

// #1771 W6: a window names a step of its own Book's report and gets a picture; a link is opened by its place, and only while
// this window was last shown that very link. The markup, the drawing and the addresses here are synthetic.

const BOOK = 'b0000000-0000-4000-8000-000000000001', OTHER_BOOK = 'b0000000-0000-4000-8000-000000000002';
const PLACE = { bookId: BOOK, runRecordId: 'c0000000-0000-4000-8000-000000000001', reportDigest: 'a1'.repeat(32), step: 1 };
const ASKED = { ...PLACE, width: 600, scale: 1.5 };
const HTML = '<div>只在主进程里的合成标记</div>';
const box = { x: 1, y: 2, width: 30, height: 10 };
const drawing = (...links: number[]): SuggestionsDrawing => ({ png: new Uint8Array([1, 2, 3]), width: 600, height: 40, theme: 'light',
  links: links.map((link) => ({ link, label: `建议${link}`, host: 'www.example.com', boxes: [box], address: `https://www.example.com/${link}` })) });

type Owned = { bookId: string | null; route: { kind: string; bookId: string | null }; routeGeneration: number; window: { on: (event: string, listener: () => void) => void }; close(): void };
function windowOf(bookId: string | null = BOOK): Owned {
  const closing: Array<() => void> = [];
  return { bookId, route: { kind: bookId === null ? 'library' : 'book', bookId }, routeGeneration: 1, window: { on: (_event, listener) => { closing.push(listener); } }, close: () => closing.forEach((listener) => listener()) };
}
const moveTo = (owned: Owned, bookId: string | null): void => { owned.bookId = bookId; owned.route = { kind: bookId === null ? 'library' : 'book', bookId }; owned.routeGeneration += 1; };

function register(draw: DrawSearchSuggestions = async () => drawing(0, 2)) {
  const state = { html: HTML, authority: true };
  const call = vi.fn(async (_op: string, _input: unknown): Promise<{ html: string }> => ({ html: state.html }));
  const drawn = vi.fn(draw);
  const context = {
    requireSender: ((event: Owned) => event) as never,
    requireAuthority: () => { if (!state.authority) throw new ServiceCallError('AI7_SERVICE_AUTHORITY_LOST', '合成失权'); },
    requireCurrentBookRoute: ((owned: Owned) => { if (owned.route.kind !== 'book') throw new ServiceCallError('AI7_EDITOR_ROUTE_INVALID', '合成'); return owned.route; }) as never,
    requireCurrentRouteGeneration: ((owned: Owned, generation: number) => { if (owned.routeGeneration !== generation) throw new ServiceCallError('AI7_SERVICE_ROUTE_STALE', '合成'); }) as never,
    service: { call } as never };
  const drawnSuggestions = registerSearchSuggestionsHandler({ ...context, draw: drawn });
  const { linkAddress } = drawnSuggestions;
  const opener = vi.fn(async (_address: string) => undefined);
  registerSourceBrowserHandler({ ...context, opener, drawnSuggestions });
  const open = (owned: Owned, input: unknown) => electron.handlers.get(IPC_CHANNELS.openSourceInBrowser)!(owned, input);
  const ask = (owned: Owned, input: unknown = ASKED) => electron.handlers.get(IPC_CHANNELS.renderSearchSuggestions)!(owned, input) as Promise<{ ok: boolean; result?: SuggestionsDrawing; error?: { code: string; message: string } }>;
  const codeOf = async (owned: Owned, input?: unknown) => (await ask(owned, input)).error?.code ?? 'shown';
  const press = (owned: Owned, link: number, place: typeof PLACE = PLACE) => linkAddress(owned as never, { ...place, link }, owned.routeGeneration).catch((error: ServiceCallError) => error.code);
  return { state, call, drawn, ask, codeOf, press, opener, open };
}
const held = <Value>() => { let settle!: (value: Value) => void; const promise = new Promise<Value>((resolve) => { settle = resolve; }); return { promise, settle }; };

beforeEach(() => { electron.handlers.clear(); electron.theme.shouldUseDarkColors = false; });

// What the interface builds on: both calls as the application registers them, from the first picture to the one press.
describe('the two calls together', () => {
  it('give a window a picture and its links without one address, and open a link only when it is pressed by its place', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const boxes = [{ x: 4, y: 4, width: 120.5, height: 32 }, { x: 4, y: 40, width: 60, height: 32 }];
    const { call, opener, ask, open } = register(async () => ({ png, width: 812, height: 76, theme: 'dark', links: [
      { link: 0, label: '合成建议甲', host: 'www.example.com', boxes: boxes.slice(0, 1), address: 'https://www.example.com/search?q=%E7%94%B2&x=1' },
      { link: 3, label: '合成建议丁', host: 'www.example.org', boxes: boxes.slice(1), address: 'https://www.example.org/search?q=%E4%B8%81' }] }));
    const owned = windowOf();
    const answer = await ask(owned);
    expect(answer).toEqual({ ok: true, result: { png, width: 812, height: 76, theme: 'dark', links: [
      { link: 0, label: '合成建议甲', host: 'www.example.com', boxes: boxes.slice(0, 1) }, { link: 3, label: '合成建议丁', host: 'www.example.org', boxes: boxes.slice(1) }] } });
    // The answer crosses to a window by structured clone, the bytes included.
    expect(structuredClone(answer)).toEqual(answer);
    expect(opener).not.toHaveBeenCalled();
    const pressed = { ...PLACE, link: answer.result!.links[1]!.link };
    expect(await open(owned, pressed)).toEqual({ ok: true, result: { host: 'www.example.org' } });
    expect(opener).toHaveBeenCalledExactlyOnceWith('https://www.example.org/search?q=%E4%B8%81');
    // Never by an address, by a place nothing was shown at, or from a window that was not shown it.
    expect(await Promise.all([open(owned, { ...pressed, address: 'https://www.example.org/' }), open(owned, { ...PLACE, link: 1 }), open(windowOf(), pressed)])).toMatchObject([
      { ok: false, error: { code: 'DESKTOP_REQUEST_FAILED' } }, { ok: false, error: { code: 'AI7_SUGGESTIONS_LINK_UNKNOWN' } }, { ok: false, error: { code: 'AI7_SUGGESTIONS_LINK_UNKNOWN' } }]);
    expect(opener).toHaveBeenCalledOnce();
    expect(call.mock.calls).toEqual([['inspectSearchSuggestions', PLACE], ['inspectSearchSuggestions', PLACE]]);
  });
});

describe('the picture a window is shown', () => {
  it('is drawn from the sealed markup at the asked size, and carries neither the markup nor an address', async () => {
    const { call, drawn, ask } = register();
    const { result } = await ask(windowOf());
    expect(call.mock.calls).toEqual([['inspectSearchSuggestions', PLACE]]);
    expect(drawn).toHaveBeenCalledExactlyOnceWith(HTML, { width: 600, scale: 1.5 }, expect.any(AbortSignal));
    expect(result).toEqual({ png: new Uint8Array([1, 2, 3]), width: 600, height: 40, theme: 'light',
      links: [0, 2].map((link) => ({ link, label: `建议${link}`, host: 'www.example.com', boxes: [box] })) });
    expect(JSON.stringify(result)).not.toMatch(/https:|合成标记/u);
  });

  it.each([
    null, [], PLACE, { ...ASKED, html: HTML }, { ...ASKED, url: 'https://example.org/' }, { ...ASKED, link: 0 }, { ...ASKED, width: 100 }, { ...ASKED, width: 600.5 }, { ...ASKED, scale: 9 },
    { ...ASKED, step: -1 }, { ...ASKED, reportDigest: 'latest' }, { ...ASKED, bookId: 'book' },
  ])('is refused for a request in any other form, before the service is asked: %j', async (input) => {
    const { call, drawn, codeOf } = register();
    expect(await codeOf(windowOf(), input)).toBe('DESKTOP_REQUEST_FAILED');
    expect(call).not.toHaveBeenCalled();
    expect(drawn).not.toHaveBeenCalled();
  });

  it('is refused to a window of another Book or of none, before the service is asked', async () => {
    const { call, codeOf } = register();
    expect(await codeOf(windowOf(OTHER_BOOK))).toBe('AI7_SOURCE_NOT_IN_WINDOW');
    expect(await codeOf(windowOf(null))).toBe('AI7_EDITOR_ROUTE_INVALID');
    expect(call).not.toHaveBeenCalled();
  });

  it('passes the service\'s refusal through and draws nothing', async () => {
    const { call, drawn, codeOf } = register();
    call.mockRejectedValueOnce(new ServiceCallError('NATIVE_WEB_REPORT_STALE', '运行报告已经更新，请重新打开后再试。'));
    expect(await codeOf(windowOf())).toBe('NATIVE_WEB_REPORT_STALE');
    expect(drawn).not.toHaveBeenCalled();
  });

  it('says the one sentence for markup that cannot be drawn as it is, and leaves no link to press', async () => {
    const { ask, press } = register(async () => null);
    const owned = windowOf();
    expect((await ask(owned)).error).toEqual({ code: 'AI7_SUGGESTIONS_NOT_SHOWN', message: SEARCH_SUGGESTIONS_REFUSALS.AI7_SUGGESTIONS_NOT_SHOWN });
    expect(await press(owned, 0)).toBe('AI7_SUGGESTIONS_LINK_UNKNOWN');
  });

  it.each([
    ['the Book was left and opened again', (owned: Owned) => { moveTo(owned, null); moveTo(owned, BOOK); }, 'AI7_SERVICE_ROUTE_STALE'],
    ['another Book was opened', (owned: Owned) => moveTo(owned, OTHER_BOOK), 'AI7_SERVICE_ROUTE_STALE'],
    ['the service was lost', (_owned: Owned, state: { authority: boolean }) => { state.authority = false; }, 'AI7_SERVICE_AUTHORITY_LOST'],
  ])('is dropped when %s while it was drawn, and its links with it', async (_name, change, code) => {
    const hand = held<SuggestionsDrawing>();
    const { state, drawn, codeOf, press } = register(() => hand.promise);
    const owned = windowOf();
    const answer = codeOf(owned);
    await vi.waitFor(() => expect(drawn).toHaveBeenCalledOnce());
    change(owned, state);
    hand.settle(drawing(0));
    expect(await answer).toBe(code);
    state.authority = true;
    expect(await press(owned, 0)).toBe('AI7_SUGGESTIONS_LINK_UNKNOWN');
  });

  it('stops being drawn when its window closes', async () => {
    const { drawn, codeOf } = register((_html, _size, stop) => new Promise((settle) => { stop.addEventListener('abort', () => settle(null)); }));
    const owned = windowOf();
    const answer = codeOf(owned);
    await vi.waitFor(() => expect(drawn).toHaveBeenCalledOnce());
    owned.close();
    expect(await answer).toBe('AI7_SUGGESTIONS_NOT_SHOWN');
  });
});

describe('drawings asked for at once', () => {
  it('are made one after another, at most six, with the same request answered once', async () => {
    const hands: Array<ReturnType<typeof held<SuggestionsDrawing>>> = [];
    const { drawn, codeOf } = register(() => { const hand = held<SuggestionsDrawing>(); hands.push(hand); return hand.promise; });
    const owned = windowOf();
    const answers = [1, 2, 3, 4, 5, 6, 7].map((step) => codeOf(owned, { ...ASKED, step }));
    const same = codeOf(owned, { ...ASKED, step: 1 });
    expect(await answers[6]).toBe('AI7_SUGGESTIONS_BUSY');
    for (let at = 0; at < 6; at += 1) {
      await vi.waitFor(() => expect(hands).toHaveLength(at + 1));
      hands[at]!.settle(drawing(0));
    }
    expect(await Promise.all([...answers.slice(0, 6), same])).toEqual(Array(7).fill('shown'));
    expect(drawn).toHaveBeenCalledTimes(6);
    // The places are free again.
    const later = codeOf(owned, { ...ASKED, step: 8 });
    await vi.waitFor(() => expect(hands).toHaveLength(7));
    hands[6]!.settle(drawing(0));
    expect(await later).toBe('shown');
  });

  it('are another drawing for another width, sharpness, window or colours', async () => {
    const hand = held<SuggestionsDrawing>();
    const { drawn, codeOf } = register(() => hand.promise);
    const owned = windowOf();
    const answers = [codeOf(owned), codeOf(owned, { ...ASKED, width: 601 }), codeOf(owned, { ...ASKED, scale: 2 }), codeOf(windowOf())];
    electron.theme.shouldUseDarkColors = true;
    answers.push(codeOf(owned));
    hand.settle(drawing(0));
    expect(await Promise.all(answers)).toEqual(Array(5).fill('shown'));
    expect(drawn).toHaveBeenCalledTimes(5);
  });

  it('go on after one of them failed', async () => {
    const { drawn, codeOf } = register();
    drawn.mockRejectedValueOnce(new Error('合成故障'));
    const owned = windowOf();
    expect(await Promise.all([codeOf(owned), codeOf(owned, { ...ASKED, step: 2 })])).toEqual(['DESKTOP_REQUEST_FAILED', 'shown']);
  });
});

describe('a link of the picture', () => {
  it('leads to the address main holds for its place, read from the sealed report again', async () => {
    const { call, ask, press } = register();
    const owned = windowOf();
    await ask(owned);
    expect(await press(owned, 2)).toBe('https://www.example.com/2');
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('is unknown, with the service not asked, when this window was not last shown it', async () => {
    const { call, drawn, ask, press } = register();
    const [owned, beside] = [windowOf(), windowOf()];
    expect(await press(owned, 0)).toBe('AI7_SUGGESTIONS_LINK_UNKNOWN');
    await ask(owned);
    // Never drawn there, never shown here, or another step or report.
    const tried = [press(beside, 0), press(owned, 1), press(owned, 0, { ...PLACE, step: 2 }), press(owned, 0, { ...PLACE, reportDigest: 'b2'.repeat(32) })];
    expect(await Promise.all(tried)).toEqual(Array(4).fill('AI7_SUGGESTIONS_LINK_UNKNOWN'));
    // A later drawing, narrower or in other colours, no longer shows link 2; link 1 now has a place of its own and keeps its number.
    drawn.mockResolvedValueOnce(drawing(0, 1));
    await ask(owned, { ...ASKED, width: 300 });
    expect(await Promise.all([press(owned, 2), press(owned, 1)])).toEqual(['AI7_SUGGESTIONS_LINK_UNKNOWN', 'https://www.example.com/1']);
    expect(call).toHaveBeenCalledTimes(3);
    moveTo(owned, null); moveTo(owned, BOOK);
    expect(await press(owned, 0)).toBe('AI7_SUGGESTIONS_LINK_UNKNOWN');
    expect(call).toHaveBeenCalledTimes(3);
  });

  it('is refused when the report no longer answers the markup it was drawn from, or the window moved on meanwhile', async () => {
    const { state, call, ask, press } = register();
    const owned = windowOf();
    await ask(owned);
    state.html = HTML.replace('合成', '改过的合成');
    expect(await press(owned, 0)).toBe('AI7_SUGGESTIONS_LINK_UNKNOWN');
    state.html = HTML;
    call.mockRejectedValueOnce(new ServiceCallError('NATIVE_WEB_REPORT_STALE', '合成'));
    expect(await press(owned, 0)).toBe('NATIVE_WEB_REPORT_STALE');
    call.mockImplementationOnce(async () => { moveTo(owned, OTHER_BOOK); return { html: HTML }; });
    expect(await press(owned, 0)).toBe('AI7_SERVICE_ROUTE_STALE');
  });

  it('is revoked once a later drawing of its step is refused, for a press already under way too, and other steps keep theirs', async () => {
    const { call, drawn, ask, codeOf, press } = register();
    const owned = windowOf();
    await ask(owned);
    await ask(owned, { ...ASKED, step: 2 });
    const readings = [held<{ html: string }>(), held<{ html: string }>()] as const;
    for (const { promise } of readings) call.mockImplementationOnce(() => promise);
    const underWay = [press(owned, 0), press(owned, 0)] as const;
    drawn.mockResolvedValueOnce(null);
    expect(await codeOf(owned, { ...ASKED, width: 300 })).toBe('AI7_SUGGESTIONS_NOT_SHOWN');
    readings[0].settle({ html: HTML });
    expect(await underWay[0]).toBe('AI7_SUGGESTIONS_LINK_UNKNOWN');
    expect(await press(owned, 0)).toBe('AI7_SUGGESTIONS_LINK_UNKNOWN');
    expect(await press(owned, 0, { ...PLACE, step: 2 })).toBe('https://www.example.com/0');
    // Shown again, it can be pressed again; the press from before does not come back with it.
    await ask(owned);
    readings[1].settle({ html: HTML });
    expect(await underWay[1]).toBe('AI7_SUGGESTIONS_LINK_UNKNOWN');
    expect(await press(owned, 0)).toBe('https://www.example.com/0');
  });

  it('is forgotten for the step drawn longest ago once a window has been shown more than 32', async () => {
    const { ask, press } = register();
    const owned = windowOf();
    for (let step = 0; step <= 32; step += 1) await ask(owned, { ...ASKED, step });
    expect(await press(owned, 0, { ...PLACE, step: 0 })).toBe('AI7_SUGGESTIONS_LINK_UNKNOWN');
    expect(await press(owned, 0, { ...PLACE, step: 1 })).toBe('https://www.example.com/0');
  });
});
