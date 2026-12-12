import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createBaselineSchema } from '../../src/service/baseline-schema.js';
import {
  claimLearningBatch, dueLearningBatch, inspectLearningEventQueue, learningBatchEvents, recoverLearningBatches, settleLearningBatch,
} from '../../src/service/learning/background-queue.js';
import { readLearningEventProcessing, readLearningMaterialEvent, recordLearningMaterialEvent } from '../../src/service/learning/material-events.js';
import { transact } from '../../src/service/manuscript/bounded-kernel.js';
import type { LearningSignalStanding } from '../../src/shared/protocol/learning.js';

// The durable idle queue (#1768 S1, ADR 0109 §2) over a bare store. Runs are rows only: nothing here plans or sends anything.

type Input = Parameters<typeof recordLearningMaterialEvent>[1];
const start = Date.parse('2026-12-12T00:00:00.000Z');
const hour = 60 * 60 * 1000;
const digest = 'a'.repeat(64);
let db: DatabaseSync;
let books: string[];
let standing: LearningSignalStanding | null;

beforeEach(() => {
  // The synthesis Run belongs to its own owner, whose plan and authorization rows these tests leave out.
  db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  createBaselineSchema(db);
  db.exec('PRAGMA foreign_keys = OFF');
  standing = 'house';
  books = [randomUUID(), randomUUID()];
  for (const id of books) db.prepare('INSERT INTO books (book_id, stable_identity, title, created_at) VALUES (?, ?, ?, ?)').run(id, id, '合成图书', new Date(start).toISOString());
});
afterEach(() => db.close());

function add(name: string, hours = 0, over: Partial<Input> = {}): string {
  const result = transact(db, () => recordLearningMaterialEvent(db, { identity: { kind: 'proposal-decision', proposalItemId: name }, bookId: books[0]!,
    businessTaskId: 'task', editorialDimension: 'unclassified', operationalScope: 'development-ci', recordedAt: new Date(start + hours * hour).toISOString(),
    materials: [{ materialKey: `proposal-decision:${name}`, materialDigest: digest }], originals: [{ kind: 'proposal-decision', id: name, sha256: digest }],
    finalDecision: null, explicitIntent: null, ...over }));
  if (result.state !== 'recorded') throw new Error(`Expected ${name} to be recorded.`);
  return result.event.eventKey;
}
const many = (count: number, over: Partial<Input> = {}) => Array.from({ length: count }, (_, index) => add(`${over.bookId ?? 'item'}-${index}`, index / 100, over));
const pressed = (name: string, target: string, hours = 0) => add(name, hours, { identity: { kind: 'review-finding', reviewRunId: 'run', findingId: name },
  explicitIntent: { kind: 'button', target: { kind: 'turn', turnId: target } }, originals: [{ kind: 'finding-turn', id: target, sha256: digest }] });
const due = (hours = 1) => transact(db, () => dueLearningBatch(db, { scope: 'development-ci', now: start + hours * hour, standing: () => standing }));
const stateOf = (key: string) => readLearningEventProcessing(db, key, readLearningMaterialEvent(db, key)!.version.version)!.state;
function claim(executing = false): string {
  const runId = randomUUID();
  db.prepare("INSERT INTO analysis_run_records VALUES (?, ?, ?, ?, '{}', ?)").run(runId, `task-${runId}`, `authorization-${runId}`, new Date(start).toISOString(), runId.replaceAll('-', '').padEnd(64, '0'));
  if (executing) db.prepare("INSERT INTO analysis_run_states VALUES (?, 1, 'executing', ?, '{}', ?)").run(runId, new Date(start).toISOString(), runId.replaceAll('-', '').padEnd(64, '1'));
  transact(db, () => claimLearningBatch(db, due()!, runId));
  return runId;
}

it('waits for six events, or for the oldest to wait a day, and takes the ten oldest of one Book', () => {
  const keys = many(5);
  expect(due(23)).toBeNull();
  expect(inspectLearningEventQueue(db, 'development-ci')).toMatchObject({ queued: 5, nextEligibleAt: new Date(start + 24 * hour).toISOString() });
  expect(due(24)).toMatchObject({ trigger: 'deadline', events: keys.map((eventKey) => ({ eventKey, version: 1 })) });
  many(5, { bookId: books[1]! });
  expect(due()).toBeNull();
  keys.push(...['a', 'b', 'c', 'd', 'e', 'f'].map((name) => add(name, 0.5)));
  expect(due()).toMatchObject({ bookId: books[0], trigger: 'threshold' });
  expect(due()!.events.map(({ eventKey }) => eventKey)).toEqual(keys.slice(0, 10));
  expect(transact(db, () => dueLearningBatch(db, { scope: 'ordinary-production', now: start + 48 * hour, standing: () => standing }))).toBeNull();
});

it('takes the editor’s instruction at the next idle moment, then each Word import as its own batch', () => {
  many(6);
  const word = (digit: string) => add(`word-${digit}`, 0.1, { identity: { kind: 'word-tracked-edit', sourceDigest: digit.repeat(64) },
    materials: [{ materialKey: `word-sample:${digit}`, materialDigest: digest }], originals: [{ kind: 'word-import', id: digit, sha256: digest }] });
  const [first, second] = [word('1'), word('2')];
  const direct = pressed('card', 't1', 0.5);
  expect(due()).toMatchObject({ trigger: 'explicit', events: [{ eventKey: direct, version: 1 }] });
  transact(db, () => settleLearningBatch(db, claim(), 'processed'));
  expect(due()).toMatchObject({ trigger: 'threshold' });
  transact(db, () => settleLearningBatch(db, claim(), 'processed'));
  for (const eventKey of [first, second]) {
    expect(due()).toMatchObject({ trigger: 'word-import', events: [{ eventKey, version: 1 }] });
    transact(db, () => settleLearningBatch(db, claim(), 'processed'));
  }
  expect(due(48)).toBeNull();
});

it('keeps an event’s place when its reason is revised', () => {
  const key = add('item');
  add('item', 20, { originals: [{ kind: 'proposal-decision', id: 'later', sha256: digest }] });
  expect(due(24)).toMatchObject({ trigger: 'deadline', events: [{ eventKey: key, version: 2 }] });
});

it('withdraws a manual edit overwritten since and passes over one that is undone', () => {
  const key = add('manual', 0, { identity: { kind: 'manual-edit-journal', commandGroupId: 'manual' }, materials: [{ materialKey: 'manual-edit:manual', materialDigest: digest }] });
  standing = 'deferred';
  expect(due(24)).toBeNull();
  expect(stateOf(key)).toBe('queued');
  standing = 'superseded';
  expect(due(24)).toBeNull();
  expect(stateOf(key)).toBe('withdrawn');
});

it('lets one pass in flight at a time and refuses a batch that moved', () => {
  const [key] = many(6);
  const selected = due()!;
  add(`item-0`, 1, { originals: [{ kind: 'proposal-decision', id: 'later', sha256: digest }] });
  expect(() => transact(db, () => claimLearningBatch(db, selected, randomUUID()))).toThrow('LEARNING_BATCH_STALE');
  const runId = claim();
  expect(learningBatchEvents(db, runId)).toHaveLength(6);
  expect(inspectLearningEventQueue(db, 'development-ci')).toMatchObject({ queued: 0, currentRunId: runId });
  pressed('card', 't1');
  expect(due()).toBeNull();
  transact(db, () => settleLearningBatch(db, runId, 'requeue'));
  expect(stateOf(key!)).toBe('queued');
  expect(due()).toMatchObject({ trigger: 'explicit' });
});

it('keeps a refused answer on hold instead of restoring the pre-send queue state', () => {
  const key = pressed('card', 't1');
  const runId = claim(true);
  transact(db, () => settleLearningBatch(db, runId, 'held'));
  expect(stateOf(key)).toBe('held');
  expect(due(48)).toBeNull();
});

it('returns an unsent pass to the queue after a restart and never an uncertain one', () => {
  const key = pressed('card', 't1');
  claim();
  // A later turn arrives while the pass runs; the instruction it took is still unanswered when nothing was sent.
  add('card', 1, { identity: { kind: 'review-finding', reviewRunId: 'run', findingId: 'card' }, originals: [{ kind: 'finding-turn', id: 't2', sha256: digest }] });
  expect(stateOf(key)).toBe('incomplete');
  transact(db, () => recoverLearningBatches(db));
  expect(due()).toMatchObject({ trigger: 'explicit', events: [{ eventKey: key, version: 2 }] });
  const runId = claim(true);
  transact(db, () => recoverLearningBatches(db));
  expect(stateOf(key)).toBe('outcome-unknown');
  expect(due(48)).toBeNull();
  expect(inspectLearningEventQueue(db, 'development-ci')).toMatchObject({ outcomeUnknown: 1, currentRunId: null, recentPasses: [{ runId, tokensUsed: null }, {}] });
});

it('says what became of each pass and keeps an uncertain send in view, with what it reserved', () => {
  const statuses = () => inspectLearningEventQueue(db, 'development-ci').passStatus!;
  const pass = (name: string, settled: Parameters<typeof settleLearningBatch>[2] | null, usage?: Record<string, number>): string => {
    pressed(name, name);
    const runId = claim(true);
    db.prepare("INSERT INTO analysis_run_authorizations VALUES (?, ?, ?, 'enabled-learning', 'standard-direct-dispatch', ?, ?, ?, 'idle')")
      .run(`authorization-${runId}`, `task-${runId}`, digest, new Date(start).toISOString(), JSON.stringify({ reservedTokens: 20_000 }), runId.replaceAll('-', '').padEnd(64, '2'));
    if (usage !== undefined) db.prepare("INSERT INTO analysis_task_outcomes VALUES (?, ?, ?, 'completed', NULL, ?, ?, ?)")
      .run(randomUUID(), `task-${runId}`, runId, new Date(start).toISOString(), JSON.stringify({ usage }), runId.replaceAll('-', '').padEnd(64, '3'));
    if (settled !== null) transact(db, () => settleLearningBatch(db, runId, settled));
    return runId;
  };
  const unknown = pass('unknown', 'outcome-unknown');
  const facts = { events: 1, startedAt: new Date(start).toISOString(), reservedTokens: 20_000 };
  expect(statuses()).toEqual([{ ...facts, runId: unknown, outcome: 'unknown', usedTokens: null, automaticRetry: false }]);
  const refused = pass('refused', 'held', { inputTokens: 100, outputTokens: 20 });
  expect(statuses()[0]).toEqual({ ...facts, runId: refused, outcome: 'refused', usedTokens: 120, automaticRetry: false });
  for (let index = 0; index < 9; index++) pass(`done-${index}`, 'processed', { inputTokens: 30_000 });
  const unsent = pass('unsent', 'requeue');
  expect(statuses()).toHaveLength(11);
  expect(statuses()[0]).toEqual({ ...facts, runId: unsent, outcome: 'not-sent', usedTokens: null, automaticRetry: true });
  // What was used may pass what was reserved; both are told.
  expect(statuses()[1]).toMatchObject({ outcome: 'completed', reservedTokens: 20_000, usedTokens: 30_000, automaticRetry: false });
  // Eleven passes on, the uncertain one has left the recent ten and is still told.
  expect(statuses().at(-1)).toMatchObject({ runId: unknown, outcome: 'unknown' });
  expect(statuses().some(({ runId }) => runId === refused)).toBe(false);
  expect(inspectLearningEventQueue(db, 'development-ci').recentPasses).toHaveLength(10);
  const runId = claim(true);
  expect(statuses()[0]).toMatchObject({ runId, outcome: 'running', automaticRetry: false });
});
