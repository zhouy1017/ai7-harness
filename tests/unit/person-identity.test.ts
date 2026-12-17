import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bookBriefPersonText } from '../../src/shared/protocol/book-brief.js';
import type { BookPersonsProjection, BookSignatureProjection, ChangeBookPersonInput, PersonProfileProjection } from '../../src/shared/protocol/person-identity.js';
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

const signature = (facts: Partial<BookSignatureProjection> = {}): BookSignatureProjection => ({ role: 'author', name: '周一', position: 1, state: 'unlinked', otherBooks: 0, chapters: [],
  candidates: [{ bookId: OTHER, bookTitle: '旧书', name: '周一', confirmed: false, relation: 'open' }], ...facts });
async function mounted(first: BookSignatureProjection, profile: Partial<PersonProfileProjection> = {}) {
  const persons: BookPersonsProjection = { bookId: BOOK, peopleVersion: 1, basis: 3, signatures: [first], answers: { author: first.state === 'confirmed' ? 'confirmed' : 'unlinked', editor: 'unlinked' }, former: [{ role: 'editor', name: '郑三', confirmed: true, until: null }], chapters: [] };
  const book = { name: '周一', chapters: [], from: null, until: null, current: true };
  const shown: PersonProfileProjection = { bookId: BOOK, role: 'author', basis: 4, signatures: ['周一'], merges: [], acts: [{ at: '2026-12-17T01:00:00.000Z', text: '《旧书》：确认了署名「周一」' }],
    books: [{ ...book, bookId: BOOK, bookTitle: '本书名' }, { ...book, bookId: OTHER, bookTitle: '旧书' }], ...profile };
  const changeBookPerson = vi.fn(async (_input: ChangeBookPersonInput) => ({ completionLabel: '已确认是同一个人', persons: { ...persons, basis: 4, signatures: [signature({ state: 'confirmed', otherBooks: 1, candidates: [] })] } }));
  const api = { inspectBookPersons: vi.fn(async () => persons), inspectPersonProfile: vi.fn(async () => shown), findPersonSignatures: vi.fn(async () => ({ bookId: BOOK, found: [] })), changeBookPerson };
  const root = new MiniElement('section'), setStatus = vi.fn(), openBook = vi.fn();
  miniDocument.body.append(root);
  mountPersonIdentity({ root: root as unknown as HTMLElement, bookId: BOOK, api, setStatus, errorMessage: (error) => (error as Error).message, openBook });
  await flush();
  const press = async (action: string): Promise<void> => { root.querySelector(`[data-person-action="${action}"]`)!.click(); await flush(); };
  return { root, api, changeBookPerson, press, setStatus, openBook };
}

describe('the signatures on a Book’s 工作概览', () => {
  it('offers an equal name without linking it, confirms on a press, and then lists the person’s Books with no identifier', async () => {
    const { root, changeBookPerson, press, openBook } = await mounted(signature());
    expect(root.textContent).toContain('未关联 · 别的书也有这个署名（1）');
    expect(root.textContent).toContain('以前的责编：郑三');
    await press('choose');
    expect(root.textContent).toContain('只确认是同一个人。各书的授权、学习许可和已有偏好都不变。');
    expect(changeBookPerson).not.toHaveBeenCalled();
    await press('same');
    expect(changeBookPerson).toHaveBeenCalledExactlyOnceWith({ bookId: BOOK, role: 'author', name: '周一', basis: 3, change: { kind: 'confirm', same: { bookId: OTHER, name: '周一' } } });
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
    await press('undo-merge');
    expect(changeBookPerson.mock.calls[1]![0].change).toEqual({ kind: 'undo-merge', mergeId: MERGE });
  });

  it('keeps a pair told apart closed until the editor reopens it, and reads again after a refused act', async () => {
    const { root, api, changeBookPerson, press } = await mounted(signature({ candidates: [{ bookId: OTHER, bookTitle: '旧书', name: '周一', confirmed: true, relation: 'different' }] }));
    await press('choose');
    expect([root.querySelector('[data-person-action="same"]'), root.textContent.includes('已记为同名的两个人')]).toEqual([null, true]);
    await press('reopen');
    changeBookPerson.mockRejectedValueOnce(new Error('人员的关联在查看后有了新的记录，请看过再确认。'));
    await press('same');
    expect(root.querySelector('[role="alert"]')!.textContent).toContain('请看过再确认');
    expect(api.inspectBookPersons).toHaveBeenCalledTimes(2);
  });

  it('names the confirmed person beside the brief’s own signature, and nothing for an unconfirmed one', () => {
    expect([bookBriefPersonText({ field: 'authors', name: '周一' }), bookBriefPersonText({ field: 'editors', name: '郑三', sharedWith: 0 }), bookBriefPersonText({ field: 'authors', name: '周一', sharedWith: 2 })])
      .toEqual(['作者 周一', '责编 郑三（已确认）', '作者 周一（已确认，另有 2 本书）']);
  });
});
