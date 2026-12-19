import type { DatabaseSync } from 'node:sqlite';
import { asNumber, asString, canonicalJson, graphemes, one, requireBounded, sha256, transact, type SqlRow } from './bounded-kernel.js';

// One recording context per database. Replay and composite edits must see the very same stack.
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
export const contextOf = (db: DatabaseSync): Context => {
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
export function topApplied(db: DatabaseSync, branchId: string): number {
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
