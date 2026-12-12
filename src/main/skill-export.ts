import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import { dialog } from 'electron';
import type { SkillLibraryActions } from '../shared/protocol/skill-library.js';
import type { OwnedRendererWindow } from './application-types.js';
import { ServiceCallError } from './service-client.js';

// Publish the complete file in one exclusive step, even if a different file appeared while the picker was open.
function publish(destination: string, archive: string): void {
  const temporary = join(dirname(destination), '.ai7-' + randomUUID() + '.tmp');
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try {
    try { fs.writeFileSync(fd, Buffer.from(archive, 'base64')); }
    catch (error) {
      try { fs.closeSync(fd); } catch { /* Preserve the write failure. */ }
      throw error;
    }
    fs.closeSync(fd);
    try { fs.linkSync(temporary, destination); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new ServiceCallError('SKILL_EXPORT_EXISTS', '这个文件名已被占用，请换一个新名称。');
      }
      throw error;
    }
  } finally {
    // Publication is final. Cleanup cannot reverse it or replace the original error.
    try { fs.unlinkSync(temporary); } catch { /* Only the temporary name may remain. */ }
  }
}

export async function saveSkillArchive(
  owned: OwnedRendererWindow, check: () => void,
  serialize: <T>(effect: () => Promise<T>) => Promise<T>, prepare: () => Promise<string>,
): Promise<SkillLibraryActions['export']['output']> {
  await prepare();
  check();
  const choice = await dialog.showSaveDialog(owned.window, {
    title: '导出技能包', buttonLabel: '导出', defaultPath: 'skill.zip',
    filters: [{ name: '技能包', extensions: ['zip'] }],
  });
  check();
  if (choice.canceled) return { status: 'cancelled' };
  const path = choice.filePath;
  if (!path || !isAbsolute(path) || extname(path).toLowerCase() !== '.zip' ||
      /[<>:"|?*\u0000-\u001f]|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(basename(path))) {
    throw new ServiceCallError('SKILL_EXPORT_NAME', '请选择有效的 ZIP 文件名。');
  }
  // Leave the effect queue free during the picker. Re-read the exact reviewed revision under the queue.
  return serialize(async () => {
    check();
    const archive = await prepare();
    check();
    try { publish(path, archive); }
    catch (error) {
      if (error instanceof ServiceCallError) throw error;
      throw new ServiceCallError('SKILL_EXPORT_FAILED', '未能导出技能包，请换一个可写的本地文件夹。');
    }
    return { status: 'saved' as const };
  });
}
