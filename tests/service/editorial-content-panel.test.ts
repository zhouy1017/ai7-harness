import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { editorialContentPanel } from '../../src/renderer/editorial-content.js';
import { EditorialContentService } from '../../src/service/editorial-content/service.js';
import { freezeReadThroughContent, pinnedContentRule } from '../../src/service/review/read-through-content.js';
import { EditorialStore } from '../../src/service/store.js';
import { validWholeReviewInput } from '../../src/service/whole-review-frames.js';
import { installMiniDom } from '../support/mini-dom.js';
import { importSample1Book } from '../support/sample1-baseline.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

let roots: ServiceTestRoots, store: EditorialStore, db: DatabaseSync, restore: () => void;
let first: string;
beforeEach(async () => {
  restore = installMiniDom();
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected request'); }));
  roots = await createSeededServiceTestRoots('ai7-content-settings-');
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  first = (await importSample1Book(store, roots.codeRoot, '甲书')).bookId;
  db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
});
afterEach(async () => {
  try { expect(fetch).not.toHaveBeenCalled(); }
  finally { vi.unstubAllGlobals(); restore(); db.close(); store.close(); await roots.dispose(); }
});

const inspect = (bookId: string | null) => store.wholeReview('inspectEditorialContent', { bookId }, false);
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
async function open(bookId: string | null) {
  const root = editorialContentPanel({
    inspectEditorialContent: input => inspect(input.bookId),
    chooseEditorialContent: input => {
      expect(validWholeReviewInput('chooseEditorialContent', input)).toBe(true);
      return store.wholeReview('chooseEditorialContent', input, false);
    },
  }, bookId === null ? null : { bookId, title: '甲书' });
  document.body.append(root);
  root.open = true;
  root.dispatchEvent({ type: 'toggle' } as Event);
  await tick();
  const section = (id: string) => root.querySelector<HTMLDetailsElement>(`[data-content-group="${id}"]`)!;
  return {
    root, section,
    status: () => root.querySelector('[role="status"]')!.textContent,
    refresh: async () => { root.querySelector('button')!.click(); await tick(); },
    change: async (id: string) => {
      const button = root.querySelector<HTMLButtonElement>(`[data-content-choice="${id}"]`)!;
      button.closest('details')!.open = true;
      button.click();
      await tick();
    },
  };
}

it('counts Books inheriting each default independently, even after repeated choices, without changing the frozen input', async () => {
  const other = (await importSample1Book(store, roots.codeRoot, '乙书')).bookId;
  const pin = freezeReadThroughContent(db, first).pin;
  const book = await open(first);
  expect(book.root.textContent).toContain('仅影响 1 本书');
  await book.change('FACT-01');
  await book.change('FACT-01');
  expect(freezeReadThroughContent(db, first).pin).toEqual(pin);
  const house = await open(null);
  const counts = () => Array.from(house.section('K04').querySelectorAll('.content-impact'), node => node.textContent);
  expect(counts().slice(0, 2)).toEqual(['2 本书沿用整组默认设置。', '1 本书沿用这条规则的默认设置。']);
  expect(house.root.textContent).toContain('新准备的任务');
  await book.change('K04');
  const second = await open(other);
  await second.change('FACT-01');
  await house.refresh();
  expect(counts().slice(0, 2)).toEqual(['1 本书沿用整组默认设置。', '0 本书沿用这条规则的默认设置。']);
  expect(house.section('K01').textContent).toContain('2 本书沿用整组默认设置。');
  expect((await inspect(null)).sequence).toBe(4);
  expect((await inspect(first)).groups.find(group => group.groupId === 'K04')!.state).toBe('disabled');
});

it('changes one Book through the actual controls, carries the dependency gaps into reading and delivery, and restores both', async () => {
  const other = (await importSample1Book(store, roots.codeRoot, '乙书')).bookId;
  const content = new EditorialContentService(db);
  const before = freezeReadThroughContent(db, first);
  const page = await open(first);
  for (const id of ['K01', 'K02', 'K03', 'K04', 'K05']) expect(page.section(id).querySelector('summary')!.textContent).toContain('已启用');
  expect(Array.from(page.section('sources').querySelectorAll('.state-term'), node => node.textContent)).toEqual(Array(4).fill('未核权，不使用'));
  expect(page.section('K02').textContent).toContain('适用字表时，这项检查不会执行');
  expect(page.section('K01').textContent).toContain('机械项与例外');
  await page.change('K01');
  expect(page.status()).toContain('「整理交付与返稿」暂不可用');
  expect(page.section('K03').textContent).toContain('需要先启用「语体与人物说话的保护」');
  expect(page.section('K05').querySelector('button')).toBeNull();
  const stopped = freezeReadThroughContent(db, first);
  expect(stopped.methods.map(method => method.groupId)).toEqual(['K04']);
  expect(stopped.gaps).toEqual(expect.arrayContaining([expect.objectContaining({ groupId: 'K03', code: 'DEPENDENCY_MISSING' })]));
  expect(() => content.templates(stopped.pin)).toThrowError(expect.objectContaining({ code: 'EDITORIAL_CONTENT_UNAVAILABLE' }));
  expect(content.templates(before.pin).some(template => template.view === 'initial-review')).toBe(true);
  expect(freezeReadThroughContent(db, other).pin).toEqual(before.pin);
  expect((await inspect(null)).groups.every(group => group.state === 'ready')).toBe(true);
  page.root.remove();
  store.close();
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const reopened = await open(first);
  expect(reopened.section('K01').querySelector('button')!.textContent).toBe('仅本书启用整组');
  expect(reopened.section('K05').textContent).toContain('暂不可用');
  await reopened.change('K01');
  expect(reopened.section('K05').textContent).toContain('已启用');
  const restored = freezeReadThroughContent(db, first);
  expect(restored.methods).toEqual(before.methods);
  expect(content.templates(restored.pin)).toEqual(content.templates(before.pin));
});

it('refuses a stale change, waits for a new choice, and respects the Book override over House defaults', async () => {
  const other = (await importSample1Book(store, roots.codeRoot, '乙书')).bookId;
  const page = await open(first);
  const house = await open(null);
  const before = freezeReadThroughContent(db, first);
  const fact = (id: string) => pinnedContentRule(freezeReadThroughContent(db, id), 'K04', 'proposition-evidence');
  expect(house.root.textContent).toContain('影响沿用该设置的图书');
  await house.change('FACT-01');
  expect(house.section('K04').textContent).toContain('本社选择 · 已停用');
  expect([fact(first), fact(other)]).toEqual([null, null]);
  expect(pinnedContentRule(before, 'K04', 'proposition-evidence')?.id).toBe('FACT-01');
  await page.change('K01');
  expect(page.status()).toContain('这次选择未保存');
  expect((await inspect(first)).sequence).toBe(1);
  await expect(store.wholeReview('chooseEditorialContent', { bookId: first, groupId: 'K01', version: 1,
    ruleId: null, action: 'disable', reason: '', expectedSequence: 0 }, false)).rejects.toMatchObject({ code: 'EDITORIAL_CONTENT_STATE_CHANGED' });
  await page.refresh();
  expect(page.section('K04').textContent).toContain('本社选择 · 已停用');
  expect(page.section('K01').textContent).toContain('已启用');
  await page.change('FACT-01');
  expect(page.section('K04').textContent).toContain('本书选择 · 已启用');
  expect(fact(first)?.id).toBe('FACT-01');
  expect(fact(other)).toBeNull();
  await house.refresh();
  await house.change('FACT-01');
  expect(fact(other)?.id).toBe('FACT-01');
  expect((await inspect(first)).groups.find(group => group.groupId === 'K04')!.rules[0]!.decidedBy).toBe('book');
});
