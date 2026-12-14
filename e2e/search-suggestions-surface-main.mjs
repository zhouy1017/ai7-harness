import { BrowserWindow, app, nativeImage, nativeTheme, session } from 'electron';
import { createServer, get } from 'node:http';
import { attemptSearchSuggestions, drawSearchSuggestions } from '../src/main/search-suggestions-surface.ts';
import { installChromiumDenial } from '../src/main/session-denial.ts';

// The main process of `search-suggestions-surface.mjs`: the product's drawing module under the pinned Electron, with synthetic
// markup alone. It prints the name of each case that holds and nothing else; a case that does not hold, or throws, is missing.

const LAUNCHER = Number(process.argv.at(-1));
const DEADLINE_MS = 100_000;
const say = (name) => new Promise((settle) => { process.stdout.write(`AI7_SUGGESTIONS_SURFACE/${name}\n`, settle); });
async function holds(name, check) {
  try { if (await check() === true) await say(name); } catch { /* The case is not named. */ }
}

const never = new AbortController().signal;
const draw = (html, width = 400, scale = 1, stop = never) => drawSearchSuggestions(html, { width, scale }, stop);
const link = (name, style = '', address = `https://www.example.com/${name}`) => `<a href="${address}" style="display:inline-block;width:150px;height:40px;background:#f00;${style}">${name}</a>`;
/** A 300 × 60 blue field, 4 px in from the page's corner, with one red link of 100 × 40 in it. */
const FIELD = '<div style="width:300px;height:60px;position:relative;background:#00f"><a style="position:absolute;left:20px;top:10px;width:100px;height:40px;background:#f00" href="https://www.example.com/a">合成甲</a></div>';

const bitmapOf = ({ png }) => { const image = nativeImage.createFromBuffer(Buffer.from(png)); return { ...image.getSize(), pixels: image.toBitmap() }; };
/** The colour at a place of the page, by name. A display's colour profile may move each channel a little. */
function colourAt(picture, x, y) {
  const { width, pixels } = bitmapOf(picture);
  const scale = width / picture.width;
  const at = (Math.round(y * scale) * width + Math.round(x * scale)) * 4;
  const [blue, green, red, alpha] = pixels.subarray(at, at + 4);
  if (alpha < 8) return 'clear';
  return red > 180 && green < 80 && blue < 80 ? 'red' : blue > 180 && red < 80 && green < 80 ? 'blue' : green > 100 && red < 80 && blue < 80 ? 'green' : 'other';
}
const near = (left, right) => Math.abs(left - right) <= 1;
const sized = async (scale) => {
  const picture = await draw(FIELD, 400, scale);
  const { width, height } = bitmapOf(picture);
  return picture.width === 400 && picture.height === 68 && near(width, 400 * scale) && near(height, 68 * scale);
};

async function prove() {
  app.on('window-all-closed', () => undefined);
  installChromiumDenial(session.defaultSession);
  const asked = [];
  const canary = createServer((request, response) => { asked.push(request.url); response.end('ok'); });
  await new Promise((settle, refuse) => { canary.once('error', refuse); canary.listen(0, '127.0.0.1', settle); });
  const base = `http://127.0.0.1:${canary.address().port}`;
  await say('surface-started');

  for (const [name, scale] of [['1', 1], ['1-5', 1.5], ['2', 2]]) await holds(`picture-scale-${name}`, () => sized(scale));
  await holds('picture-colours', async () => {
    const picture = await draw(FIELD, 400, 2);
    return colourAt(picture, 28, 18) === 'red' && colourAt(picture, 250, 30) === 'blue' && colourAt(picture, 390, 60) === 'clear' && colourAt(picture, 1, 1) === 'clear';
  });
  await holds('picture-link-box', async () => {
    const { links } = await draw(FIELD, 400, 1.5);
    const [{ link: place, label, host, boxes: [box] }] = links;
    return links.length === 1 && place === 0 && label === '合成甲' && host === 'www.example.com' && near(box.x, 24) && near(box.y, 14) && near(box.width, 100) && near(box.height, 40);
  });
  await holds('sideways-row-whole', async () => {
    const picture = await draw(`<div style="overflow:auto;white-space:nowrap">${[1, 2, 3, 4, 5, 6].map((entry) => link(String(entry))).join('')}</div>`);
    const last = picture.links.at(-1).boxes[0];
    return picture.links.length === 6 && picture.width >= 900 && last.x + last.width <= picture.width && colourAt(picture, last.x + 140, last.y + 35) === 'red';
  });
  // Which links are there follows the colours; which place each has does not.
  const themed = `<style>.dark{display:none!important}.ground{background:#00f;padding:20px}@media (prefers-color-scheme:dark){.light{display:none!important}.dark{display:inline-block!important}.ground{background:#080}}</style>
    <div class="ground">${link('light').replace('<a ', '<a class="light" ')}${link('dark').replace('<a ', '<a class="dark" ')}${link('both')}</div>`;
  for (const [theme, places, ground] of [['light', '0,2', 'blue'], ['dark', '1,2', 'green']]) {
    await holds(`${theme}-links`, async () => {
      nativeTheme.themeSource = theme;
      const picture = await draw(themed);
      return picture.theme === theme && picture.links.map((entry) => entry.link).join() === places && colourAt(picture, 8, 8) === ground;
    });
  }
  nativeTheme.themeSource = 'light';

  const plain = link('plain');
  await holds('inert-handler', async () => (await draw(`<a onclick="location='${base}/handler'" onfocus="1" ping="${base}/ping" href="https://www.example.com/a">合成</a>`)).links.length === 1);
  // A hidden window that draws only now and then would pass any one case by luck: 24 in a row, of changing size and sharpness.
  await holds('drawn-every-time', async () => {
    for (let at = 0; at < 24; at += 1) if (!await sized([1, 1.5, 2][at % 3]) || (await draw(plain, 300 + at * 20)).width !== 300 + at * 20) return false;
    return true;
  });
  for (const [name, html] of [
    ['script', `${plain}<script>new Image().src='${base}/script'</script>`],
    ['form', `${plain}<form action="${base}/form"><button>合成</button></form>`],
    ['frame', `${plain}<iframe src="${base}/frame"></iframe>`],
    ['refresh', `${plain}<meta http-equiv="refresh" content="0;url=${base}/refresh">`],
    ['remote-image', `${plain}<img src="${base}/image">`],
    ['remote-background', `${plain}<p style="background:url(${base}/background)">合成</p>`],
    ['remote-style', `<style>@import "${base}/style";</style>${plain}`],
    ['remote-font', `<style>@font-face{font-family:far;src:url(${base}/font)}p{font-family:far}</style>${plain}<p>合成</p>`],
    ['remote-symbol', `${plain}<svg width="10" height="10"><use href="${base}/symbol.svg#a"/></svg>`],
    ['script-address', link('address', '', 'javascript:alert(1)')],
    ['insecure-address', link('address', '', 'http://www.example.com/')],
    ['local-address', link('address', '', 'https://127.0.0.1/')],
    ['covered', `<div style="position:relative">${plain}<p style="position:absolute;left:0;top:0;margin:0;width:60px;height:40px;background:#fff"></p></div>`],
    ['overlaid', `<div style="position:relative">${plain}<a href="https://other.example.net/" style="position:absolute;inset:0;opacity:0">合成</a></div>`],
    ['turned', `<div style="padding:80px">${link('turned', 'transform:rotate(20deg)')}</div>`],
  ]) await holds(`refused-${name}`, async () => {
    // A drawing that ran out of time or broke gives no picture either, and is not a refusal.
    const { kind } = await attemptSearchSuggestions(html, { width: 400, scale: 1 }, never);
    const control = await draw(plain);
    return kind === 'refused' && control !== null && control.width === 400 && control.links.length === 1;
  });

  await holds('stopped-at-once', async () => {
    const stop = new AbortController();
    const drawing = draw(FIELD, 400, 1, stop.signal);
    const open = BrowserWindow.getAllWindows().length;
    const at = performance.now();
    stop.abort();
    return await drawing === null && performance.now() - at < 1_000 && open === 1 && BrowserWindow.getAllWindows().length === 0 && await draw(FIELD, 400, 1, stop.signal) === null;
  });
  await holds('no-window-left', () => BrowserWindow.getAllWindows().length === 0);
  const markup = session.fromPartition('ai7-search-suggestions');
  await holds('nothing-stored', async () => !markup.isPersistent() && markup.getStoragePath() === null && (await markup.cookies.get({})).length === 0);

  // The canary answers this process and an ordinary Chromium session, so its silence below is the surface's doing.
  const heard = (path) => asked.filter((entry) => entry === path).length;
  await holds('canary-answers-node', async () => { await new Promise((settle, refuse) => { get(`${base}/control-node`, (answer) => { answer.resume(); answer.once('end', settle); }).once('error', refuse); }); return heard('/control-node') === 1; });
  await holds('canary-answers-chromium', async () => {
    const control = session.fromPartition('ai7-surface-control', { cache: false });
    await control.setProxy({ mode: 'direct' });
    return await (await control.fetch(`${base}/control-chromium`)).text() === 'ok' && heard('/control-chromium') === 1;
  });
  // The surface's own session, asked without the page's policy in front of it.
  const refused = (work) => work.then(() => false, () => true);
  const opened = async (address) => {
    const window = new BrowserWindow({ show: false, webPreferences: { session: markup, sandbox: true, javascript: false } });
    try { return await refused(window.loadURL(address)); } finally { window.destroy(); }
  };
  await holds('denied-session-fetch', () => refused(markup.fetch(`${base}/denied-fetch`)));
  await holds('denied-session-page', () => opened(`${base}/denied-page`));
  await holds('denied-session-file', () => opened(`file:///${__filename.replaceAll('\\', '/').replace(/^\//u, '')}`));
  await holds('canary-silent', async () => { await new Promise((settle) => { setTimeout(settle, 500); }); return canary.listening && asked.join() === '/control-node,/control-chromium'; });
  canary.closeAllConnections();
  canary.close();
}

setTimeout(() => app.exit(3), DEADLINE_MS);
setInterval(() => { try { process.kill(LAUNCHER, 0); } catch { app.exit(4); } }, 1_000);
app.enableSandbox();
app.whenReady().then(prove).then(() => app.exit(0), () => app.exit(2));
