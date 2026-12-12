import { saveSkillArchive } from './skill-export.js';
import { ipcMain } from 'electron';
import { setTimeout as delay } from 'node:timers/promises';
import { IPC_CHANNELS, type SkillLibraryCommand, type WireServiceOperationMap } from '../shared/protocol.js';
import type { registerKnowledgeBaseHandlers } from './knowledge-base-handlers.js';
import { envelope, requireDesktop } from './handler-guards.js';

const POLL_MS = 200;
/** What writes, or ends in a write. The rest are reads, and a cancellation must not wait behind another effect. */
const EFFECTS: ReadonlySet<string> = new Set(['writing', 'translate-labels', 'opt-in', 'withdraw', 'github-install',
  'draft-start', 'draft-revise', 'draft-restore', 'draft-discard', 'draft-confirm', 'update-resolve', 'retire-confirm']);

/**
 * Issue #1772 (K4c): one channel for the Skill library. The service reads GitHub beside its request lane, so main asks again until it
 * has the answer, and gives every other request its turn in between. What an installation writes is written in its last turn.
 */
export function registerSkillLibraryHandlers(context: Parameters<typeof registerKnowledgeBaseHandlers>[0]): void {
  const { requireSender, requireAuthority, serializeEffect, service } = context;
  type Operation = WireServiceOperationMap['skillLibrary'];
  ipcMain.handle(IPC_CHANNELS.skillLibrary, (event, command: SkillLibraryCommand) => envelope(async () => {
    const owned = requireSender(event);
    requireDesktop(command !== null && typeof command === 'object' && typeof command.action === 'string' && String(command.action) !== 'github-wait');
    const ask = (input: Operation['input']): Promise<Operation['output']> => {
      const call = async (): Promise<Operation['output']> => { requireSender(event); requireAuthority(); return service.call('skillLibrary', input); };
      return EFFECTS.has(command.action) ? serializeEffect(call) : call();
    };
    if (command.action === 'export') {
      const check = () => { requireSender(event); requireAuthority(); };
      return saveSkillArchive(owned, check, serializeEffect, async () => {
        const result = await ask(command);
        requireDesktop('archiveBase64' in result);
        return result.archiveBase64;
      });
    }
    let answer = await ask(command);
    while ('status' in answer && answer.status === 'working') {
      const { workId } = answer;
      await delay(POLL_MS);
      try { answer = await ask({ action: 'github-wait', workId }); }
      catch (error) {
        // Main may no longer act for the editor: nothing is left reading, and nothing can be written.
        void service.call('skillLibrary', { action: 'cancel', workId }).catch(() => undefined);
        throw error;
      }
    }
    requireDesktop(!('archiveBase64' in answer));
    return answer;
  }));
}
