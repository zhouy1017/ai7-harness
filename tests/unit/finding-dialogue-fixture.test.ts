import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { FindingOperations } from '../../src/service/review/finding-operations.js';
import { findingContext } from '../../src/service/review/finding-context.js';
import { seedFindingDialogue, type SeededExchange } from '../support/finding-dialogue-fixture.js';
import { seedRetainedReviewFallback } from '../support/retained-review-fixture.js';
import { createServiceTestRoots } from '../support/temp-data-root.js';

// The history J-04 reads on the review card (#1770 C2) is written through the service's own serializer; this pins that what it
// writes is what the service's own operations read back, page by page, and that it refuses any finding it was not written for.
it('seeds a finding dialogue the service reads back as its own, and refuses a finding it was not authored for', async () => {
  const roots = await createServiceTestRoots('ai7-finding-dialogue-fixture-');
  try {
    const retained = await seedRetainedReviewFallback(roots);
    const finding = { reviewRunId: retained.reviewRunId, findingId: retained.findingId };
    const open = (): DatabaseSync => new DatabaseSync(resolve(roots.dataRoot, 'store', 'ai7.sqlite'));
    let db = open();
    const before = findingContext(db, finding);
    db.close();
    const exchanges: SeededExchange[] = [
      ...Array.from({ length: 27 }, (_unused, index): SeededExchange => ({ question: `合成追问 ${index + 1}`, basedOnRevision: null, reply: { kind: 'explanation', answer: `合成回复 ${index + 1}` } })),
      { question: '合成修正请求一', basedOnRevision: null, reply: { kind: 'revision', answer: '合成回复：已调整。', observation: '合成判断一', replacement: null } },
      { question: '合成修正请求二', basedOnRevision: 1, reply: { kind: 'revision', answer: '合成回复：再调整。', observation: '合成判断二', replacement: null } },
      { question: '合成未答追问', basedOnRevision: 2, reply: { kind: 'unknown' } },
    ];
    expect(() => seedFindingDialogue({ dataRoot: roots.dataRoot, finding, authoredPassage: `${before.passage}（另一段）`, exchanges }))
      .toThrow('FINDING_DIALOGUE_SEED_NOT_THE_AUTHORED_PASSAGE');
    const seeded = seedFindingDialogue({ dataRoot: roots.dataRoot, finding, authoredPassage: before.passage!, exchanges });
    expect(seeded).toMatchObject({ turns: 30, revisions: 2, records: 59, unknownTurns: 1 });
    expect(() => seedFindingDialogue({ dataRoot: roots.dataRoot, finding, authoredPassage: before.passage!, exchanges }))
      .toThrow('FINDING_DIALOGUE_SEED_FINDING_ALREADY_HAS_HISTORY');

    db = open();
    try {
      const operations = new FindingOperations(db, () => { throw new Error('no Apply is part of a seeded history'); });
      const first = operations.inspect(finding);
      expect(first.turns.map((turn) => turn.ordinal)).toEqual(Array.from({ length: 25 }, (_unused, index) => index + 1));
      expect(first).toMatchObject({ nextTurnOrdinal: 25, revisions: [], adoption: null, stale: false, pending: true, rememberedTarget: null });
      const second = operations.inspect({ ...finding, afterTurnOrdinal: 25 });
      expect(second.nextTurnOrdinal).toBeNull();
      expect(second.turns.map((turn) => turn.outcome)).toEqual(['explanation', 'explanation', 'revision', 'revision', 'outcome-unknown']);
      expect(second.revisions.map((revision) => [revision.ordinal, revision.observation, revision.previousRevisionId === null])).toEqual([[1, '合成判断一', true], [2, '合成判断二', false]]);
      expect(second.turns.at(-1)).toMatchObject({ answer: null, basedOnRevisionId: second.revisions[1]!.revisionId });
      // Every turn carries the finding's own frozen binding, as a real exchange would.
      for (const turn of [...first.turns, ...second.turns]) expect(turn.binding).toEqual(before.frozen!.binding);
      expect(seeded.binding).toEqual({ route: before.frozen!.binding.route, model: before.frozen!.binding.model });
      // What the editor's own press then does goes through the service unchanged: remembering names one exact 修正, once.
      const target = { kind: 'revision' as const, revisionId: second.revisions[1]!.revisionId };
      expect(first.rememberUnavailable).toBeNull();
      expect(operations.remember({ ...finding, target }).state).toBe('recorded');
      expect(operations.remember({ ...finding, target }).state).toBe('already-recorded');
      expect(operations.inspect(finding).rememberedTarget).toEqual(target);
    } finally { db.close(); }
  } finally { await roots.dispose(); }
}, 120_000);
