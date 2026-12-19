import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import type { ReviewRunProjection } from '../../src/shared/protocol.js';
import { EMPTY_BOOK_BRIEF } from '../../src/shared/protocol/book-brief.js';
import { refusalCode } from '../support/binding-exceptions.js';
import { CounterexampleReview, type ReviewBook } from '../support/counterexample-review.js';
import { LOCAL_CHECK } from '../support/review-ledger.js';

// A Run prepared before the six layers is one whose record names no order. That is all this stands in for.
const order = vi.hoisted(() => ({ named: true }));
vi.mock('../../src/service/rules/arbitrate.js', async (original) => {
  const module = await original<typeof import('../../src/service/rules/arbitrate.js')>();
  return { ...module, get RULE_ARBITRATION() { return order.named ? module.RULE_ARBITRATION : undefined; } };
});

// What was settled with the author, standing in for a delivered outline and its exchange: the review has to run while it stands.
const exchange = vi.hoisted(() => ({ places: [] as unknown[] }));
vi.mock('../../src/service/returned/agreement-places.js', async (original) => ({
  ...await original<typeof import('../../src/service/returned/agreement-places.js')>(), agreedPlaces: () => exchange.places }));

// The six layers where a result returns and where it is written (Issue #1935), over the real store.
const NARRATION = '合成旁白里俺们慢慢走过桥头去看水。', SPEECH = '老周说：“俺们今日偏不过桥去看水。”';
let session: CounterexampleReview, book: ReviewBook, targets: string[];
beforeEach(async () => {
  session = await CounterexampleReview.open();
  book = await session.importBook('合成方言');
  targets = session.paragraphs(book).slice(0, 2).map(({ blockId }) => blockId);
  [NARRATION, SPEECH].forEach((text, index) => session.type(book, targets[index]!, 0, text));
  await session.milestone(book, '合成定稿');
  session.answer = (blocks) => [NARRATION, SPEECH].map((text, index) => ({ blockOrdinal: blocks.find((block) => block.text.startsWith(text))!.ordinal,
    quote: text.slice(text.indexOf('俺们'), text.indexOf('俺们') + 6), severity: 'should', note: `合成建议${index}`, replacement: `我们合成${index}` }));
});
afterEach(async () => { order.named = true; exchange.places = []; await session.close(); });
const protect = (protectedStyle: string | null, expectedVersion = 0) => session.store.updateBookBrief({ bookId: book.bookId, expectedVersion, fields: { ...EMPTY_BOOK_BRIEF, protectedStyle } });
const at = (run: ReviewRunProjection, index: number) => session.store.inspectReviewWorkspace(book.bookId, run.reviewRunId).run!.findings.find((finding) => finding.blockId === targets[index])!;

it('keeps dialect in speech and still offers the narration, whatever the House prefers', async () => {
  session.prefer('统一使用普通话');
  protect('保留人物方言对白');
  const run = await session.review(book);
  expect(at(run, 1)).toMatchObject({ output: 'annotation', replacement: null, constraintReason: '按本书例外保留，这处先不改。',
    ruleNote: { outcome: 'hold', agreement: null, entries: [{ standing: 'governing', source: '本书例外 · 本书编辑简报 · 作者风格禁区', text: '保留人物方言对白' }] } });
  expect(at(run, 0)).toMatchObject({ output: 'change-suggestion' });
  expect(at(run, 0)).not.toHaveProperty('constraintReason');
  expect(refusalCode(() => session.applyFinding(book, at(run, 0)))).toBe('accepted');
});

it('checks the brief again when an offered change is written, and lets it go when the brief does', async () => {
  const run = await session.review(book), speech = at(run, 1);
  expect(speech).toMatchObject({ output: 'change-suggestion' });
  protect('人物对白原样');
  expect(at(run, 1).constraintReason).toBe('按本书例外保留，这处先不改。');
  expect(refusalCode(() => session.applyFinding(book, speech))).toBe('REVIEW_CONSTRAINT_CHANGED');
  // Words the program cannot turn into places stay advice for the editor who reads this one proposal.
  protect('尽量保留作者的语气', 1);
  expect(at(run, 1)).not.toHaveProperty('constraintReason');
  expect(refusalCode(() => session.applyFinding(book, speech))).toBe('accepted');
});

it('reads a Run from before the six layers in the order it was prepared under', async () => {
  order.named = false;
  const run = await session.review(book), speech = at(run, 1);
  order.named = true;
  expect(session.rows('SELECT json_extract(canonical_json, ?) AS pinned FROM review_runs WHERE review_run_id = ?', '$.ruleArbitration', run.reviewRunId)).toEqual([{ pinned: null }]);
  protect('人物对白原样');
  expect(at(run, 1)).not.toHaveProperty('constraintReason');
  expect(refusalCode(() => session.applyFinding(book, speech))).toBe('accepted');
});

it('asks the editor where 《通用规范汉字表》 meets a decision at this place, and leaves every recommended form to that decision', async () => {
  session.type(book, targets[0]!, NARRATION.length, '合成。案语，這样写込。');
  await session.milestone(book, '合成字形');
  const check = async () => {
    const run = session.store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: ['local-text-check'], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null },
      localCheck: LOCAL_CHECK }, resolveSourceCheckoutLaunchPolicySync(session.roots.codeRoot)).projection.run!;
    const { findings } = await session.drive(book, run);
    return { run, found: (quote: string) => findings.find((finding) => finding.blockId === targets[0] && finding.quote === quote)! };
  };
  const first = await check();
  for (const quote of ['案语', '這', '込']) {
    expect(first.found(quote)).not.toHaveProperty('constraintReason');
    session.store.recordReviewFindingDisposition(book.bookId, first.run.reviewRunId, first.found(quote).findingId, '本处保留');
  }
  const second = await check();
  expect(second.found('込')).toMatchObject({ status: 'ignored', replacement: null, constraintReason: '这处与强制规定不一致。原文已保留，请你裁定。',
    ruleNote: { outcome: 'escalate', entries: [{ standing: 'governing', source: '强制规定 · 《通用规范汉字表》（2013）' }, { standing: 'open', source: '本处决定 · 编辑在本处的决定' }] } });
  // 附表1 calls itself a reference, so its finding says nothing against the editor.
  expect(second.found('這')).toMatchObject({ status: 'ignored', note: expect.stringContaining('附表1') });
  expect(second.found('這')).not.toHaveProperty('constraintReason');
  // GF 1001-2001 was issued as a recommendation. Its change was offered once, and gives way to the decision as any other proposal does.
  expect(first.found('案语')).toMatchObject({ replacement: '按语', note: expect.stringContaining('GF 1001-2001') });
  expect(second.found('案语')).toMatchObject({ status: 'ignored', replacement: null, note: expect.stringContaining('GF 1001-2001'), constraintReason: '这项修改与编辑在本处的决定冲突。请先核对本处决定。',
    ruleNote: { outcome: 'hold', entries: [{ standing: 'governing', source: '本处决定 · 编辑在本处的决定' }, { standing: 'overridden', source: '国家推荐规范（建议改） · GF 1001-2001《第一批异形词整理表》（2001）', text: '写作「按语」' }] } });
  expect(session.workingText(book, targets[0]!)).toContain('案语');
});

it('keeps what AI7 proposed at a settled place readable, and stops asking once the exchange is reopened or the finding is closed', async () => {
  const ref = { scope: { bookId: book.bookId, revisionId: 'rev', runId: 'run' }, exportId: 'export', threadId: 'thread' };
  exchange.places = [{ ref, state: 'retained', revision: 2, quote: '俺们', appliesTo: '这一处', exceptions: '', basis: '2026-12-12 电话谈定，依据：合成纪要', changed: false,
    ranges: targets.map((blockId) => ({ blockId, fromGrapheme: 0, toGrapheme: 16 })) }];
  const run = await session.review(book), ask = '这处和作者已经谈定。要重新打开吗？';
  expect(at(run, 0)).toMatchObject({ output: 'annotation', replacement: null, withheldReplacement: '我们合成0', constraintReason: ask, ruleNote: { agreement: ref } });
  expect(session.store.inspectBookFindings(book.bookId).items.find((item) => item.place?.blockId === targets[0])).toMatchObject({ withheldReplacement: '我们合成0', ruleNote: { agreement: ref }, decision: { kind: 'ignore' } });
  // The editor leaves one as it was settled: it is closed, says so, and asks nothing again.
  session.store.recordReviewFindingDisposition(book.bookId, run.reviewRunId, at(run, 1).findingId, '编辑决定忽略');
  expect(at(run, 1)).toMatchObject({ status: 'ignored', constraintReason: '这处和作者已经谈定。', ruleNote: { agreement: null } });
  exchange.places = [];
  expect(at(run, 0)).toMatchObject({ status: 'pending', withheldReplacement: '我们合成0', constraintReason: '这处协商已重新打开。可以把原来的改法转为修改建议，再决定要不要用。', ruleNote: { agreement: null, entries: [] } });
  expect(at(run, 1)).toMatchObject({ status: 'ignored', constraintReason: '这处协商后来重新打开了。', ruleNote: { agreement: null } });
});
