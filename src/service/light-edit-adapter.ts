import type { DatabaseSync } from 'node:sqlite';
import type { MechanicalScan } from '../shared/protocol/editorial-content.js';
import type { LightEditScope } from '../shared/protocol/light-edit.js';
import type { ReviewLedgerMemberProjection } from '../shared/protocol/review-ledger.js';
import { sliceGraphemes } from './analysis/factual-review-contract.js';
import { BookBriefs, pinnedBookBrief } from './book-brief.js';
import type { MechanicalContext } from './editorial-content/service.js';
import { readReviewExceptions } from './learning/review-constraints.js';
import type { LightEditFinding, LightEditLedger, LightEditReaders } from './light-edit-review.js';
import { LightEditService } from './light-edit.js';
import { requireBounded } from './manuscript/bounded-kernel.js';
import type { ReplacementRevisionStores } from './replacement-revisions.js';
import { pinnedEditorialContent } from './review/read-through-content.js';
import { readLedgerRevision, readLedgerRun, RevisionText } from './review/review-ledger-facts.js';
import { ReviewLedgers } from './review/review-ledger.js';
import { judgeQuotation } from './review/review-quotation.js';

/** Service owners only. A missing observation is not permission to substitute an empty list. */
export interface LightEditPorts extends Pick<LightEditReaders, 'applyAuthority'> {
  /** Explicitly confirmed characters, applicable style exceptions and imported/editor-marked special or doubtful paragraphs. */
  protections(db: DatabaseSync, scope: LightEditScope): Pick<MechanicalContext, 'speakers' | 'exceptions' | 'verseBlockIds'> | null;
}

function decision(member: ReviewLedgerMemberProjection | undefined): LightEditFinding['decision'] {
  if (!member) return 'undecided';
  if (member.recheck.length) return 'changed';
  if (member.decision?.choice === 'keep-here') return 'keep';
  if (member.decision?.choice === 'reject') return 'rejected';
  if (member.handling?.status === 'ignored') return 'collapsed';
  if (member.handling?.status === 'handled') return 'changed';
  return member.decision?.choice === 'accept' ? 'accepted' : 'undecided';
}

/** The ledger owns decisions and conflicts. Only a K02 scan can supply a new mechanical occurrence. */
function observations(scan: MechanicalScan, source: RevisionText, members: readonly ReviewLedgerMemberProjection[]): LightEditFinding[] {
  const rows = scan.items.map(({ itemId, anchor, ruleId, ruleVersion, proposed, basis, existingFindingId }): LightEditFinding => {
    const judged = judgeQuotation({ ...anchor, note: '', record: null }, source);
    const { blockId, fromGrapheme, toGrapheme } = anchor;
    return { id: itemId, itemId, blockId, fromGrapheme, toGrapheme, blockDigest: source.block(blockId)?.digest ?? '',
      ruleId, ruleVersion, proposed, basis, words: judged.words, level: judged.quotation.level, categoryId: 'local-text-check',
      decision: decision(existingFindingId === null ? undefined : members.find(m => m.memberId === existingFindingId)) };
  });
  for (const { ruleId, blockId, fromGrapheme, toGrapheme } of scan.excluded) {
    if (ruleId !== 'PUNC-01') continue;
    const block = source.block(blockId);
    const quote = sliceGraphemes(block?.text ?? '', fromGrapheme, toGrapheme);
    const judged = judgeQuotation({ blockId, fromGrapheme, toGrapheme, quote, note: '', record: null }, source);
    rows.push({ id: `excluded:${blockId}:${fromGrapheme}:${toGrapheme}`, itemId: null, blockId, fromGrapheme, toGrapheme,
      blockDigest: block?.digest ?? '', ruleId, ruleVersion: scan.rules.find(rule => rule.ruleId === ruleId)!.version, proposed: null,
      basis: '重复顿号需单独核对。', words: judged.words, level: judged.quotation.level, categoryId: 'local-text-check', decision: 'undecided' });
  }
  return rows;
}

function readLedger(db: DatabaseSync, scope: LightEditScope, ports: LightEditPorts): LightEditLedger | null {
  const { bookId, branchId, revisionId, reviewRunId } = scope;
  const pin = pinnedEditorialContent(db, bookId, reviewRunId, revisionId);
  requireBounded(pin, 'LIGHT_EDIT_PIN', '这次审阅未保存内置内容版本，请重新检查。');
  requireBounded(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'review_ledgers'").get(),
    'LIGHT_EDIT_SOURCE', '本书尚未接入审阅底账。');
  const ledgers = new ReviewLedgers(db);
  const ref = ledgers.find(bookId, revisionId, reviewRunId);
  if (!ref) return null;
  const ledger = ledgers.read(bookId, ref.ledgerId);
  requireBounded(ledger.key.branchId === branchId && ledger.key.manuscriptId === scope.manuscriptId &&
    ledger.freshness.state === 'current', 'LIGHT_EDIT_STALE', '审阅底账所用的稿次已变，请重新检查。');
  const brief = pinnedBookBrief(db, reviewRunId);
  requireBounded(brief?.bookId === bookId, 'LIGHT_EDIT_CONTEXT', '缺少开工时的本书简报，请重新检查。');
  requireBounded(new BookBriefs(db).current(bookId).version === brief.version,
    'LIGHT_EDIT_STALE', '本书简报已改，请按新简报重新检查。');
  const run = readLedgerRun(db, bookId, reviewRunId);
  const options = run.localPlan?.options;
  requireBounded(run.authorized && run.scopeKind === 'whole' && options?.punctuation === 'chinese-prose',
    'LIGHT_EDIT_CONTEXT', '本次审阅没有确认整稿中文标点检查范围。');
  const source = new RevisionText(readLedgerRevision(db, run));
  const protections = ports.protections(db, scope);
  const batchUnavailable = protections ? null : '缺少人物、风格例外或特殊版式记录，请逐条核对。';
  const keptPassages = ledgers.keptPlaces(bookId).map(place => {
    const { blockId, fromGrapheme, toGrapheme, state, text } = place.anchor;
    requireBounded(state === 'verbatim' && blockId && fromGrapheme !== null && toGrapheme !== null && text,
      'LIGHT_EDIT_CONTEXT', '本书有保留决定的位置待核，请先确认。');
    return { blockId, fromGrapheme, toGrapheme, quote: text, decisionId: `${place.ledgerId}:${place.revision}:${place.subject.id}` };
  });
  const existingFindings = ledger.members.flatMap(({ memberId, checkId, anchor }) => {
    const { blockId, fromGrapheme, toGrapheme } = anchor;
    if (!blockId) return [];
    return [{ findingId: memberId, ruleId: checkId, blockId, fromGrapheme: fromGrapheme ?? 0,
      toGrapheme: toGrapheme ?? source.block(blockId)!.graphemes }];
  });
  const { scale } = brief.fields.period;
  const context: MechanicalContext = {
    register: scale === 'original' ? 'preserve' : scale, speakers: protections?.speakers ?? [], keptPassages, existingFindings,
    bookTerms: options.tables?.bookTerms ?? [],
    exceptions: [...protections?.exceptions ?? [], ...options.excludedRanges.map(({ blockId, from, to }, index) => ({
      exceptionId: `excluded:${index}`, ruleId: null, literal: null, speaker: null, range: { blockId, fromGrapheme: from, toGrapheme: to },
    }))],
    verseBlockIds: [...new Set([...protections?.verseBlockIds ?? [], ...options.doubledEllipsisBlockIds,
      ...source.revision.blocks.filter(b => b.kind !== 'paragraph' || /[\t\r\n]/u.test(b.text)).map(b => b.blockId)])],
  };
  return { ...scope, pin, ledgerRevisionId: `${ref.ledgerId}:${ledger.revision}`, context, batchUnavailable,
    findings: scan => observations(scan, source, ledger.members) };
}

export function openLightEditService(stores: ReplacementRevisionStores, scope: LightEditScope, ports: LightEditPorts): LightEditService {
  return new LightEditService(stores, scope, {
    ledger: (db, target) => readLedger(db, target, ports),
    applyAuthority: (db, target, finding) => ports.applyAuthority(db, target, finding),
    readReviewExceptions,
  });
}
