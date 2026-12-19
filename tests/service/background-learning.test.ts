import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as materialEvents from '../../src/service/learning/material-events.js';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { curationEnvelope } from '../../src/service/house-review-preference.js';
import { assess, changeMemory, evidenceFor, inspectMemory, memoryHistory } from '../../src/service/learning/governance.js';
import { recordBackgroundMemoryVersion } from '../../src/service/learning/background-memory.js';
import { resolveObservation } from '../../src/service/learning/synthesis-sources.js';
import { BackgroundLearning } from '../../src/service/learning/background-operations.js';
import { readLearningEventProcessing, readLearningMaterialEvent } from '../../src/service/learning/material-events.js';
import { EditorialStore } from '../../src/service/store.js';
import type { BackgroundLearningMemoryVersion } from '../../src/shared/protocol/learning.js';
import { graphemesOf } from '../../src/shared/mark-anchor.js';
import { ADMITTED_BASELINE_DOCX, composeRevisedDocx } from '../support/composed-fixture.js';
import { importSample1Book } from '../support/sample1-baseline.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

// 自动学习 S1 (#1768, ADR 0109 §1–§3) over the real store: every existing producer reaches the intake in its own transaction, and
// only the renewed grant lets a batch be taken. The models are synthetic bindings, and nothing here can send.

let roots: ServiceTestRoots, store: EditorialStore;
let book: Awaited<ReturnType<typeof importSample1Book>>;
const budget = { maxPasses: 2, totalTokens: 40_000, perPassTokens: 20_000 };

beforeEach(async () => {
  roots = await createSeededServiceTestRoots('ai7-background-learning-');
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  book = await importSample1Book(store, roots.codeRoot, '自动学习样书');
  const connection = store.saveModelServiceConnection('Synthetic learning transport', null, 'needs-attention', 'opencode-go');
  store.saveModelServiceConnection(connection.connectionName, connection.credentialReference, 'ready', 'opencode-go');
  store.selectModelServiceRoute('opencode-go');
  bindLaunch(connection.credentialReference, 'high');
});
afterEach(async () => { store?.markCleanShutdown(); store?.close(); await roots.dispose(); });

function bindLaunch(credentialReference: string, reasoningEffort: string): void {
  const binding = { ...ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find((entry) => entry.route === 'opencode-go')!, credentialReference };
  const flash = { ...binding, model: 'deepseek-v4-flash', reasoningEffort: 'low' };
  const pro = { ...binding, reasoningEffort };
  store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production',
    policy: resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', binding, binding, { pro, flash }),
    learningBinding: (role) => ({ ...(role === 'underlying-flash' ? flash : pro), scope: 'ordinary-production', runBudgetCeiling: 'unset' }),
    live: { ...binding, scope: 'ordinary-production', runBudgetCeiling: 'unset' } });
}

/** Reads what the store committed, on a connection of its own. */
function committed<T>(read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try { return read(db); } finally { db.close(); }
}
const events = () => committed((db) => db.prepare('SELECT event_key FROM learning_material_events ORDER BY rowid').all().map((row) => {
  const { event, version } = readLearningMaterialEvent(db, String(row.event_key))!;
  return { kind: event.identity.kind, scope: event.operationalScope, version: version.version, decision: version.finalDecision?.kind ?? null,
    reasoned: version.finalDecision?.reason != null, state: readLearningEventProcessing(db, event.eventKey, version.version)!.state };
}));
const queue = () => store.backgroundLearning.inspect();
const authorize = () => store.backgroundLearning.authorize({ expectedEntries: queue().controlEntries, offerDigest: queue().offer!.digest, budget });
const view = () => store.getManuscriptWindow(book.manuscriptId, book.branchId, null);
function edit(text: string, index = 0, at = 0): void {
  const { revisionId, blocks, journalSequence } = view();
  store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: book.manuscriptId, branchId: book.branchId, baseRevisionId: revisionId,
    blockId: blocks[index]!.blockId, windowStartBlockId: blocks[0]!.blockId, baseBlockDigest: blocks[index]!.digest,
    expectedJournalSequence: journalSequence, fromGrapheme: at, toGrapheme: at, insertText: text });
}
function suggest(proposedText = '合成改写'): string {
  const { revisionId, blocks, journalSequence } = view();
  const block = blocks.find((entry) => entry.kind === 'paragraph' && graphemesOf(entry.text).length > 8)!;
  const clientMarkId = randomUUID();
  store.createEditorialMark({ manuscriptId: book.manuscriptId, branchId: book.branchId, windowStartBlockId: blocks[0]!.blockId, clientMarkId, baseRevisionId: revisionId,
    expectedJournalSequence: journalSequence, blockId: block.blockId, baseBlockDigest: block.digest, fromGrapheme: 0, toGrapheme: 2,
    selectedText: graphemesOf(block.text).slice(0, 2).join(''), kind: 'change-suggestion', highlightColor: null, body: '', proposedText, rationale: '合成理由' });
  return committed((db) => String(db.prepare('SELECT mark_id FROM editorial_marks ORDER BY rowid DESC LIMIT 1').get()!.mark_id));
}
const decide = (markId: string, disposition: 'accepted-with-edit' | 'rejected' | 'withdrawn', reason: string | null = null) => store.recordChangeSuggestionDecision({
  manuscriptId: book.manuscriptId, branchId: book.branchId, windowStartBlockId: view().blocks[0]!.blockId, markId, clientDecisionId: randomUUID(), disposition,
  editedText: disposition === 'accepted-with-edit' ? '合成改定' : null, reason });
/** The synthesis owner's side of one pass, under a policy that admits it: a real Run and authorization, with nothing sent. */
function start(hours = 0): string | null {
  const { host } = store.backgroundLearning;
  const version = store.baselineAnalysisLedger.launch.policy!.selectedPolicyIdentity!.providerProcessingVersion;
  return new BackgroundLearning(host, [version]).start(({ batch, entryId }) => {
    const { signals } = store.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 });
    const bundle = store.prepareLearningCuration(batch.bookId, signals.filter(({ kind }) => kind === 'manual-edit-journal').slice(0, 1).map(({ signalId }) => signalId));
    return host.baselineAnalysis.startCuration(bundle, { entryId, envelope: curationEnvelope(host, budget)! }).runRecordId;
  }, Date.now() + hours * 60 * 60 * 1000);
}

it('records each existing producer’s source once, beside its own write', async () => {
  edit('校');
  const marked = suggest();
  decide(marked, 'rejected');
  expect(events()).toEqual([
    { kind: 'manual-edit-journal', scope: 'ordinary-production', version: 1, decision: null, reasoned: false, state: 'queued' },
    { kind: 'proposal-decision', scope: 'ordinary-production', version: 1, decision: 'rejected', reasoned: false, state: 'queued' }]);
  decide(marked, 'withdrawn');
  expect(events()[1]).toMatchObject({ version: 2, decision: null, state: 'withdrawn' });
  decide(marked, 'rejected', '合成原因');
  expect(events()[1]).toMatchObject({ version: 3, decision: 'rejected', reasoned: true, state: 'queued' });
  decide(marked, 'withdrawn');
  store.applyChangeSuggestion({ manuscriptId: book.manuscriptId, branchId: book.branchId, windowStartBlockId: view().blocks[0]!.blockId, markId: marked,
    clientEffectId: randomUUID(), interaction: 'accept-and-apply', editedText: null, reason: null });
  expect(events()[1]).toMatchObject({ version: 5, decision: 'accepted', reasoned: false, state: 'queued' });
  store.undoManuscript(book.manuscriptId, book.branchId, view().workingDigest);
  expect(events()[1]).toMatchObject({ version: 6, decision: null, state: 'withdrawn' });
  store.recordLearningSupervision({ operation: 'supervise', targets: [], scope: { kind: 'book', bookId: book.bookId }, categoryId: 'typos-and-usage', text: '合成学习指令。', effect: 'guide' });
  expect(events()[2]).toMatchObject({ kind: 'supervision-directive', state: 'queued' });
});

it('no longer learns an acceptance the editor gave up when keeping the current text', () => {
  const markId = suggest();
  decide(markId, 'accepted-with-edit');
  edit('改', view().blocks.findIndex((block) => block.kind === 'paragraph' && graphemesOf(block.text).length > 8), 1);
  const binding = { manuscriptId: book.manuscriptId, branchId: book.branchId, markId };
  store.resolveProposalConflict({ ...binding, basisDigest: store.inspectProposalConflict(binding).basisDigest, outcome: 'keep-current', draftOrdinal: null });
  expect(events().find(({ kind }) => kind === 'proposal-decision')).toMatchObject({ version: 2, decision: null, state: 'withdrawn' });
});

it('records one Word file once, with its pairs together', async () => {
  for (const title of ['Word 学习样例', 'Word 学习样例二']) {
    const file = join(roots.inputRoot, 'tracked.docx');
    if (title === 'Word 学习样例') await composeRevisedDocx(file, { source: ADMITTED_BASELINE_DOCX, title, paragraphs: [9, 11].map((block) => ({ runs: [
      { text: { block: 8, from: 0, to: 10 } },
      { text: { block, from: 0, to: 5 }, revision: { kind: 'del' as const, author: '合成作者', date: '2026-10-25T00:00:00Z' } },
      { text: { block: block + 1, from: 0, to: 6 }, revision: { kind: 'ins' as const, author: '合成作者', date: '2026-10-25T00:00:00Z' } }] })) });
    const draft = await store.stageSelectedManuscript(randomUUID(), file);
    const review = store.prepareNewBookReview(draft.draftId, draft.draftVersion, { kind: 'new-book', choiceId: draft.targetChoices.find((choice) => choice.kind === 'new-book')!.id, confirmedTitle: title }, true, 'retain',
      { mode: 'suggestions', learnFromEdits: true, acceptedBaselineConfirmed: false });
    const commitId = randomUUID();
    await store.commitNewBookImport({ draftId: draft.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest!, commitId });
    await store.acknowledgeImportCompletion(commitId);
  }
  expect(events()).toEqual([expect.objectContaining({ kind: 'word-tracked-edit', version: 1, state: 'queued' })]);
});

it('collects locally under an old authorization and takes a batch only after one renewed consent', () => {
  const old = store.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 });
  store.changeEditorialLearning({ kind: 'switch', enabled: true, expectedEntries: old.controlEntries, offerDigest: old.curation!.offerDigest!, curation: budget });
  edit('校');
  expect(queue()).toMatchObject({ state: 'awaiting-authorization', queued: 1, grant: null });
  expect(start(24)).toBeNull();
  expect(store.pendingLearningControl()).not.toBeNull();

  const { offer, controlEntries } = queue();
  expect(() => store.backgroundLearning.authorize({ expectedEntries: controlEntries, offerDigest: 'a'.repeat(64), budget })).toThrow('自动学习的模型或范围已经变化');
  expect(store.backgroundLearning.authorize({ expectedEntries: controlEntries, offerDigest: offer!.digest, budget }))
    .toMatchObject({ state: 'waiting', blockedBy: null, grant: { budget, passesUsed: 0 } });
  // The new grant waits for the deadline. An unadmitted policy still refuses dispatch.
  expect(store.pendingLearningControl()).toBeNull();
  expect(new BackgroundLearning(store.backgroundLearning.host, []).start(() => { throw new Error('No synthesis may start.'); }, Date.now() + 48 * 60 * 60 * 1000)).toBeNull();
  expect(start()).toBeNull();
  const runId = start(24);
  expect(queue()).toMatchObject({ state: 'running', currentRunId: runId, queued: 0, grant: { passesUsed: 1, reservedTokens: 20_000 } });
});

it('returns an unsent pass after a restart and stops at the granted budget', () => {
  authorize();
  edit('校');
  for (const passesUsed of [1, 2]) {
    expect(start(24)).not.toBeNull();
    store.backgroundLearning.recover();
    expect(queue()).toMatchObject({ queued: 1, currentRunId: null, grant: { passesUsed } });
  }
  expect(start(24)).toBeNull();
});

it('asks again when the model changes and starts nothing while learning or the Book is off', () => {
  authorize();
  edit('校');
  const change = (input: { kind: 'switch'; enabled: boolean } | { kind: 'book'; bookId: string; excluded: boolean }) => store.changeEditorialLearning({ ...input, expectedEntries: queue().controlEntries });
  change({ kind: 'book', bookId: book.bookId, excluded: true });
  edit('订', 1);
  expect(queue()).toMatchObject({ queued: 0 });
  change({ kind: 'book', bookId: book.bookId, excluded: false });
  expect(queue()).toMatchObject({ queued: 1 });
  bindLaunch(store.getModelServiceConnections()[0]!.credentialReference!, 'low');
  expect(queue()).toMatchObject({ state: 'awaiting-authorization' });
  expect(start(24)).toBeNull();
  authorize();
  change({ kind: 'switch', enabled: false });
  expect(queue()).toMatchObject({ state: 'disabled', queued: 1 });
  expect(start(24)).toBeNull();
  change({ kind: 'switch', enabled: true });
  expect(queue()).toMatchObject({ state: 'awaiting-authorization' });
});

it('rechecks editor-only limits on admitted decisions across two Books without relying on model intent', async () => {
  authorize();
  const { host } = store.backgroundLearning;
  const { authority: db } = host;
  const rule = { editorialDimension: 'typos-and-usage', scope: { kind: 'house' as const }, rule: '统一标点', conditions: [], exceptions: [] };
  let ordinal = 0;
  const observe = (reason: string) => {
    decide(suggest('只限本书的合成建议' + ++ordinal), 'accepted-with-edit', reason);
    const eventKey = String(db.prepare('SELECT event_key FROM learning_material_events ORDER BY rowid DESC LIMIT 1').get()!.event_key);
    const material = store.inspectLearningMaterial(book.bookId, readLearningMaterialEvent(db, eventKey)!.version.materials[0]!.materialKey);
    store.decideLearningMaterial({ bookId: book.bookId, materialKey: material.materialKey, materialDigest: material.digest,
      expectedDecisions: material.decisions, choice: 'house', note: null });
    const { version } = readLearningMaterialEvent(db, eventKey)!;
    expect(version.admission.scope).toBe('house');
    return { eventKey, version: version.version, weight: 'supporting' as const };
  };
  const refs = [observe('改正标点'), observe('统一格式'), observe('合成理由')];
  book = await importSample1Book(store, roots.codeRoot, '自动学习第二本');
  refs.push(observe('统一标点'));
  const check = () => assess(rule.scope, evidenceFor(host, rule, refs, 'new'));
  for (const reason of ['只限本书，不要用于所有书','这次只改这本书，不要跨书使用','以后全社统一检查错别字。只限本书，不要跨书使用']) {
    const limited = observe(reason);
    refs.push(limited);
    expect(resolveObservation(host, limited, book.bookId).house).toBe(false);
    expect(check()).toMatchObject({ state: 'held', basis: { independentEvents: 4, eligibleBooks: 2 } });
  }
  refs.push(observe('普通修改'));
  expect(check()).toMatchObject({ state: 'active', basis: { independentEvents: 5, eligibleBooks: 2 } });
  // A Book the editor keeps out of learning is no part of the five, whatever its materials were admitted for.
  store.changeEditorialLearning({ kind: 'book', bookId: book.bookId, excluded: true, expectedEntries: queue().controlEntries });
  expect(check()).toMatchObject({ state: 'held', basis: { independentEvents: 3, eligibleBooks: 1 } });
});

it('shows a House rule its sources across two Books, opens each one’s own entrance and refuses a restore once one is excluded', async () => {
  const first = book;
  edit('校');
  const manualKey = committed((db) => String(db.prepare('SELECT event_key FROM learning_material_events ORDER BY rowid DESC LIMIT 1').get()!.event_key));
  const { host } = store.backgroundLearning;
  const observe = (reason: string) => {
    decide(suggest(`合成建议${reason}`), 'accepted-with-edit', reason);
    const eventKey = committed((db) => String(db.prepare('SELECT event_key FROM learning_material_events ORDER BY rowid DESC LIMIT 1').get()!.event_key));
    const material = store.inspectLearningMaterial(book.bookId, readLearningMaterialEvent(host.authority, eventKey)!.version.materials[0]!.materialKey);
    store.decideLearningMaterial({ bookId: book.bookId, materialKey: material.materialKey, materialDigest: material.digest, expectedDecisions: material.decisions, choice: 'house', note: null });
    return { eventKey, version: readLearningMaterialEvent(host.authority, eventKey)!.version.version, weight: 'supporting' as const };
  };
  const refs = [observe('改正标点')];
  book = await importSample1Book(store, roots.codeRoot, '自动学习第二本');
  refs.push(observe('统一格式'), observe('只限本书，不要用于所有书'));
  const remember = (scope: BackgroundLearningMemoryVersion['scope'], evidence: BackgroundLearningMemoryVersion['evidence']) => {
    const version: BackgroundLearningMemoryVersion = { schema: 'ai7.global-editorial-memory/3', itemId: randomUUID(), versionId: randomUUID(), ordinal: 1, previousVersionId: null,
      operationalScope: 'ordinary-production', rule: '统一全角标点', conditions: [], exceptions: [], editorialDimension: 'typos-and-usage', scope, origin: 'editor', state: 'inactive',
      basis: { kind: 'editor-action', actionId: randomUUID() }, evidence, synthesisRunId: null, recordedAt: new Date().toISOString() };
    host.transaction(host.authority, () => recordBackgroundMemoryVersion(host.authority, version));
    return version;
  };
  const house = remember({ kind: 'house' }, refs);
  const { provenance } = inspectMemory(host, { bookId: null });
  expect(provenance[0]).toMatchObject({ observations: 3, counted: 2, independent: { supporting: 2, opposing: 0, books: 2 } });
  const counted = provenance[0]!.sources.filter((source) => source.standing === 'counted');
  expect(new Set(counted.map(({ book: owner }) => owner?.title))).toEqual(new Set(['自动学习样书', '自动学习第二本']));
  expect(provenance[0]!.sources.filter(({ standing }) => standing === 'unavailable')).toEqual([{ origin: 'decision', weight: 'supporting', standing: 'unavailable', reason: 'book-only',
    // The house view says which Book and when, so the editor can find it (#1958).
    recordedAt: expect.any(String), book: { bookId: book.bookId, title: '自动学习第二本' } }]);
  // For one Book, the other Book stays unnamed and its material unreachable.
  expect(JSON.stringify(inspectMemory(host, { bookId: first.bookId }).provenance)).not.toContain('自动学习第二本');
  expect(inspectMemory(host, { bookId: first.bookId }).provenance[0]!.sources.filter((source) => source.standing === 'counted' && source.book === null && source.entrance === null)).toHaveLength(1);
  expect(JSON.stringify(provenance)).not.toMatch(/合成建议|改正标点|统一格式|[a-f0-9]{64}/u);

  // A rule that rests on fewer proved sources than it recorded is not restored as it stood.
  expect(() => changeMemory(host, { itemId: house.itemId, expectedVersionId: house.versionId, action: 'restore' })).toThrowError(expect.objectContaining({ code: 'LEARNING_MEMORY_EVIDENCE_UNAVAILABLE' }));
  const proved = remember({ kind: 'house' }, refs.slice(0, 2));
  // A version absent from the catalogue cannot supply evidence or authorize restoration (#1997).
  const read = materialEvents.readLearningMaterialEvent;
  const missing = vi.spyOn(materialEvents, 'readLearningMaterialEvent').mockImplementation((db, key, version) =>
    key === refs[0]!.eventKey ? null : read(db, key, version));
  try {
    const prior = memoryHistory(host, { itemId: proved.itemId }).provenance[0]!;
    expect(prior).toMatchObject({ observations: 2, counted: 1 });
    expect(prior.sources).toContainEqual(expect.objectContaining({ standing: 'unavailable', reason: 'unproven' }));
    expect(() => changeMemory(host, { itemId: proved.itemId, expectedVersionId: proved.versionId, action: 'restore' }))
      .toThrowError(expect.objectContaining({ code: 'LEARNING_MEMORY_EVIDENCE_UNAVAILABLE' }));
  } finally { missing.mockRestore(); }
  const restored = changeMemory(host, { itemId: proved.itemId, expectedVersionId: proved.versionId, action: 'restore' });
  expect(restored).toMatchObject({ state: 'active', origin: 'editor' });

  // The entrance a source names is the existing decision on exactly that material.
  const own = counted.find(({ book: owner }) => owner?.bookId === first.bookId)!;
  expect(own.entrance?.kind).toBe('material');
  const material = store.inspectLearningMaterial(first.bookId, (own.entrance as { materialKey: string }).materialKey);
  store.decideLearningMaterial({ bookId: first.bookId, materialKey: material.materialKey, materialDigest: material.digest, expectedDecisions: material.decisions, choice: 'excluded', note: null });
  expect(memoryHistory(host, { itemId: proved.itemId }).provenance[1]).toMatchObject({ observations: 2, counted: 1 });
  expect(() => changeMemory(host, { itemId: restored.itemId, expectedVersionId: restored.versionId, action: 'edit', rule: '统一标点写法', conditions: [], exceptions: [] }))
    .toThrowError(expect.objectContaining({ code: 'LEARNING_MEMORY_EVIDENCE_UNAVAILABLE' }));

  const direct = remember({ kind: 'book', bookId: first.bookId }, [{ eventKey: manualKey, version: 1, weight: 'supporting' }]);
  const manual = memoryHistory(host, { itemId: direct.itemId }).provenance[0]!.sources[0]!;
  expect(manual).toMatchObject({ origin: 'manual', standing: 'counted', decision: null, entrance: { kind: 'signal' } });
  store.changeEditorialLearning({ kind: 'material', signalId: (manual as { entrance: { signalId: string } }).entrance.signalId });
  expect(memoryHistory(host, { itemId: direct.itemId }).provenance[0]!.sources).toEqual([{ origin: 'manual', weight: 'supporting', standing: 'unavailable', reason: 'excluded', recordedAt: expect.any(String), book: { bookId: first.bookId, title: '自动学习样书' } }]);
});
