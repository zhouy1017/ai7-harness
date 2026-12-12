import { recordLibraryUse } from '../../src/renderer/library-materials.js';
import { describe, expect, it } from 'vitest';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { nextIndexPollDelay, startsWaiting } from '../../src/renderer/library-materials.js';
import {
  LIBRARY_EMPTY,
  LIBRARY_HOUSE_CONSEQUENCE,
  eligibilityChoiceLabel,
  libraryAttributionLine,
  libraryBytes,
  libraryDecisionLine,
  libraryEligibilityLine,
  libraryPreviewFacts,
  libraryPreviewHeading,
  libraryReferenceLine,
  libraryUseRecorded,
  librarySourceLine,
  MATERIAL_INDEX_LAYERS,
  MATERIAL_INDEX_NEEDS_DEPENDENCY,
  materialAnchorLabel,
  materialParagraphAnchorLabel,
  materialVectorResultsHeading,
  materialIndexCompletedReason,
  materialIndexLayerLine,
  materialIndexStateLine,
  materialSegmentsHeading,
  artifactLine,
  EXEMPLAR_READERS_REPORT_ADMIT,
  EXEMPLAR_READERS_REPORT_PINS,
  EXEMPLAR_READERS_REPORT_STATUS,
  readersReportExemplarAdmission,
  readersReportExemplarFacts,
  exemplarAttribution,
  exemplarDesignation,
  exemplarFacts,
  exemplarTitle,
  exemplarKind,
  exemplarSkippedNote,
  GUIDELINE_CANCEL,
  GUIDELINE_CONFIRM,
  GUIDELINE_IMPORT,
  KNOWLEDGE_BASE_TAB_VIEWS,
  visibleKnowledgeBaseTabs,
  guidelineAppliedBy,
  guidelineCitations,
  guidelineFixedStatement,
  guidelineImported,
  guidelineMergedVersionLine,
  guidelineMergedVersionsMore,
  guidelineMergedVersionsSummary,
  guidelineOlderBooks,
  guidelinePreviewChanges,
  guidelinePreviewHeading,
  guidelineVersionLine,
  guidelineVersionPill,
} from '../../src/renderer/knowledge-base-labels.js';
import { MAX_GUIDELINE_CLAUSES, parseGuidelineClauses } from '../../src/service/review-guidelines.js';
import type { LibraryMaterialProjection, MaterialIndexProjection, MaterialTranslationProjection, ReviewGuidelineVersionProjection } from '../../src/shared/protocol.js';

const UNBUILT: MaterialIndexProjection = {
  state: 'queued', reason: null, builtAt: null, digest: null, metadata: null, translation: null,
  layers: { original: 'complete', metadata: 'pending', text: 'pending', recognition: 'not-needed', translation: 'pending', segments: 'pending' },
};

// Unit suite for 知识库's words (Issue #427, plan slice S79a; editor-surfaces §8.4, V2-UX-KB-001 to KB-010) and the reading
// of a guideline file's numbered clauses (KB-003).

describe('知识库', () => {
  it('names its ten classes in the specification\'s order, and says which arrive later', () => {
    expect(KNOWLEDGE_BASE_TAB_VIEWS.map((view) => view.label)).toEqual(['审阅规范文件', '字表与词表', '评估方案', '工序与规则', '技能库', '社级编辑记忆', '范例', '资料库', '本社词表', '外部来源留存']);
    expect(KNOWLEDGE_BASE_TAB_VIEWS.filter((view) => view.pending === null).map((view) => view.tab)).toEqual(['guidelines', 'standard-tables', 'evaluation', 'rules', 'skills', 'memory', 'exemplars', 'library', 'house-words']);
    // 技能库 is an ordinary editor's page (Issue #1772, K3).
    expect(visibleKnowledgeBaseTabs(false).map((view) => view.tab)).toEqual(['guidelines', 'standard-tables', 'skills', 'memory', 'exemplars', 'library', 'house-words']);
    expect(visibleKnowledgeBaseTabs(true)).toEqual(KNOWLEDGE_BASE_TAB_VIEWS);
    for (const view of KNOWLEDGE_BASE_TAB_VIEWS) {
      expect(view.holds.length).toBeGreaterThan(0);
      if (view.pending !== null) expect(view.pending.startsWith('尚未提供')).toBe(true);
    }
    // 范例 keeps the Owner's default and 资料库 its gate, as the specification states them.
    expect(KNOWLEDGE_BASE_TAB_VIEWS.find((view) => view.tab === 'library')!.holds).toContain('任务');
  });

  it('says 审阅规范文件 in the editor\'s words: the version and issuer, its use, the Books on an older one, and each version', () => {
    expect([GUIDELINE_IMPORT, GUIDELINE_CONFIRM, GUIDELINE_CANCEL]).toEqual(['导入新版本…', '确认导入', '取消']);
    expect(guidelineVersionPill({ currentOrdinal: 2, issuer: '本社' })).toBe('第 2 版 · 本社');
    expect(guidelineAppliedBy({ appliedBy: [{ categoryId: 'a', label: '错别字与规范用语' }, { categoryId: 'b', label: '体例与格式' }] })).toBe('用于：错别字与规范用语、体例与格式');
    expect(guidelineOlderBooks({ olderVersionBooks: [], olderVersionBookCount: 0, currentOrdinal: 2 })).toBeNull();
    expect(guidelineOlderBooks({ olderVersionBooks: [{ bookId: 'x', bookTitle: '甲书', ordinal: 1, merged: false }], olderVersionBookCount: 1, currentOrdinal: 3 }))
      .toBe('还在用旧版：《甲书》第 1 版；这些书新准备的审阅会按第 3 版；已准备的审阅仍用原版本。');
    // Past the Books it names, the line says how many there are.
    expect(guidelineOlderBooks({
      olderVersionBooks: [{ bookId: 'x', bookTitle: '甲书', ordinal: 1, merged: false }, { bookId: 'y', bookTitle: '乙书', ordinal: 2, merged: false }],
      olderVersionBookCount: 14, currentOrdinal: 3,
    })).toBe('还在用旧版：《甲书》第 1 版、《乙书》第 2 版 等 14 本书；这些书新准备的审阅会按第 3 版；已准备的审阅仍用原版本。');
    // A Book merged here that was reviewed under a version it brought says so (Issue #434 review).
    expect(guidelineOlderBooks({ olderVersionBooks: [{ bookId: 'z', bookTitle: '丙书', ordinal: 4, merged: true }], olderVersionBookCount: 1, currentOrdinal: 2 }))
      .toBe('还在用旧版：《丙书》随图书带来的第 4 版；这些书新准备的审阅会按第 2 版；已准备的审阅仍用原版本。');
    // A document AI7 fixes says why it takes no house version; one whose clauses the categories read says nothing.
    expect(guidelineFixedStatement({ use: 'clauses', appliedBy: [{ categoryId: 'a', label: '错别字与规范用语' }] })).toBeNull();
    expect(guidelineFixedStatement({ use: 'leads', appliedBy: [{ categoryId: 'p', label: '情节逻辑与前后一致' }] }))
      .toBe('「情节逻辑与前后一致」把基线分析里的线索变成批注，不按这里的条款找问题。这是 AI7 的固定说明，不能导入新版本。');
    // 0.7.9 wording follow-up: an ordinary editor reads 事实核查规则; developer mode keeps the document's own name.
    setTechnicalLayerVisible(false);
    expect(guidelineFixedStatement({ use: 'factual-kind', appliedBy: [{ categoryId: 'f', label: '事实核查' }] }))
      .toBe('「事实核查」按 AI7 固定的事实核查规则执行，不读取这里的条款。这是 AI7 的固定说明，不能导入新版本。');
    setTechnicalLayerVisible(true);
    expect(guidelineFixedStatement({ use: 'factual-kind', appliedBy: [{ categoryId: 'f', label: '事实核查' }] }))
      .toBe('「事实核查」按 AI7 固定的事实核查契约执行，不读取这里的条款。这是 AI7 的固定说明，不能导入新版本。');
    expect([guidelineCitations(0), guidelineCitations(4)]).toEqual(['未被引用', '被引用 4 次']);
    const version = (overrides: Partial<ReviewGuidelineVersionProjection>): ReviewGuidelineVersionProjection => ({
      ordinal: 1, issuer: 'AI7 内置默认', versionId: null, recordedAt: null, source: null, clauseCount: 4, digest: 'a'.repeat(64), usedByCount: 0, usedBy: [], ...overrides,
    });
    expect(guidelineVersionLine(version({}), () => 'T')).toBe('第 1 版 · AI7 内置默认 · 内置 · 4 条 · 还没有审阅用过');
    expect(guidelineVersionLine(version({
      ordinal: 2, issuer: '本社', recordedAt: '2026-09-25T00:00:00.000Z', clauseCount: 5,
      source: { displayName: '本社文字规范.docx', format: 'docx', sha256: 'b'.repeat(64), bytes: 10 },
      usedByCount: 1, usedBy: [{ bookId: 'x', bookTitle: '甲书', reviewRunId: 'r', reviewOrdinal: 2, createdAt: '2026-09-25T00:00:00.000Z' }],
    }), () => '9月25日 08:00')).toBe('第 2 版 · 本社 · 导入于 9月25日 08:00 · 本社文字规范.docx · 5 条 · 用于 《甲书》第 2 次审阅');
    // Past the reviews it names, the line says how many used the version and names the latest.
    expect(guidelineVersionLine(version({
      usedByCount: 12, usedBy: [
        { bookId: 'x', bookTitle: '甲书', reviewRunId: 'r2', reviewOrdinal: 7, createdAt: '2026-09-25T00:00:00.000Z' },
        { bookId: 'y', bookTitle: '乙书', reviewRunId: 'r1', reviewOrdinal: 3, createdAt: '2026-09-24T00:00:00.000Z' },
      ],
    }), () => 'T')).toBe('第 1 版 · AI7 内置默认 · 内置 · 4 条 · 用于 12 次审阅，最近：《甲书》第 7 次审阅、《乙书》第 3 次审阅');
    // A version merged Books brought, read-only, with the reviews that used it (Issue #434 review).
    expect(guidelineMergedVersionsSummary(2)).toBe('随合并的图书带来的版本（2，只读）');
    expect(guidelineMergedVersionLine({
      ordinal: 3, issuer: '本社', title: '文字规范条款', clauses: [{ number: 1, text: '一' }, { number: 2, text: '二' }], digest: 'd'.repeat(64),
      clauseCount: 2, clausePage: 0, clausePages: 1,
      usedByCount: 1, usedBy: [{ bookId: 'z', bookTitle: '丙书', reviewRunId: 'r', reviewOrdinal: 1, createdAt: '2026-09-25T00:00:00.000Z' }],
    })).toBe('第 3 版 · 本社 · 2 条 · 随图书带来 · 用于 《丙书》第 1 次审阅');
    expect(guidelineMergedVersionsMore(10, 12)).toBe('只列出 10 个，共 12 个。');
    expect(guidelinePreviewHeading({ ordinal: 2, title: '文字规范条款' })).toBe('将导入为《文字规范条款》第 2 版');
    expect(guidelinePreviewChanges({
      source: { displayName: '规范.txt', format: 'text', sha256: 'c'.repeat(64), bytes: 3 }, currentOrdinal: 1,
      changes: { changed: 2, added: 1, removed: 0 }, clauseCount: 1,
    })).toBe('规范.txt · 1 条 · 与第 1 版相比：改动 2 条，新增 1 条，删去 0 条');
    expect(guidelineImported('文字规范条款', 2)).toBe('已导入《文字规范条款》第 2 版；新准备的审阅按第 2 版；已准备的审阅仍用原版本。');
  });
});

describe('范例 (Issue #427, S79b)', () => {
  it('names a published Book\'s attribution and each exemplar with its version, delivery, arrival and eligibility', () => {
    expect(exemplarAttribution({ authors: ['作者甲', '作者丙'], editors: [] })).toBe('作者：作者甲、作者丙 · 责编：未填写');
    // Which designation the time is — a Book set as a 发稿版本 twice reads its second — and a 撤回 that holds it.
    expect(exemplarDesignation({ designatedAt: 'x', publicationOrdinal: 2, withdrawn: false }, () => '9月25日')).toBe('第 2 次设为发稿版本于 9月25日');
    expect(exemplarDesignation({ designatedAt: 'x', publicationOrdinal: 1, withdrawn: true }, () => '9月25日'))
      .toBe('第 1 次设为发稿版本于 9月25日 · 已在 AI7 内撤回；之后交付的衍生稿件，另设发稿版本后才归入');
    const exemplar = {
      documentId: 'd', typeId: 'news-release', typeLabel: '新闻稿', version: 3, revisionId: 'r', revisionDigest: 'a'.repeat(64),
      deliveredTo: '编辑部', deliveredAt: 't1', archivedAt: 't2', earlierVersionCount: 2, earlierVersions: [1, 2], eligibility: 'house-only' as const,
    };
    expect(exemplarFacts(exemplar, (iso) => iso)).toBe('版本 3 · 交付给编辑部于 t1 · 归入于 t2 · 此前还交付过版本 1、2');
    expect(exemplarFacts({ ...exemplar, earlierVersionCount: 0, earlierVersions: [] }, (iso) => iso)).toBe('版本 3 · 交付给编辑部于 t1 · 归入于 t2');
    // Past the versions it names, the line says how many there were.
    expect(exemplarFacts({ ...exemplar, version: 14, earlierVersionCount: 12, earlierVersions: [12, 13] }, (iso) => iso))
      .toBe('版本 14 · 交付给编辑部于 t1 · 归入于 t2 · 此前还交付过 12 个版本，最近的是版本 12、13');

    expect(exemplarTitle({ bookTitle: '甲书' }, exemplar)).toBe('《甲书》新闻稿');
    expect(exemplarTitle({ bookTitle: '甲书' }, { ...exemplar, title: '新闻稿' })).toBe('《甲书》新闻稿');
    expect(exemplarTitle({ bookTitle: '甲书' }, { ...exemplar, title: '新书发布会' })).toBe('新书发布会');
    expect(exemplarKind(exemplar)).toBe('衍生稿件 · 新闻稿');

    expect(exemplarKind({ typeId: 'readers-report-author', typeLabel: '审稿意见 · 给作者的修改意见' })).toBe('审稿意见 · 给作者的修改意见');
    expect(KNOWLEDGE_BASE_TAB_VIEWS.find((view) => view.tab === 'exemplars')?.holds).toContain('不含图书原稿');
    // A damaged imported version is named by Book and document type as 写作任务 names it, and skipped (Issue #800).
    expect(exemplarSkippedNote(['以前出版的测试图书 · 新闻稿'])).toBe('另有 1 份范例记录已损坏，无法读取：《以前出版的测试图书 · 新闻稿》');
    expect(exemplarSkippedNote(['甲书 · 新闻稿', '乙书 · 审稿意见']))
      .toBe('另有 2 份范例记录已损坏，无法读取：《甲书 · 新闻稿》、《乙书 · 审稿意见》');
  });

  it('offers a Book\'s 审稿意见 at the version 图书交付包 pins, under 仅本社, and says where its admission stands (Issue #429)', () => {
    const offered = {
      template: 'author' as const, typeId: 'readers-report-author', typeLabel: '审稿意见 · 给作者的修改意见', documentId: 'd', version: 2,
      revisionId: 'r', revisionDigest: 'b'.repeat(64), savedAt: 't1', pin: 'designation' as const, eligibility: 'house-only' as const,
      admission: { state: 'offered' as const, admittedAt: null, decisions: 0 },
    };
    expect(readersReportExemplarFacts(offered, (iso) => iso))
      .toBe('版本 2 · 保存于 t1 · 设为发稿版本时的最新一版');
    expect(readersReportExemplarFacts({ ...offered, pin: 'later', admission: { state: 'admitted', admittedAt: 't2', decisions: 1 } }, (iso) => iso))
      .toBe('版本 2 · 保存于 t1 · 发稿版本设定后才起草，按现在的最新一版');
    expect(readersReportExemplarAdmission(offered.admission, (iso) => iso)).toBe('尚未归入：由你决定是否归入范例');
    expect(readersReportExemplarAdmission({ state: 'admitted', admittedAt: 't2', decisions: 1 }, (iso) => iso)).toBe('已归入于 t2');
    expect(readersReportExemplarAdmission({ state: 'superseded', admittedAt: null, decisions: 1 }, (iso) => iso)).toBe('此前归入的是另一版；这一版尚未归入');
    expect(EXEMPLAR_READERS_REPORT_PINS).toEqual({ designation: '设为发稿版本时的最新一版', later: '发稿版本设定后才起草，按现在的最新一版' });
    expect(EXEMPLAR_READERS_REPORT_ADMIT).toBe('归入本社范例');
    expect(EXEMPLAR_READERS_REPORT_STATUS).toEqual({ admitting: '正在归入范例…', admitted: '审稿意见已归入范例', failed: '无法归入范例。' });
  });
});

describe('工序与规则' + "'s expert 工序 (Issue #427, S79d)", () => {
  it('names each pre-installed 工序 by what it does, its version, its use and its stages, and the artifact in its own words', () => {
    // The 方案 in the house's words, 本社方案 vN, in its lifecycle; no identifier of the carrier's.
    const artifact = { title: '本社方案', revision: 2, state: 'installed' as const, enabledBooks: 2 };
    expect(artifactLine(artifact)).toBe('本社方案 v2 · 已安装 · 已为 2 本书启用');
    expect(artifactLine({ ...artifact, enabledBooks: 0 })).toBe('本社方案 v2 · 已安装 · 还没有图书启用');
    expect(artifactLine({ ...artifact, revision: null, state: 'available-to-install' })).toBe('本社方案 · 可获取 · 尚未安装');
    expect(artifactLine({ ...artifact, state: 'unavailable-needs-attention' })).toBe('本社方案 v2 · 不可用 · 需要处理');
  });

  it('says a 资料库 item in the editor\'s words: what arrived, where it belongs, its eligibility, and whose Tasks may list it', async () => {
    const instant = (iso: string): string => `〔${iso.slice(0, 10)}〕`;
    const source = { displayName: 'sample1.docx', format: 'DOCX' as const, bytes: 29_550, sha256: 'a'.repeat(64) };
    expect([libraryBytes(512), libraryBytes(29_550), libraryBytes(5 * 1024 * 1024), libraryBytes(3 * 1024 * 1024 * 1024)])
      .toEqual(['512 字节', '28.9 KB', '5.0 MB', '3.00 GB']);
    expect(libraryPreviewHeading({ source })).toBe('放入资料库：sample1.docx');
    expect(libraryPreviewFacts({ source })).toBe('Word · 28.9 KB · 原文件保持不变');
    const pending: LibraryMaterialProjection = {
      materialId: 'm', title: '样书一', kind: 'book', source, recordedAt: '2026-09-25T01:00:00.000Z', digest: 'b'.repeat(64),
      attribution: null, eligibility: null, eligibilityReset: false, reference: { state: 'pending' }, decisionCount: 0, decisions: [],
      index: UNBUILT,
    };
    expect(librarySourceLine(pending, instant)).toBe('sample1.docx · Word · 28.9 KB · 放入于 〔2026-09-25〕');
    expect([libraryAttributionLine(pending), libraryEligibilityLine(pending), libraryReferenceLine(pending)])
      .toEqual(['尚未定给谁用', '尚未定', '还不能参考：先选给谁用']);
    const book = { ...pending, attribution: { scope: 'book' as const, bookId: 'b', bookTitle: '甲书', decidedAt: '2026-09-25T02:00:00.000Z' } };
    const deferred = { ...book, eligibility: { reasonHasMore: false, ordinal: 2, choice: 'deferred' as const, bookTitle: null, reason: null, decidedAt: '2026-09-25T03:00:00.000Z' } };
    expect([libraryAttributionLine(book), libraryEligibilityLine(deferred), libraryReferenceLine(deferred)])
      .toEqual(['《甲书》', '稍后决定', '暂不使用']);
    const own = {
      ...book,
      eligibility: { reasonHasMore: false, ordinal: 2, choice: 'book' as const, bookTitle: '甲书', reason: '责编确认', decidedAt: '2026-09-25T03:00:00.000Z' },
      reference: { state: 'available' as const, scope: 'book' as const, bookTitle: '甲书' },
    };
    expect([libraryEligibilityLine(own), libraryReferenceLine(own)]).toEqual(['仅纳入《甲书》（说明：责编确认）', '《甲书》的任务可参考']);
    const house = {
      ...pending,
      attribution: { scope: 'house' as const, decidedAt: '2026-09-25T02:00:00.000Z' },
      eligibility: { reasonHasMore: false, ordinal: 2, choice: 'house' as const, bookTitle: null, reason: null, decidedAt: '2026-09-25T03:00:00.000Z' },
      reference: { state: 'available' as const, scope: 'house' as const },
    };
    expect([libraryAttributionLine(house), libraryEligibilityLine(house), libraryReferenceLine(house)])
      .toEqual(['本社', '纳入本社经验', '本社可参考']);
    // #1552: standing state × answer. Reconfirming reference access preserves learning choices and notes. 暂不使用 is its own
    // decision (Issue #1671; 0.7.9 review BUG-03): sent for every item it does not already stand on — a new one with no
    // attribution and one left for later included, which the page used to answer with nothing — and never sent twice.
    const eligibility = (choice: 'book' | 'house' | 'excluded' | 'deferred') => ({ ...own.eligibility, choice });
    const notUsed = { decidedAt: '2026-09-25T04:00:00.000Z' };
    expect([libraryReferenceLine({ ...pending, notUsed }), libraryUseRecorded({ ...pending, notUsed }, false)])
      .toEqual(['暂不使用', '「样书一」的使用范围没有变化：暂不使用。']);
    const states: Array<[LibraryMaterialProjection, string[][]]> = [
      [pending, [['A', 'eb'], ['B', 'eb'], ['H', 'eh'], ['nu']]],
      [{ ...pending, notUsed }, [['A', 'eb'], ['B', 'eb'], ['H', 'eh'], []]],
      [house, [['A', 'eb'], ['B', 'eb'], [], ['nu']]],
      [{ ...house, eligibility: eligibility('deferred'), reference: { state: 'pending' } }, [['A', 'eb'], ['B', 'eb'], ['eh'], ['nu']]],
      [{ ...house, eligibility: eligibility('deferred'), reference: { state: 'pending' }, notUsed }, [['A', 'eb'], ['B', 'eb'], ['eh'], []]],
      [{ ...book, decisionCount: 10 }, [['eb'], ['B', 'eb'], ['H', 'eh'], ['nu']]],
      [own, [[], ['B', 'eb'], ['H', 'eh'], ['nu']]],
      [{ ...own, eligibility: eligibility('excluded') }, [[], ['B', 'eb'], ['H', 'eh'], ['nu']]],
      [{ ...own, eligibility: eligibility('house') }, [[], ['B', 'eb'], ['H', 'eh'], ['nu']]],
      [{ ...own, eligibility: eligibility('deferred'), reference: { state: 'pending' } }, [['eb'], ['B', 'eb'], ['H', 'eh'], ['nu']]],
    ];
    const decisions = {
      A: { kind: 'attribution', attribution: { scope: 'book', bookId: 'b' } },
      B: { kind: 'attribution', attribution: { scope: 'book', bookId: 'other' } },
      H: { kind: 'attribution', attribution: { scope: 'house' } },
      eb: { kind: 'eligibility', choice: 'book', reason: null },
      eh: { kind: 'eligibility', choice: 'house', reason: null },
      nu: { kind: 'not-used' },
    } as const;
    for (const [start, expected] of states) for (const [index, answer] of ['book:b', 'book:other', 'house', 'deferred'].entries()) {
      const calls: unknown[] = [];
      let current = { ...start, decisionCount: 10 };
      const initial = current;
      const result = await recordLibraryUse({ decideLibraryMaterial: async (request) => {
        calls.push(request);
        const decision = request.decision;
        current = { ...current, decisionCount: current.decisionCount + 1 };
        const { notUsed: _stood, ...kept } = current;
        if (decision.kind === 'attribution') current = { ...kept,
          attribution: decision.attribution.scope === 'house' ? { scope: 'house', decidedAt: '' } : { ...decision.attribution, bookTitle: '甲书', decidedAt: '' }, eligibility: null };
        else if (decision.kind === 'eligibility') current = { ...kept, eligibility: { ...own.eligibility, choice: decision.choice, reason: decision.reason } };
        else current = { ...current, notUsed, reference: { state: 'pending' }, eligibility: current.attribution === null ? null : eligibility('deferred') };
        return current;
      } }, initial, answer, () => {});
      expect(calls).toEqual(expected[index]!.map((key, offset) => ({ materialId: 'm', expectedDecisions: 10 + offset, decision: decisions[key as keyof typeof decisions] })));
      if (expected[index]!.length === 0) expect(result).toBe(initial);
      const recorded = expected[index]!.length !== 0;
      const expectedStatus = recorded ? `已记录「样书一」的决定：${libraryReferenceLine(result)}。` : `「样书一」的使用范围没有变化：${libraryReferenceLine(start)}。`;
      expect(libraryUseRecorded(result, recorded)).toBe(expectedStatus);
      if (answer === 'deferred') expect([result.notUsed, libraryReferenceLine(result)]).toEqual([notUsed, '暂不使用']);
    }
    // The choices as LEARN-004 to LEARN-006 name them, and the wider one's consequence said where it is chosen.
    expect((['book', 'house', 'excluded', 'deferred'] as const).map((choice) => eligibilityChoiceLabel(choice, '甲书')))
      .toEqual(['仅纳入《甲书》', '纳入本社经验', '明确排除', '稍后决定']);
    expect(LIBRARY_HOUSE_CONSEQUENCE).toBe('纳入本社经验：本社以后的图书都可能从它学习。');
    expect(LIBRARY_EMPTY).toContain('任务');
    // Each decision on record, by its ordinal, what it decided, who and when.
    expect(libraryDecisionLine({ ordinal: 1, recordedAt: '2026-09-25T02:00:00.000Z', decision: { kind: 'attribution', scope: 'book', bookId: 'b', bookTitle: '甲书' } }, instant))
      .toBe('第 1 条 · 给谁用：《甲书》 · 本机编辑 · 〔2026-09-25〕');
    expect(libraryDecisionLine({ ordinal: 2, recordedAt: '2026-09-25T03:00:00.000Z', decision: { kind: 'eligibility', reasonHasMore: false, choice: 'excluded', bookTitle: null, reason: '版权未清' } }, instant))
      .toBe('第 2 条 · 是否可用于学习：明确排除（说明：版权未清） · 本机编辑 · 〔2026-09-25〕');
  });
});

describe('资料索引 in the editor\'s words (Issue #428, S80a; KB-009)', () => {
  const lines = (index: MaterialIndexProjection): string[] => MATERIAL_INDEX_LAYERS.map((layer) => materialIndexLayerLine(index, layer));

  it('says every layer waits while the index waits, and what is never provided says so from the start', () => {
    expect(materialIndexStateLine(UNBUILT)).toBe('等待建立索引');
    expect(materialIndexStateLine({ ...UNBUILT, state: 'indexing' })).toBe('正在本机建立索引…');
    expect(lines(UNBUILT)).toEqual(['已原样保存在本机', '等待建立索引', '等待建立索引', '不需要：文件里就是文字', '等待提取全文', '等待提取全文']);
    expect(lines({ ...UNBUILT, state: 'indexing' })[2]).toBe('正在建立…');
    // A PDF waits for its text before recognition can be said needed or not (Issue #892).
    expect(materialIndexLayerLine({ ...UNBUILT, layers: { ...UNBUILT.layers, recognition: 'pending' } }, 'recognition')).toBe('等待建立索引');
    expect(MATERIAL_INDEX_NEEDS_DEPENDENCY).toBe('未提供（需要本地依赖）');
  });

  it('states a complete index layer by layer, with the anchors as positions, its six layers, and 来源译文 made on request (Issue #892)', () => {
    const complete: MaterialIndexProjection = {
      state: 'complete', reason: null, builtAt: '2026-10-09T01:00:00.000Z', digest: 'c'.repeat(64),
      metadata: { documentTitle: '样书', language: 'zh', paragraphs: 12, headings: 2, sentences: 40, characters: 900, pages: null },
      translation: null,
      layers: { original: 'complete', metadata: 'complete', text: 'complete', recognition: 'not-needed', translation: 'not-needed', segments: 'complete' },
    };
    expect(materialIndexStateLine(complete)).toBe('已在本机建好');
    expect(lines(complete)).toEqual([
      '已原样保存在本机',
      '中文 · 12 段 · 2 个标题 · 文件自带标题「样书」',
      '已提取 900 字',
      '不需要：文件里就是文字',
      '不需要：中文资料',
      '12 段 · 40 句；每句可按「第 n 段第 m 句」引用（这种格式没有页码，锚点是位置）',
    ]);
    // 相似段落检索 is no layer and has nothing to build (R5-F2c): the six layers, and no line names a build, a vector or 设置.
    expect(MATERIAL_INDEX_LAYERS).toEqual(['original', 'metadata', 'text', 'recognition', 'translation', 'segments']);
    expect(lines(complete).join('\n')).not.toMatch(/构建|向量|设置/u);
    // A non-Chinese item's 来源译文: offered, and said not admitted exactly as the policy says; made; part made with why.
    const translation: MaterialTranslationProjection = { state: 'not-built', translated: 0, total: 12, model: null, request: { available: false, reason: '当前策略未开放来源译文' }, lastFailure: null };
    const english: MaterialIndexProjection = {
      ...complete, metadata: { ...complete.metadata!, language: 'other' as const, documentTitle: null }, translation,
      layers: { ...complete.layers, translation: 'not-built' as const },
    };
    expect(lines(english).slice(1, 5)).toEqual(['非中文 · 12 段 · 2 个标题', '已提取 900 字', '不需要：文件里就是文字', '未生成：非中文资料可以「生成来源译文」（每次至多 1,000 段）']);
    const translationLine = (state: MaterialTranslationProjection['state'], change: Partial<MaterialTranslationProjection>): string =>
      materialIndexLayerLine({ ...english, translation: { ...translation, ...change, state }, layers: { ...english.layers, translation: state } }, 'translation');
    expect(translationLine('building', { translated: 5 })).toBe('正在生成… 已译 5 / 12 段');
    expect(translationLine('complete', { translated: 12, model: 'deepseek-v4-flash' })).toBe('已生成 12 段（deepseek-v4-flash）；译文只供对照，不替换原文');
    expect(translationLine('partial', { translated: 5, lastFailure: '模型给出的来源译文没有与原文逐段对齐；这一批没有记录任何译文。' }))
      .toBe('已生成 5 / 12 段；模型给出的来源译文没有与原文逐段对齐；这一批没有记录任何译文。');
    expect(translationLine('not-built', { lastFailure: '结果待确认' })).toBe('未生成：结果待确认');
    expect(materialIndexLayerLine({ ...complete, metadata: { ...complete.metadata!, language: 'none' } }, 'translation')).toBe('不需要：没有可译的文字');
    // A PDF's anchors name its pages.
    const pdf = { ...complete, metadata: { ...complete.metadata!, pages: 3 } };
    expect(materialIndexLayerLine(pdf, 'segments')).toBe('12 段 · 40 句 · 3 页；每句可按「第 p 页第 m 段第 s 句」引用');
    expect(materialAnchorLabel(5, 2, { page: 3, paragraph: 1 })).toBe('第 3 页第 1 段第 2 句');
    expect(materialParagraphAnchorLabel(5, 3, 1)).toBe('第 3 页第 1 段');
    expect(materialParagraphAnchorLabel(5, null, null)).toBe('第 5 段');
    expect([materialVectorResultsHeading(0), materialVectorResultsHeading(3)]).toEqual(['没有找到相近的段落。', '相近段落：3 条（按相近程度排序；原文以分段为准）']);
  });

  it('says why no text was read: a scan needs recognition, other formats are not read yet, a failure names its reason', () => {
    const pdf: MaterialIndexProjection = {
      state: 'unsupported', reason: 'needs-local-dependency', builtAt: '2026-10-09T01:00:00.000Z', digest: 'd'.repeat(64),
      metadata: { documentTitle: null, language: null, paragraphs: 0, headings: 0, sentences: 0, characters: 0, pages: null },
      translation: null,
      layers: { original: 'complete', metadata: 'complete', text: 'deferred', recognition: 'deferred', translation: 'deferred', segments: 'deferred' },
    };
    expect(materialIndexStateLine(pdf)).toBe('已建好可读的层；这种格式的文字未能提取');
    expect(lines(pdf)).toEqual(['已原样保存在本机', '已记录文件名、格式、大小与摘要', '未提供（需要本地依赖）', '未提供（需要本地依赖）：扫描件要先识别文字',
      '没有提取出全文，无从翻译', '没有提取出全文，无从分段']);
    // A PDF without a text layer needs recognition, which is said as not provided (Issue #892).
    const scan = { ...pdf, reason: 'needs-recognition' as const, layers: { ...pdf.layers, text: 'unsupported' as const, segments: 'unsupported' as const } };
    expect(materialIndexStateLine(scan)).toBe('已建好可读的层；扫描件需要先识别文字');
    expect(lines(scan).slice(2, 4)).toEqual(['未能提取：这份 PDF 没有可用的文字层（像是扫描件），需要先识别文字', '需要识别：这份 PDF 没有文字层，文字识别尚未提供']);
    const html = { ...pdf, reason: 'format-unsupported' as const, layers: { ...pdf.layers, text: 'unsupported' as const, recognition: 'not-needed' as const } };
    expect(materialIndexLayerLine(html, 'text')).toBe('未能提取：AI7 还不能提取这种格式的文字');
    const failed = { ...pdf, state: 'failed' as const, reason: 'over-bound' as const, layers: { ...pdf.layers, text: 'failed' as const } };
    expect(materialIndexStateLine(failed)).toBe('未能提取文字：超出本地读取边界（文件或其中的段落过大）');
    expect(materialIndexLayerLine({ ...failed, reason: 'original-changed' }, 'text')).toBe('未能提取：本机保存的原件与放入时的记录不一致');
    // A file with no text at all says so, never that it could not be read (#725 review, P2-1; #729).
    const empty = { ...failed, reason: 'empty' as const };
    expect(materialIndexStateLine(empty)).toBe('未能提取文字：文件里没有可提取的文字');
    expect(materialIndexLayerLine(empty, 'text')).toBe('未能提取：文件里没有可提取的文字');
    // DRM or a password, and a declared entity, are said as what they are (Issue #428), never as a damaged file.
    expect(materialIndexStateLine({ ...failed, reason: 'encrypted' })).toBe('未能提取文字：文件已加密或带有版权保护（DRM），AI7 不读取其中的文字');
    expect(materialIndexLayerLine({ ...failed, reason: 'external-entity' }, 'text')).toBe('未能提取：文件声明了实体或内部文档类型定义，AI7 为安全起见不读取');
  });

  it('reads a waiting card again after a second, then backs off to eight seconds while nothing moves (#729)', () => {
    expect(nextIndexPollDelay(1_000, false)).toBe(2_000);
    expect(nextIndexPollDelay(2_000, false)).toBe(4_000);
    expect(nextIndexPollDelay(4_000, false)).toBe(8_000);
    expect(nextIndexPollDelay(8_000, false)).toBe(8_000);
    // A card whose index moved brings the next read back to the first second.
    expect(nextIndexPollDelay(8_000, true)).toBe(1_000);
  });

  it('reads a card again after the first second when it newly waits, and keeps the wait for cards already waiting (#729)', () => {
    expect(startsWaiting(['a'], new Set())).toBe(true);
    expect(startsWaiting(['a', 'b'], new Set(['a']))).toBe(true);
    expect(startsWaiting(['a'], new Set(['a', 'b']))).toBe(false);
    expect(startsWaiting([], new Set(['a']))).toBe(false);
  });

  it('names a sentence by its position anchor, a page of segments by its range, and 索引完成 by how it went', () => {
    expect(materialAnchorLabel(12, 3)).toBe('第 12 段第 3 句');
    expect(materialSegmentsHeading({ from: 17, total: 40, segments: Array.from({ length: 16 }, () => ({ ordinal: 0, kind: 'paragraph' as const, text: 'x', sentences: [], page: null, pageParagraph: null, translation: null })) }))
      .toBe('分段：第 17–32 段，共 40 段');
    expect(materialIndexCompletedReason('complete')).toBe('资料索引已在本机建好：原件、元数据、全文与分段锚点都已就绪。');
    expect(materialIndexCompletedReason('unsupported')).toBe('资料索引已建好可读的层：原件与元数据已就绪，这种格式的文字未能提取。');
    expect(materialIndexCompletedReason('failed')).toBe('资料索引已建立，但没能提取文字：打开资料看原因。');
  });
});

describe('a guideline file\'s numbered clauses', () => {
  it('reads Arabic and Chinese numbering, continues a clause over its next paragraphs, and skips what comes before the first', () => {
    expect(parseGuidelineClauses(['本社规范', '', '1. 第一条。', '2、第二条，', '  接着写。', '3）第三条。'], 'p')).toEqual([
      { clauseId: 'p/1', text: '第一条。' },
      { clauseId: 'p/2', text: '第二条， 接着写。' },
      { clauseId: 'p/3', text: '第三条。' },
    ]);
    expect(parseGuidelineClauses(['第一条 甲。', '第二条：乙。', '以上两条自发布之日起施行。'], 'q').map((clause) => clause.clauseId)).toEqual(['q/1', 'q/2']);
    expect(parseGuidelineClauses(Array.from({ length: 12 }, (_, index) => `第${['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'][index]}条 条款。`), 'r').map((clause) => clause.clauseId).at(-1)).toBe('r/12');
    // Full-width digits number a clause as the half-width ones do.
    expect(parseGuidelineClauses(['１．甲。', '２、乙。', '３）丙。'], 's')).toEqual([
      { clauseId: 's/1', text: '甲。' },
      { clauseId: 's/2', text: '乙。' },
      { clauseId: 's/3', text: '丙。' },
    ]);
    expect(parseGuidelineClauses(['第１条 甲。', '第２条：乙。'], 't').map((clause) => clause.clauseId)).toEqual(['t/1', 't/2']);
  });

  it('refuses a file that is no numbered list of short clauses, naming what is wrong', () => {
    const code = (paragraphs: string[]): string => {
      try {
        parseGuidelineClauses(paragraphs, 'p');
      } catch (error) {
        return (error as { code: string }).code;
      }
      return 'no-error';
    };
    expect(code(['没有编号。'])).toBe('REVIEW_GUIDELINE_NO_CLAUSES');
    expect(code(['1. 一。', '3. 三。'])).toBe('REVIEW_GUIDELINE_NUMBERING');
    expect(code(['2. 二。'])).toBe('REVIEW_GUIDELINE_NUMBERING');
    expect(code(['1.', '2. 二。'])).toBe('REVIEW_GUIDELINE_EMPTY_CLAUSE');
    expect(code([`1. ${'字'.repeat(301)}`])).toBe('REVIEW_GUIDELINE_CLAUSE_TOO_LONG');
    expect(code(Array.from({ length: MAX_GUIDELINE_CLAUSES + 1 }, (_, index) => `${index + 1}. 条。`))).toBe('REVIEW_GUIDELINE_TOO_MANY');
    expect(code(Array.from({ length: MAX_GUIDELINE_CLAUSES }, (_, index) => `${index + 1}. 条。`))).toBe('no-error');
  });
});
