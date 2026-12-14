import { BrowserWindow, nativeTheme, session, type Session } from 'electron';
import { checkBrowserAddress } from '../shared/browser-address.js';
import type { RenderSearchSuggestionsInput, SearchSuggestionsBox, SearchSuggestionsPicture } from '../shared/protocol/search-suggestions.js';
import { installOfflineDenial } from './session-denial.js';
import { isPublicPage, lockWindowNavigation } from './source-browser.js';

/**
 * The one place Google's Search Suggestions are drawn (ADR 0110, Issue #1771): third-party HTML, laid out by a hidden window
 * that has no script, no preload, no network, no file and no stored data, and that lives for one picture. What leaves it is the
 * picture and where its links are. The markup is drawn as it came or not at all.
 */
export interface SuggestionsDrawing extends Omit<SearchSuggestionsPicture, 'links'> {
  readonly links: ReadonlyArray<SearchSuggestionsPicture['links'][number] & { readonly address: string }>;
}

/**
 * How one drawing ended. `refused` is an answer about the markup; `failed` says nothing about it: the browser ran out of time or
 * broke, or the drawing was stopped. A window is told the same of both. J-01 tells them apart, so that no failure passes for a refusal.
 */
export type SuggestionsAttempt = { readonly kind: 'drawn'; readonly drawing: SuggestionsDrawing } | { readonly kind: 'refused' } | { readonly kind: 'failed'; readonly cause: 'deadline' | 'stopped' | 'error' };

export type DrawSearchSuggestions = (html: string, size: Pick<RenderSearchSuggestionsInput, 'width' | 'scale'>, stop: AbortSignal) => Promise<SuggestionsDrawing | null>;

const DEADLINE_MS = 8_000;
/** Sideways scrolling is laid out at its full width, so the picture may be wider than it was asked for. */
const MAX_WIDTH = 8_192;
const MAX_HEIGHT = 2_048;
/** Device pixels: a side, and the whole picture. A larger one is drawn less sharp and in the same layout. */
const MAX_PIXEL_SIDE = 8_192;
const MAX_PIXELS = 16_000_000;
const MAX_PNG_BYTES = 8 * 1024 * 1024;
const MAX_LINKS = 64;
const MAX_LABEL = 200;
/** The viewport's height while the content's own is measured. */
const MEASURING_HEIGHT = 16;

/** Elements that only show something. Anything that loads, runs, submits, embeds or redirects refuses the markup whole. */
const ELEMENTS = new Set(['html', 'head', 'body', 'style', 'a', 'abbr', 'b', 'bdi', 'bdo', 'br', 'cite', 'code', 'dd', 'div', 'dl', 'dt', 'em', 'footer', 'h1', 'h2', 'h3', 'h4',
  'h5', 'h6', 'header', 'hr', 'i', 'img', 'li', 'main', 'mark', 'nav', 'ol', 'p', 'q', 's', 'section', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'ul', 'wbr',
  'svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon', 'defs', 'symbol', 'use', 'clippath', 'mask', 'lineargradient', 'radialgradient', 'stop',
  'title', 'desc', 'text', 'tspan']);

const POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";

/**
 * The page the markup is drawn in, or `null` for markup that is not only something to look at. Every `<` before a letter counts,
 * so each tag a parser could ever open is read, whatever comment, attribute or style it stands in.
 */
export function suggestionsPage(html: string): string | null {
  if (!html.isWellFormed() || html.includes('\0')) return null;
  for (const [, name] of html.matchAll(/<\/?([a-z][^\s/>]*)/giu)) if (!ELEMENTS.has(name!.toLowerCase())) return null;
  // The margin keeps an outline or a shadow the markup draws around itself inside the picture.
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><style>body{margin:4px}</style></head><body>${html}</body></html>`;
}

let markupSession: Session | undefined;
function offlineSession(): Session {
  if (markupSession === undefined) {
    // No `persist:`: the session is in memory, and it has no cache either.
    markupSession = session.fromPartition('ai7-search-suggestions', { cache: false });
    installOfflineDenial(markupSession);
  }
  return markupSession;
}

export const drawSearchSuggestions: DrawSearchSuggestions = async (html, size, stop) => {
  const attempt = await attemptSearchSuggestions(html, size, stop);
  return attempt.kind === 'drawn' ? attempt.drawing : null;
};

export async function attemptSearchSuggestions(...[html, size, stop]: Parameters<DrawSearchSuggestions>): Promise<SuggestionsAttempt> {
  const page = suggestionsPage(html);
  if (page === null) return { kind: 'refused' };
  if (stop.aborted) return { kind: 'failed', cause: 'stopped' };
  // A window that is never shown draws no frames of its own, and a picture is answered only with a frame. `offscreen` gives it the
  // compositor Electron has for that, which draws without showing anything.
  const surface = new BrowserWindow({ show: false, focusable: false, skipTaskbar: true, width: 800, height: 200,
    webPreferences: { offscreen: true, session: offlineSession(), sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, devTools: false, spellcheck: false, webgl: false,
      backgroundThrottling: false, disableDialogs: true } });
  lockWindowNavigation(surface.webContents);
  const ended = Promise.withResolvers<SuggestionsAttempt>();
  const end = (): void => ended.resolve({ kind: 'failed', cause: 'stopped' });
  const deadline = setTimeout(() => ended.resolve({ kind: 'failed', cause: 'deadline' }), DEADLINE_MS);
  stop.addEventListener('abort', end, { once: true });
  try {
    return await Promise.race([
      drawPage(surface, page, size).then<SuggestionsAttempt, SuggestionsAttempt>((drawing) => drawing === null ? { kind: 'refused' } : { kind: 'drawn', drawing }, () => ({ kind: 'failed', cause: 'error' })),
      ended.promise,
    ]);
  } finally {
    clearTimeout(deadline);
    stop.removeEventListener('abort', end);
    if (!surface.isDestroyed()) surface.destroy();
  }
}

/** A node of the DevTools protocol's document, as far as it is read here. */
interface PageNode {
  readonly backendNodeId: number;
  readonly nodeType: number;
  readonly localName: string;
  readonly nodeValue: string;
  readonly attributes?: ReadonlyArray<string>;
  readonly children?: ReadonlyArray<PageNode>;
  readonly pseudoElements?: ReadonlyArray<PageNode>;
}
interface PageLink { readonly link: number; readonly backendNodeId: number; readonly address: string; readonly label: string }

const plain = (text: string): string => [...text.replace(/[\s\p{Z}]+/gu, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim()].slice(0, MAX_LABEL).join('').trim();
const attribute = (node: PageNode, name: string): string | null => {
  const at = (node.attributes ?? []).findIndex((entry, index) => index % 2 === 0 && entry.toLowerCase() === name);
  return at < 0 ? null : node.attributes![at + 1] ?? null;
};

/** Every link of the document in its order, and the link each node belongs to. */
function readLinks(root: PageNode): { readonly links: ReadonlyArray<PageLink>; readonly linkOf: ReadonlyMap<number, number> } {
  const links: PageLink[] = [];
  const linkOf = new Map<number, number>();
  const wordsOf = (node: PageNode): string => node.nodeType === 3 ? node.nodeValue
    : ['style', 'title', 'desc'].includes(node.localName) ? '' : (node.children ?? []).map(wordsOf).join('');
  const walk = (node: PageNode, within: number | null): void => {
    const address = node.localName === 'a' ? attribute(node, 'href') ?? attribute(node, 'xlink:href') : null;
    const link = address === null ? within : links.length;
    if (address !== null) links.push({ link: links.length, backendNodeId: node.backendNodeId, address, label: plain(wordsOf(node)) || plain(attribute(node, 'aria-label') ?? attribute(node, 'title') ?? '') });
    if (link !== null) linkOf.set(node.backendNodeId, link);
    for (const child of [...node.children ?? [], ...node.pseudoElements ?? []]) walk(child, link);
  };
  walk(root, null);
  return { links, linkOf };
}

const overlap = (left: SearchSuggestionsBox, right: SearchSuggestionsBox): boolean =>
  Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x) > 0.5 && Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y) > 0.5;

/** The picture, or `null` for markup that is refused. Whatever else goes wrong is thrown. */
async function drawPage(surface: BrowserWindow, page: string, asked: Pick<RenderSearchSuggestionsInput, 'width' | 'scale'>): Promise<SuggestionsDrawing | null> {
  await surface.loadURL(`data:text/html;charset=utf-8;base64,${Buffer.from(page, 'utf8').toString('base64')}`);
  const protocol = surface.webContents.debugger;
  const send = (method: string, parameters: Record<string, unknown> = {}): Promise<any> => protocol.sendCommand(method, parameters);
  // The policy of the page reports whatever it kept from loading. A picture without it would not be the markup's.
  let blocked = false;
  protocol.on('message', (_event, method, parameters) => { if (method === 'Log.entryAdded' && parameters?.entry?.source === 'security') blocked = true; });
  protocol.attach('1.3');
  await send('Log.enable');
  const theme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
  await send('Emulation.setScrollbarsHidden', { hidden: true });
  await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  const resize = (width: number, height: number, scale: number): Promise<unknown> => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
  const contentSize = async (): Promise<{ readonly width: number; readonly height: number }> => (await send('Page.getLayoutMetrics')).cssContentSize;

  // What scrolls sideways is laid out at its whole width: nothing of it may be cut off in a still picture.
  let width = asked.width;
  let height = 0;
  let scrollsDown = false;
  for (let pass = 0; height === 0; pass += 1) {
    if (pass === 4 || width > MAX_WIDTH) return null;
    await resize(width, MEASURING_HEIGHT, 1);
    const content = await contentSize();
    const hidden = await scrolledAway(send);
    const sideways = Math.ceil(Math.max(hidden.sideways, content.width - width));
    if (sideways >= 1) { width += sideways; continue; }
    scrollsDown = hidden.down >= 1;
    height = Math.ceil(content.height);
    if (height > MAX_HEIGHT) return null;
  }
  await resize(width, height, Math.min(asked.scale, MAX_PIXEL_SIDE / width, MAX_PIXEL_SIDE / height, Math.sqrt(MAX_PIXELS / (width * height))));
  const settled = await contentSize();
  if (Math.ceil(settled.width) > width || Math.ceil(settled.height) > height) return null;

  const { links, linkOf } = readLinks((await send('DOM.getDocument', { depth: -1, pierce: true })).root as PageNode);
  if (links.length > MAX_LINKS) return null;
  const drawn: Array<SuggestionsDrawing['links'][number]> = [];
  for (const { link, backendNodeId, address, label } of links) {
    const boxes = await boxesOf(send, backendNodeId, link, linkOf);
    if (boxes === null) return null;
    if (boxes.length === 0) continue;
    const checked = checkBrowserAddress(address);
    if (!checked.ok || !isPublicPage(checked.address)) return null;
    drawn.push({ link, label: label || checked.host, host: checked.host, boxes, address: checked.address });
  }
  // A link out of sight is left out, for there is nothing to press; but not when scrolling down would have shown it.
  if (drawn.length < links.length && (scrollsDown || drawn.length === 0)) return null;
  if (drawn.some((left, at) => drawn.slice(at + 1).some((right) => left.boxes.some((box) => right.boxes.some((other) => overlap(box, other)))))) return null;

  // Already known to be refused: no picture is asked for. One reported only while the picture is made is caught after it.
  if (blocked) return null;
  const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 }, captureBeyondViewport: false }) as { readonly data: string };
  const png = Buffer.from(data, 'base64');
  if (blocked || png.length > MAX_PNG_BYTES) return null;
  // The picture is the whole page: its sides stand to each other as the page's do. Another shape is the browser's failure.
  const pixels = png.length > 24 ? { width: png.readUInt32BE(16), height: png.readUInt32BE(20) } : null;
  if (pixels === null || pixels.width === 0 || Math.abs(pixels.height - pixels.width * height / width) > 2) throw new Error('AI7_SUGGESTIONS_PICTURE_INVALID');
  return { png: new Uint8Array(png), width, height, theme, links: drawn };
}

/** How far the content of any scrolling box goes beyond what the box shows. */
async function scrolledAway(send: (method: string, parameters?: Record<string, unknown>) => Promise<any>): Promise<{ readonly sideways: number; readonly down: number }> {
  const { documents, strings } = await send('DOMSnapshot.captureSnapshot', { computedStyles: ['overflow-x', 'overflow-y'], includeDOMRects: true }) as {
    readonly strings: ReadonlyArray<string>;
    readonly documents: ReadonlyArray<{ readonly layout: { readonly styles: number[][]; readonly scrollRects: number[][]; readonly clientRects: number[][] } }> };
  let sideways = 0, down = 0;
  for (const { layout } of documents) layout.styles.forEach((styles, at) => {
    const scrolls = styles.map((style) => ['auto', 'scroll'].includes(strings[style] ?? ''));
    const whole = layout.scrollRects[at] ?? [], shown = layout.clientRects[at] ?? [];
    if (whole.length < 4 || shown.length < 4) return;
    if (scrolls[0]) sideways = Math.max(sideways, whole[2]! - shown[2]!);
    if (scrolls[1]) down = Math.max(down, whole[3]! - shown[3]!);
  });
  return { sideways, down };
}

/**
 * Where one link can be pressed: a box for each of its lines, each reached at its middle and at its four sides. `[]` for a link
 * that is out of sight, `null` for one that is turned, partly covered, or under another link: no plain box states its place, or
 * a press on it would go elsewhere.
 */
async function boxesOf(send: (method: string, parameters?: Record<string, unknown>) => Promise<any>, backendNodeId: number, link: number, linkOf: ReadonlyMap<number, number>): Promise<SearchSuggestionsBox[] | null> {
  // A node without a layout has no quads: it is not shown.
  const quads = await send('DOM.getContentQuads', { backendNodeId }).then((answer) => answer.quads as number[][], () => [] as number[][]);
  const boxes: SearchSuggestionsBox[] = [];
  for (const [x1, y1, x2, y2, x3, y3, x4, y4] of quads as Array<[number, number, number, number, number, number, number, number]>) {
    const width = x3 - x1, height = y3 - y1;
    if (Math.abs(width) < 5 || Math.abs(height) < 5) continue;
    if (width < 0 || height < 0 || Math.abs(y2 - y1) > 0.5 || Math.abs(x2 - x3) > 0.5 || Math.abs(x4 - x1) > 0.5 || Math.abs(y4 - y3) > 0.5) return null;
    const middle = { x: (x1 + x3) / 2, y: (y1 + y3) / 2 };
    const points = [middle, { x: x1 + 2, y: middle.y }, { x: x3 - 2, y: middle.y }, { x: middle.x, y: y1 + 2 }, { x: middle.x, y: y3 - 2 }];
    const reached = await Promise.all(points.map(({ x, y }) => send('DOM.getNodeForLocation', { x: Math.round(x), y: Math.round(y) })
      .then((answer) => linkOf.get(answer.backendNodeId as number), () => undefined)));
    if (reached.every((hit) => hit === undefined)) continue;
    if (reached.some((hit) => hit !== link)) return null;
    boxes.push({ x: x1, y: y1, width, height });
  }
  return boxes;
}
