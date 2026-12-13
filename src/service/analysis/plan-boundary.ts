import type {
  AnalysisReusePlanCounts,
  BaselineAnalysisPlanAdaptationProjection,
  BaselineAnalysisSelectedRange,
  MaterialPlanField,
  MaterialPlanInputsProjection,
  PlanBoundarySplitProjection,
  PlanRevisionDiffEntryProjection,
  PlanRevisionDiffValue,
  PlanRevisionState,
  SafeRetryRepetition,
} from '../../shared/protocol.js';
import { DIGEST_PATTERN, UUID_PATTERN, canonicalJson, canonicalRecord, isRecord, requireAnalysis } from './canonical.js';
import { localFixtureProfileOf, selectedPolicyIdentityOf } from '../launch-policy.js';
import { isRecordedProviderProcessingVersion } from '../../shared/protocol.js';

/**
 * The Plan Boundary Split of the baseline-analysis Task kind and the material plan inputs whose
 * drift suspends authorization (ADR 0009, Issue #48). The split is part of the canonical Plan
 * Envelope: `运行中可调整` lists exactly the declared Plan Adaptation classes, `变化后必须暂停并重新授权`
 * lists the material fields, and `需要你参与的位置` states that no editor participation is expected for
 * this Task kind. A Plan Revision diff compares the material inputs a plan version froze with the
 * inputs re-derived from durable state (or proposed by a re-prepare) field by field; a later
 * manuscript edit, elapsed time, or a display label never appears in it.
 */
export const PLAN_ADAPTATION_CLASSES = ['safe-retry'] as const;
export type PlanAdaptationClass = (typeof PLAN_ADAPTATION_CLASSES)[number];

export const MATERIAL_PLAN_FIELDS: ReadonlyArray<MaterialPlanField> = [
  'providerBinding.providerId',
  'providerBinding.modelId',
  'providerBinding.adapterRevision',
  'providerBinding.configurationRevision',
  'providerBinding.credentialReference',
  'artifactPin.identity',
  'artifactPin.version',
  'artifactPin.nativeCarrierSha256',
  'artifactPin.sidecarRevision',
  'artifactPin.sidecarSha256',
  'selectedRange',
  'predecessorRevision',
  'runBudgetCeiling',
  'outboundDataCategory',
  'expectedOutcome',
];
/** Preserve the historical declaration/digest; only new selected-contract Plans declare these additional fields. */
export const SELECTED_POLICY_MATERIAL_PLAN_FIELDS: ReadonlyArray<MaterialPlanField> = [
  ...MATERIAL_PLAN_FIELDS, 'selectedPolicyIdentity', 'localFixtureProfile',
];

export const MATERIAL_PLAN_FIELD_LABELS: Readonly<Record<MaterialPlanField, string>> = {
  'providerBinding.providerId': 'Provider 绑定 · provider',
  'providerBinding.modelId': 'Provider 绑定 · 模型',
  'providerBinding.adapterRevision': 'Provider 绑定 · adapter 修订',
  'providerBinding.configurationRevision': 'Provider 绑定 · 配置修订',
  'providerBinding.credentialReference': 'Provider 绑定 · Credential Reference',
  'artifactPin.identity': '权限承载构件 pin · 身份',
  'artifactPin.version': '权限承载构件 pin · 版本',
  'artifactPin.nativeCarrierSha256': '权限承载构件 pin · 原生构件摘要',
  'artifactPin.sidecarRevision': '权限承载构件 pin · 侧车修订',
  'artifactPin.sidecarSha256': '权限承载构件 pin · 侧车摘要',
  selectedRange: '重新分析所选范围 · 目标范围',
  predecessorRevision: '前一结果集修订版',
  runBudgetCeiling: 'Run Budget Ceiling 状态',
  outboundDataCategory: '外发数据类别',
  expectedOutcome: '预期结果类别',
  selectedPolicyIdentity: '处理策略与策略集版本',
  localFixtureProfile: '本地确定性执行配置',
};

export const SAFE_RETRY_STATEMENT = '单个分析单元的模型请求因瞬时模型服务错误（速率限制、服务端错误、传输失败）失败时，在冻结计划内以完全相同的单元消息安全重试一次；不改变执行绑定、运行来源范围、Provider 绑定、预算状态或覆盖清单。第二次失败即记录为缺口。' as const;
export const NO_PARTICIPATION_STATEMENT = '预计无需中途参与' as const;
/** Where the editor may be asked mid-Run, once a safe retry is moved into 先问你 (Issue #422, S76d; PLAN-005). */
export const ASK_FIRST_SAFE_RETRY_STATEMENT = '模型服务暂时出错时，先问你要不要把这个阅读范围安全地再试一次；只有等你回答的这一步会停下。' as const;
export const PLAN_PREVIEW_FOOTER = '计划说明，不是运行授权' as const;
export const PLAN_REVISION_REQUIRED_REASON = 'plan-revision-required' as const;

/**
 * The exact split every plan version of this Task kind carries inside its canonical envelope. An adaptation the editor
 * withdrew (Issue #419, `不允许`) is not in it, so the Run Authorization binds the plan without it. One the editor moved
 * into 先问你 (Issue #422, S76d) leaves the adaptable list for its own, and the plan then says where the editor may be
 * asked; both are named only when something is there, so every split made before S76d reads back byte for byte.
 */
export function planBoundarySplit(withdrawn: ReadonlyArray<string> = [], askFirst: ReadonlyArray<string> = [], contractRetry = false,
  selectedContract = false): PlanBoundarySplitProjection {
  const entry = (adaptationClass: PlanAdaptationClass) => ({ adaptationClass, label: '安全重试', statement: SAFE_RETRY_STATEMENT });
  const asked = PLAN_ADAPTATION_CLASSES.filter((adaptationClass) => askFirst.includes(adaptationClass) && !withdrawn.includes(adaptationClass));
  const split: PlanBoundarySplitProjection = {
    adaptable: PLAN_ADAPTATION_CLASSES
      .filter((adaptationClass) => !withdrawn.includes(adaptationClass) && !asked.includes(adaptationClass))
      .map(entry),
    ...(asked.length === 0 ? {} : { askFirst: asked.map(entry) }),
    material: (selectedContract ? SELECTED_POLICY_MATERIAL_PLAN_FIELDS : MATERIAL_PLAN_FIELDS).map((field) => ({ field, label: MATERIAL_PLAN_FIELD_LABELS[field] })),
    participation: asked.length === 0
      ? { expected: false, statement: NO_PARTICIPATION_STATEMENT }
      : { expected: true, statement: ASK_FIRST_SAFE_RETRY_STATEMENT },
  };
  if (contractRetry) split.adaptable = [...split.adaptable, { adaptationClass: 'contract-retry', label: '契约重试',
    statement: '单元结果信封无法解析时，以完全相同的单元消息重试一次，计入传输边界；仅在所选处理政策准许时发送。' }];
  return split;
}

function materialValueAt(inputs: MaterialPlanInputsProjection, field: MaterialPlanField): PlanRevisionDiffValue {
  switch (field) {
    case 'providerBinding.providerId': return inputs.providerBinding.providerId;
    case 'providerBinding.modelId': return inputs.providerBinding.modelId;
    case 'providerBinding.adapterRevision': return inputs.providerBinding.adapterRevision;
    case 'providerBinding.configurationRevision': return inputs.providerBinding.configurationRevision;
    case 'providerBinding.credentialReference': return inputs.providerBinding.credentialReference;
    case 'artifactPin.identity': return inputs.artifactPin.identity;
    case 'artifactPin.version': return inputs.artifactPin.version;
    case 'artifactPin.nativeCarrierSha256': return inputs.artifactPin.nativeCarrierSha256;
    case 'artifactPin.sidecarRevision': return inputs.artifactPin.sidecarRevision;
    case 'artifactPin.sidecarSha256': return inputs.artifactPin.sidecarSha256;
    case 'selectedRange': return inputs.selectedRange;
    case 'predecessorRevision': return inputs.predecessorRevision;
    case 'runBudgetCeiling': return inputs.runBudgetCeiling;
    case 'outboundDataCategory': return inputs.outboundDataCategory;
    case 'expectedOutcome': return inputs.expectedOutcome;
    // An absent historical field is not a current pin or a null/default profile. This is a diff label only.
    case 'selectedPolicyIdentity': return inputs.selectedPolicyIdentity ?? '历史记录未保存';
    case 'localFixtureProfile': return inputs.localFixtureProfile ?? '历史记录未保存';
  }
}

/** Every material field whose frozen and proposed values differ, in the fixed field order; empty when nothing material drifted. */
export function diffMaterialPlanInputs(prior: MaterialPlanInputsProjection, proposed: MaterialPlanInputsProjection): PlanRevisionDiffEntryProjection[] {
  const entries: PlanRevisionDiffEntryProjection[] = [];
  for (const field of SELECTED_POLICY_MATERIAL_PLAN_FIELDS) {
    const before = materialValueAt(prior, field);
    const after = materialValueAt(proposed, field);
    if (canonicalJson(before) !== canonicalJson(after)) {
      entries.push({ field, label: MATERIAL_PLAN_FIELD_LABELS[field], prior: before, proposed: after, materiality: 'material' });
    }
  }
  return entries;
}

/** The derived consequence a range change carries: the reuse-plan counts before and after; never itself a material field. */
export function reusePlanCountsDiffEntry(prior: AnalysisReusePlanCounts, proposed: AnalysisReusePlanCounts): PlanRevisionDiffEntryProjection | null {
  if (canonicalJson(prior) === canonicalJson(proposed)) return null;
  return { field: 'reusePlan.counts', label: '复用计划 · 复用/重算/失效/绕过', prior, proposed, materiality: 'derived' };
}

export function sameMaterialPlanInputs(left: MaterialPlanInputsProjection, right: MaterialPlanInputsProjection): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

function asNumber(value: unknown, message: string): number {
  requireAnalysis(typeof value === 'number' && Number.isSafeInteger(value), 'ANALYSIS_RECORD_INVALID', message);
  return value;
}

function asString(value: unknown, message: string): string {
  requireAnalysis(typeof value === 'string', 'ANALYSIS_RECORD_INVALID', message);
  return value;
}

/**
 * The material inputs a frozen plan version carries, re-read from the durable records that froze
 * them: the remote binding of the Provider Resolution Plan, the artifact pin, the reuse plan's
 * selected range and predecessor (absent for the first baseline), the ceiling and the outbound
 * category of that same component, and the expected outcome class of the Task Intent record.
 *
 * All fifteen come from state (Issue #281). Reading a constant here instead would compare a constant
 * with itself: a plan frozen at one Run Budget Ceiling would keep reporting whatever the code says
 * today, and the settable ceiling of S16 (#51) would drift silently rather than suspend the plan.
 */
export function materialPlanInputsOfComponents(
  components: Readonly<Record<string, unknown>>,
  taskIntent: Readonly<Record<string, unknown>>,
): MaterialPlanInputsProjection {
  const providerPlan = components['provider-resolution-plan'];
  const artifactPin = components['artifact-pin'];
  const reusePlan = components['reuse-plan'];
  requireAnalysis(isRecord(providerPlan) && isRecord(providerPlan.remoteBinding) && isRecord(artifactPin), 'ANALYSIS_RECORD_INVALID', '计划组件缺少物质输入。');
  const binding = providerPlan.remoteBinding;
  const range = isRecord(reusePlan) && isRecord(reusePlan.selectedRange) ? reusePlan.selectedRange : null;
  const predecessor = isRecord(reusePlan) && isRecord(reusePlan.predecessor) ? reusePlan.predecessor : null;
  return {
    ...providerPlanPolicyMetadata(providerPlan),
    providerBinding: {
      providerId: asString(binding.providerId, 'Provider 绑定记录无效。'),
      modelId: asString(binding.modelId, 'Provider 绑定记录无效。'),
      adapterRevision: asNumber(binding.adapterRevision, 'Provider 绑定记录无效。'),
      configurationRevision: asNumber(binding.configurationRevision, 'Provider 绑定记录无效。'),
      credentialReference: asString(binding.credentialReference, 'Provider 绑定记录无效。'),
    },
    artifactPin: {
      identity: asString(artifactPin.identity, '构件 pin 记录无效。'),
      version: asString(artifactPin.version, '构件 pin 记录无效。'),
      nativeCarrierSha256: asString(artifactPin.nativeCarrierSha256, '构件 pin 记录无效。'),
      sidecarRevision: asNumber(artifactPin.sidecarRevision, '构件 pin 记录无效。'),
      sidecarSha256: asString(artifactPin.sidecarSha256, '构件 pin 记录无效。'),
    },
    selectedRange: range === null ? null : { startPosition: asNumber(range.startPosition, '所选范围记录无效。'), endPosition: asNumber(range.endPosition, '所选范围记录无效。') },
    predecessorRevision: predecessor === null ? null : {
      revisionId: asString(predecessor.revisionId, '前一修订版记录无效。'),
      ordinal: asNumber(predecessor.ordinal, '前一修订版记录无效。'),
      digest: asString(predecessor.digest, '前一修订版记录无效。'),
    },
    runBudgetCeiling: runBudgetCeilingOf(providerPlan.runBudgetCeiling),
    outboundDataCategory: outboundDataCategoryOf(providerPlan.outboundDataCategory),
    expectedOutcome: asString(taskIntent.expectedOutcome, '任务意图记录无效。'),
  };
}

/** Validate frozen metadata before rebuilding a Plan, including a prepared offline Plan with no outcomes. */
export function providerPlanPolicyMetadata(providerPlan: Readonly<Record<string, unknown>>):
  Pick<MaterialPlanInputsProjection, 'selectedPolicyIdentity' | 'localFixtureProfile'> {
  const binding = isRecord(providerPlan.remoteBinding) ? providerPlan.remoteBinding : providerPlan;
  const pin = isRecord(binding.providerProcessing) ? binding.providerProcessing : null;
  // A version some launch of this scope actually pinned, including developer-live v4 Plans frozen before #440.
  if (pin !== null) requireAnalysis(isRecordedProviderProcessingVersion(pin.operationalScope, pin.version),
    'ANALYSIS_RECORD_INVALID', '计划的处理策略版本无法识别。');
  const hasIdentity = Object.hasOwn(providerPlan, 'selectedPolicyIdentity');
  const hasProfile = Object.hasOwn(providerPlan, 'localFixtureProfile');
  const currentContract = ['v29', 'v30', 'v31', 'v32', 'v33', 'v34', 'v35', 'v36', 'v37', 'v38', 'v39', 'v40'].includes(String(pin?.version));
  requireAnalysis(hasIdentity || (!hasProfile && !currentContract), 'ANALYSIS_RECORD_INVALID', '计划缺少已选策略身份。');
  if (!hasIdentity) return {};
  const selected = selectedPolicyIdentityOf(providerPlan.selectedPolicyIdentity);
  const localPolicy = selected !== null && ['v1', 'v29'].includes(selected.providerProcessingVersion);
  requireAnalysis(selected !== null && pin !== null && Object.keys(pin).length === 4 &&
    pin.decision === (localPolicy ? 'deny' : 'eligible-only') &&
    pin.authorizedLiveTransmissionCount === (localPolicy ? 0 : 'bounded-by-run') &&
    pin.version === selected.providerProcessingVersion &&
    ((pin.operationalScope === 'development-ci' && localPolicy) ||
      (pin.operationalScope === 'ordinary-production' && isRecordedProviderProcessingVersion('ordinary-production', selected.providerProcessingVersion)) ||
      (pin.operationalScope === 'developer-live' && selected.providerProcessingVersion === 'v24')),
  'ANALYSIS_RECORD_INVALID', '计划的已选策略身份无效。');
  const local = isRecord(providerPlan.executionRoute) && providerPlan.executionRoute.kind === 'ai7-local-deterministic';
  requireAnalysis(!local || selected.providerProcessingVersion !== 'v29' || hasProfile,
    'ANALYSIS_RECORD_INVALID', '本地执行计划缺少确定性配置。');
  if (!hasProfile) return { selectedPolicyIdentity: selected };
  const profile = localFixtureProfileOf(providerPlan.localFixtureProfile, selected);
  requireAnalysis(local && pin.operationalScope === 'development-ci' && profile !== null,
    'ANALYSIS_RECORD_INVALID', '计划的本地确定性配置无效。');
  return { selectedPolicyIdentity: selected, localFixtureProfile: profile };
}

/** The outbound data category the frozen component names: public or synthetic, or the editor's own words under ordinary production (Issue #811). */
function outboundDataCategoryOf(value: unknown): MaterialPlanInputsProjection['outboundDataCategory'] {
  requireAnalysis(value === 'public-or-synthetic' || value === 'unpublished-excerpts', 'ANALYSIS_RECORD_INVALID', '外发数据类别记录无效。');
  return value;
}

/**
 * The exact ceiling state the frozen plan carries. It is a material field (ADR 0009), so drift
 * detection must compare the real value rather than a constant: under `developer-live` a plan version
 * froze an explicit token ceiling, and re-preparing at a different ceiling is a Plan Revision.
 */
function runBudgetCeilingOf(value: unknown): MaterialPlanInputsProjection['runBudgetCeiling'] {
  if (value === 'unset') return 'unset';
  requireAnalysis(isRecord(value) && value.kind === 'tokens', 'ANALYSIS_RECORD_INVALID', 'Run Budget Ceiling 记录无效。');
  return { kind: 'tokens', maxTotalTokens: asNumber(value.maxTotalTokens, 'Run Budget Ceiling 记录无效。') };
}

export interface PlanAdaptationRecordInput {
  readonly adaptationClass?: 'safe-retry' | 'contract-retry';
  readonly adaptationId: string;
  readonly attemptId: string;
  readonly runRecordId: string;
  readonly taskIntentId: string;
  readonly ordinal: number;
  readonly unitOrdinal: number;
  readonly attemptIndex: number;
  readonly classifiedReason: string;
  readonly failureCode: string;
  readonly failureClass: string;
  readonly failureStatus: number | null;
  readonly requestDigest: string;
  readonly firstPayloadDigest: string | null;
  /** The digest of the unit message the first attempt submitted, which the retry repeats (Issue #286). */
  readonly firstUnitMessageDigest: string | null;
  readonly planEnvelopeDigest: string;
  readonly bindingDigest: string;
  readonly recordedAt: string;
  /** The editor's answer that let the Run make this retry, once it was moved into 先问你 (Issue #422, S76d). */
  readonly clarificationAnswerId?: string;
}

/** The stored `safe-retry` Plan Adaptation: its projection without what a read derives — the retry's own turn and the label. */
export type PlanAdaptationRecord = Omit<BaselineAnalysisPlanAdaptationProjection, 'retry' | 'repetition' | 'label'>;

/**
 * The immutable `safe-retry` Plan Adaptation record, written before the retry is dispatched: the
 * unit, the class, the attempt index the repetition will carry, the classified reason of the failed
 * first attempt, the first attempt's payload and unit-message digests, and the unchanged envelope and
 * binding digests. The retry's own digests are recorded by the retry's harness span once it exists,
 * and that span names this record (Issue #286).
 */
export function buildPlanAdaptationRecord(input: PlanAdaptationRecordInput): { record: PlanAdaptationRecord; json: string; digest: string } {
  requireAnalysis(UUID_PATTERN.test(input.adaptationId) && UUID_PATTERN.test(input.attemptId) && UUID_PATTERN.test(input.runRecordId) && UUID_PATTERN.test(input.taskIntentId),
    'ANALYSIS_RECORD_INVALID', '计划内调整记录身份无效。');
  requireAnalysis(Number.isSafeInteger(input.ordinal) && input.ordinal >= 1 && Number.isSafeInteger(input.unitOrdinal) && input.unitOrdinal >= 1 &&
    (input.attemptIndex === 2 || (input.adaptationClass === 'contract-retry' && input.attemptIndex === 3)) && DIGEST_PATTERN.test(input.requestDigest) && DIGEST_PATTERN.test(input.planEnvelopeDigest) && DIGEST_PATTERN.test(input.bindingDigest) &&
    (input.firstPayloadDigest === null || DIGEST_PATTERN.test(input.firstPayloadDigest)) &&
    (input.firstUnitMessageDigest === null || DIGEST_PATTERN.test(input.firstUnitMessageDigest)), 'ANALYSIS_RECORD_INVALID', '计划内调整记录无效。');
  const record = {
    adaptationId: input.adaptationId,
    attemptId: input.attemptId,
    runRecordId: input.runRecordId,
    taskIntentId: input.taskIntentId,
    ordinal: input.ordinal,
    unitOrdinal: input.unitOrdinal,
    adaptationClass: input.adaptationClass ?? 'safe-retry',
    attemptIndex: input.attemptIndex,
    classifiedReason: input.classifiedReason,
    failureCode: input.failureCode,
    failureClass: input.failureClass,
    failureStatus: input.failureStatus,
    requestDigest: input.requestDigest,
    firstPayloadDigest: input.firstPayloadDigest,
    firstUnitMessageDigest: input.firstUnitMessageDigest,
    planEnvelopeDigest: input.planEnvelopeDigest,
    bindingDigest: input.bindingDigest,
    recordedAt: input.recordedAt,
    // Named only on a retry the editor answered for, so every other adaptation reads back byte for byte.
    ...(input.clarificationAnswerId === undefined ? {} : { clarificationAnswerId: input.clarificationAnswerId }),
  };
  const canonical = canonicalRecord(record);
  return { record, json: canonical.json, digest: canonical.digest };
}

/** What an adaptation's wording adds when its retry did not repeat the first attempt's unit message (Issue #286). */
export const SAFE_RETRY_REPETITION_DIFFERS = '重试发出的稿件与第 1 次不同' as const;

/**
 * The timeline and Overview wording of one adaptation: `计划内调整 · 单元 N 安全重试 1 次 · <classified reason>`, and the
 * violation after it when the retry's unit message was not the first attempt's (Issue #286).
 */
export function planAdaptationLabel(unitOrdinal: number, classifiedReason: string, repetition: SafeRetryRepetition,
  adaptationClass: 'safe-retry' | 'contract-retry' = 'safe-retry'): string {
  const label = `计划内调整 · 单元 ${unitOrdinal} ${adaptationClass === 'contract-retry' ? '契约重试' : '安全重试'} 1 次 · ${classifiedReason}`;
  return repetition === 'differs' ? `${label} · ${SAFE_RETRY_REPETITION_DIFFERS}` : label;
}

/**
 * The wording of one Plan Revision: `计划修订 · 版本 m → n · <changed fields>`. A pending revision names the
 * next version it will yield and says it is still waiting; a settled one says how it was settled, so
 * a revision the editor no longer has to act on never reads as one that is still asking (Issue #281).
 */
export function planRevisionLabel(
  priorOrdinal: number,
  nextOrdinal: number | null,
  changedFields: ReadonlyArray<string>,
  state: PlanRevisionState = nextOrdinal === null ? 'pending' : 'resolved',
): string {
  const next = nextOrdinal ?? priorOrdinal + 1;
  const suffix = state === 'pending' ? '（待重新确认）'
    : state === 'superseded' ? '（已被后一次修订取代）'
      : state === 'reverted' ? '（已回退）' : '';
  return `计划修订 · 版本 ${priorOrdinal} → ${next}${suffix} · ${changedFields.join('、')}`;
}

export function selectedRangeEquals(left: BaselineAnalysisSelectedRange | null, right: BaselineAnalysisSelectedRange | null): boolean {
  return left === null || right === null ? left === right : left.startPosition === right.startPosition && left.endPosition === right.endPosition;
}
