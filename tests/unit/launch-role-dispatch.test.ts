import { expect, it } from 'vitest';
import defaults from '../../config/runtime-execution-defaults.json' with { type: 'json' };
import { liveKindRule } from '../../src/service/analysis/live-kind-admission.js';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, readRetainedBoundAnalysisPolicySync, resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { membersByBinding } from '../../src/service/launch-role-dispatch.js';
import { MODEL_ROLE_KINDS_NOT_YET_LAUNCHED, MODEL_ROLE_OF_TASK_KIND, type ModelRoleId } from '../../src/shared/protocol.js';

// Issue #1887: each member of a rule template goes to its own role's recipient. Synthetic references; nothing is sent.
const bindingOf = (route: string, ordinal: number) => ({ ...ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find((entry) => entry.route === route)!, credentialReference: `00000000-0000-4000-8000-00000000000${ordinal}` });
const four = { 'foreground-pro': bindingOf('opencode-go', 1), 'foreground-flash': bindingOf('openai-platform', 2), 'underlying-pro': bindingOf('anthropic-claude', 3), 'underlying-flash': bindingOf('google-gemini', 4) };
const one = { 'foreground-pro': four['foreground-pro'], 'foreground-flash': four['foreground-pro'], 'underlying-pro': four['foreground-pro'], 'underlying-flash': four['foreground-pro'] };
const MIXED = ['review-reduction', 'editorial-review/read-through', 'editorial-polish', 'chapter-read', 'nobody-registered-this', 'retrieval-rerank', 'editorial-review/typos-and-usage'];
const shown = (groups: ReturnType<typeof membersByBinding<typeof four['foreground-pro']>>) => groups.map((group) => [group.modelRole, group.binding.route, group.taskKinds]);

it('splits a mixed template by recipient, whatever its first member is, and opens nothing for an unknown or unimplemented kind', () => {
  const expected = [
    ['Main Editorial Role', 'anthropic-claude', ['review-reduction']],
    ['Main Editorial Role', 'opencode-go', ['editorial-review/read-through', 'editorial-review/typos-and-usage']],
    ['Fast Interaction Role', 'openai-platform', ['editorial-polish']],
    ['Fast Interaction Role', 'google-gemini', ['retrieval-rerank']]];
  expect(shown(membersByBinding(MIXED, four))).toEqual(expected);
  expect(shown(membersByBinding([...MIXED].reverse(), four)).map(([, route, kinds]) => [route, [...kinds as string[]].sort()]).sort())
    .toEqual(expected.map(([, route, kinds]) => [route, [...kinds as string[]].sort()]).sort());
  // One connection serves every role; a Flash member still never reads as a Pro one.
  expect(shown(membersByBinding(MIXED, one))).toEqual([
    ['Main Editorial Role', 'opencode-go', ['review-reduction', 'editorial-review/read-through', 'editorial-review/typos-and-usage']],
    ['Fast Interaction Role', 'opencode-go', ['editorial-polish', 'retrieval-rerank']]]);
});

it('leaves out only the members whose role has no usable binding, and takes them back once it has one', () => {
  expect(shown(membersByBinding(MIXED, { ...four, 'foreground-flash': null, 'underlying-pro': null }))).toEqual([
    ['Main Editorial Role', 'opencode-go', ['editorial-review/read-through', 'editorial-review/typos-and-usage']],
    ['Fast Interaction Role', 'google-gemini', ['retrieval-rerank']]]);
  expect(shown(membersByBinding(MIXED, { ...four, 'foreground-pro': null })).flatMap(([, , kinds]) => kinds)).not.toContain('editorial-review/read-through');
  expect(shown(membersByBinding(MIXED, four)).flatMap(([, , kinds]) => kinds)).toContain('editorial-review/read-through');
});

it.each([['one connection', one], ['four connections', four]] as const)('gives every shipped ordinary kind its registered role\'s recipient with %s, and adds no rule', (_name, bindings) => {
  const policy = resolveSourceCheckoutLaunchPolicySync('', 'ordinary-production', bindings['foreground-pro'], bindings['foreground-flash'], { pro: bindings['underlying-pro'], flash: bindings['underlying-flash'] });
  const rules = policy.providerProcessing.admittedRules;
  expect(rules.map((rule) => [rule.ruleId, rule.taskKinds, rule.modelRole])).toEqual(defaults.ordinary.map((rule) => [rule.ruleId, rule.taskKinds, rule.modelRole]));
  for (const rule of rules) for (const kind of rule.taskKinds) {
    const { route, endpoint, model, credentialSlot } = bindings[MODEL_ROLE_OF_TASK_KIND[kind] as ModelRoleId];
    expect(rule, kind).toMatchObject({ route, endpoint, model, credentialSlot });
  }
  for (const kind of [...MODEL_ROLE_KINDS_NOT_YET_LAUNCHED, 'nobody-registered-this']) expect(liveKindRule(policy, kind), kind).toBeNull();
});

it('keeps each role\'s own gap: without 前台 Pro no review is admitted, and 前台 Flash still is', () => {
  const policy = resolveSourceCheckoutLaunchPolicySync('', 'ordinary-production', null, four['foreground-flash'], { pro: null, flash: null });
  expect([liveKindRule(policy, 'editorial-review/read-through'), liveKindRule(policy, 'editorial-review/typos-and-usage'), liveKindRule(policy, 'retrieval-rerank')]).toEqual([null, null, null]);
  expect(liveKindRule(policy, 'editorial-polish')).toMatchObject({ route: 'openai-platform', modelRole: 'Fast Interaction Role' });
});

it('reads a finished Run\'s rule again under the one binding it froze, not under today\'s roles', () => {
  const frozen = four['underlying-pro'];
  const policy = readRetainedBoundAnalysisPolicySync('', { operationalScope: 'ordinary-production', providerProcessingVersion: 'v38', activePolicySetVersion: 'no-policy-lock' } as never, frozen)!;
  for (const kind of ['baseline-manuscript-analysis', 'editorial-review/plot-consistency', 'review-finding-dialogue'])
    expect(liveKindRule(policy, kind), kind).toMatchObject({ route: frozen.route, model: frozen.model, modelRole: 'Main Editorial Role' });
});
