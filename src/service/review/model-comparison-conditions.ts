import type { ModelComparisonCondition, ModelComparisonItem, ModelComparisonPair, ModelComparisonVerdict } from '../../shared/protocol/model-comparison.js';
import { graphemesOf } from '../../shared/mark-anchor.js';
import { modelDisposition } from '../provider/family-dispositions.js';
import { PROVIDER_MODEL_PROFILES, type ProviderModelProfile } from '../provider/model-profile.js';

/** What both readings worked under, as facts. The words and the verdict are derived from them once, here. */
export interface ComparisonFacts {
  readonly manuscriptLabel: string;
  readonly categoryLabel: string;
  readonly passageCount: number;
  readonly omittedPassages: number;
  readonly clauses: number;
  readonly brief: boolean;
  /** Preference lines the first reading carried, and whether the same ones can still be used. */
  readonly preferences: { readonly count: number; readonly current: boolean };
  readonly materials: { readonly titles: readonly string[]; readonly current: boolean };
  readonly skills: readonly string[];
  readonly tools: { readonly first: boolean; readonly second: ToolSupport };
  readonly web: boolean;
  readonly laterStages: boolean;
  readonly effort: { readonly first: string | null; readonly second: string | null };
  readonly capacity: CapacityState;
  readonly budget: { readonly first: number | null; readonly second: number | null };
}

export type ToolSupport = 'supported' | 'unsupported' | 'to-check';
export type CapacityState = 'fits' | 'too-small' | 'to-check';

const UNRECORDED = '待核对';

/**
 * Whether this exact model is recorded as taking function tools. The route's protocol alone is no record of the model, and a model
 * without a settled record is `to-check`, never supported.
 */
export function toolSupportOf(model: ProviderModelProfile, declared: ProviderModelProfile | undefined = PROVIDER_MODEL_PROFILES[model.key]): ToolSupport {
  if (modelDisposition(model, 'functionTools') !== 'supported') return 'unsupported';
  if (declared === undefined || declared.evidence.toolCalling.kind === 'unverified') return 'to-check';
  return declared.capabilities.toolCalling === 'function' ? 'supported' : 'unsupported';
}

/** A token stands for at least one UTF-8 byte, which proves a fit. Only a text far beyond any token's reach is said not to fit. */
export function capacityOf(contextTokens: number | null, text: string, answerTokens: number | null): CapacityState {
  if (contextTokens === null) return 'to-check';
  const room = contextTokens - (answerTokens ?? 0);
  if (Buffer.byteLength(text, 'utf8') <= room) return 'fits';
  return text.length / 4 > room ? 'too-small' : 'to-check';
}

const effortWords = (effort: string | null): string => effort ?? '模型默认';
const usageWords = (limit: number | null, none: string): string => limit === null ? none : `用量至多 ${limit.toLocaleString('zh-CN')}`;

export function comparisonConditions(facts: ComparisonFacts): ModelComparisonCondition[] {
  const row = (id: ModelComparisonCondition['id'], label: string, first: string, second: string, state: ModelComparisonCondition['state']): ModelComparisonCondition => ({ id, label, first, second, state });
  const same = (id: ModelComparisonCondition['id'], label: string, words: string): ModelComparisonCondition => row(id, label, words, words, 'same');
  const { preferences, materials, tools } = facts;
  const basis = `${facts.clauses} 条审阅依据${facts.brief ? '，本书编辑简报' : ''}`;
  const rules = `${basis}${preferences.count === 0 ? '' : `，${preferences.count} 条编辑偏好`}`;
  const named = materials.titles.map((title) => `《${title}》`).join('、');
  return [
    same('manuscript', '稿次', facts.manuscriptLabel),
    row('range', '读的范围', '连同前后各段一起读', `只读这 ${facts.passageCount} 段${facts.omittedPassages === 0 ? '' : `，另有 ${facts.omittedPassages} 段相关文字没有带上`}`, 'stated'),
    same('request', '审阅要求', `「${facts.categoryLabel}」原来的要求`),
    preferences.current ? same('rules', '参考规则', rules) : row('rules', '参考规则', rules, `${basis}；编辑偏好后来有改动，这次没有带上`, 'different'),
    materials.titles.length === 0 ? same('evidence', '参考资料', '没有另附资料')
      : materials.current ? same('evidence', '参考资料', named) : row('evidence', '参考资料', named, '资料后来有改动或读不到，这次没有带上', 'different'),
    facts.skills.length === 0 ? same('skills', '技能', '没有用技能') : row('skills', '技能', facts.skills.map((name) => `「${name}」`).join('、'), '没有带上', 'different'),
    !tools.first ? same('tools', '查阅工具', '没有用工具')
      : row('tools', '查阅工具', '可以查规范、词表、本书分析资料和这几段之内的文字', tools.second === 'supported' ? '可以查规范、词表、本书分析资料和这几段之内的文字' : tools.second === 'to-check' ? `${UNRECORDED}：没有这个模型能用工具的可靠记录` : '这个模型不支持，不能查',
        tools.second === 'supported' ? 'same' : tools.second === 'to-check' ? 'to-check' : 'different'),
    facts.web ? row('web', '联网核查', '可以联网查找', '不联网', 'different') : same('web', '联网核查', '不联网'),
    facts.laterStages ? row('stages', '后续核对', '读完各处后还有一次前后核对', '只读这几处，没有这一步', 'different') : same('stages', '后续核对', '没有'),
    row('effort', '思考强度', effortWords(facts.effort.first), effortWords(facts.effort.second), facts.effort.first === facts.effort.second ? 'same' : 'different'),
    row('capacity', '一次能读的长度', '装得下', facts.capacity === 'fits' ? '装得下' : facts.capacity === 'too-small' ? '装不下这几段' : UNRECORDED,
      facts.capacity === 'fits' ? 'same' : facts.capacity === 'too-small' ? 'different' : 'to-check'),
    row('budget', '用量上限', usageWords(facts.budget.first, '没有另设上限'), usageWords(facts.budget.second, '未知'), 'stated'),
  ];
}

export function comparisonVerdict(conditions: readonly ModelComparisonCondition[]): ModelComparisonVerdict {
  return conditions.some((entry) => entry.state === 'different') ? 'not-comparable' : conditions.some((entry) => entry.state === 'to-check') ? 'to-check' : 'same-conditions';
}

type Placed = Pick<ModelComparisonItem, 'itemId' | 'blockId' | 'fromGrapheme' | 'toGrapheme' | 'quote' | 'replacement' | 'severityLabel' | 'note'>;
const overlaps = (a: Placed, b: Placed): boolean => a.blockId === b.blockId && a.fromGrapheme < b.toGrapheme && b.fromGrapheme < a.toGrapheme;

/** The words a proposal leaves of both quotations' joint range, so that a wider or narrower quotation of one change reads the same. */
function wordingOver(item: Placed, other: Placed): string | null {
  if (item.replacement === null) return null;
  const before = other.fromGrapheme < item.fromGrapheme ? graphemesOf(other.quote).slice(0, item.fromGrapheme - other.fromGrapheme).join('') : '';
  const after = other.toGrapheme > item.toGrapheme ? graphemesOf(other.quote).slice(item.toGrapheme - other.fromGrapheme).join('') : '';
  return `${before}${item.replacement}${after}`;
}

/** Pairs what both readings say of the same words; each item joins one pair at most, the closest quotation first. */
export function comparePairs(first: readonly Placed[], second: readonly Placed[]): { pairs: ModelComparisonPair[]; onlyFirst: string[]; onlySecond: string[] } {
  const distance = (a: Placed, b: Placed): number => Math.abs(a.fromGrapheme - b.fromGrapheme) + Math.abs(a.toGrapheme - b.toGrapheme);
  const candidates = first.flatMap((a) => second.filter((b) => overlaps(a, b)).map((b) => ({ a, b }))).sort((x, y) => distance(x.a, x.b) - distance(y.a, y.b));
  const taken = new Set<string>(), pairs: ModelComparisonPair[] = [];
  for (const { a, b } of candidates) {
    if (taken.has(`1/${a.itemId}`) || taken.has(`2/${b.itemId}`)) continue;
    taken.add(`1/${a.itemId}`); taken.add(`2/${b.itemId}`);
    pairs.push({ firstItemId: a.itemId, secondItemId: b.itemId, sameWording: wordingOver(a, b) === wordingOver(b, a), sameSeverity: a.severityLabel === b.severityLabel, sameReason: a.note === b.note });
  }
  return { pairs, onlyFirst: first.filter((a) => !taken.has(`1/${a.itemId}`)).map((a) => a.itemId), onlySecond: second.filter((b) => !taken.has(`2/${b.itemId}`)).map((b) => b.itemId) };
}

const FAILURES: Readonly<Record<string, string>> = {
  INVALID_CREDENTIAL: '模型服务拒绝了密钥，请在「设置 › 模型服务」重新填写。', QUOTA_EXCEEDED: '这个模型服务账户的限额或余额不足。', RATE_LIMIT: '模型服务暂时限制了请求次数，请过一会儿再试。',
  MODEL_REASONING_EFFORT_REJECTED: '这个模型没有接受所选的思考强度，请换一个强度。', CONTEXT_WINDOW_EXCEEDED: '这几段和审阅要求超出了这个模型一次能读的长度。', PROVIDER_ERROR: '模型服务出错了。',
  PROVIDER_REFUSAL: '模型没有接受这次的内容。', MAX_TOKENS: '回答没有写完就到了长度上限。', TRANSPORT_FAILED: '连不上模型服务，请检查网络。', MODEL_SERVICE_UNREACHABLE: '连不上模型服务，请检查网络或代理。',
  AI7_PROXY_UNREACHABLE: '连不上网络代理，请检查代理设置。', INVALID_RESPONSE: '模型服务的答复无法识别。', AI7_EGRESS_REFUSED: '后续内容超出了这次允许的范围或用量，没有继续发送。', MODEL_COMPARISON_ANSWER_EMPTY: '模型没有给出回答。',
};
/** Why a trial that was answered with a refusal or a failure ended, in the editor's words; a code nobody worded says so. */
export const comparisonFailureReason = (code: string | null): string => FAILURES[code ?? ''] ?? '模型服务没有说明原因。';

/**
 * The text that puts `item`'s change in place of the card's own quotation, or `null` when the two do not cover one another and no
 * text for the card's words follows from the item.
 */
export function replacementForCard(card: { blockId: string; fromGrapheme: number; toGrapheme: number; quote: string }, item: Placed): string | null {
  if (item.replacement === null || item.blockId !== card.blockId) return null;
  if (item.fromGrapheme >= card.fromGrapheme && item.toGrapheme <= card.toGrapheme) {
    const words = graphemesOf(card.quote), at = item.fromGrapheme - card.fromGrapheme;
    return [...words.slice(0, at), item.replacement, ...words.slice(at + item.toGrapheme - item.fromGrapheme)].join('');
  }
  if (item.fromGrapheme > card.fromGrapheme || item.toGrapheme < card.toGrapheme) return null;
  // A wider quotation serves only when its proposal keeps the words around the card's exactly as they stand.
  const quote = graphemesOf(item.quote), before = quote.slice(0, card.fromGrapheme - item.fromGrapheme).join(''), after = quote.slice(card.toGrapheme - item.fromGrapheme).join('');
  const { replacement } = item;
  return replacement.length >= before.length + after.length && replacement.startsWith(before) && replacement.endsWith(after)
    ? replacement.slice(before.length, replacement.length - after.length) : null;
}

/** What the editor still has to do by hand after this one reading. */
export function comparisonManualSteps(input: { first: readonly Placed[]; second: readonly Placed[]; pairs: readonly ModelComparisonPair[]; onlyFirst: readonly string[];
  onlySecond: readonly string[]; unplaced: number; noWebCheck: boolean }): string[] {
  const without = input.second.filter((item) => item.replacement === null).length;
  const differing = input.pairs.filter((pair) => !pair.sameWording).length;
  return [
    ...(differing === 0 ? [] : [`两次改法不同的有 ${differing} 处，需要你来定。`]),
    ...(input.onlyFirst.length + input.onlySecond.length === 0 ? [] : [`只有一次提到的有 ${input.onlyFirst.length + input.onlySecond.length} 处，需要你对照原文核对。`]),
    ...(without === 0 ? [] : [`这次有 ${without} 条只说了问题，没有给出改法。`]),
    ...(input.unplaced === 0 ? [] : [`这次有 ${input.unplaced} 条引的文字在这几段里找不到，没有列出。`]),
    ...(input.noWebCheck ? ['这次没有联网，涉及事实的说法需要另行核实。'] : []),
  ];
}
