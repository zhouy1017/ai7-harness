import { readFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const adapter = join(root, '.cache/service', `launch-entry-${process.pid}.mjs`);
let response: (context: Record<string, unknown>) => Promise<unknown>;
beforeAll(async () => {
  await mkdir(join(root, '.cache/service'), { recursive: true });
  const source = await readFile(join(root, 'src/service/index.ts'), 'utf8');
  const boundary = source.lastIndexOf('\nawait run().catch(');
  if (boundary < 0) throw new Error('SERVICE_STARTUP_BOUNDARY_NOT_FOUND');
  // The same adapter seam as wal-checkpoint.test.ts: execute the production dispatcher without booting Electron/service.
  await build({ stdin: { resolveDir: join(root, 'src/service'), sourcefile: 'index.ts', loader: 'ts', contents: source.slice(0, boundary) + `
import { StoreError } from './store-records.js';
export async function response(c) {
  StoreErrorClass = StoreError;
  return dispatch(c.store, undefined, c.jobs, c.analysisExecution, c.reviewRuns, undefined, c.fastRole, undefined,
    c.request, undefined, c.policy, c.connectivity, c.background);
}` }, outfile: adapter, bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node24.18', logLevel: 'silent' });
  response = (await import(pathToFileURL(adapter).href)).response;
});
afterAll(async () => { await rm(adapter, { force: true }); });

it('routes a scoped launch preview through the fast-role owner at the service entry (#1657 F2)', async () => {
  const answer = { steps: [], scope: '所选文字', units: 1, reference: [], send: '上下文', usage: '一次', adaptations: [] };
  const previewScopedEdit = vi.fn(() => answer), previewTaskLaunch = vi.fn(() => { throw new Error('wrong owner'); });
  const input = { instruction: '检查所选文字' };
  expect(await response({ store: { replacementWaiting: () => false, previewTaskLaunch }, fastRole: { requests: { previewScopedEdit } },
    policy: { operationalScope: 'development-ci' },
    request: { id: 'request', op: 'previewTaskLaunch', input: { bookId: 'book', launch: { operation: 'startScopedAiEdit', input } } } }))
    .toMatchObject({ ok: true, result: answer });
  expect(previewScopedEdit).toHaveBeenCalledExactlyOnceWith('book', input);
  expect(previewTaskLaunch).not.toHaveBeenCalled();
});

it('refuses a new prepared plan with a stale effort before starting the job', async () => {
  const stale = Object.assign(new Error('之前选的强度现在不可用，请重新选择。'), { code: 'MODEL_EFFORT_INVALID' });
  const requireCurrentModelRoleEffort = vi.fn(() => { throw stale; });
  await expect(response({ store: { replacementWaiting: () => false, requireCurrentModelRoleEffort },
    policy: { operationalScope: 'ordinary-production' }, request: { id: 'request', op: 'prepareBaselineAnalysis', input: {} } })).rejects.toBe(stale);
  expect(requireCurrentModelRoleEffort).toHaveBeenCalledExactlyOnceWith('foreground-pro');
});

it('keeps review preparation behind both the replacement gate and current effort check', async () => {
  const stale = new Error('stale effort');
  const requireCurrentModelRoleEffort = vi.fn(() => { throw stale; });
  const startReviewRunPreparation = vi.fn();
  const prepare = (waiting: boolean) => response({
    policy: { operationalScope: 'ordinary-production' }, jobs: { startReviewRunPreparation },
    store: { replacementWaiting: () => waiting, requireCurrentModelRoleEffort },
    request: { id: 'request', op: 'prepareReviewRun', input: {} },
  });
  await expect(prepare(true)).rejects.toMatchObject({ code: 'DATABASE_REPLACEMENT_WAITING' });
  expect(requireCurrentModelRoleEffort).not.toHaveBeenCalled();
  await expect(prepare(false)).rejects.toBe(stale);
  expect(requireCurrentModelRoleEffort).toHaveBeenCalledExactlyOnceWith('foreground-pro');
  expect(startReviewRunPreparation).not.toHaveBeenCalled();
});

it('drives quick start exactly once on admission, never on replay, fallback or refusal', async () => {
  const input = { bookId: 'book', reviewRunId: 'review', planEnvelopeDigest: 'a'.repeat(64), ruleVersionId: 'rule' };
  const drive = vi.fn(), projection = { bookId: input.bookId, run: { reviewRunId: input.reviewRunId } };
  const inspectReviewWorkspace = vi.fn(() => projection);
  const refusal = new Error('approval changed');
  const quickStartReviewRun = vi.fn()
    .mockResolvedValueOnce({ outcome: 'started', dispatch: true, reasons: [] })
    .mockResolvedValueOnce({ outcome: 'started', dispatch: false, reasons: [] })
    .mockResolvedValueOnce({ outcome: 'fell-back', dispatch: false, reasons: ['unconfirmed'] })
    .mockRejectedValueOnce(refusal);
  const start = () => response({
    store: { replacementWaiting: () => false, quickStartReviewRun, inspectReviewWorkspace },
    reviewRuns: { drive }, connectivity: { planConnectivity: {} },
    request: { id: 'request', op: 'quickStartReviewRun', input },
  });
  expect(await start()).toMatchObject({ ok: true, result: { outcome: 'started', projection } });
  expect(drive).toHaveBeenCalledExactlyOnceWith('review');
  expect(drive).toHaveBeenCalledBefore(inspectReviewWorkspace);
  expect(await start()).toMatchObject({ result: { outcome: 'started' } });
  expect(await start()).toMatchObject({ result: { outcome: 'fell-back', reasons: ['unconfirmed'] } });
  await expect(start()).rejects.toBe(refusal);
  expect(drive).toHaveBeenCalledOnce();
  expect(inspectReviewWorkspace).toHaveBeenCalledTimes(3);
});

it('holds an idle review launch until the service execution owner reports quiet (#1657 F6)', async () => {
  let release!: () => void;
  const quiet = new Promise<void>(resolve => { release = resolve; });
  const drive = vi.fn(), nudge = vi.fn(), admitIdleReview = vi.fn((_id, start) => start());
  const projection = { run: { reviewRunId: 'review', state: 'waiting' } };
  const launchReviewRun = vi.fn(() => ({ projection, repeated: false }));
  const input = { bookId: 'book', startWhen: 'idle' };
  await response({ store: { replacementWaiting: () => false, launchReviewRun, admitIdleReview, inspectReviewWorkspace: () => projection },
    analysisExecution: { whenBackgroundIdle: () => quiet }, reviewRuns: { drive }, background: { nudge }, policy: {},
    connectivity: { planConnectivity: { reading: () => 'online' }, preflight: async () => undefined },
    request: { id: 'request', op: 'launchReviewRun', input } });
  expect(launchReviewRun).toHaveBeenCalledExactlyOnceWith(input, {}, 'now');
  expect(nudge).toHaveBeenCalledOnce();
  expect(admitIdleReview).not.toHaveBeenCalled();
  expect(drive).not.toHaveBeenCalled();
  release(); await quiet; await Promise.resolve();
  expect(admitIdleReview).toHaveBeenCalledExactlyOnceWith('review', expect.any(Function));
  expect(drive).toHaveBeenCalledExactlyOnceWith('review');
});
