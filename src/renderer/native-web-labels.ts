import type {
  NativeWebAbility,
  NativeWebAbilityState,
  NativeWebCharges,
  NativeWebSourceRecord,
  NativeWebStepRecord,
  NativeWebUnverifiedPart,
  RunReportNativeAbility,
  RunReportNativeWebProjection,
} from '../shared/protocol/native-web.js';
import { technicalWords } from './technical-layer.js';
import { serviceWords } from './service-wording.js';
import { checkBrowserAddress } from '../shared/browser-address.js';
import { sourceDomain, webSourceName } from './source-link.js';

/**
 * The words of a Run Report's account of the model's own web tools (ADR 0110, Issue #1771). Pure: every line is a function of
 * the record. A line says where an ability came from and what the provider reported; none of them says a fact was verified.
 * An ability the model never called, one that found nothing and one that failed each read as what they are, and a count the
 * provider did not state reads as unknown, never as zero.
 */
type NativeWebStep = RunReportNativeWebProjection['steps'][number];

export const NATIVE_WEB_HEADING = '联网搜索与读取网页';
export const NATIVE_WEB_UNVERIFIED = '未能联网核实';
export const NATIVE_WEB_RUN_UNREADABLE = '这次运行的联网记录暂时读不出来，不能确定有没有内容未能联网核实。';
export const NATIVE_WEB_RUN_READ_AGAIN = '再读一次';
export const NATIVE_WEB_MORE_STEPS = '再读后面的步骤';
/** Names a notice that stands beside a task line and no result: the Task's own last settled Run. */
export const NATIVE_WEB_TASK_RUN = '这项任务最近一次运行';
/** On a document that began as a writing result: the record is the drafting Run's, and says nothing of what was edited since. */
export const NATIVE_WEB_SOURCE_DRAFT = 'AI 写作起草这篇稿件时的联网记录（不含之后的修改）';
export const NATIVE_WEB_UNVERIFIED_NOTE = '下面这些部分没有得到联网核实，相关结论没有网页依据。';
export const NATIVE_WEB_STEPS_HEADING = '各部分的搜索与来源';
export const NATIVE_WEB_SOURCES_NOTE = '来源由模型服务商报告；网页原文只以本机留存的全文为准，见「来源与证据」。';
export const NATIVE_WEB_SUGGESTIONS_MISSING = '这部分回答依据了 Google 搜索，服务商没有随回答提供搜索建议。';
export const NATIVE_WEB_SUGGESTIONS_NOT_SHOWN = '这部分回答依据了 Google 搜索。Google 随回答提供了搜索建议，这里没有显示它们。';
/** Google's search suggestions where they stand beside the result (#1771): what is shown is said, and what is not is said as not shown. */
export const NATIVE_WEB_SUGGESTIONS = {
  lead: '这里的回答依据了 Google 搜索。下面是 Google 随回答提供的搜索建议，按下会在浏览器中打开。',
  group: 'Google 搜索建议',
  reading: '正在准备搜索建议…',
  unshown: 'Google 随回答提供了搜索建议，这里没能照原样显示，所以没有显示。',
  unreadable: '暂时读不出搜索建议。',
  openFailed: '系统浏览器没有打开这条搜索建议，可以再按一次。',
} as const;

/** 「合成建议（在浏览器中打开 www.google.com）」: what one suggestion is called to a reader who cannot see the picture. */
export function nativeSuggestionName(label: string, host: string): string {
  return `${label}（在浏览器中打开 ${host}）`;
}

const NOUN: Readonly<Record<NativeWebAbility, string>> = { search: '搜索', read: '读取网页' };
const OWN: Readonly<Record<NativeWebAbility, string>> = { search: '模型自带的搜索', read: '模型自带的读网页能力' };
const FAILED_STATES: ReadonlyArray<NativeWebAbilityState | null> = ['failed', 'partly-failed', 'unfinished', 'unavailable'];

/** Whether an ability of the model's own ended without success. Not calling it and finding nothing are neither failure nor proof. */
export function nativeAbilityFailed(ability: RunReportNativeAbility): boolean {
  return ability.source === 'model-native' && FAILED_STATES.includes(ability.state);
}

function ownStateWords(name: NativeWebAbility, state: NativeWebAbilityState | null): string {
  const own = OWN[name];
  switch (state) {
    case 'worked': return `用的是${own}，已完成。`;
    case 'no-results': return name === 'search' ? `用的是${own}，已完成，没有找到结果。` : `用的是${own}，没有读到内容。`;
    case 'not-called': return `${own}可用，模型这次没有使用，没有联网核实。`;
    case 'partly-failed': return `${own}有一部分没有成功。`;
    case 'failed': return `${own}没有成功。`;
    case 'unfinished': return `${own}没有进行完。`;
    case 'unavailable': return `这次运行没能用上${own}。`;
    default: return `用的是${own}，结果没有记录。`;
  }
}

/** 「搜索：用的是模型自带的搜索，已完成。」: one ability over the whole Run. */
export function nativeAbilityLine(name: NativeWebAbility, ability: RunReportNativeAbility): string {
  const words = ability.source === 'model-native' ? ownStateWords(name, ability.state)
    : ability.source === 'configured-backend' ? '用的是已保存的检索服务。'
    : ability.source === 'this-computer' ? '由本机打开网页。'
    : ability.source === 'setup-required' ? '还没有可用的检索服务，这次没有搜索。'
    : `这项任务不${name === 'search' ? '搜索网页' : '读取网页'}。`;
  return `${NOUN[name]}：${words}`;
}

/** 「正文第 2 部分」: the part of the work a step or an unverified entry belongs to. */
function nativePlace(part: { readonly unitOrdinal: number | null; readonly claimId: string | null }): string {
  const where = [
    part.unitOrdinal === null ? null : technicalWords(`阅读范围 ${part.unitOrdinal}`, `正文第 ${part.unitOrdinal} 部分`),
    part.claimId === null ? null : `事实核查的一条说法${technicalWords(` ${part.claimId}`)}`,
  ].filter((entry): entry is string => entry !== null);
  return where.length === 0 ? '整项任务' : where.join(' · ');
}

const UNVERIFIED_REASON: Readonly<Record<NativeWebUnverifiedPart['reason'], string>> = { failed: '没有成功', 'no-answer': '没有得到可读的回答', unfinished: '没有进行完' };

/** 「正文第 2 部分 · 搜索：已重试一次，仍没有成功」. A retry that was never made is said, not implied. */
export function nativeUnverifiedLine(part: NativeWebUnverifiedPart): string {
  return `${nativePlace(part)} · ${NOUN[part.ability]}：${part.retried ? `已重试一次，仍${UNVERIFIED_REASON[part.reason]}` : `${UNVERIFIED_REASON[part.reason]}，没有来得及重试`}`;
}

const count = (value: number | null): string => value === null ? '次数未知' : `${value} 次`;

/**
 * What the model's own tools were charged for, beside the token usage and never added to it. Only an ability the model itself
 * supplied is counted here: a search a saved service ran and a page this computer opened are accounted for elsewhere.
 */
export function nativeChargesLine(report: Pick<RunReportNativeWebProjection, 'search' | 'read' | 'charges'>): string | null {
  const names = (['search', 'read'] as const).filter((name) => report[name].source === 'model-native');
  if (names.length === 0) return null;
  const charges: NativeWebCharges = report.charges;
  const basis = charges.basis === 'provider-reported' ? '服务商报告' : charges.basis === 'counted-calls' ? '按调用计数' : '服务商没有报告';
  const parts = names.map((name) => `${NOUN[name]} ${count(name === 'search' ? charges.searches : charges.reads)}`);
  return `模型自带工具的用量（${basis}）：${parts.join(' · ')}；不计入模型的输入输出用量。`;
}

const STEP_STATE: Readonly<Record<NativeWebAbilityState, string>> = {
  worked: '已完成', 'no-results': '没有结果', 'not-called': '模型没有使用', 'partly-failed': '部分没有成功',
  failed: '没有成功', unfinished: '没有进行完', unavailable: '没能使用',
};

/** 「正文第 2 部分 · 单独搜索」: where a step belongs, so its sources stay with that part's result. */
export function nativeStepPlace(step: Pick<NativeWebStep, 'unitOrdinal' | 'claimId' | 'attemptIndex' | 'step'>): string {
  const apart = step.step === 'search' ? '单独搜索' : step.step === 'read' ? '单独读取网页' : null;
  return [nativePlace(step), apart, technicalWords(`第 ${step.attemptIndex} 次尝试`) || null].filter((part): part is string => part !== null).join(' · ');
}

/** 「搜索 没有成功（已重试）· 读取网页 已完成」: only the abilities the step offered. */
export function nativeStepStates(step: Pick<NativeWebStepRecord, 'states'> & { readonly retries?: ReadonlyArray<NativeWebAbility> }): string {
  return (['search', 'read'] as const).flatMap((name) => step.states[name] === undefined ? []
    : [`${NOUN[name]} ${STEP_STATE[step.states[name]]}${step.retries?.includes(name) === true ? '（这一步是重试）' : ''}`]).join(' · ');
}

/** A page the model's own reading could not read, by its domain: never counted as read. `null` for a failure with no page to name. */
export function nativeUnreadPageLine(failure: NativeWebStepRecord['failures'][number]): string | null {
  if (failure.ability !== 'read' || failure.address === null) return null;
  return `没能读取 ${sourceDomain(failure.address) ?? '一个网页'}：没有读到，不算已核实。`;
}

/** The one address a source may offer: a page's own, when it is an https address the browser rule admits. Anything else offers none. */
export function nativePageAddress(source: NativeWebSourceRecord): string | null {
  return source.kind === 'page' && source.url !== null && /^https:\/\//iu.test(source.url) && checkBrowserAddress(source.url).ok ? source.url : null;
}

/** A linkable page by its title, else its domain. Every other source has only the title the provider gave it. */
export function nativeSourceName(source: NativeWebSourceRecord): string {
  const title = source.title.trim();
  const address = nativePageAddress(source);
  return address === null ? (title.length > 0 ? title : '没有名称的来源') : webSourceName(title, address);
}

/** Why a source has no link, or `null` for a page that has one. */
export function nativeSourceNote(source: NativeWebSourceRecord): string | null {
  return source.kind === 'provider-redirect' ? '服务商的转接地址，不是网页原址，这里不提供链接'
    : source.kind === 'provider-feed' ? '数据来源，没有对应的网页'
    : nativePageAddress(source) === null ? '地址不是公开的网页地址，这里不提供链接' : null;
}

/** 「回答引用了这个来源 2 处」, with what cannot be placed said as such. */
export function nativeCitedLine(ranges: ReadonlyArray<{ readonly start: number; readonly end: number } | null>): string {
  const unplaced = ranges.filter((range) => range === null).length;
  const placed = ranges.flatMap((range) => range === null ? [] : [`${range.start}–${range.end}`]);
  return `回答引用了这个来源 ${ranges.length} 处${unplaced === 0 ? '' : `，其中 ${unplaced} 处在回答里的位置没有标明`}${
    placed.length === 0 ? '' : technicalWords(`（回答文字的 UTF-16 位置 ${placed.join('、')}）`)}。`;
}

/** The switch the editor may press after the model's own ability failed: never a setting, and only for a task of its own. */
export const NATIVE_WEB_SWITCH = {
  wholeTask: '按下后会新开一项任务，用同一个模型把整项任务从头重做一遍，不只是没有核实成的部分。原来的任务和设置都不变。',
  category: '按下后会新开一项审阅任务，用同一个模型把这一类从头重做一遍，其他类别不重做。原来的任务和设置都不变。',
  search: { action: '改用检索服务重新做', note: '搜索改用已保存的检索服务。' },
  read: { action: '改由本机读取网页重新做', note: '读取网页改由本机打开。' },
  setup: '还没有保存可用的检索服务密钥，现在不能改用。',
  openSettings: '设置联网检索',
  unreadable: '暂时读不到可以改用的办法。',
  running: '正在记录你的决定…',
  started: '已按你的决定新开任务。',
  stale: '情况已有变化，没有改用。下面是现在可以选的办法。',
  notPermitted: '这次运行不能这样改用，没有新开任务，也没有发送任何内容。',
  failed: '没有记录下你的决定，没有改用。可以再按一次。',
} as const;

/** What the new task would cover, refer to, send and use, as its plan states them, shown before the press. */
export function nativeSwitchPlanRows(starts: { readonly scope: string; readonly units: number; readonly reference: string; readonly send: string; readonly usage: string }): ReadonlyArray<readonly [string, string]> {
  return [['处理', `${serviceWords(starts.scope)}（共 ${starts.units} 部分）`], ['参考', serviceWords(starts.reference)], ['发送', serviceWords(starts.send)], ['用量', serviceWords(starts.usage)]];
}
