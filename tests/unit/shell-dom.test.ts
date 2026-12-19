import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountShell, ShellPreferences } from '../../src/renderer/shell.js';
import type { GlobalAttentionReading } from '../../src/renderer/global-attention.js';
import { commandUsable } from '../../src/renderer/command-usable.js';
import { BOOK_SECTION_COMMANDS, createCommandDispatcher } from '../../src/renderer/commands.js';
import { SHELL_LABELS } from '../../src/renderer/shell-labels.js';
import { ICON_IDS } from '../../src/renderer/components/icon-sprite.js';
import { preferenceDefaults, PREFERENCES_NOTICES, type PreferenceValues, type PreferencesRendererApi } from '../../src/shared/preferences.js';
import { installMiniDom, miniDocument, MiniElement } from '../support/mini-dom.js';

// #934: exercise the actual shell mount, including focus across preference-driven row replacement.
let restore: () => void;
beforeEach(() => {
  restore = installMiniDom();
  vi.stubGlobal('Node', MiniElement);
  vi.stubGlobal('document', {
    ...miniDocument,
    createElement: miniDocument.createElement,
    addEventListener: (type: string, listener: (event: unknown) => void) => miniDocument.body.addEventListener(type, listener),
    get activeElement() { return miniDocument.activeElement; },
    documentElement: new MiniElement('html'),
  });
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false, addEventListener: () => undefined }) });
});
afterEach(() => { vi.unstubAllGlobals(); restore(); });

it('lends the review page a labelled rail only while the task drawer needs the space', () => {
  vi.stubGlobal('window', { matchMedia: (query: string) => ({ matches: query.includes('min-width: 1120px'), addEventListener: () => undefined }) });
  const { surface, toggle, preferences } = mounted();
  const root = document.documentElement;
  document.body.dataset['taskDrawer'] = 'open';
  surface.follow('book-review', { bookId: 'book-b', title: '乙书', section: 'review' });
  expect(root.dataset['sidebar']).toBe('icons');
  toggle.click();
  expect(root.dataset['sidebarOverlay']).toBe('open');
  expect(preferences.current['shell.sidebarCollapsed']).toBe(false);
  document.body.dataset['taskDrawer'] = 'closed';
  surface.follow('book-review', { bookId: 'book-b', title: '乙书', section: 'review' });
  expect(root.dataset['sidebarOverlay']).toBeUndefined();
  expect(root.dataset['sidebar']).toBe('full');
});

function mounted(notice: string | null = null) {
  let values: PreferenceValues = preferenceDefaults();
  const api: PreferencesRendererApi = {
    getPreferences: async () => ({ version: 1, values, notice }),
    savePreference: async ({ key, value }) => {
      values = { ...values, [key]: value };
      notice = null;
      return { version: 1, values, notice };
    },
  };
  const preferences = new ShellPreferences(api);
  const sidebar = document.createElement('nav');
  const preferenceNotice = document.createElement('p');
  const actions = document.createElement('div');
  const openAgentWorkspace = vi.fn(), openSection = vi.fn(), openSettings = vi.fn(), openAttention = vi.fn();
  const attentionEntry = document.createElement('button');
  attentionEntry.addEventListener('click', openAttention);
  let publish!: (reading: GlobalAttentionReading) => void;
  const composing = vi.fn(() => false);
  const position = document.createElement('p');
  const openBook = vi.fn();
  const openDestination = vi.fn();
  miniDocument.body.append(sidebar as unknown as MiniElement);
  const toggle = document.createElement('button');
  miniDocument.body.append(toggle as unknown as MiniElement);
  const surface = mountShell({
    sidebar, preferenceNotice, actions, preferences, title: document.createElement('h1'), position, pinLimit: 6,
    attentionEntry, toggle, composing, attentionReader: { subscribe(listener) { publish = listener; return () => {}; } },
    setStatus: vi.fn(), errorMessage: (_error, fallback) => fallback,
    openDestination, openSection, openAgentWorkspace, openBook, openSettings,
  });
  return { toggle, sidebar, preferences, preferenceNotice, surface, actions, openAgentWorkspace, position, openBook, openDestination,
    openSection, openSettings, openAttention, publish, composing };
}

describe('primary navigation', () => {
  const routes = [
    ['文稿', ['manuscript', 'derivatives', 'agent-workspace']],
    ['审读与待办', ['review', 'findings']],
    ['评估与交付', ['evaluation', 'deliverables']],
    ['书本档案', ['analysis', 'sources', 'overview']],
    ['书库与书系', ['library', 'series']],
    ['待我处理', ['attention', 'tasks']],
    ['编辑经验与规范', ['knowledge', 'quality', 'global-agent']],
    ['设置', []],
  ] as const;
  const key = (node: HTMLElement, key: string, fields = {}) => (node as unknown as MiniElement)
    .dispatchEvent({ type: 'keydown', key, bubbles: true, ...fields });
  const book = { bookId: 'book-a', title: '甲书' };

  it('keeps folded routes discoverable to the command palette within the current Book scope', () => {
    const { surface, sidebar } = mounted();
    const screen = { has: () => true, currentBookId: () => surface.currentBook()?.bookId ?? null, bookPage: () => false };
    const available = () => BOOK_SECTION_COMMANDS.filter(([id]) => commandUsable(id, screen));
    expect(available()).toHaveLength(0);
    for (const id of ['attention', 'tasks', 'library', 'series', 'knowledge', 'quality', 'settings']) {
      expect(commandUsable(`nav.${id}`, screen)).toBe(true);
    }
    surface.follow('editor', { ...book, section: 'manuscript' });
    expect(available()).toHaveLength(9);
    expect(sidebar.querySelector('[aria-expanded="true"]')).toBeNull();
    surface.leaveBook();
    expect(available()).toHaveLength(0);
  });

  it.each([['editor', 'manuscript'], ['book-review', 'review'], ['book-evaluation', 'evaluation']] as const)(
    'does not leave and mount an already open %s tab again', (state, section) => {
      const app = mounted();
      app.surface.follow(state, { ...book, section });
      const row = (key: string) => app.sidebar.querySelector<HTMLElement>(`[data-nav-book-section="${key}"]`)!;
      row(section).click();
      expect(app.openSection).not.toHaveBeenCalled();
      const next = section === 'review' ? 'evaluation' : 'review';
      row(next).click();
      expect(app.openSection).toHaveBeenCalledExactlyOnceWith(book, next);
    });

  it('reaches the 18 distinct destinations and returns keyboard focus to each group', async () => {
    const app = mounted();
    const groups = () => [...app.sidebar.querySelectorAll<HTMLElement>('[data-nav-group]')].filter((node) => !node.closest<HTMLElement>('.sidebar-book')?.hidden);
    const names = () => groups().map((node) => node.querySelector('.nav-label')?.textContent);
    expect(names()).toEqual(routes.slice(4).map(([name]) => name));
    app.surface.follow('book-overview', { ...book, section: 'overview' });
    await app.preferences.setCollapsed(true);
    expect(names()).toEqual(routes.map(([name]) => name));
    const captions = [...app.sidebar.querySelectorAll<HTMLElement>('.sidebar-link .nav-short')];
    expect(captions).toHaveLength(25);
    expect(new Set(captions.map(node => node.textContent)).size).toBe(25);
    for (const caption of captions) expect(caption.textContent).toMatch(/^[\p{Script=Han}]{2,3}$/u);
    for (const [i, [name, destinations]] of routes.entries()) {
      const toggle = groups()[i]!;
      expect(toggle.title).toBe(name);
      if (name === '设置') { toggle.click(); expect(app.openSettings).toHaveBeenCalledOnce(); continue; }
      toggle.focus();
      expect(key(toggle, 'ArrowRight')).toBe(false);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      const list = app.sidebar.querySelector<HTMLElement>(`[id="${toggle.getAttribute('aria-controls')}"]`)!;
      expect(list.hidden).toBe(false);
      const rows = [...list.querySelectorAll<HTMLElement>('.sidebar-link')];
      expect(document.activeElement).toBe(rows[0]);
      expect(rows).toHaveLength(destinations.length);
      for (const [j, route] of destinations.entries()) {
        const row = rows[j]!;
        expect(row.title).toBeTruthy();
        row.focus();
        row.click();
        if (route === 'agent-workspace') expect(app.openAgentWorkspace).toHaveBeenCalledWith(book);
        else if (i < 4) expect(app.openSection).toHaveBeenLastCalledWith(book, route);
        else if (route === 'attention') expect(app.openAttention).toHaveBeenCalledOnce();
        else expect(app.openDestination).toHaveBeenLastCalledWith(route);
      }
      expect(key(rows.at(-1)!, i % 2 ? 'Escape' : 'ArrowLeft')).toBe(false);
      expect(list.hidden).toBe(true);
      expect(document.activeElement).toBe(toggle);
    }
    expect(app.openSection).toHaveBeenCalledTimes(9);
    expect(app.openDestination).toHaveBeenCalledTimes(6);
  });

  it('leaves composition and remapped chords alone, folds on a Book switch and refuses stale entries', () => {
    const app = mounted();
    const node = (selector: string) => app.sidebar.querySelector<HTMLElement>(selector)!;
    const toggle = node('[data-nav-group="records"]');
    const overview = node('[data-nav-book-section="overview"]');
    app.surface.follow('book-overview', { ...book, section: 'history' });
    expect(overview.getAttribute('aria-current')).toBe('page');
    expect(toggle.getAttribute('aria-current')).toBe('true');
    for (const fields of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }]) {
      expect(key(toggle, 'ArrowRight', fields)).toBe(true);
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
    }
    toggle.click();
    app.composing.mockReturnValue(true);
    expect(key(overview, 'Escape')).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    app.composing.mockReturnValue(false);
    app.surface.leaveBook();
    for (const row of app.sidebar.querySelectorAll<HTMLElement>('.sidebar-book .sidebar-link')) row.click();
    expect(app.openSection).not.toHaveBeenCalled();
    expect(app.openAgentWorkspace).not.toHaveBeenCalled();
    app.surface.follow('editor', { bookId: 'book-b', title: '乙书', section: 'manuscript' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    overview.click(); // command palette activates a folded child
    expect(app.openSection).toHaveBeenCalledExactlyOnceWith({ bookId: 'book-b', title: '乙书' }, 'overview');
    app.surface.interrupt();
    for (const row of app.sidebar.querySelectorAll<HTMLElement>('.sidebar-link')) row.click();
    expect(app.openSection).toHaveBeenCalledOnce();
    expect(app.openSettings).not.toHaveBeenCalled();
    expect(app.openDestination).not.toHaveBeenCalled();
    expect(app.openAttention).not.toHaveBeenCalled();
  });

  it('keeps actionable and running counts separate even with both links folded', () => {
    const { sidebar, publish } = mounted();
    const toggle = sidebar.querySelector<HTMLElement>('[data-nav-group="attention"]')!;
    publish({ kind: 'projection', projection: { groups: [{ key: 'exceptions', items: [{ itemId: 'one', group: 'exceptions', target: { kind: 'analysis' } }] }] },
      tasks: { groups: [{ items: ['analysis-running', 'review-running'].map((state) => ({ attention: { state } })) }] } } as unknown as GlobalAttentionReading);
    expect(toggle.querySelector('.global-attention-badge')?.textContent).toBe('1');
    expect(toggle.querySelector('.task-navigation-badge')?.textContent).toBe('2');
    expect(toggle.getAttribute('aria-description')).toBe('1 项待处理，2 项任务进行中');
    publish({ kind: 'projection', projection: { groups: [] }, tasks: { groups: [] } } as unknown as GlobalAttentionReading);
    expect(toggle.getAttribute('aria-description')).toBe('');
    expect(toggle.title).toBe('待我处理');
  });
});

describe('mounted shell preferences', () => {
  it('keeps only Settings in the sidebar footer and selects it for Help', () => {
    const { sidebar, surface, position } = mounted();
    surface.follow('help', null);
    expect(sidebar.querySelector('[data-shell-slot="help"]')).toBeNull();
    expect(sidebar.querySelector('[data-nav-help]')).toBeNull();
    expect(sidebar.querySelector('[data-nav-settings]')?.getAttribute('aria-current')).toBe('page');
    expect(position.textContent).toBe('本机 · 帮助');
  });
  it('keeps focus on the same Book pin when pinning and unpinning moves it between lists', async () => {
    const { sidebar, preferences } = mounted();
    await preferences.visit({ bookId: 'book-a', title: '甲书', section: 'overview' });
    let pin = sidebar.querySelector<HTMLButtonElement>('[data-nav-pin="book-a"]')!;
    pin.focus();
    pin.click();
    await vi.waitFor(() => expect(sidebar.querySelector('[data-nav-books="pinned"] [data-nav-pin="book-a"]')).not.toBeNull());
    pin = sidebar.querySelector<HTMLButtonElement>('[data-nav-pin="book-a"]')!;
    expect(document.activeElement).toBe(pin);
    pin.click();
    await vi.waitFor(() => expect(sidebar.querySelector('[data-nav-books="recent"] [data-nav-pin="book-a"]')).not.toBeNull());
    expect(document.activeElement).toBe(sidebar.querySelector('[data-nav-pin="book-a"]'));
  });

  it('keeps the corruption status line through screen changes and automatic recency saves', async () => {
    const { preferences, preferenceNotice, surface } = mounted(PREFERENCES_NOTICES.unreadable);
    await preferences.load();
    surface.follow('landing', null);
    await preferences.visit({ bookId: 'book-a', title: '甲书', section: 'overview' });
    await preferences.load();
    expect(preferenceNotice.hidden).toBe(false);
    expect(preferenceNotice.textContent).toBe(PREFERENCES_NOTICES.unreadable);
    await preferences.setCollapsed(true);
    expect(preferenceNotice.hidden).toBe(true);
  });

  it('offers Agent 工作区 as the 文稿 group’s own row of the current Book, never a section or a recent visit (#90)', async () => {
    const { sidebar, surface, preferences, openAgentWorkspace, position } = mounted();
    await preferences.load();
    surface.follow('book-overview', { bookId: 'book-a', title: '甲书', section: 'overview' });
    await vi.waitFor(() => expect(preferences.current['shell.recentBooks'][0]?.section).toBe('overview'));
    const row = sidebar.querySelector<HTMLAnchorElement>('[data-nav-book-group="manuscripts"] [data-nav-agent-workspace="row"]')!;
    expect(row.querySelector('.nav-label')?.textContent).toBe('Agent 工作区');
    expect(row.getAttribute('data-nav-book-section')).toBeNull();
    row.click();
    expect(openAgentWorkspace).toHaveBeenCalledWith({ bookId: 'book-a', title: '甲书' });
    const recent = preferences.current['shell.recentBooks'];
    surface.follow('agent-workspace', null);
    expect(row.getAttribute('aria-current')).toBe('page');
    expect(position.textContent).toBe('文稿 · Agent 工作区');
    expect(preferences.current['shell.recentBooks']).toEqual(recent);
    surface.follow('book-overview', { bookId: 'book-a', title: '甲书', section: 'overview' });
    expect(row.getAttribute('aria-current')).toBeNull();
  });

  it('leaves action hosting opt-in and clears the slot on the next screen', () => {
    const { surface, actions } = mounted();
    expect(actions.children).toHaveLength(0);
    surface.setContextActions(document.createElement('button'));
    expect(actions.children).toHaveLength(1);
    surface.follow('settings', null);
    expect(actions.children).toHaveLength(0);
  });
});

// #1319: switching is a direct book row; the library contains the complete catalog.
describe('sidebar book entries', () => {
  it('distinguishes overlapping titles across pins and recent Books without changing which Book opens', async () => {
    const { preferences, sidebar, openBook } = mounted();
    const titles = ['春天的故事上', '春天的故事下', '春天的故事下'];
    for (const [index, title] of titles.entries()) await preferences.visit({ bookId: `book-${index}`, title, section: 'review' });
    await preferences.togglePin({ bookId: 'book-0', title: titles[0]! }, 6);
    await preferences.setCollapsed(true);
    const books = [...sidebar.querySelectorAll<HTMLElement>('[data-nav-book]')];
    expect(new Set(books.map(link => link.querySelector('.nav-short')?.textContent)).size).toBe(3);
    for (const link of books) {
      expect(link.getAttribute('aria-label')).toContain('春天的故事');
      link.click();
      expect(openBook).toHaveBeenLastCalledWith(link.dataset['navBook']);
    }
  });

  it('steps through visible destinations, skipping closed groups and the hidden Book', () => {
    const { sidebar } = mounted();
    const step = (key: string) => miniDocument.activeElement!.dispatchEvent({ type: 'keydown', key, bubbles: true });
    const group = sidebar.querySelector<HTMLElement>('[data-nav-group="collection"]')!;
    group.focus();
    step('ArrowDown');
    expect(document.activeElement).toBe(sidebar.querySelector('[data-nav-group="attention"]'));
    step('ArrowUp');
    step('ArrowRight');
    step('ArrowDown');
    expect(document.activeElement).toBe(sidebar.querySelector('[data-nav-destination="series"]'));
    step('End');
    expect(document.activeElement).toBe(sidebar.querySelector('[data-nav-settings]'));
    step('Home');
    expect(document.activeElement).toBe(group);
  });
  it('reopens the Book from global attention through the library rather than hidden Book sections (#1394 J16)', async () => {
    const { sidebar, preferences, surface, openDestination, openBook } = mounted();
    await preferences.load();
    surface.follow('editor', { bookId: 'book-a', title: '甲书', section: 'manuscript' });
    await vi.waitFor(() => expect(preferences.current['shell.recentBooks'][0]?.bookId).toBe('book-a'));
    surface.leaveBook(); surface.follow('global-attention', null); surface.follow('help', null);
    expect(sidebar.querySelector<HTMLElement>('.sidebar-book')!.hidden).toBe(true);
    expect(surface.currentBook()).toBeNull();
    sidebar.querySelector<HTMLElement>('[data-nav-destination="library"]')!.click();
    expect(openDestination).toHaveBeenCalledWith('library');
    sidebar.querySelector<HTMLElement>('[data-nav-book="book-a"]')!.click();
    expect(openBook).toHaveBeenCalledWith('book-a');
  });

  it('opens a recent book directly and keeps the complete library reachable without a switcher', async () => {
    const { sidebar, preferences, surface, openBook, openDestination } = mounted();
    await preferences.visit({ bookId: 'book-b', title: '乙书', section: 'review' });
    await preferences.visit({ bookId: 'book-a', title: '甲书', section: 'overview' });
    surface.follow('book-overview', { bookId: 'book-a', title: '甲书', section: 'overview' });
    expect(sidebar.querySelector('[data-shell-book-switcher]')).toBeNull();
    expect(sidebar.querySelector('.sidebar-book-title')).toBeNull();
    // The open Book is the heading of its groups and has no row of its own (#1521); the others keep theirs.
    expect(sidebar.querySelector('.sidebar-current-book')?.textContent).toBe('甲书');
    expect(sidebar.querySelector('[data-nav-book="book-a"]')).toBeNull();
    expect(Array.from(sidebar.querySelectorAll<HTMLElement>('[data-nav-book-group]'), (group) => group.dataset['navBookGroup'])).toEqual(['manuscripts', 'reading', 'delivery', 'records']);
    const row = sidebar.querySelector<HTMLAnchorElement>('[data-nav-book="book-b"]')!;
    expect(row.querySelector('.nav-book-initial')?.textContent).toBe('乙');
    expect(row.querySelector('.icon')).toBeNull();
    expect(row.querySelector('.nav-label')?.textContent).toBe('乙书');
    expect(row.querySelector('.nav-state')).toBeNull();
    expect(row.getAttribute('aria-current')).toBeNull();
    row.click();
    expect(openBook).toHaveBeenCalledWith('book-b');
    sidebar.querySelector<HTMLAnchorElement>('[data-nav-destination="library"]')!.click();
    expect(openDestination).toHaveBeenCalledWith('library');
  });

  it('pins and unpins the open Book from its heading with the list star write, and keeps focus there (#1521)', async () => {
    const { sidebar, preferences, surface } = mounted();
    await preferences.load();
    const pin = () => sidebar.querySelector<HTMLButtonElement>('.sidebar-current-book-row [data-nav-current-pin]')!;
    expect(pin().hidden).toBe(true);
    surface.follow('book-overview', { bookId: 'book-a', title: '甲书', section: 'overview' });
    await vi.waitFor(() => expect(preferences.current['shell.recentBooks'][0]?.bookId).toBe('book-a'));
    expect(pin().hidden).toBe(false);
    expect([pin().getAttribute('aria-pressed'), pin().getAttribute('aria-label'), pin().textContent]).toEqual(['false', '置顶《甲书》', '☆']);
    pin().focus();
    const element = pin();
    element.click();
    await vi.waitFor(() => expect(preferences.current['shell.pinnedBooks'].map((entry) => entry.bookId)).toEqual(['book-a']));
    // The same element, painted anew: it keeps the focus the keyboard put there; the Book still has no list row.
    expect(pin()).toBe(element);
    expect(document.activeElement).toBe(element);
    expect([element.getAttribute('aria-pressed'), element.getAttribute('aria-label'), element.textContent]).toEqual(['true', '取消置顶《甲书》', '★']);
    expect(sidebar.querySelector('[data-nav-book="book-a"]')).toBeNull();
    element.click();
    await vi.waitFor(() => expect(preferences.current['shell.pinnedBooks']).toEqual([]));
    expect([element.getAttribute('aria-pressed'), document.activeElement === element]).toEqual(['false', true]);
    surface.leaveBook();
    expect(pin().hidden).toBe(true);
  });

  it('hides the Book list while the open Book is the only one known, and says so when no Book is open (#1521)', async () => {
    const { sidebar, preferences, surface } = mounted();
    await preferences.visit({ bookId: 'book-a', title: '甲书', section: 'overview' });
    surface.follow('book-overview', { bookId: 'book-a', title: '甲书', section: 'overview' });
    expect(sidebar.querySelector<HTMLElement>('.sidebar-books')!.hidden).toBe(true);
    surface.leaveBook();
    expect(sidebar.querySelector<HTMLElement>('.sidebar-books')!.hidden).toBe(false);
    expect(sidebar.querySelector('[data-nav-book="book-a"]')).not.toBeNull();
  });

  it('gives every drawn sidebar row its own symbol, 更多图书 included (#1554)', async () => {
    const { sidebar, preferences, surface } = mounted();
    await preferences.load();
    for (const [index, bookId] of ['book-a', 'book-b', 'book-c', 'book-d', 'book-e'].entries()) {
      await preferences.visit({ bookId, title: `第${index + 1}本`, section: 'overview' });
    }
    surface.follow('book-overview', { bookId: 'book-e', title: '第5本', section: 'overview' });
    const more = sidebar.querySelector<HTMLElement>('.sidebar-more-books-summary .icon');
    expect(more?.dataset['icon']).toBe('i-more');
    const ids = [...sidebar.querySelectorAll<HTMLElement>('.sidebar-link .icon')].map((node) => node.dataset['icon'] ?? '');
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(ICON_IDS).toContain(id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('remembers collapse through the existing preference store and keeps row tooltips', async () => {
    const { sidebar, preferences } = mounted();
    await preferences.visit({ bookId: 'book-a', title: '甲书', section: 'overview' });
    await preferences.setCollapsed(true);
    await preferences.load();
    expect(document.documentElement.dataset['sidebar']).toBe('icons');
    expect(preferences.current['shell.sidebarCollapsed']).toBe(true);
    expect(sidebar.querySelector<HTMLAnchorElement>('[data-nav-book="book-a"]')?.title).toContain('甲书');
    expect(sidebar.querySelector<HTMLAnchorElement>('[data-nav-destination="library"]')?.title).toBe('书库');
  });
});

it.each(['icons', 'overlay'])('opens navigation over a %s column on first paint and restores keyboard focus and the preference', async (column) => {
  const root = document.documentElement;
  root.dataset['rightColumn'] = column;
  const { toggle, sidebar, preferences, composing } = mounted();
  await preferences.setCollapsed(true);
  const caller = new MiniElement('input');
  miniDocument.body.append(caller);
  caller.focus();
  const dispatcher = createCommandDispatcher({ platform: 'win32', bindings: () => ({}), composing, announce: vi.fn() });
  dispatcher.register({ 'view.toggleSidebar': () => toggle.click() });
  const chord = () => dispatcher.handle({ key: '\\', code: 'Backslash', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, preventDefault: vi.fn() });
  expect(toggle.disabled).toBe(false);
  expect(toggle.textContent).toContain('展开导航 ›');
  chord();
  expect(root.dataset['sidebarOverlay']).toBe('open');
  expect(root.dataset['sidebar']).toBe('full');
  expect(sidebar.contains(document.activeElement)).toBe(true);
  const escape = (isComposing = false) => miniDocument.activeElement!.dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true, isComposing });
  expect(escape(true)).toBe(true);
  expect(escape()).toBe(false);
  expect(document.activeElement).toBe(caller);
  expect(root.dataset['rightColumn']).toBe(column);
  expect(root.dataset['sidebar']).toBe('icons');
  expect(root.dataset['sidebarOverlay']).toBeUndefined();
  await preferences.load();
  expect(preferences.current['shell.sidebarCollapsed']).toBe(true);
});

it('borrows width after resize, dismisses on outside focus and restores persistent controls on widening', async () => {
  let notify = () => {};
  vi.stubGlobal('MutationObserver', class { constructor(callback: () => void) { notify = callback; } observe() {} });
  const { toggle, preferences } = mounted();
  await preferences.load();
  document.documentElement.dataset['rightColumn'] = 'icons'; notify();
  expect(document.documentElement.dataset['sidebar']).toBe('icons');
  expect(preferences.current['shell.sidebarCollapsed']).toBe(false);
  expect(toggle.disabled).toBe(false);
  toggle.click();
  expect(document.documentElement.dataset['sidebarOverlay']).toBe('open');
  expect(preferences.current['shell.sidebarCollapsed']).toBe(false);
  document.documentElement.dataset['rightColumn'] = 'overlay'; notify();
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  miniDocument.body.dispatchEvent({ type: 'focusin' });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  document.documentElement.dataset['rightColumn'] = 'none'; notify();
  expect([document.documentElement.dataset['sidebar'], toggle.disabled, toggle.getAttribute('aria-label')]).toEqual(['full', false, SHELL_LABELS.collapse]);
  toggle.click();
  await vi.waitFor(() => expect(preferences.current['shell.sidebarCollapsed']).toBe(true));
  expect(document.documentElement.dataset['sidebar']).toBe('icons');
  delete document.documentElement.dataset['rightColumn'];
});

it('keeps focus mode, composition, modal and interruption guards when toggling navigation', () => {
  const root = document.documentElement;
  root.dataset['focusMode'] = 'on';
  const { toggle, surface, composing } = mounted();
  composing.mockReturnValue(true);
  toggle.click();
  expect(root.dataset['sidebarOverlay']).toBeUndefined();
  composing.mockReturnValue(false);
  const modal = new MiniElement('dialog');
  modal.setAttribute('open', '');
  miniDocument.body.append(modal);
  toggle.click();
  expect(root.dataset['sidebarOverlay']).toBeUndefined();
  modal.remove();
  toggle.click();
  expect(root.dataset['sidebarOverlay']).toBe('open');
  toggle.click();
  expect(root.dataset['focusMode']).toBe('on');
  expect(document.activeElement).toBe(toggle);
  surface.interrupt();
  toggle.click();
  expect(toggle.disabled).toBe(true);
  expect(root.dataset['sidebarOverlay']).toBeUndefined();
});
