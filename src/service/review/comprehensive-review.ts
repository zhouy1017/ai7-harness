import type { DatabaseSync } from 'node:sqlite';
import type { ReviewRunScopeRequest } from '../../shared/protocol.js';
import type { ComprehensiveReviewOfferProjection, ComprehensiveReviewStart } from '../../shared/protocol/whole-review.js';
import type { LocalCheckOptions } from '../../shared/protocol/procedures.js';
import { canonicalJson, graphemeCount, sha256Hex } from '../analysis/canonical.js';
import { rowsFrom, paragraphCount } from '../manuscript/working-positions.js';
import { compositeMembers } from '../procedures/composite.js';
import { resolveProcedureDefinition } from '../procedures/definition-store.js';
import { COMPREHENSIVE_REVIEW_PROCEDURE_ID } from '../procedures/preinstalled.js';
import { LOCAL_CHECK_CATEGORY } from './deterministic/rules.js';

/** One paragraph as the readiness check reads it. */
export interface ReadinessBlock { readonly blockId: string; readonly position: number; readonly kind: string; readonly text: string }
export interface ManuscriptIssue {
  readonly code: 'chapter-missing' | 'chapter-empty' | 'text-garbled' | 'manuscript-empty' | 'no-chapter-headings';
  readonly detail: string;
  /** Where the editor looks; `null` only when the whole manuscript is meant. */
  readonly blockId: string | null;
}
export interface ManuscriptReadiness { readonly state: 'ready' | 'needs-confirmation' | 'blocked'; readonly issues: readonly ManuscriptIssue[] }

const DIGITS: Readonly<Record<string, number>> = { 〇: 0, 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CHAPTER = /^\s*第\s*([0-9０-９]+|[〇零一二两三四五六七八九十百千]+)\s*([章回卷部篇集])/u;

function numeral(text: string): number | null {
  const plain = text.normalize('NFKC');
  if (/^\d+$/u.test(plain)) return Number(plain);
  if (!/[十百千]/u.test(plain)) return Number([...plain].map((digit) => DIGITS[digit]).join(''));
  let total = 0, digit = 0;
  for (const character of plain) {
    const unit = character === '千' ? 1000 : character === '百' ? 100 : character === '十' ? 10 : null;
    if (unit === null) { digit = DIGITS[character] ?? 0; continue; }
    total += (digit === 0 ? 1 : digit) * unit;
    digit = 0;
  }
  return total + digit;
}

/**
 * Whether a whole-book review may start on this manuscript (ADR 0113 §1; docs/prd/bc-redesign.md). A missing or garbled chapter is
 * an import to repair, so nothing is reviewed on it. A manuscript without chapter titles may be one by design: the editor says so.
 * Numbering that restarts is a new volume; only a gap inside one ascending run is a missing chapter.
 */
export function manuscriptReadiness(blocks: readonly ReadinessBlock[], confirmedWithoutChapters: boolean): ManuscriptReadiness {
  const body = blocks.filter((block) => block.kind !== 'note');
  if (!body.some((block) => block.text.trim().length > 0)) return { state: 'blocked', issues: [{ code: 'manuscript-empty', detail: '稿件里没有可以审阅的文字；请重新导入。', blockId: null }] };
  const issues: ManuscriptIssue[] = [];
  for (const block of body) {
    // Characters no manuscript is written in: a decoder's replacement mark, a stray control character, or private-use glyphs.
    const broken = [...block.text.matchAll(/[�\u0000-\u0008\u000B\u000C\u000E-\u001F]|[-]/gu)].length;
    if (broken > 0 && (block.text.includes('�') || broken * 20 >= graphemeCount(block.text))) issues.push({ code: 'text-garbled', detail: `第 ${block.position} 段有无法识别的文字；请核对原稿后重新导入。`, blockId: block.blockId });
  }
  const headings = body.filter((block) => block.kind === 'heading');
  const last = new Map<string, number>();
  for (const heading of headings) {
    const match = CHAPTER.exec(heading.text);
    const number = match === null ? null : numeral(match[1]!);
    if (match === null || number === null) continue;
    const previous = last.get(match[2]!);
    if (previous !== undefined && number > previous + 1) {
      issues.push({ code: 'chapter-missing', detail: `「${heading.text.trim()}」之前缺少第 ${previous + 1}${number === previous + 2 ? '' : ` 至第 ${number - 1}`} ${match[2]}；请核对原稿后重新导入。`, blockId: heading.blockId });
    }
    last.set(match[2]!, number);
    // A chapter heading followed at once by the next one of its kind, or by the end, lost its text.
    const next = body[body.indexOf(heading) + 1];
    // A contents page repeats the titles that stand over the text later, and loses nothing.
    const listed = headings.some((other) => other !== heading && other.text.trim() === heading.text.trim());
    if (!listed && (match[2] === '章' || match[2] === '回') && (next === undefined || next.kind === 'heading' && CHAPTER.exec(next.text)?.[2] === match[2])) {
      issues.push({ code: 'chapter-empty', detail: `「${heading.text.trim()}」没有正文；请核对原稿后重新导入。`, blockId: heading.blockId });
    }
  }
  if (issues.length > 0) return { state: 'blocked', issues };
  if (headings.length === 0 && !confirmedWithoutChapters) return { state: 'needs-confirmation', issues: [{ code: 'no-chapter-headings', detail: '没有识别到章名。如果原稿本来就不分章，请确认后开始；否则请先整理章名。', blockId: null }] };
  return { state: 'ready', issues: [] };
}

/** The inputs of the existing 审阅 start; the delivery purpose is neither asked for nor accepted. */
export type ComprehensiveReviewLaunch = ComprehensiveReviewStart;
export type ComprehensiveReviewOffer = ComprehensiveReviewOfferProjection;

const SCOPE: ReviewRunScopeRequest = { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null };
interface ConfirmedHead { readonly manuscriptId: unknown; readonly branchId: unknown; readonly revisionId: unknown; readonly workingDigest: unknown }
const currentHead = (db: DatabaseSync, bookId: string): ConfirmedHead | undefined => db.prepare(`SELECT m.manuscript_id AS manuscriptId, w.branch_id AS branchId,
  w.base_revision_id AS revisionId, w.working_digest AS workingDigest FROM branch_working_state w
  JOIN manuscripts m ON m.manuscript_id = w.manuscript_id WHERE m.book_id = ? AND m.role = 'primary'`).get(bookId) as unknown as ConfirmedHead | undefined;
const confirmationOf = (bookId: string, { manuscriptId, branchId, revisionId, workingDigest }: ConfirmedHead): string =>
  sha256Hex(canonicalJson({ schema: 'ai7.review-manuscript-confirmation/1', bookId, scope: SCOPE, manuscriptId, branchId, revisionId, workingDigest }));

/**
 * The confirmation a review was started under, for starting the same one again: it still holds while the manuscript is exactly the one
 * that review froze, and otherwise the editor is asked again.
 */
export function standingConfirmation(db: DatabaseSync, bookId: string, reviewRunId: string): string | null {
  const row = db.prepare('SELECT canonical_json FROM task_launch_snapshots WHERE run_id = ? AND book_id = ?').get(reviewRunId, bookId);
  const { confirmedWithoutChapters, manuscript } = row === undefined ? {} : JSON.parse(String(row.canonical_json)) as { confirmedWithoutChapters?: string; manuscript?: ConfirmedHead };
  const head = currentHead(db, bookId);
  if (confirmedWithoutChapters === undefined || manuscript === undefined || head === undefined) return null;
  const now = confirmationOf(bookId, head);
  return now === confirmationOf(bookId, manuscript) ? now : null;
}

/**
 * What the workbench hands to the preview and the start of 全面审阅. It reads the manuscript as it stands and writes nothing; the
 * service runs the version named here for that one review, whatever the Book's own procedure choices are. `confirmedWithoutChapters`
 * is the `manuscript` an earlier answer named and the editor confirmed: it holds for that Book, 稿次, text and scope alone, and no
 * confirmation passes a missing, empty or garbled chapter.
 */
export function comprehensiveReviewLaunch(db: DatabaseSync, bookId: string,
  input: { readonly localCheck: LocalCheckOptions; readonly confirmedWithoutChapters?: string | null }): ComprehensiveReviewOffer {
  const head = currentHead(db, bookId);
  const branchId = head === undefined ? null : String(head.branchId);
  const manuscript = head === undefined ? null : confirmationOf(bookId, head);
  const confirmed = manuscript !== null && input.confirmedWithoutChapters === manuscript;
  const blocks = branchId === null ? [] : rowsFrom(db, branchId, 1, paragraphCount(db, branchId));
  const readiness = manuscriptReadiness(blocks, confirmed);
  if (readiness.state !== 'ready') return { state: readiness.state, manuscript, issues: readiness.issues };
  const { pin, document } = resolveProcedureDefinition(db, COMPREHENSIVE_REVIEW_PROCEDURE_ID);
  return { state: 'ready', launch: { procedureDefinition: pin, categoryIds: compositeMembers(document).map((entry) => entry.member.categoryId), scope: SCOPE, localCheck: input.localCheck,
    // Carried only where it decides something, so a manuscript with chapter titles never asks for one.
    ...(confirmed && !blocks.some((block) => block.kind === 'heading') ? { confirmedWithoutChapters: manuscript } : {}) },
    offline: { categoryIds: [LOCAL_CHECK_CATEGORY], scope: SCOPE, localCheck: input.localCheck } };
}
