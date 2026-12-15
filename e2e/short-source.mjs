import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { IDENTITY_BOUND_OUTPUTS, parseBuildIdentity } from '../src/shared/build-identity.ts';
import { electronExecutable, electronRuntimeRoot } from '../tools/electron-runtime.mjs';
import { requireShort, ShortFailure } from './short-controller.mjs';

const check = ok => requireShort(ok, 'source');

function exact(path, directory = false) {
  const stat = lstatSync(path);
  check(directory ? stat.isDirectory() : stat.isFile() && stat.size > 0 && stat.nlink === 1);
  check(realpathSync.native(path) === path);
  return path;
}

const json = path => JSON.parse(readFileSync(exact(path), 'utf8'));

// Run Git from control even when inspecting subject. Never resolve a tool
// from the candidate directory, inherit Git selectors, or print its output.
function git(control, root, ...args) {
  return execFileSync('git', ['--no-replace-objects', '--no-optional-locks', '-C', root, ...args], {
    cwd: control, timeout: 15_000, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
      GIT_CONFIG_NOSYSTEM: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

function checkout(control, root, sha, tree) {
  exact(root, true);
  exact(join(root, '.git'), true);
  check(!existsSync(join(root, '.git', 'info', 'grafts')));
  const identity = git(control, root, 'rev-parse', '--show-toplevel', '--is-shallow-repository', 'HEAD', 'HEAD^{tree}');
  const [top, shallow, commit, actualTree] = identity.split(/\r?\n/);
  check(resolve(top) === root && shallow === 'false' && commit === sha && actualTree === tree);
  check(!git(control, root, 'status', '--porcelain=v1', '--untracked-files=normal', '--ignore-submodules=none'));
  check(!git(control, root, 'ls-files', '--', 'dist', '.runtime'));
}

// The approved runtime comes from control's verified bootstrap. A candidate
// requiring a different Electron must wait for matching control deployment.
function runtime(control, subject) {
  const manifest = root => json(join(root, 'config', 'dependency-artifacts.json'));
  const trusted = manifest(control), tested = manifest(subject);
  const windows = config => {
    const artifacts = config.artifacts.filter(item => item.kind === 'runtime-secondary-artifact'
      && item.platform === 'win32' && item.arch === 'x64');
    check(artifacts.length === 1 && artifacts[0].id === 'electron-windows-x64');
    return artifacts[0];
  };
  const path = join(control, '.runtime', basename(electronRuntimeRoot()));
  const receipt = json(join(path, '.ai7-runtime.json'));
  check(receipt.schemaVersion === 1 && receipt.artifactId === 'electron-windows-x64'
    && receipt.adapter === 'windows-system-tar' && /^[a-f0-9]{64}$/.test(receipt.sha256)
    && receipt.sha256 === windows(trusted).sha256
    && receipt.sha256 === windows(tested).sha256 && receipt.evidence.electron === trusted.toolchain.electron
    && receipt.evidence.electron === tested.toolchain.electron && receipt.evidence.node === process.versions.node
    && receipt.evidence.node === trusted.toolchain.node && receipt.evidence.node === tested.toolchain.node
    && receipt.evidence.fts5 === true);
  return exact(electronExecutable(path));
}

// The two expected SHA/tree pairs belong to the routing job. Recheck them
// before a relaunch and on completion. Only read data from subject here.
export function verifyShortSources({ workspace, control, subject }, [controlSha, controlTree, subjectSha, subjectTree]) {
  try {
    check(isAbsolute(workspace) && resolve(workspace) === workspace && exact(workspace, true)
      && control === join(workspace, 'control') && subject === join(workspace, 'subject'));
    checkout(control, control, controlSha, controlTree);
    checkout(control, subject, subjectSha, subjectTree);
    const dist = join(subject, 'dist');
    const built = parseBuildIdentity(json(join(dist, 'build-identity.json')));
    const pkg = json(join(subject, 'package.json'));
    check(!built.dirty && built.sourceCommit === subjectSha && built.softwareVersion === pkg.version
      && built.dataVersion === pkg.ai7.dataVersion
      && String(built.buildNumber) === git(control, subject, 'rev-list', '--count', subjectSha));
    // Main additionally checks its compiled identity and the output digests
    // before opening the Book. Do not import any of these files in control.
    for (const path of IDENTITY_BOUND_OUTPUTS) exact(join(dist, path));
    return { main: exact(join(dist, 'main', 'index.cjs')), executable: runtime(control, subject) };
  } catch {
    throw new ShortFailure('source');
  }
}
