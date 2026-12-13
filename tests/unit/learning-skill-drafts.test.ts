import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { DatabaseSync } from 'node:sqlite';
import { createBaselineSchema } from '../../src/service/baseline-schema.js';
import { startCuration, settleCuration, curationBudgetUse, type CurationRunsHost } from '../../src/service/analysis/curation-runs.js';
import { canonicalRecord } from '../../src/service/analysis/canonical.js';
import { transact } from '../../src/service/analysis/run-state.js';
import { BackgroundLearning } from '../../src/service/learning/background-operations.js';
import { EditorialLearningLedger } from '../../src/service/learning/ledger.js';
import type { LearningSupervisionDirective } from '../../src/shared/protocol.js';
import { publishLearningCuration, type EditorialLearningStoreHost } from '../../src/service/house-review-preference.js';
import { changeMemory, latestMemories } from '../../src/service/learning/governance.js';
import { startSynthesis, checkedPacket } from '../../src/service/learning/synthesis.js';
import { SkillAuthoring } from '../../src/service/skill-authoring.js';
import { draftLearnedSkill, requireCurrentSkillMemories } from '../../src/service/learning/skill-drafts.js';
import { recordLearningMaterialEvent } from '../../src/service/learning/material-events.js';
import { LearningEligibilityLedger, learningMaterialDigest, type LearningMaterialCandidate } from '../../src/service/learning-eligibility.js';

let db: DatabaseSync;
let folder: string;
afterEach(() => {
  db.close();
  rmSync(folder, { recursive: true, force: true });
});

function setup() {
  folder = mkdtempSync(join(tmpdir(), 'learning-skill-'));
  const open = () => new DatabaseSync(join(folder, 'synthetic.db'));
  db = open();
  transact(db, () => createBaselineSchema(db));
  const bookId = randomUUID(), now = new Date().toISOString();
  db.prepare('INSERT INTO books (book_id,stable_identity,title,created_at) VALUES (?,?,?,?)').run(bookId,bookId,'合成图书',now);
  const binding = { ...ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find(b => b.route === 'opencode-go')!, credentialReference: randomUUID() };
  const policy = resolveSourceCheckoutLaunchPolicySync(process.cwd(), 'ordinary-production', binding);
  const launch = { operationalScope:'ordinary-production', policy, live:{...binding,scope:'ordinary-production'} };
  let ledger = new EditorialLearningLedger(db);
  const directives: LearningSupervisionDirective[] = [];
  const runs: CurationRunsHost = { get db() { return db; }, insertRunState(id,n,state,detail,at) {
    const record = canonicalRecord(detail);
    db.prepare('INSERT INTO analysis_run_states VALUES (?,?,?,?,?,?)').run(id,n,state,at,record.json,record.digest);
  }, recordRunState(id,state,detail) {
    const n = Number(db.prepare('SELECT count(*) n FROM analysis_run_states WHERE run_record_id=?').get(id)!.n);
    runs.insertRunState(id,n+1,state,detail,now);
  }, settleCuration: (...args) => settleCuration(runs,...args) };
  const host = { get authority() { return db; }, transaction: transact, learningCall: (fn: () => unknown) => fn(), replacementFrozen: () => false,
    baselineAnalysis: { launch, settleCuration: runs.settleCuration, startCuration: startCuration.bind(null,runs), curationBudgetUse: curationBudgetUse.bind(null,runs) },
    memoryFacade: () => ({ backgroundGrant: () => ledger.backgroundGrant(), authorizeBackground: ledger.authorizeBackground.bind(ledger),
      supervisionDigest: () => ledger.supervisionDigest(), learningControls: () => ledger.controls(), directives: () => directives, names: () => [] }) } as unknown as EditorialLearningStoreHost;
  const learning = new BackgroundLearning(host);
  learning.authorize({expectedEntries:0,offerDigest:learning.inspect().offer!.digest,budget:{maxPasses:3,totalTokens:60000,perPassTokens:20000}});

  const author = new SkillAuthoring(db);
  function publish(rule: string, scope = 'house', condition = '正文') {
    const directiveId = randomUUID();
    const directive: LearningSupervisionDirective = {schema:'ai7.learning-supervision-directive/1',actor:'editor',operation:'supervise',
      effect:'guide',scope:{kind:'book',bookId},categoryId:'typos-and-usage',targets:[],text:'以后全社统一检查标点。',directiveId,
      ordinal:directives.length+1,supersedes:null,operationalScope:'ordinary-production',recordedAt:now};
    directives.push(directive);
    // Synthetic intake with an explicit, separately decided House material.
    const candidate: LearningMaterialCandidate = { materialKey: 'proposal-decision:' + directiveId, kind: 'manual-edit-journal',
      source: { kind: 'manual-edit-journal', commandGroupId: directiveId }, originLabel:'合成', recordedAt:now, orderedAt:now,
      content:{ synthetic:true }, excerpt:[], rationale:'' };
    transact(db, () => {
      new LearningEligibilityLedger(db).decide({ bookId, candidate, expectedDecisions:0, choice:'house', note:null,
        attribution:{ peopleVersion:0, authors:[], editors:[] } });
      recordLearningMaterialEvent(db, { identity:{kind:'supervision-directive',directiveId}, bookId, businessTaskId:directiveId,
        editorialDimension:directive.categoryId, operationalScope:directive.operationalScope, recordedAt:now,
        materials:[{materialKey:candidate.materialKey,materialDigest:learningMaterialDigest(candidate)}],
        originals:[{kind:'supervision-directive',id:directiveId,sha256:canonicalRecord(directive).digest}],
        finalDecision:null,explicitIntent:{kind:'supervision',directiveId} });
    });
    const run = startSynthesis(host)!;
    const { examples } = checkedPacket(host,run);
    const dimension = directive.categoryId;
    const retained = examples.map(({id,digest}) => JSON.stringify({id,digest,dimension,weight:'supporting'}));
    const result = JSON.stringify({proposals:[{rule,conditions:[condition],exceptions:['直接引语'],dimension,scope,
      sources:['e1'],explicit:'e1',conflicts:[]}]});
    expect(publishLearningCuration(host,run,result,retained,{usage:{inputTokens:10,outputTokens:4},transmitted:true})).toBe(1);
    return run;
  }
  return { host, author, publish, ledger, bookId, learning, reopen() {
    db.close();
    db = open();
    ledger = new EditorialLearningLedger(db);
    return new SkillAuthoring(db);
  } };
}

it('settles into a single pending method with exact lineage and remembers a discard across service instances', () => {
  const { host, author, publish, reopen } = setup();
  publish('检查成对引号');
  expect(author.pending()).toEqual([]);
  const run = publish('核对句末标点');
  const [draft] = author.pending();
  expect(draft).toBeDefined();
  const text = Buffer.from(draft!.files[0]!.base64,'base64').toString();
  for (const fragment of ['检查成对引号','核对句末标点','适用条件：正文','例外：直接引语','复核与交付']) expect(text).toContain(fragment);
  expect(text).not.toContain('以后全社');
  expect(draft!.memories).toEqual(latestMemories(host,null).map(m => ({memoryId:m.itemId,version:m.ordinal})));
  requireCurrentSkillMemories(host, author.preview(draft!).draft);
  expect(author.skills.inspect(null,null).skills).toEqual([]);
  expect(draftLearnedSkill(host,run)).toBeNull();
  author.discard(draft!);
  const reopened = reopen();
  expect(draftLearnedSkill(host,run)).toBeNull();
  publish('核对句末标点');
  expect(reopened.pending()).toEqual([]);
});

it('suggests an edit over the working revision without changing the library', () => {
  const { author, publish } = setup();
  const local = author.start({entries:[{path:'SKILL.md',text:'---\nname: editorial-typos-and-usage\ndescription: 本地校对。\n---\n保留本地修订。'}]});
  const {revision} = author.confirm(local, author.preview(local).reviewDigest);
  publish('检查成对引号');
  publish('核对句末标点');
  const [draft] = author.pending();
  expect(draft?.source).toMatchObject({kind:'edit',revisionId:revision.revisionId});
  expect(Buffer.from(draft!.files[0]!.base64,'base64').toString()).toContain('保留本地修订');
  expect(author.skills.currentRevisionId(revision.skillId)).toBe(revision.revisionId);
});

it.each(['switch','exclude','freeze'] as const)('refuses stale review after %s', action => {
  const { host, author, ledger, bookId, publish } = setup();
  publish('检查成对引号');
  const run = publish('核对句末标点');
  const draft = author.pending()[0]!;
  const m = latestMemories(host,null)[0]!;
  if (action === 'freeze') changeMemory(host,{action,itemId:m.itemId,expectedVersionId:m.versionId});
  else transact(db, () => ledger.change(action === 'switch' ? {kind:'switch',enabled:false,expectedEntries:1}
    : {kind:'book',bookId,excluded:true,expectedEntries:1}));
  expect(() => requireCurrentSkillMemories(host,draft)).toThrow(expect.objectContaining({code:'SKILL_DRAFT_STALE'}));
  expect(draftLearnedSkill(host,run)).toBeNull();
  expect(author.skills.inspect(null,null).skills).toEqual([]);
});

it('holds Book-only and unrelated practices', () => {
  const { author, publish } = setup();
  publish('检查成对引号');
  publish('核对句末标点','book');
  publish('检查数字格式','house','图注');
  expect(author.pending()).toEqual([]);
});

it('rolls back a failed draft independently of committed learning and usage', () => {
  const { host, author, publish, learning } = setup();
  publish('检查成对引号');
  db.exec("CREATE TEMP TRIGGER fail_draft AFTER INSERT ON imported_skill_drafts BEGIN SELECT RAISE(FAIL,'synthetic'); END");
  const run = publish('核对句末标点');
  expect(latestMemories(host,null)).toHaveLength(2);
  expect(learning.inspect().grant?.passesUsed).toBe(2);
  expect(db.prepare('SELECT classification FROM analysis_task_outcomes WHERE run_record_id=?').get(run.runRecordId)).toMatchObject({classification:'completed'});
  expect(author.pending()).toEqual([]);
  expect(author.skills.inspect(null,null).skills).toEqual([]);
  db.exec('DROP TRIGGER fail_draft');
  expect(draftLearnedSkill(host,run)).not.toBeNull();
});
