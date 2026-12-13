import { build } from 'esbuild';
import { randomUUID } from 'node:crypto';
import { inflateSync } from 'node:zlib';

/**
 * Google 搜索建议 as a window shows them (#1771 W6, ADR 0110): a SYNTHETIC stage inside J-04, apart from the Journey around it.
 *
 * J-04's route has no web tools, so no sealed step with suggestions exists here, and the window's bridge is fixed by the
 * preload. What is real and what is stood in for:
 *  - REAL: the shipped notice (`nativeWebRunNotice`) with the shipped strip under the shipped stylesheet, bundled from this
 *    checkout's source and mounted on the open 审阅 page; every press, key, window size, theme and screenshot.
 *  - STOOD IN: the two calls of the main process. `renderSearchSuggestions` answers a picture drawn here on a canvas — plain
 *    coloured boxes at known places, one layout being the main process's own synthetic example — and `openSourceInBrowser`
 *    only notes what it was sent. No address exists anywhere, nothing is opened, no provider or model is asked.
 * It does not prove the joined path (sealed step, main process drawing, bridge). The stage adds nothing to the product, keeps
 * no screenshot, and leaves the page, its appearance, size, scroll and focus as it found them.
 */
const STAGE = '__suggestionsSynthetic';
const SHIPPED = '__suggestionsShipped';
const HOSTNAME = 'www.example.com';
// The stand-in's opaque grounds, unlike any surface of the application: a place left clear in the picture shows the strip's own
// frame through it, as the main process's transparent picture does everywhere, and the two cannot be mistaken for each other.
const GROUNDS = { light: [255, 236, 179], dark: [10, 30, 90] };
const CHIPS = [[194, 24, 91], [21, 101, 192], [46, 125, 50]];
/** The field and link colours of the main process's own synthetic example. */
const FIELD = { ground: [0, 0, 255], link: [255, 0, 0] };
// A box is [x, y, width, height] in CSS pixels; a negative x is counted from the picture's right edge. `width: null` is the asked
// width, and `beyond` makes the picture that much wider than was asked, whatever the window. `clear` is left transparent: it lies
// off every link, every focus ring and every other place the checks read.
const LAYOUTS = {
  chips: { width: null, height: 76, clear: [112, 46, 24, 20], links: [[0, '合成建议甲', [12, 10, 120, 28]], [2, '合成建议乙', [144, 10, 160, 28], [12, 42, 90, 28]], [5, '合成建议丙', [-132, 42, 120, 28]]] },
  // One link at (24, 14), 100 × 40, in a 300 × 60 field at (4, 4): the picture the main process's synthetic surface measures.
  field: { width: 400, height: 68, field: [4, 4, 300, 60], links: [[0, '合成甲', [24, 14, 100, 40]]] },
  wide: { width: null, beyond: 900, height: 44, links: [] },
  far: { width: null, beyond: 900, height: 44, links: [[0, '合成建议甲', [16, 8, 110, 28]], [1, '合成建议乙', [-130, 8, 110, 28]]] },
};
const OPENED = '已在浏览器中打开。';
const GROUP = 'Google 搜索建议';
const LEAD = '这里的回答依据了 Google 搜索。下面是 Google 随回答提供的搜索建议，按下会在浏览器中打开。';
const UNSHOWN = 'Google 随回答提供了搜索建议，这里没能照原样显示，所以没有显示。';
const MISSING = '这部分回答依据了 Google 搜索，服务商没有随回答提供搜索建议。';
const STALE = '合成：这份记录已经更新，请再读一次。';
const UNKNOWN = '合成：这条搜索建议要重新显示后才能打开。';
const NOT_NATIVE = '[data-native-web-run], .review-native-web, .review-web-unverified, [data-native-web-action]';
const KEYS = {
  tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 },
  enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' },
  space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32, text: ' ', unmodifiedText: ' ' },
  right: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 },
};

/** One layout for one asked width: what the stand-in answers and what the checks expect. The page gets this function by its text. */
function laid(layout, asked) {
  const width = (layout.width ?? asked) + (layout.beyond ?? 0);
  return { width, height: layout.height, field: layout.field ?? null, clear: layout.clear ?? null, links: layout.links.map(([link, label, ...boxes]) => ({ link, label,
    boxes: boxes.map(([x, y, wide, high]) => ({ x: x < 0 ? width + x : x, y, width: wide, height: high })) })) };
}

/** A screenshot's pixels, read here and kept nowhere: 8-bit RGB or RGBA, not interlaced, as the window's own capture is. */
export function decodePng(file) {
  let at = 8, width = 0, height = 0, channels = 0;
  const packed = [];
  while (at + 8 <= file.length) {
    const size = file.readUInt32BE(at), kind = file.toString('latin1', at + 4, at + 8), body = file.subarray(at + 8, at + 8 + size);
    if (kind === 'IHDR') {
      if (body[8] !== 8 || (body[9] !== 2 && body[9] !== 6) || body[12] !== 0) throw new Error('unsupported picture');
      width = body.readUInt32BE(0); height = body.readUInt32BE(4); channels = body[9] === 6 ? 4 : 3;
    } else if (kind === 'IDAT') packed.push(body);
    at += size + 12;
  }
  const raw = inflateSync(Buffer.concat(packed)), line = width * channels, out = Buffer.alloc(line * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (line + 1)], from = y * (line + 1) + 1, to = y * line;
    for (let x = 0; x < line; x += 1) {
      const a = x >= channels ? out[to + x - channels] : 0, b = y > 0 ? out[to + x - line] : 0, c = x >= channels && y > 0 ? out[to + x - line - channels] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const predicted = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      out[to + x] = (raw[from + x] + predicted) & 255;
    }
  }
  return { width, height, at: (x, y) => x < 0 || y < 0 || x >= width || y >= height ? null : [0, 1, 2].map((channel) => out[(y * width + x) * channels + channel]) };
}

/**
 * Runs in the page. Mounts two synthetic Runs through the shipped notice — the second a window's height and a half below the
 * first, so it starts out of sight — over a stand-in for the main process, and keeps what the checks read under one name.
 * `laid` is the module's own function, handed over by its text: the page's policy admits no `eval`.
 */
function installStage({ stage, shipped, layouts, bookId, runA, runB, digest, hostname, grounds, chips, field, stale }, laid) {
  const root = document.documentElement;
  const host = document.querySelector(`[data-review-book-id="${bookId}"]`);
  const theme = () => root.dataset.theme === 'dark' ? 'dark' : 'light';
  const paint = ([red, green, blue]) => `rgb(${red}, ${green}, ${blue})`;
  const plan = { [`${runA}/1`]: { layout: 'chips' }, [`${runA}/3`]: { layout: 'field' }, [`${runB}/0`]: { layout: 'wide' },
    [`${runB}/1`]: { layout: 'chips', refuse: ['AI7_SUGGESTIONS_NOT_SHOWN', ''] }, [`${runB}/2`]: { layout: 'chips', refuse: ['NATIVE_WEB_REPORT_STALE', stale] }, [`${runB}/3`]: { layout: 'far' } };
  const S = window[stage] = { calls: [], opened: [], plan, hold: null, release: null, lag: 0, refuseOpen: null, appended: [], mismatched: 0, sampling: false, live: new Set(), made: 0 };

  // Every picture address made while the stage stands, and whether it was given back.
  const make = URL.createObjectURL, revoke = URL.revokeObjectURL;
  URL.createObjectURL = (blob) => { const address = make.call(URL, blob); S.live.add(address); S.made += 1; return address; };
  URL.revokeObjectURL = (address) => { S.live.delete(address); revoke.call(URL, address); };

  async function drawn(picture, scale, ground) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(picture.width * scale); canvas.height = Math.round(picture.height * scale);
    const pen = canvas.getContext('2d');
    pen.scale(scale, scale);
    pen.fillStyle = paint(ground); pen.fillRect(0, 0, picture.width, picture.height);
    if (picture.field !== null) { pen.fillStyle = paint(field.ground); pen.fillRect(...picture.field); }
    picture.links.forEach((entry, at) => { pen.fillStyle = paint(picture.field !== null ? field.link : chips[at]); for (const box of entry.boxes) pen.fillRect(box.x, box.y, box.width, box.height); });
    if (picture.clear !== null) pen.clearRect(...picture.clear);
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
  }
  const refusal = ([code, message]) => Object.assign(new Error(message), { code });
  // The main process, stood in for. It draws for the theme shown when it is asked, as the main process draws for its own.
  const api = {
    async renderSearchSuggestions(input) {
      S.calls.push(input);
      const { layout, refuse } = S.plan[`${input.runRecordId}/${input.step}`];
      const shown = S.lag > 0 ? (S.lag -= 1, theme() === 'dark' ? 'light' : 'dark') : theme();
      // One named step's answer can be kept waiting, as a slow main process keeps it.
      if (S.hold === `${input.runRecordId}/${input.step}`) await new Promise((release) => { S.release = release; });
      if (refuse !== undefined) throw refusal(refuse);
      const picture = laid(layouts[layout], input.width);
      return { png: await drawn(picture, input.scale, grounds[shown]), width: picture.width, height: picture.height, theme: shown,
        links: picture.links.map(({ link, label, boxes }) => ({ link, label, host: hostname, boxes })) };
    },
    async openSourceInBrowser(input) {
      S.opened.push(input);
      if (S.refuseOpen !== null) { const refused = S.refuseOpen; S.refuseOpen = null; throw refusal(refused); }
    },
  };
  S.free = () => { S.hold = null; const release = S.release; S.release = null; release?.(); return true; };

  const charges = { searches: 1, reads: null, basis: 'provider-reported' };
  const step = (unitOrdinal, searchSuggestions) => ({ step: 'with-task', states: { search: 'worked' }, failures: [], sources: [], citations: [], searchSuggestions, charges, continuations: 0, unitOrdinal, claimId: null, attemptIndex: 1 });
  const provided = { state: 'provided' };
  const notice = (runRecordId, steps) => window[shipped].nativeWebRunNotice({ bookId, runRecordId, reads: new Map(), suggestions: api, switching: {
    inspectNativeWebSwitch: async () => ({ bookId, runRecordId, offers: [], report: { runRecordId, reportDigest: digest, firstStep: 0, nextStep: null,
      nativeWeb: { route: 'synthetic-route', model: 'synthetic-model', search: { source: 'model-native', state: 'worked' }, read: { source: 'this-computer', state: null }, charges, continuations: 0, unverified: [], steps } } }),
    switchFailedNativeWeb: async () => ({ outcome: 'stale' }) } });
  S.root = document.createElement('section');
  S.root.dataset.suggestionsSynthetic = 'true';
  const said = document.createElement('p');
  said.className = 'field-note';
  said.textContent = '合成检查：以下不是真实的联网记录。';
  const gap = document.createElement('div');
  gap.style.height = '150vh';
  S.root.append(said, notice(runA, [step(1, null), step(2, provided), step(3, { state: 'missing' }), step(4, provided)]), gap,
    notice(runB, [step(1, provided), step(2, provided), step(3, provided), step(4, provided)]));

  // Every picture put into a strip, visible or not, and — while sampling — every frame that shows one of the theme not shown.
  S.watch = new MutationObserver((records) => { for (const record of records) for (const node of record.addedNodes) {
    if (!(node instanceof HTMLElement) || !node.classList.contains('native-web-strip-picture')) continue;
    const strip = node.closest('.native-web-strip');
    S.appended.push({ run: strip.closest('[data-native-web-run]').dataset.nativeWebRun, step: Number(strip.dataset.nativeWebStep), width: node.style.width, theme: node.dataset.suggestionsTheme });
  } });
  S.watch.observe(S.root, { childList: true, subtree: true });
  S.sample = (on) => { S.sampling = on; const frame = () => { if (!S.sampling) return;
    for (const box of S.root.querySelectorAll('.native-web-strip-picture')) if (!box.hidden && box.dataset.suggestionsTheme !== theme()) S.mismatched += 1;
    requestAnimationFrame(frame); }; if (on) requestAnimationFrame(frame); return true; };
  /** Two frames and then longer than the strip's own settling time: what a change of the page started has been asked by now. */
  S.calm = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => done(true), 500))));

  const rect = (node) => { const box = node.getBoundingClientRect(); return { x: box.left, y: box.top, width: box.width, height: box.height }; };
  S.strip = (run, at) => S.root.querySelector(`[data-native-web-run="${run}"] .native-web-strip[data-native-web-step="${at}"]`);
  S.button = (run, at, link) => S.strip(run, at).querySelector(`button.native-web-suggestion[data-suggestion-link="${link}"]`);
  S.see = (run, at) => { S.strip(run, at).scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); return true; };
  S.read = (run, at) => {
    const strip = S.strip(run, at);
    if (strip === null) return null;
    const scroller = strip.querySelector('.native-web-strip-scroll'), boxes = Array.from(strip.querySelectorAll('.native-web-strip-picture'));
    const box = boxes.find((entry) => !entry.hidden) ?? null, image = box?.querySelector('img') ?? null, again = strip.querySelector('[data-native-web-action="read-suggestions-again"]');
    return { state: strip.dataset.nativeWebStrip, status: strip.querySelector('.native-web-strip-status').textContent, again: again === null ? null : rect(again), boxes: boxes.length,
      images: strip.querySelectorAll('img').length, buttons: strip.querySelectorAll('button.native-web-suggestion').length, room: Math.floor(strip.querySelector('.native-web-strip-measure').clientWidth),
      picture: box === null ? null : { ...rect(box), theme: box.dataset.suggestionsTheme, styled: [box.style.width, box.style.height], image: rect(image), natural: [image.naturalWidth, image.naturalHeight], alt: image.alt,
        links: Array.from(box.querySelectorAll('button.native-web-suggestion')).map((button) => ({ link: button.dataset.suggestionLink, name: button.getAttribute('aria-label'), ...rect(button) })),
        lines: Array.from(box.querySelectorAll('.native-web-suggestion-line')).map(rect) },
      scroller: { ...rect(scroller), left: scroller.scrollLeft, client: scroller.clientWidth, full: scroller.scrollWidth, stop: scroller.getAttribute('tabindex') },
      calls: S.calls.filter((call) => call.runRecordId === run && call.step === at).map((call) => [call.width, call.scale]) };
  };
  const named = (node) => {
    const strip = node?.closest?.('.native-web-strip');
    if (strip == null) return null;
    const what = node.matches('button.native-web-suggestion') ? node.dataset.suggestionLink : node.matches('.native-web-suggestion-line') ? 'line' : node.matches('img') ? 'picture'
      : node.matches('.native-web-strip-scroll') ? 'scroll' : node.dataset.nativeWebAction ?? 'other';
    return [strip.closest('[data-native-web-run]').dataset.nativeWebRun, strip.dataset.nativeWebStep, what];
  };
  S.active = () => { const node = document.activeElement, name = named(node); return name === null ? null : [...name, node.matches(':focus-visible')]; };
  S.under = (x, y) => named(document.elementFromPoint(x, y));

  // What the page had before the stage, put back by `leave`.
  const scrolls = [];
  for (let node = host; node !== null; node = node.parentElement) scrolls.push([node, node.scrollTop, node.scrollLeft]);
  const focused = document.activeElement;
  S.leave = () => {
    S.sampling = false; S.watch.disconnect(); S.free(); S.root.remove();
    URL.createObjectURL = make; URL.revokeObjectURL = revoke;
    for (const [node, top, left] of scrolls) { node.scrollTop = top; node.scrollLeft = left; }
    if (focused instanceof HTMLElement && focused !== document.body && focused.isConnected) focused.focus({ preventScroll: true }); else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    delete window[stage]; delete window[shipped];
    return document.activeElement === focused || (!focused?.isConnected && document.activeElement === document.body);
  };
  host.append(S.root);
  return S.root.isConnected;
}

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
/** The same names with the same values, whatever order they were written in. */
const alike = (left, right) => left != null && same(Object.entries(left).sort(), Object.entries(right).sort());
const near = (colour, wanted) => colour !== null && colour.every((value, at) => Math.abs(value - wanted[at]) <= 24);
const rgb = (text) => (text.match(/[\d.]+/gu) ?? []).slice(0, 3).map(Number);
const middle = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const savePreferences = ([theme, palette]) => `window.ai7.savePreference({ key: 'appearance.theme', value: ${JSON.stringify(theme)} }).then(() => window.ai7.savePreference({ key: 'appearance.palette', value: ${JSON.stringify(palette)} })).then(() => true)`;
const showing = ([theme, palette]) => `document.documentElement.dataset.theme === ${JSON.stringify(theme)} && document.documentElement.dataset.palette === ${JSON.stringify(palette)}`;

async function key(renderer, event, modifiers = 0) {
  const { text: _text, unmodifiedText: _unmodified, ...released } = event;
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...event, modifiers });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...released, modifiers });
}

export async function checkSuggestionsStrip({ renderer, waitFor, requireJourney }, { codeRoot, bookId }, browserRecord) {
  const [runA, runB] = [randomUUID(), randomUUID()];
  const [A, B] = [JSON.stringify(runA), JSON.stringify(runB)];
  const digest = 'c5'.repeat(32);
  const identity = (run, step) => ({ bookId, runRecordId: run, reportDigest: digest, step });
  const staged = (expression) => `((S) => (${expression}))(window.${STAGE})`;
  const page = (expression) => renderer.evaluate(staged(expression));
  const read = (run, step) => page(`S.read(${run}, ${step})`);
  /** True once the strip shows one loaded picture and nothing of it is still on its way. */
  const settled = (run, step, more = 'true') => staged(`(() => { const strip = S?.read(${run}, ${step}); return strip != null && strip.state === 'shown' && strip.boxes === 1 && strip.picture !== null && (${more}); })()`);
  const fitted = `strip.picture.styled[0] === strip.room + 'px'`;
  const snapshot = () => renderer.evaluate(`(async () => {
    const root = document.documentElement, host = document.querySelector('[data-review-book-id=${JSON.stringify(bookId)}]'), held = (await window.ai7.getPreferences()).values;
    const scrolls = []; for (let node = host; node; node = node.parentElement) scrolls.push(node.scrollTop, node.scrollLeft);
    return { ordinary: root.dataset.technicalLayerVisible === 'false', host: host !== null, web: host?.querySelectorAll(${JSON.stringify(NOT_NATIVE)}).length ?? -1,
      card: (host?.querySelector('.fact-lens-row article.fact-card')?.getClientRects().length ?? 0) > 0, shown: [root.dataset.theme, root.dataset.palette],
      prefs: [held['appearance.theme'], held['appearance.palette']], size: [innerWidth, innerHeight, devicePixelRatio], wide: root.scrollWidth, scrolls: scrolls.join(),
      forced: matchMedia('(forced-colors: active)').matches, still: matchMedia('(prefers-reduced-motion: reduce)').matches, left: document.querySelector('[data-suggestions-synthetic]') !== null || ${JSON.stringify(STAGE)} in window || ${JSON.stringify(SHIPPED)} in window };
  })()`);

  const opening = await browserRecord();
  const before = await snapshot();
  requireJourney(before.ordinary && before.host && before.card && before.web === 0 && !before.left && !before.forced && before.prefs.every((value) => typeof value === 'string'), 'suggestions-synthetic-page', before);
  const [width, height, sharpness] = before.size;
  const sized = (wide, scale = sharpness) => renderer.send('Emulation.setDeviceMetricsOverride', { width: wide, height, deviceScaleFactor: scale, mobile: false });

  /** What the window really paints over the visible part of a strip's picture: one clipped capture, decoded here, kept nowhere. */
  async function painted(strip) {
    const { picture, scroller } = strip, [pageX, pageY, innerWide, innerHigh] = await renderer.evaluate('[scrollX, scrollY, innerWidth, innerHeight]');
    const left = Math.ceil(Math.max(picture.x, scroller.x, 0)), top = Math.ceil(Math.max(picture.y, 0));
    const right = Math.floor(Math.min(picture.x + picture.width, scroller.x + scroller.width, innerWide)), bottom = Math.floor(Math.min(picture.y + picture.height, innerHigh));
    requireJourney(right - left >= 8 && bottom - top >= 8, 'suggestions-synthetic-picture-in-window');
    let image = null;
    try {
      const { data } = await renderer.send('Page.captureScreenshot', { format: 'png', clip: { x: left + pageX, y: top + pageY, width: right - left, height: bottom - top, scale: 1 } });
      image = decodePng(Buffer.from(data, 'base64'));
    } catch { /* said below, by name */ }
    requireJourney(image !== null && image.width > 0, 'suggestions-synthetic-capture');
    const scale = image.width / (right - left);
    return (x, y) => image.at(Math.round((picture.x + x - left) * scale), Math.round((picture.y + y - top) * scale));
  }
  /**
   * Every link's every box shows that link's colour and the place between the first two shows the picture's own ground. The
   * place the picture leaves clear shows the strip's frame instead — the surface of the appearance shown, unless the frame's
   * ground is `fixed` by forced colours — and never the picture's ground.
   */
  async function chipsPainted(strip, ground, fixed = null) {
    const colour = await painted(strip), picture = laid(LAYOUTS.chips, strip.picture.width), [x, y, wide, high] = picture.clear;
    const frame = await page(`(() => { const probe = document.createElement('i'); probe.style.backgroundColor = 'var(--surface)'; S.root.append(probe); const surface = getComputedStyle(probe).backgroundColor; probe.remove();
      return { surface, ground: getComputedStyle(S.strip(${A}, 1).querySelector('.native-web-strip-scroll')).backgroundColor }; })()`);
    const through = colour(x + wide / 2, y + high / 2);
    return picture.links.every((entry, at) => entry.boxes.every((box) => near(colour(box.x + box.width / 2, box.y + box.height / 2), CHIPS[at]))) && near(colour(138, 24), ground) &&
      frame.ground === (fixed ?? frame.surface) && near(through, rgb(frame.ground)) && !near(through, ground);
  }
  /** The picture stands at its own size, the image fills it unscaled, and one button lies exactly over each link's first box. */
  function faithful(strip, layout, scale = sharpness) {
    const picture = laid(layout, strip.room), shown = strip.picture, further = picture.links.flatMap((entry) => entry.boxes.slice(1));
    if (shown === null || !same(shown.styled, [`${picture.width}px`, `${picture.height}px`])) return false;
    const close = (...offsets) => offsets.every((offset) => Math.abs(offset) < 0.75);
    const over = (node, box) => close(node.x - shown.x - box.x, node.y - shown.y - box.y, node.width - box.width, node.height - box.height);
    return close(shown.width - picture.width, shown.height - picture.height) && over(shown.image, { x: 0, y: 0, width: picture.width, height: picture.height }) &&
      Math.abs(shown.natural[0] - picture.width * scale) <= 1 && Math.abs(shown.natural[1] - picture.height * scale) <= 1 && shown.alt === (picture.links.length === 0 ? GROUP : '') &&
      shown.links.length === picture.links.length && picture.links.every((entry, at) => shown.links[at].link === String(entry.link) && shown.links[at].name === `${entry.label}（在浏览器中打开 ${HOSTNAME}）` && over(shown.links[at], entry.boxes[0])) &&
      shown.lines.length === further.length && further.every((box, at) => over(shown.lines[at], box));
  }
  /** One real press at a point of the window, on what is named there; answers nothing, the stand-in's notes say what it did. */
  async function press(point, under) {
    requireJourney(same(await page(`S.under(${point.x}, ${point.y})`), under), 'suggestions-synthetic-pointer-target');
    await renderer.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point, button: 'none', buttons: 0 });
    await renderer.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 });
    await renderer.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1 });
  }
  const within = (strip, box) => ({ x: strip.picture.x + box.x + box.width / 2, y: strip.picture.y + box.y + box.height / 2 });
  /** Waits for exactly one more note of an opening, and requires it to name this sealed step and this link, nothing else. */
  async function opens(act, run, step, link, label) {
    const count = await page('S.opened.length');
    await act();
    await waitFor(renderer, staged(`S.opened.length === ${count + 1}`), label);
    requireJourney(alike(await page('S.opened.at(-1)'), { ...identity(run, step), link }), label);
  }

  let restored = null;
  try {
    // 浅色 and 默认 first, whatever this machine prefers; both are put back at the end.
    await renderer.evaluate(savePreferences(['light', 'default']));
    await waitFor(renderer, showing(['light', 'default']), 'suggestions-synthetic-light');
    const { outputFiles: [bundle] } = await build({ stdin: { contents: `import { nativeWebRunNotice } from './src/renderer/native-web-report.ts';\nglobalThis.${SHIPPED} = { nativeWebRunNotice };`,
      resolveDir: codeRoot, sourcefile: 'suggestions-synthetic.ts', loader: 'ts' }, bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent' });
    requireJourney(await renderer.evaluate(`${bundle.text}\n;typeof window.${SHIPPED}?.nativeWebRunNotice === 'function'`) === true, 'suggestions-synthetic-shipped-code');
    requireJourney(await renderer.evaluate(`(${installStage})(${JSON.stringify({ stage: STAGE, shipped: SHIPPED, layouts: LAYOUTS, bookId, runA, runB, digest, hostname: HOSTNAME,
      grounds: GROUNDS, chips: CHIPS, field: FIELD, stale: STALE })}, ${laid})`) === true, 'suggestions-synthetic-mounted');

    // ── The first Run, in sight: two pictures beside a closed fold, asked for once each. ─────────────────────────────────────
    await waitFor(renderer, staged(`S.strip(${A}, 1) !== null && S.see(${A}, 1)`), 'suggestions-synthetic-drawn');
    await waitFor(renderer, `${settled(A, 1)} && ${settled(A, 3)}`, 'suggestions-synthetic-shown');
    const first = await read(A, 1);
    const example = await read(A, 3);
    const asked = await page('S.calls');
    requireJourney(first.room >= 320 && asked.length === 2 && [[1, first.room], [3, example.room]].every(([step, room]) => asked.some((call) => alike(call, { ...identity(runA, step), width: room, scale: sharpness }))),
      'suggestions-synthetic-asked-once-for-this-window', { asked: asked.length, room: first.room });
    const placed = await page(`(() => { const notice = S.root.querySelector('[data-native-web-run=${A}]'), fold = notice.querySelector('details.native-web-run-details'), block = notice.querySelector('.native-web-suggestions-block');
      return { before: fold.previousElementSibling === block, closed: fold.open === false, inFold: fold.querySelectorAll('.native-web-strip, img').length, state: notice.dataset.nativeWebRead,
        steps: Array.from(block.querySelectorAll('.native-web-strip')).map((strip) => strip.dataset.nativeWebStep), lead: block.querySelector('.native-web-suggestions-lead').textContent,
        missing: Array.from(fold.querySelectorAll('[data-native-web-suggestions]')).map((line) => [line.dataset.nativeWebSuggestions, line.textContent]),
        foreign: S.root.querySelectorAll('a, iframe, script, style, form, object, embed, link').length, wide: document.documentElement.scrollWidth }; })()`);
    requireJourney(placed.before && placed.closed && placed.inFold === 0 && placed.state === 'recorded' && same(placed.steps, ['1', '3']) && placed.lead === LEAD && same(placed.missing, [['missing', MISSING]]) &&
      placed.foreign === 0 && placed.wide === before.wide, 'suggestions-synthetic-beside-closed-fold', placed);
    requireJourney(faithful(first, LAYOUTS.chips) && faithful(example, LAYOUTS.field), 'suggestions-synthetic-own-size-and-links', { first: first.picture, example: example.picture });
    // What is painted is what the buttons lie over: each link's colour under its boxes, the main process's example likewise;
    // where the picture is clear the strip's own frame shows, in 默认 here and in 深色, 素玉 and forced colours below.
    requireJourney(await chipsPainted(first, GROUNDS.light), 'suggestions-synthetic-painted-under-links');
    const exampleColour = await painted(example);
    requireJourney(near(exampleColour(74, 34), FIELD.link) && near(exampleColour(250, 34), FIELD.ground) && near(exampleColour(350, 34), GROUNDS.light), 'suggestions-synthetic-example-painted');

    // A press names the sealed step and the link's own place — 0, 2 and 5, never renumbered — and nothing else.
    const chips = laid(LAYOUTS.chips, first.room);
    for (const entry of chips.links) await opens(async () => press(within(await read(A, 1), entry.boxes[0]), [runA, '1', String(entry.link)]), runA, 1, entry.link, 'suggestions-synthetic-press-opens-link');
    await waitFor(renderer, staged(`S.read(${A}, 1).status === ${JSON.stringify(OPENED)}`), 'suggestions-synthetic-press-said');
    await opens(async () => press(within(await read(A, 1), chips.links[1].boxes[1]), [runA, '1', 'line']), runA, 1, 2, 'suggestions-synthetic-second-line-opens-link');
    requireJourney(same((await page('S.active()'))?.slice(0, 3), [runA, '1', '2']), 'suggestions-synthetic-second-line-focus');
    // A status line that appeared moved what stands below it: each further place is read where it now is.
    await opens(async () => press(within(await read(A, 3), laid(LAYOUTS.field, 0).links[0].boxes[0]), [runA, '3', '0']), runA, 3, 0, 'suggestions-synthetic-example-opens-link');
    const noted = await page('S.opened.length');
    await press(within(await read(A, 1), { x: 138, y: 24, width: 0, height: 0 }), [runA, '1', 'picture']);
    requireJourney(await page(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(S.opened.length))))`) === noted, 'suggestions-synthetic-ground-opens-nothing');

    // Keyboard: one stop a link however many lines it takes, then on into the next picture and back; Enter and Space press.
    await page(`S.button(${A}, 1, 0).focus()`);
    const stops = [];
    for (const back of [0, 0, 0, 8, 8]) { await key(renderer, KEYS.tab, back); stops.push(await page('S.active()')); }
    requireJourney(same(stops, [[runA, '1', '2', true], [runA, '1', '5', true], [runA, '3', '0', true], [runA, '1', '5', true], [runA, '1', '2', true]]), 'suggestions-synthetic-one-stop-a-link', stops);
    const ring = await page(`(() => { const button = S.button(${A}, 1, 2), line = button.parentElement.querySelector('.native-web-suggestion-line');
      const look = (node) => { const style = getComputedStyle(node); return [style.outlineStyle, style.outlineWidth, style.outlineColor]; };
      return { button: look(button), line: look(line), marked: line.classList.contains('is-focused') }; })()`);
    const ringed = await painted(await read(A, 1));
    requireJourney(ring.marked && ring.button[0] === 'solid' && parseFloat(ring.button[1]) >= 2 && same(ring.button, ring.line) && chips.links[1].boxes.every((box) => near(ringed(box.x - 2.5, box.y + box.height / 2), rgb(ring.button[2]))) &&
      near(ringed(chips.links[0].boxes[0].x - 2.5, 24), GROUNDS.light), 'suggestions-synthetic-focus-ring-on-both-lines', ring);
    for (const pressing of [KEYS.enter, KEYS.space]) await opens(() => key(renderer, pressing), runA, 1, 2, 'suggestions-synthetic-keyboard-opens-link');

    // ── A narrower window, twice, while the main process is slow: the picture in place stays, the answer no longer asked for
    // is never drawn, and the buttons lie over the picture that is. ──────────────────────────────────────────────────────────
    await page(`(S.hold = ${JSON.stringify(`${runA}/1`)}, S.appended.length = 0, true)`);
    await sized(width - 120);
    await page(`S.see(${A}, 1)`);
    await waitFor(renderer, staged(`S.release !== null && S.read(${A}, 1).calls.length === 2`), 'suggestions-synthetic-narrower-asked');
    const waiting = await read(A, 1);
    requireJourney(waiting.room < first.room && waiting.state === 'shown' && waiting.picture?.styled[0] === `${first.room}px` && waiting.buttons === 3 && waiting.calls[1][0] === waiting.room, 'suggestions-synthetic-picture-stays-while-waiting', waiting);
    await sized(width - 200);
    await page(`S.see(${A}, 1)`);
    await waitFor(renderer, staged(`S.read(${A}, 1).room < ${waiting.room}`), 'suggestions-synthetic-narrower-again');
    await page('S.calm()');
    await page('S.free()');
    await waitFor(renderer, `${settled(A, 1, fitted)} && ${settled(A, 3)}`, 'suggestions-synthetic-narrower-shown');
    await page(`S.see(${A}, 1)`);
    const narrow = await read(A, 1);
    const drawnWidths = await page(`S.appended.filter((entry) => entry.run === ${A} && entry.step === 1).map((entry) => entry.width)`);
    requireJourney(same(narrow.calls.map(([wide]) => wide), [first.room, waiting.room, narrow.room]) && same(drawnWidths, [`${narrow.room}px`]) && faithful(narrow, LAYOUTS.chips), 'suggestions-synthetic-late-answer-not-drawn', { calls: narrow.calls, drawnWidths });
    const last = laid(LAYOUTS.chips, narrow.room).links[2];
    await opens(() => press(within(narrow, last.boxes[0]), [runA, '1', '5']), runA, 1, 5, 'suggestions-synthetic-narrower-press-opens-link');

    // A sharper display at another width: asked for at that sharpness (which a window reports to seven places), shown at the same CSS size.
    const sharper = sharpness === 2 ? 1 : 2;
    await sized(width - 80, sharper);
    await page(`S.see(${A}, 1)`);
    await waitFor(renderer, settled(A, 1, `${fitted} && Math.abs(strip.calls.at(-1)[1] - ${sharper}) < 0.01 && strip.calls.at(-1)[0] === strip.room`), 'suggestions-synthetic-sharper-shown');
    const sharp = await read(A, 1);
    requireJourney(faithful(sharp, LAYOUTS.chips, sharper) && await chipsPainted(sharp, GROUNDS.light), 'suggestions-synthetic-sharper-own-size', sharp.picture);
    await renderer.send('Emulation.clearDeviceMetricsOverride');
    await page(`S.see(${A}, 1)`);
    await waitFor(renderer, `${settled(A, 1, `${fitted} && Math.abs(strip.calls.at(-1)[1] - ${sharpness}) < 0.01`)} && ${settled(A, 3)}`, 'suggestions-synthetic-window-back');

    // ── 深色: the light picture goes with the light theme, a late light answer is never shown, the dark one is. ──────────────
    const beforeDark = await page('(S.lag = 1, S.appended.length = 0, S.sample(true), S.calls.length)');
    await renderer.evaluate(savePreferences(['dark', 'default']));
    await waitFor(renderer, `${showing(['dark', 'default'])} && ${settled(A, 1, `strip.picture.theme === 'dark'`)} && ${settled(A, 3, `strip.picture.theme === 'dark'`)}`, 'suggestions-synthetic-dark-shown');
    const dark = await page(`({ lag: S.lag, mismatched: S.mismatched, themes: S.appended.map((entry) => entry.theme), calls: S.calls.length - ${beforeDark} })`);
    requireJourney(dark.lag === 0 && dark.mismatched === 0 && dark.calls === 3 && same(dark.themes, ['dark', 'dark']), 'suggestions-synthetic-late-light-never-shown', dark);
    const inDark = await read(A, 1);
    requireJourney(faithful(inDark, LAYOUTS.chips) && await chipsPainted(inDark, GROUNDS.dark), 'suggestions-synthetic-dark-painted');
    await opens(() => press(within(inDark, laid(LAYOUTS.chips, inDark.room).links[0].boxes[0]), [runA, '1', '0']), runA, 1, 0, 'suggestions-synthetic-dark-press-opens-link');

    // 素玉 changes the frame around the picture and nothing of the picture; no new picture is asked for.
    await renderer.evaluate(savePreferences(['light', 'default']));
    await waitFor(renderer, `${showing(['light', 'default'])} && ${settled(A, 1, `strip.picture.theme === 'light'`)} && ${settled(A, 3, `strip.picture.theme === 'light'`)}`, 'suggestions-synthetic-light-again');
    const beforeJade = await page('S.calls.length');
    await renderer.evaluate(savePreferences(['light', 'jade']));
    await waitFor(renderer, showing(['light', 'jade']), 'suggestions-synthetic-jade');
    await page('S.calm()');
    const jade = await page(`(() => { const probe = document.createElement('i'); probe.style.color = 'var(--boundary)'; S.root.append(probe); const boundary = getComputedStyle(probe).color; probe.remove();
      return { frame: getComputedStyle(S.strip(${A}, 1).querySelector('.native-web-strip-scroll')).borderTopColor === boundary, calls: S.calls.length, mismatched: S.mismatched }; })()`);
    const inJade = await read(A, 1);
    requireJourney(jade.frame && jade.calls === beforeJade && jade.mismatched === 0 && inJade.state === 'shown' && faithful(inJade, LAYOUTS.chips) && await chipsPainted(inJade, GROUNDS.light), 'suggestions-synthetic-jade-frame-only', jade);
    await renderer.evaluate(savePreferences(['light', 'default']));
    await waitFor(renderer, showing(['light', 'default']), 'suggestions-synthetic-default-again');
    await page('S.sample(false)');

    // Forced colours: the picture as it came, on its own ground; the buttons' edges and the ring in the system's colours.
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    await waitFor(renderer, `matchMedia('(forced-colors: active)').matches`, 'suggestions-synthetic-forced-colours');
    await page(`S.button(${A}, 1, 0).focus()`);
    await key(renderer, KEYS.tab);
    const forced = await page(`(() => { const system = (name) => { const probe = document.createElement('i'); probe.style.color = name; S.root.append(probe); const colour = getComputedStyle(probe).color; probe.remove(); return colour; };
      const button = S.button(${A}, 1, 2), style = getComputedStyle(button), frame = getComputedStyle(S.strip(${A}, 1).querySelector('.native-web-strip-scroll'));
      return { active: S.active(), edge: style.borderTopColor === system('ButtonText') && style.borderTopStyle === 'solid', ring: style.outlineStyle === 'solid' && style.outlineColor === system('Highlight'), highlight: system('Highlight'), ground: frame.backgroundColor }; })()`);
    const inForced = await read(A, 1);
    const forcedColour = await painted(inForced);
    requireJourney(same(forced.active, [runA, '1', '2', true]) && forced.edge && forced.ring && forced.ground === 'rgb(255, 255, 255)' && await chipsPainted(inForced, GROUNDS.light, 'rgb(255, 255, 255)') &&
      near(forcedColour(chips.links[1].boxes[0].x - 2.5, 24), rgb(forced.highlight)), 'suggestions-synthetic-forced-colours-keep-picture', forced);
    await renderer.send('Emulation.setEmulatedMedia', { features: [] });
    await waitFor(renderer, `!matchMedia('(forced-colors: active)').matches`, 'suggestions-synthetic-forced-colours-off');

    // ── The second Run stood below the window all along: nothing of it was asked until it is scrolled to. ────────────────────
    requireJourney(await page(`S.calls.every((call) => call.runRecordId === ${A}) && [0, 1, 2, 3].every((step) => S.read(${B}, step).state === 'reading' && S.read(${B}, step).boxes === 0)`) === true, 'suggestions-synthetic-out-of-sight-unasked');
    await page(`S.see(${B}, 0)`);
    await waitFor(renderer, settled(B, 0), 'suggestions-synthetic-wide-shown');
    const wide = await read(B, 0);
    // A picture wider than the column, with no link: it scrolls inside its strip, the page does not, and the keyboard reaches it.
    requireJourney(faithful(wide, LAYOUTS.wide) && wide.scroller.stop === '0' && wide.scroller.full > wide.scroller.client && wide.scroller.left === 0 && await page('document.documentElement.scrollWidth') === before.wide,
      'suggestions-synthetic-wide-scrolls-in-strip', wide.scroller);
    await page(`S.strip(${B}, 0).querySelector('.native-web-strip-scroll').focus()`);
    for (let presses = 0; presses < 3; presses += 1) await key(renderer, KEYS.right);
    await waitFor(renderer, staged(`S.read(${B}, 0).scroller.left > 0 && S.active()?.[2] === 'scroll'`), 'suggestions-synthetic-wide-keyboard-scrolls');

    // Suggestions that cannot be shown as they came are said in words: no picture, no button, no way to ask for the same again.
    await page(`S.see(${B}, 1)`);
    await waitFor(renderer, staged(`S.read(${B}, 1).state === 'not-shown'`), 'suggestions-synthetic-not-shown');
    const unshown = await read(B, 1);
    requireJourney(unshown.status === UNSHOWN && unshown.boxes === 0 && unshown.images === 0 && unshown.buttons === 0 && unshown.again === null, 'suggestions-synthetic-not-shown-in-words', unshown);
    // A refusal that may pass says its own sentence with 再读一次, and a press reads again.
    await page(`S.see(${B}, 2)`);
    await waitFor(renderer, staged(`S.read(${B}, 2).state === 'unreadable'`), 'suggestions-synthetic-unreadable');
    const unreadable = await read(B, 2);
    requireJourney(unreadable.status === STALE && unreadable.boxes === 0 && unreadable.buttons === 0 && unreadable.again !== null, 'suggestions-synthetic-unreadable-in-words', unreadable);
    await page(`(delete S.plan[${JSON.stringify(`${runB}/2`)}].refuse, true)`);
    await press(middle(unreadable.again), [runB, '2', 'read-suggestions-again']);
    await waitFor(renderer, settled(B, 2), 'suggestions-synthetic-read-again-shown');
    const reread = await read(B, 2);
    requireJourney(reread.again === null && reread.status === '' && faithful(reread, LAYOUTS.chips), 'suggestions-synthetic-read-again-own-size', reread.picture);

    // A link beyond the visible part: the keyboard brings it into view inside the strip, and it is pressed where it then stands.
    await page(`S.see(${B}, 3)`);
    await waitFor(renderer, settled(B, 3), 'suggestions-synthetic-far-shown');
    const farLinkInView = `(() => { const strip = S.read(${B}, 3), link = strip.picture?.links[1]; return link != null && JSON.stringify(S.active()?.slice(0, 3)) === ${JSON.stringify(JSON.stringify([runB, '3', '1']))} &&
      strip.scroller.left > 0 && link.x >= strip.scroller.x && link.x + link.width <= strip.scroller.x + strip.scroller.width; })()`;
    await page(`S.button(${B}, 3, 0).focus()`);
    await key(renderer, KEYS.tab);
    await waitFor(renderer, staged(farLinkInView), 'suggestions-synthetic-far-link-into-view');
    const far = await read(B, 3);
    await opens(() => press(middle(far.picture.links[1]), [runB, '3', '1']), runB, 3, 1, 'suggestions-synthetic-far-press-opens-link');
    // The main process no longer knows the picture it is asked to open a link of: its buttons go, the refusal is said, the
    // picture is drawn again, and the keyboard is back on the same link, in view.
    await page(`(S.hold = ${JSON.stringify(`${runB}/3`)}, S.refuseOpen = ['AI7_SUGGESTIONS_LINK_UNKNOWN', ${JSON.stringify(UNKNOWN)}], true)`);
    const farCalls = far.calls.length;
    await key(renderer, KEYS.enter);
    await waitFor(renderer, staged(`S.release !== null && S.read(${B}, 3).calls.length === ${farCalls + 1}`), 'suggestions-synthetic-link-unknown-asks-again');
    const refused = await read(B, 3);
    requireJourney(refused.status === UNKNOWN && refused.state === 'reading' && refused.boxes === 0 && refused.buttons === 0 && alike(await page('S.opened.at(-1)'), { ...identity(runB, 3), link: 1 }), 'suggestions-synthetic-link-unknown-said', refused);
    await page('S.free()');
    await waitFor(renderer, `${settled(B, 3)} && ${staged(farLinkInView)}`, 'suggestions-synthetic-link-unknown-redrawn');

    // ── Leaving: every picture address was given back, and nothing is asked for a strip that left the page. ─────────────────
    requireJourney(await browserRecord() === opening, 'suggestions-synthetic-nothing-really-opened');
    const leaving = await page('(S.root.remove(), new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done({ made: S.made, live: S.live.size, calls: S.calls.length })))))');
    requireJourney(leaving.made >= 10 && leaving.live === 0, 'suggestions-synthetic-addresses-given-back', leaving);
    await sized(width - 120);
    await page('S.calm()');
    await renderer.send('Emulation.clearDeviceMetricsOverride');
    await page('S.calm()');
    requireJourney(await page('S.calls.length') === leaving.calls, 'suggestions-synthetic-silent-after-leaving');
  } finally {
    // Each is tried whatever the one before it did; a failure above is the one reported.
    for (const undo of [
      () => renderer.send('Emulation.clearDeviceMetricsOverride'),
      () => renderer.send('Emulation.setEmulatedMedia', { features: [] }),
      () => renderer.evaluate(savePreferences(before.prefs)),
      () => waitFor(renderer, showing(before.shown), 'suggestions-synthetic-appearance-back', 15_000),
      async () => { restored = { focus: await renderer.evaluate(`window.${STAGE}?.leave() ?? null`) }; },
      async () => { restored = { ...restored, ...await snapshot() }; },
    ]) await undo().catch(() => undefined);
  }
  // The page is as it was found: no synthetic node or name, the same appearance, size, scroll and focus, the negative check's
  // own page still without any web record, and nothing opened.
  requireJourney(restored !== null && restored.focus === true && same({ ...restored, focus: undefined }, { ...before, focus: undefined }) && await browserRecord() === opening, 'suggestions-synthetic-page-as-found',
    restored === null ? undefined : { focus: restored.focus, size: restored.size, shown: restored.shown, left: restored.left });
}
