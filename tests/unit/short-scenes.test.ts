import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFile, realpath } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

it('refuses a full Journey alias, extra arguments or an unknown window before any launch', () => {
  for (const [size, ...args] of [
    ['1440x900', 'J-05'], ['1440x900', 'pr-smoke', 'short-edit'], ['800x600', 'short-review'],
    ['1440x900', 'constructor'], ['1440x900'], ['', 'pr-smoke'],
  ]) {
    const result = spawnSync(process.execPath, ['e2e/run-short.mjs', ...args], {
      encoding: 'utf8', env: { AI7_E2E_WINDOW: size, SystemRoot: process.env.SystemRoot },
    });
    expect(result.status).toBe(2);
    expect(result.stdout.trim()).toBe('SHORT_DONE/invalid/unknown/unknown/fail/arguments');
    expect(result.stderr).toBe('');
  }
});

const { runShort, acceptsShort, ShortFailure } = await import(new URL('../../e2e/short-controller.mjs', import.meta.url).href);
type Step = (action: string) => void;
type Trace = { step: Step; viewport: (width: number, height: number) => void; at: (name: string) => void };
const smoke = ['launch', 'interactive', 'import', 'open', 'compose', 'saved', 'local-only', 'preview', 'authorize', 'settled', 'visible', 'locate', 'exit'];
const sample = async (actions = smoke, size = 1424, failure?: Error) => {
  const lines: string[] = [];
  const status: number = await runShort('pr-smoke', '1440x900', async ({ step, viewport }: Trace) => {
    viewport(size, 861);
    for (const action of actions) step(action);
    if (failure) throw failure;
  }, (line: string) => lines.push(line));
  return { lines, status };
};

it('binds a single-launch smoke to its actual ordered endpoints, measured viewport and process result', async () => {
  const result = await sample();
  const accept = (lines: string[], status: number | null = 0) => acceptsShort('pr-smoke', '1440x900', { lines, status });
  expect(result.status).toBe(0);
  expect(accept(result.lines)).toBe(true);
  expect(result.lines.at(-1)).toBe('SHORT_DONE/pr-smoke/1440x900/1424x861/pass/complete');
  for (const end of ['pass/complete-d11', 'fail/compose-d11']) {
    expect(accept(result.lines.toSpliced(-1, 1, 'SHORT_DONE/pr-smoke/1440x900/1424x861/' + end))).toBe(false);
  }
  for (const status of [1, null]) expect(accept(result.lines, status)).toBe(false);
  expect(acceptsShort('pr-smoke', '1440x900', null)).toBe(false);
  expect(acceptsShort('pr-smoke', '1440x900', { ...result, signal: 'SIGINT' })).toBe(false);
  for (const i of result.lines.keys()) {
    expect(accept(result.lines.toSpliced(i, 1))).toBe(false);
    expect(accept(result.lines.toSpliced(i, 0, result.lines[i]!))).toBe(false);
  }
  expect(acceptsShort('short-review', '1440x900', result)).toBe(false);
  expect(acceptsShort('pr-smoke', '1024x720', result)).toBe(false);
  expect(result.lines.some(line => line.startsWith('SHORT_SKIP/'))).toBe(false);
  expect(accept(result.lines.toSpliced(1, 0, 'SHORT_SKIP/pr-smoke/authorize/1'))).toBe(false);
});

it('stops at the first wrong, repeated or missing action and never prints exception text', async () => {
  for (const actions of [smoke.toSpliced(8, 1), ['launch', ...smoke], smoke.slice(0, -1), [...smoke, 'arbitrary']]) {
    const result = await sample(actions);
    expect(result.status).toBe(1);
    expect(result.lines.at(-1)).toMatch(/\/fail\/(sequence|incomplete)$/);
    expect(result.lines.join()).not.toContain('arbitrary');
  }
  expect((await sample(smoke, 1008)).lines.at(-1)).toBe('SHORT_DONE/pr-smoke/1440x900/1008x861/fail/viewport-d06');
  for (const error of [new Error('arbitrary'), new ShortFailure('arbitrary')]) {
    const result = await sample(smoke, 1424, error);
    expect(result.status).toBe(1);
    expect(result.lines.at(-1)).toMatch(/\/fail\/unexpected$/);
    expect(result.lines.join()).not.toContain('arbitrary');
  }
});

const { pressShort } = await import(new URL('../../e2e/short-input.mjs', import.meta.url).href);

// A tiny isolated CDP surface executes the actual measurement and input observers.
// There is no scrollIntoView, DOM click, focus method or writable scroll position.
function surface(fault = '') {
  const events: string[] = [];
  const listeners = new Map<string, (event: object) => void>();
  let top = ['scroll', 'blocked', 'outside'].includes(fault) ? 800 : 120;
  let covered = fault === 'cover';
  let hover = false;
  const pane = { scrollHeight: fault === 'outside' ? 640 : 1200, clientHeight: 640, clientWidth: 960 };
  const target = {
    contains: (hit: unknown) => hit === target, matches: (selector: string) => selector === ':hover' && hover,
    getBoundingClientRect: () => ({ top, bottom: top + 30, left: 200, right: 280, width: 80, height: 30 }),
    checkVisibility: () => true, getAnimations: () => [],
    parentElement: fault !== 'clipped' ? null : { parentElement: null, getAnimations: () => [], clientHeight: 130, clientWidth: 300,
      clientTop: 0, clientLeft: 0, matches: () => false, getBoundingClientRect: () => ({ top: 0, left: 0 }) },
  };
  const window = {
    addEventListener: (kind: string, callback: (event: object) => void) => listeners.set(kind, callback),
    removeEventListener: (kind: string) => listeners.delete(kind),
  };
  const document = { querySelector: () => target, scrollingElement: pane, elementFromPoint: () => covered ? null : target,
    hasFocus: () => fault !== 'focus', visibilityState: 'visible' };
  const context = { document, window, innerWidth: 960, innerHeight: 640, getComputedStyle: () => ({ overflowY: 'hidden' }),
    requestAnimationFrame: (cb: () => void) => cb() };
  return { events, context, target, listeners, evaluate: (expression: string) => runInNewContext(expression, context), send: (_: string, { type }: { type: string }) => {
    events.push(type);
    if (type === 'mouseWheel' && fault === 'scroll') top = 120;
    if (type === 'mouseMoved') hover = fault !== 'hover';
    if (type === 'mousePressed' && fault === 'miss') covered = true;
    const emit = (name: string) => listeners.get(name)?.({ type: name, target, isTrusted: fault !== 'untrusted', button: 0 });
    if (type === 'mousePressed') emit('mousedown');
    if (type === 'mouseReleased') { emit('mouseup'); emit('click'); }
    if (type === 'mouseWheel') emit('wheel');
  } };
}

it.each(['', 'scroll'])('presses the reached control exactly once (%s)', async fault => {
  const page = surface(fault);
  await pressShort(page, 'button');
  expect(page.events).toEqual([...(fault ? ['mouseWheel'] : []), 'mouseMoved', 'mousePressed', 'mouseReleased']);
});

it.each([['focus', 'focus'], ['cover', 'occluded'], ['outside', 'outside'], ['clipped', 'outside'], ['blocked', 'unreachable'],
  ['miss', 'pressed-miss'], ['hover', 'hover'], ['untrusted', 'untrusted']])('refuses %s at the same control', async (fault, reason) => {
  const page = surface(fault);
  await expect(pressShort(page, 'button')).rejects.toThrow(reason);
  expect(page.events.filter(event => event === 'mousePressed')).toHaveLength(['miss', 'untrusted'].includes(fault) ? 1 : 0);
  if (fault === 'miss') expect(page.events).not.toContain('mouseReleased');
  if (fault === 'blocked') expect(page.events).toContain('mouseWheel');
});

const { connectProduct, guestPickerPolicy, pickNative } = await import(new URL('../../e2e/short-process.mjs', import.meta.url).href);
const checkout = await realpath(new URL('../..', import.meta.url));

function desktop(outcome: string, closeCommands: unknown[] = [], trace: unknown[] = []) {
  const stdout = new PassThrough(), stderr = new PassThrough();
  const commands = new PassThrough(), replies = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    pid: 123, stdout, stderr, stdio: [null, stdout, stderr, commands, replies],
    kill: () => { child.emit('close', null, 'SIGKILL'); return true; },
  });
  let attached = false;
  commands.on('data', (chunk: Buffer) => {
    const { id, method, params, sessionId } = JSON.parse(chunk.toString().slice(0, -1));
    trace.push({ method, params, sessionId });
    if (outcome === 'disconnect') { child.emit('close', 0, null); return; }
    if (method === 'Target.getTargets') {
      const page = { type: 'page', targetId: outcome === 'no-id' ? '' : 'managed', attached };
      const targetInfos = [{ type: 'worker', targetId: 'other', attached: false }];
      if (outcome === 'ambiguous' || (attached && outcome === 'early-extra')) targetInfos.push({ ...page, targetId: 'extra' });
      if (attached && outcome === 'early-swap') page.targetId = 'different';
      if (attached && outcome === 'early-detach') page.attached = false;
      if (!attached || outcome !== 'early-missing') targetInfos.push(page);
      if (attached && outcome === 'early-race') stderr.write('AI7_CLOSE/before-quit\n');
      if (attached && outcome === 'early-disconnect') { child.emit('close', 0, null); return; }
      replies.write(JSON.stringify({ id, result: { targetInfos } }) + '\0');
      return;
    }
    if (method !== 'Target.closeTarget') {
      const result = method === 'Target.attachToTarget' ? { sessionId: outcome === 'unattached' ? null : 'one' } : { result: { value: true } };
      replies.write(JSON.stringify({ id, sessionId, result }) + '\0');
      if (method === 'Target.attachToTarget') {
        attached = true;
        if (outcome === 'early-close') child.emit('close', 0, null);
        if (outcome === 'early-exit') Object.assign(child, { exitCode: 0 });
        if (outcome === 'early-marker') stderr.write('AI7_CLOSE/service-exited\n');
      }
      return;
    }
    closeCommands.push({ params, sessionId });
    if (outcome === 'command-error') replies.write(JSON.stringify({ id, error: { message: 'arbitrary' } }) + '\0');
    else if (outcome !== 'no-reply') {
      const success = outcome === 'no-success' ? undefined : outcome === 'string-success' ? 'true' : outcome !== 'denied';
      replies.write(JSON.stringify({ id, sessionId: outcome === 'wrong-session' ? 'one' : undefined, result: { success } }) + '\0');
    }
    const finish = () => {
      if (outcome !== 'missing') for (const step of ['before-quit', 'close-risk-allowed', 'stop-entry', 'service-stop-entry',
        'service-shutdown-request', 'service-shutdown-answer', 'service-input-ended', 'service-exited', 'service-stop-complete',
        'stop-complete', 'app-quit', 'quit-ready', 'will-quit']) {
        if (outcome === 'missing-' + step) {
          stdout.write('AI7_CLOSE/' + step + '\n');
          stderr.write('AI7_CLOSE/' + step + '/arbitrary\n');
        } else stderr.write('AI7_CLOSE/' + step + '\n');
      }
      if (outcome === 'forced') stderr.write('AI7_CLOSE/service-force\n');
      if (outcome.startsWith('failure-')) stderr.write('AI7_CLOSE/' + outcome.slice(8) + '\n');
      if (outcome === 'stop-timeout') stderr.write('AI7_CLOSE/service-force\nAI7_CLOSE/service-stop-timeout\nAI7_CLOSE/app-exit\n');
      child.emit('close', outcome === 'nonzero' || outcome === 'stop-timeout' ? 1 : 0, outcome === 'signal' ? 'SIGTERM' : null);
    };
    if (outcome === 'drain') {
      replies.end();
      child.emit('exit', 0, null);
      setImmediate(finish);
    } else finish();
  });
  const product = connectProduct(child);
  if (outcome === 'early') child.emit('close', 1, null);
  else stdout.write('AI7_READY\n');
  return product;
}

it('needs acknowledged service shutdown and the original process exit, even after CDP accepts close', async () => {
  for (const outcome of ['clean', 'forced', 'missing', 'nonzero']) {
    const product = desktop(outcome);
    await product.ready();
    if (outcome === 'clean') await expect(product.close()).resolves.toBeUndefined();
    else await expect(product.close()).rejects.toThrow('exit');
  }
  await expect(desktop('disconnect').ready()).rejects.toThrow('disconnect');
});

it('waits for the original child and its stderr after the browser pipe ends', async () => {
  const commands: unknown[] = [];
  const trace: unknown[] = [];
  const product = desktop('drain', commands, trace);
  await product.ready();
  const lines: string[] = [];
  const status = await runShort('pr-smoke', '1440x900', async ({ viewport, step, at }: Trace) => {
    viewport(1424, 861);
    for (const action of smoke.slice(0, -1)) step(action);
    await product.close(at);
    step('exit');
  }, (line: string) => lines.push(line));
  expect(trace).toStrictEqual([
    { method: 'Target.getTargets', params: {}, sessionId: undefined },
    { method: 'Target.attachToTarget', params: { targetId: 'managed', flatten: true }, sessionId: undefined },
    { method: 'Target.getTargets', params: {}, sessionId: undefined },
    { method: 'Target.closeTarget', params: { targetId: 'managed' }, sessionId: undefined },
  ]);
  expect(commands).toHaveLength(1);
  expect(acceptsShort('pr-smoke', '1440x900', { status, lines })).toBe(true);
});

it.each([
  ['early-close', 'disconnect-d44'], ['early-exit', 'disconnect-d44'], ['early-marker', 'disconnect-d44'],
  ['early-missing', 'disconnect-d44'], ['early-swap', 'disconnect-d44'], ['early-extra', 'disconnect-d44'],
  ['early-detach', 'disconnect-d44'], ['early-race', 'disconnect-d44'], ['early-disconnect', 'disconnect-d44'],
  ['no-success', 'exit-d45'], ['denied', 'exit-d45'], ['string-success', 'exit-d45'], ['wrong-session', 'input-d45'],
  ['no-reply', 'disconnect-d45'], ['command-error', 'input-d45'], ['nonzero', 'exit-d46'], ['signal', 'exit-d46'],
  ['missing-service-shutdown-answer', 'exit-d47'], ['missing-service-exited', 'exit-d48'],
  ['missing-service-stop-complete', 'exit-d49'], ['missing-stop-complete', 'exit-d50'], ['missing-will-quit', 'exit-d51'],
  ['failure-service-shutdown-failed', 'exit-d52'], ['failure-service-faulted', 'exit-d53'], ['forced', 'exit-d54'],
  ['stop-timeout', 'exit-d55'], ['failure-app-exit', 'exit-d56'], ['failure-close-risk-blocked', 'exit-d57'],
  ['failure-service-already-stopped', 'exit-d58'],
] as const)('keeps a failed original close out of the review receipt (%s)', async (outcome, expected) => {
  const commands: unknown[] = [];
  const product = desktop(outcome, commands);
  await product.ready();
  const lines = await refused(async ({ viewport, step, at }) => {
    viewport(1424, 861);
    for (const action of [...smoke.slice(0, 4), 'history', 'resume', 'commission', ...smoke.slice(4, -1), 'return']) step(action);
    await product.close(at);
    step('exit');
  }, '1424x861/fail/' + expected, 'short-review');
  expect(commands).toHaveLength(outcome.startsWith('early-') ? 0 : 1);
  expect(lines.at(-3)).toBe('SHORT_SKIP/short-review/not-completed/1');
});

const { localAuthority, locatedMark, finishEdit, recoverJournal, compose, importSample, inspectCommission, openLocalSheet, previewLocal, startLocal } =
  await import(new URL('../../e2e/short-scenes.mjs', import.meta.url).href);
const { SIDEBAR, IMPORT_LANDING, SAME_START, importHistory } =
  await import(new URL('../../e2e/short-navigation.mjs', import.meta.url).href);

it('stops before release on a lost authorization, a second down or a synthetic extra click', async () => {
  for (const fault of ['authority', 'double', 'script']) {
    const page = surface();
    const send = page.send;
    page.send = (method, event) => {
      send(method, event);
      if (event.type !== 'mousePressed') return;
      const type = fault === 'double' ? 'mousedown' : 'click';
      if (fault === 'authority') Object.assign(page.context.window, { denied: true });
      else page.listeners.get(type)?.({ type, target: page.target, button: 0, isTrusted: fault === 'double' });
    };
    await expect(pressShort(page, 'button', '!window.denied')).rejects.toThrow(fault === 'authority' ? 'authorize' : 'untrusted');
    expect(page.events).toEqual(['mouseMoved', 'mousePressed']);
  }
});

// Drive the real group/link and history actions through the same CDP surface.
// An already expanded group must not be toggled and a wrong panel cannot be used.
function controlsSurface() {
  const page = surface();
  const presses: string[] = [];
  let hovered = '';
  const control = (textContent: string) => ({
    ...page.target, textContent, disabled: false, closest: () => null, querySelector: () => ({ textContent }), getAttribute: () => null,
    matches(selector: string) {
      const match = page.target.matches(selector);
      if (match) hovered = textContent;
      return match;
    },
  });
  const send = page.send;
  page.send = (method, event) => {
    send(method, event);
    if (event.type === 'mouseReleased') presses.push(hovered);
  };
  return { page, control, presses };
}

it.each(['collapsed', 'expanded', 'other-panel', 'wrong-book', 'brief-loading', 'task-loading'])('visits the imported Book through its own group (%s)', async fault => {
  const { page, control, presses } = controlsSurface();
  const header = { ...control('书本档案'), getAttribute: (key: string) => key === 'aria-controls' ? 'archive'
    : key === 'aria-expanded' ? String(fault === 'expanded' || presses.includes('书本档案')) : null };
  const link = control('工作概览'), summary = control('导入记录'), record = control('稿件导入记录');
  const reading = fault === 'brief-loading' || fault === 'task-loading';
  const book = {
    dataset: { bookId: fault === 'wrong-book' ? 'other' : 'one' },
    querySelector(selector: string) {
      if (selector === '[data-brief-version]' && fault === 'brief-loading') return null;
      if (selector === '[data-task-authorization-book-id]' && fault !== 'task-loading') return null;
      if (selector === '[data-task-authorization-state]') return null;
      return {};
    },
  };
  const history = { get open() { return presses.includes('导入记录'); }, closest: () => book };
  Object.assign(page.context.window, { __importStart: { book: 'one' } });
  Object.assign(page.context.document, {
    documentElement: { dataset: {} }, querySelectorAll: () => [header],
    getElementById: () => ({ contains: (node: unknown) => node === link && fault !== 'other-panel' }),
    querySelector: (selector: string) => {
      if (selector.includes('data-nav-group="records"')) return header;
      if (selector === SIDEBAR.section('overview')) return link;
      if (selector.endsWith('summary')) return summary;
      if (selector.endsWith('history')) return history;
      return history.open && (!selector.endsWith('h3') || presses.includes('稿件导入记录')) ? record : null;
    },
  });
  let now = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now += 30_001);
  try {
    const visit = importHistory(page, { detail: true });
    if (reading || fault === 'other-panel' || fault === 'wrong-book') await expect(visit).rejects.toThrow(fault === 'other-panel' ? 'navigation' : 'history');
    else await visit;
  } finally { clock.mockRestore(); }
  expect(presses).toEqual(fault === 'other-panel' ? ['书本档案'] : (reading || fault === 'wrong-book') ? ['书本档案', '工作概览']
    : [...(fault === 'expanded' ? [] : ['书本档案']), '工作概览', '导入记录', '稿件导入记录']);
});

function editorSurface() {
  const { page, control, presses } = controlsSurface();
  const first = { ...control(''), dataset: { blockId: 'first' } };
  const position = control('第 1 段'), notice = control('稿件已导入');
  const rail = { dataset: { windowPosition: '0' } };
  const pane = { ...control(''), querySelector: () => first };
  const root = { dataset: { bookId: 'one' }, querySelector: (selector: string) =>
    selector === '.editor-position' ? position : selector === '#manuscript-position' ? rail
      : selector.includes('data-import-commit-id') ? notice : selector === '.editor-window' ? pane : null };
  const panel = { get hidden() { return presses.length !== 1; } };
  const lead = { ...control('全面审阅'), getAttribute: (key: string) => key === 'aria-expanded' ? String(!panel.hidden) : null };
  const close = control('关闭工作台'), line = control('简报'), title = control('全面审阅');
  const sheet = { ...control(''), checkVisibility: () => !panel.hidden };
  const start = { ...control('开始全面审阅'), disabled: true };
  const document = Object.assign(page.context.document, {
    get activeElement() { return lead; },
    querySelectorAll: () => [lead],
    querySelector: (selector: string) => {
      if (selector.includes('editor-shell')) return root;
      if (selector.endsWith('aside#manuscript-workbench')) return panel;
      if (selector.includes('workbench-close')) return selector.includes('.workbench-tabs > button') ? close : null;
      if (selector.includes('workbench-title')) return title;
      if (selector.includes('commission-action')) return start;
      if (selector.includes('workbench-surface')) return presses.length > 0 ? sheet : null;
      return selector.includes('lead-line') ? line : lead;
    },
  });
  return { page, control, presses, first, position, notice, rail, root, document, line, panel, title };
}

it.each([
  ['default', null, ['导入']], ['choose', null, ['作为首份稿件导入', '导入']],
  ['relation', 'import-d84', ['作为首份稿件导入']], ['covered', 'occluded-d85', []], ['wrong-book', 'authorize-d85', []],
  ['degraded', 'import-d86', ['导入']], ['clipped', 'import-d87', ['导入']],
] as const)(
  'imports the clean sample once through the primary action (%s)', async (fault, reason, expected) => {
    const { page, control, presses, document, first, notice } = editorSurface();
    const relation = { ...control('作为首份稿件导入'), get checked() {
      return fault !== 'relation' && (fault !== 'choose' || presses.includes('作为首份稿件导入'));
    } };
    const commit = control('导入');
    if (fault === 'covered') commit.contains = () => false;
    if (fault === 'clipped') first.getBoundingClientRect = () => ({ ...page.target.getBoundingClientRect(), top: 115, bottom: 145 });
    const receipt = { querySelector: (selector: string) => selector.includes('strong') ? notice
      : selector.includes('initial-import-record') ? control(fault === 'degraded' ? '检查导入记录' : '查看导入记录') : null };
    const query = document.querySelector;
    Object.assign(document, { querySelector: (selector: string) => {
      if (selector === '#import-book option:checked') return { dataset: { importTargetChoice: fault === 'wrong-book' ? 'existing-book' : 'new-book' } };
      if (selector.endsWith('#book-title')) return { value: 'sample1' };
      if (selector.includes('data-import-relationship')) return relation;
      if (selector === '[data-screen="title"] .import-page-actions .button-row > button.primary') return commit;
      if (selector.endsWith('[data-import-commit-id]')) return presses.includes('导入') ? receipt : null;
      if (selector.includes('editor-shell')) return query(selector);
      return null;
    } });
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now += 180_001);
    try {
      if (reason === null) {
        await importSample(page, () => {});
        expect(page.evaluate(SAME_START)).toBe(true);
      } else {
        const lines = await refused(async ({ viewport, step, at }) => {
          viewport(1424, 861); step('launch'); step('interactive');
          await importSample(page, at);
        }, '1424x861/fail/' + reason, 'short-review');
        expect(lines.at(-3)).toBe('SHORT_SKIP/short-review/not-completed/15');
      }
      expect(presses).toEqual(expected);
    } finally { clock.mockRestore(); }
  });

it('pins the visible start, refuses a different book, position or block and accepts a restored place', () => {
  const { page, first, position, notice, rail, root } = editorSurface();
  notice.textContent = '';
  expect(page.evaluate(IMPORT_LANDING)).toBe(false);
  notice.textContent = '稿件已导入';
  rail.dataset.windowPosition = '300';
  expect(page.evaluate(IMPORT_LANDING)).toBe(false);
  rail.dataset.windowPosition = '0';
  expect(page.evaluate(IMPORT_LANDING)).toBe(true);
  root.dataset.bookId = 'other';
  expect(page.evaluate(SAME_START)).toBe(false);
  root.dataset.bookId = 'one';
  position.textContent = '第 2 段';
  expect(page.evaluate(SAME_START)).toBe(false);
  position.textContent = '第 1 段';
  first.dataset.blockId = 'other';
  expect(page.evaluate(SAME_START)).toBe(false);
  first.dataset.blockId = 'first';
  first.checkVisibility = () => false;
  expect(page.evaluate(SAME_START)).toBe(false);
  first.checkVisibility = () => true;
  expect(page.evaluate(SAME_START)).toBe(true);
});

it.each(['ok', 'duplicate', 'blank', 'title', 'stuck', 'focus'])('inspects the commission without authorizing a full review (%s)', async fault => {
  const { page, presses, document, line, panel, title } = editorSurface();
  expect(page.evaluate(IMPORT_LANDING)).toBe(true);
  if (fault === 'duplicate') Object.assign(document, { querySelectorAll: () => [{}, {}] });
  if (fault === 'blank') line.textContent = ' ';
  if (fault === 'title') title.textContent = '审阅进度';
  if (fault === 'stuck') Object.defineProperty(panel, 'hidden', { get: () => presses.length === 0 });
  if (fault === 'focus') Object.assign(document, { activeElement: null });
  let now = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now += 30_001);
  try {
    if (fault === 'ok') await inspectCommission(page);
    else await refused(async ({ at, viewport, step }) => {
      viewport(1424, 861);
      for (const action of [...smoke.slice(0, 4), 'history', 'resume']) step(action);
      await inspectCommission(page, at);
    }, '1424x861/fail/commission-d' + (['duplicate', 'blank'].includes(fault) ? 92 : fault === 'title' ? 93 : 94), 'short-review');
  } finally { clock.mockRestore(); }
  expect(presses).toEqual(['duplicate', 'blank'].includes(fault) ? [] : fault === 'title' ? ['全面审阅'] : ['全面审阅', '关闭工作台']);
});

it('opens more before pressing the local-only choice and stops at the sheet', async () => {
  const { page, control, presses } = controlsSurface();
  const summary = control('更多'), start = control('开始审阅');
  const local = { ...control('本地文字检查'), checkVisibility: () => presses.includes('更多') };
  Object.assign(page.context.document, { querySelector: (selector: string) =>
    selector.endsWith('summary') ? summary : selector.includes('new-local-check') ? local
      : selector.includes('start') ? start : { open: false } });
  await openLocalSheet(page);
  expect(presses).toEqual(['更多', '本地文字检查']);
});

it.each(['fresh', 'prior', 'repeat', 'changed'])('checks the local boundary at preview and start (%s)', async mode => {
  const { page, control, presses } = controlsSurface();
  const toggle = control('先看计划'), start = control('开始审阅'), send = control('只在本机读取，不发送任何内容。');
  const sheet = {
    querySelectorAll: () => [{ value: 'local-text-check' }],
    querySelector: (selector: string) => selector.includes('scope') ? { value: 'whole' }
      : selector.includes('consequence') ? send : selector.includes('start') ? start : { hidden: false },
  };
  Object.assign(page.context.document, { querySelector: (selector: string) => {
    if (selector.includes('review-workspace-card')) return mode === 'fresh' ? {} : null;
    if (selector.includes('review-sheet[open]')) return sheet;
    if (selector.includes('estimate[open]')) return presses.length === 1 ? {} : null;
    if (selector.includes('data-toast')) return presses.length === 1 ? { textContent: '已显示审阅估计。' } : null;
    return selector.includes('start') ? start : selector.includes('consequence') ? send : toggle;
  } });
  const options = { repeat: mode === 'repeat' || mode === 'changed' };
  if (mode === 'prior') {
    await expect(previewLocal(page)).rejects.toThrow('authorize');
    expect(presses).toEqual([]);
    return;
  }
  await previewLocal(page, options);
  expect(presses).toEqual(['先看计划', '先看计划']);
  if (mode === 'changed') {
    send.textContent = '';
    await expect(startLocal(page, options)).rejects.toThrow('authorize');
    expect(presses).toHaveLength(2);
  } else {
    await startLocal(page, options);
    expect(presses).toEqual(['先看计划', '先看计划', '开始审阅']);
  }
});

async function refused(perform: (trace: Trace) => Promise<void>, end: string, layer = 'pr-smoke') {
  const lines: string[] = [];
  expect(await runShort(layer, '1440x900', perform, (line: string) => lines.push(line))).toBe(1);
  expect(lines.filter(line => line.startsWith('SHORT_DONE/'))).toEqual([`SHORT_DONE/${layer}/1440x900/${end}`]);
  expect(lines.join()).not.toContain('arbitrary');
  expect(acceptsShort(layer, '1440x900', { status: 0, lines })).toBe(false);
  return lines;
}

it('distinguishes readiness, single page identity, attachment and an unreadable viewport', async () => {
  for (const [fault, reason] of [['early', 'disconnect-d01'], ['ambiguous', 'launch-d02'], ['no-id', 'launch-d02'], ['unattached', 'launch-d03']] as const) {
    await refused(({ at }) => desktop(fault).ready(at), 'unknown/fail/' + reason);
  }
  await refused(async ({ viewport }) => viewport(NaN, 861), 'unknown/fail/viewport-d05');
});

it('keeps diagnostics closed, local to one action and absent from both expected refusals', async () => {
  for (const [point, reason, expected] of [
    ['arbitrary', 'compose', 'compose'], ['constructor', 'compose', 'compose'], ['menuOpen', 'arbitrary', 'unexpected'],
    ['productReady', 'launch', 'launch-d04'], ['selectedBook', 'import', 'import-d09'], ['menuOpen', 'timeout', 'timeout-d11'],
    ['editorOpen', 'open', 'open-d88'], ['overview', 'navigation', 'navigation-d89'],
    ['historyRecord', 'history', 'history-d90'], ['resume', 'resume', 'resume-d91'],
    ['menuOpen', 'occluded', 'occluded'], ['menuOpen', 'not-recovered', 'not-recovered'],
  ] as const) {
    await refused(async ({ at }) => { at(point); throw new ShortFailure(reason); }, 'unknown/fail/' + expected);
  }
  for (const reason of ['occluded', 'unexpected']) {
    await refused(async ({ at }) => { at('recoveryJournal'); throw new ShortFailure(reason); }, 'unknown/fail/' + reason + '-d64', 'probe-recovery');
  }
  await refused(async ({ viewport, step, at }) => {
    viewport(1424, 861);
    at('productReady');
    step('launch');
    throw new ShortFailure('focus');
  }, '1424x861/fail/focus');
});

it('limits RemoteSigned to the reviewed native picker on the background guest entry point', async () => {
  const root = 'C:\\ai7\\harness';
  const entry = root + '\\e2e\\run-short.mjs';
  const script = await readFile(new URL('../../e2e/short-picker.ps1', import.meta.url));
  for (const layer of ['short-edit', 'probe-interrupted', 'probe-recovery']) {
    const args = [entry, layer];
    expect(guestPickerPolicy(root, args, script)).toEqual(['-ExecutionPolicy', 'RemoteSigned']);
    expect(() => guestPickerPolicy(root, args, Buffer.concat([script, Buffer.from(' ')]))).toThrow();
    expect(guestPickerPolicy(root + '-other', args, script)).toEqual([]);
    expect(guestPickerPolicy(root, [entry.replace('short.', 'short-ci.'), layer], script)).toEqual([]);
    expect(guestPickerPolicy(root, [...args, 'extra'], script)).toEqual([]);
  }
  expect(guestPickerPolicy(root, [entry, 'short-review'], script)).toEqual([]);
  expect(guestPickerPolicy(root, [entry, 'pr-smoke'], script)).toEqual([]);
});

it('separates picker launch, script entry, limits and admitted exits without forwarding child output', async () => {
  for (const [started, receipt, error, code] of [
    [false, '', { code: 'EACCES' }, 30], [false, '', null, 71], [false, '', { code: 'ENOENT' }, 72],
    [true, '', { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', killed: true }, 73],
    [true, '', { killed: true }, 32], [true, '', { killed: true, signal: 'SIGTERM' }, 74],
    [true, '', { code: 1 }, 75], [true, '', { code: 35 }, 76],
    [true, '184805', { code: 1 }, 77], [true, '', { signal: 'SIGTERM' }, 78],
    [true, '184805arbitrary', { code: 35 }, 79], [true, '184805', { code: '35' }, 31],
    ...Array.from({ length: 11 }, (_, i) => [true, '184805', { code: i + 33 }, i + 33] as const),
    ...[59, 60, 61, 62].map(code => [true, '184805', { code }, code] as const),
  ] as const) {
    const run = vi.fn((_path, _args, _options, done) => {
      if (!error) throw new Error('arbitrary');
      const child = new EventEmitter();
      queueMicrotask(() => {
        if (started) child.emit('spawn');
        done({ ...error, message: 'arbitrary', stderr: 'arbitrary' }, Buffer.from(receipt), 'arbitrary');
      });
      return child;
    });
    const env = { SystemRoot: checkout };
    const lines = await refused(async ({ viewport, step, at }) => {
      viewport(1424, 861);
      step('launch');
      step('interactive');
      await pickNative(run, checkout, 123, env, at);
    }, '1424x861/fail/picker-d' + code, 'short-edit');
    expect(run).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledWith(expect.any(String),
      ['-NoProfile', '-NonInteractive', '-File', expect.stringMatching(/short-picker\.ps1$/), '123', '选择要导入的稿件文件'],
      expect.objectContaining({ env, windowsHide: true, timeout: 30_000, maxBuffer: 1024 }), expect.any(Function));
    expect(lines.at(-3)).toBe('SHORT_SKIP/short-edit/not-completed/10');
  }
});

it('does not turn a clean picker process into evidence of a selected manuscript', async () => {
  const run = vi.fn((_path, _args, _options, done) => {
    const child = new EventEmitter();
    queueMicrotask(() => { child.emit('spawn'); done(null, Buffer.from('184805')); });
    return child;
  });
  const lines = await refused(async ({ viewport, step, at }) => {
    viewport(1424, 861);
    step('launch');
    step('interactive');
    await pickNative(run, checkout, 123, { SystemRoot: checkout }, at);
  }, '1424x861/fail/incomplete', 'short-edit');
  expect(run).toHaveBeenCalledOnce();
  expect(lines).not.toContain('SHORT_STEP/short-edit/native-picker');
});

it('categorizes only an unambiguous type on the original pre-entry failure and can recover on the same invocation', async () => {
  for (const [name, code, encoding = 'utf8'] of [
    ['PSSecurityException', 80], ['ParameterBindingException', 81], ['ParseException', 82],
    ['CommandNotFoundException', 83], ['[System.Management.Automation.PSSecurityException]', 80],
    ['PrefixPSSecurityException', 75], ['PSSecurityException.ps1', 75],
    ['PSSecurityException ParseException', 75], ['UnauthorizedAccess', 29],
    ['SecurityError: (:) [], PSSecurityException\r\nUnauthorizedAccess', 80, 'utf16le'],
    ['SecurityError: (:) [], UnauthorizedAccess', 29, 'utf16le'],
    ['NamedParameterNotFound,short-picker.ps1', 81, 'utf16le'], ['PositionalParameterNotFound', 81],
    ['ParserError: (:) [], UnexpectedToken', 82, 'utf16le'], ['PathNotFound', 83, 'utf16le'],
    ['SecurityError ParseException', 75, 'utf16le'], ['UnauthorizedAccess.ps1', 75, 'utf16le'],
  ] as const) {
    let reject = true;
    let discarded = false;
    const run = vi.fn((_path, _args, _options, done) => {
      const child = new EventEmitter();
      queueMicrotask(() => {
        child.emit('spawn');
        const bytes = Buffer.from('arbitrary : ' + name + '\r\n', encoding);
        done(reject ? { code: 1, message: 'arbitrary' } : null, Buffer.from(reject ? '' : '184805'), bytes);
        discarded = bytes.every(byte => byte === 0);
      });
      return child;
    });
    const pick = (at: Trace['at']) => pickNative(run, checkout, 123, { SystemRoot: checkout }, at);
    await refused(async ({ at }) => pick(at), 'unknown/fail/picker-d' + code, 'short-edit');
    expect(discarded).toBe(true);
    reject = false;
    const report = vi.fn();
    await expect(pick(report)).resolves.toBeUndefined();
    expect(report).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(2);
    expect(isDeepStrictEqual(run.mock.calls[1]?.slice(0, 3), run.mock.calls[0]?.slice(0, 3))).toBe(true);
  }
});

it('refuses the wrong picker root or missing launcher environment before calling the child', async () => {
  const run = vi.fn(() => { throw new Error('arbitrary'); });
  await refused(({ at }) => pickNative(run, checkout + '/other', 123, { SystemRoot: checkout }, at), 'unknown/fail/picker-d27', 'short-edit');
  await refused(({ at }) => pickNative(run, checkout, 123, {}, at), 'unknown/fail/picker-d28', 'short-edit');
  expect(run).not.toHaveBeenCalled();
});

// Exercise the actual waits against a stalled menu, mode change, IME or journal.
function editSurface(fault: string, trustedEnd = fault !== 'untrusted-end') {
  const page = surface();
  const inputs: string[] = [];
  const dataset = { inputMode: 'reading-revision', composing: 'false', journalSequence: '1', editorPersistence: 'confirmed', bookId: 'one' };
  let textNode = {};
  const makeBlock = (blockId: string) => ({ ...page.target, dataset: { blockId },
    contains: (node: unknown) => node === page.target || node === textNode });
  let block = makeBlock('one');
  const other = makeBlock('two');
  let paragraphs = [block, other];
  const editor = Object.assign(page.target, { dataset, ...page.context.window, querySelectorAll: () => paragraphs });
  let clicks = 0, anchorOffset = 0;
  let removed: () => void;
  let current: typeof editor | null = editor;
  const document = { ...page.context.document, activeElement: editor, documentElement: { dataset: { ai7CloseRisk: 'false' } },
    createTreeWalker: () => { let first = true; return { nextNode: () => { if (!first) return null; first = false; return textNode; } }; },
    evaluate: (expression: string) => {
      if (expression.startsWith('contains(')) return { booleanValue: fault === 'existing' };
      if (expression.startsWith('substring(')) return { booleanValue: fault !== 'wrong-position' };
      return { booleanValue: expression.startsWith('not(contains(substring-after(') && fault !== 'duplicate' };
    },
    querySelector: (selector: string) => selector.includes('p[data-block-id] + p[data-block-id]') ? paragraphs[0]
      : selector === '.edit-method-menu[open]' && (clicks < 1 || fault === 'menu') ? null : current };
  let away = false;
  const context = { ...page.context, document, XPathResult: { BOOLEAN_TYPE: 3 }, NodeFilter: { SHOW_TEXT: 4 },
    MutationObserver: class {
      constructor(callback: (records: object[]) => void) { removed = () => callback([{ removedNodes: [editor] }]); }
      observe() {}
      disconnect() {}
    },
    getSelection: () => ({ anchorNode: away ? other : textNode, anchorOffset, isCollapsed: true, getRangeAt: () => ({}) }) };
  const emit = (type: string, data: string, trusted = true, composing = true) =>
    page.listeners.get(type)?.({ type, target: fault === 'other-target' ? other : editor, data, isTrusted: trusted, isComposing: composing, inputType: 'insertCompositionText' });
  return {
    inputs,
    evaluate: (expression: string) => runInNewContext(expression, context),
    send(method: string, event: { type: string; code: string; modifiers: number; text: string }) {
      if (method === 'Input.dispatchMouseEvent') {
        page.send(method, event);
        if (event.type === 'mouseReleased' && ++clicks === 2 && fault !== 'mode') dataset.inputMode = 'direct-edit';
        if (clicks === 3 && fault === 'wrong-click') block.dataset.blockId = 'wrong';
      } else if (method === 'Input.dispatchKeyEvent') {
        page.listeners.get(event.type === 'rawKeyDown' ? 'keydown' : 'keyup')?.({ isTrusted: true, code: event.code, ctrlKey: event.modifiers === 2 });
        if (event.code === 'KeyS') {
          if (fault !== 'journal') dataset.journalSequence = '2';
          if (fault === 'pending') dataset.editorPersistence = 'pending';
          if (fault === 'risk') document.documentElement.dataset.ai7CloseRisk = 'true';
        }
      } else if (method === 'Input.imeSetComposition' && fault !== 'start') {
        inputs.push(event.text);
        dataset.composing = 'true';
        emit('compositionstart', '', fault !== 'fake-start');
        if (fault === 'early-end') emit('compositionend', event.text, trustedEnd);
        if (fault !== 'update') emit('compositionupdate', event.text, fault !== 'fake-update');
        emit('beforeinput', event.text, fault !== 'fake-preedit', fault !== 'preedit-kind');
        emit('input', event.text, fault !== 'fake-preedit-input');
      } else if (method === 'Input.insertText') {
        inputs.push(event.text);
        dataset.composing = fault === 'end' || fault === 'still-open' ? 'true' : fault === 'unknown' ? 'arbitrary' : 'false';
        if (fault === 'missing') current = null;
        if (fault === 'replaced') current = { ...editor };
        if (fault === 'observer') Object.assign(context.window, { __shortIME: [] });
        if (fault === 'switch') removed();
        if (fault === 'new-dom') {
          block = makeBlock('one');
          paragraphs = [other, block];
        }
        if (fault === 'wrong-id') block.dataset.blockId = 'wrong';
        if (fault === 'duplicate-id') paragraphs.push(makeBlock('one'));
        if (fault === 'blur') page.listeners.get('blur')?.({ target: editor });
        away = fault === 'transient';
        if (fault !== 'missing-before') emit('beforeinput', fault === 'wrong-before' ? 'arbitrary' : event.text, fault !== 'fake-commit-before');
        if (fault === 'premature') emit('compositionend', event.text, trustedEnd);
        away = false;
        textNode = {};
        anchorOffset = event.text.length + (fault === 'offset' ? 1 : 0);
        emit('input', fault === 'data' ? 'arbitrary' : event.text, fault !== 'fake-commit', fault !== 'commit-kind');
        if (fault === 'repeat-input') emit('input', event.text);
        if (fault.endsWith('window')) document.hasFocus = () => false;
        if (fault.endsWith('editor')) document.activeElement = { ...editor };
        if (!fault.startsWith('end') && !['observer', 'missing', 'replaced'].includes(fault)) {
          if (fault !== 'premature') emit('compositionend', fault === 'wrong-end' ? 'arbitrary' : event.text, trustedEnd);
          if (fault === 'later') emit('compositionend', event.text);
          if (fault === 'sequence') runInNewContext('window.__shortIME.reverse()', context);
          // Focus at delivery must not be inferred from a later poll.
          document.hasFocus = () => true;
          document.activeElement = editor;
        }
      }
    },
  };
}

it('composes distinct preedit text and commits the original candidate once', async () => {
  const page = editSurface('');
  await compose(page, { at: () => {}, step: () => {} });
  expect(page.inputs).toHaveLength(2);
  expect(page.inputs[0] !== page.inputs[1]).toBe(true);
  expect(page.inputs[1] === '短程核对…定位成功。').toBe(true);
});

it('recognizes a replacement paragraph with the same unique identity, but refuses a changed click identity', async () => {
  const trace = { at: () => {}, step: () => {} };
  await expect(compose(editSurface('wrong-click'), trace)).rejects.toThrow('focus');
  await expect(compose(editSurface('new-dom'), trace)).resolves.toEqual({ book: 'one', journal: 2, endTrusted: true });
});

it('separates all three compose waits, first composition and save without adding steps', async () => {
  let now = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now += 30_001);
  try {
    for (const [fault, reason] of [['menu', 'compose-d11'], ['mode', 'compose-d13'], ['start', 'compose-d21'],
      ['observer', 'compose-d23'], ['missing', 'compose-d23'], ['replaced', 'compose-d23'], ['switch', 'compose-d23'],
      ['end', 'compose-d96'], ['end-closed', 'compose-d96'], ['end-window', 'compose-d96'], ['end-editor', 'compose-d96'],
      ['still-open', 'compose-d97'], ['unknown', 'compose-d97'],
      ...['update', 'fake-start', 'fake-update', 'fake-preedit', 'preedit-kind', 'early-end'].map(fault => [fault, 'compose-d21'] as const),
      ...['lost-window', 'lost-editor', 'sequence', 'blur', 'offset', 'premature', 'wrong-before', 'wrong-end',
        'missing-before', 'fake-commit', 'repeat-input', 'commit-kind', 'data', 'existing', 'wrong-position', 'duplicate',
        'wrong-id', 'duplicate-id', 'transient', 'other-target'].map(fault => [fault, 'compose-d99'] as const),
      ['pending', 'saved-d68'], ['risk', 'saved-d69'], ['journal', 'saved-d70']] as const) {
      const lines = await refused(async trace => {
        trace.viewport(1424, 861);
        smoke.slice(0, 4).forEach(trace.step);
        await compose(editSurface(fault), trace);
      }, '1424x861/fail/' + reason);
      expect(lines.at(-3)).toBe('SHORT_SKIP/pr-smoke/not-completed/' + (reason.startsWith('saved-') ? 8 : 9));
    }
    const steps: string[] = [];
    expect(await compose(editSurface(''), { at: () => {}, step: (name: string) => steps.push(name) })).toEqual({ book: 'one', journal: 2, endTrusted: true });
    expect(steps).toEqual(['compose', 'saved']);
  } finally { clock.mockRestore(); }
});

it.each(['short-review', 'pr-smoke', 'short-edit'])('requires independent ordered commit evidence even when Blink ends with trust unset on %s', async layer => {
  let now = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now += 30_001);
  try {
    const prefix = layer === 'short-edit' ? ['launch', 'interactive', 'native-picker', 'import', 'open']
      : layer === 'short-review' ? [...smoke.slice(0, 4), 'history', 'resume', 'commission'] : smoke.slice(0, 4);
    for (const [fault, reason] of [
      ...['other-target', 'blur', 'transient', 'offset', 'duplicate', 'data', 'wrong-id', 'premature', 'wrong-end',
        'fake-commit-before', 'fake-commit', 'commit-kind', 'missing-before', 'repeat-input'].map(fault => [fault, 'compose-d95'] as const),
      ...['fake-start', 'fake-update', 'fake-preedit', 'fake-preedit-input', 'early-end'].map(fault => [fault, 'compose-d21'] as const),
      ['later', 'compose-d98'], ['end', 'compose-d96'], ['still-open', 'compose-d97'], ['journal', 'saved-d70'],
    ] as const) {
      const lines = await refused(async trace => {
        trace.viewport(1424, 861);
        prefix.forEach(trace.step);
        await compose(editSurface(fault, false), trace);
      }, '1424x861/fail/' + reason, layer);
      const remaining = layer === 'pr-smoke' ? 9 : layer === 'short-edit' ? 7 : 10;
      expect(lines.at(-3)).toBe('SHORT_SKIP/' + layer + '/not-completed/' + (remaining - Number(fault === 'journal')));
    }
    for (const fault of ['untrusted-end', 'new-dom']) {
      const steps: string[] = [];
      const saved = await compose(editSurface(fault, false), { at: () => {}, step: (name: string) => steps.push(name) });
      expect(saved).toEqual({ book: 'one', journal: 2, endTrusted: false });
      expect(steps).toEqual(['compose', 'saved']);
    }
  } finally { clock.mockRestore(); }
});

it('refuses mixed categories, broader egress, wrong scope, a prior run or a disabled start before authorizing', async () => {
  for (const fault of ['', 'model', 'send', 'scope', 'prior', 'disabled']) {
    const sheet = {
      querySelectorAll: () => fault === 'model' ? [{}, {}] : [{ value: 'local-text-check' }],
      querySelector: (selector: string) => {
        if (selector.includes('scope')) return { value: fault === 'scope' ? 'chapters' : 'whole' };
        if (selector.includes('consequence')) return { textContent: fault === 'send' ? '' : '只在本机读取，不发送任何内容。' };
        if (selector.includes('start')) return { disabled: fault === 'disabled', textContent: '开始审阅' };
        return { hidden: false };
      },
    };
    const document = { querySelector: (selector: string) => selector.includes('dialog') ? sheet : fault === 'prior' ? null : {} };
    const allowed = runInNewContext(localAuthority, { document });
    expect(allowed, fault).toBe(fault === '');
    if (!allowed) {
      const page = surface();
      await expect(pressShort(page, 'button', 'false')).rejects.toThrow('authorize');
      expect(page.events).not.toContain('mousePressed');
    }
  }
});

it('checks a visible exact mark and card for the clicked finding, rejecting a different or hidden result', () => {
  for (const fault of ['', 'other', 'hidden', 'covered', 'no-card', 'no-return']) {
    const mark = {
      dataset: { markId: fault === 'other' ? 'other' : 'chosen' },
      getBoundingClientRect: () => ({ left: 10, right: 30, top: 15, bottom: 35, width: 20, height: 20 }),
      checkVisibility: () => fault !== 'hidden',
      contains: (hit: unknown) => hit === mark,
    };
    const document = { hasFocus: () => true, elementFromPoint: () => fault === 'covered' ? null : mark,
      querySelectorAll: (selector: string) => selector.includes('mark-card') ? fault === 'no-card' ? [] : [{ dataset: { markCard: 'chosen' } }] : [mark],
      querySelector: () => fault === 'no-return' ? null : {} };
    expect(runInNewContext(locatedMark, { document, innerHeight: 720, innerWidth: 1024,
      window: { __shortResult: { mark: 'chosen' } } }), fault).toBe(fault === '');
  }
});


it.each(['ordinary', 'technical', 'other-book', 'preselected', 'changed'])
('chooses the acknowledged journal only after a fresh matching recovery decision (%s)', async fault => {
  const { page, control, presses } = controlsSurface();
  const journal = { ...control('journal'), get checked() { return presses.includes('journal'); } };
  const restore = { ...control('恢复为新版本'), get disabled() { return !journal.checked; } };
  const title = fault === 'ordinary' ? 'sample1' : 'sample1 · ' + (fault === 'other-book' ? 'two' : 'one');
  Object.assign(page.context.document, {
    querySelector: (selector: string) => {
      if (selector.endsWith(' h2')) return { textContent: '先确认中断后的稿件状态' };
      if (selector.endsWith(' dd')) return { textContent: title };
      if (selector.endsWith('button.primary')) return restore;
      if (selector.endsWith(':checked')) return fault === 'preselected' || journal.checked ? journal : null;
      if (selector.includes('data-selected-candidate="journal"')) return journal.checked && fault !== 'changed' ? {} : null;
      return selector.includes('data-recovery-candidate="journal"') ? journal : null;
    },
    querySelectorAll: (selector: string) => selector.endsWith(':checked') && !journal.checked ? [] : [journal],
  });
  const allowed = fault === 'ordinary' || fault === 'technical';
  let now = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now += 30_001);
  try {
    const attempt = recoverJournal(page, 'one', () => {});
    if (allowed) await attempt;
    else await expect(attempt).rejects.toThrow('open');
  } finally { clock.mockRestore(); }
  expect(presses).toEqual(allowed ? ['journal', '恢复为新版本'] : fault === 'changed' ? ['journal'] : []);
});

it('uses the same interrupted edit for a failed reopen and one explicit fresh recovery', async () => {
  for (const layer of ['short-edit', 'probe-interrupted', 'probe-recovery']) {
    const steps: string[] = [];
    const process = desktop('clean');
    const page = await process.ready();
    const calls: string[] = [];
    const check = finishEdit({ layer, step: (name: string) => steps.push(name) }, { process, page },
      async () => { calls.push('launch'); return { process: desktop('clean'), page: {} }; },
      async (next: typeof page) => { if (next === page) await next.evaluate('true'); calls.push('read'); });
    if (layer === 'probe-interrupted') {
      await expect(check).rejects.toThrow('not-recovered');
      expect(steps).toEqual(['interrupt']);
      expect(calls).toEqual([]);
    } else {
      await check;
      expect(calls).toEqual(['launch', 'read']);
      expect(steps).toEqual([layer === 'short-edit' ? 'close' : 'interrupt', 'relaunch']);
    }
  }
});

it('cannot admit an incomplete negative probe, even when the intended fault was missed', async () => {
  for (const layer of ['probe-occluded', 'probe-interrupted']) {
    const lines: string[] = [];
    const status = await runShort(layer, '1440x900', async ({ viewport }: Trace) => viewport(1424, 861), (line: string) => lines.push(line));
    expect(status).toBe(1);
    expect(lines.at(-1)).toMatch(/\/fail\/probe-missed$/);
    expect(lines.at(-3)).toMatch(/^SHORT_SKIP\/probe-[a-z]+\/not-completed\/[1-9]$/);
    expect(acceptsShort(layer, '1440x900', { lines, status: 0 })).toBe(false);
  }
});

it('keeps native import, clean reopen, recovery and review return distinct across window forms', async () => {
  const edited = ['launch', 'interactive', 'native-picker', 'import', 'open', 'compose', 'saved'];
  for (const [layer, size, width, height, actions] of [
    ['short-edit', '1920x1080', 1920, 1009, [...edited, 'close', 'relaunch', 'reopen', 'persisted', 'exit']],
    ['probe-recovery', '1440x900', 1424, 861, [...edited, 'interrupt', 'relaunch', 'reopen', 'persisted', 'exit']],
    ['short-review', '1024x720', 1008, 681, [...smoke.slice(0, 4), 'history', 'resume', 'commission', ...smoke.slice(4, -1), 'return', 'exit']],
  ] as const) {
    const lines: string[] = [];
    const status = await runShort(layer, size, async ({ step, viewport }: Trace) => {
      for (const action of actions) {
        if (action === 'launch' || action === 'relaunch') viewport(width, height);
        step(action);
      }
    }, (line: string) => lines.push(line));
    expect(acceptsShort(layer, size, { lines, status }), layer).toBe(true);
    expect(lines.every(line => /^SHORT_[A-Z]+(?:\/[A-Za-z0-9._:=,+-]+)+$/.test(line))).toBe(true);
    expect(acceptsShort('pr-smoke', size, { lines, status })).toBe(false);
  }
});
