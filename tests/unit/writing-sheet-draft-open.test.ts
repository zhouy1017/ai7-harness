import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mountLaunchBar, type LaunchBar, type TaskLaunchRequest } from '../../src/renderer/components/launch-bar.js';
import { mountWritingTask, type MountWritingTaskOptions } from '../../src/renderer/writing-task.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { preferenceDefaults } from '../../src/shared/preferences.js';
import { installMiniDom, miniDocument } from '../support/mini-dom.js';
import { nativeWebRuns } from '../support/native-web-notice.js';

// The writing sheet's one bar (#1526): its start opens the written draft by itself (Issue #1403), as 0.7.2's 开始写作 did; a start
// after 先看计划 was opened leaves 打开草稿 to the editor, as 0.7.2's 查看计划 path did. Public synthetic words only.
let uninstall: () => void;
const bars: LaunchBar[] = [];
beforeEach(() => { uninstall = installMiniDom(); setTechnicalLayerVisible(false); vi.stubGlobal('window', { setTimeout, clearTimeout }); });
afterEach(() => { for (const bar of bars.splice(0)) bar.dispose(); vi.unstubAllGlobals(); setTechnicalLayerVisible(true); uninstall(); });

const type = (drafted: null | { revisionId: string; createdAt: string }) => ({ typeId: 'promotion-article', label: '宣传文章', prepare: { allowed: true, mode: 'writing-first' },
  exemplars: { count: 0, statement: '本社暂无范例。' }, drafted, quickStart: { available: false, reason: '没有默认规则。', rule: null } });
const page = (drafted: null | { revisionId: string; createdAt: string }) => ({ bookId: 'book', unavailable: null,
  references: { synopsis: '本书尚无基线分析。', evaluation: '本书尚无定稿的评估。', book: '图书信息：公开合成书', materials: { statement: '', items: [], more: 0 } },
  consequences: { read: '读取', send: '发送', notDo: '不做', cost: '费用' }, types: [type(drafted)],
  task: drafted === null ? null : { taskIntentId: 'task', typeId: 'promotion-article', typeLabel: '宣传文章', state: 'settled', label: '已完成', refusal: null, planEnvelopeDigest: null } });

async function startWriting(previewFirst: boolean) {
  let current = page(null);
  const launchWritingTask = vi.fn(async () => ({ taskIntentId: 'task', runRecordId: 'run' }));
  const createWritingDraft = vi.fn(async () => ({ writing: page(null), document: { documentId: 'document' } }));
  const openLaunch = (request: TaskLaunchRequest): void => {
    const bar = mountLaunchBar({ api: { launchWritingTask, previewTaskLaunch: async () => ({ steps: [], scope: '', units: 0, reference: [], send: '', usage: '', startReceipt: 'a'.repeat(64), adaptations: [] }),
      getPreferences: async () => ({ values: preferenceDefaults() }), getModelServiceSettings: async () => ({ channels: [], roles: [], routeChoice: { routes: [] } }) } as never,
    request, errorMessage: (_error, fallback) => fallback, errorCode: () => null, setStatus: vi.fn(), settle: async () => true, onRecorded: vi.fn(), openRun: vi.fn(), interrupted: false });
    bars.push(bar); request.mount!.replaceChildren(...bar.bar);
  };
  const root = miniDocument.createElement('section'); miniDocument.body.append(root);
  const inspectWritingTask = vi.fn(async () => current);
  const surface = mountWritingTask({ root: root as unknown as HTMLElement, api: { inspectWritingTask, createWritingDraft } as never,
    setStatus: vi.fn(), errorMessage: (_error: unknown, fallback: string) => fallback, openLaunch, openDocument: vi.fn(async () => undefined), documentsChanged: vi.fn(),
    openPlan: vi.fn(), awaitServiceJob: vi.fn() } as unknown as MountWritingTaskOptions);
  surface.refresh();
  await vi.waitFor(() => expect(root.querySelector('.writing-task')).not.toBeNull());
  surface.open('promotion-article', '春季宣传');
  const start = () => root.querySelector('[data-writing-action="start"]')!;
  await vi.waitFor(() => expect(start()?.disabled).toBe(false));
  if (previewFirst) {
    const estimate = root.querySelector('.task-launch-estimate')!;
    estimate.open = true; estimate.dispatchEvent({ type: 'toggle' });
  }
  start().click();
  await vi.waitFor(() => expect(launchWritingTask).toHaveBeenCalledOnce());
  current = page({ revisionId: 'drafted-1', createdAt: 'x' });
  const reads = inspectWritingTask.mock.calls.length;
  surface.refresh();
  await vi.waitFor(() => expect(inspectWritingTask.mock.calls.length).toBeGreaterThan(reads));
  if (!previewFirst) await vi.waitFor(() => expect(createWritingDraft).toHaveBeenCalledOnce());
  for (let tick = 0; tick < 5; tick += 1) await new Promise(resolve => setTimeout(resolve, 0));
  surface.destroy();
  return createWritingDraft;
}

it('opens the written draft by itself after the sheet\'s own start', async () => {
  const createWritingDraft = await startWriting(false);
  expect(createWritingDraft).toHaveBeenCalledWith({ revisionId: 'drafted-1', title: '春季宣传' });
});

it('leaves 打开草稿 to the editor after a start that followed 先看计划', async () => {
  const createWritingDraft = await startWriting(true);
  expect(createWritingDraft).not.toHaveBeenCalled();
});

// The model's own web tools on 写作 (Issue #1771): beside the drafted result whose Run used them, never in the draft's text.
async function mountWritten(current: unknown, embedded: boolean) {
  const web = nativeWebRuns('book', { 'run-writing': 'writing' });
  const root = miniDocument.createElement('section'); miniDocument.body.append(root);
  const inspectWritingTask = vi.fn(async () => current);
  const status = vi.fn();
  const surface = mountWritingTask({ root: root as unknown as HTMLElement, api: { inspectWritingTask, ...web } as never, embedded,
    setStatus: status, errorMessage: (_error: unknown, fallback: string) => fallback, openLaunch: vi.fn(), openDocument: vi.fn(async () => undefined), documentsChanged: vi.fn(),
    openPlan: vi.fn(), awaitServiceJob: vi.fn() } as unknown as MountWritingTaskOptions);
  surface.refresh();
  await vi.waitFor(() => expect(root.querySelector('[data-native-web-read="unverified"]')).not.toBeNull());
  return { root, surface, web, status, inspectWritingTask };
}

it('tells a drafted result\'s own Run beside it, once, and starts the writing Task again only on the press', async () => {
  const written = page({ revisionId: 'drafted-1', createdAt: '2026-11-07T00:00:00.000Z', nativeWebRunRecordId: 'run-writing' } as never);
  const view = await mountWritten({ ...written, task: { ...written.task!, nativeWebRunRecordId: 'run-writing' } }, false);
  const notices = view.root.querySelectorAll('[data-native-web-run]');
  expect(notices.map((node) => [node.dataset['nativeWebRun'], node.parentElement!.dataset['revisionId']])).toEqual([['run-writing', 'drafted-1']]);
  expect(notices[0]!.querySelector('.native-web-run-label')).toBeNull();
  expect(notices[0]!.querySelector('.native-web-switch-offer')!.dataset['switchScope']).toBe('whole-task');
  expect(view.web.inspectNativeWebSwitch).toHaveBeenCalledTimes(1);
  expect(view.web.switchFailedNativeWeb).not.toHaveBeenCalled();
  const reads = view.inspectWritingTask.mock.calls.length;
  notices[0]!.querySelector('[data-native-web-action="switch"]')!.click();
  await vi.waitFor(() => expect(view.inspectWritingTask.mock.calls.length).toBeGreaterThan(reads));
  expect(view.web.switchFailedNativeWeb.mock.calls.map(([input]) => [input.runRecordId, input.ability])).toEqual([['run-writing', 'search']]);
  expect(view.status).toHaveBeenCalledWith('已按你的决定新开任务。', 'success');
  view.surface.destroy();
});

it('keeps a finished Task in sight on 稿件 once its Run is read as 未能联网核实, and leaves one without a record folded away', async () => {
  const settled = page({ revisionId: 'drafted-1', createdAt: 'x' });
  const view = await mountWritten({ ...settled, types: [type(null)], task: { ...settled.task!, nativeWebRunRecordId: 'run-writing' } }, true);
  const section = view.root.querySelector('.writing-task')!;
  expect(section.hidden).toBe(false);
  expect(section.querySelector('.writing-task-summary [data-native-web-run] .native-web-run-label')!.textContent).toBe('这项任务最近一次运行');
  expect(view.web.inspectNativeWebSwitch).toHaveBeenCalledTimes(1);
  view.surface.destroy();
  // Without a named Run nothing is read, and the finished Task stays out of the editor's way as before.
  const web = nativeWebRuns('book', {});
  const root = miniDocument.createElement('section'); miniDocument.body.append(root);
  const quiet = mountWritingTask({ root: root as unknown as HTMLElement, api: { inspectWritingTask: async () => ({ ...settled, types: [type(null)] }), ...web } as never, embedded: true,
    setStatus: vi.fn(), errorMessage: (_error: unknown, fallback: string) => fallback, openLaunch: vi.fn(), openDocument: vi.fn(async () => undefined), documentsChanged: vi.fn(),
    openPlan: vi.fn(), awaitServiceJob: vi.fn() } as unknown as MountWritingTaskOptions);
  quiet.refresh();
  await vi.waitFor(() => expect(root.querySelector('.writing-task-line')).not.toBeNull());
  expect(root.querySelector('.writing-task')!.hidden).toBe(true);
  expect(web.inspectNativeWebSwitch).not.toHaveBeenCalled();
  quiet.destroy();
});
