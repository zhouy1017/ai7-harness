import type { MountWorkbenchPart, WorkbenchCommands, WorkbenchHost, WorkbenchPart, WorkbenchPartScope, WorkbenchScope } from './contract.js';
import { judgedMarks } from './facts.js';
import { mountReturnedWorkspace } from '../returned-workspace.js';
import { mountNativeView } from './native-view.js';
import { WorkbenchStore, type TasksSurface, type WorkbenchMemoryStore, type WorkbenchPanel } from './store.js';
import { mountPreactView, type MountWorkbenchView } from './view.js';

/**
 * The workbench beside the manuscript (Issue #1886; editor-surfaces §13.1, §14.2–§14.4): the one action under the toolbar, the three
 * tabs over the right column, and the container the component trial draws in. The lead line and the tabs are plain DOM whichever view
 * is used, and nothing here touches the manuscript's own DOM, selection or history.
 */
export type WorkbenchTab = 'comments' | 'tasks' | 'outline';
export const WORKBENCH_TAB_LABELS = { comments: '审读批注', tasks: '任务', outline: '目录' } as const satisfies Record<WorkbenchTab, string>;
/** Withdrawing the trial is this one word (§14.4); a Preact view that fails withdraws itself for the rest of the screen. */
export const WORKBENCH_VIEW: 'preact' | 'native' = 'preact';

export interface MountWorkbenchOptions {
  readonly scope: WorkbenchScope;
  readonly commands: WorkbenchCommands;
  readonly host: Omit<WorkbenchHost, 'openOutline' | 'openComments'>;
  readonly memory: WorkbenchMemoryStore;
  readonly chooser: HTMLElement;
  readonly view?: 'preact' | 'native';
  readonly views?: { readonly preact: MountWorkbenchView; readonly native: MountWorkbenchView };
  /** The right column's owner decides what stands in it; the workbench asks. */
  readonly column: {
    showWorkbench(): void;
    hideWorkbench(): void;
    showComments(): void;
    showOutline(): void;
  };
}

export interface WorkbenchSurface {
  readonly store: WorkbenchStore;
  /** Under the toolbar, beside the notice (§13.1). */
  readonly lead: HTMLElement;
  /** The three tabs; the right column's owner says which one is on show. */
  readonly tabs: HTMLElement;
  /** The container the view draws in; a direct child of the editor's workspace. */
  readonly panel: HTMLElement;
  start(): void;
  openReturns(): void;
  openTab(tab: WorkbenchTab, returnFocus?: HTMLElement | null): void;
  /** What the right column shows now: which tab is selected, or `null` when none of the three stands there. */
  columnShows(tab: WorkbenchTab | 'workbench' | null): void;
  viewInUse(): 'preact' | 'native';
  /** Whether a mark on the text is a judgement's own card, which is shown and decided as that judgement. */
  judges(markId: string): boolean;
  /** Opens that judgement and gives it the focus. */
  openMark(markId: string): void;
  /** Before the screen is left: the parts' unsaved words are written, or the answer is `false` and the editor stays. */
  settle(): Promise<boolean>;
  destroy(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountWorkbench(options: MountWorkbenchOptions): WorkbenchSurface {
  const { column } = options;
  let started = false;
  let destroyed = false, shown: WorkbenchTab | 'workbench' | null = null, opener: HTMLElement | null = null;
  const store = new WorkbenchStore({
    scope: options.scope, commands: options.commands, memory: options.memory, visible: () => document.visibilityState !== 'hidden',
    host: { ...options.host, openComments: () => column.showComments(), openOutline: () => column.showOutline() },
  });

  const lead = el('div', 'workbench-lead');
  lead.dataset['workbenchLead'] = '';
  const leadLine = el('p', 'workbench-lead-line'), leadButton = el('button', 'btn primary');
  leadLine.dataset['leadLine'] = '';
  leadLine.setAttribute('role', 'status');
  leadButton.type = 'button'; leadButton.hidden = true;
  leadButton.setAttribute('aria-controls', 'manuscript-workbench');
  const returnButton = el('button', 'btn quiet', '返稿对照');
  returnButton.type = 'button';
  returnButton.setAttribute('aria-controls', 'manuscript-workbench');
  lead.append(leadLine);
  if (store.host.returned) lead.append(returnButton);
  lead.append(leadButton);

  const panel = el('aside', 'manuscript-workbench');
  panel.id = 'manuscript-workbench'; panel.hidden = true;
  panel.setAttribute('role', 'tabpanel');
  const body = el('div', 'workbench-body');
  // A part of another owner stands beside the view, never inside it: changing tabs, closing the column or withdrawing the view only
  // hides it, so its place, its selection and its unsaved words stay where they were.
  const deliveryHost = el('section', 'workbench-part'), lightEditHost = el('section', 'workbench-part');
  deliveryHost.dataset['workbenchSurface'] = 'delivery'; deliveryHost.setAttribute('aria-label', '整理交付'); deliveryHost.tabIndex = -1; deliveryHost.hidden = true;
  lightEditHost.dataset['workbenchSurface'] = 'light-edit'; lightEditHost.setAttribute('aria-label', '轻改'); lightEditHost.hidden = true;
  const returnHost = el('section', 'workbench-part returned-workspace');
  returnHost.dataset['workbenchSurface'] = 'returned';
  returnHost.setAttribute('aria-label', '对照上稿'); returnHost.tabIndex = -1; returnHost.hidden = true;
  const recovery = el('div', 'attention-note');
  const why = el('span', 'workbench-read-problem');
  const retry = el('button', 'btn quiet', '重新读取');
  retry.type = 'button'; retry.dataset['ledgerRefresh'] = '';
  retry.addEventListener('click', async () => {
    retry.disabled = true;
    try { await store.refresh(); } finally { retry.disabled = false; }
  });
  recovery.append(why, retry);
  recovery.hidden = true;
  panel.append(recovery, body, deliveryHost, lightEditHost, returnHost);
  let returned: ReturnType<typeof mountReturnedWorkspace> | undefined;

  const tabs = el('div', 'workbench-tabs');
  tabs.hidden = true;
  const list = el('div', 'workbench-tablist');
  list.setAttribute('role', 'tablist'); list.setAttribute('aria-label', '审读工作台');
  const tabButtons = (Object.keys(WORKBENCH_TAB_LABELS) as WorkbenchTab[]).map((tab) => {
    const button = el('button', 'workbench-tab', WORKBENCH_TAB_LABELS[tab]);
    button.type = 'button'; button.dataset['workbenchTab'] = tab; button.id = `workbench-tab-${tab}`;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', tab === 'outline' ? 'manuscript-navigation-panel' : 'manuscript-workbench');
    button.addEventListener('click', () => openTab(tab));
    list.append(button);
    return button;
  });
  list.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const at = tabButtons.findIndex((button) => button === event.target);
    const next = event.key === 'ArrowRight' ? at + 1 : event.key === 'ArrowLeft' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? tabButtons.length - 1 : null;
    if (at < 0 || next === null) return;
    event.preventDefault();
    const button = tabButtons[(next + tabButtons.length) % tabButtons.length]!;
    button.focus();
    openTab(button.dataset['workbenchTab'] as WorkbenchTab);
  });
  const close = el('button', 'btn quiet workbench-close', '关闭面板');
  close.type = 'button'; close.dataset['workbenchClose'] = ''; close.setAttribute('aria-label', '关闭工作台'); close.title = '关闭工作台';
  close.addEventListener('click', () => closeWorkbench());
  tabs.append(list, close);

  const views = options.views ?? { preact: mountPreactView, native: mountNativeView };
  let inUse: 'preact' | 'native' = options.view ?? WORKBENCH_VIEW;
  let view: { destroy(): void } | null = null;
  const withdraw = (): void => {
    if (destroyed || inUse === 'native') return;
    inUse = 'native';
    try { view?.destroy(); } catch { /* The failed tree is being thrown away. */ }
    body.replaceChildren();
    view = null;
    draw();
  };
  const draw = (): void => {
    if (view !== null || destroyed) return;
    const asked = inUse;
    try {
      const mounted = views[asked]({ store, root: body, chooser: options.chooser, failed: withdraw });
      if (inUse === asked) view = mounted; else mounted.destroy();
    } catch (error) {
      if (asked === 'native') throw error;
      withdraw();
    }
    panel.dataset['workbenchView'] = inUse;
  };

  const parts = [
    { name: 'delivery', host: deliveryHost, mount: options.host.mountDelivery, wanted: () => store.get().delivering },
    { name: 'light-edit', host: lightEditHost, mount: options.host.mountLightEdit, wanted: () => store.get().panel === 'judgments' && !store.get().delivering },
  ];
  const standing = new Map<string, { readonly scope: WorkbenchPartScope; readonly part: WorkbenchPart }>();
  const same = (left: WorkbenchPartScope, right: WorkbenchPartScope): boolean => left.bookId === right.bookId && left.revisionId === right.revisionId && left.runId === right.runId;
  const keepPlace = (name: string): void => {
    const held = standing.get(name), place = held?.part.place?.();
    if (held !== undefined && place !== undefined) store.keepPartPlace(name, held.scope, place);
  };
  /** Writes every standing part's unsaved words; `false` keeps it and the editor where they are. */
  const settleParts = async (): Promise<boolean> => {
    for (const [name, held] of standing) {
      keepPlace(name);
      if ((await held.part.flush?.()) !== false) continue;
      // The part says why beside its own words; it is brought back into view for that.
      if (name === 'delivery') { column.showWorkbench(); draw(); store.deliver(); }
      options.host.setStatus('还有没保存的整理内容，请先处理。', 'error');
      return false;
    }
    return true;
  };
  const paintParts = (): void => {
    const scope = store.partScope();
    const state = store.get();
    const problem = state.ledger?.syncPending ? '本轮意见未同步，只能回看。请重新读取后再作决定。' : state.readProblem;
    recovery.hidden = !problem;
    why.textContent = problem ?? '';
    for (const { name, host, mount, wanted } of parts) {
      const show = shown === 'workbench' && wanted(), held = standing.get(name);
      if (show && mount !== undefined && scope !== null && (held === undefined || !same(held.scope, scope))) void mountPart(name, host, mount, scope);
      const owned = standing.get(name);
      host.hidden = !(show && owned && scope !== null && same(owned.scope, scope));
    }
    returnHost.hidden = !(shown === 'workbench' && store.get().comparing);
    body.hidden = !returnHost.hidden || store.get().delivering && !deliveryHost.hidden;
  };
  let ledgerSeen = '';
  /** A part reads the same ledger; a newer revision of it is the part's to take up, with its own words kept. */
  const tellParts = (): void => {
    const { ledger } = store.get(), seen = ledger === null ? '' : `${ledger.key.ledgerId}:${ledger.revision}`;
    if (seen === ledgerSeen) return;
    ledgerSeen = seen;
    const scope = store.partScope();
    for (const held of standing.values()) if (scope !== null && same(held.scope, scope)) held.part.changed?.();
  };
  const replacing = new Set<string>();
  const mountPart = async (name: string, host: HTMLElement, mount: MountWorkbenchPart, scope: WorkbenchPartScope): Promise<void> => {
    if (replacing.has(name)) return;
    replacing.add(name);
    try {
      const held = standing.get(name);
      if (held !== undefined) {
        keepPlace(name);
        // Unsaved words of another revision are never thrown away for a newer one.
        if ((await held.part.flush?.()) === false || destroyed) return;
        const current = store.partScope();
        if (current === null || !same(current, scope)) { queueMicrotask(() => { if (!destroyed) paintParts(); }); return; }
        if (shown !== 'workbench' || !parts.some(part => part.name === name && part.wanted())) return;
        held.part.destroy();
        standing.delete(name);
        host.replaceChildren();
      }
      standing.set(name, { scope, part: mount(host, scope, store.partPlace(name, scope)) });
      host.hidden = false;
      if (name === 'delivery') body.hidden = true;
    } finally { replacing.delete(name); }
  };

  // A component view draws in the microtask its change queued: the title to focus is there in the one after it.
  const focusTitle = (): void => queueMicrotask(() => {
    if (!destroyed) (!returnHost.hidden ? returnHost : !deliveryHost.hidden ? deliveryHost : body.querySelector<HTMLElement>('[data-workbench-title]'))?.focus();
  });
  let surfaceSeen = '';
  /** Another surface took the place of the control the editor had just used: the keyboard goes to its title, not to nowhere. */
  const followFocus = (): void => {
    const { panel: part, surface } = store.get(), seen = `${part}:${surface}`, changed = seen !== surfaceSeen;
    surfaceSeen = seen;
    if (changed && shown === 'workbench' && body.contains(document.activeElement)) queueMicrotask(() => { if (!body.contains(document.activeElement)) focusTitle(); });
  };
  function openPanel(target: WorkbenchPanel, surface?: TasksSurface): void {
    column.showWorkbench();
    draw();
    store.show(target, surface);
  }
  function openTab(tab: WorkbenchTab, from?: HTMLElement | null): void {
    if (from !== undefined) opener = from;
    if (tab === 'outline') { column.showOutline(); return; }
    if (tab === 'comments') {
      // The judgements stand in this tab once the ledger has any; the marks on the text stay one step away.
      if ((store.get().ledger?.judgments.length ?? 0) > 0) openPanel('judgments'); else column.showComments();
      return;
    }
    openPanel('tasks', store.get().full === null ? 'commission' : store.get().surface);
  }
  function closeWorkbench(): void {
    const back = opener;
    opener = null;
    column.hideWorkbench();
    (back?.isConnected === true && !back.hidden ? back : leadButton.hidden ? null : leadButton)?.focus();
  }

  async function openReturned(from: HTMLButtonElement) {
    if (!store.host.returned || returned?.flush() === false || !(await settleParts()) || destroyed) return;
    opener = from;
    column.showWorkbench();
    draw();
    store.compareReturn();
    returned ??= mountReturnedWorkspace(returnHost, store, store.host.returned, {
      settleParts, focusTitle, draftChanged: () => standing.get('delivery')?.part.refresh?.(),
    });
    returned.open();
    focusTitle();
  }
  returnButton.addEventListener('click', () => void openReturned(returnButton));
  leadButton.addEventListener('click', () => {
    const now = store.lead();
    if (now === null || returned?.flush() === false) return;
    if (now.runId) { store.host.openRun(now.runId); return; }
    if (now.action === 'compare-return') { void openReturned(leadButton); return; }
    opener = leadButton;
    if (now.action === 'prepare-delivery') { column.showWorkbench(); draw(); store.deliver(); }
    else openPanel('tasks', now.action === 'view-gaps' || now.action === 'view-progress' ? 'progress' : 'commission');
    focusTitle();
  });

  // The input method owns its keys and its node first (§14.3): results wait until the words are on the page.
  panel.addEventListener('compositionstart', () => store.hold());
  panel.addEventListener('compositionend', () => store.release());
  panel.addEventListener('focusout', () => store.release());
  panel.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    event.preventDefault(); event.stopPropagation();
    const expanded = store.get().panel === 'judgments' ? store.get().expandedId : null;
    if (expanded !== null && (event.target as HTMLElement).closest(`[data-judgment-id="${CSS.escape(expanded)}"]`) !== null) {
      store.toggle(expanded);
      body.querySelector<HTMLElement>(`[data-judgment-id="${CSS.escape(expanded)}"]`)?.focus();
      return;
    }
    closeWorkbench();
  });

  const paintLead = (): void => {
    const now = store.lead(), { readProblem } = store.get();
    const line = now?.line ?? readProblem ?? '';
    if (leadLine.textContent !== line) leadLine.textContent = line;
    leadButton.hidden = now === null;
    returnButton.hidden = now?.action === 'compare-return';
    returnButton.setAttribute('aria-expanded', String(shown === 'workbench' && store.get().comparing));
    if (store.host.returned) {
      const [entry, other] = returnButton.hidden ? [leadButton, returnButton] : [returnButton, leadButton];
      entry.dataset['returned'] = 'open';
      delete other.dataset['returned'];
    }
    if (now !== null) {
      if (leadButton.textContent !== now.label) leadButton.textContent = now.label;
      leadButton.dataset['leadAction'] = now.action;
    }
    // One primary button on a screen: the open commission's own start has it.
    leadButton.className = shown === 'workbench' ? 'btn secondary' : 'btn primary';
    leadButton.setAttribute('aria-expanded', String(shown === 'workbench'));
  };
  const paintTabs = (): void => {
    const selected: WorkbenchTab | null = shown === 'workbench' ? store.get().panel === 'judgments' ? 'comments' : 'tasks' : shown;
    tabs.hidden = selected === null;
    for (const button of tabButtons) {
      const on = button.dataset['workbenchTab'] === selected;
      button.setAttribute('aria-selected', String(on));
      button.tabIndex = on ? 0 : -1;
    }
    if (shown === 'workbench' && selected !== null) panel.setAttribute('aria-labelledby', `workbench-tab-${selected}`);
  };
  const off = store.subscribe(() => { paintLead(); paintTabs(); tellParts(); paintParts(); });
  const offFocus = store.subscribe(followFocus);
  paintLead(); paintTabs();

  return {
    store, lead, tabs, panel,
    start: () => { if (started || destroyed) return; started = true; void store.readReturns(); void store.refresh(); },
    openReturns: () => void openReturned(returnButton.hidden ? leadButton : returnButton),
    openTab,
    columnShows(tab) {
      shown = tab;
      panel.hidden = tab !== 'workbench';
      paintLead(); paintTabs(); paintParts();
    },
    viewInUse: () => inUse,
    judges: (markId) => judgedMarks(store.get().ledger).has(markId),
    openMark(markId) {
      const id = judgedMarks(store.get().ledger).get(markId);
      if (id === undefined) return;
      opener = null;
      openPanel('judgments');
      store.openJudgment(id);
      queueMicrotask(() => { const card = body.querySelector<HTMLElement>(`[data-judgment-id="${CSS.escape(id)}"]`); card?.scrollIntoView({ block: 'nearest' }); card?.focus({ preventScroll: true }); });
    },
    settle: async () => (returned?.flush() ?? true) && await settleParts(),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      returned?.destroy();
      for (const [name, held] of standing) { keepPlace(name); held.part.destroy(); }
      standing.clear();
      off();
      offFocus();
      view?.destroy();
      view = null;
      store.destroy();
      lead.remove(); tabs.remove(); panel.remove();
    },
  };
}
