import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { CarryContinuationInput, ContinuationInspection, ContinuationKey, ContinuationPreview, InspectContinuationInput,
  LaunchContinuationInput, PreviewContinuationInput } from '../../shared/protocol/returned-continuation.js';
import type { ReviewLedgerWriteResult } from '../../shared/protocol/review-ledger.js';
import { canonicalJson, isRecord, sha256Hex } from '../analysis/canonical.js';
import { transact } from '../analysis/run-state.js';
import { BookBriefs } from '../book-brief.js';
import { EditorialContentService } from '../editorial-content/service.js';
import { comprehensiveReviewLaunch } from '../review/comprehensive-review.js';
import { pinnedEditorialContent } from '../review/read-through-content.js';
import { ReviewLedgers } from '../review/review-ledger.js';
import { readLedgerRun, storedRecord, type LedgerRun } from '../review/review-ledger-facts.js';
import { requireStore, StoreError } from '../store-records.js';
import { decisionsOf } from './continuation-decisions.js';
import { earlierChecks, impact } from './continuation-evidence.js';
import { withContinuation, type ContinuationPlan } from './continuation-plan.js';
import type { ContinuationPorts } from './continuation-ports.js';
import { ReturnedIdentity } from './identity.js';
import { readReturnedPremises } from './premises.js';

export type { ContinuationPorts } from './continuation-ports.js';

function keyOf({ bookId, exportId, reimportRecordId, revisionId }: ContinuationKey): ContinuationKey {
  return { bookId, exportId, reimportRecordId, revisionId };
}

function snapshotBrief(db: DatabaseSync, run: LedgerRun) {
  const row = db.prepare('SELECT canonical_json, sha256 FROM task_launch_snapshots WHERE book_id = ? AND run_id = ?').get(run.bookId, run.reviewRunId);
  return row && storedRecord(row.canonical_json, row.sha256).bookBrief;
}

function exactScope(input: PreviewContinuationInput) {
  const allowed = ['bookId', 'exportId', 'reimportRecordId', 'revisionId', 'localCheck', 'confirmedWithoutChapters', 'executionConfig',
    'rememberedChoice', 'brief', 'evidenceAssuranceLevel', 'planEdits', 'skills', 'startWhen', 'clientCommandId', 'previewed'];
  requireStore(Object.keys(input).every(k => allowed.includes(k)), 'RETURNED_SCOPE_INVALID', '返稿补检只使用本书全面审阅的范围与工序。');
}

/** No parallel ledger or launch authority. A preview and the write transaction ask the same live owners independently. */
export class ReturnedContinuation {
  private readonly ledgers: ReviewLedgers;

  constructor(private readonly db: DatabaseSync, private readonly ports: ContinuationPorts) {
    this.ledgers = ports.ledgers ?? new ReviewLedgers(db);
  }

  private read(input: InspectContinuationInput) {
    const key = keyOf(input), { bookId, revisionId } = key;
    const confirmation = this.ports.confirmedReturn(key);
    requireStore(confirmation && confirmation.confirmationId && confirmation.confirmedAt && canonicalJson(keyOf(confirmation)) === canonicalJson(key),
      'RETURNED_UNCONFIRMED', '请先确认返稿对应本书的哪次送达。');
    const comparison = new ReturnedIdentity(this.db, { ledgers: this.ledgers }).compare({ ...key,
      ...(input.reviewRunId === undefined ? {} : { reviewRunId: input.reviewRunId }) });
    if (comparison.status === 'refused') throw new StoreError('RETURNED_MISMATCH', comparison.reason + comparison.recovery);
    requireStore(comparison.trace.state === 'import-consistent', 'RETURNED_UNPROVEN',
      comparison.trace.gaps.map(g => g.detail).join('') + '请核对送达和导入记录。');
    const { delivered, returned, branchId, manuscriptId } = comparison;
    const current = this.db.prepare(`SELECT 1 FROM branch_working_state w JOIN manuscript_revisions r ON r.revision_id = w.base_revision_id
      WHERE w.manuscript_id = ? AND w.branch_id = ? AND w.base_revision_id = ? AND w.working_digest = r.revision_digest`).get(manuscriptId, branchId, revisionId);
    requireStore(current, 'RETURNED_REVISION_CHANGED', '当前稿与确认的返稿稿次不同，请按当前稿重新对照。');
    const scope = { bookId, revisionId: delivered.revisionId, runId: delivered.ledger.reviewRunId };
    const target = returned.ledger && { bookId, revisionId, runId: returned.ledger.reviewRunId };
    requireStore(this.ports.allowed(scope, 'read') && (!target || this.ports.allowed(target, 'read')), 'RETURNED_NOT_ALLOWED', '当前无权读取这次审阅。');
    const locks = this.ports.listLockedAgreements(scope);
    const run = readLedgerRun(this.db, bookId, scope.runId);
    const old = this.ledgers.read(bookId, delivered.ledger.ledgerId);
    const next = returned.ledger && this.ledgers.read(bookId, returned.ledger.ledgerId);
    requireStore(run.scopeKind === 'whole' && run.authorized, 'RETURNED_SCOPE_INVALID', '只有已授权的整稿审阅能作为补检起点。');
    const premises = readReturnedPremises(this.db, { bookId, ledgerId: old.key.ledgerId, revision: old.revision, targetRevisionId: revisionId });
    const changes = impact(this.db, run, old, comparison, premises);
    const content = new EditorialContentService(this.db).freeze(bookId);
    const contentMatches = pinnedEditorialContent(this.db, bookId, scope.runId, scope.revisionId)?.digest === content.digest;
    const brief = snapshotBrief(this.db, run);
    const nextRun = target && readLedgerRun(this.db, bookId, target.runId);
    requireStore(!next || this.ledgers.find(bookId, revisionId)?.ledgerId === next.key.ledgerId,
      'RETURNED_LEDGER_CHANGED', '新稿已有更新的审阅底账，请重新对照。');
    const compatible = nextRun !== null && nextRun.scopeKind === 'whole' && nextRun.authorized && contentMatches &&
      pinnedEditorialContent(this.db, bookId, nextRun.reviewRunId, revisionId)?.digest === content.digest &&
      isRecord(brief) && new BookBriefs(this.db).current(bookId).version === brief.version &&
      canonicalJson(brief) === canonicalJson(snapshotBrief(this.db, nextRun) ?? null);
    const currentPremises = compatible && next ? readReturnedPremises(this.db, { bookId, ledgerId: next.key.ledgerId,
      revision: next.revision, targetRevisionId: revisionId }) : null;
    const decisions = decisionsOf(this.db, { run, old, nextRun, next, comparison, premises, locks, currentPremises, confirmationId: confirmation.confirmationId });
    const coverage = next && { complete: next.complete, deliverable: next.delivery.deliverable && next.freshness.state === 'current', gaps: next.gaps };
    const inspection: ContinuationInspection = { delivered, returned, decisions, affected: changes.affected, coverage,
      next: coverage?.deliverable ? '请核对决定，再整理交付。' : coverage ? '请先完成新稿尚未做完的检查。' : '请查看返稿补检计划。' };
    return { confirmation, inspection, comparison, premises, locks, run, old, changes, content, contentMatches, brief, next, nextRun };
  }

  inspectContinuation(input: InspectContinuationInput): ContinuationInspection {
    return this.read(input).inspection;
  }

  private prepare(input: PreviewContinuationInput) {
    exactScope(input);
    const { bookId, localCheck, confirmedWithoutChapters, executionConfig, rememberedChoice, brief, evidenceAssuranceLevel, planEdits, skills, startWhen } = input;
    const facts = this.read(keyOf(input));
    const offer = comprehensiveReviewLaunch(this.db, bookId, { localCheck, confirmedWithoutChapters: confirmedWithoutChapters ?? null });
    if (offer.state !== 'ready') throw new StoreError(offer.state === 'blocked' ? 'COMPREHENSIVE_REVIEW_BLOCKED' : 'COMPREHENSIVE_REVIEW_UNCONFIRMED',
      offer.issues.map(issue => issue.detail).join(''));
    const pin = new BookBriefs(this.db).pin(bookId, brief);
    const options = { ...(executionConfig && { executionConfig }), ...(rememberedChoice === undefined ? {} : { rememberedChoice }),
      ...(brief && { brief }), ...(evidenceAssuranceLevel && { evidenceAssuranceLevel }), ...(planEdits && { planEdits }),
      ...(skills && { skills }), ...(startWhen && { startWhen }) };
    const launch = { ...offer.launch, ...options };
    const { run, old, changes, confirmation, comparison, premises, locks, content } = facts;
    // Imported skills freeze only at authorization. The old check cannot assume the same selection.
    const mayUseSkills = skills?.requestedSkillIds.length || this.db.prepare(`SELECT 1 FROM imported_skill_execution_events e
      WHERE action = 'grant' AND mode = 'automatic' AND sequence = (SELECT max(sequence) FROM imported_skill_execution_events
      WHERE skill_id = e.skill_id) LIMIT 1`).get();
    const version = mayUseSkills ? '无法预先核对本次启用的技能。'
      : !facts.contentMatches || run.composite?.digest !== launch.procedureDefinition.digest ? '内置内容或工序版本不同。'
      : canonicalJson(facts.brief ?? null) !== canonicalJson(pin) ? '本书编辑简报有变化。' : null;
    const chain = sha256Hex(canonicalJson({ confirmation, premises, locks, launch, pin, content: content.digest, version }));
    const prior = earlierChecks(this.db, run, old, changes, version, chain, facts.nextRun, facts.next);
    const proof = sha256Hex(canonicalJson({ chain, comparison, prior: [...prior] }));
    const planning: ContinuationPlan = { bookId, revisionId: input.revisionId, proof, chain, prior, checks: new Map() };
    return { launch, planning };
  }

  previewContinuation(input: PreviewContinuationInput): ContinuationPreview {
    const { launch, planning } = this.prepare(input);
    const preview = withContinuation(this.db, planning, () => this.ports.store.previewTaskLaunch({ bookId: input.bookId,
      launch: { operation: 'launchReviewRun', input: { ...launch, clientCommandId: randomUUID() } } }, this.ports.policy));
    const { startReceipt } = preview;
    requireStore(startReceipt && planning.checks.size, 'RETURNED_PREVIEW_REQUIRED', '补检计划未就绪，请重新查看。');
    const checks = [...planning.checks.values()];
    checks.unshift({ checkId: 'local-text-check', label: '确定性检查', reason: '对新稿在本机整项检查。', recomputed: [], reused: [] });
    const reused = checks.reduce((n, c) => n + c.reused.length, 0), units = checks.reduce((n, c) => n + c.recomputed.length, 0);
    return { plan: { ...preview, startReceipt, units, scope: preview.scope + ` · 返稿补检 ${units} 个单元，复用 ${reused} 个单元` }, checks };
  }

  launchContinuation(input: LaunchContinuationInput, startWhen: 'now' | 'when-online' = 'now') {
    return transact(this.db, () => {
      const { bookId, clientCommandId, previewed } = input;
      requireStore(typeof previewed === 'string' && previewed.length > 0, 'RETURNED_PREVIEW_REQUIRED', '请先查看补检计划。');
      const { launch, planning } = this.prepare(input);
      return withContinuation(this.db, planning, () => this.ports.store.launchReviewRun({ ...launch, bookId, clientCommandId, previewed }, this.ports.policy, startWhen));
    });
  }

  carryContinuation(input: CarryContinuationInput): ReviewLedgerWriteResult {
    return transact(this.db, () => {
      const { inspection, confirmation, next } = this.read(input);
      const decision = inspection.decisions.find(d => d.identity.old.subject.kind === input.subject.kind && d.identity.old.subject.id === input.subject.id);
      const original = decision?.identity.old;
      const subject = decision?.identity.matched?.subject;
      requireStore(next && next.key.primaryReviewRunId === input.reviewRunId && subject && original?.choice && original.decidedInRevision !== null &&
        (decision?.state === 'eligible' || decision?.state === 'carried'), 'RETURNED_CARRY_REFUSED', decision?.reason ?? '请在新稿中复核这一项。');
      requireStore(input.expectedOldRevision === inspection.delivered.ledger.revision &&
        (decision.state === 'carried' || input.expectedRevision === next.revision), 'RETURNED_LEDGER_CHANGED', '审阅底账有了新决定，请重新对照。');
      return this.ledgers.decide({ bookId: input.bookId, ledgerId: next.key.ledgerId, expectedRevision: input.expectedRevision,
        clientCommandId: input.clientCommandId, choice: original.choice, note: original.note, subject }, {
        ledgerId: inspection.delivered.ledger.ledgerId, revision: original.decidedInRevision, subject: original.subject,
        exportId: input.exportId, reimportRecordId: input.reimportRecordId, confirmationId: confirmation.confirmationId });
    });
  }
}
