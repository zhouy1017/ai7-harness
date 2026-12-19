import { navigation as shellNavigation } from '../../src/renderer/navigation-generation.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createKnowledgeBase, type KnowledgeBaseOptions } from '../../src/renderer/knowledge-base.js';
import type { DefaultExecutionRulesProjection, ExemplarBookProjection, ExemplarProjection } from '../../src/shared/protocol.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { ScreenReturnHistory } from '../../src/renderer/screen-return.js';
import { installMiniDom, miniDocument, type MiniElement } from '../support/mini-dom.js';

let restore: () => void;
beforeEach(() => { restore = installMiniDom(); setTechnicalLayerVisible(true); });
afterEach(() => { vi.unstubAllGlobals(); setTechnicalLayerVisible(true); restore(); });

function navigation(returnToOrigin: KnowledgeBaseOptions['returnToOrigin'] = vi.fn()) {
  const root = document.createElement('main');
  miniDocument.body.append(root as unknown as MiniElement);
  const element: KnowledgeBaseOptions['element'] = (tag, className, text) => {
    const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node;
  };
  const setStatus = vi.fn();
  const options: KnowledgeBaseOptions = {
    element, panel: () => element('section'), setStatus, rendererErrorMessage: (_error, fallback) => fallback,
    replaceScreen: (state, content) => { shellNavigation.commit(JSON.stringify([state,content.dataset['knowledgeTab'],content.dataset['qualityTab']])); root.replaceChildren(content); }, rememberReturn: vi.fn(),
    button: (label, className, action) => { const node = element('button', className, label); node.addEventListener('click', () => void action()); return node; },
    technicalDetails: () => element('details'), leaveThen: async (open) => open(),
    openWordSourceVersion: vi.fn(), renderGlobalAgent: vi.fn(), returnToOrigin, initializeStartup: vi.fn(),
    openFeedbackTarget: vi.fn(), openLearningMaterialSource: vi.fn(), requestBookWorkbenchRoute: vi.fn(),
    renderBookDeliverables: vi.fn(), renderBookEvaluation: vi.fn(), renderBookAnalysis: vi.fn(), renderBookReview: vi.fn(),
  };
  return { root, setStatus, ...createKnowledgeBase(options) };
}

it.each(['knowledge','quality'])('keeps the ordinary developer-only redirect notice after its own %s commit', async (surface) => {
 setTechnicalLayerVisible(false);
 vi.stubGlobal('window',{ai7:{inspectGlobalAgent:async()=>({categories:[],books:[],items:[]}),inspectEditorialLearning:async()=>({enabled:true,controlEntries:0,items:[],signals:[],excludedBooks:[],excludedMaterials:[],nextItemOffset:null}),inspectHouseReviewPreference:async()=>({current:null,history:[]})}});
 const page=navigation();
 if(surface==='knowledge')await page.renderKnowledgeBase('rules');else await page.renderQualityLearning('learning');
 // The redirect is a result the editor should see once: a toast, with no line in the bar (the status call only ends a busy line).
 expect(page.setStatus).toHaveBeenLastCalledWith('');
 expect(miniDocument.body.querySelector('[data-toast]')?.textContent).toBe('该页在开发者模式下显示');
});

it.each(['guidelines', 'standard-tables', 'library'] as const)('returns a direct %s entry to its Book surface', async (tab) => {
  vi.stubGlobal('window', { ai7: {
    inspectReviewGuidelines: vi.fn(async () => ({ documents: [] })),
    inspectLibraryMaterials: vi.fn(async () => ({ materials: [], nextCursor: null })),
    inspectLibraryMaterial: vi.fn(async () => null),
    inspectStandardTables: vi.fn(async () => ({ tables: [], missingPreinstalledKeys: [] })),
  } });
  const history = new ScreenReturnHistory();
  const book = vi.fn(); const fallback = vi.fn();
  history.enter('book-review', fallback);
  history.enter('knowledge-base', book);
  const page = navigation(() => history.back('knowledge-base', fallback));
  await page.renderKnowledgeBase(tab, false, tab === 'library' ? 'attention-material' : null);
  expect(page.root.querySelector('[role="tabpanel"]')).not.toBeNull();
  const buttons = Array.from(page.root.querySelectorAll('button'));
  expect(buttons.some((button) => button.textContent === '返回知识库')).toBe(true);
  const back = buttons.find((button) => button.textContent === '返回');
  expect(back).toBeDefined();
  back!.click();
  expect(book).toHaveBeenCalledOnce();
  expect(fallback).not.toHaveBeenCalled();
});

it('opens standard tables in ordinary mode and summarizes the latest table on the home card', async () => {
  setTechnicalLayerVisible(false);
  const inspect = vi.fn(async () => ({ tables: [], missingPreinstalledKeys: [] }));
  vi.stubGlobal('window', { ai7: { inspectStandardTables: inspect } });
  const page = navigation(); await page.renderKnowledgeBase('standard-tables');
  expect(page.root.querySelector('[data-standard-table-action="import"]')).not.toBeNull();
  expect(page.setStatus).toHaveBeenCalledWith('正在读取字表与词表…', 'busy');
  expect(page.setStatus).toHaveBeenLastCalledWith('字表与词表已打开');
  vi.stubGlobal('window', { ai7: { inspectStandardTables: async () => ({ tables: [
    { name: '旧字表', recordedAt: '2026-11-01T00:00:00Z' }, { name: '新字表', recordedAt: '2026-11-23T00:00:00Z' },
  ], missingPreinstalledKeys: [] }) } });
  await page.renderKnowledgeBase();
  expect(page.root.querySelectorAll('[data-knowledge-category]')).toHaveLength(7);
  expect(page.root.querySelector('[data-knowledge-category="standard-tables"]')?.textContent).toContain('2 份');
  expect(page.root.querySelector('[data-knowledge-category="standard-tables"]')?.textContent).toContain('最近：新字表');
  expect(page.root.querySelector('.knowledge-recent')?.textContent).toContain('字表与词表 · 新字表');
});

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const ruleAction = (root: HTMLElement, name: string) =>
  Array.from(root.querySelectorAll('button')).find(button => button.textContent === name)!;
function expandRulePanel(root: HTMLElement) {
  const panel = root.querySelector<HTMLDetailsElement>('.editorial-content')!;
  expect(panel.open).toBe(true);
  panel.dispatchEvent({ type: 'toggle' } as Event);
}

it('links the ordinary rule index to existing imports and reads only the selected Book or House', async () => {
  setTechnicalLayerVisible(false);
  const nextCursor = { bookId: 'a', title: '合成甲' };
  const listBooks = vi.fn().mockResolvedValueOnce({ items: [nextCursor], nextCursor })
    .mockResolvedValueOnce({ items: [{ bookId: 'b', title: '合成乙' }], nextCursor: null });
  const inspectEditorialContent = vi.fn().mockResolvedValue({ groups: [], sources: [] });
  const chooseEditorialContent = vi.fn();
  vi.stubGlobal('window', { ai7: { getBookWorkbenchRoute: async () => null, listBooks, inspectEditorialContent, chooseEditorialContent,
    inspectReviewGuidelines: async () => ({ documents: [] }), inspectStandardTables: async () => ({ tables: [], missingPreinstalledKeys: [] }) } });
  const page = navigation(); await page.renderKnowledgeBase();
  expect(listBooks).not.toHaveBeenCalled();
  ruleAction(page.root, '本书内置规则').click(); await tick();
  ruleAction(page.root, '更多图书').click(); await tick();
  expect(listBooks).toHaveBeenLastCalledWith({ after: nextCursor });
  expect(inspectEditorialContent).not.toHaveBeenCalled();
  const select = page.root.querySelector('select')!;
  select.value = 'b'; select.dispatchEvent({ type: 'change' } as Event);
  expandRulePanel(page.root); await tick();
  expect(inspectEditorialContent).toHaveBeenCalledExactlyOnceWith({ bookId: 'b' });
  expect(page.root.textContent).toContain('只用于《合成乙》');
  ruleAction(page.root, '本社内置规则').click();
  expandRulePanel(page.root); await tick();
  expect(inspectEditorialContent).toHaveBeenLastCalledWith({ bookId: null });
  expect(page.root.textContent).not.toContain('合成乙');
  expect(chooseEditorialContent).not.toHaveBeenCalled();
  ruleAction(page.root, '导入审阅规范').click(); await tick();
  expect(page.root.querySelector('[data-knowledge-tab="guidelines"]')).not.toBeNull();
  await page.renderKnowledgeBase();
  ruleAction(page.root, '导入字表与词表').click(); await tick();
  expect(page.root.querySelector('[data-standard-table-action="import"]')).not.toBeNull();
});

it('keeps a failed or empty Book list separate from House and retries the same page', async () => {
  const listBooks = vi.fn().mockRejectedValueOnce(new Error('interrupted')).mockResolvedValue({ items: [], nextCursor: null });
  const inspectEditorialContent = vi.fn();
  vi.stubGlobal('window', { ai7: { getBookWorkbenchRoute: async () => null, listBooks, inspectEditorialContent } });
  const page = navigation(); await page.renderKnowledgeBase();
  ruleAction(page.root, '本书内置规则').click(); await tick();
  ruleAction(page.root, '重新读取图书').click(); await tick();
  expect(listBooks.mock.calls).toEqual([[{ after: null }], [{ after: null }]]);
  expect(page.root.textContent).toContain('还没有图书');
  expect(page.root.querySelector('select')?.disabled).toBe(true);
  expect(inspectEditorialContent).not.toHaveBeenCalled();
});

it('respects the current Book route, rejects revision windows and ignores a late list after switching to House', async () => {
  const pending = Promise.withResolvers<unknown>();
  const listBooks = vi.fn().mockReturnValue(pending.promise);
  const getBookWorkbenchRoute = vi.fn().mockResolvedValueOnce({ kind: 'book', bookId: 'current', bookTitle: '合成甲' })
    .mockResolvedValueOnce({ kind: 'revision' }).mockResolvedValue(null);
  const inspectEditorialContent = vi.fn().mockResolvedValue({ groups: [], sources: [] });
  vi.stubGlobal('window', { ai7: { getBookWorkbenchRoute, listBooks, inspectEditorialContent } });
  const page = navigation(); await page.renderKnowledgeBase();
  const book = ruleAction(page.root, '本书内置规则');
  book.click(); await tick(); expandRulePanel(page.root); await tick();
  expect(inspectEditorialContent).toHaveBeenCalledExactlyOnceWith({ bookId: 'current' });
  book.click(); await tick();
  expect(page.root.textContent).toContain('历史版本');
  expect(page.root.querySelector('.editorial-content')).toBeNull();
  expect(listBooks).not.toHaveBeenCalled();
  book.click(); await tick();
  expect(listBooks).toHaveBeenCalledOnce();
  ruleAction(page.root, '本社内置规则').click();
  pending.resolve({ items: [{ bookId: 'b', title: '旧回答' }], nextCursor: null }); await tick();
  expect(page.root.textContent).toContain('本社内置内容');
  expect(page.root.querySelector('select')).toBeNull();
  expect(page.root.textContent).not.toContain('旧回答');
});

it('reports a standard-table load failure without claiming the page opened', async () => {
  vi.stubGlobal('window', { ai7: { inspectStandardTables: async () => { throw new Error('read failed'); } } });
  const page = navigation(); await page.renderKnowledgeBase('standard-tables');
  expect(page.setStatus).toHaveBeenLastCalledWith('无法读取字表与词表。', 'error');
});

it.each([false, true])('ignores a late rules response after navigating away (developer mode switched off: %s)', async (switchOff) => {
  let finish!: (value: DefaultExecutionRulesProjection) => void;
  const rules = new Promise<DefaultExecutionRulesProjection>((resolve) => { finish = resolve; });
  vi.stubGlobal('window', { ai7: { inspectDefaultExecutionRules: vi.fn(() => rules),
    inspectKnowledgeProcedures: vi.fn(async () => ({ preinstalled: [] })) } });
  const page = navigation();
  const pending = page.renderKnowledgeBase('rules');
  const help = document.createElement('section'); help.textContent = '帮助';
  page.root.replaceChildren(help);
  if (switchOff) setTechnicalLayerVisible(false);
  finish({ rules: [] } as unknown as DefaultExecutionRulesProjection);
  await pending;
  expect(page.root.textContent).toBe('帮助');
  expect(page.root.querySelector('[data-knowledge-tab="rules"]')).toBeNull();
  expect(page.setStatus).not.toHaveBeenCalledWith('工序与规则已打开');
});

it('ignores a late rules response when mode changes while the rules loading page stays attached', async () => {
  let finish!: (value: DefaultExecutionRulesProjection) => void;
  const rules = new Promise<DefaultExecutionRulesProjection>((resolve) => { finish = resolve; });
  vi.stubGlobal('window', { ai7: { inspectDefaultExecutionRules: vi.fn(() => rules),
    inspectKnowledgeProcedures: vi.fn(async () => ({ preinstalled: [] })) } });
  const page = navigation();
  const pending = page.renderKnowledgeBase('rules');
  setTechnicalLayerVisible(false);
  finish({ rules: [] } as unknown as DefaultExecutionRulesProjection);
  await pending;
  expect(page.root.querySelector('.knowledge-procedures')).toBeNull();
  expect(page.root.querySelector('[data-rule-count]')).toBeNull();
  expect(page.setStatus).not.toHaveBeenCalledWith('工序与规则已打开');
});

it('does not report a late knowledge load error on the next page', async () => {
  let fail!: (reason: Error) => void;
  const response = new Promise<never>((_resolve, reject) => { fail = reject; });
  vi.stubGlobal('window', { ai7: { inspectEvaluationProfiles: vi.fn(() => response) } });
  const page = navigation();
  const pending = page.renderKnowledgeBase('evaluation');
  const old = page.root.children[0]!;
  const help = document.createElement('section'); help.textContent = '帮助';
  page.root.replaceChildren(help);
  shellNavigation.commit(); miniDocument.body.append(old as unknown as MiniElement);
  page.setStatus.mockClear();
  fail(new Error('delayed load failure'));
  await pending;
  expect(page.root.textContent).toBe('帮助');
  expect(page.setStatus).not.toHaveBeenCalled();
});

const sampleExemplar: ExemplarProjection = {
  title: '春季发布会新闻稿', documentId: 'news-a', typeId: 'news-release', typeLabel: '新闻稿', version: 1,
  revisionId: 'revision', revisionDigest: 'a'.repeat(64), deliveredTo: '营销部', deliveredAt: '2026-11-01T00:00:00Z',
  archivedAt: '2026-11-01T00:00:00Z', earlierVersionCount: 0, earlierVersions: [], eligibility: 'house-only',
};
const sampleBook: ExemplarBookProjection = {
  bookId: 'book-a', bookTitle: '春季图书', authors: ['作者甲'], editors: ['责编乙'], publicationOrdinal: 1,
  designatedAt: '2026-11-01T00:00:00Z', withdrawn: false,
  exemplars: [sampleExemplar, { ...sampleExemplar, documentId: 'news-b', title: '秋季发布会新闻稿' }],
  readersReports: [{ template: 'author', typeId: 'readers-report-author', typeLabel: '审稿意见 · 给作者的修改意见',
    documentId: 'report', version: 2, revisionId: 'report-r', revisionDigest: 'b'.repeat(64), savedAt: '2026-11-01T00:00:00Z',
    pin: 'designation', eligibility: 'house-only', admission: { state: 'offered', admittedAt: null, decisions: 0 } }],
};

it('shows each same-type document title directly and refreshes a renamed title in ordinary mode', async () => {
  setTechnicalLayerVisible(false);
  const inspect = vi.fn(async () => ({ books: [sampleBook], nextCursor: null }));
  vi.stubGlobal('window', { ai7: { inspectExemplars: inspect } });
  const page = navigation();
  await page.renderKnowledgeBase('exemplars');
  expect(Array.from(page.root.querySelectorAll('.exemplar-title'), (node) => node.textContent))
    .toEqual(['春季发布会新闻稿', '秋季发布会新闻稿', '《春季图书》审稿意见 · 给作者的修改意见']);
  expect(page.root.querySelector('.knowledge-file-more')).toBeNull();
  expect(page.root.querySelector('.exemplar-kind-badge')?.textContent).toBe('衍生稿件 · 新闻稿');
  expect(page.root.querySelector('.exemplar-context')?.textContent).toContain('来自《春季图书》（作者：作者甲 · 责编：责编乙）');
  inspect.mockResolvedValueOnce({ books: [{ ...sampleBook, exemplars: [{ ...sampleExemplar, title: '更名后的新闻稿' }] }], nextCursor: null });
  await page.renderKnowledgeBase('exemplars');
  expect(page.root.querySelector('.exemplar-title')?.textContent).toBe('更名后的新闻稿');
});

it('combines stable type and book filters, preserves admission, and names an empty result in ordinary mode', async () => {
  setTechnicalLayerVisible(false);
  const other = { ...sampleBook, bookId: 'book-b', bookTitle: '另一本书', exemplars: [], readersReports: [] };
  const admitted = { ...sampleBook, readersReports: sampleBook.readersReports.map((entry) => ({ ...entry,
    admission: { state: 'admitted' as const, admittedAt: '2026-11-02T00:00:00Z', decisions: 1 } })) };
  const admit = vi.fn(async () => admitted);
  vi.stubGlobal('window', { ai7: { inspectExemplars: async () => ({ books: [sampleBook, other], nextCursor: null }), admitReadersReportExemplar: admit } });
  const page = navigation(); await page.renderKnowledgeBase('exemplars');
  page.root.querySelector<HTMLElement>('[data-exemplar-filter="kind"] [data-filter-value="readers-report"]')!.click();
  expect(page.root.querySelectorAll('.exemplar-entry')).toHaveLength(1);
  page.root.querySelector<HTMLElement>('[data-exemplar-action="admit"]')!.click();
  await vi.waitFor(() => expect(page.root.querySelector('[data-exemplar-admission="admitted"]')).not.toBeNull());
  expect(admit).toHaveBeenCalledWith({ bookId: 'book-a', template: 'author', revisionDigest: 'b'.repeat(64), expectedDecisions: 0 });
  page.root.querySelector<HTMLElement>('[data-exemplar-filter="book"] [data-filter-value="book-b"]')!.click();
  expect(page.root.querySelectorAll('.exemplar-entry')).toHaveLength(0);
  expect(page.root.querySelector('.exemplars-empty')?.textContent).toBe('没有符合筛选条件的范例。');
  expect(page.root.querySelector('[data-exemplar-filter="kind"]')?.getAttribute('data-value')).toBe('readers-report');
  page.root.querySelector<HTMLElement>('[data-exemplar-filter="book"] [data-filter-value="book-a"]')!.click();
  expect(page.root.querySelectorAll('.exemplar-entry')).toHaveLength(1);
  expect(page.root.querySelector('[data-exemplar-admission="admitted"]')).not.toBeNull();
  page.root.querySelector<HTMLElement>('[data-exemplar-filter="kind"] [data-filter-value="news-release"]')!.click();
  expect(page.root.querySelectorAll('.exemplar-title')).toHaveLength(2);
});

it('finds unvisited later-page types and Books before paginating and resets pages on filter round trips', async () => {
  setTechnicalLayerVisible(false);
  const books = Array.from({ length: 21 }, (_, index) => ({ ...sampleBook, bookId: `book-${index}`, bookTitle: `来源书 ${index}`,
    exemplars: [{ ...sampleExemplar, documentId: `document-${index}`, title: `题目 ${index}`,
      ...(index === 20 ? { typeId: 'commentary', typeLabel: '评论文章' } : {}) }], readersReports: [] }));
  const cursor = { title: books[19]!.bookTitle, bookId: books[19]!.bookId };
  const inspect = vi.fn(async ({ after }: { after: typeof cursor | null }) =>
    after === null ? { books: books.slice(0, 20), nextCursor: cursor } : { books: books.slice(20), nextCursor: null });
  vi.stubGlobal('window', { ai7: { inspectExemplars: inspect } });
  const page = navigation(); await page.renderKnowledgeBase('exemplars');
  expect(inspect).toHaveBeenCalledTimes(2);
  expect(inspect).toHaveBeenLastCalledWith({ after: cursor });
  expect(page.root.querySelectorAll('.exemplar-entry')).toHaveLength(20);
  const choose = (key: string, value: string) => page.root.querySelector<HTMLElement>(`[data-exemplar-filter="${key}"] [data-filter-value="${value}"]`)!.click();
  choose('kind', 'commentary');
  expect(page.root.querySelector('.exemplar-title')?.textContent).toBe('题目 20');
  expect(page.root.querySelectorAll('.exemplar-entry')).toHaveLength(1);
  choose('kind', '');
  page.root.querySelector<HTMLElement>('[data-exemplar-action="more"]')!.click();
  expect(page.root.querySelector('.exemplar-title')?.textContent).toBe('题目 20');
  choose('book', 'book-0');
  expect(page.root.querySelector('.exemplar-title')?.textContent).toBe('题目 0');
  expect(page.root.querySelector<HTMLElement>('[data-exemplar-action="first"]')?.hidden).toBe(true);
  choose('book', 'book-20');
  expect(page.root.querySelector('.exemplar-title')?.textContent).toBe('题目 20');
  choose('kind', 'news-release');
  expect(page.root.querySelectorAll('.exemplar-entry')).toHaveLength(0);
  choose('kind', '');
  expect(page.root.querySelector('.exemplar-title')?.textContent).toBe('题目 20');
  expect(page.root.querySelector('[data-exemplar-filter="book"]')?.getAttribute('data-value')).toBe('book-20');
  choose('book', '');
  expect(page.root.querySelectorAll('.exemplar-entry')).toHaveLength(20);
  expect(inspect).toHaveBeenCalledTimes(2);
});

it('defaults ordinary quality to preferences and shares its controls with the knowledge-base entrance', async () => {
  setTechnicalLayerVisible(false);
  const inspectEditorialLearning = vi.fn(async () => ({ enabled: true, controlEntries: 0, items: [], signals: [], excludedBooks: [], excludedMaterials: [], nextItemOffset: null }));
  vi.stubGlobal('window', { ai7: { inspectEditorialLearning,
    inspectGlobalAgent: vi.fn(async () => ({ categories: [], books: [], items: [] })),
    inspectHouseReviewPreference: vi.fn(async () => ({ current: null, history: [] })),
    inspectFeedbackHistory: vi.fn(async () => ({ books: [], entries: [], truncated: false })),
  } });
  const page = navigation(); await page.renderQualityLearning();
  expect(page.root.querySelector('[id="quality-tab-preferences"]')!.getAttribute('aria-selected')).toBe('true');
  expect(Array.from(page.root.querySelectorAll('[role="tab"]'), (tab) => tab.textContent)).toEqual(['审阅偏好', '反馈记录', '学习回溯']);
  expect(page.root.querySelector('[data-learning-enabled]')).not.toBeNull();
  expect(Array.from(page.root.querySelectorAll('button'), (node) => node.textContent)).not.toContain('对话历史');
  page.root.querySelector<HTMLButtonElement>('[id="quality-tab-feedback"]')!.click();
  for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  expect(page.root.querySelector('[id="feedback-filter-book"]')).not.toBeNull();
  expect(page.root.querySelector('[id="feedback-group-by"]')).toBeNull();
  await page.renderKnowledgeBase('memory');
  expect(page.root.querySelector('[data-learning-enabled]')).not.toBeNull();
  // The same component under the same name from both entries (#1521): the page title is the quality tab's own heading.
  expect(page.root.querySelector('h2')?.textContent).toBe('审阅偏好');
  expect(page.root.textContent).not.toContain('本社审阅偏好');
  expect(inspectEditorialLearning).toHaveBeenCalledTimes(2);
});


it('announces a rule mutation without reopening its origin after navigation', async () => {
  const write=Promise.withResolvers<void>();
  const inspect=vi.fn(async()=>({rules:[{ruleId:'rule',bookTitle:'图书',name:'规则',state:'active',stateLabel:'可用',ordinal:1,
    binds:[],setBy:'编辑',setAt:'2026-11-16T00:00:00Z',does:'执行规则',taskKind:'baseline-analysis',pattern:'whole',ruleVersionId:'version',
    sourceTaskIntentId:'task',sourcePlanEnvelopeDigest:'digest'}]}));
  vi.stubGlobal('window',{ai7:{inspectDefaultExecutionRules:inspect,inspectKnowledgeProcedures:async()=>null,deactivateDefaultExecutionRule:()=>write.promise}});
  const page=navigation();await page.renderKnowledgeBase('rules');
  page.root.querySelector<HTMLButtonElement>('[data-rule-action="deactivate"]')!.click();
  const old=page.root.children[0]!;page.root.replaceChildren(document.createElement('section'));shellNavigation.commit();miniDocument.body.append(old as unknown as MiniElement);
  write.resolve();for(let i=0;i<10;i+=1)await Promise.resolve();
  expect(inspect).toHaveBeenCalledOnce();
  expect(page.setStatus).toHaveBeenCalledWith('已停用默认执行规则：规则；快速开始不再使用它。','success');
});
