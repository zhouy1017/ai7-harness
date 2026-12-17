import { technicalWords, technicalLayerVisible } from './technical-layer.js';
import { fidelityDetailText, fidelityDisclosureSummary, fidelityOutcomeLabel } from './import-fidelity-labels.js';
import type { BookRecordPresentation, BookWorkbenchRoute, ReimportUnfollowedMarkProjection } from '../shared/protocol.js';

interface Options {
  element: <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) => HTMLElementTagNameMap[K];
  button: (label: string, className: 'primary' | 'secondary' | 'quiet', action: () => void | Promise<void>) => HTMLButtonElement;
  setStatus: (message: string, tone?: 'busy' | 'success' | 'error') => void;
  rendererErrorMessage: (error: unknown, fallback: string) => string;
  instantValue: (iso: string) => HTMLElement;
  requestBookWorkbenchRoute: (route: BookWorkbenchRoute) => Promise<void>;
  listSection: (title: string, items: ReadonlyArray<string>) => HTMLElement;
  reimportRangeLine: (currentFrom: number | null, currentTo: number | null, stagedFrom: number | null, stagedTo: number | null) => string;
  reimportUnfollowedLine: (item: ReimportUnfollowedMarkProjection) => string;
}

/** What a Book record says about itself in its detail card: the rows each kind of record shows, the technical ones only in the technical layer. */
export function createRecordPresentation(state: Options) {
  const { element, button, setStatus, rendererErrorMessage, instantValue, requestBookWorkbenchRoute, listSection, reimportRangeLine, reimportUnfollowedLine } = state;

function appendRecordField(values: HTMLElement, label: string, value: string | null, technical = false): void {
  if (technical && !technicalLayerVisible) return;
  values.append(
    element('dt', undefined, label),
    element('dd', technical ? 'technical-identity' : undefined, value ?? '—'),
  );
}

/**
 * A record's instant. The record detail is itself the Technical Identity Layer, reached by a deliberate
 * click, so it gains no disclosure of its own (the survey judged it conforming); the exact instant rides
 * inside the row beside the absolute local reading V2-UX-COPY-011 requires of a durable receipt.
 */
function appendRecordInstant(values: HTMLElement, label: string, iso: string): void {
  values.append(element('dt', undefined, label), instantValue(iso));
}

function editorialRecordLabel(record: BookRecordPresentation): string {
  if (technicalLayerVisible) return record.label;
  switch (record.kind) {
    case 'source': return '来源文件';
    case 'import-record': return '稿件导入记录';
    case 'source-import-record': return '资料导入记录';
    case 'manuscript-reimport-record': return '重新导入记录';
    case 'book': return '图书';
    case 'manuscript': return '稿件';
    case 'revision': return '稿件版本';
    case 'workflow': return '工作进度';
  }
}

function recordPresentation(record: BookRecordPresentation): HTMLElement {
  const detail = element('section', 'source-card record-detail');
  detail.dataset['recordKind'] = record.kind;
  detail.append(element('h3', undefined, editorialRecordLabel(record)));
  const values = element('dl');
  switch (record.kind) {
    case 'book':
      appendRecordField(values, '图书 ID', record.bookId, true);
      appendRecordField(values, '稳定标识', record.stableIdentity, true);
      appendRecordField(values, '书名', record.title);
      appendRecordField(values, '内部编号', record.internalNumber);
      appendRecordInstant(values, '创建时间', record.createdAt);
      appendRecordField(values, '编辑维度集 ID', record.dimensionSetId, true);
      appendRecordField(values, '编辑维度集摘要', record.dimensionSetDigest, true);
      break;
    case 'manuscript':
      appendRecordField(values, '稿件 ID', record.manuscriptId, true);
      appendRecordField(values, '所属图书 ID', record.bookId, true);
      appendRecordField(values, '关系', '主稿件');
      appendRecordInstant(values, '创建时间', record.createdAt);
      break;
    case 'revision':
      appendRecordField(values, '修订版 ID', record.revisionId, true);
      appendRecordField(values, '稿件 ID', record.manuscriptId, true);
      appendRecordField(values, '分支 ID', record.branchId, true);
      appendRecordField(values, '版本标签', record.revisionLabel);
      appendRecordField(values, '修订摘要', record.revisionDigest, true);
      appendRecordField(values, '来源版本 ID', record.sourceVersionId, true);
      appendRecordInstant(values, '创建时间', record.createdAt);
      break;
    case 'source':
      appendRecordField(values, '来源版本 ID', record.sourceVersionId, true);
      appendRecordField(values, '来源记录 ID', record.provenanceId, true);
      appendRecordField(values, '所属图书 ID', record.bookId, true);
      appendRecordField(values, '原文件名', record.displayName);
      appendRecordField(values, '格式', record.format);
      appendRecordField(values, '原文件 SHA-256', record.sourceDigest, true);
      // A retained original the product never parsed has no content, structure or parser identity,
      // so those rows are absent rather than empty (ADR 0072 §2).
      if (record.parserIdentity !== null) {
        appendRecordField(values, '内容摘要', record.contentDigest, true);
        appendRecordField(values, '结构摘要', record.structureDigest, true);
        appendRecordField(values, '解析器', record.parserIdentity, true);
      }
      // An original the product read through a converted DOCX names that object and its converter,
      // beside — never instead of — the original's own identity above (ADR 0072 §2).
      if (record.converterIdentity !== null) {
        appendRecordField(values, '工作表示 SHA-256', record.workingObjectDigest, true);
        appendRecordField(values, '转换器', record.converterIdentity, true);
      }
      appendRecordField(values, '取得方式', '本机文件选择器', true);
      appendRecordField(values, '处理边界', '本地 · 未调用 Provider', true);
      break;
    case 'workflow':
      appendRecordField(values, '工作流实例 ID', record.workflowInstanceId, true);
      appendRecordField(values, '所属图书 ID', record.bookId, true);
      appendRecordField(values, '稿件 ID', record.manuscriptId, true);
      appendRecordField(values, '当前阶段', record.currentPhase);
      appendRecordField(values, '实例状态', record.state);
      appendRecordField(values, 'AI7 投影', `${record.projection.id}@${record.projection.version}`, true);
      appendRecordField(values, 'AI7 投影摘要', record.projection.digest, true);
      appendRecordField(values, '原生 Profile', `${record.nativeProfile.id}@${record.nativeProfile.version}`, true);
      appendRecordField(values, '原生 Profile 摘要', record.nativeProfile.digest, true);
      break;
    case 'import-record':
      appendRecordField(values, '稿件导入记录 ID', record.importRecordId, true);
      appendRecordField(values, '原子提交 ID', record.commitId, true);
      appendRecordField(values, '所属图书 ID', record.bookId, true);
      appendRecordField(values, '稿件 ID', record.manuscriptId, true);
      appendRecordField(values, '来源版本 ID', record.sourceVersionId, true);
      appendRecordField(values, '导入保真审阅 ID', record.fidelityReviewId, true);
      appendRecordField(
        values,
        '保真结果',
        fidelityOutcomeLabel(record.fidelityOutcome),
      );
      appendRecordField(values, '导入降级决定 ID', record.degradationDecisionId, true);
      appendRecordField(values, '结果修订版 ID', record.resultingRevisionId, true);
      appendRecordField(values, '来源记录 ID', record.provenanceId, true);
      appendRecordInstant(values, '导入时间', record.importedAt);
      break;
    case 'source-import-record':
      appendRecordField(values, '来源导入记录 ID', record.sourceImportRecordId, true);
      appendRecordField(values, '原子提交 ID', record.commitId, true);
      appendRecordField(values, '所属图书 ID', record.bookId, true);
      appendRecordField(values, '来源版本 ID', record.sourceVersionId, true);
      appendRecordField(values, '来源记录 ID', record.provenanceId, true);
      appendRecordField(values, '目标类型', record.targetKind === 'new-book' ? '新建图书' : '现有图书');
      appendRecordField(
        values,
        technicalWords('来源版本结果', '来源文件'),
        technicalWords(record.sourceVersionDisposition === 'reused-same-book' ? '复用已明确选择的同图书来源版本' : '创建图书拥有的新来源版本', record.sourceVersionDisposition === 'reused-same-book' ? '使用已导入的文件' : '导入新文件'),
      );
      // The boundary claims a parse only where one happened, and says so when a converter did it (ADR 0072 §2; Issue #583).
      appendRecordField(values, '保留边界', record.retainedBoundary.label.replace(/^保留/, ''), true);
      appendRecordField(values, technicalWords('保留文件名', '文件名'), record.retainedBoundary.displayName);
      appendRecordField(values, technicalWords('保留格式', '格式'), record.retainedBoundary.format);
      appendRecordField(values, '保留字节数', String(record.retainedBoundary.sourceBytes), true);
      appendRecordField(values, '保留文件 SHA-256', record.retainedBoundary.sourceSha256, true);
      if (record.retainedBoundary.contentDigest !== null && record.retainedBoundary.structureDigest !== null) {
        appendRecordField(values, '保留内容摘要', record.retainedBoundary.contentDigest, true);
        appendRecordField(values, '保留结构摘要', record.retainedBoundary.structureDigest, true);
      }
      appendRecordField(values, '记录摘要', record.recordDigest, true);
      appendRecordInstant(values, '导入时间', record.importedAt);
      break;
    case 'manuscript-reimport-record':
      appendRecordField(values, '稿件重新导入记录 ID', record.reimportRecordId, true);
      appendRecordField(values, '原子提交 ID', record.commitId, true);
      appendRecordField(values, '所属图书 ID', record.bookId, true);
      appendRecordField(values, '稿件 ID', record.manuscriptId, true);
      appendRecordField(values, '来源版本 ID', record.sourceVersionId, true);
      appendRecordField(values, '来源记录 ID', record.provenanceId, true);
      appendRecordField(values, '前一修订版 ID', record.previousRevisionId, true);
      appendRecordField(values, '结果修订版 ID', record.resultingRevisionId, true);
      appendRecordField(values, '结果', record.resultLabel);
      appendRecordField(values, '来源关系', record.lineageLabel, true);
      appendRecordField(values, '来源关系版本 ID', record.lineageSourceVersionId, true);
      appendRecordField(values, '比较方式', record.comparisonKind === 'three-way' ? '三方比较' : '两方比较', true);
      appendRecordField(values, '比较摘要', record.comparisonDigest, true);
      appendRecordField(values, '解决摘要', record.resolutionDigest, true);
      appendRecordField(values, '导入保真审阅 ID', record.fidelityReviewId, true);
      appendRecordField(values, '保真结果', fidelityOutcomeLabel(record.fidelityOutcome));
      appendRecordField(values, '导入降级决定 ID', record.degradationDecisionId, true);
      appendRecordField(values, '记录摘要', record.recordDigest, true);
      appendRecordInstant(values, '导入时间', record.importedAt);
      break;
  }
  detail.append(values);
  if (record.kind === 'manuscript-reimport-record' && record.groups.count > 0) {
    // The rows the editor resolved, each with its verb (Issue #412, S63), and the marks that could not follow.
    const rows = element('ul', 'degradation-list reimport-record-groups');
    for (const group of record.groups.items) {
      const row = element('li', undefined, `第 ${group.ordinal} 处 · ${group.verbLabel} · ${reimportRangeLine(group.currentFrom, group.currentTo, group.stagedFrom, group.stagedTo)}${group.chapterLabel === null ? '' : ` · 「${group.chapterLabel}」`}`);
      row.dataset['reimportGroupVerb'] = group.verb;
      rows.append(row);
    }
    const unlisted = record.markOutcomes.unfollowed - record.markOutcomes.items.length;
    const groupsHeading = element('h4', undefined, `章节对应 · ${record.groups.count} 处`);
    groupsHeading.append(' · ', element('span', undefined, `标记：${record.markOutcomes.followed} 条已跟随，${record.markOutcomes.unfollowed} 条未能跟随${unlisted > 0 ? `；另有 ${unlisted} 条未列出` : ''}。`));
    detail.append(groupsHeading, rows);
    // Each mark that could not follow, as the landing notice listed it: set aside for good, so the record is where it is read later.
    if (record.markOutcomes.items.length > 0) {
      const unfollowed = element('ul', 'degradation-list reimport-record-unfollowed');
      for (const item of record.markOutcomes.items) {
        const entry = element('li', undefined, reimportUnfollowedLine(item));
        entry.dataset['reimportRecordUnfollowedMarkId'] = item.markId;
        unfollowed.append(entry);
      }
      detail.append(unfollowed);
    }
  }
  if (record.kind === 'import-record' || record.kind === 'manuscript-reimport-record') {
    const fidelity = element('details', 'degradation-disclosure');
    fidelity.append(element('summary', undefined, fidelityDisclosureSummary(record.fidelityCategories)));
    const categories = element('ul', 'degradation-list');
    for (const category of record.fidelityCategories) {
      categories.append(element(
        'li',
        undefined,
        `${category.label} · ${category.statusLabel} · ${category.count} 项 · ${fidelityDetailText(category.detail)}`,
      ));
    }
    fidelity.append(categories);
    detail.append(fidelity);
    if (record.degradationDecision) {
      const acceptedDisclosure = element('details', 'degradation-disclosure');
      acceptedDisclosure.append(element('summary', undefined, `${record.degradationDecision.summaryLabel} · 查看受影响类别、示例与导出后果`));
      const accepted = element('ul', 'degradation-list');
      for (const item of record.degradationDecision.acceptedItems) {
        const category = record.fidelityCategories.find((candidate) => candidate.key === item.categoryKey);
        if (!category) throw new Error('AI7_IMPORT_RESULT_INVALID');
        const row = element('li', undefined, `${item.label} · ${item.count} 项 · ${fidelityDetailText(category.detail)}`);
        row.dataset['degradationCategory'] = item.categoryKey;
        row.dataset['degradationCount'] = String(item.count);
        accepted.append(row);
      }
      acceptedDisclosure.append(accepted);
      detail.append(acceptedDisclosure);
    }
  }
  if (record.kind === 'source-import-record' && technicalLayerVisible) {
    detail.append(listSection('不会做', record.namedNonEffects));
  }
  if (record.kind === 'revision') {
    const openRevision = button(technicalWords('打开此历史修订版', '打开这份历史稿件'), 'secondary', async () => {
      openRevision.disabled = true;
      setStatus(technicalWords('正在路由到精确历史修订版…', '正在打开历史稿件…'), 'busy');
      try {
        await requestBookWorkbenchRoute({ kind: 'revision', revisionId: record.revisionId });
      } catch (error) {
        openRevision.disabled = false;
        setStatus(rendererErrorMessage(error, technicalWords('无法打开精确历史修订版。', '无法打开这份历史稿件。')), 'error');
      }
    });
    openRevision.dataset['openRevisionId'] = record.revisionId;
    const actions = element('div', 'button-row');
    actions.append(openRevision);
    detail.append(actions);
  }
  return detail;
}

  return { recordPresentation, editorialRecordLabel };
}
