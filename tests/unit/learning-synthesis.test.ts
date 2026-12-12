import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { FastRoleExecutionOwner, productionFastRoleRoutes } from '../../src/service/fast-role/fast-role-execution.js';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { DatabaseSync } from 'node:sqlite';
import { createBaselineSchema } from '../../src/service/baseline-schema.js';
import { startCuration, settleCuration, curationBudgetUse, reconcileCuration, type CurationRunsHost } from '../../src/service/analysis/curation-runs.js';
import { canonicalRecord } from '../../src/service/analysis/canonical.js';
import { transact } from '../../src/service/analysis/run-state.js';
import { BackgroundLearning } from '../../src/service/learning/background-operations.js';
import { EditorialLearningLedger } from '../../src/service/learning/ledger.js';
import { instruction } from '../../src/service/learning/synthesis-sources.js';
import { recordSupervisionMaterial } from '../../src/service/learning/material-sources.js';
import type { LearningSupervisionDirective } from '../../src/shared/protocol.js';
import type { EditorialLearningStoreHost } from '../../src/service/house-review-preference.js';
import { assess, inspectMemory, sameRule, sourceGuard } from '../../src/service/learning/governance.js';
import { synthesize, startSynthesis, checkedPacket, publishSynthesis, explicitHouse, fitBatch, permitsHouse } from '../../src/service/learning/synthesis.js';
import { FINDING_TASK } from '../../src/service/review/finding-contract.js';

it('uses the original review model under v38 and still checks the finding immediately before a tool-free send', async () => {
  const binding = { ...ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find(b => b.route === 'opencode-go')!, credentialReference: randomUUID() };
  const policy = resolveSourceCheckoutLaunchPolicySync(process.cwd(), 'ordinary-production', binding, null);
  expect(policy.providerProcessing.version).toBe('v38');
  const requests: Array<{model: string; tools?: unknown}> = [];
  let current = true, checked = 0;
  const live = productionFastRoleRoutes({ scope: 'ordinary-production', nativeFetch: async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"answer":"说明","revision":null}' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 8, completion_tokens: 9 } }));
  } }, () => policy, () => binding.credentialReference, { resolve: async () => 'synthetic-placeholder' });
  const owner = new FastRoleExecutionOwner({ requestGovernor: new ModelRequestGovernor(), fixture: null, live,
    findingBeforeSend() { checked++; if (!current) throw new Error('STALE'); } });
  const ask = () => owner.ask(FINDING_TASK, '{"question":"合成问题"}', FINDING_TASK);
  try {
    expect((await ask()).kind).toBe('answered');
    expect(requests[0]?.model).toBe(binding.model);
    expect(requests[0]?.tools ?? []).toEqual([]);
    current = false;
    await ask().catch(() => null);
    expect(checked).toBe(2);
    policy.providerProcessing.version = 'v36';
    await expect(ask()).rejects.toMatchObject({ code: 'REVIEW_MODEL_UNAVAILABLE' });
    expect(requests).toHaveLength(1);
  } finally { owner.dispose(); }
});

it('checks Flash identity and dimension before Pro can see a retained observation', async () => {
  const sample = { id: 'e1', digest: 'correct', data: { dimension: 'typos-and-usage' } };
  const stages: string[] = [];
  await expect(synthesize(JSON.stringify({ examples: [sample] }), async stage => {
    stages.push(stage);
    return JSON.stringify({ items: [{ id: 'e1', digest: 'wrong', dimension: 'typos-and-usage', weight: 'supporting' }] });
  })).rejects.toThrow();
  expect(stages).toEqual(['learning-sample-tidying']);
});

type Entry = Parameters<typeof assess>[1][number];
function vote(eventKey: string, decision: string, bookId = 'a', weight: 'supporting'|'opposing' = 'supporting'): Entry {
  return { ref: { eventKey, version: 1, weight }, source: { house: true,
    event: { schema: 'ai7.learning-material-event/1', identity: { kind: 'review-finding', findingId: eventKey, reviewRunId: eventKey },
      eventKey, bookId, businessTaskId: eventKey, editorialDimension: 'typos-and-usage', operationalScope: 'ordinary-production', recordedAt: '' },
    version: { eventKey, version: 1, originals: [], materials: [], explicitIntent: null, recordedAt: '',
      admission: { scope: 'house', decisionIds: [], controls: { global: {enabled:true,reference:{kind:'entry',entryId:'g',sha256:''}},
        book: {excluded:false,reference:{kind:'entry',entryId:'b',sha256:''}} } },
      finalDecision: { kind: 'accepted', decision: { kind: 'proposal-decision', id: decision, sha256: '' }, reason: null } } } };
}

it('counts decisions across cards, books and passes, holding counterevidence and recognizing a traced explicit instruction', () => {
  const book = { kind: 'book', bookId: 'a' } as const, house = { kind: 'house' } as const;
  const cards = [vote('1','shared'),vote('2','shared'),vote('3','second')];
  expect(assess(book, cards)).toMatchObject({ state: 'held', basis: { independentEvents: 2 } });
  cards.push(vote('4','third'));
  expect(assess(book, cards).state).toBe('active');
  expect(assess(book, cards.slice(2)).state).toBe('held');
  cards.push(vote('5','fourth'));
  expect(assess(house, cards).state).toBe('held');
  expect(assess(house, [...cards, vote('6','fifth')]).state).toBe('held');
  cards.push(vote('6','fifth','b'));
  expect(assess(house, cards).state).toBe('active');
  expect(assess(house, [...cards,vote('7','sixth','b','opposing')]).state).toBe('conflict');
  expect(assess(book, cards.slice(0,1), {kind:'explicit-instruction',event:{eventKey:'1',version:1}}).state).toBe('active');
});

it('refuses embedded original fragments, shifted applicability and a negated House instruction', () => {
  const safe = sourceGuard(['开头蓝鲸穿过纸风车河谷结尾'], []);
  expect(safe('保留蓝鲸穿过纸风车河谷的拼法')).toBe(false);
  expect(safe('使用蓝 鲸 穿过纸　风车河谷示例')).toBe(false);
  expect(safe('保留蓝鲸的拼法')).toBe(true);
  const rule = { scope: {kind: 'house'} as const, rule: '统一用词', conditions:['对话'], exceptions:['引文'], editorialDimension:'typos-and-usage' };
  expect(sameRule(rule, {...rule, conditions:[]})).toBe(false);
  expect(sameRule(rule, {...rule, exceptions:['其他']})).toBe(false);
  expect(explicitHouse('以后只限本书，不要用于所有书')).toBe(false);
  expect(explicitHouse('以后全社统一使用')).toBe(true);
});

it.each([
  ['以后全社统一检查错别字', true],
  ['以后全社按类别区分标点', true],
  ['全社以后不要混用全角与半角标点', true],
  ['以后只限本书，不要用于所有书', false],
  ['以后把“全社”一词换成别的说法', false],
  ['以后全社这个词用引号', false],
  ['以后全社统一检查吗？', false],
  ['全社以后看情况再说', false],
] as const)('requires affirmative House scope for words and the exact marked turn, %s', (words, allowed) => {
  const oral = instruction(words, {kind:'finding-turn',id:'t',sha256:'a'.repeat(64)}, 'editor-question');
  const button = { kind:'button', target:{kind:'turn',turnId:'t'} } as const;
  expect(oral !== null && permitsHouse({house:true, explicit:oral, words})).toBe(allowed);
  expect(permitsHouse({house:true,explicit:button,words})).toBe(allowed);
  expect(permitsHouse({house:false,explicit:button,words})).toBe(false);
});

it('holds oversize events intact and splits an aggregate at event boundaries', () => {
  const held: string[] = [];
  const events = [17000,9000,8000,2000].map(size => ({eventKey:String(size),version:1}));
  const batch = fitBatch({ trigger: 'explicit', bookId:'b', events },
    refs => refs.reduce((sum,r) => sum + Number(r.eventKey),0) <= 16000, ref => held.push(ref.eventKey));
  expect(held).toEqual(['17000']);
  expect(batch.events).toEqual([events[1],events[3]]);
});

it('pins the renewed grant and real task schema, preserves explicit provenance and closes unknown sends exactly once', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    createBaselineSchema(db);
    const bookId = randomUUID(), now = new Date().toISOString();
    db.prepare('INSERT INTO books (book_id,stable_identity,title,created_at) VALUES (?,?,?,?)').run(bookId,bookId,'合成图书',now);
    const binding = { ...ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find(b => b.route === 'opencode-go')!, credentialReference: randomUUID() };
    const policy = resolveSourceCheckoutLaunchPolicySync(process.cwd(), 'ordinary-production', binding);
    const launch = { operationalScope:'ordinary-production', policy, live:{...binding,scope:'ordinary-production'} };
    const ledger = new EditorialLearningLedger(db);
    const directives: LearningSupervisionDirective[] = [];
    const runs: CurationRunsHost = { db, insertRunState(id,n,state,detail,at) {
      const record = canonicalRecord(detail);
      db.prepare('INSERT INTO analysis_run_states VALUES (?,?,?,?,?,?)').run(id,n,state,at,record.json,record.digest);
    }, recordRunState(id,state,detail) {
      const n = Number(db.prepare('SELECT count(*) n FROM analysis_run_states WHERE run_record_id=?').get(id)!.n);
      runs.insertRunState(id,n+1,state,detail,now);
    }, settleCuration: (...args) => settleCuration(runs,...args) };
    const host = { authority: db, transaction: transact, learningCall: (fn: () => unknown) => fn(), replacementFrozen: () => false,
      baselineAnalysis: { launch, startCuration: startCuration.bind(null,runs), curationBudgetUse: curationBudgetUse.bind(null,runs) },
      memoryFacade: () => ({ backgroundGrant: () => ledger.backgroundGrant(), authorizeBackground: ledger.authorizeBackground.bind(ledger),
        supervisionDigest: () => ledger.supervisionDigest(), learningControls: () => ledger.controls(), directives: () => directives, names: () => [] }) } as unknown as EditorialLearningStoreHost;
    const learning = new BackgroundLearning(host);
    learning.authorize({expectedEntries:0,offerDigest:learning.inspect().offer!.digest,budget:{maxPasses:3,totalTokens:60000,perPassTokens:20000}});
    function direct() {
      const directive: LearningSupervisionDirective = {schema:'ai7.learning-supervision-directive/1',actor:'editor',operation:'supervise',
        effect:'guide',scope:{kind:'book',bookId},categoryId:'typos-and-usage',targets:[],text:'以后使用统一标点。',directiveId:randomUUID(),
        ordinal:directives.length+1,supersedes:null,operationalScope:'ordinary-production',recordedAt:now};
      directives.push(directive);
      transact(db, () => recordSupervisionMaterial(db,directive));
    }
    direct();
    const run = startSynthesis(host)!;
    const { bundle } = checkedPacket(host,run);
    const result = await synthesize(bundle.emittedText, async (stage,message) => {
      if (stage === 'learning-sample-tidying') return JSON.stringify({items:JSON.parse(message).map(({id,digest}: {id:string;digest:string}) =>
        ({id,digest,dimension:'typos-and-usage',weight:'supporting'}))});
      return JSON.stringify({proposals:[{rule:'规范标点',conditions:[],exceptions:[],scope:'book',dimension:'typos-and-usage',sources:['e1'],explicit:'e1',conflicts:[]}]});
    });
    transact(db, () => {
      publishSynthesis(host,run,result.text,result.retained);
      settleCuration(runs,run,'completed',{usage:{inputTokens:10,outputTokens:4},proposals:1,transmitted:true,reason:'完成'});
    });
    expect(inspectMemory(host,{bookId}).items).toMatchObject([{state:'active',origin:'automatic',basis:{kind:'explicit-instruction',intent:{kind:'supervision'}}}]);
    direct();
    const pending = startSynthesis(host)!;
    runs.recordRunState(pending.runRecordId,'executing',{});
    reconcileCuration(runs); reconcileCuration(runs);
    expect(learning.inspect()).toMatchObject({outcomeUnknown:1,queued:0,grant:{passesUsed:2}});
    expect(startSynthesis(host)).toBeNull();
  } finally { db.close(); }
});
