import { reportResult } from './notifications.js';
import { styleInput } from './components/controls.js';

import { focusAfterLoad, navigation, type NavigationCheckpoint } from './navigation-generation.js';
import { technicalWords, technicalLayerVisible } from './technical-layer.js';
import type { BookRecordPresentation, BookSummaryProjection, BookSummaryFilter, BookSummaryPageProjection, BookWorkbenchRoute, BookWorkOverviewProjection, ImportCommitProjection, ManuscriptReimportCommitProjection, ReimportUnfollowedMarkProjection, ManuscriptWindowProjection, PriorWorkItemProjection, ResolvedBookWorkbenchRoute, StagedImportProjection } from '../shared/protocol.js';
import { MAX_BOOK_SUMMARY_FILTER_CHARACTERS } from '../shared/protocol.js';
import { localDayTimeLabel } from '../shared/report-wording.js';
import { visibleGlobalAttention } from './global-attention.js';
import { MARK_KIND_LABELS } from './editorial-mark-labels.js';
import { BOOK_FILTER_ACTIONS, BOOK_FILTER_FIELD_LABEL, BOOK_FILTER_FIELDS, BOOK_FILTER_NONE, BOOK_FILTER_STATUS_LINES, bookCardPeopleLine, bookCardRelatedLine, bookFilterLine } from './book-people-labels.js';
import { showOnboardingCard } from '../shared/preferences.js';
import { appendFirstRunSteps, firstReviewBook, firstRunModelConnected } from './onboarding-steps.js';
import { type ShellPlace } from './shell.js';
import { FIRST_RUN_CARD_LABELS } from './onboarding-labels.js';
import { SHELL_LABELS } from './shell-labels.js';
import { type RecoveryReturnContext } from './import-review.js';
import { configureImportEntry, installImportDrop } from './import-entry.js';
import type { RendererApi } from '../shared/protocol.js';

type EditableImport = Extract<ImportCommitProjection, { manuscriptId: string }>;

interface Options {
  importWindow: Pick<ReturnType<typeof import('./import-window.js').createImportWindow>, 'occupied' | 'bookFor'>;

  element: <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) => HTMLElementTagNameMap[K];
  button: (label: string, className: "primary" | "secondary" | "quiet", action: () => void | Promise<void>) => HTMLButtonElement;
  setStatus: (message: string, tone?: "busy" | "success" | "error") => void;
  api: RendererApi & import("../shared/preferences.js").PreferencesRendererApi & import("../shared/appearance.js").AppearanceRendererApi & import("../shared/preferences.js").NotificationsRendererApi;
  rendererErrorMessage: (error: unknown, fallback: string) => string;
  panel: () => HTMLElement;
  renderBookCreationForm: () => void;
  renderTargetChoice: (staged: StagedImportProjection, selectedChoiceId: StagedImportProjection["targetChoices"][number]["id"] | null, recoveryNotice?: string, recoveryReturn?: RecoveryReturnContext, relationshipSelection?: ("first-manuscript" | "source-only" | "reimport") | null, reuseSourceVersionId?: string | null | undefined, reimportLineageChoice?: string | undefined) => void;
  renderError: (error: unknown, retry: () => void) => void;
  renderDataAndStorage: () => Promise<void>;
  startReview: (bookId: string, title: string) => void;
  renderModelServiceSettings: (focus?: "search") => Promise<void>;
  authorityInterrupted: boolean;
  leaveThen: (open: () => Promise<void>) => Promise<void>;
  renderHelp: (focus?: 'first-review') => void;
  bookCardOpen: (titleWords: string, stateWords: string, run: () => Promise<void>) => HTMLButtonElement;
  requestBookWorkbenchRoute: (route: BookWorkbenchRoute, onRequestingWindow?: (resolved: ResolvedBookWorkbenchRoute) => Promise<void>, recoveryReturn?: RecoveryReturnContext, navigationRoute?: NavigationCheckpoint) => Promise<void>;
  bookCardAction: (words: string) => HTMLElement;
  bookIdentityDisclosure: (book: { bookId: string; stableIdentity: string; }) => HTMLElement;
  returnToRecoveryComparison: (attentionId: string, navigationRoute?: NavigationCheckpoint) => Promise<void>;
  appendRecoveryReturnAction: (content: HTMLElement, context: RecoveryReturnContext | undefined) => void;
  replaceScreen: (state: string, content: HTMLElement, place?: ShellPlace | null) => void;
  screen: HTMLElement;
  settleScreen: () => Promise<boolean>;
  renderImportedManuscript: (initialWindow: ManuscriptWindowProjection, result: EditableImport, recoveryReturn?: RecoveryReturnContext) => void;
  openOverview: (book: BookWorkOverviewProjection['book']) => Promise<void>;
  statusRevision: number;
  acknowledgeCompletionAfterPaint: (result: ImportCommitProjection) => Promise<boolean>;
  renderBookOverview: (overview: BookWorkOverviewProjection, completion?: Exclude<ImportCommitProjection, ManuscriptReimportCommitProjection>, recoveryReturn?: RecoveryReturnContext) => void;
  recordPresentation: (record: BookRecordPresentation) => HTMLElement;
}

export function createLibraryScreen(state: Options) {
  const { element, button, setStatus, api, rendererErrorMessage, panel, renderBookCreationForm, renderTargetChoice, renderError, renderModelServiceSettings, leaveThen, renderHelp, bookCardOpen, requestBookWorkbenchRoute, bookCardAction, bookIdentityDisclosure, returnToRecoveryComparison, appendRecoveryReturnAction, replaceScreen, screen, settleScreen, renderImportedManuscript, acknowledgeCompletionAfterPaint, renderBookOverview, recordPresentation } = state;


/** Typing filters in place; explicit 查找 and the scope selector remain compatible with existing Journeys. */
function renderBookFilter(
  filter: BookSummaryFilter | null,
  apply: (next: BookSummaryFilter | null, explicit: boolean) => void,
): HTMLElement {
  const form = element('form', 'book-filter');
  form.noValidate = true;
  const textLabel = element('label', undefined, '筛选图书');
  const text = element('input');
  text.id = 'book-filter-text';
  text.type = 'search'; styleInput(text);
  text.placeholder = '书名、作者、责编、书系或内部编号';
  text.maxLength = MAX_BOOK_SUMMARY_FILTER_CHARACTERS;
  text.value = filter?.text ?? '';
  textLabel.append(text);
  const scope = element('details');
  scope.append(element('summary', undefined, '限定范围'));
  const fieldLabel = element('label', undefined, BOOK_FILTER_FIELD_LABEL);
  const field = element('select');
  field.id = 'book-filter-field';
  for (const key of ['all', 'title', 'author', 'editor', 'series'] as const) {
    const option = element('option', undefined, BOOK_FILTER_FIELDS[key]);
    option.value = key;
    field.append(option);
  }
  field.value = filter?.field ?? 'all';
  fieldLabel.append(field); scope.append(fieldLabel);
  const find = button(BOOK_FILTER_ACTIONS.find, 'secondary', () => undefined);
  find.type = 'submit';
  find.dataset['bookFilterAction'] = 'find';
  const clear = button(BOOK_FILTER_ACTIONS.clear, 'quiet', () => {
    text.value = ''; field.value = 'all'; sync(); apply(null, true); text.focus();
  });
  clear.dataset['bookFilterAction'] = 'clear';
  const sync = (): void => {
    find.disabled = text.value.trim().length === 0;
    clear.hidden = find.disabled;
  };
  const run = (explicit: boolean): void => {
    sync();
    const words = text.value.trim().normalize('NFC');
    apply(words.length === 0 ? null : {
      field: field.value === 'title' || field.value === 'author' || field.value === 'editor' || field.value === 'series' ? field.value : 'all',
      text: words,
    }, explicit);
  };
  text.addEventListener('input', () => run(false));
  field.addEventListener('change', () => run(false));
  form.addEventListener('submit', event => { event.preventDefault(); if (!find.disabled) run(true); });
  sync();
  const actions = element('div', 'button-row compact-actions');
  actions.append(find, clear);
  form.append(textLabel, scope, actions);
  return form;
}

async function renderLanding(
  priorWork: ReadonlyArray<PriorWorkItemProjection>,
  recoveryReturn: RecoveryReturnContext | undefined,
  books: BookSummaryPageProjection,
  // 书库's search (Issue #431, S83): the list shows only the Books it found, until 显示全部图书.
  filter: BookSummaryFilter | null = null,
  requestIsCurrent: () => boolean = () => true,
): Promise<void> {
  const current = navigation.route();
  const bookCount = books.items.length + Number(books.nextCursor !== null);
  const onboardingData = filter === null && bookCount <= 1
    ? await Promise.all([api.getPreferences(), api.getProductDataLocation(), api.getModelServiceSettings().catch(() => null)]).catch(() => null)
    : null;
  if (!current.isCurrent() || !requestIsCurrent()) return;

  const recoveryWork = priorWork.find((item) => item.recoveryAttention !== null);
  const recoveryAttention = recoveryWork?.recoveryAttention;
  const inferredRecoveryReturn = recoveryWork && recoveryAttention
    ? {
        attentionId: recoveryAttention.attentionId,
        attentionVersion: recoveryAttention.attentionVersion,
        bookTitle: recoveryWork.bookTitle,
      } satisfies RecoveryReturnContext
    : undefined;
  const activeRecoveryReturn = recoveryReturn ?? inferredRecoveryReturn;
  const content = panel();
  const refresh = { request: 0 };
  // 书库 (Issue #934; editor-surfaces §8.2): the sidebar's destination for every Book, with the two ways a Book begins. The
  // screen keeps its state name `landing`, the window's first screen, which every Journey waits for.
  content.classList.add('library-home');
  const copy = element('div');
  copy.append(
    element('h2', undefined, SHELL_LABELS.libraryTitle),
    element('p', 'lede', '新稿可以直接导入或拖入 DOCX。还没有稿件时，可以先新建图书。'),
  );
  const createBook = button('新建图书', 'secondary', renderBookCreationForm);
  const importButton = button('导入稿件', 'primary', async () => {
    importButton.disabled = true;
    setStatus('正在本地解析 DOCX…', 'busy');
    try {
      const result = await api.selectAndStageManuscript();
      if (result.status === 'cancelled') {
        importButton.disabled = false;
        reportResult(setStatus, '已取消文件选择');
        return;
      }
      setStatus('DOCX 已完成本地暂存', 'success');
      renderTargetChoice(result.staged, null, undefined, activeRecoveryReturn);
    } catch (error) {
      renderError(error, () => renderLanding(priorWork, activeRecoveryReturn, books));
    }
  });
  // 书系, 知识库 and 质量与学习 are the sidebar's destinations now, and 数据与存储, 模型服务 and 评估校准与预测 are rows of 设置
  // (Issue #934): the library keeps only what begins a Book.
  const landingActions = element('div', 'button-row');
  landingActions.append(importButton, createBook);
  copy.append(landingActions);
  const previous = element('section', 'hero-note');
  const restore = button('找回旧书', 'secondary', () => {
    if (state.authorityInterrupted || !restore.isConnected) return;
    return leaveThen(async () => {
      await state.renderDataAndStorage();
      const choose = screen.querySelector<HTMLButtonElement>('[data-database-import-action="choose"]');
      if (!choose || state.authorityInterrupted) return;
      const operation = choose.closest<HTMLDetailsElement>('details[data-storage-operation="import"]');
      if (operation) operation.open = true;
      choose.scrollIntoView({ block: 'center' });
      focusAfterLoad(choose);
    });
  });
  previous.append(element('p', 'field-note', '已有 AI7 旧书？选择从旧版导出的数据库文件，先预览，再决定是否导入。'), restore);
  content.append(copy, previous);
  // Resolve the supporting card before the first paint so the Book list never jumps.
  const onboarding = element('section', 'onboarding-card');
  content.append(onboarding);
  if (onboardingData !== null && showOnboardingCard(bookCount, onboardingData[0].values['onboarding.state'])) {
    const [, location, modelSettings] = onboardingData;
    onboarding.dataset['onboardingCard'] = 'first-run';
    const labels = FIRST_RUN_CARD_LABELS;
    onboarding.append(element('h3', undefined, labels.title));
    const steps = element('ol', 'onboarding-steps');
    const reviewBook = firstReviewBook(books.items);
    appendFirstRunSteps(steps, element, button, {
      model: modelSettings !== null && firstRunModelConnected(modelSettings.roles) ? null : () => void renderModelServiceSettings(),
      ...(reviewBook ? { bookTitle: reviewBook.title } : {}),
      import: reviewBook ? null : () => importButton.click(),
      review: reviewBook ? () => void requestBookWorkbenchRoute({ kind: 'book', bookId: reviewBook.bookId }, async () => {
        state.startReview(reviewBook.bookId, reviewBook.title);
      }).catch((error: unknown) => setStatus(rendererErrorMessage(error, '无法打开审阅。'), 'error')) : null,
    });
    if (technicalLayerVisible && location.runtimeForm === 'source-checkout') {
      const sample = button(labels.sampleImport, 'secondary', async () => {
        sample.disabled = true;
        setStatus('正在本地解析示例书…', 'busy');
        try {
          const result = await api.importBundledSampleBook();
          if (result.status === 'staged') {
            setStatus('示例书已完成本地暂存', 'success');
            renderTargetChoice(result.staged, null, undefined, activeRecoveryReturn);
          }
        } catch (error) {
          sample.disabled = false;
          setStatus(rendererErrorMessage(error, labels.sampleFailed), 'error');
        }
      });
      onboarding.append(sample);
    }
    const skip = button(labels.skip, 'quiet', async () => {
      skip.disabled = true;
      try {
        await api.savePreference({ key: 'onboarding.state', value: 'skipped' });
        onboarding.remove();
        reportResult(setStatus, labels.skipped);
      } catch (error) {
        skip.disabled = false;
        setStatus(rendererErrorMessage(error, labels.skipFailed), 'error');
      }
    });
    const help = button('帮助', 'quiet', () => { if (!state.authorityInterrupted) void leaveThen(async () => renderHelp('first-review')); });
    help.dataset['onboardingHelp'] = 'true';
    onboarding.append(steps, help, skip);
    const warnings = [location.dataLocationException === null ? null : location.channelDescription, location.syncWarning].filter((line): line is string => line !== null);
    if (warnings.length > 0) {
      const note = element('p', 'field-note', `${warnings.map(line => line.replace(/。$/u, '')).join('；')}。`);
      note.append(button('查看数据与存储', 'quiet', () => void state.renderDataAndStorage()));
      onboarding.append(note);
    }
  }
  if (books.items.length > 0 || priorWork.length > 0 || filter !== null) {
    type Card = Pick<BookSummaryProjection, 'bookId' | 'stableIdentity' | 'title' | 'manuscriptStateLabel' | 'internalNumber' | 'people' | 'lastWorkedAt' | 'seriesNames'>;
    const recent = new Map<string, PriorWorkItemProjection>();
    for (const item of priorWork) {
      // Prefer the recovery entry when several branches of one Book need attention.
      if (!recent.has(item.bookId) || item.recoveryAttention) recent.set(item.bookId, item);
    }
    const known = new Map<string, Card>();
    for (const item of recent.values()) known.set(item.bookId, {
      bookId: item.bookId, stableIdentity: `book:${item.bookId}`, title: item.bookTitle, manuscriptStateLabel: '已有主稿件',
      internalNumber: null, people: { authors: [], editors: [], related: [] }, ...item.library,
    });
    for (const book of books.items) known.set(book.bookId, book);
    let page = books;
    let activeFilter = filter;
    let pending: Map<string, Set<string>> | null = null;
    let pendingIncomplete = false;
    const uncheckedBooks = new Set<string>();
    let pendingFailed = false;
    const library = element('section', 'recent-work');
    library.append(element('h3', undefined, '图书 · 最近工作在前'));
    const result = element('p', 'field-note');
    result.setAttribute('aria-live', 'polite');
    const list = element('div', 'recent-work-list');
    const matches = (book: Card): boolean => {
      if (activeFilter === null) return true;
      const fields = { title: [book.title], author: book.people.authors, editor: book.people.editors, series: book.seriesNames ?? [] };
      const words = activeFilter.field === 'all' ? [...Object.values(fields).flat(), book.internalNumber ?? ''] : fields[activeFilter.field];
      const query = activeFilter.text.normalize('NFC').toLowerCase();
      return words.some(word => word.normalize('NFC').toLowerCase().includes(query));
    };
    // One card per Book, kept for as long as the page shows it. A repaint (the pending counts arriving, a filter answer, another
    // page) changes a kept card's words in place and leaves it where it is: taking a card out and putting a new one back would
    // lose a press that was down on it (the Book would not open; J-12 `first-review-help-returned-manuscript`).
    const cards = new Map<string, { drawnFrom: string; row: HTMLElement; facts: HTMLElement }>();
    const card = (summary: Card): { row: HTMLElement; facts: HTMLElement } => {
      const item = recent.get(summary.bookId);
      const drawnFrom = JSON.stringify([summary, item ?? null]);
      const kept = cards.get(summary.bookId);
      if (kept?.drawnFrom === drawnFrom) return kept;
      const recovery = item?.recoveryAttention;
      const open = bookCardOpen(summary.title, recovery ? '恢复待确认状态' : summary.manuscriptStateLabel, async () => {
        const navigationRoute = navigation.begin();
        open.disabled = true;
        setStatus('正在打开图书…', 'busy');
        try {
          if (recovery) await returnToRecoveryComparison(recovery.attentionId, navigationRoute);
          else await requestBookWorkbenchRoute({ kind: 'book', bookId: summary.bookId }, undefined, activeRecoveryReturn, navigationRoute);
        } catch (error) {
          if (navigation.errorIsCurrent(error, navigationRoute)) setStatus(rendererErrorMessage(error, '无法打开图书。'), 'error');
        } finally { open.disabled = false; }
      });
      open.dataset['bookId'] = summary.bookId;
      if (item) open.dataset['manuscriptId'] = item.manuscriptId;
      const row = element('article', `book-summary-item${item ? ' recent-work-item' : ''}`);
      row.append(open, bookCardAction(recovery ? '返回恢复比较' : item ? '继续编辑' : '打开图书'));
      const peopleLine = bookCardPeopleLine(summary.people);
      const relatedLine = bookCardRelatedLine(summary.people);
      const people = element('p', 'book-people-line field-note');
      if (peopleLine !== null) people.append(peopleLine);
      if (relatedLine !== null) people.append(peopleLine === null ? '' : ' · ', element('span', 'book-related-line', relatedLine));
      if (summary.internalNumber !== null) people.append(people.childNodes.length === 0 ? '' : ' · ', `内部编号 ${summary.internalNumber}`);
      if (people.childNodes.length > 0) row.append(people);
      const facts = element('p', 'field-note book-card-facts');
      row.append(facts);
      if (item) row.append(element('p', 'field-note', `${item.totalCharacters.toLocaleString('zh-CN')} 字符${technicalWords(` · 修订日志 ${item.journalSequence}`)}${item.latestMilestone ? ` · 最近里程碑 ${item.latestMilestone.label}` : ''}`));
      if (recovery) row.append(element('p', 'attention-note', '该分支已稍后处理，普通编辑保持只读；请返回恢复比较作出决定。'));
      row.append(bookIdentityDisclosure(summary));
      const drawn = { drawnFrom, row, facts };
      cards.set(summary.bookId, drawn);
      return drawn;
    };
    const paint = (): void => {
      library.dataset['bookFilter'] = activeFilter?.field ?? 'none';
      onboarding.hidden = activeFilter !== null;
      const shown = [...known.values()].filter(matches).sort((a, b) =>
        (Date.parse(b.lastWorkedAt ?? '') || 0) - (Date.parse(a.lastWorkedAt ?? '') || 0));
      const rows = shown.map((summary) => {
        const { row, facts } = card(summary);
        const time = summary.lastWorkedAt && Number.isFinite(Date.parse(summary.lastWorkedAt)) ? localDayTimeLabel(summary.lastWorkedAt) : '暂无记录';
        const count = pending?.get(summary.bookId)?.size ?? 0;
        const pendingLine = pending === null ? pendingFailed ? '待处理数暂不可用' : '正在读取待处理数…'
          : pendingIncomplete || uncheckedBooks.has(summary.bookId) ? count > 0 ? `${count}+ 项待处理` : '待处理数暂不可用'
          : count > 0 ? `${count} 项待处理` : '暂无待处理';
        const words = `上次工作：${time} · ${pendingLine}`;
        if (facts.textContent !== words) facts.textContent = words;
        return row;
      });
      for (const row of Array.from(list.children)) if (!rows.includes(row as HTMLElement)) row.remove();
      for (const [index, row] of rows.entries()) if (list.children[index] !== row) list.insertBefore(row, list.children[index] ?? null);
      result.replaceChildren();
      if (activeFilter !== null) result.append(element('span', 'book-filter-line', bookFilterLine(activeFilter)));
      if (shown.length === 0) result.append(element('span', 'book-filter-none', BOOK_FILTER_NONE));
      result.hidden = activeFilter === null && shown.length > 0;
      loadMore.hidden = page.nextCursor === null;
    };
    const form = renderBookFilter(filter, (next, explicit) => {
      activeFilter = next;
      page = { items: [], nextCursor: null };
      const request = ++refresh.request;
      paint();
      const route = navigation.route();
      if (explicit) setStatus(next === null ? '正在读取图书…' : BOOK_FILTER_STATUS_LINES.finding, 'busy');
      // The service searches the entire catalog, including Books outside the pages already loaded here.
      void api.listBooks({ after: null, ...(next === null ? {} : { filter: next }) }).then(answer => {
        if (!form.isConnected || !route.isCurrent() || request !== refresh.request) return;
        page = answer;
        for (const book of answer.items) known.set(book.bookId, book);
        paint();
        if (explicit) {
          setStatus(next === null ? BOOK_FILTER_STATUS_LINES.cleared : BOOK_FILTER_STATUS_LINES.found, 'success');
          form.querySelector<HTMLInputElement>('#book-filter-text')?.focus();
        }
      }, error => {
        if (form.isConnected && route.isCurrent() && request === refresh.request) setStatus(rendererErrorMessage(error, BOOK_FILTER_STATUS_LINES.findFailed), 'error');
      });
    });
    const loadMore = button('加载更多图书', 'secondary', async () => {
      const route = navigation.route();
      const request = ++refresh.request;
      loadMore.disabled = true;
      try {
        const answer = await api.listBooks({ after: page.nextCursor, ...(activeFilter === null ? {} : { filter: activeFilter }) });
        if (!form.isConnected || !route.isCurrent() || request !== refresh.request) return;
        page = answer;
        for (const book of answer.items) known.set(book.bookId, book);
        paint();
        setStatus('已加载更多图书摘要', 'success');
      } catch (error) {
        if (form.isConnected && route.isCurrent() && request === refresh.request) setStatus(rendererErrorMessage(error, '无法读取下一页图书。'), 'error');
      } finally { loadMore.disabled = false; }
    });
    const more = element('div', 'button-row'); more.append(loadMore);
    library.append(form, result, list, more);
    content.append(library);
    paint();
    // Reuse the same attention rules as 待我处理; reading a library card never acquires a Book route.
    void Promise.allSettled([api.inspectGlobalAttention(), api.inspectTaskOverview()]).then(([attentionRead, taskRead]) => {
      if (!form.isConnected) return;
      const attention = attentionRead.status === 'fulfilled' ? attentionRead.value : null;
      const tasks = taskRead.status === 'fulfilled' ? taskRead.value : null;
      if (!attention && !tasks) { pendingFailed = true; paint(); return; }
      const visible = visibleGlobalAttention(attention, tasks, technicalLayerVisible);
      pending = new Map();
      for (const book of visible.unconfirmedUnavailable) uncheckedBooks.add(book.bookId);
      pendingIncomplete = !attention || !tasks || attention.groups.some(group => (group.key === 'exceptions' || group.key === 'decisions') && group.total > group.items.length);
      for (const group of visible.groups) for (const item of group.items) {
        const bookId = item.book.bookId;
        if (bookId === null) continue;
        const ids = pending.get(bookId) ?? new Set<string>(); ids.add(item.itemId); pending.set(bookId, ids);
      }
      paint();
    });
  }
  appendRecoveryReturnAction(content, activeRecoveryReturn);
  replaceScreen('landing', content);
  setStatus('准备就绪');
}

function installDropHandlers(): void {
  configureImportEntry({ ...state.importWindow, api, renderTargetChoice, setStatus, rendererErrorMessage, settleScreen, route: () => navigation.route(), inBook: () => navigation.bookId !== null });
  installImportDrop(screen);
}

function renderImported(result: ImportCommitProjection, recoveryReturn?: RecoveryReturnContext): void {
  delete document.documentElement.dataset['ai7ImportCompletionPainted'];
  delete document.documentElement.dataset['ai7ImportCompletionAcknowledged'];
  if ('sourceImportRecordId' in result) {
    navigation.present(() => renderBookOverview(result.overview, result, recoveryReturn));
    return;
  }
  // IMP-056: use the window already issued with the commit, including the mapped position of a reimport.
  const landing = 'firstWindow' in result ? result.firstWindow : result.window;
  const anchor = result.overview.manuscriptAnchor;
  if (landing.bookId !== result.bookId || result.overview.book.bookId !== result.bookId ||
      landing.manuscriptId !== result.manuscriptId || landing.branchId !== result.branchId ||
      anchor?.manuscriptId !== landing.manuscriptId || anchor.branchId !== landing.branchId || anchor.revisionId !== landing.revisionId ||
      landing.deliverable === 'production-document') throw new Error('AI7_IMPORT_RESULT_INVALID');
  navigation.present(() => renderImportedManuscript(landing, result, recoveryReturn));
  const page = navigation.read(screen);
  const landingStatusRevision = state.statusRevision;
  void acknowledgeCompletionAfterPaint(result).then((acknowledged) => {
    if (acknowledged && page.isCurrent() && state.statusRevision === landingStatusRevision) setStatus(result.completionLabel, 'success');
  });
}

/** Keep the receipt bound to this import while the editor works. Reopen the live overview only after settling edits. */
function importLandingSection(result: EditableImport): HTMLElement {
  if ('reimportRecordId' in result) return reimportLandingSection(result);
  const section = element('section', 'reimport-landing');
  section.dataset['importCommitId'] = result.commitId;
  section.setAttribute('aria-label', '导入结果');
  const actions = element('div', 'button-row compact-actions');
  const changes = result.importRecord.degradationDecision?.acceptedItems ?? [];
  const summary = element('strong', undefined, result.completionLabel);
  summary.setAttribute('role', 'status');
  actions.append(summary);
  if (changes.length) {
    const affected = changes.map((item) => `${item.label} ${item.count} 项`).join('、');
    actions.append(element('span', 'attention-note', `${affected}未能完整保留。原文件已保留。`));
  }
  const detail = element('div', 'reimport-landing-record');
  detail.id = 'initial-import-record';
  detail.hidden = true;
  const record = result.overview.records.find((item) => item.kind === 'import-record' && item.importRecordId === result.importRecordId &&
    item.commitId === result.commitId && item.bookId === result.bookId && item.manuscriptId === result.manuscriptId && item.resultingRevisionId === result.revisionId);
  const view = button(changes.length ? '检查导入记录' : '查看导入记录', changes.length ? 'primary' : 'secondary', () => {
    if (detail.hidden && record) detail.replaceChildren(recordPresentation(record));
    detail.hidden = !detail.hidden;
    view.setAttribute('aria-expanded', String(!detail.hidden));
  });
  view.setAttribute('aria-controls', detail.id);
  view.setAttribute('aria-expanded', 'false');
  section.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !detail.hidden && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      detail.hidden = true;
      view.setAttribute('aria-expanded', 'false');
      view.focus();
    }
  });
  const overview = button('工作概览', 'secondary', () => leaveThen(() => state.openOverview(result.overview.book)));
  if (record) actions.append(view);
  else actions.append(element('span', 'attention-note', '请到工作概览查看导入记录。'));
  actions.append(overview, button('知道了', 'quiet', () => section.remove()));
  section.append(actions, detail);
  return section;
}

/** How many graphemes of a mark's words the reimport notice quotes. */
const REIMPORT_NOTICE_WORDS = 40;

/** One mark a reimport could not follow: its kind, the paragraph it stood in, and its words, cut at a bound. */
function reimportUnfollowedLine(item: ReimportUnfollowedMarkProjection): string {
  const words = Array.from(new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }).segment(item.words), ({ segment }) => segment);
  const quoted = words.length > REIMPORT_NOTICE_WORDS ? `${words.slice(0, REIMPORT_NOTICE_WORDS).join('')}…` : item.words;
  return `${MARK_KIND_LABELS[item.kind]} · 原第 ${item.fromPosition} 段 · 「${quoted}」`;
}

/**
 * What a reimport came to, where the editor lands after it (Issue #412, S63; V2-UX-IMP-056, IMP-057): the result, how
 * many rows were resolved and marks followed, and — kept until the editor dismisses it — every mark that could not
 * follow the new file, with its words and where it stood. It carries the commit it reports, which the completion
 * acknowledgement reads.
 */
function reimportLandingSection(result: ManuscriptReimportCommitProjection): HTMLElement {
  const record = result.receipt;
  const section = element('section', 'reimport-landing');
  section.dataset['importCommitId'] = result.commitId;
  section.dataset['reimportResultKind'] = result.resultKind;
  section.dataset['reimportUnfollowedMarks'] = String(record.markOutcomes.unfollowed);
  section.setAttribute('role', 'status');
  section.append(
    element('h3', undefined, result.completionLabel),
    element('p', undefined, result.resultKind === 'changed'
      ? `${technicalWords(`已形成修订版 ${result.window.revisionLabel}`, '稿件已更新')}：${record.groups.count} 处变化按你选的动词对应，${record.markOutcomes.followed} 条标记已跟随到新文件中它们的文字。`
      : technicalWords('新文件与当前稿件逐段一致：已记录这次重新导入，没有创建新的修订版。', '新文件与当前稿件相同，没有需要更新的内容。')),
  );
  if (record.markOutcomes.unfollowed > 0) {
    const unlisted = record.markOutcomes.unfollowed - record.markOutcomes.items.length;
    section.append(element('p', 'attention-note',
      `${record.markOutcomes.unfollowed} 条标记未能跟随新文件：它们的文字已删去、改写或不止一处，已从正文移开并保留${unlisted > 0 ? `；另有 ${unlisted} 条未列出` : ''}。`));
    const list = element('ul', 'reimport-unfollowed');
    for (const item of record.markOutcomes.items) {
      const entry = element('li', undefined, reimportUnfollowedLine(item));
      entry.dataset['reimportUnfollowedMarkId'] = item.markId;
      list.append(entry);
    }
    section.append(list);
  }
  const detail = element('div', 'reimport-landing-record');
  const actions = element('div', 'button-row compact-actions');
  const view = button('查看稿件重新导入记录', 'secondary', () => detail.replaceChildren(recordPresentation(record)));
  view.dataset['viewReimportRecordId'] = result.reimportRecordId;
  const dismiss = button('知道了', 'quiet', () => section.remove());
  dismiss.dataset['dismissReimportLanding'] = result.commitId;
  actions.append(view, dismiss);
  section.append(actions, detail);
  return section;
}

return { renderBookFilter, renderLanding, renderImported, reimportUnfollowedLine, importLandingSection, installDropHandlers };
}
