import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore } from '../../src/service/store.js';
import type { LaunchPolicyProjection } from '../../src/shared/protocol.js';
import { capturedOrdinaryExecution } from '../support/captured-ordinary-transport.js';
import { CATEGORY, CHAPTERS, comparing, filler, finalizedDocument } from '../support/deliverable-review.js';
import { importReadThroughBook } from '../support/read-through-book.js';
import { createServiceTestRoots, type ServiceTestRoots } from '../support/temp-data-root.js';

// Issue #1958: what 待我处理 and 任务 read on every poll, over a library whose reviews compared long documents.
const compiled = vi.hoisted(() => ({ contracts: 0 }));
vi.mock('../../src/service/review/review-category-contract.js', async (original) => {
  const actual = await original<typeof import('../../src/service/review/review-category-contract.js')>();
  return { ...actual, reviewCategoryContract: (...input: Parameters<typeof actual.reviewCategoryContract>) => { compiled.contracts += 1; return actual.reviewCategoryContract(...input); } };
});
const WHOLE = { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } as const;
let roots: ServiceTestRoots, governor: ModelRequestGovernor;
beforeEach(async () => { roots = await createServiceTestRoots('ai7-attention-library-'); governor = new ModelRequestGovernor(); });
afterEach(async () => { governor.close(); await governor.whenIdle(); await roots.dispose(); });

async function library() {
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, comparing([]));
  const driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner);
  const book = async (title: string, lengths: readonly number[]) => {
    const { bookId } = await importReadThroughBook(store, roots.inputRoot, title, CHAPTERS);
    for (const [index, length] of lengths.entries()) await finalizedDocument(store, roots.inputRoot, bookId, 'news-release', `${title}新闻稿${index + 1}`, Array.from({ length }, (_, at) => filler(at + 1, 150)));
    return bookId;
  };
  const review = async (bookId: string): Promise<string> => {
    const { reviewRunId } = store.launchReviewRun({ bookId, clientCommandId: randomUUID(), categoryIds: [CATEGORY], scope: WHOLE } as never, capture.policy as LaunchPolicyProjection).projection.run!;
    await driver.drive(reviewRunId);
    return reviewRunId;
  };
  const prepare = (bookId: string) => { let work = store.createReviewRunPreparationWork(bookId, [CATEGORY], WHOLE, capture.policy as LaunchPolicyProjection);
    while (!work.done) work = store.advanceReviewRunPreparationWork(work.workId!);
    return work.projection!.run!; };
  const close = async (): Promise<void> => { const stopped = driver.dispose(); await capture.owner.dispose(); await stopped; store.markCleanShutdown(); store.close(); };
  return { store, book, review, prepare, close };
}
const states = (store: EditorialStore) => store.inspectGlobalAttention(() => null, false).groups.flatMap((group) => group.items).map((item) => item.state).sort();

it('compiles no frozen contract again while nothing changed, and still sees at once what did', async () => {
  const { store, book, review, prepare, close } = await library();
  try {
    const settled = await book('印数之书', [100, 4]), waiting = await book('航程之书', [5]);
    await review(settled);
    const plan = prepare(waiting);
    const read = () => { states(store); store.inspectTaskOverview(() => null, 3, () => null, false); };
    read();
    compiled.contracts = 0;
    read(); read();
    expect(compiled.contracts).toBe(0);
    // Whether the plan still stands is never remembered with its words.
    const approve = () => { try { store.authorizeReviewRun(waiting, plan.reviewRunId, plan.categories.map((category) => ({ categoryId: category.categoryId, planEnvelopeDigest: category.planEnvelopeDigest! }))); return 'approved'; } catch (error) { return (error as { code: string }).code; } };
    store.decideProductionDocumentType({ bookId: waiting, typeId: 'news-release', notForThisBook: true });
    expect(approve()).toBe('REVIEW_PLAN_CHANGED');
    store.decideProductionDocumentType({ bookId: waiting, typeId: 'news-release', notForThisBook: false });
    expect(approve()).toBe('approved');
  } finally { await close(); }
});

it('lists every waiting and finished Task while the model service has no readable key, and starts nothing', async () => {
  const first = await library();
  let settled: string, waiting: string, plan: ReturnType<typeof first.prepare>, before: string[];
  try {
    settled = await first.book('印数之书', [4]); waiting = await first.book('航程之书', [5]);
    await first.review(settled);
    plan = first.prepare(waiting);
    before = states(first.store);
  } finally { await first.close(); }
  // As the service starts when the key is gone: production, and no binding to run under.
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  try {
    const policy = resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', null);
    for (const ledger of [store.baselineAnalysisLedger, store.factualReviewLedger, store.initialEvaluationLedger]) ledger.bindLaunch({ operationalScope: 'ordinary-production', policy, live: null });
    expect(states(store)).toEqual(before);
    const listed = store.inspectTaskOverview(() => null, 3, () => null, false).groups.flatMap((group) => group.items);
    expect(new Set(listed.map((item) => item.bookId))).toEqual(new Set([settled, waiting]));
    expect(store.inspectBookTasks(waiting, () => null).groups.flatMap((group) => group.items)).toHaveLength(1);
    expect(store.inspectReviewWorkspace(waiting, plan.reviewRunId).run!.state).toBe('prepared');
    // The one thing that needs the model says so itself.
    expect(() => store.authorizeReviewRun(waiting, plan.reviewRunId, plan.categories.map((category) => ({ categoryId: category.categoryId, planEnvelopeDigest: category.planEnvelopeDigest! }))))
      .toThrow('请先在设置 › 模型服务中配置模型凭据；这次没有发送任何内容。');
    expect(store.inspectReviewWorkspace(waiting, plan.reviewRunId).run!.state).toBe('prepared');
  } finally { store.markCleanShutdown(); store.close(); }
});
