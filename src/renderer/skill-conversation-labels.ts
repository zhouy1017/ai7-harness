import type { SkillHandoff, SkillWritingRequest } from '../shared/protocol/skill-writing.js';

/**
 * Writing, changing and translating a Skill in the editor's own words (Issue #1772, K5f): the page's own sentences. A sentence the
 * service sends (`message`, `notes`, a routing `question`) is shown as it is; what a model wrote is only ever set as text, under a
 * line that says whose words they are.
 */
export const SKILL_TALK_HEADING = '用自己的话写技能、改技能';
export const SKILL_TALK_FIELD = '想让 AI7 做什么';
export const SKILL_TALK_ANSWER_FIELD = '你的回答';
export const SKILL_TALK_EXAMPLE = '例如：新写一个核对参考文献格式的技能，用于学术类图书。也可以说「把第二步改得更具体」「翻译成中文」「检查更新」「回退到上一版」。输入时不会发送任何内容。';
export const SKILL_TALK_EXTRAS = { summary: '还可以补充结果格式和必须遵守的要求', output: '结果要写成什么样', constraints: '必须遵守的要求（每行一条）' } as const;
export const SKILL_TALK_ACTIONS = {
  proceed: '继续', dropQuestion: '不回答，改写要求', send: '发送并生成草稿', discard: '不发送', cancel: '取消', reselect: '按所选文件重新核对',
  openDraft: '查看草稿并保存…', manual: '不用模型，自己写…', openSkill: '在技能库查看',
} as const;
export const SKILL_TALK_STATUS = {
  empty: '请先写下要做什么。', checking: '正在核对会发送的内容…', disclosed: '还没有发送：请核对下面的内容',
  waiting: '已发送，正在等待回答…', cancelling: '正在取消…', drafted: '已写成草稿，尚未保存为技能', handedOff: '已转到现有的操作，确认前不会改动任何内容',
  retyped: '要求有改动，刚才核对的内容不再适用。请重新按「继续」。',
  moved: '打开的内容有了变化，刚才核对的不再适用。请重新按「继续」。',
  noFiles: '请至少留下一个要翻译的文件。',
  constraints: '必须遵守的要求最多 12 条，每条不超过 500 字。',
  questionMoved: '打开的内容已经换了，刚才的提问不再适用。请重新写要求。',
} as const;

export type SkillTalkTarget = 'this' | 'copy' | 'new';
/** What the answer would become, as a choice the editor makes before anything is read or sent. */
export function skillTalkTargetChoices(subject: { readonly kind: 'skill' | 'draft'; readonly name: string }): ReadonlyArray<readonly [SkillTalkTarget, string]> {
  const named = `「${subject.name}」`;
  return subject.kind === 'draft' ? [['this', `接着改草稿${named}`], ['new', '另写一个新的技能']]
    : [['this', `改${named}，成为它的新版本草稿`], ['copy', `以${named}为底，另存一个我的技能`], ['new', '另写一个新的技能']];
}
export const SKILL_TALK_TARGET_LEGEND = '这次要写的是';
export function skillTalkAboutLine(subject: { readonly kind: 'new' } | { readonly kind: 'skill' | 'draft'; readonly name: string; readonly version?: number } | null): string {
  if (subject === null) return '现在没有打开技能：可以说要新写一个；要改已有的技能，请先在技能库里打开它。';
  if (subject.kind === 'new') return '现在打开的是「新建技能」：说出要它做什么，可以让模型代写草稿；自己填写也照常可用。';
  return subject.kind === 'draft' ? `现在打开的是草稿「${subject.name}」第 ${subject.version ?? 1} 版。` : `现在打开的是技能「${subject.name}」。`;
}
export const SKILL_TALK_LEARNED = '这份草稿来自后台学习的经验，AI7 不会把它发给模型改写或翻译。仍然可以用「修改文字」自己编辑，也可以另写一个新的技能。';
export const SKILL_TALK_WITHHELD_NEXT = '这些文字不会发给模型。仍然可以用「编辑…」或「修改文字」自己修改。';
export function skillTalkFreshQuestion(choice: string): string {
  return `这句话像是要新写一个技能，而现在选的是「${choice}」。要新写，请在上面改选「另写一个新的技能」；不改选，就再按一次「继续」。`;
}

/** Where an existing operation is, when the words ask for one and nothing it applies to is open. */
export const SKILL_TALK_HANDOFF_CLOSED: Readonly<Record<SkillHandoff, string>> = {
  install: '上一次安装还没有处理完。请先在「从 GitHub 安装技能」里完成或取消。',
  'check-update': '请先在技能库里打开要检查更新的技能。', compare: '请先打开要比较的技能或草稿。', rollback: '请先打开要回退的技能或草稿。',
  use: '请先在技能库里打开要启用或停用的技能。', export: '请先在技能库里打开要导出的技能。', retire: '请先在技能库里打开要删除的技能。',
};
export const SKILL_TALK_HANDOFF_DRAFT = '这件事只对已保存的技能有效。这份草稿请先「预览并保存…」；不要它可以「放弃草稿」。';
export const SKILL_TALK_HANDOFF_DRAFT_SINGLE = '这份草稿只有一个版本，没有更早的版本可以比较或恢复。';
export const SKILL_TALK_HANDOFF_SINGLE = '这个技能只有一个版本，没有别的版本可以比较或回退。';
export const SKILL_TALK_HANDOFF_UNUSABLE = '这个技能现在不能使用，所以不能启用或导出。原因见它的检查结果。';
export const SKILL_TALK_SAVED = '已保存为技能。';
export const SKILL_TALK_HANDOFF_ELSEWHERE = '这件事要在「知识库 › 技能库」里打开那个技能来做，这里只写新技能和修改草稿。';

// ---- Before anything is sent -----------------------------------------------------------------------------------------------------
export const SKILL_TALK_DISCLOSURE = {
  heading: '发送前请核对', leaving: '会发给模型的内容', words: '你写的要求', output: '结果要写成什么样', constraints: '必须遵守的要求',
  earlier: '你原来的要求', question: '模型上一次的提问', files: '技能的文件（全文）', translateFiles: '要翻译的文件（全文）',
  noFiles: '不发送任何已有技能的文字。',
  never: '不会发送：稿件、选中的文字、图书、审阅偏好和记忆，也不会发送 AI 助手里的对话。',
  result: '回答只会成为一份草稿：不保存、不启用、不安装，也不覆盖任何技能。保存和启用要你预览后另行确认。',
} as const;
export function skillTalkTargetLine(request: SkillWritingRequest, name: string | null): string {
  const named = name === null ? '' : `「${name}」`;
  const { target } = request;
  if (target.kind === 'new') return '会写成：一份新技能的草稿。';
  if (target.kind === 'draft') return `会写成：草稿${named}的下一个版本（现在是第 ${target.version} 版）。${request.task === 'translate' ? '只翻译，不改内容。' : ''}`;
  return target.kind === 'copy' ? `会写成：以${named}为底的一份新草稿；原来的技能不变。` : `会写成：${named}新版本的草稿；已保存的版本和它的启用都不变。`;
}
export const skillTalkFileLine = (file: { readonly path: string; readonly characters: number }): string => `${file.path} · ${file.characters} 字`;
export const skillTalkTotalLine = (characters: number): string => `合计约 ${characters} 字，包括 AI7 对这些文件的检查结论。`;
export const skillTalkKeptLine = (paths: readonly string[]): string => `不发送、保持原样（许可和声明）：${paths.join('、')}`;
export const skillTalkLeftOutLine = (paths: readonly string[]): string => `不发送，也不会进入草稿（不是 AI7 使用的文字）：${paths.join('、')}`;

// ---- What came back --------------------------------------------------------------------------------------------------------------
export const SKILL_TALK_RESULT = {
  yourWords: '你说的是：', unfinished: '这次没有全部做完，下面这些还没有做：', changes: '改了什么', noChanges: '没有文件变化。',
  notes: 'AI7 没有采用或改回的内容', blocking: '现在不能使用的原因', omissions: '会缺少的内容',
  next: '草稿还没有保存为技能，任务不会使用它。可以接着说要怎么改，或者预览后保存；要不要启用在保存时由你选。',
  modelQuestion: '模型想先确认一件事（以下是模型的原话）：', modelReason: '模型没有照做，它给的原因是（以下是模型的原话）：',
  answerHint: '在上面写下回答，再按「继续」；发送前仍会先让你核对。',
  notSent: 'AI7 不会自己再发一次。要再试，请重新按「继续」。',
  unknown: '这次请求可能已经发出并计入用量，但没有收到可用的回答。AI7 不会自己重发；要不要再发一次由你决定。',
  cancelledUnknown: '取消时这次请求可能已经发出并计入用量。AI7 不会自己重发；要不要再发一次由你决定。',
  lost: '没有收到回答，不能确定这次请求是否已经发出。没有写入任何草稿。AI7 不会自己重发；要不要再发一次由你决定。',
  refused: '没有发送任何内容。', kept: '你写的要求还在上面，可以修改后再试。', stale: '下面已是最新内容，请查看后重新按「继续」。',
} as const;
/** What one request used. Figures the model service did not give are unknown, which is never said as none. */
export const SKILL_TALK_USAGE_UNKNOWN = '本次用量：模型服务没有给出。这不代表没有用量。';
export function skillTalkUsageLine(usage: { readonly inputTokens: number; readonly outputTokens: number }): string {
  return `本次用量：输入 ${usage.inputTokens.toLocaleString('zh-CN')} · 输出 ${usage.outputTokens.toLocaleString('zh-CN')}`;
}
export function skillTalkDraftedLine(draft: { readonly name: string; readonly version: number }): string {
  return `已写成草稿「${draft.name === '' ? '未命名草稿' : draft.name}」第 ${draft.version} 版`;
}

// ---- The Chinese name and description beside a package from GitHub ---------------------------------------------------------------
export const SKILL_LABEL_ACTIONS = { offer: '显示中文名称和简介…', send: '发送并显示中文', discard: '不用了' } as const;
export const SKILL_LABEL_STATUS = {
  waiting: '正在翻译名称和简介…', shown: '已显示中文名称和简介，仅供参考。', none: '没有得到可用的中文名称和简介，仍显示原文。安装不受影响。',
  nothing: '这些名称和简介不需要翻译，没有发送任何内容。', installStands: '名称和简介仍显示原文，安装不受影响。',
} as const;
export const SKILL_LABEL_DISCLOSURE = {
  never: '不会发送：技能的正文和文件、地址、稿件、图书、审阅偏好和记忆。',
  result: '中文只显示在这里，仅供参考，不会保存。安装的仍是原文，名称也不变。不翻译也可以照常安装。',
} as const;
export function skillLabelLeavingLine(names: readonly string[]): string {
  return `会发给模型：${names.map((name) => `「${name}」`).join('、')}的名称和简介里不是中文的部分。`;
}
export const SKILL_LABEL_BESIDE = { name: '中文名称（仅供参考）：', description: '中文简介（仅供参考）：' } as const;
