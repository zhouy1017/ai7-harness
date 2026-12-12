import type {
  BackgroundLearningMemoryState,
  BackgroundLearningMemoryVersion,
  LearningCurationBudget,
  LearningQueueProjection,
} from '../shared/protocol/learning.js';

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
 * What one renewal grants when the editor has set no other limit: the most passes one grant may hold, each within the per-pass
 * size the organizing already uses. The limit is said in the terms, and a spent grant pauses until the editor continues it.
 */
export const DEFAULT_LEARNING_BUDGET: LearningCurationBudget = { maxPasses: 100, totalTokens: 2_000_000, perPassTokens: 20_000 };

type QueueFace = Pick<LearningQueueProjection, 'state' | 'blockedBy'>;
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

export function learningQueueSentence(queue: QueueFace): string {
  switch (queue.state) {
    case 'disabled': return '本机学习已关闭：AI7 不收集、不整理，也不使用学到的审阅偏好。';
    case 'awaiting-authorization': return '自动学习还没有开启：新的学习内容只留在本机，不会发送，也不会自动启用任何审阅偏好。';
    case 'running': return '自动学习已开启，正在整理学习内容。';
    case 'waiting': return '自动学习已开启，AI7 会在空闲时整理。';
    case 'blocked': return queue.blockedBy === 'budget'
      ? '这次开启的用量已经用完，自动学习已暂停；还没整理的内容留在本机，不会丢失。'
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

export function learningBudgetSentence(budget: LearningCurationBudget): string {
  return `这次开启最多整理 ${budget.maxPasses} 次；用完后会暂停并在这里提示，由你决定是否继续。`;
}

export const LEARNING_QUEUE_STATUS = {
  authorizing: '正在开启自动学习…',
  authorized: '自动学习已开启。',
  pausing: '正在暂停自动学习…',
  paused: '自动学习已暂停：学习内容仍只留在本机，学到的审阅偏好暂不使用。',
  changed: '学习设置刚刚有变化，已重新读取；请再确认一次。',
  failed: '没有完成这次操作，请重新查看。',
  unavailable: '无法读取自动学习的状态。',
} as const;

const count = (value: number): string => value.toLocaleString('zh-CN');

/** What waits, in the editor's words; a count of zero says nothing. An unknown send is never taken again by itself. */
export function learningQueueFacts(queue: Pick<LearningQueueProjection, 'state' | 'queued' | 'incomplete' | 'held' | 'outcomeUnknown'>): string[] {
  const lines: string[] = [];
  if (queue.queued > 0) lines.push(queue.state === 'awaiting-authorization' || queue.state === 'disabled'
    ? `已在本机收集 ${count(queue.queued)} 条，尚未整理。` : `等待整理：${count(queue.queued)} 条。`);
  if (queue.incomplete > 0) lines.push(`讨论还没结束：${count(queue.incomplete)} 条，等你作出最后决定后再整理。`);
  if (queue.held > 0) lines.push(`暂缓：${count(queue.held)} 条。`);
  if (queue.outcomeUnknown > 0) lines.push(`发送结果不确定：${count(queue.outcomeUnknown)} 条。AI7 不会自动重发。`);
  return lines;
}

/** When the waiting queue may next be taken; a time already past only says that it waits for an idle moment. */
export function learningNextLine(at: string, now: number, label: (iso: string) => string): string {
  return Date.parse(at) > now ? `下一次整理最早在 ${label(at)}。` : '下一次整理会在 AI7 空闲时开始。';
}

export function learningUsageSentence(grant: NonNullable<LearningQueueProjection['grant']>): string {
  return `这次开启后已整理 ${count(grant.passesUsed)} / ${count(grant.budget.maxPasses)} 次，已预留用量 ${count(grant.reservedTokens)} / ${count(grant.budget.totalTokens)}。`;
}

const PASS_STATES: Readonly<Record<string, string>> = {
  completed: '已完成', 'completed-with-gaps': '已完成，有未完成的部分', failed: '没有完成', interrupted: '已中断',
  cancelled: '已取消', cancelling: '已取消', authorized: '进行中', admitted: '进行中', executing: '进行中', 'blocked-before-dispatch': '没有开始',
};
export function learningPassLine(pass: LearningQueueProjection['recentPasses'][number]): string {
  return `${PASS_STATES[pass.state] ?? '状态待确认'}${pass.tokensUsed === null ? '' : ` · 用量 ${count(pass.tokensUsed)}`}`;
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

export function memoryEvidenceLine(memory: Pick<BackgroundLearningMemoryVersion, 'evidence'>): string {
  const opposing = memory.evidence.filter((entry) => entry.weight === 'opposing').length;
  return `支持 ${count(memory.evidence.length - opposing)} 条 · 反对 ${count(opposing)} 条`;
}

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
  stale: '这条审阅偏好刚刚有变化，已重新读取；请确认后再操作。',
  editRefused: '没有保存。请确认内容是概括性的句子，不含网址、连续六位以上的数字或 @ < > 等符号，然后再试一次。',
  editUnfit: '没有保存：内容里不能照搬稿件里的文字或出现人名；也可能是它的来源已不再用于学习。',
  restoreUnfit: '不能恢复：这条审阅偏好的来源已不再用于学习，或内容里带有稿件里的文字。',
  failed: '没有完成这次操作，已重新读取。',
  historyUnavailable: '无法读取这条审阅偏好的历史。',
  empty: '还没有 AI 归纳的审阅偏好。自动学习开启并积累到足够的证据后，会列在这里。',
  noneMatch: '没有这一类的审阅偏好。',
} as const;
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
