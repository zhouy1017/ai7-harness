import type { DatabaseSync } from 'node:sqlite';
import type { NativeWebPageIdentity } from '../../shared/native-source-link.js';
import type { SearchSuggestionsIdentity } from '../../shared/protocol/search-suggestions.js';
import type { RunReportNativeWebProjection } from '../../shared/protocol/native-web.js';
import { canonicalPublicUrl } from '../provider/platform-tools.js';
import { isRecord, parseCanonicalJson, requireAnalysis, sha256Hex } from './canonical.js';
import { runReportDigest, type RunReportRecord } from './run-report.js';

/**
 * One step of one sealed Run Report (ADR 0110, Issue #1771), or `undefined` for a place it does not hold. The Book, the Run and
 * the report's digest must all be the recorded ones, and the request supplies only the place.
 */
function sealedStep(db: DatabaseSync, identity: SearchSuggestionsIdentity): RunReportNativeWebProjection['steps'][number] | undefined {
  const row = db.prepare(`SELECT o.canonical_json, o.sha256 FROM analysis_task_outcomes o JOIN analysis_task_intents t ON t.task_intent_id = o.task_intent_id
    WHERE o.run_record_id = ? AND t.book_id = ?`).get(identity.runRecordId, identity.bookId);
  requireAnalysis(row !== undefined, 'NATIVE_WEB_REPORT_NOT_FOUND', '这本书里没有这次运行的报告。');
  const json = String(row.canonical_json);
  const outcome = parseCanonicalJson(json);
  const report = isRecord(outcome) && isRecord(outcome.report) ? outcome.report as unknown as RunReportRecord : null;
  requireAnalysis(report !== null, 'NATIVE_WEB_REPORT_NOT_FOUND', '这本书里没有这次运行的报告。');
  const digest = runReportDigest(report);
  requireAnalysis(sha256Hex(json) === row.sha256 && digest === (outcome as Record<string, unknown>).reportDigest, 'ANALYSIS_RECORD_INVALID', '运行报告与其记录的摘要不一致。');
  requireAnalysis(digest === identity.reportDigest, 'NATIVE_WEB_REPORT_STALE', '运行报告已经更新，请重新打开后再试。');
  return report.nativeWeb?.steps[identity.step];
}

/** The address of one page the model's own web tools listed. A provider's redirect and a data feed are never an address to open. */
export function nativePageAddress(db: DatabaseSync, identity: NativeWebPageIdentity): string {
  const source = sealedStep(db, identity)?.sources[identity.source];
  requireAnalysis(source !== undefined, 'NATIVE_WEB_SOURCE_NOT_FOUND', '这份运行报告里没有这条网页来源。');
  // The search tools' own rule for a public page, read again on the record.
  requireAnalysis(source.kind === 'page' && source.url !== null && canonicalPublicUrl(source.url) !== null, 'NATIVE_WEB_SOURCE_NOT_PAGE', '这条来源没有可以打开的网页地址。');
  return source.url;
}

/** Google's Search Suggestions of one step, exactly as recorded. For the main process alone, which draws them apart from every window. */
export function searchSuggestionsMarkup(db: DatabaseSync, identity: SearchSuggestionsIdentity): string {
  const suggestions = sealedStep(db, identity)?.searchSuggestions;
  requireAnalysis(suggestions?.state === 'provided', 'NATIVE_WEB_SUGGESTIONS_NOT_FOUND', '这一步没有搜索建议。');
  return suggestions.html;
}
