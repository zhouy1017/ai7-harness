import { DatabaseSync } from 'node:sqlite';
import { setTimeout as realDelay } from 'node:timers/promises';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { acquireSkillFiles } from '../../src/service/imported-skills.js';
import type { SkillLibraryActions } from '../../src/shared/protocol/skill-library.js';
import { openSkillLibraryBridge, serveSkillLibrary, type SkillLibraryBridge } from '../support/skill-library-bridge.js';

/**
 * The test bridge of Issue #1772 itself: every bridge of a file is served by its own load of the shipped main handler, and a load
 * leaves nothing behind for the next one, whether it succeeded or not. Synthetic records only; nothing here knows a real Electron.
 */
const SKILL = '---\nname: synthetic\ndescription: Check style.\n---\n合成步骤。';
const GUARDS = '../../src/main/handler-guards.js';
const keep = (bridge: SkillLibraryBridge, source: string) => bridge.skills.keep(acquireSkillFiles({ source, files: [{ path: 'SKILL.md', bytes: Buffer.from(SKILL) }] }));
const names = async (bridge: SkillLibraryBridge): Promise<number> => (await bridge.skillLibrary<'list'>({ action: 'list' })).skills.length;
/** One more bridge, closed with the test that opened it and with no other. */
async function open(): Promise<SkillLibraryBridge> {
  const opened = await openSkillLibraryBridge({});
  onTestFinished(() => opened.close());
  return opened;
}
/** What a test of this file gets when it imports the two modules a bridge stands in for. */
async function standIns(): Promise<{ timers: boolean; electron: boolean }> {
  return { timers: (await import('node:timers/promises')).setTimeout !== realDelay, electron: await import('electron').then((module) => 'ipcMain' in module, () => false) };
}

afterEach(() => { vi.restoreAllMocks(); });

it('gives back what a failed load opened and stood in, leaves the bridge before it alone, and opens the next one', async () => {
  const before = await open();
  keep(before, 'before');
  const closed = vi.spyOn(DatabaseSync.prototype, 'close');
  // Main's handler cannot be evaluated: a module it imports after `electron` and the timers fails to load.
  vi.doMock(GUARDS, () => { throw new Error('合成的加载失败'); });
  const refused = await openSkillLibraryBridge({}).then(() => null, (error: unknown) => error);
  vi.doUnmock(GUARDS);
  expect(String((refused as Error | null)?.message) + String(((refused as Error | null)?.cause as Error | undefined)?.message)).toContain('合成的加载失败');
  // Its own database, once; not the one of the bridge opened before it.
  expect(closed).toHaveBeenCalledOnce();
  expect([before.db.isOpen, await names(before)]).toEqual([true, 1]);
  expect(await standIns()).toEqual({ timers: false, electron: false });

  const next = await open();
  expect(await names(next)).toBe(0);
  keep(next, 'next');
  expect([await names(next), await names(before)]).toEqual([1, 1]);
  expect(await standIns()).toEqual({ timers: false, electron: false });
});

it('serves bridges asked for together one by one: each has its own handler, records, dialog and main\'s own error class', async () => {
  const [one, two] = await Promise.all([open(), open()]);
  const { skillId } = keep(one, 'one');
  expect([await names(one), await names(two)]).toEqual([1, 0]);
  // A refusal of the library keeps its code through main, which passes on only the error class its own modules know.
  await expect(one.skillLibrary<'read'>({ action: 'read', skillId, path: 'other.md' })).rejects.toEqual({ code: 'SKILL_FILE_NOT_READABLE', message: '这个文件不能作为文字查看。' });
  await expect(two.skillLibrary<'read'>({ action: 'read', skillId, path: 'SKILL.md' })).rejects.toHaveProperty('code');

  // Two more over the same records, each with a dialog of its own: an export asks only the dialog of the bridge it went through.
  const library = one.restart(false);
  const pickers = [vi.fn(async () => ({ canceled: true, filePath: '' })), vi.fn(async () => ({ canceled: true, filePath: '' }))] as const;
  const [first, second] = await Promise.all(pickers.map((picker) => serveSkillLibrary(() => library, undefined, picker)));
  const { revisionId, reviewDigest } = await first!<'inspect'>({ action: 'inspect', skillId });
  const exported = (call: typeof first): Promise<SkillLibraryActions['export']['output']> => call!<'export'>({ action: 'export', skillId, revisionId, reviewDigest });
  expect(await exported(second)).toEqual({ status: 'cancelled' });
  expect(pickers.map((picker) => picker.mock.calls.length)).toEqual([0, 1]);
  expect(await exported(first)).toEqual({ status: 'cancelled' });
  expect(pickers.map((picker) => picker.mock.calls.length)).toEqual([1, 1]);
  // The bridge without a dialog was given none of theirs.
  await expect(one.skillLibrary<'export'>({ action: 'export', skillId, revisionId, reviewDigest })).rejects.toBeDefined();
  expect(pickers.map((picker) => picker.mock.calls.length)).toEqual([1, 1]);
  expect(await standIns()).toEqual({ timers: false, electron: false });
});
