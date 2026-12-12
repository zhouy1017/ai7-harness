import type {
  BookSummaryProjection, ImportedSkillUpdateFileReport, RendererApi, SkillDraftGrant, SkillDraftKey, SkillDraftReview, SkillDraftSource, SkillDraftView, SkillTextEntries,
  SkillUseMode, SkillUseScope,
} from '../shared/protocol.js';
import { stateTerm } from './components/controls.js';
import { reportResult } from './notifications.js';
import { SKILL_LEARNED_ACTIONS, SKILL_LEARNED_STATUS, skillLearnedBlocked, skillLearnedFileNodes, skillLearnedSection } from './skill-draft-learning.js';
import {
  SKILL_INSTALL_ACTIONS, SKILL_MANUAL_ONLY_NOTE, SKILL_MODE_LABELS, SKILL_MODE_NOTES, SKILL_SCOPE_LABELS, skillOriginLine, skillToolLine, skillVerdictTone,
} from './skill-library-labels.js';
import {
  SKILL_CREATE_FIELDS, SKILL_CREATE_HEADING, SKILL_CREATE_INCOMPLETE, SKILL_CREATE_NOTE, SKILL_DISCARD_NOTE, SKILL_DRAFT_ACTIONS, SKILL_DRAFT_STATUS, SKILL_DRAFTS_HEADING,
  SKILL_DRAFTS_NOTE, SKILL_EDITOR_NOTE, SKILL_EDITOR_PATH, SKILL_REVIEW_BLOCKED, SKILL_REVIEW_HEADING, SKILL_REVIEW_OMISSIONS_ACCEPT, SKILL_REVIEW_USE_HEADING,
  SKILL_REVIEW_USE_NOTE, skillDraftKindLine, skillDraftName, skillDraftVersionLine, skillFileChangeLabel, skillReviewCurrentLine,
} from './skill-management-labels.js';

type Stage = 'closed' | 'create' | 'draft' | 'edit' | 'review';
type Notice = { readonly tone: 'problem' | 'info'; readonly text: string };
interface Row { path: string; text: string; readonly fixed: boolean }

export interface SkillDraftsOptions {
  readonly root: HTMLElement;
  readonly api: Pick<RendererApi, 'skillLibrary'>;
  setStatus(text: string, tone?: 'busy' | 'success' | 'error'): void;
  errorMessage(error: unknown, fallback: string): string;
  /** The Books the page has read for a use, and whether more can be read. */
  books(): { readonly items: readonly BookSummaryProjection[]; readonly more: boolean };
  moreBooks(): Promise<void>;
  /** The name of the kept Skill a version belongs to, when the page has it listed. */
  baseName(revisionId: string): string | null;
  /** A draft was made, changed, discarded or saved: the page reads its lists again, and shows `skillId` when one was saved. */
  changed(saved?: { readonly skillId: string }): Promise<void>;
  /** The panel was put away by the editor: the focus goes back to the list. */
  closed(): void;
}
export interface SkillDraftsPanel {
  readonly shown: boolean;
  /** The draft on show, at whatever step; null for the form of a new one and when nothing is open. */
  readonly draft: SkillDraftView | null;
  /** A version written elsewhere (in conversation) is put on show as the draft's newest. The focus stays where it is. */
  present(draft: SkillDraftView): void;
  /** The draft on show as the service has it now: its newest version, or put away once it has ended. */
  reload(): Promise<void>;
  /** 新建技能: the form whose text becomes the first version of a draft. */
  create(): void;
  /** 编辑 or 复制: a draft holding the text of one kept version. */
  start(source: SkillDraftSource): Promise<void>;
  show(key: SkillDraftKey): Promise<void>;
  close(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined && className !== '') node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function lines(className: string, values: readonly string[]): HTMLUListElement {
  const node = el('ul', className);
  for (const value of values) node.append(el('li', undefined, value));
  return node;
}
/** One line in quotes that every reader of SKILL.md takes as the same words: the quotes are the kind the words do not contain. */
function quoted(value: string): string {
  const words = value.replace(/\s+/gu, ' ').trim();
  if (!/["\\]/u.test(words)) return `"${words}"`;
  return words.includes("'") ? `"${words.replace(/[\\"]/gu, '\\$&')}"` : `'${words}'`;
}
/** The SKILL.md a new draft starts from: the name and what it is for as its two fields, then the instructions as written. */
export function composeSkillText(fields: { readonly name: string; readonly description: string; readonly body: string }): string {
  return `---\nname: ${quoted(fields.name)}\ndescription: ${quoted(fields.description)}\n---\n\n${fields.body.trim()}\n`;
}
const isSkillFile = (path: string): boolean => /(?:^|\/)SKILL\.md$/iu.test(path);
const VERSIONS_SHOWN = 10;
let panels = 0;

/**
 * Issue #1772 (K5): a Skill's text before it is a Skill. A draft is typed anew, or starts from one kept version (编辑, 复制); every
 * change is a further version of the draft, any earlier one can be read, compared and restored, and nothing here is used by a task.
 * Saving shows first what would be kept (`draft-preview`) and names exactly that (`reviewDigest`): 只保存 never enables anything,
 * and 保存并启用 sends only the use the editor chose in this form. When what was shown no longer holds, the newest state is shown
 * and waits for a new confirmation.
 *
 * A draft background learning proposed (K7) is the same draft with its origin said (`skill-draft-learning.ts`); it is reviewed and
 * saved here like any other, and kept with its reason when the service will no longer save it.
 *
 * Writing, changing and translating in conversation (`skill-conversation.ts`) make further versions of the same drafts; what they
 * wrote is put on show here (`present`) and saved only through this panel's preview and confirmation.
 */
export function mountSkillDrafts(options: SkillDraftsOptions): SkillDraftsPanel {
  const { root, api, setStatus, errorMessage } = options;
  const panel = `skill-draft-${panels += 1}`;
  let stage: Stage = 'closed';
  let busy = false;
  let notice: Notice | null = null;
  let draft: SkillDraftView | null = null;
  let opened: string | null = null;
  let discarding = false;
  let versionsShown = VERSIONS_SHOWN;
  let earlier: { readonly version: number; view: SkillDraftView | null; changes: readonly ImportedSkillUpdateFileReport[] | null } | null = null;
  const fields = { name: '', description: '', body: '' };
  let rows: Row[] = [];
  let review: SkillDraftReview | null = null;
  let mode: SkillUseMode | null = null;
  let scope: SkillUseScope['kind'] | null = null;
  const scopeBooks = new Set<string>();
  /** The control to put the focus back on after the panel is drawn again; otherwise its heading. */
  let refocus: string | null = null;
  /** K7: the kept Skill the learned draft on show would change has moved on since it was proposed, so the service refuses to review it. */
  let moved = false;
  /** K7: the changed files of a learned draft's review whose texts are open, by their place in the list. */
  const compared = new Set<number>();

  function reset(next: Stage): void {
    stage = next; notice = null; opened = null; discarding = false; versionsShown = VERSIONS_SHOWN; earlier = null; review = null;
    mode = null; scope = null; scopeBooks.clear(); rows = []; compared.clear();
  }
  const keyOf = (shown: SkillDraftKey): SkillDraftKey => ({ draftId: shown.draftId, version: shown.version });
  const button = (label: string, action: string, className: string, run: () => Promise<string | null | void>): HTMLButtonElement => {
    const node = el('button', `btn ${className}`, label); node.type = 'button'; node.dataset['skillDraftAction'] = action;
    node.disabled = busy; node.addEventListener('click', () => void act(run));
    return node;
  };
  /** `run` answers the status line to show, or nothing when nothing was written. */
  async function act(run: () => Promise<string | null | void>): Promise<void> {
    if (busy) return;
    busy = true; render();
    try { const done = await run(); if (typeof done === 'string') reportResult(setStatus, done); }
    catch (error) { const text = errorMessage(error, '无法处理这份草稿。'); notice = { tone: 'problem', text }; setStatus(text, 'error'); }
    finally {
      busy = false;
      if (root.isConnected) {
        render();
        (root.querySelector<HTMLElement>(refocus ?? '[data-skill-draft-panel] h4') ?? root.querySelector<HTMLElement>('[data-skill-draft-panel] h4'))?.focus();
        refocus = null;
      }
    }
  }
  function openDraft(next: SkillDraftView): void { if (next.draftId !== draft?.draftId) moved = false; reset('draft'); draft = next; }

  /** The draft as the service has it now: its review, or null once its newest state is on show in place of one. */
  async function reread(shown: SkillDraftView): Promise<SkillDraftReview | null> {
    const head = (await api.skillLibrary({ action: 'draft-list' })).drafts.find((candidate) => candidate.draftId === shown.draftId);
    if (head === undefined) {
      reset('closed'); draft = null;
      await options.changed();
      setStatus(SKILL_DRAFT_STATUS.gone, 'error');
      return null;
    }
    if (head.version !== shown.version) {
      openDraft(await api.skillLibrary({ action: 'draft-view', draftId: head.draftId, version: head.version }));
      notice = { tone: 'problem', text: SKILL_DRAFT_STATUS.moved };
      return null;
    }
    // The same text; what it rests on moved (the Skill it edits, its use, the check). One new look, with nothing chosen.
    const again = await api.skillLibrary({ action: 'draft-preview', ...keyOf(shown), grant: null });
    if ('status' in again) {
      // K7: a learned draft is kept with what the service says of it now. One it still holds for, yet will not review, would change a Skill that moved on.
      openDraft({ ...shown, learned: head.learned });
      moved = head.learned?.eligible === true && shown.source?.kind === 'edit';
      notice = { tone: 'problem', text: skillLearnedBlocked(draft, moved) ? SKILL_LEARNED_STATUS.blocked : again.message };
      return null;
    }
    moved = false;
    return again;
  }
  /** What was reviewed no longer holds: the draft's newest state is found and shown, and the editor looks again. */
  async function stale(shown: SkillDraftView, message: string): Promise<void> {
    const again = await reread(shown);
    if (again === null) return;
    stage = 'review'; review = again;
    notice = { tone: 'problem', text: `${message} ${SKILL_DRAFT_STATUS.changed}` };
  }
  async function preview(shown: SkillDraftView, grant: SkillDraftGrant): Promise<SkillDraftReview | null> {
    const answer = await api.skillLibrary({ action: 'draft-preview', ...keyOf(shown), grant });
    if ('status' in answer) { await stale(shown, answer.message); return null; }
    return answer;
  }
  const substance = ({ draft: text, base, origin, current, compatibility, changes }: SkillDraftReview): string => JSON.stringify({ text, base, origin, current, compatibility, changes });
  async function confirm(shown: SkillDraftView, reviewed: SkillDraftReview, withUse: boolean): Promise<string | null> {
    let grant: SkillDraftGrant = null;
    if (withUse) {
      if (mode === null || scope === null || (scope === 'books' && scopeBooks.size === 0)) { notice = { tone: 'problem', text: SKILL_DRAFT_STATUS.useIncomplete }; refocus = '[data-skill-draft-mode]'; return null; }
      grant = {
        mode, scope: scope === 'books' ? { kind: 'books', bookIds: [...scopeBooks] } : { kind: 'all-books' },
        acceptedOmissions: reviewed.compatibility.omissions.map((finding) => finding.message),
      };
    }
    let { reviewDigest } = reviewed;
    if (JSON.stringify(reviewed.grant) !== JSON.stringify(grant)) {
      // The use is part of what is confirmed. The same draft is read with it, and saved only when nothing else differs from the screen.
      const fresh = await preview(shown, grant);
      if (fresh === null) return null;
      if (substance(fresh) !== substance(reviewed)) { review = fresh; notice = { tone: 'problem', text: SKILL_DRAFT_STATUS.changed }; return null; }
      reviewDigest = fresh.reviewDigest;
    }
    const answer = await api.skillLibrary({ action: 'draft-confirm', ...keyOf(shown), grant, reviewDigest });
    if (answer.status === 'review-required') { await stale(shown, answer.message); return null; }
    reset('closed'); draft = null;
    await options.changed({ skillId: answer.skillId });
    return answer.use.state === 'active' ? SKILL_DRAFT_STATUS.savedUse : SKILL_DRAFT_STATUS.saved;
  }

  function noticeLine(): HTMLElement[] {
    if (notice === null) return [];
    const line = el('p', notice.tone === 'problem' ? 'attention-note' : 'field-note', notice.text);
    line.dataset['skillDraftNotice'] = notice.tone; line.setAttribute('role', notice.tone === 'problem' ? 'alert' : 'status');
    return [line];
  }
  function heading(text: string, pending = true): HTMLElement {
    const title = el('h4', undefined, text); title.tabIndex = -1;
    const head = el('div', 'skill-detail-heading');
    head.append(title, ...(pending ? [stateTerm(SKILL_DRAFTS_HEADING, 'attention')] : []));
    return head;
  }
  function labelled(text: string, control: HTMLInputElement | HTMLTextAreaElement, name: string, value: string, store: (next: string) => void): HTMLLabelElement {
    const label = el('label', 'skill-draft-field');
    control.classList.add('ui-input'); control.value = value; control.disabled = busy; control.dataset['skillDraftField'] = name;
    control.addEventListener('input', () => store(control.value));
    label.append(el('span', undefined, text), control);
    return label;
  }
  function createForm(): HTMLElement {
    const article = el('article', 'skill-detail skill-draft'); article.dataset['skillDraftPanel'] = 'create';
    const name = el('input'); name.type = 'text'; name.maxLength = 120;
    const description = el('textarea'); description.rows = 2; description.maxLength = 1000;
    const body = el('textarea', 'skill-draft-text'); body.rows = 10;
    const row = el('div', 'button-row');
    row.append(
      button(SKILL_DRAFT_ACTIONS.startCreate, 'start', 'primary', async () => {
        if (fields.name.trim() === '' || fields.description.trim() === '' || fields.body.trim() === '') { notice = { tone: 'problem', text: SKILL_CREATE_INCOMPLETE }; refocus = '[data-skill-draft-field="name"]'; return null; }
        const made = await api.skillLibrary({ action: 'draft-start', entries: [{ path: 'SKILL.md', text: composeSkillText(fields) }] });
        fields.name = ''; fields.description = ''; fields.body = '';
        openDraft(made);
        await options.changed();
        return SKILL_DRAFT_STATUS.started;
      }),
      button(SKILL_DRAFT_ACTIONS.cancel, 'close', 'quiet', async () => { reset('closed'); options.closed(); }),
    );
    article.append(heading(SKILL_CREATE_HEADING, false), el('p', 'field-note', SKILL_CREATE_NOTE), ...noticeLine(),
      labelled(SKILL_CREATE_FIELDS.name, name, 'name', fields.name, (next) => { fields.name = next; }),
      labelled(SKILL_CREATE_FIELDS.description, description, 'description', fields.description, (next) => { fields.description = next; }),
      labelled(SKILL_CREATE_FIELDS.body, body, 'body', fields.body, (next) => { fields.body = next; }), row);
    return article;
  }

  function files(entries: SkillTextEntries, shown: SkillDraftView): HTMLElement {
    const list = el('ul', 'skill-files');
    for (const [index, entry] of entries.entries()) {
      const item = el('li'); item.dataset['skillDraftFile'] = entry.path; item.dataset['skillDraftFileIndex'] = String(index);
      item.append(el('span', undefined, entry.path), button(opened === entry.path ? SKILL_DRAFT_ACTIONS.hide : SKILL_DRAFT_ACTIONS.read, 'read', 'quiet', async () => {
        opened = opened === entry.path ? null : entry.path; refocus = `[data-skill-draft-file-index="${index}"] button`;
      }));
      if (opened === entry.path) { const text = el('pre', 'skill-file-text', entry.text); text.dataset['skillDraftFileText'] = entry.path; item.append(text); }
      list.append(item);
    }
    list.dataset['skillDraftFiles'] = String(shown.version);
    return list;
  }
  function changeList(changes: readonly ImportedSkillUpdateFileReport[], beside?: (file: ImportedSkillUpdateFileReport, index: number) => HTMLElement[]): HTMLElement {
    const list = el('ul', 'skill-draft-changes');
    for (const [index, file] of changes.entries()) {
      const item = el('li', undefined, `${file.path} · ${skillFileChangeLabel(file)}`);
      item.dataset['skillDraftChange'] = file.path; item.dataset['skillDraftChanged'] = String(file.change !== 'unchanged');
      if (beside !== undefined) { item.dataset['skillDraftChangeIndex'] = String(index); item.append(...beside(file, index)); }
      list.append(item);
    }
    return list;
  }
  /** What saving would make: of a draft the editor began, one line; of a learned one (K7), where it came from and whether it can be saved. */
  function kind(shown: Pick<SkillDraftView, 'source' | 'learned'>, at: 'draft' | 'review'): HTMLElement {
    const base = shown.source === null ? null : options.baseName(shown.source.revisionId);
    return skillLearnedSection(shown, { base, moved, stage: at }) ?? el('p', undefined, skillDraftKindLine(shown, base));
  }
  function versions(shown: SkillDraftView): HTMLElement[] {
    if (shown.version === 1) return [];
    const list = el('ul', 'skill-draft-versions');
    const first = Math.max(1, shown.version - versionsShown);
    for (let version = shown.version - 1; version >= first; version -= 1) {
      const item = el('li'); item.dataset['skillDraftEarlier'] = String(version);
      item.append(el('span', undefined, `第 ${version} 版`),
        button(SKILL_DRAFT_ACTIONS.view, 'view-version', 'quiet', async () => {
          const view = await api.skillLibrary({ action: 'draft-view', draftId: shown.draftId, version });
          earlier = { version, view, changes: earlier?.version === version ? earlier.changes : null }; refocus = '[data-skill-draft-earlier-view] h5';
        }),
        button(SKILL_DRAFT_ACTIONS.compare, 'compare-version', 'quiet', async () => {
          const { changes } = await api.skillLibrary({ action: 'draft-compare', ...keyOf(shown), earlierVersion: version });
          earlier = { version, view: earlier?.version === version ? earlier.view : null, changes }; refocus = '[data-skill-draft-earlier-view] h5';
        }),
        button(SKILL_DRAFT_ACTIONS.restore, 'restore-version', 'quiet', async () => {
          openDraft(await api.skillLibrary({ action: 'draft-restore', ...keyOf(shown), earlierVersion: version }));
          await options.changed();
          return SKILL_DRAFT_STATUS.restored;
        }));
      list.append(item);
    }
    const nodes: HTMLElement[] = [el('h5', undefined, '草稿的版本'), el('p', 'field-note', '每次修改都记为草稿的一个新版本；恢复也是新增一版，不会抹掉之后的版本。'), list];
    if (first > 1) nodes.push(button(SKILL_DRAFT_ACTIONS.olderVersions, 'older-versions', 'quiet', async () => { versionsShown += VERSIONS_SHOWN; refocus = `[data-skill-draft-earlier="${first - 1}"] button`; }));
    if (earlier !== null) {
      const { version, view, changes } = earlier;
      const section = el('section', 'skill-draft-earlier'); section.dataset['skillDraftEarlierView'] = String(version);
      const title = el('h5', undefined, view === null ? `第 ${version} 版` : skillDraftVersionLine(view)); title.tabIndex = -1;
      section.append(title);
      if (changes !== null) section.append(el('p', 'field-note', `当前第 ${shown.version} 版和第 ${version} 版相比：`), changeList(changes));
      for (const entry of view?.entries ?? []) {
        const member = el('details'); member.dataset['skillDraftEarlierFile'] = entry.path;
        member.append(el('summary', undefined, entry.path), el('pre', 'skill-file-text', entry.text));
        section.append(member);
      }
      section.append(button(SKILL_DRAFT_ACTIONS.closeVersion, 'close-version', 'quiet', async () => { earlier = null; refocus = `[data-skill-draft-earlier="${version}"] button`; }));
      nodes.push(section);
    }
    return nodes;
  }
  function draftView(shown: SkillDraftView): HTMLElement {
    const article = el('article', 'skill-detail skill-draft');
    article.dataset['skillDraftPanel'] = 'draft'; article.dataset['skillDraft'] = shown.draftId; article.dataset['skillDraftVersion'] = String(shown.version);
    article.dataset['skillDraftSource'] = shown.source?.kind ?? 'create';
    article.append(heading(skillDraftName(shown)), el('p', 'skill-upstream-text', shown.description), kind(shown, 'draft'),
      el('p', 'field-note', `${skillDraftVersionLine(shown)}。${SKILL_DRAFTS_NOTE}`), ...noticeLine(), el('h5', undefined, '草稿的文字'), files(shown.entries, shown));
    const row = el('div', 'button-row');
    row.append(
      button(SKILL_DRAFT_ACTIONS.revise, 'revise', 'secondary', async () => {
        rows = shown.entries.map(({ path, text }) => ({ path, text, fixed: isSkillFile(path) })); stage = 'edit'; notice = null;
      }),
      // K7: a learned draft that cannot be saved now offers no preview. It is asked about again, and reviewed only when the service will.
      skillLearnedBlocked(shown, moved) ? button(SKILL_LEARNED_ACTIONS.recheck, 'recheck', 'primary', async () => {
        const read = await reread(shown);
        if (read === null) return;
        review = read; stage = 'review'; notice = { tone: 'info', text: SKILL_LEARNED_STATUS.holds }; mode = null; scope = null; scopeBooks.clear();
      }) : button(SKILL_DRAFT_ACTIONS.review, 'review', 'primary', async () => {
        const read = await preview(shown, null);
        if (read === null) return null;
        review = read; stage = 'review'; notice = null; mode = null; scope = null; scopeBooks.clear();
        return SKILL_DRAFT_STATUS.previewed;
      }),
      button(SKILL_DRAFT_ACTIONS.discard, 'discard', 'quiet', async () => { discarding = true; refocus = '[data-skill-draft-action="confirm-discard"]'; }),
      button(SKILL_DRAFT_ACTIONS.close, 'close', 'quiet', async () => { reset('closed'); draft = null; options.closed(); }),
    );
    article.append(row);
    if (discarding) {
      const ask = el('div', 'attention-note skill-draft-discard'); ask.setAttribute('role', 'alert');
      ask.append(el('p', undefined, SKILL_DISCARD_NOTE),
        button(SKILL_DRAFT_ACTIONS.confirmDiscard, 'confirm-discard', 'secondary', async () => {
          await api.skillLibrary({ action: 'draft-discard', ...keyOf(shown) });
          reset('closed'); draft = null;
          await options.changed();
          options.closed();
          return SKILL_DRAFT_STATUS.discarded;
        }),
        button(SKILL_DRAFT_ACTIONS.cancel, 'keep', 'quiet', async () => { discarding = false; refocus = '[data-skill-draft-action="discard"]'; }));
      article.append(ask);
    }
    article.append(...versions(shown));
    return article;
  }
  function editor(shown: SkillDraftView): HTMLElement {
    const article = el('article', 'skill-detail skill-draft'); article.dataset['skillDraftPanel'] = 'edit'; article.dataset['skillDraft'] = shown.draftId;
    article.append(heading(`${SKILL_DRAFT_ACTIONS.revise} · ${skillDraftName(shown)}`), el('p', 'field-note', SKILL_EDITOR_NOTE), ...noticeLine());
    for (const [index, row] of rows.entries()) {
      const member = el('fieldset', 'skill-draft-file-edit'); member.dataset['skillDraftRow'] = String(index);
      member.append(el('legend', undefined, row.fixed ? row.path : `参考文件 ${index + 1}`));
      if (!row.fixed) {
        const path = el('input'); path.type = 'text'; path.maxLength = 240; path.placeholder = SKILL_EDITOR_PATH;
        member.append(labelled('文件路径', path, 'path', row.path, (next) => { row.path = next; }));
      }
      const text = el('textarea', 'skill-draft-text'); text.rows = row.fixed ? 14 : 8;
      member.append(labelled(row.fixed ? '说明与正文' : '内容', text, 'text', row.text, (next) => { row.text = next; }));
      if (!row.fixed) member.append(button(SKILL_DRAFT_ACTIONS.removeFile, 'remove-file', 'quiet', async () => { rows.splice(index, 1); refocus = '[data-skill-draft-action="add-file"]'; }));
      article.append(member);
    }
    const row = el('div', 'button-row');
    row.append(
      button(SKILL_DRAFT_ACTIONS.addFile, 'add-file', 'quiet', async () => { rows.push({ path: '', text: '', fixed: false }); refocus = `[data-skill-draft-row="${rows.length - 1}"] [data-skill-draft-field="path"]`; }),
      button(SKILL_DRAFT_ACTIONS.saveRevision, 'save-revision', 'primary', async () => {
        const next = await api.skillLibrary({ action: 'draft-revise', ...keyOf(shown), change: 'revise', entries: rows.map(({ path, text }) => ({ path: path.trim(), text })) });
        openDraft(next);
        await options.changed();
        return SKILL_DRAFT_STATUS.revised;
      }),
      button(SKILL_DRAFT_ACTIONS.cancel, 'cancel-edit', 'quiet', async () => { openDraft(shown); }),
    );
    article.append(row);
    return article;
  }
  function useForm(reviewed: SkillDraftReview): HTMLElement {
    const form = el('fieldset', 'skill-use-form'); form.dataset['skillDraftUse'] = 'form';
    form.append(el('legend', undefined, SKILL_REVIEW_USE_HEADING), el('p', 'field-note', SKILL_REVIEW_USE_NOTE));
    const { manualOnly, omissions } = reviewed.compatibility;
    const modes = el('div', 'skill-use-choices'); modes.setAttribute('role', 'radiogroup'); modes.setAttribute('aria-label', '使用方式');
    for (const value of ['automatic', 'manual'] as const) {
      const label = el('label');
      const radio = el('input'); radio.type = 'radio'; radio.name = `${panel}-mode`; radio.value = value; radio.dataset['skillDraftMode'] = value;
      radio.checked = mode === value; radio.disabled = busy || (value === 'automatic' && manualOnly);
      radio.addEventListener('change', () => { if (radio.checked) mode = value; });
      label.append(radio, el('span', undefined, SKILL_MODE_LABELS[value]), el('small', undefined, SKILL_MODE_NOTES[value]));
      modes.append(label);
    }
    form.append(modes);
    if (manualOnly) form.append(el('p', 'field-note', SKILL_MANUAL_ONLY_NOTE));
    const scopes = el('div', 'skill-use-choices'); scopes.setAttribute('role', 'radiogroup'); scopes.setAttribute('aria-label', '适用图书');
    for (const value of ['all-books', 'books'] as const) {
      const label = el('label');
      const radio = el('input'); radio.type = 'radio'; radio.name = `${panel}-scope`; radio.value = value; radio.dataset['skillDraftScope'] = value;
      radio.checked = scope === value; radio.disabled = busy;
      radio.addEventListener('change', () => {
        if (!radio.checked) return;
        scope = value; render();
        root.querySelector<HTMLElement>(`[data-skill-draft-scope="${value}"]`)?.focus();
      });
      label.append(radio, el('span', undefined, SKILL_SCOPE_LABELS[value]));
      scopes.append(label);
    }
    form.append(scopes);
    if (scope === 'books') {
      const { items, more } = options.books();
      const choices = el('div', 'skill-use-books');
      for (const book of items) {
        const label = el('label');
        const box = el('input', 'ui-checkbox'); box.type = 'checkbox'; box.dataset['skillDraftBook'] = book.bookId;
        box.checked = scopeBooks.has(book.bookId); box.disabled = busy;
        box.addEventListener('change', () => { if (box.checked) scopeBooks.add(book.bookId); else scopeBooks.delete(book.bookId); });
        label.append(box, el('span', undefined, `《${book.title}》`));
        choices.append(label);
      }
      if (items.length === 0) choices.append(el('p', 'field-note', '还没有图书。'));
      form.append(choices);
      if (more) form.append(button(SKILL_INSTALL_ACTIONS.moreBooks, 'more-books', 'quiet', async () => { await options.moreBooks(); refocus = '[data-skill-draft-action="more-books"], [data-skill-draft-scope="books"]'; }));
    }
    if (omissions.length > 0) form.append(el('p', 'field-note', SKILL_REVIEW_OMISSIONS_ACCEPT));
    return form;
  }
  function reviewView(shown: SkillDraftView, reviewed: SkillDraftReview): HTMLElement {
    const { compatibility } = reviewed;
    const usable = compatibility.verdict === 'compatible' || compatibility.verdict === 'partial';
    const article = el('article', 'skill-detail skill-draft');
    article.dataset['skillDraftPanel'] = 'review'; article.dataset['skillDraft'] = shown.draftId; article.dataset['skillDraftVersion'] = String(shown.version);
    article.dataset['skillVerdict'] = compatibility.verdict;
    const head = heading(`${SKILL_REVIEW_HEADING} · ${skillDraftName(reviewed.draft)}`);
    head.append(stateTerm(compatibility.label, skillVerdictTone(compatibility.verdict)));
    const learned = reviewed.draft.learned !== null;
    article.append(head, el('p', 'skill-upstream-text', reviewed.draft.description), kind(reviewed.draft, 'review'));
    const current = skillReviewCurrentLine(reviewed.current, shown.source?.kind === 'edit');
    if (current !== null) { const line = el('p', 'skill-authorization', current); line.dataset['skillDraftCurrent'] = reviewed.current?.state ?? ''; article.append(line); }
    if (reviewed.origin !== null) article.append(el('p', 'field-note', `原来的来源：${skillOriginLine(reviewed.origin)}`));
    // K7: what was suggested is read beside what is kept before it is confirmed, file by file.
    const texts = (file: ImportedSkillUpdateFileReport, index: number): HTMLElement[] => skillLearnedFileNodes(reviewed, file, compared.has(index), (label) =>
      button(label, 'compare-file', 'quiet', async () => { if (!compared.delete(index)) compared.add(index); refocus = `[data-skill-draft-change-index="${index}"] button`; }));
    article.append(...noticeLine(), el('h5', undefined, reviewed.base === null ? '会保存的文件' : '和原来的版本相比'), changeList(reviewed.changes, learned ? texts : undefined));
    if (compatibility.blocking.length > 0) article.append(el('h5', undefined, '不能使用的原因'), lines('skill-findings', compatibility.blocking.map((finding) => finding.message)));
    if (compatibility.omissions.length > 0) article.append(el('h5', undefined, '会缺少的内容'), lines('skill-findings', compatibility.omissions.map((finding) => finding.message)));
    if (compatibility.tools.length > 0) article.append(el('p', 'field-note', `需要的工具：${compatibility.tools.map(skillToolLine).join('；')}`));
    article.append(el('h5', undefined, '使用限制'), lines('skill-limits', compatibility.limits));
    const row = el('div', 'button-row');
    if (usable) {
      article.append(useForm(reviewed));
      row.append(button(SKILL_DRAFT_ACTIONS.saveOnly, 'save', 'primary', () => confirm(shown, reviewed, false)),
        button(SKILL_DRAFT_ACTIONS.saveUse, 'save-use', 'secondary', () => confirm(shown, reviewed, true)));
    } else { const blocked = el('p', 'attention-note', SKILL_REVIEW_BLOCKED); blocked.dataset['skillDraftBlocked'] = 'true'; article.append(blocked); }
    row.append(button(SKILL_DRAFT_ACTIONS.backToDraft, 'back', 'quiet', async () => { openDraft(shown); }));
    article.append(row);
    return article;
  }
  function render(): void {
    root.dataset['skillDrafts'] = stage;
    if (stage === 'create') root.replaceChildren(createForm());
    else if (draft === null || stage === 'closed') root.replaceChildren();
    else if (stage === 'edit') root.replaceChildren(editor(draft));
    else if (stage === 'review' && review !== null) root.replaceChildren(reviewView(draft, review));
    else root.replaceChildren(draftView(draft));
  }
  render();
  return {
    get shown(): boolean { return stage !== 'closed'; },
    get draft(): SkillDraftView | null { return stage === 'closed' || stage === 'create' ? null : draft; },
    present(next): void { openDraft(next); render(); },
    async reload(): Promise<void> {
      if (busy || draft === null || stage === 'closed' || stage === 'create') return;
      busy = true; render();
      try { await reread(draft); } catch (error) { notice = { tone: 'problem', text: errorMessage(error, '无法处理这份草稿。') }; }
      busy = false;
      if (root.isConnected) render();
    },
    create(): void { reset('create'); draft = null; render(); root.querySelector<HTMLElement>('[data-skill-draft-field="name"]')?.focus(); },
    start: (source) => act(async () => {
      openDraft(await api.skillLibrary({ action: 'draft-start', source }));
      await options.changed();
      return SKILL_DRAFT_STATUS.started;
    }),
    show: (key) => act(async () => { openDraft(await api.skillLibrary({ action: 'draft-view', draftId: key.draftId, version: key.version })); }),
    close(): void { reset('closed'); draft = null; render(); },
  };
}
