import type { ContinuationInspection, ContinuationPreview, PreviewContinuationInput } from '../shared/protocol/returned-continuation.js';
import type { ReturnedIdentityComparison, ReturnedIdentityItem } from '../shared/protocol/returned-identity.js';
import type { ReturnedPremiseItem, ReturnedPremises } from '../shared/protocol/returned-premises.js';
import { reviewChoices } from './workbench/adapters.js';
import { DECISION_LABELS } from './workbench/words.js';
import { serviceWords } from './service-wording.js';
import { operationUnconfirmed } from './operation-errors.js';
import { button, locate, node, note, problem, row, section, type ReturnPane } from './returned-workspace-controls.js';
import { outlineChanges } from './returned-workspace-outline.js';

const verdict = { same: '相同', changed: '变化', ambiguous: '有歧义', unverified: '未核实' };

function basis(pane: ReturnPane, item: ReturnedPremiseItem) {
  const area = node('div');
  if (item.state === 'unrecorded') area.append(problem('未记录依据，请重新核对。'));
  else if (item.state === 'unchanged') area.append(note('已记录的依据未变'));
  else area.append(problem('依据变化，请复核'));
  for (const change of item.changes) {
    const pair = node('div', '', 'returned-pair');
    const before = node('div'), after = node('div');
    const origin = change.anchor ?? change.before;
    before.append(note(origin ? '上稿依据 · 第 ' + origin.position + ' 段' : '上稿依据'));
    if (change.anchor) before.append(node('blockquote', change.anchor.text));
    const place = change.after;
    after.append(note(place ? '变化处 · 第 ' + place.position + ' 段' : '变化处待核'));
    if (place) {
      if ('text' in place) after.append(node('blockquote', place.text));
      else after.append(note('仅定位到段落'));
      after.append(locate(pane.store, place.blockId, '到变化处'));
    }
    pair.append(before, after);
    area.append(pair, note(change.detail + change.recovery));
  }
  return area;
}

function decisionCard(pane: ReturnPane, identity: ReturnedIdentityItem, premises: ReturnedPremiseItem | undefined) {
  const card = node('article');
  const old = identity.old;
  card.append(node('strong', old.checkLabel + (old.choice ? ' · 上轮' + DECISION_LABELS[old.choice] : '')), node('p', old.statement));
  if (old.note) card.append(note('决定说明 · ' + old.note));
  if (old.decidedAfterDelivery) card.append(note('这条决定记录于送达之后。'));
  card.append(note('原字' + verdict[identity.words] + ' · 上下文' + verdict[identity.context] + ' · 决定种类' + verdict[identity.decisionType]));
  for (const place of identity.places) {
    if (place.old) card.append(note('上稿原处 · 第 ' + place.old.position + ' 段'), node('blockquote', place.old.text));
    if (place.found) card.append(locate(pane.store, place.found.blockId, '到新稿第 ' + place.found.position + ' 段'));
    else {
      if (place.sameBlock) card.append(locate(pane.store, place.sameBlock.blockId, '查看原段落现在的位置'));
      for (const match of place.candidates) card.append(locate(pane.store, match.blockId, '可能在第 ' + match.position + ' 段'));
    }
  }
  for (const why of identity.reasons) card.append(note(why.detail + why.recovery));
  card.append(premises ? basis(pane, premises) : problem('未能核实依据，请重新核对。'));
  return card;
}

function planCard(pane: ReturnPane, preview: ContinuationPreview, start: () => void) {
  const { plan, checks } = preview;
  const card = section('这次补检', node('p', serviceWords(plan.scope)));
  for (const check of checks) {
    const item = node('article');
    item.append(node('strong', serviceWords(check.label)), note(serviceWords(check.reason)));
    if (check.reused.length) item.append(note('复用部分 · ' + check.reused.map(unit => unit.unitOrdinal + '（上轮 ' + unit.sourceUnitOrdinal + '）').join('、')));
    if (check.recomputed.length) item.append(note('重查部分 · ' + check.recomputed.join('、')));
    card.append(item);
  }
  for (const line of [...plan.steps, ...plan.reference, ...plan.adaptations]) card.append(note(serviceWords(line)));
  for (const notice of plan.bookBrief?.notices ?? []) card.append(note(notice.text));
  card.append(node('strong', '接收方与限制'), node('p', serviceWords(plan.send)), note(serviceWords(plan.usage)));
  if (plan.estimate) card.append(note(plan.estimate.sentence));
  const waiting = pane.store.get().workspace?.connectivity === 'offline';
  card.append(button('launch', waiting ? '保存补检，联网后开始' : '开始补检', start));
  return card;
}

/** `reviews` runs newest first through every revision of this return. Only a review of the latest one is this round; the rest are history. */
const roundOf = ({ link, key }: ReturnPane) => link.reviews.find(review => review.revisionId === key.revisionId);

export class ContinuationUnconfirmed extends Error {
  constructor(cause: unknown) {
    super('补检结果尚未核实。请先查看审阅任务，未确认前不会自动重发。', { cause });
  }
}

/** Eligibility and coverage belong to the continuation. Local similarity or a reply never enables a write. */
export function rechecks() {
  let inspection: ContinuationInspection | undefined;
  let comparison: { text: ReturnedIdentityComparison; basis: ReturnedPremises } | undefined;
  let preview: { input: PreviewContinuationInput; result: ContinuationPreview } | undefined;
  let outline = outlineChanges();
  let planning = false;

  async function inspect(pane: ReturnPane) {
    const { key, api } = pane;
    const round = roundOf(pane);
    inspection = undefined;
    comparison = undefined;
    preview = undefined;
    outline = outlineChanges();
    if (!await pane.settle()) throw new Error('请先保存稿件和手改，再复核决定。');
    const request = { ...key, ...(round ? { reviewRunId: round.reviewRunId } : {}) };
    const origin = pane.store.get().returns?.returns.find(record => record.reimportRecordId === key.reimportRecordId);
    let current: ContinuationInspection | undefined;
    if (origin?.lineageConfirmed) {
      try {
        current = await api.inspectContinuation(request);
      } catch (error) {
        if (pane.store.host.errorCode(error) !== 'RETURNED_UNPROVEN' || !pane.current()) throw error;
      }
    }
    if (!current) {
      // The editor's confirmation can support comparison and the outline without authorizing a recheck.
      const mismatch = new Error('对照结果与本书返稿不符，请重新读取记录。');
      const text = await api.compareReturned(request);
      if (text.status === 'refused') throw new Error(text.reason + text.recovery);
      if (!pane.current() || text.bookId !== key.bookId || text.delivered.exportId !== key.exportId ||
          text.returned.reimportRecordId !== key.reimportRecordId || text.returned.revisionId !== key.revisionId) throw mismatch;
      const { ledgerId, revision } = text.delivered.ledger;
      const evidence = await api.readReturnedPremises({ bookId: key.bookId, ledgerId, revision, targetRevisionId: key.revisionId });
      if (evidence.key.bookId !== key.bookId || evidence.key.ledgerId !== ledgerId || evidence.revision !== revision || evidence.targetRevisionId !== key.revisionId) throw mismatch;
      comparison = { text, basis: evidence };
      return;
    }
    if (current.delivered.exportId !== key.exportId || current.returned.reimportRecordId !== key.reimportRecordId ||
        current.returned.revisionId !== key.revisionId || current.returned.ledger?.reviewRunId !== round?.reviewRunId ||
        current.returned.ledger?.ledgerId !== round?.ledgerId) throw new Error('这轮审阅已有变化，原记录保留。请重新读取。');
    inspection = current;
  }

  async function plan(pane: ReturnPane, confirm?: string) {
    preview = undefined;
    planning = true;
    if (!await pane.settle()) return '稿件或手改尚未保存，请先处理。';
    const request = await pane.store.continuationRequest(confirm);
    if (!request || !pane.current()) return;
    const input = { ...pane.key, ...reviewChoices(request) };
    const result = await pane.api.previewContinuation(input);
    if (!result.plan.startReceipt || !result.plan.send || !result.checks.length) throw new Error('未能核实补检计划和接收方，请重新查看。');
    preview = { input, result };
  }

  async function launch(pane: ReturnPane, shown: NonNullable<typeof preview>) {
    const { store, api } = pane;
    if (preview !== shown) return '请重新查看补检计划并核对是否已开始。';
    if (!await pane.settle()) return '稿件或手改尚未保存，没有开始补检。';
    const request = await store.continuationRequest();
    if (!request || !pane.current() || JSON.stringify({ ...pane.key, ...reviewChoices(request) }) !== JSON.stringify(shown.input)) {
      preview = undefined;
      return '委托已经变化，请重新查看补检计划。';
    }
    const previewed = shown.result.plan.startReceipt;
    const slot = 'launch:' + pane.link.confirmationId + ':' + previewed;
    const clientCommandId = store.draft(slot) || crypto.randomUUID();
    store.setDraft(slot, clientCommandId);
    preview = undefined;
    const launched = await api.launchContinuation({ ...shown.input, previewed, clientCommandId }).catch((error: unknown) => {
      const code = store.host.errorCode(error);
      if (code && !operationUnconfirmed(code)) throw error;
      throw new ContinuationUnconfirmed(error);
    });
    if (!pane.current()) return;
    store.acceptContinuation(launched);
    store.setDraft(slot, '');
    pane.focusTitle();
  }

  function view(pane: ReturnPane) {
    const { store, key, run } = pane;
    const { full, plan: offer } = store.get();
    const checks = section('旧决定与补检', button('inspect', '对照文字与依据', () => run(() => inspect(pane))));
    const round = roundOf(pane);
    if (comparison) {
      const { text, basis } = comparison;
      checks.append(problem('来源关系未核实，只能对照和整理提纲。不能沿用决定或启动补检。'));
      for (const gap of text.trace.gaps) checks.append(note(gap.detail));
      for (const item of text.items) {
        const { subject } = item.old;
        checks.append(decisionCard(pane, item, basis.items.find(p => p.subject.kind === subject.kind && p.subject.id === subject.id)));
      }
      return round && text.returned.ledger?.ledgerId === round.ledgerId ?
        [checks, outline.view(pane, round)] : [checks];
    }
    const result = inspection;
    if (!result) return [checks];
    const { returned, delivered, decisions, affected, coverage } = result;
    const affectedAt = (places: readonly number[]) => places.length ? '第 ' + places.join('、') + ' 段' : '没有列出的段落';
    checks.append(note('上稿涉及' + affectedAt(affected.before)), note('新稿涉及' + affectedAt(affected.after)));
    if (!decisions.length) checks.append(note('上轮没有留下决定。'));
    for (const decision of decisions) {
      const card = decisionCard(pane, decision.identity, decision.premises);
      card.append(node('p', decision.reason + decision.next));
      checks.append(card);
      if (decision.state === 'eligible' && round) card.append(button('carry', '沿用上轮', () => run(async () => {
        if (inspection !== result || !await pane.settle()) return '请先核对最新决定和未保存的改动。';
        await pane.api.carryContinuation({ ...key, reviewRunId: round.reviewRunId, subject: decision.identity.old.subject,
          expectedOldRevision: delivered.ledger.revision, expectedRevision: returned.ledger!.revision, clientCommandId: crypto.randomUUID() });
        if (!pane.current()) return;
        await store.refresh();
        if (pane.current()) await inspect(pane);
        return '已写入新稿底账，原决定保留。';
      })));
    }
    for (const gap of coverage?.gaps ?? []) checks.append(problem([gap.checkLabel, gap.chapterTitles.join('、'), gap.reason, gap.resumeLabel].join(' · ')));
    checks.append(node('p', serviceWords(result.next)));
    if (round && coverage?.complete && coverage.deliverable && !coverage.gaps.length) {
      return [checks, outline.view(pane, round)];
    }
    if (full && (full.state === 'running' || full.state === 'waiting')) {
      checks.append(note('已有审阅在进行，请在审阅任务中查看进度。'));
    } else {
      checks.append(row(button('plan', '查看补检计划', () => run(() => plan(pane))),
        button('commission', '核对简报、模型和限额', () => { store.show('tasks', 'commission'); pane.focusTitle(); })));
      if (planning && offer?.state === 'needs-confirmation') {
        checks.append(problem(offer.message), button('no-chapters', '确认没有章名', () => run(() => plan(pane, offer.manuscript!)), !offer.manuscript));
      } else if (planning && offer?.state === 'blocked') {
        for (const issue of offer.problems) checks.append(problem(issue.message), ...(issue.blockId ? [locate(store, issue.blockId)] : []));
        checks.append(button('reimport', '重新导入…', () => store.host.reimport()));
      }
    }
    const shown = preview;
    return shown ? [checks, planCard(pane, shown.result, () => run(() => launch(pane, shown)))] : [checks];
  }
  return { view };
}
