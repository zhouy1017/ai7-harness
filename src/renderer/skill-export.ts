import type { RendererApi, SkillDetail } from '../shared/protocol.js';
import { hasErrorCode } from './error-words.js';
import {
  SKILL_EXPORT_ACTIONS, SKILL_EXPORT_HEADING, SKILL_EXPORT_LINES, SKILL_EXPORT_PARTIAL, SKILL_EXPORT_RESULTS,
} from './skill-management-labels.js';

type Result = { readonly kind: keyof typeof SKILL_EXPORT_RESULTS; readonly text: string };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined && className !== '') node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Issue #1772 (K5): exporting the version on show as a ZIP package. What leaves is said first — the usable text and reference files
 * only, with what a partly usable Skill goes without — and nothing is asked of the service until the editor presses the export
 * button. The request names exactly the version and reading on screen (`reviewDigest`); where the file goes is chosen in the
 * system's own dialog, which this page neither sees nor fills. One request at a time, none repeated on its own: a cancelled choice,
 * a refusal (its own sentence, such as a name already taken) and a Skill that changed meanwhile are each said apart, and after the
 * last the page shows the Skill as it now is and waits to be asked again.
 */
export function mountSkillExport(options: {
  readonly root: HTMLElement;
  readonly api: Pick<RendererApi, 'skillLibrary'>;
  /** The Skill as the page shows it now. */
  shown(): SkillDetail | null;
  errorMessage(error: unknown, fallback: string): string;
  /** What was on screen is no longer the Skill: the page reads it again. */
  changed(): Promise<void>;
  /** 不导出: the focus goes back to where the editor came from. */
  cancelled(): void;
}): { open(): void; draw(): void } {
  const { root, api } = options;
  /** The reading the open panel describes; null while it is put away. */
  let reviewed: string | null = null;
  /** What the last request came to, and the Skill it was about: it is not shown under another one. */
  let result: Result | null = null;
  let owner: string | null = null;
  let busy = false;

  async function send(detail: SkillDetail): Promise<void> {
    if (busy) return;
    busy = true; result = null; owner = detail.skillId; draw();
    try {
      const { status } = await api.skillLibrary({ action: 'export', skillId: detail.skillId, revisionId: detail.revisionId, reviewDigest: detail.reviewDigest });
      result = { kind: status, text: SKILL_EXPORT_RESULTS[status] };
      if (status === 'saved') reviewed = null;
    } catch (error) {
      const text = options.errorMessage(error, SKILL_EXPORT_RESULTS.failed);
      if (hasErrorCode(error, 'SKILL_EXPORT_STALE')) {
        result = { kind: 'stale', text: `${text} ${SKILL_EXPORT_RESULTS.stale}` }; reviewed = null;
        await options.changed().catch(() => undefined);
      } else result = { kind: 'failed', text };
    }
    busy = false;
    if (!root.isConnected) return;
    draw();
    root.querySelector<HTMLElement>(reviewed === null ? '[data-skill-export-result]' : '[data-skill-action="export-confirm"]')?.focus();
  }
  function resultLine(): HTMLElement[] {
    if (result === null) return [];
    const problem = result.kind === 'failed' || result.kind === 'stale';
    const line = el('p', problem ? 'attention-note' : 'field-note', result.text);
    line.dataset['skillExportResult'] = result.kind; line.setAttribute('role', problem ? 'alert' : 'status'); line.tabIndex = -1;
    return [line];
  }
  function draw(): void {
    const detail = options.shown();
    // A panel describes one reading of the Skill; once the page shows another, it is put away.
    if (!busy && reviewed !== null && detail?.reviewDigest !== reviewed) reviewed = null;
    if (!busy && detail?.skillId !== owner) result = null;
    if (reviewed === null || detail === null) { root.replaceChildren(...resultLine()); return; }
    const panel = el('section', 'skill-export'); panel.dataset['skillExport'] = detail.revisionId;
    const title = el('h5', undefined, SKILL_EXPORT_HEADING); title.tabIndex = -1;
    const lines = el('ul', 'skill-limits');
    for (const line of SKILL_EXPORT_LINES) lines.append(el('li', undefined, line));
    panel.append(title, lines);
    if (detail.compatibility.omissions.length > 0) {
      const missing = el('ul', 'skill-findings'); missing.dataset['skillExportOmissions'] = String(detail.compatibility.omissions.length);
      for (const finding of detail.compatibility.omissions) missing.append(el('li', undefined, finding.message));
      panel.append(el('p', 'field-note', SKILL_EXPORT_PARTIAL), missing);
    }
    const confirm = el('button', 'btn primary', SKILL_EXPORT_ACTIONS.confirm); confirm.type = 'button'; confirm.dataset['skillAction'] = 'export-confirm';
    confirm.disabled = busy; confirm.addEventListener('click', () => void send(detail));
    const cancel = el('button', 'btn quiet', SKILL_EXPORT_ACTIONS.cancel); cancel.type = 'button'; cancel.dataset['skillAction'] = 'export-cancel';
    cancel.disabled = busy; cancel.addEventListener('click', () => { reviewed = null; result = null; draw(); options.cancelled(); });
    const row = el('div', 'button-row'); row.append(confirm, cancel);
    panel.append(...resultLine(), row);
    root.replaceChildren(panel);
  }
  return {
    open(): void {
      const detail = options.shown();
      if (busy || detail === null) return;
      reviewed = detail.reviewDigest; result = null; draw();
      root.querySelector<HTMLElement>('h5')?.focus();
    },
    draw,
  };
}
