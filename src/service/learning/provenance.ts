import type {
  BackgroundLearningMemoryVersion as Memory, LearningEventKind, LearningEventVersion, LearningMaterialEvent, LearningMemoryEvidence, LearningMemoryProvenance,
  LearningMemorySource, LearningMemorySourceEntrance, LearningMemorySourceOrigin, LearningMemorySourceUnavailable,
} from '../../shared/protocol/learning.js';
import type { EditorialLearningStoreHost as Host } from '../house-review-preference.js';
import { LearningEligibilityError } from '../learning-eligibility.js';
import { StoreError } from '../store-records.js';
import { isAuthorReturn } from './author-returns.js';
import { admissionOf, readLearningEventProcessing, readLearningMaterialEvent } from './material-events.js';
import { eligibleEvent, InvalidObservation, permitsHouse, resolveObservation, withoutPreference } from './synthesis-sources.js';

/**
 * What one exact memory version rests on (#1768 S4b, ADR 0109 §2), for 质量与学习. A read over the version's own recorded evidence:
 * governance says which sources still count, and this module says what they are and why the others do not. Only facts leave here.
 */

type Event = NonNullable<ReturnType<typeof eligibleEvent>>;
export type CountedEvidence = { ref: LearningMemoryEvidence; source: Event };

const ORIGINS: Record<LearningEventKind, LearningMemorySourceOrigin> = {
  'review-finding': 'feedback', 'proposal-decision': 'decision', 'manual-edit-journal': 'manual', 'word-tracked-edit': 'word', 'supervision-directive': 'supervision',
};

/** The refusals by which an owner of an original says that it no longer stands as recorded. Anything else is a real failure. */
export function sourceGone(error: unknown): boolean {
  return error instanceof InvalidObservation || error instanceof StoreError || error instanceof LearningEligibilityError;
}

function unavailableReason(host: Host, memory: Memory, ref: LearningMemoryEvidence): LearningMemorySourceUnavailable {
  const latest = readLearningMaterialEvent(host.authority, ref.eventKey);
  if (!latest) return 'unproven';
  const { event, version } = latest;
  const admission = admissionOf(host.authority, event.bookId, version.materials);
  if ('reason' in admission) return admission.reason === 'disabled' ? 'learning-off' : admission.reason === 'material-deferred' ? 'deferred' : 'excluded';
  if (isAuthorReturn(host.authority, event)) return 'author-return';
  const state = readLearningEventProcessing(host.authority, ref.eventKey, version.version)?.state;
  if (state === 'withdrawn' || state === 'outcome-unknown') return state;
  if (version.version !== ref.version) return 'superseded';
  if (state === 'held' || state === 'incomplete') return 'held';
  const eligible = eligibleEvent(host, ref);
  // The editor wrote over this edit or undid it since.
  if (eligible === null) return event.identity.kind === 'manual-edit-journal' ? 'withdrawn' : 'unproven';
  if (memory.scope.kind === 'house') {
    if (!eligible.house) return 'book-only';
    try { if (!permitsHouse(resolveObservation(host, ref, event.bookId))) return 'book-only'; }
    catch (error) { if (sourceGone(error)) return 'unproven'; throw error; }
  } else if (memory.scope.bookId !== event.bookId) return 'unproven';
  if (withoutPreference(host.authority, version)) return 'no-reason';
  // Eligible and in scope, so only governance's self-reinforcement check leaves an acceptance out.
  return version.finalDecision?.kind.startsWith('accepted') ? 'memory-prompted' : 'unproven';
}

function explicitKind(memory: Memory, ref: LearningMemoryEvidence, version: LearningEventVersion): Extract<LearningMemorySource, { standing: 'counted' }>['explicit'] {
  const { basis } = memory;
  if (basis.kind === 'explicit-instruction' && basis.event.eventKey === ref.eventKey && basis.event.version === ref.version && basis.intent) return basis.intent.kind;
  // Words only claimed to be an instruction are proved by the synthesis alone, never from the recorded version.
  return version.explicitIntent?.kind === 'editor-words' ? null : version.explicitIntent?.kind ?? null;
}

/** One reader per answer: a Book's title and its 学习准入 list are read once however many sources name it. */
export function provenanceReader(host: Host, bookId: string | null) {
  const titles = new Map<string, string>(), listed = new Map<string, Set<string>>();
  const once = <T>(values: Map<string, T>, key: string, read: () => T): T => {
    if (!values.has(key)) values.set(key, read());
    return values.get(key)!;
  };
  const entrance = (event: LearningMaterialEvent, version: LearningEventVersion): LearningMemorySourceEntrance | null => {
    const keys = version.materials.map(({ materialKey }) => materialKey).filter((key) => !key.startsWith('review-finding:'));
    const [materialKey] = keys;
    if (materialKey === undefined || keys.length !== 1) return null;
    if (event.identity.kind === 'review-finding' || event.identity.kind === 'proposal-decision') {
      const open = once(listed, event.bookId, () => new Set([...host.learningSupervisionHost.learningCandidates(event.bookId, false, false)].map((entry) => entry.materialKey)));
      if (open.has(materialKey)) return { kind: 'material', materialKey };
    }
    const signal = host.authority.prepare(`SELECT signal_id FROM learning_signals WHERE book_id = ? AND json_extract(canonical_json, '$.source.materialKey') = ?
      ORDER BY rowid DESC LIMIT 1`).get(event.bookId, materialKey);
    return signal === undefined ? null : { kind: 'signal', signalId: String(signal.signal_id) };
  };
  /** `groups`: the counted evidence, the entries of one independent observation together. The offset is stable within one version. */
  return (memory: Memory, groups: readonly (readonly CountedEvidence[])[], offset: number, limit: number): LearningMemoryProvenance => {
    const counted = new Map(groups.flatMap((entries, index) => entries.map((entry) => [entry.ref.eventKey, { ...entry, group: index + 1 }] as const)));
    const recorded = memory.evidence.flatMap(ref => {
      const event = readLearningMaterialEvent(host.authority, ref.eventKey, ref.version)?.event;
      // The header still identifies the source when the exact version is gone. It grants no entrance or evidence.
      const header = event ? null : host.authority.prepare('SELECT kind FROM learning_material_events WHERE event_key = ?').get(ref.eventKey);
      const origin = ORIGINS[event?.identity.kind ?? (header?.kind as LearningEventKind)];
      return origin ? [{ ref, event, origin }] : [];
    }).sort((a, b) => a.ref.weight.localeCompare(b.ref.weight) || (b.event?.recordedAt ?? '').localeCompare(a.event?.recordedAt ?? '') || a.ref.eventKey.localeCompare(b.ref.eventKey));
    const sources = recorded.slice(offset, offset + limit).map(({ ref, event, origin }): LearningMemorySource => {
      const base = { origin, weight: ref.weight };
      if (!event) return { ...base, standing: 'unavailable', reason: 'unproven' };
      const found = counted.get(ref.eventKey);
      const book = bookId !== null && bookId !== event.bookId ? null : { bookId: event.bookId, title: once(titles, event.bookId, () =>
        String(host.authority.prepare('SELECT title FROM books WHERE book_id = ?').get(event.bookId)!.title)) };
      if (found === undefined) return { ...base, standing: 'unavailable', reason: unavailableReason(host, memory, ref),
        ...(book === null || memory.scope.kind === 'book' && memory.scope.bookId !== event.bookId ? {} : { recordedAt: event.recordedAt, book }) };
      const { version, house } = found.source;
      return { ...base, standing: 'counted', independentGroup: found.group, eligibility: house ? 'house' : 'book', recordedAt: event.recordedAt, book,
        decision: version.finalDecision?.kind ?? null, explicit: explicitKind(memory, ref, version),
        entrance: bookId !== null && bookId !== event.bookId ? null : entrance(event, version) };
    });
    const opposing = groups.filter((entries) => entries.some(({ ref }) => ref.weight === 'opposing')).length;
    return { itemId: memory.itemId, versionId: memory.versionId, observations: memory.evidence.length, counted: counted.size,
      independent: { supporting: groups.length - opposing, opposing, books: new Set(groups.map((entries) => entries[0]!.source.event.bookId)).size },
      sources, nextSourceOffset: offset + limit < recorded.length ? offset + limit : null };
  };
}
