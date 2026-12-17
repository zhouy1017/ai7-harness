import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mountAgreedPlaces } from '../../src/renderer/agreed-places.js';
import { editorialPreferenceEditor, restorePreferenceDraft, rulePersonLabel } from '../../src/renderer/quality-learning.js';
import { ruleNoteParts } from '../../src/renderer/rule-note.js';
import type { RecordLearningSupervisionInput } from '../../src/shared/protocol.js';
import type { AgreedPlace, AgreementView } from '../../src/shared/protocol/returned-agreement.js';
import type { RuleNote } from '../../src/shared/protocol/rule-note.js';
import { installMiniDom, miniDocument, type MiniElement } from '../support/mini-dom.js';

let restore: () => void;
beforeEach(() => { restore = installMiniDom(); });
afterEach(() => restore());
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const ref = { scope: { bookId: 'book', revisionId: 'rev', runId: 'run' }, exportId: 'export', threadId: 'thread' };
const note: RuleNote = { outcome: 'ask-reopen', reason: '这处和作者已经谈定。要重新打开吗？', agreement: ref, entries: [
  { standing: 'governing', source: '本处决定 · 尊重作者保留', text: '「原话」', why: null }, { standing: 'overridden', source: '本社 · 编辑写的规则', text: '通用写法', why: '先后在后' }] };
const errorMessage = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;
function exchange(actions: AgreementView['actions'] = ['reopen']) {
  return { readAgreement: vi.fn(async () => ({ revision: 2, actions }) as unknown as AgreementView), recordAgreement: vi.fn(async () => ({}) as AgreementView) };
}
const press = async (root: MiniElement, label: string) => { root.querySelectorAll('button').find((button) => button.textContent === label)!.click(); await settle(); };

it('keeps the rules closed until asked for, and reopens an exchange only with a reason', async () => {
  const api = exchange(), reopened = vi.fn(), [sources, ask] = ruleNoteParts(note, { api, errorMessage, keep: async () => {}, reopened }) as unknown as MiniElement[];
  expect(sources!.querySelector('summary')!.textContent).toBe('查看来源');
  expect(sources!.querySelectorAll('li').map((item) => item.textContent)).toEqual(['以此为准　本处决定 · 尊重作者保留「原话」', '这次没有采用　本社 · 编辑写的规则通用写法（先后在后）']);
  expect(ask!.querySelectorAll('button').map((button) => button.textContent)).toEqual(['重新打开', '保持原定']);
  await press(ask!, '重新打开');
  await press(ask!, '确认重新打开');
  expect(api.recordAgreement).not.toHaveBeenCalled();
  expect(ask!.textContent).toContain('请写明重新打开的原因。');
  ask!.querySelector('textarea')!.value = '作者想再谈一次。';
  await press(ask!, '确认重新打开');
  expect(api.recordAgreement).toHaveBeenCalledWith(expect.objectContaining({ ref, action: 'reopen', expectedRevision: 2, reason: '作者想再谈一次。' }));
  expect(reopened).toHaveBeenCalledOnce();
});

it('keeps what was settled by closing what waited there, and says so only once it is closed', async () => {
  const api = exchange(), keep = vi.fn(async () => {}), [, ask] = ruleNoteParts(note, { api, errorMessage, keep, reopened: vi.fn() }) as unknown as MiniElement[];
  keep.mockRejectedValueOnce(new Error('合成失败'));
  miniDocument.body.append(ask!);
  ask!.querySelector('[data-rule-action="keep"]')!.focus();
  await press(ask!, '保持原定');
  expect(ask!.textContent).toContain('合成失败');
  expect(ask!.querySelectorAll('button')).toHaveLength(2);
  await press(ask!, '保持原定');
  expect(ask!.textContent).toBe('已保持原定，这里不改。');
  // The button it was on is gone, so the answer itself holds the focus.
  expect(miniDocument.activeElement).toBe(ask!.querySelector('p'));
  expect([keep.mock.calls.length, api.readAgreement.mock.calls.length]).toEqual([2, 0]);
  expect(ruleNoteParts({ ...note, agreement: null }, { api, errorMessage, keep, reopened: vi.fn() })).toHaveLength(1);
  expect(ruleNoteParts({ ...note, agreement: null, entries: [] }, { api, errorMessage, keep, reopened: vi.fn() })).toHaveLength(0);
});

const place = (quote: string, blockId: string, threadId = 'thread'): AgreedPlace => ({ ref: { ...ref, threadId }, state: 'retained', revision: 2, quote, basis: '2026-12-12 电话谈定，依据：合成纪要', appliesTo: '这一处', exceptions: '', changed: false,
  ranges: [{ blockId, fromGrapheme: 0, toGrapheme: 2 }] });
function bar(...places: AgreedPlace[]) {
  const setStatus = vi.fn(), focusEditor = vi.fn(), api = { ...exchange(), listAgreedPlaces: vi.fn(async () => places) };
  const surface = mountAgreedPlaces({ api, bookId: 'book', branchId: 'branch', setStatus, errorMessage, focusEditor }), shown = surface.element as unknown as MiniElement;
  miniDocument.body.append(shown);
  return { surface, shown, setStatus, focusEditor, api };
}
const labels = (root: MiniElement) => root.querySelectorAll('button').map((button) => button.textContent);
const target = (id: string, blockId: string) => ({ id, range: { blockId, fromGrapheme: 1, toGrapheme: 3 } });

it('shows the editor typing in a settled paragraph that it is settled, until they say so or leave it', async () => {
  const { surface, shown, setStatus, focusEditor } = bar(place('原话', 'p1'));
  await settle();
  surface.typed('p2');
  expect(shown.hidden).toBe(true);
  surface.typed('p1'); surface.typed('p1');
  expect(shown.hidden).toBe(false);
  expect(shown.querySelector('p')!.textContent).toBe('「原话」已和作者谈定。你可以继续改，协商记录不会变。');
  expect(setStatus).toHaveBeenCalledOnce();
  surface.moved('p1');
  expect(shown.hidden).toBe(false);
  surface.moved('p2');
  expect(shown.hidden).toBe(true);
  surface.typed('p1');
  await press(shown, '知道了');
  expect([shown.hidden, focusEditor.mock.calls.length]).toEqual([true, 1]);
  surface.typed('p1');
  expect(shown.hidden).toBe(true);
});

it('says nothing was written, asks only about the place that was met, and closes it when the editor keeps it', async () => {
  const { surface, shown, setStatus } = bar(place('原话', 'p1'), place('另一句', 'p2', 'other'));
  const keep = vi.fn(async () => {}), back = vi.fn();
  await surface.ask({ targets: [target('m1', 'p1')], keep, back });
  expect(shown.querySelectorAll('.agreed-place').map((row) => row.querySelector('p')!.textContent)).toEqual(['没有写入：「原话」和作者已经谈定。']);
  expect(labels(shown)).toEqual(['重新打开', '保持原定', '收起']);
  expect(miniDocument.activeElement!.textContent).toBe('重新打开');
  await press(shown, '保持原定');
  expect(keep).toHaveBeenCalledWith(['m1']);
  expect(back).toHaveBeenCalledWith('kept');
  expect(shown.hidden).toBe(true);
  expect(setStatus).toHaveBeenLastCalledWith('已保持原定，这里不改。', 'success');
});

it('offers to write the rest, and asks about each exchange that was met', async () => {
  const { surface, shown, api } = bar(place('原话', 'p1'), place('另一句', 'p2', 'other'));
  const keep = vi.fn(async () => {}), skip = vi.fn(), back = vi.fn(), refusal = { targets: [target('a', 'p1'), target('b', 'p2'), target('c', 'p3'), target('d', 'p3')], keep, skip, back };
  await surface.ask(refusal);
  expect(shown.querySelectorAll('.agreed-place')).toHaveLength(2);
  expect(labels(shown).slice(-2)).toEqual(['跳过谈定的 2 处，换其余 2 处', '收起']);
  await press(shown, '重新打开');
  shown.querySelector('textarea')!.value = '作者想再谈一次。';
  await press(shown, '确认重新打开');
  expect(api.recordAgreement).toHaveBeenCalledOnce();
  expect(back).not.toHaveBeenCalled();
  expect(labels(shown)).toEqual(['重新打开', '保持原定', '跳过谈定的 1 处，换其余 3 处', '收起']);
  await press(shown, '跳过谈定的 1 处，换其余 3 处');
  expect(skip).toHaveBeenCalledWith(['b']);
  expect(shown.hidden).toBe(true);
  // Every match is settled: there is no rest to write.
  await surface.ask({ ...refusal, targets: [target('a', 'p1')] });
  expect(labels(shown)).toEqual(['重新打开', '保持原定', '收起']);
  await press(shown, '收起');
  expect(back).toHaveBeenLastCalledWith('closed');
});

const books = [{ bookId: 'b1', title: '甲' }], categories = [{ categoryId: 'typos-and-usage', label: '用语' }];
const lin = { role: 'author', signature: { bookId: 'b1', name: '林野' }, names: ['林野', '野林'], books: ['甲', '乙'], unclear: [] } as const;
const zhou = { role: 'editor', signature: { bookId: 'b1', name: '周编' }, names: ['周编'], books: ['甲'], unclear: ['丙'] } as const;
const send = (node: HTMLElement, type: string) => { (node as unknown as MiniElement).dispatchEvent({ type } as never); };
const submit = (form: HTMLElement) => send(form, 'submit');

it('writes a rule for a confirmed person and says which Books it reaches before it is saved', () => {
  const save = vi.fn<(input: RecordLearningSupervisionInput) => void>(), form = editorialPreferenceEditor({ categories, books, people: [lin, zhou], save });
  const scope = form.querySelectorAll('select')[1]!, reach = form.querySelector<HTMLElement>('[data-preference-reach]')!;
  expect(Array.from(scope.querySelectorAll('option')).map((option) => option.textContent)).toEqual(['本社', '本书：《甲》', '作者：林野、野林（《甲》等 2 本）', '责编：周编（《甲》等 2 本）']);
  expect(reach.hidden).toBe(true);
  scope.value = scope.querySelectorAll('option')[2]!.value; send(scope, 'change');
  expect(reach.textContent).toBe('保存后用于《甲》、《乙》。以后确认是同一个人的书也会用到。');
  scope.value = scope.querySelectorAll('option')[3]!.value; send(scope, 'change');
  expect(reach.textContent).toBe('保存后用于《甲》。以后确认是同一个人的书也会用到。《丙》由多人署名，负责的人还没有定，暂时不用。');
  scope.value = scope.querySelectorAll('option')[2]!.value;
  form.querySelector('textarea')!.value = '合成规则'; submit(form);
  expect(save.mock.calls[0]![0]).toMatchObject({ operation: 'create', scope: { kind: 'person', role: 'author', signature: lin.signature }, text: '合成规则' });
});

it('changes the words of a person’s rule without attaching it again, unless the editor picks the person', () => {
  const save = vi.fn<(input: RecordLearningSupervisionInput) => void>();
  const existing = { itemId: 'i', revisionId: 'r', kind: 'preference', text: '合成规则', categoryId: 'typos-and-usage', bookId: null, state: 'active', lineage: [],
    person: { role: 'author', personId: 'p', attachedAt: '2026-12-17T00:00:00.000Z' }, reach: { names: ['林野'], books: ['甲'], unclear: [] } } as const;
  const form = editorialPreferenceEditor({ categories, books, people: [lin, zhou], existing, save }), scope = form.querySelectorAll('select')[1]!;
  // A person's rule is offered no Book and no House: it never becomes one of theirs.
  expect(Array.from(scope.querySelectorAll('option')).map((option) => option.textContent)).toEqual(['不变（作者：林野）', '作者：林野、野林（《甲》等 2 本）']);
  submit(form);
  scope.value = scope.querySelectorAll('option')[1]!.value; submit(form);
  expect(save.mock.calls.map(([input]) => input.scope)).toEqual([{ kind: 'person', role: 'author', signature: null }, { kind: 'person', role: 'author', signature: lin.signature }]);
  expect(rulePersonLabel(existing)).toBe('作者：林野 · 用于《甲》');
  expect(rulePersonLabel({ ...existing, reach: { names: [], books: [], unclear: [] } })).toBe('作者 · 现在没有用在任何书上，请重新选择它属于谁');
  expect(rulePersonLabel({ ...existing, reach: { names: ['林野'], books: [], unclear: ['丙'] } })).toBe('作者：林野 · 《丙》由多人署名，负责的人还没有定，暂时不用');
});

it('never puts a refused rule for a person back as a House rule', () => {
  const form = editorialPreferenceEditor({ categories, books, people: [zhou], save: vi.fn() }), scope = form.querySelectorAll('select')[1]!;
  restorePreferenceDraft(form, { text: '合成规则', moved: false, choices: { categoryId: 'typos-and-usage', bookId: null }, person: { kind: 'person', role: 'author', signature: lin.signature } });
  expect(scope.getAttribute('aria-invalid')).toBe('true');
  expect(form.textContent).toContain('原来选的适用范围已不在列表里');
});
