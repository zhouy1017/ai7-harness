import { SOURCE_TRANSLATION_LABEL } from './protocol.js';
import type { ReviewReportFindingEntry } from './protocol/review.js';
import type { ReviewFindingWritten } from './protocol/review-runs.js';
import type { EvidenceSourceCardProjection, ResearchEvidenceProjection, ReviewEvidenceSource, ReviewFindingCountsProjection, ReviewQuotationProjection } from './protocol.js';
import { QUOTATION_CHECK_LABEL, QUOTATION_CONTEXT_LABEL, QUOTATION_WITHHELD, quotationLine } from './quotation-wording.js';

/**
 * The words a 审阅报告 is written in (V2-UX-REV-009), on screen and in the file it exports to (Issue #500, S64b
 * part 2; ADR 0079 §3.4): one owner, so the exported report says exactly what 审阅 shows. The renderer's labels
 * re-export them; the service's report writer lays them out.
 */

export const BOOK_FINDINGS_VERSION_CHANGED = '待办汇总已变化，请重新读取。';

export const REVIEW_REPORT_HEADING = '审阅报告';
export const REVIEW_REPORT_NO_MUST_ITEMS = '没有必须处理的事项。';
export const REVIEW_REPORT_OVERVIEW_COLUMNS = ['类别', '状态', '发现'] as const;

/** The findings page confirms a count, never hundreds of repeated quotation lines, and says which rows it leaves out and why. */
export function bookFindingsBatchSentence(count: number, filtered: boolean, held = 0): string | null {
  return count === 0 ? null : `将把${filtered ? '当前筛选下的' : '所列'} ${count} 条修改建议写入稿件。`
    + (held === 0 ? '' : `另有 ${held} 条已采纳过修正，不能再应用原建议，不在其中。`);
}

/**
 * The Decision Layer's form of an instant (V2-UX-LAYER-004): absolute local date and time, 24-hour, to
 * the second. It never replaces the exact instant, which sits beside it in the technical layer; an
 * unparsable value is returned as it came, because inventing a time is worse than showing a raw one.
 * `hourCycle` is stated rather than `hour12: false`, which reports midnight as hour 24 in some locales.
 */
export function localInstantLabel(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return at.toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
}

/**
 * The day an editor tells one dated thing from another by (Issue #1531): `11 月 16 日`, with the year only when it is not
 * this year, in this computer's time zone.
 */
export function localDayLabel(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return `${at.getFullYear() === now.getFullYear() ? '' : `${at.getFullYear()} 年 `}${at.getMonth() + 1} 月 ${at.getDate()} 日`;
}

/** The ordinary mode's one day-and-time form (Issue #1531, review S7): `11 月 16 日 09:05`. */
export function localDayTimeLabel(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return `${localDayLabel(iso, now)} ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
}

/** Findings by severity and by status, each counted once in both. */
export function reviewCountsLine(counts: ReviewFindingCountsProjection): string {
  return `必须处理 ${counts.must} · 建议处理 ${counts.should} · 提示 ${counts.note} · 待处理 ${counts.pending} · 已处理 ${counts.handled} · 已忽略 ${counts.ignored}`;
}

export function reviewReportVersionLine(version: number, generatedAtLabel: string): string {
  return `第 ${version} 版 · 生成于 ${generatedAtLabel}`;
}

/** Older OpenCode Go runs recorded the model ID. Preserve variants, route labels and any effort suffix. */
export function recordedModelName(label: string): string {
  return label.replace(/(^|[、\s])kimi-k3(?=$|[@、\s。；])/gu, '$1Kimi K3');
}

/** Keep a named historic revision verbatim. */
export function reviewDraftLabel(revision: string): string {
  return revision.replace(/^r(\d+)$/iu, '第 $1 稿');
}

export function chapterParagraph(title: string, ordinal: number): string {
  return `${title}｜段落 ${ordinal}`;
}

export function reportLocation(entry: Pick<ReviewReportFindingEntry, 'chapterTitle' | 'paragraphOrdinal' | 'locationLabel'> & { chapterLabel?: string }): string {
  if (entry.chapterTitle && entry.paragraphOrdinal != null) return chapterParagraph(entry.chapterTitle, entry.paragraphOrdinal);
  const chapter = entry.paragraphOrdinal === undefined && entry.chapterLabel ? `${entry.chapterLabel} · ` : '';
  return (chapter + entry.locationLabel).replaceAll('内容块', '段落');
}

/** A merged finding can cover several must-items. Older or paged reports may only have an absolute place. */
export function reportLocationIndex(entries: readonly ReviewReportFindingEntry[] = []): Map<string, string> {
  const locations = new Map<string, string>();
  for (const entry of entries) {
    const label = reportLocation(entry);
    for (const id of entry.findingIds) locations.set(id, label);
  }
  return locations;
}

export function reviewReportMustItemLine(item: { categoryLabel: string; locationLabel: string; quote: string; quotation?: ReviewQuotationProjection; note: string; statusLabel: string }, place = reportLocation(item)): string {
  const words = item.quote === '' ? QUOTATION_WITHHELD : `「${item.quote}」${item.quotation?.level === 'candidates' ? '（待选位置）' : ''}`;
  return `${item.categoryLabel} · ${place} · ${words} · ${item.note} · ${item.statusLabel}`;
}

export function reviewReportExcludedLine(excluded: number): string {
  return excluded === 0 ? '列出的发现都已在稿件上定位' : `另有 ${excluded} 条无法在稿件上定位，没有列为发现`;
}

/** One recorded version of a 审阅报告 as an export names it: in its file name, its card and its record. */
export function reportExportLabel(runLabel: string, version: number): string {
  return `审阅报告 · ${runLabel}审阅 · 第 ${version} 版`;
}

export function reviewReportConfigurationLine(version: string): string {
  return `审阅配置第 ${version} 版`;
}

/** 附录: what a category applied — its guideline documents and its 工序, each with its version (REV-009, REV-012). */
export function reviewReportAppendixLine(category: {
  label: string;
  guidelineDocuments: ReadonlyArray<{ issuer: string; title: string; version: string }>;
  procedure: { title: string; version: string };
}): string {
  const documents = category.guidelineDocuments.length === 0
    ? '没有规范文件'
    : category.guidelineDocuments.map((document) => `${document.issuer} · ${document.title}（第 ${document.version} 版）`).join('、');
  return `${category.label}：${documents}；工序：${category.procedure.title}（第 ${category.procedure.version} 版）`;
}

// ---- a factual finding's sources (ADR 0095 §5; Issue #1174) ---------------------------------------------------

export const REVIEW_REPORT_STATISTICS_CHAPTER = '章节';
export const REVIEW_REPORT_TOTAL = '合计';

/** 概览表's line for the whole Run in a /2 record. */
export function reviewReportTotalsLine(counts: ReviewFindingCountsProjection): string {
  return `全部发现：${reviewCountsLine(counts)}`;
}
export const FINDING_EVIDENCE_HEADING = '来源';
export const FINDING_EVIDENCE_SNIPPET = '摘录';
export const FINDING_EVIDENCE_IN_BOOK = '书内资料';

/**
 * The sources a factual finding's card and its 审阅报告 row list: the result's own source cards less the ones the editor
 * excluded, each joined by `evidenceId` to the retained row 来源与证据 archives for its 来源译文. Only an exact excerpt is
 * quoted (EVID-004); the note is the card's own check state and relation. Pure, so the card and the file say the same.
 */
export function findingEvidenceSources(cards: ReadonlyArray<EvidenceSourceCardProjection>, retained: ReadonlyArray<ResearchEvidenceProjection>): ReviewEvidenceSource[] {
  const rows = new Map(retained.map((record) => [record.evidenceId, record] as const));
  return cards.filter((card) => card.excluded !== true).map((card) => {
    const row = card.evidenceId === null ? undefined : rows.get(card.evidenceId);
    const url = card.sourceKind === 'web' ? card.sourceRef : null;
    let host: string | null = null;
    try { host = url === null ? null : new URL(url).hostname; } catch { host = url; }
    return {
      name: card.title?.trim() || row?.sourceTitle?.trim() || host || FINDING_EVIDENCE_IN_BOOK,
      url,
      snippet: card.excerpt,
      translation: row?.translation?.state === 'translated' ? row.translation.text : null,
      note: `${card.checkLabel} · ${card.relation}`,
      evidenceId: card.evidenceId,
    };
  });
}

/** A merged 发现详单 row's heading: its categories, severity and status, then where it stands. */
export function reviewReportFindingHeading(index: number, entry: { categoryLabels: ReadonlyArray<string>; severityLabel: string; statusLabel: string }): string {
  return `第 ${index} 条 · ${entry.categoryLabels.join('、')} · ${entry.severityLabel} · ${entry.statusLabel}`;
}

export const REVIEW_ADOPTED_LABEL = '采用情况';
/** Where the words the editor decided on came from, as the card and the report both say it (#1958 B1). */
export function reviewWordingSource(written: Pick<ReviewFindingWritten, 'from' | 'model'>): string {
  return written.from === 'trial' ? `来自换模型试读${written.model === undefined ? '' : `（${written.model}）`}` : written.from === 'revision' ? '来自反馈里的修正' : '由编辑改定';
}
/** The report's own line where the words are not the suggestion's: what was done, whose words they are and what AI7 had proposed. */
export function reviewAdoptedLine(written: ReviewFindingWritten, applied: boolean, suggested: string | null): string {
  return `${applied ? '已写进稿件' : '编辑已接受，尚未写进稿件'}，${reviewWordingSource(written)}。${suggested === null ? '' : suggested === '' ? 'AI7 原来建议删去这段文字。' : `AI7 原来建议改为「${suggested}」。`}`;
}

/** The lines under a 发现详单 row's heading: place, quotation, suggested text when there is one, and reason. */
export function reviewReportFindingLines(entry: { chapterTitle?: string; paragraphOrdinal?: number | null; chapterLabel: string; locationLabel: string; quote: string; quotation?: ReviewQuotationProjection; suggestedText: string | null; adopted?: string; reason: string }): string[] {
  const check = entry.quotation === undefined ? null : quotationLine(entry.quotation);
  return [
    reportLocation(entry),
    entry.quote === '' ? `引文：${QUOTATION_WITHHELD}` : `引文：「${entry.quote}」`,
    ...(check === null ? [] : [`${QUOTATION_CHECK_LABEL}：${check}`]),
    ...(entry.quotation?.context === undefined ? [] : [`${QUOTATION_CONTEXT_LABEL}：${entry.quotation.context}`]),
    ...(entry.suggestedText === null ? [] : [`${entry.adopted === undefined ? '建议改为' : '改为'}：${entry.suggestedText.length === 0 ? '（删去）' : `「${entry.suggestedText}」`}`]),
    ...(entry.adopted === undefined ? [] : [`${REVIEW_ADOPTED_LABEL}：${entry.adopted}`]),
    `理由：${entry.reason}`,
  ];
}

/** 「另有 3 条发现未列入详单；每一条仍在审阅的卡片上。」, or `null` when every row is listed. */
export function reviewReportOmittedLine(omitted: number): string | null {
  return omitted === 0 ? null : `另有 ${omitted} 条发现未列入详单；每一条仍在审阅的卡片上。`;
}

/** A source's words after its name: the verification note, its excerpt and its 来源译文. */
export function findingEvidenceLines(source: ReviewEvidenceSource): string[] {
  return [
    source.note,
    ...(source.snippet === null ? [] : [`${FINDING_EVIDENCE_SNIPPET}：「${source.snippet}」`]),
    ...(source.translation === null ? [] : [`${SOURCE_TRANSLATION_LABEL}：${source.translation}`]),
  ];
}
