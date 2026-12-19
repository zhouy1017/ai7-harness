import type { RendererApi } from '../shared/protocol.js';
import type { ContentRuleView, EditorialContentGroupView, EditorialContentView } from '../shared/protocol/editorial-content.js';
import { createButton, stateTerm } from './components/controls.js';
import { rendererErrorCode, rendererErrorMessage } from './error-words.js';
import { focusAfterLoad, navigation } from './navigation-generation.js';

type ContentApi = Pick<RendererApi, 'inspectEditorialContent' | 'chooseEditorialContent'>;
type Book = { readonly bookId: string; readonly title: string };
interface Choice {
  view: EditorialContentView;
  group: EditorialContentGroupView;
  rule: ContentRuleView | null;
  action: 'enable' | 'disable';
}
const states = { ready: '已启用', disabled: '已停用', withdrawn: '已撤回', isolated: '暂不可用' };
const origins = { base: '内置默认', house: '本社选择', book: '本书选择' };
const limits = { guard: '保护条件', advisory: '仅提示', batch: '符合条件时可整批预览', single: '逐处确认' };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function button(label: string, action: () => void) {
  const node = createButton();
  node.textContent = label;
  node.classList.add('small');
  node.addEventListener('click', () => {
    if (node.isConnected && node.getAttribute('aria-disabled') !== 'true') action();
  });
  return node;
}

function sourceNotes({ sources }: EditorialContentView) {
  const notes = el('details');
  notes.dataset['contentGroup'] = 'sources';
  notes.append(el('summary', '字形和词形检查的字表来源'),
    el('p', '使用权尚未核清的预装字表不用于这项检查。可在「知识库」的「字表与词表」中导入并启用本社有权使用的表，写明来源和版本。'));
  for (const source of sources) {
    const line = el('p', `${source.title}（${source.edition}）`);
    line.append(stateTerm(source.cleared ? '已核权' : '未核权，不使用', source.cleared ? 'neutral' : 'attention'));
    notes.append(line);
    if (source.gaps.length) notes.append(el('p', source.gaps.join('。'), 'field-note'));
  }
  return notes;
}

function describeGroup(section: HTMLElement, group: EditorialContentGroupView, view: EditorialContentView) {
  const kind = group.groupId === 'K05' ? '交付模板' : group.groupId === 'K02' ? '检查规则' : '审阅方法';
  const heading = el('summary', `${group.title} · ${kind} · 第 ${group.version} 版`);
  heading.append(stateTerm(states[group.state], group.state === 'ready' ? 'good' : 'attention'));
  const off = group.rules.filter(rule => !rule.enabled).length;
  if (off) heading.append(stateTerm(`${off} 条规则停用`, 'attention'));
  section.append(heading, el('p', group.applicability));
  if (group.groupId === 'K05') section.append(el('p', '用于初审提纲、逐章精编、终校核红和返稿复核。'));
  for (const exception of group.exceptions) section.append(el('p', exception, 'field-note'));
  const name = (id: string) => view.groups.find(item => item.groupId === id)?.title ?? id;
  if (group.requires.length) {
    const needed = group.requires.map(req => `「${name(req.groupId)}」第 ${req.version} 版`);
    section.append(el('p', `需要先启用${needed.join('和')}。`));
  }
  const dependents = view.groups.filter(item => item.requires.some(req => req.groupId === group.groupId));
  if (dependents.length) section.append(el('p', `${dependents.map(item => `「${item.title}」`).join('和')}需要这一组，停用整组会影响这些内容。`));
  for (const gap of group.gaps) {
    const reason = gap.message.replace(/^K0[1-5]：/u, '').replace(/K0[1-5]/gu, id => `「${name(id)}」`);
    section.append(el('p', reason, 'attention-note'));
  }
  if (group.state === 'withdrawn') section.append(el('p', '这一版无法重新启用。原有记录保留，依赖这一版的结论需要复核。'));
  const missingGroup = group.requires.some(req => !view.groups.some(item => item.groupId === req.groupId));
  if (group.state === 'isolated' && (missingGroup || group.gaps.some(gap => gap.code !== 'DEPENDENCY_MISSING'))) {
    section.append(el('p', '请联系本社核对来源和版本，补齐可用的内容后重新读取。'));
  }
  if (group.update) {
    const conflicts = group.update.conflicts.map(id => group.rules.find(rule => rule.ruleId === id)?.title ?? id);
    const why = conflicts.length ? `请先核对与本地选择冲突的规则「${conflicts.join('」「')}」。` : '';
    section.append(el('p', `仍用第 ${group.version} 版，尚未采用第 ${group.update.version} 版。${why}`, 'attention-note'));
  }
}

function savedMessage(scope: string, { view, group, rule, action }: Choice, next: EditorialContentView) {
  const saved = next.groups.find(item => item.groupId === group.groupId && item.version === group.version);
  const enabled = action === 'enable';
  const matches = rule ? saved?.rules.some(item => item.ruleId === rule.ruleId && item.version === rule.version && item.enabled === enabled)
    : saved?.state === (enabled ? 'ready' : 'disabled');
  if (next.sequence !== view.sequence + 1 || !matches) throw new Error('无法确认这次选择是否生效。');
  const changed = next.groups.filter(item => item.groupId !== group.groupId &&
    view.groups.some(old => old.groupId === item.groupId && old.state !== item.state));
  return `${scope}已${enabled ? '启用' : '停用'}「${rule?.title ?? group.title}」。` +
    changed.map(item => `「${item.title}」${states[item.state]}。`).join('');
}

/** One immutable scope per disclosure. Inspection reports today's choices, never a Run's frozen record or an approval grant. */
export function editorialContentPanel(api: ContentApi, book: Book | null): HTMLDetailsElement {
  const bookId = book === null ? null : book.bookId;
  const scope = book === null ? '本社' : '本书';
  const root = el('details', '', 'editorial-content');
  const summary = el('summary', `${scope}内置内容 · 规则、方法与模板`);
  const impact = book === null ? '这里修改本社默认设置，影响沿用该设置的图书。每本书单独做出的选择优先。'
    : `这里的选择只用于《${book.title}》，仅影响 1 本书，优先于本社设置。`;
  const status = el('span');
  status.setAttribute('role', 'status');
  const refresh = button('重新读取', () => void request());
  const bar = el('div', '', 'button-row');
  bar.append(refresh, status);
  const list = el('div');
  root.append(summary, el('p', impact), el('p', '修改用于新准备的任务。已有审阅以启动时保存的版本和选择为准。启用不会发起审阅或改稿。', 'field-note'));
  if (book === null) root.append(el('p', '整组与单条规则分别统计沿用本社设置的图书。规则生效还需要启用所在组和所需内容。', 'field-note'));
  root.append(bar, list);

  let generation = 0;
  function paint(view: EditorialContentView) {
    const expanded = new Set(Array.from(list.querySelectorAll<HTMLDetailsElement>('details')).filter(item => item.open).map(item => item.dataset['contentGroup']));
    const active = document.activeElement;
    const previous = active instanceof HTMLElement && list.contains(active) ? active : null;
    const focusKey = previous?.dataset['contentChoice'];
    const focusedGroup = previous?.closest<HTMLElement>('details')?.dataset['contentGroup'];
    list.replaceChildren();
    for (const group of view.groups) {
      const section = el('details');
      section.dataset['contentGroup'] = group.groupId;
      section.open = expanded.has(group.groupId);
      describeGroup(section, group, view);
      if (book === null && group.inheritingBookCount !== undefined) {
        section.append(el('p', `${group.inheritingBookCount} 本书沿用整组默认设置。`, 'content-impact'));
      }
      const toggle = (rule: ContentRuleView | null) => {
        const enabled = rule?.enabled ?? group.state === 'ready';
        const verb = enabled ? '停用' : '启用';
        const title = rule?.title ?? group.title;
        const label = `${book === null ? '本社' : '仅本书'}${verb}${rule ? '此规则' : '整组'}`;
        const control = button(label, () => void request({ view, group, rule, action: enabled ? 'disable' : 'enable' }));
        control.setAttribute('aria-label', `${label}「${title}」`);
        control.dataset['contentChoice'] = rule?.ruleId ?? group.groupId;
        return control;
      };
      // A dependency or rights gap cannot be repaired by writing a new choice for the blocked group.
      if (group.state === 'ready' || (group.state === 'disabled' && group.gaps.every(gap => gap.code === 'DISABLED'))) {
        section.append(toggle(null));
      }
      for (const rule of group.rules) {
        const row = el('div', '', 'content-rule');
        const state = !rule.enabled ? '已停用' : group.state === 'ready' ? '已启用' : '随整组暂停';
        row.append(el('strong', `${rule.title} · 第 ${rule.version} 版`), el('p', `${origins[rule.decidedBy]} · ${state} · ${limits[rule.limit]}`),
          el('p', rule.applies));
        if (rule.exclusions.length) row.append(el('p', `例外与限制　${rule.exclusions.join('、')}`, 'field-note'));
        if (rule.ruleId === 'FORM-01') row.append(el('p', '没有来源、版本和使用权明确的适用字表时，这项检查不会执行。可在下方核对字表来源。', 'field-note'));
        if (book === null && rule.inheritingBookCount !== undefined) {
          row.append(el('p', `${rule.inheritingBookCount} 本书沿用这条规则的默认设置。`, 'content-impact'));
        }
        if (group.state === 'ready') row.append(toggle(rule));
        section.append(row);
      }
      list.append(section);
    }
    if (!view.groups.length) list.append(el('p', '没有读到内置内容，请核对安装版本后重新读取。', 'attention-note'));
    const sources = sourceNotes(view);
    sources.open = expanded.has('sources');
    list.append(sources);
    if (previous) {
      const next = Array.from(list.querySelectorAll('button')).find(control => control.dataset['contentChoice'] === focusKey);
      const group = Array.from(list.querySelectorAll('details')).find(item => item.dataset['contentGroup'] === focusedGroup);
      focusAfterLoad(next ?? group?.querySelector('summary') ?? summary, { preventScroll: true });
    }
  }

  async function request(choice?: Choice) {
    if (!root.isConnected || !root.open) return;
    const origin = document.activeElement;
    const page = navigation.read(root);
    const turn = ++generation;
    const current = () => page.isCurrent() && root.open && turn === generation;
    status.className = '';
    status.textContent = choice ? '正在保存选择…' : '正在读取内置内容…';
    for (const control of root.querySelectorAll('button')) control.setAttribute('aria-disabled', 'true');
    try {
      const next = choice ? await api.chooseEditorialContent({
        bookId, groupId: choice.group.groupId, version: choice.group.version, ruleId: choice.rule?.ruleId ?? null,
        action: choice.action, expectedSequence: choice.view.sequence, reason: '',
      }) : await api.inspectEditorialContent({ bookId });
      if (!current()) return;
      const message = choice ? savedMessage(scope, choice, next) : '';
      paint(next);
      status.textContent = message;
    } catch (error) {
      if (!current()) return;
      const stale = rendererErrorCode(error) === 'EDITORIAL_CONTENT_STATE_CHANGED';
      status.className = 'attention-note';
      status.textContent = stale ? '设置已有变动，这次选择未保存。请重新读取后再决定。'
        : rendererErrorMessage(error, choice ? '无法确认是否保存。' : '暂时无法读取内置内容。') + '请重新读取。';
      if (list.hasChildNodes()) status.append('下方仍是上次读取的设置。');
      if (choice && document.activeElement === origin && list.contains(origin)) focusAfterLoad(refresh);
    } finally {
      if (current()) refresh.removeAttribute('aria-disabled');
    }
  }
  root.addEventListener('toggle', () => {
    if (root.open) void request();
    else generation++;
  });
  root.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
    const nearest = event.target instanceof HTMLElement ? event.target.closest('details') : null;
    const panel = nearest?.open ? nearest : root;
    if (!panel.open) return;
    event.preventDefault();
    event.stopPropagation();
    panel.open = false;
    panel.querySelector('summary')?.focus();
  });
  return root;
}
