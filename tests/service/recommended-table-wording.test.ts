import { randomUUID } from 'node:crypto';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { preinstalledDigest, preinstalledTableId } from '../../src/service/standard-tables.js';
import type { ReviewRunProjection } from '../../src/shared/protocol.js';
import { CounterexampleReview, type ReviewBook } from '../support/counterexample-review.js';
import { LOCAL_CHECK } from '../support/review-ledger.js';

// GF 1001-2001 was issued as a recommendation and reads so (#1935; Owner 2026-12-17; ADR 0106). A library that already holds the table
// changes nothing in store. `earlier` makes a review as the program before that decision did: the table is told apart from no other.
const program = vi.hoisted(() => ({ earlier: false, historicalPlan: false }));
// The old recommendation on 沈思 is a historical, context-dependent annotation.
// Keep exercising both wordings with the original checker and prove that /6 omits it.
vi.mock('../../src/service/review/deterministic/plan.js', async (original) => {
  const module = await original<typeof import('../../src/service/review/deterministic/plan.js')>();
  return { ...module, freezeLocalPlanV6: (input: Parameters<typeof module.freezeLocalPlanV6>[0]) =>
    program.historicalPlan ? module.freezeLocalPlanV5(input) : module.freezeLocalPlanV6(input) };
});
vi.mock('../../src/service/standard-tables.js', async (original) => {
  const module = await original<typeof import('../../src/service/standard-tables.js')>();
  return { ...module, isRecommendedTable: (tableId: string) => !program.earlier && module.isRecommendedTable(tableId) };
});
const REQUIRED = '国家规范（应改）', RECOMMENDED = '国家推荐规范（建议改）', GF = preinstalledTableId('gf-1001-2001');
let session: CounterexampleReview, book: ReviewBook, target: string;
beforeEach(async () => {
  session = await CounterexampleReview.open();
  book = await session.importBook('合成词形');
  target = session.paragraphs(book)[0]!.blockId;
  session.type(book, target, 0, '合成。案语，补靪，沈思。');
  await session.milestone(book, '合成定稿');
});
afterEach(async () => { program.earlier = program.historicalPlan = false; await session.close(); });
const review = async () => {
  const run = session.store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: ['local-text-check'], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null },
    localCheck: LOCAL_CHECK }, resolveSourceCheckoutLaunchPolicySync(session.roots.codeRoot)).projection.run!;
  return session.drive(book, run);
};
const read = (run: ReviewRunProjection) => session.store.inspectReviewWorkspace(book.bookId, run.reviewRunId).run!;
const found = (run: ReviewRunProjection, quote: string) => read(run).findings.find((finding) => finding.blockId === target && finding.quote === quote)!;

it('says a recommendation in a new review of a library that already holds the table, and leaves the earlier review as it was', async () => {
  program.earlier = true;
  const before = await review(), old = found(before, '案语');
  expect(old).toMatchObject({ replacement: '按语', note: expect.stringMatching(/^国家规范（应改） · GF 1001-2001/u) });
  const counts = read(before).localCheck!.strengths;
  program.earlier = false;
  await session.restart();
  // Read again by the new program: the same words, still standing and still applicable.
  expect(found(before, '案语')).toEqual(old);
  expect(read(before).localCheck!.strengths).toEqual(counts);
  expect(session.store.getEditorialMarkCard(book.manuscriptId, book.branchId, old.markId!).suggestion!.rationale).toBe(old.note);

  const after = await review(), now = found(after, '案语');
  expect(now).toMatchObject({ replacement: '按语', markId: old.markId, note: old.note.replace(REQUIRED, RECOMMENDED) });
  expect(read(after).localCheck!.strengths).toContainEqual({ label: RECOMMENDED, count: 2 });
  // The heading counts what is listed under it, the annotations no batch takes included.
  expect(read(after).localCheck!.listedStrengths!.find((row) => row.label === RECOMMENDED)!.count).toBe(read(after).findings.filter((finding) => finding.note.includes(RECOMMENDED)).length);
  // The mark is the one the first review made, and reads as the review that named it last says.
  const card = session.store.getEditorialMarkCard(book.manuscriptId, book.branchId, now.markId!);
  expect([card.suggestion!.rationale, card.basis[0]!.label]).toEqual([now.note, now.note]);
  expect(found(before, '案语').note).toBe(old.note);
  expect(session.store.inspectBookFindings(book.bookId).items.find((item) => item.suggestion?.markId === now.markId)!.summary).toBe(now.note);
  // A report says what its own review said.
  for (const [run, words] of [[before, REQUIRED], [after, RECOMMENDED]] as const) {
    const { reportId } = session.store.generateReviewReport(book.bookId, run.reviewRunId).run!.report!;
    const body = strFromU8(unzipSync(await session.export(book, { kind: 'report', reportId }, `${words}.docx`))['word/document.xml']!).replace(/<[^>]+>/gu, '');
    expect([...new Set(body.match(/国家(?:推荐)?规范（(?:应改|建议改)）(?= · GF 1001-2001)/gu))]).toEqual([words]);
  }
  const table = session.rows('SELECT digest, (SELECT count(*) FROM standard_table_versions v WHERE v.table_id = t.table_id) versions FROM standard_table_versions t WHERE table_id = ?', GF);
  expect(table).toEqual([{ digest: preinstalledDigest('gf-1001-2001'), versions: 1 }]);
});

it('still calls it a requirement where 《通用规范汉字表》 is met at the same place', async () => {
  const run = await review();
  expect(found(run, '靪').note).toMatch(/^国家规范（应改） · 《通用规范汉字表》（2013）/u);
  expect(found(run, '补靪')).toMatchObject({ replacement: '补丁', note: expect.stringMatching(/^国家推荐规范（建议改） · GF 1001-2001/u) });
});

it('gives the new words to an annotation a repeat review names again, on its card and in an exported manuscript', async () => {
  program.earlier = true;
  program.historicalPlan = true;
  const before = found(await review(), '沈思');
  expect(before).toMatchObject({ output: 'annotation', note: expect.stringContaining(REQUIRED) });
  program.earlier = false;
  const now = found(await review(), '沈思'), card = session.store.getEditorialMarkCard(book.manuscriptId, book.branchId, now.markId!);
  expect([now.markId, card.body]).toEqual([before.markId, now.note]);
  expect(now.note).toBe(before.note.replace(REQUIRED, RECOMMENDED));
  const comments = strFromU8(unzipSync(await session.export(book, { kind: 'current' }, '合成稿件.docx'))['word/comments.xml']!);
  expect(comments).toContain(`${RECOMMENDED} · GF 1001-2001`);
  expect(comments).not.toContain(`${REQUIRED} · GF 1001-2001`);
  program.historicalPlan = false;
  expect(found(await review(), '沈思')).toBeUndefined();
});

it('still reads as a recommendation after the editor changes a row of it, and stores what it stored before', async () => {
  const library = session.store.standardTables, shown = await library.inspectStandardTable({ tableId: GF });
  expect(shown.selected).toMatchObject({ recommended: true, digest: preinstalledDigest('gf-1001-2001') });
  expect(shown.entries[0]!.strength).toBe('national');
  const { position, ...row } = shown.entries[0]!;
  const edited = await library.saveStandardTable({ tableId: GF, expectedVersionId: shown.selected.versionId, edits: [{ position, row: { ...row, source: '本社核对' } }] });
  expect(edited.selected).toMatchObject({ ordinal: 2, recommended: true });
  const first = await review(), finding = found(first, '案语');
  expect(finding).toMatchObject({ replacement: '按语', note: expect.stringMatching(/^国家推荐规范（建议改） · GF 1001-2001/u) });
  // It stays the editor's to overrule, and nobody but the house stands behind an edited version.
  session.store.recordReviewFindingDisposition(book.bookId, first.reviewRunId, finding.findingId, '本处保留');
  expect(found(await review(), '案语')).toMatchObject({ status: 'ignored', replacement: null, ruleNote: { outcome: 'hold', entries: [{ standing: 'governing' }, { standing: 'overridden', source: '国家推荐规范（建议改） · GF 1001-2001《第一批异形词整理表》（2）' }] } });
});

it('leaves an imported copy of the same words with the strength it was given', async () => {
  const library = session.store.standardTables;
  await library.setStandardTableEnabled({ tableId: GF, enabled: false });
  await library.saveStandardTable({ name: '合成自行导入', kind: 'word-forms', versionLabel: '1', sourceDescription: '合成来源', edits: [{ position: null,
    row: { recommended: '按语', discouraged: ['案语'], rank: null, condition: null, source: null, strength: 'national', status: 'applied', reviewNote: null, sourceText: null } }] } as never);
  expect(found(await review(), '案语').note).toMatch(/^国家规范（应改） · 合成自行导入/u);
});
