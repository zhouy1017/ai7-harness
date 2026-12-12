import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nativeChargesLine } from '../../src/renderer/native-web-labels.js';
import { nativeWebReport, type NativeWebReportOptions, type NativeWebSwitchOffer, type NativeWebSwitchResult, type NativeWebSwitching, type SearchSuggestionsMount } from '../../src/renderer/native-web-report.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { installMiniDom, miniDocument, type MiniElement } from '../support/mini-dom.js';
import { expectNoTechnicalText } from '../support/technical-layer-scan.js';

// The Run Report's account of the model's own web tools (ADR 0110, #1771), over synthetic records: no provider, no address
// opened, and a switch that is a stub. Each Run id is used once, since a press is remembered by Run and ability.

type Report = NativeWebReportOptions['report'];
type Step = Report['steps'][number];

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
const OFFER: NativeWebSwitchOffer = { ability: 'search', to: { source: 'configured-backend', backendId: 'search-synthetic' }, digest: 'd'.repeat(64) };
function switching(offers: ReadonlyArray<NativeWebSwitchOffer>, answer: NativeWebSwitching['switchTo']) {
  return { inspect: vi.fn<NativeWebSwitching['inspect']>(async () => ({ offers })), switchTo: vi.fn<NativeWebSwitching['switchTo']>(answer), openSearchSettings: vi.fn(), onStarted: vi.fn() };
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
    expect(stub.inspect).not.toHaveBeenCalled();
    expect(node.querySelector('[data-native-web-action="switch"]')).toBeNull();
    view.opened(); view.opened(); await flush();
    expect(stub.inspect).toHaveBeenCalledTimes(1);
    expect(stub.inspect).toHaveBeenCalledWith(`run-${run}`);
    const area = node.querySelector('[data-native-web-switch]')!;
    // The scope of what a press starts stands before the control.
    expect(area.children.map((child) => child.className)).toEqual(['field-note native-web-switch-scope', 'native-web-switch-offer']);
    expect(area.textContent).toContain('改用后会新开一项任务，用同一个模型重新做；审阅任务只重做没有核实成的那一类。原来的任务和设置都不变。');
    expect(area.textContent).not.toContain('search-synthetic');
    expect(stub.switchTo).not.toHaveBeenCalled();
  });
  it('sends one command for a double press and keeps the switch pressed once its task started', async () => {
    const answer = deferred<NativeWebSwitchResult>();
    const stub = switching([OFFER], () => answer.promise);
    const { node, view } = mount(FAILED, { switching: stub });
    view.opened(); await flush();
    const press = node.querySelector('[data-native-web-action="switch"]')!;
    press.click(); press.click(); press.dispatchEvent({ type: 'click' });
    expect(stub.switchTo).toHaveBeenCalledTimes(1);
    expect(stub.switchTo.mock.calls[0]![0]).toMatchObject({ runRecordId: `run-${run}`, ability: 'search', digest: OFFER.digest });
    // The report drawn again while the press runs starts disabled and hears the same answer.
    const again = mount(FAILED, { switching: stub });
    again.view.opened(); await flush();
    expect(again.node.querySelector('[data-native-web-action="switch"]')!.disabled).toBe(true);
    answer.resolve({ outcome: 'started', task: { kind: 'review-run', ref: 'task-1' } }); await flush();
    for (const drawn of [node, again.node]) {
      expect(drawn.querySelector('[data-native-web-action="switch"]')!.disabled).toBe(true);
      expect(drawn.querySelector('.native-web-switch-offer .native-web-switch-status')!.textContent).toBe('已按你的决定新开任务，正在重新核实。');
    }
    expect(stub.onStarted).toHaveBeenCalledTimes(1);
    const later = mount(FAILED, { switching: stub });
    later.view.opened(); await flush();
    later.node.querySelector('[data-native-web-action="switch"]')!.click();
    expect(stub.switchTo).toHaveBeenCalledTimes(1);
  });
  it('reads the offers again after a stale answer and presses nothing for the editor', async () => {
    const stub = switching([OFFER], async () => ({ outcome: 'stale' }));
    const { node, view } = mount(FAILED, { switching: stub });
    view.opened(); await flush();
    const fresh = { ...OFFER, digest: 'e'.repeat(64) };
    stub.inspect.mockResolvedValueOnce({ offers: [fresh] });
    node.querySelector('[data-native-web-action="switch"]')!.click(); await flush();
    expect(stub.inspect).toHaveBeenCalledTimes(2);
    expect(stub.switchTo).toHaveBeenCalledTimes(1);
    expect(node.querySelector('[data-native-web-switch] > .native-web-switch-status')!.textContent).toBe('情况已有变化，没有改用。下面是现在可以选的办法。');
    const press = node.querySelector('[data-native-web-action="switch"]')!;
    expect(press.disabled).toBe(false);
    press.click(); await flush();
    expect(stub.switchTo.mock.calls[1]![0].digest).toBe(fresh.digest);
    expect(stub.switchTo.mock.calls[1]![0].clientCommandId).not.toBe(stub.switchTo.mock.calls[0]![0].clientCommandId);
  });
  it('withdraws a switch the service refuses and says nothing was sent', async () => {
    const stub = switching([OFFER, { ability: 'read', to: { source: 'this-computer' }, digest: 'f'.repeat(64) }], async () => ({ outcome: 'not-permitted' }));
    const { node, view } = mount(FAILED, { switching: stub });
    view.opened(); await flush();
    node.querySelector('[data-switch-ability="search"] [data-native-web-action="switch"]')!.click(); await flush();
    expect(node.querySelector('[data-switch-ability="search"]')).toBeNull();
    expect(node.querySelector('[data-switch-ability="read"] button')!.textContent).toBe('改由本机读取网页重新核实');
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
    expect(stub.switchTo).toHaveBeenCalledTimes(1);
  });
  it('repeats the same command after a lost answer', async () => {
    const stub = switching([OFFER], vi.fn<NativeWebSwitching['switchTo']>().mockRejectedValueOnce(new Error('lost')).mockResolvedValue({ outcome: 'started', task: { kind: 'writing', ref: 'task-2' } }));
    const { node, view } = mount(FAILED, { switching: stub });
    view.opened(); await flush();
    const press = node.querySelector('[data-native-web-action="switch"]')!;
    press.click(); await flush();
    expect(press.disabled).toBe(false);
    expect(node.querySelector('.native-web-switch-offer .native-web-switch-status')!.textContent).toBe('没有记录下你的决定，没有改用。可以再按一次。');
    press.click(); await flush();
    expect(stub.switchTo.mock.calls[1]![0].clientCommandId).toBe(stub.switchTo.mock.calls[0]![0].clientCommandId);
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
  it('refuses an address that is no web page and names an unread page as unread', () => {
    const { node } = mount(report({ read: { source: 'model-native', state: 'partly-failed' }, steps: [step({ states: { read: 'partly-failed' },
      sources: [{ url: 'file:///C:/synthetic.txt', title: '本地文件', kind: 'page' }], failures: [{ ability: 'read', code: 'url_not_accessible', address: 'https://closed.example.org/a' }, { ability: 'search', code: 'unavailable', address: null }] })] }));
    expect(node.querySelector('.source-link-refusal')!.textContent).toBe('这个地址不是网页地址，不能在浏览器中打开。');
    expect(node.querySelectorAll('.native-web-unread').map((line) => line.textContent)).toEqual(['没能读取 closed.example.org：没有读到，不算已核实。']);
    expect(node.textContent).not.toMatch(/url_not_accessible|unavailable/u);
  });
  it('leaves a step that only ran out of the list and pages a long one', () => {
    const many = Array.from({ length: 35 }, (_unused, index) => step({ unitOrdinal: index + 1, sources: [PAGE] }));
    const { node } = mount(report({ steps: [step(), ...many] }));
    expect(node.querySelectorAll('[data-native-web-step]')).toHaveLength(30);
    expect(node.querySelector('[data-native-web-step]')!.dataset['nativeWebStep']).toBe('1');
    const more = node.querySelector('[data-native-web-action="more-steps"]')!;
    expect(more.textContent).toBe('再看 5 部分（还有 5 部分）');
    more.click();
    expect(node.querySelectorAll('[data-native-web-step]')).toHaveLength(35);
    expect(node.querySelector('[data-native-web-action="more-steps"]')).toBeNull();
  });
});

describe('Google’s Search Suggestions', () => {
  const HOSTILE = '<style>body{background:url(https://tracker.example.net/p)}</style><script>window.ai7.x()</script><a href="https://www.google.com/search?q=x" onclick="steal()">合成建议</a>';
  const GROUNDED = report({ steps: [step({ searchSuggestions: { state: 'provided', html: HOSTILE } }), step({ unitOrdinal: 3, searchSuggestions: { state: 'missing' } })] });
  it('hands the markup whole to the isolated display’s owner and never puts it in the page itself', () => {
    const shown = miniDocument.createElement('div') as unknown as HTMLElement;
    const mountSuggestions = vi.fn(() => shown);
    const { node } = mount(GROUNDED, { mountSearchSuggestions: mountSuggestions });
    expect(mountSuggestions).toHaveBeenCalledTimes(1);
    expect(mountSuggestions).toHaveBeenCalledWith({ html: HOSTILE, runRecordId: `run-${run}`, stepIndex: 0, unitOrdinal: 2, claimId: null, attemptIndex: 1 });
    const holder = node.querySelector('[data-native-web-suggestions="provided"]')!;
    expect(holder.children).toEqual([shown]);
    expect(holder.parentElement!.dataset['nativeWebStep']).toBe('0');
    expect(node.textContent).not.toMatch(/<|tracker\.example\.net|合成建议|google\.com/u);
    expect(node.querySelectorAll('script, style, a, iframe')).toHaveLength(0);
  });
  const cannotShow: ReadonlyArray<readonly [string, SearchSuggestionsMount | undefined]> = [['no owner is there', undefined], ['the owner cannot show them', () => null], ['the owner fails', () => { throw new Error('refused'); }]];
  it.each(cannotShow)(
    'says the suggestions cannot be shown when %s, and says so when none was sent', (_name, mountSuggestions) => {
      const { node } = mount(GROUNDED, mountSuggestions === undefined ? {} : { mountSearchSuggestions: mountSuggestions });
      expect(node.querySelector('[data-native-web-suggestions="unavailable"]')!.textContent).toBe('这部分回答依据了 Google 搜索。Google 随回答提供了搜索建议，这个版本还不能显示它们。');
      expect(node.querySelector('[data-native-web-suggestions="missing"]')!.textContent).toBe('这部分回答依据了 Google 搜索，服务商没有随回答提供搜索建议。');
      expect(node.textContent).not.toMatch(/<|tracker\.example\.net|合成建议/u);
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
