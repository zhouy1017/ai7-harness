import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createBaselineSchema } from '../../src/service/baseline-schema.js';
import { LearningEligibilityLedger, learningMaterialDigest, type LearningMaterialCandidate } from '../../src/service/learning-eligibility.js';
import { EditorialLearningLedger } from '../../src/service/learning/ledger.js';
import {
  appendLearningEventState, readLearningEventProcessing, readLearningMaterialEvent, recordLearningMaterialEvent, reevaluateLearningEvents,
  withdrawLearningDecision,
} from '../../src/service/learning/material-events.js';
import { transact } from '../../src/service/manuscript/bounded-kernel.js';

// One source is one event (#1768 S1, ADR 0109 §1). The writers are played by hand with opaque references: the review card's
// dialogue, which states its whole dialogue and the current decision each time, and the ordinary decision of a suggestion.

type Input = Parameters<typeof recordLearningMaterialEvent>[1];
const at = '2026-12-12T00:00:00.000Z';
const ref = (kind: Input['originals'][number]['kind'], id: string, sha = 'a') => ({ kind, id, sha256: sha.repeat(64) });
const finding = { kind: 'review-finding', reviewRunId: 'run', findingId: 'rvf_1' } as const;
const findingMaterial = { materialKey: 'review-finding:run/rvf_1', materialDigest: 'f'.repeat(64) };
const decided = (id: string) => ({ kind: 'accepted' as const, decision: ref('proposal-decision', id), reason: null });
let db: DatabaseSync;
let bookId: string;
let otherBookId: string;

function card(over: Partial<Input> = {}): Input {
  return { identity: finding, bookId, businessTaskId: 'task', editorialDimension: 'typos', operationalScope: 'development-ci', recordedAt: at,
    materials: [findingMaterial], originals: [ref('finding', 'rvf_1', 'f'), ref('review-plan', 'task')], finalDecision: null, explicitIntent: null, ...over };
}
const turns = (...ids: string[]) => card({ originals: [...card().originals, ...ids.map((id) => ref('finding-turn', id))] });
const button = (turnId: string) => ({ kind: 'button' as const, target: { kind: 'turn' as const, turnId } });
const ordinary = (decisionId: string): Input => card({ originals: [ref('finding', 'rvf_1', 'f')], finalDecision: decided(decisionId),
  materials: [findingMaterial, { materialKey: `proposal-decision:${decisionId}`, materialDigest: 'd'.repeat(64) }] });
const record = (input: Input) => transact(db, () => recordLearningMaterialEvent(db, input));
/** Its one event's latest version, and where that stands. */
function latest() {
  const events = db.prepare('SELECT event_key FROM learning_material_events').all();
  expect(events).toHaveLength(1);
  const { version } = readLearningMaterialEvent(db, String(events[0]!.event_key))!;
  return { ...version, state: readLearningEventProcessing(db, version.eventKey, version.version)!.state };
}
const advance = (state: 'processing' | 'processed' | 'outcome-unknown') => transact(db, () => appendLearningEventState(db, latest(), state, null, at));

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  createBaselineSchema(db);
  [bookId, otherBookId] = [randomUUID(), randomUUID()];
  for (const id of [bookId, otherBookId]) db.prepare('INSERT INTO books (book_id, stable_identity, title, created_at) VALUES (?, ?, ?, ?)').run(id, id, '合成图书', at);
});
afterEach(() => db.close());

it('keeps a card’s dialogue, button, later turns and final decision one event', () => {
  record(turns('t1'));
  expect(latest()).toMatchObject({ version: 1, state: 'incomplete' });
  const pressed = { ...turns('t1'), explicitIntent: button('t1') };
  record(pressed);
  expect(latest()).toMatchObject({ version: 2, state: 'queued', explicitIntent: button('t1') });
  expect(record(pressed).state).toBe('already-recorded');
  // Before its pass a further turn joins the same instruction; after it, the same button asks for nothing again.
  record(turns('t1', 't2'));
  expect(latest()).toMatchObject({ version: 3, state: 'queued', explicitIntent: button('t1') });
  advance('processed');
  record(turns('t1', 't2', 't3'));
  expect(latest()).toMatchObject({ version: 4, state: 'incomplete' });
  record({ ...turns('t1', 't2', 't3'), explicitIntent: button('t3') });
  expect(latest()).toMatchObject({ version: 5, state: 'queued', explicitIntent: button('t3') });
  advance('processed');
  record(ordinary('d1'));
  expect(latest()).toMatchObject({ version: 6, state: 'queued', explicitIntent: button('t3'), finalDecision: decided('d1') });
  expect(latest().originals.filter(({ kind }) => kind === 'finding-turn').map(({ id }) => id)).toEqual(['t1', 't2', 't3']);
});

it('reads the card’s own account of a decision the ordinary path recorded as the same observation', () => {
  record(ordinary('d1'));
  const { materials } = latest();
  expect(record(card({ originals: [ref('finding', 'rvf_1', 'f')], materials, finalDecision: decided('d1') })).state).toBe('already-recorded');
  // A card that knows no decision says nothing about one.
  record({ ...turns('t1'), materials });
  expect(latest()).toMatchObject({ version: 2, state: 'queued', finalDecision: decided('d1') });
});

it('replaces the marker of an interrupted send with the completed turn of the same command', () => {
  record({ ...turns('t1', 'marker'), explicitIntent: button('t1') });
  record(turns('t1', 'answer'));
  expect(latest().originals.filter(({ kind }) => kind === 'finding-turn').map(({ id }) => id)).toEqual(['t1', 'answer']);
  expect(latest()).toMatchObject({ explicitIntent: button('t1') });
});

it('takes a withdrawn decision back and lets the next one speak for the same source', () => {
  record(turns('t1'));
  record(ordinary('d1'));
  transact(db, () => withdrawLearningDecision(db, finding, ref('proposal-decision', 'd2'), at));
  expect(latest()).toMatchObject({ state: 'incomplete', finalDecision: null, materials: [findingMaterial] });
  expect(latest().originals.map(({ id }) => id)).not.toContain('d1');
  record(ordinary('d3'));
  expect(latest()).toMatchObject({ state: 'queued', finalDecision: decided('d3') });
  expect(latest().materials.map(({ materialKey }) => materialKey)).toEqual(['review-finding:run/rvf_1', 'proposal-decision:d3']);
});

it('leaves nothing to learn from a withdrawn decision without dialogue, also while learning is off', () => {
  record(ordinary('d1'));
  new EditorialLearningLedger(db).change({ kind: 'switch', enabled: false, expectedEntries: 0 });
  transact(db, () => withdrawLearningDecision(db, finding, ref('proposal-decision', 'd2'), at));
  expect(latest()).toMatchObject({ state: 'withdrawn', finalDecision: null });
  expect(record(ordinary('d3'))).toEqual({ state: 'ineligible', reason: 'disabled' });
  new EditorialLearningLedger(db).change({ kind: 'switch', enabled: true, expectedEntries: 1 });
  record({ ...turns('t1'), materials: latest().materials });
  expect(latest()).toMatchObject({ state: 'incomplete' });
});

it('suspends events their exclusions reach and readmits them as they stood', () => {
  const learning = new EditorialLearningLedger(db);
  record(ordinary('d1'));
  const exclude = (excluded: boolean, expectedEntries: number) => transact(db, () => {
    learning.change({ kind: 'book', bookId, excluded, expectedEntries });
    reevaluateLearningEvents(db, bookId, null);
  });
  exclude(true, 0);
  expect(latest()).toMatchObject({ version: 1, state: 'withdrawn' });
  exclude(false, 1);
  expect(latest()).toMatchObject({ version: 2, state: 'queued' });
  const candidate: LearningMaterialCandidate = { materialKey: 'proposal-decision:d1', kind: 'manual-edit-journal', source: { kind: 'manual-edit-journal', commandGroupId: 'd1' },
    originLabel: '合成', recordedAt: at, orderedAt: at, content: { synthetic: true }, excerpt: [], rationale: '' };
  const material = { materialKey: candidate.materialKey, materialDigest: learningMaterialDigest(candidate) };
  record({ ...ordinary('d1'), materials: [findingMaterial, material] });
  const decide = (choice: 'deferred' | 'excluded' | 'house', expectedDecisions: number) => transact(db, () => {
    new LearningEligibilityLedger(db).decide({ bookId, candidate, expectedDecisions, choice, note: null, attribution: { peopleVersion: 0, authors: [], editors: [] } });
    reevaluateLearningEvents(db, bookId, [material.materialKey]);
  });
  decide('deferred', 0);
  expect(latest().state).toBe('held');
  decide('excluded', 1);
  expect(latest().state).toBe('withdrawn');
  // The finding itself is never listed for a decision, so the editor's choice about its decision is the event's scope.
  decide('house', 2);
  expect(latest()).toMatchObject({ state: 'queued', admission: { scope: 'house' } });
});

it('counts one Word file once across imports and Books', () => {
  const word = (commit: string, book = bookId): Input => card({ identity: { kind: 'word-tracked-edit', sourceDigest: 'b'.repeat(64) }, bookId: book,
    materials: [{ materialKey: 'word-sample:one', materialDigest: 'c'.repeat(64) }], originals: [ref('word-import', commit)] });
  record(word('commit-1'));
  advance('processed');
  expect(record(word('commit-2')).state).toBe('already-recorded');
  expect(record(word('commit-3', otherBookId)).state).toBe('already-recorded');
  expect(latest()).toMatchObject({ version: 1, state: 'processed' });
});

it('holds whatever follows a transmission whose result is unknown', () => {
  record(ordinary('d1'));
  advance('outcome-unknown');
  record(ordinary('d2'));
  expect(latest()).toMatchObject({ version: 2, state: 'held', finalDecision: decided('d2') });
});
