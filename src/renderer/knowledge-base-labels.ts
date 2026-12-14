import { technicalLayerVisible, technicalWords } from './technical-layer.js';
import { HOUSE_CATEGORY_HOLDS, HOUSE_NAME } from './house-word-list-labels.js';
import type {
  LearningEligibilityChoice,
  LibraryMaterialDecisionProjection,
  LibraryMaterialFormat,
  LibraryMaterialKind,
  LibraryMaterialPreviewProjection,
  LibraryMaterialProjection,
  MaterialIndexProjection,
  MaterialIndexReason,
  MaterialSegmentsPageProjection,
  RetrievalAssistMode,
  KnowledgeArtifactProjection,
  ExemplarBookProjection,
  ExemplarProjection,
  ReadersReportExemplarProjection,
  ReviewGuidelineDocumentProjection,
  ReviewGuidelineMergedVersionProjection,
  ReviewGuidelinePreviewProjection,
  ReviewGuidelineVersionProjection,
} from '../shared/protocol.js';
import { MAINTENANCE_WITHDRAWN } from '../shared/maintenance-wording.js';

/**
 * 知识库's words (Issue #427, plan slice S79a; editor-surfaces §8.4, V2-UX-KB-001 to KB-010): its seven classes in the
 * specification's order, what each holds, and 审阅规范文件's own lines. Books and Tasks only select from it and record the
 * versions they used; nothing here is edited in place.
 */

export type KnowledgeBaseTab = 'guidelines' | 'standard-tables' | 'evaluation' | 'rules' | 'skills' | 'memory' | 'exemplars' | 'library' | 'house-words' | 'external';

export interface KnowledgeBaseTabView {
  readonly tab: KnowledgeBaseTab;
  readonly label: string;
  readonly developerOnly?: true;
  /** What the class holds, said once at the top of its panel. */
  readonly holds: string;
  /** Why it shows nothing yet, for the classes a later slice brings; `null` for the classes that work now. */
  readonly pending: string | null;
}

export const KNOWLEDGE_BASE_TITLE = '知识库';
export const KNOWLEDGE_BASE_TABS_LABEL = '知识库分类';

export const KNOWLEDGE_BASE_TAB_VIEWS: ReadonlyArray<KnowledgeBaseTabView> = [
  {
    tab: 'guidelines',
    label: '审阅规范文件',
    holds: '审阅依据的规范文件与编号条款。',
    pending: null,
  },
  {
    tab: 'standard-tables',
    label: '字表与词表',
    holds: '规范字、字形对照、异形词与常用词表，供「规范用语核查」选用。',
    pending: null,
  },
  {
    tab: 'evaluation',
    label: '评估方案',
    developerOnly: true,
    holds: '评估采用的评分项、档位与结论。',
    pending: null,
  },
  { tab: 'rules', label: '工序与规则', developerOnly: true, holds: '专家经验工序与「快速开始」的默认执行规则。', pending: null },
  // 技能库 (Issue #1772, K3): an ordinary class. What an editor keeps here is used by a task only after they enabled it.
  { tab: 'skills', label: '技能库', holds: '可交给任务参考的专业方法。安装、查看、启用或停用技能；启用后任务才会使用。', pending: null },
  {
    tab: 'memory',
    // Ordinary mode names it as its heading does (Issue #1531); the developer layer keeps its own name for the editorial memory.
    get label() { return technicalWords('社级编辑记忆', '审阅偏好'); },
    holds: '社里沉淀下来的编辑经验，供审阅与写作参考。',
    pending: null,
  },
  {
    tab: 'exemplars',
    label: '范例',
    holds: '本社交付过的衍生稿件（新闻稿、评论文章等）与审稿意见，按范例类型与来源图书查看（不含图书原稿）。',
    pending: null,
  },
  {
    tab: 'library',
    label: '资料库',
    holds: '收集图书、论文与网页，供任务参考。',
    pending: null,
  },
  { tab: 'house-words', label: HOUSE_NAME, holds: HOUSE_CATEGORY_HOLDS, pending: null },
  {
    tab: 'external',
    label: '外部来源留存',
    developerOnly: true,
    holds: '各书审查时留存的外部资料索引。',
    pending: '尚未提供：外部来源留存随外部核查的留存一起到来。',
  },
];

export function knowledgeBaseTabView(tab: KnowledgeBaseTab): KnowledgeBaseTabView {
  return KNOWLEDGE_BASE_TAB_VIEWS.find((view) => view.tab === tab)!;
}

export function visibleKnowledgeBaseTabs(developerMode: boolean): ReadonlyArray<KnowledgeBaseTabView> {
  return developerMode ? KNOWLEDGE_BASE_TAB_VIEWS : KNOWLEDGE_BASE_TAB_VIEWS.filter((view) => view.developerOnly !== true)
    .map((view) => view.tab === 'memory' ? { ...view, label: '审阅偏好' } : view);
}

// ---- 审阅规范文件 ----------------------------------------------------------------------------------------------------

export const GUIDELINE_IMPORT = '导入新版本…';
export const GUIDELINE_CONFIRM = '确认导入';
export const GUIDELINE_CANCEL = '取消';
export const GUIDELINE_UNUSED = '还没有审阅用过';
export const GUIDELINE_STATUS = {
  loading: '正在读取审阅规范文件…',
  opened: '审阅规范文件已打开',
  unavailable: '无法读取审阅规范文件。',
  choosing: '正在读取所选文件…',
  cancelled: '没有选择文件。',
  importing: '正在导入新版本…',
  failed: '无法导入这个文件。',
} as const;

/** The pill of a document: the version that applies now, and who issued it. */
export function guidelineVersionPill(document: Pick<ReviewGuidelineDocumentProjection, 'currentOrdinal' | 'issuer'>): string {
  return `${technicalWords(`第 ${document.currentOrdinal} 版 · `)}${document.issuer}`;
}

/** Which review categories apply a document. */
export function guidelineAppliedBy(document: Pick<ReviewGuidelineDocumentProjection, 'appliedBy'>): string {
  return `用于：${document.appliedBy.map((category) => category.label).join('、')}`;
}

/**
 * What a document AI7 fixes says in place of 导入新版本 (Issue #427 review): its categories do not read its clauses, so a
 * house version would change nothing they do. `null` for a document whose clauses the categories read.
 */
export function guidelineFixedStatement(document: Pick<ReviewGuidelineDocumentProjection, 'use' | 'appliedBy'>): string | null {
  if (document.use === 'clauses') return null;
  const categories = document.appliedBy.map((category) => `「${category.label}」`).join('、');
  const does = document.use === 'leads'
    ? `${categories}把基线分析里的线索变成批注，不按这里的条款找问题`
    : `${categories}按 AI7 固定的${technicalWords('事实核查契约', '事实核查规则')}执行，不读取这里的条款`;
  return `${does}。这是 AI7 的固定说明，不能导入新版本。`;
}

/** The Books whose newly prepared reviews will use a newer version, or `null` when none still reads an older one. */
export function guidelineOlderBooks(document: Pick<ReviewGuidelineDocumentProjection, 'olderVersionBooks' | 'olderVersionBookCount' | 'currentOrdinal'>): string | null {
  if (document.olderVersionBookCount === 0) return null;
  // A Book whose version came with it when it was merged here says so (Issue #434 review).
  const books = document.olderVersionBooks.map((book) => `《${book.bookTitle}》${book.merged ? '随图书带来的' : ''}第 ${book.ordinal} 版`).join('、');
  const more = document.olderVersionBookCount > document.olderVersionBooks.length ? ` 等 ${document.olderVersionBookCount} 本书` : '';
  return `还在用旧版：${books}${more}；这些书新准备的审阅会按${technicalWords(`第 ${document.currentOrdinal} 版`, '现在的一版')}；已准备的审阅仍用原版本。`;
}

export function guidelineClausesSummary(count: number): string {
  return `编号条款（${count} 条）`;
}

export function guidelineCitations(citations: number): string {
  return citations === 0 ? '未被引用' : `被引用 ${citations} 次`;
}

export function guidelineVersionsSummary(count: number): string {
  return `版本（${count}）`;
}

/**
 * One version's line: its number and issuer, when and from what it came, and which reviews used it — every one while they
 * are few, and past that how many, with the latest named.
 */
export function guidelineVersionLine(version: ReviewGuidelineVersionProjection, instant: (iso: string) => string): string {
  const origin = version.recordedAt === null ? '内置' : `导入于 ${instant(version.recordedAt)}${version.source === null ? '' : ` · ${version.source.displayName}`}`;
  const named = version.usedBy.map((run) => `《${run.bookTitle}》第 ${run.reviewOrdinal} 次审阅`).join('、');
  const used = version.usedByCount === 0
    ? GUIDELINE_UNUSED
    : version.usedByCount > version.usedBy.length ? `用于 ${version.usedByCount} 次审阅，最近：${named}` : `用于 ${named}`;
  return `${technicalWords(`第 ${version.ordinal} 版 · `)}${version.issuer} · ${origin} · ${version.clauseCount} 条 · ${used}`;
}

/** The versions merged Books were reviewed under and this data never had (Issue #434 review): read-only, and how many. */
export function guidelineMergedVersionsSummary(count: number): string {
  return `随合并的图书带来的版本（${count}，只读）`;
}

/** One such version: its number and issuer, how many clauses, and the reviews that used it. */
export function guidelineMergedVersionLine(version: ReviewGuidelineMergedVersionProjection): string {
  const named = version.usedBy.map((run) => `《${run.bookTitle}》第 ${run.reviewOrdinal} 次审阅`).join('、');
  const used = version.usedByCount > version.usedBy.length ? `用于 ${version.usedByCount} 次审阅，最近：${named}` : `用于 ${named}`;
  return `${technicalWords(`第 ${version.ordinal} 版 · `)}${version.issuer} · ${version.clauseCount} 条 · 随图书带来 · ${used}`;
}

/** When more such versions exist than are named. */
export function guidelineMergedVersionsMore(shown: number, total: number): string {
  return `只列出 ${shown} 个，共 ${total} 个。`;
}

export function guidelinePreviewHeading(preview: Pick<ReviewGuidelinePreviewProjection, 'ordinal' | 'title'>): string {
  return `将导入为《${preview.title}》${technicalWords(`第 ${preview.ordinal} 版`, '的新一版')}`;
}

/** How the file's clauses differ from the version that applies now. */
export function guidelinePreviewChanges(preview: Pick<ReviewGuidelinePreviewProjection, 'source' | 'currentOrdinal' | 'changes' | 'clauseCount'>): string {
  const { changed, added, removed } = preview.changes;
  return `${preview.source.displayName} · ${preview.clauseCount} 条 · 与${technicalWords(`第 ${preview.currentOrdinal} 版`, '现在的一版')}相比：改动 ${changed} 条，新增 ${added} 条，删去 ${removed} 条`;
}

export function guidelineImported(title: string, ordinal: number): string {
  return `已导入《${title}》${technicalWords(`第 ${ordinal} 版`, '的新一版')}；新准备的审阅按${technicalWords(`第 ${ordinal} 版`, '新的一版')}；已准备的审阅仍用原版本。`;
}

// ---- 范例 (Issue #427, plan slice S79b; KB-004, KB-006) --------------------------------------------------------------

export const EXEMPLARS_EMPTY = '暂无范例，已发稿并交付的本社衍生稿件会自动加入。';
export const EXEMPLARS_FILTER_EMPTY = '没有符合筛选条件的范例。';
export const EXEMPLARS_NONE_DELIVERED = '还没有交付过的衍生稿件；交付后自动归入。';
/** Reads the next page of published Books (Issue #427 review). */
export const EXEMPLARS_MORE = '更多已出版的书…';
export const EXEMPLARS_STATUS = {
  loading: '正在读取范例…',
  opened: '范例已打开',
  unavailable: '无法读取范例。',
} as const;
export const EXEMPLAR_ELIGIBILITY_LABELS: Readonly<Record<ExemplarProjection['eligibility'], string>> = { 'house-only': '仅本社', excluded: '明确排除', deferred: '稍后决定' };

/** Historical/imported entries have only a type; a custom document title stays verbatim. */
export function exemplarTitle(book: Pick<ExemplarBookProjection, 'bookTitle'>, entry: { readonly title?: string; readonly typeLabel: string }): string {
  return entry.title && entry.title !== entry.typeLabel ? entry.title : `《${book.bookTitle}》${entry.typeLabel}`;
}

export function exemplarKind(entry: { readonly typeId: string; readonly typeLabel: string }): string {
  if (entry.typeId.startsWith('readers-report-')) return entry.typeLabel.startsWith('审稿意见') ? entry.typeLabel : `审稿意见 · ${entry.typeLabel}`;
  return `衍生稿件 · ${entry.typeLabel}`;
}

export function exemplarKindFilter(entry: { readonly typeId: string }): string {
  return entry.typeId.startsWith('readers-report-') ? 'readers-report' : entry.typeId;
}

// ---- 审稿意见 offered into 范例 (Issue #429, S81c remainder; KB-006) --------------------------------------------------------

/** Which version of a 审稿意见 is offered: the one 图书交付包 pins. */
export const EXEMPLAR_READERS_REPORT_PINS: Readonly<Record<ReadersReportExemplarProjection['pin'], string>> = {
  designation: '设为发稿版本时的最新一版',
  later: '发稿版本设定后才起草，按现在的最新一版',
};
/** The one action on an offered 审稿意见: the editor admits it, under the eligibility it comes with. */
export const EXEMPLAR_READERS_REPORT_ADMIT = '归入本社范例';
export const EXEMPLAR_READERS_REPORT_STATUS = {
  admitting: '正在归入范例…',
  admitted: '审稿意见已归入范例',
  failed: '无法归入范例。',
} as const;

/** Where an offered 审稿意见's admission stands, in words: not yet, this version, or an earlier version. */
export function readersReportExemplarAdmission(admission: ReadersReportExemplarProjection['admission'], instant: (iso: string) => string): string {
  if (admission.state === 'admitted' && admission.admittedAt !== null) return `已归入于 ${instant(admission.admittedAt)}`;
  if (admission.state === 'superseded') return '此前归入的是另一版；这一版尚未归入';
  return '尚未归入：由你决定是否归入范例';
}

/** Version and pin facts shown below the report's title, beside its admission history. */
export function readersReportExemplarFacts(entry: ReadersReportExemplarProjection, instant: (iso: string) => string): string {
  return `版本 ${entry.version} · 保存于 ${instant(entry.savedAt)} · ${EXEMPLAR_READERS_REPORT_PINS[entry.pin]}`;
}

/** Who a published Book is attributed to, as its 人员 read now. */
export function exemplarAttribution(book: Pick<ExemplarBookProjection, 'authors' | 'editors'>): string {
  const authors = book.authors.length === 0 ? '未填写' : book.authors.join('、');
  const editors = book.editors.length === 0 ? '未填写' : book.editors.join('、');
  return `作者：${authors} · 责编：${editors}`;
}

/**
 * The Book's latest designation — which time it was set and when (Issue #427 review) — and, when a 撤回 holds it, that what
 * the Book delivers from then on waits for another 发稿版本 (ADR 0040).
 */
export function exemplarDesignation(book: Pick<ExemplarBookProjection, 'designatedAt' | 'publicationOrdinal' | 'withdrawn' | 'imported'>, instant: (iso: string) => string): string {
  if (book.imported) return `以前出版的图书 · 导入于 ${instant(book.designatedAt)}`;
  const designated = `第 ${book.publicationOrdinal} 次设为发稿版本于 ${instant(book.designatedAt)}`;
  return book.withdrawn ? `${designated} · ${MAINTENANCE_WITHDRAWN}；之后交付的衍生稿件，另设发稿版本后才归入` : designated;
}

/** Delivery/import and history facts shown below the document's custom title. */
export function exemplarFacts(exemplar: ExemplarProjection, instant: (iso: string) => string): string {
  if (exemplar.imported) return `版本 ${exemplar.version} · 导入于 ${instant(exemplar.archivedAt)} · 原件：${exemplar.imported.sourceName}` +
    (exemplar.earlierVersionCount > 0 ? ` · 此前导入过 ${exemplar.earlierVersionCount} 个版本` : '');
  const named = exemplar.earlierVersions.join('、');
  const earlier = exemplar.earlierVersionCount === 0
    ? ''
    : exemplar.earlierVersionCount > exemplar.earlierVersions.length
      ? ` · 此前还交付过 ${exemplar.earlierVersionCount} 个版本，最近的是版本 ${named}`
      : ` · 此前还交付过版本 ${named}`;
  return `版本 ${exemplar.version} · 交付给${exemplar.deliveredTo}于 ${instant(exemplar.deliveredAt)} · 归入于 ${instant(exemplar.archivedAt)}${earlier}`;
}

/**
 * The imported 范例 of a Book that no longer read, said as 写作任务 says it (Issue #799, #800): how many are damaged and which,
 * each named by Book and document type, while the rest of the Book stays listed.
 */
export function exemplarSkippedNote(skipped: ReadonlyArray<string>): string {
  return `另有 ${skipped.length} 份范例记录已损坏，无法读取：${skipped.map((title) => `《${title}》`).join('、')}`;
}

// ---- 工序与规则's expert 工序 (Issue #427, plan slice S79d; KB-010, REUSE-029, REUSE-030) --------------------------------

export const PROCEDURES_HEADING = '专家经验工序';
export const RULES_HEADING = '快速开始 · 默认执行规则';
/**
 * The native artifact in the house's words (editor-surfaces §10): 本社方案 vN in its lifecycle — as the Book card reads it —
 * and how many Books enabled it. Its identity and version identifiers stay in 查看技术详情 (ADR 0071 §1).
 */
export function artifactLine(artifact: Pick<KnowledgeArtifactProjection, 'title' | 'revision' | 'state' | 'enabledBooks'>): string {
  const named = artifact.revision === null ? artifact.title : `${artifact.title} v${artifact.revision}`;
  if (artifact.state === 'unavailable-needs-attention') return `${named} · 不可用 · 需要处理`;
  if (artifact.state === 'available-to-install') return `${named} · 可获取 · 尚未安装`;
  const enabled = artifact.enabledBooks === 0 ? '还没有图书启用' : `已为 ${artifact.enabledBooks} 本书启用`;
  return `${named} · 已安装 · ${enabled}`;
}

// ---- 资料库 (Issue #427, plan slice S79c; KB-007, KB-002, ATTN-009, LEARN-004 to LEARN-010) ------------------------------

export const LIBRARY_ADD = '放入资料…';
export const LIBRARY_ADD_CONFIRM = '放入资料库';
export const LIBRARY_CANCEL = '取消';
export const LIBRARY_ATTRIBUTE = '定给谁用…';
export const LIBRARY_ATTRIBUTE_CONFIRM = '确定给谁用';
export const LIBRARY_ELIGIBILITY = '定是否可用于学习…';
export const LIBRARY_ELIGIBILITY_CONFIRM = '记录决定';
export const LIBRARY_EMPTY = '暂无资料，放入后可供任务参考。';
export const LIBRARY_TITLE_LABEL = '标题';
export const LIBRARY_KIND_LEGEND = '这是什么';
export const LIBRARY_ATTRIBUTION_TERM = '给谁用';
export const LIBRARY_ELIGIBILITY_TERM = '是否可用于学习';
export const LIBRARY_HOUSE = '本社';
export const LIBRARY_USE = '给谁用…';
export const LIBRARY_USE_LATER = '暂不使用';
export const LIBRARY_USE_CONFIRM = '确认';
export const LIBRARY_USE_SELECTED = '已选';
export const LIBRARY_BOOKS_FIRST = '回到图书首页';
export const libraryBookLabel = (title: string): string => `《${title}》`;
export const libraryUseRecorded = (material: LibraryMaterialProjection, recorded: boolean): string => recorded
  ? `已记录「${material.title}」的决定：${libraryReferenceLine(material)}。`
  : `「${material.title}」的使用范围没有变化：${libraryReferenceLine(material)}。`;
export const LIBRARY_SERIES = '书系';
/** A Series cannot be named until Series exist (Issue #63, S28); the choice is shown, and says why it is not there. */
export const LIBRARY_SERIES_UNAVAILABLE = '还没有书系：书系接通后，才能把资料归到书系。';
export const LIBRARY_SERIES_ELIGIBILITY = '纳入当前书系';
export const LIBRARY_SERIES_ELIGIBILITY_UNAVAILABLE = '这份资料没有归到书系。';
export const LIBRARY_NO_ATTRIBUTION = '尚未定给谁用';
export const LIBRARY_NO_ELIGIBILITY = '尚未定';
export const LIBRARY_ELIGIBILITY_NEEDS_ATTRIBUTION = '先定给谁用，再定是否可用于学习。';
export const LIBRARY_ELIGIBILITY_RESET = '给谁用改了：是否可用于学习要按新的范围重新定，之前的决定仍留在记录里。';
export const LIBRARY_RECOMMENDED = '建议';
export const LIBRARY_REASON_LABEL = '补充说明 · 可不填';
/** What eligibility does and does not do (LEARN-009, LEARN-010), said once beside the choice. */
export const LIBRARY_ELIGIBILITY_BOUNDARY = '是否可用于学习只决定它能不能在所选范围内形成学习信号：不会启用审阅偏好，不会扩大任务的读取范围，也不允许把它发送出去。';
/** The wider choice's consequence, shown inline when it is chosen (LEARN-005, LEARN-012). */
export const LIBRARY_HOUSE_CONSEQUENCE = '纳入本社经验：本社以后的图书都可能从它学习。';
export const LIBRARY_STATUS = {
  loading: '正在读取资料库…',
  opened: '资料库已打开',
  unavailable: '无法读取资料库。',
  choosing: '正在读取所选文件…',
  cancelled: '没有选择文件。',
  adding: '正在放入资料库…',
  addFailed: '无法放入这个文件。',
  deciding: '正在记录决定…',
  decideFailed: '无法记录这个决定。',
  loadingMore: '正在读取更多资料…',
  loadingBooks: '正在读取图书…',
  booksFailed: '无法读取图书列表。',
} as const;
/** Reads the next page of items, and of the Books an attribution can name (Issue #427 review). */
export const LIBRARY_MORE = '更多资料…';
export const LIBRARY_BOOKS_MORE = '更多图书…';

export const LIBRARY_KIND_LABELS: Readonly<Record<LibraryMaterialKind, string>> = { book: '图书', paper: '论文', document: '资料', web: '网页' };
export const LIBRARY_FORMAT_LABELS: Readonly<Record<LibraryMaterialFormat, string>> = {
  DOCX: 'Word',
  DOC: 'Word 97-2003',
  PDF: 'PDF',
  ODT: 'OpenDocument',
  RTF: 'RTF',
  TXT: '纯文本',
  MD: 'Markdown',
  HTML: '网页文件',
  EPUB: 'EPUB',
  UNKNOWN: '其他格式',
};

/** A file's size as the editor reads it. */
export function libraryBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} 字节`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function libraryPreviewHeading(preview: Pick<LibraryMaterialPreviewProjection, 'source'>): string {
  return `放入资料库：${preview.source.displayName}`;
}

export function libraryPreviewFacts(preview: Pick<LibraryMaterialPreviewProjection, 'source'>): string {
  return `${LIBRARY_FORMAT_LABELS[preview.source.format]}${technicalWords(` · ${libraryBytes(preview.source.bytes)}`)} · 原文件保持不变`;
}

/** What arrived, how big it is, and when. */
export function librarySourceLine(material: Pick<LibraryMaterialProjection, 'source' | 'recordedAt'>, instant: (iso: string) => string): string {
  return `${material.source.displayName} · ${LIBRARY_FORMAT_LABELS[material.source.format]}${technicalWords(` · ${libraryBytes(material.source.bytes)}`)} · 放入于 ${instant(material.recordedAt)}`;
}

/** One Learning Eligibility choice as the chooser offers it and the card states it (LEARN-004 to LEARN-006). */
export function eligibilityChoiceLabel(choice: LearningEligibilityChoice, bookTitle: string | null): string {
  switch (choice) {
    case 'book':
      return `仅纳入《${bookTitle ?? ''}》`;
    case 'house':
      return '纳入本社经验';
    case 'excluded':
      return '明确排除';
    case 'deferred':
      return '稍后决定';
  }
}

/** Where the item belongs now. */
export function libraryAttributionLine(material: Pick<LibraryMaterialProjection, 'attribution'>): string {
  if (material.attribution === null) return LIBRARY_NO_ATTRIBUTION;
  return material.attribution.scope === 'book' ? `《${material.attribution.bookTitle}》` : LIBRARY_HOUSE;
}

/** The Learning Eligibility that stands under that attribution, with the editor's note. */
export function libraryEligibilityLine(material: Pick<LibraryMaterialProjection, 'eligibility'>): string {
  if (material.eligibility === null) return LIBRARY_NO_ELIGIBILITY;
  const note = material.eligibility.reason === null ? '' : `（说明：${material.eligibility.reason}）`;
  return `${eligibilityChoiceLabel(material.eligibility.choice, material.eligibility.bookTitle)}${note}`;
}

/** Whose Tasks may list it under 允许参考 (KB-007), or what it still waits for. */
export function libraryReferenceLine(material: Pick<LibraryMaterialProjection, 'reference' | 'eligibility' | 'attribution' | 'notUsed'>): string {
  if (material.reference.state === 'available') {
    return material.reference.scope === 'book' ? `《${material.reference.bookTitle}》的任务可参考` : '本社可参考';
  }
  return material.notUsed !== undefined || material.eligibility?.choice === 'deferred' ? LIBRARY_USE_LATER : material.attribution === null ? '还不能参考：先选给谁用' : '还不能参考：请确认给谁用';
}

/** The decisions on record: how many, and — past the latest the card names — that only those are listed. */
export function libraryDecisionsSummary(count: number, shown: number = count): string {
  return shown < count ? `决定记录（${count}，列出最近 ${shown} 条）` : `决定记录（${count}）`;
}

/** One decision on record, oldest first: a later one supersedes it and neither is rewritten (LEARN-007). */
export function libraryDecisionLine(entry: LibraryMaterialDecisionProjection, instant: (iso: string) => string): string {
  const { decision } = entry;
  const what = decision.kind === 'attribution'
    ? `${LIBRARY_ATTRIBUTION_TERM}：${decision.scope === 'book' ? `《${decision.bookTitle}》` : LIBRARY_HOUSE}`
    : `${LIBRARY_ELIGIBILITY_TERM}：${eligibilityChoiceLabel(decision.choice, decision.bookTitle)}${decision.reason === null ? '' : `（说明：${decision.reason}）`}`;
  return `第 ${entry.ordinal} 条 · ${what} · 本机编辑 · ${instant(entry.recordedAt)}`;
}

export function libraryAdded(title: string): string {
  return `已放入资料库：「${title}」。`;
}

export function libraryAttributed(title: string, where: string): string {
  return `已记录给谁用：「${title}」给${where}用。`;
}

export function libraryEligibilityDecided(title: string, choice: string): string {
  return `已记录是否可用于学习：「${title}」 · ${choice}。`;
}

// ---- 资料索引 (Issue #428, plan slice S80a; editor-surfaces §8.4, V2-UX-KB-009, ATTN-009) -------------------------------

/** The five layers of KB-009 in their order, and the two parts the text layer names: recognition and 来源译文. */
export const MATERIAL_INDEX_LAYERS = ['original', 'metadata', 'text', 'recognition', 'translation', 'segments'] as const;
export const MATERIAL_INDEX_LAYER_TERMS: Readonly<Record<(typeof MATERIAL_INDEX_LAYERS)[number], string>> = {
  original: '原件',
  metadata: '元数据',
  text: '提取全文',
  recognition: '文字识别',
  translation: '来源译文',
  segments: '分段与锚点',
};
export const MATERIAL_INDEX_TERM = '资料索引';
/** What a layer this build does not provide says: never imitated, never hidden (Owner 2026-10-09, option 乙). */
export const MATERIAL_INDEX_NEEDS_DEPENDENCY = '未提供（需要本地依赖）';
/**
 * 相似段落检索 (Issue #892): ranked by words on this machine as soon as the index is built, nothing to build (R5-F2c) — and,
 * with a fast model connected, widened and re-ordered by it (R5-F2b), which sends the search words and the candidate snippets.
 */
export const MATERIAL_VECTORS_SEARCH_LABEL = '相似段落检索';
export const MATERIAL_VECTORS_SEARCH = '检索';
/** What a search may send, said beside every 相似段落检索 field before the editor searches (0.7.9 review 2.3). */
export const RETRIEVAL_ASSIST_NOTE = '已连接较轻模型时，检索词和候选片段会发给它做扩展和重排；没有连接或连不上时，只在本机按字面检索。';
/** What left the machine for the search just answered, said beside its results: never 本机 when the words were sent. */
export const RETRIEVAL_ASSIST_LINES: Readonly<Record<RetrievalAssistMode, string>> = {
  'fast-model': '本次：较轻模型参与了扩展和重排。',
  'fast-model-unused': '本次：已发给较轻模型，但没有用上，结果按本机字面检索。',
  local: '本次：没有发送，只在本机按字面检索。',
};
export const MATERIAL_VECTORS_SEARCH_NOTE = `结果仅供参考，原文以分段为准。${RETRIEVAL_ASSIST_NOTE}`;
export const MATERIAL_VECTORS_SEARCH_FAILED = '暂时无法检索，请重试。';
/** 生成来源译文 (Issue #892): a non-Chinese item's machine translation, asked for under the selected policy's rule. */
export const MATERIAL_TRANSLATION_REQUEST = '生成来源译文';
export const MATERIAL_TRANSLATION_FAILED = '暂时无法生成来源译文，请重试。';
/** What a translation shown beside its paragraph is called: the machine's, never the original. */
export const MATERIAL_TRANSLATION_TERM = '来源译文';
/** What the index is and is not, said once on the card (KB-009). */
export const MATERIAL_INDEX_BOUNDARY = '索引只在本机建立，任务的读取和发送范围以计划为准。';
export const MATERIAL_SEGMENTS_OPEN = '查看分段';
export const MATERIAL_SEGMENTS_CLOSE = '收起分段';
export const MATERIAL_SEGMENTS_PREVIOUS = '上一页';
export const MATERIAL_SEGMENTS_NEXT = '下一页';
export const MATERIAL_SEGMENTS_FAILED = '暂时无法读取分段，请重试。';

// Ordinary mode names the editor's situation, not the dependency, bound or DTD behind it (Issue #1431 item 87).
export const MATERIAL_INDEX_REASONS: Readonly<Record<MaterialIndexReason, string>> = {
  get 'needs-local-dependency'() { return technicalWords('读取这种格式的文字需要本地依赖，尚未提供', '暂不支持这种格式'); },
  'format-unsupported': 'AI7 还不能提取这种格式的文字',
  get 'over-bound'() { return technicalWords('超出本地读取边界（文件或其中的段落过大）', '文件过大，暂时无法读取'); },
  unreadable: '文件无法读取，或内容已损坏',
  'original-changed': '本机保存的原件与放入时的记录不一致',
  empty: '文件里没有可提取的文字',
  encrypted: '文件已加密或带有版权保护（DRM），AI7 不读取其中的文字',
  get 'external-entity'() { return technicalWords('文件声明了实体或内部文档类型定义，AI7 为安全起见不读取', '为安全起见，AI7 不读取这个文件'); },
  'needs-recognition': '这份 PDF 没有可用的文字层（像是扫描件），需要先识别文字',
};

/** One 相似段落检索 candidate's anchor: its page and place on it for a PDF, its position otherwise. */
export function materialParagraphAnchorLabel(paragraph: number, page: number | null, pageParagraph: number | null): string {
  return page === null || pageParagraph === null ? `第 ${paragraph} 段` : `第 ${page} 页第 ${pageParagraph} 段`;
}

/** How many candidates 相似段落检索 found. */
export function materialVectorResultsHeading(count: number): string {
  return count === 0 ? '没有找到相近的段落。' : `相近段落：${count} 条（按相近程度排序；原文以分段为准）`;
}

/** The index as a whole, in one line beside its term. */
export function materialIndexStateLine(index: MaterialIndexProjection): string {
  // Ordinary mode reads whether the material can be read (Issue #1431 item 86).
  if (!technicalLayerVisible) {
    switch (index.state) {
      case 'queued': return '等待提取';
      case 'indexing': return '正在提取…';
      case 'complete': return '可阅读';
      case 'unsupported': return index.reason === 'needs-recognition' ? '需要识别文字' : '暂不支持这种格式';
      case 'failed': return `无法读取：${MATERIAL_INDEX_REASONS[index.reason ?? 'unreadable']}`;
    }
  }
  switch (index.state) {
    case 'queued':
      return '等待建立索引';
    case 'indexing':
      return '正在本机建立索引…';
    case 'complete':
      return '已在本机建好';
    case 'unsupported':
      return index.reason === 'needs-recognition' ? '已建好可读的层；扫描件需要先识别文字' : '已建好可读的层；这种格式的文字未能提取';
    case 'failed':
      return `未能提取文字：${MATERIAL_INDEX_REASONS[index.reason ?? 'unreadable']}`;
  }
}

function waiting(index: MaterialIndexProjection): string {
  return index.state === 'indexing' ? '正在建立…' : '等待建立索引';
}

/** One layer's state in the editor's words: what it holds, or why it holds nothing. */
export function materialIndexLayerLine(index: MaterialIndexProjection, layer: (typeof MATERIAL_INDEX_LAYERS)[number]): string {
  const state = index.layers[layer];
  const metadata = index.metadata;
  switch (layer) {
    case 'original':
      return '已原样保存在本机';
    case 'metadata': {
      if (state === 'pending' || metadata === null) return waiting(index);
      if (index.state !== 'complete') return '已记录文件名、格式、大小与摘要';
      const language = metadata.language === 'zh' ? '中文' : metadata.language === 'other' ? '非中文' : '没有文字';
      const own = metadata.documentTitle === null ? '' : ` · 文件自带标题「${metadata.documentTitle}」`;
      return `${language} · ${metadata.paragraphs} 段 · ${metadata.headings} 个标题${own}`;
    }
    case 'text':
      if (state === 'pending') return waiting(index);
      if (state === 'complete') return `已提取 ${metadata?.characters ?? 0} 字`;
      if (state === 'deferred') return MATERIAL_INDEX_NEEDS_DEPENDENCY;
      return `未能提取：${MATERIAL_INDEX_REASONS[index.reason ?? 'unreadable']}`;
    case 'recognition':
      if (state === 'pending') return waiting(index);
      if (state === 'deferred') return index.reason === 'needs-recognition' ? '需要识别：这份 PDF 没有文字层，文字识别尚未提供' : `${MATERIAL_INDEX_NEEDS_DEPENDENCY}：扫描件要先识别文字`;
      return '不需要：文件里就是文字';
    case 'translation': {
      const translation = index.translation;
      if (state === 'pending') return '等待提取全文';
      if (state === 'not-needed') return metadata?.language === 'none' ? '不需要：没有可译的文字' : '不需要：中文资料';
      if (translation === null) return '没有提取出全文，无从翻译';
      if (state === 'building') return `正在生成… 已译 ${translation.translated} / ${translation.total} 段`;
      if (state === 'complete') return technicalWords(`已生成 ${translation.total} 段（${translation.model ?? '模型'}）；译文只供对照，不替换原文`, `已生成 ${translation.total} 段 AI 译文，只供对照`);
      if (state === 'partial') return `已生成 ${translation.translated} / ${translation.total} 段${translation.lastFailure === null ? '' : `；${translation.lastFailure}`}`;
      return translation.lastFailure === null ? '未生成：非中文资料可以「生成来源译文」（每次至多 1,000 段）' : `未生成：${translation.lastFailure}`;
    }
    case 'segments':
      if (state === 'pending') return '等待提取全文';
      if (state === 'complete' && metadata !== null) {
        return metadata.pages !== null
          ? `${metadata.paragraphs} 段 · ${metadata.sentences} 句 · ${metadata.pages} 页；每句可按「第 p 页第 m 段第 s 句」引用`
          : `${metadata.paragraphs} 段 · ${metadata.sentences} 句；每句可按「第 n 段第 m 句」引用${technicalWords('（这种格式没有页码，锚点是位置）')}`;
      }
      return '没有提取出全文，无从分段';
  }
}

/**
 * 来源译文 as ordinary mode reads it (0.7.9 review, BUG-19): its progress, that it is done, or why it stopped — the layer's own
 * line, the failure's code left to the developer layer.
 */
export function materialTranslationLine(index: MaterialIndexProjection): string {
  return `${MATERIAL_TRANSLATION_TERM}：${materialIndexLayerLine(index, 'translation').replace(/（[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+）/gu, '')}`;
}

/**
 * A sentence's position anchor (KB-009): the paragraph and the sentence, as a citation names it — for a PDF paragraph (Issue
 * #892), its page and its place on that page.
 */
export function materialAnchorLabel(paragraph: number, sentence: number, page: { readonly page: number; readonly paragraph: number } | null = null): string {
  return page === null ? `第 ${paragraph} 段第 ${sentence} 句` : `第 ${page.page} 页第 ${page.paragraph} 段第 ${sentence} 句`;
}

/** Which paragraphs a page of 查看分段 shows, of how many. */
export function materialSegmentsHeading(page: Pick<MaterialSegmentsPageProjection, 'from' | 'segments' | 'total'>): string {
  const last = page.from + page.segments.length - 1;
  return `分段：第 ${page.from}–${last} 段，共 ${page.total} 段`;
}

/** 索引完成 in 待我处理 (ATTN-009): how the build went, in the card's words. */
export function materialIndexCompletedReason(outcome: 'complete' | 'unsupported' | 'failed'): string {
  // Ordinary words for what can now be read (Issue #1431 item 89).
  if (!technicalLayerVisible) {
    return outcome === 'complete' ? '资料已准备好，可以阅读和检索。'
      : outcome === 'unsupported' ? '资料已加入，但这种格式的文字未能提取，暂不能阅读全文。' : '资料已加入，但没能提取文字：打开资料看原因。';
  }
  switch (outcome) {
    case 'complete':
      return '资料索引已在本机建好：原件、元数据、全文与分段锚点都已就绪。';
    case 'unsupported':
      return '资料索引已建好可读的层：原件与元数据已就绪，这种格式的文字未能提取。';
    case 'failed':
      return '资料索引已建立，但没能提取文字：打开资料看原因。';
  }
}

// ---- 工序与规则 › 自定义分析维度 (Issue #922, wave 10 slice 7f; ADR 0090 item 4) ----------------------------------------------

export const CUSTOM_DIMENSIONS_HEADING = '自定义分析维度';
export const CUSTOM_DIMENSIONS_NOTE =
  '写一个提问，AI7 会在「分析 › 自定义」里对书的每个部分作答，并标出所依据的原文；名称只在本机显示，不会发送；提问里不要放稿件原文。';
export const CUSTOM_DIMENSIONS_EMPTY = '还没有自定义分析维度。';
export const CUSTOM_DIMENSION_NEW = '新建维度…';
export const CUSTOM_DIMENSION_REVISE = '修改为新版本…';
export const CUSTOM_DIMENSION_SAVE = '保存并启用';
export const CUSTOM_DIMENSION_CANCEL = '取消';
export const CUSTOM_DIMENSION_ENABLE = '启用';
export const CUSTOM_DIMENSION_STOP = '停用';
export const CUSTOM_DIMENSION_TITLE_LABEL = '维度名称';
export const CUSTOM_DIMENSION_TEMPLATE_LABEL = '对每个部分的提问';
export const CUSTOM_DIMENSION_TEMPLATE_PLACEHOLDER = '可用 {本单元} 代指正在回答的那一部分';
export const CUSTOM_DIMENSION_FIXED_SUMMARY = 'AI7 固定的部分';
export const CUSTOM_TAB_NEW_HEADING = '新建自定义分析维度';
export const CUSTOM_DIMENSION_TEMPLATE_HINT = '用中文写一段，最多 400 字；可以用 {本单元} 代指正在回答的那一部分，不要粘贴稿件原文。';
/** What AI7 fixes for every dimension, in the editor's words, beside the template they write. */
export const CUSTOM_DIMENSION_FIXED_LINES = [
  '回答格式由 AI7 固定：每条回答不超过 300 字，附一段不超过 80 字的原文引文与所在段落，以及不超过 120 字的把握说明；不打分。',
  '权限上限由 AI7 固定：只读当前这本书的稿件，不改动稿件，不使用联网或本机工具，不跨部分归纳。',
] as const;
export const CUSTOM_DIMENSION_STOP_NOTE = '停用后这个版本不能再运行；已经用它完成的分析仍然保留，并一直标明所用的版本。';

export function customDimensionVersionLine(version: { version: number; stateLabel: string; taskCount: number }): string {
  return `${technicalWords(`第 ${version.version} 版 · `)}${version.stateLabel} · ${version.taskCount === 0 ? '还没有运行过' : `用于 ${version.taskCount} 项任务`}`;
}

export function customDimensionSavedLine(title: string): string {
  return `已保存并启用「${title}」，可在分析中运行。`;
}

export function customDimensionEnabledLine(title: string, version: number): string {
  return `已启用「${title}」${technicalWords(`（第 ${version} 版）`)}；可以在书的「分析 › 自定义」中运行。`;
}

/** The one question before 停用 in place: it is final for the version and holds for every Book. */
export function customDimensionStopAsk(title: string): string {
  return `停用「${title}」后，它在所有图书里都不能再运行，且不能撤销；已有的分析仍保留。要停用吗？`;
}

export function customDimensionStoppedLine(title: string, version: number): string {
  return `已停用「${title}」${technicalWords(`（第 ${version} 版）`)}；已完成的分析仍保留。`;
}
