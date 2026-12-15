import { MANUSCRIPT_JOURNAL_SEQUENCE } from './controller.mjs';
import { SIDEBAR, SIDEBAR_LIBRARY_READY, IMPORT_LANDING, SAME_START, sidebarBookCurrent, openDestination, importHistory } from './short-navigation.mjs';
import { requireShort, ShortFailure } from './short-controller.mjs';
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
// run, manuscript or result. J-05 also exercises repeated local checks.
const localChoices = `(() => {
  const sheet = document.querySelector('dialog.review-sheet[open]');
  if (!sheet) return false;
  const selected = sheet.querySelectorAll('input[name="review-category"]:checked');
  const start = sheet.querySelector('[data-review-action="start"]');
  return selected.length === 1 && selected[0].value === 'local-text-check'
    && sheet.querySelector('input[name="review-scope"]:checked')?.value === 'whole'
    && sheet.querySelector('[data-local-check-options]')?.hidden === false
    && sheet.querySelector('[data-consequence="send"]')?.textContent === '只在本机读取，不发送任何内容。'
    && start?.disabled === false && start.textContent === '开始审阅';
})()`;
// Neither short path may authorize over a previous run.
export const localAuthority = `!!document.querySelector('.review-workspace-card[data-review-state="empty"]:not([data-review-run-id])')
  && ${localChoices}`;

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

export async function openLocalSheet(page) {
  const more = '.review-new-actions details.review-more';
  const local = `${more} [data-review-action="new-local-check"]`;
  const ready = `document.querySelector('${local}')?.disabled === false &&
    document.querySelector('${local}').textContent === '本地文字检查'`;
  await waitShort(page, ready, 'local-only');
  if (!await page.evaluate(`document.querySelector('${more}').open`)) {
    await pressShort(page, `${more} > summary`, ready);
  }
  await pressShort(page, local, ready);
  await waitShort(page, `document.querySelector('${begin}')?.disabled === false`, 'local-only');
}

export async function previewLocal(page, { repeat = false } = {}) {
  const guard = repeat ? localChoices : localAuthority;
  // Opening 先看计划 starts the read-only preview. Require its completed
  // feedback and the visible offline boundary before closing it and starting.
  const toggle = `${estimate} > summary button`;
  await pressShort(page, toggle, guard);
  await waitShort(page, `document.querySelector('${estimate}[open]') &&
    document.querySelector('[data-toast][data-tone="success"]:not([hidden])')?.textContent === '已显示审阅估计。'`, 'preview');
  await reachShort(page, `${estimate} [data-consequence="send"]`);
  await pressShort(page, toggle, guard);
  await waitShort(page, `!document.querySelector('${estimate}[open]')`, 'preview');
}

export async function startLocal(page, { repeat = false } = {}) {
  await pressShort(page, begin, repeat ? localChoices : localAuthority);
}

async function reviewLocal(page, { layer, step }) {
  await openDestination(page, SIDEBAR.section('review'));
  await openLocalSheet(page);
  requireShort(await page.evaluate(localAuthority), 'local-only');
  step('local-only');
  await previewLocal(page);
  step('preview');
  await startLocal(page);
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
    await reachShort(page, `${finding}:focus .review-finding-heading`);
    step('return');
  }
}

// A synthetic tester edit on the admitted book triggers P02, as in J-05.
// Use the product's own whole-book search after restart. Neither manuscript
// contents nor a search-result excerpt crosses the renderer boundary.
const token = '短程核对…定位成功。';
const preedit = 'duanchengheduidingweichenggong';
const persisted = `document.querySelector('[data-editor-persistence]')?.dataset.editorPersistence === 'confirmed'`;
const safeToClose = `document.documentElement.dataset.ai7CloseRisk !== 'true'`;
const confirmed = `${persisted} && ${safeToClose}`;
const editorReady = `document.querySelector('[data-screen="editor"] .editor-shell[data-book-id]') &&
  document.querySelector('${paragraph}') && ${confirmed}`;
const selectedBook = `document.querySelector('#import-book option:checked')?.dataset.importTargetChoice === 'new-book'
    && document.querySelector('#book-title')?.value === 'sample1'`;

export async function importSample(page, at) {
  at('relationship');
  const relation = 'input[data-import-relationship="first-manuscript"]';
  const checked = `document.querySelector('${relation}')?.checked === true`;
  if (!await page.evaluate(checked)) await pressShort(page, relation, selectedBook);
  await waitShort(page, checked, 'import');

  // 查看导入详情 delegates to confirm.click(), generating a second, synthetic
  // click. Use the visible 导入 action itself on the reviewed clean sample.
  at('importPress');
  const commit = '[data-screen="title"] .import-page-actions .button-row > button.primary';
  const guard = `${selectedBook} && ${checked}
    && document.querySelector('[data-import-title-for-relationship="first-manuscript"] #book-title')?.value === 'sample1'
    && document.querySelector('${commit}')?.textContent === '导入'`;
  await pressShort(page, commit, guard);
  at('receipt');
  await pollShort(async () => {
    const state = await page.evaluate(`(() => {
      const receipt = document.querySelector('[data-screen="editor"] .editor-shell [data-import-commit-id]');
      if (!receipt) return 'pending';
      if (receipt.querySelector('strong[role="status"]')?.textContent !== '稿件已导入' ||
          receipt.querySelector('button[aria-controls="initial-import-record"]')?.textContent !== '查看导入记录' ||
          receipt.querySelector('.attention-note')) return 'invalid';
      return ${IMPORT_LANDING} ? 'ready' : 'position';
    })()`);
    at(state === 'position' ? 'firstBlock' : 'receipt');
    requireShort(state !== 'invalid', 'import');
    return state === 'ready';
  }, 'import', 180_000);
}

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
  await waitShort(page, selectedBook, 'import');
  if (pick) step('native-picker');
  await importSample(page, at);
  step('import');
  at('editorOpen');
  await waitShort(page, `document.documentElement.dataset.ai7ImportCompletionAcknowledged === 'true'
    && ${editorReady} && ${SAME_START} && ${sidebarBookCurrent(null, 'manuscript')}`, 'open');
  step('open');
  if (layer === 'short-review') {
    await importHistory(page, { detail: true, at });
    step('history');
    at('resume');
    await openDestination(page, SIDEBAR.section('manuscript'));
    await waitShort(page, `${editorReady} && ${SAME_START}`, 'resume');
    step('resume');
    await inspectCommission(page, at);
    step('commission');
  }
}

// Inspect the new commission without granting it permission. Only the
// independent, local-only sheet below may actually start a review.
export async function inspectCommission(page, at) {
  at?.('lead');
  const lead = '[data-workbench-lead]';
  const action = `${lead} button[data-lead-action="full-review"][aria-controls="manuscript-workbench"]`;
  const panel = '.editor-workspace > aside#manuscript-workbench';
  const sheet = `${panel} [data-workbench-surface="commission"]`;
  const expanded = `document.querySelector('${action}')?.getAttribute('aria-expanded')`;
  const closed = `${expanded} === 'false' && document.querySelector('${panel}')?.hidden === true`;
  const ready = `document.querySelectorAll('${lead} [data-lead-action]').length === 1 &&
    ${closed} && document.querySelector('${action}')?.disabled === false && document.querySelector('${action}').textContent === '全面审阅' &&
    document.querySelector('${lead} [data-lead-line]')?.textContent.trim().length > 0 && ${SAME_START}`;
  await waitShort(page, ready, 'commission');
  await reachShort(page, `${lead} [data-lead-line]`);
  await pressShort(page, action, ready);
  at?.('commissionOpen');
  const opened = `${expanded} === 'true' && document.querySelector('${panel}')?.hidden === false &&
    document.querySelector('${sheet}')?.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
    document.querySelector('${sheet} [data-workbench-title]')?.textContent === '全面审阅' &&
    document.querySelector('${sheet} [data-commission-action="start"]')?.textContent === '开始全面审阅'`;
  await waitShort(page, opened, 'commission');
  // The tab strip is a sibling of the panel. Closing hides the mounted view
  // and returns focus to its opener. Never press the commission's start.
  at?.('commissionClose');
  await pressShort(page, '.editor-workspace > .workbench-tabs > button[data-workbench-close][aria-label="关闭工作台"]', opened);
  await waitShort(page, `${closed} && document.activeElement === document.querySelector('${action}')
    && ${SAME_START}`, 'commission');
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

// Run in the same pre-press guard as the hit test. The adjacent-paragraph
// selector can match many blocks. Pin the one actually targeted by the first
// hit and resolve its unique block ID again after ProseMirror redraws.
function pinParagraph(selector, blockSelector) {
  const editor = document.querySelector(selector);
  const hit = document.querySelector(blockSelector);
  const id = hit?.dataset.blockId;
  if (!editor || !id) return false;
  window.__shortBlock = () => {
    if (document.querySelector(selector) !== editor) return null;
    const matches = [...editor.querySelectorAll(':scope > p[data-block-id]')].filter(node => node.dataset.blockId === id);
    return matches.length === 1 ? matches[0] : null;
  };
  window.__shortOffset = () => {
    const block = window.__shortBlock();
    const selection = getSelection();
    if (!selection?.isCollapsed || !block?.contains(selection.anchorNode)) return -1;
    const caret = selection.getRangeAt(0);
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let position = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node === selection.anchorNode) return position + selection.anchorOffset;
      if (caret.comparePoint(node, 0) > 0) break;
      position += node.length;
    }
    return position;
  };
  return window.__shortBlock() === hit;
}

// Only fixed evidence codes leave this observer. No text, ID or offset
// crosses the renderer boundary. Blink 150 dispatches compositionend via
// EventDispatcher::DispatchScopedEvent. Keep its trust bit separately from
// the trusted start, update and two actual insertCompositionText pairs.
function observeCandidate(selector, preedit, candidate) {
  const editor = document.querySelector(selector);
  const test = (node, expression) => document.evaluate(expression, node, null, XPathResult.BOOLEAN_TYPE, null).booleanValue;
  const absent = !test(editor, 'contains(., "' + candidate + '")');
  const start = window.__shortHome;
  const atHome = start >= 0 && window.__shortOffset() === start;
  const events = window.__shortIME = [];
  const pair = text => ({ text, order: '', valid: true });
  const complete = part => part.valid && part.order === 'bi';
  const first = pair(preedit), last = pair(candidate);
  let phase = first, end, duplicate = false, update = false, ordered = true;
  let focused = true, same = true, targeted = true, within = true;
  const changed = new MutationObserver(records => {
    for (const record of records) for (const node of record.removedNodes) {
      if (node.contains(editor)) same = false;
    }
  });
  changed.observe(document.body, { childList: true, subtree: true });
  const blur = event => { if (event.target === editor || event.target === window) focused = false; };
  window.addEventListener('blur', blur, true);
  const types = ['compositionstart', 'compositionupdate', 'compositionend', 'beforeinput', 'input'];
  const observe = event => {
    const { type, isTrusted } = event;
    const editorFocused = document.activeElement === editor, windowFocused = document.hasFocus();
    focused &&= editorFocused && windowFocused;
    same &&= document.querySelector(selector) === editor;
    targeted &&= event.target === editor;
    within &&= window.__shortBlock()?.contains(getSelection()?.anchorNode) === true;
    if (type === 'compositionstart') {
      ordered &&= phase === first && !events.length && isTrusted && !end;
      if (isTrusted && editorFocused && windowFocused) events.push(type);
      return;
    }
    ordered &&= events[0] === 'compositionstart' && !end;
    if (type === 'compositionend') {
      if (end) duplicate = true;
      end ??= { trusted: isTrusted };
      ordered &&= phase === last && complete(last) && event.data === candidate;
      if (isTrusted && editorFocused && windowFocused) events.push(type);
    } else if (type === 'compositionupdate') {
      if (phase === first) update = true;
      phase.valid &&= isTrusted && event.data === phase.text && !phase.order.includes('i');
    } else {
      phase.order += type === 'beforeinput' ? 'b' : 'i';
      phase.valid &&= isTrusted && event.isComposing && event.inputType === 'insertCompositionText' && event.data === phase.text;
    }
  };
  for (const type of types) editor.addEventListener(type, observe, true);
  window.__shortCommit = () => {
    if (phase !== first || !ordered || end || !update || !complete(first)) return false;
    phase = last;
    return true;
  };
  window.__shortEndState = () => {
    const current = document.querySelector(selector);
    if (events !== window.__shortIME || !current || editor !== current || !same) return 23;
    if (!end) return 96;
    if (duplicate) return 98;
    if (current.dataset.composing !== 'false') return 97;
    const block = window.__shortBlock();
    const placed = block && absent && test(block, 'substring(., ' + (start + 1) + ', ' + candidate.length + ') = "' + candidate + '"')
      && test(editor, 'not(contains(substring-after(., "' + candidate + '"), "' + candidate + '"))');
    const trustedEvents = end.trusted ? 'compositionstart,compositionend' : 'compositionstart';
    if (!ordered || events.join() !== trustedEvents || !complete(first) || !complete(last) ||
        !atHome || !targeted || !focused || !document.hasFocus() || document.activeElement !== editor ||
        !within || window.__shortOffset() !== start + candidate.length || !placed) return end.trusted ? 99 : 95;
    changed.disconnect();
    window.removeEventListener('blur', blur, true);
    for (const type of types) editor.removeEventListener(type, observe, true);
    delete window.__shortCommit;
    delete window.__shortEndState;
    delete window.__shortBlock;
    delete window.__shortOffset;
    delete window.__shortHome;
    return end.trusted ? 0 : 1;
  };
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
  await pressShort(page, paragraph, `(${pinParagraph.toString()})(...${JSON.stringify([editor, paragraph])})`);
  at('caret');
  const focused = `document.hasFocus() && document.activeElement === document.querySelector('${editor}')
    && window.__shortBlock()?.contains(getSelection()?.anchorNode) && getSelection().isCollapsed`;
  requireShort(await page.evaluate(focused), 'focus');
  at('home');
  await key(page, 'Home', 'Home', 36);
  at('homeCaret');
  requireShort(await page.evaluate(`${focused} && (window.__shortHome = window.__shortOffset()) >= 0`), 'focus');
  at('journalBefore');
  const before = await page.evaluate(MANUSCRIPT_JOURNAL_SEQUENCE);
  requireShort(Number.isSafeInteger(before) && before >= 0, 'saved');
  at('observeIME');
  await page.evaluate(`(${observeCandidate.toString()})(...${JSON.stringify([editor, preedit, token])})`);
  at('beginIME');
  await page.send('Input.imeSetComposition', { text: preedit, selectionStart: preedit.length, selectionEnd: preedit.length });
  at('startedIME');
  requireShort(await page.evaluate(`document.hasFocus() && document.activeElement === document.querySelector('${editor}')
    && document.activeElement.dataset.composing === 'true' && window.__shortIME.join() === 'compositionstart'
    && ${MANUSCRIPT_JOURNAL_SEQUENCE} === ${before} && window.__shortCommit()`), 'compose');
  at('insert');
  await page.send('Input.insertText', { text: token });
  // Classify the last failed observation itself. A later read can see a
  // different editor, completed autosave or restored focus.
  let endTrusted;
  await pollShort(async () => {
    at('endedIME');
    const state = await page.evaluate('window.__shortEndState?.() ?? 23');
    if (state === 0 || state === 1) {
      endTrusted = state === 0;
      return true;
    }
    at('endedIME', state);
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
  return { book, journal: before + 1, endTrusted };
}

// An interrupted launch has a decision to make before the library is
// available. Only the acknowledged journal can prove this edit survived.
export async function recoverJournal(page, book, at) {
  const screen = '[data-screen="manuscript-recovery"]';
  const radio = `${screen} [data-recovery-candidate="journal"] input[type="radio"][name="recovery-source"]`;
  const restore = `${screen} .recovery-decision-actions button.primary`;
  const identity = `document.querySelector('${screen} h2')?.textContent === '先确认中断后的稿件状态' &&
    ['sample1', ${JSON.stringify('sample1 · ' + book)}].includes(document.querySelector('${screen} .recovery-identity dd')?.textContent) &&
    document.querySelectorAll('${radio}').length === 1 &&
    document.querySelector('${restore}')?.textContent === '恢复为新版本'`;
  const unset = `${identity} && !document.querySelector('input[name="recovery-source"]:checked') &&
    document.querySelector('${restore}').disabled`;
  const selected = `${identity} && document.querySelector('${radio}').checked &&
    document.querySelectorAll('input[name="recovery-source"]:checked').length === 1 &&
    document.querySelector('${screen} .recovery-selection-consequence[data-selected-candidate="journal"]:not([hidden])') &&
    !document.querySelector('${restore}').disabled`;
  at('recoveryPage');
  await waitShort(page, unset, 'open');
  at('recoveryJournal');
  await pressShort(page, radio, unset);
  await waitShort(page, selected, 'open');
  at('recoveryCommit');
  await pressShort(page, restore, selected);
}

async function reopen(page, saved, { step, layer, at }) {
  const sameBook = JSON.stringify(saved.book);
  const recovered = layer === 'probe-recovery';
  if (recovered) {
    await recoverJournal(page, saved.book, at);
    at('recoveryEditor');
  } else {
    const recent = '.recent-work-item button[data-book-id][data-manuscript-id]';
    const expected = `document.querySelector('${recent}')?.dataset.bookId === ${sameBook}`;
    await waitShort(page, expected, 'not-recovered');
    await pressShort(page, recent, expected);
  }
  const marker = `document.querySelector('.recovered-state-marker:not([hidden])')?.textContent === '当前为恢复的工作状态'`;
  await waitShort(page, `${editorReady} && document.querySelector('.editor-shell').dataset.bookId === ${sameBook}
    && ${MANUSCRIPT_JOURNAL_SEQUENCE} === ${saved.journal} && ${recovered ? marker : 'true'}`, recovered ? 'open' : 'not-recovered');
  step('reopen');
  if (recovered) at('recoverySearch');
  await key(page, 'f', 'KeyF', 70, 2);
  await waitShort(page, 'document.hasFocus() && document.activeElement?.id === "manuscript-search"', 'focus');
  await page.send('Input.insertText', { text: token });
  requireShort(await page.evaluate(`document.activeElement?.id === 'manuscript-search' &&
    document.activeElement.value === ${JSON.stringify(token)}`), 'focus');
  await key(page, 'Enter', 'Enter', 13);
  await waitShort(page, `document.querySelector('.search-match-position')?.textContent === '1 / 1' &&
    document.querySelectorAll('.search-result[data-active-match="true"]').length === 1 &&
    document.activeElement?.id === 'manuscript-search' && ${confirmed}`, recovered ? 'saved' : 'not-recovered');
  step('persisted');
}

export async function finishEdit({ layer, step, at }, current, launch, verify) {
  if (layer === 'short-edit') {
    await current.process.close(at);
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
      current = await finishEdit(trace, current, launch, page => reopen(page, saved, trace));
    }
    await current.process.close(trace.at);
    step('exit');
  });
}
