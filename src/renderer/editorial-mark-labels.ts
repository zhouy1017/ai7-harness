import type {
  EditorialMarkAnchorProjection,
  EditorialMarkCardProjection,
  EditorialMarkKind,
  PersonalHighlightColor,
  ProposalItemDisposition,
} from '../shared/protocol.js';
import { localDayTimeLabel } from '../shared/report-wording.js';
import { SELECTION_SPAN_NOTE } from '../shared/selection-span.js';
import { technicalWords } from './technical-layer.js';
import { modelEffortWords } from './model-effort-labels.js';
import { plainRecordWords, REVIEW_UNCHECKED_DISCLOSURE, REVIEW_GUESSED_ANCHOR_NOTE_PREFIX, REVIEW_PUNCTUATION_ALIGNED_NOTE, reviewFindingHasGuessedAnchor } from '../shared/review-basis.js';

/** The 批注栏's words for working through what is pending (Issue #1523). */
export const COMMENTS_TRIAGE_WORDS = {
  previous: '上一条待处理',
  next: '下一条待处理',
  bookPendingTitle: '全书待处理的修改建议、批注和备注',
  statusInView: '状态 · 本页',
  categoryInView: '分类 · 本页',
  quickAccept: '接受',
  quickReject: '拒绝',
  readingPlaces: '正在读取全书待处理的位置，请稍后再试。',
  searchFailed: '没能读取其他位置的待处理批注；没有移动。',
  pageEnd: '本页没有待处理的了；点「下一条待处理」到后面继续。',
} as const;

/**
 * A window that holds more marks than the 批注栏 has loaded says so in the words a 审阅 list read in part uses (Issue #1604):
 * 「已显示 N / M 条。」 with 显示更多, which reads the next page of them.
 */
export const marksShownLine = (shown: number, total: number): string => `已显示 ${shown} · 本段共 ${total} 条`;
export const marksShownFullLine = (shown: number, total: number): string => `已显示 ${shown} 条 · 这一段共 ${total} 条`;
export const MARKS_MORE = '显示更多';
export const MARKS_MORE_NAME = '显示更多批注';
export const MARKS_PAGE_FAILED = '没能读取更多批注；已显示的保持原样，可以再试。';

/** The header's count: the Book's pending marks, `2000+` once the list stops there. */
export function bookPendingLabel(count: number, truncated: boolean): string {
  return `全书待处理 ${count}${truncated ? '+' : ''}`;
}

/** 上一条 / 下一条待处理 found nothing further in that direction; nothing moved. */
export function noFurtherPendingLine(direction: 'next' | 'previous', filtered: boolean): string {
  return `${filtered ? '按当前筛选，' : ''}${direction === 'next' ? '后面' : '前面'}没有待处理的了。`;
}

/** The search beyond the page stopped after this many places without a match; nothing moved. */
export function pendingSearchStoppedLine(direction: 'next' | 'previous', places: number): string {
  return `按当前筛选，${direction === 'next' ? '后面' : '前面'}最近的 ${places} 处待处理的位置都不匹配；没有移动。`;
}

/** The frozen source mark is ordinary editorial information, independent of its task/category. */
export function markSourceMark(source: EditorialMarkCardProjection['source'], technical = false): string {
  if (source.kind === 'editor') return source.editorName?.trim() || '你';
  if (source.kind === 'imported-author') return source.label ?? '作者';
  return (technical ? source.modelTechnicalLabel ?? source.modelLabel : source.modelLabel === null || source.modelLabel === undefined ? undefined : modelEffortWords(source.modelLabel, false)) ?? 'AI7';
}

export function markIsHandled(mark: { status: string; disposition?: string | null; conflict?: EditorialMarkCardProjection['conflict'] | EditorialMarkAnchorProjection['conflict'] }): boolean {
  const conflict = mark.conflict;
  if (conflict === 'unresolved' || conflict === 'deferred' || (typeof conflict === 'object' && conflict !== null && (conflict.state === 'unresolved' || conflict.state === 'deferred'))) return false;
  return mark.status === 'applied' || mark.status === 'resolved' || mark.disposition === 'rejected';
}

/**
 * The H01 annotation a review that used 本社词表 leaves (`houseAnnotationDetail`) is recorded with its mark and covered by the
 * list's digest, so its words change only where they are shown (Issue #1531): ordinary mode reads the one name 本社词表, and
 * neither the version label nor the identities; the developer layer reads the record as it is. No day: the record names the
 * list's version, not its day, and the mark's day is not the list's — the 批注栏, the 审阅 page and 待办汇总 say the same.
 */
const HOUSE_ANNOTATION = /^本社敏感词表 第\d+版 · H01\/v1\n(词条：[^\n]*\n词条说明：[\s\S]*?\n命中本社词条，请编辑判断。)\n词条 \S+ · 词表 \S+ · 版本 \S+ · 摘要 [0-9a-f]{64}$/u;
export function houseAnnotationWords(note: string): string {
  const found = HOUSE_ANNOTATION.exec(note);
  if (found === null) return technicalWords(note, plainRecordWords(note));
  return technicalWords(note, `本社词表\n${found[1]}`);
}

/** Display only: stored notes, bodies and exports retain their original bytes. */
export function markDisplayNote(note: string): { text: string; unchecked: boolean; guessedAnchor: boolean } {
  let text = houseAnnotationWords(note);
  const unchecked = text.startsWith(REVIEW_UNCHECKED_DISCLOSURE);
  const guessedAnchor = reviewFindingHasGuessedAnchor(text);
  while (text.startsWith(REVIEW_UNCHECKED_DISCLOSURE)) text = text.slice(REVIEW_UNCHECKED_DISCLOSURE.length);
  if (guessedAnchor) {
    text = text.slice(REVIEW_GUESSED_ANCHOR_NOTE_PREFIX.length);
    if (text.startsWith(REVIEW_PUNCTUATION_ALIGNED_NOTE)) text = text.slice(REVIEW_PUNCTUATION_ALIGNED_NOTE.length);
  }
  return { text: text.trimStart(), unchecked, guessedAnchor };
}

/**
 * The editorial wording of the Mark surface (Issue #407): kind names, who a mark comes from
 * (V2-UX-MARK-002), what state it is in, and why a menu entry is unavailable. Pure, so the wording
 * is proven without a renderer.
 */
export const MARK_KIND_LABELS: Readonly<Record<EditorialMarkKind, string>> = {
  'change-suggestion': '修改建议',
  annotation: '批注',
  'editor-note': '备注',
  'personal-highlight': '高亮',
};

/** The three personal colors carry no meaning of their own (V2-UX-MARK-001); the names only tell them apart. */
export const HIGHLIGHT_COLOR_LABELS: Readonly<Record<PersonalHighlightColor, string>> = { 1: '黄', 2: '橙', 3: '绿' };

/** The optional reason chips of V2-UX-PDEC-009; none is ever preselected, and `其他 / 自行输入` stands beside them. */
export const DECISION_REASON_CHIPS: Readonly<Record<ProposalItemDisposition, ReadonlyArray<string>>> = {
  deferred: ['证据不足', '方向不合适'],
  accepted: ['语言更准确', '保持作者风格'],
  rejected: ['证据不足', '方向不合适', '保持作者风格'],
  'accepted-with-edit': ['语言更准确', '保持作者风格'],
};

/**
 * The Contextual Feedback Prompt of a Proposal Decision (Issue #61, S26a; FDBK-001 to FDBK-007, PDEC-009, MARK-005): one
 * compact row under `你的处理`, asked once, right after the decision. It asks only why — the decision already says what —
 * and `不说明` ends it, recording only that no reason was given. Afterwards the card offers the reason of the editor's own
 * accord: `补充原因…`, or `改原因…` once one stands.
 */
export const DECISION_REASON_PROMPTS: Readonly<Record<ProposalItemDisposition, string>> = {
  deferred: '为什么暂不决定？ · 可选',
  accepted: '为什么接受？ · 可选',
  rejected: '为什么拒绝？ · 可选',
  'accepted-with-edit': '为什么这样改？ · 可选',
};
export const DECISION_REASON_OWN = '其他 / 自行输入';
export const DECISION_REASON_DISMISS = '不说明';
export const DECISION_REASON_ADD = '补充原因…';
export const DECISION_REASON_REVISE = '改原因…';
export const DECISION_REASON_CANCEL = '取消';
export const DECISION_REASON_STATUS = {
  recorded: '已记下你的原因。',
  revised: '已改好原因；原来的原因仍留在记录里。',
  dismissed: '已记下：这次不说明原因。',
  failed: '原因未能记录。',
} as const;

/** The reason as the card reads it; a reason changed after it was given says when. */
export function decisionReasonLine(reason: string, revisedAt: string | null, instant: (iso: string) => string): string {
  return revisedAt === null ? `你的原因：${reason}` : `你的原因：${reason}（${instant(revisedAt)} 改过）`;
}

/**
 * ADR 0085 §2 beside an available 接受并应用: the paragraph changed elsewhere after the suggestion was made,
 * and its own words did not. A label only — it records and decides nothing.
 */
export const SAFE_MERGE_LINE = '本段后来改过别处，没有碰到这条建议的原文';

/** The entry into 稿件冲突 beside every action a conflict blocks (Issue #57). */
export const RESOLVE_CONFLICT_LABEL = '解决冲突…';

/** A reversal conflict resolved by a new version: the Correction Proposal waits on the manuscript. */
export const REVERSAL_CORRECTION_LINE = '已为这处冲突生成更正建议；它在稿件上等你处理，尚未应用。';

export function markSourceLine(card: Pick<EditorialMarkCardProjection, 'source' | 'convertedFrom'> & Partial<Pick<EditorialMarkCardProjection, 'resolvedFrom'>>, technical = false): string {
  const { source } = card;
  const who = source.kind === 'editor'
    ? source.editorName?.trim() || '你'
    : source.kind === 'imported-author'
      ? `${source.label ?? '作者'}（导入文件的作者）`
      : `${markSourceMark(source, technical)} · ${source.origin === 'analysis' ? source.label ?? '分析' : `${source.origin === 'review-category' ? '审阅' : '任务'}「${source.label ?? ''}」`}`;
  // A version saved from a conflict is no conversion: it says what it came from (Issue #57).
  if (card.resolvedFrom) return `${who} · ${card.resolvedFrom.conflictKind === 'reversal' ? '由撤销冲突生成的更正建议' : '由冲突解决生成的新版本'}`;
  if (card.convertedFrom === null) return who;
  const from = MARK_KIND_LABELS[card.convertedFrom.kind];
  return `${who} · 由${card.convertedFrom.sourceKind === 'ai7' ? ' AI7 的' : ''}${from}转来`;
}

export function markStateLabel(
  card: Pick<EditorialMarkCardProjection, 'kind' | 'status' | 'anchorState' | 'suggestion'> & Partial<Pick<EditorialMarkCardProjection, 'conflict'>>,
): string {
  const drifted = card.anchorState === 'exact' ? '' : ' · 原文已变';
  // 暂不处理 is a record of the conflict, not a decision: the state still says what the suggestion is (ADR 0085 §3).
  const deferred = card.conflict?.state === 'deferred' && card.conflict.deferredAt !== null ? ` · 暂不处理 · ${markTimeLabel(card.conflict.deferredAt)}` : '';
  const keptCurrent = card.conflict?.state === 'resolved' && card.conflict.outcome === 'keep-current';
  if (card.kind === 'change-suggestion') {
    // 已接受 (formerly 已应用, Issue #1531) is the state of a verified Effect Receipt, never of a decision alone (V2-UX-EAPP-011).
    if (card.status === 'applied') {
      if (keptCurrent) return '已保留当前稿件';
      return card.anchorState === 'exact' ? '已接受' : `已接受 · 之后又改过${deferred}`;
    }
    const disposition = card.suggestion?.decision?.disposition;
    if (disposition === 'rejected') return keptCurrent ? '已拒绝 · 保留当前稿件' : `已拒绝${drifted}`;
    // Accepted and not yet written, with or without the editor's edit: the one word of the three finding lists (review N9).
    if (disposition === 'accepted-with-edit' || disposition === 'accepted') return `已接受 · 尚未写入稿件${drifted}${deferred}`;
    return `待处理${drifted}${deferred}`;
  }
  if (card.kind === 'annotation') return `${card.status === 'resolved' ? '已处理' : '待处理'}${drifted}`;
  return `仅自己可见${drifted}`;
}

/**
 * 原文已变 on a Mark Card: the text the mark was made on — or, for a suggestion pinned on no text, the words
 * its Apply deleted there, or the words it would insert there (Issue #411).
 */
export function markDriftNote(card: Pick<EditorialMarkCardProjection, 'pinnedText' | 'suggestion'>): string {
  if (card.pinnedText.length === 0 && card.suggestion !== null) {
    if (card.suggestion.changeType === 'insert') {
      return `原文已变：这里原本建议插入「${card.suggestion.proposedText}」，插入处后来又改过，标记仍留在原处。`;
    }
    return `原文已变：这里删去了「${card.suggestion.currentText}」，删去处后来又改过，标记仍留在原处。`;
  }
  return `原文已变：标记时的文字是「${card.pinnedText}」，这段文字后来改过，标记仍留在原处。`;
}

/**
 * What 准备撤销本次应用 says it will write, before the button that writes it (V2-UX-EREC-010): the applied
 * text changed back to the original; where the Apply deleted the words, the words written in again; and
 * where it inserted words at a point (Issue #411), those words taken out again.
 */
export function reverseApplyNote(appliedText: string, originalText: string): string {
  const write = appliedText.length === 0
    ? `会在原处重新写入「${originalText}」`
    : originalText.length === 0
      ? `会删去在此插入的「${appliedText}」`
      : `会把「${appliedText}」换回「${originalText}」`;
  return `${write}，并记为一次新的应用；原来的应用记录保留，不会被改写。`;
}

/** What a 修改建议 that inserts proposes (Issue #411, D7): its words, written at the point it stands on. */
export function insertionLine(text: string): string {
  return `在此插入「${text}」`;
}

/** Why an insertion offers no 转为批注: a 批注 needs text to stand on, and an insertion stands at a point. */
export const INSERTION_CONVERT_REASON = '插入建议没有原文可以批注，不能转为批注。';

/**
 * The name of the point drawn where a mark stands on no text: the words an applied deletion took away, the
 * words a pending insertion would write there (Issue #411), or — for a mark whose own words an edit removed
 * — which kind of mark waits there.
 */
export function markPointLabel(
  mark: Pick<EditorialMarkAnchorProjection, 'kind' | 'deletedText'> & Partial<Pick<EditorialMarkAnchorProjection, 'insertedText'>>,
  drifted: boolean,
): string {
  const what = mark.insertedText !== null && mark.insertedText !== undefined
    ? `待插入「${mark.insertedText}」`
    : mark.deletedText === null ? MARK_KIND_LABELS[mark.kind] : `已删去「${mark.deletedText}」`;
  return drifted ? `${what} · 原文已变` : what;
}

/** Which point a mark draws where it stands on no text: a pending insertion, an applied deletion, or another. */
export function markPointKind(mark: Pick<EditorialMarkAnchorProjection, 'deletedText' | 'insertedText'>): 'insertion' | 'deletion' | 'mark' {
  return mark.insertedText !== null ? 'insertion' : mark.deletedText !== null ? 'deletion' : 'mark';
}

export function markTimeLabel(iso: string): string {
  const time = new Date(iso);
  if (Number.isNaN(time.getTime())) return '';
  // The one day-and-time form of ordinary mode (Issue #1531, review S7).
  return localDayTimeLabel(iso);
}

/** Why the 编辑标记 entries cannot act on what is selected. */
export function selectionMenuReason(kind: 'none' | 'span' | 'across-note' | 'unsettled'): string {
  if (kind === 'none') return '先选中一段文字，再添加标记。';
  if (kind === 'span') return '标记需要落在同一段落内；请只选一个段落里的文字。';
  if (kind === 'across-note') return SELECTION_SPAN_NOTE;
  return technicalWords('这段文字还有未写入修订日志的改动，请稍候再试。', '这段文字尚未保存，请稍后再试。');
}
