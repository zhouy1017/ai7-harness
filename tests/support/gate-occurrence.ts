type Step = { name: string; status?: string; conclusion: string | null };
type Job = { parallel?: boolean; status: string; steps?: readonly Step[] };
type Timed<J extends Job> = Omit<J, 'steps'> & { started_at: string; completed_at: string | null;
  steps: (NonNullable<J['steps']>[number] & { number: number; started_at: string; completed_at: string })[] };

const at = (start: number, seconds: number) => new Date(start + seconds * 1_000).toISOString().replace('.000Z', 'Z');

/**
 * Gives a run and its jobs the times and step numbers GitHub returns: stages in order, sibling windows
 * overlapping inside the same attempt. Only a job still running has no end.
 */
export function inAttemptOrder<R extends object, J extends Job>(run: R & { run_started_at?: string }, jobs: readonly J[]) {
  const start = Date.parse(run.run_started_at ?? '2026-01-05T00:00:00Z');
  let stage = -1;
  return {
    run: { ...run, run_started_at: at(start, 0), updated_at: at(start, Math.max(1_000, jobs.length * 100)) },
    jobs: jobs.map((job, index) => {
      if (!job.parallel || !jobs[index - 1]?.parallel) stage++;
      const began = stage * 100 + 1;
      const steps = job.steps?.map((step, order) => ({ ...step, number: order + 1, started_at: at(start, began + order), completed_at: at(start, began + order + 1) }));
      return { ...job, started_at: at(start, began), completed_at: job.status === 'completed' ? at(start, began + 90) : null, ...(steps === undefined ? {} : { steps }) } as Timed<J>;
    }),
  };
}
