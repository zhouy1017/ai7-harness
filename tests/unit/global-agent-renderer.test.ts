import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { expectNoTechnicalText } from '../support/technical-layer-scan.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mountGlobalAgent } from '../../src/renderer/global-agent.js';
import { MODEL_SERVICE_SETUP_REQUIRED_REASON, type GlobalAgentDialogueProjection, type GlobalAgentProjection, type GlobalAgentRendererApi } from '../../src/shared/protocol.js';
import { localInstantLabel } from '../../src/shared/report-wording.js';
import { installMiniDom, miniDocument, MiniElement } from '../support/mini-dom.js';

const ITEM = 'b0000000-0000-4000-8000-000000000001';
const BOOK = 'b0000000-0000-4000-8000-000000000002';
const PIN = { itemId: ITEM, revisionId: 'a'.repeat(64) + '@base' };
const SOURCE = { ...PIN, kind: 'preference' as const, title: '本社审阅偏好', text: '保留有意使用的短句。' };
const SUPERVISION = { itemId: 'supervision:dir-1', revisionId: 'dir-1@base', kind: 'supervision' as const, title: '学习监督 1', text: '优先保留作者有意使用的短句。' };
const DIRECTIVE: GlobalAgentProjection['directives'][number] = {
  schema: 'ai7.learning-supervision-directive/1', actor: 'editor', directiveId: 'd0000000-0000-4000-8000-000000000001', ordinal: 1,
  supersedes: null, operationalScope: 'development-ci', recordedAt: '2026-11-02T03:04:05Z', operation: 'supervise', targets: [PIN],
  scope: { kind: 'house' }, categoryId: 'typos-and-usage', text: '保留有意使用的短句。', effect: 'guide',
};
const PROVIDER = { route: 'opencode-go', model: 'deepseek-v4.1-flash', policyRuleId: 'ordinary-production-global-agent-dialogue' };
const PROCEDURE = { procedureId: 'review', version: 1, digest: 'd'.repeat(64), title: '审阅工序', editorInstruction: '按本社偏好审阅。', stages: [] };
const projection: GlobalAgentProjection = {
  operationalScope: 'ordinary-production', dialogueState: 'available', scopedDialogueState: 'available', explanation: '可以提问。',
  categories: [{ categoryId: 'typos-and-usage', label: '文字与用法' }], books: [{ bookId: BOOK, title: '春江' }],
  items: [{ ...PIN, kind: 'preference', text: SOURCE.text, categoryId: 'typos-and-usage', bookId: null, state: 'active', lineage: [] }],
  sourceCandidates: [SOURCE], procedures: [PROCEDURE], directives: [], history: [],
};
const adopted: GlobalAgentProjection = { ...projection, sourceCandidates: [SOURCE, SUPERVISION] };
function dialogue(question = '问题', id = 'dialogue-1'): GlobalAgentDialogueProjection {
  return { dialogueId: id, bookId: null, question, sources: [PIN], askedAt: '2026-11-02T00:00:00Z',
    submissions: [{ attemptId: 'internal-attempt-id', question, sources: [SOURCE], kept: null, provider: PROVIDER }],
    attempts: [{ attemptId: 'internal-attempt-id', ordinal: 1, kind: 'ask', state: 'completed', fragments: [{ text: '回答内容。', breakAfter: false }],
      fragmentsFrom: 0, fragmentTotal: 1, source: 'ledger', causeCode: null, startedAt: '2026-11-02T00:00:00Z', settledAt: '2026-11-02T00:00:01Z', convertedMarkIds: [] }],
    actions: { stop: false, continue: false, regenerate: true } };
}
let uninstall: () => void;
beforeEach(() => {
  uninstall = installMiniDom();
  // The developer surface is the default under test; the ordinary-mode tests switch the layer off themselves.
  setTechnicalLayerVisible(true);
  Object.defineProperty(MiniElement.prototype, 'selectedOptions', { configurable: true, get(this: MiniElement) { return this.children.filter((child) => child.value === this.value); } });
  Object.assign(miniDocument, { visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} });
});
afterEach(() => { delete (MiniElement.prototype as unknown as Record<string, unknown>)['selectedOptions']; vi.unstubAllGlobals(); uninstall(); });
const settle = async () => { for (let index = 0; index < 10; index += 1) await Promise.resolve(); };
function harness(initial = dialogue(), open = false, initialProjection = projection, skills?: NonNullable<Parameters<typeof mountGlobalAgent>[0]['skills']>) {
  const openModelService = vi.fn();
  let active = initial;
  let state = initialProjection;
  const api: GlobalAgentRendererApi = {
    inspectGlobalAgent: vi.fn(async () => state),
    prepareGlobalAgentTurn: vi.fn(async (input) => ({ question: input.kind === 'ask' ? input.question : active.question!, sources: [SOURCE], kept: null, provider: PROVIDER, sha256: 'prepared' })),
    askGlobalAgent: vi.fn(async (input) => { active = dialogue(input.question, `dialogue-${input.question}`); return active; }),
    inspectGlobalAgentDialogue: vi.fn(async () => active),
    continueGlobalAgentAnswer: vi.fn(async () => active), regenerateGlobalAgentAnswer: vi.fn(async () => active), stopGlobalAgentAnswer: vi.fn(async () => active),
    recordLearningSupervision: vi.fn(async () => state),
  };
  const root = mountGlobalAgent({ ...(open ? { dialogueId: initial.dialogueId } : {}), api, setStatus: vi.fn(), errorMessage: (_error, fallback) => fallback, openAudit: vi.fn(), openModelService, ...(skills === undefined ? {} : { skills }) }) as unknown as MiniElement;
  miniDocument.body.append(root);
  const find = (selector: string) => root.querySelector(selector)! as unknown as MiniElement;
  const choose = (selector: string) => { const input = find(selector); input.checked = !input.checked; input.dispatchEvent({ type: 'change' }); };
  const submit = (value: string) => { find('[data-global-agent-question]').value = value; find('[data-global-agent-question-form]').dispatchEvent({ type: 'submit' }); };
  return { root, api, find, choose, submit, openModelService, setProjection: (next: GlobalAgentProjection) => { state = next; } };
}

it.each([false, true])('names a preinstalled procedure in ordinary words and keeps its stage chain to developer mode (%s)', async (developer) => {
  setTechnicalLayerVisible(developer);
  const procedures = [{ ...PROCEDURE, procedureId: 'evaluation', title: 'AI7 初评', stages: [{ stageType: 'cross-unit-reduction' as const, label: '跨单元归并与跨章一致性' }] },
    { ...PROCEDURE, procedureId: 'rewrite', title: '按我的评分重写评语' }, PROCEDURE];
  const { root } = harness(dialogue(), false, { ...projection, procedures }); await settle();
  const names = root.querySelectorAll('.global-agent-procedure summary').map((summary) => summary.textContent);
  expect(names).toEqual(developer ? ['工序 · AI7 初评 · 第 1 版', '工序 · 按我的评分重写评语 · 第 1 版', '工序 · 审阅工序 · 第 1 版']
    : ['工序 · 评估报告', '工序 · 按我的评分重新生成评语', '工序 · 审阅工序']);
  expect(root.textContent.includes('阶段：跨单元归并与跨章一致性')).toBe(developer);
});

it('sends directly once, omits empty tool scope, and leaves the composer ready for another question', async () => {
  const { api, find, submit } = harness(); await settle();
  submit('第一个问题'); submit('重复点击'); await settle();
  expect(api.askGlobalAgent).toHaveBeenCalledTimes(1);
  expect(api.askGlobalAgent).toHaveBeenCalledWith({ question: '第一个问题', sources: [], disclosureSha256: 'prepared' });
  expect(find('[data-global-agent-question-form] button').textContent).toBe('发送问题');
  expect(find('[data-global-agent-question-form] button').disabled).toBe(false);
  submit('第二个问题'); await settle();
  expect(api.askGlobalAgent).toHaveBeenCalledTimes(2);
  expect(find('.global-agent-previous-turns').textContent).toContain('第一个问题');
  expect(find('.global-agent-answer').textContent).toContain('第二个问题');
});

it('uses one memory checkbox and retains memory, book and procedure choices after send and confirmation', async () => {
  const { root, api, choose, find, submit } = harness(); await settle();
  expect(root.querySelectorAll(`[data-source-item="${ITEM}"]`)).toHaveLength(1);
  choose('[data-global-agent-item]'); choose('[data-global-agent-scope-book]'); choose('[data-global-agent-scope-procedure]');
  const checkbox = find('[data-global-agent-item]');
  expect(checkbox.parentElement?.children[0]).toBe(checkbox);
  submit('范围问题'); await settle();
  expect(api.askGlobalAgent).toHaveBeenCalledWith(expect.objectContaining({ sources: [PIN], scope: {
    bookIds: [BOOK], procedures: [{ procedureId: 'review', version: 1, digest: PROCEDURE.digest }],
  } }));
  // A local governance refresh is the same projection update used by proposal confirmation.
  find('[data-global-agent-governance]').dispatchEvent({ type: 'submit' }); await settle();
  for (const selector of ['[data-global-agent-item]', '[data-global-agent-scope-book]', '[data-global-agent-scope-procedure]']) expect(find(selector).checked).toBe(true);
});

it('keeps preview optional and contains IDs, hashes, raw tool arguments and raw instants in closed details', async () => {
  const { root, find, submit } = harness(dialogue(), false, { ...projection, directives: [DIRECTIVE] }); await settle();
  find('[data-global-agent-question]').value = '可选预览';
  root.querySelectorAll('button').find((button) => button.textContent === '查看将发送的内容')!.click(); await settle();
  expect(find('.global-agent-preview').hidden).toBe(false);
  expect(find('.global-agent-preview').textContent).toContain('OpenCode Go · DeepSeek V4.1 Flash');
  submit('直接发送'); await settle();
  // The memory list sits in the 引用范围 pill (#1413): opened, it reads; closed technical details still show only their summary.
  for (const pill of root.querySelectorAll('.global-agent-pill')) pill.setAttribute('open', '');
  const visible = (node: MiniElement): string => node.tagName === 'DETAILS' && !node.hasAttribute('open') ? node.children[0]?.textContent ?? '' : node.children.length ? node.children.map(visible).join(' ') : node.textContent;
  const text = visible(root as unknown as MiniElement);
  expect(root.querySelectorAll('.global-agent-pill').map((pill) => pill.dataset['globalAgentPill'])).toEqual(['scope', 'governance', 'directives']);
  expect(text).toContain('文字与用法');
  // A directive's time is the app's local instant label, never the stored ISO string (#1553 review).
  expect(text).toContain(localInstantLabel(DIRECTIVE.recordedAt));
  expect(text).not.toContain(DIRECTIVE.recordedAt);
  expect(text).not.toContain(ITEM); expect(text).not.toContain(PIN.revisionId); expect(text).not.toContain('internal-attempt-id');
  expect(root.querySelectorAll('.global-agent-technical').every((details) => !details.hasAttribute('open'))).toBe(true);
});

it.each([['reactivate', '重新启用所选审阅偏好'], ['retire', '删除所选审阅偏好']] as const)('names the %s developer directive', async (operation, label) => {
  const { root } = harness(dialogue(), false, { ...projection, directives: [{ ...DIRECTIVE, operation, text: '' }] });
  await settle();
  expect(root.querySelector('.global-agent-directives')!.textContent).toContain(label);
});

it('keeps a suggestion\'s confirm button under the pointer while the answer is still being read (#1867)', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); vi.stubGlobal('Node', MiniElement);
  Object.assign(miniDocument, { addEventListener: (type: string, listener: never) => miniDocument.body.addEventListener(type, listener), removeEventListener: (type: string, listener: never) => miniDocument.body.removeEventListener(type, listener) });
  const base = dialogue(); const answering = { ...base, attempts: [{ ...base.attempts[0]!, state: 'answering' as const, settledAt: null }] };
  const turn = { ...answering, supervisionProposals: [{ attemptId: 'internal-attempt-id', callId: 'proposal', input: { operation: 'supervise' as const, targets: [PIN], scope: { kind: 'house' as const }, categoryId: 'typos-and-usage', text: '谨慎归纳。', effect: 'freeze' as const } }] };
  const { find, api } = harness(turn, true); await vi.advanceTimersByTimeAsync(0);
  const pressed = find('[data-global-agent-confirm-proposal]');
  const pointer = (node: MiniElement, type: string): void => { node.dispatchEvent(Object.assign({ type, bubbles: true }, { button: 0 })); };
  pointer(pressed, 'pointerdown');
  // The next reading of the running answer arrives while the button is down.
  await vi.advanceTimersByTimeAsync(300);
  expect(find('[data-global-agent-confirm-proposal]')).toBe(pressed);
  pointer(pressed, 'pointerup'); pressed.click(); await vi.advanceTimersByTimeAsync(0);
  expect(api.recordLearningSupervision).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
});

it('localizes tool results and supervision effects and preserves selections on proposal confirmation', async () => {
  const turn = { ...dialogue(), toolCalls: [{ attemptId: 'internal-attempt-id', callId: 'call', tool: 'retrieve', arguments: '{"query":"原始参数"}', outcome: 'returned' as const, result: '[{},{}]' }],
    supervisionProposals: [{ attemptId: 'internal-attempt-id', callId: 'proposal', input: { operation: 'supervise' as const, targets: [PIN], scope: { kind: 'house' as const }, categoryId: 'typos-and-usage', text: '谨慎归纳。', effect: 'freeze' as const } }] };
  const { root, find, choose, api, submit, setProjection } = harness(turn, true); await settle();
  expect(find('[data-global-agent-tool-calls]').textContent).toContain('检索图书与审阅偏好');
  expect(find('[data-global-agent-tool-calls]').textContent).toContain('返回 2 条结果');
  expect(find('[data-global-agent-proposals]').textContent).toContain('冻结规则');
  expect(find('[data-global-agent-tool-calls] pre').closest('details')?.hasAttribute('open')).toBe(false);
  choose('[data-global-agent-item]'); choose('[data-global-agent-scope-book]'); choose('[data-global-agent-scope-procedure]');
  setProjection({ ...projection, items: [{ ...projection.items[0]!, revisionId: 'frozen-version', text: '修正后的偏好。', state: 'frozen' }], sourceCandidates: [] });
  find('[data-global-agent-confirm-proposal]').click(); await settle();
  expect(find('[data-global-agent-item]').checked).toBe(true);
  expect(find('[data-global-agent-scope-book]').checked).toBe(true);
  expect(find('[data-global-agent-scope-procedure]').checked).toBe(true);
  expect(root.textContent).toContain('已记录');
  expect(root.textContent).toContain('修正后的偏好。');
  find('[data-global-agent-governance]').dispatchEvent({ type: 'submit' }); await settle();
  expect(api.recordLearningSupervision).toHaveBeenLastCalledWith(expect.objectContaining({ targets: [{ itemId: ITEM, revisionId: 'frozen-version' }] }));
  submit('冻结后提问'); await settle();
  expect(api.askGlobalAgent).toHaveBeenLastCalledWith(expect.objectContaining({ sources: [] }));
});

it('keeps a corrected source selected at its new revision and uses readable unavailable status', async () => {
  const { api, choose, find, submit, setProjection } = harness(); await settle();
  choose('[data-global-agent-item]');
  const corrected = { ...SOURCE, revisionId: 'corrected-version', text: '尊重原作者的短句。' };
  setProjection({ ...projection, sourceCandidates: [corrected], items: [{ ...projection.items[0]!, revisionId: corrected.revisionId, text: corrected.text }] });
  find('[data-global-agent-governance]').dispatchEvent({ type: 'submit' }); await settle();
  expect(find('[data-global-agent-item]').checked).toBe(true);
  submit('修正后提问'); await settle();
  expect(api.askGlobalAgent).toHaveBeenLastCalledWith(expect.objectContaining({ sources: [{ itemId: ITEM, revisionId: corrected.revisionId }] }));
  setProjection({ ...projection, dialogueState: '当前处理策略未允许', explanation: '请先设置可用的模型服务。' });
  find('[data-global-agent-governance]').dispatchEvent({ type: 'submit' }); await settle();
  expect(find('[data-global-agent-policy]').textContent).toBe('暂时无法提问 · 请先设置可用的模型服务。');
});

it('regenerates in one action without opening the optional preview', async () => {
  const { root, api, find } = harness(dialogue(), true); await settle();
  root.querySelectorAll('button').find((button) => button.textContent === '重新回答')!.click(); await settle();
  expect(api.prepareGlobalAgentTurn).toHaveBeenCalledWith({ kind: 'regenerate', dialogueId: 'dialogue-1', attemptId: 'internal-attempt-id' });
  expect(api.regenerateGlobalAgentAnswer).toHaveBeenCalledWith({ dialogueId: 'dialogue-1', attemptId: 'internal-attempt-id', sources: [PIN], disclosureSha256: 'prepared' });
  expect(find('.global-agent-preview').hidden).toBe(true);
});

it('shows one 参考哪些书和偏好 fold in ordinary mode and sends the same ask as developer mode', async () => {
  const ask = async (developer: boolean) => {
    setTechnicalLayerVisible(developer);
    const view = harness(dialogue(), false, adopted); await settle();
    // The choices sit in a fold that is closed until opened: hidden controls still submit the values they hold.
    view.choose('[data-global-agent-item]'); view.choose('[data-source-item="supervision:dir-1"]');
    view.choose('[data-global-agent-scope-book]'); view.choose('[data-global-agent-scope-procedure]');
    view.submit('同一个问题'); await settle();
    return view;
  };
  const ordinary = await ask(false);
  const fold = ordinary.find('[data-global-agent-fold="references"]');
  expect(fold.tagName).toBe('DETAILS');
  expect(fold.open).toBe(false);
  // The closed fold counts what the question carries (#1553 review).
  expect(fold.children[0]?.textContent).toBe('参考哪些书和偏好 · 已选 1 本书、2 条偏好、1 个工序');
  expect(ordinary.root.querySelectorAll('.global-agent-pill')).toHaveLength(0);
  expect(ordinary.root.querySelector('[data-global-agent-governance]')).toBeNull();
  expect(ordinary.root.textContent).not.toMatch(/治理|监督/u);
  const labels = (view: typeof ordinary) => view.root.querySelectorAll('button').map((button) => button.textContent);
  expect(labels(ordinary)).not.toContain('查看将发送的内容');
  expect(labels(ordinary)).not.toContain('生成审阅习惯总结');
  // 学习回溯 opens only where its page can be opened; #1549 opens it in ordinary mode too.
  expect(labels(ordinary).some((text) => text?.includes('学习回溯'))).toBe(true);
  // An adopted 学习监督 direction is a preference the editor carries, listed under ordinary words, not a governance record.
  const adoptedRow = ordinary.find('[data-source-item="supervision:dir-1"]');
  expect(adoptedRow.parentElement?.textContent).toBe('审阅偏好 · 已启用');
  const ordinaryAsk = vi.mocked(ordinary.api.askGlobalAgent).mock.calls.at(-1)![0];

  const developer = await ask(true);
  expect(developer.root.querySelectorAll('.global-agent-pill').map((pill) => pill.dataset['globalAgentPill']))
    .toEqual(['scope', 'governance', 'directives']);
  expect(developer.root.querySelector('[data-global-agent-governance]')).not.toBeNull();
  expect(labels(developer)).toContain('查看将发送的内容');
  expect(labels(developer)).toContain('生成审阅习惯总结');
  expect(labels(developer).some((text) => text?.includes('学习回溯'))).toBe(true);
  const developerAsk = vi.mocked(developer.api.askGlobalAgent).mock.calls.at(-1)![0];

  expect(ordinaryAsk).toEqual(developerAsk);
  expect(ordinaryAsk).toEqual({ question: '同一个问题', sources: [PIN, { itemId: 'supervision:dir-1', revisionId: 'dir-1@base' }], scope: {
    bookIds: [BOOK], procedures: [{ procedureId: 'review', version: 1, digest: PROCEDURE.digest }],
  }, disclosureSha256: 'prepared' });
});

it('says the service\'s own reason when no model can be used, and its own sentence for every other block', async () => {
  setTechnicalLayerVisible(false);
  const blocked = harness(dialogue(), false, { ...projection, dialogueState: MODEL_SERVICE_SETUP_REQUIRED_REASON,
    explanation: '已选的模型「合成轻模型」现在不能使用：它的渠道没有可用的密钥。没有发送，也没有改用其他模型；请在「设置 › 模型服务」里处理这个渠道，或重新选择模型。' }); await settle();
  // Whether no model is chosen yet or the chosen one was lost is the service's to say (#1887); the page opens 设置 › 模型服务.
  expect(blocked.find('[data-global-agent-policy]').textContent).toBe('暂时无法提问 · 已选的模型「合成轻模型」现在不能使用：它的渠道没有可用的密钥。没有发送，也没有改用其他模型；请在「设置 › 模型服务」里处理这个渠道，或重新选择模型。');
  expect(blocked.root.textContent).not.toMatch(/治理|监督/u);
  const setup = blocked.find('[data-global-agent-setup]');
  expect(setup.hidden).toBe(false);
  expect(setup.textContent).toBe('去设置 › 模型服务');
  setup.click();
  expect(blocked.openModelService).toHaveBeenCalledTimes(1);
  const refused = harness(dialogue(), false, { ...projection, dialogueState: '当前处理策略未允许',
    explanation: '此处暂不能调用模型。记忆与学习监督操作仅在本机记录，不读取稿件。' }); await settle();
  expect(refused.find('[data-global-agent-policy]').textContent).toBe('暂时无法提问 · 此处暂不能调用模型。');
  expect(refused.root.textContent).not.toMatch(/治理|监督/u);
  expect(refused.find('[data-global-agent-setup]').hidden).toBe(true);
});

it('keeps one send, retained selections and regenerate in ordinary mode', async () => {
  setTechnicalLayerVisible(false);
  const turn = { ...dialogue(), toolCalls: [],
    supervisionProposals: [{ attemptId: 'internal-attempt-id', callId: 'proposal',
      input: { operation: 'supervise' as const, targets: [PIN], scope: { kind: 'house' as const }, categoryId: 'typos-and-usage', text: '谨慎归纳。', effect: 'freeze' as const } }] };
  const view = harness(turn, true, adopted); await settle();
  view.choose('[data-global-agent-item]');
  // Adopting a suggestion repaints from the projection; the closed fold keeps its choice across it.
  view.find('[data-global-agent-confirm-proposal]').click(); await settle();
  expect(view.find('[data-global-agent-item]').checked).toBe(true);
  view.submit('普通问题'); view.submit('重复点击'); await settle();
  expect(view.api.askGlobalAgent).toHaveBeenCalledTimes(1);
  expect(view.api.askGlobalAgent).toHaveBeenCalledWith(expect.objectContaining({ question: '普通问题', sources: [PIN] }));
  // The send repaints from the projection again; the choice still stands.
  expect(view.find('[data-global-agent-item]').checked).toBe(true);
  // Regenerate stays one action without the preview, which ordinary mode does not show.
  view.root.querySelectorAll('button').find((button) => button.textContent === '重新回答')!.click(); await settle();
  expect(view.api.prepareGlobalAgentTurn).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'regenerate', attemptId: 'internal-attempt-id' }));
});

it('lists only what a question can carry in ordinary mode: a frozen item has no checkbox, developer mode lists it', async () => {
  const FROZEN = 'b0000000-0000-4000-8000-000000000009';
  const withFrozen: GlobalAgentProjection = { ...projection, items: [...projection.items,
    { ...PIN, itemId: FROZEN, revisionId: 'frozen@base', kind: 'preference', text: '已冻结的偏好。', categoryId: 'typos-and-usage', bookId: null, state: 'frozen', lineage: [] }] };
  setTechnicalLayerVisible(false);
  const ordinary = harness(dialogue(), false, withFrozen); await settle();
  expect(ordinary.root.querySelectorAll('[data-global-agent-item]').map((input) => input.dataset['globalAgentItem'])).toEqual([ITEM]);
  expect(ordinary.root.textContent).not.toContain('已冻结的偏好。');
  setTechnicalLayerVisible(true);
  const developer = harness(dialogue(), false, withFrozen); await settle();
  expect(developer.root.querySelectorAll('[data-global-agent-item]').map((input) => input.dataset['globalAgentItem'])).toEqual([ITEM, FROZEN]);
});

it('scans an ordinary dialogue with a tool call, a proposal, a directive and an adopted direction (#1315, #1553)', async () => {
  setTechnicalLayerVisible(false);
  const turn = { ...dialogue(),
    toolCalls: [{ attemptId: 'internal-attempt-id', callId: 'call', tool: 'retrieve', arguments: '{"query":"原始参数"}', outcome: 'returned' as const, result: '[{},{}]' },
      { attemptId: 'internal-attempt-id', callId: 'propose', tool: 'propose_learning_supervision', arguments: '{"text":"谨慎归纳。"}', outcome: 'returned' as const, result: null }],
    supervisionProposals: [{ attemptId: 'internal-attempt-id', callId: 'proposal',
      input: { operation: 'supervise' as const, targets: [PIN], scope: { kind: 'house' as const }, categoryId: 'typos-and-usage', text: '谨慎归纳。', effect: 'freeze' as const } }] };
  try {
    const view = harness(turn, true, { ...adopted, directives: [{ ...DIRECTIVE, text: '指令专用文字。' }] }); await settle();
    expectNoTechnicalText(view.root);
    // The page's own sentences — status, lede, legend, composer label, retrieve card — hold no developer word, so reverting any
    // of them to the developer wording fails here. 记忆 is the developer word for 审阅偏好.
    expect(view.root.textContent).not.toMatch(/治理|监督|记忆/u);
    // The directives list is developer-only: neither its heading, its text nor its time is on an ordinary page.
    expect(view.root.textContent).not.toContain('指令专用文字');
    expect(view.root.querySelector('.global-agent-directives')).toBeNull();
  } finally { setTechnicalLayerVisible(true); }
});

it('offers 安装技能 only where the page gives it the Skill library, and mounts the shared card when the fold is opened (#1772 K4c)', async () => {
  const view = harness(); await settle();
  expect(view.root.querySelector('[data-global-agent-fold="skill-install"]')).toBeNull();
  const skillLibrary = vi.fn(async () => ({ skills: [], nextBefore: null, github: { available: false, message: '当前运行方式不读取 GitHub。' } }));
  const root = mountGlobalAgent({ api: view.api, setStatus: vi.fn(), errorMessage: (_error, fallback) => fallback, openAudit: vi.fn(), openModelService: vi.fn(),
    skills: { api: { skillLibrary, listBooks: vi.fn() } as never, open: vi.fn() } }) as unknown as MiniElement;
  miniDocument.body.append(root); await settle();
  const fold = root.querySelector('[data-global-agent-fold="skill-install"]')!;
  expect(fold.querySelector('summary')!.textContent).toBe('安装技能');
  // Nothing is read, and no model is asked, until the editor opens it.
  expect(skillLibrary).not.toHaveBeenCalled();
  expect(fold.querySelector('[data-skill-install-action]')).toBeNull();
  fold.open = true; fold.dispatchEvent({ type: 'toggle' }); await settle();
  expect(skillLibrary).toHaveBeenCalledWith({ action: 'list' });
  expect(view.api.askGlobalAgent).not.toHaveBeenCalled();
  expect(fold.querySelector('[data-skill-install-action="find"]')!.disabled).toBe(true);
  expect(fold.querySelector('[data-skill-install-unavailable]')!.textContent).toBe('当前运行方式不读取 GitHub。');
});

/** The Skill library as the page hands it to AI 助手: it lists nothing, reads GitHub, and answers a search only when the test lets it. */
function skillEntry() {
  let answer!: (value: unknown) => void;
  const found = new Promise((resolve) => { answer = resolve; });
  const skillLibrary = vi.fn(async (command: { action: string }) => command.action === 'list' ? { skills: [], nextBefore: null, github: { available: true, message: null } }
    : command.action === 'cancel' ? (answer({ status: 'cancelled', message: '已取消，没有保存任何内容。' }), { cancelled: true }) : found);
  const calls = (action: string) => skillLibrary.mock.calls.map(([command]) => command as Record<string, unknown>).filter((command) => command['action'] === action);
  return { skills: { api: { skillLibrary, listBooks: vi.fn(async () => ({ items: [], nextCursor: null })) } as never, open: vi.fn() }, skillLibrary, calls, answer };
}
const ADDRESS = 'https://github.com/Synthetic/Skills';

it('takes a plain wish to install a Skill from the composer into the install card, with that sentence only and before any question (#1772 K4c)', async () => {
  const entry = skillEntry();
  const view = harness(dialogue(), false, projection, entry.skills); await settle();
  const sentence = `请安装 ${ADDRESS} 里的校对技能，只用于《合成图书》`;
  view.submit(sentence); await settle();
  // The card holds what was typed; the composer does not, and no question was prepared or sent.
  expect(entry.calls('github-find')).toEqual([{ action: 'github-find', workId: expect.any(String), text: sentence }]);
  expect(view.api.prepareGlobalAgentTurn).not.toHaveBeenCalled();
  expect(view.api.askGlobalAgent).not.toHaveBeenCalled();
  expect(view.find('[data-global-agent-question]').value).toBe('');
  expect(view.find('[data-global-agent-fold="skill-install"]').open).toBe(true);
  expect(view.find('[data-skill-install-field="text"]').value).toBe(sentence);
  expect(view.find('.skill-install').dataset['skillInstallWorking']).toBe('true');
  // 取消 stops that very reading; nothing else was asked of the service.
  view.find('[data-skill-install-action="cancel"]').click(); await settle();
  const [{ workId }] = entry.calls('github-find') as [{ workId: string }];
  expect(entry.calls('cancel')).toEqual([{ action: 'cancel', workId }]);
  expect(view.find('.skill-install').dataset['skillInstallWorking']).toBe('false');
  expect(view.find('[data-skill-install-notice="info"]').textContent).toBe('已取消，没有保存任何内容。');
  expect(entry.skillLibrary.mock.calls.map(([command]) => (command as { action: string }).action).sort()).toEqual(['cancel', 'github-find', 'list']);
});

it('asks before treating a question that names an address as an installation, and leaves other questions about GitHub alone (#1772 K4c)', async () => {
  const entry = skillEntry();
  const view = harness(dialogue(), false, projection, entry.skills); await settle();
  const asked = () => view.root.querySelector('[data-global-agent-install-question]')!;
  // Neither an installation nor a Skill is spoken of: an ordinary question, sent as before.
  view.submit(`${ADDRESS} 这个仓库是做什么的？`); await settle();
  expect(asked().hidden).toBe(true);
  expect(view.api.prepareGlobalAgentTurn).toHaveBeenCalledTimes(1);
  expect(entry.calls('github-find')).toEqual([]);

  // A question about installing: nothing is read and nothing is sent until the editor says which they meant.
  const unsure = `怎么安装 ${ADDRESS} 里的技能？`;
  view.submit(unsure); await settle();
  expect(asked().hidden).toBe(false);
  expect(asked().textContent).toContain('选择之前不会读取 GitHub，也不会发送问题');
  expect(view.api.prepareGlobalAgentTurn).toHaveBeenCalledTimes(1);
  expect(entry.skillLibrary).not.toHaveBeenCalled();
  view.find('[data-global-agent-install-choice="ask"]').click(); await settle();
  expect(asked().hidden).toBe(true);
  expect(view.api.prepareGlobalAgentTurn).toHaveBeenCalledTimes(2);
  expect(view.api.prepareGlobalAgentTurn).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'ask', question: unsure }));
  expect(entry.calls('github-find')).toEqual([]);

  // The same doubt, answered the other way, fills the card with exactly what was typed.
  view.submit(unsure); await settle();
  view.find('[data-global-agent-install-choice="install"]').click(); await settle();
  expect(entry.calls('github-find')).toEqual([{ action: 'github-find', workId: expect.any(String), text: unsure }]);
  expect(view.api.prepareGlobalAgentTurn).toHaveBeenCalledTimes(2);
  // Typing again puts a pending question away.
  view.submit(`${ADDRESS} 的技能可以装吗`); await settle();
  expect(asked().hidden).toBe(false);
  view.find('[data-global-agent-question]').dispatchEvent({ type: 'input' });
  expect(asked().hidden).toBe(true);
});

it('asks before treating a sentence as a wish to write a new Skill, and hands only that sentence to the shared conversation (#1772 K5f)', async () => {
  const entry = skillEntry();
  const view = harness(dialogue(), false, projection, entry.skills); await settle();
  const asked = () => view.root.querySelector('[data-global-agent-install-question]')!;
  // Writing something that is no Skill stays an ordinary question.
  view.submit('帮我写一个内容提要'); await settle();
  expect(asked().hidden).toBe(true);
  expect(view.api.prepareGlobalAgentTurn).toHaveBeenCalledTimes(1);

  const wish = '帮我写一个核对参考文献格式的技能';
  view.submit(wish); await settle();
  expect(asked().textContent).toContain('选择之前不会发送任何内容');
  expect(view.api.prepareGlobalAgentTurn).toHaveBeenCalledTimes(1);
  expect(entry.skillLibrary).not.toHaveBeenCalled();
  view.find('[data-global-agent-install-choice="ask"]').click(); await settle();
  expect(view.api.prepareGlobalAgentTurn).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'ask', question: wish }));
  expect(entry.calls('writing-preview')).toEqual([]);

  // Answered the other way, the conversation in the fold holds the sentence and asks only what would leave: nothing is sent.
  view.submit(wish); await settle();
  view.find('[data-global-agent-install-choice="write"]').click(); await settle();
  expect(view.find('[data-global-agent-fold="skill-install"]').open).toBe(true);
  expect(view.find('[data-skill-conversation-field="text"]').value).toBe(wish);
  expect(view.find('[data-global-agent-question]').value).toBe('');
  expect(entry.calls('writing-preview')).toEqual([{ action: 'writing-preview', request: { task: 'write', target: { kind: 'new' }, intent: wish } }]);
  expect(entry.calls('writing')).toEqual([]);
  expect(view.api.prepareGlobalAgentTurn).toHaveBeenCalledTimes(2);
  expect(view.root.querySelectorAll('[data-global-agent-fold]').map((fold) => fold.dataset['globalAgentFold'])).toEqual(['skill-install']);
});

it('sends a preference of any length whole from the governance form, and keeps it there when refused (#1768)', async () => {
  const { api, find } = harness(); await settle();
  const content = '保留作者有意使用的短句，不为通顺而合并。'.repeat(30);
  expect(content.length).toBeGreaterThan(400);
  expect(find('[data-global-agent-text]').maxLength).toBe(-1);
  find('[data-global-agent-text]').value = content;
  const record = vi.mocked(api.recordLearningSupervision);
  record.mockRejectedValueOnce(Object.assign(new Error('学习指令无效。'), { code: 'LEARNING_SUPERVISION_INVALID' }));
  find('[data-global-agent-governance]').dispatchEvent({ type: 'submit' }); await settle();
  expect(find('[data-global-agent-text]').value).toBe(content);
  find('[data-global-agent-governance]').dispatchEvent({ type: 'submit' }); await settle();
  expect(record).toHaveBeenCalledTimes(2);
  for (const call of record.mock.calls) expect(call[0].text).toBe(content);
  expect(find('[data-global-agent-text]').value).toBe('');
});
