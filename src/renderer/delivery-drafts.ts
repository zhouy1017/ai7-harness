import {
  AUTHOR_FIELD_LABELS, type AuthorOutlinePreview, type DeliveryAudience, type DeliveryChange, type DeliveryDraft,
  type DeliveryKey, type DeliveryPoint, type DeliveryStatus, type DeliveryView, type MountDeliveryDraftsOptions,
} from '../shared/protocol/delivery-drafts.js';
import { createButton, filterChoices, listPosition, styleInput } from './components/controls.js';
import { rendererErrorCode } from './error-words.js';
import type { ReplyOutlinePreview, ReturnedThreadsApi } from '../shared/protocol/returned-threads.js';

const views = { outline: '初审提纲', chapter: '逐章精编', proof: '终校核红' };
const audiences = { author: '作者', editorial: '编辑部' };
const kinds = { judgment: '判断', finding: '发现', mechanical: '机械项', exception: '例外' };
const pageSize = 10;
const labels = (view: DeliveryView, audience: DeliveryAudience) => audience === 'author'
  ? view === 'chapter' ? { topic: '说明', question: '想请教的问题', request: '请作者处理' } : AUTHOR_FIELD_LABELS
  : view === 'outline' ? { topic: '主张', question: '最强反例', request: '下一步' }
  : view === 'proof' ? { topic: '拟改', question: '依据', request: '例外原因' }
  : { topic: '拟改', question: '理由', request: '备注' };

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function button(label: string, action: () => void, disabled = false) {
  const node = createButton();
  node.textContent = label;
  node.disabled = disabled;
  node.addEventListener('click', action);
  return node;
}

function check(label: string, checked: boolean, update: (value: boolean) => void, disabled = false, local = false) {
  const node = element('label');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = checked;
  input.disabled = disabled;
  input.addEventListener('change', () => {
    const next = input.checked;
    if (!local) input.checked = checked;
    update(next);
  });
  node.append(styleInput(input), ' ' + label);
  return node;
}

type Choice = Extract<DeliveryChange, { kind: 'refresh' }>['choices'][number];
type Edit = Extract<DeliveryChange, { kind: 'edit' }>;

/** An isolated native DOM surface. Await flush() before leaving the book, then destroy(). */
type DeliveryOptions = MountDeliveryDraftsOptions & {
  api: Partial<Pick<ReturnedThreadsApi, 'previewReplyOutline' | 'chooseReplyOutlineExport'>>;
};

export function mountDeliveryDrafts({ root, scope, api, resume, errorMessage }: DeliveryOptions) {
  let delivered: (() => void) | undefined;
  const status = element('p', '', 'field-note');
  status.setAttribute('role', 'status');
  const body = element('section', '', 'review-workspace-card');
  const recovery = element('aside', '', 'review-historical-marker');
  recovery.hidden = true;
  root.replaceChildren(element('h2', '整理交付'), status, recovery, body);
  let view = resume?.view;
  let audience = resume?.audience;
  let draft: DeliveryDraft | undefined;
  let preview: AuthorOutlinePreview | ReplyOutlinePreview | undefined;
  let overview: DeliveryStatus;
  let busy = false;
  let composing = false;
  let destroyed = false;
  let offset = 0;
  let selectedOnly = false;
  const edits = new Map<HTMLTextAreaElement, Edit>();
  const merge = new Set<string>();

  function ref() {
    const { key, version, ledgerRevision } = draft!;
    return { key, version, ledgerRevision };
  }

  async function saveEdits() {
    for (const [input, change] of edits) {
      draft = await api.changeDeliveryDraft({ ref: ref(), change });
      if (edits.get(input) !== change) throw new Error('保存时又有改动，文字仍在，请再保存一次。');
      edits.delete(input);
    }
  }

  async function run(action: () => Promise<string | void>, save = true): Promise<boolean> {
    if (busy || composing || destroyed) return false;
    busy = true;
    body.inert = true;
    try {
      if (save) await saveEdits();
      if (destroyed) return false;
      const message = await action();
      if (destroyed) return false;
      status.textContent = message ?? '';
      status.className = 'field-note';
      render();
      return true;
    } catch (error) {
      if (!destroyed) {
        status.className = 'review-problem';
        status.textContent = errorMessage(error, '操作未完成。文字仍在，请核对记录后重试。');
        if (edits.size) status.append(button('读取新版并保留输入', recover));
        else if (draft) {
          preview = undefined;
          render();
          if (rendererErrorCode(error) === 'DELIVERY_EMPTY' && draft.points.length) {
            status.append(button('去选问题', () => {
              if (busy || destroyed || composing || edits.size || !status.isConnected) return;
              selectedOnly = false;
              offset = 0;
              status.textContent = '请勾选「选入交付」，再核对给作者的话。';
              render();
              body.querySelector<HTMLInputElement>('.review-finding input')?.focus();
            }));
          }
        } else if (!body.hasChildNodes()) status.append(button('重试', refresh));
      }
      return false;
    } finally {
      busy = false;
      body.inert = false;
    }
  }

  function recover() {
    void run(async () => {
      const copy = Array.from(edits.values(), edit => {
        const point = draft!.points.find(p => p.id === edit.id)!;
        const row = element('label', point.members.map(m => m.location).join('、') + ' · ' +
          labels(view!, audience!)[edit.field], 'review-field');
        const text = styleInput(document.createElement('textarea'));
        text.value = edit.text;
        text.readOnly = true;
        row.append(text);
        return row;
      });
      await open(view, audience);
      edits.clear();
      recovery.hidden = false;
      recovery.append(element('strong', '未保存的输入 · 请对照新版手动取用'), ...copy,
        button('关闭对照', () => { recovery.replaceChildren(); recovery.hidden = true; }));
    }, false);
  }

  async function open(nextView?: DeliveryView, nextAudience?: DeliveryAudience) {
    if (!recovery.hidden && (view !== nextView || audience !== nextAudience)) {
      return '请先核对未保存的输入，再关闭对照。';
    }
    if (nextView === 'proof' && nextAudience === 'author') nextAudience = undefined;
    const next = nextView && nextAudience
      ? await api.readDeliveryDraft({ ...scope, view: nextView, audience: nextAudience }) : undefined;
    if (next && (next.key.bookId !== scope.bookId || next.key.revisionId !== scope.revisionId ||
      next.key.runId !== scope.runId || next.key.view !== nextView || next.key.audience !== nextAudience)) {
      throw new Error('交付草稿与当前稿次或用途不符，请重新读取。');
    }
    overview = next?.status ?? await api.inspectDelivery(scope);
    if (view !== nextView || audience !== nextAudience) {
      offset = 0;
      selectedOnly = false;
    }
    draft = next;
    view = nextView;
    audience = nextAudience;
    preview = undefined;
    merge.clear();
  }

  function change(change: DeliveryChange) {
    void run(async () => {
      draft = await api.changeDeliveryDraft({ ref: ref(), change });
      overview = draft.status;
      preview = undefined;
      merge.clear();
      return '草稿已保存';
    });
  }

  function renderPoint(point: DeliveryPoint, index: number, locked: boolean) {
    const card = element('article', '', 'review-finding');
    const controls = element('div', '', 'review-finding-heading');
    const blocked = point.members.some(m => m.blocker);
    const { id } = point;
    controls.append(check('选入交付', point.selected, selected => change({ kind: 'select', id, selected }),
      locked || (blocked && !point.selected)));
    if (point.members.length === 1) {
      controls.append(check('参与合并', merge.has(id), on => on ? merge.add(id) : merge.delete(id), locked || blocked, true));
    } else {
      controls.append(button('还原合并', () => change({ kind: 'split', id }), locked));
    }
    controls.append(button('上移', () => change({ kind: 'move', id, direction: -1 }), locked || !index),
      button('下移', () => change({ kind: 'move', id, direction: 1 }), locked || index === draft!.points.length - 1));
    card.append(controls);
    for (const m of point.members) {
      card.append(element('p', [kinds[m.kind], m.location, m.decision].join(' · '), 'review-finding-location'));
      if (m.blocker) card.append(element('p', m.blocker, 'review-problem'));
      const result = m.check;
      if (result) {
        if (result.state === 'draft') card.append(element('p', '草稿 · 还缺' + result.missing.join('、'), 'review-finding-state'));
        if (result.state === 'omitted') card.append(element('p', '原字无法核对，本条不列入交付。', 'review-problem'));
        for (const refusal of result.refusals) card.append(element('p', refusal.message, 'review-problem'));
        if (audience === 'editorial' && view === 'outline') {
          for (const field of result.fields) if (field.key === 'premises' || field.key === 'impact') {
            card.append(element('p', field.label + '：' + (typeof field.value === 'string' ? field.value : field.value.join('、'))));
          }
        }
      }
      if (m.verifiedExcerpt) {
        card.append(element('blockquote', '原文：' + m.verifiedExcerpt, 'review-finding-quote'));
      } else card.append(element('p', m.excerptReason ?? '原文待核'));
      if (audience === 'author' && (m.verifiedExcerpt || m.includeExcerpt)) {
        card.append(check('附上这段原文', m.includeExcerpt,
          include => change({ kind: 'excerpt', memberId: m.id, include }), locked || (!!m.blocker && !m.includeExcerpt)));
      }
    }
    for (const p of point.paragraphs) {
      const label = labels(view!, audience!)[p.field];
      const row = element('label', label + (p.handEdit === null ? '' : ' · 手改已保护'), 'review-field');
      const input = styleInput(document.createElement('textarea'));
      input.value = p.handEdit ?? p.generated;
      input.readOnly = locked;
      input.rows = 2;
      input.addEventListener('compositionstart', () => { composing = true; });
      input.addEventListener('compositionend', () => { composing = false; });
      input.addEventListener('input', () => {
        edits.set(input, { kind: 'edit', id, field: p.field, text: input.value });
        preview = undefined;
        const old = body.querySelector<HTMLElement>('[data-outline-preview]');
        if (old) old.hidden = true;
        status.textContent = '有未保存的手改，按 Ctrl+Enter 保存。';
      });
      input.addEventListener('keydown', e => {
        if (e.isComposing || composing || e.keyCode === 229 || e.key !== 'Enter' || !e.ctrlKey) return;
        e.preventDefault();
        void flush();
      });
      row.append(input);
      card.append(row);
    }
    return card;
  }

  function comparison(d: DeliveryDraft) {
    const region = element('section', '', 'review-historical-marker');
    region.append(element('h3', '待刷新 · 逐段对照手改'));
    const choices = new Map<number, Choice>();
    d.comparison.forEach(({ id, location, field, generated, handEdit, proposal }, index) => {
      const grid = element('div', '', 'review-coverage');
      region.append(element('h4', location + ' · ' + labels(view!, audience!)[field]), grid);
      for (const [label, text] of [['上次生成', generated], ['你的手改', handEdit], ['新建议', proposal]] as const) {
        const column = element('div', '', 'review-coverage-card');
        column.append(element('strong', label), element('p', text || '（空）'));
        grid.append(column);
      }
      const actions = element('div', '', 'review-finding-heading filter-choices');
      for (const use of ['hand', 'proposal'] as const) {
        const option = button(use === 'hand' ? '保留手改' : '采用新建议', () => {
          choices.set(index, { id, field, use });
          for (const node of actions.querySelectorAll('button')) node.setAttribute('aria-pressed', String(node === option));
          commit.disabled = choices.size !== d.comparison.length;
        });
        option.setAttribute('aria-pressed', 'false');
        actions.append(option);
      }
      region.append(actions);
    });
    const commit = button('刷新草稿', () => change({ kind: 'refresh', ledgerRevision: d.status.ledgerRevision,
      choices: [...choices.values()] }), !!d.comparison.length);
    region.append(commit);
    return region;
  }

  function renderExport(d: DeliveryDraft, locked: boolean) {
    if (audience !== 'author' || view !== 'outline') return;
    body.append(element('p', '作者提纲已选 ' + d.points.filter(point => point.selected).length + ' 项。预览只显示给作者的内容。', 'field-note'));
    if (!locked) body.append(button('预览作者提纲', () => void run(async () => {
      preview = await api.previewAuthorOutline(ref());
    })));
    if (!locked && api.previewReplyOutline && api.chooseReplyOutlineExport) {
      body.append(button('预览可回复提纲', () => void run(async () => {
        preview = await api.previewReplyOutline!(ref());
      })));
    }
    if (preview && !locked) {
      const shown = preview;
      const reply = 'comments' in shown ? shown : null;
      const panel = element('section', '', 'review-batch-strip');
      panel.dataset.outlinePreview = '';
      panel.append(element('h3', '导出预览 · ' + preview.revisionLabel),
        element('p', '待核：' + (preview.pending.join('、') || '无') + '　依据已变：' + (preview.changed.join('、') || '无')),
        element('p', '以下为文件正文', 'field-note'));
      shown.paragraphs.forEach((paragraph, index) => {
        panel.append(element('p', paragraph));
        if (reply?.comments.some(comment => comment.to === index + 1)) panel.append(element('p', '批注 · ' + reply.prompt, 'field-note'));
      });
      panel.append(button(reply ? '另存可回复提纲…' : '另存为 DOCX…', () => void run(async () => {
        if (preview !== shown) return '内容已改，请重新预览。';
        const input = { ref: shown.ref, digest: shown.digest };
        const result = reply ? await api.chooseReplyOutlineExport!(input) : await api.chooseAuthorOutlineExport(input);
        if (result.outcome === 'cancelled') return '已取消另存。';
        await open(view, audience);
        return result.outcome === 'failed' ? '写入失败，请检查位置后重试。'
          : result.outcome === 'ambiguous' ? '结果待确认，请先核对导出记录。' : '已导出到所选位置';
      })));
      body.append(panel);
    }
    for (const receipt of d.exports) {
      const state = receipt.outcome === 'failed' ? '写入失败' : receipt.outcome === 'ambiguous' ? '结果待确认' : '已导出';
      const row = element('p', [receipt.fileName, '草稿第' + receipt.version + '版', state].join(' · '));
      if (receipt.deliveredAt) row.append(' · 已送达作者');
      else if (state === '已导出') row.append(button('记录已送达作者', () => void run(async () => {
        await api.recordAuthorDelivery({ key: d.key, exportId: receipt.exportId });
        delivered?.();
        await open(view, audience);
        return '已记录这份提纲送达作者。';
      })));
      body.append(row);
    }
  }

  function render() {
    body.replaceChildren(element('p', overview.revisionLabel + ' · 底账第' + overview.ledgerRevision + '版'),
      button('重新读取', refresh));
    if (!overview.current) body.append(element('p', '这是旧稿的意见，只可查看。请回到当前稿。', 'review-problem'));
    for (const gap of overview.gaps) body.append(element('p', '需补查 · ' + gap, 'review-problem'));
    for (const pending of overview.pending) body.append(element('p', '待核 · ' + pending, 'review-finding-state'));
    const blocked = !overview.current || !!overview.gaps.length;
    if (!blocked) {
      const actions = element('div', '', 'review-filters');
      actions.append(filterChoices({ label: '用途', choices: Object.entries(views), value: view ?? '',
        change: v => void run(() => open(v as DeliveryView, audience)) }),
      filterChoices({ label: '受众', choices: Object.entries(audiences).filter(([a]) => view !== 'proof' || a === 'editorial'), value: audience ?? '',
        change: a => void run(() => open(view, a as DeliveryAudience)) }));
      body.append(actions);
    }
    if (!draft) return;
    const stale = draft.status.ledgerRevision !== draft.ledgerRevision;
    body.append(element('h3', views[draft.key.view] + ' · ' + audiences[draft.key.audience]));
    if (draft.template) body.append(element('p', draft.template.title + ' · 模板第' + draft.template.version + '版', 'field-note'));
    if (stale && !blocked) body.append(comparison(draft));
    if (!blocked && !stale) {
      const controls = element('div', '', 'review-filters');
      controls.append(button('保存草稿', flush), button('撤销整理', () => change({ kind: 'undo' }), !draft.canUndo),
        button('合并为一个讨论点', () => change({ kind: 'merge', ids: [...merge] })));
      body.append(controls);
    }
    renderExport(draft, blocked || stale);
    const visible = draft.points.map((point, index) => ({ point, index })).filter(row => !selectedOnly || row.point.selected);
    if (offset >= visible.length) offset = 0;
    body.append(button(selectedOnly ? '显示全部' : '仅看已选', () => void run(async () => {
      selectedOnly = !selectedOnly;
      offset = 0;
    })));
    if (visible.length > pageSize) body.append(listPosition({
      label: '浏览交付条目', offset, total: visible.length, pageSize,
      change: page => void run(async () => { offset = page; }),
    }));
    if (!blocked && !visible.length) body.append(element('p', selectedOnly ? '尚未选入条目。' : '这一视图暂无条目。其他视图仍可查看。'));
    for (const { point, index } of visible.slice(offset, offset + pageSize)) body.append(renderPoint(point, index, blocked || stale));
  }

  function refresh() { return run(() => open(view, audience)); }
  function flush() {
    if (!recovery.hidden) {
      status.textContent = '请先核对未保存的输入，再关闭对照。';
      return Promise.resolve(false);
    }
    // A failed first read has no overview to render. Leave the error and retry action intact.
    if (!edits.size) return Promise.resolve(!busy && !composing && !destroyed);
    return run(async () => '草稿已保存');
  }
  return {
    ready: refresh(), refresh, flush,
    onDelivered(listener: () => void) { delivered = listener; },
    place(): Pick<DeliveryKey, 'view' | 'audience'> | undefined {
      if (destroyed || !draft) return undefined;
      return { view: draft.key.view, audience: draft.key.audience };
    },
    destroy() { destroyed = true; root.replaceChildren(); },
  };
}
