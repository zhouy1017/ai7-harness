// Keep GitHub times and release evidence independent of the verifying host's time zone.
export function utc(value) {
  if (typeof value !== 'string') return NaN;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return NaN;
  const canonical = new Date(ms).toISOString();
  return value === canonical || value === canonical.replace('.000Z', 'Z') ? ms : NaN;
}

// A rerun can give carried jobs new IDs and attempt numbers while retaining old times.
// Callers own trusted workflow, event, policy, unique job selection and overall result.
// Only an active publisher supplies current = { runId, attempt, controlSha } from its
// trusted execution context (numeric IDs, full SHA), never from candidate output.
export function completedJobInAttempt(run, job, current) {
  if (!Number.isSafeInteger(run?.id) || run.id <= 0 || !Number.isSafeInteger(run.run_attempt) || run.run_attempt <= 0 ||
    typeof run.head_sha !== 'string' || !/^[a-f0-9]{40}$/u.test(run.head_sha) || run.head_sha === '0'.repeat(40) ||
    job?.run_id !== run.id || job.run_attempt !== run.run_attempt || job.head_sha !== run.head_sha ||
    job.status !== 'completed' || job.conclusion !== 'success') return false;
  if (current !== undefined && (current?.runId !== run.id || current.attempt !== run.run_attempt ||
    current.controlSha !== run.head_sha)) return false;
  const completed = run.status === 'completed' && ['success', 'failure'].includes(run.conclusion);
  const publishing = run.status === 'in_progress' && run.conclusion === null && current !== undefined;
  if (!completed && !publishing) return false;
  const start = utc(job.started_at);
  const end = utc(job.completed_at);
  // updated_at need not advance as each prerequisite completes in an active run.
  const limit = completed ? utc(run.updated_at) : Date.now();
  return utc(run.run_started_at) <= start && start <= end && end <= limit;
}

// Use the ordered names from the trusted manifest. Unrelated steps cannot supply a pass.
export function requiredStepsInJob(job, names) {
  if (!Array.isArray(job?.steps) || !Array.isArray(names) || !names.length) return false;
  const steps = job.steps.filter((step) => names.includes(step?.name));
  if (steps.length !== names.length) return false;
  let previousEnd = utc(job.started_at);
  let previousNumber = 0;
  for (const [index, step] of steps.entries()) {
    const start = utc(step.started_at);
    const end = utc(step.completed_at);
    if (step.name !== names[index] || step.status !== 'completed' || step.conclusion !== 'success' ||
      !Number.isSafeInteger(step.number) || step.number <= previousNumber ||
      !(previousEnd <= start && start <= end && end <= utc(job.completed_at))) return false;
    previousEnd = end;
    previousNumber = step.number;
  }
  return true;
}
