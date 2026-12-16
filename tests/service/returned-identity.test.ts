import { randomUUID } from 'node:crypto';
import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ReturnedIdentity } from '../../src/service/returned/identity.js';
import { deliveredScope, returnedScope, ReturnedRefusal } from '../../src/service/returned/identity-scope.js';
import type { ReturnedIdentityComparison, ReturnedIdentityInput, ReturnedIdentityItem, ReturnedIdentityResult } from '../../src/shared/protocol/returned-identity.js';
import type { ReviewLedgerSubject } from '../../src/shared/protocol/review-ledger.js';
import { ADMITTED_BASELINE_DOCX, composeRevisedDocx } from '../support/composed-fixture.js';
import { judged, ReturnedRounds, type Round } from '../support/returned-identity.js';
import type { LedgerBook } from '../support/review-ledger.js';
import { sample1Seed } from '../support/sample1-seed.js';
import { createServiceTestRoots, type ServiceTestRoots } from '../support/temp-data-root.js';

// 跨稿同一处决定 (Issue #1903) over a real store: an invented manuscript, the product's own import, 确定性检查, ledger, decisions, author
// DOCX, recorded delivery and reimport. Paragraphs 2 and 5 hold the same words, so only their surroundings tell them apart.
const FIRST = ['清晨没有人。', '他停在窗前…', '雨下了一夜。', '灯还亮着。', '他停在窗前…', '海面很静。', '她没有回答…', '船开了。', '远处有钟声。'];
const OPENING = judged.bind(null, 'opening', '开头进入太慢');
let roots: ServiceTestRoots, rounds: ReturnedRounds, book: LedgerBook, first: Round;

beforeEach(async () => {
  roots = await createServiceTestRoots('ai7-returned-identity-');
  rounds = await ReturnedRounds.open(roots);
  book = await rounds.importBook('合成稿', FIRST);
  first = await rounds.review(book, (place) => [OPENING([place(1, '清晨')]), judged('reply', '她的沉默没有交代', [place(7, '她没有回答')]), judged('sea', '景物与情绪脱节', [place(6, '海面')]),
    judged('pause', '停顿太多', [place(5, '…')])]);
});
afterEach(async () => { await rounds?.close(); await roots.dispose(); });

const keep = (position: number) => { const subject = rounds.member(book, first, position); rounds.decide(book, first, subject, 'keep-here', '有意停顿'); return subject; };
const compare = (input: Omit<ReturnedIdentityInput, 'bookId'>): ReturnedIdentityResult => new ReturnedIdentity(rounds.db).compare({ bookId: book.bookId, ...input });
function compared(result: ReturnedIdentityResult): ReturnedIdentityComparison {
  if (result.status !== 'compared') throw new Error(result.code);
  return result;
}
const itemOf = (result: ReturnedIdentityResult, subject: ReviewLedgerSubject): ReturnedIdentityItem => compared(result).items.find((item) => item.old.subject.id === subject.id)!;
const verdicts = (item: ReturnedIdentityItem) => [item.words, item.context, item.decisionType, item.state];
const codes = (item: ReturnedIdentityItem) => item.reasons.map((reason) => reason.code);
const code = (result: ReturnedIdentityResult) => result.status === 'refused' ? result.code : result.status;

describe('one place in two manuscripts', () => {
  it('waits for the new check, then matches the one place further down, reads the same after reopening and writes nothing', async () => {
    const kept = keep(2), opening = rounds.judgment(book, first, 'opening');
    rounds.decide(book, first, opening, 'accept');
    const exportId = await rounds.deliver(book, first, 'opening');
    const back = await rounds.reimport(book, ['写在前面。', ...FIRST]), input = { exportId, ...back };
    const early = compare(input);
    expect([verdicts(itemOf(early, kept)), codes(itemOf(early, kept)), compared(early).returned.ledger]).toEqual([['same', 'same', 'unverified', 'review'], ['new-review-missing'], null]);

    const second = await rounds.review(book), result = compared(compare(input)), item = itemOf(result, kept);
    expect(result.trace).toEqual({ state: 'import-consistent', gaps: [] });
    expect([verdicts(item), item.reasons, item.rivals, item.old.choice, item.old.note]).toEqual([['same', 'same', 'same', 'local-match'], [], [], 'keep-here', '有意停顿']);
    expect(item.places.map(({ old, found }) => [old!.position, found!.position, found!.text])).toEqual([[2, 3, '…']]);
    expect(item.matched!.subject).toEqual(rounds.member(book, second, 3));
    // The first paragraph itself is untouched, but what stands before it is new.
    expect([verdicts(itemOf(result, opening)), itemOf(result, opening).places[0]!.candidates.map((place) => [place.position, place.sameParagraph, place.sameBefore, place.sameAfter])])
      .toEqual([['same', 'changed', 'unverified', 'review'], [[2, true, false, true]]]);

    const reader = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
    try { expect(new ReturnedIdentity(reader).compare({ bookId: book.bookId, ...input })).toEqual(result); } finally { reader.close(); }
    expect(rounds.ledger(book, first).members.find((member) => member.memberId === kept.id)!.decision).toMatchObject({ choice: 'keep-here', previous: null });
  });

  it('never gives a kept place to the same words elsewhere once its own paragraph is gone or has moved', async () => {
    const kept = keep(2), exportId = await rounds.deliver(book, first, 'opening');
    const without = await rounds.reimport(book, FIRST.filter((_, index) => index !== 1));
    await rounds.review(book);
    const gone = itemOf(compare({ exportId, ...without }), kept);
    // The other paragraph reads the same and carries the same kind of finding. It is shown, and stays the editor's to choose.
    expect([verdicts(gone), codes(gone), gone.matched, gone.places[0]!.found]).toEqual([['same', 'changed', 'ambiguous', 'review'], ['context-changed', 'new-item-repeated'], null, null]);
    expect(gone.places[0]!.candidates.map((place) => place.position)).toEqual([4, 6]);
    expect(gone.rivals).toHaveLength(2);

    const alone = await rounds.reimport(book, [FIRST[0]!, ...FIRST.slice(2), FIRST[1]!]);
    await rounds.review(book);
    const moved = itemOf(compare({ exportId, ...alone }), kept);
    expect([moved.context, moved.state, moved.places[0]!.candidateCount]).toEqual(['changed', 'review', 3]);
  });

  it('follows a passage moved whole, and chooses no copy when the passage stands twice', async () => {
    const kept = keep(7), exportId = await rounds.deliver(book, first, 'opening'), passage = FIRST.slice(5, 8);
    const moved = await rounds.reimport(book, [...passage, ...FIRST.slice(0, 5), FIRST[8]!]), second = await rounds.review(book);
    const item = itemOf(compare({ exportId, ...moved }), kept);
    expect([item.state, item.places[0]!.old!.position, item.places[0]!.found!.position, item.matched!.subject]).toEqual(['local-match', 7, 2, rounds.member(book, second, 2)]);

    const copied = await rounds.reimport(book, [...FIRST, ...passage]), third = await rounds.review(book);
    const twice = itemOf(compare({ exportId, ...copied }), kept);
    expect([verdicts(twice), codes(twice), twice.matched]).toEqual([['same', 'ambiguous', 'ambiguous', 'review'], ['place-repeated', 'new-item-repeated'], null]);
    expect(twice.places[0]!.candidates.slice(0, 2).map((place) => [place.position, place.sameBefore, place.sameAfter])).toEqual([[7, true, true], [11, true, true]]);
    expect(twice.rivals.map((rival) => rival.subject)).toEqual(expect.arrayContaining([rounds.member(book, third, 7), rounds.member(book, third, 11)]));
  });
});

describe('one number for two things', () => {
  it('takes no judgement with the same ID, key or paragraph identity for the old one', async () => {
    const subjects = ['reply', 'sea', 'pause'].map((key) => rounds.judgment(book, first, key));
    for (const subject of subjects) rounds.decide(book, first, subject, 'reject');
    const exportId = await rounds.deliver(book, first, 'opening');
    const back = await rounds.reimport(book, FIRST.map((text, index) => index === 6 ? '她点头答应…' : text));
    const second = await rounds.review(book, (place) => [judged('reply', '答应得太快', [place(7, '她点头答应')]), judged('sea', '称谓前后不一', [place(6, '海面')])]);
    const result = compare({ exportId, ...back }), [reply, sea, pause] = subjects.map((subject) => itemOf(result, subject));
    expect(['reply', 'sea'].map((key) => rounds.judgment(book, second, key))).toEqual(subjects.slice(0, 2));
    const before = rounds.blocks(first.revisionId)[6]!, after = rounds.blocks(second.revisionId)[6]!;
    expect([after.blockId === before.blockId, reply!.places[0]!.sameBlock]).toEqual([true, { blockId: before.blockId, position: 7 }]);
    expect([verdicts(reply!), codes(reply!), reply!.matched]).toEqual([['changed', 'unverified', 'unverified', 'review'], ['words-missing'], null]);
    // Next to a rewritten paragraph the context no longer holds, and another claim under the old key is another question.
    expect([sea!.words, sea!.context, sea!.state, codes(sea!)]).toEqual(['same', 'changed', 'review', ['context-changed', 'question-unclear']]);
    // Words and context hold: only a 确定性检查 finding stands there now, which is another kind of decision.
    expect([verdicts(pause!), codes(pause!), pause!.rivals.map((rival) => rival.checkId)]).toEqual([['same', 'same', 'changed', 'review'], ['type-changed'], ['local-text-check']]);
  });

  it('lets a decision made on the returned manuscript stand, and lists only what is decided or asked for', async () => {
    const kept = keep(5), withdrawn = keep(7), open = rounds.member(book, first, 2);
    rounds.decide(book, first, withdrawn, 'withdraw');
    const exportId = await rounds.deliver(book, first, 'opening'), back = await rounds.reimport(book, [...FIRST, '全文完。']), second = await rounds.review(book), input = { exportId, ...back };
    expect(compared(compare(input)).items.map((item) => [item.old.subject, item.state, item.old.decidedAfterDelivery])).toEqual([[kept, 'local-match', false]]);
    rounds.decide(book, second, rounds.member(book, second, 5), 'accept');
    const differs = itemOf(compare(input), kept);
    expect([verdicts(differs), codes(differs), differs.rivals[0]!.choice]).toEqual([['same', 'same', 'changed', 'review'], ['new-decision-differs'], 'accept']);
    expect(compared(compare({ ...input, subjects: [open, withdrawn] })).items.map((item) => [item.old.subject, item.state, codes(item)])).toEqual([[open, 'review', ['not-decided']], [withdrawn, 'review', ['not-decided']]]);
    expect(code(compare({ ...input, subjects: [{ kind: 'member', id: 'mem_other' }] }))).toBe('subject-not-found');
    rounds.decide(book, first, withdrawn, 'reject');
    expect(itemOf(compare(input), withdrawn).old).toMatchObject({ choice: 'reject', decidedAfterDelivery: true });
  });
});

describe('which records belong together', () => {
  it('checks the selected reimport against the completed comparison before listing or comparing it', async () => {
    const exportId = await rounds.deliver(book, first, 'opening');
    // The returned review service tests borrow reimport for an already open store.
    const unchanged = await ReturnedRounds.prototype.reimport.call({ store: rounds.store, db: rounds.db, roots }, book, join(roots.inputRoot, '合成稿.docx'));
    const back = await rounds.receive(book, [...FIRST, '全文完。']);
    const other = await rounds.importBook('另一本', ['另一本的正文。']), foreign = await rounds.review(other);
    const { db } = rounds, identity = new ReturnedIdentity(db);
    const list = () => identity.sources(book.bookId).returns;
    const delivered = deliveredScope(db, book.bookId, exportId);
    const input = { exportId, reimportRecordId: back.reimportRecordId, revisionId: back.resultingRevisionId! };
    const before = list();
    expect(before.map((row) => row.reimportRecordId)).toEqual([back.reimportRecordId, unchanged.reimportRecordId]);
    expect(compared(compare({ exportId, ...unchanged })).trace.state).toBe('import-consistent');
    expect(compared(compare(input)).trace.state).toBe('import-consistent');
    const record = (column: string, value: string) => () =>
      db.prepare(`UPDATE manuscript_reimport_records SET ${column} = ? WHERE reimport_record_id = ?`).run(value, back.reimportRecordId);
    const comparison = (column: string, value: string) => () =>
      db.prepare(`UPDATE manuscript_reimport_comparisons SET ${column} = ? WHERE draft_id = (SELECT draft_id FROM import_commits WHERE commit_id = ?)`).run(value, back.commitId);
    for (const [damage, revisionId] of [
      [record('resulting_revision_id', foreign.revisionId), foreign.revisionId],
      [record('resulting_revision_id', back.previousRevisionId), back.previousRevisionId],
      [record('imported_at', '2099-12-31T00:00:00.000Z')],
      [record('lineage_source_version_id', back.sourceVersionId)],
      [record('previous_revision_id', foreign.revisionId)],
      [record('branch_id', other.branchId)],
      [record('manuscript_id', other.manuscriptId)],
      [record('source_version_id', unchanged.sourceVersionId)],
      [record('record_digest', back.comparisonDigest)],
      [comparison('checkpoint_revision_id', input.revisionId)],
      [comparison('lineage_revision_id', input.revisionId)],
      [comparison('lineage_source_version_id', back.sourceVersionId)],
      [comparison('resolution_digest', back.comparisonDigest)],
      [() => db.prepare("UPDATE source_provenance SET sanitized_identity = '返稿 C.docx' WHERE provenance_id = ?").run(back.provenanceId)],
      [() => db.prepare("UPDATE import_commits SET result_json = json_set(result_json, '$.resultingRevisionId', ?) WHERE commit_id = ?").run(back.previousRevisionId, back.commitId)],
      [() => db.prepare("UPDATE import_commits SET result_json = '{' WHERE commit_id = ?").run(back.commitId)],
    ] as const) {
      db.exec('BEGIN');
      try {
        expect(damage().changes).toBe(1);
        expect(list()).toEqual([before[1]]);
        expect(() => returnedScope(db, delivered, input.revisionId, back.reimportRecordId)).toThrow(ReturnedRefusal);
        expect(code(compare(input))).toBe('record-damaged');
        if (revisionId) expect(compare({ ...input, revisionId }).status).toBe('refused');
      } finally { db.exec('ROLLBACK'); }
      expect(list()).toEqual(before);
      expect(compared(compare(input)).trace.state).toBe('import-consistent');
    }
  });

  it('lists each renamed return by its own receipt after reopening, even when all three files share one source version', async () => {
    const original = rounds.store.getBookOverview(book.bookId).records.find((record) => record.kind === 'source')!;
    const receive = async (name: string) => {
      const path = join(roots.inputRoot, name);
      await copyFile(join(roots.inputRoot, original.displayName), path);
      return rounds.receive(book, path);
    };
    const second = await receive('返稿 B.docx'), third = await receive('返稿 C.docx');
    expect([second.source.displayName, third.source.displayName]).toEqual(['返稿 B.docx', '返稿 C.docx']);
    expect(new Set([original.provenanceId, second.provenanceId, third.provenanceId]).size).toBe(3);
    for (const result of [second, third]) {
      expect(result).toMatchObject({ sourceVersionId: original.sourceVersionId, resultKind: 'no-change', sourceVersionDisposition: 'reused-same-book' });
    }

    await rounds.close();
    rounds = await ReturnedRounds.open(roots);
    expect(rounds.store.getBookOverview(book.bookId).records.find((record) => record.kind === 'source'))
      .toMatchObject({ sourceVersionId: original.sourceVersionId, displayName: '合成稿.docx' });
    const { returns } = new ReturnedIdentity(rounds.db).sources(book.bookId);
    expect(returns.map(({ reimportRecordId, fileName }) => [reimportRecordId, fileName]))
      .toEqual([third, second].map((result) => [result.reimportRecordId, result.source.displayName]));
  });

  it('keeps same-name returns separate and omits only the one whose provenance is missing or belongs elsewhere', async () => {
    const original = rounds.store.getBookOverview(book.bookId).records.find((record) => record.kind === 'source')!;
    const same = await rounds.receive(book, join(roots.inputRoot, original.displayName), 'unconfirmed');
    const changed = await rounds.receive(book, [...FIRST, '新增的结尾。']);
    const other = await rounds.importBook('另一本', ['另一本的正文。']);
    const { db } = rounds, identity = new ReturnedIdentity(db);
    const list = () => identity.sources(book.bookId).returns;
    const both = list();
    expect(both).toMatchObject([
      { reimportRecordId: changed.reimportRecordId, fileName: '合成稿.docx', revisionId: changed.resultingRevisionId, lineageConfirmed: true },
      { reimportRecordId: same.reimportRecordId, fileName: '合成稿.docx', revisionId: same.previousRevisionId, lineageConfirmed: false },
    ]);

    for (const damage of [
      () => db.prepare('DELETE FROM source_provenance WHERE provenance_id = ?').run(same.provenanceId),
      () => db.prepare("UPDATE source_provenance SET sanitized_identity = 'folder/合成稿.docx' WHERE provenance_id = ?").run(same.provenanceId),
      () => db.prepare("UPDATE source_provenance SET sanitized_identity = '返稿 C.docx' WHERE provenance_id = ?").run(same.provenanceId),
      () => db.prepare('UPDATE source_provenance SET source_version_id = ? WHERE provenance_id = ?').run(changed.sourceVersionId, same.provenanceId),
      () => db.prepare('UPDATE source_versions SET book_id = ? WHERE source_version_id = ?').run(other.bookId, same.sourceVersionId),
      // The first import has the same Book, source version and name, but it never recorded this return.
      () => db.prepare('UPDATE manuscript_reimport_records SET provenance_id = ? WHERE reimport_record_id = ?').run(original.provenanceId, same.reimportRecordId),
    ]) {
      db.exec('BEGIN; PRAGMA defer_foreign_keys = ON');
      try {
        damage();
        expect(list()).toEqual([both[0]]);
      } finally { db.exec('ROLLBACK'); }
      expect(list()).toEqual(both);
    }
  });

  it('refuses what was not delivered, another Book, the wrong order and another review', async () => {
    keep(2);
    const exported = await rounds.deliver(book, first, 'opening', false), exportId = await rounds.deliver(book, first, 'opening');
    const other = await rounds.importBook('另一本', [...FIRST, '另一本。']), back = await rounds.reimport(book, [...FIRST, '全文完。']), second = await rounds.review(book, (place) => [OPENING([place(1, '清晨')])]);
    const foreign = await rounds.reimport(other, [...FIRST, '另一本的结尾。']), later = await rounds.deliver(book, second, 'opening'), input = { exportId, ...back };
    const refusals: Array<[string, Partial<ReturnedIdentityInput>]> = [
      ['not-delivered', { exportId: exported }], ['delivery-not-found', { exportId: randomUUID() }], ['delivery-not-found', { bookId: other.bookId, ...foreign }],
      ['return-not-found', { reimportRecordId: foreign.reimportRecordId }], ['return-other-manuscript', { revisionId: foreign.revisionId }], ['returned-text-missing', { revisionId: randomUUID() }],
      ['return-before-delivery', { exportId: later }], ['return-before-delivery', { exportId: later, revisionId: first.revisionId, reimportRecordId: null }], ['target-not-from-return', { revisionId: first.revisionId }],
      ['new-review-mismatch', { reviewRunId: first.reviewRunId }], ['new-review-mismatch', { reviewRunId: randomUUID() }],
    ];
    for (const [expected, change] of refusals) {
      const result = new ReturnedIdentity(rounds.db).compare({ bookId: book.bookId, ...input, ...change });
      expect([expected, code(result), result.status === 'refused' && result.recovery.length > 0]).toEqual([expected, expected, true]);
    }
    expect(code(compare({ ...input, reviewRunId: second.reviewRunId }))).toBe('compared');
    const sources = new ReturnedIdentity(rounds.db).sources(book.bookId);
    expect([sources.deliveries.map((entry) => entry.exportId), sources.returns.map((entry) => [entry.reimportRecordId, entry.revisionId, entry.lineageConfirmed])]).toEqual([[later, exportId], [[back.reimportRecordId, back.revisionId, true]]]);
  });

  it('judges both texts but matches nothing while the import does not tie them, and says what is missing', async () => {
    const kept = keep(2), exportId = await rounds.deliver(book, first, 'opening'), back = await rounds.reimport(book, [...FIRST, '全文完。'], 'unconfirmed');
    const second = await rounds.review(book, (place) => [OPENING([place(1, '清晨')])]);
    const gaps = (input: Omit<ReturnedIdentityInput, 'bookId'>) => {
      const result = compared(compare(input)), item = itemOf(result, kept);
      expect([verdicts(item), codes(item)]).toEqual([['same', 'same', 'same', 'review'], ['return-unproven']]);
      return result.trace.gaps.map((gap) => gap.code);
    };
    expect([gaps({ exportId, ...back }), gaps({ exportId, ...back, reimportRecordId: null })]).toEqual([['lineage-unconfirmed'], ['no-import-record']]);
    // A second delivery went out in between, and the next file names the second manuscript as its source.
    await rounds.deliver(book, second, 'opening');
    const third = await rounds.reimport(book, [...FIRST, '全文完。', '又及。'], back);
    await rounds.review(book);
    expect(gaps({ exportId, ...third })).toEqual(['lineage-elsewhere', 'later-delivery']);
  });

  it('follows the editor’s own revisions of the returned manuscript, and recovers when the text does', async () => {
    const kept = keep(2), exportId = await rounds.deliver(book, first, 'opening'), back = await rounds.reimport(book, [...FIRST, '全文完。']), returned = { exportId, reimportRecordId: back.reimportRecordId };
    rounds.edit(book, 9, '很远。');
    const far = await rounds.review(book);
    expect([far.revisionId === back.revisionId, itemOf(compare({ ...returned, revisionId: far.revisionId }), kept).state]).toEqual([false, 'local-match']);
    rounds.edit(book, 3, '没有停。');
    const beside = await rounds.review(book), changed = itemOf(compare({ ...returned, revisionId: beside.revisionId }), kept);
    expect([verdicts(changed), codes(changed), changed.places[0]!.candidates[0]]).toEqual([['same', 'changed', 'ambiguous', 'review'], ['context-changed', 'new-item-repeated'], expect.objectContaining({ position: 2, sameParagraph: true, sameAfter: false })]);
    const again = await rounds.reimport(book, [...FIRST, '全文完。']);
    await rounds.review(book);
    expect(itemOf(compare({ exportId, ...again }), kept).state).toBe('local-match');
  });

  it('answers a damaged or missing text with a refusal instead of a result', async () => {
    keep(2);
    const exportId = await rounds.deliver(book, first, 'opening'), back = await rounds.reimport(book, [...FIRST, '全文完。']), input = { exportId, ...back };
    await rounds.review(book);
    const restore = rounds.blocks(first.revisionId)[6]!.text, write = (revisionId: string, text: string) =>
      rounds.db.prepare('UPDATE manuscript_block_versions SET text = ? WHERE revision_id = ? AND position = 7').run(text, revisionId);
    write(first.revisionId, '她早已走了…');
    expect(code(compare(input))).toBe('delivered-text-missing');
    write(first.revisionId, restore);
    write(back.revisionId, '她早已走了…');
    expect(code(compare(input))).toBe('returned-text-missing');
    write(back.revisionId, restore);
    expect(code(compare(input))).toBe('compared');
  });
});

describe('model checks of admitted sample1', () => {
  const seeded = sample1Seed({ title: '返稿对照' });
  it('matches each hit under the clause its own review cited, held or not, and leaves one with other wording to the editor', async () => {
    const own = await createServiceTestRoots('ai7-returned-sample1-'), seed = await seeded();
    seed.place(own.dataRoot);
    const sample = await ReturnedRounds.open(own), checks = ['typos-and-usage', 'style-and-format'];
    try {
      const before = sample.blocks(seed.book.revisionId), one = await sample.review(seed.book, (place) => [OPENING([place(1, before[0]!.text.slice(0, 2))])], checks);
      const exact = sample.ledger(seed.book, one).members.filter((member) => member.anchor.state === 'verbatim');
      for (const member of exact) sample.decide(seed.book, one, { kind: 'member', id: member.memberId }, member.anchor.position! % 2 === 1 ? 'keep-here' : 'accept');
      const exportId = await sample.deliver(seed.book, one, 'opening'), path = join(own.inputRoot, 'returned.docx');
      const paragraphs = [...before.map((_, index) => ({ runs: [{ text: { block: index + 1 } }] })), { runs: [{ text: { block: 10, from: 0, to: 2 } }] }];
      await composeRevisedDocx(path, { source: ADMITTED_BASELINE_DOCX, title: '返稿', paragraphs });
      const back = await sample.reimport(seed.book, path), second = await sample.review(seed.book, undefined, checks), now = new Map(sample.ledger(seed.book, second).members.map((member) => [member.memberId, member]));
      const { items } = compared(new ReturnedIdentity(sample.db).compare({ bookId: seed.book.bookId, exportId, ...back }));
      expect([items.length, items.length > 10]).toEqual([exact.length, true]);
      for (const item of items) {
        const { position } = item.places[0]!.old!, matched = now.get(item.matched?.subject.id ?? '');
        // Paragraph 4's note was written anew by the second review: the same clause at the same words, and still not proved the same question.
        expect([position, item.state, codes(item), matched?.anchor.position ?? null]).toEqual(position === 4 ? [4, 'review', ['question-unclear'], null] : [position, 'local-match', [], position]);
      }
      expect(items.filter((item) => item.matched?.held).map((item) => [item.old.checkId, item.old.choice, item.matched!.replacement])).toEqual(Array(2).fill(['typos-and-usage', 'keep-here', null]));
    } finally { await sample.close(); await own.dispose(); }
  });
});
