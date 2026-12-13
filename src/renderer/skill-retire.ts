import type { RendererApi, SkillRetirementReview } from '../shared/protocol.js';
import {
  SKILL_RETIRE_ACTIONS, SKILL_RETIRE_CHANGED, SKILL_RETIRE_HEADING, skillDraftName, skillRetireLines,
} from './skill-management-labels.js';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined && className !== '') node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Issue #1772 (K5): deleting a kept Skill. What the deletion does is read first and shown whole — the use it ends, the update rule
 * it revokes and each draft it discards, by name — and 确认删除 names exactly that reading (`reviewDigest`). When anything in it has
 * changed since, nothing is deleted: the new reading is shown and waits for its own confirmation.
 */
export function mountSkillRetirement(options: {
  readonly root: HTMLElement;
  readonly api: Pick<RendererApi, 'skillLibrary'>;
  readonly skillId: string;
  errorMessage(error: unknown, fallback: string): string;
  /** The Skill was deleted: the page puts it away and reads its lists again. */
  retired(): Promise<void>;
  /** 不删除: the focus goes back to where the editor came from. */
  cancelled(): void;
}): { open(): Promise<void>; readonly shown: boolean } {
  const { root, api, skillId, errorMessage } = options;
  let review: { readonly reading: SkillRetirementReview; readonly drafts: readonly string[] } | null = null;
  let notice: string | null = null;
  let busy = false;

  async function read(): Promise<void> {
    const [reading, { drafts }] = await Promise.all([api.skillLibrary({ action: 'retire-preview', skillId }), api.skillLibrary({ action: 'draft-list' })]);
    // A draft is named as its own page names it; one the list no longer holds is still counted, by its version.
    const names = reading.drafts.map((key) => {
      const draft = drafts.find((candidate) => candidate.draftId === key.draftId);
      return `${draft === undefined ? skillDraftName({ name: '' }) : skillDraftName(draft)}（第 ${key.version} 版）`;
    });
    review = { reading, drafts: names };
  }
  async function act(run: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true; render();
    try { await run(); } catch (error) { notice = errorMessage(error, '无法删除这个技能。'); }
    finally { busy = false; if (root.isConnected) { render(); root.querySelector<HTMLElement>('h5')?.focus(); } }
  }
  const button = (label: string, action: string, className: string, run: () => void): HTMLButtonElement => {
    const node = el('button', `btn ${className}`, label); node.type = 'button'; node.dataset['skillAction'] = action;
    node.disabled = busy; node.addEventListener('click', run);
    return node;
  };
  function render(): void {
    if (review === null) { root.replaceChildren(...(notice === null ? [] : [alert(notice)])); return; }
    const { reading, drafts } = review;
    const panel = el('section', 'skill-retire'); panel.dataset['skillRetire'] = reading.revisionId;
    const title = el('h5', undefined, SKILL_RETIRE_HEADING); title.tabIndex = -1;
    const lines = el('ul', 'skill-findings');
    for (const line of skillRetireLines(reading, drafts)) lines.append(el('li', undefined, line));
    panel.append(title, ...(notice === null ? [] : [alert(notice)]), lines);
    const row = el('div', 'button-row');
    row.append(
      button(SKILL_RETIRE_ACTIONS.confirm, 'retire-confirm', 'secondary', () => void act(async () => {
        const answer = await api.skillLibrary({ action: 'retire-confirm', skillId, reviewDigest: reading.reviewDigest });
        if (answer.status === 'retired') { review = null; notice = null; await options.retired(); return; }
        await read();
        notice = `${answer.message} ${SKILL_RETIRE_CHANGED}`;
      })),
      button(SKILL_RETIRE_ACTIONS.cancel, 'retire-cancel', 'quiet', () => { review = null; notice = null; render(); options.cancelled(); }),
    );
    panel.append(row);
    root.replaceChildren(panel);
  }
  function alert(text: string): HTMLElement {
    const line = el('p', 'attention-note', text); line.dataset['skillRetireNotice'] = 'true'; line.setAttribute('role', 'alert');
    return line;
  }
  return {
    get shown(): boolean { return review !== null; },
    async open(): Promise<void> { notice = null; await act(read); },
  };
}
