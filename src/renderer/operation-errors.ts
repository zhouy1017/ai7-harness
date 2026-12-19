/** A missing or mismatched reply cannot establish whether a save or send took effect. */
function unconfirmedReason(code: string): string | null {
  switch (code) {
    case 'AI7_SERVICE_ROUTE_INVALID': return '无法确认结果与本次操作相符。请核对图书和当前记录。';
    case 'AI7_SERVICE_ROUTE_STALE': return '当前页面已有变化，先前的结果未显示。请重新打开对应图书。';
    case 'SERVICE_TIMEOUT': return '等待时间过长。请重新读取当前记录。';
    case 'DESKTOP_REQUEST_FAILED':
    case 'SERVICE_RESPONSE_INVALID': return '无法确认这次操作的结果。请重新读取当前记录。';
    case 'SERVICE_STOPPED':
    case 'SERVICE_INTERRUPTED':
    case 'SERVICE_UNAVAILABLE':
    case 'SERVICE_WRITE_FAILED':
    case 'SERVICE_PROTOCOL_FAILED': return '与本机的连接已中断。请先复制未保存的内容，再重新打开 AI7。';
    default: return null;
  }
}

export function operationUnconfirmed(code: string): boolean {
  return unconfirmedReason(code) !== null;
}

/** Bridge refusals only. Keep messages for individual field validation, choices and historical review in their owners. */
export function operationRecovery(code: string): string | null {
  const reason = unconfirmedReason(code);
  if (reason !== null) return reason + '若刚才保存或发送过，请先核对记录，避免重复操作。';
  switch (code) {
    case 'EVALUATION_RECORD_INVALID':
      return '无法核对这版评估。请查看本书其他评估版本，或核对原来的备份。';
    case 'EVALUATION_NOT_FOUND':
      return '本书找不到这版评估。请核对图书，再从评估版本中选择。';
    case 'EVALUATION_PROFILE_DAMAGED':
      return '无法核实这次使用的评估方案。请核对原来的方案和备份，暂时不要据此评分。';
    case 'EVALUATION_REWRITE_RECORD_INVALID':
      return '这次重写的评语无法核实。请回到评估版本，核对原来的评分和评语。';
    case 'EVALUATION_REWRITE_INPUT_INVALID':
      return '无法确认要改写的内容。请核对本书的评估版本、评分和锁定项。';
    case 'READERS_REPORT_RECORD_INVALID':
      return '无法核对这份审稿意见。请查看它依据的定稿评估和已保存的草稿。';
    case 'WRITING_RECORD_INVALID':
      return '无法核实这次写作的记录。请到交付物中核对已保存的草稿和版本。';

    case 'REVIEW_LEDGER_RECORD_INVALID':
      return '有些审阅记录无法核对，暂时不能据此交付。请核对原稿和上次保存的交付件，必要时查看备份。';
    case 'DELIVERY_LEDGER_MISSING':
      return '请先在「审阅任务」打开本书这轮全面审阅，核对问题和处理意见，再回到「整理交付」。';
    case 'DELIVERY_LEDGER_STALE':
      return '草稿与当前审阅记录的版本不同。请保留手改内容，重新读取并逐项对照。';
    case 'DELIVERY_EMPTY':
      return '请在作者提纲中选入至少一个问题，填好给作者的话并保存草稿，再预览。';
    case 'DELIVERY_DRAFT_DAMAGED':
    case 'DELIVERY_PIN_MISSING':
      return '无法核实草稿和当时的交付模板。请核对原来的交付记录或备份，暂时不要导出。';
    case 'PUBLICATION_RECORD_INVALID':
      return '无法核实这次发稿的记录。请核对当时选定的版本和发稿范围，暂时不要重复指定。';
    case 'EXPORT_RECORD_INVALID':
      return '无法核实导出内容与所选版本是否一致。请核对原稿版本、导出记录和保存位置，避免覆盖已有文件。';
    case 'BOOK_DELIVERY_PACKAGE_RECORD_INVALID':
      return '无法核对这版交付包。请查看其他版本，并核对原来的交付记录。';
    case 'BOOK_DELIVERY_PACKAGE_EXPORT_RECORD_INVALID':
      return '无法核实交付包的导出记录。请先核对导出位置里的文件和交付包版本，避免重复导出。';
    case 'RETURNED_REVISION_CHANGED':
      return '当前稿件与上次核对的返稿不同。请重读记录，核对送达的提纲和返稿后重新对照。';
    case 'RETURNED_LEDGER_CHANGED':
      return '这轮审阅有了新决定。请重读记录，重新对照文字与依据，再决定是否沿用。';
    case 'RETURNED_SCOPE_INVALID':
      return '请在「审阅任务」核对本书已确认的整稿审阅。补检需要沿用这轮审阅的范围和检查方式。';
    case 'RETURN_RECORD_DAMAGED':
      return '无法核实这次往来。请核对原来送达的提纲、返稿和备份，暂时不要沿用旧决定。';

    case 'TASK_RECORD_INVALID':
    case 'TASK_CANONICAL_INVALID':
      return '无法核对任务的授权记录。请先查看任务进度和原来的备份，暂时不要重复发送。';
    case 'TASK_LAUNCH_COMMAND_CHANGED':
      return '这次启动对应另一项任务。请先核对任务进度，避免重复发送。';
    case 'TASK_BOOK_INVALID':
    case 'ANALYSIS_BOOK_INVALID':
      return '无法确认这项任务属于哪本书。请从书库重新打开对应图书，核对任务。';
    case 'TASK_CHECKPOINT_INVALID':
    case 'ANALYSIS_CHECKPOINT_INVALID':
      return '无法确认任务采用的稿件版本。请核对原稿和备份。';
    case 'TASK_CHECKPOINT_STALE':
    case 'ANALYSIS_CHECKPOINT_STALE':
      return '任务采用的稿件版本与当前稿件不符。请核对图书、稿件版本和任务计划。';
    case 'ANALYSIS_ROUTE_STALE':
      return '当前模型服务与任务计划不符。请核对所选模型、连接和用量上限，确认前不要发送。';
    case 'ANALYSIS_POLICY_UNAVAILABLE':
    case 'TASK_POLICY_UNAVAILABLE':
      return '无法核实这项任务能否发送。请核对模型服务和资料使用设置，确认前不要发送。';
    case 'TASK_MATERIAL_RECORD_INVALID':
      return '无法确认参考资料与这份计划一致。请核对资料来源、版本和使用范围，再另做一份计划。';
    case 'TASK_PLAN_PAGE_INVALID':
      return '无法接着读取这一页。请重新打开任务，从第一页查看。';
    case 'TASK_PLAN_SUMMARY_TOO_LARGE':
      return '这份记录太长，无法一次显示。请在对应图书中分项查看任务和审阅记录。';
    case 'PROCEDURE_RECORD_INVALID':
      return '无法核实原来的检查步骤。请先核对原任务和备份。如需新建任务，请按当前可用的规则另做一份计划。';
    case 'CUSTOM_ANALYSIS_DIMENSION_RECORD_INVALID':
      return '无法核实这项自定义分析的规则。请先核对原来的版本和备份。';

    case 'IMPORTED_SKILL_RECORD_INVALID':
      return '无法核实这项技能的内容。请核对原来的技能文件和版本，确认前不要用于任务。';
    case 'MODEL_SERVICE_CONNECTION_CONFLICT':
      return '连接设置已有变化。请重新打开模型服务，核对当前连接和所选模型。';
    case 'MODEL_SERVICE_STATE_UNCERTAIN':
      return '密钥已受保护，连接设置还需核对。请重新打开模型服务，确认当前连接后再修改。';
    case 'LEARNING_MATERIAL_CHANGED':
      return '这条材料与原来的记录不符。请重新查看材料和来源，核对后再决定是否用于学习。';
    case 'LEARNING_ELIGIBILITY_RECORD_INVALID':
      return '无法确认此前是否允许学习这条材料。请核对来源和原来的决定。';
    case 'EDITORIAL_CONTENT_RECORD_INVALID':
    case 'EDITORIAL_CONTENT_PIN_INVALID':
      return '无法核实当时选用的内置规则。请核对原来的记录和备份，重新检查前先确认当前规则。';
    case 'EDITORIAL_CONTENT_MANIFEST_INVALID':
      return '无法读取内置规则。请核对安装文件是否完整，再重新打开 AI7。';
    default: return null;
  }
}
