import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { EditorSkillChoices } from '../../src/service/analysis/task-skills.js';
import { ImportedSkillUpdates } from '../../src/service/imported-skill-updates.js';
import { ImportedSkillExecution } from '../../src/service/imported-skill-execution.js';
import { acquireSkillFiles, ImportedSkills } from '../../src/service/imported-skills.js';
import { resolveSourceCheckoutLaunchPolicy } from '../../src/service/launch-policy.js';
import { loadModelFixture } from '../../src/service/provider/model-fixture.js';
import { EditorialStore } from '../../src/service/store.js';
import { launchFromSnapshot, type SwitchedLaunch } from '../../src/service/task-launch-snapshots.js';
import { BASELINE_ANALYSIS_KIND, BASELINE_ANALYSIS_TASK_GOAL, type LaunchPolicyProjection } from '../../src/shared/protocol.js';
import { importSample1Book, pinEditorialWorkspaceProfileRevision2, recordMissingCredentialConnection } from '../support/sample1-baseline.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

// #1771 W3: 改用 changes where a search or a page is read, never which Skills take part. The real store and ledger on the admitted
// sample1 with synthetic Skills under development-ci with a synthetic switch marker; every Run waits and none is sent.
let roots: ServiceTestRoots, store: EditorialStore, db: DatabaseSync, use: ImportedSkillExecution, policy: LaunchPolicyProjection, bookId: string;

beforeEach(async () => {
  roots = await createSeededServiceTestRoots('ai7-switch-skills-');
  policy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot);
  const route = await loadModelFixture(resolve(fileURLToPath(new URL('../fixtures/model/', import.meta.url))), 'sample1-baseline-happy');
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot, { induceUnprovableReconciliation: false, persistLegacyReviewedDraft: false, induceReimportProofTamper: false,
    induceAbandonObjectRemovalFailure: false, interruptAfterAbandonObjectRemoval: false,
    baselineAnalysisRoute: { fixtureIdentity: route.identity, fixtureSha256: route.sha256, fixtureLineage: route.lineage } });
  ({ bookId } = await importSample1Book(store, roots.codeRoot, '改用与技能'));
  await pinEditorialWorkspaceProfileRevision2(store, bookId);
  recordMissingCredentialConnection(store, 'L2 主编辑连接');
  db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
  use = new ImportedSkillExecution(db, new ImportedSkills(db), () => null);
});
afterEach(async () => { db.close(); store.close(); await roots.dispose(); });

/** One synthetic Skill the editor has turned on for every Book. */
function skill(name: string, mode: 'automatic' | 'manual'): string {
  const { skillId } = use.skills.keep(acquireSkillFiles({ source: name, files: [{ path: 'SKILL.md', bytes: Buffer.from(`---\nname: ${name}\ndescription: Synthetic checking.\n---\nSynthetic text of ${name}. [Guide](guide.md)`) },
    { path: 'guide.md', bytes: Buffer.from('Synthetic guide.') }] }));
  use.optIn({ ...use.preview(skillId), mode, scope: { kind: 'all-books' }, acceptedOmissions: [] });
  return skillId;
}

/** Start one Run and take it back before anything is sent. `switchedFrom` is recorded the way the launch of a review records it. */
function started(choices?: EditorSkillChoices, switchedFrom?: string): { runRecordId: string; choices: EditorSkillChoices | undefined; skillIds: string[] } {
  let work = store.createBaselineAnalysisPreparationWork(bookId, BASELINE_ANALYSIS_TASK_GOAL, null, policy);
  while (!work.done) work = store.advanceBaselineAnalysisPreparationWork(work.workId!);
  const { taskIntent, planEnvelope } = work.projection!;
  let snapshotId: string | undefined;
  if (switchedFrom !== undefined) {
    const input: SwitchedLaunch & Record<string, unknown> = { nativeWebSwitch: { runRecordId: switchedFrom, kind: BASELINE_ANALYSIS_KIND, abilities: ['search'] } };
    launchFromSnapshot(db, { clientCommandId: randomUUID(), bookId, kind: 'baseline-analysis', input }, () => ({ executionConfig: {}, binding: null }),
      (_choice, id) => { snapshotId = id; return { runId: randomUUID(), manuscript: null }; });
  }
  store.baselineAnalysisLedger.authorize(bookId, taskIntent!.taskIntentId, planEnvelope!.digest, 'when-online', undefined, snapshotId, choices);
  const row = db.prepare("SELECT s.run_record_id, s.canonical_json FROM analysis_run_states s WHERE s.state = 'authorized' ORDER BY s.rowid DESC LIMIT 1").get()!;
  store.baselineAnalysisLedger.cancelWaiting(bookId, taskIntent!.taskIntentId);
  const frozen = (JSON.parse(String(row.canonical_json)) as { importedSkills?: { choices: EditorSkillChoices; selected: Array<{ pin: { skillId: string } }>; candidates: Array<{ skillId: string }> } }).importedSkills;
  return { runRecordId: String(row.run_record_id), choices: frozen?.choices, skillIds: [...frozen?.selected.map(({ pin }) => pin.skillId) ?? [], ...frozen?.candidates.map((pin) => pin.skillId) ?? []].sort() };
}

const NOTHING_CHOSEN: EditorSkillChoices = { requestedSkillIds: [], excludedSkillIds: [] };

it.each([['no choices', undefined], ['an explicit empty choice', NOTHING_CHOSEN]] as const)('picks up no Skill that was turned on after the failed Run, with %s', (_name, chosen) => {
  const failed = started();
  const added = skill('added', 'automatic');
  expect(started(chosen, failed.runRecordId).skillIds).toEqual([]);
  // The same Task started the ordinary way does use it: the ceiling is the switch's own.
  expect(started(chosen).skillIds).toEqual([added]);
});

it.each([['no choices', undefined], ['an explicit empty choice', NOTHING_CHOSEN]] as const)('keeps a Skill the editor excluded out, with %s', (_name, chosen) => {
  const kept = skill('kept', 'automatic'), excluded = skill('excluded', 'automatic');
  const failed = started({ requestedSkillIds: [], excludedSkillIds: [excluded] });
  expect(failed.skillIds).toEqual([kept]);
  skill('added', 'automatic');
  expect(started(chosen, failed.runRecordId)).toMatchObject({ skillIds: [kept], choices: { excludedSkillIds: [excluded] } });
});

it('still requires the Skill the failed Run was told to use, and refuses the start once it is withdrawn', () => {
  const required = skill('required', 'manual');
  const failed = started({ requestedSkillIds: [required], excludedSkillIds: [] });
  expect(started(NOTHING_CHOSEN, failed.runRecordId)).toMatchObject({ skillIds: [required], choices: { requestedSkillIds: [required] } });
  use.withdraw(required);
  for (const chosen of [undefined, NOTHING_CHOSEN]) expect(() => started(chosen, failed.runRecordId)).toThrow('这个 Skill 已停用。');
});

it('refuses a Skill that is named only now', () => {
  const failed = started();
  const named = skill('named', 'manual');
  expect(() => started({ requestedSkillIds: [named], excludedSkillIds: [] }, failed.runRecordId)).toThrow('改用联网来源时不能更换技能');
});

function bind(skillIds: string[]) {
  const read = () => store.procedureLibrary({ action: 'inspect' }).procedures.find(entry => entry.procedureId === 'ai7-procedure/baseline-analysis')!;
  const { procedureId, version, digest, document } = read();
  store.procedureLibrary({ action: 'save', input: { procedureId, basedOn: { procedureId, version, digest }, title: document.title,
    editorInstruction: document.editorInstruction, stages: document.stages, skills: skillIds.map(skillId => ({ skillId })) } });
  const saved = read();
  store.procedureLibrary({ action: 'select', bookId, procedure: { procedureId, version: saved.version, digest: saved.digest } });
}

function preview(runRecordId: string) {
  const input = { clientCommandId: randomUUID(), goal: BASELINE_ANALYSIS_TASK_GOAL, update: null,
    nativeWebSwitch: { runRecordId, kind: BASELINE_ANALYSIS_KIND, abilities: ['search'] } };
  return store.previewTaskLaunch({ bookId, launch: { operation: 'launchBaselineAnalysis', input } }, policy).skills;
}

it('keeps procedure requirements separate from editor references and exclusions through preview and authorization', () => {
  const required = skill('required', 'automatic'), excluded = skill('excluded', 'automatic'), manual = skill('manual', 'manual');
  bind([required, excluded]);
  const choices = { requestedSkillIds: [manual], excludedSkillIds: [excluded], references: [{ skillId: manual, path: 'guide.md' }] };
  const failed = started(choices);
  skill('later', 'automatic');
  expect(preview(failed.runRecordId)).toMatchObject({ problem: null, tasks: [{ selected: [
    { skillId: manual, requested: true, references: ['guide.md'] }, { skillId: required, requested: false }],
    procedureSkills: [{ skillId: required, state: 'usable' }, { skillId: excluded, state: 'excluded' }] }] });
  expect(started(undefined, failed.runRecordId)).toMatchObject({ choices, skillIds: [manual, required].sort() });
  use.withdraw(required);
  expect(() => preview(failed.runRecordId)).toThrow('工序引用');
  expect(() => started(undefined, failed.runRecordId)).toThrow('工序引用');
});

it('remembers an exclusion even when it left no selected or reserve Skill', () => {
  const excluded = skill('excluded', 'automatic');
  bind([excluded]);
  const failed = started({ requestedSkillIds: [], excludedSkillIds: [excluded] });
  expect(preview(failed.runRecordId)).toMatchObject({ tasks: [{ selected: [], procedureSkills: [{ state: 'excluded' }] }] });
  expect(started(undefined, failed.runRecordId).skillIds).toEqual([]);
});

it('does not promote a reserve or drop a requirement when the procedure changes', () => {
  const first = skill('first', 'automatic'), reserve = skill('reserve', 'automatic');
  bind([first]);
  const failed = started();
  bind([reserve]);
  expect(() => preview(failed.runRecordId)).toThrow('不能更换技能');
  expect(() => started(undefined, failed.runRecordId)).toThrow('不能更换技能');
  expect(preview(started().runRecordId)).toMatchObject({ tasks: [{ selected: [{ skillId: reserve }] }] });
});

it('refuses a replacement grant even for the same revision and cannot append a new reference', () => {
  const skillId = skill('manual', 'manual');
  const choices = { requestedSkillIds: [skillId], excludedSkillIds: [] };
  const failed = started(choices);
  expect(() => started({ ...choices, references: [{ skillId, path: 'guide.md' }] }, failed.runRecordId)).toThrow('不能更换技能');
  use.withdraw(skillId);
  use.optIn({ ...use.preview(skillId), mode: 'manual', scope: { kind: 'all-books' }, acceptedOmissions: [] });
  expect(() => preview(failed.runRecordId)).toThrow('不能更换技能');
  expect(() => started(choices, failed.runRecordId)).toThrow('不能更换技能');
  expect(started(choices).skillIds).toEqual([skillId]);
});

it('rejects an adopted revision even after the editor has granted its use on new tasks', () => {
  const skillId = skill('original', 'manual');
  const choices = { requestedSkillIds: [skillId], excludedSkillIds: [] };
  const failed = started(choices);
  const updates = new ImportedSkillUpdates(db, use.skills);
  const { candidate } = updates.keep(skillId, acquireSkillFiles({ source: 'original', files: [
    { path: 'SKILL.md', bytes: Buffer.from('---\nname: original\ndescription: Synthetic checking.\n---\nNew method.') },
    { path: 'guide.md', bytes: Buffer.from('Synthetic guide.') }] }), randomUUID());
  updates.adopt(candidate!.candidateId, { reviewDigest: candidate!.reviewDigest, acceptItems: [], upstreamPaths: [] });
  use.optIn({ ...use.preview(skillId), mode: 'manual', scope: { kind: 'all-books' }, acceptedOmissions: [] });
  expect(() => preview(failed.runRecordId)).toThrow('不能更换技能');
  expect(() => started(undefined, failed.runRecordId)).toThrow('不能更换技能');
  expect(started(choices).skillIds).toEqual([skillId]);
});

it('drops a stale reserve without admitting a new grant or looking up replacements', () => {
  const reserve = skill('reserve', 'automatic');
  const failed = started();
  expect(failed.skillIds).toEqual([reserve]);
  use.withdraw(reserve);
  use.optIn({ ...use.preview(reserve), mode: 'automatic', scope: { kind: 'all-books' }, acceptedOmissions: [] });
  const added = skill('later', 'automatic');
  expect(started(undefined, failed.runRecordId).skillIds).toEqual([]);
  expect(started().skillIds).toEqual([reserve, added].sort());
});

it('refuses a missing source Run before preview or authorization', () => {
  const missing = randomUUID();
  expect(() => preview(missing)).toThrow('不能更换技能');
  expect(() => started(undefined, missing)).toThrow('不能更换技能');
});
