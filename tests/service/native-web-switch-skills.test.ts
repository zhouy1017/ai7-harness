import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { EditorSkillChoices } from '../../src/service/analysis/task-skills.js';
import { ImportedSkillExecution } from '../../src/service/imported-skill-execution.js';
import { acquireSkillFiles, ImportedSkills } from '../../src/service/imported-skills.js';
import { resolveSourceCheckoutLaunchPolicy } from '../../src/service/launch-policy.js';
import { loadModelFixture } from '../../src/service/provider/model-fixture.js';
import { EditorialStore } from '../../src/service/store.js';
import { launchFromSnapshot, type SwitchedLaunch } from '../../src/service/task-launch-snapshots.js';
import { BASELINE_ANALYSIS_KIND, BASELINE_ANALYSIS_TASK_GOAL, type LaunchPolicyProjection } from '../../src/shared/protocol.js';
import { importSample1Book, pinEditorialWorkspaceProfileRevision2, recordMissingCredentialConnection } from '../support/sample1-baseline.js';
import { createServiceTestRoots, type ServiceTestRoots } from '../support/temp-data-root.js';

// #1771 W3: 改用 changes where a search or a page is read, never which Skills take part. The real store and ledger on the admitted
// sample1 with synthetic Skills under development-ci, the one scope whose policy admits them today; every Run waits and none is sent.
let roots: ServiceTestRoots, store: EditorialStore, db: DatabaseSync, use: ImportedSkillExecution, policy: LaunchPolicyProjection, bookId: string;

beforeEach(async () => {
  roots = await createServiceTestRoots('ai7-switch-skills-');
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
  const { skillId } = use.skills.keep(acquireSkillFiles({ source: name, files: [{ path: 'SKILL.md', bytes: Buffer.from(`---\nname: ${name}\ndescription: Synthetic checking.\n---\nSynthetic text of ${name}.`) }] }));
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
