import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  ADMITTED_JOURNEYS, collectJ02ViewportDisclosures, collectJourneyCheck, isAdmittedDisclosure,
  isAdmittedLocation, journeyModuleUrl,
} from '../../e2e/controller.mjs';
import { acceptsShort } from '../../e2e/short-controller.mjs';

const control = resolve(import.meta.dirname, '../..');
const sha = /^[a-f0-9]{40}$/u;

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
  if (!label) return;
  let source;
  try { source = readFileSync(journeyModuleUrl(journey), 'utf8'); } catch { return; }
  const sites = source.split(/\r?\n/u).flatMap((line, index) =>
    line.includes("'" + label + "'") || line.includes('"' + label + '"') ? [index + 1] : []);
  if (sites.length === 1) console.error('DESKTOP/check-line/' + journey + '/' + sites[0]);
}

// Compare the actual scripts with the reviewed Git objects before using the full orchestrator.
// The short runner verifies both checkouts, the built identity, runtime and measured viewport itself.
export function desktop(args, cwd = process.cwd()) {
  const [layer, size, ...ids] = args;
  const full = layer === 'full';
  let clean = () => true;
  if (full) {
    if (args.length !== 3 || ![size, ids[0]].every(id => sha.test(id))) return false;
    const git = (root, ...params) => spawnSync('git', ['--no-replace-objects', '-C', root, ...params],
      { cwd: control, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const pinned = (root, id) => {
      const revision = git(root, 'rev-parse', 'HEAD');
      const status = git(root, 'status', '--porcelain', '--untracked-files=normal');
      return revision.status === 0 && revision.stdout.trim() === id && status.status === 0 && status.stdout === '';
    };
    clean = () => pinned(control, size) && pinned(cwd, ids[0]) &&
      git(cwd, 'diff', '--quiet', '--no-ext-diff', '--no-textconv', size, '--', 'e2e', 'SampleBooks', 'tests/fixtures/model').status === 0;
    if (!clean()) return false;
  } else if (!['pr-smoke', 'short-review', 'short-edit'].includes(layer) || ids.length !== 4 ||
      !ids.every(id => sha.test(id))) return false;
  const command = full ? [join(cwd, 'e2e/run-all.mjs')] : [join(control, 'e2e/run-short-ci.mjs'), ...args];
  const result = spawnSync(process.execPath, command, {
    cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', full ? 'pipe' : 'ignore'], timeout: full ? 3600000 : 630000,
  });
  const lines = (result.stdout ?? '').trimEnd().split(/\r?\n/u);
  const outcome = { status: result.status, signal: result.signal, error: result.error, lines };
  const passed = full ? clean() && acceptsFull(outcome) : acceptsShort(layer, size, outcome);
  if (full && !passed && import.meta.main) reportFullFailure(lines, result.stderr);
  return passed;
}

if (import.meta.main) {
  const passed = desktop(process.argv.slice(2));
  console.log(passed ? 'DESKTOP/complete' : 'DESKTOP/incomplete');
  process.exitCode = passed ? 0 : 1;
}
