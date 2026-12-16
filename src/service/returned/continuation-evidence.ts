import type { DatabaseSync } from 'node:sqlite';
import type { ReturnedIdentityComparison } from '../../shared/protocol/returned-identity.js';
import type { ReturnedPremises } from '../../shared/protocol/returned-premises.js';
import type { ReviewLedgerProjection } from '../../shared/protocol/review-ledger.js';
import { canonicalJson, isRecord } from '../analysis/canonical.js';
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
  if (!category?.task || !own?.resultSetRevisionId || !own.runRecordId || !own.contractVersion ||
    !check?.state.startsWith('done') || check.contributors.length !== 1) return null;
  const row = db.prepare('SELECT canonical_json, sha256 FROM analysis_result_set_revisions WHERE revision_id = ? AND task_intent_id = ? AND manuscript_revision_id = ? AND run_record_id = ?')
    .get(own.resultSetRevisionId, category.task.taskIntentId, run.manuscriptRevisionId, own.runRecordId);
  if (!row) return null;
  const result = storedRecord(row.canonical_json, row.sha256);
  if (!isRecord(result.provenance) || typeof result.provenance.planVersion !== 'number' ||
    !isRecord(result.bindingPin) || typeof result.bindingPin.promptContractDigest !== 'string' || typeof result.schemaDigest !== 'string') return null;
  const version = result.provenance.planVersion;
  const component = db.prepare('SELECT canonical_json, sha256 FROM analysis_plan_records WHERE task_intent_id = ? AND plan_version = ? AND component = ?');
  const plan = component.get(category.task.taskIntentId, version, 'provider-resolution-plan');
  const reuse = component.get(category.task.taskIntentId, version, 'reuse-plan');
  const scope = reuse && storedRecord(reuse.canonical_json, reuse.sha256).continuation;
  const pin = db.prepare("SELECT canonical_json, sha256 FROM analysis_run_states WHERE run_record_id = ? AND sequence = 1 AND state = 'authorized'").get(own.runRecordId);
  if (!pin || storedRecord(pin.canonical_json, pin.sha256).importedSkills) return null;
  const units = db.prepare('SELECT unit_ordinal, state, canonical_json, sha256 FROM analysis_unit_results WHERE revision_id = ? ORDER BY unit_ordinal').all(own.resultSetRevisionId);
  const digests = result.unitDigests;
  if (!units.length || !Array.isArray(digests) || digests.length !== units.length || units.some((unit, i) => {
    const saved = storedRecord(unit.canonical_json, unit.sha256), digest = digests[i];
    return unit.state !== 'closed' || saved.state !== unit.state || saved.unitOrdinal !== unit.unit_ordinal || !isRecord(digest) ||
      unit.unit_ordinal !== digest.unitOrdinal || unit.sha256 !== digest.sha256 || digest.state !== unit.state;
  })) return null;
  const sources = new ReviewLedgerSources(db);
  if (!plan || taskSources(db, run, category)(null).some(source => sources.refusal(run.bookId, source, run.createdAt))) return null;
  return { source: own.resultSetRevisionId, chain: isRecord(scope) ? scope.chain : null, provider: providerIdentity(storedRecord(plan.canonical_json, plan.sha256)),
    prompt: result.bindingPin.promptContractDigest, schema: result.schemaDigest,
    version: canonicalJson([own.contractVersion, run.executors.get(id) ?? null, run.composite ?? null, run.configurationDigest]) };
}

export function earlierChecks(db: DatabaseSync, run: LedgerRun, ledger: ReviewLedgerProjection, changes: ReturnType<typeof impact>, reason: string | null,
  chain: string, nextRun: LedgerRun | null, next: ReviewLedgerProjection | null) {
  const prior = new Map<string, PriorCheck>();
  for (const check of ledger.checks.filter(c => c.required)) {
    const id = check.checkId;
    // A failed return may already have completed other checks on this exact text. Only its own sealed chain can speak for them.
    const finished = nextRun && next && checkVersion(db, nextRun, next, id);
    if (finished?.chain === chain && next && !next.members.some(m => m.checkId === id && m.recheck.length)) {
      prior.set(id, { ...finished, label: check.label, affected: [], reason: null });
      continue;
    }
    const version = checkVersion(db, run, ledger, id);
    prior.set(id, { source: null, provider: null, prompt: null, schema: null, ...version, label: check.label, affected: changes.positionsFor(id),
      reason: reason ?? changes.invalid.get(id) ?? (version === null ? '上轮没有相容的整稿结果，或权限已变。' : null) });
  }
  return prior;
}
