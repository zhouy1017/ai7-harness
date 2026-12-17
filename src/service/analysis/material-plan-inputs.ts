// The material inputs a plan prepared now would freeze: the provider binding, the pins, the range and predecessor, and the
// ceiling. A frozen plan is compared with them to find a Plan Revision. Reads only.
import {
  selectedPolicyIdentityOf,
  type AnalysisTaskMode,
  type BaselineAnalysisSelectedRange,
  type MaterialPlanInputsProjection,
  type RunBudgetCeilingState,
} from '../../shared/protocol.js';
import { localFixtureRegisteredProfile } from '../provider/model-fixture.js';
import { canonicalJson, requireAnalysis } from './canonical.js';
import type { BackgroundRunBudgetCeiling, BaselineAnalysisRouteFacts, LaunchBinding, SqlRow } from './baseline-analysis-types.js';
import { NATIVE_CARRIER_DIGEST, SIDECAR_DIGEST, asNumber, asString, resolveDeveloperLiveCeiling } from './run-state.js';
import { revisionRows, type RevisionHistoryHost } from './revision-history.js';

export interface MaterialPlanInputsHost extends RevisionHistoryHost {
  readonly launch: LaunchBinding;
  readonly route: BaselineAnalysisRouteFacts | null;
  isInitial(mode: AnalysisTaskMode): boolean;
}

/**
 * The material plan inputs a plan prepared **now** would freeze: the Main Editorial Role connection
 * (provider, model, adapter and configuration revisions, Credential Reference — never its readiness),
 * the highest pinned authority sidecar with its native carrier, the range the caller names, the
 * Book's latest Result Set Revision for an update Task, the launch's ceiling, and the outbound
 * category and expected outcome class this kind's plan builder and definition would declare. Read
 * leniently so a drifted pin or binding yields a diff rather than a refusal. The unit count is the
 * frozen Coverage Manifest's, so the policy's per-frozen-unit default resolves to the same total the
 * freeze wrote.
 *
 * This is the live half of the comparison; the frozen half is read from the plan components and the
 * Task Intent record (Issue #281). The two halves therefore differ whenever durable state moved —
 * a re-bound ceiling, a re-pinned sidecar, a contract that now promises another outcome class —
 * which is exactly when ADR 0009 suspends the plan for a Plan Revision.
 */
export function currentMaterialInputs(
  host: MaterialPlanInputsHost,
  bookId: string,
  mode: AnalysisTaskMode,
  selectedRange: BaselineAnalysisSelectedRange | null,
  unitCount: number,
  /**
   * The ceiling the plan version's own edit sets (Issue #51, S16a): the editor's, which is the plan's to hold and never
   * a drift of it. The launch sets none outside developer-live, where the launch's is the one there is.
   */
  editorCeiling: RunBudgetCeilingState = 'unset',
  frozenProductionBinding?: MaterialPlanInputsProjection['providerBinding'],
  /** A 后台分析登记's Task: the Book's share of the Enrollment's ceiling, which replaces the editor's (Issue #864). */
  backgroundCeiling: BackgroundRunBudgetCeiling | null = null,
): MaterialPlanInputsProjection {
  const connection = host.db.prepare(
    `SELECT provider_id, model_id, adapter_revision, configuration_revision, credential_reference
       FROM model_service_connections WHERE connection_id = 'main-editorial-deepseek-v4-pro'`,
  ).get() as SqlRow | undefined;
  // A live binding names its own route and reference; ordinary production's may be the Go row alone (Issue #811).
  requireAnalysis(frozenProductionBinding !== undefined || connection !== undefined || host.launch.live !== null, 'ANALYSIS_PROVIDER_BINDING_UNAVAILABLE', '主编辑角色缺少固定的凭据引用元数据。');
  // Drift is a comparison of like with like: the re-derivation must name the binding this launch
  // binds, exactly as the freeze did. Under developer-live that is the live route, its development
  // Credential Reference, and the launch form's ceiling — not the production connection row, whose
  // binding this scope never uses. Otherwise every developer-live plan would look drifted at once.
  const live = host.launch.live;
  const latest = host.isInitial(mode) ? undefined : revisionRows(host, bookId).at(-1);
  return {
    ...selectedPlanMetadata(host),
    providerBinding: frozenProductionBinding ?? (live === null
      ? {
          providerId: asString(connection!.provider_id),
          // The denied production binding a development-ci plan freezes names the model Issue #712 named; since revision 72
          // the connection row names its route's current model instead, which no development-ci plan calls (Issue #811).
          modelId: 'deepseek-v4-pro',
          adapterRevision: asNumber(connection!.adapter_revision),
          configurationRevision: asNumber(connection!.configuration_revision),
          credentialReference: asString(connection!.credential_reference),
        }
      : {
          providerId: live.route,
          modelId: live.model,
          adapterRevision: 1,
          configurationRevision: 1,
          credentialReference: live.credentialReference,
        }),
    artifactPin: {
      identity: '@ai7/editorial-workspace-profile',
      version: '1.0.0',
      nativeCarrierSha256: NATIVE_CARRIER_DIGEST,
      sidecarRevision: 2,
      sidecarSha256: SIDECAR_DIGEST,
    },
    selectedRange: host.definition.mode(mode).rangeBound ? selectedRange : null,
    predecessorRevision: latest === undefined ? null : { revisionId: asString(latest.revision_id), ordinal: asNumber(latest.ordinal), digest: asString(latest.sha256) },
    runBudgetCeiling: planCeiling(host, unitCount, editorCeiling, backgroundCeiling),
    outboundDataCategory: host.launch.operationalScope === 'ordinary-production' ? 'unpublished-excerpts' : 'public-or-synthetic',
    expectedOutcome: host.definition.expectedOutcome,
  };
}

export function selectedPlanMetadata(host: MaterialPlanInputsHost, policy = host.launch.policy): Pick<MaterialPlanInputsProjection, 'selectedPolicyIdentity' | 'localFixtureProfile'> {
  if (policy?.selectedPolicyIdentity === undefined) {
    requireAnalysis(!['v21', 'v22', 'v23', 'v24', 'v25', 'v26'].includes(policy?.activePolicySetVersion ?? '') && !['v29', 'v30', 'v31', 'v32', 'v33', 'v34', 'v35', 'v36', 'v37', 'v38', 'v39', 'v40'].includes(policy?.providerProcessing.version ?? ''),
      'ANALYSIS_POLICY_UNAVAILABLE', '当前计划缺少已选处理策略身份。');
    return {};
  }
  const selected = selectedPolicyIdentityOf(policy.selectedPolicyIdentity);
  requireAnalysis(policy.integrityState === 'verified' && selected !== null && selected.providerProcessingVersion === policy.providerProcessing.version,
    'ANALYSIS_POLICY_UNAVAILABLE', '已选处理策略身份无效。');
  if (selected.providerProcessingVersion !== 'v29' || host.route === null) return { selectedPolicyIdentity: selected };
  const runtime = host.launch.localFixtureRuntime?.();
  requireAnalysis(runtime !== undefined && runtime !== null && canonicalJson(runtime.selectedPolicyIdentity) === canonicalJson(selected),
    'ANALYSIS_POLICY_UNAVAILABLE', '本地夹具策略目录缺失或不一致。');
  // Plan inputs are also re-derived to detect drift; a launch whose fixture cannot serve this kind must read as drift, not
  // fail the read. Execution still refuses an unserved fixture before any replay (LocalFixturePolicyCatalog.entriesFor).
  return { selectedPolicyIdentity: selected,
    localFixtureProfile: runtime.catalog.legacyProfile(selected, localFixtureRegisteredProfile(host.definition.kind, null)) };
}

/**
 * The ceiling a plan freezes (Issue #51; ADR 0070; Issue #864): a 后台分析登记's Task its Book's share of the Enrollment's
 * ceiling — under developer-live the lower of that share and the launch's own — and every other Task the editor's outside
 * developer-live and the launch's under it.
 */
export function planCeiling(host: MaterialPlanInputsHost, unitCount: number, editorCeiling: RunBudgetCeilingState, background: BackgroundRunBudgetCeiling | null): RunBudgetCeilingState {
  // Developer launches own their immutable ceiling. Ordinary plans keep the editor's editable ceiling.
  const inherited = host.launch.live !== null && host.launch.live.scope !== 'ordinary-production' && host.definition.structuredOnly === true
    ? host.definition.inheritedBudgetCeiling : undefined;
  if (inherited !== undefined) return inherited === 'unset' ? editorCeiling : editorCeiling === 'unset' ? inherited
    : { kind: 'tokens', maxTotalTokens: Math.min(inherited.maxTotalTokens, editorCeiling.maxTotalTokens) };
  const live = host.launch.live;
  const share = background === null ? null : { kind: 'tokens' as const, maxTotalTokens: background.maxTotalTokens };
  if (live === null || live.scope === 'ordinary-production') return share ?? editorCeiling;
  const launch = resolveDeveloperLiveCeiling(live.runBudgetCeiling, unitCount);
  return share === null || launch.maxTotalTokens < share.maxTotalTokens ? launch : share;
}

/** Whether this launch names a connection at all: without one nothing can be compared with a plan's, and nothing can start. */
export function bindsConnection(host: MaterialPlanInputsHost): boolean {
  return host.launch.live !== null || host.db.prepare("SELECT 1 FROM model_service_connections WHERE connection_id = 'main-editorial-deepseek-v4-pro'").get() !== undefined;
}
