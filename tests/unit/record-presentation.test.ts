import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRecordPresentation } from '../../src/renderer/record-presentation.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import type { BookRecordPresentation } from '../../src/shared/protocol.js';
import { installMiniDom, MiniElement } from '../support/mini-dom.js';

let restore: () => void;
beforeEach(() => { restore = installMiniDom(); setTechnicalLayerVisible(false); });
afterEach(() => { restore(); setTechnicalLayerVisible(false); });

const element = (tag: string, className = '', text = '') => {
  const node = new MiniElement(tag); node.className = className; node.textContent = text;
  Object.defineProperty(node, 'childNodes', { get: () => node.children }); return node;
};
function present() {
  const open = vi.fn(async () => undefined), status = vi.fn();
  const button = (label: string, style: string, action: () => void) => { const node = element('button', style, label); node.addEventListener('click', action); return node; };
  const records = createRecordPresentation({
    element, button, setStatus: status, rendererErrorMessage: (_error: unknown, fallback: string) => fallback,
    instantValue: (iso: string) => element('dd', '', iso), requestBookWorkbenchRoute: open,
    listSection: () => element('section'), reimportRangeLine: () => '', reimportUnfollowedLine: () => '',
  } as unknown as Parameters<typeof createRecordPresentation>[0]);
  return { ...records, open, status };
}
const revision = { kind: 'revision', label: 'revision', revisionId: 'r-1', manuscriptId: 'm-1', branchId: 'b-1', revisionLabel: '第 3 版',
  revisionDigest: 'digest', sourceVersionId: 's-1', createdAt: '2026-11-01T08:30:00Z' } as unknown as BookRecordPresentation;

describe('a Book record in the editor\'s words', () => {
  it('names the record plainly and keeps identities to the technical layer', () => {
    const { recordPresentation, editorialRecordLabel } = present();
    expect(editorialRecordLabel(revision)).toBe('稿件版本');
    const text = recordPresentation(revision).textContent;
    expect(text).toContain('第 3 版');
    expect(text).not.toContain('r-1');
    setTechnicalLayerVisible(true);
    expect(recordPresentation(revision).textContent).toContain('r-1');
  });

  it('opens the exact historical revision from the record', async () => {
    const { recordPresentation, open } = present();
    const detail = recordPresentation(revision) as unknown as MiniElement;
    detail.querySelector('[data-open-revision-id]')!.click();
    await Promise.resolve();
    expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'revision', revisionId: 'r-1' });
  });
});
