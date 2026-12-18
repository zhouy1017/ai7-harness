import { utc } from './attempt-time.mjs';
import {
  PR_GATE_ACTIVE, PR_GATE_PATH, FULL_GATE_PATH, REQUIRED_STATUS, prPublisher, prGateIdentity, GATE_PUBLISH_JOB, hostedGatePassed,
} from './release-authority.mjs';

// A status is only a pointer. Re-read the publisher's check from GitHub, the exact
// attempt and the current PR inputs. No URL or check id supplied by the subject is fetched.
export function requiredPrPassed(io, bound, active = PR_GATE_ACTIVE) {
  const { repo, head, controlSha, base } = bound;
  const branch = bound.reviewed && !active ? 'verification/wave1-' + base : 'dev';
  const current = () => branch === 'dev' ? io.currentControl(controlSha) :
    bound.target === 'dev' && controlSha !== head && io.currentControl(base) && io.branchTip(branch) === controlSha;
  const status = io.latestStatus(head);
  const url = 'https://github.com/' + repo + '/actions/runs/';
  if (status?.context !== REQUIRED_STATUS || status.state !== 'success' ||
      status.creator?.login !== 'github-actions[bot]' || status.creator.type !== 'Bot' ||
      !status.target_url?.startsWith(url) || !/^[1-9]\d*$/u.test(status.target_url.slice(url.length))) return false;
  const id = Number(status.target_url.slice(url.length));
  if (!Number.isSafeInteger(id) || !current()) return false;
  const { run, jobs } = io.occurrence(id);
  if (run?.id !== id || run.path !== (active ? PR_GATE_PATH : FULL_GATE_PATH) ||
      run.head_branch !== branch || run.repository?.full_name !== repo || run.head_repository?.full_name !== repo ||
      !hostedGatePassed({ ...bound, candidate: head, active, run, jobs })) return false;
  const publisher = jobs.find(job => job.name === (active ? prPublisher({ scope: bound.scope, identity: prGateIdentity(bound) }) : GATE_PUBLISH_JOB));
  if (!publisher || !(utc(publisher.started_at) <= utc(status.created_at) && utc(status.created_at) <= utc(publisher.completed_at))) return false;
  const checkUrl = 'https://api.github.com/repos/' + repo + '/check-runs/';
  const checkId = publisher.check_run_url?.slice(checkUrl.length);
  if (!publisher.check_run_url?.startsWith(checkUrl) || !/^[1-9]\d*$/u.test(checkId)) return false;
  const check = io.checkRun(checkId);
  if (check?.app?.id !== 15368 || String(check.id) !== checkId || check.status !== 'completed' ||
      check.conclusion !== 'success' || check.head_sha !== controlSha || check.name !== publisher.name) return false;
  // Evidence expires on a new attempt, status, control or reference, including moves during these reads.
  const latest = io.latestStatus(head);
  return Number.isSafeInteger(status.id) && latest?.id === status.id && latest.state === 'success' &&
    io.currentAttempt(id) === run.run_attempt && current() && io.branchTip(bound.target) === base;
}
