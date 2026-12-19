import type { ReturnedConfirmation, ReturnedLinkPreview, ReturnedReviewView } from '../shared/protocol/returned-review.js';
import type { WorkbenchStore } from './workbench/store.js';
import { returnTime, button, field, node, note, problem, row, safeProblem, section, toggle, type Action, type ReturnPane } from './returned-workspace-controls.js';
import { exchanges } from './returned-workspace-exchanges.js';
import { ContinuationUnconfirmed, rechecks } from './returned-workspace-checks.js';

type Host = Pick<ReturnPane, 'focusTitle' | 'draftChanged'> & { settleParts(): Promise<boolean> };

/** One Book, inside the Tasks tab. No working copy of a confirmation: every opening starts with the Book's saved records. */
export function mountReturnedWorkspace(root: HTMLElement, store: WorkbenchStore, api: ReturnPane['api'], host: Host) {
  const { bookId } = store.options.scope;
  const status = node('p', '', 'workbench-note'), body = node('div', '', 'workbench-surface');
  status.setAttribute('role', 'status');
  status.tabIndex = -1;
  root.replaceChildren(node('h3', '对照上稿', 'workbench-title'), status, body);
  let busy = false, composing = false, destroyed = false;
  let verified = false;
  let sent = '', back = '', chosen: string | undefined;
  let preview: ReturnedLinkPreview | undefined;
  let exchange = exchanges();
  let checks = rechecks();
  const invalidate = () => { checks = rechecks(); };
  const current = () => !destroyed;
  root.addEventListener('compositionstart', () => { composing = true; });
  root.addEventListener('compositionend', () => { composing = false; });

  function run(action: Action) {
    if (destroyed || busy || composing) return;
    busy = true;
    const focus = document.activeElement;
    const controls = Array.from(body.querySelectorAll('button'));
    const index = controls.findIndex(item => item === focus);
    body.inert = true;
    body.setAttribute('aria-busy', 'true');
    status.textContent = '正在核对…';
    status.className = 'workbench-note';
    void (async () => {
      try {
        const message = await action();
        if (destroyed) return;
        render();
        status.textContent = message ?? '';
      } catch (error) {
        if (destroyed) return;
        status.className = 'workbench-problem';
        status.textContent = safeProblem(store, error);
        const code = store.host.errorCode(error);
        if (code === 'REVIEW_PREVIEW_CHANGED' || code === 'RETURN_OUTLINE_STALE') {
          render();
        } else if (error instanceof ContinuationUnconfirmed || (code && /STALE|MISMATCH|CONFLICT|CHANGED|NOT_ALLOWED|UNCONFIRMED/u.test(code))) {
          preview = undefined;
          invalidate();
          render();
        }
        status.append(button('retry', '重读记录', () => run(reload)));
      } finally {
        busy = false;
        body.inert = false;
        body.setAttribute('aria-busy', 'false');
        if (!destroyed && !root.hidden && index >= 0 && (document.activeElement === document.body || document.activeElement === focus)) {
          const next = body.querySelectorAll('button')[index];
          if (next && !next.disabled && next.dataset.returned === controls[index]?.dataset.returned) next.focus({ preventScroll: true });
          else (status.textContent ? status : root).focus();
        }
      }
    })();
  }

  async function settle() {
    if (!await store.host.settle() || !current() || !await host.settleParts()) return false;
    return current();
  }
  function select(id?: string) {
    chosen = id;
    sent = back = '';
    preview = undefined;
    exchange = exchanges();
    invalidate();
  }
  function use(records: ReturnedReviewView, id?: string) {
    verified = false;
    try { store.useReturns(records); }
    catch (error) { body.replaceChildren(); throw error; }
    verified = true;
    const revision = store.get().workspace?.manuscript?.revisionId;
    const saved = records.confirmations.find(c => c.confirmationId === id)
      ?? records.confirmations.find(c => c.state === 'standing' && c.latestRevisionId === revision);
    select(saved?.confirmationId);
  }
  async function reload() {
    verified = false;
    body.replaceChildren();
    await store.refresh();
    if (destroyed) return;
    const records = await api.inspectReturnedReview({ bookId });
    if (!destroyed) use(records, chosen);
  }
  function render() {
    const records = store.get().returns;
    if (!verified || !records) return;
    const link = records.confirmations.find(c => c.confirmationId === chosen);
    const actions = row(button('read', '重新读取', () => run(reload)),
      button('tasks', '审阅任务', () => { store.show('tasks', store.get().full ? 'progress' : 'commission'); host.focusTitle(); }));
    const ledger = store.get().ledger;
    const round = link?.reviews.find(review => review.revisionId === link.latestRevisionId);
    const canDeliver = ledger?.delivery.deliverable && ledger.freshness.state === 'current' && !ledger.gaps.length;
    if (store.host.mountDelivery && canDeliver && (!round || round.ledgerId === ledger.key.ledgerId)) {
      actions.append(button('drafts', '整理交付', () => { store.deliver(); host.focusTitle(); }));
    }
    body.replaceChildren(actions);
    if (records.confirmations.length) {
      const history = section('历次对照');
      const states = { standing: '已确认', doubtful: '需核对', withdrawn: '已撤回' };
      for (const c of records.confirmations) {
        const origin = records.deliveries.find(d => d.exportId === c.exportId);
        const result = records.returns.find(r => r.reimportRecordId === c.reimportRecordId);
        history.append(toggle('history', [states[c.state], result?.fileName ?? '原返稿', origin?.fileName ?? '原送达', returnTime(c.confirmedAt)].join(' · '),
          link === c, () => run(() => select(c.confirmationId))));
      }
      history.append(button('pair', '核对另一份返稿', () => run(() => select())));
      body.append(history);
    }
    if (!link) {
      body.append(pair(records));
      return;
    }
    const delivery = records.deliveries.find(item => item.exportId === link.exportId);
    const returned = records.returns.find(item => item.reimportRecordId === link.reimportRecordId);
    const summary = section('送达与返稿', note(delivery ? delivery.revisionLabel + ' · ' + delivery.fileName + ' · ' + returnTime(delivery.deliveredAt) : '未找到原送达记录'),
      note(returned ? returned.revisionLabel + ' · ' + returned.fileName + ' · ' + returnTime(returned.importedAt) : '未找到原返稿记录'));
    body.append(summary);
    if (link.problem) summary.append(problem(link.problem.detail + link.problem.recovery));
    if (link.state === 'withdrawn') {
      summary.append(note('已撤回。' + (link.withdrawn?.reason ?? '') + ' 原决定、协商和手改仍在。请另选记录核对。'));
      return;
    }
    summary.append(withdraw(link));
    if (link.state !== 'standing' || link.problem || !delivery || !returned) {
      summary.append(note('确认暂不能使用，原记录保留。请核对稿次或撤回后重新选择。'));
      return;
    }
    if (round) summary.append(note('这份返稿已有审阅记录，可以接着查看本轮进度和结果。'),
      button('review', '查看本轮审阅', () => store.host.openRun(round.reviewRunId)));
    if (!returned.lineageConfirmed) summary.append(note('来源关系尚待核实。核实前只能对照，不能沿用决定或启动补检。'));
    const key = { bookId, exportId: link.exportId, reimportRecordId: link.reimportRecordId, revisionId: link.latestRevisionId };
    const pane: ReturnPane = { ...host, api, store, run, current, settle, link, key, invalidate };
    body.append(exchange.view(pane));
    if (key.revisionId !== store.get().workspace?.manuscript?.revisionId) {
      body.append(problem('这是另一稿的往来记录，保留原决定和手改。请核对当前稿后再补检。'));
    } else body.append(...checks.view(pane));
  }

  function pair(records: ReturnedReviewView) {
    if (!records.deliveries.length || !records.returns.length) {
      const area = section('核对送达与返稿');
      if (!records.deliveries.length) {
        area.append(note(records.returns.length ? '已有返稿，未找到本书送达记录。请先核对图书，返稿属于其他书时请回书库打开对应图书。' : '本书还没有送达记录。'),
          note('完成全面审阅后，在「整理交付」中另存可回复提纲。实际送达作者后，再记录已送达。'));
      }
      if (!records.returns.length) {
        area.append(note(records.deliveries.length ? '提纲已送达，尚未导入返稿。收到作者返稿后，请将它作为本书新版本导入。' : '收到作者返稿后，可在这里导入本书新版本。'),
          button('import', '导入返稿…', () => store.host.reimport('return')));
      }
      area.append(note('来源未核实前，不能沿用决定或启动补检。'));
      return area;
    }
    const area = section('确认这次返稿答复的是哪份提纲', note('尚未确认。两份记录各自保留，请分别选择，再核对关系。'));
    area.append(node('strong', '已送达作者'));
    for (const d of records.deliveries) {
      area.append(toggle('delivery', [d.fileName, d.revisionLabel, returnTime(d.deliveredAt)].join(' · '), d.exportId === sent,
        () => run(() => { sent = d.exportId; preview = undefined; })));
    }
    area.append(node('strong', '重新导入的稿件'));
    for (const r of records.returns) {
      area.append(toggle('return', [r.fileName, r.revisionLabel, returnTime(r.importedAt)].join(' · '), r.reimportRecordId === back,
        () => run(() => { back = r.reimportRecordId; preview = undefined; })));
    }
    const revisionId = records.returns.find(record => record.reimportRecordId === back)?.revisionId;
    area.append(button('preview-link', '核对这两份记录', () => run(async () => {
      if (!revisionId || !await settle()) return '请先保存当前稿件，再核对返稿。';
      const result = await api.previewReturnedLink({ bookId, exportId: sent, reimportRecordId: back, revisionId });
      const key = result.key;
      if (key.bookId !== bookId || key.exportId !== sent || key.reimportRecordId !== back || key.revisionId !== revisionId) {
        throw new Error('核对结果与所选稿件不符，原记录仍在，请重新读取。');
      }
      preview = result;
    }), !sent || !back || !revisionId));
    const checked = preview;
    if (!checked) return area;
    for (const why of checked.problems) area.append(problem(why.detail + why.recovery));
    if (checked.standing) area.append(note('这份返稿已有确认，请在历次对照中核对。如需更正，先撤回原关系。'));
    if (checked.problems.length || checked.standing) return area;
    for (const doubt of checked.doubts) area.append(problem(doubt.detail));
    area.append(button('confirm-link', checked.doubts.length ? '已核实以上疑点，确认对应' : '确认这次对应', () => run(async () => {
      if (!await settle()) return '稿件尚未保存，请处理后再确认。';
      const result = await api.confirmReturnedLink({ ...checked.key, clientCommandId: crypto.randomUUID(), doubts: checked.doubts.map(d => d.code) });
      if (!current()) return;
      const saved = result.confirmations.find(c => c.state === 'standing' && c.reimportRecordId === back && c.exportId === sent);
      use(result, saved?.confirmationId);
      return saved ? '已确认。旧决定、回复和草稿分别保留。' : '还没有读到有效的确认。请重新核对记录。';
    })));
    return area;
  }
  function withdraw(link: ReturnedConfirmation) {
    const details = node('details');
    const reason = field(store, 'withdraw:' + link.confirmationId, '撤回原因');
    details.append(node('summary', '更正对应关系'), reason.el, button('withdraw', '撤回本次确认', () => run(async () => {
      if (!reason.read()) return '请写明撤回原因。';
      const records = await api.withdrawReturnedLink({ bookId, confirmationId: link.confirmationId, clientCommandId: crypto.randomUUID(), reason: reason.read() });
      if (!current()) return;
      reason.clear();
      use(records, link.confirmationId);
      return '原决定、协商和草稿仍在，请核对撤回记录。';
    })));
    return details;
  }

  return {
    open: () => run(reload),
    flush() {
      if (busy || composing) store.host.setStatus('返稿正在核对或输入中，请完成后再离开。', 'busy');
      return !busy && !composing;
    },
    destroy() { destroyed = true; root.replaceChildren(); },
  };
}
