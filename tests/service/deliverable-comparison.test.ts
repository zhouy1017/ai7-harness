import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { canonicalRecord } from '../../src/service/analysis/canonical.js';
import { ReviewLedgers } from '../../src/service/review/review-ledger.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore } from '../../src/service/store.js';
import { ordinaryServiceWords } from '../../src/renderer/service-wording.js';
import type { LaunchPolicyProjection, ReviewRunProjection } from '../../src/shared/protocol.js';
import { capturedOrdinaryExecution, type CapturedOrdinaryAnswer } from '../support/captured-ordinary-transport.js';
import { CATEGORY, CHAPTERS, PRINT_CONFLICT, comparing, filler, finalizedDocument, sentPassages } from '../support/deliverable-review.js';
import { importReadThroughBook } from '../support/read-through-book.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

// Issue #1938: the whole finalized text takes part in the comparison. Real Word files, a real store, and the model replaced by a
// reader that sees the request alone; nothing opens a socket.
const WHOLE = { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } as const;
let roots: ServiceTestRoots, governor: ModelRequestGovernor;
beforeEach(async () => { roots = await createSeededServiceTestRoots('ai7-deliverable-comparison-'); governor = new ModelRequestGovernor(); });
afterEach(async () => { governor.close(); await governor.whenIdle(); await roots.dispose(); });

async function open(answer: CapturedOrdinaryAnswer) {
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, answer,
    // As the product wires it: asked before every request. The document is another file than the manuscript, as an editor's is.
    { materialGuard: (runRecordId, ledger) => store.materialGuard(runRecordId, ledger) });
  const driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner);
  const close = async (): Promise<void> => {
    const stopped = driver.dispose(); await capture.owner.dispose(); await stopped;
    try { capture.assertMatched(); store.markCleanShutdown(); } finally { store.close(); }
  };
  const { bookId } = await importReadThroughBook(store, roots.inputRoot, '潮汐笔记书稿', CHAPTERS);
  const write = (typeId: string, title: string, paragraphs: readonly string[]) => finalizedDocument(store, roots.inputRoot, bookId, typeId, title, paragraphs);
  const launch = () => { let work = store.createReviewRunPreparationWork(bookId, [CATEGORY], WHOLE, capture.policy as LaunchPolicyProjection);
    while (!work.done) work = store.advanceReviewRunPreparationWork(work.workId!);
    return work.projection!.run!; };
  const review = async (scope: { kind: 'whole' | 'changed'; fromChapterBlockId: null; toChapterBlockId: null } = WHOLE, planEdits?: unknown): Promise<ReviewRunProjection> => {
    const input = { bookId, clientCommandId: randomUUID(), categoryIds: [CATEGORY], scope, ...(planEdits === undefined ? {} : { planEdits }) };
    const { reviewRunId } = store.launchReviewRun(input as never, capture.policy as LaunchPolicyProjection).projection.run!;
    await driver.drive(reviewRunId);
    return store.inspectReviewWorkspace(bookId, reviewRunId).run!;
  };
  const sent = () => capture.wireRequests.map((request) => request.messages.findLast((message) => message.role === 'user')!.content).filter((message) => message.startsWith('审阅单元 '));
  return { store, capture, driver, close, bookId, write, launch, review, sent };
}
function damage(sql: string, ...values: string[]): void {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
  try {
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ('production_documents', 'manuscript_block_versions')").all()) db.exec(`DROP TRIGGER "${String(name)}"`);
    expect(db.prepare(sql).run(...values).changes).toBe(1);
  } finally { db.close(); }
}
const many = (count: number, length?: number) => Array.from({ length: count }, (_, index) => filler(index + 1, length));

describe('the tail of a finalized document', () => {
  it.each([
    ['after the 64th paragraph', [...many(66), PRINT_CONFLICT.statement]],
    ['after 10,000 graphemes', [...many(8, 1_500), PRINT_CONFLICT.statement]],
    ['after 2,000 graphemes of one paragraph', [filler(1, 2_010) + PRINT_CONFLICT.statement]],
  ])('finds a contradiction that stands only %s', async (_name, paragraphs) => {
    const session = await open(comparing([PRINT_CONFLICT]));
    try {
      await session.write('news-release', '新闻稿', paragraphs);
      const run = await session.review();
      expect(run.findings.map((finding) => finding.quote)).toEqual([PRINT_CONFLICT.quote]);
      expect(run.findings[0]!.clauseRefs[0]!.text).toContain(PRINT_CONFLICT.needle);
      const [document] = run.categories[0]!.deliverableCoverage!.documents;
      expect(document).toMatchObject({ missing: [], unreadable: [], comparedSections: document!.sections });
      expect(run).toMatchObject({ state: 'settled', categories: [{ stateLabel: '已完成 · 发现可处理', deliverableCoverage: { complete: true, next: null } }] });
    } finally { await session.close(); }
  });

  it('reports once a conflict told on both sides of a section boundary', async () => {
    // The 32nd and the 33rd paragraph after the title: the first section ends between them.
    const session = await open(comparing([PRINT_CONFLICT, { quote: '初版由海港书局承印，首印三千册', needle: '初版首印五千册' }]));
    try {
      await session.write('news-release', '新闻稿', [...many(30), PRINT_CONFLICT.statement, '《潮汐笔记》初版首印五千册，由海港书局承印。', ...many(40, 100)]);
      const run = await session.review();
      expect(run.categories[0]!.deliverableCoverage!.documents[0]!.sections).toBeGreaterThan(1);
      expect(sentPassages(session.sent().find((message) => message.startsWith('审阅单元 1/'))!).filter((passage) => passage.text.includes('五千册'))).toHaveLength(2);
      expect(run.findings).toHaveLength(1);
    } finally { await session.close(); }
  });
});

describe('a plan prepared before whole texts were compared', () => {
  it('starts as it was approved and states only what it read', async () => {
    const session = await open(comparing([PRINT_CONFLICT]));
    try {
      await session.write('news-release', '新闻稿', [PRINT_CONFLICT.statement]);
      const { reviewRunId, categories } = session.launch();
      // The record as it was written before Issue #1938: the same words and contract, and no sections.
      const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
      try {
        for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'review_runs'").all()) db.exec(`DROP TRIGGER "${String(name)}"`);
        const snapshot = JSON.parse(String(db.prepare('SELECT canonical_json FROM review_runs WHERE review_run_id = ?').get(reviewRunId)!.canonical_json));
        for (const document of snapshot.categories[0].entry.deliverables.participants) { delete document.sections; for (const paragraph of document.paragraphs) delete paragraph.graphemes; }
        const record = canonicalRecord(snapshot);
        db.prepare('UPDATE review_runs SET canonical_json = ?, sha256 = ? WHERE review_run_id = ?').run(record.json, record.digest, reviewRunId);
      } finally { db.close(); }
      session.store.authorizeReviewRun(session.bookId, reviewRunId, categories.map((category) => ({ categoryId: category.categoryId, planEnvelopeDigest: category.planEnvelopeDigest! })));
      await session.driver.drive(reviewRunId);
      const run = session.store.inspectReviewWorkspace(session.bookId, reviewRunId).run!;
      expect(run).toMatchObject({ state: 'settled', findings: [{ quote: PRINT_CONFLICT.quote }],
        categories: [{ deliverableCoverage: { complete: true, documents: [{ sections: null, comparedSections: null, missing: [] }] } }] });
    } finally { await session.close(); }
  });
});

describe('a comparison that did not finish', () => {
  it('says which part is missing and takes up that part alone the next time', async () => {
    let failing = true;
    const read = comparing([PRINT_CONFLICT]);
    const session = await open((request, message, results) => failing && request.stage === 'units' && request.unitOrdinal === 2
      ? { kind: 'adapter-failure', code: 'CAPTURED_PAGE_GAP', message: 'page gap', status: 400 } : read(request, message, results));
    try {
      await session.write('news-release', '新闻稿', [...many(66), PRINT_CONFLICT.statement]);
      const first = await session.review();
      expect(first.findings).toHaveLength(1);
      const [category] = first.categories;
      expect(category!.deliverableCoverage).toMatchObject({ ended: true, complete: false, openParts: 1, next: '可以再审一次，范围选「只审改动过的章」，只补没有完成的部分。',
        documents: [{ sections: 3, comparedSections: 2, missing: [{ reason: '这一部分所在的比对没有完成' }] }] });
      expect([first.state, first.stateLabel, category!.stateLabel]).toEqual(['partial', '部分完成', '没有比完 · 发现可处理']);
      expect(category!.detail).toContain('交付物没有比完：已比对 2/3 节');
      const tasks = () => session.store.inspectGlobalAttention(() => null, false).groups.flatMap((group) => group.items).map((item) => item.state);
      expect(tasks()).toEqual(['review-stopped']);
      failing = false;
      const before = session.sent().length;
      const second = await session.review({ kind: 'changed', fromChapterBlockId: null, toChapterBlockId: null });
      expect(session.sent().slice(before).map((message) => message.split(' · ')[0])).toEqual(['审阅单元 2/3']);
      // The conflict already stands on the manuscript from the first review, and is not put there twice; it is named as still waiting.
      expect(second.categories[0]).toMatchObject({ stateLabel: '已完成 · 本次无新发现', earlierFindings: [{ reviewRunId: first.reviewRunId, ordinal: 1, pending: 1 }], detail: '已形成 0 条发现：0 条在稿件上。第 1 次审阅找到的 1 条仍待处理。' });
      session.store.recordReviewFindingDisposition(session.bookId, first.reviewRunId, first.findings[0]!.findingId, '编辑已核对');
      expect(session.store.inspectReviewWorkspace(session.bookId, second.reviewRunId).run!.categories[0]).not.toHaveProperty('earlierFindings');
      expect(second).toMatchObject({ state: 'settled', findings: [], categories: [{ deliverableCoverage: { complete: true, documents: [{ sections: 3, comparedSections: 3, missing: [] }] } }] });
      expect(tasks()).toContain('review-completed');
      expect(tasks()).not.toContain('review-stopped');
    } finally { await session.close(); }
  });

  it('stops at the budget with the uncompared sections named', async () => {
    const session = await open(comparing([PRINT_CONFLICT]));
    try {
      await session.write('news-release', '新闻稿', [...many(66), PRINT_CONFLICT.statement]);
      const run = await session.review(WHOLE, { removedSteps: [], disallowedAdaptations: [], runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 12 } });
      expect(session.sent()).toHaveLength(1);
      expect(run.state).not.toBe('settled');
      const coverage = run.categories[0]!.deliverableCoverage!;
      expect(coverage).toMatchObject({ ended: true, complete: false, documents: [{ sections: 3, comparedSections: 1, missing: [{ reason: '这次停下之前还没有比对到这里' }] }] });
      expect(coverage.next).toContain('只补没有完成的部分');
      // What it had found is said, in the editor's words, and not that nothing was.
      expect(run).toMatchObject({ findings: [], categories: [{ unplacedFindings: 1 }] });
      expect(ordinaryServiceWords(run.categories[0]!.detail!)).toBe('这次的用量上限已用完，所以停在这里；已完成的部分都保留着。共 3 个部分，已读完 1 个。已找到 1 条发现，还没有放到稿件上；补审没有完成的部分时会一并放上去。');
      // What the stopped review had read is kept: the next one reads the other two parts and puts all of it on the manuscript.
      const rest = await session.review({ kind: 'changed', fromChapterBlockId: null, toChapterBlockId: null });
      expect(session.sent().slice(1).map((message) => message.split(' · ')[0]).sort()).toEqual(['审阅单元 2/3', '审阅单元 3/3']);
      expect(rest).toMatchObject({ state: 'settled', findings: [{ quote: PRINT_CONFLICT.quote }], categories: [{ deliverableCoverage: { complete: true } }] });
    } finally { await session.close(); }
  });
});

describe('what could not be read', () => {
  it('compares the other documents when one record is damaged, and names that one with why', async () => {
    const session = await open(comparing([PRINT_CONFLICT]));
    try {
      const damaged = await session.write('news-release', '坏了的新闻稿', [PRINT_CONFLICT.statement]);
      await session.write('promotion-article', '宣传稿', [PRINT_CONFLICT.statement]);
      damage('UPDATE production_documents SET record_digest = ? WHERE document_id = ?', '0'.repeat(64), damaged);
      const run = await session.review();
      expect(run.findings).toHaveLength(1);
      expect(sentPassages(session.sent()[0]!).every((passage) => passage.ref.startsWith('deliverable/promotion-article/'))).toBe(true);
      expect(run.categories[0]).toMatchObject({ stateLabel: '没有比完 · 发现可处理', deliverableCoverage: { complete: false, beyondRetry: true,
        documents: [{ title: '宣传稿', missing: [] }], leftOut: [{ title: '坏了的新闻稿', reason: '这份文档的记录已损坏，读不出来' }] } });
      // The whole-review ledger never counts it as done either, although every paragraph of the manuscript was read.
      const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
      try {
        const ledgers = new ReviewLedgers(db), { ledgerId } = ledgers.open(session.bookId, run.reviewRunId);
        expect(ledgers.read(session.bookId, ledgerId).checks.find((check) => check.checkId === CATEGORY)).toMatchObject({ state: 'unfinished', reason: '交付物没有比完：参加比对的 1 节都已比对，另有 1 份没能参与。' });
      } finally { db.close(); }
    } finally { await session.close(); }
  });

  it('lists a damaged paragraph apart and compares the rest of its document', async () => {
    const session = await open(comparing([PRINT_CONFLICT]));
    try {
      await session.write('news-release', '新闻稿', [filler(1), PRINT_CONFLICT.statement]);
      damage("UPDATE manuscript_block_versions SET digest = ? WHERE text = ? AND revision_id = (SELECT revision_id FROM production_document_versions ORDER BY version DESC LIMIT 1)", '0'.repeat(64), filler(1));
      const run = await session.review();
      expect(run.findings).toHaveLength(1);
      expect(run.categories[0]!.deliverableCoverage).toMatchObject({ complete: false, documents: [{ missing: [], unreadable: [{ from: 2, to: 2 }] }] });
      expect(run.categories[0]!.stateLabel).toBe('没有比完 · 发现可处理');
    } finally { await session.close(); }
  });

  it('names the documents past the sixteenth', async () => {
    const session = await open(comparing([]));
    try {
      for (let index = 1; index <= 17; index += 1) await session.write('news-release', `第${index}份新闻稿`, [filler(index)]);
      const run = await session.review();
      expect(run.categories[0]!.deliverableCoverage).toMatchObject({ complete: false, leftOut: [{ title: '第17份新闻稿', reason: '一次最多比对 16 份交付物，这一份没有参与' }] });
      expect(run.categories[0]!.deliverableCoverage!.documents).toHaveLength(16);
    } finally { await session.close(); }
  });
});
