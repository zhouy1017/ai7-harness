import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// #1771 W6: the window Google's Search Suggestions are drawn in, against a stand-in for Electron: how the window and its
// session are closed off, what is refused before a window exists, and that every drawing ends with its window gone. What
// Chromium draws is shown by J-01's `search-suggestions-surface`, in real Electron.
type Answer = Record<string, unknown>;
const fake = vi.hoisted(() => ({
  opened: [] as Array<{ options: { webPreferences: Record<string, unknown>; show: boolean }; url: string | null; gone: boolean; denied: string[] }>,
  partitions: [] as unknown[], theme: { shouldUseDarkColors: false },
  before: null as null | ((details: { url: string }, callback: (answer: { cancel: boolean }) => void) => void), network: [] as unknown[],
  permission: [] as boolean[], download: null as null | ((event: { preventDefault(): void }) => void),
  asked: [] as Array<[string, Answer]>, answers: {} as Record<string, (parameters: Answer) => unknown>, speak: null as null | ((method: string, parameters: unknown) => void),
}));
vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined }, shell: {}, nativeTheme: fake.theme,
  session: { fromPartition: (...name: unknown[]) => { fake.partitions.push(name); return {
    webRequest: { onBeforeRequest: (listener: typeof fake.before) => { fake.before = listener; } }, enableNetworkEmulation: (options: unknown) => fake.network.push(options),
    setPermissionCheckHandler: (check: () => boolean) => fake.permission.push(check()),
    setPermissionRequestHandler: (decide: (contents: unknown, name: string, callback: (allowed: boolean) => void) => void) => decide({}, 'media', (allowed) => fake.permission.push(allowed)),
    on: (_event: string, listener: typeof fake.download) => { fake.download = listener; } }; } },
  BrowserWindow: class {
    readonly own: (typeof fake.opened)[number];
    readonly webContents = { setWindowOpenHandler: () => this.own.denied.push('open'), on: (event: string) => this.own.denied.push(event),
      debugger: { attach: () => undefined, on: (_event: string, listener: (event: unknown, method: string, parameters: unknown) => void) => { fake.speak = (method, parameters) => listener({}, method, parameters); },
        sendCommand: async (method: string, parameters: Answer) => { fake.asked.push([method, parameters]); return fake.answers[method]?.(parameters) ?? {}; } } };
    constructor(options: (typeof fake.opened)[number]['options']) { this.own = { options, url: null, gone: false, denied: [] }; fake.opened.push(this.own); }
    async loadURL(url: string) { this.own.url = url; }
    isDestroyed() { return this.own.gone; }
    destroy() { this.own.gone = true; }
  },
}));
import { attemptSearchSuggestions, drawSearchSuggestions, suggestionsPage } from '../../src/main/search-suggestions-surface.js';

const LINK = '<a href="https://www.example.com/a">合成建议</a>';
const never = new AbortController().signal;
const draw = (html = LINK, stop = never) => drawSearchSuggestions(html, { width: 400, scale: 2 }, stop);
const attempt = (html = LINK, stop = never) => attemptSearchSuggestions(html, { width: 400, scale: 2 }, stop);
const methods = (): string[] => fake.asked.map(([method]) => method);
const block = (): void => fake.speak!('Log.entryAdded', { entry: { source: 'security' } });
/** A PNG's signature and header, as far as its size is read. */
const png = (width: number, height: number): Buffer => { const bytes = Buffer.alloc(40); bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20); return bytes; };
/** One page with one link at 10, 10, 100 × 20, on a content 400 × 60. */
function page(address = 'https://www.example.com/a'): void {
  fake.answers = {
    'Page.getLayoutMetrics': () => ({ cssContentSize: { width: 400, height: 60 } }),
    'DOMSnapshot.captureSnapshot': () => ({ strings: [], documents: [{ layout: { styles: [], scrollRects: [], clientRects: [] } }] }),
    'DOM.getDocument': () => ({ root: { backendNodeId: 1, nodeType: 9, localName: '', nodeValue: '', children: [
      { backendNodeId: 2, nodeType: 1, localName: 'a', nodeValue: '', attributes: ['href', address], children: [{ backendNodeId: 3, nodeType: 3, localName: '', nodeValue: ' 合成\u202e建议\n ' }] }] } }),
    'DOM.getContentQuads': () => ({ quads: [[10, 10, 110, 10, 110, 30, 10, 30]] }),
    'DOM.getNodeForLocation': () => ({ backendNodeId: 3 }),
    'Page.captureScreenshot': () => ({ data: png(800, 120).toString('base64') }),
  };
}
beforeEach(() => { fake.opened.length = 0; fake.asked.length = 0; fake.theme.shouldUseDarkColors = false; page(); });
afterEach(() => { vi.useRealTimers(); });

describe('the markup that may be drawn', () => {
  it('is put whole into a page that loads nothing but what it carries', () => {
    const made = suggestionsPage(`<style>.a{color:red}</style>${LINK}`)!;
    expect(made).toContain(`<style>.a{color:red}</style>${LINK}</body>`);
    expect(made).toContain("default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'");
    expect(made.indexOf('Content-Security-Policy')).toBeLessThan(made.indexOf('.a{color:red}'));
  });

  it.each(['script', 'SCRIPT', 'iframe', 'frame', 'object', 'embed', 'form', 'input', 'button', 'base', 'link', 'meta', 'video', 'audio', 'source', 'portal', 'template', 'foreignObject', 'animate', 'set', 'image', 'math', 'noscript', 'x-own'])(
    'is refused whole when it holds a <%s>, before any window exists', async (name) => {
      for (const html of [`${LINK}<${name}>`, `${LINK}<${name}/x>`, `${LINK}</${name}>`, `${LINK}<!-- <${name} a="1"> -->`, `${LINK}<p title="<${name}>">`]) expect(await draw(html), html).toBeNull();
      expect(fake.opened).toEqual([]);
    });

  it.each([['a null character', `${LINK}<scr\0ipt>`], ['half a surrogate pair', `${LINK}\ud800`]])('is refused with %s', (_name, html) => expect(suggestionsPage(html)).toBeNull());
});

describe('the window it is drawn in', () => {
  it('has no script, no preload, no Node, its own memory session and no way out, and is gone once the picture is made', async () => {
    const drawn = await draw();
    expect(drawn).toEqual({ png: new Uint8Array(png(800, 120)), width: 400, height: 60, theme: 'light',
      links: [{ link: 0, label: '合成建议', host: 'www.example.com', boxes: [{ x: 10, y: 10, width: 100, height: 20 }], address: 'https://www.example.com/a' }] });
    const [{ options, url, gone, denied }] = fake.opened as [(typeof fake.opened)[number]];
    expect(options.show).toBe(false);
    // Without `offscreen` a hidden window answers a screenshot only now and then (J-01 proves it draws every time).
    expect(options.webPreferences).toMatchObject({ offscreen: true, javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false, disableDialogs: true });
    expect(options.webPreferences).not.toHaveProperty('preload');
    expect(url).toMatch(/^data:text\/html;charset=utf-8;base64,/u);
    expect(denied).toEqual(expect.arrayContaining(['open', 'will-navigate', 'will-attach-webview']));
    expect(gone).toBe(true);
    // One session, in memory: no `persist:`, no cache, no network, no permission, no download.
    expect(fake.partitions).toEqual([['ai7-search-suggestions', { cache: false }]]);
    expect(fake.network).toEqual([{ offline: true }]);
    expect(fake.permission).toEqual([false, false]);
    const download = { preventDefault: vi.fn() };
    fake.download!(download);
    expect(download.preventDefault).toHaveBeenCalledOnce();
    const cancelled = (address: string): boolean => { let answer = false; fake.before!({ url: address }, ({ cancel }) => { answer = cancel; }); return answer; };
    for (const address of ['https://www.example.com/', 'http://127.0.0.1/', 'file:///C:/a', 'ws://a/', 'ftp://a/', 'blob:null/a', 'chrome://version', 'about:blank']) expect(cancelled(address), address).toBe(true);
    expect(cancelled('data:image/gif;base64,R0')).toBe(false);
  });

  it('draws in the colours of the application, whatever the markup or the system prefers', async () => {
    fake.theme.shouldUseDarkColors = true;
    expect((await draw())!.theme).toBe('dark');
    expect(fake.asked).toContainEqual(['Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }]);
  });

  it.each([
    ['the policy kept something from loading', () => { fake.answers['DOM.getDocument'] = ((tree) => () => { fake.speak!('Log.entryAdded', { entry: { source: 'security' } }); return tree!({}); })(fake.answers['DOM.getDocument']); }],
    ['a link leads to an address that is not public', () => page('https://127.0.0.1/')],
    ['a link leads to another scheme', () => page('javascript:alert(1)')],
    ['a link is partly covered', () => { fake.answers['DOM.getNodeForLocation'] = ({ x }) => ({ backendNodeId: Number(x) < 50 ? 1 : 3 }); }],
    ['no link can be pressed', () => { fake.answers['DOM.getContentQuads'] = () => ({ quads: [] }); }],
    ['the content is too tall', () => { fake.answers['Page.getLayoutMetrics'] = () => ({ cssContentSize: { width: 400, height: 5_000 } }); }],
    ['the content never stops growing sideways', () => { let width = 400; fake.answers['Page.getLayoutMetrics'] = () => ({ cssContentSize: { width: width *= 2, height: 60 } }); }],
    ['the picture is not the page\'s shape', () => { fake.answers['Page.captureScreenshot'] = () => ({ data: png(800, 40).toString('base64') }); }],
    ['the browser stops answering', () => { fake.answers['DOM.getDocument'] = () => { throw new Error('合成故障'); }; }],
  ])('gives no picture when %s, and is gone all the same', async (_name, arrange) => {
    arrange();
    expect(await draw()).toBeNull();
    expect(fake.opened.map(({ gone }) => gone)).toEqual([true]);
  });

  it('is refused before a picture is asked for when something was already kept from loading', async () => {
    // Log.enable hands over what was reported before it. A screenshot that would never come is not waited for.
    fake.answers['Log.enable'] = () => { block(); return {}; };
    fake.answers['Page.captureScreenshot'] = () => new Promise(() => undefined);
    expect(await attempt()).toEqual({ kind: 'refused' });
    expect(methods()).not.toContain('Page.captureScreenshot');
    expect(fake.opened.map(({ gone }) => gone)).toEqual([true]);
  });

  it('is refused as well when that is reported only while the picture is made', async () => {
    fake.answers['Page.captureScreenshot'] = () => { block(); return { data: png(800, 120).toString('base64') }; };
    expect(await attempt()).toEqual({ kind: 'refused' });
    expect(methods()).toContain('Page.captureScreenshot');
    expect(fake.opened.map(({ gone }) => gone)).toEqual([true]);
  });

  it('tells a drawing that failed from markup that is refused, and gives no picture for either', async () => {
    expect(await attempt(`${LINK}<script>`)).toEqual({ kind: 'refused' });
    const { 'Page.captureScreenshot': answered } = fake.answers;
    for (const broken of [() => { throw new Error('合成故障'); }, () => ({ data: png(800, 40).toString('base64') }), () => ({ data: '' })]) {
      fake.answers['Page.captureScreenshot'] = broken;
      expect(await attempt()).toEqual({ kind: 'failed', cause: 'error' });
      expect(await draw()).toBeNull();
    }
    vi.useFakeTimers();
    // Not even a block reported meanwhile makes a refusal of a picture that never came.
    fake.answers['Page.captureScreenshot'] = () => { block(); return new Promise(() => undefined); };
    const late = attempt();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await late).toEqual({ kind: 'failed', cause: 'deadline' });
    expect(vi.getTimerCount()).toBe(0);
    const stop = new AbortController();
    const stopped = attempt(LINK, stop.signal);
    await vi.advanceTimersByTimeAsync(0);
    stop.abort();
    expect(await stopped).toEqual({ kind: 'failed', cause: 'stopped' });
    expect(await attempt(LINK, stop.signal)).toEqual({ kind: 'failed', cause: 'stopped' });
    expect(vi.getTimerCount()).toBe(0);
    expect(fake.opened.every(({ gone }) => gone)).toBe(true);
    // The next one is drawn as if nothing had happened.
    fake.answers['Page.captureScreenshot'] = answered!;
    expect((await attempt()).kind).toBe('drawn');
  });

  it('is gone after eight seconds without a picture, and at once when the drawing is stopped', async () => {
    vi.useFakeTimers();
    fake.answers['Page.captureScreenshot'] = () => new Promise(() => undefined);
    const late = draw();
    await vi.advanceTimersByTimeAsync(7_999);
    expect(fake.opened.map(({ gone }) => gone)).toEqual([false]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await late).toBeNull();
    const stop = new AbortController();
    const stopped = draw(LINK, stop.signal);
    await vi.advanceTimersByTimeAsync(0);
    stop.abort();
    expect(await stopped).toBeNull();
    expect(fake.opened.map(({ gone }) => gone)).toEqual([true, true]);
    expect(await draw(LINK, stop.signal)).toBeNull();
    expect(fake.opened).toHaveLength(2);
  });
});
