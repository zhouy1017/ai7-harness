// 0.8 起才有的东西：人物身份、编辑简报、内置内容开关、发现上的对话与采纳、换模型试读、返稿往来。
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { EditorialStore as Store } from '@old/src/service/store.js';
import { seedFindingDialogue } from '@old/tests/support/finding-dialogue-fixture.js';
import { seedModelComparison } from '@old/tests/support/model-comparison-fixture.js';
import { findingContext } from '@old/src/service/review/finding-context.js';
import { findingHistory } from '@old/src/service/review/finding-dialogue.js';
import { DEBT, FIRST, KEY, OutlineWorld, TOWN } from '@old/tests/support/returned-outline.js';
import { answered } from '@old/tests/support/returned-threads.js';
import { ReturnedThreads } from '@old/src/service/returned/threads.js';
import { SkillAuthoring } from '@old/src/service/skill-authoring.js';
import { askReturned } from '@old/tests/support/returned-review.js';

export async function returned(c: any) {
  const { step, dataRoot, codeRoot, inputRoot, version, book, small } = c;
  const main = Number(version.split('.')[1]) >= 8;
  const withStore = async (run: (s: any) => any) => {
    const s = await (Store as any).open(dataRoot, codeRoot);
    try { const v = await run(s); s.markCleanShutdown(); return v; } finally { s.close(); }
  };
  const dbOf = <T>(run: (db: any) => T): T => { const db = new DatabaseSync(join(dataRoot, 'store', 'ai7.sqlite')); try { return run(db); } finally { db.close(); } };

  if (Store.prototype.hasOwnProperty('findingDialogue') || main) await step('发现上的对话、采纳修正稿', async () => {
    const open = await withStore((s: any) => s.inspectReviewWorkspace(book.bookId, c.reviewRunId).run.findings.map((f: any) => ({ bookId: book.bookId, reviewRunId: c.reviewRunId, findingId: f.findingId })));
    let lastError: any = Error('没有可用的发现'), used = 0;
    for (const finding of open) {
      const card: any = dbOf(db => { try { return (findingContext as any)(db, finding); } catch (e) { lastError = e; return null; } });
      if (!card?.pending || card.stale || card.frozen === null || card.source.replacement === null) continue;
      try {
        if (used === 0) {
          (seedFindingDialogue as any)({ dataRoot, finding, authoredPassage: card.passage, exchanges: [
            { question: '这样改会不会改变语气？', basedOnRevision: null, reply: { kind: 'explanation', answer: '语气基本不变。' } },
            { question: '能不能改得更短？', basedOnRevision: null, reply: { kind: 'revision', answer: '可以更短。', observation: '用词可以更简洁。', replacement: `${card.source.replacement}（对话改稿）` } },
            { question: '还有别的写法吗？', basedOnRevision: 1, reply: { kind: 'unknown' } } ] });
          const revision = dbOf(db => (findingHistory as any)(db, finding).revisions[0]);
          await withStore((s: any) => { s.findingDialogue.remember({ ...finding, target: { kind: 'revision', revisionId: revision.revisionId } });
            s.findingDialogue.adopt({ ...finding, clientCommandId: randomUUID(), revisionId: revision.revisionId }); });
        } else if (main) (seedModelComparison as any)({ dataRoot, finding, authoredPassage: card.passage, replacement: '（另一个模型的写法）', note: '另一个模型的说明。' });
        if (++used === 2 || !main) return;
      } catch (error) { lastError = error; if (used === 0) throw error; }
    }
    throw lastError;
  });
  if ((SkillAuthoring as any)?.prototype?.start) await step('技能：写草稿、丢弃草稿、停用旧技能', () => dbOf(db => {
    const author = new (SkillAuthoring as any)(db); const entries = (body: string) => [{ path: 'SKILL.md', text: `---\nname: yangli-caogao\ndescription: 样例草稿技能\n---\n\n${body}\n` }];
    const draft = author.start({ entries: entries('先看体例，再看用语。') }); author.revise(draft, 'revise', entries('先看体例，再看用语，最后看数字。'));
    author.discard(author.start({ entries: entries('这份不要了。') }));
    const other = db.prepare("SELECT DISTINCT skill_id id FROM imported_skill_revisions WHERE skill_id <> ? LIMIT 1").get(c.skillId);
    if (other) author.retire(other.id, author.previewRetirement(other.id).reviewDigest);
  }));
  if (!main) return;

  await step('编辑简报两版', () => withStore((s: any) => {
    const fields = { genre: '长篇小说', period: { background: '自拟年代', scale: 'light' }, protectedStyle: '方言对白照原样保留', stage: 'line-edit', people: [{ field: 'authors', name: '样例作者甲' }] };
    s.updateBookBrief({ bookId: book.bookId, expectedVersion: 0, fields });
    s.updateBookBrief({ bookId: book.bookId, expectedVersion: 1, fields: { ...fields, stage: 'proof' } });
  }));
  await step('人物身份：两本书确认是同一位作者', () => withStore((s: any) => {
    const act = (bookId: string, name: string, change: any, role = 'author') => s.personIdentity('changeBookPerson', { bookId, role, name, basis: s.personIdentity('inspectBookPersons', { bookId }).basis, change });
    act(book.bookId, '样例作者甲', { kind: 'confirm', same: { bookId: small.bookId, name: '样例作者甲' } });
    act(book.bookId, '样例责编乙', { kind: 'confirm', same: null }, 'editor');
    s.updateBookPeople({ bookId: c.illustrated.bookId, expectedVersion: 0, authors: ['样例作者甲'], editors: [], related: [] });
    act(c.illustrated.bookId, '样例作者甲', { kind: 'distinguish', other: { bookId: book.bookId, name: '样例作者甲' } });
  }));

  let world: any;
  try {
    await step('返稿：审阅、写提纲、发给作者', async () => {
      world = await (OutlineWorld as any).open({ dataRoot, inputRoot, codeRoot, dispose: async () => {} });
      const first = c.first = await world.review([KEY, TOWN, DEBT]);
      world.decide(first, KEY, TOWN, DEBT);
      for (const [r, topic] of [[KEY, '钥匙的交代'], [TOWN, '她的来历']]) { const id = world.idOf(first, r); world.change(first, { kind: 'select', id, selected: true }); world.write(first, id, { topic }); }
      await world.exported(first);
      c.exportId = await world.deliver(first);
    });
    await step('返稿：作者在 Word 里回复，编辑认领', async () => {
      const { bookId } = world.book, threads = new (ReturnedThreads as any)(world.db, world.env());
      const names = (await import('node:fs')).readdirSync(inputRoot).filter((n: string) => n.startsWith('可回复-'));
      const back = join(inputRoot, '作者回复.docx');
      await writeFile(back, (answered as any)(await readFile(join(inputRoot, names.at(-1)!)), [{ at: 0, body: '同意，前面埋一把备用钥匙。', author: '样例作者甲' }, { at: 1, body: '她小时候在省城住过。', author: '样例作者甲' }]));
      const file = await threads.receive({ bookId, exportId: c.exportId }, back);
      const reply = threads.listReplies({ bookId, exportId: c.exportId })[0] ?? file.replies[0];
      threads.confirmReply({ bookId, replyId: reply.replyId, source: { kind: 'author' }, revision: reply.revision });
    });
    await step('返稿：谈定一条、重开、再谈定', async () => { const ref = c.ref = world.agree(c.exportId, c.first, KEY); world.reopenExchange(ref); world.agree(c.exportId, c.first, KEY); });
    await step('返稿：重导回来的稿子并确认对应关系', async () => {
      const { round, request } = await world.back(c.exportId, [...FIRST, '全文完。'], [{ ...KEY, wording: '备用钥匙是否提前交代？' }, TOWN, DEBT]);
      const view = world.outlines().open(request); world.outlines().confirm({ request: view.request, digest: view.digest, choices: [], leave: [] });
      const key = { bookId: world.book.bookId, exportId: c.exportId, reimportRecordId: request.reimportRecordId, revisionId: round.revisionId };
      const ask = (op: string, input: any) => (askReturned as any)(world.rounds.store, op, input);
      const one = await ask('confirmReturnedLink', { ...key, clientCommandId: randomUUID(), doubts: [] });
      await ask('withdrawReturnedLink', { bookId: key.bookId, confirmationId: one.confirmations[0].confirmationId, clientCommandId: randomUUID(), reason: '先核对一遍' });
      await ask('confirmReturnedLink', { ...key, clientCommandId: randomUUID(), doubts: [] });
    });
  } finally { await world?.close(); }
  await step('内置内容开关', () => withStore(async (s: any) => {
    const choose = async (bookId: string | null, groupId: string, action: string, reason: string) => { const { sequence } = await s.wholeReview('inspectEditorialContent', { bookId }, false);
      await s.wholeReview('chooseEditorialContent', { bookId, groupId, version: 1, ruleId: null, action, reason, expectedSequence: sequence }, false); };
    await choose(null, 'K04', 'disable', '本社暂不用'); await choose(book.bookId, 'K04', 'enable', '这本书要用');
  }));
}
