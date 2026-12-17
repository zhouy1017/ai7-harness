import type { DatabaseSync } from 'node:sqlite';
import type { EditorialContentPin, MechanicalExclusionReason, MechanicalScan } from '../shared/protocol/editorial-content.js';
import type { LightEditRange, LightEditRow, LightEditScope } from '../shared/protocol/light-edit.js';
import type { ReferencedRuleVersion } from '../shared/protocol/learning.js';
import { aiLockedBlocks } from './ai-edit-locks.js';
import type { MechanicalContext } from './editorial-content/service.js';
import type { RuleNote } from '../shared/protocol/rule-note.js';
import { reviewRulingCheck, type ReviewRuling } from './learning/review-constraints.js';
import { asNumber, asString, canonicalJson, graphemes, requireBounded, sha256 } from './manuscript/bounded-kernel.js';
import { workingBlock } from './manuscript/working-positions.js';
import type { ReplacementRevisionStores } from './replacement-revisions.js';

/** Inputs from the service's ledger reader. Never deserialize these from a renderer command. */
export interface LightEditFinding extends LightEditRange {
  readonly id: string;
  /** K02's own occurrence identity on the pinned manuscript. */
  readonly itemId: string | null;
  readonly blockDigest: string;
  readonly ruleId: string;
  readonly ruleVersion: number;
  readonly proposed: string | null;
  readonly basis: string;
  readonly decision: 'undecided' | 'accepted' | 'keep' | 'rejected' | 'collapsed' | 'changed';
  readonly categoryId: string;
  readonly words: string;
  readonly level: 'verbatim' | 'candidates' | 'context' | 'unlocated';
}

export interface LightEditTask extends LightEditScope {
  readonly pin: EditorialContentPin;
}

export interface LightEditLedger extends LightEditTask {
  readonly ledgerRevisionId: string;
  readonly context: MechanicalContext | null;
  readonly batchUnavailable?: string | null;
  /** Join K02's own occurrences to the revision and decisions just read. */
  findings(scan: MechanicalScan): readonly LightEditFinding[];
}

export interface LightEditReaders {
  ledger(db: DatabaseSync, scope: LightEditScope): LightEditLedger | null;
  /** A versioned current permission, distinct from the decision, review authorization and final Apply approval. */
  applyAuthority(db: DatabaseSync, scope: LightEditScope, finding: LightEditFinding): string | null;
  readReviewExceptions(db: DatabaseSync, target: LightEditRange & {
    bookId: string; branchId: string; manuscriptRevisionId: string; replacement: string; categoryId: 'punctuation';
  }): { reason: string | null; digest: string; rules: readonly ReferencedRuleVersion[]; note?: RuleNote | null };
}

/** Mark both sides of an overlap, including ranges nested inside an earlier, longer finding. */
function overlaps(findings: readonly LightEditFinding[]): Set<string> {
  const conflicts = new Set<string>();
  let farthest: LightEditFinding | undefined;
  for (const item of [...findings].sort((a, b) => a.blockId.localeCompare(b.blockId) || a.fromGrapheme - b.fromGrapheme)) {
    if (farthest && item.blockId === farthest.blockId && item.fromGrapheme < farthest.toGrapheme) {
      conflicts.add(item.id);
      conflicts.add(farthest.id);
      if (item.toGrapheme <= farthest.toGrapheme) continue;
    }
    farthest = item;
  }
  return conflicts;
}

function decisionReason(decision: LightEditFinding['decision']): string | null {
  switch (decision) {
    case 'undecided':
    case 'accepted': return null;
    case 'keep': return '已决定本处保留。';
    case 'rejected': return '已拒绝这项建议。';
    case 'collapsed': return '同因收起的建议需先重开。';
    default: return '本处已改或决定待核。';
  }
}

export function lightEditSource({ db }: ReplacementRevisionStores, scope: LightEditScope, readers: LightEditReaders) {
  const { bookId, manuscriptId, branchId, revisionId, reviewRunId } = scope;
  const run = db.prepare(`SELECT r.journal_sequence, r.working_digest, v.revision_label, a.review_run_id authorized,
      w.base_revision_id, w.journal_sequence live_sequence, w.working_digest live_digest
    FROM review_runs r JOIN manuscripts m ON m.manuscript_id = r.manuscript_id AND m.book_id = r.book_id AND m.role = 'primary'
    JOIN manuscript_revisions v ON v.revision_id = r.manuscript_revision_id AND v.branch_id = r.branch_id AND v.manuscript_id = r.manuscript_id
    JOIN branch_working_state w ON w.branch_id = r.branch_id AND w.manuscript_id = r.manuscript_id
    LEFT JOIN review_run_authorizations a ON a.review_run_id = r.review_run_id
    WHERE r.review_run_id = ? AND r.book_id = ? AND r.manuscript_id = ? AND r.branch_id = ? AND r.manuscript_revision_id = ?`)
    .get(reviewRunId, bookId, manuscriptId, branchId, revisionId);
  requireBounded(run, 'LIGHT_EDIT_SOURCE', '这次审阅不属于本书、本稿次。');
  const ledger = readers.ledger(db, scope);
  requireBounded(ledger && ledger.bookId === bookId && ledger.manuscriptId === manuscriptId && ledger.branchId === branchId &&
    ledger.reviewRunId === reviewRunId && ledger.revisionId === revisionId && ledger.ledgerRevisionId?.trim(),
    'LIGHT_EDIT_SOURCE', '审阅底账与本书、本稿次不符，请重新预览。');
  requireBounded(run.base_revision_id === revisionId && run.live_sequence === run.journal_sequence && run.live_digest === run.working_digest,
    'LIGHT_EDIT_STALE', '稿件已变，请按新稿次重新核对。');
  requireBounded(ledger.pin, 'LIGHT_EDIT_PIN', '这次审阅未保存内置内容版本，请重新检查。');
  const { context, ledgerRevisionId, pin } = ledger;
  requireBounded(context && (context.register === null || ['light', 'preserve', 'contemporary'].includes(context.register))
    && [context.speakers, context.exceptions, context.keptPassages, context.bookTerms, context.existingFindings, context.verseBlockIds].every(Array.isArray),
    'LIGHT_EDIT_CONTEXT', '缺少本书语体、人物、例外或审阅记录，无法核对机械项。');
  return { scope, ledger, context, run, digest: sha256(canonicalJson({ ledgerRevisionId, pin, context, batchUnavailable: ledger.batchUnavailable ?? null })) };
}

const exclusionReason: Record<MechanicalExclusionReason, string> = {
  quoted: '引文或人物对话。', verse: '诗行或特殊版式。', 'competing-finding': '有重叠的修改建议。', 'longer-run': '连续三个以上顿号。',
  'not-list-items': '不能确认是普通列举。', 'repeated-words': '可能是有意重复。', 'code-or-address': '代码或地址。', 'not-body-text': '不在正文段落。',
  columns: '分栏排版。', 'ambiguous-term': '术语不明确。', 'several-forms': '有多种写法。', 'conditional-form': '写法有适用条件。',
  'confirmed-name': '已确认的专名。', 'not-one-series': '不属于同一组序号。', 'cited-work': '所引作品的序号。',
};

/** Join by K02 identity AND the ledger's exact anchor. Equal words in another occurrence cannot stand in. */
export function reviewLightEdits({ db, manuscript }: ReplacementRevisionStores, source: ReturnType<typeof lightEditSource>,
  readers: LightEditReaders, scan: MechanicalScan) {
  const { ledger, run, context } = source;
  const { branchId, revisionId, reviewRunId } = ledger;
  const matches = new Map(scan.items.map(item => [item.itemId, item]));
  const findings = ledger.findings(scan);
  requireBounded(new Set(findings.map(f => f.id)).size === findings.length && findings.every(f => f.id),
    'LIGHT_EDIT_SOURCE', '审阅项标识重复或缺失，无法确认修改位置。');
  const locks = aiLockedBlocks(db, branchId, [...new Set(findings.map(f => f.blockId))]);
  const overlapping = overlaps(findings);
  const read = db.prepare('SELECT text, digest, position FROM manuscript_block_versions WHERE revision_id = ? AND block_id = ?');
  const pending = db.prepare(`SELECT 1 FROM editorial_marks WHERE branch_id = ? AND block_id = ? AND kind = 'change-suggestion'
    AND status = 'open' AND from_grapheme < ? AND to_grapheme > ? LIMIT 1`);
  const readOnly = manuscript.branchUnderRecovery(branchId);
  const grants: unknown[] = [], preferences: unknown[] = [];
  const eligible = new Map<string, string>();
  const rows = findings.map((finding): LightEditRow => {
    const { id, blockId, blockDigest, fromGrapheme, toGrapheme, proposed, ruleVersion, ruleId } = finding;
    const range = { blockId, fromGrapheme, toGrapheme };
    const match = finding.itemId === null ? undefined : matches.get(finding.itemId);
    const basis = match?.basis ?? finding.basis;
    const reviewed = read.get(revisionId, blockId);
    const paragraph = reviewed ? asNumber(reviewed.position) : null;
    const text = reviewed ? asString(reviewed.text) : '';
    const parts = graphemes(text);
    const words = reviewed && reviewed.digest === blockDigest && Number.isSafeInteger(fromGrapheme) && Number.isSafeInteger(toGrapheme)
      && fromGrapheme >= 0 && toGrapheme > fromGrapheme && toGrapheme <= parts.length && finding.level === 'verbatim'
      ? parts.slice(fromGrapheme, toGrapheme).join('') : null;
    const original = words === finding.words ? words : null;
    const row = (exclusion: string | null) => ({ id, ...range, paragraph, original, proposed, basis, exclusion });
    if (original === null) return row(finding.level === 'candidates' ? '同文有多处，请先确认位置。' : '未能逐字核对所审稿次。');
    if (ledger.batchUnavailable) return row(ledger.batchUnavailable);
    if (ruleId !== 'PUNC-01' || ruleVersion !== 1) return row('这项建议需要逐条判断。');
    const current = workingBlock(db, branchId, blockId);
    if (!current || current.digest !== blockDigest || current.text !== text || current.position !== paragraph) return row('本段文字或位置已改。');
    if (current.kind !== 'paragraph' || manuscript.sourceObjects?.isReadOnly(revisionId, blockId) !== false) return row('特殊版式或只读内容，需单独核对。');
    if (readOnly || locks.locked.has(blockId)) return row('本处已锁定或等待恢复。');
    const decision = decisionReason(finding.decision);
    if (decision) return row(decision);
    if (overlapping.has(id)) return row('修改范围重叠，请逐处核对。');
    if (pending.get(branchId, blockId, toGrapheme, fromGrapheme)) return row('本处还有其他修改建议。');
    if (!match) {
      const excluded = scan.excluded.find(e => e.ruleId === ruleId && e.blockId === blockId && e.fromGrapheme === fromGrapheme && e.toGrapheme === toGrapheme);
      return row(excluded ? exclusionReason[excluded.reason] : '检查规则缺失或命中已变。');
    }
    if (match.ruleVersion !== ruleVersion || match.ruleId !== ruleId || match.anchor.blockId !== blockId ||
      match.anchor.fromGrapheme !== fromGrapheme || match.anchor.toGrapheme !== toGrapheme ||
      match.anchor.quote !== original || match.proposed !== proposed || proposed === null) return row('规则命中位置或拟改文字不符。');
    if (match.existingFindingId !== null) return row('本处已有其他检查的发现。');
    if (match.handling !== 'batch' || context.register === null || context.register === 'preserve') return row(match.reason);
    const grant = readers.applyAuthority(db, source.scope, finding);
    if (run.authorized === null || typeof grant !== 'string' || !grant.trim()) return row('缺少本次修改所需的授权。');
    const exceptions = readers.readReviewExceptions(db, { ...range, bookId: ledger.bookId, branchId, manuscriptRevisionId: revisionId,
      replacement: proposed, categoryId: 'punctuation' });
    requireBounded(exceptions?.digest?.trim() && Array.isArray(exceptions.rules), 'LIGHT_EDIT_CONTEXT', '本书例外无法核实，请重新预览。');
    const ruling: ReviewRuling | null = exceptions.reason !== null ? { reason: exceptions.reason, note: exceptions.note ?? null }
      : reviewRulingCheck(db, reviewRunId, finding.categoryId)({ ...range, replacement: proposed, referencedRuleVersions: exceptions.rules });
    if (ruling !== null) return { ...row(ruling.reason || '本书例外或本处决定待核。'), ...(ruling.note === null ? {} : { ruleNote: ruling.note }) };
    grants.push({ id, grant });
    preferences.push({ id, digest: exceptions.digest, rules: exceptions.rules });
    eligible.set(id, match.itemId);
    return row(null);
  });
  return { rows, eligible, revisionLabel: asString(run.revision_label), ledgerRevisionId: ledger.ledgerRevisionId,
    grants: sha256(canonicalJson(grants)), preferences: sha256(canonicalJson(preferences)),
    digest: sha256(canonicalJson({ source: source.digest, findings, rows, locks: locks.digest, journalSequence: run.journal_sequence, workingDigest: run.working_digest })) };
}
