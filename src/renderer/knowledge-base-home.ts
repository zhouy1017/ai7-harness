import type { BookSummaryCursor, RendererApi } from '../shared/protocol.js';
import { createButton } from './components/controls.js';
import { editorialContentPanel } from './editorial-content.js';
import { navigation } from './navigation-generation.js';
import { visibleKnowledgeBaseTabs, type KnowledgeBaseTab } from './knowledge-base-labels.js';
import { houseSavedAt } from './house-word-list-labels.js';

interface Summary {
  count: string;
  latest: string;
  changes?: ReadonlyArray<{ title: string; at: string }>;
}

/** Keep a single active scope. A window that already owns a Book can only inspect that Book. */
function ruleIndex(api: RendererApi, open: (tab: KnowledgeBaseTab) => void) {
  const section = document.createElement('section');
  const title = document.createElement('h3');
  title.textContent = '规则索引';
  const links = document.createElement('div');
  links.className = 'button-row';
  const body = document.createElement('div');
  const page = navigation.read(section);
  function action(label: string, run: () => void) {
    const button = createButton();
    button.classList.add('secondary');
    button.textContent = label;
    button.addEventListener('click', () => { if (page.isCurrent() && button.isConnected) run(); });
    return button;
  }
  function show(target: HTMLElement, book: { bookId: string; title: string } | null) {
    const panel = editorialContentPanel(api, book);
    target.replaceChildren(panel);
    panel.open = true;
  }
  async function chooseBook() {
    const status = document.createElement('span');
    status.setAttribute('role', 'status');
    status.textContent = '正在读取图书…';
    body.replaceChildren(status);
    const current = () => page.isCurrent() && status.isConnected;
    try {
      const route = await api.getBookWorkbenchRoute();
      if (!current()) return;
      if (route?.kind === 'book') return show(body, { bookId: route.bookId, title: route.bookTitle });
      if (route !== null) {
        status.textContent = '当前窗口显示历史版本。请在图书的工作窗口查看本书规则。';
        return;
      }
    } catch {
      if (current()) status.textContent = '无法确认当前图书，请重新打开本书内置规则。';
      return;
    }

    const picker = document.createElement('div');
    picker.className = 'button-row';
    const select = document.createElement('select');
    select.setAttribute('aria-label', '选择图书');
    const prompt = document.createElement('option');
    prompt.value = '';
    prompt.textContent = '选择图书';
    select.append(prompt);
    const titles = new Map<string, string>();
    const selected = document.createElement('div');
    select.addEventListener('change', () => {
      if (!current()) return;
      const title = titles.get(select.value);
      if (title === undefined) selected.replaceChildren();
      else show(selected, { bookId: select.value, title });
    });
    let after: BookSummaryCursor | null = null;
    const more = action('更多图书', () => void load());
    picker.append(select, more, status);
    body.append(picker, selected);
    async function load() {
      if (more.disabled) return;
      more.disabled = true;
      status.textContent = '正在读取图书…';
      try {
        const books = await api.listBooks({ after });
        if (!current()) return;
        for (const book of books.items) {
          if (titles.has(book.bookId)) continue;
          titles.set(book.bookId, book.title);
          const option = document.createElement('option');
          option.value = book.bookId;
          option.textContent = [book.title, book.internalNumber, book.people?.authors.join('、')].filter(Boolean).join(' · ');
          select.append(option);
        }
        after = books.nextCursor;
        more.hidden = after === null;
        more.textContent = '更多图书';
        status.textContent = titles.size === 0 ? '还没有图书。' : '';
      } catch {
        if (!current()) return;
        more.textContent = '重新读取图书';
        status.textContent = '暂时无法读取图书。';
      } finally {
        select.disabled = titles.size === 0;
        more.disabled = false;
      }
    }
    await load();
  }
  links.append(action('本书内置规则', () => void chooseBook()), action('本社内置规则', () => show(body, null)),
    action('导入审阅规范', () => open('guidelines')), action('导入字表与词表', () => open('standard-tables')));
  section.append(title, links, body);
  return section;
}

/** Summaries reuse bounded read projections; a plus sign discloses another page. */
export function mountKnowledgeBaseHome(root: HTMLElement, api: RendererApi, developer: boolean,
  open: (tab: KnowledgeBaseTab) => void): Promise<void> {
  const summaries: Record<KnowledgeBaseTab, () => Promise<Summary>> = {
    guidelines: async () => {
      const page = await api.inspectReviewGuidelines();
      const changes = page.documents.flatMap((document) => document.versions.flatMap((version) =>
        version.recordedAt === null ? [] : [{ title: document.title, at: version.recordedAt }]));
      changes.sort((a, b) => b.at.localeCompare(a.at));
      return { count: `${page.documents.length} 份`, latest: changes[0]?.title ?? '内置规范', changes };
    },
    'standard-tables': async () => {
      const page = await api.inspectStandardTables({});
      const changes = page.tables.map((table) => ({ title: table.name, at: table.recordedAt }))
        .sort((a, b) => b.at.localeCompare(a.at));
      return { count: page.tables.length === 0 ? '尚未添加' : `${page.tables.length} 份`, latest: changes[0]?.title ?? '预装字表', changes };
    },
    evaluation: async () => {
      const page = await api.inspectEvaluationProfiles();
      return { count: `${page.profiles.length}${page.nextBefore == null ? '' : '+'} 个`, latest: page.profiles[0]?.title ?? '暂无方案' };
    },
    skills: async () => {
      const page = await api.skillLibrary({ action: 'list' });
      const changes = page.skills.flatMap((skill) => skill.use.recordedAt === null ? [] : [{ title: skill.name, at: skill.use.recordedAt }]).sort((a, b) => b.at.localeCompare(a.at));
      const inUse = page.skills.filter((skill) => skill.use.state === 'active').length;
      return { count: page.skills.length === 0 ? '尚未添加' : `${page.skills.length}${page.nextBefore === null ? '' : '+'} 个`, latest: changes[0]?.title ?? (inUse === 0 ? '暂无启用的技能' : `${inUse} 个使用中`), changes };
    },
    rules: async () => {
      const page = await api.procedureLibrary({ action: 'inspect' });
      return { count: `${page.procedures.length} 个工序`, latest: '未记录更新时间' };
    },
    memory: async () => {
      const page = await api.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 });
      const changes = page.items.map(({ current }) => ({ title: current.title, at: current.recordedAt }))
        .sort((a, b) => b.at.localeCompare(a.at));
      return { count: `${page.items.length}${page.nextItemOffset === null ? '' : '+'} 条`, latest: changes[0]?.title ?? '暂无审阅偏好', changes };
    },
    exemplars: async () => {
      const page = await api.inspectExemplars();
      const changes = page.books.map((book) => ({ title: book.bookTitle, at: book.designatedAt }))
        .sort((a, b) => b.at.localeCompare(a.at));
      return { count: `${page.books.length}${page.nextCursor === null ? '' : '+'} 本图书`, latest: changes[0]?.title ?? '暂无范例', changes };
    },
    library: async () => {
      const page = await api.inspectLibraryMaterials();
      return { count: `${page.materials.length}${page.nextCursor === null ? '' : '+'} 份`,
        latest: page.materials[0]?.title ?? '暂无资料',
        changes: page.materials.map((material) => ({ title: material.title, at: material.recordedAt })) };
    },
    'house-words': async () => {
      const { selected } = await api.inspectHouseWordList({ versionId: null, entryOffset: 0, historyOffset: 0 });
      return selected === null ? { count: '尚未创建', latest: '暂无词表' }
        : { count: `${selected.entryCount} 条`, latest: houseSavedAt(selected.createdAt), changes: [{ title: `${selected.entryCount} 条词条`, at: selected.createdAt }] };
    },
    external: async () => ({ count: '未提供', latest: '在各书的来源与证据中查看' }),
  };
  const grid = document.createElement('div');
  grid.className = 'knowledge-category-grid';
  const recent = document.createElement('section');
  recent.className = 'knowledge-recent';
  const heading = document.createElement('h3');
  heading.textContent = '最近变化';
  const list = document.createElement('ul');
  recent.append(heading, list);
  const changes: Array<{ tab: KnowledgeBaseTab; category: string; title: string; at: string }> = [];
  const refresh = (): void => {
    list.replaceChildren();
    for (const change of changes.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 6)) {
      const item = document.createElement('li');
      const link = createButton();
      link.classList.add('quiet');
      link.textContent = `${change.category} · ${change.title}`;
      link.title = link.textContent;
      link.addEventListener('click', () => open(change.tab));
      item.append(link);
      list.append(item);
    }
    if (changes.length === 0) {
      const item = document.createElement('li');
      item.textContent = '暂无近期变化。';
      list.append(item);
    }
  };
  root.append(ruleIndex(api, open), grid, recent);
  const reads = visibleKnowledgeBaseTabs(developer).map((view) => {
    const card = createButton();
    card.classList.add('knowledge-category');
    card.dataset['knowledgeCategory'] = view.tab;
    card.setAttribute('aria-label', view.label);
    const title = document.createElement('strong');
    title.textContent = view.label;
    const count = document.createElement('span');
    count.className = 'knowledge-category-count';
    count.textContent = '读取中…';
    const sentence = document.createElement('span');
    sentence.textContent = view.holds;
    const latest = document.createElement('span');
    latest.className = 'knowledge-category-latest';
    card.append(title, count, sentence, latest);
    card.addEventListener('click', () => open(view.tab));
    grid.append(card);
    return summaries[view.tab]().then((summary) => {
      if (!root.isConnected) return;
      count.textContent = summary.count;
      latest.textContent = `最近：${summary.latest}`;
      latest.title = latest.textContent;
      changes.push(...(summary.changes ?? []).map((change) => ({ ...change, category: view.label, tab: view.tab })));
      refresh();
    }, () => {
      count.textContent = '暂时无法读取';
      latest.textContent = '打开分类后重试';
    });
  });
  refresh();
  return Promise.all(reads).then(() => { root.dataset['knowledgeHomeReady'] = 'true'; });
}
