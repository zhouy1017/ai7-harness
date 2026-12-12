import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTaskStatusCard } from '../../src/renderer/components/task-status-card.js';
import { taskStatusLines, type TaskStatusFacts } from '../../src/renderer/task-drawer-labels.js';
import { TASK_SKILL_USAGE_HEADING, TASK_SKILL_USAGE_NOTE, TASK_SKILL_USAGE_TRUNCATED, taskSkillUsageLines } from '../../src/renderer/task-skill-usage-labels.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import type { TaskPlanProjection } from '../../src/shared/protocol.js';
import type { TaskSkillUsage } from '../../src/shared/protocol/task-skill-usage.js';
import { installMiniDom, miniDocument, type MiniElement } from '../support/mini-dom.js';
import { taskPlanFixture } from '../support/task-plan-fixture.js';

// 发送记录里的技能 on the card of an ended Task (Issue #1772, K6), over a minimal DOM. The projections are synthetic, shaped as the
// service reads them back from the Runs' own records; what is asserted is what the editor reads, and that nothing is claimed where
// nothing was recorded.

type Entry = TaskSkillUsage['entries'][number];
const sent = (name: string, version: number, rest: Partial<Entry> = {}): Entry => ({ runOrdinal: 1, categoryLabel: null, name, version, files: [], ...rest });
const usage = (entries: readonly Entry[], truncated = false): TaskSkillUsage => ({ entries, truncated });
const FACTS: TaskStatusFacts = { outcome: null, modelLabel: null };
const STARTED = { readiness: 'started', needsModelConnection: false, planEnvelopeDigest: null, categoryDigests: [], reconfirm: null } as const;
const ended = (skillUsage?: TaskSkillUsage, overrides: Partial<TaskPlanProjection> = {}): TaskPlanProjection => taskPlanFixture({ state: { key: 'settled', label: '已完成' }, start: STARTED,
  work: { workedMs: 192_000, workingSince: null, finished: { requests: 9, modelLabel: 'synthetic-model@high', ...(skillUsage === undefined ? {} : { skillUsage }) } }, ...overrides });

let uninstall: () => void;
beforeEach(() => { uninstall = installMiniDom(); setTechnicalLayerVisible(false); });
afterEach(() => { setTechnicalLayerVisible(true); uninstall(); });

function card(plan: TaskPlanProjection): MiniElement {
  const status = createTaskStatusCard({ viewPlan: () => undefined });
  miniDocument.body.append(status.element as unknown as MiniElement);
  status.update(taskStatusLines(plan, FACTS, Date.parse('2026-12-13T08:00:00.000Z')), null);
  return status.element as unknown as MiniElement;
}
const block = (element: MiniElement): MiniElement => element.querySelector('[data-task-status-skills]')!;
const lines = (element: MiniElement): string[] => block(element).querySelectorAll('p').map((line) => line.textContent);

describe('发送记录里的技能', () => {
  it('says each Skill with the version sent and the files sent with it, without numbering a Task of one Run', () => {
    expect(taskSkillUsageLines(usage([sent('校对', 2, { files: ['SKILL.md', 'style.md'] }), sent('引文核对', 1, { files: ['SKILL.md'] })])))
      .toEqual(['校对（第 2 版，随附文件 SKILL.md、style.md）；引文核对（第 1 版，随附文件 SKILL.md）']);
  });

  it('groups by the Run that sent it and by the part, and keeps the versions of one Skill apart', () => {
    const typos = { categoryLabel: '错别字与用语' }, style = { categoryLabel: '文风与格式' };
    expect(taskSkillUsageLines(usage([
      sent('校对', 1, typos), sent('校对', 1, typos), sent('引文核对', 3, style),
      sent('校对', 2, { ...typos, runOrdinal: 2 }), sent('校对', 1, { ...typos, runOrdinal: 2 }),
    ]))).toEqual([
      '第 1 次运行 · 错别字与用语：校对（第 1 版）',
      '第 1 次运行 · 文风与格式：引文核对（第 3 版）',
      '第 2 次运行 · 错别字与用语：校对（第 2 版）；校对（第 1 版）',
    ]);
    // Only a later Run sent any: it is still said which.
    expect(taskSkillUsageLines(usage([sent('校对', 1, { runOrdinal: 3 })]))).toEqual(['第 3 次运行：校对（第 1 版）']);
  });

  it('says that more was recorded than is listed, and claims nothing where nothing was recorded', () => {
    expect(taskSkillUsageLines(usage([sent('校对', 1)], true))).toEqual(['校对（第 1 版）', TASK_SKILL_USAGE_TRUNCATED]);
    expect(taskSkillUsageLines(usage([], true))).toEqual([TASK_SKILL_USAGE_TRUNCATED]);
    expect([taskSkillUsageLines(undefined), taskSkillUsageLines(null), taskSkillUsageLines(usage([]))]).toEqual([null, null, null]);
  });
});

describe('the card of an ended Task', () => {
  it('lists what was sent under its own heading, folded away, and says that it is no claim about the model', () => {
    const element = card(ended(usage([sent('校对', 2, { files: ['SKILL.md', 'style.md'] })])));
    const shown = block(element);
    expect([shown.tagName, shown.hidden, shown.hasAttribute('open')]).toEqual(['DETAILS', false, false]);
    expect(shown.querySelector('summary')!.textContent).toBe(TASK_SKILL_USAGE_HEADING);
    expect(lines(element)).toEqual(['校对（第 2 版，随附文件 SKILL.md、style.md）', TASK_SKILL_USAGE_NOTE]);
    // The words of a plan never appear here: nothing is said to be 自动, 你指定 or by the 工序, nor that the Skill was used.
    for (const planned of ['自动', '你指定', '工序引用', '本次', '使用了', '参考文件']) expect(shown.textContent).not.toContain(planned);
  });

  it('keeps a Skill that has since been stopped or deleted exactly as its Run sent it, and an earlier version beside a later one', () => {
    // Nothing of the library is read for this line: the name and the version are the record's.
    const element = card(ended(usage([sent('已删除的技能', 1, { categoryLabel: '错别字与用语' }), sent('校对', 1, { categoryLabel: '错别字与用语', runOrdinal: 2 }),
      sent('校对', 4, { categoryLabel: '错别字与用语', runOrdinal: 3 })], true)));
    expect(lines(element)).toEqual(['第 1 次运行 · 错别字与用语：已删除的技能（第 1 版）', '第 2 次运行 · 错别字与用语：校对（第 1 版）', '第 3 次运行 · 错别字与用语：校对（第 4 版）',
      TASK_SKILL_USAGE_TRUNCATED, TASK_SKILL_USAGE_NOTE]);
  });

  it('shows nothing for a Task whose Runs recorded none: an older Run, an empty record, a Task still under way', () => {
    for (const plan of [ended(), ended(usage([])), taskPlanFixture({ state: { key: 'running', label: '运行中' }, start: STARTED, work: { workedMs: 1000, workingSince: '2026-12-13T07:59:00.000Z', finished: null } })]) {
      const element = card(plan);
      expect([block(element).hidden, lines(element)]).toEqual([true, []]);
      element.remove();
    }
  });

  it('is updated in place: the same reading leaves the block as the editor left it, a new one replaces its lines', () => {
    const status = createTaskStatusCard({ viewPlan: () => undefined });
    const element = status.element as unknown as MiniElement;
    miniDocument.body.append(element);
    const read = (plan: TaskPlanProjection): void => status.update(taskStatusLines(plan, FACTS, Date.parse('2026-12-13T08:00:00.000Z')), null);
    read(ended(usage([sent('校对', 1)])));
    block(element).setAttribute('open', '');
    const first = block(element).querySelector('p');
    read(ended(usage([sent('校对', 1)])));
    expect([block(element).hasAttribute('open'), block(element).querySelector('p')]).toEqual([true, first]);
    read(ended(usage([sent('校对', 1), sent('引文核对', 1)])));
    expect(lines(element)).toEqual(['校对（第 1 版）；引文核对（第 1 版）', TASK_SKILL_USAGE_NOTE]);
    read(ended());
    expect([block(element).hidden, lines(element)]).toEqual([true, []]);
  });
});
