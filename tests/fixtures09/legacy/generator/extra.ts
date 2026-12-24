// 各功能域各走一遍。每一步互不依赖，失败只记在 steps.json。
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeSyntheticDocx } from '@old/tests/support/synthetic-docx.js';
import { BUILT_IN_GUIDELINE_DOCUMENTS as _d } from '@old/src/service/review/review-guideline-documents.js';
import { more } from './more.js';

export async function extra(c: any): Promise<void> {
  const { store, step, book, small, illustrated, windowOf, type, mark, importSource, importBook, inputRoot, graphemes, codeRoot, finish, policy } = c;
  const doc = { manuscriptId: small.manuscriptId, branchId: small.branchId };
  const blocks = () => windowOf(doc).blocks;
  const find = (head: string) => blocks().find((b: any) => b.text.includes(head));
  const window0 = (d: any) => ({ ...d, windowStartBlockId: windowOf(d).blocks[0].blockId });
  const learning = () => store.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 });

  // —— 标记：各种状态 ——
  await step('标记：采纳并写入、撤回写入', () => {
    const b = find('清晨的码头');
    const a = mark(doc, b.blockId, 0, 2, 'change-suggestion', { proposedText: '早晨', rationale: '更口语。' });
    store.applyChangeSuggestion({ ...window0(doc), markId: a.markId, clientEffectId: randomUUID(), interaction: 'accept-and-apply', editedText: null, reason: null });
    const d = mark(doc, find('傍晚船队').blockId, 0, 2, 'change-suggestion', { proposedText: '黄昏' });
    const applied = store.applyChangeSuggestion({ ...window0(doc), markId: d.markId, clientEffectId: randomUUID(), interaction: 'accept-and-apply', editedText: null, reason: null });
    c.applied = { a: a.markId, d: d.markId, applied };
  });
  await step('标记：撤回已写入的修改', () => {
    const prepared = store.prepareReverseApply({ ...window0(doc), markId: c.applied.d });
    return store.reverseAppliedChangeSuggestion({ ...window0(doc), markId: c.applied.d, clientEffectId: randomUUID(), effectId: c.applied.applied.application?.effectId, reviewDigest: prepared?.reviewDigest });
  });
  await step('标记：拒绝带原因、改后采纳、撤下', () => {
    const b = find('缆绳是新换的');
    const no = mark(doc, b.blockId, 0, 2, 'change-suggestion', { proposedText: '绳索' });
    const card = store.recordChangeSuggestionDecision({ ...window0(doc), markId: no.markId, clientDecisionId: randomUUID(), disposition: 'rejected', editedText: null, reason: null });
    c.rejected = { markId: no.markId, decisionId: card.card.suggestion.decision.decisionId };
    const edited = mark(doc, b.blockId, 8, 10, 'change-suggestion', { proposedText: '麻线' });
    store.recordChangeSuggestionDecision({ ...window0(doc), markId: edited.markId, clientDecisionId: randomUUID(), disposition: 'accepted-with-edit', editedText: '麻缕', reason: null });
    const gone = mark(doc, b.blockId, 12, 14, 'change-suggestion', { proposedText: '尚留' });
    for (const disposition of ['rejected', 'withdrawn']) store.recordChangeSuggestionDecision({ ...window0(doc), markId: gone.markId, clientDecisionId: randomUUID(), disposition, editedText: null, reason: null });
  });
  await step('标记：补原因、改原因', () => {
    store.recordProposalDecisionReason({ ...window0(doc), ...c.rejected, reason: '证据不足', reasonSource: 'suggested' });
    store.recordProposalDecisionFeedback({ ...window0(doc), ...c.rejected, expectedFeedback: store.getEditorialMarkCard(doc.manuscriptId, doc.branchId, c.rejected.markId).suggestion.decision.feedbackEntries, action: 'revise', reason: '保留作者用语', reasonSource: 'free-text' });
  });
  await step('标记：批注、个人划线、表情与组合字、重叠', () => {
    const b = find('表情');
    mark(doc, b.blockId, 2, 3, 'annotation', { body: '这个表情算一个字。' });
    mark(doc, b.blockId, 4, 8, 'personal-highlight', { highlightColor: 2 });
    mark(doc, b.blockId, 6, 10, 'annotation', { body: '与上一条划线重叠。' });
    mark(doc, b.blockId, 0, 2, 'editor-note', { body: '只给自己看的备忘。' });
    const done = mark(doc, b.blockId, 12, 14, 'annotation', { body: '已处理完。' });
    store.updateEditorialMark({ ...window0(doc), markId: done.markId, action: 'reply', body: '补一句说明。', status: null });
    store.updateEditorialMark({ ...window0(doc), markId: done.markId, action: 'set-status', body: null, status: 'resolved' });
    const off = mark(doc, b.blockId, 14, 16, 'annotation', { body: '删掉的批注。' });
    store.updateEditorialMark({ ...window0(doc), markId: off.markId, action: 'remove', body: null, status: null });
  });
  await step('标记：失锚（所在文字被删改）', () => {
    const b = find('灯塔在雾里');
    const m = mark(doc, b.blockId, 0, 5, 'change-suggestion', { proposedText: '灯塔在雾中', rationale: '待失锚' });
    c.lost = m.markId; type(doc, b.blockId, 0, 5, '那座塔于浓雾里');
  });
  await step('标记：冲突与新版建议', () => {
    const conflict = store.inspectProposalConflict({ ...doc, markId: c.lost });
    const draft = store.saveProposalConflictDraft({ ...doc, markId: c.lost, basisDigest: conflict.basisDigest, units: conflict.units.map((u: any) => u.kind === 'same' ? { resolution: null, text: null } : { resolution: 'proposed', text: null }) });
    store.resolveProposalConflict({ ...doc, markId: c.lost, basisDigest: conflict.basisDigest, outcome: 'defer', draftOrdinal: null });
  });
  await step('标记：批处理草稿并提交', () => {
    const m = mark(doc, find('他说这根绳子').blockId, 0, 2, 'change-suggestion', { proposedText: '老人说' });
    const input = { ...doc, resultId: null, returnPosition: null };
    const ws = store.inspectProposalWorkspace(input);
    const draft = store.saveProposalDecisionDraft({ ...input, expectedScopeDigest: ws.scopeDigest, markIds: [m.markId], atomicGroupId: null, disposition: 'accepted' });
    store.recordProposalDecision({ ...input, expectedScopeDigest: draft.scopeDigest, clientDecisionId: randomUUID() });
    const n = mark(doc, find('老船工数了数').blockId, 0, 3, 'change-suggestion', { proposedText: '老水手' });
    const again = store.inspectProposalWorkspace(input);
    store.saveProposalDecisionDraft({ ...input, expectedScopeDigest: again.scopeDigest, markIds: [n.markId], atomicGroupId: null, disposition: 'rejected' });
  });
  await step('稿件：打字与撤销', () => {
    const b = find('老船工数了数'); const len = graphemes(b.text).length;
    type(doc, b.blockId, len, len, '夜里起了风。');
    store.undoManuscript(doc.manuscriptId, doc.branchId, windowOf(doc).workingDigest);
    store.redoManuscript(doc.manuscriptId, doc.branchId, windowOf(doc).workingDigest);
  });
  await step('稿件：记住阅读位置', () => store.recordManuscriptEntryPosition(doc.manuscriptId, doc.branchId, find('傍晚').blockId ?? blocks()[3].blockId, 3));
  await step('旧锁：两段与一整节', () => {
    const digest = () => store.inspectAiEditLocks(doc).digest;
    store.setAiEditLocks({ ...doc, targets: [{ kind: 'block', blockId: find('麻丝').blockId }], locked: true, expectedLocksDigest: digest() });
    store.setAiEditLocks({ ...doc, targets: [{ kind: 'section', headingBlockId: find('第二节 灯塔').blockId }], locked: true, expectedLocksDigest: digest() });
    store.setAiEditLocks({ ...doc, targets: [{ kind: 'block', blockId: find('老船工数了数').blockId }], locked: true, expectedLocksDigest: digest() });
    store.setAiEditLocks({ ...doc, targets: [{ kind: 'block', blockId: find('老船工数了数').blockId }], locked: false, expectedLocksDigest: digest() });
  });
  await step('稿件：查找替换', async () => {
    const s = store.createSearch(doc.manuscriptId, doc.branchId, '码头');
    for (let i = 0; i < 50 && !store.advanceSearch(s.searchId).done; i++);
    const pre = store.prepareReplacement(s.searchId, '渡口', []);
    for (let i = 0; i < 50 && !store.advanceReplacementWork(pre.previewId).done; i++);
    store.freezeReplacement(pre.previewId, []);
    for (let i = 0; i < 50 && !store.advanceReplacementWork(pre.previewId).done; i++);
    store.commitReplacement(pre.previewId);
  });
  await step('学习：从处理原因长出规则，一条启用一条停用', () => {
    const run = store.inspectReviewWorkspace(book.bookId, c.reviewRunId).run;
    for (const f of run.findings.filter((x: any) => x.markId !== null).slice(0, 3))
      store.recordChangeSuggestionDecision({ manuscriptId: book.manuscriptId, branchId: book.branchId, windowStartBlockId: f.blockId, markId: f.markId, clientDecisionId: randomUUID(), disposition: 'rejected', editedText: null, reason: '保留作者用语。' });
    for (const [i, signal] of learning().signals.slice(0, 3).entries()) {
      const title = ['本社用语', '本书用语', '待定用语'][i]!;
      store.createEditorialMemory({ schema: 'ai7.global-editorial-memory/2', actionId: randomUUID(), signalIds: [signal.signalId],
        applicability: i === 1 ? { kind: 'book', bookId: book.bookId } : { kind: 'house' }, title, editorialDimension: 'typos-and-usage', confidence: 0.6 });
      const now = () => learning().items.find((x: any) => x.current.title === title).current;
      if (i < 2) { const v = now(); store.acceptEditorialMemory({ itemId: v.itemId, expectedVersionId: v.versionId, actionId: randomUUID() }); }
      if (i === 1) { const v = now(); store.deactivateEditorialMemory({ itemId: v.itemId, expectedVersionId: v.versionId, actionId: randomUUID() }); }
    }
  });
  await step('学习：材料准入与排除', () => {
    const signals = learning().signals;
    for (const [i, choice] of (['house', 'excluded', 'book'] as const).entries()) {
      const key = signals[i]?.source?.materialKey; if (!key) continue;
      const m = store.inspectLearningMaterial(book.bookId, key);
      try { store.decideLearningMaterial({ bookId: book.bookId, materialKey: m.materialKey, materialDigest: m.digest, expectedDecisions: m.decisions, choice, note: i === 1 ? '这条不拿来学' : null }); } catch (e) { if (i < 2) throw e; }
    }
    store.rebuildHouseReviewPreference();
  });
  await step('学习：监督原则', () => store.recordLearningSupervision({ operation: 'create', targets: [], scope: { kind: 'house' }, categoryId: 'typos-and-usage', text: '方言对白不改成普通话。', effect: 'guide' }));
  await step('学习：总开关', () => { store.changeEditorialLearning({ kind: 'switch', enabled: false, expectedEntries: 0 }); store.changeEditorialLearning({ kind: 'switch', enabled: true, expectedEntries: 1 }); });
  await step('规则：本社字表两版', () => {
    const a = store.saveHouseWordList({ expectedCurrent: null, sourceKind: 'editor-entry', entries: [{ entryId: null, literal: '绝绝子', enabled: true, note: '网络用语留意' }, { entryId: null, literal: '按纳', enabled: true, note: '多为按捺之误' }] });
    const cur = store.inspectHouseWordList({ versionId: a.pin.versionId, entryOffset: 0, historyOffset: 0 });
    store.saveHouseWordList({ expectedCurrent: { versionId: a.pin.versionId, digest: a.pin.digest }, sourceKind: 'editor-entry', entries: (a.entries ?? cur.selected?.entries ?? cur.entries).map((e: any, i: number) => ({ entryId: e.entryId, literal: e.literal, note: e.note, enabled: i !== 0 })) });
  });
  await step('规则：规范文件新版本', async () => {
    const file = join(inputRoot, '体例.txt'); await writeFile(file, '1. 数字用法按本社体例，年份一律用阿拉伯数字。\n2. 引文要核对原书。\n');
    const p = await store.previewReviewGuidelineVersion('ai7-builtin/style-and-format', file);
    store.importReviewGuidelineVersion(p.previewId);
  });
  await step('任务：再做一次基线分析', async () => {
    c.fixture.entries.refill(c.baseline.entries.values());
    const p = await finish(() => store.createBaselineAnalysisPreparationWork(book.bookId, store.baselineAnalysisLedger.definition.mode('reanalyze-range').goal, { mode: 'reanalyze-range', selectedRange: null, selectedBlocks: { fromBlockId: windowOf(book).blocks[6].blockId, toBlockId: windowOf(book).blocks[6].blockId } }, policy), (id: string) => store.advanceBaselineAnalysisPreparationWork(id));
    const started = store.authorizeBaselineAnalysis(book.bookId, p.taskIntent.taskIntentId, p.planEnvelope.digest);
    if (started.dispatchRunRecordId) { c.owner.admitAndDispatch(started.dispatchRunRecordId); await c.owner.whenIdle(); }
  });
  await step('规则：默认执行规则', async () => {
    const p = await finish(() => store.createBaselineAnalysisPreparationWork(book.bookId, store.baselineAnalysisLedger.definition.mode('reanalyze-book').goal, { mode: 'reanalyze-book', selectedRange: null }, policy), (id: string) => store.advanceBaselineAnalysisPreparationWork(id));
    store.setDefaultExecutionRule(book.bookId, p.taskIntent.taskIntentId, p.planEnvelope.digest);
  });
  await step('人物：作者与责编', () => {
    store.updateBookPeople({ bookId: book.bookId, expectedVersion: 0, authors: ['样例作者甲'], editors: ['样例责编乙'], related: [] });
    store.updateBookPeople({ bookId: book.bookId, expectedVersion: 1, authors: ['样例作者甲', '样例作者丙'], editors: ['样例责编乙'], related: [] });
    store.updateBookPeople({ bookId: small.bookId, expectedVersion: 0, authors: ['样例作者甲'], editors: [], related: [] });
  });
  await step('资料库：两份资料', async () => {
    const file = join(inputRoot, '资料.txt'); await writeFile(file, '# 码头旧事\n\n旧时码头用麻绳系船，桐油浸过的缆绳可用三年。\n\n灯塔由守塔人每晚点灯。\n');
    const p = await store.previewLibraryMaterial(file);
    const m = c.material = await store.addLibraryMaterial({ previewId: p.previewId, title: '码头旧事', kind: 'book' });
    const now = store.inspectLibraryMaterial(m.materialId);
    store.decideLibraryMaterial({ materialId: m.materialId, expectedDecisions: now.decisionCount, decision: { kind: 'eligibility', choice: 'deferred', reason: '暂不参考' } });
    const f2 = join(inputRoot, '样章.docx'); await writeSyntheticDocx(f2, { paragraphs: [{ text: '样章' , style: 'Heading1' }, { text: '桐油是桐树籽榨的油，常用来涂船。' }] });
    const q = await store.previewLibraryMaterial(f2); await store.addLibraryMaterial({ previewId: q.previewId, title: '桐油小考', kind: 'book' });
  });
  await step('资料库：建索引', async () => { store.startMaterialIndexing?.(); await store.settleMaterialIndexing?.(); await store.settleMaterialLayers?.(); });
  await step('范例：旧书的新闻稿两版并调准入', async () => {
    const add = async (text: string, bookId: string | null, expectedVersion: number, typeId = 'news-release') => {
      const file = join(inputRoot, `${randomUUID()}.txt`); await writeFile(file, text);
      const p = await store.previewImportedExemplar(file);
      return store.importEarlierExemplar({ previewId: p.previewId, bookId, bookTitle: '样例旧书', authors: ['样例作者丁'], editors: ['样例责编乙'], typeId, expectedVersion });
    };
    const first = await add('# 样例旧书出版\n\n这是一篇自拟的新闻稿。', null, 0);
    const e = first.exemplars[0];
    store.decideImportedExemplar({ documentId: e.documentId, revisionId: e.revisionId, revisionDigest: e.revisionDigest, expectedDecisions: e.decisions ?? 1, choice: 'excluded', eligibility: 'excluded' });
    await add('# 样例旧书出版\n\n这是改过的一篇自拟新闻稿。', first.bookId, 1);
  });
  await step('文档：新闻稿、宣传文章、自建类型', async () => {
    const src = join(inputRoot, '新闻稿.docx'); await writeSyntheticDocx(src, { paragraphs: [{ text: '样例新闻稿', style: 'Title' }, { text: '《样例书甲》近日交稿。' }, { text: '编辑部介绍了这本书的缘起。' }] });
    const news = c.news = (await store.createProductionDocument({ bookId: book.bookId, typeId: 'news-release', sourceVersionId: await importSource(book.bookId, src) })).document;
    const w = windowOf({ manuscriptId: news.documentId, branchId: news.branchId });
    type({ manuscriptId: news.documentId, branchId: news.branchId }, w.blocks[1].blockId, 0, 0, '〔校改〕');
    await store.saveProductionDocumentVersion({ bookId: book.bookId, documentId: news.documentId, branchId: news.branchId });
    const kind = store.saveProductionDocumentType({ name: '活动文案' }).types.at(-1);
    const doc2 = (await store.createProductionDocument({ bookId: book.bookId, typeId: kind.typeId })).document;
    store.updateProductionDocumentMeta({ bookId: book.bookId, documentId: doc2.documentId, finalized: true });
    store.decideProductionDocumentType({ bookId: book.bookId, typeId: 'marketing-points', notForThisBook: true });
  });
  await step('文档：阶段推进', () => {
    const at = () => store.inspectProductionDocuments(book.bookId).types.flatMap((t: any) => t.documents ?? (t.document ? [t.document] : [])).find((d: any) => d.documentId === c.news.documentId);
    for (const [phaseId, action] of [['drafting', 'start'], ['drafting', 'complete'], ['finalization', 'start'], ['finalization', 'complete']]) {
      try { store.transitionProductionDocumentPhase({ bookId: book.bookId, documentId: c.news.documentId, phaseId, action, expectedTransitions: at().workflow.transitions, reason: null }); } catch (e) { if (phaseId === 'finalization') throw e; }
    }
  });
  await step('文档：给文档上锁和加标记', () => {
    const d = { manuscriptId: c.news.documentId, branchId: c.news.branchId };
    const b = windowOf(d).blocks.at(-1);
    mark(d, b.blockId, 0, 3, 'change-suggestion', { proposedText: '出版社' });
    store.setAiEditLocks({ ...d, targets: [{ kind: 'block', blockId: b.blockId }], locked: true, expectedLocksDigest: store.inspectAiEditLocks(d).digest });
  });
  await step('发稿：稿次、发稿版本、定价与首印', async () => {
    const m = await store.saveMilestone(book.manuscriptId, book.branchId, '第一校', 'stage-archive', null, '三校前留档');
    const p = store.designatePublicationVersion({ bookId: book.bookId, milestoneId: m.milestoneId, scope: '纸质版首印', basis: '三审通过' });
    c.publicationVersionId = p.publicationVersionId;
    store.recordPublicationActuals({ bookId: book.bookId, publicationVersionId: p.publicationVersionId, expectedEntries: 0, priceFen: 4500, firstPrint: 3000 });
    await store.saveMilestone(small.manuscriptId, small.branchId, '作者改后稿', 'custom', '给作者看', '');
  });
  await step('文档：交付记录（不导入）', () => store.recordProductionDocumentDelivery({ bookId: book.bookId, documentId: c.news.documentId, version: { kind: 'saved', revisionId: store.inspectProductionDocuments(book.bookId).types.flatMap((t: any) => t.documents ?? (t.document ? [t.document] : [])).find((d: any) => d.documentId === c.news.documentId).versions[0].revisionId }, recipient: { kind: 'publicity', custom: null }, note: '首发稿' }));
  await step('出版后维护：勘误与更正', () => {
    const a = store.recordMaintenanceCase({ bookId: book.bookId, publicationVersionId: c.publicationVersionId, classification: 'errata', reason: '读者指出一处有误', evidence: null }).maintenanceCase;
    store.saveMaintenanceErrata({ bookId: book.bookId, caseId: a.caseId, expectedRevision: 1, body: '第三段「甲」应为「乙」。' });
    store.appendMaintenanceCaseRevision({ bookId: book.bookId, caseId: a.caseId, expectedRevision: 2, step: { kind: 'conclude', status: 'complete', outcome: '已写入勘误表' } });
    store.recordMaintenanceCase({ bookId: book.bookId, publicationVersionId: c.publicationVersionId, classification: 'supersession', reason: '另有新版', evidence: null });
  });
  await step('评估：记录定稿、偏好', () => {
    const s = store.startEvaluation(book.bookId, true).record;
    store.saveEvaluation({ bookId: book.bookId, recordId: s.recordId, expectedEntries: s.entries ?? 1, finalize: true, content: { ...s.content, conclusion: 'revise',
      items: s.content.items.map((i: any, n: number) => ({ ...i, score: Math.max(0, (i.score ?? 12) - (n % 3)), notRated: null })), risks: s.content.risks.map((r: any) => ({ ...r, level: 'low', statement: '已核对。', reviewed: false })) } });
    store.startEvaluation(book.bookId, true);
    store.setEvaluationPreferences({ expectedEntries: 0, predictionEnabled: false, calibrationEnabled: false });
  });
  await more.tasks(c);
  await step('评估：方案两版', () => {
    const b = store.inspectEvaluationProfiles(); const cur = b.profiles?.[0] ?? b.current ?? b;
    store.saveEvaluationProfile({ expectedSha256: cur.sha256, readiness: ['图片授权'], items: cur.items.slice(0, 4).map((i: any, n: number) => ({ itemId: i.itemId, label: n === 0 ? '作品品质' : i.label, description: n === 0 ? '自拟评分说明。' : '' })) });
  });
  await step('书系：两本书、知识、冲突、排除', () => {
    const seriesId = c.seriesId = store.createSeries({ title: '样例书系', note: '自拟' }).seriesId;
    for (const id of [book.bookId, small.bookId, illustrated?.bookId].filter(Boolean)) { const p = store.previewSeriesMembershipChange({ seriesId, bookId: id, kind: 'add' }); store.changeSeriesMembership({ seriesId, bookId: id, kind: 'add', previewDigest: p.previewDigest }); }
    if (illustrated) { const p = store.previewSeriesMembershipChange({ seriesId, bookId: illustrated.bookId, kind: 'remove' }); store.changeSeriesMembership({ seriesId, bookId: illustrated.bookId, kind: 'remove', previewDigest: p.previewDigest }); }
    const w = windowOf(doc); const b = w.blocks.find((x: any) => x.text.includes('老船工') && x.kind === 'paragraph');
    const span = { ...doc, windowStartBlockId: w.blocks[0].blockId, baseRevisionId: w.revisionId, expectedJournalSequence: w.journalSequence, blockId: b.blockId, baseBlockDigest: b.digest, fromGrapheme: 0, toGrapheme: 6, selectedText: graphemes(b.text).slice(0, 6).join('') };
    const k = store.proposeSeriesKnowledge({ seriesId, target: { kind: 'new', subject: '老船工', knowledgeClass: 'characters' }, content: '在码头管缆绳，寡言。', span });
    let r = store.inspectSeriesKnowledgeReview({ seriesId, candidateId: k.candidateId });
    c.knowledge = store.promoteSeriesKnowledge({ seriesId, candidateId: k.candidateId, candidateVersion: 1, reviewDigest: r.reviewDigest, reuseScope: 'series-tasks', conflictDisposition: 'none' });
    store.proposeSeriesKnowledge({ seriesId, target: { kind: 'new', subject: '灯塔', knowledgeClass: 'places' }, content: '在码头外海。', span: null });
  });
  await step('书系：条目第二版（有冲突）', () => {
    const item = store.inspectSeries(c.seriesId).knowledge.items[0];
    const k = store.proposeSeriesKnowledge({ seriesId: c.seriesId, target: { kind: 'existing', itemId: item.itemId }, content: '在码头管缆绳，后来话多了。', span: null });
    store.proposeSeriesKnowledge({ seriesId: c.seriesId, target: { kind: 'existing', itemId: item.itemId }, content: '后来离开了码头。', span: null });
    const r = store.inspectSeriesKnowledgeReview({ seriesId: c.seriesId, candidateId: k.candidateId });
    try { store.promoteSeriesKnowledge({ seriesId: c.seriesId, candidateId: k.candidateId, candidateVersion: 1, reviewDigest: r.reviewDigest, reuseScope: 'series-tasks', conflictDisposition: 'preserved' }); }
    catch { store.promoteSeriesKnowledge({ seriesId: c.seriesId, candidateId: k.candidateId, candidateVersion: 1, reviewDigest: r.reviewDigest, reuseScope: 'series-tasks', conflictDisposition: 'none' }); }
  });
  await step('书系：检索排除', () => {
    const request = { seriesId: c.seriesId, action: 'add', exclusionId: null, target: { kind: 'knowledge-item', id: store.inspectSeries(c.seriesId).knowledge.items[0].itemId }, reason: '版权未清' };
    const p = store.previewSeriesExclusion(request); store.recordSeriesExclusion({ ...request, previewDigest: p.previewDigest });
  });
  await step('技能：导入、安装、启用、有更新', async () => {
    const at = (n: string) => join(codeRoot, 'tests/fixtures/skills', n);
    const d = await store.importSkillPackage({ path: at('plain'), keep: null });
    const rev = (await store.importSkillPackage({ path: null, keep: d.acquisition.acquisitionId })).revision;
    const v = store.validateImportedSkill(rev.revisionId, rev.previewDigest);
    const i = store.installImportedSkill(v.revisionId, v.previewDigest); store.enableImportedSkill(i.revisionId, book.bookId, i.previewDigest);
    const u = await store.checkImportedSkillUpdate({ skillId: rev.skillId, path: at('plain-v2-text'), keep: null });
    await store.checkImportedSkillUpdate({ skillId: rev.skillId, path: null, keep: u.acquisition.acquisitionId });
    c.skillId = rev.skillId;
    const o = await store.importSkillPackage({ path: at('other-skill'), keep: null }); await store.importSkillPackage({ path: null, keep: o.acquisition.acquisitionId });
  });
  await step('技能：由审阅存成工序', () => {
    const s = store.saveCapturedProcedure({ bookId: book.bookId, reviewRunId: c.reviewRunId, categoryIds: ['typos-and-usage'], scopeSlot: 'whole', title: '用语复核', procedureId: null });
    const versionId = s.versions[0].versionId; const p = store.previewCapturedProcedureValidation(versionId); store.enableCapturedProcedure(versionId, p.previewDigest);
  });
  await step('技能：自定义分析维度两版', () => {
    const s = store.saveCustomAnalysisDimension({ dimensionId: null, title: '人物称呼', questionTemplate: '这一部分里，人物之间怎样互相称呼？有没有前后不一？' }).dimensions[0];
    store.enableCustomAnalysisDimension(s.versions[0].versionId);
    const t = store.saveCustomAnalysisDimension({ dimensionId: s.dimensionId, title: '人物称呼（修订）', questionTemplate: '这一部分里，人物之间怎样互相称呼？请列出称呼和出处。' }).dimensions[0];
    const z = store.saveCustomAnalysisDimension({ dimensionId: null, title: '器物清单', questionTemplate: '这一部分出现了哪些器物？' }).dimensions.find((d: any) => d.title === '器物清单');
    store.stopCustomAnalysisDimension(z.versions[0].versionId); return t;
  });
  await step('模型设置：两家连接、目录、角色', async () => {
    const a = store.saveModelServiceConnection('样例连接一', null, 'ready', 'openai-platform');
    const now = new Date().toISOString();
    c.connection = a;
    try { store.cacheModelServiceModels(a, [{ id: 'gpt-5.6-luna', label: 'gpt-5.6-luna', name: 'gpt-5.6-luna' }]); } catch (e: any) { c.modelNote = e.message; }
    store.recordModelConnectionTest(a, { modelId: 'gpt-5.6-luna', credentialUpdatedAt: a.credentialUpdatedAt ?? a.updatedAt, testedAt: now, outcome: 'failed', code: 'SYNTHETIC_FAILURE', verified: 'buffered-text-only' });
    store.selectModelServiceRoute('openai-platform');
    store.saveModelServiceConnection('样例连接二', null, 'needs-attention', 'anthropic-claude');
  });
  await step('模型设置：主模型与快速模型', () => { store.selectMainRoleModel('openai-platform', 'gpt-5.6-luna'); store.selectFastRoleModel('openai-platform', 'gpt-5.6-luna'); });
  await step('搜索设置', () => {
    const p = store.saveSearchBackendCredential('search-brave', null, 'needs-attention'); store.saveSearchBackendCredential('search-brave', p.credentialReference, 'ready');
    store.saveSearchBackendCredential('search-tinyfish', null, 'ready'); store.selectSearchBackend('search-tinyfish'); store.selectSearchBackend('search-brave', 'fallback');
  });
  await step('任务：未发起的草稿', () => store.saveTaskIntentDraft({ bookId: small.bookId, draftId: null, expectedOrdinal: null, origin: 'composer-book', goal: '审阅本书', target: { kind: 'book' }, outcomeClass: 'review' }));
  await step('任务：准备好但没开始的审阅', () => finish(() => store.createReviewRunPreparationWork(book.bookId, ['typos-and-usage'], { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, policy), (id: string) => store.advanceReviewRunPreparationWork(id)));
  await step('分析反馈', () => {
    const r = store.inspectBaselineAnalysis(book.bookId).resultSetRevision;
    const item = store.inspectAnalysisFeedback(book.bookId, r.revisionId).items.find((x: any) => x.itemKey === 'entities/0');
    store.recordAnalysisFeedback({ bookId: book.bookId, revisionId: r.revisionId, itemKey: item.itemKey, itemDigest: item.digest, expectedLatestSignalId: null, judgment: 'inaccurate', reason: { choice: 'misnamed', text: null }, correction: '应为另一名称' });
  });
  await step('审阅：忽略一条发现', () => {
    const f = store.inspectReviewWorkspace(book.bookId, c.reviewRunId).run.findings.at(-1);
    store.recordReviewFindingDisposition(book.bookId, c.reviewRunId, f.findingId, '不影响理解');
  });
  await step('交付包', () => {
    for (const typeId of ['promotion-article', 'review-article', 'launch-materials']) try { store.decideProductionDocumentType({ bookId: book.bookId, typeId, notForThisBook: true }); } catch { /* 已决定 */ }
    const b = store.inspectBookDeliveryPackage(book.bookId); store.prepareBookDeliveryPackage({ bookId: book.bookId, purpose: '交社内存档', expectedContentDigest: b.content.digest });
  });
  await step('备份：开与关', async () => { const b = await store.setScheduledBackup({ enabled: true, expectedOrdinal: store.inspectScheduledBackups().ordinal }); await store.setScheduledBackup({ enabled: false, expectedOrdinal: b.ordinal }); });
  await step('返稿重导：新稿次', async () => {
    const path = join(inputRoot, 'small-returned.docx');
    await writeSyntheticDocx(path, { coreTitle: '样例书丙', paragraphs: [
      { text: '样例书丙', style: 'Title' }, { text: '第一章 码头', style: 'Heading1' }, { text: '清晨的码头上，老船工把缆绳绕了三圈，才抬头去看远处的灯塔。' },
      { text: '缆绳是新换的，麻丝里还留着桐油的气味，摸上去有些粘手。' }, { text: '这一段是作者新加的，讲码头上的早市。' }, { text: '第二章 归航', style: 'Heading1' }, { text: '老船工数了数桅杆，一根不少，这才慢慢往家里走去。' }] });
    c.returnedPath = path; await more.reimport(c, path);
  });
  await more.all(c);
  if (illustrated) await step('正文：回车拆段、退格并段', () => {
    const d = { manuscriptId: illustrated.manuscriptId, branchId: illustrated.branchId };
    const edit = (blockId: string, at: number, structure: any) => { const w = windowOf(d); return store.flushJournalEdit({ clientEditId: randomUUID(), ...d, baseRevisionId: w.revisionId, blockId, windowStartBlockId: w.blocks[0].blockId,
      baseBlockDigest: w.blocks.find((b: any) => b.blockId === blockId).digest, expectedJournalSequence: w.journalSequence, fromGrapheme: at, toGrapheme: at, insertText: '', structure }); };
    const fits = windowOf(d).blocks.filter((b: any) => b.kind === 'paragraph' && graphemes(b.text).length >= 6); const made: string[] = [];
    let last: any = Error('没有可拆的段落');
    for (const b of fits) try { const newBlockId = `blk_${randomBytes(12).toString('hex')}`; edit(b.blockId, 3, { kind: 'split', newBlockId }); made.push(b.blockId, newBlockId); if (made.length === 4) break; } catch (e) { last = e; }
    if (made.length === 0) throw last; if (made.length === 2) { const n = `blk_${randomBytes(12).toString('hex')}`; edit(made[0]!, 1, { kind: 'split', newBlockId: n }); made.unshift(made[1]!, made[1]!); made[2] = made[0] === made[1] ? fits[0].blockId : made[2]!; made[3] = n; }
    const w = windowOf(d); const into = w.blocks.find((b: any) => b.blockId === made[2]);
    edit(made[2]!, graphemes(into.text).length, { kind: 'merge', mergedBlockId: made[3], mergedBlockDigest: w.blocks.find((b: any) => b.blockId === made[3]).digest });
  });
}
