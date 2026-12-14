import type { ImportedSkillUpdateFileReport, SkillDraftReview, SkillDraftSummary } from '../shared/protocol.js';
import type { StateTone } from './components/controls.js';

/**
 * 知识库 › 技能库, a draft background learning proposed (Issue #1772, K7): the same pending draft as one the editor began, with what
 * the service says of its origin (`SkillDraftSummary.learned`). `null` there is a draft the editor began, and nothing here applies.
 *
 * The page says where the suggestion came from, how many experiences it rests on and which version of each, and whether it would add a
 * Skill or change a kept one. It never has which experiences, their Books or their evidence. A suggestion is saved only by the
 * editor's reviewed confirmation, and enabling stays a separate choice nothing here makes. When what it rests on no longer holds, or
 * the Skill it would change has moved on, the draft is kept, says why, and offers reading, checking again and giving it up.
 */
type Learned = Pick<SkillDraftSummary, 'source' | 'learned'>;

export const SKILL_LEARNED_HEADING = '这份草稿的来历';
export const SKILL_LEARNED_ACTIONS = { recheck: '重新检查', compare: '对照现在的和建议的', proposed: '查看建议的文字', hide: '收起' } as const;
export const SKILL_LEARNED_SIDES = { current: '现在的版本', proposed: '建议的版本' } as const;
export const SKILL_LEARNED_MISSING = '（没有这个文件）';
export const SKILL_LEARNED_STATUS = {
  blocked: '这份草稿现在不能保存，也没有启用任何内容。草稿仍然保留，原因见「这份草稿的来历」。',
  holds: '这份草稿现在可以保存。下面是最新的预览，请查看后再决定。',
} as const;
const NOTES = {
  hidden: '这里只显示数量和版本，不显示是哪几条经验、出自哪本书或原文。',
  draft: '这只是一份建议：还没有保存为技能，任务不会使用它。要不要保存、要不要启用，都由你预览后决定。',
  review: '保存和启用是两件事：「只保存，暂不启用」只把它收进技能库。后台学习没有替你选使用方式或适用图书，下面都还是空的。',
  kept: '草稿仍然保留：可以查看它的内容，过后「重新检查」，或者放弃它。',
  ineligible: '这份草稿现在不能保存为技能。',
} as const;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined && className !== '') node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
const versionWords = (versions: readonly number[]): string => versions.map((version) => `第 ${version} 版`).join('、');
const target = (base: string | null): string => base === null ? '一个已有的技能' : `「${base}」`;

/** Whether the draft cannot be previewed or saved now: its experience no longer holds, or (`moved`) the Skill it would change has moved on. */
export function skillLearnedBlocked(draft: Learned | null, moved: boolean): boolean {
  return draft !== null && draft.learned !== null && (!draft.learned.eligible || moved);
}
/** 建议新建 or 建议合并: what saving the suggestion would make. `base` is the kept Skill's name when the page knows it. */
export function skillLearnedSuggestion(draft: Learned, base: string | null): string {
  return draft.source?.kind === 'edit' ? `建议合并到${target(base)}` : '建议新建';
}
/** One line for a list, and the pills beside it. null for a draft the editor began. */
export function skillLearnedEntry(draft: Learned, base: string | null): { readonly line: string; readonly pills: ReadonlyArray<readonly [string, StateTone]> } | null {
  const { learned } = draft;
  if (learned === null) return null;
  return {
    line: `${learned.origin} · 依据 ${learned.count} 条经验 · ${skillLearnedSuggestion(draft, base)}`,
    pills: [['学习建议', 'neutral'], ...(learned.eligible ? [] : [['暂时不能保存', 'blocked'] as const])],
  };
}

/** Where the suggestion came from and what it would do, on the draft and again on its review. null for a draft the editor began. */
export function skillLearnedSection(draft: Learned, shown: { readonly base: string | null; readonly moved: boolean; readonly stage: 'draft' | 'review' }): HTMLElement | null {
  const { learned } = draft;
  if (learned === null) return null;
  const merge = draft.source?.kind === 'edit';
  const section = el('section', 'skill-draft-learned');
  section.dataset['skillDraftLearned'] = merge ? 'merge' : 'new'; section.dataset['skillDraftEligible'] = String(learned.eligible);
  const basis = learned.count === 1 ? `依据 1 条本社审阅经验归纳，用的是它的${versionWords(learned.versions)}。`
    : `依据 ${learned.count} 条本社审阅经验归纳，用的分别是它们的${versionWords(learned.versions)}。`;
  const suggestion = el('p', 'skill-draft-learned-suggestion', merge
    ? `${skillLearnedSuggestion(draft, shown.base)}：保存后成为它的新版本，原来的启用不会沿用到新版本。`
    : `${skillLearnedSuggestion(draft, shown.base)}：保存后成为一个新的「我的技能」。`);
  section.append(el('h5', undefined, SKILL_LEARNED_HEADING), el('p', undefined, `来源：${learned.origin}`), el('p', undefined, `${basis}${NOTES.hidden}`), suggestion);
  const problem = !learned.eligible ? learned.message ?? NOTES.ineligible
    : shown.moved ? `${target(shown.base)}在这份建议提出之后有了变化。这份草稿是对照当时的版本写的，保存会盖掉后来的改动，所以不能保存。需要的部分请自己编辑进现在的版本，再放弃这份草稿。`
      : null;
  if (problem === null) { section.append(el('p', 'field-note', NOTES[shown.stage])); return section; }
  const line = el('p', 'attention-note', problem); line.setAttribute('role', 'alert');
  line.dataset['skillDraftLearnedProblem'] = learned.eligible ? 'target-moved' : 'ineligible';
  section.append(line, el('p', 'field-note', NOTES.kept));
  return section;
}

/**
 * Beside one changed file of the review: its text as kept now and as suggested, side by side, on demand. A suggested new Skill has
 * only the suggested text. `toggle` is the hosting panel's own button, so the comparison opens and closes like the rest of it.
 */
export function skillLearnedFileNodes(reviewed: SkillDraftReview, file: ImportedSkillUpdateFileReport, open: boolean, toggle: (label: string) => HTMLButtonElement): HTMLElement[] {
  if (file.change === 'unchanged') return [];
  const merge = reviewed.base !== null;
  const control = toggle(open ? SKILL_LEARNED_ACTIONS.hide : merge ? SKILL_LEARNED_ACTIONS.compare : SKILL_LEARNED_ACTIONS.proposed);
  control.setAttribute('aria-expanded', String(open));
  if (!open) return [control];
  const columns = el('div', 'skill-learned-texts'); columns.dataset['skillLearnedTexts'] = merge ? 'compare' : 'proposed';
  const sides = [...(merge ? [['current', reviewed.base] as const] : []), ['proposed', reviewed.draft.entries] as const];
  for (const [side, entries] of sides) {
    const column = el('section'); column.dataset['skillLearnedSide'] = side;
    const text = entries.find((entry) => entry.path === file.path)?.text ?? null;
    column.append(el('h6', undefined, SKILL_LEARNED_SIDES[side]), text === null ? el('p', 'field-note', SKILL_LEARNED_MISSING) : el('pre', 'skill-file-text', text));
    columns.append(column);
  }
  return [control, columns];
}
