import { describe, expect, it, vi } from 'vitest';
import { setTechnicalLayerVisible, technicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { startPlanOf, workbenchCommands } from '../../src/renderer/workbench/adapters.js';
import { chapterNumber, coverageOf, explainFeedback, isFullReview, judgedMarks, leadOf, rebasedBrief } from '../../src/renderer/workbench/facts.js';
import { briefOf, FIELDS, judgmentOf, ledgerOf, manuscript, READY, RECEIPT, runOf, workspaceOf } from '../support/review-workbench.js';

const lead = (input: Partial<Parameters<typeof leadOf>[0]>) => leadOf({ workspace: workspaceOf(), full: null, ledger: null, plan: READY, canDeliver: true, ...input })?.action ?? null;

describe('what the workbench concludes from its records (#1886)', () => {
  it.each([['第十二章 雨', 12], ['第一百零三回', 103], ['第２章', 2], ['第二〇章', 20], ['楔子', null], ['第三部', null]])('reads %s as %s', (title, number) => { expect(chapterNumber(title)).toBe(number); });

  it('gives one action for each state of this manuscript, and delivery only for a complete ledger of the current text', () => {
    const partial = { reviewRunId: 'r', state: 'settled', categoryLabels: ['错别字与规范用语'] } as never;
    expect(lead({ workspace: null })).toBeNull();
    expect(lead({})).toBe('full-review');
    expect(lead({ plan: { state: 'blocked', problems: [{ message: '缺章', blockId: null }] } })).toBe('check-import');
    expect(lead({ workspace: workspaceOf({ runs: [partial] }) })).toBe('complete-review');
    expect(lead({ full: runOf(), workspace: workspaceOf({ manuscript: { ...manuscript(2), totalBlocks: 40 } }) })).toBe('complete-review');
    expect(lead({ full: runOf({ state: 'running' }) })).toBe('view-progress');
    expect(lead({ full: runOf() })).toBe('view-gaps');
    expect(lead({ full: runOf(), ledger: ledgerOf([]) })).toBe('prepare-delivery');
    expect(lead({ full: runOf(), ledger: ledgerOf([]), canDeliver: false })).toBe('view-progress');
    expect(lead({ full: runOf(), ledger: ledgerOf([], { delivery: { deliverable: false, blockers: ['缺'], disclosures: [] } }) })).toBe('view-gaps');
    expect(lead({ full: runOf(), ledger: ledgerOf([], { freshness: { state: 'manuscript-changed', changedBlocks: 1, label: '' } }) })).toBe('view-gaps');
  });

  it('never takes a chapter review, a missing check or finished scans for a read-through', () => {
    expect(isFullReview(runOf())).toBe(true);
    expect(isFullReview(runOf({ scope: { kind: 'chapters', label: '选章', selectedRange: null, selection: null } }))).toBe(false);
    expect(isFullReview(runOf({ categories: runOf().categories.slice(1) }))).toBe(false);
    const view = coverageOf(runOf(), null, { ...READY, categoryIds: runOf().categories.map((category) => category.categoryId) });
    expect([view.complete, view.gaps.map((gap) => [gap.key, gap.resume])]).toEqual([false, [['read-through', 'unavailable']]]);
  });

  it('distinguishes selected passages, old text and unfinished checks even when a run has ended', () => {
    const one = runOf().categories.slice(0, 1);
    const line = (run: ReturnType<typeof runOf>) => leadOf({ workspace: workspaceOf({ run }), full: null, ledger: null, plan: READY, canDeliver: true })!.line;
    expect(line(runOf({ categories: one, scope: { ...runOf().scope, kind: 'chapters' } }))).toContain('已查局部');
    expect(line(runOf({ categories: one, manuscript: manuscript(2) }))).toContain('旧稿');
    expect(line(runOf({ categories: [{ ...one[0]!, state: 'interrupted' }] }))).toContain('未查完');
    expect(lead({ full: runOf(), ledger: ledgerOf([], { complete: false }) })).toBe('view-gaps');
  });

  it('explains the unfinished check before and after the ledger arrives without rewriting the chapter or the remedy', () => {
    const previous = technicalLayerVisible;
    const reason = '按你的回答，这个阅读范围不重试，记为缺口';
    const run = runOf({ state: 'partial' }, { 'factual-review': { state: 'interrupted', detail: reason },
      'plot-consistency': { plan: { unreviewed: 2 } }, 'typos-and-usage': { state: 'running', progress: { unitsSettled: 1, unitsTotal: 3 } } });
    const checks = ledgerOf([]).checks.map((check) => check.checkId === 'factual-review' ? { ...check, state: 'unfinished' as const, reason } : check);
    const ledger = ledgerOf([], { complete: false, checks, gaps: [{ checkId: 'factual-review', checkLabel: '事实核查', startPosition: 1, endPosition: 3,
      chapterTitles: ['第一章 缺口'], state: 'unfinished', reason, resume: 'supplement-run', resumeLabel: '原审阅的这一部分已结束；需对同一稿次补审' }] });
    try {
      for (const technical of [false, true]) {
        setTechnicalLayerVisible(technical);
        const detail = technical ? reason : '按你的回答，这一部分不重试，留作未完成的部分';
        const before = coverageOf(run, null), after = coverageOf(run, ledger);
        expect(before.scans.find((row) => row.checkId === 'typos-and-usage')!.detail).toBe(technical ? '已完成 1/3 段' : '已完成 1/3 个部分');
        expect(before.scans.find((row) => row.checkId === 'plot-consistency')!.detail).toBe(technical ? '还有 2 段没有读' : '还有 2 个部分没有读');
        for (const view of [before, after]) {
          expect(view.scans.find((row) => row.checkId === 'factual-review')!.detail).toBe(detail);
          expect(view.complete).toBe(false);
        }
        expect(after.gaps[0]).toMatchObject({ detail, chapters: ['第一章 缺口'], resume: 'supplement-run', resumeLabel: ledger.gaps[0]!.resumeLabel });
      }
    } finally { setTechnicalLayerVisible(previous); }
  });

  it('passes the service’s whole-review gate on, with the place of each problem and what a check lacks', () => {
    const open = workspaceOf(), launch = { procedureDefinition: READY.procedure, categoryIds: READY.categoryIds, scope: READY.scope, localCheck: READY.localCheck };
    expect(startPlanOf({ state: 'blocked', manuscript: RECEIPT, issues: [{ code: 'chapter-empty', detail: '「第三章」没有正文', blockId: 'c3' }] }, open)).toEqual({ state: 'blocked', problems: [{ message: '「第三章」没有正文', blockId: 'c3' }] });
    expect(startPlanOf({ state: 'needs-confirmation', manuscript: RECEIPT, issues: [{ code: 'no-chapter-headings', detail: '没有识别到章名。', blockId: null }] }, open)).toEqual({ state: 'needs-confirmation', message: '没有识别到章名。', manuscript: RECEIPT });
    const refused = { ...open, categories: open.categories.map((entry) => entry.categoryId === 'plot-consistency' ? { ...entry, available: false, unavailableReason: '模型还没有设置' } : entry) };
    const ready = startPlanOf({ state: 'ready', launch, offline: { categoryIds: ['local-text-check'], scope: READY.scope, localCheck: READY.localCheck } }, refused);
    expect(ready).toMatchObject({ state: 'ready', readThrough: true, checks: { length: 6 } });
    expect(ready.state === 'ready' && ready.checks.filter((check) => check.unavailable !== null)).toEqual([{ checkId: 'plot-consistency', label: expect.any(String), unavailable: '模型还没有设置' }]);
  });

  it('takes a judgement and the read-through’s own card for it as one item, and leaves a cited finding of another check alone', () => {
    const member = (memberId: string, checkId: string) => ({ memberId, checkId, decision: null, handling: { status: 'pending', detail: '' }, sources: [{ reviewRunId: 'run-1', findingId: memberId, ordinal: 1, markId: `mark-${memberId}` }] }) as never;
    const decision = { choice: 'accept' as const, note: null, revision: 2, recordedAt: '', previous: null };
    const ledger = ledgerOf([judgmentOf('j1', { memberIds: ['own', 'cited'], decision })], { members: [member('own', 'read-through'), member('cited', 'typos-and-usage')] });
    expect([...judgedMarks(ledger)]).toEqual([['mark-own', 'j1']]);
    expect(coverageOf(runOf(), ledger).handled).toEqual({ done: 1, total: 2 });
  });

  it('keeps only what the editor changed when the Book’s brief was saved elsewhere meanwhile', () => {
    const before = { ...FIELDS, genre: '散文', stage: 'proof' as const }, saved = { ...before, protectedStyle: '保留有意断句', period: { background: '民国', scale: null } };
    const edited = { ...before, genre: '长篇小说', period: { background: null, scale: 'original' as const } };
    expect(rebasedBrief(before, saved, edited)).toEqual({ genre: '长篇小说', protectedStyle: '保留有意断句', period: { background: '民国', scale: 'original' }, stage: 'proof', people: [] });
  });

  it('explains feedback by a recorded fact, and says so when no record explains it', () => {
    const fact = (change: Parameters<typeof judgmentOf>[1], brief = FIELDS) => explainFeedback(judgmentOf('j', change), ledgerOf([]), brief);
    expect(fact({ primaryAnchors: [] }).step).toBe('decide');
    expect(fact({}, { ...FIELDS, protectedStyle: '保留有意断句' })).toEqual({ fact: '简报写明要保留：保留有意断句', step: 'keep-here' });
    expect(fact({ premises: null }).fact).toContain('未记录依据');
    expect(fact({}).fact).toContain('没有记录能解释');
  });
});

describe('the workbench over the window’s one API', () => {
  const launch = { procedureDefinition: READY.procedure, categoryIds: READY.categoryIds, scope: READY.scope, localCheck: READY.localCheck, confirmedWithoutChapters: 'c'.repeat(64) };
  const whole = () => ({ inspectReviewWorkspace: vi.fn(async () => workspaceOf()), procedureLibrary: vi.fn(async () => ({ procedures: [], completedRuns: [] })), previewTaskLaunch: vi.fn(async (_input: unknown) => ({}) as never), launchReviewRun: vi.fn(async () => workspaceOf()), continueReviewRun: vi.fn(),
    offerComprehensiveReview: vi.fn(async () => ({ state: 'ready' as const, launch, offline: { categoryIds: ['local-text-check'], scope: READY.scope, localCheck: READY.localCheck } })), inspectReviewLedger: vi.fn(async () => ({ ledger: ledgerOf([]), history: [] })),
    syncReviewLedger: vi.fn(async () => ({ ledgerId: 'ledger-1', revision: 1, outcome: 'unchanged' as const })), decideReviewLedger: vi.fn(async () => ({ ledgerId: 'ledger-1', revision: 2, outcome: 'recorded' as const })),
    inspectBookBrief: vi.fn(async () => ({ brief: { ...briefOf(2), bookId: 'book-a', recordedAt: null }, run: null })), updateBookBrief: vi.fn() });

  it('plans and starts the offered version without choosing it for the Book, and carries the brief the editor read', async () => {
    const api = whole(), commands = workbenchCommands(api, 'book-a'), plan = await commands.readPlan(workspaceOf(), 'c'.repeat(64));
    expect(api.offerComprehensiveReview).toHaveBeenCalledWith({ bookId: 'book-a', localCheck: expect.objectContaining({ punctuation: 'chinese-prose' }), confirmedWithoutChapters: 'c'.repeat(64) });
    if (plan.state !== 'ready') throw new Error('the offer was ready');
    const request = { plan, brief: { expectedVersion: 2, onlyThisRun: { genre: '散文' } }, maxTotalTokens: 50_000, executionConfig: {}, rememberedChoice: false, waitForNetwork: true };
    await commands.previewStart(request);
    await commands.start({ ...request, previewed: RECEIPT }, 'command-1');
    // The confirmation goes with the plan and with the start, the receipt with the start alone.
    expect(api.previewTaskLaunch).toHaveBeenCalledExactlyOnceWith({ launch: { operation: 'launchReviewRun', input: expect.objectContaining({ confirmedWithoutChapters: 'c'.repeat(64) }) } });
    expect(JSON.stringify(api.previewTaskLaunch.mock.calls)).not.toContain(RECEIPT);
    expect(api.procedureLibrary).not.toHaveBeenCalled();
    expect(api.launchReviewRun).toHaveBeenCalledExactlyOnceWith({ procedureDefinition: READY.procedure, categoryIds: READY.categoryIds, scope: READY.scope, localCheck: READY.localCheck, confirmedWithoutChapters: 'c'.repeat(64), previewed: RECEIPT, brief: request.brief, startWhen: 'when-online',
      planEdits: { removedSteps: [], disallowedAdaptations: [], runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 50_000 } }, executionConfig: {}, rememberedChoice: false, clientCommandId: 'command-1' });
    const reviewModelTiers = { high: { modelConnectionId: 'one', modelId: 'model', reasoningEffort: 'off' } };
    await commands.previewStart({ ...request, reviewModelTiers });
    await commands.start({ ...request, reviewModelTiers, previewed: RECEIPT }, 'command-2');
    expect(api.previewTaskLaunch).toHaveBeenLastCalledWith({ launch: { operation: 'launchReviewRun', input: expect.objectContaining({ reviewModelTiers }) } });
    expect(api.launchReviewRun).toHaveBeenLastCalledWith(expect.objectContaining({ reviewModelTiers, previewed: RECEIPT }));
  });

  it('still reads a ledger that cannot be written, and never one of another revision', async () => {
    const api = whole(), commands = workbenchCommands(api, 'book-a');
    api.syncReviewLedger.mockRejectedValue(new Error('稿件已改动'));
    expect(await commands.ledger!.read({ revisionId: 'revision-1', reviewRunId: 'run-1' })).toMatchObject({ key: { ledgerId: 'ledger-1' }, syncPending: true });
    expect(await commands.ledger!.read({ revisionId: 'revision-1', reviewRunId: 'other' })).toBeNull();
    expect(api.inspectReviewLedger).toHaveBeenCalledWith({ bookId: 'book-a', reviewRunId: 'run-1', revision: null });
    expect(await commands.ledger!.read({ revisionId: 'revision-2', reviewRunId: 'run-1' })).toBeNull();
    const input = { ledgerId: 'ledger-1', expectedRevision: 1, clientCommandId: 'c', subject: { kind: 'judgment' as const, id: 'j' }, choice: 'keep-here' as const, note: null };
    await commands.ledger!.decide(input);
    expect(api.decideReviewLedger).toHaveBeenCalledExactlyOnceWith({ ...input, bookId: 'book-a' });
  });
});
