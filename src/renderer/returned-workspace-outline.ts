import { AUTHOR_FIELD_LABELS, type DeliveryRef } from '../shared/protocol/delivery-drafts.js';
import type { ConfirmReturnedOutlineInput, ReturnedOutline, ReturnedOutlineClaim } from '../shared/protocol/returned-outline.js';
import type { ReturnedRoundReview } from '../shared/protocol/returned-review.js';
import { button, node, note, problem, row, section, toggle, type ReturnPane } from './returned-workspace-controls.js';

type Selection = ConfirmReturnedOutlineInput['choices'][number];

/** A choice names a field of the exact comparison on screen. Another claim reopens the comparison and clears those choices. */
export function outlineChanges() {
  let outline: ReturnedOutline | undefined;
  const choices = new Map<string, Selection>();
  const leave = new Set<string>();
  let undo: DeliveryRef | undefined;
  function view(pane: ReturnPane, round: ReturnedRoundReview) {
    const { key: { bookId, exportId, reimportRecordId, revisionId }, run, api } = pane;
    async function open(claims: readonly ReturnedOutlineClaim[]) {
      if (!await pane.settle()) return '请先保存手改后重新打开。';
      const result = await api.openReturnedOutline({ exportId, reimportRecordId, scope: { bookId, revisionId, runId: round.reviewRunId }, claims });
      const { key } = result.ref;
      if (key.bookId !== bookId || key.revisionId !== revisionId || key.runId !== round.reviewRunId ||
          key.view !== 'outline' || key.audience !== 'author' || result.request.exportId !== exportId || result.request.reimportRecordId !== reimportRecordId) {
        throw new Error('提纲与本次返稿不符，请重新核对。');
      }
      outline = result;
      choices.clear();
      leave.clear();
      undo = undefined;
    }
    const area = section('本轮作者提纲', button('outline', '对照提纲', () => run(() => open([]))));
    if (undo) {
      const ref = undo;
      area.append(button('undo', '撤销这次刷新', () => run(async () => {
        if (!await pane.settle()) return '请先保存手改。';
        await api.changeDeliveryDraft({ ref, change: { kind: 'undo' } });
        undo = undefined;
        if (pane.current()) pane.draftChanged();
        return '已撤销这次刷新，请重新查看提纲。';
      })));
    }
    const shown = outline;
    if (!shown) return area;
    const { request, digest, points, problems } = shown;
    for (const why of problems) area.append(problem(why.detail + why.recovery));
    for (const pending of shown.status.pending) area.append(note('待核 · ' + pending));
    area.append(note('只列出受影响的讨论点。未选择的段落保留所示文字，未对上处不选入交付。'));
    if (request.claims.length) area.append(button('reset-claims', '撤回认领，重新对照', () => run(() => open([]))));
    const grouped = new Set(points.flatMap(point => point.memberIds));
    for (const point of points) {
      const { id, lastId, lock } = point;
      const changed = point.fields.filter(f => f.change !== 'none' || f.choices.length > 0);
      if (!changed.length && !point.reasons.length && !lock && point.identity !== 'claimed') continue;
      const card = node('article');
      card.append(node('strong', point.location ?? point.lastLocation ?? '讨论点'));
      if (lock) card.append(note((lock.state === 'retained' ? '尊重作者保留' : '双方共识') + ' · 已锁定 · ' + lock.appliesTo));
      for (const why of point.reasons) card.append(problem(why.detail + why.recovery));
      if (point.identity === 'claimed') card.append(note('本次手动认领'));
      if (point.outcome === 'aside') card.append(note('未对上，保留文字，不导出。'));
      if (point.outcome === 'left') card.append(note('留在上轮提纲。'));
      if (lastId && point.identity === 'unsettled' && !lock) {
        for (const candidate of point.candidates) {
          card.append(button('claim', ['认领为', candidate.location, candidate.question, candidate.excerpt].filter(Boolean).join(' · '),
            () => run(() => open([...request.claims, { lastId, toId: candidate.id }]))));
        }
      }
      if (!lock && point.outcome === 'aside' && !point.memberIds.length && !grouped.has(id)) {
        card.append(toggle('leave', '只留在上轮提纲', leave.has(id), () => run(() => {
          if (leave.has(id)) leave.delete(id);
          else {
            leave.add(id);
            for (const [key, selection] of choices) if (selection.id === id) choices.delete(key);
          }
        })));
      }
      for (const f of changed) {
        card.append(node('strong', AUTHOR_FIELD_LABELS[f.field]));
        for (const [title, text] of [['送达时', f.sent], ['上轮生成', f.generated], ['编辑手改', f.handEdit], ['本轮手改', f.current],
          ['本轮建议', f.proposal], ['保留文字', f.result]] as const) {
          if (text !== null) card.append(note(title), node('blockquote', text || '（空）'));
        }
        if (!f.choices.length || lock || leave.has(id) || problems.length) continue;
        const code = JSON.stringify([id, f.field]);
        const options = row(toggle('keep', '保留文字', !choices.has(code), () => run(() => { choices.delete(code); })));
        for (const use of f.choices) {
          options.append(toggle(use, use === 'proposal' ? '采用本轮建议' : '采用上轮文字', choices.get(code)?.use === use,
            () => run(() => { choices.set(code, { id, field: f.field, use }); })));
        }
        card.append(options);
      }
      area.append(card);
    }
    if (!problems.length) area.append(button('refresh', '确认刷新作者提纲', () => run(async () => {
      if (!await pane.settle()) return '请先保存手改后再确认。';
      outline = undefined;
      const draft = await api.confirmReturnedOutline({ request, digest, choices: [...choices.values()], leave: [...leave] });
      if (!pane.current()) return;
      if (draft.canUndo && draft.version !== shown.ref.version) {
        undo = { key: draft.key, version: draft.version, ledgerRevision: draft.ledgerRevision };
      }
      pane.draftChanged();
      return '已核对本轮作者提纲，请到整理交付查看。未导出或发送。';
    })));
    return area;
  }
  return { view };
}
