import type { DatabaseSync } from 'node:sqlite';
import type { NativeWebPageIdentity } from '../../shared/native-source-link.js';
import { canonicalPublicUrl } from '../provider/platform-tools.js';
import { isRecord, parseCanonicalJson, requireAnalysis, sha256Hex } from './canonical.js';
import { runReportDigest, type RunReportRecord } from './run-report.js';

/**
 * The address of one page the model's own web tools listed, read back from the sealed Run Report (ADR 0110, Issue #1771). The
 * Book, the Run and the report's digest must all be the recorded ones, and the request supplies only the place. A provider's
 * redirect and a data feed are never an address to open.
 */
export function nativePageAddress(db: DatabaseSync, identity: NativeWebPageIdentity): string {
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
  const source = report.nativeWeb?.steps[identity.step]?.sources[identity.source];
  requireAnalysis(source !== undefined, 'NATIVE_WEB_SOURCE_NOT_FOUND', '这份运行报告里没有这条网页来源。');
  // The search tools' own rule for a public page, read again on the record.
  requireAnalysis(source.kind === 'page' && source.url !== null && canonicalPublicUrl(source.url) !== null, 'NATIVE_WEB_SOURCE_NOT_PAGE', '这条来源没有可以打开的网页地址。');
  return source.url;
}
