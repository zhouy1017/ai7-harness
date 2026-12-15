import { SIDEBAR, SIDEBAR_LIBRARY_READY, MANUSCRIPT_JOURNAL_SEQUENCE } from './controller.mjs';
import { imePoint, requireShort, ShortFailure } from './short-controller.mjs';
import { pollShort, pressShort, reachShort, waitShort } from './short-input.mjs';

const editor = '[data-testid="manuscript-editor"]';
const paragraph = `${editor} > p[data-block-id] + p[data-block-id]`;
const landing = '[data-screen="landing"] .library-home > div:first-child .button-row > button.primary';
const estimate = 'dialog.review-sheet .task-launch-estimate';
const begin = 'dialog.review-sheet [data-review-action="start"]';
const result = '.review-workspace-card[data-review-state="settled"][data-review-run-id]';
const finding = `${result} section.review-group[data-review-category="local-text-check"] details[open] article.review-finding[data-status="pending"][data-mark-id]:not([data-mark-id=""])`;
const locate = `${finding} [data-review-action="go-to-text"]`;

// Only read the launch controls. Never ask the service for an authorization,
// run, manuscript or result. The fresh book must still have *no* run.
export const localAuthority = `(() => {
  const sheet = document.querySelector('dialog.review-sheet[open]');
  if (!sheet || !document.querySelector('.review-workspace-card[data-review-state="empty"]:not([data-review-run-id])')) return false;
  const selected = sheet.querySelectorAll('input[name="review-category"]:checked');
  const start = sheet.querySelector('[data-review-action="start"]');
  return selected.length === 1 && selected[0].value === 'local-text-check'
    && sheet.querySelector('input[name="review-scope"]:checked')?.value === 'whole'
    && sheet.querySelector('[data-local-check-options]')?.hidden === false
    && sheet.querySelector('[data-consequence="send"]')?.textContent === '只在本机读取，不发送任何内容。'
    && start?.disabled === false && start.textContent === '开始审阅';
})()`;

export const locatedMark = `(() => {
  const id = window.__shortResult.mark;
  if (!id || !document.hasFocus() || !document.querySelector('[data-screen="editor"]') ||
      !document.querySelector('#context-actions [data-review-return]')) return false;
  const marks = document.querySelectorAll('${editor} [data-mark-anchor="exact"][data-mark-source="ai7"][data-mark-status="open"]');
  const cards = document.querySelectorAll('[data-mark-card][data-mark-anchor="exact"]');
  return [...cards].some(card => card.dataset.markCard === id) && [...marks].some(mark => {
    if (mark.dataset.markId !== id || !mark.checkVisibility({opacityProperty:true,visibilityProperty:true})) return false;
    const r = mark.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight
      && mark.contains(document.elementFromPoint(r.left + r.width/2, r.top + r.height/2));
  });
})()`;

async function reviewLocal(page, { layer, step }) {
  await pressShort(page, SIDEBAR.section('review'));
  const local = '[data-review-action="new-local-check"]';
  await waitShort(page, `document.querySelector('${local}')?.disabled === false`, 'local-only');
  await pressShort(page, local);
  await waitShort(page, `document.querySelector('${begin}')?.disabled === false`, 'local-only');
  requireShort(await page.evaluate(localAuthority), 'local-only');
  step('local-only');

  // Opening 先看计划 starts the read-only preview. Require its completed
  // feedback and the visible offline boundary before closing it and starting.
  const toggle = `${estimate} > summary button`;
  await pressShort(page, toggle, localAuthority);
  await waitShort(page, `document.querySelector('${estimate}[open]') &&
    document.querySelector('#persistence-status[data-tone="success"] .status-line')?.textContent === '已显示审阅估计。'`, 'preview');
  await reachShort(page, `${estimate} [data-consequence="send"]`);
  await pressShort(page, toggle, localAuthority);
  await waitShort(page, `!document.querySelector('${estimate}[open]')`, 'preview');
  step('preview');
  await pressShort(page, begin, localAuthority);
  step('authorize');
  await waitShort(page, `!document.querySelector('dialog.review-sheet[open]') &&
    document.querySelector('${result}[data-review-run-ordinal="1"] [data-local-check="materialized"]')`, 'settled', 90_000);
  step('settled');

  await waitShort(page, `document.querySelector('${locate}')?.disabled === false`, 'visible');
  await reachShort(page, `${finding} .review-finding-heading`);
  requireShort(await page.evaluate(`(() => {
    const item = document.querySelector('${locate}').closest('article');
    const run = item.closest('.review-workspace-card').dataset.reviewRunId;
    const { findingId, markId } = item.dataset;
    if (!run || !findingId || !markId) return false;
    window.__shortResult = { run, finding: findingId, mark: markId };
    return true;
  })()`), 'visible');
  step('visible');
  await pressShort(page, locate, `(() => {
    const item = document.querySelector('${locate}')?.closest('article');
    const { run, finding, mark } = window.__shortResult;
    return item?.dataset.findingId === finding && item.dataset.markId === mark &&
      item.closest('.review-workspace-card').dataset.reviewRunId === run;
  })()`);
  await waitShort(page, locatedMark, 'locate');
  step('locate');
  if (layer === 'short-review') {
    await pressShort(page, '[data-review-return]');
    await waitShort(page, `(() => {
      const item = document.activeElement;
      const { run, finding, mark } = window.__shortResult;
      return document.hasFocus() && item.matches('${finding}') && item.dataset.findingId === finding &&
        item.dataset.markId === mark && item.closest('.review-workspace-card').dataset.reviewRunId === run;
    })()`, 'return');
    step('return');
  }
}

// A synthetic tester edit on the admitted book triggers P02, as in J-05.
// Use the product's own whole-book search after restart. Neither manuscript
// contents nor a search-result excerpt crosses the renderer boundary.
const token = '短程核对…定位成功。';
const persisted = `document.querySelector('[data-editor-persistence]')?.dataset.editorPersistence === 'confirmed'`;
const safeToClose = `document.documentElement.dataset.ai7CloseRisk !== 'true'`;
const confirmed = `${persisted} && ${safeToClose}`;
const editorReady = `document.querySelector('[data-screen="editor"] .editor-shell[data-book-id]') &&
  document.querySelector('${paragraph}') && ${confirmed}`;

async function importBook(page, trace, pick) {
  const { step, layer, at } = trace;
  at('library');
  await waitShort(page, SIDEBAR_LIBRARY_READY, 'launch');
  at('landing');
  if (layer === 'probe-occluded') {
    const { x, y } = await reachShort(page, landing);
    // Test surface only. Cover a previously reachable control, without
    // changing its layout or handling any of its events.
    requireShort(await page.evaluate(`(() => {
      const cover = document.createElement('div');
      cover.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:black';
      document.body.append(cover);
      return document.elementFromPoint(${x}, ${y}) === cover;
    })()`), 'probe-missed');
    step('cover');
  }
  await pressShort(page, landing);
  if (layer === 'probe-occluded') throw new ShortFailure('probe-missed');
  step('interactive');
  if (pick) await pick();
  at('selectedBook');
  await waitShort(page, `document.querySelector('#import-book option:checked')?.dataset.importTargetChoice === 'new-book'
    && document.querySelector('#book-title')?.value === 'sample1'`, 'import');
  if (pick) step('native-picker');
  at();
  const relation = 'input[data-import-relationship="first-manuscript"]';
  await pressShort(page, relation);
  await waitShort(page, `document.querySelector('${relation}')?.checked === true`, 'import');
  const preview = '.import-page-actions button.primary + button.quiet';
  await pressShort(page, preview, `document.querySelector('${preview}')?.textContent === '查看导入详情'`);
  const commit = '[data-screen="review"] .commit-bar button.primary';
  await waitShort(page, `document.querySelector('${commit}')?.textContent === '新建图书并导入稿件'`, 'import');
  await pressShort(page, commit);
  await waitShort(page, `document.querySelector('[data-screen="imported"]') &&
    document.documentElement.dataset.ai7ImportCompletionAcknowledged === 'true'`, 'import', 180_000);
  step('import');
  await pressShort(page, SIDEBAR.section('manuscript'));
  await waitShort(page, editorReady, 'open');
  step('open');
}

async function key(page, key, code, windowsVirtualKeyCode, modifiers = 0) {
  requireShort(await page.evaluate('document.hasFocus()'), 'focus');
  await page.evaluate(`(() => {
    window.__shortKeys = [];
    for (const type of ['keydown', 'keyup']) window.addEventListener(type, event => {
      if (event.isTrusted && event.code === '${code}' && event.ctrlKey === ${modifiers === 2}
          && !event.isComposing && document.hasFocus()) window.__shortKeys.push(type);
    }, { once: true, capture: true });
  })()`);
  for (const type of ['rawKeyDown', 'keyUp']) {
    await page.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers });
  }
  requireShort(await page.evaluate("window.__shortKeys.join() === 'keydown,keyup'"), 'untrusted');
}

export async function compose(page, { step, at }) {
  at('menuPress');
  await pressShort(page, '[data-editor-input-mode-toggle]');
  at('menuOpen');
  await waitShort(page, 'document.querySelector(".edit-method-menu[open]")', 'compose');
  at('directPress');
  await pressShort(page, '[data-edit-method="direct"]');
  at('directMode');
  await waitShort(page, `document.querySelector('${editor}')?.dataset.inputMode === 'direct-edit'`, 'compose');
  at('paragraph');
  await pressShort(page, paragraph);
  at('caret');
  const focused = `document.hasFocus() && document.activeElement === document.querySelector('${editor}')
    && document.querySelector('${paragraph}').contains(getSelection()?.anchorNode) && getSelection().isCollapsed`;
  requireShort(await page.evaluate(focused), 'focus');
  at('home');
  await key(page, 'Home', 'Home', 36);
  at('homeCaret');
  requireShort(await page.evaluate(focused), 'focus');
  at('journalBefore');
  const before = await page.evaluate(MANUSCRIPT_JOURNAL_SEQUENCE);
  requireShort(Number.isSafeInteger(before) && before >= 0, 'saved');
  at('observeIME');
  await page.evaluate(`(() => {
    const editor = document.querySelector('${editor}');
    const events = window.__shortIME = [];
    let end;
    for (const type of ['compositionstart','compositionend']) editor.addEventListener(type, event => {
      const editorFocused = document.activeElement === editor, windowFocused = document.hasFocus();
      if (type === 'compositionend') end = {
        trusted: event.isTrusted, editorFocused, windowFocused, sameEditor: document.querySelector('${editor}') === editor
      };
      if (event.isTrusted && editorFocused && windowFocused) window.__shortIME.push(type);
    }, { once: true, capture: true });
    window.__shortEndState = () => {
      const current = document.querySelector('${editor}');
      const ended = current?.dataset.composing === 'false';
      if (window.__shortIME?.join() === 'compositionstart,compositionend' && ended) {
        delete window.__shortEndState;
        return true;
      }
      return {
        observed: events === window.__shortIME, present: !!current, sameEditor: editor === current && end?.sameEditor !== false,
        received: !!end, trusted: end?.trusted === true,
        windowFocused: end?.windowFocused ?? document.hasFocus(),
        editorFocused: end?.editorFocused ?? (document.activeElement === editor),
        composing: current?.dataset.composing === 'true', ended
      };
    };
  })()`);
  at('beginIME');
  await page.send('Input.imeSetComposition', { text: token, selectionStart: token.length, selectionEnd: token.length });
  at('startedIME');
  requireShort(await page.evaluate(`document.hasFocus() && document.activeElement === document.querySelector('${editor}')
    && document.activeElement.dataset.composing === 'true' && window.__shortIME.join() === 'compositionstart'
    && ${MANUSCRIPT_JOURNAL_SEQUENCE} === ${before}`), 'compose');
  at('insert');
  await page.send('Input.insertText', { text: token });
  // Classify the last failed observation itself. A later read can see a
  // different editor, completed autosave or restored focus.
  await pollShort(async () => {
    at('endedIME');
    const state = await page.evaluate('window.__shortEndState?.()');
    if (state === true) return true;
    at(imePoint(state));
    return false;
  }, 'compose');
  step('compose');
  at('saveKey');
  await key(page, 's', 'KeyS', 83, 2);
  await pollShort(async () => {
    at('confirmed');
    const state = await page.evaluate(`({
      persisted: ${persisted}, safe: ${safeToClose},
      journal: ${MANUSCRIPT_JOURNAL_SEQUENCE} === ${before + 1}
    })`);
    if (state?.persisted !== true) at('unconfirmed');
    else if (state.safe !== true) at('closeRisk');
    else if (state.journal !== true) at('journalAfter');
    else return true;
    return false;
  }, 'saved');
  at('book');
  const book = await page.evaluate(`document.querySelector('.editor-shell').dataset.bookId`);
  requireShort(typeof book === 'string' && book.length > 0, 'saved');
  step('saved');
  return { book, journal: before + 1 };
}

async function reopen(page, saved, step) {
  const sameBook = JSON.stringify(saved.book);
  const recent = '.recent-work-item button[data-book-id][data-manuscript-id]';
  await waitShort(page, `document.querySelector('${recent}')?.dataset.bookId === ${sameBook}`, 'not-recovered');
  await pressShort(page, recent);
  await waitShort(page, `${editorReady} && document.querySelector('.editor-shell').dataset.bookId === ${sameBook}
    && ${MANUSCRIPT_JOURNAL_SEQUENCE} === ${saved.journal}`, 'not-recovered');
  step('reopen');
  await key(page, 'f', 'KeyF', 70, 2);
  await waitShort(page, 'document.hasFocus() && document.activeElement?.id === "manuscript-search"', 'focus');
  await page.send('Input.insertText', { text: token });
  requireShort(await page.evaluate(`document.activeElement?.id === 'manuscript-search' &&
    document.activeElement.value === ${JSON.stringify(token)}`), 'focus');
  await key(page, 'Enter', 'Enter', 13);
  await waitShort(page, `document.querySelector('.search-match-position')?.textContent === '1 / 1' &&
    document.querySelectorAll('.search-result[data-active-match="true"]').length === 1 &&
    document.activeElement?.id === 'manuscript-search' && ${confirmed}`, 'not-recovered');
  step('persisted');
}

export async function finishEdit({ layer, step }, current, launch, verify) {
  if (layer === 'short-edit') {
    await current.process.close();
    step('close');
  } else {
    await current.process.interrupt();
    step('interrupt');
    if (layer === 'probe-interrupted') {
      // Try the same reopen on the broken connection, without a relaunch.
      try { await verify(current.page); }
      catch (error) {
        if (error instanceof ShortFailure && error.message === 'disconnect') throw new ShortFailure('not-recovered');
        throw error;
      }
      throw new ShortFailure('probe-missed');
    }
  }
  const next = await launch();
  step('relaunch');
  await verify(next.page);
  return next;
}

export async function performShort(trace) {
  const { step, layer } = trace;
  const { withProduct } = await import('./short-process.mjs');
  await withProduct(trace, async launch => {
    let current = await launch();
    step('launch');
    await importBook(current.page, trace, current.pick);
    const saved = await compose(current.page, trace);
    if (layer === 'pr-smoke' || layer === 'short-review') {
      await reviewLocal(current.page, trace);
    } else {
      current = await finishEdit(trace, current, launch, page => reopen(page, saved, step));
    }
    await current.process.close();
    step('exit');
  });
}
