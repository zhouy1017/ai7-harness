import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { FastRoleExecutionOwner, productionFastRoleRoutes } from '../../src/service/fast-role/fast-role-execution.js';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { assess } from '../../src/service/learning/governance.js';
import { synthesize } from '../../src/service/learning/synthesis.js';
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
