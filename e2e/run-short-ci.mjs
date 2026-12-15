// Windows hosted job only. Both checkouts use pnpm run bootstrap. Only
// subject builds. From subject, invoke the reviewed sibling with:
// node ../control/e2e/run-short-ci.mjs layer window controlSha controlTree subjectSha subjectTree
import { release, version } from 'node:os';
import { dirname, join } from 'node:path';
import { requireShort, runShort } from './short-controller.mjs';
import { verifyShortSources } from './short-source.mjs';

const [layer, size, ...ids] = process.argv.slice(2);
const allowed = ['pr-smoke', 'short-review', 'short-edit'].includes(layer)
  && ids.length === 4 && ids.every(id => /^[0-9a-f]{40}$/.test(id));

process.exitCode = await runShort(allowed ? layer : null, size, async trace => {
  const { GITHUB_ACTIONS, RUNNER_OS, AI7_CI_WINDOWS_SERVER_2025, GITHUB_WORKSPACE } = process.env;
  const control = dirname(import.meta.dirname);
  requireShort(process.platform === 'win32' && process.arch === 'x64' && /Windows Server 2025/i.test(version())
    && Number(release().split('.')[2]) >= 26100 && GITHUB_ACTIONS === 'true' && RUNNER_OS === 'Windows'
    && AI7_CI_WINDOWS_SERVER_2025 === '1' && process.argv[1] === join(control, 'e2e', 'run-short-ci.mjs'), 'source');

  const budget = 600_000;
  const deadline = performance.now() + budget;
  const signal = AbortSignal.timeout(budget);
  const verify = () => verifyShortSources({ workspace: GITHUB_WORKSPACE, control, subject: process.cwd() }, ids);
  const source = verify();
  const { performShort } = await import('./short-scenes.mjs');
  await performShort({ ...trace, ci: { ...source, signal, verify } });
  verify();
  // Synchronous Git checks can delay delivery of the abort event.
  requireShort(!signal.aborted && performance.now() < deadline, 'timeout');
});
