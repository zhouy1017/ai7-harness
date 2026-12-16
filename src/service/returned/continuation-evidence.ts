import type { DatabaseSync } from 'node:sqlite';
import type { ReturnedIdentityComparison } from '../../shared/protocol/returned-identity.js';
import type { ReturnedPremises } from '../../shared/protocol/returned-premises.js';
import type { ReviewLedgerProjection } from '../../shared/protocol/review-ledger.js';
import { canonicalJson } from '../analysis/canonical.js';
import { manuscriptDrift } from '../review/review-ledger-coverage.js';
import { readLedgerRevision, storedRecord, type LedgerRun } from '../review/review-ledger-facts.js';
import { ReviewLedgerSources, taskSources } from '../review/review-ledger-sources.js';
import { providerIdentity, type PriorCheck } from './continuation-plan.js';

type Paragraph = { blockId: string; digest: string; position: number };

/** Compare both directions. A deletion owes the two surviving sides of the *old* gap even when nothing was inserted. */
export function affectedParagraphs(before: readonly Paragraph[], after: readonly Paragraph[]) {
  const positions = (from: readonly Paragraph[], to: readonly Paragraph[]) => {
    const { changed, beside } = manuscriptDrift(from, to);
    return new Set(from.filter(b => changed.has(b.blockId) || beside.has(b.blockId)).map(b => b.position));
  };
  return { before: positions(before, after), after: positions(after, before) };
}

export const sorted = (set: ReadonlySet<number>) => [...set].sort((a, b) => a - b);

export function impact(db: DatabaseSync, run: LedgerRun, ledger: ReviewLedgerProjection, comparison: ReturnedIdentityComparison, premises: ReturnedPremises) {
  const original = readLedgerRevision(db, run).blocks;
  const returned = readLedgerRevision(db, { ...run, manuscriptRevisionId: comparison.returned.revisionId }).blocks;
  const changes = affectedParagraphs(original, returned);
  const before = new Set(changes.before), after = new Set(changes.after);
  const positions = new Map(returned.map(b => [b.blockId, b.position]));
  const byCheck = new Map<string, Set<number>>(), invalid = new Map<string, string>();
  const subjects = new Map([...ledger.members.map(m => [m.memberId, m.checkId] as const), ...ledger.judgments.map(j => [j.judgmentId, j.producer] as const)]);
  for (const item of premises.items) {
    const id = subjects.get(item.subject.id)!;
    if (item.state === 'unchanged') continue;
    const affected = byCheck.get(id) ?? new Set(changes.after);
    byCheck.set(id, affected);
    const unknown = item.changes.find(c => ['scope-unknown', 'source-withdrawn', 'content-changed', 'ambiguous', 'judgment-revised'].includes(c.cause));
    if (unknown || !item.primary.length) invalid.set(id, unknown?.detail ?? '无法确定原处。');
    for (const place of item.primary) {
      before.add(place.position);
      const now = positions.get(place.blockId);
      if (now !== undefined) { after.add(now); affected.add(now); }
      else invalid.set(id, '受影响的判断无法定位到新稿。');
    }
  }
  return { affected: { before: sorted(before), after: sorted(after) }, invalid, positionsFor: (id: string) => sorted(byCheck.get(id) ?? changes.after) };
}

/** An attached range or a similarly named task is never the source. Follow the whole run to its actual result and bound plan. */
export function checkVersion(db: DatabaseSync, run: LedgerRun, ledger: ReviewLedgerProjection, id: string) {
  const check = ledger.checks.find(c => c.checkId === id);
  const category = run.categories.find(c => c.categoryId === id);
  const own = check?.contributors.find(c => c.reviewRunId === run.reviewRunId && c.scopeKind === 'whole');
  if (!category?.task || !own?.resultSetRevisionId || !check?.state.startsWith('done') || check.contributors.length !== 1) return null;
  const row = db.prepare('SELECT canonical_json, sha256 FROM analysis_result_set_revisions WHERE revision_id = ? AND task_intent_id = ? AND manuscript_revision_id = ? AND run_record_id = ?')
    .get(own.resultSetRevisionId, category.task.taskIntentId, run.manuscriptRevisionId, own.runRecordId);
  if (!row) return null;
  const result = storedRecord(row.canonical_json, row.sha256);
  const version = (result.provenance as { planVersion: number }).planVersion;
  const plan = db.prepare("SELECT canonical_json, sha256 FROM analysis_plan_records WHERE task_intent_id = ? AND plan_version = ? AND component = 'provider-resolution-plan'")
    .get(category.task.taskIntentId, version);
  const sources = new ReviewLedgerSources(db);
  if (!plan || taskSources(db, run, category)(null).some(source => sources.refusal(run.bookId, source, run.createdAt))) return null;
  return { source: own.resultSetRevisionId, provider: providerIdentity(storedRecord(plan.canonical_json, plan.sha256)),
    prompt: (result.bindingPin as { promptContractDigest: string }).promptContractDigest, schema: String(result.schemaDigest),
    version: canonicalJson([own.contractVersion, run.executors.get(id), run.composite, run.configurationDigest]) };
}

export function earlierChecks(db: DatabaseSync, run: LedgerRun, ledger: ReviewLedgerProjection, changes: ReturnType<typeof impact>, reason: string | null) {
  const prior = new Map<string, PriorCheck>();
  for (const check of ledger.checks.filter(c => c.required)) {
    const id = check.checkId;
    const version = checkVersion(db, run, ledger, id);
    prior.set(id, { source: null, provider: null, prompt: null, schema: null, ...version, label: check.label, affected: changes.positionsFor(id),
      reason: reason ?? changes.invalid.get(id) ?? (version === null ? '上轮没有相容的整稿结果，或权限已变。' : null) });
  }
  return prior;
}
