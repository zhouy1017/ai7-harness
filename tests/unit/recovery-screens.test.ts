import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRecoveryScreens } from '../../src/renderer/recovery-screens.js';
import { navigation } from '../../src/renderer/navigation-generation.js';
import type { RecoveryComparisonProjection } from '../../src/shared/protocol.js';
import { installMiniDom, MiniElement } from '../support/mini-dom.js';

let restore: () => void;
beforeEach(() => { restore = installMiniDom(); navigation.commit(); vi.stubGlobal('requestAnimationFrame', () => 0); });
afterEach(() => { restore(); vi.unstubAllGlobals(); });
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

const element = (tag: string, className = '', text = '') => {
  const node = new MiniElement(tag); node.className = className; node.textContent = text;
  Object.defineProperty(node, 'childNodes', { get: () => node.children }); return node;
};
const candidate = (kind: 'journal' | 'checkpoint') => ({ kind, candidateId: `${kind}-1`, title: kind === 'journal' ? '最近保存' : '上一个保存点', revisionId: `${kind}-rev`,
  revisionDigest: 'digest', revisionLabel: '第 2 版', journalSequence: 7, durableAt: '2026-11-01T08:30:00Z', coveredChangeExtent: '全部', verification: '已校验',
  limitation: '无', snapshotId: null });
const recovery = { attentionId: 'attention', attentionVersion: 4, status: 'pending', unresolvedCount: 1, bookId: 'book', bookTitle: '示例图书',
  manuscriptId: 'manuscript', branchId: 'branch', branchName: '主稿件',
  lastDurableEditBoundary: { journalSequence: 7, durableAt: '2026-11-01T08:30:00Z', coveredChangeExtent: '全部', uncertainty: '' },
  journal: candidate('journal'), checkpoint: candidate('checkpoint'), snapshot: { state: 'none', limitation: '没有独立快照' }, otherPriorWork: [] } as unknown as RecoveryComparisonProjection;

function mount() {
  const screen = new MiniElement('main'); const restored = { window: { deliverable: 'manuscript' }, descendantRevisionLabel: '第 3 版' };
  const api = { restoreRecovery: vi.fn(async () => restored), abandonImportDraft: vi.fn(async () => ({ state: 'none' })) };
  const button = (label: string, style: string, action: () => void) => { const node = element('button', style, label); node.addEventListener('click', action); return node; };
  const options = { element, button, setStatus: vi.fn(), api, rendererErrorMessage: (_error: unknown, fallback: string) => fallback, panel: () => element('section'),
    technicalDetails: () => element('details'), instantValue: (iso: string) => element('dd', '', iso),
    replaceScreen: (_state: string, content: MiniElement) => screen.replaceChildren(content), openEditorWindow: vi.fn(async () => undefined),
    renderStartupProjection: vi.fn(async () => undefined), renderError: vi.fn(), initializeStartup: vi.fn(), agentWorkspaceReturns: new WeakMap(),
  };
  const screens = createRecoveryScreens(options as unknown as Parameters<typeof createRecoveryScreens>[0]);
  return { screen, api, options, ...screens };
}
const press = (screen: MiniElement, label: string) => screen.querySelectorAll('button').find((node) => node.textContent === label)!;

describe('choosing what to restore a manuscript from', () => {
  it('restores only after the editor picks a source, and opens the restored manuscript', async () => {
    const { screen, api, options, renderManuscriptRecovery } = mount();
    renderManuscriptRecovery(recovery);
    expect(press(screen, '恢复为新版本').disabled).toBe(true);
    const radio = screen.querySelectorAll('input').find((node) => node.value === 'checkpoint-1')!;
    radio.checked = true; radio.dispatchEvent({ type: 'change' });
    press(screen, '恢复为新版本').click(); await flush();
    expect(api.restoreRecovery).toHaveBeenCalledExactlyOnceWith({ attentionId: 'attention', expectedAttentionVersion: 4, selection: { kind: 'checkpoint' } });
    expect(options.openEditorWindow).toHaveBeenCalledWith({ deliverable: 'manuscript' }, '示例图书');
  });

  it('gives up an interrupted import and carries on from what the service says is next', async () => {
    const { screen, api, options, abandonAndContinue } = mount();
    await abandonAndContinue({ draftId: 'draft', draftVersion: 2 });
    expect(api.abandonImportDraft).toHaveBeenCalledExactlyOnceWith({ draftId: 'draft', expectedDraftVersion: 2 });
    expect(options.renderStartupProjection).toHaveBeenCalledOnce();
    expect(screen.children).toHaveLength(0);
  });
});
