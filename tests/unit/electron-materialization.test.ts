import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const faults = vi.hoisted(() => ({
  busy: 0, probeCalls: 0, errorCode: '', waits: [] as number[],
  promotionLocks: 0, promotionCalls: 0, targetAppears: false,
  probe: false, promote: false, rollback: false, cleanup: false, finalExists: false, backedUp: false,
}));
vi.mock('node:fs', () => ({
  existsSync: (path: string) => {
    if (path.includes('.electron-backup-')) return faults.backedUp;
    if (/electron-43\.4\.1-/u.test(path)) return faults.finalExists;
    return true;
  },
}));
vi.mock('node:fs/promises', () => ({
  mkdir: async () => undefined,
  mkdtemp: async (prefix: string) => `${prefix}test`,
  realpath: async (path: string) => path,
  stat: async () => ({ isFile: () => true, size: 1 }),
  writeFile: async () => undefined,
  rm: async () => {
    if (faults.cleanup) throw Object.assign(new Error('private cleanup path'), { code: 'EBUSY' });
  },
  rename: async (from: string, to: string) => {
    if (to.includes('.electron-backup-')) { faults.backedUp = true; faults.finalExists = false; return; }
    if (from.includes('.electron-staging-')) {
      faults.promotionCalls++;
      if (faults.promote) throw Object.assign(new Error('private promotion path'), { code: 'EACCES' });
      if (faults.promotionCalls <= faults.promotionLocks) throw Object.assign(new Error('private sharing lock'), { code: 'EPERM' });
    }
    if (from.includes('.electron-backup-') && faults.rollback) throw Object.assign(new Error('private rollback path'), { code: 'EPERM' });
    faults.finalExists = true;
  },
}));
vi.mock('node:timers/promises', () => ({ setTimeout: async (milliseconds: number) => {
  faults.waits.push(milliseconds);
  if (faults.targetAppears) faults.finalExists = true;
} }));
vi.mock('node:child_process', () => ({
  spawnSync: (_executable: string, args: string[]) => {
    if (args[0] !== '-e') return { status: 0 };
    faults.probeCalls += 1;
    if (faults.busy > 0) { faults.busy -= 1; return { status: null, error: Object.assign(new Error('private launch path'), { code: 'EBUSY' }) }; }
    if (faults.errorCode !== '') return { status: null, error: Object.assign(new Error('private launch path'), { code: faults.errorCode }) };
    return {
      status: faults.probe ? 1 : 0,
      stdout: JSON.stringify({ electron: '43.4.1', node: '24.18.1', modules: '148', sqlite: '3.50.0', fts5: true }),
      stderr: 'private child output',
    };
  },
}));

const runtimeModule = '../../tools/electron-runtime.mjs';
const runtime = await import(runtimeModule) as {
  verifyElectronNodeMode(executable: string, environment: NodeJS.ProcessEnv): Promise<unknown>;
  materializeElectronRuntime(input: { archive: string; artifact: unknown; environment: NodeJS.ProcessEnv }): Promise<{ adapter: string }>;
};
const input = () => ({
  archive: resolve('declared.zip'), environment: process.env,
  artifact: { id: 'electron', sha256: 'a'.repeat(64), requiredNoticeFiles: [
    { id: 'electron-license', relativePath: 'LICENSE' },
    { id: 'electron-chromium-notices', relativePath: 'LICENSES.chromium.html' },
  ] },
});
afterEach(() => vi.unstubAllGlobals());
beforeEach(() => Object.assign(faults, { busy: 0, probeCalls: 0, errorCode: '', waits: [], promotionCalls: 0, promotionLocks: 0, targetAppears: false,
  probe: false, promote: false, rollback: false, cleanup: false, finalExists: false, backedUp: false }));

it('retains the initiating probe failure when staging cleanup also fails', async () => {
  faults.probe = true;
  faults.cleanup = true;
  const error: unknown = await runtime.materializeElectronRuntime(input()).catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(Error);
  if (!(error instanceof Error)) throw new Error('Expected materialization failure');
  expect(error.message).toBe('ELECTRON_MATERIALIZATION/probe/unclassified ELECTRON_CLEANUP/EBUSY');
  expect(error.cause).toBeInstanceOf(Error);
  expect(error.message).not.toContain('private');
});

it('reports promotion, rollback and cleanup separately without masking promotion', async () => {
  Object.assign(faults, { finalExists: true, promote: true, rollback: true, cleanup: true });
  await expect(runtime.materializeElectronRuntime(input())).rejects.toThrow(
    'ELECTRON_MATERIALIZATION/promote/EACCES ELECTRON_ROLLBACK/EPERM ELECTRON_CLEANUP/EBUSY',
  );
});

it('keeps successful materialization successful', async () => {
  await expect(runtime.materializeElectronRuntime(input())).resolves.toMatchObject({ adapter: process.platform === 'win32' ? 'windows-system-tar' : 'macos-system-ditto' });
});

it('waits for a brief Windows staging lock without repeating the probe', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32' });
  faults.promotionLocks = 2;
  await runtime.materializeElectronRuntime(input());
  expect(faults.waits).toEqual([100, 200]);
  expect(faults.promotionCalls).toBe(3);
  expect(faults.probeCalls).toBe(1);
});

it('rolls back on a persistent promotion lock and keeps both failure codes', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32' });
  Object.assign(faults, { promotionLocks: 20, finalExists: true, cleanup: true });
  await expect(runtime.materializeElectronRuntime(input())).rejects.toThrow('ELECTRON_MATERIALIZATION/promote/EPERM ELECTRON_CLEANUP/EBUSY');
  expect(faults.waits).toEqual([100, 200, 400, 800]);
  expect(faults.promotionCalls).toBe(5);
  expect(faults.finalExists).toBe(true);
});

it('never promotes over a new destination or retries a non-Windows denial', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32' });
  Object.assign(faults, { promotionLocks: 1, targetAppears: true });
  await expect(runtime.materializeElectronRuntime(input())).rejects.toThrow('ELECTRON_MATERIALIZATION/promote/EPERM');
  expect(faults.promotionCalls).toBe(1);
  expect(faults.waits).toEqual([100]);
  vi.stubGlobal('process', { ...process, platform: 'darwin' });
  Object.assign(faults, { promotionCalls: 0, targetAppears: false, finalExists: false, waits: [] });
  await expect(runtime.materializeElectronRuntime(input())).rejects.toThrow('ELECTRON_MATERIALIZATION/promote/EPERM');
  expect(faults.waits).toEqual([]);
});

it('waits only for Windows spawn-time EBUSY and then verifies the same pinned runtime', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32' });
  faults.busy = 3;
  await expect(runtime.verifyElectronNodeMode(resolve('electron.exe'), {})).resolves.toMatchObject({ electron: '43.4.1', modules: '148', fts5: true });
  expect(faults.probeCalls).toBe(4);
  expect(faults.waits).toEqual([100, 200, 400]);
});

it('keeps a permanent Windows lock fatal after the fixed wait budget', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32' });
  faults.busy = 99;
  await expect(runtime.verifyElectronNodeMode(resolve('electron.exe'), {})).rejects.toMatchObject({ code: 'EBUSY' });
  expect(faults.probeCalls).toBe(5);
  expect(faults.waits).toEqual([100, 200, 400, 800]);
});

it('never retries a child failure, other launch error or a non-Windows EBUSY', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32' });
  faults.probe = true;
  await expect(runtime.verifyElectronNodeMode(resolve('electron.exe'), {})).rejects.toThrow('Electron Node-mode probe failed.');
  expect(faults.probeCalls).toBe(1);
  faults.probe = false;
  faults.errorCode = 'EACCES';
  await expect(runtime.verifyElectronNodeMode(resolve('electron.exe'), {})).rejects.toMatchObject({ code: 'EACCES' });
  expect(faults.probeCalls).toBe(2);
  faults.errorCode = '';
  faults.busy = 1;
  vi.stubGlobal('process', { ...process, platform: 'darwin' });
  await expect(runtime.verifyElectronNodeMode(resolve('Electron'), {})).rejects.toMatchObject({ code: 'EBUSY' });
  expect(faults.probeCalls).toBe(3);
  expect(faults.waits).toEqual([]);
});
