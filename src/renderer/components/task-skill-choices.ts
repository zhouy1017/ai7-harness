import type { RendererApi, SkillLibraryActions, TaskProcedureSkill, TaskSkillChoices, TaskSkillOptions, TaskSkillsPreview } from '../../shared/protocol.js';
import {
  TASK_SKILL_CHOICES, TASK_SKILLS_ANALYSIS_SCOPE, TASK_SKILLS_AS_NEEDED, TASK_SKILLS_HEADING, TASK_SKILLS_NONE, TASK_SKILLS_UNREADABLE, taskSkillDefaultLabel, taskSkillLimitLine, taskSkillOptionLine,
  taskSkillPreviewLines,
  taskSkillReferenceLabel,
} from '../skill-library-labels.js';
import {
  TASK_PROCEDURE_SKILL_CHOICES, TASK_PROCEDURE_SKILLS_HEADING, TASK_PROCEDURE_SKILLS_NOTE, TASK_PROCEDURE_SKILLS_STALE, taskProcedureSkillChoiceLabel, taskProcedureSkillStanding,
  taskProcedureSkillWords,
} from '../procedure-skill-labels.js';

type SkillTask = SkillLibraryActions['task-options']['input']['task'];
type Choice = 'use' | 'skip';
/** The Skills one part of the task is given by its 工序, as the last plan read them; `part` is that part's name, empty when it has none. */
interface NamedPart { readonly categoryId: string | null; readonly part: string; readonly skills: readonly TaskProcedureSkill[] }

export interface TaskSkillChoicesField {
  readonly element: HTMLElement;
  /**
   * Read what this Book offers the task (again, when its review categories changed). A choice that is still offered stays. A choice on a
   * Skill only the task's 工序 names belongs to that task: it is dropped when the task is another one.
   */
  refresh(task: SkillTask): Promise<void>;
  /**
   * The editor's choice as the launch and its preview send it. Undefined while there is nothing to choose among and nothing was chosen:
   * the launch then goes exactly as it did before Skills existed. A 本次不用 or 本次使用 on a Skill the 工序 names is always carried,
   * also when the Book offers no Skill of its own.
   */
  read(): TaskSkillChoices | undefined;
  /**
   * What the launch preview says the choice comes to; undefined clears it (the options changed and the plan is stale). The Skills the
   * task's 工序 names stay listed with the editor's choices; only what the stale plan said of them is taken away.
   */
  showPreview(preview: TaskSkillsPreview | undefined, category?: (categoryId: string) => string | null): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined && className !== '') node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Issue #1772 (K3, K6): the Skills of one task, on 审阅's sheet and the 分析 launch bar. It lists the Skills the editor enabled for this
 * Book: each follows its own setting until the editor says 本次使用 or 本次不用 here, and a reference file goes along only when ticked.
 * Whether the launch really takes them is the launch preview's answer, shown below the choices; a problem there is said as one.
 *
 * The preview also names every Skill the task's 工序 refers to, part by part, whether or not the Book offers it. Those are listed apart
 * with how each stands. Nothing here settles one for the editor: a Skill that cannot be used stays in the way of the start until the
 * editor enables it in the library or says 本次不用, and one used only when named is used only when the editor says 本次使用.
 */
export function createTaskSkillChoices(options: { readonly api: Pick<RendererApi, 'skillLibrary'>; readonly bookId: string; readonly changed: () => void }): TaskSkillChoicesField {
  const { api, bookId, changed } = options;
  const element = el('div', 'task-skill-choices');
  element.dataset['taskSkills'] = 'loading'; element.hidden = true;
  let offered: TaskSkillOptions | null = null;
  let unreadable = false;
  let reading = 0;
  let taskKey: string | null = null;
  let analysis = false;
  let named: readonly NamedPart[] = [];
  const choices = new Map<string, Choice>();
  const references = new Map<string, Set<string>>();
  let preview: { readonly shown: TaskSkillsPreview; readonly category: (categoryId: string) => string | null } | null = null;

  const namedIds = (): Set<string> => new Set(named.flatMap((part) => part.skills.map((skill) => skill.skillId)));
  /** A choice stays only while its Skill is offered or named by the task's 工序: a launch never names one the editor does not see. */
  function keepSeenChoices(): void {
    const seen = namedIds();
    for (const skill of offered?.skills ?? []) seen.add(skill.skillId);
    for (const skillId of [...choices.keys()]) if (!seen.has(skillId)) { choices.delete(skillId); references.delete(skillId); }
  }
  function choose(skillId: string, value: string, focus: string): void {
    if (value === 'use' || value === 'skip') choices.set(skillId, value); else choices.delete(skillId);
    if (value !== 'use') references.delete(skillId);
    preview = null; render(); changed();
    element.querySelector<HTMLElement>(focus)?.focus();
  }
  function choiceSelect(label: string, offeredChoices: ReadonlyArray<readonly [string, string]>, skillId: string): HTMLSelectElement {
    const select = el('select', 'ui-input'); select.setAttribute('aria-label', label);
    for (const [value, text] of offeredChoices) { const option = el('option', undefined, text); option.value = value; select.append(option); }
    select.value = choices.get(skillId) ?? '';
    return select;
  }

  function procedureSkills(): HTMLElement {
    const group = el('div', 'task-procedure-skills'); group.setAttribute('role', 'group'); group.setAttribute('aria-label', TASK_PROCEDURE_SKILLS_HEADING);
    group.dataset['taskProcedureSkills'] = preview === null ? 'stale' : 'current';
    const manual = new Set((offered?.skills ?? []).filter((skill) => skill.mode === 'manual').map((skill) => skill.skillId));
    const list = el('ul', 'task-skill-list');
    named.forEach(({ part, skills }, index) => {
      for (const skill of skills) {
        const item = el('li'); item.dataset['taskProcedureSkill'] = skill.skillId; item.dataset['taskProcedurePart'] = String(index);
        const words = el('div', 'task-skill-words');
        words.append(el('span', 'task-skill-name', part === '' ? skill.name : `${part}：${skill.name}`));
        // What the plan said of it holds only while that plan is on show.
        if (preview !== null) {
          const standing = taskProcedureSkillStanding(skill); item.dataset['taskProcedureStanding'] = standing;
          words.append(el('small', standing === 'missing' || standing === 'manual-only' || standing === 'blocked' ? 'attention-note' : undefined, taskProcedureSkillWords(skill)));
        }
        const chosen = choices.get(skill.skillId);
        const select = choiceSelect(taskProcedureSkillChoiceLabel(skill.name, part), [['', TASK_PROCEDURE_SKILL_CHOICES.follow],
          // Used only when named: the editor names it for this task, it is never taken as named.
          ...(skill.code === 'SKILL_MANUAL_ONLY' || manual.has(skill.skillId) || chosen === 'use' ? [['use', TASK_PROCEDURE_SKILL_CHOICES.use] as const] : []),
          ['skip', TASK_PROCEDURE_SKILL_CHOICES.skip]], skill.skillId);
        select.dataset['taskProcedureChoice'] = skill.skillId;
        select.addEventListener('change', () => choose(skill.skillId, select.value, `[data-task-procedure-part="${index}"] [data-task-procedure-choice="${skill.skillId}"]`));
        item.append(words, select); list.append(item);
      }
    });
    group.append(el('strong', undefined, TASK_PROCEDURE_SKILLS_HEADING), el('p', 'field-note', preview === null ? TASK_PROCEDURE_SKILLS_STALE : TASK_PROCEDURE_SKILLS_NOTE), list);
    return group;
  }

  function render(): void {
    const nodes: HTMLElement[] = [el('strong', undefined, TASK_SKILLS_HEADING)];
    const skills = offered?.skills ?? [];
    const inProcedure = namedIds();
    element.dataset['taskSkills'] = unreadable ? 'unreadable' : offered === null ? 'loading' : !offered.available ? 'unavailable' : skills.length === 0 ? 'none' : 'ready';
    // Nothing to say before the first reading, so the sheet does not jump.
    element.hidden = offered === null && !unreadable && named.length === 0;
    if (unreadable) nodes.push(el('p', 'field-note', TASK_SKILLS_UNREADABLE));
    if (offered !== null) {
      if (offered.message !== null) { const note = el('p', 'field-note', offered.message); note.dataset['taskSkillsMessage'] = 'true'; nodes.push(note); }
      if (offered.available && skills.length === 0) nodes.push(el('p', 'field-note', TASK_SKILLS_NONE));
      if (skills.length > 0) {
        const list = el('ul', 'task-skill-list');
        for (const skill of skills) {
          const item = el('li'); item.dataset['taskSkill'] = skill.skillId; item.dataset['taskSkillMode'] = skill.mode;
          // One the 工序 names follows the 工序 unless told otherwise, and can be turned off for this task whatever its own setting.
          const referred = inProcedure.has(skill.skillId);
          const select = choiceSelect(`${skill.name}：本次任务`, [['', referred ? TASK_PROCEDURE_SKILL_CHOICES.follow : taskSkillDefaultLabel(skill.mode)], ['use', TASK_SKILL_CHOICES.use],
            ...(skill.mode === 'automatic' || referred || choices.get(skill.skillId) === 'skip' ? [['skip', TASK_SKILL_CHOICES.skip] as const] : [])], skill.skillId);
          select.dataset['taskSkillChoice'] = skill.skillId;
          select.addEventListener('change', () => choose(skill.skillId, select.value, `[data-task-skill-choice="${skill.skillId}"]`));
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
    if (named.length > 0) nodes.push(procedureSkills());
    // Said once, where a Skill can be used at all: what the plan counts is the start, and for a 分析 what a Skill reaches.
    if (offered?.available === true && skills.length + named.length > 0) {
      const note = el('p', 'field-note', `${skills.length > 0 ? TASK_SKILLS_AS_NEEDED : ''}${analysis ? TASK_SKILLS_ANALYSIS_SCOPE : ''}`); note.dataset['taskSkillsNote'] = '';
      if (note.textContent !== '') nodes.push(note);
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
      // Another task has another 工序: what the editor said of the earlier one's Skills answers for nothing here.
      const key = JSON.stringify(task);
      if (key !== taskKey) { taskKey = key; named = []; }
      analysis = task.kind === 'baseline-analysis';
      try {
        const next = await api.skillLibrary({ action: 'task-options', bookId, task });
        if (mine !== reading) return;
        offered = next; unreadable = false;
      } catch {
        if (mine !== reading) return;
        offered = null; unreadable = true;
      }
      keepSeenChoices();
      preview = null;
      render();
    },
    read(): TaskSkillChoices | undefined {
      const listed = offered !== null && offered.available ? offered.skills.map((skill) => skill.skillId) : [];
      const seen = [...new Set([...listed, ...namedIds()])];
      const requestedSkillIds = seen.filter((skillId) => choices.get(skillId) === 'use');
      const excludedSkillIds = seen.filter((skillId) => choices.get(skillId) === 'skip');
      if (listed.length === 0 && requestedSkillIds.length + excludedSkillIds.length === 0) return undefined;
      const files = requestedSkillIds.flatMap((skillId) => [...(references.get(skillId) ?? [])].map((path) => ({ skillId, path })));
      return { requestedSkillIds, excludedSkillIds, ...(files.length === 0 ? {} : { references: files }) };
    },
    showPreview(shown, category = () => null): void {
      preview = shown === undefined ? null : { shown, category };
      if (shown !== undefined) {
        named = shown.tasks.flatMap((task) => task.procedureSkills === undefined || task.procedureSkills.length === 0 ? []
          : [{ categoryId: task.categoryId, part: task.categoryId === null ? '' : category(task.categoryId) ?? '', skills: task.procedureSkills }]);
        keepSeenChoices();
      }
      render();
    },
  };
}
