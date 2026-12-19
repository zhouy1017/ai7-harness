import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installMiniDom, miniDocument, MiniElement } from '../support/mini-dom.js';
import { mountTaskOverview } from '../../src/renderer/tasks-overview.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { composeTaskOverview } from '../../src/service/task-overview.js';
import type { GlobalAttentionItemProjection, RendererApi } from '../../src/shared/protocol.js';

const remembered = vi.hoisted(() => ({ taskBooks: [] as string[] }));
vi.mock('../../src/renderer/action-defaults.js', () => ({
  readActionDefaults: async () => ({ taskBooks: remembered.taskBooks, taskProcedure: 'baseline-analysis' }),
  rememberActionDefaults: async () => undefined,
}));

const BOOKS = ['甲', '乙', '丙'].map((title, index) => ({ bookId: `book-${index}`, title }));
const running = (id: string, book = BOOKS[0]!): GlobalAttentionItemProjection => ({
  itemId: id, group: 'active', state: 'analysis-running', blocked: false, at: new Date().toISOString(), book: { bookId: book.bookId, title: book.title },
  object: { kind: 'analysis', mode: 'first-baseline' }, facts: { progress: null, categories: [], revisionOrdinal: null }, nextStep: 'view-run',
  target: { kind: 'analysis', bookId: book.bookId, taskIntentId: id }, technical: [{ key: 'run-record', label: '运行', value: id }] });

let uninstall = (): void => undefined;
let surface: { destroy(): void; showStart(): void } | null = null;
// The mini DOM has no select options: a stand-in is enough for the lists these tests read.
const miniSelect = MiniElement.prototype as unknown as { add?: (option: MiniElement) => void };
beforeEach(() => {
  uninstall = installMiniDom(); setTechnicalLayerVisible(false); remembered.taskBooks = [];
  miniSelect.add = function add(this: MiniElement, option: MiniElement) { this.append(option as never); };
  vi.stubGlobal('Option', class { constructor(text: string, value: string) { const option = document.createElement('option'); option.textContent = text; option.value = value; return option as never; } });
  vi.stubGlobal('HTMLSelectElement', class {});
});
afterEach(() => { surface?.destroy(); surface = null; delete miniSelect.add; vi.unstubAllGlobals(); uninstall(); });

async function mount(items: GlobalAttentionItemProjection[], books = BOOKS, saved: Record<string, string> = {}, quickStarts: import('../../src/shared/protocol.js').TaskOverviewProjection['quickStarts'] = []) {
  vi.stubGlobal('window', { setInterval: () => 0, clearInterval: () => undefined, setTimeout: () => 0, clearTimeout: () => undefined });
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ type: 'all', time: 'all', ...saved }), setItem: () => undefined });
  const projection = { ...composeTaskOverview({ groups: items.length === 0 ? [] : [{ key: 'active', items, total: items.length }], actionableCount: 0, running: items.length > 0, processing: { state: 'local' } }, 2, () => null), books };
  const root = document.createElement('section'); miniDocument.body.append(root as never);
  surface = mountTaskOverview({ root, api: { inspectTaskOverview: async () => ({ ...projection, quickStarts }), startQuickTasks: vi.fn(async () => ({ results: [] })) } as unknown as RendererApi,
    setStatus: vi.fn(), openTarget: vi.fn(), openBook: vi.fn(), openResult: vi.fn() });
  await new Promise((resolve) => setTimeout(resolve, 0));
  return root as unknown as MiniElement;
}
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const ticked = (root: MiniElement): string[] => root.querySelectorAll('.task-overview-sheet input').filter((input) => input.checked).map((input) => input.value);

describe('发起任务 sheet', () => {
  it('shows the selected book’s rule beside quick start and blocks a book without it (#1963)', async () => {
    const summary = '模型甲 · 全书 · 预计阅读 2 个范围 × 1 项';
    const root = await mount([], BOOKS, { book: 'book-1' }, [{ bookId: 'book-1', procedureId: 'rule:review:style', label: '格式', summary, ruleVersionId: 'v1' }]);
    root.querySelector('[data-task-overview-start]')!.click(); await settled();
    const type = root.querySelector('[aria-label="工序"]')!;
    type.value = 'rule:review:style'; type.dispatchEvent({ type: 'change' });
    const start = root.querySelector('[data-task-overview-enqueue]')!;
    expect(start.textContent).toContain('快速开始');
    expect(root.textContent).toContain(summary);
    const other = root.querySelectorAll('.task-overview-sheet input')[0]!;
    other.checked = true; other.dispatchEvent({ type: 'change', bubbles: true });
    expect(start.disabled).toBe(true);
  });
  it('opens with no Book ticked on a page that has none, and counts what is ticked', async () => {
    const root = await mount([]);
    root.querySelector('[data-task-overview-start]')!.click(); await settled();
    expect(root.querySelector('.task-overview-sheet')!.open).toBe(true);
    expect(ticked(root)).toEqual([]);
    expect(root.querySelector('[data-task-overview-enqueue]')!.textContent).toBe('加入队列（0 本）');
    const first = root.querySelectorAll('.task-overview-sheet input')[0]!;
    first.checked = true; first.dispatchEvent({ type: 'change', bubbles: true });
    expect(root.querySelector('[data-task-overview-enqueue]')!.textContent).toBe('加入队列（1 本）');
  });

  it('opens with the Book the page is filtered to, else the Book last used, and only that one', async () => {
    const filtered = await mount([], BOOKS, { book: 'book-1' });
    filtered.querySelector('[data-task-overview-start]')!.click(); await settled();
    expect(ticked(filtered)).toEqual(['book-1']);
    expect(filtered.querySelector('[data-task-overview-enqueue]')!.textContent).toBe('加入队列（1 本）');
    surface?.destroy(); remembered.taskBooks = ['book-2', 'book-0'];
    const last = await mount([], BOOKS, { book: 'all' });
    last.querySelector('[data-task-overview-start]')!.click(); await settled();
    expect(ticked(last)).toEqual(['book-0']);
  });

  it('moves focus in on opening and back to the button on closing', async () => {
    const root = await mount([]);
    const start = root.querySelector('[data-task-overview-start]')!;
    start.focus(); start.click(); await settled(); await settled();
    const sheet = root.querySelector('.task-overview-sheet')!;
    expect(sheet.contains(miniDocument.activeElement as never)).toBe(true);
    sheet.close(); expect(miniDocument.activeElement).toBe(start);
  });
});

describe('任务 page', () => {
  it('says how the queue is kept only while the page holds tasks', async () => {
    const busy = await mount([running('a')]);
    const note = (root: MiniElement) => root.querySelectorAll('.field-note').find((node) => node.textContent === '队列顺序保存在本次使用中；重新启动后按发起顺序排列。')!;
    expect(note(busy).hidden).toBe(false);
    surface?.destroy();
    const empty = await mount([]);
    expect(note(empty).hidden).toBe(true);
  });

  it('opened from the palette, hands focus back to 发起任务 ▾ when it closes', async () => {
    const root = await mount([]);
    const start = root.querySelector('[data-task-overview-start]')!;
    miniDocument.body.append(document.createElement('input') as never);
    (miniDocument.body.querySelector('input') as MiniElement).focus();
    surface!.showStart(); await settled(); await settled();
    const sheet = root.querySelector('.task-overview-sheet')!;
    expect(sheet.open).toBe(true);
    sheet.close();
    expect(miniDocument.activeElement).toBe(start);
  });

  it('is one sentence when there is no task, and draws only the groups that hold one', async () => {
    const empty = await mount([]);
    expect(empty.querySelectorAll('.task-overview-group')).toHaveLength(0);
    expect(empty.querySelector('.task-overview-none')!.textContent).toBe('现在没有任务，可以用上面的「发起任务」开始一项。');
    expect(empty.querySelectorAll('.task-overview-filter-row')).toHaveLength(0);
    surface?.destroy();
    const busy = await mount([running('a')]);
    expect(busy.querySelectorAll('.task-overview-group').map((group) => group.dataset.taskGroup)).toEqual(['running']);
    expect(busy.querySelector('.task-overview-none')).toBeNull();
  });

  const named = (count: number) => Array.from({ length: count }, (_, index) => ({ bookId: `b${index}`, title: `书${index}` }));
  it('keeps one button per Book for three Books', async () => {
    const few = await mount([running('a')]);
    expect(few.querySelectorAll('.task-overview-filter-row select')).toHaveLength(0);
  });
  it('keeps one button per Book at exactly six', async () => {
    const six = await mount([running('a')], named(6));
    expect(six.querySelectorAll('.task-overview-filter-row select')).toHaveLength(0);
    expect(six.querySelectorAll('.task-overview-filter-row')[0]!.querySelectorAll('button')).toHaveLength(7);
  });
  it('marks the pressed filter with a rule the quiet button does not clear', async () => {
    const six = await mount([running('a')], named(6));
    // A filter is a quiet button, and `.btn.quiet` clears a background later in the sheet: the pressed rule names `.btn` to outrank it.
    expect(six.querySelector('.task-overview-filter[aria-pressed="true"]')!.className.split(' ')).toEqual(expect.arrayContaining(['btn', 'quiet']));
    const css = readFileSync('src/renderer/styles.css', 'utf8');
    expect(css).toMatch(/^\.btn\.task-overview-filter\[aria-pressed="true"\] \{[^}]*background: var\(--status-progress-surface\)/mu);
    expect(css).not.toMatch(/^\.task-overview-filter\[aria-pressed="true"\]/mu);
  });
  it.each([3, 7])('filters restart-queued tasks from every ledger kind by Book with %i Books (#1656)', async count => {
    const books = named(count), source = books[0]!, empty = books[1]!;
    const items: GlobalAttentionItemProjection[] = (['initial-evaluation', 'readers-report', 'evaluation-rewrite', 'writing'] as const).map(kind => ({
      ...running(kind, source), group: 'exceptions', state: 'analysis-blocked', blocked: true,
      object: { kind: 'task', taskKind: kind }, facts: { progress: null, categories: [], revisionOrdinal: null, stopReason: 'shutdown' },
      target: { kind: 'task-plan', bookId: source.bookId, taskKind: kind, ref: kind },
    }));
    for (const id of ['baseline', 'custom']) items.push({ ...running(id, source), group: 'exceptions', state: 'analysis-blocked', blocked: true,
      facts: { progress: null, categories: [], revisionOrdinal: null, stopReason: 'shutdown' } });
    const root = await mount(items, books);
    expect(root.querySelectorAll('[data-task-group="pending"] .task-overview-card')).toHaveLength(6);
    const choose = (book: typeof source): void => {
      const select = root.querySelector('.task-overview-filter-row select');
      if (select) { select.value = book.bookId; select.dispatchEvent({ type: 'change', bubbles: true }); }
      else root.querySelectorAll('.task-overview-filter-row')[0]!.querySelectorAll('button').find(button => button.textContent === book.title)!.click();
    };
    choose(empty); expect(root.querySelectorAll('.task-overview-card')).toHaveLength(0);
    expect(root.querySelector('.task-overview-none')!.textContent).toBe('没有符合所选筛选的任务。');
    choose(source); expect(root.querySelectorAll('.task-overview-card')).toHaveLength(6);
  });

  it('offers a list above six Books', async () => {
    const lots = await mount([running('a')], named(7));
    expect(lots.querySelector('.task-overview-filter-row select')).not.toBeNull();
    expect(lots.querySelectorAll('.task-overview-filter-row')[0]!.querySelectorAll('button')).toHaveLength(0);
  });
});
