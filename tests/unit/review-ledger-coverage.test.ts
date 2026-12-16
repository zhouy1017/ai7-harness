import { describe, expect, it } from 'vitest';
import type { ManifestBlockInput } from '../../src/service/analysis/coverage-manifest.js';
import { manuscriptDrift, reconcileReading, reconcileScan, type ScanContribution, type ScanPiece } from '../../src/service/review/review-ledger-coverage.js';
import type { ReviewLedgerMemberProjection, ReviewLedgerReading } from '../../src/shared/protocol/review-ledger.js';
import { reviewLedgerHighlights } from '../../src/shared/review-ledger-highlights.js';

const digest = (seed: number): string => seed.toString(16).padStart(64, '0');
const block = (position: number, kind: ManifestBlockInput['kind'] = 'paragraph'): ManifestBlockInput => ({ blockId: `blk_${position.toString(16).padStart(24, '0')}`, position, kind,
  level: kind === 'heading' ? 1 : null, text: '合成', digest: digest(position), graphemes: 2 });
/** Two chapters of three paragraphs each. */
const blocks = [1, 2, 3, 4, 5, 6].map((position) => block(position, position === 1 || position === 4 ? 'heading' : 'paragraph'));
const piece = (startPosition: number, endPosition: number, state: ScanPiece['state'] = 'closed', extra: Partial<ScanPiece> = {}): ScanPiece =>
  ({ startPosition, endPosition, state, reason: state === 'closed' ? null : '缺口', code: null, resume: state === 'closed' ? null : 'supplement-run', unitOrdinal: 1, reused: false, ...extra });
const run = (ordinal: number, pieces: ScanPiece[], extra: Partial<ScanContribution> = {}): ScanContribution => ({ whole: true, hasResult: true, versionKey: 'v1', issue: null, note: null, pieces,
  contributor: { reviewRunId: `run-${ordinal}`, runOrdinal: ordinal, scopeKind: 'whole', categoryId: 'c', runRecordId: null, resultSetRevisionId: null, contractVersion: null, configurationDigest: '', procedure: null }, ...extra });
const scan = (contributions: ScanContribution[], findings: number[] = []) => reconcileScan({ checkId: 'c', label: '检查', required: true }, blocks, contributions, new Set(findings), findings.length).check;

describe('a check against every paragraph (#1880)', () => {
  it('tells finished, finding, missing, unknown and 待核 apart', () => {
    expect([scan([run(1, [piece(1, 6)])]).state, scan([run(1, [piece(1, 6)])], [2]).state]).toEqual(['done-no-findings', 'done-with-findings']);
    const missing = scan([run(1, [piece(1, 2), piece(4, 6)])]);
    expect([missing.state, missing.intervals.map((entry) => [entry.startPosition, entry.endPosition, entry.state, entry.code])])
      .toEqual(['unfinished', [[1, 2, 'done-no-findings', null], [3, 3, 'unfinished', 'not-covered'], [4, 6, 'done-no-findings', null]]]);
    expect(missing.coverage).toEqual({ blocks: 6, coveredBlocks: 5, graphemes: 12, coveredGraphemes: 10 });
    expect(scan([run(1, [piece(1, 3), piece(4, 6, 'unfinished', { resume: 'reconcile-first' })]), run(2, [piece(4, 6, 'unfinished')], { whole: false })]).intervals[1]!.resume).toBe('reconcile-first');
    const open = { state: 'needs-verification', code: 'evidence-insufficient', reason: '证据不足', resume: null } as const;
    expect(scan([run(1, [piece(1, 6)], { issue: open })])).toMatchObject({ state: 'needs-verification', reason: '证据不足' });
    expect([scan([]).state, scan([run(1, [piece(1, 6, 'planned')])]).state, scan([run(1, [piece(1, 3), piece(4, 6, 'running')])]).state]).toEqual(['unfinished', 'planned', 'running']);
  });

  it('joins a partial review only to a whole one made under the same rules', () => {
    const whole = run(1, [piece(1, 3), piece(4, 6, 'unfinished')]), rest = run(2, [piece(4, 6)], { whole: false });
    expect(scan([whole, rest]).state).toBe('done-no-findings');
    expect(scan([whole, { ...rest, versionKey: 'v2' }]).state).toBe('unfinished');
    expect(scan([run(1, [piece(1, 3)], { whole: false }), run(2, [piece(4, 6)], { whole: false })])).toMatchObject({ state: 'unfinished', reason: '只有局部审阅的结果，不能算整稿完成。' });
  });

  it('counts a chapter as read only when every paragraph of it was read as text', () => {
    const revision = { bookId: '11111111-1111-4111-8111-111111111111', manuscriptId: '22222222-2222-4222-8222-222222222222', branchId: '33333333-3333-4333-8333-333333333333',
      revisionId: '44444444-4444-4444-8444-444444444444', revisionLabel: 'r1', revisionDigest: digest(9) };
    const reading = (read: ReadonlyArray<[number, 'source-text' | 'summary-only']>): ReviewLedgerReading => ({ reviewRunId: 'r', manuscriptRevisionId: 'm', state: 'stopped', detail: '已停止。', resume: 'continue-run', obligations: [], judgments: [],
      blocks: read.map(([position, basis]) => ({ blockId: blocks[position - 1]!.blockId, digest: digest(position), basis })) });
    const states = (value: ReviewLedgerReading | null, summarized: ReadonlySet<string> = new Set()) => {
      const { check, chapters } = reconcileReading(revision, blocks, value, summarized, new Set(), 0);
      return [check.state, chapters.map((chapter) => chapter.state)];
    };
    expect(states(reading([1, 2, 3, 4, 5].map((position) => [position, 'source-text'])))).toEqual(['unfinished', ['read', 'partly-read']]);
    expect(states(reading([[1, 'source-text'], [2, 'source-text'], [3, 'source-text'], [4, 'summary-only'], [5, 'summary-only'], [6, 'summary-only']]))).toEqual(['unfinished', ['read', 'summary-only']]);
    expect(states(reading([1, 2, 3, 4, 5, 6].map((position) => [position, 'source-text'])))).toEqual(['done-no-findings', ['read', 'read']]);
    expect(states(null, new Set([blocks[0]!.blockId]))).toEqual(['unfinished', ['summary-only', 'unread']]);
  });
});

it('finds what an edit, a new paragraph, a deletion and a move reach', () => {
  const drift = (working: ReadonlyArray<Pick<ManifestBlockInput, 'blockId' | 'digest'>>) => {
    const { changed, beside, changes } = manuscriptDrift(blocks, working), at = (ids: ReadonlySet<string>) => blocks.filter((entry) => ids.has(entry.blockId)).map((entry) => entry.position);
    return [at(changed), at(beside), changes > 0];
  };
  expect(drift(blocks)).toEqual([[], [], false]);
  expect(drift(blocks.map((entry) => entry.position === 3 ? { ...entry, digest: digest(99) } : entry))).toEqual([[3], [2, 4], true]);
  expect(drift([...blocks.slice(0, 2), block(50), ...blocks.slice(2)])).toEqual([[], [2, 3], true]);
  expect(drift(blocks.filter((entry) => entry.position !== 3))).toEqual([[3], [2, 4], true]);
  expect(drift([blocks[1]!, blocks[0]!, ...blocks.slice(2)])).toEqual([[], [1, 2, 3], true]);
});

it('shows at most twelve and never pads, and counts everything it leaves out', () => {
  const member = (id: number, severity: 'must' | 'note', choice?: 'reject'): ReviewLedgerMemberProjection => ({ memberId: `m${id}`, severity, anchor: { position: id }, decision: choice === undefined ? null : { choice } }) as unknown as ReviewLedgerMemberProjection;
  const many = Array.from({ length: 20 }, (_, index) => member(index, 'must'));
  expect(reviewLedgerHighlights({ members: many, judgments: [] }, 50)).toMatchObject({ remaining: 8, items: { length: 12 } });
  expect(reviewLedgerHighlights({ members: [member(1, 'note'), member(2, 'must', 'reject')], judgments: [] })).toEqual({ items: [], remaining: 2 });
});
