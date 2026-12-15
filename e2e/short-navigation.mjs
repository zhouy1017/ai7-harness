import { pressShort, reachShort, waitShort } from './short-input.mjs';
import { requireShort } from './short-controller.mjs';

export const SIDEBAR = Object.freeze({
  destination: key => `#app-sidebar [data-nav-destination="${key}"]`,
  section: key => `#app-sidebar [data-nav-book-section="${key}"]`,
  agent: '#app-sidebar [data-nav-agent-workspace="row"]',
  settings: '#app-sidebar [data-nav-settings]',
});

// Seven disclosure groups and the settings link, independent of the
// renderer's own table. A caption alone cannot authorize a different link.
const groups = [
  ['manuscripts', '文稿', { manuscript: '主稿件', derivatives: '衍生稿件', agent: 'AI 改稿' }],
  ['reading', '审读与待办', { review: '审阅', findings: '待办汇总' }],
  ['delivery', '评估与交付', { evaluation: '评估', deliverables: '交付物' }],
  ['records', '书本档案', { analysis: '分析', sources: '来源与证据', overview: '工作概览' }],
  ['collection', '书库与书系', { library: '书库', series: '书系' }],
  ['attention', '待我处理', { attention: '待我处理', tasks: '任务' }],
  ['practice', '编辑经验与规范', { knowledge: '知识库', quality: '质量与学习', 'global-agent': 'AI 助手' }],
];
const routes = new Map([[SIDEBAR.settings, { label: '设置' }]]);
for (const [index, [id, group, entries]] of groups.entries()) {
  for (const [key, label] of Object.entries(entries)) {
    const selector = key === 'agent' ? SIDEBAR.agent : index < 4 ? SIDEBAR.section(key) : SIDEBAR.destination(key);
    routes.set(selector, { id, group, label });
  }
}

function named(node, label) {
  const name = node?.querySelector('.nav-label, .global-attention-entry-label')?.textContent;
  return name === (label === 'AI 改稿' && document.documentElement.dataset.technicalLayerVisible === 'true' ? 'Agent 工作区' : label);
}

function sidebarReady(book, current) {
  return `(() => {
    const named = ${named};
    const headers = [...document.querySelectorAll('#app-sidebar button[data-nav-group]')].filter(node => !node.closest('[hidden]'));
    const expected = ${JSON.stringify(groups.slice(book ? 0 : 4))};
    const settings = document.querySelector('${SIDEBAR.settings}');
    return headers.length === expected.length && headers.every((node, i) => {
      const [key, label, entries] = expected[i];
      const list = document.getElementById(node.getAttribute('aria-controls'));
      if (!named(node, label) || node.dataset.navGroup !== key || !list ||
          node.getAttribute('aria-expanded') !== String(!list.hidden)) return false;
      const links = list.querySelectorAll('[data-nav-book-section], [data-nav-agent-workspace], [data-nav-destination]');
      const children = Object.entries(entries);
      return children.length === links.length && children.every(([route, title], j) => {
        const item = links[j].dataset;
        const key = item.navAgentWorkspace === 'row' ? 'agent' : item.navBookSection ?? item.navDestination;
        return route === key && named(links[j], title);
      });
    }) && settings && !settings.closest('[hidden]') && named(settings, '设置') &&
      document.querySelector('${current}')?.getAttribute('aria-current') === 'page';
  })()`;
}

export const SIDEBAR_LIBRARY_READY = `${sidebarReady(false, SIDEBAR.destination('library'))}
  && document.querySelector('#context-title')?.textContent === '书库'`;

export function sidebarBookCurrent(bookId, section) {
  const book = bookId === null ? 'true' : `document.querySelector('#app-sidebar .sidebar-book')?.dataset.bookId === ${JSON.stringify(bookId)}`;
  return `(${sidebarReady(true, SIDEBAR.section(section))} && ${book})`;
}

export async function openDestination(page, selector) {
  const route = routes.get(selector);
  requireShort(route, 'navigation');
  const query = JSON.stringify(selector);
  let belongs = 'true';
  if (route.group) {
    // A collapsed group needs one click. An already open group needs none.
    const button = `#app-sidebar button[data-nav-group="${route.id}"]`;
    const header = `document.querySelector('${button}')`;
    const valid = `document.querySelectorAll('${button}').length === 1 && (${named})(${header}, '${route.group}')`;
    const expanded = `${header}?.getAttribute('aria-expanded')`;
    const state = await page.evaluate(`${valid} && ${expanded}`);
    requireShort(state === 'false' || state === 'true', 'navigation');
    if (state === 'false') await pressShort(page, button, `${valid} && ${expanded} === 'false'`);
    belongs = `${valid} && ${expanded} === 'true' && document.getElementById(${header}.getAttribute('aria-controls'))?.contains(node)`;
  }
  const available = `(() => {
    const node = document.querySelector(${query});
    return node && !node.closest('[hidden]') && node.getAttribute('aria-disabled') !== 'true'
      && (${named})(node, '${route.label}') && ${belongs};
  })()`;
  await waitShort(page, available, 'navigation');
  await pressShort(page, selector, available);
}

// Keep the editor's visible position and block identity in the page. Never
// return the heading, text or block ID to the runner.
function atBeginning(remember) {
  const root = document.querySelector('[data-screen="editor"] .editor-shell[data-book-id]');
  if (!root?.dataset.bookId || root.dataset.documentId || !document.hasFocus()) return false;
  const visible = node => {
    if (!node?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const box = node.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + Math.min(8, box.height / 2);
    return box.width > 0 && box.height > 0 && box.top >= 0 && y < innerHeight &&
      x >= 0 && x < innerWidth && node.contains(document.elementFromPoint(x, y));
  };
  const position = root.querySelector('.editor-position');
  const pane = root.querySelector('.editor-window');
  const first = pane?.querySelector('[data-testid="manuscript-editor"] [data-block-id]');
  if (!position?.textContent.trim() || !visible(position) || !first?.dataset.blockId || !visible(first)
      || first.getBoundingClientRect().top < pane.getBoundingClientRect().top
      || root.querySelector('#manuscript-position')?.dataset.windowPosition !== '0') return false;
  const book = root.dataset.bookId, block = first.dataset.blockId, place = position.textContent;
  if (remember) {
    const notice = root.querySelector('[data-import-commit-id]:not([data-import-commit-id=""]) strong[role="status"]');
    if (notice?.textContent !== '稿件已导入' || !visible(notice)) return false;
    window.__importStart = { book, block, place };
  }
  const start = window.__importStart;
  return start?.book === book && start.block === block && start.place === place;
}

export const IMPORT_LANDING = `(${atBeginning})(true)`;
export const SAME_START = `(${atBeginning})(false)`;

export async function importHistory(page, { detail = false, at } = {}) {
  at?.('overview');
  await openDestination(page, SIDEBAR.section('overview'));
  const history = '[data-screen="book-overview"] .book-overview[data-manuscript-state="populated"] .book-overview-history';
  // The brief and work summaries above the disclosure have independent reads. Locate it
  // after they have rendered for this Book, before measuring or moving the pointer.
  await waitShort(page, `(() => {
    const book = document.querySelector('${history}')?.closest('.book-overview');
    if (!book || book.dataset.bookId !== window.__importStart.book) return false;
    return ['[data-brief-version]', '[data-review-state]', '[data-evaluation-state]', '[data-analysis-state]', '[data-deliverables-state]']
      .every(selector => book.querySelector(selector)) &&
      (!book.querySelector('[data-task-authorization-book-id]') || book.querySelector('[data-task-authorization-state]'));
  })()`, 'history');
  at?.('historyRecord');
  const summary = `${history} > summary`;
  const label = `document.querySelector('${summary}')?.textContent ===
    (document.documentElement.dataset.technicalLayerVisible === 'true' ? '精确记录' : '导入记录')`;
  requireShort(await page.evaluate(label), 'history');
  if (!await page.evaluate(`document.querySelector('${history}').open`)) await pressShort(page, summary, label);
  const record = `${history}[open] button[data-record-kind="import-record"][data-record-id]`;
  const named = `document.querySelector('${record}')?.textContent === '稿件导入记录'`;
  await waitShort(page, named, 'history');
  if (detail) {
    await pressShort(page, record, named);
    const heading = `${history} .record-detail[data-record-kind="import-record"] h3`;
    await waitShort(page, `document.querySelector('${heading}')?.textContent === '稿件导入记录'`, 'history');
    await reachShort(page, heading);
  }
}
