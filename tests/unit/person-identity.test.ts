import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bookBriefPersonText } from '../../src/shared/protocol/book-brief.js';
import type { BookPersonsProjection, BookSignatureProjection, ChangeBookPersonInput, PersonCandidate, PersonProfileProjection } from '../../src/shared/protocol/person-identity.js';
import { mountPersonIdentity } from '../../src/renderer/person-identity.js';
import { ProtocolError, decodeRequest } from '../../src/service/request-frames.js';
import { installMiniDom, miniDocument, MiniElement } from '../support/mini-dom.js';

// 跨书身份 (Issue #1934): the closed frames, and what the editor can do on a Book's 工作概览.

const BOOK = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222', MERGE = '33333333-3333-4333-8333-333333333333';
const decode = (op: string, input: unknown) => decodeRequest(new TextEncoder().encode(JSON.stringify({ id: randomUUID(), op, input })));

describe('the frames', () => {
  it('takes each act exactly, and no name with a line break, extra key or unknown act', () => {
    const person = { bookId: BOOK, role: 'author', name: '周一' }, other = { bookId: OTHER, name: '周一' };
    for (const [op, input] of [['inspectBookPersons', { bookId: BOOK }], ['inspectPersonProfile', person], ['findPersonSignatures', { ...person, text: '周' }],
      ...[{ kind: 'confirm', same: null }, { kind: 'confirm', same: other }, { kind: 'merge', same: other }, { kind: 'distinguish', other }, { kind: 'withdraw' },
        { kind: 'chapters', blockIds: [`blk_${'a'.repeat(24)}`] }, { kind: 'split', assignments: [{ ...other, to: 'apart' }] }, { kind: 'undo-merge', mergeId: MERGE }]
        .map((change) => ['changeBookPerson', { ...person, basis: 0, change }] as const)] as const) expect(decode(op, input).input).toEqual(input);
    for (const change of [{ kind: 'merge', same: null }, { kind: 'withdraw', force: true }, { kind: 'distinguish', other: { ...other, name: '周\n一' } }, { kind: 'split', assignments: [{ ...other, to: 'gone' }] }, { kind: 'grant' }, null]) {
      expect(() => decode('changeBookPerson', { ...person, basis: 0, change }), JSON.stringify(change)).toThrow(ProtocolError);
    }
    expect(() => decode('inspectPersonProfile', { ...person, role: 'related' })).toThrow(ProtocolError);
    expect(() => decode('inspectPersonProfile', { ...person, personId: MERGE })).toThrow(ProtocolError);
  });
});

const flush = async (): Promise<void> => { for (let count = 0; count < 25; count += 1) await Promise.resolve(); };
let restoreDom: () => void;
beforeEach(() => { restoreDom = installMiniDom(); });
afterEach(() => { restoreDom(); });

const candidate = (bookId: string, bookTitle: string, facts: Partial<PersonCandidate> = {}): PersonCandidate => ({ bookId, bookTitle, name: '周一', confirmed: false, relation: 'open', ...facts });
const signature = (facts: Partial<BookSignatureProjection> = {}): BookSignatureProjection => {
  const candidates = facts.candidates ?? [candidate(OTHER, '旧书')];
  return { role: 'author', name: '周一', position: 1, state: 'unlinked', otherBooks: 0, chapters: [], candidates,
    sameName: { total: candidates.length, open: candidates.filter((entry) => entry.relation === 'open').length }, ...facts };
};
async function mounted(first: BookSignatureProjection, profile: Partial<PersonProfileProjection> = {}) {
  const persons: BookPersonsProjection = { bookId: BOOK, peopleVersion: 1, basis: 3, signatures: [first], answers: { author: first.state === 'confirmed' ? 'confirmed' : 'unlinked', editor: 'unlinked' }, former: [{ role: 'editor', name: '郑三', confirmed: true, until: null }], chapters: [] };
  const book = { name: '周一', chapters: [], from: null, until: null, current: true };
  const shown: PersonProfileProjection = { bookId: BOOK, role: 'author', basis: 4, signatures: ['周一'], merges: [], acts: [{ at: '2026-12-17T01:00:00.000Z', text: '《旧书》：确认了署名「周一」' }],
    books: [{ ...book, bookId: BOOK, bookTitle: '本书名' }, { ...book, bookId: OTHER, bookTitle: '旧书' }], ...profile };
  const changeBookPerson = vi.fn(async (_input: ChangeBookPersonInput) => ({ completionLabel: '已确认是同一个人', persons: { ...persons, basis: 4, signatures: [signature({ state: 'confirmed', otherBooks: 1, candidates: [] })] } }));
  const api = { inspectBookPersons: vi.fn(async () => persons), inspectPersonProfile: vi.fn(async () => shown), findPersonSignatures: vi.fn(async () => ({ bookId: BOOK, found: [] as PersonCandidate[], total: 0 })), changeBookPerson };
  const root = new MiniElement('section'), setStatus = vi.fn(), openBook = vi.fn();
  miniDocument.body.append(root);
  mountPersonIdentity({ root: root as unknown as HTMLElement, bookId: BOOK, api, setStatus, errorMessage: (error) => (error as Error).message, openBook });
  await flush();
  const press = async (action: string): Promise<void> => { root.querySelector(`[data-person-action="${action}"]`)!.click(); await flush(); };
  return { root, api, changeBookPerson, press, setStatus, openBook };
}

describe('the signatures on a Book’s 工作概览', () => {
  it('brings the candidates into view with their heading without focusing a decision', async () => {
    const scroll = vi.spyOn(MiniElement.prototype, 'scrollIntoView');
    try {
      const { root, press, changeBookPerson } = await mounted(signature());
      expect(scroll).not.toHaveBeenCalled();
      await press('choose');
      expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: 'start', inline: 'nearest' });
      expect(scroll.mock.contexts[0]).toBe(root.querySelector('[data-person-head]'));
      expect(miniDocument.activeElement).toBe(scroll.mock.contexts[0]);
      expect(changeBookPerson).not.toHaveBeenCalled();
      const empty = await mounted(signature({ candidates: [] }));
      await empty.press('choose');
      expect(scroll).toHaveBeenCalledOnce();
    } finally {
      scroll.mockRestore();
    }
  });

  it('offers an equal name without linking it, confirms on a press, and then lists the person’s Books with no identifier', async () => {
    const { root, changeBookPerson, press, openBook } = await mounted(signature());
    expect(root.textContent).toContain('未关联 · 别的书也有这个署名（1）');
    expect(root.textContent).toContain('以前的责编：郑三');
    await press('choose');
    expect(root.textContent).toContain('只确认是同一个人。各书的授权、学习许可和已有偏好都不变。');
    expect(changeBookPerson).not.toHaveBeenCalled();
    await press('same');
    expect(changeBookPerson).toHaveBeenCalledExactlyOnceWith({ bookId: BOOK, role: 'author', name: '周一', basis: 3, change: { kind: 'confirm', same: { bookId: OTHER, name: '周一' } } });
    expect(root.querySelector('[data-person-candidate]')!.textContent).toContain('已确认是同一个人');
    await press('profile');
    expect(root.textContent).toMatch(/已确认 · 另有 1 本书.*《旧书》/u);
    expect(root.textContent).not.toMatch(/[0-9a-f]{8}-/u);
    await press('open-book');
    expect(openBook).toHaveBeenCalledExactlyOnceWith({ bookId: OTHER, title: '旧书' });
  });

  it('says what a merge leaves alone before it merges, and takes the merge back', async () => {
    const other = { bookId: OTHER, bookTitle: '旧书', name: '周一', confirmed: true, relation: 'open' } as const;
    const { root, changeBookPerson, press } = await mounted(signature({ state: 'confirmed', candidates: [other] }), { merges: [{ mergeId: MERGE, mergedAt: '2026-12-17T01:00:00.000Z', undoneAt: null, kept: ['周一'], joined: ['笔名'] }] });
    await press('profile'); await press('link'); await press('same');
    expect(changeBookPerson).not.toHaveBeenCalled();
    expect(root.textContent).toContain('各书的授权、学习许可和已有偏好都不变');
    await press('merge');
    expect(changeBookPerson.mock.calls[0]![0].change).toEqual({ kind: 'merge', same: { bookId: OTHER, name: '周一' } });
    await press('profile'); await press('undo-merge');
    expect(changeBookPerson.mock.calls[1]![0].change).toEqual({ kind: 'undo-merge', mergeId: MERGE });
  });

  it('keeps a pair told apart closed until the editor reopens it, and reads again after a refused act', async () => {
    const { root, api, changeBookPerson, press } = await mounted(signature({ candidates: [{ bookId: OTHER, bookTitle: '旧书', name: '周一', confirmed: true, relation: 'different' }] }));
    await press('choose');
    expect([root.querySelector('[data-person-action="same"]'), root.textContent.includes('已记为不是同一个人')]).toEqual([null, true]);
    await press('reopen');
    changeBookPerson.mockRejectedValueOnce(new Error('人员的关联在查看后有了新的记录，请看过再确认。'));
    await press('same');
    expect(root.querySelector('[role="alert"]')!.textContent).toContain('请看过再确认');
    expect(api.inspectBookPersons).toHaveBeenCalledTimes(2);
  });

  // ---- #1958: what the desktop walk found ------------------------------------------------------------------------------

  const THIRD = '44444444-4444-4444-8444-444444444444';
  const focused = (): MiniElement => miniDocument.activeElement as MiniElement;
  const bookOf = (node: MiniElement): string | null => node.closest('[data-person-candidate]')?.getAttribute('data-person-candidate') ?? null;

  it('moves the focus only within the Book it was pressed at, so Enter pressed again decides nothing', async () => {
    const { root, changeBookPerson } = await mounted(signature({ state: 'confirmed', candidates: [candidate(THIRD, '双桥合集', { confirmed: true }), candidate(OTHER, '盐场笔记', { relation: 'different' })] }));
    const enter = async (): Promise<void> => { if (focused().tagName === 'BUTTON') focused().click(); await flush(); };
    root.querySelector('[data-person-action="profile"]')!.click(); await flush();
    expect(focused().getAttribute('data-person-head')).toBe('');
    root.querySelector('[data-person-action="link"]')!.click(); await flush();
    expect(focused().getAttribute('data-person-head')).toBe('');
    const reopen = root.querySelector('[data-person-action="reopen"]')!;
    expect(bookOf(reopen)).toBe(`${OTHER}:周一`);
    reopen.focus(); await enter();
    expect([bookOf(focused()), focused().getAttribute('data-person-action')]).toEqual([`${OTHER}:周一`, 'keep-apart']);
    // Held down, Enter goes back and forth on this one Book. A merge asked for lands on 取消, never on the merge itself.
    for (let count = 0; count < 5; count += 1) { await enter(); expect(bookOf(focused())).toBe(`${OTHER}:周一`); }
    root.querySelectorAll('[data-person-action="same"]').find((node) => bookOf(node) === `${THIRD}:周一`)!.click(); await flush();
    expect([bookOf(focused()), focused().getAttribute('data-person-action')]).toEqual([`${THIRD}:周一`, 'cancel-merge']);
    for (let count = 0; count < 5; count += 1) { await enter(); expect(bookOf(focused())).toBe(`${THIRD}:周一`); }
    expect(changeBookPerson).not.toHaveBeenCalled();
  });

  /** A Book with two authors and chapters, whose save another window beat once. */
  async function refusedOnce(open: 'chapters' | 'split', after: Partial<BookSignatureProjection> = {}, books = ['本书名', '旧书', '新书']) {
    const made = await mounted(signature({ state: 'confirmed', otherBooks: 2, candidates: [] }));
    const chapters = ['第五章', '第六章', '第七章', '第八章'].map((title, index) => ({ blockId: `blk_${String(index).repeat(24)}`, title }));
    const persons = (basis: number, facts: Partial<BookSignatureProjection> = {}): BookPersonsProjection => ({ bookId: BOOK, peopleVersion: 1, basis, former: [], chapters,
      signatures: [signature({ state: 'confirmed', otherBooks: 2, candidates: [], ...facts }), signature({ name: '吴二', position: 2, candidates: [] })], answers: { author: 'coauthors-unclear', editor: 'unlinked' } });
    const profile = (titles: string[]): PersonProfileProjection => ({ bookId: BOOK, role: 'author', basis: 3, signatures: ['周一'], merges: [], acts: [],
      books: titles.map((bookTitle, index) => ({ bookId: index === 0 ? BOOK : `book-${bookTitle}`, bookTitle, name: '周一', chapters: [], from: null, until: null, current: true })) });
    made.api.inspectBookPersons.mockImplementation(async () => persons(3));
    made.api.inspectPersonProfile.mockImplementation(async () => profile(['本书名', '旧书', '北岸']));
    const root = new MiniElement('section');
    miniDocument.body.append(root);
    mountPersonIdentity({ root: root as unknown as HTMLElement, bookId: BOOK, api: made.api, setStatus: made.setStatus, errorMessage: (error) => (error as Error).message, openBook: made.openBook });
    await flush();
    const press = async (action: string): Promise<void> => { root.querySelector(`[data-person-action="${action}"]`)!.click(); await flush(); };
    await press('profile'); await press(open);
    made.changeBookPerson.mockImplementationOnce(async () => {
      made.api.inspectBookPersons.mockImplementation(async () => persons(5, after));
      made.api.inspectPersonProfile.mockImplementation(async () => profile(books));
      throw new Error('人员的关联在查看后有了新的记录，请看过再确认。');
    });
    return { ...made, root, press, alert: () => root.querySelector('[role="alert"]')!, chapters, persons };
  }

  it('keeps the chapters just chosen when a save is refused, says what moved and what to do, and saves them on the next press', async () => {
    const { root, press, alert, chapters, changeBookPerson } = await refusedOnce('chapters');
    const box = (index: number): MiniElement => root.querySelector(`[data-person-chapter="${chapters[index]!.blockId}"]`)!;
    for (const index of [1, 2, 3]) { box(index).checked = true; box(index).dispatchEvent({ type: 'change', bubbles: true }); }
    root.querySelector('.person-chapters')!.scrollTop = 120;
    await press('save-chapters');
    expect(alert().textContent).toBe('还没有保存：别的书的关联刚刚改过，这个署名没有变。你勾选的章节都还在，核对后再按一次「保存章节」。');
    expect([focused() === alert(), root.querySelector('.person-chapters')!.scrollTop, [0, 1, 2, 3].map((index) => box(index).checked)]).toEqual([true, 120, [false, true, true, true]]);
    await press('save-chapters');
    expect(changeBookPerson.mock.lastCall![0]).toMatchObject({ basis: 5, change: { kind: 'chapters', blockIds: [1, 2, 3].map((index) => chapters[index]!.blockId) } });
  });

  it('names the chapters or the withdrawal another window made, and closes a form whose person is gone', async () => {
    const elsewhere = await refusedOnce('chapters', { chapters: [{ blockId: `blk_${'0'.repeat(24)}`, title: '第五章' }] });
    await elsewhere.press('save-chapters');
    expect(elsewhere.alert().textContent).toContain('这个署名负责的章节在别处改成了「第五章」');
    const gone = await refusedOnce('chapters', { state: 'withdrawn', otherBooks: 0 });
    await gone.press('save-chapters');
    expect([gone.root.querySelector('[data-person-chapter]'), gone.alert().textContent]).toEqual([null, '还没有保存：这个署名在别处改成了「已撤销 · 只按本书署名使用」。请先重新确认这个署名。']);
  });

  it('keeps the choices of a refused split, and names the Books that came and went', async () => {
    const { root, press, alert, changeBookPerson } = await refusedOnce('split', { otherBooks: 2 });
    const select = (title: string): MiniElement => root.querySelector(`[data-person-split="book-${title}:周一"]`)!;
    select('旧书').value = 'apart'; select('旧书').dispatchEvent({ type: 'change', bubbles: true });
    await press('save-split');
    expect(alert().textContent).toBe('还没有保存：别的书的关联刚刚改过，这个署名没有变。《北岸》已不在这份档案里。《新书》是刚加入的，请为它选一项。你选好的都还在，核对后再按一次「确认拆分」。');
    expect([select('旧书').value, select('新书').value]).toEqual(['apart', 'stay']);
    await press('save-split');
    expect(changeBookPerson.mock.lastCall![0].change).toMatchObject({ kind: 'split', assignments: [{ to: 'stay' }, { bookId: 'book-旧书', to: 'apart' }, { bookId: 'book-新书', to: 'stay' }] });
  });

  it('shows the choices being saved, not the ones before them, until the save answers', async () => {
    const { root, chapters, changeBookPerson } = await refusedOnce('chapters');
    changeBookPerson.mockReset();
    const answer = Promise.withResolvers<never>();
    changeBookPerson.mockImplementationOnce(() => answer.promise);
    const box = root.querySelector(`[data-person-chapter="${chapters[2]!.blockId}"]`)!, save = root.querySelector('[data-person-action="save-chapters"]')!;
    box.checked = true; box.dispatchEvent({ type: 'change', bubbles: true });
    save.focus(); save.click(); await flush();
    expect([root.querySelector(`[data-person-chapter="${chapters[2]!.blockId}"]`), box.checked, box.disabled, focused() === save, root.getAttribute('aria-busy')]).toEqual([box, true, true, true, 'true']);
    save.click(); await flush();
    expect(changeBookPerson).toHaveBeenCalledOnce();
  });

  it('counts every Book with the name, starts at the head of the list, offers the rest, and stays at the Book just decided', async () => {
    const many = Array.from({ length: 21 }, (_, index) => candidate(`book-${index}`, `同名${index}`));
    const { root, api, press, changeBookPerson } = await mounted(signature({ candidates: many }));
    expect(root.textContent).toContain('未关联 · 别的书也有这个署名（21）');
    await press('choose');
    const rows = (): MiniElement[] => root.querySelectorAll('[data-person-candidate]');
    expect([focused().textContent, rows().length]).toEqual(['别的书里有 21 处相同的署名，其中 21 处还没有决定。先列出 20 处，列表末尾可以接着列出。', 20]);
    await press('more');
    expect([rows().length, bookOf(focused()), root.querySelector('[data-person-action="more"]')]).toEqual([21, 'book-20:周一', null]);
    // The service lists what is decided last; on screen nothing moves, and the Book decided keeps its place and the focus.
    changeBookPerson.mockImplementationOnce(async () => ({ completionLabel: '已记为不是同一个人',
      persons: { ...await api.inspectBookPersons(), basis: 4, signatures: [signature({ candidates: [...many.filter((_, index) => index !== 7), { ...many[7]!, relation: 'different' }] })] } }));
    rows()[7]!.querySelector('[data-person-action="different"]')!.click(); await flush();
    expect(rows().map((node) => node.getAttribute('data-person-candidate'))).toEqual(many.map(({ bookId }) => `${bookId}:周一`));
    expect([focused() === rows()[7], rows()[7]!.textContent.includes('已记为不是同一个人'), root.querySelector('[data-person-state]')!.getAttribute('data-person-state')]).toEqual([true, true, 'unlinked']);
    expect(root.textContent).toContain('别的书也有这个署名（20）');
  });

  it('says it is searching until the answer comes, and how many it found', async () => {
    const { root, api, press } = await mounted(signature());
    await press('choose');
    const answer = Promise.withResolvers<{ bookId: string; found: PersonCandidate[]; total: number }>();
    api.findPersonSignatures.mockImplementationOnce(() => answer.promise);
    const input = root.querySelector('[data-person-input="find"]')!;
    input.value = '笔名'; input.dispatchEvent({ type: 'input', bubbles: true });
    await press('find');
    expect(root.querySelector('[data-person-finding]')!.textContent).toBe('正在查找…');
    answer.resolve({ bookId: BOOK, found: [candidate(THIRD, '双桥合集', { name: '合成笔名' })], total: 1 }); await flush();
    expect([focused().textContent, root.textContent.includes('正在查找…')]).toEqual(['按“笔名”找到 1 处署名。', false]);
  });

  it('names the confirmed person beside the brief’s own signature, and nothing for an unconfirmed one', () => {
    expect([bookBriefPersonText({ field: 'authors', name: '周一' }), bookBriefPersonText({ field: 'editors', name: '郑三', sharedWith: 0 }), bookBriefPersonText({ field: 'authors', name: '周一', sharedWith: 2 })])
      .toEqual(['作者 周一', '责编 郑三（已确认）', '作者 周一（已确认，另有 2 本书）']);
  });
});
