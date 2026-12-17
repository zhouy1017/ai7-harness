import { readTaskSkillUsage } from '../../src/service/analysis/unit-skills.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BaselineAnalysisExecutionOwner, driveLaunchedLedgerRun, ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { createGitHubSkillReader } from '../../src/service/skill-github/reader.js';
import { EditorialStore } from '../../src/service/store.js';
import { BASELINE_ANALYSIS_TASK_GOAL } from '../../src/shared/protocol.js';
import type { ProcedureDefinitionPin, ProcedureSkillInput } from '../../src/shared/protocol/procedures.js';
import type { SkillLibraryRendererApi, TaskSkillChoices } from '../../src/shared/protocol/skill-library.js';
import { capturedOrdinaryExecution } from '../support/captured-ordinary-transport.js';
import { FakeGitHub, sha } from '../support/fake-github.js';
import { readWire } from '../support/native-web-run.js';
import { sample1Seed, type Sample1Seed } from '../support/sample1-seed.js';
import { serveSkillLibrary } from '../support/skill-library-bridge.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

/**
 * Issue #1772 (K4c): an installed Skill from the editor's confirmation to the request a task sends, on the real store under the real
 * ordinary-production recipes. The binding is the deterministic captured one: no credential is read and no socket is opened.
 */
const seeded = sample1Seed({ title: 'sample1 技能任务' });
const skill = (name: string, body: string): string => `---\nname: ${name}\ndescription: Synthetic ${name}.\n---\n\n${body}\n`;
const FILES = {
  'plain/SKILL.md': skill('plain', '合成方法甲：先看主语，细则见 [体例](style.md)。'), 'plain/style.md': '合成体例乙。',
  'second/SKILL.md': skill('second', '合成方法丁。'),
  'fetch/SKILL.md': skill('fetch', '用 WebFetch 核对。'), 'long/SKILL.md': skill('long', '长'.repeat(8_100)), 'web/SKILL.md': skill('web', '用 WebSearch 核对。'),
};
const WHOLE = { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } as const;
const CATEGORY = 'style-and-format';

let roots: ServiceTestRoots;
let book: Sample1Seed['book'];
let store: EditorialStore;
let governor: ModelRequestGovernor;
let github: FakeGitHub;
let api: SkillLibraryRendererApi['skillLibrary'];
let capture: ReturnType<typeof capturedOrdinaryExecution>;
let driver: ReviewRunDriver | undefined;

beforeEach(async () => {
  roots = await createSeededServiceTestRoots('ai7-skill-tasks-');
  const seed = await seeded();
  seed.place(roots.dataRoot);
  book = seed.book;
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  governor = new ModelRequestGovernor();
  github = new FakeGitHub(FILES);
  store.skillLibrary.connect(createGitHubSkillReader(github));
  api = await serveSkillLibrary(() => store.skillLibrary);
});
afterEach(async () => {
  const stopped = driver?.dispose();
  await capture?.owner.dispose();
  capture = undefined!;
  await stopped;
  driver = undefined;
  governor.close();
  await governor.whenIdle();
  store.close();
  await roots.dispose();
});

/** Ordinary production with the main editorial role configured; refuse unless the test schedules a synthetic response. */
function configure(completeUnits: boolean | 'review' = false): void {
  capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, (request) => {
    const reply = (result: unknown) => ({ kind: 'unit-result' as const, usage: { inputTokens: 12, outputTokens: 6 }, text: JSON.stringify(result) });
    if (completeUnits) {
      if (request.stage === 'units') return reply({ schema: 'ai7.editorial-review.unit-result/2', unitOrdinal: request.unitOrdinal, findings: [] });
      if (completeUnits === 'review' && request.stage === 'cross-unit-reduction') return reply({ schema: 'ai7.editorial-review.cross-chapter-result/1', findings: [] });
      if (completeUnits === 'review' && request.stage === 'run-report-reflection') return reply({ schema: 'ai7.analysis.run-report-reflection-result/1',
        items: [{ suggestion: '复查已定位发现。', basis: '合成回归账目。' }] });
    }
    return { kind: 'adapter-failure', code: 'CAPTURED_TEST_REFUSAL', message: 'Captured response', status: 400 };
  });
  driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner);
}
/** Ordinary production as it is before any model service is set up. */
function unconfigured(): ReturnType<typeof resolveSourceCheckoutLaunchPolicySync> {
  const policy = resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', null);
  store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production', policy, live: null });
  return policy;
}

async function install(directory: string, mode: 'automatic' | 'manual' | null = 'manual', bookIds = [book.bookId]): Promise<string> {
  const found = await api<'github-find'>({ action: 'github-find', workId: randomUUID(), address: { repository: 'Synthetic/Skills', directory } });
  if (found.status !== 'found') throw Error(found.status);
  const shown = await api<'github-preview'>({ action: 'github-preview', workId: randomUUID(), findId: found.findId, directories: [directory] });
  if (shown.status !== 'previewed') throw Error(shown.status);
  const { previewId, reviewDigest, compatibility } = shown.previews[0]!;
  const result = await api<'github-install'>({ action: 'github-install', workId: randomUUID(), items: [{ previewId, reviewDigest,
    use: mode === null ? null : { mode, scope: { kind: 'books', bookIds }, acceptedOmissions: compatibility.omissions.map(({ message }) => message) } }] });
  if (result.status !== 'installed') throw Error(result.status);
  return result.items[0]!.skillId;
}

const options = (task: 'baseline' | string) => api<'task-options'>({ action: 'task-options', bookId: book.bookId, task: task === 'baseline' ? { kind: 'baseline-analysis' } : { kind: 'review', categoryIds: [task] } });
const choose = (requestedSkillIds: readonly string[], excludedSkillIds: readonly string[] = [], references?: TaskSkillChoices['references']): TaskSkillChoices => ({ requestedSkillIds, excludedSkillIds, references });
const baseline = (skills?: TaskSkillChoices) => ({ clientCommandId: randomUUID(), goal: BASELINE_ANALYSIS_TASK_GOAL, update: null, ...(skills === undefined ? {} : { skills }) } as const);
const review = (skills?: TaskSkillChoices, categoryIds: readonly string[] = [CATEGORY]) => ({ clientCommandId: randomUUID(), categoryIds: [...categoryIds], scope: WHOLE, ...(skills === undefined ? {} : { skills }) });
const previewOf = (operation: 'launchBaselineAnalysis' | 'launchReviewRun', skills: TaskSkillChoices) => store.previewTaskLaunch({ bookId: book.bookId,
  launch: operation === 'launchBaselineAnalysis' ? { operation, input: baseline(skills) } : { operation, input: review(skills) } } as never, capture.policy).skills!;
const codeOf = (action: () => unknown): string => { try { action(); return 'accepted'; } catch (error) { return (error as { code?: string }).code ?? String(error); } };

/** Tasks, Runs and Review Runs: what a refused launch must leave unchanged. */
function tasks(): number[] {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try { return ['analysis_task_intents', 'analysis_run_records', 'review_runs', 'review_run_authorizations'].map((table) => Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n)); } finally { db.close(); }
}
async function runBaseline(skills?: TaskSkillChoices): Promise<string> {
  driveLaunchedLedgerRun(capture.owner, store.launchBaselineAnalysis({ bookId: book.bookId, ...baseline(skills) }, capture.policy));
  await capture.owner.whenIdle();
  capture.assertMatched();
  return JSON.stringify(capture.wireRequests);
}
async function runReview(skills?: TaskSkillChoices): Promise<{ readonly sent: string; readonly reviewRunId: string }> {
  const { reviewRunId } = store.launchReviewRun({ bookId: book.bookId, ...review(skills) } as never, capture.policy).projection.run!;
  await driver!.drive(reviewRunId);
  await capture.owner.whenIdle();
  capture.assertMatched();
  return { sent: JSON.stringify(capture.wireRequests), reviewRunId };
}

it('offers installed Skills to baseline and eligible review tasks once the model service is set up, and says so before', async () => {
  const skillId = await install('plain');
  const policy = unconfigured();
  for (const task of ['baseline', CATEGORY]) expect(await options(task)).toMatchObject({ available: false, skills: [], message: expect.stringContaining('还没有配置模型服务') });
  expect(codeOf(() => store.launchBaselineAnalysis({ bookId: book.bookId, ...baseline(choose([skillId])) }, policy))).not.toBe('accepted');
  expect(tasks()).toEqual([0, 0, 0, 0]);
  configure();
  for (const task of ['baseline', CATEGORY]) expect(await options(task)).toMatchObject({ available: true, message: null, skills: [{ skillId, mode: 'manual' }] });
  // The local text check sends nothing to a model, so no Skill can be part of it.
  expect(await options('local-text-check')).toMatchObject({ available: false, skills: [], message: '这项任务不能使用 Skill。' });
  expect(codeOf(() => store.launchReviewRun({ bookId: book.bookId, ...review(choose([skillId]), ['local-text-check']),
    localCheck: { punctuation: 'chinese-prose', numerals: 'off', publication: 'unknown', numeralRules: [], numeralsConfirmed: false, excludedRanges: [], doubledEllipsisBlockIds: [],
      tables: { characters: true, variantWords: true, houseWordList: null, bookTerms: [] } } } as never, capture.policy))).toBe('SKILL_TASK_NOT_AUTHORIZED');
  expect(tasks()).toEqual([0, 0, 0, 0]);
});

it('carries the editor’s choice of one baseline task from its preview to the request', async () => {
  configure();
  const skillId = await install('plain');
  const choices = choose([skillId], [], [{ skillId, path: 'style.md' }]);
  expect(previewOf('launchBaselineAnalysis', choices)).toMatchObject({ problem: null, tasks: [{ categoryId: null, usable: true, selected: [{ skillId, name: 'plain', requested: true, references: ['style.md'] }] }] });
  expect(tasks()).toEqual([0, 0, 0, 0]);
  const sent = await runBaseline(choices);
  expect(sent).toContain('合成方法甲');
  expect(sent).toContain('合成体例乙');
});

it('carries the choice of a review to the category it starts', async () => {
  configure();
  const skillId = await install('plain');
  expect(previewOf('launchReviewRun', choose([skillId]))).toMatchObject({ problem: null, tasks: [{ categoryId: CATEGORY, usable: true, selected: [{ skillId }] }, { categoryId: 'run-synthesis', usable: false, selected: [] }] });
  const { sent } = await runReview(choose([skillId]));
  expect(sent).toContain('合成方法甲');
  expect(sent).not.toContain('合成体例乙');
});

const typos = 'typos-and-usage';
it('binds the selected text and files to each ordinary whole-book unit, including mixed previews', async () => {
  configure(true);
  const skillId = await install('plain');
  const choices = choose([skillId], [], [{ skillId, path: 'style.md' }]);
  expect(await options(typos)).toMatchObject({ available: true, message: null, skills: [{ skillId }] });
  const preview = (ids: string[], skills = choices) => store.previewTaskLaunch({ bookId: book.bookId,
    launch: { operation: 'launchReviewRun', input: review(skills, ids) } } as never, capture.policy).skills!;
  expect(preview([typos])).toMatchObject({ problem: null, tasks: [{ categoryId: typos, usable: true, selected: [{ skillId }] }, { usable: false }] });
  const mixed = preview([typos, CATEGORY]);
  expect(mixed.problem).toBeNull();
  expect(Object.fromEntries(mixed.tasks.map(({ categoryId, selected }) => [categoryId, selected.length]))).toMatchObject({ [typos]: 1, [CATEGORY]: 1, 'run-synthesis': 0 });
  expect(preview([typos], choose([await install('web')])).problem?.code).toBe('SKILL_TOOL_UNAVAILABLE');
  expect(tasks()).toEqual([0, 0, 0, 0]);
  const { reviewRunId } = store.launchReviewRun({ bookId: book.bookId, ...review(choices, [typos]) } as never, capture.policy).projection.run!;
  await driver!.drive(reviewRunId);
  await capture.owner.whenIdle();
  capture.assertMatched();
  const units = capture.requests.filter(request => request.stage === 'units');
  expect(new Set(units.map(unit => unit.unitOrdinal)).size).toBeGreaterThan(1);
  expect(new Set(units.map(unit => unit.sessionId)).size).toBe(units.length);
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try {
    for (const unit of units) {
      const body = JSON.stringify(capture.wireRequests[capture.requests.indexOf(unit)]);
      expect(['合成方法甲', '合成体例乙', '不可信的技能参考资料'].every(text => body.includes(text))).toBe(true);
      const span = db.prepare("SELECT json_extract(canonical_json,'$.skillUsage') usage, json_extract(canonical_json,'$.payloadDigest') payload FROM analysis_harness_spans WHERE unit_ordinal=? AND json_extract(canonical_json,'$.unitMessageDigest')=?").get(unit.unitOrdinal, unit.messageDigest);
      expect(span?.payload).toBe(unit.payloadDigest);
      expect(JSON.parse(String(span?.usage))).toMatchObject([{ pin: { taskId: capture.runRecordIds.get(unit.requestId), skillId }, files: [{ path: 'SKILL.md' }, { path: 'style.md' }] }]);
    }
  } finally { db.close(); }
});

it.each([
  ['anthropic-claude', false, 'plain', ['web', 'fetch'], []],
  ['openai-platform', false, 'fetch', ['web'], ['webfetch']],
  ['anthropic-claude', true, 'web', ['fetch'], ['websearch']],
] as const)('offers only frozen AI7 functions in preview and dispatch on %s (forced %s)', async (route, forced, accepted, denied, functions) => {
  const connection = store.saveModelServiceConnection('Synthetic', null, 'ready', route);
  store.selectModelServiceRoute(route);
  if (forced) {
    store.saveSearchBackendCredential('search-tinyfish', store.getSearchBackendConnections().find(row => row.backendId === 'search-tinyfish')!.credentialReference, 'ready');
    store.selectSearchBackend('search-tinyfish', undefined, true);
  }
  const binding = { ...ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find(row => row.route === route)!, credentialReference: connection.credentialReference };
  const policy = resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', binding);
  store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production', policy, live: { ...binding, scope: 'ordinary-production', runBudgetCeiling: 'unset' } });
  const sent: { included: boolean; tools: string[] }[] = [];
  const owner = new BaselineAnalysisExecutionOwner({ requestGovernor: governor, ledger: store.baselineAnalysisLedger, launchPolicy: policy, fixture: null,
    productionPolicyFor: (frozen) => resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', frozen),
    secretResolver: { resolve: async () => 'synthetic-placeholder' }, production: { scope: 'ordinary-production', nativeFetch: async (_input, init) => {
      const wire = readWire(route, JSON.parse(String(init!.body)));
      sent.push({ included: wire.user.includes('不可信的技能参考资料'), tools: wire.functions.filter(tool => /^web/u.test(tool)) });
      return new Response('{}', { status: 400 });
    } } });
  const reviewDriver = new ReviewRunDriver(store.reviewRunDriveSteps, owner);
  try {
    for (const directory of [...denied, accepted]) {
      const input = review(choose([await install(directory)]), ['academic-integrity']);
      const preview = store.previewTaskLaunch({ bookId: book.bookId, launch: { operation: 'launchReviewRun', input } } as never, policy).skills!;
      const launch = () => store.launchReviewRun({ bookId: book.bookId, ...input } as never, policy).projection.run!;
      if (directory !== accepted) {
        expect(preview.problem?.code).toBe('SKILL_TOOL_UNAVAILABLE');
        expect(codeOf(launch)).toBe('SKILL_TOOL_UNAVAILABLE');
      } else {
        expect(preview.problem).toBeNull();
        await reviewDriver.drive(launch().reviewRunId);
      }
    }
    expect(sent.length).toBeGreaterThan(0);
    expect(sent[0]).toEqual({ included: true, tools: functions });
  } finally { await reviewDriver.dispose(); await owner.dispose(); }
});

it('uses a manual Skill only when it is named, and leaves out one turned off for the task', async () => {
  configure();
  const manual = await install('plain');
  expect(await runBaseline()).not.toContain('合成方法甲');
  expect(previewOf('launchReviewRun', choose([], [manual]))).toMatchObject({ problem: null, tasks: [{ categoryId: CATEGORY, usable: true, selected: [] }, {}] });
  expect(previewOf('launchReviewRun', choose([manual], [manual])).problem).not.toBeNull();
  expect((await runReview(choose([], [manual]))).sent).not.toContain('合成方法甲');
});

it('refuses the whole launch, in the words of its preview, for a Skill that cannot be used', async () => {
  configure();
  const [plain, long, web, elsewhere] = [await install('plain'), await install('long'), await install('web'), randomUUID()];
  const before = tasks();
  for (const [name, choices] of [['over the limit', choose([plain, long])], ['not given its tools', choose([web])], ['unknown', choose([elsewhere])],
    ['no such reference', choose([plain], [], [{ skillId: plain, path: 'absent.md' }])]] as const) {
    const problem = previewOf('launchBaselineAnalysis', choices).problem;
    expect(problem, name).toMatchObject({ code: expect.any(String), message: expect.stringMatching(/\p{Script=Han}/u) });
    expect(codeOf(() => store.launchBaselineAnalysis({ bookId: book.bookId, ...baseline(choices) }, capture.policy)), name).toBe(problem!.code);
    expect(codeOf(() => store.launchReviewRun({ bookId: book.bookId, ...review(choices) } as never, capture.policy)), name).toBe(previewOf('launchReviewRun', choices).problem!.code);
  }
  await api<'withdraw'>({ action: 'withdraw', skillId: plain });
  expect(codeOf(() => store.launchBaselineAnalysis({ bookId: book.bookId, ...baseline(choose([plain])) }, capture.policy))).toBe('SKILL_WITHDRAWN');
  expect(tasks()).toEqual(before);
  expect(capture.wireRequests).toEqual([]);
});

it.each([CATEGORY, typos])('sends nothing for %s after withdrawal or update before its start', async (category) => {
  configure();
  for (const change of ['withdraw', 'update'] as const) {
    const skillId = await install('plain');
    const { reviewRunId } = store.launchReviewRun({ bookId: book.bookId, ...review(choose([skillId]), [category]) } as never, capture.policy).projection.run!;
    if (change === 'withdraw') await api<'withdraw'>({ action: 'withdraw', skillId });
    else {
      github.push({ ...FILES, 'plain/style.md': '合成体例丙。' }, sha('b'));
      const checked = await api<'github-check-update'>({ action: 'github-check-update', workId: randomUUID(), skillId });
      if (checked.status !== 'previewed') throw Error(checked.status);
      const { previewId, reviewDigest } = checked.previews[0]!;
      const result = await api<'github-install'>({ action: 'github-install', workId: randomUUID(), items: [{ previewId, reviewDigest, use: null }] });
      if (result.status !== 'installed') throw Error(result.status);
      const candidate = store.inspectImportedSkillUpdate(result.items[0]!.candidateId!);
      store.adoptImportedSkillUpdate({ candidateId: candidate.candidateId, reviewDigest: candidate.reviewDigest, acceptItems: [], upstreamPaths: [] });
    }
    await driver!.drive(reviewRunId);
    await capture.owner.whenIdle();
    expect(capture.wireRequests, change).toEqual([]);
    expect(JSON.stringify(store.inspectReviewWorkspace(book.bookId, reviewRunId).run!.categories[0]), change).toMatch(/Skill|技能/u);
  }
});

it.each(['baseline', typos])('rechecks a selected Skill when waiting %s requests get permits', async (kind) => {
  configure();
  const skillId = await install('plain');
  const acquire = governor.acquire.bind(governor);
  const queued = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  vi.spyOn(governor, 'acquire').mockImplementation(async (producer, signal) => {
    queued.resolve();
    await resume.promise;
    return acquire(producer, signal);
  });
  const reviewDrive = kind === typos ? driver!.drive(store.launchReviewRun({ bookId: book.bookId, ...review(choose([skillId]), [typos]) } as never, capture.policy).projection.run!.reviewRunId) : undefined;
  if (!reviewDrive) driveLaunchedLedgerRun(capture.owner, store.launchBaselineAnalysis({ bookId: book.bookId, ...baseline(choose([skillId])) }, capture.policy));
  try {
    await queued.promise;
    await api<'withdraw'>({ action: 'withdraw', skillId });
  } finally { resume.resolve(); }
  await reviewDrive;
  await capture.owner.whenIdle();
  expect(capture.wireRequests).toEqual([]);
});

it('withdraws an authored Skill between review admission and dispatch without sending a request', async () => {
  configure();
  const { draftId, version } = await api<'draft-start'>({ action: 'draft-start', entries: [
    { path: 'SKILL.md', text: '---\nname: synthetic-local\ndescription: Synthetic review.\n---\nLocal review instruction.' },
  ] });
  const grant = { mode: 'manual', scope: { kind: 'books', bookIds: [book.bookId] }, acceptedOmissions: [] } as const;
  const preview = await api<'draft-preview'>({ action: 'draft-preview', draftId, version, grant });
  if ('status' in preview) throw Error(preview.message);
  const saved = await api<'draft-confirm'>({ action: 'draft-confirm', draftId, version, grant, reviewDigest: preview.reviewDigest });
  if (saved.status !== 'confirmed') throw Error(saved.message);
  const { skillId } = saved;
  expect((await options(CATEGORY)).skills.map(skill => skill.skillId)).toEqual([skillId]);
  const { reviewRunId } = store.launchReviewRun({ bookId: book.bookId, ...review(choose([skillId])) } as never, capture.policy).projection.run!;
  const { reviewDigest } = await api<'retire-preview'>({ action: 'retire-preview', skillId });
  expect(await api<'retire-confirm'>({ action: 'retire-confirm', skillId, reviewDigest })).toEqual({ status: 'retired' });
  expect((await options(CATEGORY)).skills).toEqual([]);
  await driver!.drive(reviewRunId);
  await capture.owner.whenIdle();
  expect(capture.wireRequests).toEqual([]);
  expect(JSON.stringify(store.inspectReviewWorkspace(book.bookId, reviewRunId).run!.categories[0])).toMatch(/Skill|技能/u);
});

// ---- Skills a procedure names (K6) -----------------------------------------------------------------------------------

const BASELINE = 'ai7-procedure/baseline-analysis', STYLE = 'ai7-procedure/review-style-and-format', FULL_REVIEW = 'ai7-procedure/full-review';
const MEMBERS = ['local-text-check', typos, CATEGORY, 'plot-consistency', 'factual-review'];
const LOCAL = { punctuation: 'chinese-prose', numerals: 'off', publication: 'unknown', numeralRules: [], numeralsConfirmed: false, excludedRanges: [], doubledEllipsisBlockIds: [],
  tables: { characters: true, variantWords: true, houseWordList: null, bookTerms: [] } };
/** A new version of one procedure naming these Skills, chosen on the Book. */
function bind(id: string, skills: readonly ProcedureSkillInput[]): ProcedureDefinitionPin {
  const read = () => store.procedureLibrary({ action: 'inspect' }).procedures.find((entry) => entry.procedureId === id)!;
  const { procedureId, version, digest, document } = read();
  store.procedureLibrary({ action: 'save', input: { procedureId, basedOn: { procedureId, version, digest }, title: document.title, editorInstruction: document.editorInstruction, stages: document.stages, skills } });
  const saved = read(), procedure = { procedureId, version: saved.version, digest: saved.digest };
  store.procedureLibrary({ action: 'select', bookId: book.bookId, procedure });
  return procedure;
}
const inspectPreview = (launch: object) => store.previewTaskLaunch({ bookId: book.bookId, launch } as never, capture.policy).skills;
const composite = (procedureDefinition: ProcedureDefinitionPin, skills?: TaskSkillChoices) => ({ ...review(skills, MEMBERS), localCheck: LOCAL, procedureDefinition });

it('sends the Skills a Book’s procedure names without any choice being made, and shows them first', async () => {
  configure();
  expect(inspectPreview({ operation: 'launchBaselineAnalysis', input: baseline() })).toBeUndefined();
  const [skillId, second] = [await install('plain', 'automatic'), await install('second')];
  bind(BASELINE, [{ skillId, references: ['style.md'] }]);
  bind(STYLE, [{ skillId }]);
  expect(inspectPreview({ operation: 'launchBaselineAnalysis', input: baseline() })).toMatchObject({ problem: null, tasks: [{ categoryId: null,
    selected: [{ skillId, requested: false, references: ['style.md'] }], procedureSkills: [{ skillId, name: 'plain', state: 'usable', updated: false }] }] });
  expect(tasks()).toEqual([0, 0, 0, 0]);
  const sent = await runBaseline(choose([second]));
  expect(sent).toContain('合成体例乙');
  expect(sent.indexOf('合成方法丁')).toBeLessThan(sent.indexOf('合成方法甲'));
  const before = capture.wireRequests.length;
  expect(inspectPreview({ operation: 'launchReviewRun', input: review() })).toMatchObject({ problem: null, tasks: [{ categoryId: CATEGORY, procedureSkills: [{ skillId, state: 'usable' }] }, { categoryId: 'run-synthesis' }] });
  await runReview();
  const reviewed = JSON.stringify(capture.wireRequests.slice(before));
  expect([reviewed.includes('合成方法甲'), reviewed.includes('合成体例乙')]).toEqual([true, false]);
});

it('starts nothing of a launch whose procedure names a Skill it cannot use, until the editor turns that one off', async () => {
  configure();
  const [never, manual] = [await install('plain', null), await install('second')];
  bind(BASELINE, [{ skillId: never }]);
  bind(STYLE, [{ skillId: manual }]);
  const before = tasks();
  const start = { baseline: (skills?: TaskSkillChoices) => store.launchBaselineAnalysis({ bookId: book.bookId, ...baseline(skills) }, capture.policy),
    review: (skills?: TaskSkillChoices) => store.launchReviewRun({ bookId: book.bookId, ...review(skills) } as never, capture.policy) };
  for (const [operation, launch, skillId, expected] of [['launchBaselineAnalysis', start.baseline, never, 'SKILL_NOT_OPTED_IN'], ['launchReviewRun', start.review, manual, 'SKILL_MANUAL_ONLY']] as const) {
    const input = operation === 'launchBaselineAnalysis' ? baseline : review;
    expect(inspectPreview({ operation, input: input() })).toMatchObject({ problem: { code: expected }, tasks: expect.arrayContaining([expect.objectContaining({ procedureSkills: [expect.objectContaining({ skillId, state: 'unusable', code: expected })] })]) });
    expect(codeOf(launch)).toBe(expected);
    // Not in the list the editor picks from, yet it can be turned off by the id the preview gives: this grants nothing.
    if (skillId === never) expect((await options('baseline')).skills.map((entry) => entry.skillId)).not.toContain(never);
    expect(inspectPreview({ operation, input: input(choose([], [skillId])) })).toMatchObject({ problem: null });
  }
  expect([tasks(), capture.wireRequests]).toEqual([before, []]);
  expect(await runBaseline(choose([], [never]))).not.toContain('合成方法甲');
  expect((await runReview(choose([manual]))).sent).toContain('合成方法丁');
  expect(inspectPreview({ operation: 'launchBaselineAnalysis', input: { ...baseline(), startWhen: 'idle' } })!.problem!.code).toBe('SKILL_TASK_NOT_AUTHORIZED');
});

it('checks a prepared review again when it is approved, and records no approval when a Skill of its procedure is gone', async () => {
  configure();
  const skillId = await install('plain', 'automatic');
  bind(STYLE, [{ skillId }]);
  let work = store.createReviewRunPreparationWork(book.bookId, [CATEGORY], WHOLE, capture.policy, null, []);
  while (!work.done) work = store.advanceReviewRunPreparationWork(work.workId!);
  const { reviewRunId } = work.projection!.run!, before = tasks();
  const digests = store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: reviewRunId }).start.categoryDigests;
  expect(codeOf(() => store.startTaskWhenIdle({ bookId: book.bookId, kind: 'review-run', ref: reviewRunId, planEnvelopeDigest: null, planDigests: digests }))).toBe('SKILL_TASK_NOT_AUTHORIZED');
  await api<'withdraw'>({ action: 'withdraw', skillId });
  expect(codeOf(() => store.authorizeReviewRun(book.bookId, reviewRunId, digests))).toBe('SKILL_WITHDRAWN');
  expect(tasks()).toEqual(before);
});

it('gives each member of a composite the Skills named for it, under the one approval', async () => {
  store.saveSearchBackendCredential('search-tinyfish', store.getSearchBackendConnections().find((row) => row.backendId === 'search-tinyfish')?.credentialReference ?? null, 'ready');
  store.selectSearchBackend('search-tinyfish');
  configure();
  const [shared, style] = [await install('plain', 'automatic'), await install('second', 'automatic')];
  const procedure = bind(FULL_REVIEW, [{ skillId: shared }, { skillId: style, categoryIds: [CATEGORY] }]);
  const shown = inspectPreview({ operation: 'launchReviewRun', input: composite(procedure) })!;
  expect(shown.problem).toBeNull();
  expect(Object.fromEntries(shown.tasks.map(({ categoryId, procedureSkills }) => [categoryId, procedureSkills?.map(({ name }) => name) ?? []]))).toEqual({
    [typos]: ['plain'], [CATEGORY]: ['plain', 'second'], 'plot-consistency': ['plain'], 'factual-review': [], 'run-synthesis': [] });
  // One member that cannot use its Skill keeps every member from starting.
  await api<'withdraw'>({ action: 'withdraw', skillId: style });
  const before = tasks();
  expect(codeOf(() => store.launchReviewRun({ bookId: book.bookId, ...composite(procedure) } as never, capture.policy))).toBe('SKILL_WITHDRAWN');
  expect([tasks(), capture.wireRequests]).toEqual([before, []]);
  const { reviewRunId } = store.launchReviewRun({ bookId: book.bookId, ...composite(procedure, choose([], [style])) } as never, capture.policy).projection.run!;
  await driver!.drive(reviewRunId);
  await capture.owner.whenIdle();
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try {
    const frozen = db.prepare(`SELECT t.kind, json_extract(s.canonical_json, '$.importedSkills.selected') selected FROM analysis_run_states s JOIN analysis_run_records r USING(run_record_id)
      JOIN analysis_task_intents t USING(task_intent_id) WHERE s.state = 'authorized'`).all().map((row) => [row.kind, (JSON.parse(String(row.selected ?? '[]')) as { pin: { skillId: string }; fromProcedure?: true }[]).map(({ pin, fromProcedure }) => [pin.skillId, fromProcedure])]);
    expect(Object.fromEntries(frozen)).toMatchObject(Object.fromEntries([typos, CATEGORY, 'plot-consistency'].map((categoryId) => [`editorial-review/${categoryId}`, [[shared, true]]])));
    expect(JSON.stringify(frozen)).not.toContain(style);
  } finally { db.close(); }
});

it('asks to cancel a carried-over baseline first in words that say whether its next procedure names Skills', async () => {
  configure();
  const skillId = await install('plain', 'automatic');
  const first = store.launchBaselineAnalysis({ bookId: book.bookId, ...baseline() }, capture.policy);
  for (const state of ['executing', 'paused'] as const) first.ledger.recordRunState(first.runRecordId, state, { detail: '合成停止' });
  const recipe = store.inspectTaskPlan({ bookId: book.bookId, kind: 'baseline-analysis', ref: first.taskIntentId }).relaunch!;
  expect([recipe.operation, recipe.cancelsFirst?.operation, 'redoOf' in recipe.input && recipe.input.redoOf]).toEqual(['launchBaselineAnalysis', 'cancelBaselineAnalysisRun', first.runRecordId]);
  const launch = { operation: recipe.operation, input: { ...recipe.input, clientCommandId: randomUUID() } }, before = tasks();
  const plain = 'TASK_RELAUNCH_PREVIEW_CANCEL_REQUIRED', named = 'TASK_RELAUNCH_SKILLS_PREVIEW_CANCEL_REQUIRED';
  const asked = () => codeOf(() => inspectPreview(launch));
  // An automatic Skill is no reason by itself: the Book's procedure is the built-in one, then one that names none, then one that does.
  expect(asked()).toBe(plain);
  bind(BASELINE, []);
  expect(asked()).toBe(plain);
  const procedure = bind(BASELINE, [{ skillId }]);
  expect(asked()).toBe(named);
  expect(() => inspectPreview(launch)).toThrow('先取消这项任务，才能核对工序引用的技能。取消后，这些技能仍可能不能使用。');
  await api<'withdraw'>({ action: 'withdraw', skillId });
  expect(asked()).toBe(named);
  // A stopped version cannot be launched at all: its own refusal is said while the task is still there.
  store.procedureLibrary({ action: 'stop', procedure });
  expect(asked()).toBe('PROCEDURE_STOPPED');
  expect([tasks(), first.ledger.currentRunState(first.runRecordId), capture.wireRequests]).toEqual([before, 'paused', []]);
  // Once cancelled, the real preview checks the Skill before anything starts.
  bind(BASELINE, [{ skillId }]);
  store.requestBaselineAnalysisCancel(book.bookId, first.taskIntentId);
  capture.owner.cancelRun(first.runRecordId, first.ledger);
  await capture.owner.whenIdle();
  expect(inspectPreview(launch)).toMatchObject({ problem: { code: 'SKILL_WITHDRAWN' } });
  expect(codeOf(() => store.launchBaselineAnalysis(launch.input as never, capture.policy))).toBe('SKILL_WITHDRAWN');
  expect(tasks()).toEqual(before);
});

it.each([false, true])('reflects on a completed review without replaying unit text (Skill %s)', async (selected) => {
  configure('review');
  const skillId = await install('plain');
  await runReview(selected ? choose([skillId], [], [{ skillId, path: 'style.md' }]) : undefined);
  const units = capture.requests.filter(request => request.stage === 'units');
  expect(units.length).toBeGreaterThan(0);
  const id = capture.runRecordIds.get(units[0]!.requestId)!;
  for (const unit of units) {
    const text = JSON.stringify(capture.wireRequests[capture.requests.indexOf(unit)]);
    expect(text.includes('合成方法甲') && text.includes('合成体例乙')).toBe(selected);
  }
  const reflections = capture.requests.filter(request => request.stage === 'run-report-reflection' && capture.runRecordIds.get(request.requestId) === id);
  expect(reflections).toHaveLength(1);
  const wire = capture.wireRequests[capture.requests.indexOf(reflections[0]!)]!;
  expect(wire.messages.map(message => message.role)).toEqual(['system', 'user']);
  expect(/合成方法甲|合成体例乙/u.test(JSON.stringify(wire))).toBe(false);
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try {
    const row = db.prepare('SELECT canonical_json FROM analysis_task_outcomes WHERE run_record_id=?').get(id);
    const usage = readTaskSkillUsage(db, id, book.bookId);
    expect(usage.map(entry => entry.requestId).sort()).toEqual(selected ? units.map(unit => unit.requestId).sort() : []);
    const result = JSON.parse(String(row?.canonical_json));
    expect(result).toMatchObject({ classification: 'completed', report: {
      ifRedone: { state: 'closed' }, usagePerStage: { 'run-report-reflection': { requests: 1, inputTokens: 12, outputTokens: 6 } },
    } });
  } finally { db.close(); }
});
