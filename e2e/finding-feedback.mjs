import { legacy081 } from './editorial-version.mjs';
import { build } from 'esbuild';
import { createRequire, isBuiltin } from 'node:module';
import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { pointerClick } from './dispatch-chooser.mjs';
import { pressEscape, typeInto } from './ordinary-pages.mjs';

/**
 * 审阅卡片的反馈 (#1770 C2; editor-surfaces §4) for J-04, on the overlap Book — whose two paragraphs are the tester's own
 * synthetic words — and J-05's check that a local check's card is as it was.
 *
 * Two kinds of coverage, kept apart:
 *  - REAL: every press goes through the product. A follow-up is answered only on an ordinary-production connection, which a
 *    provider-free Journey never has, so a send here is really refused by the service: the card keeps the words, says the
 *    service's sentence, records nothing and sends nothing again by itself; a second press is a second, deliberate send. Reading
 *    and paging the record, remembering, the stale refusals, the one Apply and the restart are likewise the product's own.
 *  - SEEDED: the history those presses read is written once, into the closed disposable data root, by
 *    `tests/support/finding-dialogue-fixture.ts` through the service's own serializer (see its header for the two tables it
 *    depends on). It seeds no adoption, no remembered target and no learning record, so nothing the stages assert is true
 *    before the press that makes it true. That a real send is answered and recorded is proven at the service layer.
 */
const REFUSED = '原审阅使用的模型目前不可用，请检查模型服务设置。';
const STALE_REFUSED = '原文已变，请重新审阅。';
const QUESTION = '合成追问：这里为什么要这样改？';
const LONG_ANSWER = `合成回复：${'这是一段用于检查换行与滚动的合成文字。'.repeat(24)}`;
/** 26 explanations (more than one page of 25), a 修正 of 原建议, an explanation of it, a 修正 of that 修正, and a send never answered. */
const EXCHANGES = [
  ...Array.from({ length: 26 }, (_unused, index) => ({ question: `合成追问 ${index + 1}`, basedOnRevision: null,
    reply: { kind: 'explanation', answer: index === 0 ? LONG_ANSWER : `合成回复 ${index + 1}` } })),
  { question: '合成修正请求一', basedOnRevision: null, reply: { kind: 'revision', answer: '合成回复：改为更短的写法。', observation: '合成判断：可改为更短的写法。', replacement: '乙' } },
  { question: '合成追问：修正一的依据是什么？', basedOnRevision: 1, reply: { kind: 'explanation', answer: '合成回复：依据同上。' } },
  { question: '合成修正请求二', basedOnRevision: 1, reply: { kind: 'revision', answer: '合成回复：再调整。', observation: '合成判断：也可写成两个字。', replacement: '丁戊' } },
  { question: '合成未答追问', basedOnRevision: 2, reply: { kind: 'unknown' } },
];
const TURNS = EXCHANGES.length;
const TECHNICAL = String.raw`/[0-9a-f]{8}-[0-9a-f]{4}-|[0-9a-f]{16,}|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|ordinary-production|development-ci|developer-live/u`;

export async function loadSeed(codeRoot, runRoot, fixture = 'finding-dialogue-fixture') {
  // The fixture is built outside the checkout as J-04's retained-source fixture is: installed packages keep their own location.
  const helper = resolve(runRoot, `${fixture}.mjs`);
  const dependencyRequire = createRequire(resolve(codeRoot, 'package.json'));
  await build({ entryPoints: [resolve(codeRoot, `tests/support/${fixture}.ts`)], bundle: true, platform: 'node', format: 'esm',
    outfile: helper, logLevel: 'silent',
    plugins: [{ name: 'installed-fixture-packages', setup(builder) {
      builder.onResolve({ filter: /^[\w@]/ }, (args) => {
        if (isBuiltin(args.path) || isAbsolute(args.path)) return;
        return { path: pathToFileURL(dependencyRequire.resolve(args.path)).href, external: true };
      });
    } }],
    banner: { js: "import { createRequire as createFixtureRequire } from 'node:module'; const require = createFixtureRequire(import.meta.url);" } });
  return import(pathToFileURL(helper).href);
}

/** What the card shows, read in the page: shapes, counts and the region's own synthetic words — never a manuscript's. */
const readCard = (card) => `(() => {
  const card = document.querySelector(${JSON.stringify(card)});
  if (!card) return null;
  const one = (name) => card.querySelector('[data-finding-feedback="' + name + '"]');
  const all = (name) => Array.from(card.querySelectorAll('[data-finding-feedback="' + name + '"]'));
  const shown = (node) => node instanceof HTMLElement && node.getClientRects().length > 0;
  const region = one('region'), toggle = one('toggle'), field = one('field'), status = one('status'), list = one('history');
  const active = document.activeElement;
  const where = !(active instanceof HTMLElement) || !card.contains(active) ? 'outside' : active === card ? 'card'
    : active.dataset.findingFeedback ?? active.dataset.reviewAction ?? active.dataset.feedbackKey ?? active.dataset.modelComparison ?? active.tagName;
  return {
    status: card.dataset.status,
    actions: Array.from(card.querySelectorAll('.review-finding-actions > *')).map((node) => node.dataset.reviewAction ?? node.dataset.findingFeedback ?? node.dataset.modelComparison ?? node.className),
    toggle: toggle ? { text: toggle.textContent, expanded: toggle.getAttribute('aria-expanded'), controls: toggle.getAttribute('aria-controls') === region?.id } : null,
    open: shown(region),
    turns: Array.from(card.querySelectorAll('[data-feedback-turn]')).map((node) => node.dataset.outcome),
    chips: Array.from(card.querySelectorAll('[data-feedback-version]')).map((node) => ({ pressed: node.getAttribute('aria-pressed') === 'true', text: node.textContent })),
    compare: card.querySelector('.finding-feedback-compare')?.dataset.feedbackCompare ?? null,
    removed: Array.from(card.querySelectorAll('.finding-feedback-compare del'), (node) => node.textContent).join(''),
    added: Array.from(card.querySelectorAll('.finding-feedback-compare ins'), (node) => node.textContent).join(''),
    apply: shown(one('apply')) ? one('apply').textContent : null,
    composer: shown(card.querySelector('.finding-feedback-composer')),
    field: field?.value ?? null,
    statusText: shown(status) ? status.textContent : '',
    tone: status?.dataset.tone ?? null,
    about: shown(one('about')) ? one('about').textContent : null,
    notes: Array.from(card.querySelectorAll('.finding-feedback-note')).filter(shown).map((node) => node.dataset.findingFeedback),
    noteText: Array.from(card.querySelectorAll('.finding-feedback-note')).filter(shown).map((node) => node.textContent).join('|'),
    remember: all('remember').map((node) => ({ turn: node.closest('[data-feedback-turn]')?.dataset.feedbackTurn ?? null, pressed: node.getAttribute('aria-pressed') === 'true', text: node.textContent })),
    resend: all('resend').length,
    stops: list ? Array.from(list.querySelectorAll('button')).filter((node) => node.tabIndex === 0).length : 0,
    focus: where,
    focusTurn: active instanceof HTMLElement ? active.closest('[data-feedback-turn]')?.dataset.feedbackTurn ?? null : null,
    technical: shown(region) && ${TECHNICAL}.test(region.innerText),
    text: shown(region) ? region.innerText : '',
  };
})()`;

/** The region and the page at the window's own size: nothing wider than the window, the record bounded and scrolling inside the card. */
const readGeometry = (card) => `(() => {
  const card = document.querySelector(${JSON.stringify(card)});
  const region = card.querySelector('[data-finding-feedback="region"]'), list = card.querySelector('[data-finding-feedback="history"]');
  const box = (node) => node.getBoundingClientRect();
  const within = (node, outer) => { const a = box(node), b = box(outer); return a.width > 0 && a.left >= b.left - .5 && a.right <= b.right + .5; };
  const controls = Array.from(region.querySelectorAll('button, textarea')).filter((node) => node.getClientRects().length > 0);
  return {
    width: innerWidth, height: innerHeight,
    pageFits: document.documentElement.scrollWidth <= innerWidth,
    regionInCard: within(region, card),
    regionNotWider: region.scrollWidth <= region.clientWidth + 1,
    controlsInRegion: controls.every((node) => within(node, region)),
    listHeight: list ? list.clientHeight : 0,
    listLimit: Math.min(20 * parseFloat(getComputedStyle(document.documentElement).fontSize), innerHeight * .42),
    listScrolls: list ? list.scrollHeight > list.clientHeight + 1 : false,
    listAtEnd: list ? list.scrollHeight - list.clientHeight - list.scrollTop <= 4 : false,
    listWraps: list ? list.scrollWidth <= list.clientWidth + 1 : false,
    compareColumns: (() => { const sides = Array.from(card.querySelectorAll('.finding-feedback-side')); return sides.length < 2 ? sides.length : Math.abs(box(sides[0]).top - box(sides[1]).top) < 1 ? 2 : 1; })(),
    // The card is the comparison's own container: its inner width decides one column or two.
    cardWidth: card.clientWidth - parseFloat(getComputedStyle(card).paddingLeft) - parseFloat(getComputedStyle(card).paddingRight),
  };
})()`;

/** A control the editor could press where it stands once brought into view: inside the window and on top at its centre. */
const reachable = (selector) => `new Promise((done) => { const node = document.querySelector(${JSON.stringify(selector)});
  if (!(node instanceof HTMLElement)) { done(false); return; }
  node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  requestAnimationFrame(() => requestAnimationFrame(() => { const r = node.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    done(r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && !node.disabled && node.contains(document.elementFromPoint(x, y))); })); })`;

export function findingFeedbackJourney(io, context) {
  const { requireJourney, waitFor, assertRenderer, pressTab } = io;
  const { dataRoot, runRoot, codeRoot, bookId, authoredPassage, textWith } = context;
  const page = () => io.page();
  let finding = null;
  let identity = null;
  let manuscript = null;
  let seeded = null;
  let revisionIds = [];
  const card = () => `article.review-finding[data-finding-id="${finding.findingId}"]`;
  const part = (name) => `${card()} [data-finding-feedback="${name}"]`;
  const turn = (ordinal) => `${card()} [data-feedback-turn="${ordinal}"]`;
  const read = () => page().evaluate(readCard(card()));
  const press = (selector, name) => pointerClick(page(), waitFor, selector, name);
  const inspect = (after = 0) => page().evaluate(`window.ai7.inspectReviewFindingDialogue(${JSON.stringify({ ...identity, ...(after > 0 ? { afterTurnOrdinal: after } : {}) })})`);
  const inspectAll = async () => {
    const turns = [], revisions = [];
    let facts = null;
    for (let after = 0; after !== null;) { facts = await inspect(after); turns.push(...facts.turns); revisions.push(...facts.revisions); after = facts.nextTurnOrdinal; }
    return { ...facts, turns, revisions };
  };
  const blockTextRead = () => `window.ai7.getManuscriptWindowAt(${JSON.stringify({ manuscriptId: manuscript.manuscriptId, branchId: manuscript.branchId,
    target: { kind: 'block', blockId: finding.blockId } })}).then((read) => read.blocks.find((block) => block.blockId === ${JSON.stringify(finding.blockId)})?.text ?? null)`;
  const blockText = () => page().evaluate(blockTextRead());
  /** One key as a keyboard sends it; `text` is what the key types, which is also what presses a focused button. */
  const key = async (name, code, { modifiers = 0, text } = {}) => {
    const event = { key: name, code: name, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, modifiers };
    await page().send('Input.dispatchKeyEvent', text === undefined ? { type: 'rawKeyDown', ...event } : { type: 'keyDown', ...event, text, unmodifiedText: text });
    await page().send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
  };
  const enter = () => key('Enter', 13, { text: '\r' });
  const closeDrawer = async (name) => {
    if (await page().evaluate(`document.querySelector('#task-drawer')?.dataset.taskDrawer==='open'`)) await press('[data-task-drawer-control="close"]', `${name}-close-drawer`);
  };
  /** Counts how often the field entered 已发送，正在等待回复: each is one send, whoever started it. */
  const watchSends = () => page().evaluate(`(() => { const status = document.querySelector(${JSON.stringify(part('status'))}); const seen = window.__c2Sends = { count: 0 };
    let last = status.dataset.tone ?? null;
    window.__c2SendWatch?.disconnect();
    window.__c2SendWatch = new MutationObserver((records) => { for (const [index, record] of records.entries()) {
      const now = index + 1 < records.length ? records[index + 1].oldValue : status.dataset.tone ?? null;
      if (now === 'busy' && last !== 'busy') seen.count += 1;
      last = now;
    } });
    window.__c2SendWatch.observe(status, { attributes: true, attributeFilter: ['data-tone'], attributeOldValue: true }); return true; })()`);
  const sends = () => page().evaluate('window.__c2Sends.count');
  const settle = () => new Promise((done) => setTimeout(done, 1_500));
  const openBookReview = async (name) => {
    await waitFor(page(), `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, `${name}-launch-ready`);
    await assertRenderer(page(), `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(bookId)}]'); if(!(button instanceof HTMLButtonElement))return false; button.click(); return true; })()`, `${name}-open-book`);
    await waitFor(page(), `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(bookId)}]')`, `${name}-book-ready`);
    await io.openReview(page(), `${name}-review`);
    await waitFor(page(), `document.querySelector(${JSON.stringify(card())})`, `${name}-card`);
    await closeDrawer(name);
  };
  const openRegion = async (name) => {
    await press(part('toggle'), `${name}-toggle`);
    await waitFor(page(), `(() => { const card=document.querySelector(${JSON.stringify(card())}); const region=card?.querySelector('[data-finding-feedback="region"]'); return region instanceof HTMLElement && !region.hidden && !card.querySelector('[data-finding-feedback="loading"]'); })()`, `${name}-open`);
  };

  return {
    /** What 换模型试读 (#1937) reads beside the same card. */
    shown: { identity: () => identity, card, blockText },
    /** A second Run of the same one-category review: its finding is pending and has been neither applied nor asked about. */
    async review() {
      await io.openReview(page(), 'feedback-review');
      await closeDrawer('feedback-review');
      const first = (await page().evaluate(`window.ai7.inspectReviewWorkspace()`)).run;
      await press('[data-review-action="new-review"]', 'feedback-review-new');
      await waitFor(page(), `document.querySelector('dialog.review-sheet')?.open===true`, 'feedback-review-sheet');
      await assertRenderer(page(), `(() => { const sheet=document.querySelector('dialog.review-sheet'); for(const value of Array.from(sheet.querySelectorAll('input[name="review-category"]:checked'), input=>input.value))sheet.querySelector('input[name="review-category"][value="'+value+'"]').click(); sheet.querySelector('input[name="review-category"][value="typos-and-usage"]').click(); sheet.querySelector('input[name="review-scope"][value="whole"]').click(); const start=sheet.querySelector('[data-review-action="start"]'); if(!(start instanceof HTMLButtonElement)||start.disabled)return false; start.click(); return true; })()`, 'feedback-review-start');
      await waitFor(page(), `window.ai7.inspectReviewWorkspace().then((workspace) => workspace.run !== null && workspace.run.reviewRunId !== ${JSON.stringify(first.reviewRunId)} && workspace.run.state === 'settled')`, 'feedback-review-settled', 180_000);
      await waitFor(page(), `document.querySelector('dialog.review-sheet')?.open!==true && document.querySelector('.review-workspace-card')?.dataset.reviewState==='settled'`, 'feedback-review-shown', 60_000);
      const workspace = await page().evaluate(`window.ai7.inspectReviewWorkspace()`);
      const run = workspace.run;
      finding = run.findings[0];
      manuscript = workspace.manuscript;
      requireJourney(run.findings.length === 1 && finding.status === 'pending' && finding.output === 'change-suggestion' && finding.markId !== null &&
        finding.markStatus === 'open' && finding.anchorState === 'exact' && finding.replacement !== null && finding.quote === authoredPassage &&
        run.categories.length === 1 && run.categories[0].taskIntentId !== null, 'feedback-review-open-suggestion',
      { findings: run.findings.length, status: finding?.status, markStatus: finding?.markStatus, anchorState: finding?.anchorState });
      identity = { reviewRunId: run.reviewRunId, findingId: finding.findingId };
      const untouched = await inspect();
      requireJourney(untouched.turns.length === 0 && untouched.revisions.length === 0 && untouched.adoption === null && untouched.pending === true &&
        untouched.stale === false && untouched.rememberedTarget === null && untouched.rememberUnavailable === null && untouched.nextTurnOrdinal === null,
      'feedback-review-untouched', { turns: untouched.turns.length, pending: untouched.pending, stale: untouched.stale });
      requireJourney(await blockText() === textWith(authoredPassage), 'feedback-review-authored-text');
      await waitFor(page(), `document.querySelector(${JSON.stringify(card())})`, 'feedback-review-card');
      await closeDrawer('feedback-review-settled');
    },

    /** The entry, its keyboard place, and a send the service really refuses: words kept, nothing recorded, nothing sent again. */
    async refusedSend() {
      const before = await read();
      // Both 保留用法 and 换模型试读 are directly available before 反馈. This card has no remaining overflow actions.
      requireJourney(before.status === 'pending' && before.actions.join() === (legacy081 ? 'go-to-text,accept-apply,reject,toggle,review-more review-card-more' : 'go-to-text,accept-apply,reject,keep-usage,entry,toggle') && before.toggle?.text === '反馈' &&
        before.toggle.expanded === 'false' && before.toggle.controls && !before.open, 'feedback-entry-beside-actions', { actions: before.actions.length, open: before.open });
      // By keyboard: from the card, Tab passes its own actions first, then reaches 反馈.
      await page().evaluate(`document.querySelector(${JSON.stringify(card())}).focus({ preventScroll: true })`);
      const order = [];
      for (let step = 0; step < 6 && order.at(-1) !== 'toggle'; step += 1) { await pressTab(page()); order.push((await read()).focus); }
      requireJourney(order.join() === (legacy081 ? 'go-to-text,accept-apply,reject,toggle' : 'go-to-text,accept-apply,reject,keep-usage,entry,toggle'), 'feedback-entry-tab-order', { steps: order.length });
      await enter();
      await waitFor(page(), `(() => { const card=document.querySelector(${JSON.stringify(card())}); return card?.querySelector('[data-finding-feedback="region"]')?.hidden===false && document.activeElement===card.querySelector('[data-finding-feedback="field"]'); })()`, 'feedback-opens-to-field');
      const opened = await read();
      requireJourney(opened.toggle.expanded === 'true' && opened.turns.length === 0 && opened.chips.length === 0 && opened.apply === null && opened.composer &&
        opened.notes.join() === 'empty' && opened.remember.length === 0 && !opened.technical, 'feedback-empty-region', { notes: opened.notes.length, chips: opened.chips.length });
      requireJourney((await inspect()).turns.length === 0, 'feedback-open-sent-nothing');
      await watchSends();
      await typeInto(page(), waitFor, part('field'), QUESTION, 'feedback-type');
      // Enter is a line of the editor's words; only Ctrl+Enter sends.
      await enter();
      await settle();
      requireJourney(await sends() === 0 && (await read()).field.startsWith(QUESTION), 'feedback-enter-does-not-send');
      await page().evaluate(`(() => { const field=document.querySelector(${JSON.stringify(part('field'))}); field.value=${JSON.stringify(QUESTION)}; field.dispatchEvent(new Event('input',{bubbles:true})); field.focus({preventScroll:true}); })()`);
      await key('Enter', 13, { modifiers: 2 });
      await waitFor(page(), `(() => { const status=document.querySelector(${JSON.stringify(part('status'))}); return status?.dataset.tone==='error' && status.hidden===false; })()`, 'feedback-send-refused');
      await settle();
      const refused = await read();
      requireJourney(refused.statusText === REFUSED && refused.field === QUESTION && refused.turns.length === 0 && refused.composer && refused.focus === 'field' &&
        !refused.technical && await sends() === 1, 'feedback-refusal-keeps-words', { turns: refused.turns.length, sends: await sends() });
      requireJourney((await inspect()).turns.length === 0, 'feedback-refusal-recorded-nothing');
      // The retry is the editor's own press: exactly one more send, refused the same way.
      await press(part('send'), 'feedback-send-again');
      await waitFor(page(), `window.__c2Sends.count===2 && document.querySelector(${JSON.stringify(part('status'))})?.dataset.tone==='error'`, 'feedback-second-send-refused');
      await settle();
      const again = await read();
      requireJourney(await sends() === 2 && again.statusText === REFUSED && again.field === QUESTION && (await inspect()).turns.length === 0, 'feedback-deliberate-retry-only');
      const geometry = await page().evaluate(readGeometry(card()));
      requireJourney(geometry.pageFits && geometry.regionInCard && geometry.regionNotWider && geometry.controlsInRegion, 'feedback-region-fits-window',
        { width: geometry.width, height: geometry.height });
      for (const name of ['go-to-text', 'accept-apply', 'reject']) requireJourney(await page().evaluate(reachable(`${card()} [data-review-action="${name}"]`)), `feedback-card-action-reachable-${name}`);
      requireJourney(await page().evaluate(reachable(part('send'))) && await page().evaluate(reachable(part('toggle'))), 'feedback-own-controls-reachable');
      // Escape gives the page back as it was, and the words wait in the field.
      await page().evaluate(`document.querySelector(${JSON.stringify(part('field'))}).focus({ preventScroll: true })`);
      await pressEscape(page());
      const closed = await read();
      requireJourney(!closed.open && closed.toggle.expanded === 'false' && closed.focus === 'toggle', 'feedback-escape-returns-focus');
      await enter();
      await waitFor(page(), `document.activeElement===document.querySelector(${JSON.stringify(part('field'))})`, 'feedback-reopens-to-field');
      requireJourney((await read()).field === QUESTION, 'feedback-words-kept-across-close');
      requireJourney(await blockText() === textWith(authoredPassage), 'feedback-refusals-left-text');
    },

    /** With the product closed: the history, written once into this Journey's own disposable root. */
    async seed() {
      await io.close();
      // Both as the file system names them, so one root written two ways is still read as inside the other.
      const relation = relative(realpathSync(runRoot), realpathSync(dataRoot));
      requireJourney(relation !== '' && relation !== '..' && !relation.startsWith(`..${sep}`) && !isAbsolute(relation), 'feedback-seed-own-disposable-root');
      const { seedFindingDialogue } = await loadSeed(codeRoot, runRoot);
      try {
        seeded = seedFindingDialogue({ dataRoot, finding: identity, authoredPassage, exchanges: EXCHANGES });
      } catch (error) {
        // The fixture refuses with a code word of its own; only its last word reaches the label.
        const code = /^FINDING_DIALOGUE_SEED_([A-Z_]+)$/u.exec(error instanceof Error ? error.message : '')?.[1];
        requireJourney(false, `feedback-seed-${code === undefined ? 'failed' : code.toLowerCase().replaceAll('_', '-')}`);
      }
      requireJourney(seeded.turns === TURNS && seeded.revisions === 2 && seeded.unknownTurns === 1 && seeded.records === TURNS * 2 - 1, 'feedback-seed-written',
        { turns: seeded.turns, revisions: seeded.revisions, records: seeded.records });
      await context.alsoSeed?.();
      await io.launch();
      await openBookReview('feedback-seeded');
    },

    /** The record read through the product a page at a time; a long one bounded and scrolling inside the card; compare and return. */
    async history() {
      const firstPage = await inspect();
      requireJourney(firstPage.turns.length === 25 && firstPage.nextTurnOrdinal === 25 && firstPage.revisions.length === 0, 'feedback-history-is-paged', { turns: firstPage.turns.length });
      const record = await inspectAll();
      revisionIds = record.revisions.map((revision) => revision.revisionId);
      requireJourney(record.turns.length === TURNS && revisionIds.length === 2 && record.adoption === null && record.pending && !record.stale && record.rememberedTarget === null,
        'feedback-history-record', { turns: record.turns.length, revisions: revisionIds.length });
      await openRegion('feedback-history');
      await waitFor(page(), `document.querySelectorAll(${JSON.stringify(`${card()} [data-feedback-turn]`)}).length===${TURNS}`, 'feedback-history-every-page-shown');
      const shown = await read();
      requireJourney(shown.turns.join() === record.turns.map((entry) => entry.outcome).join() && shown.turns.filter((outcome) => outcome === 'outcome-unknown').length === 1 &&
        shown.resend === 1 && shown.remember.length === TURNS - 1 && shown.remember.every((control) => !control.pressed) && shown.stops === 1, 'feedback-history-shape',
      { turns: shown.turns.length, resend: shown.resend, remember: shown.remember.length, stops: shown.stops });
      // Two 修正 beside 原建议; the newest is the one in view, compared mark by mark, and nothing is applied by reading.
      requireJourney(shown.chips.map((chip) => chip.text).join() === '原建议,修正 1,修正 2 · 当前' && shown.chips.map((chip) => chip.pressed).join() === 'false,false,true' &&
        shown.compare === 'revision' && shown.removed.includes('丙') && shown.added.includes('丁戊') && shown.apply === '接受并应用修正 2' && shown.about === '针对：修正 2' &&
        shown.composer && shown.field === '' && shown.notes.length === 0, 'feedback-history-versions', { chips: shown.chips.length, compare: shown.compare });
      requireJourney(!shown.technical && !shown.text.includes(seeded.binding.route) && !shown.text.includes(seeded.binding.model), 'feedback-history-no-technical-words');
      const geometry = await page().evaluate(readGeometry(card()));
      requireJourney(geometry.pageFits && geometry.regionInCard && geometry.regionNotWider && geometry.controlsInRegion && geometry.listWraps, 'feedback-history-fits-window',
        { width: geometry.width, height: geometry.height });
      requireJourney(geometry.listScrolls && geometry.listHeight <= geometry.listLimit + 2 && geometry.listAtEnd, 'feedback-history-bounded',
        { height: Math.round(geometry.listHeight), limit: Math.round(geometry.listLimit) });
      requireJourney(geometry.compareColumns === (geometry.cardWidth > 720 ? 2 : 1), 'feedback-compare-columns', { columns: geometry.compareColumns, card: Math.round(geometry.cardWidth) });
      for (const name of ['go-to-text', 'accept-apply', 'reject']) requireJourney(await page().evaluate(reachable(`${card()} [data-review-action="${name}"]`)), `feedback-long-record-action-reachable-${name}`);
      for (const name of ['apply', 'send', 'close']) requireJourney(await page().evaluate(reachable(part(name))), `feedback-long-record-control-reachable-${name}`);
      // The wheel over the record scrolls the record, to its first entry.
      const wheel = await page().evaluate(`(() => { const list=document.querySelector(${JSON.stringify(part('history'))}); list.scrollIntoView({block:'center',behavior:'instant'}); const r=list.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: list.scrollTop }; })()`);
      for (let move = 0; move < 40 && await page().evaluate(`document.querySelector(${JSON.stringify(part('history'))}).scrollTop`) > 0; move += 1) {
        await page().send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(wheel.x), y: Math.round(wheel.y), deltaX: 0, deltaY: -1_200 });
        await new Promise((done) => setTimeout(done, 80));
      }
      await waitFor(page(), `(() => { const list=document.querySelector(${JSON.stringify(part('history'))}), first=list.querySelector('[data-feedback-turn="1"]'); const a=list.getBoundingClientRect(), b=first.getBoundingClientRect(); return list.scrollTop===0 && b.top>=a.top-1 && b.top<a.bottom; })()`, 'feedback-history-wheel-to-first');
      requireJourney(wheel.top > 0 && await page().evaluate(`document.querySelector(${JSON.stringify(`${turn(1)} .finding-feedback-answer`)}).scrollWidth <= document.querySelector(${JSON.stringify(part('history'))}).clientWidth`), 'feedback-long-answer-wraps');
      // By keyboard the record is one stop: Tab from 接受并应用 lands on its newest entry, ↑ moves within it, Tab leaves for the field.
      await page().evaluate(`document.querySelector(${JSON.stringify(part('apply'))}).focus({ preventScroll: true })`);
      await pressTab(page());
      const inRecord = await read();
      requireJourney(inRecord.focus === 'resend' && inRecord.focusTurn === String(TURNS), 'feedback-record-one-tab-stop', { turn: inRecord.focusTurn });
      await key('ArrowUp', 38);
      const moved = await read();
      requireJourney(moved.focus === 'remember' && moved.focusTurn === String(TURNS - 1) && moved.stops === 1, 'feedback-record-arrow-moves', { turn: moved.focusTurn });
      await pressTab(page());
      requireJourney((await read()).focus === 'field', 'feedback-record-tab-leaves-to-field');
      // 退回: an earlier version in view again — the question and the Apply are then about it — and back.
      await press(`${card()} [data-feedback-version="${revisionIds[0]}"]`, 'feedback-return-revision-one');
      const returned = await read();
      requireJourney(returned.chips.map((chip) => chip.pressed).join() === 'false,true,false' && returned.apply === '接受并应用修正 1' && returned.about === '针对：修正 1' &&
        returned.added.includes('乙') && !returned.added.includes('丁戊') && returned.focus === `version:${revisionIds[0]}`, 'feedback-return-to-revision-one');
      await press(`${card()} [data-feedback-version="original"]`, 'feedback-return-original');
      const original = await read();
      requireJourney(original.chips.map((chip) => chip.pressed).join() === 'true,false,false' && original.compare === 'original' && original.apply === '接受并应用原建议' &&
        original.about === '针对：原建议' && original.removed === '' && original.added === '', 'feedback-return-to-original');
      await press(`${card()} [data-feedback-version="${revisionIds[1]}"]`, 'feedback-return-latest');
      requireJourney((await read()).apply === '接受并应用修正 2', 'feedback-back-to-latest');
      requireJourney(await blockText() === textWith(authoredPassage) && (await inspect()).adoption === null, 'feedback-reading-applied-nothing');
      // The send never answered: said plainly, resent only by this press — which the service refuses as before, recording nothing.
      await watchSends();
      await settle();
      requireJourney(await sends() === 0 && (await read()).text.includes('这次发送的结果不确定，可能没有收到回复。不会自动重发。'), 'feedback-unknown-not-resent');
      await press(part('resend'), 'feedback-unknown-resend');
      await waitFor(page(), `window.__c2Sends.count===1 && document.querySelector(${JSON.stringify(part('status'))})?.dataset.tone==='error'`, 'feedback-unknown-resend-refused');
      await settle();
      const resent = await read();
      requireJourney(await sends() === 1 && resent.statusText === REFUSED && resent.turns.length === TURNS && resent.resend === 1 && (await inspectAll()).turns.length === TURNS,
        'feedback-unknown-resend-once', { turns: resent.turns.length });
    },

    /** 记为长期偏好 names the exact 修正 or reply pressed; pressed again it says the same and records nothing more. */
    async remember() {
      const learned = () => {
        const db = new DatabaseSync(resolve(dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
        try {
          const keys = db.prepare(`SELECT event_key FROM learning_material_events WHERE kind='review-finding'
            AND json_extract(canonical_json, '$.identity.reviewRunId')=? AND json_extract(canonical_json, '$.identity.findingId')=?`).all(identity.reviewRunId, identity.findingId);
          return { events: keys.length, versions: keys.length === 0 ? 0 : Number(db.prepare('SELECT count(*) n FROM learning_material_event_versions WHERE event_key=?').get(keys[0].event_key).n) };
        } finally { db.close(); }
      };
      const none = learned();
      requireJourney(none.events === 0 && (await inspect()).rememberedTarget === null, 'feedback-nothing-remembered-before', none);
      const revisionTurn = TURNS - 1, replyTurn = TURNS - 2;
      const pressRemember = async (ordinal, name) => {
        await press(`${turn(ordinal)} [data-finding-feedback="remember"]`, name);
        await waitFor(page(), `document.querySelector(${JSON.stringify(`${turn(ordinal)} [data-finding-feedback="remember"]`)})?.getAttribute('aria-pressed')==='true'`, `${name}-shown`);
        await settle();
      };
      await pressRemember(revisionTurn, 'feedback-remember-revision');
      const one = await read();
      const target = (await inspect()).rememberedTarget;
      const first = learned();
      requireJourney(target?.kind === 'revision' && target.revisionId === revisionIds[1] && one.remember.filter((control) => control.pressed).map((control) => control.turn).join() === String(revisionTurn) &&
        one.remember.find((control) => control.pressed).text === '已记为长期偏好' && one.focus === 'remember' && one.focusTurn === String(revisionTurn) && first.events === 1 && first.versions === 1,
      'feedback-remembers-exact-revision', { ...first, pressed: one.remember.filter((control) => control.pressed).length });
      await pressRemember(revisionTurn, 'feedback-remember-again');
      const repeat = learned();
      const sameTarget = (await inspect()).rememberedTarget;
      requireJourney(repeat.events === 1 && repeat.versions === first.versions && sameTarget?.revisionId === revisionIds[1] &&
        (await read()).remember.filter((control) => control.pressed).length === 1, 'feedback-remember-repeat-records-nothing', repeat);
      // A plain reply instead names its own turn; one feedback is remembered at a time.
      await pressRemember(replyTurn, 'feedback-remember-reply');
      const record = await inspectAll();
      const replied = await read();
      requireJourney(record.rememberedTarget?.kind === 'turn' && record.rememberedTarget.turnId === record.turns[replyTurn - 1].turnId &&
        replied.remember.filter((control) => control.pressed).map((control) => control.turn).join() === String(replyTurn) && learned().events === 1 &&
        learned().versions === first.versions + 1, 'feedback-remembers-exact-reply', learned());
      requireJourney(replied.composer && replied.apply !== null && replied.turns.length === TURNS && await blockText() === textWith(authoredPassage), 'feedback-remember-changes-nothing-else');
    },

    /** Closed and started again: the record, its versions and what was remembered are all there; nothing was sent meanwhile. */
    async restart() {
      const before = await inspectAll();
      await io.close();
      await io.launch();
      await openBookReview('feedback-restart');
      const closed = await read();
      requireJourney(!closed.open && closed.toggle.text === '反馈' && closed.status === 'pending', 'feedback-restart-opens-nothing');
      const after = await inspectAll();
      requireJourney(JSON.stringify(after.turns.map((entry) => [entry.turnId, entry.outcome])) === JSON.stringify(before.turns.map((entry) => [entry.turnId, entry.outcome])) &&
        JSON.stringify(after.revisions) === JSON.stringify(before.revisions) && JSON.stringify(after.rememberedTarget) === JSON.stringify(before.rememberedTarget) &&
        after.adoption === null && after.pending && !after.stale, 'feedback-restart-record-kept', { turns: after.turns.length });
      await openRegion('feedback-restart');
      await waitFor(page(), `document.querySelectorAll(${JSON.stringify(`${card()} [data-feedback-turn]`)}).length===${TURNS}`, 'feedback-restart-record-shown');
      const shown = await read();
      requireJourney(shown.chips.map((chip) => chip.pressed).join() === 'false,false,true' && shown.remember.filter((control) => control.pressed).map((control) => control.turn).join() === String(TURNS - 2) &&
        shown.field === '' && shown.resend === 1 && shown.focus === 'field', 'feedback-restart-card', { chips: shown.chips.length });
    },

    /** The region in the light and the dark theme: each colour is the theme's own variable, and the words stay readable. */
    async themes() {
      const saved = (await page().evaluate(`window.ai7.getPreferences()`)).values['appearance.theme'] ?? 'system';
      // Each colour drawn is compared with the theme's own variable as the page resolves it, whatever notation the theme writes it in.
      const measure = `(() => {
        const card = document.querySelector(${JSON.stringify(card())}), region = card.querySelector('[data-finding-feedback="region"]');
        const probe = document.createElement('span'); probe.hidden = true; region.append(probe);
        const variable = (name) => { probe.style.color = 'var(' + name + ')'; return getComputedStyle(probe).color; };
        const rgb = (value) => (value.match(/[\\d.]+/g) ?? []).slice(0, 3).map(Number);
        const luminance = (value) => rgb(value).map((n) => { const s = n / 255; return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4; }).reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0);
        const contrast = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
        const style = (selector) => getComputedStyle(card.querySelector(selector));
        const box = getComputedStyle(region), entry = style('.finding-feedback-turn'), answer = style('.finding-feedback-answer'),
          removed = style('.finding-feedback-compare del'), added = style('.finding-feedback-compare ins'), chip = style('[data-feedback-version][aria-pressed="true"]'),
          field = style('[data-finding-feedback="field"]'), unknown = style('.finding-feedback-unknown'), quiet = style('.finding-feedback-about');
        const pairs = [[answer.color, entry.backgroundColor], [removed.color, removed.backgroundColor], [added.color, added.backgroundColor], [chip.color, chip.backgroundColor],
          [field.color, field.backgroundColor], [unknown.color, entry.backgroundColor], [quiet.color, entry.backgroundColor], [box.color, box.backgroundColor]];
        const facts = { theme: document.documentElement.dataset.theme,
          fromVariables: box.backgroundColor === variable('--surface-subdued') && entry.backgroundColor === variable('--surface') &&
            removed.color === variable('--status-blocked') && removed.backgroundColor === variable('--status-blocked-surface') && added.color === variable('--status-good') &&
            added.backgroundColor === variable('--status-good-surface') && chip.backgroundColor === variable('--selection') && chip.color === variable('--selection-text') &&
            unknown.color === variable('--status-attention') && quiet.color === variable('--text-subdued') && field.backgroundColor === variable('--surface') && field.color === variable('--text'),
          lowest: Math.min(...pairs.map(([a, b]) => contrast(a, b))),
          marked: removed.textDecorationLine.includes('line-through') && added.textDecorationLine.includes('underline'),
          surface: variable('--surface-subdued') };
        probe.remove();
        return facts;
      })()`;
      const seen = [];
      try {
        for (const theme of ['light', 'dark']) {
          await page().evaluate(`window.ai7.savePreference({ key: 'appearance.theme', value: ${JSON.stringify(theme)} })`);
          await waitFor(page(), `document.documentElement.dataset.theme===${JSON.stringify(theme)}`, `feedback-theme-${theme}-applied`);
          // A colour may ease from one theme to the other: it is read once it rests on the theme's own.
          await waitFor(page(), `${measure}.fromVariables`, `feedback-theme-${theme}-own-variables`);
          const facts = await page().evaluate(measure);
          requireJourney(facts.theme === theme && facts.fromVariables && facts.marked && facts.lowest >= 4.5, `feedback-theme-${theme}-readable`, { lowest: Math.round(facts.lowest * 100) / 100 });
          const state = await read();
          requireJourney(state.open && state.turns.length === TURNS && state.focus === 'field', `feedback-theme-${theme}-keeps-region`);
          seen.push(facts.surface);
        }
        requireJourney(seen[0] !== seen[1], 'feedback-themes-differ');
      } finally {
        await page().evaluate(`window.ai7.savePreference({ key: 'appearance.theme', value: ${JSON.stringify(saved)} })`);
      }
      await waitFor(page(), `window.ai7.getPreferences().then((preferences) => preferences.values['appearance.theme'] === ${JSON.stringify(saved)})`, 'feedback-theme-restored');
    },

    /** The text changes under an open region: the Apply and the send it still shows are refused, and the manuscript is left alone. */
    async stale() {
      const edit = (from, to, insertText) => page().evaluate(`(async () => { const work=${JSON.stringify(manuscript)}, blockId=${JSON.stringify(finding.blockId)};
        const window_=await window.ai7.getManuscriptWindowAt({manuscriptId:work.manuscriptId,branchId:work.branchId,target:{kind:'block',blockId}});
        const block=window_.blocks.find((entry)=>entry.blockId===blockId);
        await window.ai7.flushJournalEdit({clientEditId:crypto.randomUUID(),manuscriptId:work.manuscriptId,branchId:work.branchId,baseRevisionId:window_.revisionId,windowStartBlockId:window_.blocks[0].blockId,
          expectedJournalSequence:window_.journalSequence,blockId,baseBlockDigest:block.digest,fromGrapheme:${from},toGrapheme:${to},insertText:${JSON.stringify(insertText)}});
        return true; })()`);
      const length = Array.from(new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(textWith(authoredPassage))).length;
      const reopen = async (name) => {
        await press(part('close'), `${name}-close`);
        await openRegion(name);
        await waitFor(page(), `document.querySelector(${JSON.stringify(part('apply'))})!==null`, `${name}-apply-offered`);
      };
      await press(`${card()} [data-feedback-version="${revisionIds[0]}"]`, 'feedback-stale-choose-revision');
      requireJourney((await read()).apply === '接受并应用修正 1', 'feedback-stale-apply-offered');
      // The tester's own synthetic edit, after the finding's words; the open region has not read it yet and still offers both.
      await edit(length, length, '合');
      requireJourney((await inspect()).stale === true && await blockText() === `${textWith(authoredPassage)}合`, 'feedback-stale-in-record');
      const offered = await read();
      requireJourney(offered.composer && offered.apply !== null && !offered.notes.includes('stale'), 'feedback-stale-not-yet-read');
      // A send from it is really made, refused by the service, kept as the editor's words and recorded nowhere.
      await watchSends();
      await typeInto(page(), waitFor, part('field'), QUESTION, 'feedback-stale-type');
      await press(part('send'), 'feedback-stale-send');
      await waitFor(page(), `document.querySelector(${JSON.stringify(part('stale'))})!==null`, 'feedback-stale-send-said');
      await settle();
      const unsent = await read();
      requireJourney(await sends() === 1 && unsent.notes.includes('stale') && unsent.noteText.includes(STALE_REFUSED) && !unsent.composer && unsent.apply === null &&
        unsent.resend === 0 && unsent.turns.length === TURNS && unsent.focus !== 'outside' && (await inspectAll()).turns.length === TURNS, 'feedback-stale-send-refused',
      { sends: await sends(), turns: unsent.turns.length });
      // The edit undone exactly, the finding is current again, and the words wait where they were typed.
      await edit(length, length + 1, '');
      requireJourney((await inspect()).stale === false && await blockText() === textWith(authoredPassage), 'feedback-current-in-record');
      await reopen('feedback-current');
      const kept = await read();
      requireJourney(kept.composer && kept.field === QUESTION && kept.apply === '接受并应用修正 1' && !kept.notes.includes('stale') && kept.statusText === '', 'feedback-current-keeps-words');
      // Changed again: the Apply the region still shows is refused, and nothing is written.
      await edit(length, length, '合');
      await press(part('apply'), 'feedback-stale-apply');
      await waitFor(page(), `document.querySelector(${JSON.stringify(part('stale'))})!==null`, 'feedback-stale-apply-said');
      await settle();
      const refused = await read();
      const record = await inspect();
      requireJourney(refused.status === 'pending' && refused.apply === null && !refused.composer && refused.notes.includes('stale') &&
        refused.noteText.includes('原文已变，无法应用。') && record.adoption === null && record.stale === true && await blockText() === `${textWith(authoredPassage)}合`,
      'feedback-stale-apply-refused', { notes: refused.notes.length });
      // Asked directly, the service refuses the send and the other Apply too, and leaves the record as it was.
      const direct = await page().evaluate(`(async () => { const id=${JSON.stringify(identity)}; const said=[];
        for (const call of [() => window.ai7.followUpReviewFinding({ ...id, clientCommandId: crypto.randomUUID(), question: ${JSON.stringify(QUESTION)}, basedOnRevisionId: null }),
          () => window.ai7.adoptReviewFindingRevision({ ...id, clientCommandId: crypto.randomUUID(), revisionId: null })]) {
          try { await call(); said.push('accepted'); } catch (error) { said.push(error?.message === ${JSON.stringify(STALE_REFUSED)} ? 'stale' : 'other'); } }
        return said.join(); })()`);
      requireJourney(direct === 'stale,stale' && (await inspectAll()).turns.length === TURNS, 'feedback-stale-service-refuses');
      await edit(length, length + 1, '');
      requireJourney((await inspect()).stale === false && await blockText() === textWith(authoredPassage), 'feedback-current-again-in-record');
      await reopen('feedback-current-again');
      const current = await read();
      requireJourney(current.composer && current.resend === 1 && !current.notes.includes('stale') && current.turns.length === TURNS, 'feedback-current-again');
    },

    /** One explicit Apply of the version in view writes exactly that version; no other can follow it. */
    async apply() {
      await press(`${card()} [data-feedback-version="${revisionIds[0]}"]`, 'feedback-apply-choose-revision');
      requireJourney((await read()).apply === '接受并应用修正 1' && await blockText() === textWith(authoredPassage) && (await inspect()).adoption === null, 'feedback-apply-not-yet');
      await press(part('apply'), 'feedback-apply-press');
      await waitFor(page(), `document.querySelector(${JSON.stringify(card())})?.dataset.status==='handled'`, 'feedback-applied-card-handled');
      await waitFor(page(), `document.querySelector(${JSON.stringify(part('adopted'))})!==null`, 'feedback-applied-said');
      await settle();
      const applied = await read();
      const record = await inspect();
      requireJourney(await blockText() === textWith('乙'), 'feedback-applied-exactly-that-version');
      requireJourney(record.adoption?.revisionId === revisionIds[0] && record.pending === false && applied.apply === null && !applied.composer && applied.resend === 0 &&
        applied.toggle.text === '反馈记录' && applied.noteText.includes('已采纳修正 1') && applied.chips.map((chip) => chip.text).join() === '原建议,修正 1 · 已采纳,修正 2' &&
        applied.turns.length === TURNS && !applied.technical, 'feedback-applied-once', { chips: applied.chips.length });
      // Any other version, asked of the service directly, is refused and changes nothing.
      const others = await page().evaluate(`(async () => { const id=${JSON.stringify(identity)}; const said=[];
        for (const revisionId of ${JSON.stringify([revisionIds[1], null])}) {
          try { await window.ai7.adoptReviewFindingRevision({ ...id, clientCommandId: crypto.randomUUID(), revisionId }); said.push('accepted'); } catch { said.push('refused'); } }
        try { await window.ai7.followUpReviewFinding({ ...id, clientCommandId: crypto.randomUUID(), question: ${JSON.stringify(QUESTION)}, basedOnRevisionId: null }); said.push('accepted'); } catch { said.push('refused'); }
        return said.join(); })()`);
      const after = await inspectAll();
      requireJourney(others === 'refused,refused,refused' && after.adoption?.revisionId === revisionIds[0] && after.turns.length === TURNS && await blockText() === textWith('乙'),
        'feedback-no-second-adoption');
      // The other versions stay readable beside the adopted one.
      await press(`${card()} [data-feedback-version="${revisionIds[1]}"]`, 'feedback-applied-read-other');
      const reading = await read();
      requireJourney(reading.chips.map((chip) => chip.pressed).join() === 'false,false,true' && reading.apply === null && reading.added.includes('丁戊'), 'feedback-applied-others-readable');
      await press(part('close'), 'feedback-applied-close');
      requireJourney(!(await read()).open, 'feedback-applied-closed');
    },

    /**
     * The adopted 修正 undone for real, by 撤销本次修改 on the manuscript. Its adoption stands, so the service marks the passage
     * (#1770 C1c) and nothing that would apply 原建议 is offered: on the mark's card, in its menu, on the review card, by its A
     * key, in the category's batch or in 反馈. Rejecting, the record and the way back to the text stay.
     */
    async undone() {
      const BLOCKED = '这处文字采纳过一个修正，原建议不能再应用。';
      const markCard = `.editorial-mark-card[data-mark-card="${finding.markId}"]`;
      const markWords = `[data-testid="manuscript-editor"] [data-mark-id="${finding.markId}"]`;
      const facts = () => page().evaluate(`(async () => { const work=${JSON.stringify(manuscript)}, id=${JSON.stringify(identity)}, markId=${JSON.stringify(finding.markId)}, blockId=${JSON.stringify(finding.blockId)};
        const run=(await window.ai7.inspectReviewWorkspace({ reviewRunId: id.reviewRunId })).run;
        const found=run?.reviewRunId===id.reviewRunId ? run.findings.find((entry)=>entry.findingId===id.findingId) : null;
        const card=await window.ai7.getEditorialMarkCard({manuscriptId:work.manuscriptId,branchId:work.branchId,markId});
        const anchor=(await window.ai7.getManuscriptWindowAt({manuscriptId:work.manuscriptId,branchId:work.branchId,target:{kind:'block',blockId}})).marks.find((mark)=>mark.markId===markId);
        return { status: found?.status ?? null, held: [found, card, anchor].map((entry)=>entry?.originalApplyBlockedByRevision===true).join() }; })()`);
      // While the 修正 stands applied there is nothing to apply, and nothing is marked.
      const standing = await facts();
      requireJourney(standing.status === 'handled' && standing.held === 'false,false,false' && await blockText() === textWith('乙'), 'feedback-undone-not-before', standing);
      // The real undo: the handled card leads to its place, and 撤销本次修改 on the mark's card writes the original back.
      await io.action(page(), `${card()} [data-review-action="go-to-text"]`, 'feedback-undone-go-to-text');
      await waitFor(page(), `document.querySelector(${JSON.stringify(`${markCard} [data-mark-action="reverse-revision"]`)})?.disabled===false`, 'feedback-undone-reversal-available');
      await io.action(page(), `${markCard} [data-mark-action="reverse-revision"]`, 'feedback-undone-reversal-press');
      await waitFor(page(), `${blockTextRead()}.then((text) => text === ${JSON.stringify(textWith(authoredPassage))})`, 'feedback-undone-original-back');
      await waitFor(page(), `document.querySelector(${JSON.stringify(`${markCard} [data-mark-state]`)})?.textContent==='待处理' && document.querySelector(${JSON.stringify(markWords)})?.dataset.markStatus==='open'`, 'feedback-undone-renderer-settled');
      // The service's own fact, on the finding, the mark's card and its place in the window; the one adoption and the record stand.
      const undone = await facts();
      const record = await inspectAll();
      requireJourney(undone.status === 'pending' && undone.held === 'true,true,true' && record.adoption?.revisionId === revisionIds[0] && record.pending === false &&
        record.turns.length === TURNS && record.revisions.length === revisionIds.length, 'feedback-undone-fact-in-record', { ...undone, turns: record.turns.length });
      // The mark's card: every Apply it draws is unavailable and says why; the decision that needs no Apply stays.
      await waitFor(page(), `Array.from(document.querySelectorAll(${JSON.stringify(`${markCard} [data-mark-action]`)})).some((control) => ['accept-and-apply','apply-recorded'].includes(control.dataset.markAction))`, 'feedback-undone-mark-card-drawn');
      const rail = await page().evaluate(`(() => { const card=document.querySelector(${JSON.stringify(markCard)});
        const state=(action)=>{ const control=card.querySelector('[data-mark-action="'+action+'"]'); return control instanceof HTMLButtonElement ? { disabled: control.disabled, why: document.getElementById(control.getAttribute('aria-describedby') ?? '')?.textContent ?? null } : null; };
        const applies=['accept-and-apply','accept-with-edit','apply-recorded'].map(state).filter((entry)=>entry!==null);
        const pane=card.closest('[data-comment-card]');
        return { applies: applies.length, held: applies.filter((entry)=>entry.disabled && entry.why===${JSON.stringify(BLOCKED)}).length, reject: state('reject')?.disabled ?? state('withdraw')?.disabled ?? null, pane: pane instanceof HTMLElement && pane.getClientRects().length > 0 }; })()`);
      requireJourney(rail.applies > 0 && rail.held === rail.applies && rail.reject === false, 'feedback-undone-mark-card-says-why', rail);
      // Where the card stands in the 批注栏, its A key presses that same unavailable button and writes nothing.
      if (rail.pane) {
        // The key is sent only with the card itself holding focus, never into the text.
        requireJourney(await page().evaluate(`(() => { const pane=document.querySelector(${JSON.stringify(markCard)}).closest('[data-comment-card]'); pane.focus({ preventScroll: true }); return document.activeElement===pane; })()`),
          'feedback-undone-mark-card-focused');
        await key('a', 65, { text: 'a' });
        await settle();
        requireJourney((await facts()).status === 'pending' && await blockText() === textWith(authoredPassage), 'feedback-undone-mark-card-key-writes-nothing');
      }
      // The mark's menu reads the mark's place in the window alone: a real left press puts the caret in the words, a real right press
      // opens it. Each press goes where the words are when it is made: where there is no 批注栏 the left press opens the card under the
      // paragraph, and showing that card may scroll the text.
      const WORDS_AT = `(() => { const node=document.querySelector(${JSON.stringify(markWords)}); const rect=node?.getClientRects()[0]; if(!rect) return null;
        const x=rect.left+Math.min(rect.width/2,8), y=rect.top+rect.height/2; return x>=0 && y>=0 && x<=innerWidth && y<=innerHeight && node.contains(document.elementFromPoint(x,y)) ? { x, y } : null; })()`;
      const hitsWords = (at) => `(() => { const node=document.querySelector(${JSON.stringify(markWords)}), hit=document.elementFromPoint(${at.x},${at.y}); return !!node && !!hit && node.contains(hit); })()`;
      /**
       * The pointer moved onto the mark's words, ready to press. The same wait as `pointerClick`: the point and its hit test are the
       * same on two consecutive frames before the pointer moves there, and are checked again once it has, before the press.
       */
      const pointAtWords = async (name) => {
        await page().evaluate(`document.querySelector(${JSON.stringify(markWords)})?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })`);
        await waitFor(page(), `new Promise((resolve)=>requestAnimationFrame(()=>{const before=${WORDS_AT};requestAnimationFrame(()=>{const after=${WORDS_AT};resolve(before!==null&&after!==null&&before.x===after.x&&before.y===after.y);});}))`, `${name}-stable`);
        const at = await page().evaluate(WORDS_AT);
        requireJourney(at !== null, name);
        await page().send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at, button: 'none', buttons: 0 });
        const held = await page().evaluate(`new Promise((resolve)=>requestAnimationFrame(()=>{const now=${WORDS_AT};resolve(${hitsWords(at)}&&now!==null&&now.x===${at.x}&&now.y===${at.y});}))`);
        requireJourney(held === true, `${name}-held`);
        return at;
      };
      const wordsMiddle = () => page().evaluate(`(() => { const rect=document.querySelector(${JSON.stringify(markWords)})?.getClientRects()[0]; return rect ? rect.top+rect.height/2 : null; })()`);
      await pressEscape(page());
      const point = await pointAtWords('feedback-undone-mark-under-pointer');
      await page().send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 });
      await page().send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1 });
      await settle();
      const floated = await page().evaluate(`document.querySelector('.editorial-mark-layer [data-mark-card]')!==null`);
      await pressEscape(page());
      // Geometry only, read before the words are centred again: whether a card floated between the presses, how far the words stand
      // from the first press, and whether that first point still lies on them.
      const middle = await wordsMiddle();
      console.log(`FEEDBACK_MARK_WORDS/${JSON.stringify({ window: await page().evaluate('[innerWidth, innerHeight]'), pane: rail.pane, floated,
        movedBy: middle === null ? null : Math.round(middle - point.y), firstPointOnWords: await page().evaluate(hitsWords(point)) })}`);
      const again = await pointAtWords('feedback-undone-mark-under-pointer-again');
      await page().send('Input.dispatchMouseEvent', { type: 'mousePressed', ...again, button: 'right', buttons: 2, clickCount: 1 });
      await page().send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...again, button: 'right', buttons: 0, clickCount: 1 });
      await waitFor(page(), `document.querySelector('.editorial-mark-menu-layer [data-mark-menu]')!==null`, 'feedback-undone-menu-open');
      const opened = await page().evaluate(`document.querySelector('.editorial-mark-menu-layer [data-mark-menu]')?.dataset.markMenu ?? null`);
      requireJourney(opened === 'mark', 'feedback-undone-mark-menu', { menu: opened });
      const menu = await page().evaluate(`(() => { const item=(action)=>document.querySelector('.editorial-mark-menu-layer [data-mark-menu] [data-mark-action="'+action+'"]'); const apply=item('accept-and-apply');
        return { apply: apply instanceof HTMLButtonElement ? apply.disabled : null, why: apply?.querySelector('small')?.textContent ?? null, openCard: item('open-card')?.disabled ?? null }; })()`);
      requireJourney(menu.apply === true && menu.why === BLOCKED && menu.openCard === false, 'feedback-undone-mark-menu-says-why', { apply: menu.apply, openCard: menu.openCard });
      await pressEscape(page());
      await waitFor(page(), `document.querySelector('.editorial-mark-menu-layer [data-mark-menu]')===null`, 'feedback-undone-mark-menu-closed');
      requireJourney(await blockText() === textWith(authoredPassage), 'feedback-undone-manuscript-unwritten');
      // The review card: pending again, 接受并应用 unavailable with the reason, and the rest of the card as it was.
      await io.openReview(page(), 'feedback-undone-review');
      await waitFor(page(), `document.querySelector(${JSON.stringify(card())})?.dataset.status==='pending'`, 'feedback-undone-card-pending');
      await closeDrawer('feedback-undone');
      const shown = await page().evaluate(`(() => { const card=document.querySelector(${JSON.stringify(card())}); const control=(action)=>card.querySelector('[data-review-action="'+action+'"]'); const apply=control('accept-apply');
        return { apply: apply instanceof HTMLButtonElement ? apply.disabled : null, why: document.getElementById(apply?.getAttribute('aria-describedby') ?? '')?.textContent ?? null,
          goTo: control('go-to-text')?.disabled ?? null, reject: control('reject')?.disabled ?? null, toggle: card.querySelector('[data-finding-feedback="toggle"]')?.textContent ?? null }; })()`);
      requireJourney(shown.apply === true && shown.why === BLOCKED && shown.goTo === false && shown.reject === false && shown.toggle === '反馈记录', 'feedback-undone-review-card-says-why',
        { apply: shown.apply, goTo: shown.goTo, reject: shown.reject });
      // Its A key, with 反馈 never opened since: nothing is written and nothing is decided.
      requireJourney(await page().evaluate(`(() => { const card=document.querySelector(${JSON.stringify(card())}); card.focus({ preventScroll: true }); return document.activeElement===card; })()`),
        'feedback-undone-review-card-focused');
      await key('a', 65, { text: 'a' });
      await settle();
      const keyed = await facts();
      requireJourney(keyed.status === 'pending' && keyed.held === 'true,true,true' && await blockText() === textWith(authoredPassage) &&
        (await inspect()).adoption?.revisionId === revisionIds[0], 'feedback-undone-key-writes-nothing', keyed);
      // 接受并应用全部 has nothing it may write: no confirm, the held suggestion counted by name, and no claim that all were handled.
      const group = 'section.review-group[data-review-category="typos-and-usage"]';
      await io.action(page(), `${group} [data-review-action="batch-prepare"]`, 'feedback-undone-batch-prepare');
      await waitFor(page(), `document.querySelector('section.review-batch-strip')?.dataset.reviewBatchState==='empty'`, 'feedback-undone-batch-empty');
      const strip = await page().evaluate(`(() => { const strip=document.querySelector('section.review-batch-strip');
        return { count: strip.dataset.reviewBatchCount, scope: strip.querySelector('.review-batch-scope')?.textContent ?? null, confirm: strip.querySelector('[data-review-action="batch-confirm"]')!==null }; })()`);
      requireJourney(strip.count === '0' && strip.confirm === false && strip.scope === '没有可以一起应用的修改建议。有 1 条所在的文字采纳过修正，原建议不能再应用。' &&
        await blockText() === textWith(authoredPassage), 'feedback-undone-batch-offers-nothing', { count: strip.count, confirm: strip.confirm });
      await press('section.review-batch-strip [data-review-action="batch-cancel"]', 'feedback-undone-batch-cancel');
      await waitFor(page(), `document.querySelector('section.review-batch-strip')===null`, 'feedback-undone-batch-closed');
      // 反馈记录: the record to read, which version was applied and undone, and neither a send nor an Apply.
      await openRegion('feedback-undone-record');
      const region = await read();
      requireJourney(region.status === 'pending' && !region.composer && region.apply === null && region.resend === 0 && region.turns.length === TURNS &&
        region.notes.includes('adopted') && region.notes.includes('adoption-undone') && region.noteText.includes('对修正 1 的这次应用后来已撤销。这条发现不再接收反馈，也不能再次应用。') &&
        region.chips.map((chip) => chip.text).join() === '原建议,修正 1 · 已采纳,修正 2' && !region.technical, 'feedback-undone-record-only', { notes: region.notes.length, chips: region.chips.length });
      // Asked directly, the service refuses 原建议, the other 修正 and a new follow-up, and the manuscript is as the undo left it.
      const direct = await page().evaluate(`(async () => { const id=${JSON.stringify(identity)}; const said=[];
        for (const revisionId of ${JSON.stringify([null, revisionIds[1]])}) {
          try { await window.ai7.adoptReviewFindingRevision({ ...id, clientCommandId: crypto.randomUUID(), revisionId }); said.push('accepted'); } catch { said.push('refused'); } }
        try { await window.ai7.followUpReviewFinding({ ...id, clientCommandId: crypto.randomUUID(), question: ${JSON.stringify(QUESTION)}, basedOnRevisionId: null }); said.push('accepted'); } catch { said.push('refused'); }
        return said.join(); })()`);
      const after = await inspectAll();
      requireJourney(direct === 'refused,refused,refused' && after.adoption?.revisionId === revisionIds[0] && after.turns.length === TURNS &&
        await blockText() === textWith(authoredPassage), 'feedback-undone-service-refuses');
      await press(part('close'), 'feedback-undone-close');
      requireJourney(!(await read()).open, 'feedback-undone-closed');
    },
  };
}

/**
 * J-05: a local check's finding has no dialogue to continue, so its card carries no 反馈 and is exactly the card the Journey's
 * following stages press and key. True while the Run on show is a local check's alone and its cards are drawn.
 */
export const LOCAL_CHECK_CARDS_CARRY_NO_FEEDBACK = `(async () => { const run = (await window.ai7.inspectReviewWorkspace({ reviewRunId: null })).run;
  const cards = Array.from(document.querySelectorAll('article.review-finding'));
  return run !== null && run.categories.length > 0 && run.categories.every((category) => category.taskIntentId === null) && cards.length > 0 &&
    document.querySelector('[data-finding-feedback], .finding-feedback') === null; })()`;
