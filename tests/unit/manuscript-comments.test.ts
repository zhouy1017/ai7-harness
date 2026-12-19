import * as toastModule from '../../src/renderer/components/toast.js';
import { markDrafts } from '../../src/renderer/mark-drafts.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorialCardCache, mountEditorialMarks, editorialCommentStartFromFragments, editorialCommentStart, stackEditorialComments, pickEditorialComment } from '../../src/renderer/editorial-marks.js';
import { matchesEditorialMarkFilter } from '../../src/renderer/editorial-mark-filter.js';
import type { EditorialMarkAnchorProjection, EditorialMarkCardProjection, ManuscriptWindowProjection } from '../../src/shared/protocol.js';
import { collectTechnicalDisclosures, setTechnicalLayerVisible, technicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { installMiniDom, miniDocument, MiniElement } from '../support/mini-dom.js';

const card: EditorialMarkCardProjection = {
  categoryKey: 'editor', categoryLabel: '编辑人工修订', markId: 'comment', kind: 'annotation', status: 'open', anchorState: 'exact', highlightColor: null,
  blockId: 'block', fromGrapheme: 0, toGrapheme: 2, pinnedText: '合成', body: '公开合成批注', replies: [], basis: [],
  source: { kind: 'editor', origin: null, label: null, taskId: null, editorName: '责编' }, suggestion: null,
  convertedFrom: null, resolvedFrom: null, changedElsewhere: false, conflict: null, exportDisposition: 'exported-by-default',
  createdAt: '2026-11-07T00:00:00Z', updatedAt: '2026-11-07T00:00:00Z',
  pin: { revisionId: 'revision', revisionLabel: '1', journalSequence: 0, blockDigest: 'digest' },
};
const anchor = (value = card): EditorialMarkAnchorProjection => ({
  markId: value.markId, kind: value.kind, blockId: value.blockId, fromGrapheme: value.fromGrapheme, toGrapheme: value.toGrapheme,
  anchorState: value.anchorState === 'exact' ? 'exact' : 'drifted', status: value.status, highlightColor: null, sourceKind: value.source.kind,
  sourceOrigin: value.source.origin, sourceLabel: value.source.label, categoryKey: value.categoryKey, categoryLabel: value.categoryLabel,
  disposition: value.suggestion?.decision?.disposition ?? null, deletedText: null, insertedText: null, conflict: null,
});
const windowOf = (): ManuscriptWindowProjection => ({
  bookId: 'book', manuscriptId: 'manuscript', branchId: 'branch', revisionId: 'revision', journalSequence: 0, workingDigest: 'digest',
  blocks: [{ blockId: 'block', kind: 'paragraph', text: '公开合成测试段落', digest: 'digest', position: 1 }], marks: [anchor()], marksTruncated: false,
} as unknown as ManuscriptWindowProjection);
const deferred = <T>() => { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; }); return { promise, resolve, reject }; };
const suggestion: EditorialMarkCardProjection = { ...card, kind: 'change-suggestion', suggestion: { itemId: 'item', changeType: 'replace', currentText: '合成', proposedText: '改后', rationale: '理由', atomicGroupId: null, decision: null, application: null } };

it('searches original wording, replacement, rationale and category, case-insensitively (#1429)', () => {
  const value = { ...suggestion, suggestion: { ...suggestion.suggestion!, proposedText: 'ABC改后' } };
  const filter = { selectedCategories: new Set<'editor'>(), selectedModels: new Set<string>(), status: 'all' as const, keyword: '' };
  for (const keyword of ['合成', 'abc', '理由', '编辑人工修订']) {
    expect(matchesEditorialMarkFilter(anchor(value), value, { ...filter, keyword })).toBe(true);
  }
  expect(matchesEditorialMarkFilter(anchor(value), value, { ...filter, keyword: '未匹配的检索' })).toBe(false);
});

it('filters handled states and frozen models without treating an open conflict as handled (#1454)', () => {
  const filter = { selectedCategories: new Set<'editor'>(), selectedModels: new Set<string>(), status: 'handled' as const, keyword: '' };
  for (const status of ['applied', 'resolved'] as const) expect(matchesEditorialMarkFilter({ ...anchor(), status }, card, filter)).toBe(true);
  expect(matchesEditorialMarkFilter({ ...anchor(), disposition: 'rejected' }, card, filter)).toBe(true);
  expect(matchesEditorialMarkFilter({ ...anchor(), status: 'applied', conflict: 'unresolved' }, card, filter)).toBe(false);
  const ai = { ...card, source: { ...card.source, kind: 'ai7' as const, modelLabel: '模型甲@high' } };
  const modelFilter = { ...filter, status: 'all' as const, selectedModels: new Set(['模型甲@high']) };
  expect(matchesEditorialMarkFilter(anchor(ai), ai, modelFilter)).toBe(true);
  expect(matchesEditorialMarkFilter(anchor(), card, modelFilter)).toBe(false);
  expect(matchesEditorialMarkFilter(anchor(ai), { ...ai, source: { ...ai.source, modelLabel: '模型乙' } }, modelFilter)).toBe(false);
});

it('stacks all five measured cards in anchor order with ten pixel gaps, including offscreen buffers', () => {
  const items = [{ desiredTop: 200, measuredHeight: 90 }, { desiredTop: -190, measuredHeight: 40 },
    { desiredTop: 190, measuredHeight: 120 }, { desiredTop: 200, measuredHeight: 60 }, { desiredTop: 201, measuredHeight: 80 }];
  const placed = stackEditorialComments(items);
  expect(placed.map((item) => item.top)).toEqual([8, 190, 320, 420, 490]);
  expect(items[0]?.desiredTop).toBe(200);
});

it('coalesces pending reads, keeps a card across an unrelated autosave, and reads it again once its mark or paragraph changed (#1523)', async () => {
  const cache = new EditorialCardCache(); const page = windowOf(); cache.sync(page);
  const pending = deferred<EditorialMarkCardProjection>(); const fetch = vi.fn(() => pending.promise);
  const reads = Array.from({ length: 8 }, () => cache.read(card.markId, fetch));
  await Promise.resolve(); expect(fetch).toHaveBeenCalledTimes(1);
  pending.resolve(card); await Promise.all(reads);
  expect(await cache.read(card.markId, fetch)).toBe(card); expect(fetch).toHaveBeenCalledTimes(1);
  // The pane's own command answered it: no second read. Any other fresh snapshot reads it again behind the card on screen.
  cache.sync({ ...page, marks: [...page.marks] }, false);
  expect(await cache.read(card.markId, fetch)).toBe(card); expect(fetch).toHaveBeenCalledTimes(1);
  const changed = vi.fn(); const watched = new EditorialCardCache(changed); watched.sync(page);
  await watched.read(card.markId, async () => card);
  watched.sync({ ...page, marks: [...page.marks] });
  const same = vi.fn(async () => ({ ...card }));
  expect(await watched.read(card.markId, same)).toBe(card); for (let turn = 0; turn < 12; turn++) await Promise.resolve();
  expect(same).toHaveBeenCalledTimes(1); expect(watched.cards.get(card.markId)).toBe(card); expect(changed).not.toHaveBeenCalled();
  const replied = { ...card, replies: [{ replyId: 'reply', body: '别处添加的回复', createdAt: card.createdAt }] };
  watched.sync({ ...page, marks: [...page.marks] });
  expect(await watched.read(card.markId, async () => replied)).toBe(card); for (let turn = 0; turn < 12; turn++) await Promise.resolve();
  expect(watched.cards.get(card.markId)).toBe(replied); expect(changed).toHaveBeenCalledWith(card.markId);
});

it('an explicit open reads a held card again once its words changed, and returns an unchanged card at once (#1523)', async () => {
  const cache = new EditorialCardCache(); const page = windowOf(); cache.sync(page);
  await cache.read(card.markId, async () => card);
  const unchanged = vi.fn(async () => card);
  expect(await cache.current(card.markId, unchanged)).toBe(card); expect(unchanged).not.toHaveBeenCalled();
  // Typing inside the words drifts the mark: the pane keeps the card on screen, but an open must not show 接受并应用 as before.
  cache.sync({ ...page, marks: page.marks.map(mark => ({ ...mark, anchorState: 'drifted' as const })), blocks: page.blocks.map(block => ({ ...block, digest: 'typed' })) });
  const drifted = { ...card, anchorState: 'drifted' as const };
  const pending = deferred<EditorialMarkCardProjection>(); const fetch = vi.fn(() => pending.promise);
  const opened = cache.current(card.markId, fetch);
  expect(await cache.read(card.markId, fetch)).toBe(card);
  pending.resolve(drifted);
  expect(await opened).toBe(drifted); expect(fetch).toHaveBeenCalledTimes(1);
});

it('stacks around the chosen card and clamps it without losing earlier cards (#1451)', () => {
  const items = Array.from({ length: 4 }, (_, i) => ({ desiredTop: 100 + i, measuredHeight: 50 }));
  expect(stackEditorialComments(items, 2).map(item => item.top)).toEqual([-18, 42, 102, 162]);
  expect(stackEditorialComments(items, 2, { top: 0, height: 120 }).map(item => item.top)).toEqual([-50, 10, 70, 130]);
  expect(stackEditorialComments(items, 2, { top: 150, height: 120 }).map(item => item.top)).toEqual([30, 90, 150, 210]);
  expect(stackEditorialComments(items).map(item => item.top)).toEqual([100, 160, 220, 280]);
});

it('picks the shortest range, prefers a start over an end and keeps window-order ties (#1451)', () => {
  const outer = { ...anchor(), markId: 'outer', fromGrapheme: 0, toGrapheme: 10 };
  const inner = { ...outer, markId: 'inner', fromGrapheme: 2, toGrapheme: 4 };
  const next = { ...inner, markId: 'next', fromGrapheme: 4, toGrapheme: 6 };
  const twin = { ...inner, markId: 'twin' };
  const highlight = { ...inner, markId: 'highlight', kind: 'personal-highlight' as const };
  const marks = [outer, inner, twin, next, highlight];
  expect(pickEditorialComment([highlight], 'block', 3)).toBeUndefined();
  expect(pickEditorialComment(marks, 'block', 3)?.markId).toBe('inner');
  expect(pickEditorialComment(marks, 'block', 4)?.markId).toBe('next');
  expect(pickEditorialComment(marks, 'block', 6)?.markId).toBe('next');
  expect(pickEditorialComment(marks, 'block', 11)).toBeUndefined();
});

it('fences old Book/branch/window reads and never overwrites a newer command card', async () => {
  const cache = new EditorialCardCache(); const page = windowOf(); cache.sync(page);
  const old = deferred<EditorialMarkCardProjection>(); const read = cache.read(card.markId, () => old.promise);
  await Promise.resolve(); cache.put({ ...card, status: 'resolved', body: '命令返回最新正文' }); old.resolve(card);
  expect(await read).toBeUndefined(); expect(cache.cards.get(card.markId)?.status).toBe('resolved');
  for (const next of [{ ...page, bookId: 'other' }, { ...page, branchId: 'other' }, { ...page, blocks: [] }]) {
    const pending = deferred<EditorialMarkCardProjection>(); cache.clear(); const stale = cache.read(card.markId, () => pending.promise);
    await Promise.resolve(); cache.sync(next); pending.resolve(card);
    expect(await stale).toBeUndefined(); expect(cache.cards.size).toBe(0);
  }
  cache.put({ ...card, kind: 'personal-highlight' }); expect(cache.cards.size).toBe(0);
});

it('drops queued reads on a new projection while running reads keep their shared slots (#1459)', async () => {
  const cache = new EditorialCardCache(); cache.sync(windowOf());
  const held = Array.from({length:4},()=>deferred<EditorialMarkCardProjection>());
  const running = held.map((value,index)=>cache.read(`running-${index}`,()=>value.promise));
  const obsolete = vi.fn(async()=>card);
  const queued = cache.read('queued',obsolete);
  await Promise.resolve(); cache.clear();
  await expect(queued).resolves.toBeUndefined(); expect(obsolete).not.toHaveBeenCalled();
  const latest = vi.fn(async()=>card); const next = cache.read(card.markId,latest);
  await Promise.resolve(); expect(latest).not.toHaveBeenCalled();
  held.forEach(value=>value.resolve(card));
  await Promise.all(running); await expect(next).resolves.toBe(card);
  expect(latest).toHaveBeenCalledOnce(); expect(cache.cards.size).toBe(1);
});

it('does not retry a failed read on scrolling until its version changes', async () => {
  const cache = new EditorialCardCache(); const page = windowOf(); cache.sync(page);
  const fetch = vi.fn(async (): Promise<EditorialMarkCardProjection> => { throw new Error('read failed'); });
  await expect(cache.read(card.markId, fetch)).rejects.toThrow('read failed');
  await expect(cache.read(card.markId, fetch)).rejects.toThrow('read failed'); expect(fetch).toHaveBeenCalledTimes(1);
  cache.sync({ ...page, blocks: [{ ...page.blocks[0]!, digest: 'next' }] });
  await expect(cache.read(card.markId, fetch)).rejects.toThrow('read failed'); expect(fetch).toHaveBeenCalledTimes(2);
});

it('coalesces explicit retries and fences a stale retry failure after a returned command card', async () => {
  const cache = new EditorialCardCache(); cache.sync(windowOf());
  await expect(cache.read(card.markId, async () => { throw new Error('transient'); })).rejects.toThrow('transient');
  const pending = deferred<EditorialMarkCardProjection>(); const fetch = vi.fn(() => pending.promise);
  const retry = cache.read(card.markId, fetch, true); const second = cache.read(card.markId, fetch, true);
  await Promise.resolve(); expect(fetch).toHaveBeenCalledTimes(1);
  const current = { ...card, body: '命令返回的新正文', status: 'resolved' as const }; cache.put(current);
  pending.reject(new Error('obsolete failure'));
  await expect(retry).resolves.toBeUndefined(); await expect(second).resolves.toBeUndefined();
  expect(cache.cards.get(card.markId)).toBe(current); expect(cache.failed(card.markId)).toBe(false);
});

// The real pane owner with measured boundary doubles: no Electron or manuscript persistence.
describe('comments command parity and refresh continuity', () => {
  let technicalBefore: boolean;
  let restore: () => void; let frames: Array<() => void>; let mounted: ReturnType<typeof mountEditorialMarks> | undefined;
  beforeEach(() => {
    for (const draft of markDrafts.list(windowOf())) markDrafts.discard(draft.scope, draft.place);
    restore = installMiniDom(); frames = []; technicalBefore = technicalLayerVisible; setTechnicalLayerVisible(false);
    const create = miniDocument.createElement;
    vi.spyOn(miniDocument, 'createElement').mockImplementation((tag) => {
      const node = create(tag);
      if (tag === 'textarea') Object.assign(node, { select: () => node.setSelectionRange(0, node.value.length) });
      Object.assign(node, { moveBefore: (child: MiniElement, before: MiniElement | null) => node.insertBefore(child, before) });
      Object.assign(node, { style: {}, clientHeight: 600, getClientRects: () => [node.getBoundingClientRect()], getBoundingClientRect: () => ({ top: 50, bottom: 230, left: 600, right: 920, width: 320, height: 180 }) });
      let hidden = false;
      Object.defineProperty(node, 'hidden', { get: () => hidden, set: (value: boolean) => { hidden = value; if (value && node.contains(miniDocument.activeElement)) miniDocument.activeElement = null; } });
      Object.defineProperty(node, 'firstElementChild', { get: () => node.children[0] ?? null });
      return node;
    });
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), getSelection: () => null });
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => { frames.push(fn); return frames.length; });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    Object.assign(miniDocument.body, { getBoundingClientRect: () => ({ top: 0, left: 0, right: 1000, bottom: 700, width: 1000, height: 700 }) });
    vi.stubGlobal('getComputedStyle', () => ({ position: 'static' }));
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    vi.stubGlobal('HTMLDetailsElement', MiniElement);
    vi.stubGlobal('HTMLFormElement', MiniElement);
  });
  afterEach(() => { mounted?.destroy(); mounted = undefined; setTechnicalLayerVisible(technicalBefore); vi.restoreAllMocks(); vi.unstubAllGlobals(); restore(); });
  async function paint() { for (let n = 0; n < 24; n++) { await Promise.resolve(); frames.splice(0).forEach((fn) => fn()); } }
  function measuredPane(ui: ReturnType<typeof mount>, id: string, height: () => number) {
    const pane = ui.pane.querySelector<HTMLElement>('.manuscript-comments-scroll')!;
    const canvas = ui.pane.querySelector<HTMLElement>('.manuscript-comments-canvas')!;
    const node = ui.pane.querySelector<HTMLElement>(`[data-comment-card="${id}"]`)!;
    canvas.style.height = '300px'; let offset = 0;
    Object.assign(pane, { clientHeight: 300, getBoundingClientRect: () => ({ top: 100, bottom: 400, height: 300 }) });
    Object.defineProperty(pane, 'scrollTop', { get: () => offset, set: (value: number) => { offset = Math.max(0, Math.min(Math.round(value), Number.parseFloat(canvas.style.height) - 300)); } });
    node.getBoundingClientRect = () => { const top = 100 + (Number.parseFloat(node.style.top) || 0) - offset, size = height(); return { top, bottom: top + size, height: size } as DOMRect; };
    Object.assign(ui.block, { getBoundingClientRect: () => ({ top: 220, bottom: 230, height: 10 }) });
    return { pane, node, canvas };
  }
  function mount(value = card, others: EditorialMarkCardProjection[] = [], extra: Record<string, unknown> = {}) {
    let page: ManuscriptWindowProjection = { ...windowOf(), marks: [anchor(value), ...others.map(anchor)] }; let latest = value; let enabled = true; let caret = 10; let nativeCaret = 10; let rangeKind = 'none';
    const host = document.createElement('div'); const scroll = document.createElement('div'); const pane = document.createElement('aside');
    miniDocument.body.append(host as unknown as MiniElement, scroll as unknown as MiniElement, pane as unknown as MiniElement);
    const block = document.createElement('p'); block.dataset['blockId'] = 'block'; host.append(block);
    window.getSelection = () => ({isCollapsed:rangeKind==='none',anchorNode:block,anchorOffset:nativeCaret}) as unknown as Selection;
    const get = vi.fn(async (input: { markId: string }) => others.find((other) => other.markId === input.markId) ?? latest);
    const update = vi.fn(async (input: { action: string; status: 'open' | 'resolved'; body: string }) => {
      latest = input.action === 'reply' ? { ...latest, replies: [{ replyId: 'reply', body: input.body, createdAt: card.createdAt }] } : { ...latest, status: input.status };
      return { markId: latest.markId, card: latest, marks: [anchor(latest)], marksTruncated: false };
    });
    const create = vi.fn(async (_input: Record<string, unknown>) => ({ markId: 'new', card: null, marks: [anchor()], marksTruncated: false }));
    const decide = vi.fn(async (_input: Record<string, unknown>) => ({ markId: latest.markId, card: latest, marks: [anchor(latest)], marksTruncated: false }));
    const apply = vi.fn(async (_input: Record<string, unknown>) => ({ markId: latest.markId, card: latest, marks: [anchor(latest)], marksTruncated: false, window: page, application: {} }));
    const write = vi.fn(async (operation: () => Promise<unknown>) => operation());
    const status = vi.fn(); const active = vi.fn();
    // The window's later pages (#1604) and the service's answer to 下一条 under a category or model filter.
    const pageAt = vi.fn(async (_input: Record<string, unknown>): Promise<unknown> => { throw new Error('no page'); });
    const find = vi.fn(async (_input: Record<string, unknown>): Promise<{ mark: { markId: string; blockId: string; fromGrapheme: number } | null }> => ({ mark: null }));
    const linked = vi.fn((id: string | null) => {
      for (const node of host.querySelectorAll<HTMLElement>('[data-mark-id]')) { node.classList.remove('manuscript-comments-anchor'); if (node.dataset['markId'] === id) node.classList.add('manuscript-comments-anchor'); }
    });
    const outcome = vi.fn(async (_input: Record<string, unknown>): Promise<unknown> => { throw new Error('outcome unavailable'); });
    const receipt = vi.fn(async (input: Record<string, unknown>) => ({ state: input['recovery'] === 'confirming' ? 'confirming' : 'unresolved', clientEffectId: input['clientEffectId'], reason: '结果待确认' }));
    const options = { host, scroll, comments: { host: pane, enabled: () => enabled },
      editor: { currentWindow: () => page, setMarks: (marks: EditorialMarkAnchorProjection[], _truncated: boolean, marksPage?: ManuscriptWindowProjection['marksPage']) => { const { marksPage: _held, ...rest } = page; page = { ...rest, marks, ...(marksPage === undefined ? {} : { marksPage }) }; }, setActiveMark: active, setLinkedMark: linked, setVisibleMarkIds: vi.fn(), captureContinuity: () => ({ head: { blockId: 'block', grapheme: caret } }), followNativeCaret: () => { const selection = window.getSelection(); return selection?.isCollapsed === false ? null : { blockId: 'block', grapheme: nativeCaret }; }, focus: vi.fn(), selectRange: vi.fn(), flush: async () => undefined,
        selectedRange: () => ({ kind: rangeKind, blockId: 'block', blockDigest: 'digest', fromGrapheme: 0, toGrapheme: 2, text: '合成' }) },
      api: { createEditorialMark: create, getManuscriptWindowAt: pageAt, findPendingMark: find, inspectReviewFindingOfMark: async () => null, getManuscriptApplyOutcome: outcome, inspectApplyReceipt: receipt, getEditorialMarkCard: get, updateEditorialMark: update, recordChangeSuggestionDecision: decide, applyChangeSuggestion: apply,
        inspectProposalWorkspace: async () => ({ items: [], offerWorkspace: false }), recordLearningReasonAsk: async () => null },
      busy: () => false, writeManuscript: write, setStatus: status, errorMessage: (_error: unknown, fallback: string) => fallback, ...extra,
    } as unknown as Parameters<typeof mountEditorialMarks>[0];
    const apiSpies = Object.keys(options.api).map(name => ({ name, spy: vi.spyOn(options.api, name as keyof typeof options.api) }));
    mounted = mountEditorialMarks(options);
    return { host, pane, block, scroll, focus: options.editor.focus, get, create, update, apiSpies, decide, apply, write, status, active, linked, outcome, receipt, pageAt, find, held: () => page.marks.map((mark) => mark.markId),
      setRange: (next: string) => { rangeKind = next; }, setCaret: (next: number) => { caret = nativeCaret = next; }, setNativeCaret: (next: number) => { nativeCaret = next; }, open: () => mounted!.openMark(value.markId), refresh: () => mounted!.refreshComments(),
      setEnabled: (next: boolean) => { enabled = next; mounted!.refreshComments(); },
      setPage: (next: Partial<ManuscriptWindowProjection>) => { page = { ...page, ...next }; mounted!.refreshComments(); },
    };
  }
  async function draftComposer(ui: ReturnType<typeof mount>, body = '公开合成撰写草稿', kind = 'annotation') {
    ui.setRange('range'); ui.pane.querySelector<HTMLButtonElement>(`[data-comments-add="${kind}"]`)!.click(); await paint();
    const node = ui.scroll.querySelector<HTMLElement>('[data-mark-composer]')!;
    const input = node.querySelector<HTMLTextAreaElement>('textarea')!;
    input.value = body; (input as unknown as MiniElement).dispatchEvent({ type: 'input' });
    return { node, input };
  }
  function openSelectionMenu(ui: ReturnType<typeof mount>) {
    vi.stubGlobal('Element', MiniElement); vi.stubGlobal('Node', MiniElement); ui.setRange('range');
    (ui.block as unknown as MiniElement).dispatchEvent({ type: 'contextmenu', bubbles: true });
    return document.querySelector<HTMLElement>('[data-mark-menu="selection"]')!;
  }
  function metadataOf(node: MiniElement): unknown[] {
    return [node.title, Object.fromEntries(node.attributes), { ...node.dataset }, ...node.children.flatMap(metadataOf)];
  }
  it.each([0, 2_000])('keeps a dense loaded window bounded over 46,000 paragraphs with %i comments (#2008)', async (count) => {
    const paragraphs = Array.from({ length: 46_000 }, (_, index) => ({ ...windowOf().blocks[0]!, blockId: 'p' + index, position: index + 1 }));
    const blocks = paragraphs.slice(22_950, 23_050);
    const cards = Array.from({ length: count }, (_, index) => ({ ...card, markId: 'dense-' + index, blockId: blocks[index % blocks.length]!.blockId }));
    const ui = mount();
    const byId = new Map(cards.map(item => [item.markId, item]));
    ui.get.mockImplementation(async ({ markId }) => byId.get(markId)!);
    let start = 0;
    for (const [index, item] of blocks.entries()) {
      const node = document.createElement('p');
      node.dataset['blockId'] = item.blockId;
      node.getBoundingClientRect = () => ({ top: (index - start) * 500 + 50, bottom: (index - start) * 500 + 180 } as DOMRect);
      ui.host.append(node);
    }
    const scan = vi.spyOn(ui.host, 'querySelector');
    const draw = async () => { await new Promise<void>(done => setImmediate(done)); frames.splice(0).forEach(fn => fn()); };
    const t0 = performance.now();
    ui.setPage({ blocks, marks: cards.map(anchor) });
    const blocking = performance.now() - t0;
    await draw(); await draw();
    const open = performance.now() - t0, first = ui.get.mock.calls.length;
    const expanded = performance.now();
    if (count) { await mounted!.openMark('dense-0'); await draw(); }
    const expand = performance.now() - expanded;
    const times: number[] = [];
    for (start = 1; start <= 5; start++) {
      const t = performance.now();
      (ui.scroll as unknown as MiniElement).dispatchEvent({ type: 'scroll' });
      await draw(); await draw();
      times.push(Math.round(performance.now() - t));
    }
    const t = performance.now();
    start = 5;
    ui.setEnabled(false); await draw(); ui.setEnabled(true); await draw();
    console.info('[#2008 benchmark]', JSON.stringify({ count, open: Math.round(open), blocking: Math.round(blocking), first,
      expand: count ? Math.round(expand) : null, scans: scan.mock.calls.length, times, reads: ui.get.mock.calls.length, reopen: Math.round(performance.now() - t) }));
    expect(ui.held()).toEqual(cards.map(item => item.markId));
    if (!count) {
      expect(ui.get).not.toHaveBeenCalled();
      expect(ui.pane.querySelector('[data-comment-card]')).toBeNull();
      return;
    }
    expect(first).toBe(20);
    expect(ui.get).toHaveBeenCalledTimes(120);
    expect(scan.mock.calls.length).toBeLessThan(10);
    expect(ui.pane.querySelector('[data-mark-card="dense-5"]')).not.toBeNull();
  });
  it('ignores the just-measured card resize but restacks when its content grows', async () => {
    const callbacks = new Map<Element, ResizeObserverCallback>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(node: Element) { callbacks.set(node, this.callback); }
      unobserve(node: Element) { callbacks.delete(node); }
      disconnect() {}
    });
    const ui = mount(); await paint();
    const node = ui.pane.querySelector<HTMLElement>('[data-comment-card]')!;
    const { width, height } = node.getBoundingClientRect();
    const notify = (next: number) => callbacks.get(node)!([{ target: node, borderBoxSize: [{ inlineSize: width, blockSize: next }] } as unknown as ResizeObserverEntry], {} as ResizeObserver);
    const read = vi.spyOn(node, 'getBoundingClientRect');
    notify(height); await paint();
    expect(read).not.toHaveBeenCalled();
    notify(height + 30); await paint();
    expect(read).toHaveBeenCalled();
  });
  it('includes distant loaded comments when a keyword needs their bodies, without drawing them offscreen', async () => {
    const far = { ...card, markId: 'distant', blockId: 'far', body: '唯一的合成关键词' };
    const ui = mount(card, [far]);
    const block = document.createElement('p');
    block.dataset['blockId'] = 'far';
    block.getBoundingClientRect = () => ({ top: 900, bottom: 970 } as DOMRect);
    const words = document.createElement('span');
    words.dataset['markId'] = far.markId;
    const measure = vi.fn(block.getBoundingClientRect);
    words.getBoundingClientRect = measure;
    block.append(words);
    ui.host.append(block);
    await paint();
    expect(ui.get).toHaveBeenCalledTimes(1);
    const search = ui.pane.querySelector<HTMLInputElement>('[data-mark-search-input]')!;
    search.value = '合成关键词';
    (search as unknown as MiniElement).dispatchEvent({ type: 'input' });
    await paint();
    expect(ui.get).toHaveBeenCalledTimes(2);
    expect(ui.pane.querySelector('.editorial-mark-filter-summary')?.textContent).toContain('筛选出 1 条');
    expect(ui.pane.querySelector('[data-mark-card="distant"]')).toBeNull();
    expect(measure).not.toHaveBeenCalled();
  });
  it('leaves a judgement’s own card to the review workbench, and opens it from its words on the text (#1886)', async () => {
    vi.stubGlobal('Node', MiniElement); vi.stubGlobal('Element', MiniElement);
    const other = { ...card, markId: 'other' }, open = vi.fn();
    const ui = mount(card, [other], { judged: { holds: (markId: string) => markId === card.markId, open } });
    const words = document.createElement('span'); words.dataset['markId'] = card.markId; ui.block.append(words);
    await paint();
    expect([...ui.pane.querySelectorAll<HTMLElement>('[data-comment-card]')].map((node) => node.dataset['commentCard'])).toEqual(['other']);
    expect(ui.host.querySelector(`[data-mark-id="${card.markId}"]`)).not.toBeNull();
    (words as unknown as MiniElement).dispatchEvent({ ...{ type: 'click', bubbles: true, button: 0 } }); await paint();
    await mounted!.openMark(card.markId);
    expect(open.mock.calls).toEqual([[card.markId], [card.markId]]);
  });
  it('settles a folded row without writing editor nodes or replacing unrelated adopted sheets (#1689 R1)', async () => {
    const before = new CSSStyleSheet(); document.adoptedStyleSheets.push(before);
    const ui = mount(); await paint(); const replace = vi.spyOn(CSSStyleSheet.prototype, 'replaceSync');
    const { node } = await draftComposer(ui);
    Object.defineProperty(ui.block, 'style', { value: new Proxy(ui.block.style, { set() { throw new Error('editor-owned DOM write'); } }) });
    miniDocument.activeElement = miniDocument.body; (node as unknown as MiniElement).dispatchEvent({ type: 'focusout' }); await paint();
    const row = ui.scroll.querySelector<HTMLElement>('[data-mark-draft-row]')!; const writes = vi.fn();
    Object.defineProperty(row, 'style', { value: new Proxy(row.style, { set(target, key, value) { writes(); Reflect.set(target, key, value); return true; } }) });
    const count = replace.mock.calls.length; mounted!.reanchor(); await paint(); mounted!.reanchor(); await paint();
    expect(writes).not.toHaveBeenCalled(); expect(replace).toHaveBeenCalledTimes(count);
    expect(ui.block.getAttribute('style')).toBeNull(); expect(ui.block.className).toBe('');
    const later = new CSSStyleSheet(); document.adoptedStyleSheets.push(later); mounted!.destroy();
    expect(document.adoptedStyleSheets).toEqual([before, later]); expect(document.adoptedStyleSheets[0]).toBe(before); expect(document.adoptedStyleSheets[1]).toBe(later);
  });
  it('retains the closing scroll guard on Cancel and focus-loss folding, then releases it (#1689 R2)', async () => {
    const ui = mount(); await paint(); await draftComposer(ui);
    ui.scroll.querySelector<HTMLButtonElement>('[data-mark-action="cancel"]')!.click();
    expect(mounted!.ownsScroll()).toBe(true); await paint(); expect(mounted!.ownsScroll()).toBe(false);
    const { node } = await draftComposer(ui); miniDocument.activeElement = miniDocument.body;
    (node as unknown as MiniElement).dispatchEvent({ type: 'focusout', relatedTarget: miniDocument.body }); await Promise.resolve();
    expect(mounted!.ownsScroll()).toBe(true); await paint(); expect(mounted!.ownsScroll()).toBe(false);
  });
  it.each(['quote', 'cancel', 'submit'])('retains the textarea-to-%s focus transition while Chromium temporarily focuses BODY (#1689)', async action => {
    vi.stubGlobal('Node', MiniElement); vi.stubGlobal('Element', MiniElement);
    const ui = mount(); await paint(); const { node } = await draftComposer(ui);
    const target = action === 'quote' ? node : node.querySelector<HTMLButtonElement>(`[data-mark-action="${action}"]`)!;
    miniDocument.activeElement = miniDocument.body;
    (node as unknown as MiniElement).dispatchEvent({ type: 'focusout', relatedTarget: target as unknown as MiniElement, bubbles: true });
    await Promise.resolve(); expect(ui.scroll.querySelector('[data-mark-composer]') === node).toBe(true);
    target.focus(); await paint(); expect(ui.scroll.querySelector('[data-mark-composer]') === node).toBe(true);
    if (action === 'cancel') { target.click(); await paint(); expect(ui.scroll.querySelector('[data-mark-composer]')).toBeNull(); expect(markDrafts.list(windowOf())).toEqual([]); }
    if (action === 'submit') { (node.querySelector('form') as unknown as MiniElement).dispatchEvent({ type: 'submit' }); await paint(); expect(ui.create).toHaveBeenCalledTimes(1); expect(ui.create.mock.calls[0]?.[0]).toMatchObject({ body: '公开合成撰写草稿' }); }
    if (action !== 'submit') expect(ui.create).not.toHaveBeenCalled();
  });
  it('settles an indeterminate focus destination before folding, then folds on genuine external focus (#1689)', async () => {
    const ui = mount(); await paint(); const { node, input } = await draftComposer(ui);
    miniDocument.activeElement = miniDocument.body;
    (node as unknown as MiniElement).dispatchEvent({ type: 'focusout', relatedTarget: null }); await Promise.resolve();
    expect(ui.scroll.querySelector('[data-mark-composer]') === node).toBe(true);
    input.focus(); await paint(); expect(ui.scroll.querySelector('[data-mark-composer]') === node).toBe(true);
    miniDocument.activeElement = miniDocument.body;
    (node as unknown as MiniElement).dispatchEvent({ type: 'focusout', relatedTarget: null }); await paint();
    expect(ui.scroll.querySelector('[data-mark-composer]')).toBeNull(); expect(ui.scroll.querySelector('[data-mark-draft-row]')).not.toBeNull();
  });
  it.each(['success','failure','navigation'])('keeps a disabled Submit focus loss in flight and handles %s without stealing focus (#1689)', async outcome => {
    const ui = mount(); await paint(); const { node } = await draftComposer(ui); const answer = deferred<never>(); ui.create.mockReturnValueOnce(answer.promise);
    const submit = node.querySelector<HTMLButtonElement>('[data-mark-action="submit"]')!; submit.focus();
    (node.querySelector('form') as unknown as MiniElement).dispatchEvent({ type: 'submit' });
    miniDocument.activeElement = miniDocument.body;
    (node as unknown as MiniElement).dispatchEvent({ type: 'focusout', target: submit as unknown as MiniElement, relatedTarget: null }); await paint();
    expect.soft(ui.create).toHaveBeenCalledTimes(1); expect.soft(submit.disabled).toBe(true); expect.soft(ui.scroll.querySelector('[data-mark-composer]') === node).toBe(true);
    const elsewhere = document.createElement('button'); miniDocument.body.append(elsewhere as unknown as MiniElement);
    if (outcome === 'navigation') elsewhere.focus();
    if (outcome === 'failure') answer.reject(new Error('synthetic unavailable'));
    else answer.resolve({ markId:'new',card:null,marks:[anchor()],marksTruncated:false } as never);
    await paint(); expect(ui.create).toHaveBeenCalledTimes(1);
    if (outcome === 'failure') { expect(ui.scroll.querySelector('[data-mark-composer]') === node).toBe(true); expect(markDrafts.list(windowOf())[0]?.body).toBe('公开合成撰写草稿'); expect(submit.disabled).toBe(false); expect(ui.focus).not.toHaveBeenCalled(); }
    else { expect(ui.scroll.querySelector('[data-mark-composer]')).toBeNull(); expect(markDrafts.list(windowOf())).toEqual([]); if(outcome==='success')expect(ui.focus).toHaveBeenCalledTimes(1); else { expect(ui.focus).not.toHaveBeenCalled(); expect(document.activeElement).toBe(elsewhere); } }
  });
  it.each([...([false,true].flatMap(elsewhere=>[false,true].map(blurAfterRefusal=>({elsewhere,blurAfterRefusal,leaveAgain:false})))),{elsewhere:false,blurAfterRefusal:true,leaveAgain:true}])('keeps fast refusal open unless focus moves: $elsewhere; delayed blur: $blurAfterRefusal; leave after refocus: $leaveAgain (#1689)', async ({elsewhere,blurAfterRefusal,leaveAgain}) => {
    const ui=mount();await paint();const {node}=await draftComposer(ui);ui.create.mockRejectedValueOnce(new Error('synthetic refusal'));
    const submit=node.querySelector<HTMLButtonElement>('[data-mark-action="submit"]')!,form=node.querySelector('form')! as unknown as MiniElement;
    submit.focus();form.dispatchEvent({type:'submit'});miniDocument.activeElement=miniDocument.body;
    const blur=()=> (node as unknown as MiniElement).dispatchEvent({type:'focusout',target:submit as unknown as MiniElement,relatedTarget:null});
    if(!blurAfterRefusal)blur();await new Promise(resolve=>setTimeout(resolve,0));if(blurAfterRefusal)blur();
    expect(markDrafts.sending(windowOf(),markDrafts.list(windowOf())[0]!.place)).toBe(false);expect(submit.disabled).toBe(false);
    const other=document.createElement('button');miniDocument.body.append(other as unknown as MiniElement);if(elsewhere)other.focus();await paint();
    expect(ui.create).toHaveBeenCalledTimes(1);expect(markDrafts.list(windowOf())[0]?.body).toBe('公开合成撰写草稿');expect(ui.focus).not.toHaveBeenCalled();
    if(elsewhere){expect(ui.scroll.querySelector('[data-mark-composer]')).toBeNull();expect(ui.scroll.querySelector('[data-mark-draft-row]')).not.toBeNull();expect(document.activeElement).toBe(other);}
    else if(leaveAgain){const input=node.querySelector<HTMLTextAreaElement>('textarea')!;input.focus();(input as unknown as MiniElement).dispatchEvent({type:'focusin',bubbles:true});miniDocument.activeElement=miniDocument.body;(input as unknown as MiniElement).dispatchEvent({type:'focusout',bubbles:true,relatedTarget:null});await paint();expect(ui.scroll.querySelector('[data-mark-composer]')).toBeNull();expect(ui.scroll.querySelector('[data-mark-draft-row]')).not.toBeNull();expect(ui.focus).not.toHaveBeenCalled();}
    else {expect(ui.scroll.querySelector('[data-mark-composer]')===node).toBe(true);submit.focus();form.dispatchEvent({type:'submit'});await paint();expect(ui.create).toHaveBeenCalledTimes(2);expect(markDrafts.list(windowOf())).toEqual([]);expect(ui.focus).toHaveBeenCalledTimes(1);}
  });
  it.each(['body','elsewhere'])('folds after a refused textarea shortcut later loses focus to %s, retaining the exact draft (#1689)', async destination => {
    const ui=mount();await paint();const {node,input}=await draftComposer(ui);ui.create.mockRejectedValueOnce(new Error('synthetic refusal'));
    const form=node.querySelector<HTMLFormElement>('form')!;
    Object.assign(form,{requestSubmit:()=> (form as unknown as MiniElement).dispatchEvent({type:'submit'})});
    input.focus();(input as unknown as MiniElement).dispatchEvent({type:'keydown',key:'Enter',ctrlKey:true,bubbles:true});await paint();
    expect(ui.create).toHaveBeenCalledTimes(1);expect(document.activeElement).toBe(input);expect(ui.scroll.querySelector('[data-mark-composer]')).toBe(node);
    const other=document.createElement('button');miniDocument.body.append(other as unknown as MiniElement);
    if(destination==='body')miniDocument.activeElement=miniDocument.body;else other.focus();
    (input as unknown as MiniElement).dispatchEvent({type:'focusout',relatedTarget:destination==='body'?null:other,bubbles:true});await paint();
    expect(ui.scroll.querySelector('[data-mark-composer]')===null).toBe(true);expect(ui.scroll.querySelector('[data-mark-draft-row]')).not.toBeNull();
    expect(markDrafts.list(windowOf())[0]?.body).toBe('公开合成撰写草稿');expect(ui.focus).not.toHaveBeenCalled();expect(ui.create).toHaveBeenCalledTimes(1);
    if(destination==='elsewhere')expect(document.activeElement).toBe(other);
    ui.scroll.querySelector<HTMLButtonElement>('[data-mark-draft-row]')!.click();await paint();
    expect(ui.scroll.querySelector<HTMLTextAreaElement>('[data-mark-composer] textarea')?.value).toBe('公开合成撰写草稿');expect(ui.create).toHaveBeenCalledTimes(1);
  });
  it('does not claim another control\'s BODY blur after a focused-button send (#1689)', async () => {
    const ui=mount();await paint();const {node,input}=await draftComposer(ui);ui.create.mockRejectedValueOnce(new Error('synthetic refusal'));
    node.querySelector<HTMLButtonElement>('[data-mark-action="submit"]')!.focus();
    (node.querySelector('form') as unknown as MiniElement).dispatchEvent({type:'submit'});await paint();
    miniDocument.activeElement=miniDocument.body;
    (input as unknown as MiniElement).dispatchEvent({type:'focusout',relatedTarget:null,bubbles:true});await paint();
    expect(ui.scroll.querySelector('[data-mark-composer]')===null).toBe(true);expect(markDrafts.list(windowOf())[0]?.body).toBe('公开合成撰写草稿');expect(ui.create).toHaveBeenCalledTimes(1);expect(ui.focus).not.toHaveBeenCalled();
  });
  it('separates the same reply place in two Books and restores a floating draft without focusing its field (#1689 R6)', async () => {
    const ui = mount(); await paint(); ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click();
    const input = ui.pane.querySelector<HTMLTextAreaElement>('textarea')!; input.value = '公开合成图书甲回复';
    (input as unknown as MiniElement).dispatchEvent({ type: 'input' });
    ui.setPage({ bookId: 'other-book' }); await paint(); expect(ui.pane.querySelector('[data-comment-reply]')).toBeNull();
    ui.setPage(windowOf()); await paint(); ui.setEnabled(false); await ui.open(); await paint();
    const restored = ui.scroll.querySelector<HTMLTextAreaElement>('[data-mark-form="reply"] textarea')!;
    expect(restored.value).toBe('公开合成图书甲回复'); expect(document.activeElement).not.toBe(restored);
  });
  it('folds and restores composers on Book changes and when a floating card opens (#1689 R6)', async () => {
    const ui = mount(); await paint(); await draftComposer(ui);
    ui.setPage({ bookId: 'other-book' }); await paint(); expect(ui.scroll.querySelector('[data-mark-composer]')).toBeNull();
    expect(ui.scroll.querySelector('[data-mark-draft-row]')).toBeNull(); ui.setPage(windowOf()); await paint();
    ui.scroll.querySelector<HTMLButtonElement>('[data-mark-draft-row]')!.click(); await paint();
    ui.setEnabled(false); await ui.open(); await paint();
    expect(ui.scroll.querySelector('[data-mark-composer]')).toBeNull(); expect(ui.scroll.querySelector('[data-mark-draft-row]')).not.toBeNull();
  });
  it('holds a focused composer, and excludes an unfocused standing one from both guards (#1689 R6)', async () => {
    const ui = mount(); await paint(); const { input } = await draftComposer(ui);
    input.focus(); expect(mounted!.holdsFloating()).toBe(true); expect(mounted!.ownsScroll()).toBe(true);
    miniDocument.activeElement = miniDocument.body;
    expect(mounted!.holdsFloating()).toBe(false); expect(mounted!.ownsScroll()).toBe(false);
  });
  it.each([false, true])('undoes only the floating card’s own fit when closing it before opening the pane (manual scroll %s)', async manual => {
    const ui = mount(); await paint();
    ui.scroll.scrollTop = 540;
    vi.spyOn(MiniElement.prototype, 'scrollIntoView').mockImplementation(function (this: MiniElement) {
      if (this.dataset['markCard']) ui.scroll.scrollTop += 230;
    });
    ui.setEnabled(false); await ui.open(); await paint();
    expect(ui.scroll.scrollTop).toBe(770);
    if (manual) ui.scroll.scrollTop += 25;
    ui.scroll.querySelector<HTMLButtonElement>('[data-mark-action="close"]')!.click();
    ui.setEnabled(true); await paint();
    expect(ui.scroll.scrollTop).toBe(manual ? 795 : 540);
    expect(ui.focus).toHaveBeenCalled();
  });
  it('includes the restored reply form before fitting the opened floating card to the window (#1689)', async () => {
    const ui = mount(); await paint(); markDrafts.write(windowOf(), { kind: 'reply', markId: card.markId }, '公开合成待回复');
    const present: boolean[] = []; vi.spyOn(MiniElement.prototype, 'scrollIntoView').mockImplementation(function (this: MiniElement) {
      if (this.dataset['markCard']) present.push(this.querySelector('[data-mark-form="reply"]') !== null);
    });
    ui.setEnabled(false); await ui.open(); await paint(); expect(present).toEqual([true]);
  });
  it('uses the draft when the floating Reply button is pressed and brings edits back to the pane (#1689 R6)', async () => {
    const ui = mount(); await paint(); markDrafts.write(windowOf(), { kind: 'reply', markId: card.markId }, '公开合成原回复');
    ui.setEnabled(false); await ui.open(); await paint();
    ui.scroll.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click(); await paint();
    const input = ui.scroll.querySelector<HTMLTextAreaElement>('[data-mark-form="reply"] textarea')!;
    expect(input.value).toBe('公开合成原回复'); input.value = '公开合成浮卡回复'; (input as unknown as MiniElement).dispatchEvent({ type: 'input' });
    ui.setEnabled(true); await paint(); expect(ui.pane.querySelector<HTMLTextAreaElement>('[data-comment-reply]')?.value).toBe('公开合成浮卡回复');
  });
  it('keeps each swatch named in one row and moves left and right within it (#1689 R6)', async () => {
    const ui = mount(); await paint(); const menu = openSelectionMenu(ui);
    const colors = [1, 2, 3].map(color => menu.querySelector<HTMLButtonElement>(`[data-mark-action="add-highlight-${color}"]`)!);
    expect(new Set(colors.map(node => node.parentElement)).size).toBe(1); expect(colors[0]!.parentElement!.classList.contains('editorial-mark-swatch-row')).toBe(true);
    expect(colors.map(node => [node.getAttribute('aria-label'), node.title])).toEqual([['加高亮 · 黄','加高亮 · 黄'],['加高亮 · 橙','加高亮 · 橙'],['加高亮 · 绿','加高亮 · 绿']]);
    colors[0]!.focus(); (menu as unknown as MiniElement).dispatchEvent({ type: 'keydown', key: 'ArrowRight' }); expect(document.activeElement).toBe(colors[1]);
    (menu as unknown as MiniElement).dispatchEvent({ type: 'keydown', key: 'ArrowLeft' }); expect(document.activeElement).toBe(colors[0]);
  });
  it('offers exactly three explained AI entries and keeps locks separate (#1539 I-1b)', async () => {
    const ui = mount(card, [], { scopedAiEdit: { host: {}, sectionOf: () => undefined } }); await paint(); const menu = openSelectionMenu(ui);
    const items = Array.from(menu.querySelectorAll<HTMLElement>('[aria-label="AI7 任务"] [role="menuitem"]'));
    expect(items.map(node => [node.dataset['markAction'], node.querySelector('.menu-caption span')?.textContent, node.querySelector('small')?.textContent, (node as HTMLButtonElement).disabled])).toEqual([
      ['scoped-ai-edit','让 AI 修改','润色、改写或按要求修改选中文字。',false],
      ['task-on-selection','就这段发起任务','默认审阅，也可改为分析、事实核查或写作。',true],
      ['ask-on-selection','问 AI 助手','带着选中文字提问或讨论，不直接改稿。',true],
    ]);
    expect(menu.querySelector('[data-mark-action="preset-polish"]')).toBeNull();
    expect(items.every(node => node.querySelector('.menu-shortcut') === null)).toBe(true);
    expect(menu.querySelector<HTMLButtonElement>('[aria-label="保护文字"] [data-mark-action="ai-lock-selection"]')?.disabled).toBe(false);
  });
  it('keeps saved procedures behind the review entry and carries the selected words to its existing composer (#1539 I-1b)', async () => {
    const compose = vi.fn();
    const procedures = vi.fn(async () => [{ value: 'procedure:saved', label: '按已保存的工序审阅' }]);
    const ui = mount(card, [], { startTaskOnSelection: { bookTitle: '合成图书', procedures, compose } });
    await paint(); const menu = openSelectionMenu(ui);
    expect(menu.querySelectorAll('[aria-label="AI7 任务"] [role="menuitem"]')).toHaveLength(3);
    expect(menu.querySelector('[data-mark-action="procedure:saved"]')).toBeNull();
    menu.querySelector<HTMLButtonElement>('[data-mark-action="task-on-selection"]')!.click(); await paint();
    expect(compose).toHaveBeenCalledWith(expect.objectContaining({ span: expect.objectContaining({ blockId: 'block', fromGrapheme: 0, toGrapheme: 2 }) }));
  });
  it.each(['annotation','editor-note'])('says the header reason with no selection (%s, #1689 R6)', async kind => {
    const ui = mount(); await paint(); ui.pane.querySelector<HTMLButtonElement>(`[data-comments-add="${kind}"]`)!.click();
    expect(ui.status).toHaveBeenCalledWith(kind === 'annotation' ? '先选中一段文字，再添加批注。' : '先选中一段文字，再添加备注。', 'error');
    expect(ui.scroll.querySelector('[data-mark-composer]')).toBeNull();
  });
  it('clears a reply on conversion or pane Cancel and keeps keyboard focus on the card (#1689 R6)', async () => {
    const ui = mount(); await paint(); ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click();
    const input = ui.pane.querySelector<HTMLTextAreaElement>('textarea')!; input.value = '公开合成取消回复'; (input as unknown as MiniElement).dispatchEvent({ type: 'input' });
    ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="cancel-reply"]')!.click(); await paint();
    expect(markDrafts.read(windowOf(), { kind: 'reply', markId: card.markId })).toBe(''); expect(document.activeElement).toBe(ui.pane.querySelector('[data-comment-card]'));
    markDrafts.write(windowOf(), { kind: 'reply', markId: card.markId }, '公开合成待转换回复');
    ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="convert-change-suggestion"]')!.click(); await paint();
    const form = ui.scroll.querySelector('[data-mark-form]')! as unknown as MiniElement;
    form.dispatchEvent({ type: 'submit' }); await paint(); expect(ui.update.mock.calls.at(-1)?.[0]).toMatchObject({ action: 'convert' });
    expect(markDrafts.read(windowOf(), { kind: 'reply', markId: card.markId })).toBe('');
  });
  it('does not paint a late reply answer onto another Book or close another composer after a send (#1689 R6)', async () => {
    const ui = mount(); await paint(); ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click();
    const input = ui.pane.querySelector<HTMLTextAreaElement>('textarea')!; input.value = '公开合成迟到回复'; (input as unknown as MiniElement).dispatchEvent({ type: 'input' });
    const answer = deferred<never>(); ui.update.mockReturnValueOnce(answer.promise);
    (ui.pane.querySelector('form') as unknown as MiniElement).dispatchEvent({ type: 'submit' }); ui.setPage({ bookId: 'other-book' }); await paint(); ui.status.mockClear();
    answer.resolve({ markId: card.markId, card, marks: [anchor()], marksTruncated: false } as never); await paint();
    expect(ui.status).not.toHaveBeenCalled(); expect(ui.pane.querySelector('[data-mark-region="replies"]')?.textContent ?? '').not.toContain('公开合成迟到回复');
    ui.setPage(windowOf()); await paint(); await draftComposer(ui, '公开合成第一次批注');
    const created = deferred<never>(); ui.create.mockReturnValueOnce(created.promise);
    (ui.scroll.querySelector('[data-mark-form]') as unknown as MiniElement).dispatchEvent({ type: 'submit' }); await paint();
    ui.setEnabled(false); await ui.open(); await paint(); const opened = ui.scroll.querySelector('[data-mark-card]'); created.resolve({ markId: 'new', card: null, marks: [anchor()], marksTruncated: false } as never); await paint();
    expect(ui.scroll.querySelector('[data-mark-card]')).toBe(opened);
  });
  it('never leaks mounted draft words across type, fold, restore and send (#1689 R7)', async () => {
    const secret = '公开合成草稿边界哨兵'; const ui = mount(); await paint(); const surfaces = [ui]; let sendsAllowed = 0;
    class MemoryStorage { setItem(_key: string, _value: string) {} }
    vi.stubGlobal('Storage', MemoryStorage); vi.stubGlobal('localStorage', new MemoryStorage()); vi.stubGlobal('sessionStorage', new MemoryStorage());
    const storage = vi.spyOn(MemoryStorage.prototype, 'setItem');
    const consoleSpies = (['log','warn','error','info','debug','trace'] as const).map(name => vi.spyOn(console, name).mockImplementation(() => undefined));
    const toast = vi.spyOn(toastModule, 'showToast').mockImplementation(() => undefined);
    const assertSealed = () => {
      for (const spy of [storage, toast, ...surfaces.map(surface => surface.status), ...consoleSpies]) expect(JSON.stringify(spy.mock.calls)).not.toContain(secret);
      expect(JSON.stringify(metadataOf(miniDocument.body))).not.toContain(secret);
      const escaped = surfaces.flatMap(surface => surface.apiSpies).flatMap(({ name, spy }) => spy.mock.calls.filter(args => JSON.stringify(args).includes(secret)).map(args => ({ name, args })));
      expect(escaped).toHaveLength(sendsAllowed); expect(escaped.every(call => call.name === 'createEditorialMark' || call.name === 'updateEditorialMark' && (call.args[0] as { action: string }).action === 'reply')).toBe(true);
    };
    await draftComposer(ui, secret); mounted!.close(); await paint(); assertSealed();
    mounted!.destroy(); const next = mount(); surfaces.push(next); await paint(); assertSealed();
    next.scroll.querySelector<HTMLButtonElement>('[data-mark-draft-row]')!.click(); await paint();
    sendsAllowed++; (next.scroll.querySelector('[data-mark-form]') as unknown as MiniElement).dispatchEvent({ type: 'submit' }); await paint();
    expect(next.create.mock.calls[0]?.[0]).toMatchObject({ body: secret });
    next.pane.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click(); const input = next.pane.querySelector<HTMLTextAreaElement>('textarea')!;
    input.value = secret; (input as unknown as MiniElement).dispatchEvent({ type: 'input' }); assertSealed();
    next.setEnabled(false); await next.open(); await paint();
    const floating = next.scroll.querySelector<HTMLTextAreaElement>('[data-mark-form="reply"] textarea')!;
    expect(floating.value).toBe(secret); floating.value = secret + ' · 浮卡补充';
    (floating as unknown as MiniElement).dispatchEvent({ type: 'input' }); assertSealed();
    (floating as unknown as MiniElement).dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true }); await paint(); assertSealed();
    next.setEnabled(true); await paint(); const restored = next.pane.querySelector<HTMLTextAreaElement>('[data-comment-reply]')!;
    expect(restored.value).toBe(secret + ' · 浮卡补充'); expect(document.activeElement).not.toBe(restored); assertSealed();
    sendsAllowed++; (next.pane.querySelector('.manuscript-comments-reply') as unknown as MiniElement).dispatchEvent({ type: 'submit' }); await paint();
    for (const spy of [storage, toast, next.status, ...consoleSpies]) expect(JSON.stringify(spy.mock.calls)).not.toContain(secret);
    expect(next.update.mock.calls[0]?.[0]).toMatchObject({ action: 'reply', body: secret + ' · 浮卡补充' }); assertSealed();
    expect(JSON.stringify(metadataOf(miniDocument.body))).not.toContain(secret);
  });
  it('preserves the text scroll when adopting a folded-row rule triggers browser anchoring (#1689 R6)', async () => {
    const ui = mount(); await paint(); const { node } = await draftComposer(ui); ui.scroll.scrollTop = 42;
    const original = CSSStyleSheet.prototype.replaceSync;
    vi.spyOn(CSSStyleSheet.prototype, 'replaceSync').mockImplementation(function (this: CSSStyleSheet, text: string) { original.call(this, text); ui.scroll.scrollTop += 40; });
    miniDocument.activeElement = miniDocument.body; (node as unknown as MiniElement).dispatchEvent({ type: 'focusout' }); await paint();
    expect(ui.scroll.scrollTop).toBe(42);
  });
  it.each(['composer', 'pane', 'floating'])('sends once and clears the exact captured draft after repeated submission (%s, #1689 R6)', async surface => {
    const ui = mount(); await paint(); const answer = deferred<never>(); let form: MiniElement;
    if (surface === 'composer') { await draftComposer(ui, '公开合成重复发送'); ui.create.mockReturnValueOnce(answer.promise); form = ui.scroll.querySelector('[data-mark-form]')! as unknown as MiniElement; }
    else {
      if (surface === 'floating') { ui.setEnabled(false); await ui.open(); await paint(); ui.scroll.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click(); await paint(); }
      else ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click();
      const root = surface === 'pane' ? ui.pane : ui.scroll; const input = root.querySelector<HTMLTextAreaElement>('textarea')!;
      input.value = '公开合成重复发送'; (input as unknown as MiniElement).dispatchEvent({ type: 'input' });
      ui.update.mockReturnValueOnce(answer.promise); form = root.querySelector('form')! as unknown as MiniElement;
    }
    form.dispatchEvent({ type: 'submit' }); form.dispatchEvent({ type: 'submit' }); await paint();
    expect(ui.create.mock.calls.length + ui.update.mock.calls.length).toBe(1);
    expect(form.querySelector('button')!.disabled).toBe(true);
    answer.resolve({ markId: card.markId, card, marks: [anchor()], marksTruncated: false } as never); await paint();
    expect(markDrafts.list(windowOf())).toEqual([]);
  });
  it('pins the full accessible Book count independently of its compact text (#1689 R6)', async () => {
    const ui = mount(card, [], { bookPending: { read: () => ({ places: [1,2,3], truncated: false }) } }); await paint();
    const count = ui.pane.querySelector('[data-comments-book-pending]')!;
    expect(count.textContent).toBe('全书待处理 3'); expect(count.getAttribute('aria-label')).toBe('全书还有 3 条修改建议、批注和备注待处理');
  });
  it('names a long truncated Book count truthfully without requiring its text to fit the heading (#1689)', async () => {
    const ui = mount(card, [], { bookPending: { read: () => ({ places: Array.from({ length: 12345 }), truncated: true }) } }); await paint();
    const count = ui.pane.querySelector('[data-comments-book-pending]')!;
    expect(count.textContent).toBe('全书待处理 12345+'); expect(count.getAttribute('role')).toBe('note');
    expect(count.getAttribute('aria-label')).toBe('全书至少还有 12345 条修改建议、批注和备注待处理');
  });
  it('restores a reply after paging, a derivative switch and a complete surface remount without taking focus (#1678)', async () => {
    const ui = mount(); await paint(); ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click();
    const input = ui.pane.querySelector<HTMLTextAreaElement>('[data-comment-reply]')!;
    input.value = '公开合成会话草稿'; (input as unknown as MiniElement).dispatchEvent({ type: 'input' });
    ui.setPage({ marks: [] }); await paint();
    expect(ui.pane.querySelector('[data-comment-reply]')).toBeNull();
    ui.setPage(windowOf()); await paint();
    expect(ui.pane.querySelector<HTMLTextAreaElement>('[data-comment-reply]')?.value).toBe('公开合成会话草稿');
    ui.setPage({ manuscriptId: 'derivative', marks: [] }); await paint();
    expect(ui.pane.querySelector('[data-comment-reply]')).toBeNull();
    mounted!.destroy(); miniDocument.activeElement = null;
    const next = mount(); await paint();
    expect(next.pane.querySelector<HTMLTextAreaElement>('[data-comment-reply]')?.value).toBe('公开合成会话草稿');
    expect(document.activeElement).toBeNull();
  });
  it('keeps a remounted offscreen reply in memory until its anchor returns to view (#1689 screen-return diagnosis)', async () => {
    const ui = mount(); await paint(); ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click();
    const input = ui.pane.querySelector<HTMLTextAreaElement>('[data-comment-reply]')!;
    input.value = '公开合成离屏草稿'; (input as unknown as MiniElement).dispatchEvent({ type: 'input' });
    mounted!.destroy(); miniDocument.activeElement = null;
    const next = mount(); let top = 1237;
    Object.assign(next.block, { getBoundingClientRect: () => ({ top, bottom: top + 27, height: 27 }) });
    await paint();
    expect(next.pane.querySelector('[data-comment-card]')).toBeNull();
    expect(markDrafts.read(windowOf(), { kind: 'reply', markId: card.markId })).toBe('公开合成离屏草稿');
    top = 180; next.refresh(); await paint();
    expect(next.pane.querySelector<HTMLTextAreaElement>('[data-comment-reply]')?.value).toBe('公开合成离屏草稿');
    expect(document.activeElement).toBeNull(); expect(next.focus).not.toHaveBeenCalled();
    expect(ui.update).not.toHaveBeenCalled(); expect(next.update).not.toHaveBeenCalled();
  });
  it('shares the pane reply with the floating form and clears it on explicit Cancel (#1678)', async () => {
    const ui = mount(); await paint(); ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click();
    const input = ui.pane.querySelector<HTMLTextAreaElement>('[data-comment-reply]')!;
    input.value = '公开合成共同回复'; (input as unknown as MiniElement).dispatchEvent({ type: 'input' });
    ui.setEnabled(false); await ui.open(); await paint();
    const form = ui.scroll.querySelector<HTMLFormElement>('[data-mark-form="reply"]')!;
    expect(form.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('公开合成共同回复');
    form.querySelector<HTMLButtonElement>('[data-mark-action="cancel"]')!.click(); await paint();
    expect(markDrafts.read(windowOf(), { kind: 'reply', markId: 'comment' })).toBe('');
  });
  it('keeps a composer as a folded row outside focus and restores its original words on expansion (#1678)', async () => {
    vi.stubGlobal('Node', MiniElement); vi.stubGlobal('Element', MiniElement);
    const ui = mount(); await paint(); ui.setRange('range');
    ui.pane.querySelector<HTMLButtonElement>('[data-comments-add="annotation"]')!.click(); await paint();
    const input = ui.scroll.querySelector<HTMLTextAreaElement>('[data-mark-field="body"]')!;
    input.value = '公开合成未发送批注'; (input as unknown as MiniElement).dispatchEvent({ type: 'input' });
    ui.scroll.scrollTop = 42;
    (ui.block as unknown as MiniElement).dispatchEvent({ type: 'mousedown', bubbles: true }); await paint();
    expect(ui.scroll.querySelector('[data-mark-composer]')).toBeNull();
    expect(ui.scroll.querySelector('[data-mark-draft-row]')?.textContent).toBe('未发送的批注 · 展开');
    expect(ui.block.style.marginBottom).toBeUndefined(); expect(miniDocument.adoptedStyleSheets.flatMap(sheet => sheet.cssRules).map(rule => rule.cssText).join('')).toContain('margin-bottom: 40px'); expect(ui.scroll.scrollTop).toBe(42);
    ui.scroll.querySelector<HTMLButtonElement>('[data-mark-draft-row]')!.click(); await paint();
    expect(ui.scroll.querySelector<HTMLTextAreaElement>('[data-mark-field="body"]')?.value).toBe('公开合成未发送批注');
    ui.scroll.querySelector<HTMLButtonElement>('[data-mark-action="cancel"]')!.click(); await paint();
    expect(ui.scroll.querySelector('[data-mark-draft-row]')).toBeNull();
  });
  it('clears a successful reply after its sender is destroyed, without sending twice (#1678)', async () => {
    const ui = mount(); await paint(); ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click();
    const input = ui.pane.querySelector<HTMLTextAreaElement>('[data-comment-reply]')!;
    input.value = '公开合成离页回复'; (input as unknown as MiniElement).dispatchEvent({ type: 'input' });
    const pending = deferred<never>(); ui.update.mockReturnValueOnce(pending.promise);
    const form = ui.pane.querySelector('.manuscript-comments-reply')! as unknown as MiniElement;
    form.dispatchEvent({ type: 'submit' }); form.dispatchEvent({ type: 'submit' });
    expect(ui.update).toHaveBeenCalledTimes(1);
    mounted!.destroy(); const next = mount(); await paint();
    expect(next.pane.querySelector<HTMLTextAreaElement>('[data-comment-reply]')?.value).toBe('公开合成离页回复');
    pending.resolve({ markId: card.markId, card: { ...card, replies: [{ replyId: 'reply', body: '公开合成离页回复', createdAt: card.createdAt }] }, marks: [anchor()], marksTruncated: false } as never);
    await paint();
    expect(markDrafts.read(windowOf(), { kind: 'reply', markId: card.markId })).toBe('');
    expect(next.pane.querySelector<HTMLTextAreaElement>('[data-comment-reply]')?.value ?? '').toBe('');
  });
  it('discards the reply when its own annotation is deleted and keeps draft words out of status (#1678)', async () => {
    const ui = mount(); await paint(); ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click();
    const input = ui.pane.querySelector<HTMLTextAreaElement>('[data-comment-reply]')!;
    input.value = '公开合成待删除草稿'; (input as unknown as MiniElement).dispatchEvent({ type: 'input' });
    ui.update.mockResolvedValueOnce({ markId: card.markId, card: null, marks: [], marksTruncated: false } as never);
    ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="remove"]')!.click(); await paint();
    expect(markDrafts.read(windowOf(), { kind: 'reply', markId: card.markId })).toBe('');
    expect(JSON.stringify(ui.status.mock.calls)).not.toContain('公开合成待删除草稿');
  });
  it('folds with Escape, keeps several rows through a DOM replacement, and restores them without holding paging (#1678)', async () => {
    vi.stubGlobal('Node', MiniElement); vi.stubGlobal('Element', MiniElement);
    const ui = mount(); await paint(); ui.setRange('range');
    for (const kind of ['annotation', 'editor-note']) {
      ui.pane.querySelector<HTMLButtonElement>(`[data-comments-add="${kind}"]`)!.click(); await paint();
      const input = ui.scroll.querySelector<HTMLTextAreaElement>('[data-mark-field="body"]')!;
      input.value = '公开合成双草稿'; (input as unknown as MiniElement).dispatchEvent({ type: 'input' });
      miniDocument.body.dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true }); await paint();
    }
    expect(ui.scroll.querySelectorAll('[data-mark-draft-row]').length).toBe(2);
    expect(mounted!.holdsFloating()).toBe(false); expect(mounted!.ownsScroll()).toBe(false);
    const block = document.createElement('p'); block.dataset['blockId'] = 'block'; ui.host.replaceChildren(block);
    mounted!.reanchor(); await paint();
    expect(block.style.marginBottom).toBeUndefined(); expect(miniDocument.adoptedStyleSheets.flatMap(sheet => sheet.cssRules).map(rule => rule.cssText).join('')).toContain('margin-bottom: 80px');
    mounted!.destroy(); expect(block.style.marginBottom ?? '').toBe(''); miniDocument.activeElement = null;
    const next = mount(); await paint();
    expect(next.scroll.querySelectorAll('[data-mark-draft-row]').length).toBe(2);
    expect(next.scroll.querySelector('[data-mark-composer]')).toBeNull(); expect(document.activeElement).toBeNull();
  });
  it('keeps newly typed composer words when a previous captured send succeeds (#1678)', async () => {
    const ui = mount(); await paint(); ui.setRange('range');
    ui.pane.querySelector<HTMLButtonElement>('[data-comments-add="annotation"]')!.click(); await paint();
    const input = ui.scroll.querySelector<HTMLTextAreaElement>('[data-mark-field="body"]')!;
    input.value = '公开合成第一次批注'; (input as unknown as MiniElement).dispatchEvent({ type: 'input' });
    const pending = deferred<never>(); ui.create.mockReturnValueOnce(pending.promise);
    (ui.scroll.querySelector('[data-mark-form]') as unknown as MiniElement).dispatchEvent({ type: 'submit' }); await paint();
    input.value = '公开合成接着写的批注'; (input as unknown as MiniElement).dispatchEvent({ type: 'input' });
    pending.resolve({ markId: 'new', card: null, marks: [anchor()], marksTruncated: false } as never); await paint();
    expect(ui.create).toHaveBeenCalledTimes(1);
    expect(markDrafts.list(windowOf()).find(draft => draft.place.kind === 'annotation')?.body).toBe('公开合成接着写的批注');
  });
  it('combines category chips, status and search while keeping selections and search focus across polling (#1429)', async () => {
    const literary: EditorialMarkCardProjection = { ...card, markId: 'literary', categoryKey: 'literary', categoryLabel: '文学性与表达',
      source: { ...card.source, kind: 'ai7', origin: 'review-category', label: '文学性与表达改进' }, status: 'applied' };
    const ui = mount(card, [literary]); await paint();
    const chip = (key: string) => ui.pane.querySelector<HTMLButtonElement>(`[data-mark-category-filter="${key}"]`)!;
    const shown = () => Array.from(ui.pane.querySelectorAll<HTMLElement>('[data-comment-card]')).filter((node) => !node.hidden).map((node) => node.dataset['commentCard']);
    chip('editor').click(); await paint(); expect(shown()).toEqual(['comment']);
    chip('literary').click(); await paint(); expect(shown()).toEqual(['comment', 'literary']);
    ui.pane.querySelector<HTMLButtonElement>('[data-mark-status-filter="handled"]')!.click(); await paint();
    expect(shown()).toEqual(['literary']);
    expect(ui.pane.querySelector('[data-mark-filter-toggle]')?.textContent).toBe('筛选 3');
    const search = ui.pane.querySelector<HTMLInputElement>('[data-mark-search-input]')!;
    search.value = '文学性'; search.focus(); (search as unknown as MiniElement).dispatchEvent({ type: 'input' }); await paint();
    ui.setPage({ journalSequence: 1 }); await paint();
    expect(ui.pane.querySelector('[data-mark-search-input]')).toBe(search);
    expect(document.activeElement).toBe(search); expect(search.value).toBe('文学性');
    expect(chip('editor').getAttribute('aria-pressed')).toBe('true');
    expect(chip('literary').getAttribute('aria-pressed')).toBe('true'); expect(shown()).toEqual(['literary']);
    search.value = '不存在的公开检索词'; (search as unknown as MiniElement).dispatchEvent({ type: 'input' }); await paint(); expect(shown()).toEqual([]);
    search.value = ''; (search as unknown as MiniElement).dispatchEvent({ type: 'input' });
    ui.pane.querySelector<HTMLButtonElement>('[data-mark-status-filter="all"]')!.click();
    chip('all').click(); await paint(); expect(shown()).toEqual(['comment', 'literary']);
    chip('editor').click(); chip('editor').click(); await paint(); expect(chip('all').getAttribute('aria-pressed')).toBe('true');
  });
  it('selects a keyboard-focused loading row and retains selection when its card arrives', async () => {
    const ui = mount(); const read = deferred<EditorialMarkCardProjection>();
    ui.get.mockImplementation(() => read.promise); await paint();
    const loading = ui.pane.querySelector<HTMLElement>('[data-comment-pending="comment"]')!;
    expect(loading).not.toBeNull();
    loading.focus(); (loading as unknown as MiniElement).dispatchEvent({ type: 'focusin' }); await paint();
    expect(ui.linked).toHaveBeenLastCalledWith('comment');
    read.resolve(card); await paint();
    const ready = ui.pane.querySelector('[data-comment-card="comment"]');
    expect(ready?.getAttribute('data-selected')).toBe('true');
    expect(document.activeElement).toBe(ready);
  });
  it('keeps every category badge readable when slow card reads meet the shared 16-request service limit (#1459)', async () => {
    const cards = [card, ...Array.from({length:20},(_,index)=>({...card,markId:`slow-${index}`}))];
    const ui = mount(card,cards.slice(1));
    const release: Array<() => void> = []; let pending = 0; let refused = 0;
    ui.get.mockImplementation(input => {
      if(pending===16){refused++;return Promise.reject(new Error('SERVICE_UNAVAILABLE'));}
      pending++;
      return new Promise(resolve=>release.push(()=>{pending--;resolve(cards.find(value=>value.markId===input.markId)!);}));
    });
    for(let turn=0;turn<cards.length;turn++){await paint();release.splice(0).forEach(done=>done());}
    await paint();
    expect(refused).toBe(0);
    for(const value of cards)expect(ui.pane.querySelector(`[data-mark-card="${value.markId}"] .editorial-mark-category-badge`)?.textContent).toBe('编辑修订');
  });
  it('keeps factual identifiers, digests and result versions behind the technical layer (#1454)', async () => {
    setTechnicalLayerVisible(false);
    const factual: EditorialMarkCardProjection = { ...suggestion, factualCorrection: { proposalId: 'proposal-id', resultId: 'result-id', resultVersion: 42, decisionId: null,
      level: 'quick', levelLabel: '快速整理', states: { referenceIntegrity: 'verified', claimSupport: '未核查', factualVerification: '待核查' },
      checkedSources: 0, candidateSources: 1, policyPin: { document: 'policy-document', sha256: 'a'.repeat(64), minimumLevel: null },
      assuranceLabel: '证据核查未完成', missingChecks: ['来源待核对'] } };
    const ui = mount(factual);
    await paint();
    const text = () => ui.pane.querySelector('[data-comment-card]')!.textContent;
    expect(text()).toContain('证据核查未完成'); expect(text()).toContain('快速整理');
    for (const technical of ['result-id', 'policy-document', 'aaaaaaaaaaaa', '第 42 版']) expect(text()).not.toContain(technical);
    setTechnicalLayerVisible(true); ui.get.mockImplementation(async () => ({ ...factual, updatedAt: '2026-11-08T00:00:00Z' }));
    ui.setPage({ blocks: [{ ...windowOf().blocks[0]!, digest: 'edited' }] }); await paint();
    expect(text()).toContain('policy-document'); expect(text()).toContain('第 42 版');
  });
  it('re-reads only the card a command changed, then selects and focuses the next pending card (#1523)', async () => {
    const other = { ...card, markId: 'other' }, third = { ...card, markId: 'third' };
    const ui = mount(card, [other, third]); await paint(); await ui.open(); await paint();
    const reads = ui.get.mock.calls.length;
    const handled = { ...card, status: 'resolved' as const };
    ui.update.mockResolvedValueOnce({ markId: card.markId, card: handled, marks: [anchor(handled), anchor(other), anchor(third)], marksTruncated: false });
    ui.pane.querySelector<HTMLButtonElement>('[data-comment-card="comment"] [data-mark-action="resolve"]')!.click(); await paint();
    const row = (id: string) => ui.pane.querySelector<HTMLElement>(`[data-comment-card="${id}"]`)!;
    expect(ui.get.mock.calls.length).toBe(reads);
    for (const id of ['comment', 'other', 'third']) expect(row(id).dataset['revalidating']).toBe('false');
    expect(row('third').querySelector<HTMLButtonElement>('[data-mark-action="resolve"]')!.disabled).toBe(false);
    expect(row('comment').dataset['selected']).toBe('false'); expect(row('third').dataset['expanded']).toBe('false');
    expect(row('other').dataset['selected']).toBe('true'); expect(document.activeElement).toBe(row('other'));
  });
  it('reads the cards again behind an autosave, keeps every node and control as it was, and shows only what changed (#1523)', async () => {
    const elsewhere = { ...card, markId: 'elsewhere', blockId: 'second' };
    const ui = mount(card, [elsewhere]);
    const paragraph = document.createElement('p'); paragraph.dataset['blockId'] = 'second'; ui.host.append(paragraph);
    ui.setPage({ blocks: [...windowOf().blocks, { ...windowOf().blocks[0]!, blockId: 'second', digest: 'second', position: 2 }] }); await paint();
    const row = (id: string) => ui.pane.querySelector<HTMLElement>(`[data-comment-card="${id}"]`)!;
    const nodes = { comment: row('comment').firstElementChild, elsewhere: row('elsewhere').firstElementChild };
    const replied = deferred<EditorialMarkCardProjection>();
    ui.get.mockImplementation((input: { markId: string }) => input.markId === 'elsewhere' ? replied.promise : Promise.resolve(card));
    // Typing in the second paragraph, and a reply added to its mark elsewhere: same mark, same reading position.
    ui.setPage({ journalSequence: 1, blocks: [windowOf().blocks[0]!, { ...windowOf().blocks[0]!, blockId: 'second', digest: 'typed', position: 2 }], marks: [anchor(), anchor(elsewhere)] }); await paint();
    expect(ui.get.mock.calls.slice(-2).map((call) => call[0].markId).sort()).toEqual(['comment', 'elsewhere']);
    for (const id of ['comment', 'elsewhere'] as const) {
      expect(row(id).dataset['revalidating']).toBe('false'); expect(row(id).firstElementChild).toBe(nodes[id]);
      expect(row(id).querySelector<HTMLButtonElement>('[data-mark-action="resolve"]')!.disabled).toBe(false);
    }
    replied.resolve({ ...elsewhere, replies: [{ replyId: 'reply', body: '别处添加的回复', createdAt: card.createdAt }] }); await paint();
    expect(row('elsewhere').textContent).toContain('别处添加的回复'); expect(row('comment').firstElementChild).toBe(nodes.comment);
  });
  it('removes an empty abandoned or sent reply form so an unselected card becomes compact', async () => {
    const other = { ...card, markId: 'other' }, ui = mount(card, [other]); await paint();
    const node = ui.pane.querySelector<HTMLElement>('[data-comment-card="comment"]')!;
    const next = ui.pane.querySelector<HTMLElement>('[data-comment-card="other"]')!;
    node.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click(); await paint();
    next.focus(); next.click(); await paint();
    expect(node.querySelector('[data-comment-reply]')).toBeNull(); expect(node.dataset['expanded']).toBe('false');
    node.click(); await paint(); node.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click();
    const input = node.querySelector<HTMLTextAreaElement>('[data-comment-reply]')!; input.value = '公开答复';
    const sent = { ...card, replies: [{ replyId: 'r', body: input.value, createdAt: card.createdAt }] };
    ui.update.mockResolvedValueOnce({ markId: card.markId, card: sent, marks: [anchor(sent), anchor(other)], marksTruncated: false });
    (node.querySelector('form') as unknown as MiniElement).dispatchEvent({ type: 'submit' }); await paint();
    expect(input.value).toBe(''); next.focus(); next.click(); await paint();
    expect(node.querySelector('[data-comment-reply]')).toBeNull(); expect(node.dataset['expanded']).toBe('false');
  });
  it('shows the unchecked line only for listed matches and retains the empty-filter hint', async () => {
    const ui = mount({ ...card, body: '【未联网核查】公开合成说明' }); await paint();
    const line = ui.pane.querySelector<HTMLElement>('.editorial-mark-disclosure')!;
    expect(line.hidden).toBe(false);
    expect(line.title).toBe(line.textContent);
    expect(line.parentElement).toBe(ui.pane);
    expect(ui.pane.querySelector('.marks-paging')?.parentElement).toBe(ui.pane);
    const search = ui.pane.querySelector<HTMLInputElement>('[data-mark-search-input]')!;
    search.value = '没有这个词'; (search as unknown as MiniElement).dispatchEvent({ type: 'input' }); await paint();
    expect(line.hidden).toBe(true); expect(ui.pane.querySelector('.editorial-mark-filter-summary')?.textContent).toContain('没有匹配的批注');
    search.value = ''; (search as unknown as MiniElement).dispatchEvent({ type: 'input' }); await paint();
    Object.assign(ui.block, { getBoundingClientRect: () => ({ top: 3000, bottom: 3100 }) }); ui.refresh(); await paint(); expect(line.hidden).toBe(true);
    const paging = ui.pane.querySelector('.marks-paging')!;
    mounted!.destroy(); mounted = undefined;
    expect(line.parentElement).toBeNull(); expect(paging.parentElement).toBeNull();
  });
  it('keeps an initial failed read compact with an explicit retry, then uses the returned card (#1454)', async () => {
    const ui = mount(); ui.get.mockRejectedValueOnce(new Error('read unavailable')); await paint();
    const failed = ui.pane.querySelector<HTMLElement>('[data-comment-pending]')!;
    expect(failed.dataset['expanded']).toBe('false'); expect(failed.textContent).toContain('批注读取失败');
    expect(ui.get).toHaveBeenCalledTimes(1); ui.refresh(); await paint(); expect(ui.get).toHaveBeenCalledTimes(1);
    failed.querySelector<HTMLButtonElement>('[data-comment-retry]')!.click(); await paint();
    expect(ui.pane.querySelector('[data-comment-pending]')).toBeNull();
    expect(ui.pane.querySelector('[data-mark-body]')?.textContent).toBe(card.body); expect(ui.get).toHaveBeenCalledTimes(2);
  });
  it('compares frozen model marks and resets an unselected scrolled frame on filtering (#1454)', async () => {
    const ai = (markId: string, modelLabel: string): EditorialMarkCardProjection => ({ ...card, markId, source: { ...card.source, kind: 'ai7', modelLabel } });
    const ui = mount(card, [ai('model-a', '模型甲@high'), ai('model-b', '模型乙')]); await paint();
    const paneScroll = ui.pane.querySelector<HTMLElement>('.manuscript-comments-scroll')!;
    paneScroll.scrollTop = 400; (paneScroll as unknown as MiniElement).dispatchEvent({ type: 'scroll' }); await paint();
    // The chip is keyed by the recorded label and says it as the cards do.
    expect(ui.pane.querySelector<HTMLButtonElement>('[data-mark-model-filter="模型甲@high"]')!.textContent).toBe('模型甲@高');
    ui.pane.querySelector<HTMLButtonElement>('[data-mark-model-filter="模型甲@high"]')!.click(); await paint();
    expect(paneScroll.scrollTop).toBe(0);
    const shown = () => Array.from(ui.pane.querySelectorAll<HTMLElement>('[data-comment-card]')).filter(node => !node.hidden).map(node => node.dataset['commentCard']);
    expect(shown()).toEqual(['model-a']);
    expect(ui.pane.querySelector('.editorial-mark-filter-summary')?.textContent).toBe('筛选出 1 条 · 已载入 3 条');
    expect(ui.pane.querySelector<HTMLElement>('.editorial-mark-filter-summary')?.title).toBe('筛选出 1 条 · 已载入 3 条');
    ui.refresh(); await paint(); expect(shown()).toEqual(['model-a']);
    ui.pane.querySelector<HTMLButtonElement>('[data-mark-model-filter="模型乙"]')!.click(); await paint(); expect(shown()).toEqual(['model-a', 'model-b']);
  });
  it('expands after a completed row click without re-reading, and keeps a deselected reply open (#1454)', async () => {
    const ui = mount(card, [{ ...card, markId: 'other' }]); await paint();
    const node = ui.pane.querySelector<HTMLElement>('[data-comment-card="comment"]')!;
    const other = ui.pane.querySelector<HTMLElement>('[data-comment-card="other"]')!;
    expect(node.dataset['expanded']).toBe('false');
    (node as unknown as MiniElement).dispatchEvent({ ...{ type: 'pointerdown', button: 0, bubbles: true } });
    (node as unknown as MiniElement).dispatchEvent({ type: 'focusin', bubbles: true }); await paint();
    expect(node.dataset['expanded']).toBe('false');
    node.click(); await paint(); expect(node.dataset['expanded']).toBe('true'); expect(ui.get).toHaveBeenCalledTimes(2);
    node.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click(); await paint();
    const input = node.querySelector<HTMLTextAreaElement>('[data-comment-reply]')!; input.value = '保留草稿'; other.focus(); other.click(); await paint();
    expect(node.dataset['selected']).toBe('false'); expect(node.dataset['expanded']).toBe('true'); expect(node.querySelector('[data-comment-reply]')).toBe(input);
  });
  it('flushes layout dropped during an auto-scrolling text drag and releases a press on window blur (#1454)', async () => {
    vi.stubGlobal('Element', MiniElement); vi.stubGlobal('Node', MiniElement);
    const ui = mount(); await paint();
    const node = ui.pane.querySelector<HTMLElement>('[data-comment-card]')!;
    const top = node.style.top;
    (ui.block as unknown as MiniElement).dispatchEvent({ ...{ type: 'mousedown', button: 0, bubbles: true } });
    Object.assign(ui.block, { getBoundingClientRect: () => ({ top: 180, bottom: 200 }) });
    (ui.scroll as unknown as MiniElement).dispatchEvent({ type: 'scroll' }); await paint(); expect(node.style.top).toBe(top);
    ui.setRange('range'); (ui.block as unknown as MiniElement).dispatchEvent({ ...{ type: 'click', button: 0, bubbles: true } }); await paint();
    expect(node.style.top).not.toBe(top);
    (node as unknown as MiniElement).dispatchEvent({ ...{ type: 'pointerdown', button: 0, bubbles: true } });
    const held = node.style.top; Object.assign(ui.block, { getBoundingClientRect: () => ({ top: 250, bottom: 270 }) });
    ui.refresh(); await paint(); expect(node.style.top).toBe(held);
    const blur = vi.mocked(window.addEventListener).mock.calls.find(call => call[0] === 'blur')![1] as () => void;
    blur(); await paint(); expect(node.style.top).not.toBe(held);
  });
  it.each([false, true])('fits a navigated card inside the pane after final placement (paged=%s, #1604)', async paged => {
    const ui = mount(suggestion); await paint();
    if (paged) ui.setPage({ marksTruncated: true, marksPage: { shown: 1, total: 401, nextOrdinal: 1, digest: 'page' } });
    let reads = 0;
    const { pane, node } = measuredPane(ui, 'comment', () => ++reads === 1 ? 100 : 250);
    ui.setCaret(-1);
    ui.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!.click();
    for (let turn = 0; turn < 24; turn++) await Promise.resolve();
    frames.splice(0).forEach(fn => fn());
    expect(node.dataset['selected']).toBe('true');
    expect(node.getBoundingClientRect().top).toBeGreaterThanOrEqual(100);
    expect(node.getBoundingClientRect().bottom).toBeLessThanOrEqual(400);
  });
  it('rounds a fractional fitting correction inward despite browser scroll rounding (#1604)', async () => {
    const ui = mount(suggestion); await paint();
    const pane = ui.pane.querySelector<HTMLElement>('.manuscript-comments-scroll')!;
    let offset = 0;
    Object.defineProperty(pane, 'scrollTop', { get: () => offset, set: (value: number) => { offset = Math.round(value); } });
    Object.assign(pane, { clientHeight: 300, getBoundingClientRect: () => ({ top: 100, bottom: 400, height: 300 }) });
    const node = ui.pane.querySelector<HTMLElement>('[data-comment-card="comment"]')!;
    node.getBoundingClientRect = () => ({ top: 208.234375 - pane.scrollTop, bottom: 408.234375 - pane.scrollTop, height: 200 }) as DOMRect;
    ui.setCaret(-1); ui.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!.click(); await paint();
    expect(node.dataset['selected']).toBe('true');
    expect(node.getBoundingClientRect().bottom).toBeLessThanOrEqual(400);
  });
  it('keeps the head of a navigated tall card readable and its bottom scrollable (#1604)', async () => {
    const ui = mount(suggestion); await paint();
    const pane = ui.pane.querySelector<HTMLElement>('.manuscript-comments-scroll')!;
    Object.assign(pane, { clientHeight: 300, scrollTop: 0, getBoundingClientRect: () => ({ top: 100, bottom: 400, height: 300 }) });
    const node = ui.pane.querySelector<HTMLElement>('[data-comment-card="comment"]')!;
    node.getBoundingClientRect = () => { const top = 100 + (Number.parseFloat(node.style.top) || 0) - pane.scrollTop; return { top, bottom: top + 400, height: 400 } as DOMRect; };
    ui.setCaret(-1); ui.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!.click(); await paint();
    expect(node.dataset['selected']).toBe('true');
    expect(node.getBoundingClientRect().top).toBe(100);
    const canvas = ui.pane.querySelector<HTMLElement>('.manuscript-comments-canvas')!;
    expect(Number.parseFloat(canvas.style.height)).toBeGreaterThanOrEqual(Number.parseFloat(node.style.top) + 400);
    pane.scrollTop += 100;
    expect(node.getBoundingClientRect().bottom).toBe(400);
  });
  it('fits a card whose rendered height grows after the stack measured it (#1604)', async () => {
    const ui = mount(suggestion); await paint();
    let reads = 0;
    const { pane, node } = measuredPane(ui, 'comment', () => ++reads === 1 ? 100 : 250);
    ui.setCaret(-1); ui.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!.click();
    for (let turn = 0; turn < 24; turn++) await Promise.resolve();
    frames.splice(0).forEach(fn => fn());
    expect(node.dataset['selected']).toBe('true');
    expect(reads).toBeGreaterThan(1);
    expect(node.getBoundingClientRect().top).toBeGreaterThanOrEqual(100);
    expect(node.getBoundingClientRect().bottom).toBeLessThanOrEqual(400);
  });
  it('fits the next card after accepting when its rendered height grows (#1604)', async () => {
    const next = { ...suggestion, markId: 'next', fromGrapheme: 3, toGrapheme: 5 };
    const ui = mount(suggestion, [next]); await paint(); await ui.open(); await paint();
    let selectedReads = 0;
    const { pane, node } = measuredPane(ui, 'next', () => node.dataset['selected'] === 'true' && ++selectedReads > 1 ? 250 : 100);
    const applied: EditorialMarkCardProjection = { ...suggestion, status: 'applied', suggestion: { ...suggestion.suggestion!, application: null } };
    const marks = [anchor(applied), anchor(next)];
    ui.apply.mockResolvedValueOnce({ markId: applied.markId, card: applied, marks, marksTruncated: false, window: { ...windowOf(), marks }, application: {} } as never);
    ui.pane.querySelector<HTMLButtonElement>('[data-comment-card="comment"] [data-mark-action="accept-and-apply"]')!.click();
    for (let turn = 0; turn < 24; turn++) await Promise.resolve();
    frames.splice(0).forEach(fn => fn());
    expect(ui.apply).toHaveBeenCalledTimes(1);
    expect(node.dataset['selected']).toBe('true');
    expect(document.activeElement).toBe(node);
    expect(selectedReads).toBeGreaterThan(1);
    expect(node.getBoundingClientRect().top).toBeGreaterThanOrEqual(100);
    expect(node.getBoundingClientRect().bottom).toBeLessThanOrEqual(400);
  });
  it('keeps a focused tall-card control visible across layouts and returns to the head (#1604)', async () => {
    const ui = mount(suggestion); await paint(); await ui.open(); await paint();
    const pane = ui.pane.querySelector<HTMLElement>('.manuscript-comments-scroll')!;
    const node = ui.pane.querySelector<HTMLElement>('[data-comment-card="comment"]')!;
    Object.assign(pane, { clientHeight: 300, scrollTop: 0, getBoundingClientRect: () => ({ top: 100, bottom: 400, height: 300 }) });
    node.getBoundingClientRect = () => { const top = 100 + Number.parseFloat(node.style.top) - pane.scrollTop; return { top, bottom: top + 400, height: 400 } as DOMRect; };
    const button = node.querySelector<HTMLButtonElement>('[data-mark-action="accept-and-apply"]')!;
    button.getBoundingClientRect = () => { const top = node.getBoundingClientRect().top + 350; return { top, bottom: top + 28, height: 28 } as DOMRect; };
    ui.refresh(); await paint();
    button.focus(); (node as unknown as MiniElement).dispatchEvent({ type: 'focusin', bubbles: true });
    pane.scrollTop += 100; (pane as unknown as MiniElement).dispatchEvent({ type: 'scroll' }); await paint();
    ui.refresh(); await paint();
    expect(document.activeElement).toBe(button);
    expect(button.getBoundingClientRect().top).toBeGreaterThanOrEqual(100);
    expect(button.getBoundingClientRect().bottom).toBeLessThanOrEqual(400);
    node.focus(); (node as unknown as MiniElement).dispatchEvent({ type: 'focusin', bubbles: true }); await paint();
    expect(node.getBoundingClientRect().top).toBe(100);
  });
  it('corrects fractional browser focus scrolling on a tall card without moving the card (#1661)', async () => {
    const ui = mount(suggestion); await paint(); await ui.open(); await paint();
    const { pane, node } = measuredPane(ui, 'comment', () => 400);
    const button = node.querySelector<HTMLButtonElement>('[data-mark-action="accept-and-apply"]')!;
    button.getBoundingClientRect = () => { const top = node.getBoundingClientRect().top + 350.234375; return { top, bottom: top + 28, height: 28 } as DOMRect; };
    ui.refresh(); await paint(); const top = node.style.top;
    button.focus(); (node as unknown as MiniElement).dispatchEvent({ type: 'focusin', bubbles: true });
    pane.scrollTop += 78; (pane as unknown as MiniElement).dispatchEvent({ type: 'scroll' }); await paint();
    expect(node.style.top).toBe(top);
    expect(button.getBoundingClientRect().bottom).toBeLessThanOrEqual(395);
  });
  it('keeps the focused tall card in place when a preceding card grows by a fractional pixel (#1661)', async () => {
    const next = { ...suggestion, markId: 'next', fromGrapheme: 3, toGrapheme: 5 };
    const last = { ...suggestion, markId: 'last', fromGrapheme: 6, toGrapheme: 7 };
    const ui = mount(suggestion, [next, last]); await paint();
    ui.pane.querySelector<HTMLElement>('[data-comment-card="next"]')!.click(); await paint();
    const { pane, node } = measuredPane(ui, 'next', () => 400);
    const upper = ui.pane.querySelector<HTMLElement>('[data-comment-card="comment"]')!;
    let height = 100;
    upper.getBoundingClientRect = () => { const top = 100 + Number.parseFloat(upper.style.top) - pane.scrollTop; return { top, bottom: top + height, height } as DOMRect; };
    const button = node.querySelector<HTMLButtonElement>('[data-mark-action="accept-and-apply"]')!;
    button.getBoundingClientRect = () => { const top = node.getBoundingClientRect().top + 350; return { top, bottom: top + 28, height: 28 } as DOMRect; };
    ui.refresh(); await paint();
    button.focus(); (node as unknown as MiniElement).dispatchEvent({ type: 'focusin', bubbles: true });
    pane.scrollTop += 78; (pane as unknown as MiniElement).dispatchEvent({ type: 'scroll' }); await paint();
    const before = node.getBoundingClientRect().top;
    height += 41.09375; ui.refresh(); await paint();
    for (let turn = 0; turn < 6; turn++) {
      ui.refresh(); await paint();
      expect(node.getBoundingClientRect().top).toBe(before);
      const lower = ui.pane.querySelector<HTMLElement>('[data-comment-card="last"]')!;
      expect(Number.parseFloat(lower.style.top)).toBe(Number.parseFloat(node.style.top) + 410);
      expect(button.getBoundingClientRect().bottom).toBeLessThanOrEqual(400);
      expect(Number.parseFloat(upper.style.top)).toBeGreaterThanOrEqual(8);
      expect(Number.parseFloat(upper.style.top) + height + 10).toBeLessThanOrEqual(Number.parseFloat(node.style.top));
    }
  });
  it('replaces the old reading line when opening the pane brings a distant revision forward (#1974)', async () => {
    const reset = vi.fn();
    const ui = mount(suggestion, [], { onAnchorReveal: reset });
    let top = -236;
    ui.block.getBoundingClientRect = () => ({ top, bottom: top + 20, height: 20 } as DOMRect);
    ui.block.scrollIntoView = () => { top = 30; ui.scroll.scrollTop = 700; };
    await paint();
    expect(reset).not.toHaveBeenCalled();
    await mounted!.revealRevision(suggestion.markId); await paint(); await paint();
    expect(reset).toHaveBeenCalledOnce();
    expect(ui.pane.querySelector<HTMLElement>('[data-comment-card="comment"]')?.dataset['active']).toBe('true');
    await mounted!.revealRevision(suggestion.markId); await paint();
    expect(reset).toHaveBeenCalledOnce();
  });
  it('reveals offscreen words when navigation focuses the already selected card (#1661 B1)', async () => {
    const ui = mount(suggestion); await paint();
    Object.assign(ui.block, { getBoundingClientRect: () => ({ top: 300, bottom: 320, height: 20 }) });
    const reveal = vi.fn(); ui.block.scrollIntoView = reveal;
    const node = ui.pane.querySelector<HTMLElement>('[data-comment-card="comment"]')!;
    node.focus = () => { miniDocument.activeElement = node as unknown as MiniElement; (node as unknown as MiniElement).dispatchEvent({ type: 'focusin', bubbles: true }); };
    ui.setCaret(-1); ui.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!.click(); await paint();
    expect(reveal).toHaveBeenCalledTimes(1);
  });
  it('refits a fitting card growing with focus in its reply textarea (#1661 B2)', async () => {
    const ui = mount(card); await paint(); await ui.open(); await paint();
    let height = 200;
    const { node } = measuredPane(ui, 'comment', () => height);
    ui.refresh(); await paint();
    node.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click();
    height = 280; await paint();
    expect(document.activeElement).toBe(node.querySelector('[data-comment-reply]'));
    expect(node.getBoundingClientRect().top).toBe(120);
    expect(node.getBoundingClientRect().bottom).toBe(400);
  });
  it('keeps a fitting focused card following its words when the text scrolls (#1661 B2)', async () => {
    const ui = mount(suggestion); await paint(); await ui.open(); await paint();
    const { node } = measuredPane(ui, 'comment', () => 200);
    ui.refresh(); await paint();
    node.querySelector<HTMLButtonElement>('[data-mark-action="accept-and-apply"]')!.focus();
    Object.assign(ui.block, { getBoundingClientRect: () => ({ top: 170, bottom: 180, height: 10 }) });
    (ui.scroll as unknown as MiniElement).dispatchEvent({ type: 'scroll' }); await paint();
    expect(node.getBoundingClientRect().top).toBe(170);
  });
  it('does not fight a hand scroll of the selected pane card (#1661 NB2)', async () => {
    const ui = mount(suggestion); await paint(); await ui.open(); await paint();
    const pane = ui.pane.querySelector<HTMLElement>('.manuscript-comments-scroll')!;
    const node = ui.pane.querySelector<HTMLElement>('[data-comment-card="comment"]')!;
    Object.assign(pane, { clientHeight: 300 });
    node.getBoundingClientRect = () => ({ top: 350, bottom: 550, height: 200 }) as DOMRect;
    pane.scrollTop = 37; (pane as unknown as MiniElement).dispatchEvent({ type: 'scroll' }); await paint();
    expect(pane.scrollTop).toBe(37);
  });
  it('keeps the text in place when dismissing a suggestion removes a line of inline preview', async () => {
    const ui = mount(suggestion);
    ui.setEnabled(false);
    await ui.open(); await paint();
    expect(ui.active).toHaveBeenLastCalledWith({ markId: suggestion.markId, previewText: '改后' });
    ui.scroll.scrollTop = 2167;
    ui.active.mockImplementationOnce(() => { ui.scroll.scrollTop -= 33; });
    mounted!.close();
    expect(ui.active).toHaveBeenLastCalledWith(null);
    expect(ui.scroll.scrollTop).toBe(2167);
  });
  it('keeps 显示更多 focus through a read, ignores a second press, and returns focus to the header (#1661)', async () => {
    const next = { ...suggestion, markId: 'next' }, last = { ...suggestion, markId: 'last' };
    const ui = mount(suggestion); await paint();
    ui.get.mockImplementation(async input => input.markId === 'next' ? next : input.markId === 'last' ? last : suggestion);
    ui.setPage({ marks: [anchor(suggestion)], marksTruncated: true, marksPage: { shown: 1, total: 3, nextOrdinal: 1, digest: 'd' } }); await paint();
    const answer = deferred<ManuscriptWindowProjection>(); ui.pageAt.mockReturnValueOnce(answer.promise);
    const button = ui.pane.querySelector<HTMLButtonElement>('[data-marks-more]')!;
    let disabled = false;
    Object.defineProperty(button, 'disabled', { get: () => disabled, set: (value: boolean) => { disabled = value; if (value && document.activeElement === button) miniDocument.activeElement = miniDocument.body; } });
    button.focus(); button.click(); button.click(); await paint();
    expect(ui.pageAt).toHaveBeenCalledTimes(1);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(button);
    answer.resolve({ ...windowOf(), marks: [anchor(next)], marksTruncated: true, marksPage: { shown: 1, total: 3, nextOrdinal: 2, digest: 'd' } }); await paint();
    expect(document.activeElement).toBe(button);
    ui.pageAt.mockResolvedValueOnce({ ...windowOf(), marks: [anchor(last)], marksTruncated: false, marksPage: { shown: 1, total: 3, nextOrdinal: null, digest: 'd' } });
    button.click(); await paint();
    expect(document.activeElement).toBe(ui.pane.querySelector('[data-mark-filter-toggle]'));
  });
  it.each(['command', 'reload'])('keeps focus on the last decided card when its action disappears (%s, #1661)', async path => {
    const remove = MiniElement.prototype.remove;
    vi.spyOn(MiniElement.prototype, 'remove').mockImplementation(function (this: MiniElement) {
      const owned = this.contains(miniDocument.activeElement); remove.call(this);
      if (owned) miniDocument.activeElement = miniDocument.body;
    });
    vi.spyOn(MiniElement.prototype, 'focus').mockImplementation(function (this: MiniElement) {
      if (this.disabled || miniDocument.activeElement === this) return;
      miniDocument.activeElement = this; this.dispatchEvent({ type: 'focusin', bubbles: true });
    });
    const ui = mount(suggestion); ui.setPage({ position: { startCharacter: 0, endCharacter: 10, totalCharacters: 10 } } as never); await paint(); await ui.open(); await paint();
    const node = ui.pane.querySelector<HTMLElement>('[data-comment-card="comment"]')!;
    const button = node.querySelector<HTMLButtonElement>('[data-mark-action="accept-and-apply"]')!; button.focus();
    const application = { effectId: 'effect', kind: 'apply' as const, interaction: 'accept-and-apply' as const,
      approvalId: 'approval', dispatchId: 'dispatch', receiptId: 'receipt', changeCount: 1, payloadDigest: 'a'.repeat(64), receiptDigest: 'b'.repeat(64),
      before: { revisionId: 'revision', journalSequence: 0, workingDigest: 'c'.repeat(64) }, after: { revisionId: 'revision', journalSequence: 1, workingDigest: 'd'.repeat(64) },
      committedAt: card.createdAt, reversesEffectId: null, reversedByEffectId: null };
    const applied = { ...suggestion, status: 'applied' as const, suggestion: { ...suggestion.suggestion!, application } };
    ui.get.mockResolvedValue(applied);
    if (path === 'command') {
      const marks = [anchor(applied)];
      ui.apply.mockResolvedValueOnce({ markId: applied.markId, card: applied, marks, marksTruncated: false, window: { ...windowOf(), marks }, application: {} } as never);
      button.click();
    } else ui.setPage({ journalSequence: 1, marks: [anchor(applied)] });
    await paint();
    expect(node.querySelector('[data-mark-action="accept-and-apply"]') === null).toBe(true);
    expect(node.dataset['selected']).toBe('true');
    expect(document.activeElement === node).toBe(true);
  });
  it('falls back to the selected card while its replacement action is disabled (#1661)', async () => {
    const remove = MiniElement.prototype.remove;
    vi.spyOn(MiniElement.prototype, 'remove').mockImplementation(function (this: MiniElement) {
      const owned = this.contains(miniDocument.activeElement); remove.call(this);
      if (owned) miniDocument.activeElement = miniDocument.body;
    });
    vi.spyOn(MiniElement.prototype, 'focus').mockImplementation(function (this: MiniElement) {
      if (!this.disabled) miniDocument.activeElement = this;
    });
    const ui = mount(suggestion); await paint(); await ui.open(); await paint();
    const node = ui.pane.querySelector<HTMLElement>('[data-comment-card="comment"]')!;
    node.querySelector<HTMLButtonElement>('[data-mark-action="accept-and-apply"]')!.focus();
    const pending = deferred<EditorialMarkCardProjection>(); ui.get.mockReturnValueOnce(pending.promise);
    ui.setPage({ blocks: [{ ...windowOf().blocks[0]!, digest: 'edited' }] }); await paint();
    pending.resolve({ ...suggestion, anchorState: 'drifted' }); await paint();
    expect(node.querySelector<HTMLButtonElement>('[data-mark-action="accept-and-apply"]')!.disabled).toBe(true);
    expect(document.activeElement === node).toBe(true);
  });
  it('keeps the selected card and text place after the last 显示更多 press (#1661 R1)', async () => {
    const far = { ...suggestion, markId: 'far', blockId: 'far-block' };
    const ui = mount(suggestion); await paint(); await ui.open(); await paint();
    const paragraph = document.createElement('p'); paragraph.dataset['blockId'] = 'far-block'; ui.host.append(paragraph);
    Object.assign(paragraph, { getBoundingClientRect: () => ({ top: 3000, bottom: 3020, height: 20 }), scrollIntoView: vi.fn(() => { ui.scroll.scrollTop = 2000; }) });
    ui.get.mockImplementation(async input => input.markId === 'far' ? far : suggestion);
    ui.setPage({ marksPage: { shown: 1, total: 2, nextOrdinal: 1, digest: 'd' }, marksTruncated: true }); await paint();
    ui.pageAt.mockResolvedValueOnce({ ...windowOf(), marks: [anchor(far)], marksPage: { shown: 1, total: 2, nextOrdinal: null, digest: 'd' }, marksTruncated: false });
    ui.scroll.scrollTop = 37;
    const first = ui.host.querySelector('[data-block-id]');
    const button = ui.pane.querySelector<HTMLButtonElement>('[data-marks-more]')!; button.focus(); button.click(); await paint();
    expect(ui.pane.querySelector('[data-comment-card="comment"]')?.getAttribute('data-selected')).toBe('true');
    expect(ui.scroll.scrollTop).toBe(37);
    expect(ui.host.querySelector('[data-block-id]') === first).toBe(true);
    expect(paragraph.scrollIntoView).not.toHaveBeenCalled();
    expect(document.activeElement === ui.pane.querySelector('[data-mark-filter-toggle]')).toBe(true);
  });
  it('keeps a hand scroll to the tall-card head after focus reveal (#1661 N1)', async () => {
    const ui = mount(suggestion); await paint(); await ui.open(); await paint();
    const { pane, node } = measuredPane(ui, 'comment', () => 400);
    const button = node.querySelector<HTMLButtonElement>('[data-mark-action="accept-and-apply"]')!;
    button.getBoundingClientRect = () => { const top = node.getBoundingClientRect().top + 350; return { top, bottom: top + 28, height: 28 } as DOMRect; };
    ui.refresh(); await paint(); expect(pane.scrollTop).toBe(8);
    button.focus(); (node as unknown as MiniElement).dispatchEvent({ type: 'focusin', bubbles: true });
    pane.scrollTop = 86; (pane as unknown as MiniElement).dispatchEvent({ type: 'scroll' }); await paint();
    pane.scrollTop = 8; (pane as unknown as MiniElement).dispatchEvent({ type: 'scroll' }); await paint();
    ui.refresh(); await paint();
    expect(pane.scrollTop).toBe(8);
    expect(document.activeElement === button).toBe(true);
  });
  it('keeps the chosen pane card through hover, then clears it when filtered out (#1451)', async () => {
    const ui = mount(card, [{ ...card, markId: 'other' }]); await paint();
    await ui.open(); await paint();
    const selected = ui.pane.querySelector<HTMLElement>('[data-comment-card="comment"]')!;
    const other = ui.pane.querySelector<HTMLElement>('[data-comment-card="other"]')!;
    expect(selected.dataset['selected']).toBe('true');
    expect(ui.scroll.querySelector('[data-mark-card]')).toBeNull();
    const top = selected.style.top;
    const paneScroll = ui.pane.querySelector<HTMLElement>('.manuscript-comments-scroll')!;
    paneScroll.scrollTop = 70;
    (paneScroll as unknown as MiniElement).dispatchEvent({ type: 'scroll' }); await paint();
    expect(selected.style.top).toBe(top); expect(paneScroll.scrollTop).toBe(70);
    (other as unknown as MiniElement).dispatchEvent({ type: 'pointerenter' }); await paint();
    expect(selected.dataset['selected']).toBe('true'); expect(other.dataset['hovered']).toBe('true');
    (other as unknown as MiniElement).dispatchEvent({ type: 'pointerleave' }); await paint();
    expect(selected.dataset['selected']).toBe('true');
    ui.pane.querySelector<HTMLButtonElement>('[data-mark-status-filter="handled"]')!.click(); await paint();
    expect(selected.dataset['selected']).toBe('false');
  });
  it.each([true, false])('uses the collapsed native selection while the model still holds a range (pane=%s, #1459)', async enabled => {
    vi.stubGlobal('Element', MiniElement);
    const ui = mount(); await paint(); ui.setEnabled(enabled); await paint();
    const words = document.createElement('span'); words.dataset['markId'] = card.markId; ui.block.append(words);
    const native = { isCollapsed: false, anchorNode: words };
    vi.spyOn(window, 'getSelection').mockReturnValue(native as unknown as Selection);
    ui.setRange('range');
    (words as unknown as MiniElement).dispatchEvent({ ...{ type: 'click', bubbles: true, button: 0 } });
    expect(ui.scroll.querySelector('[data-mark-card]')).toBeNull();
    native.isCollapsed = true;
    await paint(); // The fallback frame precedes ProseMirror's queued selectionchange listener.
    if(enabled)expect(ui.pane.querySelector<HTMLElement>('[data-comment-card]')!.dataset['selected']).toBe('true');
    else expect(ui.scroll.querySelector('[data-mark-card]')).not.toBeNull();
  });
  it('resolves a paragraph-retargeted click from the native caret rather than the stale model (#1459)', async () => {
    vi.stubGlobal('Element', MiniElement);
    const ui = mount(); await paint(); ui.setCaret(8); ui.setNativeCaret(1);
    vi.spyOn(window, 'getSelection').mockReturnValue({isCollapsed:true,anchorNode:ui.block} as unknown as Selection);
    (ui.block as unknown as MiniElement).dispatchEvent({...{type:'click',bubbles:true,button:0}}); await paint();
    expect(ui.pane.querySelector<HTMLElement>('[data-comment-card]')!.dataset['selected']).toBe('true');
  });
  it('expires a native drag decision after one frame, so a later caret cannot activate it (#1459)', async () => {
    vi.stubGlobal('Element', MiniElement);
    const ui = mount(); await paint(); ui.setEnabled(false); await paint();
    const words = document.createElement('span'); words.dataset['markId'] = card.markId; ui.block.append(words);
    const native = { isCollapsed: false, anchorNode: words };
    vi.spyOn(window, 'getSelection').mockReturnValue(native as unknown as Selection);
    ui.setRange('range');
    (words as unknown as MiniElement).dispatchEvent({ ...{ type: 'click', bubbles: true, button: 0 } }); await paint();
    native.isCollapsed = true; ui.setRange('none');
    miniDocument.body.dispatchEvent({ type: 'selectionchange' }); await paint();
    expect(ui.scroll.querySelector('[data-mark-card]')).toBeNull();
  });
  it.each(['key', 'press', 'input', 'blur', 'destroy'])('cancels a pending mark decision on %s (#1459)', async cause => {
    vi.stubGlobal('Element', MiniElement);
    const ui = mount(); await paint(); ui.setEnabled(false); await paint();
    const words = document.createElement('span'); words.dataset['markId'] = card.markId; ui.block.append(words);
    (words as unknown as MiniElement).dispatchEvent({ ...{ type: 'click', bubbles: true, button: 0 } });
    if(cause==='key')miniDocument.body.dispatchEvent({type:'keydown',key:'a'});
    if(cause==='press')miniDocument.body.dispatchEvent({...{type:'pointerdown',button:0}});
    if(cause==='input')miniDocument.body.dispatchEvent({type:'beforeinput'});
    if(cause==='blur')for(const [,listener] of vi.mocked(window.addEventListener).mock.calls.filter(call=>call[0]==='blur'))(listener as () => void)();
    if(cause==='destroy'){mounted!.destroy();mounted=undefined;}
    await paint();
    expect(ui.scroll.querySelector('[data-mark-card]')).toBeNull();
  });
  it('selects from the caret when decoration replacement retargets the click to its paragraph (#1451)', async () => {
    vi.stubGlobal('Element', MiniElement);
    const ui = mount(); await paint();
    const click = () => (ui.block as unknown as MiniElement).dispatchEvent({ ...{ type: 'click', bubbles: true, button: 0 } });
    ui.setCaret(1); click(); await paint();
    expect(ui.pane.querySelector<HTMLElement>('[data-comment-card]')!.dataset['selected']).toBe('true');
    ui.setCaret(8); click(); await paint();
    expect(ui.pane.querySelector<HTMLElement>('[data-comment-card]')!.dataset['selected']).toBe('false');
  });
  it('keeps unselected pane scroll and layout frames, and text movement leaves the pane scroll where it is (#1451, #1523)', async () => {
    const ui = mount(); await paint();
    const node = ui.pane.querySelector<HTMLElement>('[data-comment-card]')!;
    const paneScroll = ui.pane.querySelector<HTMLElement>('.manuscript-comments-scroll')!;
    const top = node.style.top;
    paneScroll.scrollTop = 100; (paneScroll as unknown as MiniElement).dispatchEvent({ type: 'scroll' }); await paint();
    expect(node.style.top).toBe(top); expect(paneScroll.scrollTop).toBe(100);
    ui.refresh(); await paint(); expect(node.style.top).toBe(top); expect(paneScroll.scrollTop).toBe(100);
    (ui.scroll as unknown as MiniElement).dispatchEvent({ type: 'scroll' }); await paint(); expect(paneScroll.scrollTop).toBe(100);
  });
  it('holds pointer-focused controls in place until the completed click selects their card (#1451)', async () => {
    const ui = mount(); await paint();
    const node = ui.pane.querySelector<HTMLElement>('[data-comment-card]')!;
    const reply = node.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!;
    const top = node.style.top;
    (node as unknown as MiniElement).dispatchEvent({ ...{ type: 'pointerdown', button: 0, bubbles: true } });
    reply.focus(); (reply as unknown as MiniElement).dispatchEvent({ type: 'focusin', bubbles: true }); await paint();
    expect(node.dataset['selected']).not.toBe('true'); expect(node.style.top).toBe(top);
    reply.click(); await paint(); expect(node.dataset['selected']).toBe('true'); expect(node.querySelector('[data-comment-reply]')).not.toBeNull();
  });
  it('meets the words again once the pane is back at its top after a selection scrolled it (#1523)', async () => {
    const ui = mount(); await paint(); await ui.open(); await paint();
    const node = ui.pane.querySelector<HTMLElement>('[data-comment-card]')!;
    const paneScroll = ui.pane.querySelector<HTMLElement>('.manuscript-comments-scroll')!;
    paneScroll.scrollTop = 70; ui.refresh(); await paint();
    (node as unknown as MiniElement).dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true }); await paint();
    paneScroll.scrollTop = 0; (paneScroll as unknown as MiniElement).dispatchEvent({ type: 'scroll' }); await paint();
    (ui.scroll as unknown as MiniElement).dispatchEvent({ type: 'scroll' }); await paint();
    expect(node.dataset['selected']).toBe('false'); expect(node.style.top).toBe('8px');
  });
  it('keeps existing cards in place when an earlier mark arrives in a scrolled pane (#1451)', async () => {
    const other = { ...card, markId: 'arriving' };
    const ui = mount(card, [other]); ui.setPage({ marks: [anchor()] }); await paint();
    const node = ui.pane.querySelector<HTMLElement>('[data-comment-card="comment"]')!;
    const paneScroll = ui.pane.querySelector<HTMLElement>('.manuscript-comments-scroll')!;
    const top = node.style.top; paneScroll.scrollTop = 100;
    (paneScroll as unknown as MiniElement).dispatchEvent({ type: 'scroll' }); await paint();
    ui.setPage({ journalSequence: 1, marks: [anchor(other), anchor()] }); await paint();
    expect(node.style.top).toBe(top); expect(paneScroll.scrollTop).toBe(100);
    expect(Number.parseFloat(ui.pane.querySelector<HTMLElement>('[data-comment-card="arriving"]')!.style.top)).toBeGreaterThan(Number.parseFloat(top));
  });
  it('waits until a text press completes before linking its caret mark (#1451)', async () => {
    vi.stubGlobal('Element', MiniElement); vi.stubGlobal('Node', MiniElement);
    const ui = mount(); await paint();
    const words = document.createElement('span'); words.dataset['markId'] = card.markId; ui.block.append(words);
    vi.stubGlobal('document', Object.assign(Object.create(document), { getSelection: () => ({ anchorNode: words }) }));
    ui.host.focus(); ui.setCaret(1);
    (words as unknown as MiniElement).dispatchEvent({ ...{ type: 'mousedown', button: 0, bubbles: true } });
    miniDocument.body.dispatchEvent({ type: 'selectionchange' }); await paint();
    expect(ui.pane.querySelector<HTMLElement>('[data-comment-card]')!.dataset['selected']).not.toBe('true');
    (words as unknown as MiniElement).dispatchEvent({ ...{ type: 'click', button: 0, bubbles: true } }); await paint();
    expect(ui.pane.querySelector<HTMLElement>('[data-comment-card]')!.dataset['selected']).toBe('true');
  });
  it('keeps the pointed mark when its last glyph puts the caret at an adjacent start (#1451)', async () => {
    vi.stubGlobal('Element', MiniElement);
    vi.stubGlobal('Node', MiniElement);
    const ui = mount(card, [{ ...card, markId: 'adjacent', fromGrapheme: 2, toGrapheme: 4 }]); await paint();
    const words = document.createElement('span'); words.dataset['markId'] = card.markId; ui.block.append(words);
    ui.setCaret(2); (words as unknown as MiniElement).dispatchEvent({ ...{ type: 'mousedown', button: 0, bubbles: true } });
    (ui.block as unknown as MiniElement).dispatchEvent({ ...{ type: 'click', button: 0, bubbles: true } }); await paint();
    expect(ui.pane.querySelector<HTMLElement>('[data-comment-card="comment"]')!.dataset['selected']).toBe('true');
  });
  it('reuses reply/resolve commands, keeps the actual reply input and caret across a returned-card refresh, and reads once', async () => {
    const ui = mount(); await paint();
    ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click();
    const input = ui.pane.querySelector<HTMLTextAreaElement>('[data-comment-reply]')!;
    input.value = '尚未发送的答复'; input.focus(); input.setSelectionRange(2, 4);
    ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="resolve"]')!.click(); await paint();
    expect(ui.update.mock.calls[0]?.[0]).toMatchObject({ action: 'set-status', status: 'resolved', markId: card.markId });
    expect(ui.pane.querySelector('[data-comment-reply]') === input).toBe(true);
    expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(['尚未发送的答复', 2, 4]);
    expect(document.activeElement).toBe(input);
    expect(ui.pane.querySelector('[data-mark-state]')?.textContent).toContain('已处理');
    const form = ui.pane.querySelector('form')!;
    (form as unknown as MiniElement).dispatchEvent({ type: 'submit' }); await paint();
    expect(ui.update.mock.calls[1]?.[0]).toMatchObject({ action: 'reply', body: '尚未发送的答复' });
    expect(ui.pane.querySelector('[data-mark-region="replies"]')?.textContent).toContain('尚未发送的答复');
    expect(input.value).toBe(''); expect(ui.get).toHaveBeenCalledTimes(1);
  });
  it('uses the existing decision and guarded Apply path and refuses a duplicate click in flight', async () => {
    const suggestion = { ...card, kind: 'change-suggestion' as const, suggestion: { itemId: 'item', changeType: 'replace' as const, currentText: '合成', proposedText: '改后', rationale: '理由', atomicGroupId: null, decision: null, application: null } };
    const ui = mount(suggestion); await paint();
    const accept = ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="accept-and-apply"]')!;
    accept.click(); accept.click(); await paint();
    expect(ui.apply).toHaveBeenCalledTimes(1); expect(ui.write).toHaveBeenCalledTimes(1);
    expect(ui.apply.mock.calls[0]?.[0]).toMatchObject({ markId: card.markId, interaction: 'accept-and-apply' });
    ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="reject"]')!.click(); await paint();
    expect(ui.decide.mock.calls[0]?.[0]).toMatchObject({ markId: card.markId, disposition: 'rejected' });
  });
  // #1770: the passage adopted a 修正 that was later undone, so the service says 原建议 can no longer be applied there
  // (`originalApplyBlockedByRevision`, on the card and on the anchor). Each Apply of 原建议 says why instead of offering a refusal.
  describe('原建议 on a passage that adopted a 修正 (#1770)', () => {
    const REASON = '这处文字采纳过一个修正，原建议不能再应用。';
    const held: EditorialMarkCardProjection = { ...suggestion, originalApplyBlockedByRevision: true };
    const heldAnchor = (value: EditorialMarkCardProjection = held): EditorialMarkAnchorProjection => ({ ...anchor(value), originalApplyBlockedByRevision: true });
    const reasonOf = (control: HTMLElement): string | null => control.parentElement!.querySelector('small')?.textContent ?? null;
    const markMenu = (ui: ReturnType<typeof mount>): HTMLElement => {
      vi.stubGlobal('Element', MiniElement); vi.stubGlobal('Node', MiniElement);
      const words = document.createElement('span'); words.dataset['markId'] = 'comment'; ui.block.append(words);
      (words as unknown as MiniElement).dispatchEvent({ type: 'contextmenu', bubbles: true });
      return document.querySelector<HTMLElement>('[data-mark-menu="mark"]')!;
    };
    it('draws 接受并应用 and 修改后接受 unavailable with the reason, ignores the A key, and still rejects', async () => {
      const ui = mount(held); await paint(); await ui.open(); await paint();
      const node = ui.pane.querySelector<HTMLElement>('[data-comment-card="comment"]')!;
      const reads = ui.get.mock.calls.length;
      for (const action of ['accept-and-apply', 'accept-with-edit']) {
        const control = node.querySelector<HTMLButtonElement>(`[data-mark-action="${action}"]`)!;
        expect([action, control.disabled, reasonOf(control)]).toEqual([action, true, REASON]);
        control.click();
      }
      node.focus(); (node as unknown as MiniElement).dispatchEvent({ type: 'keydown', key: 'a' }); await paint();
      expect(ui.apply).not.toHaveBeenCalled(); expect(ui.write).not.toHaveBeenCalled(); expect(ui.decide).not.toHaveBeenCalled();
      // The reason came with the card: nothing more was read for it.
      expect(ui.get.mock.calls.length).toBe(reads);
      expect(node.querySelector<HTMLButtonElement>('[data-mark-action="reject"]')!.disabled).toBe(false);
      (node as unknown as MiniElement).dispatchEvent({ type: 'keydown', key: 'r' }); await paint();
      expect(ui.decide.mock.calls[0]?.[0]).toMatchObject({ markId: 'comment', disposition: 'rejected' });
      expect(ui.apply).not.toHaveBeenCalled();
    });
    it('holds 应用到稿件 of a decision recorded before the passage was blocked, and keeps 撤回', async () => {
      const decided = { ...held, suggestion: { ...held.suggestion!, decision: { decisionId: 'decision', disposition: 'accepted', reason: null, reasonState: 'none', feedbackEntries: [] } } } as unknown as EditorialMarkCardProjection;
      const ui = mount(decided); await paint(); await ui.open(); await paint();
      const node = ui.pane.querySelector<HTMLElement>('[data-comment-card="comment"]')!;
      const recorded = node.querySelector<HTMLButtonElement>('[data-mark-action="apply-recorded"]')!;
      expect([recorded.disabled, reasonOf(recorded)]).toEqual([true, REASON]);
      recorded.click(); await paint();
      expect(ui.apply).not.toHaveBeenCalled();
      expect(node.querySelector('[data-mark-action="withdraw"]')).not.toBeNull();
      expect(node.querySelector('[data-mark-decision]')!.textContent).toBe('已接受 · 尚未写入稿件');
    });
    it('says the same in the mark menu, which reads the anchor alone', async () => {
      const ui = mount(held); await paint();
      ui.setPage({ marks: [heldAnchor()] }); await paint();
      const reads = ui.get.mock.calls.length;
      const item = markMenu(ui).querySelector<HTMLButtonElement>('[data-mark-action="accept-and-apply"]')!;
      expect([item.disabled, item.querySelector('small')?.textContent]).toEqual([true, REASON]);
      item.click(); await paint();
      expect(ui.apply).not.toHaveBeenCalled();
      expect(ui.get.mock.calls.length).toBe(reads);
      expect(document.querySelector('[data-mark-menu="mark"] [data-mark-action="open-card"]')).not.toBeNull();
    });
    it('leaves a suggestion without the fact, on the card and in the menu, exactly as it was', async () => {
      const ui = mount(suggestion); await paint(); await ui.open(); await paint();
      const node = ui.pane.querySelector<HTMLElement>('[data-comment-card="comment"]')!;
      expect(['accept-and-apply', 'accept-with-edit'].map((action) => node.querySelector<HTMLButtonElement>(`[data-mark-action="${action}"]`)!.disabled)).toEqual([false, false]);
      const item = markMenu(ui).querySelector<HTMLButtonElement>('[data-mark-action="accept-and-apply"]')!;
      expect(item.disabled).toBe(false);
      item.click(); await paint();
      expect(ui.apply.mock.calls[0]?.[0]).toMatchObject({ markId: 'comment', interaction: 'accept-and-apply' });
    });
  });
  it('reports a failed inline command, retains the draft and allows the same guarded action to succeed later', async () => {
    const ui = mount(); await paint();
    ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click();
    const input = ui.pane.querySelector<HTMLTextAreaElement>('[data-comment-reply]')!;
    input.value = '失败后保留的回复';
    ui.update.mockRejectedValueOnce(new Error('service refused'));
    ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="resolve"]')!.click(); await paint();
    expect(ui.status).toHaveBeenLastCalledWith('标记未能更新。', 'error');
    expect(ui.pane.querySelector('[data-mark-state]')?.textContent).toContain('待处理');
    expect(input.value).toBe('失败后保留的回复');
    ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="resolve"]')!.click(); await paint();
    expect(ui.pane.querySelector('[data-mark-state]')?.textContent).toContain('已处理');
  });
  it('recovers an explicit full-card open after one failed passive read without retrying passive refresh', async () => {
    const ui = mount(); ui.get.mockRejectedValueOnce(new Error('transient read')); await paint();
    ui.refresh(); await paint(); expect(ui.get).toHaveBeenCalledTimes(1);
    ui.setEnabled(false); await ui.open(); await paint();
    expect(ui.get).toHaveBeenCalledTimes(2);
    expect(ui.scroll.querySelector('[data-mark-card]')?.textContent).toContain(card.body);
  });
  it.each(['new draft', 'composition', 'restored text'])('preserves %s begun while a captured reply is sending', async (mode) => {
    const ui = mount(); await paint(); ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click();
    const input = ui.pane.querySelector<HTMLTextAreaElement>('[data-comment-reply]')!;
    input.value = '已提交的回复'; const pending = deferred<Awaited<ReturnType<typeof ui.update>>>();
    ui.update.mockImplementationOnce(() => pending.promise);
    (ui.pane.querySelector('form')! as unknown as MiniElement).dispatchEvent({ type: 'submit' }); await paint();
    if (mode === 'new draft') { input.value = '新写的草稿'; (input as unknown as MiniElement).dispatchEvent({ type: 'input' }); }
    else if (mode === 'composition') (input as unknown as MiniElement).dispatchEvent({ type: 'compositionstart' });
    else { input.value = '临时改动'; (input as unknown as MiniElement).dispatchEvent({ type: 'input' }); input.value = '已提交的回复'; (input as unknown as MiniElement).dispatchEvent({ type: 'input' }); }
    input.focus(); input.setSelectionRange(2, 4);
    pending.resolve({ markId: card.markId, card: { ...card, replies: [{ replyId: 'r', body: '已提交的回复', createdAt: card.createdAt }] }, marks: [anchor()], marksTruncated: false });
    await paint();
    expect(input.value).toBe(mode === 'new draft' ? '新写的草稿' : '已提交的回复');
    expect(document.activeElement).toBe(input); expect([input.selectionStart, input.selectionEnd]).toEqual([2, 4]);
    expect(ui.update.mock.calls[0]?.[0]).toMatchObject({ body: '已提交的回复' });
    expect(ui.pane.querySelector('[data-mark-region="replies"]')?.textContent).toContain('已提交的回复');
  });
  it('keeps a surviving reply node across an unrelated structural edit, and restores its words on return from another Book', async () => {
    const ui = mount(); await paint(); ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click();
    const input = ui.pane.querySelector<HTMLTextAreaElement>('[data-comment-reply]')!; input.value = '结构编辑前的草稿'; (input as unknown as MiniElement).dispatchEvent({ type: 'input' });
    ui.setPage({ journalSequence: 1, blocks: [...windowOf().blocks, { ...windowOf().blocks[0]!, blockId: 'new-unrelated-block' }], marks: [anchor()] });
    await paint(); expect(ui.pane.querySelector('[data-comment-reply]') === input).toBe(true); expect(input.value).toBe('结构编辑前的草稿');
    ui.setPage({ bookId: 'other-book', manuscriptId: 'other-manuscript', marks: [] }); await paint();
    expect(ui.pane.querySelector('[data-comment-reply]')).toBeNull();
    ui.setPage(windowOf()); await paint();
    expect(ui.pane.querySelector<HTMLTextAreaElement>('[data-comment-reply]')?.value).toBe('结构编辑前的草稿');
  });
  it('keeps focused input and enabled controls during a background re-read, replaces the content it brings, then respects viewport removal', async () => {
    const ui = mount(); await paint(); ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click();
    const input = ui.pane.querySelector<HTMLTextAreaElement>('[data-comment-reply]')!; input.value = '刷新期间的草稿'; input.focus(); input.setSelectionRange(2, 4);
    const pending = deferred<EditorialMarkCardProjection>(); ui.get.mockImplementationOnce(() => pending.promise);
    ui.setPage({ journalSequence: 1, blocks: [{ ...windowOf().blocks[0]!, digest: 'typed' }], marks: [anchor()] }); await paint();
    expect(ui.pane.querySelector<HTMLElement>('[data-comment-card]')?.hidden).toBe(false);
    expect(document.activeElement).toBe(input); expect(input.value).toBe('刷新期间的草稿');
    expect(ui.pane.querySelector<HTMLElement>('[data-comment-card]')?.dataset['revalidating']).toBe('false');
    expect(ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="resolve"]')?.disabled).toBe(false);
    pending.resolve({ ...card, body: '刷新后的最新正文' }); await paint();
    expect(ui.pane.querySelector('[data-comment-reply]') === input).toBe(true); expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([2, 4]); expect(ui.pane.textContent).toContain('刷新后的最新正文');
    Object.assign(ui.block, { getBoundingClientRect: () => ({ top: 3000, bottom: 3100 }) });
    (ui.scroll as unknown as MiniElement).dispatchEvent({ type: 'scroll' }); await paint();
    expect(ui.pane.querySelector<HTMLElement>('[data-comment-card]')?.hidden).toBe(true);
  });
  it('clears only the inline-owned proposed preview when comments are dismissed', async () => {
    const ui = mount(suggestion); await paint(); ui.pane.querySelector<HTMLElement>('[data-comment-card]')!.click();
    expect(ui.active).toHaveBeenLastCalledWith({ markId: card.markId, previewText: '改后' });
    ui.setEnabled(false); await paint(); expect(ui.active).toHaveBeenLastCalledWith(null);
    await ui.open(); await paint();
    const calls = ui.active.mock.calls.length; ui.setEnabled(false); await paint();
    expect(ui.active.mock.calls.length).toBe(calls); expect(ui.active).toHaveBeenLastCalledWith({ markId: card.markId, previewText: '改后' });
  });
  it('synchronizes unresolved receipt controls, blocks stale mutations and rechecks the original Effect without resending', async () => {
    const ui = mount(suggestion); await paint();
    const accept = ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="accept-and-apply"]')!;
    const reject = ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="reject"]')!;
    const pending = deferred<unknown>(); ui.outcome.mockImplementationOnce(() => pending.promise);
    ui.apply.mockRejectedValueOnce(new Error('lost acknowledgement')); accept.click(); await paint();
    pending.reject(new Error('outcome read failed')); await paint();
    expect(ui.scroll.querySelector('[data-apply-receipt-state="unresolved"]')).not.toBeNull();
    expect(ui.pane.querySelector('[data-apply-receipt-state="unresolved"]')).not.toBeNull();
    accept.click(); reject.click(); await paint();
    expect(ui.apply).toHaveBeenCalledTimes(1); expect(ui.decide).not.toHaveBeenCalled();
    const effect = ui.apply.mock.calls[0]![0]['clientEffectId'];
    ui.receipt.mockImplementationOnce(async (input) => ({ state: 'not-applied', clientEffectId: input['clientEffectId'], reason: '未应用' }));
    ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="receipt-recheck"]')!.click(); await paint();
    expect(ui.receipt).toHaveBeenLastCalledWith(expect.objectContaining({ clientEffectId: effect, recovery: 'recheck' }));
    expect(ui.pane.querySelector<HTMLButtonElement>('[data-mark-action="accept-and-apply"]')?.disabled).toBe(false);
    expect(ui.scroll.querySelector('[data-apply-receipt-state="unresolved"]')).toBeNull(); expect(ui.apply).toHaveBeenCalledTimes(1);
  });

  it('keeps applied proof readable while the real ordinary-mode collector removes credential identities', async () => {
    const application = { effectId: 'effect-private-id', kind: 'apply' as const, interaction: 'accept-and-apply' as const,
      approvalId: 'approval', dispatchId: 'dispatch', receiptId: 'receipt-private-id', changeCount: 1, payloadDigest: 'a'.repeat(64), receiptDigest: 'b'.repeat(64),
      before: { revisionId: 'revision', journalSequence: 0, workingDigest: 'c'.repeat(64) }, after: { revisionId: 'revision', journalSequence: 1, workingDigest: 'd'.repeat(64) },
      committedAt: card.createdAt, reversesEffectId: null, reversedByEffectId: null };
    const value: EditorialMarkCardProjection = { ...suggestion, status: 'applied', suggestion: { ...suggestion.suggestion!, application } };
    const ui = mount(value); await paint(); ui.setEnabled(false); await ui.open(); await paint();
    collectTechnicalDisclosures(document.body);
    const full = ui.scroll.querySelector('[data-mark-card]')!;
    expect(full.querySelector('[data-mark-receipt]')).toBeNull();
    expect(full.querySelector('[data-mark-application]')?.textContent).toContain('已接受 · 已写入稿件');
    expect(full.querySelector('[data-mark-state]')?.textContent).toBe('已接受');
    expect(full.textContent).not.toContain('effect-private-id'); expect(full.textContent).not.toContain('receipt-private-id');
    expect(full.textContent).not.toContain(application.receiptDigest);
  });

  it('connects below the visible line and leaves the reading position alone when a card expands', async () => {
    const ui = mount();
    const word = document.createElement('span');
    word.dataset['markId'] = card.markId;
    const rect = { top: 90, bottom: 110, left: 601, right: 635, height: 20 };
    Object.assign(word, { getBoundingClientRect: () => rect, getClientRects: () => [{ ...rect, top: 0, bottom: 20 }, rect] });
    const scroll = vi.spyOn(word, 'scrollIntoView');
    ui.block.append(word); await paint();
    const row = ui.pane.querySelector<HTMLElement>('[data-comment-card]')!;
    row.click(); await paint();
    expect(row.dataset['expanded']).toBe('true');
    expect(scroll).not.toHaveBeenCalled();
    expect(miniDocument.body.querySelector('[data-comment-leader]')?.getAttribute('d')).toMatch(/^M 635 109\.5 v 2 H /u);
  });

  it('keeps the real focused-card activation when a retained editor selection emits selectionchange', async () => {
    const ui = mount(); await paint();
    const decorator = document.createElement('span'); decorator.className = 'editorial-mark'; decorator.dataset['markId'] = card.markId; ui.block.append(decorator);
    const node = ui.pane.querySelector<HTMLElement>('[data-comment-card]')!; node.focus();
    (node as unknown as MiniElement).dispatchEvent({ type: 'focusin', bubbles: true }); await paint();
    expect(node.dataset['active']).toBe('true');
    expect(miniDocument.body.querySelector('[data-comment-leader]') !== null).toBe(true);
    vi.stubGlobal('document', Object.assign(Object.create(document), { getSelection: () => ({ anchorNode: ui.block }) }));
    miniDocument.body.dispatchEvent({ type: 'selectionchange' }); await paint();
    expect(document.activeElement).toBe(node); expect(node.dataset['active']).toBe('true');
    expect(miniDocument.body.querySelector('[data-comment-leader]') !== null).toBe(true);
    ui.host.focus(); miniDocument.body.dispatchEvent({ type: 'selectionchange' }); await paint();
    expect(node.dataset['active']).toBe('false');
    ui.setCaret(1); miniDocument.body.dispatchEvent({ type: 'selectionchange' }); await paint();
    expect(node.dataset['active']).toBe('true');
  });
  it('retains the managed link identity through a frame without repainting editor DOM', async () => {
    const ui = mount(); await paint();
    const decorator = document.createElement('span'); decorator.className = 'editorial-mark'; decorator.dataset['markId'] = card.markId; ui.block.append(decorator);
    const node = ui.pane.querySelector<HTMLElement>('[data-comment-card]')!; node.focus();
    (node as unknown as MiniElement).dispatchEvent({ type: 'focusin', bubbles: true }); await paint();
    expect(decorator.classList.contains('manuscript-comments-anchor')).toBe(true);
    const calls = ui.linked.mock.calls.length;
    (ui.scroll as unknown as MiniElement).dispatchEvent({ type: 'scroll' }); await paint();
    expect(node.dataset['active']).toBe('true'); expect(ui.linked).toHaveBeenLastCalledWith(card.markId); expect(ui.linked.mock.calls.length).toBe(calls);
    expect(miniDocument.body.querySelector('[data-comment-leader]') !== null).toBe(true);
  });

  // 上一条 / 下一条待处理, the card keys, 接受 / 拒绝 on a compact card and the Book's count (Issue #1523).
  const row = (pane: HTMLElement, id: string) => pane.querySelector<HTMLElement>(`[data-comment-card="${id}"]`)!;
  const selectedCard = (pane: HTMLElement) => pane.querySelector<HTMLElement>('[data-comment-card][data-selected="true"]')?.dataset['commentCard'];
  const literaryCard = (markId: string, fromGrapheme: number): EditorialMarkCardProjection => ({ ...card, markId, fromGrapheme, toGrapheme: fromGrapheme + 2,
    categoryKey: 'literary', categoryLabel: '文学性与表达', source: { ...card.source, kind: 'ai7', origin: 'review-category', label: '文学性与表达改进' } });
  const atPage = (blockId: string, position: number, startCharacter: number) => ({
    blocks: [{ blockId, kind: 'paragraph', text: '公开合成测试段落', digest: blockId, position }],
    position: { startCharacter, endCharacter: startCharacter + 10, totalCharacters: 1000 },
  }) as unknown as Pick<ManuscriptWindowProjection, 'blocks' | 'position'>;
  it('steps to the next and previous pending card in reading order, past handled ones and through the filter (#1523)', async () => {
    const handled = { ...card, markId: 'handled', fromGrapheme: 2, toGrapheme: 3, status: 'resolved' as const };
    const second = { ...card, markId: 'second', fromGrapheme: 3, toGrapheme: 5 };
    const ui = mount(card, [handled, second, literaryCard('literary', 6)]); await paint(); await ui.open(); await paint();
    const step = (direction: string) => ui.pane.querySelector<HTMLButtonElement>(`[data-pending-step="${direction}"]`)!.click();
    step('next'); await paint(); expect(selectedCard(ui.pane)).toBe('second'); expect(document.activeElement).toBe(row(ui.pane, 'second'));
    step('next'); await paint(); expect(selectedCard(ui.pane)).toBe('literary');
    step('previous'); await paint(); expect(selectedCard(ui.pane)).toBe('second');
    ui.pane.querySelector<HTMLButtonElement>('[data-mark-category-filter="literary"]')!.click(); await paint();
    step('previous'); await paint(); expect(selectedCard(ui.pane)).toBe('literary');
    step('next'); await paint();
    expect(selectedCard(ui.pane)).toBe('literary'); expect(ui.status).toHaveBeenLastCalledWith('按当前筛选，后面没有待处理的了。', 'success');
  });
  it('crosses to the nearest later page holding a match, keeps that card selected, and says so without moving when none does (#1523)', async () => {
    const far = { ...card, markId: 'far', blockId: 'far-block' }, skipped = { ...literaryCard('skipped', 0), blockId: 'mid-block' };
    let ui!: ReturnType<typeof mount>;
    const pages: Record<string, ReturnType<typeof atPage> & { marks: EditorialMarkAnchorProjection[] }> = {
      'mid-block': { ...atPage('mid-block', 40, 400), marks: [anchor(skipped)] }, 'far-block': { ...atPage('far-block', 80, 800), marks: [anchor(far)] },
    };
    const windowAt = vi.fn(async (blockId: string) => pages[blockId]!);
    const go = vi.fn(async (blockId: string) => { ui.setPage({ ...pages[blockId]! }); return true; });
    const places = [{ blockId: 'block', proportion: 0.001 }, { blockId: 'mid-block', proportion: 0.4 }, { blockId: 'far-block', proportion: 0.8 }];
    ui = mount(card, [far, skipped], { bookPending: { read: () => ({ places, truncated: false }), windowAt, go } });
    const paragraph = document.createElement('p'); paragraph.dataset['blockId'] = 'far-block'; ui.host.append(paragraph);
    ui.setPage({ ...atPage('block', 1, 0), marks: [anchor()] }); await paint(); await ui.open(); await paint();
    expect(ui.pane.querySelector('[data-comments-book-pending]')?.textContent).toBe('全书待处理 3');
    expect(ui.pane.querySelector<HTMLElement>('[data-comments-book-pending]')?.title).toContain('全书还有 3 条修改建议、批注和备注待处理');
    ui.pane.querySelector<HTMLButtonElement>('[data-mark-category-filter="editor"]')!.click(); await paint();
    // Under a category filter the service names the mark (#1604): no window is probed, and the step starts from the selected card.
    ui.find.mockResolvedValueOnce({ mark: { markId: 'far', blockId: 'far-block', fromGrapheme: 0 } });
    ui.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!.click(); await paint();
    expect(windowAt).not.toHaveBeenCalled(); expect(go.mock.calls).toEqual([['far-block']]);
    expect(ui.find.mock.calls[0]?.[0]).toEqual({ manuscriptId: 'manuscript', branchId: 'branch', from: { blockId: 'block', grapheme: 0, markId: 'comment' }, direction: 'next', categories: ['editor'], models: [] });
    expect(selectedCard(ui.pane)).toBe('far'); expect(document.activeElement).toBe(row(ui.pane, 'far'));
    ui.refresh(); await paint(); expect(selectedCard(ui.pane)).toBe('far');
    ui.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!.click(); await paint();
    expect(go).toHaveBeenCalledTimes(1); expect(selectedCard(ui.pane)).toBe('far');
    expect(ui.status).toHaveBeenLastCalledWith('按当前筛选，后面没有待处理的了。', 'success');
  });
  it('keeps a card brought forward under a keyword filter selected while its words are still being read (#1523)', async () => {
    const far = { ...card, markId: 'far', blockId: 'far-block', body: '公开合成跨页批注' };
    const page = { ...atPage('far-block', 80, 800), marks: [anchor(far)] };
    let ui!: ReturnType<typeof mount>;
    const go = vi.fn(async () => { ui.setPage({ ...page }); return true; });
    ui = mount(card, [], { bookPending: { read: () => ({ places: [{ blockId: 'far-block', proportion: 0.8 }], truncated: false }), windowAt: async () => page, go } });
    const paragraph = document.createElement('p'); paragraph.dataset['blockId'] = 'far-block'; ui.host.append(paragraph);
    ui.setPage({ ...atPage('block', 1, 0), marks: [anchor()] }); await paint();
    const held = deferred<EditorialMarkCardProjection>(); let farReads = 0;
    ui.get.mockImplementation(async (input: { markId: string }) => input.markId !== 'far' ? card : ++farReads === 1 ? far : held.promise);
    const search = ui.pane.querySelector<HTMLInputElement>('[data-mark-search-input]')!;
    search.value = '跨页'; (search as unknown as MiniElement).dispatchEvent({ type: 'input' }); await paint();
    ui.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!.click(); await paint();
    expect(go).toHaveBeenCalledTimes(1);
    held.resolve(far); await paint();
    expect(selectedCard(ui.pane)).toBe('far'); expect(document.activeElement).toBe(row(ui.pane, 'far'));
  });
  // Review round 1 (#1523): where a decision goes next, a walk that meets a stale result, and the selection across the jump.
  const rejectedOf = (value: EditorialMarkCardProjection): EditorialMarkCardProjection => ({ ...value, status: 'resolved',
    suggestion: { ...value.suggestion!, decision: { disposition: 'rejected' } as never } });
  const twoPages = (farMarks: EditorialMarkAnchorProjection[], places = [{ blockId: 'far-block', proportion: 0.8 }]) => {
    const far = { ...atPage('far-block', 80, 800), marks: farMarks };
    let ui!: ReturnType<typeof mount>;
    const windowAt = vi.fn(async () => far);
    const go = vi.fn(async () => { ui.setPage({ ...far }); return true; });
    return { far, windowAt, go, bookPending: { read: () => ({ places, truncated: false }), windowAt, go }, bind: (mounted: ReturnType<typeof mount>) => { ui = mounted; } };
  };
  it.each([false, true])('walks on across pages after a keyboard decision on the page\'s last match, from where the decided card stood with an unfocused kept reply %s (#1523)', async kept => {
    const farCard = { ...suggestion, markId: 'far', blockId: 'far-block' };
    const pages = twoPages([anchor(farCard)]);
    if (kept) markDrafts.write(windowOf(), { kind: 'reply', markId: 'kept' }, '公开合成保留回复');
    const retained = { ...card, markId: 'kept', status: 'resolved' as const };
    const ui = mount(suggestion, [farCard, retained], { bookPending: pages.bookPending }); pages.bind(ui);
    const paragraph = document.createElement('p'); paragraph.dataset['blockId'] = 'far-block'; ui.host.append(paragraph);
    ui.setPage({ ...atPage('block', 1, 0), marks: [anchor(suggestion), ...(kept ? [anchor(retained)] : [])] }); await paint(); await ui.open(); await paint();
    if (kept) expect(ui.pane.querySelector<HTMLTextAreaElement>('[data-comment-reply]')?.value).toBe('公开合成保留回复');
    const rejected = rejectedOf(suggestion);
    ui.decide.mockImplementationOnce(async () => ({ markId: 'comment', card: rejected, marks: [anchor(rejected), ...(kept ? [anchor(retained)] : [])], marksTruncated: false }));
    // Enter or Space on the card's own 拒绝: a click with no pointer behind it.
    (row(ui.pane, 'comment').querySelector('[data-mark-action="reject"]') as unknown as MiniElement).dispatchEvent({ ...{ type: 'click', bubbles: true, detail: 0, isTrusted: true } }); await paint();
    expect(pages.go.mock.calls).toEqual([['far-block']]);
    expect(selectedCard(ui.pane)).toBe('far'); expect(document.activeElement).toBe(row(ui.pane, 'far'));
  });
  it('keeps a pointer decision on the page: the card stays and 下一条待处理 is offered, and the Book\'s end is said once (#1523)', async () => {
    const farCard = { ...suggestion, markId: 'far', blockId: 'far-block' };
    const pages = twoPages([anchor(farCard)]);
    const ui = mount(suggestion, [farCard], { bookPending: pages.bookPending }); pages.bind(ui);
    const paragraph = document.createElement('p'); paragraph.dataset['blockId'] = 'far-block'; ui.host.append(paragraph);
    ui.setPage({ ...atPage('block', 1, 0), marks: [anchor(suggestion)] }); await paint(); await ui.open(); await paint();
    const rejected = rejectedOf(suggestion);
    ui.decide.mockImplementationOnce(async () => ({ markId: 'comment', card: rejected, marks: [anchor(rejected)], marksTruncated: false }));
    row(ui.pane, 'comment').querySelector<HTMLButtonElement>('[data-mark-action="reject"]')!.click(); await paint();
    const next = ui.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!;
    expect(pages.go).not.toHaveBeenCalled(); expect(selectedCard(ui.pane)).toBe('comment');
    expect(next.dataset['offered']).toBe('true'); expect(ui.status).toHaveBeenLastCalledWith('本页没有待处理的了；点「下一条待处理」到后面继续。', 'success');
    next.click(); await paint();
    expect(next.dataset['offered']).toBeUndefined(); expect(pages.go).toHaveBeenCalledTimes(1); expect(selectedCard(ui.pane)).toBe('far');
    const last = rejectedOf(farCard);
    ui.decide.mockImplementationOnce(async () => ({ markId: 'far', card: last, marks: [anchor(last)], marksTruncated: false }));
    const ends = ui.status.mock.calls.length;
    row(ui.pane, 'far').querySelector<HTMLButtonElement>('[data-mark-action="reject"]')!.click(); await paint();
    expect(ui.status.mock.calls.slice(ends).filter((call) => call[0] === '后面没有待处理的了。')).toHaveLength(1);
    expect(next.dataset['offered']).toBeUndefined(); expect(pages.go).toHaveBeenCalledTimes(1);
  });
  it('walks past a mark decided while its page loaded, and counts the card reads inside one page against the bound (#1523)', async () => {
    const gone = { ...card, markId: 'gone', blockId: 'far-block', body: '公开合成跨页批注' };
    const after = { ...card, markId: 'after', blockId: 'far-block', fromGrapheme: 4, toGrapheme: 6, body: '公开合成跨页批注' };
    const pages = twoPages([anchor(gone), anchor(after)]);
    pages.go.mockImplementation(async () => { ui.setPage({ ...pages.far, marks: [{ ...anchor(gone), status: 'resolved' }, anchor(after)] }); return true; });
    const ui = mount(card, [gone, after], { bookPending: pages.bookPending }); pages.bind(ui);
    const paragraph = document.createElement('p'); paragraph.dataset['blockId'] = 'far-block'; ui.host.append(paragraph);
    ui.setPage({ ...atPage('block', 1, 0), marks: [anchor()] }); await paint();
    const search = ui.pane.querySelector<HTMLInputElement>('[data-mark-search-input]')!;
    search.value = '跨页'; (search as unknown as MiniElement).dispatchEvent({ type: 'input' }); await paint();
    ui.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!.click(); await paint();
    expect(selectedCard(ui.pane)).toBe('after');
    const many = Array.from({ length: 70 }, (_, index) => ({ ...anchor(), markId: `many-${index}`, blockId: 'far-block', fromGrapheme: index, toGrapheme: index + 1 }));
    const crowded = twoPages(many);
    mounted?.destroy(); mounted = undefined;
    const other = mount(card, [], { bookPending: crowded.bookPending }); crowded.bind(other);
    other.setPage({ ...atPage('block', 1, 0), marks: [anchor()] }); await paint();
    const field = other.pane.querySelector<HTMLInputElement>('[data-mark-search-input]')!;
    field.value = '没有这个词'; (field as unknown as MiniElement).dispatchEvent({ type: 'input' }); await paint();
    const reads = other.get.mock.calls.length;
    other.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!.click();
    for (let turn = 0; turn < 12; turn++) await paint();
    expect(other.get.mock.calls.length - reads).toBe(60); expect(crowded.go).not.toHaveBeenCalled();
    expect(other.status).toHaveBeenLastCalledWith('按当前筛选，后面最近的 1 处待处理的位置都不匹配；没有移动。', 'success');
  });
  it('judges a keyword on the card as it is once its page arrived, and walks on when its words changed meanwhile (#1523)', async () => {
    const target = { ...card, markId: 'target', blockId: 'far-block', body: '公开合成跨页批注' };
    const later = { ...card, markId: 'later', blockId: 'far-block', fromGrapheme: 4, toGrapheme: 6, body: '公开合成跨页批注' };
    const pages = twoPages([anchor(target), anchor(later)]);
    let edited = false;
    pages.go.mockImplementation(async () => { edited = true; ui.setPage({ ...pages.far }); return true; });
    const ui = mount(card, [target, later], { bookPending: pages.bookPending }); pages.bind(ui);
    ui.get.mockImplementation(async (input: { markId: string }) => input.markId === 'target' ? (edited ? { ...target, body: '公开合成另一段批注' } : target) : input.markId === 'later' ? later : card);
    const paragraph = document.createElement('p'); paragraph.dataset['blockId'] = 'far-block'; ui.host.append(paragraph);
    ui.setPage({ ...atPage('block', 1, 0), marks: [anchor()] }); await paint();
    const search = ui.pane.querySelector<HTMLInputElement>('[data-mark-search-input]')!;
    search.value = '跨页'; (search as unknown as MiniElement).dispatchEvent({ type: 'input' }); await paint();
    ui.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!.click();
    for (let turn = 0; turn < 4; turn++) await paint();
    expect(pages.go).toHaveBeenCalledTimes(1);
    expect(selectedCard(ui.pane)).toBe('later'); expect(document.activeElement).toBe(row(ui.pane, 'later'));
  });
  it('holds the selection across the jump: neither the arrival\'s caret nor a refused load takes it (#1523)', async () => {
    vi.stubGlobal('Element', MiniElement);
    const farCard = { ...card, markId: 'far', blockId: 'far-block' };
    const pages = twoPages([anchor(farCard)]);
    const ui = mount(card, [farCard], { bookPending: pages.bookPending }); pages.bind(ui);
    const paragraph = document.createElement('p'); paragraph.dataset['blockId'] = 'far-block'; ui.host.append(paragraph);
    ui.setPage({ ...atPage('block', 1, 0), marks: [anchor()] }); await paint(); await ui.open(); await paint();
    vi.stubGlobal('document', Object.assign(Object.create(document), { getSelection: () => ({ anchorNode: ui.block }) }));
    const caretMoves = () => { ui.host.focus(); ui.setCaret(8); miniDocument.body.dispatchEvent({ type: 'selectionchange' }); };
    // The load is refused after the editor took focus and placed its caret: the card selected before stays selected.
    pages.go.mockImplementationOnce(async () => { caretMoves(); return false; });
    ui.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!.click(); await paint();
    expect(selectedCard(ui.pane)).toBe('comment');
    // The arrival's caret lands after the card was brought forward, before focus reaches it.
    ui.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!.click();
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    caretMoves(); await paint();
    expect(pages.go).toHaveBeenCalledTimes(2); expect(selectedCard(ui.pane)).toBe('far');
  });
  it('gives a compact 修改建议\'s 接受 and 拒绝 their own place beside its preview line (#1523)', async () => {
    const ui = mount(suggestion); await paint();
    const line = row(ui.pane, 'comment').querySelector<HTMLElement>('.editorial-mark-compact-line')!;
    expect(Array.from(line.children, (child) => child.className)).toEqual(['editorial-mark-compact-preview', 'editorial-mark-quick-actions']);
  });
  it('stops reading beyond the page at its bound and says so without moving (#1523)', async () => {
    const places = Array.from({ length: 30 }, (_, index) => ({ blockId: `later-${index}`, proportion: 0.1 + index / 100 }));
    const windowAt = vi.fn(async (blockId: string) => ({ ...atPage(blockId, 10 + places.findIndex((place) => place.blockId === blockId), 100), marks: [{ ...anchor(literaryCard(`m-${blockId}`, 0)), blockId }] }));
    const go = vi.fn(async () => true);
    const ui = mount(card, [], { bookPending: { read: () => ({ places, truncated: true }), windowAt, go } });
    ui.setPage({ ...atPage('block', 1, 0), marks: [anchor()] }); await paint(); await ui.open(); await paint();
    expect(ui.pane.querySelector('[data-comments-book-pending]')?.textContent).toBe('全书待处理 30+');
    // A keyword is on the card, so it keeps the probing that has its bound (#1604); a category or model filter does not probe.
    const search = ui.pane.querySelector<HTMLInputElement>('[data-mark-search-input]')!;
    search.value = '不存在的公开检索词'; (search as unknown as MiniElement).dispatchEvent({ type: 'input' }); await paint();
    ui.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!.click(); for (let n = 0; n < 4; n++) await paint();
    expect(windowAt).toHaveBeenCalledTimes(20); expect(go).not.toHaveBeenCalled(); expect(ui.find).not.toHaveBeenCalled();
    expect(ui.status).toHaveBeenLastCalledWith('按当前筛选，后面最近的 20 处待处理的位置都不匹配；没有移动。', 'success');
  });
  // A window with more marks than one answer carries (#1604): the pane says how many it shows, and reads the rest by pages.
  describe('a window with more marks than the pane has loaded (#1604)', () => {
    const marked = (index: number): EditorialMarkCardProjection => ({ ...card, markId: `m${index}`, fromGrapheme: index, toGrapheme: index + 1 });
    const cards = [0, 1, 2, 3, 4, 5, 6].map(marked);
    const pageOf = (ids: number[], shown: number, nextOrdinal: number | null, digest = 'd1', total = 5) =>
      ({ ...windowOf(), position: { startCharacter: 0, endCharacter: 10, totalCharacters: 1000 }, marks: ids.map((index) => anchor(cards[index])), marksTruncated: nextOrdinal !== null, marksPage: { shown, total, nextOrdinal, digest } }) as unknown as ManuscriptWindowProjection;
    const dense = async () => {
      const ui = mount(cards[0]!, cards.slice(1), { bookPending: { read: () => ({ places: [], truncated: false }), windowAt: async () => windowOf(), go: async () => true } }); await paint();
      ui.setPage({ marks: [anchor(cards[0]!)] }); await paint();
      ui.setPage(pageOf([0, 1, 2], 3, 3)); await paint();
      return ui;
    };
    const rowOf = (ui: ReturnType<typeof mount>) => ui.pane.querySelector<HTMLElement>('[data-marks-paging]')!;
    const cardIds = (ui: ReturnType<typeof mount>) => Array.from(ui.pane.querySelectorAll<HTMLElement>('[data-comment-card]')).map((node) => node.dataset['commentCard']);
    const press = (ui: ReturnType<typeof mount>) => ui.pane.querySelector<HTMLButtonElement>('[data-marks-more]')!.click();
    const refusal = { code: 'WINDOW_MARKS_CHANGED', message: '这一段的修改建议、批注和备注有了变化，正在重新读取。' };

    it('says how many it shows and offers 显示更多 only while the window holds more; a window carrying every mark shows nothing new', async () => {
      const whole = mount(card, [cards[1]!]); await paint();
      expect(rowOf(whole).hidden).toBe(true);
      const ui = await dense();
      expect(rowOf(ui).hidden).toBe(false); expect(rowOf(ui).querySelector('span')?.textContent).toBe('已显示 3 · 本段共 5 条');
      expect(ui.pane.querySelector('[data-marks-more]')?.textContent).toBe('显示更多');
      expect(cardIds(ui)).toEqual(['m0', 'm1', 'm2']);
    });

    it('explains an open superseded by 显示更多 and keeps the page and focus where the editor left them', async () => {
      const ui = await dense();
      const answer = deferred<EditorialMarkCardProjection>();
      ui.get.mockImplementationOnce(() => answer.promise);
      ui.setPage(pageOf([0, 1, 2], 3, 3));
      await paint();
      const row = ui.pane.querySelector<HTMLElement>('[data-comment-card="m0"]')!;
      (row as unknown as MiniElement).dispatchEvent({ type: 'keydown', key: 'Enter' });
      ui.pageAt.mockResolvedValueOnce(pageOf([3, 4], 2, null));
      press(ui); await paint();
      const focus = document.activeElement, scroll = ui.scroll.scrollTop;
      answer.resolve(cards[0]!); await paint();
      expect(ui.held()).toHaveLength(5);
      expect(ui.status).toHaveBeenCalledWith(expect.stringContaining('重新打开这条批注'), 'error');
      expect(document.activeElement).toBe(focus);
      expect(ui.scroll.scrollTop).toBe(scroll);
    });

    it.each([0, 73])('keeps the first visible paragraph fixed when earlier applied badges add %i pixels', async shift => {
      const ui = await dense();
      const previous = document.createElement('p');
      previous.dataset['blockId'] = 'above';
      previous.getBoundingClientRect = () => ({ top: -200, bottom: -50 }) as DOMRect;
      ui.host.insertBefore(previous, ui.block);
      ui.scroll.scrollTop = 128;
      const top = () => 100 + (ui.held().length === 5 ? shift : 0) - ui.scroll.scrollTop;
      ui.block.getBoundingClientRect = () => ({ top: top(), bottom: top() + 450 }) as DOMRect;
      ui.pageAt.mockResolvedValueOnce(pageOf([3, 4], 2, null));
      press(ui); await paint();
      expect(ui.held()).toHaveLength(5);
      expect(ui.scroll.scrollTop).toBe(128 + shift);
      expect(ui.block.getBoundingClientRect().top).toBe(-28);
    });

    it('reads the next page at the window start with its digest and appends it without duplicates, the count agreeing with the marks the editor holds (#1604)', async () => {
      const ui = mount(cards[0]!, cards.slice(1), { bookPending: { read: () => ({ places: [], truncated: false }), windowAt: async () => windowOf(), go: async () => true } }); await paint();
      ui.setPage({ marks: [anchor(cards[0]!)] }); await paint();
      ui.setPage(pageOf([0, 1, 2], 3, 3, 'd1', 7)); await paint();
      const ids = (list: number[]) => list.map((index) => `m${index}`);
      // The second page repeats m2: the editor must hold m2 once, and the sentence must count what it holds.
      ui.pageAt.mockResolvedValueOnce(pageOf([2, 3, 4], 3, 5, 'd1', 7));
      press(ui); await paint();
      expect(ui.pageAt.mock.calls[0]?.[0]).toEqual({ manuscriptId: 'manuscript', branchId: 'branch', target: { kind: 'window-start', blockId: 'block' }, marks: { afterOrdinal: 3, digest: 'd1' } });
      expect(ui.held()).toEqual(ids([0, 1, 2, 3, 4]));
      expect(rowOf(ui).hidden).toBe(false); expect(rowOf(ui).querySelector('span')?.textContent).toBe('已显示 5 · 本段共 7 条');
      expect(cardIds(ui)).toEqual(ids([0, 1, 2, 3, 4]));
      ui.pageAt.mockResolvedValueOnce(pageOf([4, 5, 6], 3, null, 'd1', 7));
      press(ui); await paint();
      expect(ui.pageAt.mock.calls[1]?.[0]).toMatchObject({ marks: { afterOrdinal: 5, digest: 'd1' } });
      expect(ui.held()).toEqual(ids([0, 1, 2, 3, 4, 5, 6])); expect(cardIds(ui)).toEqual(ids([0, 1, 2, 3, 4, 5, 6])); expect(rowOf(ui).hidden).toBe(true);
    });

    it('keeps the loaded pages after a decision, reading them again behind the answer\'s first page (#1604)', async () => {
      const ui = await dense();
      ui.pageAt.mockResolvedValueOnce(pageOf([2, 3, 4], 3, null)); press(ui); await paint();
      const handled = { ...cards[0]!, status: 'resolved' as const };
      ui.update.mockResolvedValueOnce({ markId: 'm0', card: handled, marks: [anchor(handled), anchor(cards[1]), anchor(cards[2])], marksTruncated: true, marksPage: { shown: 3, total: 5, nextOrdinal: 3, digest: 'd2' } } as never);
      // While the pages are read back the sentence does not come back for a moment: the pane's header would move under the editor's hand.
      const rowDuring: boolean[] = [];
      ui.pageAt.mockImplementationOnce(async () => { rowDuring.push(rowOf(ui).hidden === true); return pageOf([3, 4], 2, null, 'd2'); });
      ui.pane.querySelector<HTMLButtonElement>('[data-comment-card="m0"] [data-mark-action="resolve"]')!.click(); await paint();
      expect(rowDuring).toEqual([true]);
      expect(ui.pageAt.mock.calls[1]?.[0]).toMatchObject({ marks: { afterOrdinal: 3, digest: 'd2' } });
      expect(cardIds(ui)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']); expect(rowOf(ui).hidden).toBe(true);
    });

    it('restores the loaded pages from the latest answer if an Apply replaces the first page again mid-read', async () => {
      const ui = await dense();
      ui.pageAt.mockResolvedValueOnce(pageOf([3, 4], 2, null));
      press(ui); await paint();
      expect(ui.held()).toHaveLength(5);

      const earlier = deferred<ManuscriptWindowProjection>();
      ui.pageAt.mockReturnValueOnce(earlier.promise).mockResolvedValueOnce(pageOf([3, 5], 2, null, 'd3'));
      ui.setPage(pageOf([0, 1, 2], 3, 3, 'd2'));
      expect(ui.pageAt).toHaveBeenCalledTimes(2);
      ui.setPage(pageOf([0, 1, 2], 3, 3, 'd3'));
      earlier.resolve(pageOf([3, 4], 2, null, 'd2'));
      await paint();
      expect(ui.held()).toEqual(['m0', 'm1', 'm2', 'm3', 'm5']);
      expect(ui.pageAt).toHaveBeenCalledTimes(3);
      expect(ui.pageAt.mock.calls[2]?.[0]).toMatchObject({ marks: { afterOrdinal: 3, digest: 'd3' } });
      expect(rowOf(ui).hidden).toBe(true);
    });

    it('drops the old page count if the reader leaves and comes back before a restore finishes', async () => {
      const ui = await dense();
      ui.pageAt.mockResolvedValueOnce(pageOf([3, 4], 2, null));
      press(ui); await paint();
      const earlier = deferred<ManuscriptWindowProjection>();
      ui.pageAt.mockReturnValueOnce(earlier.promise);
      ui.setPage(pageOf([0, 1, 2], 3, 3, 'd2'));
      ui.setPage({ blocks: [{ ...windowOf().blocks[0]!, blockId: 'elsewhere' }] });
      ui.setPage(pageOf([0, 1, 2], 3, 3, 'd3'));
      earlier.resolve(pageOf([3, 4], 2, null, 'd2'));
      await paint();
      expect(ui.held()).toEqual(['m0', 'm1', 'm2']);
      expect(ui.pageAt).toHaveBeenCalledTimes(2);
      expect(rowOf(ui).hidden).toBe(false);
    });

    it('reads again from the first page once when the digest is refused, then stops and says so, keeping what is shown', async () => {
      const ui = await dense();
      ui.pageAt.mockRejectedValueOnce(refusal).mockResolvedValueOnce(pageOf([0, 1, 2], 3, 3, 'd2')).mockResolvedValueOnce(pageOf([3, 4], 2, null, 'd2'));
      press(ui); await paint();
      expect(ui.pageAt.mock.calls.map((call) => (call[0] as { marks?: unknown }).marks)).toEqual([{ afterOrdinal: 3, digest: 'd1' }, undefined, { afterOrdinal: 3, digest: 'd2' }]);
      expect(cardIds(ui)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']);
      const stuck = await dense();
      stuck.pageAt.mockRejectedValue(refusal);
      press(stuck); await paint();
      expect(cardIds(stuck)).toEqual(['m0', 'm1', 'm2']); expect(rowOf(stuck).hidden).toBe(false);
      expect(rowOf(stuck).querySelector('[role="alert"]')?.hasAttribute('hidden')).toBe(false);
      expect(stuck.pane.querySelector<HTMLButtonElement>('[data-marks-more]')!.getAttribute('aria-disabled')).toBe('false');
    });

    // 下一条 / 上一条待处理 with no filter in a window that holds marks the pane has not loaded (#1604): the service names the mark.
    it('steps forward to the nearest unloaded mark with no filter, from a caret after the loaded prefix', async () => {
      const ui = await dense();
      ui.pageAt.mockResolvedValue(pageOf([3, 4], 2, null));
      ui.setCaret(4);
      ui.find.mockResolvedValueOnce({ mark: { markId: 'm4', blockId: 'block', fromGrapheme: 4 } });
      ui.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!.click(); await paint();
      expect(ui.find.mock.calls[0]?.[0]).toEqual({ manuscriptId: 'manuscript', branchId: 'branch', from: { blockId: 'block', grapheme: 4, markId: null }, direction: 'next', categories: [], models: [] });
      expect(selectedCard(ui.pane)).toBe('m4'); expect(ui.held()).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']);
    });

    it('steps back to the nearest unloaded mark from the end, not to an earlier loaded one', async () => {
      const again = await dense();
      again.pageAt.mockResolvedValue(pageOf([3, 4], 2, null));
      again.setCaret(100);
      again.find.mockResolvedValueOnce({ mark: { markId: 'm4', blockId: 'block', fromGrapheme: 4 } });
      again.pane.querySelector<HTMLButtonElement>('[data-pending-step="previous"]')!.click(); await paint();
      expect(again.find.mock.calls[0]?.[0]).toMatchObject({ direction: 'previous', from: { blockId: 'block', grapheme: 100, markId: null }, categories: [], models: [] });
      expect(selectedCard(again.pane)).toBe('m4');
    });

    it('reads nothing more for a step in a window that holds all its marks', async () => {
      const ui = mount(card, [cards[1]!, cards[2]!], { bookPending: { read: () => ({ places: [], truncated: false }), windowAt: async () => windowOf(), go: async () => true } }); await paint();
      ui.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!.click(); await paint();
      expect(ui.find).not.toHaveBeenCalled(); expect(ui.pageAt).not.toHaveBeenCalled();
    });

    // A decision in a dense stretch (#1604): three pages of two. The answer brings only the first page and the others are read back. The
    // slice must not change what a decision does: after each action the selected card and the focused element are exactly what the same
    // action gives in an ordinary window that holds all six marks (accept and reject move on to the next pending card, as a pointer
    // decision does today; editing and replying stay on the card), and the pages and the card list are whole again.
    describe('a decision on a page of a three-page window, against the same decision in an ordinary window', () => {
      const suggested = (index: number): EditorialMarkCardProjection => ({ ...suggestion, markId: `m${index}`, fromGrapheme: index, toGrapheme: index + 1 });
      const decidedAs = (value: EditorialMarkCardProjection, how: 'rejected' | 'applied' | 'replied'): EditorialMarkCardProjection =>
        how === 'rejected' ? { ...value, status: 'resolved', suggestion: { ...value.suggestion!, decision: { disposition: 'rejected' } as never } }
          : how === 'applied' ? { ...value, status: 'applied' } : { ...value, replies: [{ replyId: 'reply', body: '一条回复', createdAt: card.createdAt }] };
      /** What the service holds now, for the pages read back: the decided mark as the command left it. */
      const latest = new Map<string, EditorialMarkCardProjection>();
      let paged = true;
      const after = (input: Record<string, unknown>): number => (input['marks'] as { afterOrdinal: number }).afterOrdinal;
      const focusOf = () => {
        const active = document.activeElement as unknown as { dataset?: Record<string, string>; tagName?: string; closest?: (selector: string) => { dataset: Record<string, string> } | null } | null;
        return { card: active?.closest?.('[data-comment-card]')?.dataset['commentCard'] ?? null, control: active?.dataset?.['markAction'] ?? active?.tagName ?? null };
      };
      const run = async (dense: boolean, action: (ui: ReturnType<typeof mount>, list: EditorialMarkCardProjection[]) => Promise<void>, kinds?: (index: number) => EditorialMarkCardProjection) => {
        paged = dense; latest.clear();
        const list = [0, 1, 2, 3, 4, 5].map(kinds ?? suggested);
        const ui = mount(list[0]!, list.slice(1), { bookPending: { read: () => ({ places: [], truncated: false }), windowAt: async () => windowOf(), go: async () => true } }); await paint();
        ui.setPage({ position: { startCharacter: 0, endCharacter: 10, totalCharacters: 1000 } } as never);
        const served = (start: number, digest: string) => ({ ...pageOf([start, start + 1], 2, start + 2 < 6 ? start + 2 : null, digest, 6), marks: [start, start + 1].map((index) => anchor(latest.get(list[index]!.markId) ?? list[index]!)) });
        if (dense) {
          ui.setPage({ marks: [anchor(list[0]!)] }); await paint();
          ui.setPage(served(0, 'd1')); await paint();
          ui.pageAt.mockImplementation(async (input) => served(after(input), 'd1'));
          press(ui); await paint(); press(ui); await paint();
          expect(rowOf(ui).hidden).toBe(true);
          ui.pageAt.mockClear();
          ui.pageAt.mockImplementation(async (input) => served(after(input), 'd2'));
        }
        expect(ui.held()).toEqual(['m0', 'm1', 'm2', 'm3', 'm4', 'm5']);
        await action(ui, list); await paint(); await paint();
        return ui;
      };
      /** What the command's answer carries: the whole window in an ordinary one, its first page in a paged one. */
      const answer = (list: EditorialMarkCardProjection[], decided: EditorialMarkCardProjection) => {
        latest.set(decided.markId, decided);
        const now = (index: number) => anchor(latest.get(list[index]!.markId) ?? list[index]!);
        return paged
          ? { markId: decided.markId, card: decided, marks: [now(0), now(1)], marksTruncated: true, marksPage: { shown: 2, total: 6, nextOrdinal: 2, digest: 'd2' } }
          : { markId: decided.markId, card: decided, marks: [0, 1, 2, 3, 4, 5].map(now), marksTruncated: false };
      };
      const both = async (action: (ui: ReturnType<typeof mount>, list: EditorialMarkCardProjection[]) => Promise<void>, kinds?: (index: number) => EditorialMarkCardProjection) => {
        const dense = await run(true, action, kinds);
        const seen = { selected: selectedCard(dense.pane), focus: focusOf(), held: dense.held(), cards: cardIds(dense), row: rowOf(dense).hidden, reads: dense.pageAt.mock.calls.map((call) => call[0]['marks']), dense };
        mounted?.destroy(); mounted = undefined;
        const ordinary = await run(false, action, kinds);
        const base = { selected: selectedCard(ordinary.pane), focus: focusOf(), cards: cardIds(ordinary) };
        // The pages are whole again, read back in order with the answer's digest, and the list is the ordinary window's.
        expect(seen.held).toEqual(['m0', 'm1', 'm2', 'm3', 'm4', 'm5']); expect(seen.row).toBe(true);
        expect(seen.reads).toEqual([{ afterOrdinal: 2, digest: 'd2' }, { afterOrdinal: 4, digest: 'd2' }]);
        expect(seen.cards).toEqual(base.cards);
        // Selection and focus are the ordinary window's, whatever that is.
        expect(seen.selected).not.toBeNull();
        expect({ selected: seen.selected, focus: seen.focus }).toEqual({ selected: base.selected, focus: base.focus });
        return { seen, base, ordinary };
      };

      it('rejecting a mark of the first page', async () => {
        const { seen } = await both(async (mounted, list) => {
          mounted.decide.mockResolvedValueOnce(answer(list, decidedAs(list[0]!, 'rejected')) as never);
          row(mounted.pane, 'm0').click(); await paint();
          row(mounted.pane, 'm0').querySelector<HTMLButtonElement>('[data-mark-action="reject"]')!.click();
        });
        expect(seen.dense.decide.mock.calls[0]?.[0]).toMatchObject({ markId: 'm0', disposition: 'rejected' });
      });

      it('accepting a mark of the third page', async () => {
        const { seen } = await both(async (mounted, list) => {
          mounted.apply.mockImplementationOnce(async () => ({ ...answer(list, decidedAs(list[4]!, 'applied')), window: windowOf(), application: {} }) as never);
          row(mounted.pane, 'm4').click(); await paint();
          row(mounted.pane, 'm4').querySelector<HTMLButtonElement>('[data-mark-action="accept-and-apply"]')!.click();
        });
        expect(seen.dense.apply.mock.calls[0]?.[0]).toMatchObject({ markId: 'm4', interaction: 'accept-and-apply' });
      });

      it('accepting the last mark of the third page, where there is no next pending card', async () => {
        const remove = MiniElement.prototype.remove;
        vi.spyOn(MiniElement.prototype, 'remove').mockImplementation(function (this: MiniElement) {
          const owned = this.contains(miniDocument.activeElement); remove.call(this);
          if (owned) miniDocument.activeElement = miniDocument.body;
        });
        vi.spyOn(MiniElement.prototype, 'focus').mockImplementation(function (this: MiniElement) {
          if (!this.disabled) miniDocument.activeElement = this;
        });
        const { seen } = await both(async (mounted, list) => {
          const application = { effectId: 'effect', kind: 'apply' as const, interaction: 'accept-and-apply' as const,
            approvalId: 'approval', dispatchId: 'dispatch', receiptId: 'receipt', changeCount: 1, payloadDigest: 'a'.repeat(64), receiptDigest: 'b'.repeat(64),
            before: { revisionId: 'revision', journalSequence: 0, workingDigest: 'c'.repeat(64) }, after: { revisionId: 'revision', journalSequence: 1, workingDigest: 'd'.repeat(64) },
            committedAt: card.createdAt, reversesEffectId: null, reversedByEffectId: null };
          const applied = { ...decidedAs(list[5]!, 'applied'), suggestion: { ...list[5]!.suggestion!, application } };
          mounted.apply.mockImplementationOnce(async () => ({ ...answer(list, applied), window: windowOf(), application }) as never);
          row(mounted.pane, 'm5').click(); await paint();
          const accept = row(mounted.pane, 'm5').querySelector<HTMLButtonElement>('[data-mark-action="accept-and-apply"]')!;
          accept.focus(); accept.click();
        });
        expect(seen.dense.apply.mock.calls[0]?.[0]).toMatchObject({ markId: 'm5', interaction: 'accept-and-apply' });
        // A real application removes the decided action; both window kinds retain focus on its card.
        expect(seen.selected).toBe('m5'); expect(seen.focus.card).toBe('m5');
      });

      it('accepting an edited suggestion on the first page', async () => {
        const { seen } = await both(async (mounted, list) => {
          mounted.apply.mockImplementationOnce(async () => ({ ...answer(list, decidedAs(list[1]!, 'applied')), window: windowOf(), application: {} }) as never);
          row(mounted.pane, 'm1').click(); await paint();
          row(mounted.pane, 'm1').querySelector<HTMLButtonElement>('[data-mark-action="accept-with-edit"]')!.click(); await paint();
          const form = document.querySelector('[data-mark-form="accept-with-edit"]')!;
          form.querySelector<HTMLTextAreaElement>('[data-mark-field="proposedText"]')!.value = '改过的字';
          (form as unknown as MiniElement).dispatchEvent({ type: 'submit' });
        });
        expect(seen.dense.apply.mock.calls[0]?.[0]).toMatchObject({ markId: 'm1', interaction: 'accept-edited-and-apply', editedText: '改过的字' });
      });

      it('replying on the third page', async () => {
        const { seen } = await both(async (mounted, list) => {
          mounted.update.mockResolvedValueOnce(answer(list, decidedAs(list[4]!, 'replied')) as never);
          row(mounted.pane, 'm4').click(); await paint();
          row(mounted.pane, 'm4').querySelector<HTMLButtonElement>('[data-mark-action="reply"]')!.click();
          row(mounted.pane, 'm4').querySelector<HTMLTextAreaElement>('[data-comment-reply]')!.value = '一条回复';
          (row(mounted.pane, 'm4').querySelector('form') as unknown as MiniElement).dispatchEvent({ type: 'submit' });
        }, (index) => (index === 4 ? marked(4) : suggested(index)));
        expect(seen.dense.update.mock.calls[0]?.[0]).toMatchObject({ markId: 'm4', action: 'reply', body: '一条回复' });
      });
    });

    it('does not select a mark the editor was taken to find once the editor is in another window that already holds it', async () => {
      const ui = await dense();
      const page = deferred<unknown>();
      ui.pageAt.mockImplementation(() => page.promise);
      ui.find.mockResolvedValueOnce({ mark: { markId: 'm4', blockId: 'block', fromGrapheme: 4 } });
      ui.pane.querySelector<HTMLButtonElement>('[data-mark-category-filter="editor"]')!.click(); await paint();
      ui.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!.click(); await paint();
      expect(ui.pageAt).toHaveBeenCalledTimes(1);
      // Another window, which starts at another block and already holds m4, replaces this one while the page is on its way.
      ui.setPage({ blocks: [{ ...windowOf().blocks[0]!, blockId: 'elsewhere', position: 9 }], marks: [0, 1, 2, 3, 4].map((index) => anchor(cards[index]!)) }); await paint();
      page.resolve(pageOf([3, 4], 2, null)); await paint(); await paint();
      expect(selectedCard(ui.pane)).toBeUndefined(); expect(ui.pageAt).toHaveBeenCalledTimes(1);
      // The step is over without a word: the editor is somewhere else, not failing to find a mark.
      expect(ui.status).not.toHaveBeenCalledWith('没能读取其他位置的待处理批注；没有移动。', 'error');
    });

    it('does not select the mark either when the editor left the window and came back to one that already holds it before the answer arrived', async () => {
      const ui = await dense();
      const page = deferred<unknown>();
      ui.pageAt.mockImplementation(() => page.promise);
      ui.find.mockResolvedValueOnce({ mark: { markId: 'm4', blockId: 'block', fromGrapheme: 4 } });
      ui.pane.querySelector<HTMLButtonElement>('[data-mark-category-filter="editor"]')!.click(); await paint();
      ui.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!.click(); await paint();
      expect(ui.pageAt).toHaveBeenCalledTimes(1);
      ui.setPage({ blocks: [{ ...windowOf().blocks[0]!, blockId: 'elsewhere', position: 9 }], marks: [] }); await paint();
      ui.setPage({ blocks: windowOf().blocks, marks: [0, 1, 2, 3, 4].map((index) => anchor(cards[index]!)), marksPage: { shown: 5, total: 5, nextOrdinal: null, digest: 'd1' } }); await paint();
      page.resolve(pageOf([3, 4], 2, null)); await paint(); await paint();
      expect(selectedCard(ui.pane)).toBeUndefined(); expect(ui.pageAt).toHaveBeenCalledTimes(1);
      expect(ui.status).not.toHaveBeenCalledWith('没能读取其他位置的待处理批注；没有移动。', 'error');
    });

    it('goes straight to a filtered match beyond the pages it holds, reading pages until the mark is held and its card works (#1604)', async () => {
      const ui = await dense();
      ui.find.mockResolvedValueOnce({ mark: { markId: 'm4', blockId: 'block', fromGrapheme: 4 } });
      ui.pageAt.mockResolvedValueOnce(pageOf([3, 4], 2, null));
      ui.pane.querySelector<HTMLButtonElement>('[data-mark-category-filter="editor"]')!.click(); await paint();
      ui.pane.querySelector<HTMLButtonElement>('[data-pending-step="next"]')!.click(); await paint();
      expect(ui.find).toHaveBeenCalledTimes(1);
      expect(ui.pageAt).toHaveBeenCalledTimes(1);
      expect(selectedCard(ui.pane)).toBe('m4');
      ui.update.mockResolvedValueOnce({ markId: 'm4', card: { ...cards[4]!, status: 'resolved' as const }, marks: [], marksTruncated: false });
      row(ui.pane, 'm4').querySelector<HTMLButtonElement>('[data-mark-action="resolve"]')!.click(); await paint();
      expect(ui.update.mock.calls.at(-1)?.[0]).toMatchObject({ markId: 'm4', action: 'set-status', status: 'resolved' });
    });
  });
  it.each(['replace-current', 'revise'] as const)('sends only the creation ID of the new %s card for undo (#1973)', async kind => {
    const ui = mount(suggestion);
    if (kind === 'replace-current') {
      await mounted!.recordAndApplyEditorRevision({ blockId: 'block', blockDigest: 'digest', fromGrapheme: 0, toGrapheme: 2, text: '合成' }, '新词');
    } else {
      ui.setRange('range');
      expect(mounted!.quickRevise()).toBe(true);
      await paint();
      const form = ui.scroll.querySelector<HTMLFormElement>('[data-mark-composer] form')!;
      form.querySelector<HTMLTextAreaElement>('[data-mark-field="proposedText"]')!.value = '新词';
      (form as unknown as MiniElement).dispatchEvent({ type: 'submit' });
      await paint();
    }
    expect(ui.create).toHaveBeenCalledOnce();
    const clientMarkId = ui.create.mock.calls[0]![0]['clientMarkId'];
    expect(clientMarkId).toEqual(expect.any(String));
    expect(ui.apply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      markId: 'new', editorRevision: { kind, clientMarkIds: [clientMarkId] },
    }));
  });
  it('decides a focused card with A and R through its own buttons, never from a field or while composing, then focuses the next (#1523)', async () => {
    const second = { ...suggestion, markId: 'second', fromGrapheme: 3, toGrapheme: 5 }, third = { ...suggestion, markId: 'third', fromGrapheme: 6, toGrapheme: 8 };
    const ui = mount(suggestion, [second, third]); await paint();
    const decided: Record<string, EditorialMarkCardProjection> = {
      comment: { ...suggestion, status: 'applied' }, second: { ...second, status: 'resolved', suggestion: { ...second.suggestion!, decision: { disposition: 'rejected' } as never } },
    };
    const done = new Set<string>();
    const answer = (markId: string) => {
      done.add(markId);
      const marks = [suggestion, second, third].map((value) => anchor(done.has(value.markId) ? decided[value.markId]! : value));
      return { markId, card: decided[markId]!, marks, marksTruncated: false };
    };
    ui.apply.mockImplementationOnce(async () => ({ ...answer('comment'), window: windowOf(), application: {} }));
    ui.decide.mockImplementationOnce(async () => answer('second'));
    const press = (node: HTMLElement, key: string, more: Record<string, unknown> = {}) =>
      (node as unknown as MiniElement).dispatchEvent({ type: 'keydown', key, bubbles: true, ...more });
    const first = row(ui.pane, 'comment'); first.focus(); (first as unknown as MiniElement).dispatchEvent({ type: 'focusin', bubbles: true }); await paint();
    press(first, 'a', { isComposing: true }); press(first, 'a', { keyCode: 229 }); press(first, 'a', { ctrlKey: true }); await paint();
    expect(ui.apply).not.toHaveBeenCalled();
    press(first, 'a'); await paint();
    expect(ui.apply).toHaveBeenCalledTimes(1); expect(ui.apply.mock.calls[0]?.[0]).toMatchObject({ markId: 'comment', interaction: 'accept-and-apply' });
    expect(ui.apply.mock.calls[0]?.[0]).not.toHaveProperty('editorRevision');
    expect(selectedCard(ui.pane)).toBe('second'); expect(document.activeElement).toBe(row(ui.pane, 'second'));
    press(row(ui.pane, 'second'), 'a', { repeat: true }); press(row(ui.pane, 'second'), 'r', { repeat: true }); await paint();
    expect(ui.apply).toHaveBeenCalledTimes(1); expect(ui.decide).not.toHaveBeenCalled();
    press(row(ui.pane, 'second'), 'r'); await paint();
    expect(ui.decide.mock.calls[0]?.[0]).toMatchObject({ markId: 'second', disposition: 'rejected' });
    expect(selectedCard(ui.pane)).toBe('third');
    const field = document.createElement('textarea'); row(ui.pane, 'third').append(field);
    press(field, 'r', { target: field }); await paint(); expect(ui.decide).toHaveBeenCalledTimes(1);
  });
  it('offers 接受 and 拒绝 on a compact 修改建议 for one click each, and none on an annotation (#1523)', async () => {
    const ui = mount(suggestion, [{ ...card, markId: 'note', fromGrapheme: 4, toGrapheme: 6 }]); await paint();
    const compact = row(ui.pane, 'comment');
    expect(compact.dataset['expanded']).toBe('false');
    expect(Array.from(compact.querySelectorAll('[data-mark-quick]'), (button) => button.textContent)).toEqual(['接受', '拒绝']);
    expect(row(ui.pane, 'note').querySelector('[data-mark-quick]')).toBeNull();
    compact.querySelector<HTMLButtonElement>('[data-mark-quick="reject"]')!.click(); await paint();
    expect(ui.decide).toHaveBeenCalledTimes(1); expect(ui.decide.mock.calls[0]?.[0]).toMatchObject({ markId: 'comment', disposition: 'rejected' });
  });
  it('opens the toolbar 让 AI 修改… on 仅修改所选部分 with words selected and names that scope on the button (#1523)', async () => {
    const entry = document.createElement('button'); entry.textContent = '让 AI 修改…';
    const scopedHost = { api: { getModelServiceSettings: async () => { throw new Error('settings unavailable'); }, inspectAiEditLocks: vi.fn() }, preferences: async () => ({}) };
    const ui = mount(card, [], { scopedAiEdit: { host: scopedHost, sectionOf: () => 'heading', entry } });
    await paint(); ui.setRange('range');
    vi.stubGlobal('document', Object.assign(Object.create(document), { getSelection: () => ({ anchorNode: ui.block }) }));
    miniDocument.body.dispatchEvent({ type: 'selectionchange' });
    expect(entry.textContent).toBe('让 AI 修改所选…'); expect(entry.title).toBe('仅修改所选部分');
    mounted!.composeScopedAiEdit(); await paint();
    const scopes = ui.scroll.querySelectorAll<HTMLInputElement>('[data-scoped-ai-edit-scope]');
    expect(Array.from(scopes, (radio) => [radio.dataset['scopedAiEditScope'], radio.checked])).toEqual([['selected', true], ['section', false], ['document', false]]);
    expect(ui.scroll.querySelector('[data-scoped-ai-edit="polish"]')?.textContent).toBe('润色文字');
    ui.setRange('none'); miniDocument.body.dispatchEvent({ type: 'selectionchange' });
    expect(entry.textContent).toBe('让 AI 修改本节…'); expect(entry.title).toBe('本节未锁定的段落');
  });

});


it('clips the connector to exposed words and omits wholly covered words (#1470)', () => {
  const words = { left: 540, right: 574, top: 100, height: 24 };
  const pane = { left: 566, right: 900, top: 0, bottom: 681 };
  expect(editorialCommentStart(words)).toEqual({ x: 574, y: 123.5 });
  expect(editorialCommentStart(words, pane)).toEqual({ x: 565, y: 123.5 });
  expect(editorialCommentStart({ ...words, left: 566 }, pane)).toBeUndefined();
  expect(editorialCommentStart(words, { ...pane, left: 574 })).toEqual({ x: 574, y: 123.5 });
  expect(editorialCommentStart(words, { ...pane, bottom: 100 })).toEqual({ x: 574, y: 123.5 });
  expect(editorialCommentStart(words, { ...pane, left: 539, right: 560 })).toEqual({ x: 574, y: 123.5 });
  expect(editorialCommentStart({ ...words, left: 565.5 }, pane)?.x).toBe(565.75);
});


it('continues into later exposed fragments and ignores zero-width words (#1470)', () => {
  const pane = { left: 566, right: 900, top: 0, bottom: 681 };
  const covered = { left: 600, right: 700, top: 100, height: 24 };
  const exposed = { left: 300, right: 450, top: 128, height: 24 };
  expect(editorialCommentStartFromFragments([covered, exposed], pane)).toEqual({ x: 450, y: 151.5 });
  expect(editorialCommentStartFromFragments([covered, exposed, { ...exposed, top: 156 }], pane)).toEqual({ x: 450, y: 151.5 });
  expect(editorialCommentStartFromFragments([covered, { ...covered, top: 128 }], pane)).toBeUndefined();
  expect(editorialCommentStartFromFragments([], pane)).toBeUndefined();
  expect(editorialCommentStart({ ...exposed, right: exposed.left }, pane)).toBeUndefined();
  expect(editorialCommentStart({ ...exposed, height: 0 }, pane)).toBeUndefined();
  expect(editorialCommentStartFromFragments([{ ...exposed, right: exposed.left }, exposed], pane)).toEqual({ x: 450, y: 151.5 });
});
