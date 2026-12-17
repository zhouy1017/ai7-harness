import { technicalReviewBasis, type ReviewCategoryBasis } from '../../shared/review-basis.js';
import { canonicalJson, sha256Hex } from '../analysis/canonical.js';
import type { ReviewCategoryOutputKind, ReviewBaselineSource } from '../../shared/protocol.js';
import type { ReviewCategoryContractInput } from './review-category-contract.js';
import type { ResearchDeclaration } from '../analysis/kind-definition.js';
import type { DatabaseSync } from 'node:sqlite';
import { freezeReadThroughContent } from './read-through-content.js';
import { READ_THROUGH_CATEGORY, READ_THROUGH_CONTRACT, type ReadThroughInput } from './read-through-contract.js';
import { REVIEW_DELIVERABLES_ABSENT, reviewDeliverables, type ReviewDeliverableReading } from '../production-documents.js';

/**
 * The built-in Review Category configuration (Issue #417, plan slice S69; V2-UX-REV-002, REV-003,
 * REV-010, REV-012, REV-013). A Review Category is configuration a house may add to, so the nine
 * categories of the specification are data here and never literals in a schema: each states its output,
 * its basis — the guideline documents it applies, the 工序 it runs, and whether it uses a search engine —
 * and how it is executed. A Review Run snapshots the entries it selected together with this
 * configuration's digest, which is how a finished review keeps naming the versions it used after the
 * configuration moves on (REV-012).
 *
 * Every guideline document here is AI7's own short default text, issued as `AI7 内置默认`. A clause may
 * name a public standard as the basis it follows; it never quotes one. Managing guideline documents and
 * 工序 — importing a house's own, versioning them, choosing which a Book uses — is the knowledge base's
 * (S79, #427); until then these are the only ones, and their version is `1`.
 *
 * What a category contributes to the model is exactly {@link reviewCategoryContractInput}: its identity,
 * label, output kind, risk-point rule, its documents' clauses in order, and its 工序. The deterministic
 * fixture `sample1-review-authored` is keyed by the prompt contracts built from that projection of the
 * categories it answers, so changing a clause of one of them means regenerating the fixture.
 */
export const REVIEW_CATEGORY_CONFIGURATION_SCHEMA = 'ai7.review.category-configuration/1' as const;
export const BUILTIN_GUIDELINE_ISSUER = 'AI7 内置默认' as const;

/**
 * How a category's findings come to exist. `review-category-contract` runs the category's own Task
 * under the Editorial Review Contract; `baseline-leads` reads the leads the baseline analysis already
 * holds and calls no model (REV-011); `factual-review-kind` runs the factual-review kind and its
 * contract (S18a); `unavailable` names a category whose basis does not exist yet. `series-knowledge` is the house's
 * 书系一致性 before it is resolved for one Book (Issue #64, S29a): the contract over that Book's Series Knowledge, or
 * unavailable with the Book's own reason — nothing reads the house entry unresolved.
 */
export type ReviewCategoryExecutor = 'review-category-contract' | 'baseline-leads' | 'factual-review-kind' | 'series-knowledge' | 'unavailable' | 'local-text-check';

/**
 * What a 书系一致性 entry resolved for one Book used (Issue #64, S29a; REV-013): every Series the Book was in, by name, and
 * each Series Knowledge revision its clauses were built from, in clause order, with the digest of its words. A Run snapshots
 * these with the entry, and a plan whose pins no longer match the Book's knowledge now is not current.
 */
export interface SeriesKnowledgePins {
  readonly series: ReadonlyArray<{ readonly seriesId: string; readonly title: string }>;
  readonly revisions: ReadonlyArray<{ readonly seriesId: string; readonly itemId: string; readonly revisionId: string; readonly ordinal: number; readonly digest: string }>;
}

export interface ReviewGuidelineClause {
  readonly clauseId: string;
  readonly text: string;
}

export interface ReviewGuidelineDocument {
  readonly documentId: string;
  readonly title: string;
  readonly issuer: string;
  readonly version: string;
  readonly clauses: ReadonlyArray<ReviewGuidelineClause>;
}

export interface ReviewCategoryConfigurationEntry {
  /** Internal final member, pinned only on new Review Runs. */
  readonly synthesisKey?: string;
  readonly synthesisSource?: { budgetCeiling?: import('../../shared/protocol.js').RunBudgetCeilingState; categoryId: string; kind: import('../../shared/protocol.js').AnalysisKindId;
    procedure: import('../../shared/protocol.js').ProcedureDefinitionPin | null; document?: import('../../shared/protocol.js').ProcedureDefinitionDocument };
  readonly crossChapter?: { readonly baseline: ReviewBaselineSource | null };
  /** 按章通读 (Issue #1884): whole reading windows and one bounded dynamic stage instead of review units. */
  readonly readThrough?: ReadThroughInput;
  readonly seriesScopes?: ReadonlyArray<import('../../shared/protocol.js').FrozenSeriesScope>;
  readonly researchDeclaration?: ResearchDeclaration;
  readonly categoryId: string;
  readonly label: string;
  /** One sentence under the label on the 新建审阅 sheet: what the category looks for and what it yields. */
  readonly description: string;
  readonly output: ReviewCategoryOutputKind;
  /** Findings are only `需人工复核的风险点`; AI7 never states a compliance, plagiarism or policy verdict (REV-003). */
  readonly riskPointsOnly: boolean;
  /** Its 修改建议 may be accepted together through one confirmation strip (REV-006); only category 1. */
  readonly batchApply: boolean;
  /** The category's search capability; each Run separately discloses whether it actually executed research. */
  readonly searchEngine: boolean;
  readonly executor: ReviewCategoryExecutor;
  /** Why the category cannot be chosen, exactly when its executor is `unavailable`. */
  readonly unavailableReason: string | null;
  readonly guidelineDocuments: ReadonlyArray<ReviewGuidelineDocument>;
  readonly procedure: { readonly procedureId: string; readonly title: string; readonly version: string };
  /** Present exactly on a 书系一致性 entry resolved for a Book whose Series Knowledge it executes. */
  readonly seriesKnowledge?: SeriesKnowledgePins;
  /** Book-resolved finalized deliverables and exclusions; frozen with the Run, never a write target. */
  readonly deliverables?: ReviewDeliverableReading;
}

export interface ReviewCategoryConfiguration {
  readonly schema: typeof REVIEW_CATEGORY_CONFIGURATION_SCHEMA;
  readonly version: string;
  readonly categories: ReadonlyArray<ReviewCategoryConfigurationEntry>;
}

/** Separate from the historical nine category entries and their immutable procedure bytes. */
export const LOCAL_REVIEW_CATEGORY: ReviewCategoryConfigurationEntry = {
  categoryId: 'local-text-check', label: '本地文字检查',
  description: '按五项有限标点、数字规则提示可能问题；只生成批注，数字默认不检查。',
  output: 'annotation', riskPointsOnly: false, batchApply: false, searchEngine: false, executor: 'local-text-check', unavailableReason: null,
  guidelineDocuments: [], procedure: { procedureId: 'ai7-procedure/local-text-check', title: '本地文字检查', version: '1' },
};

/** Explicit v2 projection, not the selected historical category. */
export const LOCAL_REVIEW_CATEGORY_V2: ReviewCategoryConfigurationEntry = {
  ...LOCAL_REVIEW_CATEGORY,
  description: '按有限标点、数字规则和明确选定的本社字面词条提示可能问题；只生成批注，请编辑判断。',
  procedure: { procedureId: 'ai7-procedure/local-text-check', title: '本地文字检查', version: '2' },
};

export const LOCAL_REVIEW_CATEGORY_V3: ReviewCategoryConfigurationEntry = {
  ...LOCAL_REVIEW_CATEGORY,
  label: '确定性检查', description: '离线检查标点、数字、规范字形、异形词、本社词表与本书术语；可批量采纳机械修正，其余生成批注。',
  output: 'change-suggestion', batchApply: true,
  procedure: { procedureId: 'ai7-procedure/local-text-check', title: '确定性检查', version: '3' },
};

function builtinDocument(documentId: string, title: string, clauses: ReadonlyArray<ReviewGuidelineClause>): ReviewGuidelineDocument {
  return { documentId, title, issuer: BUILTIN_GUIDELINE_ISSUER, version: '1', clauses };
}

/** The nine categories in the specification's order, which is also their display order (editor-surfaces §4). */
export const HISTORICAL_REVIEW_CATEGORY_CONFIGURATION: ReviewCategoryConfiguration = {
  schema: REVIEW_CATEGORY_CONFIGURATION_SCHEMA,
  version: '1',
  categories: [
    {
      categoryId: 'typos-and-usage',
      label: '错别字与规范用语',
      description: '找出错别字、语病与不规范的数字、标点和字形，逐条给出修改建议；可以一次确认、批量应用。',
      output: 'change-suggestion',
      riskPointsOnly: false,
      batchApply: true,
      searchEngine: false,
      executor: 'review-category-contract',
      unavailableReason: null,
      guidelineDocuments: [builtinDocument('ai7-builtin/typos-and-usage', '文字规范条款', [
        { clauseId: 'typos-and-usage/1', text: '指出错字、别字、多字、漏字与颠倒字，并给出改正后的文字。' },
        { clauseId: 'typos-and-usage/2', text: '指出成分残缺、搭配不当等明显的语法错误，并给出通顺的改法。' },
        { clauseId: 'typos-and-usage/3', text: '数字、标点与计量单位的写法以国家现行的出版物数字用法和标点符号用法规范为依据，指出不合规范之处并给出规范写法。' },
        { clauseId: 'typos-and-usage/4', text: '异形词、简繁混用与专名前后不一致之处，按通用规范汉字与推荐词形统一。' },
      ])],
      procedure: { procedureId: 'ai7-review-procedure/typos-and-usage', title: '错别字与规范用语审阅工序', version: '1' },
    },
    {
      categoryId: 'style-and-format',
      label: '体例与格式',
      description: '检查标题层级、序号、数字与时间写法、引文与专名的呈现是否全书一致，以批注指出。',
      output: 'annotation',
      riskPointsOnly: false,
      batchApply: false,
      searchEngine: false,
      executor: 'review-category-contract',
      unavailableReason: null,
      guidelineDocuments: [builtinDocument('ai7-builtin/style-and-format', '体例条款', [
        { clauseId: 'style-and-format/1', text: '标题层级、章节序号与编号方式前后一致，指出与全书体例不一致之处。' },
        { clauseId: 'style-and-format/2', text: '数字、年代、时间与计量的表述方式在全书范围内统一。' },
        { clauseId: 'style-and-format/3', text: '引文、释文、书名与专名的呈现方式（引号、书名号与字体约定）前后一致。' },
      ])],
      procedure: { procedureId: 'ai7-review-procedure/style-and-format', title: '体例与格式审阅工序', version: '1' },
    },
    {
      categoryId: 'plot-consistency',
      label: '情节逻辑与前后一致',
      description: '把基线分析里前后不一致的线索和未决事项变成稿件上的批注；不调用模型。',
      output: 'annotation',
      riskPointsOnly: false,
      batchApply: false,
      searchEngine: false,
      executor: 'baseline-leads',
      unavailableReason: null,
      guidelineDocuments: [builtinDocument('ai7-builtin/plot-consistency', '线索条款', [
        { clauseId: 'plot-consistency/1', text: '线索只指出两处说法不一致或一件事尚未交代，不判断哪一处正确。' },
      ])],
      procedure: { procedureId: 'ai7-review-procedure/plot-consistency-leads', title: '线索转批注', version: '1' },
    },
    {
      categoryId: 'factual-review',
      researchDeclaration: { webSearch: true, searchEngine: 'user-selected-backend' },
      label: '事实核查',
      description: '逐段列出可以核查的事实断言并精确定位原文；外部核查接入前，每条都标为「未外部复核」。',
      output: 'annotation',
      riskPointsOnly: false,
      batchApply: false,
      searchEngine: true,
      executor: 'factual-review-kind',
      unavailableReason: null,
      guidelineDocuments: [builtinDocument('ai7-builtin/factual-review', '事实核查契约', [
        { clauseId: 'factual-review/1', text: '逐段列出可以核查的事实断言与引语，给出需要核对的问题，并精确定位其原文。' },
        { clauseId: 'factual-review/2', text: '模型知识不是证据；外部核查接入前，每条断言都标为「未外部复核」。' },
      ])],
      procedure: { procedureId: 'ai7-review-procedure/factual-review', title: '断言列举与引文定位', version: '1' },
    },
    {
      categoryId: 'academic-integrity',
      researchDeclaration: { webSearch: true, searchEngine: 'user-selected-backend' },
      label: '学术道德与引用',
      description: '指出引用标注的缺漏与疑似未注明来源的表述；只标「需人工复核的风险点」，不作结论。',
      output: 'annotation',
      riskPointsOnly: true,
      batchApply: false,
      searchEngine: true,
      executor: 'review-category-contract',
      unavailableReason: null,
      guidelineDocuments: [builtinDocument('ai7-builtin/academic-integrity', '引用与学术规范条款', [
        { clauseId: 'academic-integrity/1', text: '直接引语与转述他人观点之处缺少引号或出处时，标出位置，并说明需要核对的出处。' },
        { clauseId: 'academic-integrity/2', text: '文风、术语密度或叙述视角与上下文明显不同的成段表述，标为需要人工核对来源的位置。' },
        { clauseId: 'academic-integrity/3', text: '正文引注与文后参考文献不能一一对应，或著录方式与国家现行的参考文献著录规则不一致之处，标出位置。' },
        { clauseId: 'academic-integrity/4', text: '只指出需要人工复核的位置与理由，不作抄袭、洗稿或是否合规的结论。' },
      ])],
      procedure: { procedureId: 'ai7-review-procedure/academic-integrity', title: '引用风险点标注', version: '1' },
    },
    {
      categoryId: 'publication-risk',
      researchDeclaration: { webSearch: false, searchEngine: null },
      label: '出版政策与风险',
      description: '指出需要按出版单位制度人工复核的内容；只标「需人工复核的风险点」，不作结论。',
      output: 'annotation',
      riskPointsOnly: true,
      batchApply: false,
      searchEngine: false,
      executor: 'review-category-contract',
      unavailableReason: null,
      guidelineDocuments: [builtinDocument('ai7-builtin/publication-risk', '出版风险提示条款', [
        { clauseId: 'publication-risk/1', text: '可能需要按出版单位现行制度履行选题备案等程序的内容，标出位置与理由。' },
        { clauseId: 'publication-risk/2', text: '对真实人物、机构的负面表述与个人隐私信息，标出位置。' },
        { clauseId: 'publication-risk/3', text: '涉及地图、国界与行政区划的表述，标出位置。' },
        { clauseId: 'publication-risk/4', text: '可能被读者当作医疗、法律、金融等专业建议的内容，标出位置。' },
        { clauseId: 'publication-risk/5', text: '只指出需要人工复核的位置与理由，不作合规、违规或能否出版的结论；判断由编辑按出版单位的制度作出。' },
      ])],
      procedure: { procedureId: 'ai7-review-procedure/publication-risk', title: '出版风险点标注', version: '1' },
    },
    {
      categoryId: 'literary-expression',
      label: '文学性与表达改进',
      description: '对重复、生硬与含混的表达给出改写建议；逐条预览、逐条决定，不批量应用。',
      output: 'change-suggestion',
      riskPointsOnly: false,
      batchApply: false,
      searchEngine: false,
      executor: 'review-category-contract',
      unavailableReason: null,
      guidelineDocuments: [builtinDocument('ai7-builtin/literary-expression', '表达改进条款', [
        { clauseId: 'literary-expression/1', text: '指出用词重复、搭配生硬或节奏不顺的句子，给出保留原意的改写。' },
        { clauseId: 'literary-expression/2', text: '指出陈词滥调与含混的表达，给出更准确、更有表现力的说法。' },
        { clauseId: 'literary-expression/3', text: '改写只针对表达，不改变事实、情节、人物关系与作者的语气。' },
      ])],
      procedure: { procedureId: 'ai7-review-procedure/literary-expression', title: '文学性与表达改进工序', version: '1' },
    },
    {
      categoryId: 'series-consistency',
      label: '书系一致性',
      description: '以书系知识为依据，检查跨书的人物、设定与时间线。',
      output: 'annotation',
      riskPointsOnly: false,
      batchApply: false,
      searchEngine: false,
      // Resolved for each Book from the Series Knowledge of the Series it is in (Issue #64, S29a).
      executor: 'series-knowledge',
      unavailableReason: null,
      guidelineDocuments: [],
      procedure: { procedureId: 'ai7-review-procedure/series-consistency', title: '书系一致性检查', version: '1' },
    },
    {
      categoryId: 'cross-deliverable-consistency',
      label: '跨交付物一致性',
      description: '检查稿件与它的编辑交付物之间说法是否一致。',
      output: 'annotation',
      riskPointsOnly: false,
      batchApply: false,
      searchEngine: false,
      executor: 'unavailable',
      unavailableReason: '这本书还没有编辑交付物；有了交付物后才能选。',
      guidelineDocuments: [],
      procedure: { procedureId: 'ai7-review-procedure/cross-deliverable-consistency', title: '跨交付物一致性检查', version: '1' },
    },
  ],
};

/**
 * 按章通读 (Issue #1884; ADR 0113 §2): the second track of a whole review. It reads every chapter as manuscript text and answers
 * with judgements, so its clauses say what a whole-book reading is for and never repeat another category's line check.
 */
export const READ_THROUGH_ENTRY: ReviewCategoryConfigurationEntry = {
  categoryId: READ_THROUGH_CATEGORY, label: '按章通读',
  description: '逐章读完原文并记读书账本，跨章寻找反例后提出值得讨论的判断；没有读到的章节会单独列出。',
  output: 'annotation', riskPointsOnly: false, batchApply: false, searchEngine: false,
  executor: 'review-category-contract', unavailableReason: null, readThrough: { contract: READ_THROUGH_CONTRACT, content: null },
  guidelineDocuments: [builtinDocument('ai7-builtin/read-through', '通读判断条款', [
    { clauseId: 'read-through/1', text: '人物的动机、所知与行动在全书范围内说得通；指出读者此时还不知道或前文相反的地方。' },
    { clauseId: 'read-through/2', text: '时间、年龄、地点与事件次序跨章一致；指出不能同时成立的两处。' },
    { clauseId: 'read-through/3', text: '伏笔、承诺与悬念有着落；指出没有回收或回收与铺垫不符之处。' },
    { clauseId: 'read-through/4', text: '结构、详略与重复影响全书阅读时，指出最能说明问题的一处。' },
  ])],
  procedure: { procedureId: 'ai7-review-procedure/read-through', title: '按章通读与跨章核对', version: '1' },
};

/** Current categories add the bounded model stage; immutable historical procedure/configuration bytes remain above. */
export const BUILTIN_REVIEW_CATEGORY_CONFIGURATION: ReviewCategoryConfiguration = {
  ...HISTORICAL_REVIEW_CATEGORY_CONFIGURATION, version: '3',
  categories: [...HISTORICAL_REVIEW_CATEGORY_CONFIGURATION.categories.map((entry): ReviewCategoryConfigurationEntry => {
    if (!['style-and-format', 'plot-consistency'].includes(entry.categoryId)) return entry;
    return { ...entry, executor: 'review-category-contract', crossChapter: { baseline: null },
      description: entry.categoryId === 'plot-consistency' ? '逐单元审阅并结合基线线索检查人物、年代、年龄、地点、机构与时间线的跨章一致性，以精确批注提示编辑核对。' : entry.description,
      procedure: { ...entry.procedure, title: `${entry.label}与跨章一致性`, version: '2' } };
  }), READ_THROUGH_ENTRY],
};

/** The digest a Review Run snapshots beside the entries it selected. */
export function reviewCategoryConfigurationDigest(configuration: ReviewCategoryConfiguration = BUILTIN_REVIEW_CATEGORY_CONFIGURATION): string {
  return sha256Hex(canonicalJson(configuration));
}

export function reviewCategoryEntry(
  categoryId: string,
  configuration: ReviewCategoryConfiguration = BUILTIN_REVIEW_CATEGORY_CONFIGURATION,
): ReviewCategoryConfigurationEntry | null {
  return configuration.categories.find((entry) => entry.categoryId === categoryId) ?? null;
}

/** Resolve only this Book-dependent category; the house configuration and its digest remain unchanged (#813). */
export function reviewCategoryEntryForBook(entry: ReviewCategoryConfigurationEntry, db: DatabaseSync, bookId: string): ReviewCategoryConfigurationEntry {
  // 按章通读 freezes the built-in content as it applies to this Book; the Run's snapshot of this entry keeps it.
  if (entry.readThrough !== undefined) return { ...entry, readThrough: { ...entry.readThrough, content: freezeReadThroughContent(db, bookId) } };
  if (entry.categoryId !== 'cross-deliverable-consistency') return entry;
  const deliverables = reviewDeliverables(db, bookId);
  // A Book with no deliverable at all keeps the built-in entry exactly: its reason and basis read as they did before.
  if (deliverables.unavailableReason === REVIEW_DELIVERABLES_ABSENT) return entry;
  return { ...entry, executor: deliverables.unavailableReason === null ? 'review-category-contract' : 'unavailable',
    unavailableReason: deliverables.unavailableReason, deliverables,
    guidelineDocuments: [builtinDocument('ai7-builtin/cross-deliverable-consistency', '跨交付物比对规则', [
      { clauseId: 'cross-deliverable-consistency/1', text: '比较所选稿件与给出的交付物定稿片段，指出人物、事件、数量、时间及其他说法之间的矛盾；不判断哪一处正确，不修改交付物。每条发现必须引用一处交付物段落编号。' },
    ])] };
}

/**
 * What one category gives the Editorial Review Contract: its documents' clauses in document order, and
 * nothing the model does not need — no description, no issuer, no executor. Only a category the contract
 * executes has one.
 */
export function reviewCategoryContractInput(entry: ReviewCategoryConfigurationEntry): ReviewCategoryContractInput {
  if (entry.executor !== 'review-category-contract') throw new Error('REVIEW_CATEGORY_NOT_CONTRACT_EXECUTED');
  return {
    categoryId: entry.categoryId,
    label: entry.label,
    output: entry.output,
    riskPointsOnly: entry.riskPointsOnly,
    clauses: entry.guidelineDocuments.flatMap((document) => document.clauses.map((clause) => ({ clauseId: clause.clauseId, text: clause.text }))),
    procedure: { procedureId: entry.procedure.procedureId, title: entry.procedure.title, version: entry.procedure.version },
    ...(entry.deliverables === undefined ? {} : { deliverables: entry.deliverables.participants }),
    ...(entry.crossChapter === undefined ? {} : { crossChapter: structuredClone(entry.crossChapter) }),
    ...(entry.readThrough === undefined ? {} : { readThrough: structuredClone(entry.readThrough) }),
  };
}

/**
 * The guideline documents of a category that the house issued rather than AI7 (Issue #427, S79a review): their clauses are
 * the house's own text, which the category's prompt would carry to the model.
 */
export function houseGuidelineDocuments(entry: ReviewCategoryConfigurationEntry): ReviewGuidelineDocument[] {
  // A 书系一致性 entry's documents are Series Knowledge revisions, which the knowledge base does not manage as guidelines.
  if (entry.seriesKnowledge !== undefined) return [];
  return entry.guidelineDocuments.filter((document) => document.issuer !== BUILTIN_GUIDELINE_ISSUER);
}

/**
 * The category's basis fields for mode-specific renderer wording (#1315, REV-010, REV-012).
 * Historical run snapshots and exported report text keep their original serialization below.
 */
export function reviewCategoryBasis(entry: ReviewCategoryConfigurationEntry): ReviewCategoryBasis {
  return {
    categoryId: entry.categoryId, executor: entry.executor, searchEngine: entry.searchEngine,
    guidelineDocuments: entry.guidelineDocuments.map(({ documentId, title, issuer, version }) => ({ documentId, title, issuer, version })),
    procedure: { title: entry.procedure.title, version: entry.procedure.version },
    ...(entry.seriesKnowledge === undefined ? {} : { seriesKnowledge: true }),
    ...(entry.seriesScopes === undefined ? {} : { seriesScopes: entry.seriesScopes.map(({ title }) => ({ title })) }),
    // The words stay in the Run's own record: what is shown names each document and how much of it takes part.
    ...(entry.deliverables === undefined ? {} : { deliverables: { leftOut: entry.deliverables.leftOut.map(({ title, reason }) => ({ title, reason })),
      participants: entry.deliverables.participants.map(({ typeLabel, title, versionLabel, documentId, revisionId, laterSaves, omittedParagraphs, paragraphs, sections }) => ({ typeLabel, title, versionLabel, documentId, revisionId, laterSaves, omittedParagraphs,
        ...(sections === undefined ? { paragraphs: paragraphs.map(({ truncated }) => ({ truncated })) } : { paragraphs: [], sections: sections.length }) })) } }),
  };
}

/** Preserve the text and bytes of immutable historical run/report records. */
export function reviewCategoryBasisRecordText(entry: ReviewCategoryConfigurationEntry): string {
  return technicalReviewBasis(reviewCategoryBasis(entry));
}
