import type { DatabaseSync } from 'node:sqlite';
import { REVIEW_LEDGER_UNRECORDED_PREMISES, type ReviewLedgerAnchor, type ReviewLedgerDecision, type ReviewLedgerProjection,
  type ReviewLedgerSourceRef, type ReviewLedgerSubject } from '../../shared/protocol/review-ledger.js';
import type { PremiseChange, PremisePassage, ReturnedPremiseItem, ReturnedPremises, ReturnedPremisesRequest } from '../../shared/protocol/returned-premises.js';
import { canonicalJson, sha256Hex } from '../analysis/canonical.js';
import { paragraphCount, rowsFrom } from '../manuscript/working-positions.js';
import { ReviewLedgers } from '../review/review-ledger.js';
import { readLedgerRevision, readLedgerRun, type LedgerRevision, type LedgerRun } from '../review/review-ledger-facts.js';
import { rememberingSources, ReviewLedgerSources } from '../review/review-ledger-sources.js';
import { comparePremises } from './premises-drift.js';
import { findingEvidence, passage, readingEvidence, type ReadingEvidence } from './premises-reading.js';

interface Basis extends ReadingEvidence {
  readonly judgment: ReturnedPremiseItem['judgment'];
  readonly primary: readonly PremisePassage[];
  readonly sources: readonly ReviewLedgerSourceRef[];
}

function dependencies(db: DatabaseSync, ledger: ReviewLedgerProjection, revision: LedgerRevision) {
  const blocks = new Map(revision.blocks.map((block) => [block.blockId, block]));
  const reading = readingEvidence(db, ledger, revision, blocks);
  const finding = findingEvidence(db, revision, blocks);
  const primaryOf = (anchors: readonly ReviewLedgerAnchor[]) => anchors.flatMap((anchor) =>
    anchor.state === 'verbatim' ? passage(blocks, anchor) ?? [] : []);
  const members = new Map(ledger.members.map((member) => [member.memberId, member]));
  const byId = new Map<string, Basis>();
  for (const judgment of ledger.judgments) {
    const primary = primaryOf(judgment.primaryAnchors);
    const cited = judgment.memberIds.flatMap((id) => members.get(id) ?? []);
    const sources = [...judgment.relies, ...cited.flatMap((member) => member.relies), ...(judgment.premises ?? []).flatMap((item) => item.source ?? [])];
    const read = judgment.producer === 'read-through' ? reading?.(judgment) : null;
    const basis: Basis = { judgment: { judgmentId: judgment.judgmentId, standing: judgment.standing }, primary, sources,
      evidence: [], incomplete: judgment.premises !== null || judgment.counterexample !== null, ...read };
    byId.set(judgment.judgmentId, basis);
    // The read-through's card is a second decision surface for the same judgement. A synthesis merely cites cards.
    if (judgment.producer === 'read-through') for (const member of cited) {
      const own = primaryOf([member.anchor]);
      if (own.length && canonicalJson(own) === canonicalJson(primary)) byId.set(member.memberId, basis);
    }
  }
  for (const member of ledger.members) {
    if (byId.has(member.memberId)) continue;
    const evidence = finding(member);
    byId.set(member.memberId, { judgment: null, primary: primaryOf([member.anchor]), evidence, sources: member.relies,
      incomplete: member.relatedBlockIds.some((id) => !evidence.some((item) => item.blockId === id)) });
  }
  return byId;
}

/** The caller can name a revision but cannot supply text or a mapping. Check its ownership before reading any of it. */
function targetBlocks(db: DatabaseSync, run: LedgerRun, targetRevisionId: string | undefined) {
  if (targetRevisionId !== undefined) {
    const target = db.prepare(`SELECT 1 FROM manuscript_revisions r JOIN manuscripts m ON m.manuscript_id = r.manuscript_id
      WHERE r.revision_id = ? AND r.manuscript_id = ? AND r.branch_id = ? AND m.book_id = ?`)
      .get(targetRevisionId, run.manuscriptId, run.branchId, run.bookId);
    return target ? readLedgerRevision(db, { ...run, manuscriptRevisionId: targetRevisionId }).blocks : null;
  }
  const working = db.prepare(`SELECT 1 FROM branch_working_state w JOIN manuscripts m ON m.manuscript_id = w.manuscript_id
    WHERE w.branch_id = ? AND w.manuscript_id = ? AND m.book_id = ?`).get(run.branchId, run.manuscriptId, run.bookId);
  return working ? rowsFrom(db, run.branchId, 1, paragraphCount(db, run.branchId)) : null;
}

const unknown = (detail: string): PremiseChange => ({ cause: 'scope-unknown', detail, recovery: '重新核对本书稿次和原文，整项复查。' });

/** Positions can shift on an unrelated insertion. The evidence, changed text and affected decision identify the reminder. */
function changeIdentity(ledger: ReviewLedgerProjection, subject: ReviewLedgerSubject, decision: ReviewLedgerDecision | null, changes: PremiseChange[]) {
  const signatures = changes.map(({ cause, anchor, before, after, source }) => canonicalJson({
    cause, role: anchor?.role, block: anchor?.blockId, from: anchor?.fromGrapheme, to: anchor?.toGrapheme,
    before: before && [before.blockId, before.digest], after: after && [after.blockId, after.digest], source,
  })).sort();
  return sha256Hex(canonicalJson([ledger.key.bookId, ledger.key.ledgerId, subject, decision?.revision ?? null, signatures]));
}

function project(db: DatabaseSync, input: ReturnedPremisesRequest): ReturnedPremises {
  const { bookId, ledgerId, targetRevisionId } = input, sources = rememberingSources(new ReviewLedgerSources(db));
  const ledgers = new ReviewLedgers(db, { sources }), ledger = ledgers.read(bookId, ledgerId, input.revision);
  const run = readLedgerRun(db, bookId, ledger.key.primaryReviewRunId), original = readLedgerRevision(db, run);
  const target = targetBlocks(db, run, targetRevisionId);
  const compare = target?.length ? comparePremises(original.blocks, target) : null;
  // A refresh can replace a judgement under the same key, including the checked blocks omitted from its ledger row.
  // Decisions pin the facts that stood at the click. Only read another snapshot when there actually was a refresh.
  const versions = db.prepare(`SELECT revision FROM review_ledger_revisions WHERE ledger_id = ? AND revision <= ?
    AND cause IN ('opened','facts-refreshed','run-attached') ORDER BY revision DESC`).all(ledgerId, ledger.revision).map((row) => Number(row.revision));
  const current = dependencies(db, ledger, original);
  const snapshots = new Map([[versions[0]!, current]]);
  const item = (subject: ReviewLedgerSubject, decision: ReviewLedgerDecision | null, revised: boolean): ReturnedPremiseItem => {
    const active = decision && decision.choice !== 'withdraw' ? decision : null;
    const at = active && versions.find((revision) => revision <= active.revision);
    if (at && !snapshots.has(at)) snapshots.set(at, dependencies(db, ledgers.read(bookId, ledgerId, at), original));
    const now = current.get(subject.id)!;
    const basis = at ? snapshots.get(at)!.get(subject.id)! : now;
    const changes: PremiseChange[] = [];
    if (!compare) changes.push(unknown('无法确认返稿属于这本书的同一稿件和分支，或所选稿次无法读取。'));
    else changes.push(...basis.evidence.flatMap(compare));
    if (basis.incomplete || (!basis.primary.length && basis.evidence.length)) changes.push(unknown('有依据或原处无法在当次读到的原文中核实。'));
    if (basis.contentChange) changes.push({ cause: 'content-changed', detail: basis.contentChange, recovery: '按当前可用的内置方法复核这项判断。' });
    const refs = [...new Map(basis.sources.map((source) => [canonicalJson(source), source])).values()];
    for (const source of refs) {
      const refusal = sources.refusal(bookId, source, run.createdAt);
      if (refusal) changes.push({ cause: 'source-withdrawn', source, ...refusal });
    }
    if (active && (revised || (basis !== now && canonicalJson(basis) !== canonicalJson(now)))) {
      changes.push({ cause: 'judgment-revised', detail: '决定之后，原判断或依据已有新版本。', recovery: '对照决定当时与现在的依据，整项复查。' });
    }
    const review = changes.length > 0;
    if (!basis.evidence.length) changes.push({ cause: 'unrecorded', detail: REVIEW_LEDGER_UNRECORDED_PREMISES, recovery: '重新查取原文，整项复查。' });
    return { subject, decision, judgment: basis.judgment, primary: basis.primary, evidence: basis.evidence, sources: refs, changes,
      state: review ? 'review' : changes.length ? 'unrecorded' : 'unchanged',
      changeId: review ? changeIdentity(ledger, subject, active, changes) : null };
  };
  const items = [
    ...ledger.judgments.map((entry) => item({ kind: 'judgment', id: entry.judgmentId }, entry.decision, entry.recheck.some((r) => r.cause === 'judgment-revised'))),
    ...ledger.members.map((entry) => item({ kind: 'member', id: entry.memberId }, entry.decision, entry.recheck.some((r) => r.cause === 'judgment-revised'))),
  ];
  return { key: ledger.key, revision: ledger.revision, targetRevisionId: targetRevisionId ?? null, items,
    affected: items.filter((entry) => entry.state === 'review').map((entry) => entry.subject),
    unrecorded: items.filter((entry) => !entry.evidence.length).map((entry) => entry.subject) };
}

/**
 * Read after ReviewLedgers.follow/refresh or decide. Their immutable revisions already persist the links.
 * No new writes, decision carry-over or agreement unlocks. Re-evaluate live source authority even for a historical ledger.
 */
export function readReturnedPremises(db: DatabaseSync, input: ReturnedPremisesRequest): ReturnedPremises {
  if (db.isTransaction) return project(db, input);
  db.exec('BEGIN');
  try { return project(db, input); } finally { db.exec('ROLLBACK'); }
}
