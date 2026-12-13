import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nativeChargesLine } from '../../src/renderer/native-web-labels.js';
import { nativeUnverifiedFindings, nativeWebReport, nativeWebRunNotice, type NativeWebReads, type NativeWebReportOptions, type NativeWebSwitching } from '../../src/renderer/native-web-report.js';
import type { NativeWebReviewReport, NativeWebSwitchOffer, NativeWebSwitchProjection, NativeWebSwitchResult, RunReportNativeWebProjection } from '../../src/shared/protocol/native-web.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { installMiniDom, miniDocument, type MiniElement } from '../support/mini-dom.js';
import { expectNoTechnicalText } from '../support/technical-layer-scan.js';

// The Run Report's account of the model's own web tools (ADR 0110, #1771), over synthetic records: no provider, no address
// opened, and a switch that is a stub. Each Run id is used once, since a press is remembered by Run and ability.

type Report = NativeWebReportOptions['report'];
type Step = Report['steps'][number];

const BOOK = '11111111-1111-4111-8111-111111111111';
const PAGE = { url: 'https://museum.example.org/collection/1', title: '合成页面', kind: 'page' } as const;
const REDIRECT = { url: 'https://redirect.example.net/grounding/synthetic', title: 'museum.example.org', kind: 'provider-redirect' } as const;
const FEED = { url: null, title: '合成数据', kind: 'provider-feed' } as const;
const REPORTED = { searches: 1, reads: null, basis: 'provider-reported' } as const;

const step = (over: Partial<Step> = {}): Step => ({ step: 'with-task', states: { search: 'worked' }, failures: [], sources: [], citations: [],
  searchSuggestions: null, charges: REPORTED, continuations: 0, unitOrdinal: 2, claimId: null, attemptIndex: 1, ...over });
const report = (over: Partial<Report> = {}): Report => ({ route: 'synthetic-route', model: 'synthetic-model', search: { source: 'model-native', state: 'worked' },
  read: { source: 'this-computer', state: null }, charges: REPORTED, continuations: 0, unverified: [], steps: [], ...over });

let restore: () => void;
let run = 0;
beforeEach(() => { restore = installMiniDom(); setTechnicalLayerVisible(false); run += 1; });
afterEach(() => { setTechnicalLayerVisible(true); restore(); });

function mount(value: Report, extra: Partial<NativeWebReportOptions> = {}) {
  const view = nativeWebReport({ runRecordId: `run-${run}`, report: value, ...extra });
  const node = view.node as unknown as MiniElement;
  miniDocument.body.append(node);
  return { node, view };
}
const flush = async (): Promise<void> => { for (let count = 0; count < 10; count += 1) await Promise.resolve(); };
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; }); return { promise, resolve, reject }; }

const FAILED = report({ search: { source: 'model-native', state: 'failed' },
  unverified: [{ ability: 'search', reason: 'failed', retried: true, unitOrdinal: 2, claimId: null }],
  steps: [step({ states: { search: 'failed' }, failures: [{ ability: 'search', code: 'unavailable', address: null }] }), step({ states: { search: 'failed' }, retries: ['search'], attemptIndex: 2 })] });
const CATEGORY = { task: 'review-run', categoryId: 'facts', scope: '当前章', units: 3, reference: '不带参考', send: '发送当前章正文', usage: '约 3 次模型调用' } as const;
const WHOLE = { ...CATEGORY, task: 'writing', categoryId: null, scope: '全书', units: 12 } as const;
const OFFER: NativeWebSwitchOffer = { ability: 'search', to: { source: 'configured-backend', backendId: 'search-synthetic' }, starts: CATEGORY, digest: 'd'.repeat(64) };
function switching(offers: ReadonlyArray<NativeWebSwitchOffer>, answer: NativeWebSwitching['switchFailedNativeWeb']) {
  return { inspectNativeWebSwitch: vi.fn<NativeWebSwitching['inspectNativeWebSwitch']>(async ({ runRecordId }) => ({ bookId: BOOK, runRecordId, offers, report: null })),
    switchFailedNativeWeb: vi.fn<NativeWebSwitching['switchFailedNativeWeb']>(answer), openSearchSettings: vi.fn(), onStarted: vi.fn() };
}

describe('where each ability came from and how it fared', () => {
  it('says each source in plain words and never calls an unused or empty search a check', () => {
    const { node } = mount(report({ search: { source: 'model-native', state: 'not-called' }, read: { source: 'model-native', state: 'no-results' } }));
    const [search, read] = node.querySelectorAll('.native-web-ability');
    expect(search!.textContent).toBe('搜索：模型自带的搜索可用，模型这次没有使用，没有联网核实。');
    expect(read!.textContent).toBe('读取网页：用的是模型自带的读网页能力，没有读到内容。');
    expect(node.querySelector('[data-native-web-unverified]')).toBeNull();
    expect(node.textContent).not.toMatch(/已核实|已联网核查/u);
    expectNoTechnicalText(node);
    expect(node.textContent).not.toMatch(/synthetic-route|synthetic-model/u);
  });
  it.each([
    ['configured-backend', '搜索：用的是已保存的检索服务。'], ['setup-required', '搜索：还没有可用的检索服务，这次没有搜索。'], ['not-permitted', '搜索：这项任务不搜索网页。'],
  ] as const)('reads a search from %s without naming a service', (source, line) => {
    const { node } = mount(report({ search: { source, state: null }, read: { source: 'model-native', state: 'worked' } }));
    expect(node.querySelector('[data-native-web-ability="search"]')!.textContent).toBe(line);
    expect(node.querySelector('[data-native-web-ability="read"]')!.textContent).toBe('读取网页：用的是模型自带的读网页能力，已完成。');
  });
  it('keeps an unknown count apart from zero and counts only what the model itself supplied', () => {
    expect(nativeChargesLine(report({ charges: { searches: 0, reads: null, basis: 'counted-calls' } }))).toBe('模型自带工具的用量（按调用计数）：搜索 0 次；不计入模型的输入输出用量。');
    expect(nativeChargesLine(report({ read: { source: 'model-native', state: 'worked' }, charges: { searches: null, reads: 3, basis: 'provider-reported' } })))
      .toBe('模型自带工具的用量（服务商报告）：搜索 次数未知 · 读取网页 3 次；不计入模型的输入输出用量。');
    expect(nativeChargesLine(report({ charges: { searches: null, reads: null, basis: 'not-reported' } }))).toContain('（服务商没有报告）：搜索 次数未知');
    expect(nativeChargesLine(report({ search: { source: 'configured-backend', state: null } }))).toBeNull();
  });
});

describe('未能联网核实', () => {
  it('is said once for the listed parts, with the retry that was or was not made', () => {
    const { node } = mount(report({ search: { source: 'model-native', state: 'partly-failed' }, read: { source: 'model-native', state: 'unfinished' }, unverified: [
      { ability: 'search', reason: 'failed', retried: true, unitOrdinal: 2, claimId: null },
      { ability: 'read', reason: 'unfinished', retried: false, unitOrdinal: null, claimId: 'claim-1' },
      { ability: 'search', reason: 'no-answer', retried: true, unitOrdinal: null, claimId: null }] }));
    const block = node.querySelector('[data-native-web-unverified]')!;
    expect(block.dataset['nativeWebUnverified']).toBe('3');
    expect(block.querySelectorAll('li').map((item) => item.textContent)).toEqual([
      '正文第 2 部分 · 搜索：已重试一次，仍没有成功', '事实核查的一条说法 · 读取网页：没有进行完，没有来得及重试', '整项任务 · 搜索：已重试一次，仍没有得到可读的回答']);
    expect(node.textContent.split('未能联网核实')).toHaveLength(2);
    expectNoTechnicalText(node);
    expect(node.textContent).not.toContain('claim-1');
  });
  it('is absent once a retry succeeded, and stays readable for a report recorded before parts were listed', () => {
    expect(mount(report({ search: { source: 'model-native', state: 'worked' }, unverified: [] })).node.querySelector('[data-native-web-unverified]')).toBeNull();
    const { unverified: _unlisted, ...older } = report({ search: { source: 'model-native', state: 'failed' } });
    expect(mount(older).node.querySelector('[data-native-web-unverified] li')!.textContent).toBe('搜索：模型自带的搜索没有成功。');
  });
  it('offers nothing and reads nothing until the report is opened, and then only what the service offers', async () => {
    const stub = switching([OFFER], async () => ({ outcome: 'stale' }));
    const { node, view } = mount(FAILED, { switching: stub });
    expect(stub.inspectNativeWebSwitch).not.toHaveBeenCalled();
    expect(node.querySelector('[data-native-web-action="switch"]')).toBeNull();
    view.opened(); view.opened(); await flush();
    expect(stub.inspectNativeWebSwitch).toHaveBeenCalledTimes(1);
    expect(stub.inspectNativeWebSwitch).toHaveBeenCalledWith({ runRecordId: `run-${run}` });
    const area = node.querySelector('[data-native-web-switch]')!;
    // What a press would start stands before the control: here one review category, with its plan as the service states it.
    const offer = area.querySelector('.native-web-switch-offer')!;
    expect(offer.dataset['switchScope']).toBe('category');
    expect(offer.children.map((child) => child.className)).toEqual(['native-web-switch-scope', 'native-web-switch-plan', 'button-row']);
    expect(offer.querySelector('.native-web-switch-scope')!.textContent).toBe('搜索改用已保存的检索服务。按下后会新开一项审阅任务，用同一个模型把这一类从头重做一遍，其他类别不重做。原来的任务和设置都不变。');
    expect(offer.querySelector('.native-web-switch-plan')!.children.map((child) => child.textContent)).toEqual(['处理', '当前章（共 3 部分）', '参考', '不带参考', '发送', '发送当前章正文', '用量', '约 3 次模型调用']);
    expect(area.textContent).not.toContain('search-synthetic');
    expect(stub.switchFailedNativeWeb).not.toHaveBeenCalled();
  });
  it('sends one command for a double press and keeps the switch pressed once its task started', async () => {
    const answer = deferred<NativeWebSwitchResult>();
    const stub = switching([OFFER], () => answer.promise);
    const { node, view } = mount(FAILED, { switching: stub });
    view.opened(); await flush();
    const press = node.querySelector('[data-native-web-action="switch"]')!;
    press.click(); press.click(); press.dispatchEvent({ type: 'click' });
    expect(stub.switchFailedNativeWeb).toHaveBeenCalledTimes(1);
    expect(stub.switchFailedNativeWeb.mock.calls[0]![0]).toMatchObject({ runRecordId: `run-${run}`, ability: 'search', digest: OFFER.digest });
    // The report drawn again while the press runs starts disabled and hears the same answer.
    const again = mount(FAILED, { switching: stub });
    again.view.opened(); await flush();
    expect(again.node.querySelector('[data-native-web-action="switch"]')!.disabled).toBe(true);
    answer.resolve({ outcome: 'started', task: { kind: 'review-run', ref: 'task-1' } }); await flush();
    for (const drawn of [node, again.node]) {
      expect(drawn.querySelector('[data-native-web-action="switch"]')!.disabled).toBe(true);
      expect(drawn.querySelector('.native-web-switch-offer .native-web-switch-status')!.textContent).toBe('已按你的决定新开任务。');
    }
    expect(stub.onStarted).toHaveBeenCalledTimes(1);
    const later = mount(FAILED, { switching: stub });
    later.view.opened(); await flush();
    later.node.querySelector('[data-native-web-action="switch"]')!.click();
    expect(stub.switchFailedNativeWeb).toHaveBeenCalledTimes(1);
  });
  it('reads the offers again after a stale answer and presses nothing for the editor', async () => {
    const stub = switching([OFFER], async () => ({ outcome: 'stale' }));
    const { node, view } = mount(FAILED, { switching: stub });
    view.opened(); await flush();
    const fresh = { ...OFFER, digest: 'e'.repeat(64) };
    stub.inspectNativeWebSwitch.mockResolvedValueOnce({ bookId: BOOK, runRecordId: `run-${run}`, offers: [fresh], report: null });
    node.querySelector('[data-native-web-action="switch"]')!.click(); await flush();
    expect(stub.inspectNativeWebSwitch).toHaveBeenCalledTimes(2);
    expect(stub.switchFailedNativeWeb).toHaveBeenCalledTimes(1);
    expect(node.querySelector('[data-native-web-switch] > .native-web-switch-status')!.textContent).toBe('情况已有变化，没有改用。下面是现在可以选的办法。');
    const press = node.querySelector('[data-native-web-action="switch"]')!;
    expect(press.disabled).toBe(false);
    press.click(); await flush();
    expect(stub.switchFailedNativeWeb.mock.calls[1]![0].digest).toBe(fresh.digest);
    expect(stub.switchFailedNativeWeb.mock.calls[1]![0].clientCommandId).not.toBe(stub.switchFailedNativeWeb.mock.calls[0]![0].clientCommandId);
  });
  it('withdraws a switch the service refuses and says nothing was sent', async () => {
    const stub = switching([OFFER, { ability: 'read', to: { source: 'this-computer' }, starts: WHOLE, digest: 'f'.repeat(64) }], async () => ({ outcome: 'not-permitted' }));
    const { node, view } = mount(FAILED, { switching: stub });
    view.opened(); await flush();
    node.querySelector('[data-switch-ability="search"] [data-native-web-action="switch"]')!.click(); await flush();
    expect(node.querySelector('[data-switch-ability="search"]')).toBeNull();
    // A task that runs whole, a composite procedure included, says so: the press redoes all of it.
    const whole = node.querySelector('[data-switch-ability="read"]')!;
    expect(whole.dataset['switchScope']).toBe('whole-task');
    expect(whole.querySelector('.native-web-switch-scope')!.textContent).toBe('读取网页改由本机打开。按下后会新开一项任务，用同一个模型把整项任务从头重做一遍，不只是没有核实成的部分。原来的任务和设置都不变。');
    expect(whole.querySelector('dd')!.textContent).toBe('全书（共 12 部分）');
    expect(whole.querySelector('button')!.textContent).toBe('改由本机读取网页重新做');
    expect(node.querySelector('[data-native-web-switch]')!.textContent).toContain('这次运行不能这样改用，没有新开任务，也没有发送任何内容。');
  });
  it('leads to settings instead of a switch when no search service is usable', async () => {
    const stub = switching([OFFER], async () => ({ outcome: 'setup-required', backendId: null }));
    const { node, view } = mount(FAILED, { switching: stub });
    view.opened(); await flush();
    node.querySelector('[data-native-web-action="switch"]')!.click(); await flush();
    expect(node.querySelector('[data-native-web-action="switch"]')).toBeNull();
    expect(node.querySelector('[data-switch-to="setup-required"]')!.textContent).toContain('还没有保存可用的检索服务密钥，现在不能改用。');
    expect(node.querySelector('.native-web-switch-scope')).toBeNull();
    node.querySelector('[data-native-web-action="open-search-settings"]')!.click();
    expect(stub.openSearchSettings).toHaveBeenCalledTimes(1);
    expect(stub.switchFailedNativeWeb).toHaveBeenCalledTimes(1);
  });
  it('repeats the same command after a lost answer', async () => {
    const stub = switching([OFFER], vi.fn<NativeWebSwitching['switchFailedNativeWeb']>().mockRejectedValueOnce(new Error('lost')).mockResolvedValue({ outcome: 'started', task: { kind: 'writing', ref: 'task-2' } }));
    const { node, view } = mount(FAILED, { switching: stub });
    view.opened(); await flush();
    const press = node.querySelector('[data-native-web-action="switch"]')!;
    press.click(); await flush();
    expect(press.disabled).toBe(false);
    expect(node.querySelector('.native-web-switch-offer .native-web-switch-status')!.textContent).toBe('没有记录下你的决定，没有改用。可以再按一次。');
    press.click(); await flush();
    expect(stub.switchFailedNativeWeb.mock.calls[1]![0].clientCommandId).toBe(stub.switchFailedNativeWeb.mock.calls[0]![0].clientCommandId);
    expect(press.disabled).toBe(true);
  });
});

describe('each step’s sources, under the part of the work it answered', () => {
  const CITED = step({ sources: [PAGE, REDIRECT, FEED], citations: [{ source: PAGE, answer: { start: 0, end: 12 } }, { source: PAGE, answer: null }, { source: REDIRECT, answer: { start: 14, end: 20 } }] });
  it('keeps every citation with its own source and its exact range', () => {
    const { node } = mount(report({ steps: [CITED, step({ unitOrdinal: null, claimId: 'claim-9', step: 'search', sources: [PAGE] })] }));
    const steps = node.querySelectorAll('[data-native-web-step]');
    expect(steps.map((item) => item.querySelector('.native-web-step-heading')!.textContent)).toEqual(['正文第 2 部分 · 搜索 已完成', '事实核查的一条说法 · 单独搜索 · 搜索 已完成']);
    expect(steps[0]!.dataset['unitOrdinal']).toBe('2');
    expect(steps[1]!.dataset['claimId']).toBe('claim-9');
    const sources = steps[0]!.querySelectorAll('.native-web-source');
    expect(sources.map((item) => item.querySelector('.native-web-cited')?.dataset['citationRanges'])).toEqual(['0-12,unplaced', '14-20', undefined]);
    expect(sources[0]!.querySelector('.native-web-cited')!.textContent).toBe('回答引用了这个来源 2 处，其中 1 处在回答里的位置没有标明。');
    expect(steps[1]!.querySelector('.native-web-cited')).toBeNull();
    expectNoTechnicalText(node);
  });
  it('offers a page’s address through the guarded controls only, and names a redirect or a feed without a link', () => {
    const open = vi.fn();
    const { node } = mount(report({ steps: [CITED] }), { api: { openSourceInBrowser: open, runEditorClipboardCommand: vi.fn(async () => ({ state: 'done' as const })) } });
    const [page, redirect, feed] = node.querySelectorAll('.native-web-source');
    expect(page!.querySelector('.source-link-domain')!.textContent).toBe('museum.example.org');
    expect(page!.querySelectorAll('button').map((button) => button.dataset['sourceAction'])).toEqual(['copy-link']);
    expect(redirect!.querySelectorAll('button')).toHaveLength(0);
    expect(redirect!.textContent).toBe('museum.example.org · 服务商的转接地址，不是网页原址，这里不提供链接回答引用了这个来源 1 处。');
    expect(feed!.textContent).toBe('合成数据 · 数据来源，没有对应的网页');
    expect(node.querySelectorAll('a')).toHaveLength(0);
    expect(node.textContent).not.toContain('redirect.example.net');
    expect(open).not.toHaveBeenCalled();
  });
  it.each(['file:///C:/synthetic.txt', 'http://museum.example.org/a', 'https://user:pw@museum.example.org/a', 'javascript:alert(1)'])('names a page at %s without a link or anything to copy', (url) => {
    const { node } = mount(report({ steps: [step({ sources: [{ url, title: '合成来源', kind: 'page' }] })] }));
    const source = node.querySelector('.native-web-source')!;
    expect(source.textContent).toBe('合成来源 · 地址不是公开的网页地址，这里不提供链接');
    expect(source.querySelectorAll('button, a, .source-link')).toHaveLength(0);
  });
  it('opens a listed page by its place in the sealed report, and only where the Book is known', async () => {
    const open = vi.fn(async () => ({}) as never);
    const api = { openSourceInBrowser: open, runEditorClipboardCommand: vi.fn(async () => ({ state: 'done' as const })) };
    const OTHER = { url: 'https://archive.example.org/b', title: '另一合成页面', kind: 'page' } as const;
    // The first step only ran and is not listed; the page keeps step 1 and source 1 of the sealed report all the same.
    const steps = [step(), step({ unitOrdinal: 3, sources: [REDIRECT, PAGE], citations: [{ source: OTHER, answer: null }] })];
    const { node } = mount(report({ steps }), { api, page: { bookId: BOOK, reportDigest: 'a'.repeat(64) } });
    const [redirect, page, cited] = node.querySelectorAll('.native-web-source');
    expect(redirect!.querySelectorAll('button')).toHaveLength(0);
    expect(page!.querySelectorAll('button').map((button) => button.dataset['sourceAction'])).toEqual(['copy-link', 'open-in-browser']);
    // A source known only from a citation has no place in the report's list, so it can be copied and not opened.
    expect(cited!.querySelectorAll('button').map((button) => button.dataset['sourceAction'])).toEqual(['copy-link']);
    expect(open).not.toHaveBeenCalled();
    page!.querySelector('[data-source-action="open-in-browser"]')!.click(); await flush();
    expect(open.mock.calls).toEqual([[{ bookId: BOOK, runRecordId: `run-${run}`, reportDigest: 'a'.repeat(64), step: 1, source: 1 }]]);
    // The same report without a Book offers no open button at all.
    expect(mount(report({ steps }), { api }).node.querySelectorAll('[data-source-action="open-in-browser"]')).toHaveLength(0);
  });
  it('names a page the model could not read as unread and shows no provider code', () => {
    const { node } = mount(report({ read: { source: 'model-native', state: 'partly-failed' }, steps: [step({ states: { read: 'partly-failed' },
      failures: [{ ability: 'read', code: 'url_not_accessible', address: 'https://closed.example.org/a' }, { ability: 'search', code: 'unavailable', address: null }] })] }));
    expect(node.querySelectorAll('.native-web-unread').map((line) => line.textContent)).toEqual(['没能读取 closed.example.org：没有读到，不算已核实。']);
    expect(node.textContent).not.toMatch(/url_not_accessible|unavailable/u);
  });
  it('leaves a step that only ran out of the list and pages a long one', () => {
    const many = Array.from({ length: 35 }, (_unused, index) => step({ unitOrdinal: index + 1, sources: [PAGE] }));
    const { node } = mount(report({ steps: [step(), ...many] }));
    expect(node.querySelectorAll('[data-native-web-step]')).toHaveLength(30);
    expect(node.querySelector('[data-native-web-step]')!.dataset['nativeWebStep']).toBe('1');
    const more = node.querySelector('[data-native-web-action="more-steps"]')!;
    expect(more.textContent).toBe('再看 5 条（还有 5 条）');
    more.click();
    expect(node.querySelectorAll('[data-native-web-step]')).toHaveLength(35);
    expect(node.querySelector('[data-native-web-action="more-steps"]')).toBeNull();
  });
});

describe('one Run’s record on a review category', () => {
  const DIGEST = 'a'.repeat(64);
  const review = (over: Partial<NativeWebReviewReport['nativeWeb']> = {}, pages: Partial<Pick<NativeWebReviewReport, 'firstStep' | 'nextStep' | 'reportDigest'>> = {}): NativeWebReviewReport => ({
    runRecordId: `run-${run}`, reportDigest: DIGEST, firstStep: 0, nextStep: null, ...pages,
    nativeWeb: { route: 'synthetic-route', model: 'synthetic-model', search: { source: 'model-native', state: 'worked' }, read: { source: 'this-computer', state: null },
      charges: REPORTED, continuations: 0, unverified: [], steps: [], ...over } });
  const answer = (value: NativeWebReviewReport | null, offers: ReadonlyArray<NativeWebSwitchOffer> = []): NativeWebSwitchProjection => ({ bookId: BOOK, runRecordId: `run-${run}`, offers, report: value });
  const UNVERIFIED = { search: { source: 'model-native', state: 'failed' }, unverified: [
    { ability: 'search', reason: 'failed', retried: true, unitOrdinal: null, claimId: 'claim-1', findingId: 'fnd_synthetic-1' },
    { ability: 'search', reason: 'no-answer', retried: false, unitOrdinal: 4, claimId: null, findingId: null }] } as const;
  function notice(stub: ReturnType<typeof switching>, reads: NativeWebReads = new Map(), onRecord = vi.fn()) {
    const node = nativeWebRunNotice({ bookId: BOOK, runRecordId: `run-${run}`, reads, switching: stub, onRecord,
      api: { openSourceInBrowser: vi.fn(async () => ({}) as never), runEditorClipboardCommand: vi.fn(async () => ({ state: 'done' as const })) } }) as unknown as MiniElement;
    miniDocument.body.append(node);
    return { node, reads, onRecord };
  }

  it('says 未能联网核实 in the open with the fold closed, names the findings it touches, and offers only what that read offered', async () => {
    const stub = switching([], async () => ({ outcome: 'stale' }));
    stub.inspectNativeWebSwitch.mockResolvedValue(answer(review(UNVERIFIED), [OFFER]));
    const { node, reads, onRecord } = notice(stub);
    expect(node.hidden).toBe(true);
    expect(nativeUnverifiedFindings(reads, `run-${run}`).size).toBe(0);
    await flush();
    expect(node.dataset['nativeWebRead']).toBe('unverified');
    expect(node.hidden).toBe(false);
    expect(node.children.map((child) => child.className)).toEqual(['attention-note native-web-unverified', 'native-web-run-details']);
    const fold = node.querySelector('details.native-web-run-details')!;
    expect(fold.open).toBe(false);
    expect(fold.querySelector('summary')!.textContent).toBe('联网搜索与读取网页');
    // Said once, outside the fold; the folded section does not say it again.
    expect(fold.querySelector('[data-native-web-unverified]')).toBeNull();
    expect(node.querySelectorAll('[data-native-web-unverified] li')).toHaveLength(2);
    expect([...nativeUnverifiedFindings(reads, `run-${run}`)]).toEqual(['fnd_synthetic-1']);
    expect(onRecord).toHaveBeenCalledTimes(1);
    // The offers came with the same read: nothing is read again, and nothing starts before a press.
    expect(node.querySelector('[data-native-web-action="switch"]')!.textContent).toBe('改用检索服务重新做');
    expect(stub.inspectNativeWebSwitch.mock.calls).toEqual([[{ runRecordId: `run-${run}` }]]);
    expect(stub.switchFailedNativeWeb).not.toHaveBeenCalled();
    expectNoTechnicalText(node);
  });
  it('reads a Run once for an opening however often it is drawn, keeps its fold, and reads again in a new opening', async () => {
    const stub = switching([], async () => ({ outcome: 'stale' }));
    stub.inspectNativeWebSwitch.mockResolvedValue(answer(review({ steps: [step({ sources: [PAGE] })] })));
    const first = notice(stub);
    await flush();
    expect(first.node.dataset['nativeWebRead']).toBe('recorded');
    expect(first.node.querySelector('[data-native-web-unverified]')).toBeNull();
    const fold = first.node.querySelector('details')!;
    fold.open = true; fold.dispatchEvent({ type: 'toggle' });
    const again = notice(stub, first.reads);
    await flush();
    expect(stub.inspectNativeWebSwitch).toHaveBeenCalledTimes(1);
    expect(again.node.querySelector('details')!.open).toBe(true);
    notice(stub);
    await flush();
    expect(stub.inspectNativeWebSwitch).toHaveBeenCalledTimes(2);
  });
  it('draws nothing for a Run without a web record, and nothing from an answer about another Book or Run', async () => {
    const stub = switching([], async () => ({ outcome: 'stale' }));
    const none = notice(stub);
    await flush();
    expect([none.node.dataset['nativeWebRead'], none.node.hidden, none.node.children.length]).toEqual(['none', true, 0]);
    for (const wrong of [{ ...answer(review(UNVERIFIED), [OFFER]), bookId: '22222222-2222-4222-8222-222222222222' }, { ...answer(review(UNVERIFIED), [OFFER]), runRecordId: 'run-other' },
      answer({ ...review(UNVERIFIED), runRecordId: 'run-other' }, [OFFER]), answer(review(UNVERIFIED, { firstStep: 2 }), [OFFER])]) {
      stub.inspectNativeWebSwitch.mockResolvedValueOnce(wrong);
      const { node, reads } = notice(stub);
      await flush();
      expect(node.dataset['nativeWebRead']).toBe('unreadable');
      expect(node.querySelector('[data-native-web-action="switch"]')).toBeNull();
      expect(node.querySelector('[data-native-web-unverified]')).toBeNull();
      expect(nativeUnverifiedFindings(reads, `run-${run}`).size).toBe(0);
    }
  });
  it('says so when the record cannot be read and reads again only when asked', async () => {
    const stub = switching([], async () => ({ outcome: 'stale' }));
    stub.inspectNativeWebSwitch.mockRejectedValueOnce(new Error('lost'));
    const { node, reads } = notice(stub);
    await flush();
    expect(node.textContent).toBe('这次运行的联网记录暂时读不出来，不能确定有没有内容未能联网核实。再读一次');
    // Drawn again in the same opening — a poll, a filter — it still says so and asks nothing by itself.
    const drawnAgain = notice(stub, reads);
    await flush();
    expect(drawnAgain.node.dataset['nativeWebRead']).toBe('unreadable');
    expect(stub.inspectNativeWebSwitch).toHaveBeenCalledTimes(1);
    stub.inspectNativeWebSwitch.mockResolvedValueOnce(answer(review(UNVERIFIED)));
    node.querySelector('[data-native-web-action="read-again"]')!.click(); await flush();
    expect(node.dataset['nativeWebRead']).toBe('unverified');
    expect(stub.inspectNativeWebSwitch).toHaveBeenCalledTimes(2);
  });
  it('joins a later page of the same sealed report and opens its pages by their place in the whole report', async () => {
    const stub = switching([], async () => ({ outcome: 'stale' }));
    const first = [step({ sources: [PAGE] }), step({ unitOrdinal: 3 })];
    const later = [step({ unitOrdinal: 4, sources: [FEED, PAGE] })];
    stub.inspectNativeWebSwitch.mockResolvedValueOnce(answer(review({ steps: first }, { nextStep: 2 })));
    const open = vi.fn(async () => ({}) as never);
    const reads: NativeWebReads = new Map();
    const node = nativeWebRunNotice({ bookId: BOOK, runRecordId: `run-${run}`, reads, switching: stub,
      api: { openSourceInBrowser: open, runEditorClipboardCommand: vi.fn(async () => ({ state: 'done' as const })) } }) as unknown as MiniElement;
    miniDocument.body.append(node);
    await flush();
    expect(node.querySelectorAll('[data-native-web-step]').map((item) => item.dataset['nativeWebStep'])).toEqual(['0']);
    stub.inspectNativeWebSwitch.mockResolvedValueOnce(answer(review({ steps: later }, { firstStep: 2 })));
    node.querySelector('[data-native-web-action="later-steps"]')!.click(); await flush();
    expect(stub.inspectNativeWebSwitch.mock.calls[1]).toEqual([{ runRecordId: `run-${run}`, fromStep: 2 }]);
    expect(node.querySelectorAll('[data-native-web-step]').map((item) => item.dataset['nativeWebStep'])).toEqual(['0', '2']);
    expect(node.querySelector('[data-native-web-action="later-steps"]')).toBeNull();
    node.querySelector('[data-native-web-step="2"] [data-source-action="open-in-browser"]')!.click(); await flush();
    expect(open.mock.calls).toEqual([[{ bookId: BOOK, runRecordId: `run-${run}`, reportDigest: DIGEST, step: 2, source: 1 }]]);
    // A drawing later in the same opening has the joined pages without reading again.
    const again = nativeWebRunNotice({ bookId: BOOK, runRecordId: `run-${run}`, reads, switching: stub }) as unknown as MiniElement;
    miniDocument.body.append(again);
    await flush();
    expect(again.querySelectorAll('[data-native-web-step]')).toHaveLength(2);
    expect(stub.inspectNativeWebSwitch).toHaveBeenCalledTimes(2);
  });
  it.each([['another digest', { firstStep: 1, reportDigest: 'b'.repeat(64) }], ['another position', { firstStep: 5 }]])('reads the report again from its first step when the next page is of %s', async (_name, pages) => {
    const stub = switching([], async () => ({ outcome: 'stale' }));
    stub.inspectNativeWebSwitch.mockResolvedValueOnce(answer(review({ steps: [step({ sources: [PAGE] })] }, { nextStep: 1 })));
    const { node } = notice(stub);
    await flush();
    stub.inspectNativeWebSwitch.mockResolvedValueOnce(answer(review({ steps: [step({ unitOrdinal: 9, sources: [PAGE] })] }, pages)));
    const fresh = review({ steps: [step({ unitOrdinal: 7, sources: [PAGE] })] }, { reportDigest: 'b'.repeat(64) });
    stub.inspectNativeWebSwitch.mockResolvedValueOnce(answer(fresh));
    node.querySelector('[data-native-web-action="later-steps"]')!.click(); await flush();
    // Nothing of the mismatched page is joined on: what stands is the report as read afresh.
    expect(stub.inspectNativeWebSwitch.mock.calls.map(([input]) => input.fromStep)).toEqual([undefined, 1, undefined]);
    expect(node.querySelectorAll('[data-native-web-step]').map((item) => item.dataset['unitOrdinal'])).toEqual(['7']);
  });
  it('reads afresh after a stale press and after a started one, and never presses for the editor', async () => {
    const stub = switching([], vi.fn<NativeWebSwitching['switchFailedNativeWeb']>().mockResolvedValueOnce({ outcome: 'stale' }).mockResolvedValue({ outcome: 'started', task: { kind: 'review-run', ref: 'task-9' } }));
    stub.inspectNativeWebSwitch.mockResolvedValue(answer(review(UNVERIFIED), [OFFER]));
    const { node, reads } = notice(stub);
    await flush();
    const kept = reads.get(`run-${run}`);
    stub.inspectNativeWebSwitch.mockResolvedValue(answer(review(UNVERIFIED), [{ ...OFFER, digest: 'e'.repeat(64) }]));
    node.querySelector('[data-native-web-action="switch"]')!.click(); await flush();
    expect(stub.inspectNativeWebSwitch).toHaveBeenCalledTimes(2);
    expect(reads.get(`run-${run}`)).not.toBe(kept);
    expect(stub.switchFailedNativeWeb).toHaveBeenCalledTimes(1);
    node.querySelector('[data-native-web-action="switch"]')!.click(); await flush();
    expect(stub.switchFailedNativeWeb.mock.calls[1]![0].digest).toBe('e'.repeat(64));
    expect(stub.onStarted).toHaveBeenCalledWith({ kind: 'review-run', ref: 'task-9' });
    // The started switch dropped the kept read: the next drawing asks what may be offered now.
    expect(reads.has(`run-${run}`)).toBe(false);
  });
  it('keeps setup reachable and offers no start where setup comes first', async () => {
    const stub = switching([], async () => ({ outcome: 'stale' }));
    stub.inspectNativeWebSwitch.mockResolvedValue(answer(review(UNVERIFIED), [{ ...OFFER, starts: null, to: { source: 'setup-required', backendId: null } }]));
    const { node } = notice(stub);
    await flush();
    expect(node.querySelector('[data-native-web-action="switch"]')).toBeNull();
    node.querySelector('[data-native-web-action="open-search-settings"]')!.click();
    expect(stub.openSearchSettings).toHaveBeenCalledTimes(1);
  });
});

describe('Google’s Search Suggestions', () => {
  const HOSTILE = '<style>body{background:url(https://tracker.example.net/p)}</style><script>window.ai7.x()</script><a href="https://www.google.com/search?q=x" onclick="steal()">合成建议</a>';
  it('says whether the provider sent them and never puts their markup in the page', () => {
    // A sealed Run Report still holds the provider's markup; the section reads only whether it came.
    const sealed: RunReportNativeWebProjection['steps'][number] = { ...step(), searchSuggestions: { state: 'provided', html: HOSTILE } };
    const { node } = mount(report({ steps: [sealed, step({ unitOrdinal: 3, searchSuggestions: { state: 'missing' } }), step({ unitOrdinal: 4, sources: [PAGE] })] }));
    const lines = node.querySelectorAll('[data-native-web-suggestions]');
    expect(lines.map((line) => [line.parentElement!.dataset['nativeWebStep'], line.dataset['nativeWebSuggestions'], line.textContent])).toEqual([
      ['0', 'not-shown', '这部分回答依据了 Google 搜索。Google 随回答提供了搜索建议，这里没有显示它们。'],
      ['1', 'missing', '这部分回答依据了 Google 搜索，服务商没有随回答提供搜索建议。']]);
    expect(node.textContent).not.toMatch(/<|tracker\.example\.net|合成建议|google\.com/u);
    expect(node.querySelectorAll('script, style, a, iframe, img, form')).toHaveLength(0);
  });

  // The main process, stood in for: it never answers here, so no picture is drawn and nothing is opened.
  const drawing = () => ({ renderSearchSuggestions: vi.fn(() => new Promise<never>(() => undefined)), openSourceInBrowser: vi.fn(async () => undefined) });
  const DIGEST = 'c'.repeat(64);
  const strips = (root: MiniElement) => root.querySelectorAll('.native-web-suggestions-item').map((item) =>
    [item.querySelector('.native-web-suggestions-place')!.textContent, item.querySelector('.native-web-strip')!.dataset['nativeWebStep']]);

  it('hands one strip a step out to stand beside the result, by the step’s place in the report, and says nothing of it twice', () => {
    const steps = [step({ sources: [PAGE] }), step({ unitOrdinal: 3, searchSuggestions: { state: 'provided' } }),
      step({ unitOrdinal: 4, searchSuggestions: { state: 'missing' } }), step({ unitOrdinal: 5, step: 'search', searchSuggestions: { state: 'provided' } })];
    const { node, view } = mount(report({ steps }), { page: { bookId: BOOK, reportDigest: DIGEST }, suggestions: drawing() });
    const beside = view.suggestions as unknown as MiniElement;
    expect(node.contains(beside)).toBe(false);
    expect(strips(beside)).toEqual([['正文第 3 部分', '1'], ['正文第 5 部分 · 单独搜索', '3']]);
    // Under the fold only the step whose suggestions never came says so.
    expect(node.querySelectorAll('[data-native-web-suggestions]').map((line) => [line.parentElement!.dataset['nativeWebStep'], line.dataset['nativeWebSuggestions']])).toEqual([['2', 'missing']]);
    expect(node.querySelectorAll('.native-web-strip')).toHaveLength(0);
  });

  it('asks for no picture on a page that holds no Book, and says in words that none is shown', () => {
    const api = drawing();
    const { node, view } = mount(report({ steps: [step({ searchSuggestions: { state: 'provided' } })] }), { suggestions: api });
    expect(view.suggestions).toBeNull();
    expect(node.querySelector('[data-native-web-suggestions="not-shown"]')!.textContent).toBe('这部分回答依据了 Google 搜索。Google 随回答提供了搜索建议，这里没有显示它们。');
    expect(api.renderSearchSuggestions).not.toHaveBeenCalled();
  });

  it('stands the strips of a Run in the open before its closed fold, and keeps each step’s place when a later page is joined', async () => {
    const stub = switching([], async () => ({ outcome: 'stale' }));
    const read = (steps: Step[], pages: { firstStep: number; nextStep: number | null }): NativeWebSwitchProjection => ({ bookId: BOOK, runRecordId: `run-${run}`, offers: [],
      report: { runRecordId: `run-${run}`, reportDigest: DIGEST, ...pages, nativeWeb: { ...report(), unverified: [], steps } } });
    stub.inspectNativeWebSwitch.mockResolvedValueOnce(read([step({ searchSuggestions: { state: 'provided' } }), step({ unitOrdinal: 3 })], { firstStep: 0, nextStep: 2 }));
    const node = nativeWebRunNotice({ bookId: BOOK, runRecordId: `run-${run}`, reads: new Map(), switching: stub, suggestions: drawing() }) as unknown as MiniElement;
    miniDocument.body.append(node);
    await flush();
    const fold = node.querySelector('details.native-web-run-details')!;
    const first = node.querySelector('.native-web-strip')!;
    expect([node.children.map((child) => child.className), fold.open, fold.contains(first)]).toEqual([['native-web-suggestions-block', 'native-web-run-details'], false, false]);
    stub.inspectNativeWebSwitch.mockResolvedValueOnce(read([step({ unitOrdinal: 4, searchSuggestions: { state: 'provided' } })], { firstStep: 2, nextStep: null }));
    node.querySelector('[data-native-web-action="later-steps"]')!.click(); await flush();
    expect(node.querySelectorAll('.native-web-suggestions-block')).toHaveLength(1);
    expect(strips(node)).toEqual([['正文第 2 部分', '0'], ['正文第 4 部分', '2']]);
    // The first page's strip is the one already standing, not a second one.
    expect(node.querySelector('.native-web-strip')).toBe(first);
  });
});

describe('the developer layer', () => {
  it('adds identities and exact positions there and nowhere else', () => {
    const value = report({ continuations: 2, unverified: [{ ability: 'search', reason: 'failed', retried: true, unitOrdinal: null, claimId: 'claim-1' }],
      steps: [step({ attemptIndex: 3, sources: [PAGE], citations: [{ source: PAGE, answer: { start: 4, end: 9 } }] })] });
    expect(mount(value).node.textContent).not.toMatch(/claim-1|续接|UTF-16|第 3 次尝试/u);
    setTechnicalLayerVisible(true);
    const text = mount(value).node.textContent;
    for (const words of ['事实核查的一条说法 claim-1', '阅读范围 2 · 第 3 次尝试', '（回答文字的 UTF-16 位置 4–9）', '服务商暂停后续接2 次']) expect(text).toContain(words);
  });
});
