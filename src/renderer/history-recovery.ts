import { historyReasonForCode, type HistoricalReviewIssue, type HistoryReason } from '../shared/protocol/historical-reading.js';

const reasons: Record<HistoryReason, string> = {
  profile: '无法核实这轮审阅使用的检查方式，不能按原计划继续。',
  behavior: '这轮审阅的检查步骤与原计划不符，不能继续。',
  contract: '无法核实这轮审阅当时使用的规则，不能按原计划继续。',
  incomplete: '这轮任务缺少部分计划记录，不能继续。',
  binding: '任务记录与原稿或计划不符，请核对图书和稿件版本。',
  unconfirmed: '上次发送的结果还无法确认。请先核对任务状态，以免重复发送。',
  record: '无法核实这条任务记录，请核对原来的备份。',
  report: '无法核实这份报告，请查看其他轮次或核对原来的备份。',
};

export function historyErrorLine(code: string): string | null {
  const reason = historyReasonForCode(code);
  if (!reason) return null;
  return reasons[reason] + (reason === 'profile' || reason === 'contract' || reason === 'behavior'
    ? '请查看审阅记录，或按当前稿件另开一轮。' : reason === 'incomplete' ? '请核对原来的备份。' : '');
}

export function historyRecovery(issue: HistoricalReviewIssue) {
  const reason = issue.reason;
  const verify = reason === 'unconfirmed';
  const restart = reason === 'profile' || reason === 'contract' || reason === 'behavior' || reason === 'report';
  const backup = reason === 'record' || reason === 'report' || reason === 'binding' || reason === 'incomplete';
  const action = issue.reportAvailable ? '查看原报告' : verify ? '核对任务状态' : '查看审阅记录';
  const line = reasons[reason] + (issue.reportAvailable ? '原报告可只读查看。' :
    backup && (reason === 'binding' || reason === 'incomplete') ? '请核对原来的备份。' : '');
  return { line, action, verify, restart, backup, pill: verify ? '结果待核实' : '记录待核实' };
}
