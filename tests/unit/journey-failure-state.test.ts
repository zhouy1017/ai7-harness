import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

// Issue #1673: when J-01 fails at `renderer-session-closed` or `existing-book-target-selected`, the failure also says
// what state it found, as counts, booleans and fixed words only. A Book's title, a path or anything the user typed that
// is put into a field must never reach the printed line, however the field was filled.
type Detail = Record<string, unknown>;
const state = (await import(new URL('../../e2e/dispatch-chooser.mjs', import.meta.url).href)) as {
  failureStateDetail(value: unknown): Detail | null;
  formatFailureState(detail: Detail): string;
  targetStateScript(choiceId: string): string;
};
const desktop = (await import(new URL('../../tools/ci/desktop.mjs', import.meta.url).href)) as {
  journeyDiagnostics(id: string, result: { status: number; signal: null; stdout: string; stderr: string }): string[];
};
const controller = (await import(new URL('../../e2e/controller.mjs', import.meta.url).href)) as {
  JOURNEY_LOCATIONS: Readonly<Record<string, readonly string[]>>;
  classifyJourneyResult(result: unknown, journey: string): { location: string; errorClass: string };
  collectJourneyStateFailure(result: unknown, journey: string, failure: unknown): string | null;
};

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const LOCATION = controller.JOURNEY_LOCATIONS['J-01']?.[0] as string;
const TITLE = '《私人书名》';
const PATH = 'C:/Users/someone/稿件/第一章.docx';

const session = { kind: 'session', browserConnected: true, windowsRead: true, windows: 1, visibleWindows: 1, unreadWindows: 0,
  sessionsOpen: 0, sessionsClosed: 1, pendingAtClose: 2, pendingNow: 0 };
const target = { kind: 'target', screen: 'import', choices: false, selector: true, options: 3, existingOptions: 2,
  valueClass: 'new-book', hit: false };

describe('the failure state is rebuilt from counts, booleans and fixed words only', () => {
  it('keeps a well-formed session and target state and drops every field it does not own', () => {
    expect(state.failureStateDetail(session)).toEqual(session);
    expect(state.failureStateDetail(target)).toEqual(target);
    expect(state.failureStateDetail({ ...target, title: TITLE, path: PATH })).toEqual(target);
    expect(state.failureStateDetail({ kind: 'target', unavailable: true })).toEqual({ kind: 'target', unavailable: true });
  });

  it('refuses a state in which any field carries text, however it is shaped', () => {
    const poisoned: Detail[] = [
      { ...target, screen: TITLE }, { ...target, valueClass: PATH }, { ...target, options: TITLE },
      { ...target, options: -1 }, { ...target, options: 1.5 }, { ...target, options: 100_000 }, { ...target, hit: 'true' },
      { ...target, selector: PATH }, { ...target, existingOptions: undefined },
      { ...session, pendingAtClose: PATH }, { ...session, browserConnected: TITLE }, { ...session, windows: [1] },
      { ...session, kind: TITLE }, { kind: 'session', unavailable: TITLE },
    ];
    for (const value of poisoned) expect(state.failureStateDetail(value)).toBeNull();
    for (const value of [null, undefined, 'text', 7, [], {}]) expect(state.failureStateDetail(value)).toBeNull();
  });

  it('prints one fixed line that holds no title or path', () => {
    const line = state.formatFailureState(state.failureStateDetail({ ...target, title: TITLE, path: PATH }) as Detail);
    expect(line).toBe('target:screen=import,choices=0,selector=1,options=3,existing=2,value=new-book,hit=0');
    expect(state.formatFailureState(state.failureStateDetail(session) as Detail))
      .toBe('session:connected=1,windows=1,visible=1,unread=0,open=0,closed=1,pendingAtClose=2,pending=0');
    expect(state.formatFailureState({ kind: 'session', unavailable: true })).toBe('session:unavailable');
    expect(line).not.toMatch(/私人|someone|docx/u);
  });
});

describe('the page-side reading of the import target chooser', () => {
  // A stand-in for the few parts of the page the script reads; the option labels hold a Book's title on purpose.
  type Option = { value: string; textContent: string; dataset: Record<string, string> };
  function read(options: Option[], selected: number, { choices = true, chooser = true, screen = 'import-choices' } = {}): Detail {
    const select = { options, value: options[selected]?.value ?? '', selectedOptions: selected >= 0 ? [options[selected]] : [] };
    const document = {
      querySelector: (selector: string) => {
        if (selector === '#import-book') return chooser ? select : null;
        if (selector === '[data-import-relationship-choices]') return choices ? {} : null;
        if (selector === '#screen') return { dataset: { screen } };
        return null;
      },
    };
    return new Function('document', `return ${state.targetStateScript('existing-book:book-1')}`)(document) as Detail;
  }
  const option = (value: string, kind: string): Option => ({ value, textContent: `${TITLE} ${PATH}`, dataset: { importTargetChoice: kind } });

  it('reports counts, the class of the current value and whether it is the expected one', () => {
    const options = [option('new-book', 'new-book'), option('existing-book:book-1', 'existing-book'), option('existing-book:book-2', 'existing-book')];
    expect(read(options, 0)).toMatchObject({ screen: 'import', choices: true, selector: true, options: 3, existingOptions: 2, valueClass: 'new-book', hit: false });
    expect(read(options, 1)).toMatchObject({ valueClass: 'existing-book', hit: true });
    expect(read(options, 2)).toMatchObject({ valueClass: 'existing-book', hit: false });
    for (const word of ['target', 'relationship', 'title', 'review']) expect(read(options, 1, { screen: word })).toMatchObject({ screen: word });
  });

  it('says so when the page has no chooser or no current value, and never lets a title through', () => {
    const none = read([], -1, { choices: false, chooser: false, screen: TITLE });
    expect(none).toMatchObject({ screen: 'other', choices: false, options: 0, existingOptions: 0, valueClass: 'none', hit: false });
    const options = [option('existing-book:book-1', 'existing-book')];
    const rebuilt = state.failureStateDetail({ kind: 'target', ...read(options, 0, { screen: PATH }) });
    expect(rebuilt).not.toBeNull();
    expect(JSON.stringify(rebuilt)).not.toMatch(/私人|someone|docx/u);
  });
});

function reported(error: string, journey = 'J-01'): { status: number | null; stderr: string } {
  const script = [
    `const c = await import(${JSON.stringify(pathToFileURL(resolve(ROOT, 'e2e/controller.mjs')).href)});`,
    `const s = await import(${JSON.stringify(pathToFileURL(resolve(ROOT, 'e2e/dispatch-chooser.mjs')).href)});`,
    `const error = ${error};`,
    `c.reportJourneyFailure(${JSON.stringify(journey)}, ${JSON.stringify(LOCATION)}, error);`,
  ].join('\n');
  const env = { ...process.env };
  delete env.AI7_E2E_LOCAL_DEBUG;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env });
  return { status: child.status, stderr: child.stderr };
}

describe('a failed J-01 check prints its state beside the location and check lines', () => {
  const failing = (detail: Detail) =>
    `s.attachFailureState(c.journeyCheckFailure('J-01', 'existing-book-target-selected'), ${JSON.stringify(detail)})`;

  it('prints the state line, and the controller reads exactly that line back', () => {
    const child = reported(failing(target));
    expect(child.status).toBe(1);
    const lines = child.stderr.split(/\r?\n/u).filter((line) => line.length > 0);
    expect(lines.slice(0, 2)).toEqual([`J-01/${LOCATION}`, `J-01/${LOCATION}/check/existing-book-target-selected`]);
    expect(lines.filter((line) => line.startsWith(`J-01/${LOCATION}/state/`))).toHaveLength(1);
    const result = { stdout: '', stderr: child.stderr, spawnError: false, controllerSignal: null, signal: null, outputOverflow: false };
    const failure = controller.classifyJourneyResult(result, 'J-01');
    expect(failure).toEqual({ location: LOCATION, errorClass: 'journey-failure' });
    expect(JSON.parse(controller.collectJourneyStateFailure(result, 'J-01', failure) as string)).toEqual(target);
  });

  it('prints no state when the error carries none, or one that holds text', () => {
    const plain = reported(`c.journeyCheckFailure('J-01', 'renderer-session-closed')`).stderr;
    expect(plain).not.toContain('/state/');
    const dirty = reported(failing({ ...target, screen: TITLE, path: PATH })).stderr;
    expect(dirty).not.toContain('/state/');
    expect(dirty).not.toMatch(/私人|someone|docx/u);
  });

  it('is read only from exactly one line at the failed location, and only as the closed shape', () => {
    const stage = `J-01/${LOCATION}`;
    const read = (...lines: string[]) => {
      const result = { stdout: '', stderr: lines.join('\n'), spawnError: false, controllerSignal: null, signal: null, outputOverflow: false };
      return controller.collectJourneyStateFailure(result, 'J-01', controller.classifyJourneyResult(result, 'J-01'));
    };
    const line = `${stage}/state/${JSON.stringify(session)}`;
    expect(JSON.parse(read(stage, line) as string)).toEqual(session);
    expect(read(stage, line, line)).toBeNull();
    expect(read(stage)).toBeNull();
    expect(read(stage, `${stage}/state/${JSON.stringify({ ...session, pendingNow: TITLE })}`)).toBeNull();
    expect(read(stage, `${stage}/state/not-json`)).toBeNull();
    expect(JSON.parse(read(stage, `${stage}/state/${JSON.stringify({ ...session, title: TITLE })}`) as string)).toEqual(session);
  });
});

describe('the hosted report renders the state as control-owned words', () => {
  const stage = `J-01/${LOCATION}`;
  const report = (...lines: string[]) => desktop.journeyDiagnostics('J-01', { status: 1, signal: null, stdout: TITLE, stderr: lines.join('\n') });

  it('adds one state line, and nothing the child could have written into it', () => {
    const lines = report(stage, `${stage}/state/${JSON.stringify({ ...target, title: TITLE, path: PATH })}`);
    expect(lines).toContain('DESKTOP/state/J-01/target:screen=import,choices=0,selector=1,options=3,existing=2,value=new-book,hit=0');
    expect(lines.join('\n')).not.toMatch(/私人|someone|docx/u);
  });

  it('adds none for a state that holds text, a repeated line, or another stage', () => {
    for (const lines of [
      [stage, `${stage}/state/${JSON.stringify({ ...target, screen: TITLE })}`],
      [stage, `${stage}/state/${JSON.stringify(target)}`, `${stage}/state/${JSON.stringify(target)}`],
      [stage, `J-01/other-stage/state/${JSON.stringify(target)}`],
    ]) expect(report(...lines).join('\n')).not.toContain('DESKTOP/state/');
  });
});
