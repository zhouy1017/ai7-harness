import { fileURLToPath } from 'node:url';
import { freezeTaskSkills, openTaskSkills, previewTaskSkills, plannedTaskTakesSkills, type EditorSkillChoices } from '../../src/service/analysis/task-skills.js';
import { resolveSourceCheckoutLaunchPolicySync, ORDINARY_PRODUCTION_ALLOWED_BINDINGS } from '../../src/service/launch-policy.js';
import { BASELINE_PROMPT_CONTRACT, BASELINE_PROMPT_CONTRACT_DIGEST } from '../../src/service/analysis/contract.js';
import { LOCAL_DETERMINISTIC_MODEL, LOCAL_DETERMINISTIC_ROUTE, evaluateEgress } from '../../src/service/provider/egress-gate.js';
import { Ai7LocalDeterministicAdapter } from '../../src/service/provider/local-deterministic-adapter.js';
import { lastUserMessageText } from '../../src/service/provider/payload.js';
import { loadModelFixture } from '../../src/service/provider/model-fixture.js';
import { prepareExecution, STOCK_TYPOS_FANOUT } from '../../src/service/harness/primary-agent-harness.js';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalRecord } from '../../src/service/analysis/canonical.js';
import { createBaselineSchema } from '../../src/service/baseline-schema.js';
import { ImportedSkillExecution, type LoadedSkillInstructions, type SkillPin, type SkillTaskAuthority, type SkillUseMode, type SkillUseScope } from '../../src/service/imported-skill-execution.js';
import { ImportedSkillUpdates } from '../../src/service/imported-skill-updates.js';
import { acquireSkillFiles, acquireSkillPackage, ImportedSkills } from '../../src/service/imported-skills.js';

const SOURCE = 'https://example.invalid/synthetic/skill';
const ALL: SkillUseScope = { kind: 'all-books' };
const [bookId, otherBookId] = [randomUUID(), randomUUID()];
let db: DatabaseSync;
let skills: ImportedSkills;
let updates: ImportedSkillUpdates;
let use: ImportedSkillExecution;
/** The live task as its owner would answer it; null is a task that is over. */
let task: SkillTaskAuthority | null;

const text = (body: string, version = '1'): string => `---\nname: synthetic-check\ndescription: Synthetic checking.\nversion: ${version}\n---\n\n${body}\n`;
const acquired = (files: Readonly<Record<string, string>>) => acquireSkillFiles({ source: SOURCE, files: Object.entries(files).map(([path, value]) => ({ path, bytes: Buffer.from(value) })) });
const FIRST = { 'SKILL.md': text('先读 [体例](style.md)。'), 'style.md': '体例一', 'stray.md': 'not referenced' };
const keep = (files: Readonly<Record<string, string>> = FIRST): string => skills.keep(acquired(files)).skillId;
function optIn(skillId: string, mode: SkillUseMode = 'automatic', scope: SkillUseScope = { kind: 'books', bookIds: [bookId] }) {
  const { revisionId, reviewDigest, compatibility } = use.preview(skillId);
  return use.optIn({ skillId, revisionId, reviewDigest, mode, scope, acceptedOmissions: compatibility.omissions.map((finding) => finding.message) });
}
function pinned(skillId: string): SkillPin {
  const result = use.pin('task', skillId);
  if (!result.ok) throw new Error(result.code);
  return result.pin;
}
const code = (result: { readonly ok: boolean; readonly code?: string }): string => result.ok ? 'ok' : result.code!;
/** An upstream version kept and adopted through the existing update path. */
function adopt(skillId: string, files: Readonly<Record<string, string>>): void {
  const { candidate } = updates.keep(skillId, acquired(files), randomUUID());
  updates.adopt(candidate!.candidateId, { reviewDigest: candidate!.reviewDigest, acceptItems: candidate!.acceptItems, upstreamPaths: [] });
}
/** An opt-in as earlier checking rules would have recorded it: the same act, over an assessment today's rules do not give. */
function plantEarlierContractGrant(skillId: string, pin: SkillPin): void {
  const recordedAt = new Date().toISOString();
  const record = canonicalRecord({
    schema: 'ai7.imported-skill-execution/1', skillId, sequence: 2, revisionId: pin.revisionId, selectionSequence: 1, action: 'grant', mode: 'automatic', scope: ALL,
    assessmentSha256: 'a'.repeat(64), recordedAt,
  });
  db.prepare("INSERT INTO imported_skill_execution_events VALUES (?, 2, ?, 1, 'grant', 'automatic', 'all-books', ?, ?, ?, ?)")
    .run(skillId, pin.revisionId, 'a'.repeat(64), recordedAt, record.json, record.digest);
}

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  createBaselineSchema(db);
  for (const id of [bookId, otherBookId]) db.prepare("INSERT INTO books (book_id, stable_identity, title, created_at) VALUES (?, ?, '合成图书', 'now')").run(id, `book:${id}`);
  skills = new ImportedSkills(db);
  updates = new ImportedSkillUpdates(db, skills);
  task = { taskId: 'task', bookId, tools: [], requestedSkillIds: [], excludedSkillIds: [] };
  use = new ImportedSkillExecution(db, skills, (taskId) => task?.taskId === taskId ? task : null);
});
afterEach(() => db.close());

describe('opting in to a Skill (#1772 K0)', () => {
  it('reads an earlier 已启用 as a suggestion only: it runs nothing until a fresh review and opt-in', async () => {
    const kept = skills.keep(await acquireSkillPackage(resolve('tests/fixtures/skills/plain')));
    const installed = skills.install(kept.revisionId, skills.validate(kept.revisionId).previewDigest);
    expect(skills.enable(kept.revisionId, bookId, installed.previewDigest).state).toBe('enabled');
    expect(use.preview(kept.skillId)).toMatchObject({ earlierBooks: [bookId], status: { state: 'never' }, compatibility: { verdict: 'compatible' } });
    expect(code(use.pin('task', kept.skillId))).toBe('SKILL_NOT_OPTED_IN');
    expect(optIn(kept.skillId)).toMatchObject({ state: 'active', mode: 'automatic', scope: { kind: 'books', bookIds: [bookId] } });
    expect(code(use.pin('task', kept.skillId))).toBe('ok');
  });

  it('refuses a package that is unsafe or lacks a core step, whatever the editor confirms', () => {
    const blocked = keep({ 'SKILL.md': text('运行 scripts/check.py 。'), 'scripts/check.py': 'print(1)' });
    expect(() => optIn(blocked)).toThrow(/不能启用：步骤要用到不会运行的文件：scripts\/check\.py/u);
    expect(use.preview(blocked).status.state).toBe('never');
    expect(code(use.pin('task', blocked))).toBe('SKILL_NOT_OPTED_IN');
  });

  it('opts in to a partly usable package, one the earlier lifecycle restricted, only with every omission named', () => {
    const skillId = keep({ ...FIRST, 'scripts/extra.py': 'print(1)' });
    const shown = use.preview(skillId);
    expect(skills.validate(shown.revisionId).state).toBe('restricted');
    const input = { skillId, revisionId: shown.revisionId, reviewDigest: shown.reviewDigest, mode: 'automatic' as const, scope: ALL };
    expect(() => use.optIn({ ...input, acceptedOmissions: [] })).toThrow(/逐项确认/u);
    expect(optIn(skillId).state).toBe('active');
    const loaded = use.loadInstructions(pinned(skillId)) as LoadedSkillInstructions;
    expect(loaded.omissions).toEqual([expect.stringContaining('scripts/extra.py')]);
    expect(code(use.loadReference(loaded.pin, 'scripts/extra.py'))).toBe('SKILL_REFERENCE_WITHHELD');
  });

  it('binds the opt-in to what was shown, adds nothing when repeated, and never reads a missing scope as all Books', () => {
    const skillId = keep();
    const { revisionId, reviewDigest } = use.preview(skillId);
    const input = { skillId, revisionId, reviewDigest, mode: 'automatic' as const, scope: ALL, acceptedOmissions: [] };
    expect(() => use.optIn({ ...input, scope: { kind: 'books', bookIds: [] } })).toThrow(/哪些图书/u);
    expect(() => use.optIn({ ...input, scope: { kind: 'books', bookIds: [randomUUID()] } })).toThrow(/不存在/u);
    expect(() => use.optIn({ ...input, reviewDigest: '0'.repeat(64) })).toThrow(/重新查看/u);
    use.optIn(input); use.optIn(input);
    expect(db.prepare('SELECT count(*) AS n FROM imported_skill_execution_events').get()?.n).toBe(1);
    expect(() => use.optIn({ ...input, mode: 'manual' })).toThrow(/重新查看/u);
    expect(() => db.prepare("UPDATE imported_skill_execution_events SET mode = 'manual'").run()).toThrow(/IMPORTED_SKILL_EXECUTION_IMMUTABLE/u);
  });

  it('leaves the opt-in behind on an update, and a return to the earlier revision does not bring it back', () => {
    const skillId = keep();
    optIn(skillId);
    const first = use.preview(skillId).revisionId;
    adopt(skillId, { ...FIRST, 'SKILL.md': text('先读 [体例](style.md)，再核对。', '2') });
    expect(use.preview(skillId).status.state).toBe('revision-changed');
    updates.rollback(skillId, first);
    expect(use.preview(skillId)).toMatchObject({ revisionId: first, status: { state: 'revision-changed' } });
    expect(code(use.pin('task', skillId))).toBe('SKILL_REVISION_CHANGED');
    expect(optIn(skillId).state).toBe('active');
  });
});

describe('loading a pinned Skill for an authorized task (#1772 K1)', () => {
  it('hands over the instructions and the references they lead to as untrusted text, and no other file', () => {
    const skillId = keep();
    optIn(skillId);
    const pin = pinned(skillId);
    expect(use.loadInstructions(pin)).toMatchObject({ ok: true, name: 'synthetic-check', text: '先读 [体例](style.md)。', trust: 'untrusted-reference', omissions: [], references: [{ path: 'style.md', characters: 3 }] });
    expect(use.loadReference(pin, 'style.md')).toMatchObject({ ok: true, text: '体例一', trust: 'untrusted-reference' });
    expect(code(use.loadReference(pin, 'stray.md'))).toBe('SKILL_REFERENCE_NOT_DECLARED');
    for (const path of ['../style.md', 'C:/style.md', 'SKILL.md', './style.md']) expect(code(use.loadReference(pin, path)), path).toBe('SKILL_REFERENCE_NOT_FOUND');
    expect(use.loadReference(pin, 'style.md', { maxCharacters: 2 })).toMatchObject({ code: 'SKILL_TEXT_TOO_LONG', message: expect.stringContaining('没有截断') });
  });

  it('answers only a live task, inside the Books, the mode and the choices that apply to it', () => {
    const skillId = keep();
    optIn(skillId, 'manual');
    expect(code(use.pin('another', skillId))).toBe('SKILL_TASK_NOT_AUTHORIZED');
    expect(code(use.pin('task', randomUUID()))).toBe('SKILL_NOT_FOUND');
    expect(code(use.pin('task', skillId))).toBe('SKILL_MANUAL_ONLY');
    const live = task!;
    task = { ...live, requestedSkillIds: [skillId] };
    const pin = pinned(skillId);
    task = { ...task, excludedSkillIds: [skillId] };
    expect([code(use.pin('task', skillId)), code(use.loadInstructions(pin))]).toEqual(['SKILL_EXCLUDED', 'SKILL_EXCLUDED']);
    task = { ...live, requestedSkillIds: [skillId], bookId: otherBookId };
    expect([code(use.pin('task', skillId)), code(use.loadInstructions(pin))]).toEqual(['SKILL_BOOK_NOT_SELECTED', 'SKILL_BOOK_NOT_SELECTED']);
    task = null;
    expect(code(use.loadInstructions(pin))).toBe('SKILL_TASK_NOT_AUTHORIZED');
  });

  it('adds no tool to a task, not even for all Books', () => {
    const skillId = keep({ 'SKILL.md': text('先用 WebSearch 检索。') });
    optIn(skillId, 'automatic', ALL);
    expect(code(use.pin('task', skillId))).toBe('SKILL_TOOL_UNAVAILABLE');
    task = { ...task!, bookId: null, tools: ['websearch'] };
    expect(code(use.pin('task', skillId))).toBe('ok');
  });

  it('keeps a running task on its pinned revision across an update, and ends it at once on withdrawal', () => {
    const skillId = keep();
    optIn(skillId);
    const pin = pinned(skillId);
    adopt(skillId, { ...FIRST, 'style.md': '体例二', 'SKILL.md': text('先读 [体例](style.md)。', '2') });
    expect(use.loadReference(pin, 'style.md')).toMatchObject({ ok: true, text: '体例一' });
    optIn(skillId);
    expect(use.loadReference(pinned(skillId), 'style.md')).toMatchObject({ ok: true, text: '体例二' });
    expect(use.withdraw(skillId).state).toBe('withdrawn');
    expect([code(use.pin('task', skillId)), code(use.loadInstructions(pin)), code(use.loadReference(pin, 'style.md'))]).toEqual(Array(3).fill('SKILL_WITHDRAWN'));
    optIn(skillId);
    expect(code(use.loadInstructions(pin))).toBe('SKILL_WITHDRAWN');
    expect(code(use.pin('task', skillId))).toBe('ok');
  });

  it('applies a narrowed scope to a running task, and a changed mode to later ones', () => {
    const skillId = keep();
    optIn(skillId, 'automatic', ALL);
    const pin = pinned(skillId);
    optIn(skillId, 'manual', ALL);
    expect([code(use.loadInstructions(pin)), code(use.pin('task', skillId))]).toEqual(['ok', 'SKILL_MANUAL_ONLY']);
    optIn(skillId, 'manual', { kind: 'books', bookIds: [otherBookId] });
    expect(code(use.loadInstructions(pin))).toBe('SKILL_BOOK_NOT_SELECTED');
  });

  it('refuses a pin that does not match the record, and an opt-in made under other checking rules', () => {
    const skillId = keep();
    optIn(skillId);
    const pin = pinned(skillId);
    for (const changed of [{ grantSequence: 2 }, { revisionId: randomUUID() }, { workingSha256: '0'.repeat(64) }, { assessmentSha256: '0'.repeat(64) }, { skillId: randomUUID() }]) {
      expect(code(use.loadInstructions({ ...pin, ...changed })), JSON.stringify(changed)).toBe('SKILL_PIN_INVALID');
    }
    plantEarlierContractGrant(skillId, pin);
    expect(use.preview(skillId).status.state).toBe('revalidation-required');
    expect(code(use.pin('task', skillId))).toBe('SKILL_REVALIDATION_REQUIRED');
    expect(code(use.loadInstructions({ ...pin, grantSequence: 2, assessmentSha256: 'a'.repeat(64) }))).toBe('SKILL_REVALIDATION_REQUIRED');
    expect(optIn(skillId).state).toBe('active');
  });
});

describe('authorized Skill sources (#1772)', () => {
  function run(choices?: EditorSkillChoices, policy = resolveSourceCheckoutLaunchPolicySync(''), provider?: Record<string, unknown>) {
    const id = randomUUID();
    const resolution = provider && canonicalRecord(provider);
    const backend = provider?.webToolsBackend as import('../../src/shared/protocol.js').FrozenWebToolsBackend | undefined;
    const plan = canonicalRecord({ dispatchAllowed: true, providerResolutionPlanDigest: resolution?.digest,
      webToolsBackendDigest: backend && canonicalRecord(backend).digest });
    db.exec('BEGIN');
    try {
      db.prepare("INSERT INTO analysis_task_intents(task_intent_id,book_id,kind,contract_version,goal,created_at,canonical_json,sha256,mode) VALUES (?,?,'baseline-manuscript-analysis','ai7.baseline-manuscript-analysis/1','Synthetic checking','now','{}',?,'first-baseline')").run(id, bookId, id.padEnd(64));
      if (resolution) db.prepare("INSERT INTO analysis_plan_records VALUES (?,1,'provider-resolution-plan',?,?,'now')").run(id, resolution.json, resolution.digest);
      db.prepare("INSERT INTO analysis_plan_records VALUES (?,1,'plan-envelope',?,?,'now')").run(id, plan.json, plan.digest);
      db.prepare("INSERT INTO analysis_run_authorizations VALUES (?,?,?,'standard-direct','standard-direct-dispatch','now','{}',?,'now')").run(id, id, plan.digest, id.padEnd(64));
      db.prepare("INSERT INTO analysis_run_records VALUES (?,?,?,'now','{}',?)").run(id, id, id, id.padEnd(64));
      const pins = freezeTaskSkills(db, id, { live: null, operationalScope: policy.operationalScope!, policy }, choices);
      const authorized = canonicalRecord({ runRecordId: id, ...pins });
      db.prepare("INSERT INTO analysis_run_states VALUES (?,1,'authorized','now',?,?), (?,2,'executing','now','{}',?)")
        .run(id, authorized.json, authorized.digest, id, id.padEnd(64));
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return () => openTaskSkills(db, { runRecordId: id, bookId, runBudgetCeiling: 'unset', ...(backend && { webToolsBackend: backend }) }, policy);
  }

  it('matches preview, authorization and use to the two frozen AI7 functions separately', () => {
    const policy = resolveSourceCheckoutLaunchPolicySync('', 'ordinary-production', { ...ORDINARY_PRODUCTION_ALLOWED_BINDINGS[0]!, credentialReference: randomUUID() });
    const launch = { live: null, operationalScope: 'ordinary-production', policy } as const;
    const backendId = 'search-tinyfish';
    const configured = { source: 'configured-backend', backendId };
    const native = { source: 'model-native' };
    const local = { source: 'this-computer' };
    const backend = { backendId, selectionSource: 'configured-backend' };
    const channel = { backendId: 'synthetic-model', selectionSource: 'model-channel' };
    const tools = ['WebSearch', 'WebFetch'].map(tool => {
      const id = skills.keep({ ...acquired({ 'SKILL.md': text('先用 ' + tool + ' 核对。') }), sourcePath: randomUUID() }).skillId;
      optIn(id, 'manual');
      return id;
    });
    for (const [webToolsBackend, webAccess, version, expected] of [
      [channel, { search: native, read: native }, 'v39', [false, false]],
      [channel, { search: native, read: local }, 'v39', [false, true]],
      [backend, { search: configured, read: native }, 'v39', [true, false]],
      [backend, { search: configured, read: local }, 'v39', [true, true]],
      [channel, undefined, 'v39', [false, false]],
      [channel, { search: configured, read: local }, 'v39', [false, false]],
      [backend, undefined, 'v39', [false, false]],
      [backend, undefined, 'v38', [true, true]],
      [undefined, undefined, 'v39', [false, false]],
    ] as const) {
      const provider = { webToolsBackend, webAccess, selectedPolicyIdentity: { providerProcessingVersion: version } };
      const envelope = { dispatchAllowed: true, webToolsBackendDigest: webToolsBackend && canonicalRecord(webToolsBackend).digest };
      tools.forEach((skillId, index) => {
        const choices = { requestedSkillIds: [skillId], excludedSkillIds: [] };
        const preview = previewTaskSkills(db, bookId, [{ categoryId: null, kind: 'baseline-manuscript-analysis', goal: '', envelope, provider, background: false }], launch, choices);
        expect(preview.problem?.code).toBe(expected[index] ? undefined : 'SKILL_TOOL_UNAVAILABLE');
        if (!expected[index]) expect(() => run(choices, policy, provider)).toThrow();
        else {
          const use = run(choices, policy, provider)()!;
          use.message(1, 'unit');
          expect(use.current(1)).toBe(true);
          expect(use.categories(1).contractCategories?.has('imported-skill-reference')).toBe(true);
          expect(use.usageFor(2)).toBeUndefined();
        }
      });
    }
  });

  it('limits fanout to the stock version 4 ordinary foreground profile', () => {
    const policy = resolveSourceCheckoutLaunchPolicySync('', 'ordinary-production', { ...ORDINARY_PRODUCTION_ALLOWED_BINDINGS[0]!, credentialReference: randomUUID() });
    const launch = { live: null, operationalScope: 'ordinary-production', policy } as const;
    const envelope = { dispatchAllowed: true, compositionVersion: 4, compositionOptions: { version: 4, subagents: STOCK_TYPOS_FANOUT } };
    const part = { kind: 'editorial-review/typos-and-usage', envelope, background: false };
    expect(plannedTaskTakesSkills(part, launch)).toBe(true);
    for (const change of [{ background: true }, { kind: 'baseline-manuscript-analysis' }, { envelope: { ...envelope, compositionVersion: 3 } },
      { envelope: { ...envelope, compositionVersion: 5 } }, { envelope: { ...envelope, compositionOptions: {} } }])
      expect(plannedTaskTakesSkills({ ...part, ...change }, launch)).toBe(false);
  });

  it('keeps opt-in distinct from procedure permission, priority, exclusion, conflict and budget', () => {
    const skillId = keep();
    expect(run()()).toBeNull();
    optIn(skillId);
    expect(run({ requestedSkillIds: [], excludedSkillIds: [skillId] })()).toBeNull();
    expect(() => run({ requestedSkillIds: [skillId], excludedSkillIds: [skillId] })).toThrow(/不使用/u);
    const production = resolveSourceCheckoutLaunchPolicySync('', 'ordinary-production', { ...ORDINARY_PRODUCTION_ALLOWED_BINDINGS[0]!, credentialReference: randomUUID() });
    expect(production.denialReason).toBeNull();
    expect(run(undefined, production)()?.suffix).toContain('体例');
    const procedureOnly = structuredClone(production);
    for (const rule of procedureOnly.providerProcessing.admittedRules!) {
      Object.assign(rule, { outboundDataCategories: ['editor-task-instruction'] });
    }
    expect(run(undefined, procedureOnly)()).toBeNull();
    expect(run(undefined, resolveSourceCheckoutLaunchPolicySync('', 'developer-live'))()).toBeNull();
    const additional = (body: string) => {
      const id = skills.keep({ ...acquired({ 'SKILL.md': text(body) }), sourcePath: randomUUID() }).skillId;
      optIn(id, 'manual');
      return id;
    };
    const yes = additional('必须保留标点。'), no = additional('禁止保留标点。');
    expect(() => run({ requestedSkillIds: [yes, no], excludedSkillIds: [] })).toThrow(/矛盾/u);
    expect(() => run({ requestedSkillIds: [additional('a'.repeat(8300))], excludedSkillIds: [] })).toThrow();
    const topic = skills.keep({ ...acquired({ 'SKILL.md': '---\nname: citations\ndescription: Academic footnotes.\n---\nVerify source dates.' }), sourcePath: randomUUID() }).skillId;
    optIn(topic);
    const loaded = run({ requestedSkillIds: [yes, yes], excludedSkillIds: [] })()!;
    expect(loaded.message(1, 'first')).not.toContain('Verify source dates.');
    expect(loaded.message(2, 'citations')).toContain('Verify source dates.');
    expect(loaded.usageFor(2)?.at(-1)?.pin.skillId).toBe(topic);
    expect(loaded.usage.map(({ pin }) => pin.skillId)).toEqual([yes, skillId]);
  });

  it('replays only the pinned synthetic payload on the deterministic harness and refuses withdrawal', async () => {
    const skillId = keep();
    optIn(skillId, 'manual');
    expect(run()()).toBeNull();
    const reopen = run({ requestedSkillIds: [skillId], excludedSkillIds: [], references: [{ skillId, path: 'style.md' }] });
    const sources = reopen()!;
    expect(sources.suffix).toContain('体例一');
    expect(sources.suffix).not.toContain('not referenced');
    adopt(skillId, { ...FIRST, 'style.md': '体例二' });
    expect(reopen()).toMatchObject({ digest: sources.digest, usage: sources.usage });
    const fixture = await loadModelFixture(fileURLToPath(new URL('../fixtures/model/', import.meta.url)), 'synthetic-usage-ceiling');
    const sessionId = randomUUID();
    const systemPrompt = BASELINE_PROMPT_CONTRACT.systemPrompt;
    const message = `分析单元 1/1 · 单元摘要 ${'0'.repeat(64)}\n[blk_${'a'.repeat(24)}] (paragraph) 合成段落。` + sources.suffix;
    const sent: string[] = [];
    const harness = await prepareExecution({
      sessionId, route: LOCAL_DETERMINISTIC_ROUTE, model: LOCAL_DETERMINISTIC_MODEL, systemPrompt, promptContractDigest: BASELINE_PROMPT_CONTRACT_DIGEST,
      adapterFactory: (codes) => new Ai7LocalDeterministicAdapter(fixture, BASELINE_PROMPT_CONTRACT_DIGEST, codes),
      gate: (payload) => {
        const result = evaluateEgress(payload, { bindingDigest: sources.digest, route: LOCAL_DETERMINISTIC_ROUTE, model: LOCAL_DETERMINISTIC_MODEL,
          systemPrompt, admittedUserMessages: new Set([message]), outboundDataCategory: 'public-or-synthetic',
          policy: { operationalScope: 'development-ci', providerProcessingVersion: 'v1', liveTransmissionAllowed: false, authorizedLiveTransmissionCount: 0 } },
        { currentBindingDigest: () => sources.current() ? sources.digest : null, acceptedOutputDigests: new Set() });
        if (result.decision === 'transmit-local') sent.push(lastUserMessageText(payload)!);
        return result;
      },
      onTransmitTicket: () => { throw Error('unexpected remote'); },
    });
    try {
      harness.bindExecution({ harnessSessionId: sessionId, behaviorCompositionDigest: harness.composition.digest, promptContractDigest: BASELINE_PROMPT_CONTRACT_DIGEST });
      expect((await harness.submitUnit(message)).terminal).toBe('completed');
      use.withdraw(skillId);
      expect(sources.current()).toBe(false);
      expect((await harness.submitUnit(message)).terminal).toBe('interrupted');
      expect(sent).toEqual([message]);
    } finally { await harness.finish(); }
  });
});
