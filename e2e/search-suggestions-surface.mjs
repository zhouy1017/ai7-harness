import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { journeyCheckFailure } from './controller.mjs';

/**
 * Google's Search Suggestions as the pinned Electron draws them (#1771 W6, ADR 0110), for J-01. The provider-free routes never
 * have any, so nothing on a page can show them. This stage starts Electron a second time, after the product has closed, on
 * `search-suggestions-surface-main.mjs` bundled with the product's own drawing module, and gives that module synthetic markup.
 * The product has no argument, switch or entry for it. The second Electron has its own empty profile inside the run root, its
 * sandbox on, the product environment and the product's network switches, and never outlives the stage.
 *
 * It says only which of the cases below hold. Its markup, pictures, addresses and stderr are not read back.
 */
const CASES = Object.freeze([
  'surface-started', 'picture-scale-1', 'picture-scale-1-5', 'picture-scale-2', 'picture-colours', 'picture-link-box', 'sideways-row-whole',
  'light-links', 'dark-links', 'inert-handler', 'drawn-every-time',
  'refused-script', 'refused-form', 'refused-frame', 'refused-refresh', 'refused-remote-image', 'refused-remote-background', 'refused-remote-style', 'refused-remote-font', 'refused-remote-symbol',
  'refused-script-address', 'refused-insecure-address', 'refused-local-address', 'refused-covered', 'refused-overlaid', 'refused-turned',
  'stopped-at-once', 'no-window-left', 'nothing-stored',
  'canary-answers-node', 'canary-answers-chromium', 'denied-session-fetch', 'denied-session-page', 'denied-session-file', 'canary-silent',
]);
const LINE = 'AI7_SUGGESTIONS_SURFACE/';
const STAGE_TIMEOUT_MS = 120_000;
const MAX_OUTPUT = 64 * 1024;
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function requireSurface(condition, check) {
  if (!condition) throw journeyCheckFailure('J-01', check);
}

/** Bundles the drawing module, runs it in its own Electron, and requires every case. `throwIfRequested` ends it on a cancellation. */
export async function checkSearchSuggestionsSurface({ executable, environment, runRoot, throwIfRequested }) {
  const proofRoot = resolve(runRoot, 'search-suggestions-surface');
  const profile = resolve(proofRoot, 'profile');
  let child;
  let closed;
  try {
    await mkdir(profile, { recursive: true });
    const entry = resolve(proofRoot, 'main.cjs');
    await build({ entryPoints: [fileURLToPath(new URL('./search-suggestions-surface-main.mjs', import.meta.url))], outfile: entry, absWorkingDir: ROOT,
      bundle: true, platform: 'node', format: 'cjs', target: 'node24.18', external: ['electron'], logLevel: 'silent' });
    throwIfRequested();
    child = spawn(executable, ['--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--disable-domain-reliability',
      '--disable-sync', '--metrics-recording-only', '--no-first-run', `--user-data-dir=${profile}`, entry, String(process.pid)],
    { cwd: proofRoot, env: environment, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { if (output.length < MAX_OUTPUT) output += chunk; });
    closed = new Promise((settle) => { child.once('error', () => settle(null)); child.once('close', (code) => settle(code)); });
    const deadline = Date.now() + STAGE_TIMEOUT_MS;
    let code;
    while (code === undefined) {
      code = await Promise.race([closed, new Promise((settle) => { setTimeout(settle, 250); })]);
      throwIfRequested();
      requireSurface(code !== undefined || Date.now() < deadline, 'search-suggestions-timeout');
    }
    const said = new Set(output.split(/\r?\n/u).filter((line) => line.startsWith(LINE)).map((line) => line.slice(LINE.length)));
    for (const name of CASES) requireSurface(said.has(name), `search-suggestions-${name}`);
    requireSurface(code === 0 && said.size === CASES.length, 'search-suggestions-ended');
  } finally {
    if (child !== undefined && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
    // Electron's own helpers let go of the profile a moment after it ends.
    await rm(proofRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
}
