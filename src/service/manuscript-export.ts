import { markWording } from './review/mark-wording.js';
import { appendOnly } from './append-only.js';
import type { AnalysisError } from './analysis/baseline-analysis-store.js';
import { StoreError } from './store-records.js';
import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, open, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import {
  DEFAULT_MANUSCRIPT_EXPORT_OPTIONS,
  MAX_EXPORT_DESTINATION_CODE_UNITS,
  MAX_EXPORT_RECORDS_LISTED,
  type ApproveManuscriptExportInput,
  type ExportFidelityRowProjection,
  type InspectManuscriptExportReceiptInput,
  type ManuscriptExportDisposition,
  type ManuscriptExportFormat,
  type ManuscriptExportFormatProjection,
  type ManuscriptExportOptions,
  type ManuscriptExportPreparationProjection,
  type ManuscriptExportReceiptProjection,
  type ManuscriptExportReviewProjection,
  type ManuscriptExportStageProjection,
  type ManuscriptExportTargetInput,
  type ManuscriptExportTargetProjection,
  type PrepareManuscriptExportInput,
  type ReviewManuscriptExportInput,
  type ReviewReportRecord,
  type StageManuscriptExportInput,
} from '../shared/protocol.js';
import { ensureCanonicalDataDirectory } from '../shared/data-root.js';
import { reportExportLabel } from '../shared/report-wording.js';
import { DIGEST_PATTERN, UUID_PATTERN, canonicalJson, canonicalRecord, hasExactKeys, isRecord, parseCanonicalJson, sha256Hex } from './analysis/canonical.js';
import { documentTypeLabel, readersReportDocumentType } from './production-document-types.js';
import { WRITING_DRAFT_PARSER_IDENTITY } from './writing-tasks.js';
import type { ManuscriptCheckpointBinding, ManuscriptCheckpointProgress, ManuscriptCheckpointPurpose } from './bounded-manuscript.js';
import {
  DOCX_EXPORT_WRITER_IDENTITY,
  WORD_DOCX_EXPORT_WRITER_IDENTITY,
  DocxExportError,
  EDITOR_AUTHOR_LABEL,
  EDITOR_NOTE_AUTHOR_LABEL,
  renderDocxExport,
  exportRetentionDisclosure,
  isWordMappedDocxSource,
  type DocxExportBlock,
  type DocxExportInput,
  type DocxExportMark,
  type DocxExportResult,
  type DocxExportSource,
  type DocxExportSourceRow,
  wordMappedDocxSource,
  type WordMappedDocxSource,
} from './docx-export.js';
import { WORD_DOCX_PARSER_IDENTITY, compileWordTrackedDocxBytes, type WordTrackedCompilation } from './docx.js';
import { revisionNoteSources } from './manuscript/note-blocks.js';
import { readWordImportChoiceRecord, readWordParentSourcePin, requireWordRevisionSource,
  requireWordManuscriptSourceSegments, wordCompilationForReadings, WORD_EXTRACTOR_IDENTITY } from './import-retention.js';
import { ReviewQuotations } from './review/review-quotation.js';
import { REPORT_EXPORT_WRITER_IDENTITIES, renderReportExport, type ReportExportInput } from './report-export.js';
import { MARKDOWN_EXPORT_WRITER_IDENTITY, PDF_EXPORT_WRITER_IDENTITY, renderMarkdownExport, renderPdfHtmlExport } from './text-export.js';
import { schemaHas } from './statement-cache.js';

/**
 * Local export of a Manuscript version to DOCX (Issue #413, plan slice S64; External Export Policy v2; ADR 0038,
 * ADR 0039, ADR 0079 §3; V2-UX-EXP-007 to EXP-024).
 *
 * Schema revision 29 holds the generic export ledger, three append-only relations whose every row carries its
 * canonical JSON and digest, so a later slice exports a Production Document version, a 图书交付包 or a Report
 * through the same records (the five target kinds of the policy):
 *
 * - `export_preparations`: one frozen Local Export Preparation per file — the exact target and its revision,
 *   the format, the options, the Export Fidelity Review, the file name, the final local path exactly as the
 *   system dialog returned it, create or replace, the payload digest and the policy — recorded only after the
 *   destination was chosen. Its `effect_intent_id` is the stable identity of the Effect Intent it binds.
 * - `export_approvals`: the editor's one exact approval of one unchanged preparation, `按上述方式导出`.
 * - `export_receipts`: what the approved write came to — `created` or `replaced`, verified, with the file's
 *   bytes and digest (the Effect Receipt), or a classified outcome: `failed` when nothing at the destination
 *   changed, `ambiguous` when AI7 cannot tell. An approval with no receipt at all is an interrupted write, and
 *   reads `结果待确认` too. Nothing retries by itself (EXP-021).
 *
 * The file is written atomically in the destination's own folder: staged beside it under a name no one could
 * take for the result, synced and verified, then published under the chosen name and verified again. A `create`
 * takes the name with a hard link, which fails when a file appeared there meanwhile; a volume with no hard links
 * has no way to take a name without possibly writing over another program's file, so a `create` there is refused
 * with `EXPORT_CREATE_UNSUPPORTED` and nothing changes. A `replace` renames over exactly the file the dialog
 * resolved: the preparation records that file's size and digest, and the approval and the moment before the
 * rename both check it, so a file put there since is never overwritten (`EXPORT_TARGET_CHANGED`). Cancelling
 * before the approval creates nothing but the preparation (EXP-020). Nothing is sent anywhere (EXP-015).
 *
 * The storage baseline (#1634) creates the three relations once, with every other, when it builds an
 * empty store (`createStoreAtBaseline`); an open checks them exactly and creates nothing.
 */
const TARGET_KINDS = "'manuscript-revision', 'milestone-version', 'production-document-version', 'book-delivery-package-version', 'report', 'database-export-package'";

export const EXPORT_LEDGER_SCHEMA_SQL = {
  export_preparations: `CREATE TABLE export_preparations (
  preparation_id TEXT PRIMARY KEY,
  effect_intent_id TEXT NOT NULL UNIQUE,
  book_id TEXT NOT NULL REFERENCES books(book_id),
  target_kind TEXT NOT NULL CHECK(target_kind IN (${TARGET_KINDS})),
  target_id TEXT NOT NULL,
  revision_id TEXT REFERENCES manuscript_revisions(revision_id),
  revision_digest TEXT CHECK(revision_digest IS NULL OR length(revision_digest) = 64),
  format TEXT NOT NULL CHECK(format IN ('docx', 'pdf', 'markdown')),
  options_json TEXT NOT NULL,
  fidelity_json TEXT NOT NULL,
  degraded INTEGER NOT NULL CHECK(degraded IN (0, 1)),
  review_digest TEXT NOT NULL CHECK(length(review_digest) = 64),
  file_name TEXT NOT NULL CHECK(length(file_name) BETWEEN 1 AND 255),
  destination TEXT NOT NULL CHECK(length(destination) BETWEEN 1 AND 1024),
  disposition TEXT NOT NULL CHECK(disposition IN ('create', 'replace')),
  payload_sha256 TEXT NOT NULL CHECK(length(payload_sha256) = 64),
  payload_bytes INTEGER NOT NULL CHECK(payload_bytes > 0),
  policy_id TEXT NOT NULL CHECK(policy_id = 'external-export-policy'),
  policy_version TEXT NOT NULL CHECK(policy_version = 'v2'),
  created_at TEXT NOT NULL,
  canonical_json TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
  CHECK((target_kind IN ('manuscript-revision', 'milestone-version')) = (revision_id IS NOT NULL AND revision_digest IS NOT NULL))
) STRICT`,
  export_approvals: `CREATE TABLE export_approvals (
  approval_id TEXT PRIMARY KEY,
  preparation_id TEXT NOT NULL UNIQUE REFERENCES export_preparations(preparation_id),
  effect_intent_id TEXT NOT NULL UNIQUE,
  payload_sha256 TEXT NOT NULL CHECK(length(payload_sha256) = 64),
  actor TEXT NOT NULL CHECK(actor = '本机编辑'),
  interaction TEXT NOT NULL CHECK(interaction = 'export-as-stated'),
  approved_at TEXT NOT NULL,
  canonical_json TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK(length(sha256) = 64)
) STRICT`,
  export_receipts: `CREATE TABLE export_receipts (
  receipt_id TEXT PRIMARY KEY,
  preparation_id TEXT NOT NULL UNIQUE REFERENCES export_preparations(preparation_id),
  approval_id TEXT NOT NULL UNIQUE REFERENCES export_approvals(approval_id),
  outcome TEXT NOT NULL CHECK(outcome IN ('created', 'replaced', 'ambiguous', 'failed')),
  final_path TEXT NOT NULL CHECK(length(final_path) BETWEEN 1 AND 1024),
  byte_length INTEGER CHECK(byte_length IS NULL OR byte_length > 0),
  file_sha256 TEXT CHECK(file_sha256 IS NULL OR length(file_sha256) = 64),
  failure_code TEXT,
  recorded_at TEXT NOT NULL,
  canonical_json TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
  CHECK((outcome IN ('created', 'replaced')) = (byte_length IS NOT NULL AND file_sha256 IS NOT NULL)),
  CHECK((outcome IN ('ambiguous', 'failed')) = (failure_code IS NOT NULL))
) STRICT`,
} as const;

/** Every export relation is a ledger: a row is appended once and never rewritten or removed. */
export const EXPORT_LEDGER_TRIGGER_SQL: Readonly<Record<string, string>> = appendOnly({
  export_preparations: 'EXPORT_LEDGER_IMMUTABLE',
  export_approvals: 'EXPORT_LEDGER_IMMUTABLE',
  export_receipts: 'EXPORT_LEDGER_IMMUTABLE',
});

export class ExportLedgerError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'ExportLedgerError';
  }
}

function requireExport(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new ExportLedgerError(code, message);
}

// ---- words ----------------------------------------------------------------------------------------

/** The low-ceremony state of a current revision whose unsaved edits are saved for the export (V2-UX-TASK-040). */
export const EXPORT_CHECKPOINT_PURPOSE = 'Export Input / 导出输入' as const;
/** Why a mapped document was written fresh: its original binds WordprocessingML to no prefix, which AI7 cannot restore in place. */
export const EXPORT_UNPREFIXED_RESTORATION_LINE = '原文件的 XML 写法 AI7 无法在原处恢复，导出按稿件文字重新生成 DOCX。';
export const EXPORT_OUTCOME_LABELS = {
  exported: '已导出到所选位置',
  ambiguous: '结果待确认',
  failed: '未能导出',
} as const;
export const EXPORT_DISPOSITION_LABELS: Readonly<Record<ManuscriptExportDisposition, string>> = {
  create: '新建文件',
  replace: '替换所选位置的同名文件',
};
export const EXPORT_FORMATS: ReadonlyArray<ManuscriptExportFormatProjection> = [
  { format: 'docx', label: 'DOCX', available: true, note: '主要可编辑格式：可在 Word 中继续修改，批注与修订按下面的选项写出。', fallback: false },
  // Issue #500 (S64b; EXP-005, EXP-006): PDF, optional, and Markdown only as the 备用格式 — never in place of a DOCX, and
  // offered under its own secondary disclosure rather than as a peer of the other two.
  { format: 'pdf', label: 'PDF', available: true, note: '可选 · 固定版式，适合阅读与打印；不能继续编辑，也不能导回 AI7。', fallback: false },
  { format: 'markdown', label: 'Markdown（备用格式）', available: true, note: '备用格式 · 只写出文字与标题层级，用于迁移或留底。', fallback: true },
];
export const EXPORT_DOCX_LINE = 'DOCX 可在 Word 中继续编辑；稿件本身和稿件上的标记不会因为导出而改变。';
/** What PDF and Markdown promise (V2-UX-EXP-009), before any approval. */
export const EXPORT_PDF_LINE = 'PDF 是固定版式：按稿件文字排成 A4 页面，适合阅读与打印，不能在 PDF 里继续修改，也不能导回 AI7；稿件本身和稿件上的标记不会因为导出而改变。';
export const EXPORT_MARKDOWN_LINE = 'Markdown 是备用格式：只写出文字与标题层级，批注写成脚注，修改建议写成 CriticMarkup 标记，其余内容不随导出；稿件本身和稿件上的标记不会因为导出而改变。';
const FORMAT_LINES: Readonly<Record<ManuscriptExportFormat, string>> = { docx: EXPORT_DOCX_LINE, pdf: EXPORT_PDF_LINE, markdown: EXPORT_MARKDOWN_LINE };
const FORMAT_EXTENSIONS: Readonly<Record<ManuscriptExportFormat, string>> = { docx: '.docx', pdf: '.pdf', markdown: '.md' };
const FORMAT_WRITERS: Readonly<Record<ManuscriptExportFormat, string>> = {
  docx: DOCX_EXPORT_WRITER_IDENTITY,
  pdf: PDF_EXPORT_WRITER_IDENTITY,
  markdown: MARKDOWN_EXPORT_WRITER_IDENTITY,
};

/** Closed Word preparation pins. Phase B connects these pure helpers to the existing plan/replay owner. */
export interface WordExportPreparationBinding {
  schema: 'ai7.export.word-source-binding/1';
  writer: string;
  format: ManuscriptExportFormat;
  sourceVersionId: string;
  parentSourcePinDigest: string;
  sourceDigest: string;
  workingObjectDigest: string | null;
  importCommitId: string;
  importChoiceDigest: string;
  mode: 'suggestions' | 'accepted-baseline';
  graphDigest: string;
  compilerIdentity: string;
  extractorIdentity: string;
  selectedReadingDigest: string;
  mappingAncestorRevisionId: string;
  orderedSegmentsDigest: string;
  revisionId: string;
  revisionDigest: string;
  marksDigest: string;
  optionsDigest: string;
}

export interface WordExportSourcePins {
  sourceVersionId: string;
  parentSourcePinDigest: string;
  workingObjectDigest: string | null;
  importCommitId: string;
  importChoiceDigest: string;
  mappingAncestorRevisionId: string;
  revisionId: string;
  revisionDigest: string;
}

/** One selected writer and one binding determine the Word input digest; legacy plans stay unchanged. */
export function planWordManuscriptExport(input: DocxExportInput, format: ManuscriptExportFormat, pins: WordExportSourcePins): {
  writer: string; binding: WordExportPreparationBinding; inputDigest: string;
} {
  const source = input.source;
  requireExport(isWordMappedDocxSource(source), 'EXPORT_RECORD_INVALID', 'Word 导出计划缺少其独立来源映射。');
  for (const id of [pins.sourceVersionId, pins.importCommitId, pins.mappingAncestorRevisionId, pins.revisionId]) {
    requireExport(UUID_PATTERN.test(id), 'EXPORT_RECORD_INVALID', 'Word 导出计划的来源或版本标识无效。');
  }
  for (const digest of [pins.parentSourcePinDigest, pins.importChoiceDigest, pins.revisionDigest, source.mapping.graphDigest,
    source.mapping.readingDigest, source.mapping.mappingDigest]) {
    requireExport(DIGEST_PATTERN.test(digest), 'EXPORT_RECORD_INVALID', 'Word 导出计划的固定摘要无效。');
  }
  requireExport(pins.workingObjectDigest === null || DIGEST_PATTERN.test(pins.workingObjectDigest), 'EXPORT_RECORD_INVALID', 'Word 工作对象摘要无效。');
  requireExport(sha256Hex(source.original) === source.mapping.graph.sourceDigest &&
    sha256Hex(canonicalJson(source.mapping.graph)) === source.mapping.graphDigest &&
    sha256Hex(canonicalJson(source.mapping.segments)) === source.mapping.mappingDigest,
  'EXPORT_RECORD_INVALID', 'Word 导出来源、图或有序映射与其摘要不一致。');
  const writer = format === 'docx' ? WORD_DOCX_EXPORT_WRITER_IDENTITY : FORMAT_WRITERS[format];
  const binding: WordExportPreparationBinding = { schema: 'ai7.export.word-source-binding/1', writer, format,
    ...pins, sourceDigest: source.mapping.graph.sourceDigest, mode: source.mapping.mode, graphDigest: source.mapping.graphDigest,
    compilerIdentity: source.mapping.graph.parserIdentity, extractorIdentity: source.mapping.graph.extractorIdentity,
    selectedReadingDigest: source.mapping.readingDigest, orderedSegmentsDigest: source.mapping.mappingDigest,
    marksDigest: sha256Hex(canonicalJson(input.marks)), optionsDigest: sha256Hex(canonicalJson(input.options)) };
  return { writer, binding, inputDigest: canonicalRecord({ schema: 'ai7.export.word-input/1', binding, title: input.title }).digest };
}

/** Replay compares the entire canonical pin set, even when newly rendered bytes happen to be identical. */
export function requireWordExportBinding(recorded: unknown, current: WordExportPreparationBinding): void {
  requireExport(isRecord(recorded) && canonicalJson(recorded) === canonicalJson(current),
    'EXPORT_PREPARATION_INVALID', 'Word 导出准备的来源、选择、版本、标记或写入器已经变化。');
}

function validateWordExportBinding(value: unknown): asserts value is WordExportPreparationBinding {
  requireExport(isRecord(value) && hasExactKeys(value, ['schema', 'writer', 'format', 'sourceVersionId', 'parentSourcePinDigest', 'sourceDigest',
    'workingObjectDigest', 'importCommitId', 'importChoiceDigest', 'mode', 'graphDigest', 'compilerIdentity', 'extractorIdentity',
    'selectedReadingDigest', 'mappingAncestorRevisionId', 'orderedSegmentsDigest', 'revisionId', 'revisionDigest', 'marksDigest', 'optionsDigest']) &&
    value.schema === 'ai7.export.word-source-binding/1' && value.compilerIdentity === WORD_DOCX_PARSER_IDENTITY && value.extractorIdentity === WORD_EXTRACTOR_IDENTITY &&
    (value.mode === 'suggestions' || value.mode === 'accepted-baseline') &&
    (value.format === 'docx' && value.writer === WORD_DOCX_EXPORT_WRITER_IDENTITY ||
      value.format === 'pdf' && value.writer === FORMAT_WRITERS.pdf || value.format === 'markdown' && value.writer === FORMAT_WRITERS.markdown) &&
    ['sourceVersionId', 'importCommitId', 'mappingAncestorRevisionId', 'revisionId'].every((key) => typeof value[key] === 'string' && UUID_PATTERN.test(value[key])) &&
    ['parentSourcePinDigest', 'sourceDigest', 'importChoiceDigest', 'graphDigest', 'selectedReadingDigest', 'orderedSegmentsDigest',
      'revisionDigest', 'marksDigest', 'optionsDigest'].every((key) => typeof value[key] === 'string' && DIGEST_PATTERN.test(value[key])) &&
    (value.workingObjectDigest === null || typeof value.workingObjectDigest === 'string' && DIGEST_PATTERN.test(value.workingObjectDigest)),
  'EXPORT_PREPARATION_INVALID', 'Word 导出准备的完整来源固定记录无效。');
}

/** For explicit Word-family plan selection: this source/ancestor reader never falls back to legacy or fresh output. */
export function readWordManuscriptExportSource(db: DatabaseSync, bookId: string, revisionId: string, sourceVersionId: string,
  original: Uint8Array): { source: WordMappedDocxSource; compiled: Extract<WordTrackedCompilation, { kind: 'ready' }>;
    pins: Omit<WordExportSourcePins, 'revisionId' | 'revisionDigest'> } {
  requireExport([bookId, revisionId, sourceVersionId].every((id) => UUID_PATTERN.test(id)), 'EXPORT_RECORD_INVALID', 'Word 导出来源标识无效。');
  const revision = db.prepare(`SELECT r.manuscript_id, r.source_version_id, r.parent_revision_id, m.book_id FROM manuscript_revisions r
    JOIN manuscripts m ON m.manuscript_id = r.manuscript_id WHERE r.revision_id = ?`);
  const imports = db.prepare('SELECT commit_id FROM word_revision_imports WHERE revision_id = ?');
  const legacy = db.prepare('SELECT 1 FROM manuscript_block_sources WHERE revision_id = ? LIMIT 1');
  let current: string | null = revisionId;
  let commitId: string | null = null;
  let manuscriptId: string | null = null;
  const seen = new Set<string>();
  for (let step = 0; current !== null && step < 100_000; step += 1) {
    requireExport(!seen.has(current), 'EXPORT_RECORD_INVALID', 'Word 导出修订版血缘存在循环。');
    seen.add(current);
    const row = revision.get(current);
    requireExport(row && row.book_id === bookId && row.source_version_id === sourceVersionId,
      'EXPORT_RECORD_INVALID', 'Word 导出血缘越过了图书或来源边界。');
    manuscriptId ??= text(row.manuscript_id);
    requireExport(row.manuscript_id === manuscriptId, 'EXPORT_RECORD_INVALID', 'Word 导出血缘越过了稿件边界。');
    const imported = imports.get(current);
    if (imported !== undefined) { commitId = text(imported.commit_id); break; }
    requireExport(db.prepare('SELECT 1 FROM word_manuscript_source_segments WHERE revision_id = ? LIMIT 1').get(current) === undefined,
      'EXPORT_RECORD_INVALID', 'Word 导出祖先的来源片段缺少对应的导入选择。');
    requireExport(legacy.get(current) === undefined, 'EXPORT_RECORD_INVALID', '较近的修订版使用历史段落对应，不能冒充 Word 来源对应。');
    current = nullableText(row.parent_revision_id);
  }
  requireExport(commitId !== null && current !== null, 'EXPORT_RECORD_INVALID', 'Word 导出缺少已提交的来源对应祖先。');
  const { choice, digest } = readWordImportChoiceRecord(db, bookId, commitId);
  requireExport(choice.revisionId === current && choice.sourceVersionId === sourceVersionId, 'EXPORT_RECORD_INVALID', 'Word 来源选择与对应祖先不一致。');
  const parent = readWordParentSourcePin(db, bookId, sourceVersionId);
  requireExport(original.byteLength === parent.sourceBytes && sha256Hex(original) === parent.sourceDigest,
    'EXPORT_RECORD_INVALID', 'Word 原文件字节与其留存固定记录不一致。');
  const box = db.prepare(`SELECT choice FROM import_fidelity_choices WHERE fidelity_review_id = ? AND category_key = 'text-boxes'`)
    .get(choice.fidelityReviewId);
  requireExport(box === undefined || box.choice === 'retain' || box.choice === 'merge', 'EXPORT_RECORD_INVALID', 'Word 文本框处置记录无效。');
  const textBoxes = box?.choice === 'merge' ? 'merge' : 'retain';
  const currentCompilation = compileWordTrackedDocxBytes(original, { textBoxDisposition: textBoxes });
  requireExport(currentCompilation.kind === 'ready', 'EXPORT_RECORD_INVALID', 'Word 原文件不再符合已提交的编译契约。');
  const compiled = wordCompilationForReadings(currentCompilation, choice.readings);
  const boxCategory = db.prepare(`SELECT item_count FROM import_fidelity_categories WHERE fidelity_review_id = ? AND category_key = 'text-boxes'`)
    .get(choice.fidelityReviewId);
  requireExport(boxCategory && typeof boxCategory.item_count === 'number' && Number.isSafeInteger(boxCategory.item_count) && boxCategory.item_count >= 0 &&
    (boxCategory.item_count > 0) === (box !== undefined) &&
    (!compiled.graph.paragraphs.some((paragraph) => paragraph.sourcePart === 'text-box') || boxCategory.item_count > 0) && compiled.graphDigest === choice.graphDigest &&
    compiled.templateManifestDigest === choice.templateManifestDigest, 'EXPORT_RECORD_INVALID', 'Word 来源图、完整操作清单或文本框处置已变化。');
  requireWordRevisionSource(db, parent, compiled.graph);
  for (const kind of ['rejected', 'accepted'] as const) {
    const reading = compiled.readings[kind];
    const pin = choice.readings[kind];
    requireExport(pin.digest === reading.readingDigest && pin.blockCount === reading.blocks.length && pin.usable === reading.usable,
      'EXPORT_RECORD_INVALID', 'Word 阅读固定记录与实际编译不一致。');
  }
  const selected = compiled.readings[choice.mode === 'suggestions' ? 'rejected' : 'accepted'];
  const bound = requireWordManuscriptSourceSegments(db, bookId, choice, selected);
  const source = wordMappedDocxSource(original, compiled, choice.mode, textBoxes, bound.blockBindings);
  return { source, compiled, pins: { sourceVersionId, parentSourcePinDigest: choice.parentSourcePinDigest, workingObjectDigest: null,
    importCommitId: commitId, importChoiceDigest: digest, mappingAncestorRevisionId: current } };
}
/** How a format laid out from the manuscript's words alone is written, in the editor's words. */
export const EXPORT_TEXT_RESTORATION_LINES: Readonly<Record<'pdf' | 'markdown', string>> = {
  pdf: '这份 PDF 按稿件文字排版生成：书名、章节标题与段落按稿件写出，不从原文件恢复任何内容。',
  markdown: '这份 Markdown 按稿件文字生成：标题层级写成 #，段落之间空一行，不从原文件恢复任何内容。',
};
/**
 * A 审阅报告 exports in the manuscript's formats (ADR 0079 §3.4; Issue #500, S64b part 2), each saying what it
 * promises of a report rather than of a manuscript.
 */
export const REPORT_EXPORT_FORMATS: ReadonlyArray<ManuscriptExportFormatProjection> = [
  { format: 'docx', label: 'DOCX', available: true, note: '主要可编辑格式：可在 Word 中继续修改，概览表写成表格。', fallback: false },
  { format: 'pdf', label: 'PDF', available: true, note: '可选 · 固定版式，适合阅读与打印；不能继续编辑。', fallback: false },
  { format: 'markdown', label: 'Markdown（备用格式）', available: true, note: '备用格式 · 只写出文字、标题层级与表格，用于迁移或留底。', fallback: true },
];
export const REPORT_FORMAT_LINES: Readonly<Record<ManuscriptExportFormat, string>> = {
  docx: 'DOCX 可在 Word 中继续编辑；审阅报告的这一版本身不会因为导出而改变。',
  pdf: 'PDF 是固定版式：按报告排成 A4 页面，适合阅读与打印，不能在 PDF 里继续修改；审阅报告的这一版本身不会因为导出而改变。',
  markdown: 'Markdown 是备用格式：只写出文字、标题层级与表格；审阅报告的这一版本身不会因为导出而改变。',
};
/** How a report is written, in the editor's words: from its recorded version, with nothing restored from any file. */
export function reportRestorationLine(version: number, published: null | { readonly runCount: number | null } = null): string {
  // The published DOCX (Issue #1430) lays the record out in its own four parts; a Book's report says what it gathers.
  if (published !== null) {
    return `${published.runCount === null ? `审阅报告按第 ${version} 版的记录写出` : `审阅报告汇总本书 ${published.runCount} 次审阅的发现写出`}：审阅说明、问题统计、建议优先处理的重点问题与逐项问题清单。`;
  }
  return `审阅报告按第 ${version} 版的记录写出：概览表、必须处理的事项、各类别摘要与附录，与审阅中显示的一致。`;
}
/** A PDF whose page was not printed yet cannot be approved: nothing is written, and the editor approves again. */
export const EXPORT_PDF_NOT_PRINTED = 'PDF 还没有排版好，没有写入，所选位置没有变化；请再点一次「按上述方式导出」。';
/** The folder inside AI7's own data where a PDF's page and its printed file wait between staging and the write. */
export const EXPORT_STAGING_DIRECTORY = 'export-staging';
/**
 * The file a `replace` binds is there but cannot be read now (Issue #537) — held open by another program without read
 * sharing, or a cloud placeholder that cannot download offline — so AI7 cannot tell whether it changed: nothing is
 * written, and the words say so rather than that it changed.
 */
export const EXPORT_TARGET_UNREADABLE_DETAIL = '要替换的文件现在无法读取（可能被另一个程序打开，或是还没有下载到本机的云端文件），没有写入，所选位置没有变化；请让它可以读取后再导出。';
export const EXPORT_FAILURE_DETAILS: Readonly<Record<string, string>> = {
  EXPORT_STAGE_FAILED: '无法在所选文件夹中写入导出文件，所选位置没有变化。',
  EXPORT_STAGE_VERIFY_FAILED: '写入的临时文件校验不一致，已经删除，所选位置没有变化。',
  EXPORT_TARGET_CHANGED: '所选位置在批准后发生了变化，没有写入；请重新选择保存位置。',
  // Issue #537: a file AI7 cannot read is not a file that changed.
  EXPORT_TARGET_UNREADABLE: EXPORT_TARGET_UNREADABLE_DETAIL,
  EXPORT_COMMIT_FAILED: '无法把导出文件放到所选位置，所选位置没有变化。',
  EXPORT_CREATE_UNSUPPORTED: '所选位置所在的磁盘不能安全地新建文件，没有写入，所选位置没有变化。请换一个位置保存，或选择替换一个已有的文件。',
  EXPORT_COMMIT_UNCERTAIN: '系统没有确认文件是否已放到所选位置。请到所选位置核对；AI7 不会自动重试。',
  EXPORT_VERIFY_UNCERTAIN: '文件已放到所选位置，但读回校验没有通过。请到所选位置核对；AI7 不会自动重试。',
  EXPORT_INTERRUPTED: '导出在写入所选位置时中断，AI7 无法确认文件是否已写好。请到所选位置核对；如需重新导出，请重新选择保存位置。',
  // Issue #434 review (V2-UX-EXP-011): 取消导出 before the file was put in place.
  EXPORT_CANCELLED: '你取消了导出，所选位置没有变化。',
};

// ---- the store ------------------------------------------------------------------------------------

type SqlRow = Record<string, SQLOutputValue>;

const ACTOR = '本机编辑' as const;
const PREPARATION_SCHEMA = 'ai7.export.preparation/1' as const;
const APPROVAL_SCHEMA = 'ai7.export.approval/1' as const;
const RECEIPT_SCHEMA = 'ai7.export.receipt/1' as const;
const REVIEW_SCHEMA = 'ai7.export.review/1' as const;
const INPUT_SCHEMA = 'ai7.export.input/1' as const;
const REPORT_INPUT_SCHEMA = 'ai7.export.report-input/1' as const;
const MANIFEST_INPUT_SCHEMA = 'ai7.export.package-manifest-input/1' as const;
/** The writer of a package export's 交付包清单 (Issue #416, S67b): its owner's Markdown, written as it stands. */
const MANIFEST_WRITER_IDENTITY = 'ai7-package-manifest/1';
export const PACKAGE_MANIFEST_FILE_NAME = '交付包清单.md';
const PACKAGE_MEMBER_LINES: Readonly<Record<PackageMemberKind, { restoration: string; format: string }>> = {
  manifest: {
    restoration: '交付包清单按这一版交付包冻结的内容写出。',
    format: '交付包清单是 Markdown 文字文件：列出这一版交付包的文件、交付记录、不包含的内容和说明。',
  },
  // The 定稿 评估记录 the version pinned (Issue #429): written from the record's own finalized words, never changed by a later version.
  'evaluation-record': {
    restoration: '评估记录按这一版交付包记下的定稿版本写出。',
    format: '评估记录是 Markdown 文字文件：列出定稿版本的各项得分与评语、风险项、就绪清单、优点、问题、总评与结论。',
  },
};
/** The writer of a package export's 评估记录 member (Issue #429): its owner's Markdown of the 定稿 version, written as it stands. */
const PACKAGE_RECORD_WRITER_IDENTITY = 'ai7-package-evaluation-record/1';
const REVIEW_REPORT_SCHEMAS: ReadonlyArray<unknown> = ['ai7.review.report/1', 'ai7.review.report/2'];
const POLICY = { id: 'external-export-policy', version: 'v2' } as const;
const INVALID_FILE_NAME_CHARACTERS = /[\\/:*?"<>|\u0000-\u001F]/gu;

/** The checkpoint seam the bounded manuscript owns (Issue #413): the same one a Task's input revision uses. */
export interface ExportCheckpointOwner {
  createManuscriptCheckpointWork(manuscriptId: string, branchId: string, purpose: typeof EXPORT_CHECKPOINT_PURPOSE):
    { workId: string | null; total: number; checkpoint: ManuscriptCheckpointBinding | null };
  advanceManuscriptCheckpointWork(workId: string): ManuscriptCheckpointProgress;
  finalizeManuscriptCheckpointWork(
    workId: string,
    persistCheckpointOwner: (checkpoint: ManuscriptCheckpointBinding, purpose: ManuscriptCheckpointPurpose) => void,
  ): ManuscriptCheckpointBinding;
  cancelManuscriptCheckpointWork(workId: string): boolean;
}

/** What the ledger needs of the rest of the store: verified content objects, the data root, the checkpoint. */
export interface ManuscriptExportEnvironment {
  readObject(objectDigest: string): Promise<Uint8Array>;
  /** The Agent Data Root, canonical: no export is ever written inside it (V2-UX-EXP-014). */
  dataRoot: string;
  checkpointOwner: ExportCheckpointOwner;
  /**
   * One frozen package version's 交付包清单, as the package's owner writes it (Issue #416, S67b), or another Markdown member of
   * the version the owner writes from its record — the 评估记录 it pinned (Issue #429); `null` when it is none of the Book's.
   */
  packageManifest?(bookId: string, packageVersionId: string, member: PackageMemberKind): PackageManifest | null;
  /** One frozen package version's label and the revision it binds, from its record alone; `null` when it is none of the Book's. */
  packageVersion?(bookId: string, packageVersionId: string): { versionLabel: string; revisionId: string } | null;
  /**
   * The Book's compiled 审阅报告 held unrecorded under this id (Issue #1446), read as a recorded version is; `null` when none
   * is held. A preparation of it records it first, in the preparation's own transaction, through `recordPendingReport`.
   */
  pendingReport?(reportId: string): { bookId: string; reviewRunId: string; version: number; generatedAt: string; canonicalJson: string; digest: string } | null;
  recordPendingReport?(reportId: string): void;
}

/**
 * The Markdown members of a 图书交付包 version the package's owner writes from the version's own record: its 交付包清单 (Issue
 * #416, S67b), and the 定稿 评估记录 it pinned (Issue #429, BUNDLE-001). Each is a file of the version's export and nothing else.
 */
export type PackageMemberKind = 'manifest' | 'evaluation-record';

/** A target only the service names (Issue #416, S67b): a Markdown member of one frozen 图书交付包 version; absent, the 交付包清单. */
export interface PackageManifestTargetInput {
  kind: 'package-manifest';
  packageVersionId: string;
  member?: PackageMemberKind;
}

/** Any target a file of an export can be written from: the renderer's own, or a package's manifest. */
export type ExportTargetInput = ManuscriptExportTargetInput | PackageManifestTargetInput;

/** A package version's Markdown member: its words, their digest, the Publication Version revision the package binds, and its file's label. */
export interface PackageManifest {
  member: PackageMemberKind;
  versionLabel: string;
  markdown: string;
  digest: string;
  revisionId: string;
  /** What the file is called apart from the Book (`评估记录 · 第 2 版定稿`); the 交付包清单 keeps its fixed name. */
  fileLabel: string;
}

/** One exact version to export, resolved against the Book's primary Manuscript. */
interface ResolvedTarget {
  kind: 'current' | 'revision' | 'milestone' | 'report' | 'document' | 'manifest';
  targetKind: 'manuscript-revision' | 'milestone-version' | 'report' | 'production-document-version' | 'book-delivery-package-version';
  targetId: string;
  milestoneId: string | null;
  milestoneLabel: string | null;
  /** The revision exported, or for a report the revision its Review Run read. */
  revisionId: string;
  revisionLabel: string;
  /** The digest a review binds: the revision's, or for a report its recorded version's. */
  revisionDigest: string;
  manuscriptId: string;
  branchId: string;
  bookTitle: string;
  savedForExport: boolean;
  /** One recorded version of a 审阅报告 (Issue #500, S64b part 2); `null` for a manuscript version. */
  report: ResolvedReport | null;
  /** One version of a Production Document (Issue #415, S66b); `null` for any other target. */
  document: { documentId: string; typeId: string; typeLabel: string; versionLabel: string } | null;
  /** One package version's Markdown member — its 交付包清单 (Issue #416, S67b) or its 评估记录 (Issue #429); `null` for any other target. */
  manifest: { packageVersionId: string; versionLabel: string; markdown: string; member: PackageMemberKind; fileLabel: string } | null;
}

interface ResolvedReport {
  reportId: string;
  version: number;
  reviewRunId: string;
  runLabel: string;
  generatedAt: string;
  digest: string;
  record: ReviewReportRecord;
}

type ExportPlan = (
  | { kind: 'manuscript'; input: DocxExportInput; inputDigest: string; sourceVersionId: string; wordBinding: WordExportPreparationBinding | null }
  | { kind: 'report'; input: ReportExportInput; inputDigest: string; sourceVersionId: null }
  | { kind: 'manifest'; markdown: string; inputDigest: string; sourceVersionId: null }
) & { writer: string };

function text(value: SQLOutputValue | undefined): string {
  requireExport(typeof value === 'string' && value.isWellFormed(), 'EXPORT_RECORD_INVALID', '导出记录无效。');
  return value;
}

function integer(value: SQLOutputValue | undefined): number {
  requireExport(typeof value === 'number' && Number.isSafeInteger(value), 'EXPORT_RECORD_INVALID', '导出记录无效。');
  return value;
}

function nullableText(value: SQLOutputValue | undefined): string | null {
  return value === null || value === undefined ? null : text(value);
}

function transact<T>(db: DatabaseSync, operation: () => T): T {
  if (db.isTransaction) return operation();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], 'Export ledger transaction rollback failed.');
    }
    throw error;
  }
}

/** A stored record read back: its canonical JSON digests to the recorded SHA-256 and names exactly these facts. */
function requireRecord(json: SQLOutputValue | undefined, digest: SQLOutputValue | undefined, facts: Readonly<Record<string, unknown>>): string {
  const canonical = text(json);
  const recorded = text(digest);
  requireExport(DIGEST_PATTERN.test(recorded) && sha256Hex(canonical) === recorded, 'EXPORT_RECORD_INVALID', '导出记录与其摘要不一致。');
  const record = parseCanonicalJson(canonical);
  requireExport(
    isRecord(record) && Object.entries(facts).every(([key, value]) => canonicalJson(record[key] ?? null) === canonicalJson(value)),
    'EXPORT_RECORD_INVALID',
    '导出记录与其字段不一致。',
  );
  return recorded;
}

function requireOptions(value: unknown): ManuscriptExportOptions {
  requireExport(
    isRecord(value) && Object.keys(value).length === 3 && typeof value.includeAnnotations === 'boolean' &&
      typeof value.includeSuggestions === 'boolean' && typeof value.includeEditorNotes === 'boolean',
    'EXPORT_OPTIONS_INVALID',
    '导出选项无效。',
  );
  return { includeAnnotations: value.includeAnnotations, includeSuggestions: value.includeSuggestions, includeEditorNotes: value.includeEditorNotes };
}

/** The writer of one target in one format: a report's own, or the manuscript's. */
function writerOf(target: { report: unknown; manifest: { member: PackageMemberKind } | null }, format: ManuscriptExportFormat): string {
  if (target.manifest !== null) return target.manifest.member === 'manifest' ? MANIFEST_WRITER_IDENTITY : PACKAGE_RECORD_WRITER_IDENTITY;
  return target.report === null ? FORMAT_WRITERS[format] : REPORT_EXPORT_WRITER_IDENTITIES[format];
}

/** The format a request names; absent reads as DOCX, so a request made before S64b (Issue #500) means what it meant. */
function requireFormat(value: unknown): ManuscriptExportFormat {
  requireExport(value === undefined || value === 'docx' || value === 'pdf' || value === 'markdown', 'EXPORT_FORMAT_INVALID', '导出格式无效。');
  return value ?? 'docx';
}

function requireTarget(value: unknown): ManuscriptExportTargetInput {
  requireExport(
    isRecord(value) && ((value.kind === 'current' && Object.keys(value).length === 1) ||
      (value.kind === 'revision' && Object.keys(value).length === 2 && typeof value.revisionId === 'string' && UUID_PATTERN.test(value.revisionId)) ||
      (value.kind === 'milestone' && Object.keys(value).length === 2 && typeof value.milestoneId === 'string' && UUID_PATTERN.test(value.milestoneId)) ||
      (value.kind === 'report' && Object.keys(value).length === 2 && typeof value.reportId === 'string' && UUID_PATTERN.test(value.reportId)) ||
      (value.kind === 'document' && Object.keys(value).length === 3 && typeof value.documentId === 'string' && UUID_PATTERN.test(value.documentId) &&
        typeof value.revisionId === 'string' && UUID_PATTERN.test(value.revisionId))),
    'EXPORT_TARGET_INVALID',
    '导出对象无效。',
  );
  if (value.kind === 'current') return { kind: 'current' };
  if (value.kind === 'revision') return { kind: 'revision', revisionId: value.revisionId as string };
  if (value.kind === 'document') return { kind: 'document', documentId: value.documentId as string, revisionId: value.revisionId as string };
  return value.kind === 'milestone' ? { kind: 'milestone', milestoneId: value.milestoneId as string } : { kind: 'report', reportId: value.reportId as string };
}

/** A file name the platform's dialog can offer: the Book's title and the version, without characters a path cannot hold. */
export function suggestedExportFileName(bookTitle: string, versionLabel: string, format: ManuscriptExportFormat = 'docx'): string {
  const stem = `${bookTitle} · ${versionLabel}`.normalize('NFC').replace(INVALID_FILE_NAME_CHARACTERS, '_').replace(/\s+/gu, ' ').trim();
  const bounded = Array.from(stem).slice(0, 120).join('').replace(/[. ]+$/u, '');
  return `${bounded.length > 0 ? bounded : '稿件'}${FORMAT_EXTENSIONS[format]}`;
}

/** A Book's 审阅报告 (Issue #1430) is offered as 「《书名》_审阅报告.docx」. */
export function bookReviewReportFileName(bookTitle: string, format: ManuscriptExportFormat): string {
  const title = Array.from(bookTitle.normalize('NFC').replace(INVALID_FILE_NAME_CHARACTERS, '_').replace(/\s+/gu, ' ').trim()).slice(0, 100).join('');
  return `《${title}》_审阅报告${FORMAT_EXTENSIONS[format]}`;
}

function isInsideOrEqual(parent: string, candidate: string): boolean {
  const relation = relative(parent, candidate);
  return relation === '' || (!relation.startsWith(`..${sep}`) && relation !== '..' && !isAbsolute(relation));
}

async function targetState(path: string): Promise<'absent' | 'file' | 'other'> {
  try {
    const info = await lstat(path);
    return info.isFile() && !info.isSymbolicLink() ? 'file' : 'other';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'other';
  }
}

/** What a long read or write may be told (Issue #434 review, V2-UX-EXP-011): when to stop, and each chunk it gets through. */
export interface ChunkedFileOptions {
  /** Aborted, the read stops at its next chunk. */
  readonly signal?: AbortSignal | undefined;
  /** Called with each chunk's size once it is read or written. */
  readonly onBytes?: ((bytes: number) => void) | undefined;
}

/**
 * A file's size and digest, read in chunks so a large one — a database package (Issue #434) — is never held whole. `null`
 * for a file that cannot be read, and for a read the signal stopped.
 */
export async function fileDigest(path: string, options: ChunkedFileOptions = {}): Promise<{ bytes: number; sha256: string } | null> {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) return null;
    const hash = createHash('sha256');
    let bytes = 0;
    const handle = await open(path, 'r');
    try {
      const buffer = Buffer.allocUnsafe(STAGED_COPY_CHUNK_BYTES);
      for (;;) {
        options.signal?.throwIfAborted();
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
        if (bytesRead === 0) break;
        hash.update(buffer.subarray(0, bytesRead));
        bytes += bytesRead;
        options.onBytes?.(bytesRead);
      }
    } finally {
      await handle.close();
    }
    return { bytes, sha256: hash.digest('hex') };
  } catch {
    return null;
  }
}

/** The one stage every write shares with the rest of the store's durable writes: flush the handle before it counts. */
async function syncDirectory(path: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

type WriteOutcome =
  | { outcome: 'created' | 'replaced'; bytes: number; sha256: string }
  | { outcome: 'failed' | 'ambiguous'; code: string };

/**
 * A volume that has no hard links answers with one of these, and a `create` there is refused. FAT32 and exFAT on
 * Windows answer `CreateHardLinkW` with ERROR_INVALID_FUNCTION, which libuv reports as `EISDIR`.
 */
const NO_HARD_LINKS = new Set(['EPERM', 'EACCES', 'EINVAL', 'EISDIR', 'EMLINK', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV']);

/**
 * Take `destination` for the staged file without replacing anything, for an export approved as `create`
 * (V2-UX-EXP-012). The filesystem decides whether the name is free at the instant it is taken, not a check
 * before it: a hard link fails with `EEXIST` when a file appeared since the destination was resolved. A volume
 * with no hard links has no such primitive, and none can be built from what it does have: an exclusive create
 * holds a file only while its handle is open, not the pathname once the handle closes, so another program could
 * replace that file before the staged one arrives — and renaming over it, or removing it after a failure, would
 * then write over or delete a file this export never made. There the export is refused instead. The staged file
 * stays the caller's to discard.
 */
export async function takeFreeName(staged: string, destination: string): Promise<'taken' | 'exists' | 'unsupported' | 'failed'> {
  try {
    await link(staged, destination);
    return 'taken';
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (code === 'EEXIST') return 'exists';
    return NO_HARD_LINKS.has(code) ? 'unsupported' : 'failed';
  }
}

/** The longest a file name may be on the volumes an editor saves to, in UTF-8 bytes (APFS, ext4) as in UTF-16 units (NTFS). */
const MAX_FILE_NAME_BYTES = 255;

/**
 * The name the write stages under, beside the destination: `.<stem>.<effect intent>.<random>.ai7-partial`, no one's
 * result and this write's alone. The stem is the destination's name cut to whole characters so the whole name stays
 * within 255 UTF-8 bytes — which also keeps it within 255 UTF-16 units — however long the chosen name is.
 */
export function stagedPathFor(destination: string, effectIntentId: string, random: string): string {
  const suffix = `.${effectIntentId}.${random}.ai7-partial`;
  const budget = MAX_FILE_NAME_BYTES - Buffer.byteLength(`.${suffix}`, 'utf8');
  let stem = '';
  let bytes = 0;
  for (const character of basename(destination)) {
    const size = Buffer.byteLength(character, 'utf8');
    if (bytes + size > budget) break;
    stem += character;
    bytes += size;
  }
  return join(dirname(destination), `.${stem}${suffix}`);
}

/** The file a `replace` binds: exactly the one the dialog resolved, by its size and digest. */
export interface ReplacedFileIdentity {
  bytes: number;
  sha256: string;
}

/**
 * A payload already written to a file of its own, too large to hold in memory: a database package its preparation
 * staged (Issue #434, S86a). It is copied into the stage in chunks and verified exactly as bytes are.
 */
export interface StagedPayload {
  readonly path: string;
  readonly bytes: number;
}

const STAGED_COPY_CHUNK_BYTES = 1 << 20;

/** What a long write may be told besides when to stop and each chunk (Issue #434 review, V2-UX-EXP-011). */
export interface AtomicWriteOptions extends ChunkedFileOptions {
  /** Called once the write begins putting the file in place: from there nothing stops it. */
  readonly onCommit?: () => void;
}

/**
 * Write `payload` at `destination` atomically (V2-UX-EXP-012): stage it beside the destination under a name no
 * one could take for the result and that only this write owns, sync and verify it, check the destination is
 * still what the dialog resolved, take the chosen name under the approved disposition, and verify the final
 * file. A `create` never publishes over a file that appeared meanwhile, and a `replace` replaces exactly the
 * file the editor chose to replace. Nothing at the destination changes before the name is taken; after it, a
 * file that cannot be verified is `ambiguous`, never retried. A signal aborted before the name is taken stops
 * the write and removes its stage: `EXPORT_CANCELLED`, the destination as it was (V2-UX-EXP-011).
 */
export async function writeAtomically(
  destination: string,
  payload: Uint8Array | StagedPayload,
  payloadSha256: string,
  disposition: ManuscriptExportDisposition,
  effectIntentId: string,
  replaces: ReplacedFileIdentity | null = null,
  options: AtomicWriteOptions = {},
): Promise<WriteOutcome> {
  const { signal, onBytes } = options;
  // Read afresh each time: a signal may be aborted while any await is pending.
  const cancelled = (): boolean => signal?.aborted === true;
  const directory = dirname(destination);
  const payloadBytes = payload instanceof Uint8Array ? payload.byteLength : payload.bytes;
  const staged = stagedPathFor(destination, effectIntentId, randomUUID());
  // Only a stage this write created may be removed: an exclusive open that found a file leaves it to its owner.
  let owned = false;
  const discard = async (): Promise<void> => {
    if (!owned) return;
    owned = false;
    await rm(staged, { force: true }).catch(() => undefined);
  };
  let handle;
  try {
    handle = await open(staged, 'wx');
    owned = true;
    if (payload instanceof Uint8Array) {
      await handle.writeFile(payload);
      onBytes?.(payload.byteLength);
    } else {
      const source = await open(payload.path, 'r');
      try {
        const buffer = Buffer.allocUnsafe(STAGED_COPY_CHUNK_BYTES);
        for (;;) {
          signal?.throwIfAborted();
          const { bytesRead } = await source.read(buffer, 0, buffer.length, null);
          if (bytesRead === 0) break;
          await handle.writeFile(buffer.subarray(0, bytesRead));
          onBytes?.(bytesRead);
        }
      } finally {
        await source.close();
      }
    }
    await handle.sync();
  } catch {
    await handle?.close().catch(() => undefined);
    handle = undefined;
    await discard();
    return { outcome: 'failed', code: cancelled() ? 'EXPORT_CANCELLED' : 'EXPORT_STAGE_FAILED' };
  }
  await handle.close();
  const stagedDigest = await fileDigest(staged, { signal, onBytes });
  if (cancelled()) {
    await discard();
    return { outcome: 'failed', code: 'EXPORT_CANCELLED' };
  }
  if (stagedDigest?.sha256 !== payloadSha256 || stagedDigest.bytes !== payloadBytes) {
    await discard();
    return { outcome: 'failed', code: 'EXPORT_STAGE_VERIFY_FAILED' };
  }
  const state = await targetState(destination);
  if ((disposition === 'create' && state !== 'absent') || (disposition === 'replace' && state !== 'file')) {
    await discard();
    return { outcome: 'failed', code: 'EXPORT_TARGET_CHANGED' };
  }
  // A `replace` renames over the file the dialog resolved and no other: one a sync client or another program put
  // there since is left as it is, and nothing is written.
  if (disposition === 'replace') {
    const standing = await fileDigest(destination, { signal });
    if (cancelled()) {
      await discard();
      return { outcome: 'failed', code: 'EXPORT_CANCELLED' };
    }
    if (standing === null && replaces !== null) {
      await discard();
      return { outcome: 'failed', code: 'EXPORT_TARGET_UNREADABLE' };
    }
    if (replaces === null || standing?.bytes !== replaces.bytes || standing.sha256 !== replaces.sha256) {
      await discard();
      return { outcome: 'failed', code: 'EXPORT_TARGET_CHANGED' };
    }
  }
  // A stop asked for while the destination was checked is honoured here, the last point before the file is put in place, with
  // nothing awaited between this and the commit (Issue #434 review).
  if (cancelled()) {
    await discard();
    return { outcome: 'failed', code: 'EXPORT_CANCELLED' };
  }
  // From here the write puts the file in place, and nothing stops it.
  options.onCommit?.();
  if (disposition === 'create') {
    const taken = await takeFreeName(staged, destination);
    // After a link both names hold the payload, and the stage — this write's own — is not left behind.
    await discard();
    if (taken === 'exists') return { outcome: 'failed', code: 'EXPORT_TARGET_CHANGED' };
    if (taken === 'unsupported') return { outcome: 'failed', code: 'EXPORT_CREATE_UNSUPPORTED' };
    if (taken === 'failed') return { outcome: 'failed', code: 'EXPORT_COMMIT_FAILED' };
  } else {
    try {
      await rename(staged, destination);
      owned = false;
    } catch {
      // A stage still standing was never renamed: the destination is untouched, whatever it holds — even the same
      // bytes as the payload — so nothing was replaced.
      if ((await targetState(staged)) === 'file') {
        await discard();
        return { outcome: 'failed', code: 'EXPORT_COMMIT_FAILED' };
      }
      owned = false;
      const landed = await fileDigest(destination);
      if (landed?.sha256 === payloadSha256 && landed.bytes === payloadBytes) {
        return { outcome: 'replaced', bytes: landed.bytes, sha256: landed.sha256 };
      }
      return { outcome: 'ambiguous', code: 'EXPORT_COMMIT_UNCERTAIN' };
    }
  }
  try {
    await syncDirectory(directory);
  } catch {
    // Taking the name is what publishes the file; a folder that cannot be synced is verified by reading back below.
  }
  const final = await fileDigest(destination, { onBytes });
  if (final?.sha256 !== payloadSha256 || final.bytes !== payloadBytes) return { outcome: 'ambiguous', code: 'EXPORT_VERIFY_UNCERTAIN' };
  return { outcome: disposition === 'create' ? 'created' : 'replaced', bytes: final.bytes, sha256: final.sha256 };
}

/** Where an approved export writes: the chosen path, its name, and whether it creates a file or replaces exactly one. */
export interface ResolvedExportDestination {
  path: string;
  fileName: string;
  disposition: ManuscriptExportDisposition;
  replaces: ReplacedFileIdentity | null;
}

/**
 * The destination the platform's Save dialog answered, checked: an absolute path ending in `extension`, in a folder that
 * exists and lies outside the Agent Data Root, naming nothing or a file — which it then replaces exactly as it stands now.
 * Shared by every export that writes one file (Issue #434: the database package too).
 */
export async function resolveExportDestination(value: unknown, extension: string, dataRoot: string): Promise<ResolvedExportDestination> {
  requireExport(
    typeof value === 'string' && value.isWellFormed() && value.length > 0 && value.length <= MAX_EXPORT_DESTINATION_CODE_UNITS &&
      !value.includes('\u0000') && isAbsolute(value),
    'EXPORT_DESTINATION_INVALID',
    '所选保存位置无效。',
  );
  requireExport(extname(value).toLowerCase() === extension, 'EXPORT_DESTINATION_INVALID', `请以 ${extension} 作为文件名的结尾。`);
  const fileName = basename(value);
  requireExport(fileName.length > 0 && fileName.length <= 255, 'EXPORT_DESTINATION_INVALID', '所选文件名无效。');
  let directory: string;
  try {
    directory = await realpath(dirname(value));
    requireExport((await lstat(directory)).isDirectory(), 'EXPORT_DESTINATION_INVALID', '所选保存位置不是文件夹。');
  } catch (error) {
    if (error instanceof ExportLedgerError) throw error;
    throw new ExportLedgerError('EXPORT_DESTINATION_INVALID', '所选文件夹无法访问。');
  }
  requireExport(!isInsideOrEqual(dataRoot, directory), 'EXPORT_DESTINATION_INVALID',
    '不能导出到 AI7 保存数据的位置，请选择别的文件夹。');
  const state = await targetState(value);
  requireExport(state !== 'other', 'EXPORT_DESTINATION_INVALID', '所选位置不是可以写入的文件。');
  if (state === 'absent') return { path: value, fileName, disposition: 'create', replaces: null };
  // The file the editor chose to replace, as it stands now: the preparation binds exactly this one.
  const standing = await fileDigest(value);
  requireExport(standing !== null, 'EXPORT_DESTINATION_INVALID', '所选位置的文件无法读取。');
  return { path: value, fileName, disposition: 'replace', replaces: standing };
}

/**
 * 导出 of a Manuscript version (Issue #413): the review, the frozen preparation, the approval with its atomic
 * write, and the receipts. Every read verifies what it shows against the digests it was written with.
 */
export class ManuscriptExportStore {
  readonly #db: DatabaseSync;
  readonly #environment: ManuscriptExportEnvironment;

  constructor(db: DatabaseSync, environment: ManuscriptExportEnvironment) {
    this.#db = db;
    this.#environment = environment;
  }

  /**
   * The Export Fidelity Review of one exact version under one set of options (V2-UX-EXP-007). A current
   * revision with unsaved edits is first saved as a revision for the export, with no milestone and no decision
   * (V2-UX-TASK-040's low ceremony); nothing else is recorded.
   */
  async review(input: ReviewManuscriptExportInput, available: boolean): Promise<ManuscriptExportReviewProjection> {
    this.#requireAvailable(available);
    requireExport(isRecord(input) && typeof input.bookId === 'string' && UUID_PATTERN.test(input.bookId), 'BOOK_INVALID', '图书标识无效。');
    const target = requireTarget(input.target);
    const options = requireOptions(input.options);
    const format = requireFormat(input.format);
    const resolved = await this.#resolve(input.bookId, target, true);
    const plan = await this.#plan(input.bookId, resolved, options, format);
    const rendered = this.#render(plan, format, false);
    return this.#reviewOf(input.bookId, resolved, options, format, plan, rendered);
  }

  /**
   * Freeze one Local Export Preparation after the system dialog resolved the destination (External Export
   * Policy v2, per-file step 1; V2-UX-EXP-010): the review it binds must still be exactly the one the editor
   * read, and the destination must be a file the editor may create or replace, outside AI7's own data.
   */
  async prepare(input: PrepareManuscriptExportInput, available: boolean): Promise<ManuscriptExportPreparationProjection> {
    this.#requireAvailable(available);
    requireExport(
      isRecord(input) && typeof input.bookId === 'string' && UUID_PATTERN.test(input.bookId) &&
        typeof input.revisionId === 'string' && UUID_PATTERN.test(input.revisionId) &&
        typeof input.reviewDigest === 'string' && DIGEST_PATTERN.test(input.reviewDigest),
      'EXPORT_PREPARATION_INVALID',
      '导出准备请求无效。',
    );
    const target = requireTarget(input.target);
    const options = requireOptions(input.options);
    const format = requireFormat(input.format);
    const destination = await this.#requireDestination(input.destination, format);
    return this.#prepare(input.bookId, target, options, format, input.revisionId, input.reviewDigest, destination);
  }

  /**
   * The review of one file of a 图书交付包 export (Issue #416, S67b): a version the package froze, or the package's own
   * 交付包清单, under the options the package export chose — a package never names the working text, so nothing is saved
   * first.
   */
  async reviewPackageFile(
    bookId: string,
    target: ExportTargetInput,
    format: ManuscriptExportFormat,
    options: ManuscriptExportOptions,
    available: boolean,
  ): Promise<ManuscriptExportReviewProjection> {
    this.#requireAvailable(available);
    const resolved = await this.#resolve(bookId, target, false);
    const plan = await this.#plan(bookId, resolved, options, format);
    const rendered = this.#render(plan, format, false);
    return this.#reviewOf(bookId, resolved, options, format, plan, rendered);
  }

  /**
   * One file of a 图书交付包 export frozen at its place in the chosen folder (Issue #416, S67b): exactly as `prepare`
   * freezes the renderer's, and always a new file — a package export never replaces one.
   */
  async preparePackageFile(
    input: {
      bookId: string;
      target: ExportTargetInput;
      format: ManuscriptExportFormat;
      options: ManuscriptExportOptions;
      revisionId: string;
      reviewDigest: string;
      destination: string;
    },
    available: boolean,
  ): Promise<ManuscriptExportPreparationProjection> {
    this.#requireAvailable(available);
    const destination = await this.#requireDestination(input.destination, input.format);
    requireExport(destination.disposition === 'create', 'EXPORT_DESTINATION_INVALID', `所选文件夹里已有「${destination.fileName}」，请选择别的文件夹。`);
    return this.#prepare(input.bookId, input.target, requireOptions(input.options), input.format, input.revisionId, input.reviewDigest, destination);
  }

  /** A member names the selected archive plus its exact entry, never a fictitious standalone file. */
  async preparePackageArchiveMember(
    input: Parameters<ManuscriptExportStore['preparePackageFile']>[0] & { exportId: string; memberPath: string },
    available: boolean,
  ): Promise<ManuscriptExportPreparationProjection> {
    this.#requireAvailable(available);
    requireExport(UUID_PATTERN.test(input.exportId) && input.memberPath.length > 0 && input.memberPath.length <= 255 &&
      !/[\\/\u0000]/u.test(input.memberPath), 'EXPORT_DESTINATION_INVALID', '压缩包内的文件名无效。');
    const destination = await resolveExportDestination(input.destination, '.zip', this.#environment.dataRoot);
    return this.#prepare(input.bookId, input.target, requireOptions(input.options), input.format, input.revisionId,
      input.reviewDigest, { ...destination, fileName: input.memberPath },
      { exportId: input.exportId, destination: destination.path, memberPath: input.memberPath });
  }

  /** One exact member's bytes, verified as prepared, for the archive writer to stage; nothing is recorded (EXP-011). */
  async readPackageArchiveMember(bookId: string, preparationId: string, exportId: string, available: boolean): Promise<Uint8Array> {
    this.#requireAvailable(available);
    const row = this.#preparationRow(bookId, preparationId);
    this.#requireArchiveMember(row, exportId);
    requireExport(this.#outcomeRow(preparationId) === undefined, 'EXPORT_ALREADY_APPROVED', '这次导出已经批准过。');
    return this.#requireAsPrepared(bookId, row, this.#preparationProjection(row));
  }

  /**
   * Approve one staged member at the archive's single commit boundary, as `approve` does before its one write; the
   * archive owner calls it inside the transaction that approves every member, so a cancelled staging approves none.
   */
  approvePackageArchiveMember(bookId: string, preparationId: string, exportId: string): void {
    const row = this.#preparationRow(bookId, preparationId);
    this.#requireArchiveMember(row, exportId);
    requireExport(this.#outcomeRow(preparationId) === undefined, 'EXPORT_ALREADY_APPROVED', '这次导出已经批准过。');
    const preparation = this.#preparationProjection(row);
    const approvalId = randomUUID();
    const approvedAt = new Date().toISOString();
    const approval = canonicalRecord({ schema: APPROVAL_SCHEMA, approvalId, preparationId,
      effectIntentId: preparation.technical.effectIntentId, payloadSha256: preparation.technical.payloadDigest,
      actor: ACTOR, interaction: 'export-as-stated', approvedAt });
    this.#db.prepare(`INSERT INTO export_approvals(approval_id, preparation_id, effect_intent_id, payload_sha256,
      actor, interaction, approved_at, canonical_json, sha256) VALUES (?, ?, ?, ?, ?, 'export-as-stated', ?, ?, ?)`)
      .run(approvalId, preparationId, preparation.technical.effectIntentId, preparation.technical.payloadDigest,
        ACTOR, approvedAt, approval.json, approval.digest);
  }

  #requireArchiveMember(row: SqlRow, exportId: string): void {
    const record = parseCanonicalJson(text(row.canonical_json));
    requireExport(isRecord(record) && isRecord(record.archive) && record.archive.exportId === exportId &&
      record.archive.destination === text(row.destination) && record.archive.memberPath === text(row.file_name),
    'EXPORT_RECORD_INVALID', '压缩包成员与导出准备不一致。');
  }

  /** Only the archive owner settles a streamed member, after the single file commit's classified outcome. */
  settlePackageArchiveMember(bookId: string, preparationId: string, exportId: string, outcome: WriteOutcome): void {
    const row = this.#preparationRow(bookId, preparationId);
    const preparation = this.#preparationProjection(row);
    const record = parseCanonicalJson(text(row.canonical_json));
    requireExport(isRecord(record) && isRecord(record.archive) && record.archive.exportId === exportId,
      'EXPORT_RECORD_INVALID', '压缩包成员与导出准备不一致。');
    const approval = this.#outcomeRow(preparationId);
    requireExport(approval !== undefined && approval.receipt_id === null, 'EXPORT_ALREADY_APPROVED', '这次导出已经记录过。');
    const receiptId = randomUUID();
    const approvalId = text(approval.approval_id);
    const recordedAt = new Date().toISOString();
    const success = outcome.outcome === 'created' || outcome.outcome === 'replaced';
    const byteLength = success ? preparation.payloadBytes : null;
    const fileSha256 = success ? preparation.technical.payloadDigest : null;
    const failureCode = success ? null : ('code' in outcome ? outcome.code : 'EXPORT_COMMIT_UNCERTAIN');
    const receipt = canonicalRecord({ schema: RECEIPT_SCHEMA, receiptId, preparationId, approvalId,
      effectIntentId: preparation.technical.effectIntentId, outcome: success ? 'created' : outcome.outcome,
      finalPath: preparation.destination, byteLength, fileSha256, failureCode, recordedAt, archive: record.archive });
    this.#db.prepare(`INSERT INTO export_receipts(receipt_id, preparation_id, approval_id, outcome, final_path,
      byte_length, file_sha256, failure_code, recorded_at, canonical_json, sha256) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(receiptId, preparationId, approvalId, success ? 'created' : outcome.outcome, preparation.destination,
        byteLength, fileSha256, failureCode, recordedAt, receipt.json, receipt.digest);
  }

  /**
   * What `按上述方式导出` checks before it records anything, alone (Issue #416 review): the payload written again is the
   * prepared one, and the destination is still what the dialog resolved. A package export checks every file so before it
   * writes the first, so a set that drifted is refused whole and writes nothing.
   */
  async checkPrepared(bookId: string, preparationId: string, available: boolean): Promise<void> {
    this.#requireAvailable(available);
    const row = this.#preparationRow(bookId, preparationId);
    const preparation = this.#preparationProjection(row);
    requireExport(this.#outcomeRow(preparationId) === undefined, 'EXPORT_ALREADY_APPROVED', '这次导出已经批准过。');
    await this.#requireAsPrepared(bookId, row, preparation);
  }

  /** The payload written again is exactly the prepared one, and the destination still what the dialog resolved. */
  async #requireAsPrepared(bookId: string, row: SqlRow, preparation: ManuscriptExportPreparationProjection): Promise<Uint8Array> {
    const resolved = this.#preparedTarget(bookId, row);
    const plan = await this.#plan(bookId, resolved, preparation.options, preparation.format);
    this.#requirePlanBinding(row, plan);
    const rendered = this.#render(plan, preparation.format, true);
    requireExport(sha256Hex(rendered.bytes!) === preparation.technical.payloadDigest, 'EXPORT_PAYLOAD_CHANGED',
      '稿件或标记在准备导出后有了变化，请重新准备导出。');
    const state = await targetState(preparation.destination);
    const replaces = this.#replacedFileOf(row);
    const standing = preparation.disposition === 'replace' ? await fileDigest(preparation.destination) : null;
    requireExport(preparation.disposition !== 'replace' || state !== 'file' || standing !== null, 'EXPORT_TARGET_UNREADABLE', EXPORT_TARGET_UNREADABLE_DETAIL);
    requireExport(
      (preparation.disposition === 'create' && state === 'absent') ||
        (preparation.disposition === 'replace' && state === 'file' && standing?.bytes === replaces?.bytes && standing?.sha256 === replaces?.sha256),
      'EXPORT_TARGET_CHANGED',
      '所选位置在准备后发生了变化，请重新选择保存位置。',
    );
    return rendered.bytes!;
  }

  async #prepare(
    bookId: string,
    target: ExportTargetInput,
    options: ManuscriptExportOptions,
    format: ManuscriptExportFormat,
    revisionId: string,
    reviewDigest: string,
    destination: { path: string; fileName: string; disposition: ManuscriptExportDisposition; replaces: ReplacedFileIdentity | null },
    archive?: { exportId: string; destination: string; memberPath: string },
  ): Promise<ManuscriptExportPreparationProjection> {
    const input = { bookId, revisionId, reviewDigest };
    const resolved = await this.#resolve(input.bookId, target, false);
    requireExport(resolved.revisionId === input.revisionId, 'EXPORT_REVIEW_CHANGED', '稿件在查看导出后有了新的修订版，请重新查看导出。');
    const plan = await this.#plan(input.bookId, resolved, options, format);
    const rendered = this.#render(plan, format, true);
    const review = this.#reviewOf(input.bookId, resolved, options, format, plan, rendered);
    requireExport(review.reviewDigest === input.reviewDigest, 'EXPORT_REVIEW_CHANGED', '导出保真审阅在查看后有了变化，请重新查看导出。');
    const payload = rendered.bytes!;
    const preparationId = randomUUID();
    const effectIntentId = randomUUID();
    const createdAt = new Date().toISOString();
    const payloadSha256 = sha256Hex(payload);
    const fidelityJson = canonicalJson(review.fidelity);
    const record = canonicalRecord({
      schema: PREPARATION_SCHEMA,
      preparationId,
      effectIntentId,
      bookId: input.bookId,
      targetKind: resolved.targetKind,
      targetId: resolved.targetId,
      // A report binds its recorded version instead of a revision, and a document's version its own digest (the ledger's
      // revision columns stay empty for both).
      revisionId: resolved.report === null && resolved.document === null && resolved.manifest === null ? resolved.revisionId : null,
      revisionDigest: resolved.report === null && resolved.document === null && resolved.manifest === null ? resolved.revisionDigest : null,
      revisionLabel: resolved.revisionLabel,
      milestoneLabel: resolved.milestoneLabel,
      ...(resolved.kind === 'revision' ? { selectedRevision: true } : {}),
      ...(resolved.report === null ? {} : { reportDigest: resolved.report.digest }),
      ...(resolved.document === null ? {} : { documentId: resolved.document.documentId, documentVersionDigest: resolved.revisionDigest }),
      ...(resolved.manifest === null ? {} : {
        packageVersionId: resolved.manifest.packageVersionId,
        manifestDigest: resolved.revisionDigest,
        // The 交付包清单 is the member a record before Issue #429 named by naming none; any other member is named.
        ...(resolved.manifest.member === 'manifest' ? {} : { packageMember: resolved.manifest.member }),
      }),
      format,
      options,
      fidelitySha256: sha256Hex(fidelityJson),
      degraded: review.degraded,
      reviewDigest: review.reviewDigest,
      fileName: destination.fileName,
      destination: destination.path,
      disposition: destination.disposition,
      // The file a `replace` binds, by its size and digest: the approval and the moment before the rename check it.
      replaces: destination.replaces,
      payloadSha256,
      payloadBytes: payload.byteLength,
      policyId: POLICY.id,
      policyVersion: POLICY.version,
      writer: plan.writer,
      ...(plan.kind !== 'manuscript' || plan.wordBinding === null ? {} : { wordSource: plan.wordBinding, wordInputDigest: plan.inputDigest }),
      ...(archive === undefined ? {} : { archive }),
      createdAt,
    });
    transact(this.#db, () => {
      // A held 审阅报告 version is recorded only now, once its save destination is chosen (Issue #1446).
      if (resolved.report !== null) this.#environment.recordPendingReport?.(resolved.report.reportId);
      this.#db.prepare(
        `INSERT INTO export_preparations(
           preparation_id, effect_intent_id, book_id, target_kind, target_id, revision_id, revision_digest, format,
           options_json, fidelity_json, degraded, review_digest, file_name, destination, disposition, payload_sha256,
           payload_bytes, policy_id, policy_version, created_at, canonical_json, sha256
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        preparationId, effectIntentId, input.bookId, resolved.targetKind, resolved.targetId,
        resolved.report === null && resolved.document === null && resolved.manifest === null ? resolved.revisionId : null,
        resolved.report === null && resolved.document === null && resolved.manifest === null ? resolved.revisionDigest : null, format, canonicalJson(options), fidelityJson, review.degraded ? 1 : 0, review.reviewDigest,
        destination.fileName, destination.path, destination.disposition, payloadSha256, payload.byteLength, POLICY.id,
        POLICY.version, createdAt, record.json, record.digest,
      );
    });
    return this.#preparationProjection(this.#preparationRow(input.bookId, preparationId));
  }

  /**
   * `按上述方式导出` (External Export Policy v2, per-file steps 2 to 5): the payload is written again and must be
   * the prepared one, the destination must still be what the dialog resolved, and only then is the approval
   * recorded and the file written atomically, with its receipt or its classified outcome. An approval already
   * given answers with what it came to — never a second write.
   */
  async approve(input: ApproveManuscriptExportInput, available: boolean, beforeWrite?: () => void): Promise<ManuscriptExportReceiptProjection> {
    this.#requireAvailable(available);
    requireExport(
      isRecord(input) && typeof input.bookId === 'string' && UUID_PATTERN.test(input.bookId) &&
        typeof input.preparationId === 'string' && UUID_PATTERN.test(input.preparationId),
      'EXPORT_APPROVAL_INVALID',
      '导出批准请求无效。',
    );
    const row = this.#preparationRow(input.bookId, input.preparationId);
    const record = parseCanonicalJson(text(row.canonical_json));
    requireExport(!isRecord(record) || record.archive === undefined, 'EXPORT_APPROVAL_INVALID', '请从交付包压缩包导出批准这些文件。');
    const preparation = this.#preparationProjection(row);
    const prior = this.#outcomeRow(input.preparationId);
    if (prior !== undefined) return this.#receiptProjection(row, prior);
    const page = await this.#requireAsPrepared(input.bookId, row, preparation);
    // A PDF is the page the main process printed (Issue #500, S64b): the page is what the preparation bound, and the
    // printed file is what is written and receipted. Nothing is approved before it exists.
    const payload = preparation.format === 'pdf' ? await this.#printed(preparation) : page;
    const payloadSha256 = sha256Hex(payload);
    const replaces = this.#replacedFileOf(row);
    const approvalId = randomUUID();
    const approvedAt = new Date().toISOString();
    const approval = canonicalRecord({
      schema: APPROVAL_SCHEMA,
      approvalId,
      preparationId: input.preparationId,
      effectIntentId: preparation.technical.effectIntentId,
      payloadSha256: preparation.technical.payloadDigest,
      actor: ACTOR,
      interaction: 'export-as-stated',
      approvedAt,
    });
    // Package cancellation remains possible through payload/destination revalidation, up to this first write boundary.
    beforeWrite?.();
    transact(this.#db, () => {
      requireExport(this.#outcomeRow(input.preparationId) === undefined, 'EXPORT_ALREADY_APPROVED', '这次导出已经批准过。');
      this.#db.prepare(
        `INSERT INTO export_approvals(
           approval_id, preparation_id, effect_intent_id, payload_sha256, actor, interaction, approved_at, canonical_json, sha256
         ) VALUES (?, ?, ?, ?, ?, 'export-as-stated', ?, ?, ?)`,
      ).run(approvalId, input.preparationId, preparation.technical.effectIntentId, preparation.technical.payloadDigest, ACTOR,
        approvedAt, approval.json, approval.digest);
    });
    const written = await writeAtomically(preparation.destination, payload, payloadSha256,
      preparation.disposition, preparation.technical.effectIntentId, replaces);
    if (preparation.format === 'pdf') await this.#clearStaging(preparation.technical.effectIntentId);
    const receiptId = randomUUID();
    const recordedAt = new Date().toISOString();
    const verified = written.outcome === 'created' || written.outcome === 'replaced' ? written : null;
    const failureCode = written.outcome === 'failed' || written.outcome === 'ambiguous' ? written.code : null;
    const receipt = canonicalRecord({
      schema: RECEIPT_SCHEMA,
      receiptId,
      preparationId: input.preparationId,
      approvalId,
      effectIntentId: preparation.technical.effectIntentId,
      outcome: written.outcome,
      finalPath: preparation.destination,
      byteLength: verified?.bytes ?? null,
      fileSha256: verified?.sha256 ?? null,
      failureCode,
      recordedAt,
    });
    transact(this.#db, () => {
      this.#db.prepare(
        `INSERT INTO export_receipts(
           receipt_id, preparation_id, approval_id, outcome, final_path, byte_length, file_sha256, failure_code, recorded_at,
           canonical_json, sha256
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(receiptId, input.preparationId, approvalId, written.outcome, preparation.destination, verified?.bytes ?? null,
        verified?.sha256 ?? null, failureCode, recordedAt, receipt.json, receipt.digest);
    });
    return this.#receiptProjection(row, this.#outcomeRow(input.preparationId)!);
  }

  /**
   * The main process's step before it approves a PDF (Issue #500, S64b): the page the preparation bound is laid out
   * again, checked against it, and staged inside AI7's own data, with where the printed file goes. A format the service
   * writes itself, or a preparation already approved, needs no print.
   */
  async stage(input: StageManuscriptExportInput, available: boolean): Promise<ManuscriptExportStageProjection> {
    this.#requireAvailable(available);
    requireExport(
      isRecord(input) && typeof input.bookId === 'string' && UUID_PATTERN.test(input.bookId) &&
        typeof input.preparationId === 'string' && UUID_PATTERN.test(input.preparationId),
      'EXPORT_APPROVAL_INVALID',
      '导出批准请求无效。',
    );
    const row = this.#preparationRow(input.bookId, input.preparationId);
    const preparation = this.#preparationProjection(row);
    if (preparation.format !== 'pdf' || this.#outcomeRow(input.preparationId) !== undefined) return { format: preparation.format, print: null };
    const resolved = this.#preparedTarget(input.bookId, row);
    const plan = await this.#plan(input.bookId, resolved, preparation.options, 'pdf');
    this.#requirePlanBinding(row, plan);
    const page = this.#render(plan, 'pdf', true).bytes!;
    requireExport(sha256Hex(page) === preparation.technical.payloadDigest, 'EXPORT_PAYLOAD_CHANGED',
      '稿件或标记在准备导出后有了变化，请重新准备导出。');
    const { pagePath, pdfPath } = await this.#stagingPaths(preparation.technical.effectIntentId);
    await rm(pdfPath, { force: true });
    await writeFile(pagePath, page);
    return { format: 'pdf', print: { pagePath, pdfPath } };
  }

  async #stagingPaths(effectIntentId: string): Promise<{ pagePath: string; pdfPath: string }> {
    const directory = await ensureCanonicalDataDirectory(this.#environment.dataRoot, EXPORT_STAGING_DIRECTORY);
    return { pagePath: join(directory, `${effectIntentId}.html`), pdfPath: join(directory, `${effectIntentId}.pdf`) };
  }

  /** The printed PDF of one preparation: it must exist and read as a PDF, or nothing is approved. */
  async #printed(preparation: ManuscriptExportPreparationProjection): Promise<Uint8Array> {
    const { pdfPath } = await this.#stagingPaths(preparation.technical.effectIntentId);
    let bytes: Uint8Array;
    try {
      const info = await lstat(pdfPath);
      requireExport(info.isFile() && !info.isSymbolicLink(), 'EXPORT_PDF_NOT_PRINTED', EXPORT_PDF_NOT_PRINTED);
      bytes = await readFile(pdfPath);
    } catch (error) {
      if (error instanceof ExportLedgerError) throw error;
      throw new ExportLedgerError('EXPORT_PDF_NOT_PRINTED', EXPORT_PDF_NOT_PRINTED);
    }
    requireExport(bytes.byteLength > 5 && new TextDecoder().decode(bytes.subarray(0, 5)) === '%PDF-', 'EXPORT_PDF_NOT_PRINTED', EXPORT_PDF_NOT_PRINTED);
    return bytes;
  }

  /** The page and the printed file are AI7's own intermediates: once the write is over, neither is kept. */
  async #clearStaging(effectIntentId: string): Promise<void> {
    const { pagePath, pdfPath } = await this.#stagingPaths(effectIntentId);
    await rm(pagePath, { force: true }).catch(() => undefined);
    await rm(pdfPath, { force: true }).catch(() => undefined);
  }

  /** What one approved export came to, as the main process reads it before revealing the file. */
  receipt(input: InspectManuscriptExportReceiptInput): ManuscriptExportReceiptProjection {
    requireExport(
      isRecord(input) && typeof input.bookId === 'string' && UUID_PATTERN.test(input.bookId) &&
        typeof input.preparationId === 'string' && UUID_PATTERN.test(input.preparationId),
      'EXPORT_RECEIPT_INVALID',
      '导出回执请求无效。',
    );
    const row = this.#preparationRow(input.bookId, input.preparationId);
    const outcome = this.#outcomeRow(input.preparationId);
    requireExport(outcome !== undefined, 'EXPORT_RECEIPT_NOT_FOUND', '这次导出还没有批准。');
    return this.#receiptProjection(row, outcome);
  }

  /** One preparation of this Book as it was frozen (Issue #416, S67b): a package export's file, read back. */
  preparationOf(bookId: string, preparationId: string): ManuscriptExportPreparationProjection {
    return this.#preparationProjection(this.#preparationRow(bookId, preparationId));
  }

  /** What an approved preparation came to, or `null` while it is only prepared (Issue #416, S67b). */
  approvedReceipt(bookId: string, preparationId: string): ManuscriptExportReceiptProjection | null {
    const row = this.#preparationRow(bookId, preparationId);
    const outcome = this.#outcomeRow(preparationId);
    return outcome === undefined ? null : this.#receiptProjection(row, outcome);
  }

  /**
   * A Delivery Record's file (Issue #415): the newest approved export of one target between two instants that wrote its
   * file, else the newest attempt, or `null`. A later attempt that wrote nothing — a failed or unconfirmed re-export — never
   * hides the file the delivery handed over.
   */
  latestExport(bookId: string, targetKind: 'production-document-version', targetId: string, from: string, until: string | null): ManuscriptExportReceiptProjection | null {
    const row = this.#db.prepare(
      `SELECT p.preparation_id FROM export_preparations p JOIN export_approvals a ON a.preparation_id = p.preparation_id
       LEFT JOIN export_receipts r ON r.preparation_id = p.preparation_id
       WHERE p.book_id = ? AND p.target_kind = ? AND p.target_id = ? AND a.approved_at >= ? AND (? IS NULL OR a.approved_at < ?)${this.#notOfAPackage()}
       ORDER BY coalesce(r.outcome IN ('created', 'replaced'), 0) DESC, a.approved_at DESC, a.rowid DESC LIMIT 1`,
    ).get(bookId, targetKind, targetId, from, until, until) as SqlRow | undefined;
    if (row === undefined) return null;
    const preparationId = text(row.preparation_id);
    return this.#receiptProjection(this.#preparationRow(bookId, preparationId), this.#outcomeRow(preparationId)!);
  }

  /** The Book's approved exports newest first, each with what it came to, for 交付物. */
  records(bookId: string): ManuscriptExportReceiptProjection[] {
    const rows = this.#db.prepare(
      `SELECT p.preparation_id FROM export_preparations p
       JOIN export_approvals a ON a.preparation_id = p.preparation_id
       WHERE p.book_id = ?${this.#notOfAPackage()} ORDER BY a.approved_at DESC, a.rowid DESC LIMIT ?`,
    ).all(bookId, MAX_EXPORT_RECORDS_LISTED) as SqlRow[];
    return rows.map((entry) => {
      const preparationId = text(entry.preparation_id);
      return this.#receiptProjection(this.#preparationRow(bookId, preparationId), this.#outcomeRow(preparationId)!);
    });
  }

  /**
   * The files of a 图书交付包 export (Issue #416, S67b) belong to its Package Export History: 交付物's export records and a
   * Delivery Record's file read everything else.
   */
  #notOfAPackage(): string {
    const linked = this.#db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'book_delivery_package_export_files'").get() !== undefined;
    return linked ? ' AND NOT EXISTS (SELECT 1 FROM book_delivery_package_export_files f WHERE f.preparation_id = p.preparation_id)' : '';
  }

  // ---- resolving ------------------------------------------------------------------------------------

  /** The policy refusal before anything else, for a caller that records a report to export first (Issue #1430). */
  requireAvailable(available: boolean): void {
    this.#requireAvailable(available);
  }

  #requireAvailable(available: boolean): void {
    requireExport(available, 'EXPORT_POLICY_UNAVAILABLE', '对外导出策略未通过本次启动的校验，导出不可用。');
  }

  async #requireDestination(value: unknown, format: ManuscriptExportFormat): Promise<ResolvedExportDestination> {
    return resolveExportDestination(value, FORMAT_EXTENSIONS[format], this.#environment.dataRoot);
  }

  /** The file a preparation's `replace` binds, as its record holds it; `null` for a `create`. */
  #replacedFileOf(row: SqlRow): ReplacedFileIdentity | null {
    const record = parseCanonicalJson(text(row.canonical_json));
    const replaces = isRecord(record) ? record.replaces : undefined;
    if (text(row.disposition) === 'create') {
      requireExport(replaces === null, 'EXPORT_RECORD_INVALID', '导出准备记录无效。');
      return null;
    }
    requireExport(
      isRecord(replaces) && Object.keys(replaces).length === 2 && typeof replaces.bytes === 'number' && Number.isSafeInteger(replaces.bytes) &&
        replaces.bytes >= 0 && typeof replaces.sha256 === 'string' && DIGEST_PATTERN.test(replaces.sha256),
      'EXPORT_RECORD_INVALID',
      '导出准备记录无效。',
    );
    return { bytes: replaces.bytes, sha256: replaces.sha256 };
  }

  /** The Book's primary Manuscript on its working branch, with how far its working state is ahead of its revision. */
  #head(bookId: string): { manuscriptId: string; branchId: string; revisionId: string; journalSequence: number; lastCheckpointSequence: number; bookTitle: string } {
    const rows = this.#db.prepare(
      `SELECT b.title, m.manuscript_id, bws.branch_id, bws.base_revision_id, bws.journal_sequence, bws.last_checkpoint_sequence
       FROM books b
       JOIN manuscripts m ON m.book_id = b.book_id AND m.role = 'primary'
       JOIN branch_working_state bws ON bws.manuscript_id = m.manuscript_id
       WHERE b.book_id = ?`,
    ).all(bookId) as SqlRow[];
    requireExport(rows.length === 1, 'EXPORT_TARGET_NOT_FOUND', '这本书还没有可以导出的稿件。');
    const row = rows[0]!;
    return {
      bookTitle: text(row.title),
      manuscriptId: text(row.manuscript_id),
      branchId: text(row.branch_id),
      revisionId: text(row.base_revision_id),
      journalSequence: integer(row.journal_sequence),
      lastCheckpointSequence: integer(row.last_checkpoint_sequence),
    };
  }

  #revision(revisionId: string): { revisionLabel: string; revisionDigest: string; manuscriptId: string; branchId: string } {
    const row = this.#db.prepare(
      'SELECT revision_label, revision_digest, manuscript_id, branch_id FROM manuscript_revisions WHERE revision_id = ?',
    ).get(revisionId) as SqlRow | undefined;
    requireExport(row !== undefined, 'EXPORT_TARGET_NOT_FOUND', '所选版本不存在。');
    const revisionDigest = text(row.revision_digest);
    requireExport(DIGEST_PATTERN.test(revisionDigest), 'EXPORT_RECORD_INVALID', '修订版摘要无效。');
    return { revisionLabel: text(row.revision_label), revisionDigest, manuscriptId: text(row.manuscript_id), branchId: text(row.branch_id) };
  }

  /**
   * The exact version a request names. The current revision is the working branch's; when its working state
   * holds edits no revision has, the review saves them as one (`save`) and a preparation refuses, because the
   * review the editor read was of another version.
   */
  async #resolve(bookId: string, target: ExportTargetInput, save: boolean): Promise<ResolvedTarget> {
    if (target.kind === 'package-manifest') return this.#manifestTarget(bookId, target.packageVersionId, target.member ?? 'manifest');
    if (target.kind === 'report') return this.#reportTarget(bookId, target.reportId);
    if (target.kind === 'document') return this.#documentTarget(bookId, target.documentId, target.revisionId);
    let head = this.#head(bookId);
    if (target.kind === 'revision') {
      const revision = this.#revision(target.revisionId);
      requireExport(revision.manuscriptId === head.manuscriptId && revision.branchId === head.branchId, 'EXPORT_TARGET_NOT_FOUND', '所选版本不属于本书主稿。');
      return { ...revision, kind: 'revision', revisionId: target.revisionId, targetKind: 'manuscript-revision', targetId: target.revisionId,
        milestoneId: null, milestoneLabel: null, bookTitle: head.bookTitle, savedForExport: false, report: null, document: null, manifest: null };
    }
    if (target.kind === 'milestone') {
      const row = this.#db.prepare(
        `SELECT mv.milestone_id, mv.label, mv.revision_id FROM milestone_versions mv
         WHERE mv.milestone_id = ? AND mv.manuscript_id = ? AND mv.branch_id = ?`,
      ).get(target.milestoneId, head.manuscriptId, head.branchId) as SqlRow | undefined;
      requireExport(row !== undefined, 'EXPORT_TARGET_NOT_FOUND', '所选里程碑版本不属于这本书的稿件。');
      const revisionId = text(row.revision_id);
      const revision = this.#revision(revisionId);
      return {
        kind: 'milestone', targetKind: 'milestone-version', targetId: text(row.milestone_id), milestoneId: text(row.milestone_id),
        milestoneLabel: text(row.label), revisionId, revisionLabel: revision.revisionLabel, revisionDigest: revision.revisionDigest,
        manuscriptId: head.manuscriptId, branchId: head.branchId, bookTitle: head.bookTitle, savedForExport: false, report: null,
        document: null, manifest: null,
      };
    }
    let savedForExport = false;
    if (head.journalSequence > head.lastCheckpointSequence) {
      requireExport(save, 'EXPORT_REVIEW_CHANGED', '稿件在查看导出后又有修改，请重新查看导出。');
      await this.#saveRevision(head.manuscriptId, head.branchId);
      head = this.#head(bookId);
      savedForExport = true;
    }
    const revision = this.#revision(head.revisionId);
    return {
      kind: 'current', targetKind: 'manuscript-revision', targetId: head.revisionId, milestoneId: null, milestoneLabel: null,
      revisionId: head.revisionId, revisionLabel: revision.revisionLabel, revisionDigest: revision.revisionDigest,
      manuscriptId: head.manuscriptId, branchId: head.branchId, bookTitle: head.bookTitle, savedForExport, report: null,
      document: null, manifest: null,
    };
  }

  /**
   * One recorded version of a Review Run's 审阅报告 of this Book (Issue #500, S64b part 2), read back to the digest it
   * was recorded with. A version is never rewritten, so nothing is saved first and a preparation's version stays exact.
   */
  #reportTarget(bookId: string, reportId: string): ResolvedTarget {
    const row = (this.#db.prepare(
      `SELECT rr.review_run_id, rr.version, rr.generated_at, rr.canonical_json, rr.sha256, r.book_id
       FROM review_reports rr JOIN review_runs r ON r.review_run_id = rr.review_run_id WHERE rr.report_id = ?`,
    ).get(reportId) as SqlRow | undefined) ?? this.#pendingReportRow(reportId);
    requireExport(row !== undefined && text(row.book_id) === bookId, 'EXPORT_TARGET_NOT_FOUND', '所选审阅报告不属于这本书。');
    const json = text(row.canonical_json);
    const digest = text(row.sha256);
    requireExport(sha256Hex(json) === digest, 'EXPORT_RECORD_INVALID', '审阅报告记录与其摘要不一致。');
    const recorded = parseCanonicalJson(json) as ReviewReportRecord;
    const version = integer(row.version);
    requireExport(
      isRecord(recorded) && REVIEW_REPORT_SCHEMAS.includes(recorded.schema) && recorded.version === version && recorded.reviewRunId === text(row.review_run_id),
      'EXPORT_RECORD_INVALID',
      '审阅报告记录无效。',
    );
    // The recorded version stays as it is; what the file may call 原文 is read again from the revision each finding names.
    const record = new ReviewQuotations(this.#db).report(recorded);
    const head = this.#head(bookId);
    return {
      kind: 'report', targetKind: 'report', targetId: reportId, milestoneId: null, milestoneLabel: null,
      revisionId: record.run.manuscript.revisionId, revisionLabel: record.run.manuscript.revisionLabel, revisionDigest: digest,
      manuscriptId: head.manuscriptId, branchId: head.branchId, bookTitle: head.bookTitle, savedForExport: false,
      report: { reportId, version, reviewRunId: record.reviewRunId, runLabel: record.run.label, generatedAt: text(row.generated_at), digest, record },
      document: null,
      manifest: null,
    };
  }

  /** A held 审阅报告 version (Issue #1446) in the columns `#reportTarget` reads. */
  #pendingReportRow(reportId: string): SqlRow | undefined {
    const held = this.#environment.pendingReport?.(reportId) ?? null;
    return held === null ? undefined : { review_run_id: held.reviewRunId, version: held.version, generated_at: held.generatedAt,
      canonical_json: held.canonicalJson, sha256: held.digest, book_id: held.bookId };
  }

  /** Whether a document's words began as AI7's writing draft (Issue #432, S84a), as its record's parser identity says. */
  #drafted(documentId: string): boolean {
    return this.#db.prepare('SELECT 1 FROM production_documents WHERE document_id = ? AND parser_identity IN (?, ?)')
      .get(documentId, WRITING_DRAFT_PARSER_IDENTITY, 'ai7.blank-production-document/1') !== undefined;
  }

  /**
   * One saved version of a Production Document of this Book (Issue #415, S66b; EXP-024, DELIV-003): a revision the
   * document's version ledger names, on the document's own branch. A version is never rewritten, so nothing is saved
   * first; the ledger's revision columns stay empty for it, and the version travels as the target itself.
   */
  #documentTarget(bookId: string, documentId: string, revisionId: string): ResolvedTarget {
    const row = this.#db.prepare(
      `SELECT coalesce(meta.type_id, pd.type_id) type_id, pv.version, mr.revision_label, mr.revision_digest, mr.branch_id, b.title, mb.name document_title
       FROM production_documents pd
       LEFT JOIN production_document_metadata meta ON meta.document_id = pd.document_id
       JOIN manuscripts m ON m.manuscript_id = pd.document_id AND m.role = 'production-document' AND m.book_id = pd.book_id
       JOIN production_document_versions pv ON pv.document_id = pd.document_id AND pv.revision_id = ?
       JOIN manuscript_revisions mr ON mr.revision_id = pv.revision_id AND mr.manuscript_id = pd.document_id
       JOIN books b ON b.book_id = pd.book_id
       JOIN manuscript_branches mb ON mb.branch_id = mr.branch_id
       WHERE pd.document_id = ? AND pd.book_id = ?`,
    ).get(revisionId, documentId, bookId) as SqlRow | undefined;
    requireExport(row !== undefined, 'EXPORT_TARGET_NOT_FOUND', '所选版本不是这本书的生产文档的版本。');
    const revisionDigest = text(row.revision_digest);
    requireExport(DIGEST_PATTERN.test(revisionDigest), 'EXPORT_RECORD_INVALID', '文档版本摘要无效。');
    const typeId = text(row.type_id);
    const typeLabel = documentTypeLabel(typeId, this.#db);
    const versionLabel = `版本 ${integer(row.version)}`;
    return {
      kind: 'document', targetKind: 'production-document-version', targetId: revisionId, milestoneId: null, milestoneLabel: null,
      revisionId, revisionLabel: text(row.revision_label), revisionDigest, manuscriptId: documentId, branchId: text(row.branch_id),
      bookTitle: `${text(row.title)} · ${text(row.document_title)}`, savedForExport: false, report: null,
      document: { documentId, typeId, typeLabel, versionLabel },
      manifest: null,
    };
  }

  /**
   * One frozen package version's 交付包清单 (Issue #416, S67b), as the package's owner writes it from the version's own
   * record. A version is never rewritten, so the words and their digest stay exact; the ledger's revision columns stay
   * empty for it, and the package version travels as the target itself.
   */
  #manifestTarget(bookId: string, packageVersionId: string, member: PackageMemberKind): ResolvedTarget {
    const manifest = this.#environment.packageManifest?.(bookId, packageVersionId, member) ?? null;
    requireExport(manifest !== null, 'EXPORT_TARGET_NOT_FOUND', '所选交付包版本不属于这本书。');
    requireExport(manifest.member === member && sha256Hex(manifest.markdown) === manifest.digest && DIGEST_PATTERN.test(manifest.digest),
      'EXPORT_RECORD_INVALID', '交付包记录与其摘要不一致。');
    const head = this.#head(bookId);
    return {
      kind: 'manifest', targetKind: 'book-delivery-package-version', targetId: packageVersionId, milestoneId: null, milestoneLabel: null,
      revisionId: manifest.revisionId, revisionLabel: manifest.versionLabel, revisionDigest: manifest.digest,
      manuscriptId: head.manuscriptId, branchId: head.branchId, bookTitle: head.bookTitle, savedForExport: false, report: null,
      document: null, manifest: { packageVersionId, versionLabel: manifest.versionLabel, markdown: manifest.markdown, member, fileLabel: manifest.fileLabel },
    };
  }

  /** Save the working state as a revision for the export, in bounded batches, yielding between them. */
  async #saveRevision(manuscriptId: string, branchId: string): Promise<void> {
    const owner = this.#environment.checkpointOwner;
    const work = owner.createManuscriptCheckpointWork(manuscriptId, branchId, EXPORT_CHECKPOINT_PURPOSE);
    if (work.workId === null) return;
    try {
      for (;;) {
        const progress = owner.advanceManuscriptCheckpointWork(work.workId);
        if (progress.done) break;
        await new Promise<void>((resolveYield) => setImmediate(resolveYield));
      }
      owner.finalizeManuscriptCheckpointWork(work.workId, (_checkpoint, purpose) => {
        requireExport(purpose === EXPORT_CHECKPOINT_PURPOSE, 'EXPORT_CHECKPOINT_INVALID', '导出修订版的用途无效。');
      });
    } catch (error) {
      owner.cancelManuscriptCheckpointWork(work.workId);
      throw error;
    }
  }

  /** The version a preparation froze, read again exactly: a current revision stays that revision. */
  #preparedTarget(bookId: string, row: SqlRow): ResolvedTarget {
    if (text(row.target_kind) === 'book-delivery-package-version') return this.#manifestTarget(bookId, text(row.target_id), this.#storedManifest(row).member);
    if (text(row.target_kind) === 'report') return this.#reportTarget(bookId, text(row.target_id));
    if (text(row.target_kind) === 'production-document-version') return this.#documentOfRevision(bookId, text(row.target_id));
    const head = this.#head(bookId);
    const revisionId = text(row.revision_id);
    const revision = this.#revision(revisionId);
    requireExport(revision.revisionDigest === text(row.revision_digest) && revision.manuscriptId === head.manuscriptId && revision.branchId === head.branchId,
      'EXPORT_RECORD_INVALID', '导出准备不再对应其精确修订版。');
    const milestone = text(row.target_kind) === 'milestone-version';
    const stored = parseCanonicalJson(text(row.canonical_json));
    const label = milestone
      ? (this.#db.prepare('SELECT label FROM milestone_versions WHERE milestone_id = ?').get(text(row.target_id)) as SqlRow | undefined)
      : undefined;
    return {
      kind: milestone ? 'milestone' : isRecord(stored) && stored.selectedRevision === true ? 'revision' : 'current',
      targetKind: milestone ? 'milestone-version' : 'manuscript-revision',
      targetId: text(row.target_id),
      milestoneId: milestone ? text(row.target_id) : null,
      milestoneLabel: label === undefined ? null : text(label.label),
      revisionId,
      revisionLabel: revision.revisionLabel,
      revisionDigest: revision.revisionDigest,
      manuscriptId: head.manuscriptId,
      branchId: head.branchId,
      bookTitle: head.bookTitle,
      savedForExport: false,
      report: null,
      document: null,
      manifest: null,
    };
  }

  /** The document version a preparation froze: the document is the one whose version the revision is. */
  #documentOfRevision(bookId: string, revisionId: string): ResolvedTarget {
    const row = this.#db.prepare('SELECT document_id FROM production_document_versions WHERE revision_id = ?').get(revisionId) as SqlRow | undefined;
    requireExport(row !== undefined, 'EXPORT_RECORD_INVALID', '导出准备不再对应其文档版本。');
    return this.#documentTarget(bookId, text(row.document_id), revisionId);
  }

  // ---- the export input ---------------------------------------------------------------------------------

  /** Everything the file is written from: the version's blocks, its source, the mapping and the marks on it. */
  async #plan(bookId: string, target: ResolvedTarget, options: ManuscriptExportOptions, format: ManuscriptExportFormat): Promise<ExportPlan> {
    if (target.manifest !== null) {
      // A package's 交付包清单, or its 评估记录 (Issue #429), is its owner's Markdown, written as it stands: no block, no mark, no file of the manuscript.
      requireExport(format === 'markdown', 'EXPORT_FORMAT_INVALID', '交付包的清单与记录只写成 Markdown 文件。');
      const inputDigest = canonicalRecord({
        schema: MANIFEST_INPUT_SCHEMA,
        writer: writerOf(target, format),
        packageVersionId: target.manifest.packageVersionId,
        digest: target.revisionDigest,
        ...(target.manifest.member === 'manifest' ? {} : { member: target.manifest.member }),
      }).digest;
      return { kind: 'manifest', markdown: target.manifest.markdown, inputDigest, sourceVersionId: null, writer: writerOf(target, format) };
    }
    if (target.report !== null) {
      // A report is written from its recorded version, its quotations from the revision they were reviewed in, and nothing else.
      const report = target.report;
      const input: ReportExportInput = { bookTitle: target.bookTitle, version: report.version, generatedAt: report.generatedAt, record: report.record };
      const inputDigest = canonicalRecord({
        schema: REPORT_INPUT_SCHEMA,
        writer: REPORT_EXPORT_WRITER_IDENTITIES[format],
        reportId: report.reportId,
        reportDigest: report.digest,
        // The words the file will hold, as verified now: an approval writes exactly what its review showed.
        verifiedDigest: canonicalRecord(report.record).digest,
        title: target.bookTitle,
      }).digest;
      return { kind: 'report', input, inputDigest, sourceVersionId: null, writer: REPORT_EXPORT_WRITER_IDENTITIES[format] };
    }
    const blocks = (this.#db.prepare(
      'SELECT block_id, position, kind, level, text, digest FROM manuscript_block_versions WHERE revision_id = ? ORDER BY position',
    ).all(target.revisionId) as SqlRow[]).map((row): DocxExportBlock => ({
      blockId: text(row.block_id),
      position: integer(row.position),
      kind: text(row.kind) as DocxExportBlock['kind'],
      level: row.level === null ? null : integer(row.level),
      text: text(row.text),
      digest: text(row.digest),
    }));
    requireExport(blocks.length > 0, 'EXPORT_TARGET_NOT_FOUND', '所选版本没有内容块。');
    const source = this.#db.prepare(
      `SELECT sv.source_version_id, sv.object_digest, sv.working_object_digest, sv.converter_identity, sv.parser_identity, sv.format
       FROM manuscript_revisions mr JOIN source_versions sv ON sv.source_version_id = mr.source_version_id
       WHERE mr.revision_id = ? AND sv.book_id = ?`,
    ).get(target.revisionId, bookId) as SqlRow | undefined;
    requireExport(source !== undefined, 'EXPORT_TARGET_NOT_FOUND', '所选版本缺少来源版本。');
    const sourceVersionId = text(source.source_version_id);
    const objectDigest = text(source.object_digest);
    const converter = nullableText(source.converter_identity);
    let exportSource: DocxExportSource;
    let wordPins: Omit<WordExportSourcePins, 'revisionId' | 'revisionDigest'> | null = null;
    let mapping: DocxExportSourceRow[] = [];
    let notes: ReturnType<typeof revisionNoteSources> = [];
    if (target.document !== null && (readersReportDocumentType(target.document.typeId) !== undefined || this.#drafted(target.document.documentId))) {
      // A 审稿意见 draft (Issue #429, S81c) was written from a finalized Evaluation Record, and a writing draft (Issue #432, S84a)
      // from the Book and its reference set, not from a file: each revision names the manuscript file only because every revision
      // names one, and nothing of that file belongs in it.
      exportSource = { kind: 'fresh', reason: 'no-mapping', scan: null, converter: null };
    } else if (converter !== null) {
      const working = nullableText(source.working_object_digest);
      exportSource = { kind: 'fresh', reason: 'converted', scan: working === null ? null : await this.#environment.readObject(working), converter };
    } else if (text(source.format) !== 'DOCX' || source.parser_identity === null) {
      exportSource = { kind: 'fresh', reason: 'no-mapping', scan: null, converter: null };
    } else {
      const original = await this.#environment.readObject(objectDigest);
      if (this.#wordMappingSelected(bookId, target.revisionId, sourceVersionId)) {
        const word = readWordManuscriptExportSource(this.#db, bookId, target.revisionId, sourceVersionId, original);
        exportSource = word.source;
        wordPins = word.pins;
      } else {
        ({ rows: mapping, notes } = this.#mapping(target.revisionId, sourceVersionId));
        exportSource = mapping.length === 0
          ? { kind: 'fresh', reason: 'no-mapping', scan: original, converter: null }
          : { kind: 'mapped', original, rows: mapping, textBoxes: this.#textBoxChoice(sourceVersionId, mapping), ...(notes.length > 0 ? { notes } : {}) };
      }
    }
    const marks = this.#marks(target.branchId, blocks);
    const input: DocxExportInput = { title: target.bookTitle, blocks, marks, options, source: exportSource };
    if (wordPins !== null) {
      const selected = planWordManuscriptExport(input, format, { ...wordPins, revisionId: target.revisionId, revisionDigest: target.revisionDigest });
      return { kind: 'manuscript', input, sourceVersionId, inputDigest: selected.inputDigest, writer: selected.writer, wordBinding: selected.binding };
    }
    const inputDigest = canonicalRecord({
      schema: INPUT_SCHEMA,
      writer: FORMAT_WRITERS[format],
      revisionId: target.revisionId,
      revisionDigest: target.revisionDigest,
      source: exportSource.kind === 'mapped' ? { kind: 'mapped', objectDigest, textBoxes: exportSource.textBoxes } : { kind: 'fresh', reason: exportSource.reason, objectDigest },
      mapping: sha256Hex(canonicalJson(mapping)),
      ...(notes.length > 0 ? { notes: sha256Hex(canonicalJson(notes)) } : {}),
      marks: sha256Hex(canonicalJson(marks)),
      options,
      title: target.bookTitle,
    }).digest;
    return { kind: 'manuscript', input, inputDigest, sourceVersionId, writer: FORMAT_WRITERS[format], wordBinding: null };
  }

  /** A nearer genuine legacy reimport keeps its own reader; an incomplete Word origin cannot become fresh output. */
  #wordMappingSelected(bookId: string, revisionId: string, sourceVersionId: string): boolean {
    const origin = this.#db.prepare(`SELECT 1 FROM manuscript_revisions r JOIN manuscript_import_records mir ON mir.manuscript_id = r.manuscript_id
      JOIN source_provenance sp ON sp.provenance_id = mir.provenance_id
      WHERE r.revision_id = ? AND mir.book_id = ? AND mir.source_version_id = ? AND sp.parser_identity = ?`)
      .get(revisionId, bookId, sourceVersionId, WORD_DOCX_PARSER_IDENTITY);
    if (origin === undefined) return false;
    const revision = this.#db.prepare('SELECT source_version_id, parent_revision_id FROM manuscript_revisions WHERE revision_id = ?');
    let current: string | null = revisionId;
    const seen = new Set<string>();
    for (let step = 0; current !== null && step < 100_000; step += 1) {
      requireExport(!seen.has(current), 'EXPORT_RECORD_INVALID', 'Word 导出修订版血缘存在循环。');
      seen.add(current);
      const row = revision.get(current);
      requireExport(row && row.source_version_id === sourceVersionId, 'EXPORT_RECORD_INVALID', 'Word 导出血缘越过来源边界。');
      if (this.#db.prepare('SELECT 1 FROM word_revision_imports WHERE revision_id = ?').get(current) !== undefined ||
        this.#db.prepare('SELECT 1 FROM word_manuscript_source_segments WHERE revision_id = ? LIMIT 1').get(current) !== undefined) return true;
      if (this.#db.prepare('SELECT 1 FROM manuscript_block_sources WHERE revision_id = ? LIMIT 1').get(current) !== undefined) return false;
      current = nullableText(row.parent_revision_id);
    }
    return true;
  }

  #requirePlanBinding(row: SqlRow, plan: ExportPlan): void {
    const stored = parseCanonicalJson(text(row.canonical_json));
    requireExport(isRecord(stored), 'EXPORT_PREPARATION_INVALID', '导出准备记录无法读取。');
    if (plan.kind === 'manuscript' && plan.wordBinding !== null) {
      requireWordExportBinding(stored.wordSource, plan.wordBinding);
      requireExport(stored.writer === plan.writer && stored.wordInputDigest === plan.inputDigest,
        'EXPORT_PREPARATION_INVALID', 'Word 导出准备的写入器或完整输入固定记录已经变化。');
    } else requireExport(stored.wordSource === undefined && stored.wordInputDigest === undefined && stored.writer !== WORD_DOCX_EXPORT_WRITER_IDENTITY,
      'EXPORT_PREPARATION_INVALID', 'Word 导出准备不能切换为其他来源或写入器。');
  }

  /**
   * The source-paragraph mapping of the import or reimport that made the version's lineage (ADR 0086 §3): the
   * nearest revision, the version itself or an ancestor with the same Source Version, that recorded one, with the note sources
   * that revision recorded beside it (Issue #1204).
   */
  #mapping(revisionId: string, sourceVersionId: string): { rows: DocxExportSourceRow[]; notes: ReturnType<typeof revisionNoteSources> } {
    const revision = this.#db.prepare('SELECT source_version_id, parent_revision_id FROM manuscript_revisions WHERE revision_id = ?');
    const rows = this.#db.prepare(
      `SELECT block_id, source_part, source_paragraph_index, source_paragraph_digest FROM manuscript_block_sources
       WHERE revision_id = ? AND source_version_id = ? ORDER BY source_paragraph_index`,
    );
    let current: string | null = revisionId;
    for (let step = 0; current !== null && step < 100_000; step += 1) {
      const row = revision.get(current) as SqlRow | undefined;
      if (row === undefined || text(row.source_version_id) !== sourceVersionId) return { rows: [], notes: [] };
      const found = rows.all(current, sourceVersionId) as SqlRow[];
      if (found.length > 0) {
        return { notes: revisionNoteSources(this.#db, current, sourceVersionId), rows: found.map((entry) => ({
          blockId: text(entry.block_id),
          sourcePart: text(entry.source_part) === 'text-box' ? 'text-box' : 'body',
          sourceParagraphIndex: integer(entry.source_paragraph_index),
          sourceParagraphDigest: text(entry.source_paragraph_digest),
        })) };
      }
      current = nullableText(row.parent_revision_id);
    }
    return { rows: [], notes: [] };
  }

  /** The text-box choice the import recorded, or what its mapping shows when it recorded none (a reimport). */
  #textBoxChoice(sourceVersionId: string, mapping: ReadonlyArray<DocxExportSourceRow>): 'retain' | 'merge' {
    const row = this.#db.prepare(
      `SELECT c.choice FROM import_fidelity_reviews r
       JOIN import_fidelity_choices c ON c.fidelity_review_id = r.fidelity_review_id AND c.category_key = 'text-boxes'
       WHERE r.source_version_id = ?`,
    ).get(sourceVersionId) as SqlRow | undefined;
    if (row !== undefined) return text(row.choice) === 'merge' ? 'merge' : 'retain';
    return mapping.some((entry) => entry.sourcePart === 'text-box') ? 'merge' : 'retain';
  }

  /**
   * Every live 批注, 备注 and pending 修改建议 on the version's blocks, with where it stands on that exact text: the
   * live range when the working block is still the version's block and the mark is exact there, the pinned range
   * when the version holds exactly the text the mark was pinned on, and otherwise nowhere (`moved`). An applied
   * or rejected suggestion is no pending change, and a highlight never leaves.
   */
  #marks(branchId: string, blocks: ReadonlyArray<DocxExportBlock>): DocxExportMark[] {
    const byId = new Map(blocks.map((block) => [block.blockId, block]));
    const rows = this.#db.prepare(
      `SELECT em.mark_id, em.block_id, em.kind, em.status, em.anchor_state, em.from_grapheme, em.to_grapheme,
              em.pinned_block_digest, em.pinned_from_grapheme, em.pinned_to_grapheme, em.body, em.source_kind,
              em.source_label, em.created_at, wb.digest working_digest
       FROM editorial_marks em
       LEFT JOIN working_blocks wb ON wb.branch_id = em.branch_id AND wb.block_id = em.block_id
       WHERE em.branch_id = ? AND em.status IN ('open', 'resolved', 'applied') AND em.kind <> 'personal-highlight'
       ORDER BY em.created_at, em.mark_id`,
    ).all(branchId) as SqlRow[];
    const inlineRevisions = schemaHas(this.#db, 'editor_inline_revision_marks');
    const item = this.#db.prepare(inlineRevisions
      ? `SELECT i.item_id, coalesce(r.before_text, i.current_text) current_text, coalesce(r.after_text, i.proposed_text) proposed_text
         FROM proposal_change_items i LEFT JOIN editor_inline_revision_marks r ON r.mark_id = i.mark_id WHERE i.mark_id = ?`
      : 'SELECT item_id, current_text, proposed_text FROM proposal_change_items WHERE mark_id = ?');
    const decision = this.#db.prepare('SELECT disposition, edited_text FROM proposal_item_decisions WHERE item_id = ? ORDER BY ordinal DESC LIMIT 1');
    const replies = this.#db.prepare('SELECT body, created_at FROM editorial_mark_replies WHERE mark_id = ? ORDER BY ordinal');
    const marks: DocxExportMark[] = [];
    for (const row of rows) {
      const block = byId.get(text(row.block_id));
      if (block === undefined) continue;
      const kind = text(row.kind) as DocxExportMark['kind'];
      const status = text(row.status);
      let suggestion: DocxExportMark['suggestion'] = null;
      if (kind === 'change-suggestion') {
        if (status !== 'open') continue;
        const found = item.get(text(row.mark_id)) as SqlRow | undefined;
        requireExport(found !== undefined, 'EXPORT_RECORD_INVALID', '修改建议缺少提案修改项。');
        const latest = decision.get(text(found.item_id)) as SqlRow | undefined;
        const disposition = latest === undefined ? null : text(latest.disposition);
        if (disposition === 'rejected') continue;
        suggestion = {
          currentText: text(found.current_text),
          proposedText: disposition === 'accepted-with-edit' ? text(latest!.edited_text) : text(found.proposed_text),
        };
      }
      const exactHere = text(row.anchor_state) === 'exact' && nullableText(row.working_digest) === block.digest;
      const standing: DocxExportMark['standing'] = exactHere
        ? { state: 'exact', fromGrapheme: integer(row.from_grapheme), toGrapheme: integer(row.to_grapheme) }
        : text(row.pinned_block_digest) === block.digest
          ? { state: 'exact', fromGrapheme: integer(row.pinned_from_grapheme), toGrapheme: integer(row.pinned_to_grapheme) }
          : { state: 'moved' };
      const source = text(row.source_kind);
      marks.push({
        markId: text(row.mark_id),
        blockId: block.blockId,
        kind,
        standing,
        authorLabel: kind === 'editor-note' ? EDITOR_NOTE_AUTHOR_LABEL : source === 'editor' ? EDITOR_AUTHOR_LABEL : text(row.source_label),
        createdAt: text(row.created_at),
        body: kind === 'change-suggestion' ? '' : markWording(this.#db, text(row.mark_id))(text(row.body)),
        replies: kind === 'annotation'
          ? (replies.all(text(row.mark_id)) as SqlRow[]).map((reply) => ({ body: text(reply.body), createdAt: text(reply.created_at) }))
          : [],
        resolved: kind === 'annotation' && status === 'resolved',
        suggestion,
      });
    }
    return marks;
  }

  /**
   * The file of one format, or only its review (`emit: false`): DOCX restores from the original; PDF and Markdown do
   * not; a report is laid out from its recorded version in any of them.
   */
  #render(plan: ExportPlan, format: ManuscriptExportFormat, emit: boolean): DocxExportResult {
    if (plan.kind === 'manifest') {
      return {
        bytes: emit ? new TextEncoder().encode(plan.markdown) : null,
        fidelity: [],
        degraded: false,
        restoration: 'regenerated',
        restoredBlocks: 0,
        regeneratedBlocks: 0,
        written: { annotations: 0, suggestions: 0, editorNotes: 0, replies: 0 },
      };
    }
    if (plan.kind === 'report') {
      const laid = renderReportExport(plan.input, format, { emit });
      return { ...laid, restoration: 'regenerated', restoredBlocks: 0, regeneratedBlocks: 0, written: { annotations: 0, suggestions: 0, editorNotes: 0, replies: 0 } };
    }
    const input = plan.input;
    if (format !== 'docx') {
      const laid = format === 'pdf' ? renderPdfHtmlExport(input, { emit }) : renderMarkdownExport(input, { emit });
      return { ...laid, restoration: 'regenerated', restoredBlocks: 0, regeneratedBlocks: input.blocks.length };
    }
    return this.#renderDocx(input, emit);
  }

  #renderDocx(input: DocxExportInput, emit: boolean): DocxExportResult {
    try {
      return renderDocxExport(input, { emit });
    } catch (error) {
      if (error instanceof DocxExportError && error.code === 'DOCX_EXPORT_SOURCE_UNSUPPORTED' && input.source.kind === 'mapped' && !isWordMappedDocxSource(input.source)) {
        // A document that binds WordprocessingML to no prefix is written fresh from its blocks, and says why.
        return renderDocxExport({ ...input, source: { kind: 'fresh', reason: 'unprefixed', scan: input.source.original, converter: null } }, { emit });
      }
      if (error instanceof DocxExportError) throw new ExportLedgerError(error.code, error.message);
      throw error;
    }
  }

  #reviewOf(
    bookId: string,
    target: ResolvedTarget,
    options: ManuscriptExportOptions,
    format: ManuscriptExportFormat,
    plan: ExportPlan,
    rendered: DocxExportResult,
  ): ManuscriptExportReviewProjection {
    const targetProjection = this.#targetProjection(target);
    const fidelity: ExportFidelityRowProjection[] = rendered.fidelity;
    const reviewDigest = canonicalRecord({
      schema: REVIEW_SCHEMA,
      bookId,
      target: { kind: target.targetKind, id: target.targetId, revisionId: target.revisionId },
      revisionDigest: target.revisionDigest,
      format,
      options,
      inputDigest: plan.inputDigest,
      fidelity,
    }).digest;
    // A 审阅报告 says how its own file is written; a PDF or a Markdown file is written from the manuscript's text (Issue
    // #500, S64b); only a DOCX restores from the original, or says why it cannot.
    const report = target.report;
    // Issue #874: a regenerated paragraph whose run mapping left some formatting behind is counted, never claimed whole.
    const unmapped = (rendered.unmappedBlocks ?? 0) > 0 ? `；其中 ${rendered.unmappedBlocks} 段有未能对应的行内样式、超链接或域，见保真审阅` : '';
    const restorationLine = target.manifest !== null
      ? PACKAGE_MEMBER_LINES[target.manifest.member].restoration
      : report !== null
      ? reportRestorationLine(report.version, format === 'docx' && report.record.schema !== 'ai7.review.report/1'
        ? { runCount: report.record.compilation?.runCount ?? null } : null)
      : format !== 'docx'
        ? EXPORT_TEXT_RESTORATION_LINES[format]
        : plan.kind === 'manuscript' && plan.wordBinding !== null
          ? `按「${plan.wordBinding.mode === 'suggestions' ? '转为 AI7 修订建议' : '直接并入正文（作为定稿基线）'}」及之后的稿件文字导出；${rendered.restoredBlocks} 段恢复可保留的原文件格式，${rendered.regeneratedBlocks} 段重新生成，具体损失见保真审阅${unmapped}。`
        : rendered.restoration === 'from-original'
          ? `未改过、也没有带出标记的 ${rendered.restoredBlocks} 段从原文件恢复；其余 ${rendered.regeneratedBlocks} 段按稿件文字重新写出${unmapped}。`
          : plan.kind === 'manuscript' && (plan.input.source.kind === 'mapped' || (plan.input.source.kind === 'fresh' && plan.input.source.reason === 'unprefixed'))
            ? EXPORT_UNPREFIXED_RESTORATION_LINE
            : '这份稿件没有可以对应的原文件段落，导出按稿件文字重新生成 DOCX。';
    return {
      bookId,
      bookTitle: target.bookTitle,
      target: targetProjection,
      savedForExport: target.savedForExport,
      format,
      formats: report === null ? EXPORT_FORMATS : REPORT_EXPORT_FORMATS,
      options,
      restoration: rendered.restoration,
      restorationLine,
      formatLine: target.manifest !== null ? PACKAGE_MEMBER_LINES[target.manifest.member].format : report === null ? FORMAT_LINES[format] : REPORT_FORMAT_LINES[format],
      fidelity,
      degraded: rendered.degraded,
      ...exportRetentionDisclosure(fidelity),
      suggestedFileName: target.manifest !== null
        ? target.manifest.member === 'manifest' ? PACKAGE_MANIFEST_FILE_NAME : suggestedExportFileName(target.bookTitle, target.manifest.fileLabel, format)
        : report?.record.compilation !== undefined ? bookReviewReportFileName(target.bookTitle, format)
          : suggestedExportFileName(
        target.bookTitle,
        report !== null ? reportExportLabel(report.runLabel, report.version)
          : target.document !== null ? target.document.versionLabel : target.milestoneLabel ?? target.revisionLabel,
        format,
      ),
      reviewDigest,
      technical: {
        revisionDigest: target.revisionDigest,
        sourceVersionId: plan.sourceVersionId,
        writerIdentity: plan.writer,
        inputDigest: plan.inputDigest,
      },
    };
  }

  #targetProjection(target: ResolvedTarget): ManuscriptExportTargetProjection {
    return {
      kind: target.kind === 'manifest' ? 'package-manifest' : target.kind,
      milestoneId: target.milestoneId,
      milestoneLabel: target.milestoneLabel,
      revisionId: target.revisionId,
      revisionLabel: target.revisionLabel,
      report: target.report === null
        ? null
        : { reportId: target.report.reportId, version: target.report.version, reviewRunId: target.report.reviewRunId, runLabel: target.report.runLabel },
      document: target.document,
      packageVersion: target.manifest === null ? null : { packageVersionId: target.manifest.packageVersionId, versionLabel: target.manifest.versionLabel },
    };
  }

  // ---- reading the ledger -----------------------------------------------------------------------------

  #preparationRow(bookId: string, preparationId: string): SqlRow {
    const row = this.#db.prepare('SELECT * FROM export_preparations WHERE preparation_id = ?').get(preparationId) as SqlRow | undefined;
    requireExport(row !== undefined && text(row.book_id) === bookId, 'EXPORT_PREPARATION_NOT_FOUND', '这次导出准备不存在或不属于这本书。');
    return row;
  }

  #outcomeRow(preparationId: string): SqlRow | undefined {
    return this.#db.prepare(
      `SELECT a.approval_id, a.effect_intent_id approval_intent_id, a.payload_sha256 approval_payload, a.actor, a.approved_at,
              a.canonical_json approval_json, a.sha256 approval_sha256,
              r.receipt_id, r.approval_id receipt_approval_id, r.outcome, r.final_path, r.byte_length, r.file_sha256, r.failure_code,
              r.recorded_at, r.canonical_json receipt_json, r.sha256 receipt_sha256
       FROM export_approvals a LEFT JOIN export_receipts r ON r.preparation_id = a.preparation_id
       WHERE a.preparation_id = ?`,
    ).get(preparationId) as SqlRow | undefined;
  }

  #preparationProjection(row: SqlRow): ManuscriptExportPreparationProjection {
    const preparationId = text(row.preparation_id);
    const options = requireOptions(parseCanonicalJson(text(row.options_json)));
    const fidelityJson = text(row.fidelity_json);
    const fidelity = parseCanonicalJson(fidelityJson);
    requireExport(Array.isArray(fidelity), 'EXPORT_RECORD_INVALID', '导出保真审阅记录无效。');
    const targetKind = text(row.target_kind);
    // A report's preparation names its recorded version, a document's its version; a manuscript version's, its revision.
    // A 交付包清单's is read from its own record, never written again to be read (Issue #416 review).
    const manifest = targetKind === 'book-delivery-package-version' ? this.#storedManifest(row) : null;
    const report = targetKind === 'report' ? this.#reportTarget(text(row.book_id), text(row.target_id))
      : targetKind === 'production-document-version' ? this.#documentOfRevision(text(row.book_id), text(row.target_id)) : null;
    const revisionId = manifest !== null ? manifest.revisionId : report === null ? text(row.revision_id) : report.revisionId;
    const revisionLabel = manifest !== null ? manifest.versionLabel : report === null ? this.#revision(revisionId).revisionLabel : report.revisionLabel;
    const milestoneLabel = targetKind === 'milestone-version'
      ? text((this.#db.prepare('SELECT label FROM milestone_versions WHERE milestone_id = ?').get(text(row.target_id)) as SqlRow | undefined)?.label)
      : null;
    const disposition = text(row.disposition) as ManuscriptExportDisposition;
    const stored = parseCanonicalJson(text(row.canonical_json));
    const selectedRevision = isRecord(stored) && stored.selectedRevision !== undefined;
    if (selectedRevision) requireExport(stored.selectedRevision === true && targetKind === 'manuscript-revision' && row.target_id === revisionId,
      'EXPORT_RECORD_INVALID', '导出记录没有绑定所选修订。');
    if (isRecord(stored) && (stored.wordSource !== undefined || stored.writer === WORD_DOCX_EXPORT_WRITER_IDENTITY)) {
      validateWordExportBinding(stored.wordSource);
      requireExport(typeof stored.wordInputDigest === 'string' && DIGEST_PATTERN.test(stored.wordInputDigest) &&
        stored.writer === stored.wordSource.writer && stored.wordSource.format === row.format && stored.wordSource.revisionId === revisionId &&
        stored.wordSource.revisionDigest === row.revision_digest,
      'EXPORT_PREPARATION_INVALID', 'Word 导出准备与其写入器、版本或完整输入摘要不一致。');
    }
    if (isRecord(stored) && stored.archive !== undefined) {
      requireExport(isRecord(stored.archive) && typeof stored.archive.exportId === 'string' && UUID_PATTERN.test(stored.archive.exportId) &&
        stored.archive.destination === text(row.destination) && stored.archive.memberPath === text(row.file_name),
      'EXPORT_RECORD_INVALID', '压缩包成员与导出准备不一致。');
    }
    const recordDigest = requireRecord(row.canonical_json, row.sha256, {
      schema: PREPARATION_SCHEMA,
      preparationId,
      effectIntentId: text(row.effect_intent_id),
      bookId: text(row.book_id),
      targetKind,
      targetId: text(row.target_id),
      revisionId: report === null && manifest === null ? revisionId : null,
      revisionDigest: report === null && manifest === null ? text(row.revision_digest) : null,
      revisionLabel,
      milestoneLabel,
      ...(report?.report == null ? {} : { reportDigest: report.revisionDigest }),
      ...(report?.document == null ? {} : { documentId: report.document.documentId, documentVersionDigest: report.revisionDigest }),
      ...(manifest === null ? {} : {
        packageVersionId: manifest.packageVersionId,
        manifestDigest: manifest.digest,
        ...(manifest.member === 'manifest' ? {} : { packageMember: manifest.member }),
      }),
      format: text(row.format),
      options,
      fidelitySha256: sha256Hex(fidelityJson),
      degraded: integer(row.degraded) === 1,
      reviewDigest: text(row.review_digest),
      fileName: text(row.file_name),
      destination: text(row.destination),
      disposition,
      payloadSha256: text(row.payload_sha256),
      payloadBytes: integer(row.payload_bytes),
      policyId: text(row.policy_id),
      policyVersion: text(row.policy_version),
      createdAt: text(row.created_at),
    });
    return {
      bookId: text(row.book_id),
      preparationId,
      target: manifest !== null ? {
        kind: 'package-manifest',
        milestoneId: null,
        milestoneLabel: null,
        revisionId,
        revisionLabel,
        report: null,
        document: null,
        packageVersion: { packageVersionId: manifest.packageVersionId, versionLabel: manifest.versionLabel },
      } : report !== null ? this.#targetProjection(report) : {
        kind: targetKind === 'milestone-version' ? 'milestone' : selectedRevision ? 'revision' : 'current',
        milestoneId: targetKind === 'milestone-version' ? text(row.target_id) : null,
        milestoneLabel,
        revisionId,
        revisionLabel,
        report: null,
        document: null,
        packageVersion: null,
      },
      format: requireFormat(text(row.format)),
      options,
      fidelity: fidelity as ExportFidelityRowProjection[],
      ...exportRetentionDisclosure(fidelity as ExportFidelityRowProjection[]),
      degraded: integer(row.degraded) === 1,
      fileName: text(row.file_name),
      destination: text(row.destination),
      disposition,
      dispositionLabel: EXPORT_DISPOSITION_LABELS[disposition],
      payloadBytes: integer(row.payload_bytes),
      preparedAt: text(row.created_at),
      technical: {
        effectIntentId: text(row.effect_intent_id),
        payloadDigest: text(row.payload_sha256),
        recordDigest,
        policy: `${text(row.policy_id)} ${text(row.policy_version)}`,
      },
    };
  }

  /**
   * The 交付包清单 a preparation froze, from its own record (Issue #416 review): its package version, the version's label and
   * the revision it binds from the version's frozen record, and the digest of the list as it was written then. Reading it
   * never writes the list again — the words a later release writes it in may differ, and a record never changes for them;
   * only an approval writes it again, where a difference is a changed payload. The record's own digest is checked with the
   * rest of it.
   */
  #storedManifest(row: SqlRow): { packageVersionId: string; versionLabel: string; revisionId: string; digest: string; member: PackageMemberKind } {
    const packageVersionId = text(row.target_id);
    const record = parseCanonicalJson(text(row.canonical_json));
    const digest = isRecord(record) ? record.manifestDigest : undefined;
    // A preparation made before Issue #429 names no member: it is the 交付包清单.
    const member = isRecord(record) && record.packageMember !== undefined ? record.packageMember : 'manifest';
    requireExport(isRecord(record) && record.packageVersionId === packageVersionId && typeof digest === 'string' && DIGEST_PATTERN.test(digest) &&
      (member === 'manifest' || member === 'evaluation-record'), 'EXPORT_RECORD_INVALID', '交付包清单的导出准备无效。');
    const version = this.#environment.packageVersion?.(text(row.book_id), packageVersionId) ?? null;
    requireExport(version !== null, 'EXPORT_RECORD_INVALID', '导出所属的交付包版本不存在。');
    return { packageVersionId, versionLabel: version.versionLabel, revisionId: version.revisionId, digest, member };
  }

  #receiptProjection(preparationRow: SqlRow, outcome: SqlRow): ManuscriptExportReceiptProjection {
    const preparation = this.#preparationProjection(preparationRow);
    const approvalId = text(outcome.approval_id);
    requireRecord(outcome.approval_json, outcome.approval_sha256, {
      schema: APPROVAL_SCHEMA,
      approvalId,
      preparationId: preparation.preparationId,
      effectIntentId: preparation.technical.effectIntentId,
      payloadSha256: preparation.technical.payloadDigest,
      actor: ACTOR,
      interaction: 'export-as-stated',
      approvedAt: text(outcome.approved_at),
    });
    requireExport(text(outcome.approval_intent_id) === preparation.technical.effectIntentId &&
      text(outcome.approval_payload) === preparation.technical.payloadDigest && text(outcome.actor) === ACTOR,
    'EXPORT_RECORD_INVALID', '导出批准与其准备不一致。');
    const base = {
      bookId: preparation.bookId,
      preparationId: preparation.preparationId,
      target: preparation.target,
      format: preparation.format,
      fileName: preparation.fileName,
      destination: preparation.destination,
      retention: preparation.retention,
      retentionSummary: preparation.retentionSummary,
    };
    if (outcome.receipt_id === null) {
      return {
        ...base,
        outcome: 'ambiguous',
        outcomeLabel: EXPORT_OUTCOME_LABELS.ambiguous,
        detail: EXPORT_FAILURE_DETAILS.EXPORT_INTERRUPTED!,
        byteLength: null,
        recordedAt: null,
        revealAvailable: false,
        technical: { approvalId, receiptId: null, receiptDigest: null, fileSha256: null, failureCode: 'EXPORT_INTERRUPTED' },
      };
    }
    const receiptId = text(outcome.receipt_id);
    const kind = text(outcome.outcome) as ManuscriptExportReceiptProjection['outcome'];
    const byteLength = outcome.byte_length === null ? null : integer(outcome.byte_length);
    const fileSha256 = nullableText(outcome.file_sha256);
    const failureCode = nullableText(outcome.failure_code);
    const receiptDigest = requireRecord(outcome.receipt_json, outcome.receipt_sha256, {
      schema: RECEIPT_SCHEMA,
      receiptId,
      preparationId: preparation.preparationId,
      approvalId,
      effectIntentId: preparation.technical.effectIntentId,
      outcome: kind,
      finalPath: text(outcome.final_path),
      byteLength,
      fileSha256,
      failureCode,
      recordedAt: text(outcome.recorded_at),
    });
    requireExport(text(outcome.receipt_approval_id) === approvalId && text(outcome.final_path) === preparation.destination,
      'EXPORT_RECORD_INVALID', '导出回执与其批准不一致。');
    const exported = kind === 'created' || kind === 'replaced';
    const preparedRecord = parseCanonicalJson(text(preparationRow.canonical_json));
    const archive = isRecord(preparedRecord) ? preparedRecord.archive : undefined;
    if (archive !== undefined) {
      const receiptRecord = parseCanonicalJson(text(outcome.receipt_json));
      requireExport(isRecord(receiptRecord) && canonicalJson(receiptRecord.archive) === canonicalJson(archive),
        'EXPORT_RECORD_INVALID', '压缩包成员收据与导出准备不一致。');
    }
    return {
      ...base,
      outcome: kind,
      outcomeLabel: exported ? EXPORT_OUTCOME_LABELS.exported : kind === 'ambiguous' ? EXPORT_OUTCOME_LABELS.ambiguous : EXPORT_OUTCOME_LABELS.failed,
      detail: exported
        ? archive !== undefined ? `已写入所选压缩包：「${preparation.fileName}」。`
          : kind === 'created' ? `已新建「${preparation.fileName}」。` : `已替换所选位置的「${preparation.fileName}」。`
        : EXPORT_FAILURE_DETAILS[failureCode ?? ''] ?? EXPORT_FAILURE_DETAILS.EXPORT_COMMIT_UNCERTAIN!,
      byteLength,
      recordedAt: text(outcome.recorded_at),
      revealAvailable: exported,
      technical: { approvalId, receiptId, receiptDigest, fileSha256, failureCode },
    };
  }
}

/** The options an export starts from (V2-UX-EXP-023, EXP-024). */
export function defaultExportOptions(): ManuscriptExportOptions {
  return { ...DEFAULT_MANUSCRIPT_EXPORT_OPTIONS };
}

export function inspectManuscriptExportReceipt(host: { assertAvailable(): void; readonly manuscriptExport: ManuscriptExportStore; readonly AnalysisError: typeof AnalysisError }, input: InspectManuscriptExportReceiptInput): ManuscriptExportReceiptProjection {
    host.assertAvailable();
    try {
      return host.manuscriptExport.receipt(input);
    } catch (error) {
      if (error instanceof ExportLedgerError || error instanceof host.AnalysisError) throw new StoreError(error.code, error.message);
      throw error;
    }
  }
