import type { ImportedSkillUpdateFileReport, RendererApi, SkillTextEntries, SkillUpdateReview } from '../shared/protocol.js';
import {
  SKILL_MERGE_ACTIONS, SKILL_MERGE_CHANGED, SKILL_MERGE_CHOICES, SKILL_MERGE_CLOSED, SKILL_MERGE_MISSING, SKILL_MERGE_OUTCOMES, SKILL_MERGE_SIDES, SKILL_MERGE_UNRESOLVED,
} from './skill-management-labels.js';

export interface SkillUpdateMerge {
  /** False once the update can no longer be adopted as it was read: `notice` says why and nothing here adopts. */
  readonly open: boolean;
  /** What 采纳 names back, as the service worded it. */
  readonly acceptItems: readonly string[];
  /** Beside one file of the update: what adopting does to it, its three texts on demand, and for a conflict the editor's own choice. */
  fileNodes(file: ImportedSkillUpdateFileReport, busy: boolean): HTMLElement[];
  notice(): HTMLElement | null;
  /** Adopts with exactly the choices on screen. null: nothing was adopted, and the notice says what to do. */
  adopt(): Promise<{ readonly revisionId: string } | null>;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined && className !== '') node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
let merges = 0;

/**
 * Issue #1772 (K5): one update of a kept Skill, file by file, against the reviewed three-way reading (`update-preview`). Nothing is
 * chosen for the editor: a file both sides changed has no side until they pick one, and 采纳 names the exact reading on screen
 * (`reviewDigest`). When that reading no longer holds, the fresh one is shown and every choice is made again.
 */
export async function openSkillUpdateMerge(options: {
  readonly api: Pick<RendererApi, 'skillLibrary'>;
  readonly candidateId: string;
  /** Something on screen changed (a text opened, a notice): the card that hosts these nodes draws itself again. */
  rerender(): void;
}): Promise<SkillUpdateMerge> {
  const { api, candidateId, rerender } = options;
  const group = `skill-merge-${merges += 1}`;
  let review: SkillUpdateReview | null = null;
  let message: string | null = null;
  const choices = new Map<string, 'local' | 'upstream'>();
  const texts = new Set<string>();
  /** Where the focus goes once the card is drawn again: the control just used, or the first conflict still without a side. */
  let focus: { readonly path: string; readonly on: 'texts' | 'choice' } | null = null;
  const focused = (path: string, on: 'texts' | 'choice', node: () => HTMLElement | null): void => {
    if (focus?.path !== path || focus.on !== on) return;
    focus = null; queueMicrotask(() => node()?.focus());
  };

  async function read(changed: boolean): Promise<void> {
    const answer = await api.skillLibrary({ action: 'update-preview', candidateId });
    choices.clear();
    if ('status' in answer) { review = null; message = `${answer.message} ${SKILL_MERGE_CLOSED}`; return; }
    review = answer; message = changed ? SKILL_MERGE_CHANGED : null;
  }
  await read(false);

  const textOf = (side: SkillTextEntries, path: string): string | null => side.find((entry) => entry.path === path)?.text ?? null;
  function fileNodes(file: ImportedSkillUpdateFileReport, busy: boolean): HTMLElement[] {
    if (review === null) return [];
    const shown = review;
    const outcome = el('small', 'skill-merge-outcome', SKILL_MERGE_OUTCOMES[file.change]);
    const toggle = el('button', 'btn quiet', texts.has(file.path) ? SKILL_MERGE_ACTIONS.hide : SKILL_MERGE_ACTIONS.texts);
    toggle.type = 'button'; toggle.dataset['skillAction'] = 'merge-texts'; toggle.disabled = busy;
    toggle.setAttribute('aria-expanded', String(texts.has(file.path)));
    toggle.addEventListener('click', () => { if (texts.has(file.path)) texts.delete(file.path); else texts.add(file.path); focus = { path: file.path, on: 'texts' }; rerender(); });
    focused(file.path, 'texts', () => toggle);
    const nodes: HTMLElement[] = [outcome, toggle];
    if (file.change === 'conflict') {
      const sides = el('div', 'skill-merge-choice'); sides.setAttribute('role', 'radiogroup'); sides.setAttribute('aria-label', `${file.path}：保留哪一边`);
      for (const value of ['local', 'upstream'] as const) {
        const label = el('label');
        const radio = el('input'); radio.type = 'radio'; radio.name = `${group}-${shown.conflicts.indexOf(file.path)}`; radio.value = value;
        radio.dataset['skillMergeChoice'] = value; radio.dataset['skillPath'] = file.path;
        radio.checked = choices.get(file.path) === value; radio.disabled = busy;
        radio.addEventListener('change', () => { if (radio.checked) choices.set(file.path, value); });
        label.append(radio, el('span', undefined, SKILL_MERGE_CHOICES[value]));
        sides.append(label);
      }
      nodes.push(sides);
      focused(file.path, 'choice', () => sides.querySelector<HTMLElement>('input'));
    }
    if (texts.has(file.path)) {
      const columns = el('div', 'skill-merge-texts'); columns.dataset['skillMergeTexts'] = file.path;
      for (const side of ['original', 'local', 'upstream'] as const) {
        const column = el('section'); column.dataset['skillMergeSide'] = side;
        const text = textOf(shown[side], file.path);
        column.append(el('h6', undefined, SKILL_MERGE_SIDES[side]), text === null ? el('p', 'field-note', SKILL_MERGE_MISSING) : el('pre', 'skill-file-text', text));
        columns.append(column);
      }
      nodes.push(columns);
    }
    return nodes;
  }

  return {
    get open(): boolean { return review !== null; },
    get acceptItems(): readonly string[] { return review?.acceptItems ?? []; },
    fileNodes,
    notice(): HTMLElement | null {
      if (message === null) return null;
      const line = el('p', 'attention-note', message); line.dataset['skillMergeNotice'] = review === null ? 'closed' : 'review';
      line.setAttribute('role', 'alert');
      return line;
    },
    async adopt(): Promise<{ readonly revisionId: string } | null> {
      if (review === null) return null;
      const { reviewDigest, acceptItems, conflicts } = review;
      const open = conflicts.find((path) => !choices.has(path));
      if (open !== undefined) { message = SKILL_MERGE_UNRESOLVED; focus = { path: open, on: 'choice' }; return null; }
      const answer = await api.skillLibrary({
        action: 'update-resolve', candidateId, reviewDigest, acceptItems, resolutions: conflicts.map((path) => ({ path, choice: choices.get(path)! })),
      });
      if (answer.status === 'adopted') return { revisionId: answer.revisionId };
      // What was read is no longer what is kept: the reading is taken again, and the editor chooses again over it.
      await read(true);
      return null;
    },
  };
}
