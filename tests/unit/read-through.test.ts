import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../../src/service/analysis/canonical.js';
import { deriveCoverageManifest, unitContentKeys, type ManifestBlockInput } from '../../src/service/analysis/coverage-manifest.js';
import type { CrossUnitOutcome } from '../../src/service/analysis/reducers.js';
import { RequestReservations, requestTokenBound } from '../../src/service/analysis/request-reservations.js';
import { embeddedCatalogue } from '../../src/service/editorial-content/catalogue.js';
import { compositeMembers } from '../../src/service/procedures/composite.js';
import { comprehensiveReviewProcedureDefinition, fullReviewProcedureDefinition } from '../../src/service/procedures/preinstalled.js';
import { resolveProcedureStage } from '../../src/service/procedures/stage-types.js';
import { DynamicStage } from '../../src/service/provider/dynamic-stage.js';
import { READ_THROUGH_ENTRY, reviewCategoryContractInput } from '../../src/service/review/category-configuration.js';
import { manuscriptReadiness } from '../../src/service/review/comprehensive-review.js';
import type { ReadThroughContent } from '../../src/service/review/read-through-content.js';
import { READ_THROUGH_STAGE_LIMITS, READ_THROUGH_WINDOW_GRAPHEMES, parseReadThroughCheck, parseReadThroughWindow, pinnedSource, readThroughCheckInput, readingState, readingTimeline } from '../../src/service/review/read-through-contract.js';
import { resolveReadThroughJudgments } from '../../src/service/review/read-through-judgments.js';
import { reviewCategoryKindDefinition } from '../../src/service/review/review-category-kind.js';
import { TYPOS_AND_USAGE } from '../support/review-categories.js';

const id = (position: number): string => `blk_${String(position).padStart(24, '0')}`;
const block = (position: number, text: string, kind: ManifestBlockInput['kind'] = 'paragraph'): ManifestBlockInput =>
  ({ blockId: id(position), position, kind, level: kind === 'heading' ? 1 : null, text, digest: createHash('sha256').update(`${kind}/${text}`).digest('hex'), graphemes: [...text].length });

describe('the bounded dynamic stage', () => {
  const limits = { ...READ_THROUGH_STAGE_LIMITS, maxCalls: 4, maxReadBackGraphemes: 12, maxCallsWithoutNewEvidence: 2 };
  const scope = { manuscript: new Set([id(1), id(2), id(3)]), authorized: new Set([id(1), id(2)]) };
  const read = (stage: DynamicStage, position: number, text = '原文五个字', key = `read-${position}`) => {
    const call = { tool: 'read_blocks', blockId: id(position), radius: 0 };
    return stage.admit(call, key) ?? stage.observe(call, [{ blockId: id(position), text }]);
  };
  const search = (stage: DynamicStage, positions: number[], key: string) => {
    const call = { tool: 'search_manuscript', query: key };
    return stage.admit(call, key) ?? stage.observe(call, positions.map((position) => ({ blockId: id(position), text: '一段很长很长的稿件原文'.repeat(12) })));
  };

  it('shows a search hit as a lead and records only what was read back', () => {
    const stage = new DynamicStage(limits, scope);
    const hits = (search(stage, [1], 'a') as { value: Array<{ lead: string }> }).value;
    expect([...hits[0]!.lead]).toHaveLength(limits.leadGraphemes + 1);
    expect(stage.readBack()).toMatchObject({ blocks: [], graphemes: 0, stop: null });
    read(stage, 1);
    expect(stage.readBack()).toMatchObject({ blocks: [{ blockId: id(1), digest: sha256Hex('原文五个字') }], graphemes: 5 });
  });

  it.each([
    ['the same call again', 'repeated-call', (stage: DynamicStage) => { read(stage, 1); read(stage, 1); }],
    ['nothing new twice', 'no-new-evidence', (stage: DynamicStage) => { search(stage, [], 'a'); search(stage, [], 'b'); }],
    ['too much text', 'read-back-limit', (stage: DynamicStage) => { read(stage, 1); read(stage, 2, '这是一段超过剩余额度的原文'); }],
    ['too many calls', 'call-limit', (stage: DynamicStage) => { read(stage, 1); search(stage, [1, 2], 'a'); search(stage, [3], 'b'); read(stage, 2); search(stage, [1], 'c'); }],
    ['a paragraph outside the authorized scope', 'authority-missing', (stage: DynamicStage) => { read(stage, 3); }],
  ] as const)('stops on %s and names it', (_name, reason, act) => {
    const stage = new DynamicStage(limits, scope);
    act(stage);
    expect(stage.readBack().stop?.reason).toBe(reason);
    expect(read(stage, 2, '原文', 'later')).toContain('已停止');
    expect(stage.overrun).toBe(false);
    read(stage, 2, '原文', 'x'); read(stage, 2, '原文', 'y');
    expect(stage.overrun).toBe(true);
  });

  it('refuses another manuscript\'s paragraph without calling it a missing authority', () => {
    const stage = new DynamicStage(limits, scope);
    expect(stage.admit({ tool: 'read_blocks', blockId: id(99), radius: 0 }, 'foreign')).toContain('这份稿件里没有这个段落');
    expect(stage.admit({ tool: 'baseline_facts', query: '省城' }, 'other')).toContain('只允许检索稿件和回读原文');
    expect(stage.readBack()).toMatchObject({ stop: null, blocks: [], outsideBlockIds: [] });
  });
});

describe('reserve before send', () => {
  it('holds an unknown request for good, replaces a known one once, and refuses a bound that does not fit', () => {
    const reservations = new RequestReservations(), limit = (settled: number) => [{ limit: 100, settled }];
    expect(reservations.reserve(60, limit(0))).toBe(true);
    reservations.settle();
    expect(reservations.reserve(60, limit(40))).toBe(true);
    reservations.keepUnknown(); reservations.keepUnknown();
    expect(reservations.unknown).toBe(60);
    expect(reservations.reserve(1, limit(40))).toBe(false);
    expect(reservations.exhausted).toBe(true);
  });
  it('bounds a request by its bytes, which no tokenizer can exceed', () => {
    expect(requestTokenBound({ messages: [{ text: '汉字' }] }, 10)).toBeGreaterThanOrEqual(10 + Buffer.byteLength('汉字'));
  });
});

it('reads by chapter, splits a long one, and inherits nothing from another window size', () => {
  const blocks = [block(1, '第一章', 'heading'), block(2, '甲'.repeat(5_000)), block(3, '乙'.repeat(5_000)), block(4, '第二章', 'heading'), block(5, '丙')];
  const shared = { bookId: randomUUID(), manuscriptId: randomUUID(), branchId: randomUUID(), revisionId: randomUUID(), revisionLabel: 'r1', revisionDigest: 'a'.repeat(64), blocks };
  const windows = deriveCoverageManifest({ ...shared, windowGraphemes: READ_THROUGH_WINDOW_GRAPHEMES });
  expect(windows.units.map((unit) => [unit.startPosition, unit.endPosition])).toEqual([[1, 2], [3, 3], [4, 5]]);
  const smaller = deriveCoverageManifest({ ...shared, windowGraphemes: 4_000 });
  expect(smaller.digest).not.toBe(windows.digest);
  expect(unitContentKeys(smaller)).not.toContain(unitContentKeys(windows)[0]);
});

// ---- judgements under the pinned K03 and K04 -----------------------------------------------------------

const TEXTS = ['第一章', '他没有告诉任何人，信藏在井里。', '第二章', '阿青径直走到井边，取出了信。', '第三章', '原来那天夜里阿青就躲在窗下。', '光绪二十六年，京城通了电车。'];
const blocks = new Map(TEXTS.map((text, index) => [id(index + 1), block(index + 1, text, text.startsWith('第') ? 'heading' : 'paragraph')] as const));
const manifest = deriveCoverageManifest({ bookId: randomUUID(), manuscriptId: randomUUID(), branchId: randomUUID(), revisionId: randomUUID(), revisionLabel: 'r1', revisionDigest: 'a'.repeat(64), blocks: [...blocks.values()] });
const CONTENT: ReadThroughContent = { methods: [], gaps: [], pin: { schema: 'ai7.editorial-content.pin/1', language: 'zh-CN', rulesOff: [], gaps: [], digest: 'c'.repeat(64),
  groups: embeddedCatalogue().groups.map((group) => ({ groupId: group.groupId, version: group.version, digest: group.digest })) } };
const WITHOUT_K03: ReadThroughContent = { ...CONTENT, pin: { ...CONTENT.pin, groups: CONTENT.pin.groups.filter((group) => group.groupId !== 'K03') },
  gaps: [{ code: 'DISABLED', groupId: 'K03', ruleId: null, message: 'K03已经停用，这部分没有检查。' }] };

function windowOf(unitOrdinal: number, value: Record<string, unknown>) {
  const parsed = parseReadThroughWindow(JSON.stringify({ schema: 'ai7.read-through.window-result/1', unitOrdinal, ledger: [], ...value }), { unitOrdinal, blockCount: manifest.units[unitOrdinal - 1]!.blockIds.length, clauseIds: ['read-through/1'] });
  if (!parsed.ok) throw new Error(parsed.detail);
  return { unitOrdinal, state: 'closed' as const, result: parsed.result };
}
const revealCandidate = { claim: '阿青取信时还不该知道信在井里。', about: 'reveal', severity: 'must', clauseId: 'read-through/1', block: 2, quote: '径直走到井边', premises: [], risk: '读者会以为作者漏写' };
const closed = [windowOf(1, { knowledge: [{ matter: '信的下落', holder: null, role: 'confirmation', mode: 'narration', block: 2, quote: '信藏在井里' }], candidates: [] }),
  windowOf(2, { knowledge: [{ matter: '信的下落', holder: '阿青', role: 'use', mode: 'narration', block: 2, quote: '取出了信' }], candidates: [revealCandidate] }),
  windowOf(3, { candidates: [{ claim: '电车通车的年份存疑。', about: 'fact', severity: 'should', block: 3, quote: '光绪二十六年', fact: { context: 'real-world', propositions: [{ statement: '1900年北京有电车', time: '1900', place: '北京' }] } }] })];
const state = readingState(closed, manifest.units, blocks);
const answered = (reason: string) => ({ result: 'answered', reason });
const counterexamples = (last: Record<string, unknown>) => [{ kind: 'restricted-viewpoint', ...answered('此处是全知叙述') }, { kind: 'misdirection', ...answered('没有误导的铺垫') }, { kind: 'delayed-revelation', ...last }];
function judge(content: ReadThroughContent | null, reveal: unknown, extra: Record<string, unknown> = {}) {
  const input = readThroughCheckInput(state, readingTimeline(content, state, pinnedSource(blocks)), new Set([1, 2, 3]), manifest.units);
  const readBack = { calls: 1, refusedCalls: 0, graphemes: 20, stop: null, outsideBlockIds: [], blocks: [2, 6].map((position) => ({ blockId: id(position), digest: sha256Hex(TEXTS[position - 1]!) })) };
  const parsed = parseReadThroughCheck(JSON.stringify({ schema: 'ai7.read-through.check-result/1', added: [], judgments: [
    { ref: 'J1', outcome: 'keep', reason: '前文没有交代。', checkedBlocks: [id(2)], premises: [{ statement: '只有藏信的人知道', blockId: id(2), quote: '没有告诉任何人' }], outwardWording: '阿青怎么知道信在井里？', reveal, ...extra },
    { ref: 'J2', outcome: 'keep', reason: '没有反例。', checkedBlocks: [id(6)] }] }), input, ['read-through/1'], readBack);
  if (!parsed.ok) throw new Error(parsed.detail);
  const crossUnit: CrossUnitOutcome = { state: 'closed', findings: [], requestDigest: 'd'.repeat(64), usage: null, result: parsed.result };
  return { input, judgments: resolveReadThroughJudgments(state, crossUnit, manifest.units, blocks, content) };
}

describe('judgements under the pinned content', () => {
  it('keeps what the reader knew apart from what a person knew, and asks the question rather than judging it', () => {
    const { input } = judge(CONTENT, null);
    expect(input.questions).toEqual([{ matter: '信的下落', name: '阿青', firstUse: { blockId: id(4), quote: '取出了信' }, learnedBlockId: null }]);
  });
  it('raises a timing judgement only once the three explanations are answered', () => {
    const { judgments } = judge(CONTENT, { smallestChange: '在第一章补一句窗外的人影。', counterexamples: counterexamples(answered('后文没有再交代')) });
    expect(judgments[0]).toMatchObject({ standing: 'standing', settled: true, reveal: { state: 'raise' }, premises: [{ anchor: { blockId: id(2) } }] });
    expect(judgments[0]!.findingId).not.toBeNull();
  });
  it('keeps the author\'s words when one explanation still holds', () => {
    const { judgments } = judge(CONTENT, { smallestChange: '补一句', counterexamples: counterexamples({ result: 'stands', reason: '第三章才揭示他躲在窗下', blockId: id(6), quote: '躲在窗下' }) });
    expect(judgments[0]).toMatchObject({ standing: 'withdrawn', settled: true, findingId: null, reveal: { state: 'keep' } });
    expect(judgments[0]!.reveal!.evidence.map((item) => item.role)).toContain('counterexample');
  });
  it.each([
    ['an explanation was not answered', CONTENT, { smallestChange: '补一句', counterexamples: counterexamples(answered('')).slice(0, 2) }, '延迟揭示'],
    ['the pinned rule did not run', WITHOUT_K03, { smallestChange: '补一句', counterexamples: counterexamples(answered('没有')) }, 'K03已经停用'],
  ] as const)('leaves it open when %s', (_name, content, reveal, reason) => {
    const [judgment] = judge(content, reveal).judgments;
    expect(judgment).toMatchObject({ standing: 'candidate', settled: false, findingId: null });
    expect(judgment!.standingReason).toContain(reason);
  });
  it('never settles a claim about the real world by reading the manuscript', () => {
    expect(judge(CONTENT, null).judgments[1]).toMatchObject({ about: 'fact', standing: 'candidate', findingId: null, fact: { context: 'real-world' } });
  });
});

describe('manuscript readiness', () => {
  const book = (...lines: string[]) => lines.map((text, index) => ({ blockId: id(index + 1), position: index + 1, kind: /^第/u.test(text) ? 'heading' : 'paragraph', text }));
  it('passes a whole manuscript, a new volume that restarts its numbers, and a contents page', () => {
    expect(manuscriptReadiness(book('第一章 甲', '正文', '第二章 乙', '正文', '第1章 丙', '正文'), false)).toEqual({ state: 'ready', issues: [] });
    expect(manuscriptReadiness(book('第一章 甲', '第二章 乙', '第一章 甲', '正文', '第二章 乙', '正文'), false).state).toBe('ready');
  });
  it('blocks a missing chapter, an empty one and unreadable text at their place', () => {
    const issues = manuscriptReadiness(book('第九章 甲', '正文', '第十二章 乙', '第十三章 丙', '正�文'), false);
    expect(issues.state).toBe('blocked');
    expect(issues.issues.map((issue) => [issue.code, issue.blockId])).toEqual([['text-garbled', id(5)], ['chapter-missing', id(3)], ['chapter-empty', id(3)]]);
    expect(issues.issues[1]!.detail).toContain('第 10 至第 11 章');
  });
  it('asks before reviewing a manuscript without chapter titles, and starts once it is confirmed', () => {
    expect(manuscriptReadiness(book('正文一', '正文二'), false)).toMatchObject({ state: 'needs-confirmation', issues: [{ code: 'no-chapter-headings' }] });
    expect(manuscriptReadiness(book('正文一', '正文二'), true).state).toBe('ready');
    expect(manuscriptReadiness([], true)).toMatchObject({ state: 'blocked', issues: [{ code: 'manuscript-empty' }] });
  });
});

it('runs the five members of 全文审校 unchanged and then the read-through, inside one ceiling', () => {
  const full = fullReviewProcedureDefinition(), whole = comprehensiveReviewProcedureDefinition(), members = compositeMembers(whole);
  expect(whole.members!.slice(0, 5)).toEqual(full.members);
  expect(members.map((entry) => entry.member.categoryId)).toEqual(['local-text-check', 'typos-and-usage', 'style-and-format', 'plot-consistency', 'factual-review', 'read-through']);
  expect(whole.stages.reduce((sum, stage) => sum + stage.budgetShare, 0)).toBeCloseTo(1, 6);
  const definition = reviewCategoryKindDefinition(reviewCategoryContractInput(READ_THROUGH_ENTRY));
  expect(members.at(-1)!.view.stages.slice(0, 3).map((stage) => resolveProcedureStage(stage.stageType, definition).state)).toEqual(Array(3).fill('available'));
  expect(resolveProcedureStage('judgment-check', definition)).toMatchObject({ executor: 'bounded-dynamic', limits: READ_THROUGH_STAGE_LIMITS });
  // A kind without the contract has no such stage, and existing synthesis gains no tool.
  const typos = reviewCategoryKindDefinition(TYPOS_AND_USAGE);
  expect(resolveProcedureStage('judgment-check', typos)).toMatchObject({ state: 'unavailable' });
});
