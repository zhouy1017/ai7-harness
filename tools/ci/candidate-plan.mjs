import { spawnSync } from 'node:child_process';
import { selectShort } from '../../e2e/select-short.mjs';
import { readChangeScope } from './change-scope.mjs';

// What a queue candidate must pass (ADR 0111, #1849), decided by trusted control code over the exact
// commit that would land on the latest target. `prepare` and `merge` each derive it from Git objects, so
// neither takes it from the other, from the pull request or from anything the tested code printed.

const SHA = /^[a-f0-9]{40}$/u;

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (result.error || result.status !== 0) throw new Error('candidate-git-input');
  return result.stdout.trim();
}

/**
 * The plan for `commit`, whose only parent must be `base`. Proven prose needs its documentation checks.
 * Otherwise #1848's reviewed map of the complete difference picks one or two short paths, and the whole
 * admitted set for every high-risk, unmapped or unclear change.
 */
export function planCandidate({ cwd, base, commit }) {
  if (!SHA.test(base) || !SHA.test(commit) || git(cwd, ['show', '-s', '--format=%P', commit]) !== base) throw new Error('candidate-parent');
  const tree = git(cwd, ['show', '-s', '--format=%T', commit]);
  const change = readChangeScope({ cwd, base, head: commit });
  // Nothing to land, or a difference Git cannot read whole, is not a smaller test: it is no candidate.
  if (change.mergeBase !== base) throw new Error(`candidate-difference-${change.reason}`);
  const bound = { base, commit, tree, fingerprint: change.fingerprint };
  if (change.scope === 'documentation') return { ...bound, mode: 'documentation', scenes: [], reasons: [change.reason] };
  const { candidate } = selectShort({ cwd, base, head: commit, fingerprint: change.fingerprint });
  return candidate.mode === 'short' ? { ...bound, mode: 'short', scenes: candidate.layers, reasons: ['mapped-ordinary-change'] }
    : { ...bound, mode: 'full', scenes: [], reasons: candidate.reasons ?? ['unclear-selection'] };
}
