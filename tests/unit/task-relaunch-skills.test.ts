import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRelaunch, RELAUNCH_PREVIEW_CANCEL_REQUIRED, type RelaunchApi } from '../../src/renderer/task-relaunch.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import type { LaunchBinding } from '../../src/service/analysis/baseline-analysis-types.js';
import { previewTaskSkills } from '../../src/service/analysis/task-skills.js';
import { preferenceDefaults } from '../../src/shared/preferences.js';
import { BASELINE_ANALYSIS_KIND, BASELINE_ANALYSIS_TASK_GOAL, reviewCategoryKindId, type TaskPlanProjection } from '../../src/shared/protocol.js';
import type { GitHubSkillInstalledItem, SkillUseMode, TaskSkillChoices } from '../../src/shared/protocol/skill-library.js';
import type { RepositoryFiles } from '../support/fake-github.js';
import { installMiniDom, miniDocument, type MiniElement } from '../support/mini-dom.js';
import { openSkillLibraryBridge, type SkillLibraryBridge } from '../support/skill-library-bridge.js';
import { taskPlanFixture } from '../support/task-plan-fixture.js';

// 重新开始… with the Skills of one task (Issue #1772, K6), on a minimal DOM. The Skills, their opt-ins and what a choice comes to under a
// plan are the shipped library and `previewTaskSkills` over real records, reached through the K4c bridge; only GitHub (a synthetic
// repository in memory), the launch, its cancellation and the rest of the plan are stand-ins. What is asserted is what the editor sees
// and exactly what the plan preview and the start are sent.

type Recipe = NonNullable<TaskPlanProjection['relaunch']>;
type Launched = Record<string, unknown> & { skills?: TaskSkillChoices; startWhen?: string; categoryIds?: string[] };
const skill = (name: string, description: string, body: string): string => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
const FILES: RepositoryFiles = {
  'checks/proofread/SKILL.md': skill('proofread', 'Proofread a manuscript for typos.', '先读 [体例](style.md)。'), 'checks/proofread/style.md': '体例一',
  'checks/citations/SKILL.md': skill('citations', 'Check academic citations.', '逐条核对。'),
};
const SOURCE = { ref: '00000000-0000-4000-8000-000000000002', runRecordId: '00000000-0000-4000-8000-000000000003', revision: 'a'.repeat(64) };
const SHOWN = { steps: ['读稿'], scope: '全书', units: 1, reference: [], send: '稿件', usage: '用量', startReceipt: 'a'.repeat(64), adaptations: [] };
const CANCEL_FIRST = '先取消这项未完成的任务，再重新开始。';

let bridge: SkillLibraryBridge;
beforeEach(async () => {
  // What this test opened is what it closes: a bridge that could not be opened leaves the one before it alone.
  const opened = await openSkillLibraryBridge(FILES);
  bridge = opened;
  const uninstall = installMiniDom(); setTechnicalLayerVisible(false); vi.stubGlobal('window', { setTimeout, clearTimeout });
  return () => { setTechnicalLayerVisible(true); vi.unstubAllGlobals(); uninstall(); opened.close(); };
});

/** One Skill installed and, with a mode, enabled for every Book: as an earlier session left the library. */
async function kept(directory: string, mode: SkillUseMode): Promise<GitHubSkillInstalledItem> {
  const found = await bridge.skillLibrary<'github-find'>({ action: 'github-find', workId: randomUUID(), text: 'https://github.com/Synthetic/Skills' });
  if (found.status !== 'found') throw Error(found.status);
  const shown = await bridge.skillLibrary<'github-preview'>({ action: 'github-preview', workId: randomUUID(), findId: found.findId, directories: [directory] });
  if (shown.status !== 'previewed') throw Error(shown.status);
  const { previewId, reviewDigest, compatibility } = shown.previews[0]!;
  const use = { mode, scope: { kind: 'all-books' as const }, acceptedOmissions: compatibility.omissions.map(({ message }) => message) };
  const result = await bridge.skillLibrary<'github-install'>({ action: 'github-install', workId: randomUUID(), items: [{ previewId, reviewDigest, use }] });
  if (result.status !== 'installed') throw Error(result.status);
  return result.items[0]!;
}

function reviewRecipe(cancelsFirst: boolean): Recipe {
  return { operation: 'launchReviewRun', summary: cancelsFirst ? [CANCEL_FIRST] : ['按原来的要求重新开始一项新任务。'],
    input: { bookId: bridge.bookId, categoryIds: ['typos-and-usage'], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, seriesId: null, capturedProcedure: null,
      procedureDefinition: null, materialIds: [], relaunchOf: { kind: 'review-run', ref: SOURCE.ref, runRecordId: SOURCE.ref, revision: `0:0:0:${'a'.repeat(64)}`, cancelsFirst } },
    cancelsFirst: cancelsFirst ? { operation: 'cancelReviewRun', input: { bookId: bridge.bookId, reviewRunId: SOURCE.ref } } : null } as unknown as Recipe;
}
/** A 分析 the editor paused; `carries` keeps its finished work, and such a recipe is previewed only after its cancellation. */
function analysisRecipe(carries: boolean, operation: 'launchBaselineAnalysis' | 'launchCustomAnalysis' = 'launchBaselineAnalysis'): Recipe {
  return { operation, summary: [CANCEL_FIRST],
    input: { bookId: bridge.bookId, ...(operation === 'launchBaselineAnalysis' ? { goal: BASELINE_ANALYSIS_TASK_GOAL } : { dimensionId: 'dimension' }), update: null,
      relaunchOf: { kind: 'baseline-analysis', ...SOURCE, cancelsFirst: true }, ...(carries ? { redoOf: SOURCE.runRecordId } : {}) },
    cancelsFirst: { operation: 'cancelBaselineAnalysisRun', input: { bookId: bridge.bookId, taskIntentId: SOURCE.ref } } } as unknown as Recipe;
}

/** The service's own answer for the Skills of one planned launch, over the real records. */
function skillsUnder(operation: string, input: Launched) {
  const parts = operation === 'launchReviewRun'
    ? input.categoryIds!.map((categoryId) => ({ categoryId, kind: reviewCategoryKindId(categoryId), goal: '检查错别字与规范用语', envelope: { dispatchAllowed: true }, background: false }))
    : [{ categoryId: null, kind: BASELINE_ANALYSIS_KIND, goal: BASELINE_ANALYSIS_TASK_GOAL, envelope: { dispatchAllowed: true }, background: input.startWhen === 'idle' }];
  return JSON.parse(JSON.stringify(previewTaskSkills(bridge.db, bridge.bookId, parts, bridge.launch, input.skills!))) as unknown;
}

function mount(relaunch: Recipe, overrides: Record<string, unknown> = {}, settle: () => Promise<boolean> = async () => true) {
  const review = relaunch.operation === 'launchReviewRun';
  const api = {
    getModelServiceSettings: async () => ({ channels: [], roles: [], routeChoice: { routes: [] } }), getPreferences: async () => ({ values: preferenceDefaults() }), skillLibrary: bridge.skillLibrary,
    previewTaskLaunch: vi.fn(async ({ launch }: { launch: { operation: string; input: Launched } }) => ({ ...SHOWN, ...(launch.input.skills === undefined ? {} : { skills: skillsUnder(launch.operation, launch.input) }) })),
    inspectTaskPlan: vi.fn(async () => ({ kind: review ? 'review-run' : 'baseline-analysis', state: { key: 'cancelled' }, runControl: null })),
    cancelReviewRun: vi.fn(async (_input: unknown) => ({})), cancelBaselineAnalysisRun: vi.fn(async (_input: unknown) => ({})),
    launchReviewRun: vi.fn(async (_input: Launched) => ({ run: { reviewRunId: 'review-new' } })),
    launchBaselineAnalysis: vi.fn(async (_input: Launched) => ({ taskIntentId: 'task-new', runRecordId: 'run-new' })),
    launchCustomAnalysis: vi.fn(async (_input: Launched) => ({ taskIntentId: 'task-new', runRecordId: 'run-new' })), ...overrides };
  const calls = { openRun: vi.fn(), onStale: vi.fn(), onRecorded: vi.fn(), setStatus: vi.fn() };
  const plan = { ...taskPlanFixture({ kind: review ? 'review-run' : 'baseline-analysis' }), bookId: bridge.bookId, ref: SOURCE.ref, relaunch,
    steps: [{ id: 'category:typos-and-usage', label: '逐章审读：错别字与规范用语', result: '错别字与规范用语的发现（稿件上的标记）', removable: false, removed: false }] };
  const mounted = mountRelaunch({ api: api as unknown as RelaunchApi, plan, relaunch, title: '重新开始…', interrupted: false, settle,
    errorMessage: (error: unknown, fallback: string) => typeof (error as { message?: unknown })?.message === 'string' ? (error as { message: string }).message : fallback,
    errorCode: (error: unknown) => (error as { code?: string }).code ?? null, ...calls });
  const host = miniDocument.createElement('div');
  (host as unknown as HTMLElement).append(...mounted.lead, ...mounted.bar.body, ...mounted.bar.bar); miniDocument.body.append(host);
  const one = (selector: string): MiniElement => { const found = host.querySelector(selector); expect(found, selector).not.toBeNull(); return found!; };
  return { mounted, api, calls, host, one,
    start: (): void => one('[data-task-drawer-control="launch"]').click(),
    refusal: (): string => one('.task-bar-refusal').textContent,
    /** The form has read the Book's Skills and may start. */
    async ready(state = 'ready'): Promise<void> {
      await vi.waitFor(() => { expect(one('[data-task-skills]').dataset['taskSkills']).toBe(state); expect(one('[data-task-drawer-control="launch"]').disabled).toBe(false); });
    },
    choose(selector: string, value: string): void { const field = one(selector); field.value = value; field.dispatchEvent({ type: 'change', bubbles: true }); },
  };
}
const choice = (skillId: string): string => `[data-task-skill-choice="${skillId}"]`;
const HELD = '尚未开始，这项任务也没有取消。请先确认「取消任务」，查看计划后再开始。';
const SKILLS_CANCEL_FIRST = '要先取消这项任务，才能核对本次任务的技能；取消后，这些技能仍可能不能使用。';
/** The service's rule for a recipe that carries finished work (#1680): no plan while the source still runs, the real one afterwards. */
function carriedPreview(cancel: () => { mock: { calls: unknown[] } }) {
  return vi.fn(async ({ launch }: { launch: { operation: string; input: Launched } }) => {
    if (cancel().mock.calls.length === 0) throw Object.freeze({ code: RELAUNCH_PREVIEW_CANCEL_REQUIRED, message: '先取消这项任务，才能查看重新开始后的计划。' });
    return { ...SHOWN, ...(launch.input.skills === undefined ? {} : { skills: skillsUnder(launch.operation, launch.input) }) };
  });
}

describe('重新开始… with the Skills of one task (#1772 K6)', () => {
  it('offers what this Book has enabled now on a 审阅 relaunch, and sends the plan and the start the same choice', async () => {
    const manual = await kept('checks/proofread', 'manual');
    const automatic = await kept('checks/citations', 'automatic');
    const { mounted, api, calls, one, ready, choose, start } = mount(reviewRecipe(false));
    await ready();
    choose(choice(manual.skillId), 'use'); choose(choice(automatic.skillId), 'skip');
    const reference = one('[data-task-skill-reference="style.md"]');
    reference.checked = true; reference.dispatchEvent({ type: 'change', bubbles: true });
    await mounted.bar.openPlan();
    const previewed = api.previewTaskLaunch.mock.calls[0]![0].launch;
    expect(previewed.input.skills).toEqual({ requestedSkillIds: [manual.skillId], excludedSkillIds: [automatic.skillId], references: [{ skillId: manual.skillId, path: 'style.md' }] });
    // The plan says what the choice comes to, by the category's own name, in the plan and beside the choice.
    expect(one('.task-launch-skills').textContent).toMatch(/^技能：错别字与规范用语：proofread（你指定），含参考文件 style\.md，共 \d+ 字。$/u);
    expect(one('[data-task-skills-preview]').dataset['taskSkillsPreview']).toBe('ready');
    start();
    await vi.waitFor(() => expect(calls.openRun).toHaveBeenCalledWith(bridge.bookId, 'review-run', 'review-new', undefined));
    const launched = api.launchReviewRun.mock.calls[0]![0];
    expect(launched).toEqual({ ...previewed.input, previewed: 'a'.repeat(64) });
    expect(launched).toMatchObject({ categoryIds: ['typos-and-usage'], relaunchOf: (reviewRecipe(false).input as { relaunchOf: unknown }).relaunchOf });
    expect(launched).not.toHaveProperty('bookId');
  });

  it('starts 全面审阅 again only from the plan on show, and cancels nothing for a start the service would refuse', async () => {
    const base = reviewRecipe(true) as unknown as { input: object }, recipe = { ...base, input: { ...base.input, procedureDefinition: { procedureId: 'ai7-procedure/comprehensive-review', version: 1, digest: 'd'.repeat(64) }, confirmedWithoutChapters: 'c'.repeat(64) } } as unknown as Recipe;
    let startReceipt = 'a'.repeat(64);
    const { mounted, api, calls, ready, refusal, start } = mount(recipe, { previewTaskLaunch: vi.fn(async (_input: unknown) => ({ ...SHOWN, startReceipt })) });
    await ready('none');
    start();
    await vi.waitFor(() => expect(refusal()).toContain('请先展开计划'));
    await mounted.bar.openPlan();
    startReceipt = 'b'.repeat(64);
    start();
    await vi.waitFor(() => expect(refusal()).toContain('请更新计划再开始'));
    expect([api.cancelReviewRun.mock.calls, api.launchReviewRun.mock.calls]).toEqual([[], []]);
    await mounted.bar.openPlan();
    start();
    await vi.waitFor(() => expect(calls.openRun).toHaveBeenCalledOnce());
    expect([api.cancelReviewRun.mock.calls.length, api.launchReviewRun.mock.calls.length]).toEqual([1, 1]);
    expect(api.launchReviewRun.mock.calls[0]![0]).toMatchObject({ previewed: 'b'.repeat(64), confirmedWithoutChapters: 'c'.repeat(64) });
  });

  it('sends nothing about Skills where there is nothing to choose, and offers no choice on a relaunch of another kind', async () => {
    const none = mount(reviewRecipe(false));
    await none.ready('none');
    none.start();
    await vi.waitFor(() => expect(none.calls.openRun).toHaveBeenCalledOnce());
    expect(Object.keys(none.api.launchReviewRun.mock.calls[0]![0])).not.toContain('skills');

    // A task that cannot take Skills now says the service's own sentence, and its relaunch goes as it did before Skills existed.
    await kept('checks/citations', 'automatic');
    bridge.launch = { live: null, operationalScope: 'ordinary-production', policy: { operationalScope: 'ordinary-production', providerProcessing: { bindingState: 'setup-required' } } } as unknown as LaunchBinding;
    const refused = mount(analysisRecipe(false));
    await refused.ready('unavailable');
    expect(refused.one('[data-task-skills-message]').textContent).toContain('还没有配置模型服务');
    refused.start();
    await vi.waitFor(() => expect(refused.calls.openRun).toHaveBeenCalledOnce());
    expect(Object.keys(refused.api.launchBaselineAnalysis.mock.calls[0]![0])).not.toContain('skills');
    expect(refused.api.cancelBaselineAnalysisRun).toHaveBeenCalledOnce();
    // The plan is asked once before that cancellation all the same: the 工序 of the new Task may name Skills the editor did not choose.
    expect(refused.api.previewTaskLaunch).toHaveBeenCalledOnce();
    expect(refused.api.previewTaskLaunch.mock.invocationCallOrder[0]!).toBeLessThan(refused.api.cancelBaselineAnalysisRun.mock.invocationCallOrder[0]!);

    const other = mount(analysisRecipe(false, 'launchCustomAnalysis'));
    await vi.waitFor(() => expect(other.one('[data-task-drawer-control="launch"]').disabled).toBe(false));
    expect(other.host.querySelector('[data-task-skills]')).toBeNull();
  });

  it('takes the plan off the screen when a choice changes, drops the late answer for the earlier choice, and starts with the current one', async () => {
    const automatic = await kept('checks/citations', 'automatic');
    let answer!: (shown: unknown) => void;
    const previewTaskLaunch = vi.fn().mockResolvedValueOnce({ ...SHOWN, skills: { problem: null, tasks: [], limit: { skills: 4, characters: 8192 } } })
      .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const { mounted, api, calls, host, one, ready, choose, start } = mount(reviewRecipe(false), { previewTaskLaunch });
    await ready();
    await mounted.bar.openPlan();
    expect(host.textContent).toContain('处理范围：全书');
    const firstCommand = (previewTaskLaunch.mock.calls[0]![0] as { launch: { input: Launched } }).launch.input['clientCommandId'];
    choose(choice(automatic.skillId), 'skip');
    expect(one('.task-launch-preview-stale').textContent).toBe('选项已变化，请更新计划。');
    expect(host.textContent).not.toContain('处理范围：全书');
    // Asked under 本次不用, answered only after the editor chose again: that plan is not shown.
    const pending = mounted.bar.openPlan();
    await vi.waitFor(() => expect(previewTaskLaunch).toHaveBeenCalledTimes(2));
    choose(choice(automatic.skillId), '');
    answer({ ...SHOWN, scope: '较早的选择', skills: { problem: { code: 'SKILL_CONFLICT', message: '较早的问题' }, tasks: [], limit: { skills: 4, characters: 8192 } } });
    await pending;
    expect(host.textContent).not.toContain('较早的');
    expect(host.querySelector('[data-task-skills-preview]')).toBeNull();
    choose(choice(automatic.skillId), 'skip');
    start();
    await vi.waitFor(() => expect(calls.openRun).toHaveBeenCalledOnce());
    const launched = api.launchReviewRun.mock.calls[0]![0];
    expect(launched.skills).toEqual({ requestedSkillIds: [], excludedSkillIds: [automatic.skillId] });
    expect(launched['clientCommandId']).not.toBe(firstCommand);
  });

  it('does not cancel the stopped Task for a Skill that was stopped meanwhile, and starts once the choice can proceed', async () => {
    const manual = await kept('checks/proofread', 'manual');
    const { api, calls, ready, choose, start, refusal } = mount(reviewRecipe(true));
    await ready();
    choose(choice(manual.skillId), 'use');
    // Stopped in the library after this form read it: the form still lists it, and the service no longer admits it.
    await bridge.skillLibrary<'withdraw'>({ action: 'withdraw', skillId: manual.skillId });
    start();
    await vi.waitFor(() => expect(refusal()).toBe('这个 Skill 已停用。'));
    expect(api.previewTaskLaunch.mock.calls[0]![0].launch.input.skills).toEqual({ requestedSkillIds: [manual.skillId], excludedSkillIds: [] });
    expect(api.cancelReviewRun).not.toHaveBeenCalled();
    expect(api.launchReviewRun).not.toHaveBeenCalled();
    expect(calls.onStale).not.toHaveBeenCalled();
    // The editor takes the choice back; the same form asks again, then cancels first and starts.
    choose(choice(manual.skillId), '');
    start();
    await vi.waitFor(() => expect(calls.openRun).toHaveBeenCalledOnce());
    expect(api.cancelReviewRun).toHaveBeenCalledExactlyOnceWith({ reviewRunId: SOURCE.ref });
    expect(api.previewTaskLaunch.mock.invocationCallOrder[1]!).toBeLessThan(api.cancelReviewRun.mock.invocationCallOrder[0]!);
    expect(api.cancelReviewRun.mock.invocationCallOrder[0]!).toBeLessThan(api.launchReviewRun.mock.invocationCallOrder[0]!);
    expect(api.launchReviewRun.mock.calls[0]![0].skills).toEqual({ requestedSkillIds: [], excludedSkillIds: [] });
  });

  it('asks the plan before cancelling for a 分析 relaunch, and says the service\'s reason for a start that cannot take the Skill', async () => {
    const manual = await kept('checks/proofread', 'manual');
    const { api, calls, ready, choose, start, refusal } = mount(analysisRecipe(false));
    await ready();
    choose(choice(manual.skillId), 'use');
    // 空闲时处理 runs in the background, where no Skill is used: naming one there is refused before anything is cancelled.
    choose('[data-task-start-when]', 'idle');
    start();
    await vi.waitFor(() => expect(refusal()).toBe('本次任务不能使用技能。'));
    expect(api.cancelBaselineAnalysisRun).not.toHaveBeenCalled();
    expect(api.launchBaselineAnalysis).not.toHaveBeenCalled();
    choose('[data-task-start-when]', 'now');
    start();
    await vi.waitFor(() => expect(calls.openRun).toHaveBeenCalledWith(bridge.bookId, 'baseline-analysis', 'task-new', undefined));
    expect(api.cancelBaselineAnalysisRun).toHaveBeenCalledExactlyOnceWith({ taskIntentId: SOURCE.ref });
    const launched = api.launchBaselineAnalysis.mock.calls[0]![0];
    expect(launched).toMatchObject({ skills: { requestedSkillIds: [manual.skillId], excludedSkillIds: [] }, startWhen: 'now', relaunchOf: (analysisRecipe(false).input as { relaunchOf: unknown }).relaunchOf });
    expect(api.previewTaskLaunch.mock.calls.at(-1)![0].launch).toEqual({ operation: 'launchBaselineAnalysis', input: launched });
  });

  it('cancels nothing from a start whose Skills can be checked only after the cancellation: it offers 取消任务 with the reason, then the plan', async () => {
    const manual = await kept('checks/proofread', 'manual');
    const { api, calls, host, one, ready, choose, start, refusal } = mount(analysisRecipe(true), { previewTaskLaunch: carriedPreview(() => api.cancelBaselineAnalysisRun) });
    await ready();
    choose(choice(manual.skillId), 'use');
    start();
    await vi.waitFor(() => expect(refusal()).toBe(HELD));
    expect(one('[data-task-relaunch-cancel-first]').hidden).toBe(false);
    expect(one('[data-task-relaunch-cancel-first] p').textContent).toBe(SKILLS_CANCEL_FIRST);
    expect([api.cancelBaselineAnalysisRun.mock.calls, api.launchBaselineAnalysis.mock.calls, calls.onStale.mock.calls]).toEqual([[], [], []]);
    expect([one(choice(manual.skillId)).value, one('[data-task-drawer-control="launch"]').disabled]).toEqual(['use', false]);
    // Pressed again without the step: the same answer, and still nothing is cancelled.
    start();
    await vi.waitFor(() => expect(api.previewTaskLaunch).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(one('[data-task-drawer-control="launch"]').disabled).toBe(false));
    expect([api.cancelBaselineAnalysisRun.mock.calls, api.launchBaselineAnalysis.mock.calls]).toEqual([[], []]);

    // The Skill is stopped in the library meanwhile. The editor, told why, cancels: the plan is read and says the refusal.
    await bridge.skillLibrary<'withdraw'>({ action: 'withdraw', skillId: manual.skillId });
    one('[data-task-drawer-control="relaunch-cancel-first"]').click();
    await vi.waitFor(() => expect(one('[data-task-skills-preview]').dataset['taskSkillsPreview']).toBe('problem'));
    expect(api.cancelBaselineAnalysisRun).toHaveBeenCalledExactlyOnceWith({ taskIntentId: SOURCE.ref });
    expect(calls.setStatus).toHaveBeenCalledWith('已取消这项任务，可以查看重新开始后的计划。', 'success');
    expect(host.textContent).toContain('这个 Skill 已停用。');
    expect(one('[data-task-relaunch-cancel-first]').hidden).toBe(true);
    // A refused plan starts nothing and leaves the choice as the editor made it.
    expect([api.launchBaselineAnalysis.mock.calls, calls.openRun.mock.calls, one(choice(manual.skillId)).value]).toEqual([[], [], 'use']);
    expect(api.previewTaskLaunch.mock.calls.at(-1)![0].launch.input).toMatchObject({ redoOf: SOURCE.runRecordId, skills: { requestedSkillIds: [manual.skillId], excludedSkillIds: [] } });

    // The choice taken back, the start goes ahead: one cancellation in all, the finished work still carried.
    choose(choice(manual.skillId), '');
    start();
    await vi.waitFor(() => expect(calls.openRun).toHaveBeenCalledOnce());
    expect(api.cancelBaselineAnalysisRun).toHaveBeenCalledOnce();
    expect(api.launchBaselineAnalysis.mock.calls[0]![0]).toMatchObject({ redoOf: SOURCE.runRecordId, skills: { requestedSkillIds: [], excludedSkillIds: [] } });
  });

  it('leaves the Task running when that step is not taken, and starts as before where there is no Skill to choose', async () => {
    const automatic = await kept('checks/citations', 'automatic');
    // 审阅's own form takes the same route: held at the start, nothing sent while the form is left alone or closed.
    const left = mount(reviewRecipe(true), { previewTaskLaunch: carriedPreview(() => left.api.cancelReviewRun) });
    await left.ready();
    left.choose(choice(automatic.skillId), 'skip');
    left.start();
    await vi.waitFor(() => expect(left.refusal()).toBe(HELD));
    expect(left.one('[data-task-relaunch-cancel-first] p').textContent).toBe(SKILLS_CANCEL_FIRST);
    await new Promise((resolve) => { setImmediate(resolve); });
    left.mounted.bar.dispose();
    await new Promise((resolve) => { setImmediate(resolve); });
    expect([left.api.cancelReviewRun.mock.calls, left.api.launchReviewRun.mock.calls, left.calls.openRun.mock.calls]).toEqual([[], [], []]);
    expect(left.one(choice(automatic.skillId)).value).toBe('skip');

    // The step taken and then the form closed before the plan: the cancellation the editor asked for, and no new Task.
    const closed = mount(analysisRecipe(true), { previewTaskLaunch: carriedPreview(() => closed.api.cancelBaselineAnalysisRun) });
    await closed.ready();
    closed.start();
    await vi.waitFor(() => expect(closed.refusal()).toBe(HELD));
    closed.one('[data-task-drawer-control="relaunch-cancel-first"]').click();
    closed.mounted.bar.dispose();
    await vi.waitFor(() => expect(closed.api.cancelBaselineAnalysisRun).toHaveBeenCalledOnce());
    await new Promise((resolve) => { setImmediate(resolve); });
    expect([closed.api.launchBaselineAnalysis.mock.calls, closed.calls.openRun.mock.calls, closed.api.previewTaskLaunch.mock.calls.length]).toEqual([[], [], 1]);

    // No Skill is enabled for this Book and the plan, asked once, names none: 开始 cancels and starts in the recipe's own order (#1680).
    await bridge.skillLibrary<'withdraw'>({ action: 'withdraw', skillId: automatic.skillId });
    const plain = mount(analysisRecipe(true), { previewTaskLaunch: carriedPreview(() => plain.api.cancelBaselineAnalysisRun) });
    await plain.ready('none');
    plain.start();
    await vi.waitFor(() => expect(plain.calls.openRun).toHaveBeenCalledOnce());
    expect(plain.api.previewTaskLaunch).toHaveBeenCalledOnce();
    expect(plain.api.previewTaskLaunch.mock.invocationCallOrder[0]!).toBeLessThan(plain.api.cancelBaselineAnalysisRun.mock.invocationCallOrder[0]!);
    expect(plain.api.cancelBaselineAnalysisRun.mock.invocationCallOrder[0]!).toBeLessThan(plain.api.launchBaselineAnalysis.mock.invocationCallOrder[0]!);
    expect(Object.keys(plain.api.launchBaselineAnalysis.mock.calls[0]![0])).not.toContain('skills');
    expect(plain.one('[data-task-relaunch-cancel-first]').hidden).toBe(true);
  });

  it('cancels and starts nothing when the form is closed, or its source moved, while the plan is being asked', async () => {
    await kept('checks/citations', 'automatic');
    let answer!: (shown: unknown) => void;
    const closed = mount(reviewRecipe(true), { previewTaskLaunch: vi.fn(() => new Promise((resolve) => { answer = resolve; })) });
    await closed.ready();
    closed.start();
    await vi.waitFor(() => expect(closed.api.previewTaskLaunch).toHaveBeenCalledOnce());
    closed.mounted.bar.dispose();
    answer({ ...SHOWN, skills: { problem: null, tasks: [], limit: { skills: 4, characters: 8192 } } });
    await new Promise((resolve) => { setImmediate(resolve); });
    expect([closed.api.cancelReviewRun.mock.calls, closed.api.launchReviewRun.mock.calls, closed.calls.openRun.mock.calls]).toEqual([[], [], []]);

    const moved = mount(analysisRecipe(false), { previewTaskLaunch: vi.fn(async () => { throw Object.freeze({ code: 'TASK_RELAUNCH_STALE', message: '这项任务已经变化，请重新打开任务后再开始。' }); }) });
    await moved.ready();
    moved.start();
    await vi.waitFor(() => expect(moved.calls.onStale).toHaveBeenCalledWith('这项任务已经变化，请重新打开任务后再开始。'));
    expect([moved.api.cancelBaselineAnalysisRun.mock.calls, moved.api.launchBaselineAnalysis.mock.calls]).toEqual([[], []]);
  });

  it('keeps the keyboard on the Skill being chosen, after 开始时间 in reading order, and locks the choices while it starts', async () => {
    const manual = await kept('checks/proofread', 'manual');
    let settle!: (ready: boolean) => void;
    const { api, host, one, ready, start } = mount(reviewRecipe(false), {}, () => new Promise((resolve) => { settle = resolve; }));
    await ready();
    expect(host.querySelectorAll('.task-launch-options select').map((control) => control.getAttribute('aria-label'))).toEqual(['开始时间', 'proofread：本次任务']);
    const select = one(choice(manual.skillId));
    select.focus(); select.value = 'use'; select.dispatchEvent({ type: 'change', bubbles: true });
    // The list is drawn again for the reference files the choice now offers; focus stays on the same Skill's control.
    expect(miniDocument.activeElement).toBe(one(choice(manual.skillId)));
    expect(one(choice(manual.skillId)).value).toBe('use');
    expect(one('.task-skill-references').getAttribute('aria-label')).toBe('proofread：一并带上的参考文件');
    start();
    expect([one(choice(manual.skillId)).disabled, one('[data-task-skill-reference="style.md"]').disabled, one('[data-task-start-when]').disabled]).toEqual([true, true, true]);
    // The manuscript could not be settled: nothing starts, and the choices are the editor's again.
    settle(false);
    await vi.waitFor(() => expect(one(choice(manual.skillId)).disabled).toBe(false));
    expect(one(choice(manual.skillId)).value).toBe('use');
    expect(api.launchReviewRun).not.toHaveBeenCalled();
  });
});
