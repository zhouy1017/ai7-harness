import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { refusedCheckLabels } from '../support/journey-check-labels.js';

// Issue #652: a failed Journey names the check that failed beside its stage, as a content-free label the runner wrote,
// and the orchestrations repeat it as one extra marker line next to the unchanged one. `e2e/*.mjs` and `tools/*.mjs`
// are runner infrastructure outside the typed program, so they are loaded through runtime specifiers and typed here.
type Failure = { location: string; errorClass: string };
type JourneyResult = {
  stdout: string;
  stderr: string;
  spawnError: boolean;
  controllerSignal: string | null;
  signal: string | null;
  outputOverflow: boolean;
};

const controller = (await import(new URL('../../e2e/controller.mjs', import.meta.url).href)) as {
  JOURNEY_LOCATIONS: Readonly<Record<string, readonly string[]>>;
  isContentFreeCheckLabel(label: unknown): boolean;
  journeyCheckFailure(journey: string, check: unknown, options?: { cause?: unknown; failed?: readonly string[] }): Error;
  journeyCheckLabel(error: unknown): string | null;
  formatJourneyCheckLine(journey: string, location: string, error: unknown): string | null;
  classifyJourneyResult(result: JourneyResult, journey: string): Failure;
  collectJourneyCheck(result: JourneyResult, journey: string, failure: Failure): string | null;
  collectJourneyPointerFailure(result: JourneyResult, journey: string, failure: Failure): string | null;
  collectReadingSizeFailure(result: JourneyResult, journey: string, check: string): string | null;
  journeyElapsedSegment(milliseconds: number): string;
  discloseJ02Viewport(viewport: { width: number; height: number; overlay: boolean }): void;
  collectJ02ViewportDisclosures(result: { stdout: string }): string[];
  E2E_WINDOW_BASELINES: Readonly<Record<string, { name: string; viewport: string }>>;
  e2eWindowLine(journey: string, size: string | undefined): string | null;
};
const queue = (await import(new URL('../../tools/nightly-queue.mjs', import.meta.url).href)) as {
  parseGateLog(text: string): {
    journeys: readonly Record<string, unknown>[];
    failed: readonly Record<string, unknown>[];
    complete: boolean;
    unclassified: number;
  };
};

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const E2E = resolve(ROOT, 'e2e');
const J07_LOCATION = controller.JOURNEY_LOCATIONS['J-07']?.[0] as string;

it('discloses J-02 viewport geometry without forwarding arbitrary child text', () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  try {
    controller.discloseJ02Viewport({ width: 1180, height: 820, overlay: false });
    controller.discloseJ02Viewport({ width: 1024, height: 768, overlay: true });
    const lines = log.mock.calls.map(([line]) => String(line));
    expect(lines).toEqual([
      'LOCAL_COMPLETION/J-02/disclosed/viewport-form/separate-1180x820',
      'LOCAL_COMPLETION/J-02/disclosed/viewport-form/overlay-1024x768',
    ]);
    expect(controller.collectJ02ViewportDisclosures({ stdout: [...lines, 'private text', `${lines[0]}/private text`].join('\n') })).toEqual(lines);
    expect(() => controller.discloseJ02Viewport({ width: Number.NaN, height: 768, overlay: true })).toThrow('Invalid Journey viewport.');
  } finally {
    log.mockRestore();
  }
});

it('forwards only bounded reading-size fields for the leg named by the failed check', () => {
  const observed = { target: 17, control: 17, root: 17, focus: 'slider', width: 1008, height: 681, editor: 19.5 };
  const collect = (detail: object, check = 'comments-reading-size-restore-editor-size') => controller.collectReadingSizeFailure(
    childResult(`COMMENTS_READING_SIZE_FAILURE/restore/${JSON.stringify(detail)}`), 'J-08', check);
  expect(collect({ ...observed, extra: 'discard this' })).toBe(JSON.stringify(observed));
  expect(collect({ ...observed, editor: 'unexpected text' })).toBeNull();
  expect(collect(observed, 'comments-reading-size-set-saved')).toBeNull();
});

function childResult(stderr: string): JourneyResult {
  return { stdout: '', stderr, spawnError: false, controllerSignal: null, signal: null, outputOverflow: false };
}

describe('a check label is printed only when it is a content-free code identifier', () => {
  it('accepts the labels runners write', () => {
    for (const label of [
      'dirty-saving-undo-drained-and-unlocked',
      'exclusion-select-3',
      'renderer-cdp-timeout',
      'a',
      '0',
      `a${'-'.repeat(95)}`,
    ]) {
      expect(controller.isContentFreeCheckLabel(label), label).toBe(true);
    }
  });

  it('refuses text, punctuation, upper case, a leading hyphen and anything longer than 96', () => {
    for (const label of [
      '',
      'has space',
      '本地业务服务已停止',
      'check-稿件',
      'package-export-docx-document:news-release',
      'a/b',
      'a.b',
      'a_b',
      'Upper-case',
      '-leading',
      'line\nbreak',
      'trailing\n',
      `a${'b'.repeat(96)}`,
    ]) {
      expect(controller.isContentFreeCheckLabel(label), JSON.stringify(label)).toBe(false);
    }
    for (const value of [undefined, null, 7, ['a'], { label: 'a' }]) {
      expect(controller.isContentFreeCheckLabel(value)).toBe(false);
    }
  });
});

describe('the error a failed check throws', () => {
  it('keeps the message the runners always wrote and carries the label', () => {
    const error = controller.journeyCheckFailure('J-02', 'dirty-saving-undo-drained-and-unlocked');
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('J-02/dirty-saving-undo-drained-and-unlocked');
    expect('cause' in error).toBe(false);
    expect(controller.journeyCheckLabel(error)).toBe('dirty-saving-undo-drained-and-unlocked');
  });

  it('names the members of a multi-check wait in the message only, and keeps a cause', () => {
    const cause = new Error('renderer said something');
    const error = controller.journeyCheckFailure('J-02', 'authoritative-mutation-drain', { failed: ['drained', 'unlocked'], cause });
    expect(error.message).toBe('J-02/authoritative-mutation-drain:drained,unlocked');
    expect(error.cause).toBe(cause);
    expect(controller.journeyCheckLabel(error)).toBe('authoritative-mutation-drain');
  });

  it('adds nothing a serialised or enumerated error would show', () => {
    const error = controller.journeyCheckFailure('J-07', 'package-export-remaining-open');
    expect(Object.keys(error)).toEqual([]);
    expect(JSON.stringify(error)).toBe('{}');
    expect(error).toEqual(new Error('J-07/package-export-remaining-open'));
  });

  it('names no check for an error it did not build, or for a label that is not content-free', () => {
    expect(controller.journeyCheckLabel(new Error('J-07/package-export-remaining-open'))).toBeNull();
    expect(controller.journeyCheckLabel(controller.journeyCheckFailure('J-07', '稿件 text'))).toBeNull();
    for (const value of [undefined, null, 'J-07/x', 7]) expect(controller.journeyCheckLabel(value)).toBeNull();
    expect(controller.formatJourneyCheckLine('J-07', J07_LOCATION, new Error('x'))).toBeNull();
  });
});

/**
 * What a Journey child prints when `reportJourneyFailure` reports `error` (a JavaScript expression over the controller
 * module `c`) at `location`. It runs in its own process: the report closes the process's controller channel and sets its
 * exit code, which a test worker must not do to itself.
 */
function reported(location: string, error: string, journey = 'J-07'): { status: number | null; stderr: string } {
  const script = [
    `const c = await import(${JSON.stringify(pathToFileURL(resolve(E2E, 'controller.mjs')).href)});`,
    `c.reportJourneyFailure(${JSON.stringify(journey)}, ${JSON.stringify(location)}, ${error});`,
  ].join('\n');
  const env = { ...process.env };
  delete env.AI7_E2E_LOCAL_DEBUG;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env });
  return { status: child.status, stderr: child.stderr };
}

function printed(location: string, error: string): string[] {
  return reported(location, error).stderr.split(/\r?\n/u).filter((line) => line.length > 0);
}

describe('reportJourneyFailure prints the check beside the location line', () => {
  it('prints the location line, then the check line', () => {
    expect(printed(J07_LOCATION, `c.journeyCheckFailure('J-07', 'publication-saved')`)).toEqual([
      `J-07/${J07_LOCATION}`,
      `J-07/${J07_LOCATION}/check/publication-saved`,
    ]);
  });

  it('prints only the location line when the error carries no content-free label', () => {
    expect(printed(J07_LOCATION, `new Error('J-07/publication-saved')`)).toEqual([`J-07/${J07_LOCATION}`]);
    expect(printed(J07_LOCATION, `c.journeyCheckFailure('J-07', '已保存 · publication')`)).toEqual([`J-07/${J07_LOCATION}`]);
    expect(printed(J07_LOCATION, 'undefined')).toEqual([`J-07/${J07_LOCATION}`]);
  });

  it('places the check under the admitted location the failure was reduced to', () => {
    expect(printed('not-an-admitted-location', `c.journeyCheckFailure('J-07', 'publication-saved')`)).toEqual([
      'J-07/controller',
      'J-07/controller/check/publication-saved',
    ]);
  });
});

describe('the controller reads the check a failed child named', () => {
  it('reports the view-plan send failure and bounded pointer detail without the original exception text (#1844)', () => {
    const location = 'sample1-import-completed';
    const sheet = JSON.stringify(pathToFileURL(resolve(E2E, 'launch-review-sheet.mjs')).href);
    const child = reported(location, `await (await import(${sheet})).pressReviewControl({
      evaluate: async () => ({ x: 1, y: 1, unavailable: true, textContent: 'private-text' }),
      send: async () => { throw new Error('private-event\\nJ-04/${location}/check/private-run-id'); },
    }, async () => {}, 'button', 'review-sheet-view-plan', null).catch(error => error)`, 'J-04');
    expect(child.status).toBe(1);
    expect(child.stderr).not.toContain('private');
    const result = childResult(child.stderr), failure = controller.classifyJourneyResult(result, 'J-04');
    expect(failure).toEqual({ location, errorClass: 'journey-failure' });
    expect(controller.collectJourneyCheck(result, 'J-04', failure)).toBe('review-sheet-view-plan-input-send');
    expect(controller.collectJourneyPointerFailure(result, 'J-04', failure)).toBe('{"unavailable":true}');
  });

  it('reads it from a real child, and the classification still finds exactly one location line', () => {
    const child = reported(J07_LOCATION, `c.journeyCheckFailure('J-07', 'exclusion-select-3')`);
    expect(child.status).toBe(1);
    const result = childResult(child.stderr);
    const failure = controller.classifyJourneyResult(result, 'J-07');
    expect(failure).toEqual({ location: J07_LOCATION, errorClass: 'journey-failure' });
    expect(controller.collectJourneyCheck(result, 'J-07', failure)).toBe('exclusion-select-3');
  });

  it('names no check unless exactly one content-free line stands at the classified location', () => {
    const location = `J-07/${J07_LOCATION}`;
    const failure = { location: J07_LOCATION, errorClass: 'journey-failure' };
    const read = (...lines: string[]) => controller.collectJourneyCheck(childResult(lines.join('\n')), 'J-07', failure);
    expect(read(location, `${location}/check/publication-saved`)).toBe('publication-saved');
    expect(read(location)).toBeNull();
    expect(read(location, `${location}/check/one`, `${location}/check/two`)).toBeNull();
    expect(read(location, `${location}/check/本地 text`)).toBeNull();
    expect(read(location, `${location}/check/`)).toBeNull();
    expect(read(location, 'J-07/controller/check/publication-saved')).toBeNull();
    expect(read(location, `J-02/${J07_LOCATION}/check/publication-saved`)).toBeNull();
    const other = { location: 'controller', errorClass: 'controller-output-ambiguous' };
    expect(controller.collectJourneyCheck(childResult('J-07/controller/check/x'), 'J-07', other)).toBeNull();
  });

  it('each orchestration repeats it as one extra line beside its unchanged failure marker', () => {
    for (const [file, prefix] of [
      ['run-all.mjs', 'LOCAL_COMPLETION/${journey}'],
      ['run-gate.mjs', 'GATE_COMPLETION/${journey}'],
      ['debug.mjs', 'LOCAL_DEBUG/${journey}'],
      ['repeat.mjs', 'LOCAL_REPEAT/${journey}/${iteration}'],
    ] as const) {
      const source = readFileSync(resolve(E2E, file), 'utf8');
      const marker = source.indexOf(`console.error(\`${prefix}/fail/\${failure.location}/\${failure.errorClass}`);
      const check = source.indexOf(`console.error(\`${prefix}/fail/\${failure.location}/check/\${check}\`)`);
      expect(marker, file).toBeGreaterThan(0);
      expect(check, file).toBeGreaterThan(marker);
      expect(source.match(/collectJourneyCheck\(result, journey, failure\)/gu), file).toHaveLength(1);
    }
  });

  it('leaves the nightly queue reading the failure it always read, and counts the new line without quoting it', () => {
    const before = ['LOCAL_COMPLETION/J-07/start', 'LOCAL_COMPLETION/J-07/fail', `LOCAL_COMPLETION/J-07/fail/${J07_LOCATION}/journey-failure`];
    const after = [...before, `LOCAL_COMPLETION/J-07/fail/${J07_LOCATION}/check/publication-saved`];
    const read = queue.parseGateLog(before.join('\n'));
    const withCheck = queue.parseGateLog(after.join('\n'));
    expect(withCheck.failed).toEqual(read.failed);
    expect(withCheck.unclassified).toBe(read.unclassified + 1);
  });
});

describe('e2e:all prints each Journey\'s elapsed seconds on its pass and fail lines (Issue #746)', () => {
  it('prints whole seconds as a content-free segment, never a negative or a fraction', () => {
    expect(controller.journeyElapsedSegment(412_400)).toBe('412s');
    expect(controller.journeyElapsedSegment(499)).toBe('0s');
    expect(controller.journeyElapsedSegment(1_500)).toBe('2s');
    for (const milliseconds of [-5, Number.NaN, Number.POSITIVE_INFINITY]) expect(controller.journeyElapsedSegment(milliseconds)).toBe('0s');
    for (const milliseconds of [0, 999, 61_000, 3_600_000]) {
      expect(controller.isContentFreeCheckLabel(controller.journeyElapsedSegment(milliseconds))).toBe(true);
    }
  });

  it('puts the segment on the pass line and the bare fail line, and leaves every other marker as it was', () => {
    const source = readFileSync(resolve(E2E, 'run-all.mjs'), 'utf8');
    expect(source).toContain('console.log(`LOCAL_COMPLETION/${journey}/pass/${elapsed}`)');
    expect(source).toContain('console.error(`LOCAL_COMPLETION/${journey}/fail/${elapsed}`)');
    expect(source).toContain('console.error(`LOCAL_COMPLETION/${journey}/interrupted`)');
    expect(source).toContain("console.log('LOCAL_COMPLETION/all/pass')");
    expect(source.match(/journeyElapsedSegment\(performance\.now\(\) - startedAt\)/gu)).toHaveLength(1);
  });

  it('leaves the nightly queue reading a timed run as it read an untimed one, with nothing unclassified', () => {
    const untimed = ['LOCAL_COMPLETION/J-01/start', 'LOCAL_COMPLETION/J-01/pass', 'LOCAL_COMPLETION/J-11/start', 'LOCAL_COMPLETION/J-11/pass', 'LOCAL_COMPLETION/all/pass'];
    const timed = ['LOCAL_COMPLETION/J-01/start', 'LOCAL_COMPLETION/J-01/pass/37s', 'LOCAL_COMPLETION/J-11/start', 'LOCAL_COMPLETION/J-11/pass/412s', 'LOCAL_COMPLETION/all/pass'];
    expect(queue.parseGateLog(timed.join('\n'))).toEqual(queue.parseGateLog(untimed.join('\n')));
    expect(queue.parseGateLog(timed.join('\n'))).toMatchObject({ complete: true, unclassified: 0 });
    const failing = (bare: string) => [
      'LOCAL_COMPLETION/J-07/start', bare, `LOCAL_COMPLETION/J-07/fail/${J07_LOCATION}/journey-failure`,
    ].join('\n');
    expect(queue.parseGateLog(failing('LOCAL_COMPLETION/J-07/fail/95s'))).toEqual(queue.parseGateLog(failing('LOCAL_COMPLETION/J-07/fail')));
    // A seconds segment is digits and one `s`: anything else on a pass line is still counted, never read as a pass.
    for (const line of ['LOCAL_COMPLETION/J-01/pass/37', 'LOCAL_COMPLETION/J-01/pass/3.7s', 'LOCAL_COMPLETION/J-01/pass/abc']) {
      expect(queue.parseGateLog(line)).toMatchObject({ journeys: [], unclassified: 1 });
    }
  });
});

describe('every runner builds its failures the one shared way', () => {
  const runners = [...readdirSync(E2E).filter((file) => /^run-j\d\d\.mjs$/u.test(file)), 'package-export-readiness.mjs', 'credential-cleanup.mjs'];

  it('no runner builds a Journey failure by hand', () => {
    for (const file of runners) {
      const source = readFileSync(resolve(E2E, file), 'utf8');
      expect(source.match(/new Error\(\s*['`]J-\d\d\//gu), file).toBeNull();
    }
  });

  it('every label a runner passes to a check, directly or through its helpers, is built from code alone', () => {
    let labels = 0;
    for (const file of runners) {
      const read = refusedCheckLabels(readFileSync(resolve(E2E, file), 'utf8'), file);
      labels += read.labels;
      expect(read.refused, file).toEqual([]);
    }
    // Thousands of labels go through requireJourney, waitFor, assertRenderer, click and the runners' own helpers.
    expect(labels).toBeGreaterThan(4_000);
  });
});

describe('the label guard itself', () => {
  const HELPERS = [
    "function requireJourney(condition, name) { if (!condition) throw journeyCheckFailure('J-99', name); }",
    'async function waitFor(renderer, expression, name, timeout = 1) { requireJourney(await renderer.evaluate(expression), name); }',
    'async function click(renderer, label, name) { await waitFor(renderer, label, `${name}-click`); }',
  ].join('\n');
  const refused = (body: string) => refusedCheckLabels(`${HELPERS}\n${body}`).refused;

  it('admits literals, loop indices, constant lists, module constants and label parameters', () => {
    expect(refused([
      "const PREFIX = 'book';",
      "const NAMES = Object.freeze(['first', 'second']);",
      'async function run(renderer, name) {',
      "  requireJourney(true, 'a-literal');",
      '  await waitFor(renderer, `x`, `${name}-ready`);',
      '  for (let index = 0; index < 3; index += 1) await click(renderer, \'按钮\', `${PREFIX}-${index + 1}`);',
      '  for (const item of NAMES) requireJourney(true, `select-${item}`);',
      "  for (const [words, key] of [['甲', 'one'], ['乙', 'two']]) await click(renderer, words, `pick-${key}`);",
      '  let count = 0; while (count < 9) { requireJourney(true, `page-${count}`); count += 3; }',
      "  const which = count > 3 ? 'many' : 'few'; requireJourney(true, which);",
      "  const row = await renderer.evaluate('x'); requireJourney(true, `row-${Number(row.ordinal)}`);",
      '}',
    ].join('\n'))).toEqual([]);
  });

  it('refuses a label built from page text, a product value, a title or a call outside the file', () => {
    const cases = [
      "async function run(renderer) { const failure = await renderer.evaluate('x'); requireJourney(false, `rewrite-valid:${failure}`); }",
      "async function run(renderer) { const failure = await renderer.evaluate('x'); requireJourney(false, `rewrite-${failure}`); }",
      "async function run(renderer) { const call = await renderer.evaluate('x'); requireJourney(call.ok, `search-${call?.code ?? 'unknown'}`); }",
      "const TITLE = '星河之一'; async function run(renderer) { await click(renderer, '新建图书', `${TITLE}-open`); }",
      "async function make(renderer, title) { await click(renderer, '新建', `${title}-open`); } async function run(renderer) { await make(renderer, '书名'); }",
      "async function run(renderer) { for (const key of ['includeAnnotations']) requireJourney(true, `option-${key}`); }",
      "async function run(renderer, rows) { for (const row of rows) requireJourney(true, `row-${row.ordinal}`); }",
      "async function run(renderer) { requireJourney(true, `bad-${String(Date.now())}`); }",
      "async function run(renderer, text) { requireJourney(true, text); } async function main(renderer) { await run(renderer, (await renderer.evaluate('x')).title); }",
    ];
    for (const body of cases) expect(refused(body), body).toHaveLength(1);
  });
});


it('forwards bounded pointer failure metadata from a real child without changing its check or classification (#1433)', () => {
  const detail = { viewport: [1008, 681], target: { tag: 'summary', id: 'summary-toggle', classes: ['review-synthesis'], data: ['data-toggle'] },
    frames: [{ rect: [20, 30, 200, 24], point: [120, 42], hit: { tag: 'div', id: 'sticky-bar', classes: ['overlay'], data: ['data-overlay'] }, contains: false }],
    coveringAncestors: [{ tag: 'table', id: '', classes: ['manuscript-table'], data: ['data-table-id'], rect: [0, 0, 1800, 500] }] };
  const expression = `Object.assign(c.journeyCheckFailure('J-07', 'summary-pointer-target'), { pointerFailure: ${JSON.stringify(detail)} })`;
  const child = reported(J07_LOCATION, expression);
  const result = childResult(child.stderr), failure = controller.classifyJourneyResult(result, 'J-07');
  expect(failure).toEqual({ location: J07_LOCATION, errorClass: 'journey-failure' });
  expect(controller.collectJourneyCheck(result, 'J-07', failure)).toBe('summary-pointer-target');
  expect(JSON.parse(controller.collectJourneyPointerFailure(result, 'J-07', failure)!)).toEqual(detail);
  const completion = `LOCAL_COMPLETION/J-07/fail/${J07_LOCATION}/journey-failure`;
  const withoutPointer = queue.parseGateLog(completion), withPointer = queue.parseGateLog(`${completion}\nPOINTER_FAILURE/J-07/${J07_LOCATION}/${JSON.stringify(detail)}`);
  expect(withPointer.failed).toEqual(withoutPointer.failed);
  expect(withPointer.unclassified).toBe(withoutPointer.unclassified + 1);
  const prefix = `J-07/${J07_LOCATION}/pointer/`;
  expect(controller.collectJourneyPointerFailure(childResult(prefix + 'private text'), 'J-07', failure)).toBeNull();
  expect(controller.collectJourneyPointerFailure(childResult(prefix + JSON.stringify({ textContent: 'private text' })), 'J-07', failure)).toBeNull();
  expect(controller.collectJourneyPointerFailure(childResult([prefix + JSON.stringify(detail), prefix + JSON.stringify(detail)].join('\n')), 'J-07', failure)).toBeNull();
  for (const file of ['run-all.mjs', 'run-gate.mjs', 'debug.mjs', 'repeat.mjs']) {
    const source = readFileSync(resolve(E2E, file), 'utf8');
    expect(source.match(/collectJourneyPointerFailure\(result, journey, failure\)/gu), file).toHaveLength(1);
    expect(source, file).toContain('console.error(`POINTER_FAILURE/${journey}/${failure.location}/${pointer}`)');
  }
});

it('names a baseline window size in the one E2E_WINDOW line and keeps any other accepted size bare', () => {
  // Owner decision 2026-11-25: 1080p at full size and an ordinary window are the baseline; the hosted size is the compatibility form.
  expect(Object.entries(controller.E2E_WINDOW_BASELINES).map(([size, { name }]) => `${size}=${name}`)).toEqual(['1920x1080=maximised', '1440x900=window', '1024x720=hosted']);
  expect(controller.e2eWindowLine('J-08', '1920x1080')).toBe('E2E_WINDOW/J-08/1920x1080/maximised');
  expect(controller.e2eWindowLine('J-08', '1440x900')).toBe('E2E_WINDOW/J-08/1440x900/window');
  expect(controller.e2eWindowLine('J-08', '1024x720')).toBe('E2E_WINDOW/J-08/1024x720/hosted');
  expect(controller.e2eWindowLine('J-08', '1300x800')).toBe('E2E_WINDOW/J-08/1300x800');
  // Only a size the product accepts is announced: anything else leaves the app at its own size, and the run says nothing.
  for (const refused of [undefined, '', 'maximised', '0x720', '1024x', '1024X720']) expect(controller.e2eWindowLine('J-08', refused)).toBeNull();
  expect(readFileSync(resolve(E2E, 'run.mjs'), 'utf8')).toContain('e2eWindowLine(args[1], process.env.AI7_E2E_WINDOW)');
});
