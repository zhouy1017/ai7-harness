import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { developerLiveBindingFor } from '../../src/service/launch-policy.js';
import { loadModelFixture, resolveFixtureEntry } from '../../src/service/provider/model-fixture.js';
import type { RecordingProvider } from '../../src/service/recording-launch.js';
import { readTaskSkillUsage } from '../../src/service/analysis/unit-skills.js';
import { RECORDING_SKILL_TEXT } from '../../src/service/fast-role/recording-skills.js';
import { createGitHubSkillReader } from '../../src/service/skill-github/reader.js';
import { FakeGitHub } from '../support/fake-github.js';
import { serveSkillLibrary } from '../support/skill-library-bridge.js';
import { FastRoleExecutionOwner } from '../../src/service/fast-role/fast-role-execution.js';
import type { FindingExecution } from '../../src/service/review/finding-operations.js';
import { RECORDING_FOLLOW_UPS, recordingFindingSend } from '../../src/service/review/recording-finding-send.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { reviewCategoryKindDefinition } from '../../src/service/review/review-category-kind.js';
import type { EditorialStore } from '../../src/service/store.js';
import { CONFIGURED_RUNTIME_MODEL_TABLE } from '../../src/shared/provider-configuration.generated.js';
import { answerWire, readWire, type NativeRoute } from '../support/native-web-run.js';
import { HELD, ordinaryAnswer, PAGE } from '../support/native-web-suite.js';
import { armPerTicketHostAdmission } from '../../src/shared/network-denial.js';
import { TYPOS_AND_USAGE } from '../support/review-categories.js';
import { RecordingBook, recordingLaunch, recordingPolicy, temporaryLedger, type OfflineSend } from '../support/recording-rehearsal.js';
import { sample1Seed, type Sample1Seed } from '../support/sample1-seed.js';
// @ts-expect-error Plain build tooling intentionally has no TypeScript declarations.
import * as planning from '../../tools/recording-plan.mjs';

// Issue #1829: the recording launch through the real store, plans, harness, gate and protected ledger, over a captured
// transport. Every answer is synthetic, the Book is the admitted sample1 and the credential a placeholder. What these cases
// call refused is what the product refuses today; no synthetic answer stands in for an entry the product does not have.
interface Guard { stops: Array<{ code: string }>; sent(caseId: string): number }
const { recordingPlan, recordingGuard, installRecordingGuard, CALL_POINTS } = planning as unknown as {
  recordingPlan(root?: string, points?: ReadonlyArray<Record<string, unknown>>): { rows: Array<{ id: string; callLimit: number; sample: string }> }; recordingGuard(options?: object): Guard;
  installRecordingGuard(guard: Guard, env: object): () => void; CALL_POINTS: ReadonlyArray<Record<string, unknown>> };
armPerTicketHostAdmission();
const pairs = CONFIGURED_RUNTIME_MODEL_TABLE.recordingProviders;
const seeded = sample1Seed({ title: 'sample1 录制边界' });
const UNITS = 8;
const FIXTURES = fileURLToPath(new URL('../fixtures/model/', import.meta.url));
const recordedContracts = new Set(readdirSync(FIXTURES).filter((name) => name.startsWith('sample1-recorded-')).flatMap((name) =>
  (JSON.parse(readFileSync(FIXTURES + name, 'utf8')) as { entries: Array<{ capture: { taskPromptContractDigest: string } }> }).entries.map(({ capture }) => capture.taskPromptContractDigest)));
let ledger: ReturnType<typeof temporaryLedger>;
const books: RecordingBook[] = [];
let uninstall: (() => void) | null = null;
beforeEach(() => { ledger = temporaryLedger(); });
afterEach(async () => { uninstall?.(); uninstall = null; for (const book of books.splice(0)) await book.close(); ledger.dispose(); });

const wireOf = (send: OfflineSend): NativeRoute => send.host === 'api.openai.com' ? 'openai-platform' : send.host === 'api.anthropic.com' ? 'anthropic-claude'
  : send.url.includes('/v1beta/models/') ? 'google-gemini' : 'opencode-go';
/** The model's synthetic answer, or the one synthetic public page this computer opens; any other address is refused. */
const ordinary = (send: OfflineSend): Response => send.url === PAGE ? new Response(`<html><head><meta charset="utf-8"></head><body><p>${HELD}。</p></body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8' } })
  : answerWire(wireOf(send), 'synthetic-model', ordinaryAnswer(readWire(wireOf(send), send.body)).ordinary);
async function open(provider: RecordingProvider, caseId: string, answer: (send: OfflineSend) => Response | Promise<Response> = ordinary, secret?: (reference: string) => string | null,
  before?: (store: EditorialStore, book: Sample1Seed['book']) => void): Promise<RecordingBook> {
  const book = await RecordingBook.open(await seeded(), recordingLaunch(provider, caseId, ledger.root), answer, secret, before);
  books.push(book);
  return book;
}
function guarded(plan?: object): Guard {
  uninstall?.();
  const guard = recordingGuard(plan === undefined ? {} : { plan });
  uninstall = installRecordingGuard(guard, {});
  return guard;
}
const effortOf = ({ body }: OfflineSend): unknown => (body.reasoning as { effort?: string } | undefined)?.effort ?? (body.output_config as { effort?: string } | undefined)?.effort
  ?? body.reasoning_effort ?? (body.generationConfig as { thinkingConfig?: { thinkingLevel?: string } } | undefined)?.thinkingConfig?.thinkingLevel;
const modelOf = ({ body, url }: OfflineSend): string => String(body.model ?? /models\/([^:]+):/u.exec(url)![1]);
const stateOf = (book: RecordingBook, reviewRunId: string, categoryId: string) => book.store.inspectReviewWorkspace(book.bookId, reviewRunId).run!.categories.find((entry) => entry.categoryId === categoryId)!;

describe('a planned review case', () => {
  it.each([['openai-platform', 'publication-risk'], ['anthropic-claude', 'plot-consistency'], ['google-gemini', 'typos-and-usage'], ['opencode-go', 'style-and-format']] as const)(
    'sends %s only its own Pro binding at high, and a second import replays all of it', async (provider, caseId) => {
      const plan = recordingPlan(undefined, CALL_POINTS.map((point) => point.id === caseId ? { ...point, provider } : point));
      const guard = guarded(plan), first = await open(provider, caseId);
      const reviewRunId = await first.review(caseId);
      expect(stateOf(first, reviewRunId, caseId).state).not.toBe('failed');
      const { model, endpoint } = pairs[provider].pro;
      expect(first.sent.length).toBeGreaterThan(UNITS);
      for (const send of first.sent) expect([send.host, modelOf(send), effortOf(send)]).toEqual([new URL(endpoint).host, model, 'high']);
      expect(guard.sent(caseId)).toBe(first.sent.length);
      expect(first.sent.length).toBeLessThanOrEqual(plan.rows.find(({ id }) => id === caseId)!.callLimit);
      // The plan's word for the reviewed samples: `partial` is the contract asked today, and nothing recorded answers a `missing` one.
      const contracts = new Set((await first.lines()).map(({ taskPromptContractDigest }) => taskPromptContractDigest));
      expect([...contracts].some((digest) => recordedContracts.has(digest!))).toBe(plan.rows.find(({ id }) => id === caseId)!.sample === 'partial');
      const again = await open(provider, caseId);
      await again.review(caseId);
      const lines = await again.lines();
      expect(lines.filter(({ outcome }) => outcome === 'transmitted')).toHaveLength(first.sent.length);
      expect(lines.filter(({ outcome, incurredUsage }) => outcome === 'replayed' && incurredUsage?.inputTokens === 0).length).toBeGreaterThanOrEqual(UNITS);
      expect(guard.sent(caseId)).toBe(first.sent.length + again.sent.length);
      expect(again.sent.length).toBeLessThanOrEqual(1); // The reflection reads the new Run's own account, so it alone can be a new question.
    });

  it('sends nothing when the case is not planned, though the product would admit the kind', async () => {
    const guard = guarded(), book = await open('openai-platform', 'unplanned-review');
    await book.review('typos-and-usage').catch(() => undefined);
    expect([book.sent.length, guard.stops[0]!.code]).toEqual([0, 'RECORDING_CASE_UNNAMED']);
    expect((await book.lines()).filter(({ outcome }) => outcome === 'transmitted' || outcome === 'failed')).toEqual([]);
  });

  it('refuses the recording-only review when the launch names another case', async () => {
    const book = await open('openai-platform', 'typos-and-usage');
    await book.review('publication-risk').catch(() => undefined);
    expect(book.sent).toEqual([]);
  });
});

describe('research under a recording launch', () => {
  const nativeOf = ({ body }: OfflineSend, route: NativeRoute): readonly string[] => readWire(route, body).native;
  const asked = (book: RecordingBook): OfflineSend[] => book.sent.filter(({ url }) => url !== PAGE);
  const steps = async (book: RecordingBook): Promise<string[]> => (await book.lines()).map(({ validation }) => validation!.step);

  it.each([
    ['openai-platform', 'native-search-openai', 'factual-review', ['web_search']],
    ['anthropic-claude', 'native-search-claude', 'academic-integrity', ['web_search']],
    ['google-gemini', 'native-search-gemini', 'academic-integrity', ['google_search']],
    ['google-gemini', 'native-read-gemini', 'factual-review', ['google_search', 'url_context']],
    ['anthropic-claude', 'native-read-claude', 'factual-review', ['web_search', 'web_fetch']],
  ] as const)('%s runs %s with the model\'s own tools alone, behind the guard', async (provider, caseId, categoryId, tools) => {
    const guard = guarded(), keys: string[] = [];
    const book = await open(provider, caseId, ordinary, (reference) => { keys.push(reference); return 'placeholder-not-a-credential'; });
    const reviewRunId = await book.review(categoryId), { model, endpoint } = pairs[provider].pro;
    expect(stateOf(book, reviewRunId, categoryId)).toMatchObject({ state: 'settled' });
    for (const send of asked(book)) expect([send.host, modelOf(send), effortOf(send)]).toEqual([new URL(endpoint).host, model, 'high']);
    const researching = asked(book).map((send) => nativeOf(send, provider)).filter((native) => native.length > 0);
    expect(researching.length).toBe(categoryId === 'factual-review' ? 1 : UNITS);
    for (const native of researching) expect(native).toEqual(tools);
    expect(new Set(keys)).toEqual(new Set([developerLiveBindingFor(book.launch).credentialReference]));
    expect([guard.sent(caseId), guard.stops]).toEqual([asked(book).length, []]);
    if (categoryId !== 'factual-review') return;
    // The claim has a ledger step of its own, and this computer kept the page it cites.
    expect(await steps(book)).toContain('whole-manuscript/claim-1-1');
    expect(book.sent.filter(({ url }) => url === PAGE)).toHaveLength(1);
    expect(book.store.inspectFactualVerification({ bookId: book.bookId, reviewRunId, after: null, chapterBlockId: null, outcome: null, severity: null, sourceCondition: null, actionNeed: null })
      .results.map((result) => result.states.factualVerification)).toEqual(['证据支持']);
  });

  it('gives a continued turn and the one retry of a failed search steps of their own', async () => {
    guarded();
    const book = await open('anthropic-claude', 'native-search-claude', (send) => {
      const wire = readWire('anthropic-claude', send.body), unit = parseReviewCategoryUnitMessageHeader(wire.user)?.ordinal;
      const { text } = ordinaryAnswer(wire).ordinary, retried = wire.user.includes('【联网工具重试】');
      if (unit === 1 && !wire.continues) return answerWire('anthropic-claude', pairs['anthropic-claude'].pro.model, { paused: true });
      return answerWire('anthropic-claude', 'synthetic-model', unit === 2 && !retried ? { text: text!, native: 'failed' } : unit === 1 || unit === 2 ? { text: text!, native: 'found', page: PAGE } : { text: text! });
    });
    const reviewRunId = await book.review('academic-integrity');
    expect(stateOf(book, reviewRunId, 'academic-integrity')).toMatchObject({ state: 'settled' });
    expect((await steps(book)).slice(0, 4)).toEqual(['review-first/unit-1', 'review-first/unit-1/continued-1', 'review-first/unit-2', 'review-first/unit-2/native-retry']);
    expect((await book.lines()).every(({ outcome }) => outcome === 'transmitted')).toBe(true);
  });

  it.each([
    ['anthropic-claude', 'typos-and-usage', 'factual-review'], ['openai-platform', 'native-search-openai', 'academic-integrity'], ['opencode-go', 'native-search-gemini', 'academic-integrity'],
  ] as const)('refuses %s under %s asking %s before the first extraction and before any key is read', async (provider, caseId, categoryId) => {
    const keys: string[] = [], book = await open(provider, caseId, ordinary, (reference) => { keys.push(reference); return 'placeholder-not-a-credential'; });
    await expect(book.review(categoryId)).rejects.toThrow('这次录制没有准入的检索能力，未发送任何内容。');
    expect([book.sent, keys, await book.lines()]).toEqual([[], [], []]);
  });

  it('gives writing its provider\'s own search and refuses it where the provider has none', async () => {
    const write = (book: RecordingBook) => book.store.launchWritingTask({ bookId: book.bookId, typeId: 'promotion-article', audience: '普通读者', channel: '合成渠道', requirements: null,
      materialIds: [], clientCommandId: randomUUID() }, book.policy);
    guarded();
    const book = await open('anthropic-claude', 'writing-draft'), { runRecordId } = write(book);
    book.owner.admitAndDispatch(runRecordId, book.store.executionLedgerForRun(runRecordId));
    await book.owner.whenIdle();
    expect(book.sent.filter((send) => nativeOf(send, 'anthropic-claude').length === 2)).toHaveLength(UNITS);
    const without = await open('opencode-go', 'writing-draft');
    expect(() => write(without)).toThrow('这次录制没有准入的检索能力，未发送任何内容。');
    expect(without.sent).toEqual([]);
  });
});

describe('a follow-up on a card the recording launch itself reviewed', () => {
  const [WHY, CHANGE] = RECORDING_FOLLOW_UPS as [string, string], CASE = 'review-finding-dialogue';
  const revision = { observation: '合成修正判断', replacement: '合成修正' };
  /** The review runs under the same launch; `reply` answers the follow-ups, which carry the card and no category header. */
  async function card(reply: (nth: number) => Response | Promise<Response> = (nth) => answer(nth === 0 ? { answer: '合成依据', revision: null } : { answer: '合成说明', revision })) {
    const fixture = await loadModelFixture(FIXTURES, 'sample1-review-contract-v2-controls'), base = reviewCategoryKindDefinition(TYPOS_AND_USAGE);
    const asked: OfflineSend[] = [], reads: string[] = [];
    const book = await open('anthropic-claude', CASE, (send) => {
      if (readWire('anthropic-claude', send.body).user.startsWith('{"basedOnRevisionId"')) { asked.push(send); return reply(asked.length - 1); }
      const header = parseReviewCategoryUnitMessageHeader(readWire('anthropic-claude', send.body).user);
      const entry = header === null ? undefined : resolveFixtureEntry(fixture.entries, header.ordinal, base.requestDigest(header.ordinal, header.unitDigest), 1);
      return entry?.response.kind === 'unit-result' ? answerWire('anthropic-claude', 'synthetic-model', { text: entry.response.text }) : ordinary(send);
    }, (reference) => { reads.push(reference); return 'placeholder-not-a-credential'; });
    // The review itself is another case's recording; here it only makes the card, so it runs before the guard holds the launch.
    const reviewRunId = await book.review('typos-and-usage'), { findingId } = book.store.inspectReviewWorkspace(book.bookId, reviewRunId).run!.findings[0]!;
    reads.length = 0;
    const owner = new FastRoleExecutionOwner({ requestGovernor: book.governor, fixture: null, live: null });
    owners.push(owner);
    const sender = (launch = book.launch, policy = book.policy) => recordingFindingSend({ runtime: { launch, nativeFetch: book.transport }, policy, owner,
      secretResolver: { resolve: async (reference) => { reads.push(reference); return 'placeholder-not-a-credential'; } } });
    const follow = (question: string, send = sender(), execution?: FindingExecution) =>
      book.store.findingDialogue.follow({ reviewRunId, findingId, question, basedOnRevisionId: null, clientCommandId: randomUUID() }, send, execution);
    return { book, asked, reads, follow, sender, turns: () => book.store.findingDialogue.inspect({ reviewRunId, findingId }).turns };
  }
  const answer = (value: object): Response => answerWire('anthropic-claude', 'synthetic-model', { text: JSON.stringify(value) });
  const owners: FastRoleExecutionOwner[] = [];
  afterEach(() => { for (const owner of owners.splice(0)) owner.dispose(); });

  it('asks both fixed questions on the review\'s own binding, the second with the first one\'s answer', async () => {
    const { asked, reads, follow, turns, book } = await card(), guard = guarded();
    await follow(WHY);
    expect((await follow(CHANGE)).revisions).toMatchObject([revision]);
    expect(turns().map(({ outcome }) => outcome)).toEqual(['explanation', 'revision']);
    expect(asked.map((send) => [send.host, modelOf(send), effortOf(send), readWire('anthropic-claude', send.body).functions])).toEqual(asked.map(() => ['api.anthropic.com', pairs['anthropic-claude'].pro.model, 'high', []]));
    expect(JSON.parse(readWire('anthropic-claude', asked[1]!.body).user)).toMatchObject({ question: CHANGE, turns: [{ question: WHY, answer: '合成依据' }] });
    expect(new Set(reads)).toEqual(new Set([developerLiveBindingFor(book.launch, CASE).credentialReference]));
    expect([guard.sent(CASE), guard.stops]).toEqual([2, []]);
    expect((await book.lines()).slice(-2).map(({ validation, outcome }) => [validation!.step, outcome])).toEqual([[`${CASE}/question-1`, 'transmitted'], [`${CASE}/question-2`, 'transmitted']]);
  });

  it('refuses each missing condition with nothing sent, read or recorded, and works once it is back', async () => {
    const { asked, reads, follow, sender, turns, book } = await card();
    const refused = async (attempt: Promise<unknown>): Promise<void> => { await expect(attempt).rejects.toMatchObject({ code: 'REVIEW_MODEL_UNAVAILABLE' }); expect([asked.length, reads.length, turns().length]).toEqual([0, 0, 0]); };
    await refused(follow(WHY)); // No guard is installed.
    const guard = guarded();
    await refused(follow('这本书还有什么问题？'));
    const other = recordingLaunch('anthropic-claude', 'plot-consistency', ledger.root), elsewhere = recordingLaunch('openai-platform', CASE, ledger.root);
    await refused(follow(WHY, sender(other, recordingPolicy(other))));
    await refused(follow(WHY, sender(book.launch, recordingPolicy(other))));
    await refused(follow(WHY, sender(elsewhere, recordingPolicy(elsewhere))));
    const { recordingProvider: _provider, ...unnamed } = book.launch;
    await refused(follow(WHY, sender(unnamed)));
    expect(guard.stops).toEqual([]);
    await follow(WHY);
    expect([asked.length, turns().map(({ outcome }) => outcome)]).toEqual([1, ['explanation']]);
  });

  it('keeps a cancelled send as unknown, stops the launch and never repeats it by itself', async () => {
    const cancel = new AbortController(), sent = Promise.withResolvers<void>();
    const { asked, follow, book } = await card(() => { sent.resolve(); return new Promise<Response>(() => undefined); }), guard = guarded();
    const running = follow(WHY, undefined, { signal: cancel.signal, beforeSend: () => undefined, settle: async (operation) => operation() });
    await sent.promise; cancel.abort();
    await expect(running).rejects.toThrow();
    await expect(follow(WHY)).rejects.toMatchObject({ code: 'REVIEW_MODEL_UNAVAILABLE' });
    expect([asked.length, guard.sent(CASE), guard.stops.map(({ code }) => code)]).toEqual([1, 1, ['RECORDING_SEND_NOT_ANSWERED', 'RECORDING_STOPPED']]);
    expect((await book.lines()).at(-1)).toMatchObject({ outcome: 'failed', classification: 'outcome-unknown' });
  });
});

describe('a review with the fixed synthetic Skill', () => {
  const CASE = 'review-with-skills', TYPOS = 'typos-and-usage';
  async function withSkill(caseId: string, text = RECORDING_SKILL_TEXT, answer: (send: OfflineSend) => Response | Promise<Response> = ordinary) {
    const book = await open('openai-platform', caseId, answer), { skillLibrary } = book.store;
    skillLibrary.connect(createGitHubSkillReader(new FakeGitHub({ 'check/SKILL.md': text })));
    const api = await serveSkillLibrary(() => skillLibrary);
    const found = await api<'github-find'>({ action: 'github-find', workId: randomUUID(), address: { repository: 'Synthetic/Skills', directory: 'check' } });
    if (found.status !== 'found') throw new Error(found.status);
    const shown = await api<'github-preview'>({ action: 'github-preview', workId: randomUUID(), findId: found.findId, directories: ['check'] });
    if (shown.status !== 'previewed') throw new Error(shown.status);
    const { previewId, reviewDigest } = shown.previews[0]!;
    const installed = await api<'github-install'>({ action: 'github-install', workId: randomUUID(), items: [{ previewId, reviewDigest,
      use: { mode: 'manual', scope: { kind: 'books', bookIds: [book.bookId] }, acceptedOmissions: [] } }] });
    if (installed.status !== 'installed') throw new Error(installed.status);
    return { book, skills: { requestedSkillIds: [installed.items[0]!.skillId], excludedSkillIds: [] } };
  }
  const METHOD = 'Note a heading whose numbering differs from the others.';

  const unitOf = (send: OfflineSend): number | undefined => parseReviewCategoryUnitMessageHeader(readWire('openai-platform', send.body).user)?.ordinal;
  const reading = <Value>(book: RecordingBook, read: (db: DatabaseSync) => Value): Value => {
    const db = new DatabaseSync(join(book.roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
    try { return read(db); } finally { db.close(); }
  };
  const runOf = (book: RecordingBook): string => reading(book, (db) =>
    String(db.prepare('SELECT run_record_id AS run FROM review_run_category_events WHERE category_id = ? AND run_record_id IS NOT NULL ORDER BY rowid DESC LIMIT 1').get(TYPOS)!.run));
  /** The unit requests that reached the transport, what the Run's spans witnessed as sent, and the units whose span names a Skill text. */
  const account = (book: RecordingBook) => reading(book, (db) => {
    const run = runOf(book);
    const spans = db.prepare("SELECT s.unit_ordinal AS unit, s.canonical_json AS body FROM analysis_harness_spans s JOIN analysis_execution_attempts a USING(attempt_id) WHERE a.run_record_id = ? AND s.unit_ordinal IS NOT NULL ORDER BY s.ordinal").all(run)
      .map(({ unit, body }) => ({ unit: Number(unit), span: JSON.parse(String(body)) as { payloadDigest: string | null; unitMessageDigest: string; skillUsage?: unknown[] } }));
    const requests = new Set(db.prepare("SELECT json_extract(canonical_json, '$.requestAdmission.data.event.request.requestId') AS id FROM analysis_run_states WHERE run_record_id = ? AND json_extract(canonical_json, '$.requestAdmission.data.event.kind') = 'admit'").all(run).map(({ id }) => String(id)));
    return { sent: book.sent.map(unitOf).filter((unit) => unit !== undefined), receipts: readTaskSkillUsage(db, run, book.bookId), spans, requests,
      used: [...new Set(spans.filter(({ span }) => (span.skillUsage?.length ?? 0) > 0).map(({ unit }) => unit))] };
  });
  const ALL = Array.from({ length: UNITS }, (_, index) => index + 1);

  it('carries its text in every unit of the named review and witnesses each send with that unit\'s own request and digests', async () => {
    const guard = guarded(), { book, skills } = await withSkill(CASE);
    const reviewRunId = await book.review(TYPOS, skills);
    expect(stateOf(book, reviewRunId, TYPOS)).toMatchObject({ state: 'settled' });
    const units = book.sent.filter((send) => unitOf(send) !== undefined), { receipts, spans, requests } = account(book);
    for (const send of units) expect([readWire('openai-platform', send.body).user.includes(METHOD), modelOf(send), effortOf(send)]).toEqual([true, pairs['openai-platform'].pro.model, 'high']);
    expect(units.map(unitOf)).toEqual(ALL);
    expect(receipts.map(({ unitOrdinal }) => unitOrdinal)).toEqual(ALL);
    expect(new Set(receipts.map(({ requestId }) => requestId)).size).toBe(UNITS);
    for (const receipt of receipts) {
      const { span } = spans.find(({ unit }) => unit === receipt.unitOrdinal)!;
      expect(receipt).toMatchObject({ skillId: skills.requestedSkillIds[0], payloadDigest: span.payloadDigest, unitMessageDigest: span.unitMessageDigest, files: [{ path: 'SKILL.md' }] });
      expect(requests).toContain(receipt.requestId);
    }
    expect([guard.sent(CASE), guard.stops]).toEqual([book.sent.length, []]);
  });

  it('witnesses no send for a replayed answer, though the span still names the text', async () => {
    guarded();
    const first = await withSkill(CASE);
    await first.book.review(TYPOS, first.skills);
    const again = await withSkill(CASE);
    await again.book.review(TYPOS, again.skills);
    expect(account(again.book)).toMatchObject({ sent: [], receipts: [], used: ALL });
  });

  it('witnesses only what left before the guard\'s limit, and after recovery only what was still unsent', async () => {
    const limited = structuredClone(recordingPlan());
    limited.rows.find(({ id }) => id === CASE)!.callLimit = 3;
    const guard = guarded(limited), stopped = await withSkill(CASE);
    await stopped.book.review(TYPOS, stopped.skills);
    const before = account(stopped.book);
    expect([before.sent, before.receipts.map(({ unitOrdinal }) => unitOrdinal), new Set(guard.stops.map(({ code }) => code))]).toEqual([[1, 2, 3], [1, 2, 3], new Set(['RECORDING_CALLS_EXCEEDED'])]);
    guarded();
    const resumed = await withSkill(CASE);
    await resumed.book.review(TYPOS, resumed.skills);
    const after = account(resumed.book);
    expect([after.sent, after.receipts.map(({ unitOrdinal }) => unitOrdinal), after.used]).toEqual([[4, 5, 6, 7, 8], [4, 5, 6, 7, 8], ALL]);
  });

  it('counts a failed send once and never its withheld retry', async () => {
    const guard = guarded(), { book, skills } = await withSkill(CASE, undefined, (send) => unitOf(send) === 2 ? Response.json({ error: { message: 'synthetic' } }, { status: 500 }) : ordinary(send));
    await book.review(TYPOS, skills);
    const { sent, receipts } = account(book);
    expect([sent, receipts.map(({ unitOrdinal }) => unitOrdinal)]).toEqual([[1, 2], [1, 2]]);
    expect(guard.stops[0]!.code).toBe('RECORDING_SEND_NOT_ANSWERED');
  });

  it.each(['cancelled', 'guard removed'] as const)('%s between units: nothing further leaves and nothing further is witnessed', async (stop) => {
    guarded();
    const { book, skills } = await withSkill(CASE, undefined, (send) => {
      if (unitOf(send) === 2) {
        if (stop === 'cancelled') { const run = runOf(book); book.owner.cancelRun(run, book.store.executionLedgerForRun(run)); }
        else { uninstall!(); uninstall = null; }
      }
      return ordinary(send);
    });
    await book.review(TYPOS, skills);
    const { sent, receipts } = account(book), lines = await book.lines();
    expect(sent).toEqual([1, 2]);
    expect(receipts.map(({ unitOrdinal }) => unitOrdinal).every((unit) => sent.includes(unit))).toBe(true);
    expect(lines.filter(({ outcome }) => outcome !== 'refused')).toHaveLength(2);
  });

  it.each([
    ['another Skill', CASE, RECORDING_SKILL_TEXT.replace('once', 'twice'), true], ['another case', TYPOS, RECORDING_SKILL_TEXT, true], ['no guard', CASE, RECORDING_SKILL_TEXT, false],
  ] as const)('refuses %s before the first unit', async (_name, caseId, text, guard) => {
    if (guard) guarded();
    const { book, skills } = await withSkill(caseId, text);
    await expect(book.review(TYPOS, skills)).rejects.toMatchObject({ code: 'SKILL_TASK_NOT_AUTHORIZED' });
    expect(book.sent).toEqual([]);
  });
});

describe('learning under its named case', () => {
  /** Replace some of the first paragraph, as the editor's own journal edit. */
  const typed = (store: EditorialStore, { manuscriptId, branchId }: Sample1Seed['book'], replaced: number | 'all', insertText: string): void => {
    const now = store.getManuscriptWindow(manuscriptId, branchId, null), block = now.blocks[0]!;
    store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId, branchId, baseRevisionId: now.revisionId, blockId: block.blockId, windowStartBlockId: block.blockId, baseBlockDigest: block.digest,
      expectedJournalSequence: now.journalSequence, fromGrapheme: 0, toGrapheme: replaced === 'all' ? Array.from(new Intl.Segmenter().segment(block.text)).length : replaced, insertText });
  };
  const settle = async ({ owner, store }: RecordingBook): Promise<void> => { owner.setBackgroundIdle(true); owner.startLearningCuration(store); await owner.whenIdle(); };
  const enable = ({ store }: RecordingBook): void => {
    const { controlEntries, curation } = store.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 });
    store.changeEditorialLearning({ kind: 'switch', enabled: true, expectedEntries: controlEntries, offerDigest: curation!.offerDigest!, curation: { maxPasses: 2, totalTokens: 40_000, perPassTokens: 20_000 } });
  };
  const answers = (send: OfflineSend): Response => {
    const examples = JSON.parse(readWire('anthropic-claude', send.body).user) as unknown;
    return answerWire('anthropic-claude', 'synthetic-model', { text: JSON.stringify(Array.isArray(examples) ? { items: examples.map(({ exampleId, beforeDigest, afterDigest }) =>
      ({ exampleId, beforeDigest, afterDigest, editorialDimension: 'typos-and-usage' })) } : { proposals: [] }) });
  };
  const EXAMPLE = (store: EditorialStore, book: Sample1Seed['book']): void => { typed(store, book, 'all', '样例乙'); typed(store, book, 3, '样例甲'); };

  it('asks both stages of the fixed synthetic example on one provider, once the example was typed in an ordinary session', async () => {
    const guard = guarded(), book = await open('anthropic-claude', 'learning-curation', answers, undefined, EXAMPLE);
    enable(book); await settle(book);
    expect(book.sent.map(modelOf)).toEqual([pairs['anthropic-claude'].flash.model, pairs['anthropic-claude'].pro.model]);
    expect(book.sent.map(effortOf)).toEqual(['high', 'high']);
    expect([guard.sent('learning-curation'), guard.stops]).toEqual([2, []]);
  });

  it.each([
    ['the example typed in the recording session itself', undefined, EXAMPLE],
    ['any other words', (store: EditorialStore, book: Sample1Seed['book']) => typed(store, book, 0, '未经核对的改动'), undefined],
  ] as const)('sends nothing for %s', async (_name, before, after) => {
    guarded();
    const book = await open('anthropic-claude', 'learning-curation', answers, undefined, before);
    after?.(book.store, book.manuscript);
    enable(book); await settle(book);
    expect(book.sent).toEqual([]);
  });

  /** Both automatic stages in their own answer shape; `proposals` is what the second one returns. */
  const automatic = (proposals: readonly object[]) => (send: OfflineSend): Response => {
    const packet = JSON.parse(readWire('openai-platform', send.body).user) as Array<{ id: string; digest: string }> | object;
    return answerWire('openai-platform', 'synthetic-model', { text: JSON.stringify(Array.isArray(packet)
      ? { items: packet.map(({ id, digest }) => ({ id, digest, dimension: 'typos-and-usage', weight: 'supporting' })) } : { proposals }) });
  };
  const authorize = ({ store: { backgroundLearning } }: RecordingBook): void => {
    const { controlEntries, offer } = backgroundLearning.inspect();
    backgroundLearning.authorize({ expectedEntries: controlEntries, offerDigest: offer!.digest, budget: { maxPasses: 2, totalTokens: 40_000, perPassTokens: 20_000 } });
  };
  const aDayLater = async (book: RecordingBook): Promise<void> => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 25 * 3600_000);
    try { await settle(book); } finally { clock.mockRestore(); }
  };

  it('runs automatic learning\'s two stages over the fixed events on one provider, once, and records what they used', async () => {
    const guard = guarded(), rule = { rule: '统一标点格式', conditions: [], exceptions: [], dimension: 'typos-and-usage', scope: 'book', sources: ['e1'], explicit: null, conflicts: [] };
    const book = await open('openai-platform', 'automatic-learning', automatic([rule]), undefined, EXAMPLE);
    authorize(book);
    await aDayLater(book);
    expect(book.sent.map((send) => [modelOf(send), effortOf(send), readWire('openai-platform', send.body).functions])).toEqual([[pairs['openai-platform'].flash.model, 'high', []], [pairs['openai-platform'].pro.model, 'high', []]]);
    expect([guard.sent('automatic-learning'), guard.stops]).toEqual([2, []]);
    expect(book.store.backgroundLearning.inspect()).toMatchObject({ recentPasses: [{ state: 'completed', tokensUsed: 120 }] });
    await aDayLater(book);
    expect(book.sent).toHaveLength(2);
  });

  it('sends nothing for automatic learning without the guard, for other words, or under another case', async () => {
    const book = await open('openai-platform', 'automatic-learning', automatic([]), undefined, EXAMPLE);
    authorize(book); await aDayLater(book);
    expect(book.sent).toEqual([]);
    guarded(); await aDayLater(book);
    expect(book.sent).toHaveLength(2);
    const mixed = await open('openai-platform', 'automatic-learning', automatic([]), undefined, (store, imported) => typed(store, imported, 0, '未经核对的改动'));
    authorize(mixed); await aDayLater(mixed);
    expect(mixed.sent).toEqual([]);
    const other = await open('openai-platform', 'learning-curation', automatic([]), undefined, EXAMPLE);
    expect(other.store.backgroundLearning.inspect().offer).toBeNull();
    const ordinaryCase = await open('openai-platform', 'typos-and-usage', automatic([]), undefined, EXAMPLE);
    expect(ordinaryCase.store.backgroundLearning.inspect().offer).toBeNull();
  });
});
