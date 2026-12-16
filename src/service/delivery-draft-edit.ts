import { randomUUID } from 'node:crypto';
import type {
  DeliveryChange, DeliveryDraft, DeliveryField, DeliveryMember, DeliveryParagraph, DeliveryPoint, DeliveryView,
} from '../shared/protocol/delivery-drafts.js';
import { requireStore, sha256 } from './store-records.js';
import type { ContentAnchor } from '../shared/protocol/editorial-content.js';

/** Input to the draft generator only. The author reader supplies outward wording alone.
 * The evidence owner, never a draft edit, supplies the checked primary passage. */
export interface DeliveryCandidate {
  id: string;
  judgement: boolean;
  mechanical: boolean;
  exception: boolean;
  importance: number;
  position: number;
  offset?: number;
  blocker?: string | null;
  memberIds?: readonly string[];
  location: string;
  decision: 'accepted' | 'retained' | 'rejected' | null;
  changed: boolean;
  verifiedExcerpt: string | null;
  anchor?: ContentAnchor | null;
  excerptReason: string | null;
  words: Partial<Record<DeliveryField, string>>;
}

interface Point {
  id: string;
  selected: boolean;
  paragraphs: DeliveryParagraph[];
}

/** Which item of which earlier review a point came from (Issue #1909). It stays with the member and is never shown or sent. */
export interface DraftOrigin { runId: string; id: string; claimed: boolean }

interface Member extends Point {
  excerptDigest: string | null;
  /** The latest round first. Absent until an earlier outline is taken over. */
  origins?: DraftOrigin[];
}
export type DraftMember = Member;

interface Group extends Point {
  memberIds: string[];
}

/** A group's first slot displays the group; the other slots stay in place for split. */
export interface DraftContent {
  members: Member[];
  groups: Group[];
}

const fields: DeliveryField[] = ['topic', 'question', 'request'];

export function forView(view: DeliveryView, candidates: readonly DeliveryCandidate[]): DeliveryCandidate[] {
  return candidates.filter(item => {
    if (view === 'outline') return item.judgement;
    if (view === 'proof') return item.mechanical || item.exception;
    return !item.mechanical;
  }).sort((a, b) => {
    if (view === 'outline' && a.importance !== b.importance) return b.importance - a.importance;
    if (view === 'proof' && a.exception !== b.exception) return a.exception ? 1 : -1;
    return a.position - b.position || (a.offset ?? 0) - (b.offset ?? 0);
  });
}

function fresh(item: DeliveryCandidate): Member {
  return {
    id: item.id, selected: false, excerptDigest: null,
    paragraphs: fields.map(field => ({ field, generated: item.words[field] ?? '', handEdit: null })),
  };
}

export function createDraft(items: DeliveryCandidate[]): DraftContent {
  return { members: items.map(fresh), groups: [] };
}

function combined(members: Member[]): DeliveryParagraph[] {
  return fields.map((field, i) => {
    const parts = members.map(member => member.paragraphs[i]!);
    const generated = parts.map(p => p.generated).filter(Boolean).join('\n');
    const handEdit = parts.some(p => p.handEdit !== null)
      ? parts.map(p => p.handEdit ?? p.generated).filter(Boolean).join('\n') : null;
    return { field, generated, handEdit };
  });
}

function visible(content: DraftContent) {
  const grouped = new Map(content.groups.flatMap(group => group.memberIds.map(id => [id, group] as const)));
  const rows: { point: Point; slot: number; ids: string[] }[] = [];
  content.members.forEach((member, slot) => {
    const group = grouped.get(member.id);
    if (!group) rows.push({ point: member, slot, ids: [member.id] });
    else if (group.memberIds[0] === member.id) rows.push({ point: group, slot, ids: group.memberIds });
  });
  return rows;
}

function memberDetails(member: Member, item: DeliveryCandidate | undefined): DeliveryMember {
  const excerpt = item?.verifiedExcerpt || null;
  const changed = !item || item.changed || (member.excerptDigest !== null && (!excerpt || sha256(excerpt) !== member.excerptDigest));
  const reason = item?.excerptReason ?? '没有核对过的原文';
  const blocker = !item ? '本次已无此项，请核对底账。'
    : item.decision === 'rejected' ? '此项已拒绝，请移出交付。'
    : item.decision === 'retained' ? '此处已保留，请移出交付。'
    : !excerpt ? item.judgement ? '缺少已核对的主依据。' : reason
    : changed ? '依据已变，请回到底账复核。' : item.blocker ?? null;
  const decision = item?.decision;
  return {
    id: member.id, memberIds: item?.memberIds ?? [], location: item?.location ?? '原位置待核',
    kind: item?.judgement ? 'judgment' : item?.exception ? 'exception' : item?.mechanical ? 'mechanical' : 'finding',
    decision: decision === 'accepted' ? '接受' : decision === 'retained' ? '本处保留' : decision === 'rejected' ? '拒绝' : '尚未决定',
    blocker, verifiedExcerpt: excerpt, excerptReason: excerpt ? null : reason,
    includeExcerpt: member.excerptDigest !== null, changed,
  };
}

export function projectPoints(content: DraftContent, items: DeliveryCandidate[]): DeliveryPoint[] {
  const byId = new Map(items.map(item => [item.id, item]));
  const members = new Map(content.members.map(member => [member.id, memberDetails(member, byId.get(member.id))]));
  return visible(content).map(({ point, ids }) => ({
    id: point.id, selected: point.selected, paragraphs: point.paragraphs, members: ids.map(id => members.get(id)!),
  }));
}

type Refresh = Extract<DeliveryChange, { kind: 'refresh' }>;

/** Calculate on a private copy. Inspection never commits a proposal or consumes a hand edit. */
export function compareDraft(content: DraftContent, items: DeliveryCandidate[], choices?: Refresh['choices'], locked: ReadonlySet<string> = new Set()) {
  const next = structuredClone(content);
  const byId = new Map(items.map(item => [item.id, item]));
  const comparison: DeliveryDraft['comparison'] = [];
  const decisions = new Map(choices?.map(choice => [JSON.stringify([choice.id, choice.field]), choice.use]));
  function compare(point: Point, proposed: DeliveryParagraph[], location: string, held: boolean) {
    point.paragraphs.forEach((p, index) => {
      const proposal = proposed[index]!.generated;
      // Agreed words stand as they are; the new suggestion is only kept beside them.
      if (held && p.handEdit === null && proposal !== p.generated) {
        p.handEdit = p.generated;
        p.generated = proposal;
        return;
      }
      if (p.handEdit !== null) {
        comparison.push({ ...p, id: point.id, location, proposal });
        if (choices) {
          const use = decisions.get(JSON.stringify([point.id, p.field]));
          requireStore(use === 'hand' || use === 'proposal', 'DELIVERY_CHOICE_REQUIRED', '请逐段决定保留手改或采用新建议。');
          if (use === 'proposal') p.handEdit = null;
        }
      }
      p.generated = proposal;
    });
  }
  const members = new Map(next.members.map(member => [member.id, member]));
  for (const member of next.members) {
    const item = byId.get(member.id);
    if (item) compare(member, fresh(item).paragraphs, item.location, locked.has(member.id));
    // A changed or missing quote must be explicitly selected again.
    if (member.excerptDigest && (!item?.verifiedExcerpt || sha256(item.verifiedExcerpt) !== member.excerptDigest)) {
      member.excerptDigest = null;
    }
  }
  for (const group of next.groups) {
    const originals = group.memberIds.map(id => members.get(id)!);
    compare(group, combined(originals), '合并的讨论点', group.memberIds.some(id => locked.has(id)));
  }
  requireStore(!choices || comparison.length === choices.length, 'DELIVERY_CHOICE_INVALID', '对照内容已变，请重新查看。');
  for (const item of items) if (!members.has(item.id)) next.members.push(fresh(item));
  return { next, comparison };
}

export function editDraft(content: DraftContent, items: DeliveryCandidate[], change: Exclude<DeliveryChange, Refresh | { kind: 'undo' }>) {
  const rows = visible(content);
  if (change.kind === 'merge') {
    const ids = new Set(change.ids);
    const chosen = rows.filter(row => ids.has(row.point.id) && row.ids.length === 1);
    requireStore(chosen.length >= 2 && chosen.length === change.ids.length, 'DELIVERY_MERGE_INVALID', '请至少选择两个尚未合并的条目。');
    const members = chosen.map(row => content.members[row.slot]!);
    content.groups.push({
      id: randomUUID(), selected: members.every(m => m.selected),
      memberIds: members.map(m => m.id), paragraphs: combined(members),
    });
    return;
  }
  if (change.kind === 'excerpt') {
    const member = content.members.find(m => m.id === change.memberId);
    const item = items.find(i => i.id === change.memberId);
    requireStore(member && typeof change.include === 'boolean', 'DELIVERY_MEMBER_INVALID', '请重新选择条目。');
    const info = memberDetails(member, item);
    requireStore(!change.include || (info.verifiedExcerpt && !info.blocker),
      'DELIVERY_EXCERPT_UNVERIFIED', info.blocker ?? info.excerptReason ?? '请先核对原文。');
    member.excerptDigest = change.include ? sha256(info.verifiedExcerpt!) : null;
    return;
  }
  const index = rows.findIndex(row => row.point.id === change.id);
  const row = rows[index];
  requireStore(row, 'DELIVERY_MEMBER_INVALID', '条目不存在或已合并，请重新打开草稿。');
  switch (change.kind) {
    case 'edit': {
      const paragraph = row.point.paragraphs.find(p => p.field === change.field);
      requireStore(paragraph && typeof change.text === 'string' && change.text.isWellFormed(),
        'DELIVERY_TEXT_INVALID', '这一段无法保存，请检查文字。');
      paragraph.handEdit = change.text;
      return;
    }
    case 'move': {
      const other = rows[index + change.direction];
      requireStore((change.direction === 1 || change.direction === -1) && other, 'DELIVERY_MOVE_INVALID', '不能再向这一侧移动。');
      const slots = content.members;
      [slots[row.slot], slots[other.slot]] = [slots[other.slot]!, slots[row.slot]!];
      return;
    }
    case 'split':
      requireStore(row.ids.length > 1, 'DELIVERY_SPLIT_INVALID', '该条目没有合并。');
      content.groups = content.groups.filter(group => group.id !== change.id);
      return;
    case 'select': {
      const blocked = change.selected && projectPoints(content, items)[index]!.members.find(m => m.blocker);
      requireStore(typeof change.selected === 'boolean' && !blocked, 'DELIVERY_MEMBER_BLOCKED',
        blocked ? blocked.blocker! : '请明确选择是否交付。');
      row.point.selected = change.selected;
      return;
    }
    default: requireStore(false, 'DELIVERY_CHANGE_INVALID', '无法识别这项整理操作。');
  }
}

const wordsOf = (point: Point) => point.paragraphs.map(p => p.handEdit ?? p.generated);

function pointOf(content: DraftContent, id: string) {
  const member = content.members.find(m => m.id === id);
  if (!member) return null;
  const group = content.groups.find(g => g.memberIds.includes(id));
  return {
    selected: (group ?? member).selected, excerpt: member.excerptDigest, origins: JSON.stringify(member.origins ?? []),
    words: JSON.stringify([wordsOf(member), group ? [group.id, [...group.memberIds].sort(), wordsOf(group)] : null]),
  };
}

/**
 * Points the Author Agreement Record protects keep their words, quotation and merge through every change, and are not put back into
 * the outgoing outline (Issue #1909). Taking one out, moving points and every change to another point stay possible.
 */
export function requireProtected(before: DraftContent, after: DraftContent, locked: ReadonlySet<string>, kind: DeliveryChange['kind']) {
  for (const id of locked) {
    const old = pointOf(before, id);
    const now = pointOf(after, id);
    // Undoing a whole takeover puts this round's own, unselected item back. The agreed words stay in the outline they came from.
    const returned = kind === 'undo' && (!now || (old !== null && old.origins !== now.origins && !now.selected));
    const kept = now !== null && (old === null ? !now.selected
      : old.words === now.words && (old.selected || !now.selected) && (old.excerpt === now.excerpt || (kind === 'refresh' && now.excerpt === null)));
    requireStore(returned || kept, 'DELIVERY_AGREEMENT_LOCKED', '这一项已有共识或约定保留，未更改。需要改动时，请先在协商记录中重开。');
  }
}
