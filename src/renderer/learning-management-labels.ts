import {
  LEARNING_MEMORY_REFUSALS,
  type BackgroundLearningMemoryState,
  type BackgroundLearningMemoryVersion,
  type LearningCurationBudget,
  type LearningMemoryProvenance,
  type LearningMemoryRefusalCode,
  type LearningMemorySource,
  type LearningMemorySourceUnavailable,
  type LearningPassStatus,
  type LearningQueueProjection,
} from '../shared/protocol/learning.js';
import { CONFIGURED_PROVIDER_LABELS, CONFIGURED_RUNTIME_MODEL_LABELS } from '../shared/provider-configuration.generated.js';
import { modelLabelWords, technicalWords } from './technical-layer.js';

/**
 * 质量与学习 › 自动学习's words (Issue #1768 S4, ADR 0109): the grant and its one renewal, the queue, and the rules background
 * learning formed. Pure, so the unit suite pins every sentence. An automatic rule is always called AI 归纳, never the editor's
 * own decision, and 删除 always says that its history stays.
 */

export const LEARNING_MANAGEMENT_HEADING = '自动学习';
export const AUTOMATIC_RULES_HEADING = 'AI 归纳的审阅偏好';
export const AUTOMATIC_RULES_NOTE =
  '自动学习归纳出的审阅偏好列在这里。证据足够的会自动启用，不逐条问你；你可以随时查看、修改、停用、冻结或删除。你动过的，自动学习不会再改写。';

/**
 * The limits a grant starts from until the editor sets others: the ones 空闲时整理 has always offered. This is their one owner;
 * the earlier candidate-only form reads them from here too.
 */
export const DEFAULT_LEARNING_BUDGET: LearningCurationBudget = { maxPasses: 3, totalTokens: 60_000, perPassTokens: 20_000 };

/**
 * The limits the terms open with. A grant being continued keeps exactly its own; otherwise the defaults, lowered member by
 * member to an earlier candidate-only choice that was smaller. A larger earlier choice is never carried into automatic learning.
 */
export function startingLearningBudget(grant: LearningCurationBudget | null, prior: LearningCurationBudget | null):
  { readonly budget: LearningCurationBudget; readonly from: 'grant' | 'prior' | 'default' } {
  if (grant !== null) return { budget: grant, from: 'grant' };
  const base = DEFAULT_LEARNING_BUDGET;
  if (prior === null) return { budget: base, from: 'default' };
  const budget = { maxPasses: Math.min(prior.maxPasses, base.maxPasses), totalTokens: Math.min(prior.totalTokens, base.totalTokens),
    perPassTokens: Math.min(prior.perPassTokens, base.perPassTokens) };
  return { budget, from: budget.maxPasses < base.maxPasses || budget.totalTokens < base.totalTokens || budget.perPassTokens < base.perPassTokens ? 'prior' : 'default' };
}

/** What the three fields hold, as a budget; `null` while any of them is not a positive whole number. The service judges the rest. */
export function readLearningBudget(draft: { readonly maxPasses: string; readonly totalTokens: string; readonly perPassTokens: string }): LearningCurationBudget | null {
  const whole = (text: string): number | null => /^[1-9]\d{0,15}$/u.test(text.trim()) && Number.isSafeInteger(Number(text.trim())) ? Number(text.trim()) : null;
  const maxPasses = whole(draft.maxPasses), totalTokens = whole(draft.totalTokens), perPassTokens = whole(draft.perPassTokens);
  return maxPasses === null || totalTokens === null || perPassTokens === null ? null : { maxPasses, totalTokens, perPassTokens };
}

const count = (value: number): string => value.toLocaleString('zh-CN');

type QueueFace = Pick<LearningQueueProjection, 'state' | 'blockedBy'>;
/** `priorConsent`: an earlier candidate-only 空闲时整理 consent still stands on the learning record. */
type QueueStanding = QueueFace & { readonly priorConsent?: boolean };
type Tone = 'good' | 'attention' | 'blocked' | 'progress' | 'neutral';

export function learningQueueTerm(queue: QueueFace): { readonly label: string; readonly tone: Tone } {
  switch (queue.state) {
    case 'disabled': return { label: '学习已关闭', tone: 'neutral' };
    case 'awaiting-authorization': return { label: '尚未开启', tone: 'attention' };
    case 'running': return { label: '正在整理', tone: 'progress' };
    case 'blocked': return { label: '已暂停', tone: 'attention' };
    case 'waiting': return { label: '已开启', tone: 'good' };
  }
}

/** What happens now. An earlier candidate-only consent may still send content, so it is never worded as local-only. */
export function learningQueueSentence(queue: QueueStanding): string {
  switch (queue.state) {
    case 'disabled': return '本机学习已关闭：AI7 不收集、不整理，也不使用学到的审阅偏好。';
    case 'awaiting-authorization': return queue.priorConsent === true
      ? '自动学习还没有开启，不会自动启用任何审阅偏好。你以前同意过「空闲时整理」：在那个范围内，学习内容仍可能发送给模型整理，但只给出待你确认的审阅偏好。'
      : '自动学习还没有开启：现在不会发送学习内容，也不会自动启用任何审阅偏好。';
    case 'running': return '自动学习已开启，正在整理学习内容。';
    case 'waiting': return '自动学习已开启，AI7 会在空闲时整理。';
    case 'blocked': return queue.blockedBy === 'budget'
      ? '这次开启的上限已经用到，自动学习已暂停，不会自动续上；还没整理的内容留在本机，不会丢失。'
      : '当前的模型服务设置下暂时不能整理；还没整理的内容留在本机，不会丢失。';
  }
}

/** Why the renewal is asked once (ADR 0109 §3): an earlier grant covered candidates only and never becomes automatic by itself. */
export const LEARNING_RENEWAL_NOTE =
  '自动学习会直接启用证据足够的审阅偏好，不再逐条问你，所以需要你开启一次。以前同意过的「空闲时整理」只给出待你确认的偏好，不会因此变成自动启用。';
export const LEARNING_OFFER_UNAVAILABLE = '自动学习需要的模型还不能用：请先到「设置」里检查模型服务。在此之前，学习内容只留在本机。';
/** Said with the terms while 本机学习 is off: the one action turns that switch on too. */
export const LEARNING_ENABLES_SWITCH_NOTE = '「本机学习」现在是关闭的；开启自动学习会把它一并打开。';
export const LEARNING_OFF_SWITCH_NOTE = '要完全停止收集和使用，请关闭下面的「本机学习」。';
export const LEARNING_ACTIONS = { authorize: '开启自动学习', resume: '继续自动学习', pause: '暂停自动学习', refresh: '重新读取' } as const;

/** All three limits of the grant about to be given, said before the action; the unit's own name is the developer layer's. */
export function learningBudgetSentence(budget: LearningCurationBudget, unit = ''): string {
  return `这次开启的上限：最多整理 ${count(budget.maxPasses)} 次，总用量不超过 ${count(budget.totalTokens)}${unit}，每次整理不超过 ${count(budget.perPassTokens)}${unit}。到了上限会暂停并在这里提示，由你决定是否继续，不会自动续上。`;
}
export const LEARNING_BUDGET_LABELS = {
  adjust: '调整上限',
  maxPasses: '最多整理次数',
  totalTokens: '总用量上限',
  perPassTokens: '每次整理的用量上限',
  bounds: '次数最多 100，总用量最多 10,000,000；每次的上限不能超过总用量。',
  incomplete: '三个上限都要填写大于 0 的整数。',
  refused: '这些上限不能用：次数最多 100，总用量最多 10,000,000，每次的上限不能超过总用量。请调整后再开启。',
  fromGrant: '已填入这次开启时你确认的上限，可以调整。',
  fromPrior: '已按你以前为「空闲时整理」选的较小上限填写，可以调整。',
} as const;
/** Said with the terms when an earlier candidate-only consent stands: the grant replaces it, and pausing does not bring it back. */
export const LEARNING_REPLACES_PRIOR_NOTE = '开启后，自动学习会取代以前的「空闲时整理」范围；之后暂停自动学习，也不会自动回到它。';

export const LEARNING_QUEUE_STATUS = {
  authorizing: '正在开启自动学习…',
  authorized: '自动学习已开启。',
  pausing: '正在暂停自动学习…',
  paused: '自动学习已暂停：之后不再发送学习内容，学到的审阅偏好暂不使用。已经发出的整理不受影响。',
  changed: '学习设置刚刚有变化，已重新读取；请再确认一次。',
  failed: '没有完成这次操作，请重新查看。',
  unavailable: '无法读取自动学习的状态。',
} as const;

/** What waits, in the editor's words; a count of zero says nothing. An unknown send is never taken again by itself. */
export function learningQueueFacts(queue: Pick<LearningQueueProjection, 'state' | 'queued' | 'incomplete' | 'held' | 'outcomeUnknown'>): string[] {
  const lines: string[] = [];
  if (queue.queued > 0) lines.push(queue.state === 'awaiting-authorization' || queue.state === 'disabled'
    ? `已在本机收集 ${count(queue.queued)} 条，尚未整理。` : `等待整理：${count(queue.queued)} 条。`);
  if (queue.incomplete > 0) lines.push(`讨论还没结束：${count(queue.incomplete)} 条，等你作出最后决定后再整理。`);
  if (queue.held > 0) lines.push(`暂缓：${count(queue.held)} 条。`);
  // Unknown is unknown: the content may have left this machine, and nothing here says it did not or that it was cancelled.
  if (queue.outcomeUnknown > 0) lines.push(`发送结果不确定：${count(queue.outcomeUnknown)} 条。内容可能已经发出；AI7 不会自动重发。`);
  return lines;
}

/** When the waiting queue may next be taken; a time already past only says that it waits for an idle moment. */
export function learningNextLine(at: string, now: number, label: (iso: string) => string): string {
  return Date.parse(at) > now ? `下一次整理最早在 ${label(at)}。` : '下一次整理会在 AI7 空闲时开始。';
}

export function learningUsageSentence(grant: NonNullable<LearningQueueProjection['grant']>): string {
  return `这次开启后已整理 ${count(grant.passesUsed)} / ${count(grant.budget.maxPasses)} 次，已预留用量 ${count(grant.reservedTokens)} / ${count(grant.budget.totalTokens)}。`;
}

const PASS_OUTCOMES: Readonly<Record<LearningPassStatus['outcome'], string>> = {
  running: '正在整理',
  completed: '已完成',
  refused: '收到了回答，但没有采用其中任何结果',
  'not-sent': '没有发出',
  unknown: '发送结果不确定，内容可能已经发出',
};
/**
 * One background pass in facts: when, what became of it, how much it held, and what was set aside for it against what the model
 * service reported. Unreported use is said as unreported, never as nothing; an unknown outcome is never offered again from here.
 */
export function learningPassLine(pass: LearningPassStatus, time: (iso: string) => string): string {
  const after = pass.automaticRetry ? '，之后的整理会再处理这些内容' : pass.outcome === 'unknown' ? '；AI7 不会自动重发' : '';
  return `${time(pass.startedAt)} · ${PASS_OUTCOMES[pass.outcome]}${after} · ${count(pass.events)} 条内容 · 预留用量 ${count(pass.reservedTokens)}${pass.outcome === 'unknown' ? '（仍计入上限）' : ''}，${
    pass.usedTokens === null ? '实际用量未报告' : `实际用量 ${count(pass.usedTokens)}`}`;
}

export const MEMORY_STATE_FILTERS: ReadonlyArray<readonly [BackgroundLearningMemoryState | '', string]> = [
  ['', '全部'], ['active', '已启用'], ['held', '暂缓'], ['conflict', '有冲突'], ['inactive', '已停用'], ['frozen', '已冻结'], ['retired', '已删除'],
];
export function memoryStateTerm(state: BackgroundLearningMemoryState): { readonly label: string; readonly tone: Tone } {
  switch (state) {
    case 'active': return { label: '已启用', tone: 'good' };
    case 'held': return { label: '暂缓，证据还不够', tone: 'neutral' };
    case 'conflict': return { label: '有冲突，已暂停', tone: 'attention' };
    case 'inactive': return { label: '已停用', tone: 'neutral' };
    case 'frozen': return { label: '已冻结', tone: 'neutral' };
    case 'retired': return { label: '已删除', tone: 'blocked' };
  }
}

/** Who made this version: background learning by itself, or the editor here. Automatic is never shown as the editor's approval. */
export function memoryOriginLabel(memory: Pick<BackgroundLearningMemoryVersion, 'origin' | 'state'>): string {
  if (memory.origin === 'editor') return '你改动过';
  return memory.state === 'active' ? 'AI 归纳 · 自动启用' : 'AI 归纳';
}

export function memoryBasisLine(memory: Pick<BackgroundLearningMemoryVersion, 'basis' | 'scope'>): string {
  const { basis } = memory;
  switch (basis.kind) {
    case 'explicit-instruction':
      return basis.intent?.kind === 'button' ? '依据：你在审阅卡片上选了「记为长期偏好」。'
        : basis.intent?.kind === 'supervision' ? '依据：你给出的学习指令。' : '依据：你明确提出的长期要求。';
    case 'behaviour':
      return `依据：${count(basis.independentEvents)} 次相互独立的编辑决定${memory.scope.kind === 'house' ? `，来自 ${count(basis.eligibleBooks)} 本书` : ''}。`;
    case 'editor-action': return '依据：你在这里的改动。';
    // The service's own sentence for a rule it holds back, disputes or withdrew.
    default: return `说明：${basis.reason}`;
  }
}

/**
 * What one version rests on as it stands today: every recorded source, those that still count, and what they come to once
 * sources that share one decision count once.
 */
export function memoryProvenanceLine(provenance: Pick<LearningMemoryProvenance, 'observations' | 'counted' | 'independent'>): string {
  if (provenance.observations === 0) return '现在核对：这一版没有记录来源。';
  const { supporting, opposing, books } = provenance.independent;
  return `现在核对：记录了 ${count(provenance.observations)} 条来源，仍然算数的有 ${count(provenance.counted)} 条；同一个决定带来的几条只算一项，合计 ${count(supporting)} 项支持、${
    count(opposing)} 项反对，来自 ${count(books)} 本书。`;
}

/** Whether the latest review really carried this rule, apart from whether it is enabled now. */
export function memoryLastReviewLine(review: NonNullable<LearningMemoryProvenance['lastReview']>, time: (iso: string) => string): string {
  return `最近一次审阅（《${review.title}》，${time(review.startedAt)}）${review.carried ? '带入了这条审阅偏好。' : '没有带入这条审阅偏好。'}`;
}

/** The grant keeps the exact recipients it was given for; the editor reads the service and the model by their names. */
export function learningDisclosureWords(disclosure: string): string {
  return technicalWords(disclosure, disclosure.replace(/([a-z][a-z0-9-]*) · ([\w.:/-]+)/gu, (sentence, route: string, model: string) => {
    const channel = (CONFIGURED_PROVIDER_LABELS as Readonly<Record<string, string>>)[route], label = (CONFIGURED_RUNTIME_MODEL_LABELS as Readonly<Record<string, string>>)[`${route}/${model}`];
    return channel === undefined ? sentence : `${channel}的 ${label ?? modelLabelWords({ modelId: model, modelLabel: model })}`;
  }));
}

const SOURCE_ORIGINS: Readonly<Record<LearningMemorySource['origin'], string>> = {
  feedback: '审阅卡片上的反馈', decision: '对修改建议的处理', manual: '直接修改稿件', word: 'Word 文件修订', supervision: '学习指令',
};
const SOURCE_DECISIONS = { accepted: '接受', 'accepted-with-edit': '修改后接受', rejected: '拒绝', ignored: '忽略' } as const;
const SOURCE_EXPLICIT = { button: '你选了「记为长期偏好」', 'editor-words': '你明确说过要长期这样做', supervision: '来自你的学习指令' } as const;
/** Why a recorded source counts for nothing now, in the editor's words. */
const SOURCE_UNAVAILABLE: Readonly<Record<LearningMemorySourceUnavailable, string>> = {
  'learning-off': '本机学习已关闭',
  excluded: '这本书或这条内容已被排除在学习之外',
  deferred: '这条内容还在等你决定是否用于学习',
  withdrawn: '来源已撤回',
  superseded: '来源后来有了新的决定，这一版读到的已经过时',
  held: '来源还没有定下来',
  'outcome-unknown': '整理它的那次发送结果不确定',
  'book-only': '只能用于它所在的那本书，不能支持本社范围的审阅偏好',
  'memory-prompted': '这是这条审阅偏好自己带来的接受，不能反过来当作依据',
  'no-reason': '没有说明原因，不代表你的偏好',
  'author-return': '这是作者返稿里的修改，不代表你的偏好',
  unproven: '现在无法核实',
};
/** One recorded source in facts only: its side, where it came from, and either why it counts or why it does not. */
export function memorySourceLine(source: LearningMemorySource, time: (iso: string) => string): string {
  const head = `${source.weight === 'opposing' ? '反对' : '支持'} · ${SOURCE_ORIGINS[source.origin]}`;
  if (source.standing === 'unavailable') return [head, ...(source.book === undefined ? [] : [`《${source.book.title}》`]), ...(source.recordedAt === undefined ? [] : [time(source.recordedAt)]),
    `现在不算数：${SOURCE_UNAVAILABLE[source.reason]}`].join(' · ');
  return [head, ...(source.book === null ? [] : [`《${source.book.title}》`]), ...(source.decision === null ? [] : [SOURCE_DECISIONS[source.decision]]),
    ...(source.explicit === null ? [] : [SOURCE_EXPLICIT[source.explicit]]), `第 ${count(source.independentGroup)} 项`,
    source.eligibility === 'house' ? '可用于本社' : '只用于这本书', time(source.recordedAt)].join(' · ');
}
export const SOURCE_LABELS = {
  summary: '查看来源',
  groups: '编号相同的几条来自同一个决定，只算一项。',
  none: '没有可以列出的来源。',
  more: '更多来源',
  open: '在「学习回溯」中查看',
  stop: '不再用这条内容学习',
  stopEffect: '停止后，AI7 不再用这条内容学习，依靠它的审阅偏好会按剩下的来源重新核对。这条内容本身和已有的记录不会被删除。',
  stopConfirm: '确认停止',
  stopped: '已停止使用这条内容。下面是重新核对后的审阅偏好。',
  unavailable: '无法读取更多来源。',
  moved: '这条审阅偏好的来源刚刚有变化，已重新读取。',
} as const;

export type MemoryAction = 'edit' | 'deactivate' | 'freeze' | 'retire' | 'restore';
/** The transitions the service takes (a deleted rule can only be restored), in the order the row offers them. */
export function memoryActions(state: BackgroundLearningMemoryState): readonly MemoryAction[] {
  switch (state) {
    case 'active': return ['edit', 'deactivate', 'freeze', 'retire'];
    case 'held': case 'conflict': return ['edit', 'deactivate', 'freeze', 'retire'];
    case 'inactive': return ['restore', 'edit', 'freeze', 'retire'];
    case 'frozen': return ['restore', 'edit', 'retire'];
    case 'retired': return ['restore'];
  }
}
export function memoryActionLabel(action: MemoryAction, state: BackgroundLearningMemoryState): string {
  if (action === 'edit') return state === 'active' ? '修改' : '修改并启用';
  return { deactivate: '停用', freeze: '冻结', retire: '删除…', restore: '恢复启用' }[action];
}
/** What each action does, before it is taken. */
export const MEMORY_ACTION_EFFECTS: Readonly<Record<MemoryAction, string>> = {
  edit: '保存后，这条审阅偏好按你改的内容启用，并记为你改动过；自动学习不会再改写它。',
  deactivate: '停用后，新的任务不再使用这条审阅偏好，自动学习也不会再改动它；之后可以恢复。',
  freeze: '冻结后，新的任务不再使用这条审阅偏好，以后的学习也不会重新启用它；之后可以由你恢复。',
  retire: '删除后，这条审阅偏好不再使用，也不会被自动学习重新启用。它的历史记录仍然保留，可在「已删除」里查看和恢复。',
  restore: '恢复后，这条审阅偏好重新用于新的任务，并记为由你启用。',
};
export const MEMORY_ACTION_DONE: Readonly<Record<MemoryAction, string>> = {
  edit: '已保存并启用：这条审阅偏好现在按你改的内容使用。',
  deactivate: '已停用：新的任务不再使用它，可以随时恢复。',
  freeze: '已冻结：新的任务不再使用它，以后的学习也不会重新启用它。',
  retire: '已删除：不再使用；历史记录仍然保留，可在「已删除」里恢复。',
  restore: '已恢复：新的任务会重新使用它。',
};
export const MEMORY_STATUS = {
  loading: '正在读取…',
  unavailable: '无法读取 AI 归纳的审阅偏好。',
  failed: '没有完成这次操作，已重新读取。',
  historyUnavailable: '无法读取这条审阅偏好的历史。',
  empty: '还没有 AI 归纳的审阅偏好。自动学习开启并积累到足够的证据后，会列在这里。',
  noneMatch: '没有这一类的审阅偏好。',
} as const;
/** The service's own sentence for a refusal it names; `null` for any other failure, which keeps its own words. */
export function memoryRefusalSentence(code: string | null): string | null {
  return code !== null && Object.hasOwn(LEARNING_MEMORY_REFUSALS, code) ? LEARNING_MEMORY_REFUSALS[code as LearningMemoryRefusalCode] : null;
}
export const MEMORY_EDIT_LABELS = { rule: '审阅偏好的内容', conditions: '适用条件（每行一条，可不填）', exceptions: '例外（每行一条，可不填）', save: '保存并启用', cancel: '取消' } as const;

export const EXCLUSION_LABELS = {
  summary: '不参与学习的图书',
  none: '没有被排除的图书。',
  restore: '恢复这本书的学习',
  choose: '选择一本书',
  exclude: '不再从这本书学习',
  effect: '排除后，AI7 不再用这本书的内容学习；只靠它得出的审阅偏好会重新评估，证据不够的停止使用。',
  excluded: '已排除这本书，相关的审阅偏好已重新评估。',
  restored: '已恢复这本书的学习。',
  more: '更多被排除的图书…',
  first: '回到最前',
  materials: '另有被单独排除的学习内容，它们同样不参与学习。',
  unavailable: '无法读取不参与学习的图书。',
} as const;
