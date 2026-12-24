// 用旧程序逐个导入 Word 样例，写下它读出的段落、标记和格式说明。参数：<数据目录> <旧代码目录> <样例目录> <结果文件>
import { randomUUID } from 'node:crypto';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { EditorialStore as Store } from '@old/src/service/store.js';
const [dataRoot, codeRoot, samples, out] = process.argv.slice(2) as [string, string, string, string];
const store: any = await (Store as any).open(dataRoot, codeRoot);
const db = new DatabaseSync(join(dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
const result: any = {};
const refused = (e: any) => ({ code: e.code, message: String(e.message).slice(0, 300) });
for (const file of (await readdir(samples)).filter(f => f.endsWith('.docx')).sort()) {
  try {
    const stage = () => store.stageSelectedManuscript(randomUUID(), join(samples, file));
    let staged = await stage(); const tracked = staged.wordTrackedChanges;
    result[file] = tracked?.compatibility === 'unsupported' ? { unsupported: tracked.reasonCodes } : {};
    for (const mode of tracked === undefined ? ['plain'] : ['suggestions', 'accepted-baseline']) {
      try {
        staged ??= await stage();
        const choice = staged.targetChoices.find((c: any) => c.kind === 'new-book');
        const prepared = store.prepareNewBookReview(staged.draftId, staged.draftVersion, { kind: 'new-book', choiceId: choice.id, confirmedTitle: `${file} ${mode}` }, true, 'retain',
          tracked === undefined ? undefined : { mode, learnFromEdits: false, acceptedBaselineConfirmed: mode === 'accepted-baseline' });
        const commitId = randomUUID();
        const done = await store.commitNewBookImport({ draftId: staged.draftId, expectedDraftVersion: prepared.draftVersion, reviewDigest: prepared.reviewDigest, commitId });
        await store.acknowledgeImportCompletion(commitId);
        result[file][mode] = {
          paragraphs: db.prepare('SELECT kind, level, text FROM working_blocks WHERE branch_id = ? ORDER BY order_key').all(done.branchId),
          marks: db.prepare('SELECT k.kind, k.source_label source, k.pinned_text text, k.from_grapheme at, k.to_grapheme until, k.body, i.change_type change, i.proposed_text proposed FROM editorial_marks k LEFT JOIN proposal_change_items i USING (mark_id) WHERE k.branch_id = ? ORDER BY k.created_at').all(done.branchId),
          notes: db.prepare('SELECT f.category_key key, f.display_label label, f.item_count count, f.status, f.detail FROM import_fidelity_categories f JOIN import_fidelity_reviews r USING (fidelity_review_id) WHERE r.book_id = ? AND f.item_count > 0 ORDER BY f.position').all(done.bookId),
        };
      } catch (e) { result[file][mode] = refused(e); }
      staged = undefined;
    }
  } catch (e) { result[file] = refused(e); }
}
db.close(); store.markCleanShutdown(); store.close();
await writeFile(out, JSON.stringify(result, null, 1)); console.log(Object.keys(result).join(' '));
