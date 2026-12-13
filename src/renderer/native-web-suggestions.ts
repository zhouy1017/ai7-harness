import { NATIVE_WEB_RUN_READ_AGAIN, NATIVE_WEB_SUGGESTIONS, nativeSuggestionName } from './native-web-labels.js';
import { rendererApi } from './navigation-generation.js';
import { SOURCE_OPENED } from './source-link.js';

/**
 * Google's Search Suggestions beside the answer they came with (ADR 0110, Issue #1771). They are third-party markup, and no
 * window ever receives it: the main process draws it and answers a picture with the places of its links. This module shows that
 * picture exactly as it came, at its own size, and puts one real button over each link. A press names the sealed step and the
 * link's place, never an address. The picture is asked for only while its strip is on screen, and again when the width at hand,
 * the display's sharpness or the application's light or dark theme changed. Nothing of it is stored, logged or counted.
 */
export interface NativeWebSuggestionsIdentity {
  readonly bookId: string;
  readonly runRecordId: string;
  readonly reportDigest: string;
  /** The step's place in the sealed report, from 0, whichever page of steps it was read in. */
  readonly step: number;
}

interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** What the main process answers: the picture, its size in CSS pixels, and each link's boxes in the same pixels. */
export interface NativeWebSuggestionsPicture {
  readonly png: Uint8Array;
  readonly width: number;
  readonly height: number;
  /** The application theme the picture was drawn for. */
  readonly theme: 'light' | 'dark';
  /** `link` is the link's place among all links of the sealed step, and is what a press sends back. */
  readonly links: ReadonlyArray<{ readonly link: number; readonly label: string; readonly host: string; readonly boxes: ReadonlyArray<Box> }>;
}

/** The window's two calls this module makes. A window without the first shows no picture and asks nothing. */
export interface NativeWebSuggestionsApi {
  renderSearchSuggestions(input: NativeWebSuggestionsIdentity & { readonly width: number; readonly scale: number }): Promise<NativeWebSuggestionsPicture>;
  openSourceInBrowser(input: NativeWebSuggestionsIdentity & { readonly link: number }): Promise<unknown>;
}

/** The calls of the window itself, or `null` where it has none: then nothing is asked and the caller says so in words. */
export function windowSuggestionsApi(): NativeWebSuggestionsApi | null {
  const api = rendererApi as unknown as Partial<NativeWebSuggestionsApi>;
  try {
    return typeof api.renderSearchSuggestions !== 'function' || typeof api.openSourceInBrowser !== 'function' ? null
      : { renderSearchSuggestions: (input) => api.renderSearchSuggestions!(input), openSourceInBrowser: (input) => api.openSourceInBrowser!(input) };
  } catch {
    // No window stands behind the page at all.
    return null;
  }
}

// The bounds the main process accepts for the asked width and sharpness.
const WIDTH = [160, 4096] as const;
const SCALE = [0.5, 4] as const;
const SETTLE_MS = 200;
const BUSY_WAIT_MS = 800;
const BUSY_TRIES = 2;
const THEME_TRIES = 2;
// A refusal that will be the same however often it is asked: no 再读一次 beside it.
const FINAL = new Set(['AI7_SUGGESTIONS_NOT_SHOWN', 'NATIVE_WEB_SUGGESTIONS_NOT_FOUND']);
const BUSY = 'AI7_SUGGESTIONS_BUSY';

const clamp = (value: number, [low, high]: readonly [number, number]): number => Math.min(high, Math.max(low, value));
const codeOf = (error: unknown): string | null => error !== null && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string' ? (error as { code: string }).code : null;
function sentenceOf(error: unknown, fallback: string): string {
  const message = error !== null && typeof error === 'object' ? (error as { message?: unknown }).message : null;
  return typeof message === 'string' && message.trim().length > 0 ? message : fallback;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// The main process draws one picture at a time: this window asks for one at a time as well, in the order the strips came into
// sight. The line keeps no answer: once a strip has its picture, nothing here holds it.
let line: Promise<void> = Promise.resolve();
function inTurn<T>(act: () => Promise<T>): Promise<T> {
  const answer = line.then(act, act);
  line = answer.then(() => undefined, () => undefined);
  return answer;
}
const wait = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms); });

interface Strip {
  readonly node: HTMLElement;
  /** The drawing pass that last took the strip: one pass never hands the same strip out twice. */
  pass: number;
  /** Whether the strip ever stood in the page. One that did and no longer does is ended. */
  stood: boolean;
  stop(): void;
}
// The strips of this window, by sealed step: more than one only where one drawing shows the same step in two places. A screen
// that draws itself again takes its strip back as it stands, so the picture is neither asked for nor drawn twice.
const strips = new Map<string, Strip[]>();
// One synchronous drawing is one pass; the next begins once it has returned.
let pass = 0;
let passOpen = false;
function thisPass(): number {
  if (!passOpen) { passOpen = true; pass += 1; queueMicrotask(() => { passOpen = false; }); }
  return pass;
}

function endWhere(gone: (key: string, strip: Strip) => boolean): void {
  for (const [key, held] of strips) {
    const left = held.filter((strip) => { if (!gone(key, strip)) return true; strip.stop(); return false; });
    if (left.length === 0) strips.delete(key); else if (left.length !== held.length) strips.set(key, left);
  }
  if (strips.size === 0) { removal?.disconnect(); removal = null; }
}
// A strip ends when it leaves the page: the page's own changes tell that, with no timer. A strip moved to a new drawing within
// one change of the page is back in the page when this is told, and stays.
let removal: MutationObserver | null = null;
const endRemoved = (): void => endWhere((_key, strip) => { if (strip.node.isConnected) { strip.stood = true; return false; } return strip.stood; });
function watchRemoval(): void {
  const body = (document as Partial<Document>).body;
  if (removal !== null || typeof MutationObserver === 'undefined' || body == null) return;
  removal = new MutationObserver(endRemoved);
  removal.observe(body, { childList: true, subtree: true });
}

/** A new opening of a Book screen draws its suggestions again: every strip not on the page is ended. */
export function forgetNativeWebSuggestions(): void {
  endWhere((_key, strip) => !strip.node.isConnected);
}

/** What the strip was last asked for: an answer for anything else is dropped. */
interface Asked { readonly width: number; readonly scale: number; readonly theme: 'light' | 'dark' }

/** The theme the application shows now, as its root says it: what a picture must have been drawn for to be on the page. */
const shownTheme = (): 'light' | 'dark' => (document as Partial<Document>).documentElement?.dataset['theme'] === 'dark' ? 'dark' : 'light';

function createStrip(identity: NativeWebSuggestionsIdentity, api: NativeWebSuggestionsApi): Strip {
  const node = el('div', 'native-web-strip');
  node.dataset['nativeWebStrip'] = 'reading';
  node.dataset['nativeWebStep'] = String(identity.step);
  // The strip is laid out from the start, empty and unseen, so the width at hand can be read before any picture stands in it.
  // That width is read from an empty line, which a wide picture does not stretch.
  const scroller = el('div', 'native-web-strip-scroll');
  const measure = el('div', 'native-web-strip-measure');
  scroller.append(measure);
  const status = el('p', 'field-note native-web-strip-status', NATIVE_WEB_SUGGESTIONS.reading);
  status.setAttribute('role', 'status');
  node.append(scroller, status);

  let stopped = false;
  // How often in a row a picture came for a theme the application no longer shows.
  let offTheme = 0;
  let inSight = typeof IntersectionObserver === 'undefined';
  let asked: Asked | null = null;
  let turn = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // The picture on the page with the theme it was drawn for, and the one still loading with its address.
  let picture: { readonly box: HTMLElement; readonly theme: 'light' | 'dark' } | null = null;
  let pending: { readonly box: HTMLElement; readonly address: string } | null = null;
  // The link the keyboard stood on when its picture had to be drawn again: its new button gets the keyboard back.
  let returnTo: string | undefined;
  const dropPending = (): void => { if (pending !== null) { pending.box.remove(); URL.revokeObjectURL(pending.address); pending = null; } };
  /** Nothing of a picture stays: neither the one on the page with its buttons nor one still loading. */
  const clear = (): void => { dropPending(); picture?.box.remove(); picture = null; scroller.removeAttribute('tabindex'); };

  const say = (state: 'reading' | 'shown' | 'not-shown' | 'unreadable', words: string, again = false): void => {
    node.dataset['nativeWebStrip'] = state;
    status.textContent = words;
    node.querySelector('[data-native-web-action="read-suggestions-again"]')?.remove();
    if (!again) return;
    const press = el('button', 'quiet btn', NATIVE_WEB_RUN_READ_AGAIN);
    press.type = 'button';
    press.dataset['nativeWebAction'] = 'read-suggestions-again';
    press.addEventListener('click', () => { asked = null; offTheme = 0; ask(); });
    node.append(press);
  };

  function open(link: number, control: HTMLButtonElement): void {
    if (control.getAttribute('aria-disabled') === 'true') return;
    // The button stays where the keyboard left it while the press runs: it is marked busy, not disabled.
    control.setAttribute('aria-disabled', 'true');
    status.textContent = '';
    void api.openSourceInBrowser({ ...identity, link }).then(() => { control.removeAttribute('aria-disabled'); status.textContent = SOURCE_OPENED; }, (error: unknown) => {
      control.removeAttribute('aria-disabled');
      const words = sentenceOf(error, NATIVE_WEB_SUGGESTIONS.openFailed);
      status.textContent = words;
      if (codeOf(error) !== 'AI7_SUGGESTIONS_LINK_UNKNOWN' || stopped || picture?.box.contains(control) !== true) return;
      // The main process opens a link only of a picture it drew for this opening. The buttons it no longer knows go, the picture
      // is drawn again, and the refusal stays in words meanwhile; nothing is pressed for the editor.
      if (document.activeElement === control) returnTo = String(link);
      clear(); asked = null; ask();
      status.textContent = words;
    });
  }

  function draw(answer: NativeWebSuggestionsPicture): void {
    const box = el('div', 'native-web-strip-picture');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', NATIVE_WEB_SUGGESTIONS.group);
    // Exactly the size the picture was drawn for, written through the style object: the page's policy admits no style attribute.
    box.style.width = `${answer.width}px`;
    box.style.height = `${answer.height}px`;
    box.dataset['suggestionsTheme'] = answer.theme;
    const image = el('img', 'native-web-strip-image');
    image.alt = answer.links.length === 0 ? NATIVE_WEB_SUGGESTIONS.group : '';
    image.draggable = false;
    box.append(image);
    for (const { link, label, host, boxes } of answer.links) {
      const name = nativeSuggestionName(label, host);
      const control = el('button', 'native-web-suggestion');
      control.type = 'button';
      control.dataset['nativeWebAction'] = 'open-suggestion';
      control.dataset['suggestionLink'] = String(link);
      control.setAttribute('aria-label', name);
      control.title = name;
      control.addEventListener('click', () => open(link, control));
      // One link is one stop of the keyboard however many lines it takes: its first box is the button, every further box
      // presses that button and shows the same ring.
      const parts: HTMLElement[] = [control, ...boxes.slice(1).map(() => el('span', 'native-web-suggestion-line'))];
      parts.forEach((part, index) => {
        const place = boxes[index]!;
        part.style.left = `${place.x}px`; part.style.top = `${place.y}px`; part.style.width = `${place.width}px`; part.style.height = `${place.height}px`;
        if (part !== control) { part.title = name; part.addEventListener('click', () => { control.focus(); control.click(); }); }
      });
      const ring = (on: boolean): void => { for (const part of parts) if (part !== control) part.classList[on ? 'add' : 'remove']('is-focused'); };
      control.addEventListener('focus', () => ring(true));
      control.addEventListener('blur', () => ring(false));
      box.append(...parts);
    }
    dropPending();
    const loading = pending = { box, address: URL.createObjectURL(new Blob([answer.png as BlobPart], { type: 'image/png' })) };
    // Whether this picture is still the one awaited: a newer ask, a refusal or the strip's end has let go of it otherwise.
    const awaited = (): boolean => { if (pending !== loading) return false; URL.revokeObjectURL(loading.address); pending = null; return true; };
    // The new picture waits in the strip unseen, and the one in place stays until it can be seen: a window being resized does
    // not flash empty.
    box.hidden = true;
    scroller.append(box);
    image.addEventListener('load', () => {
      if (!awaited()) return;
      // The application changed theme while the picture loaded: it is not shown, and the present theme's is asked for.
      if (answer.theme !== shownTheme()) { box.remove(); asked = null; ask(); return; }
      // The keyboard is given back only while it stands nowhere else.
      const active = document.activeElement;
      const lost = returnTo !== undefined && (active === null || active === document.body || !active.isConnected) ? returnTo : undefined;
      returnTo = undefined;
      const held = picture?.box.contains(document.activeElement) === true ? (document.activeElement as HTMLElement).dataset['suggestionLink'] : lost;
      const left = scroller.scrollLeft;
      picture?.box.remove();
      picture = { box, theme: answer.theme };
      box.hidden = false;
      // A picture with no link in it is still reached and scrolled by keyboard.
      if (answer.links.length === 0) scroller.tabIndex = 0; else scroller.removeAttribute('tabindex');
      scroller.scrollLeft = left;
      // A picture drawn again in place keeps where it was scrolled to; one that had to go first is scrolled to the link instead.
      if (held !== undefined) box.querySelector<HTMLElement>(`[data-suggestion-link="${held}"]`)?.focus({ preventScroll: lost === undefined });
      // What a press last said stays when the picture is only drawn again; the words of waiting go.
      say('shown', node.dataset['nativeWebStrip'] === 'shown' ? status.textContent ?? '' : '');
    });
    image.addEventListener('error', () => {
      if (!awaited()) return;
      // A picture that cannot be seen is said as such; no button is left standing over nothing.
      box.remove(); clear();
      say('not-shown', NATIVE_WEB_SUGGESTIONS.unshown);
    });
    image.src = loading.address;
  }

  function ask(): void {
    if (stopped || !inSight || !node.isConnected) return;
    const room = Math.floor(measure.clientWidth);
    // A strip that is not laid out has no width to ask for; it asks when it is.
    if (!(room > 0)) return;
    const want: Asked = { width: clamp(room, WIDTH), scale: clamp(typeof devicePixelRatio === 'number' ? devicePixelRatio : 1, SCALE), theme: shownTheme() };
    if (asked !== null && asked.width === want.width && asked.scale === want.scale && asked.theme === want.theme) return;
    asked = want;
    const mine = ++turn;
    const current = (): boolean => !stopped && mine === turn;
    // A picture still loading answers what is no longer asked; one on the page stays only while it is of the theme now shown.
    dropPending();
    if (picture !== null && picture.theme !== want.theme) clear();
    if (picture === null) say('reading', NATIVE_WEB_SUGGESTIONS.reading);
    const read = async (): Promise<NativeWebSuggestionsPicture | null> => {
      for (let tries = 0; ; tries += 1) {
        // An ask the strip has moved on from is not sent at all.
        if (!current()) return null;
        try { return await api.renderSearchSuggestions({ ...identity, width: want.width, scale: want.scale }); }
        catch (error) { if (codeOf(error) !== BUSY || tries >= BUSY_TRIES) throw error; }
        await wait(BUSY_WAIT_MS);
      }
    };
    void inTurn(read).then((answer) => {
      if (answer === null || !current()) return;
      if (answer.theme === shownTheme()) { offTheme = 0; draw(answer); return; }
      // Drawn for a theme the application has left: it is not put on the page, and the picture for the present theme is asked for.
      asked = null;
      offTheme += 1;
      if (offTheme <= THEME_TRIES) { ask(); return; }
      clear();
      say('unreadable', NATIVE_WEB_SUGGESTIONS.unreadable, true);
    }, (error: unknown) => {
      if (!current()) return;
      // What was asked is forgotten, so the next change of the page or a press asks again.
      asked = null;
      const code = codeOf(error);
      // Only a passing failure leaves the picture in place, and only one of the theme shown: it is still what the provider
      // sent, drawn for another width. Any refusal takes the picture and its buttons away.
      if ((code === null || code === BUSY) && picture !== null && picture.theme === shownTheme()) return;
      clear();
      if (FINAL.has(code ?? '')) say('not-shown', sentenceOf(error, NATIVE_WEB_SUGGESTIONS.unshown));
      else say('unreadable', sentenceOf(error, NATIVE_WEB_SUGGESTIONS.unreadable), true);
    });
  }

  const later = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; ask(); }, SETTLE_MS);
  };
  const sight = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
    inSight = entries.at(-1)?.isIntersecting === true;
    if (inSight) ask();
  });
  sight?.observe(node);
  const size = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later);
  size?.observe(measure);
  // The root is redecorated whenever the application's appearance changes, in this window or from another. A picture of the
  // theme just left goes at once with its buttons, in sight or not, and what was asked for it is answered to nobody; the new
  // theme's picture is asked for as after any other change, once things have settled and only in sight.
  const root = (document as Partial<Document>).documentElement;
  const appearance = typeof MutationObserver === 'undefined' || root === undefined ? null : new MutationObserver(() => {
    if (picture !== null && picture.theme !== shownTheme()) { turn += 1; asked = null; clear(); say('reading', NATIVE_WEB_SUGGESTIONS.reading); }
    later();
  });
  appearance?.observe(root!, { attributes: true, attributeFilter: ['data-theme'] });
  // Zoom and a move to another display change the sharpness without always changing the strip's own width.
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('resize', later);

  return { node, pass: 0, stood: false, stop: () => {
    stopped = true;
    sight?.disconnect(); size?.disconnect(); appearance?.disconnect();
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') window.removeEventListener('resize', later);
    if (timer !== null) clearTimeout(timer);
    clear();
  } };
}

/**
/**
 * Where on the page a strip stands, as far as the caller knows it: `home` is the part of the page being drawn again, `slot`
 * names the place where one screen shows the same Run in more than one.
 */
export interface NativeWebSuggestionsPlace { readonly home?: HTMLElement | undefined; readonly slot?: string | undefined }

/**
 * The strip of one sealed step. A step drawn before in this window gives the same strip back, to be put where the screen now
 * draws it; a strip of another Book is ended first. One drawing never gets the same strip twice, and a strip of another slot,
 * or one standing outside `home`, is never taken from where it stands: a step shown in two places has a strip in each.
 */
export function nativeWebSuggestionsStrip(identity: NativeWebSuggestionsIdentity, api: NativeWebSuggestionsApi, { home, slot }: NativeWebSuggestionsPlace = {}): HTMLElement {
  endWhere((key) => !key.startsWith(`${identity.bookId}\n`));
  const key = [identity.bookId, identity.runRecordId, identity.reportDigest, identity.step, slot ?? ''].join('\n');
  const now = thisPass();
  const held = strips.get(key) ?? [];
  const free = held.find((strip) => strip.pass !== now && !(home !== undefined && strip.node.isConnected && !home.contains(strip.node)));
  if (free !== undefined) {
    free.pass = now;
    // Moving the strip to the new drawing takes the keyboard's place from it: it is given back once the strip stands again.
    const focused = free.node.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    if (focused !== null) queueMicrotask(() => { if (focused.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true }); });
    return free.node;
  }
  const strip = createStrip(identity, api);
  strip.pass = now;
  strips.set(key, [...held, strip]);
  watchRemoval();
  return strip.node;
}

/**
 * The suggestions of one Run as they stand in the open beside its result: one strip for each step that came with them, under
 * the part of the work the step answered. `null` when no step has any.
 */
export function nativeWebSuggestionsBlock(entries: ReadonlyArray<{ readonly identity: NativeWebSuggestionsIdentity; readonly place: string }>, api: NativeWebSuggestionsApi, where?: NativeWebSuggestionsPlace): HTMLElement | null {
  if (entries.length === 0) return null;
  const block = el('div', 'native-web-suggestions-block');
  block.dataset['nativeWebSuggestionsBlock'] = String(entries.length);
  const list = el('ul', 'native-web-suggestions-list');
  for (const { identity, place } of entries) {
    const item = el('li', 'native-web-suggestions-item');
    item.append(el('p', 'native-web-suggestions-place', place), nativeWebSuggestionsStrip(identity, api, where));
    list.append(item);
  }
  block.append(el('p', 'field-note native-web-suggestions-lead', NATIVE_WEB_SUGGESTIONS.lead), list);
  return block;
}
