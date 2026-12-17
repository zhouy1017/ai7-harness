import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  ADMITTED_JOURNEYS, classifyJourneyResult, collectJ02ViewportDisclosures, collectJourneyCheck, collectJourneyDisclosures,
  collectJourneyPointerFailure, collectJourneyStateFailure, isAdmittedDisclosure, journeyElapsedSegment, journeySources,
  isAdmittedLocation, journeyModuleUrl,
} from '../../e2e/controller.mjs';
import { formatFailureState } from '../../e2e/dispatch-chooser.mjs';
import { acceptsShort, shortFailure } from '../../e2e/short-controller.mjs';

const control = resolve(import.meta.dirname, '../..');
const sha = /^[a-f0-9]{40}$/u;

// The resolver emits a matrix from the trusted admission list. Only an
// explicit read-only diagnostic at the control commit may select one ID.
export function journeySelection({ event, branch, ref, control, requested, pr, base, final, review }) {
  if (!sha.test(ref ?? '') || !sha.test(control ?? '') || typeof requested !== 'string' ||
      ADMITTED_JOURNEYS.length === 0 || new Set(ADMITTED_JOURNEYS).size !== ADMITTED_JOURNEYS.length) {
    throw new Error('invalid-journey-source');
  }
  if (!requested) return ADMITTED_JOURNEYS;
  if (event !== 'workflow_dispatch' || branch !== 'refs/heads/dev' || control !== ref || pr || base || final || review ||
      !ADMITTED_JOURNEYS.includes(requested)) throw new Error('invalid-journey-diagnostic');
  return [requested];
}

export function acceptsFull({ status, signal, error, lines }) {
  if (status !== 0 || signal || error || !Array.isArray(lines)) return false;
  const expected = ADMITTED_JOURNEYS.flatMap(id => [id + '/start', id + '/pass']);
  if (!expected.length || new Set(expected).size !== expected.length) return false;
  expected.push('all/pass');
  const actual = [];
  for (const line of lines) {
    if (typeof line !== 'string') return false;
    const skip = /^LOCAL_COMPLETION\/(J-\d{2})\/disclosed-skip\/([a-z-]+)$/u.exec(line);
    if (skip && isAdmittedDisclosure(skip[1], skip[2]) && actual.at(-1) === 'LOCAL_COMPLETION/' + skip[1] + '/start') continue;
    if (actual.at(-1) === 'LOCAL_COMPLETION/J-02/start' && collectJ02ViewportDisclosures({ stdout: line }).length === 1) continue;
    actual.push(line.replace(/(\/pass)\/\d{1,7}s$/u, '$1'));
  }
  return actual.length === expected.length && actual.every((line, i) => line === 'LOCAL_COMPLETION/' + expected[i]);
}

// A clean process exit by itself cannot establish that the requested module
// finished. run.mjs emits the second marker only after its Journey resolves.
export function acceptsJourney(id, result) {
  if (!ADMITTED_JOURNEYS.includes(id) || result?.status !== 0 || result.signal || result.error ||
      typeof result.stdout !== 'string' || typeof result.stderr !== 'string') return false;
  const markers = result.stdout.split(/\r?\n/u).filter(line => line.startsWith('JOURNEY_RUN/'));
  return markers.length === 2 && markers[0] === 'JOURNEY_RUN/' + id + '/start' &&
    markers[1] === 'JOURNEY_RUN/' + id + '/complete' &&
    !result.stderr.split(/\r?\n/u).some(line => /^J-\d\d\//u.test(line));
}

function checkLocation(id, label) {
  if (!label) return null;
  let source;
  try { source = readFileSync(journeyModuleUrl(id), 'utf8'); } catch { return null; }
  const sites = source.split(/\r?\n/u).flatMap((line, index) =>
    line.includes("'" + label + "'") || line.includes('"' + label + '"') ? [index + 1] : []);
  return sites.length === 1 ? 'DESKTOP/check-line/' + id + '/' + sites[0] : null;
}

// The check's own name, only when a source this control has compared with its own spells it out as one quoted literal (#1982).
// A label put together at run time stays out; its reviewed lines are in the site record.
function checkName(id, label) {
  if (!label) return null;
  const quoted = ["'" + label + "'", '"' + label + '"', '`' + label + '`'];
  for (const source of Object.values(journeySources(id))) {
    try {
      const text = readFileSync(source, 'utf8');
      if (quoted.some(literal => text.includes(literal))) return 'DESKTOP/check/' + id + '/' + label;
    } catch { /* A helper that cannot be read names nothing. */ }
  }
  return null;
}

function confirmedSites(id, stage, stderr) {
  const prefix = id + '/' + stage + '/site/';
  const sites = stderr.split(/\r?\n/u).filter(line => line.startsWith(prefix));
  if (sites.length !== 1) return null;
  const record = sites[0].slice(prefix.length);
  const sources = journeySources(id);
  const fields = record.split(',');
  if (fields.length > 3) return null;
  for (const field of fields) {
    const match = /^([a-z]+)-([1-9][0-9]{0,4})$/u.exec(field);
    if (!match || !Object.hasOwn(sources, match[1])) return null;
    try {
      if (Number(match[2]) > readFileSync(sources[match[1]], 'utf8').split('\n').length) return null;
    } catch { return null; }
  }
  return record;
}

function pointerState(detail) {
  if (detail.unavailable) return 'unavailable';
  const { frames, viewport: [width, height] } = detail;
  if (frames.some(frame => !frame.rect)) return 'missing';
  if (frames.some(({ rect: [x, y, w, h] }) => x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > width || y + h > height)) return 'outside';
  if (frames.some(frame => frame.rect.some((n, i) => n !== frames[0].rect[i]))) return 'moving';
  if (frames.some(frame => !frame.contains)) return 'covered';
  return 'clear-after-failure';
}

// Only control-owned vocabulary may be rendered in hosted logs. In particular
// do not forward a check label the reviewed sources do not spell out, the pointer record, the command or stderr.
export function journeyDiagnostics(id, result) {
  if (!ADMITTED_JOURNEYS.includes(id)) return ['DESKTOP/invalid'];
  const child = { stdout: result.stdout ?? '', stderr: result.stderr ?? '', controllerSignal: null,
    signal: result.signal ?? null, spawnError: !!result.error, outputOverflow: false };
  if (result.error?.code === 'ETIMEDOUT') return ['DESKTOP/timeout/' + id];
  if (result.error?.code === 'ENOBUFS') return ['DESKTOP/output-limit/' + id];
  const failure = classifyJourneyResult(child, id);
  if (failure.errorClass !== 'journey-failure') return ['DESKTOP/' + failure.errorClass + '/' + id];
  const lines = ['DESKTOP/failed-at/' + id + '/' + failure.location];
  const sites = confirmedSites(id, failure.location, child.stderr);
  if (sites) lines.push('DESKTOP/site/' + id + '/' + sites);
  const label = collectJourneyCheck(child, id, failure);
  const name = checkName(id, label);
  if (name) lines.push(name);
  const line = checkLocation(id, label);
  if (line) lines.push(line);
  const native = /^upgrade-native-(window|disclosure|default-focus|action|focus-owner|focus-disabled|focus-hidden|focus-name|foreground|focus-changed|multiple-windows|timeout|helper)$/u.exec(label);
  if (id === 'J-12' && native) lines.push('DESKTOP/native/J-12/' + native[1]);
  const detail = collectJourneyPointerFailure(child, id, failure);
  if (detail) lines.push('DESKTOP/pointer/' + id + '/' + pointerState(JSON.parse(detail)));
  const state = collectJourneyStateFailure(child, id, failure);
  if (state) lines.push('DESKTOP/state/' + id + '/' + formatFailureState(JSON.parse(state)));
  return lines;
}

// Diagnostics only. Use the control's finite stage table and never print the child's output.
export function fullFailureStage(lines, stderr) {
  const failures = (stderr ?? '').split(/\r?\n/u).filter(line => line.endsWith('/journey-failure'));
  if (failures.length !== 1) return null;
  const match = /^LOCAL_COMPLETION\/(J-\d{2})\/fail\/([a-z0-9-]+)\/journey-failure$/u.exec(failures[0]);
  if (!match) return null;
  const [, journey, stage] = match;
  if (!ADMITTED_JOURNEYS.includes(journey) || !isAdmittedLocation(journey, stage) ||
      !lines.includes('LOCAL_COMPLETION/' + journey + '/start') ||
      lines.some(line => line.startsWith('LOCAL_COMPLETION/' + journey + '/pass'))) return null;
  return journey + '/' + stage;
}

// Report a line in the reviewed script only for a unique literal. Never forward the label itself.
function reportFullFailure(lines, stderr) {
  const where = fullFailureStage(lines, stderr);
  if (!where) return;
  console.error('DESKTOP/failed-at/' + where);
  const [journey, location] = where.split('/');
  const label = collectJourneyCheck({ stderr }, 'LOCAL_COMPLETION/' + journey + '/fail', { location, errorClass: 'journey-failure' });
  const line = checkLocation(journey, label);
  if (line) console.error(line);
}

// Compare the actual scripts with the reviewed Git objects before using the full orchestrator.
// The short runner verifies both checkouts, the built identity, runtime and measured viewport itself.
export function desktop(args, cwd = process.cwd()) {
  const [layer, size, ...ids] = args;
  const single = layer === 'journey';
  if (single && !ADMITTED_JOURNEYS.includes(size)) return false;
  const full = layer === 'full' || single;
  let clean = () => true;
  if (full) {
    const [source, subject] = single ? ids : [size, ...ids];
    if (args.length !== (single ? 4 : 3) || ![source, subject].every(id => sha.test(id))) return false;
    const git = (root, ...params) => spawnSync('git', ['--no-replace-objects', '-C', root, ...params],
      { cwd: control, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const pinned = (root, id) => {
      const revision = git(root, 'rev-parse', 'HEAD');
      const status = git(root, 'status', '--porcelain', '--untracked-files=normal');
      return revision.status === 0 && revision.stdout.trim() === id && status.status === 0 && status.stdout === '';
    };
    clean = () => pinned(control, source) && pinned(cwd, subject) &&
      git(cwd, 'diff', '--quiet', '--no-ext-diff', '--no-textconv', source, '--', 'e2e', 'SampleBooks', 'tests/fixtures/model').status === 0;
    if (!clean()) {
      if (import.meta.main) console.error('DESKTOP/source-mismatch');
      return false;
    }
  } else if (!['pr-smoke', 'short-review', 'short-edit'].includes(layer) || ids.length !== 4 ||
      !ids.every(id => sha.test(id))) return false;
  const started = performance.now();
  if (single && import.meta.main) console.log('DESKTOP/start/' + size);
  const command = single ? [join(cwd, 'e2e/run.mjs'), '--journey', size] :
    full ? [join(cwd, 'e2e/run-all.mjs')] : [join(control, 'e2e/run-short-ci.mjs'), ...args];
  const result = spawnSync(process.execPath, command, {
    cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', full ? 'pipe' : 'ignore'], timeout: single ? 1200000 : full ? 3600000 : 630000,
  });
  if (single) {
    const intact = clean();
    const passed = intact && acceptsJourney(size, result);
    if (import.meta.main) {
      for (const disclosure of collectJourneyDisclosures({ stdout: result.stdout ?? '' }, size)) {
        console.log('DESKTOP/disclosed-skip/' + size + '/' + disclosure);
      }
      if (size === 'J-02') for (const line of collectJ02ViewportDisclosures({ stdout: result.stdout ?? '' })) console.log(line);
      if (!intact) console.error('DESKTOP/source-mismatch');
      else if (!passed) for (const line of journeyDiagnostics(size, result)) console.error(line);
      console.log('DESKTOP/' + (passed ? 'pass/' : 'fail/') + size + '/' + journeyElapsedSegment(performance.now() - started));
    }
    return passed;
  }
  const lines = (result.stdout ?? '').trimEnd().split(/\r?\n/u);
  const outcome = { status: result.status, signal: result.signal, error: result.error, lines };
  const passed = full ? clean() && acceptsFull(outcome) : acceptsShort(layer, size, outcome);
  if (!passed && import.meta.main) {
    if (full) reportFullFailure(lines, result.stderr);
    else console.error('DESKTOP/short/' + layer + '/' + (shortFailure(layer, size, lines) ?? 'incomplete'));
  }
  return passed;
}

// Only the resolver checks out control at the workspace root. Its output
// is a list of admitted IDs, never a JSON expression supplied by a caller.
if (import.meta.main && process.argv.length === 3 && process.argv[2] === 'plan') {
  const env = process.env;
  try {
    const selection = journeySelection({ event: env.GITHUB_EVENT_NAME, branch: env.GITHUB_REF, control: env.GITHUB_WORKFLOW_SHA,
      ref: env.SELECTED_REF, requested: env.SINGLE_JOURNEY ?? '', pr: env.PR_NUMBER, base: env.BASE_SHA,
      final: env.FINAL === 'true', review: env.REVIEW_CONTROL });
    appendFileSync(env.GITHUB_OUTPUT, 'journeys=' + JSON.stringify(selection) + '\n');
    console.log('DESKTOP/plan/' + selection.join(','));
  } catch {
    console.error('DESKTOP/invalid-plan');
    process.exitCode = 1;
  }
} else if (import.meta.main) {
  const passed = desktop(process.argv.slice(2));
  console.log(passed ? 'DESKTOP/complete' : 'DESKTOP/incomplete');
  process.exitCode = passed ? 0 : 1;
}
