// 用产生它的那一代程序，在新进程里重新打开样本的副本，把图书、正文、标记和各类结果读出来。
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { EditorialStore as Store } from '@old/src/service/store.js';
const [dataRoot, codeRoot, out] = process.argv.slice(2) as [string, string, string];
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const store: any = await (Store as any).open(dataRoot, codeRoot);
const raw = new DatabaseSync(join(dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
const attempt = (run: () => any) => { try { return run(); } catch (e: any) { return `读不出：${e.code ?? ''} ${e.message}`; } };
const books: any[] = []; let after: any = null;
do { const page = store.listBooks(after); books.push(...(page.books ?? page.items ?? page.summaries)); after = page.nextCursor ?? page.next ?? null; } while (after);
const result: any = { books: [] };
for (const b of books) {
  const bookId = b.bookId; const overview = store.getBookOverview(bookId);
  const m: any = raw.prepare('SELECT m.manuscript_id manuscriptId, r.branch_id branchId FROM manuscripts m JOIN manuscript_branches r USING(manuscript_id) WHERE m.book_id = ? ORDER BY r.created_at LIMIT 1').get(bookId);
  const w = store.getManuscriptWindow(m.manuscriptId, m.branchId, null); const blocks: any[] = store.baselineAnalysisLedger.readWorkingBlocks(m.branchId);
  result.books.push({ title: b.title ?? overview.title, paragraphs: blocks.length, textSha256: sha(blocks.map(x => x.text).join('\n')), firstWindowMarks: (w.marks ?? []).length, records: overview.records.length,
    baseline: attempt(() => store.inspectBaselineAnalysis(bookId).state), evaluation: attempt(() => store.inspectEvaluation(bookId, null).record !== null),
    readersReport: attempt(() => store.inspectReadersReport(bookId)?.state ?? null), findings: attempt(() => store.inspectReviewWorkspace(bookId, null).run?.findings.length ?? 0),
    factual: attempt(() => store.inspectFactualVerification({ bookId, reviewRunId: null, after: null, chapterBlockId: null, outcome: null, severity: null, sourceCondition: null, actionNeed: null }).results.length) });
}
result.series = attempt(() => store.listSeries ? store.listSeries(null).series?.length ?? 'ok' : null);
result.materials = attempt(() => store.inspectLibraryMaterials(null).materials.length);
result.skills = attempt(() => store.inspectImportedSkills(null, null).skills.length);
result.guidelines = attempt(() => Object.keys(store.inspectReviewGuidelines()).length > 0);
result.learning = attempt(() => store.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 }).items.length);
raw.close(); store.markCleanShutdown(); store.close();
await writeFile(out, JSON.stringify(result, null, 1)); console.log(JSON.stringify(result, null, 1));
