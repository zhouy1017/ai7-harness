import type { HouseReviewPreferenceUse } from '../../shared/protocol.js';
import type { PreferenceLineCandidate } from './retrieval.js';

/** Private details of the task pin. Older tasks recorded only categories and keep their original prompt. */
export type ReviewSelection = NonNullable<HouseReviewPreferenceUse['editorialMemory']> & {
  /** Absent on earlier pins with versioned lines. Replay those as originally authorized. */
  ordinary?: true;
  rules?: ReadonlyArray<Pick<PreferenceLineCandidate, 'bookId' | 'person' | 'origin' | 'directiveId'>>;
  omitted?: number;
};

export function reviewSelection(preference: HouseReviewPreferenceUse): ReviewSelection | undefined {
  return preference.editorialMemory;
}

export function freezeSelection(selected: readonly PreferenceLineCandidate[], omitted: number): ReviewSelection {
  return { version: 1, categories: selected.map(line => line.categoryId),
    rules: selected.map(({ bookId, person, origin, directiveId }) => ({ bookId, ...(person === undefined ? {} : { person }),
      ...(origin === undefined ? {} : { origin }), ...(directiveId === undefined ? {} : { directiveId }) })),
    ...(omitted > 0 ? { omitted } : {}) };
}

/** Original selection indexes are attribution; synthetic block positions are not. */
export function referencedRules(preference: HouseReviewPreferenceUse) {
  return preference.selection === undefined ? [] : preference.lines.map((text, index) => ({ versionId: preference.versionId,
    ordinal: preference.ordinal, lineIndex: preference.selection!.lineIndexes[index]!, text }));
}

export function backgroundReferences(lines: readonly PreferenceLineCandidate[]) {
  return lines.map(({ versionId, ordinal, lineIndex, text }) => ({ versionId, ordinal, lineIndex, text }));
}

