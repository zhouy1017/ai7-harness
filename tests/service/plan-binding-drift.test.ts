import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, resolveSourceCheckoutLaunchPolicy } from '../../src/service/launch-policy.js';
import { EditorialStore, StoreError } from '../../src/service/store.js';
import { BASELINE_ANALYSIS_TASK_GOAL, type BaselineAnalysisProjection, type LaunchPolicyProjection } from '../../src/shared/protocol.js';
import { importSample1Book, pinEditorialWorkspaceProfileRevision2 } from '../support/sample1-baseline.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

// Issue #287 under the 0.8.0 line: two admitted bindings are now reachable in ordinary production, so the drift ADR 0009
// describes can be driven with real records. The editor prepares a plan on one admitted binding, then the launch is bound to
// another (a second model service, or the same one re-enrolled): authorization must stay suspended and the plan revision must
// name the moved field. Exact `sample1` (ADR 0043), the real store, no Provider, socket or credential value.

// Registered first: the stack-ordered final hook runs after existing consumer teardown.
let requestGovernor: ModelRequestGovernor;
beforeEach(() => { requestGovernor = new ModelRequestGovernor(); });
afterEach(async () => { requestGovernor.close(); await requestGovernor.whenIdle(); });

const FIRST = ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find((binding) => binding.route === 'opencode-go')!;
const SECOND = ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find((binding) => binding.route === 'deepseek-open-platform')!;

let roots: ServiceTestRoots;
let store: EditorialStore;
let bookId: string;

beforeEach(async () => {
  roots = await createSeededServiceTestRoots('ai7-service-plan-binding-drift-');
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot, {
    induceUnprovableReconciliation: false, persistLegacyReviewedDraft: false, induceReimportProofTamper: false,
    induceAbandonObjectRemovalFailure: false, interruptAfterAbandonObjectRemoval: false, baselineAnalysisRoute: null,
  });
  bookId = (await importSample1Book(store, roots.codeRoot, '换绑定读样书')).bookId;
  await pinEditorialWorkspaceProfileRevision2(store, bookId);
});

afterEach(async () => {
  store.close();
  await roots.dispose();
});

/** Saves a connection for the admitted binding's route and binds the launch to it, as ordinary production does. */
async function bind(admitted: typeof FIRST | typeof SECOND, credentialReference: string): Promise<LaunchPolicyProjection> {
  store.saveModelServiceConnection(`连接 ${admitted.route}`, credentialReference, 'needs-attention', admitted.route);
  const binding = { ...admitted, credentialReference };
  const policy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot, 'ordinary-production', binding);
  store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production', policy, live: { ...binding, scope: 'ordinary-production', runBudgetCeiling: 'unset' } });
  return policy;
}

function prepare(policy: LaunchPolicyProjection): BaselineAnalysisProjection {
  let work = store.createBaselineAnalysisPreparationWork(bookId, BASELINE_ANALYSIS_TASK_GOAL, null, policy);
  while (!work.done) work = store.advanceBaselineAnalysisPreparationWork(work.workId!);
  return work.projection!;
}

function refusal(operation: () => unknown): StoreError {
  try { operation(); } catch (error) { if (error instanceof StoreError) return error; throw error; }
  throw new Error('the operation was not refused');
}

describe('a plan prepared on one admitted binding when the binding moves before authorization (Issue #287)', () => {
  it('suspends authorization and names the moved provider, model and credential', async () => {
    const firstReference = randomUUID();
    const prepared = prepare(await bind(FIRST, firstReference));
    expect(prepared.actions).toEqual({ canPrepare: false, canAuthorize: true, canReconfirmPlan: false });
    expect(prepared.planVersion?.materialInputs.providerBinding).toMatchObject({ providerId: FIRST.route, modelId: FIRST.model, credentialReference: firstReference });
    const taskIntentId = prepared.taskIntent!.taskIntentId;
    const digest = prepared.planEnvelope!.digest;

    const secondReference = randomUUID();
    await bind(SECOND, secondReference);
    const moved = store.inspectBaselineAnalysis(bookId);
    expect(moved.actions).toEqual({ canPrepare: false, canAuthorize: false, canReconfirmPlan: true });
    expect(moved.planVersion).toMatchObject({ ordinal: 1, state: 'superseded' });
    expect(moved.planRevision).toMatchObject({ state: 'pending', resolved: false, trigger: 'inspect' });
    expect(moved.planRevision!.changedFields).toEqual(['providerBinding.providerId', 'providerBinding.modelId', 'providerBinding.credentialReference']);
    expect(moved.planRevision!.diff).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'providerBinding.providerId', prior: FIRST.route, proposed: SECOND.route, materiality: 'material' }),
      expect.objectContaining({ field: 'providerBinding.modelId', prior: FIRST.model, proposed: SECOND.model }),
      expect.objectContaining({ field: 'providerBinding.credentialReference', prior: firstReference, proposed: secondReference }),
    ]));

    const refused = refusal(() => store.authorizeBaselineAnalysis(bookId, taskIntentId, digest));
    expect(refused.code).toBe('ANALYSIS_PLAN_REVISION_REQUIRED');
    expect(store.inspectBaselineAnalysis(bookId).run).toBeNull();
    expect(store.inspectBaselineAnalysis(bookId).authorization).toBeNull();
  });

  it('also names the selected policy when the launch moves from the development policy to an admitted production binding', async () => {
    store.saveModelServiceConnection('开发连接', randomUUID(), 'needs-attention');
    const prepared = prepare(await resolveSourceCheckoutLaunchPolicy(roots.codeRoot));
    expect(prepared.actions.canAuthorize).toBe(true);
    await bind(FIRST, randomUUID());
    const moved = store.inspectBaselineAnalysis(bookId);
    expect(moved.actions.canAuthorize).toBe(false);
    expect(moved.planRevision!.changedFields).toEqual(
      ['providerBinding.providerId', 'providerBinding.modelId', 'providerBinding.credentialReference', 'outboundDataCategory', 'selectedPolicyIdentity']);
    expect(refusal(() => store.authorizeBaselineAnalysis(bookId, prepared.taskIntent!.taskIntentId, prepared.planEnvelope!.digest)).code).toBe('ANALYSIS_PLAN_REVISION_REQUIRED');
    expect(store.inspectBaselineAnalysis(bookId).run).toBeNull();
  });

  it('keeps the plan authorizable when the binding returns to the one it froze', async () => {
    const reference = randomUUID();
    const prepared = prepare(await bind(FIRST, reference));
    await bind(SECOND, randomUUID());
    expect(store.inspectBaselineAnalysis(bookId).actions.canAuthorize).toBe(false);
    await bind(FIRST, reference);
    expect(store.inspectBaselineAnalysis(bookId).actions).toEqual({ canPrepare: false, canAuthorize: true, canReconfirmPlan: false });
    expect(store.inspectBaselineAnalysis(bookId).planVersion?.planEnvelopeDigest).toBe(prepared.planEnvelope!.digest);
  });
});
