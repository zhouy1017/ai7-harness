import { expect, it } from 'vitest';
import {
  compareDraft, createDraft, editDraft, forView, projectPoints, type DeliveryCandidate,
} from '../../src/service/delivery-draft-edit.js';

function candidate(id: string, position: number, extra: Partial<DeliveryCandidate> = {}): DeliveryCandidate {
  return {
    id, position, location: '第' + position + '段', importance: 0, mechanical: false, judgement: true,
    exception: false, decision: null, changed: false, verifiedExcerpt: '已核' + id, excerptReason: null,
    words: { topic: id }, ...extra,
  };
}

const items = [
  candidate('乙', 2, { exception: true }), candidate('丁', 4, { importance: 5 }),
  candidate('丙', 3, { mechanical: true, judgement: false }), candidate('甲', 1),
];

it('uses discussion value, manuscript order and mechanical-first order independently, including zero judgements', () => {
  const ids = (view: Parameters<typeof forView>[0]) => forView(view, items).map(item => item.id);
  expect(ids('outline')).toEqual(['丁', '甲', '乙']);
  expect(ids('chapter')).toEqual(['甲', '乙', '丁']);
  expect(ids('proof')).toEqual(['丙', '乙']);
  expect(forView('outline', [items[2]!])).toEqual([]);
  expect(items.map(m => m.id)).toEqual(['乙', '丁', '丙', '甲']);
});

it('splits nonadjacent members back into their edited positions and original choices', () => {
  const content = createDraft(items);
  editDraft(content, items, { kind: 'move', id: '丁', direction: -1 });
  editDraft(content, items, { kind: 'select', id: '丙', selected: true });
  editDraft(content, items, { kind: 'edit', id: '丁', field: 'request', text: '保留伏笔' });
  const before = projectPoints(content, items);
  editDraft(content, items, { kind: 'merge', ids: ['丙', '丁'] });
  const [group] = projectPoints(content, items);
  expect(group!.members.map(m => m.id)).toEqual(['丁', '丙']);
  expect(group!.selected).toBe(false);
  editDraft(content, items, { kind: 'split', id: group!.id });
  expect(projectPoints(content, items)).toEqual(before);
});

it('drops a previously chosen excerpt after it loses its settled place and waits for a new choice on recovery', () => {
  const content = createDraft(items);
  editDraft(content, items, { kind: 'excerpt', memberId: '乙', include: true });
  const unresolved = [candidate('乙', 2, { verifiedExcerpt: null, excerptReason: '待选位置' }), ...items.slice(1)];
  const before = projectPoints(content, unresolved)[0]!.members[0]!;
  expect(before).toMatchObject({ changed: true, verifiedExcerpt: null, excerptReason: '待选位置' });
  const refreshed = compareDraft(content, unresolved).next;
  expect(() => editDraft(refreshed, unresolved, { kind: 'excerpt', memberId: '乙', include: true }))
    .toThrow(expect.objectContaining({ code: 'DELIVERY_EXCERPT_UNVERIFIED' }));
  expect(projectPoints(refreshed, items)[0]!.members[0]!.includeExcerpt).toBe(false);
  editDraft(refreshed, items, { kind: 'excerpt', memberId: '乙', include: true });
  expect(projectPoints(refreshed, items)[0]!.members[0]!.includeExcerpt).toBe(true);
});

it('retains the old copy until every protected paragraph has a decision', () => {
  const content = createDraft(items);
  editDraft(content, items, { kind: 'edit', id: '乙', field: 'topic', text: '编辑写的目标' });
  editDraft(content, items, { kind: 'edit', id: '乙', field: 'request', text: '编辑写的请求' });
  const updated = [candidate('乙', 2, { words: { topic: '新的目标', request: '新的请求' } }), ...items.slice(1)];
  const comparison = compareDraft(content, updated).comparison;
  expect(comparison[0]).toMatchObject({ generated: '乙', handEdit: '编辑写的目标', proposal: '新的目标' });
  expect(() => compareDraft(content, updated, [])).toThrow(/逐段/);
  expect(content.members[0]!.paragraphs[0]!.generated).toBe('乙');
  const { next } = compareDraft(content, updated, [
    { id: '乙', field: 'topic', use: 'hand' }, { id: '乙', field: 'request', use: 'proposal' },
  ]);
  expect(next.members[0]!.paragraphs[0]).toMatchObject({ generated: '新的目标', handEdit: '编辑写的目标' });
  expect(next.members[0]!.paragraphs[2]).toMatchObject({ generated: '新的请求', handEdit: null });
});
