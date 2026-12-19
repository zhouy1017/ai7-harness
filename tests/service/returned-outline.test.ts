import * as catalogue from '../../src/service/editorial-content/catalogue.js';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DeliveryChange } from '../../src/shared/protocol/delivery-drafts.js';
import type { ConfirmReturnedOutlineInput, ReturnedOutline, ReturnedOutlinePoint, ReturnedOutlineRequest } from '../../src/shared/protocol/returned-outline.js';
import type { ReturnedOutlinePorts } from '../../src/service/returned/outline.js';
import { DEBT, FIRST, KEY, OutlineWorld, TOWN, type Raised } from '../support/returned-outline.js';
import type { Passage, Round } from '../support/returned-identity.js';
import { createServiceTestRoots, type ServiceTestRoots } from '../support/temp-data-root.js';

// Two real rounds of one invented manuscript (Issue #1909): the read-through, ledger, outline, DOCX, delivery, reimport and Author
// Agreement Record are the product's own. No test asks a model or opens a window.
let roots: ServiceTestRoots;
let world: OutlineWorld;
beforeEach(async () => { roots = await createServiceTestRoots('ai7-returned-outline-'); world = await OutlineWorld.open(roots); });
afterEach(async () => { vi.restoreAllMocks(); await world?.close(); await roots.dispose(); });

const LAST = '全文完。';
const code = (value: string) => expect.objectContaining({ code: value });
const open = (request: ReturnedOutlineRequest) => world.outlines().open(request);
const confirm = (view: ReturnedOutline, choices: ConfirmReturnedOutlineInput['choices'] = [], leave: readonly string[] = []) =>
  world.outlines().confirm({ request: view.request, digest: view.digest, choices, leave });
const pointOf = (view: ReturnedOutline, lastId: string): ReturnedOutlinePoint => view.points.find((point) => point.lastId === lastId)!;
const states = (point: ReturnedOutlinePoint) => point.fields.map(({ change }) => change);
const words = (round: Round, id: string) => world.draft(round).points.find((point) => point.id === id)!.paragraphs.map(({ generated, handEdit }) => handEdit ?? generated);
const codes = (point: ReturnedOutlinePoint) => point.reasons.map((reason) => reason.code);
const versions = () => world.db.prepare('SELECT draft_id, canonical_json FROM delivery_draft_versions ORDER BY rowid').all();
const history = () => world.db.prepare(`SELECT (SELECT count(*) FROM delivery_draft_versions) drafts, (SELECT count(*) FROM author_outline_deliveries) deliveries,
  (SELECT count(*) FROM review_ledger_revisions) ledgers, (SELECT count(*) FROM manuscript_revisions) manuscripts`).get()!;

/** Round one with three judgements: the first two are written for the author and selected. */
async function prepared(decided: readonly Raised[] = [KEY, TOWN, DEBT]) {
  const first = await world.review([KEY, TOWN, DEBT]);
  world.decide(first, ...decided);
  const key = world.idOf(first, KEY), town = world.idOf(first, TOWN), debt = world.idOf(first, DEBT);
  for (const [id, topic] of [[key, '钥匙的交代'], [town, '她的来历']] as const) {
    world.change(first, { kind: 'select', id, selected: true });
    world.write(first, id, { topic });
  }
  return { first, key, town, debt };
}

it('compares each paragraph three ways, refreshes only the one chosen, and gives everything back on undo after reopening', async () => {
  const { first, key, town, debt } = await prepared();
  const exportId = await world.deliver(first);
  // Written after the delivery and never sent: both sides change the first question, the editor alone empties the second.
  world.write(first, key, { question: '钥匙这一处，能否早一点提到？' });
  world.write(first, town, { question: '' });
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
  const { round, request } = await world.back(exportId, [...FIRST, LAST], [{ ...KEY, wording: '备用钥匙是否提前交代？' }, TOWN, { ...DEBT, wording: '十七笔欠款是否需要下文？' }]);

  const before = versions(), counted = history(), view = open(request);
  expect(view.problems).toEqual([]);
  expect(view.points.map(({ lastId, outcome, identity, selected }) => [lastId, outcome, identity, selected])).toEqual([
    [key, 'carried', 'matched', true], [town, 'carried', 'matched', true], [debt, 'carried', 'matched', false]]);
  expect(pointOf(view, key).fields[1]).toEqual({ field: 'question', sent: KEY.wording, generated: KEY.wording, handEdit: '钥匙这一处，能否早一点提到？', current: null,
    proposal: '备用钥匙是否提前交代？', change: 'both', result: '钥匙这一处，能否早一点提到？', choices: ['proposal'] });
  expect([key, town, debt].map((id) => states(pointOf(view, id)))).toEqual([['hand', 'both', 'none'], ['hand', 'hand', 'none'], ['none', 'proposal', 'none']]);
  expect(pointOf(view, debt).fields[1]).toMatchObject({ sent: null, handEdit: null, result: DEBT.wording, proposal: '十七笔欠款是否需要下文？', choices: ['proposal'] });
  expect([history(), open(request).digest]).toEqual([counted, view.digest]);

  const draft = confirm(view, [{ id: key, field: 'question', use: 'proposal' }]);
  expect([draft.version, draft.canUndo, draft.points.map(({ id, selected }) => [id, selected])]).toEqual([1, true, [[key, true], [town, true], [debt, false]]]);
  // One field moved. The words nobody chose stand letter for letter, with the new suggestion kept beside them.
  expect([key, town, debt].map((id) => words(round, id))).toEqual([['钥匙的交代', '备用钥匙是否提前交代？', ''], ['她的来历', '', ''], ['', DEBT.wording, '']]);
  expect(draft.points[2]!.paragraphs[1]).toMatchObject({ generated: '十七笔欠款是否需要下文？', handEdit: DEBT.wording });
  expect(versions().slice(0, before.length)).toEqual(before);
  expect(history()).toEqual({ ...counted, drafts: Number(counted.drafts) + 2 });
  expect(fetch).not.toHaveBeenCalled();

  // The same click again is refused. A new comparison starts from what stands now and asks for nothing.
  expect(() => confirm(view, [{ id: key, field: 'question', use: 'proposal' }])).toThrow(code('RETURN_OUTLINE_STALE'));
  const again = open(request);
  expect(pointOf(again, key).fields[1]).toMatchObject({ result: '备用钥匙是否提前交代？', choices: ['last'] });
  expect(confirm(again).version).toBe(1);
  confirm(again, [{ id: key, field: 'question', use: 'last' }]);
  expect(words(round, key)[1]).toBe('钥匙这一处，能否早一点提到？');

  const later = world.reopen();
  try {
    expect(later.change(round, { kind: 'undo' }).points[0]!.paragraphs[1]).toMatchObject({ generated: '备用钥匙是否提前交代？', handEdit: null });
    const fresh = later.change(round, { kind: 'undo' });
    expect([fresh.canUndo, fresh.points.map(({ selected, paragraphs }) => [selected, paragraphs[1]!.generated, paragraphs[1]!.handEdit])]).toEqual([false, [
      [false, '备用钥匙是否提前交代？', null], [false, TOWN.wording, null], [false, '十七笔欠款是否需要下文？', null]]]);
    expect(later.outlines().open(request).points).toEqual(view.points);
  } finally { later.db.close(); }
});

it('sends the refreshed outline through the ordinary author entry, with no internal, unchosen or earlier words in any part', async () => {
  const { first, key, town, debt } = await prepared();
  world.write(first, debt, { topic: '未选条目', question: '未选条目的手改' });
  const exportId = await world.deliver(first);
  world.write(first, key, { question: '旧问法，已改掉' });
  const { round, request } = await world.back(exportId, [...FIRST, LAST], [{ ...KEY, wording: '备用钥匙是否提前交代？' }, TOWN, DEBT]);
  const choices = [{ id: key, field: 'question', use: 'proposal' }] as const;
  confirm(open(request), choices);
  world.write(round, town, { request: '请确认是否保留。' });

  const file = await world.exported(round);
  expect(file.paragraphs).toEqual(['作者讨论提纲', '讨论点：钥匙的交代', '想请教的问题：备用钥匙是否提前交代？', '位置：第4段',
    '讨论点：她的来历', `想请教的问题：${TOWN.wording}`, '请作者确认的事项：请确认是否保留。', '位置：第8段']);
  const all = Object.values(file.parts).join('\n');
  expect(all).toContain('备用钥匙是否提前交代？');
  for (const hidden of [KEY.claim, TOWN.claim, DEBT.claim, '风险暗记', '未选条目', '旧问法', KEY.wording, '查过全书', 'origins', 'judgment', round.reviewRunId, first.reviewRunId, exportId]) {
    expect(all).not.toContain(hidden);
  }
  // A takeover that is taken back exports nothing of itself, and taking it over again loses no hand edit.
  world.change(round, { kind: 'undo' }, { kind: 'undo' });
  await expect(world.exported(round)).rejects.toEqual(code('DELIVERY_EMPTY'));
  confirm(open(request), choices);
  expect((await world.exported(round)).paragraphs.slice(0, 5)).toEqual(file.paragraphs.slice(0, 5));
});

it('takes a reworded question over only on a claim, and leaves last round’s internal words unselected', async () => {
  const { first, key } = await prepared();
  const exportId = await world.deliver(first);
  world.write(first, key, { request: KEY.claim });
  const reworded = { ...KEY, claim: '备用钥匙的交代偏晚。' };
  const { round, request } = await world.back(exportId, [...FIRST, LAST], [reworded, TOWN, DEBT]);
  expect(pointOf(open(request), key)).toMatchObject({ outcome: 'aside', identity: 'unsettled', candidates: [{ suggested: true }] });
  const claimed = open({ ...request, claims: [{ lastId: key, toId: world.idOf(round, reworded) }] });
  expect([pointOf(claimed, key).identity, pointOf(claimed, key).selected, codes(pointOf(claimed, key))]).toEqual(['claimed', false, ['own-words', 'question-unclear']]);
  confirm(claimed);
  expect(words(round, key)).toEqual(['钥匙的交代', KEY.wording, KEY.claim]);
  const all = Object.values((await world.exported(round)).parts).join('\n');
  expect(all).toContain('她的来历');
  expect(all).not.toContain(KEY.claim);
});

it('never puts old words on another item: a reused number, a deleted passage and an undecided item wait for the editor', async () => {
  const { first, key, town, debt } = await prepared([KEY, TOWN]);
  world.write(first, debt, { topic: '欠款' });
  const exportId = await world.deliver(first);
  // The first passage is rewritten in place and the second is gone.
  const other: Raised = { ...KEY, quote: '铜锁只有一把', claim: '铜锁的来历前后不一。', wording: '铜锁是谁留下的？' };
  const passages = FIRST.map((passage): Passage => passage === FIRST[3] ? '仓房的铜锁只有一把，一直挂在她的颈上。' : passage).filter((_, index) => index !== 7);
  const { round, request } = await world.back(exportId, passages, [other, DEBT]);
  // The rewritten paragraph kept its identity, so the new question really carries the old one's number.
  expect(world.idOf(round, other)).toBe(key);

  const view = open(request), aside = (id: string) => `last:${first.reviewRunId}:${id}`, now = world.idOf(round, DEBT);
  expect(view.points.map(({ id, lastId, outcome, identity }) => [id, lastId, outcome, identity])).toEqual([
    [aside(key), key, 'aside', 'unsettled'], [aside(town), town, 'aside', 'unsettled'], [aside(debt), debt, 'aside', 'unsettled'], [key, null, 'new', null], [now, null, 'new', null]]);
  expect([codes(pointOf(view, key))[0], codes(pointOf(view, town))[0], codes(pointOf(view, debt))]).toEqual(['words-missing', 'words-missing', ['not-decided']]);
  expect(pointOf(view, town).fields[0]).toMatchObject({ change: 'missing', proposal: null, result: '她的来历', choices: [] });
  expect(pointOf(view, debt).candidates.map(({ id, suggested }) => [id, suggested])).toEqual([[now, true], [key, false]]);

  confirm(view, [], [aside(debt)]);
  expect(world.draft(round).points.map(({ id, selected }) => [id, selected])).toEqual([[aside(key), false], [aside(town), false], [key, false], [now, false]]);
  expect([words(round, key), words(round, aside(key))]).toEqual([['', other.wording, ''], ['钥匙的交代', KEY.wording, '']]);
  expect(() => world.change(round, { kind: 'select', id: aside(town), selected: true })).toThrow(code('DELIVERY_MEMBER_BLOCKED'));

  // What was kept aside can still be claimed, with what the editor wrote on it since.
  world.write(round, aside(town), { request: '改到老街一段再谈。' });
  const claim = open({ ...request, claims: [{ lastId: town, toId: now }] });
  expect(pointOf(claim, town)).toMatchObject({ id: now, outcome: 'carried', identity: 'claimed' });
  confirm(claim);
  expect([world.draft(round).points.map((point) => point.id), words(round, now)]).toEqual([[aside(key), key, now], ['她的来历', TOWN.wording, '改到老街一段再谈。']]);
  expect(world.draft(round).points[2]!.paragraphs[1]!.generated).toBe(DEBT.wording);
});

it('does not settle an unchanged passage whose far evidence moved, and takes it over only on the editor’s claim', async () => {
  const { first, key } = await prepared();
  const exportId = await world.deliver(first);
  const passages = FIRST.map((passage): Passage => passage === FIRST[10] ? '账房先生说，这一年是民国二十年。他咳了一声。' : passage);
  const { round, request } = await world.back(exportId, passages, [KEY, TOWN, DEBT]);
  const point = pointOf(open(request), key), id = world.idOf(round, KEY), town = world.idOf(round, TOWN);
  expect([point.outcome, codes(point), point.candidates[0]]).toEqual(['aside', ['paragraph-changed'], { id, location: '第4段', excerpt: KEY.quote, question: KEY.wording, suggested: true }]);

  for (const claims of [[{ lastId: key, toId: 'judgment:none' }], [{ lastId: 'judgment:none', toId: id }], [{ lastId: key, toId: id }, { lastId: key, toId: town }],
    [{ lastId: key, toId: id }, { lastId: town, toId: id }]]) expect(() => open({ ...request, claims })).toThrow(code('RETURN_OUTLINE_CLAIM_INVALID'));
  const claimed = open({ ...request, claims: [{ lastId: key, toId: id }] });
  expect([pointOf(claimed, key).identity, pointOf(claimed, key).selected, codes(pointOf(claimed, key))]).toEqual(['claimed', true, ['paragraph-changed']]);
  confirm(claimed);
  expect(words(round, id)).toEqual(['钥匙的交代', KEY.wording, '']);
  expect(pointOf(open(request), key).identity).toBe('claimed');
});

it('brings a merged point over whole, and blocks it visibly while one of its items has no counterpart', async () => {
  const { first, key, town, debt } = await prepared();
  world.change(first, { kind: 'merge', ids: [key, town] });
  const group = world.draft(first).points.find((point) => point.members.length === 2)!.id;
  world.write(first, group, { question: '这两处能否一起交代？' });
  world.change(first, { kind: 'move', id: debt, direction: -1 });
  const exportId = await world.deliver(first);
  const same = await world.back(exportId, [...FIRST, LAST], [{ ...KEY, wording: '新问法？' }, TOWN, DEBT]);
  const view = open(same.request), row = view.points.find((point) => point.id === group)!;
  expect([row.memberIds, row.outcome, row.selected, row.fields[1]]).toEqual([expect.arrayContaining([key, town]), 'carried', true,
    expect.objectContaining({ sent: '这两处能否一起交代？', change: 'both', result: '这两处能否一起交代？', proposal: `新问法？\n${TOWN.wording}` })]);
  confirm(view);
  expect(world.draft(same.round).points.map(({ id, selected, members }) => [id, selected, members.length])).toEqual(world.draft(first).points.map(({ id, selected, members }) => [id, selected, members.length]));
  // Split here, it stays split when the comparison is opened again, and each item has its own words back.
  world.change(same.round, { kind: 'split', id: group });
  expect(open(same.request).points.some((point) => point.id === group)).toBe(false);
  expect(words(same.round, key)).toEqual(['钥匙的交代', KEY.wording, '']);

  const gone = await world.back(exportId, FIRST.filter((_, index) => index !== 7), [KEY, DEBT]);
  const broken = open(gone.request), blocked = broken.points.find((point) => point.id === group)!, aside = `last:${first.reviewRunId}:${town}`;
  expect([blocked.outcome, blocked.selected, codes(blocked), blocked.memberIds]).toEqual(['aside', false, ['grouped'], expect.arrayContaining([aside])]);
  expect(() => confirm(broken, [], [aside])).toThrow(code('RETURN_OUTLINE_GROUPED'));
  confirm(broken);
  expect(words(gone.round, group)[1]).toBe('这两处能否一起交代？');
  expect(() => world.change(gone.round, { kind: 'select', id: group, selected: true })).toThrow(code('DELIVERY_MEMBER_BLOCKED'));
});

it('protects an agreed point, and any new name for it, in the ordinary drafts of both rounds until the editor reopens the exchange', async () => {
  const { first, key, town, debt } = await prepared();
  const exportId = await world.deliver(first);
  world.write(first, key, { topic: '钥匙的交代（改）' });
  const ref = world.agree(exportId, first, KEY);
  const refused = (round: Round, ...changes: DeliveryChange[]) => {
    const { version } = world.draft(round);
    for (const change of changes) expect(() => world.change(round, change), JSON.stringify(change)).toThrow(code('DELIVERY_AGREEMENT_LOCKED'));
    expect(world.draft(round).version).toBe(version);
  };
  const touching = (id: string, other: string): DeliveryChange[] => [{ kind: 'edit', id, field: 'question', text: '换个说法' }, { kind: 'excerpt', memberId: id, include: true }, { kind: 'merge', ids: [id, other] }];
  // The sent round itself. The last change was made to the agreed point, so even undo would alter it.
  refused(first, ...touching(key, town), { kind: 'undo' });
  world.change(first, { kind: 'move', id: key, direction: 1 }, { kind: 'edit', id: debt, field: 'topic', text: '欠款' }, { kind: 'undo' }, { kind: 'undo' });
  // A later reading words the same passage otherwise, and raises it again over a longer quotation.
  const renamed: Raised = { ...KEY, quote: '仓房的钥匙只有一把', claim: '钥匙的数目需要重新商量。', wording: '钥匙是否改成两把？' };
  await world.supplement(first, [{ ...KEY, wording: '钥匙写法请再考虑。' }, TOWN, DEBT, renamed]);
  const stale = world.draft(first), refresh = (use: 'hand' | 'proposal'): DeliveryChange => ({ kind: 'refresh', ledgerRevision: stale.status.ledgerRevision,
    choices: stale.comparison.map(({ id, field }) => ({ id, field, use: id === key ? use : 'hand' })) });
  expect(stale.status.ledgerRevision).toBeGreaterThan(stale.ledgerRevision);
  refused(first, refresh('proposal'));
  world.change(first, refresh('hand'));
  expect(words(first, key)).toEqual(['钥匙的交代（改）', KEY.wording, '']);
  refused(first, { kind: 'select', id: world.idOf(first, renamed), selected: true }, { kind: 'edit', id: world.idOf(first, renamed), field: 'topic', text: '另一个题目' });

  // The next round has the agreed item with a new suggestion, and the same passage under another claim and range.
  const { round, request } = await world.back(exportId, [...FIRST, LAST], [{ ...KEY, wording: '钥匙改成两把可以吗？' }, TOWN, DEBT, { ...renamed, claim: '钥匙要不要再多一把。' }]);
  // The later reading revised what was decided, so the agreed item itself waits for a claim.
  expect(codes(pointOf(open(request), key))).toContain('decision-outdated');
  const view = open({ ...request, claims: [{ lastId: key, toId: world.idOf(round, KEY) }] }), held = pointOf(view, key);
  const fresh = world.idOf(round, { ...renamed, claim: '钥匙要不要再多一把。' });
  expect(held.lock).toMatchObject({ ...ref, state: 'consensus', revision: 2 });
  expect([held.fields[1]!.choices, held.fields[1]!.result]).toEqual([[], KEY.wording]);
  expect([view.points.find((point) => point.id === fresh)!.lock?.threadId, pointOf(view, town).lock, pointOf(view, town).outcome]).toEqual([ref.threadId, null, 'carried']);
  expect(() => confirm(view, [{ id: held.id, field: 'question', use: 'proposal' }])).toThrow(code('RETURN_OUTLINE_LOCKED'));
  refused(round, { kind: 'select', id: fresh, selected: true }, { kind: 'edit', id: fresh, field: 'topic', text: '另一个题目' }, { kind: 'merge', ids: [fresh, town] });
  confirm(view);
  refused(round, ...touching(held.id, town), { kind: 'select', id: fresh, selected: true });
  world.change(round, { kind: 'edit', id: town, field: 'question', text: '这一处可以改。' }, { kind: 'undo' }, { kind: 'move', id: town, direction: 1 }, { kind: 'undo' });
  expect(words(round, held.id)).toEqual(['钥匙的交代（改）', KEY.wording, '']);

  const concluded = open(request);
  world.reopenExchange(ref);
  expect(() => confirm(concluded)).toThrow(code('RETURN_OUTLINE_STALE'));
  expect(open(request).points.every((point) => point.lock === null)).toBe(true);
  world.change(round, { kind: 'edit', id: held.id, field: 'question', text: '重开后改写。' }, { kind: 'select', id: fresh, selected: true });
  expect(words(round, held.id)[1]).toBe('重开后改写。');
});

it('leaves another question at the same passage free, because it was sent beside the agreed one', async () => {
  const beside: Raised = { ...KEY, quote: '仓房的钥匙只有一把', claim: '仓房写得太笼统。', wording: '仓房是否多写一笔？' };
  const first = await world.review([KEY, beside]);
  world.decide(first, KEY, beside);
  const key = world.idOf(first, KEY), other = world.idOf(first, beside);
  world.change(first, { kind: 'select', id: key, selected: true }, { kind: 'select', id: other, selected: true }, { kind: 'excerpt', memberId: key, include: true });
  for (const id of [key, other]) world.write(first, id, { topic: '仓房' });
  const exportId = await world.deliver(first);
  world.agree(exportId, first, KEY);
  world.write(first, other, { question: '仓房可否多写两笔？' });
  const { round, request } = await world.back(exportId, [...FIRST, LAST], [KEY, beside]), view = open(request);
  expect([key, other].map((id) => [pointOf(view, id).identity, pointOf(view, id).lock?.state ?? null])).toEqual([['matched', 'consensus'], ['matched', null]]);
  confirm(view);
  expect(new Map(world.draft(round).points.map(({ id, members }) => [id, members[0]!.includeExcerpt]))).toEqual(new Map([[key, true], [other, false]]));
  world.write(round, other, { question: '仓房这一处可以不改。' });
  expect(() => world.write(round, key, { question: '钥匙改成两把？' })).toThrow(code('DELIVERY_AGREEMENT_LOCKED'));
});

it('keeps an agreement on a passage the author rewrote, whatever the new review calls it', async () => {
  const { first, key, debt } = await prepared([KEY, TOWN]);
  const exportId = await world.deliver(first);
  world.agree(exportId, first, KEY);
  const other: Raised = { ...KEY, quote: '钥匙从来不止一把', claim: '钥匙的数目前后说法不同。', wording: '钥匙到底有几把？' };
  const { round, request } = await world.back(exportId, FIRST.map((passage): Passage => passage === FIRST[3] ? '她说，钥匙从来不止一把。' : passage), [other, TOWN, DEBT]);
  const fresh = world.idOf(round, other), view = open(request), held = pointOf(view, key);
  expect([held.outcome, held.lock?.state, view.points.find((point) => point.id === fresh && point.lastId === null)!.lock?.state]).toEqual(['aside', 'consensus', 'consensus']);
  // Another item cannot take that place, and the agreed words cannot be left behind.
  expect(pointOf(view, debt).candidates.map(({ id }) => id)).not.toContain(fresh);
  expect(() => open({ ...request, claims: [{ lastId: debt, toId: fresh }] })).toThrow(code('RETURN_OUTLINE_LOCKED'));
  expect(() => confirm(view, [], [held.id])).toThrow(code('RETURN_OUTLINE_LOCKED'));
  confirm(view);
  expect(() => world.change(round, { kind: 'select', id: fresh, selected: true })).toThrow(code('DELIVERY_AGREEMENT_LOCKED'));
  // The editor may say it is the agreed item. The agreed words still stand, and the ordinary undo takes the claim back.
  const claimed = open({ ...request, claims: [{ lastId: key, toId: fresh }] });
  expect(pointOf(claimed, key)).toMatchObject({ id: fresh, identity: 'claimed', fields: [{}, { result: KEY.wording, proposal: other.wording, choices: [] }, {}] });
  confirm(claimed);
  expect(words(round, fresh)).toEqual(['钥匙的交代', KEY.wording, '']);
  world.change(round, { kind: 'undo' });
  expect(words(round, held.id)).toEqual(['钥匙的交代', KEY.wording, '']);
  world.change(round, { kind: 'undo' });
  expect(world.draft(round).points.every((point) => !point.selected)).toBe(true);
  expect(words(first, key)).toEqual(['钥匙的交代', KEY.wording, '']);
});

it.each(['K05', 'K04'])('reads both rounds without %s but carries no previous selection or authorization (#1997)', async groupId => {
  const { first, key } = await prepared();
  const exportId = await world.deliver(first);
  const { request } = await world.back(exportId, [...FIRST, LAST], [KEY, TOWN, DEBT]);
  const original = open(request);
  expect(pointOf(original, key).selected).toBe(true);
  const before = history();
  const full = catalogue.embeddedCatalogue();
  const missing = vi.spyOn(catalogue, 'embeddedCatalogue').mockReturnValue({ ...full, groups: full.groups.filter(g => g.groupId !== groupId) });
  const view = open(request);
  expect(pointOf(view, key)).toMatchObject({ identity: 'unsettled', selected: false });
  expect(() => confirm(original)).toThrow(code('RETURN_OUTLINE_STALE'));
  if (groupId === 'K05') {
    expect(view.problems.map(p => p.code)).toContain('delivery-gap');
    expect(() => confirm(view)).toThrow(code('RETURN_OUTLINE_UNVERIFIED'));
  }
  expect(history()).toEqual(before);
  missing.mockRestore();
  expect(open(request).digest).toBe(original.digest);
});

it('says what was not checked and confirms nothing without it', async () => {
  const { first, key } = await prepared();
  const exportId = await world.deliver(first);
  const { request } = await world.back(exportId, [...FIRST, LAST], [KEY, TOWN, DEBT]);
  const before = versions(), [link] = world.links, elsewhere = randomUUID();
  const missing: Array<[string, Partial<ReturnedOutlinePorts>]> = [
    ['locks-unchecked', { agreements: null }], ['return-unconfirmed', { confirmedReturn: null }], ['return-unconfirmed', { confirmedReturn: () => null }],
    ['return-unconfirmed', { confirmedReturn: () => ({ ...link!, exportId: elsewhere }) }], ['return-unconfirmed', { confirmedReturn: () => ({ ...link!, confirmationId: '' }) }],
    ['record-damaged', { identity: { compare: () => ({ status: 'refused', code: 'record-damaged', reason: '记录不完整。', recovery: '请恢复。' }) } }],
  ];
  for (const [problem, ports] of missing) {
    const outlines = world.outlines(ports), view = outlines.open(request);
    expect(view.problems.map((entry) => entry.code)).toEqual([problem]);
    expect(() => outlines.confirm({ request, digest: view.digest, choices: [], leave: [] })).toThrow(code('RETURN_OUTLINE_UNVERIFIED'));
  }
  expect(pointOf(world.outlines(missing.at(-1)![1]).open(request), key)).toMatchObject({ identity: 'unsettled', reasons: [{ code: 'identity-unchecked' }] });
  // Without the recorded evidence nothing settles by itself, and that never reads as unchanged.
  const empty = { revision: 1, targetRevisionId: null, items: [], affected: [], unrecorded: [], key: world.ledger(first).key };
  expect(pointOf(world.outlines({ premises: () => empty }).open(request), key)).toMatchObject({ identity: 'unsettled', reasons: [{ code: 'premises-unchecked' }] });
  expect(open({ ...request, reimportRecordId: randomUUID() }).problems.map((entry) => entry.code)).toEqual(['return-unconfirmed', 'return-not-found']);
  expect(versions()).toEqual(before);
});

it('refuses another Book, an undelivered file, a missing right, an unusable choice and every record that moved meanwhile, whole', async () => {
  const { first, key, town } = await prepared();
  const { exportId: undelivered } = await world.exported(first);
  const exportId = await world.deliver(first);
  const { round, request } = await world.back(exportId, [...FIRST, LAST], [KEY, TOWN, DEBT]);
  const before = versions(), { scope } = request;
  for (const [expected, change] of [
    ['RETURN_NOT_DELIVERED', { exportId: undelivered }], ['RETURN_OUTLINE_NOT_FOUND', { exportId: randomUUID() }], ['RETURN_OUTLINE_NOT_FOUND', { scope: { ...scope, bookId: randomUUID() } }],
    ['DELIVERY_LEDGER_MISSING', { scope: { ...scope, revisionId: first.revisionId } }], ['RETURN_OUTLINE_SAME_ROUND', { scope: world.key(first) }],
  ] as const) expect(() => open({ ...request, ...change }), expected).toThrow(code(expected));
  for (const action of ['read', 'author'] as const) { world.denied = action; expect(() => open(request)).toThrow(code('DELIVERY_NOT_ALLOWED')); }
  world.denied = null;

  const view = open(request);
  for (const choices of [[{ id: key, field: 'question', use: 'proposal' }], [{ id: 'judgment:none', field: 'topic', use: 'last' }], [{ id: key, field: 'topic', use: 'last' }, { id: key, field: 'topic', use: 'last' }]] as const) {
    expect(() => confirm(view, choices)).toThrow(code('RETURN_OUTLINE_CHOICE_INVALID'));
  }
  expect(() => confirm(view, [], [town])).toThrow(code('RETURN_OUTLINE_LEAVE_INVALID'));
  // A claim the shown comparison did not have, and one that answers a settled point.
  expect(() => world.outlines().confirm({ request: { ...view.request, claims: [{ lastId: key, toId: key }] }, digest: view.digest, choices: [], leave: [] })).toThrow(code('RETURN_OUTLINE_CLAIM_INVALID'));
  expect(versions()).toEqual(before);

  const late = (move: () => void, expected = 'RETURN_OUTLINE_STALE') => {
    const seen = open(request);
    move();
    const standing = versions();
    expect(() => confirm(seen)).toThrow(code(expected));
    expect(versions()).toEqual(standing);
  };
  late(() => { const other = world.reopen(); try { other.write(round, town, { topic: '别处刚写的' }); } finally { other.db.close(); } });
  // What was written this round stands, and last round's words are offered beside it.
  expect(pointOf(open(request), town).fields[0]).toMatchObject({ current: '别处刚写的', result: '别处刚写的', handEdit: '她的来历', choices: ['last'] });
  late(() => world.decide(first, TOWN, 'withdraw'));
  late(() => { world.links[0] = { ...world.links[0]!, confirmationId: randomUUID() }; });
  late(() => { world.links = []; });
  late(() => { world.denied = 'author'; }, 'DELIVERY_NOT_ALLOWED');
});
