import type { DatabaseSync } from 'node:sqlite';
import type { ReviewLedgerSourceRef } from '../../shared/protocol/review-ledger.js';
import { AnalysisError, requireAnalysis, sha256Hex } from '../analysis/canonical.js';
import { LibraryMaterialError, LibraryMaterialLedger } from '../library-materials.js';
import { MaterialIndexError, MaterialIndexLedger } from '../material-index.js';
import { ResearchEvidenceError, ResearchEvidenceLedger } from '../research-evidence.js';
import { SeriesError, SeriesLedger } from '../series.js';
import { SeriesExclusionError, SeriesExclusionLedger, coveringExclusions, excludedAfter, knowledgeMaterial } from '../series-exclusions.js';
import { SeriesKnowledgeError, SeriesKnowledgeLedger } from '../series-knowledge.js';
import { materialSettledReason } from '../task-material-references.js';
import { SERIES_KNOWLEDGE_CLAUSE_PREFIX, frozenSeriesScopes, seriesScopeChanged } from './series-consistency.js';

/**
 * Whether the materials a review rests on may still be used in its Book (Issue #1880; ADR 0113 §5), asked of the owner of each on
 * every read and kept nowhere here. Nothing answers for a material by default: one that is not found, belongs to another Book, has
 * moved or no longer reads is refused like one the editor withdrew, and the refusal says what would let it stand again.
 */
export interface SourceRefusal { readonly detail: string; readonly recovery: string }

export interface SourceCheck {
  /** `since` is the start of the review, for a source that does not say when it was used. */
  refusal(bookId: string, source: ReviewLedgerSourceRef, since?: string): SourceRefusal | null;
}

const REVIEW_AGAIN = '对受影响的部分重新审阅。';
const OWNER_ERRORS = [AnalysisError, LibraryMaterialError, MaterialIndexError, SeriesError, SeriesExclusionError, SeriesKnowledgeError, ResearchEvidenceError] as const;

export class ReviewLedgerSources implements SourceCheck {
  readonly #db: DatabaseSync;
  readonly #materials: LibraryMaterialLedger;
  readonly #indexes: MaterialIndexLedger;
  readonly #evidence: ResearchEvidenceLedger;

  constructor(db: DatabaseSync) {
    this.#db = db;
    // Records only: the ledger's data root serves the kept originals, which nothing here opens.
    this.#materials = new LibraryMaterialLedger(db, '');
    this.#indexes = new MaterialIndexLedger(db);
    this.#evidence = new ResearchEvidenceLedger(db);
  }

  refusal(bookId: string, source: ReviewLedgerSourceRef, since = ''): SourceRefusal | null {
    try {
      const usedAt = source.usedAt ?? since;
      switch (source.kind) {
        case 'library-material': return this.#material(bookId, source);
        case 'series-knowledge': return this.#knowledge(bookId, source.id, usedAt);
        case 'series-scope': return this.#scope(bookId, source.id, usedAt);
        case 'research-evidence': return this.#research(bookId, source);
        default: return { detail: '依据的来源类别无法识别，不能核对是否仍可使用。', recovery: REVIEW_AGAIN };
      }
    } catch (error) {
      // A record its own owner refuses proves nothing. Any other failure is not an answer about the source.
      if (!OWNER_ERRORS.some((owner) => error instanceof owner)) throw error;
      return { detail: `依据的来源无法核对：${(error as Error).message}`, recovery: `先在来源所在的页面处理这条记录，再${REVIEW_AGAIN}` };
    }
  }

  #material(bookId: string, source: ReviewLedgerSourceRef): SourceRefusal | null {
    const { title } = this.#materials.original(source.id);
    const available = (materialId: string, book: string): boolean => this.#materials.available(materialId, book);
    const recovery = `在资料库恢复允许参考后即可继续使用；或不用这份资料，${REVIEW_AGAIN}`;
    if (source.pin === undefined) return available(source.id, bookId) ? null : { detail: `资料《${title}》现在不能用于这本书。`, recovery };
    try {
      this.#indexes.verifyForTask({ bookId, references: [{ materialId: source.id, indexDigest: source.pin }] }, source.id, available);
      return null;
    } catch (error) {
      const settled = error instanceof MaterialIndexError ? materialSettledReason(error.code) : null;
      if (settled === null) throw error;
      return { detail: `资料《${title}》：${settled}。`, recovery: (error as MaterialIndexError).code === 'MATERIAL_REFERENCE_UNAVAILABLE' ? recovery : `先在资料库处理这份资料，再${REVIEW_AGAIN}` };
    }
  }

  #left(bookId: string, seriesId: string): SourceRefusal | null {
    const series = new SeriesLedger(this.#db);
    return series.latest(seriesId, bookId)?.kind === 'add' ? null
      : { detail: `这本书已不在书系「${series.find(seriesId)?.title ?? '未知'}」中，不能再用它的书系知识。`, recovery: `重新加入书系，或不用书系知识，${REVIEW_AGAIN}` };
  }

  #knowledge(bookId: string, revisionId: string, usedAt: string): SourceRefusal | null {
    const row = this.#db.prepare('SELECT r.item_id, i.series_id FROM series_knowledge_revisions r JOIN series_knowledge_items i ON i.item_id = r.item_id WHERE r.revision_id = ?').get(revisionId);
    if (row === undefined) return { detail: '所依据的书系知识已不存在，无法核对。', recovery: REVIEW_AGAIN };
    const seriesId = String(row.series_id), itemId = String(row.item_id);
    const left = this.#left(bookId, seriesId);
    if (left !== null) return left;
    const material = knowledgeMaterial(this.#db, { seriesId, itemId, revisionId }), item = new SeriesKnowledgeLedger(this.#db).item(itemId)!;
    if (material === null) return { detail: `书系知识「${item.subject}」的来源无法核对。`, recovery: `先在书系中处理这条知识，再${REVIEW_AGAIN}` };
    const chains = new SeriesExclusionLedger(this.#db).chains(seriesId);
    // Ending an exclusion restores nothing it reached (SER-027): the result was made with a material later taken out.
    if (coveringExclusions(chains, material).length > 0 || excludedAfter(chains, material, usedAt)) {
      return { detail: `书系知识「${item.subject}」在这次审阅之后被排除在书系检索之外。`, recovery: `停止排除不会恢复已有的结果；按现在的书系知识${REVIEW_AGAIN}` };
    }
    return item.current.revisionId === revisionId ? null : { detail: `书系知识「${item.subject}」已有新的修订，审阅用的是旧的一版。`, recovery: `按最新的书系知识${REVIEW_AGAIN}` };
  }

  /** A whole 书系 a Task was given: its member Books and knowledge exactly as the Task's plan froze them. */
  #scope(bookId: string, taskIntentId: string, usedAt: string): SourceRefusal | null {
    const scopes = this.#db.prepare('SELECT 1 FROM analysis_task_intents WHERE task_intent_id = ? AND book_id = ?').get(taskIntentId, bookId) === undefined ? undefined
      : frozenSeriesScopes(this.#db, taskIntentId);
    if (scopes === undefined) return { detail: '所依据的书系范围不属于这本书的审阅，无法核对。', recovery: REVIEW_AGAIN };
    const excluded = seriesScopeChanged(this.#db, scopes, usedAt);
    if (excluded !== null) return { detail: `参考的书系内容在这次审阅之后被排除：${excluded}。`, recovery: `停止排除不会恢复已有的结果；按现在的书系范围${REVIEW_AGAIN}` };
    return scopes.map((scope) => this.#left(bookId, scope.seriesId)).find((refusal) => refusal !== null)
      ?? scopes.flatMap((scope) => scope.knowledge).map((pin) => this.#knowledge(bookId, pin.revisionId, usedAt)).find((refusal) => refusal !== null) ?? null;
  }

  #research(bookId: string, source: ReviewLedgerSourceRef): SourceRefusal | null {
    const kept = this.#evidence.source(bookId, source.id), named = kept.sourceTitle ?? kept.url;
    if (kept.captureState !== 'full-text' || kept.content === null) {
      return { detail: `外部来源「${named}」没有取回全文，不能作为依据。`, recovery: `在「来源与证据」补充可核对的来源，再重新核查这条断言。` };
    }
    if (source.pin !== undefined && source.pin !== kept.contentSha256) return { detail: `外部来源「${named}」的留存文字与引用时不同。`, recovery: '重新核查这条断言。' };
    if (this.#db.prepare(`SELECT 1 FROM factual_claim_events WHERE kind = 'source-exclusion' AND json_extract(canonical_json, '$.bookId') = ? AND json_extract(canonical_json, '$.sourceRef') = ? LIMIT 1`)
      .get(bookId, kept.url) !== undefined) {
      return { detail: `编辑已在本书排除外部来源「${named}」。`, recovery: '用其他来源重新核查这条断言。' };
    }
    if (this.#db.prepare("SELECT 1 FROM research_evidence WHERE book_id = ? AND url = ? AND captured_at >= ? AND capture_state = 'full-text' AND content_sha256 <> ? LIMIT 1")
      .get(bookId, kept.url, kept.capturedAt, kept.contentSha256) !== undefined) {
      return { detail: `外部来源「${named}」后来的内容已经改变。`, recovery: '按来源现在的内容重新核查这条断言。' };
    }
    return null;
  }
}

/** Ask once per read: many findings of a check rest on the same few materials. */
export function rememberingSources(sources: SourceCheck): SourceCheck {
  const asked = new Map<string, SourceRefusal | null>();
  return { refusal: (bookId, source, since) => {
    const key = JSON.stringify([bookId, source.kind, source.id, source.pin, source.usedAt ?? since]);
    if (!asked.has(key)) asked.set(key, sources.refusal(bookId, source, since));
    return asked.get(key)!;
  } };
}

/**
 * What one check's Task was given beside the manuscript, by its own frozen plan: the 资料库 items, the 书系 scope, and the 书系知识 its
 * clauses were built from. A finding that cites one knowledge clause rests on that revision; any other may rest on the whole 书系 scope.
 */
export function taskSources(
  db: DatabaseSync, run: { readonly createdAt: string },
  category: { readonly task: null | { readonly taskIntentId: string }; readonly entry: { readonly seriesKnowledge?: { readonly revisions: ReadonlyArray<{ readonly revisionId: string }> } } },
): (clauseRef: string | null) => ReadonlyArray<ReviewLedgerSourceRef> {
  if (category.task === null) return () => [];
  const { taskIntentId } = category.task, usedAt = run.createdAt;
  const plan = db.prepare("SELECT canonical_json, sha256 FROM analysis_plan_records WHERE task_intent_id = ? AND component = 'execution-plan' ORDER BY plan_version DESC LIMIT 1").get(taskIntentId);
  requireAnalysis(plan !== undefined && sha256Hex(String(plan.canonical_json)) === plan.sha256, 'ANALYSIS_RECORD_INVALID', '审阅任务的计划记录无法核对，不能确定它用过哪些资料。');
  const materials = ((JSON.parse(String(plan.canonical_json)) as { materialReferences?: ReadonlyArray<{ materialId: string; indexDigest: string }> }).materialReferences ?? [])
    .map((material): ReviewLedgerSourceRef => ({ kind: 'library-material', id: material.materialId, pin: material.indexDigest, usedAt }));
  const scope: ReviewLedgerSourceRef[] = frozenSeriesScopes(db, taskIntentId) === undefined ? [] : [{ kind: 'series-scope', id: taskIntentId, usedAt }];
  const knowledge = (category.entry.seriesKnowledge?.revisions ?? []).map((pin): ReviewLedgerSourceRef => ({ kind: 'series-knowledge', id: pin.revisionId, usedAt }));
  return (clauseRef) => {
    const cited = clauseRef === null ? undefined : new RegExp(`^${SERIES_KNOWLEDGE_CLAUSE_PREFIX}/(\\d+)(?:\\.\\d+)?$`, 'u').exec(clauseRef)?.[1];
    const named = cited === undefined ? undefined : knowledge[Number(cited) - 1];
    return [...materials, ...named === undefined ? [...scope, ...knowledge] : [named]];
  };
}

/** The retained external sources one 事实核查 finding's latest result quotes exactly. A candidate source supports nothing and is left out. */
export function findingSources(db: DatabaseSync, reviewFindingId: string): ReviewLedgerSourceRef[] {
  const row = db.prepare('SELECT canonical_json, sha256, recorded_at FROM factual_verification_results WHERE review_finding_id = ? ORDER BY rowid DESC LIMIT 1').get(reviewFindingId);
  if (row === undefined) return [];
  const usedAt = String(row.recorded_at);
  requireAnalysis(sha256Hex(String(row.canonical_json)) === row.sha256, 'ANALYSIS_RECORD_INVALID', '事实核查结果记录与摘要不一致。');
  const { body } = JSON.parse(String(row.canonical_json)) as { body: { sources?: ReadonlyArray<{ sourceKind: string; exact: boolean; evidenceId: string | null; contentSha256: string | null }> } };
  return (body.sources ?? []).filter((source) => source.sourceKind === 'web' && source.exact && source.evidenceId !== null)
    .map((source) => ({ kind: 'research-evidence', id: source.evidenceId!, ...(source.contentSha256 === null ? {} : { pin: source.contentSha256 }), usedAt }));
}
