import type { RendererApi, SkillDetail, SkillLibraryEntry } from '../shared/protocol.js';
import type { ProcedureSkillInput, ProcedureSkillReference } from '../shared/protocol/procedures.js';
import { taskSkillReferenceLabel } from './skill-library-labels.js';
import {
  distinctSkillNames, PROCEDURE_SKILL_ACTIONS, PROCEDURE_SKILL_ALL_MEMBERS, PROCEDURE_SKILL_CHECKING, PROCEDURE_SKILL_UPDATED, PROCEDURE_SKILLS_HEADING, PROCEDURE_SKILLS_KEPT,
  PROCEDURE_SKILLS_LIBRARY_EMPTY, PROCEDURE_SKILLS_LOCAL, PROCEDURE_SKILLS_MORE_FAILED, PROCEDURE_SKILLS_NONE, PROCEDURE_SKILLS_NOTE, PROCEDURE_SKILLS_READING, procedureSkillAvailability, procedureSkillFilesLabel,
  procedureSkillLine, procedureSkillMembersLabel, procedureSkillNoMember, procedureSkillOrigin, procedureSkillRemoveLabel, procedureSkillRenamed, procedureSkillStaleFile, procedureSkillUnreadable,
} from './procedure-skill-labels.js';

type SkillApi = Pick<RendererApi, 'skillLibrary'>;
type Words = (error: unknown, fallback: string) => string;
/** A composite's members by the names the library shows; null for a 工序 that runs one task. */
export type ProcedureMemberNames = ReadonlyArray<{ readonly categoryId: string; readonly label: string }> | null;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined && className !== '') node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
const memberName = (members: ProcedureMemberNames) => (categoryId: string): string => members?.find((member) => member.categoryId === categoryId)?.label ?? categoryId;

/** Each Skill the page names is read from the library once, for the form, the cards and the earlier versions alike. */
export class ProcedureSkillReadings {
  readonly #api: SkillApi;
  readonly #read = new Map<string, Promise<SkillDetail>>();
  constructor(api: SkillApi) { this.#api = api; }
  detail(skillId: string): Promise<SkillDetail> {
    let reading = this.#read.get(skillId);
    if (reading === undefined) { reading = (async () => this.#api.skillLibrary({ action: 'inspect', skillId }))(); this.#read.set(skillId, reading); reading.catch(() => undefined); }
    return reading;
  }
}

/**
 * The Skills one saved version names, to read (Issue #1772, K6): the name it kept, the members it is for and the files handed over with
 * it, then how the Skill stands in the library now. No identifier is shown, and reading changes nothing.
 */
export function procedureSkillsSummary(skills: readonly ProcedureSkillReference[], members: ProcedureMemberNames, readings: ProcedureSkillReadings, words: Words): HTMLElement {
  const summary = el('div', 'procedure-skills'); summary.dataset['procedureSkills'] = String(skills.length);
  summary.append(el('strong', undefined, PROCEDURE_SKILLS_HEADING));
  for (const skill of skills) {
    const line = el('p', undefined, procedureSkillLine(skill, memberName(members), members !== null)); line.dataset['procedureSkill'] = skill.name;
    const state = el('small', undefined, ` · ${PROCEDURE_SKILL_CHECKING}`); state.dataset['procedureSkillState'] = 'reading';
    line.append(state);
    void readings.detail(skill.skillId).then((detail) => {
      state.dataset['procedureSkillState'] = detail.revisionId === skill.revisionId ? 'ready' : 'updated';
      state.textContent = ` · ${procedureSkillAvailability(detail)}${detail.revisionId === skill.revisionId ? '' : ` · ${PROCEDURE_SKILL_UPDATED}`}`;
    }, (error: unknown) => { state.dataset['procedureSkillState'] = 'unreadable'; state.className = 'attention-note'; state.textContent = ` · ${words(error, '现在读不到这个技能。')}`; });
    summary.append(line);
  }
  return summary;
}

interface Row {
  readonly skillId: string;
  readonly saved: ProcedureSkillReference | null;
  name: string;
  /** The members it is for; null for every member that can take Skills. */
  members: Set<string> | null;
  files: Set<string>;
  detail: SkillDetail | null;
  unreadable: string | null;
}

export interface ProcedureSkillsField {
  readonly element: HTMLElement;
  /**
   * What the save sends as `skills`. Undefined while the editor changed nothing here: the service then keeps the version's Skills word
   * for word, also the ones this page could not read. A list is exactly what the next version names, and an empty one names none.
   */
  read(): readonly ProcedureSkillInput[] | undefined;
  /** Why the list cannot be saved as it stands, or null. */
  problem(): string | null;
}

/**
 * 引用的技能 on the 工序 form (Issue #1772, K6): add and remove the Skills a version names, say which members of a composite each is for
 * and which of its files go along. It reads the Skill library and writes nothing: no Skill is enabled, opted in to or changed here.
 */
export function createProcedureSkillsField(options: {
  readonly api: SkillApi; readonly saved: readonly ProcedureSkillReference[]; readonly members: ProcedureMemberNames; readonly local: boolean;
  readonly readings: ProcedureSkillReadings; readonly errorMessage: Words;
}): ProcedureSkillsField {
  const { api, members, readings, errorMessage } = options;
  const element = el('section', 'procedure-skills'); element.dataset['procedureSkillsField'] = '';
  let touched = false;
  const rows: Row[] = options.saved.map((saved) => ({ skillId: saved.skillId, saved, name: saved.name, members: saved.categoryIds === undefined ? null : new Set(saved.categoryIds),
    files: new Set(saved.references ?? []), detail: null, unreadable: null }));
  let library: 'reading' | 'ready' | 'unreadable' = 'reading';
  let entries: SkillLibraryEntry[] = [];
  let nextBefore: string | null = null;
  let moreFailed = false;
  let picked = '';

  const control = <T extends HTMLElement>(node: T, key: string): T => { node.dataset['procedureSkillControl'] = key; return node; };
  const find = (key: string): HTMLElement | null => element.querySelector<HTMLElement>(`[data-procedure-skill-control="${CSS.escape(key)}"]`);
  const focus = (key: string): void => { if (element.isConnected) (find(key) ?? find('pick'))?.focus(); };
  /** Draw again and leave the focus on the control the editor was using; when that one is gone, on the list of Skills to add. */
  const redraw = (): void => {
    const active = document.activeElement;
    const key = active instanceof HTMLElement && element.contains(active) ? active.dataset['procedureSkillControl'] : undefined;
    render();
    if (key !== undefined) focus(key);
  };
  const check = (key: string, text: string, checked: boolean, changed: (box: HTMLInputElement) => void): { readonly label: HTMLLabelElement; readonly box: HTMLInputElement } => {
    const label = el('label'), box = control(el('input', 'ui-checkbox'), key); box.type = 'checkbox'; box.checked = checked;
    box.addEventListener('change', () => { touched = true; changed(box); });
    label.append(box, el('span', undefined, text));
    return { label, box };
  };

  function rowNode(row: Row): HTMLLIElement {
    const item = el('li'); item.dataset['procedureSkill'] = row.skillId;
    item.dataset['procedureSkillState'] = row.unreadable !== null ? 'unreadable' : row.detail === null ? 'reading' : 'ready';
    const words = el('div', 'task-skill-words');
    words.append(el('span', 'task-skill-name', row.name));
    const { detail, saved } = row;
    if (detail !== null) {
      words.append(el('small', 'skill-upstream-text', detail.description), el('small', undefined, `${procedureSkillOrigin(detail.origin)} · ${procedureSkillAvailability(detail)}`));
      if (saved !== null && saved.name !== detail.name) words.append(el('small', undefined, procedureSkillRenamed(saved.name)));
      if (saved !== null && saved.revisionId !== detail.revisionId) words.append(el('small', undefined, PROCEDURE_SKILL_UPDATED));
    } else if (row.unreadable !== null) {
      // Kept as saved: what it is for and what goes along are read, not changed.
      const kept = procedureSkillLine({ skillId: row.skillId, name: '', ...(row.members === null ? {} : { categoryIds: [...row.members] }), references: [...row.files] },
        memberName(members), members !== null).replace(/^ · /u, '');
      words.append(...(kept === '' ? [] : [el('small', undefined, kept)]), el('small', 'attention-note', procedureSkillUnreadable(row.unreadable)));
    } else words.append(el('small', undefined, PROCEDURE_SKILL_CHECKING));
    const remove = control(el('button', 'btn quiet', PROCEDURE_SKILL_ACTIONS.remove), `remove:${row.skillId}`); remove.type = 'button';
    remove.setAttribute('aria-label', procedureSkillRemoveLabel(row.name));
    remove.addEventListener('click', () => { rows.splice(rows.indexOf(row), 1); touched = true; render(); focus('pick'); });
    item.append(words, remove);
    if (detail === null) return item;
    if (members !== null) {
      const group = el('div', 'task-skill-references'); group.setAttribute('role', 'group'); group.setAttribute('aria-label', procedureSkillMembersLabel(row.name));
      const boxes: HTMLInputElement[] = [];
      const all = check(`all:${row.skillId}`, PROCEDURE_SKILL_ALL_MEMBERS, row.members === null, (box) => {
        row.members = box.checked ? null : new Set(boxes.filter((member) => member.checked).map((member) => member.dataset['procedureSkillMember']!));
        for (const member of boxes) member.disabled = box.checked;
      });
      group.append(all.label);
      for (const member of members) {
        const one = check(`member:${row.skillId}:${member.categoryId}`, member.label, row.members?.has(member.categoryId) === true, (box) => {
          if (row.members === null) return;
          if (box.checked) row.members.add(member.categoryId); else row.members.delete(member.categoryId);
        });
        one.box.dataset['procedureSkillMember'] = member.categoryId; one.box.disabled = row.members === null;
        boxes.push(one.box); group.append(one.label);
      }
      item.append(group);
    }
    // The files of the Skill as it is now, then any the version names that the Skill no longer has: those can only be unticked.
    const current = detail.compatibility.references;
    const gone = [...row.files].filter((path) => !current.some((reference) => reference.path === path));
    if (current.length + gone.length > 0) {
      const group = el('div', 'task-skill-references'); group.setAttribute('role', 'group'); group.setAttribute('aria-label', procedureSkillFilesLabel(row.name));
      group.append(el('small', undefined, '一并带上的参考文件：'));
      for (const [path, text] of [...current.map((reference) => [reference.path, taskSkillReferenceLabel(reference)] as const), ...gone.map((path) => [path, procedureSkillStaleFile(path)] as const)]) {
        const file = check(`file:${row.skillId}:${path}`, text, row.files.has(path), (box) => { if (box.checked) row.files.add(path); else row.files.delete(path); });
        file.box.dataset['procedureSkillFile'] = path;
        group.append(file.label);
      }
      item.append(group);
    }
    return item;
  }

  function render(): void {
    const nodes: HTMLElement[] = [el('h5', undefined, PROCEDURE_SKILLS_HEADING)];
    if (options.local) { element.replaceChildren(...nodes, el('p', 'field-note', PROCEDURE_SKILLS_LOCAL)); return; }
    nodes.push(el('p', 'field-note', PROCEDURE_SKILLS_NOTE));
    if (rows.length === 0) nodes.push(el('p', 'field-note', PROCEDURE_SKILLS_NONE));
    else { const list = el('ul', 'task-skill-list'); list.append(...rows.map(rowNode)); nodes.push(list); }
    const status = el('p', 'field-note'); status.setAttribute('role', 'status'); status.dataset['procedureSkillLibrary'] = library;
    const bound = new Set(rows.map((row) => row.skillId));
    const names = distinctSkillNames(entries);
    const free = entries.filter((entry) => !bound.has(entry.skillId));
    if (library === 'ready' && (free.length > 0 || nextBefore !== null)) {
      const adding = el('div', 'procedure-skills-add');
      const select = control(el('select'), 'pick'); select.dataset['procedureField'] = 'skill';
      for (const entry of free) { const option = el('option', undefined, `${names.get(entry.skillId)!} — ${procedureSkillAvailability(entry)}`); option.value = entry.skillId; select.append(option); }
      if (free.some((entry) => entry.skillId === picked)) select.value = picked; else picked = free[0]?.skillId ?? '';
      select.addEventListener('change', () => { picked = select.value; });
      const field = el('label', 'review-field'); field.append(el('span', undefined, PROCEDURE_SKILL_ACTIONS.pick), select);
      const add = control(el('button', 'btn secondary', PROCEDURE_SKILL_ACTIONS.add), 'add'); add.type = 'button'; add.disabled = free.length === 0;
      add.addEventListener('click', () => {
        const entry = free.find((item) => item.skillId === picked);
        if (entry === undefined) return;
        const row: Row = { skillId: entry.skillId, saved: null, name: entry.name, members: null, files: new Set(), detail: null, unreadable: null };
        rows.push(row); touched = true; picked = ''; render(); focus(`remove:${row.skillId}`); inspect(row);
      });
      adding.append(field, add);
      if (nextBefore !== null) {
        const more = control(el('button', 'btn quiet', PROCEDURE_SKILL_ACTIONS.more), 'more'); more.type = 'button';
        more.addEventListener('click', () => { more.disabled = true; void readLibrary(); });
        adding.append(more);
      }
      nodes.push(adding);
      if (moreFailed) status.textContent = PROCEDURE_SKILLS_MORE_FAILED;
    } else status.textContent = library === 'reading' ? PROCEDURE_SKILLS_READING : library === 'unreadable' ? PROCEDURE_SKILLS_KEPT : PROCEDURE_SKILLS_LIBRARY_EMPTY;
    element.replaceChildren(...nodes, status);
  }

  function inspect(row: Row): void {
    void readings.detail(row.skillId).then((detail) => { row.detail = detail; row.name = detail.name; }, (error: unknown) => { row.unreadable = errorMessage(error, '技能库里没有它'); })
      .then(() => { if (rows.includes(row)) redraw(); });
  }
  async function readLibrary(): Promise<void> {
    try {
      const page = await api.skillLibrary({ action: 'list', ...(nextBefore === null ? {} : { before: nextBefore }) });
      entries = [...entries, ...page.skills.filter((entry) => !entries.some((known) => known.skillId === entry.skillId))];
      nextBefore = page.nextBefore; library = 'ready'; moreFailed = false;
    } catch { if (library === 'ready') moreFailed = true; else library = 'unreadable'; }
    redraw();
  }

  render();
  if (!options.local) { for (const row of rows) inspect(row); void readLibrary(); }
  return {
    element,
    read: () => !touched ? undefined : rows.map((row): ProcedureSkillInput => ({
      skillId: row.skillId,
      ...(row.members === null ? {} : { categoryIds: [...row.members] }),
      ...(row.files.size === 0 ? {} : { references: [...row.files] }),
    })),
    problem: () => { const empty = touched ? rows.find((row) => row.members !== null && row.members.size === 0) : undefined; return empty === undefined ? null : procedureSkillNoMember(empty.name); },
  };
}
