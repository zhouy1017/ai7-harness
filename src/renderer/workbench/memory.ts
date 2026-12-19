import { BOOK_BRIEF_SCALES, BOOK_BRIEF_STAGES } from '../../shared/protocol/book-brief.js';
import type { WorkbenchMemory, WorkbenchMemoryStore } from './store.js';

const KEY = (bookId: string): string => `ai7.workbench.${bookId}`;
const MOST_CHARACTERS = 200_000;

/** The workbench's place and unsent words, kept on this computer by Book. Damaged or oversized data reads as none. */
export function localMemory(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined): WorkbenchMemoryStore {
  const session = new Map<string, WorkbenchMemory>();
  return {
    read(bookId) {
      const kept = session.get(bookId);
      if (kept !== undefined) return kept;
      try { return parse(storage?.getItem(KEY(bookId)) ?? null); } catch { return null; }
    },
    write(bookId, memory) {
      session.set(bookId, memory);
      try {
        const text = JSON.stringify(memory);
        if (!storage || text.length > MOST_CHARACTERS) return 'session-only';
        storage.setItem(KEY(bookId), text);
      } catch { return 'session-only'; }
    },
  };
}

function parse(text: string | null): WorkbenchMemory | null {
  if (text === null || text.length > MOST_CHARACTERS) return null;
  const value = JSON.parse(text) as Record<string, unknown> | null;
  if (value === null || typeof value !== 'object') return null;
  const words = (entry: unknown): entry is Record<string, string> => entry !== null && typeof entry === 'object' && Object.values(entry).every((item) => typeof item === 'string');
  const counts = (entry: unknown): entry is Record<string, number> => entry !== null && typeof entry === 'object' && Object.values(entry).every((item) => Number.isSafeInteger(item) && (item as number) >= 0);
  const parts = Object.entries((value['parts'] ?? {}) as WorkbenchMemory['parts']).filter(([, part]) => words(part?.scope) && words(part.place));
  const edit = value['briefEdit'] as WorkbenchMemory['briefEdit'];
  const line = (entry: unknown): boolean => entry === null || typeof entry === 'string';
  const brief = (fields: NonNullable<WorkbenchMemory['briefEdit']>['fields'] | undefined): boolean => fields != null && line(fields.genre) && line(fields.protectedStyle) && line(fields.period?.background) &&
    (fields.period.scale === null || fields.period.scale in BOOK_BRIEF_SCALES) && (fields.stage === null || fields.stage in BOOK_BRIEF_STAGES) &&
    Array.isArray(fields.people) && fields.people.every((person) => (person?.field === 'authors' || person?.field === 'editors') && typeof person.name === 'string');
  const briefEdit = edit != null && Number.isSafeInteger(edit.version) && brief(edit.from) && brief(edit.fields) ? edit : null;
  return {
    panel: value['panel'] === 'judgments' ? 'judgments' : 'tasks',
    surface: value['surface'] === 'progress' ? 'progress' : 'commission',
    expandedId: typeof value['expandedId'] === 'string' ? value['expandedId'] : null,
    showAll: value['showAll'] === true,
    maxTotalTokens: Number.isSafeInteger(value['maxTotalTokens']) && (value['maxTotalTokens'] as number) > 0 ? value['maxTotalTokens'] as number : null,
    drafts: words(value['drafts']) ? value['drafts'] : {},
    reworks: counts(value['reworks']) ? value['reworks'] : {},
    briefEdit,
    parts: Object.fromEntries(parts),
  };
}
