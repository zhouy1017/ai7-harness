import { afterEach, beforeEach, expect, it } from 'vitest';
import { rendererErrorCode, rendererErrorMessage } from '../../src/renderer/error-words.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';

beforeEach(() => setTechnicalLayerVisible(false));
afterEach(() => setTechnicalLayerVisible(true));

it.each([
  ['SERVICE_UNAVAILABLE', '本地服务连接中断，无法操作。', '复制未保存'],
  ['TASK_RECORD_INVALID', '任务授权记录不是规范 JSON。', '授权'],
  ['TASK_MATERIAL_RECORD_INVALID', '任务参考资料的提示契约与计划不一致。', '参考资料'],
  ['TASK_PLAN_PAGE_INVALID', '任务计划读取位置无效。', '重新打开'],
  ['TASK_POLICY_UNAVAILABLE', '可信启动范围缺失。', '设置'],
  ['TASK_LAUNCH_COMMAND_CHANGED', '这次启动标识已用于另一项任务；请重新发起。', '避免重复发送'],
  ['ANALYSIS_BOOK_INVALID', '图书标识无效。', '书库'],
  ['TASK_CHECKPOINT_INVALID', '任务输入固定点缺失。', '原稿'],
  ['ANALYSIS_CHECKPOINT_STALE', '任务输入固定点已经变化。', '稿件版本'],
  ['ANALYSIS_ROUTE_STALE', '当前启动的实时路由与冻结计划不一致。', '所选模型'],
  ['ANALYSIS_POLICY_UNAVAILABLE', '当前计划缺少已选处理策略身份。', '设置'],
  ['PROCEDURE_RECORD_INVALID', '运行固定的工序版本快照无效。', '当前可用'],
  ['EVALUATION_PROFILE_DAMAGED', '初评任务方案快照缺失。', '评估方案'],
  ['EVALUATION_REWRITE_RECORD_INVALID', '评语重写任务的计划与它的记录不一致。', '评分'],
  ['AI7_SERVICE_ROUTE_INVALID', '准备计划的结果类型无效。', '核对图书'],
  ['AI7_SERVICE_ROUTE_STALE', '图书工作台路由已经更新；较早的本地结果未显示。', '重新打开'],
  ['EXPORT_RECORD_INVALID', 'Word 导出计划的固定摘要无效。', '导出'],
  ['PUBLICATION_RECORD_INVALID', '发稿记录无效。', '发稿'],
  ['IMPORTED_SKILL_RECORD_INVALID', 'Skill 文件摘要不一致。', '技能'],
  ['WRITING_RECORD_INVALID', '写作任务的计划与它的记录不一致。', '草稿'],
  ['READERS_REPORT_RECORD_INVALID', '审稿意见记录已损坏。', '定稿'],
  ['REVIEW_LEDGER_RECORD_INVALID', '审阅底账所依据的记录与其摘要不一致。', '交付'],
  ['BOOK_DELIVERY_PACKAGE_EXPORT_RECORD_INVALID', '图书交付包导出记录无效。', '导出位置'],
  ['DELIVERY_LEDGER_MISSING', '请先打开这次全面审阅的底账。', '全面审阅'],
  ['RETURNED_REVISION_CHANGED', '补检计划的稿次已变，请重新核对返稿。', '重新对照'],
  ['MODEL_SERVICE_CONNECTION_CONFLICT', '模型服务连接状态已变化。', '连接'],
  ['MODEL_SERVICE_STATE_UNCERTAIN', '凭据已受保护，但连接状态需要处理。', '已受保护'],
  ['LEARNING_MATERIAL_CHANGED', 'Word 修改样本摘要无效。', '来源'],
  ['EDITORIAL_CONTENT_PIN_INVALID', '任务记录的内容版本已损坏，请重新开始这项检查。', '内置'],
] as const)('offers specific next steps for %s while retaining the original diagnostics', (code, message, next) => {
  const error = Object.freeze({ code, message });
  const line = rendererErrorMessage(error, '操作失败');
  expect(line).toContain(next);
  expect(line).toContain('请');
  expect(line).not.toMatch(/JSON|底账|摘要|契约|快照|路径|子代理|字段|无效|损坏|[_/]/u);
  expect(rendererErrorMessage({ code, message: 'C:/synthetic/detail' }, '操作失败')).toBe(line);
  expect(rendererErrorCode(error)).toBe(code);
  setTechnicalLayerVisible(true);
  expect(rendererErrorMessage(error, '操作失败')).toBe(message);
});

it.each(['SERVICE_TIMEOUT', 'SERVICE_RESPONSE_INVALID', 'SERVICE_PROTOCOL_FAILED', 'SERVICE_WRITE_FAILED'])(
  'keeps an uncertain effect separate from a refused request (%s)', code => {
    const text = rendererErrorMessage({ code, message: 'C:/synthetic/detail' }, '请重试');
    expect(text).toMatch(/先核对/u);
    expect(text).not.toMatch(/重试|再次发送|未发送|未计费|没有保存|synthetic/u);
  });

it('preserves specific input guidance and does not classify an error from the wording alone', () => {
  expect(rendererErrorMessage({ code: 'MODEL_SERVICE_CONNECTION_INVALID', message: '凭据引用无效。' }, '操作失败')).toContain('核对当前连接');
  expect(rendererErrorMessage({ code: 'ANALYSIS_RUN_INVALID', message: '运行记录不存在。' }, '操作失败')).toContain('核对图书');
  for (const [code, message] of [['ANALYSIS_RUN_INVALID', '阻止运行需要写明原因。'],
    ['MODEL_SERVICE_CONNECTION_INVALID', '连接名称必须为 1 至 80 个有效字符。'],
    ['SERVICE_BUSY', '这次导入还在处理中，请等待完成或取消当前操作后再返回修改。'],
    ['OTHER', '请先打开这次全面审阅的底账。']]) {
    expect(rendererErrorMessage({ code, message }, '操作失败')).toBe(message);
  }
});
