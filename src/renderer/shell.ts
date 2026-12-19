import { icon as svgIcon, navigationIcon } from './components/icon-sprite.js';
import { shortcutHint } from './commands.js';
import { visibleGlobalAttention, type GlobalAttentionReader } from './global-attention.js';
import { technicalLayerVisible } from './technical-layer.js';
import {
  MAX_RECENT_BOOKS,
  MAX_SHELL_BOOK_TITLE_CHARACTERS,
  preferenceDefaults,
  type PreferenceKey,
  type PreferencesProjection,
  type PreferencesRendererApi,
  type PreferenceValue,
  type PreferenceValues,
  type ShellBookEntry,
  type ShellBookSection,
  type ShellRecentBookEntry,
} from '../shared/preferences.js';
import {
  SHELL_AGENT_WORKSPACE_ROW,
  SHELL_BOOK_GROUPS,
  SHELL_GLOBAL_GROUPS,
  SHELL_LABELS,
  SHELL_MORE_BOOKS_ICON,
  SHELL_SETTINGS,
  SETTINGS_PAGE_TITLES,
  shellDestinationLabel,
  shellRecentStateLine,
  shellSectionGroupLabel,
  shellSectionLabel,
  shownSection,
  type ShellDestination,
} from './shell-labels.js';

// The shell around every screen (editor-surfaces §14.1): four Book groups, four global entries and the Book switcher.
// Each screen replaces `#screen` and tells the shell which Book and section it shows through `follow`. The
// shell owns no record: pinning, recency and the collapsed state are preferences, written through the main process's file and nothing else.

/** Where a Book screen is: its Book and the section of the current-Book groups it belongs to. */
export interface ShellPlace {
  readonly bookId: string;
  readonly title: string;
  readonly section: ShellBookSection;
}

/** What the sidebar marks as current: a global destination, 设置, a Book section, or nothing it names. */
export type ShellActive =
  | { readonly kind: 'destination'; readonly destination: ShellDestination }
  | { readonly kind: 'settings' }
  | { readonly kind: 'section'; readonly section: ShellBookSection }
  | { readonly kind: 'none' };

/** Below this width the sidebar uses its compact rail, whatever its remembered state. */
export const SIDEBAR_ICONS_ONLY_BELOW_PX = 760;

export type SidebarMode = 'full' | 'icons';

/** The sidebar's automatic icon form: a right-hand column needs the width, without writing the editor's own preference. */
export function sidebarMode(collapsed: boolean, narrow: boolean, autoIcons = false): SidebarMode {
  return collapsed || narrow || autoIcons ? 'icons' : 'full';
}

/** The screen states that are global destinations or 设置 pages; a Book screen says its own place instead. */
const SCREEN_ACTIVE: Readonly<Record<string, ShellActive>> = Object.freeze({
  'book-findings': { kind: 'section', section: 'findings' },
  landing: { kind: 'destination', destination: 'library' },
  'global-attention': { kind: 'destination', destination: 'attention' },
  'task-overview': { kind: 'destination', destination: 'tasks' },
  'series-list': { kind: 'destination', destination: 'series' },
  series: { kind: 'destination', destination: 'series' },
  'knowledge-base': { kind: 'destination', destination: 'knowledge' },
  'quality-learning': { kind: 'destination', destination: 'quality' },
  'global-agent': { kind: 'destination', destination: 'global-agent' },
  help: { kind: 'settings' },
  'model-service': { kind: 'settings' },
  'data-storage': { kind: 'settings' },
  'evaluation-calibration': { kind: 'settings' },
  appearance: { kind: 'settings' },
  diagnostics: { kind: 'settings' },
  usage: { kind: 'settings' },
  'usage-run': { kind: 'settings' },
  keyboard: { kind: 'settings' },
  notifications: { kind: 'settings' },
});

/** The import steps, which belong to 书库 though no Book is open yet. */
const IMPORT_STATES = new Set(['target', 'relationship', 'title', 'review', 'book-create', 'book-create-review']);

export function screenActive(state: string, place: ShellPlace | null): ShellActive {
  if (place !== null) return { kind: 'section', section: shownSection(place.section) };
  return SCREEN_ACTIVE[state] ?? (IMPORT_STATES.has(state) ? { kind: 'destination', destination: 'library' } : { kind: 'none' });
}

/** The context header's words for a screen: its title (a Book's in serif) and where it sits. */
export function contextHeading(state: string, active: ShellActive, book: ShellBookEntry | null): { title: string; position: string; book: boolean } {
  if (state === SHELL_AGENT_WORKSPACE_ROW.state && book !== null) {
    const group = SHELL_BOOK_GROUPS.find((entry) => entry.key === SHELL_AGENT_WORKSPACE_ROW.group)!;
    return { title: book.title, position: `${group.label} · ${SHELL_AGENT_WORKSPACE_ROW.label}`, book: true };
  }
  if (active.kind === 'section' && book !== null) {
    return { title: book.title, position: `${shellSectionGroupLabel(active.section)} · ${shellSectionLabel(active.section)}`, book: true };
  }
  if (active.kind === 'settings') return { title: SHELL_SETTINGS.label, position: SETTINGS_PAGE_TITLES[state] ?? '', book: false };
  if (active.kind === 'destination') {
    const label = shellDestinationLabel(active.destination);
    return IMPORT_STATES.has(state) ? { title: SHELL_LABELS.importing, position: label, book: false } : { title: label, position: '', book: false };
  }
  if (book !== null) return { title: book.title, position: SHELL_LABELS.currentBook, book: true };
  return { title: SHELL_LABELS.application, position: '', book: false };
}

/** A title kept within what a preference holds; the service's titles are already bounded, this only guards the file. */
function boundedTitle(title: string): string {
  // The shared validator bounds UTF-16 length; never split a supplementary character at that boundary.
  const bounded = title.slice(0, MAX_SHELL_BOOK_TITLE_CHARACTERS).replace(/[\uD800-\uDBFF]$/u, '');
  return bounded || SHELL_LABELS.untitledBook;
}

/** 最近打开 after a visit: the Book first with the section it was seen in, then the others, at most eight. */
export function rememberRecentBook(recent: ReadonlyArray<ShellRecentBookEntry>, place: ShellPlace, limit = MAX_RECENT_BOOKS): ReadonlyArray<ShellRecentBookEntry> {
  const entry: ShellRecentBookEntry = { bookId: place.bookId, title: boundedTitle(place.title), section: place.section };
  return [entry, ...recent.filter((item) => item.bookId !== place.bookId)].slice(0, limit);
}

/** 置顶 after the row's pin is pressed: pinned at the end, or removed when it already was. */
export function togglePinnedBook(pinned: ReadonlyArray<ShellBookEntry>, book: ShellBookEntry, limit: number): ReadonlyArray<ShellBookEntry> {
  if (pinned.some((item) => item.bookId === book.bookId)) return pinned.filter((item) => item.bookId !== book.bookId);
  return [...pinned, { bookId: book.bookId, title: boundedTitle(book.title) }].slice(-limit);
}

export interface SidebarBookRow {
  readonly bookId: string;
  readonly title: string;
  readonly state: string;
  readonly pinned: boolean;
}

/**
 * The sidebar's Book rows: pinned first, in pin order, then up to eight recent ones not pinned (IA-009). The open Book is the
 * heading of its own groups, so neither list repeats it (#1521).
 */
export function sidebarBookRows(
  pinned: ReadonlyArray<ShellBookEntry>,
  recent: ReadonlyArray<ShellRecentBookEntry>,
  currentBookId: string | null,
): { pinned: ReadonlyArray<SidebarBookRow>; recent: ReadonlyArray<SidebarBookRow> } {
  const seen = new Map(recent.map((entry) => [entry.bookId, entry]));
  const pinnedRows = pinned.filter((entry) => entry.bookId !== currentBookId).map((entry) => {
    const visit = seen.get(entry.bookId);
    return { bookId: entry.bookId, title: visit?.title ?? entry.title, state: visit ? shellRecentStateLine(visit.section) : SHELL_LABELS.pinned, pinned: true };
  });
  const pinnedIds = new Set(pinned.map((entry) => entry.bookId));
  const recentRows = recent.filter((entry) => !pinnedIds.has(entry.bookId) && entry.bookId !== currentBookId).slice(0, MAX_RECENT_BOOKS).map((entry) => ({
    bookId: entry.bookId, title: entry.title, state: shellRecentStateLine(entry.section), pinned: false,
  }));
  return { pinned: pinnedRows, recent: recentRows };
}

/** The first character a collapsed row shows for a Book: its title's, as the editor reads it. */
export function bookIcon(title: string): string {
  return title.match(/[\p{L}\p{N}]/u)?.[0] ?? SHELL_LABELS.bookIcon;
}

/** Keep a readable prefix and one distinguishing character, numbering otherwise identical abbreviations. */
function briefBookNames(rows: readonly SidebarBookRow[]): Map<string, string> {
  const titles = rows.map(row => row.title.match(/[\p{L}\p{N}]/gu) ?? [SHELL_LABELS.bookIcon]);
  const prefixes = titles.map(chars => chars.slice(0, 3).join(''));
  const names = titles.map((chars, index) => {
    const peers = titles.filter((_, i) => i !== index && prefixes[i] === prefixes[index]);
    if (!peers.length) return prefixes[index]!;
    const distinct = chars.find((char, i) => peers.every(other => other[i] !== char));
    return chars.slice(0, 2).join('') + (distinct ?? '');
  });
  return new Map(rows.map(({ bookId }, i) => {
    const name = names[i]!;
    return [bookId, names.indexOf(name) === names.lastIndexOf(name) ? name : `${titles[i]![0]}·${i + 1}`];
  }));
}

/**
 * The shell's preferences, apart from any page (Issue #934): they are read and written only through
 * `getPreferences`/`savePreference`, so pinning, recency and the collapsed state reach no service operation and no
 * business record. A list is written from the latest stored list, so two windows' visits do not undo each other's;
 * writes go one at a time, in order.
 */
export class ShellPreferences {
  private values: PreferenceValues = preferenceDefaults();
  private storedNotice: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<(values: PreferenceValues) => void>();

  constructor(private readonly api: PreferencesRendererApi) {}

  get current(): PreferenceValues {
    return this.values;
  }

  get notice(): string | null {
    return this.storedNotice;
  }

  subscribe(listener: (values: PreferenceValues) => void): void {
    this.listeners.add(listener);
  }

  /** Read the stored values again; the notice is the line to disclose when the stored file was not usable. */
  async load(): Promise<string | null> {
    try {
      const projection = await this.api.getPreferences();
      this.accept(projection);
      return this.storedNotice;
    } catch (error) {
      this.storedNotice = SHELL_LABELS.preferenceReadFailed;
      for (const listener of this.listeners) listener(this.values);
      throw error;
    }
  }

  setCollapsed(collapsed: boolean): Promise<void> {
    return this.write('shell.sidebarCollapsed', () => collapsed, false);
  }

  viewAnalysis(bookId: string, revision: { revisionId: string; ordinal: number }): Promise<void> {
    const previous = this.values['analysis.lastViewedRevision'][bookId];
    if (previous !== undefined && previous.ordinal >= revision.ordinal) return Promise.resolve();
    return this.write('analysis.lastViewedRevision', (latest) => {
      const held = latest['analysis.lastViewedRevision'];
      if ((held[bookId]?.ordinal ?? 0) >= revision.ordinal) return held;
      return Object.fromEntries([...Object.entries(held).filter(([id]) => id !== bookId), [bookId, { revisionId: revision.revisionId, ordinal: revision.ordinal }]].slice(-256));
    }, true, false);
  }

  togglePin(book: ShellBookEntry, limit: number): Promise<void> {
    return this.write('shell.pinnedBooks', (latest) => togglePinnedBook(latest['shell.pinnedBooks'], book, limit), true);
  }

  visit(place: ShellPlace): Promise<void> {
    const front = this.values['shell.recentBooks'][0];
    if (front !== undefined && front.bookId === place.bookId && front.section === place.section && front.title === boundedTitle(place.title)) {
      return Promise.resolve();
    }
    return this.write('shell.recentBooks', (latest) => rememberRecentBook(latest['shell.recentBooks'], place), true, false);
  }

  private write<Key extends PreferenceKey>(key: Key, next: (latest: PreferenceValues) => PreferenceValue<Key>, fromLatest: boolean, clearNotice = true): Promise<void> {
    const run = this.queue.then(async () => {
      const latest = fromLatest ? (await this.api.getPreferences()).values : this.values;
      this.accept(await this.api.savePreference({ key, value: next(latest) }), clearNotice);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private accept(projection: PreferencesProjection, clearNotice = false): void {
    this.values = projection.values;
    // A visit may repair the file automatically during startup. Keep the disclosure until an explicit settings change.
    if (projection.notice !== null || clearNotice) this.storedNotice = projection.notice;
    for (const listener of this.listeners) listener(this.values);
  }
}

export interface ShellSurface {
  /** A screen is on `#screen`: mark it, and when it belongs to a Book, make that Book current and recent. */
  follow(state: string, place: ShellPlace | null): void;
  /** The window left its Book (书库, 待我处理): the current-Book groups go. */
  leaveBook(): void;
  /** The Book whose groups show, if any. */
  currentBook(): ShellBookEntry | null;
  /** The local service stopped: nothing in the sidebar leads anywhere any more. */
  interrupt(): void;
  /** The context header's slot for a screen that opts in to hosting its actions there; a screen change empties it. */
  setContextActions(...nodes: ReadonlyArray<HTMLElement>): void;
}

export interface MountShellOptions {
  readonly sidebar: HTMLElement;
  /** 待我处理's entry, which keeps its own mount (count, badge, opening) and moves into the sidebar. */
  readonly attentionEntry: HTMLButtonElement;
  readonly attentionReader: Pick<GlobalAttentionReader, 'subscribe'>;
  composing(): boolean;
  readonly toggle: HTMLButtonElement;
  readonly title: HTMLElement;
  readonly position: HTMLElement;
  readonly actions: HTMLElement;
  readonly preferenceNotice: HTMLElement;
  readonly preferences: ShellPreferences;
  readonly pinLimit: number;
  setStatus(message: string, tone?: 'busy' | 'success' | 'error'): void;
  errorMessage(error: unknown, fallback: string): string;
  openDestination(destination: Exclude<ShellDestination, 'attention'>): void;
  openSection(book: ShellBookEntry, section: ShellBookSection): void;
  /** Agent 工作区 of the current Book (Issue #90, slice 13a): its own row, never a section. */
  openAgentWorkspace(book: ShellBookEntry): void;
  openBook(bookId: string): void;
  openSettings(): void;

}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (tag === 'button') node.className = `${node.className} btn`.trim();
  return node;
}

function shortLabel(text: string): HTMLElement {
  const caption = el('span', 'nav-short', text);
  caption.setAttribute('aria-hidden', 'true');
  return caption;
}

function sidebarLink(label: string, activate: () => void): HTMLAnchorElement {
  const link = el('a', 'sidebar-link');
  link.href = '#';
  link.title = label;
  link.addEventListener('click', (event) => {
    event.preventDefault();
    if (link.getAttribute('aria-disabled') === 'true') return;
    activate();
  });
  return link;
}

function navLink({ label, icon, short }: { label: string; icon: string; short: string }, activate: () => void): HTMLAnchorElement {
  const link = sidebarLink(label, activate);
  link.dataset['navIcon'] = icon;
  link.append(navigationIcon(icon), el('span', 'nav-label', label), shortLabel(short));
  return link;
}

/** Books shown in the sidebar before 更多图书 (Issue #1413 cluster 5). */
const SIDEBAR_SHOWN_BOOKS = 3;

export function mountShell(options: MountShellOptions): ShellSurface {
  const { sidebar, preferences } = options;
  const toggleText = el('span');
  options.toggle.replaceChildren(svgIcon('i-menu'), toggleText);
  let book: ShellBookEntry | null = null;
  let active: ShellActive = { kind: 'none' };
  let state = '';
  let interrupted = false;
  let overlayOpener: HTMLElement | null = null;
  const root = document.documentElement;
  const narrowQuery = window.matchMedia(`(max-width: ${SIDEBAR_ICONS_ONLY_BELOW_PX - 0.02}px)`);
  // A 500 px dock beside review results would otherwise force their header and filters onto extra rows.
  const compactReview = window.matchMedia('(min-width: 1120px) and (max-width: 1399.98px)');
  const temporary = (): boolean => (state === 'book-review' && compactReview.matches && document.body.dataset['taskDrawer'] === 'open')
    || narrowQuery.matches || root.dataset['focusMode'] === 'on'
    || root.dataset['rightColumn'] === 'icons' || root.dataset['rightColumn'] === 'overlay';

  sidebar.setAttribute('aria-label', SHELL_LABELS.navigation);
  // Keep every child mounted so commands, badge subscriptions and focus keep the same destination.
  const groups: Array<{ toggle: HTMLButtonElement; list: HTMLUListElement }> = [];
  const expand = (opened: HTMLUListElement | null): void => {
    for (const { toggle, list } of groups) {
      list.hidden = list !== opened;
      toggle.setAttribute('aria-expanded', String(!list.hidden));
    }
  };
  const addGroup = (parent: HTMLElement, group: { key: string; label: string; icon: string; short: string }): HTMLUListElement => {
    const holder = el('div', 'sidebar-group');
    const toggle = el('button', 'sidebar-link sidebar-group-toggle');
    toggle.type = 'button';
    toggle.dataset['navGroup'] = group.key;
    toggle.dataset['navIcon'] = group.icon;
    toggle.append(navigationIcon(group.icon), el('span', 'nav-label', group.label), shortLabel(group.short));
    const list = el('ul', 'sidebar-children');
    list.id = `nav-${group.key}`;
    list.setAttribute('aria-label', group.label);
    list.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', list.id);
    groups.push({ toggle, list });
    toggle.addEventListener('click', () => expand(list.hidden ? list : null));
    holder.addEventListener('keydown', (event) => {
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey ||
          interrupted || event.isComposing || event.keyCode === 229 || options.composing()) return;
      if (event.key === 'ArrowRight' && event.target === toggle) {
        event.preventDefault();
        expand(list);
        list.querySelector<HTMLElement>('.sidebar-link')?.focus();
      } else if ((event.key === 'ArrowLeft' || event.key === 'Escape') && !list.hidden) {
        event.preventDefault();
        expand(null);
        toggle.focus();
      }
    });
    if (group.key === 'attention') {
      // Reuse the reader's two independent counts, even when the child links are folded away.
      const waiting = el('span', 'global-attention-badge');
      const running = el('span', 'task-navigation-badge');
      waiting.hidden = running.hidden = true;
      waiting.setAttribute('aria-hidden', 'true');
      running.setAttribute('aria-hidden', 'true');
      toggle.append(waiting, running);
      options.attentionReader.subscribe((reading) => {
        if (reading.kind !== 'projection') return;
        const { actionableCount, inProgress } = visibleGlobalAttention(reading.projection, reading.tasks, technicalLayerVisible);
        waiting.hidden = actionableCount === 0;
        running.hidden = inProgress === 0;
        waiting.textContent = waiting.hidden ? '' : String(actionableCount);
        running.textContent = running.hidden ? '' : String(inProgress);
        const counts = [waiting.hidden ? '' : `${actionableCount} 项待处理`, running.hidden ? '' : `${inProgress} 项任务进行中`].filter(Boolean);
        toggle.setAttribute('aria-description', counts.join('，'));
        toggle.title = [group.label, ...counts].join('，');
      });
    }
    holder.append(toggle, list);
    parent.append(holder);
    return list;
  };
  const destinations = el('div', 'sidebar-destinations');
  const destinationLinks = new Map<ShellDestination, HTMLElement>();
  for (const group of SHELL_GLOBAL_GROUPS) {
    const list = addGroup(destinations, group);
    for (const entry of group.destinations) {
      const item = el('li');
      const key = entry.key;
      const link = key === 'attention' ? options.attentionEntry : navLink(entry, () => options.openDestination(key));
      if (key === 'attention') {
        link.dataset['navIcon'] = entry.icon;
        link.classList.add('sidebar-link');
        if (link.children.length === 0) link.append(el('span', 'nav-label', entry.label));
        link.append(navigationIcon(entry.icon), shortLabel(entry.short));
      }
      link.dataset['navDestination'] = key;
      if (key === 'series') link.dataset['settingsRoute'] = 'series';
      if (key === 'knowledge') link.dataset['settingsRoute'] = 'knowledge-base';
      if (key === 'quality') link.dataset['settingsRoute'] = 'quality-learning';
      item.append(link);
      destinationLinks.set(key, link);
      list.append(item);
    }
  }

  const books = el('section', 'sidebar-books');
  books.setAttribute('aria-label', SHELL_LABELS.books);

  const bookRows = el('div');
  books.append(bookRows);

  const bookGroup = el('section', 'sidebar-book');
  bookGroup.setAttribute('aria-label', SHELL_LABELS.currentBook);
  bookGroup.hidden = true;
  const bookHeading = el('p', 'sidebar-current-book sidebar-group-label');
  // The open Book has no row in the list below, so its 置顶 star and menu live on its heading (#1521).
  const bookHeadingRow = el('div', 'sidebar-book-row sidebar-current-book-row');
  const currentPin = el('button', 'sidebar-pin', '☆');
  currentPin.type = 'button';
  currentPin.dataset['navCurrentPin'] = '';
  currentPin.hidden = true;
  bookHeadingRow.append(bookHeading, currentPin);
  bookGroup.append(bookHeadingRow);
  const sectionLinks = new Map<ShellBookSection, HTMLAnchorElement>();
  let agentWorkspaceLink: HTMLAnchorElement | null = null;
  for (const group of SHELL_BOOK_GROUPS) {
    const list = addGroup(bookGroup, group);
    list.dataset['navBookGroup'] = group.key;
    for (const section of group.sections) {
      const key = section.key;
      const link = navLink(section, () => {
        // Re-selecting the open tab must not tear down the editor, selection, review or evaluation form.
        if (active.kind === 'section' && active.section === key &&
          (state === 'editor' || state === 'book-review' || state === 'book-evaluation')) {
          dismissOverlay(true);
          return;
        }
        if (book !== null) options.openSection(book, key);
      });
      link.dataset['navBookSection'] = key;
      link.dataset['shellSection'] = key;
      sectionLinks.set(key, link);
      const item = el('li');
      item.append(link);
      list.append(item);
    }
    if (group.key === SHELL_AGENT_WORKSPACE_ROW.group) {
      const link = navLink(SHELL_AGENT_WORKSPACE_ROW, () => {
        if (book !== null) options.openAgentWorkspace(book);
      });
      link.dataset['navAgentWorkspace'] = 'row';
      agentWorkspaceLink = link;
      const item = el('li');
      item.append(link);
      list.append(item);
    }
  }

  const foot = el('div', 'sidebar-foot');
  const settings = navLink(SHELL_SETTINGS, () => options.openSettings());
  settings.dataset['navSettings'] = 'hub';
  settings.dataset['navGroup'] = 'settings';
  foot.append(settings);
  const bookMenu = el('div', 'sidebar-book-menu');
  bookMenu.setAttribute('popover', 'auto');
  bookMenu.setAttribute('role', 'menu');
  bookMenu.setAttribute('aria-label', '图书操作');
  let bookMenuOpen = false;
  bookMenu.addEventListener('toggle', (event) => { bookMenuOpen = (event as ToggleEvent).newState === 'open'; });
  /** One pin write for the list's star, the heading's star and the menu: the same preference, the same failure line. */
  const togglePinOf = (bookId: string, title: string): void => {
    if (interrupted) return;
    void preferences.togglePin({ bookId, title }, options.pinLimit).catch((error: unknown) => {
      options.setStatus(options.errorMessage(error, SHELL_LABELS.preferenceWriteFailed), 'error');
    });
  };
  /** The right-click menu of a Book (a list row or the open Book's heading): its one action presses that Book's star. */
  const openPinMenu = (event: MouseEvent, pin: HTMLButtonElement): void => {
    event.preventDefault();
    if (interrupted) return;
    const action = el('button', 'quiet', pin.title);
    action.type = 'button';
    action.setAttribute('role', 'menuitem');
    action.addEventListener('click', () => {
      bookMenu.hidePopover();
      bookMenuOpen = false;
      pin.focus();
      pin.click();
    });
    bookMenu.replaceChildren(action);
    bookMenu.style.left = `${Math.max(0, Math.min(event.clientX, window.innerWidth - 240))}px`;
    bookMenu.style.top = `${Math.max(0, Math.min(event.clientY, window.innerHeight - 48))}px`;
    bookMenu.showPopover();
    bookMenuOpen = true;
    action.focus();
  };
  currentPin.addEventListener('click', () => { if (book !== null) togglePinOf(book.bookId, book.title); });
  bookHeadingRow.addEventListener('contextmenu', (event) => { if (book !== null) openPinMenu(event, currentPin); });
  // With a Book open its own groups lead the sidebar (Issue #1413 cluster 5); without one the group is hidden.
  sidebar.replaceChildren(bookGroup, destinations, books, foot, bookMenu);

  const allLinks = (): ReadonlyArray<HTMLElement> => [
    ...sidebar.querySelectorAll<HTMLElement>('a.sidebar-link, button.sidebar-link, button.sidebar-pin'),
  ];

  let moreBooksOpen = false;
  const paintBooks = (values: PreferenceValues): void => {
    if (bookMenuOpen) {
      bookMenu.hidePopover();
      bookMenuOpen = false;
    }
    const focused = document.activeElement instanceof HTMLElement && books.contains(document.activeElement) ? document.activeElement : null;
    const focusKind = focused?.dataset['navPin'] !== undefined ? 'navPin' : 'navBook';
    const focusBook = focused?.dataset[focusKind];
    options.preferenceNotice.textContent = preferences.notice ?? '';
    options.preferenceNotice.hidden = preferences.notice === null;
    // The open Book's star keeps its element (and so its focus) across a pin or unpin; only its state is painted.
    const heldPinned = book !== null && values['shell.pinnedBooks'].some((entry) => entry.bookId === book!.bookId);
    const pinName = book === null ? '' : heldPinned ? SHELL_LABELS.unpin(book.title) : SHELL_LABELS.pin(book.title);
    currentPin.hidden = book === null;
    currentPin.textContent = heldPinned ? '★' : '☆';
    currentPin.setAttribute('aria-pressed', String(heldPinned));
    currentPin.setAttribute('aria-label', pinName);
    currentPin.title = pinName;
    const rows = sidebarBookRows(values['shell.pinnedBooks'], values['shell.recentBooks'], book?.bookId ?? null);
    const names = briefBookNames([...rows.pinned, ...rows.recent]);
    const list = (heading: string, entries: ReadonlyArray<SidebarBookRow>, kind: 'pinned' | 'recent'): HTMLElement | null => {
      if (entries.length === 0) return null;
      const block = el('div', 'sidebar-book-list');
      block.dataset['navBooks'] = kind;
      const label = el('p', 'sidebar-group-label', heading);
      const items = el('ul');
      for (const row of entries) {
        const item = el('li', 'sidebar-book-row');
        item.dataset['navBookRow'] = row.bookId;
        const name = names.get(row.bookId)!;
        const link = sidebarLink(row.title, () => options.openBook(row.bookId));
        const initial = el('span', 'nav-book-initial', bookIcon(row.title));
        const caption = shortLabel('');
        caption.append(initial, document.createTextNode([...name].slice(1).join('')));
        link.append(caption, el('span', 'nav-label', row.title));
        link.dataset['navBook'] = row.bookId;
        link.setAttribute('aria-label', SHELL_LABELS.bookRowName(row.title, row.state));
        const pin = el('button', 'sidebar-pin', row.pinned ? '★' : '☆');
        pin.type = 'button';
        pin.dataset['navPin'] = row.bookId;
        pin.setAttribute('aria-pressed', String(row.pinned));
        pin.setAttribute('aria-label', row.pinned ? SHELL_LABELS.unpin(row.title) : SHELL_LABELS.pin(row.title));
        pin.title = pin.getAttribute('aria-label') ?? '';
        pin.addEventListener('click', () => togglePinOf(row.bookId, row.title));
        item.addEventListener('contextmenu', (event) => openPinMenu(event, pin));
        item.append(link, pin);
        items.append(item);
      }
      block.append(label, items);
      return block;
    };
    // At most three Books show; the rest wait under 更多图书 in the same order (Issue #1413 cluster 5).
    const shownPinned = rows.pinned.slice(0, SIDEBAR_SHOWN_BOOKS);
    const shownRecent = rows.recent.slice(0, Math.max(0, SIDEBAR_SHOWN_BOOKS - shownPinned.length));
    const blocks: HTMLElement[] = [list(SHELL_LABELS.pinnedHeading, shownPinned, 'pinned'), list(SHELL_LABELS.recentHeading, shownRecent, 'recent')].filter((node): node is HTMLElement => node !== null);
    const restPinned = rows.pinned.slice(shownPinned.length);
    const restRecent = rows.recent.slice(shownRecent.length);
    if (restPinned.length + restRecent.length > 0) {
      const more = el('details', 'sidebar-more-books');
      more.open = moreBooksOpen;
      more.addEventListener('toggle', () => { moreBooksOpen = more.open; });
      const summary = el('summary', 'sidebar-link sidebar-more-books-summary');
      summary.append(svgIcon(SHELL_MORE_BOOKS_ICON), el('span', 'nav-label', SHELL_LABELS.moreBooks(restPinned.length + restRecent.length)), shortLabel('更多'));
      summary.title = SHELL_LABELS.moreBooksHint(shortcutHint('book.switch'));
      more.append(summary, ...[list(SHELL_LABELS.pinnedHeading, restPinned, 'pinned'), list(SHELL_LABELS.recentHeading, restRecent, 'recent')].filter((node): node is HTMLElement => node !== null));
      blocks.push(more);
    }
    if (blocks.length === 0 && book === null) blocks.push(el('p', 'sidebar-empty field-note', SHELL_LABELS.noBooks));
    books.hidden = blocks.length === 0;
    bookRows.replaceChildren(...blocks);
    applyMode();
    // Pin/unpin moves the row between lists. Keep keyboard focus on that same control after painting it.
    if (focusBook !== undefined) {
      const replacement = [...books.querySelectorAll<HTMLElement>('[data-nav-pin], [data-nav-book]')]
        .find((node) => node.dataset[focusKind] === focusBook);
      replacement?.focus({ preventScroll: true });
    }
  };

  const applyMode = (): void => {
    // An overlay borrows the existing navigation DOM without changing the manuscript's measure or the stored choice.
    const automatic = temporary();
    if (!automatic) overlayOpener = null;
    const mode = overlayOpener ? 'full' : sidebarMode(preferences.current['shell.sidebarCollapsed'], automatic);
    if (overlayOpener) root.dataset['sidebarOverlay'] = 'open';
    else delete root.dataset['sidebarOverlay'];
    root.dataset['sidebar'] = mode;
    root.dataset['sidebarCollapsed'] = String(preferences.current['shell.sidebarCollapsed']);
    options.toggle.disabled = interrupted;
    options.toggle.setAttribute('aria-expanded', String(mode === 'full'));
    toggleText.hidden = !automatic;
    toggleText.textContent = overlayOpener ? SHELL_LABELS.closeNavigation : SHELL_LABELS.openNavigation;
    const action = automatic ? toggleText.textContent : mode === 'full' ? SHELL_LABELS.collapse : SHELL_LABELS.expand;
    options.toggle.setAttribute('aria-label', action);
    options.toggle.dataset['shortcutBase'] = action;
    const hint = shortcutHint('view.toggleSidebar');
    options.toggle.title = hint ? `${action}（${hint}）` : action;
    // A collapsed row says its name on hover too; a full row shows it already.
    for (const link of sidebar.querySelectorAll<HTMLElement>('.sidebar-link')) {
      const name = link.getAttribute('aria-label') ?? link.querySelector('.nav-label, .global-attention-entry-label')?.textContent ?? '';
      link.dataset['shortcutBase'] = name;
      link.title = [name, link.getAttribute('aria-description')].filter(Boolean).join('，');
    }
    if (interrupted) for (const link of allLinks()) disable(link);
  };

  const disable = (node: HTMLElement): void => {
    if (node instanceof HTMLButtonElement) node.disabled = true;
    else node.setAttribute('aria-disabled', 'true');
  };

  const paintActive = (): void => {
    for (const [key, node] of destinationLinks) {
      if (active.kind === 'destination' && active.destination === key) node.setAttribute('aria-current', 'page');
      else node.removeAttribute('aria-current');
    }
    for (const [key, node] of sectionLinks) {
      if (active.kind === 'section' && active.section === key) node.setAttribute('aria-current', 'page');
      else node.removeAttribute('aria-current');
    }
    // The row's name follows the technical layer, which can change after the sidebar is built (Issue #1431 item 32).
    if (agentWorkspaceLink) {
      const label = agentWorkspaceLink.querySelector('.nav-label');
      if (label !== null && label.textContent !== SHELL_AGENT_WORKSPACE_ROW.label) { label.textContent = SHELL_AGENT_WORKSPACE_ROW.label; agentWorkspaceLink.title = SHELL_AGENT_WORKSPACE_ROW.label; }
    }
    if (state === SHELL_AGENT_WORKSPACE_ROW.state) agentWorkspaceLink?.setAttribute('aria-current', 'page');
    else agentWorkspaceLink?.removeAttribute('aria-current');
    if (active.kind === 'settings') settings.setAttribute('aria-current', 'page');
    else settings.removeAttribute('aria-current');
    for (const { toggle, list } of groups) {
      if (list.querySelector('[aria-current="page"]')) toggle.setAttribute('aria-current', 'true');
      else toggle.removeAttribute('aria-current');
    }
    bookGroup.hidden = book === null;
    if (book !== null) {
      bookGroup.dataset['bookId'] = book.bookId;
      bookHeading.textContent = book.title;
      bookHeading.title = book.title;
    } else {
      delete bookGroup.dataset['bookId'];
    }
    const heading = contextHeading(state, active, book);
    options.title.textContent = heading.title;
    options.title.dataset['contextBook'] = String(heading.book);
    options.position.textContent = heading.position;
    // A global page says its name once, in the title; only a Book's section or a settings page has a place to add (#1522).
    options.position.hidden = heading.position === '';
  };

  const dismissOverlay = (restoreFocus: boolean): void => {
    if (!overlayOpener) return;
    const opener = overlayOpener;
    overlayOpener = null;
    applyMode();
    if (restoreFocus) (opener.isConnected ? opener : options.toggle).focus({ preventScroll: true });
  };
  options.toggle.addEventListener('click', () => {
    if (interrupted || options.composing() || options.toggle.closest('[inert]') || document.querySelector('dialog[open]:modal')) return;
    if (overlayOpener) return dismissOverlay(true);
    if (temporary()) {
      const focused = document.activeElement;
      overlayOpener = focused instanceof HTMLElement && focused !== document.body && !sidebar.contains(focused) ? focused : options.toggle;
      applyMode();
      (sidebar.querySelector<HTMLElement>('[data-nav-group][aria-current="true"]') ??
        (book ? bookGroup : destinations).querySelector<HTMLElement>('[data-nav-group]'))?.focus();
      return;
    }
    void preferences.setCollapsed(!preferences.current['shell.sidebarCollapsed']).catch((error: unknown) => {
      options.setStatus(options.errorMessage(error, SHELL_LABELS.preferenceWriteFailed), 'error');
    });
  });
  sidebar.addEventListener('keydown', (event) => {
    if (interrupted || bookMenuOpen || event.defaultPrevented || event.isComposing ||
        event.keyCode === 229 || options.composing() || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if (overlayOpener && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dismissOverlay(true);
    } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      const visible = [...sidebar.querySelectorAll<HTMLElement>('.sidebar-link')].filter(link =>
        !(bookGroup.hidden && bookGroup.contains(link)) && !link.closest('ul')?.hidden &&
        (link.tagName === 'SUMMARY' || (link.closest('details')?.open ?? true)));
      const index = visible.findIndex(link => link === event.target);
      if (index === -1) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1 : index + (event.key === 'ArrowDown' ? 1 : -1);
      visible[next]?.focus();
    }
  });
  const dismissOutside = (event: Event): void => {
    if (overlayOpener && event.target instanceof Node && !sidebar.contains(event.target) && !options.toggle.contains(event.target)) {
      dismissOverlay(false);
    }
  };
  document.addEventListener('pointerdown', dismissOutside);
  document.addEventListener('focusin', dismissOutside);
  narrowQuery.addEventListener('change', applyMode);
  compactReview.addEventListener('change', applyMode);
  // The automatic icon form changes with the manuscript screen's measure state, never with a preference write.
  const rightColumnObserver = typeof MutationObserver === 'undefined' ? undefined
    : new MutationObserver(() => applyMode());
  rightColumnObserver?.observe(document.body, { attributes: true, attributeFilter: ['data-task-drawer'] });
  rightColumnObserver?.observe(root, { attributes: true, attributeFilter: ['data-right-column', 'data-focus-mode'] });
  preferences.subscribe((values) => paintBooks(values));
  paintBooks(preferences.current);
  paintActive();

  const visit = (place: ShellPlace): void => {
    void preferences.visit(place).catch((error: unknown) => {
      options.setStatus(options.errorMessage(error, SHELL_LABELS.preferenceWriteFailed), 'error');
    });
  };

  return {
    follow: (nextState, place) => {
      if (state !== nextState || (place && place.bookId !== book?.bookId)) dismissOverlay(false);
      state = nextState;
      if (place !== null && place.bookId !== book?.bookId) expand(null);
      if (place !== null) book = { bookId: place.bookId, title: place.title };
      active = screenActive(nextState, place);
      options.actions.replaceChildren();
      paintActive();
      paintBooks(preferences.current);
      if (place !== null) visit(place);
    },
    leaveBook: () => {
      book = null;
      if (groups.some(({ list }) => !list.hidden && bookGroup.contains(list))) expand(null);
      paintActive();
      paintBooks(preferences.current);
    },
    currentBook: () => book,
    interrupt: () => {
      interrupted = true;
      dismissOverlay(false);
      options.toggle.disabled = true;
      for (const link of allLinks()) disable(link);
    },
    setContextActions: (...nodes) => options.actions.replaceChildren(...nodes),
  };
}
