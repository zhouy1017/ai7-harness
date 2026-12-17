import {
  RESEARCH_EVIDENCE_STALE_LABEL,
  SOURCE_TRANSLATION_LABEL,
  type ResearchEvidenceBookProjection,
  type ResearchEvidenceFindingProjection,
  type ResearchEvidenceProjection,
  type RendererApi,
  type EvidenceSourceCardProjection,
  type ReviewEvidenceSource,
  type SourceIdentityInput,
} from '../shared/protocol.js';
import { findingEvidenceSources } from '../shared/report-wording.js';
import { technicalWords } from './technical-layer.js';
import { webSourceName } from './source-link.js';

/**
 * The words of 来源与证据 and of a 事实核查 finding's sources (Issue #425, plan slice S70; V2-UX-SRC-013, EGR-003, FACT-007,
 * FACT-009). Pure: every line is a function of the projection and the instant formatter it is handed, so the unit suite reads
 * exactly what the editor reads. No line calls a source a verdict: a source is what was captured and whether the cited words
 * are in it, never 已验证.
 */
export const SOURCES_TITLE = '来源与证据';
export const SOURCES_ENTRY_LABEL = '来源与证据';
export const SOURCES_LEDE = '来源可能是完整页面或检索片段；引文对应只核对词句，不代表事实结论。';
export const SOURCES_STATUS = {
  leaving: '正在保存并打开来源与证据…',
  loading: '正在读取来源与证据…',
  opened: '已打开来源与证据。',
  unavailable: '无法读取来源与证据。',
  openFailed: '无法打开来源与证据。',
  saving: '正在保存为来源材料…',
  get saved() { return technicalWords('已保存为来源材料：资料库里多了一份网页资料，归属与学习准入由你决定。', '已保存到资料库，可调整所属图书和使用范围'); },
  saveFailed: '无法保存为来源材料。',
} as const;
export const SOURCES_MORE = '更多来源';
export const SOURCE_SAVE_ACTION = '保存为来源材料';
export const SOURCE_SAVE_NOTE = '仅在本机资料库保存；不发布、导出、发送或授予任务读取。';
export const SOURCE_ORIGINAL_LABEL = '原文';
export const SOURCE_TRANSLATION_MACHINE = '机器翻译，仅供理解；以原文为准。';
export const SOURCE_UNITS_HEADING = '各部分的联网核查';
export const SOURCE_FOR_SENTENCE = '为稿件这句找的：';
export const SOURCE_FOR_NO_SENTENCE = '没有对应稿件里的哪一句。';
/** A factual card's way to the row 来源与证据 archives (Issue #1174). */
export const FINDING_EVIDENCE_OPEN = '在来源与证据中查看';

type InstantLabel = (iso: string) => string;

/** The site a source names: its title, else its domain — never the raw address (Issue #1683). */
export function sourceName(record: Pick<ResearchEvidenceProjection, 'sourceTitle' | 'url'>): string {
  return webSourceName(record.sourceTitle, record.url);
}

/** 「为稿件这句找的：「…」」 (Issue #1683): the manuscript sentence a retained row was kept for, from the read alone. */
export function sourceFindingLine(record: Pick<ResearchEvidenceProjection, 'findingId' | 'runRecordId' | 'claim'>, findings: ResearchEvidenceBookProjection['findings']): string | null {
  if (record.findingId === null) return SOURCE_FOR_NO_SENTENCE;
  const quote = findings.find((entry) => entry.findingId === record.findingId && entry.runRecordId === record.runRecordId)?.quote
    ?? (record.claim?.origin === 'finding-quote' ? record.claim.text : null);
  return quote === null ? null : `${SOURCE_FOR_SENTENCE}「${quote}」`;
}

/** A finding card's source with the identity its 在浏览器中打开 sends: the result and card it was read from (renderer only). */
export interface FindingSourceEntry extends ReviewEvidenceSource {
  readonly identity?: SourceIdentityInput;
}

/** 「来源全文 · 取回于 …」: how the source was captured, and when. */
export function sourceCaptureLine(record: Pick<ResearchEvidenceProjection, 'captureLabel' | 'capturedAt'>, instant: InstantLabel): string {
  return `${record.captureLabel} · 取回于 ${instant(record.capturedAt)}`;
}

/** 「可能已过期（取回于 …，已超过 90 天）」, or `null` for a source still current. */
export function sourceStalenessLine(record: Pick<ResearchEvidenceProjection, 'staleness' | 'capturedAt'>, staleAfterDays: number, instant: InstantLabel): string | null {
  if (record.staleness.state !== 'possibly-stale') return null;
  const why = record.staleness.reasons.map((reason) => reason === 'age' ? `已超过 ${staleAfterDays} 天` : '之后再次取回时内容已变').join('，');
  return technicalWords(`${RESEARCH_EVIDENCE_STALE_LABEL}（取回于 ${instant(record.capturedAt)}，${why}）`, `${RESEARCH_EVIDENCE_STALE_LABEL} · ${why}`);
}

/** 「引文对应：对应 · 句 3」 — what the alignment found, and where — or why it found nothing. */
export function sourceAlignmentLine(record: Pick<ResearchEvidenceProjection, 'alignment' | 'alignmentLabel' | 'anchors' | 'claim' | 'captureState'>): string {
  if (record.captureState === 'failed') return `引文对应：${record.alignmentLabel}${technicalWords('（没有取回任何文字）', ' · 没有取回文字')}`;
  if (record.claim === null) return `引文对应：${record.alignmentLabel}${technicalWords('（没有发现引用这个来源）', ' · 没有发现引用这个来源')}`;
  const looked = record.claim.origin === 'basis-quotation' ? '依据中引用的词句' : '稿件引文';
  if (record.anchors.length === 0) return `引文对应：${record.alignmentLabel}${technicalWords(`（${looked}不在取回的文字里）`, ` · ${looked}不在取回的文字里`)}`;
  const sentences = [...new Set(record.anchors.map((anchor) => anchor.sentence))];
  return `引文对应：${record.alignmentLabel} · ${looked} · 第 ${sentences.join('、')} 句`;
}

/** The side-by-side reading of a translated passage: the original, then the labelled machine translation; `null` without one. */
export function sourceTranslationView(record: Pick<ResearchEvidenceProjection, 'translation' | 'passage'>): { original: string; label: string; text: string; note: string } | { refused: string } | null {
  const translation = record.translation;
  if (translation === null) return null;
  if (translation.state === 'refused') return { refused: `${SOURCE_TRANSLATION_LABEL}：${translation.reason}` };
  return { original: record.passage ?? '', label: SOURCE_TRANSLATION_LABEL, text: translation.text, note: SOURCE_TRANSLATION_MACHINE };
}

/** One source as a finding card lists it: its name, capture, alignment and staleness, in one line. */
export function findingSourceLine(record: ResearchEvidenceProjection, staleAfterDays: number, instant: InstantLabel): string {
  const stale = sourceStalenessLine(record, staleAfterDays, instant);
  return [`来源：${sourceName(record)}`, sourceCaptureLine(record, instant), sourceAlignmentLine(record).replace('引文对应：', ''), stale]
    .filter((part): part is string => part !== null).join(' · ');
}

/** The retained row of one finding: by the result identity both name, or by its place and words where an older projection has none. */
export function researchFindingOf(projection: Pick<ResearchEvidenceBookProjection, 'findings'>, finding: { blockId: string; quote: string; sourceFindingId?: string }): ResearchEvidenceFindingProjection | undefined {
  return projection.findings.find((entry) => entry.findingId === finding.sourceFindingId)
    ?? projection.findings.find((entry) => entry.blockId === finding.blockId && entry.quote === finding.quote);
}

/** The research reading of one finding: a line per retained source, or why there is none. `null` outside research Runs. */
export function findingResearchLines(projection: ResearchEvidenceBookProjection, finding: { blockId: string; quote: string; sourceFindingId?: string }, instant: InstantLabel): string[] | null {
  const research = researchFindingOf(projection, finding);
  if (research === undefined) return null;
  const records = projection.records.filter((record) => record.findingId === research.findingId && record.runRecordId === research.runRecordId);
  if (records.length === 0) return [research.label];
  return records.map((record) => findingSourceLine(record, projection.staleAfterDays, instant));
}

/**
 * Which search really ran, as the evidence recorded it (Issue #1771): never read from today's settings, and no service is
 * named by its identifier. `null` is a unit or source no search ran for, which says nothing.
 */
export function researchSearchSourceWords(source: ResearchEvidenceBookProjection['units'][number]['searchSource']): string | null {
  return source === 'model-native' ? '用的是模型自带的搜索' : source === 'configured-backend' ? '用的是已保存的检索服务' : null;
}

/** 「单元 2 · 联网核查已完成 · 检索 1 次 · 用的是模型自带的搜索 · 留存取回 1 次 · 1 个来源未能取回 · 1 条发现没有外部来源」. */
export function researchUnitLine(unit: ResearchEvidenceBookProjection['units'][number]): string {
  if (unit.retentionFailure !== undefined) return `${technicalWords(`阅读范围 ${unit.unitOrdinal}`, `正文第 ${unit.unitOrdinal} 部分`)} · 来源留存失败${technicalWords(`（${unit.retentionFailure === 'storage' ? '保存失败' : '处理失败'}）`, ` · ${unit.retentionFailure === 'storage' ? '保存失败' : '处理失败'}`)}；没有可查看的留存来源。`;
  return [
    technicalWords(`阅读范围 ${unit.unitOrdinal}`, `正文第 ${unit.unitOrdinal} 部分`), unit.label, `检索 ${unit.searchCalls} 次`, researchSearchSourceWords(unit.searchSource), `留存取回 ${unit.retentionFetches} 次`,
    unit.failedRetrievals > 0 ? `${unit.failedRetrievals} 个来源未能取回全文` : null,
    unit.unsupportedFindings > 0 ? `${unit.unsupportedFindings} 条发现没有可留存的外部来源` : null,
  ].filter((part): part is string => part !== null).join(' · ');
}

/** Read all source pages for this exact Task and review finding; every individual response remains bounded. */
export async function readFindingResearch(api: Pick<RendererApi, 'inspectResearchEvidence'>, bookId: string, taskIntentId: string, reviewFindingId: string): Promise<ResearchEvidenceBookProjection> {
  let answer = await api.inspectResearchEvidence({ bookId, taskIntentId, reviewFindingId });
  const records = [...answer.records];
  while (answer.next !== null) {
    answer = await api.inspectResearchEvidence({ bookId, taskIntentId, reviewFindingId, after: answer.next });
    records.push(...answer.records);
  }
  return { ...answer, records };
}

/**
 * The sources each factual finding of one Review Run lists on its card (ADR 0095 §5; Issue #1174): the finding's latest result
 * in the Run, that result's source cards less the excluded ones, joined to the retained 来源与证据 rows — the reads the
 * 审阅报告 records. `research` is the retained reading already in hand per finding; `only` reads one finding. A failed read
 * grants no source.
 */
type VerificationApi = Pick<RendererApi, 'inspectFactualVerification'>;
type LatestResults = Map<string, { resultId: string; taskIntentId: string }>;

// Every card of one run asks for the same pages. Reads of one Book's run that overlap share the one in flight, and each is dropped the moment it
// settles, so a later read — a retry after a failure included — reads again and nothing is kept (Issue #1967: the cards' own reads filled the
// service's pending queue).
const sharedReads = new WeakMap<VerificationApi, Map<string, Promise<LatestResults>>>();

function readLatestResults(api: VerificationApi, bookId: string, reviewRunId: string): Promise<LatestResults> {
  const reads = sharedReads.get(api) ?? new Map<string, Promise<LatestResults>>();
  sharedReads.set(api, reads);
  const key = JSON.stringify([bookId, reviewRunId]);
  const running = reads.get(key);
  if (running !== undefined) return running;
  const read = (async (): Promise<LatestResults> => {
    const latest: LatestResults = new Map();
    let after: number | null = null;
    do {
      const page = await api.inspectFactualVerification({ bookId, reviewRunId, after, chapterBlockId: null, outcome: null, severity: null, sourceCondition: null, actionNeed: null });
      for (const result of page.results) latest.set(result.reviewFindingId, result);
      after = page.nextCursor;
    } while (after !== null);
    return latest;
  })().finally(() => { reads.delete(key); });
  reads.set(key, read);
  return read;
}

export async function readFindingSources(
  api: Pick<RendererApi, 'inspectFactualVerification' | 'inspectEvidenceWorkspace' | 'inspectResearchEvidence'>,
  bookId: string, reviewRunId: string, research?: ReadonlyMap<string, ResearchEvidenceBookProjection>, only?: string,
): Promise<Map<string, FindingSourceEntry[]>> {
  let latest: LatestResults;
  const sources = new Map<string, FindingSourceEntry[]>();
  try {
    latest = await readLatestResults(api, bookId, reviewRunId);
  } catch {
    return sources;
  }
  for (const [findingId, { resultId, taskIntentId }] of latest) {
    if (only !== undefined && findingId !== only) continue;
    try {
      const cards: EvidenceSourceCardProjection[] = [];
      let sourcesAfter: number | null = null;
      do {
        const workspace = await api.inspectEvidenceWorkspace({ bookId, resultId, sourcesAfter });
        cards.push(...workspace.sources);
        sourcesAfter = workspace.nextSourceCursor;
      } while (sourcesAfter !== null);
      const retained = research?.get(findingId) ?? await readFindingResearch(api, bookId, taskIntentId, findingId);
      // The shared rows stay byte-identical to the report's; each is zipped with its card over the same filter.
      const kept = cards.filter((card) => card.excluded !== true);
      sources.set(findingId, findingEvidenceSources(cards, retained.records).map((row, index) => ({ ...row, identity: { bookId, resultId, cardId: kept[index]!.cardId } })));
    } catch { /* The read failure grants no source. */ }
  }
  return sources;
}
