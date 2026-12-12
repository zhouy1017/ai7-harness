import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LEARNING_FOUNDATION_OPERATIONS, type BackgroundLearningMemoryVersion } from '../../src/shared/protocol/learning.js';
import { createBaselineSchema } from '../../src/service/baseline-schema.js';
import { LearningEligibilityLedger, learningMaterialDigest, type LearningMaterialCandidate } from '../../src/service/learning-eligibility.js';
import { readBackgroundMemoryVersion, recordBackgroundMemoryVersion } from '../../src/service/learning/background-memory.js';
import { BACKGROUND_LEARNING } from '../../src/service/learning/configuration.js';
import { EditorialLearningLedger } from '../../src/service/learning/ledger.js';
import { readLearningEventProcessing, readLearningMaterialEvent, recordLearningMaterialEvent } from '../../src/service/learning/material-events.js';
import { transact } from '../../src/service/manuscript/bounded-kernel.js';
import { decodeRequest } from '../../src/service/request-frames.js';
import { FINDING_DIALOGUE_SCHEMA_SQL, readReviewFindingAdoption, recordReviewFindingAdoption } from '../../src/service/review/finding-dialogue.js';

let db: DatabaseSync;
let bookId: string;
const recordedAt = '2026-12-12T00:00:00.000Z';

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  createBaselineSchema(db);
  bookId = randomUUID();
  db.prepare('INSERT INTO books (book_id, stable_identity, title, created_at) VALUES (?, ?, ?, ?)').run(bookId, bookId, '合成图书', recordedAt);
});
afterEach(() => db.close());

function wordEvent(): Parameters<typeof recordLearningMaterialEvent>[1] {
  const sourceDigest = 'a'.repeat(64);
  return {
    identity: { kind: 'word-tracked-edit', sourceDigest },
    bookId, businessTaskId: randomUUID(), editorialDimension: 'style-and-format', operationalScope: 'development-ci', recordedAt,
    materials: [{ materialKey: 'word-sample:synthetic', materialDigest: sourceDigest }],
    originals: [{ kind: 'word-import', id: randomUUID(), sha256: sourceDigest }],
    finalDecision: null, explicitIntent: null,
  };
}

describe('learning material intake', () => {
  it('deduplicates a repeated Word import and rolls back with the business transaction', () => {
    const first = wordEvent();
    expect(() => recordLearningMaterialEvent(db, first)).toThrow('LEARNING_EVENT_TRANSACTION_REQUIRED');
    db.exec('BEGIN IMMEDIATE');
    const event = recordLearningMaterialEvent(db, first);
    if (event.state !== 'recorded') throw new Error('Expected a locally recorded event.');
    const repeat = recordLearningMaterialEvent(db, wordEvent());
    expect(repeat).toEqual({ state: 'already-recorded', eventKey: event.event.eventKey });
    expect(readLearningEventProcessing(db, event.event.eventKey, 1)?.state).toBe('queued');
    db.exec('ROLLBACK');
    expect(readLearningMaterialEvent(db, event.event.eventKey)).toBeNull();
  });

  it('holds ordinary card dialogue incomplete and queues a separate card with an explicit button target', () => {
    const input = { ...wordEvent(), identity: { kind: 'review-finding', reviewRunId: randomUUID(), findingId: 'rvf_synthetic' },
      originals: [{ kind: 'finding', id: 'rvf_synthetic', sha256: 'a'.repeat(64) }] } as const;
    transact(db, () => {
      const ordinary = recordLearningMaterialEvent(db, input);
      const direct = recordLearningMaterialEvent(db, { ...input, identity: { ...input.identity, findingId: 'rvf_second' },
        explicitIntent: { kind: 'button', target: { kind: 'turn', turnId: randomUUID() } } });
      if (ordinary.state !== 'recorded' || direct.state !== 'recorded') throw new Error('Expected two eligible cards.');
      expect(readLearningEventProcessing(db, ordinary.event.eventKey, 1)?.state).toBe('incomplete');
      expect(readLearningEventProcessing(db, direct.event.eventKey, 1)?.state).toBe('queued');
      expect(recordLearningMaterialEvent(db, input).state).toBe('already-recorded');
    });
  });

  it('checks the live learning switch, Book and material exclusions before recording', () => {
    const learning = new EditorialLearningLedger(db);
    learning.change({ kind: 'switch', enabled: false, expectedEntries: 0 });
    const record = (input: ReturnType<typeof wordEvent>) => transact(db, () => recordLearningMaterialEvent(db, input));
    expect(record(wordEvent())).toMatchObject({ state: 'ineligible', reason: 'disabled' });
    learning.change({ kind: 'switch', enabled: true, expectedEntries: 1 });
    learning.change({ kind: 'book', bookId, excluded: true, expectedEntries: 2 });
    expect(record(wordEvent())).toMatchObject({ state: 'ineligible', reason: 'book-excluded' });
    learning.change({ kind: 'book', bookId, excluded: false, expectedEntries: 3 });
    const material: LearningMaterialCandidate = {
      materialKey: 'manual-edit:synthetic', kind: 'manual-edit-journal', source: { kind: 'manual-edit-journal', commandGroupId: randomUUID() },
      originLabel: '合成修改', recordedAt, orderedAt: recordedAt, content: { synthetic: true }, excerpt: [], rationale: '',
    };
    new LearningEligibilityLedger(db).decide({ bookId, candidate: material, expectedDecisions: 0, choice: 'excluded', note: null,
      attribution: { peopleVersion: 0, authors: [], editors: [] } });
    expect(record({ ...wordEvent(), materials: [{ materialKey: material.materialKey, materialDigest: learningMaterialDigest(material) }] }))
      .toMatchObject({ state: 'ineligible', reason: 'material-excluded' });
  });
});

it('stores an uncut memory rule and preserves its earlier version', () => {
  const first: BackgroundLearningMemoryVersion = {
    schema: 'ai7.global-editorial-memory/3', itemId: randomUUID(), versionId: randomUUID(), ordinal: 1, previousVersionId: null,
    operationalScope: 'development-ci', rule: '合成编辑规则。'.repeat(1000), conditions: ['合成条件'], exceptions: ['合成例外'],
    editorialDimension: 'style-and-format', scope: { kind: 'book', bookId },
    origin: 'editor', state: 'active', basis: { kind: 'editor-action', actionId: randomUUID() }, evidence: [],
    synthesisRunId: null, recordedAt,
  };
  const second = { ...first, versionId: randomUUID(), previousVersionId: first.versionId, ordinal: 2, state: 'frozen' } as const;
  transact(db, () => {
    recordBackgroundMemoryVersion(db, first);
    recordBackgroundMemoryVersion(db, second);
  });
  expect(readBackgroundMemoryVersion(db, first.versionId)).toEqual(first);
  expect(readBackgroundMemoryVersion(db, second.versionId)).toEqual(second);
  expect(BACKGROUND_LEARNING.request).toEqual({ maxMemories: 20, wordLimit: null });
});

it('recognizes the reserved operation names in protocol 207', () => {
  for (const op of LEARNING_FOUNDATION_OPERATIONS) {
    const request = { id: randomUUID(), op, input: {} };
    expect(decodeRequest(Buffer.from(JSON.stringify(request)))).toEqual(request);
  }
});

it('allows only one adopted version per finding, including the original', () => {
  const dialogue = new DatabaseSync(':memory:');
  try {
    dialogue.exec(`CREATE TABLE review_findings (review_run_id TEXT, finding_id TEXT, PRIMARY KEY(review_run_id, finding_id)) STRICT;
      CREATE TABLE manuscript_effect_receipts (effect_id TEXT PRIMARY KEY) STRICT;
      INSERT INTO review_findings VALUES ('run', 'finding'), ('run', 'second-finding');
      INSERT INTO manuscript_effect_receipts VALUES ('original-effect'), ('revision-effect');`);
    for (const sql of Object.values(FINDING_DIALOGUE_SCHEMA_SQL)) dialogue.exec(sql);
    dialogue.prepare('INSERT INTO review_finding_dialogue_turns VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('turn', 'run', 'finding', 1, 'command', null, 'revision', recordedAt, '{}');
    dialogue.prepare(`INSERT INTO review_finding_revisions
      (revision_id, review_run_id, finding_id, ordinal, turn_id, previous_revision_id, recorded_at, canonical_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run('revision', 'run', 'finding', 1, 'turn', null, recordedAt, '{}');
    const adoption = { reviewRunId: 'run', findingId: 'finding', revisionId: null, effectId: 'original-effect', recordedAt };
    transact(dialogue, () => {
      expect(recordReviewFindingAdoption(dialogue, adoption)).toEqual(adoption);
      expect(recordReviewFindingAdoption(dialogue, adoption)).toEqual(adoption);
      expect(() => recordReviewFindingAdoption(dialogue, { ...adoption, revisionId: 'revision', effectId: 'revision-effect' }))
        .toThrow('REVIEW_FINDING_ALREADY_ADOPTED');
      const batchMember = { ...adoption, findingId: 'second-finding' };
      expect(recordReviewFindingAdoption(dialogue, batchMember)).toEqual(batchMember);
    });
    expect(readReviewFindingAdoption(dialogue, adoption)).toEqual(adoption);
  } finally { dialogue.close(); }
});
