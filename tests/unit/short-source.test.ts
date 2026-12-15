import { execFileSync, spawnSync } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';

const { verifyShortSources } = await import(new URL('../../e2e/short-source.mjs', import.meta.url).href);
const { electronExecutable, electronRuntimeRoot } = await import(new URL('../../tools/electron-runtime.mjs', import.meta.url).href);
const { IDENTITY_BOUND_OUTPUTS } = await import(new URL('../../src/shared/build-identity.ts', import.meta.url).href);

// Two disposable Git repositories. All carriers are inert bytes. No real
// sample, runtime, application or guest is needed for the identity checks.
const parent = realpathSync.native(process.cwd());
const workspace = mkdtempSync(join(parent, '.short-source-'));
const control = join(workspace, 'control'), subject = join(workspace, 'subject');
const roots = { workspace, control, subject };
const runtime = join(control, '.runtime', basename(electronRuntimeRoot()));
const executable = electronExecutable(runtime);
const main = join(subject, 'dist/main/index.cjs');
const identity = join(subject, 'dist/build-identity.json');
const proof = join(runtime, '.ai7-runtime.json');
const artifact = { id: 'electron-windows-x64', kind: 'runtime-secondary-artifact', platform: 'win32',
  arch: 'x64', sha256: 'a'.repeat(64) };
const toolchain = { node: process.versions.node, electron: '43.4.1' };
const receipt = { schemaVersion: 1, adapter: 'windows-system-tar', artifactId: artifact.id,
  sha256: artifact.sha256, evidence: { ...toolchain, fts5: true } };
const build = { schema: 1, softwareVersion: '0.1.0', dataVersion: 1, sourceCommit: '', buildNumber: 1, dirty: false };
const ids: string[] = [];
function put(path: string, value: object | string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
}
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org',
  '-c', 'commit.gpgsign=false', ...args], { cwd, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const verify = () => verifyShortSources(roots, ids);

beforeAll(() => {
  for (const root of [control, subject]) {
    put(join(root, '.gitignore'), 'dist/\n.runtime/\n');
    put(join(root, 'config/dependency-artifacts.json'), { toolchain, artifacts: [artifact] });
    put(join(root, 'package.json'), { name: basename(root), version: build.softwareVersion, ai7: { dataVersion: 1 } });
    git(root, 'init', '-q');
    git(root, 'add', '.');
    git(root, 'commit', '-qm', basename(root));
    ids.push(git(root, 'rev-parse', 'HEAD'), git(root, 'rev-parse', 'HEAD^{tree}'));
  }
  build.sourceCommit = ids[2]!;
  put(identity, build);
  put(main, 'throw Error("must never import subject")');
  for (const path of IDENTITY_BOUND_OUTPUTS) put(join(subject, 'dist', path), 'fixture');
  put(proof, receipt);
  put(executable, 'inert');
});

afterAll(() => {
  if (dirname(realpathSync.native(workspace)) === parent) rmSync(workspace, { recursive: true, force: true });
});

it('pairs only the subject main with the control runtime and rechecks both commit/tree pairs', () => {
  expect(verify()).toEqual({ main, executable });
  for (const index of ids.keys()) {
    expect(() => verifyShortSources(roots, ids.with(index, 'f'.repeat(40)))).toThrow('source');
  }
  for (const root of [subject, control]) {
    const extra = join(root, 'unexpected');
    put(extra, 'untracked');
    try { expect(verify).toThrow('source'); } finally { unlinkSync(extra); }
  }
  expect(verify()).toEqual({ main, executable });
});

it('rejects a stale build or bootstrap and missing pieces without falling back to control dist or subject runtime', () => {
  for (const invalid of [{ dirty: true }, { sourceCommit: ids[0] }, { dataVersion: 2 }, { buildNumber: 2 }]) {
    put(identity, { ...build, ...invalid });
    try { expect(verify).toThrow('source'); } finally { put(identity, build); }
  }
  put(proof, { ...receipt, sha256: 'b'.repeat(64) });
  try { expect(verify).toThrow('source'); } finally { put(proof, receipt); }
  put(join(control, 'dist/main/index.cjs'), 'wrong-main');
  put(electronExecutable(join(subject, '.runtime', basename(runtime))), 'wrong-runtime');
  for (const path of [main, join(subject, 'dist/renderer/index.html'), executable]) {
    unlinkSync(path);
    try { expect(verify).toThrow('source'); } finally { put(path, 'fixture'); }
  }
  expect(verify()).toEqual({ main, executable });
});

it('refuses swapped roots, workspace aliases, hard links and redirected output directories', () => {
  expect(() => verifyShortSources({ workspace, control: subject, subject: control }, ids)).toThrow('source');
  expect(() => verifyShortSources({ ...roots, workspace: workspace + '/.' }, ids)).toThrow('source');
  const alias = join(workspace, 'alias');
  linkSync(main, alias);
  try { expect(verify).toThrow('source'); } finally { unlinkSync(alias); }
  const directory = dirname(main);
  const other = join(workspace, 'other');
  expect(realpathSync.native(directory)).toBe(join(workspace, 'subject/dist/main'));
  renameSync(directory, other);
  symlinkSync(other, directory, 'junction');
  try { expect(verify).toThrow('source'); } finally { unlinkSync(directory); renameSync(other, directory); }
  expect(verify()).toEqual({ main, executable });
});

it('admits only the three explicit CI layers with exact IDs and refuses this non-hosted process before launch', () => {
  const invoke = (...args: string[]) => spawnSync(process.execPath, ['e2e/run-short-ci.mjs', ...args],
    { env: { SystemRoot: process.env.SystemRoot }, encoding: 'utf8', windowsHide: true });
  for (const args of [['probe-occluded', '1440x900', ...ids], ['probe-recovery', '1440x900', ...ids],
    ['J-05', '1440x900', ...ids], ['pr-smoke', '800x600', ...ids], ['short-review', ...ids],
    ['short-edit', '1024x720', ...ids, '../other'], ['pr-smoke', '1440x900', ...ids.with(2, 'HEAD')]]) {
    const result = invoke(...args);
    expect(result.status).toBe(2);
    expect(result.stdout.trim()).toBe('SHORT_DONE/invalid/unknown/unknown/fail/arguments');
    expect(result.stderr).toBe('');
  }
  for (const layer of ['pr-smoke', 'short-review', 'short-edit']) {
    const result = invoke(layer, '1440x900', ...ids);
    expect(result.status).toBe(1);
    expect(result.stdout.trim().split(/\r?\n/).at(-1)).toBe('SHORT_DONE/' + layer + '/1440x900/unknown/fail/source');
    expect(result.stderr).toBe('');
  }
});
