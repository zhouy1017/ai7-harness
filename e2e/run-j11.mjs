import { legacy081 } from './editorial-version.mjs';
import { IMPORT_LANDING } from './short-navigation.mjs';
import { chooseImportTarget } from './import-page.mjs';
import { inWindowPress } from './review-preferences.mjs';
import { longCandidate, enterRule, editLongPreference, checkLongPreferences } from './j11-long-preferences.mjs';
import { pointerClick } from './dispatch-chooser.mjs';
import { launchTaskFromBar, popoverShownInside } from './launch-task-bar.mjs';
import { launchReviewFromSheet } from './launch-review-sheet.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { arch, platform, release, tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { strToU8, zipSync } from 'fflate';
import { admittedSpanText, ADMITTED_BASELINE_DOCX, fixedArchiveTime } from './composed-docx.mjs';
import { DIRECT_EDIT, attachProductOutput, installJourneyCancellationCleanup, journeyCheckFailure, localDebugEnabled, recordDebugDetail, reportJourneyFailure, settleOnBrowserDisconnect, SIDEBAR, sidebarNavigate, SIDEBAR_LIBRARY_READY, SIDEBAR_ICONS_ONLY, runJ14DarkPass, statusBarClear, statusBarOverlaps } from './controller.mjs';
import { assertSecretsAbsentFromDataRoot, recoverSyntheticCredentialCleanupState, removeSyntheticCredentialWithElectron } from './credential-cleanup.mjs';

// J-11 (Issue #431, plan slice S83): a Book's 作者, 责编 and 相关人 — the attribution dimensions later feedback and learning
// records name. Two empty Books are created through 新建图书, so this Journey reads no manuscript and composes no input:
// the people are what it proves, recorded on 工作概览, shown on 书库's cards, found by 书名, 作者 and 责编, and kept across a
// restart. Every name is an authored stand-in. Later J-11 slices (S38, S26, S27) add the feedback and learning records
// that attribute by them.
//
// Since #429 (S81a) J-11 also walks ②C 评估 on a third Book made from the one admitted input, exact `sample1`, through the
// product's own import: the editor's scores out of each item's 满分, a 不评 with its reason, the risk items capping 推荐出版,
// 保存评估 and 定稿, and 重新评估 compared with the version before — then 知识库 › 评估方案 counting its use. Every score and
// word is the Journey's own; nothing of the manuscript is read.
//
// Since #94 (S38) J-11 also walks ②A 分析反馈 on the same Book: its workspace profile enabled and one Main Editorial Role
// connection whose synthetic credential is saved and removed again, as J-16 makes them, then its first baseline run to its
// end on the J-04 model adapter. Every item of the revision offers 反馈…, with nothing judged and the tally saying so; an
// entry is judged 不准确 for a reason fitted to it, with a correction; the synopsis 不完整 in the editor's own words; the
// entry changed to 准确 as a successor the service keeps beside the first; the same judgment again refused as changing
// nothing; Enter and Escape without a pointer; the card at 200% and without colour; what nobody judged left unjudged and
// unlisted; and a restart moving nothing. Every correction and reason is the Journey's own stand-in.
//
// Since #61 (S26a) J-11 also walks the reason a Proposal Decision is asked for once, on two 修改建议 of its own words made on
// the same manuscript through the selection menu: 拒绝 asks why under 你的处理, and 不说明 records no more than that, never
// asked again on reopening; of the editor's own accord 补充原因… takes their words and 改原因… a successor; 接受并应用 asks
// too, and moving on without answering records nothing; Enter reaches the row without a pointer; a restart asks nothing.
//
// Since #61 (S26b) J-11 also walks 质量与学习 › 学习准入 on the material those records make: 待我处理 lists the Book once in
// 等待你的决定; its Review Card reads in place with the choice unselected and 仅纳入当前图书 recommended; a wider choice says
// its consequence first; one material is decided for the Book with the editor's note and the other left for later, which
// 待我处理 then says; Enter and Escape reach the card without a pointer; it reflows at 200% and keeps its borders without
// colour; and a restart moves nothing.
//
// Since #429 (S81c) J-11 also drafts a 审稿意见 from 评估旅程丙's 第 14 版定稿: 给作者的修改意见 is prepared into the Task Drawer,
// whose plan says the house has no 审稿意见 among its 范例 and drafts without one; its Run ends on the J-04 adapter's authored
// fixture; 打开草稿 opens the draft on the manuscript surface with its five sections; an edit is saved as 版本 2; and 导出… writes it
// as DOCX through the system's Save dialog, which this launch's control answers for.
//
// Since #429 (S81b2) 评估 shows the market section of the version on show: AI7's 目标读者, 差异化卖点 and 渠道与策略 from the 初评
// it began from, marked 未联网核查 and resting on the Book alone, no 书系 comparable for a Book in none, and the 预测 · 低确定性
// block — 市场回报 暂无法预测, 评奖可能性 with its in-book basis, and 定价与首印 waiting for thirty published Books. After the
// 审稿意见 it begins 第 15 版 from AI7's 初评, moves two scores with their reasons, and asks 按我的评分重写评语: refused while the
// form is unsaved, planned in the Task Drawer, run on the J-04 adapter's authored fixture, shown beside the version's own words
// with nothing written, and 采用 as a new entry with every score as the editor left it.
//
// Since #61 (S26c) 质量与学习 opens from the landing at 反馈历史, the passive history of the same Book's feedback: newest
// first, each entry's verdict and reason as it stands and nothing pending; filtered by 来源, and — once the Book's 作者 and
// 责编 are set on its 工作概览 — by them; each opening the exact record it came from.

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEBUG_SELECTORS = new Set(['DEBUG', 'DEBUG_FILE', 'PWDEBUG', 'PWDEBUGIMPL']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FIRST = Object.freeze({ title: '人员旅程甲' });
const SECOND = Object.freeze({ title: '人员旅程乙' });
const PEOPLE = Object.freeze({ authors: '周一、吴二', editors: '郑三', relatedRole: 'proofreader', relatedName: '王四' });
const SAMPLE1_PATH = resolve(ROOT, 'SampleBooks', 'sample1.docx');
const THIRD = Object.freeze({ title: '评估旅程丙' });
/** Today as ordinary mode writes a day (`localDayLabel`): the records this Journey begins carry it (Issue #1531). */
const todayLabel = () => { const now = new Date(); return `${now.getMonth() + 1} 月 ${now.getDate()} 日`; };
/** A version row without its order within a minute: a version begun in the same minute adds it to its neighbours (#1531). */
const untold = (row) => (row ?? '').replace(/ · 这一分钟的第 \d+ 份/u, '');
/** An open 评估报告's day: today, with its time when the list reads times (#1531 review S7). */
const ofToday = (heading) => heading === todayLabel() || (heading ?? '').startsWith(`${todayLabel()} `);

/**
 * The J-04 model adapter's fixture: 按我的评分重写评语's authored units and words for 第 15 版 (Issue #429, S81b2), layered over
 * 审稿意见's authored units and five sections from 第 14 版定稿 (S81c), over AI7 初评's authored units and synthesis — with its
 * market section — of exact `sample1` (S81b1), and in turn over the base fixture that answers every unit, the reduction and the
 * sample of the baseline analysis (Issue #94).
 */
const FIXTURE_IDENTITY = 'sample1-evaluation-report-authored';
/** The market section as the authored 初评 writes it (Issue #429, S81b2; EVAL-009). */
const MARKET_LISTS = [
  ['readers', '目标读者 AI7 · 据书稿题材推断', ['对考古、青铜器与古文字题材有兴趣的成年读者。', '关注学界人情、学术与名利之争的知识分子读者。']],
  ['sellingPoints', '差异化卖点 AI7 · 据书稿题材推断', ['以一封甲骨文来信开篇设下悬念，学术悬疑贯穿始终。', '学者之间的对白各具声口，写出学界中人的性情与分寸。']],
  ['channels', '渠道与策略 AI7 · 据书稿题材推断', ['可从书中的考古与青铜器话题切入，面向文史爱好者推介。', '以学术与名利的冲突为话题，组织书评与读书会讨论。']],
];
const MARKET_OFFLINE = '联网情况以运行报告为准，无检索记录即未联网核查；市场判断仍需人工核对。';
const MARKET_AWARDS = '有参评文学奖的潜力，但确定性低。（依据：所读部分叙述凝练、意象运用纯熟，并触及学术与权力的主题；没有对比任何获奖作品。）';
const PRICING_WAITING = '不预测。本社已录入定价与首印的已发稿图书 0 / 30 本；满 30 本后，可在「设置 › 评估校准与预测」里打开预测。';
/** AI7's 评语 of each item as the authored 初评 writes them, and the words 按我的评分重写评语 writes for 第 15 版 (S81b2). */
const AI7_COMMENTS = [
  ['literary-quality', '细节与意象运用纯熟，写景与写心相互映照，人物各有性情；个别比喻略显俗套。'],
  ['theme-and-context', '触及学界与权力、学术与名利的关系，但在所读部分只在三个阅读范围中展开。'],
  ['structure-and-coherence', '以甲骨文来信设置核心悬念，伏笔与呼应清楚，章节收束有力。'],
  ['chinese-language', '叙述凝练、对白自然；个别句子成分残缺，需要逐句校改。'],
  ['readers-and-market', '所读内容中没有关于目标读者与市场的依据，这一项依据不足，分数只作参考。'],
];
const REWRITTEN_COMMENTS = [
  '细节与意象运用纯熟，写信又撕信、放大镜细看来信等动作写出人物心事，写景与写心相互映照；个别比喻略显俗套。',
  '触及学界与权力、学术与名利的关系，翁婿对话把冲突摆上台面；但比附点到即止，在所读部分展开得还不够。',
  '以甲骨文来信设置核心悬念，开篇的伏笔与第一章的收束都清楚；但考古疑问在中段集中抛出，后文照应尚不充分，线索有失衡之虞，结构还不够稳。',
  '叙述凝练、对白自然，人物各有声口；个别句子成分残缺、比喻偶落俗套，需要逐句校改。',
  '所读内容中没有关于目标读者与市场的依据，只能从题材推断读者面；这一项依据不足，评价从严。',
];
const REWRITTEN_VERDICT = '这部书稿以一封甲骨文来信设置悬念，写学界中人的心事与人情，文学品质与语言总体较好；结构上考古疑问集中抛出、照应尚不充分，读者与市场一项依据不足，评价从严。下一步宜理顺中段考古疑问的照应，逐句校改残句，并补充目标读者与市场资料。';
/** The regenerated report's strengths and problems for 第 15 版 under contract `/2` (Issue #1407), as the authored fixture writes them. */
const REWRITTEN_STRENGTHS = ['以写信又撕信、放大镜细看来信等动作写出人物心事，细节与意象运用纯熟。', '甲骨文来信设下的核心悬念清楚，开篇伏笔与第一章收束相互呼应。'];
const REWRITTEN_WEAKNESSES = ['考古疑问在中段集中抛出，后文照应尚不充分，线索有失衡之虞。', '个别句子成分残缺、比喻偶落俗套，需要逐句校改。', '书稿中没有目标读者与市场的依据，这一项还需补充资料。'];
/** What a 审稿意见 says when the house holds no 审稿意见 among its 范例 (the Owner's answer of 2026-10-07). */
const NO_EXEMPLAR = '本社暂无审稿意见范例，本次不参考范例';
/** The Journey's own edit of the draft, and the file its DOCX is written to (Issue #429, S81c). */
const DRAFT_EDIT = '（旅程修订）';
const DRAFT_FILE = '评估旅程丙 · 审稿意见 · 给作者的修改意见 · 版本 2.docx';
const READERS_REPORT_HEADINGS = ['总体评价', '主要优点', '主要问题', '修改建议', '结论'];
/** AI7 初评's scores and lines as the authored fixture gives them, item by item (Issue #429, S81b1). */
const AI7_ITEM_LINES = [
  ['literary-quality', 'sufficient', '文学品质与作者声音：评估报告 16.5 / 20 · 依据充分度 充分（引用 19 个段落，分布在 8 个阅读范围）'],
  ['theme-and-context', 'fair', '主题、价值与社会文化语境：评估报告 15 / 20 · 依据充分度 一般（引用 6 个段落，分布在 3 个阅读范围）'],
  ['structure-and-coherence', 'sufficient', '结构、叙事逻辑与连贯：评估报告 15.5 / 20 · 依据充分度 充分（引用 16 个段落，分布在 8 个阅读范围）'],
  ['chinese-language', 'sufficient', '中文语言与表达：评估报告 14 / 20 · 依据充分度 充分（引用 9 个段落，分布在 7 个阅读范围）'],
  ['readers-and-market', 'insufficient', '读者与市场潜力：评估报告 12 / 20 · 依据充分度 不足（没有引用段落）'],
];
/** 分析反馈's words the Journey writes: stand-ins of its own, never the manuscript's. */
const ENTITY_CORRECTION = '（旅程示例）应分作两个人物';
const SYNOPSIS_REASON = '（旅程示例）少了尾声';
const METRIC_NOTE = '只统计明确判断，没有判断的条目不算认可；评价不代表事实核实，也不改变 AI7 的做法。';
/** 就地反馈轻问's suggestions and reason (Issue #61): the Journey's own words, never the manuscript's. */
const SUGGESTION_REJECTED = '（旅程示例一）';
const SUGGESTION_APPLIED = '（旅程示例二）';
const OWN_REASON = '（旅程示例）篇幅所限';
/** 学习准入's words (Issue #61, S26b): the Journey's note, and what the page says of every decision. */
const LEARNING_NOTE = '（旅程示例）只在这本书里参考';
/** 反馈历史's words (Issue #61, S26c), and the stand-in people the Journey gives 评估旅程丙. */
const FEEDBACK_HISTORY_NOTE = '这里只是记录你给过的反馈：不会催你补充原因，也不会把没有说明当作认可。';
const THIRD_PEOPLE = Object.freeze({ authors: '冯五', editors: '郑三', laterEditors: '王六' });
const LEARNING_BASIS = '本机学习默认开启：记录符合准入的处理与改写，供以后跨书参考；可随时关闭全局开关，或排除某本书、某条材料；明确排除或更窄范围立即优先；仅本机收集，不发送内容，也不训练基础模型。';
const LEARNING_INFLUENCE = '纳入以后，它只可能在所选范围内帮 AI7 以后的建议更接近你的判断：不会改动稿件或它来自的记录，不会自动生效为规则，不会启用审阅偏好，也不会被发送出去。';
const BROWSER_CLOSE_TIMEOUT_MS = 25_000;
const BROWSER_CLOSE_TIMEOUT = journeyCheckFailure('J-11', 'browser-close-timeout');
let location = 'entry';
let electronExecutable;
let runnerLifecycleIncomplete = false;

function at(next) {
  location = next;
  if (localDebugEnabled()) recordDebugDetail('J-11', `at ${next}`);
}
function requireJourney(condition, name, detail) {
  if (condition) return;
  const error = journeyCheckFailure('J-11', name);
  if (detail !== undefined) error.detail = detail;
  throw error;
}
function inside(parent, child) {
  const relation = relative(parent, child);
  return relation === '' || (!relation.startsWith(`..${sep}`) && relation !== '..' && !isAbsolute(relation));
}

function parseJourney() {
  const args = process.argv.slice(2);
  if (args[0] === '--') args.shift();
  requireJourney(args.length === 2 && args[0] === '--journey' && args[1] === 'J-11', 'cli');
  requireJourney(process.versions.node === '24.18.1', 'node-runtime');
  requireJourney(
    (platform() === 'win32' && arch() === 'x64' && Number(release().split('.')[2]) >= 26_100) ||
      (platform() === 'darwin' && arch() === 'arm64' && Number(release().split('.')[0]) >= 24),
    'host-runtime',
  );
  requireJourney(localDebugEnabled() || !Object.keys(process.env).some((name) => DEBUG_SELECTORS.has(name.toUpperCase())), 'debug-environment');
}

function productEnvironment(executable) {
  const selected = { AI7_E2E_JOURNEY: 'J-11' };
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
    response.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Length': '21', 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('AI7_LOOPBACK_SENTINEL');
  });
  server.on('error', () => { runtimeFault = true; });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', () => rejectListen(journeyCheckFailure('J-11', 'loopback-listen')));
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  if (!(address !== null && typeof address === 'object' && address.address === '127.0.0.1' &&
      Number.isSafeInteger(address.port) && address.port > 0)) {
    await new Promise((resolveClose) => server.close(() => resolveClose()));
    throw journeyCheckFailure('J-11', 'loopback-address');
  }
  server.unref();
  return {
    url: `http://127.0.0.1:${address.port}/j11-network-probe`,
    healthy: () => server.listening && !runtimeFault,
    observedRequests: () => observedRequests,
    close: async () => {
      if (closed) return;
      closed = true;
      await new Promise((resolveClose, rejectClose) => {
        server.close((error) => error ? rejectClose(journeyCheckFailure('J-11', 'loopback-close')) : resolveClose());
      });
      requireJourney(!runtimeFault, 'loopback-runtime');
    },
  };
}

async function attachRenderer(browser, excludedTargetId = null) {
  const guard = (request) => settleOnBrowserDisconnect(browser, request);
  const root = await guard(browser.newBrowserCDPSession());
  const deadline = Date.now() + 60_000;
  let target;
  while (Date.now() < deadline) {
    const pages = (await guard(root.send('Target.getTargets'))).targetInfos.filter((item) => item.type === 'page' && item.targetId !== excludedTargetId);
    if (pages.length === 1) { target = pages[0]; break; }
    requireJourney(pages.length === 0, 'renderer-target-count');
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  requireJourney(target, 'renderer-target-timeout');
  const { sessionId } = await guard(root.send('Target.attachToTarget', { targetId: target.targetId, flatten: false }));
  let nextId = 1;
  const pending = new Map();
  root.on('Target.receivedMessageFromTarget', ({ sessionId: incoming, message }) => {
    if (incoming !== sessionId) return;
    let response;
    try { response = JSON.parse(message); } catch { return; }
    if (typeof response.id !== 'number') return;
    const completion = pending.get(response.id);
    if (!completion) return;
    pending.delete(response.id);
    if (response.error) completion.reject(journeyCheckFailure('J-11', 'renderer-cdp-response'));
    else completion.resolve(response.result);
  });
  const send = async (method, params = {}) => {
    const id = nextId++;
    const response = new Promise((resolveResponse, rejectResponse) => {
      const timeout = setTimeout(() => { pending.delete(id); rejectResponse(journeyCheckFailure('J-11', 'renderer-cdp-timeout')); }, 60_000);
      timeout.unref();
      pending.set(id, {
        resolve: (value) => { clearTimeout(timeout); resolveResponse(value); },
        reject: (error) => { clearTimeout(timeout); rejectResponse(error); },
      });
    });
    await guard(root.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }));
    return response;
  };
  await send('Runtime.enable');
  return {
    targetId: target.targetId,
    send,
    evaluate: async (expression) => {
      const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      requireJourney(!response.exceptionDetails, 'renderer-evaluate');
      return response.result.value;
    },
  };
}

async function waitFor(renderer, expression, name, timeout = 60_000, detailExpression) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await renderer.evaluate(`Promise.resolve(${expression}).then((value)=>Boolean(value))`)) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  if (detailExpression !== undefined) {
    const detail = await renderer.evaluate(detailExpression);
    // Only boolean/null control state enters the content-free check marker; retain the object for local debug too.
    requireJourney(false, `${name}-present-${detail.present === true ? 'true' : 'false'}-checked-${detail.checked === null ? 'null' : detail.checked === true ? 'true' : 'false'}-disabled-${detail.disabled === null ? 'null' : detail.disabled === true ? 'true' : 'false'}`, detail);
  }
  throw journeyCheckFailure('J-11', name);
}
async function assertRenderer(renderer, expression, name) {
  requireJourney(await renderer.evaluate(`Promise.resolve(${expression}).then((value)=>Boolean(value))`), name);
}
async function click(renderer, label, name) {
  if (label === '保存') { await renderer.evaluate(`document.querySelector('[data-testid="manuscript-editor"]').dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }))`); return; }
  await assertRenderer(renderer, `(() => { const button = Array.from(document.querySelectorAll('button')).find((item) => (item.textContent === ${JSON.stringify(label)} || item.getAttribute('aria-label') === ${JSON.stringify(label)})); if (!(button instanceof HTMLButtonElement) || button.disabled) return false; button.click(); return true; })()`, name);
}
// A sidebar press can return while the manuscript is still leaving. Only the
// ready home owns the category card. The destination has a distinct selected tab.
async function openKnowledgeCard(renderer, category, label, name) {
  const home = '[data-screen="knowledge-base"] .knowledge-base[data-knowledge-tab="home"] [data-knowledge-home-ready="true"]';
  const card = `${home} button[data-knowledge-category="${category}"][aria-label="${label}"]:enabled`;
  await waitFor(renderer, `document.querySelectorAll(${JSON.stringify(card)}).length === 1`, `${name}-home`);
  await pointerClick(renderer, waitFor, card, name);
  const tab = `.knowledge-base[data-knowledge-tab="${category}"] #knowledge-tab-${category}[aria-selected="true"]`;
  await waitFor(renderer, `document.querySelector(${JSON.stringify(tab)})`, `${name}-selected`);
}
async function clickSelector(renderer, selector, name) {
  await assertRenderer(renderer, `(() => { const button = document.querySelector(${JSON.stringify(selector)}); if (!(button instanceof HTMLButtonElement) || button.disabled) return false; button.click(); return true; })()`, name);
}
async function fill(renderer, selector, value, name) {
  await assertRenderer(renderer, `(() => { const input = document.querySelector(${JSON.stringify(selector)}); if (!(input instanceof HTMLInputElement) && !(input instanceof HTMLTextAreaElement)) return false; input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('input', { bubbles: true })); return input.value === ${JSON.stringify(value)}; })()`, name);
}
/** Enter as a keyboard sends it: only a key that carries its text activates the focused control or submits its form. */
async function pressEnter(renderer) {
  const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...enter, text: '\r', unmodifiedText: '\r' });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
}
async function pressEscape(renderer) {
  const escape = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 };
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...escape });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...escape });
}
async function choose(renderer, selector, value, name) {
  await assertRenderer(renderer, `(() => { const select = document.querySelector(${JSON.stringify(selector)}); if (select?.classList.contains('filter-choices')) { const button = Array.from(select.querySelectorAll('[data-filter-value]')).find((node) => node.dataset.filterValue === ${JSON.stringify(value)}); if (!button || button.disabled) return false; button.click(); return true; } if (!(select instanceof HTMLSelectElement)) return false; select.value = ${JSON.stringify(value)}; select.dispatchEvent(new Event('change', { bubbles: true })); return select.value === ${JSON.stringify(value)}; })()`, name);
}
/** Commit a date or exact-dimension filter as leaving the field does; input alone does not submit these filters. */
async function changeHistoryInput(renderer, filter, value, name) {
  await assertRenderer(renderer, `(() => {
    const input = document.querySelector(${JSON.stringify(`#feedback-filter-${filter}`)});
    if (!(input instanceof HTMLInputElement) || input.disabled) return false;
    input.focus();
    input.value = ${JSON.stringify(value)};
    if (input.value !== ${JSON.stringify(value)}) return false;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`, name);
}
async function toggleHistoryUnclassified(renderer, name) {
  await assertRenderer(renderer, `(() => {
    const input = document.querySelector('#feedback-filter-unclassified');
    if (!(input instanceof HTMLInputElement) || input.type !== 'checkbox' || input.disabled) return false;
    input.focus(); input.click(); return true;
  })()`, name);
}
const status = `(document.querySelector('#persistence-status')?.textContent ?? '')`;
const notice = `(document.querySelector('[data-toast]')?.textContent ?? '')`;
const peopleSection = '[data-screen="book-overview"] .book-people-slot > section.book-people';
/** Records the text of every toast that shows from now until `window.__j11QuietProbe.stop()` (#1519). */
const QUIET_PROBE = `(() => { const probe = { shown: [] }; const note = () => { const toast = document.querySelector('[data-toast]'); if (toast instanceof HTMLElement && !toast.hidden) probe.shown.push(toast.textContent); }; const observer = new MutationObserver(note); observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'], characterData: true }); probe.stop = () => observer.disconnect(); window.__j11QuietProbe = probe; return true; })()`;

/** 新建图书 with a title, through its review, onto the new Book's 工作概览; the Book's identity. */
async function createBook(renderer, title, name) {
  await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, `${name}-landing`);
  await assertRenderer(renderer, SIDEBAR_LIBRARY_READY, 'sidebar-library-entry');
  await click(renderer, '新建图书', `${name}-open`);
  await waitFor(renderer, `document.querySelector('[data-screen="book-create"]')`, `${name}-form`);
  await fill(renderer, '#empty-book-title', title, `${name}-title`);
  // 新建图书 creates the Book in one step (Issue #1410 item 20).
  await click(renderer, '新建图书', `${name}-commit`);
  await waitFor(renderer, `document.querySelector('[data-screen="book-overview"] .book-overview[data-manuscript-state="empty"]') && document.querySelector(${JSON.stringify(peopleSection)})`, `${name}-overview`);
  const bookId = await renderer.evaluate(`document.querySelector('[data-screen="book-overview"] .book-overview')?.dataset.bookId ?? null`);
  requireJourney(UUID_PATTERN.test(bookId ?? ''), `${name}-identity`);
  return bookId;
}

/** 返回图书列表 from 工作概览: the landing with 书库's list. */
async function backToLibrary(renderer, name) {
  await sidebarNavigate(renderer, SIDEBAR.destination('library'), `${name}-back`);
  await waitFor(renderer, `document.querySelector('[data-screen="landing"] section.recent-work article.book-summary-item')`, `${name}-library`);
}

const CARDS = `Array.from(document.querySelectorAll('[data-screen="landing"] section.recent-work article.book-summary-item'), (card) => ({
  bookId: card.querySelector('button[data-book-id]')?.dataset.bookId ?? null,
  title: card.querySelector('button[data-book-id]')?.textContent ?? '',
  people: card.querySelector('.book-people-line')?.firstChild?.textContent ?? null,
  related: card.querySelector('.book-related-line')?.textContent ?? null,
}))`;

/** 查找图书 by one field: 查找 pressed, or — from the keyboard — Enter in the words. */
async function search(renderer, field, text, name, keyboard = false) {
  await choose(renderer, '#book-filter-field', field, `${name}-field`);
  await fill(renderer, '#book-filter-text', text, `${name}-text`);
  if (keyboard) {
    await assertRenderer(renderer, `(() => { const input = document.querySelector('#book-filter-text'); input?.focus(); return input !== null && document.activeElement === input; })()`, `${name}-focused`);
    await pressEnter(renderer);
  } else await clickSelector(renderer, '[data-book-filter-action="find"]', `${name}-find`);
  await waitFor(renderer, `document.querySelector('[data-screen="landing"] section.recent-work')?.dataset.bookFilter === ${JSON.stringify(field)} && ${notice} === '已列出找到的图书'`, `${name}-found`);
  return renderer.evaluate(CARDS);
}

/** Exact `sample1` through the import flow, as a new Book with its first manuscript; the Book's identity. */
/**
 * Import exact sample1 as a new Book through the product's own wizard. Once a Book already holds this very file, the wizard
 * names the new-Book choice 「新建图书（作为不同作品）」 (an identity finding, as J-01 proves): `distinct` picks that label.
 */
async function importSample1(renderer, title, sample1, name, distinct = false) {
  await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, `${name}-landing`);
  await click(renderer, '导入稿件', `${name}-start`);
  await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, `${name}-target`);
  await chooseImportTarget(renderer, waitFor, 'new-book', `${name}-target-explicit`);
  await waitFor(renderer, `document.querySelector('[data-import-relationship-choices]')`, `${name}-relationship`);
  await assertRenderer(renderer, `(() => { const radio=document.querySelector('input[aria-label="作为首份稿件导入"]'); if(!(radio instanceof HTMLInputElement))return false; radio.click(); return radio.checked; })()`, `${name}-relationship-explicit`);
  await waitFor(renderer, `document.querySelector('[data-screen="title"]')`, `${name}-title-screen`);
  await assertRenderer(renderer, `document.querySelector('[data-source-sha256]')?.textContent===${JSON.stringify(sample1.sha256)} && document.querySelector('[data-source-bytes]')?.textContent===${JSON.stringify(String(sample1.bytes))}`, `${name}-exact-source`);
  await fill(renderer, '#book-title', title, `${name}-title`);
  await click(renderer, '查看导入详情', `${name}-review`);
  await waitFor(renderer, `document.querySelector('[data-screen="review"]')`, `${name}-review-ready`);
  await waitFor(renderer, `!document.querySelector('#accept-import-degradation')&&Array.from(document.querySelectorAll('button')).some((button)=>button.textContent==='新建图书并导入稿件'&&!button.disabled)`, `${name}-review-clean`);
  await click(renderer, '新建图书并导入稿件', `${name}-commit`);
  await waitFor(renderer, IMPORT_LANDING, `${name}-completed`, 180_000);
  await waitFor(renderer, `document.documentElement.dataset.ai7ImportCompletionAcknowledged==='true'`, `${name}-acknowledged`, 180_000);
  const bookId = await renderer.evaluate(`document.querySelector('.editor-shell')?.dataset.bookId ?? null`);
  requireJourney(UUID_PATTERN.test(bookId ?? ''), `${name}-book-identity`);
  return bookId;
}

/** ②C 评估 as the editor reads it: its versions, the version on show, its form and its conclusion, and where focus is. */
const READ_EVALUATION = `(() => {
  const host = document.querySelector('[data-screen="book-evaluation"] .evaluation');
  if (!(host instanceof HTMLElement)) return null;
  const record = host.querySelector('.evaluation-record');
  const report = host.querySelector('.evaluation-report');
  const active = document.activeElement;
  const recordHeading = record?.querySelector('h3')?.firstChild?.textContent ?? null;
  const REPORT_PREFIX = recordHeading?.startsWith('详细评估报告 · ') ? '详细评估报告 · ' : '评估报告 · ';
  return {
    state: host.dataset.evaluation ?? null,
    // Which leads the page (Issue #1406): AI7's report, a version's form, or neither.
    view: host.dataset.evaluationView ?? null,
    editReport: host.querySelector('[data-evaluation-action="edit-report"]')?.textContent ?? null,
    showLatestReport: host.querySelector('[data-evaluation-action="show-latest-report"]')?.textContent ?? null,
    // AI7's full report as the editor reads it before changing it (Issue #1406): each item's line, 评语 and evidence, the lists.
    report: report === null ? null : {
      revision: report.dataset.initialRevision ?? null,
      line: report.querySelector('.evaluation-report-line')?.textContent ?? null,
      conclusion: report.querySelector('.evaluation-report-conclusion')?.textContent ?? null,
      items: Array.from(report.querySelectorAll('.evaluation-report-item'), (entry) => [entry.dataset.itemId, entry.dataset.sufficiency,
        \`\${entry.querySelector('h4')?.textContent ?? ''}：\${entry.querySelector('.evaluation-item-ai7')?.textContent ?? ''}\`]),
      comments: Array.from(report.querySelectorAll('.evaluation-report-item'), (entry) => [entry.dataset.itemId, entry.querySelector('.evaluation-report-comment')?.textContent ?? null]),
      evidence: Array.from(report.querySelectorAll('.evaluation-report-item'), (entry) => entry.querySelector('.evaluation-item-ai7-evidence summary')?.textContent ?? null),
      lists: Array.from(report.querySelectorAll('.evaluation-report-lists dd'), (value) => [value.dataset.reportList, Array.from(value.querySelectorAll('li'), (line) => line.textContent)]),
      actions: Array.from(report.querySelectorAll('.evaluation-report-actions button'), (button) => [button.dataset.evaluationAction, button.textContent, button.disabled]),
      reason: report.querySelector('.evaluation-report-reason')?.textContent ?? null,
      technical: report.querySelectorAll('.technical-identity, [data-technical-layer]').length,
    },
    empty: host.querySelector('.evaluation-initial-none')?.textContent ?? null,
    start: host.querySelector('[data-evaluation-action="start"]')?.firstChild?.textContent ?? null,
    startReason: host.querySelector('.evaluation-start-reason')?.textContent ?? null,
    versions: Array.from(host.querySelectorAll('.evaluation-version-list button'), (button) => button.textContent),
    refusal: host.querySelector('.evaluation-refusal')?.textContent ?? null,
    // The versions that cannot be read, and what the start that skips a damaged latest version will do (Issue #726).
    unreadable: host.querySelector('.evaluation-unreadable')?.textContent ?? null,
    skipDamaged: host.querySelector('.evaluation-skip-damaged')?.textContent ?? null,
    initial: (() => {
      const section = host.querySelector('.evaluation-initial');
      return section === null ? null : {
        state: section.dataset.initialState ?? null,
        task: section.querySelector('.evaluation-initial-task')?.firstChild?.textContent ?? null,
        none: section.querySelector('.evaluation-initial-none')?.textContent ?? null,
        latest: section.querySelector('.evaluation-initial-latest')?.firstChild?.textContent ?? null,
        actions: Array.from(section.querySelectorAll('.evaluation-initial-actions button[data-evaluation-action]:not([data-evaluation-action="close-initial-sheet"])'), (button) => [button.dataset.evaluationAction, button.textContent, button.disabled]),
        reason: section.querySelector('.evaluation-initial-reason')?.textContent ?? null,
      };
    })(),
    record: record === null ? null : {
      state: record.dataset.evaluationState,
      entries: record.dataset.entries,
      // A version begun from AI7's report is headed as the report (Issue #1407); \`heading\` names the version either way.
      report: record.dataset.initial === 'true',
      heading: recordHeading?.startsWith(REPORT_PREFIX) ? recordHeading.slice(REPORT_PREFIX.length) : recordHeading,
      reportConclusion: record.querySelector('.evaluation-report-conclusion')?.textContent ?? null,
      nextStep: record.querySelector('.evaluation-report-next-step')?.textContent ?? null,
      ai7Comments: record.querySelectorAll('.evaluation-item-ai7-comment').length,
      revision: record.querySelector('.evaluation-revision')?.textContent ?? null,
      finalized: record.querySelector('.evaluation-finalized')?.textContent ?? null,
      ai7: record.querySelector('.evaluation-ai7')?.textContent ?? null,
      // What a version says of the damaged versions it skipped (Issue #726), and of the house calibration it began under (EVAL-011a).
      skipped: record.querySelector('.evaluation-skipped')?.textContent ?? null,
      calibration: record.querySelector('.evaluation-ai7-calibration')?.textContent ?? null,
      total: record.querySelector('.evaluation-total')?.textContent ?? null,
      comparison: record.querySelector('.evaluation-comparison') === null ? null
        : [record.querySelector('.evaluation-comparison h4')?.textContent ?? null, ...Array.from(record.querySelectorAll('.evaluation-comparison li'), (item) => item.textContent)],
      items: Array.from(record.querySelectorAll('.evaluation-item'), (item) => {
        const band = item.querySelector('.evaluation-band');
        return [item.dataset.itemId, item.querySelector('legend')?.firstChild?.textContent ?? null, item.querySelector('[data-evaluation-field="score"]')?.value ?? null,
          band instanceof HTMLElement && !band.hidden ? band.textContent : null, item.querySelector('[data-evaluation-field="not-rated"]')?.checked ?? null];
      }),
      conclusions: Array.from(record.querySelectorAll('.evaluation-conclusion [data-conclusion]'), (choice) => [choice.dataset.conclusion, choice.querySelector('input')?.checked ?? null, choice.querySelector('input')?.disabled ?? null]),
      // AI7's score beside each item, whether 调分原因 is offered, and what is ticked (Issue #429, S81b1).
      ai7Items: Array.from(record.querySelectorAll('.evaluation-item'), (item) => {
        const group = item.querySelector('.evaluation-adjustment');
        return [item.dataset.itemId, item.querySelector('.evaluation-item-ai7')?.textContent ?? null, group instanceof HTMLElement ? !group.hidden : null,
          Array.from(item.querySelectorAll('[data-evaluation-field="adjustment-reason"]:checked'), (input) => input.value)];
      }),
      // What each of AI7's scores rests on (EVAL-006), and the ranges a 初评 with gaps never read (Issue #429 review).
      ai7Evidence: Array.from(record.querySelectorAll('.evaluation-item'), (item) => item.querySelector('.evaluation-item-ai7-evidence summary')?.textContent ?? null),
      ai7Unread: record.querySelector('.evaluation-ai7-unread')?.textContent ?? null,
      suggested: Array.from(record.querySelectorAll('.evaluation-conclusion [data-conclusion]'), (choice) => choice.querySelector('.evaluation-ai7-suggested')?.textContent ?? null),
      ai7Conclusion: record.querySelector('.evaluation-ai7-conclusion')?.textContent ?? null,
      blocked: record.querySelector('.evaluation-recommend-blocked')?.hidden === false,
      allDisabled: Array.from(record.querySelectorAll('input, textarea')).every((control) => control.disabled),
      actions: Array.from(record.querySelectorAll('.evaluation-actions button'), (button) => button.textContent),
      // Each item's 评语 and the 总评 as the form holds them (Issue #429, S81b2).
      comments: Array.from(record.querySelectorAll('.evaluation-item [data-evaluation-field="comment"]'), (control) => control.value),
      verdict: record.querySelector('.evaluation-lists [data-evaluation-field="verdict"]')?.value ?? null,
      strengths: (record.querySelector('.evaluation-lists [data-evaluation-field="strengths"]')?.value ?? '').split(String.fromCharCode(10)).filter((line) => line.length > 0),
      weaknesses: (record.querySelector('.evaluation-lists [data-evaluation-field="weaknesses"]')?.value ?? '').split(String.fromCharCode(10)).filter((line) => line.length > 0),
    },
    // The market section of the version on show (Issue #429, S81b2; EVAL-009, EVAL-010).
    market: (() => {
      const section = host.querySelector('.evaluation-market');
      return section === null ? null : {
        ai7: section.dataset.marketAi7 ?? null,
        basis: section.querySelector('.evaluation-market-basis')?.textContent ?? null,
        none: section.querySelector('.evaluation-market-none')?.textContent ?? null,
        lists: Array.from(section.querySelectorAll('.evaluation-market-list'), (card) => [card.dataset.marketList, card.querySelector('h4')?.textContent ?? null,
          Array.from(card.querySelectorAll('li'), (line) => line.textContent)]),
        withheld: Array.from(section.querySelectorAll('.evaluation-market-withheld'), (line) => line.textContent),
        comparables: Array.from(section.querySelectorAll('.evaluation-comparable-list li'), (line) => line.textContent),
        comparablesNone: section.querySelector('.evaluation-comparables-none')?.textContent ?? null,
        comparablesWeb: section.querySelector('.evaluation-comparables-web')?.textContent ?? null,
        prediction: section.querySelector('.evaluation-prediction h4')?.textContent ?? null,
        predictions: Array.from(section.querySelectorAll('.evaluation-prediction-rows dd'), (value) => [value.dataset.prediction, Array.from(value.querySelectorAll('p'), (line) => line.textContent)]),
      };
    })(),
    // 按我的评分重写评语 of the version on show (Issue #429, S81b2; EVAL-008).
    rewrite: (() => {
      const section = host.querySelector('.evaluation-rewrite');
      if (section === null) return null;
      const card = section.querySelector('.evaluation-rewrite-proposal');
      return {
        state: section.dataset.rewriteState ?? null,
        task: section.querySelector('.evaluation-rewrite-task')?.textContent ?? null,
        reason: section.querySelector('.evaluation-rewrite-reason')?.textContent ?? null,
        actions: Array.from(record.querySelectorAll('.evaluation-action-bar .evaluation-rewrite-start button[data-evaluation-action]'), (button) => [button.dataset.evaluationAction, button.textContent, button.disabled]),
        proposal: card === null ? null : {
          current: card.dataset.current ?? null,
          line: card.querySelector('.evaluation-rewrite-proposal-line')?.firstChild?.textContent ?? null,
          reading: card.querySelector('.evaluation-rewrite-reading')?.textContent ?? null,
          withheld: Array.from(card.querySelectorAll('.evaluation-rewrite-withheld'), (line) => line.textContent),
          evidence: Array.from(card.querySelectorAll('.evaluation-rewrite-items dd'), (value) => value.querySelectorAll('.evaluation-rewrite-evidence li').length),
          pairs: Array.from(card.querySelectorAll('.evaluation-rewrite-items dd'), (value) => [value.dataset.itemId ?? null,
            value.querySelector('.evaluation-rewrite-before')?.textContent ?? null, value.querySelector('.evaluation-rewrite-after')?.textContent ?? null]),
          lists: Array.from(card.querySelectorAll('.evaluation-rewrite-items dd[data-rewrite-list]'), (value) => value.dataset.rewriteList),
          actions: Array.from(card.querySelectorAll('.evaluation-rewrite-actions button'), (button) => [button.dataset.evaluationAction, button.textContent, button.disabled]),
        },
        decided: section.querySelector('.evaluation-rewrite-decided')?.textContent ?? null,
      };
    })(),
    focus: active instanceof HTMLElement ? (active.tagName === 'H3' ? 'heading' : active.dataset.evaluationAction ?? active.dataset.evaluationField ?? active.tagName) : null,
  };
})()`;
async function readEvaluation(renderer, predicate, name) {
  const deadline = Date.now() + 60_000;
  let page = null;
  while (Date.now() < deadline) {
    page = await renderer.evaluate(READ_EVALUATION).catch(() => null);
    if (page !== null && predicate(page)) return page;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  const error = journeyCheckFailure('J-11', name);
  error.detail = page;
  throw error;
}
/** Check pending input in the click's own turn, before the awaited save can repaint or refuse. */
async function submitEvaluationWithPendingInput(renderer, action, name) {
  at('evaluation-pending-submit');
  await assertRenderer(renderer, `(() => {
    const record = document.querySelector('.evaluation-record');
    const button = record?.querySelector('[data-evaluation-action="${action}"]');
    if (!(button instanceof HTMLButtonElement) || button.disabled) return false;
    const before = Array.from(record.querySelectorAll('input, select, textarea'), (control) => [control.value, control.checked ?? null, control.disabled]);
    window.__j11EvaluationSubmit = { before };
    button.click();
    // This synchronous turn cannot run the save's await continuation, including an immediate refusal.
    const controls = Array.from(record.querySelectorAll('input, select, textarea, button'));
    const score = record.querySelector('[data-evaluation-field="score"]');
    score.focus();
    record.querySelector('input[type="radio"]')?.click();
    document.execCommand('insertText', false, '9');
    const values = Array.from(record.querySelectorAll('input, select, textarea'), (control) => [control.value, control.checked ?? null]);
    return controls.length > 0 && controls.every((control) => control.disabled) && document.activeElement !== score &&
      JSON.stringify(values) === JSON.stringify(before.map((entry) => entry.slice(0, 2)));
  })()`, `${name}-pending-input-blocked`);
}

/** A response keeps the submitted values; a save or refusal also restores each field's prior availability. */
async function assertSubmittedEvaluation(renderer, restoreDisabled, name) {
  at('evaluation-submitted-values');
  await assertRenderer(renderer, `(() => {
    const submitted = window.__j11EvaluationSubmit;
    const after = Array.from(document.querySelectorAll('.evaluation-record input, .evaluation-record select, .evaluation-record textarea'), (control) => [control.value, control.checked ?? null, control.disabled]);
    const same = JSON.stringify(after.map((entry) => entry.slice(0, 2))) === JSON.stringify(submitted.before.map((entry) => entry.slice(0, 2)));
    const restored = ${JSON.stringify(restoreDisabled)} === false || JSON.stringify(after.map((entry) => entry[2])) === JSON.stringify(submitted.before.map((entry) => entry[2]));
    delete window.__j11EvaluationSubmit;
    return same && restored;
  })()`, name);
}

/** Click a checkbox or a radio of the form, as a pointer would. */
async function tick(renderer, selector, name) {
  await assertRenderer(renderer, `(() => { const input = document.querySelector(${JSON.stringify(selector)}); if (!(input instanceof HTMLInputElement) || input.disabled) return false; input.click(); return true; })()`, name);
}
const item = (itemId) => `[data-screen="book-evaluation"] .evaluation-item[data-item-id="${itemId}"]`;
const risk = (riskId) => `[data-screen="book-evaluation"] .evaluation-risk[data-risk-id="${riskId}"]`;
const ITEM_LEGENDS = ['文学品质与作者声音 · 满分 20', '主题、价值与社会文化语境 · 满分 20', '结构、叙事逻辑与连贯 · 满分 20', '中文语言与表达 · 满分 20', '读者与市场潜力 · 满分 20'];

/** Open a Book with a manuscript from 书库 into its manuscript, then its 分析 (②A) from the 资料与记录 group, as J-16 does. */
async function openAnalysisOf(renderer, bookId, name) {
  await sidebarNavigate(renderer, SIDEBAR.destination('library'), `${name}-open-library`);
  await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, `${name}-landing`);
  await clickSelector(renderer, `[data-screen="landing"] button[data-book-id=${JSON.stringify(bookId)}]`, `${name}-book`);
  await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(bookId)}]')`, `${name}-manuscript`, 120_000);
  await sidebarNavigate(renderer, SIDEBAR.section('analysis'), `${name}-analysis-entry`);
  await waitFor(renderer, `document.querySelector('[data-screen="book-analysis"] .book-analysis[data-book-id=${JSON.stringify(bookId)}] .baseline-analysis-card')`, `${name}-analysis`);
}

/** Open the ordinary launch bar without creating a prepared task. */
async function prepareFirstBaseline(renderer, readiness, name) {
  void readiness;
  await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='available'`, `${name}-available`);
  await clickSelector(renderer, '.baseline-analysis-card [data-analysis-action="prepare"]', `${name}-prepare`);
  await waitFor(renderer, `document.querySelector('[data-task-launch-kind] [data-task-drawer-control="launch"]')?.disabled===false`, `${name}-launch-ready`);
}

/**
 * ②A 分析反馈 as the editor reads it: each item by its place with its judgment, how many it holds, its recorded line and its
 * toggle; the one open card, with its choices, whether its words and correction show, 记录反馈 and any refusal; the Book's
 * tally; and where focus is. Nothing of an item's own reading is read, so nothing of the manuscript is carried.
 */
const READ_FEEDBACK = `(() => {
  const card = document.querySelector('[data-screen="book-analysis"] .baseline-analysis-card');
  if (!(card instanceof HTMLElement)) return null;
  const metric = card.querySelector('.analysis-feedback-metric');
  const open = card.querySelector('.analysis-feedback-card');
  const shown = (node) => node instanceof HTMLElement && !node.hidden;
  const active = document.activeElement;
  return {
    items: Array.from(card.querySelectorAll('[data-analysis-item-key]'), (item) => [
      item.dataset.analysisItemKey, item.dataset.analysisFeedbackJudgment ?? null, item.dataset.analysisFeedbackSignals ?? null,
      item.querySelector(':scope > .analysis-feedback > .analysis-feedback-line')?.textContent ?? null,
      item.querySelector(':scope > .analysis-feedback > [data-analysis-action="open-feedback"]')?.textContent ?? null,
    ]),
    card: open === null ? null : {
      item: open.closest('[data-analysis-item-key]')?.dataset.analysisItemKey ?? null,
      judgments: Array.from(open.querySelectorAll('.analysis-feedback-judgments input'), (input) => [input.value, input.checked]),
      reasons: shown(open.querySelector('.analysis-feedback-reasons'))
        ? Array.from(open.querySelectorAll('.analysis-feedback-reasons label'), (label) => [label.querySelector('input')?.value ?? null, label.textContent, label.querySelector('input')?.checked ?? null])
        : null,
      other: shown(open.querySelector('.analysis-feedback-other')),
      correction: shown(open.querySelector('.analysis-feedback-correction')),
      record: open.querySelector('[data-analysis-action="record-feedback"]')?.disabled === false ? 'enabled' : 'disabled',
      refusal: open.querySelector('.analysis-feedback-refusal')?.textContent ?? null,
    },
    metric: metric === null || metric.dataset.metricJudged === undefined ? null : {
      judged: metric.dataset.metricJudged,
      lineage: metric.dataset.metricLineage ?? null,
      total: metric.querySelector('.analysis-feedback-total')?.textContent ?? null,
      dimensions: Array.from(metric.querySelectorAll('.analysis-feedback-dimensions li'), (item) => item.textContent),
      note: metric.querySelector('.analysis-feedback-note')?.textContent ?? null,
    },
    focus: active instanceof HTMLElement && active.closest('[data-analysis-item-key]') !== null
      ? [active.closest('[data-analysis-item-key]').dataset.analysisItemKey, active.dataset.analysisAction ?? active.dataset.analysisFeedbackField ?? (active instanceof HTMLInputElement ? active.value : active.tagName)]
      : null,
  };
})()`;
async function readFeedback(renderer, predicate, name) {
  const deadline = Date.now() + 60_000;
  let page = null;
  while (Date.now() < deadline) {
    page = await renderer.evaluate(READ_FEEDBACK).catch(() => null);
    if (page !== null && predicate(page)) return page;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  const error = journeyCheckFailure('J-11', name);
  error.detail = page;
  throw error;
}
const feedbackItem = (itemKey) => `[data-screen="book-analysis"] [data-analysis-item-key="${itemKey}"]`;
const rowOf = (page, itemKey) => page.items.find(([key]) => key === itemKey) ?? [];

// ---- the Mark surface, as J-05 acts on it (Issue #61, S26a) ---------------------------------------------------------------

// A hand on the manuscript: put a selection into a block by offset, right-click the way a pointer does, and act on the
// floating Mark surface by its data attributes. A block's durable text leaves out any preview's words.
const MARK_HELPERS = `(() => {
  if (window.__j11) return true;
  const editor = () => document.querySelector('[data-testid="manuscript-editor"]');
  const block = (id) => editor()?.querySelector('[data-block-id="' + id + '"]') ?? null;
  const durable = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => node.parentElement?.closest('[data-mark-preview]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    return nodes;
  };
  const point = (root, offset) => {
    let left = offset;
    for (const node of durable(root)) {
      if (left <= node.data.length) return [node, left];
      left -= node.data.length;
    }
    return null;
  };
  const layer = () => document.querySelector('.editorial-mark-layer');
  window.__j11 = {
    place: (id, from, to) => {
      const root = block(id);
      if (!root) return false;
      editor().focus();
      const start = point(root, from);
      const end = point(root, to);
      if (!start || !end) return false;
      const range = document.createRange();
      range.setStart(start[0], start[1]);
      range.setEnd(end[0], end[1]);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString().length === to - from;
    },
    rightClick: (element) => {
      if (!(element instanceof HTMLElement)) return false;
      const rect = element.getBoundingClientRect();
      const init = { bubbles: true, cancelable: true, button: 2, buttons: 2, clientX: rect.left + Math.min(10, rect.width / 2), clientY: rect.top + Math.min(24, rect.height / 2) };
      element.dispatchEvent(new MouseEvent('mousedown', init));
      element.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
      element.dispatchEvent(new MouseEvent('contextmenu', { ...init, buttons: 0 }));
      return true;
    },
    block,
    mark: (kind, id) => Array.from(block(id)?.querySelectorAll('.editorial-mark[data-mark-kind="' + kind + '"]') ?? []),
    menu: () => document.querySelector('.editorial-mark-menu-layer [data-mark-menu]'),
    item: (action) => document.querySelector('.editorial-mark-menu-layer [data-mark-menu] [data-mark-action="' + action + '"]'),
    card: () => layer()?.querySelector('[data-mark-card]') ?? null,
    composer: () => layer()?.querySelector('[data-mark-composer]') ?? null,
    act: (action) => {
      const control = layer()?.querySelector('[data-mark-card] [data-mark-action="' + action + '"], [data-mark-composer] [data-mark-action="' + action + '"]');
      if (!(control instanceof HTMLButtonElement) || control.disabled) return false;
      const more=control.closest('details.editorial-mark-more');
      if(more&&!more.open)more.querySelector('summary').click();
      control.click();
      return true;
    },
    write: (field, value) => {
      const input = layer()?.querySelector('[data-mark-field="' + field + '"]');
      if (!(input instanceof HTMLTextAreaElement)) return false;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    },
  };
  return true;
})()`;

/** A menu opened with the pointer: the editor reads a selection a tick after the page sets it, so it is asked again until it shows. */
async function rightClickUntil(renderer, prepare, target, ready, name) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    await assertRenderer(renderer, prepare, `${name}-prepare`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 80));
    await assertRenderer(renderer, `window.__j11.rightClick(${target})`, `${name}-right-click`);
    if (await renderer.evaluate(`Boolean(${ready})`)) return;
    await pressEscape(renderer);
    await new Promise((resolveWait) => setTimeout(resolveWait, 120));
  }
  throw journeyCheckFailure('J-11', name);
}
async function openSelectionMenu(renderer, blockId, from, to, name) {
  await rightClickUntil(
    renderer,
    `window.__j11.place(${JSON.stringify(blockId)}, ${from}, ${to})`,
    `window.__j11.block(${JSON.stringify(blockId)})`,
    `window.__j11.menu()?.dataset.markMenu === 'selection' && window.__j11.menu().textContent.includes('已选 ${to - from} 字')`,
    name,
  );
}
async function chooseMenuItem(renderer, action, name) {
  await assertRenderer(renderer, `(() => { const item = window.__j11.item(${JSON.stringify(action)}); if (!(item instanceof HTMLButtonElement) || item.disabled) return false; item.click(); return true; })()`, name);
}
/** A pointer puts the caret down before its click arrives, and the editor reads that caret a tick later; asked again until it has. */
async function openMarkCard(renderer, kind, blockId, name) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    await assertRenderer(renderer, `window.__j11.mark(${JSON.stringify(kind)}, ${JSON.stringify(blockId)}).length > 0 && window.__j11.place(${JSON.stringify(blockId)}, 0, 0)`, `${name}-caret`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 80));
    // ✎ 已改 (Issue #1411): a click on exact applied words brings their card forward in the 批注栏; the floating card opens from
    // the mark's own menu (打开修改建议).
    if (await renderer.evaluate(`(() => { const mark = window.__j11.mark(${JSON.stringify(kind)}, ${JSON.stringify(blockId)})[0]; return mark?.dataset.markStatus === 'applied' && mark.dataset.markAnchor === 'exact'; })()`)) {
      await assertRenderer(renderer, `window.__j11.rightClick(window.__j11.mark(${JSON.stringify(kind)}, ${JSON.stringify(blockId)})[0])`, `${name}-menu`);
      const menu = Date.now() + 1_500;
      while (Date.now() < menu && !(await renderer.evaluate(`window.__j11.item('open-card')?.disabled === false`))) await new Promise((resolveWait) => setTimeout(resolveWait, 50));
      await renderer.evaluate(`window.__j11.item('open-card')?.click()`);
    } else await assertRenderer(renderer, `window.__j11.mark(${JSON.stringify(kind)}, ${JSON.stringify(blockId)})[0].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) || true`, `${name}-click`);
    const settle = Date.now() + 1_500;
    while (Date.now() < settle) {
      if (await renderer.evaluate(`window.__j11.card()?.dataset.markKind === ${JSON.stringify(kind)}`)) return;
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
  }
  throw journeyCheckFailure('J-11', `${name}-card`);
}

/**
 * A 修改建议's card as the editor reads it after a decision: its reason's state; the one row asking why, with its question,
 * its chips (and whether any is pressed), `其他 / 自行输入` and how it ends; the reason recorded, with where it came from; the
 * editor's own `补充原因…` or `改原因…`; and where focus is. Nothing of the manuscript is read.
 */
const READ_DECISION = `(() => {
  const card = document.querySelector('.editorial-mark-layer [data-mark-card]');
  if (!(card instanceof HTMLElement)) return null;
  const yours = card.querySelector('[data-mark-region="disposition"]');
  const row = card.querySelector('[data-mark-reasons]');
  const reason = card.querySelector('[data-mark-reason]');
  const active = document.activeElement;
  return {
    state: yours?.dataset.markReasonState ?? null,
    applied: card.querySelector('[data-mark-application]') !== null,
    prompt: row === null ? null : {
      mode: row.dataset.markReasonMode ?? null,
      question: row.querySelector('p')?.textContent ?? null,
      chips: Array.from(row.querySelectorAll('[data-mark-reason-chip]'), (chip) => [chip.dataset.markReasonChip, chip.getAttribute('aria-pressed') === 'true']),
      own: row.querySelector('[data-mark-action="reason-own"]')?.textContent ?? null,
      end: row.querySelector('[data-mark-action="reason-dismiss"], [data-mark-action="reason-cancel"]')?.textContent ?? null,
    },
    reason: reason === null ? null : [reason.dataset.markReason ?? null, reason.textContent],
    reasonSource: card.querySelector('[data-mark-reason-source]')?.textContent ?? null,
    later: card.querySelector('[data-mark-action="reason-add"], [data-mark-action="reason-revise"]')?.textContent ?? null,
    focus: active instanceof HTMLElement && card.contains(active) ? (active.dataset.markReasonChip ?? active.dataset.markAction ?? active.tagName) : null,
  };
})()`;
async function readDecision(renderer, predicate, name) {
  const deadline = Date.now() + 60_000;
  let card = null;
  while (Date.now() < deadline) {
    card = await renderer.evaluate(READ_DECISION).catch(() => null);
    if (card !== null && predicate(card)) return card;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  const error = journeyCheckFailure('J-11', name);
  error.detail = card;
  throw error;
}

// ---- 质量与学习 › 学习准入 as the editor reads it (Issue #61, S26b) --------------------------------------------------------

/** One 待我处理 item as the editor reads it: its group, state, Book, object, pill and next step. */
const readAttentionItem = (selector) => `(() => {
  const item = document.querySelector(${JSON.stringify(selector)});
  if (!(item instanceof HTMLElement)) return null;
  return {
    group: item.closest('section.global-attention-group')?.dataset.attentionGroup ?? null,
    state: item.dataset.attentionState ?? null,
    book: item.querySelector('.global-attention-book')?.textContent ?? null,
    object: item.querySelector('.global-attention-object-name')?.textContent ?? null,
    pill: item.querySelector('.global-attention-pill')?.textContent ?? null,
    next: item.querySelector('.global-attention-next')?.textContent ?? null,
  };
})()`;

/**
 * 学习准入 as the editor reads it: each Book's heading and people, each material's kind, state and origin; the open Review
 * Card's heading, the heads of its excerpt lines and its last line, its facts, its choices and recommendation, the
 * consequence shown, 记录 and any refusal; and where focus is. The excerpt's manuscript words are never read.
 */
const READ_LEARNING = `(() => {
  const root = document.querySelector('[data-screen="quality-learning"] .learning-materials');
  if (!(root instanceof HTMLElement) || root.querySelector('.learning-basis') === null) return null;
  const card = root.querySelector('.learning-card');
  const active = document.activeElement;
  const kindOf = (node) => node?.dataset.materialKey?.split(':')[0] ?? null;
  const consequence = card?.querySelector('.learning-consequence');
  return {
    basis: root.querySelector('.learning-basis')?.textContent ?? null,
    books: Array.from(root.querySelectorAll('.learning-book'), (book) => ({
      bookId: book.dataset.bookId ?? null,
      heading: book.querySelector('h3')?.firstChild?.textContent ?? null,
      people: book.querySelector('.learning-people')?.textContent ?? null,
      materials: Array.from(book.querySelectorAll('li.learning-material'), (item) => [
        kindOf(item), item.dataset.learningState ?? null, item.querySelector('.learning-state')?.textContent ?? null,
        (item.querySelector('.learning-origin')?.textContent ?? '').split(' · 记录于')[0],
      ]),
    })),
    card: card === null ? null : {
      material: kindOf(card.closest('li.learning-material')),
      heading: card.querySelector('h4')?.textContent ?? null,
      excerptHeads: Array.from(card.querySelectorAll('.learning-excerpt li'), (line) => (line.textContent ?? '').split('：')[0]),
      excerptTail: card.querySelector('.learning-excerpt li:last-child')?.textContent ?? null,
      facts: Object.fromEntries(Array.from(card.querySelectorAll('[data-learning-fact]'), (fact) => [fact.dataset.learningFact, fact.dataset.learningFact === 'excerpt' ? null : fact.textContent])),
      choices: Array.from(card.querySelectorAll('.learning-choices input'), (input) => [input.value, input.checked, input.disabled]),
      recommended: card.querySelector('.learning-recommended')?.closest('label')?.querySelector('input')?.value ?? null,
      seriesReason: card.querySelector('.learning-series-reason')?.textContent ?? null,
      consequence: consequence instanceof HTMLElement && !consequence.hidden ? consequence.textContent : null,
      record: card.querySelector('[data-learning-action="record"]')?.disabled === false ? 'enabled' : 'disabled',
      refusal: card.querySelector('.learning-refusal')?.textContent ?? null,
    },
    focus: active instanceof HTMLElement && root.contains(active) ? [kindOf(active.closest('li.learning-material')), active.dataset.learningAction ?? active.tagName] : null,
  };
})()`;
async function readLearning(renderer, predicate, name) {
  const deadline = Date.now() + 60_000;
  let page = null;
  while (Date.now() < deadline) {
    page = await renderer.evaluate(READ_LEARNING).catch(() => null);
    if (page !== null && predicate(page)) return page;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  const error = journeyCheckFailure('J-11', name);
  error.detail = page;
  throw error;
}
const learningRow = (kind) => `[data-screen="quality-learning"] li.learning-material[data-material-key^="${kind}:"]`;

/**
 * 反馈历史 as the editor reads it (Issue #61, S26c): its note, what it says when nothing matches, each Book's heading and
 * people, each entry's origin, first line and reason, the people an entry names as its own, the filters' values and choices,
 * and where focus is.
 */
const READ_HISTORY = `(() => {
  const root = document.querySelector('[data-screen="quality-learning"] .feedback-history');
  if (!(root instanceof HTMLElement) || root.dataset.feedbackEntries === undefined) return null;
  const active = document.activeElement;
  return {
    note: root.querySelector('.feedback-history-note')?.textContent ?? null,
    none: root.querySelector('.feedback-history-none')?.textContent ?? null,
    books: Array.from(root.querySelectorAll('.feedback-book'), (book) => [book.querySelector('h3')?.firstChild?.textContent ?? null, book.querySelector('.feedback-people')?.textContent ?? null]),
    grouping: root.dataset.feedbackGrouping ?? null,
    groups: Array.from(root.querySelectorAll('.feedback-group'), (group) => [group.querySelector('h3')?.firstChild?.textContent ?? null, group.querySelectorAll('li.feedback-entry').length]),
    entryBooks: Array.from(root.querySelectorAll('li.feedback-entry'), (item) => item.querySelector('.feedback-entry-book')?.textContent ?? null),
    entries: Array.from(root.querySelectorAll('li.feedback-entry'), (item) => [item.dataset.feedbackOrigin ?? null, item.querySelector('.feedback-entry-description')?.textContent ?? null, item.querySelector('.feedback-entry-reason')?.textContent ?? null]),
    people: Array.from(root.querySelectorAll('li.feedback-entry'), (item) => item.querySelector('.feedback-entry-people')?.textContent ?? null),
    loading: root.querySelector('[data-feedback-filter]')?.dataset.disabled === 'true',
    filters: Object.fromEntries(Array.from(root.querySelectorAll('[data-feedback-filter]'), (group) => [group.dataset.feedbackFilter, [group.dataset.value, Array.from(group.querySelectorAll('[data-filter-value]'), (option) => option.textContent)]])),
    inputs: Object.fromEntries(['dimension', 'from', 'to'].map((name) => [name, root.querySelector('#feedback-filter-' + name)?.value ?? null])),
    unclassified: root.querySelector('#feedback-filter-unclassified')?.checked ?? false,
    dimensionDisabled: root.querySelector('#feedback-filter-dimension')?.disabled ?? false,
    dimensions: Array.from(root.querySelectorAll('#feedback-dimensions option'), (option) => option.value),
    next: root.querySelector('[data-feedback-action="next"]')?.disabled === false,
    reset: root.querySelector('[data-feedback-action="reset"]')?.disabled === false,
    focus: active instanceof HTMLElement && root.contains(active) ? (active.id || active.dataset.feedbackAction || active.tagName) : null,
  };
})()`;
async function readHistory(renderer, predicate, name) {
  const deadline = Date.now() + 60_000;
  let page = null;
  while (Date.now() < deadline) {
    page = await renderer.evaluate(READ_HISTORY).catch(() => null);
    if (page !== null && !page.loading && predicate(page)) return page;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  const error = journeyCheckFailure('J-11', name);
  error.detail = page;
  throw error;
}
const historyEntry = (condition) => `[data-screen="quality-learning"] li.feedback-entry${condition} [data-feedback-action="open"]`;

/**
 * 学习回溯 as the editor reads it (Issue #62, S27a): its note and the filters that wait, each Book's heading, each row's
 * material identity, standing, pill and downstream-use line; the selection bar; the open lineage's heading, steps in order
 * with their counts, its decisions newest first, its empty stages and actions; the remediation preview's four groups and
 * what it left out; the re-inclusion choice; any refusal; and where focus is. No excerpt word is read.
 */
const READ_AUDIT = `(() => {
  const root = document.querySelector('[data-screen="quality-learning"] .learning-audit');
  if (!(root instanceof HTMLElement) || root.dataset.learningAuditView === undefined) return null;
  const active = document.activeElement;
  const lineage = root.querySelector('.learning-lineage');
  const preview = root.querySelector('.learning-remediation-preview');
  const reinclude = root.querySelector('.learning-reinclude');
  const batch = root.querySelector('.learning-audit-batch');
  const enabled = (node) => node instanceof HTMLButtonElement && !node.disabled;
  return {
    view: root.dataset.learningAuditView,
    busy: Array.from(root.querySelectorAll('[data-learning-audit-action="back"], #learning-audit-query')).some((node) => node.disabled),
    note: root.querySelector('.learning-audit-note')?.textContent ?? null,
    later: root.querySelector('.learning-audit-later')?.textContent ?? null,
    none: root.querySelector('.learning-audit-none')?.textContent ?? null,
    books: Array.from(root.querySelectorAll('.learning-audit-book'), (book) => book.querySelector('h3')?.firstChild?.textContent ?? null),
    bookOptions: Array.from(root.querySelectorAll('#learning-audit-filter-book [data-filter-value]'), (option) => option.textContent),
    standingFilter: root.querySelector('#learning-audit-filter-standing')?.dataset.value ?? null,
    rows: Array.from(root.querySelectorAll('li.learning-audit-material'), (item) => [item.dataset.materialKey ?? null, item.dataset.learningStanding ?? null,
      item.querySelector('.learning-audit-standing')?.textContent ?? null, item.querySelector('.learning-audit-use')?.textContent ?? null,
      item.querySelector('.learning-audit-select') !== null]),
    batch: batch === null ? null : {
      selected: batch.querySelector('.learning-audit-selected')?.textContent ?? null,
      stop: enabled(batch.querySelector('[data-learning-audit-action="batch-stop"]')),
      mismatch: batch.querySelector('.learning-audit-mismatch')?.textContent ?? null,
    },
    lineage: lineage === null ? null : {
      key: lineage.dataset.materialKey ?? null,
      standing: lineage.dataset.learningStanding ?? null,
      heading: lineage.querySelector('h4')?.firstChild?.textContent ?? null,
      steps: Array.from(lineage.querySelectorAll('.learning-lineage-step'), (step) => [step.dataset.lineageStep, step.dataset.lineageCount ?? null, step.querySelector('h5')?.textContent ?? null]),
      decisions: Array.from(lineage.querySelectorAll('.learning-lineage-decision'), (item) => [item.dataset.decisionState, item.dataset.decisionVia,
        (item.querySelector('.learning-lineage-decision-line')?.textContent ?? '').split(' · ')[0], item.querySelector('.learning-lineage-decision-status')?.textContent ?? null]),
      empties: Array.from(lineage.querySelectorAll('.learning-lineage-empty'), (node) => node.textContent),
      forward: lineage.querySelector('.learning-lineage-forward-heading')?.textContent ?? null,
      why: lineage.querySelector('.learning-lineage-why')?.textContent ?? null,
      actions: Array.from(lineage.querySelectorAll('.learning-lineage-actions [data-learning-audit-action]'), (node) => node.dataset.learningAuditAction),
      details: [lineage.querySelector('.learning-audit-details summary')?.textContent ?? null, lineage.querySelector('.learning-audit-details')?.open ?? null],
      refusal: lineage.querySelector(':scope > .learning-audit-refusal')?.textContent ?? null,
    },
    preview: preview === null ? null : {
      included: Array.from(preview.querySelectorAll('.learning-remediation-included li'), (line) => line.textContent),
      groups: Array.from(preview.querySelectorAll('.learning-remediation-group'), (group) => [group.dataset.remediationGroup, group.dataset.remediationCount,
        group.querySelector('h5')?.textContent ?? null, group.querySelector('p')?.textContent ?? null]),
      leftOut: Array.from(preview.querySelectorAll('.learning-remediation-left-out li'), (line) => [line.dataset.leftOutReason, line.textContent]),
      confirm: enabled(preview.querySelector('[data-learning-audit-action="confirm"]')),
    },
    reinclude: reinclude === null ? null : {
      boundary: reinclude.querySelector('legend')?.textContent ?? null,
      choices: Array.from(reinclude.querySelectorAll('input'), (input) => [input.value, input.checked]),
      consequence: reinclude.querySelector('.learning-consequence:not([hidden])')?.textContent ?? null,
      record: enabled(reinclude.querySelector('[data-learning-audit-action="reinclude-record"]')),
    },
    focus: active instanceof HTMLElement && root.contains(active)
      ? [active.closest('[data-material-key]')?.dataset.materialKey ?? null, active.dataset.learningAuditAction ?? (active.dataset.learningAuditFilter === undefined ? active.tagName : 'filter:' + active.dataset.learningAuditFilter), active.closest('.learning-remediation-preview') !== null]
      : null,
  };
})()`;
async function readAudit(renderer, predicate, name) {
  const deadline = Date.now() + 60_000;
  let page = null;
  while (Date.now() < deadline) {
    page = await renderer.evaluate(READ_AUDIT).catch(() => null);
    if (page !== null && !page.busy && predicate(page)) return page;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  const error = journeyCheckFailure('J-11', name);
  error.detail = page;
  throw error;
}
const auditRow = (key) => `[data-screen="quality-learning"] li.learning-audit-material[data-material-key="${key}"]`;
// Issue #912: 审阅 Runs read 本社审阅偏好 versions now, so the audit no longer says no Task reads learning material; with no
// Run having read any in this Journey, every count stays 0 and every empty stage keeps its own words.
const AUDIT_WHY_EMPTY = '学习信号来自这条材料参与生成的本社审阅偏好版本，任务是实际参考这些版本的审阅；目前没有编辑撰写的候选或已启用记忆，并非被隐藏，模型自动归纳尚未提供。';
const AUDIT_STALE = '预览之后，这些学习材料或它们的准入决定有了变化；请重新查看影响，再决定。';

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
  let journeyCompleted = false;
  // 分析反馈's baseline needs a Main Editorial Role connection (Issue #94, S38), so J-11 owns the one synthetic credential
  // and its cleanup exactly as J-16 does: through the product while it answers, relaunched for cleanup when it does not, and
  // directly by its reference as the last resort.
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
      throw journeyCheckFailure('J-11', 'browser-close-unconfirmed');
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
      requireJourney(credentialReferenceForCleanup === undefined || credentialReferenceForCleanup === state.credentialReference, 'credential-cleanup-reference');
      credentialReferenceForCleanup = state.credentialReference;
    }
    if (state === null || state.credentialOperationState === 'missing') {
      credentialRemoved = true;
      return true;
    }
    await renderer.evaluate(`window.ai7.removeModelServiceCredential()`);
    const after = await renderer.evaluate(`window.ai7.getModelServiceSettings().then((settings)=>settings.roles.find((role)=>role.roleId==='main-editorial')?.connection??null)`);
    if (UUID_PATTERN.test(after?.credentialReference)) {
      requireJourney(credentialReferenceForCleanup === undefined || credentialReferenceForCleanup === after.credentialReference, 'credential-cleanup-reference');
      credentialReferenceForCleanup = after.credentialReference;
    }
    credentialRemoved = after === null || after.credentialOperationState === 'missing';
    requireJourney(credentialRemoved, 'credential-cleanup-state');
    return true;
  };
  const cleanup = () => (cleanupPromise ??= (async () => {
    if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-11', 'browser-cleanup-failed');
    if (credentialMutationReached && !credentialRemoved) {
      try {
        await removeCredentialThroughProduct();
      } catch (error) {
        credentialCleanupFailure ??= error;
      }
      if (!credentialRemoved && launchForCleanup !== undefined) {
        const closedForRetry = await closeOwnedBrowserForCleanup();
        if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-11', 'browser-cleanup-failed');
        if (closedForRetry) {
          try {
            await launchForCleanup({ forCleanup: true });
            await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true'`, 'credential-cleanup-ready');
            await removeCredentialThroughProduct();
          } catch (error) {
            credentialCleanupFailure ??= error;
          }
        }
      }
      if (!credentialRemoved) {
        if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-11', 'browser-cleanup-failed');
        const closedForFallback = await closeOwnedBrowserForCleanup();
        if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-11', 'browser-cleanup-failed');
        if (closedForFallback && credentialReferenceForCleanup === undefined && dataRoot !== undefined && runRoot !== undefined) {
          try {
            const recovered = await recoverSyntheticCredentialCleanupState('J-11', dataRoot, runRoot);
            if (recovered.kind === 'not-started' || recovered.kind === 'removed') credentialRemoved = true;
            else credentialReferenceForCleanup = recovered.credentialReference;
          } catch (error) {
            credentialCleanupFailure ??= error;
          }
        }
        if (closedForFallback && !credentialRemoved && credentialReferenceForCleanup !== undefined) {
          try {
            requireJourney(electronExecutableForCleanup !== undefined, 'credential-direct-cleanup-executable');
            await removeSyntheticCredentialWithElectron('J-11', electronExecutableForCleanup, productEnvironment(electronExecutableForCleanup), credentialReferenceForCleanup);
            credentialRemoved = true;
          } catch (error) {
            credentialCleanupFailure ??= error;
          }
        }
      }
    }
    if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-11', 'browser-cleanup-failed');
    const browserClosed = await closeOwnedBrowserForCleanup();
    if (!browserClosed) throw cleanupFailure ?? journeyCheckFailure('J-11', 'browser-cleanup-failed');
    const ownedLoopback = loopback ?? (loopbackAcquisition === undefined ? undefined : await loopbackAcquisition.catch(() => undefined));
    try { await ownedLoopback?.close(); } catch (error) { cleanupFailure ??= error; }
    loopback = undefined;
    if (credentialMutationReached && !credentialRemoved) {
      throw credentialCleanupFailure ?? journeyCheckFailure('J-11', 'credential-cleanup-failed');
    }
    const ownedRoot = runRoot ?? (runRootAcquisition === undefined ? undefined : await runRootAcquisition.catch(() => undefined));
    if (ownedRoot !== undefined) {
      if (syntheticSecret !== undefined && dataRoot !== undefined) {
        try { await assertSecretsAbsentFromDataRoot('J-11', dataRoot, [syntheticSecret]); } catch (error) { cleanupFailure ??= error; }
      }
      try {
        requireJourney(tempParent !== undefined && dirname(ownedRoot) === tempParent && basename(ownedRoot).startsWith('ai7-j11-e2e-') && (await realpath(ownedRoot)) === ownedRoot, 'cleanup-target');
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
    at('controller-loopback-sentinel');
    cancellation.throwIfRequested();
    loopbackAcquisition = createLoopbackSentinel();
    loopback = await loopbackAcquisition;
    cancellation.throwIfRequested();

    at('controller-imports');
    const denial = resolve(ROOT, 'dist', 'shared', 'network-denial.mjs');
    requireJourney(existsSync(denial), 'controller-network-denial-carrier');
    (await import(pathToFileURL(denial).href)).installNodeNetworkDenial();
    ({ electronExecutable } = await import('../tools/electron-runtime.mjs'));
    const { createCanonicalExternalDataRoot, ensureCanonicalDataDirectory } = await import(pathToFileURL(resolve(ROOT, 'dist', 'shared', 'data-root.mjs')).href);
    const { chromium } = await import('playwright-core');
    tempParent = await realpath(tmpdir());
    const checkout = await realpath(ROOT);
    requireJourney(!inside(checkout, tempParent) && !inside(tempParent, checkout), 'temp-boundary');
    cancellation.throwIfRequested();
    runRootAcquisition = mkdtemp(join(tempParent, 'ai7-j11-e2e-'));
    runRoot = await runRootAcquisition;
    // 审稿意见's DOCX is written here through the Save dialog's launch control (Issue #429, S81c).
    const draftExportsRoot = resolve(runRoot, 'exports');
    const draftExportPath = resolve(draftExportsRoot, DRAFT_FILE);
    cancellation.throwIfRequested();
    requireJourney(dirname(runRoot) === tempParent && basename(runRoot).startsWith('ai7-j11-e2e-'), 'temp-root');
    dataRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'data'), checkout);
    const shellRoot = await ensureCanonicalDataDirectory(dataRoot, 'shell');
    const executable = electronExecutable();
    electronExecutableForCleanup = executable;
    // J-10's unit hold, admitted under J-11 (#641): absent until feedback-pending-submit writes it, so nothing before is held.
    const unitHoldPath = resolve(runRoot, 'j11-unit-hold.txt');
    const navigationHoldPath = resolve(runRoot, 'j11-navigation-hold.txt');
    const sample1Bytes = await readFile(SAMPLE1_PATH);
    const sample1 = { sha256: createHash('sha256').update(sample1Bytes).digest('hex'), bytes: sample1Bytes.length };
    let modelFixtureIdentity = FIXTURE_IDENTITY;
    const launch = async ({ forCleanup = false, pickerPath = SAMPLE1_PATH } = {}) => {
      const args = [
        '--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--disable-domain-reliability',
        '--disable-sync', '--metrics-recording-only', '--no-first-run', '--remote-debugging-pipe', `--user-data-dir=${shellRoot}`,
        resolve(ROOT, 'dist', 'main', 'index.cjs'), '--data-root', dataRoot, '--launcher-pid', String(process.pid),
      ];
      // J-11's picker imports the manuscript its 评估 evaluates (Issue #429, S81a): one choice per window. The J-04 model
      // adapter runs the baseline 分析反馈 judges (Issue #94, S38), and J-10's unit hold keeps one Run in flight (#641). A
      // cleanup launch names none of them.
      if (!forCleanup) {
        // The calibration gate lowered to two Books (Issue #429, EVAL-011a; the Commander's ruling of 2026-10-10): the house offset
        // is proven over 评估旅程丙 and one more Book, with the product's own ten untouched in every other launch.
        args.push('--j11-picker-path', pickerPath, '--j04-model-adapter', modelFixtureIdentity, '--j10-unit-hold-path', unitHoldPath, '--j11-save-path', draftExportPath,
          '--j11-calibration-min-books', '2', '--j11-navigation-answer-hold-path', navigationHoldPath);
      }
      requireJourney(!args.some((argument) => /--inspect|--remote-debugging-port|^https?:|^wss?:/i.test(argument)), 'pipe-only-product-transport');
      if (!forCleanup) cancellation.throwIfRequested();
      const acquisition = chromium.launch({ executablePath: executable, headless: false, ignoreDefaultArgs: true, args, env: productEnvironment(executable), timeout: 60_000 });
      browserAcquisition = acquisition;
      const acquiredBrowser = await acquisition;
      attachProductOutput('J-11', acquiredBrowser, forCleanup ? 'cleanup' : 'launch');
      if (browserAcquisition === acquisition) {
        browser = acquiredBrowser;
        browserAcquisition = undefined;
      }
      if (!forCleanup) cancellation.throwIfRequested();
      renderer = await attachRenderer(acquiredBrowser);
      if (!forCleanup) cancellation.throwIfRequested();
      return renderer;
    };
    launchForCleanup = launch;
    const close = () => closeOwnedBrowser();

    at('renderer-api-boundary');
    await launch();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true'`, 'product-ready');
    // The renderer gains the one people command and nothing named like an account, a role grant or a permission.
    await assertRenderer(renderer, `typeof globalThis.process === 'undefined' && typeof globalThis.require === 'undefined' && typeof window.ai7.updateBookPeople === 'function' && !Object.keys(window.ai7).some((key) => /account|permission|login|grant/i.test(key))`, 'renderer-api-boundary');
    await renderer.send('Page.setBypassCSP', { enabled: true });
    try {
      const fetchRejected = await renderer.evaluate(`(async()=>{try{await fetch(${JSON.stringify(loopback.url)});return false}catch{return true}})()`);
      requireJourney(fetchRejected === true && loopback.healthy() && loopback.observedRequests() === 0, 'renderer-network-denial');
    } finally {
      await renderer.send('Page.setBypassCSP', { enabled: false });
    }

    at('first-book-created');
    const firstId = await createBook(renderer, FIRST.title, 'first-book');

    at('people-empty');
    // A new Book has no people yet: each field reads 未填写, and the section says what the people are for.
    await assertRenderer(renderer, `(() => {
      const section = document.querySelector(${JSON.stringify(peopleSection)});
      const values = Array.from(section.querySelectorAll('span[data-people-field]'), (dd) => dd.dataset.peopleField + ':' + dd.textContent);
      return section.querySelector('h3')?.textContent === '人员' && section.dataset.peopleVersion === '0' &&
        JSON.stringify(values) === '["authors:未填写","editors:未填写","related:未填写"]' &&
        section.querySelector('.book-people-line [data-people-action=edit]') !== null &&
        section.querySelector('[data-people-action="edit"]')?.textContent === '编辑人员…';
    })()`, 'people-empty-section');

    at('j14-people-keyboard');
    // Without a pointer: Enter on 编辑人员… opens the form at 作者, and Escape closes it with nothing saved and the focus
    // back on 编辑人员….
    const editButton = `${peopleSection} [data-people-action="edit"]`;
    const authorsInput = `${peopleSection} input[data-people-field="authors"]`;
    await assertRenderer(renderer, `(() => { const edit = document.querySelector(${JSON.stringify(editButton)}); if (!(edit instanceof HTMLButtonElement) || edit.disabled) return false; edit.focus(); return document.activeElement === edit; })()`, 'keyboard-edit-focused');
    await pressEnter(renderer);
    await waitFor(renderer, `document.activeElement === document.querySelector(${JSON.stringify(authorsInput)})`, 'keyboard-form-open', 10_000);
    await renderer.send('Input.insertText', { text: '临时' });
    await assertRenderer(renderer, `document.querySelector(${JSON.stringify(authorsInput)})?.value === '临时'`, 'keyboard-typed');
    await pressEscape(renderer);
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${peopleSection} form`)}) === null && document.activeElement === document.querySelector(${JSON.stringify(editButton)})`, 'keyboard-form-closed', 10_000);
    await assertRenderer(renderer, `document.querySelector(${JSON.stringify(peopleSection)})?.dataset.peopleVersion === '0' && document.querySelector(${JSON.stringify(`${peopleSection} span[data-people-field="authors"]`)})?.textContent === '未填写'`, 'keyboard-nothing-saved');

    at('people-form');
    // 编辑人员… opens the whole set in one form; a 相关人 row waits for both its role and its name.
    await clickSelector(renderer, editButton, 'people-edit');
    // Escape kept nothing: the form opens fresh from the saved set, at 作者.
    await waitFor(renderer, `document.querySelector(${JSON.stringify(authorsInput)})?.value === '' && document.activeElement === document.querySelector(${JSON.stringify(authorsInput)})`, 'people-form-fresh');
    await fill(renderer, authorsInput, PEOPLE.authors, 'people-authors');
    await fill(renderer, `${peopleSection} input[data-people-field="editors"]`, PEOPLE.editors, 'people-editors');
    await clickSelector(renderer, `${peopleSection} [data-people-action="addRelated"]`, 'people-add-related');
    await waitFor(renderer, `(() => { const native=document.querySelector(${JSON.stringify(`${peopleSection} .book-people-related-row[data-related-index="0"] select`)}); const trigger=native?.nextElementSibling; return native instanceof HTMLSelectElement && trigger?.matches('.ui-select-trigger') && !trigger.disabled && native.tabIndex===-1 && document.activeElement===trigger; })()`, 'people-related-row');
    await assertRenderer(renderer, `(() => {
      const save = document.querySelector(${JSON.stringify(`${peopleSection} [data-people-action="save"]`)});
      const reason = document.getElementById(save?.getAttribute('aria-describedby') ?? '');
      const options = Array.from(document.querySelectorAll(${JSON.stringify(`${peopleSection} .book-people-related-row select option`)}), (option) => option.textContent);
      return save instanceof HTMLButtonElement && save.disabled && reason?.textContent === '每位相关人都要选角色、填名字。' &&
        JSON.stringify(options) === '["选择角色","校对","美编","译者","外审专家","作者经纪","营销","其他"]';
    })()`, 'people-related-needs-role-and-name');
    await choose(renderer, `${peopleSection} .book-people-related-row[data-related-index="0"] select`, PEOPLE.relatedRole, 'people-related-role');
    await fill(renderer, `${peopleSection} .book-people-related-row[data-related-index="0"] input[data-people-field="related-name"]`, PEOPLE.relatedName, 'people-related-name');
    await assertRenderer(renderer, `document.querySelector(${JSON.stringify(`${peopleSection} [data-people-action="save"]`)})?.disabled === false`, 'people-save-ready');

    at('j14-people-zoom-200-reflow');
    // At 200% the form, its fields, its 相关人 group and row reflow into the width: nothing scrolls sideways.
    await renderer.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 800, deviceScaleFactor: 2, mobile: false });
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    await waitFor(renderer, `(() => { const root = document.documentElement; const parts = [document.querySelector(${JSON.stringify(peopleSection)}), ...document.querySelectorAll(${JSON.stringify(`${peopleSection} .book-people-field, ${peopleSection} .book-people-related, ${peopleSection} .book-people-related-row`)})]; return parts.length === 5 && parts.every((part) => part instanceof HTMLElement && part.scrollWidth <= part.clientWidth + 2) && root.scrollWidth <= root.clientWidth + 2; })()`, 'people-reflow-at-200', 10_000);
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await renderer.send('Emulation.clearDeviceMetricsOverride');

    at('j14-people-forced-colors');
    // Without colour the 相关人 group keeps its rule, the card its plain edge, and 保存人员 its outline.
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    await assertRenderer(renderer, `(() => {
      if (!matchMedia('(forced-colors: active)').matches) return false;
      const section = document.querySelector(${JSON.stringify(peopleSection)});
      const related = section?.querySelector('.book-people-related');
      const save = section?.querySelector('[data-people-action="save"]');
      return section instanceof HTMLElement && getComputedStyle(section).boxShadow === 'none' && getComputedStyle(section).borderTopStyle === 'solid' &&
        related instanceof HTMLElement && getComputedStyle(related).borderTopStyle === 'solid' && parseFloat(getComputedStyle(related).borderTopWidth) >= 1 &&
        save instanceof HTMLButtonElement && getComputedStyle(save).borderTopStyle === 'solid';
    })()`, 'people-rules-without-colour');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'none' }] });

    at('people-saved');
    await clickSelector(renderer, `${peopleSection} [data-people-action="save"]`, 'people-save');
    await waitFor(renderer, `${notice} === '人员已保存' && document.querySelector(${JSON.stringify(peopleSection)})?.dataset.peopleVersion === '1'`, 'people-recorded');
    await assertRenderer(renderer, `(() => {
      const section = document.querySelector(${JSON.stringify(peopleSection)});
      const values = Array.from(section.querySelectorAll('span[data-people-field]'), (dd) => dd.dataset.peopleField + ':' + dd.textContent);
      return JSON.stringify(values) === '["authors:周一、吴二","editors:郑三","related:校对 王四"]' && section.querySelector('form') === null &&
        section.querySelector('.book-people-line [data-people-action=edit]') !== null &&
        document.activeElement === section.querySelector('[data-people-action="edit"]');
    })()`, 'people-shown');
    const saved = await renderer.evaluate(`window.ai7.getBookOverview({ bookId: ${JSON.stringify(firstId)}, historyCursor: null }).then((overview) => overview.people)`);
    requireJourney(JSON.stringify([saved?.version, saved?.authors, saved?.editors, saved?.related]) === JSON.stringify([1, ['周一', '吴二'], ['郑三'], [{ roleId: 'proofreader', roleLabel: '校对', name: '王四' }]]), 'people-service-agrees', saved);

    at('people-unchanged');
    // The same set again records nothing and says so.
    await clickSelector(renderer, `${peopleSection} [data-people-action="edit"]`, 'people-edit-again');
    await clickSelector(renderer, `${peopleSection} [data-people-action="save"]`, 'people-save-again');
    await waitFor(renderer, `${notice} === '人员没有变化' && document.querySelector(${JSON.stringify(peopleSection)})?.dataset.peopleVersion === '1'`, 'people-unchanged-said');
    // Read here, while this window shows the Book, so the read binds nothing new.
    const peopleBefore = await renderer.evaluate(`window.ai7.getBookOverview({ bookId: ${JSON.stringify(firstId)}, historyCursor: null }).then((overview) => JSON.stringify(overview.people))`);
    requireJourney(typeof peopleBefore === 'string' && peopleBefore === JSON.stringify(saved), 'people-unchanged-recorded-nothing');

    at('second-book-created');
    await backToLibrary(renderer, 'first-book');
    const secondId = await createBook(renderer, SECOND.title, 'second-book');
    await backToLibrary(renderer, 'second-book');

    at('library-cards');
    // 书库's cards: the first Book names its 作者, 责编 and 相关人; the second, with none, names nobody.
    const cards = await renderer.evaluate(CARDS);
    requireJourney(JSON.stringify(cards) === JSON.stringify([
      { bookId: secondId, title: `${SECOND.title} · 尚无稿件`, people: null, related: null },
      { bookId: firstId, title: `${FIRST.title} · 尚无稿件`, people: '作者：周一、吴二 · 责编：郑三', related: '相关人：校对 王四' },
    ]), 'library-cards-name-the-people', cards);

    at('library-search');
    // 查找图书 by 作者, by 责编 and by 书名: the service keeps only the Books that hold the words.
    const byAuthor = await search(renderer, 'author', '吴二', 'search-author');
    requireJourney(JSON.stringify(byAuthor.map((card) => card.bookId)) === JSON.stringify([firstId]), 'search-by-author', byAuthor);
    await assertRenderer(renderer, `document.querySelector('.book-filter-line')?.textContent === '按作者查找「吴二」' && document.activeElement === document.querySelector('#book-filter-text')`, 'search-by-author-line');
    const byEditor = await search(renderer, 'editor', '郑三', 'search-editor', true);
    requireJourney(JSON.stringify(byEditor.map((card) => card.bookId)) === JSON.stringify([firstId]), 'search-by-editor', byEditor);
    const byTitle = await search(renderer, 'title', '乙', 'search-title');
    requireJourney(JSON.stringify(byTitle.map((card) => card.bookId)) === JSON.stringify([secondId]), 'search-by-title', byTitle);
    await choose(renderer, '#book-filter-field', 'author', 'search-none-field');
    await fill(renderer, '#book-filter-text', '无此人', 'search-none-text');
    await clickSelector(renderer, '[data-book-filter-action="find"]', 'search-none-find');
    await waitFor(renderer, `document.querySelector('.book-filter-none')?.textContent === '没有找到符合的图书。' && document.querySelectorAll('[data-screen="landing"] section.recent-work article.book-summary-item').length === 0`, 'search-none');
    await clickSelector(renderer, '[data-book-filter-action="clear"]', 'search-clear');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"] section.recent-work')?.dataset.bookFilter === 'none' && document.querySelectorAll('[data-screen="landing"] section.recent-work article.book-summary-item').length === 2 && ${notice} === '已显示全部图书'`, 'search-cleared');

    // #1519: a failed 查找图书 stands in the bar fixed to the bottom of the content area — a short line and a very long one, at both
    // window sizes, with the sidebar open and folded to icons. The bar is whole inside the window, wraps its words (a long one
    // scrolls inside the bar) and covers no control the page shows — the sidebar, its pinned 设置 row and every control of the
    // library; × only dismisses it. (With the Journey's Books the library does not scroll at these sizes, so the last line is
    // proved where a page scrolls with the bar showing: J-02's manuscript and J-12's import review.) The fault is armed apart
    // from the press, which is real pointer input.
    const LONG_FAILURE = '查找没有完成：本机业务服务暂时没有回答，请稍后再试；这条说明故意写得很长，用来确认它在窗口里自行折行，既不超出窗口，也不压住侧栏、侧栏底部的设置，或页面的最后一行。'.repeat(5);
    // The bar covers no control the page shows: every visible button, link, field, select and disclosure outside the bar lies
    // clear of its box, and a hit test at the control's centre lands on the control, not on the bar.
    const COVERED_CONTROLS = `Array.from(document.querySelectorAll('button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"]')).filter((node) => {
      const bar = document.querySelector('#persistence-status'); if (bar.contains(node) || !node.checkVisibility({ visibilityProperty: true })) return false;
      const r = node.getBoundingClientRect(), box = bar.getBoundingClientRect();
      if (!(r.width > 1 && r.height > 1 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth) || getComputedStyle(node).visibility === 'hidden') return false;
      const hit = document.elementFromPoint(Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2)));
      return !(r.right <= box.left + 0.5 || r.left >= box.right - 0.5 || r.bottom <= box.top + 0.5 || r.top >= box.bottom - 0.5) || (hit instanceof Element && bar.contains(hit));
    })`;
    const NO_CONTROL_COVERED = `${COVERED_CONTROLS}.length === 0`;
    const COVERED_DETAIL = `({ ...${statusBarOverlaps()}, covered: ${COVERED_CONTROLS}.slice(0, 6).map((node) => [node.tagName, String(node.className), ...['left', 'top', 'width', 'height'].map((key) => Math.round(node.getBoundingClientRect()[key]))]) })`;
    try {
      for (const [width, height] of [[1280, 800], [1008, 681]]) {
        await renderer.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        for (const [kind, failure] of [['short', `new Error('read failed')`], ['long', `${legacy081 ? `{ code: 'SERVICE_UNAVAILABLE', message: ${JSON.stringify(LONG_FAILURE)} }` : `new Error(${JSON.stringify(LONG_FAILURE)})`}`]]) {
          await fill(renderer, '#book-filter-text', '吴二', `library-error-${kind}-words`);
          // The next submit of the book filter has its read rejected, through the Journey's one-shot promise hook.
          await assertRenderer(renderer, `(() => {
            const arm = (event) => {
              if (!(event.target instanceof HTMLFormElement) || !event.target.classList.contains('book-filter')) return;
              document.removeEventListener('submit', arm, true);
              const original = Promise.prototype.then;
              Promise.prototype.then = function (success, failure) { Promise.prototype.then = original; return original.call(this, () => failure(${failure}), failure); };
            };
            document.addEventListener('submit', arm, true);
            return true;
          })()`, `library-error-${kind}-arm`);
          await pointerClick(renderer, waitFor, '[data-book-filter-action="find"]', `library-error-${kind}-find`);
          await waitFor(renderer, `(() => { const bar = document.querySelector('#persistence-status'); return bar instanceof HTMLElement && !bar.hidden && bar.dataset.tone === 'error' && bar.textContent.startsWith(${JSON.stringify(kind === 'short' ? '无法查找图书。' : '查找没有完成')}) && document.documentElement.dataset.statusBar === 'shown'; })()`, `library-error-${kind}-shown`);
          await waitFor(renderer, `innerWidth === ${width} && innerHeight === ${height} && ${statusBarClear()} && ${kind === 'long' ? "(() => { const bar = document.querySelector('#persistence-status'), line = bar.querySelector('.status-line'); return bar.getBoundingClientRect().height > 40 && bar.getBoundingClientRect().height <= innerHeight / 4 && line.scrollHeight > line.clientHeight; })()" : 'true'}`, `library-error-${kind}-in-view`, 10_000, statusBarOverlaps());
          for (const form of ['full', 'icons']) {
            if (form === 'icons') {
              await pointerClick(renderer, waitFor, '#sidebar-toggle', `library-error-${kind}-fold-sidebar`);
              await waitFor(renderer, `document.documentElement.dataset.sidebar === 'icons'`, `library-error-${kind}-folded`);
            }
            await waitFor(renderer, `${statusBarClear()} && ${NO_CONTROL_COVERED}`, `library-error-${kind}-${form}-covers-no-control`, 60_000, COVERED_DETAIL);
          }
          await pointerClick(renderer, waitFor, '#sidebar-toggle', `library-error-${kind}-open-sidebar`);
          await waitFor(renderer, `document.documentElement.dataset.sidebar !== 'icons'`, `library-error-${kind}-opened`);
          await pointerClick(renderer, waitFor, '#persistence-status .status-dismiss', `library-error-${kind}-dismiss`);
          await waitFor(renderer, `document.querySelector('#persistence-status')?.hidden === true && document.documentElement.dataset.statusBar === undefined`, `library-error-${kind}-dismissed`);
        }
      }
    } finally {
      await renderer.send('Emulation.clearDeviceMetricsOverride');
    }

    // #1519: a settings page opens as quietly as a Book page — neither its title nor its load line is a toast, and none covers the title.
    try {
      for (const [width, height] of [[1280, 800], [1008, 681]]) {
        await renderer.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await renderer.evaluate(QUIET_PROBE);
        await pointerClick(renderer, waitFor, SIDEBAR.settings, 'settings-quiet-open');
        await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'settings-quiet-hub');
        await click(renderer, '键盘与无障碍', 'settings-quiet-keyboard');
        await waitFor(renderer, `document.querySelector('[data-screen="keyboard"] [data-keyboard-command]')`, 'settings-quiet-keyboard-ready');
        await assertRenderer(renderer, `(() => {
          const probe = window.__j11QuietProbe; probe.stop(); delete window.__j11QuietProbe;
          const toast = document.querySelector('[data-toast]'); const title = document.querySelector('#context-title');
          if (!(title instanceof HTMLElement) || innerWidth !== ${width} || innerHeight !== ${height}) return false;
          const box = title.getBoundingClientRect(); const hit = document.elementFromPoint(box.left + Math.min(box.width, 40) / 2, box.top + box.height / 2);
          return box.width > 0 && probe.shown.every((text) => !['设置已打开', '键盘与无障碍', '已读取快捷键。'].includes(text)) && !(toast instanceof HTMLElement && !toast.hidden && toast.contains(hit));
        })()`, `settings-no-toast-over-title-${width}`);
        await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'settings-quiet-library');
        await waitFor(renderer, `document.querySelector('[data-screen="landing"] form.book-filter')`, 'settings-quiet-library-ready');
      }
    } finally {
      await renderer.send('Emulation.clearDeviceMetricsOverride');
    }

    // Hold the real request's completion callback until later navigation has acquired user input.
    // The Promise hook exists only during the synchronous click and is restored before any other work.
    for (const action of ['find', 'clear']) {
      if (action === 'clear') await search(renderer, 'author', '吴二', 'late-clear-setup');
      else await fill(renderer, '#book-filter-text', '吴二', 'late-find-words');
      await assertRenderer(renderer, `(() => {
        const original = Promise.prototype.then;
        const held = { release: null };
        window.__j11HeldSearch = held;
        try {
          Promise.prototype.then = function (success, failure) {
            Promise.prototype.then = original;
            return original.call(this,
              (value) => { held.release = () => success(value); },
              (error) => { held.release = () => failure(error); });
          };
          document.querySelector('[data-book-filter-action="${action}"]').click();
        } finally { Promise.prototype.then = original; }
        return true;
      })()`, `late-${action}-hold`);
      await waitFor(renderer, `typeof window.__j11HeldSearch?.release === 'function'`, `late-${action}-response-held`);
      await click(renderer, '新建图书', `late-${action}-navigate`);
      await fill(renderer, '#empty-book-title', '保留输入', `late-${action}-draft`);
      await assertRenderer(renderer, `(() => {
        window.__j11HeldSearch.release();
        delete window.__j11HeldSearch;
        return document.querySelector('[data-screen="book-create"] #empty-book-title')?.value === '保留输入';
      })()`, `late-${action}-keeps-destination`);
      await click(renderer, '取消', `late-${action}-cancel`);
      await waitFor(renderer, `document.querySelector('[data-screen="landing"] form.book-filter')`, `late-${action}-landing`);
    }

    // #1497: on the base, the late global-entry answer repaints over Knowledge.
    // Main holds only the acknowledgement, after ownership has already been revoked.
    at('navigation-late-answer');
    try {
      for (const [width, height] of [[1280, 800], [1008, 681]]) {
        await renderer.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await rm(`${navigationHoldPath}.held`, { force: true });
        await rm(`${navigationHoldPath}.released`, { force: true });
        await writeFile(navigationHoldPath, 'hold');
        await sidebarNavigate(renderer, SIDEBAR.destination('global-agent'), 'navigation-open-global');
        const deadline = Date.now() + 20_000;
        while (!existsSync(`${navigationHoldPath}.held`) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
        requireJourney(existsSync(`${navigationHoldPath}.held`), 'navigation-answer-held');
        await renderer.evaluate(QUIET_PROBE);
        await sidebarNavigate(renderer, SIDEBAR.destination('knowledge'), 'navigation-open-knowledge');
        await waitFor(renderer, `document.querySelector('[data-knowledge-home-ready="true"]')`, 'navigation-knowledge-open');
        // #1519: a page change says nothing in a toast: no toast named the page while it opened, and none covers its title.
        await assertRenderer(renderer, `(() => {
          const probe = window.__j11QuietProbe; probe.stop(); delete window.__j11QuietProbe;
          const toast = document.querySelector('[data-toast]'); const title = document.querySelector('#context-title');
          if (!(title instanceof HTMLElement) || innerWidth !== ${width} || innerHeight !== ${height}) return false;
          const box = title.getBoundingClientRect(); const hit = document.elementFromPoint(box.left + Math.min(box.width, 40) / 2, box.top + box.height / 2);
          return box.width > 0 && box.bottom <= innerHeight && !probe.shown.includes('知识库已打开') && !(toast instanceof HTMLElement && !toast.hidden && toast.contains(hit));
        })()`, `navigation-no-toast-over-title-${width}`);
        await renderer.evaluate(`window.__j11NavigationSnapshot = {screen:document.querySelector('#screen').firstElementChild,focus:document.activeElement,status:document.querySelector('#persistence-status').textContent}`);
        requireJourney(!existsSync(`${navigationHoldPath}.released`), 'navigation-still-held');
        await writeFile(navigationHoldPath, 'release');
        const releasedDeadline = Date.now() + 20_000;
        while (!existsSync(`${navigationHoldPath}.released`) && Date.now() < releasedDeadline) await new Promise((resolve) => setTimeout(resolve, 50));
        requireJourney(existsSync(`${navigationHoldPath}.released`), 'navigation-answer-released');
        // A subsequent ownership read crosses main after the released acknowledgement; two frames paint its microtasks.
        await renderer.evaluate(`(async () => {await window.ai7.getBookWorkbenchRoute();await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));})()`);
        await waitFor(renderer, `document.querySelector('[data-knowledge-home-ready="true"]')`, 'navigation-knowledge-ready');
        await assertRenderer(renderer, `(() => {
          const held=window.__j11NavigationSnapshot; delete window.__j11NavigationSnapshot;
          return document.querySelector('#screen').firstElementChild===held.screen && document.activeElement===held.focus &&
            document.querySelector('#persistence-status').textContent==='知识库已打开' && document.querySelector('[data-screen="knowledge-base"]');
        })()`, 'navigation-late-answer-keeps-page-focus-status');
        await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'navigation-restore-library');
        await waitFor(renderer, `document.querySelector('[data-screen="landing"] form.book-filter')`, 'navigation-library-restored');
      }
    } finally {
      await writeFile(navigationHoldPath, 'release');
      await renderer.evaluate(`delete window.__j11NavigationSnapshot`);
      await renderer.send('Emulation.clearDeviceMetricsOverride');
    }

    at('restart-keeps-people');
    // A restart moves nothing: the cards and the 工作概览 read the people exactly as saved.
    const booksBefore = await renderer.evaluate(`window.ai7.listBooks({ after: null }).then((page) => JSON.stringify(page))`);
    await close();
    renderer = await launch();
    await waitFor(renderer, `document.querySelector('[data-screen="landing"] section.recent-work article.book-summary-item')`, 'restart-library');
    const booksAfter = await renderer.evaluate(`window.ai7.listBooks({ after: null }).then((page) => JSON.stringify(page))`);
    requireJourney(typeof booksBefore === 'string' && booksAfter === booksBefore, 'restart-library-moved-nothing');
    requireJourney(JSON.stringify(await renderer.evaluate(CARDS)) === JSON.stringify(cards), 'restart-cards');
    await clickSelector(renderer, `[data-screen="landing"] section.recent-work article.book-summary-item button[data-book-id="${firstId}"]`, 'restart-open-first');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(peopleSection)})?.dataset.peopleVersion === '1'`, 'restart-overview');
    await assertRenderer(renderer, `JSON.stringify(Array.from(document.querySelectorAll(${JSON.stringify(`${peopleSection} span[data-people-field]`)}), (dd) => dd.textContent)) === '["周一、吴二","郑三","校对 王四"]'`, 'restart-overview-people');
    const peopleAfter = await renderer.evaluate(`window.ai7.getBookOverview({ bookId: ${JSON.stringify(firstId)}, historyCursor: null }).then((overview) => JSON.stringify(overview.people))`);
    requireJourney(peopleAfter === peopleBefore, 'restart-people-moved-nothing');

    at('person-identity');
    // 跨书的作者与责编 (#1934): the second Book is signed 周一 too. The equal name links nothing; one press confirms it, the person's
    // Books open from there, and 撤销 takes it back for that Book alone.
    const personCard = '[data-screen="book-overview"] .person-identity';
    const person = `${personCard} [data-person-signature="author:周一"]`;
    const personState = (state, words) => `document.querySelector(${JSON.stringify(person)})?.dataset.personState === ${JSON.stringify(state)} && document.querySelector(${JSON.stringify(`${person} .person-signature-line .field-note`)})?.textContent === ${JSON.stringify(words)}`;
    await backToLibrary(renderer, 'person-identity');
    await clickSelector(renderer, `[data-screen="landing"] section.recent-work article.book-summary-item button[data-book-id="${secondId}"]`, 'person-identity-second-book');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(peopleSection)})?.dataset.peopleVersion === '0' && document.querySelector('[data-screen="book-overview"] .book-overview')?.dataset.bookId === ${JSON.stringify(secondId)}`, 'person-identity-second-overview');
    await clickSelector(renderer, `${peopleSection} [data-people-action="edit"]`, 'person-identity-edit');
    await fill(renderer, `${peopleSection} input[data-people-field="authors"]`, '周一', 'person-identity-author');
    await clickSelector(renderer, `${peopleSection} [data-people-action="save"]`, 'person-identity-save');
    await waitFor(renderer, personState('unlinked', '未关联 · 别的书也有这个署名（1）'), 'person-identity-equal-name-links-nothing');
    await pointerClick(renderer, waitFor, `${person} [data-person-action="choose"]`, 'person-identity-choose');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${person} [data-person-candidate]`)})?.textContent.includes(${JSON.stringify(`《${FIRST.title}》也有这个署名`)})`, 'person-identity-candidate');
    await pointerClick(renderer, waitFor, `${person} [data-person-action="same"]`, 'person-identity-same');
    // The list stays at the Book just decided, and Enter pressed again there decides nothing more (#1958).
    const decided = `(() => { const row = document.querySelector(${JSON.stringify(`${person} [data-person-candidate]`)}); return row?.textContent.includes('已确认是同一个人') && document.activeElement === row; })()`;
    await waitFor(renderer, `${personState('confirmed', '已确认 · 另有 1 本书')} && ${decided}`, 'person-identity-confirmed-in-place');
    await pressEnter(renderer);
    await assertRenderer(renderer, decided, 'person-identity-repeated-enter');
    await pointerClick(renderer, waitFor, `${person} [data-person-action="profile"]`, 'person-identity-own-profile');
    await waitFor(renderer, `${personState('confirmed', '已确认 · 另有 1 本书')} && document.querySelectorAll(${JSON.stringify(`${person} [data-person-book]`)}).length === 2`, 'person-identity-confirmed');
    await assertRenderer(renderer, `(() => { const card = document.querySelector(${JSON.stringify(personCard)}); return card.scrollWidth <= card.clientWidth + 1 && !/[0-9a-f]{8}-[0-9a-f]{4}/u.test(card.textContent); })()`, 'person-identity-fits-and-names-no-identifier');
    // The first Book's own page finds the person as well. (`打开` there opens another Book in its own window, as everywhere.)
    await backToLibrary(renderer, 'person-identity-first');
    await clickSelector(renderer, `[data-screen="landing"] section.recent-work article.book-summary-item button[data-book-id="${firstId}"]`, 'person-identity-first-book');
    await waitFor(renderer, `document.querySelector('[data-screen="book-overview"] .book-overview')?.dataset.bookId === ${JSON.stringify(firstId)} && ${personState('confirmed', '已确认 · 另有 1 本书')}`, 'person-identity-found-by-person');
    await pointerClick(renderer, waitFor, `${person} [data-person-action="profile"]`, 'person-identity-profile');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${person} [data-person-book="${secondId}"]`)})?.textContent.includes(${JSON.stringify(`《${SECOND.title}》`)})`, 'person-identity-related-book');
    await pointerClick(renderer, waitFor, `${person} [data-person-action="withdraw"]`, 'person-identity-withdraw');
    await waitFor(renderer, personState('withdrawn', '已撤销 · 只按本书署名使用'), 'person-identity-withdrawn');

    // ---- ②C 评估 (Issue #429, plan slice S81a; editor-surfaces §5, V2-UX-EVAL-001 to EVAL-005, EVAL-007, EVAL-012) --------
    at('evaluation-book-imported');
    // A third Book from exact sample1: its 工作概览 says it has no 评估 yet, one step from the destination.
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'evaluation-library');
    const thirdId = await importSample1(renderer, THIRD.title, sample1, 'evaluation-import');
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'evaluation-import-overview');
    await waitFor(renderer, `document.querySelector('.book-evaluation-summary')?.dataset.evaluationState === 'empty'`, 'evaluation-summary-empty');
    await assertRenderer(renderer, `(() => { const summary = document.querySelector('.book-evaluation-summary'); return summary?.querySelector('h3')?.textContent === '评估' && summary.querySelector('p')?.textContent === '还没有评估。' && summary.querySelector('[data-evaluation-action="open"]')?.textContent === '打开评估'; })()`, 'evaluation-summary-words');

    await sidebarNavigate(renderer, SIDEBAR.section('findings'), 'findings-empty-open');
    await waitFor(renderer, `document.querySelector('.findings-center')?.dataset.findingsState==='ready'`, 'findings-empty-ready');
    await assertRenderer(renderer, `(() => { const root=document.querySelector('.findings-center'); return root.querySelectorAll(':scope > section').length===1 && root.querySelector('.findings-empty p')?.textContent==='还没有待处理的发现，发起审阅后会自动列在这里。' && root.querySelector('.findings-empty button')?.textContent==='新建审阅' && !root.querySelector('table, select, [data-list-position], [data-findings-filter]'); })()`, 'findings-empty-card');

    await clickSelector(renderer, '.findings-empty button', 'findings-empty-new-review');
    await waitFor(renderer, `document.querySelector('dialog.review-sheet')?.open===true`, 'findings-empty-review-sheet');
    await clickSelector(renderer, 'dialog.review-sheet [data-review-action="close-sheet"]', 'findings-empty-review-close');

    at('evaluation-open');
    await sidebarNavigate(renderer, SIDEBAR.section('evaluation'), 'evaluation-open');
    const opened = await readEvaluation(renderer, (page) => page.state === 'ready', 'evaluation-ready');
    requireJourney(opened.empty === '还没有评估报告：生成后，AI7 通读全稿，给出逐项评分与评语、原文依据、优缺点、下一步建议和市场分析。' && opened.start === '自行填写评估' &&
      opened.versions.length === 0 && opened.record === null, 'evaluation-empty', opened);

    await assertRenderer(renderer, `(() => { const host=document.querySelector('.evaluation'); return host.querySelectorAll(':scope > section').length===1 && !host.querySelector('.evaluation-consequences') && !host.querySelector('table, select, [data-list-position], .evaluation-readers-report') && !host.textContent.includes('允许参考'); })()`, 'evaluation-empty-card');
    // #1383: one stable page heading outside the empty card, one task status line, and no dangling drawer target.
    await assertRenderer(renderer, `(() => { const host=document.querySelector('.evaluation'); return host.querySelector(':scope > h2')?.textContent==='评估' && !host.querySelector('.evaluation-initial .state-term, [aria-controls="task-drawer"]'); })()`, 'evaluation-empty-heading-and-status');
    at('evaluation-start');
    // 开始评估: version 1 on r1, AI7's 初评 not yet there, every item unscored and no conclusion chosen.
    await assertRenderer(renderer, `(() => { document.querySelector('.evaluation-more > summary')?.click(); return true; })()`, 'evaluation-more');
    await clickSelector(renderer, '[data-evaluation-action="start"]', 'evaluation-start');
    const started = await readEvaluation(renderer, (page) => page.record !== null && page.focus === 'heading', 'evaluation-started');
    requireJourney(started.record.heading === '第 1 版 · 编辑评分中' && started.record.revision === '评估的是修订版 r1' &&
      started.record.ai7 === '这一版不是从评估报告开始的：由你打分' && started.record.total === '总分 0 / 100 · 还有 5 项没有打分' &&
      JSON.stringify(started.record.items.map(([, legend, score]) => [legend, score])) === JSON.stringify(ITEM_LEGENDS.map((legend) => [legend, ''])) &&
      started.record.conclusions.every(([, checked]) => checked === false) && JSON.stringify(started.record.actions) === JSON.stringify(['保存修改', '定稿']) &&
      started.startReason === '第 1 版还没有定稿；定稿后才能重新评估。', 'evaluation-started-words', started);
    await waitFor(renderer, `${notice} === '已开始第 1 版评估。'`, 'evaluation-started-status', 10_000);

    at('evaluation-score');
    // A score the scale does not admit shows no band, counts for nothing and says why until it is corrected (Issue #638).
    const literaryScore = `${item('literary-quality')} [data-evaluation-field="score"]`;
    const literaryInvalid = `document.querySelector(${JSON.stringify(`${item('literary-quality')} .evaluation-score-invalid`)})`;
    await fill(renderer, literaryScore, '25', 'evaluation-score-inadmissible');
    const inadmissible = await readEvaluation(renderer, (page) => page.record?.items[0]?.[2] === '25', 'evaluation-score-inadmissible-read');
    requireJourney(inadmissible.record.items[0][3] === null && inadmissible.record.total === '总分 0 / 100 · 还有 5 项没有打分' &&
      await renderer.evaluate(`${literaryInvalid}?.hidden === false && ${literaryInvalid}.textContent === '得分要在 0 到 20 之间，按整分或半分填写；这个得分不计入总分，也不能保存。' && document.querySelector(${JSON.stringify(literaryScore)})?.getAttribute('aria-invalid') === 'true'`),
      'evaluation-score-inadmissible-words', inadmissible.record);
    // Every item 不评 leaves nothing scored: 定稿 waits and says why, as the Owner answered on #638.
    const everyItem = ['literary-quality', 'theme-and-context', 'structure-and-coherence', 'chinese-language', 'readers-and-market'];
    const notRatedBox = (itemId) => `${item(itemId)} [data-evaluation-field="not-rated"]`;
    for (const itemId of everyItem) await tick(renderer, notRatedBox(itemId), `evaluation-all-not-rated-${itemId}`);
    await waitFor(renderer, `(() => { const finalize = document.querySelector('[data-screen="book-evaluation"] [data-evaluation-action="finalize"]'); const note = document.querySelector('[data-screen="book-evaluation"] .evaluation-finalize-blocked'); return finalize instanceof HTMLButtonElement && finalize.disabled && note instanceof HTMLElement && !note.hidden && note.textContent === '至少要给一项打分才能定稿。' && finalize.getAttribute('aria-describedby') === note.id; })()`, 'evaluation-all-not-rated-waits', 10_000);
    for (const itemId of everyItem) await tick(renderer, notRatedBox(itemId), `evaluation-all-not-rated-undo-${itemId}`);
    await waitFor(renderer, `document.querySelector('[data-screen="book-evaluation"] [data-evaluation-action="finalize"]')?.disabled === false && document.querySelector('[data-screen="book-evaluation"] .evaluation-finalize-blocked')?.hidden === true`, 'evaluation-finalize-open-again', 10_000);
    // Four items scored, half points allowed; the fifth 不评 with its reason, leaving the total out of 80; each band shown.
    for (const [itemId, score] of [['literary-quality', '18'], ['theme-and-context', '16.5'], ['structure-and-coherence', '15'], ['chinese-language', '17']]) {
      await fill(renderer, `${item(itemId)} [data-evaluation-field="score"]`, score, `evaluation-score-${itemId}`);
    }
    await assertRenderer(renderer, `${literaryInvalid}?.hidden === true && !document.querySelector(${JSON.stringify(literaryScore)})?.hasAttribute('aria-invalid')`, 'evaluation-score-corrected');
    await tick(renderer, `${item('readers-and-market')} [data-evaluation-field="not-rated"]`, 'evaluation-not-rated');
    await fill(renderer, `${item('readers-and-market')} [data-evaluation-field="not-rated-reason"]`, '市场资料尚未收集。', 'evaluation-not-rated-reason');
    const scoredPage = await readEvaluation(renderer, (page) => page.record?.total === '总分 66.5 / 80 · 优秀（1 项不评）', 'evaluation-total');
    requireJourney(JSON.stringify(scoredPage.record.items.map(([, , score, band, notRated]) => [score, band, notRated])) === JSON.stringify([
      ['18', '卓越', false], ['16.5', '优秀', false], ['15', '优秀', false], ['17', '优秀', false], ['', null, true],
    ]), 'evaluation-bands', scoredPage.record.items);
    // A 高 risk nobody reviewed keeps 推荐出版 closed, with why; a person's review opens it.
    await tick(renderer, `${risk('facts-and-sources')} input[value="low"]`, 'evaluation-risk-facts');
    await tick(renderer, `${risk('law-rights-ethics-policy')} input[value="high"]`, 'evaluation-risk-legal');
    await fill(renderer, `${risk('law-rights-ethics-policy')} [data-evaluation-field="statement"]`, '书中写到真实人物，需要法务看过。', 'evaluation-risk-statement');
    const capped = await readEvaluation(renderer, (page) => page.record?.blocked === true, 'evaluation-capped');
    requireJourney(JSON.stringify(capped.record.conclusions) === JSON.stringify([['recommend', false, true], ['revise', false, false], ['defer', false, false], ['reject', false, false]]),
      'evaluation-recommend-waits', capped.record.conclusions);
    await tick(renderer, `${risk('law-rights-ethics-policy')} [data-evaluation-field="reviewed"]`, 'evaluation-risk-reviewed');
    const reviewed = await readEvaluation(renderer, (page) => page.record?.blocked === false, 'evaluation-uncapped');
    requireJourney(reviewed.record.conclusions[0][2] === false, 'evaluation-recommend-open', reviewed.record.conclusions);
    // #1374: temporary risk conditions suspend the effective values without erasing the editor's choices.
    await tick(renderer, '[data-screen="book-evaluation"] .evaluation-conclusion [data-conclusion="recommend"] input', 'evaluation-memory-recommend');
    await tick(renderer, `${risk('law-rights-ethics-policy')} input[value="medium"]`, 'evaluation-memory-medium');
    await assertRenderer(renderer, `document.querySelector('${risk('law-rights-ethics-policy')} [data-evaluation-field="reviewed"]').checked && document.querySelector('${risk('law-rights-ethics-policy')} [data-evaluation-field="reviewed"]').disabled`, 'evaluation-memory-reviewed-suspended');
    await tick(renderer, `${risk('law-rights-ethics-policy')} input[value="high"]`, 'evaluation-memory-high');
    await assertRenderer(renderer, `document.querySelector('${risk('law-rights-ethics-policy')} [data-evaluation-field="reviewed"]').checked && document.querySelector('.evaluation-conclusion [data-conclusion="recommend"] input').checked`, 'evaluation-memory-reviewed-restored');
    await tick(renderer, `${risk('law-rights-ethics-policy')} [data-evaluation-field="reviewed"]`, 'evaluation-memory-unreviewed');
    await assertRenderer(renderer, `document.querySelector('.evaluation-conclusion [data-conclusion="recommend"] input').disabled && document.querySelector('.evaluation-conclusion [data-conclusion="recommend"] input').checked`, 'evaluation-memory-recommend-suspended');
    await tick(renderer, `${risk('law-rights-ethics-policy')} [data-evaluation-field="reviewed"]`, 'evaluation-memory-rereviewed');
    await assertRenderer(renderer, `!document.querySelector('.evaluation-conclusion [data-conclusion="recommend"] input').disabled && document.querySelector('.evaluation-conclusion [data-conclusion="recommend"] input').checked`, 'evaluation-memory-recommend-restored');
    await tick(renderer, '[data-screen="book-evaluation"] .evaluation-conclusion [data-conclusion="revise"] input', 'evaluation-conclusion');
    await fill(renderer, '[data-screen="book-evaluation"] .evaluation-lists [data-evaluation-field="readiness"]', '第三章结尾需要重写', 'evaluation-readiness');
    await submitEvaluationWithPendingInput(renderer, 'save', 'evaluation-save');
    await waitFor(renderer, `${notice} === '评估已保存。'`, 'evaluation-saved-status');
    await assertSubmittedEvaluation(renderer, true, 'evaluation-save-keeps-submitted-draft');
    const savedPage = await readEvaluation(renderer, (page) => page.record?.entries === '2', 'evaluation-saved');
    requireJourney(JSON.stringify(savedPage.versions) === JSON.stringify(['第 1 版 · 编辑评分中 · 修订版 r1 · 总分 66.5 / 80 · 优秀（1 项不评） · 修改后再议']) &&
      savedPage.record.conclusions[1][1] === true && savedPage.focus === 'save', 'evaluation-saved-words', savedPage);

    at('evaluation-finalize');
    await submitEvaluationWithPendingInput(renderer, 'finalize', 'evaluation-missing-low-statement');
    await waitFor(renderer, `${status} === '定稿前，要写明「事实与来源」的风险说明。'`, 'evaluation-low-statement-refused');
    await assertSubmittedEvaluation(renderer, true, 'evaluation-refusal-restores-draft-controls');
    await readEvaluation(renderer, (page) => page.record?.state === 'editing' && page.record.entries === '2', 'evaluation-refusal-keeps-draft');
    // Issue #1710's class on 评估: the refusal stands above the sticky action bar, never over it. Every button of the bar is whole in
    // the window and the topmost thing at its own centre, and a real press on one works while the refusal still shows.
    const evaluationBar = '[data-screen="book-evaluation"] .evaluation-record .evaluation-action-bar';
    const barButtonsReachable = `(() => { const buttons = Array.from(document.querySelector(${JSON.stringify(evaluationBar)})?.querySelectorAll('button') ?? []).filter((button) => button.checkVisibility());
      return buttons.length >= 3 && buttons.every((button) => { const r = button.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }); })()`;
    try { await waitFor(renderer, `${status} === '定稿前，要写明「事实与来源」的风险说明。' && ${statusBarClear([evaluationBar])} && ${barButtonsReachable}`, 'evaluation-refusal-clear-of-the-action-bar', 10_000); }
    catch { requireJourney(false, 'evaluation-refusal-clear-of-the-action-bar', await renderer.evaluate(statusBarOverlaps([evaluationBar]))); }
    await pointerClick(renderer, waitFor, `${evaluationBar} [data-evaluation-action="copy-report"]`, 'evaluation-copy-under-refusal', { scroll: false });
    await waitFor(renderer, `${notice} === '评估报告已复制。'`, 'evaluation-copied-under-refusal', 10_000);
    await fill(renderer, `${risk('facts-and-sources')} [data-evaluation-field="statement"]`, '已核对事实和来源，未发现未解决问题。', 'evaluation-low-risk-statement');
    // 定稿: the version reads as it was, with the actor and the time, and 重新评估 begins the next.
    await submitEvaluationWithPendingInput(renderer, 'finalize', 'evaluation-finalize');
    await waitFor(renderer, `${notice} === '第 1 版评估已定稿。'`, 'evaluation-finalized-status');
    await assertSubmittedEvaluation(renderer, false, 'evaluation-finalize-keeps-submitted-draft');
    const finalizedPage = await readEvaluation(renderer, (page) => page.record?.state === 'finalized', 'evaluation-finalized');
    requireJourney(finalizedPage.record.heading === '第 1 版 · 定稿' && (finalizedPage.record.finalized ?? '').startsWith('定稿 · 本机编辑 · ') &&
      finalizedPage.record.allDisabled === true && finalizedPage.record.actions.length === 0 && finalizedPage.start === '重新评估' &&
      finalizedPage.record.total === '总分 66.5 / 80 · 优秀（1 项不评）', 'evaluation-finalized-words', finalizedPage.record);

    at('evaluation-from-manuscript');
    // 评估 is one of the manuscript's 工作 destinations (IA-012, editor-surfaces §0.3): from 评估's own 打开稿件, the manuscript's
    // 工作 group reads 审阅 · 评估 · 交付物, and its 评估 opens the version just finalized.
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'evaluation-open-manuscript');
    await waitFor(renderer, `document.querySelector('.editor-shell [data-testid="manuscript-editor"] > [data-block-id]') !== null && document.querySelector('#app-sidebar [data-nav-book-section="evaluation"]') !== null`, 'evaluation-manuscript-ready', 60_000);
    await sidebarNavigate(renderer, SIDEBAR.section('evaluation'), 'evaluation-work-group-entry');
    const returned = await readEvaluation(renderer, (page) => page.state === 'ready' && page.record?.state === 'finalized', 'evaluation-from-manuscript-ready');
    requireJourney(returned.record.heading === '第 1 版 · 定稿' && returned.start === '重新评估' && returned.versions.length === 1, 'evaluation-from-manuscript-words', returned);

    at('evaluation-reevaluate');
    // 重新评估: version 2 begins from 定稿's scores but not its conclusion, which the editor decides again for this text; one
    // moved item shows against version 1.
    await clickSelector(renderer, '[data-evaluation-action="start"]', 'evaluation-again');
    const again = await readEvaluation(renderer, (page) => page.record?.heading === '第 2 版 · 编辑评分中', 'evaluation-again-started');
    requireJourney(JSON.stringify(again.record.items.map(([, , score]) => score)) === JSON.stringify(['18', '16.5', '15', '17', '']) &&
      JSON.stringify(again.record.comparison) === JSON.stringify(['与第 1 版相比', '总分：66.5 / 80 → 66.5 / 80', '结论：修改后再议 → 结论未定']), 'evaluation-again-seeded', again.record);
    await fill(renderer, `${item('literary-quality')} [data-evaluation-field="score"]`, '19', 'evaluation-again-score');
    await clickSelector(renderer, '[data-evaluation-action="save"]', 'evaluation-again-save');
    const compared = await readEvaluation(renderer, (page) => page.record?.entries === '2' && page.record.comparison?.length === 4, 'evaluation-compared');
    requireJourney(JSON.stringify(compared.record.comparison) === JSON.stringify(['与第 1 版相比', '文学品质与作者声音：18 → 19', '总分：66.5 / 80 → 67.5 / 80', '结论：修改后再议 → 结论未定']) &&
      compared.versions.length === 2 && compared.versions[1] === '第 1 版 · 定稿 · 修订版 r1 · 总分 66.5 / 80 · 优秀（1 项不评） · 修改后再议', 'evaluation-compared-words', compared);
    // Version 1 asked for with an unsaved score keeps it: 留在这一版 comes first, and only the named discard opens it (Issue #638).
    const openVersion = (nth) => `[data-screen="book-evaluation"] .evaluation-version-list li:nth-child(${nth}) [data-evaluation-action="open-version"]`;
    await fill(renderer, `${item('literary-quality')} [data-evaluation-field="score"]`, '20', 'evaluation-unsaved-score');
    await clickSelector(renderer, openVersion(2), 'evaluation-unsaved-open-first');
    await waitFor(renderer, `document.querySelector('.evaluation-unsaved p')?.textContent === '第 2 版有未保存的修改；打开第 1 版会放弃这些修改。' && document.activeElement?.dataset.evaluationAction === 'stay' && document.querySelector('[data-evaluation-action="discard-and-open"]')?.textContent === '放弃修改并打开第 1 版'`, 'evaluation-unsaved-asks', 10_000);
    await clickSelector(renderer, '[data-evaluation-action="stay"]', 'evaluation-unsaved-stay');
    const stayed = await readEvaluation(renderer, (page) => page.record?.heading === '第 2 版 · 编辑评分中' && page.record.items[0][2] === '20', 'evaluation-unsaved-stayed');
    requireJourney(await renderer.evaluate(`document.querySelector('.evaluation-unsaved') === null && document.activeElement === document.querySelector('.evaluation-record h3')`), 'evaluation-unsaved-kept', stayed.record.items);
    await clickSelector(renderer, openVersion(2), 'evaluation-unsaved-open-again');
    await clickSelector(renderer, '[data-evaluation-action="discard-and-open"]', 'evaluation-unsaved-discard');
    await readEvaluation(renderer, (page) => page.record?.heading === '第 1 版 · 定稿', 'evaluation-discarded-opens-first');
    await clickSelector(renderer, openVersion(1), 'evaluation-back-to-second');
    await readEvaluation(renderer, (page) => page.record?.heading === '第 2 版 · 编辑评分中' && page.record.items[0][2] === '19', 'evaluation-discard-left-saved');

    at('j14-evaluation-reflow-forced-colors');
    // At 200% the version, its items and risks reflow into the width; under forced colours each keeps its border.
    await renderer.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 800, deviceScaleFactor: 2, mobile: false });
    // The sidebar shows icons only at this width, every row keeping its name (Issue #934; §0.3).
    await waitFor(renderer, SIDEBAR_ICONS_ONLY, 'sidebar-icons-only', 10_000);
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    await waitFor(renderer, `(() => { const root = document.documentElement; const parts = [document.querySelector('.evaluation-record'), ...document.querySelectorAll('.evaluation-item, .evaluation-risk, .evaluation-conclusion')]; return parts.length === 9 && parts.every((part) => part instanceof HTMLElement && part.scrollWidth <= part.clientWidth + 2) && root.scrollWidth <= root.clientWidth + 2; })()`, 'evaluation-reflow', 10_000);
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await renderer.send('Emulation.clearDeviceMetricsOverride');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    await assertRenderer(renderer, `(() => {
      if (!matchMedia('(forced-colors: active)').matches) return false;
      const parts = [document.querySelector('.evaluation-record'), document.querySelector('.evaluation-item'), document.querySelector('.evaluation-risk'), document.querySelector('.evaluation-conclusion')];
      return parts.every((part) => part instanceof HTMLElement && getComputedStyle(part).borderTopStyle === 'solid');
    })()`, 'evaluation-forced-colors');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'none' }] });

    at('evaluation-overview-and-profile');
    // 工作概览 names the version on show in one line; 知识库 › 评估方案 names the profile and counts its use.
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'evaluation-overview');
    await waitFor(renderer, `document.querySelector('.book-evaluation-summary')?.dataset.evaluationState === 'editing' && document.querySelector('.book-evaluation-summary p')?.textContent === '第 2 版 · 编辑评分中 · 修订版 r1 · 总分 67.5 / 80 · 优秀（1 项不评）'`, 'evaluation-overview-line');
    // J-14 dark pass (#935): 深色 through 设置 › 外观, this screen checked, then 跟随系统 again; back through the sidebar.
    await runJ14DarkPass({ renderer, journey: 'J-11', at, representative: '#screen[data-screen="book-overview"] > .page-content', returnTo: SIDEBAR.section('overview') });
    await waitFor(renderer, `document.querySelector('.book-evaluation-summary')?.dataset.evaluationState === 'editing' && document.querySelector('.book-evaluation-summary p')?.textContent === '第 2 版 · 编辑评分中 · 修订版 r1 · 总分 67.5 / 80 · 优秀（1 项不评）'`, 'evaluation-overview-line-after-dark-pass');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'evaluation-profile-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'evaluation-profile-landing');
    await sidebarNavigate(renderer, SIDEBAR.destination('knowledge'), 'evaluation-profile-knowledge');
    await waitFor(renderer, `document.querySelector('[data-screen="knowledge-base"] .knowledge-base')`, 'evaluation-profile-knowledge-open');
    await openKnowledgeCard(renderer, 'evaluation', '评估方案', 'evaluation-profile-tab');
    await waitFor(renderer, `document.querySelector('.knowledge-base')?.dataset.knowledgeTab === 'evaluation' && document.querySelector('.evaluation-profile') !== null`, 'evaluation-profile-painted');
    const profile = await renderer.evaluate(`(() => { const card = document.querySelector('.evaluation-profile'); return { title: card.querySelector('h3')?.textContent, pill: card.querySelector('.evaluation-profile-pill')?.textContent, use: card.querySelector('.evaluation-profile-use')?.textContent, items: Array.from(card.querySelectorAll('.evaluation-profile-items li'), (item) => item.textContent), bands: card.querySelectorAll('.evaluation-profile-bands li').length, risks: card.querySelector('.evaluation-profile-risks')?.textContent, conclusions: card.querySelector('.evaluation-profile-conclusions')?.textContent }; })()`);
    requireJourney(JSON.stringify(profile) === JSON.stringify({
      title: '审稿评估方案', pill: '第 1 版 · AI7 内置默认', use: '已用于 1 本书的 2 版评估', items: ITEM_LEGENDS, bands: 5,
      risks: '事实与来源、法律、权利、伦理与出版政策', conclusions: '推荐出版 · 修改后再议 · 暂缓 · 不推荐',
    }), 'evaluation-profile-words', profile);
    const service = await renderer.evaluate(`window.ai7.inspectEvaluationProfiles().then((projection) => projection.profiles.map((entry) => [entry.records, entry.books]))`);
    requireJourney(JSON.stringify(service) === JSON.stringify([[2, 1]]) && typeof thirdId === 'string', 'evaluation-profile-service', service);

    // ---- ②A 分析反馈 (Issue #94, plan slice S38; V2-UX-ANALYSIS-023, ANALYSIS-024, FDBK-005 to FDBK-008) ----------------
    at('feedback-prerequisites');
    // The analysis's prerequisites through the product's own setup, as J-16 makes them: the editorial workspace profile at
    // Revision 2 for 评估旅程丙, and one Main Editorial Role connection whose synthetic credential is saved and removed
    // again, so only its reference is recorded — the J-04 adapter's route sends nothing and needs no credential.
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'feedback-knowledge-back');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'feedback-landing');
    await clickSelector(renderer, `[data-screen="landing"] button[data-book-id=${JSON.stringify(thirdId)}]`, 'feedback-book');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(thirdId)}]')`, 'feedback-manuscript', 120_000);
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'feedback-overview');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'feedback-model-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'feedback-model-landing');
    await sidebarNavigate(renderer, SIDEBAR.settings, 'feedback-model-open-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'feedback-model-open-settings-hub');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] [data-model-role="main-editorial"]')`, 'feedback-model-ready');
    cancellation.throwIfRequested();
    syntheticSecret = randomBytes(48).toString('base64url');
    await renderer.evaluate(`document.querySelector('[data-model-channel="deepseek-open-platform"] input').click()`);
    await fill(renderer, '#main-editorial-connection-name', 'J-11 主编辑连接', 'feedback-model-name');
    await fill(renderer, '#main-editorial-credential', syntheticSecret, 'feedback-model-secret');
    cancellation.throwIfRequested();
    credentialMutationReached = true;
    await click(renderer, '保存并获取模型', 'feedback-model-save');
    at('model-credential-saved');
    await waitFor(renderer, `document.querySelector('[data-model-role="main-editorial"]')?.dataset.modelRoleStatus==='available' && document.querySelector('[data-credential-state="ready"]')`, 'feedback-model-saved');
    const readyConnection = await renderer.evaluate(`window.ai7.getModelServiceSettings().then((settings)=>settings.roles.find((role)=>role.roleId==='main-editorial')?.connection)`);
    requireJourney(UUID_PATTERN.test(readyConnection?.credentialReference) && readyConnection?.credentialOperationState === 'ready', 'feedback-model-ready-reference');
    credentialReferenceForCleanup = readyConnection.credentialReference;
    await click(renderer, '移除密钥', 'feedback-model-remove');
    at('model-credential-removed');
    await waitFor(renderer, `document.querySelector('[data-model-role="main-editorial"]')?.dataset.modelRoleStatus==='setup-required' && document.querySelector('[data-credential-state="missing"]')`, 'feedback-model-removed');
    credentialRemoved = true;
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'feedback-model-back');

    at('feedback-analysis-settled');
    // The Book's first baseline: prepared from ②A's card, started from its plan's bar, and run to its end on the J-04
    // adapter; the drawer then closes, leaving ②A the width.
    await openAnalysisOf(renderer, thirdId, 'feedback-analysis');
    await prepareFirstBaseline(renderer, 'ready', 'feedback-analysis');
    await launchTaskFromBar(renderer, waitFor, 'feedback-analysis');
    await waitFor(renderer, `['settled','failed','interrupted'].includes(document.querySelector('.baseline-analysis-card')?.dataset.analysisState)`, 'feedback-analysis-ended', 180_000);
    await assertRenderer(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, 'feedback-analysis-settled-state');
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="close"]', 'feedback-drawer-close');
    await waitFor(renderer, `document.body.dataset.taskDrawer !== 'open'`, 'feedback-drawer-closed');

    at('feedback-card-offered');
    // Every item of the revision offers 反馈… and nothing is judged: the tally says so, and what it is and is not.
    const revisionId = await renderer.evaluate(`document.querySelector('.baseline-analysis-card')?.dataset.resultRevisionId ?? null`);
    requireJourney(UUID_PATTERN.test(revisionId ?? ''), 'feedback-revision');
    const serviceItems = await renderer.evaluate(`window.ai7.inspectAnalysisFeedback({ revisionId: ${JSON.stringify(revisionId)} }).then((projection) => projection.items.map((item) => item.itemKey))`);
    requireJourney(Array.isArray(serviceItems) && serviceItems[0] === 'synopsis' && serviceItems.includes('entities/0') && serviceItems.includes('events/0'), 'feedback-service-items', serviceItems);
    const offered = await readFeedback(renderer, (page) => page.metric?.judged === '0' && page.items.every(([, judgment]) => judgment !== null), 'feedback-offered');
    requireJourney(JSON.stringify(offered.items.map(([key]) => key)) === JSON.stringify(serviceItems) &&
      offered.items.every(([, judgment, signals, line, toggle]) => judgment === 'none' && signals === '0' && line === null && toggle === '反馈…') &&
      offered.metric.total === '还没有给出判断。' && offered.metric.dimensions.length === 0 && offered.metric.note === METRIC_NOTE && offered.card === null,
    'feedback-offered-words', offered);

    // 待我处理 as it reads before any judgment: judging asks nothing of it, so it must read the same after.
    const attentionBefore = await renderer.evaluate(`window.ai7.inspectGlobalAttention().then((projection) => projection.groups.map((group) => [group.key, group.items.map((entry) => entry.itemId)]))`);

    at('feedback-judge-item');
    // 人物与名称's first entry: 反馈… opens its card with nothing chosen and 记录反馈 closed; 不准确 offers three reasons fitted
    // to a name, 其他 beside them, none chosen, and the correction; one reason, the correction and 记录反馈 record it there.
    await clickSelector(renderer, '#analysis-tab-entities', 'feedback-entities-tab');
    await clickSelector(renderer, `${feedbackItem('entities/0')} [data-analysis-action="open-feedback"]`, 'feedback-entity-open');
    const entityCard = await readFeedback(renderer, (page) => page.card?.item === 'entities/0', 'feedback-entity-card');
    requireJourney(JSON.stringify(entityCard.card.judgments) === JSON.stringify([['accurate', false], ['inaccurate', false], ['incomplete', false]]) &&
      entityCard.card.reasons === null && entityCard.card.correction === false && entityCard.card.record === 'disabled' &&
      JSON.stringify(entityCard.focus) === JSON.stringify(['entities/0', 'accurate']), 'feedback-entity-card-fresh', entityCard);
    await tick(renderer, `${feedbackItem('entities/0')} .analysis-feedback-judgments input[value="inaccurate"]`, 'feedback-entity-inaccurate');
    const reasonsOffered = await readFeedback(renderer, (page) => Array.isArray(page.card?.reasons), 'feedback-entity-reasons');
    requireJourney(JSON.stringify(reasonsOffered.card.reasons) === JSON.stringify([
      ['misnamed', '名字或称谓不对', false], ['merged', '把不同人物当成一个', false], ['wrong-kind', '类别标错', false], ['other', '其他 / 自行输入', false],
    ]) && reasonsOffered.card.other === false && reasonsOffered.card.correction === true && reasonsOffered.card.record === 'enabled',
    'feedback-entity-reasons-words', reasonsOffered.card);
    await tick(renderer, `${feedbackItem('entities/0')} .analysis-feedback-reasons input[value="merged"]`, 'feedback-entity-reason');
    await fill(renderer, `${feedbackItem('entities/0')} [data-analysis-feedback-field="correction"]`, ENTITY_CORRECTION, 'feedback-entity-correction');
    await clickSelector(renderer, `${feedbackItem('entities/0')} [data-analysis-action="record-feedback"]`, 'feedback-entity-record');
    await waitFor(renderer, `${notice} === '反馈已记录。'`, 'feedback-entity-recorded-status');
    const entityJudged = await readFeedback(renderer, (page) => page.card === null && page.metric?.judged === '1', 'feedback-entity-recorded');
    const entityRow = rowOf(entityJudged, 'entities/0');
    requireJourney(entityRow[1] === 'inaccurate' && entityRow[2] === '1' && (entityRow[3] ?? '').startsWith(`你的反馈：不准确 · 把不同人物当成一个 · 修正：${ENTITY_CORRECTION} · `) &&
      entityRow[4] === '改反馈…' && JSON.stringify(entityJudged.focus) === JSON.stringify(['entities/0', 'open-feedback']) &&
      entityJudged.metric.total === '这本书判断了 1 条：准确 0、不准确 1、不完整 0' &&
      JSON.stringify(entityJudged.metric.dimensions) === JSON.stringify(['人物与名称：1 条，准确 0、不准确 1、不完整 0']), 'feedback-entity-recorded-words', entityJudged);

    at('feedback-own-reason');
    // The synopsis 不完整 for the editor's own reason: 其他 / 自行输入 opens their words beside the alternatives, focused.
    await clickSelector(renderer, '#analysis-tab-synopsis', 'feedback-synopsis-tab');
    await clickSelector(renderer, `${feedbackItem('synopsis')} [data-analysis-action="open-feedback"]`, 'feedback-synopsis-open');
    await readFeedback(renderer, (page) => page.card?.item === 'synopsis', 'feedback-synopsis-card');
    await tick(renderer, `${feedbackItem('synopsis')} .analysis-feedback-judgments input[value="incomplete"]`, 'feedback-synopsis-incomplete');
    const synopsisReasons = await readFeedback(renderer, (page) => Array.isArray(page.card?.reasons), 'feedback-synopsis-reasons');
    requireJourney(JSON.stringify(synopsisReasons.card.reasons) === JSON.stringify([['key-plot-missing', '漏了关键情节', false], ['ending-missing', '没有概括到结尾', false], ['other', '其他 / 自行输入', false]]),
      'feedback-synopsis-reasons-words', synopsisReasons.card);
    await tick(renderer, `${feedbackItem('synopsis')} .analysis-feedback-reasons input[value="other"]`, 'feedback-synopsis-other');
    const ownWords = await readFeedback(renderer, (page) => page.card?.other === true, 'feedback-synopsis-own-words');
    requireJourney(JSON.stringify(ownWords.focus) === JSON.stringify(['synopsis', 'other']), 'feedback-synopsis-own-words-focused', ownWords.focus);
    await fill(renderer, `${feedbackItem('synopsis')} [data-analysis-feedback-field="other"]`, SYNOPSIS_REASON, 'feedback-synopsis-reason-text');
    await clickSelector(renderer, `${feedbackItem('synopsis')} [data-analysis-action="record-feedback"]`, 'feedback-synopsis-record');
    const synopsisJudged = await readFeedback(renderer, (page) => page.card === null && page.metric?.judged === '2', 'feedback-synopsis-recorded');
    const synopsisRow = rowOf(synopsisJudged, 'synopsis');
    requireJourney(synopsisRow[1] === 'incomplete' && (synopsisRow[3] ?? '').startsWith(`你的反馈：不完整 · ${SYNOPSIS_REASON} · `) &&
      synopsisJudged.metric.total === '这本书判断了 2 条：准确 0、不准确 1、不完整 1' &&
      JSON.stringify(synopsisJudged.metric.dimensions) === JSON.stringify(['全书梗概：1 条，准确 0、不准确 0、不完整 1', '人物与名称：1 条，准确 0、不准确 1、不完整 0']),
    'feedback-synopsis-recorded-words', synopsisJudged);

    at('feedback-change');
    // 改反馈… records a successor: 准确 asks for no reason and no correction; the earlier judgment stays on record beside it,
    // and the tally counts the entry once, by its latest.
    await clickSelector(renderer, '#analysis-tab-entities', 'feedback-change-tab');
    await clickSelector(renderer, `${feedbackItem('entities/0')} [data-analysis-action="open-feedback"]`, 'feedback-change-open');
    await readFeedback(renderer, (page) => page.card?.item === 'entities/0', 'feedback-change-card');
    await tick(renderer, `${feedbackItem('entities/0')} .analysis-feedback-judgments input[value="accurate"]`, 'feedback-change-accurate');
    const accurateCard = await readFeedback(renderer, (page) => page.card?.judgments?.[0]?.[1] === true, 'feedback-change-accurate-card');
    requireJourney(accurateCard.card.reasons === null && accurateCard.card.correction === false && accurateCard.card.record === 'enabled',
      'feedback-change-accurate-asks-nothing', accurateCard.card);
    await clickSelector(renderer, `${feedbackItem('entities/0')} [data-analysis-action="record-feedback"]`, 'feedback-change-record');
    const changed = await readFeedback(renderer, (page) => page.card === null && rowOf(page, 'entities/0')[2] === '2', 'feedback-changed');
    const changedRow = rowOf(changed, 'entities/0');
    requireJourney(changedRow[1] === 'accurate' && (changedRow[3] ?? '').startsWith('你的反馈：准确 · ') && !(changedRow[3] ?? '').includes('修正') &&
      changed.metric.total === '这本书判断了 2 条：准确 1、不准确 0、不完整 1', 'feedback-changed-words', changed);
    const recorded = await renderer.evaluate(`window.ai7.inspectAnalysisFeedback({ revisionId: ${JSON.stringify(revisionId)} })`);
    const recordedEntity = recorded?.items?.find((entry) => entry.itemKey === 'entities/0');
    requireJourney(recordedEntity?.signals === 2 && UUID_PATTERN.test(recordedEntity.latest?.supersedes ?? '') && recordedEntity.latest.judgment === 'accurate' &&
      recorded.metric.judged === 2 && recorded.metric.definition === 'ai7.analysis-quality-metric/1' && recorded.metric.scope === 'book' &&
      recorded.metric.lineageDigest === changed.metric.lineage, 'feedback-changed-service', { signals: recordedEntity?.signals, metric: recorded?.metric });

    at('feedback-unchanged');
    // The same judgment again would change nothing: it is refused in the card, with why, and the entry keeps its two.
    await clickSelector(renderer, `${feedbackItem('entities/0')} [data-analysis-action="open-feedback"]`, 'feedback-unchanged-open');
    await readFeedback(renderer, (page) => page.card?.item === 'entities/0', 'feedback-unchanged-card');
    await tick(renderer, `${feedbackItem('entities/0')} .analysis-feedback-judgments input[value="accurate"]`, 'feedback-unchanged-accurate');
    await clickSelector(renderer, `${feedbackItem('entities/0')} [data-analysis-action="record-feedback"]`, 'feedback-unchanged-record');
    const unchanged = await readFeedback(renderer, (page) => typeof page.card?.refusal === 'string', 'feedback-unchanged-refused');
    requireJourney(unchanged.card.refusal === '反馈没有变化。' && rowOf(unchanged, 'entities/0')[2] === '2' &&
      JSON.stringify(unchanged.card.judgments) === JSON.stringify([['accurate', true], ['inaccurate', false], ['incomplete', false]]), 'feedback-unchanged-words', unchanged);
    await waitFor(renderer, `${status} === '反馈没有变化。'`, 'feedback-unchanged-status');
    await clickSelector(renderer, `${feedbackItem('entities/0')} [data-analysis-action="cancel-feedback"]`, 'feedback-unchanged-cancel');
    await readFeedback(renderer, (page) => page.card === null, 'feedback-unchanged-closed');

    at('j14-feedback-keyboard');
    // Without a pointer: Enter on an event's 反馈… opens its card at the first judgment, nothing chosen, and Escape closes it
    // with nothing recorded and the focus back on 反馈….
    await clickSelector(renderer, '#analysis-tab-events', 'feedback-keyboard-tab');
    const eventToggle = `${feedbackItem('events/0')} [data-analysis-action="open-feedback"]`;
    await assertRenderer(renderer, `(() => { const open = document.querySelector(${JSON.stringify(eventToggle)}); if (!(open instanceof HTMLButtonElement) || open.disabled) return false; open.focus(); return document.activeElement === open; })()`, 'feedback-keyboard-focused');
    await pressEnter(renderer);
    const keyboardCard = await readFeedback(renderer, (page) => page.card?.item === 'events/0' && JSON.stringify(page.focus) === JSON.stringify(['events/0', 'accurate']), 'feedback-keyboard-open');
    requireJourney(keyboardCard.card.judgments.every(([, checked]) => checked === false), 'feedback-keyboard-nothing-chosen', keyboardCard.card);
    await pressEscape(renderer);
    const keyboardClosed = await readFeedback(renderer, (page) => page.card === null && JSON.stringify(page.focus) === JSON.stringify(['events/0', 'open-feedback']), 'feedback-keyboard-closed');
    requireJourney(rowOf(keyboardClosed, 'events/0')[2] === '0' && keyboardClosed.metric.judged === '2', 'feedback-keyboard-nothing-recorded', keyboardClosed);

    at('j14-feedback-reflow-forced-colors');
    // At 200% an open card, its judgments, its reasons and its correction reflow into the width; without colour the card
    // and both its groups keep their borders.
    await clickSelector(renderer, eventToggle, 'feedback-reflow-open');
    await readFeedback(renderer, (page) => page.card?.item === 'events/0', 'feedback-reflow-card');
    await tick(renderer, `${feedbackItem('events/0')} .analysis-feedback-judgments input[value="incomplete"]`, 'feedback-reflow-incomplete');
    await readFeedback(renderer, (page) => Array.isArray(page.card?.reasons), 'feedback-reflow-reasons');
    await renderer.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 800, deviceScaleFactor: 2, mobile: false });
    // The sidebar shows icons only at this width, every row keeping its name (Issue #934; §0.3).
    await waitFor(renderer, SIDEBAR_ICONS_ONLY, 'sidebar-icons-only', 10_000);
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    await waitFor(renderer, `(() => { const root = document.documentElement; const parts = [document.querySelector('.analysis-feedback-card'), ...document.querySelectorAll('.analysis-feedback-card fieldset'), document.querySelector('.analysis-feedback-correction')]; return parts.length === 4 && parts.every((part) => part instanceof HTMLElement && part.scrollWidth <= part.clientWidth + 2) && root.scrollWidth <= root.clientWidth + 2; })()`, 'feedback-reflow', 10_000);
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await renderer.send('Emulation.clearDeviceMetricsOverride');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    await assertRenderer(renderer, `(() => {
      if (!matchMedia('(forced-colors: active)').matches) return false;
      const card = document.querySelector('.analysis-feedback-card');
      const groups = Array.from(document.querySelectorAll('.analysis-feedback-card fieldset'));
      return card instanceof HTMLElement && getComputedStyle(card).borderTopStyle === 'solid' && groups.length === 2 && groups.every((group) => getComputedStyle(group).borderTopStyle === 'solid');
    })()`, 'feedback-forced-colors');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'none' }] });
    await clickSelector(renderer, `${feedbackItem('events/0')} [data-analysis-action="cancel-feedback"]`, 'feedback-reflow-cancel');
    await readFeedback(renderer, (page) => page.card === null, 'feedback-reflow-closed');

    at('feedback-silence-is-not-approval');
    // What nobody judged stays unjudged: every other item reads no judgment, the tally counts the two, and nothing asks for
    // more — 待我处理 lists no feedback. The one thing it gains is 学习准入's single item for the Book (Issue #61, S26b): the
    // synopsis was judged in the editor's own words, which are material for them to decide on, not a call to judge the rest.
    const silence = await readFeedback(renderer, (page) => page.card === null, 'feedback-silence');
    requireJourney(silence.items.filter(([, judgment]) => judgment !== 'none').map(([key, judgment]) => `${key}:${judgment}`).join() === 'synopsis:incomplete,entities/0:accurate' &&
      silence.metric.judged === '2', 'feedback-silence-unjudged', silence.items.map(([key, judgment]) => [key, judgment]));
    const attentionAfter = await renderer.evaluate(`window.ai7.inspectGlobalAttention().then((projection) => projection.groups.map((group) => [group.key, group.items.map((entry) => entry.itemId)]))`);
    const learningAsk = `learning-materials:${thirdId}`;
    const attentionBesideLearning = Array.isArray(attentionAfter) ? attentionAfter.map(([key, items]) => [key, items.filter((itemId) => itemId !== learningAsk)]) : null;
    requireJourney(Array.isArray(attentionBefore) && JSON.stringify(attentionBesideLearning) === JSON.stringify(attentionBefore) &&
      attentionAfter.some(([key, items]) => key === 'decisions' && items.includes(learningAsk)), 'feedback-no-attention', { before: attentionBefore, after: attentionAfter });

    at('feedback-restart');
    // A restart moves nothing: each judgment and the tally read as before, over the same lineage.
    const feedbackBefore = await readFeedback(renderer, (page) => page.card === null, 'feedback-restart-before');
    await close();
    cancellation.throwIfRequested();
    await launch();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`, 'feedback-restart-ready');
    await openAnalysisOf(renderer, thirdId, 'feedback-restart');
    const feedbackAfter = await readFeedback(renderer, (page) => page.metric?.judged === '2' && page.items.every(([, judgment]) => judgment !== null), 'feedback-restart-after');
    requireJourney(JSON.stringify(feedbackAfter.items) === JSON.stringify(feedbackBefore.items) && JSON.stringify(feedbackAfter.metric) === JSON.stringify(feedbackBefore.metric),
      'feedback-restart-unmoved', { before: feedbackBefore.items, after: feedbackAfter.items });
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'evaluation-pages-overview');
    await waitFor(renderer, `document.querySelector('[data-screen="book-overview"]')`, 'evaluation-pages-overview-ready');
    at('evaluation-reevaluate');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'evaluation-pages-return');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'evaluation-pages-library');
    await clickSelector(renderer, `[data-screen="landing"] button[data-book-id="${thirdId}"]`, 'evaluation-pages-book');
    await waitFor(renderer, `document.querySelector('.editor-shell [data-testid="manuscript-editor"]')`, 'evaluation-pages-manuscript');
    await sidebarNavigate(renderer, SIDEBAR.section('evaluation'), 'evaluation-pages-open');
    await readEvaluation(renderer, (page) => page.record?.heading === '第 2 版 · 编辑评分中', 'evaluation-pages-second');
    for (let ordinal = 2; ordinal <= 12; ordinal += 1) {
      await tick(renderer, '[data-screen="book-evaluation"] .evaluation-conclusion [data-conclusion="revise"] input', 'evaluation-pages-conclusion');
      await clickSelector(renderer, '[data-evaluation-action="finalize"]', 'evaluation-pages-finalize');
      await readEvaluation(renderer, (page) => page.record?.heading === `第 ${ordinal} 版 · 定稿`, 'evaluation-pages-finalized');
      await clickSelector(renderer, '[data-evaluation-action="start"]', 'evaluation-pages-next');
      await readEvaluation(renderer, (page) => page.record?.heading === `第 ${ordinal + 1} 版 · 编辑评分中`, 'evaluation-pages-started');
    }
    await tick(renderer, `${risk('law-rights-ethics-policy')} input[value="low"]`, 'evaluation-pages-low-risk');
    await assertRenderer(renderer, `(() => {
      const original=Promise.prototype.then;
      const held={release:null}; window.__j11HeldEvaluationPage=held;
      try {
        Promise.prototype.then=function(success,failure) {
          Promise.prototype.then=original;
          return original.call(this,
            (value)=>new Promise((resolve)=>{held.release=()=>resolve(success(value));}),
            (error)=>new Promise((_resolve,reject)=>{held.release=()=>reject(error);}));
        };
        document.querySelector('[data-evaluation-action="versions-older"]').click();
      } finally { Promise.prototype.then=original; }
      return true;
    })()`, 'evaluation-pages-hold-completion');
    await waitFor(renderer, `typeof window.__j11HeldEvaluationPage?.release==='function'`, 'evaluation-pages-completion-held');
    await fill(renderer, `${item('literary-quality')} [data-evaluation-field="score"]`, '17.5', 'evaluation-pages-unsaved');
    await assertRenderer(renderer, `(() => { window.__j11HeldEvaluationPage.release(); delete window.__j11HeldEvaluationPage; return true; })()`, 'evaluation-pages-release');
    await waitFor(renderer, `document.querySelectorAll('.evaluation-version-list li').length===3 && document.querySelector('.evaluation-version-list button')?.textContent.startsWith('第 3 版') && document.activeElement===document.querySelector('.evaluation-versions h3')`, 'evaluation-pages-oldest');
    await assertRenderer(renderer, `document.querySelector(${JSON.stringify(`${item('literary-quality')} [data-evaluation-field="score"]`)})?.value==='17.5' && document.querySelector('.evaluation-record')?.dataset.entries==='1' && document.querySelector('.evaluation-conclusion [data-conclusion="recommend"] input')?.disabled===false`, 'evaluation-pages-kept-input');
    await clickSelector(renderer, '[data-evaluation-action="versions-latest"]', 'evaluation-pages-latest');
    await waitFor(renderer, `document.querySelectorAll('.evaluation-version-list li').length===10 && document.querySelector('.evaluation-version-list button')?.textContent.startsWith('第 13 版') && document.activeElement===document.querySelector('.evaluation-versions h3')`, 'evaluation-pages-latest-focus');
    await clickSelector(renderer, '[data-evaluation-action="save"]', 'evaluation-pages-save-input');
    await readEvaluation(renderer, (page) => page.record?.entries === '2' && page.record.items[0][2] === '17.5', 'evaluation-pages-saved-input');

    // ---- AI7 初评 (Issue #429, plan slice S81b1; V2-UX-EVAL-001, EVAL-005 to EVAL-007, EVAL-011, EVAL-014) ---------------
    at('initial-evaluation-start');
    // ②C offers AI7's 初评 before there is one; 准备 AI7 初评 opens its plan in the Task Drawer, whose bar starts it, and ②C follows
    // the Run to its end on the J-04 adapter's authored fixture.
    await waitFor(renderer, `document.querySelector('[data-evaluation-action="start-initial"]')?.disabled===false`, 'initial-evaluation-model-ready');
    const beforeInitial = await readEvaluation(renderer, (page) => page.initial !== null, 'initial-evaluation-offered');
    requireJourney(beforeInitial.initial.state === 'none' && beforeInitial.initial.none === '还没有评估报告：生成后，AI7 通读全稿，给出逐项评分与评语、原文依据、优缺点、下一步建议和市场分析。' &&
      JSON.stringify(beforeInitial.initial.actions) === JSON.stringify([['start-initial', '生成评估报告', false], ['prepare-initial', '先看计划', false]]) && beforeInitial.editReport === null && beforeInitial.view === 'record',
    'initial-evaluation-offered-words', beforeInitial.initial);
    await assertRenderer(renderer, `!document.querySelector('.evaluation-sheet') && !!document.querySelector('.evaluation-initial .task-launch-options .task-launch-references')`, 'initial-evaluation-reference-location');
    await clickSelector(renderer, '[data-evaluation-action="prepare-initial"]', 'initial-evaluation-prepare');
    await waitFor(renderer, `document.querySelector('[data-task-launch-kind] .task-launch-references [data-evaluation-materials="initial"]')`, 'initial-evaluation-launch-references');
    await launchTaskFromBar(renderer, waitFor, 'initial-evaluation');
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="mode-full"]', 'initial-evaluation-full-plan');
    await assertRenderer(renderer, `Array.from(document.querySelectorAll('.evaluation [data-evaluation-materials]')).every(node=>node.closest('.task-launch-popover')!==null)`, 'initial-evaluation-page-no-references');
    // The plan in the editor's words, as the drawer reads it: its task, its two steps, its 工序, and that it scores nothing for
    // the editor; no button of the drawer carries 授权.
    const planWords = await renderer.evaluate(`window.ai7.inspectTaskPlan({ kind: 'initial-evaluation', ref: document.querySelector('#task-drawer').dataset.taskPlanRef })
      .then((plan) => JSON.stringify([plan.goal.sentence, plan.steps.map((step) => step.label), plan.notDo.editorial.includes('不替你打分：评估记录保存的是你的评分'), plan.goal.chips.procedure]))`);
    requireJourney(planWords === JSON.stringify(['按本社评估方案为这本书做 AI7 初评：各评分项的初评分数与评语，供你打分时参考', ['逐章读取，记下各评分项的依据', '全书综合'], true, '审稿评估方案 第 1 版']),
      'initial-evaluation-plan-words', planWords);
    await assertRenderer(renderer, `(() => { const drawer = document.querySelector('#task-drawer'); return (drawer?.textContent ?? '').includes('按本社评估方案为这本书做 AI7 初评') && Array.from(drawer.querySelectorAll('button'), (button) => button.textContent).every((label) => !label.includes('授权')); })()`, 'initial-evaluation-plan-shown');
    const settledInitial = await readEvaluation(renderer, (page) => ['settled', 'failed', 'interrupted'].includes(page.initial?.state), 'initial-evaluation-ended');
    requireJourney(settledInitial.initial.state === 'settled', 'initial-evaluation-settled', settledInitial.initial);
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanState === 'settled'`, 'initial-evaluation-drawer-settled', 30_000);
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="close"]', 'initial-evaluation-drawer-close');
    await waitFor(renderer, `document.body.dataset.taskDrawer !== 'open'`, 'initial-evaluation-drawer-closed');

    at('initial-evaluation-draft');
    // AI7's report leads ②C the moment it settles (Issue #1406): each item's score with its 依据充分度, its 评语 and the passages it
    // rests on, the strengths, the problems, the next step and the conclusion it would suggest — while 第 13 版 is still being
    // scored. That unfinished version neither hides the report nor stops 修改报告; only filling a form in alone waits on it.
    const latestWords = await renderer.evaluate(`window.ai7.inspectEvaluation({ recordId: null }).then((page) => JSON.stringify([
      ['strengths', page.initial.latest.strengths], ['weaknesses', page.initial.latest.weaknesses],
      ['next-step', page.initial.latest.nextStep === null ? [] : [page.initial.latest.nextStep]]].filter(([, lines]) => lines.length > 0)))`);
    const nextStep = JSON.parse(latestWords).find(([key]) => key === 'next-step')?.[1][0] ?? null;
    requireJourney(JSON.parse(latestWords).length >= 2, 'initial-evaluation-report-lists-present', latestWords.length);
    const readReportView = (page, items = AI7_ITEM_LINES, editLabel = '修改报告') => page.view === 'report' && page.record === null && page.report !== null &&
      JSON.stringify(page.report.items) === JSON.stringify(items) && JSON.stringify(page.report.comments) === JSON.stringify(AI7_COMMENTS) &&
      JSON.stringify(page.report.evidence) === JSON.stringify(['AI7 的依据（9 条）', 'AI7 的依据（3 条）', 'AI7 的依据（8 条）', 'AI7 的依据（7 条）', null]) &&
      JSON.stringify(page.report.lists) === latestWords && page.report.conclusion === 'AI7 建议的结论：修改后再议' &&
      JSON.stringify(page.report.actions) === JSON.stringify([['edit-report', editLabel, false], ['copy-report', '复制评估报告', false]]) && page.report.reason === null &&
      page.market !== null && page.market.ai7 === 'true' && JSON.stringify(page.market.lists) === JSON.stringify(MARKET_LISTS) &&
      page.startReason === '第 13 版还没有定稿；定稿后才能重新评估。' && page.start === null;
    const reportPage = await readEvaluation(renderer, (page) => page.view === 'report', 'initial-evaluation-report');
    requireJourney(readReportView(reportPage) && reportPage.report.line === '第 1 次初评 · 读的是修订版 r1 · 总分 73 / 100 · 优秀' &&
      reportPage.initial.latest === '第 1 次初评 · 读的是修订版 r1 · 总分 73 / 100 · 优秀' &&
      JSON.stringify(reportPage.initial.actions) === JSON.stringify([['start-initial', '重新生成评估报告', false], ['prepare-initial', '先看计划', false], ['open-initial-task', '查看任务', false]]) &&
      reportPage.versions[0].startsWith('第 13 版 · 编辑评分中'),
    'initial-evaluation-report-words', reportPage);
    try {
      for (const [width, height] of [[1280, 800], [1008, 681]]) {
        await renderer.send('Emulation.setDeviceMetricsOverride', {width,height,deviceScaleFactor:1,mobile:false});
        await assertRenderer(renderer, `(() => {const mark=document.querySelector('.evaluation-report-model');return mark?.textContent==='模型 AI7 本地检查' && mark.clientWidth>0 && mark.scrollWidth<=mark.clientWidth && document.documentElement.scrollWidth<=document.documentElement.clientWidth+2;})()`, 'initial-report-producing-model');
      }
    } finally { await renderer.send('Emulation.clearDeviceMetricsOverride'); }
    // The same report in ordinary mode (technicalLayerVisible=false): no technical identity, the revision named in words only.
    const evaluationMode = async (developer, name) => {
      await sidebarNavigate(renderer, SIDEBAR.settings, `${name}-settings`);
      await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, `${name}-settings-ready`);
      await click(renderer, '帮助', `${name}-help`);
      await waitFor(renderer, `document.querySelector('.help-developer-mode input')?.disabled===false`, `${name}-switch-ready`);
      await assertRenderer(renderer, `(() => { const input=document.querySelector('.help-developer-mode input'); if(!input||input.disabled)return false; if(input.checked!==${developer})input.click(); return true; })()`, `${name}-switch`);
      await waitFor(renderer, `document.documentElement.dataset.technicalLayerVisible==='${developer}'`, `${name}-applied`);
      await sidebarNavigate(renderer, SIDEBAR.section('evaluation'), `${name}-evaluation`);
      return readEvaluation(renderer, (page) => page.state === 'ready', `${name}-evaluation-ready`);
    };
    const ordinaryReport = await evaluationMode(false, 'initial-evaluation-ordinary');
    // Ordinary mode cites paragraphs without the reading ranges they fall in (#1431 item 71).
    const ordinaryItems = AI7_ITEM_LINES.map(([itemId, sufficiency, line]) => [itemId, sufficiency, line.replace(/，分布在 \d+ 个阅读范围/u, '')]);
    requireJourney(readReportView(ordinaryReport, ordinaryItems, '修改评估报告') && ordinaryReport.report.line === '最近一份评估报告 · 总分 73 / 100 · 优秀' && ordinaryReport.report.technical === 0,
      'initial-evaluation-ordinary-report', ordinaryReport);
    // 修改报告: the report becomes 第 14 版, begun from it past the unfinished 第 13 版, which stays as it was.
    await clickSelector(renderer, '[data-evaluation-action="edit-report"]', 'initial-evaluation-begin');
    // The record is begun in this run: its heading says today, as the app writes a day (Issue #1531, review S12).
    const ordinaryDraft = await readEvaluation(renderer, (page) => page.view === 'record' && ofToday(page.record?.heading), 'initial-evaluation-begun-ordinary');
    requireJourney(ordinaryDraft.record.report === true && ordinaryDraft.report === null && ordinaryDraft.record.reportConclusion === 'AI7 建议的结论：修改后再议' &&
      ordinaryDraft.record.nextStep === (nextStep === null ? null : `下一步建议：${nextStep}`) &&
      JSON.stringify(ordinaryDraft.record.comments) === JSON.stringify(AI7_COMMENTS.map(([, comment]) => comment)) && ordinaryDraft.record.ai7Comments === 0 &&
      JSON.stringify(ordinaryDraft.record.items.map(([, , score]) => score)) === JSON.stringify(['16.5', '15', '15.5', '14', '12']) &&
      ordinaryDraft.editReport === null && JSON.stringify(ordinaryDraft.record.actions) === JSON.stringify(['保存修改', '定稿']),
    'initial-evaluation-begun-ordinary-words', ordinaryDraft.record);
    const draft = await evaluationMode(true, 'initial-evaluation-developer');
    requireJourney(draft.view === 'record' && draft.record.report === true && draft.record.heading === '第 14 版 · 评估报告' &&
      draft.record.ai7 === '这一版从 AI7 第 1 次初评开始（读的是修订版 r1）：AI7 的分数列在每一项旁边，记录保存的是你的评分' &&
      JSON.stringify(draft.record.items.map(([, , score]) => score)) === JSON.stringify(['16.5', '15', '15.5', '14', '12']) &&
      JSON.stringify(draft.record.ai7Items.map(([itemId, line, offered, ticked]) => [itemId, line, offered, ticked.length])) ===
        JSON.stringify(AI7_ITEM_LINES.map(([itemId, , line]) => [itemId, line.slice(line.indexOf('：') + 1), false, 0])) &&
      draft.record.total === '总分 73 / 100 · 优秀' && draft.record.conclusions.every(([, checked]) => checked === false) &&
      JSON.stringify(draft.record.ai7Evidence) === JSON.stringify(['AI7 的依据（9 条）', 'AI7 的依据（3 条）', 'AI7 的依据（8 条）', 'AI7 的依据（7 条）', null]) &&
      draft.record.ai7Unread === null &&
      JSON.stringify(draft.record.suggested) === JSON.stringify([null, 'AI7 建议', null, null]) &&
      draft.record.ai7Conclusion === null && JSON.stringify(draft.record.actions) === JSON.stringify(['保存修改', '定稿']) &&
      draft.versions[0].startsWith('第 14 版 · 评估报告 · 修订版 r1 · 总分 73 / 100') && draft.versions[1].startsWith('第 13 版 · 编辑评分中'),
    'initial-evaluation-draft-words', draft.record);

    at('evaluation-market');
    // The market section of 第 14 版 (Issue #429, S81b2; EVAL-009, EVAL-010): AI7's three lists from the 初评 it began from, marked as
    // AI7's and as resting on the Book alone — 未联网核查 — no 书系 comparable for a Book in none and no other house's book, and the
    // 预测 · 低确定性 block: 市场回报 暂无法预测, 评奖可能性 with its in-book basis, and 定价与首印 waiting for thirty published Books.
    requireJourney(draft.market !== null && draft.market.ai7 === 'true' && draft.market.basis === MARKET_OFFLINE.replace(/。$/u, '') && draft.market.none === null &&
      JSON.stringify(draft.market.lists) === JSON.stringify(MARKET_LISTS) && draft.market.withheld.length === 0 &&
      JSON.stringify(draft.market.comparables) === JSON.stringify([]) &&
      draft.market.comparablesNone === '这本书不在任何书系中，没有可以列出的同书系图书。' && draft.market.comparablesWeb === '外网检索尚未接通：不列他社同类书。' &&
      draft.market.prediction === '预测 · 低确定性 不是承诺' &&
      JSON.stringify(draft.market.predictions) === JSON.stringify([['marketReturn', ['暂无法预测']], ['awards', [MARKET_AWARDS]], ['pricing', [PRICING_WAITING]]]),
    'evaluation-market-words', draft.market);
    // Nothing of it is chosen for the editor: no conclusion is preselected, and the service holds no range.
    const marketService = await renderer.evaluate(`window.ai7.inspectEvaluation({ recordId: null }).then((page) => JSON.stringify([page.market.pricing, page.market.comparableCount, page.market.seriesUnreadable, page.record.content.conclusion]))`);
    requireJourney(marketService === JSON.stringify([{
      booksWithActuals: 0, otherBooksWithActuals: 0, threshold: 30, enabled: false, available: false, unreadable: false,
      house: null, series: null, seriesBooksWithActuals: null, seriesMinimum: 5,
    }, 0, false, null]),
      'evaluation-market-service', marketService);
    requireJourney(draft.rewrite !== null && draft.rewrite.reason === '先修改并保存评分、评语、优缺点或总评：重新生成会按你保存的修改重出报告。' &&
      JSON.stringify(draft.rewrite.actions) === JSON.stringify([]) && draft.rewrite.proposal === null, 'evaluation-market-rewrite-not-yet', draft.rewrite);

    at('initial-evaluation-adjust');
    // The editor's own score departs from AI7's: 调分原因 is offered beside it, none ticked, and the one they tick is kept with
    // the score. The record keeps the editor's; AI7's stays beside it.
    await fill(renderer, `${item('readers-and-market')} [data-evaluation-field="score"]`, '10', 'initial-evaluation-adjust-score');
    const adjustmentOffered = await readEvaluation(renderer, (page) => page.record?.ai7Items[4]?.[2] === true, 'initial-evaluation-reasons-offered');
    requireJourney(JSON.stringify(adjustmentOffered.record.ai7Items.map(([, , open, ticked]) => [open, ticked.length])) === JSON.stringify([[false, 0], [false, 0], [false, 0], [false, 0], [true, 0]]) &&
      adjustmentOffered.record.total === '总分 71 / 100 · 优秀', 'initial-evaluation-reasons-unticked', adjustmentOffered.record.ai7Items);
    await tick(renderer, `${item('readers-and-market')} [data-evaluation-field="adjustment-reason"][value="too-high"]`, 'initial-evaluation-reason');
    await clickSelector(renderer, '[data-evaluation-action="save"]', 'initial-evaluation-adjust-save');
    await waitFor(renderer, `${notice} === '评估已保存。'`, 'initial-evaluation-adjust-saved-status');
    const adjusted = await readEvaluation(renderer, (page) => page.record?.heading === '第 14 版 · 编辑评分中' && page.record.entries === '2', 'initial-evaluation-adjusted');
    requireJourney(JSON.stringify(adjusted.record.ai7Items[4]) === JSON.stringify(['readers-and-market', AI7_ITEM_LINES[4][2].slice(AI7_ITEM_LINES[4][2].indexOf('：') + 1), true, ['too-high']]) &&
      adjusted.record.items[4][2] === '10', 'initial-evaluation-adjusted-words', adjusted.record);
    const storedAdjustment = await renderer.evaluate(`window.ai7.inspectEvaluation({ recordId: null }).then((page) => JSON.stringify([page.record.content.items.map((entry) => entry.score), page.record.content.items[4].adjustment, page.record.initial.items.map((entry) => entry.score)]))`);
    requireJourney(storedAdjustment === JSON.stringify([[16.5, 15, 15.5, 14, 10], { note: null, reasons: ['too-high'] }, [16.5, 15, 15.5, 14, 12]]), 'initial-evaluation-adjusted-service', storedAdjustment);

    at('initial-evaluation-finalize');
    // 定稿: the conclusion is the editor's to choose — AI7's suggestion was never chosen for them — and the risks carry from the
    // version before, as 重新评估 carries them.
    await tick(renderer, '[data-screen="book-evaluation"] .evaluation-conclusion [data-conclusion="revise"] input', 'initial-evaluation-conclusion');
    await clickSelector(renderer, '[data-evaluation-action="finalize"]', 'initial-evaluation-finalize');
    await waitFor(renderer, `${notice} === '第 14 版评估已定稿。'`, 'initial-evaluation-finalized-status');
    const finalizedInitial = await readEvaluation(renderer, (page) => page.record?.state === 'finalized' && page.record.heading === '第 14 版 · 定稿', 'initial-evaluation-finalized');
    requireJourney(finalizedInitial.record.total === '总分 71 / 100 · 优秀' && finalizedInitial.record.allDisabled === true &&
      JSON.stringify(finalizedInitial.record.ai7Items[4][3]) === JSON.stringify(['too-high']), 'initial-evaluation-finalized-words', finalizedInitial.record);

    at('initial-evaluation-calibration');
    // 设置 › 评估校准与预测 counts the Book whose AI7 初评 the editor adjusted, once — 「1 本」 — and no longer says AI7's 初评 is not
    // connected. The calibration itself waits for two such Books under this launch's `--j11-calibration-min-books 2` (ten in the
    // product), and the waiting line names the same two.
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'initial-evaluation-overview');
    await waitFor(renderer, `document.querySelector('[data-screen="book-overview"]')`, 'initial-evaluation-overview-ready');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'initial-evaluation-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'initial-evaluation-landing');
    await sidebarNavigate(renderer, SIDEBAR.settings, 'initial-evaluation-calibration-open-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'initial-evaluation-calibration-open-settings-hub');
    await click(renderer, '评估校准与预测', 'initial-evaluation-calibration-open');
    // The gate reads 2 here: this launch lowers it with `--j11-calibration-min-books 2` (EVAL-011a); the product's own is ten.
    await waitFor(renderer, `document.querySelector('[data-screen="evaluation-calibration"] .calibration-calibration .calibration-progress')?.textContent === '调分记录 1 / 2 本 · 满 2 本后生效'`, 'initial-evaluation-calibration-count');
    await assertRenderer(renderer, `document.querySelector('[data-screen="evaluation-calibration"] .calibration-waiting') === null`, 'initial-evaluation-calibration-connected');
    // The offset's waiting line names the same gate as the progress line above it (#741 review P1).
    await assertRenderer(renderer, `document.querySelector('[data-screen="evaluation-calibration"] .calibration-offset-waiting')?.textContent === '校准偏移尚未计算：满 2 本调分记录后，按校准方法得出；之后新生成的评估会按偏移调整 AI 初始评分。'`, 'initial-evaluation-calibration-waiting-gate');
    const calibrationService = await renderer.evaluate(`window.ai7.inspectEvaluationCalibration({ after: null, focusBookId: null }).then((answer) => JSON.stringify([answer.calibration.adjustments, answer.calibration.initialScoresConnected, answer.calibration.active]))`);
    requireJourney(calibrationService === JSON.stringify([1, true, false]), 'initial-evaluation-calibration-service', calibrationService);
    // Back to 评估 by the manuscript's 工作 group, where the Journey goes on.
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'initial-evaluation-calibration-back');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'initial-evaluation-back-landing');
    await clickSelector(renderer, `[data-screen="landing"] button[data-book-id="${thirdId}"]`, 'initial-evaluation-back-book');
    await waitFor(renderer, `document.querySelector('.editor-shell [data-testid="manuscript-editor"]')`, 'initial-evaluation-back-manuscript', 120_000);
    await sidebarNavigate(renderer, SIDEBAR.section('evaluation'), 'initial-evaluation-back-open');
    await readEvaluation(renderer, (page) => page.state === 'ready' && page.record?.heading === '第 14 版 · 定稿', 'initial-evaluation-back-ready');

    // ---- 审稿意见 (Issue #429, plan slice S81c; V2-UX-EVAL-013) --------------------------------------------------------------
    at('readers-report-offered');
    // ②C drafts a 审稿意见 from the latest 定稿 version under one of the two templates, and says the house has no 审稿意见 among
    // its 范例 to seed it: the draft is written without one.
    const READ_REPORT = `(() => {
      const section = document.querySelector('[data-screen="book-evaluation"] .evaluation-readers-report');
      if (!(section instanceof HTMLElement)) return null;
      return {
        state: section.dataset.readersReportState ?? null,
        basis: section.querySelector('.readers-report-basis')?.textContent ?? null,
        exemplars: section.querySelector('.readers-report-exemplars')?.textContent ?? null,
        task: section.querySelector('.readers-report-task')?.textContent ?? null,
        templates: Array.from(section.querySelectorAll('ul.readers-report-templates > li'), (entry) => [
          entry.dataset.template, entry.querySelector('.readers-report-template')?.textContent ?? null,
          entry.querySelector('.readers-report-draft, .readers-report-drafted, .readers-report-reason')?.textContent ?? null,
          Array.from(entry.querySelectorAll('button[data-readers-report-action]'), (button) => [button.dataset.readersReportAction, button.textContent, button.disabled]),
        ]),
      };
    })()`;
    const readReport = async (predicate, name) => {
      const deadline = Date.now() + 120_000;
      let page = null;
      while (Date.now() < deadline) {
        page = await renderer.evaluate(READ_REPORT).catch(() => null);
        if (page !== null && predicate(page)) return page;
        await new Promise((resolveWait) => setTimeout(resolveWait, 50));
      }
      const error = journeyCheckFailure('J-11', name);
      error.detail = page;
      throw error;
    };
    const reportOffered = await readReport((page) => page.templates.length === 2, 'readers-report-offered-read');
    requireJourney(reportOffered.basis === '依据第 14 版定稿（评估的是修订版 r1）' && reportOffered.exemplars === `${NO_EXEMPLAR}。` && reportOffered.task === null &&
      JSON.stringify(reportOffered.templates) === JSON.stringify([
        ['author', '给作者的修改意见', null, [['prepare', '起草', false]]],
        ['editorial', '给编辑部 / 选题会的审读报告', null, [['prepare', '起草', false]]],
      ]), 'readers-report-offered-words', reportOffered);
    // 起草 prepares the plan and starts it at once (Issue #1410 item 11); the plan stays one disclosure away (查看任务).
    await pointerClick(renderer, waitFor, '.evaluation-readers-report-launch .task-launch-estimate > summary', 'readers-report-prepare');
    at('readers-report-preview-basis');
    // The template row's own 起草 starts through the bar (the bar is bound to the row's template), never the bar's first template.
    await launchTaskFromBar(renderer, waitFor, 'readers-report', undefined, ['评估记录', '定稿'],
      '[data-screen="book-evaluation"] .evaluation-readers-report li[data-template="author"] [data-readers-report-action="prepare"]');
    requireJourney(await renderer.evaluate(`window.ai7.inspectEvaluation({ recordId: null }).then((page) => page.readersReport.task?.template === 'author' && page.readersReport.task.taskIntentId === document.querySelector('#task-drawer')?.dataset.taskPlanRef)`) === true, 'readers-report-launched-template');
    const endedReport = await readReport((page) => ['settled', 'failed', 'interrupted'].includes(page.state), 'readers-report-ended');
    requireJourney(endedReport.state === 'settled', 'readers-report-settled', endedReport);
    // The plan in the editor's words: the 定稿 version and template it drafts from, no exemplar, its two steps, and that it writes
    // no marketing points and delivers nothing.
    const reportPlan = await renderer.evaluate(`window.ai7.inspectEvaluation({ recordId: null }).then((page) => window.ai7.inspectTaskPlan({ kind: 'readers-report', ref: page.readersReport.task.taskIntentId }))
      .then((plan) => JSON.stringify([plan.goal.sentence, plan.scope.reference, plan.steps.map((step) => step.label),
        plan.notDo.editorial.includes('不写营销要点：营销要点由交付物中的写作任务生成'), plan.notDo.editorial.includes('不交付、不发送：草稿在稿件编辑面上由你修改')]))`);
    requireJourney(reportPlan === JSON.stringify([
      '从第 14 版定稿的评估起草审稿意见「给作者的修改意见」：总体评价、主要优点、主要问题、修改建议与结论',
      ['评估记录第 14 版定稿（审稿评估方案 第 1 版）：各项得分与评语、主要优点与问题、风险与结论', NO_EXEMPLAR],
      ['逐章读取，找出可以引用的段落', '按模板写出审稿意见'], true, true,
    ]), 'readers-report-plan-words', reportPlan);

    at('readers-report-drafted');
    // AI7's draft waits to be opened; the other template can still be drafted; the 定稿 version it drafted from is unchanged.
    const draftedReport = await readReport((page) => page.templates[0]?.[2] !== null, 'readers-report-drafted-read');
    requireJourney(draftedReport.task === '审稿意见「给作者的修改意见」 · 已完成 · AI7 本地检查' && JSON.stringify(draftedReport.templates) === JSON.stringify([
      ['author', '给作者的修改意见', 'AI7 已写出草稿 · 依据第 14 版定稿 · 打开后在稿件编辑面上修改', [['create-draft', '打开草稿', false], ['open-task', '查看任务', false]]],
      ['editorial', '给编辑部 / 选题会的审读报告', null, [['prepare', '起草', false]]],
    ]), 'readers-report-drafted-words', draftedReport);
    const recordUnmoved = await renderer.evaluate(`window.ai7.inspectEvaluation({ recordId: null }).then((page) => JSON.stringify([page.record.ordinal, page.record.state, page.record.entries, page.recordCount]))`);
    requireJourney(recordUnmoved === JSON.stringify([14, 'finalized', 3, 14]), 'readers-report-record-unmoved', recordUnmoved);

    at('readers-report-draft-open');
    // 打开草稿: the draft on the manuscript surface, named by its type and 版本 1, its five sections under its title, with the
    // 工作流程 column beside it as every document has.
    await clickSelector(renderer, '[data-screen="book-evaluation"] .evaluation-readers-report li[data-template="author"] [data-readers-report-action="create-draft"]', 'readers-report-create-draft');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-manuscript-kind="derivative"][data-document-type-id="readers-report-author"] .editor-toolbar h2')?.textContent === '审稿意见 · 给作者的修改意见 · 版本 1' && document.querySelector('[data-testid="manuscript-editor"] > [data-block-id]') !== null`, 'readers-report-draft-surface', 120_000);
    const draftBlocks = await renderer.evaluate(`JSON.stringify(Array.from(document.querySelectorAll('[data-testid="manuscript-editor"] > [data-block-id]'), (block) => block.textContent ?? ''))`);
    const draftTexts = JSON.parse(draftBlocks);
    requireJourney(draftTexts[0] === '《评估旅程丙》审稿意见 · 给作者的修改意见' &&
      JSON.stringify(draftTexts.filter((text) => READERS_REPORT_HEADINGS.includes(text))) === JSON.stringify(READERS_REPORT_HEADINGS) &&
      draftTexts.length > READERS_REPORT_HEADINGS.length + 5, 'readers-report-draft-sections', draftTexts.length);
    await assertRenderer(renderer, `document.querySelector('.editor-shell[data-manuscript-kind="derivative"] aside.document-lens') instanceof HTMLElement`, 'readers-report-draft-lens');

    at('readers-report-version');
    // An edit in the draft's own journal, then 保存为版本: 版本 2.
    await assertRenderer(renderer, `(() => { const block = document.querySelectorAll('[data-testid="manuscript-editor"] > [data-block-id]')[2]; if (!(block instanceof HTMLElement)) return false; block.focus(); const range = document.createRange(); range.selectNodeContents(block); range.collapse(false); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); ${DIRECT_EDIT} && document.execCommand('insertText', false, ${JSON.stringify(DRAFT_EDIT)}); return block.textContent?.endsWith(${JSON.stringify(DRAFT_EDIT)}); })()`, 'readers-report-edit');
    await waitFor(renderer, `document.querySelector('[data-editor-persistence]')?.dataset.editorPersistence === 'pending'`, 'readers-report-edit-save-ready');
    await click(renderer, '保存', 'readers-report-edit-save');
    await waitFor(renderer, `document.querySelector('[data-editor-persistence]')?.dataset.editorPersistence === 'confirmed'`, 'readers-report-edit-durable');
    await clickSelector(renderer, '.editor-shell[data-manuscript-kind="derivative"] [data-document-action="saveVersion"]', 'readers-report-save-version');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-manuscript-kind="derivative"] .editor-toolbar h2')?.textContent === '审稿意见 · 给作者的修改意见 · 版本 2' && ${notice} === '已保存为版本 2'`, 'readers-report-version-saved', 120_000);

    at('readers-report-docx');
    // Back in 评估 the draft names 版本 2, and 导出… writes it as DOCX through the Save dialog: the card's review, the place it
    // returned, which writes it at once (Issue #1410).
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'readers-report-overview');
    await waitFor(renderer, `document.querySelector('.book-evaluation-summary[data-evaluation-state] [data-evaluation-action="open"]')`, 'readers-report-overview-ready', 60_000);
    await sidebarNavigate(renderer, SIDEBAR.section('evaluation'), 'readers-report-evaluation');
    const versioned = await readReport((page) => (page.templates[0]?.[2] ?? '').startsWith('草稿 · 版本 2'), 'readers-report-versioned');
    requireJourney(JSON.stringify(versioned.templates[0]) === JSON.stringify(['author', '给作者的修改意见', '草稿 · 版本 2 · 依据第 14 版定稿',
      [['open-draft', '打开草稿', false], ['open-task', '查看任务', false]]]) &&
      JSON.stringify(versioned.templates[1][3]) === JSON.stringify([['prepare', '起草', false]]), 'readers-report-versioned-words', versioned);
    await mkdir(draftExportsRoot, { recursive: true });
    await pointerClick(renderer, waitFor, '.evaluation-readers-report li[data-template="author"] [data-export-menu] > summary', 'readers-report-export-menu');
    await assertRenderer(renderer, `(() => { const menu=document.querySelector('.evaluation-readers-report li[data-template="author"] [data-export-menu]'); return menu.open && [...menu.querySelectorAll('[data-export-format-action]')].map(button => button.dataset.exportFormatAction).join(',') === 'docx,pdf,markdown' && menu.querySelectorAll('[data-export-clean]').length === 1; })()`, 'readers-report-export-four-choices');
    await pointerClick(renderer, waitFor, '[data-screen="book-evaluation"] .evaluation-readers-report li[data-template="author"] [data-export-format-action="docx"]', 'readers-report-export-open');
    const draftCard = `document.querySelector('[data-screen="book-evaluation"] .readers-report-export-slot > section.manuscript-export')`;
    await waitFor(renderer, `${draftCard}?.dataset.exportPhase === 'done' && ${draftCard}.querySelector('.export-receipt')?.dataset.exportOutcome === 'created'`, 'readers-report-export-written', 120_000);
    const writtenDraft = await readFile(draftExportPath);
    requireJourney(writtenDraft.length > 0 && writtenDraft.subarray(0, 2).toString('latin1') === 'PK' &&
      JSON.stringify(await readdir(draftExportsRoot)) === JSON.stringify([DRAFT_FILE]), 'readers-report-docx-written', writtenDraft.length);
    await clickSelector(renderer, '[data-screen="book-evaluation"] .readers-report-export-slot > section.manuscript-export [data-export-action="close"]', 'readers-report-export-close');

    // ---- 按我的修改重新生成 (Issue #429, plan slice S81b2; V2-UX-EVAL-008; Issue #1407) -------------------------------------
    at('evaluation-rewrite-offered');
    // The whole loop in ordinary mode (technicalLayerVisible=false): 修改报告 on the 定稿 report begins 第 15 版 from it; nothing is
    // changed yet, so there is nothing to regenerate from.
    const reportClosed = await evaluationMode(false, 'evaluation-rewrite-ordinary');
    // 0.7.9 wording follow-up (#1616): the report Task's drawer was painted in development mode; in ordinary mode its PLAN-007 line
    // (「计划说明，不是运行授权」) is not drawn — the engine's own computed style of the line, whatever the drawer last painted — and
    // the words are nowhere in what the window shows. The drawer is open beside the page at a wide window and closed at the Gate's
    // (overlay form), so the text is read from the page, which is always rendered: `innerText` of a closed drawer is its whole text
    // content, hidden lines included (hosted Gate 45394156356, where reduced motion closes the drawer without a transition).
    await assertRenderer(renderer, `(() => { const footer=document.querySelector('#task-drawer .task-drawer-footer'); return document.documentElement.dataset.technicalLayerVisible==='false' && footer instanceof HTMLElement && getComputedStyle(footer).display==='none' && !document.body.innerText.includes('不是运行授权'); })()`, 'evaluation-rewrite-drawer-footer-hidden');
    requireJourney(reportClosed.view === 'record' && reportClosed.record.heading.startsWith(`定稿 · ${todayLabel()} `) && reportClosed.editReport === '修改评估报告',
      'evaluation-rewrite-edit-offered', reportClosed);
    await clickSelector(renderer, '[data-evaluation-action="edit-report"]', 'evaluation-rewrite-begin');
    const fifteenth = await readEvaluation(renderer, (page) => ofToday(page.record?.heading) && page.rewrite !== null, 'evaluation-rewrite-begun');
    requireJourney(fifteenth.record.report === true && fifteenth.versions[0].startsWith(`评估报告 · ${todayLabel()} `) && untold(fifteenth.versions[1]) === untold(reportClosed.versions[0]) &&
      fifteenth.rewrite.reason === '先修改并保存评分、评语、优缺点或总评：重新生成会按你保存的修改重出报告。' &&
      JSON.stringify(fifteenth.record.comments) === JSON.stringify(AI7_COMMENTS.map(([, comment]) => comment)) && fifteenth.record.verdict === '' &&
      JSON.stringify(fifteenth.market.lists) === JSON.stringify(MARKET_LISTS), 'evaluation-rewrite-begun-words', fifteenth);
    // Two scores of the editor's own, each with its reason, saved.
    await fill(renderer, `${item('structure-and-coherence')} [data-evaluation-field="score"]`, '13', 'evaluation-rewrite-structure');
    await tick(renderer, `${item('structure-and-coherence')} [data-evaluation-field="adjustment-reason"][value="too-high"]`, 'evaluation-rewrite-structure-reason');
    await fill(renderer, `${item('readers-and-market')} [data-evaluation-field="score"]`, '10', 'evaluation-rewrite-market');
    await tick(renderer, `${item('readers-and-market')} [data-evaluation-field="adjustment-reason"][value="insufficient-basis"]`, 'evaluation-rewrite-market-reason');
    await clickSelector(renderer, '[data-evaluation-action="save"]', 'evaluation-rewrite-save');
    await waitFor(renderer, `document.querySelector('[data-evaluation-action="prepare-rewrite"]')?.disabled===false`, 'evaluation-rewrite-model-ready');
    const rewriteOffered = await readEvaluation(renderer, (page) => page.record?.entries === '2' && page.rewrite?.actions.length === 2, 'evaluation-rewrite-offered-read');
    requireJourney(JSON.stringify(rewriteOffered.rewrite.actions) === JSON.stringify([['prepare-rewrite', '按我的修改重新生成评估报告', false], ['preview-rewrite', '先看计划', false]]) && rewriteOffered.rewrite.reason === null &&
      JSON.stringify(rewriteOffered.record.items.map(([, , score]) => score)) === JSON.stringify(['16.5', '15', '13', '14', '10']), 'evaluation-rewrite-offered-words', rewriteOffered.rewrite);
    // A rewrite reads only what is saved; edits still in the form are saved first by the same click (Issue #1410 item 12).

    at('evaluation-rewrite-run');
    // 按我的修改重新生成 is one click (Issue #1407): it prepares and starts at once over the saved changes, the manuscript, AI7's report
    // and the house's active editorial memory; the plan stays one disclosure away — the version and the save it follows, its two
    // steps, and that it moves no score and writes nothing into the version by itself. It runs on the J-04 adapter's fixture.
    requireJourney(await renderer.evaluate(`document.querySelectorAll('.evaluation [data-task-launch-kind]').length===3`)===true, 'evaluation-three-launch-bars');
    await pointerClick(renderer, waitFor, '[data-evaluation-action="preview-rewrite"]', 'evaluation-rewrite-prepare');
    await launchTaskFromBar(renderer, waitFor, 'evaluation-rewrite');
    const endedRewrite = await readEvaluation(renderer, (page) => ['settled', 'failed', 'interrupted'].includes(page.rewrite?.state), 'evaluation-rewrite-ended');
    requireJourney(endedRewrite.rewrite.state === 'settled' && endedRewrite.view === 'record', 'evaluation-rewrite-settled', endedRewrite.rewrite);
    const rewritePlan = await renderer.evaluate(`window.ai7.inspectEvaluation({ recordId: null }).then((page) => window.ai7.inspectTaskPlan({ kind: 'evaluation-rewrite', ref: page.rewrite.task.taskIntentId }))
      .then((plan) => JSON.stringify([plan.goal.sentence, plan.steps.map((step) => step.label),
        plan.notDo.editorial.includes('不改分数：每一项的分数照你保存的'), plan.notDo.editorial.includes('不自动写入评估：新版报告要你采用后才记入这一版'),
        plan.notDo.editorial.includes('不改你选定的结论，不改风险项')]))`);
    requireJourney(rewritePlan === JSON.stringify([
      '按你在第 15 版评估（第 2 次保存）中的修改重新生成评估报告（各项评语、总评、优点与问题），分数与结论不变；生成后由你决定采用还是放弃',
      ['逐章读取，记下能说明你所给分数与修改的依据', '按你的修改重新生成评估报告'], true, true, true,
    ]), 'evaluation-rewrite-plan-words', rewritePlan);
    // Its Task stays one click away in the drawer, settled, and no button there carries 授权.
    await clickSelector(renderer, '[data-evaluation-action="open-rewrite-task"]', 'evaluation-rewrite-open-task');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanState === 'settled' && Array.from(document.querySelectorAll('#task-drawer button'), (button) => button.textContent).every((label) => !label.includes('授权'))`, 'evaluation-rewrite-drawer-settled', 30_000);
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="close"]', 'evaluation-rewrite-drawer-close');
    await waitFor(renderer, `document.body.dataset.taskDrawer !== 'open'`, 'evaluation-rewrite-drawer-closed');

    at('evaluation-rewrite-proposal');
    // The regenerated report waits beside the version's own (Issue #1407): every 评语, the 总评 with its next step, and the
    // strengths and problems; nothing is written into the version yet.
    const waiting = await readEvaluation(renderer, (page) => page.rewrite?.proposal !== null && page.rewrite?.proposal !== undefined, 'evaluation-rewrite-proposal-read');
    requireJourney(waiting.rewrite.task === '按我的修改重新生成 · 已完成' && waiting.rewrite.proposal.current === 'true' &&
      waiting.rewrite.proposal.line === 'AI7 按你第 2 次保存的修改重新生成了评估报告（评语、总评、优点与问题），等你决定：采用后才记入这一版，分数与结论不变。' &&
      // How much it read, and each 评语's notes beside it (EVAL-006); nothing set aside.
      waiting.rewrite.proposal.reading === 'AI7 这次重新生成读了全书。' && waiting.rewrite.proposal.withheld.length === 0 &&
      JSON.stringify(waiting.rewrite.proposal.evidence) === JSON.stringify([3, 2, 4, 3, 0, 0, 0, 0]) &&
      JSON.stringify(waiting.rewrite.proposal.pairs) === JSON.stringify([
        ...AI7_COMMENTS.map(([itemId, comment], index) => [itemId, `现在：${comment}`, `重新生成：${REWRITTEN_COMMENTS[index]}`]),
        [null, '现在：（还没有写）', `重新生成：${REWRITTEN_VERDICT}`],
        [null, `现在：${waiting.record.strengths.join('；')}`, `重新生成：${REWRITTEN_STRENGTHS.join('；')}`],
        [null, `现在：${waiting.record.weaknesses.join('；')}`, `重新生成：${REWRITTEN_WEAKNESSES.join('；')}`],
      ]) && JSON.stringify(waiting.rewrite.proposal.lists) === JSON.stringify(['strengths', 'weaknesses']) && waiting.record.strengths.length > 0 &&
      JSON.stringify(waiting.rewrite.proposal.actions) === JSON.stringify([['rewrite-accept', '采用新版评估报告', false], ['rewrite-discard', '放弃', false]]) &&
      waiting.record.entries === '2' && JSON.stringify(waiting.record.comments) === JSON.stringify(AI7_COMMENTS.map(([, comment]) => comment)),
    'evaluation-rewrite-proposal-words', waiting.rewrite);

    at('evaluation-rewrite-accept');
    // 采用新版报告: a new entry of 第 15 版 with AI7's regenerated words, every score and reason as the editor left them — the new
    // version of the report on show, in ordinary mode.
    await clickSelector(renderer, '[data-evaluation-action="rewrite-accept"]', 'evaluation-rewrite-accept-click');
    await waitFor(renderer, `${notice} === '已采用新版报告：各项分数与结论没有改动。'`, 'evaluation-rewrite-accepted-status');
    const accepted = await readEvaluation(renderer, (page) => page.record?.entries === '3', 'evaluation-rewrite-accepted');
    requireJourney(JSON.stringify(accepted.record.comments) === JSON.stringify(REWRITTEN_COMMENTS) && accepted.record.verdict === REWRITTEN_VERDICT &&
      JSON.stringify(accepted.record.strengths) === JSON.stringify(REWRITTEN_STRENGTHS) && JSON.stringify(accepted.record.weaknesses) === JSON.stringify(REWRITTEN_WEAKNESSES) &&
      // The market section and the evidence come from the 初评 the version began from, untouched by the new version.
      JSON.stringify(accepted.market.lists) === JSON.stringify(MARKET_LISTS) && JSON.stringify(accepted.record.ai7Evidence) === JSON.stringify(waiting.record.ai7Evidence) &&
      JSON.stringify(accepted.record.conclusions) === JSON.stringify(waiting.record.conclusions) &&
      JSON.stringify(accepted.record.items.map(([, , score]) => score)) === JSON.stringify(['16.5', '15', '13', '14', '10']) &&
      JSON.stringify(accepted.record.ai7Items.map(([, , , ticked]) => ticked)) === JSON.stringify([[], [], ['too-high'], [], ['insufficient-basis']]) &&
      accepted.record.heading.startsWith(`编辑评分中（${todayLabel()} `) && accepted.record.heading.includes('开始）') && accepted.record.report === true && accepted.rewrite.proposal === null &&
      accepted.rewrite.decided === '上次重新生成已采用，分数不变。', 'evaluation-rewrite-accepted-words', accepted);
    const acceptedService = await renderer.evaluate(`window.ai7.inspectEvaluation({ recordId: null }).then((page) => JSON.stringify([page.record.entries, page.record.content.items.map((entry) => entry.score), page.rewrite.decided?.decision ?? null, page.record.content.strengths, page.record.content.weaknesses]))`);
    requireJourney(acceptedService === JSON.stringify([3, [16.5, 15, 13, 14, 10], 'accepted', REWRITTEN_STRENGTHS, REWRITTEN_WEAKNESSES]), 'evaluation-rewrite-accepted-service', acceptedService);
    at('evaluation-ai-lock');
    // 🔒 锁定本项 / 锁定本节 (Issue #1412), still in ordinary mode: one click locks a dimension's 评语 and another the 总评 against
    // the next 按我的修改重新生成, each saved at once as an entry of 第 15 版 that changes no word and no score; unlocking leaves
    // the version's words exactly as they were. The guard that keeps locked words through a regeneration is the service's.
    const lockToggle = (key) => `[data-screen="book-evaluation"] .evaluation-record [data-evaluation-ai-lock="${key}"]`;
    const lockState = (key) => `document.querySelector(${JSON.stringify(lockToggle(key))})?.getAttribute('aria-pressed')`;
    await waitFor(renderer, `${lockState('literary-quality')} === 'false' && ${lockState('verdict')} === 'false' && document.querySelector(${JSON.stringify(lockToggle('readiness'))}) === null`,
      'evaluation-ai-lock-offered');
    await clickSelector(renderer, lockToggle('literary-quality'), 'evaluation-ai-lock-item');
    await readEvaluation(renderer, (page) => page.record?.entries === '4', 'evaluation-ai-lock-item-saved');
    await waitFor(renderer, `${lockState('literary-quality')} === 'true' && document.querySelector(${JSON.stringify(lockToggle('literary-quality'))}).textContent === '🔒 已锁定'`, 'evaluation-ai-lock-item-pressed');
    await clickSelector(renderer, lockToggle('verdict'), 'evaluation-ai-lock-verdict');
    await readEvaluation(renderer, (page) => page.record?.entries === '5', 'evaluation-ai-lock-verdict-saved');
    const lockedService = await renderer.evaluate(`window.ai7.inspectEvaluation({ recordId: null }).then((page) => JSON.stringify([page.record.content.aiLocked ?? null, page.record.content.items.map((entry) => entry.score), page.record.content.verdict]))`);
    requireJourney(lockedService === JSON.stringify([['literary-quality', 'verdict'], [16.5, 15, 13, 14, 10], REWRITTEN_VERDICT]), 'evaluation-ai-lock-service', lockedService);
    for (const [key, entries] of [['literary-quality', '6'], ['verdict', '7']]) {
      await clickSelector(renderer, lockToggle(key), `evaluation-ai-unlock-${key}`);
      await readEvaluation(renderer, (page) => page.record?.entries === entries, `evaluation-ai-unlock-${key}-saved`);
    }
    const unlocked = await readEvaluation(renderer, (page) => page.record?.entries === '7', 'evaluation-ai-unlocked');
    const unlockedService = await renderer.evaluate(`window.ai7.inspectEvaluation({ recordId: null }).then((page) => JSON.stringify([Object.hasOwn(page.record.content, 'aiLocked'), page.record.content.verdict]))`);
    requireJourney(unlockedService === JSON.stringify([false, REWRITTEN_VERDICT]) && JSON.stringify(unlocked.record.comments) === JSON.stringify(REWRITTEN_COMMENTS),
      'evaluation-ai-unlocked-words', [unlockedService, unlocked.record.comments]);
    await evaluationMode(true, 'evaluation-rewrite-developer');

    // ---- 就地反馈轻问 after a Proposal Decision (Issue #61, plan slice S26a; FDBK-001 to FDBK-007, PDEC-009, MARK-005) -------
    at('decision-feedback-suggestions');
    // Two 修改建议 of the Journey's own words on the same manuscript, made through the selection menu as J-05 makes them.
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'decision-open-manuscript');
    await waitFor(renderer, `document.querySelector('[data-screen="editor"]') && document.querySelector('[data-testid="manuscript-editor"] > [data-block-id]')`, 'decision-editor', 120_000);
    await assertRenderer(renderer, MARK_HELPERS, 'decision-page-helpers');
    // Two paragraphs whose first 40 code units are 40 graphemes, so a range by offset is a range of characters.
    const markable = await renderer.evaluate(`(() => { const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }); return Array.from(document.querySelectorAll('[data-testid="manuscript-editor"] > p[data-block-id]')).filter((node) => { const head = (node.textContent ?? '').slice(0, 40); return head.length === 40 && Array.from(segmenter.segment(head)).length === 40; }).slice(0, 2).map((node) => node.dataset.blockId); })()`);
    requireJourney(Array.isArray(markable) && markable.length === 2 && markable.every((id) => /^blk_[0-9a-f]{24}$/.test(id)), 'decision-markable-paragraphs');
    const [rejectBlock, applyBlock] = markable;
    for (const [blockId, words, name] of [[rejectBlock, SUGGESTION_REJECTED, 'decision-suggestion-rejected'], [applyBlock, SUGGESTION_APPLIED, 'decision-suggestion-applied']]) {
      await openSelectionMenu(renderer, blockId, 2, 6, `${name}-menu`);
      await chooseMenuItem(renderer, 'add-change-suggestion', `${name}-choose`);
      await waitFor(renderer, `window.__j11.composer()?.dataset.markComposer === 'create-change-suggestion'`, `${name}-composer`);
      await assertRenderer(renderer, `window.__j11.write('proposedText', ${JSON.stringify(words)}) && window.__j11.act('submit')`, `${name}-submit`);
      await waitFor(renderer, `window.__j11.mark('change-suggestion', ${JSON.stringify(blockId)}).length > 0 && window.__j11.composer() === null`, `${name}-drawn`);
    }

    at('decision-feedback-dismiss');
    // F-05 part 2a (Issue #1109): a decision no longer opens the reason row by itself; the learning ask follows the persisted
    // 经常 / 偶尔 / 关闭, 偶尔 by default. Under 关闭 the service offers nothing for an eligible rejection — awaited below through
    // the same public offer the card makes — and the editor's own 补充原因… remains.
    requireJourney((await renderer.evaluate(`window.ai7.getPreferences()`))?.values?.['learning.askFrequency'] === 'occasionally', 'learning-ask-frequency-default-before-off');
    await renderer.evaluate(`window.ai7.savePreference({key:'learning.askFrequency',value:'off'})`);
    await openMarkCard(renderer, 'change-suggestion', rejectBlock, 'decision-reject-card');
    await assertRenderer(renderer, `window.__j11.act('reject')`, 'decision-reject');
    const dismissed = await readDecision(renderer, (card) => card.state === 'none' && card.later === '补充原因…', 'decision-dismissed');
    const offAfterRejection = await renderer.evaluate(`(async () => { const decisionId = window.__j11.card()?.dataset.learningDecisionId; return decisionId ? { decisionId, ask: await window.ai7.recordLearningReasonAsk({ action: 'offer', decisionId }) } : null; })()`);
    requireJourney(offAfterRejection !== null && offAfterRejection.ask === null, 'learning-off-offers-nothing-after-rejection', offAfterRejection);
    await assertRenderer(renderer, `!document.querySelector('[data-learning-reason-ask]')`, 'learning-off-no-ask-after-rejection');
    requireJourney(dismissed.prompt === null && dismissed.reason === null && dismissed.later === '补充原因…', 'decision-dismissed-words', dismissed);
    await pressEscape(renderer);
    await waitFor(renderer, `window.__j11.card() === null`, 'decision-dismissed-closed');
    await openMarkCard(renderer, 'change-suggestion', rejectBlock, 'decision-dismissed-reopen');
    const reopenedDismissed = await readDecision(renderer, (card) => card.state === 'none', 'decision-dismissed-reopened');
    requireJourney(reopenedDismissed.prompt === null && reopenedDismissed.later === '补充原因…', 'decision-dismissed-not-asked-again', reopenedDismissed);

    at('decision-feedback-own-accord');
    // Of the editor's own accord: 补充原因… opens the same row, ending in 取消 rather than 不说明; their own words under
    // `其他 / 自行输入` are recorded as theirs; 改原因… records a successor, the first reason kept on record.
    await assertRenderer(renderer, `window.__j11.act('reason-add')`, 'decision-add');
    const adding = await readDecision(renderer, (card) => card.prompt?.mode === 'add', 'decision-adding');
    requireJourney(adding.prompt.end === '取消' && adding.prompt.chips.every(([, pressed]) => pressed === false), 'decision-adding-words', adding);
    await assertRenderer(renderer, `window.__j11.act('reason-cancel')`, 'decision-add-cancel');
    await readDecision(renderer, (card) => card.prompt === null && card.focus === 'reason-add', 'decision-add-cancel-focus');
    await assertRenderer(renderer, `window.__j11.act('reason-add')`, 'decision-add-again');
    await assertRenderer(renderer, `window.__j11.act('reason-own')`, 'decision-own');
    await waitFor(renderer, `window.__j11.card()?.querySelector('[data-mark-form="decision-reason"] [data-mark-field="reason"]') !== null`, 'decision-own-form');
    await assertRenderer(renderer, `window.__j11.write('reason', ${JSON.stringify(OWN_REASON)}) && window.__j11.act('submit')`, 'decision-own-submit');
    await waitFor(renderer, `${notice} === '已记下你的原因。'`, 'decision-own-status');
    const own = await readDecision(renderer, (card) => card.state === 'given', 'decision-own-recorded');
    requireJourney(JSON.stringify(own.reason) === JSON.stringify(['free-text', `你的原因：${OWN_REASON}`]) && own.later === '改原因…' && own.prompt === null, 'decision-own-words', own);
    requireJourney(own.reasonSource === '原因来源：你自行输入的文字', 'decision-own-source', own.reasonSource);
    await assertRenderer(renderer, `window.__j11.act('reason-revise')`, 'decision-revise');
    await readDecision(renderer, (card) => card.prompt?.mode === 'revise', 'decision-revising');
    await assertRenderer(renderer, `window.__j11.act('reason-cancel')`, 'decision-revise-cancel');
    await readDecision(renderer, (card) => card.prompt === null && card.focus === 'reason-revise', 'decision-revise-cancel-focus');
    await assertRenderer(renderer, `window.__j11.act('reason-revise')`, 'decision-revise-again');
    await assertRenderer(renderer, `(() => { const chip = window.__j11.card()?.querySelector('[data-mark-reason-chip="证据不足"]'); if (!(chip instanceof HTMLButtonElement)) return false; chip.click(); return true; })()`, 'decision-revise-chip');
    await waitFor(renderer, `${notice} === '已改好原因；原来的原因仍留在记录里。'`, 'decision-revise-status');
    const revisedCard = await readDecision(renderer, (card) => card.reason?.[0] === 'suggested', 'decision-revised');
    requireJourney(revisedCard.reason[1].startsWith('你的原因：证据不足（') && revisedCard.reason[1].endsWith(' 改过）') && revisedCard.later === '改原因…', 'decision-revised-words', revisedCard);
    requireJourney(revisedCard.reasonSource === '原因来源：你选择的选项', 'decision-revised-source', revisedCard.reasonSource);
    await pressEscape(renderer);
    await waitFor(renderer, `window.__j11.card() === null`, 'decision-revised-closed');

    at('decision-feedback-after-apply');
    // 接受并应用 under 关闭 asks nothing either: moving on records nothing, and reopened, the card offers 补充原因… with the service
    // holding no entry after the decision.
    await openMarkCard(renderer, 'change-suggestion', applyBlock, 'decision-apply-card');
    await assertRenderer(renderer, `window.__j11.act('accept-and-apply')`, 'decision-accept-and-apply');
    const applied = await readDecision(renderer, (card) => card.applied && card.later === '补充原因…', 'decision-applied-asked');
    requireJourney(applied.state === 'none' && applied.prompt === null, 'decision-applied-asked-words', applied);
    const offAfterApply = await renderer.evaluate(`(async () => { const decisionId = window.__j11.card()?.dataset.learningDecisionId; return decisionId ? { decisionId, ask: await window.ai7.recordLearningReasonAsk({ action: 'offer', decisionId }) } : null; })()`);
    requireJourney(offAfterApply !== null && offAfterApply.ask === null, 'learning-off-offers-nothing-after-apply', offAfterApply);
    await assertRenderer(renderer, `!document.querySelector('[data-learning-reason-ask]')`, 'learning-off-no-ask-after-apply');
    await pressEscape(renderer);
    await waitFor(renderer, `window.__j11.card() === null`, 'decision-applied-moved-on');
    await openMarkCard(renderer, 'change-suggestion', applyBlock, 'decision-applied-reopen');
    const movedOn = await readDecision(renderer, (card) => card.applied && card.state === 'none', 'decision-applied-reopened');
    requireJourney(movedOn.prompt === null && movedOn.later === '补充原因…', 'decision-applied-not-asked-again', movedOn);
    const appliedMark = await renderer.evaluate(`window.__j11.card()?.dataset.markCard ?? null`);
    requireJourney(typeof appliedMark === 'string', 'decision-applied-mark-identity');
    const appliedDecision = await renderer.evaluate(`(async () => { const work = (await window.ai7.listPriorWork()).find((entry) => entry.bookTitle === ${JSON.stringify(THIRD.title)}); const card = await window.ai7.getEditorialMarkCard({ manuscriptId: work.manuscriptId, branchId: work.branchId, markId: ${JSON.stringify(appliedMark)} }); return card.suggestion.decision; })()`);
    requireJourney(appliedDecision?.disposition === 'accepted' && appliedDecision.reasonState === 'none' && appliedDecision.feedbackEntries === 0 && appliedDecision.reason === null,
      'decision-applied-nothing-recorded', appliedDecision);

    at('j14-decision-feedback-keyboard');
    // Without a pointer: Enter on 补充原因… opens the row with the focus on its first reason, and Escape leaves it.
    if (await renderer.evaluate(`window.__j11.card()?.querySelector('.editorial-mark-more')?.open===false`)) {
      await assertRenderer(renderer, `(() => { const summary=window.__j11.card()?.querySelector('.editorial-mark-more > summary'); if(!(summary instanceof HTMLElement))return false; summary.focus(); return document.activeElement===summary; })()`, 'decision-keyboard-more-focused');
      await pressEnter(renderer);
      await waitFor(renderer, `window.__j11.card()?.querySelector('.editorial-mark-more')?.open===true`, 'decision-keyboard-more-open');
    }
    await assertRenderer(renderer, `(() => { const add = window.__j11.card()?.querySelector('[data-mark-action="reason-add"]'); if (!(add instanceof HTMLButtonElement)) return false; add.focus(); return document.activeElement === add; })()`, 'decision-keyboard-focused');
    await pressEnter(renderer);
    const keyboardRow = await readDecision(renderer, (card) => card.prompt?.mode === 'add' && card.focus === '语言更准确', 'decision-keyboard-row');
    requireJourney(keyboardRow.prompt.end === '取消', 'decision-keyboard-row-words', keyboardRow);
    await pressEscape(renderer);
    await waitFor(renderer, `window.__j11.card() === null`, 'decision-keyboard-closed');

    at('decision-feedback-restart');
    // A restart asks nothing again: the rejection keeps its changed reason, and the acceptance nobody explained still waits
    // only for the editor's own 补充原因….
    await close();
    cancellation.throwIfRequested();
    await launch();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`, 'decision-restart-ready');
    await clickSelector(renderer, `[data-screen="landing"] button[data-book-id=${JSON.stringify(thirdId)}]`, 'decision-restart-book');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(thirdId)}]') && document.querySelector('[data-testid="manuscript-editor"] > [data-block-id]')`, 'decision-restart-manuscript', 120_000);
    await assertRenderer(renderer, MARK_HELPERS, 'decision-restart-helpers');
    await openMarkCard(renderer, 'change-suggestion', rejectBlock, 'decision-restart-rejected');
    const keptRejected = await readDecision(renderer, (card) => card.state === 'given', 'decision-restart-rejected-read');
    requireJourney(keptRejected.prompt === null && keptRejected.reason?.[0] === 'suggested' && keptRejected.reason[1].startsWith('你的原因：证据不足（'), 'decision-restart-rejected-kept', keptRejected);
    await pressEscape(renderer);
    await waitFor(renderer, `window.__j11.card() === null`, 'decision-restart-rejected-closed');
    await openMarkCard(renderer, 'change-suggestion', applyBlock, 'decision-restart-applied');
    const keptApplied = await readDecision(renderer, (card) => card.applied && card.state === 'none', 'decision-restart-applied-read');
    requireJourney(keptApplied.prompt === null && keptApplied.later === '补充原因…', 'decision-restart-applied-not-asked', keptApplied);
    await pressEscape(renderer);

    // ---- 质量与学习 › 学习准入 (Issue #61, plan slice S26b; LEARN-001 to LEARN-012, ATTN-009, FDBK-013) --------------------
    at('learning-attention');
    // 待我处理 lists the Book once, in 等待你的决定: two of its records say why — the rejection's reason and the synopsis's
    // own words — and wait for the editor; the acceptance nobody explained and the bare 准确 are no material.
    const learningItem = `learning-materials:${thirdId}`;
    const learningSelector = `[data-screen="global-attention"] li.global-attention-item[data-attention-item=${JSON.stringify(learningItem)}]`;
    await sidebarNavigate(renderer, SIDEBAR.destination('attention'), 'learning-attention-entry');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(learningSelector)}) !== null`, 'learning-attention-listed', 30_000);
    const learningListed = await renderer.evaluate(readAttentionItem(learningSelector));
    requireJourney(learningListed?.group === 'decisions' && learningListed.state === 'learning-materials-pending' && learningListed.book === `《${THIRD.title}》` &&
      learningListed.object === '学习材料 · 2 条待定' && learningListed.pill === '学习准入待处理' && learningListed.next === '定学习准入…',
    'learning-attention-words', learningListed);
    await clickSelector(renderer, `${learningSelector} button.global-attention-open`, 'learning-attention-open');
    const learningOpened = await readLearning(renderer, (page) => page.books.length === 1, 'learning-opened');
    requireJourney(learningOpened.basis === LEARNING_BASIS && learningOpened.books[0].bookId === thirdId && learningOpened.books[0].heading === `《${THIRD.title}》 · 2 条` &&
      learningOpened.books[0].people === '作者与责编：尚未填写' && learningOpened.card === null &&
      JSON.stringify(learningOpened.books[0].materials) === JSON.stringify([
        ['proposal-decision', 'pending', '待定', '修改建议 · 拒绝'], ['analysis-feedback', 'pending', '待定', '分析反馈 · 全书梗概'],
      ]), 'learning-opened-words', learningOpened);

    at('learning-review-card');
    // 查看… opens the Review Card in place at its heading: the bounded material, where it came from, why it is one, the basis,
    // what it could later influence, and no decision yet; 仅纳入当前图书 marked 建议 and chosen to begin with (Issue #1410
    // item 31), 纳入当前书系 shown with why it is not there, and 记录学习准入决定 ready.
    await clickSelector(renderer, `${learningRow('proposal-decision')} [data-learning-action="open"]`, 'learning-open-card');
    const learningCard = await readLearning(renderer, (page) => page.card?.material === 'proposal-decision', 'learning-card');
    requireJourney(learningCard.card.heading === '修改建议 · 拒绝' && JSON.stringify(learningCard.card.excerptHeads) === JSON.stringify(['原文', '建议', '你的原因']) &&
      learningCard.card.excerptTail === '你的原因：证据不足' && learningCard.card.facts.rationale === '你说明了为什么这样处理：它可以帮 AI7 以后的建议更接近你的判断。' &&
      learningCard.card.facts.basis === undefined && learningCard.card.facts.influence === LEARNING_INFLUENCE && learningCard.card.facts.decision === '还没有决定。' &&
      learningCard.card.facts.task === undefined &&
      JSON.stringify(learningCard.card.choices) === JSON.stringify([['book', true, false], ['series', false, true], ['house', false, false], ['excluded', false, false], ['deferred', false, false]]) &&
      learningCard.card.recommended === 'book' && learningCard.card.seriesReason === '还没有书系：书系接通后，才能把材料纳入书系。' &&
      learningCard.card.consequence === `仅纳入当前图书：它只在《${THIRD.title}》里帮 AI7 学习。` && learningCard.card.record === 'enabled' && JSON.stringify(learningCard.focus) === JSON.stringify(['proposal-decision', 'H4']),
    'learning-card-words', learningCard);

    at('learning-decide');
    // 纳入本社经验 says its house-wide consequence beside it before anything is recorded, 仅纳入当前图书 the Book's; with the
    // editor's note, 记录学习准入决定 records the Book, and the row reads 已决定 with the focus back on 查看….
    await tick(renderer, `${learningRow('proposal-decision')} .learning-choices input[value="house"]`, 'learning-choose-house');
    const houseCard = await readLearning(renderer, (page) => typeof page.card?.consequence === 'string', 'learning-house-consequence');
    requireJourney(houseCard.card.consequence === '纳入本社经验：本社以后的图书都可能从它学习。' && houseCard.card.record === 'enabled', 'learning-house-words', houseCard.card);
    await tick(renderer, `${learningRow('proposal-decision')} .learning-choices input[value="book"]`, 'learning-choose-book');
    const bookCard = await readLearning(renderer, (page) => page.card?.consequence?.startsWith('仅纳入当前图书') === true, 'learning-book-consequence');
    requireJourney(bookCard.card.consequence === `仅纳入当前图书：它只在《${THIRD.title}》里帮 AI7 学习。`, 'learning-book-words', bookCard.card);
    await fill(renderer, `${learningRow('proposal-decision')} [data-learning-field="note"]`, LEARNING_NOTE, 'learning-note');
    await clickSelector(renderer, `${learningRow('proposal-decision')} [data-learning-action="record"]`, 'learning-record');
    await waitFor(renderer, `${notice} === '学习准入决定已记录。'`, 'learning-recorded-status');
    const learningRecorded = await readLearning(renderer, (page) => page.card === null && page.books[0]?.materials[0]?.[1] === 'decided', 'learning-recorded');
    requireJourney(learningRecorded.books[0].materials[0][2] === '已决定' && JSON.stringify(learningRecorded.focus) === JSON.stringify(['proposal-decision', 'open']),
      'learning-recorded-words', learningRecorded);
    const learningService = await renderer.evaluate(`window.ai7.inspectLearningMaterials({ bookId: ${JSON.stringify(thirdId)} }).then((projection) => projection.books[0].materials.map((material) => [material.kind, material.state, material.decision?.choice ?? null, material.decision?.note ?? null, material.decisions]))`);
    requireJourney(JSON.stringify(learningService) === JSON.stringify([['proposal-decision', 'decided', 'book', LEARNING_NOTE, 1], ['analysis-feedback', 'pending', null, null, 0]]),
      'learning-recorded-service', learningService);

    at('learning-defer');
    // 稍后决定 on the synopsis's own words keeps it unresolved — neither taught from nor excluded — and 待我处理 still lists the
    // Book once, as left for later.
    await clickSelector(renderer, `${learningRow('analysis-feedback')} [data-learning-action="open"]`, 'learning-open-analysis');
    const analysisCard = await readLearning(renderer, (page) => page.card?.material === 'analysis-feedback', 'learning-analysis-card');
    const analysisSourceTask = await renderer.evaluate(`window.ai7.inspectLearningMaterials({ bookId: ${JSON.stringify(thirdId)} }).then((projection) => projection.books[0].materials.find((material) => material.kind === 'analysis-feedback')?.sourceTask ?? null)`);
    requireJourney(analysisCard.card.heading === '分析反馈 · 全书梗概' && JSON.stringify(analysisCard.card.excerptHeads) === JSON.stringify(['全书梗概', '你的判断']) &&
      analysisCard.card.excerptTail === `你的判断：不完整 · ${SYNOPSIS_REASON}` && analysisSourceTask !== null &&
      analysisCard.card.facts.task === `${analysisSourceTask.label} · ${analysisSourceTask.taskIntentId}`, 'learning-analysis-card-words', analysisCard.card);
    await tick(renderer, `${learningRow('analysis-feedback')} .learning-choices input[value="deferred"]`, 'learning-choose-deferred');
    await clickSelector(renderer, `${learningRow('analysis-feedback')} [data-learning-action="record"]`, 'learning-defer-record');
    const learningDeferred = await readLearning(renderer, (page) => page.card === null && page.books[0]?.materials[1]?.[1] === 'deferred', 'learning-deferred');
    requireJourney(learningDeferred.books[0].materials[1][2] === '稍后决定', 'learning-deferred-words', learningDeferred);
    await sidebarNavigate(renderer, SIDEBAR.destination('attention'), 'learning-deferred-attention');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(learningSelector)})?.dataset.attentionState === 'learning-materials-deferred'`, 'learning-deferred-listed', 30_000);
    const deferredListed = await renderer.evaluate(readAttentionItem(learningSelector));
    requireJourney(deferredListed?.object === '学习材料 · 1 条稍后决定' && deferredListed.pill === '学习准入待处理 · 稍后决定', 'learning-deferred-attention-words', deferredListed);
    await clickSelector(renderer, `${learningSelector} button.global-attention-open`, 'learning-deferred-open');
    await readLearning(renderer, (page) => page.books.length === 1 && page.books[0].materials[1]?.[1] === 'deferred', 'learning-deferred-reopened');

    at('j14-learning-keyboard');
    // Without a pointer: Enter on 查看… opens the card at its heading, the decision it has stated and nothing chosen anew, and
    // Escape closes it with nothing recorded and the focus back on 查看….
    const decidedOpen = `${learningRow('proposal-decision')} [data-learning-action="open"]`;
    await assertRenderer(renderer, `(() => { const open = document.querySelector(${JSON.stringify(decidedOpen)}); if (!(open instanceof HTMLButtonElement)) return false; open.focus(); return document.activeElement === open; })()`, 'learning-keyboard-focused');
    await pressEnter(renderer);
    const keyboardLearning = await readLearning(renderer, (page) => page.card?.material === 'proposal-decision' && page.focus?.[1] === 'H4', 'learning-keyboard-card');
    requireJourney((keyboardLearning.card.facts.decision ?? '').startsWith('仅纳入当前图书 · ') && (keyboardLearning.card.facts.decision ?? '').endsWith(` · ${LEARNING_NOTE}`) &&
      keyboardLearning.card.choices.every(([, checked]) => checked === false), 'learning-keyboard-card-words', keyboardLearning.card);
    await pressEscape(renderer);
    await readLearning(renderer, (page) => page.card === null && JSON.stringify(page.focus) === JSON.stringify(['proposal-decision', 'open']), 'learning-keyboard-closed');

    at('j14-learning-reflow-forced-colors');
    // At 200% the Book, an open card, its facts and its choices reflow into the width; without colour each keeps its border.
    await clickSelector(renderer, decidedOpen, 'learning-reflow-open');
    await readLearning(renderer, (page) => page.card?.material === 'proposal-decision', 'learning-reflow-card');
    await tick(renderer, `${learningRow('proposal-decision')} .learning-choices input[value="house"]`, 'learning-reflow-house');
    await renderer.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 800, deviceScaleFactor: 2, mobile: false });
    // The sidebar shows icons only at this width, every row keeping its name (Issue #934; §0.3).
    await waitFor(renderer, SIDEBAR_ICONS_ONLY, 'sidebar-icons-only', 10_000);
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    await waitFor(renderer, `(() => { const root = document.documentElement; const parts = [document.querySelector('.learning-book'), document.querySelector('.learning-card'), document.querySelector('.learning-facts'), document.querySelector('.learning-choices')]; return parts.every((part) => part instanceof HTMLElement && part.scrollWidth <= part.clientWidth + 2) && root.scrollWidth <= root.clientWidth + 2; })()`, 'learning-reflow', 10_000);
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await renderer.send('Emulation.clearDeviceMetricsOverride');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    await assertRenderer(renderer, `(() => {
      if (!matchMedia('(forced-colors: active)').matches) return false;
      const parts = [document.querySelector('.learning-book'), document.querySelector('.learning-card'), document.querySelector('.learning-choices')];
      return parts.every((part) => part instanceof HTMLElement && getComputedStyle(part).borderTopStyle === 'solid');
    })()`, 'learning-forced-colors');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'none' }] });
    await clickSelector(renderer, `${learningRow('proposal-decision')} [data-learning-action="cancel"]`, 'learning-reflow-cancel');
    await readLearning(renderer, (page) => page.card === null, 'learning-reflow-closed');

    at('learning-restart');
    // A restart moves nothing: 质量与学习, opened from the landing, lists the one Book with material exactly as before.
    const learningBefore = await renderer.evaluate(`window.ai7.inspectLearningMaterials({ bookId: null }).then((projection) => JSON.stringify(projection))`);
    await close();
    cancellation.throwIfRequested();
    await launch();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`, 'learning-restart-ready');
    await sidebarNavigate(renderer, SIDEBAR.destination('quality'), 'learning-restart-open');
    await waitFor(renderer, `document.querySelector('#quality-tab-learning')?.getAttribute('aria-selected') === 'true'`, 'learning-sidebar-default');
    // Issue #934: 质量与学习 enters 学习准入; history checks explicitly choose 反馈历史.
    await clickSelector(renderer, '#quality-tab-learning', 'learning-restart-tab');
    const learningAfterPage = await readLearning(renderer, (page) => page.books.length === 1, 'learning-restart-page');
    requireJourney(JSON.stringify(learningAfterPage.books[0].materials.map(([kind, state]) => [kind, state])) === JSON.stringify([['proposal-decision', 'decided'], ['analysis-feedback', 'deferred']]),
      'learning-restart-page-words', learningAfterPage);
    const learningAfter = await renderer.evaluate(`window.ai7.inspectLearningMaterials({ bookId: null }).then((projection) => JSON.stringify(projection))`);
    requireJourney(typeof learningBefore === 'string' && learningAfter === learningBefore, 'learning-restart-unmoved');

    // ---- 质量与学习 › 反馈历史 (Issue #61, plan slice S26c; FDBK-009, FDBK-010, FDBK-013) ---------------------------------------
    at('feedback-history');
    // 反馈历史, where the landing opens 质量与学习: the Book's four pieces of feedback, newest first — the acceptance nobody
    // explained, the rejection with its reason as it stands, the entity's latest 准确 and the synopsis's own words — each read
    // as no more than it is, with nothing pending or counted.
    await clickSelector(renderer, '#quality-tab-feedback', 'feedback-history-tab');
    const history = await readHistory(renderer, (page) => page.entries.length === 4, 'feedback-history-read');
    requireJourney(history.note === FEEDBACK_HISTORY_NOTE && history.none === null &&
      JSON.stringify(history.books) === JSON.stringify([[`《${THIRD.title}》 · 4 条`, '作者与责编：尚未填写']]) &&
      JSON.stringify(history.entries) === JSON.stringify([
        ['proposal-decision', '修改建议 · 接受', '没有说明原因'],
        ['proposal-decision', '修改建议 · 拒绝', '原因：证据不足'],
        ['analysis-feedback', '分析反馈 · 人物与名称 · 准确', '没有说明原因'],
        ['analysis-feedback', '分析反馈 · 全书梗概 · 不完整', `原因：${SYNOPSIS_REASON}`],
      ]) && JSON.stringify(history.filters.origin) === JSON.stringify(['', ['全部', '修改建议', '分析反馈', '审阅']]) &&
      JSON.stringify(history.filters.author) === JSON.stringify(['', ['全部']]), 'feedback-history-words', history);
    await choose(renderer, '#feedback-filter-origin', 'analysis-feedback', 'feedback-filter-origin');
    const analysisOnly = await readHistory(renderer, (page) => page.entries.length === 2, 'feedback-filter-origin-read');
    requireJourney(analysisOnly.entries.every(([origin]) => origin === 'analysis-feedback') && analysisOnly.focus === 'feedback-filter-origin', 'feedback-filter-origin-words', analysisOnly);
    await choose(renderer, '#feedback-filter-origin', '', 'feedback-filter-origin-all');
    await readHistory(renderer, (page) => page.entries.length === 4, 'feedback-filter-origin-cleared');

    at('feedback-history-grouping');
    await choose(renderer, '#feedback-group-by', 'origin', 'history-group-origin');
    const byOrigin = await readHistory(renderer, (page) => page.grouping === 'origin', 'history-group-origin-ready');
    requireJourney(JSON.stringify(byOrigin.groups) === JSON.stringify([['修改建议 · 2 条', 2], ['分析反馈 · 2 条', 2]]) &&
      byOrigin.entryBooks.every((line) => line === `《${THIRD.title}》 · 作者与责编：尚未填写`) && byOrigin.focus === 'feedback-group-by',
      'history-group-origin-words');
    await choose(renderer, '#feedback-group-by', 'dimension', 'history-group-dimension');
    const byDimension = await readHistory(renderer, (page) => page.grouping === 'dimension', 'history-group-dimension-ready');
    requireJourney(JSON.stringify(byDimension.groups) === JSON.stringify([['未分类 · 2 条', 2], ['人物与名称 · 1 条', 1], ['全书梗概 · 1 条', 1]]) &&
      byDimension.entries.length === 4 && byDimension.focus === 'feedback-group-by', 'history-group-dimension-words');
    await choose(renderer, '#feedback-group-by', 'time', 'history-group-time');
    const byTime = await readHistory(renderer, (page) => page.grouping === 'time', 'history-group-time-ready');
    requireJourney(byTime.groups.every(([heading]) => /^\d{4}-\d{2}-\d{2} · \d+ 条$/u.test(heading)) &&
      byTime.groups.reduce((total, [, count]) => total + count, 0) === 4 && byTime.focus === 'feedback-group-by', 'history-group-time-words');
    await choose(renderer, '#feedback-group-by', 'book', 'history-group-book');
    await readHistory(renderer, (page) => page.grouping === 'book' && JSON.stringify(page.books) === JSON.stringify(history.books), 'history-group-book-ready');

    at('feedback-history-time-dimension');
    // Only calendar bounds leave this expression; no feedback text or manuscript payload is returned.
    const historyDays = await renderer.evaluate(`(async () => {
      const projection = await window.ai7.inspectFeedbackHistory();
      const day = (date) => String(date.getFullYear()).padStart(4, '0') + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
      const dates = projection.entries.map((entry) => new Date(entry.recordedAt)).sort((a, b) => a - b);
      const first = dates[0], last = dates.at(-1);
      const before = new Date(first), after = new Date(last);
      before.setDate(before.getDate() - 1); after.setDate(after.getDate() + 1);
      return { first: day(first), last: day(last), before: day(before), after: day(after) };
    })()`);
    await changeHistoryInput(renderer, 'from', historyDays.first, 'history-date-from');
    await readHistory(renderer, (page) => page.inputs.from === historyDays.first && page.entries.length === 4, 'history-date-from-ready');
    await changeHistoryInput(renderer, 'to', historyDays.last, 'history-date-to');
    await readHistory(renderer, (page) => page.inputs.to === historyDays.last && page.entries.length === 4 && page.focus === 'feedback-filter-to', 'history-date-inclusive');
    await changeHistoryInput(renderer, 'from', historyDays.after, 'history-date-invalid');
    await waitFor(renderer, `${status} === '请填写有效日期，截止日期不能早于起始日期。'`, 'history-date-invalid-said');
    await readHistory(renderer, (page) => page.inputs.from === historyDays.first && page.inputs.to === historyDays.last &&
      page.entries.length === 4 && page.focus === 'feedback-filter-from', 'history-date-invalid-preserved');
    await changeHistoryInput(renderer, 'from', '', 'history-date-clear-from');
    await readHistory(renderer, (page) => page.inputs.from === '' && page.entries.length === 4, 'history-date-clear-from-ready');
    await changeHistoryInput(renderer, 'to', historyDays.before, 'history-date-before');
    await readHistory(renderer, (page) => page.entries.length === 0 && page.none === '没有符合的反馈记录。' && page.focus === 'feedback-filter-to', 'history-date-before-empty');
    await changeHistoryInput(renderer, 'to', '', 'history-date-clear-to');
    await readHistory(renderer, (page) => page.inputs.to === '' && page.entries.length === 4, 'history-date-clear-to-ready');
    await changeHistoryInput(renderer, 'from', historyDays.after, 'history-date-after');
    await readHistory(renderer, (page) => page.entries.length === 0 && page.focus === 'feedback-filter-from', 'history-date-after-empty');
    await changeHistoryInput(renderer, 'from', '', 'history-date-reset');
    await readHistory(renderer, (page) => page.entries.length === 4 && page.inputs.from === '', 'history-date-reset-ready');
    await changeHistoryInput(renderer, 'dimension', '人物与名称', 'history-dimension-entity');
    await readHistory(renderer, (page) => page.entries.length === 1 && page.entries[0][1] === '分析反馈 · 人物与名称 · 准确' &&
      page.inputs.dimension === '人物与名称' && page.focus === 'feedback-filter-dimension', 'history-dimension-entity-ready');
    await changeHistoryInput(renderer, 'dimension', '', 'history-dimension-clear');
    await readHistory(renderer, (page) => page.entries.length === 4 && page.inputs.dimension === '', 'history-dimension-clear-ready');
    await toggleHistoryUnclassified(renderer, 'history-unclassified');
    await readHistory(renderer, (page) => page.unclassified && page.dimensionDisabled && page.entries.length === 2 &&
      page.entries.every((entry) => entry[0] === 'proposal-decision') && page.focus === 'feedback-filter-unclassified', 'history-unclassified-ready');
    await toggleHistoryUnclassified(renderer, 'history-unclassified-clear');
    await readHistory(renderer, (page) => !page.unclassified && !page.dimensionDisabled && page.entries.length === 4, 'history-unclassified-clear-ready');
    await choose(renderer, '#feedback-filter-signal', '拒绝', 'history-signal-rejected');
    await readHistory(renderer, (page) => page.entries.length === 1 && page.entries[0][1].endsWith(' · 拒绝') && page.focus === 'feedback-filter-signal', 'history-signal-rejected-ready');
    await choose(renderer, '#feedback-filter-signal', '不准确', 'history-signal-empty');
    await readHistory(renderer, (page) => page.entries.length === 0 && page.focus === 'feedback-filter-signal', 'history-signal-empty-ready');
    await choose(renderer, '#feedback-filter-signal', '', 'history-signal-clear');
    await readHistory(renderer, (page) => page.entries.length === 4, 'history-signal-clear-ready');

    at('feedback-history-attribution');
    // The Book's 作者 and 责编, set on its 工作概览, attribute its feedback (FDBK-013): 作者 冯五 keeps all four, 责编 郑三 with it
    // too, and with 来源 审阅 — the Book gave none — nothing is left, and the page says so.
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'attribution-back');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'attribution-landing');
    await clickSelector(renderer, `[data-screen="landing"] button[data-book-id=${JSON.stringify(thirdId)}]`, 'attribution-book');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(thirdId)}]')`, 'attribution-manuscript', 120_000);
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'attribution-overview');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(peopleSection)})?.dataset.peopleVersion === '0'`, 'attribution-people');
    await clickSelector(renderer, `${peopleSection} [data-people-action="edit"]`, 'attribution-edit');
    await fill(renderer, `${peopleSection} input[data-people-field="authors"]`, THIRD_PEOPLE.authors, 'attribution-authors');
    await fill(renderer, `${peopleSection} input[data-people-field="editors"]`, THIRD_PEOPLE.editors, 'attribution-editors');
    await clickSelector(renderer, `${peopleSection} [data-people-action="save"]`, 'attribution-save');
    await waitFor(renderer, `${notice} === '人员已保存' && document.querySelector(${JSON.stringify(peopleSection)})?.dataset.peopleVersion === '1'`, 'attribution-saved');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'attribution-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'attribution-landing-again');
    await sidebarNavigate(renderer, SIDEBAR.destination('quality'), 'attribution-quality');
    await clickSelector(renderer, '#quality-tab-feedback', 'attribution-quality-feedback');
    const attributed = await readHistory(renderer, (page) => page.books[0]?.[1] === `作者：${THIRD_PEOPLE.authors} · 责编：${THIRD_PEOPLE.editors}`, 'attribution-history');
    requireJourney(JSON.stringify(attributed.filters.author) === JSON.stringify(['', ['全部', THIRD_PEOPLE.authors]]) &&
      JSON.stringify(attributed.filters.editor) === JSON.stringify(['', ['全部', THIRD_PEOPLE.editors]]), 'attribution-filters', attributed.filters);
    await choose(renderer, '#feedback-filter-author', THIRD_PEOPLE.authors, 'attribution-author');
    await readHistory(renderer, (page) => page.filters.author?.[0] === THIRD_PEOPLE.authors && !page.loading, 'attribution-author-done');
    await choose(renderer, '#feedback-filter-editor', THIRD_PEOPLE.editors, 'attribution-editor');
    await readHistory(renderer, (page) => page.entries.length === 4 && page.filters.author?.[0] === THIRD_PEOPLE.authors && page.filters.editor?.[0] === THIRD_PEOPLE.editors, 'attribution-both');
    await choose(renderer, '#feedback-filter-origin', 'review-disposition', 'attribution-review');
    const noneLeft = await readHistory(renderer, (page) => page.entries.length === 0, 'attribution-none');
    requireJourney(noneLeft.none === '没有符合的反馈记录。' && noneLeft.books.length === 0, 'attribution-none-words', noneLeft);

    // A later 责编 takes nothing from the one before (FDBK-013, Issue #61 review): all four came before any people were saved,
    // so they stay with the first — 郑三 is still the 责编 offered and keeps all four, and each entry names whose it is.
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'later-back');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'later-landing');
    await clickSelector(renderer, `[data-screen="landing"] button[data-book-id=${JSON.stringify(thirdId)}]`, 'later-book');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(thirdId)}]')`, 'later-manuscript', 120_000);
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'later-overview');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(peopleSection)})?.dataset.peopleVersion === '1'`, 'later-people');
    await clickSelector(renderer, `${peopleSection} [data-people-action="edit"]`, 'later-edit');
    await fill(renderer, `${peopleSection} input[data-people-field="editors"]`, THIRD_PEOPLE.laterEditors, 'later-editors');
    await clickSelector(renderer, `${peopleSection} [data-people-action="save"]`, 'later-save');
    await waitFor(renderer, `${notice} === '人员已保存' && document.querySelector(${JSON.stringify(peopleSection)})?.dataset.peopleVersion === '2'`, 'later-saved');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'later-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'later-landing-again');
    await sidebarNavigate(renderer, SIDEBAR.destination('quality'), 'later-quality');
    await clickSelector(renderer, '#quality-tab-feedback', 'later-quality-feedback');
    const later = await readHistory(renderer, (page) => page.books[0]?.[1] === `作者：${THIRD_PEOPLE.authors} · 责编：${THIRD_PEOPLE.laterEditors}`, 'later-history');
    const firstPeople = `当时的人员 · 作者：${THIRD_PEOPLE.authors} · 责编：${THIRD_PEOPLE.editors}`;
    requireJourney(JSON.stringify(later.filters.editor) === JSON.stringify(['', ['全部', THIRD_PEOPLE.editors]]) &&
      later.people.length === 4 && later.people.every((line) => line === firstPeople), 'later-attribution', { filters: later.filters, people: later.people });
    await choose(renderer, '#feedback-filter-editor', THIRD_PEOPLE.editors, 'later-editor');
    await readHistory(renderer, (page) => page.entries.length === 4 && page.filters.editor?.[0] === THIRD_PEOPLE.editors, 'later-editor-keeps');

    at('feedback-history-open');
    // #911 synchronized delta: passive provider-free edit metrics share this history page.
    await waitFor(renderer, `(document.querySelector('[data-edit-quality-signals]')?.textContent ?? '').includes('建议保留率：')`, 'open-history');
    // Each entry opens its exact record: the rejection, the manuscript with its 修改建议's card and the reason as it stands; the
    // entity's judgment, ②A on the revision it judged — the current one — on 人物与名称, not the tab ②A opens at, with the
    // judged item in view and focused (Issue #61 review).
    await choose(renderer, '#feedback-filter-origin', '', 'open-origin-all');
    await readHistory(renderer, (page) => page.entries.length === 4, 'open-history');
    await clickSelector(renderer, historyEntry('[data-feedback-origin="proposal-decision"][data-reason-state="given"]'), 'open-rejection');
    await waitFor(renderer, `(document.querySelector('.editorial-mark-layer [data-mark-card] [data-mark-reason]')?.textContent ?? '').startsWith('你的原因：证据不足')`, 'open-rejection-card', 120_000);
    // After the handoff, the current reason belongs to the editor who revised it; the other three entries stay put.
    await assertRenderer(renderer, MARK_HELPERS, 'history-mark-helpers-after-restart');
    await assertRenderer(renderer, `window.__j11.act('reason-revise')`, 'history-reason-revise');
    await readDecision(renderer, (card) => card.prompt?.mode === 'revise', 'history-reason-revising');
    await assertRenderer(renderer, `window.__j11.act('reason-own')`, 'history-reason-own');
    await waitFor(renderer, `window.__j11.card()?.querySelector('[data-mark-form="decision-reason"] [data-mark-field="reason"]') !== null`, 'history-reason-form');
    await assertRenderer(renderer, `window.__j11.write('reason', '交接后的新说明') && window.__j11.act('submit')`, 'history-reason-submit');
    await waitFor(renderer, `${notice} === '已改好原因；原来的原因仍留在记录里。'`, 'history-reason-saved');
    await pressEscape(renderer);
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'open-overview');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(peopleSection)}) !== null`, 'open-overview-shown');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'open-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'open-landing');
    await sidebarNavigate(renderer, SIDEBAR.destination('quality'), 'open-quality');
    await clickSelector(renderer, '#quality-tab-feedback', 'open-quality-feedback');
    const revisedHistory = await readHistory(renderer, (page) => page.entries.length === 4, 'open-history-again');
    requireJourney(revisedHistory.entries[0]?.[2] === '原因：交接后的新说明' && revisedHistory.people.filter((line) => line !== null).length === 3 &&
      revisedHistory.people.every((line) => line === null || line === firstPeople), 'history-revised-attribution');
    await choose(renderer, '#feedback-filter-editor', THIRD_PEOPLE.laterEditors, 'history-new-editor');
    await readHistory(renderer, (page) => page.entries.length === 1 && page.entries[0]?.[2] === '原因：交接后的新说明', 'history-new-editor-entry');
    await choose(renderer, '#feedback-filter-editor', '', 'history-clear-new-editor');
    await readHistory(renderer, (page) => page.entries.length === 4, 'history-clear-new-editor-done');
    await choose(renderer, '#feedback-filter-editor', THIRD_PEOPLE.editors, 'history-old-editor');
    await readHistory(renderer, (page) => page.entries.length === 3 && page.entries.every((entry) => entry[2] !== '原因：交接后的新说明'), 'history-old-editor-entries');
    await choose(renderer, '#feedback-filter-editor', '', 'history-editor-all');
    await readHistory(renderer, (page) => page.entries.length === 4, 'history-all-again');
    await clickSelector(renderer, historyEntry('[data-entry-id$="/entities/0"]'), 'open-entity');
    await waitFor(renderer, `(() => {
      const item = document.querySelector('[data-screen="book-analysis"] [data-analysis-item-key="entities/0"]');
      const card = document.querySelector('.baseline-analysis-card');
      return item instanceof HTMLElement && item.dataset.analysisFeedbackJudgment === 'accurate' && card instanceof HTMLElement && card.dataset.analysisTab === 'entities' &&
        item.closest('[data-analysis-panel]')?.hidden === false && item.getClientRects().length > 0 && document.activeElement === item;
    })()`, 'open-entity-in-view', 60_000);
    await assertRenderer(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.inspectedRevisionId === undefined`, 'open-entity-current');

    at('feedback-history-pages');
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'history-pages-manuscript');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(thirdId)}]')`, 'history-pages-editor', 120_000);
    // Create real feedback through the renderer boundary; only the closed success result leaves the renderer.
    const historySeeded = await renderer.evaluate(`(async () => {
      const history = await window.ai7.inspectFeedbackHistory();
      const target = history.entries.find((entry) => entry.target.kind === 'mark').target;
      const view = await window.ai7.getManuscriptWindow({ manuscriptId: target.manuscriptId, branchId: target.branchId, cursor: null });
      const block = view.blocks.find((candidate) => candidate.kind === 'paragraph' && candidate.text.length > 0);
      const selected = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }).segment(block.text)[Symbol.iterator]().next().value.segment;
      const binding = { manuscriptId: target.manuscriptId, branchId: target.branchId, windowStartBlockId: view.blocks[0].blockId };
      for (let index = 0; index < 305; index += 1) {
        const mark = await window.ai7.createEditorialMark({ ...binding, clientMarkId: crypto.randomUUID(),
          baseRevisionId: view.revisionId, expectedJournalSequence: view.journalSequence, blockId: block.blockId,
          baseBlockDigest: block.digest, fromGrapheme: 0, toGrapheme: 1, selectedText: selected,
          kind: 'change-suggestion', highlightColor: null, body: '', proposedText: '分页建议' + index, rationale: '分页检查' });
        await window.ai7.recordChangeSuggestionDecision({ ...binding, markId: mark.markId, clientDecisionId: crypto.randomUUID(),
          disposition: 'rejected', editedText: null, reason: null });
      }
      return true;
    })()`);
    requireJourney(historySeeded === true, 'history-pages-seeded');
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'history-pages-overview');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(peopleSection)}) !== null`, 'history-pages-overview-ready');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'history-pages-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'history-pages-landing');
    await sidebarNavigate(renderer, SIDEBAR.destination('quality'), 'history-pages-quality');
    await clickSelector(renderer, '#quality-tab-feedback', 'history-pages-quality-feedback');
    await readHistory(renderer, (page) => page.entries.length === 300 && page.entries.every((entry) => entry[0] === 'proposal-decision'), 'history-pages-first');
    // Origin filtering happens before the page bound, so old analysis is reachable immediately.
    await choose(renderer, '#feedback-filter-origin', 'analysis-feedback', 'history-pages-analysis');
    await readHistory(renderer, (page) => page.entries.length === 2 && page.entries.every((entry) => entry[0] === 'analysis-feedback'), 'history-pages-analysis-found');
    await choose(renderer, '#feedback-filter-origin', '', 'history-pages-all');
    await readHistory(renderer, (page) => page.entries.length === 300, 'history-pages-all-ready');
    at('feedback-history-filtered-pages');
    // A signal whose only entry is older than the unfiltered 300-entry page remains reachable.
    await choose(renderer, '#feedback-filter-signal', '准确', 'history-offpage-signal');
    await readHistory(renderer, (page) => page.entries.length === 1 && page.entries[0][1] === '分析反馈 · 人物与名称 · 准确' &&
      !page.next && !page.reset && page.focus === 'feedback-filter-signal', 'history-offpage-signal-found');
    await choose(renderer, '#feedback-filter-signal', '', 'history-offpage-signal-clear');
    await readHistory(renderer, (page) => page.entries.length === 300 && page.next, 'history-offpage-signal-cleared');
    // The first page has no classified feedback; typing its exact dimension must still reach the older analysis.
    await assertRenderer(renderer, `!Array.from(document.querySelectorAll('#feedback-dimensions option')).some((option) => option.value === '人物与名称')`, 'history-offpage-dimension-absent');
    await changeHistoryInput(renderer, 'dimension', '人物与名称', 'history-offpage-dimension');
    await readHistory(renderer, (page) => page.entries.length === 1 && page.entries[0][1] === '分析反馈 · 人物与名称 · 准确' &&
      !page.next && !page.reset && page.focus === 'feedback-filter-dimension', 'history-offpage-dimension-found');
    await changeHistoryInput(renderer, 'dimension', '', 'history-offpage-dimension-clear');
    await readHistory(renderer, (page) => page.entries.length === 300 && page.inputs.dimension === '' && page.next, 'history-offpage-dimension-cleared');
    await toggleHistoryUnclassified(renderer, 'history-unclassified-pages');
    await readHistory(renderer, (page) => page.entries.length === 300 && page.unclassified && page.next, 'history-unclassified-pages-ready');
    await clickSelector(renderer, '[data-feedback-action="next"]', 'history-unclassified-next');
    await readHistory(renderer, (page) => page.entries.length === 7 && page.entries.every((entry) => entry[0] === 'proposal-decision') &&
      page.unclassified && page.reset && !page.next && page.focus === 'reset', 'history-unclassified-older');
    await toggleHistoryUnclassified(renderer, 'history-filter-resets-page');
    await readHistory(renderer, (page) => page.entries.length === 300 && !page.unclassified && page.next && !page.reset &&
      page.focus === 'feedback-filter-unclassified', 'history-filter-reset-ready');
    at('feedback-history-pages');
    for (let repeat = 0; repeat < 2; repeat += 1) {
      await clickSelector(renderer, '[data-feedback-action="next"]', 'history-pages-next');
      await readHistory(renderer, (page) => page.entries.length === 9 && page.focus === 'reset', 'history-pages-older');
      await clickSelector(renderer, '[data-feedback-action="reset"]', 'history-pages-reset');
      await readHistory(renderer, (page) => page.entries.length === 300 && page.focus === 'next', 'history-pages-reset-ready');
    }

    at('feedback-source-windows');
    // Bind the current workbench to the source Book, then request an exact feedback item from another window.
    await clickSelector(renderer, '.feedback-entry [data-feedback-action="open"]', 'history-window-mark');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(thirdId)}]') && document.querySelector('.editorial-mark-card')`, 'history-window-mark-ready', 120_000);
    const otherOpened = await renderer.evaluate(`window.ai7.openBookWorkbench({ kind: 'book', bookId: ${JSON.stringify(firstId)} }).then((opened) => opened.target === 'new-window')`);
    requireJourney(otherOpened === true, 'history-other-window');
    const otherRenderer = await attachRenderer(browser, renderer.targetId);
    await waitFor(otherRenderer, `document.querySelector('[data-screen="book-overview"]')`, 'history-other-ready', 120_000);
    await sidebarNavigate(otherRenderer, SIDEBAR.destination('library'), 'history-other-books');
    await waitFor(otherRenderer, `document.querySelector('[data-screen="landing"]')`, 'history-other-landing');
    await sidebarNavigate(otherRenderer, SIDEBAR.destination('quality'), 'history-other-quality');
    await clickSelector(otherRenderer, '#quality-tab-feedback', 'history-other-quality-feedback');
    await readHistory(otherRenderer, (page) => page.entries.length === 300, 'history-other-page');
    await choose(otherRenderer, '#feedback-filter-origin', 'analysis-feedback', 'history-other-analysis');
    await readHistory(otherRenderer, (page) => page.entries.length === 2, 'history-other-analysis-ready');
    await clickSelector(otherRenderer, historyEntry('[data-entry-id$="/entities/0"]'), 'history-other-open-entity');
    await waitFor(renderer, `(() => {
      const item = document.querySelector('[data-screen="book-analysis"] [data-analysis-item-key="entities/0"]');
      const card = document.querySelector('.baseline-analysis-card');
      return item instanceof HTMLElement && item.dataset.analysisFeedbackJudgment === 'accurate' &&
        card?.dataset.analysisTab === 'entities' && item.getClientRects().length > 0 && document.activeElement === item;
    })()`, 'history-existing-window-exact', 60_000);
    await waitFor(otherRenderer, `document.querySelector('#feedback-filter-origin')?.dataset.value === 'analysis-feedback' &&
      document.querySelector('#feedback-filter-origin')?.dataset.disabled === 'false' &&
      document.activeElement === document.querySelector('[data-entry-id$="/entities/0"] [data-feedback-action="open"]')`, 'history-requester-focus-restored');

    await close();
    cancellation.throwIfRequested();
    await launch();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`, 'learning-source-restart-ready');
    await sidebarNavigate(renderer, SIDEBAR.destination('quality'), 'learning-source-quality');
    await clickSelector(renderer, '#quality-tab-learning', 'learning-source-tab');
    await readLearning(renderer, (page) => page.books.length === 1, 'learning-source-page');
    at('learning-source-records');
    await clickSelector(renderer, `${learningRow('proposal-decision')} [data-learning-action="open"]`, 'learning-source-proposal-card');
    await readLearning(renderer, (page) => page.card?.material === 'proposal-decision', 'learning-source-proposal-ready');
    await clickSelector(renderer, '[data-learning-action="source"]', 'learning-source-proposal');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(thirdId)}]') && document.querySelector('.editorial-mark-card')`, 'learning-source-mark-open', 120_000);
    await assertRenderer(renderer, `document.querySelector('.editorial-mark-card')?.textContent.includes(${JSON.stringify('交接后的新说明')}) === true`, 'learning-source-mark-reason');
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'learning-source-overview');
    await waitFor(renderer, `document.querySelector('[data-screen="book-overview"]')`, 'learning-source-overview-ready');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'learning-source-books');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'learning-source-landing');
    await sidebarNavigate(renderer, SIDEBAR.destination('quality'), 'learning-source-learning');
    await clickSelector(renderer, '#quality-tab-learning', 'learning-source-learning-tab');
    await readLearning(renderer, (page) => page.books.length === 1, 'learning-source-page');
    await clickSelector(renderer, `${learningRow('analysis-feedback')} [data-learning-action="open"]`, 'learning-source-analysis-card');
    await readLearning(renderer, (page) => page.card?.material === 'analysis-feedback', 'learning-source-analysis-ready');
    await clickSelector(renderer, '[data-learning-action="source"]', 'learning-source-analysis');
    await waitFor(renderer, `(() => {
      const card = document.querySelector('.baseline-analysis-card');
      const item = document.querySelector('[data-analysis-item-key="synopsis"]');
      return card?.dataset.resultRevisionId === ${JSON.stringify(revisionId)} && card.dataset.analysisTab === 'synopsis' &&
        item instanceof HTMLElement && item.getClientRects().length > 0 && document.activeElement === item;
    })()`, 'learning-source-analysis-exact', 60_000);

    // A separate workbench opens the same exact source in the window that already owns its Book.
    const learningOtherOpened = await renderer.evaluate(`window.ai7.openBookWorkbench({ kind: 'book', bookId: ${JSON.stringify(firstId)} }).then((opened) => opened.target === 'new-window')`);
    requireJourney(learningOtherOpened === true, 'learning-source-other-window');
    const learningOtherRenderer = await attachRenderer(browser, renderer.targetId);
    await waitFor(learningOtherRenderer, `document.querySelector('[data-screen="book-overview"]')`, 'learning-source-other-ready', 120_000);
    await sidebarNavigate(learningOtherRenderer, SIDEBAR.destination('library'), 'learning-source-other-books');
    await waitFor(learningOtherRenderer, `document.querySelector('[data-screen="landing"]')`, 'learning-source-other-landing');
    await sidebarNavigate(learningOtherRenderer, SIDEBAR.destination('quality'), 'learning-source-other-learning');
    await clickSelector(learningOtherRenderer, '#quality-tab-learning', 'learning-source-other-learning-tab');
    await readLearning(learningOtherRenderer, (page) => page.books.length === 1, 'learning-source-other-page');
    await clickSelector(learningOtherRenderer, `${learningRow('proposal-decision')} [data-learning-action="open"]`, 'learning-source-other-card');
    await readLearning(learningOtherRenderer, (page) => page.card?.material === 'proposal-decision', 'learning-source-other-card-ready');
    await tick(learningOtherRenderer, '.learning-choices input[value="house"]', 'learning-source-draft-choice');
    await fill(learningOtherRenderer, '[data-learning-field="note"]', '保留未提交说明', 'learning-source-draft-note');
    await assertRenderer(learningOtherRenderer, `(() => {
      document.querySelector('[data-learning-action="source"]').click();
      return Array.from(document.querySelectorAll('.learning-card input, .learning-card textarea, .learning-card button')).every((control) => control.disabled);
    })()`, 'learning-source-pending-disabled');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(thirdId)}]') && document.querySelector('.editorial-mark-card')?.textContent.includes('交接后的新说明')`, 'learning-source-existing-window-exact', 120_000);
    await waitFor(learningOtherRenderer, `document.querySelector('.learning-choices input[value="house"]')?.checked === true &&
      document.querySelector('[data-learning-field="note"]')?.value === '保留未提交说明' &&
      document.querySelector('[data-learning-action="record"]')?.disabled === false &&
      document.activeElement === document.querySelector('[data-learning-action="source"]')`, 'learning-source-draft-restored');

    at('learning-material-pages');
    const learningSeeded = await renderer.evaluate(`(async () => {
      const materials = await window.ai7.inspectLearningMaterials({ bookId: ${JSON.stringify(thirdId)}, after: null });
      const target = materials.books[0].materials.find((entry) => entry.target.kind === 'mark').target;
      const view = await window.ai7.getManuscriptWindow({ manuscriptId: target.manuscriptId, branchId: target.branchId, cursor: null });
      const block = view.blocks.find((candidate) => candidate.kind === 'paragraph' && candidate.text.length > 0);
      const selected = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }).segment(block.text)[Symbol.iterator]().next().value.segment;
      const binding = { manuscriptId: target.manuscriptId, branchId: target.branchId, windowStartBlockId: view.blocks[0].blockId };
      for (let index = 0; index < 40; index += 1) {
        const mark = await window.ai7.createEditorialMark({ ...binding, clientMarkId: crypto.randomUUID(),
          baseRevisionId: view.revisionId, expectedJournalSequence: view.journalSequence, blockId: block.blockId,
          baseBlockDigest: block.digest, fromGrapheme: 0, toGrapheme: 1, selectedText: selected,
          kind: 'change-suggestion', highlightColor: null, body: '', proposedText: '分页建议' + index, rationale: '分页检查' });
        await window.ai7.recordChangeSuggestionDecision({ ...binding, markId: mark.markId, clientDecisionId: crypto.randomUUID(),
          disposition: 'rejected', editedText: null, reason: '分页原因' + index });
      }
      return true;
    })()`);
    requireJourney(learningSeeded === true, 'learning-pages-seeded');
    // 查看来源 focused the manuscript in the other window. Return to the preserved draft.
    await learningOtherRenderer.send('Page.bringToFront');
    await waitFor(learningOtherRenderer, `document.hasFocus() && document.visibilityState==='visible'`, 'learning-pages-window-active');
    await clickSelector(learningOtherRenderer, '[data-learning-action="cancel"]', 'learning-pages-close-draft');
    await sidebarNavigate(learningOtherRenderer, SIDEBAR.destination('library'), 'learning-pages-back');
    await waitFor(learningOtherRenderer, `document.querySelector('[data-screen="landing"]')`, 'learning-pages-landing');
    await sidebarNavigate(learningOtherRenderer, SIDEBAR.destination('quality'), 'learning-pages-open');
    await clickSelector(learningOtherRenderer, '#quality-tab-learning', 'learning-pages-open-tab');
    await waitFor(learningOtherRenderer, `document.querySelectorAll('.learning-material').length === 40`, 'learning-pages-first');
    await clickSelector(learningOtherRenderer, '[data-learning-action="open"]', 'learning-pages-card');
    await fill(learningOtherRenderer, '[data-learning-field="note"]', '翻页前保留', 'learning-pages-draft');
    await assertRenderer(learningOtherRenderer, `document.querySelector('[data-learning-action="more"]')?.disabled === true && document.querySelector('[data-learning-field="note"]')?.value === '翻页前保留'`, 'learning-pages-open-protected');
    await clickSelector(learningOtherRenderer, '[data-learning-action="cancel"]', 'learning-pages-close');
    for (let pass = 0; pass < 2; pass += 1) {
      await clickSelector(learningOtherRenderer, '[data-learning-action="more"]', 'learning-pages-next');
      await waitFor(learningOtherRenderer, `document.querySelectorAll('.learning-material').length === 2 && document.querySelector('[data-learning-action="more"]') === null && document.querySelector('[data-learning-action="reset"]')?.disabled === false && document.activeElement === document.querySelector('[data-learning-action="open"]')`, 'learning-pages-last');
      await clickSelector(learningOtherRenderer, '[data-learning-action="reset"]', 'learning-pages-reset');
      await waitFor(learningOtherRenderer, `document.querySelectorAll('.learning-material').length === 40 && document.querySelector('[data-learning-action="reset"]') === null && document.querySelector('[data-learning-action="more"]')?.disabled === false && document.activeElement === document.querySelector('[data-learning-action="open"]')`, 'learning-pages-reset-ready');
    }
    at('feedback-pending-submit');
    // Hold an actual follower timer, then the actual feedback response, so a changed analysis answer crosses a pending save.
    await close();
    cancellation.throwIfRequested();
    await launch();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`, 'feedback-pending-restart-ready');
    await openAnalysisOf(renderer, thirdId, 'feedback-pending');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, 'feedback-pending-analysis-ready');
    await clickSelector(renderer, '[data-analysis-tab="history"]', 'feedback-pending-history');
    // 重新分析全书's 查看计划 stands on the card with no chooser to unfold (Issue #1410 item 15). The plan is opened, not quick-started,
    // so the follower hold below is in place before the drawer's 开始任务 runs it.
    await waitFor(renderer, `(() => { const whole=document.querySelector('.baseline-analysis-card [data-update-action="reanalyze-book"]'); const plan=whole?.querySelector('[data-analysis-action="reanalyze-book"]'); return whole?.dataset.updateAvailable==='true' && plan instanceof HTMLButtonElement && !plan.disabled && document.querySelector('.baseline-analysis-card [data-analysis-action^="choose-"]')===null; })()`, 'feedback-pending-mode', 10_000);
    await clickSelector(renderer, '.baseline-analysis-card [data-update-action="reanalyze-book"] [data-analysis-action="reanalyze-book"]', 'feedback-pending-prepare');
    await waitFor(renderer, `document.querySelector('[data-task-launch-kind] [data-task-drawer-control="launch"]')?.disabled===false`, 'feedback-pending-plan-ready');
    // ②A arms its 250 ms follower only when a draw finds the Run under way. Unheld, the J-04 adapter's Run can end before
    // the card's first read after 开始任务 answers on a slow runner, leaving no follower to hold (#641). J-10's unit hold
    // keeps the Run's first unit in flight until the follower is held; nothing else in the stage waits on the hold.
    await writeFile(unitHoldPath, '0', 'utf8');
    await assertRenderer(renderer, `(() => {
      const original=window.setTimeout;
      const held={original,timers:[],release:null}; window.__j11HeldFeedbackFollow=held;
      window.setTimeout=function(callback,delay,...args) {
        if(delay===250 && typeof callback==='function') {
          const timer=original(()=>{},60000);
          held.timers.push(()=>{clearTimeout(timer);callback(...args);});
          held.release=()=>{window.setTimeout=original;for(const fire of held.timers.splice(0))fire();};
          return timer;
        }
        return original(callback,delay,...args);
      };
      return true;
    })()`, 'feedback-pending-hold-follow');
    await pointerClick(renderer, waitFor, '[data-task-launch-kind] [data-task-drawer-control="launch"]', 'feedback-pending-start');
    await waitFor(renderer, `typeof window.__j11HeldFeedbackFollow?.release==='function' && ['admitted','executing'].includes(document.querySelector('.baseline-analysis-card')?.dataset.analysisState)`, 'feedback-pending-follow-held', 60_000);
    await rm(unitHoldPath, { force: true });
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="close"]', 'feedback-pending-close-plan');
    await clickSelector(renderer, '#analysis-tab-synopsis', 'feedback-pending-synopsis');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${feedbackItem('synopsis')} [data-analysis-action="open-feedback"]`)})?.disabled===false`, 'feedback-pending-card-ready');
    await clickSelector(renderer, `${feedbackItem('synopsis')} [data-analysis-action="open-feedback"]`, 'feedback-pending-card');
    await tick(renderer, `${feedbackItem('synopsis')} .analysis-feedback-judgments input[value="accurate"]`, 'feedback-pending-accurate');
    await assertRenderer(renderer, `(() => {
      const original=Promise.prototype.then;
      const held={release:null,node:null,outcome:null}; window.__j11HeldFeedbackSave=held;
      try {
        Promise.prototype.then=function(success,failure) {
          Promise.prototype.then=original;
          return original.call(this,
            (value)=>new Promise(resolve=>{held.outcome='success';held.release=()=>resolve(success(value));}),
            (error)=>new Promise((_resolve,reject)=>{held.outcome='failure';held.release=()=>reject(error);}));
        };
        document.querySelector(${JSON.stringify(`${feedbackItem('synopsis')} [data-analysis-action="record-feedback"]`)}).click();
        held.node=document.querySelector('.analysis-feedback-card');
      } finally { Promise.prototype.then=original; }
      return held.node!==null && [...held.node.querySelectorAll('input,textarea,button')].every(control=>control.disabled);
    })()`, 'feedback-pending-hold-save');
    await waitFor(renderer, `typeof window.__j11HeldFeedbackSave?.release==='function'`, 'feedback-pending-save-held');
    await assertRenderer(renderer, `window.__j11HeldFeedbackSave.outcome==='success'`, 'feedback-pending-save-accepted');
    await waitFor(renderer, `window.ai7.inspectBaselineAnalysis().then(projection=>projection.state==='settled')`, 'feedback-pending-run-settled');
    await assertRenderer(renderer, `(() => { window.__j11HeldFeedbackFollow.release(); return true; })()`, 'feedback-pending-release-follow');
    // A real changed follower read has time to settle. Pending work, rather than focus, must retain this exact disabled card.
    await new Promise(resolveWait=>setTimeout(resolveWait,750));
    await assertRenderer(renderer, `document.querySelector('.analysis-feedback-card')===window.__j11HeldFeedbackSave.node && [...window.__j11HeldFeedbackSave.node.querySelectorAll('input,textarea,button')].every(control=>control.disabled)`, 'feedback-pending-keeps-card');
    await assertRenderer(renderer, `(() => {
      window.__j11HeldFeedbackSave.release();
      window.setTimeout=window.__j11HeldFeedbackFollow.original;
      delete window.__j11HeldFeedbackSave; delete window.__j11HeldFeedbackFollow;
      return true;
    })()`, 'feedback-pending-release-save');
    await waitFor(renderer, `document.querySelector('.analysis-feedback-card')===null && document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, 'feedback-pending-finished');

    // ---- 质量与学习 › 学习回溯 (Issue #62, plan slice S27a; LAUD-001 to LAUD-012) ----------------------------------------------
    at('learning-audit-list');
    // Four of the paging stage's rejections are included for learning as their Review Cards would record it: three for the
    // Book, one for the house. 学习回溯 lists the Book's material grouped under it, each row with where it stands and that no
    // Task used it; the filters that would need memory or Task use say why they wait.
    const auditKeys = await renderer.evaluate(`(async () => {
      const keys = [];
      for (const index of [0, 1, 2, 3]) {
        const page = await window.ai7.inspectLearningAudit({ bookId: ${JSON.stringify(thirdId)}, kind: 'proposal-decision', query: '分页原因' + index });
        const found = page.books[0]?.materials.find((material) => material.excerpt.at(-1) === '你的原因：分页原因' + index);
        if (found === undefined || found.standing !== 'pending') return null;
        await window.ai7.decideLearningMaterial({ bookId: ${JSON.stringify(thirdId)}, materialKey: found.materialKey, materialDigest: found.digest,
          expectedDecisions: found.decisions, choice: index === 3 ? 'house' : 'book', note: null });
        keys.push(found.materialKey);
      }
      return keys;
    })()`);
    requireJourney(Array.isArray(auditKeys) && auditKeys.length === 4, 'learning-audit-seeded', auditKeys);
    const [auditFirst, auditSecond, auditThird, auditHouse] = auditKeys;
    await close();
    cancellation.throwIfRequested();
    await launch();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`, 'learning-audit-ready');
    await sidebarNavigate(renderer, SIDEBAR.destination('quality'), 'learning-audit-quality');
    await clickSelector(renderer, '#quality-tab-audit', 'learning-audit-tab');
    const auditAll = await readAudit(renderer, (page) => page.view === 'list' && page.rows.length === 40, 'learning-audit-all');
    requireJourney(auditAll.note === '学习回溯只是记录：每条学习材料从哪里来、准入怎样决定、后来影响了什么；停止今后使用不会删除任何历史，这里也不授予任何权限。' &&
      auditAll.later === null && auditAll.books.length === 1 && auditAll.books[0].startsWith(`《${THIRD.title}》 · `) &&
      auditAll.rows.every(([, , , use]) => use === '尚未被任何任务使用') &&
      auditAll.rows.every(([, standing, , , selectable]) => selectable === (standing === 'book' || standing === 'house')) &&
      // The 图书 filter offers every Book of the house, those with no material on this page among them (LAUD-002).
      [`《${FIRST.title}》`, `《${SECOND.title}》`, `《${THIRD.title}》`].every((title) => auditAll.bookOptions.includes(title)), 'learning-audit-all-words', auditAll);
    await choose(renderer, '#learning-audit-filter-standing', 'book', 'learning-audit-filter-book');
    const auditBook = await readAudit(renderer, (page) => page.rows.length === 3 && page.rows.every(([, standing]) => standing === 'book'), 'learning-audit-book-only');
    requireJourney(auditBook.books[0] === `《${THIRD.title}》 · 3 条` && JSON.stringify(auditBook.rows.map(([key, , pill]) => [key, pill])) ===
      JSON.stringify([[auditFirst, '仅纳入当前图书'], [auditSecond, '仅纳入当前图书'], [auditThird, '仅纳入当前图书']]) &&
      JSON.stringify(auditBook.focus) === JSON.stringify([null, 'filter:standing', false]), 'learning-audit-book-words', auditBook);
    await choose(renderer, '#learning-audit-filter-standing', '', 'learning-audit-filter-all');
    await readAudit(renderer, (page) => page.rows.length === 40, 'learning-audit-filter-cleared');
    await fill(renderer, '#learning-audit-query', '分页原因3', 'learning-audit-query');
    await choose(renderer, '#learning-audit-filter-standing', 'house', 'learning-audit-filter-house');
    const auditSearched = await readAudit(renderer, (page) => page.rows.length === 1, 'learning-audit-searched');
    requireJourney(auditSearched.rows[0][0] === auditHouse && auditSearched.rows[0][2] === '纳入本社经验', 'learning-audit-searched-words', auditSearched);
    await choose(renderer, '#learning-audit-filter-kind', 'review-disposition', 'learning-audit-filter-kind');
    const auditNone = await readAudit(renderer, (page) => page.rows.length === 0 && page.none !== null, 'learning-audit-none');
    requireJourney(auditNone.none === '没有符合的学习材料。', 'learning-audit-none-words', auditNone);

    at('learning-audit-lineage');
    // 查看来源链… opens the explorer in place at its heading: 学习材料 → 准入决定 → 学习信号 → 记忆候选 → 已启用记忆 →
    // 使用过的任务, the one decision standing, and each later stage empty with why; ids stay under a closed 审计详情.
    await fill(renderer, '#learning-audit-query', '', 'learning-audit-query-cleared');
    await choose(renderer, '#learning-audit-filter-kind', '', 'learning-audit-kind-cleared');
    await readAudit(renderer, (page) => page.rows.length === 1, 'learning-audit-kind-cleared-read');
    await choose(renderer, '#learning-audit-filter-standing', 'book', 'learning-audit-standing-book');
    await readAudit(renderer, (page) => page.rows.length === 3, 'learning-audit-book-again');
    await clickSelector(renderer, `${auditRow(auditFirst)} [data-learning-audit-action="open"]`, 'learning-audit-open');
    const lineageOpened = await readAudit(renderer, (page) => page.lineage?.key === auditFirst, 'learning-audit-lineage-open');
    requireJourney(lineageOpened.lineage.heading === '学习来源链：修改建议 · 拒绝' && lineageOpened.lineage.standing === 'book' &&
      JSON.stringify(lineageOpened.lineage.steps) === JSON.stringify([['material', null, '学习材料'], ['decisions', '1', '准入决定'], ['signals', '0', '学习信号'],
        ['candidates', '0', '记忆候选'], ['memories', '0', '已启用记忆'], ['tasks', '0', '使用过的任务']]) &&
      JSON.stringify(lineageOpened.lineage.decisions) === JSON.stringify([['current', 'learning-eligibility', '仅纳入当前图书', '现在的决定']]) &&
      JSON.stringify(lineageOpened.lineage.empties) === JSON.stringify(['尚未生成', '尚未生成', '尚未生成', '尚未被任何任务使用']) &&
      lineageOpened.lineage.forward === '后来影响了什么' && lineageOpened.lineage.why === AUDIT_WHY_EMPTY &&
      JSON.stringify(lineageOpened.lineage.actions) === JSON.stringify(['stop', 'back']) &&
      JSON.stringify(lineageOpened.lineage.details) === JSON.stringify(['审计详情', false]) &&
      JSON.stringify(lineageOpened.focus) === JSON.stringify([auditFirst, 'H4', false]), 'learning-audit-lineage-words', lineageOpened);

    at('learning-audit-stop-recorded');
    // 停止今后使用 is one step (Issue #1410 item 31): the impact is read and the exclusion appended against exactly it; the
    // explorer shows it standing over the decision it superseded, which stays.
    const unrecorded = await renderer.evaluate(`window.ai7.inspectLearningLineage({ bookId: ${JSON.stringify(thirdId)}, materialKey: ${JSON.stringify(auditFirst)} }).then((read) => read.decisions.length)`);
    requireJourney(unrecorded === 1, 'learning-audit-before-stop', unrecorded);
    await clickSelector(renderer, '.learning-lineage [data-learning-audit-action="stop"]', 'learning-audit-stop');
    await waitFor(renderer, `${notice} === '已停止今后使用 1 条学习材料。'`, 'learning-audit-recorded-status');
    const stopped = await readAudit(renderer, (page) => page.lineage?.decisions.length === 2 && page.preview === null, 'learning-audit-recorded');
    requireJourney(stopped.lineage.standing === 'excluded' && JSON.stringify(stopped.lineage.decisions) === JSON.stringify([
      ['current', 'learning-audit', '明确排除', '现在的决定 · 在学习回溯中停止今后使用'],
      ['superseded', 'learning-eligibility', '仅纳入当前图书', '已被后来的决定取代'],
    ]) && JSON.stringify(stopped.lineage.actions) === JSON.stringify(['reinclude', 'back']) && stopped.lineage.steps[1][1] === '2', 'learning-audit-recorded-words', stopped);
    const stoppedService = await renderer.evaluate(`window.ai7.inspectLearningLineage({ bookId: ${JSON.stringify(thirdId)}, materialKey: ${JSON.stringify(auditFirst)} })
      .then((read) => [read.standing, read.decisions.map((entry) => [entry.ordinal, entry.choice, entry.superseded, entry.via, entry.audit.supersedes === (read.decisions[0]?.decisionId ?? null) || entry.ordinal === 1])])`);
    requireJourney(JSON.stringify(stoppedService) === JSON.stringify(['excluded', [[1, 'book', true, 'learning-eligibility', true], [2, 'excluded', false, 'learning-audit', true]]]),
      'learning-audit-recorded-service', stoppedService);
    // 返回学习回溯 comes back to the row it left, now read as excluded and so out of the 仅纳入当前图书 filter.
    await clickSelector(renderer, '.learning-lineage [data-learning-audit-action="back"]', 'learning-audit-back');
    const afterStop = await readAudit(renderer, (page) => page.view === 'list' && page.rows.length === 2, 'learning-audit-after-stop');
    requireJourney(JSON.stringify(afterStop.rows.map(([key]) => key)) === JSON.stringify([auditSecond, auditThird]), 'learning-audit-after-stop-words', afterStop);

    at('learning-audit-eligibility-reflects');
    // 学习准入 reads the same exclusion: the material decided, its Review Card stating 明确排除 as the decision that stands.
    await clickSelector(renderer, '#quality-tab-learning', 'learning-audit-to-eligibility');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`[data-screen="quality-learning"] li.learning-material[data-material-key="${auditFirst}"]`)})?.dataset.learningState === 'decided'`, 'learning-audit-eligibility-row');
    await clickSelector(renderer, `[data-screen="quality-learning"] li.learning-material[data-material-key="${auditFirst}"] [data-learning-action="open"]`, 'learning-audit-eligibility-card');
    const reflected = await readLearning(renderer, (page) => page.card !== null, 'learning-audit-eligibility-read');
    requireJourney((reflected.card.facts.decision ?? '').startsWith('明确排除 · '), 'learning-audit-eligibility-words', reflected.card);
    await pressEscape(renderer);
    // The audit's filters and page are this window's view state: back on its tab, 准入状态 still reads 仅纳入当前图书.
    await clickSelector(renderer, '#quality-tab-audit', 'learning-audit-back-to-audit');
    await readAudit(renderer, (page) => page.view === 'list' && page.standingFilter === 'book' && page.rows.length === 2, 'learning-audit-back-ready');

    at('learning-audit-batch');
    // Two of the Book's included materials selected together; one moves before the preview. The preview names it as
    // changed and leaves it out, and 确认 stops only the other, each outcome its own.
    await choose(renderer, '#learning-audit-filter-standing', 'book', 'learning-audit-batch-filter');
    await readAudit(renderer, (page) => page.rows.length === 2, 'learning-audit-batch-rows');
    await tick(renderer, `${auditRow(auditSecond)} .learning-audit-select`, 'learning-audit-select-second');
    await tick(renderer, `${auditRow(auditThird)} .learning-audit-select`, 'learning-audit-select-third');
    const selected = await readAudit(renderer, (page) => page.batch?.selected === '已选 2 条', 'learning-audit-selected');
    requireJourney(selected.batch.stop === true && selected.batch.mismatch === null, 'learning-audit-selected-words', selected.batch);
    const drifted = await renderer.evaluate(`window.ai7.inspectLearningLineage({ bookId: ${JSON.stringify(thirdId)}, materialKey: ${JSON.stringify(auditThird)} })
      .then((read) => window.ai7.decideLearningMaterial({ bookId: ${JSON.stringify(thirdId)}, materialKey: read.material.materialKey, materialDigest: read.material.digest,
        expectedDecisions: read.material.decisions, choice: 'house', note: null })).then((decided) => decided.decision?.choice ?? null)`);
    requireJourney(drifted === 'house', 'learning-audit-drifted', drifted);
    // One step too: the one that changed after it was selected is left out and counted (Issue #1410 item 31).
    await clickSelector(renderer, '.learning-audit-batch [data-learning-audit-action="batch-stop"]', 'learning-audit-batch-stop');
    await waitFor(renderer, `${notice} === '已停止今后使用 1 条学习材料；另有 1 条未处理。'`, 'learning-audit-batch-status');
    const afterBatch = await readAudit(renderer, (page) => page.view === 'list' && page.rows.length === 0 && page.batch === null, 'learning-audit-batch-done');
    requireJourney(afterBatch.none === '没有符合的学习材料。', 'learning-audit-batch-done-words', afterBatch);
    const batchService = await renderer.evaluate(`Promise.all([${JSON.stringify(auditSecond)}, ${JSON.stringify(auditThird)}].map((materialKey) =>
      window.ai7.inspectLearningLineage({ bookId: ${JSON.stringify(thirdId)}, materialKey }).then((read) => [read.standing, read.decisions.map((entry) => entry.choice).join('>')])))`);
    requireJourney(JSON.stringify(batchService) === JSON.stringify([['excluded', 'book>excluded'], ['house', 'book>house']]), 'learning-audit-batch-service', batchService);

    at('learning-audit-reinclude');
    // An excluded material is re-included with a new decision beside the exclusion, which stays on record.
    await choose(renderer, '#learning-audit-filter-standing', 'excluded', 'learning-audit-filter-excluded');
    await readAudit(renderer, (page) => page.rows.length === 2, 'learning-audit-excluded-rows');
    await clickSelector(renderer, `${auditRow(auditFirst)} [data-learning-audit-action="open"]`, 'learning-audit-reopen');
    await readAudit(renderer, (page) => page.lineage?.key === auditFirst, 'learning-audit-reopened');
    await clickSelector(renderer, '.learning-lineage [data-learning-audit-action="reinclude"]', 'learning-audit-reinclude-open');
    const reincluding = await readAudit(renderer, (page) => page.reinclude !== null, 'learning-audit-reinclude-card');
    requireJourney(reincluding.reinclude.boundary === '重新纳入的范围 · 重新纳入会追加一个新的准入决定；之前的排除仍留在记录里，不会被改写。' && JSON.stringify(reincluding.reinclude.choices) === JSON.stringify([['book', true], ['house', false]]) && reincluding.reinclude.record === true,
      'learning-audit-reinclude-card-words', reincluding.reinclude);
    // The Book's own is chosen to begin with (Issue #1410 item 31), its consequence said at once.
    const reincludeChosen = await readAudit(renderer, (page) => page.reinclude?.record === true, 'learning-audit-reinclude-chosen');
    requireJourney(reincludeChosen.reinclude.consequence === `仅纳入当前图书：它只在《${THIRD.title}》里帮 AI7 学习。`, 'learning-audit-reinclude-consequence', reincludeChosen.reinclude);
    await clickSelector(renderer, '.learning-reinclude [data-learning-audit-action="reinclude-record"]', 'learning-audit-reinclude-record');
    await waitFor(renderer, `${notice} === '学习准入决定已记录。'`, 'learning-audit-reinclude-status');
    const reincluded = await readAudit(renderer, (page) => page.lineage?.decisions.length === 3 && page.reinclude === null, 'learning-audit-reincluded');
    requireJourney(reincluded.lineage.standing === 'book' && JSON.stringify(reincluded.lineage.decisions.map(([state, , choice]) => [state, choice])) === JSON.stringify([
      ['current', '仅纳入当前图书'], ['superseded', '明确排除'], ['superseded', '仅纳入当前图书'],
    ]) && JSON.stringify(reincluded.lineage.actions) === JSON.stringify(['stop', 'back']), 'learning-audit-reincluded-words', reincluded);

    at('learning-audit-stale-refused');
    // A material moved past what the page shows is refused at its one step: nothing is appended, the explorer reads the chain
    // as it stands, and the refusal says to look again. (Preview and record are one click since Issue #1410 item 31, so the
    // move happens before the click.)
    const moved = await renderer.evaluate(`window.ai7.inspectLearningLineage({ bookId: ${JSON.stringify(thirdId)}, materialKey: ${JSON.stringify(auditFirst)} })
      .then((read) => window.ai7.decideLearningMaterial({ bookId: ${JSON.stringify(thirdId)}, materialKey: read.material.materialKey, materialDigest: read.material.digest,
        expectedDecisions: read.material.decisions, choice: 'house', note: null })).then((decided) => decided.decisions)`);
    requireJourney(moved === 4, 'learning-audit-stale-moved', moved);
    await clickSelector(renderer, '.learning-lineage [data-learning-audit-action="stop"]', 'learning-audit-stale-stop');
    // The material moved after the page read it: nothing is appended, and the explorer reads the chain as it stands.
    const refused = await readAudit(renderer, (page) => page.view === 'lineage' && page.busy === false && page.lineage?.decisions.length === 4 && page.lineage?.standing === 'house', 'learning-audit-stale-read');
    requireJourney(refused.preview === null && refused.lineage.decisions[0][2] === '纳入本社经验', 'learning-audit-stale-words', refused);
    const staleService = await renderer.evaluate(`window.ai7.inspectLearningLineage({ bookId: ${JSON.stringify(thirdId)}, materialKey: ${JSON.stringify(auditFirst)} }).then((read) => read.decisions.map((entry) => entry.choice).join('>'))`);
    requireJourney(staleService === 'book>excluded>book>house', 'learning-audit-stale-service', staleService);

    at('learning-audit-restart');
    // A restart keeps the whole chain: 学习回溯 opens to the same lineage, each decision where it was.
    const auditBefore = await renderer.evaluate(`window.ai7.inspectLearningLineage({ bookId: ${JSON.stringify(thirdId)}, materialKey: ${JSON.stringify(auditFirst)} }).then((read) => JSON.stringify(read))`);
    await close();
    cancellation.throwIfRequested();
    await launch();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`, 'learning-audit-restart-ready');
    await sidebarNavigate(renderer, SIDEBAR.destination('quality'), 'learning-audit-restart-quality');
    await clickSelector(renderer, '#quality-tab-audit', 'learning-audit-restart-tab');
    await readAudit(renderer, (page) => page.view === 'list' && page.rows.length === 40, 'learning-audit-restart-list');
    await clickSelector(renderer, `${auditRow(auditFirst)} [data-learning-audit-action="open"]`, 'learning-audit-restart-open');
    const restarted = await readAudit(renderer, (page) => page.lineage?.key === auditFirst, 'learning-audit-restart-lineage');
    requireJourney(JSON.stringify(restarted.lineage.decisions.map(([state, via, choice]) => [state, via, choice])) === JSON.stringify([
      ['current', 'learning-eligibility', '纳入本社经验'], ['superseded', 'learning-eligibility', '仅纳入当前图书'],
      ['superseded', 'learning-audit', '明确排除'], ['superseded', 'learning-eligibility', '仅纳入当前图书'],
    ]), 'learning-audit-restart-words', restarted);
    const auditAfter = await renderer.evaluate(`window.ai7.inspectLearningLineage({ bookId: ${JSON.stringify(thirdId)}, materialKey: ${JSON.stringify(auditFirst)} }).then((read) => JSON.stringify(read))`);
    requireJourney(typeof auditBefore === 'string' && auditAfter === auditBefore, 'learning-audit-restart-unmoved');

    at('j14-learning-audit-keyboard');
    // Without a pointer: Escape leaves the explorer for the row it came from; Enter opens it again at its heading; Enter on
    // 停止今后使用 records the exclusion in one step (Issue #1410 item 31) with the focus on the explorer's heading; Enter on
    // 重新纳入… opens its choices on the Book's own, and Escape closes them with the focus back and nothing recorded.
    await pressEscape(renderer);
    await readAudit(renderer, (page) => page.view === 'list' && JSON.stringify(page.focus) === JSON.stringify([auditFirst, 'open', false]), 'learning-audit-keyboard-back');
    await pressEnter(renderer);
    await readAudit(renderer, (page) => page.lineage?.key === auditFirst && JSON.stringify(page.focus) === JSON.stringify([auditFirst, 'H4', false]), 'learning-audit-keyboard-open');
    await assertRenderer(renderer, `(() => { const stop = document.querySelector('.learning-lineage [data-learning-audit-action="stop"]'); if (!(stop instanceof HTMLButtonElement)) return false; stop.focus(); return document.activeElement === stop; })()`, 'learning-audit-keyboard-stop-focused');
    await pressEnter(renderer);
    await waitFor(renderer, `${notice} === '已停止今后使用 1 条学习材料。'`, 'learning-audit-keyboard-stop-status');
    const keyboardStopped = await readAudit(renderer, (page) => page.lineage?.decisions.length === 5 && JSON.stringify(page.focus) === JSON.stringify([auditFirst, 'H4', false]), 'learning-audit-keyboard-preview');
    requireJourney(keyboardStopped.preview === null && keyboardStopped.lineage.standing === 'excluded' &&
      JSON.stringify(keyboardStopped.lineage.decisions[0]) === JSON.stringify(['current', 'learning-audit', '明确排除', '现在的决定 · 在学习回溯中停止今后使用']) &&
      JSON.stringify(keyboardStopped.lineage.decisions[1].slice(0, 3)) === JSON.stringify(['superseded', 'learning-eligibility', '纳入本社经验']) &&
      JSON.stringify(keyboardStopped.lineage.actions) === JSON.stringify(['reinclude', 'back']), 'learning-audit-keyboard-stopped-words', keyboardStopped);
    const keyboardService = await renderer.evaluate(`window.ai7.inspectLearningLineage({ bookId: ${JSON.stringify(thirdId)}, materialKey: ${JSON.stringify(auditFirst)} }).then((read) => [read.standing, read.decisions.map((entry) => entry.choice).join('>')])`);
    requireJourney(JSON.stringify(keyboardService) === JSON.stringify(['excluded', 'book>excluded>book>house>excluded']), 'learning-audit-keyboard-records-one-exclusion', keyboardService);
    await assertRenderer(renderer, `(() => { const again = document.querySelector('.learning-lineage [data-learning-audit-action="reinclude"]'); if (!(again instanceof HTMLButtonElement) || again.disabled) return false; again.focus(); return document.activeElement === again; })()`, 'learning-audit-keyboard-reinclude-focused');
    await pressEnter(renderer);
    const keyboardReinclude = await readAudit(renderer, (page) => page.reinclude !== null && JSON.stringify(page.focus) === JSON.stringify([auditFirst, 'INPUT', false]), 'learning-audit-keyboard-reinclude-open');
    requireJourney(JSON.stringify(keyboardReinclude.reinclude.choices) === JSON.stringify([['book', true], ['house', false]]) && keyboardReinclude.reinclude.record === true, 'learning-audit-keyboard-reinclude-words', keyboardReinclude.reinclude);
    await pressEscape(renderer);
    await readAudit(renderer, (page) => page.reinclude === null && page.lineage?.key === auditFirst && JSON.stringify(page.focus) === JSON.stringify([auditFirst, 'reinclude', false]), 'learning-audit-keyboard-reinclude-closed');
    const keyboardAfterEscape = await renderer.evaluate(`window.ai7.inspectLearningLineage({ bookId: ${JSON.stringify(thirdId)}, materialKey: ${JSON.stringify(auditFirst)} }).then((read) => read.decisions.length)`);
    requireJourney(keyboardAfterEscape === 5, 'learning-audit-keyboard-escape-records-nothing', keyboardAfterEscape);

    at('j14-learning-audit-reflow-forced-colors');
    // At 200% the explorer, its steps and its open 重新纳入 choices reflow into the width; without colour the explorer and its
    // steps keep their borders. (停止今后使用 no longer opens a preview to hold open: it records in one step, Issue #1410 item 31.)
    await clickSelector(renderer, '.learning-lineage [data-learning-audit-action="reinclude"]', 'learning-audit-reflow-stop');
    await readAudit(renderer, (page) => page.reinclude !== null, 'learning-audit-reflow-preview');
    await renderer.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 800, deviceScaleFactor: 2, mobile: false });
    // The sidebar shows icons only at this width, every row keeping its name (Issue #934; §0.3).
    await waitFor(renderer, SIDEBAR_ICONS_ONLY, 'sidebar-icons-only', 10_000);
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    await waitFor(renderer, `(() => { const root = document.documentElement; const parts = [document.querySelector('.learning-lineage'), document.querySelector('.learning-lineage-steps'), document.querySelector('.learning-lineage-forward'), document.querySelector('.learning-reinclude')]; return parts.every((part) => part instanceof HTMLElement && part.scrollWidth <= part.clientWidth + 2) && root.scrollWidth <= root.clientWidth + 2; })()`, 'learning-audit-reflow', 10_000);
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await renderer.send('Emulation.clearDeviceMetricsOverride');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    await assertRenderer(renderer, `(() => {
      if (!matchMedia('(forced-colors: active)').matches) return false;
      const parts = [document.querySelector('.learning-lineage'), document.querySelector('.learning-lineage-step')];
      const decision = document.querySelector('.learning-lineage-decision[data-decision-state="superseded"]');
      return parts.every((part) => part instanceof HTMLElement && getComputedStyle(part).borderTopStyle === 'solid') &&
        decision instanceof HTMLElement && getComputedStyle(decision).borderLeftStyle === 'dashed';
    })()`, 'learning-audit-forced-colors');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'none' }] });
    await clickSelector(renderer, '.learning-reinclude [data-learning-audit-action="reinclude-cancel"]', 'learning-audit-reflow-cancel');
    await readAudit(renderer, (page) => page.reinclude === null && page.lineage?.decisions.length === 5, 'learning-audit-reflow-closed');

    // ---- 学习回溯 in ordinary mode (Issue #1549): the tab is there, a row nobody decided is decided in place, one in use is stopped ----
    at('learning-audit-ordinary');
    const auditMode = async (developer, name) => {
      await sidebarNavigate(renderer, SIDEBAR.settings, `${name}-settings`);
      await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, `${name}-settings-ready`);
      await click(renderer, '帮助', `${name}-help`);
      await waitFor(renderer, `document.querySelector('.help-developer-mode input')?.disabled===false`, `${name}-switch-ready`);
      await assertRenderer(renderer, `(() => { const input=document.querySelector('.help-developer-mode input'); if(!input||input.disabled)return false; if(input.checked!==${developer})input.click(); return true; })()`, `${name}-switch`);
      await waitFor(renderer, `document.documentElement.dataset.technicalLayerVisible==='${developer}'`, `${name}-applied`);
    };
    await auditMode(false, 'learning-audit-ordinary');
    await sidebarNavigate(renderer, SIDEBAR.destination('quality'), 'learning-audit-ordinary-quality');
    await waitFor(renderer, `Array.from(document.querySelectorAll('[data-screen="quality-learning"] [role="tab"]'), (node) => node.textContent).join('|') === '审阅偏好|反馈记录|学习回溯'`, 'learning-audit-ordinary-tabs');
    // Real pointer and key input, as the editor gives it: the tab, each dropdown and its option, the row's choice, the explorer and the way back.
    const auditSelect = async (selector, value, name) => {
      const index = await renderer.evaluate(`Array.from(document.querySelector(${JSON.stringify(selector)}).options).findIndex((option) => option.value === ${JSON.stringify(value)})`);
      requireJourney(index >= 0, `${name}-option-exists`, { selector, value });
      await pointerClick(renderer, waitFor, `${selector} + .ui-select-trigger`, `${name}-open`);
      // The options open inside the window and are what the pointer meets there.
      await assertRenderer(renderer, `(() => {
        const popover = document.querySelector(${JSON.stringify(`${selector} ~ .ui-select-popover`)});
        const option = popover?.querySelector('.ui-select-option[data-index="${index}"]');
        if (!(popover instanceof HTMLElement) || popover.hidden || !(option instanceof HTMLElement)) return false;
        const box = popover.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
      })()`, `${name}-popover-inside`);
      await pointerClick(renderer, waitFor, `${selector} ~ .ui-select-popover .ui-select-option[data-index="${index}"]`, `${name}-option`);
    };
    await pointerClick(renderer, waitFor, '#quality-tab-audit', 'learning-audit-ordinary-tab');
    await readAudit(renderer, (page) => page.view === 'list', 'learning-audit-ordinary-list');
    // Filters are dropdowns of the shared style, the search and date controls styled as the other pages' are, and all of it inside the window.
    await auditSelect('#learning-audit-filter-standing', '', 'learning-audit-ordinary-standing-cleared');
    await readAudit(renderer, (page) => page.view === 'list' && page.rows.length > 0, 'learning-audit-ordinary-standing-read');
    await auditSelect('#learning-audit-filter-kind', '', 'learning-audit-ordinary-kind-cleared');
    await readAudit(renderer, (page) => page.view === 'list' && page.rows.length > 0, 'learning-audit-ordinary-kind-read');
    await pointerClick(renderer, waitFor, '#learning-audit-query', 'learning-audit-ordinary-query-focus');
    await renderer.evaluate(`document.querySelector('#learning-audit-query').select()`);
    await renderer.send('Input.insertText', { text: '分页原因5' });
    await pressEnter(renderer);
    const ordinaryRow = await readAudit(renderer, (page) => page.rows.length === 1, 'learning-audit-ordinary-row');
    const ordinaryKey = ordinaryRow.rows[0][0];
    requireJourney(ordinaryRow.note !== null && !ordinaryRow.note.includes('授予') && ordinaryRow.rows[0][1] === 'pending' && ordinaryRow.rows[0][2] === '还没决定' && ordinaryRow.rows[0][4] === false, 'learning-audit-ordinary-row-words', ordinaryRow);
    // The query press leaves the short window above the decision buttons. Reveal both with the wheel before measuring;
    // pointerClick's scripted scroll must not supply the evidence that these choices can be reached.
    for (let step = 0; step < 8; step++) {
      const wheel = await renderer.evaluate(`(() => {
        const root=document.querySelector('[data-screen="quality-learning"] .learning-audit');
        const buttons=Array.from(root.querySelectorAll('li.learning-audit-material .learning-audit-decide button'));
        const bottom=Math.max(...buttons.map(node=>node.getBoundingClientRect().bottom));
        const box=root.getBoundingClientRect();
        return {x:box.left+box.width/2,y:innerHeight-32,deltaY:Math.max(0,bottom-innerHeight+16)};
      })()`);
      if (wheel.deltaY <= 0) break;
      await renderer.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...wheel, deltaX: 0 });
      await renderer.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    }
    const ordinaryControls = await renderer.evaluate(`(() => {
      const root = document.querySelector('[data-screen="quality-learning"] .learning-audit');
      const buttons = Array.from(root.querySelectorAll('li.learning-audit-material .learning-audit-decide button'));
      const filters = Array.from(root.querySelectorAll('.learning-audit-filter .ui-select-trigger'));
      const query = root.querySelector('#learning-audit-query');
      const fits = (node) => { const box = node.getBoundingClientRect(); return box.width > 0 && box.left >= 0 && box.right <= innerWidth; };
      // Each choice is inside the window and is what a pointer meets at its centre.
      const meets = (node) => { const box = node.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight && node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)); };
      return { labels: buttons.map((node) => node.textContent), reachable: buttons.every((node) => fits(node) && meets(node)), buttons: buttons.length,
        buttonChoices: root.querySelectorAll('.filter-choices').length, filters: filters.length, filtersFit: filters.every(fits), queryFits: fits(query), fromFits: fits(root.querySelector('#learning-audit-filter-from')), datesTogether: Math.abs(root.querySelector('#learning-audit-filter-from').getBoundingClientRect().top-root.querySelector('#learning-audit-filter-to').getBoundingClientRect().top)<=1,
        datesVisible: ['from','to'].every(key=>{const node=root.querySelector('#learning-audit-filter-'+key);return fits(node)&&meets(node);}),
        decisionRects: buttons.map(node=>{const r=node.getBoundingClientRect();return {top:r.top,bottom:r.bottom,left:r.left,right:r.right};}),
        queryRadius: getComputedStyle(query).borderTopLeftRadius, selectRadius: filters[0] ? getComputedStyle(filters[0]).borderTopLeftRadius : null, width: innerWidth, height: innerHeight };
    })()`);
    requireJourney(JSON.stringify(ordinaryControls.labels) === JSON.stringify(['用于学习', '不用']) && ordinaryControls.reachable && ordinaryControls.buttonChoices === 0 && ordinaryControls.filters === 4 &&
      ordinaryControls.filtersFit && ordinaryControls.queryFits && ordinaryControls.fromFits && ordinaryControls.datesTogether && ordinaryControls.datesVisible && ordinaryControls.queryRadius === '8px' && ordinaryControls.selectRadius === '8px', 'learning-audit-ordinary-filters-style', ordinaryControls);
    await pointerClick(renderer, waitFor, `${auditRow(ordinaryKey)} [data-learning-audit-action="decide-book"]`, 'learning-audit-ordinary-decide');
    const decidedRow = await readAudit(renderer, (page) => page.rows.length === 1 && page.rows[0][1] === 'book', 'learning-audit-ordinary-decided');
    requireJourney(decidedRow.rows[0][2] === '用于学习 · 仅本书' && decidedRow.rows[0][4] === true, 'learning-audit-ordinary-decided-words', decidedRow);
    const decidedService = await renderer.evaluate(`window.ai7.inspectLearningLineage({ bookId: ${JSON.stringify(thirdId)}, materialKey: ${JSON.stringify(ordinaryKey)} }).then((read) => [read.standing, read.decisions.map((entry) => entry.choice).join('>')])`);
    requireJourney(JSON.stringify(decidedService) === JSON.stringify(['book', 'book']), 'learning-audit-ordinary-decided-service', decidedService);
    // The one in use is read as two parts and stopped from its explorer; nothing technical is drawn.
    await pointerClick(renderer, waitFor, `${auditRow(ordinaryKey)} [data-learning-audit-action="open"]`, 'learning-audit-ordinary-open');
    await readAudit(renderer, (page) => page.lineage?.key === ordinaryKey, 'learning-audit-ordinary-lineage');
    await assertRenderer(renderer, `(() => {
      const lineage = document.querySelector('.learning-lineage');
      const parts = Array.from(lineage.querySelectorAll('[data-lineage-part]'), (node) => node.dataset.lineagePart);
      return JSON.stringify(parts) === JSON.stringify(['from', 'used']) && getComputedStyle(lineage.querySelector('.learning-lineage-parts')).display === 'grid' &&
        lineage.querySelector('.learning-audit-details') === null && lineage.querySelector('.learning-lineage-step[data-lineage-step]') === null &&
        !/审计详情|\\bv[0-9]+|[0-9]{4}-[0-9]{2}-[0-9]{2}T|[0-9a-f]{32}/u.test(lineage.textContent);
    })()`, 'learning-audit-ordinary-lineage-words');
    await pointerClick(renderer, waitFor, '.learning-lineage [data-learning-audit-action="stop"]', 'learning-audit-ordinary-stop');
    await waitFor(renderer, `${notice} === '已停止今后使用 1 条学习材料。'`, 'learning-audit-ordinary-stop-status');
    await readAudit(renderer, (page) => page.lineage?.key === ordinaryKey && page.lineage.standing === 'excluded', 'learning-audit-ordinary-stopped');
    await assertRenderer(renderer, `document.querySelector('.learning-remediation-preview') === null`, 'learning-audit-ordinary-no-preview');
    await pointerClick(renderer, waitFor, '.learning-lineage [data-learning-audit-action="back"]', 'learning-audit-ordinary-back');
    const stoppedRow = await readAudit(renderer, (page) => page.view === 'list' && page.rows.length === 1 && page.rows[0][1] === 'excluded', 'learning-audit-ordinary-stopped-row');
    requireJourney(stoppedRow.rows[0][2] === '不用于学习', 'learning-audit-ordinary-stopped-words', stoppedRow);
    const reincludePress = inWindowPress(renderer, waitFor);
    await reincludePress(`${auditRow(ordinaryKey)} [data-learning-audit-action="open"]`, 'ordinary-reinclude-open');
    await waitFor(renderer, `document.querySelector('.learning-lineage [data-learning-audit-action="reinclude"]')!==null`, 'ordinary-reinclude-ready');
    await reincludePress('.learning-lineage [data-learning-audit-action="reinclude"]', 'ordinary-reinclude-start');
    await reincludePress('.learning-reinclude input[value="book"]', 'ordinary-reinclude-book');
    await waitFor(renderer, `document.querySelector('[data-learning-audit-action="reinclude-record"]')?.textContent==='确定'`, 'ordinary-reinclude-confirm-word');
    await reincludePress('[data-learning-audit-action="reinclude-record"]', 'ordinary-reinclude-confirm');
    await readAudit(renderer, (page) => page.lineage?.key === ordinaryKey && page.lineage.standing === 'book', 'ordinary-reinclude-recorded');
    await reincludePress('.learning-lineage [data-learning-audit-action="back"]', 'ordinary-reinclude-back');
    const reincludedRow = await readAudit(renderer, (page) => page.view === 'list' && page.rows.length === 1 && page.rows[0][1] === 'book', 'ordinary-reinclude-row');
    requireJourney(reincludedRow.rows[0][2] === '用于学习 · 仅本书', 'ordinary-reinclude-row-words');
    await auditMode(true, 'learning-audit-ordinary-restore');

    // ---- 从第 M 版重新评估 past a damaged latest version (Issue #726), and the house calibration offset (Issue #429, EVAL-011a) ----
    at('evaluation-damaged-route');
    // 评估旅程丙's latest version, 第 15 版 begun from AI7's 初评, is damaged on disk while the product is closed — one entry's digest
    // no longer that of its row, as a damaged store leaves it. The page then names it, shows the readable versions with 第 14 版定稿
    // on show, and offers 从第 14 版重新评估 in 重新评估's place, saying what it will do; 重新评估 that does not say it skips is still
    // refused (Issue #708). Nothing of the manuscript is read here: only a digest column of the evaluation ledger changes.
    await close();
    {
      const database = new DatabaseSync(resolve(dataRoot, 'store', 'ai7.sqlite'));
      try {
        const latestRecord = database.prepare('SELECT record_id, ordinal FROM evaluation_records WHERE book_id = ? ORDER BY ordinal DESC LIMIT 1').get(thirdId);
        requireJourney(latestRecord !== undefined && Number(latestRecord.ordinal) === 15, 'evaluation-damaged-latest', latestRecord);
        const trigger = database.prepare("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = 'evaluation_record_entries_no_update'").get();
        requireJourney(typeof trigger?.sql === 'string', 'evaluation-damaged-trigger');
        database.exec('DROP TRIGGER evaluation_record_entries_no_update');
        database.prepare('UPDATE evaluation_record_entries SET sha256 = ? WHERE record_id = ? AND ordinal = 1').run('0'.repeat(64), latestRecord.record_id);
        database.exec(trigger.sql);
      } finally {
        database.close();
      }
    }
    renderer = await launch();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`, 'evaluation-damaged-ready');
    await clickSelector(renderer, `[data-screen="landing"] button[data-book-id="${thirdId}"]`, 'evaluation-damaged-book');
    await waitFor(renderer, `document.querySelector('.editor-shell [data-testid="manuscript-editor"]')`, 'evaluation-damaged-manuscript', 120_000);
    await sidebarNavigate(renderer, SIDEBAR.section('evaluation'), 'evaluation-damaged-open');
    const damagedPage = await readEvaluation(renderer, (page) => page.state === 'ready' && page.record?.heading === '第 14 版 · 定稿', 'evaluation-damaged-page');
    requireJourney(damagedPage.unreadable === '第 15 版评估记录已损坏，无法显示；其他版本照常可用。' && damagedPage.start === '从第 14 版重新评估' && damagedPage.startReason === null &&
      damagedPage.skipDamaged === '第 15 版评估记录已损坏：重新评估将从第 14 版定稿开始，新版本会记下跳过了它。' && !damagedPage.versions.some((line) => line.startsWith('第 15 版')),
    'evaluation-damaged-words', damagedPage);
    const plainStart = await renderer.evaluate(`window.ai7.startEvaluation({ fromInitial: false, skipDamaged: false }).then(() => 'started', (error) => error?.message ?? 'failed')`);
    requireJourney(plainStart === '第 15 版评估记录已损坏，不能重新评估。', 'evaluation-damaged-plain-refused', plainStart);
    await clickSelector(renderer, '[data-evaluation-action="start"]', 'evaluation-damaged-skip');
    await waitFor(renderer, `${notice} === '已开始第 16 版评估。'`, 'evaluation-damaged-started-status', 10_000);
    // 第 16 版 is seeded from 第 14 版定稿 — its scores, not its conclusion — says in its own words which version it skipped, compares
    // with 第 14 版, and the list keeps 第 15 版 named among the unreadable.
    const skippedVersion = await readEvaluation(renderer, (page) => page.record?.heading === '第 16 版 · 编辑评分中', 'evaluation-damaged-skipped');
    requireJourney(skippedVersion.record.skipped === '这一版跳过了已损坏的第 15 版，从第 14 版定稿重新评估。' && skippedVersion.record.ai7 === '这一版不是从评估报告开始的：由你打分' &&
      skippedVersion.record.comparison?.[0] === '与第 14 版相比' && JSON.stringify(skippedVersion.record.items.map(([, , score]) => score)) === JSON.stringify(['16.5', '15', '15.5', '14', '10']) &&
      skippedVersion.record.conclusions.every(([, checked]) => checked === false) &&
      skippedVersion.unreadable === '第 15 版评估记录已损坏，无法显示；其他版本照常可用。' && skippedVersion.startReason === '第 16 版还没有定稿；定稿后才能重新评估。',
    'evaluation-damaged-skipped-words', skippedVersion);
    const skippedService = await renderer.evaluate(`window.ai7.inspectEvaluation({ recordId: null }).then((page) => JSON.stringify([page.unreadableRecords, page.record.skippedRecords, page.record.seededFrom, page.record.comparison.previousOrdinal, page.records.map((entry) => entry.ordinal)]))`);
    requireJourney(skippedService === JSON.stringify([[15], [15], 14, 14, [16, 14, 13, 12, 11, 10, 9, 8, 7, 6]]), 'evaluation-damaged-skipped-service', skippedService);
    await tick(renderer, '[data-screen="book-evaluation"] .evaluation-conclusion [data-conclusion="revise"] input', 'evaluation-damaged-conclusion');
    await clickSelector(renderer, '[data-evaluation-action="finalize"]', 'evaluation-damaged-finalize');
    await waitFor(renderer, `${notice} === '第 16 版评估已定稿。'`, 'evaluation-damaged-finalized-status');

    at('evaluation-calibration-books');
    // One more Book from exact sample1, 校准样书1, with its own AI7 初评 on the adapter and a 定稿 begun from it that departs from AI7:
    // 读者与市场潜力 12 → 10, 文学品质与作者声音 16.5 → 17, both risks 低. Below the gate it starts from the raw 初评 and records no
    // calibration. With 评估旅程丙 the house then holds two 调分记录 — the gate this launch lowered to two (`--j11-calibration-min-books 2`;
    // the Commander's ruling of 2026-10-10), the product's own ten untouched elsewhere.
    const toLanding = async (name) => {
      await sidebarNavigate(renderer, SIDEBAR.section('overview'), `${name}-overview`);
      await waitFor(renderer, `document.querySelector('[data-screen="book-overview"]')`, `${name}-overview-ready`);
      await sidebarNavigate(renderer, SIDEBAR.destination('library'), `${name}-library`);
      await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, `${name}-landing`);
    };
    const runInitialEvaluation = async (name) => {
      await sidebarNavigate(renderer, SIDEBAR.settings, 'poll-evaluation-ordinary-settings');
      await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'poll-evaluation-ordinary-settings-ready');
      await click(renderer, '帮助', 'poll-evaluation-ordinary-help');
      await assertRenderer(renderer, `(() => { const input=document.querySelector('.help-developer-mode input'); if(!input?.checked||input.disabled)return false; input.click();return true;})()`, 'poll-evaluation-ordinary-mode');
      await sidebarNavigate(renderer, SIDEBAR.section('evaluation'), 'poll-evaluation-return');
      await waitFor(renderer, `document.querySelector('.evaluation-more') && document.documentElement.dataset.technicalLayerVisible==='false'`, 'poll-evaluation-empty-ready');
      await writeFile(unitHoldPath, '0', 'utf8');
      await pointerClick(renderer, waitFor, '[data-evaluation-action="prepare-initial"]', `${name}-start`);
      await launchTaskFromBar(renderer, waitFor, name);
      await waitFor(renderer, `document.querySelector('.evaluation-initial')?.dataset.initialState==='executing'`, 'poll-evaluation-running', 120_000);
      const taskId=await renderer.evaluate(`window.ai7.inspectEvaluation({recordId:null}).then(page=>page.initial.task.taskIntentId)`);
      await assertRenderer(renderer, `(() => { const more=document.querySelector('.evaluation-more');more.open=true;more.querySelector('summary').focus();globalThis.__j11PollInitial=document.querySelector('.evaluation-initial');return true;})()`, 'poll-evaluation-more');
      await renderer.evaluate(`window.ai7.controlTaskRun({kind:'initial-evaluation',ref:${JSON.stringify(taskId)},action:'pause'})`);
      await new Promise(resolve=>setTimeout(resolve,2200));
      await waitFor(renderer, `(() => {const current=document.querySelector('.evaluation-initial'),more=document.querySelector('.evaluation-more');return current!==globalThis.__j11PollInitial && current?.dataset.initialState==='pausing' && more?.open && document.activeElement===more.querySelector('summary') && document.documentElement.dataset.technicalLayerVisible==='false';})()`, 'poll-evaluation-first-changed-paint');
      // 0.7.9 wording follow-up (#1616): while the report Task is under way, why another cannot be prepared reads in the editor's words.
      await assertRenderer(renderer, `(() => { const why=document.querySelector('.evaluation-initial-reason'); return why instanceof HTMLElement && why.getClientRects().length>0 && why.innerText.trim()==='已有一项评估任务正在进行；等它结束后才能准备新的评估任务。'; })()`, 'poll-evaluation-busy-reason-words');
      await renderer.evaluate(`globalThis.__j11PollInitial=document.querySelector('.evaluation-initial')`);
      await writeFile(unitHoldPath, '1', 'utf8');
      await new Promise(resolve=>setTimeout(resolve,2200));
      await waitFor(renderer, `(() => {const current=document.querySelector('.evaluation-initial'),more=document.querySelector('.evaluation-more');return current!==globalThis.__j11PollInitial && current?.dataset.initialState==='paused' && more?.open && document.activeElement===more.querySelector('summary');})()`, 'poll-evaluation-second-changed-paint');
      // Resume through the real drawer action so its existing onRecorded consumer restarts the evaluation follower.
      await clickSelector(renderer,'[data-evaluation-action="open-initial-task"]','poll-evaluation-resume-plan');
      await waitFor(renderer,`document.querySelector('#task-drawer')?.dataset.taskPlanState==='paused'`,'poll-evaluation-resume-plan-ready');
      await clickSelector(renderer,'#task-drawer [data-task-drawer-control="resume"]','poll-evaluation-resume');
      await rm(unitHoldPath,{force:true});
      const settled = await readEvaluation(renderer, (page) => ['settled', 'failed', 'interrupted'].includes(page.initial?.state), `${name}-ended`);
      requireJourney(settled.initial.state === 'settled', `${name}-settled-state`, settled.initial);
      await waitFor(renderer,`document.querySelector('#task-drawer')?.dataset.taskPlanState==='settled'`,'poll-evaluation-resume-settled');
      // The task return in ordinary mode (Issue #1406): the settled Task's 查看评估 in the drawer opens 评估 anew, and the full report
      // leads it — every item's 评语 and evidence, the market section and 修改报告 — with no form to fill in first.
      await assertRenderer(renderer, `(() => { globalThis.__j11EvaluationBeforeReturn=document.querySelector('[data-screen="book-evaluation"] .evaluation'); const link=document.querySelector('#task-drawer [data-task-drawer-control="run-link"]'); return link instanceof HTMLButtonElement && !link.disabled && link.textContent==='查看评估'; })()`, `${name}-return-offered`);
      await clickSelector(renderer, '#task-drawer [data-task-drawer-control="run-link"]', `${name}-return`);
      await waitFor(renderer, `(() => { const host=document.querySelector('[data-screen="book-evaluation"] .evaluation'); return host instanceof HTMLElement && host!==globalThis.__j11EvaluationBeforeReturn && host.dataset.evaluation==='ready'; })()`, `${name}-returned`, 60_000);
      const reportRead = await readEvaluation(renderer, (page) => page.view === 'report', `${name}-report`);
      requireJourney(reportRead.editReport === '修改评估报告' && reportRead.record === null && reportRead.report.technical === 0 &&
        JSON.stringify(reportRead.report.comments) === JSON.stringify(AI7_COMMENTS) &&
        JSON.stringify(reportRead.report.evidence) === JSON.stringify(['AI7 的依据（9 条）', 'AI7 的依据（3 条）', 'AI7 的依据（8 条）', 'AI7 的依据（7 条）', null]) &&
        reportRead.market.ai7 === 'true' && JSON.stringify(reportRead.market.lists) === JSON.stringify(MARKET_LISTS),
      `${name}-settled`, reportRead);
      await assertRenderer(renderer, `(() => { const close=document.querySelector('#task-drawer [data-task-drawer-control="close"]'); if (close instanceof HTMLButtonElement && !close.disabled) close.click(); return true; })()`, 'poll-evaluation-resume-close');
      await sidebarNavigate(renderer, SIDEBAR.settings, 'poll-evaluation-developer-settings');
      await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'poll-evaluation-developer-settings-ready');
      await click(renderer,'帮助','poll-evaluation-developer-help');
      await assertRenderer(renderer, `(() => {const input=document.querySelector('.help-developer-mode input');if(input?.checked!==false||input.disabled)return false;input.click();return true;})()`, 'poll-evaluation-developer-mode');
      await sidebarNavigate(renderer, SIDEBAR.section('evaluation'), 'poll-evaluation-developer-return');
      await waitFor(renderer, `document.querySelector('.evaluation-initial')?.dataset.initialState==='settled' && document.documentElement.dataset.technicalLayerVisible==='true'`, 'poll-evaluation-developer-return-ready');
    };
    const RAW_SCORES = ['16.5', '15', '15.5', '14', '12'];
    const ai7Line = (index) => AI7_ITEM_LINES[index][2].slice(AI7_ITEM_LINES[index][2].indexOf('：') + 1);
    const name = 'calibration-book-1';
    await toLanding(name);
    // The house already holds exact sample1 as 评估旅程丙: the wizard offers 新建图书（作为不同作品）, chosen explicitly like any target.
    const calibrationBookId = await importSample1(renderer, '校准样书1', sample1, name, true);
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'calibration-import-overview');
    await waitFor(renderer, `document.querySelector('.book-overview[data-book-id="${calibrationBookId}"]')`, 'calibration-import-book');
    // AI7 reads a Book only under its enabled workspace profile: the house's Revision 2, installed for 评估旅程丙 at
    // feedback-prerequisites, is enabled for this Book from its card on the overview the import lands on, as J-16 does.
    await waitFor(renderer, `document.querySelector('.book-evaluation-summary')?.dataset.evaluationState === 'empty'`, `${name}-summary`);
    await sidebarNavigate(renderer, SIDEBAR.section('evaluation'), `${name}-open`);
    // The bar's start is offered once its model settings are read.
    await waitFor(renderer, `document.querySelector('[data-evaluation-action="start-initial"]')?.disabled===false`, `${name}-start-ready`);
    const fresh = await readEvaluation(renderer, (page) => page.state === 'ready' && page.initial?.state === 'none', `${name}-ready`);
    requireJourney(JSON.stringify(fresh.initial.actions) === JSON.stringify([['start-initial', '生成评估报告', false], ['prepare-initial', '先看计划', false]]), `${name}-prepare-offered`, fresh.initial);
    await runInitialEvaluation(name);
    await clickSelector(renderer, '[data-evaluation-action="edit-report"]', `${name}-begin`);
    const begun = await readEvaluation(renderer, (page) => page.record?.heading === '第 1 版 · 评估报告', `${name}-draft`);
    requireJourney(begun.record.calibration === null && JSON.stringify(begun.record.items.map(([, , score]) => score)) === JSON.stringify(RAW_SCORES), `${name}-raw-start`, begun.record);
    // Two departures from AI7's 初评: 读者与市场潜力 12 → 10 and 文学品质与作者声音 16.5 → 17.
    await fill(renderer, `${item('readers-and-market')} [data-evaluation-field="score"]`, '10', `${name}-readers`);
    await fill(renderer, `${item('literary-quality')} [data-evaluation-field="score"]`, '17', `${name}-literary`);
    for (const riskId of ['facts-and-sources', 'law-rights-ethics-policy']) {
      await tick(renderer, `${risk(riskId)} input[value="low"]`, `${name}-${riskId}-level`);
      await fill(renderer, `${risk(riskId)} [data-evaluation-field="statement"]`, '（旅程示例）未见问题。', `${name}-${riskId}-statement`);
    }
    await tick(renderer, '[data-screen="book-evaluation"] .evaluation-conclusion [data-conclusion="revise"] input', `${name}-conclusion`);
    await clickSelector(renderer, '[data-evaluation-action="finalize"]', `${name}-finalize`);
    await waitFor(renderer, `${notice} === '第 1 版评估已定稿。'`, `${name}-finalized`);

    at('evaluation-calibrated-start');
    // Two 调分记录, the gate: the offset exists, over the one Book whose latest 定稿 begun from AI7's 初评 reads — 评估旅程丙's 第 15 版
    // cannot be, so it gives the basis nothing while the Book still counts as adjusted: 文学品质 +0.5, 读者 −2, the rest 0. 从 AI7
    // 初评开始 on 校准样书1 starts at the calibrated scores, each line keeping AI7's raw score, no 调分原因 offered for a score that
    // stays where the version started it, the risks carried untouched, no conclusion chosen.
    await clickSelector(renderer, '[data-evaluation-action="edit-report"]', 'calibrated-start');
    const calibratedDraft = await readEvaluation(renderer, (page) => page.record?.heading === '第 2 版 · 评估报告', 'calibrated-draft');
    const calibratedLine = (index, after) => ai7Line(index).replace(' · 依据充分度', ` · 校准后 ${after} / 20 · 依据充分度`);
    requireJourney(JSON.stringify(calibratedDraft.record.items.map(([, , score]) => score)) === JSON.stringify(['17', '15', '15.5', '14', '10']) &&
      calibratedDraft.record.total === '总分 71.5 / 100 · 优秀' &&
      calibratedDraft.record.calibration === '评估报告的分数已按本社校准（依据 1 本书的定稿评估）：调整了 2 项的起始分数，原始分数仍列在每一项旁边；校准只调 AI7 的分数，不调风险项，也不改你的评分' &&
      calibratedDraft.record.ai7Items[0][1] === calibratedLine(0, '17') && calibratedDraft.record.ai7Items[4][1] === calibratedLine(4, '10') &&
      calibratedDraft.record.ai7Items[1][1] === ai7Line(1) && calibratedDraft.record.ai7Items[3][1] === ai7Line(3) &&
      JSON.stringify(calibratedDraft.record.ai7Items.map(([, , offered]) => offered)) === JSON.stringify([false, false, false, false, false]) &&
      calibratedDraft.record.conclusions.every(([, checked]) => checked === false),
    'calibrated-draft-words', calibratedDraft.record);
    const calibratedService = await renderer.evaluate(`window.ai7.inspectEvaluation({ recordId: null }).then((page) => JSON.stringify([page.record.calibration, page.record.initial.items.map((entry) => entry.score), page.record.content.risks.map((entry) => entry.level)]))`);
    requireJourney(calibratedService === JSON.stringify([{ basisBooks: 1, items: [{ itemId: 'literary-quality', raw: 16.5, offset: 0.5, adjusted: 17 }, { itemId: 'readers-and-market', raw: 12, offset: -2, adjusted: 10 }] }, [16.5, 15, 15.5, 14, 12], ['low', 'low']]),
      'calibrated-draft-service', calibratedService);
    await tick(renderer, '[data-screen="book-evaluation"] .evaluation-conclusion [data-conclusion="revise"] input', 'calibrated-conclusion');
    await clickSelector(renderer, '[data-evaluation-action="finalize"]', 'calibrated-finalize');
    await waitFor(renderer, `${notice} === '第 2 版评估已定稿。'`, 'calibrated-finalized');

    at('evaluation-calibration-disclosed');
    // 设置 › 评估校准与预测 reads 已生效 with the basis and each item's offset as computed now; 停用 is recorded, says what it does,
    // and the next version from AI7's 初评 starts raw; on again — recorded too — the offset applies again, computed all along.
    await toLanding('calibration-disclosed');
    await sidebarNavigate(renderer, SIDEBAR.settings, 'calibration-disclosed-open-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'calibration-disclosed-open-settings-hub');
    await click(renderer, '评估校准与预测', 'calibration-disclosed-open');
    await waitFor(renderer, `document.querySelector('[data-screen="evaluation-calibration"] .calibration-calibration .calibration-progress')?.textContent === '调分记录 2 / 2 本 · 已生效'`, 'calibration-disclosed-active');
    const disclosed = await renderer.evaluate(`JSON.stringify((() => { const root = document.querySelector('[data-screen="evaluation-calibration"] .calibration-calibration'); return [root.querySelector('.calibration-offset')?.dataset.calibrationOffset ?? null, root.querySelector('.calibration-offset-basis')?.textContent ?? null, Array.from(root.querySelectorAll('.calibration-offset-list li'), (line) => [line.dataset.itemId, line.dataset.offset, line.textContent]), root.querySelector('.calibration-off-effect')?.textContent ?? null, root.querySelector('.calibration-offset-without-basis')?.textContent ?? null]; })())`);
    requireJourney(disclosed === JSON.stringify(['computed', '校准依据：1 本书的定稿评估；正数表示你的定稿分数通常高于 AI 初始评分', [
      ['literary-quality', '0.5', '文学品质与作者声音：+0.5 · 依据 1 本书 · 满分 20 · 调整范围 0–20'],
      ['theme-and-context', '0', '主题、价值与社会文化语境：0 · 依据 1 本书 · 满分 20 · 调整范围 0–20'],
      ['structure-and-coherence', '0', '结构、叙事逻辑与连贯：0 · 依据 1 本书 · 满分 20 · 调整范围 0–20'],
      ['chinese-language', '0', '中文语言与表达：0 · 依据 1 本书 · 满分 20 · 调整范围 0–20'],
      ['readers-and-market', '-2', '读者与市场潜力：−2 · 依据 1 本书 · 满分 20 · 调整范围 0–20'],
    ], null, '其中 1 本书从 AI 初始评分开始的评估已损坏，不计入校准依据。']), 'calibration-disclosed-words', disclosed);
    const disclosedService = await renderer.evaluate(`window.ai7.inspectEvaluationCalibration({ after: null, focusBookId: null }).then((answer) => JSON.stringify([answer.calibration.adjustments, answer.calibration.threshold, answer.calibration.unreadableBooks, answer.calibration.active, answer.calibration.offset.basisBooks, answer.calibration.offset.booksWithoutBasis, answer.calibration.offset.items.map((entry) => [entry.itemId, entry.offset, entry.books])]))`);
    requireJourney(disclosedService === JSON.stringify([2, 2, 0, true, 1, 1, [['literary-quality', 0.5, 1], ['theme-and-context', 0, 1], ['structure-and-coherence', 0, 1], ['chinese-language', 0, 1], ['readers-and-market', -2, 1]]]), 'calibration-disclosed-service', disclosedService);
    await assertRenderer(renderer, `(() => { const input = document.querySelector('[data-calibration-switch="calibration"]'); if (!(input instanceof HTMLInputElement) || input.disabled || !input.checked) return false; input.click(); return true; })()`, 'calibration-off-click');
    await waitFor(renderer, `document.querySelector('[data-screen="evaluation-calibration"] .calibration-calibration .calibration-progress')?.textContent === '调分记录 2 / 2 本 · 已关闭' && document.querySelector('[data-screen="evaluation-calibration"] .calibration-off-effect')?.textContent === '之后新生成的评估直接用 AI 初始评分，不按偏移调整；随时可打开，开关都有记录。' && document.querySelector('[data-screen="evaluation-calibration"] .calibration-offset')?.dataset.calibrationOffset === 'computed'`, 'calibration-off');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'calibration-off-back');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'calibration-off-landing');
    await clickSelector(renderer, `[data-screen="landing"] button[data-book-id="${calibrationBookId}"]`, 'calibration-off-book');
    await waitFor(renderer, `document.querySelector('.editor-shell [data-testid="manuscript-editor"]')`, 'calibration-off-manuscript', 120_000);
    await sidebarNavigate(renderer, SIDEBAR.section('evaluation'), 'calibration-off-open');
    await readEvaluation(renderer, (page) => page.state === 'ready' && page.record?.heading === '第 2 版 · 定稿', 'calibration-off-ready');
    await clickSelector(renderer, '[data-evaluation-action="edit-report"]', 'calibration-off-start');
    const rawAgain = await readEvaluation(renderer, (page) => page.record?.heading === '第 3 版 · 评估报告', 'calibration-off-draft');
    requireJourney(rawAgain.record.calibration === null && JSON.stringify(rawAgain.record.items.map(([, , score]) => score)) === JSON.stringify(RAW_SCORES) &&
      rawAgain.record.ai7Items[0][1] === ai7Line(0) && rawAgain.record.ai7Items[4][1] === ai7Line(4), 'calibration-off-raw', rawAgain.record);
    const onAgain = await renderer.evaluate(`window.ai7.inspectEvaluationCalibration({ after: null, focusBookId: null }).then((before) => window.ai7.setEvaluationPreferences({ expectedEntries: before.preferenceEntries, predictionEnabled: before.prediction.enabled, calibrationEnabled: true })).then((answer) => JSON.stringify([answer.calibration.enabled, answer.calibration.active, answer.calibration.offset?.basisBooks ?? null, answer.preferenceEntries]))`);
    requireJourney(onAgain === JSON.stringify([true, true, 1, 2]), 'calibration-on-again', onAgain);

    at('evaluation-profile-editing');
    // Last, after every authored-fixture turn: changing the house profile must never reinterpret an existing Record or 初评.
    const profileSnapshots = await renderer.evaluate(`window.ai7.inspectEvaluation({recordId:null}).then((page)=>JSON.stringify([page.record.profile,page.initial.latest.profile]))`);
    await toLanding('profile-editing');
    await sidebarNavigate(renderer, SIDEBAR.destination('knowledge'), 'profile-editing-knowledge');
    await openKnowledgeCard(renderer, 'evaluation', '评估方案', 'profile-editing-tab');
    await waitFor(renderer, `document.querySelector('[data-profile-action="new-version"]')`, 'profile-editing-ready');
    await clickSelector(renderer, '[data-profile-action="new-version"]', 'profile-editing-new');
    await fill(renderer, '[data-profile-edit] [data-profile-field="label"]', '作品品质', 'profile-editing-name');
    await fill(renderer, '[data-profile-edit] [data-profile-field="description"]', '（旅程示例）看作者声音与文学品质。', 'profile-editing-description');
    await fill(renderer, '[data-profile-edit] [data-profile-field="readiness"]', '（旅程示例）完成来源复核。', 'profile-editing-readiness');
    await clickSelector(renderer, '[data-profile-edit] .evaluation-profile-edit-item:last-child [data-profile-action="remove-item"]', 'profile-editing-remove');
    await clickSelector(renderer, '[data-profile-action="save"]', 'profile-editing-save');
    await waitFor(renderer, `document.querySelector('.evaluation-profile[data-profile-version="2"]') && !document.querySelector('[data-profile-edit]')`, 'profile-editing-saved');
    const editedProfiles = await renderer.evaluate(`window.ai7.inspectEvaluationProfiles().then((page)=>({versions:page.profiles.map(p=>p.version),items:page.profiles[0].items.map(i=>[i.label,i.fullMarks]),readiness:page.profiles[0].readiness,description:page.profiles[0].items[0].description}))`);
    requireJourney(JSON.stringify(editedProfiles.versions) === JSON.stringify(['2','1']) && editedProfiles.items.length === 4 && editedProfiles.items.every(([,max])=>max===25) && editedProfiles.items[0][0] === '作品品质' && editedProfiles.description.includes('作者声音') && editedProfiles.readiness.length === 1, 'profile-editing-version', editedProfiles);
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'profile-editing-back');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'profile-editing-library');
    await clickSelector(renderer, `[data-screen="landing"] button[data-book-id=${JSON.stringify(calibrationBookId)}]`, 'profile-editing-book');
    // A Book opens on its manuscript, as calibration-off reads it: 评估 is its work destination there.
    await waitFor(renderer, `document.querySelector('.editor-shell [data-testid="manuscript-editor"]')`, 'profile-editing-manuscript', 120_000);
    await sidebarNavigate(renderer, SIDEBAR.section('evaluation'), 'profile-editing-old-record');
    await waitFor(renderer, `document.querySelector('[data-screen="book-evaluation"] .evaluation-item')`, 'profile-editing-old-ready');
    const keptProfiles = await renderer.evaluate(`window.ai7.inspectEvaluation({recordId:null}).then((page)=>JSON.stringify([page.record.profile,page.initial.latest.profile]))`);
    requireJourney(keptProfiles === profileSnapshots, 'profile-editing-old-snapshots');

    // F-05 part 1 (#1082): local signals and explicit memory, with a preference only for future asks.
    at('editorial-memory-page');
    // run() repaints the whole section while busy; visible results alone do not mean its controls have settled.
    const waitForMemoryControl = async (controlExpression, name, checked = null) => {
      const stateExpression = `(() => { const control=${controlExpression}; return {present:!!control,checked:control instanceof HTMLInputElement ? control.checked : null,disabled:control?.disabled ?? null}; })()`;
      await waitFor(renderer, `(() => { const state=${stateExpression}; return state.present && state.disabled === false && state.checked === ${JSON.stringify(checked)}; })()`, name, 60_000, stateExpression);
    };
    await toLanding('editorial-memory');
    await sidebarNavigate(renderer, SIDEBAR.destination('knowledge'), 'editorial-memory-knowledge');
    await openKnowledgeCard(renderer, 'memory', '社级编辑记忆', 'editorial-memory-tab');
    await waitFor(renderer, `document.querySelector('[data-editorial-memory] [data-learning-enabled]')`, 'editorial-memory-ready');
    // #1768 S4: 自动学习 stands above the switch. This scope has no offer to grant, so the section says the model is unavailable,
    // offers no grant, and the bridge names no Book: a read that tries to is refused before the service is asked.
    await waitFor(renderer, `document.querySelector('[data-learning-management] [data-learning-queue]')?.dataset.queueState === 'awaiting-authorization' && document.querySelector('[data-learning-management] [data-background-memories] [data-learning-empty]')`, 'learning-management-ready');
    await assertRenderer(renderer, `(() => { const queue=document.querySelector('[data-learning-management] [data-learning-queue]'); return queue.querySelector('[data-learning-unavailable]') && !queue.querySelector('[data-learning-terms]') && queue.querySelectorAll('button').length===0; })()`, 'learning-management-no-offer');
    const learningBridge = await renderer.evaluate(`Promise.all([window.ai7.inspectLearningQueue(), window.ai7.inspectBackgroundLearningMemory({}), window.ai7.inspectBackgroundLearningMemory({bookId:null}).then(()=>'answered',error=>error.code), window.ai7.changeBackgroundLearningMemory({itemId:'00000000-0000-4000-8000-000000000001',expectedVersionId:'00000000-0000-4000-8000-000000000002',action:'activate'}).then(()=>'answered',error=>error.code)]).then(([queue,rules,foreign,change])=>({state:queue.state,offer:queue.offer===null,grant:queue.grant===null,rules:rules.items.length,next:rules.nextCursor,foreign,change,use:typeof window.ai7.inspectLearningMemoryUse}))`);
    requireJourney(learningBridge.state === 'awaiting-authorization' && learningBridge.offer && learningBridge.grant && learningBridge.rules === 0 && learningBridge.next === null && learningBridge.foreign === 'DESKTOP_REQUEST_FAILED' && learningBridge.change === 'DESKTOP_REQUEST_FAILED' && learningBridge.use === 'undefined', 'learning-management-bridge');
    const signalForMemory = await renderer.evaluate(`window.ai7.inspectEditorialLearning({signalOffset:0,itemOffset:0}).then(page => ({enabled:page.enabled,items:page.items.length,signal:page.signals.find(signal => signal.currentEligibility === 'house')?.signalId ?? null}))`);
    requireJourney(signalForMemory.enabled && signalForMemory.items === 0 && typeof signalForMemory.signal === 'string', 'editorial-memory-local-signals');
    const signalSelector = `[data-learning-signal="${signalForMemory.signal}"]`;
    await assertRenderer(renderer, `document.querySelectorAll('${signalSelector} form').length===0`, 'memory-form-closed');
    await clickSelector(renderer, `${signalSelector} [data-memory-action="new"]`, 'memory-form-open');
    await fill(renderer, `${signalSelector} [name="memory-title"]`, '旅程示例：统一编辑用语', 'editorial-memory-title');
    await fill(renderer, `${signalSelector} [name="memory-dimension"]`, '语言', 'editorial-memory-dimension');
    await clickSelector(renderer, `${signalSelector} button[type="submit"]`, 'editorial-memory-create');
    await waitFor(renderer, `document.querySelectorAll('[data-memory-item]').length === 1`, 'editorial-memory-created');
    const createdMemory = await renderer.evaluate(`window.ai7.inspectEditorialLearning({signalOffset:0,itemOffset:0}).then(page => { const item=page.items[0]; return {itemId:item.current.itemId,versionId:item.current.versionId,bookId:[...item.current.positiveExamples,...item.current.negativeExamples][0].bookId,usable:item.usable,signals:item.current.signalIds.length,supervision:item.current.supervisionDirectiveRefs.length,referenceOnly:![...item.current.positiveExamples,...item.current.negativeExamples].some(source => 'text' in source || 'editedText' in source || 'proposedText' in source)}; })`);
    requireJourney(createdMemory.usable && createdMemory.signals === 1 && createdMemory.supervision === 0 && createdMemory.referenceOnly, 'editorial-memory-lineage');
    await waitForMemoryControl(`Array.from(document.querySelector('[data-memory-item]')?.querySelectorAll('button') ?? []).find(button=>button.textContent==='停用')`, 'editorial-memory-keyboard-ready');
    await assertRenderer(renderer, `(() => { const button=Array.from(document.querySelector('[data-memory-item]').querySelectorAll('button')).find(button=>button.textContent==='停用'); if(!button || button.disabled)return false; button.focus(); return document.activeElement===button; })()`, 'editorial-memory-keyboard-focus');
    await pressEnter(renderer);
    await waitFor(renderer, `document.querySelector('[data-memory-item]')?.textContent.includes('已停用')`, 'editorial-memory-inactive');
    await waitForMemoryControl(`Array.from(document.querySelector('[data-memory-item]')?.querySelectorAll('button') ?? []).find(button=>button.textContent==='排除本书')`, 'editorial-memory-exclude-book-ready');
    await assertRenderer(renderer, `(() => { const button=Array.from(document.querySelector('[data-memory-item]').querySelectorAll('button')).find(button=>button.textContent==='排除本书'); if(!button || button.disabled)return false; button.click();return true; })()`, 'editorial-memory-exclude-book');
    await waitFor(renderer, `(() => {
      const exclusions = Array.from(document.querySelectorAll('[data-editorial-memory] details'))
        .find(panel => panel.querySelector(':scope > summary')?.textContent === '学习排除范围');
      return exclusions?.textContent.includes('已排除');
    })()`, 'editorial-memory-excluded');
    await waitForMemoryControl(`document.querySelector('[data-learning-enabled]')`, 'editorial-memory-switch-ready', true);
    await assertRenderer(renderer, `(() => { const input=document.querySelector('[data-learning-enabled]'); if(!(input instanceof HTMLInputElement)||!input.checked||input.disabled)return false;input.click();return true; })()`, 'editorial-memory-switch-off');
    await waitFor(renderer, `document.querySelector('[data-learning-enabled]')?.checked === false && document.querySelector('[data-learning-enabled]')?.disabled === false`, 'editorial-memory-switch-off-saved');
    await waitFor(renderer, `document.querySelector('[data-learning-management] [data-learning-queue]')?.dataset.queueState === 'disabled'`, 'learning-management-follows-switch-off');

    at('learning-ask-frequency');
    // The 关闭 proof above changed the persisted setting; the default it read there is restored so the control reads it again.
    await renderer.evaluate(`window.ai7.savePreference({key:'learning.askFrequency',value:'occasionally'})`);
    await sidebarNavigate(renderer, SIDEBAR.settings, 'learning-frequency-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'learning-frequency-navigation');
    await click(renderer, '通知', 'learning-frequency-notifications');
    await waitFor(renderer, `document.querySelector('[data-screen="notifications"] [data-learning-ask-frequency]')?.disabled === false`, 'learning-frequency-ready');
    await assertRenderer(renderer, `(() => { const select=document.querySelector('[data-learning-ask-frequency]'); return select.value==='occasionally' && Array.from(select.options,option=>option.textContent).join('/')==='经常/偶尔/关闭'; })()`, 'learning-frequency-default');
    await assertRenderer(renderer, `(() => { const select=document.querySelector('[data-learning-ask-frequency]');select.value='off';select.dispatchEvent(new Event('change',{bubbles:true}));return true; })()`, 'learning-frequency-off');
    await waitFor(renderer, `document.querySelector('[data-learning-settings] [role="status"]')?.textContent === '学习询问设置已保存。'`, 'learning-frequency-saved');
    await close();
    cancellation.throwIfRequested();
    await launch();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`, 'learning-memory-restart');
    await sidebarNavigate(renderer, SIDEBAR.settings, 'learning-frequency-restart-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'learning-frequency-restart-navigation');
    await click(renderer, '通知', 'learning-frequency-restart-notifications');
    await waitFor(renderer, `document.querySelector('[data-screen="notifications"] [data-learning-ask-frequency]')?.disabled === false && document.querySelector('[data-learning-ask-frequency]')?.value === 'off'`, 'learning-frequency-persisted');
    await sidebarNavigate(renderer, SIDEBAR.destination('knowledge'), 'editorial-memory-restart-knowledge');
    await openKnowledgeCard(renderer, 'memory', '社级编辑记忆', 'editorial-memory-restart-tab');
    await waitFor(renderer, `document.querySelector('[data-memory-item]')?.textContent.includes('已停用') && document.querySelector('[data-learning-enabled]')?.checked === false`, 'editorial-memory-restart-state');
    const restartedMemory = await renderer.evaluate(`window.ai7.inspectEditorialLearning({signalOffset:0,itemOffset:0}).then(page => ({enabled:page.enabled,excluded:page.excludedBooks.some(book=>book.bookId===${JSON.stringify(createdMemory.bookId)}),history:page.items[0].history.map(version=>version.activation),itemId:page.items[0].current.itemId,usable:page.items[0].usable}))`);
    requireJourney(!restartedMemory.enabled && restartedMemory.excluded && !restartedMemory.usable && restartedMemory.itemId === createdMemory.itemId && JSON.stringify(restartedMemory.history) === JSON.stringify(['active','inactive']), 'editorial-memory-persisted');

    // C0 keeps the /1 proof above. Source setup reuses the already admitted J-04 review fixture unchanged;
    // development-ci v29 legacy profiles still admit no preference payload, and no model request is made by memory governance.
    at('editorial-memory-governance');
    await waitForMemoryControl(`document.querySelector('[data-learning-enabled]')`, 'memory-governance-enable-ready', false);
    await assertRenderer(renderer, `(() => { const input=document.querySelector('[data-learning-enabled]'); if(!(input instanceof HTMLInputElement)||input.checked||input.disabled)return false;input.click();return true; })()`, 'memory-governance-enable');
    await waitFor(renderer, `document.querySelector('[data-learning-enabled]')?.checked === true && document.querySelector('[data-learning-enabled]')?.disabled === false`, 'memory-governance-enabled');
    await waitFor(renderer, `document.querySelector('[data-learning-management] [data-learning-queue]')?.dataset.queueState === 'awaiting-authorization'`, 'learning-management-follows-switch-on');
    await close(); modelFixtureIdentity = 'sample1-review-authored'; await launch();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`, 'memory-governance-source-launch');
    const memorySourceBook = await importSample1(renderer, '编辑记忆来源旅程', sample1, 'memory-governance-source', true);
    await sidebarNavigate(renderer, SIDEBAR.section('review'), 'memory-governance-review');
    await waitFor(renderer, `document.querySelector('[data-screen="book-review"] [data-review-action="new-review"]')`, 'memory-governance-review-ready');
    await clickSelector(renderer, '[data-review-action="new-review"]', 'memory-governance-review-new');
    await waitFor(renderer, `document.querySelector('dialog.review-sheet')?.open === true`, 'memory-governance-review-sheet');
    await assertRenderer(renderer, `(() => { const sheet=document.querySelector('dialog.review-sheet'); for(const value of Array.from(sheet.querySelectorAll('input[name="review-category"]:checked'), input=>input.value))sheet.querySelector('input[name="review-category"][value="'+value+'"]').click(); sheet.querySelector('input[name="review-category"][value="typos-and-usage"]').click(); sheet.querySelector('input[name="review-scope"][value="whole"]').click(); const prepare=sheet.querySelector('[data-review-action="prepare"]'); if(prepare.disabled)return false; prepare.click();return true; })()`, 'memory-governance-review-prepare');
    await launchReviewFromSheet(renderer, waitFor);
    await waitFor(renderer, `document.querySelector('.review-workspace-card')?.dataset.reviewState === 'settled'`, 'memory-governance-review-settled', 180_000);
    const memorySources = await renderer.evaluate(`(async () => { const run=(await window.ai7.inspectReviewWorkspace()).run; const findings=run.findings.filter(finding=>finding.categoryId==='typos-and-usage' && finding.markId!==null).slice(0,2); if(findings.length!==2)return null; for(const finding of findings) await window.ai7.recordChangeSuggestionDecision({manuscriptId:run.manuscript.manuscriptId,branchId:run.manuscript.branchId,windowStartBlockId:finding.blockId,markId:finding.markId,clientDecisionId:crypto.randomUUID(),disposition:'accepted-with-edit',editedText:'合成编辑记忆来源修订',reason:'保留有意的表达节奏'}); const page=await window.ai7.inspectEditorialLearning({signalOffset:0,itemOffset:0}); return {ids:page.signals.filter(signal=>signal.source.bookId===${JSON.stringify(memorySourceBook)} && signal.memoryCandidate?.editorialDimension==='typos-and-usage').map(signal=>signal.signalId),influence:run.influence.length}; })()`);
    requireJourney(memorySources?.ids?.length === 2 && memorySources.influence === 0, 'memory-governance-real-sources');
    // The mixed-action fixture needs a feedback-derived preference as well as default-admitted memory signals.
    // Legacy feedback aggregation uses its own explicit material admission; preserve that product boundary.
    const preferenceSourceAdmitted = await renderer.evaluate(`(async () => { const page=await window.ai7.inspectEditorialLearning({signalOffset:0,itemOffset:0}); const signal=page.signals.find(signal=>signal.signalId===${JSON.stringify(memorySources.ids[0])}); if(!signal)return false; const material=await window.ai7.inspectLearningMaterial({bookId:signal.source.bookId,materialKey:signal.source.materialKey}); await window.ai7.decideLearningMaterial({bookId:signal.source.bookId,materialKey:material.materialKey,materialDigest:material.digest,expectedDecisions:material.decisions,choice:'house',note:null}); return true; })()`);
    requireJourney(preferenceSourceAdmitted === true, 'ordinary-preference-source-admitted');
    const openMemory = async (name) => {
      await sidebarNavigate(renderer, SIDEBAR.destination('knowledge'), `${name}-knowledge`);
      await openKnowledgeCard(renderer, 'memory', '社级编辑记忆', `${name}-tab`);
      await waitFor(renderer, `document.querySelector('[data-memory-candidate-form]') && document.querySelector('[data-learning-enabled]')?.disabled === false`, `${name}-ready`);
    };
    // #1377 / J-11: use the real mode switch and saved candidates; no provider calls or synthetic UI state.
    const qualityMode = async (developer, name) => {
      await sidebarNavigate(renderer, SIDEBAR.settings, `${name}-settings`);
      await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, `${name}-settings-ready`);
      await click(renderer, '帮助', `${name}-help`);
      await waitFor(renderer, `document.querySelector('.help-developer-mode input')?.disabled===false`, `${name}-switch-ready`);
      await assertRenderer(renderer, `(() => { const input=document.querySelector('.help-developer-mode input'); if(!input||input.disabled)return false; if(input.checked!==${developer})input.click(); return true; })()`, `${name}-switch`);
      await waitFor(renderer, `document.documentElement.dataset.technicalLayerVisible==='${developer}'`, `${name}-applied`);
    };
    const createCandidate = async (title, name) => {
      let ordinaryPreference = null;
      await assertRenderer(renderer, `(() => { for(const id of ${JSON.stringify(memorySources.ids)}) { const checkbox=document.querySelector('[data-memory-source="'+id+'"]'); if(!(checkbox instanceof HTMLInputElement)||checkbox.disabled)return false; if(!checkbox.checked)checkbox.click(); }return true; })()`, `${name}-select`);
      await assertRenderer(renderer, `(() => { const composer=document.querySelector('details.memory-composer'); const summary=composer?.querySelector(':scope > summary'); if(!(composer instanceof HTMLDetailsElement)||!(summary instanceof HTMLElement))return false; if(!composer.open)summary.click(); return composer.open; })()`, `${name}-open-composer`);
      await enterRule(renderer, assertRenderer, '[data-memory-candidate-form] [name="candidate-title"]', title, `${name}-title`);
      // This Journey's memories are the house's, so it widens the scope from the sources' Book (the default since Issue #1410 item 28).
      await assertRenderer(renderer, `(() => { const scope=document.querySelector('[data-memory-candidate-form] select[name="candidate-scope"]'); if(!(scope instanceof HTMLSelectElement)||scope.value!=='book')return false; scope.value='house'; scope.dispatchEvent(new Event('change',{bubbles:true})); return scope.value==='house'; })()`, `${name}-scope-house`);
      await clickSelector(renderer, '[data-memory-candidate-form] button[type="submit"]', `${name}-create`);
      await waitFor(renderer, `Array.from(document.querySelectorAll('[data-memory-item]')).some(item=>item.textContent.includes(${JSON.stringify(title)}) && item.textContent.includes('待接受')) && document.querySelector('[data-learning-enabled]')?.disabled === false`, `${name}-proposed`);
      const itemId = await renderer.evaluate(`window.ai7.inspectEditorialLearning({signalOffset:0,itemOffset:0}).then(page=>page.items.find(item=>item.current.schema==='ai7.global-editorial-memory/2' && item.current.title===${JSON.stringify(title)}).current.itemId)`);
      if (name === 'memory-governance-first') {
        await click(renderer, '更新本社审阅偏好', 'ordinary-preference-refresh');
        // waitFor evaluates a synchronous Boolean predicate: a Promise itself would pass before publication.
        await waitFor(renderer, `(() => { const section=document.querySelector('[data-house-review-preference]');const status=section?.querySelector('[role="status"]')?.textContent??'';return section?.querySelector('button')?.disabled===false && (status.startsWith('已更新为本社审阅偏好') || status==='本社审阅偏好没有变化。'); })()`, 'ordinary-preference-derived-ready');
        ordinaryPreference = await renderer.evaluate(`window.ai7.inspectGlobalAgent().then(page=>page.items.find(item=>item.kind==='preference' && item.bookId===null && item.categoryId==='typos-and-usage')?.itemId??null)`);
        requireJourney(typeof ordinaryPreference === 'string', 'ordinary-preference-derived-readable');
        await qualityMode(false, 'ordinary-memory');
        await sidebarNavigate(renderer, SIDEBAR.destination('quality'), 'ordinary-memory-quality');
        await waitFor(renderer, `document.querySelector('[data-memory-candidates] [data-memory-item="${itemId}"]') && !document.querySelector('[data-memory-candidate-form]')`, 'ordinary-memory-candidate-first');
        await assertRenderer(renderer, `(() => { const root=document.querySelector('[data-editorial-memory]'); return root.querySelector('[data-learning-enabled]') && root.querySelector('[data-preference-editor="new"]') && !root.querySelector('[data-memory-candidate-form]') && !/tokens|日志|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{64}/iu.test(root.textContent) && root.textContent.includes('来源与历史'); })()`, 'ordinary-memory-private-labels');
        // #1768 S4: the ordinary page shows the same section in the editor's words — no identifier, no technical unit — with the Books
        // left out of learning, and its state filter reads through the real bridge.
        await waitFor(renderer, `document.querySelector('[data-screen="quality-learning"] [data-learning-management]')?.querySelector('[data-learning-queue]')?.dataset.queueState === 'awaiting-authorization' && document.querySelector('[data-screen="quality-learning"] [data-learning-management]').querySelector('[data-learning-empty]')?.textContent === '还没有 AI 归纳的审阅偏好。自动学习开启并积累到足够的证据后，会列在这里。'`, 'ordinary-learning-management-ready');
        await assertRenderer(renderer, `(() => { const root=document.querySelector('[data-screen="quality-learning"] [data-learning-management]'); return root.querySelector('[data-learning-unavailable]') && !root.querySelector('[data-learning-manage="authorize"]') && root.querySelector('[data-learning-exclusions] > summary')?.textContent === '不参与学习的图书' && root.querySelectorAll('form').length===0 && !/tokens|词元|日志|记忆|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{64}/iu.test(root.textContent); })()`, 'ordinary-learning-management-private-labels');
        const excludedFromLearning = await renderer.evaluate(`window.ai7.inspectEditorialLearning({signalOffset:0,itemOffset:0}).then(page=>page.excludedBooks.map(book=>book.bookId).sort().join(','))`);
        await assertRenderer(renderer, `(() => { const block=document.querySelector('[data-screen="quality-learning"] [data-learning-management]').querySelector('[data-learning-exclusions]'); if(!(block instanceof HTMLDetailsElement)||block.dataset.exclusionsState!=='unread')return false; block.querySelector(':scope > summary').click(); return true; })()`, 'ordinary-learning-management-exclusions-open');
        await waitFor(renderer, `(() => { const block=document.querySelector('[data-screen="quality-learning"] [data-learning-management]')?.querySelector('[data-learning-exclusions]'); return block?.open === true && block.dataset.exclusionsState === 'ready' && Array.from(block.querySelectorAll('[data-excluded-book]'), node=>node.dataset.excludedBook).sort().join(',') === ${JSON.stringify(excludedFromLearning)}; })()`, 'ordinary-learning-management-exclusions');
        await clickSelector(renderer, '[data-screen="quality-learning"] [data-background-memories] [data-filter-value="retired"]', 'ordinary-learning-management-filter');
        await waitFor(renderer, `(() => { const rules=document.querySelector('[data-screen="quality-learning"] [data-learning-management]')?.querySelector('[data-background-memories]'); return rules?.dataset.memoryFilter === 'retired' && rules.querySelector('[data-filter-value="retired"]')?.disabled === false && rules.querySelector('[data-learning-empty]')?.textContent === '没有这一类的审阅偏好。'; })()`, 'ordinary-learning-management-filtered');
      }
      const acceptLabel = name === 'memory-governance-first' ? '接受' : '接受记忆';
      await assertRenderer(renderer, `(() => {const item=document.querySelector('[data-memory-item="${itemId}"]');const button=Array.from(item.querySelectorAll('button')).find(button=>button.textContent===${JSON.stringify(acceptLabel)});if(!button||button.disabled)return false;button.click();return true;})()`, `${name}-accept`);
      await waitFor(renderer, `document.querySelector('[data-memory-item="${itemId}"]')?.textContent.includes('已启用') && document.querySelector('[data-learning-enabled]')?.disabled === false`, `${name}-active`);
      if (name === 'memory-governance-first') {
        await assertRenderer(renderer, `(() => { const row=document.querySelector('[data-review-preference="${ordinaryPreference}"]'); const stop=Array.from(row?.querySelectorAll('button')??[]).find(button=>button.textContent==='停用'); if(!stop||stop.disabled)return false;stop.click();return true; })()`, 'ordinary-preference-stop-after-memory');
        await waitFor(renderer, `document.querySelector('[data-disabled-preferences] h4')?.textContent==='已停用的审阅偏好' && document.querySelector('[data-disabled-preferences] [data-review-preference="${ordinaryPreference}"]')!==null && document.querySelector('[data-learning-enabled]')?.disabled===false`, 'ordinary-preference-stopped-after-memory');
        await clickSelector(renderer, '#quality-tab-feedback', 'ordinary-history-open');
        await waitFor(renderer, `document.querySelectorAll('[data-feedback-filter]').length===2 && document.querySelectorAll('[data-entry-id]').length>0`, 'ordinary-history-populated');
        await assertRenderer(renderer, `(async () => { const page=await window.ai7.inspectFeedbackHistory(); const rows=Array.from(document.querySelectorAll('[data-entry-id]')); return JSON.stringify(rows.map(row=>row.dataset.entryId))===JSON.stringify(page.entries.map(entry=>entry.entryId)) && rows.every(row=>row.querySelectorAll(':scope > p').length===2 && row.querySelector('.feedback-entry-book') && (row.querySelector('[data-feedback-action="open"]')?.textContent==='查看原处' || row.querySelector('.feedback-entry-detached'))) && !document.querySelector('#feedback-filter-signal, #feedback-filter-author, #feedback-filter-editor, #feedback-filter-dimension, #feedback-filter-from, #feedback-filter-to, #feedback-group-by'); })()`, 'ordinary-history-newest-two-lines');
        await choose(renderer, '#feedback-filter-origin', 'analysis-feedback', 'ordinary-history-filter-source');
        await waitFor(renderer, `document.querySelector('#feedback-filter-origin')?.disabled===false && Array.from(document.querySelectorAll('[data-entry-id]')).every(row=>row.dataset.feedbackOrigin==='analysis-feedback')`, 'ordinary-history-filtered');
        await clickSelector(renderer, '#quality-tab-preferences', 'ordinary-preference-remount');
        await waitFor(renderer, `document.querySelector('[data-disabled-preferences] [data-review-preference="${ordinaryPreference}"] details summary')!==null`, 'ordinary-preference-history-ready');
        await inWindowPress(renderer, waitFor)(`[data-review-preference="${ordinaryPreference}"] details summary`, 'ordinary-preference-history-expand');
        await waitFor(renderer, `(() => { const row=document.querySelector('[data-review-preference="${ordinaryPreference}"]');const history=row?.querySelector('details');return row?.closest('[data-disabled-preferences]')?.querySelector('h4')?.textContent==='已停用的审阅偏好' && history?.open && Array.from(history.querySelectorAll('p')).some(line=>line.textContent.includes('已停用')&&/[0-9]+ 月 [0-9]+ 日 [0-9]{2}:[0-9]{2}/u.test(line.textContent)) && history?.textContent.includes('来自《') && /[0-9]+ 月 [0-9]+ 日 [0-9]{2}:[0-9]{2}/u.test(history.textContent) && !/[0-9]{4}-[0-9]{2}-[0-9]{2}T/u.test(history.textContent); })()`, 'ordinary-preference-retained-source-history');
        await qualityMode(true, 'ordinary-memory-restore'); await openMemory('ordinary-memory-developer');
      }
      return itemId;
    };
    await openMemory('memory-governance-local');
    const firstGovernedMemory = await createCandidate('合成记忆：保持术语一致。', 'memory-governance-first');
    const secondGovernedMemory = await createCandidate('合成记忆：保留表达节奏。', 'memory-governance-second');
    const lineOwners = await renderer.evaluate(`window.ai7.inspectHouseReviewPreference().then(page=>page.current.lines.filter(line=>line.owner?.kind==='editorial-memory').map(line=>line.owner.itemId))`);
    requireJourney(lineOwners.includes(firstGovernedMemory) && lineOwners.includes(secondGovernedMemory) && new Set(lineOwners).size === lineOwners.length, 'memory-governance-distinct-lines');
    const governMemory = async (ids, operation, text, effect, name) => {
      // renderGlobalAgent awaits leaving the workbench before it remounts, so a second navigation would expose the old form meanwhile.
      if (await renderer.evaluate(`document.querySelector('[data-global-agent="destination"]')?.isConnected === true`) !== true) {
        await sidebarNavigate(renderer, SIDEBAR.destination('global-agent'), `${name}-global`);
      }
      // The destination mounts its form before its projection loads: wait for this projection's exact targets and category.
      await waitFor(renderer, `(() => { const form=document.querySelector('[data-global-agent-governance]'); const root=form?.closest('[data-global-agent]'); return form?.querySelector('[data-global-agent-save]')?.disabled === false && Array.from(form.querySelectorAll('select')).some((select)=>select.value==='typos-and-usage') && ${JSON.stringify(ids)}.every((id)=>root?.querySelector('[data-global-agent-item="'+id+'"]') instanceof HTMLInputElement); })()`, `${name}-ready`);
      await assertRenderer(renderer, `(() => { const ids=${JSON.stringify(ids)}; for(const checkbox of document.querySelectorAll('[data-global-agent-item]')) { if(!(checkbox instanceof HTMLInputElement))return false; const wanted=ids.includes(checkbox.dataset.globalAgentItem); if(checkbox.checked!==wanted)checkbox.click(); } return ids.every(id=>document.querySelector('[data-global-agent-item="'+id+'"]')?.checked===true); })()`, `${name}-targets`);
      await choose(renderer, '[data-global-agent-operation]', operation, `${name}-operation`);
      if (operation === 'supervise') await choose(renderer, '[data-global-agent-effect]', effect, `${name}-effect`);
      await fill(renderer, '[data-global-agent-text]', text, `${name}-text`);
      await clickSelector(renderer, '[data-global-agent-save]', `${name}-save`);
      // Saved only once the answer's own projection shows the new directive, not when the earlier form is merely idle again.
      await waitFor(renderer, `document.querySelector('[data-global-agent-save]')?.disabled === false && document.querySelector('[data-global-agent-text]')?.value === '' && Array.from(document.querySelectorAll('[data-global-agent] p')).some((line)=>line.textContent.includes(' · ' + ${JSON.stringify(text)} + ' · ')) `, `${name}-saved`);
    };
    await governMemory([firstGovernedMemory], 'correct', '合成记忆：统一术语并保留作者节奏。', 'guide', 'memory-governance-correct');
    await governMemory([firstGovernedMemory, secondGovernedMemory], 'merge', '合成记忆：统一术语，保留节奏。', 'guide', 'memory-governance-merge');
    const mergedMemoryId = await renderer.evaluate(`window.ai7.inspectGlobalAgent().then(page=>page.items.find(item=>item.kind==='memory' && item.state==='active').itemId)`);
    requireJourney(mergedMemoryId !== firstGovernedMemory && mergedMemoryId !== secondGovernedMemory, 'memory-governance-merged-owner');
    await governMemory([mergedMemoryId], 'supervise', '冻结这条合成记忆。', 'freeze', 'memory-governance-freeze');
    await openMemory('memory-governance-return');
    const deactivatedMemoryId = await createCandidate(longCandidate, 'memory-governance-third');
    await qualityMode(false, 'ordinary-memory-stop');
    await sidebarNavigate(renderer, SIDEBAR.destination('quality'), 'ordinary-memory-stop-quality');
    await waitFor(renderer, `document.querySelector('[data-memory-item="${deactivatedMemoryId}"]')`, 'ordinary-memory-stop-ready');
    await assertRenderer(renderer, `(() => {const item=document.querySelector('[data-memory-item="${deactivatedMemoryId}"]');const button=Array.from(item.querySelectorAll('button')).find(button=>button.textContent==='停用');if(!button||button.disabled)return false;button.click();return true;})()`, 'memory-governance-deactivate');
    await waitFor(renderer, `document.querySelector('[data-disabled-preferences] h4')?.textContent==='已停用的审阅偏好' && document.querySelector('[data-disabled-preferences] [data-memory-item="${deactivatedMemoryId}"]')!==null && document.querySelector('[data-learning-enabled]')?.disabled === false`, 'memory-governance-inactive');
    const longRuleId = await editLongPreference(renderer, { assertRenderer, waitFor, choose, clickSelector });
    await checkLongPreferences(renderer, assertRenderer, deactivatedMemoryId, longRuleId, 'long-rules-before-restart');
    await qualityMode(true, 'ordinary-memory-stop-restore');
    // returnToLibrary finishes with initializeStartup: only its landing list proves the leave before the page is reopened.
    await backToLibrary(renderer, 'memory-governance-leave');
    await openMemory('memory-governance-reopen');
    await waitFor(renderer, `document.querySelector('[data-memory-item="${mergedMemoryId}"]')?.textContent.includes('已冻结') && document.querySelector('[data-memory-item="${deactivatedMemoryId}"]')?.textContent.includes('已停用')`, 'memory-governance-reopened-state');
    await close(); await launch();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`, 'memory-governance-restart');
    await openMemory('memory-governance-restarted');
    await checkLongPreferences(renderer, assertRenderer, deactivatedMemoryId, longRuleId, 'long-rules-restarted');
    const governedRestart = await renderer.evaluate(`window.ai7.inspectEditorialLearning({signalOffset:0,itemOffset:0}).then(page=>({frozen:page.items.find(item=>item.current.itemId===${JSON.stringify(mergedMemoryId)})?.current.state,inactive:page.items.find(item=>item.current.itemId===${JSON.stringify(deactivatedMemoryId)})?.current.state,legacy:page.items.find(item=>item.current.itemId===${JSON.stringify(createdMemory.itemId)})?.history.map(version=>version.activation)}))`);
    requireJourney(governedRestart.frozen === 'frozen' && governedRestart.inactive === 'inactive' && JSON.stringify(governedRestart.legacy) === JSON.stringify(['active','inactive']), 'memory-governance-restart-persisted');

    // Word local retention is a separate source family. Keep every preceding C0 assertion and compare its real owners again.
    at('word-local-source-inspection');
    const c0BeforeWord = await renderer.evaluate(`window.ai7.inspectEditorialLearning({signalOffset:0,itemOffset:0}).then(page=>({enabled:page.enabled,items:JSON.stringify(page.items.map(item=>item.current))}))`);
    requireJourney(c0BeforeWord.enabled === true, 'word-current-learning-enabled');
    const wordPath = resolve(runRoot, 'word-source-detail.docx');
    const escapeWord = (text) => text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;');
    const wordText = escapeWord(await admittedSpanText(ADMITTED_BASELINE_DOCX, { block: 9, from: 0, to: 5 }));
    const moveParagraphs = (kind) => Array.from({ length: 24 }, (_, index) => `<w:p><w:${kind} w:id="${(kind === 'moveFrom' ? 1000 : 2000) + index}" w:author="原作者${index}" w:date=""><w:r>` +
      (kind === 'moveFrom' ? `<w:delText>${wordText}</w:delText>` : `<w:t>${wordText}</w:t>`) + `</w:r></w:${kind}></w:p>`).join('');
    const wordBody = '<w:moveFromRangeStart w:id="1" w:name="named-move"/>' + moveParagraphs('moveFrom') +
      '<w:moveFromRangeEnd w:id="1"/>' + `<w:p><w:r><w:t>${wordText}</w:t></w:r></w:p>` +
      '<w:moveToRangeStart w:id="2" w:name="named-move"/>' + moveParagraphs('moveTo') + '<w:moveToRangeEnd w:id="2"/>';
    await writeFile(wordPath, zipSync({
      '[Content_Types].xml': [strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>'), { mtime: fixedArchiveTime() }],
      '_rels/.rels': [strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rDoc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'), { mtime: fixedArchiveTime() }],
      'docProps/core.xml': [strToU8('<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>001 Word 来源详情</dc:title></cp:coreProperties>'), { mtime: fixedArchiveTime() }],
      'word/document.xml': [strToU8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${wordBody}</w:body></w:document>`), { mtime: fixedArchiveTime() }],
    }, { mtime: fixedArchiveTime() }));
    await close(); await launch({ pickerPath: wordPath });
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'word-import-landing');
    await click(renderer, '导入稿件', 'word-import-stage');
    await waitFor(renderer, `document.querySelector('[data-import-target-choice="new-book"]')`, 'word-import-target');
    await chooseImportTarget(renderer, waitFor, 'new-book', 'word-import-new-book');
    await waitFor(renderer, `document.querySelector('[data-import-relationship="first-manuscript"]')`, 'word-import-relationship');
    await assertRenderer(renderer, `(() => { const input=document.querySelector('[data-import-relationship="first-manuscript"]'); if(!(input instanceof HTMLInputElement))return false;input.click();return true;})()`, 'word-import-first-manuscript');
    await waitFor(renderer, `document.querySelector('[data-word-import-controls="ready"] [data-word-learn-from-edits]')?.checked === true`, 'word-learning-default-visible');
    await click(renderer, '查看导入详情', 'word-import-prepare');
    await waitFor(renderer, `document.querySelector('[data-word-reviewed-mode="suggestions"][data-word-reviewed-learning="true"]')`, 'word-import-reviewed');
    await click(renderer, '新建图书并导入稿件', 'word-import-commit');
    await waitFor(renderer, `${IMPORT_LANDING} && document.documentElement.dataset.ai7ImportCompletionAcknowledged === 'true'`, 'word-imported');
    const wordSignal = await renderer.evaluate(`window.ai7.inspectEditorialLearning({signalOffset:0,itemOffset:0}).then(page=>page.signals.find(signal=>signal.kind==='word-tracked-edit'))`);
    requireJourney(wordSignal?.currentEligibility === 'house' && wordSignal.memoryCandidate === null && !Object.hasOwn(wordSignal.source, 'decisionId'), 'word-distinct-source-currentness');
    await openMemory('word-memory-source');
    const wordRow = `[data-learning-signal="${wordSignal.signalId}"]`;
    await waitFor(renderer, `document.querySelector(${JSON.stringify(wordRow)})?.textContent.includes('尚未用于编辑记忆、审阅偏好或模型任务')`, 'word-pending-consumer-words');
    await assertRenderer(renderer, `!document.querySelector(${JSON.stringify(`${wordRow} [data-memory-source], ${wordRow} form`)})`, 'word-no-memory-create-affordance');
    await click(renderer, '查看完整 Word 修改对', 'word-open-full-detail');
    await waitFor(renderer, `document.querySelector('[data-word-detail-page] > article')`, 'word-full-detail-ready');
    const readWordPage = () => renderer.evaluate(`(() => { const host=document.querySelector('[data-word-detail-page]'); const items=Array.from(host?.children??[]);return {count:items.length,signature:JSON.stringify(items.map(item=>[item.dataset.wordDetailSection,item.dataset.wordDetailOrdinal,item.dataset.wordDetailField,item.dataset.wordDetailStart])),more:document.querySelector('[data-learning-action="word-detail-next"]')?.disabled===false};})()`);
    const wordPages = new Set();
    for (;;) {
      const page = await readWordPage();
      requireJourney(page.count > 0 && page.count <= 40 && !wordPages.has(page.signature), 'word-detail-page-replaced-and-progresses'); wordPages.add(page.signature);
      if (!page.more) break;
      await clickSelector(renderer, '[data-learning-action="word-detail-next"]', 'word-detail-next');
      await waitFor(renderer, `JSON.stringify(Array.from(document.querySelector('[data-word-detail-page]')?.children??[],item=>[item.dataset.wordDetailSection,item.dataset.wordDetailOrdinal,item.dataset.wordDetailField,item.dataset.wordDetailStart]))!==${JSON.stringify(page.signature)}`, 'word-detail-next-page');
    }
    requireJourney(wordPages.size > 3, 'word-complete-detail-traversal');
    await clickSelector(renderer, '[data-learning-action="word-detail-source"]', 'word-retained-source-link');
    await waitFor(renderer, `document.querySelector('.record-detail[data-record-kind="source"]')?.textContent.includes(${JSON.stringify(wordSignal.source.sourceVersionId)})`, 'word-retained-source-exact');
    await sidebarNavigate(renderer, SIDEBAR.destination('quality'), 'word-materials-open');
    await clickSelector(renderer, '#quality-tab-learning', 'word-materials-tab');
    const wordMaterial = `[data-material-key="${wordSignal.source.materialKey}"]`;
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${wordMaterial} [data-learning-action="open"]`)})`, 'word-material-card');
    await clickSelector(renderer, `${wordMaterial} [data-learning-action="open"]`, 'word-material-inspect');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(wordMaterial)})?.textContent.includes('当前默认纳入本机学习；没有人工纳入决定')`, 'word-actual-automatic-basis');
    await assertRenderer(renderer, `!document.querySelector(${JSON.stringify(`${wordMaterial} input[value="book"], ${wordMaterial} input[value="house"]`)})`, 'word-no-human-inclusion-affordance');
    await assertRenderer(renderer, `(() => { const input=document.querySelector(${JSON.stringify(`${wordMaterial} input[value="excluded"]`)}); if(!(input instanceof HTMLInputElement)||input.disabled)return false;input.click();return input.checked;})()`, 'word-exclusion-select');
    await clickSelector(renderer, `${wordMaterial} [data-learning-action="record"]`, 'word-exclusion-record');
    await waitFor(renderer, `document.querySelector('[data-toast]')?.textContent === '学习准入决定已记录。' && document.querySelector(${JSON.stringify(`${wordMaterial} [data-learning-action="open"]`)})`, 'word-exclusion-recorded');
    await clickSelector(renderer, `${wordMaterial} [data-learning-action="open"]`, 'word-exclusion-reinspect');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(wordMaterial)})?.textContent.includes('当前已排除学习')`, 'word-current-exclusion');
    await clickSelector(renderer, `${wordMaterial} [data-learning-action="word-detail"]`, 'word-excluded-historical-inspection');
    await waitFor(renderer, `document.querySelector('[data-word-detail-page] > article')`, 'word-excluded-detail-readable');
    await clickSelector(renderer, '#quality-tab-audit', 'word-audit-tab');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${wordMaterial} [data-learning-audit-action="open"]`)})`, 'word-audit-row');
    await clickSelector(renderer, `${wordMaterial} [data-learning-audit-action="open"]`, 'word-audit-lineage');
    await waitFor(renderer, `document.querySelector('.learning-lineage')?.textContent.includes('Word 原始修改对尚未用于编辑记忆、审阅偏好或模型任务')`, 'word-audit-pending-consumer');
    const wordAfter = await renderer.evaluate(`Promise.all([window.ai7.inspectEditorialLearning({signalOffset:0,itemOffset:0}),window.ai7.inspectLearningLineage({bookId:${JSON.stringify(wordSignal.source.bookId)},materialKey:${JSON.stringify(wordSignal.source.materialKey)}})]).then(([page,lineage])=>({items:JSON.stringify(page.items.map(item=>item.current)),standing:page.signals.find(signal=>signal.signalId===${JSON.stringify(wordSignal.signalId)})?.currentEligibility,downstream:lineage.downstream}))`);
    requireJourney(wordAfter.items === c0BeforeWord.items && wordAfter.standing === 'excluded' &&
      JSON.stringify(wordAfter.downstream) === JSON.stringify({ signals: 0, memoryCandidates: 0, activeMemories: 0, tasks: 0 }), 'word-preserves-c0-memory-owners-and-counts');
    // Only that actual exclusion offers the existing explicit re-inclusion; it appends one decision and survives a reopen.
    await clickSelector(renderer, '.learning-lineage [data-learning-audit-action="reinclude"]', 'word-audit-reinclude-open');
    // The choices open on the Book's own (Issue #1410 item 31), its consequence said; opening them records nothing.
    const wordReincluding = await readAudit(renderer, (page) => page.reinclude !== null, 'word-audit-reinclude-card');
    requireJourney(JSON.stringify(wordReincluding.reinclude.choices) === JSON.stringify([['book', true], ['house', false]]) &&
      wordReincluding.reinclude.record === true && (wordReincluding.reinclude.consequence ?? '').startsWith('仅纳入当前图书：'),
    'word-audit-reinclude-explicit-choices', wordReincluding.reinclude);
    const wordBeforeRecord = await renderer.evaluate(`window.ai7.inspectLearningLineage({bookId:${JSON.stringify(wordSignal.source.bookId)},materialKey:${JSON.stringify(wordSignal.source.materialKey)}}).then((read)=>[read.standing, read.decisions.length])`);
    requireJourney(JSON.stringify(wordBeforeRecord) === JSON.stringify(['excluded', 1]), 'word-audit-reinclude-records-nothing-yet', wordBeforeRecord);
    // The editor widens it to the house; that choice, not the default, is what 记录 records.
    await tick(renderer, '.learning-reinclude input[value="house"]', 'word-audit-reinclude-house');
    const wordHouseChosen = await readAudit(renderer, (page) => JSON.stringify(page.reinclude?.choices) === JSON.stringify([['book', false], ['house', true]]), 'word-audit-reinclude-chosen');
    requireJourney(wordHouseChosen.reinclude.record === true && wordHouseChosen.reinclude.consequence === '纳入本社经验：本社以后的图书都可能从它学习。',
      'word-audit-reinclude-house-words', wordHouseChosen.reinclude);
    await clickSelector(renderer, '.learning-reinclude [data-learning-audit-action="reinclude-record"]', 'word-audit-reinclude-record');
    await waitFor(renderer, `document.querySelector('[data-toast]')?.textContent === '学习准入决定已记录。'`, 'word-audit-reinclude-status');
    const wordHistory = JSON.stringify([['current', '纳入本社经验'], ['superseded', '明确排除']]);
    // An explicit house re-inclusion is a human decision; the standing line must not call it the default.
    const wordDecidedLine = "document.querySelector('.learning-lineage')?.textContent.includes('当前按人工决定纳入本机学习') && !document.querySelector('.learning-lineage')?.textContent.includes('没有人工纳入决定')";
    const wordRestored = await readAudit(renderer, (page) => page.lineage?.decisions.length === 2 && page.reinclude === null, 'word-audit-reincluded');
    requireJourney(wordRestored.lineage.standing === 'house' && JSON.stringify(wordRestored.lineage.decisions.map(([state, , choice]) => [state, choice])) === wordHistory,
      'word-audit-reincluded-history', wordRestored.lineage);
    await assertRenderer(renderer, wordDecidedLine, 'word-audit-reincluded-decided-standing-line');
    await close(); await launch({ pickerPath: wordPath });
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`, 'word-restored-reopen');
    await sidebarNavigate(renderer, SIDEBAR.destination('quality'), 'word-restored-quality-open');
    await clickSelector(renderer, '#quality-tab-audit', 'word-restored-audit-tab');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${wordMaterial} [data-learning-audit-action="open"]`)})`, 'word-restored-audit-row');
    await clickSelector(renderer, `${wordMaterial} [data-learning-audit-action="open"]`, 'word-restored-audit-lineage');
    const wordReopened = await readAudit(renderer, (page) => page.lineage?.key === wordSignal.source.materialKey && page.lineage.decisions.length === 2, 'word-restored-reopened-lineage');
    requireJourney(wordReopened.lineage.standing === 'house' && JSON.stringify(wordReopened.lineage.decisions.map(([state, , choice]) => [state, choice])) === wordHistory,
      'word-restored-history-after-reopen', wordReopened.lineage);
    await assertRenderer(renderer, wordDecidedLine, 'word-restored-decided-standing-line-after-reopen');
    const wordRestoredAfter = await renderer.evaluate(`Promise.all([window.ai7.inspectEditorialLearning({signalOffset:0,itemOffset:0}),window.ai7.inspectLearningLineage({bookId:${JSON.stringify(wordSignal.source.bookId)},materialKey:${JSON.stringify(wordSignal.source.materialKey)}})]).then(([page,lineage])=>({items:JSON.stringify(page.items.map(item=>item.current)),words:page.signals.filter(signal=>signal.kind==='word-tracked-edit').map(signal=>[signal.signalId,signal.currentEligibility]),downstream:lineage.downstream}))`);
    requireJourney(wordRestoredAfter.items === c0BeforeWord.items &&
      JSON.stringify(wordRestoredAfter.words) === JSON.stringify([[wordSignal.signalId, 'house']]) &&
      JSON.stringify(wordRestoredAfter.downstream) === JSON.stringify({ signals: 0, memoryCandidates: 0, activeMemories: 0, tasks: 0 }), 'word-restore-no-new-capture-or-downstream');

    at('launch-reference-preview');
    const launchReferencePath = resolve(runRoot, 'sample1-launch-reference.txt');
    await writeFile(launchReferencePath, await admittedSpanText(ADMITTED_BASELINE_DOCX, { block: 9, from: 0, to: 5 }), 'utf8');
    await close(); await launch({ pickerPath: launchReferencePath });
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true'`, 'launch-reference-ready');
    await sidebarNavigate(renderer, SIDEBAR.destination('knowledge'), 'launch-reference-knowledge');
    // 知识库 opens on its home of class cards; 资料库 is one of them.
    // Each card's 最近 line fills in after the home paints; press 资料库 once the home is ready and its cards stay put.
    await waitFor(renderer, `document.querySelector('.knowledge-base[data-knowledge-tab="home"] [data-knowledge-home-ready="true"] .knowledge-category[data-knowledge-category="library"]')`, 'launch-reference-knowledge-home');
    await pointerClick(renderer, waitFor, '.knowledge-category[data-knowledge-category="library"]', 'launch-reference-library');
    await pointerClick(renderer, waitFor, '[data-library-action="add"]', 'launch-reference-add');
    await waitFor(renderer, `document.querySelector('article.library-material [data-library-action="attribute"]')?.disabled===false`, 'launch-reference-added');
    const launchReferenceId = await renderer.evaluate(`window.ai7.inspectLibraryMaterials().then(page=>page.materials[0].materialId)`);
    // Press the buttons of the item just added, not the first of the kind on the page.
    const launchReferenceItem = `article.library-material[data-material-id="${launchReferenceId}"]`;
    // Its decisions sit inside its 查看资料, which the editor opens first (the page keeps it open across repaints).
    const openLaunchReference = async (name) => {
      if (!(await renderer.evaluate(`document.querySelector(${JSON.stringify(`${launchReferenceItem} > details.knowledge-file-more`)})?.open===true`))) await pointerClick(renderer, waitFor, `${launchReferenceItem} > details.knowledge-file-more > summary`, name);
    };
    await openLaunchReference('launch-reference-more');
    await pointerClick(renderer, waitFor, `${launchReferenceItem} [data-library-action="attribute"]`, 'launch-reference-attribute');
    await pointerClick(renderer, waitFor, '.library-attribution-chooser [data-library-choice="house"]', 'launch-reference-house');
    await pointerClick(renderer, waitFor, '[data-library-action="confirm-attribution"]', 'launch-reference-attributed');
    await openLaunchReference('launch-reference-more-again');
    await pointerClick(renderer, waitFor, `${launchReferenceItem} [data-library-action="eligibility"]`, 'launch-reference-eligibility');
    await pointerClick(renderer, waitFor, '.library-eligibility-chooser [data-library-choice="excluded"]', 'launch-reference-excluded');
    await pointerClick(renderer, waitFor, '[data-library-action="confirm-eligibility"]', 'launch-reference-confirmed');
    await waitFor(renderer, `window.ai7.inspectLibraryMaterial({materialId:${JSON.stringify(launchReferenceId)}}).then(page=>page.index.state==='complete'&&page.reference.state==='available')`, 'launch-reference-indexed', 60_000);
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'launch-reference-books');
    await pointerClick(renderer, waitFor, `button[data-book-id="${thirdId}"]`, 'launch-reference-book');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id="${thirdId}"] [data-testid="manuscript-editor"] > [data-block-id]')`, 'launch-reference-manuscript');
    await sidebarNavigate(renderer, SIDEBAR.section('evaluation'), 'launch-reference-evaluation');
    const initialBar = '[data-task-launch-kind="initial-evaluation"]';
    // The bar opens while its model chooser still loads; when that read lands, the chooser's words and 去设置 move 参考资料与选项
    // along the row in one step, further than half its width. A press measured before that step lands beside it. The editor
    // presses once the bar has finished loading (its start enabled), as every other launch here does.
    await waitFor(renderer, `document.querySelector('${initialBar} [data-task-drawer-control="launch"]')?.disabled===false`, 'launch-reference-launch-ready');
    await pointerClick(renderer, waitFor, `${initialBar} .task-launch-options > summary`, 'launch-reference-options');
    await pointerClick(renderer, waitFor, `${initialBar} [data-evaluation-material="${launchReferenceId}"]`, 'launch-reference-select');
    const initialBeforeReference = await renderer.evaluate(`window.ai7.inspectEvaluation({recordId:null}).then(page=>page.initial.task?.taskIntentId??null)`);
    try {
      for (const [width,height] of [[1280,800],[1008,681]]) {
        await renderer.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
        await pointerClick(renderer, waitFor, `${initialBar} .task-launch-estimate > summary`, `launch-reference-plan-${width}`);
        await waitFor(renderer, `document.querySelector('${initialBar} .task-launch-estimate')?.textContent.includes('sample1')===true`, `launch-reference-plan-current-${width}`);
        await waitFor(renderer, popoverShownInside(`document.querySelector('${initialBar} .task-launch-estimate .task-launch-popover')`), 'launch-reference-plan-reachable');
        await pointerClick(renderer, waitFor, `${initialBar} .task-launch-estimate > summary`, `launch-reference-plan-close-${width}`);
      }
    } finally { await renderer.send('Emulation.clearDeviceMetricsOverride'); }
    requireJourney(await renderer.evaluate(`window.ai7.inspectEvaluation({recordId:null}).then(page=>(page.initial.task?.taskIntentId??null)===${JSON.stringify(initialBeforeReference)})`)===true,'launch-reference-preview-creates-no-task');

    at('person-rule');
    // A rule for the author the editor confirmed earlier (#1935). The second Book is signed by 周一 alone. 审阅偏好 offers the person, says which Books it reaches before it is saved, and
    // withdrawing the Book's link leaves it on the list, in use nowhere.
    const openPreferences = async (name) => {
      await sidebarNavigate(renderer, SIDEBAR.destination('knowledge'), `${name}-knowledge`);
      await pointerClick(renderer, waitFor, '[data-knowledge-category="memory"]', `${name}-preferences`);
      await waitFor(renderer, `document.querySelector('[data-editorial-memory] [data-preference-editor="new"] textarea') && document.querySelector('[data-learning-enabled]')?.disabled === false`, `${name}-ready`);
    };
    const openSecondBook = async (name) => {
      await sidebarNavigate(renderer, SIDEBAR.destination('library'), `${name}-library`);
      await pointerClick(renderer, waitFor, `button[data-book-id="${secondId}"]`, `${name}-book`);
      await waitFor(renderer, `document.querySelector('[data-screen="book-overview"] .book-overview')?.dataset.bookId === ${JSON.stringify(secondId)} && document.querySelector(${JSON.stringify(person)})`, `${name}-overview`);
    };
    await qualityMode(false, 'person-rule-ordinary');
    await openSecondBook('person-rule');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(person)})?.dataset.personState === 'confirmed'`, 'person-rule-confirmed');
    await openPreferences('person-rule');
    const newRule = '[data-preference-editor="new"]', authorRule = '合成规则：这位作者的对白保留口语。';
    const authorChoice = await renderer.evaluate(`Array.from(document.querySelector('${newRule} select[aria-label="适用范围"]').options).find(option=>option.textContent===${JSON.stringify(`作者：周一（《${SECOND.title}》）`)})?.value??null`);
    requireJourney(typeof authorChoice === 'string', 'person-rule-offered');
    await choose(renderer, `${newRule} select[aria-label="适用范围"]`, authorChoice, 'person-rule-scope');
    await waitFor(renderer, `document.querySelector('${newRule} [data-preference-reach]')?.textContent.startsWith(${JSON.stringify(`保存后用于《${SECOND.title}》。`)})`, 'person-rule-reach');
    await enterRule(renderer, assertRenderer, `${newRule} textarea`, authorRule, 'person-rule-words');
    await pointerClick(renderer, waitFor, `${newRule} button[type="submit"]`, 'person-rule-save');
    const authorRow = (words) => `Array.from(document.querySelectorAll('[data-memory-preferences] [data-review-preference]')).some(row=>row.querySelector('p')?.textContent===${JSON.stringify(authorRule)} && row.querySelectorAll('p')[1]?.textContent.includes(${JSON.stringify(words)}))`;
    await waitFor(renderer, authorRow(`作者：周一 · 用于《${SECOND.title}》`), 'person-rule-listed');
    // The next rule is usually for the same author: the choice stays, and the caret is where its words go.
    await waitFor(renderer, `document.querySelector('[data-editorial-memory] [role="status"]')?.textContent === ${JSON.stringify(`已新增并启用，用于《${SECOND.title}》。`)} &&
      document.querySelector('${newRule} select[aria-label="适用范围"]')?.value === ${JSON.stringify(authorChoice)} && document.activeElement === document.querySelector('${newRule} textarea')`, 'person-rule-next');
    await openSecondBook('person-rule-profile');
    await pointerClick(renderer, waitFor, `${person} [data-person-action="profile"]`, 'person-rule-profile');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${person} .person-rules`)})?.textContent === ${JSON.stringify(authorRule)}`, 'person-rule-on-profile');
    await pointerClick(renderer, waitFor, `${person} [data-person-action="withdraw"]`, 'person-rule-withdraw');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(person)})?.dataset.personState === 'withdrawn'`, 'person-rule-withdrawn');
    await openPreferences('person-rule-paused');
    await waitFor(renderer, authorRow('现在没有用在任何书上'), 'person-rule-paused');
    await waitFor(renderer, `!${authorRow('已启用')}`, 'person-rule-not-enabled');

    at('zero-loopback-requests');
    requireJourney(loopback.healthy() && loopback.observedRequests() === 0, 'zero-loopback-requests');

    at('completion-browser-close');
    await close();
    await loopback.close();
    journeyCompleted = true;
  } finally {
    // Only a Journey that finished names its cleanup; one that failed keeps the stage it failed at.
    if (journeyCompleted) at('completion-cleanup');
    finalCleanupRequested = true;
    try { await cancellation.cleanup(); } finally { cancellation.dispose(); }
  }
}

await main().catch((error) => {
  reportJourneyFailure('J-11', location, error);
  if (runnerLifecycleIncomplete) process.stderr.write('', () => process.exit(1));
});
