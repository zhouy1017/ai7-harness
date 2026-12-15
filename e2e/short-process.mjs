import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { awaitWithinDeadline } from './controller.mjs';
import { waitShort } from './short-input.mjs';
import { CLOSE_STEPS } from './readiness-trace.mjs';
import { pickerPoint, requireShort, ShortFailure } from './short-controller.mjs';

const bounded = (operation, ms = 30_000) =>
  awaitWithinDeadline(operation, Date.now() + ms, { timeoutError: new ShortFailure('timeout') });

const requiredClose = ['service-shutdown-answer', 'service-exited', 'service-stop-complete', 'stop-complete', 'will-quit'];
// Report the failure before its consequences (a force can time out and then
// reach app-exit). Neither request nor disconnect is a main-process receipt.
const failedClose = ['close-risk-blocked', 'service-already-stopped', 'service-shutdown-failed',
  'service-faulted', 'service-stop-timeout', 'service-force', 'app-exit'];

// Use the same private Chromium pipe as the Journeys. Own the child directly:
// browser disconnect alone proves neither its exit status nor service shutdown.
// Only one CDP request is outstanding. No product lines or CDP errors are forwarded.
export function connectProduct(child) {
  const input = child.stdio[3], output = child.stdio[4];
  const closeSteps = new Set();
  const ready = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  let ended = false, disconnected = false, request, id = 0, buffer = '', targetId;
  const disconnect = () => {
    disconnected = true;
    ready.resolve(false);
    request?.reject(new ShortFailure('disconnect'));
  };
  for (const stream of [input, output, child.stdout, child.stderr]) stream.on('error', disconnect);
  child.on('error', disconnect);
  child.once('close', (code, signal) => {
    ended = true;
    disconnect();
    stopped.resolve({ code, signal });
  });
  createInterface({ input: child.stdout }).on('error', disconnect).on('line', line => {
    if (line === 'AI7_READY') ready.resolve(true);
  });
  createInterface({ input: child.stderr }).on('error', disconnect).on('line', line => {
    const step = /^AI7_CLOSE\/([a-z-]+)$/u.exec(line)?.[1];
    if (CLOSE_STEPS.includes(step)) closeSteps.add(step);
  });

  output.on('end', disconnect);
  output.setEncoding('utf8').on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\0')) >= 0) {
      const raw = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      let message;
      try { message = JSON.parse(raw); } catch { disconnect(); return; }
      if (!request || message?.id !== id) continue;
      if (message.error || message.sessionId !== request.sessionId) request.reject(new ShortFailure('input'));
      else request.resolve(message.result);
    }
  });
  const command = async (method, params = {}, sessionId) => {
    requireShort(!disconnected && !request, 'disconnect');
    request = { ...Promise.withResolvers(), sessionId };
    try {
      input.write(JSON.stringify({ id: ++id, method, params, sessionId }) + '\0');
      return await bounded(request.promise);
    } finally { request = undefined; }
  };

  const singlePage = async reason => {
    const result = await command('Target.getTargets');
    requireShort(Array.isArray(result?.targetInfos), reason);
    const pages = result.targetInfos.filter(item => item.type === 'page');
    requireShort(pages.length === 1 && typeof pages[0].targetId === 'string' && pages[0].targetId.trim(), reason);
    return pages[0];
  };
  const canClose = () => targetId && !ended && !disconnected && child.exitCode == null &&
    child.signalCode == null && closeSteps.size === 0;

  return {
    async ready(at = () => {}) {
      at('ready');
      requireShort(await bounded(ready.promise, 90_000), 'disconnect');
      at('singlePage');
      requireShort(!targetId, 'launch');
      const page = await singlePage('launch');
      at('attach');
      const { sessionId } = await command('Target.attachToTarget', { targetId: page.targetId, flatten: true });
      requireShort(sessionId, 'launch');
      targetId = page.targetId;
      const send = (method, params) => command(method, params, sessionId);
      return {
        send,
        async evaluate(expression) {
          const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
          requireShort(!response.exceptionDetails, 'input');
          return response.result.value;
        },
      };
    },
    async close(at = () => {}) {
      at('closeBefore');
      requireShort(canClose(), 'disconnect');
      const page = await singlePage('disconnect');
      requireShort(canClose() && page.targetId === targetId && page.attached === true, 'disconnect');
      at('closeCommand');
      // Close the managed window through the root pipe, leaving Electron's
      // normal window-close and service shutdown handlers in charge.
      requireShort((await command('Target.closeTarget', { targetId }))?.success === true, 'exit');
      at('processExit');
      // Only the original child's close follows the draining of its stderr.
      // An acknowledged CDP command or the end of the pipe cannot stand in.
      let stoppedChild, failure;
      try {
        stoppedChild = await bounded(stopped.promise);
      } finally {
        failure = failedClose.find(step => closeSteps.has(step));
        if (failure) at(failure);
      }
      requireShort(!failure && stoppedChild.code === 0 && stoppedChild.signal === null, 'exit');
      for (const step of requiredClose) {
        if (!closeSteps.has(step)) {
          at(step);
          throw new ShortFailure('exit');
        }
      }
    },
    async interrupt() {
      requireShort(!ended && !disconnected && child.kill('SIGKILL'), 'interrupt');
      const { code, signal } = await bounded(stopped.promise);
      requireShort((signal === 'SIGKILL' || (Number.isInteger(code) && code !== 0)) && disconnected, 'interrupt');
    },
    async dispose() {
      if (!ended) child.kill('SIGKILL');
      await bounded(stopped.promise);
    },
  };
}

function contains(parent, path) {
  const part = relative(parent, path);
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
}

async function admittedSample(root) {
  const sample = join(root, 'SampleBooks', 'sample1.docx');
  const file = await lstat(sample);
  requireShort(file.isFile() && file.size === 29550 && await realpath(sample) === sample, 'sample');
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(sample)) digest.update(chunk);
  requireShort(digest.digest('hex') === 'b8a3dbde0aa8a1ec7265f9ae3fe47877759e7947c5ab69682cd0a8f424a8d483', 'sample');
  return sample;
}

// Only inspect fixed type tokens on a launched process with no receipt and
// exit 1. Never decode a message, infer policy from exit status, or retain it.
const pickerTypes = [
  ['pickerSecurity', ['PSSecurityException']],
  ['pickerBinding', ['ParameterBindingException', 'ParameterBindingValidationException', 'ParameterBindingArgumentTransformationException',
    'NamedParameterNotFound', 'PositionalParameterNotFound', 'MissingMandatoryParameter', 'AmbiguousParameter', 'ParameterArgumentValidationError']],
  ['pickerParse', ['ParseException', 'ParserError', 'IncompleteParseException', 'UnexpectedToken', 'MissingEndCurlyBrace', 'TerminatorExpectedAtEndOfString']],
  ['pickerNotFound', ['FileNotFoundException', 'CommandNotFoundException', 'ItemNotFoundException', 'PathNotFound']],
];
const typePrefix = new Set(' \t\r\n([,:，：\ufeff');
const typeSuffix = new Set(' \t\r\n)],:，：');

function entryPoint(bytes) {
  if (!Buffer.isBuffer(bytes)) return 'pickerBeforeEntry';
  // Windows PowerShell can return single-byte or UTF-16LE category and
  // error IDs. Compare fixed tokens in place, without decoding a whole line.
  const token = name => ['ascii', 'utf16le'].some(encoding => {
    const needle = Buffer.from(name, encoding);
    const width = encoding === 'ascii' ? 1 : 2;
    const unit = i => String.fromCharCode(width === 1 ? bytes[i] : bytes.readUInt16LE(i));
    for (let i = bytes.indexOf(needle); i !== -1; i = bytes.indexOf(needle, i + width)) {
      const end = i + needle.length;
      const prefix = i === 0 || (i >= width && typePrefix.has(unit(i - width)));
      if (prefix && (end === bytes.length || (end + width <= bytes.length && typeSuffix.has(unit(end))))) return true;
    }
    return false;
  });
  const matches = pickerTypes.filter(([, types]) => types.some(name =>
    token(name) || token((name === 'FileNotFoundException' ? 'System.IO.' : 'System.Management.Automation.') + name)));
  if (token('SecurityError') || token('UnauthorizedAccess')) {
    if (!matches.length) return 'pickerAccess';
    if (matches.some(([name]) => name !== 'pickerSecurity')) return 'pickerBeforeEntry';
  }
  return matches.length === 1 ? matches[0][0] : 'pickerBeforeEntry';
}

// The host runner checks out this guest directory and invokes exactly one short layer.
// The Owner permits RemoteSigned only on this reviewed picker child, never on the hosted entry.
export function guestPickerPolicy(root, args, script) {
  if (root !== 'C:\\ai7\\harness' || args.length !== 2 || args[0] !== root + '\\e2e\\run-short.mjs' ||
      !['short-edit', 'probe-interrupted', 'probe-recovery'].includes(args[1])) return [];
  requireShort(createHash('sha256').update(script).digest('hex') ===
    '6edbeaf97c54576710a97b862aa034c6496004062ae913911623eeb16f3b2697', 'picker');
  return ['-ExecutionPolicy', 'RemoteSigned'];
}

export async function pickNative(execute, root, pid, env, at) {
  const script = join(root, 'e2e', 'short-picker.ps1');
  let policy;
  try {
    requireShort(root === await realpath(fileURLToPath(new URL('..', import.meta.url))) &&
      (await lstat(script)).isFile() && await realpath(script) === script, 'picker');
    policy = guestPickerPolicy(root, process.argv.slice(1), await readFile(script));
  } catch {
    at('pickerScript');
    throw new ShortFailure('picker');
  }
  if (!isAbsolute(env.SystemRoot ?? '')) {
    at('pickerEnvironment');
    throw new ShortFailure('picker');
  }
  const point = await new Promise(resolve => {
    let started = false;
    try {
      const child = execute(join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoProfile', '-NonInteractive', ...policy, '-File', script, String(pid), '选择要导入的稿件文件'],
        { env, windowsHide: true, timeout: 30_000, maxBuffer: 1024, encoding: 'buffer' },
        (error, stdout, stderr) => {
          const point = !error ? null : pickerPoint({
            started, denied: error.code === 'EACCES' || error.code === 'EPERM',
            overflow: error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
            killed: error.killed === true, signal: !!error.signal,
            empty: stdout?.length === 0, entered: Buffer.isBuffer(stdout) && stdout.equals(Buffer.from('184805')),
            code: Number.isInteger(error.code) ? error.code : null,
          });
          resolve(point === 'pickerBeforeEntry' ? entryPoint(stderr) : point);
          if (Buffer.isBuffer(stderr)) stderr.fill(0);
        });
      child.once('spawn', () => { started = true; });
    } catch { resolve('pickerPrepare'); }
  });
  if (point) at(point);
  requireShort(point === null, 'picker');
}

export async function withProduct({ layer, size, viewport, at, ci }, scenario) {
  requireShort(process.platform === 'win32' && isAbsolute(process.env.SystemRoot ?? ''), 'launch');
  const root = await realpath(fileURLToPath(new URL('..', import.meta.url)));
  const app = ci ? process.cwd() : root;
  const temp = await realpath(tmpdir());
  requireShort([root, app].every(dir => !contains(dir, temp) && !contains(temp, dir)), 'launch');
  const sample = await admittedSample(root).catch(() => { throw new ShortFailure('sample'); });
  // Hosted control is not built. Its dependency-free helpers run directly
  // on the pinned Node toolchain; no candidate module enters this process.
  const denial = ci ? await import('../src/shared/network-denial.ts') : await import('../dist/shared/network-denial.mjs');
  denial.installNodeNetworkDenial();
  const { electronExecutable } = await import('../tools/electron-runtime.mjs');
  const { createCanonicalExternalDataRoot, ensureCanonicalDataDirectory } = ci
    ? await import('../src/shared/data-root.ts') : await import('../dist/shared/data-root.mjs');
  const executable = electronExecutable();
  const main = join(app, 'dist', 'main', 'index.cjs');
  if (ci) requireShort(ci.executable === executable && ci.main === main, 'source');
  const review = ['pr-smoke', 'short-review', 'probe-occluded'].includes(layer);
  // These are the product's admitted launch controls only. The review uses
  // J-05's single fixed picker answer. The edit path opens the native dialog.
  const env = { AI7_E2E_JOURNEY: review ? 'J-05' : 'J-02', AI7_E2E_WINDOW: size };
  for (const name of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT', 'ComSpec', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE']) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  env.PATH = [dirname(executable), join(env.SystemRoot, 'System32'), env.SystemRoot].join(delimiter);

  const run = await mkdtemp(join(temp, 'ai7-short-e2e-'));
  let product;
  // run.mjs owns the full-Journey signal handlers. This independent process
  // must also stop its own child and refuse success on a cancelled attempt.
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    void product?.dispose().catch(() => {});
  };
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  ci?.signal.addEventListener('abort', cancel, { once: true });
  try {
    const data = await createCanonicalExternalDataRoot(join(run, 'data'), app);
    const shell = await ensureCanonicalDataDirectory(data, 'shell');
    let launches = 0;
    await scenario(async () => {
      if (ci && launches) ci.verify();
      requireShort(!ci?.signal.aborted, 'timeout');
      requireShort(!cancelled, 'cancelled');
      requireShort(++launches <= (review || layer === 'probe-interrupted' ? 1 : 2), 'launch');
      const args = [
        '--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--disable-domain-reliability',
        '--disable-sync', '--metrics-recording-only', '--no-first-run', '--remote-debugging-pipe', `--user-data-dir=${shell}`,
        main, '--data-root', data, '--launcher-pid', String(process.pid),
      ];
      if (review) args.push('--j05-picker-path', sample);
      const child = spawn(executable, args, { cwd: ci ? app : undefined, env, stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] });
      product = connectProduct(child);
      const page = await product.ready(at);
      at('productReady');
      await waitShort(page, 'document.documentElement.dataset.ai7ProductReady === "true"', 'launch');
      at('measure');
      viewport(...await page.evaluate('[innerWidth, innerHeight]'));
      return { process: product, page, pick: review ? null : () => pickNative(execFile, root, child.pid, env, at) };
    });
  } finally {
    try {
      await product?.dispose();
      await rm(run, { recursive: true, force: true, maxRetries: 3 });
    } catch { throw new ShortFailure('cleanup'); }
    finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
      ci?.signal.removeEventListener('abort', cancel);
    }
    requireShort(!ci?.signal.aborted, 'timeout');
    requireShort(!cancelled, 'cancelled');
  }
}
