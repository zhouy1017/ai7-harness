import { describe, expect, it } from 'vitest';
import { addCharges, overallState } from '../../src/service/analysis/native-web-record.js';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, readRetainedBoundAnalysisPolicySync, resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import type { LaunchPolicyProjection } from '../../src/shared/protocol.js';

const binding = { ...ORDINARY_PRODUCTION_ALLOWED_BINDINGS[0]!, credentialReference: '11111111-1111-4111-8111-111111111111' };
const rulesOf = (policy: LaunchPolicyProjection) => policy.providerProcessing.admittedRules ?? [];
const current = resolveSourceCheckoutLaunchPolicySync('/absent', 'ordinary-production', binding, binding);
const retained = (version: 'v35' | 'v36' | 'v37' | 'v38' | 'v39') => readRetainedBoundAnalysisPolicySync('/absent', { operationalScope: 'ordinary-production', providerProcessingVersion: version,
  activePolicySetVersion: 'no-policy-lock', liveTransmissions: 'bounded-by-run' }, binding)!;

describe('the model’s own web tools in the policy (v39, ADR 0110)', () => {
  it('grants them to exactly the task kinds that may look on the web', () => {
    expect(rulesOf(current).flatMap((rule) => rule.nativeWeb ? rule.nativeWeb.taskKinds : []).sort())
      .toEqual(['editorial-review/academic-integrity', 'editorial-review/factual-review', 'evaluation', 'factual-recheck', 'factual-review', 'writing']);
    for (const rule of rulesOf(current).filter((entry) => entry.nativeWeb)) {
      expect(rule).toMatchObject({ webSearchToolAllowed: true, nativeWeb: { search: true, read: true, continuations: 4 } });
      for (const kind of rule.nativeWeb!.taskKinds) expect(rule.taskKinds).toContain(kind);
    }
  });

  it('gives a plan of the version before every other rule unchanged and no native tool', () => {
    const prior = rulesOf(current).filter(rule => !rule.taskKinds.some(kind => kind === 'skill-writing' || kind === 'skill-label-translation'));
    const without = prior.map(({ nativeWeb: _nativeWeb, ...rule }) => rule);
    expect(rulesOf(retained('v39'))).toEqual(prior);
    expect(rulesOf(retained('v38'))).toEqual(without);
    expect(rulesOf(retained('v37'))).toEqual(without);
    for (const version of ['v36', 'v35'] as const) expect(rulesOf(retained(version)).some((rule) => 'nativeWeb' in rule)).toBe(false);
  });

  it('gives development and CI none', () => {
    for (const scope of ['developer-live', 'development-ci'] as const) {
      expect(JSON.stringify(resolveSourceCheckoutLaunchPolicySync('/absent', scope))).not.toContain('nativeWeb');
    }
  });
});

describe('what a Run says about the model’s own web tools', () => {
  it('never lets work of one part hide another part’s failure', () => {
    expect(overallState([])).toBe('unavailable');
    expect(overallState(['not-called', 'not-called'])).toBe('not-called');
    expect(overallState(['not-called', 'no-results'])).toBe('no-results');
    expect(overallState(['worked', 'no-results'])).toBe('worked');
    expect(overallState(['worked', 'failed'])).toBe('partly-failed');
    expect(overallState(['not-called', 'failed'])).toBe('failed');
    expect(overallState(['unfinished', 'not-called'])).toBe('unfinished');
  });

  it('adds tool charges without reading an unstated number as zero', () => {
    expect(addCharges([{ searches: 2, reads: null, basis: 'provider-reported' }, { searches: 1, reads: null, basis: 'provider-reported' }]))
      .toEqual({ searches: 3, reads: null, basis: 'provider-reported' });
    expect(addCharges([{ searches: 2, reads: 1, basis: 'provider-reported' }, { searches: 1, reads: null, basis: 'counted-calls' }]))
      .toEqual({ searches: 3, reads: 1, basis: 'counted-calls' });
  });
});
