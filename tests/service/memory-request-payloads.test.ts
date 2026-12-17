import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackgroundLearningMemoryVersion } from '../../src/shared/protocol/learning.js';
import { BaselineAnalysisExecutionOwner, ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { DialogueExecutionOwner, productionDialogueRoute } from '../../src/service/dialogue/dialogue-execution.js';
import { prepareGlobalAgentDisclosure, startGlobalAgentTurn } from '../../src/service/dialogue/global-agent-session.js';
import { FastRoleExecutionOwner, productionFastRoleRoutes } from '../../src/service/fast-role/fast-role-execution.js';
import { FastRoleRequests } from '../../src/service/fast-role/fast-role-suggestions.js';
import { curationEnvelope } from '../../src/service/house-review-preference.js';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, ORDINARY_PRODUCTION_FAST_ALLOWED_BINDINGS, resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { recordBackgroundMemoryVersion } from '../../src/service/learning/background-memory.js';
import { BackgroundLearning } from '../../src/service/learning/background-operations.js';
import { changeMemory, evidenceFor, inspectMemory, memoryHistory } from '../../src/service/learning/governance.js';
import { readLearningMaterialEvent } from '../../src/service/learning/material-events.js';
import { decisionCarriedMemory, inspectMemoryUse } from '../../src/service/learning/memory-use.js';
import { modelProfileFor } from '../../src/service/provider/model-profile.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore } from '../../src/service/store.js';
import { graphemesOf } from '../../src/shared/mark-anchor.js';
import { importSample1Book, pinEditorialWorkspaceProfileRevision2 } from '../support/sample1-baseline.js';
import { AUTHORED_POLISH_ANSWER, AUTHORED_REGENERATION_ANSWER, conflictOf, conflictUnitIndex, constructSample1Conflict, polishSelectionOf } from '../support/fast-role.js';
import { SCOPED_EDIT_AUTHORED_ANSWER, SCOPED_EDIT_JOURNEY_INSTRUCTION, scopedEditJourneyInput } from '../support/scoped-edit.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

// 编辑记忆 S3 (#1768, ADR 0109 §3) over the real store, v40 policy, owners and gates: each assertion reads the body handed to the
// synthetic transport. The rules are synthetic, the Book is the admitted sample1, and nothing reaches a provider.

type Rule = Partial<Pick<BackgroundLearningMemoryVersion, 'conditions' | 'exceptions' | 'editorialDimension' | 'scope'>>;
let roots: ServiceTestRoots, store: EditorialStore, governor: ModelRequestGovernor;
let owners: Array<{ dispose(): void | Promise<void> }>;
let book: Awaited<ReturnType<typeof importSample1Book>>;
let bodies: string[];
let beforeSend: () => void;
let evidence: BackgroundLearningMemoryVersion['evidence'];
let synthesisRunId: string;
const budget = { maxPasses: 2, totalTokens: 40_000, perPassTokens: 20_000 };
const allowed = ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find((entry) => entry.route === 'opencode-go')!;
const runtime = { scope: 'ordinary-production' as const, nativeFetch: transport as unknown as typeof fetch };
const policy = () => store.baselineAnalysisLedger.launch.policy!;
let credentialReference: () => string;
const secretResolver = { resolve: async () => { beforeSend(); return 'synthetic-memory-placeholder'; } };
const host = () => store.backgroundLearning.host;

async function transport(_url: string, init: { body: string }): Promise<Response> {
  bodies.push(init.body);
  const body = JSON.parse(init.body) as { model: string; stream?: boolean; messages: Array<{ role: string; content: string }> };
  const message = body.messages.findLast((entry) => entry.role === 'user')!.content;
  const header = parseReviewCategoryUnitMessageHeader(message);
  const line = message.split('\n').map((text) => /^\[([1-9][0-9]*)\] \[blk_[0-9a-f]{24}\] \(paragraph\) (.{10,80})$/u.exec(text)).find((match) => match != null);
  const content = header !== null ? JSON.stringify({ schema: 'ai7.editorial-review.unit-result/2', unitOrdinal: header.ordinal, findings: header.ordinal !== 1 || line == null ? []
    : [{ quote: line[2], blockOrdinal: Number(line[1]), severity: 'should', note: '合成同类修改建议。', replacement: `${line[2]}合成` }] })
    : message.includes('【当前稿件】') ? AUTHORED_REGENERATION_ANSWER : message.includes('【所选文字】') ? AUTHORED_POLISH_ANSWER : message.includes(SCOPED_EDIT_JOURNEY_INSTRUCTION) ? SCOPED_EDIT_AUTHORED_ANSWER : '合成回答。';
  if (body.stream !== true) return Response.json({ model: body.model, choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 40, completion_tokens: 20 } });
  const events = [{ choices: [{ index: 0, delta: { content } }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }, { choices: [], usage: { prompt_tokens: 40, completion_tokens: 20 } }];
  return new Response(`${events.map((entry) => `data: ${JSON.stringify({ model: body.model, ...entry })}\n\n`).join('')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
}
/** The memory lines of one captured request, as its system instruction carries them. */
const memoryLines = (body: string) => (JSON.parse(body) as { messages: Array<{ content: string }> }).messages[0]!.content.split('\n').filter((line) => line.startsWith('- ['));

/** The v40 launch with both learning roles on the first route; `fast` gives 润色 another channel and model. */
function bindLaunch(fast?: { route: 'deepseek-open-platform'; model: string }): void {
  const connection = store.getModelServiceRouteConnection(allowed.route) ?? store.saveModelServiceConnection('合成记忆请求连接', null, 'ready', allowed.route);
  store.selectModelServiceRoute(allowed.route);
  const pro = { ...allowed, credentialReference: connection.credentialReference, reasoningEffort: 'high' };
  const flash = { ...pro, model: 'deepseek-v4-flash', reasoningEffort: 'low' };
  const foreground = fast === undefined ? pro : { ...ORDINARY_PRODUCTION_FAST_ALLOWED_BINDINGS.find(({ route }) => route === fast.route)!, model: fast.model,
    credentialReference: store.saveModelServiceConnection('合成第二连接', null, 'ready', fast.route).credentialReference };
  credentialReference = () => foreground.credentialReference;
  store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production',
    policy: resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', pro, foreground, { pro, flash }),
    learningBinding: (role) => ({ ...(role === 'underlying-flash' ? flash : pro), scope: 'ordinary-production', runBudgetCeiling: 'unset' }),
    live: { ...pro, scope: 'ordinary-production', runBudgetCeiling: 'unset' } });
}
/** One editor decision admitted for every Book: the real source behind each memory below. */
function decideOnce(): typeof evidence {
  const { revisionId, blocks, journalSequence } = store.getManuscriptWindow(book.manuscriptId, book.branchId, null);
  const block = blocks.find((entry) => entry.kind === 'paragraph' && graphemesOf(entry.text).length > 8)!;
  const base = { manuscriptId: book.manuscriptId, branchId: book.branchId, windowStartBlockId: blocks[0]!.blockId };
  store.createEditorialMark({ ...base, clientMarkId: randomUUID(), baseRevisionId: revisionId, expectedJournalSequence: journalSequence, blockId: block.blockId,
    baseBlockDigest: block.digest, fromGrapheme: 0, toGrapheme: 2, selectedText: graphemesOf(block.text).slice(0, 2).join(''), kind: 'change-suggestion',
    highlightColor: null, body: '', proposedText: '校样', rationale: '校样' });
  const db = host().authority;
  const markId = String(db.prepare('SELECT mark_id FROM editorial_marks ORDER BY rowid DESC LIMIT 1').get()!.mark_id);
  store.recordChangeSuggestionDecision({ ...base, markId, clientDecisionId: randomUUID(), disposition: 'rejected', editedText: null, reason: '编者已定' });
  const eventKey = String(db.prepare('SELECT event_key FROM learning_material_events ORDER BY rowid DESC LIMIT 1').get()!.event_key);
  const material = store.inspectLearningMaterial(book.bookId, readLearningMaterialEvent(db, eventKey)!.version.materials[0]!.materialKey);
  store.decideLearningMaterial({ bookId: book.bookId, materialKey: material.materialKey, materialDigest: material.digest, expectedDecisions: material.decisions, choice: 'house', note: null });
  return [{ eventKey, version: readLearningMaterialEvent(db, eventKey)!.version.version, weight: 'supporting' }];
}
/** Records rules the learning agent activated, the first one the most recent. */
function remember(rules: readonly string[], rule: Rule = {}): BackgroundLearningMemoryVersion[] {
  const versions = rules.map((text, index): BackgroundLearningMemoryVersion => ({ schema: 'ai7.global-editorial-memory/3', itemId: randomUUID(), versionId: randomUUID(),
    ordinal: 1, previousVersionId: null, rule: text, conditions: [], exceptions: [], scope: { kind: 'house' }, editorialDimension: 'typos-and-usage', operationalScope: 'ordinary-production',
    origin: 'automatic', state: 'active', synthesisRunId, recordedAt: new Date(Date.UTC(2026, 11, 1) - index * 1_000).toISOString(),
    basis: { kind: 'behaviour', independentEvents: 5, eligibleBooks: 2 }, evidence, ...rule } as BackgroundLearningMemoryVersion));
  host().transaction(host().authority, () => versions.forEach((version) => recordBackgroundMemoryVersion(host().authority, version)));
  return versions;
}
const prefer = (text: string, scope: { kind: 'house' } | { kind: 'book'; bookId: string } = { kind: 'house' }) =>
  store.recordLearningSupervision({ operation: 'create', targets: [], scope, categoryId: 'typos-and-usage', text, effect: 'guide' });

beforeEach(async () => {
  roots = await createSeededServiceTestRoots('ai7-memory-payloads-');
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  governor = new ModelRequestGovernor(); owners = []; bodies = []; beforeSend = () => {};
  book = await importSample1Book(store, roots.codeRoot, '合成记忆请求');
  await pinEditorialWorkspaceProfileRevision2(store, book.bookId);
  bindLaunch();
});
afterEach(async () => {
  for (const owner of owners) await owner.dispose();
  governor.close(); await governor.whenIdle(); store?.close(); await roots?.dispose();
});

const use = (runId: string) => [...inspectMemoryUse(host().authority, { runId }).versionIds].sort();

/** One category review, prepared and, unless told otherwise, authorized; `drive` runs it to its end. */
function review(bookId = book.bookId, authorized = true) {
  const owner = new BaselineAnalysisExecutionOwner({ requestGovernor: governor, ledger: store.baselineAnalysisLedger, launchPolicy: policy(), fixture: null, secretResolver,
    production: runtime, productionPolicyFor: (binding) => resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', binding),
    influenceGuard: (id) => store.learningInfluenceGuard(id) });
  owners.push(owner);
  let work = store.createReviewRunPreparationWork(bookId, ['typos-and-usage'], { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, policy());
  while (!work.done) work = store.advanceReviewRunPreparationWork(work.workId!);
  const { reviewRunId, categories } = work.projection!.run!;
  const { taskIntentId, planEnvelopeDigest } = categories.find(({ categoryId }) => categoryId === 'typos-and-usage')!;
  const authorize = () => store.authorizeReviewRun(bookId, reviewRunId, [{ categoryId: 'typos-and-usage', planEnvelopeDigest: planEnvelopeDigest! }]);
  if (authorized) authorize();
  return { reviewRunId, authorize, taskIntentId: taskIntentId!, drive: () => new ReviewRunDriver(store.reviewRunDriveSteps, owner).drive(reviewRunId) };
}
const units = () => bodies.filter((body) => parseReviewCategoryUnitMessageHeader((JSON.parse(body) as { messages: Array<{ content: string }> }).messages[1]!.content) !== null);

/** Accepts one suggestion and returns the event the decision made, as evidence would name it. */
function accepted(markId: string, bookUnderReview = book): BackgroundLearningMemoryVersion['evidence'][number] {
  store.recordChangeSuggestionDecision({ manuscriptId: bookUnderReview.manuscriptId, branchId: bookUnderReview.branchId, windowStartBlockId: store.getManuscriptWindow(bookUnderReview.manuscriptId, bookUnderReview.branchId, null).blocks[0]!.blockId, markId,
    clientDecisionId: randomUUID(), disposition: 'accepted-with-edit', editedText: '合成改定', reason: null });
  return lastEvent();
}
function lastEvent(): BackgroundLearningMemoryVersion['evidence'][number] {
  const row = host().authority.prepare('SELECT event_key, version FROM learning_material_event_versions ORDER BY rowid DESC LIMIT 1').get()!;
  return { eventKey: String(row.event_key), version: Number(row.version), weight: 'supporting' };
}

describe('requests with pre-existing memory history', () => {
beforeEach(() => {
  evidence = decideOnce();
  const { controlEntries, offer } = store.backgroundLearning.inspect();
  store.backgroundLearning.authorize({ expectedEntries: controlEntries, offerDigest: offer!.digest, budget });
  // A real, never sent pass is what every automatic memory names as its origin.
  const view = store.getManuscriptWindow(book.manuscriptId, book.branchId, null);
  store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: book.manuscriptId, branchId: book.branchId, baseRevisionId: view.revisionId, blockId: view.blocks[0]!.blockId,
    windowStartBlockId: view.blocks[0]!.blockId, baseBlockDigest: view.blocks[0]!.digest, expectedJournalSequence: view.journalSequence, fromGrapheme: 0, toGrapheme: 0, insertText: '校' });
  const signal = store.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 }).signals.find(({ kind }) => kind === 'manual-edit-journal')!;
  synthesisRunId = new BackgroundLearning(host(), ['v40']).start(({ entryId }) => host().baselineAnalysis.startCuration(
    store.prepareLearningCuration(book.bookId, [signal.signalId]), { entryId, envelope: curationEnvelope(host(), budget)! }).runRecordId, Date.now() + 25 * 3_600_000)!;
  store.backgroundLearning.recover();
});
function fastRequests(): FastRoleRequests {
  const owner = new FastRoleExecutionOwner({ requestGovernor: governor, fixture: null, live: productionFastRoleRoutes(runtime, policy, () => credentialReference(), secretResolver) });
  owners.push(owner);
  return new FastRoleRequests(owner, store);
}
/** 润色这段 once, through its real owner: the task it was and how it settled. */
async function polish() {
  const fast = fastRequests();
  const { taskId } = fast.polish(book.bookId, { selection: polishSelectionOf(store, book) });
  await fast.settled();
  const settled = fast.inspect(book.bookId, taskId);
  if (settled.kind !== 'editorial-polish') throw new Error('Expected the polish request');
  return settled.polish;
}
it('sends the twenty most relevant whole rules of a large mixed library and records exactly those versions', async () => {
  // Twelve editor rules of 1,300 characters and seventy automatic ones: far past 64 lines, 6,000 characters and 1,200 a request.
  const own = Array.from({ length: 12 }, (_, index) => `编者${index}${'留'.repeat(1_300)}`);
  for (const text of own) prefer(text);
  const here = remember(['本书规则一', '本书规则二'], { scope: { kind: 'book', bookId: book.bookId }, conditions: ['对白'], exceptions: ['引文', '诗句'] });
  const other = await importSample1Book(store, roots.codeRoot, '合成另一本书');
  remember(['另一本书的规则'], { scope: { kind: 'book', bookId: other.bookId } });
  const house = remember(Array.from({ length: 70 }, (_, index) => `全社规则${index}${'用'.repeat(200)}`));
  const settled = await polish();
  expect(settled.state).toBe('suggested');
  expect(bodies).toHaveLength(1);
  const lines = memoryLines(bodies[0]!);
  expect(lines.slice(0, 12).sort()).toEqual(own.map((text) => `- [编辑规则·本社·typos-and-usage] ${text}`).sort());
  expect(lines.slice(12)).toEqual([...here.map(({ rule }) => `- [自动归纳·本书·typos-and-usage] ${rule}（适用条件：对白；例外：引文、诗句）`),
    ...house.slice(0, 6).map(({ rule }) => `- [自动归纳·本社·typos-and-usage] ${rule}`)]);
  // Neither another Book's rule nor any source, basis or identity behind a rule leaves the device.
  expect(bodies[0]).not.toMatch(/另一本书的规则|编者已定|independentEvents|eligibleBooks/u);
  for (const { itemId, versionId } of [...here, ...house]) expect(bodies[0]!.includes(itemId) || bodies[0]!.includes(versionId)).toBe(false);
  const published = store.inspectHouseReviewPreference().current!.versionId;
  const carried = [...here, ...house.slice(0, 6)];
  expect(use(settled.taskId)).toEqual([published, ...carried.map(({ versionId }) => versionId)].sort());
  // Accepting the suggestion those rules shaped is no new evidence for them; it still is for a rule the request left out.
  const { manuscriptId, branchId } = book;
  const { windowStartBlockId } = polishSelectionOf(store, book);
  store.recordChangeSuggestionDecision({ manuscriptId, branchId, windowStartBlockId, markId: settled.markIds[0]!, clientDecisionId: randomUUID(),
    disposition: 'accepted-with-edit', editedText: '合成改定', reason: null });
  const id = String(host().authority.prepare('SELECT decision_id FROM proposal_item_decisions ORDER BY rowid DESC LIMIT 1').get()!.decision_id);
  expect(carried.every(({ itemId }) => decisionCarriedMemory(host().authority, { kind: 'proposal-decision', id }, itemId))).toBe(true);
  expect(decisionCarriedMemory(host().authority, { kind: 'proposal-decision', id }, house[6]!.itemId)).toBe(false);
});

it('drops whole rules only for the bound model\'s real context, and records the ones that went', async () => {
  // Twenty rules of 24,000 characters are more than this model's declared context holds under the byte bound.
  bindLaunch({ route: 'deepseek-open-platform', model: 'deepseek-flash' });
  const rules = remember(Array.from({ length: 20 }, (_, index) => `长规则${index}${'用'.repeat(24_000)}`));
  const settled = await polish();
  const context = modelProfileFor('deepseek-open-platform', 'deepseek-flash')!.context.tokens!;
  const lines = memoryLines(bodies[0]!);
  expect(lines.length).toBeGreaterThan(0);
  expect(lines.length).toBeLessThan(20);
  expect(lines).toEqual(rules.slice(0, lines.length).map(({ rule }) => `- [自动归纳·本社·typos-and-usage] ${rule}`));
  expect(Buffer.byteLength(lines.join('\n'), 'utf8')).toBeLessThan(context);
  expect(Buffer.byteLength([...lines, rules[lines.length]!.rule].join('\n'), 'utf8')).toBeGreaterThan(context - 12_000);
  expect(use(settled.taskId)).toEqual(rules.slice(0, lines.length).map(({ versionId }) => versionId).sort());
});

it.each(['freeze', 'deactivate', 'retire', 'edit'] as const)('sends nothing once a rule the request carries is changed before dispatch (%s)', async (action) => {
  const [memory] = remember(['统一连接词']);
  beforeSend = () => { changeMemory(host(), { itemId: memory!.itemId, expectedVersionId: memory!.versionId,
    ...(action === 'edit' ? { action, rule: '统一连接词位置', conditions: [], exceptions: [] } : { action }) }); };
  expect((await polish()).state).toBe('failed');
  expect(bodies).toEqual([]);
  beforeSend = () => {};
  await polish();
  expect(memoryLines(bodies[0]!)).toEqual(action === 'edit' ? ['- [typos-and-usage] 统一连接词位置'] : []);
});

it('rechecks its source, its Book and the learning switch at dispatch, and lets an unrelated new rule pass', async () => {
  remember(['统一连接词']);
  const entries = () => store.backgroundLearning.inspect().controlEntries;
  beforeSend = () => { beforeSend = () => {}; remember(['后来的规则']); };
  expect((await polish()).state).toBe('suggested');
  expect(memoryLines(bodies[0]!)).toEqual(['- [自动归纳·本社·typos-and-usage] 统一连接词']);
  beforeSend = () => { store.changeEditorialLearning({ kind: 'book', bookId: book.bookId, excluded: true, expectedEntries: entries() }); };
  expect((await polish()).state).toBe('failed');
  beforeSend = () => {};
  await polish();
  expect(memoryLines(bodies[1]!)).toEqual([]);
  store.changeEditorialLearning({ kind: 'book', bookId: book.bookId, excluded: false, expectedEntries: entries() });
  // Nothing lost to a withdrawal comes back by itself; what is learned again is used, and stops with the switch.
  evidence = evidence.map(({ eventKey, weight }) => ({ eventKey, weight, version: readLearningMaterialEvent(host().authority, eventKey)!.version.version }));
  remember(['统一连接词']);
  beforeSend = () => { store.changeEditorialLearning({ kind: 'switch', enabled: false, expectedEntries: entries() }); };
  expect((await polish()).state).toBe('failed');
  expect(bodies).toHaveLength(2);
});

it('gives a Book-less AI 助手 question the house rules alone and records them on its attempt', async () => {
  prefer('全社由编者定的规则'); prefer('只属本书的编者规则', { kind: 'book', bookId: book.bookId });
  const [memory] = remember(['统一连接词']);
  remember(['只属本书的规则'], { scope: { kind: 'book', bookId: book.bookId } });
  const owner = new DialogueExecutionOwner({ requestGovernor: governor, records: store, fixture: null, sessionLogRoot: store.harnessSessionLogRoot,
    live: productionDialogueRoute(runtime, policy, credentialReference, secretResolver) });
  owners.push(owner);
  const question = { kind: 'ask' as const, question: '怎样统一用语？', sources: [] };
  const { dialogueId } = startGlobalAgentTurn(store, owner, policy, question, prepareGlobalAgentDisclosure(store, owner, policy(), question).sha256);
  const attempt = () => store.inspectGlobalAgentDialogue(dialogueId, (id) => owner.liveText(id)).attempts[0]!;
  await vi.waitFor(() => expect(attempt().state).toBe('completed'), 15_000);
  expect(memoryLines(bodies[0]!)).toEqual(['- [编辑规则·本社·typos-and-usage] 全社由编者定的规则', '- [自动归纳·本社·typos-and-usage] 统一连接词']);
  expect(use(attempt().attemptId)).toEqual([store.inspectHouseReviewPreference().current!.versionId, memory!.versionId].sort());
});

it('switches between polish, a review with a Book exception and another Book without rewriting ordinary advice', async () => {
  const other = await importSample1Book(store, roots.codeRoot, '合成未设例外');
  await pinEditorialWorkspaceProfileRevision2(store, other.bookId);
  const [memory] = remember(['合成公共参考']);
  prefer('合成本书确认例外', { kind: 'book', bookId: book.bookId });
  prefer('合成本社参考');
  store.recordLearningSupervision({ operation: 'create', targets: [], scope: { kind: 'book', bookId: other.bookId },
    text: '合成无关维度', categoryId: 'plot-consistency', effect: 'guide' });
  const published = store.inspectHouseReviewPreference().current!;
  const normal = '- [自动归纳·本社·typos-and-usage] 合成公共参考';
  const polished = await polish();
  expect(memoryLines(bodies[0]!)).toEqual(['- [编辑规则·本书·typos-and-usage] 合成本书确认例外',
    '- [编辑规则·本社·typos-and-usage] 合成本社参考', normal]);
  expect(use(polished.taskId)).toEqual([published.versionId, memory!.versionId].sort());
  for (const current of [book, other, book]) {
    bodies = [];
    const run = review(current.bookId);
    await run.drive();
    const sent = units();
    expect(sent.length).toBeGreaterThan(1);
    for (const body of sent) {
      const lines = memoryLines(body).filter(line => line.includes('合成'));
      expect(body.includes('合成无关维度')).toBe(false);
      if (current === book) {
        const index = published.lines.findIndex(line => line.text === '合成本书确认例外');
        expect(lines[0]).toBe(`- [编辑规则·本书·typos-and-usage] 合成本书确认例外（v${published.ordinal} 第${index + 1}条）`);
        expect(lines).toContain(normal + '（v1 第1条）');
      } else {
        expect(body.includes('合成本书确认例外')).toBe(false);
        expect(lines).toEqual(['- [typos-and-usage] 合成本社参考', normal]);
      }
    }
    expect(use(run.reviewRunId)).toEqual([published.versionId, memory!.versionId].sort());
  }
  bodies = [];
  await polish();
  expect(memoryLines(bodies[0]!)).toContain(normal);
});

it('carries one joint twenty in every request of a category review, its house pin and its plan together', async () => {
  for (let index = 0; index < 14; index += 1) prefer(`编者规则${index}`);
  const memories = remember(Array.from({ length: 30 }, (_, index) => `全社规则${index}`));
  remember(['无关维度的规则'], { editorialDimension: 'plot-consistency' });
  const { reviewRunId, drive } = review();
  expect(use(reviewRunId)).toEqual([]);
  // A rule learned after the plan was frozen changes nothing it carries.
  remember(['后来的规则']);
  await drive();
  expect(units().length).toBeGreaterThan(1);
  for (const body of units()) {
    const { content } = (JSON.parse(body) as { messages: Array<{ content: string }> }).messages[0]!;
    expect(content.match(/编者规则\d+/gu)).toHaveLength(14);
    expect(content.match(/全社规则\d+/gu)).toEqual(memories.slice(0, 6).map(({ rule }) => rule));
    expect(content).not.toMatch(/无关维度的规则|后来的规则/u);
  }
  const expected = [store.inspectHouseReviewPreference().current!.versionId, ...memories.slice(0, 6).map(({ versionId }) => versionId)].sort();
  expect(use(reviewRunId)).toEqual(expected);
  const finding = store.inspectReviewWorkspace(book.bookId, reviewRunId).run!.findings[0]!;
  store.recordChangeSuggestionDecision({ manuscriptId: book.manuscriptId, branchId: book.branchId, windowStartBlockId: finding.blockId, markId: finding.markId!,
    clientDecisionId: randomUUID(), disposition: 'accepted-with-edit', editedText: '合成改定', reason: null });
  const id = String(host().authority.prepare('SELECT decision_id FROM proposal_item_decisions ORDER BY rowid DESC LIMIT 1').get()!.decision_id);
  expect(memories.slice(0, 7).map(({ itemId }) => decisionCarriedMemory(host().authority, { kind: 'proposal-decision', id }, itemId))).toEqual([true, true, true, true, true, true, false]);
}, 60_000);

it('runs the standard review on an automatic rule alone, and stops an authorized one whose rule is withdrawn before it sends', async () => {
  const [memory] = remember(['统一连接词']);
  const first = review();
  await first.drive();
  const sent = units();
  expect(sent.length).toBeGreaterThan(1);
  expect(sent.every((body) => memoryLines(body).includes('- [自动归纳·本社·typos-and-usage] 统一连接词'))).toBe(true);
  expect(use(first.reviewRunId)).toEqual([memory!.versionId]);
  const lastReview = () => inspectMemory(host(), { bookId: null }).provenance.find(({ itemId }) => itemId === memory!.itemId)!.lastReview;
  expect(lastReview()).toMatchObject({ title: '合成记忆请求', carried: true });
  const total = bodies.length;
  const second = review();
  changeMemory(host(), { itemId: memory!.itemId, expectedVersionId: memory!.versionId, action: 'deactivate' });
  await second.drive();
  expect(bodies).toHaveLength(total);
  expect(use(second.reviewRunId)).toEqual([]);
  // The second review sent nothing, so the first is still the latest that carried anything; a third goes without the rule.
  expect(lastReview()).toMatchObject({ carried: true });
  await review().drive();
  expect(lastReview()).toMatchObject({ carried: false });
}, 60_000);

/** Turns learning off, or leaves this Book out of it, as the editor would. */
const stopLearning = (kind: 'switch' | 'book') => store.changeEditorialLearning({ ...(kind === 'switch' ? { kind, enabled: false } : { kind, bookId: book.bookId, excluded: true }),
  expectedEntries: store.backgroundLearning.inspect().controlEntries });
/** Both stop a Run in words of their own; a Run already stopped refuses to go on. */
const driven = async (run: ReturnType<typeof review>) => {
  const refused = await (async () => run.drive())().then(() => null, (error: { code?: string }) => error.code);
  return { refused, state: store.inspectReviewWorkspace(book.bookId, run.reviewRunId).run!.categories.find(({ categoryId }) => categoryId === 'typos-and-usage')!.state };
};

// The frozen plan is checked against its own contract (#1928), so what holds now has to be read where it is used.
it.each(['switch', 'book'] as const)('holds a frozen repeat review to today\'s learning settings when it starts, goes on and writes (%s)', async (kind) => {
  remember(['统一连接词']);
  const first = review();
  await first.drive();
  const [approved, prepared] = [review(), review(book.bookId, false)];
  for (const { taskIntentId } of [approved, prepared]) expect(host().authority.prepare("SELECT 1 FROM analysis_plan_records WHERE task_intent_id = ? AND component = 'reuse-plan'").get(taskIntentId)).toBeDefined();
  stopLearning(kind);
  const total = bodies.length;
  const { blockId, markId } = store.inspectReviewWorkspace(book.bookId, first.reviewRunId).run!.findings[0]!;
  const digest = () => store.getManuscriptWindow(book.manuscriptId, book.branchId, null).workingDigest, untouched = digest();
  expect(() => store.applyChangeSuggestion({ manuscriptId: book.manuscriptId, branchId: book.branchId, windowStartBlockId: blockId, markId: markId!, clientEffectId: randomUUID(),
    interaction: 'accept-and-apply', editedText: null, reason: null })).toThrowError(expect.objectContaining({ code: 'REVIEW_CONSTRAINT_CHANGED' }));
  expect(digest()).toBe(untouched);
  expect(await driven(approved)).toEqual({ refused: null, state: 'interrupted' });
  expect(await driven(approved)).toEqual({ refused: 'REVIEW_RUN_STOPPED', state: 'interrupted' });
  expect(prepared.authorize).toThrowError(expect.objectContaining({ code: 'REVIEW_PLAN_CHANGED' }));
  expect(bodies).toHaveLength(total);
  await review().drive();
  expect(bodies.length).toBeGreaterThan(total);
  expect(bodies.slice(total).some((body) => body.includes('统一连接词'))).toBe(false);
}, 60_000);

it.each(['switch', 'book'] as const)('stops a running review between requests once learning no longer covers it, and does not go on (%s)', async (kind) => {
  remember(['统一连接词']);
  const run = review();
  let asked = 0;
  // Three requests run at a time; the fifth is the first that can see the change after others were answered.
  beforeSend = () => { asked += 1; if (asked === 5) stopLearning(kind); };
  expect(await driven(run)).toEqual({ refused: null, state: 'interrupted' });
  const sent = bodies.length;
  expect(sent).toBeGreaterThan(0);
  expect(sent).toBeLessThan(asked);
  expect(await driven(run)).toEqual({ refused: 'REVIEW_RUN_STOPPED', state: 'interrupted' });
  expect(bodies).toHaveLength(sent);
}, 60_000);

async function askOnSelection(): Promise<string> {
  const owner = new DialogueExecutionOwner({ requestGovernor: governor, records: store, fixture: null, sessionLogRoot: store.harnessSessionLogRoot,
    live: productionDialogueRoute(runtime, policy, () => credentialReference(), secretResolver) });
  owners.push(owner);
  const turn = store.askAboutSelection(book.bookId, { selection: polishSelectionOf(store, book), question: '怎样统一用语？' });
  owner.begin(turn);
  const attempt = () => store.inspectDialogue(book.bookId, turn.dialogueId, 0, (id) => owner.liveText(id)).attempts[0]!;
  await vi.waitFor(() => expect(attempt().state).toBe('completed'), 15_000);
  expect(use(attempt().attemptId)).toHaveLength(1);
  return store.convertDialogueToChangeSuggestion(book.bookId, { dialogueId: turn.dialogueId, attemptId: attempt().attemptId, proposedText: '合成改写', rationale: '合成理由' }).markId;
}

it('never counts an accepted suggestion for a rule its own request carried, whatever made it, and keeps independent evidence', async () => {
  const scope = { kind: 'book' as const, bookId: book.bookId };
  const independent = accepted((await polish()).markIds[0]!);
  const [memory] = remember(['统一连接词'], { scope });
  const unrelated = { ...memory!, itemId: randomUUID() };
  const quick = accepted((await polish()).markIds[0]!);
  const dialogue = accepted(await askOnSelection());
  const { reviewRunId, drive } = review();
  await drive();
  const plan = accepted(store.inspectReviewWorkspace(book.bookId, reviewRunId).run!.findings[0]!.markId!);
  const fast = fastRequests();
  const { requestId } = fast.scopedEdit(book.bookId, scopedEditJourneyInput(store, book, store.inspectAiEditLocks({ manuscriptId: book.manuscriptId, branchId: book.branchId }).digest));
  await fast.settled();
  expect(fast.inspectScopedEdit(book.bookId, requestId).state).toBe('applied');
  const scoped = lastEvent();
  const refs = [independent, quick, dialogue, plan, scoped];
  expect(new Set(refs.map(({ eventKey }) => eventKey)).size).toBe(5);
  const counted = (item: BackgroundLearningMemoryVersion) => evidenceFor(host(), item, refs, item.itemId).map(({ ref }) => ref.eventKey);
  expect(counted(memory!)).toEqual([independent.eventKey]);
  expect(counted(unrelated)).toEqual(refs.map(({ eventKey }) => eventKey).sort());
  // Correcting what the rule led to still speaks against it.
  expect(evidenceFor(host(), memory!, [{ ...plan, weight: 'opposing' }], memory!.itemId)).toHaveLength(1);
}, 60_000);

it('shares the answer between two reviews whose findings one decision settles, and a withdrawn acceptance counts for nothing', async () => {
  const [memory] = remember(['统一连接词'], { scope: { kind: 'book', bookId: book.bookId } });
  const carried = review();
  await carried.drive();
  changeMemory(host(), { itemId: memory!.itemId, expectedVersionId: memory!.versionId, action: 'deactivate' });
  const without = review();
  await without.drive();
  const marks = [carried, without].map(({ reviewRunId }) => store.inspectReviewWorkspace(book.bookId, reviewRunId).run!.findings[0]!.markId!);
  expect(marks[1]).toBe(marks[0]);
  expect(use(without.reviewRunId)).toEqual([]);
  accepted(marks[0]!);
  const unrelated = { ...memory!, itemId: randomUUID() };
  const counted = (item: BackgroundLearningMemoryVersion) => {
    const refs = host().authority.prepare(`SELECT e.event_key, max(v.version) AS version FROM learning_material_events e JOIN learning_material_event_versions v USING (event_key)
      WHERE e.kind = 'review-finding' GROUP BY e.event_key`).all().map((row) => ({ eventKey: String(row.event_key), version: Number(row.version), weight: 'supporting' as const }));
    return evidenceFor(host(), item, refs, item.itemId);
  };
  expect(counted(unrelated)).toHaveLength(2);
  expect(counted(memory!)).toEqual([]);
  store.recordChangeSuggestionDecision({ manuscriptId: book.manuscriptId, branchId: book.branchId, windowStartBlockId: store.getManuscriptWindow(book.manuscriptId, book.branchId, null).blocks[0]!.blockId,
    markId: marks[0]!, clientDecisionId: randomUUID(), disposition: 'withdrawn', editedText: null, reason: null });
  expect(counted(unrelated)).toEqual([]);
}, 60_000);

it('answers the memory-use question for known runs only', () => {
  expect(() => use('not-a-run')).toThrow('任务标识无效');
  expect(() => use(randomUUID())).toThrow('没有这次任务的记录');
});

function conflictRequest() {
  const { markId } = constructSample1Conflict(store, book);
  const conflict = conflictOf(store, book, markId);
  const binding = { manuscriptId: book.manuscriptId, branchId: book.branchId, markId, basisDigest: conflict.basisDigest };
  const fast = fastRequests();
  const regenerate = async () => {
    const { requestId } = fast.regenerate({ ...binding, unitIndex: conflictUnitIndex(conflict) });
    await fast.settled();
    return requestId;
  };
  return { binding, regenerate, unitIndex: conflictUnitIndex(conflict), draft: () => conflictOf(store, book, markId).draft };
}

it('pins the regenerated request and excludes its accepted edit only for the memory it carried', async () => {
  const { binding, regenerate, draft } = conflictRequest();
  const [first] = remember(['第一条']);
  const original = await regenerate();
  expect(memoryLines(bodies[0]!)).toEqual(['- [自动归纳·本社·typos-and-usage] 第一条']);
  expect(draft()).not.toBeNull();
  expect(use(original)).toEqual([first!.versionId]);
  changeMemory(host(), { itemId: first!.itemId, expectedVersionId: first!.versionId, action: 'deactivate' });
  const [second] = remember(['第二条']);
  const replacement = await regenerate();
  expect(memoryLines(bodies[1]!)).toEqual(['- [自动归纳·本社·typos-and-usage] 第二条']);
  const ordinal = draft()!.ordinal;
  const resolved = store.resolveProposalConflict({ ...binding, outcome: 'new-version', draftOrdinal: ordinal });
  const ref = accepted(resolved.newMarkId!);
  store.close();
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  bindLaunch();
  expect(use(original)).toEqual([first!.versionId]);
  expect(use(replacement)).toEqual([second!.versionId]);
  const decision = readLearningMaterialEvent(host().authority, ref.eventKey)!.version.finalDecision!.decision;
  expect(decisionCarriedMemory(host().authority, decision, second!.itemId)).toBe(true);
  expect(decisionCarriedMemory(host().authority, decision, first!.itemId)).toBe(false);
});

it('stops a revoked regeneration before transmission and records the next memory-free request', async () => {
  const { regenerate, draft } = conflictRequest();
  const [memory] = remember(['撤回规则']);
  beforeSend = () => { changeMemory(host(), { itemId: memory!.itemId, expectedVersionId: memory!.versionId, action: 'deactivate' }); };
  const stopped = await regenerate();
  expect(bodies).toHaveLength(0);
  expect(draft()).toBeNull();
  expect(() => use(stopped)).toThrow('没有这次任务的记录');
  beforeSend = () => {};
  expect(use(await regenerate())).toEqual([]);
  expect(memoryLines(bodies[0]!)).toEqual([]);
});

it.each([true, false])('uses the chosen draft through edits and drops discarded units (discarded=%s)', async (discard) => {
  const { binding, regenerate, unitIndex, draft } = conflictRequest();
  const [memory] = remember(['记忆来源'], { scope: { kind: 'book', bookId: book.bookId } });
  await regenerate();
  const units = [...draft()!.resolutions];
  if (discard) {
    units[unitIndex] = { resolution: 'proposed', text: null };
    store.saveProposalConflictDraft({ ...binding, units });
  }
  units[unitIndex] = { resolution: 'edited', text: '手动修订' };
  const chosen = store.saveProposalConflictDraft({ ...binding, units }).draft;
  changeMemory(host(), { itemId: memory!.itemId, expectedVersionId: memory!.versionId, action: 'deactivate' });
  await regenerate();
  expect(draft()!.ordinal).toBeGreaterThan(chosen.ordinal);
  const resolved = store.resolveProposalConflict({ ...binding, outcome: 'new-version', draftOrdinal: chosen.ordinal });
  const ref = accepted(resolved.newMarkId!);
  const counted = (itemId: string) => evidenceFor(host(), memory!, [ref], itemId);
  expect(counted(randomUUID())).toHaveLength(1);
  expect(counted(memory!.itemId)).toHaveLength(discard ? 1 : 0);
});
});

// S5 starts without a recorded memory or an artificial pass. Only the transport supplies synthetic answers.
const rule = '统一检查句末标点的使用规范';
const request = '以后全社统一处理，合成问句标志';
const dimension = 'typos-and-usage';

function reply(content: unknown): Response {
  return Response.json({ choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 40, completion_tokens: 20 } });
}

function admitDecision(eventKey: string, bookId: string, choice: 'house' | 'excluded') {
  const latest = () => readLearningMaterialEvent(host().authority, eventKey)!.version;
  const key = latest().materials.find(m => m.materialKey.startsWith('proposal-decision:'))!.materialKey;
  const material = store.inspectLearningMaterial(bookId, key);
  store.decideLearningMaterial({ bookId, materialKey: key, materialDigest: material.digest,
    expectedDecisions: material.decisions, choice, note: null });
  return { eventKey, version: latest().version, weight: 'supporting' as const };
}

async function markedDecision() {
  const { reviewRunId, drive } = review();
  await drive();
  const finding = store.inspectReviewWorkspace(book.bookId, reviewRunId).run!.findings[0]!;
  const card = { reviewRunId, findingId: finding.findingId };
  const models: string[] = [];
  const result = await store.findingDialogue.follow({ ...card, question: request, basedOnRevisionId: null, clientCommandId: randomUUID() },
    async (binding, message, before) => {
      const current = () => store.getModelServiceRouteConnection(allowed.route);
      const generation = current()!.credentialUpdatedAt;
      const live = productionFastRoleRoutes({ scope: 'ordinary-production', nativeFetch: async (_, init) => {
        const body = JSON.parse(String(init?.body));
        if (!JSON.stringify(body.messages).includes(request)) throw new Error('Missing editor question');
        models.push(body.model);
        return reply({ answer: '合成答复标志', revision: { observation: '合成修正标志', replacement: '合成替换标志' } });
      } }, () => resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', binding, null),
      () => binding.credentialReference, secretResolver, (ref, route) => current()?.credentialReference === ref &&
        current()?.credentialOperationState === 'ready' && route.profile.endpoint === binding.endpoint && route.modelProfile.model === binding.model,
      () => current()?.credentialUpdatedAt ?? null, () => binding.reasoningEffort);
      const owner = new FastRoleExecutionOwner({ fixture: null, requestGovernor: governor, live,
        findingBeforeSend: () => before(() => current()?.credentialUpdatedAt === generation) });
      owners.push(owner);
      return owner.ask('review-finding-dialogue', message, 'review-finding-dialogue');
    });
  expect(models).toEqual([JSON.parse(units()[0]!).model]);
  expect(result.revisions.length).toBe(1);
  const target = { kind: 'revision' as const, revisionId: result.revisions[0]!.revisionId };
  expect(store.findingDialogue.remember({ ...card, target }).state).toBe('recorded');
  expect(store.findingDialogue.remember({ ...card, target }).state).toBe('already-recorded');
  const { eventKey } = accepted(finding.markId!);
  const latest = () => readLearningMaterialEvent(host().authority, eventKey)!.version;
  expect(latest().finalDecision?.kind).toBe('accepted-with-edit');
  expect(latest().explicitIntent).toEqual({ kind: 'button', target });
  return admitDecision(eventKey, book.bookId, 'house');
}

async function curate(truncate: boolean) {
  const learning = store.backgroundLearning;
  const { controlEntries, offer } = learning.inspect();
  learning.authorize({ expectedEntries: controlEntries, offerDigest: offer!.digest, budget });
  const source = await markedDecision();
  expect(learning.inspect().queued).toBe(1);
  expect(inspectMemory(host(), { bookId: null }).items.length).toBe(0);
  const models: string[] = [];
  const owner = new BaselineAnalysisExecutionOwner({ requestGovernor: governor, ledger: store.baselineAnalysisLedger,
    launchPolicy: policy(), currentLaunchPolicy: policy, fixture: null, secretResolver,
    production: { scope: 'ordinary-production', nativeFetch: async (_, init) => {
      const body = JSON.parse(String(init?.body));
      models.push(body.model);
      const data = JSON.parse(body.messages.find((m: {role: string}) => m.role === 'user').content);
      const examples = Array.isArray(data) ? data : data.samples;
      if (examples.length !== 1 || !JSON.stringify(examples[0].data).includes(request) || body.tools?.length) throw new Error('Unexpected learning input');
      if (truncate && !Array.isArray(data)) return new Response('{"choices":[');
      const { id, digest } = examples[0];
      return Array.isArray(data) ? reply({ items: [{ id, digest, dimension, weight: 'supporting' }] })
        : reply({ proposals: [{ rule, conditions: ['对白'], exceptions: ['引文'], dimension, scope: 'house', sources: [id], explicit: id, conflicts: [] }] });
    } } });
  owners.push(owner);
  owner.setBackgroundIdle(true);
  owner.startLearningCuration(store);
  await owner.whenIdle();
  if (truncate) {
    owner.startLearningCuration(store);
    await owner.whenIdle();
  }
  const { grant } = learning.current()!;
  expect(models).toEqual([grant.tidying.model, grant.synthesis.model]);
  expect(learning.inspect().queued).toBe(0);
  return source;
}

async function learn() {
  const source = await curate(false);
  const items = inspectMemory(host(), { bookId: null }).items;
  expect(items.length).toBe(1);
  const memory = items[0]!;
  expect([memory.state, memory.origin, memory.scope.kind, memory.basis.kind]).toEqual(['active', 'automatic', 'house', 'explicit-instruction']);
  expect(memory.evidence).toEqual([source]);
  return memory;
}

async function checkReview(bookId: string, versionId: string | null) {
  bodies = [];
  const { reviewRunId, drive } = review(bookId);
  await drive();
  expect(units().length).toBeGreaterThan(0);
  const expected = `- [自动归纳·本社·${dimension}] ${rule}（适用条件：对白；例外：引文）`;
  for (const body of units()) {
    // Category clauses also start with "- [". Compare all preference lines, without dumping the prompt on failure.
    const preferences = memoryLines(body).filter(line => /^- \[(自动归纳|编辑规则)·/u.test(line));
    expect(preferences.length).toBe(versionId ? 1 : 0);
    if (versionId) expect(preferences[0] === expected).toBe(true);
  }
  if (!versionId) expect(bodies.some(body => body.includes(rule))).toBe(false);
  expect(bodies.some(body => /合成(问句|答复|修正|替换)标志|eventKey|explicitIntent|independentEvents|eligibleBooks/u.test(body))).toBe(false);
  expect(use(reviewRunId)).toEqual(versionId ? [versionId] : []);
  return store.inspectReviewWorkspace(bookId, reviewRunId).run!.findings[0]!;
}

it('learns once from a corrected card and carries the exact house rule across Books until deactivation (#1768 S5)', async () => {
  const memory = await learn();
  const other = await importSample1Book(store, roots.codeRoot, '合成第二本');
  await pinEditorialWorkspaceProfileRevision2(store, other.bookId);
  await checkReview(book.bookId, memory.versionId);
  const fromB = await checkReview(other.bookId, memory.versionId);
  const feedback = accepted(fromB.markId!, other);
  const ref = admitDecision(feedback.eventKey, other.bookId, 'house');
  expect(evidenceFor(host(), memory, [ref], randomUUID()).length).toBe(1);
  expect(evidenceFor(host(), memory, [ref], memory.itemId).length).toBe(0);
  changeMemory(host(), { itemId: memory.itemId, expectedVersionId: memory.versionId, action: 'deactivate' });
  await checkReview(other.bookId, null);
  expect(memoryHistory(host(), { itemId: memory.itemId }).versions.map(v => v.state)).toEqual(['inactive', 'active']);
}, 90_000);

it.each(['freeze', 'exclude'] as const)('omits a learned rule on the first review after %s (#1768 S5)', async action => {
  const memory = await learn();
  if (action === 'freeze') changeMemory(host(), { itemId: memory.itemId, expectedVersionId: memory.versionId, action });
  else admitDecision(memory.evidence[0]!.eventKey, book.bookId, 'excluded');
  await checkReview(book.bookId, null);
  expect(memoryHistory(host(), { itemId: memory.itemId }).versions.map(v => v.state))
    .toEqual([action === 'freeze' ? 'frozen' : 'inactive', 'active']);
}, 60_000);

it('does not retry or publish a corrected card after an uncertain Pro response (#1768 S5)', async () => {
  await curate(true);
  const queue = store.backgroundLearning.inspect();
  expect(queue.outcomeUnknown).toBe(1);
  expect(queue.passStatus?.map(pass => [pass.outcome, pass.automaticRetry])).toEqual([['unknown', false]]);
  expect(inspectMemory(host(), { bookId: null }).items.length).toBe(0);
}, 60_000);
