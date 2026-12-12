import type { RendererApi, SkillLibraryActions, TaskSkillChoices, TaskSkillOptions, TaskSkillsPreview } from '../../shared/protocol.js';
import {
  TASK_SKILL_CHOICES, TASK_SKILLS_HEADING, TASK_SKILLS_NONE, TASK_SKILLS_UNREADABLE, taskSkillDefaultLabel, taskSkillLimitLine, taskSkillOptionLine, taskSkillPreviewLines,
  taskSkillReferenceLabel,
} from '../skill-library-labels.js';

type SkillTask = SkillLibraryActions['task-options']['input']['task'];
type Choice = 'use' | 'skip';

export interface TaskSkillChoicesField {
  readonly element: HTMLElement;
  /** Read what this Book offers the task (again, when its review categories changed). A choice that is still offered stays. */
  refresh(task: SkillTask): Promise<void>;
  /**
   * The editor's choice as the launch and its preview send it. Undefined while there is nothing to choose among: the launch then goes
   * exactly as it did before Skills existed.
   */
  read(): TaskSkillChoices | undefined;
  /** What the launch preview says the choice comes to; undefined clears it (the options changed and the plan is stale). */
  showPreview(preview: TaskSkillsPreview | undefined, category?: (categoryId: string) => string | null): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined && className !== '') node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Issue #1772 (K3): the Skills of one task, on 审阅's sheet and the 分析 launch bar. It lists only the Skills the editor enabled for this
 * Book. Each follows its own setting until the editor says 本次使用 or 本次不用 here, and a reference file goes along only when ticked.
 * Whether the launch really takes them is the launch preview's answer, shown below the choices; a problem there is said as one.
 */
export function createTaskSkillChoices(options: { readonly api: Pick<RendererApi, 'skillLibrary'>; readonly bookId: string; readonly changed: () => void }): TaskSkillChoicesField {
  const { api, bookId, changed } = options;
  const element = el('div', 'task-skill-choices');
  element.dataset['taskSkills'] = 'loading'; element.hidden = true;
  let offered: TaskSkillOptions | null = null;
  let unreadable = false;
  let reading = 0;
  const choices = new Map<string, Choice>();
  const references = new Map<string, Set<string>>();
  let preview: { readonly shown: TaskSkillsPreview; readonly category: (categoryId: string) => string | null } | null = null;

  function render(): void {
    const nodes: HTMLElement[] = [el('strong', undefined, TASK_SKILLS_HEADING)];
    const skills = offered?.skills ?? [];
    element.dataset['taskSkills'] = unreadable ? 'unreadable' : offered === null ? 'loading' : !offered.available ? 'unavailable' : skills.length === 0 ? 'none' : 'ready';
    // Nothing to say before the first reading, so the sheet does not jump.
    element.hidden = offered === null && !unreadable;
    if (unreadable) nodes.push(el('p', 'field-note', TASK_SKILLS_UNREADABLE));
    if (offered !== null) {
      if (offered.message !== null) { const note = el('p', 'field-note', offered.message); note.dataset['taskSkillsMessage'] = 'true'; nodes.push(note); }
      if (offered.available && skills.length === 0) nodes.push(el('p', 'field-note', TASK_SKILLS_NONE));
      if (skills.length > 0) {
        const list = el('ul', 'task-skill-list');
        for (const skill of skills) {
          const item = el('li'); item.dataset['taskSkill'] = skill.skillId; item.dataset['taskSkillMode'] = skill.mode;
          const select = el('select', 'ui-input'); select.dataset['taskSkillChoice'] = skill.skillId; select.setAttribute('aria-label', `${skill.name}：本次任务`);
          const offeredChoices: ReadonlyArray<readonly [string, string]> = [['', taskSkillDefaultLabel(skill.mode)], ['use', TASK_SKILL_CHOICES.use], ...(skill.mode === 'automatic' ? [['skip', TASK_SKILL_CHOICES.skip] as const] : [])];
          for (const [value, label] of offeredChoices) {
            const option = el('option', undefined, label); option.value = value; select.append(option);
          }
          select.value = choices.get(skill.skillId) ?? '';
          select.addEventListener('change', () => {
            if (select.value === 'use' || select.value === 'skip') choices.set(skill.skillId, select.value); else choices.delete(skill.skillId);
            if (select.value !== 'use') references.delete(skill.skillId);
            preview = null; render(); changed();
            element.querySelector<HTMLElement>(`[data-task-skill-choice="${skill.skillId}"]`)?.focus();
          });
          const words = el('div', 'task-skill-words');
          words.append(el('span', 'task-skill-name', skill.name), el('small', 'skill-upstream-text', skill.description), el('small', undefined, taskSkillOptionLine(skill)));
          item.append(words, select);
          // A reference file is handed over only for a Skill the editor named for this task, and only when they tick it.
          if (choices.get(skill.skillId) === 'use' && skill.references.length > 0) {
            const files = el('div', 'task-skill-references'); files.setAttribute('role', 'group'); files.setAttribute('aria-label', `${skill.name}：一并带上的参考文件`);
            files.append(el('small', undefined, '一并带上的参考文件：'));
            for (const reference of skill.references) {
              const label = el('label');
              const box = el('input', 'ui-checkbox'); box.type = 'checkbox'; box.dataset['taskSkillReference'] = reference.path;
              box.checked = references.get(skill.skillId)?.has(reference.path) === true;
              box.addEventListener('change', () => {
                const chosen = references.get(skill.skillId) ?? new Set<string>();
                if (box.checked) chosen.add(reference.path); else chosen.delete(reference.path);
                references.set(skill.skillId, chosen);
                preview = null; render(); changed();
              });
              label.append(box, el('span', undefined, taskSkillReferenceLabel(reference)));
              files.append(label);
            }
            item.append(files);
          }
          list.append(item);
        }
        nodes.push(list, el('p', 'field-note', taskSkillLimitLine(offered.limit)));
      }
    }
    if (preview !== null) {
      const { shown, category } = preview;
      const result = el('div', 'task-skill-preview'); result.dataset['taskSkillsPreview'] = shown.problem === null ? 'ready' : 'problem';
      result.setAttribute('role', shown.problem === null ? 'status' : 'alert');
      for (const line of taskSkillPreviewLines(shown, category)) result.append(el('p', shown.problem === null ? undefined : 'attention-note', line));
      nodes.push(result);
    }
    element.replaceChildren(...nodes);
  }

  return {
    element,
    async refresh(task): Promise<void> {
      const mine = reading += 1;
      try {
        const next = await api.skillLibrary({ action: 'task-options', bookId, task });
        if (mine !== reading) return;
        offered = next; unreadable = false;
        // What is no longer offered cannot be asked for: a launch never names a Skill the editor does not see.
        const known = new Set(next.skills.map((skill) => skill.skillId));
        for (const skillId of [...choices.keys()]) if (!known.has(skillId)) { choices.delete(skillId); references.delete(skillId); }
      } catch {
        if (mine !== reading) return;
        offered = null; unreadable = true; choices.clear(); references.clear();
      }
      preview = null;
      render();
    },
    read(): TaskSkillChoices | undefined {
      if (offered === null || !offered.available || offered.skills.length === 0) return undefined;
      const requestedSkillIds = offered.skills.filter((skill) => choices.get(skill.skillId) === 'use').map((skill) => skill.skillId);
      const named = requestedSkillIds.flatMap((skillId) => [...(references.get(skillId) ?? [])].map((path) => ({ skillId, path })));
      return {
        requestedSkillIds, excludedSkillIds: offered.skills.filter((skill) => choices.get(skill.skillId) === 'skip').map((skill) => skill.skillId),
        ...(named.length === 0 ? {} : { references: named }),
      };
    },
    showPreview(shown, category = () => null): void {
      preview = shown === undefined ? null : { shown, category };
      render();
    },
  };
}
