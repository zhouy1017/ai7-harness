// 第二个进程：重新打开刚生成的库，做事实核查。网络和模型都是测试自带的假应答，页面是虚构网址。
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as old from '@old/tests/service/factual-verification.test.js';
import { tally } from './tally.js';
const [dataRoot, codeRoot, inputRoot, version] = process.argv.slice(2) as [string, string, string, string];
(globalThis as any).__roots = { dataRoot, codeRoot, inputRoot, dispose: async () => {} };
(globalThis as any).__credential = () => { const d = new DatabaseSync(join(dataRoot, 'store', 'ai7.sqlite')); try { return (d.prepare("SELECT credential_reference r FROM model_service_connections WHERE provider_id = 'opencode-go'").get() as any)?.r ?? null; } finally { d.close(); } };
const f: any = old; const outcome: any[] = JSON.parse(await readFile(join(inputRoot, '..', 'steps.json'), 'utf8'));
const db = new DatabaseSync(join(dataRoot, 'store', 'ai7.sqlite'));
const book: any = db.prepare(`SELECT b.book_id bookId, m.manuscript_id manuscriptId, r.branch_id branchId FROM books b JOIN manuscripts m USING(book_id) JOIN manuscript_branches r USING(manuscript_id) WHERE b.title = '样例书甲'`).get(); db.close();
const HELD = '它现藏湖北省博物馆', ELSEWHERE = '该器现藏省外一处展馆';
async function run(name: string, scenario: any, then: (store: any, results: any[]) => void) {
  f.begin();
  try {
    await f.setup(scenario); const { store } = f.now();
    const { results } = await f.review(book); then(store, results); store.markCleanShutdown(); outcome.push({ step: name, ok: true });
  } catch (error: any) { outcome.push({ step: name, ok: false, error: `${error?.code ?? ''} ${error?.message ?? error}`.slice(0, 500) }); if (process.env.TRACE) console.error(name, error); }
  finally { const { store, owner, requestGovernor } = f.now(); await owner?.dispose(); store?.close(); requestGovernor.close(); await requestGovernor.whenIdle(); }
}
const museum = 'https://museum.example.org/zun', press = 'https://press.example.cn/zun';
await run('事实核查：有来源支持，接受结论', { claimStages: true, twoAssertions: true, relations: [{ sourceRef: museum, relation: '支持', excerptRef: HELD, lineage: 'original' }] }, (store, results) => {
  if (results.length < 2) throw Error(`只有 ${results.length} 条`);
  store.recordVerificationReviewDecision({ bookId: book.bookId, resultId: results[0].resultId, resultVersion: results[0].version, disposition: 'accept', ownWords: null, reason: { state: 'selected', text: '已核对的来源支持这条断言', suggestion: '已核对的来源支持这条断言' } });
  store.recordVerificationReviewDecision({ bookId: book.bookId, resultId: results[1].resultId, resultVersion: results[1].version, disposition: 'keep-pending', ownWords: null, reason: null });
});
await run('事实核查：来源反驳，转成更正建议', { relations: [{ sourceRef: press, relation: '反驳', excerptRef: ELSEWHERE, lineage: 'original' }], correction: true }, (store, results) => {
  const r = results.find((x: any) => x.states.factualVerification === '疑似错误'); if (!r) throw Error(JSON.stringify(results.map((x: any) => x.states)));
  store.recordVerificationReviewDecision({ bookId: book.bookId, resultId: r.resultId, resultVersion: r.version, disposition: 'accept', ownWords: null, reason: null });
  const d = store.prepareCorrectionProposal({ bookId: book.bookId, resultId: r.resultId });
  store.saveCorrectionProposal({ bookId: book.bookId, resultId: r.resultId, resultVersion: r.version, variantId: 'v1', text: d.variants[0].text, rationale: d.variants[0].rationale, rangeIds: [d.ranges.find((x: any) => x.primary).rangeId] });
});
await tally(dataRoot, inputRoot, version, outcome);
