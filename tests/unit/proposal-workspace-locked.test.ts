import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountProposalWorkspace, proposalAcceptBlock, proposalApplyReady } from '../../src/renderer/proposal-workspace.js';
import type { ProposalNavigatorItem, ProposalWorkspaceProjection } from '../../src/shared/protocol.js';
import { installMiniDom, miniDocument, MiniElement } from '../support/mini-dom.js';

// #1770: a passage whose adopted 修正 was undone keeps that adoption, so the service says 原建议 can no longer be applied there
// (`originalApplyBlockedByRevision` on the navigator item). 修改建议工作区 follows that fact: no 拟采纳 that could never be
// written, nothing held sent by 应用已采纳修改, and what was decided before stays as it was recorded. Synthetic samples only.
const ONE = '这处文字采纳过一个修正，原建议不能再应用。';
const GROUP = '这一组里有一处文字采纳过一个修正，原建议不能再应用，所以这一组不能拟采纳。';

const item = (name: string, extra: Partial<ProposalNavigatorItem> = {}): ProposalNavigatorItem => ({
  markId: `m-${name}`, itemId: `i-${name}`, blockId: `b-${name}`, position: 1, fromGrapheme: 0, toGrapheme: 2, chapterBlockId: null, chapter: '示例章',
  changeType: 'replace', baseRevisionId: 'revision', stale: false, anchorState: 'exact', conflict: false, loaded: true, otherVersion: false, atomicGroupId: null,
  atomicReason: null, draft: null, draftOrdinal: 0, decisionId: null, disposition: null, appliedRevisionId: null, ...extra,
});
const held = (name: string, extra: Partial<ProposalNavigatorItem> = {}): ProposalNavigatorItem => item(name, { ...extra, originalApplyBlockedByRevision: true });
const accepted = { decisionId: 'decision', disposition: 'accepted' } as const;
const decided = (items: ProposalNavigatorItem[]): Pick<ProposalWorkspaceProjection, 'items' | 'decision'> => ({
  items,
  decision: { decisionId: 'decision', supersedes: null, baseRevisionIds: ['revision'], currentRevisionId: 'revision', journalSequence: 0, actor: 'editor', recordedAt: '2026-12-13T00:00:00.000Z',
    items: items.filter((entry) => entry.decisionId !== null).map((entry) => ({ markId: entry.markId, itemId: entry.itemId, disposition: entry.disposition === 'accepted' ? 'accepted' : 'rejected', decisionId: 'decision' })),
    unresolved: [] },
});

describe('拟采纳 on a passage that adopted a 修正 (#1770)', () => {
  it('holds one item with its reason, a whole group for one held member, and nothing else', () => {
    expect(proposalAcceptBlock([held('a')])).toBe(ONE);
    expect(proposalAcceptBlock([item('a', { atomicGroupId: 'g' }), held('b', { atomicGroupId: 'g' })])).toBe(GROUP);
    expect(proposalAcceptBlock([item('a')])).toBeNull();
    expect(proposalAcceptBlock([item('a', { atomicGroupId: 'g' }), item('b', { atomicGroupId: 'g' })])).toBeNull();
  });

  it('sends only what can be written from a decision recorded earlier, and counts the held items apart', () => {
    // Mixed: one accepted item is free, one was accepted before its passage was blocked.
    expect(proposalApplyReady(decided([item('free', accepted), held('old', accepted), item('no', { decisionId: 'decision', disposition: 'rejected' })])))
      .toEqual({ ready: ['m-free'], locked: 1 });
    // All blocked: nothing is sent.
    expect(proposalApplyReady(decided([held('a', accepted), held('b', accepted)]))).toEqual({ ready: [], locked: 2 });
    // A held member holds the accepted rest of its group: no part of a group is written alone.
    expect(proposalApplyReady(decided([item('a', { ...accepted, atomicGroupId: 'g' }), held('b', { ...accepted, atomicGroupId: 'g' }), item('c', accepted)])))
      .toEqual({ ready: ['m-c'], locked: 2 });
    // A held item that was rejected, or never decided, is nobody's count.
    expect(proposalApplyReady(decided([item('free', accepted), held('no', { decisionId: 'decision', disposition: 'rejected' }), held('open')]))).toEqual({ ready: ['m-free'], locked: 0 });
  });

  it('leaves a decision with no held item exactly as before: conflicts, unloaded, applied and other decisions stay out', () => {
    const items = [item('a', accepted), item('conflict', { ...accepted, conflict: true }), item('unloaded', { ...accepted, loaded: false }),
      item('applied', { ...accepted, appliedRevisionId: 'revision-2' }), item('other', { decisionId: 'earlier', disposition: 'accepted' })];
    const workspace = decided(items);
    expect(proposalApplyReady(workspace)).toEqual({ ready: ['m-a'], locked: 0 });
    expect(proposalApplyReady({ items, decision: null })).toEqual({ ready: [], locked: 0 });
  });
});

describe('修改建议工作区 with a held item (#1770)', () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installMiniDom();
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => { run(); return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
  });
  afterEach(() => { vi.unstubAllGlobals(); restore(); });
  const flush = async (): Promise<void> => { for (let turn = 0; turn < 30; turn += 1) await Promise.resolve(); };

  async function open(items: ProposalNavigatorItem[], active: string) {
    const projection = { ...decided(items), totalItems: items.length, nextOffset: null, bookId: 'book', manuscriptId: 'manuscript', branchId: 'branch', scopeDigest: 'scope',
      truncated: false, offerWorkspace: true, returnPosition: { blockId: null, activeMarkId: `m-${active}`, comparison: 'inline', review: 'all', chapterBlockId: null, changeType: null, expanded: false },
    } as unknown as ProposalWorkspaceProjection;
    const saveDraft = vi.fn(async () => projection);
    const record = vi.fn(async () => projection);
    const applyBatch = vi.fn(async (_input: { markIds: string[] }) => ({ application: { effectId: 'effect' } }));
    const unexpected = vi.fn(async () => { throw new Error('unexpected API operation'); });
    const calls = {
      inspectProposalWorkspace: vi.fn(async () => projection),
      getEditorialMarkCard: vi.fn(async (input: { markId: string }) => ({ markId: input.markId, suggestion: { itemId: 'i', changeType: 'replace', currentText: '示例原文', proposedText: '示例改后', rationale: '示例理由', atomicGroupId: null, decision: null, application: null } })),
      getManuscriptWindowAt: vi.fn(async () => ({ revisionId: 'revision', blocks: [] })),
      getManuscriptRail: vi.fn(async () => { throw new Error('no rail here'); }),
      saveProposalDecisionDraft: saveDraft, recordProposalDecision: record, applyChangeSuggestionBatch: applyBatch,
      inspectApplyReceipt: vi.fn(async () => ({ state: 'applied', reason: '', approvedAt: null, application: { changeCount: 1 }, branchId: 'branch', safeRetry: false, clientEffectId: 'effect' })),
      getManuscriptApplyOutcome: vi.fn(async () => ({ state: 'not-committed' })),
      listAgreedPlaces: vi.fn(async () => [{ ref: { scope: { bookId: 'book', revisionId: 'revision', runId: 'run' }, exportId: 'export', threadId: 'thread' }, state: 'retained', revision: 2, quote: '示例原话',
        basis: '', appliesTo: '这一处', exceptions: '', changed: false, ranges: [{ blockId: 'b-a', fromGrapheme: 0, toGrapheme: 2 }] }]),
    };
    const api = new Proxy(calls, { get: (target, key) => Reflect.get(target, key) ?? unexpected }) as never;
    const root = miniDocument.createElement('div');
    miniDocument.body.replaceChildren(root);
    const surface = mountProposalWorkspace({ root: root as never, api, input: { bookId: 'book', manuscriptId: 'manuscript', branchId: 'branch' } as never, bookId: 'book', bookTitle: '公开合成图书',
      setStatus: vi.fn(), returnToManuscript: vi.fn(async () => undefined), openConflict: vi.fn() });
    surface.start(); await flush();
    const control = (name: string): MiniElement | null => root.querySelector(`[data-proposal-action="${name}"]`);
    return { root, surface, saveDraft, record, applyBatch, unexpected, control, said: (): string => root.querySelector('[role="status"]')!.textContent };
  }

  it('asks about the settled item of a batch, applies the rest without it, and turns it down when the editor keeps it (#1935)', async () => {
    const refuse = (page: Awaited<ReturnType<typeof open>>) => page.applyBatch.mockRejectedValueOnce(Object.assign(new Error('这处和作者已经谈定。要重新打开吗？'), { code: 'AGREEMENT_SETTLED' }));
    const press = async (page: Awaited<ReturnType<typeof open>>, label: string) => { page.root.querySelectorAll('button').find((entry) => entry.textContent === label)!.click(); await flush(); await flush(); };
    const items = [item('a', { ...accepted, atomicGroupId: 'g' }), item('b', { ...accepted, atomicGroupId: 'g' }), item('c', accepted)];
    const page = await open(items, 'a');
    refuse(page); await press(page, '应用已采纳修改');
    expect(page.root.querySelector('.agreed-places')!.textContent).toContain('没有写入：「示例原话」和作者已经谈定。');
    // One member of a group is never left behind alone.
    await press(page, '跳过谈定的 1 处，应用其余 1 处');
    expect(page.applyBatch.mock.calls.map(([input]) => input.markIds)).toEqual([['m-a', 'm-b', 'm-c'], ['m-c']]);
    refuse(page); await press(page, '应用已采纳修改');
    await press(page, '保持原定');
    expect(page.saveDraft.mock.calls).toEqual([[expect.objectContaining({ markIds: ['m-a', 'm-b'], disposition: 'rejected', atomicGroupId: 'g' })]]);
    expect(page.record).toHaveBeenCalledTimes(1);
    expect(page.root.querySelector('.agreed-places')!.hidden).toBe(true);
    page.surface.destroy();
  });

  it('offers no 拟采纳 on a held item, says why, and keeps 拟拒绝 and 暂不决定', async () => {
    const page = await open([held('a'), item('b')], 'a');
    expect(page.control('draft-accepted')!.disabled).toBe(true);
    expect(page.root.querySelector('[data-proposal-apply-blocked]')!.textContent).toBe(ONE);
    expect([page.control('draft-rejected')!.disabled, page.control('draft-deferred')!.disabled]).toEqual([false, false]);
    page.control('draft-accepted')!.click(); await flush();
    expect(page.saveDraft).not.toHaveBeenCalled();
    page.control('draft-rejected')!.click(); await flush();
    expect(page.saveDraft).toHaveBeenCalledTimes(1);
    expect(page.saveDraft.mock.calls[0]).toEqual([expect.objectContaining({ markIds: ['m-a'], disposition: 'rejected' })]);
    page.surface.destroy();
  });

  it('holds a whole group for one held member, and leaves an ordinary item as it was', async () => {
    const group = await open([item('a', { atomicGroupId: 'g', atomicReason: '示例依赖' }), held('b', { atomicGroupId: 'g', atomicReason: '示例依赖' })], 'a');
    expect(group.control('draft-accepted')!.disabled).toBe(true);
    expect(group.root.querySelector('[data-proposal-apply-blocked]')!.textContent).toBe(GROUP);
    group.surface.destroy();
    const plain = await open([item('a'), held('b')], 'a');
    expect(plain.control('draft-accepted')!.disabled).toBe(false);
    expect(plain.root.querySelector('[data-proposal-apply-blocked]')).toBeNull();
    plain.surface.destroy();
  });

  it('keeps an earlier accepted decision as it was recorded, says it cannot be applied, and 应用已采纳修改 writes only the rest', async () => {
    const mixed = await open([held('old', accepted), item('free', accepted)], 'old');
    expect(mixed.root.querySelector('.proposal-comparison')!.textContent).toContain('已采纳 · 尚未应用');
    expect(mixed.root.querySelector('[data-proposal-apply-blocked]')!.textContent).toBe(ONE);
    mixed.control('apply-accepted')!.click(); await flush(); await flush();
    expect(mixed.applyBatch).toHaveBeenCalledTimes(1);
    expect(mixed.applyBatch.mock.calls[0]![0].markIds).toEqual(['m-free']);
    expect(mixed.said()).toBe('已接受并写入 1 项修改。有 1 项已采纳的修改没有写入：所在的文字或同组的修改采纳过修正，原建议不能再应用。');
    mixed.surface.destroy();
    const all = await open([held('old', accepted), held('second', accepted)], 'old');
    all.control('apply-accepted')!.click(); await flush(); await flush();
    expect(all.applyBatch).not.toHaveBeenCalled();
    expect(all.said()).toBe('决定已记录；没有可应用的已采纳修改，稿件未发生变化。有 2 项已采纳的修改没有写入：所在的文字或同组的修改采纳过修正，原建议不能再应用。');
    all.surface.destroy();
  });
});
