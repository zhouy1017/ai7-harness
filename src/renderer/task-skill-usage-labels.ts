import type { TaskSkillUsage } from '../shared/protocol/task-skill-usage.js';

/**
 * Issue #1772 (K6): the Skills whose text went out with the requests of an ended Task, as its drawer card says them.
 *
 * This is what the Runs' own records hold was sent, read back after the fact. It is never the plan's prediction — those are
 * `taskSkillPreviewLines`, said before a start — and it claims nothing about what the model did with the text. A Task whose Runs
 * left no such record is given no line: an older Run is not said to have used none.
 */
export const TASK_SKILL_USAGE_HEADING = '发送记录里的技能';
export const TASK_SKILL_USAGE_NOTE = '这是任务发出请求时留下的记录：只说明随请求发送了哪些技能内容，不表示模型已收到或照此执行。';
/** Said when a record or a file name is left out, for its size or because it is not fit to show; never that a Skill went unused. */
export const TASK_SKILL_USAGE_TRUNCATED = '部分记录或文件名未显示。';

/**
 * One line per Run and part, in the order recorded, each Skill with the version sent and the files sent with it (its own
 * instructions among them, so they are 随附文件 and not all references); `null` when there is nothing to say. Several versions of
 * one Skill are each said. A Task of one Run does not number it.
 */
export function taskSkillUsageLines(usage: TaskSkillUsage | null | undefined): string[] | null {
  if (usage == null || (usage.entries.length === 0 && !usage.truncated)) return null;
  const numbered = usage.entries.some((entry) => entry.runOrdinal !== 1);
  const groups = new Map<string, Set<string>>();
  for (const entry of usage.entries) {
    const head = [numbered ? `第 ${entry.runOrdinal} 次运行` : '', entry.categoryLabel ?? ''].filter((part) => part !== '').join(' · ');
    const sent = `${entry.name}（第 ${entry.version} 版${entry.files.length === 0 ? '' : `，随附文件 ${entry.files.join('、')}`}）`;
    groups.set(head, (groups.get(head) ?? new Set()).add(sent));
  }
  return [...[...groups].map(([head, sent]) => `${head === '' ? '' : `${head}：`}${[...sent].join('；')}`), ...(usage.truncated ? [TASK_SKILL_USAGE_TRUNCATED] : [])];
}
