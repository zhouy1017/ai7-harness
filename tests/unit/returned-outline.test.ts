import { expect, it } from 'vitest';
import { compareDraft, createDraft, editDraft, requireProtected, type DeliveryCandidate, type DraftContent } from '../../src/service/delivery-draft-edit.js';
import { planOutline, type OutlinePlanInput } from '../../src/service/returned/outline-plan.js';
import { sha256 } from '../../src/service/store-records.js';

const item = (id: string, question: string, extra: Partial<DeliveryCandidate> = {}): DeliveryCandidate => ({
  id, position: 1, location: '第1段', importance: 0, mechanical: false, judgement: true, exception: false, decision: null, changed: false,
  verifiedExcerpt: `原文${id}`, excerptReason: null, words: { question }, ...extra });
const LAST = [item('甲', '甲旧'), item('乙', '乙旧'), item('丙', '丙旧')], NOW = [item('甲', '别的问题'), item('一', '甲新'), item('二', '乙旧'), item('三', '丙新')];
type Change = Parameters<typeof editDraft>[2];
const edit = (content: DraftContent, items: DeliveryCandidate[], ...changes: Change[]): DraftContent => { for (const change of changes) editDraft(content, items, change); return content; };
const code = (value: string) => expect.objectContaining({ code: value });
const pairs = (...list: ReadonlyArray<readonly [string, string]>) => new Map(list.map(([from, to]) => [from, { to, claimed: false }]));
function plan(input: Partial<OutlinePlanInput> & Pick<OutlinePlanInput, 'last'>): OutlinePlanInput {
  return { runId: 'run1', sent: input.last, now: createDraft(NOW), saved: false, settled: pairs(['甲', '一'], ['乙', '二'], ['丙', '三']), lockedLast: () => false, locked: () => false,
    quoted: (id, digest) => digest === sha256(`原文${id}`), ...input };
}
const shown = ({ members }: DraftContent) => members.map(({ id, selected, paragraphs }) => [id, selected, paragraphs[1]!.generated, paragraphs[1]!.handEdit]);

it('keeps last round’s order, choice and words, and never goes by an equal number', () => {
  const last = edit(createDraft(LAST), LAST, { kind: 'move', id: '丙', direction: -1 }, { kind: 'select', id: '甲', selected: true }, { kind: 'edit', id: '乙', field: 'question', text: '' });
  const { next, rows } = planOutline(plan({ last }));
  // This round's own 甲 is another question: it comes last, unselected and with its own words.
  expect(shown(next)).toEqual([['一', true, '甲新', '甲旧'], ['三', false, '丙新', '丙旧'], ['二', false, '乙旧', ''], ['甲', false, '别的问题', null]]);
  expect(rows.map(({ id, lastId, outcome, fields }) => [id, lastId, outcome, fields[1]!.change, fields[1]!.choices])).toEqual([
    ['一', '甲', 'carried', 'proposal', ['proposal']], ['三', '丙', 'carried', 'proposal', ['proposal']], ['二', '乙', 'carried', 'hand', ['proposal']], ['甲', null, 'new', 'none', []]]);
  expect(shown(last)[0]).toEqual(['甲', true, '甲旧', null]);
});

it('lets one chosen field through and refuses one that is not offered, twice named or unknown', () => {
  const input = plan({ last: createDraft(LAST) });
  expect(shown(planOutline(input, [{ id: '一', field: 'question', use: 'proposal' }]).next).slice(0, 2)).toEqual([['一', false, '甲新', null], ['二', false, '乙旧', null]]);
  for (const choices of [[{ id: '二', field: 'question', use: 'proposal' }], [{ id: '一', field: 'question', use: 'last' }], [{ id: '无', field: 'question', use: 'last' }], [{ id: '一', field: 'topic', use: 'proposal' }],
    [{ id: '一', field: 'question', use: 'proposal' }, { id: '一', field: 'question', use: 'proposal' }]] as const) expect(() => planOutline(input, choices)).toThrow(code('RETURN_OUTLINE_CHOICE_INVALID'));
});

it('lets this round’s own words, order and merge stand, and says which merge it could not bring over', () => {
  const last = edit(createDraft(LAST), LAST, { kind: 'merge', ids: ['甲', '乙'] }), old = last.groups[0]!;
  edit(last, LAST, { kind: 'edit', id: old.id, field: 'question', text: '合起来问' }, { kind: 'edit', id: '丙', field: 'question', text: '丙手改' });
  const now = edit(createDraft(NOW), NOW, { kind: 'move', id: '三', direction: -1 }, { kind: 'edit', id: '三', field: 'question', text: '本轮写的' }, { kind: 'merge', ids: ['一', '甲'] });
  const { next, rows } = planOutline(plan({ last, now, saved: true }));
  expect(next.members.map(({ id }) => id)).toEqual(now.members.map(({ id }) => id));
  expect(next.groups).toEqual(now.groups);
  expect(rows.find(({ lastId }) => lastId === '丙')!.fields[1]).toMatchObject({ current: '本轮写的', handEdit: '丙手改', result: '本轮写的', choices: ['proposal', 'last'] });
  expect(rows.find(({ id }) => id === old.id)).toMatchObject({ outcome: 'left', regrouped: true, fields: [{}, { result: '合起来问' }, {}] });
});

it('keeps what was touched aside, drops untouched suggestions openly, and remembers what the editor left out', () => {
  const last = edit(createDraft(LAST), LAST, { kind: 'select', id: '甲', selected: true }, { kind: 'edit', id: '乙', field: 'topic', text: '题目' });
  const input = plan({ last, settled: pairs() }), opened = planOutline(input);
  expect(opened.rows.map(({ id, outcome, selected }) => [id, outcome, selected])).toEqual([['last:run1:甲', 'aside', false], ['last:run1:乙', 'aside', false],
    ['甲', 'new', false], ['一', 'new', false], ['二', 'new', false], ['三', 'new', false], ['丙', 'left', false]]);
  const { next } = planOutline(input, [], ['last:run1:乙']);
  expect(planOutline({ ...input, now: next, saved: true }).rows.filter(({ lastId }) => lastId).map(({ lastId, outcome }) => [lastId, outcome])).toEqual([['甲', 'aside'], ['乙', 'left'], ['丙', 'left']]);
  // A merge split and left out since does not come back either.
  const merged = edit(structuredClone(last), LAST, { kind: 'merge', ids: ['甲', '乙'] }), whole = planOutline({ ...input, last: merged, settled: pairs(['丙', '三']) }).next;
  const apart = edit(structuredClone(whole), NOW, { kind: 'split', id: merged.groups[0]!.id });
  const without = planOutline({ ...input, last: merged, now: apart, saved: true }, [], ['last:run1:甲', 'last:run1:乙']).next;
  expect(planOutline({ ...input, last: merged, now: without, saved: true }).next).toEqual(without);
  expect(() => planOutline(input, [], ['一'])).toThrow(code('RETURN_OUTLINE_LEAVE_INVALID'));
  // An agreed item is never dropped, touched or not.
  expect(planOutline({ ...input, lockedLast: (id) => id === '丙' }).rows.find(({ lastId }) => lastId === '丙')!.outcome).toBe('aside');
  expect(() => planOutline({ ...input, locked: ({ id }) => id === 'last:run1:乙' }, [], ['last:run1:乙'])).toThrow(code('RETURN_OUTLINE_LOCKED'));
});

it('quotes again only the same passage, and completes a merge when its last item is claimed', () => {
  const same = [...LAST.slice(0, 2), item('丙', '丙旧', { verifiedExcerpt: '原文三' })];
  const last = edit(createDraft(same), same, { kind: 'excerpt', memberId: '甲', include: true }, { kind: 'excerpt', memberId: '丙', include: true },
    { kind: 'select', id: '甲', selected: true }, { kind: 'select', id: '乙', selected: true }, { kind: 'merge', ids: ['甲', '乙'] });
  const group = last.groups[0]!.id, input = plan({ last, settled: pairs(['甲', '一'], ['丙', '三']) }), first = planOutline(input);
  expect(first.next.members.map(({ id, excerptDigest }) => [id, excerptDigest !== null])).toEqual([['一', false], ['last:run1:乙', false], ['三', true], ['甲', false], ['二', false]]);
  expect(first.rows[0]).toMatchObject({ id: group, outcome: 'aside', selected: false, fields: [{}, { proposal: null, result: '甲旧\n乙旧' }, {}] });
  const later = planOutline({ ...input, now: first.next, saved: true, settled: pairs(['甲', '一'], ['乙', '二']) });
  expect(later.next.groups).toMatchObject([{ id: group, memberIds: ['一', '二'], paragraphs: [{}, { generated: '甲新\n乙旧', handEdit: '甲旧\n乙旧' }, {}] }]);
  expect(later.next.members.map(({ id }) => id)).toEqual(['一', '三', '甲', '二']);
  expect(later.rows.find(({ id }) => id === group)).toMatchObject({ outcome: 'carried', fields: [{}, { choices: ['proposal'] }, {}] });
});

it('holds agreed points through every ordinary change and refresh, and lets the others move', () => {
  const before = edit(createDraft(LAST), LAST, { kind: 'select', id: '甲', selected: true }), locked = new Set(['甲', '丙']);
  const after = (...changes: Change[]) => edit(structuredClone(before), LAST, ...changes);
  for (const change of [{ kind: 'edit', id: '甲', field: 'topic', text: '新题' }, { kind: 'excerpt', memberId: '甲', include: true }, { kind: 'merge', ids: ['甲', '乙'] }, { kind: 'select', id: '丙', selected: true }] as Change[]) {
    expect(() => requireProtected(before, after(change), locked, change.kind), change.kind).toThrow(code('DELIVERY_AGREEMENT_LOCKED'));
    expect(() => requireProtected(before, after(change), new Set(), change.kind)).not.toThrow();
  }
  for (const change of [{ kind: 'edit', id: '乙', field: 'topic', text: '新题' }, { kind: 'move', id: '甲', direction: 1 }, { kind: 'select', id: '甲', selected: false }] as Change[]) {
    expect(() => requireProtected(before, after(change), locked, change.kind), change.kind).not.toThrow();
  }
  const merged = after({ kind: 'merge', ids: ['甲', '乙'] }), split = edit(structuredClone(merged), LAST, { kind: 'split', id: merged.groups[0]!.id });
  expect(() => requireProtected(merged, split, locked, 'split')).toThrow(code('DELIVERY_AGREEMENT_LOCKED'));

  const updated = [item('甲', '甲新'), item('乙', '乙新'), item('丙', '丙旧')], held = compareDraft(merged, updated, [], locked).next;
  expect([held.members[0]!.paragraphs[1], held.members[1]!.paragraphs[1], held.groups[0]!.paragraphs[1]]).toEqual([
    { field: 'question', generated: '甲新', handEdit: '甲旧' }, { field: 'question', generated: '乙新', handEdit: null }, { field: 'question', generated: '甲新\n乙新', handEdit: '甲旧\n乙旧' }]);
  expect(() => requireProtected(merged, held, locked, 'refresh')).not.toThrow();
  expect(() => requireProtected(merged, compareDraft(merged, updated, []).next, locked, 'refresh')).toThrow(code('DELIVERY_AGREEMENT_LOCKED'));
});
