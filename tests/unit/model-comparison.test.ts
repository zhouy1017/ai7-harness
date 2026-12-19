import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setTechnicalLayerVisible, technicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { createModelComparison, type ComparedFinding } from '../../src/renderer/model-comparison.js';
import { capacityOf, comparePairs, comparisonFailureReason, comparisonConditions, comparisonVerdict, replacementForCard, toolSupportOf, type ComparisonFacts } from '../../src/service/review/model-comparison-conditions.js';
import { modelProfileFor } from '../../src/service/provider/model-profile.js';
import type { ModelComparisonItem, ModelComparisonPreviewProjection, ModelComparisonProjection, ModelComparisonRendererApi } from '../../src/shared/protocol/model-comparison.js';
import type { ModelServiceSettingsProjection } from '../../src/shared/protocol.js';
import { installMiniDom, miniDocument, MiniElement } from '../support/mini-dom.js';

const FACTS: ComparisonFacts = { manuscriptLabel: '第 1 稿', categoryLabel: '合成类别', passageCount: 1, omittedPassages: 0, clauses: 3, brief: false, preferences: { count: 0, current: true },
  materials: { titles: [], current: true }, skills: [], tools: { first: true, second: 'supported' }, web: false, laterStages: false, effort: { first: null, second: null }, capacity: 'fits', budget: { first: null, second: 900 } };
const standing = (change: Partial<ComparisonFacts>) => { const rows = comparisonConditions({ ...FACTS, ...change }); return [comparisonVerdict(rows), rows.filter((row) => row.state === 'different' || row.state === 'to-check').map((row) => row.id)]; };

describe('the conditions of both readings', () => {
  it('calls them the same only when nothing but the model differs', () => {
    expect(standing({})).toEqual(['same-conditions', []]);
    expect(standing({ tools: { first: true, second: 'unsupported' } })).toEqual(['not-comparable', ['tools']]);
    expect(standing({ tools: { first: true, second: 'to-check' } })).toEqual(['to-check', ['tools']]);
    expect(standing({ capacity: 'to-check', web: true, skills: ['合成技能'], laterStages: true, materials: { titles: ['甲'], current: false }, preferences: { count: 2, current: false }, effort: { first: 'high', second: null } }))
      .toEqual(['not-comparable', ['rules', 'evidence', 'skills', 'web', 'stages', 'effort', 'capacity']]);
  });

  it('takes a tool for supported only from a settled record of the exact model', () => {
    const model = modelProfileFor('opencode-go', 'deepseek-v4.1-flash')!, record = (toolCalling: 'none' | 'function', kind: 'vendor-documentation' | 'unverified') =>
      ({ ...model, capabilities: { ...model.capabilities, toolCalling }, evidence: { ...model.evidence, toolCalling: { kind } as never } });
    expect([toolSupportOf(model), toolSupportOf(model, record('none', 'vendor-documentation')), toolSupportOf(model, record('none', 'unverified')), toolSupportOf(model, record('function', 'unverified'))])
      .toEqual(['supported', 'unsupported', 'to-check', 'to-check']);
    // The protocol family alone says nothing of a model nobody has recorded.
    expect(toolSupportOf(modelProfileFor('opencode-go', 'synthetic-unlisted')!)).toBe('to-check');
    expect([capacityOf(null, '甲', null), capacityOf(1_000, '甲乙', 100), capacityOf(100, '甲'.repeat(60), null), capacityOf(100, '甲'.repeat(900), null)]).toEqual(['to-check', 'fits', 'to-check', 'too-small']);
  });

  it('pairs the same words, reads one change the same in a wider quotation, and puts it into the card only where it fits', () => {
    const item = (itemId: string, from: number, quote: string, replacement: string | null) => ({ itemId, blockId: 'b', fromGrapheme: from, toGrapheme: from + quote.length, quote, replacement, severityLabel: '建议处理', note: '合成' });
    const first = [item('a', 2, '丙丁', '丙子'), item('c', 8, '壬', '癸')], wider = item('x', 0, '甲乙丙丁戊', '甲乙丙子戊'), later = item('y', 20, '末', null);
    expect(comparePairs(first, [wider, later])).toEqual({ pairs: [{ firstItemId: 'a', secondItemId: 'x', sameWording: true, sameSeverity: true, sameReason: true }], onlyFirst: ['c'], onlySecond: ['y'] });
    const card = first[0]!;
    expect([replacementForCard(card, wider), replacementForCard(card, item('z', 3, '丁', '丑')), replacementForCard(card, item('z', 0, '甲乙丙丁', '全改')), replacementForCard(card, item('z', 3, '丁戊', '丑')), replacementForCard({ ...card, blockId: 'other' }, wider)])
      .toEqual(['丙子', '丙丑', null, null, null]);
  });
});

const CARD: ComparedFinding = { findingId: 'rvf_first', categoryId: 'literary-expression', status: 'pending', chapterBlockId: 'chapter' };
const item = (itemId: string, replacement: string | null): ModelComparisonItem => ({ itemId, blockId: 'b', fromGrapheme: 0, toGrapheme: 4, quote: '原来这句', note: `理由 ${itemId}`, severityLabel: '建议处理', replacement, touchesKept: null });
const PREVIEW: ModelComparisonPreviewProjection = { finding: { reviewRunId: 'run', findingId: CARD.findingId }, categoryLabel: '合成', passages: [{ blockId: 'b', position: 7, role: 'disputed', text: '原来这句话。' }], omittedPassages: 0,
  conditions: comparisonConditions({ ...FACTS, tools: { first: true, second: 'unsupported' } }), verdict: 'not-comparable', first: { providerLabel: '合成渠道', modelLabel: '模型甲', effort: null }, second: null, expectedUsage: null, blocked: '请先选择要换用的模型。', receipt: null };
const RESULT = { ...PREVIEW, comparisonId: '1aaa', startedAt: '2030-01-01T00:00:00.000Z', outcome: 'completed', failure: null, first: { recipient: PREVIEW.first, items: [item(CARD.findingId, '原来那句')] },
  second: { recipient: { providerLabel: '合成渠道', modelLabel: '模型乙', effort: null }, items: [item('second', '改过这句')] }, pairs: [{ firstItemId: CARD.findingId, secondItemId: 'second', sameWording: false, sameSeverity: true, sameReason: false }],
  onlyFirst: [], onlySecond: [], manualSteps: ['两次改法不同的有 1 处，需要你来定。'], usage: null, stale: false, usable: [{ itemId: 'second', text: '改过这句', note: '理由' }] } as unknown as ModelComparisonProjection;
const SETTINGS = { channels: [{ route: 'opencode-go', channelLabel: '合成渠道', models: [{ modelId: 'model-a', modelLabel: '模型甲' }, { modelId: 'model-b', modelLabel: '模型乙' }] }],
  routeChoice: { routes: [{ route: 'opencode-go', connection: { connectionId: 'c', credentialOperationState: 'ready' } }] } } as unknown as ModelServiceSettingsProjection;

describe('the side panel', () => {
  let uninstall: () => void;
  beforeEach(() => { uninstall = installMiniDom(); });
  afterEach(() => uninstall());
  const settled = async (): Promise<void> => { for (let turn = 0; turn < 12; turn += 1) await Promise.resolve(); };

  function panel(latest: ModelComparisonProjection | null = null, settings = SETTINGS) {
    const root = miniDocument.createElement('div') as unknown as MiniElement;
    miniDocument.body.append(root);
    const calls: string[] = [], status: string[] = [], start = Promise.withResolvers<ModelComparisonProjection>(), record = { latest, stop: null as Error | null };
    const api: ModelComparisonRendererApi = {
      previewModelComparison: async ({ executionConfig }) => { calls.push(`preview ${executionConfig?.modelId ?? '-'}`); return executionConfig === undefined ? PREVIEW : { ...PREVIEW, blocked: null, receipt: 'r', second: { providerLabel: '合成渠道', modelLabel: '模型乙', effort: null } }; },
      startModelComparison: ({ executionConfig, receipt }) => { calls.push(`start ${executionConfig.modelId} ${receipt}`); return start.promise; },
      stopModelComparison: async () => { calls.push('stop'); if (record.stop !== null) throw record.stop; return { finding: PREVIEW.finding, comparison: record.latest }; },
      inspectModelComparison: async () => { calls.push('inspect'); return { finding: PREVIEW.finding, comparison: record.latest }; },
    };
    const drawn: string[] = [];
    const comparison: ReturnType<typeof createModelComparison> | undefined = createModelComparison({ api, root: root as unknown as HTMLElement, settings: async () => settings, setStatus: Object.assign((text: string) => { status.push(text); }, { settle: () => undefined }), errorMessage: (_error, fallback) => fallback,
      use: (_finding, text) => { calls.push(`use ${text}`); }, returnToCard: () => { calls.push('card'); }, redo: () => { calls.push('redo'); }, changed: (findingId) => { drawn.push(`${findingId}${comparison?.conceals(findingId) ? ' concealed' : ''}`); } });
    const entry = comparison!.entry('run', CARD) as unknown as MiniElement, find = (action: string) => root.querySelector(`[data-model-comparison="${action}"]`);
    const press = async (action: string): Promise<void> => { find(action)!.click(); await settled(); };
    const choose = async (value: string): Promise<void> => { const select = find('model')!; select.value = value; select.dispatchEvent({ type: 'change' }); await settled(); };
    const sheet = (): MiniElement => root.querySelector('dialog')!;
    return { root, calls, status, start, record, comparison: comparison!, drawn, sheet, notice: () => comparison!.notice('run', CARD) as unknown as MiniElement | null, open: async () => { entry.click(); await settled(); }, find, press, choose, text: () => root.textContent };
  }

  it('limits actual consumption to identified comparisons in developer mode and distinguishes unknown from zero', async () => {
    const prior = technicalLayerVisible;
    try {
      for (const technical of [false, true]) {
        setTechnicalLayerVisible(technical);
        const view = panel({ ...RESULT, usage: { inputTokens: 200, outputTokens: 147 } });
        await view.open();
        expect(view.text().includes('本次实际用量 347 Token')).toBe(technical);
      }
      const missing = panel(RESULT);
      await missing.open();
      expect(missing.text()).toContain('本次实际用量未提供');
    } finally { setTechnicalLayerVisible(prior); }
  });

  it('says what is read, by whom and what differs before it may start, and sends once on the editor’s own press', async () => {
    const view = panel();
    await view.open();
    expect(view.text()).toContain('只读这几处，不代表全书');
    expect(view.find('start')!.disabled).toBe(true);
    // The first reading's own model is not on the list.
    expect(view.root.querySelectorAll('option').map((option) => option.textContent)).toEqual(expect.arrayContaining(['请选择', '模型乙 · 合成渠道']));
    expect(view.root.querySelectorAll('option').map((option) => option.textContent)).not.toContain('模型甲 · 合成渠道');
    await view.choose('0');
    for (const words of ['「合成渠道」的 模型乙', '预计用量：未知', 'Token 是模型计算用量的单位', '不可直接比较', '这个模型不支持，不能查']) expect(view.text()).toContain(words);
    expect(view.calls).toEqual(['inspect', 'preview -', 'preview model-b']);
    await view.press('start');
    view.start.resolve(RESULT);
    await settled();
    expect(view.calls.slice(3)).toEqual(['start model-b r']);
    for (const words of ['第一次 · 模型甲', '这次 · 模型乙', '两次改法不同的有 1 处', '两次都没有动到你保留或锁定的地方']) expect(view.text()).toContain(words);
    await view.press('use');
    expect(view.calls.slice(4)).toEqual(['inspect']);
    expect(view.status).toEqual(['原文或这条意见刚有变化，没有采用。请重新查看。']);
  });

  it('hands the words to the card only while the record still offers them', async () => {
    const view = panel(RESULT);
    await view.open(); await view.press('use');
    expect(view.calls).toEqual(['inspect', 'inspect', 'use 改过这句']);
    await view.open(); await view.press('use-first');
    await view.open(); await view.press('redo');
    expect(view.calls.filter((call) => call !== 'inspect')).toEqual(['use 改过这句', 'card', 'redo']);
    view.record.latest = { ...RESULT, stale: true, usable: [] };
    await view.open();
    expect([view.find('use'), view.find('use-first'), view.find('stale') !== null]).toEqual([null, null, true]);
  });

  it('keeps the model names and every word that tells the readings apart hidden until asked', async () => {
    const view = panel();
    await view.open();
    const box = view.find('hide-names')!; box.checked = true; box.dispatchEvent({ type: 'change' });
    await view.choose('0'); await view.press('start');
    view.start.resolve(RESULT);
    await settled();
    for (const words of ['模型甲', '模型乙', '第一次', '这次']) expect(view.text()).not.toContain(words);
    expect(view.text()).toContain('结果甲');
    await view.press('show-names');
    expect(view.text()).toContain('第一次 · 模型甲');
  });

  it('stops a trial on one press and says what is true of it: unknown once sent, nothing when it never left', async () => {
    const view = panel();
    await view.open(); await view.choose('0'); await view.press('start');
    expect(view.text()).toContain('停止后不会重发');
    view.record.latest = { ...RESULT, outcome: 'outcome-unknown', startedAt: '2999-01-01T00:00:00.000Z', second: { ...RESULT.second, items: [] }, pairs: [], usable: [] } as ModelComparisonProjection;
    const stop = view.find('stop')!;
    stop.click(); stop.click();
    view.start.reject(new Error('stopped'));
    await settled();
    expect(view.calls.slice(3)).toEqual(['start model-b r', 'stop']);
    expect(view.text()).toContain('结果不明：内容可能已经发出');
    expect(view.find('again')).toBeNull();
    expect(view.status).toEqual([]);

    // An earlier trial of the finding is not what was just stopped.
    const unsent = panel({ ...RESULT, startedAt: '2000-01-01T00:00:00.000Z' });
    await unsent.open(); await unsent.press('again'); await unsent.choose('0'); await unsent.press('start');
    unsent.find('stop')!.click();
    unsent.start.reject(new Error('stopped'));
    await settled();
    expect(unsent.text()).toContain('已停止，没有发送任何内容。');
  });

  it.each([true, false])('does not call a trial stopped that finished just before the press was heard (its answer first: %s)', async (first) => {
    const view = panel();
    await view.open(); await view.choose('0'); await view.press('start');
    view.record.latest = RESULT;
    if (first) view.start.resolve(RESULT);
    view.find('stop')!.click();
    view.start.resolve(RESULT);
    await settled();
    expect([view.status, view.text().includes('这次 · 模型乙')]).toEqual([[], true]);
  });

  it('can stop a trial found still running on return, and says when a stop could not be asked', async () => {
    const running = { ...RESULT, outcome: 'running' } as ModelComparisonProjection, view = panel(running);
    await view.open();
    view.record.stop = new Error('refused');
    await view.press('stop');
    expect([view.status, view.find('stop')!.getAttribute('aria-disabled')]).toEqual([['没能停止试读。请重新打开查看。'], null]);
    view.record.stop = null;
    view.record.latest = { ...running, outcome: 'outcome-unknown' };
    await view.press('stop');
    expect(view.text()).toContain('结果不明');
    expect(view.find('stop')).toBeNull();
  });

  it('names the connection of a model two connections carry, before the choice and beside the results', async () => {
    const twice = { ...RESULT, second: { ...RESULT.second, recipient: { providerLabel: '另一渠道', modelLabel: '模型甲', effort: null } } };
    const view = panel(twice, { channels: [...SETTINGS.channels, { ...SETTINGS.channels[0]!, route: 'deepseek-open-platform', channelLabel: '另一渠道' }],
      routeChoice: { routes: [...SETTINGS.routeChoice.routes, { route: 'deepseek-open-platform', connection: { connectionId: 'd', credentialOperationState: 'ready' } }] } } as unknown as ModelServiceSettingsProjection);
    await view.open();
    for (const name of ['第一次 · 模型甲 · 合成渠道', '这次 · 模型甲 · 另一渠道']) expect(view.text()).toContain(name);
    await view.press('again');
    expect(view.root.querySelectorAll('option').map((option) => option.textContent)).toEqual(expect.arrayContaining(['模型乙 · 合成渠道', '模型甲 · 另一渠道', '模型乙 · 另一渠道']));
  });

  it('marks what goes as well as what comes', async () => {
    const view = panel(RESULT);
    await view.open();
    const second = view.root.querySelectorAll('.model-comparison-side').find((side) => side.dataset['side'] === 'second')!;
    expect([second.querySelectorAll('del').map((node) => node.textContent), second.querySelectorAll('ins').map((node) => node.textContent)]).toEqual([['原来'], ['改过']]);
  });

  it('keeps the focus in the panel when the pressed control goes, and takes none the editor put elsewhere', async () => {
    const view = panel();
    await view.open();
    const box = view.find('hide-names')!; box.checked = true; box.dispatchEvent({ type: 'change' });
    await view.choose('0');
    view.find('start')!.focus();
    await view.press('start');
    expect(miniDocument.activeElement === view.sheet()).toBe(true);
    view.find('stop')!.focus();
    view.start.resolve(RESULT);
    await settled();
    expect(miniDocument.activeElement === view.sheet()).toBe(true);
    view.find('show-names')!.focus();
    await view.press('show-names');
    expect(miniDocument.activeElement === view.sheet()).toBe(true);
    const elsewhere = miniDocument.createElement('button') as unknown as MiniElement;
    miniDocument.body.append(elsewhere);
    elsewhere.focus();
    await view.press('again');
    expect(miniDocument.activeElement === elsewhere).toBe(true);
  });

  it('hands the focus to the card when the control it was opened from was drawn again meanwhile', async () => {
    const view = panel(RESULT), opener = miniDocument.createElement('button') as unknown as MiniElement;
    miniDocument.body.append(opener);
    opener.focus();
    await view.open();
    opener.remove();
    view.find('end')!.focus();
    await view.press('end');
    expect(view.calls.at(-1)).toBe('card');
  });

  it('says why a trial failed', async () => {
    const view = panel({ ...RESULT, outcome: 'failed', failure: comparisonFailureReason('RATE_LIMIT') });
    await view.open();
    expect(view.text()).toContain('这次没有读完：模型服务暂时限制了请求次数，请过一会儿再试。原来的结果没有变化。');
    expect([comparisonFailureReason('INVALID_CREDENTIAL'), comparisonFailureReason('SOMETHING_NEW')]).toEqual(['模型服务拒绝了密钥，请在「设置 › 模型服务」重新填写。', '模型服务没有说明原因。']);
  });

  it('shows on the card that a trial put aside is still on its way, and that it has been read', async () => {
    const view = panel();
    await view.open(); await view.choose('0'); await view.press('start'); await view.press('close');
    expect(view.notice()!.textContent).toContain('正在换模型试读');
    view.record.latest = RESULT;
    view.start.resolve(RESULT);
    await settled();
    expect(view.notice()!.textContent).toContain('换模型试读已经读完');
    view.notice()!.querySelector('[data-model-comparison="card-open"]')!.click();
    await settled();
    expect([view.notice(), view.text().includes('这次 · 模型乙')]).toEqual([null, true]);
  });

  it('tells the card drawn after leaving the page and coming back, when the trial of the earlier page is read', async () => {
    const left = panel();
    await left.open(); await left.choose('0'); await left.press('start');
    left.comparison.destroy();
    const back = panel(RESULT);
    expect(back.notice()!.textContent).toContain('正在换模型试读');
    left.start.resolve(RESULT);
    await settled();
    expect([back.drawn, left.drawn.length]).toEqual([[CARD.findingId], 1]);
    expect(back.notice()!.textContent).toContain('换模型试读已经读完');
    await back.open();
    expect(back.notice()).toBeNull();
  });

  it('asks the card to put its own suggestion aside while the names are hidden, and to show it again after', async () => {
    const view = panel(RESULT);
    await view.open(); await view.press('again');
    const box = view.find('hide-names')!; box.checked = true; box.dispatchEvent({ type: 'change' });
    await view.choose('0'); await view.press('start');
    view.start.resolve(RESULT);
    await settled();
    expect(view.comparison.conceals(CARD.findingId)).toBe(true);
    await view.press('show-names');
    expect(view.comparison.conceals(CARD.findingId)).toBe(false);
    expect(view.drawn.filter((entry) => entry.endsWith('concealed'))).toHaveLength(1);
  });

  it('paints no late result into a closed panel, nor anything after the page is gone', async () => {
    const view = panel();
    await view.open(); await view.choose('0'); await view.press('start'); await view.press('close');
    const closed = view.text();
    view.start.resolve(RESULT);
    await settled();
    expect([view.text() === closed, view.status]).toEqual([true, ['试读读完了，可以在这条意见的「⋯」里查看。']]);
    const gone = panel();
    await gone.open(); await gone.choose('0'); await gone.press('start');
    gone.comparison.destroy();
    gone.start.resolve(RESULT);
    await settled();
    expect(gone.status).toEqual([]);
  });
});
