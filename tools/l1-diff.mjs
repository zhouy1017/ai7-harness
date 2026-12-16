import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function git(cwd, ...args) {
  const result = spawnSync('git', ['--no-optional-locks', '--no-replace-objects', '-C', cwd, ...args], {
    cwd: import.meta.dirname, windowsHide: true, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (result.error || result.status !== 0) throw new Error('git-input');
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(result.stdout);
}

function oid(output) {
  if (!/^[a-f0-9]{40}\n$/.test(output)) throw new Error('ambiguous-revision');
  return output.trim();
}

function fields(output) {
  if (!output) return [];
  const parts = output.split('\0');
  if (parts.pop() !== '' || parts.includes('')) throw new Error('incomplete-diff');
  return parts;
}

// Only a committed tree comparison can establish the exact before/after
// contents reviewed by the control. A list of paths or a staged edit cannot.
const committed = new WeakMap();

export function changeDigest(changes, paths) {
  const required = new Set(paths);
  const pairs = new Map();
  for (const change of changes) {
    if (!change.paths.some(path => required.has(path))) continue;
    const path = change.paths[0], pair = committed.get(change);
    if (!pair || pair.path !== path || change.paths.length !== 1 || pair.status !== change.status || pairs.has(path)) return null;
    pairs.set(path, pair.header);
  }
  if (!pairs.size || pairs.size !== required.size) return null;
  return createHash('sha256').update(JSON.stringify([...required].sort().map(path => [path, pairs.get(path)]))).digest('hex');
}

export function parseChanges(output) {
  return parseRecords(output, false);
}

// --raw includes index object IDs, so even staged edits hidden by a worktree revert change the identity.
function parseRecords(output, fromTrees) {
  const parts = fields(output);
  const changes = [];
  for (let i = 0; i < parts.length;) {
    const raw = parts[i++];
    const header = /^:\d{6} \d{6} [a-f0-9]{40} [a-f0-9]{40} ([AMDT]|R\d{3})$/.exec(raw);
    if (!header) throw new Error('incomplete-diff');
    const status = header[1][0];
    const count = status === 'R' ? 2 : 1;
    const paths = parts.slice(i, i + count);
    i += count;
    if (paths.length !== count) throw new Error('incomplete-diff');
    const change = { status, paths };
    if (fromTrees && (status === 'A' || status === 'M') && /^:(?:000000|100644) 100644 /.test(raw)) {
      committed.set(change, { path: paths[0], status, header: raw });
    }
    changes.push(change);
  }
  return changes;
}

// Trusted callers supply the exact base and head in their own checkout. No checkout or candidate code execution.
// Local commit/PR runs additionally include the index, working tree and all non-ignored new files.
export function readChanges({ cwd = process.cwd(), base, head = 'HEAD', pending = false }) {
  if (git(cwd, 'rev-parse', '--show-prefix') !== '\n') throw new Error('not-repository-root');
  const revision = ref => oid(git(cwd, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}'));
  const target = revision(base);
  const tip = revision(head);
  const mergeBase = oid(git(cwd, 'merge-base', '--all', target, tip));
  const digest = createHash('sha256').update(target).update(tip);
  function diff(...range) {
    const raw = git(cwd, 'diff', '--raw', '-z', '--no-abbrev', '--no-ext-diff', '--no-textconv',
      '--ignore-submodules=none', '--find-renames', ...range, '--');
    if (raw) digest.update(range[0] ?? 'worktree').update(raw).update('\0');
    return parseRecords(raw, range.length === 2 && range[0] === mergeBase && range[1] === tip);
  }
  const changes = diff(mergeBase, tip);
  if (pending) {
    changes.push(...diff('--cached', tip));
    const dirty = diff();
    const added = fields(git(cwd, 'ls-files', '-z', '--others', '--exclude-standard'));
    dirty.push(...added.map(path => ({ status: 'A', paths: [path] })));
    changes.push(...dirty);
    for (const { status, paths } of dirty) {
      if (status === 'D') continue;
      const path = paths.at(-1);
      const file = join(cwd, path);
      if (!lstatSync(file).isFile() || /(?:\.key\.txt|\.pem|\.key|(?:^|\/)\.env(?:\..*)?)$/i.test(path)) {
        throw new Error('unsupported-input');
      }
      digest.update(path).update('\0').update(createHash('sha256').update(readFileSync(file)).digest());
    }
  }
  if (!changes.length) throw new Error('empty-diff');
  const paths = [...new Set(changes.flatMap(change => change.paths))];
  return { base: target, head: tip, mergeBase, changes, paths, fingerprint: digest.digest('hex') };
}

// Resolve a named branch again at completion. Do not silently test stale remote-tracking refs.
export function localChanges(target, cwd = process.cwd()) {
  const ref = git(cwd, 'rev-parse', '--symbolic-full-name', '--verify', '--end-of-options', target).trim();
  if (!/^refs\/(heads|remotes)\//.test(ref)) throw new Error('target-branch-required');
  const snapshot = readChanges({ cwd, base: ref, pending: true });
  const remote = /^refs\/remotes\/([^/]+)\/(.+)$/.exec(ref);
  if (remote) {
    const branch = 'refs/heads/' + remote[2];
    const advertised = git(cwd, 'ls-remote', '--exit-code', '--heads', '--', remote[1], branch);
    if (advertised !== snapshot.base + '\t' + branch + '\n') throw new Error('stale-target');
  }
  return snapshot;
}
