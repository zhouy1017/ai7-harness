// First-run words (Issue #961, wave 13 slice 13b; Owner decision 27; RET-004, MSET-001/002, DSTO-001/002): the data-location
// chooser main shows before any window, the skippable card on the empty 书库 and the 引导 strip on a sample Book's 工作概览.
// Every step names the existing page it opens; none of them starts work.

export { STARTUP_LOCATION_LABELS } from '../shared/desktop-messages.js';

/** The first-run card inside `data-screen="landing"`, beside (never instead of) 新建图书 and 导入稿件. */
export const FIRST_RUN_CARD_LABELS = Object.freeze({
  title: '开始使用 AI7',
  modelStep: '① 连接模型服务',
  modelNote: 'AI 审阅需要连接模型服务。也可以先导入稿件。',
  modelOpen: '设置模型服务',
  importStep: '② 导入稿件',
  startStep: '③ 开始审阅',
  startNote: '导入稿件后即可新建审阅。',
  sampleImport: '导入示例书',
  sampleFailed: '无法导入示例书。',
  sampleNote: '仅供开发环境试用；导入前仍需选择图书目标并复核。',
  skip: '跳过引导',
  skipped: '已跳过引导',
  skipFailed: '无法保存引导选择，请重试。',
});

/** The 引导 strip on a sample Book's 工作概览: four links to existing surfaces, in their fixed order. */
export const SAMPLE_GUIDANCE_LABELS = Object.freeze({
  title: '引导',
  note: '按需了解 分析 → 审阅 → 标记 → 导出；打开页面不会开始任务。',
  steps: Object.freeze([
    { label: '分析', section: 'analysis' },
    { label: '审阅', section: 'review' },
    { label: '标记', section: 'manuscript' },
    { label: '导出', section: 'deliverables' },
  ] as const),
});
