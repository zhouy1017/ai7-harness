import { randomUUID } from 'node:crypto';
import { closeSync, linkSync, openSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import { dialog } from 'electron';
import type { SkillLibraryActions } from '../shared/protocol/skill-library.js';
import type { OwnedRendererWindow } from './application-types.js';
import { ServiceCallError } from './service-client.js';

// Publish the complete file in one exclusive step, even if a different file appeared while the picker was open.
function publish(destination: string, archive: string): void {
  const temporary = join(dirname(destination), '.ai7-' + randomUUID() + '.tmp');
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    try { writeFileSync(fd, Buffer.from(archive, 'base64')); }
    finally { closeSync(fd); }
    linkSync(temporary, destination);
  } finally {
    unlinkSync(temporary);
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
    catch { throw new ServiceCallError('SKILL_EXPORT_FAILED', '未能导出技能包，请在可写的文件夹中选择未使用的 ZIP 文件名。'); }
    return { status: 'saved' as const };
  });
}
