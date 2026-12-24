import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { WRITING_REQUEST } from '@old/tests/support/writing-task.js';
import * as dialogueExecution from '@old/src/service/dialogue/dialogue-execution.js';
import * as sessionLog from '@old/src/service/harness/session-log.js';
import { DEFAULT_MANUSCRIPT_EXPORT_OPTIONS } from '@old/src/shared/protocol.js';

const settle = async (c: any, started: any) => { c.owner.admitOrQueue(started.dispatchRunRecordId, started.ledger); await c.owner.whenIdle(); };
/** 只取这份回放自己写的应答，不带它所依据的上一份。 */
const own = async (c: any, name: string) => {
  const seen = new Set<string>();
  return JSON.parse(await readFile(join(c.codeRoot, 'tests/fixtures/model', `${name}.json`), 'utf8')).entries.map((e: any) => ({ attempt: null, contentDigest: null, ...e }))
    .filter((e: any) => { const key = `${e.unitOrdinal} ${JSON.parse(e.response.text).schema}`; return !seen.has(key) && Boolean(seen.add(key)); });
};
const wait = async (done: () => boolean) => { const until = Date.now() + 15_000; while (!done()) { if (Date.now() > until) throw Error('等超时'); await new Promise(r => setTimeout(r, 10)); } };

export const more: any = {
  /** 靠评估定稿的几类任务 */
  async tasks(c: any) {
    const { store, step, book, finish, policy, fixture, fixtureOf } = c;
    await step('文档：审稿意见两份，一份开草稿', async () => {
      for (const template of ['author', 'editorial']) {
        fixture.entries.refill(await own(c, 'sample1-readers-report-authored'));
        const p = await finish(() => store.createReadersReportPreparationWork(book.bookId, template, policy), (id: string) => store.advanceReadersReportPreparationWork(id));
        await settle(c, store.authorizeReadersReport(book.bookId, p.taskIntent.taskIntentId, p.planEnvelope.digest));
        const done = store.inspectReadersReport(book.bookId);
        if (done.state !== 'settled') throw Error(`审稿意见 ${done.state} ${JSON.stringify(done.run?.transitions?.at(-1) ?? done.taskOutcome)}`);
        const opened = store.createReadersReportDraft(book.bookId, done.resultSetRevision.revisionId);
        c.report = opened.readersReport.templates.find((t: any) => t.template === template).draft;
        const d = { manuscriptId: c.report.document.documentId, branchId: c.report.document.branchId };
        const section = c.windowOf(d).blocks.find((b: any) => b.kind === 'heading');
        store.setAiEditLocks({ ...d, targets: [{ kind: 'section', headingBlockId: section.blockId }], locked: true, expectedLocksDigest: store.inspectAiEditLocks(d).digest });
        if (template === 'author') store.admitReadersReportExemplar({ bookId: book.bookId, template, revisionDigest: c.report.document.versions[0].revisionDigest, expectedDecisions: 0 });
      }
    });
    await step('文档：重写评语并采纳', async () => {
      const record = store.inspectEvaluation(book.bookId, null).record;
      store.saveEvaluation({ bookId: book.bookId, recordId: record.recordId, expectedEntries: record.entries, finalize: false, content: { ...record.content,
        items: record.content.items.map((i: any, n: number) => n === 0 ? { ...i, score: 10, notRated: null, adjustment: { reasons: ['too-high'], note: null } } : i) } });
      fixture.entries.refill(await own(c, 'sample1-evaluation-rewrite-authored'));
      const p = await finish(() => store.createEvaluationRewritePreparationWork(book.bookId, record.recordId, policy), (id: string) => store.advanceEvaluationRewritePreparationWork(id));
      await settle(c, store.authorizeEvaluationRewrite(book.bookId, p.taskIntent.taskIntentId, p.planEnvelope.digest));
      const proposal = store.inspectEvaluation(book.bookId, record.recordId).rewrite.proposal;
      store.decideEvaluationRewrite(book.bookId, proposal.revisionId, 'accept');
    });
    await step('文档：写作任务并开草稿', async () => {
      fixture.entries.refill(await own(c, 'sample1-writing-authored'));
      const p = await finish(() => store.createWritingPreparationWork(book.bookId, WRITING_REQUEST, policy), (id: string) => store.advanceWritingPreparationWork(id));
      await settle(c, store.authorizeWriting(book.bookId, p.taskIntent.taskIntentId, p.planEnvelope.digest));
      store.createWritingDraft(book.bookId, store.inspectWriting(book.bookId).resultSetRevision.revisionId);
    });
    fixture.entries.refill([]);
  },
  async reimport(c: any, path: string) {
    const { store, small } = c;
    const staged = await store.stageSelectedManuscript(randomUUID(), path);
    const source = store.getBookOverview(small.bookId).records.find((r: any) => r.kind === 'source');
    const started = store.createManuscriptReimportPreparationWork(staged.draftId, staged.draftVersion, { kind: 'existing-book', bookId: small.bookId, relationship: 'reimport',
      lineage: { kind: 'verified-source-version', sourceVersionId: source.sourceVersionId }, reuseSourceVersionId: null });
    let p = store.advanceManuscriptReimportPreparationWork(started.workId); while (!p.done) p = store.advanceManuscriptReimportPreparationWork(started.workId);
    let review = p.review;
    for (;;) {
      const row = store.getReimportMappingPage(review.draftId, review.draftVersion, null).items.find((r: any) => r.verb === null);
      if (!row) break;
      const verb = row.verbs[0];
      const w = store.createReimportResolutionWork(review.draftId, review.draftVersion, row.groupId, verb);
      let q = store.advanceReimportResolutionWork(w.workId); while (!q.done) q = store.advanceReimportResolutionWork(w.workId); review = q.review;
    }
    const commit = await store.createManuscriptReimportCommitWork({ draftId: review.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest, commitId: randomUUID() });
    let r = commit.result; while (r === null) { await new Promise(x => setTimeout(x, 5)); r = (await store.advanceManuscriptReimportCommitWork(commit.workId)).result; }
    return r;
  },
  async all(c: any) {
    const { store, step, book, small, finish, policy, fixture, fixtureOf, inputRoot, windowOf, graphemes } = c;
    await step('技能：运行一次自定义分析维度', async () => {
      const d = store.saveCustomAnalysisDimension({ dimensionId: null, title: '单元开篇', questionTemplate: '这一部分以什么方式开篇？' }).dimensions.find((x: any) => x.title === '单元开篇');
      fixture.entries.refill(await own(c, 'sample1-custom-analysis-authored'));
      const p = store.prepareCustomAnalysis({ bookId: book.bookId, dimensionId: d.dimensionId, update: null }, policy);
      const t = store.inspectAnalysisTask(book.bookId, p.taskIntentId);
      const a = store.authorizeBaselineAnalysis(book.bookId, p.taskIntentId, t.planEnvelope.digest);
      c.owner.admitAndDispatch(a.dispatchRunRecordId, a.ledger); await c.owner.whenIdle(); fixture.entries.refill([]);
    });
    await step('对话：就选段提问，转成修改建议', async () => {
      const fx = await fixtureOf('sample1-dialogue'); const answers = [...fx.entries.values()];
      const entries = new Map(fx.entries); const get = entries.get.bind(entries);
      (entries as any).get = (key: string) => get(key) ?? (key.includes('#') ? undefined : { ...answers[0], requestDigest: key.split(':')[1] });
      const o = new (dialogueExecution as any).DialogueExecutionOwner({ requestGovernor: c.requestGovernor, records: store, fixture: { ...fx, entries }, sessionLogRoot: join(c.dataRoot, (sessionLog as any).HARNESS_SESSION_LOG_DIRECTORY), live: null, answerHold: null });
      try {
        const d = { manuscriptId: small.manuscriptId, branchId: small.branchId }; const w = windowOf(d); const b = w.blocks.find((x: any) => x.kind === 'paragraph' && graphemes(x.text).length >= 25);
        const turn = store.askAboutSelection(small.bookId, { question: '这段的叙述视角是否一致？', selection: { ...d, windowStartBlockId: w.blocks[0].blockId, baseRevisionId: w.revisionId, expectedJournalSequence: w.journalSequence,
          blockId: b.blockId, baseBlockDigest: b.digest, fromGrapheme: 2, toGrapheme: 12, selectedText: graphemes(b.text).slice(2, 12).join('') } });
        o.begin(turn);
        const at = () => store.inspectDialogue(small.bookId, turn.dialogueId, 0, (id: string) => o.liveText(id)).attempts.at(-1);
        await wait(() => at().state !== 'answering');
        if (at().state !== 'completed' && at().state !== 'answered') throw Error(`对话 ${at().state} ${at().causeCode}`);
        store.convertDialogueToChangeSuggestion(small.bookId, { dialogueId: turn.dialogueId, attemptId: turn.attemptId, proposedText: '（对话里改出的写法）', rationale: '来自提问。' });
        store.promoteAnswerToTaskIntentDraft({ bookId: small.bookId, dialogueId: turn.dialogueId, attemptId: turn.attemptId });
      } finally { await o.dispose(); }
    });
    await step('导出 Word 的回执（不导入）', async () => {
      const options = DEFAULT_MANUSCRIPT_EXPORT_OPTIONS as any; const target = { kind: 'current' }; const destination = join(inputRoot, '导出.docx');
      const r = await store.reviewManuscriptExport({ bookId: small.bookId, target, options }, true);
      const p = await store.prepareManuscriptExport({ bookId: small.bookId, target, options, destination, revisionId: r.target.revisionId, reviewDigest: r.reviewDigest }, true);
      await store.approveManuscriptExport({ bookId: small.bookId, preparationId: p.preparationId }, true);
    });
    await step('导出整库包（不导入）', async () => { const p = await store.prepareDatabaseExport(join(inputRoot, '整库.ai7db'), true); await store.approveDatabaseExport(p.preparationId, true); });
    await step('开发建议（不做的功能）', async () => {
      const p = store.saveDeveloperProposal({ proposalId: null, title: '图注核对', missingCapability: '核对图注与正文是否一致。', affectedProcedure: '', direction: '', pluginCandidate: '' });
      await store.writeDeveloperProposalFile(p.versions[0].proposalVersionId, join(inputRoot, '开发建议.md'));
    });
    await step('审阅：本机检查，带本书术语', async () => {
      const options = { punctuation: 'off', numerals: 'off', publication: 'unknown', numeralRules: [], numeralsConfirmed: false, excludedRanges: [], doubledEllipsisBlockIds: [],
        tables: { characters: false, variantWords: true, houseWordList: null, bookTerms: [{ kind: 'place', preferred: '渡口', variants: ['码头'] }, { kind: 'person', preferred: '样例正名', variants: ['样例异称'] }] } };
      const p = await finish(() => store.createReviewRunPreparationWork(small.bookId, ['local-text-check'], { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, policy, null, [], null, null, null, options),
        (id: string) => store.advanceReviewRunPreparationWork(id));
      store.authorizeReviewRun(small.bookId, p.run.reviewRunId, [{ categoryId: 'local-text-check', planEnvelopeDigest: p.run.localCheck.planDigest }]);
      await c.driver.drive(p.run.reviewRunId);
      const done = store.inspectReviewWorkspace(small.bookId, p.run.reviewRunId);
      if (done.run.findings.length === 0 || done.localBookTerms.length !== 2) throw Error('本书术语没有起作用');
    });
    if (store.standardTables) await step('规则：本社导入的字表两版', async () => {
      const row = (recommended: string, discouraged: string[]) => ({ recommended, discouraged, rank: null, condition: null, source: null, strength: 'house', status: 'applied', reviewNote: null, sourceText: null });
      const path = join(inputRoot, '本社异形词.json');
      const save = async (entries: any[], tableId?: string) => { await writeFile(path, JSON.stringify({ schema: 'ai7.standard-table/1', name: '本社异形词（自拟）', kind: 'word-forms', entries }));
        const v = await store.standardTables.previewStandardTableImport({ path, ...(tableId ? { tableId } : {}) }); return store.standardTables.commitStandardTableImport({ previewId: v.previewId }); };
      const first = await save([row('灯塔', ['灯搭'])]); await save([row('灯塔', ['灯搭']), row('缆绳', ['揽绳'])], first.table.tableId);
      const own = store.standardTables.inspectStandardTables().tables.filter((t: any) => t.origin === 'preinstalled');
      store.standardTables.setStandardTableEnabled({ tableId: own[0].tableId, enabled: false });
      const words = own.find((t: any) => t.kind === 'word-forms');
      await store.standardTables.saveStandardTable({ tableId: words.tableId, expectedVersionId: words.currentVersionId ?? words.versionId ?? words.current?.versionId, edits: [{ position: null, row: row('风灯', ['风镫']) }] });
    });
    await step('书系：待定条目改稿', () => {
      const k = store.inspectSeries(c.seriesId).knowledge.candidates[0];
      store.editSeriesKnowledgeCandidate({ seriesId: c.seriesId, candidateId: k.candidateId, expectedVersion: k.version ?? 1, target: { kind: 'new', subject: '灯塔', knowledgeClass: 'places' }, content: '在码头外海的礁石上。' });
    });
  },
};
