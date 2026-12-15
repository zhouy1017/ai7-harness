import { appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parseBuildIdentity } from '../build-identity.mjs';
import { FINAL_DEV_JOBS, resolveNightlySource } from '../release.mjs';
import { FINAL_CONFIRM_STEPS, FINAL_WINDOWS, QUEUE_PATH, jobsComplete } from './release-authority.mjs';

const repository = 'zhouy1017/ai7-harness';
const validSha = value => /^[a-f0-9]{40}$/u.test(value ?? '') && !/^0+$/u.test(value);
const prefix = 'Full Gate over the final dev / Confirm final dev ';
const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();

// The checkout stays at workflow_sha. Resolve the integrated source exactly once, as Git data.
export function finalSource(read, control, id) {
  if (!validSha(control) || read('rev-parse', 'HEAD') !== control ||
      read('rev-parse', '--is-shallow-repository') !== 'false') throw new Error('wrong-control');
  const sha = read('rev-parse', '--verify', 'refs/remotes/origin/dev^{commit}');
  if (!validSha(sha)) throw new Error('missing-tip');
  read('merge-base', '--is-ancestor', control, sha);
  const manifest = JSON.parse(read('show', sha + ':package.json'));
  const identity = parseBuildIdentity({ schema: 1, softwareVersion: manifest.version, dataVersion: manifest.ai7?.dataVersion,
    buildNumber: Number(read('rev-list', '--count', sha)), sourceCommit: sha, dirty: false });
  return resolveNightlySource(identity, id);
}

// No log, artifact or candidate receipt is consulted. The final call's name binds its actual
// input SHA. Its confirmation runs even when Windows was skipped, and fails in that case.
export function finalPassed({ run, jobs }, { control, sha, runId, attempt, confirming = false }) {
  if (!validSha(control) || !validSha(sha) || run?.path !== QUEUE_PATH ||
      !['schedule', 'workflow_dispatch'].includes(run.event) || run.head_branch !== 'dev' ||
      run.repository?.full_name !== repository || run.head_repository?.full_name !== repository ||
      run.head_sha !== control || run.id !== runId || run.run_attempt !== attempt ||
      (confirming ? run.status !== 'in_progress' || run.conclusion !== null :
        run.status !== 'completed' || !['success', 'failure'].includes(run.conclusion))) return false;
  const [resolve, full] = FINAL_DEV_JOBS;
  const manifest = [resolve, { ...full, ...FINAL_WINDOWS },
    { name: prefix + sha, steps: FINAL_CONFIRM_STEPS, publisher: true }];
  return jobsComplete({ run, jobs, manifest, publishing: confirming });
}

// A missing batch, failed final, changed starting tip or attempt cannot be bridged by a
// candidate. The next batch still runs its final check, including an authorized repair.
export function mayMergeAfter(previous, current) {
  if (!previous?.run || !Array.isArray(previous.jobs) || previous.run.run_number + 1 !== current.run_number ||
      previous.run.workflow_id !== current.workflow_id || previous.run.id >= current.id ||
      !Number.isSafeInteger(current.workflow_id) || current.status !== 'in_progress' || current.conclusion !== null ||
      current.path !== QUEUE_PATH || current.head_branch !== 'dev' || current.repository?.full_name !== repository) return false;
  return finalPassed(previous, { control: previous.run.head_sha, sha: current.head_sha,
    runId: previous.run.id, attempt: previous.run.run_attempt });
}

async function main([command, ...rest], env) {
  const control = env.GITHUB_WORKFLOW_SHA;
  const id = Number(env.GITHUB_RUN_ID), attempt = Number(env.GITHUB_RUN_ATTEMPT);
  if (rest.length || env.GITHUB_REPOSITORY !== repository || env.GITHUB_REF !== 'refs/heads/dev' ||
      env.GITHUB_WORKFLOW_REF !== repository + '/' + QUEUE_PATH + '@refs/heads/dev' ||
      !Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(attempt) || attempt <= 0 ||
      !validSha(control) || git('rev-parse', 'HEAD') !== control) throw new Error('wrong-run');
  if (command === 'resolve') {
    const { sha, version, eligible } = finalSource(git, control, String(id));
    appendFileSync(env.GITHUB_OUTPUT, 'sha=' + sha + '\nversion=' + version + '\neligible=' + eligible + '\n');
    return;
  }
  if (command !== 'confirm' || env.WINDOWS_RESULT !== 'success') throw new Error('missing-windows');
  const sha = env.FINAL_SHA;
  const { settledOccurrence, api } = await import('./queue.mjs');
  if (!finalPassed(settledOccurrence(repository, id), { control, sha, runId: id, attempt, confirming: true }) ||
      api(repository, 'git/ref/heads/dev').object?.sha !== sha) throw new Error('incomplete-final');
  console.log('FINAL/verified/' + sha);
}

if (import.meta.main) {
  try { await main(process.argv.slice(2), process.env); }
  catch { console.error('FINAL/refused'); process.exitCode = 1; }
}
