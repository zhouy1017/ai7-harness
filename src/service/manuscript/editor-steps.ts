import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { DurableHistoryProjection, EditorStepSummary } from '../../shared/protocol/manuscript-window.js';
import { EditorialMarkError, followBlockTextChangeForMarks } from '../editorial-marks.js';
import { syncInlineEditorRevision } from '../inline-editor-revisions.js';
import { BoundedStoreError, HISTORY_BATCH, asNumber, asString, canonicalJson, graphemes, one, requireBounded, sha256, transact, withoutInnerSavepoints, type SqlRow } from './bounded-kernel.js';
import { blockShapeFromDigest, recoveryCommandEvidenceDigest, recoveryWorkingDigest, validateCommandHistoryGroup } from './command-history.js';
import { historyStale, isStructuralGroup, replayStructuralGroup } from './structural-edits.js';
import { rewriteBlock, workingBlock } from './working-positions.js';

/**
 * Undo by editor step (Issue #1654; ADR 0105 §1, Owner items 7 and 8). Every editor action writes one step in its existing
 * transaction — typing, a style, a split, a merge, a replacement, an accepted 修改建议, a batch, 全部替换, an AI edit, a card's
 * 撤销本次修改, an in-place revision decision — and Ctrl+Z takes back the newest applied step as one transaction, whatever its
 * kind; redo replays the oldest undone one.
 *
 * A text step names its command groups and replays them. An Apply step owns Effect *slots*, one per Effect it wrote (a
 * reversal consumes its whole Effect, so a batch's items share one slot); each slot is a chain of generations, and a step
 * only ever reverses or re-applies its slot's current generation, through the governed Effect path with interaction
 * `undo-step` or `redo-step`. A card's 撤销本次修改 adds a generation to the slot that owns the Effect it reversed, so undoing
 * it returns that slot to the accepting step. Only a new step supersedes undone steps; a dispatch made by undo or redo opens
 * nothing and supersedes nothing. A step whose words changed afterwards, or whose suggestion was handled another way, is not
 * undone: nothing is written, the answer names the place and the cause, and the step is set `kept`, so the next Ctrl+Z moves
 * to the step before (a redo that cannot stand is dropped). A step a card had already taken back writes nothing and is set
 * aside the same way, with an answer that says so.
 *
 * A split or merge step also records the anchors of the marks at its caret before and after it; its undo (redo) puts back
 * the recorded `pre` (`post`) anchor of a mark that still stands exactly on the other side, which the byte-identical text
 * the structural replay proves makes safe (ADR 0105 §1, Commander decision of 2026-11-22). R5-5's `restore` reuses them.
 */
export const EDITOR_STEP_SCHEMA_SQL = {
  editor_steps: `CREATE TABLE editor_steps (
    step_id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL REFERENCES manuscript_branches(branch_id),
    ordinal INTEGER NOT NULL CHECK(ordinal > 0),
    kind TEXT NOT NULL CHECK(kind IN ('typing', 'style', 'split', 'merge', 'replace', 'accept', 'accept-batch', 'replace-all',
      'ai-edit', 'reverse-card', 'inline-decision', 'restore')),
    status TEXT NOT NULL CHECK(status IN ('applied', 'undone', 'superseded', 'kept')),
    label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 400),
    anchor_block_id TEXT REFERENCES manuscript_blocks(block_id),
    change_count INTEGER NOT NULL CHECK(change_count >= 1),
    created_at TEXT NOT NULL,
    command_group_id TEXT REFERENCES manuscript_command_groups(command_group_id),
    UNIQUE(branch_id, ordinal)
  ) STRICT`,
  editor_step_parts: `CREATE TABLE editor_step_parts (
    step_id TEXT NOT NULL REFERENCES editor_steps(step_id),
    seq INTEGER NOT NULL CHECK(seq > 0),
    command_group_id TEXT REFERENCES manuscript_command_groups(command_group_id),
    slot_step_id TEXT REFERENCES editor_steps(step_id),
    slot INTEGER CHECK(slot > 0),
    inline_mark_id TEXT REFERENCES editorial_marks(mark_id),
    CHECK((command_group_id IS NOT NULL) + (slot IS NOT NULL) + (inline_mark_id IS NOT NULL) = 1),
    CHECK((slot IS NULL) = (slot_step_id IS NULL)),
    PRIMARY KEY(step_id, seq)
  ) STRICT`,
  editor_step_effects: `CREATE TABLE editor_step_effects (
    step_id TEXT NOT NULL REFERENCES editor_steps(step_id),
    slot INTEGER NOT NULL CHECK(slot > 0),
    generation INTEGER NOT NULL CHECK(generation > 0),
    effect_id TEXT NOT NULL UNIQUE REFERENCES manuscript_effect_intents(effect_id),
    polarity TEXT NOT NULL CHECK(polarity IN ('apply', 'reverse')),
    written_by_step_id TEXT NOT NULL REFERENCES editor_steps(step_id),
    written_as TEXT NOT NULL CHECK(written_as IN ('do', 'undo', 'redo')),
    PRIMARY KEY(step_id, slot, generation)
  ) STRICT`,
  editor_step_mark_anchors: `CREATE TABLE editor_step_mark_anchors (
    step_id TEXT NOT NULL REFERENCES editor_steps(step_id),
    side TEXT NOT NULL CHECK(side IN ('pre', 'post')),
    mark_id TEXT NOT NULL REFERENCES editorial_marks(mark_id),
    block_id TEXT NOT NULL REFERENCES manuscript_blocks(block_id),
    from_grapheme INTEGER NOT NULL CHECK(from_grapheme >= 0),
    to_grapheme INTEGER NOT NULL CHECK(to_grapheme >= from_grapheme),
    anchor_state TEXT NOT NULL CHECK(anchor_state IN ('exact', 'drifted', 'detached')),
    PRIMARY KEY(step_id, side, mark_id)
  ) STRICT`,
  editor_step_restore_revisions: `CREATE TABLE editor_step_restore_revisions (
    step_id TEXT PRIMARY KEY REFERENCES editor_steps(step_id),
    pre_revision_id TEXT NOT NULL REFERENCES manuscript_revisions(revision_id),
    post_revision_id TEXT NOT NULL REFERENCES manuscript_revisions(revision_id)
  ) STRICT`,
} as const;

/**
 * No index beyond the key and `UNIQUE(branch_id, ordinal)` (Issue #1654, the typing write): every undone step stands above the
 * newest applied one — undo walks down from the top, redo puts back the oldest undone, a new step supersedes them all — so
 * the walk reads the ordinal index from the top, past only the steps the editor has just undone or set aside.
 */
export const EDITOR_STEP_INDEX_SQL = {} as const;

export type EditorStepKind = 'typing' | 'style' | 'split' | 'merge' | 'replace' | 'accept' | 'accept-batch' | 'replace-all' | 'ai-edit'
  | 'reverse-card' | 'inline-decision' | 'restore';

/** What an ambient step (a composite action) says it is; its label is written once its changes are counted. */
export interface EditorStepSpec {
  readonly kind: EditorStepKind;
  readonly label: (changes: number) => string;
  /** A confirmed correction batch may collapse several anchors onto the same punctuation. */
  readonly preserveBatchAnchors?: { readonly firstBlockId: string; readonly markIds: readonly string[] };
}

interface OpenStep { readonly branchId: string; readonly spec: EditorStepSpec; stepId: string | null; seq: number; slots: number; changes: number }
interface Replay { readonly stepId: string; readonly action: 'undo' | 'redo'; target: { stepId: string; slot: number } | null; partBlockId: string | null; wrote: boolean }
interface Context { ambient: OpenStep[]; replay: Replay | null }

const contexts = new WeakMap<DatabaseSync, Context>();
const contextOf = (db: DatabaseSync): Context => {
  let context = contexts.get(db);
  if (context === undefined) contexts.set(db, context = { ambient: [], replay: null });
  return context;
};

const LABELS: Readonly<Record<Exclude<EditorStepKind, 'accept-batch' | 'replace-all' | 'ai-edit' | 'restore'>, string>> = {
  typing: '编辑文字', style: '更改段落样式', split: '分段', merge: '合段', replace: '替换', accept: '接受修改建议',
  'reverse-card': '撤销本次修改', 'inline-decision': '处理编辑修订',
};

/** Manuscript words inside a step's label, kept short: the label names the step, it does not repeat the text. */
export function stepQuote(text: string): string {
  const parts = graphemes(text);
  return parts.length <= 12 ? text : `${parts.slice(0, 12).join('')}…`;
}

/**
 * A step's identity, from its branch and its ordinal (never reused in a branch; branch identities are unique): UUID-shaped
 * for the wire, and drawing no random identity, so the identities every other record draws are the ones they drew before.
 */
function stepIdentity(branchId: string, ordinal: number): string {
  const hex = sha256(canonicalJson({ kind: 'editor-step', branchId, ordinal }));
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The ordinal of the newest applied step of `branchId` (0 when none): every undone step stands above it. */
function topApplied(db: DatabaseSync, branchId: string): number {
  const row = db.prepare("SELECT ordinal FROM editor_steps WHERE branch_id = ? AND status = 'applied' ORDER BY ordinal DESC LIMIT 1").get(branchId) as SqlRow | undefined;
  return row === undefined ? 0 : asNumber(row.ordinal);
}

/**
 * A new step of `branchId`: every undone step, and its command groups, is superseded first (only a new step does that). A
 * one-part text step names its command group on its own row (no part row: the typing write, Issue #1654).
 */
function openStep(db: DatabaseSync, branchId: string, kind: EditorStepKind, label: string, anchorBlockId: string | null, changes: number,
  commandGroupId: string | null = null): string {
  db.prepare("UPDATE manuscript_command_groups SET status = 'superseded' WHERE branch_id = ? AND status = 'undone'").run(branchId);
  db.prepare("UPDATE editor_steps SET status = 'superseded' WHERE branch_id = ? AND ordinal > ? AND status = 'undone'").run(branchId, topApplied(db, branchId));
  const ordinal = asNumber((db.prepare('SELECT coalesce(max(ordinal), 0) + 1 n FROM editor_steps WHERE branch_id = ?').get(branchId) as SqlRow).n);
  const stepId = stepIdentity(branchId, ordinal);
  db.prepare(`INSERT INTO editor_steps(step_id, branch_id, ordinal, kind, status, label, anchor_block_id, change_count, created_at, command_group_id)
    VALUES (?, ?, ?, ?, 'applied', ?, ?, ?, ?, ?)`).run(stepId, branchId, ordinal, kind, label, anchorBlockId, changes, new Date().toISOString(), commandGroupId);
  return stepId;
}

/** The step a recorded part joins: the ambient step of `branchId` (opened on its first part), or a one-part step of its own. */
function stepFor(db: DatabaseSync, branchId: string, kind: EditorStepKind, label: string, anchorBlockId: string | null, changes: number): OpenStep {
  const ambient = contextOf(db).ambient.findLast((open) => open.branchId === branchId);
  if (ambient !== undefined) {
    ambient.stepId ??= openStep(db, branchId, ambient.spec.kind, ambient.spec.label(1), anchorBlockId, 1);
    ambient.changes += changes;
    return ambient;
  }
  return { branchId, spec: { kind, label: () => label }, stepId: openStep(db, branchId, kind, label, anchorBlockId, changes), seq: 0, slots: 0, changes };
}

function addPart(db: DatabaseSync, step: OpenStep, part: { group?: string; slot?: { stepId: string; slot: number }; mark?: string }): void {
  step.seq += 1;
  db.prepare('INSERT INTO editor_step_parts(step_id, seq, command_group_id, slot_step_id, slot, inline_mark_id) VALUES (?, ?, ?, ?, ?, ?)')
    .run(step.stepId, step.seq, part.group ?? null, part.slot?.stepId ?? null, part.slot?.slot ?? null, part.mark ?? null);
}

/**
 * A composite action as one step (全部替换, an AI edit, an in-place revision decision): every part recorded inside `work` on
 * this connection joins it, inside one transaction, each inner write still its own savepoint. No part, no step.
 */
export function withEditorStep<T>(db: DatabaseSync, branchId: string, spec: EditorStepSpec, work: () => T): T {
  return transact(db, () => {
    const context = contextOf(db);
    if (context.replay !== null) return work();
    const open: OpenStep = { branchId, spec, stepId: null, seq: 0, slots: 0, changes: 0 };
    context.ambient.push(open);
    try {
      const anchors = spec.preserveBatchAnchors;
      if (anchors && anchors.markIds.length > 0) {
        requireBounded(spec.kind === 'accept-batch', 'HISTORY_CORRUPT', '批注位置需要绑定到本次批量应用。');
        open.stepId = openStep(db, branchId, spec.kind, spec.label(1), anchors.firstBlockId, 1);
        recordStepAnchors(db, open.stepId, 'pre', anchors.markIds);
      }
      const result = work();
      if (anchors && anchors.markIds.length > 0) {
        requireBounded(open.slots === 1, 'HISTORY_CORRUPT', '整批修改需要同一份应用凭据。');
        recordStepAnchors(db, open.stepId, 'post', anchors.markIds);
      }
      if (open.stepId !== null) {
        db.prepare('UPDATE editor_steps SET label = ?, change_count = ? WHERE step_id = ?').run(spec.label(Math.max(1, open.changes)), Math.max(1, open.changes), open.stepId);
      }
      return result;
    } finally {
      context.ambient.splice(context.ambient.indexOf(open), 1);
    }
  });
}

/** A text command's group as a part: typing, a style, a split, a merge, a replacement. Returns its step, or `null` in a replay. */
export function recordGroupPart(db: DatabaseSync, branchId: string, groupId: string, kind: 'typing' | 'style' | 'split' | 'merge' | 'replace',
  anchorBlockId: string | null, label: string = LABELS[kind]): string | null {
  const context = contextOf(db);
  if (context.replay !== null) return null;
  // Outside a composite action the step is this one group: it is named on the step's own row.
  if (!context.ambient.some((open) => open.branchId === branchId)) return openStep(db, branchId, kind, label, anchorBlockId, 1, groupId);
  const step = stepFor(db, branchId, kind, label, anchorBlockId, 1);
  addPart(db, step, { group: groupId });
  return step.stepId;
}

/** An accepted in-place revision (its text already stands): a part that undo turns back to undecided. */
export function recordInlineDecisionPart(db: DatabaseSync, branchId: string, markId: string, anchorBlockId: string): void {
  if (contextOf(db).replay !== null) return;
  addPart(db, stepFor(db, branchId, 'inline-decision', LABELS['inline-decision'], anchorBlockId, 1), { mark: markId });
}

/**
 * A committed Apply Effect. In a replay it is the replayed slot's next generation. An Apply is a new slot of its step; a
 * card's reversal is the next generation of the slot that owns the reversed Effect, or a slot of its own when no live step
 * owns it (sealed by a restore, a reimport or the upgrade).
 */
export function recordEffectPart(db: DatabaseSync, branchId: string, effect: {
  effectId: string; kind: 'apply' | 'reverse-apply'; reversesEffectId: string | null; batch: boolean; items: number; anchorBlockId: string;
}): void {
  const polarity = effect.kind === 'apply' ? 'apply' : 'reverse';
  const insert = db.prepare(`INSERT INTO editor_step_effects(step_id, slot, generation, effect_id, polarity, written_by_step_id, written_as)
    VALUES (?, ?, (SELECT coalesce(max(generation), 0) + 1 FROM editor_step_effects WHERE step_id = ? AND slot = ?), ?, ?, ?, ?)`);
  const replay = contextOf(db).replay;
  if (replay !== null) {
    requireBounded(replay.target !== null, 'HISTORY_CORRUPT', '撤销步骤的应用记录缺失。');
    insert.run(replay.target.stepId, replay.target.slot, replay.target.stepId, replay.target.slot, effect.effectId, polarity, replay.stepId, replay.action);
    return;
  }
  if (polarity === 'apply') {
    const step = stepFor(db, branchId, effect.batch ? 'accept-batch' : 'accept',
      effect.batch ? `接受本批修改建议（${effect.items.toLocaleString('zh-CN')} 条）` : LABELS.accept, effect.anchorBlockId, effect.items);
    const slot = { stepId: step.stepId!, slot: step.slots += 1 };
    addPart(db, step, { slot });
    insert.run(slot.stepId, slot.slot, slot.stepId, slot.slot, effect.effectId, 'apply', step.stepId, 'do');
    return;
  }
  const step = stepFor(db, branchId, 'reverse-card', LABELS['reverse-card'], effect.anchorBlockId, effect.items);
  const owner = effect.reversesEffectId === null ? undefined : db.prepare(`SELECT e.step_id, e.slot FROM editor_step_effects e
    JOIN editor_steps s ON s.step_id = e.step_id WHERE e.effect_id = ? AND s.status <> 'superseded'`).get(effect.reversesEffectId) as SqlRow | undefined;
  const slot = owner === undefined ? { stepId: step.stepId!, slot: step.slots += 1 } : { stepId: asString(owner.step_id), slot: asNumber(owner.slot) };
  addPart(db, step, { slot });
  insert.run(slot.stepId, slot.slot, slot.stepId, slot.slot, effect.effectId, 'reverse', step.stepId, 'do');
}

/** A reimport or a restore replaces the working state: no step before it can be undone one by one any more. */
export function supersedeAllSteps(db: DatabaseSync, branchId: string): void {
  db.prepare("UPDATE editor_steps SET status = 'superseded' WHERE branch_id = ? AND status <> 'superseded'").run(branchId);
}

export function openRestoreStep(db: DatabaseSync, branchId: string, pre: string, post: string): string {
  supersedeAllSteps(db, branchId);
  db.prepare("UPDATE manuscript_command_groups SET status = 'superseded' WHERE branch_id = ? AND status IN ('applied','undone')").run(branchId);
  const stepId = openStep(db, branchId, 'restore', '恢复稿件版本', null, 1);
  db.prepare('INSERT INTO editor_step_restore_revisions VALUES (?, ?, ?)').run(stepId, pre, post);
  return stepId;
}

// ---- mark anchors of a split or merge step ----------------------------------------------------------------------------

/** The anchors of `markIds` as they stand now, recorded as one side of `stepId`. */
export function recordStepAnchors(db: DatabaseSync, stepId: string | null, side: 'pre' | 'post', markIds: ReadonlyArray<string>): void {
  if (stepId === null || markIds.length === 0) return;
  db.prepare(`INSERT INTO editor_step_mark_anchors(step_id, side, mark_id, block_id, from_grapheme, to_grapheme, anchor_state)
    SELECT ?, ?, mark_id, block_id, from_grapheme, to_grapheme, anchor_state FROM editorial_marks
    WHERE mark_id IN (SELECT value FROM json_each(?))`).run(stepId, side, JSON.stringify(markIds));
}

/** The recorded marks of `stepId` that stand now exactly on its `side` anchor, read before a replay moves them. */
function marksStandingOn(db: DatabaseSync, stepId: string, side: 'pre' | 'post'): string[] {
  return (db.prepare(`SELECT t.mark_id FROM editor_step_mark_anchors t JOIN editorial_marks m ON m.mark_id = t.mark_id
    WHERE t.step_id = ? AND t.side = ? AND m.block_id = t.block_id AND m.from_grapheme = t.from_grapheme AND m.to_grapheme = t.to_grapheme
      AND m.anchor_state = t.anchor_state AND m.status IN ('open', 'resolved', 'applied')`).all(stepId, side) as SqlRow[]).map((row) => asString(row.mark_id));
}

/**
 * After a split or merge step is replayed — its two blocks proven byte-identical to the side being returned to — each mark
 * that stood exactly on the other side before the replay gets its anchor of this side back. Never its status.
 */
function putStepAnchors(db: DatabaseSync, stepId: string, side: 'pre' | 'post', markIds: ReadonlyArray<string>, sequence: number): void {
  if (markIds.length === 0) return;
  db.prepare(`UPDATE editorial_marks SET (block_id, from_grapheme, to_grapheme, anchor_state, followed_journal_sequence) = (
      SELECT t.block_id, t.from_grapheme, t.to_grapheme, t.anchor_state, ? FROM editor_step_mark_anchors t
      WHERE t.step_id = ? AND t.side = ? AND t.mark_id = editorial_marks.mark_id)
    WHERE mark_id IN (SELECT value FROM json_each(?))
      AND EXISTS(SELECT 1 FROM editor_step_mark_anchors t WHERE t.step_id = ? AND t.side = ? AND t.mark_id = editorial_marks.mark_id)`)
    .run(sequence, stepId, side, JSON.stringify(markIds), stepId, side);
}

// ---- the cards a 全部替换 made ----------------------------------------------------------------------------------------

/** The marks of `stepId` whose slot this step's own undo wrote last: a slot a card took back by hand is not among them. */
const STEP_UNDONE_MARKS = `SELECT p.mark_id FROM editor_step_effects e JOIN manuscript_effect_targets t ON t.effect_id = e.effect_id
  JOIN proposal_change_items p ON p.item_id = t.item_id
  WHERE e.step_id = ? AND e.written_by_step_id = e.step_id AND e.written_as = 'undo'
    AND e.generation = (SELECT max(generation) FROM editor_step_effects WHERE step_id = e.step_id AND slot = e.slot)`;

/**
 * 全部替换 writes its cards and applies them in one step, so undoing the step takes those cards back too, instead of leaving one
 * pending suggestion per place (Issue #1958). Nothing is deleted: the rows, decisions and Effects stay. A card taken back no
 * longer follows the text, so it keeps the digest of the paragraph it stood in.
 */
function takeBackStepCards(db: DatabaseSync, stepId: string, now: string): void {
  db.prepare(`UPDATE editorial_marks SET status = 'removed', updated_at = ?, pinned_from_grapheme = from_grapheme, pinned_to_grapheme = to_grapheme,
      pinned_journal_sequence = followed_journal_sequence,
      pinned_block_digest = (SELECT w.digest FROM working_blocks w WHERE w.branch_id = editorial_marks.branch_id AND w.block_id = editorial_marks.block_id)
    WHERE status = 'open' AND anchor_state = 'exact' AND mark_id IN (${STEP_UNDONE_MARKS})`).run(now, stepId);
}

/** Before a redo applies them again. A card whose paragraph is not as it was left is drifted, and the redo is refused as changed. */
function standStepCards(db: DatabaseSync, stepId: string, sequence: number, now: string): void {
  db.prepare(`UPDATE editorial_marks SET status = 'open', updated_at = ?, followed_journal_sequence = ?,
      anchor_state = CASE WHEN pinned_block_digest = (SELECT w.digest FROM working_blocks w
        WHERE w.branch_id = editorial_marks.branch_id AND w.block_id = editorial_marks.block_id) THEN 'exact' ELSE 'drifted' END
    WHERE status = 'removed' AND mark_id IN (${STEP_UNDONE_MARKS})`).run(now, sequence, stepId);
}

// ---- undo and redo ----------------------------------------------------------------------------------------------------

export interface EditorStepBinding { manuscriptId: string; branchId: string; revisionId: string; revisionLabel: string; journalSequence: number; workingDigest: string }

/** What the step owner needs of the manuscript and Apply owners, on the authority connection. */
export class RestoreConflict extends BoundedStoreError {
  constructor(readonly paragraph: number | null, readonly blockId: string | null) {
    super('HISTORY_STALE', '恢复后的稿件还有生效的修改。');
  }
}

export interface EditorStepHost {
  readonly db: DatabaseSync;
  /** The branch as it stands now (read afresh after every write), refusing a branch under recovery. */
  binding(): EditorStepBinding;
  replaceFromRevision(revisionId: string, expectedRevisionId: string): void;
  /** The service lifetime's high-water mark, against the binding read before the write. */
  recordLifetimeWrite(before: EditorStepBinding, sequence: number, workingDigest: string, durableAt: string): void;
  readonly lifetimeId: string;
  /** Reverse one committed Effect whole, as a governed Effect with this interaction. */
  reverseEffect(effectId: string, interaction: 'undo-step' | 'redo-step'): void;
  /** Apply again the items `sourceEffectId` applied, with the decisions its targets name, as a governed Effect. */
  reapplyEffect(sourceEffectId: string, interaction: 'undo-step' | 'redo-step'): void;
}

/**
 * A replay refused by the manuscript or mark owners blocks the step (it is set aside, the next press moves on); only a fault
 * — a corrupt or immutable record, an unresolved outcome — fails the press. A refusal names one of two causes: the words
 * changed since, or the suggestion was handled another way (converted, rejected, removed).
 */
const FAULT = /CORRUPT|IMMUTABLE|UNCERTAIN|UNRESOLVED|STORE_INVALID|RECEIPT_MISSING|IDEMPOTENCY|MANUSCRIPT_NOT_FOUND|RECOVERY/;
const TEXT_CHANGED = new Set(['APPLY_TARGET_DRIFTED', 'HISTORY_STALE', 'HISTORY_AFTER_APPLY', 'EDIT_BLOCK_CHANGED', 'STRUCTURE_INVALID', 'EDIT_RANGE_INVALID',
  'EDIT_TOO_LARGE', 'MARK_BINDING_CHANGED', 'MARK_ANCHOR_CHANGED', 'PROPOSAL_SCOPE_MOVED']);
function refusal(error: unknown): 'text' | 'mark' | null {
  if (!(error instanceof BoundedStoreError) && !(error instanceof EditorialMarkError)) return null;
  if (FAULT.test(error.code)) return null;
  return TEXT_CHANGED.has(error.code) ? 'text' : 'mark';
}

/** One command group replayed backward (undo) or forward (redo), journaled as one entry (#applyHistory's replay, moved here). */
function replayGroup(host: EditorStepHost, groupId: string, action: 'undo' | 'redo', stepId: string): void {
  const db = host.db;
  const binding = host.binding();
  const { branchId } = binding;
  const group = one(db.prepare('SELECT kind FROM manuscript_command_groups WHERE command_group_id = ?').all(groupId) as SqlRow[], 'HISTORY_CORRUPT', '历史命令组缺失。');
  validateCommandHistoryGroup(db, groupId);
  const sequence = binding.journalSequence + 1;
  let totalDelta = 0;
  if (isStructuralGroup(asString(group.kind))) {
    // A split or merge is one step whichever way it goes, and changes no character count (Issue #1175).
    const standing = marksStandingOn(db, stepId, action === 'undo' ? 'post' : 'pre');
    replayStructuralGroup(db, branchId, groupId, asString(group.kind) as 'split' | 'merge', action, sequence);
    putStepAnchors(db, stepId, action === 'undo' ? 'pre' : 'post', standing, sequence);
  } else {
    let cursor = 0;
    for (;;) {
      const rows = db.prepare(`SELECT position, block_id, before_text, before_digest, after_text, after_digest
        FROM manuscript_command_edits WHERE command_group_id = ? AND position > ? ORDER BY position LIMIT ?`).all(groupId, cursor, HISTORY_BATCH) as SqlRow[];
      if (rows.length === 0) break;
      for (const row of rows) {
        cursor = asNumber(row.position);
        const blockId = asString(row.block_id);
        const expectedDigest = action === 'undo' ? asString(row.after_digest) : asString(row.before_digest);
        const targetText = action === 'undo' ? asString(row.before_text) : asString(row.after_text);
        const targetDigest = action === 'undo' ? asString(row.before_digest) : asString(row.after_digest);
        const current = db.prepare('SELECT text, grapheme_length FROM working_blocks WHERE branch_id = ? AND block_id = ?').get(branchId, blockId) as SqlRow | undefined;
        if (current === undefined) throw historyStale(db, branchId, groupId, [blockId]);
        const { kind, level } = blockShapeFromDigest(targetText, targetDigest);
        if (rewriteBlock(db, branchId, blockId, { kind, level, text: targetText, digest: targetDigest }, expectedDigest) === null) throw historyStale(db, branchId, groupId, [blockId]);
        followBlockTextChangeForMarks(db, branchId, blockId, asString(current.text), targetText, sequence);
        totalDelta += graphemes(targetText).length - asNumber(current.grapheme_length);
        requireBounded(Number.isSafeInteger(totalDelta), 'HISTORY_CORRUPT', '历史命令字符变化无效。');
      }
    }
  }
  const nextDigest = recoveryWorkingDigest(binding.workingDigest, sequence, action, groupId, recoveryCommandEvidenceDigest(db, groupId));
  const now = new Date().toISOString();
  requireBounded(db.prepare('UPDATE manuscript_command_groups SET status = ? WHERE command_group_id = ? AND status = ?')
    .run(action === 'undo' ? 'undone' : 'applied', groupId, action === 'undo' ? 'applied' : 'undone').changes === 1, 'HISTORY_STALE', '稿件历史状态已变化。');
  const representative = one(db.prepare('SELECT block_id, before_digest, after_digest FROM manuscript_command_edits WHERE command_group_id = ? ORDER BY position LIMIT 1')
    .all(groupId) as SqlRow[], 'HISTORY_CORRUPT', '历史命令内容缺失。');
  db.prepare(`INSERT INTO edit_journal_entries(
      journal_entry_id, client_edit_id, request_fingerprint, manuscript_id, branch_id, base_revision_id,
      sequence, block_id, from_grapheme, to_grapheme, insert_text, resulting_block_digest,
      resulting_working_digest, durable_at, command_group_id, command_kind, service_lifetime_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, '', ?, ?, ?, ?, ?, ?)`).run(randomUUID(), randomUUID(), sha256(canonicalJson({ action, groupId, sequence })),
    binding.manuscriptId, branchId, binding.revisionId, sequence, asString(representative.block_id),
    action === 'undo' ? asString(representative.before_digest) : asString(representative.after_digest), nextDigest, now, groupId, action, host.lifetimeId);
  requireBounded(db.prepare(`UPDATE branch_working_state SET journal_sequence = ?, working_digest = ?, total_graphemes = total_graphemes + ?
    WHERE branch_id = ? AND journal_sequence = ? AND working_digest = ?`).run(sequence, nextDigest, totalDelta, branchId, binding.journalSequence, binding.workingDigest)
    .changes === 1, 'HISTORY_STALE', '稿件历史提交时工作状态已变化。');
  host.recordLifetimeWrite(binding, sequence, nextDigest, now);
  syncInlineEditorRevision(db, groupId);
}

interface StepRow { stepId: string; kind: EditorStepKind; label: string; anchorBlockId: string | null; changes: number; commandGroupId: string | null }

const stepRow = (row: SqlRow): StepRow => ({
  stepId: asString(row.step_id), kind: asString(row.kind) as EditorStepKind, label: asString(row.label),
  anchorBlockId: row.anchor_block_id === null ? null : asString(row.anchor_block_id), changes: asNumber(row.change_count),
  commandGroupId: row.command_group_id === null ? null : asString(row.command_group_id),
});

function nextStep(db: DatabaseSync, branchId: string, action: 'undo' | 'redo'): StepRow | null {
  const row = (action === 'undo'
    ? db.prepare("SELECT * FROM editor_steps WHERE branch_id = ? AND status = 'applied' ORDER BY ordinal DESC LIMIT 1").get(branchId)
    : db.prepare("SELECT * FROM editor_steps WHERE branch_id = ? AND ordinal > ? AND status = 'undone' ORDER BY ordinal LIMIT 1").get(branchId, topApplied(db, branchId))) as SqlRow | undefined;
  return row === undefined ? null : stepRow(row);
}

/** The slot's current generation, and the Effect whose items and decisions a re-apply writes again. */
function slotState(db: DatabaseSync, stepId: string, slot: number): { effectId: string; polarity: 'apply' | 'reverse'; writtenBy: string; writtenAs: string; source: string } {
  const current = one(db.prepare('SELECT * FROM editor_step_effects WHERE step_id = ? AND slot = ? ORDER BY generation DESC LIMIT 1').all(stepId, slot) as SqlRow[],
    'HISTORY_CORRUPT', '撤销步骤的应用记录缺失。');
  const applied = db.prepare("SELECT effect_id FROM editor_step_effects WHERE step_id = ? AND slot = ? AND polarity = 'apply' ORDER BY generation LIMIT 1").get(stepId, slot) as SqlRow | undefined;
  const reversed = applied === undefined ? db.prepare(`SELECT i.reverses_effect_id FROM editor_step_effects e JOIN manuscript_effect_intents i ON i.effect_id = e.effect_id
    WHERE e.step_id = ? AND e.slot = ? ORDER BY e.generation LIMIT 1`).get(stepId, slot) as SqlRow | undefined : undefined;
  return {
    effectId: asString(current.effect_id), polarity: asString(current.polarity) as 'apply' | 'reverse', writtenBy: asString(current.written_by_step_id),
    writtenAs: asString(current.written_as), source: applied !== undefined ? asString(applied.effect_id) : asString(reversed!.reverses_effect_id),
  };
}

/** Every part of `step`, newest first for an undo, oldest first for a redo, written through its owner. */
function replayStep(host: EditorStepHost, step: StepRow, action: 'undo' | 'redo'): string | null {
  const db = host.db;
  if (step.kind === 'restore') {
    const pair = one(db.prepare('SELECT * FROM editor_step_restore_revisions WHERE step_id = ?').all(step.stepId) as SqlRow[], 'HISTORY_CORRUPT', '恢复步骤缺少版本记录。');
    const undo = action === 'undo';
    const marks = marksStandingOn(db, step.stepId, undo ? 'post' : 'pre');
    host.replaceFromRevision(asString(undo ? pair.pre_revision_id : pair.post_revision_id), asString(undo ? pair.post_revision_id : pair.pre_revision_id));
    putStepAnchors(db, step.stepId, undo ? 'pre' : 'post', marks, host.binding().journalSequence);
    contextOf(db).replay!.wrote = true;
    return null;
  }
  const parts = step.commandGroupId !== null
    ? [{ command_group_id: step.commandGroupId, slot_step_id: null, slot: null, inline_mark_id: null }] as SqlRow[]
    : db.prepare(`SELECT * FROM editor_step_parts WHERE step_id = ? ORDER BY seq ${action === 'undo' ? 'DESC' : 'ASC'}`).all(step.stepId) as SqlRow[];
  const replay = contextOf(db).replay!;
  const interaction = action === 'undo' ? 'undo-step' : 'redo-step';
  const standing = step.kind === 'accept-batch' ? marksStandingOn(db, step.stepId, action === 'undo' ? 'post' : 'pre') : [];
  if (step.kind === 'replace-all' && action === 'redo') standStepCards(db, step.stepId, host.binding().journalSequence, new Date().toISOString());
  let lastGroup: string | null = null;
  for (const part of parts) {
    // Where this part stands, read before it runs: a part refused here is the place the answer names (a blocked step).
    replay.partBlockId = partPlace(db, part);
    if (part.command_group_id !== null) {
      lastGroup = asString(part.command_group_id);
      replayGroup(host, lastGroup, action, step.stepId);
      replay.wrote = true;
    } else if (part.inline_mark_id !== null) {
      const markId = asString(part.inline_mark_id);
      const [from, to, accepted] = action === 'undo' ? ['applied', 'open', 0] : ['open', 'applied', 1];
      requireBounded(db.prepare(`UPDATE editorial_marks SET status = ?, updated_at = ? WHERE mark_id = ? AND status = ? AND anchor_state = 'exact'`)
        .run(to, new Date().toISOString(), markId, from).changes === 1, 'MARK_ACTION_INVALID', '这处修订又改过。');
      db.prepare('UPDATE editor_inline_revision_marks SET accepted = ? WHERE mark_id = ?').run(accepted, markId);
      replay.wrote = true;
    } else {
      const target = { stepId: asString(part.slot_step_id), slot: asNumber(part.slot) };
      const state = slotState(db, target.stepId, target.slot);
      replay.target = target;
      // An Apply step takes back its slot's current Apply, and puts back only what its own undo took; a card's step does the
      // opposite. A slot already standing the other way (taken back by a kept card step, or sealed) is skipped.
      const reversing = step.kind !== 'reverse-card' ? action === 'undo' : action === 'redo';
      if (reversing && state.polarity === 'apply') {
        host.reverseEffect(state.effectId, interaction);
        replay.wrote = true;
      } else if (!reversing && state.polarity === 'reverse' && (step.kind === 'reverse-card' || (state.writtenBy === step.stepId && state.writtenAs === 'undo'))) {
        host.reapplyEffect(state.source, interaction);
        replay.wrote = true;
      }
      replay.target = null;
    }
  }
  if (step.kind === 'replace-all' && action === 'undo') takeBackStepCards(db, step.stepId, new Date().toISOString());
  if (replay.wrote && standing.length > 0) {
    // A reversal can follow a moved suggestion. Only restore saved coordinates on a byte-identical block.
    const side = action === 'undo' ? 'pre' : 'post';
    const exact = db.prepare(`SELECT a.mark_id FROM editor_step_mark_anchors a
      JOIN editor_step_effects e ON e.step_id = a.step_id AND e.generation = 1
      JOIN manuscript_effect_targets t ON t.effect_id = e.effect_id AND t.block_id = a.block_id
      JOIN working_blocks w ON w.branch_id = ? AND w.block_id = t.block_id
      WHERE a.step_id = ? AND a.side = ? AND a.mark_id IN (SELECT value FROM json_each(?))
        AND w.digest = CASE WHEN a.side = 'pre' THEN t.expected_block_digest ELSE t.resulting_block_digest END
      GROUP BY a.mark_id`).all(host.binding().branchId, step.stepId, side, JSON.stringify(standing));
    putStepAnchors(db, step.stepId, side, exact.map((row) => asString(row.mark_id)), host.binding().journalSequence);
  }
  return lastGroup;
}

/** The block a part acts on: its group's first member, its slot's current Effect's first mark, or its in-place revision's mark. */
function partPlace(db: DatabaseSync, part: SqlRow): string | null {
  const row = (part.command_group_id !== null
    ? db.prepare('SELECT block_id FROM manuscript_command_edits WHERE command_group_id = ? ORDER BY position LIMIT 1').get(asString(part.command_group_id))
    : part.inline_mark_id !== null
      ? db.prepare('SELECT block_id FROM editorial_marks WHERE mark_id = ?').get(asString(part.inline_mark_id))
      : db.prepare(`SELECT m.block_id FROM editor_step_effects e JOIN manuscript_effect_targets t ON t.effect_id = e.effect_id
          JOIN proposal_change_items i ON i.item_id = t.item_id JOIN editorial_marks m ON m.mark_id = i.mark_id
          WHERE e.step_id = ? AND e.slot = ? ORDER BY e.generation DESC, t.ordinal LIMIT 1`).get(asString(part.slot_step_id), asNumber(part.slot))) as SqlRow | undefined;
  return row === undefined ? null : asString(row.block_id);
}

/**
 * Inside a refused slot, the target that refused: the first, in the Effect's order, whose mark no longer stands as the replay
 * needs it — applied and exact to be taken back, open and exact to be put back. A batch is one Effect over many paragraphs.
 */
function refusedTarget(db: DatabaseSync, target: { stepId: string; slot: number }): string | null {
  const row = db.prepare(`SELECT m.block_id FROM editor_step_effects e JOIN manuscript_effect_targets t ON t.effect_id = e.effect_id
      JOIN proposal_change_items i ON i.item_id = t.item_id JOIN editorial_marks m ON m.mark_id = i.mark_id
    WHERE e.step_id = ? AND e.slot = ? AND e.generation = (SELECT max(generation) FROM editor_step_effects WHERE step_id = e.step_id AND slot = e.slot)
      AND NOT (m.anchor_state = 'exact' AND m.status = CASE e.polarity WHEN 'apply' THEN 'applied' ELSE 'open' END)
    ORDER BY t.ordinal LIMIT 1`).get(target.stepId, target.slot) as SqlRow | undefined;
  return row === undefined ? null : asString(row.block_id);
}

/** Where a step stands now, for the answer: its first Apply's mark, or its anchor block; the paragraph number when it stands. */
function placeOf(db: DatabaseSync, branchId: string, step: StepRow): { blockId: string | null; paragraph: number | null } {
  const mark = db.prepare(`SELECT m.block_id FROM editor_step_parts p
      JOIN editor_step_effects e ON e.step_id = p.slot_step_id AND e.slot = p.slot
      JOIN manuscript_effect_targets t ON t.effect_id = e.effect_id
      JOIN proposal_change_items i ON i.item_id = t.item_id JOIN editorial_marks m ON m.mark_id = i.mark_id
    WHERE p.step_id = ? ORDER BY p.seq, e.generation DESC, t.ordinal LIMIT 1`).get(step.stepId) as SqlRow | undefined;
  const blockId = mark === undefined ? step.anchorBlockId : asString(mark.block_id);
  const row = blockId === null ? undefined : workingBlock(db, branchId, blockId);
  return { blockId: row === undefined ? null : row.blockId, paragraph: row?.position ?? null };
}

/** The answer for a step set aside: why (its words changed, or its suggestion was handled another way), and what the next press does. */
function blockedSentence(action: 'undo' | 'redo', step: StepRow, paragraph: number | null, cause: 'text' | 'mark', missing = false): string {
  if (step.kind === 'restore') {
    const changed = paragraph === null ? '稿件来源有变化' : missing ? `原第 ${paragraph.toLocaleString('zh-CN')} 段已不存在` : `第 ${paragraph.toLocaleString('zh-CN')} 段的位置或内容已变化`;
    return `${changed}，不能${action === 'undo' ? '撤销' : '重做'}这次恢复。原工作稿仍可在工作概览的版本列表中找到。`;
  }
  const place = paragraph === null ? '这一处' : `第 ${paragraph.toLocaleString('zh-CN')} 段`;
  const next = action === 'undo' ? '再按 Ctrl+Z 撤销更早的一步。' : '再按重做会重做后面的一步。';
  if (cause === 'mark') return `${place}的修改建议${action === 'undo' ? '在接受后' : '在撤销后'}已另作处理，「${step.label}」不能${action === 'undo' ? '撤销' : '重做'}。${next}`;
  if (action === 'redo') return `${place}在撤销后又改过，「${step.label}」不能重做。${next}`;
  const apply = step.kind === 'accept' || step.kind === 'accept-batch' || step.kind === 'replace-all' || step.kind === 'ai-edit';
  return apply ? `${place}这处在接受后又改过，这一步不能撤销；可以在卡片上处理。${next}`
    : `${place}在「${step.label}」之后又改过，这一步不能撤销。${next}`;
}

/** The answer for a step whose every change a card had already taken back (or put back): nothing was written. */
function skippedSentence(action: 'undo' | 'redo', step: StepRow): string {
  return action === 'undo' ? `「${step.label}」已在卡片上撤销过，这次没有改动文字。再按 Ctrl+Z 撤销更早的一步。`
    : `「${step.label}」已在卡片上处理过，这次没有改动文字。再按重做会重做后面的一步。`;
}

/** The most Runs a batch step names (each a Run that found its marks); a book holds far fewer Runs of one check. */
const BATCH_RUNS = 64;

export function editorStepSummary(db: DatabaseSync, branchId: string, action: 'undo' | 'redo'): EditorStepSummary | null {
  const step = nextStep(db, branchId, action);
  if (step === null) return null;
  // A later Run that finds the same words again names the same marks (one record family): the batch is the batch of every Run
  // whose findings in one category cover each of its marks — a Run that holds only part of it is not its owner — so the page of
  // whichever Run applied it, the newest or an older one, takes the step as its own. Newest first by Run ordinal, as the
  // workspace orders Runs.
  const runs = step.kind !== 'accept-batch' ? [] : db.prepare(`WITH marks AS (SELECT DISTINCT i.mark_id FROM editor_step_parts p
      JOIN editor_step_effects e ON e.step_id = p.slot_step_id AND e.slot = p.slot AND e.generation = 1
      JOIN manuscript_effect_targets t ON t.effect_id = e.effect_id JOIN proposal_change_items i ON i.item_id = t.item_id
      WHERE p.step_id = ?)
    SELECT f.review_run_id, f.category_id FROM review_findings f JOIN marks m ON m.mark_id = f.mark_id
      JOIN review_runs r ON r.review_run_id = f.review_run_id
    GROUP BY f.review_run_id, f.category_id HAVING count(DISTINCT f.mark_id) = (SELECT count(*) FROM marks)
    ORDER BY max(r.ordinal) DESC LIMIT ?`).all(step.stepId, BATCH_RUNS) as SqlRow[];
  const categoryId = runs.length === 0 ? null : asString(runs[0]!.category_id);
  return {
    stepId: step.stepId, kind: step.kind, label: step.label, changeCount: step.changes, paragraph: placeOf(db, branchId, step).paragraph,
    batch: categoryId === null ? null : { reviewRunIds: runs.filter((row) => row.category_id === categoryId).map((row) => asString(row.review_run_id)), categoryId },
  };
}

/**
 * Ctrl+Z (undo) or redo on `branchId`, in one transaction: the step's parts replayed through their owners in a savepoint;
 * when its words changed since, the savepoint is rolled back, nothing is written, and the step is set aside — `kept` on an
 * undo, dropped on a redo — so the next press moves on. `expectedStepId` names the step the caller means (撤销本批应用).
 */
export function replayEditorStep(host: EditorStepHost, action: 'undo' | 'redo', expectedWorkingDigest: string, expectedStepId?: string): DurableHistoryProjection {
  const db = host.db;
  return transact(db, () => {
    const before = host.binding();
    requireBounded(before.workingDigest === expectedWorkingDigest, 'HISTORY_STALE', '稿件已变化，请刷新历史状态。');
    const step = nextStep(db, before.branchId, action);
    if (step === null) throw new BoundedStoreError(action === 'undo' ? 'NOTHING_TO_UNDO' : 'NOTHING_TO_REDO', action === 'undo' ? '没有可撤销的修改。' : '没有可重做的修改。');
    requireBounded(expectedStepId === undefined || expectedStepId === step.stepId, 'HISTORY_STEP_CHANGED', '此步骤之后又有新的修改；请先撤销后来的修改。');
    const context = contextOf(db);
    requireBounded(context.replay === null, 'HISTORY_CORRUPT', '撤销不能嵌套。');
    let lastGroup: string | null = null;
    let cause: 'text' | 'mark' | null = null;
    let blockedAt: string | null = null;
    let restoreConflict: RestoreConflict | null = null;
    let wrote = false;
    context.replay = { stepId: step.stepId, action, target: null, partBlockId: null, wrote: false };
    try {
      lastGroup = transact(db, () => withoutInnerSavepoints(db, () => replayStep(host, step, action)));
      wrote = context.replay.wrote;
    } catch (error) {
      cause = refusal(error);
      if (cause === null) throw error;
      if (error instanceof RestoreConflict) restoreConflict = error;
      blockedAt = (context.replay.target === null ? null : refusedTarget(db, context.replay.target)) ?? context.replay.partBlockId;
    } finally {
      context.replay = null;
    }
    const blocked = cause !== null;
    // A step set aside, or one that wrote nothing (a card had already taken it back), never comes back to the next press.
    const status = blocked || !wrote ? (action === 'undo' ? 'kept' : 'superseded') : action === 'undo' ? 'undone' : 'applied';
    requireBounded(db.prepare('UPDATE editor_steps SET status = ? WHERE step_id = ? AND status = ?').run(status, step.stepId, action === 'undo' ? 'applied' : 'undone').changes === 1,
      'HISTORY_STALE', '稿件历史状态已变化。');
    const after = host.binding();
    // A step set aside is named where the part that refused stands now; a step taken back, where it stands now.
    const refused = blockedAt === null ? undefined : workingBlock(db, after.branchId, blockedAt);
    const place = restoreConflict ?? (blocked && refused !== undefined ? { blockId: refused.blockId, paragraph: refused.position } : placeOf(db, after.branchId, step));
    const done = `${action === 'undo' ? '已撤销' : '已重做'}：${step.label}${place.paragraph === null ? '' : `（第 ${place.paragraph.toLocaleString('zh-CN')} 段）`}`;
    return {
      action, branchId: after.branchId, revisionId: after.revisionId, revisionLabel: after.revisionLabel,
      journalSequence: after.journalSequence, workingDigest: after.workingDigest, commandGroupId: lastGroup,
      completionLabel: cause !== null ? blockedSentence(action, step, place.paragraph, cause, restoreConflict?.blockId === null) : wrote ? done : skippedSentence(action, step),
      canUndo: nextStep(db, after.branchId, 'undo') !== null, canRedo: nextStep(db, after.branchId, 'redo') !== null,
      stepLabel: step.label, anchorBlockId: place.blockId, paragraph: place.paragraph, blocked,
    };
  });
}
