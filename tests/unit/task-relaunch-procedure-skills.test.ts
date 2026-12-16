import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRelaunch, RELAUNCH_PREVIEW_CANCEL_REQUIRED, RELAUNCH_SKILLS_PREVIEW_CANCEL_REQUIRED, type RelaunchApi } from '../../src/renderer/task-relaunch.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { preferenceDefaults } from '../../src/shared/preferences.js';
import { BASELINE_ANALYSIS_TASK_GOAL, type TaskPlanProjection } from '../../src/shared/protocol.js';
import type { TaskProcedureSkill, TaskSkillChoices, TaskSkillsPreview } from '../../src/shared/protocol/skill-library.js';
import { installMiniDom, miniDocument, type MiniElement } from '../support/mini-dom.js';
import { taskPlanFixture } from '../support/task-plan-fixture.js';

// 重新开始… when the 工序 of the new Task names Skills the editor did not choose (Issue #1772, K6), on a minimal DOM. The Book's Skill
// library is empty throughout, so no start carries a choice of its own until the editor makes one on a Skill the plan names. The plan,
// the cancellation and the launch are stand-ins shaped as the service answers; what is asserted is the order of what is sent, and that
// a refusal, an unread plan, a moved source or a closed form cancels and starts nothing.

type Recipe = NonNullable<TaskPlanProjection['relaunch']>;
type Launched = Record<string, unknown> & { skills?: TaskSkillChoices };
type Asked = { launch: { operation: string; input: Launched } };
const BOOK = '00000000-0000-4000-8000-000000000001';
const SOURCE = { ref: '00000000-0000-4000-8000-000000000002', runRecordId: '00000000-0000-4000-8000-000000000003', revision: 'a'.repeat(64) };
const SKILL = '00000000-0000-4000-8000-00000000000d';
const LIMIT = { skills: 4, characters: 8192 };
const SHOWN = { steps: ['读稿'], scope: '全书', units: 1, reference: [], send: '稿件', usage: '用量', startReceipt: 'a'.repeat(64), adaptations: [] };
const HELD = '尚未开始，这项任务也没有取消。请先确认「取消任务」，查看计划后再开始。';
const SKILLS_CANCEL_FIRST = '要先取消这项任务，才能核对本次任务的技能；取消后，这些技能仍可能不能使用。';
const WITHDRAWN = '工序引用的技能《校对》：这个 Skill 已停用。';

/** The plan of a 工序 that names one Skill, 校对, which was stopped: refused until the editor turns it off for this task. */
function planOf(input: Launched, categoryId: string | null): TaskSkillsPreview {
  const excluded = input.skills?.excludedSkillIds.includes(SKILL) === true;
  const named: TaskProcedureSkill = excluded ? { skillId: SKILL, name: '校对', state: 'excluded', updated: false, code: null, message: null }
    : { skillId: SKILL, name: '校对', state: 'unusable', updated: false, code: 'SKILL_WITHDRAWN', message: '这个 Skill 已停用。' };
  return { problem: excluded ? null : { code: 'SKILL_WITHDRAWN', message: WITHDRAWN }, limit: LIMIT, tasks: [{ categoryId, usable: true, selected: [], characters: 0, procedureSkills: [named] }] };
}
const answered = ({ launch }: Asked) => ({ ...SHOWN, skills: planOf(launch.input, launch.operation === 'launchReviewRun' ? 'typos-and-usage' : null) });

function reviewRecipe(): Recipe {
  return { operation: 'launchReviewRun', summary: ['先取消这项未完成的任务，再重新开始。'],
    input: { bookId: BOOK, categoryIds: ['typos-and-usage'], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, seriesId: null, capturedProcedure: null,
      procedureDefinition: null, materialIds: [], relaunchOf: { kind: 'review-run', ref: SOURCE.ref, runRecordId: SOURCE.ref, revision: `0:0:0:${'a'.repeat(64)}`, cancelsFirst: true } },
    cancelsFirst: { operation: 'cancelReviewRun', input: { bookId: BOOK, reviewRunId: SOURCE.ref } } } as unknown as Recipe;
}
function analysisRecipe(carries: boolean, operation: 'launchBaselineAnalysis' | 'launchCustomAnalysis' = 'launchBaselineAnalysis'): Recipe {
  return { operation, summary: ['先取消这项未完成的任务，再重新开始。'],
    input: { bookId: BOOK, ...(operation === 'launchBaselineAnalysis' ? { goal: BASELINE_ANALYSIS_TASK_GOAL } : { dimensionId: 'dimension' }), update: null,
      relaunchOf: { kind: 'baseline-analysis', ...SOURCE, cancelsFirst: true }, ...(carries ? { redoOf: SOURCE.runRecordId } : {}) },
    cancelsFirst: { operation: 'cancelBaselineAnalysisRun', input: { bookId: BOOK, taskIntentId: SOURCE.ref } } } as unknown as Recipe;
}

let uninstall: () => void;
beforeEach(() => { uninstall = installMiniDom(); setTechnicalLayerVisible(false); vi.stubGlobal('window', { setTimeout, clearTimeout }); });
afterEach(() => { setTechnicalLayerVisible(true); vi.unstubAllGlobals(); uninstall(); });

function mount(relaunch: Recipe, previewTaskLaunch: (asked: Asked) => Promise<unknown> = async (asked) => answered(asked)) {
  const review = relaunch.operation === 'launchReviewRun';
  const api = {
    getModelServiceSettings: async () => ({ channels: [], roles: [], routeChoice: { routes: [] } }), getPreferences: async () => ({ values: preferenceDefaults() }),
    // An empty library: the Book offers no Skill of its own.
    skillLibrary: vi.fn(async () => ({ available: true, message: null, skills: [], limit: LIMIT })),
    previewTaskLaunch: vi.fn(previewTaskLaunch),
    inspectTaskPlan: vi.fn(async () => ({ kind: review ? 'review-run' : 'baseline-analysis', state: { key: 'cancelled' }, runControl: null })),
    cancelReviewRun: vi.fn(async (_input: unknown) => ({})), cancelBaselineAnalysisRun: vi.fn(async (_input: unknown) => ({})),
    launchReviewRun: vi.fn(async (_input: Launched) => ({ run: { reviewRunId: 'review-new' } })),
    launchBaselineAnalysis: vi.fn(async (_input: Launched) => ({ taskIntentId: 'task-new', runRecordId: 'run-new' })),
    launchCustomAnalysis: vi.fn(async (_input: Launched) => ({ taskIntentId: 'task-new', runRecordId: 'run-new' })) };
  const calls = { openRun: vi.fn(), onStale: vi.fn(), onRecorded: vi.fn(), setStatus: vi.fn() };
  const plan = { ...taskPlanFixture({ kind: review ? 'review-run' : 'baseline-analysis' }), bookId: BOOK, ref: SOURCE.ref, relaunch,
    steps: [{ id: 'category:typos-and-usage', label: '逐章审读：错别字与规范用语', result: '发现', removable: false, removed: false }] };
  const mounted = mountRelaunch({ api: api as unknown as RelaunchApi, plan, relaunch, title: '重新开始…', interrupted: false, settle: async () => true,
    errorMessage: (error: unknown, fallback: string) => typeof (error as { message?: unknown })?.message === 'string' ? (error as { message: string }).message : fallback,
    errorCode: (error: unknown) => (error as { code?: string }).code ?? null, ...calls });
  const host = miniDocument.createElement('div');
  (host as unknown as HTMLElement).append(...mounted.lead, ...mounted.bar.body, ...mounted.bar.bar); miniDocument.body.append(host);
  const one = (selector: string): MiniElement => { const found = host.querySelector(selector); expect(found, selector).not.toBeNull(); return found!; };
  const cancel = review ? api.cancelReviewRun : api.cancelBaselineAnalysisRun, launch = review ? api.launchReviewRun : relaunch.operation === 'launchCustomAnalysis' ? api.launchCustomAnalysis : api.launchBaselineAnalysis;
  return { mounted, api, calls, host, one, cancel, launch,
    start: (): void => one('[data-task-drawer-control="launch"]').click(),
    refusal: (): string => one('.task-bar-refusal').textContent,
    async ready(): Promise<void> { await vi.waitFor(() => expect(one('[data-task-drawer-control="launch"]').disabled).toBe(false)); },
    /** 本次不用 on the Skill the plan on show names. */
    turnOff(): void { const select = one(`[data-task-procedure-choice="${SKILL}"]`); select.value = 'skip'; select.dispatchEvent({ type: 'change', bubbles: true }); },
  };
}
const idle = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

describe('重新开始… when only the 工序 names a Skill (#1772 K6)', () => {
  for (const [name, recipe] of [['审阅', reviewRecipe], ['分析', () => analysisRecipe(false)]] as const) {
    it(`asks the plan before cancelling a ${name} although the editor chose nothing, and cancels once the editor has turned the Skill off`, async () => {
      const { mounted, api, calls, one, cancel, launch, ready, start, refusal, turnOff } = mount(recipe());
      await ready();
      start();
      await vi.waitFor(() => expect(refusal()).toBe(WITHDRAWN));
      // Nothing the editor chose was sent; the plan was asked all the same, and the Task is as it was.
      expect(Object.keys(api.previewTaskLaunch.mock.calls[0]![0].launch.input)).not.toContain('skills');
      expect([cancel.mock.calls, launch.mock.calls, calls.onStale.mock.calls]).toEqual([[], [], []]);
      // Pressed again: the same answer, still nothing cancelled.
      start();
      await vi.waitFor(() => expect(api.previewTaskLaunch).toHaveBeenCalledTimes(2));
      await vi.waitFor(() => expect(one('[data-task-drawer-control="launch"]').disabled).toBe(false));
      expect([cancel.mock.calls, launch.mock.calls]).toEqual([[], []]);
      // The plan names the Skill and why; the editor turns it off for this task, and only then is the Task cancelled, once.
      await mounted.bar.openPlan();
      expect(one(`[data-task-procedure-skill="${SKILL}"]`).dataset['taskProcedureStanding']).toBe('blocked');
      turnOff();
      start();
      await vi.waitFor(() => expect(calls.openRun).toHaveBeenCalledOnce());
      expect(cancel).toHaveBeenCalledOnce();
      expect(api.previewTaskLaunch.mock.invocationCallOrder.at(-1)!).toBeLessThan(cancel.mock.invocationCallOrder[0]!);
      expect(cancel.mock.invocationCallOrder[0]!).toBeLessThan(launch.mock.invocationCallOrder[0]!);
      expect(launch.mock.calls[0]![0].skills).toEqual({ requestedSkillIds: [], excludedSkillIds: [SKILL] });
      expect(api.previewTaskLaunch.mock.calls.at(-1)![0].launch.input).toEqual(launch.mock.calls[0]![0]);
    });
  }

  it('holds 开始 and 先看计划 alike when the Skills of a carried 分析 can be checked only after the cancellation, then cancels once, on the editor\'s word', async () => {
    const carried = vi.fn(async (asked: Asked) => {
      if (api.cancelBaselineAnalysisRun.mock.calls.length === 0) throw Object.freeze({ code: RELAUNCH_SKILLS_PREVIEW_CANCEL_REQUIRED, message: '先取消这项任务，才能核对工序引用的技能。' });
      return answered(asked);
    });
    const { mounted, api, calls, host, one, ready, start, refusal, turnOff } = mount(analysisRecipe(true), carried);
    await ready();
    start();
    await vi.waitFor(() => expect(refusal()).toBe(HELD));
    expect(one('[data-task-relaunch-cancel-first]').hidden).toBe(false);
    expect(one('[data-task-relaunch-cancel-first] p').textContent).toBe(SKILLS_CANCEL_FIRST);
    expect([api.cancelBaselineAnalysisRun.mock.calls, api.launchBaselineAnalysis.mock.calls]).toEqual([[], []]);
    // 先看计划 is told the same, with the same step and the same warning; it cancels nothing either.
    one('[data-task-relaunch-cancel-first]').hidden = true;
    await mounted.bar.openPlan();
    expect([one('[data-task-relaunch-cancel-first]').hidden, one('[data-task-relaunch-cancel-first] p').textContent]).toEqual([false, SKILLS_CANCEL_FIRST]);
    expect([api.cancelBaselineAnalysisRun.mock.calls, api.launchBaselineAnalysis.mock.calls]).toEqual([[], []]);
    // The editor cancels deliberately: the plan is read, and says the Skill that stands in the way.
    one('[data-task-drawer-control="relaunch-cancel-first"]').click();
    await vi.waitFor(() => expect(one('[data-task-skills-preview]').dataset['taskSkillsPreview']).toBe('problem'));
    expect(api.cancelBaselineAnalysisRun).toHaveBeenCalledExactlyOnceWith({ taskIntentId: SOURCE.ref });
    expect(host.textContent).toContain(WITHDRAWN);
    expect([api.launchBaselineAnalysis.mock.calls, calls.openRun.mock.calls]).toEqual([[], []]);
    turnOff();
    start();
    await vi.waitFor(() => expect(calls.openRun).toHaveBeenCalledOnce());
    expect(api.cancelBaselineAnalysisRun).toHaveBeenCalledOnce();
    expect(api.launchBaselineAnalysis.mock.calls[0]![0]).toMatchObject({ redoOf: SOURCE.runRecordId, skills: { requestedSkillIds: [], excludedSkillIds: [SKILL] } });
  });

  it('cancels and starts a carried 分析 in the recipe\'s own order when nothing was chosen and the service names no Skill (#1680)', async () => {
    const carried = vi.fn(async (_asked: Asked) => {
      if (api.cancelBaselineAnalysisRun.mock.calls.length === 0) throw Object.freeze({ code: RELAUNCH_PREVIEW_CANCEL_REQUIRED, message: '先取消这项任务，才能查看重新开始后的计划。' });
      return SHOWN;
    });
    const { api, calls, one, ready, start } = mount(analysisRecipe(true), carried);
    await ready();
    start();
    await vi.waitFor(() => expect(calls.openRun).toHaveBeenCalledOnce());
    expect(carried).toHaveBeenCalledOnce();
    expect(carried.mock.invocationCallOrder[0]!).toBeLessThan(api.cancelBaselineAnalysisRun.mock.invocationCallOrder[0]!);
    expect(api.cancelBaselineAnalysisRun.mock.invocationCallOrder[0]!).toBeLessThan(api.launchBaselineAnalysis.mock.invocationCallOrder[0]!);
    expect(Object.keys(api.launchBaselineAnalysis.mock.calls[0]![0])).not.toContain('skills');
    expect(one('[data-task-relaunch-cancel-first]').hidden).toBe(true);
  });

  it('cancels and starts nothing when the plan cannot be read, and goes ahead when a second try reads it', async () => {
    let failing = true;
    const { api, calls, cancel, launch, ready, start, refusal } = mount(reviewRecipe(), async () => { if (failing) throw new Error('暂时无法读取计划。'); return SHOWN; });
    await ready();
    start();
    await vi.waitFor(() => expect(refusal()).toBe('暂时无法读取计划。'));
    expect([cancel.mock.calls, launch.mock.calls, calls.onStale.mock.calls]).toEqual([[], [], []]);
    failing = false;
    start();
    await vi.waitFor(() => expect(calls.openRun).toHaveBeenCalledOnce());
    expect(cancel).toHaveBeenCalledOnce();
    expect(api.previewTaskLaunch).toHaveBeenCalledTimes(2);
  });

  it('cancels and starts nothing when the form is closed, or the source moved, while the plan is being asked', async () => {
    let answer!: (shown: unknown) => void;
    const closed = mount(analysisRecipe(false), () => new Promise((resolve) => { answer = resolve; }));
    await closed.ready();
    closed.start();
    await vi.waitFor(() => expect(closed.api.previewTaskLaunch).toHaveBeenCalledOnce());
    closed.mounted.bar.dispose();
    answer(SHOWN);
    await idle();
    expect([closed.cancel.mock.calls, closed.launch.mock.calls, closed.calls.openRun.mock.calls]).toEqual([[], [], []]);

    // Closed while a carried recipe's refusal is on its way: the recipe's own order is not taken either.
    let refuse!: (error: unknown) => void;
    const carried = mount(analysisRecipe(true), () => new Promise((_resolve, reject) => { refuse = reject; }));
    await carried.ready();
    carried.start();
    await vi.waitFor(() => expect(carried.api.previewTaskLaunch).toHaveBeenCalledOnce());
    carried.mounted.bar.dispose();
    refuse(Object.freeze({ code: RELAUNCH_PREVIEW_CANCEL_REQUIRED, message: '先取消这项任务，才能查看重新开始后的计划。' }));
    await idle();
    expect([carried.cancel.mock.calls, carried.launch.mock.calls, carried.calls.openRun.mock.calls]).toEqual([[], [], []]);

    const moved = mount(reviewRecipe(), async () => { throw Object.freeze({ code: 'TASK_RELAUNCH_STALE', message: '这项任务已经变化，请重新打开任务后再开始。' }); });
    await moved.ready();
    moved.start();
    await vi.waitFor(() => expect(moved.calls.onStale).toHaveBeenCalledWith('这项任务已经变化，请重新打开任务后再开始。'));
    expect([moved.cancel.mock.calls, moved.launch.mock.calls]).toEqual([[], []]);
  });

  it('asks nothing more of a relaunch of another kind, which takes no Skills', async () => {
    const { api, calls, cancel, launch, host, ready, start } = mount(analysisRecipe(false, 'launchCustomAnalysis'));
    await ready();
    expect(host.querySelector('[data-task-skills]')).toBeNull();
    start();
    await vi.waitFor(() => expect(calls.openRun).toHaveBeenCalledOnce());
    expect(api.previewTaskLaunch).not.toHaveBeenCalled();
    expect(cancel.mock.invocationCallOrder[0]!).toBeLessThan(launch.mock.invocationCallOrder[0]!);
  });
});
