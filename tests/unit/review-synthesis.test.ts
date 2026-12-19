import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reviewSynthesisGenerateRow, reviewSynthesisNode } from '../../src/renderer/review-synthesis.js';
import { modelServiceChannels } from '../../src/service/launch-policy.js';
import { MODEL_SERVICE_ROUTE_BINDINGS } from '../../src/shared/protocol.js';
import { installMiniDom } from '../support/mini-dom.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { SAMPLE1_SYNTHESIS } from '../support/review-synthesis-projection.js';

let restore: () => void;
beforeEach(() => { restore = installMiniDom(); setTechnicalLayerVisible(false); });
afterEach(() => { setTechnicalLayerVisible(false); restore(); });

it('keeps the compact summary native and makes every cited index an actionable evidence control', () => {
  const jump = vi.fn();
  const node = reviewSynthesisNode(SAMPLE1_SYNTHESIS, '编辑选择的模型@high', jump);
  expect(node.querySelector('.review-synthesis-model')?.textContent).toBe('编辑选择的模型@高');
  setTechnicalLayerVisible(true);
  expect(reviewSynthesisNode(SAMPLE1_SYNTHESIS, '编辑选择的模型@high', jump).querySelector('.review-synthesis-model')?.textContent).toBe('编辑选择的模型@high');
  setTechnicalLayerVisible(false);
  expect(node.tagName).toBe('DETAILS');
  expect(node.hasAttribute('open')).toBe(false);
  expect(node.querySelector('summary')?.textContent).toContain('1 组共性问题');
  expect(node.textContent).not.toContain('rvf_');
  expect(node.textContent).not.toContain('blk_');
  const evidence = node.querySelector<HTMLButtonElement>('[data-synthesis-evidence="e1"]')!;
  expect(evidence.textContent).toContain('第一章');
  evidence.click();
  expect(jump).toHaveBeenCalledWith(SAMPLE1_SYNTHESIS.evidence[0]);
});

it('retains a removed finding quotation without exposing a broken jump', () => {
  const node = reviewSynthesisNode({ ...SAMPLE1_SYNTHESIS,
    evidence: SAMPLE1_SYNTHESIS.evidence.map((entry) => ({ ...entry, status: 'absent', blockId: null })) }, undefined, vi.fn());
  expect(node.querySelector('button')).toBeNull();
  expect(node.textContent).toContain('已不在当前稿件中');
  expect(node.textContent).toContain(SAMPLE1_SYNTHESIS.evidence[0]!.quote);
});

it('shows the missing or budget reason before expanding the summary', () => {
  const node = reviewSynthesisNode({ ...SAMPLE1_SYNTHESIS, state: 'budget', summary: null,
    detail: '本次审阅已用完预算，逐条发现仍可处理。' }, undefined, vi.fn());
  expect(node.querySelector('summary')?.textContent).toContain('已用完预算');
});

it('asks for no summary while the model settings cannot be read, and asks with the review\'s own choice once they are (#1887)', async () => {
  const route = 'opencode-go';
  const choice = { modelConnectionId: 'c', modelId: MODEL_SERVICE_ROUTE_BINDINGS[route].modelId, reasoningEffort: 'off' }, generate = vi.fn();
  let broken = true;
  const row = reviewSynthesisGenerateRow(choice, async () => {
    if (broken) throw new Error('unreadable');
    return { settings: { channels: modelServiceChannels(), roles: [], routeChoice: {
      routes: [{ route, connection: { connectionId: choice.modelConnectionId, credentialOperationState: 'ready' } }],
    } } as never, favourites: {} };
  }, generate);
  const press = (selector: string): void => row.querySelector<HTMLElement>(selector)!.click();
  await vi.waitFor(() => expect(row.querySelector('.dispatch-chooser summary')!.textContent).toBe('模型 没有读到 ▾'));
  press('[data-review-action="generate-synthesis"]');
  expect(generate).not.toHaveBeenCalled();
  expect(row.querySelector('.task-bar-refusal')!.textContent).toContain('没有读到模型设置');
  broken = false; press('[data-dispatch-reread]');
  await vi.waitFor(() => expect(row.querySelector('.task-bar-refusal')!.textContent).toBe(''));
  press('[data-review-action="generate-synthesis"]');
  expect(generate).toHaveBeenCalledExactlyOnceWith(choice);
});

it('refuses a recorded but no longer configured recipient without falling back to another model', async () => {
  const generate = vi.fn();
  const row = reviewSynthesisGenerateRow({ modelConnectionId: 'c', modelId: 'm', reasoningEffort: 'high' },
    async () => ({ settings: { channels: [], roles: [], routeChoice: { routes: [] } } as never, favourites: {} }), generate);
  await vi.waitFor(() => expect(row.querySelector('.dispatch-chooser summary')!.textContent).toContain('现在不能使用'));
  row.querySelector<HTMLElement>('[data-review-action="generate-synthesis"]')!.click();
  expect(generate).not.toHaveBeenCalled();
  expect(row.querySelector('.task-bar-refusal')!.textContent).toContain('不会改用其他模型');
  const reset = Array.from(row.querySelectorAll('button')).find(button => button.textContent === '恢复默认')!;
  reset.click();
  expect(row.querySelector('.task-bar-refusal')!.textContent).toBe('');
  expect(generate).not.toHaveBeenCalled();
});
