import { appendOnly } from './append-only.js';
import { commitFindingAdoption } from './review/finding-apply.js';
import { requireReviewConstraints } from './learning/review-constraints.js';
import type { ReviewFindingRevision } from '../shared/protocol.js';
import { applyReceiptState, type InspectApplyReceiptInput, type ApplyReceiptProjection, type PrepareReverseApplyInput, type ReverseApplyPreparationProjection } from '../shared/protocol.js';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type { BoundedManuscriptStore, ExactReplacementCommit, ExactReplacementTarget } from './bounded-manuscript.js';
import { applyProjection, EditorialMarkError, type EditorialMarkStore } from './editorial-marks.js';
import { graphemesOf } from '../shared/mark-anchor.js';
import { inverseTargetsTouchInOrder, type InverseTarget } from './manuscript/structural-edits.js';
import { workingBlock } from './manuscript/working-positions.js';
import { transact } from './manuscript/bounded-kernel.js';
import { recordEffectPart, withEditorStep } from './manuscript/editor-steps.js';
import {
  MAX_MARK_BODY_CODE_UNITS,
  type ApplyChangeSuggestionBatchInput,
  type ApplyChangeSuggestionInput,
  type ManuscriptApplyCommandProjection,
  type ManuscriptApplyOutcomeProjection,
  type ManuscriptApplyProjection,
  type ManuscriptWindowProjection,
  type ReverseAppliedChangeSuggestionInput,
} from '../shared/protocol.js';

/**
 * AI7 Apply for Change Suggestions and its Effect ledger (Issue #408, schema revision 23;
 * ARCHITECTURE › Proposal and Effect, HARNESS-INTEGRATION › Effect seam, kick-in/19).
 *
 * One editor interaction — 接受并应用, 修改后接受, 确认应用 on a batch strip, 确认撤销本次应用 — writes
 * five records that stay apart and are never rewritten: the Proposal Decision (the item's own ledger),
 * the Effect Intent with its exact targets, the Effect Approval bound to that intent's payload, the
 * dispatch that consumed the approval, and the Effect Receipt. They are written in the one transaction
 * that writes the manuscript text, so an Apply is committed with its receipt or not at all: there is
 * no state in which text was written and no receipt says so, and none in which an approval outlives
 * the attempt it was given for. That is what makes a lost acknowledgement harmless — asking again with
 * the same idempotency key answers with the receipt already held, or with proof that nothing was
 * written — and what makes an approval single-use by construction.
 *
 * A receipt holds identities, digests, times and the two manuscript states, never manuscript text
 * (kick-in/19 rule 14). The text an Apply replaced stays in the Proposal Change Item; the text it wrote
 * is the item's proposal or the decision's edited text.
 */
export const MANUSCRIPT_EFFECT_SCHEMA_SQL = {
  manuscript_effect_intents: `CREATE TABLE manuscript_effect_intents (
  effect_id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK(kind IN ('apply', 'reverse-apply')),
  book_id TEXT NOT NULL REFERENCES books(book_id),
  manuscript_id TEXT NOT NULL REFERENCES manuscripts(manuscript_id),
  branch_id TEXT NOT NULL REFERENCES manuscript_branches(branch_id),
  base_revision_id TEXT NOT NULL REFERENCES manuscript_revisions(revision_id),
  base_journal_sequence INTEGER NOT NULL CHECK(base_journal_sequence >= 0),
  base_working_digest TEXT NOT NULL CHECK(length(base_working_digest) = 64),
  target_count INTEGER NOT NULL CHECK(target_count >= 1),
  payload_digest TEXT NOT NULL CHECK(length(payload_digest) = 64),
  replay_policy TEXT NOT NULL CHECK(replay_policy = 'idempotency-keyed'),
  reverses_effect_id TEXT REFERENCES manuscript_effect_intents(effect_id),
  created_at TEXT NOT NULL,
  CHECK((kind = 'reverse-apply') = (reverses_effect_id IS NOT NULL))
) STRICT`,
  manuscript_effect_targets: `CREATE TABLE manuscript_effect_targets (
  effect_id TEXT NOT NULL REFERENCES manuscript_effect_intents(effect_id),
  ordinal INTEGER NOT NULL CHECK(ordinal >= 1),
  item_id TEXT NOT NULL REFERENCES proposal_change_items(item_id),
  decision_id TEXT NOT NULL REFERENCES proposal_item_decisions(decision_id),
  block_id TEXT NOT NULL REFERENCES manuscript_blocks(block_id),
  from_grapheme INTEGER NOT NULL CHECK(from_grapheme >= 0),
  to_grapheme INTEGER NOT NULL CHECK(to_grapheme >= from_grapheme),
  expected_text_digest TEXT NOT NULL CHECK(length(expected_text_digest) = 64),
  expected_block_digest TEXT NOT NULL CHECK(length(expected_block_digest) = 64),
  replacement_text_digest TEXT NOT NULL CHECK(length(replacement_text_digest) = 64),
  resulting_from_grapheme INTEGER NOT NULL CHECK(resulting_from_grapheme >= 0),
  resulting_to_grapheme INTEGER NOT NULL CHECK(resulting_to_grapheme >= resulting_from_grapheme),
  resulting_block_digest TEXT NOT NULL CHECK(length(resulting_block_digest) = 64),
  CHECK(to_grapheme > from_grapheme OR resulting_to_grapheme > resulting_from_grapheme),
  PRIMARY KEY(effect_id, ordinal)
) STRICT`,
  manuscript_effect_approvals: `CREATE TABLE manuscript_effect_approvals (
  approval_id TEXT PRIMARY KEY,
  effect_id TEXT NOT NULL UNIQUE REFERENCES manuscript_effect_intents(effect_id),
  payload_digest TEXT NOT NULL CHECK(length(payload_digest) = 64),
  actor TEXT NOT NULL CHECK(actor = 'editor'),
  interaction TEXT NOT NULL CHECK(interaction IN ('accept-and-apply', 'accept-edited-and-apply', 'apply-recorded-decision', 'confirm-batch-apply', 'confirm-reverse-apply',
    'undo-step', 'redo-step')),
  approved_at TEXT NOT NULL
) STRICT`,
  manuscript_effect_dispatches: `CREATE TABLE manuscript_effect_dispatches (
  dispatch_id TEXT PRIMARY KEY,
  effect_id TEXT NOT NULL UNIQUE REFERENCES manuscript_effect_intents(effect_id),
  approval_id TEXT NOT NULL UNIQUE REFERENCES manuscript_effect_approvals(approval_id),
  service_lifetime_id TEXT NOT NULL,
  dispatched_at TEXT NOT NULL
) STRICT`,
  manuscript_effect_receipts: `CREATE TABLE manuscript_effect_receipts (
  receipt_id TEXT PRIMARY KEY,
  effect_id TEXT NOT NULL UNIQUE REFERENCES manuscript_effect_intents(effect_id),
  dispatch_id TEXT NOT NULL UNIQUE REFERENCES manuscript_effect_dispatches(dispatch_id),
  outcome TEXT NOT NULL CHECK(outcome = 'committed'),
  command_group_id TEXT NOT NULL UNIQUE REFERENCES manuscript_command_groups(command_group_id),
  resulting_revision_id TEXT NOT NULL REFERENCES manuscript_revisions(revision_id),
  resulting_journal_sequence INTEGER NOT NULL CHECK(resulting_journal_sequence > 0),
  resulting_working_digest TEXT NOT NULL CHECK(length(resulting_working_digest) = 64),
  change_count INTEGER NOT NULL CHECK(change_count >= 1),
  receipt_digest TEXT NOT NULL CHECK(length(receipt_digest) = 64),
  committed_at TEXT NOT NULL
) STRICT`,
} as const;

/**
 * The Effect ledger's two lookups that grew with history (Issue #1654 lock profile): whether an Effect was reversed, and the
 * Effects that wrote an item. Without them each Apply, reversal and card read scanned every Effect or every target.
 */
export const MANUSCRIPT_EFFECT_INDEX_SQL = {
  manuscript_effect_intents_reversal: `CREATE INDEX manuscript_effect_intents_reversal ON manuscript_effect_intents(reverses_effect_id) WHERE reverses_effect_id IS NOT NULL`,
  manuscript_effect_targets_item: `CREATE INDEX manuscript_effect_targets_item ON manuscript_effect_targets(item_id)`,
} as const;

export const MANUSCRIPT_EFFECT_TRIGGER_SQL: Readonly<Record<string, string>> = appendOnly({
  manuscript_effect_intents: 'MANUSCRIPT_EFFECT_LEDGER_IMMUTABLE',
  manuscript_effect_targets: 'MANUSCRIPT_EFFECT_LEDGER_IMMUTABLE',
  manuscript_effect_approvals: 'MANUSCRIPT_EFFECT_LEDGER_IMMUTABLE',
  manuscript_effect_dispatches: 'MANUSCRIPT_EFFECT_LEDGER_IMMUTABLE',
  manuscript_effect_receipts: 'MANUSCRIPT_EFFECT_LEDGER_IMMUTABLE',
});

type SqlRow = Record<string, SQLOutputValue>;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BLOCK_PATTERN = /^blk_[0-9a-f]{24}$/;

function requireApply(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new EditorialMarkError(code, message);
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

interface PlannedTarget {
  markId: string;
  itemId: string;
  blockId: string;
  fromGrapheme: number;
  toGrapheme: number;
  expectedText: string;
  insertText: string;
  decision: { disposition: 'accepted' | 'accepted-with-edit' | 'withdrawn'; editedText: string | null; reason: string | null;
    reasonSource?: 'reason-field' | 'suggested' | 'free-text' } | { existingDecisionId: string };
  standsAs: 'applied' | 'open';
}
type ReverseMember = ReturnType<EditorialMarkStore['suggestionTarget']> & InverseTarget & { markId: string };

interface Binding {
  manuscriptId: string;
  branchId: string;
  windowStartBlockId: string;
}

export class ManuscriptApplyStore {
  readonly #db: DatabaseSync;
  readonly #manuscript: BoundedManuscriptStore;
  readonly #marks: EditorialMarkStore;
  readonly #lifetimeId: string;

  constructor(db: DatabaseSync, manuscript: BoundedManuscriptStore, marks: EditorialMarkStore, lifetimeId: string) {
    this.#db = db;
    this.#manuscript = manuscript;
    this.#marks = marks;
    this.#lifetimeId = lifetimeId;
  }

  /** 接受并应用, 修改后接受, or applying a decision recorded before Apply existed. */
  apply(input: ApplyChangeSuggestionInput, project = true, revision?: ReviewFindingRevision): ManuscriptApplyCommandProjection {
    this.#requireIdentities(input, [input.markId], input.clientEffectId);
    const replayed = this.#replay(input, input.clientEffectId, input.markId);
    if (replayed) return replayed;
    const target = this.#marks.suggestionTarget(input);
    this.#requireAtomicScope(input.branchId, [target.itemId]);
    requireApply(target.status !== 'applied', 'APPLY_ALREADY_COMMITTED', '这条修改建议已经应用。');
    requireApply(target.anchorState === 'exact', 'APPLY_TARGET_DRIFTED', '原文已变，本次应用没有写入稿件。');
    let insertText: string;
    let decision: PlannedTarget['decision'];
    if (input.interaction === 'accept-and-apply') {
      requireApply(target.decision === null && input.editedText === null && input.reason === null, 'APPLY_INVALID', '这条修改建议已经处理过，请先撤回。');
      insertText = target.proposedText;
      decision = { disposition: 'accepted', editedText: null, reason: null };
    } else if (input.interaction === 'accept-edited-and-apply') {
      requireApply(target.decision === null, 'APPLY_INVALID', '这条修改建议已经处理过，请先撤回。');
      requireApply(
        typeof input.editedText === 'string' && input.editedText.isWellFormed() && input.editedText.length <= MAX_MARK_BODY_CODE_UNITS &&
          input.editedText !== target.currentText,
        'APPLY_INVALID',
        '修改后的文字需要与原文不同。',
      );
      insertText = input.editedText;
      decision = { disposition: 'accepted-with-edit', editedText: input.editedText, reason: input.reason };
    } else {
      requireApply(
        input.interaction === 'apply-recorded-decision' && (target.decision?.disposition === 'accepted' ||
          (target.decision?.disposition === 'accepted-with-edit' && target.decision.editedText !== null)) && input.editedText === null && input.reason === null,
        'APPLY_INVALID',
        '没有已记录、尚未写入的「修改后接受」。',
      );
      insertText = target.decision.editedText ?? target.proposedText;
      decision = { existingDecisionId: target.decision.decisionId };
    }
    return this.#commit(input, 'apply', input.interaction, input.clientEffectId, null, [{
      markId: input.markId, itemId: target.itemId, blockId: target.blockId, fromGrapheme: target.fromGrapheme,
      toGrapheme: target.toGrapheme, expectedText: target.currentText, insertText, decision, standsAs: 'applied',
    }], project ? input.markId : null, revision, input.editorRevision);
  }

  /**
   * 确认应用 on the batch confirmation strip. The strip named these suggestions; every one of them is
   * rechecked, and one that drifted refuses the whole Effect rather than silently leaving the set
   * (V2-UX-APREP-007, APREP-009).
   */
  applyBatch(input: ApplyChangeSuggestionBatchInput): ManuscriptApplyCommandProjection {
    requireApply(Array.isArray(input.markIds) && input.markIds.length > 0 && new Set(input.markIds).size === input.markIds.length, 'APPLY_INVALID', '应用范围无效。');
    this.#requireIdentities(input, input.markIds, input.clientEffectId);
    const replayed = this.#replay(input, input.clientEffectId, input.markIds[0]!);
    if (replayed) return replayed;
    const planned = input.markIds.map((markId): PlannedTarget => {
      const target = this.#marks.suggestionTarget({ ...input, markId });
      requireApply(target.status !== 'applied' && (target.decision === null || target.decision.disposition === 'accepted' || target.decision.disposition === 'accepted-with-edit'), 'APPLY_INVALID', '其中有修改建议已经处理过；请重新准备这次应用。');
      requireApply(target.anchorState === 'exact', 'APPLY_TARGET_DRIFTED', '其中有修改建议的原文已变；本次应用没有写入稿件。');
      return {
        markId, itemId: target.itemId, blockId: target.blockId, fromGrapheme: target.fromGrapheme, toGrapheme: target.toGrapheme,
        expectedText: target.currentText, insertText: target.decision?.editedText ?? target.proposedText,
        decision: target.decision === null ? { disposition: 'accepted', editedText: null, reason: null } : { existingDecisionId: target.decision.decisionId }, standsAs: 'applied',
      };
    });
    this.#requireAtomicScope(input.branchId, planned.map((item) => item.itemId));
    return this.#commit(input, 'apply', 'confirm-batch-apply', input.clientEffectId, null, planned, input.markIds[0]!, undefined, input.editorRevision);
  }

  /**
   * 确认撤销本次应用. The inverse of a committed Apply is a new Effect against the text the manuscript
   * holds now; the original Apply and its receipt stay exactly as they were committed. It is refused
   * when the applied text has been changed since — that is a conflict to resolve, never a text to
   * overwrite (V2-UX-EREC-010 to 012). The inverse of an Apply that deleted its words inserts them at
   * the point they left, and is refused only once an edit has spanned that point.
   */
  reverse(input: ReverseAppliedChangeSuggestionInput): ManuscriptApplyCommandProjection {
    this.#requireIdentities(input, [input.markId], input.clientEffectId);
    const replayed = this.#replay(input, input.clientEffectId, input.markId);
    if (replayed) return replayed;
    const target = this.#marks.suggestionTarget(input);
    requireApply(target.status === 'applied', 'APPLY_INVALID', '这条修改建议没有已应用的写入可以撤销。');
    requireApply(target.anchorState === 'exact', 'APPLY_TARGET_DRIFTED', '应用后的文字又改过，不能直接撤销这次应用。');
    const original = this.#db.prepare(
      `SELECT i.effect_id FROM manuscript_effect_targets t
       JOIN manuscript_effect_intents i ON i.effect_id = t.effect_id AND i.kind = 'apply'
       JOIN manuscript_effect_receipts r ON r.effect_id = i.effect_id
       WHERE t.item_id = ? ORDER BY r.resulting_journal_sequence DESC LIMIT 1`,
    ).get(target.itemId) as SqlRow | undefined;
    requireApply(original !== undefined && typeof original.effect_id === 'string', 'APPLY_INVALID', '找不到这次应用的凭据。');
    requireApply(
      this.#db.prepare('SELECT 1 FROM manuscript_effect_intents WHERE reverses_effect_id = ?').get(original.effect_id) === undefined,
      'APPLY_INVALID',
      '这次应用已经撤销过。',
    );
    const members = this.#reverseMembers(input, String(original.effect_id));
    requireApply(this.#reverseRangesStand(members), 'APPLY_TARGET_DRIFTED', '应用后的文字或修改范围已变，不能直接撤销这次应用。');
    return this.#commit(input, 'reverse-apply', 'confirm-reverse-apply', input.clientEffectId, original.effect_id, members.map((member) => {
      requireApply(member.status === 'applied' && member.anchorState === 'exact', 'APPLY_TARGET_DRIFTED', '本次应用中有文字改过；本次撤销没有写入稿件。');
      requireApply(this.#db.prepare('SELECT 1 FROM manuscript_effect_targets WHERE effect_id = ? AND item_id = ?').get(original.effect_id!, member.itemId) !== undefined, 'PROPOSAL_ATOMIC_SCOPE', '原子组成员不属于同一次应用。');
      return { markId: member.markId, itemId: member.itemId, blockId: member.blockId, fromGrapheme: member.fromGrapheme,
        toGrapheme: member.toGrapheme, expectedText: member.standingText, insertText: member.currentText,
        decision: { disposition: 'withdrawn' as const, editedText: null, reason: null }, standsAs: 'open' as const };
    }), input.markId);
  }

  /**
   * An editor step's reversal of one committed Effect whole (Issue #1654): the governed reversal path of 撤销本次修改, with the
   * interaction `undo-step` or `redo-step` — no confirmation was shown — and no projection, inside the step's transaction.
   * Refused, as the card refuses, when the applied words changed since.
   */
  reverseForStep(binding: { manuscriptId: string; branchId: string }, effectId: string, interaction: 'undo-step' | 'redo-step'): void {
    const members = this.#reverseMembers(binding, effectId);
    requireApply(this.#db.prepare('SELECT 1 FROM manuscript_effect_intents WHERE reverses_effect_id = ?').get(effectId) === undefined, 'APPLY_INVALID', '这次应用已经撤销过。');
    requireApply(this.#reverseRangesStand(members), 'APPLY_TARGET_DRIFTED', '应用后的文字或修改范围已变，不能直接撤销这次应用。');
    this.#commit({ ...binding, windowStartBlockId: '' }, 'reverse-apply', interaction, randomUUID(), effectId, members.map((member) => ({
      markId: member.markId, itemId: member.itemId, blockId: member.blockId, fromGrapheme: member.fromGrapheme, toGrapheme: member.toGrapheme,
      expectedText: member.standingText, insertText: member.currentText,
      decision: { disposition: 'withdrawn' as const, editedText: null, reason: null }, standsAs: 'open' as const })), null);
  }

  /**
   * An editor step's re-apply of the items `sourceEffectId` applied (Issue #1654): each item's mark must stand open and exact
   * on its original words again, and the text written is the decision that Effect's target names — the edited text of an
   * accept-with-edit. The new decision repeats that one, its reason included, and is captured as any accept is: a signal stands while its decision is
   * the item's latest (the learning ledger's rule), so the undo's 「withdrawn」 set the first accept's signal aside and this one
   * stands in its place — one standing signal for the accept, whichever way the editor went.
   */
  reapplyForStep(binding: { manuscriptId: string; branchId: string }, sourceEffectId: string, interaction: 'undo-step' | 'redo-step'): void {
    const sources = this.#db.prepare(`SELECT p.mark_id, t.item_id, d.disposition, d.edited_text, r.reason, r.reason_source FROM manuscript_effect_targets t
      JOIN proposal_change_items p ON p.item_id = t.item_id JOIN proposal_item_decisions d ON d.decision_id = t.decision_id
      LEFT JOIN proposal_decision_reasons r ON r.decision_id = d.decision_id
      WHERE t.effect_id = ? ORDER BY t.ordinal`).all(sourceEffectId) as SqlRow[];
    requireApply(sources.length > 0, 'APPLY_INVALID', '找不到这次应用的记录。');
    const planned = sources.map((source): PlannedTarget => {
      const target = this.#marks.suggestionTarget({ ...binding, markId: String(source.mark_id) });
      // A suggestion rejected, deferred or applied another way since is handled, not drifted: the step says which.
      requireApply(target.status === 'open', 'MARK_ACTION_INVALID', '这条修改建议已另作处理，本次应用没有写入稿件。');
      requireApply(target.anchorState === 'exact', 'APPLY_TARGET_DRIFTED', '原文已变，本次应用没有写入稿件。');
      const disposition = String(source.disposition) as 'accepted' | 'accepted-with-edit';
      const editedText = source.edited_text === null ? null : String(source.edited_text);
      const reason = source.reason === null ? null : String(source.reason);
      const reasonSource = source.reason_source === null ? undefined : String(source.reason_source) as 'reason-field' | 'suggested' | 'free-text';
      return { markId: String(source.mark_id), itemId: target.itemId, blockId: target.blockId, fromGrapheme: target.fromGrapheme, toGrapheme: target.toGrapheme,
        expectedText: target.currentText, insertText: editedText ?? target.proposedText,
        decision: { disposition, editedText, reason, ...(reasonSource === undefined ? {} : { reasonSource }) }, standsAs: 'applied' };
    });
    this.#requireAtomicScope(binding.branchId, planned.map((item) => item.itemId));
    this.#commit({ ...binding, windowStartBlockId: '' }, 'apply', interaction, randomUUID(), null, planned, null);
  }

  #reverseMembers(input: { manuscriptId: string; branchId: string }, effectId: string): ReverseMember[] {
    // Reversal consumes the original Effect once, so it must restore that Effect's entire committed batch.
    const ids = this.#db.prepare(`SELECT p.mark_id, t.block_id, t.from_grapheme, t.to_grapheme FROM manuscript_effect_targets t
      JOIN proposal_change_items p ON p.item_id = t.item_id WHERE t.effect_id = ? ORDER BY t.ordinal`).all(effectId);
    requireApply(ids.length > 0, 'APPLY_INVALID', '原应用的修改范围缺失。');
    return ids.map((row) => ({ ...this.#marks.suggestionTarget({ ...input, markId: String(row.mark_id) }), markId: String(row.mark_id),
      original: { blockId: String(row.block_id), from: Number(row.from_grapheme), to: Number(row.to_grapheme) } }));
  }

  /**
   * Whether every member still stands, apart from the others or touching one of its own original paragraph in its original order.
   * Two touching members from different original paragraphs — joined since — are refused, not reordered (ADR 0105 §2).
   */
  #reverseRangesStand(members: readonly ReverseMember[]): boolean {
    const ordered = [...members].sort((a, b) => a.blockId.localeCompare(b.blockId) || a.fromGrapheme - b.fromGrapheme || a.original.from - b.original.from);
    return ordered.every((member, index) => {
      const previous = ordered[index - 1];
      return member.status === 'applied' && member.anchorState === 'exact' && (previous === undefined || previous.blockId !== member.blockId ||
        previous.toGrapheme < member.fromGrapheme || previous.toGrapheme === member.fromGrapheme && inverseTargetsTouchInOrder(previous, member));
    });
  }

  #requireAtomicScope(branchId: string, itemIds: ReadonlyArray<string>): void {
    for (const itemId of itemIds) {
      const item = this.#db.prepare('SELECT atomic_group_id FROM proposal_change_items WHERE item_id = ?').get(itemId);
      if (item?.atomic_group_id === null || item?.atomic_group_id === undefined) continue;
      const members = this.#db.prepare('SELECT i.item_id FROM proposal_change_items i JOIN editorial_marks m ON m.mark_id = i.mark_id WHERE i.atomic_group_id = ? AND m.branch_id = ?').all(item.atomic_group_id, branchId);
      requireApply(members.length > 1 && members.every((member) => itemIds.includes(String(member.item_id))), 'PROPOSAL_ATOMIC_SCOPE', '原子组只能作为全部精确成员一起应用。');
    }
  }

  /**
   * The Apply Effect Receipt Card's one classified state (Issue #902, V2-UX-EREC-001 to 009), read from the authoritative
   * records by Effect identity. `已应用` stands only on a verified receipt. An intent without its receipt chain is
   * `结果待确认`, and so is an Effect identity whose surface lost both its acknowledgement and its recovery read
   * (`unresolved`) until the editor's explicit `recheck`: the Effect's records are written in the one transaction
   * that writes the manuscript, so no intent under the identity is classified evidence that no included change
   * committed (`未应用`). `confirming` is the lost-acknowledgement report. Nothing here dispatches, approves or
   * removes a record; each answer appends at most one row to the append-only recovery log.
   */
  inspectApplyReceipt(input: InspectApplyReceiptInput): ApplyReceiptProjection {
    const identity = this.#db.prepare('SELECT idempotency_key FROM manuscript_effect_intents WHERE effect_id = ? AND manuscript_id = ? AND branch_id = ?').get(input.clientEffectId, input.manuscriptId, input.branchId);
    if (identity !== undefined) input = { ...input, clientEffectId: String(identity.idempotency_key) };
    const outcome = this.outcome(input.manuscriptId, input.branchId, input.clientEffectId);
    const branch = this.#db.prepare('SELECT book_id FROM manuscripts WHERE manuscript_id = ?').get(input.manuscriptId);
    requireApply(branch !== undefined && this.#db.prepare('SELECT 1 FROM manuscript_branches WHERE branch_id = ? AND manuscript_id = ?').get(input.branchId, input.manuscriptId), 'APPLY_INVALID', '稿件分支无效。');
    const application = outcome.application;
    const intent = this.#db.prepare('SELECT effect_id FROM manuscript_effect_intents WHERE idempotency_key = ?').get(input.clientEffectId);
    const latest = this.#db.prepare('SELECT ordinal, state FROM manuscript_outcome_recovery WHERE client_effect_id = ? AND manuscript_id = ? AND branch_id = ? ORDER BY ordinal DESC LIMIT 1')
      .get(input.clientEffectId, input.manuscriptId, input.branchId);
    const rechecked = input.recovery === 'recheck';
    const state: ApplyReceiptProjection['state'] = application !== null ? 'applied'
      : intent !== undefined ? 'unresolved'
        : rechecked ? 'not-applied'
          : input.recovery === 'unresolved' || latest?.state === 'unresolved' ? 'unresolved'
            : input.recovery === 'confirming' ? 'confirming' : applyReceiptState(outcome);
    const append = state === 'confirming' || state === 'unresolved' ? latest?.state !== state : rechecked && latest !== undefined && latest.state !== state;
    if (append) {
      this.#db.prepare('INSERT INTO manuscript_outcome_recovery(client_effect_id, ordinal, manuscript_id, branch_id, state, recorded_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(input.clientEffectId, latest === undefined ? 1 : Number(latest.ordinal) + 1, input.manuscriptId, input.branchId, state, new Date().toISOString());
    }
    const approval = application === null ? undefined : this.#db.prepare('SELECT approved_at FROM manuscript_effect_approvals WHERE effect_id = ?').get(application.effectId);
    const decisions = application === null ? [] : this.#db.prepare('SELECT decision_id FROM manuscript_effect_targets WHERE effect_id = ? ORDER BY ordinal').all(application.effectId);
    return { state, application, clientEffectId: input.clientEffectId, manuscriptId: input.manuscriptId, branchId: input.branchId,
      bookId: String(branch.book_id), actor: 'editor', approvedAt: approval ? String(approval.approved_at) : null, replayPolicy: 'idempotency-keyed', safeRetry: state === 'not-applied',
      reason: state === 'applied' ? '权威稿件与应用凭据已确认。'
        : state === 'not-applied' ? (rechecked ? '已重新核对：本地记录中没有这一应用标识的应用意图，证明没有任何修改写入稿件；重新准备后需新的明确批准。' : '本地原子事务与凭据记录证明此次未提交；重新准备后需新的明确批准。')
          : state === 'confirming' ? '正在按同一应用标识核对本地权威记录，不会再次派发。' : '权威记录尚不能证明结果；禁止重试或重复应用。可以重新核对权威记录。',
      decisionIds: decisions.map((row) => String(row.decision_id)) };
  }

  prepareReverseApply(input: PrepareReverseApplyInput): ReverseApplyPreparationProjection {
    const target = this.#marks.suggestionTarget(input);
    requireApply(target.status === 'applied', 'APPLY_INVALID', '没有可撤销的已应用记录。');
    const original = this.#db.prepare(`SELECT i.effect_id FROM manuscript_effect_targets t JOIN manuscript_effect_intents i ON i.effect_id = t.effect_id AND i.kind = 'apply'
      JOIN manuscript_effect_receipts r ON r.effect_id = i.effect_id WHERE t.item_id = ? ORDER BY r.resulting_journal_sequence DESC LIMIT 1`).get(target.itemId);
    requireApply(original !== undefined, 'APPLY_INVALID', '找不到原应用凭据。');
    const book = this.#db.prepare('SELECT book_id FROM manuscripts WHERE manuscript_id = ?').get(input.manuscriptId)!;
    const window = this.#manuscript.getWindow(input.manuscriptId, input.branchId, { kind: 'window-start', blockId: target.blockId });
    const reversed = this.#db.prepare('SELECT 1 FROM manuscript_effect_intents WHERE reverses_effect_id = ?').get(original.effect_id!);
    const members = this.#reverseMembers(input, String(original.effect_id));
    const exact = this.#reverseRangesStand(members);
    return { ranges: members.map((member) => ({ markId: member.markId,
      position: workingBlock(this.#db, input.branchId, member.blockId)?.position ?? 0,
      fromGrapheme: member.fromGrapheme, toGrapheme: member.toGrapheme })),
      originalEffectId: String(original.effect_id), bookId: String(book.book_id), branchId: input.branchId, revisionId: window.revisionId,
      journalSequence: window.journalSequence, markId: input.markId, blockId: target.blockId, ready: exact && reversed === undefined,
      reason: !exact ? '应用后的文字又改过，请解决稿件冲突。' : reversed !== undefined ? '本次应用已经撤销。' : `将创建一次新的受控应用，撤销 ${members.length} 项精确修改；原应用凭据保持原样。` };
  }

  /** Apply Outcome Recovery: what the store holds for one Effect identity, and nothing else. */
  outcome(manuscriptId: string, branchId: string, clientEffectId: string): ManuscriptApplyOutcomeProjection {
    requireApply(UUID_PATTERN.test(manuscriptId) && UUID_PATTERN.test(branchId) && UUID_PATTERN.test(clientEffectId), 'APPLY_INVALID', '应用标识无效。');
    const application = this.#application(clientEffectId, manuscriptId, branchId);
    return application === null ? { state: 'not-committed', application: null } : { state: 'committed', application };
  }

  #requireIdentities(binding: Binding, markIds: ReadonlyArray<string>, clientEffectId: string): void {
    requireApply(
      UUID_PATTERN.test(binding.manuscriptId) && UUID_PATTERN.test(binding.branchId) && BLOCK_PATTERN.test(binding.windowStartBlockId) &&
        UUID_PATTERN.test(clientEffectId) && markIds.every((markId) => typeof markId === 'string' && UUID_PATTERN.test(markId)),
      'APPLY_INVALID',
      '应用标识无效。',
    );
  }

  #application(clientEffectId: string, manuscriptId: string, branchId: string): ManuscriptApplyProjection | null {
    const row = this.#db.prepare(
      `SELECT i.effect_id, i.kind, i.payload_digest, i.target_count, i.base_revision_id, i.base_journal_sequence, i.base_working_digest,
              i.reverses_effect_id, i.manuscript_id, i.branch_id, a.approval_id, a.interaction, d.dispatch_id, r.receipt_id,
              r.receipt_digest, r.committed_at, r.resulting_revision_id, r.resulting_journal_sequence, r.resulting_working_digest,
              (SELECT x.effect_id FROM manuscript_effect_intents x
                 JOIN manuscript_effect_receipts xr ON xr.effect_id = x.effect_id
                WHERE x.reverses_effect_id = i.effect_id LIMIT 1) reversed_by
       FROM manuscript_effect_intents i
       JOIN manuscript_effect_approvals a ON a.effect_id = i.effect_id
       JOIN manuscript_effect_dispatches d ON d.effect_id = i.effect_id
       JOIN manuscript_effect_receipts r ON r.effect_id = i.effect_id
       WHERE i.idempotency_key = ?`,
    ).get(clientEffectId) as SqlRow | undefined;
    if (row === undefined) return null;
    requireApply(row.manuscript_id === manuscriptId && row.branch_id === branchId, 'IDEMPOTENCY_CONFLICT', '应用标识已用于另一份稿件。');
    return applyProjection(row);
  }

  /** The same idempotency key never writes twice: it answers with the receipt it already has. */
  #replay(binding: Binding, clientEffectId: string, markId: string): ManuscriptApplyCommandProjection | null {
    const application = this.#application(clientEffectId, binding.manuscriptId, binding.branchId);
    if (application === null) return null;
    return { ...this.#marks.commandProjection(binding, markId), application, window: this.#window(binding) };
  }

  #window(binding: Binding): ManuscriptWindowProjection {
    return this.#manuscript.getWindow(binding.manuscriptId, binding.branchId, { kind: 'window-start', blockId: binding.windowStartBlockId });
  }

  #commit(
    binding: Binding,
    kind: 'apply' | 'reverse-apply',
    interaction: ManuscriptApplyProjection['interaction'],
    clientEffectId: string,
    reversesEffectId: string | null,
    planned: ReadonlyArray<PlannedTarget>,
    projectedMarkId: string | null,
    revision?: ReviewFindingRevision,
    editorRevision?: ApplyChangeSuggestionInput['editorRevision'],
  ): ManuscriptApplyCommandProjection {
    // EREC-005: while an Effect identity of this branch stands 结果待确认, no other Apply could be told apart from it.
    requireApply(this.#db.prepare(`SELECT 1 FROM manuscript_outcome_recovery o WHERE o.manuscript_id = ? AND o.branch_id = ? AND o.state = 'unresolved'
      AND o.ordinal = (SELECT MAX(x.ordinal) FROM manuscript_outcome_recovery x WHERE x.client_effect_id = o.client_effect_id)
      AND NOT EXISTS(SELECT 1 FROM manuscript_effect_intents i JOIN manuscript_effect_receipts r ON r.effect_id = i.effect_id WHERE i.idempotency_key = o.client_effect_id) LIMIT 1`).get(binding.manuscriptId, binding.branchId) === undefined,
      'APPLY_OUTCOME_UNRESOLVED', '这份稿件有尚未确认的应用结果，不能重复应用；请查看应用凭据。');
    const targets: ExactReplacementTarget[] = planned.map((target) => ({
      blockId: target.blockId,
      fromGrapheme: target.fromGrapheme,
      toGrapheme: target.toGrapheme,
      expectedText: target.expectedText,
      insertText: target.insertText,
      ...(reversesEffectId === null ? {} : { reversalOf: { effectId: reversesEffectId, itemId: target.itemId } }),
    }));
    const payloadDigest = sha256(JSON.stringify(planned.map((target) => [
      target.itemId, target.blockId, target.fromGrapheme, target.toGrapheme, sha256(target.expectedText), sha256(target.insertText),
    ])));
    const record = (commit: ExactReplacementCommit) => {
      if (editorRevision !== undefined) {
        // Only the new, undecided editor cards of this exact revision may follow the text on undo.
        // Match creation IDs in order, never a shared rationale, timestamp or identical proposal.
        const fresh = this.#db.prepare(`SELECT 1 FROM editorial_marks m JOIN proposal_change_items i USING (mark_id)
          WHERE m.mark_id = ? AND m.client_mark_id = ? AND m.source_kind = 'editor' AND m.converted_from_mark_id IS NULL
            AND m.branch_id = ? AND m.status = 'open' AND m.pinned_revision_id = ? AND m.pinned_journal_sequence = ?
            AND NOT EXISTS (SELECT 1 FROM proposal_item_decisions d WHERE d.item_id = i.item_id)`);
        const ids = editorRevision.clientMarkIds;
        requireApply((interaction === 'accept-and-apply' || interaction === 'confirm-batch-apply') &&
          (editorRevision.kind === 'revise' || (editorRevision.kind === 'replace-current' && interaction === 'accept-and-apply')) &&
          Array.isArray(ids) && ids.length === planned.length && planned.every((target, index) =>
            typeof ids[index] === 'string' && fresh.get(target.markId, ids[index]!, binding.branchId, commit.before.revisionId, commit.before.journalSequence)),
          'APPLY_INVALID', '本次修订的修改建议已变化，请重新核对。');
      }
      const effectId = randomUUID();
      const approvalId = randomUUID();
      const dispatchId = randomUUID();
      const receiptId = randomUUID();
      const now = commit.committedAt;
      this.#db.prepare(
        `INSERT INTO manuscript_effect_intents(
           effect_id, idempotency_key, kind, book_id, manuscript_id, branch_id, base_revision_id, base_journal_sequence,
           base_working_digest, target_count, payload_digest, replay_policy, reverses_effect_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idempotency-keyed', ?, ?)`,
      ).run(effectId, clientEffectId, kind, commit.bookId, binding.manuscriptId, binding.branchId, commit.before.revisionId,
        commit.before.journalSequence, commit.before.workingDigest, planned.length, payloadDigest, reversesEffectId, now);
      planned.forEach((target, index) => {
        const written = commit.targets[index]!;
        const decisionId = 'existingDecisionId' in target.decision
          ? target.decision.existingDecisionId
          : this.#marks.recordDecisionForApply(binding, target.itemId, target.blockId, target.decision.disposition, target.decision.editedText, target.decision.reason, now, target.decision.reasonSource);
        this.#db.prepare(
          `INSERT INTO manuscript_effect_targets(
             effect_id, ordinal, item_id, decision_id, block_id, from_grapheme, to_grapheme, expected_text_digest,
             expected_block_digest, replacement_text_digest, resulting_from_grapheme, resulting_to_grapheme, resulting_block_digest
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(effectId, index + 1, target.itemId, decisionId, target.blockId, target.fromGrapheme, target.toGrapheme,
          sha256(target.expectedText), written.beforeBlockDigest, sha256(target.insertText), written.resultingFromGrapheme,
          written.resultingToGrapheme, written.afterBlockDigest);
      });
      this.#db.prepare(
        "INSERT INTO manuscript_effect_approvals(approval_id, effect_id, payload_digest, actor, interaction, approved_at) VALUES (?, ?, ?, 'editor', ?, ?)",
      ).run(approvalId, effectId, payloadDigest, interaction, now);
      this.#db.prepare(
        'INSERT INTO manuscript_effect_dispatches(dispatch_id, effect_id, approval_id, service_lifetime_id, dispatched_at) VALUES (?, ?, ?, ?, ?)',
      ).run(dispatchId, effectId, approvalId, this.#lifetimeId, now);
      const receiptDigest = sha256(JSON.stringify([
        effectId, clientEffectId, kind, payloadDigest, approvalId, dispatchId, commit.commandGroupId,
        commit.before.revisionId, commit.before.journalSequence, commit.before.workingDigest,
        commit.after.revisionId, commit.after.journalSequence, commit.after.workingDigest, planned.length, now,
      ]));
      this.#db.prepare(
        `INSERT INTO manuscript_effect_receipts(
           receipt_id, effect_id, dispatch_id, outcome, command_group_id, resulting_revision_id, resulting_journal_sequence,
           resulting_working_digest, change_count, receipt_digest, committed_at
         ) VALUES (?, ?, ?, 'committed', ?, ?, ?, ?, ?, ?, ?)`,
      ).run(receiptId, effectId, dispatchId, commit.commandGroupId, commit.after.revisionId, commit.after.journalSequence,
        commit.after.workingDigest, planned.length, receiptDigest, now);
      if (kind === 'apply' && interaction !== 'undo-step' && interaction !== 'redo-step') {
        for (const target of planned) commitFindingAdoption(this.#db, target, effectId, now, revision);
      }
      // One editor step's part (Issue #1654): a new slot of an Apply, the next generation of a reversed one, or — inside an undo
      // or redo — the replayed slot's next generation.
      recordEffectPart(this.#db, binding.branchId, { effectId, kind, reversesEffectId, batch: interaction === 'confirm-batch-apply', items: planned.length,
        anchorBlockId: planned[0]!.blockId });
      // Each mark now stands on the text this Effect wrote: the applied text, or the restored original. A
      // suggestion that deleted its words wrote none, and its mark stands exactly on the empty range they
      // left — nothing has changed there since — so reversing it is an insertion at that point.
      planned.forEach((target, index) => {
        const written = commit.targets[index]!;
        requireApply(
          written.resultingToGrapheme - written.resultingFromGrapheme === graphemesOf(target.insertText).length,
          'MARK_STORE_INVALID',
          '应用后的范围无法核对。',
        );
        this.#marks.standMarkOn(target.markId, target.standsAs, {
          revisionId: commit.after.revisionId,
          journalSequence: commit.after.journalSequence,
          blockDigest: written.afterBlockDigest,
          fromGrapheme: written.resultingFromGrapheme,
          toGrapheme: written.resultingToGrapheme,
          text: target.insertText,
        }, now);
      });
    };
    transact(this.#db, () => {
      if (kind === 'apply') requireReviewConstraints(this.#db, binding.branchId, planned, revision);
      const write = () => this.#manuscript.commitExactReplacements(binding.manuscriptId, binding.branchId, targets, this.#lifetimeId, record);
      // The existing replacement step owns exactly the cards created for its edit (#1966).
      if (editorRevision === undefined) write();
      else withEditorStep(this.#db, binding.branchId, {
        kind: 'replace-all', label: () => editorRevision.kind === 'replace-current' ? '替换当前处' : '修改此处',
      }, write);
    });
    // An editor step's dispatch (Issue #1654) and 全部替换's per-occurrence Apply ask for no answer: the caller answers once.
    if (projectedMarkId === null) return {} as ManuscriptApplyCommandProjection;
    const application = this.#application(clientEffectId, binding.manuscriptId, binding.branchId);
    requireApply(application !== null, 'APPLY_RECEIPT_MISSING', '应用已提交但无法读取凭据。');
    return { ...this.#marks.commandProjection(binding, projectedMarkId), application, window: this.#window(binding) };
  }
}
