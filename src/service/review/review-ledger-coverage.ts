import {
  REVIEW_LEDGER_CHAPTER_LABELS,
  REVIEW_LEDGER_READ_THROUGH,
  type ReviewLedgerChapter,
  type ReviewLedgerCheck,
  type ReviewLedgerContributor,
  type ReviewLedgerCoverageState,
  type ReviewLedgerInterval,
  type ReviewLedgerReading,
  type ReviewLedgerResume,
} from '../../shared/protocol/review-ledger.js';
import { deriveCoverageManifest, type CoverageManifestInput, type ManifestBlockInput } from '../analysis/coverage-manifest.js';

/**
 * What each required check really covered (Issue #1880; ADR 0113 §3), reconciled against every paragraph of the bound revision.
 * The functions are pure: the facts come from the records, and a paragraph no record answers for is named as unfinished.
 */

/** One Run's result over a stretch of paragraphs. */
export interface ScanPiece {
  readonly startPosition: number;
  readonly endPosition: number;
  readonly state: 'closed' | 'planned' | 'running' | 'unfinished';
  readonly reason: string | null;
  readonly code: string | null;
  readonly resume: ReviewLedgerResume | null;
  readonly unitOrdinal: number | null;
  readonly reused: boolean;
  readonly reusedFrom?: { readonly revisionId: string; readonly unitOrdinal: number };
}

/** Something a check still owes although every paragraph was read: its cross-chapter step or its external evidence. */
export interface ScanIssue {
  readonly state: 'running' | 'unfinished' | 'needs-verification';
  readonly code: string;
  readonly reason: string;
  readonly resume: ReviewLedgerResume | null;
}

export interface ScanContribution {
  readonly contributor: ReviewLedgerContributor;
  /** Results are joined only under the same rules: the same configuration and the same executor version. */
  readonly versionKey: string;
  readonly whole: boolean;
  readonly hasResult: boolean;
  readonly pieces: ReadonlyArray<ScanPiece>;
  readonly issue: ScanIssue | null;
  /** A choice the Run was started with that leaves something unchecked on purpose. */
  readonly note: string | null;
}

const PIECE_RANK: Record<ScanPiece['state'], number> = { closed: 5, running: 4, unfinished: 2, planned: 1 };
const rankOf = (piece: ScanPiece): number => piece.resume === 'reconcile-first' ? 3 : PIECE_RANK[piece.state];

type Cell = { readonly piece: ScanPiece; readonly from: ReviewLedgerContributor | null };

const UNCOVERED: ScanPiece = { startPosition: 0, endPosition: 0, state: 'unfinished', code: 'not-covered', reason: '没有任何结果覆盖这一段。',
  resume: 'supplement-run', unitOrdinal: null, reused: false };

function intervalsOf(blocks: ReadonlyArray<ManifestBlockInput>, cellAt: (position: number) => Cell, findings: ReadonlySet<number>): ReviewLedgerInterval[] {
  const intervals: ReviewLedgerInterval[] = [];
  for (let start = 0; start < blocks.length;) {
    const cell = cellAt(blocks[start]!.position);
    let end = start;
    while (end + 1 < blocks.length && cellAt(blocks[end + 1]!.position).piece === cell.piece) end += 1;
    const own = blocks.slice(start, end + 1);
    const { piece, from } = cell;
    const state: ReviewLedgerCoverageState = piece.state !== 'closed' ? piece.state
      : own.some((block) => findings.has(block.position)) ? 'done-with-findings' : 'done-no-findings';
    intervals.push({ startPosition: own[0]!.position, endPosition: own.at(-1)!.position, fromBlockId: own[0]!.blockId, toBlockId: own.at(-1)!.blockId,
      blocks: own.length, graphemes: own.reduce((total, block) => total + block.graphemes, 0), state, reason: piece.reason, code: piece.code, resume: piece.resume,
      source: from === null ? null : { reviewRunId: from.reviewRunId, resultSetRevisionId: from.resultSetRevisionId, unitOrdinal: piece.unitOrdinal, reused: piece.reused,
        ...(piece.reusedFrom === undefined ? {} : { reusedFrom: piece.reusedFrom }) } });
    start = end + 1;
  }
  return intervals;
}

function checkOf(
  identity: Pick<ReviewLedgerCheck, 'checkId' | 'label' | 'track' | 'required'>, intervals: ReadonlyArray<ReviewLedgerInterval>, issue: ScanIssue | null,
  findingCount: number, contributors: ReadonlyArray<ReviewLedgerContributor>, note: string | null,
): ReviewLedgerCheck {
  const open = intervals.filter((interval) => !interval.state.startsWith('done'));
  const finished = intervals.filter((interval) => interval.state.startsWith('done'));
  const state: ReviewLedgerCoverageState = open.some((interval) => interval.state === 'running') || issue?.state === 'running' ? 'running'
    : open.length > 0 ? open.length === intervals.length && open.every((interval) => interval.state === 'planned') ? 'planned' : 'unfinished'
      : issue !== null ? issue.state : findingCount > 0 ? 'done-with-findings' : 'done-no-findings';
  const total = (list: ReadonlyArray<ReviewLedgerInterval>, field: 'blocks' | 'graphemes'): number => list.reduce((sum, interval) => sum + interval[field], 0);
  const reason = [issue?.reason, open.length > 0 ? open[0]!.reason : null, note].filter((line) => line != null);
  return { ...identity, state, reason: reason.length === 0 ? null : [...new Set(reason)].join(''), findingCount, intervals, contributors,
    coverage: { blocks: total(intervals, 'blocks'), coveredBlocks: total(finished, 'blocks'), graphemes: total(intervals, 'graphemes'), coveredGraphemes: total(finished, 'graphemes') } };
}

export interface CheckReconciliation {
  readonly check: ReviewLedgerCheck;
  /** What the whole check still owes beyond its paragraphs, for the gap list. */
  readonly issue: ScanIssue | null;
}

/**
 * One scan over the whole revision. A partial Run fills only the gaps of a whole-manuscript Run made under the same rules; by
 * itself it never makes the check complete, however much it covers (ADR 0113 §1).
 */
export function reconcileScan(
  identity: Pick<ReviewLedgerCheck, 'checkId' | 'label' | 'required'>, blocks: ReadonlyArray<ManifestBlockInput>,
  contributions: ReadonlyArray<ScanContribution>, findings: ReadonlySet<number>, findingCount: number,
): CheckReconciliation {
  const named = { ...identity, track: 'scan' as const };
  if (contributions.length === 0) {
    const piece: ScanPiece = { ...UNCOVERED, code: 'check-not-run', reason: '这次审阅没有做这一项。' };
    return { check: checkOf(named, intervalsOf(blocks, () => ({ piece, from: null }), findings), null, findingCount, [], null), issue: null };
  }
  const groups = new Map<string, ScanContribution[]>();
  for (const contribution of [...contributions].sort((left, right) => left.contributor.runOrdinal - right.contributor.runOrdinal)) {
    groups.set(contribution.versionKey, [...groups.get(contribution.versionKey) ?? [], contribution]);
  }
  const read = [...groups.values()].map((members) => {
    const cells = new Map<number, Cell>();
    for (const { pieces, contributor } of members) {
      for (const piece of pieces) {
        const cell: Cell = { piece, from: contributor };
        for (let position = piece.startPosition; position <= piece.endPosition; position += 1) {
          const standing = cells.get(position);
          if (standing === undefined || rankOf(piece) >= rankOf(standing.piece)) cells.set(position, cell);
        }
      }
    }
    return { members, cells, whole: members.some((member) => member.whole), closed: [...cells.values()].filter((cell) => cell.piece.state === 'closed').length,
      latest: members.at(-1)!.contributor.runOrdinal };
  }).sort((left, right) => Number(right.whole) - Number(left.whole) || right.closed - left.closed || right.latest - left.latest)[0]!;
  const uncovered: Cell = { piece: UNCOVERED, from: null };
  const results = read.members.filter((member) => member.whole && member.hasResult);
  const issue: ScanIssue | null = !read.whole
    ? { state: 'unfinished', code: 'partial-scope-only', reason: '只有局部审阅的结果，不能算整稿完成。', resume: 'supplement-run' }
    : results.some((member) => member.issue === null) ? null : results.at(-1)?.issue ?? null;
  const check = checkOf(named, intervalsOf(blocks, (position) => read.cells.get(position) ?? uncovered, findings), issue, findingCount,
    read.members.map((member) => member.contributor), results.at(-1)?.note ?? null);
  return { check, issue };
}

/** A check with nothing to compare in this Book: it is not applicable, for the reason its own owner gives. */
export function notApplicableCheck(identity: Pick<ReviewLedgerCheck, 'checkId' | 'label'>, blocks: ReadonlyArray<ManifestBlockInput>, reason: string): ReviewLedgerCheck {
  const graphemes = blocks.reduce((total, block) => total + block.graphemes, 0);
  return { ...identity, track: 'scan', required: false, state: 'not-applicable', reason, findingCount: 0, contributors: [],
    intervals: [{ startPosition: 1, endPosition: blocks.length, fromBlockId: blocks[0]!.blockId, toBlockId: blocks.at(-1)!.blockId, blocks: blocks.length, graphemes,
      state: 'not-applicable', reason, code: null, resume: null, source: null }],
    coverage: { blocks: blocks.length, coveredBlocks: 0, graphemes, coveredGraphemes: 0 } };
}

const NO_READING = { state: 'stopped', detail: '这次审阅没有按章通读。', resume: 'supplement-run', blocks: [], obligations: [] } as const;

/**
 * 按章通读 of every section of the revision. A paragraph counts as read only under its exact digest in this revision, and a
 * chapter only when all of its paragraphs do: a synopsis, a search hit and a scan's window are all something else.
 */
export function reconcileReading(
  revision: Omit<CoverageManifestInput, 'blocks'>, blocks: ReadonlyArray<ManifestBlockInput>, reading: ReviewLedgerReading | null,
  summarized: ReadonlySet<string>, findings: ReadonlySet<number>, findingCount: number,
): CheckReconciliation & { readonly chapters: ReadonlyArray<ReviewLedgerChapter> } {
  const digests = new Map(blocks.map((block) => [block.blockId, block.digest] as const));
  const readText = new Set<string>(), readSummary = new Set(summarized);
  let mismatched = 0;
  const standing = reading ?? NO_READING;
  for (const block of standing.blocks) {
    if (digests.get(block.blockId) !== block.digest) mismatched += 1;
    else (block.basis === 'source-text' ? readText : readSummary).add(block.blockId);
  }
  const sections = new Map<number, { title: string | null; level: number | null; blocks: ManifestBlockInput[] }>();
  for (const unit of deriveCoverageManifest({ ...revision, blocks }).units) {
    const section = sections.get(unit.sectionOrdinal) ?? { title: unit.headingText, level: unit.headingLevel, blocks: [] };
    section.blocks.push(...blocks.slice(unit.startPosition - 1, unit.endPosition));
    sections.set(unit.sectionOrdinal, section);
  }
  const cells: Cell[] = [];
  const chapters = [...sections.values()].map((section): ReviewLedgerChapter => {
    // An empty paragraph holds nothing to read.
    const owed = section.blocks.filter((block) => block.graphemes > 0);
    const done = owed.filter((block) => readText.has(block.blockId)).length;
    const state: ReviewLedgerChapter['state'] = done === owed.length ? 'read' : done > 0 ? 'partly-read'
      : owed.some((block) => readSummary.has(block.blockId)) ? 'summary-only' : 'unread';
    const closed = state === 'read';
    const piece: ScanPiece = { startPosition: section.blocks[0]!.position, endPosition: section.blocks.at(-1)!.position,
      state: closed ? 'closed' : standing.state === 'running' ? 'running' : 'unfinished', code: closed ? null : `chapter-${state}`,
      reason: closed ? null : `${REVIEW_LEDGER_CHAPTER_LABELS[state]}。${standing.detail}`, resume: closed ? null : standing.state === 'running' ? 'wait' : standing.resume,
      unitOrdinal: null, reused: false };
    for (const block of section.blocks) cells[block.position] = { piece, from: null };
    return { chapterBlockId: section.blocks[0]!.blockId, title: section.title, level: section.level, startPosition: piece.startPosition, endPosition: piece.endPosition,
      state, stateLabel: REVIEW_LEDGER_CHAPTER_LABELS[state], blocks: owed.length, readBlocks: done };
  });
  const unsettled = standing.obligations.filter((obligation) => !obligation.settled);
  const issue: ScanIssue | null = unsettled.length > 0
    ? { state: standing.state === 'running' ? 'running' : 'unfinished', code: 'reading-obligation-open', resume: standing.resume,
      reason: `通读还有未完成的事项：${unsettled.map(({ label, reason }) => `「${label.replace(/。$/u, '')}」${reason === null ? '' : `（${reason.replace(/。$/u, '')}）`}`).join('；')}。` }
    : mismatched > 0 && chapters.some((chapter) => chapter.state !== 'read')
      ? { state: 'unfinished', code: 'reading-other-text', resume: 'new-review', reason: `有 ${mismatched} 个段落的通读记录不是这一稿的文字，没有计入。` } : null;
  return { chapters, issue, check: checkOf({ ...REVIEW_LEDGER_READ_THROUGH, track: 'read-through', required: true },
    intervalsOf(blocks, (position) => cells[position]!, findings), issue, findingCount, [], null) };
}

/** What moved between the bound revision and the manuscript now, by paragraph identity: the changed ones, and those beside a change. */
export function manuscriptDrift(
  revision: ReadonlyArray<Pick<ManifestBlockInput, 'blockId' | 'digest'>>, working: ReadonlyArray<Pick<ManifestBlockInput, 'blockId' | 'digest'>>,
): { readonly changed: ReadonlySet<string>; readonly beside: ReadonlySet<string>; readonly changes: number } {
  const now = new Map(working.map((block, index) => [block.blockId, index] as const));
  const before = new Set(revision.map((block) => block.blockId));
  const changed = new Set(revision.filter((block) => working[now.get(block.blockId) ?? -1]?.digest !== block.digest).map((block) => block.blockId));
  const beside = new Set<string>();
  revision.forEach((block, index) => {
    if (changed.has(block.blockId)) return;
    const place = now.get(block.blockId)!;
    for (const [was, is] of [[revision[index - 1], working[place - 1]], [revision[index + 1], working[place + 1]]] as const) {
      if (was?.blockId !== is?.blockId || (was !== undefined && changed.has(was.blockId))) beside.add(block.blockId);
    }
  });
  return { changed, beside, changes: changed.size + working.filter((block) => !before.has(block.blockId)).length + (changed.size === 0 && beside.size > 0 ? 1 : 0) };
}
