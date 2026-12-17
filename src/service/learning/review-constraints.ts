import type { DatabaseSync } from 'node:sqlite';
import type { TrustedOperationalScope } from '../../shared/protocol.js';
import type { ReviewFindingIdentity } from '../../shared/protocol/finding-dialogue.js';
import type { ReferencedRuleVersion } from '../../shared/protocol/learning.js';
import { AGREEMENT_SETTLED, type RuleNote } from '../../shared/protocol/rule-note.js';
import { canonicalJson, sha256Hex } from '../analysis/canonical.js';
import { BookPeople } from '../book-people.js';
import { HouseReviewPreferenceLedger, housePreferencePeopleNames } from '../house-review-preference.js';
import { LearningEligibilityError } from '../learning-eligibility.js';
import type { LibraryPin } from '../review/deterministic/library-check.js';
import { arbitrate } from '../rules/arbitrate.js';
import { agreementRules, briefRules, decisionRule, instructionRule, noteOf, rulePlace, speechReader, tableRules, textRule, type PlaceRule } from '../rules/place-rules.js';
import { requireStore } from '../store-records.js';
import { readBackgroundMemoryVersion } from './background-memory.js';
import type { EditorialMemorySnapshot } from './editorial-memory.js';
import { frozen, missingBookMemory } from './governance.js';
import { backgroundMemoryCandidate } from './governed-memory.js';
import { keptPlaceCheck } from './kept-places.js';
import { EditorialMemoryFacade } from './memory-facade.js';
import { bindingBookRule, EDITORIAL_MEMORY_REQUEST_LINES, preferenceEligible, preferenceRelevant } from './retrieval.js';
import { backgroundReferences, referencedRules } from './rule-references.js';
import { eligibleEvent } from './synthesis-sources.js';

export interface ReviewConstraintTarget {
  readonly blockId: string;
  readonly fromGrapheme: number;
  readonly toGrapheme: number;
  readonly replacement: string | null;
  readonly referencedRuleVersions?: readonly ReferencedRuleVersion[];
  /** The tables a mechanical proposal rests on, as its finding recorded them. */
  readonly standardTableIds?: readonly string[];
  readonly standardStrengths?: readonly string[];
}

/** Why a proposal is held. `note` names the rules when a rule is what holds it. */
export interface ReviewRuling { readonly reason: string; readonly note: RuleNote | null }

const UNVERIFIED = '无法核对本书的审阅依据，请重新准备这一类审阅。';
const CHANGED = '本书例外或本次采用的偏好已变化，请重新准备这一类审阅。';
const DECIDED = '这项修改与编辑在本处的决定冲突。请先核对本处决定。';

/** A decision is local evidence, never a preference mined from the reason. Follow the exact anchor and the latest decision. */
function decidedHere(db: DatabaseSync, branchId: string, categoryId: string, target: ReviewConstraintTarget): boolean {
  const rows = db.prepare(`SELECT m.from_grapheme, m.to_grapheme, i.proposed_text, d.disposition, d.edited_text,
      EXISTS(SELECT 1 FROM review_findings f JOIN review_finding_dispositions x USING(review_run_id, finding_id)
        WHERE f.mark_id=m.mark_id AND f.category_id=? AND x.disposition='ignored') AS ignored
    FROM editorial_marks m LEFT JOIN proposal_change_items i USING(mark_id)
    LEFT JOIN proposal_item_decisions d ON d.item_id=i.item_id AND d.ordinal=(
      SELECT max(ordinal) FROM proposal_item_decisions WHERE item_id=i.item_id)
    WHERE m.branch_id=? AND m.block_id=? AND m.anchor_state='exact' AND m.kind IN ('annotation','change-suggestion')
      AND m.from_grapheme <= ? AND m.to_grapheme >= ?`)
    .all(categoryId, branchId, target.blockId, target.toGrapheme, target.fromGrapheme);
  return rows.some(row => {
    const sameRange = row.from_grapheme === target.fromGrapheme && row.to_grapheme === target.toGrapheme;
    if (!sameRange && (row.to_grapheme === target.fromGrapheme || row.from_grapheme === target.toGrapheme)) return false;
    if (row.ignored) return true;
    if (row.disposition === 'rejected') return sameRange && row.proposed_text === target.replacement;
    return (row.disposition === 'accepted' || row.disposition === 'accepted-with-edit') &&
      (!sameRange || (row.edited_text ?? row.proposed_text) !== target.replacement);
  });
}

/** Re-read a plan's background versions without starting a learning pass or changing any memory. */
function backgroundCurrent(db: DatabaseSync, lines: EditorialMemorySnapshot['lines'], bookId: string, taskKind: string): boolean {
  const facade = new EditorialMemoryFacade(db);
  const host = { authority: db, memoryFacade: () => facade };
  const controls = facade.learningControls();
  if (!controls.enabled || controls.excludedBooks.has(bookId) || !facade.backgroundGrant()) return false;
  return lines.every(line => {
    const version = readBackgroundMemoryVersion(db, line.versionId);
    return version !== null && version.state === 'active' && version.operationalScope === 'ordinary-production' &&
      !db.prepare('SELECT 1 FROM background_memory_versions WHERE item_id=? AND ordinal>?').get(version.itemId, version.ordinal) &&
      (version.scope.kind === 'house' ? line.bookId === null : line.bookId === version.scope.bookId) &&
      preferenceEligible(line, { bookId, taskKind }) && !frozen(host, version, bookId) &&
      version.evidence.every(ref => eligibleEvent(host, ref) !== null);
  });
}

/** What protects places of one branch whatever task asks: 本处保留 and what was settled with the author. Never retained either. */
interface HeldPlaces { readonly kept: ReturnType<typeof keptPlaceCheck>; readonly agreements: readonly PlaceRule[] }
const heldPlaces = (db: DatabaseSync, bookId: string, branchId: string, required = false): HeldPlaces =>
  ({ kept: keptPlaceCheck(db, bookId, branchId, required), agreements: agreementRules(db, bookId, branchId) });

/** One read of the category's authority per synchronous reduction or projection. Never retain it between operations. */
export function reviewRulingCheck(db: DatabaseSync, reviewRunId: string, categoryId: string): (target: ReviewConstraintTarget) => ReviewRuling | null {
  return categoryCheck(db, reviewRunId, categoryId);
}
export function reviewConstraintCheck(db: DatabaseSync, reviewRunId: string, categoryId: string): (target: ReviewConstraintTarget) => string | null {
  const check = categoryCheck(db, reviewRunId, categoryId);
  return (target) => check(target)?.reason ?? null;
}

const refused = (reason: string) => (): ReviewRuling => ({ reason, note: null });

function categoryCheck(db: DatabaseSync, reviewRunId: string, categoryId: string, held?: HeldPlaces): (target: ReviewConstraintTarget) => ReviewRuling | null {
  const run = db.prepare(`SELECT r.branch_id, r.book_id, json_extract(c.value,'$.task.taskIntentId') task_id,
      json_extract(c.value,'$.task.kind') kind, json_extract(c.value,'$.task.planEnvelopeDigest') plan,
      json_extract(r.canonical_json,'$.ruleArbitration') arbitration, json_extract(r.canonical_json,'$.localPlan.standardTables') tables
    FROM review_runs r, json_each(r.canonical_json, '$.categories') c
    WHERE r.review_run_id=? AND json_extract(c.value, '$.categoryId')=?`).get(reviewRunId, categoryId);
  if (!run) return refused(UNVERIFIED);
  const branchId = String(run.branch_id), places = held ?? heldPlaces(db, String(run.book_id), branchId);
  // A Run from before the six layers keeps the order it was prepared under (ADR 0115 §4); what protects a place holds for every Run.
  const layered = run.arbitration === null ? null : { brief: briefRules(db, String(run.book_id), reviewRunId), speech: speechReader(db, branchId),
    tables: run.tables === null ? [] : JSON.parse(String(run.tables)) as LibraryPin[] };
  const local = (target: ReviewConstraintTarget): ReviewRuling | null => {
    const standards = layered === null ? [] : tableRules(layered.tables, target.standardTableIds ?? [], target.standardStrengths ?? [], target.replacement);
    if (target.replacement === null && !standards.some(({ kind }) => kind === 'mandatory')) return null;
    const kept = places.kept(target), decided = decidedHere(db, branchId, categoryId, target);
    const rules = [...places.agreements, ...(kept === null ? [] : [decisionRule('kept', kept)]), ...(decided ? [decisionRule('decided', DECIDED)] : []),
      ...(layered?.brief ?? []), ...standards];
    const { blockId, fromGrapheme, toGrapheme } = target, range = { blockId, fromGrapheme, toGrapheme };
    const note = noteOf(arbitrate(rules, rulePlace({ bookId: String(run.book_id), categoryId, range,
      ...(rules.some(({ scope }) => scope.speech !== null) ? { speech: layered!.speech(range) } : {}) })), kept ?? (decided ? DECIDED : undefined));
    // What cannot be checked here only makes a batch wait; one proposal the editor reads is theirs to judge.
    if (note === null || note.outcome === 'unclear') return null;
    // A finding that proposes no words is held by nothing. It only tells the editor that a requirement and a decision disagree.
    return target.replacement === null && note.outcome !== 'escalate' ? null : { reason: note.reason, note };
  };
  if (run.task_id === null || !String(run.kind).startsWith('editorial-review/')) return local;
  const taskId = String(run.task_id), bookId = String(run.book_id), kind = String(run.kind);
  const plan = db.prepare(`SELECT p.canonical_json FROM analysis_task_intents t JOIN analysis_plan_records p USING(task_intent_id)
    WHERE t.task_intent_id=? AND t.book_id=? AND t.kind=? AND p.component='plan-envelope' AND p.sha256=?`)
    .get(taskId, bookId, kind, String(run.plan));
  if (!plan || sha256Hex(String(plan.canonical_json)) !== run.plan) return refused(UNVERIFIED);
  const { editorialMemory } = JSON.parse(String(plan.canonical_json)) as { editorialMemory?: EditorialMemorySnapshot };
  try {
    const ledger = new HouseReviewPreferenceLedger(db);
    if (ledger.governanceChanged(taskId, () => housePreferencePeopleNames({ authority: db, bookPeople: new BookPeople(db) })) ||
      missingBookMemory({ authority: db, memoryFacade: () => new EditorialMemoryFacade(db) }, taskId, String(run.plan)) ||
      (editorialMemory && !backgroundCurrent(db, editorialMemory.lines, bookId, kind))) return refused(CHANGED);
    const pin = ledger.pinned(taskId);
    const expected = [...(pin === null ? [] : referencedRules(pin)), ...backgroundReferences(editorialMemory?.lines ?? [])];
    if (expected.length > EDITORIAL_MEMORY_REQUEST_LINES) return refused(UNVERIFIED);
    const rules = canonicalJson(expected);
    return (target: ReviewConstraintTarget) => local(target) ?? (rules === canonicalJson(target.referencedRuleVersions ?? []) ? null : { reason: UNVERIFIED, note: null });
  } catch (error) {
    if (error instanceof LearningEligibilityError) return refused(UNVERIFIED);
    throw error;
  }
}

export function reviewConstraintReason(db: DatabaseSync, reviewRunId: string, categoryId: string, target: ReviewConstraintTarget): string | null {
  return reviewConstraintCheck(db, reviewRunId, categoryId)(target);
}

export interface ReviewExceptionInput {
  readonly bookId: string;
  readonly branchId: string;
  readonly manuscriptRevisionId: string;
  readonly blockId: string;
  readonly fromGrapheme: number;
  readonly toGrapheme: number;
  readonly replacement: string;
  readonly categoryId: string;
  readonly operationalScope?: TrustedOperationalScope;
}

/** #1885 calls this with the service's own location and scope, at preview and again inside its write transaction.
 * A discretionary free-text exception has no proved mechanical predicate. Leave that item for individual judgment. */
export function readReviewExceptions(db: DatabaseSync, input: ReviewExceptionInput): {
  reason: string | null; digest: string; rules: readonly ReferencedRuleVersion[]; note: RuleNote | null;
} {
  const { bookId, branchId, manuscriptRevisionId, blockId, categoryId, fromGrapheme, toGrapheme, operationalScope = 'ordinary-production' } = input;
  const current = db.prepare(`SELECT w.grapheme_length, w.digest, s.journal_sequence FROM branch_working_state s
    JOIN manuscripts m USING(manuscript_id) JOIN working_blocks w USING(branch_id)
    JOIN manuscript_revisions r ON r.revision_id=s.base_revision_id AND r.branch_id=s.branch_id AND r.manuscript_id=s.manuscript_id
    WHERE m.book_id=? AND s.branch_id=? AND r.revision_id=? AND w.block_id=?`).get(bookId, branchId, manuscriptRevisionId, blockId);
  const answer = (reason: string | null, rules: readonly ReferencedRuleVersion[] = [], note: RuleNote | null = null) => ({
    reason, rules, note, digest: sha256Hex(canonicalJson({ input, current: current ?? null, reason, rules })),
  });
  if (!current || !categoryId || !Number.isSafeInteger(fromGrapheme) || !Number.isSafeInteger(toGrapheme) ||
      fromGrapheme < 0 || toGrapheme <= fromGrapheme || toGrapheme > Number(current.grapheme_length)) return answer(UNVERIFIED);
  const held = placeNote(heldPlaces(db, bookId, branchId, true), bookId, { blockId, fromGrapheme, toGrapheme }, input.replacement);
  if (held) return answer(held.reason, [], held);
  // PUNC-01 is produced by the local checker. Existing editor instructions can also be filed under 规范用语.
  const categories = categoryId === 'punctuation' || categoryId === 'local-text-check'
    ? ['punctuation', 'local-text-check', 'typos-and-usage'] : [categoryId];
  if (categories.some(id => decidedHere(db, branchId, id, input))) return answer(DECIDED);
  const contexts = categories.map(id => ({ bookId, taskKind: `editorial-review/${id}` }));
  const ledger = new HouseReviewPreferenceLedger(db);
  const candidates = ledger.candidates(operationalScope, { bookId, blockId }, housePreferencePeopleNames({ authority: db, bookPeople: new BookPeople(db) }));
  const manual = candidates.filter(line => bindingBookRule(line) && line.active && line.bookId === bookId &&
    contexts.some(context => preferenceRelevant(line, context)));
  if (manual.some(line => !contexts.some(context => preferenceEligible(line, context)))) return answer(UNVERIFIED);
  if (operationalScope === 'ordinary-production') {
    const rows = db.prepare(`SELECT version_id FROM background_memory_versions m
      WHERE m.operational_scope='ordinary-production' AND m.book_id=? AND m.origin='editor' AND m.state='active'
        AND NOT EXISTS (SELECT 1 FROM background_memory_versions n WHERE n.item_id=m.item_id AND n.ordinal>m.ordinal)
      ORDER BY m.item_id`).all(bookId);
    for (const row of rows) {
      const version = readBackgroundMemoryVersion(db, String(row.version_id));
      if (!version) return answer(UNVERIFIED);
      const line = backgroundMemoryCandidate(version);
      const context = contexts.find(item => preferenceRelevant(line, item));
      if (context && backgroundCurrent(db, [line], bookId, context.taskKind)) manual.push(line);
    }
  }
  // Free text names no place a program can check, so a batch leaves the item to the editor. House wording alone never stops one.
  const people = candidates.filter((line) => line.person !== undefined && contexts.some((context) => preferenceEligible(line, context)));
  const texts = [...manual, ...people].map((line) => textRule(line));
  const note = noteOf(arbitrate(texts, rulePlace({ bookId, range: { blockId, fromGrapheme, toGrapheme } })), manual.length > 0 ? '本书有适用的编辑例外，请逐项核对后处理。'
    : people.some((line) => line.person === 'author') ? '这位作者有适用的规则，请逐项核对后处理。' : '这位责编有适用的规则，请逐项核对后处理。');
  return answer(note?.reason ?? null, backgroundReferences(manual), note);
}

/** What protects this place, beside the change somebody asks for here now. */
function placeNote(held: HeldPlaces, bookId: string, range: { blockId: string; fromGrapheme: number; toGrapheme: number }, result: string): RuleNote | null {
  const kept = held.kept(range);
  return noteOf(arbitrate([...held.agreements, ...(kept === null ? [] : [decisionRule('kept', kept)]), instructionRule(result)], rulePlace({ bookId, range })), kept ?? undefined);
}

/** What protects each place against words somebody proposes there, as the write itself would say it. One read per synchronous projection. */
export function proposedChangeCheck(db: DatabaseSync, bookId: string, branchId: string): (range: { blockId: string; fromGrapheme: number; toGrapheme: number }, result: string) => string | null {
  const held = heldPlaces(db, bookId, branchId);
  return ({ blockId, fromGrapheme, toGrapheme }, result) => placeNote(held, bookId, { blockId, fromGrapheme, toGrapheme }, result)?.reason ?? null;
}

type PlannedChange = Omit<ReviewConstraintTarget, 'replacement'> & {
  markId: string; insertText: string;
};

/** One fresh read under the same write lock as all the changes, even for proposals without a Review Run. */
export function requireReviewConstraints(db: DatabaseSync, branchId: string, targets: readonly PlannedChange[], revision?: ReviewFindingIdentity): void {
  const branch = db.prepare('SELECT book_id FROM manuscript_branches JOIN manuscripts USING(manuscript_id) WHERE branch_id=?').get(branchId);
  requireStore(branch, 'REVIEW_CONSTRAINT_INVALID', UNVERIFIED);
  const held = heldPlaces(db, String(branch.book_id), branchId);
  const checks = new Map<string, ReturnType<typeof categoryCheck>>();
  for (const target of targets) {
    const { blockId, fromGrapheme, toGrapheme } = target;
    const note = placeNote(held, String(branch.book_id), { blockId, fromGrapheme, toGrapheme }, target.insertText);
    requireStore(note === null, note?.agreement ? AGREEMENT_SETTLED : 'REVIEW_CONSTRAINT_CHANGED', note?.reason ?? '');
    requireFindingRules(db, branchId, target, held, checks, revision);
  }
}

/** Resolve the actual mark, including conflict conversions. A carried mark may be used by several successive Runs. */
function requireFindingRules(db: DatabaseSync, branchId: string, target: PlannedChange, held: HeldPlaces,
  checks: Map<string, ReturnType<typeof categoryCheck>>, revision?: ReviewFindingIdentity): void {
  const rows = db.prepare(`WITH RECURSIVE lineage(mark_id) AS (
      SELECT ? UNION SELECT m.converted_from_mark_id FROM editorial_marks m JOIN lineage l ON l.mark_id=m.mark_id
      WHERE m.converted_from_mark_id IS NOT NULL)
    SELECT f.* FROM review_findings f JOIN lineage USING(mark_id) ORDER BY f.rowid DESC`).all(target.markId);
  const checked = new Set<string>();
  for (const row of rows) {
    const categoryId = String(row.category_id);
    // When the editor expressly chose an earlier revision, a newer Run cannot authorize it.
    const selected = revision && revision.reviewRunId === row.review_run_id && revision.findingId === row.finding_id;
    if (checked.has(categoryId) && !selected) continue;
    checked.add(categoryId);
    const runId = String(row.review_run_id);
    requireStore(db.prepare('SELECT 1 FROM review_runs WHERE review_run_id=? AND branch_id=?').get(runId, branchId) &&
      sha256Hex(String(row.canonical_json)) === row.sha256, 'REVIEW_CONSTRAINT_INVALID', UNVERIFIED);
    const finding = JSON.parse(String(row.canonical_json)) as ReviewConstraintTarget;
    const key = `${runId}/${categoryId}`;
    const check = checks.get(key) ?? categoryCheck(db, runId, categoryId, held);
    checks.set(key, check);
    const ruling = check({ ...finding, ...target, replacement: target.insertText });
    requireStore(ruling === null, 'REVIEW_CONSTRAINT_CHANGED', ruling?.reason ?? '');
  }
}
