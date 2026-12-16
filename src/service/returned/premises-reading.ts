import type { DatabaseSync } from 'node:sqlite';
import type { CoverageManifestProjection, ReviewCategoryFindingProjection } from '../../shared/protocol.js';
import type { ReviewLedgerAnchor, ReviewLedgerJudgment, ReviewLedgerMember, ReviewLedgerProjection } from '../../shared/protocol/review-ledger.js';
import type { PremisePassage, ReturnedEvidence } from '../../shared/protocol/returned-premises.js';
import { isRecord, sha256Hex } from '../analysis/canonical.js';
import { manifestDigestIsExact, type ManifestBlockInput } from '../analysis/coverage-manifest.js';
import { sliceGraphemes } from '../analysis/factual-review-contract.js';
import { EditorialContentService } from '../editorial-content/service.js';
import { blockDigest } from '../manuscript/command-history.js';
import { READ_THROUGH_CATEGORY, type ReadingAnchor } from '../review/read-through-contract.js';
import { READ_THROUGH_RESULT_SCHEMA, type ReadThroughRecord } from '../review/read-through-kind.js';
import { readLedgerRun, storedRecord, type LedgerRevision } from '../review/review-ledger-facts.js';

type Blocks = ReadonlyMap<string, ManifestBlockInput>;
type Range = Pick<ReviewLedgerAnchor, 'blockId' | 'fromGrapheme' | 'toGrapheme' | 'text'>;

/** Fetch even a verbatim quotation again. Never accept a truncated range, a locator's guess or a heading as evidence. */
export function passage(blocks: Blocks, range: Range): PremisePassage | null {
  const { blockId, fromGrapheme, toGrapheme } = range;
  if (blockId === null || fromGrapheme === null || toGrapheme === null || !Number.isSafeInteger(fromGrapheme) ||
    !Number.isSafeInteger(toGrapheme) || fromGrapheme < 0 || toGrapheme <= fromGrapheme) return null;
  const block = blocks.get(blockId);
  if (!block || block.kind === 'heading' || block.kind === 'title' || toGrapheme > block.graphemes ||
    blockDigest(block.kind, block.level, block.text) !== block.digest) return null;
  const text = sliceGraphemes(block.text, fromGrapheme, toGrapheme);
  return text.trim() !== '' && text === range.text ? { blockId, position: block.position, digest: block.digest, fromGrapheme, toGrapheme, text } : null;
}

export interface ReadingEvidence {
  readonly evidence: readonly ReturnedEvidence[];
  readonly incomplete: boolean;
  readonly contentChange?: string;
}

/** The ledger kept related block IDs for cross-chapter findings. The card pins the result with the actual ranges. */
export function findingEvidence(db: DatabaseSync, revision: LedgerRevision, blocks: Blocks) {
  const results = new Map<string, Map<string, ReviewCategoryFindingProjection>>();
  const card = db.prepare(`SELECT f.kind_ref, f.canonical_json, f.sha256 FROM review_findings f JOIN review_runs r ON r.review_run_id = f.review_run_id
    WHERE f.review_run_id = ? AND f.finding_id = ? AND f.category_id = ? AND r.book_id = ? AND r.manuscript_revision_id = ?`);
  return (member: ReviewLedgerMember): ReturnedEvidence[] => {
    const places: ReturnedEvidence[] = [];
    const add = (range: Range) => {
      if (range.blockId === null || !member.relatedBlockIds.includes(range.blockId)) return;
      const found = passage(blocks, range);
      if (found && !places.some((item) => sameRange(item, found))) places.push({ ...found, origin: 'finding', role: 'premise' });
    };
    for (const entry of member.basis) add({ ...entry, text: entry.quote });
    if (!member.relatedBlockIds.length) return places;
    const source = member.sources.at(-1);
    if (!source) return places;
    const row = card.get(source.reviewRunId, source.findingId, member.checkId, revision.bookId, revision.revisionId);
    if (!row) return places;
    const id = storedRecord(row.canonical_json, row.sha256).resultSetRevisionId;
    if (typeof id !== 'string') return places;
    if (!results.has(id)) {
      const result = db.prepare(`SELECT r.canonical_json, r.sha256 FROM analysis_result_set_revisions r
        JOIN analysis_result_sets s ON s.result_set_id = r.result_set_id WHERE r.revision_id = ? AND s.book_id = ? AND r.manuscript_revision_id = ?`)
        .get(id, revision.bookId, revision.revisionId);
      if (!result) return places;
      const findings = storedRecord(result.canonical_json, result.sha256).findings as ReviewCategoryFindingProjection[] | undefined;
      results.set(id, new Map((findings ?? []).map((entry) => [entry.findingId, entry])));
    }
    const finding = results.get(id)!.get(String(row.kind_ref));
    if (finding?.crossChapter && sameRange(member.anchor, { ...finding.sourceRange, text: finding.quote })) {
      for (const entry of finding.crossChapter.evidence) add({ ...entry.sourceRange, text: entry.quote });
    }
    return places;
  };
}

/** The contributor of this ledger revision pins the result. Never look up a newer reading by Book or by judgment key. */
export function readingEvidence(db: DatabaseSync, ledger: ReviewLedgerProjection, revision: LedgerRevision, blocks: Blocks) {
  const contributor = ledger.checks.find((check) => check.track === 'read-through')?.contributors.at(-1);
  if (!contributor?.resultSetRevisionId || contributor.categoryId !== READ_THROUGH_CATEGORY) return null;
  const run = readLedgerRun(db, revision.bookId, contributor.reviewRunId);
  const task = run.categories.find((item) => item.categoryId === READ_THROUGH_CATEGORY)?.task;
  if (!task || !run.authorized || run.manuscriptRevisionId !== revision.revisionId) return null;
  const row = db.prepare(`SELECT r.canonical_json, r.sha256, r.coverage_manifest_sha256
    FROM analysis_result_set_revisions r JOIN analysis_result_sets s ON s.result_set_id = r.result_set_id
    WHERE r.revision_id = ? AND s.book_id = ? AND r.task_intent_id = ? AND r.run_record_id = ?
      AND r.manuscript_revision_id = ? AND r.manuscript_revision_digest = ?`)
    .get(contributor.resultSetRevisionId, revision.bookId, task.taskIntentId, contributor.runRecordId, revision.revisionId, revision.revisionDigest);
  if (!row) return null;
  const body = storedRecord(row.canonical_json, row.sha256);
  if (!isRecord(body.readingJudgments) || body.readingJudgments.schema !== READ_THROUGH_RESULT_SCHEMA) return null;
  const result = body.readingJudgments as unknown as ReadThroughRecord;
  const plan = db.prepare("SELECT canonical_json, sha256 FROM analysis_plan_records WHERE task_intent_id = ? AND component = 'coverage-manifest' AND plan_version = ?")
    .get(task.taskIntentId, (body.provenance as { planVersion?: number }).planVersion ?? 1);
  if (!plan) return null;
  const manifest = storedRecord(plan.canonical_json, plan.sha256) as unknown as CoverageManifestProjection, pin = manifest.manuscript;
  if (manifest.digest !== row.coverage_manifest_sha256 || !manifestDigestIsExact(manifest) || pin.bookId !== revision.bookId ||
    pin.manuscriptId !== revision.manuscriptId || pin.branchId !== revision.branchId || pin.revisionId !== revision.revisionId ||
    pin.revisionDigest !== revision.revisionDigest) return null;

  const closed = new Set(db.prepare("SELECT unit_ordinal FROM analysis_unit_results WHERE revision_id = ? AND state = 'closed'")
    .all(contributor.resultSetRevisionId).map((entry) => Number(entry.unit_ordinal)));
  const digests = new Map(manifest.units.flatMap((unit) => unit.blockIds.map((id, i) => [id, unit.blockDigests[i]] as const)));
  const fetched = new Set((result.check.state === 'closed' ? result.check.readBack?.blocks ?? [] : []).flatMap(({ blockId, digest }) => {
    const block = blocks.get(blockId);
    return block && digests.get(blockId) === block.digest && sha256Hex(block.text) === digest ? [blockId] : [];
  }));
  const judgments = new Map(result.judgments.map((item) => [item.judgmentKey, item]));
  const content = result.content === null ? [] : new EditorialContentService(db).checkPin(result.content.pin, revision.bookId).changes;

  return (judgment: ReviewLedgerJudgment): ReadingEvidence | null => {
    const raw = judgments.get(judgment.judgmentKey);
    if (!raw || raw.claim !== judgment.claim) return null;
    const unit = manifest.units[raw.unitOrdinal - 1];
    const window = new Set(raw.origin === 'window' && unit && closed.has(raw.unitOrdinal) ? [...unit.overlapBlockIds, ...unit.blockIds] : []);
    const inWindow = (id: string) => window.has(id) && digests.get(id) === blocks.get(id)?.digest;
    const primary = raw.primary, placed = judgment.primaryAnchors[0];
    if (!primary || placed?.state !== 'verbatim' || !sameRange(primary, placed) ||
      !(raw.origin === 'window' ? inWindow(primary.blockId) : fetched.has(primary.blockId))) return null;
    const evidence: ReturnedEvidence[] = [];
    let incomplete = false;
    const add = (role: ReturnedEvidence['role'], range: ReadingAnchor | null) => {
      const place = range && passage(blocks, range);
      const fromWindow = place && role === 'premise' && inWindow(place.blockId);
      if (!place || (!fromWindow && !fetched.has(place.blockId))) { incomplete = true; return; }
      if (!evidence.some((item) => item.role === role && sameRange(item, place))) {
        evidence.push({ ...place, role, origin: fromWindow ? 'window' : 'read-back' });
      }
    };
    const linked = (role: 'premise' | 'counterexample', range: ReadingAnchor | null, held: ReviewLedgerAnchor | null | undefined) =>
      add(role, range && held?.state === 'verbatim' && sameRange(range, held) ? range : null);
    if (raw.premises?.length !== judgment.premises?.length) incomplete = true;
    raw.premises?.forEach((premise, i) => linked('premise', premise.anchor, judgment.premises?.[i]?.anchor));
    if (raw.counterexample || judgment.counterexample) linked('counterexample', raw.counterexample?.anchor ?? null, judgment.counterexample?.anchor);
    // K03 keeps all the answers to its objections, even when the ledger shows only the strongest one.
    for (const entry of raw.reveal?.evidence ?? []) {
      if (entry.role === 'counterexample') add('counterexample', { ...entry, text: entry.quote });
    }
    // A checked block is a dependency only if named for this judgment AND actually returned by read_blocks.
    // Radius neighbours, search hits, chapter titles and the other judgments' reads never supply premises.
    for (const blockId of raw.checkedBlocks ?? []) {
      if (blockId === primary.blockId || evidence.some((place) => place.blockId === blockId)) continue;
      const block = blocks.get(blockId);
      if (block?.kind === 'heading' || block?.kind === 'title') continue;
      add('checked-block', block ? { blockId, fromGrapheme: 0, toGrapheme: block.graphemes, text: block.text } : null);
    }
    const group = raw.reveal ? 'K03' : raw.about === 'fact' && raw.fact?.context !== 'fiction' ? 'K04' : null;
    const change = content.find((entry) => entry.groupId === group);
    return { evidence, incomplete, ...(change ? { contentChange: change.message } : {}) };
  };
}

function sameRange(a: Range, b: Range): boolean {
  return a.blockId === b.blockId && a.fromGrapheme === b.fromGrapheme && a.toGrapheme === b.toGrapheme && a.text === b.text;
}
