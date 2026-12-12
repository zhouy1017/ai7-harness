import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { vi } from 'vitest';
import type { LaunchBinding } from '../../src/service/analysis/baseline-analysis-types.js';
import { createBaselineSchema } from '../../src/service/baseline-schema.js';
import { ImportedSkillUpdates } from '../../src/service/imported-skill-updates.js';
import { ImportedSkillError, ImportedSkills } from '../../src/service/imported-skills.js';
import { decodeRequest } from '../../src/service/request-frames.js';
import { createGitHubSkillReader } from '../../src/service/skill-github/reader.js';
import { SkillLibrary, type SkillLibraryHost } from '../../src/service/skill-library/library.js';
import { IPC_CHANNELS, type RendererCallResult } from '../../src/shared/protocol.js';
import type { SkillLibraryRendererApi } from '../../src/shared/protocol/skill-library.js';
import { FakeGitHub, type RepositoryFiles } from './fake-github.js';

type MainModules = Pick<typeof import('../../src/main/skill-library-handlers.js'), 'registerSkillLibraryHandlers'> & Pick<typeof import('../../src/main/service-client.js'), 'ServiceCallError'>;
/** Bridges of one test file load main one after another, a failed load included. */
let loads: Promise<void> = Promise.resolve();

/**
 * The shipped main handler and its error class, evaluated afresh for one bridge over that bridge's own `electron` stand-in.
 *
 * Vitest queues `doMock` and `doUnmock` and applies the whole queue when a module is next fetched. Two fetches begun together each
 * apply it, in turns of their own, so an unmock left queued by the bridge before can take a stand-in away after it was registered and
 * before `electron` is asked for. So one bridge loads at a time, through one import at a time, and before it gives way, also when its
 * load failed, its stand-ins are withdrawn and that withdrawal is applied by importing the real timers again: nothing is left queued.
 */
function loadMain(electron: () => Record<string, unknown>): Promise<MainModules> {
  const load = async (): Promise<MainModules> => {
    vi.doMock('electron', electron);
    // Main asks again every 200 ms; a test is asked again as soon as the stand-in has answered.
    vi.doMock('node:timers/promises', () => ({ setTimeout: () => new Promise<void>((resolve) => { setImmediate(resolve); }) }));
    try {
      vi.resetModules();
      const { registerSkillLibraryHandlers } = await import('../../src/main/skill-library-handlers.js');
      // The class main's own modules throw and test for: the instance the import above evaluated.
      const { ServiceCallError } = await import('../../src/main/service-client.js');
      return { registerSkillLibraryHandlers, ServiceCallError };
    } finally {
      vi.doUnmock('electron');
      vi.doUnmock('node:timers/promises');
      await import('node:timers/promises');
    }
  };
  const loaded = loads.then(load);
  loads = loaded.then(() => undefined, () => undefined);
  return loaded;
}

/**
 * Issue #1772: what a renderer test mounts as `window.ai7.skillLibrary`, so that a real page or card runs against the real owner.
 *
 * Only the two process boundaries and GitHub are stand-ins. The main-process handler, the request parser, the Skill library, its
 * records and the installation are the shipped ones, and both directions pass through JSON as they do between the processes. GitHub is
 * `FakeGitHub`, held in memory: no socket is opened and nothing in the product knows of it.
 */
export async function serveSkillLibrary(library: () => SkillLibrary, requireAuthority: () => void = () => undefined,
  showSaveDialog?: () => Promise<{ canceled: boolean; filePath: string }>,
): Promise<SkillLibraryRendererApi['skillLibrary']> {
  const handlers = new Map<string, (event: unknown, command: unknown) => Promise<unknown>>();
  const { registerSkillLibraryHandlers, ServiceCallError } = await loadMain(
    () => ({ dialog: { showSaveDialog }, ipcMain: { handle: (channel: string, handler: (event: unknown, command: unknown) => Promise<unknown>) => handlers.set(channel, handler) } }));
  registerSkillLibraryHandlers({
    requireSender: () => ({}), requireAuthority, serializeEffect: (effect: () => Promise<unknown>) => effect(),
    service: { call: async (op: string, input: unknown) => {
      const request = decodeRequest(new TextEncoder().encode(JSON.stringify({ id: randomUUID(), op, input })));
      if (request.op !== 'skillLibrary') throw new Error('SKILL_LIBRARY_BRIDGE_UNEXPECTED_OPERATION');
      try { return JSON.parse(JSON.stringify(library().run(request.input))) as unknown; } catch (error) {
        if (error instanceof Error && 'code' in error && typeof error.code === 'string') throw new ServiceCallError(error.code, error.message);
        throw error;
      }
    } },
  } as never);
  return (async (command: unknown) => {
    const answer = await handlers.get(IPC_CHANNELS.skillLibrary)!({}, command) as RendererCallResult<unknown>;
    // The preload rejects with exactly this shape.
    if (!answer.ok) throw Object.freeze({ code: answer.error.code, message: answer.error.message });
    return answer.result;
  }) as SkillLibraryRendererApi['skillLibrary'];
}

export interface SkillLibraryBridge {
  /** The renderer's own call. */
  readonly skillLibrary: SkillLibraryRendererApi['skillLibrary'];
  readonly github: FakeGitHub;
  readonly db: DatabaseSync;
  readonly skills: ImportedSkills;
  readonly updates: ImportedSkillUpdates;
  readonly bookId: string;
  /** What tasks may take under this launch; `development-ci` until a test says otherwise. */
  launch: LaunchBinding;
  requireAuthority: () => void;
  /** Whether the experiences behind a learned draft still hold: throws when they do not. Until a test says otherwise, they do not. */
  requireMemories: SkillLibraryHost['requireMemories'];
  /** The service again over the same records, as after a restart; without a reader, as an AI7 that reads no GitHub. */
  restart(reading?: boolean): SkillLibrary;
  close(): void;
}

/** One Book titled 合成图书, an empty library and one synthetic repository, `Synthetic/Skills`, holding `files`. */
export async function openSkillLibraryBridge(files: RepositoryFiles): Promise<SkillLibraryBridge> {
  const github = new FakeGitHub(files);
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  createBaselineSchema(db);
  const bookId = randomUUID();
  db.prepare("INSERT INTO books (book_id, stable_identity, title, created_at) VALUES (?, ?, '合成图书', 'now')").run(bookId, `book:${bookId}`);
  const skills = new ImportedSkills(db);
  let library: SkillLibrary;
  // A bridge that could not be served gives back what it opened; the caller has no instance to close.
  const skillLibrary = await serveSkillLibrary(() => library, () => bridge.requireAuthority()).catch((error: unknown) => { db.close(); throw error; });
  const bridge: SkillLibraryBridge = {
    github, db, skills, bookId, updates: new ImportedSkillUpdates(db, skills),
    launch: { live: null, operationalScope: 'development-ci' } as LaunchBinding,
    requireAuthority: () => undefined,
    requireMemories: () => { throw new ImportedSkillError('SKILL_DRAFT_STALE', '合成：经验来源已变化。'); },
    restart: (reading = true) => {
      library = new SkillLibrary({ authority: db, launch: () => bridge.launch, requireMemories: (draft) => bridge.requireMemories(draft), call: (operation) => operation() });
      if (reading) library.connect(createGitHubSkillReader(github));
      return library;
    },
    close: () => { library.stop(); db.close(); },
    skillLibrary,
  };
  bridge.restart();
  return bridge;
}
