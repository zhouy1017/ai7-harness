import { legacy081 } from './editorial-version.mjs';
import { IMPORT_LANDING, importHistory } from './short-navigation.mjs';
import { chooseImportTarget } from './import-page.mjs';
import { rightColumnGeometry } from './comments-pane.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { arch, platform, release, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DIRECT_EDIT, CAPTURE_JOURNAL_EDIT, journalEditPersisted, MANUSCRIPT_JOURNAL_SEQUENCE, attachProductOutput, installJourneyCancellationCleanup, journeyCheckFailure, localDebugEnabled, recordDebugDetail, reportJourneyFailure, settleOnBrowserDisconnect, runJ14DarkPass, SIDEBAR, sidebarNavigate, SIDEBAR_LIBRARY_READY, SIDEBAR_ICONS_ONLY, statusBarClear } from './controller.mjs';
import { pointerClick } from './dispatch-chooser.mjs';
import { assertSecretsAbsentFromDataRoot, recoverSyntheticCredentialCleanupState, removeSyntheticCredentialWithElectron } from './credential-cleanup.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SAMPLE1_PATH = resolve(ROOT, 'SampleBooks', 'sample1.docx');
const SAMPLE1_INPUT = await readFile(resolve(ROOT, 'SampleBooks', 'sample1.docx'));
const SAMPLE1_BYTES = SAMPLE1_INPUT.length;
const SAMPLE1_SHA256 = createHash('sha256').update(SAMPLE1_INPUT).digest('hex');
const SIDECAR_REVISION_2_DIGEST = '980b565f25bdff29e539365e17344346017b05146a45cfea35c8ed7d528a1bff';
const NATIVE_CARRIER_DIGEST = 'ae485040c8fa602ab2e98ec91dd122201d40a8be41d8a4f86f7cd55ddb1e434d';
const TASK_GOAL = '分析当前书稿的结构与叙事连贯性，列出供编辑复核的重点。';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;
const DEBUG_SELECTORS = new Set(['DEBUG', 'DEBUG_FILE', 'PWDEBUG', 'PWDEBUGIMPL']);
const BROWSER_CLOSE_TIMEOUT_MS = 25_000;
const BROWSER_CLOSE_TIMEOUT = journeyCheckFailure('J-03', 'browser-close-timeout');
let location = 'entry';
let runnerLifecycleIncomplete = false;

function at(next) {
  location = next;
  if (localDebugEnabled()) recordDebugDetail('J-03', `at ${next}`);
}
function requireJourney(condition, name, detail) {
  if (condition) return;
  const error = journeyCheckFailure('J-03', name);
  if (detail !== undefined) error.detail = detail;
  throw error;
}
// A5 checks painted container depth rather than semantic/list/grid ancestors.
async function assertShellFrame(renderer, name) {
  await assertRenderer(renderer, `(() => {
    const header=document.querySelector('#context-header'), content=document.querySelector('.content');
    if(!header || !content || header.getBoundingClientRect().height>48 || getComputedStyle(header).flexWrap!=='nowrap' || content.querySelector('.panel') || document.querySelector('[data-shell-book-switcher]')) return false;
    const framed=(node)=>{const s=getComputedStyle(node); return s.display!=='none' && ((parseFloat(s.borderTopWidth)>0 && parseFloat(s.borderRightWidth)>0 && parseFloat(s.borderBottomWidth)>0 && parseFloat(s.borderLeftWidth)>0 && parseFloat(s.borderTopLeftRadius)>0) || s.boxShadow!=='none');};
    const drawer=document.querySelector('#task-drawer');
    for(const root of [content, ...(drawer && !drawer.hidden ? [drawer] : [])]) for(const card of root.querySelectorAll('section,article,fieldset,div,li')) {
      if(!card.getClientRects().length || !framed(card) || !card.querySelector('button,input,select,textarea,a,summary,[contenteditable]')) continue;
      let depth=0;
      for(let node=card;node && node!==root;node=node.parentElement) if(framed(node)) depth++;
      if(depth>2) return false;
    }
    const line=[...header.children].filter(n=>n.getClientRects().length && getComputedStyle(n).position!=='absolute');
    return line.every(n=>{const r=n.getBoundingClientRect(),h=header.getBoundingClientRect();return r.top>=h.top-1 && r.bottom<=h.bottom+1;});
  })()`, name);
}

// Mount the affected card shapes against the real renderer stylesheet. Their named
// header/action/line parts are not nested page cards; genuine card groups still flatten.
async function assertCardFrames(renderer) {
  await assertRenderer(renderer, `(() => {
    const content=document.querySelector('.content'), host=document.createElement('div');
    if(!content) return false;
    document.body.append(host);
    try {
      const cards=[['editorial-mark-card','editorial-mark-card-header'],['evidence-card','evidence-card-actions'],['production-document-card','document-card-line']].map(([name,part])=>{
        const card=document.createElement('article'), child=document.createElement('div');
        card.className=name; child.className=part; child.append(document.createElement('button')); card.append(child);
        if(name==='editorial-mark-card') card.dataset.markKind='annotation';
        if(name==='evidence-card') card.dataset.checkState='candidate';
        host.append(card); return card;
      });
      const frame=(card)=>{const s=getComputedStyle(card);return [s.borderTopWidth,s.borderRightWidth,s.borderBottomWidth,s.borderLeftWidth,s.borderTopStyle,s.backgroundColor,s.paddingTop,s.paddingRight,s.paddingBottom,s.paddingLeft,s.boxShadow];};
      const before=cards.map(frame);
      content.append(host);
      if(!cards.every((card,i)=>JSON.stringify(frame(card))===JSON.stringify(before[i]))) return false;
      const group=document.createElement('section'); group.className='source-card';
      host.append(group); group.append(cards[2]);
      const s=getComputedStyle(group);
      return s.borderTopWidth==='0px' && s.paddingTop==='0px' && s.backgroundColor==='rgba(0, 0, 0, 0)' && JSON.stringify(frame(cards[2]))===JSON.stringify(before[2]);
    } finally { host.remove(); }
  })()`, 'shell-card-frames-survive');
}

// #1521: 设置 stays inside the window with a Book open, whatever the window's height. At the sizes the guests (1280×800) and the hosted
// Gate (1008×681) use, in the expanded and in the icon form of the sidebar, 设置 lies wholly inside innerWidth × innerHeight without any
// scripted scrolling, is the element a hit test at its centre returns, and a real pointer press on it opens the settings page.
const settingsInView = (width, height, form) => `(() => {
  const bar=document.querySelector('#app-sidebar'), link=bar?.querySelector('[data-nav-settings]');
  if(!(bar instanceof HTMLElement)||!(link instanceof HTMLElement)||innerWidth!==${width}||innerHeight!==${height}||document.documentElement.dataset.sidebar!==${JSON.stringify(form)}||bar.querySelector('.sidebar-book')?.hidden!==false) return false;
  const box=link.getBoundingClientRect(), hit=document.elementFromPoint(box.left+box.width/2, box.top+box.height/2);
  return box.width>0 && box.height>0 && box.top>=0 && box.left>=0 && box.bottom<=innerHeight && box.right<=innerWidth && hit instanceof Node && link.contains(hit);
})()`;

// #1554: the icons the engine really draws. Every rendered icon matching the selector is 18 × 18, resolves through its <use> to a <symbol> of
// the sprite that holds at least one shape, takes the specification's 1.8 stroke from the stylesheet, and no two of them share a symbol.
const drawnIcons = (selector) => `(() => {
  const icons=[...document.querySelectorAll(${JSON.stringify(selector)})].filter((svg)=>svg.getClientRects().length>0), ids=[];
  for(const svg of icons){
    const box=svg.getBoundingClientRect(), id=(svg.querySelector('use')?.getAttribute('href')??'').replace(/^#/,''), symbol=id===''?null:document.querySelector('#editor-icon-sprite symbol[id="'+id+'"]');
    if(Math.abs(box.width-18)>0.5||Math.abs(box.height-18)>0.5||!symbol||symbol.childElementCount<1||getComputedStyle(svg).strokeWidth!=='1.8px') return false;
    ids.push(id);
  }
  return ids.length>0 && new Set(ids).size===ids.length;
})()`;

async function checkSettingsPinned(renderer) {
  for (const [width, height] of [[1280, 800], [1008, 681]]) {
    await renderer.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    for (const form of ['full', 'icons']) {
      const name = `${width}x${height}-${form}`;
      if (form === 'icons') {
        await pointerClick(renderer, waitFor, '#sidebar-toggle', `sidebar-settings-collapse-${width}`);
        await waitFor(renderer, `document.documentElement.dataset.sidebar==='icons'`, `sidebar-settings-icons-${width}`);
      }
      await waitFor(renderer, settingsInView(width, height, form), `sidebar-settings-in-view-${name}`);
      await assertRenderer(renderer, drawnIcons('.sidebar-link svg.icon'), `sidebar-icons-drawn-${name}`);
      await pointerClick(renderer, waitFor, '#app-sidebar [data-nav-settings]', `sidebar-settings-press-${name}`);
      await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, `sidebar-settings-opened-${name}`);
      await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), `sidebar-settings-return-${name}`);
      await waitFor(renderer, `document.querySelector('.editor-window')`, `sidebar-settings-returned-${name}`);
      if (form === 'icons') {
        await pointerClick(renderer, waitFor, '#sidebar-toggle', `sidebar-settings-expand-${width}`);
        await waitFor(renderer, `document.documentElement.dataset.sidebar==='full' && document.documentElement.dataset.sidebarCollapsed==='false'`, `sidebar-settings-full-${width}`);
      }
    }
  }
  // The manuscript screen stands again here, at the smaller size: its right edge draws one distinct symbol per entry.
  await waitFor(renderer, drawnIcons('[data-edge-entry] svg.icon'), 'edge-icons-drawn');
  await renderer.send('Emulation.clearDeviceMetricsOverride');
}

/** Real wheel input at a point until the scroller is at its end or stops moving. */
async function wheelToEnd(renderer, scroller, pointExpression) {
  const read = () => renderer.evaluate(`(() => { const node=document.querySelector(${JSON.stringify(scroller)}); const point=(${pointExpression})(); return { top: node.scrollTop, end: node.scrollHeight-node.clientHeight, point }; })()`);
  for (let step = 0; step < 80; step += 1) {
    const before = await read();
    if (before.end <= 1 || before.top >= before.end - 1) return;
    await renderer.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: before.point.x, y: before.point.y, deltaX: 0, deltaY: 240 });
    const deadline = Date.now() + 400;
    while (Date.now() < deadline && (await read()).top === before.top) await new Promise((resolveWait) => setTimeout(resolveWait, 25));
    if ((await read()).top === before.top) return;
  }
}

// #1521: a long Book list, at the same two sizes with the rows present (synthesized rows, as checkSidebarPrototype does): the list
// scrolls under real wheel input, its last row ends above the pinned foot and is the element a hit test there returns, and 设置 stays
// inside the viewport. The sidebar's own scroll is reached by wheeling over its left margin, never by a script.
async function checkLongBookList(renderer) {
  for (const [width, height] of [[1280, 800], [1008, 681]]) {
    await renderer.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await waitFor(renderer, `innerWidth===${width} && innerHeight===${height} && document.documentElement.dataset.sidebar==='full'`, `sidebar-long-list-size-${width}`);
    await assertRenderer(renderer, `(() => { const books=document.querySelector('#app-sidebar .sidebar-books > div'); const row=books?.querySelector('.sidebar-book-row'); if(!row) return false; for(let i=0;i<28;i++){ const copy=row.cloneNode(true); copy.dataset.syntheticRow='true'; books.append(copy); } return books.scrollHeight>books.clientHeight+1; })()`, `sidebar-long-list-rows-${width}`);
    try {
      await wheelToEnd(renderer, '#app-sidebar', `() => ({ x: 3, y: innerHeight / 2 })`);
      await wheelToEnd(renderer, '#app-sidebar .sidebar-books > div', `() => { const r=document.querySelector('#app-sidebar .sidebar-books > div').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }`);
      await assertRenderer(renderer, `(() => {
        const bar=document.querySelector('#app-sidebar'), books=bar.querySelector('.sidebar-books > div'), foot=bar.querySelector('.sidebar-foot'), settings=foot.querySelector('[data-nav-settings]');
        const last=[...books.querySelectorAll('.sidebar-book-row')].at(-1)?.querySelector('a.sidebar-link');
        if(!(last instanceof HTMLElement)||innerWidth!==${width}||innerHeight!==${height}) return false;
        const list=books.getBoundingClientRect(), box=last.getBoundingClientRect(), footBox=foot.getBoundingClientRect(), hit=document.elementFromPoint(box.left+box.width/2, box.top+box.height/2);
        const settingsBox=settings.getBoundingClientRect(), settingsHit=document.elementFromPoint(settingsBox.left+settingsBox.width/2, settingsBox.top+settingsBox.height/2);
        return books.scrollTop>0 && books.scrollTop>=books.scrollHeight-books.clientHeight-1 && box.top>=Math.max(0,list.top-1) && box.bottom<=list.bottom+1 && box.bottom<=footBox.top+1 && last.contains(hit)
          && settingsBox.top>=0 && settingsBox.bottom<=innerHeight && settingsBox.right<=innerWidth && settings.contains(settingsHit);
      })()`, `sidebar-long-list-reachable-${width}`);
    } finally {
      await renderer.evaluate(`(() => { document.querySelectorAll('#app-sidebar [data-synthetic-row]').forEach((row) => row.remove()); document.querySelector('#app-sidebar').scrollTop = 0; return true; })()`).catch(() => undefined);
    }
  }
  await renderer.send('Emulation.clearDeviceMetricsOverride');
}

// #1521: the open Book has no row in the list, so its star lives on its heading: shown on hover, pressed with the pointer, then pressed
// again from the keyboard (which restores its state); the Book stays out of the list, and the star keeps the focus through both writes.
async function checkCurrentBookPin(renderer) {
  const row = '#app-sidebar .sidebar-current-book-row', pin = `${row} [data-nav-current-pin]`;
  const state = (pressed) => `(() => { const star=document.querySelector(${JSON.stringify(pin)}); const id=document.querySelector('#app-sidebar .sidebar-book')?.dataset.bookId; return star instanceof HTMLButtonElement && !star.hidden && star.getAttribute('aria-pressed')===${JSON.stringify(pressed)} && typeof id==='string' && !document.querySelector('#app-sidebar [data-nav-book="'+id+'"]'); })()`;
  const initial = await renderer.evaluate(`document.querySelector(${JSON.stringify(pin)})?.getAttribute('aria-pressed')`);
  requireJourney(initial === 'true' || initial === 'false', 'current-book-pin-initial');
  const flipped = initial === 'true' ? 'false' : 'true';
  await waitFor(renderer, state(initial), 'current-book-pin-state');
  const center = await renderer.evaluate(`(() => { const r=document.querySelector(${JSON.stringify(row)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await renderer.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...center });
  await pointerClick(renderer, waitFor, pin, 'current-book-pin-press');
  await waitFor(renderer, state(flipped), 'current-book-pin-flipped');
  await assertRenderer(renderer, `(() => { const star=document.querySelector(${JSON.stringify(pin)}); star.focus(); return document.activeElement===star; })()`, 'current-book-pin-focus');
  await pressKey(renderer, ENTER_KEY);
  await waitFor(renderer, `${state(initial)} && document.activeElement===document.querySelector(${JSON.stringify(pin)})`, 'current-book-pin-restored-focus-kept');
}

// #1325: actual shell layout, shortcut dispatch and menu; shared selectors cover all other Journeys.
async function checkSidebarPrototype(renderer) {
  await renderer.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await assertRenderer(renderer, `(() => {
    const bar=document.querySelector('#app-sidebar'), books=bar.querySelector('.sidebar-books > div');
    const row=books.querySelector('.sidebar-book-row'), copies=[];
    try {
      for(let i=0;i<28;i++){ const copy=row.cloneNode(true); books.append(copy); copies.push(copy); }
      const groups=[...bar.querySelectorAll('button[data-nav-group], .sidebar-foot')];
      return document.documentElement.dataset.sidebar==='full' && bar.scrollHeight<=bar.clientHeight+2 && groups.length===8 && groups.every(group=>group.getBoundingClientRect().bottom<=1080)
        && [...bar.querySelectorAll('[data-nav-book]')].every(link=>link.getBoundingClientRect().height<=30)
        && bar.querySelector('.sidebar-current-book')?.textContent===document.querySelector('#context-title')?.textContent
        && !bar.querySelector('.sidebar-book-title, [data-shell-book-switcher]');
    } finally { copies.forEach(copy=>copy.remove()); }
  })()`, 'sidebar-expanded-1080p');
  const firstPin = await renderer.evaluate(`(() => { const pin=document.querySelector('[data-nav-pin]'); return { id:pin.dataset.navPin, pressed:pin.getAttribute('aria-pressed') }; })()`);
  await assertRenderer(renderer, `(() => { const row=document.querySelector('[data-nav-book-row]'); row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:80,clientY:300})); return document.querySelector('.sidebar-book-menu:popover-open [role="menuitem"]')?.textContent.includes('置顶'); })()`, 'sidebar-book-context-menu');
  await clickSelector(renderer, '.sidebar-book-menu [role="menuitem"]', 'sidebar-context-pin');
  await waitFor(renderer, `document.querySelector('[data-nav-pin="${firstPin.id}"]')?.getAttribute('aria-pressed')===${JSON.stringify(firstPin.pressed === 'true' ? 'false' : 'true')}`, 'sidebar-context-pin-saved');
  await clickSelector(renderer, `[data-nav-pin="${firstPin.id}"]`, 'sidebar-context-pin-restore');
  await waitFor(renderer, `document.querySelector('[data-nav-pin="${firstPin.id}"]')?.getAttribute('aria-pressed')===${JSON.stringify(firstPin.pressed)}`, 'sidebar-context-pin-restored');
  await assertRenderer(renderer, `(() => { document.querySelector('[data-nav-book-row]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true})); return document.querySelector('.sidebar-book-menu:popover-open')!==null; })()`, 'sidebar-context-reopen');
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...ESCAPE_KEY });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ESCAPE_KEY });
  const chord = { key: '\\', code: 'Backslash', windowsVirtualKeyCode: 220, nativeVirtualKeyCode: 220, modifiers: 2 };
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...chord });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...chord });
  await waitFor(renderer, SIDEBAR_ICONS_ONLY, 'sidebar-ctrl-backslash');
  await waitFor(renderer, `(() => {
    const bar=document.querySelector('#app-sidebar'), link=bar.querySelector('[data-nav-book]'), initial=link.querySelector('.nav-book-initial');
    const badge=bar.querySelector('.task-navigation-badge'), hidden=badge.hidden, text=badge.textContent;
    try { badge.hidden=false; badge.textContent='3'; const box=badge.getBoundingClientRect();
      return initial.textContent===[...link.querySelector('.nav-label').textContent.trim()][0] && getComputedStyle(initial).opacity==='1'
        && box.width>0 && box.right<=bar.getBoundingClientRect().right && getComputedStyle(link.querySelector('.nav-label')).opacity==='0'
        && document.documentElement.dataset.sidebarCollapsed==='true' && getComputedStyle(bar).transitionDuration==='0.24s, 0.24s';
    } finally { badge.hidden=hidden; badge.textContent=text; }
  })()`, 'sidebar-initial-badges-motion-token');
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...chord });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...chord });
  await waitFor(renderer, `document.documentElement.dataset.sidebar==='full' && document.documentElement.dataset.sidebarCollapsed==='false' && document.querySelector('#app-sidebar').getBoundingClientRect().width===224`, 'sidebar-shortcut-expand');
  await renderer.send('Emulation.clearDeviceMetricsOverride');
}

function inside(parent, child) {
  const relation = relative(parent, child);
  return relation === '' || (!relation.startsWith(`..${sep}`) && relation !== '..' && !isAbsolute(relation));
}

function parseJourney() {
  const args = process.argv.slice(2);
  if (args[0] === '--') args.shift();
  requireJourney(args.length === 2 && args[0] === '--journey' && args[1] === 'J-03', 'cli');
  requireJourney(process.versions.node === '24.18.1', 'node-runtime');
  requireJourney(
    (platform() === 'win32' && arch() === 'x64' && Number(release().split('.')[2]) >= 26_100) ||
      (platform() === 'darwin' && arch() === 'arm64' && Number(release().split('.')[0]) >= 24),
    'host-runtime',
  );
  requireJourney(localDebugEnabled() || !Object.keys(process.env).some((name) => DEBUG_SELECTORS.has(name.toUpperCase())), 'debug-environment');
}

function productEnvironment(executable) {
  const selected = { AI7_E2E_JOURNEY: 'J-03' };
  if (process.env.AI7_E2E_WINDOW !== undefined) selected.AI7_E2E_WINDOW = process.env.AI7_E2E_WINDOW;
  const names = process.platform === 'win32'
    ? ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT', 'ComSpec', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE']
    : ['HOME', 'TMPDIR', 'LANG', 'LC_ALL'];
  for (const name of names) if (process.env[name] !== undefined) selected[name] = process.env[name];
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
    requireJourney(systemRoot && isAbsolute(systemRoot), 'product-environment');
    selected.PATH = [dirname(executable), resolve(systemRoot, 'System32'), resolve(systemRoot)].join(delimiter);
  } else selected.PATH = [dirname(executable), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter);
  return selected;
}

async function digestFile(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

async function awaitFixedOperation(operation, timeoutMs, timeoutError) {
  operation.catch(() => undefined);
  let timeout;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(timeoutError), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

async function createLoopbackSentinel() {
  let observedRequests = 0;
  let runtimeFault = false;
  let closed = false;
  const server = createServer((_request, response) => {
    observedRequests += 1;
    response.writeHead(204);
    response.end();
  });
  server.on('error', () => { runtimeFault = true; });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', () => rejectListen(journeyCheckFailure('J-03', 'loopback-listen')));
    server.listen(0, '127.0.0.1', resolveListen);
  });
  server.unref();
  return {
    healthy: () => server.listening && !runtimeFault,
    observedRequests: () => observedRequests,
    close: async () => {
      if (closed) return;
      closed = true;
      await new Promise((resolveClose, rejectClose) => server.close((error) => error ? rejectClose(error) : resolveClose()));
    },
  };
}

async function createRendererManager(browser) {
  const guard = (request) => settleOnBrowserDisconnect(browser, request);
  const root = await guard(browser.newBrowserCDPSession());
  const renderers = new Map();
  const pending = new Map();
  let nextId = 1;
  root.on('Target.receivedMessageFromTarget', ({ sessionId, message }) => {
    let response;
    try { response = JSON.parse(message); } catch { return; }
    if (typeof response.id !== 'number') return;
    const key = `${sessionId}:${response.id}`;
    const completion = pending.get(key);
    if (!completion) return;
    pending.delete(key);
    if (response.error) completion.reject(journeyCheckFailure('J-03', 'renderer-cdp-response'));
    else completion.resolve(response.result);
  });
  const attach = async (target) => {
    if (renderers.has(target.targetId)) return renderers.get(target.targetId);
    const { sessionId } = await guard(root.send('Target.attachToTarget', { targetId: target.targetId, flatten: false }));
    const send = async (method, params = {}) => {
      const id = nextId++;
      const key = `${sessionId}:${id}`;
      const response = new Promise((resolveResponse, rejectResponse) => {
        const timeout = setTimeout(() => {
          pending.delete(key);
          rejectResponse(journeyCheckFailure('J-03', 'renderer-cdp-timeout'));
        }, 60_000);
        timeout.unref();
        pending.set(key, {
          resolve: (value) => { clearTimeout(timeout); resolveResponse(value); },
          reject: (error) => { clearTimeout(timeout); rejectResponse(error); },
        });
      });
      await guard(root.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }));
      return response;
    };
    const renderer = {
      send,
      evaluate: async (expression) => {
        const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        requireJourney(!response.exceptionDetails, `renderer-evaluate-${location}`);
        return response.result.value;
      },
    };
    renderers.set(target.targetId, renderer);
    await send('Runtime.enable');
    return renderer;
  };
  return async () => {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const targets = (await guard(root.send('Target.getTargets'))).targetInfos.filter((item) => item.type === 'page');
      const current = await Promise.all(targets.map(attach));
      if (current.length === 1) return current[0];
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
    throw journeyCheckFailure('J-03', 'renderer-window');
  };
}

async function assertRenderer(renderer, expression, name) {
  requireJourney(await renderer.evaluate(`Promise.resolve(${expression}).then((value)=>Boolean(value))`), name);
}

async function click(renderer, label, name) {
  if (label === '保存') { await renderer.evaluate(`document.querySelector('[data-testid="manuscript-editor"]').dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }))`); return; }
  await assertRenderer(
    renderer,
    `(() => { const node=Array.from(document.querySelectorAll('button')).find((item)=>(item.textContent===${JSON.stringify(label)}||item.getAttribute('aria-label')===${JSON.stringify(label)})); if(!(node instanceof HTMLButtonElement)||node.disabled)return false; node.click(); return true; })()`,
    name,
  );
}

async function fill(renderer, selector, value, name) {
  await assertRenderer(
    renderer,
    `(() => { const input=document.querySelector(${JSON.stringify(selector)}); if(!(input instanceof HTMLInputElement))return false; input.value=${JSON.stringify(value)}; input.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`,
    name,
  );
}

/** Press one button by its selector, refusing one that is missing or disabled. */
/**
 * Issue #936 (plan slice 11c; MSET-010, KEY-002, KEY-003, KEY-006, KEY-011): 设置 › 服务 › 用量 and 设置 › 本机 › 键盘与无障碍 ›
 * 快捷键, reached from the landing's settings row. The data root holds no Run, so 用量 says 尚无用量; a unit price the editor
 * types is kept as a local preference and never fetched; a shortcut that clashes or is reserved is refused with its reason,
 * a valid one is kept, shown at once, held back during a composition, and dispatched; 恢复默认 returns the default.
 */
async function runSettingsPages(renderer, cancellation) {
  const darwin = process.platform === 'darwin';
  // CDP modifiers: Alt 1, Ctrl 2, Meta 4, Shift 8. `Mod` is Command on macOS and Ctrl elsewhere.
  const mod = darwin ? 4 : 2;
  const chord = async (code, key, modifiers) => {
    const windowsVirtualKeyCode = ({ Tab: 9, Enter: 13 })[key] ?? key.toUpperCase().charCodeAt(0);
    await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, modifiers, windowsVirtualKeyCode });
    await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers, windowsVirtualKeyCode });
  };
  const label = (id) => `document.querySelector('[data-keyboard-command="${id}"] kbd')?.textContent?.split(' · ')[0]`;
  const bindings = `window.ai7.getPreferences().then((preferences)=>JSON.stringify(preferences.values['keyboard.bindings']))`;
  const libraryDefault = darwin ? 'Command+Option+2' : 'Alt+2';
  const seriesDefault = darwin ? 'Command+Option+3' : 'Alt+3';
  const seriesRemapped = darwin ? 'Command+Shift+U' : 'Ctrl+Shift+U';
  const alt = darwin ? 5 : 1;

  at('usage-settings');
  cancellation.throwIfRequested();
  await sidebarNavigate(renderer, SIDEBAR.settings, 'usage-open-settings');
  await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'usage-hub-ready');
  await clickSelector(renderer, '.settings-navigation [data-settings-nav="usage"]', 'usage-open');
  await waitFor(renderer, `document.querySelector('[data-screen="usage"] .usage-page[data-usage-range]') && document.querySelector('[data-usage-empty]')`, 'usage-ready');
  // Nothing has run in this data root: the page says so, offers no export, and shows no cost it could not have.
  await assertRenderer(renderer, `document.querySelector('[data-usage-empty]').textContent==='尚无用量' && document.querySelector('[data-usage-export]').closest('.button-row').hidden===true && !document.querySelector('[data-usage-cost]')`, 'usage-empty');
  await assertRenderer(renderer, `(() => { const range=document.querySelector('[data-usage-range="week"]'); const group=document.querySelector('[data-usage-grouping="taskKind"]'); return range instanceof HTMLInputElement && group instanceof HTMLInputElement; })()`, 'usage-controls');

  at('usage-price-saved');
  cancellation.throwIfRequested();
  await fill(renderer, '[data-usage-price-route="opencode-go"] [name="inputPerMillion"]', '2', 'usage-price-input');
  await fill(renderer, '[data-usage-price-route="opencode-go"] [name="outputPerMillion"]', '8', 'usage-price-output');
  await assertRenderer(renderer, `(() => { const submit=document.querySelector('[data-usage-price-route="opencode-go"] button[type="submit"]'); if(!(submit instanceof HTMLButtonElement))return false; submit.click(); return true; })()`, 'usage-price-submit');
  await waitForValue(renderer, `window.ai7.getPreferences().then((preferences)=>{ const held=preferences.values['usage.unitPrices']['opencode-go']; return held?.inputPerMillion===2 && held.outputPerMillion===8 && held.currency==='CNY' && held.enteredAt.length===10; })`, 'usage-price-kept');
  await assertRenderer(renderer, `document.querySelector('[data-usage-price-route="opencode-go"] .usage-price-note')?.textContent.includes('录入于')`, 'usage-price-dated');

  at('keyboard-settings');
  cancellation.throwIfRequested();
  await click(renderer, '键盘与无障碍', 'keyboard-open');
  await waitFor(renderer, `document.querySelector('[data-screen="keyboard"] [data-keyboard-command="nav.series"]')`, 'keyboard-ready');
  await assertRenderer(renderer, `${label('nav.library')}===${JSON.stringify(libraryDefault)} && ${label('nav.series')}===${JSON.stringify(seriesDefault)} && document.querySelector('[data-shortcut-command="edit.save"]')?.textContent.startsWith(${JSON.stringify(darwin ? 'Command+S' : 'Ctrl+S')})`, 'keyboard-defaults');
  await assertRenderer(renderer, `document.querySelector('.keyboard-always-on')?.textContent.includes('始终有效')`, 'keyboard-always-on');

  // #1548: F1 opens 帮助 from a page with no Book open. It is listed here with its chord and answers a real key press; with no Book the
  // steps that act inside one say so instead of offering a button; the settings navigation beside Help leads back.
  at('help-f1');
  await assertRenderer(renderer, `${label('help.open')}==='F1'`, 'help-f1-listed');
  await pressKey(renderer, F1_KEY);
  await waitFor(renderer, `document.querySelector('[data-screen="help"] [data-help-section="first-review"]')`, 'help-f1-opened');
  await assertRenderer(renderer, `document.querySelectorAll('[data-help-step]').length===5 && document.querySelectorAll('[data-help-step-go]').length===2 && document.querySelectorAll('[data-help-step-needs-book]').length===3`, 'help-f1-no-book-steps');
  await pointerClick(renderer, waitFor, '.settings-navigation [data-settings-nav="keyboard"]', 'help-f1-back-keyboard');
  await waitFor(renderer, `document.querySelector('[data-screen="keyboard"] [data-keyboard-command="nav.series"]')`, 'help-f1-keyboard-ready');

  // Q1: the shared command registry is reachable from the palette, and its added shortcuts are listed here.
  await assertRenderer(renderer, `['command.palette','book.switch','review.new','evaluation.start','nav.tasks'].every(id=>document.querySelector('[data-keyboard-command="'+id+'"]'))`, 'quick-shortcuts-listed');
  // #1522: on a global page the palette lists only what does something there — no Book commands, no editing commands — and an
  // empty answer says so; at both Gate window sizes, inside the window.
  for (const [paletteWidth, paletteHeight] of [[1280, 800], [1008, 681]]) {
    await renderer.send('Emulation.setDeviceMetricsOverride', { width: paletteWidth, height: paletteHeight, deviceScaleFactor: 1, mobile: false });
    await waitFor(renderer, `innerWidth === ${paletteWidth} && innerHeight === ${paletteHeight}`, `command-palette-size-${paletteWidth}`);
    await chord('KeyK', 'k', mod);
    await waitFor(renderer, `(() => { const sheet=document.querySelector('.command-palette'); const text=sheet?.querySelector('.command-palette-results')?.textContent ?? ''; const rect=sheet?.getBoundingClientRect(); return sheet?.open===true && text.includes('书库') && text.includes('发起任务') && !text.includes('新建审阅') && !text.includes('开始评估') && !text.includes('查找') && !text.includes('保存') && rect.right <= innerWidth && rect.bottom <= innerHeight; })()`, `command-palette-open-${paletteWidth}`);
    await renderer.send('Input.insertText', { text: '没有这样的命令' });
    await waitFor(renderer, `document.querySelector('.command-palette-none')?.textContent === '没有匹配的命令'`, `command-palette-none-${paletteWidth}`);
    await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...ESCAPE_KEY });
    await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ESCAPE_KEY });
    await waitFor(renderer, `document.querySelector('.command-palette')?.open === false`, `command-palette-close-${paletteWidth}`);
  }
  await renderer.send('Emulation.clearDeviceMetricsOverride');

  at('keyboard-remap-refused');
  cancellation.throwIfRequested();
  await clickSelector(renderer, '[data-keyboard-change="nav.series"]', 'keyboard-change');
  await waitFor(renderer, `document.querySelector('[data-keyboard-capture="nav.series"]') && document.activeElement?.closest('[data-keyboard-capture]')`, 'keyboard-capture-open');
  // A key that edits the text is refused at once, with its reason.
  await chord('KeyC', 'c', mod);
  await waitFor(renderer, `document.querySelector('.keyboard-refusal:not([hidden])')?.textContent.includes('用于输入文字')`, 'keyboard-reserved-refused');
  // The chord 书库 answers to is offered: the refusal names that command and the contexts it would make ambiguous.
  await chord('Digit2', '2', mod === 4 ? 4 | alt : alt);
  await assertRenderer(renderer, `Array.from(document.querySelectorAll('.keyboard-capture button')).find((node)=>node.textContent==='设为快捷键' && !node.disabled) instanceof HTMLButtonElement`, 'keyboard-apply-ready');
  await assertRenderer(renderer, `(() => { Array.from(document.querySelectorAll('.keyboard-capture button')).find((node)=>node.textContent==='设为快捷键').click(); return true; })()`, 'keyboard-apply-conflict');
  await waitFor(renderer, `document.querySelector('.keyboard-refusal:not([hidden])')?.textContent.includes('「书库」') && document.querySelector('.keyboard-refusal').textContent.includes('完全相同')`, 'keyboard-conflict-refused');
  await assertRenderer(renderer, `${bindings}.then((held)=>held==='{}')`, 'keyboard-refusal-changes-nothing');
  await assertRenderer(renderer, `${label('nav.series')}===${JSON.stringify(seriesDefault)}`, 'keyboard-refusal-label-unchanged');

  at('keyboard-remap-saved');
  cancellation.throwIfRequested();
  await chord('KeyU', 'u', mod | 8);
  await waitFor(renderer, `Array.from(document.querySelectorAll('.keyboard-capture button')).find((node)=>node.textContent==='设为快捷键' && !node.disabled) && document.querySelector('.keyboard-capture-chords')?.textContent.includes(${JSON.stringify(seriesRemapped)})`, 'keyboard-captured');
  await pressKey(renderer, TAB_KEY);
  await assertRenderer(renderer, `document.activeElement?.textContent==='设为快捷键'`, 'keyboard-apply-focus');
  await pressKey(renderer, ENTER_KEY);
  await waitFor(renderer, `${label('nav.series')}===${JSON.stringify(seriesRemapped)} && !document.querySelector('[data-keyboard-capture]')`, 'keyboard-label-updated');
  await assertRenderer(renderer, `document.querySelector('[data-nav-destination="series"]')?.title.includes(${JSON.stringify(seriesRemapped)})`, 'keyboard-sidebar-label-updated');
  await waitForValue(renderer, `${bindings}.then((held)=>held==='{"nav.series":"Mod+Shift+U"}')`, 'keyboard-binding-kept');

  at('keyboard-ime-guard');
  cancellation.throwIfRequested();
  // A window-wide composition is guarded even when this key event omits isComposing.
  await assertRenderer(renderer, `(() => { window.dispatchEvent(new CompositionEvent('compositionstart')); window.dispatchEvent(new KeyboardEvent('keydown',{key:'U',code:'KeyU',ctrlKey:${!darwin},metaKey:${darwin},shiftKey:true,bubbles:true,cancelable:true})); window.dispatchEvent(new CompositionEvent('compositionend')); return true; })()`, 'keyboard-window-composition');
  await waitFor(renderer, `document.querySelector('#persistence-status')?.textContent.includes('输入法组合尚未结束') && document.querySelector('[data-screen="keyboard"]')`, 'keyboard-window-composition-held');
  // The Command Guard holds the remapped chord back while a composition is open, says so, and moves nowhere.
  await assertRenderer(renderer, `(() => { document.activeElement?.blur?.(); window.dispatchEvent(new KeyboardEvent('keydown',{key:'U',code:'KeyU',ctrlKey:${!darwin},metaKey:${darwin},shiftKey:true,isComposing:true,bubbles:true,cancelable:true})); return true; })()`, 'keyboard-ime-press');
  await waitFor(renderer, `document.querySelector('#persistence-status')?.textContent.includes('输入法组合尚未结束') && document.querySelector('[data-screen="keyboard"]')`, 'keyboard-ime-held');

  at('keyboard-remap-dispatch');
  cancellation.throwIfRequested();
  // The old default no longer moves; the new chord opens 书系.
  await chord('Digit3', '3', alt | (darwin ? 4 : 0));
  await new Promise((resolveWait) => setTimeout(resolveWait, 300));
  await assertRenderer(renderer, `document.querySelector('[data-screen="keyboard"]')`, 'keyboard-old-chord-idle');
  await chord('KeyU', 'u', mod | 8);
  await waitFor(renderer, `document.querySelector('[data-screen="series-list"]')`, 'keyboard-new-chord-opens-series');

  at('keyboard-restore-default');
  cancellation.throwIfRequested();
  await sidebarNavigate(renderer, SIDEBAR.settings, 'series-back');
  await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'series-back-library');
  await click(renderer, '键盘与无障碍', 'keyboard-reopen');
  await waitFor(renderer, `document.querySelector('[data-screen="keyboard"]')`, 'keyboard-reopen-screen');
  await waitForValue(renderer, `${bindings}.then((held)=>held==='{"nav.series":"Mod+Shift+U"}')`, 'keyboard-reopen-preference');
  await waitFor(renderer, `${label('nav.series')}===${JSON.stringify(seriesRemapped)}`, 'keyboard-remap-persisted');
  await clickSelector(renderer, '[data-keyboard-reset="nav.series"]', 'keyboard-reset-one');
  await waitFor(renderer, `${label('nav.series')}===${JSON.stringify(seriesDefault)}`, 'keyboard-one-restored');
  await assertRenderer(renderer, `document.querySelector('[data-nav-destination="series"]')?.title.includes(${JSON.stringify(seriesDefault)})`, 'keyboard-sidebar-label-restored');
  // A freed default may have been taken by another command; restoring it must name and refuse the conflict.
  await renderer.evaluate(`window.ai7.savePreference({ key: 'keyboard.bindings', value: { 'nav.series': 'Mod+Shift+U', 'nav.library': ${JSON.stringify(darwin ? 'Mod+Alt+3' : 'Alt+3')} } })`);
  await click(renderer, '外观', 'keyboard-reset-conflict-back');
  await waitFor(renderer, `document.querySelector('[data-screen="appearance"]')`, 'keyboard-reset-conflict-library');
  await click(renderer, '键盘与无障碍', 'keyboard-reset-conflict-reopen');
  await waitFor(renderer, `${label('nav.series')}===${JSON.stringify(seriesRemapped)}`, 'keyboard-reset-conflict-ready');
  await clickSelector(renderer, '[data-keyboard-reset="nav.series"]', 'keyboard-reset-conflict');
  await waitFor(renderer, `document.querySelector('#persistence-status')?.textContent.includes('「书库」') && ${label('nav.series')}===${JSON.stringify(seriesRemapped)}`, 'keyboard-reset-conflict-refused');
  // #1519: the refusal stands in a bar fixed to the bottom of the content area — inside the window, beside the sidebar, on a page taller
  // than the window and without scrolling — and its appearance did not change the page's height. Both Gate-relevant window sizes.
  for (const [width, height] of [[1280, 800], [1008, 681]]) {
    await renderer.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await waitFor(renderer, `innerWidth === ${width} && innerHeight === ${height} && scrollY === 0 && document.documentElement.scrollHeight > innerHeight && ${statusBarClear()}`, `keyboard-error-fixed-${width}`);
  }
  // The settings pages run at the window's own size: the override ends here, so a later stage reads the real window.
  await renderer.send('Emulation.clearDeviceMetricsOverride');
  // 全部恢复默认 for the whole section.
  await renderer.evaluate(`window.ai7.savePreference({ key: 'keyboard.bindings', value: { 'nav.series': 'Mod+Shift+U', 'nav.knowledge': 'Mod+Shift+K' } })`);
  await click(renderer, '外观', 'keyboard-back');
  await waitFor(renderer, `document.querySelector('[data-screen="appearance"]')`, 'keyboard-back-library');
  // A stale refusal does not follow the editor to another page.
  await assertRenderer(renderer, `document.querySelector('#persistence-status')?.hidden===true && !document.querySelector('#persistence-status')?.textContent.includes('「书库」')`, 'keyboard-error-cleared-on-page-change');
  await click(renderer, '键盘与无障碍', 'keyboard-reopen-all');
  await waitFor(renderer, `${label('nav.knowledge')}===${JSON.stringify(darwin ? 'Command+Shift+K' : 'Ctrl+Shift+K')}`, 'keyboard-two-remaps');
  await clickSelector(renderer, '[data-keyboard-reset-all]', 'keyboard-reset-all');
  await waitFor(renderer, `${label('nav.series')}===${JSON.stringify(seriesDefault)}`, 'keyboard-all-restored');
  await waitForValue(renderer, `${bindings}.then((held)=>held==='{}')`, 'keyboard-all-restored-kept');
  await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'keyboard-done-library');
  await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'keyboard-done-library-ready');
}

/** Waits for an expression that answers a promise (`waitFor` would read the promise itself, which is always truthy). */
async function waitForValue(renderer, expression, name, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await renderer.evaluate(`Promise.resolve(${expression}).then(Boolean)`).catch(() => false)) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  throw journeyCheckFailure('J-03', name);
}

async function clickSelector(renderer, selector, name) {
  await assertRenderer(
    renderer,
    `(() => { const node=document.querySelector(${JSON.stringify(selector)}); if(!(node instanceof HTMLButtonElement)||node.disabled)return false; node.click(); return true; })()`,
    name,
  );
}

const TAB_KEY = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 };
const ENTER_KEY = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
const ESCAPE_KEY = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 };
const F1_KEY = { key: 'F1', code: 'F1', windowsVirtualKeyCode: 112, nativeVirtualKeyCode: 112 };

/** One real key press through the renderer's input pipeline; Enter carries its text so it activates a button. */
async function pressKey(renderer, descriptor) {
  const text = descriptor === ENTER_KEY ? { text: '\r', unmodifiedText: '\r' } : {};
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...descriptor, ...text });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...descriptor });
}

/**
 * The Task Drawer as an editor reads it (Issue #418, S72): its state, the goal block, the five rows of
 * 精简 or the six sections of 完整, the two columns, every exact identity of 查看技术详情 by its key, the
 * controls with their state, and the mode this renderer remembers. Since Issue #420 (S74a) it also reads the
 * authorization bar in the footer: its state, its summary, statement, note and status, and each action
 * with whether it is available and, when it is not, the reason it names.
 */
async function readDrawer(renderer) {
  return renderer.evaluate(`(() => {
    const drawer=document.querySelector('#task-drawer');
    if(!(drawer instanceof HTMLElement))return null;
    const pairs=(selector,key)=>Object.fromEntries(Array.from((selector.includes('technical') ? document : drawer).querySelectorAll(selector)).map((node)=>[node.dataset[key],node.textContent]));
    const texts=(selector)=>Array.from(drawer.querySelectorAll(selector)).map((node)=>node.textContent);
    const pill=drawer.querySelector('.task-drawer-pill');
    let stored;
    try { stored=localStorage.getItem('ai7.taskDrawer.mode'); } catch { stored='unavailable'; }
    return {
      hidden:drawer.hidden, open:drawer.dataset.taskDrawer, shell:document.body.dataset.taskDrawer,
      kind:drawer.dataset.taskPlanKind, ref:drawer.dataset.taskPlanRef, state:drawer.dataset.taskPlanState,
      version:drawer.dataset.taskPlanVersion??null, mode:drawer.dataset.taskDrawerMode, stored,
      title:drawer.querySelector('#task-drawer-title')?.textContent, pill:pill?.textContent, pillShape:pill?.dataset.pillShape,
      sentence:drawer.querySelector('.task-plan-sentence-text')?.textContent,
      chips:pairs('[data-task-plan-chip]','taskPlanChip'), saved:drawer.querySelector('.task-plan-saved')?.textContent??null,
      drift:drawer.querySelector('[data-task-plan-drift]')?.dataset.taskPlanDrift??null,
      rows:pairs('[data-task-plan-row]','taskPlanRow'), terms:pairs('[data-task-plan-term]','taskPlanTerm'),
      sections:texts('[data-task-plan-section] > h3'),
      steps:Array.from(drawer.querySelectorAll('.task-plan-steps > li')).map((item)=>item.querySelector('.task-plan-step')?.textContent+' '+item.querySelector('.task-plan-step-result')?.textContent),
      participation:texts('.task-plan-participation > li'), outcomes:texts('[data-task-plan-term="可能产生"] li'), notDo:texts('.task-plan-not-do > li'),
      columns:texts('.task-plan-boundary h4'), adaptable:texts('[data-task-plan-boundary="adaptable"] li'), askFirst:texts('[data-task-plan-boundary="ask-first"] li'),
      technical:pairs('[data-task-plan-technical]','taskPlanTechnical'),
      controls:Object.fromEntries(Array.from(document.querySelectorAll('#task-drawer [data-task-drawer-control], [data-technical-collection] [data-task-drawer-control]')).map((node)=>[node.dataset.taskDrawerControl,{text:node.dataset.taskDrawerControl==='close'?node.getAttribute('aria-label'):node.closest('.task-plan-unavailable')?(node.getAttribute('aria-label')??node.textContent):node.textContent,disabled:node instanceof HTMLButtonElement?node.disabled:null,pressed:node.getAttribute('aria-pressed')}])),
      footer:drawer.querySelector('.task-drawer-footer')?.textContent,
      bar:(() => {
        const bar=drawer.querySelector('.task-drawer-bar');
        if(!(bar instanceof HTMLElement)||bar.hidden)return null;
        const text=(selector)=>bar.querySelector(selector)?.textContent??null;
        return {
          state:bar.dataset.taskBar, start:drawer.dataset.taskPlanStart??null,
          summary:text('.task-bar-summary'), statement:text('.task-bar-statement'), note:text('.task-bar-note'),
          status:text('.task-bar-status'), refusal:text('.task-bar-refusal'),
          actions:Array.from(bar.querySelectorAll('button[data-task-drawer-control]')).map((node)=>{
            const described=node.getAttribute('aria-describedby');
            return { name:node.dataset.taskDrawerControl, text:node.getAttribute('aria-label')??node.textContent, disabled:node.disabled, reason:described===null?null:(document.getElementById(described)?.textContent??null) };
          }),
        };
      })(),
      focus:document.activeElement?.id||document.activeElement?.dataset?.taskDrawerControl||null,
    };
  })()`);
}

/** Every button on screen and in the drawer whose words name 授权: AUTH-002 keeps the word off every start (ADR 0077). */
const AUTHORIZE_LABELED_BUTTONS = `Array.from(document.querySelectorAll('#screen button, #task-drawer button')).filter((button)=>/授权/u.test(button.textContent??'')).length`;

async function importSample1(renderer, cancellation) {
  await click(renderer, '导入稿件', 'import-open');
  await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'import-target');
  at('sample1-import-target');
  await chooseImportTarget(renderer, waitFor, 'new-book', 'import-target-explicit');
  await waitFor(renderer, `document.querySelector('[data-import-relationship-choices]')`, 'import-relationship-screen');
  at('sample1-import-relationship');
  await assertRenderer(renderer, `(() => { const radio=document.querySelector('input[aria-label="作为首份稿件导入"]'); if(!(radio instanceof HTMLInputElement))return false; radio.click(); return radio.checked; })()`, 'import-relationship-explicit');
  await waitFor(renderer, `document.querySelector('[data-screen="title"]')`, 'import-title-screen');
  at('sample1-import-title');
  await assertRenderer(renderer, `document.querySelector('[data-source-sha256]')?.textContent===${JSON.stringify(SAMPLE1_SHA256)} && document.querySelector('[data-source-bytes]')?.textContent===${JSON.stringify(String(SAMPLE1_BYTES))}`, 'import-exact-source');
  await fill(renderer, '#book-title', 'J-03 sample1 任务授权', 'import-title');
  cancellation.throwIfRequested();
  await click(renderer, '查看导入详情', 'import-review');
  await waitFor(renderer, `document.querySelector('[data-screen="review"]')`, 'import-review-ready');
  at('sample1-import-review');
  await assertShellFrame(renderer, 'shell-frame-import');
  cancellation.throwIfRequested();
  // Synchronized delta with Issue #410 (ADR 0086): sample1's inline styles and its one section are
  // retained with the file, so its review asks for no Import Degradation Decision.
  await waitFor(renderer, `!document.querySelector('#accept-import-degradation')&&Array.from(document.querySelectorAll('button')).some((button)=>button.textContent==='新建图书并导入稿件'&&!button.disabled)`, 'import-review-clean');
  cancellation.throwIfRequested();
  await click(renderer, '新建图书并导入稿件', 'import-commit');
  await waitFor(renderer, IMPORT_LANDING, 'import-completed', 180_000);
  at('sample1-import-completed');
  await waitFor(renderer, `document.documentElement.dataset.ai7ImportCompletionAcknowledged==='true'`, 'import-acknowledged', 180_000);
  await importHistory(renderer);
  const identity = await renderer.evaluate(`(() => ({
    bookId:document.querySelector('.book-overview')?.dataset.bookId,
    sourceVersionId:document.querySelector('button[data-record-kind="source"]')?.dataset.recordId,
    revisionId:document.querySelector('button[data-record-kind="revision"]')?.dataset.recordId
  }))()`);
  requireJourney(UUID_PATTERN.test(identity?.bookId) && UUID_PATTERN.test(identity?.sourceVersionId) && UUID_PATTERN.test(identity?.revisionId), 'import-identities');
  return identity;
}

async function createEmptyBook(renderer, cancellation) {
  await click(renderer, '新建图书', 'cross-book-open');
  await waitFor(renderer, `document.querySelector('[data-screen="book-create"]')`, 'cross-book-form');
  await fill(renderer, '#empty-book-title', 'J-03 路由边界图书', 'cross-book-title');
  await fill(renderer, '#empty-book-number', 'J03-ROUTE-BOUNDARY', 'cross-book-number');
  cancellation.throwIfRequested();
  // 新建图书 creates the Book in one step (Issue #1410 item 20): no review page between.
  await click(renderer, '新建图书', 'cross-book-commit');
  await waitFor(renderer, `document.querySelector('.book-overview[data-manuscript-state="empty"]')`, 'cross-book-created');
  const bookId = await renderer.evaluate(`document.querySelector('.book-overview')?.dataset.bookId`);
  requireJourney(UUID_PATTERN.test(bookId), 'cross-book-id');
  await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'cross-book-return');
  await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'cross-book-returned');
  await assertRenderer(renderer, SIDEBAR_LIBRARY_READY, 'sidebar-library-entry');
  return bookId;
}

async function saveEditorSuffix(renderer, suffix, expectedSequence, cancellation) {
  cancellation.throwIfRequested();
  await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'edit-open');
  await waitFor(renderer, `document.querySelector('[data-screen="editor"] [data-testid="manuscript-editor"]')`, 'edit-ready');
  cancellation.throwIfRequested();
  const before = await renderer.evaluate(CAPTURE_JOURNAL_EDIT);
  requireJourney(before !== null, 'edit-scope');
  await assertRenderer(renderer, `(() => { const block=document.querySelector('[data-testid="manuscript-editor"] [data-block-id]'); if(!(block instanceof HTMLElement))return false; block.focus(); const range=document.createRange(); range.selectNodeContents(block); range.collapse(false); const selection=getSelection(); selection.removeAllRanges(); selection.addRange(range); ${DIRECT_EDIT} && document.execCommand('insertText',false,${JSON.stringify(suffix)}); return block.textContent?.endsWith(${JSON.stringify(suffix)}); })()`, 'edit-inserted');
  cancellation.throwIfRequested();
  await waitFor(renderer, `!(document.querySelector('[data-editor-persistence]')?.dataset.editorPersistence === 'confirmed')`, 'edit-dirty');
  cancellation.throwIfRequested();
  await click(renderer, '保存', 'edit-save');
  await waitFor(renderer, journalEditPersisted(before, suffix), 'edit-durable', 120_000);
  cancellation.throwIfRequested();
  await assertRenderer(renderer, `${MANUSCRIPT_JOURNAL_SEQUENCE} === ${expectedSequence}`, 'edit-sequence');
  await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'edit-return');
  await waitFor(renderer, `document.querySelector('[data-screen="book-overview"]')`, 'edit-returned');
}

async function waitFor(renderer, expression, name, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await renderer.evaluate(`Promise.resolve(${expression}).then((value)=>Boolean(value))`).catch(() => false)) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  throw journeyCheckFailure('J-03', name);
}

async function repeatPreparationWithForeignBook(renderer, crossBookId, cancellation) {
  cancellation.throwIfRequested();
  let job = await renderer.evaluate(
    `window.ai7.prepareTaskAuthorization({goal:${JSON.stringify(TASK_GOAL)},bookId:${JSON.stringify(crossBookId)}})`,
  );
  const deadline = Date.now() + 120_000;
  while (job?.state === 'queued' || job?.state === 'running') {
    cancellation.throwIfRequested();
    requireJourney(UUID_PATTERN.test(job.jobId) && Date.now() < deadline, 'cross-book-prepare-bounded');
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
    cancellation.throwIfRequested();
    job = await renderer.evaluate(`window.ai7.pollServiceJob({jobId:${JSON.stringify(job.jobId)}})`);
  }
  cancellation.throwIfRequested();
  return job;
}

async function main() {
  parseJourney();
  let browser;
  let browserAcquisition;
  let renderer;
  let loopback;
  let loopbackAcquisition;
  let runRoot;
  let runRootAcquisition;
  let tempParent;
  let dataRoot;
  let launchForCleanup;
  let electronExecutableForCleanup;
  let credentialMutationReached = false;
  let credentialRemoved = false;
  let credentialReferenceForCleanup;
  let syntheticSecret;
  let cleanupFailure;
  let credentialCleanupFailure;
  let cleanupPromise;
  let finalCleanupRequested = false;
  let activeBrowserClose;
  let browserCloseRejected = false;
  const closeBrowserBounded = async (ownedBrowser) => {
    if (ownedBrowser === undefined || !ownedBrowser.isConnected()) return;
    if (activeBrowserClose !== undefined) return activeBrowserClose;
    const closePromise = ownedBrowser.close();
    closePromise.catch(() => undefined);
    const boundedClose = awaitFixedOperation(closePromise, BROWSER_CLOSE_TIMEOUT_MS, BROWSER_CLOSE_TIMEOUT);
    activeBrowserClose = boundedClose;
    try {
      await boundedClose;
    } catch (error) {
      browserCloseRejected = true;
      runnerLifecycleIncomplete = true;
      throw error;
    } finally {
      if (activeBrowserClose === boundedClose) activeBrowserClose = undefined;
    }
    if (ownedBrowser.isConnected()) {
      browserCloseRejected = true;
      runnerLifecycleIncomplete = true;
      throw journeyCheckFailure('J-03', 'browser-close-unconfirmed');
    }
  };
  const closeOwnedBrowser = async () => {
    const ownedBrowser = browser;
    const ownedAcquisition = browserAcquisition;
    let acquiredBrowser = ownedBrowser;
    if (acquiredBrowser === undefined && ownedAcquisition !== undefined) {
      try {
        acquiredBrowser = await ownedAcquisition;
      } catch {
        if (browserAcquisition === ownedAcquisition) browserAcquisition = undefined;
        renderer = undefined;
        return;
      }
    }
    await closeBrowserBounded(acquiredBrowser);
    if (browser === acquiredBrowser) browser = undefined;
    if (browserAcquisition === ownedAcquisition) browserAcquisition = undefined;
    renderer = undefined;
  };
  const closeOwnedBrowserForCleanup = async () => {
    try {
      await closeOwnedBrowser();
      return true;
    } catch (error) {
      cleanupFailure ??= error;
      return false;
    }
  };
  const removeCredentialThroughProduct = async () => {
    if (!credentialMutationReached || credentialRemoved) return credentialRemoved;
    if (renderer === undefined) return false;
    const state = await renderer.evaluate(`window.ai7.getModelServiceSettings().then((settings)=>settings.roles.find((role)=>role.roleId==='main-editorial')?.connection??null)`);
    if (UUID_PATTERN.test(state?.credentialReference)) {
      requireJourney(credentialReferenceForCleanup === undefined || credentialReferenceForCleanup === state.credentialReference,
        'credential-cleanup-reference');
      credentialReferenceForCleanup = state.credentialReference;
    }
    if (state === null || state.credentialOperationState === 'missing') {
      credentialRemoved = true;
      return true;
    }
    await renderer.evaluate(`window.ai7.removeModelServiceCredential()`);
    const after = await renderer.evaluate(`window.ai7.getModelServiceSettings().then((settings)=>settings.roles.find((role)=>role.roleId==='main-editorial')?.connection??null)`);
    if (UUID_PATTERN.test(after?.credentialReference)) {
      requireJourney(credentialReferenceForCleanup === undefined || credentialReferenceForCleanup === after.credentialReference,
        'credential-cleanup-reference');
      credentialReferenceForCleanup = after.credentialReference;
    }
    credentialRemoved = after === null || after.credentialOperationState === 'missing';
    requireJourney(credentialRemoved, 'credential-cleanup-state');
    return true;
  };
  const cleanup = () => (cleanupPromise ??= (async () => {
    if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-03', 'browser-cleanup-failed');
    if (credentialMutationReached && !credentialRemoved) {
      try {
        await removeCredentialThroughProduct();
      } catch (error) {
        credentialCleanupFailure ??= error;
      }
      if (!credentialRemoved && launchForCleanup !== undefined) {
        const closedForRetry = await closeOwnedBrowserForCleanup();
        if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-03', 'browser-cleanup-failed');
        if (closedForRetry) {
          try {
            await launchForCleanup(true);
            await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true'`, 'credential-cleanup-ready');
            await removeCredentialThroughProduct();
          } catch (error) {
            credentialCleanupFailure ??= error;
          }
        }
      }
      if (!credentialRemoved) {
        if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-03', 'browser-cleanup-failed');
        const closedForFallback = await closeOwnedBrowserForCleanup();
        if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-03', 'browser-cleanup-failed');
        if (closedForFallback && credentialReferenceForCleanup === undefined && dataRoot !== undefined && runRoot !== undefined) {
          try {
            const recovered = await recoverSyntheticCredentialCleanupState('J-03', dataRoot, runRoot);
            if (recovered.kind === 'not-started' || recovered.kind === 'removed') credentialRemoved = true;
            else credentialReferenceForCleanup = recovered.credentialReference;
          } catch (error) {
            credentialCleanupFailure ??= error;
          }
        }
        if (closedForFallback && !credentialRemoved && credentialReferenceForCleanup !== undefined) {
          try {
            requireJourney(electronExecutableForCleanup !== undefined, 'credential-direct-cleanup-executable');
            await removeSyntheticCredentialWithElectron('J-03', electronExecutableForCleanup, productEnvironment(electronExecutableForCleanup), credentialReferenceForCleanup);
            credentialRemoved = true;
          } catch (error) {
            credentialCleanupFailure ??= error;
          }
        }
      }
    }
    if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-03', 'browser-cleanup-failed');
    const browserClosed = await closeOwnedBrowserForCleanup();
    if (!browserClosed) throw cleanupFailure ?? journeyCheckFailure('J-03', 'browser-cleanup-failed');
    const ownedLoopback = loopback ?? (loopbackAcquisition === undefined ? undefined : await loopbackAcquisition.catch(() => undefined));
    try { await ownedLoopback?.close(); } catch (error) { cleanupFailure ??= error; }
    loopback = undefined;
    if (credentialMutationReached && !credentialRemoved) {
      throw credentialCleanupFailure ?? journeyCheckFailure('J-03', 'credential-cleanup-failed');
    }
    const ownedRoot = runRoot ?? (runRootAcquisition === undefined ? undefined : await runRootAcquisition.catch(() => undefined));
    if (ownedRoot !== undefined) {
      if (syntheticSecret !== undefined && dataRoot !== undefined) {
        try { await assertSecretsAbsentFromDataRoot('J-03', dataRoot, [syntheticSecret]); } catch (error) { cleanupFailure ??= error; }
      }
      try {
        requireJourney(tempParent !== undefined && dirname(ownedRoot) === tempParent && basename(ownedRoot).startsWith('ai7-j03-e2e-') && (await realpath(ownedRoot)) === ownedRoot, 'cleanup-target');
        await rm(ownedRoot, { recursive: true, force: true });
        runRoot = undefined;
      } catch (error) {
        cleanupFailure ??= error;
      }
    }
    if (cleanupFailure !== undefined) throw cleanupFailure;
  })());
  const interruptOwnedBrowser = async () => {
    if (finalCleanupRequested) return;
    await closeOwnedBrowser();
  };
  const cancellation = installJourneyCancellationCleanup(cleanup, interruptOwnedBrowser);
  try {
    at('controller-loopback');
    cancellation.throwIfRequested();
    loopbackAcquisition = createLoopbackSentinel();
    loopback = await loopbackAcquisition;
    cancellation.throwIfRequested();
    at('controller-imports');
    const denial = resolve(ROOT, 'dist', 'shared', 'network-denial.mjs');
    (await import(pathToFileURL(denial).href)).installNodeNetworkDenial();
    const { electronExecutable } = await import('../tools/electron-runtime.mjs');
    const { createCanonicalExternalDataRoot, ensureCanonicalDataDirectory } = await import(pathToFileURL(resolve(ROOT, 'dist', 'shared', 'data-root.mjs')).href);
    const { chromium } = await import('playwright-core');
    tempParent = await realpath(tmpdir());
    const checkout = await realpath(ROOT);
    requireJourney(!inside(checkout, tempParent) && !inside(tempParent, checkout), 'temp-boundary');
    cancellation.throwIfRequested();
    runRootAcquisition = mkdtemp(join(tempParent, 'ai7-j03-e2e-'));
    runRoot = await runRootAcquisition;
    cancellation.throwIfRequested();
    dataRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'data'), checkout);
    const shellRoot = await ensureCanonicalDataDirectory(dataRoot, 'shell');
    const executable = electronExecutable();
    electronExecutableForCleanup = executable;
    const args = [
      '--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--disable-domain-reliability',
      '--disable-sync', '--metrics-recording-only', '--no-first-run', '--remote-debugging-pipe', `--user-data-dir=${shellRoot}`,
      resolve(ROOT, 'dist', 'main', 'index.cjs'), '--data-root', dataRoot, '--launcher-pid', String(process.pid),
      '--j03-picker-path', SAMPLE1_PATH,
    ];
    const foregroundInterruptionArgs = [
      ...args,
      '--j03-foreground-execution-control', 'interrupt-before-foreground-boundary-response',
    ];
    requireJourney(!foregroundInterruptionArgs.some((argument) =>
      /--inspect|--remote-debugging-port|^https?:|^wss?:/i.test(argument)), 'pipe-only-product-transport');
    launchForCleanup = async (forCleanup = false, interruptBeforeForegroundBoundaryResponse = false) => {
      if (!forCleanup) cancellation.throwIfRequested();
      const acquisition = chromium.launch({
        executablePath: executable,
        headless: false,
        ignoreDefaultArgs: true,
        args: interruptBeforeForegroundBoundaryResponse ? foregroundInterruptionArgs : args,
        env: productEnvironment(executable),
        timeout: 60_000,
      });
      browserAcquisition = acquisition;
      const acquiredBrowser = await acquisition;
      attachProductOutput('J-03', acquiredBrowser, forCleanup ? 'cleanup' : 'launch');
      if (browserAcquisition === acquisition) {
        browser = acquiredBrowser;
        browserAcquisition = undefined;
      }
      if (!forCleanup) cancellation.throwIfRequested();
      renderer = await (await createRendererManager(acquiredBrowser))();
      if (!forCleanup) cancellation.throwIfRequested();
      return renderer;
    };

    at('exact-sample1');
    const sample = await lstat(SAMPLE1_PATH);
    requireJourney(sample.isFile() && !sample.isSymbolicLink() && sample.size === SAMPLE1_BYTES &&
      (await digestFile(SAMPLE1_PATH)) === SAMPLE1_SHA256, 'sample1-identity');
    await launchForCleanup();
    cancellation.throwIfRequested();

    at('renderer-ready');
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'ready');
    await runJ14DarkPass({ renderer, journey: 'J-03', at });
    at('renderer-api-boundary');
    await assertRenderer(renderer, `typeof globalThis.process==='undefined' && typeof globalThis.require==='undefined'`, 'renderer-isolation');
    at('renderer-task-api');
    // Synchronized delta with Issue #418: the Task Drawer reads one Task's plan through its own member.
    await assertRenderer(renderer, `typeof window.ai7.inspectTaskAuthorization==='function' &&
      typeof window.ai7.prepareTaskAuthorization==='function' &&
      typeof window.ai7.authorizeTaskAuthorization==='function' &&
      typeof window.ai7.inspectTaskPlan==='function'`, 'renderer-task-api');
    at('renderer-zero-execution-api');
    await assertRenderer(renderer, `!Object.keys(window.ai7).some((key)=>/provider|session|scheduler|payload|egress/i.test(key))`, 'renderer-zero-execution-api');

    at('sample1-import');
    cancellation.throwIfRequested();
    const imported = await importSample1(renderer, cancellation);
    cancellation.throwIfRequested();

    at('task-prerequisites-unavailable');
    await waitFor(renderer, `document.querySelector('.task-authorization-card[data-task-authorization-state="unavailable"]')`, 'task-unavailable-before-prerequisites');
    // Synchronized delta with Issue #418 (editor-surfaces §10): 准备任务授权计划 reads 准备任务.
    await assertRenderer(renderer, `!document.querySelector('[data-task-authorization-action="prepare"]') && !Array.from(document.querySelectorAll('.task-authorization-card button')).some((button)=>button.textContent==='准备任务') && document.querySelector('#task-drawer')?.hidden===true`, 'task-no-premature-prepare');

    at('model-setup-remove');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'model-return-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'model-library');
    await sidebarNavigate(renderer, SIDEBAR.settings, 'model-open-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'model-open-settings-hub');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] [data-model-role="main-editorial"]')`, 'model-ready');
    at('model-settings-ready');
    cancellation.throwIfRequested();
    syntheticSecret = randomBytes(48).toString('base64url');
    await renderer.evaluate(`document.querySelector('[data-model-channel="deepseek-open-platform"] input').click()`);
    await fill(renderer, '#main-editorial-connection-name', 'J-03 主编辑连接', 'model-name');
    cancellation.throwIfRequested();
    await fill(renderer, '#main-editorial-credential', syntheticSecret, 'model-secret');
    cancellation.throwIfRequested();
    credentialMutationReached = true;
    await click(renderer, '保存并获取模型', 'model-save');
    await waitFor(renderer, `document.querySelector('[data-model-role="main-editorial"]')?.dataset.modelRoleStatus==='available' && document.querySelector('[data-credential-state="ready"]')`, 'model-saved');
    at('model-credential-saved');
    const readyConnection = await renderer.evaluate(`window.ai7.getModelServiceSettings().then((settings)=>settings.roles.find((role)=>role.roleId==='main-editorial')?.connection)`);
    requireJourney(UUID_PATTERN.test(readyConnection?.credentialReference) && readyConnection?.credentialOperationState === 'ready', 'model-ready-reference');
    credentialReferenceForCleanup = readyConnection.credentialReference;
    cancellation.throwIfRequested();
    await click(renderer, '移除密钥', 'model-remove');
    await waitFor(renderer, `document.querySelector('[data-model-role="main-editorial"]')?.dataset.modelRoleStatus==='setup-required' && document.querySelector('[data-credential-state="missing"]')`, 'model-removed');
    at('model-credential-removed');
    const missingConnection = await renderer.evaluate(`window.ai7.getModelServiceSettings().then((settings)=>settings.roles.find((role)=>role.roleId==='main-editorial')?.connection)`);
    requireJourney(missingConnection?.credentialReference === readyConnection.credentialReference && missingConnection?.credentialOperationState === 'missing', 'model-missing-stable-reference');
    credentialRemoved = true;
    cancellation.throwIfRequested();
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'model-back');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'model-back-library');
    cancellation.throwIfRequested();
    await runSettingsPages(renderer, cancellation);
    const crossBookId = await createEmptyBook(renderer, cancellation);
    at('editorial-book-switcher');
    await assertRenderer(renderer, `(() => { const pin=document.querySelector('[data-nav-pin="${imported.bookId}"]'); if(!pin)return false; pin.focus(); return getComputedStyle(pin).opacity==='1'; })()`, 'book-row-pin-on-focus');
    await clickSelector(renderer, `[data-nav-pin="${imported.bookId}"]`, 'book-row-pin');
    await waitFor(renderer, `document.querySelector('[data-nav-books="pinned"] [data-nav-pin="${imported.bookId}"]')`, 'book-row-pinned');
    await assertRenderer(renderer, `!document.querySelector('[data-shell-book-switcher]')`, 'book-switcher-removed');
    await pointerClick(renderer, waitFor, `[data-nav-book="${crossBookId}"]`, 'book-row-open');
    await waitFor(renderer, `document.querySelector('.book-overview')?.dataset.bookId===${JSON.stringify(crossBookId)}`, 'book-row-route');
    // #1521: the open Book is the heading of its groups and has no row of its own.
    await assertRenderer(renderer, `(() => { const group=document.querySelector('#app-sidebar .sidebar-book'); return group?.hidden===false && group.dataset.bookId===${JSON.stringify(crossBookId)} && group.querySelector('.sidebar-current-book')?.textContent===document.querySelector('#context-title')?.textContent && !document.querySelector('[data-nav-book=${JSON.stringify(crossBookId)}], [data-nav-book][aria-current]'); })()`, 'book-row-current');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'book-row-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'book-row-library-route');

    cancellation.throwIfRequested();
    await assertRenderer(renderer, `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(imported.bookId)}]'); if(!(button instanceof HTMLButtonElement))return false; button.click(); return true; })()`, 'book-reopen');
    // Synchronized delta with Issue #405: the Book route enters the manuscript now (V2-UX-RET-002),
    // and 工作概览 is reached back through the manuscript's 资料与记录 group (V2-UX-IA-012).
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(imported.bookId)}]')`, 'book-reopened-manuscript');
    await assertShellFrame(renderer, 'shell-frame-manuscript');
    await rightColumnGeometry(renderer, requireJourney, waitFor);
    await assertCardFrames(renderer);
    for (const section of ['overview', 'analysis', 'review', 'evaluation', 'deliverables']) {
      await sidebarNavigate(renderer, SIDEBAR.section(section), `shell-frame-open-${section}`);
      await waitFor(renderer, `document.querySelector('[data-screen="book-${section}"]')`, `shell-frame-ready-${section}`);
      await assertShellFrame(renderer, `shell-frame-${section}`);
    }
    await sidebarNavigate(renderer, SIDEBAR.destination('knowledge'), 'shell-frame-open-knowledge');
    await waitFor(renderer, `document.querySelector('[data-screen="knowledge-base"]')`, 'shell-frame-ready-knowledge');
    await assertShellFrame(renderer, 'shell-frame-knowledge');
    await assertRenderer(renderer, `document.querySelector('#context-title').dataset.contextBook==='false'`, 'shell-global-header-no-book');
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'shell-frame-back-manuscript');
    await waitFor(renderer, `document.querySelector('.editor-window')`, 'shell-frame-back-ready');
    at('sidebar-settings-pinned');
    await checkSettingsPinned(renderer);
    at('sidebar-long-book-list');
    await checkLongBookList(renderer);
    at('sidebar-current-book-pin');
    await checkCurrentBookPin(renderer);
    at('editorial-disclosure-motion');
    // A closed native disclosure may hide its content by content-visibility rather than display, so ask checkVisibility().
    const closedDisclosure = await renderer.evaluate(`(() => { const details=document.querySelector('[data-editor-technical-disclosure="journal"]'); const journal=details?.querySelector('[data-editor-technical]'); const summary=document.querySelector('[data-technical-collection] > summary') ?? details?.querySelector('summary'); summary?.focus(); return { details: details instanceof HTMLDetailsElement, outsideToolbar: details?.closest('.editor-toolbar')===null, closed: (details?.open===false || details?.hidden===true), journal: (journal?.textContent ?? '').startsWith('修订日志序号 ') && Number.isSafeInteger(Number(journal.textContent.slice(7))), journalHidden: journal?.checkVisibility()===false, summary: ['查看技术详情','记录信息'].includes(summary?.textContent), summaryFocused: summary!==undefined && document.activeElement===summary, singletonNotice: document.querySelectorAll('[data-toast]').length===1 }; })()`);
    requireJourney(Object.values(closedDisclosure ?? { missing: false }).every(Boolean), 'journal-disclosure-closed', closedDisclosure);
    await pressKey(renderer, ENTER_KEY);
    await waitFor(renderer, `(() => { const details=document.querySelector('[data-editor-technical-disclosure="journal"]'); return details.open && details.querySelector('[data-editor-technical]').checkVisibility(); })()`, 'journal-disclosure-keyboard-open');
    await pressKey(renderer, ENTER_KEY);
    await waitFor(renderer, `document.querySelector('[data-editor-technical]')?.checkVisibility()===false`, 'journal-disclosure-keyboard-close');
    // A real width changes between endpoints; do not confuse a transition declaration with visible motion.
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await checkSidebarPrototype(renderer);
    await assertRenderer(renderer, `(async () => { const sidebar=document.querySelector('#app-sidebar'); const toggle=document.querySelector('#sidebar-toggle'); if(!toggle)return false; const before=sidebar.getBoundingClientRect().width; const mode=document.documentElement.dataset.sidebar; toggle.click(); const deadline=Date.now()+3000; while(document.documentElement.dataset.sidebar===mode && Date.now()<deadline)await new Promise((r)=>setTimeout(r,5)); const samples=[]; for(let i=0;i<24;i++){ await new Promise(requestAnimationFrame); samples.push(sidebar.getBoundingClientRect().width); } const after=sidebar.getBoundingClientRect().width; return Math.abs(before-after)>50 && samples.some((middle)=>middle>Math.min(before,after)+1 && middle<Math.max(before,after)-1); })()`, 'sidebar-visible-transition');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await assertRenderer(renderer, `getComputedStyle(document.querySelector('#app-sidebar')).transitionDuration.split(',').every((v)=>parseFloat(v)===0)`, 'sidebar-reduced-motion');
    await renderer.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 800, deviceScaleFactor: 2, mobile: false });
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
    await assertRenderer(renderer, `(() => { const row=document.querySelector('[data-nav-book]'), editor=document.querySelector('.editor-window'); return row?.getClientRects().length>0 && document.documentElement.dataset.sidebar==='icons' && editor.clientHeight>120 && editor.scrollWidth<=editor.clientWidth+2; })()`, 'book-row-zoom-forced-colors');
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await renderer.send('Emulation.clearDeviceMetricsOverride');
    await renderer.send('Emulation.setEmulatedMedia', { features: [] });
    // Restore the expanded preference before the pre-existing Journey proceeds.
    await assertRenderer(renderer, `(() => { if(document.documentElement.dataset.sidebar==='icons')document.querySelector('#sidebar-toggle').click(); return true; })()`, 'sidebar-restore-expanded');
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'book-reopened-to-overview');
    await waitFor(renderer, `document.querySelector('.book-overview[data-book-id=${JSON.stringify(imported.bookId)}]')`, 'book-reopened');

    at('acknowledged-edit');
    cancellation.throwIfRequested();
    await saveEditorSuffix(renderer, '，J-03 授权前已确认编辑', 1, cancellation);
    cancellation.throwIfRequested();
    await waitFor(renderer, `document.querySelector('.task-authorization-card[data-task-authorization-state="available"]')`, 'task-available');

    at('j14-ime-focus');
    await assertRenderer(renderer, `(async()=>{ const input=document.querySelector('#j03-task-goal'); const card=document.querySelector('.task-authorization-card'); if(!(input instanceof HTMLInputElement)||!card)return false; const before=card.dataset.taskAuthorizationState; input.focus(); input.dispatchEvent(new CompositionEvent('compositionstart',{data:'分析',bubbles:true})); const enter=new KeyboardEvent('keydown',{key:'Enter',code:'Enter',isComposing:true,bubbles:true,cancelable:true}); input.dispatchEvent(enter); input.dispatchEvent(new CompositionEvent('compositionend',{data:'分析',bubbles:true})); await new Promise((resolve)=>setTimeout(resolve,75)); return document.activeElement===input && input.value===${JSON.stringify(TASK_GOAL)} && card.dataset.taskAuthorizationState===before && !document.querySelector('[data-service-job-id]'); })()`, 'ime-enter-no-submit');
    await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab' });
    await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab' });
    await assertRenderer(renderer, `document.activeElement?.dataset.taskAuthorizationAction==='prepare' && document.activeElement.matches(':focus-visible')`, 'keyboard-focus-prepare');

    at('j14-reflow-forced-colors');
    await renderer.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 800, deviceScaleFactor: 2, mobile: false });
    // The sidebar shows icons only at this width, every row keeping its name (Issue #934; §0.3).
    await waitFor(renderer, SIDEBAR_ICONS_ONLY, 'sidebar-icons-only', 10_000);
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    await assertRenderer(renderer, `document.documentElement.scrollWidth<=document.documentElement.clientWidth+2 && getComputedStyle(document.querySelector('.task-authorization-card')).overflowX!=='scroll'`, 'zoom-reflow');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    await assertRenderer(renderer, `matchMedia('(forced-colors: active)').matches && getComputedStyle(document.querySelector('.task-authorization-card')).boxShadow==='none' && getComputedStyle(document.querySelector('.task-authorization-status')).borderStyle!=='none'`, 'forced-colors');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'none' }] });
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await renderer.send('Emulation.clearDeviceMetricsOverride');

    at('plan-prepared');
    cancellation.throwIfRequested();
    await click(renderer, '准备任务', 'prepare-click');
    await waitFor(renderer, `document.querySelector('.task-authorization-card')?.dataset.taskAuthorizationState==='prepared'`, 'prepared', 120_000);
    cancellation.throwIfRequested();
    const prepared = await renderer.evaluate(`window.ai7.inspectTaskAuthorization()`);
    requireJourney(prepared?.state === 'prepared' && prepared.taskIntent?.goal === TASK_GOAL &&
      prepared.checkpoint?.revisionLabel === 'r2' && prepared.checkpoint?.createdForDirtyJournal === true &&
      prepared.checkpoint?.journalSequence === 1 && prepared.checkpoint?.purpose === 'Task Input / 任务输入' &&
      DIGEST_PATTERN.test(prepared.checkpoint?.revisionDigest) && prepared.manuscriptPin?.revisionId === prepared.checkpoint.revisionId &&
      prepared.manuscriptPin?.revisionDigest === prepared.checkpoint.revisionDigest &&
      prepared.manuscriptPin?.sourceVersionId === imported.sourceVersionId && prepared.manuscriptPin?.sourceDigest === SAMPLE1_SHA256 &&
      prepared.runSourceScope?.bookId === imported.bookId && prepared.runSourceScope?.manuscriptId === prepared.manuscriptPin.manuscriptId &&
      prepared.runSourceScope?.taskInputRevision?.revisionId === prepared.checkpoint.revisionId &&
      prepared.runSourceScope?.taskInputRevision?.revisionDigest === prepared.checkpoint.revisionDigest &&
      JSON.stringify(prepared.runSourceScope?.readableScopeKinds) === JSON.stringify(['current-book-primary-manuscript-revision']) &&
      prepared.runSourceScope?.sourceVersionEvidence?.sourceVersionId === imported.sourceVersionId && prepared.runSourceScope?.sourceVersionEvidence?.readable === false &&
      prepared.artifactPin?.nativeCarrierSha256 === NATIVE_CARRIER_DIGEST &&
      prepared.artifactPin?.sidecarRevision === 2 && prepared.artifactPin?.sidecarSha256 === SIDECAR_REVISION_2_DIGEST &&
      prepared.providerResolutionPlan?.role === 'Main Editorial Role' && prepared.providerResolutionPlan?.capabilities?.length === 0 &&
      prepared.providerResolutionPlan?.providerId === 'deepseek-open-platform' && prepared.providerResolutionPlan?.modelId === 'deepseek-v4-pro' &&
      prepared.providerResolutionPlan?.adapterRevision === 1 && prepared.providerResolutionPlan?.configurationRevision === 1 &&
      prepared.providerResolutionPlan?.approvedFallbackChain?.length === 0 && prepared.providerResolutionPlan?.credentialReference === readyConnection.credentialReference &&
      prepared.providerResolutionPlan?.credentialReadiness === 'missing' && prepared.providerResolutionPlan?.outboundDataCategory === 'public-or-synthetic' &&
      prepared.providerResolutionPlan?.runBudgetCeiling === 'unset' && prepared.providerResolutionPlan?.providerProcessing?.decision === 'deny' &&
      prepared.providerResolutionPlan?.providerProcessing?.authorizedLiveTransmissionCount === 0 &&
      prepared.executionPlan?.effects?.length === 0 && prepared.planEnvelope?.dispatchAllowed === false &&
      prepared.planEnvelope?.providerStatus === 'denied' && DIGEST_PATTERN.test(prepared.planEnvelope?.digest) &&
      prepared.actions?.canAuthorize === true && prepared.authorization === null && prepared.runRecord === null,
    'prepared-exact-envelope');
    // Synchronized delta with Issue #418 (S72 D4): the card keeps one line naming the plan and the way to
    // it; the plan itself — every identity the card's preview used to show included — opens in the Task
    // Drawer, where the stages below read it. Synchronized delta with Issue #420 (S74a A5): the recording
    // action left the card for the drawer's authorization bar, so the card's one action is 查看计划并开始.
    await assertRenderer(renderer, `(() => { const card=document.querySelector('.task-authorization-card'); const open=card?.querySelector('[data-task-authorization-action="view-plan"]'); return card?.querySelector('.task-plan-summary-line')?.textContent==='计划：固定任务 · 全书 · 任务输入修订版 r2 · 不发送任何内容' && open instanceof HTMLButtonElement && !open.disabled && open.textContent==='查看计划并开始' && open.dataset.taskPlanOpen==='fixed-task' && open.getAttribute('aria-controls')==='task-drawer' && !card.querySelector('dl.task-authorization-facts, .task-authorization-non-effects') && !card.textContent.includes('空（无）') && !card.querySelector('[data-task-authorization-action="authorize-no-dispatch"]') && Array.from(card.querySelectorAll('button')).every((button)=>button.dataset.taskAuthorizationAction==='view-plan') && ${AUTHORIZE_LABELED_BUTTONS}===0; })()`, 'prepared-preview');

    at('drawer-plan-compact');
    // Preparing opened the plan it froze beside the card, in 精简, with focus on the drawer's title.
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanState==='ready' && document.activeElement?.id==='task-drawer-title'`, 'drawer-opened-on-prepare');
    await assertShellFrame(renderer, 'shell-frame-task-plan');
    const compact = await readDrawer(renderer);
    const selectedCount = /^已选 ([\d,]+) 字$/u.exec(compact?.chips?.selected ?? '')?.[1];
    requireJourney(compact?.hidden === false && compact.open === 'open' && compact.shell === 'open' && compact.kind === 'fixed-task' &&
      compact.ref === prepared.taskIntent.taskIntentId && compact.version === null && compact.mode === 'compact' && compact.stored === null &&
      compact.title === '任务计划' && compact.pill === '尚未开始' && compact.pillShape === 'ring' && compact.sentence === TASK_GOAL &&
      selectedCount !== undefined &&
      JSON.stringify(compact.chips) === JSON.stringify({ book: 'J-03 sample1 任务授权', position: '全书', selected: `已选 ${selectedCount} 字`, revision: '任务输入修订版 r2', procedure: '工序「固定任务」' }) &&
      compact.saved === '已为任务保存修订版 r2，之后的编辑不影响这项任务。' && compact.drift === null &&
      JSON.stringify(compact.rows) === JSON.stringify({
        处理: '只处理任务卡所列范围，不参考其他材料。',
        发送: '不发送，无模型用量。',
        预计: '只记录这次运行，不调用模型。',
        会得到: '一条运行记录（不派发）。',
        不会: '不运行、改稿、导出发布、存里程碑、读书外内容。',
        中途: '只记录本次授权，无需中途参与。',
      }) &&
      compact.sections.length === 0 && Object.keys(compact.technical).length === 0 &&
      // Synchronized delta with Issue #423 (S77a): `← 任务` leads to the Book's 任务 panel.
      compact.controls.tasks?.text === '← 任务' && compact.controls.tasks.disabled === false &&
      compact.controls.edit?.text === '修改' && compact.controls.edit.disabled === true &&
      compact.controls['mode-compact']?.text === '精简' && compact.controls['mode-compact'].pressed === 'true' &&
      compact.controls['mode-full']?.text === '完整' && compact.controls['mode-full'].pressed === 'false' &&
      compact.controls['full-link']?.text === '完整计划（6 段）' && compact.controls.close?.text === '关闭' &&
      compact.footer === '计划说明，不是运行授权', 'drawer-compact-plan', compact);

    await assertRenderer(renderer, `(() => {
      const drawer=document.querySelector('#task-drawer'), head=drawer?.querySelector('.task-drawer-head');
      const rows=Array.from(drawer.querySelectorAll('[data-task-plan-row]'));
      return head?.children.length===3 && head.children[0].contains(drawer.querySelector('h2')) && head.children[0].contains(drawer.querySelector('.task-drawer-pill')) &&
        head.children[1].classList.contains('task-drawer-modes') && head.children[2].getAttribute('aria-label')==='关闭' && head.children[2].textContent==='' &&
        rows.length===6 && rows.every(row=>[...row.textContent].length<=36 && (row.textContent.match(/[。！？]/gu)??[]).length===1) &&
        [...drawer.querySelector('.task-bar-summary').textContent].length<=40;
    })()`, 'drawer-prototype-density');

    at('drawer-bar-record-only');
    // Issue #420 (S74a): the footer is the authorization bar. It sums the plan up in one line, states what
    // starting decides (AUTH-003), and offers 开始任务 — which here only records, and says so (ADR 0055) —
    // beside 返回修改, shown with its reason — a fixed task keeps no plan versions to edit (Issue #419) — and 保存草稿. The Book's credential is
    // `missing`, and this Task's route sends nothing, so the start needs none: it is offered all the same.
    requireJourney(missingConnection?.credentialOperationState === 'missing' && compact.bar !== null &&
      compact.bar.state === 'record-only' && compact.bar.start === 'record-only' &&
      compact.bar.summary === '产出一条运行记录（不派发），不修改稿件。' &&
      compact.bar.statement === '只是让 AI7 按这份计划做这一次；接受修改建议、批准受控动作、保存里程碑版本、设为发稿版本都仍由你另行决定' &&
      compact.bar.note === '此任务只记录运行，不会派发' && compact.bar.status === null && compact.bar.refusal === null &&
      JSON.stringify(compact.bar.actions) === JSON.stringify([
        { name: 'start', text: '开始任务', disabled: false, reason: null },
        { name: 'revise', text: '返回修改', disabled: true, reason: '这类任务的计划不能在这里修改' },
        { name: 'save-draft', text: '保存草稿', disabled: false, reason: null },
      ]), 'drawer-bar-record-only', compact.bar);
    // LAYER-005: the start is on screen without scrolling, wherever the plan above it is scrolled to.
    await assertRenderer(renderer, `(async () => {
      const body=document.querySelector('#task-drawer .task-drawer-body');
      const start=document.querySelector('#task-drawer [data-task-drawer-control="start"]');
      if(!(body instanceof HTMLElement)||!(start instanceof HTMLButtonElement))return false;
      const inView=()=>{ const box=start.getBoundingClientRect(); return box.top>=0 && box.bottom<=innerHeight && box.width>0 && box.height>0; };
      const top=inView();
      body.scrollTop=body.scrollHeight;
      await new Promise((resolve)=>requestAnimationFrame(()=>resolve()));
      const bottom=inView();
      body.scrollTop=0;
      return top && bottom && !body.contains(start);
    })()`, 'drawer-bar-reachable-without-scrolling');

    at('drawer-plan-full');
    // 完整: the six sections, PLAN-012's two columns, and every identity the card's preview used to show,
    // each exactly as the prepared plan froze it, one step away in 查看技术详情 (LAYER-001, LAYER-007).
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="full-link"]', 'drawer-full-link');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskDrawerMode==='full' && document.activeElement?.dataset.taskDrawerControl==='mode-full'`, 'drawer-full-mode');
    const full = await readDrawer(renderer);
    requireJourney(full?.stored === 'full' && full.controls['mode-full']?.pressed === 'true' && full.controls['mode-compact']?.pressed === 'false' &&
      JSON.stringify(full.sections) === JSON.stringify(['1要做什么 · 会得到什么', '2处理哪些内容 · 参考什么', '3怎么做', '4你会参与的地方', '5预计与限制', '6会得到 / 不会做']) &&
      full.terms['做什么'] === TASK_GOAL && full.terms['要处理'] === `《J-03 sample1 任务授权》全书 · ${selectedCount} 字 · 任务输入修订版 r2` && full.terms['允许参考'] === '不参考其他材料' &&
      full.terms['可能发送'] === '不发送任何内容' && full.terms['不会读'] === '其他图书；来源材料（来源版本仅作血缘证据，不属于可读范围）' &&
      JSON.stringify(full.steps) === JSON.stringify(['准备任务输入 → 任务输入修订版 r2', '记录运行（不派发） → 运行记录']) &&
      JSON.stringify(full.participation) === JSON.stringify(['预计无需中途参与']) &&
      full.terms['模型角色'] === '主编辑角色' && full.terms['提供方'] === 'DeepSeek 开放平台' &&
      full.terms['提供方状态'] === '远程模型服务被拒绝（development-ci · v1：0 次实时传输）；这项任务只记录，不派发' &&
      full.terms['会发送'] === '本环境不连接模型服务，不会发送任何内容' && full.terms['发送内容类别'] === '公开或合成材料' &&
      full.terms['用量上限'] === '不发送，没有模型用量' && full.terms['所需时间'] === '暂无可靠估计' &&
      full.terms['预算上限'] === '未设置任务预算上限' && full.terms['账户限额'] === '未知 · 提供方未返回' &&
      JSON.stringify(full.outcomes) === JSON.stringify(['一条运行记录：只记录这次运行授权，不派发，不产出重点清单']) &&
      // 不会做 shows on the technical layer this Journey runs with (Issue #1413 cluster 4 hides it in ordinary mode).
      JSON.stringify(full.notDo) === JSON.stringify(['不会开始运行（只记录）', '不会直接修改稿件', '不导出或发布', '不存里程碑版本', '不读这本书以外的内容']) &&
      JSON.stringify(full.columns) === JSON.stringify(['运行中 AI7 可以自己调整', '这些一变就先停下来问你']) &&
      JSON.stringify(full.adaptable) === JSON.stringify(['无']) &&
      JSON.stringify(full.askFirst) === JSON.stringify(['固定要做的事、处理范围、参考范围与所用工序', '固定模型服务、发送内容类别、预算上限', '固定结果类型、受控动作']) &&
      full.controls['default-rule']?.text === '设为快速开始默认' && full.controls['default-rule'].disabled === true &&
      ['查看技术详情', '记录信息'].includes(full.controls.technical?.text) && full.footer === '计划说明，不是运行授权', 'drawer-full-plan', full);
    const technical = full.technical;
    requireJourney(technical['task-intent'] === prepared.taskIntent.taskIntentId &&
      technical['task-input-revision'] === `r2 · ${prepared.checkpoint.revisionId} · ${prepared.checkpoint.revisionDigest}` &&
      technical['readable-scope'] === `仅图书 ${imported.bookId} · 主稿件 ${prepared.manuscriptPin.manuscriptId} · 任务输入修订版 ${prepared.checkpoint.revisionId} · ${prepared.checkpoint.revisionDigest}` &&
      technical['source-evidence'] === `${imported.sourceVersionId} · 仅血缘证据，不属于可读范围` && technical['source-digest'] === SAMPLE1_SHA256 &&
      technical['native-artifact']?.endsWith(` · ${NATIVE_CARRIER_DIGEST}`) && technical['authority-sidecar']?.endsWith(` · Revision 2 · ${SIDECAR_REVISION_2_DIGEST}`) &&
      technical['provider-binding'] === `${prepared.providerResolutionPlan.providerId} · ${prepared.providerResolutionPlan.modelId} · adapter r${prepared.providerResolutionPlan.adapterRevision} · config r${prepared.providerResolutionPlan.configurationRevision}` &&
      technical.capabilities === '未声明' && technical['fallback-chain'] === '未声明' && technical.effects === '未声明' &&
      technical['credential-reference'] === readyConnection.credentialReference && technical['credential-readiness'] === 'readiness missing' &&
      technical['outbound-category'] === 'public-or-synthetic' && technical['run-budget-ceiling'] === 'unset' &&
      technical['provider-processing'] === 'development-ci · v1 · 拒绝 · 0 次实时传输' && technical['plan-envelope'] === prepared.planEnvelope.digest &&
      technical['not-do'] === prepared.namedNonEffects.join('；') && technical.authorization === undefined && technical['run-record'] === undefined,
    'drawer-technical-identities', technical);

    at('drawer-keyboard');
    // Esc closes the drawer from inside it and focus returns to the 查看计划 that raised it; Enter there
    // opens it again, in the mode the editor chose, with focus on its title.
    await pressKey(renderer, ESCAPE_KEY);
    await waitFor(renderer, `document.querySelector('#task-drawer')?.hidden===true && document.body.dataset.taskDrawer==='closed' && document.activeElement?.dataset.taskAuthorizationAction==='view-plan'`, 'drawer-escape-returns-focus');
    await pressKey(renderer, ENTER_KEY);
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanState==='ready' && document.querySelector('#task-drawer')?.dataset.taskDrawerMode==='full' && document.activeElement?.id==='task-drawer-title'`, 'drawer-enter-reopens');
    // Tab reaches the two modes (the disabled ← 任务 is passed over), Enter switches them, and 关闭 is next.
    await pressKey(renderer, TAB_KEY);
    await assertRenderer(renderer, `document.activeElement?.dataset.taskDrawerControl==='mode-compact' && document.activeElement.matches(':focus-visible')`, 'drawer-tab-compact');
    await pressKey(renderer, ENTER_KEY);
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskDrawerMode==='compact' && document.querySelectorAll('#task-drawer [data-task-plan-row]').length===6 && document.activeElement?.dataset.taskDrawerControl==='mode-compact' && document.activeElement.getAttribute('aria-pressed')==='true'`, 'drawer-enter-compact');
    await pressKey(renderer, TAB_KEY);
    await assertRenderer(renderer, `document.activeElement?.dataset.taskDrawerControl==='mode-full'`, 'drawer-tab-full');
    await pressKey(renderer, ENTER_KEY);
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskDrawerMode==='full' && document.querySelectorAll('#task-drawer [data-task-plan-section]').length===6 && document.activeElement?.getAttribute('aria-pressed')==='true'`, 'drawer-enter-full');
    await pressKey(renderer, TAB_KEY);
    await assertRenderer(renderer, `document.activeElement?.dataset.taskDrawerControl==='close'`, 'drawer-tab-close');
    await pressKey(renderer, ENTER_KEY);
    await waitFor(renderer, `document.querySelector('#task-drawer')?.hidden===true && document.activeElement?.dataset.taskAuthorizationAction==='view-plan'`, 'drawer-close-returns-focus');
    await pressKey(renderer, ENTER_KEY);
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanState==='ready' && document.activeElement?.id==='task-drawer-title'`, 'drawer-reopened');

    at('drawer-push-overlay');
    // At 1120 px and wider the page makes room for the drawer, which is a column beside it; below, the
    // drawer lies over the page and the page keeps its width (editor-surfaces §0.3).
    await renderer.send('Emulation.setDeviceMetricsOverride', { width: 1180, height: 820, deviceScaleFactor: 1, mobile: false });
    await waitFor(renderer, `(() => { const drawer=document.querySelector('#task-drawer'); const page=document.querySelector('#screen'); const status=document.querySelector('#persistence-status'); if(!(drawer instanceof HTMLElement)||drawer.hidden||!page||!status)return false; const box=drawer.getBoundingClientRect(); const viewport=document.documentElement; return innerWidth===1180 && Math.abs(box.width-500)<=1 && Math.abs(box.right-viewport.clientWidth)<=1 && box.top<=0.5 && box.bottom>=viewport.clientHeight-0.5 && Math.abs(parseFloat(getComputedStyle(document.body).paddingRight)-box.width)<=1 && page.getBoundingClientRect().right<=box.left+0.5 && document.querySelectorAll('[data-toast]').length<=1; })()`, 'drawer-push-column');
    await renderer.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 820, deviceScaleFactor: 1, mobile: false });
    await waitFor(renderer, `(() => { const drawer=document.querySelector('#task-drawer'); const page=document.querySelector('#screen'); if(!(drawer instanceof HTMLElement)||drawer.hidden||!page)return false; const box=drawer.getBoundingClientRect(); return innerWidth===1000 && getComputedStyle(document.body).paddingRight==='0px' && getComputedStyle(drawer).position==='fixed' && page.getBoundingClientRect().right>box.left+100 && box.width<=document.documentElement.clientWidth; })()`, 'drawer-overlay-below-1120');
    await renderer.send('Emulation.clearDeviceMetricsOverride');

    at('drawer-reflow-forced-colors');
    // At 200% the drawer's header, content and every exact identity wrap inside it: nothing scrolls
    // sideways. Without colour, the drawer keeps its edge, the pill its outline and the chosen mode its own.
    await renderer.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 800, deviceScaleFactor: 2, mobile: false });
    // The sidebar shows icons only at this width, every row keeping its name (Issue #934; §0.3).
    await waitFor(renderer, SIDEBAR_ICONS_ONLY, 'sidebar-icons-only', 10_000);
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    await assertRenderer(renderer, `(() => { const details=document.querySelector('details.task-plan-technical'); if(!(details instanceof HTMLDetailsElement))return false; details.open=true; const page=document.querySelector('[data-technical-collection]'); if(page)page.open=true; return true; })()`, 'drawer-technical-open');
    // Synchronized delta with Issue #420 (S74a): the authorization bar wraps inside the footer too.
    await waitFor(renderer, `(() => { const drawer=document.querySelector('#task-drawer'); const body=drawer?.querySelector('.task-drawer-body'); const head=drawer?.querySelector('.task-drawer-head'); const foot=drawer?.querySelector('.task-drawer-foot'); if(!(drawer instanceof HTMLElement)||drawer.hidden||!body||!head||!(foot instanceof HTMLElement)||!foot.querySelector('[data-task-drawer-control="start"]'))return false; const viewport=document.documentElement; return viewport.scrollWidth<=viewport.clientWidth+2 && body.scrollWidth<=body.clientWidth+2 && head.scrollWidth<=head.clientWidth+2 && foot.scrollWidth<=foot.clientWidth+2 && drawer.getBoundingClientRect().width<=viewport.clientWidth && getComputedStyle(document.body).paddingRight==='0px'; })()`, 'drawer-zoom-reflow');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    await assertRenderer(renderer, `(() => { const drawer=document.querySelector('#task-drawer'); const pill=drawer?.querySelector('.task-drawer-pill'); const chosen=drawer?.querySelector('[data-task-drawer-mode][aria-pressed="true"]'); const foot=drawer?.querySelector('.task-drawer-foot'); return matchMedia('(forced-colors: active)').matches && drawer instanceof HTMLElement && getComputedStyle(drawer).boxShadow==='none' && getComputedStyle(drawer).borderLeftStyle!=='none' && pill instanceof HTMLElement && getComputedStyle(pill).borderStyle!=='none' && chosen instanceof HTMLElement && getComputedStyle(chosen).outlineStyle!=='none' && foot instanceof HTMLElement && getComputedStyle(foot).borderTopStyle!=='none'; })()`, 'drawer-forced-colors');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'none' }] });
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await renderer.send('Emulation.clearDeviceMetricsOverride');

    at('drawer-one-slot-with-navigation');
    // The drawer stays beside the manuscript of the same Book (D3); 导航 opening takes the one side slot
    // and closes it (IA). The manuscript's 任务 entry waits for the 任务 panel (S77).
    cancellation.throwIfRequested();
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'drawer-manuscript-open');
    await waitFor(renderer, `document.querySelector('[data-screen="editor"] [data-testid="manuscript-editor"]') && document.querySelector('#task-drawer')?.dataset.taskDrawer==='open' && document.querySelector('#task-drawer')?.dataset.taskPlanKind==='fixed-task' && document.querySelector('#task-drawer')?.dataset.taskPlanState==='ready' && document.querySelector('#manuscript-navigation-panel')?.hidden===true`, 'drawer-beside-manuscript');
    await clickSelector(renderer, '[data-edge-entry="navigation"]', 'drawer-navigation-open');
    await waitFor(renderer, `document.querySelector('#manuscript-navigation-panel')?.hidden===false && document.querySelector('#task-drawer')?.hidden===true && document.body.dataset.taskDrawer==='closed'`, 'drawer-one-slot');
    // Synchronized delta with Issue #423 (S77a): the 任务 entry opens the Book's 任务 panel in the same slot, which closes
    // 导航, and pressed again closes it.
    await clickSelector(renderer, '[data-edge-entry="tasks"]', 'drawer-tasks-entry-open');
    await waitFor(renderer, `(() => { const drawer = document.querySelector('#task-drawer'); return drawer?.hidden === false && drawer.dataset.taskDrawerView === 'panel' && drawer.querySelector('.task-panel')?.dataset.taskPanel === 'ready' && document.querySelector('#manuscript-navigation-panel')?.hidden === true; })()`, 'drawer-tasks-panel-one-slot');
    await clickSelector(renderer, '[data-edge-entry="tasks"]', 'drawer-tasks-entry-close');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.hidden === true && document.body.dataset.taskDrawer === 'closed'`, 'drawer-tasks-panel-closed');
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'drawer-manuscript-return');
    await waitFor(renderer, `document.querySelector('.task-authorization-card')?.dataset.taskAuthorizationState==='prepared' && document.querySelector('#task-drawer')?.hidden===true`, 'drawer-manuscript-returned');

    at('cross-book-route-guard');
    const crossBookPreparation = await repeatPreparationWithForeignBook(renderer, crossBookId, cancellation);
    requireJourney(crossBookPreparation?.state === 'completed' && crossBookPreparation.result?.bookId === imported.bookId &&
      crossBookPreparation.result?.checkpoint?.revisionId === prepared.checkpoint.revisionId &&
      crossBookPreparation.result?.planEnvelope?.digest === prepared.planEnvelope.digest,
    'prepare-sender-owned-book-route-idempotent');
    await assertRenderer(renderer, `document.querySelector('.book-overview')?.dataset.bookId===${JSON.stringify(imported.bookId)} && document.querySelector('.task-authorization-card')?.dataset.taskAuthorizationState==='prepared'`, 'prepare-route-remained-current-book');

    at('drawer-save-draft');
    cancellation.throwIfRequested();
    // Issue #420 (S74a): 保存草稿 closes the drawer and records nothing — the prepared plan already is a
    // durable record — and focus goes back to the card's 查看计划并开始.
    await clickSelector(renderer, '[data-task-plan-open="fixed-task"]', 'save-draft-drawer-open');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanState==='ready' && document.querySelector('#task-drawer')?.dataset.taskPlanStart==='record-only'`, 'save-draft-drawer-ready');
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="save-draft"]', 'save-draft-click');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.hidden===true && document.body.dataset.taskDrawer==='closed' && document.querySelector('#persistence-status')?.textContent==='计划已保存，可稍后开始' && document.activeElement?.dataset.taskAuthorizationAction==='view-plan'`, 'save-draft-closed');
    const afterDraft = await renderer.evaluate(`window.ai7.inspectTaskAuthorization()`);
    requireJourney(afterDraft?.state === 'prepared' && afterDraft.authorization === null && afterDraft.runRecord === null &&
      afterDraft.taskIntent?.taskIntentId === prepared.taskIntent.taskIntentId && afterDraft.planEnvelope?.digest === prepared.planEnvelope.digest,
    'save-draft-records-nothing', { state: afterDraft?.state, authorization: afterDraft?.authorization, runRecord: afterDraft?.runRecord });

    at('authorization-recorded');
    cancellation.throwIfRequested();
    // Synchronized delta with Issue #420 (S74a A2): the recording is the drawer bar's 开始任务 now — one
    // activation and no second confirmation (AUTH-004) — and the card beside the drawer shows the record.
    await clickSelector(renderer, '[data-task-plan-open="fixed-task"]', 'authorize-drawer-open');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanState==='ready' && document.querySelector('#task-drawer')?.dataset.taskDrawerMode==='full' && document.querySelector('#task-drawer')?.dataset.taskPlanStart==='record-only'`, 'authorize-drawer-ready');
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="start"]', 'authorize-click');
    await waitFor(renderer, `document.querySelector('[data-task-authorization-terminal="recorded-not-dispatched"]')?.textContent==='已记录授权 · 未派发'`, 'authorized');
    const authorized = await renderer.evaluate(`window.ai7.inspectTaskAuthorization()`);
    requireJourney(authorized?.state === 'authorized' && UUID_PATTERN.test(authorized.authorization?.authorizationId) &&
      authorized.authorization?.origin === 'standard-direct' && authorized.authorization?.planEnvelopeDigest === prepared.planEnvelope.digest &&
      UUID_PATTERN.test(authorized.runRecord?.runRecordId) && authorized.runRecord?.state === 'recorded-not-dispatched' &&
      authorized.runRecord?.dispatched === false && authorized.runRecord?.terminalLabel === '已记录授权 · 未派发' &&
      authorized.actions?.canPrepare === false && authorized.actions?.canAuthorize === false &&
      authorized.namedNonEffects?.length === 6, 'authorized-terminal');
    const repeatedAuthorization = await renderer.evaluate(`window.ai7.authorizeTaskAuthorization({taskIntentId:${JSON.stringify(authorized.taskIntent.taskIntentId)},planEnvelopeDigest:${JSON.stringify(authorized.planEnvelope.digest)},bookId:${JSON.stringify(crossBookId)}})`);
    requireJourney(repeatedAuthorization?.authorization?.authorizationId === authorized.authorization.authorizationId && repeatedAuthorization?.runRecord?.runRecordId === authorized.runRecord.runRecordId, 'authorization-idempotent');
    cancellation.throwIfRequested();

    at('drawer-authorization-refresh');
    // The drawer reads the plan again once its bar recorded the authorization: it states the record, and
    // the bar is the record's state now (AUTH-007) — 已记录（不派发） and the way to the card that holds it,
    // with focus there — offering nothing that would record again.
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanState==='recorded' && document.querySelector('#task-drawer')?.dataset.taskPlanStart==='started'`, 'drawer-recorded');
    const recordedDrawer = await readDrawer(renderer);
    requireJourney(recordedDrawer?.ref === authorized.taskIntent.taskIntentId && recordedDrawer.pill === '已记录 · 未派发' && recordedDrawer.pillShape === 'dash' &&
      recordedDrawer.technical.authorization?.startsWith(`${authorized.authorization.authorizationId} · standard-direct · `) &&
      recordedDrawer.technical['run-record']?.startsWith(`${authorized.runRecord.runRecordId} · recorded-not-dispatched · `) &&
      recordedDrawer.technical['plan-envelope'] === authorized.planEnvelope.digest && recordedDrawer.footer === '计划说明，不是运行授权' &&
      recordedDrawer.bar?.state === 'started' && recordedDrawer.bar.status === '已记录（不派发）' && recordedDrawer.bar.statement === null &&
      recordedDrawer.bar.note === null && recordedDrawer.bar.summary === '产出一条运行记录（不派发），不修改稿件。' &&
      JSON.stringify(recordedDrawer.bar.actions) === JSON.stringify([{ name: 'run-link', text: '查看运行记录', disabled: false, reason: null }]),
    'drawer-recorded-plan', recordedDrawer);
    await assertRenderer(renderer, `!document.querySelector('#task-drawer [data-task-authorization-action]') && Array.from(document.querySelectorAll('#task-drawer button')).filter((button)=>!button.disabled).map((button)=>button.dataset.taskDrawerControl).sort().join(',')==='close,mode-compact,mode-full,run-link,tasks' && document.activeElement?.dataset.taskDrawerControl==='run-link' && ${AUTHORIZE_LABELED_BUTTONS}===0`, 'drawer-records-nothing');

    at('drawer-run-link');
    // 查看运行记录 leads to the record's own surface — 工作概览's card — and the drawer stays beside it. The
    // page on screen is remembered first, so only the page the link opened, with its card read, counts.
    await assertRenderer(renderer, `(() => { const page=document.querySelector('.book-overview'); if(!(page instanceof HTMLElement))return false; globalThis.__j03PageBeforeRunLink=page; return true; })()`, 'run-link-page-before');
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="run-link"]', 'run-link-click');
    await waitFor(renderer, `(() => { const page=document.querySelector('[data-screen="book-overview"] .book-overview[data-book-id=${JSON.stringify(imported.bookId)}]'); return page instanceof HTMLElement && page!==globalThis.__j03PageBeforeRunLink && page.querySelector('[data-task-authorization-terminal="recorded-not-dispatched"]')?.textContent==='已记录授权 · 未派发' && page.querySelector('[data-task-authorization-action="inspect-foreground-boundary"]') instanceof HTMLButtonElement && document.querySelector('#task-drawer')?.dataset.taskDrawer==='open' && document.querySelector('#task-drawer')?.dataset.taskPlanStart==='started'; })()`, 'run-link-overview');
    await assertRenderer(renderer, `delete globalThis.__j03PageBeforeRunLink`, 'run-link-page-forget');

    at('foreground-boundary-check');
    await assertRenderer(renderer, `document.querySelector('[data-task-authorization-action="inspect-foreground-boundary"]')?.textContent==='核对前台执行边界（不派发）'`, 'foreground-boundary-action-visible');
    await click(renderer, '核对前台执行边界（不派发）', 'foreground-boundary-click');
    await waitFor(renderer, `document.querySelector('[data-foreground-execution-state="blocked-before-dispatch"]')?.textContent.includes('前台执行已拒绝 · 未启动')`, 'foreground-boundary-blocked');
    await assertRenderer(renderer, `(() => { const result=document.querySelector('[data-foreground-execution-state="blocked-before-dispatch"]'); return result?.textContent.includes('record-only-no-dispatch') && result.textContent.includes('development-ci · Provider Processing v1 · 0 次实时传输') && result.textContent.includes('生产或录制尝试必须创建新 Plan Envelope 并重新记录 Run Authorization'); })()`, 'foreground-boundary-visible-reasons');

    const blockedBoundary = await renderer.evaluate(`window.ai7.inspectForegroundExecutionBoundary({runRecordId:${JSON.stringify(authorized.runRecord.runRecordId)},bookId:${JSON.stringify(crossBookId)}})`);
    requireJourney(blockedBoundary?.state === 'blocked-before-dispatch' && blockedBoundary?.terminalLabel === '前台执行已拒绝 · 未启动' &&
      blockedBoundary?.bookId === imported.bookId && blockedBoundary?.taskIntentId === authorized.taskIntent.taskIntentId &&
      blockedBoundary?.planEnvelopeDigest === authorized.planEnvelope.digest && blockedBoundary?.authorizationId === authorized.authorization.authorizationId &&
      blockedBoundary?.runRecordId === authorized.runRecord.runRecordId && blockedBoundary?.runAuthority === 'record-only-no-dispatch' &&
      blockedBoundary?.launchPolicy?.integrityState === 'verified' && blockedBoundary?.launchPolicy?.operationalScope === 'development-ci' &&
      blockedBoundary?.launchPolicy?.activePolicySetVersion === 'no-policy-lock' &&
      blockedBoundary?.launchPolicy?.providerProcessing?.version === 'v1' && blockedBoundary?.launchPolicy?.providerProcessing?.decision === 'deny' &&
      blockedBoundary?.launchPolicy?.providerProcessing?.authorizedLiveTransmissionCount === 0 &&
      blockedBoundary?.launchPolicy?.providerProcessing?.liveTransmissionAllowed === false &&
      blockedBoundary.launchPolicy.providerProcessing.admittedRules?.length === 0 &&
      blockedBoundary.launchPolicy.providerProcessing.execution === undefined &&
      blockedBoundary.launchPolicy.providerProcessing.transport === undefined &&
      blockedBoundary.launchPolicy.providerProcessing.research === undefined &&
      blockedBoundary?.requiresNewPlanEnvelope === true && blockedBoundary?.requiresRenewedRunAuthorization === true &&
      JSON.stringify(blockedBoundary?.reasons) === JSON.stringify([
        '现有 Run 权限仅为 record-only-no-dispatch，不能派发。',
        '当前可信启动范围为 development-ci，Provider Processing v1 允许 0 次实时传输。',
        '生产或录制尝试必须创建新 Plan Envelope 并重新记录 Run Authorization。',
      ]), 'foreground-boundary-exact-denial');
    const afterBoundary = await renderer.evaluate(`window.ai7.inspectTaskAuthorization()`);
    requireJourney(JSON.stringify(afterBoundary) === JSON.stringify(authorized), 'foreground-boundary-read-only');
    cancellation.throwIfRequested();

    at('post-authorization-edit');
    await saveEditorSuffix(renderer, '，J-03 授权后继续编辑', 2, cancellation);
    await waitFor(renderer, `document.querySelector('.task-authorization-card')?.dataset.taskAuthorizationState==='authorized'`, 'post-edit-record');
    const afterEdit = await renderer.evaluate(`window.ai7.inspectTaskAuthorization()`);
    requireJourney(afterEdit?.checkpoint?.revisionId === authorized.checkpoint.revisionId &&
      afterEdit?.checkpoint?.revisionDigest === authorized.checkpoint.revisionDigest &&
      afterEdit?.authorization?.authorizationId === authorized.authorization.authorizationId &&
      afterEdit?.runRecord?.runRecordId === authorized.runRecord.runRecordId, 'post-edit-immutable');
    await assertRenderer(renderer, `document.querySelector('[data-task-authorization-action="inspect-foreground-boundary"]')?.textContent==='核对前台执行边界（不派发）'`, 'post-edit-foreground-boundary-visible');
    // TASK-039/040: the drawer stayed open across the manuscript and back, and the plan it reads still names
    // the revision saved for the Task; the later edit did not touch it.
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanState==='recorded' && document.querySelector('#task-drawer [data-task-plan-chip="revision"]')?.textContent==='任务输入修订版 r2'`, 'post-edit-drawer-r2');
    cancellation.throwIfRequested();

    at('restart-immutable');
    await closeOwnedBrowser();
    cancellation.throwIfRequested();
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'restart-ready');
    await assertRenderer(renderer, `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(imported.bookId)}]'); if(!(button instanceof HTMLButtonElement))return false; button.click(); return true; })()`, 'restart-open-book');
    // Synchronized delta with Issue #405: the Book route enters the manuscript now
    // (V2-UX-RET-002); this card lives on 工作概览, reached back through 资料与记录 (V2-UX-IA-012).
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(imported.bookId)}]')`, 'restart-open-book-manuscript');
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'restart-open-book-to-overview');
    await waitFor(renderer, `document.querySelector('.task-authorization-card')?.dataset.taskAuthorizationState==='authorized'`, 'restart-record-visible');
    const restarted = await renderer.evaluate(`window.ai7.inspectTaskAuthorization()`);
    requireJourney(restarted?.taskIntent?.taskIntentId === authorized.taskIntent.taskIntentId &&
      restarted?.checkpoint?.revisionId === authorized.checkpoint.revisionId && restarted?.planEnvelope?.digest === authorized.planEnvelope.digest &&
      restarted?.authorization?.authorizationId === authorized.authorization.authorizationId &&
      restarted?.runRecord?.runRecordId === authorized.runRecord.runRecordId && restarted?.runRecord?.dispatched === false,
    'restart-record-immutable');
    await click(renderer, '核对前台执行边界（不派发）', 'restart-foreground-boundary-click');
    await waitFor(renderer, `document.querySelector('[data-foreground-execution-state="blocked-before-dispatch"]')?.textContent.includes('前台执行已拒绝 · 未启动')`, 'restart-foreground-boundary-blocked');
    const restartedBoundary = await renderer.evaluate(`window.ai7.inspectForegroundExecutionBoundary({runRecordId:${JSON.stringify(authorized.runRecord.runRecordId)}})`);
    requireJourney(restartedBoundary?.bookId === blockedBoundary.bookId && restartedBoundary?.taskIntentId === blockedBoundary.taskIntentId &&
      restartedBoundary?.planEnvelopeDigest === blockedBoundary.planEnvelopeDigest && restartedBoundary?.authorizationId === blockedBoundary.authorizationId &&
      restartedBoundary?.runRecordId === blockedBoundary.runRecordId && restartedBoundary?.state === blockedBoundary.state &&
      JSON.stringify(restartedBoundary?.reasons) === JSON.stringify(blockedBoundary.reasons),
    'restart-foreground-boundary-immutable');

    at('drawer-restart-mode');
    // The mode the editor chose is remembered across the restart (PLAN-010), and the plan is the recorded one.
    await clickSelector(renderer, '[data-task-plan-open="fixed-task"]', 'restart-drawer-open');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanState==='recorded' && document.activeElement?.id==='task-drawer-title'`, 'restart-drawer-ready');
    const restartedDrawer = await readDrawer(renderer);
    requireJourney(restartedDrawer?.mode === 'full' && restartedDrawer.stored === 'full' && restartedDrawer.controls['mode-full']?.pressed === 'true' &&
      restartedDrawer.sections.length === 6 && restartedDrawer.pill === '已记录 · 未派发' && restartedDrawer.chips.revision === '任务输入修订版 r2' &&
      restartedDrawer.technical.authorization?.startsWith(`${authorized.authorization.authorizationId} · standard-direct · `) &&
      restartedDrawer.technical['run-record']?.startsWith(`${authorized.runRecord.runRecordId} · recorded-not-dispatched · `) &&
      restartedDrawer.bar?.state === 'started' && restartedDrawer.bar.status === '已记录（不派发）',
    'drawer-mode-remembered', restartedDrawer);

    at('zero-activity');
    // Synchronized delta with Issue #418: 查看计划 is the card's one other control. Synchronized delta with
    // Issue #420: the drawer beside it holds its own view controls and, the record made, the bar's way to it.
    await assertRenderer(renderer, `document.querySelector('[data-task-authorization-terminal="recorded-not-dispatched"]')?.textContent==='已记录授权 · 未派发' &&
      document.querySelector('[data-foreground-execution-state="blocked-before-dispatch"]')?.textContent.includes('前台执行已拒绝 · 未启动') &&
      !Array.from(document.querySelectorAll('.task-authorization-card button')).some((button)=>!['inspect-foreground-boundary','view-plan'].includes(button.dataset.taskAuthorizationAction)) &&
      document.querySelector('.task-authorization-card [data-task-authorization-action="view-plan"]')?.textContent==='查看计划' &&
      Array.from(document.querySelectorAll('#task-drawer button')).filter((button)=>!button.disabled).map((button)=>button.dataset.taskDrawerControl).sort().join(',')==='close,mode-compact,mode-full,run-link,tasks' &&
      !Object.keys(window.ai7).some((key)=>/provider|session|scheduler|payload|egress/i.test(key))`, 'no-execution-surface');
    requireJourney(loopback.healthy() && loopback.observedRequests() === 0, 'zero-network-provider-session');

    at('foreground-boundary-check');
    await closeOwnedBrowser();
    cancellation.throwIfRequested();
    await launchForCleanup(false, true);
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'interruption-restart-ready');
    await assertRenderer(renderer, `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(imported.bookId)}]'); if(!(button instanceof HTMLButtonElement))return false; button.click(); return true; })()`, 'interruption-open-book');
    // Synchronized delta with Issue #405: the Book route enters the manuscript now
    // (V2-UX-RET-002); this card lives on 工作概览, reached back through 资料与记录 (V2-UX-IA-012).
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(imported.bookId)}]')`, 'interruption-open-book-manuscript');
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'interruption-open-book-to-overview');
    await waitFor(renderer, `document.querySelector('.task-authorization-card')?.dataset.taskAuthorizationState==='authorized'`, 'interruption-record-visible');
    await clickSelector(renderer, '[data-task-plan-open="fixed-task"]', 'interruption-drawer-open');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanState==='recorded'`, 'interruption-drawer-ready');
    await click(renderer, '核对前台执行边界（不派发）', 'interruption-boundary-click');
    await waitFor(renderer, `document.documentElement.dataset.ai7ServiceState==='interrupted' &&
      document.querySelector('#persistence-status')?.dataset.tone==='error' &&
      document.querySelector('#persistence-status')?.textContent==='本地业务服务已停止。'`, 'interruption-boundary-settled');
    await assertRenderer(renderer, `(() => { const action=document.querySelector('[data-task-authorization-action="inspect-foreground-boundary"]'); const controls=Array.from(document.querySelectorAll('#screen button, #screen input')); return action instanceof HTMLButtonElement && action.isConnected && action.disabled && controls.length>0 && controls.every((control)=>control.disabled) && document.querySelector('[data-task-authorization-terminal="recorded-not-dispatched"]')?.textContent==='已记录授权 · 未派发' && !document.querySelector('[data-foreground-execution-state]'); })()`, 'interruption-remains-fail-closed');
    // The drawer beside the card fails closed with the rest of the window (Issue #418).
    await assertRenderer(renderer, `(() => { const controls=Array.from(document.querySelectorAll('#task-drawer button')); return document.querySelector('#task-drawer')?.hidden===false && controls.length>0 && controls.every((control)=>control.disabled); })()`, 'interruption-drawer-fail-closed');
    if (!legacy081) {
      await waitFor(renderer, `document.querySelector('#service-recovery')?.textContent.includes('可能尚未保存') &&
        document.querySelector('#service-recovery')?.textContent.includes('不要重复开始')`, 'interruption-recovery-available');
      await clickSelector(renderer, '#service-recovery > button', 'interruption-recovery-tuck');
      await waitFor(renderer, `document.querySelector('#service-recovery-steps')?.hidden === true`, 'interruption-can-read');
      await clickSelector(renderer, '#service-recovery > button', 'interruption-recovery-open');
      await waitFor(renderer, `document.querySelector('#service-recovery-steps')?.hidden === false &&
        document.querySelector('[data-task-authorization-action="inspect-foreground-boundary"]')?.disabled === true`, 'interruption-guidance-without-reauthorizing');
    }
    requireJourney(loopback.healthy() && loopback.observedRequests() === 0, 'interruption-zero-network');
  } finally {
    finalCleanupRequested = true;
    try { await cancellation.cleanup(); } finally { cancellation.dispose(); }
  }
}

await main().catch((error) => {
  reportJourneyFailure('J-03', location, error);
  if (runnerLifecycleIncomplete) process.stderr.write('', () => process.exit(1));
});
