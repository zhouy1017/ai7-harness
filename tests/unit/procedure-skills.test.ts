import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { canonicalRecord } from '../../src/service/analysis/canonical.js';
import { freezeTaskSkills, openTaskSkills, previewLaunchSkills, type EditorSkillChoices } from '../../src/service/analysis/task-skills.js';
import { createBaselineSchema } from '../../src/service/baseline-schema.js';
import { acquireSkillFiles, ImportedSkills } from '../../src/service/imported-skills.js';
import { ImportedSkillExecution, type SkillUseMode, type SkillUseScope } from '../../src/service/imported-skill-execution.js';
import { ImportedSkillUpdates } from '../../src/service/imported-skill-updates.js';
import { SkillAuthoring } from '../../src/service/skill-authoring.js';
import { resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { resolveProcedureForKind } from '../../src/service/procedures/composite.js';
import { recordProcedurePlanPin, seedPreinstalledProcedures } from '../../src/service/procedures/definition-store.js';
import { inspectProcedureDefinition, resolveProcedurePin, saveProcedureDefinition } from '../../src/service/procedures/editable.js';
import { decodeRequest } from '../../src/service/request-frames.js';
import type { TaskSkillChoices } from '../../src/shared/protocol/skill-library.js';
import type { EditableProcedureProjection, ProcedureSkillInput, ProcedureStageDefinition } from '../../src/shared/protocol/procedures.js';

/** Issue #1772 (K6): what a saved procedure version may say about imported Skills, on the real schema with synthetic Skills. */
const FULL_REVIEW = 'ai7-procedure/full-review', TYPOS = 'ai7-procedure/review-typos-and-usage', LOCAL = 'ai7-procedure/local-text-check';
const MODEL_MEMBERS = ['typos-and-usage', 'style-and-format', 'plot-consistency'];
let db: DatabaseSync;
let skills: ImportedSkills;
let updates: ImportedSkillUpdates;

const text = (name: string, body: string): string => `---\nname: ${name}\ndescription: Synthetic.\n---\n\n${body}\n`;
const acquired = (source: string, files: Readonly<Record<string, string>>) =>
  acquireSkillFiles({ source, files: Object.entries(files).map(([path, value]) => ({ path, bytes: Buffer.from(value) })) });
const keep = (name: string, files: Readonly<Record<string, string>> = { 'SKILL.md': text(name, '先读 [体例](style.md) 和 [附录](more.md)。'), 'style.md': '体例', 'more.md': '附录' }): string =>
  skills.keep(acquired(`https://example.invalid/synthetic/${name}`, files)).skillId;
function retire(skillId: string): void {
  const author = new SkillAuthoring(db);
  author.retire(skillId, author.previewRetirement(skillId).reviewDigest);
}
/** One edit of the newest version, through the exact request frame the workbench uses. */
function save(id: string, change: { skills?: readonly ProcedureSkillInput[]; title?: string; stages?: readonly ProcedureStageDefinition[]; copy?: boolean } = {}): EditableProcedureProjection {
  const { procedureId, version, digest, document } = inspectProcedureDefinition(db, id);
  const input = { procedureId: change.copy ? null : id, basedOn: { procedureId, version, digest }, title: change.title ?? document.title,
    editorInstruction: document.editorInstruction, stages: change.stages ?? document.stages, ...(change.skills === undefined ? {} : { skills: change.skills }) };
  const request = decodeRequest(new TextEncoder().encode(JSON.stringify({ id: randomUUID(), op: 'procedureLibrary', input: { action: 'save', input } })));
  return saveProcedureDefinition(db, (request as unknown as { input: { input: typeof input } }).input.input, new Date());
}
const code = (action: () => unknown): string => { try { action(); return 'accepted'; } catch (error) { return (error as { code?: string }).code ?? String(error); } };
const versions = (): number => Number(db.prepare('SELECT count(*) AS n FROM procedure_definition_versions').get()!.n);
const given = (saved: EditableProcedureProjection, categoryId: string): string[] =>
  (resolveProcedureForKind(db, saved, `editorial-review/${categoryId}`).document.skills ?? []).map(({ name }) => name);

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  createBaselineSchema(db);
  seedPreinstalledProcedures(db);
  skills = new ImportedSkills(db);
  updates = new ImportedSkillUpdates(db, skills);
});
afterEach(() => db.close());

it('names a Skill as it is now, keeps it through other edits, and leaves a procedure without Skills exactly as it was', () => {
  const before = inspectProcedureDefinition(db, TYPOS), skillId = keep('plain');
  expect(Object.keys(before.document)).not.toContain('skills');
  const bound = save(TYPOS, { skills: [{ skillId, references: ['style.md'] }] });
  const revisionId = skills.currentRevisionId(skillId);
  expect(bound.document.skills).toEqual([{ skillId, references: ['style.md'], revisionId, name: 'plain' }]);
  expect(bound.document.stages).toEqual(before.document.stages);
  expect(resolveProcedurePin(db, before.versions[0]!)).toEqual(before.document);
  // Naming it granted nothing, and an edit that does not speak of Skills keeps them.
  expect(db.prepare('SELECT count(*) AS n FROM imported_skill_execution_events').get()!.n).toBe(0);
  expect(save(TYPOS, { title: '改名' }).document.skills).toEqual(bound.document.skills);
  const copied = save(TYPOS, { copy: true, title: '另存' });
  expect([copied.procedureId === TYPOS, copied.document.skills]).toEqual([false, bound.document.skills]);
  // An empty list takes them out, and the document is then the one a version without Skills always had.
  const cleared = save(TYPOS, { skills: [], title: before.document.title });
  expect(cleared.document).toEqual({ ...before.document, version: cleared.version });
});

it('keeps the earlier version word for word when the Skill changes, and records the new revision only in a later save', () => {
  const skillId = keep('plain'), first = save(TYPOS, { skills: [{ skillId }] });
  const { candidate } = updates.keep(skillId, acquired('https://example.invalid/synthetic/plain', { 'SKILL.md': text('plain', '只看标点。') }), randomUUID());
  updates.adopt(candidate!.candidateId, { reviewDigest: candidate!.reviewDigest, acceptItems: candidate!.acceptItems, upstreamPaths: [] });
  expect(resolveProcedurePin(db, first)).toEqual(first.document);
  expect(skills.currentRevisionId(skillId)).not.toBe(first.document.skills![0]!.revisionId);
  expect(save(TYPOS, { title: '改名' }).document.skills).toEqual(first.document.skills);
  expect(save(TYPOS, { skills: [{ skillId }] }).document.skills![0]!.revisionId).toBe(skills.currentRevisionId(skillId));
  expect(code(() => save(TYPOS, { skills: [{ skillId, references: ['style.md'] }] }))).toBe('PROCEDURE_SKILL_REFERENCE_INVALID');
});

it('keeps a deleted Skill of a composite only unchanged, and never for more members or other files', () => {
  const skillId = keep('plain'), other = keep('other');
  const binding = { skillId, categoryIds: ['style-and-format'], references: ['style.md'] };
  const bound = save(FULL_REVIEW, { skills: [binding] }).document.skills!;
  retire(skillId);
  const before = versions();
  for (const [name, change] of [['every member', { categoryIds: undefined }], ['another member', { categoryIds: ['plot-consistency'] }], ['one more member', { categoryIds: ['style-and-format', 'typos-and-usage'] }],
    ['no file', { references: undefined }], ['another file', { references: ['more.md'] }], ['one more file', { references: ['style.md', 'more.md'] }]] as const) {
    expect(code(() => save(FULL_REVIEW, { skills: [{ ...binding, ...change } as ProcedureSkillInput] })), name).toBe('PROCEDURE_SKILL_NOT_FOUND');
  }
  expect(versions()).toBe(before);
  // Any other edit still saves, whether it repeats the binding or does not speak of Skills.
  expect(save(FULL_REVIEW, { title: '改名' }).document.skills).toEqual(bound);
  expect(save(FULL_REVIEW, { skills: [binding, { skillId: other }] }).document.skills).toMatchObject([bound[0], { skillId: other }]);
  expect(save(FULL_REVIEW, { skills: [binding, { skillId: other, categoryIds: ['plot-consistency'], references: ['more.md'] }] }).document.skills).toEqual([bound[0], expect.objectContaining({ skillId: other, categoryIds: ['plot-consistency'], references: ['more.md'] })]);
  expect(save(FULL_REVIEW, { skills: [{ skillId: other }] }).document.skills).toHaveLength(1);
  // Once taken out it is no longer there to name again.
  expect(code(() => save(FULL_REVIEW, { skills: [binding] }))).toBe('PROCEDURE_SKILL_NOT_FOUND');
});

it('gives each member of a composite its own Skills, and refuses one named for a member that takes none', () => {
  const shared = keep('shared'), style = keep('style');
  const saved = save(FULL_REVIEW, { skills: [{ skillId: shared }, { skillId: style, categoryIds: ['style-and-format'] }] });
  expect(MODEL_MEMBERS.map((categoryId) => given(saved, categoryId))).toEqual([['shared'], ['shared', 'style'], ['shared']]);
  expect(resolveProcedureForKind(db, saved, 'factual-review').document.skills).toBeUndefined();
  expect(resolveProcedureForKind(db, saved, 'local-text-check').document.skills).toBeUndefined();
  for (const categoryIds of [['factual-review'], ['local-text-check'], ['style-and-format', 'factual-review'], ['unknown']]) {
    expect(code(() => save(FULL_REVIEW, { skills: [{ skillId: style, categoryIds }] })), categoryIds.join()).toBe('PROCEDURE_SKILLS_UNSUPPORTED');
  }
  // 空闲时处理 takes the member out of those that can use Skills: named alone it is refused, as one of all it goes without.
  const from = saved.document.members!.slice(0, 2).reduce((sum, member) => sum + member.stageCount, 0);
  const stages = saved.document.stages.map((stage, index) => index >= from && index < from + 4 && ['chunked-review', 'cross-chapter-consistency'].includes(stage.stageType) ? { ...stage, deferred: true as const } : stage);
  expect(code(() => save(FULL_REVIEW, { stages }))).toBe('PROCEDURE_SKILLS_UNSUPPORTED');
  const idle = save(FULL_REVIEW, { stages, skills: [{ skillId: shared }] });
  expect(MODEL_MEMBERS.map((categoryId) => given(idle, categoryId))).toEqual([['shared'], [], ['shared']]);
});

it('holds each task to four Skills, and refuses kinds and settings no Skill can serve', () => {
  const five = ['a', 'b', 'c', 'd', 'e'].map((name) => keep(name));
  expect(code(() => save(TYPOS, { skills: five.map((skillId) => ({ skillId })) }))).toBe('PROCEDURE_SKILLS_TOO_MANY');
  expect(save(TYPOS, { skills: five.slice(1).map((skillId) => ({ skillId })) }).document.skills).toHaveLength(4);
  expect(code(() => save(FULL_REVIEW, { skills: five.map((skillId) => ({ skillId })) }))).toBe('PROCEDURE_SKILLS_TOO_MANY');
  expect(save(FULL_REVIEW, { skills: five.map((skillId, index) => ({ skillId, categoryIds: [MODEL_MEMBERS[index % 3]!] })) }).document.skills).toHaveLength(5);
  const [skillId] = five as [string];
  expect(code(() => save(TYPOS, { skills: [{ skillId, categoryIds: ['typos-and-usage'] }] }))).toBe('PROCEDURE_SKILLS_INVALID');
  for (const id of [LOCAL, 'ai7-procedure/factual-claim-check', 'ai7-procedure/review-run-synthesis']) {
    expect(code(() => save(id, { skills: [{ skillId }] })), id).toBe('PROCEDURE_SKILLS_UNSUPPORTED');
  }
  expect(code(() => save(TYPOS, { skills: [{ skillId: randomUUID() }] }))).toBe('PROCEDURE_SKILL_NOT_FOUND');
  for (const repeated of [[{ skillId }, { skillId }], [{ skillId, references: ['style.md', 'style.md'] }]]) expect(code(() => save(TYPOS, { skills: repeated }))).toBe('PROCEDURE_SKILLS_INVALID');
  for (const path of ['SKILL.md', '../style.md', 'absent.md']) expect(code(() => save(TYPOS, { skills: [{ skillId, references: [path] }] })), path).toBe('PROCEDURE_SKILL_REFERENCE_INVALID');
});

it('refuses at the request frame whatever is not exactly a reference', () => {
  const skillId = keep('plain'), before = versions();
  for (const bad of [null, {}, [null], [skillId], [{}], [{ skillId: 'plain' }], [{ skillId, mode: 'automatic' }], [{ skillId, revisionId: randomUUID() }], [{ skillId, name: 'plain' }], [{ skillId, tools: ['webfetch'] }],
    [{ skillId, categoryIds: [] }], [{ skillId, categoryIds: null }], [{ skillId, references: [] }], [{ skillId, references: [1] }], [{ skillId, references: ['a'.repeat(241)] }], Array(17).fill({ skillId })]) {
    expect(() => save(TYPOS, { skills: bad as never }), JSON.stringify(bad).slice(0, 80)).toThrow();
  }
  expect(versions()).toBe(before);
});

// ---- One task of such a procedure, as it is previewed and as it is authorized ------------------------------------------

const [bookId, otherBookId] = [randomUUID(), randomUUID()];
const KIND = 'editorial-review/typos-and-usage', GOAL = 'Checking';
const POLICY = resolveSourceCheckoutLaunchPolicySync('');
const LAUNCH = { live: null, operationalScope: 'development-ci', policy: POLICY } as const;
const choose = (requestedSkillIds: readonly string[], excludedSkillIds: readonly string[] = [], references?: TaskSkillChoices['references']): EditorSkillChoices => ({ requestedSkillIds, excludedSkillIds, references });
function addBooks(): void {
  for (const id of [bookId, otherBookId]) db.prepare("INSERT INTO books (book_id, stable_identity, title, created_at) VALUES (?, ?, '合成图书', 'now')").run(id, `book:${id}`);
}
const execution = () => new ImportedSkillExecution(db, skills, () => null);
function optIn(skillId: string, mode: SkillUseMode = 'automatic', scope: SkillUseScope = { kind: 'books', bookIds: [bookId] }): string {
  const { revisionId, reviewDigest, compatibility } = execution().preview(skillId);
  execution().optIn({ skillId, revisionId, reviewDigest, mode, scope, acceptedOmissions: compatibility.omissions.map(({ message }) => message) });
  return skillId;
}
function adopt(skillId: string, name: string, files: Readonly<Record<string, string>>): void {
  const { candidate } = updates.keep(skillId, acquired(`https://example.invalid/synthetic/${name}`, files), randomUUID());
  updates.adopt(candidate!.candidateId, { reviewDigest: candidate!.reviewDigest, acceptItems: candidate!.acceptItems, upstreamPaths: [] });
}
const PLAN = { dispatchAllowed: true };
const previewed = (procedure: EditableProcedureProjection, choices?: EditorSkillChoices, background = false, plan: object = PLAN, launch: Parameters<typeof previewLaunchSkills>[3] = LAUNCH) =>
  previewLaunchSkills(db, bookId, [{ categoryId: 'typos-and-usage', kind: KIND, goal: GOAL, envelope: plan, background, procedure: { procedureId: procedure.procedureId, version: procedure.version, digest: procedure.digest } }], launch, choices);
/** The authorization of one Run over a plan that pins this version, in the transaction its owner uses. */
function authorize(procedure: EditableProcedureProjection, choices?: EditorSkillChoices, startWhen: 'now' | 'idle' = 'now', plan: object = PLAN, launch: Parameters<typeof freezeTaskSkills>[2] = LAUNCH) {
  const id = randomUUID(), envelope = canonicalRecord({ ...plan, id });
  db.exec('BEGIN');
  try {
    db.prepare("INSERT INTO analysis_task_intents(task_intent_id,book_id,kind,contract_version,goal,created_at,canonical_json,sha256,mode) VALUES (?,?,?,'ai7.editorial-review/2',?,'now','{}',?,'review-first')").run(id, bookId, KIND, GOAL, id.padEnd(64));
    db.prepare("INSERT INTO analysis_plan_records VALUES (?,1,'plan-envelope',?,?,'now')").run(id, envelope.json, envelope.digest);
    db.prepare("INSERT INTO analysis_plan_versions VALUES (?,?,1,NULL,?,'now','{}',?)").run(id, id, envelope.digest, id.padEnd(64));
    recordProcedurePlanPin(db, id, envelope.digest, procedure.procedureId, procedure.version);
    db.prepare("INSERT INTO analysis_run_authorizations VALUES (?,?,?,'standard-direct','standard-direct-dispatch','now','{}',?,?)").run(id, id, envelope.digest, id.padEnd(64), startWhen);
    db.prepare("INSERT INTO analysis_run_records VALUES (?,?,?,'now','{}',?)").run(id, id, id, id.padEnd(64));
    const frozen = freezeTaskSkills(db, id, launch, choices);
    const state = canonicalRecord({ runRecordId: id, ...frozen });
    db.prepare("INSERT INTO analysis_run_states VALUES (?,1,'authorized','now',?,?), (?,2,'executing','now','{}',?)").run(id, state.json, state.digest, id, id.padEnd(64));
    db.exec('COMMIT');
    return { frozen: frozen.importedSkills, open: () => openTaskSkills(db, { runRecordId: id, bookId, runBudgetCeiling: 'unset' }, POLICY) };
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
const runs = (): number => Number(db.prepare('SELECT count(*) AS n FROM analysis_run_records').get()!.n);
const single = (body: string, name: string): string => keep(name, { 'SKILL.md': text(name, body) });

it('puts the editor’s Skills first, the procedure’s next and the automatic ones last, each once, and says which came from the procedure', () => {
  addBooks();
  const editor = optIn(single('合成方法甲。', 'editor'), 'manual'), bound = optIn(single('合成方法乙。', 'bound')), automatic = optIn(single('合成方法丙。', 'checking'));
  const procedure = save(TYPOS, { skills: [{ skillId: bound }] });
  expect(previewed(procedure)).toMatchObject({ problem: null, tasks: [{ selected: [{ skillId: bound, requested: false }, { skillId: automatic, requested: false }],
    procedureSkills: [{ skillId: bound, name: 'bound', state: 'usable', updated: false, code: null, message: null }] }] });
  const both = choose([editor, bound]);
  expect(previewed(procedure, both)!.tasks[0]!.selected.map(({ skillId, requested }) => [skillId, requested])).toEqual([[editor, true], [bound, true], [automatic, false]]);
  const { frozen, open } = authorize(procedure, both);
  expect(frozen!.selected.map(({ pin, fromProcedure }) => [pin.skillId, fromProcedure])).toEqual([[editor, undefined], [bound, true], [automatic, undefined]]);
  // The editor's own choice stays recorded apart from what the procedure added.
  expect(frozen!.choices).toEqual(both);
  expect(authorize(procedure).frozen!.choices).toEqual({ requestedSkillIds: [], excludedSkillIds: [] });
  expect(open()!.suffix.match(/合成方法[甲乙丙]/gu)).toEqual(['合成方法甲', '合成方法乙', '合成方法丙']);
});

it('leaves a task alone whose procedure names no Skill, and whose plan is older than the references', () => {
  addBooks();
  const stock = inspectProcedureDefinition(db, TYPOS);
  expect(previewed(stock)).toBeUndefined();
  const before = authorize(stock);
  expect([before.frozen, before.open()]).toEqual([undefined, null]);
  const bound = optIn(single('合成方法乙。', 'bound'), 'manual');
  save(TYPOS, { skills: [{ skillId: bound }] });
  expect(before.open()).toBeNull();
  expect(authorize(stock).frozen).toBeUndefined();
  expect(previewed(stock, choose([]))!.tasks[0]).not.toHaveProperty('procedureSkills');
});

it('refuses a Skill that cannot be used, in the words of its preview, and starts without it only when the editor turns it off', () => {
  addBooks();
  const cases: Record<string, [string, string, string?]> = {
    never: [single('合成。', 'never'), 'SKILL_NOT_OPTED_IN'],
    blocked: [keep('blocked', { 'SKILL.md': text('blocked', '运行 scripts/check.py 。'), 'scripts/check.py': 'print(1)' }), 'SKILL_NOT_OPTED_IN'],
    withdrawn: [optIn(single('合成。', 'withdrawn')), 'SKILL_WITHDRAWN'], deleted: [optIn(single('合成。', 'deleted')), 'SKILL_WITHDRAWN'],
    elsewhere: [optIn(single('合成。', 'elsewhere'), 'automatic', { kind: 'books', bookIds: [otherBookId] }), 'SKILL_BOOK_NOT_SELECTED'],
    tool: [optIn(single('先用 WebSearch 检索。', 'tool')), 'SKILL_TOOL_UNAVAILABLE'], manual: [optIn(single('合成。', 'manual'), 'manual'), 'SKILL_MANUAL_ONLY'],
    changed: [optIn(single('合成。', 'changed')), 'SKILL_REVISION_CHANGED'], long: [optIn(single('长'.repeat(8_300), 'long')), 'SKILL_TEXT_TOO_LONG'],
    file: [optIn(keep('file')), 'SKILL_REFERENCE_NOT_FOUND', 'style.md'],
  };
  const procedures = Object.entries(cases).map(([name, [skillId, expected, path]]) => [name, skillId, expected, save(TYPOS, { copy: true, skills: [{ skillId, ...(path === undefined ? {} : { references: [path] }) }] })] as const);
  execution().withdraw(cases.withdrawn![0]);
  retire(cases.deleted![0]);
  adopt(cases.changed![0], 'changed', { 'SKILL.md': text('changed', '合成二。') });
  // The named file is gone from the revision opted in to now: nothing else is handed over in its place.
  adopt(cases.file![0], 'file', { 'SKILL.md': text('file', '先读 [附录](more.md)。'), 'more.md': '附录' });
  optIn(cases.file![0]);
  for (const [name, skillId, expected, procedure] of procedures) {
    const shown = previewed(procedure)!;
    expect(shown.problem, name).toMatchObject({ code: expected, message: expect.stringContaining(`《${name}》`) });
    expect(shown.tasks[0], name).toMatchObject({ selected: [], procedureSkills: [{ skillId, name, state: 'unusable', code: expected, message: expect.stringMatching(/\p{Script=Han}/u) }] });
    expect(code(() => authorize(procedure)), name).toBe(expected);
    expect(runs(), name).toBe(0);
  }
  expect(previewed(procedures.at(-1)![3])!.problem!.message).toContain('style.md');
  for (const [name, skillId, , procedure] of procedures) {
    const off = previewed(procedure, choose([], [skillId]))!;
    expect(off, name).toMatchObject({ problem: null, tasks: [{ selected: [], procedureSkills: [{ skillId, state: 'excluded', code: null }] }] });
    // Neither used nor kept in reserve for a later unit.
    expect(JSON.stringify((({ selected, candidates }) => [selected, candidates])(authorize(procedure, choose([], [skillId])).frozen!)), name).not.toContain(skillId);
  }
  // Turning it off granted nothing, and naming a manual Skill is the editor's own act for this one task.
  const manual = procedures.find(([name]) => name === 'manual')!;
  expect(previewed(manual[3], choose([manual[1]]))).toMatchObject({ problem: null, tasks: [{ selected: [{ skillId: manual[1], requested: true }], procedureSkills: [{ state: 'usable' }] }] });
  expect(authorize(manual[3], choose([manual[1]])).frozen!.selected).toMatchObject([{ fromProcedure: true, pin: { skillId: manual[1] } }]);
  expect(code(() => authorize(manual[3]))).toBe('SKILL_MANUAL_ONLY');
  expect(code(() => authorize(manual[3], choose([manual[1]], [manual[1]])))).toBe('SKILL_EXCLUDED');
});

it('drops nothing to make room: too many, too long together and contradicting Skills refuse the task', () => {
  addBooks();
  const four = ['a', 'b', 'c', 'd'].map((name) => optIn(single(`合成 ${name}。`, name)));
  const extra = optIn(single('合成。', 'extra'), 'manual'), full = save(TYPOS, { copy: true, skills: four.map((skillId) => ({ skillId })) });
  expect(previewed(full)).toMatchObject({ problem: null, tasks: [{ selected: four.map((skillId) => ({ skillId })) }] });
  for (const read of [() => previewed(full, choose([extra]))!.problem!.code, () => code(() => authorize(full, choose([extra])))]) expect(read()).toBe('SKILL_SELECTION_INVALID');
  expect(previewed(full, choose([extra], [four[0]!]))!.problem).toBeNull();
  const [long, longer] = ['long', 'longer'].map((name) => optIn(single('长'.repeat(4_500), name)));
  const [yes, no] = [optIn(single('必须保留标点。', 'yes')), optIn(single('禁止保留标点。', 'no'))];
  for (const [pair, expected] of [[[long!, longer!], 'SKILL_TEXT_TOO_LONG'], [[yes, no], null]] as const) {
    const procedure = save(TYPOS, { copy: true, skills: pair.map((skillId) => ({ skillId })) }), shown = previewed(procedure)!;
    expect(shown.problem!.code).toBe(expected ?? shown.problem!.code);
    expect(shown.problem!.message).toMatch(expected === null ? /矛盾/u : /\p{Script=Han}/u);
    // Each is usable by itself; it is the two together that the launch cannot take.
    expect(shown.tasks[0]!.procedureSkills!.map(({ state }) => state)).toEqual(['usable', 'usable']);
    expect(code(() => authorize(procedure))).toBe(shown.problem!.code);
    expect(previewed(procedure, choose([], [pair[1]]))!.problem).toBeNull();
  }
  expect(runs()).toBe(0);
});

it('uses the revision opted in to now and says so, while a started task keeps its own until the Skill is withdrawn', () => {
  addBooks();
  const skillId = optIn(single('合成方法甲。', 'bound')), procedure = save(TYPOS, { skills: [{ skillId }] }), started = authorize(procedure);
  adopt(skillId, 'bound', { 'SKILL.md': text('bound', '合成方法乙。') });
  expect(code(() => authorize(procedure))).toBe('SKILL_REVISION_CHANGED');
  expect(previewed(procedure)!.tasks[0]!.procedureSkills).toMatchObject([{ state: 'unusable', code: 'SKILL_REVISION_CHANGED' }]);
  optIn(skillId);
  expect(previewed(procedure)).toMatchObject({ problem: null, tasks: [{ procedureSkills: [{ state: 'usable', updated: true }] }] });
  expect(authorize(procedure).open()!.suffix).toContain('合成方法乙');
  expect(started.open()!.suffix).toContain('合成方法甲');
  execution().withdraw(skillId);
  expect(() => started.open()).toThrow();
});

it('gives a task started idle, under developer-live or on an unsupported plan no Skill of its procedure, and says so instead of leaving it out', () => {
  addBooks();
  const skillId = optIn(single('合成方法甲。', 'bound')), procedure = save(TYPOS, { skills: [{ skillId }] });
  const developer = { live: null, operationalScope: 'developer-live', policy: resolveSourceCheckoutLaunchPolicySync('', 'developer-live') } as const;
  const fanout = { ...PLAN, compositionOptions: { subagents: {} } };
  for (const [name, preview, start] of [
    ['idle', () => previewed(procedure, undefined, true), () => authorize(procedure, undefined, 'idle')],
    ['developer-live', () => previewed(procedure, undefined, false, PLAN, developer), () => authorize(procedure, undefined, 'now', PLAN, developer)],
    ['plan', () => previewed(procedure, undefined, false, fanout), () => authorize(procedure, undefined, 'now', fanout)],
  ] as const) {
    expect(preview(), name).toMatchObject({ problem: { code: 'SKILL_TASK_NOT_AUTHORIZED', message: expect.stringContaining('《bound》') }, tasks: [{ usable: false, selected: [], procedureSkills: [{ state: 'unusable' }] }] });
    expect(code(start), name).toBe('SKILL_TASK_NOT_AUTHORIZED');
  }
  expect(runs()).toBe(0);
  expect(previewed(procedure, choose([], [skillId]), true)!.problem).toBeNull();
  expect(authorize(procedure, choose([], [skillId]), 'idle').frozen).toBeUndefined();
});
