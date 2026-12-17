import { setLibraryDecision } from '../support/library-materials.js';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { strToU8, zipSync, type Zippable } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIBRARY_OBJECT_DIRECTORY } from '../../src/service/library-materials.js';
import { MATERIAL_INDEXER_IDENTITY, MATERIAL_INDEX_TRIGGER_SQL, MATERIAL_INDEX_WORK_DIRECTORY } from '../../src/service/material-index.js';
import { EditorialStore, StoreError } from '../../src/service/store.js';
import { replacementBlockedBy } from '../../src/service/replacement-gate.js';
import { LATEST_SCHEMA_VERSION } from '../../src/service/task-authorization.js';
import { buildManuscriptPackage } from '../../src/service/text-manuscript.js';
import { MAX_FRAME_BYTES, MAX_MATERIAL_SEGMENTS_PAGE, type LibraryMaterialKind, type LibraryMaterialProjection } from '../../src/shared/protocol.js';
import { sample1Path } from '../support/sample1-baseline.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';
import { fixedArchiveTime } from '../../src/shared/archive-time.js';
import { syntheticPdf } from '../fixtures/material-formats/synthetic-pdf.js';
import { RetrievalIndex } from '../../src/service/retrieval/index.js';
import { materialRetrievalSources } from '../../src/service/retrieval/source-readers.js';
import { retrieveWithFlash } from '../../src/service/retrieval/flash-assist.js';
import { queryExpansion, retrievalRerank, runStructuredFlashTask } from '../../src/service/fast-role/flash-task-contract.js';
import { UnderlyingFlashService } from '../../src/service/fast-role/fast-role-execution.js';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { existsSync } from 'node:fs';
import { readFileSync } from 'node:fs';

// Service-integration suite (L2) for ⑤ 资料库 · 资料索引 (Issue #428, plan slice S80a; editor-surfaces §8.4, V2-UX-KB-009,
// ATTN-009) over the real store on a temporary Agent Data Root. The collected book is exact `sample1` — an admitted Public
// SampleBook — and every other file is the suite's own synthetic words, never a manuscript. The Owner's option 乙
// (2026-10-09) builds four layers — original, metadata, extracted text, sentence-anchored segments — and states recognition
// and machine 来源译文 as not provided; 相似段落检索 ranks the segments by words with nothing built (R5-F2c). A Task reads the index read-only, only within its plan boundary.

/** An archive as every writer in the product writes one: at the fixed archive time (#611). */
const archive = (files: Zippable): Uint8Array => zipSync(files, { mtime: fixedArchiveTime() });

let roots: ServiceTestRoots;

beforeEach(async () => {
  roots = await createSeededServiceTestRoots('ai7-service-material-index-');
});

afterEach(async () => {
  await roots.dispose();
});

async function refusal(operation: () => unknown): Promise<string> {
  try {
    await operation();
  } catch (error) {
    if (error instanceof StoreError) return error.code;
    throw error;
  }
  return 'no-error';
}

function emptyBook(store: EditorialStore, title: string): string {
  const creation = store.prepareBookCreation(title, null);
  return store.commitBookCreation({ ...creation.proposed, reviewDigest: creation.reviewDigest }).overview.book.bookId;
}

function file(name: string, content: string | Uint8Array): string {
  const directory = join(roots.inputRoot, 'library-index');
  mkdirSync(directory, { recursive: true });
  const path = join(directory, name);
  writeFileSync(path, content);
  return path;
}

async function put(store: EditorialStore, path: string, title: string, kind: LibraryMaterialKind = 'document'): Promise<LibraryMaterialProjection> {
  const preview = await store.previewLibraryMaterial(path);
  return store.addLibraryMaterial({ previewId: preview.previewId, title, kind });
}

/** Nothing else that would write is under way: what the service's gate reads besides the builder. */
const QUIET = { runsIdle: true, reviewRunsDriving: false, jobsBusy: false, exportRunning: false, backgroundBusy: false } as const;

const storePath = (): string => join(roots.dataRoot, 'store', 'ai7.sqlite');

/** What another connection sees change: SQLite's data version moves whenever any other connection commits. */
function watcher(): { changed(): boolean; close(): void } {
  const database = new DatabaseSync(storePath(), { readOnly: true });
  const version = (): number => (database.prepare('PRAGMA data_version').get() as { data_version: number }).data_version;
  const before = version();
  return { changed: () => version() !== before, close: () => database.close() };
}

/** Every file under the data root with its size, and its modification time where SQLite's shared-memory index cannot move it. */
function dataRootFiles(): string[] {
  const files: string[] = [];
  const walk = (directory: string, prefix: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) { walk(path, `${prefix}${entry.name}/`); continue; }
      const stat = statSync(path);
      files.push(`${prefix}${entry.name}:${stat.size}${/-shm$/u.test(entry.name) ? '' : `:${stat.mtimeMs}`}`);
    }
  };
  walk(roots.dataRoot, '');
  return files.sort();
}

const CHINESE = '第一章 春\n\n她推开窗。风从河上吹来，带着潮湿的气味！他问：“你还记得吗？”\n\n第二段只有一句话\n\n圆周率约等于3.14。最后一句……';

async function withSearchMaterial(paragraphs: readonly string[], run: (store: EditorialStore, bookId: string, materialId: string) => Promise<void>): Promise<void> {
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  try {
    const bookId = emptyBook(store, '合成检索回归');
    const item = await put(store, file('flash-search.txt', paragraphs.join('\n\n')), '合成检索词表');
    setLibraryDecision(store, { materialId: item.materialId, expectedDecisions: 0, decision: { kind: 'attribution', attribution: { scope: 'book', bookId } } });
    setLibraryDecision(store, { materialId: item.materialId, expectedDecisions: 1, decision: { kind: 'eligibility', choice: 'book', reason: null } });
    store.startMaterialIndexing(); await store.settleMaterialIndexing();
    await run(store, bookId, item.materialId);
    store.markCleanShutdown();
  } finally { store.close(); }
}

describe('optional underlying Flash material search (R5-F2b)', () => {
  it('finds a synonym with no shared surface word, bounds the expansion, and assists the library search too', async () => {
    await withSearchMaterial(['愉悦。', '舒畅。'], async (store, bookId, materialId) => {
      const input = { bookId, query: '快乐', k: 8 };
      expect(await store.searchReferableMaterials(input)).toEqual({ candidates: [], assist: 'local' });
      const expand = vi.fn((query: string) => runStructuredFlashTask(queryExpansion, query,
        async () => '{"items":["喜悦","欢欣","愉悦","高兴","舒畅"]}'));
      store.useRetrievalAssist({ expand });
      const answer = await store.searchReferableMaterials(input);
      // The answer itself says the fast model shaped it (0.7.9 review 2.3).
      expect(answer.assist).toBe('fast-model');
      const found = answer.candidates;
      expect(found.map(candidate => candidate.preview)).toEqual(['愉悦。']);
      expect(found[0]!.revisionOrIndexDigest).toBe(store.pinMaterialReference(bookId, materialId).indexDigest);
      const library = await store.searchLibraryMaterialVectors({ materialId, text: input.query, k: 8 });
      expect([library.assist, library.candidates.map(candidate => candidate.preview)]).toEqual(['fast-model', ['愉悦。']]);
      expect(expand).toHaveBeenCalledTimes(2);
      expect(expand).toHaveBeenCalledWith(input.query);
    });
  });

  it('reranks a bounded pool before slicing k and filters Q09 without changing pinned candidates', async () => {
    await withSearchMaterial(['违约责任。', 'Q09：双方并没有违约，无须承担违约责任。', '甲方违约责任及赔偿。', '乙方违约责任及补救。'], async (store, bookId) => {
      const local = (await store.searchReferableMaterials({ bookId, query: '违约责任', k: 8 })).candidates;
      const pool = local.slice(0, 4);
      expect(pool).toHaveLength(4);
      expect(pool.some(candidate => candidate.preview.includes('Q09'))).toBe(true);
      const expected = pool.filter(candidate => !candidate.preview.includes('Q09')).reverse();
      const rerank = vi.fn((source: Parameters<typeof retrievalRerank.message>[0]) => runStructuredFlashTask(retrievalRerank, source,
        async () => JSON.stringify({ items: expected.map(candidate => candidate.candidateId) })));
      store.useRetrievalAssist({ rerank });
      const result = await store.searchReferableMaterials({ bookId, query: '违约责任', k: 2 });
      expect(result.candidates).toEqual(expected.slice(0, 2));
      expect(rerank).toHaveBeenCalledExactlyOnceWith({ query: '违约责任', candidates: pool.map(candidate => ({ id: candidate.candidateId, preview: candidate.preview })) });
    });
  });

  it('honors checked empty reranks in both searches and skips reranking an empty local pool', async () => {
    await withSearchMaterial(['Q09：双方并没有违约，无须承担违约责任。'], async (store, bookId, materialId) => {
      const rerank = vi.fn((source: Parameters<typeof retrievalRerank.message>[0]) => runStructuredFlashTask(retrievalRerank, source, async () => '{"items":[]}'));
      store.useRetrievalAssist({ rerank });
      expect((await store.searchReferableMaterials({ bookId, query: '违约责任', k: 1 })).candidates).toEqual([]);
      expect((await store.searchLibraryMaterialVectors({ materialId, text: '违约责任', k: 1 })).candidates).toEqual([]);
      expect((await store.searchReferableMaterials({ bookId, query: 'astronomy', k: 1 })).candidates).toEqual([]);
      expect(rerank).toHaveBeenCalledTimes(2);
    });
  });

  it.each(['{"items":["unknown"]}', '{"items":', '{"items":["duplicate","duplicate"]}'])(
    'falls back to exact local candidates after rejected model output: %s', async raw => {
      await withSearchMaterial(['alpha beta', 'alpha gamma'], async (store, bookId, materialId) => {
        const input = { bookId, query: 'alpha', k: 1 };
        const local = await store.searchReferableMaterials(input);
        const libraryInput = { materialId, text: input.query, k: input.k };
        const libraryLocal = await store.searchLibraryMaterialVectors(libraryInput);
        store.useRetrievalAssist({
          expand: query => runStructuredFlashTask(queryExpansion, query, async () => raw),
          rerank: source => runStructuredFlashTask(retrievalRerank, source, async () => raw),
        });
        // The words were sent and nothing usable came back: the same local candidates, never called local.
        expect([local.assist, libraryLocal.assist]).toEqual(['local', 'local']);
        expect(await store.searchReferableMaterials(input)).toEqual({ ...local, assist: 'fast-model-unused' });
        expect(await store.searchLibraryMaterialVectors(libraryInput)).toEqual({ ...libraryLocal, assist: 'fast-model-unused' });
      });
    },
  );

  it.each(['fallback', 'outcome-unknown', 'throw', 'not-asked'] as const)('uses lexical results without retry when Flash returns %s', async state => {
    await withSearchMaterial(['alpha beta', 'alpha gamma'], async (store, bookId) => {
      const input = { bookId, query: 'alpha', k: 1 };
      const local = await store.searchReferableMaterials(input);
      const unavailable = vi.fn(async () => {
        if (state === 'throw') throw new Error('synthetic offline transport');
        return state === 'not-asked' ? null : { state, value: [], reason: 'synthetic unavailable' };
      });
      store.useRetrievalAssist({ expand: unavailable, rerank: unavailable });
      // Only an executor that did not ask the model leaves the search local; an answer or a throw means the words were sent.
      expect(await store.searchReferableMaterials(input)).toEqual({ ...local, assist: state === 'not-asked' ? 'local' : 'fast-model-unused' });
      expect(unavailable).toHaveBeenCalledTimes(2);
    });
  });

  it('keeps supplementary-plane Han searchable with no configured Flash model or after removing the assistant', async () => {
    await withSearchMaterial(['𠮷姓。', '吉姓。'], async (store, bookId) => {
      const input = { bookId, query: '𠮷', k: 8 };
      const local = await store.searchReferableMaterials(input);
      expect(local.candidates.map(candidate => candidate.preview)).toEqual(['𠮷姓。']);
      const governor = new ModelRequestGovernor();
      const owner = new UnderlyingFlashService({ fixture: null, live: null, requestGovernor: governor });
      try {
        // Wired as the service wires it: a task the owner refuses is not asked, so nothing is sent and the answer stays local.
        store.useRetrievalAssist({
          expand: async query => owner.refusal('retrieval-query-expansion') === null ? owner.execute(queryExpansion, query, 'search') : null,
          rerank: async source => owner.refusal('retrieval-rerank') === null ? owner.execute(retrievalRerank, source, 'search') : null,
        });
        expect(await store.searchReferableMaterials(input)).toEqual(local);
        store.useRetrievalAssist(null);
        expect(await store.searchReferableMaterials(input)).toEqual(local);
      } finally { owner.dispose(); governor.close(); await governor.whenIdle(); }
    });
  });

  it('retains pinned entity aliases and Exact Fetch anchors when Flash is offline', async () => {
    await withSearchMaterial(['长妈妈。'], async (store, bookId, materialId) => {
      const pin = store.pinMaterialReference(bookId, materialId);
      const boundary = { bookId, references: [pin] };
      const index = new RetrievalIndex(materialRetrievalSources(boundary, (scope, id, from) => store.readMaterialIndexForTask(scope, id, from)), {
        baseline: { revisionId: 'fixed', digest: 'b'.repeat(64), entities: [{ name: '长妈妈', aliases: ['阿长'] }], events: [], settingClaims: [] }, guidelines: [], terms: [],
      });
      try {
        const local = await index.retrieve('阿长');
        const offline = async (): Promise<never> => { throw new Error('synthetic offline'); };
        const { candidates: found, assist } = await retrieveWithFlash(index, '阿长', 8, { expand: offline, rerank: offline });
        expect(assist).toBe('fast-model-unused');
        expect(found).toEqual(local);
        expect(found.map(candidate => candidate.preview)).toEqual(['长妈妈。']);
        expect(index.exactFetch(found[0]!.candidateId).text).toBe('长妈妈。');
      } finally { index.dispose(); }
    });
  });

  it('drops a source withdrawn while the checked rerank was in flight', async () => {
    await withSearchMaterial(['alpha beta'], async (store, bookId, materialId) => {
      store.useRetrievalAssist({ rerank: source => runStructuredFlashTask(retrievalRerank, source, async () => {
        await Promise.resolve();
        setLibraryDecision(store, { materialId, expectedDecisions: 2, decision: { kind: 'eligibility', choice: 'deferred', reason: null } });
        return JSON.stringify({ items: source.candidates.map(candidate => candidate.id) });
      }) });
      expect((await store.searchReferableMaterials({ bookId, query: 'alpha', k: 1 })).candidates).toEqual([]);
    });
  });
});

describe('资料索引 over the real store', () => {
  it('searches only referable materials without writes, bounds previews, and refuses withdrawal mid-Run (#893)', async () => {
    const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    try {
      const bookId = emptyBook(store, '检索边界回归');
      const item = await put(store, file('retrieval.md', '# Public synthetic vocabulary\n\nalpha beta gamma\n\nalpha delta'), '检索词表');
      store.startMaterialIndexing(); await store.settleMaterialIndexing();
      expect((await store.searchReferableMaterials({ bookId, query: 'alpha', k: 8 })).candidates.length).toBe(2);
      setLibraryDecision(store, { materialId: item.materialId, expectedDecisions: 0, decision: { kind: 'attribution', attribution: { scope: 'book', bookId } } });
      setLibraryDecision(store, { materialId: item.materialId, expectedDecisions: 1, decision: { kind: 'eligibility', choice: 'book', reason: null } });
      const pin = store.pinMaterialReference(bookId, item.materialId);
      const boundary = { bookId, references: [pin] };
      const index = new RetrievalIndex(materialRetrievalSources(boundary, (scope, id, from) => store.readMaterialIndexForTask(scope, id, from)));
      const watching = watcher();
      const files = dataRootFiles();
      try {
        const page = await store.searchReferableMaterials({ bookId, query: 'alpha', k: 1 });
        expect(page.candidates.length).toBe(1);
        expect(page.candidates.every((candidate) => candidate.sourceId === item.materialId && candidate.preview.length <= 200 && candidate.anchor.segmentOrdinal !== undefined)).toBe(true);
        const candidates = await index.retrieve('alpha');
        expect(index.exactFetch(candidates[0]!.candidateId).text.length > 0).toBe(true);
        expect(watching.changed()).toBe(false);
        // Nothing persisted: no index or projection file is written anywhere under the data root.
        expect(dataRootFiles()).toEqual(files);
        await expect(store.searchReferableMaterials({ bookId, query: 'alpha', k: 9 })).rejects.toMatchObject({ code: 'RETRIEVAL_ARGUMENTS_INVALID' });
        // By the lexical ranking alone (R5-F2c): exactly the candidates and scores of a bare index over the same pinned build, the
        // paragraph holding the words verbatim first.
        const lexical = await store.searchReferableMaterials({ bookId, query: 'alpha delta', k: 8 });
        expect(lexical.candidates).toEqual(await new RetrievalIndex(materialRetrievalSources(boundary, (scope, id, from) => store.readMaterialIndexForTask(scope, id, from))).retrieve('alpha delta', 8, ['material']));
        expect(lexical.candidates[0]!.preview).toBe('alpha delta');
        expect(lexical.candidates.every((candidate) => candidate.sourceId === item.materialId && candidate.revisionOrIndexDigest === pin.indexDigest)).toBe(true);
        setLibraryDecision(store, { materialId: item.materialId, expectedDecisions: 2, decision: { kind: 'eligibility', choice: 'deferred', reason: null } });
        expect((await index.retrieve('alpha')).length).toBe(0);
        expect(() => index.exactFetch(candidates[0]!.candidateId)).toThrowError('MATERIAL_REFERENCE_UNAVAILABLE');
      } finally { watching.close(); index.dispose(); }
      store.markCleanShutdown();
    } finally { store.close(); }
  });
  it('builds the four layers of a collected book on this machine, pages its sentence anchors, and says 索引完成', async () => {
    const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    try {
      const added = await put(store, sample1Path(roots.codeRoot), '样书一', 'book');
      // A store that does not serve builds nothing by itself: the item waits, every layer but the original pending, the
      // deferred ones not provided from the start.
      expect(added.index).toEqual({
        state: 'queued', reason: null, builtAt: null, digest: null, metadata: null, translation: null,
        layers: { original: 'complete', metadata: 'pending', text: 'pending', recognition: 'not-needed', translation: 'pending', segments: 'pending' },
      });
      expect(await refusal(() => store.inspectLibraryMaterialSegments({ materialId: added.materialId, from: 1 }))).toBe('MATERIAL_INDEX_NOT_READY');

      store.startMaterialIndexing();
      await store.settleMaterialIndexing();
      const built = store.inspectLibraryMaterial(added.materialId).index;
      expect(built.state).toBe('complete');
      expect(built.reason).toBeNull();
      // Six layers: 相似段落检索 needs none of its own (R5-F2c).
      expect(built.layers).toEqual({ original: 'complete', metadata: 'complete', text: 'complete', recognition: 'not-needed', translation: 'not-needed', segments: 'complete' });
      expect(built.metadata!.language).toBe('zh');
      expect(built.metadata!.paragraphs).toBeGreaterThan(MAX_MATERIAL_SEGMENTS_PAGE);
      expect(built.metadata!.sentences).toBeGreaterThanOrEqual(built.metadata!.paragraphs);
      expect(built.metadata!.characters).toBeGreaterThan(built.metadata!.paragraphs);
      expect(built.digest).toMatch(/^[0-9a-f]{64}$/u);

      // 查看分段: a page at a time, every sentence a range of its paragraph, in order, without white space around it.
      const first = store.inspectLibraryMaterialSegments({ materialId: added.materialId, from: 1 });
      expect([first.from, first.total, first.segments.length, first.previous, first.next, first.indexDigest, first.title])
        .toEqual([1, built.metadata!.paragraphs, MAX_MATERIAL_SEGMENTS_PAGE, null, MAX_MATERIAL_SEGMENTS_PAGE + 1, built.digest, '样书一']);
      let sentences = 0;
      let ordinal = 0;
      for (let from: number | null = 1; from !== null;) {
        const page = store.inspectLibraryMaterialSegments({ materialId: added.materialId, from });
        expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(MAX_FRAME_BYTES);
        for (const segment of page.segments) {
          expect(segment.ordinal).toBe(++ordinal);
          let end = 0;
          for (const [start, stop] of segment.sentences) {
            expect(start).toBeGreaterThanOrEqual(end);
            expect(stop).toBeGreaterThan(start);
            expect(segment.text.slice(start, stop).trim()).toBe(segment.text.slice(start, stop));
            end = stop;
          }
          sentences += segment.sentences.length;
        }
        expect(page.previous).toBe(from === 1 ? null : Math.max(1, from - MAX_MATERIAL_SEGMENTS_PAGE));
        from = page.next;
      }
      expect([ordinal, sentences]).toEqual([built.metadata!.paragraphs, built.metadata!.sentences]);
      expect(await refusal(() => store.inspectLibraryMaterialSegments({ materialId: added.materialId, from: ordinal + 1 }))).toBe('MATERIAL_INDEX_CURSOR_INVALID');

      // 索引完成 is a 最近完成 item (ATTN-009): counted nowhere, naming the item and where it belongs, opening its card.
      const attention = store.inspectGlobalAttention(() => null, false);
      const recent = attention.groups.find((group) => group.key === 'recent')!.items.filter((item) => item.object.kind === 'library-index');
      expect(recent.map((item) => [item.state, item.itemId, item.object, item.nextStep, item.target, item.book.title])).toEqual([[
        'indexing-completed', `library-index:${added.materialId}`,
        { kind: 'library-index', title: '样书一', materialKind: 'book', scope: 'house', outcome: 'complete' },
        'view-material-index', { kind: 'library-material', materialId: added.materialId }, null,
      ]]);
      // The item still waits for its attribution: 索引完成 asks nothing and the count is the decision's alone.
      expect(attention.actionableCount).toBe(0);

      // The ledger is append-only and the build is the current indexer's.
      const database = new DatabaseSync(storePath());
      try {
        expect((database.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(LATEST_SCHEMA_VERSION);
        expect(database.prepare('SELECT indexer, state, segment_count FROM material_index_builds').all())
          .toEqual([{ indexer: MATERIAL_INDEXER_IDENTITY, state: 'complete', segment_count: built.metadata!.paragraphs }]);
        for (const table of ['material_index_builds', 'material_index_segments']) {
          expect(() => database.exec(`UPDATE ${table} SET canonical_json = canonical_json`)).toThrowError(/MATERIAL_INDEX_LEDGER_IMMUTABLE/u);
          expect(() => database.exec(`DELETE FROM ${table}`)).toThrowError(/MATERIAL_INDEX_LEDGER_IMMUTABLE/u);
        }
        expect(Object.keys(MATERIAL_INDEX_TRIGGER_SQL)).toHaveLength(4);
      } finally {
        database.close();
      }
      // Built once: asking again builds nothing more.
      store.startMaterialIndexing();
      await store.settleMaterialIndexing();
      expect(store.inspectLibraryMaterial(added.materialId).index).toEqual(built);
      store.markCleanShutdown();
    } finally {
      store.close();
    }
  }, 120_000);

  it('reads plain text and Markdown, states 来源译文 by the language, and names what it cannot read and why', async () => {
    const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    try {
      const chinese = await put(store, file('中文笔记.txt', CHINESE), '中文笔记');
      const english = await put(store, file('notes.md', '# Field notes\n\nThe river rose at dawn. Nobody slept.\n\nA second paragraph, with pi near 3.14 inside it.\n'), 'Field notes');
      // A scan: a PDF whose one page carries only an image (Issue #892).
      const pdf = await put(store, file('scan.pdf', syntheticPdf({ pages: [[['x']]], imageOnly: new Set([0]) })), '扫描件');
      const page = await put(store, file('page.html', '<!doctype html><html><body><p>网页</p></body></html>'), '网页', 'web');
      const blank = await put(store, file('blank.txt', '   \n\n  \n'), '空白');
      // A Word file AI7 itself would write for no paragraphs at all: the parser finds no text block in it.
      const hollow = await put(store, file('hollow.docx', buildManuscriptPackage([])), '空文档');
      store.startMaterialIndexing();
      await store.settleMaterialIndexing();

      const zh = store.inspectLibraryMaterial(chinese.materialId).index;
      expect([zh.state, zh.metadata, zh.layers.translation]).toEqual(['complete',
        { documentTitle: null, language: 'zh', paragraphs: 4, headings: 0, sentences: 7, characters: zh.metadata!.characters, pages: null }, 'not-needed']);
      const segments = store.inspectLibraryMaterialSegments({ materialId: chinese.materialId, from: 1 }).segments;
      expect(segments.map((segment) => segment.sentences.map(([start, end]) => segment.text.slice(start, end)))).toEqual([
        ['第一章 春'],
        ['她推开窗。', '风从河上吹来，带着潮湿的气味！', '他问：“你还记得吗？”'],
        ['第二段只有一句话'],
        ['圆周率约等于3.14。', '最后一句……'],
      ]);

      const en = store.inspectLibraryMaterial(english.materialId).index;
      // Non-Chinese text: its 来源译文 is offered, and refused while no rule of the selected policy names it — never a
      // fabricated translation (Issue #892).
      expect([en.state, en.metadata!.language, en.metadata!.headings, en.layers.translation, en.layers.segments]).toEqual(['complete', 'other', 1, 'not-built', 'complete']);
      expect(en.translation).toEqual({ state: 'not-built', translated: 0, total: 3, model: null, request: { available: false, reason: '当前策略未开放来源译文' }, lastFailure: null });
      expect(store.inspectLibraryMaterialSegments({ materialId: english.materialId, from: 1 }).segments.map((segment) => segment.sentences.length)).toEqual([1, 2, 1]);

      // A scan needs recognition, which is not provided (Issue #892); a file with no text has none. Each is a build that says
      // so, and the original and metadata stand. A web page is read since Issue #428's formats.
      expect(store.inspectLibraryMaterial(pdf.materialId).index).toMatchObject({
        state: 'unsupported', reason: 'needs-recognition', translation: null,
        layers: { original: 'complete', metadata: 'complete', text: 'unsupported', recognition: 'deferred', translation: 'unsupported', segments: 'unsupported' },
      });
      expect(store.inspectLibraryMaterial(page.materialId).index).toMatchObject({
        state: 'complete', reason: null, layers: { text: 'complete', recognition: 'not-needed', segments: 'complete' },
      });
      // No text at all is said as that (#725 review, P2-1), never as a file that could not be read.
      expect(store.inspectLibraryMaterial(blank.materialId).index).toMatchObject({ state: 'failed', reason: 'empty', layers: { text: 'failed' } });
      expect(store.inspectLibraryMaterial(hollow.materialId).index).toMatchObject({ state: 'failed', reason: 'empty', layers: { text: 'failed' } });
      expect(await refusal(() => store.inspectLibraryMaterialSegments({ materialId: pdf.materialId, from: 1 }))).toBe('MATERIAL_INDEX_NO_TEXT');

      const outcomes = store.inspectGlobalAttention(() => null, false).groups.flatMap((group) => group.items)
        .filter((item) => item.object.kind === 'library-index').map((item) => item.object.kind === 'library-index' ? [item.object.title, item.object.outcome] : null).sort();
      expect(outcomes).toEqual([['Field notes', 'complete'], ['中文笔记', 'complete'], ['扫描件', 'unsupported'], ['空文档', 'failed'], ['空白', 'failed'], ['网页', 'complete']]);
      store.markCleanShutdown();
    } finally {
      store.close();
    }
  }, 120_000);

  it('reads HTML, EPUB, ODT and RTF into sentence-anchored segments, and names DRM and declared entities as the reasons it will not', async () => {
    const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    try {
      const page = await put(store, file('网页.html', '<!doctype html><html><head><meta charset="utf-8"><title>河边</title><script>alert("不读")</script></head>' +
        '<body><h1>第一章</h1><p>她推开窗。风从河上吹来！</p><p>第二段&mdash;只有一句</p></body></html>'), '网页', 'web');
      const chapter = (body: string): string => '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>章</title></head>' +
        `<body>${body}</body></html>`;
      const book = (extra: Record<string, string>): Uint8Array => archive({
        mimetype: [strToU8('application/epub+zip'), { level: 0 }],
        'META-INF/container.xml': strToU8('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">' +
          '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
        'OEBPS/content.opf': strToU8('<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">' +
          '<dc:title>合成样书</dc:title></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>' +
          '<item id="b" href="b.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>'),
        'OEBPS/a.xhtml': strToU8(chapter('<h2>上卷</h2><p>第一句。第二句？</p>')),
        'OEBPS/b.xhtml': strToU8(chapter('<p>下一章的话。</p>')),
        ...Object.fromEntries(Object.entries(extra).map(([name, value]) => [name, strToU8(value)])),
      });
      const epub = await put(store, file('样书.epub', book({})), '样书', 'book');
      const drm = await put(store, file('加密.epub', book({ 'META-INF/rights.xml': '<rights/>' })), '加密书', 'book');
      const odt = await put(store, file('文档.odt', archive({
        mimetype: [strToU8('application/vnd.oasis.opendocument.text'), { level: 0 }],
        'content.xml': strToU8('<?xml version="1.0"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
          'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:h text:outline-level="1">开头</text:h>' +
          '<text:p>一句话。<text:span>又一句。</text:span></text:p></office:text></office:body></office:document-content>'),
        'meta.xml': strToU8('<?xml version="1.0"?><office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
          'xmlns:dc="http://purl.org/dc/elements/1.1/"><office:meta><dc:title>开放文档</dc:title></office:meta></office:document-meta>'),
      })), '文档');
      // 「标题」 and 「好。」 as GB2312 bytes in a font of charset 134, and 「富文本」「他说。」 as Unicode escapes.
      const unicode = (text: string): string => Array.from(text, (character) => `\\u${character.codePointAt(0)}?`).join('');
      const rtf = await put(store, file('富文本.rtf', String.raw`{\rtf1\ansi\ansicpg936{\fonttbl{\f0\fnil\fcharset134 SimSun;}}{\info{\title ` + unicode('富文本') + '}}' +
        String.raw`\f0\pard\outlinelevel0 \'b1\'ea\'cc\'e2\par\pard ` + unicode('他说。') + String.raw`\'ba\'c3\'a1\'a3\par}`), '富文本');
      const unsafe = await put(store, file('实体.html', '<!DOCTYPE html [<!ENTITY x SYSTEM "file:///etc/hosts">]><html><body><p>&x;</p></body></html>'), '实体', 'web');
      store.startMaterialIndexing();
      await store.settleMaterialIndexing();

      const segmentsOf = (materialId: string) => store.inspectLibraryMaterialSegments({ materialId, from: 1 }).segments;
      const cases = [
        [page, '河边', [['第一章'], ['她推开窗。', '风从河上吹来！'], ['第二段—只有一句']]],
        [epub, '合成样书', [['上卷'], ['第一句。', '第二句？'], ['下一章的话。']]],
        [odt, '开放文档', [['开头'], ['一句话。', '又一句。']]],
        [rtf, '富文本', [['标题'], ['他说。', '好。']]],
      ] as const;
      for (const [item, title, sentences] of cases) {
        const index = store.inspectLibraryMaterial(item.materialId).index;
        expect([index.state, index.reason, index.metadata?.documentTitle, index.metadata?.language, index.metadata?.headings, index.metadata?.paragraphs])
          .toEqual(['complete', null, title, 'zh', 1, sentences.length]);
        expect(index.layers).toEqual({ original: 'complete', metadata: 'complete', text: 'complete', recognition: 'not-needed', translation: 'not-needed', segments: 'complete' });
        const segments = segmentsOf(item.materialId);
        expect(segments.map((segment) => segment.sentences.map(([start, end]) => segment.text.slice(start, end)))).toEqual(sentences);
        expect(segments.map((segment) => segment.kind)).toEqual(['heading', ...sentences.slice(1).map(() => 'paragraph')]);
        // 「已提取 N 字」 counts what was extracted, and is what 允许参考's bounds read (#758).
        expect(index.metadata?.characters).toBe(segments.map((segment) => segment.text).join('').length);
      }
      expect([page, epub, odt, rtf].map((item) => item.source.format)).toEqual(['HTML', 'EPUB', 'ODT', 'RTF']);
      // DRM and a declared entity are refused with their own reasons, never read and never called a damaged file.
      expect(store.inspectLibraryMaterial(drm.materialId).index).toMatchObject({ state: 'failed', reason: 'encrypted', layers: { text: 'failed', segments: 'failed' } });
      expect(store.inspectLibraryMaterial(unsafe.materialId).index).toMatchObject({ state: 'failed', reason: 'external-entity', layers: { text: 'failed' } });
      const database = new DatabaseSync(storePath(), { readOnly: true });
      try {
        const converters = (database.prepare('SELECT material_id, canonical_json FROM material_index_builds').all() as Array<{ material_id: string; canonical_json: string }>)
          .map((row) => [row.material_id, (JSON.parse(row.canonical_json) as { converter: string }).converter]);
        expect(Object.fromEntries(converters)).toEqual({
          [page.materialId]: 'ai7-html-text/1+ai7-docx-fflate-saxes/3', [epub.materialId]: 'ai7-epub-text/1+ai7-docx-fflate-saxes/3',
          [drm.materialId]: 'ai7-epub-text/1+ai7-docx-fflate-saxes/3', [odt.materialId]: 'ai7-odt-text/1+ai7-docx-fflate-saxes/3',
          [rtf.materialId]: 'ai7-rtf-text/1+ai7-docx-fflate-saxes/3', [unsafe.materialId]: 'ai7-html-text/1+ai7-docx-fflate-saxes/3',
        });
      } finally {
        database.close();
      }
      // No working copy is left behind.
      expect(readdirSync(join(roots.dataRoot, MATERIAL_INDEX_WORK_DIRECTORY))).toEqual([]);
      store.markCleanShutdown();
    } finally {
      store.close();
    }
  }, 120_000);

  it('refuses to read an original that no longer matches its arrival, and records that as the reason', async () => {
    const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    try {
      const added = await put(store, file('改过.txt', CHINESE), '改过');
      const kept = join(roots.dataRoot, LIBRARY_OBJECT_DIRECTORY, 'sha256', added.source.sha256.slice(0, 2), `${added.source.sha256}.txt`);
      writeFileSync(kept, CHINESE.replace('春', '夏'));
      store.startMaterialIndexing();
      await store.settleMaterialIndexing();
      expect(store.inspectLibraryMaterial(added.materialId).index).toMatchObject({ state: 'failed', reason: 'original-changed', layers: { text: 'failed', segments: 'failed' } });
      store.markCleanShutdown();
    } finally {
      store.close();
    }
  }, 120_000);

  it('holds a build back while a replacement freezes the data, and builds it in the same lifetime once 取消替换 lifts it', async () => {
    const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    try {
      // A package of this very data, to replace it with: what 替换本机全部数据 would be given.
      const destination = join(roots.inputRoot, 'same.ai7db');
      const preparation = await store.prepareDatabaseExport(destination, true);
      expect((await store.approveDatabaseExport(preparation.preparationId, true)).outcome).toBe('created');
      const preview = await store.inspectDatabaseImport(destination);
      const materialId = (await put(store, file('late.txt', '第一句。第二句。'), '迟到')).materialId;
      store.startMaterialIndexing();
      // The builder could still write, so the service's gate prepares no replacement now (#729), as for a Run under way.
      expect(store.materialIndexing()).toBe(true);
      expect(replacementBlockedBy({ ...QUIET, indexing: store.materialIndexing() })).not.toBeNull();
      // Asked of the store directly, past that gate: the build has passed its first check and awaits the original, and the
      // replacement freezes the data synchronously meanwhile (#725 review, P2-2). The store's own re-check after the
      // extraction is the defence in depth that holds the write back.
      const preparing = store.prepareDatabaseReplacement(preview.previewId, new Date());
      expect(store.replacementFrozen()).toBe(true);
      await store.settleMaterialIndexing();
      // Nothing was recorded: a write after the backup would be lost with the data the replacement replaces.
      expect(store.inspectLibraryMaterial(materialId).index.state).toBe('queued');
      const pending = (await preparing).pending;
      expect(pending).not.toBeNull();
      expect([store.materialIndexing(), replacementBlockedBy({ ...QUIET, indexing: store.materialIndexing() })]).toEqual([false, null]);
      expect(store.inspectLibraryMaterial(materialId).index.state).toBe('queued');
      // 取消替换 builds what the freeze held back, without waiting for the next start (#729).
      await store.cancelDatabaseReplacement(pending!.replacementId);
      expect(store.replacementFrozen()).toBe(false);
      await store.settleMaterialIndexing();
      expect(store.inspectLibraryMaterial(materialId).index.state).toBe('complete');
      store.markCleanShutdown();
    } finally {
      store.close();
    }
  }, 120_000);

  it('builds nothing while it starts frozen, then what waited and every later arrival once 取消替换 lifts the freeze', async () => {
    const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    try {
      const destination = join(roots.inputRoot, 'same.ai7db');
      const preparation = await store.prepareDatabaseExport(destination, true);
      expect((await store.approveDatabaseExport(preparation.preparationId, true)).outcome).toBe('created');
      const preview = await store.inspectDatabaseImport(destination);
      const waited = (await put(store, file('waited.txt', '等过的一句。'), '等过')).materialId;
      const pending = (await store.prepareDatabaseReplacement(preview.previewId, new Date())).pending;
      expect(pending).not.toBeNull();
      // The service starts its indexing while the replacement waits: nothing is built, nothing is under way (#729).
      store.startMaterialIndexing();
      expect(store.materialIndexing()).toBe(false);
      await store.settleMaterialIndexing();
      expect(store.inspectLibraryMaterial(waited).index.state).toBe('queued');
      await store.cancelDatabaseReplacement(pending!.replacementId);
      await store.settleMaterialIndexing();
      expect(store.inspectLibraryMaterial(waited).index.state).toBe('complete');
      // The builder was started though it was frozen then: a later arrival is built as it arrives.
      const later = (await put(store, file('later.txt', '后到的一句。'), '后到')).materialId;
      await store.settleMaterialIndexing();
      expect(store.inspectLibraryMaterial(later).index.state).toBe('complete');
      store.markCleanShutdown();
    } finally {
      store.close();
    }
  }, 120_000);

  it('builds what a refused preparation or roll-back held back, without 取消替换 (#751 review, P3-1)', async () => {
    const lifetimes: Array<['prepare' | 'roll-back', string]> = [['prepare', 'DATABASE_IMPORT_PREVIEW_STALE'], ['roll-back', 'DATABASE_REPLACEMENT_ROLLBACK_STALE']];
    for (const [step, code] of lifetimes) {
      const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
      try {
        const materialId = (await put(store, file(`${step}.txt`, `被拦下的一句（${step}）。`), step)).materialId;
        // The freeze is held from the call's first step; the service starts its indexing meanwhile, which builds nothing.
        const refused = step === 'prepare'
          ? store.prepareDatabaseReplacement(randomUUID(), new Date())
          : store.rollBackDatabaseReplacement(randomUUID(), new Date());
        expect(store.replacementFrozen()).toBe(true);
        store.startMaterialIndexing();
        expect(store.materialIndexing()).toBe(false);
        expect(await refusal(() => refused)).toBe(code);
        // Nothing waits to replace the data: the freeze lifted with the refusal, and what it held back is built now.
        expect(store.replacementFrozen()).toBe(false);
        await store.settleMaterialIndexing();
        expect(store.inspectLibraryMaterial(materialId).index.state).toBe('complete');
        store.markCleanShutdown();
      } finally {
        store.close();
      }
    }
  }, 120_000);

  it('lets a Task read the index only within its plan boundary, read-only, at the version its plan pinned', async () => {
    const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    try {
      const bookA = emptyBook(store, '索引之书甲');
      const bookB = emptyBook(store, '索引之书乙');
      const listed = await put(store, file('参考.txt', CHINESE), '参考');
      const unlisted = await put(store, file('另一份.txt', `${CHINESE}\n\n另一份资料。`), '另一份');
      store.startMaterialIndexing();
      await store.settleMaterialIndexing();

      // Indexed, but no Task may list it before the editor decides where it belongs and its Learning Eligibility (KB-007).
      expect(store.pinMaterialReference(bookA, listed.materialId).materialId).toBe(listed.materialId);
      setLibraryDecision(store, { materialId: listed.materialId, expectedDecisions: 0, decision: { kind: 'attribution', attribution: { scope: 'book', bookId: bookA } } });
      expect(await refusal(() => store.pinMaterialReference(bookA, listed.materialId))).toBe('MATERIAL_REFERENCE_UNAVAILABLE');
      setLibraryDecision(store, { materialId: listed.materialId, expectedDecisions: 1, decision: { kind: 'eligibility', choice: 'book', reason: null } });
      // Another Book's Tasks may not list an item that belongs to this one.
      expect(await refusal(() => store.pinMaterialReference(bookB, listed.materialId))).toBe('MATERIAL_REFERENCE_UNAVAILABLE');
      const pin = store.pinMaterialReference(bookA, listed.materialId);
      expect(pin).toEqual({ materialId: listed.materialId, indexDigest: store.inspectLibraryMaterial(listed.materialId).index.digest });

      const watch = watcher();
      try {
        const reading = store.readMaterialIndexForTask({ bookId: bookA, references: [pin] }, listed.materialId, 1);
        expect([reading.total, reading.next, reading.indexDigest]).toEqual([4, null, pin.indexDigest]);
        expect(reading.segments[1]!.sentences).toEqual([
          { ordinal: 1, text: '她推开窗。', citation: '《参考》第 2 段第 1 句' },
          { ordinal: 2, text: '风从河上吹来，带着潮湿的气味！', citation: '《参考》第 2 段第 2 句' },
          { ordinal: 3, text: '他问：“你还记得吗？”', citation: '《参考》第 2 段第 3 句' },
        ]);
        // Outside the boundary: an item the plan does not list, another Book's plan, a moved version.
        expect(await refusal(() => store.readMaterialIndexForTask({ bookId: bookA, references: [pin] }, unlisted.materialId, 1))).toBe('MATERIAL_OUTSIDE_PLAN');
        expect(await refusal(() => store.readMaterialIndexForTask({ bookId: bookB, references: [pin] }, listed.materialId, 1))).toBe('MATERIAL_REFERENCE_UNAVAILABLE');
        expect(await refusal(() => store.readMaterialIndexForTask({ bookId: bookA, references: [{ ...pin, indexDigest: 'f'.repeat(64) }] }, listed.materialId, 1)))
          .toBe('MATERIAL_INDEX_MOVED');
        expect(await refusal(() => store.readMaterialIndexForTask({ bookId: bookA, references: [pin] }, listed.materialId, 5))).toBe('MATERIAL_INDEX_CURSOR_INVALID');
        // Reading committed nothing at all.
        expect(watch.changed()).toBe(false);
      } finally {
        watch.close();
      }
      // An eligibility left for later takes the item out of every plan's reach at once.
      setLibraryDecision(store, { materialId: listed.materialId, expectedDecisions: 2, decision: { kind: 'eligibility', choice: 'deferred', reason: null } });
      expect(await refusal(() => store.readMaterialIndexForTask({ bookId: bookA, references: [pin] }, listed.materialId, 1))).toBe('MATERIAL_REFERENCE_UNAVAILABLE');
      // An item of the house may be listed by any Book's Tasks.
      setLibraryDecision(store, { materialId: unlisted.materialId, expectedDecisions: 0, decision: { kind: 'attribution', attribution: { scope: 'house' } } });
      setLibraryDecision(store, { materialId: unlisted.materialId, expectedDecisions: 1, decision: { kind: 'eligibility', choice: 'excluded', reason: null } });
      const house = store.pinMaterialReference(bookB, unlisted.materialId);
      expect(store.readMaterialIndexForTask({ bookId: bookB, references: [house] }, unlisted.materialId, 1).total).toBe(5);
      store.markCleanShutdown();
    } finally {
      store.close();
    }
  }, 120_000);


  it('builds at the next start what a closing service stopped, and removes stray working copies', async () => {
    let store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let materialId: string;
    try {
      materialId = (await put(store, file('早到.txt', CHINESE), '早到')).materialId;
      store.markCleanShutdown();
    } finally {
      store.close();
    }
    const work = join(roots.dataRoot, MATERIAL_INDEX_WORK_DIRECTORY);
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, `.work-${randomUUID()}.docx`), 'left behind');
    writeFileSync(join(work, 'keep-me.txt'), 'not a working copy');
    store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    try {
      expect(readdirSync(work)).toEqual(['keep-me.txt']);
      expect(store.inspectLibraryMaterial(materialId).index.state).toBe('queued');
      // Stopped as the service closes: the build under way records nothing.
      store.startMaterialIndexing();
      store.markCleanShutdown();
    } finally {
      store.close();
    }
    store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    try {
      const database = new DatabaseSync(storePath(), { readOnly: true });
      try {
        expect((database.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(LATEST_SCHEMA_VERSION);
        expect((database.prepare('SELECT count(*) count FROM material_index_builds').get() as { count: number }).count).toBeLessThanOrEqual(1);
      } finally {
        database.close();
      }
      store.startMaterialIndexing();
      await store.settleMaterialIndexing();
      expect(store.inspectLibraryMaterial(materialId).index.state).toBe('complete');
      expect(existsSync(work) ? readdirSync(work) : []).toEqual(['keep-me.txt']);
      store.markCleanShutdown();
    } finally {
      store.close();
    }
    expect(readFileSync(join(work, 'keep-me.txt'), 'utf8')).toBe('not a working copy');
  }, 120_000);
});
