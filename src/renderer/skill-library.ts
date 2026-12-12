import type {
  BookSummaryCursor, BookSummaryProjection, ImportedSkillAcquisitionProjection, RendererApi, SkillDetail, SkillLibraryEntry, SkillLibraryFilter, SkillLibraryPage, SkillUseMode,
  SkillUseScope,
} from '../shared/protocol.js';
import { filterChoices, stateTerm } from './components/controls.js';
import { mountSkillVersions } from './imported-skills.js';
import { reportResult } from './notifications.js';
import { mountSkillInstall, type SkillInstallCard } from './skill-install.js';
import {
  SKILL_FILTERS, SKILL_INSTALL_ACTIONS, SKILL_LIBRARY_EMPTY, SKILL_LIBRARY_FILTER_EMPTY, SKILL_MANUAL_ONLY_NOTE, SKILL_MODE_LABELS, SKILL_MODE_NOTES, SKILL_SCOPE_LABELS,
  shortCommit, skillAuthorizationLine, skillEarlierBooksLine, skillFileLine, skillOriginLine, skillToolLine, skillUpdatesLine, skillUseTone, skillVerdictTone,
} from './skill-library-labels.js';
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
 */
export function mountSkillLibrary({ root, api, setStatus, errorMessage, focusSkillId = null }: Options): { load(): Promise<void> } {
  const page = `skill-library-${pages += 1}`;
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
  const search = el('input', 'ui-input'); search.type = 'search'; search.placeholder = '按名称或来源查找'; search.dataset['skillLibraryField'] = 'query';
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
  const heading = el('h3', undefined, '已有的技能');
  root.replaceChildren(installRoot, local, heading, toolbar, listNode, listFoot, detailNode);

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
    const next = await api.skillLibrary({
      action: 'list', filter, ...(query === '' ? {} : { query }), ...(bookFilter === '' ? {} : { bookId: bookFilter }), ...(more && nextBefore !== null ? { before: nextBefore } : {}),
    });
    if (mine !== listRun || !root.isConnected) return;
    entries = more ? [...entries, ...next.skills] : [...next.skills]; nextBefore = next.nextBefore; github = next.github;
    install.available(next.github);
    renderList();
  }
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
    if (!same) { opened = null; versionsRoot = null; updateRoot = null; updateCard = null; }
  }
  async function openSkill(skillId: string): Promise<void> {
    const next = await api.skillLibrary({ action: 'inspect', skillId });
    if (!root.isConnected) return;
    show(next);
    renderList(); renderDetail();
    detailNode.querySelector<HTMLElement>('[data-skill-detail] h4')?.focus();
  }
  /** The open Skill again, and its line in the list, after something about it changed. */
  async function refresh(): Promise<void> {
    if (detail === null) return;
    const next = await api.skillLibrary({ action: 'inspect', skillId: detail.skillId });
    if (!root.isConnected) return;
    show(next);
    await readList();
    renderDetail();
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
    row.append(button('导入技能包…', 'import', 'quiet', () => importLocal('zip')), button('从文件夹导入…', 'import-directory', 'quiet', () => importLocal('directory')));
    local.replaceChildren(el('p', 'field-note', '也可以从本机导入技能包或文件夹。导入只保存文字内容，不运行任何内容。'), row);
    if (acquisition === null) return;
    const read = acquisition;
    const panel = el('article', 'skill-acquisition'); panel.dataset['skillAcquisition'] = read.acquisitionId;
    panel.append(el('h4', undefined, `${read.name} · 不能保存`), el('p', undefined, '所选内容里没有 SKILL.md，不是技能包。'));
    for (const problem of read.problems) panel.append(el('p', undefined, problem));
    const technical = el('details'); technical.append(el('summary', undefined, '查看技术详情'), el('p', undefined, `来源：${read.sourcePath}`), el('p', undefined, `内容 SHA-256 ${read.contentSha256}`));
    panel.append(technicalDisclosure(technical), button('关闭', 'discard', 'quiet', async () => { acquisition = null; return null; }));
    local.append(panel);
  }
  function renderList(): void {
    listNode.replaceChildren(...entries.map((entry) => {
      const item = el('li', 'skill-library-entry');
      item.dataset['skillId'] = entry.skillId; item.dataset['skillUse'] = entry.use.state; item.dataset['skillVerdict'] = entry.verdict; item.dataset['skillOrigin'] = entry.origin.kind;
      if (detail?.skillId === entry.skillId) item.setAttribute('aria-current', 'true');
      const words = el('div', 'skill-library-entry-words');
      words.append(el('strong', undefined, entry.name), el('span', 'skill-upstream-text', entry.description), el('small', undefined, skillOriginLine(entry.origin)));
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
      const empty = el('p', 'field-note', filter === 'all' && query === '' && bookFilter === '' ? SKILL_LIBRARY_EMPTY : SKILL_LIBRARY_FILTER_EMPTY);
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
    if (detail === null) { detailNode.replaceChildren(); return; }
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
      el('p', 'field-note', `来源：${skillOriginLine(shown.origin)}${shown.origin.kind === 'github' ? `（提交 ${shortCommit(shown.origin.commit)}）` : ''}`), authorization);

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

    const technical = el('details');
    technical.append(el('summary', undefined, '查看技术详情'), el('p', undefined, `技能：${shown.skillId}`), el('p', undefined, `版本：第 ${shown.ordinal} 版 · ${shown.revisionId}`),
      ...(shown.origin.kind === 'github' ? [el('p', undefined, `提交：${shown.origin.commit}`), el('p', undefined, `地址：${shown.origin.url}`)] : []),
      lines('skill-files', shown.files.map((file) => `${file.path} · ${file.bytes} 字节 · SHA-256 ${file.sha256}`)));
    article.append(technicalDisclosure(technical), button('关闭', 'close', 'quiet', async () => { detail = null; versionsRoot = null; updateRoot = null; updateCard = null; opened = null; renderList(); }));
    detailNode.replaceChildren(article);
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
