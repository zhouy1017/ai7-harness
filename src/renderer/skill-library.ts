import type {
  BookSummaryCursor, BookSummaryProjection, ImportedSkillAcquisitionProjection, RendererApi, SkillDetail, SkillDraftKey, SkillDraftSummary, SkillLibraryEntry, SkillLibraryFilter, SkillLibraryPage,
  SkillUseMode, SkillUseScope,
} from '../shared/protocol.js';
import type { SkillHandoff } from '../shared/protocol/skill-writing.js';
import { filterChoices, stateTerm } from './components/controls.js';
import { mountSkillVersions } from './imported-skills.js';
import { reportResult } from './notifications.js';
import { SKILL_TALK_HANDOFF_CLOSED, SKILL_TALK_HANDOFF_SINGLE, SKILL_TALK_HANDOFF_UNUSABLE } from './skill-conversation-labels.js';
import { mountSkillConversation, skillDraftHandoff } from './skill-conversation.js';
import { skillLearnedEntry } from './skill-draft-learning.js';
import { mountSkillDrafts } from './skill-drafts.js';
import { mountSkillExport } from './skill-export.js';
import { mountSkillInstall, type SkillInstallCard } from './skill-install.js';
import {
  SKILL_FILTERS, SKILL_INSTALL_ACTIONS, SKILL_LIBRARY_EMPTY, SKILL_LIBRARY_FILTER_EMPTY, SKILL_MANUAL_ONLY_NOTE, SKILL_MODE_LABELS, SKILL_MODE_NOTES, SKILL_SCOPE_LABELS,
  shortCommit, skillAuthorizationLine, skillEarlierBooksLine, skillFileLine, skillOriginLine, skillToolLine, skillUpdatesLine, skillUseTone, skillVerdictTone,
} from './skill-library-labels.js';
import {
  SKILL_DRAFT_ACTIONS, SKILL_DRAFT_SEARCH, SKILL_DRAFTS_HEADING, SKILL_DRAFTS_NOTE, SKILL_EXPORT_ACTIONS, SKILL_MANAGE_HEADING, SKILL_MANAGE_NOTE, SKILL_VIEW_EMPTY, skillBaseDraftsLine, skillDraftKindLine,
  skillDraftName, skillDraftVersionLine, skillRetiredLine, skillViewChoices, skillWhenLine, type SkillLibraryView,
} from './skill-management-labels.js';
import { mountSkillRetirement } from './skill-retire.js';
import { technicalDisclosure } from './technical-layer.js';

type VersionsApi = Parameters<typeof mountSkillVersions>[0]['api'];
interface Options {
  readonly root: HTMLElement;
  readonly api: Pick<RendererApi, 'skillLibrary' | 'listBooks' | 'importSkillPackage' | 'validateImportedSkill' | 'installImportedSkill'> & VersionsApi;
  setStatus(text: string, tone?: 'busy' | 'success' | 'error'): void;
  errorMessage(error: unknown, fallback: string): string;
  /** The Skill to show once the list is read (the one an installation elsewhere just added). */
  readonly focusSkillId?: string | null;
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
let pages = 0;

/**
 * 知识库 › 技能库 (Issue #1772, K3): every Skill AI7 keeps, found by name, state and the Book it is used for; what each one is, where it
 * came from, whether tasks use it, and what it goes without. Keeping a Skill permits nothing: a task uses it only after the editor
 * enabled this exact version here, for all Books or the ones they name, automatically or only when they name it. An enabling an
 * earlier AI7 recorded is shown as a hint and never counts. Versions, updates from a file and the way back keep their own records
 * (`mountSkillVersions`); a Skill from GitHub is installed and updated through the shared card (`mountSkillInstall`).
 *
 * K5: the collections (全部, 官方内置, 我的技能, 外部导入) count kept Skills only, and 待确认草稿 lists what is not a Skill yet
 * (`mountSkillDrafts`). A kept Skill is edited or copied through a draft and deleted after its effects were shown (`mountSkillRetirement`).
 * K7: a draft background learning proposed waits in the same list, marked as a suggestion; opening it reads it and nothing else.
 * K5f: what the editor asks in their own words (`mountSkillConversation`) is about whatever is open here. What it writes is a draft
 * shown in the same draft panel, and what already has a preview on this page is handed to that preview.
 */
export function mountSkillLibrary({ root, api, setStatus, errorMessage, focusSkillId = null }: Options): { load(): Promise<void> } {
  const page = `skill-library-${pages += 1}`;
  let view: SkillLibraryView = 'all';
  let counts: SkillLibraryPage['counts'] | null = null;
  let draftEntries: SkillDraftSummary[] = [];
  /** The drafts that start from the version on show. */
  let baseDrafts: SkillDraftSummary[] = [];
  let retireRoot: HTMLElement | null = null;
  let retirement: ReturnType<typeof mountSkillRetirement> | null = null;
  let filter: SkillLibraryFilter = 'all';
  let query = '';
  let bookFilter = '';
  let entries: SkillLibraryEntry[] = [];
  let nextBefore: string | null = null;
  let github: SkillLibraryPage['github'] | null = null;
  let listRun = 0;
  let detail: SkillDetail | null = null;
  let mode: SkillUseMode | null = null;
  let scope: SkillUseScope['kind'] | null = null;
  const scopeBooks = new Set<string>();
  let opened: { readonly path: string; readonly text: string } | null = null;
  let books: BookSummaryProjection[] = [];
  let booksAfter: BookSummaryCursor | null = null;
  let acquisition: ImportedSkillAcquisitionProjection | null = null;
  let busy = false;
  let versionsRoot: HTMLElement | null = null;
  let updateRoot: HTMLElement | null = null;
  let updateCard: SkillInstallCard | null = null;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;

  root.classList.add('skill-library');
  const installRoot = el('section', 'skill-library-install');
  const install = mountSkillInstall({
    root: installRoot, api, setStatus, errorMessage,
    installed: (items) => { void readList().then(() => items.length === 1 ? openSkill(items[0]!.skillId) : undefined).catch(() => undefined); },
    open: (skillId) => { void act(() => openSkill(skillId)); },
  });
  const local = el('section', 'skill-library-local');
  const talkRoot = el('section', 'skill-library-conversation');
  const search = el('input', 'ui-input'); search.type = 'search'; search.dataset['skillLibraryField'] = 'query';
  search.setAttribute('aria-label', '查找技能');
  search.addEventListener('input', (event) => {
    if ((event as InputEvent).isComposing) return;
    if (searchTimer !== undefined) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { query = search.value.trim(); void readList().catch(report); }, 200);
  });
  const bookSelect = el('select', 'ui-input'); bookSelect.dataset['skillLibraryField'] = 'book'; bookSelect.setAttribute('aria-label', '适用图书');
  bookSelect.addEventListener('change', () => { bookFilter = bookSelect.value; void readList().catch(report); });
  const toolbar = el('div', 'skill-library-toolbar');
  const states = filterChoices({ label: '状态', choices: SKILL_FILTERS, value: filter, change: (value) => { filter = value as SkillLibraryFilter; void readList().catch(report); } });
  states.dataset['skillLibraryField'] = 'filter';
  toolbar.append(search, states, bookSelect);
  const listNode = el('ul', 'skill-library-list');
  const listFoot = el('div', 'skill-library-foot');
  const detailNode = el('div', 'skill-library-detail');
  const draftNode = el('div', 'skill-library-draft');
  const heading = el('h3'); heading.tabIndex = -1;
  let collections = el('div');
  root.replaceChildren(installRoot, local, talkRoot, heading, collections, toolbar, listNode, listFoot, detailNode, draftNode);
  const closeDetail = (): void => { detail = null; versionsRoot = null; updateRoot = null; updateCard = null; opened = null; baseDrafts = []; retireRoot = null; retirement = null; };
  /** K7: the name of the kept Skill a version belongs to, kept once known: a learned draft names the Skill it suggests changing. */
  const baseNames = new Map<string, string>();
  function baseName(revisionId: string): string | null {
    const name = entries.find((entry) => entry.revisionId === revisionId)?.name ?? (detail?.revisionId === revisionId ? detail.name : null);
    if (name !== null) baseNames.set(revisionId, name);
    return name ?? baseNames.get(revisionId) ?? null;
  }
  /** That Skill may not be on the part of the list that was read: its name is then asked for, once. Nothing but the name is taken. */
  async function nameTargets(pending: readonly SkillDraftSummary[]): Promise<void> {
    await Promise.all(pending.map(async ({ learned, source }) => {
      if (learned === null || source === null || baseName(source.revisionId) !== null) return;
      const name = (await api.inspectImportedSkills({ revisionId: source.revisionId, before: null }).catch(() => null))?.revision?.name;
      if (name !== undefined) baseNames.set(source.revisionId, name);
    }));
  }
  const drafts = mountSkillDrafts({
    root: draftNode, api, setStatus, errorMessage,
    books: () => ({ items: books, more: booksAfter !== null }),
    moreBooks: () => readBooks(true),
    baseName,
    changed: async (saved) => {
      await readList();
      if (saved !== undefined) await openSkill(saved.skillId);
      else if (detail !== null) { baseDrafts = await readBaseDrafts(detail.revisionId); renderDetail(); }
      talk.refresh();
    },
    closed: () => { talk.refresh(); heading.focus(); },
  });
  const talk = mountSkillConversation({
    root: talkRoot, api, setStatus, errorMessage,
    subject: () => {
      const { draft } = drafts;
      if (draft !== null) return { kind: 'draft', draftId: draft.draftId, version: draft.version, name: skillDraftName(draft), learned: draft.learned !== null };
      if (drafts.shown) return { kind: 'new' };
      return detail === null ? null : { kind: 'skill', skillId: detail.skillId, revisionId: detail.revisionId, name: detail.name };
    },
    // One thing is open at a time: the draft takes the place of the Skill it was written from, as 编辑 and 复制 do.
    drafted: async (draft) => { closeDetail(); drafts.present(draft); renderDetail(); await readList().catch(report); },
    openDraft: (key) => { void act(() => openDraft(key)); },
    stale: async () => { if (drafts.draft !== null) { await drafts.reload(); talk.refresh(); } else await refresh(); },
    handoff,
  });
  const exportRoot = el('div', 'skill-export-slot');
  const exporting = mountSkillExport({
    root: exportRoot, api, shown: () => detail, errorMessage, changed: refresh,
    cancelled: () => detailNode.querySelector<HTMLElement>('[data-skill-action="export"]')?.focus(),
  });

  function report(error: unknown): void { if (root.isConnected) setStatus(errorMessage(error, '无法读取技能库。'), 'error'); }
  const button = (label: string, action: string, className: string, run: () => Promise<string | null | void>): HTMLButtonElement => {
    const node = el('button', `btn ${className}`, label); node.type = 'button'; node.dataset['skillAction'] = action;
    node.disabled = busy; node.addEventListener('click', () => void act(run));
    return node;
  };
  /** `run` answers the status line to show, or nothing when nothing changed. */
  async function act(run: () => Promise<string | null | void>): Promise<void> {
    if (busy) return;
    busy = true; render();
    try { const done = await run(); if (typeof done === 'string') reportResult(setStatus, done); }
    catch (error) { setStatus(errorMessage(error, '无法处理这个技能。'), 'error'); }
    finally { busy = false; if (root.isConnected) render(); }
  }
  async function readBooks(more = false): Promise<void> {
    const next = await api.listBooks({ after: more ? booksAfter : null });
    books = more ? [...books, ...next.items] : [...next.items]; booksAfter = next.nextCursor;
    const chosen = bookFilter;
    bookSelect.replaceChildren(...[['', '全部图书'] as const, ...books.map((book) => [book.bookId, `用于《${book.title}》`] as const)].map(([value, label]) => {
      const option = el('option', undefined, label); option.value = value; return option;
    }));
    bookSelect.value = chosen;
  }
  async function readList(more = false): Promise<void> {
    const mine = listRun += 1;
    const words = query === '' ? {} : { query };
    // A draft is no Skill and has its own list. The totals come with any listing, so 待确认草稿 asks for the collection that holds none.
    const [next, pending] = await Promise.all([
      api.skillLibrary(view === 'pending' ? { action: 'list', collection: 'built-in' } : {
        action: 'list', collection: view, filter, ...words, ...(bookFilter === '' ? {} : { bookId: bookFilter }), ...(more && nextBefore !== null ? { before: nextBefore } : {}),
      }),
      view === 'pending' ? api.skillLibrary({ action: 'draft-list', ...words }) : null,
    ]);
    if (pending !== null) await nameTargets(pending.drafts);
    if (mine !== listRun || !root.isConnected) return;
    counts = next.counts; github = next.github;
    if (pending === null) { entries = more ? [...entries, ...next.skills] : [...next.skills]; nextBefore = next.nextBefore; }
    else { draftEntries = [...pending.drafts]; nextBefore = null; }
    install.available(next.github);
    renderList();
  }
  const readBaseDrafts = async (revisionId: string): Promise<SkillDraftSummary[]> =>
    (await api.skillLibrary({ action: 'draft-list' }).catch(() => ({ drafts: [] }))).drafts.filter((draft) => draft.source?.revisionId === revisionId);
  /** The form starts from what the editor last confirmed for this Skill, and from nothing when they never did. */
  function show(next: SkillDetail): void {
    const same = detail?.skillId === next.skillId;
    // Another version has other files: what was open of the earlier one is put away.
    if (detail?.revisionId !== next.revisionId) opened = null;
    detail = next;
    // An author who asks for 仅在指定时使用 leaves one way to use it; everything else is the editor's to choose.
    mode = next.manualOnly ? 'manual' : next.use.mode;
    scope = next.use.scope?.kind ?? null;
    scopeBooks.clear();
    if (next.use.scope?.kind === 'books') for (const book of next.scopeBooks) scopeBooks.add(book.bookId);
    if (!same) { opened = null; versionsRoot = null; updateRoot = null; updateCard = null; retireRoot = null; retirement = null; }
  }
  async function openSkill(skillId: string): Promise<void> {
    const next = await api.skillLibrary({ action: 'inspect', skillId });
    const pending = await readBaseDrafts(next.revisionId);
    if (!root.isConnected) return;
    show(next); baseDrafts = pending;
    // One thing is open at a time: a draft on show is put away, and stays in 待确认草稿.
    drafts.close();
    renderList(); renderDetail();
    detailNode.querySelector<HTMLElement>('[data-skill-detail] h4')?.focus();
  }
  /** The open Skill again, and its line in the list, after something about it changed. */
  async function refresh(): Promise<void> {
    if (detail === null) return;
    const next = await api.skillLibrary({ action: 'inspect', skillId: detail.skillId });
    const pending = await readBaseDrafts(next.revisionId);
    if (!root.isConnected) return;
    show(next); baseDrafts = pending;
    await readList();
    renderDetail();
  }
  /** 编辑 or 复制: the text of the version on show becomes a draft, which opens in its place. The Skill itself is untouched. */
  async function startDraft(kind: 'edit' | 'copy', shown: SkillDetail): Promise<void> {
    await drafts.start({ kind, revisionId: shown.revisionId });
    if (drafts.shown) { closeDetail(); renderList(); }
  }
  async function openDraft(draft: SkillDraftKey): Promise<void> {
    await drafts.show(draft);
    if (drafts.shown) { closeDetail(); renderList(); renderDetail(); }
  }
  /**
   * 从本机导入 (ADR 0090 §2; Issue #1410 item 27): the package picked in the system's own dialog is kept and checked in one step.
   * Nothing in it runs, and keeping it enables nothing: the Skill opens with its use still to confirm.
   */
  async function importLocal(kind: 'zip' | 'directory'): Promise<string | null> {
    const read = await api.importSkillPackage({ kind });
    if (read === null || !root.isConnected) return null;
    acquisition = null;
    const reopen = async (revisionId: string): Promise<void> => {
      const skillId = (await api.inspectImportedSkills({ revisionId, before: null })).revision?.skillId;
      await readList();
      if (skillId !== undefined) await openSkill(skillId);
    };
    if (read.acquisition.keptRevisionId !== null) { await reopen(read.acquisition.keptRevisionId); return '这些内容已经保存过，没有新增记录。'; }
    if (!read.acquisition.keepable) { acquisition = read.acquisition; return '所选内容不能作为技能保存。'; }
    const kept = await api.importSkillPackage({ keep: read.acquisition.acquisitionId });
    if (kept?.revision == null || !root.isConnected) return null;
    let revision = await api.validateImportedSkill({ revisionId: kept.revision.revisionId });
    if (revision.state === 'validated') revision = await api.installImportedSkill({ revisionId: revision.revisionId, previewDigest: revision.previewDigest });
    await reopen(revision.revisionId);
    return '已导入技能。启用后任务才会使用它。';
  }
  /**
   * Words that ask for something this page already previews before doing: the installation card takes them as written, and for the
   * Skill or draft that is open the existing control is started or given the focus. Nothing is changed by getting there.
   */
  function handoff(to: SkillHandoff, text: string): true | string {
    if (to === 'install') return install.request(text) || SKILL_TALK_HANDOFF_CLOSED.install;
    if (drafts.draft !== null) return skillDraftHandoff(draftNode, to);
    const shown = detail;
    if (shown === null) return SKILL_TALK_HANDOFF_CLOSED[to];
    const focus = (selector: string, otherwise: string): true | string => {
      const control = detailNode.querySelector<HTMLElement>(selector);
      if (control === null) return otherwise;
      control.focus();
      return true;
    };
    if (to === 'retire') { void retirement?.open(); return true; }
    if (to === 'export') return shown.verdict === 'compatible' || shown.verdict === 'partial' ? (exporting.open(), true) : SKILL_TALK_HANDOFF_UNUSABLE;
    if (to === 'use') return focus('[data-skill-field="mode"]', SKILL_TALK_HANDOFF_UNUSABLE);
    if (to === 'check-update') {
      if (shown.origin.kind !== 'github') return focus('[data-skill-action="check-update"]', SKILL_TALK_HANDOFF_CLOSED[to]);
      if (github?.available === false) return github.message ?? SKILL_TALK_HANDOFF_CLOSED[to];
      void act(async () => { await updateCard?.checkUpdate(shown.skillId); });
      return true;
    }
    return focus('[data-skill-action="inspect-revision"], [data-skill-action="rollback"], [data-skill-action="open-candidate"]', SKILL_TALK_HANDOFF_SINGLE);
  }
  async function optIn(shown: SkillDetail): Promise<string | null> {
    if (mode === null || scope === null || (scope === 'books' && scopeBooks.size === 0)) { setStatus('请先选择使用方式和适用图书。', 'error'); return null; }
    try {
      show(await api.skillLibrary({
        action: 'opt-in', skillId: shown.skillId, revisionId: shown.revisionId, reviewDigest: shown.reviewDigest, mode,
        scope: scope === 'books' ? { kind: 'books', bookIds: [...scopeBooks] } : { kind: 'all-books' },
        acceptedOmissions: shown.compatibility.omissions.map((finding) => finding.message),
      }));
    } catch (error) {
      // What was on screen is no longer what is kept: show the current state, which the editor confirms afresh.
      await refresh().catch(() => undefined);
      throw error;
    }
    await readList();
    return detail === null ? null : skillAuthorizationLine(detail);
  }
  async function withdraw(shown: SkillDetail): Promise<string> {
    show(await api.skillLibrary({ action: 'withdraw', skillId: shown.skillId }));
    await readList();
    return '已停用：任务不再使用这个技能。';
  }

  function renderLocal(): void {
    const row = el('div', 'button-row');
    row.append(button('导入技能包…', 'import', 'quiet', () => importLocal('zip')), button('从文件夹导入…', 'import-directory', 'quiet', () => importLocal('directory')),
      button(SKILL_DRAFT_ACTIONS.create, 'create', 'quiet', async () => { closeDetail(); drafts.create(); }));
    local.replaceChildren(el('p', 'field-note', '也可以从本机导入技能包或文件夹，或自己写一个。导入只保存文字内容，不运行任何内容。'), row);
    if (acquisition === null) return;
    const read = acquisition;
    const panel = el('article', 'skill-acquisition'); panel.dataset['skillAcquisition'] = read.acquisitionId;
    panel.append(el('h4', undefined, `${read.name} · 不能保存`), el('p', undefined, '所选内容里没有 SKILL.md，不是技能包。'));
    for (const problem of read.problems) panel.append(el('p', undefined, problem));
    const technical = el('details'); technical.append(el('summary', undefined, '查看技术详情'), el('p', undefined, `来源：${read.sourcePath}`), el('p', undefined, `内容 SHA-256 ${read.contentSha256}`));
    panel.append(technicalDisclosure(technical), button('关闭', 'discard', 'quiet', async () => { acquisition = null; return null; }));
    local.append(panel);
  }
  /** The collections with their counts, drawn again whenever the totals may have moved; the focus stays on the one chosen. */
  function renderCollections(): void {
    const focused = collections.contains(document.activeElement);
    const next = filterChoices({ label: '分类', choices: skillViewChoices(counts), value: view, change: (value) => { view = value as SkillLibraryView; void readList().catch(report); } });
    next.dataset['skillLibraryField'] = 'collection';
    collections.replaceWith(next); collections = next;
    if (focused) next.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
    heading.textContent = view === 'pending' ? SKILL_DRAFTS_HEADING : '已有的技能';
    search.placeholder = view === 'pending' ? SKILL_DRAFT_SEARCH : '按名称或来源查找';
    // A draft has no state of use and no Book: only the words apply to it.
    states.hidden = view === 'pending'; bookSelect.hidden = view === 'pending';
    root.dataset['skillView'] = view;
  }
  function draftItem(draft: SkillDraftSummary): HTMLElement {
    const item = el('li', 'skill-library-entry skill-draft-entry');
    item.dataset['skillDraftId'] = draft.draftId; item.dataset['skillDraftVersion'] = String(draft.version); item.dataset['skillDraftSource'] = draft.source?.kind ?? 'create';
    const words = el('div', 'skill-library-entry-words');
    words.append(el('strong', undefined, skillDraftName(draft)), el('span', 'skill-upstream-text', draft.description), el('small', undefined, skillDraftVersionLine(draft)));
    const pills = el('div', 'skill-library-entry-state');
    pills.append(stateTerm(SKILL_DRAFTS_HEADING, 'attention'));
    // K7: a draft background learning proposed says so, and whether it would add a Skill or change a kept one.
    const learned = skillLearnedEntry(draft, draft.source === null ? null : baseName(draft.source.revisionId));
    if (learned !== null && draft.learned !== null) {
      item.dataset['skillDraftLearned'] = draft.source?.kind === 'edit' ? 'merge' : 'new'; item.dataset['skillDraftEligible'] = String(draft.learned.eligible);
      const line = el('small', undefined, learned.line); line.dataset['skillDraftLearnedLine'] = 'true';
      words.append(line);
      pills.append(...learned.pills.map(([label, tone]) => stateTerm(label, tone)));
    }
    item.append(words, pills, button(SKILL_DRAFT_ACTIONS.open, 'open-draft', 'quiet', () => openDraft(draft)));
    return item;
  }
  function renderList(): void {
    renderCollections();
    if (view === 'pending') {
      listNode.replaceChildren(...draftEntries.map(draftItem));
      root.dataset['skillCount'] = String(draftEntries.length);
      root.dataset['skillGithub'] = github === null ? 'unknown' : String(github.available);
      const note = el('p', 'field-note', draftEntries.length === 0 ? query === '' ? SKILL_VIEW_EMPTY.pending : SKILL_LIBRARY_FILTER_EMPTY : SKILL_DRAFTS_NOTE);
      if (draftEntries.length === 0) note.dataset['skillLibraryEmpty'] = 'true';
      listFoot.replaceChildren(note);
      return;
    }
    listNode.replaceChildren(...entries.map((entry) => {
      const item = el('li', 'skill-library-entry');
      item.dataset['skillId'] = entry.skillId; item.dataset['skillUse'] = entry.use.state; item.dataset['skillVerdict'] = entry.verdict; item.dataset['skillOrigin'] = entry.origin.kind;
      if (detail?.skillId === entry.skillId) item.setAttribute('aria-current', 'true');
      const words = el('div', 'skill-library-entry-words');
      const when = el('small', undefined, skillWhenLine(entry)); when.dataset['skillWhen'] = entry.revisionCreatedAt;
      words.append(el('strong', undefined, entry.name), el('span', 'skill-upstream-text', entry.description), el('small', undefined, skillOriginLine(entry.origin)), when);
      const pills = el('div', 'skill-library-entry-state');
      pills.append(stateTerm(entry.useLabel, skillUseTone(entry.use)), stateTerm(entry.verdictLabel, skillVerdictTone(entry.verdict)));
      if (entry.openUpdates > 0) pills.append(stateTerm(skillUpdatesLine(entry.openUpdates), 'attention'));
      item.append(words, pills, button('查看', 'inspect', 'quiet', () => openSkill(entry.skillId)));
      return item;
    }));
    root.dataset['skillCount'] = String(entries.length);
    root.dataset['skillGithub'] = github === null ? 'unknown' : String(github.available);
    const foot: HTMLElement[] = [];
    if (entries.length === 0) {
      const empty = el('p', 'field-note', filter !== 'all' || query !== '' || bookFilter !== '' ? SKILL_LIBRARY_FILTER_EMPTY : view === 'all' ? SKILL_LIBRARY_EMPTY : SKILL_VIEW_EMPTY[view]);
      empty.dataset['skillLibraryEmpty'] = 'true'; foot.push(empty);
    }
    if (nextBefore !== null) foot.push(button('更多技能', 'more', 'quiet', () => readList(true)));
    listFoot.replaceChildren(...foot);
  }
  function useForm(shown: SkillDetail): HTMLElement {
    const form = el('fieldset', 'skill-use-form'); form.dataset['skillUseForm'] = shown.skillId;
    form.append(el('legend', undefined, '使用设置'));
    const modes = el('div', 'skill-use-choices'); modes.setAttribute('role', 'radiogroup'); modes.setAttribute('aria-label', '使用方式');
    for (const value of ['automatic', 'manual'] as const) {
      const label = el('label');
      const radio = el('input'); radio.type = 'radio'; radio.name = `${page}-mode`; radio.value = value; radio.dataset['skillField'] = 'mode'; radio.dataset['skillValue'] = value;
      radio.checked = mode === value; radio.disabled = busy || (value === 'automatic' && shown.manualOnly);
      radio.addEventListener('change', () => { if (radio.checked) mode = value; });
      label.append(radio, el('span', undefined, SKILL_MODE_LABELS[value]), el('small', undefined, SKILL_MODE_NOTES[value]));
      modes.append(label);
    }
    form.append(modes);
    if (shown.manualOnly) form.append(el('p', 'field-note', SKILL_MANUAL_ONLY_NOTE));
    const scopes = el('div', 'skill-use-choices'); scopes.setAttribute('role', 'radiogroup'); scopes.setAttribute('aria-label', '适用图书');
    for (const value of ['all-books', 'books'] as const) {
      const label = el('label');
      const radio = el('input'); radio.type = 'radio'; radio.name = `${page}-scope`; radio.value = value; radio.dataset['skillField'] = 'scope'; radio.dataset['skillValue'] = value;
      radio.checked = scope === value; radio.disabled = busy;
      radio.addEventListener('change', () => { if (radio.checked) { scope = value; renderDetail(); } });
      label.append(radio, el('span', undefined, SKILL_SCOPE_LABELS[value]));
      scopes.append(label);
    }
    form.append(scopes);
    if (shown.earlierBooks.length > 0) form.append(el('p', 'field-note', skillEarlierBooksLine(shown.earlierBooks)));
    if (scope === 'books') {
      const choices = el('div', 'skill-use-books');
      // A Book of the standing choice stays offered although its page of the list was not read.
      const offered = [...shown.scopeBooks.filter((book) => !books.some((known) => known.bookId === book.bookId)), ...books];
      for (const book of offered) {
        const label = el('label');
        const box = el('input', 'ui-checkbox'); box.type = 'checkbox'; box.dataset['skillBook'] = book.bookId;
        box.checked = scopeBooks.has(book.bookId); box.disabled = busy;
        box.addEventListener('change', () => { if (box.checked) scopeBooks.add(book.bookId); else scopeBooks.delete(book.bookId); });
        label.append(box, el('span', undefined, `《${book.title}》`));
        choices.append(label);
      }
      if (offered.length === 0) choices.append(el('p', 'field-note', '还没有图书。'));
      form.append(choices);
      if (booksAfter !== null) form.append(button(SKILL_INSTALL_ACTIONS.moreBooks, 'more-books', 'quiet', () => readBooks(true)));
    }
    if (shown.compatibility.omissions.length > 0) form.append(el('p', 'field-note', '启用表示你接受上面列出的缺失内容。'));
    const row = el('div', 'button-row');
    const state = shown.use.state;
    row.append(button(state === 'active' ? '保存使用设置' : state === 'revision-changed' || state === 'revalidation-required' ? '重新启用' : '启用', 'opt-in', 'primary', () => optIn(shown)));
    if (state === 'active') row.append(button('停用', 'withdraw', 'secondary', () => withdraw(shown)));
    form.append(row);
    return form;
  }
  function renderDetail(): void {
    if (detail === null) { detailNode.replaceChildren(); talk.refresh(); return; }
    const shown = detail;
    const usable = shown.verdict === 'compatible' || shown.verdict === 'partial';
    const article = el('article', 'skill-detail');
    article.dataset['skillDetail'] = shown.revisionId; article.dataset['skillOwner'] = shown.skillId; article.dataset['skillUse'] = shown.use.state;
    article.dataset['skillVerdict'] = shown.verdict; article.dataset['skillOrigin'] = shown.origin.kind;
    const title = el('h4', undefined, shown.name); title.tabIndex = -1;
    const head = el('div', 'skill-detail-heading');
    head.append(title, stateTerm(shown.useLabel, skillUseTone(shown.use)), stateTerm(shown.verdictLabel, skillVerdictTone(shown.verdict)));
    if (shown.openUpdates > 0) head.append(stateTerm(skillUpdatesLine(shown.openUpdates), 'attention'));
    const authorization = el('p', 'skill-authorization', skillAuthorizationLine(shown)); authorization.dataset['skillAuthorization'] = shown.use.state;
    article.append(head, el('p', 'skill-upstream-text', shown.description),
      el('p', 'field-note', `来源：${skillOriginLine(shown.origin)}${shown.origin.kind === 'github' ? `（提交 ${shortCommit(shown.origin.commit)}）` : ''} · ${skillWhenLine(shown)}`), authorization);

    const { compatibility } = shown;
    if (compatibility.blocking.length > 0) article.append(el('h5', undefined, '不能使用的原因'), lines('skill-findings', compatibility.blocking.map((finding) => finding.message)));
    if (compatibility.omissions.length > 0) article.append(el('h5', undefined, '会缺少的内容'), lines('skill-findings', compatibility.omissions.map((finding) => finding.message)));
    if (compatibility.tools.length > 0) article.append(el('p', 'field-note', `需要的工具：${compatibility.tools.map(skillToolLine).join('；')}`));
    article.append(el('h5', undefined, '使用限制'), lines('skill-limits', compatibility.limits));
    if (usable) article.append(useForm(shown));

    // 说明与资源: the current version's own files, read one at a time and shown as text only.
    const resources = el('section', 'skill-resources');
    resources.append(el('h5', undefined, '说明与资源'));
    const files = el('ul', 'skill-files');
    for (const file of shown.files) {
      const item = el('li'); item.dataset['skillFile'] = file.path;
      item.append(el('span', undefined, skillFileLine(file)));
      if (file.readable) {
        item.append(button(opened?.path === file.path ? '收起' : '查看', 'read', 'quiet', async () => {
          opened = opened?.path === file.path ? null : await api.skillLibrary({ action: 'read', skillId: shown.skillId, path: file.path });
        }));
      }
      if (opened?.path === file.path) { const text = el('pre', 'skill-file-text', opened.text); text.dataset['skillFileText'] = file.path; item.append(text); }
      files.append(item);
    }
    resources.append(files, el('p', 'field-note', `许可：${shown.license ?? '未提供'}${shown.notices.length === 0 ? '' : ` · 声明文件：${shown.notices.join('、')}`}`));
    article.append(resources);

    const versions = el('section', 'skill-versions');
    versions.append(el('h5', undefined, '版本与更新'));
    if (shown.origin.kind === 'github') {
      if (updateRoot === null) {
        updateRoot = el('div', 'skill-library-update');
        updateCard = mountSkillInstall({ root: updateRoot, api, setStatus, errorMessage, purpose: 'update', installed: () => { void reloadVersions().catch(report); } });
      }
      const check = button(SKILL_INSTALL_ACTIONS.checkUpdate, 'check-github-update', 'quiet', async () => { await updateCard?.checkUpdate(shown.skillId); });
      check.disabled ||= github?.available === false;
      versions.append(check);
      if (github?.available === false && github.message !== null) versions.append(el('p', 'field-note', github.message));
      versions.append(updateRoot);
    }
    if (versionsRoot === null) {
      versionsRoot = el('div', 'knowledge-imported-skills');
      void mountSkillVersions({ root: versionsRoot, api, setStatus, errorMessage, changed: refresh }).load(shown.revisionId).catch(report);
    }
    versions.append(versionsRoot);
    article.append(versions);

    // 编辑、复制与删除 (K5): each starts from the version on show and changes nothing until its own confirmation.
    const manage = el('section', 'skill-manage'); manage.dataset['skillManage'] = shown.skillId;
    manage.append(el('h5', undefined, SKILL_MANAGE_HEADING), el('p', 'field-note', SKILL_MANAGE_NOTE));
    if (baseDrafts.length > 0) {
      const waiting = el('ul', 'skill-files'); waiting.dataset['skillBaseDrafts'] = String(baseDrafts.length);
      for (const draft of baseDrafts) {
        const item = el('li'); item.dataset['skillDraftId'] = draft.draftId;
        item.append(el('span', undefined, `${skillDraftName(draft)} · ${skillDraftVersionLine(draft)} · ${skillLearnedEntry(draft, shown.name)?.line ?? skillDraftKindLine(draft, null)}`), button(SKILL_DRAFT_ACTIONS.open, 'open-draft', 'quiet', () => openDraft(draft)));
        waiting.append(item);
      }
      manage.append(el('p', 'field-note', skillBaseDraftsLine(baseDrafts.length)), waiting);
    }
    if (retireRoot === null) {
      retireRoot = el('div', 'skill-retire-slot');
      retirement = mountSkillRetirement({
        root: retireRoot, api, skillId: shown.skillId, errorMessage,
        retired: async () => { closeDetail(); render(); await readList(); reportResult(setStatus, skillRetiredLine(shown.name)); heading.focus(); },
        cancelled: () => detailNode.querySelector<HTMLElement>('[data-skill-action="retire"]')?.focus(),
      });
    }
    // 导出 and 删除 first say what they would do; their own panels keep the focus, so they do not go through the page's redraw.
    const manageRow = el('div', 'button-row');
    manageRow.append(button(SKILL_DRAFT_ACTIONS.edit, 'edit', 'quiet', () => startDraft('edit', shown)), button(SKILL_DRAFT_ACTIONS.copy, 'copy', 'quiet', () => startDraft('copy', shown)));
    if (usable) {
      const send = el('button', 'btn quiet', SKILL_EXPORT_ACTIONS.open); send.type = 'button'; send.dataset['skillAction'] = 'export';
      send.disabled = busy; send.addEventListener('click', () => exporting.open());
      manageRow.append(send);
    }
    const retire = el('button', 'btn quiet', SKILL_DRAFT_ACTIONS.retire); retire.type = 'button'; retire.dataset['skillAction'] = 'retire';
    retire.disabled = busy; retire.addEventListener('click', () => void retirement?.open());
    manageRow.append(retire);
    exporting.draw();
    manage.append(manageRow, exportRoot, retireRoot);
    article.append(manage);

    const technical = el('details');
    technical.append(el('summary', undefined, '查看技术详情'), el('p', undefined, `技能：${shown.skillId}`), el('p', undefined, `版本：第 ${shown.ordinal} 版 · ${shown.revisionId}`),
      ...(shown.origin.kind === 'github' ? [el('p', undefined, `提交：${shown.origin.commit}`), el('p', undefined, `地址：${shown.origin.url}`)] : []),
      lines('skill-files', shown.files.map((file) => `${file.path} · ${file.bytes} 字节 · SHA-256 ${file.sha256}`)));
    article.append(technicalDisclosure(technical), button('关闭', 'close', 'quiet', async () => { closeDetail(); renderList(); }));
    detailNode.replaceChildren(article);
    talk.refresh();
  }
  /** An update from GitHub was kept beside the current version: the versions are read afresh, then the Skill. */
  async function reloadVersions(): Promise<void> {
    versionsRoot = null;
    await refresh();
  }
  function render(): void { renderLocal(); renderList(); renderDetail(); }

  return {
    async load(): Promise<void> {
      render();
      await Promise.all([readList(), readBooks().catch(() => undefined)]);
      if (focusSkillId !== null && root.isConnected) await openSkill(focusSkillId).catch(report);
    },
  };
}
