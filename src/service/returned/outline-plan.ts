import type { DeliveryParagraph } from '../../shared/protocol/delivery-drafts.js';
import type {
  ConfirmReturnedOutlineInput, ReturnedOutlineField, ReturnedOutlineOutcome, ReturnedOutlineUse,
} from '../../shared/protocol/returned-outline.js';
import type { DraftContent, DraftMember } from '../delivery-draft-edit.js';
import { requireStore } from '../store-records.js';

/**
 * Last round's outline laid over this round's draft (Issue #1909). Pure: which item answers which is decided before it, from saved
 * records. The words on paper stay as they are until the editor chooses otherwise: a suggestion nobody chose is kept beside them as
 * the generated text, and the old words stand as the editor's own, so a later ordinary refresh asks before it replaces them.
 */

type Group = DraftContent['groups'][number];

export interface OutlinePlanInput {
  runId: string;
  last: DraftContent;
  sent: DraftContent;
  /** This round's draft, or a fresh one when none is `saved`. */
  now: DraftContent;
  saved: boolean;
  /** Settled counterparts by last round's id. Each item of this round is used once. */
  settled: ReadonlyMap<string, { to: string; claimed: boolean }>;
  /** Whether this round's item still stands on exactly the quoted passage. */
  quoted(id: string, excerptDigest: string): boolean;
  /** Whether last round's outline protects the item. */
  lockedLast(id: string): boolean;
  /** Whether the point is protected as it stands in this round's draft. */
  locked(member: DraftMember): boolean;
  /** Whether words taken over may stay selected for the author. */
  sendable?: ((point: Pick<DraftMember, 'paragraphs'>) => boolean) | undefined;
}

export interface OutlineRow {
  id: string;
  lastId: string | null;
  memberIds: string[];
  outcome: ReturnedOutlineOutcome;
  claimed: boolean;
  selected: boolean;
  locked: boolean;
  /** A merge of last round that this round's own merge leaves no place for. */
  regrouped: boolean;
  /** Unselected because its words may not go out as they are. */
  withheld: boolean;
  fields: ReturnedOutlineField[];
}

export const asideId = (runId: string, id: string): string => id.startsWith('last:') ? id : `last:${runId}:${id}`;
export const isAside = (id: string): boolean => id.startsWith('last:');
const own = (paragraph: DeliveryParagraph): string => paragraph.handEdit ?? paragraph.generated;

/** The member of this round's draft that already stands for last round's item. */
export const heldBy = (members: readonly DraftMember[], runId: string, id: string): DraftMember | undefined =>
  members.find(({ origins }) => origins?.[0]?.runId === runId && origins[0].id === id);

/** Words already written this round stand. Otherwise the earlier words do, as the editor's own wherever the suggestion differs. */
function take(paragraph: DeliveryParagraph, from: DeliveryParagraph): void {
  if (paragraph.handEdit !== null) return;
  if (from.handEdit !== null) paragraph.handEdit = from.handEdit;
  else if (from.generated !== paragraph.generated) paragraph.handEdit = from.generated;
}

/** What was written or sent for an item: it is never dropped silently. */
function touched({ last, sent, lockedLast }: OutlinePlanInput): Set<string> {
  const kept = new Set([...last.groups, ...sent.groups.filter(({ selected }) => selected)].flatMap(({ memberIds }) => memberIds));
  for (const { id, selected, paragraphs } of [...last.members, ...sent.members.filter((member) => member.selected)]) {
    if (selected || paragraphs.some(({ handEdit }) => handEdit !== null) || lockedLast(id)) kept.add(id);
  }
  return kept;
}

export function planOutline(input: OutlinePlanInput, choices: ConfirmReturnedOutlineInput['choices'] = [], leave: readonly string[] = []) {
  const { runId, last, sent, now, saved, settled } = input;
  const next = structuredClone(now);
  const before = new Map(now.members.map((member) => [member.id, member]));
  const kept = touched(input), ids = new Map<string, string>(), moved = new Set<string>(), left: DraftMember[] = [];
  // Once the outline was taken over, what this round's draft lacks was left out by the editor and is not brought back by itself.
  const again = last.members.some(({ id }) => heldBy(now.members, runId, id));
  const grouped = (id: string): Group | undefined => next.groups.find(({ memberIds }) => memberIds.includes(id));

  for (const old of last.members) {
    const held = heldBy(next.members, runId, old.id), match = settled.get(old.id);
    const to = match && next.members.find(({ id }) => id === match.to);
    if (held && !(to && isAside(held.id) && !(grouped(held.id) && grouped(to.id)))) { ids.set(old.id, held.id); continue; }
    const origins = [{ runId, id: old.id, claimed: match?.claimed ?? false }, ...old.origins ?? []], from = held ?? old;
    if (to) {
      to.paragraphs.forEach((paragraph, index) => take(paragraph, from.paragraphs[index]!));
      to.selected ||= from.selected;
      if (from.excerptDigest !== null && input.quoted(to.id, from.excerptDigest)) to.excerptDigest ??= from.excerptDigest;
      to.origins = origins;
      ids.set(old.id, to.id);
      moved.add(old.id);
      if (held) {
        next.members.splice(next.members.indexOf(held), 1);
        for (const group of next.groups) group.memberIds = group.memberIds.map((id) => id === held.id ? to.id : id);
      }
    } else if (kept.has(old.id) && (!again || input.lockedLast(old.id))) {
      const aside: DraftMember = { ...structuredClone(old), id: asideId(runId, old.id), selected: false, origins };
      next.members.push(aside);
      ids.set(old.id, aside.id);
      moved.add(old.id);
    } else left.push(old);
  }
  // A first version takes last round's order; a saved one keeps its own.
  if (!saved) {
    const order = new Map(last.members.flatMap(({ id }, index) => ids.has(id) ? [[ids.get(id)!, index] as const] : []));
    next.members = next.members.map((member, index) => ({ member, at: order.get(member.id) ?? order.size + last.members.length + index }))
      .sort((a, b) => a.at - b.at).map(({ member }) => member);
  }

  const members = new Map(next.members.map((member) => [member.id, member]));
  /** A merged point has a suggestion only when every one of its members has one. */
  const suggested = (group: Group, index: number): string | null => group.memberIds.some(isAside) ? null
    : group.memberIds.map((id) => members.get(id)!.paragraphs[index]!.generated).filter(Boolean).join('\n');
  const regrouped: Group[] = [];
  for (const old of last.groups) {
    const standing = next.groups.find(({ id }) => id === old.id), fresh = old.memberIds.every((id) => moved.has(id));
    // Taken over before, and split or left out by the editor since.
    if (!standing && !fresh) continue;
    if (!standing && old.memberIds.some((id) => grouped(ids.get(id)!))) { regrouped.push(old); continue; }
    if (standing && !old.memberIds.some((id) => moved.has(id))) continue;
    const group: Group = standing ?? { ...structuredClone(old), memberIds: old.memberIds.map((id) => ids.get(id)!) };
    group.paragraphs.forEach((paragraph, index) => {
      const proposal = suggested(group, index);
      if (proposal === null) return;
      const from = { ...paragraph };
      paragraph.generated = proposal;
      take(paragraph, from);
    });
    if (!standing) next.groups.push(group);
    if (group.memberIds.some(isAside)) group.selected = false;
  }

  const withheld = new Set<string>(), brought = new Set([...moved].map((id) => ids.get(id)!));
  for (const point of [...next.members.filter(({ id }) => brought.has(id)), ...next.groups.filter(({ memberIds }) => memberIds.some((id) => brought.has(id)))]) {
    if (!point.selected || input.sendable?.(point) !== false) continue;
    point.selected = false;
    withheld.add(point.id);
  }

  for (const id of leave) {
    const index = next.members.findIndex((member) => member.id === id), member = next.members[index];
    requireStore(member && isAside(id), 'RETURN_OUTLINE_LEAVE_INVALID', '只能留下没有对应条目的讨论点，请重新打开对照。');
    requireStore(!input.locked(member), 'RETURN_OUTLINE_LOCKED', '这一项已有共识或约定保留。需要改动时，请先在协商记录中重开。');
    requireStore(!grouped(id), 'RETURN_OUTLINE_GROUPED', '这一项在合并的讨论点里。请先带过来并拆分，再决定是否留下。');
    next.members.splice(index, 1);
    members.delete(id);
  }

  const wanted = new Map(choices.map((choice) => [JSON.stringify([choice.id, choice.field]), choice.use]));
  requireStore(wanted.size === choices.length, 'RETURN_OUTLINE_CHOICE_INVALID', '同一段有重复的选择，请重新打开对照。');
  const lastMembers = new Map(last.members.map((member) => [member.id, member])), lastGroups = new Map(last.groups.map((group) => [group.id, group]));
  const row = (point: DraftMember | Group, lastPoint: DraftMember | Group | undefined, locked: boolean): OutlineRow => {
    const group = 'memberIds' in point ? point : null, origin = 'origins' in point ? point.origins?.[0] : undefined;
    const missing = isAside(point.id) || !!group?.memberIds.some(isAside);
    const was = lastPoint && sent[group ? 'groups' : 'members'].find(({ id }) => id === lastPoint.id);
    const inGroup = !group && !!was && sent.groups.some(({ memberIds }) => memberIds.includes(was.id));
    const current = group ? now.groups.find(({ id }) => id === group.id) : before.get(point.id);
    const fields = point.paragraphs.map((paragraph, index): ReturnedOutlineField => {
      const old = lastPoint?.paragraphs[index], proposal = missing ? null : paragraph.generated, result = own(paragraph);
      const uses: ReturnedOutlineUse[] = [
        ...!locked && proposal && proposal !== result ? ['proposal' as const] : [], ...old && own(old) !== result ? ['last' as const] : []];
      const hand = old !== undefined && old.handEdit !== null, differs = old !== undefined && proposal !== null && proposal !== old.generated;
      const key = JSON.stringify([point.id, paragraph.field]), use = wanted.get(key);
      if (use !== undefined) {
        requireStore(use !== 'proposal' || !locked, 'RETURN_OUTLINE_LOCKED', '这一项已有共识或约定保留。需要改动时，请先在协商记录中重开。');
        requireStore(uses.includes(use), 'RETURN_OUTLINE_CHOICE_INVALID', '这一段没有这项选择，请重新打开对照。');
        paragraph.handEdit = use === 'proposal' ? null : own(old!);
        wanted.delete(key);
      }
      return { field: paragraph.field, sent: was?.selected && !inGroup ? own(was.paragraphs[index]!) : null, generated: old?.generated ?? null, handEdit: old?.handEdit ?? null,
        current: current?.paragraphs[index]?.handEdit ?? null, proposal, result,
        change: old && proposal === null ? 'missing' : hand ? differs ? 'both' : 'hand' : differs ? 'proposal' : 'none', choices: uses };
    });
    return { id: point.id, lastId: lastPoint?.id ?? null, memberIds: group ? [...group.memberIds] : [], outcome: missing ? 'aside' : lastPoint ? 'carried' : 'new',
      claimed: origin?.claimed ?? false, selected: point.selected, locked, regrouped: false, withheld: withheld.has(point.id), fields };
  };
  const rows: OutlineRow[] = [];
  for (const member of next.members) {
    const group = grouped(member.id);
    if (group?.memberIds[0] === member.id) rows.push(row(group, lastGroups.get(group.id), group.memberIds.some((id) => input.locked(members.get(id)!))));
    const origin = member.origins?.[0];
    rows.push(row(member, origin?.runId === runId ? lastMembers.get(origin.id) : undefined, input.locked(member)));
  }
  for (const point of [...left, ...regrouped]) {
    const group = 'memberIds' in point;
    rows.push({ id: point.id, lastId: point.id, memberIds: group ? [...point.memberIds] : [], outcome: 'left', claimed: false, selected: false, regrouped: group, withheld: false,
      locked: (group ? point.memberIds : [point.id]).some(input.lockedLast),
      fields: point.paragraphs.map(({ field, generated, handEdit }) => ({ field, sent: null, generated, handEdit, current: null, proposal: null, change: 'missing', result: handEdit ?? generated, choices: [] })) });
  }
  requireStore(wanted.size === 0, 'RETURN_OUTLINE_CHOICE_INVALID', '所选的段落不在这份对照里，请重新打开。');
  return { next, rows };
}
