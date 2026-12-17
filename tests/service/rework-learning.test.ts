import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalRecord } from '../../src/service/analysis/canonical.js';
import { BaselineAnalysisExecutionOwner, ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { parseAssuranceSamplingListedRefs } from '../../src/service/analysis/assurance-sampling-contract.js';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { recordBackgroundMemoryVersion } from '../../src/service/learning/background-memory.js';
import { assess, evidenceFor, inspectMemory, memoryHistory } from '../../src/service/learning/governance.js';
import { readLearningEventProcessing, readLearningMaterialEvent } from '../../src/service/learning/material-events.js';
import { resolveObservation } from '../../src/service/learning/synthesis-sources.js';
import { ReturnedAgreements } from '../../src/service/returned/agreement.js';
import { loadModelFixture, resolveFixtureEntry } from '../../src/service/provider/model-fixture.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { reviewCategoryKindDefinition } from '../../src/service/review/review-category-kind.js';
import { ReviewLedgers } from '../../src/service/review/review-ledger.js';
import type { FindingSend } from '../../src/service/review/finding-operations.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore } from '../../src/service/store.js';
import { graphemesOf } from '../../src/shared/mark-anchor.js';
import type { ReviewFindingProjection } from '../../src/shared/protocol.js';
import type { BackgroundLearningMemoryVersion as Memory, LearningMemoryEvidence } from '../../src/shared/protocol/learning.js';
import { standingBatchSuggestions } from '../../src/shared/review-basis.js';
import { REVIEW_IGNORE_DEFAULT_REASON } from '../../src/shared/protocol/review-runs.js';
import { freshBodyPackage } from '../../src/service/docx-export.js';
import { capturedOrdinaryExecution } from '../support/captured-ordinary-transport.js';
import { reviewedBook, reviewSeed } from '../support/returned-agreement.js';
import { judged, ReturnedRounds } from '../support/returned-identity.js';
import { askReturned } from '../support/returned-review.js';
import { packed, partsOf } from '../support/returned-threads.js';
import { TYPOS_AND_USAGE } from '../support/review-categories.js';
import { sample1SynthesisAnswer } from '../support/review-synthesis-answer.js';
import { recordMissingCredentialConnection } from '../support/sample1-baseline.js';
import { sample1Seed } from '../support/sample1-seed.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

// Learning from rework (#1936, ADR 0115 §5) over the real store: the admitted `sample1`, authored or synthetic answers, and
// learning requests captured at a synthetic transport. Nothing reaches a provider.

const allowed = ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find((entry) => entry.route === 'opencode-go')!;
const DIMENSION = TYPOS_AND_USAGE.categoryId;
type Wire = { system: string; user: string };

/** The ordinary launch with both learning roles on synthetic bindings. */
function bindLearning(store: EditorialStore, codeRoot: string): void {
  const connection = store.getModelServiceRouteConnection(allowed.route) ?? store.saveModelServiceConnection('合成学习连接', null, 'ready', allowed.route);
  store.saveModelServiceConnection(connection.connectionName, connection.credentialReference, 'ready', allowed.route);
  store.selectModelServiceRoute(allowed.route);
  const pro = { ...allowed, credentialReference: connection.credentialReference, reasoningEffort: 'high' };
  const flash = { ...pro, model: 'deepseek-v4-flash', reasoningEffort: 'low' };
  store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production', policy: resolveSourceCheckoutLaunchPolicySync(codeRoot, 'ordinary-production', pro, pro, { pro, flash }),
    learningBinding: (role) => ({ ...(role === 'underlying-flash' ? flash : pro), scope: 'ordinary-production', runBudgetCeiling: 'unset' }),
    live: { ...pro, scope: 'ordinary-production', runBudgetCeiling: 'unset' } });
}

/** Turns automatic learning on and runs the one pass due a day later, returning what its two requests carried. */
async function learn(store: EditorialStore, governor: ModelRequestGovernor): Promise<Wire[]> {
  const { controlEntries, offer } = store.backgroundLearning.inspect();
  store.backgroundLearning.authorize({ expectedEntries: controlEntries, offerDigest: offer!.digest, budget: { maxPasses: 2, totalTokens: 80_000, perPassTokens: 40_000 } });
  const wire: Wire[] = [];
  const policy = () => store.baselineAnalysisLedger.launch.policy!;
  const owner = new BaselineAnalysisExecutionOwner({ requestGovernor: governor, ledger: store.baselineAnalysisLedger, launchPolicy: policy(), currentLaunchPolicy: policy, fixture: null,
    secretResolver: { resolve: async () => 'synthetic-learning-placeholder' }, production: { scope: 'ordinary-production', nativeFetch: async (_, init) => {
      const { messages } = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
      const user = messages.find(({ role }) => role === 'user')!.content, data: unknown = JSON.parse(user);
      wire.push({ system: messages[0]!.content, user });
      const answer = Array.isArray(data) ? { items: data.map(({ id, digest, data: { dimension } }: { id: string; digest: string; data: { dimension: string } }) =>
        ({ id, digest, dimension: dimension === 'unclassified' ? DIMENSION : dimension, weight: 'supporting' })) } : { proposals: [] };
      return Response.json({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }], usage: { prompt_tokens: 40, completion_tokens: 20 } });
    } } });
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 25 * 3_600_000 });
  try {
    owner.setBackgroundIdle(true);
    owner.startLearningCuration(store);
    await owner.whenIdle();
  } finally { vi.useRealTimers(); await owner.dispose(); }
  return wire;
}

describe('one finding, one sample', () => {
  const seeded = sample1Seed({ title: 'L2 返工学习' });
  const fixtures = resolve(fileURLToPath(new URL('../fixtures/model/', import.meta.url)));
  type Finding = ReviewFindingProjection & { markId: string; replacement: string };
  type Card = { reviewRunId: string; findingId: string };
  let roots: ServiceTestRoots, governor: ModelRequestGovernor, store: EditorialStore;
  let book: { bookId: string; manuscriptId: string; branchId: string };
  let capture: ReturnType<typeof capturedOrdinaryExecution>, driver: ReviewRunDriver;
  let reviewRunId: string;
  let findings: Finding[];

  beforeEach(async () => {
    governor = new ModelRequestGovernor();
    roots = await createSeededServiceTestRoots('ai7-service-rework-');
    const seed = await seeded();
    seed.place(roots.dataRoot);
    book = seed.book;
    store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    const fixture = await loadModelFixture(fixtures, 'sample1-review-contract-v2-controls');
    const base = reviewCategoryKindDefinition(TYPOS_AND_USAGE);
    capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, (request, message) => {
      const synthesis = sample1SynthesisAnswer(message);
      if (synthesis !== undefined) return synthesis;
      const header = parseReviewCategoryUnitMessageHeader(message);
      if (request.stage === 'units' && header?.categoryId === DIMENSION) return resolveFixtureEntry(fixture.entries, header.ordinal,
        base.requestDigest(header.ordinal, header.unitDigest), request.attemptIndex)?.response;
      const content = request.stage === 'assurance-sampling' ? { schema: 'ai7.analysis.assurance-sampling-result/1',
        dispositions: parseAssuranceSamplingListedRefs(message).map((ref) => ({ ref, disposition: '成立', reason: '合成回归抽样。' })) }
        : { schema: 'ai7.analysis.run-report-reflection-result/1', items: [] };
      return { kind: 'unit-result', text: JSON.stringify(content), usage: { inputTokens: 10, outputTokens: 5 } };
    });
    driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner);
    recordMissingCredentialConnection(store, 'L2 主编辑连接');
    reviewRunId = await review();
    findings = standingBatchSuggestions(store.inspectReviewWorkspace(book.bookId, reviewRunId).run!.findings.filter((finding): finding is Finding =>
      finding.status === 'pending' && finding.output === 'change-suggestion' && finding.markId !== null), false);
    expect(findings.length).toBeGreaterThanOrEqual(4);
  }, 60_000);
  afterEach(async () => {
    await driver.dispose(); await capture.owner.dispose();
    store.close(); governor.close(); await governor.whenIdle(); await roots.dispose();
  });

  async function review(): Promise<string> {
    const run = store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [DIMENSION],
      scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } }, capture.policy).projection.run!;
    await driver.drive(run.reviewRunId);
    return run.reviewRunId;
  }
  const host = () => store.backgroundLearning.host;
  const cardOf = (finding: Finding, run = reviewRunId): Card => ({ reviewRunId: run, findingId: finding.findingId });
  const binding = () => ({ manuscriptId: book.manuscriptId, branchId: book.branchId, windowStartBlockId: store.getManuscriptWindow(book.manuscriptId, book.branchId, null).blocks[0]!.blockId });
  const apply = (finding: Finding, editedText: string | null = null) => store.applyChangeSuggestion({ ...binding(), markId: finding.markId, clientEffectId: randomUUID(),
    interaction: editedText === null ? 'accept-and-apply' : 'accept-edited-and-apply', editedText, reason: null });
  const decide = (finding: Finding, disposition: 'accepted-with-edit' | 'rejected', reason: string | null = null) => store.recordChangeSuggestionDecision({ ...binding(), markId: finding.markId,
    clientDecisionId: randomUUID(), disposition, editedText: disposition === 'rejected' ? null : '合成改定', reason });
  const ask = (card: Card, question: string, replacement: string | null, basedOnRevisionId: string | null = null) => store.findingDialogue.follow({ ...card, question, basedOnRevisionId, clientCommandId: randomUUID() },
    (async (connection, _message, beforeSend) => {
      beforeSend();
      return { kind: 'answered', binding: { kindId: 'review-finding-dialogue', promptContractDigest: 'a'.repeat(64), route: connection.route, model: connection.model,
        operationalScope: 'ordinary-production', policyRuleId: 'ordinary-production-review-finding-dialogue', fixtureSha256: null },
        text: JSON.stringify({ answer: '合成说明', revision: replacement === null ? null : { observation: `合成判断${replacement}`, replacement } }) };
    }) as FindingSend);
  const refOf = (card: Card, weight: LearningMemoryEvidence['weight'] = 'supporting'): LearningMemoryEvidence => {
    const eventKey = canonicalRecord({ kind: 'review-finding', ...card }).digest;
    return { eventKey, version: readLearningMaterialEvent(host().authority, eventKey)!.version.version, weight };
  };
  const manualRef = (): LearningMemoryEvidence => {
    const row = host().authority.prepare(`SELECT v.event_key, v.version FROM learning_material_event_versions v JOIN learning_material_events e USING (event_key)
      WHERE e.kind = 'manual-edit-journal' ORDER BY v.rowid DESC LIMIT 1`).get()!;
    return { eventKey: String(row.event_key), version: Number(row.version), weight: 'supporting' };
  };
  const packetOf = (card: Card) => resolveObservation(host(), refOf(card), book.bookId).data as Record<string, unknown>;
  const rule = (evidence: readonly LearningMemoryEvidence[], over: Partial<Memory> = {}): Memory => ({ schema: 'ai7.global-editorial-memory/3', itemId: randomUUID(), versionId: randomUUID(), ordinal: 1,
    previousVersionId: null, operationalScope: 'ordinary-production', rule: '统一合成写法', conditions: [], exceptions: [], editorialDimension: DIMENSION, scope: { kind: 'book', bookId: book.bookId },
    origin: 'automatic', state: 'active', basis: { kind: 'behaviour', independentEvents: evidence.length, eligibleBooks: 1 }, evidence, synthesisRunId: null, recordedAt: new Date().toISOString(), ...over });
  const standing = (evidence: readonly LearningMemoryEvidence[]) => {
    const memory = rule(evidence);
    return assess(memory.scope, evidenceFor(host(), memory, evidence, memory.itemId));
  };
  const typeInto = (finding: Finding, text: string, at: number) => {
    const window = store.getManuscriptWindowAt(book.manuscriptId, book.branchId, { kind: 'block', blockId: finding.blockId });
    const block = window.blocks.find(({ blockId }) => blockId === finding.blockId)!;
    store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: book.manuscriptId, branchId: book.branchId, baseRevisionId: window.revisionId, blockId: finding.blockId,
      windowStartBlockId: window.blocks[0]!.blockId, baseBlockDigest: block.digest, expectedJournalSequence: window.journalSequence, fromGrapheme: at, toGrapheme: at + 1, insertText: text });
  };
  const placeOf = (finding: Finding) => store.getManuscriptWindowAt(book.manuscriptId, book.branchId, { kind: 'block', blockId: finding.blockId }).marks.find(({ markId }) => markId === finding.markId)!;

  it('keeps three corrected versions and the adopted one a single sample, and names only the adopted version as adopted', async () => {
    const finding = findings[0]!, card = cardOf(finding);
    await ask(card, '这里是方言，请保留语气', '合成第一版');
    const second = (await ask(card, '再短一些', '合成第二版')).revisions.at(-1)!;
    await ask(card, '再换一种', '合成第三版');
    store.findingDialogue.adopt({ ...card, revisionId: second.revisionId, clientCommandId: randomUUID() });
    expect(host().authority.prepare("SELECT count(*) n FROM learning_material_events WHERE kind = 'review-finding'").get()!.n).toBe(1);
    expect(standing([refOf(card)])).toMatchObject({ state: 'held', basis: { independentEvents: 1 } });
    expect(packetOf(card)).toMatchObject({ disposition: 'accepted-with-edit', editorEdit: null, finding: { aiReplacement: finding.replacement, adopted: false },
      dialogue: [{ editorQuestion: '这里是方言，请保留语气', aiRevision: { replacement: '合成第一版', adopted: false } },
        { aiRevision: { replacement: '合成第二版', adopted: true } }, { aiRevision: { replacement: '合成第三版', adopted: false } }] });
    // Undone, nothing stands as adopted and the sample is gone; redone, the same version stands again.
    const digest = () => store.getManuscriptWindow(book.manuscriptId, book.branchId, null).workingDigest;
    const evidence = [refOf(card)];
    store.undoManuscript(book.manuscriptId, book.branchId, digest());
    expect(evidenceFor(host(), rule(evidence), evidence, 'new')).toEqual([]);
    store.redoManuscript(book.manuscriptId, book.branchId, digest());
    expect(packetOf(card)).toMatchObject({ dialogue: [{ aiRevision: { adopted: false } }, { aiRevision: { adopted: true } }, { aiRevision: { adopted: false } }] });
    // A rejected card keeps its versions as history alone.
    const other = cardOf(findings[1]!);
    await ask(other, '为什么要改', '合成弃用版');
    decide(findings[1]!, 'rejected', '原文是人物口吻');
    expect(packetOf(other)).toMatchObject({ editorReason: '原文是人物口吻', finding: { adopted: false }, dialogue: [{ aiRevision: { adopted: false } }] });
  }, 60_000);

  it('carries the editor’s own edited text, adopted only once applied, and never calls another card’s AI version the editor’s', async () => {
    const [own, shared, plain] = findings as [Finding, Finding, Finding];
    const later = await review();
    const twin = store.inspectReviewWorkspace(book.bookId, later).run!.findings.find(({ markId }) => markId === shared.markId)!;
    decide(own, 'accepted-with-edit');
    expect(packetOf(cardOf(own))).toMatchObject({ finding: { adopted: false }, editorEdit: { text: '合成改定', adopted: false } });
    store.applyChangeSuggestion({ ...binding(), markId: own.markId, clientEffectId: randomUUID(), interaction: 'apply-recorded-decision', editedText: null, reason: null });
    expect(packetOf(cardOf(own))).toMatchObject({ finding: { adopted: false }, editorEdit: { text: '合成改定', adopted: true } });
    expect(readLearningMaterialEvent(host().authority, refOf(cardOf(own)).eventKey)!.version.originals.map(({ kind }) => kind))
      .toEqual(expect.arrayContaining(['finding', 'manuscript-revision', 'apply-effect', 'proposal-decision']));
    apply(plain);
    expect(packetOf(cardOf(plain))).toMatchObject({ disposition: 'accepted', finding: { adopted: true }, editorEdit: null });
    // The second review shares the mark: the version adopted on the first card is neither its own nor the editor's words.
    const revision = (await ask(cardOf(shared), '请修正', '合成修正')).revisions[0]!;
    store.findingDialogue.adopt({ ...cardOf(shared), revisionId: revision.revisionId, clientCommandId: randomUUID() });
    expect(packetOf({ reviewRunId: later, findingId: twin.findingId })).toMatchObject({ finding: { adopted: false }, editorEdit: null });
    expect(standing([refOf(cardOf(shared)), refOf({ reviewRunId: later, findingId: twin.findingId })])).toMatchObject({ basis: { independentEvents: 1 } });
  }, 60_000);

  it('counts a hand edit of the finding’s own words with the finding, and a hand edit elsewhere by itself', () => {
    const finding = findings[0]!;
    apply(finding, '合成采纳文字');
    typeInto(finding, '手', placeOf(finding).fromGrapheme + 1);
    const card = refOf(cardOf(finding)), onFinding = manualRef();
    expect(standing([card, onFinding])).toMatchObject({ basis: { independentEvents: 1 } });
    // One edit that reaches several findings never makes those findings one.
    apply(findings[1]!, '合成另一处');
    expect(standing([card, refOf(cardOf(findings[1]!)), onFinding])).toMatchObject({ basis: { independentEvents: 2 } });
    const { blocks } = store.getManuscriptWindow(book.manuscriptId, book.branchId, null);
    const away = blocks.find(({ blockId, kind, text }) => kind === 'paragraph' && graphemesOf(text).length > 8 && findings.every((entry) => entry.blockId !== blockId))!;
    typeInto({ ...finding, blockId: away.blockId }, '改', 2);
    expect(standing([card, onFinding, manualRef()])).toMatchObject({ basis: { independentEvents: 2 } });
  });

  it('draws no preference from a rejection or an ignore the editor gave no reason for', () => {
    const [silent, filler, reasoned, explained] = findings as [Finding, Finding, Finding, Finding];
    decide(silent, 'rejected');
    store.recordReviewFindingDisposition(book.bookId, reviewRunId, filler.findingId, REVIEW_IGNORE_DEFAULT_REASON);
    expect(packetOf(cardOf(filler))).toMatchObject({ disposition: 'ignored', editorReason: null });
    expect(standing([refOf(cardOf(silent)), refOf(cardOf(filler))])).toMatchObject({ basis: { independentEvents: 0 } });
    expect(standing([refOf(cardOf(silent), 'opposing')])).toMatchObject({ basis: { independentEvents: 0 } });
    decide(reasoned, 'rejected', '原文是人物口吻');
    store.recordReviewFindingDisposition(book.bookId, reviewRunId, explained.findingId, '专名不改');
    expect(standing([refOf(cardOf(reasoned)), refOf(cardOf(explained))])).toMatchObject({ basis: { independentEvents: 2 } });
    const memory = rule([refOf(cardOf(silent))], { state: 'held' });
    host().transaction(host().authority, () => recordBackgroundMemoryVersion(host().authority, { ...memory, origin: 'editor', basis: { kind: 'editor-action', actionId: randomUUID() } }));
    expect(inspectMemory(host(), { bookId: null }).provenance[0]!.sources).toEqual([expect.objectContaining({ standing: 'unavailable', reason: 'no-reason', recordedAt: expect.any(String), book: { bookId: book.bookId, title: expect.any(String) } })]);
  });

  it('stops a Book rule when one of its three samples is undone and keeps its history', async () => {
    for (const finding of findings.slice(0, 3)) apply(finding, `合成${finding.replacement}`);
    bindLearning(store, roots.codeRoot);
    expect(await learn(store, governor)).toHaveLength(2);
    const evidence = findings.slice(0, 3).map((finding) => refOf(cardOf(finding)));
    const { synthesis_run_id: synthesisRunId } = host().authority.prepare('SELECT synthesis_run_id FROM learning_synthesis_events LIMIT 1').get() as { synthesis_run_id: string };
    const memory = rule(evidence, { synthesisRunId });
    host().transaction(host().authority, () => recordBackgroundMemoryVersion(host().authority, memory));
    expect(inspectMemory(host(), { bookId: null }).items).toMatchObject([{ state: 'active', ordinal: 1 }]);
    store.reverseAppliedChangeSuggestion({ ...binding(), markId: findings[0]!.markId, clientEffectId: randomUUID() });
    expect(inspectMemory(host(), { bookId: null }).items).toMatchObject([{ state: 'inactive', ordinal: 2, basis: { kind: 'withdrawal' } }]);
    expect(memoryHistory(host(), { itemId: memory.itemId }).versions.map(({ state }) => state)).toEqual(['inactive', 'active']);
  }, 60_000);
});

describe('what never enters learning', () => {
  let seedRoots: ServiceTestRoots, seed: Awaited<ReturnType<typeof reviewSeed>>;
  beforeAll(async () => { seedRoots = await createSeededServiceTestRoots('ai7-rework-seed-'); seed = await reviewSeed(seedRoots); }, 60_000);
  afterAll(async () => { await seedRoots?.dispose(); });

  it('keeps chat, internal notes, author replies, agreement records and internal analysis out of collection and of both requests', async () => {
    const world = await reviewedBook(seed), governor = new ModelRequestGovernor();
    try {
      const { store, db, scope, ledger } = world, { bookId, manuscriptId, branchId } = { ...seed.book, ...scope };
      bindLearning(store, world.roots.codeRoot);
      const collected = () => Number(db.prepare('SELECT (SELECT count(*) FROM learning_material_events) + (SELECT count(*) FROM learning_signals) n').get()!.n);
      const agreements = new ReturnedAgreements(db, world.env(db));
      const { refs, receive } = await world.send(), ref = refs[0]!;
      const terms = { appliesTo: '第一章', exceptions: '协商例外标记' };
      agreements.recordAgreement({ ref, action: 'propose', expectedRevision: 0, clientCommandId: randomUUID(), ...terms });
      const { replyId } = (await receive([{ at: 0, body: '不同意，作者异议标记。', author: '作者' }])).replies[0]!;
      const { revision } = world.threads.confirmReply({ bookId, replyId, revision: 0, source: { kind: 'author' } });
      agreements.recordAgreement({ ref, action: 'object', expectedRevision: 1, clientCommandId: randomUUID(), ...terms, source: { kind: 'reply', replyId, revision } });
      agreements.recordAgreement({ ref, action: 'retain', expectedRevision: 2, clientCommandId: randomUUID(), ...terms,
        source: { kind: 'communication', channel: 'phone', date: '2026-12-12', reference: '来电纪要标记', words: '作者口述标记' } });
      new ReviewLedgers(db).decide({ bookId, ledgerId: ledger.key.ledgerId, expectedRevision: ledger.revision, clientCommandId: randomUUID(),
        subject: { kind: 'judgment', id: ledger.judgments.find(({ standing }) => standing === 'standing')!.judgmentId }, choice: 'keep-here', note: '本处保留标记' });
      const view = store.getManuscriptWindow(manuscriptId, branchId, null);
      const block = view.blocks.find(({ kind, text }) => kind === 'paragraph' && graphemesOf(text).length > 8)!;
      const mark = (kind: 'editor-note' | 'change-suggestion', words: { body: string; proposedText: string | null; rationale: string | null }) => {
        store.createEditorialMark({ manuscriptId, branchId, windowStartBlockId: view.blocks[0]!.blockId, clientMarkId: randomUUID(), baseRevisionId: view.revisionId,
          expectedJournalSequence: view.journalSequence, blockId: block.blockId, baseBlockDigest: block.digest, fromGrapheme: 0, toGrapheme: 2,
          selectedText: graphemesOf(block.text).slice(0, 2).join(''), kind, highlightColor: null, ...words });
        return String(db.prepare('SELECT mark_id FROM editorial_marks ORDER BY rowid DESC LIMIT 1').get()!.mark_id);
      };
      mark('editor-note', { body: '内部备注标记', proposedText: null, rationale: null });
      store.askAboutSelection(bookId, { question: '普通聊天标记？', selection: { manuscriptId, branchId, windowStartBlockId: view.blocks[0]!.blockId, baseRevisionId: view.revisionId,
        expectedJournalSequence: view.journalSequence, blockId: block.blockId, baseBlockDigest: block.digest, fromGrapheme: 0, toGrapheme: 2, selectedText: graphemesOf(block.text).slice(0, 2).join('') } });
      expect(collected()).toBe(0);

      // One admitted decision with a lasting instruction, so a pass is due and both requests are really made.
      store.recordChangeSuggestionDecision({ manuscriptId, branchId, windowStartBlockId: view.blocks[0]!.blockId, markId: mark('change-suggestion', { body: '', proposedText: '合成改写', rationale: '合成理由' }),
        clientDecisionId: randomUUID(), disposition: 'rejected', editedText: null, reason: '以后保留这种写法' });
      expect(db.prepare('SELECT kind FROM learning_material_events').all()).toEqual([{ kind: 'proposal-decision' }]);
      const wire = await learn(store, governor);
      expect(wire).toHaveLength(2);
      const [tidying, synthesis] = wire as [Wire, Wire];
      const internal = ledger.judgments.flatMap(({ claim, standingReason, risk }) => [claim, standingReason, risk]).filter((words): words is string => !!words);
      expect(internal.length).toBeGreaterThan(2);
      for (const { user } of [tidying, synthesis]) {
        expect(user).toContain('以后保留这种写法');
        expect(user).not.toMatch(/标记|作者|internalAnalysis|行文安排|是否保留这处写法/u);
        expect(internal.filter((words) => user.includes(words))).toEqual([]);
      }
    } finally {
      await world.close(); governor.close(); await governor.whenIdle();
    }
  }, 60_000);
});

describe('an author’s return', () => {
  const FIRST = ['清晨没有人。', '他停在窗前…', '雨下了一夜。', '灯还亮着。', '海面很静。'];
  const AUTHOR = '沈舟';
  let roots: ServiceTestRoots, rounds: ReturnedRounds, governor: ModelRequestGovernor;
  beforeEach(async () => { roots = await createSeededServiceTestRoots('ai7-rework-return-'); rounds = await ReturnedRounds.open(roots); governor = new ModelRequestGovernor(); });
  afterEach(async () => { await rounds?.close(); governor.close(); await governor.whenIdle(); await roots.dispose(); });

  /** A manuscript whose last paragraph the author revised in Word and whose first one the author commented on. */
  async function revised(name: string, paragraphs: readonly string[], from: string, to: string, comment: string): Promise<string> {
    const by = `w:author="${AUTHOR}" w:date="2026-12-01T09:30:00Z"`, run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
    const parts = partsOf(freshBodyPackage(name, paragraphs.map((text, index) => `<w:p>${index === 0
      ? `<w:commentRangeStart w:id="1"/>${run(text)}<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r>` : run(text)}</w:p>`).join('') +
      `<w:p>${run('末段')}<w:del w:id="2" ${by}><w:r><w:delText>${from}</w:delText></w:r></w:del><w:ins w:id="3" ${by}>${run(to)}</w:ins></w:p>`));
    parts['word/comments.xml'] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="1" ${by}><w:p>${run(comment)}</w:p></w:comment></w:comments>`;
    parts['[Content_Types].xml'] = parts['[Content_Types].xml']!.replace('</Types>', '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>');
    const rels = 'word/_rels/document.xml.rels', link = '<Relationship Id="rIdComments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>';
    parts[rels] = parts[rels]!.replace('</Relationships>', `${link}</Relationships>`);
    const path = join(roots.inputRoot, `${name}.docx`);
    await writeFile(path, packed(parts));
    return path;
  }

  it('counts nothing of a confirmed return as the editor’s, takes it up again once that is withdrawn, and leaves the same author’s other file alone', async () => {
    const { store, db } = rounds, host = store.backgroundLearning.host;
    const book = await rounds.importBook('合成稿', FIRST);
    const sent = await rounds.deliver(book, await rounds.review(book, (place) => [judged('opening', '开头进入太慢', [place(1, '清晨')])]), 'opening');
    bindLearning(store, roots.codeRoot);
    /** The file as a Book of its own, learned from as ADR 0109 admits. */
    const learnFrom = async (path: string, title: string) => {
      const staged = await store.stageSelectedManuscript(randomUUID(), path), commitId = randomUUID();
      const review = store.prepareNewBookReview(staged.draftId, staged.draftVersion, { kind: 'new-book', choiceId: staged.targetChoices.find(({ kind }) => kind === 'new-book')!.id as 'new-book', confirmedTitle: title }, true, 'retain',
        { mode: 'suggestions', learnFromEdits: true, acceptedBaselineConfirmed: false });
      await store.commitNewBookImport({ draftId: staged.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest!, commitId });
      await store.acknowledgeImportCompletion(commitId);
    };
    const returned = await revised('返稿', FIRST, '返稿旧词', '返稿新词', '作者批注');
    await learnFrom(returned, '返稿另存');
    await learnFrom(await revised('平常稿', ['平常的一段。'], '平常旧词', '平常新词', '平常批注'), '平常稿');
    const back = await rounds.reimport(book, returned);

    // The editor takes the author's revision, and answers the author's comment with a suggestion of their own.
    const at = () => ({ manuscriptId: book.manuscriptId, branchId: book.branchId, windowStartBlockId: store.getManuscriptWindow(book.manuscriptId, book.branchId, null).blocks[0]!.blockId });
    const imported = (kind: string) => String(db.prepare("SELECT mark_id FROM editorial_marks WHERE branch_id = ? AND source_kind = 'imported-author' AND kind = ?").get(book.branchId, kind)!.mark_id);
    const accept = (markId: string) => store.recordChangeSuggestionDecision({ ...at(), markId, clientDecisionId: randomUUID(), disposition: 'accepted-with-edit', editedText: '返稿改定', reason: null });
    accept(imported('change-suggestion'));
    accept(store.updateEditorialMark({ ...at(), markId: imported('annotation'), action: 'convert', targetKind: 'change-suggestion', body: null, highlightColor: null, status: null, proposedText: '返稿答复', rationale: null }).markId);

    const refs = db.prepare('SELECT event_key FROM learning_material_events ORDER BY rowid').all().map(({ event_key: key }): LearningMemoryEvidence =>
      ({ eventKey: String(key), version: readLearningMaterialEvent(db, String(key))!.version.version, weight: 'supporting' }));
    expect(db.prepare('SELECT kind FROM learning_material_events ORDER BY rowid').all().map(({ kind }) => kind)).toEqual(['word-tracked-edit', 'word-tracked-edit', 'proposal-decision', 'proposal-decision']);
    const ordinary = refs[1]!;
    const bookOf = ({ eventKey }: LearningMemoryEvidence) => readLearningMaterialEvent(db, eventKey)!.event.bookId;
    const memories = refs.map((ref): Memory => ({ schema: 'ai7.global-editorial-memory/3', itemId: randomUUID(), versionId: randomUUID(), ordinal: 1, previousVersionId: null, operationalScope: 'ordinary-production',
      rule: '统一合成写法', conditions: [], exceptions: [], editorialDimension: DIMENSION, scope: { kind: 'book', bookId: bookOf(ref) }, origin: 'editor', state: 'active',
      basis: { kind: 'editor-action', actionId: randomUUID() }, evidence: [ref], synthesisRunId: null, recordedAt: new Date().toISOString() }));
    const counted = () => refs.filter((ref, index) => evidenceFor(host, memories[index]!, [ref], 'new').length > 0);
    expect(counted()).toEqual(refs);

    const key = { bookId: book.bookId, exportId: sent, reimportRecordId: back.reimportRecordId, revisionId: back.revisionId };
    const confirm = async () => (await askReturned(store, 'confirmReturnedLink', { ...key, clientCommandId: randomUUID(), doubts: [] })).confirmations[0]!.confirmationId;
    const withdraw = (confirmationId: string) => askReturned(store, 'withdrawReturnedLink', { bookId: book.bookId, confirmationId, clientCommandId: randomUUID(), reason: '选错了送达' });
    const organized = () => refs.slice(0, 2).map((ref) => store.prepareLearningCuration(bookOf(ref), db.prepare('SELECT signal_id FROM learning_signals WHERE book_id = ? ORDER BY rowid').all(bookOf(ref)).map(({ signal_id: id }) => String(id))).state);
    expect(organized()).toEqual(['ready', 'ready']);
    const confirmationId = await confirm();
    expect(counted()).toEqual([ordinary]);
    // The earlier candidate-only organizing reads the same files and holds the return too.
    expect(organized()).toEqual(['held', 'ready']);
    host.transaction(host.authority, () => memories.forEach((memory) => recordBackgroundMemoryVersion(host.authority, memory)));
    const reasons = () => new Map(inspectMemory(host, { bookId: null }).provenance.map(({ itemId, sources: [source] }) => [itemId, source!.standing === 'counted' ? 'counted' : source!.reason]));
    expect(memories.map(({ itemId }) => reasons().get(itemId))).toEqual(['author-return', 'counted', 'author-return', 'author-return']);

    // The pass takes the ordinary file alone; what the return left here stays where it was, unsent.
    const wire = await learn(store, governor);
    expect(wire).toHaveLength(2);
    for (const { user } of wire) {
      expect(user).toContain('平常新词');
      expect(user).not.toMatch(/返稿|作者批注/u);
    }
    const states = () => refs.map(({ eventKey, version }) => readLearningEventProcessing(db, eventKey, version)!.state);
    expect(states()).toEqual(['queued', 'processed', 'queued', 'queued']);

    await withdraw(confirmationId);
    expect(counted()).toEqual(refs);
    expect(memories.map(({ itemId }) => reasons().get(itemId))).toEqual(Array(4).fill('counted'));

    // A rule AI7 formed from it stops with the next confirmation, keeps its history and is not turned on again by itself.
    const formed: Memory = { ...memories[2]!, itemId: randomUUID(), versionId: randomUUID(), origin: 'automatic', basis: { kind: 'behaviour', independentEvents: 1, eligibleBooks: 1 },
      synthesisRunId: String(db.prepare('SELECT synthesis_run_id id FROM learning_synthesis_events LIMIT 1').get()!.id) };
    host.transaction(host.authority, () => recordBackgroundMemoryVersion(host.authority, formed));
    const again = await confirm(), state = () => inspectMemory(host, { bookId: null }).items.find(({ itemId }) => itemId === formed.itemId)!.state;
    expect(state()).toBe('inactive');
    await withdraw(again);
    expect([state(), memoryHistory(host, { itemId: formed.itemId }).versions.map((version) => version.state)]).toEqual(['inactive', ['inactive', 'active']]);
  }, 60_000);
});
