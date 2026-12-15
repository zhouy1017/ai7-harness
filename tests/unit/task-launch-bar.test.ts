import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { mountTaskDrawer, type TaskLaunchRequest } from '../../src/renderer/task-drawer.js';
import { modelServiceChannels } from '../../src/service/launch-policy.js';
import { MODEL_SERVICE_CONNECTION_IDS } from '../../src/shared/protocol/model-service.js';
import { BASELINE_ANALYSIS_TASK_GOAL, type ModelServiceSettingsProjection } from '../../src/shared/protocol.js';
import { LEDGER_TASK_LAUNCH_KINDS, type LedgerTaskLaunchOperation } from '../../src/shared/runtime-execution-config.js';
import { preferenceDefaults } from '../../src/shared/preferences.js';
import { installMiniDom, miniDocument } from '../support/mini-dom.js';
import { WRITING_REQUEST } from '../support/writing-task.js';

// Leaf panels are unrelated to an ordinary launch. The real drawer, chooser and start handler run here.
vi.mock('../../src/renderer/task-panel.js', () => ({
  mountTaskPanel: () => ({ element: document.createElement('div'), stop: vi.fn() }),
  mountTaskComposer: () => ({ element: document.createElement('div'), stop: vi.fn() }),
}));
vi.mock('../../src/renderer/dialogue.js', () => ({ mountDialogue: () => ({ element: document.createElement('div'), stop: vi.fn() }) }));
let uninstall: () => void;
beforeEach(() => { uninstall = installMiniDom(); vi.stubGlobal('window', { setTimeout, clearTimeout, getSelection: () => null }); });
afterEach(() => { vi.unstubAllGlobals(); uninstall(); });

it.each(Object.keys(LEDGER_TASK_LAUNCH_KINDS) as LedgerTaskLaunchOperation[])('shows %s a lost remembered choice as itself, starts nothing in its place, and starts once the editor clears it (#1887)', async operation => {
  const kind = LEDGER_TASK_LAUNCH_KINDS[operation];
  const remembered = { modelConnectionId: 'previous-instance-connection', modelId: 'previous-model', reasoningEffort: 'high' };
  const values = { ...preferenceDefaults(), 'model.dispatchChoices': { [kind]: remembered, 'review-run': { modelId: 'other-task-model' } } };
  const channels = modelServiceChannels(), channel = channels.find(channel=>channel.route==='opencode-go')!;
  const connection = { connectionId: MODEL_SERVICE_CONNECTION_IDS['opencode-go'], credentialOperationState: 'ready' };
  const settings = { channels, roles: [{ roleId: 'main-editorial', connection, binding: { modelId: channel.models[0]!.modelId } }],
    routeChoice: { routes: [{ route: 'opencode-go', connection }] } } as unknown as ModelServiceSettingsProjection;
  const before = JSON.stringify({ values, roles: settings.roles });
  const launch = vi.fn(async (input: unknown) => {
    if ((input as { rememberedChoice: boolean }).rememberedChoice) throw Object.assign(new Error('合成服务：所选的模型服务连接已经删除。'), { code: 'MODEL_CONNECTION_REMOVED' });
    return { taskIntentId: 'task', runRecordId: 'run' };
  });
  const previewTaskLaunch = vi.fn(async () => ({ steps: ['逐章读取'], scope: '全书 · 1 个阅读范围', units: 1, reference: ['勾选的资料'], send: '所选资料发往模型服务 · 模型甲@high', usage: '暂无可靠估计', startReceipt: 'a'.repeat(64), adaptations: [] }));
  const api = { previewTaskLaunch, [operation]: launch, getPreferences: async () => ({ version: 1, values, notice: null }), getModelServiceSettings: async () => settings,
    inspectEvaluation: async () => ({ bookId: 'book', materials: { items: [] }, market: { series: [] } }) };
  const root = document.createElement('aside'); document.body.append(root);
  const setStatus = vi.fn();
  const options = { root, shell: document.body, api, setStatus, errorCode: (error: unknown) => (error as { code?: string }).code ?? null, errorMessage: (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback,
    onOpen: vi.fn(), onClose: vi.fn(), onRecorded: vi.fn(), settle: async () => true } as unknown as Parameters<typeof mountTaskDrawer>[0];
  const drawer = mountTaskDrawer(options); drawer.open = vi.fn();
  const input = operation === 'launchBaselineAnalysis' ? { goal: BASELINE_ANALYSIS_TASK_GOAL, update: null }
    : operation === 'launchCustomAnalysis' ? { dimensionId: 'dimension', update: null } : operation === 'launchWritingTask' ? WRITING_REQUEST
      : operation === 'launchReadersReport' ? { template: 'author' } : operation === 'launchEvaluationRewrite' ? { recordId: 'record' } : {};
  drawer.openLaunch({ operation, bookId: 'book', title: kind, input } as TaskLaunchRequest, () => null);
  await vi.waitFor(() => expect(miniDocument.querySelector('[data-task-drawer-control="launch"]')?.disabled).toBe(false));
  expect(miniDocument.querySelector('.dispatch-chooser summary')?.textContent).toBe('模型 previous-model · 现在不能使用 ▾');
  expect(miniDocument.querySelector('[data-task-drawer-control="launch-settings"]')?.hidden).toBe(false);
  // 会发送 names the model in the list's word in ordinary mode; the plan's own text keeps the level name.
  setTechnicalLayerVisible(false);
  try {
    miniDocument.querySelector('[data-task-drawer-control="preview-launch"]')!.click();
    await vi.waitFor(() => expect(miniDocument.querySelector('.task-launch-estimate')?.textContent).toContain('勾选的资料'));
    expect(miniDocument.querySelector('.task-launch-estimate')?.textContent).toContain('模型甲@高');
    expect(miniDocument.querySelector('.task-launch-estimate')?.textContent).not.toContain('@high');
  } finally { setTechnicalLayerVisible(true); }
  const retry=miniDocument.querySelector('[data-task-launch-option="retry"]')!;
  expect(Array.from(retry.querySelectorAll('option'),option=>option.value)).toEqual(operation==='launchBaselineAnalysis'?['auto','ask-first','never']:['auto','never']);
  retry.value='never';
  miniDocument.querySelector('[data-task-launch-option="budget"]')!.value='50000';
  miniDocument.querySelector('[data-task-launch-option="budget"]')!.dispatchEvent({type:'change',bubbles:true});
  expect(miniDocument.querySelector('.task-launch-preview-stale')?.textContent).toBe('选项已变化，请更新计划。');
  expect(miniDocument.querySelector('.task-launch-estimate')?.textContent).not.toContain('勾选的资料');
  miniDocument.querySelector('[data-task-drawer-control="launch"]')!.click();
  await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(root.textContent).toContain('所选的模型服务连接已经删除'));
  expect(setStatus).not.toHaveBeenCalledWith(expect.anything(), 'success');
  expect(launch.mock.calls[0]![0]).toMatchObject({ rememberedChoice: true, executionConfig: remembered, planEdits: { disallowedAdaptations: ['safe-retry'] } });
  expect(JSON.stringify({ values, roles: settings.roles })).toBe(before);
  // 恢复默认 is the editor's own step: the plan is read again, and the next start names no model of its own.
  miniDocument.querySelector('.dispatch-chooser button')!.click();
  expect(miniDocument.querySelector('.dispatch-chooser summary')?.textContent).toContain(channel.models[0]!.modelLabel);
  miniDocument.querySelector('[data-task-drawer-control="launch"]')!.click();
  await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
  expect(launch.mock.calls[1]![0]).toMatchObject({ rememberedChoice: false, executionConfig: {} });
});

it('keeps marking the shown plan stale after the service is interrupted, while the launch view is still on screen', async () => {
  const previewTaskLaunch = vi.fn(async () => ({ steps: ['逐章读取'], scope: '全书 · 1 个阅读范围', units: 1, reference: ['勾选的资料'], send: '所选资料发往模型服务', usage: '暂无可靠估计', startReceipt: 'a'.repeat(64), adaptations: [] }));
  const api = { previewTaskLaunch, launchBaselineAnalysis: vi.fn(), getPreferences: async () => ({ version: 1, values: preferenceDefaults(), notice: null }),
    getModelServiceSettings: async () => ({ channels: [], roles: [], routeChoice: { routes: [] } }), inspectEvaluation: async () => ({ bookId: 'book', materials: { items: [] }, market: { series: [] } }) };
  const root = document.createElement('aside'); document.body.append(root);
  const drawer = mountTaskDrawer({ root, shell: document.body, api, setStatus: vi.fn(), errorMessage: (_error: unknown, fallback: string) => fallback,
    onOpen: vi.fn(), onRecorded: vi.fn(), settle: async () => true } as unknown as Parameters<typeof mountTaskDrawer>[0]);
  drawer.openLaunch({ operation: 'launchBaselineAnalysis', bookId: 'book', title: '分析', input: { goal: BASELINE_ANALYSIS_TASK_GOAL, update: null } }, () => null);
  await vi.waitFor(() => expect(miniDocument.querySelector('[data-task-drawer-control="launch"]')?.disabled).toBe(false));
  miniDocument.querySelector('[data-task-drawer-control="preview-launch"]')!.click();
  await vi.waitFor(() => expect(miniDocument.querySelector('.task-launch-estimate')?.textContent).toContain('勾选的资料'));
  // Interrupting disables the buttons only: the options stay editable, and the plan shown no longer fits a changed option.
  drawer.interrupt();
  const budget = miniDocument.querySelector('[data-task-launch-option="budget"]')!;
  expect(miniDocument.querySelector('[data-task-drawer-control="launch"]')?.disabled).toBe(true);
  budget.value = '500';
  budget.dispatchEvent({ type: 'input', bubbles: true });
  expect(miniDocument.querySelector('.task-launch-preview-stale')?.textContent).toBe('选项已变化，请更新计划。');
  expect(miniDocument.querySelector('.task-launch-estimate')?.textContent).not.toContain('勾选的资料');
});

it('disposes the page bars of another Book when the screen follows a Book, and keeps that Book\'s own', async () => {
  const launchWritingTask = vi.fn(async (_input: unknown) => ({ taskIntentId: 'task', runRecordId: 'run' }));
  const api = { launchWritingTask, getPreferences: async () => ({ version: 1, values: preferenceDefaults(), notice: null }),
    getModelServiceSettings: async () => ({ channels: [], roles: [], routeChoice: { routes: [] } }) };
  const root = document.createElement('aside'); document.body.append(root);
  const drawer = mountTaskDrawer({ root, shell: document.body, api, setStatus: vi.fn(), errorMessage: (_error: unknown, fallback: string) => fallback,
    onOpen: vi.fn(), onRecorded: vi.fn(), settle: async () => true } as unknown as Parameters<typeof mountTaskDrawer>[0]);
  drawer.open = vi.fn();
  const hosts = ['a', 'b'].map(bookId => { const mount = document.createElement('div'); mount.dataset['host'] = bookId; document.body.append(mount);
    drawer.openLaunch({ operation: 'launchWritingTask', bookId, title: '写作', mount, input: WRITING_REQUEST } as TaskLaunchRequest, () => null); return mount; });
  const start = (bookId: string) => miniDocument.querySelector(`[data-host="${bookId}"] [data-task-drawer-control="launch"]`)!;
  await vi.waitFor(() => expect(hosts.map((_, index) => start(['a', 'b'][index]!).disabled)).toEqual([false, false]));
  drawer.followScreen('book-writing', 'b');
  start('a').click();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(launchWritingTask).not.toHaveBeenCalled();
  start('b').click();
  await vi.waitFor(() => expect(launchWritingTask).toHaveBeenCalledOnce());
});
