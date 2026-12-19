import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { manuscriptWorkbench } from '../../src/renderer/manuscript-workbench.js';
import { installMiniDom, type MiniElement } from '../support/mini-dom.js';
import { installPreactDom } from '../support/preact-dom.js';
import { settled } from '../support/review-workbench.js';
import { openDesk, returnedBook } from '../support/returned-workspace.js';
import type { RendererApi } from '../../src/shared/protocol.js';

let restore: () => void;
let book: Awaited<ReturnType<typeof returnedBook>>;
beforeEach(async () => { restore = installMiniDom(); installPreactDom(); book = await returnedBook(); });
afterEach(async () => { restore(); await book.close(); });

it('refuses a stale hand edit, keeps the unsaved words beside the actual draft, then recovers after a new read', async () => {
  const { scope, ref, point, key } = await book.firstRound();
  const api = book.api(scope.bookId);
  const root = document.createElement('div');
  const part = manuscriptWorkbench(api).mountDelivery(root, scope, { view: 'outline', audience: 'author' });
  expect(await part.ready).toBe(true);
  const field = Array.from(root.querySelectorAll('textarea')).find(input => input.value === '旧账的去向')!;
  field.value = '手改仍在';
  (field as unknown as MiniElement).dispatchEvent({ type: 'input' });
  await api.changeDeliveryDraft({ ref: ref(), change: { kind: 'edit', id: point.id, field: 'topic', text: '已保存的新版' } });
  expect(await part.flush()).toBe(false);
  expect(field.value).toBe('手改仍在');
  const click = (name: string) => Array.from(root.querySelectorAll('button')).find(button => button.textContent === name)!.click();
  click('读取新版并保留输入');
  await settled();
  expect(await part.flush()).toBe(false);
  expect(Array.from(root.querySelectorAll('textarea')).map(input => input.value)).toEqual(expect.arrayContaining(['手改仍在', '已保存的新版']));
  click('关闭对照');
  expect(await part.flush()).toBe(true);
  part.destroy();
  await book.reopen();
  const saved = await book.api(scope.bookId).readDeliveryDraft(key);
  expect(saved.points.find(p => p.id === point.id)!.paragraphs.find(p => p.field === 'topic')!.handEdit).toBe('已保存的新版');
}, 60000);

type Seat = Awaited<ReturnType<typeof book.firstRound>>['seat'];
async function sendOutline(api: RendererApi, seat: Seat) {
  const { desk, root, press } = await openDesk(api, seat);
  try {
    for (const step of ['整理交付', '初审提纲', '作者', '预览可回复提纲', '另存可回复提纲…']) await press(step);
    await vi.waitFor(() => expect(root.textContent).toContain('记录已送达作者'));
    expect((await api.inspectReturnedReview({ bookId: seat.bookId })).deliveries).toHaveLength(0);
    await press('记录已送达作者');
    expect((await api.inspectReturnedReview({ bookId: seat.bookId })).deliveries).toHaveLength(1);
    expect(await desk.settle()).toBe(true);
    await book.answerFile();
  } finally { desk.destroy(); }
}

async function answerAndCheck(api: RendererApi, seat: Seat) {
  const page = await openDesk(api, seat);
  const { desk, press, type, find, root } = page;
  try {
    for (const step of ['对照上稿', 'delivery', 'return', 'preview-link']) await press(step);
    expect(find('receive')).toBeNull();
    await press('confirm-link');
    await press('receive');
    expect(root.textContent).toContain('我希望保留这段。');
    await press('author');
    await press('agreement');
    expect(find('agree')).toBeNull();
    type('scope', '第三章旧账');
    await press('propose');
    await press('agree');
    expect(root.textContent).toContain('请选择已认领的作者回复');
    const source = root.querySelector<HTMLSelectElement>('.returned-workspace select')!;
    source.selectedIndex = 1;
    await press('agree');
    expect(root.textContent).toContain('已锁定');
    expect((await api.inspectReturnedReview({ bookId: seat.bookId })).confirmations[0]?.state).toBe('standing');
    expect(await desk.settle()).toBe(true);
  } finally { desk.destroy(); }
}

it('preserves a confirmed agreement and the original delivery when the editor withdraws a mistaken return', async () => {
  const { seat } = await book.firstRound();
  const { bookId } = seat;
  const api = book.api(bookId);
  await sendOutline(api, seat);
  await book.reimport(bookId);
  await answerAndCheck(api, seat);
  await book.reopen();
  const reopened = book.api(bookId);
  const { desk, press, find, root } = await openDesk(reopened, seat);
  try {
    await press('对照上稿');
    await press('exchanges');
    await press('agreement');
    expect(root.textContent).toContain('已锁定');
    const detail = root.querySelector<HTMLDetailsElement>('.returned-workspace details')!;
    detail.open = true;
    const text = detail.querySelector('textarea')!;
    text.value = '核对后发现另有一份修改稿';
    (text as unknown as MiniElement).dispatchEvent({ type: 'input' });
    await press('withdraw');
    expect(find('receive')).toBeNull();
    expect((await reopened.inspectReturnedReview({ bookId })).confirmations[0]?.state).toBe('withdrawn');
    const { deliveries } = await reopened.inspectReturnedReview({ bookId });
    expect(deliveries).toHaveLength(1);
    const { revisionId, reviewRunId } = deliveries[0]!;
    expect(await reopened.listLockedAgreements({ bookId, revisionId, runId: reviewRunId })).toHaveLength(1);
    expect((await reopened.listReturnedReplies({ bookId }))[0]?.source).toEqual({ kind: 'author' });
  } finally { desk.destroy(); }
}, 60000);

async function startCheck(api: RendererApi, seat: Seat, shown = '复用部分') {
  const page = await openDesk(api, seat);
  const { desk, press, root, find } = page;
  try {
    await press('对照上稿');
    await press('inspect');
    expect(find('carry')).toBeNull();
    expect(find('outline')).toBeNull();
    await press('plan');
    expect(root.textContent).toContain(shown);
    expect(page.started).toBe('');
    await press('launch');
    expect(page.started).not.toBe('');
    return page.started;
  } finally { desk.destroy(); }
}

async function carryAfterReopening(seat: Seat, reviewRunId: string) {
  const { bookId } = seat, api = book.api(bookId);
  const { desk, press, type, find } = await openDesk(api, seat);
  try {
    for (const step of ['返稿对照', 'exchanges', 'agreement', 'inspect']) await press(step);
    expect(find('carry')).toBeNull();
    type('reason', '与作者重新讨论');
    await press('reopen');
    await press('inspect');
    await press('carry');
    expect(find('carry')).toBeNull();
    const next = await api.inspectReviewLedger({ bookId, reviewRunId, revision: null });
    const carried = next!.ledger.judgments.find(j => j.decision?.carriedFrom);
    const { confirmations } = await api.inspectReturnedReview({ bookId });
    expect(carried?.decision?.carriedFrom?.confirmationId).toBe(confirmations[0]!.confirmationId);
  } finally { desk.destroy(); }
}

it('takes a delivered reply file through reimport, a sourced agreement, a real recheck and a reversible draft on the next ledger', async () => {
  const { seat } = await book.firstRound();
  const { bookId } = seat;
  const api = book.api(bookId);
  await sendOutline(api, seat);
  const result = await book.reimport(bookId);
  await answerAndCheck(api, seat);
  const reviewRunId = await startCheck(api, seat);
  await book.session.driver.drive(reviewRunId);
  await book.reopen();
  const reopened = book.api(bookId);
  const page = await openDesk(reopened, seat);
  const { desk, press, root, find } = page;
  try {
    await press('返稿对照');
    expect(find('review')?.textContent).toBe('查看本轮审阅');
    await press('exchanges');
    await press('agreement');
    expect(root.textContent).toContain('已锁定');
    await press('inspect');
    expect(find('carry')).toBeNull();
    await press('outline');
    expect(root.textContent).toContain('旧账的去向');
    expect(find('proposal')).toBeNull();
    await press('refresh');
    const key = { bookId, revisionId: result.resultingRevisionId!, runId: reviewRunId, audience: 'author' as const, view: 'outline' as const };
    const draft = () => reopened.readDeliveryDraft(key);
    const hand = async () => (await draft()).points.some(point => point.paragraphs.some(p => p.handEdit === '旧账的去向'));
    expect(await hand()).toBe(true);
    await press('undo');
    expect(await hand()).toBe(false);
    await press('outline');
    await press('refresh');
    expect(await desk.settle()).toBe(true);
  } finally { desk.destroy(); }
  await book.reopen();
  const saved = await book.api(bookId).readDeliveryDraft({ bookId, revisionId: result.resultingRevisionId!, runId: reviewRunId, audience: 'author', view: 'outline' });
  expect(saved.points.some(point => point.paragraphs.some(p => p.handEdit === '旧账的去向'))).toBe(true);
  expect(saved.exports).toHaveLength(0);
  await carryAfterReopening(seat, reviewRunId);
}, 60000);

it('plans the newly saved manuscript on its own after an earlier recheck, and leaves that recheck to its own revision', async () => {
  const { seat } = await book.firstRound();
  const { bookId } = seat;
  const api = book.api(bookId);
  await sendOutline(api, seat);
  await book.reimport(bookId);
  await answerAndCheck(api, seat);
  const earlier = await startCheck(api, seat);
  await book.session.driver.drive(earlier);
  const link = async () => (await api.inspectReturnedReview({ bookId })).confirmations[0]!;
  const ledger = async (reviewRunId: string) => (await api.inspectReviewLedger({ bookId, reviewRunId, revision: null }))!.ledger;
  const before = await link(), open = await ledger(earlier);
  expect(before.reviews).toMatchObject([{ reviewRunId: earlier, revisionId: before.latestRevisionId }]);
  await book.session.store.wholeReview('decideReviewLedger', { bookId, ledgerId: open.key.ledgerId, expectedRevision: open.revision,
    clientCommandId: randomUUID(), subject: { kind: 'judgment', id: open.judgments[0]!.judgmentId }, choice: 'reject', note: '只对上一稿说的话' }, false);
  const kept = await ledger(earlier);

  // Typing alone is not a revision: the earlier round still stands for the saved text, and nothing is compared against the draft.
  book.edit(seat, '门被重新锁好。', '后来，');
  const page = await openDesk(api, seat);
  try {
    await page.press('返稿对照');
    await page.press('inspect');
    expect(page.root.textContent).toContain('当前稿与确认的返稿稿次不同');
    expect(page.find('plan')).toBeNull();
  } finally { page.desk.destroy(); }

  await book.save(seat);
  const saved = await link();
  expect(saved).toMatchObject({ state: 'standing', reviews: [{ reviewRunId: earlier, revisionId: before.latestRevisionId }] });
  expect(saved.latestRevisionId).not.toBe(before.latestRevisionId);
  const key = { bookId, exportId: saved.exportId, reimportRecordId: saved.reimportRecordId, revisionId: saved.latestRevisionId };
  await expect(api.inspectContinuation({ ...key, reviewRunId: earlier })).rejects.toMatchObject({ code: 'RETURNED_MISMATCH' });

  // The unreviewed manuscript gets a plan. No decision, outline or delivery of the earlier round is offered for it.
  const planned = await openDesk(api, seat);
  try {
    for (const step of ['对照上稿', 'inspect']) await planned.press(step);
    for (const name of ['carry', 'outline', 'drafts']) expect(planned.find(name), name).toBeNull();
    expect(planned.root.textContent).not.toContain('只对上一稿说的话');
  } finally { planned.desk.destroy(); }
  const later = await startCheck(api, seat, '重查部分');
  expect(later).not.toBe(earlier);
  await book.session.driver.drive(later);
  await book.reopen();

  const reopened = book.api(bookId);
  expect((await reopened.inspectReturnedReview({ bookId })).confirmations[0]!.reviews).toMatchObject([
    { reviewRunId: later, revisionId: key.revisionId }, { reviewRunId: earlier, revisionId: before.latestRevisionId }]);
  const { desk, press, find } = await openDesk(reopened, seat);
  try {
    for (const step of ['返稿对照', 'inspect']) await press(step);
    expect(find('plan')).toBeNull();
    for (const step of ['outline', 'refresh']) await press(step);
  } finally { desk.destroy(); }
  const draft = (revisionId: string, runId: string) => reopened.readDeliveryDraft({ bookId, revisionId, runId, audience: 'author', view: 'outline' });
  expect((await draft(key.revisionId, later)).points.some(point => point.paragraphs.some(p => p.handEdit === '旧账的去向'))).toBe(true);
  await expect(draft(before.latestRevisionId, earlier)).rejects.toThrow('稿件之后有改动');

  // The new ledger starts undecided, and the earlier one can still be read against its own text with what was said there.
  const now = (await reopened.inspectReviewLedger({ bookId, reviewRunId: later, revision: null }))!.ledger;
  expect(now.judgments.length).toBeGreaterThan(0);
  expect(now.judgments.every(judgment => judgment.decision === null)).toBe(true);
  const past = (await reopened.inspectReviewLedger({ bookId, reviewRunId: earlier, revision: null }))!.ledger;
  // The edit itself may mark items there for another look; it adds and changes no decision.
  expect(past.judgments.map(({ judgmentId, decision }) => [judgmentId, decision])).toEqual(kept.judgments.map(({ judgmentId, decision }) => [judgmentId, decision]));
  expect(past.judgments[0]!.decision).toMatchObject({ choice: 'reject', note: '只对上一稿说的话' });
  expect(await reopened.compareReturned({ ...key, revisionId: before.latestRevisionId, reviewRunId: earlier }))
    .toMatchObject({ status: 'compared', returned: { revisionId: before.latestRevisionId, ledger: { reviewRunId: earlier } } });
}, 60000);
