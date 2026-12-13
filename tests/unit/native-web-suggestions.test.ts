import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NATIVE_WEB_SUGGESTIONS } from '../../src/renderer/native-web-labels.js';
import { forgetNativeWebSuggestions, nativeWebSuggestionsBlock, nativeWebSuggestionsStrip, type NativeWebSuggestionsApi } from '../../src/renderer/native-web-suggestions.js';
import type { SearchSuggestionsIdentity, SearchSuggestionsPicture } from '../../src/shared/protocol/search-suggestions.js';
import { installMiniDom, miniDocument, MiniElement } from '../support/mini-dom.js';

// Google's Search Suggestions as a window shows them (ADR 0110, #1771), over a synthetic picture: no provider, no markup, no
// address, and a main process that is a stub. Each step is used once, since a strip is kept by the step it shows.

const BOOK = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';
const PNG = new Uint8Array([137, 80, 78, 71]);
const PICTURE: SearchSuggestionsPicture = { png: PNG, width: 640, height: 48, theme: 'light', links: [
  { link: 0, label: '合成建议一', host: 'www.google.com', boxes: [{ x: 60, y: 8, width: 120, height: 32 }] },
  { link: 2, label: '合成建议二 <script>x()</script>', host: 'www.google.com', boxes: [{ x: 190, y: 8, width: 200, height: 16 }, { x: 60, y: 28, width: 90, height: 16 }] }] };

class Watch {
  static all: Watch[] = [];
  readonly watched = new Set<unknown>();
  constructor(readonly report: (entries: Array<{ isIntersecting: boolean; target: unknown }>) => void) { Watch.all.push(this); }
  observe(target: unknown): void { this.watched.add(target); }
  disconnect(): void { this.watched.clear(); }
}
class Sight extends Watch {}
class Size extends Watch {}
class Appearance extends Watch {}
const told = (kind: typeof Watch, node: unknown, isIntersecting = true): void => {
  for (const watch of Watch.all) if (watch instanceof kind && [...watch.watched].some((target) => target === node || (node as MiniElement).contains(target))) watch.report([{ isIntersecting, target: node }]);
};

let restore: () => void;
let step = 0;
// The application's root, which says the theme it shows; the minimal DOM has none of its own.
const page = miniDocument as typeof miniDocument & { documentElement?: MiniElement };
beforeEach(() => {
  restore = installMiniDom(); vi.useFakeTimers(); Watch.all = []; step += 1;
  page.documentElement = new MiniElement('html'); page.documentElement.dataset['theme'] = 'light';
  vi.stubGlobal('IntersectionObserver', Sight); vi.stubGlobal('ResizeObserver', Size); vi.stubGlobal('MutationObserver', Appearance); vi.stubGlobal('devicePixelRatio', 2);
});
afterEach(async () => {
  // Every strip is dropped and its waits run out, so nothing of one test stands in the next one's turn.
  miniDocument.body.replaceChildren(); forgetNativeWebSuggestions(); await vi.runAllTimersAsync();
  delete page.documentElement; vi.useRealTimers(); vi.unstubAllGlobals(); restore();
});
/** The application changed to dark or back, as its root is redecorated. */
async function themed(theme: 'light' | 'dark'): Promise<void> { page.documentElement!.dataset['theme'] = theme; told(Appearance, page.documentElement); await vi.advanceTimersByTimeAsync(300); }

const identity = (): SearchSuggestionsIdentity => ({ bookId: BOOK, runRecordId: RUN, reportDigest: 'a'.repeat(64), step });
function stub(render: NativeWebSuggestionsApi['renderSearchSuggestions'] = async () => PICTURE, open: NativeWebSuggestionsApi['openSourceInBrowser'] = async () => undefined) {
  return { renderSearchSuggestions: vi.fn(render), openSourceInBrowser: vi.fn(open) };
}
const refusal = (code: string, message = ''): Error => Object.assign(new Error(message), { code });
const settle = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(0); };
/** The strip on the page, 480 CSS pixels wide, not yet in sight. */
function mount(api: NativeWebSuggestionsApi, width = 480) {
  const node = nativeWebSuggestionsStrip(identity(), api) as unknown as MiniElement;
  miniDocument.body.append(node);
  const measure = node.querySelector('.native-web-strip-measure') as MiniElement & { clientWidth: number };
  measure.clientWidth = width;
  return { node, measure, see: async () => { told(Sight, node); await settle(); },
    loaded: async () => { node.querySelectorAll('img').at(-1)?.dispatchEvent({ type: 'load' }); await settle(); } };
}
async function shown(api: NativeWebSuggestionsApi) {
  const strip = mount(api);
  await strip.see();
  // Until the picture has loaded it waits unseen, and the strip does not say it is shown.
  expect([strip.node.querySelector('.native-web-strip-picture')!.hidden, strip.node.dataset['nativeWebStrip']]).toEqual([true, 'reading']);
  return strip;
}

describe('asking for the picture', () => {
  it('asks only once the strip is in sight, for the width at hand and the display it is on', async () => {
    const api = stub();
    const strip = mount(api);
    await settle();
    expect(api.renderSearchSuggestions).not.toHaveBeenCalled();
    expect(strip.node.dataset['nativeWebStrip']).toBe('reading');
    await strip.see();
    expect(api.renderSearchSuggestions).toHaveBeenCalledTimes(1);
    expect(api.renderSearchSuggestions).toHaveBeenCalledWith({ ...identity(), width: 480, scale: 2 });
  });

  it('asks again for a changed width and drops the answer to the width no longer asked', async () => {
    const answers: Array<(picture: SearchSuggestionsPicture) => void> = [];
    const api = stub(() => new Promise((answer) => { answers.push(answer); }));
    const strip = mount(api);
    await strip.see();
    told(Size, strip.measure); await vi.advanceTimersByTimeAsync(300);
    expect(api.renderSearchSuggestions).toHaveBeenCalledTimes(1);
    strip.measure.clientWidth = 300;
    told(Size, strip.measure); await vi.advanceTimersByTimeAsync(300);
    answers[0]!({ ...PICTURE, width: 480 }); await settle();
    expect(api.renderSearchSuggestions).toHaveBeenLastCalledWith({ ...identity(), width: 300, scale: 2 });
    expect(strip.node.dataset['nativeWebStrip']).toBe('reading');
    answers[1]!({ ...PICTURE, width: 300 }); await settle();
    await strip.loaded();
    expect(strip.node.querySelectorAll('.native-web-strip-picture').map((box) => box.style['width'])).toEqual(['300px']);
  });

  it('takes the picture away when the application turns dark, and never puts one of the other theme on the page', async () => {
    let theme: 'light' | 'dark' = 'light';
    const api = stub(async () => ({ ...PICTURE, theme }));
    const strip = await shown(api);
    await strip.loaded();
    page.documentElement!.dataset['theme'] = 'dark'; told(Appearance, page.documentElement);
    // At the change itself, before anything settles or is asked: the light picture and its buttons are gone.
    expect([strip.node.querySelectorAll('.native-web-strip-picture, button').length, strip.node.dataset['nativeWebStrip'], api.renderSearchSuggestions.mock.calls.length]).toEqual([0, 'reading', 1]);
    await vi.advanceTimersByTimeAsync(300);
    // The main process's late light answers were not put in its place.
    expect([strip.node.querySelectorAll('.native-web-strip-picture, button.native-web-suggestion').length, strip.node.dataset['nativeWebStrip']]).toEqual([0, 'unreadable']);
    theme = 'dark';
    strip.node.querySelector('[data-native-web-action="read-suggestions-again"]')!.click(); await settle();
    await strip.loaded();
    expect(strip.node.querySelectorAll('.native-web-strip-picture').map((box) => [box.dataset['suggestionsTheme'], box.hidden])).toEqual([['dark', false]]);
    expect(api.renderSearchSuggestions).toHaveBeenLastCalledWith({ ...identity(), width: 480, scale: 2 });
  });

  it('takes the old theme’s picture away out of sight as well, and asks for the new one only when seen again', async () => {
    const api = stub(async () => ({ ...PICTURE, theme: page.documentElement!.dataset['theme'] as 'light' | 'dark' }));
    const strip = await shown(api);
    await strip.loaded();
    told(Sight, strip.node, false);
    page.documentElement!.dataset['theme'] = 'dark'; told(Appearance, page.documentElement);
    expect(strip.node.querySelectorAll('.native-web-strip-picture, button')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(300);
    expect(api.renderSearchSuggestions).toHaveBeenCalledTimes(1);
    await strip.see();
    await strip.loaded();
    expect(strip.node.querySelectorAll('.native-web-strip-picture').map((box) => [box.dataset['suggestionsTheme'], box.hidden])).toEqual([['dark', false]]);
  });

  it('lets go of a picture still loading once something else is asked, whatever its late load says', async () => {
    const api = stub(async ({ width }) => ({ ...PICTURE, width }));
    const strip = await shown(api);
    const stale = strip.node.querySelector('img')!;
    strip.measure.clientWidth = 300;
    told(Size, strip.measure); await vi.advanceTimersByTimeAsync(300);
    // The picture for 480 never loaded in time: it is gone from the strip, and its late load shows nothing.
    stale.dispatchEvent({ type: 'load' }); await settle();
    expect(strip.node.querySelectorAll('.native-web-strip-picture').map((box) => [box.style['width'], box.hidden])).toEqual([['300px', true]]);
    expect(strip.node.dataset['nativeWebStrip']).toBe('reading');
    await strip.loaded();
    expect(strip.node.querySelectorAll('.native-web-strip-picture').map((box) => [box.style['width'], box.hidden])).toEqual([['300px', false]]);
  });

  it('does not show a picture whose theme was left while it loaded', async () => {
    const api = stub(async () => ({ ...PICTURE, theme: page.documentElement!.dataset['theme'] as 'light' | 'dark' }));
    const strip = await shown(api);
    page.documentElement!.dataset['theme'] = 'dark';
    await strip.loaded();
    // The light picture is gone unseen and the dark one was asked for in its place.
    expect(strip.node.querySelectorAll('.native-web-strip-picture').map((box) => [box.dataset['suggestionsTheme'], box.hidden])).toEqual([['dark', true]]);
    expect([strip.node.dataset['nativeWebStrip'], api.renderSearchSuggestions.mock.calls.length]).toEqual(['reading', 2]);
    await strip.loaded();
    expect([strip.node.querySelector('.native-web-strip-picture')!.hidden, strip.node.dataset['nativeWebStrip']]).toEqual([false, 'shown']);
  });

  it('asks again by itself while the main process is busy, then says so and waits for 再读一次', async () => {
    const api = stub(async () => { throw refusal('AI7_SUGGESTIONS_BUSY', '合成：正在画别的搜索建议。'); });
    const strip = mount(api);
    await strip.see();
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.renderSearchSuggestions).toHaveBeenCalledTimes(3);
    expect(strip.node.dataset['nativeWebStrip']).toBe('unreadable');
    expect(strip.node.querySelector('.native-web-strip-status')!.textContent).toBe('合成：正在画别的搜索建议。');
    strip.node.querySelector('[data-native-web-action="read-suggestions-again"]')!.click();
    await settle();
    expect(api.renderSearchSuggestions).toHaveBeenCalledTimes(4);
  });
});

describe('the picture and its links', () => {
  it('shows the picture at its own size with one button a link, named by its words and where it leads', async () => {
    const strip = await shown(stub());
    await strip.loaded();
    expect(strip.node.dataset['nativeWebStrip']).toBe('shown');
    const box = strip.node.querySelector('.native-web-strip-picture')!;
    expect([box.style['width'], box.style['height'], box.getAttribute('aria-label')]).toEqual(['640px', '48px', 'Google 搜索建议']);
    const buttons = box.querySelectorAll('button');
    expect(buttons.map((button) => [button.dataset['suggestionLink'], button.getAttribute('aria-label'), button.style['left'], button.style['top'], button.style['width'], button.style['height']])).toEqual([
      ['0', '合成建议一（在浏览器中打开 www.google.com）', '60px', '8px', '120px', '32px'],
      ['2', '合成建议二 <script>x()</script>（在浏览器中打开 www.google.com）', '190px', '8px', '200px', '16px']]);
    // A link over two lines is one stop of the keyboard: its second line is a plain box at its own place.
    const line = box.querySelector('.native-web-suggestion-line')!;
    expect([line.tagName, line.style['left'], line.style['top'], line.style['width']]).toEqual(['SPAN', '60px', '28px', '90px']);
    expect(strip.node.querySelectorAll('a, iframe, script, style, form')).toHaveLength(0);
    expect(strip.node.textContent).toBe('');
  });

  it('opens a link by the sealed step and the place of the link, on the press alone and once at a time', async () => {
    let opened!: () => void;
    const api = stub(undefined, () => new Promise<void>((done) => { opened = done; }));
    const strip = await shown(api);
    await strip.loaded();
    expect(api.openSourceInBrowser).not.toHaveBeenCalled();
    const [, second] = strip.node.querySelectorAll('button');
    strip.node.querySelector('.native-web-suggestion-line')!.click();
    second!.click();
    expect(api.openSourceInBrowser).toHaveBeenCalledTimes(1);
    expect(api.openSourceInBrowser).toHaveBeenCalledWith({ ...identity(), link: 2 });
    expect(second!.getAttribute('aria-disabled')).toBe('true');
    opened(); await settle();
    expect(second!.hasAttribute('aria-disabled')).toBe(false);
    expect(strip.node.querySelector('.native-web-strip-status')!.textContent).toBe('已在浏览器中打开。');
  });

  it('says a refusal in its own sentence, and draws again when the main process no longer knows the picture', async () => {
    const api = stub(undefined, async () => { throw refusal('AI7_SUGGESTIONS_LINK_UNKNOWN', '合成：请等搜索建议重新显示后再按。'); });
    const strip = await shown(api);
    await strip.loaded();
    const pressed = strip.node.querySelectorAll('button.native-web-suggestion')[1]!;
    pressed.focus(); pressed.click(); await settle();
    expect(strip.node.querySelector('.native-web-strip-status')!.textContent).toBe('合成：请等搜索建议重新显示后再按。');
    expect(api.renderSearchSuggestions).toHaveBeenCalledTimes(2);
    expect(api.openSourceInBrowser).toHaveBeenCalledTimes(1);
    // The buttons the main process no longer knows are gone until the picture is back; then the keyboard stands on the same link again.
    expect(strip.node.querySelectorAll('button.native-web-suggestion').filter((button) => !button.parentElement!.hidden)).toHaveLength(0);
    await strip.loaded();
    const again = strip.node.querySelectorAll('button.native-web-suggestion')[1]!;
    expect([again === pressed, miniDocument.activeElement === again, again.dataset['suggestionLink']]).toEqual([false, true, '2']);
  });
});

describe('what cannot be shown', () => {
  it('says so and shows no picture, no button and no way to ask for the same refusal again', async () => {
    const strip = mount(stub(async () => { throw refusal('AI7_SUGGESTIONS_NOT_SHOWN', '合成：这些搜索建议不能照原样显示。'); }));
    await strip.see();
    expect(strip.node.dataset['nativeWebStrip']).toBe('not-shown');
    expect(strip.node.textContent).toBe('合成：这些搜索建议不能照原样显示。');
    expect(strip.node.querySelectorAll('img, button')).toHaveLength(0);
  });

  it('never leaves a button over a picture that did not load', async () => {
    const strip = await shown(stub());
    strip.node.querySelector('img')!.dispatchEvent({ type: 'error' }); await settle();
    expect(strip.node.dataset['nativeWebStrip']).toBe('not-shown');
    expect(strip.node.textContent).toBe(NATIVE_WEB_SUGGESTIONS.unshown);
    expect(strip.node.querySelectorAll('img, button')).toHaveLength(0);
  });
});

describe('a picture already on the page', () => {
  const resized = async (strip: ReturnType<typeof mount>): Promise<void> => { strip.measure.clientWidth -= 100; told(Size, strip.measure); await vi.advanceTimersByTimeAsync(5000); };

  it.each([['AI7_SUGGESTIONS_NOT_SHOWN', 'not-shown'], ['NATIVE_WEB_REPORT_STALE', 'unreadable'], ['AI7_SOURCE_NOT_IN_WINDOW', 'unreadable']])(
    'goes with its buttons when a later ask is refused with %s', async (code, state) => {
      const api = stub();
      const strip = await shown(api);
      await strip.loaded();
      api.renderSearchSuggestions.mockRejectedValue(refusal(code, '合成：拒绝的说明。'));
      await resized(strip);
      expect([strip.node.querySelectorAll('img, button.native-web-suggestion').length, strip.node.dataset['nativeWebStrip']]).toEqual([0, state]);
      expect(strip.node.querySelector('.native-web-strip-status')!.textContent).toBe('合成：拒绝的说明。');
    });

  it('stays through a passing failure, since it is still what the provider sent', async () => {
    const api = stub();
    const strip = await shown(api);
    await strip.loaded();
    api.renderSearchSuggestions.mockRejectedValue(refusal('AI7_SUGGESTIONS_BUSY', '合成：正在画别的搜索建议。'));
    await resized(strip);
    expect([strip.node.querySelectorAll('button.native-web-suggestion').length, strip.node.dataset['nativeWebStrip']]).toEqual([2, 'shown']);
    // The next change of the page asks again.
    api.renderSearchSuggestions.mockResolvedValue({ ...PICTURE, width: 300 });
    await resized(strip);
    await strip.loaded();
    expect(strip.node.querySelectorAll('.native-web-strip-picture').map((box) => box.style['width'])).toEqual(['300px']);
  });
});

describe('a strip that leaves the page', () => {
  it('ends with its picture and its watching as the page changes, and the step is drawn anew afterwards', async () => {
    const api = stub();
    const strip = await shown(api);
    await strip.loaded();
    told(Appearance, miniDocument.body);
    expect(strip.node.querySelectorAll('img')).toHaveLength(1);
    miniDocument.body.replaceChildren();
    told(Appearance, miniDocument.body);
    expect(strip.node.querySelectorAll('img, button')).toHaveLength(0);
    expect(Watch.all.filter((watch) => watch.watched.size > 0)).toHaveLength(0);
    expect(nativeWebSuggestionsStrip(identity(), api)).not.toBe(strip.node);
  });
});

describe('one step shown in two places', () => {
  it('has a strip in each, and each place keeps its own when the screen draws again', async () => {
    const api = stub();
    const drawn = (): MiniElement[] => { const pair = [0, 1].map(() => nativeWebSuggestionsStrip(identity(), api) as unknown as MiniElement); miniDocument.body.replaceChildren(...pair); return pair; };
    const first = drawn();
    expect(first[0]).not.toBe(first[1]);
    await settle();
    expect(drawn().map((strip, at) => strip === first[at])).toEqual([true, true]);
  });

  it('keeps to its named place when only one of the places is drawn again', async () => {
    const api = stub();
    const [result, entry] = ['outcome', 'history'].map((slot) => nativeWebSuggestionsStrip(identity(), api, { slot }) as unknown as MiniElement);
    miniDocument.body.append(result!, entry!);
    await settle();
    // The history entry alone is drawn again: it gets its own strip back, never the result's.
    expect(nativeWebSuggestionsStrip(identity(), api, { slot: 'history' })).toBe(entry);
    expect(result!.isConnected).toBe(true);
  });

  it('is never taken from where it stands into another part of the page', async () => {
    const api = stub();
    const strip = mount(api);
    await settle();
    const elsewhere = miniDocument.createElement('section');
    miniDocument.body.append(elsewhere);
    expect(nativeWebSuggestionsStrip(identity(), api, { home: elsewhere as unknown as HTMLElement })).not.toBe(strip.node);
    expect(strip.node.isConnected).toBe(true);
  });
});

describe('a screen that draws itself again', () => {
  it('takes the same strip back without asking again; a strip that left the page is drawn anew', async () => {
    const api = stub();
    const strip = mount(api);
    await strip.see();
    const block = nativeWebSuggestionsBlock([{ identity: identity(), place: '正文第 2 部分' }], api) as unknown as MiniElement;
    miniDocument.body.replaceChildren(block);
    expect(block.querySelector('.native-web-strip')).toBe(strip.node);
    expect(block.querySelector('.native-web-suggestions-place')!.textContent).toBe('正文第 2 部分');
    expect(block.querySelector('.native-web-suggestions-lead')!.textContent).toBe(NATIVE_WEB_SUGGESTIONS.lead);
    told(Sight, strip.node); await settle();
    expect(api.renderSearchSuggestions).toHaveBeenCalledTimes(1);
    miniDocument.body.replaceChildren();
    forgetNativeWebSuggestions();
    expect(nativeWebSuggestionsStrip(identity(), api)).not.toBe(strip.node);
  });
});
