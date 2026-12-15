// 帮助's content (Issue #939, wave 11 slice 11f; Owner decision 27): the task-oriented 使用帮助 sections and the plain-word
// 隐私说明. Every section names the exact Chinese labels the renderer shows, taken from the label owners, so a reader can
// follow a sentence straight to the screen it points at. 隐私说明 states only what the active policy set enforces
// (docs/policies/README.md, MSET-008, slice 11e) and makes no legal promise.

import { technicalLayerVisible } from './technical-layer.js';
import { SETTINGS_HUB_GROUPS, SHELL_BOOK_GROUPS, SHELL_DESTINATIONS, SHELL_GLOBAL_GROUPS, SHELL_SETTINGS } from './shell-labels.js';
import { TASK_PANEL_TITLE } from './task-panel-labels.js';
import { TASK_BAR_START } from './task-drawer-labels.js';
import { RETRIEVAL_ASSIST_NOTE, visibleKnowledgeBaseTabs } from './knowledge-base-labels.js';
import { visibleQualityLearningTabs } from './quality-learning-labels.js';
import { MILESTONE_FORM_WORDS, PUBLICATION_ACTION_LABELS } from './deliverables-labels.js';
import { EXPORT_MENU_LABEL } from './manuscript-export-labels.js';

/** One step of 第一次审稿: a sentence and the button that goes there, through the command the palette and F1 also use (#1548). */
export interface HelpStep {
  readonly key: 'model' | 'import' | 'review' | 'process' | 'export';
  readonly title: string;
  readonly sentence: string;
  readonly button: string;
  /** The registry command the button runs; a step that needs an open Book says so when there is none. */
  readonly command: string;
  readonly needsBook: boolean;
}

export interface HelpSection {
  readonly heading: string;
  readonly paragraphs: ReadonlyArray<string>;
  /** Present on 第一次审稿 only: its five steps follow the paragraphs, each with its button. */
  readonly steps?: ReadonlyArray<HelpStep>;
}

export const FIRST_REVIEW_HEADING = '第一次审稿';

/** 第一次审稿: 连接模型服务 → 导入稿件 → 新建审阅 → 逐条处理建议 → 导出, each naming the exact screen it goes to. */
function firstReviewSection(): HelpSection {
  return {
    heading: FIRST_REVIEW_HEADING,
    paragraphs: ['按这五步审完第一本稿件；点每一步的按钮直接过去，需要先打开图书的步骤会先告诉你。'],
    steps: [
      { key: 'model', title: '连接模型服务', sentence: `在「${SHELL_SETTINGS.label}」选好模型服务并填入密钥，AI 审阅才能开始。`, button: '设置模型服务', command: 'nav.settings', needsBook: false },
      { key: 'import', title: '导入稿件', sentence: `在「${destinationLabel('library')}」点「导入稿件」，选择本机的 DOCX 文件。`, button: `打开${destinationLabel('library')}`, command: 'nav.library', needsBook: false },
      { key: 'review', title: '新建审阅', sentence: `打开这本书的「${sectionLabel('review')}」，新建审阅并选好要查的类别。`, button: '新建审阅', command: 'review.new', needsBook: true },
      { key: 'process', title: '逐条处理建议', sentence: `在「${sectionLabel('findings')}」里逐条查看建议，要采纳就点「接受并应用」。`, button: `打开${sectionLabel('findings')}`, command: 'nav.book.findings', needsBook: true },
      { key: 'export', title: '导出', sentence: `在「${sectionLabel('deliverables')}」找到要交付的稿件，点「${EXPORT_MENU_LABEL}」，选一种格式生成文件。`, button: `打开${sectionLabel('deliverables')}`, command: 'nav.book.deliverables', needsBook: true },
    ],
  };
}

function destinationLabel(key: (typeof SHELL_DESTINATIONS)[number]['key']): string {
  return SHELL_DESTINATIONS.find((entry) => entry.key === key)!.label;
}

/** A count as the prose says it: 四, 五, 七, 八. */
function countWord(count: number): string {
  return '零一二三四五六七八九十'[count] ?? String(count);
}

function sectionLabel(key: string): string {
  return SHELL_BOOK_GROUPS.flatMap((group) => group.sections).find((section) => section.key === key)!.label;
}

/** 使用帮助: 第一次审稿, then seven short sections mirroring the destinations a reader works in. */
export function helpUsageSections(developerMode: boolean): ReadonlyArray<HelpSection> {
  const knowledgeTabs = visibleKnowledgeBaseTabs(developerMode);
  const settingsRows = SETTINGS_HUB_GROUPS.flatMap((group) => group.rows.filter((row) => developerMode || row.developerOnly !== true));
  return Object.freeze([
  firstReviewSection(),
  { heading: '书库与稿件导入', paragraphs: [
    `侧栏里有${[...SHELL_GLOBAL_GROUPS, SHELL_SETTINGS].map((item) => `「${item.label}」`).join('、')}。打开一本书，书名下还会出现${SHELL_BOOK_GROUPS.map((item) => `「${item.label}」`).join('、')}。`,
    `展开「书库与书系」，进入「${destinationLabel('library')}」。点「新建图书」建空书，或点「导入稿件」从正文开头读起。再打开这本书时，会回到「${sectionLabel('manuscript')}」上次读到的位置。`,
    '在「书本档案」里打开「工作概览」，展开「导入记录」就能查看导入结果。用键盘时，按 → 展开侧栏分组，按 ← 收起，按 Enter 打开所选页面。',
  ] },
  { heading: '任务与运行', paragraphs: [
    `在「${sectionLabel('manuscript')}」打开「${TASK_PANEL_TITLE}」，或在「${sectionLabel('deliverables')}」发起任务；完成后需要你确认的事项出现在「${destinationLabel('attention')}」。`,
  ] },
  { heading: '审阅与评估', paragraphs: [
    `${sectionLabel('review')}按类别给出结果与审阅报告，${sectionLabel('evaluation')}给出评估与审稿意见；两者都要你在原页面作出决定。`,
  ] },
  { heading: '交付物', paragraphs: [
    `${sectionLabel('deliverables')}管理发稿、交付与图书交付包：先在稿件里选「${MILESTONE_FORM_WORDS.summary}」，再到交付物选「${PUBLICATION_ACTION_LABELS.designate}」，然后按关口推进。还没有里程碑时，可在交付物点「${PUBLICATION_ACTION_LABELS.saveAndDesignate}」就地保存，再确认设为发稿版本。`,
  ] },
  { heading: '知识库与工序', paragraphs: [
    `${destinationLabel('knowledge')}分为${countWord(knowledgeTabs.length)}类：${knowledgeTabs.map((entry) => entry.label).join('、')}；任务只选用并记版本。`,
  ] },
  { heading: '书系', paragraphs: [
    `${destinationLabel('series')}管理成员与共享范围、书系知识${developerMode ? '与检索排除' : ''}；书系一致性审阅在成员图书的「${sectionLabel('review')}」里。`,
  ] },
  { heading: '设置', paragraphs: [
    `${SHELL_SETTINGS.label}：${settingsRows.map((row) => row.label).join('、')}。质量与学习提供「${visibleQualityLearningTabs(developerMode).map((entry) => entry.label).join('、')}」。`,
  ] },
  ]);
}

/** 隐私说明: local-first by default, what may leave the machine and under which policy, and what never does. */
export const HELP_PRIVACY_SECTIONS: ReadonlyArray<HelpSection> = Object.freeze([
  { heading: '本机处理', paragraphs: [
    'AI7 在本机处理文档与索引；本机处理不联网。',
    `「相似段落检索」先在本机按字面查找。${RETRIEVAL_ASSIST_NOTE}结果旁会写明本次是哪一种。`,
  ] },
  // Ordinary mode says plainly what goes to the chosen AI service and how to choose (Issue #1431 item 113); the policy mechanism is technical.
  { heading: '什么会离开本机', get paragraphs() { return technicalLayerVisible ? [
    `任务计划由你选择「${TASK_BAR_START}」开始；模型请求只按当前生效的模型处理策略发送，可能包含任务获准读取的稿件、资料与提问。`,
    '你主动提问、润色、翻译或快速开始时，也可能发送策略允许的模型请求；已登记的后台分析可在登记范围与预算内运行。',
    '获准联网的任务，搜索和读网页先用所选模型自带的能力：查询由模型服务商根据请求内容生成并交给它的搜索引擎，网页由服务商读取。',
    '模型没有这项能力时，联网检索只发送模型提出的查询，抓取只读取模型引用的公开网页；这些都须当前策略允许，并限于获准使用它们的任务。',
  ] : [
    `你选择「${TASK_BAR_START}」后，任务计划里列出的稿件、资料与提问会发给你在「设置 › 模型服务」中选择的 AI 服务。`,
    '你主动提问、润色、翻译或快速开始时，所选文字和问题也会发给这个 AI 服务；你开启的后台分析会在你设定的范围和用量上限内运行。',
    '获准联网的任务，搜索和读网页先由所选的 AI 服务自己完成：检索词由它根据任务内容生成，网页也由它读取。',
    '它没有这项能力时，改由检索服务或本机完成，只发送检索用的查询词，并只读取引用到的公开网页。',
  ]; } },
  { heading: '密钥', paragraphs: [
    '模型服务密钥保存在系统保护位置，界面只显示连接名与状态；密钥不会被显示、复制、导出，也不会进入任务文本或诊断包。',
  ] },
  { heading: '不上传', paragraphs: [
    'AI7 不发送遥测，不自动上传诊断包。',
  ] },
  { heading: '诊断包', paragraphs: [
    '诊断包由你手动导出到本机，导出前已去掉稿件内容与密钥。',
  ] },
]);
