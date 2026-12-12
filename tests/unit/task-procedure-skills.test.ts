import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTaskSkillChoices } from '../../src/renderer/components/task-skill-choices.js';
import { TASK_SKILLS_ANALYSIS_SCOPE, TASK_SKILLS_AS_NEEDED, taskSkillPreviewLines } from '../../src/renderer/skill-library-labels.js';
import type { RendererApi, TaskProcedureSkill, TaskSkillOption, TaskSkillOptions, TaskSkillsPreview } from '../../src/shared/protocol.js';
import { installMiniDom, miniDocument, type MiniElement } from '../support/mini-dom.js';

// The Skills a task's 工序 names, on the Skill field of one task (Issue #1772, K6), over a minimal DOM. The Book's own offer and the
// plan's answer are synthetic stand-ins shaped as the service sends them; what is asserted is what the editor reads and exactly what a
// plan preview and a start would be sent.

const LIMIT = { characters: 8192, skills: 4 };
const TYPOS = { kind: 'review', categoryIds: ['typos-and-usage'] } as const;
const option = (skillId: string, mode: 'automatic' | 'manual'): TaskSkillOption => ({ skillId, name: `技能${skillId}`, description: '合成说明', mode, characters: 120, references: [], omissions: [], tools: [] });
const named = (skillId: string, state: TaskProcedureSkill['state'], rest: Partial<TaskProcedureSkill> = {}): TaskProcedureSkill =>
  ({ skillId, name: `技能${skillId}`, state, updated: false, code: null, message: null, ...rest });
const plan = (parts: Readonly<Record<string, readonly TaskProcedureSkill[]>>, problem: TaskSkillsPreview['problem'] = null): TaskSkillsPreview => ({
  problem, limit: LIMIT, tasks: Object.entries(parts).map(([categoryId, procedureSkills]) => ({ categoryId, usable: true, selected: [], characters: 0, ...(procedureSkills.length === 0 ? {} : { procedureSkills }) })),
});
const PARTS: Readonly<Record<string, string>> = { 'typos-and-usage': '错别字与用语', 'style-and-format': '文风与格式' };
const partName = (categoryId: string): string | null => PARTS[categoryId] ?? null;

let uninstall: () => void;
let root: MiniElement;
beforeEach(() => { uninstall = installMiniDom(); root = miniDocument.createElement('div'); miniDocument.body.append(root); });
afterEach(() => { vi.unstubAllGlobals(); uninstall(); });

async function field(offered: TaskSkillOptions | Error, bookId = 'book-a') {
  const changed = vi.fn();
  const skillLibrary = vi.fn(async () => { if (offered instanceof Error) throw offered; return offered; });
  const choices = createTaskSkillChoices({ api: { skillLibrary } as unknown as Pick<RendererApi, 'skillLibrary'>, bookId, changed });
  root.append(choices.element as unknown as MiniElement);
  await choices.refresh(TYPOS);
  return { choices, changed, skillLibrary };
}
const offers = (...skills: TaskSkillOption[]): TaskSkillOptions => ({ available: true, message: null, skills, limit: LIMIT });
const rows = (): MiniElement[] => root.querySelectorAll('[data-task-procedure-skill]');
const row = (skillId: string, part = 0): MiniElement => root.querySelector(`[data-task-procedure-part="${part}"] [data-task-procedure-choice="${skillId}"]`)!.parentElement!;
const selectOf = (skillId: string, part = 0): MiniElement => root.querySelector(`[data-task-procedure-part="${part}"] [data-task-procedure-choice="${skillId}"]`)!;
const optionsOf = (select: MiniElement): string[] => select.querySelectorAll('option').map((item) => item.value);
function pick(select: MiniElement, value: string): void { select.value = value; select.dispatchEvent({ type: 'change', bubbles: true }); }

describe('工序引用的技能 on one task', () => {
  it('lists every Skill the 工序 names part by part and tells in use, updated, turned off, missing, named-only and blocked apart', async () => {
    const { choices } = await field(offers());
    choices.showPreview(plan({
      'typos-and-usage': [named('a', 'usable'), named('b', 'usable', { updated: true }), named('c', 'excluded'), named('d', 'unusable', { code: 'SKILL_NOT_FOUND', message: '这个 Skill 不存在。' })],
      'style-and-format': [named('e', 'unusable', { code: 'SKILL_MANUAL_ONLY', message: '这个 Skill 只在编辑指定时使用。' }), named('f', 'unusable', { code: 'SKILL_WITHDRAWN', message: '这个 Skill 已停用。' })],
    }, { code: 'SKILL_NOT_FOUND', message: '工序引用的技能《技能d》：这个 Skill 不存在。' }), partName);
    expect(rows().map((item) => [item.dataset['taskProcedureSkill'], item.dataset['taskProcedureStanding']])).toEqual(
      [['a', 'usable'], ['b', 'updated'], ['c', 'excluded'], ['d', 'missing'], ['e', 'manual-only'], ['f', 'blocked']]);
    expect(row('a').textContent).toContain('错别字与用语：技能a');
    expect(row('e', 1).textContent).toContain('文风与格式：技能e');
    expect(row('b').textContent).toContain('技能在工序保存后已更新');
    expect(row('c').textContent).toContain('只对这一次任务有效');
    expect(row('d').textContent).toContain('缺失，不能开始：这个 Skill 不存在。');
    expect(row('f', 1).textContent).toContain('这个 Skill 已停用。');
    expect(root.querySelector('[data-task-procedure-skills]')!.textContent).toContain('不会因此启用');
    expect(root.querySelector('[data-task-skills-preview="problem"]')!.getAttribute('role')).toBe('alert');
  });

  it('settles nothing by itself: a blocker stays in the way until the editor chooses, and nothing is sent before that', async () => {
    const { choices, changed } = await field(offers());
    expect(choices.read()).toBeUndefined();
    choices.showPreview(plan({ 'typos-and-usage': [named('d', 'unusable', { code: 'SKILL_WITHDRAWN', message: '这个 Skill 已停用。' })] }), partName);
    expect(choices.read()).toBeUndefined();
    expect(selectOf('d').value).toBe('');
    expect(changed).not.toHaveBeenCalled();
  });

  it('carries 本次不用 on a Skill the Book does not offer, keeps it when the plan goes stale and shows it still chosen', async () => {
    const { choices, changed } = await field(offers());
    choices.showPreview(plan({ 'typos-and-usage': [named('d', 'unusable', { code: 'SKILL_NOT_FOUND', message: '这个 Skill 不存在。' })] }), partName);
    expect(optionsOf(selectOf('d'))).toEqual(['', 'skip']);
    pick(selectOf('d'), 'skip');
    expect(changed).toHaveBeenCalledTimes(1);
    expect(choices.read()).toEqual({ requestedSkillIds: [], excludedSkillIds: ['d'] });
    // The choice made the plan stale: what it said is gone, the Skill and the choice stay on show.
    expect(root.querySelector('[data-task-procedure-skills]')!.dataset['taskProcedureSkills']).toBe('stale');
    expect(root.querySelector('[data-task-skills-preview]')).toBeNull();
    expect(row('d').dataset['taskProcedureStanding']).toBeUndefined();
    expect(selectOf('d').value).toBe('skip');
    choices.showPreview(undefined);
    expect(choices.read()).toEqual({ requestedSkillIds: [], excludedSkillIds: ['d'] });
    choices.showPreview(plan({ 'typos-and-usage': [named('d', 'excluded')] }), partName);
    expect([row('d').dataset['taskProcedureStanding'], selectOf('d').value]).toEqual(['excluded', 'skip']);
    pick(selectOf('d'), '');
    expect(choices.read()).toBeUndefined();
  });

  it('carries the choice when this kind of task offers no Skill of its own, and when the offer cannot be read', async () => {
    const closed = await field({ available: false, message: '本次任务不能使用技能。', skills: [], limit: LIMIT });
    closed.choices.showPreview(plan({ 'typos-and-usage': [named('d', 'unusable', { code: 'SKILL_TASK_NOT_AUTHORIZED', message: '这次任务不使用技能。' })] }), partName);
    pick(selectOf('d'), 'skip');
    expect(closed.choices.read()).toEqual({ requestedSkillIds: [], excludedSkillIds: ['d'] });
    root.replaceChildren();
    const unread = await field(new Error('offline'));
    expect((unread.choices.element as unknown as MiniElement).dataset['taskSkills']).toBe('unreadable');
    unread.choices.showPreview(plan({ 'typos-and-usage': [named('d', 'unusable', { code: 'SKILL_WITHDRAWN', message: '这个 Skill 已停用。' })] }), partName);
    pick(selectOf('d'), 'skip');
    expect(unread.choices.read()).toEqual({ requestedSkillIds: [], excludedSkillIds: ['d'] });
  });

  it('uses a Skill meant to be named only when the editor names it for this task', async () => {
    const { choices } = await field(offers());
    choices.showPreview(plan({ 'typos-and-usage': [named('e', 'unusable', { code: 'SKILL_MANUAL_ONLY', message: '这个 Skill 只在编辑指定时使用。' }), named('f', 'unusable', { code: 'SKILL_WITHDRAWN', message: '这个 Skill 已停用。' })] }), partName);
    expect(optionsOf(selectOf('e'))).toEqual(['', 'use', 'skip']);
    // A Skill that is blocked for another reason cannot be named into use from here.
    expect(optionsOf(selectOf('f'))).toEqual(['', 'skip']);
    expect(choices.read()).toBeUndefined();
    pick(selectOf('e'), 'use');
    expect(choices.read()).toEqual({ requestedSkillIds: ['e'], excludedSkillIds: [] });
    choices.showPreview(plan({ 'typos-and-usage': [named('e', 'usable'), named('f', 'unusable', { code: 'SKILL_WITHDRAWN', message: '这个 Skill 已停用。' })] }), partName);
    expect([optionsOf(selectOf('e')), selectOf('e').value]).toEqual([['', 'use', 'skip'], 'use']);
  });

  it('lets a Skill the Book offers be turned off for this task once the 工序 names it, whatever its own setting', async () => {
    const { choices } = await field(offers(option('m', 'manual'), option('n', 'automatic')));
    const own = (skillId: string): MiniElement => root.querySelector(`[data-task-skill-choice="${skillId}"]`)!;
    expect(optionsOf(own('m'))).toEqual(['', 'use']);
    choices.showPreview(plan({ 'typos-and-usage': [named('m', 'unusable', { code: 'SKILL_MANUAL_ONLY', message: '这个 Skill 只在编辑指定时使用。' })] }), partName);
    expect(optionsOf(own('m'))).toEqual(['', 'use', 'skip']);
    expect(own('m').querySelector('option')!.textContent).toBe('按工序引用');
    expect(own('n').querySelector('option')!.textContent).toBe('按设置（相关时自动使用）');
    pick(selectOf('m'), 'skip');
    // One choice per Skill: the Book's own row and the 工序's row say the same.
    expect([own('m').value, selectOf('m').value]).toEqual(['skip', 'skip']);
    expect(choices.read()).toEqual({ requestedSkillIds: [], excludedSkillIds: ['m'] });
  });

  it('drops a choice on a 工序-only Skill when the task is another one, and when a new plan no longer names it', async () => {
    const { choices } = await field(offers(option('n', 'automatic')));
    const missing = { 'typos-and-usage': [named('d', 'unusable', { code: 'SKILL_NOT_FOUND', message: '这个 Skill 不存在。' })] };
    choices.showPreview(plan(missing), partName);
    pick(selectOf('d'), 'skip');
    pick(root.querySelector('[data-task-skill-choice="n"]')!, 'skip');
    // The same task read again keeps both.
    await choices.refresh(TYPOS);
    expect(choices.read()).toEqual({ requestedSkillIds: [], excludedSkillIds: ['n', 'd'] });
    // Another task: only the choice on the Skill the Book still offers stays.
    await choices.refresh({ kind: 'review', categoryIds: ['typos-and-usage', 'style-and-format'] });
    expect(rows()).toEqual([]);
    expect(choices.read()).toEqual({ requestedSkillIds: [], excludedSkillIds: ['n'] });
    choices.showPreview(plan(missing), partName);
    expect(selectOf('d').value).toBe('');
    pick(selectOf('d'), 'skip');
    choices.showPreview(plan({ 'typos-and-usage': [] }), partName);
    expect(choices.read()).toEqual({ requestedSkillIds: [], excludedSkillIds: ['n'] });
  });

  it('holds nothing of one Book on the field of another', async () => {
    const first = await field(offers(), 'book-a');
    first.choices.showPreview(plan({ 'typos-and-usage': [named('d', 'unusable', { code: 'SKILL_WITHDRAWN', message: '这个 Skill 已停用。' })] }), partName);
    pick(selectOf('d'), 'skip');
    root.replaceChildren();
    const second = await field(offers(), 'book-b');
    expect(second.skillLibrary).toHaveBeenCalledWith({ action: 'task-options', bookId: 'book-b', task: TYPOS });
    expect([second.choices.read(), rows()]).toEqual([undefined, []]);
    second.choices.showPreview(plan({ 'typos-and-usage': [named('d', 'unusable', { code: 'SKILL_WITHDRAWN', message: '这个 Skill 已停用。' })] }), partName);
    expect([selectOf('d').value, second.choices.read()]).toEqual(['', undefined]);
  });

  it('keeps the keyboard where it was: each choice is a select, and focus returns to the one just changed', async () => {
    const { choices } = await field(offers());
    choices.showPreview(plan({
      'typos-and-usage': [named('d', 'unusable', { code: 'SKILL_WITHDRAWN', message: '这个 Skill 已停用。' })],
      'style-and-format': [named('d', 'unusable', { code: 'SKILL_WITHDRAWN', message: '这个 Skill 已停用。' })],
    }), partName);
    expect(selectOf('d', 1).getAttribute('aria-label')).toBe('文风与格式：技能d：本次任务');
    pick(selectOf('d', 1), 'skip');
    expect(miniDocument.activeElement).toBe(selectOf('d', 1));
    // The same Skill in two parts is one choice.
    expect(selectOf('d', 0).value).toBe('skip');
    expect((choices.element as unknown as MiniElement).querySelectorAll('[data-task-procedure-choice]').every((select) => select.tagName === 'SELECT')).toBe(true);
  });

  it('names a part the plan has no name for without a prefix, so its blocker is still read', async () => {
    const { choices } = await field(offers());
    choices.showPreview({ problem: null, limit: LIMIT, tasks: [{ categoryId: null, usable: true, selected: [], characters: 0, procedureSkills: [named('d', 'unusable', { code: 'SKILL_WITHDRAWN', message: '这个 Skill 已停用。' })] }] });
    expect(row('d').querySelector('.task-skill-name')!.textContent).toBe('技能d');
    expect(selectOf('d').getAttribute('aria-label')).toBe('技能d：本次任务');
  });

  it('says why each Skill is used, the editor\'s word before the 工序 before the automatic choice, and names a Skill of the 工序 turned off', () => {
    const used = (skillId: string, requested: boolean, references: string[] = []) => ({ skillId, name: `技能${skillId}`, requested, references });
    const shown: TaskSkillsPreview = { problem: null, limit: LIMIT, tasks: [
      // a: named by the 工序 and by the editor; b: by the 工序 alone; c: neither; d: of the 工序, turned off for this task.
      { categoryId: 'typos-and-usage', usable: true, characters: 360, selected: [used('a', true), used('b', false, ['用语表.md']), used('c', false)],
        procedureSkills: [named('a', 'usable'), named('b', 'usable', { updated: true }), named('d', 'excluded')] },
      { categoryId: 'style-and-format', usable: true, characters: 0, selected: [], procedureSkills: [named('d', 'excluded'), named('e', 'excluded')] },
      { categoryId: 'closing-summary', usable: false, characters: 0, selected: [], procedureSkills: [named('d', 'excluded')] },
    ] };
    expect(taskSkillPreviewLines(shown, partName)).toEqual([
      '技能：错别字与用语：技能a（你指定）；技能b（工序引用），含参考文件 用语表.md；技能c（自动），共 360 字。工序引用的技能d本次不用。',
      '技能：文风与格式：计划中暂未选定技能。工序引用的技能d、技能e本次不用。',
    ]);
    // A part that can use Skills and has none chosen yet is not promised to go without: one may be added as it is prepared. Only a
    // part that cannot use Skills is said to use none.
    const bare = (usable: boolean): TaskSkillsPreview => ({ problem: null, limit: LIMIT, tasks: [{ categoryId: null, usable, selected: [], characters: 0 }] });
    expect([taskSkillPreviewLines(bare(true), partName), taskSkillPreviewLines(bare(false), partName)]).toEqual([['技能：计划中暂未选定技能。'], ['技能：这项任务不能使用技能。']]);
    for (const line of taskSkillPreviewLines({ ...shown, tasks: [...shown.tasks, ...bare(true).tasks] }, partName)) expect(line).not.toContain('不会使用');
    // A part that cannot use Skills says so, and still names what was turned off; a plan without 工序 Skills reads as before.
    expect(taskSkillPreviewLines({ ...shown, tasks: [{ ...shown.tasks[2]!, categoryId: null }] }, partName)).toEqual(['技能：这项任务不能使用技能。工序引用的技能d本次不用。']);
    expect(taskSkillPreviewLines({ ...shown, tasks: [{ categoryId: null, usable: true, characters: 120, selected: [used('c', false), used('a', true)] }] }, partName))
      .toEqual(['技能：技能c（自动）；技能a（你指定），共 120 字。']);
    // A refusal is one sentence, never a list of Skills in use.
    expect(taskSkillPreviewLines({ ...shown, problem: { code: 'SKILL_WITHDRAWN', message: '工序引用的技能《技能f》：这个 Skill 已停用。' } }, partName))
      .toEqual(['技能：现在不能这样开始 · 工序引用的技能《技能f》：这个 Skill 已停用。']);
  });

  it('says once, where a Skill can be used, that the plan counts the start, and for a 分析 what a Skill reaches', async () => {
    const note = (): string | undefined => root.querySelector('[data-task-skills-note]')?.textContent;
    // A 审阅 with a Skill of the Book's own: automatic ones may be added, and nothing not enabled or turned off is.
    const review = await field(offers(option('a', 'automatic'), option('m', 'manual')));
    expect(note()).toBe(TASK_SKILLS_AS_NEEDED);
    expect(root.querySelectorAll('[data-task-skills-note]')).toHaveLength(1);
    review.choices.showPreview(plan({ 'typos-and-usage': [] }), partName);
    expect([root.querySelectorAll('[data-task-skills-note]').length, root.querySelector('[data-task-skills-preview]')!.textContent]).toEqual([1, '技能：错别字与用语：计划中暂未选定技能。']);
    // A Book with nothing enabled, a task that takes none and an unread library are told nothing of the kind.
    for (const offered of [offers(), { available: false, message: '本次任务不能使用技能。', skills: [], limit: LIMIT }, new Error('offline')]) {
      root.replaceChildren(); await field(offered);
      expect(note()).toBeUndefined();
    }
    // A 分析: the same, and that Skills reach only what is analysed anew.
    root.replaceChildren();
    const analysis = createTaskSkillChoices({ api: { skillLibrary: vi.fn(async () => offers(option('a', 'automatic'))) } as unknown as Pick<RendererApi, 'skillLibrary'>, bookId: 'book-a', changed: vi.fn() });
    root.append(analysis.element as unknown as MiniElement);
    await analysis.refresh({ kind: 'baseline-analysis' });
    expect(note()).toBe(`${TASK_SKILLS_AS_NEEDED}${TASK_SKILLS_ANALYSIS_SCOPE}`);
    for (const promised of ['一定', '全部技能', '扩大']) expect(note()).not.toContain(promised);
  });
});
