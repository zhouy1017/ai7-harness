import type { DatabaseSync } from 'node:sqlite';
import { modelServiceChannelOf, MODEL_SERVICE_ROUTE_BINDINGS, type FrozenWebToolsBackend, type FrozenWebToolsFallback, type SearchBackendSettingsProjection } from '../../shared/protocol.js';
import type { NativeWebStanding } from '../../shared/protocol/search-backends.js';
import { CONFIGURED_DEVELOPMENT_CREDENTIAL_REFERENCES } from '../../shared/provider-configuration.generated.js';
import type { SearchFallbackTerms } from '../launch-policy.js';
import type { RemoteExecutionRoute } from '../provider/egress-gate.js';
import { nativeWebDigest, type NativeWebRequest } from '../provider/native-web.js';
import { nativeWebTerms } from '../provider/native-web-rule.js';
import { recordingGuardInstalled } from '../provider/recording-send-observer.js';
import { freezeSearchFallback, readSearchBackendConnections, readSearchOverride } from '../provider/search-backend-settings.js';
import { SEARCH_BACKENDS } from '../provider/search-backends.js';
import { searchBackend, searchBackendConfigurationDigest } from '../provider/search-backends/index.js';
import { chooseWebAccess, nativeToolVerified, nativeWebOf, webFunctionsOf, type ConfiguredSearch, type NativeWebAbility, type NativeWebSwitchChoice, type WebAccessChoice } from '../provider/web-access.js';
import type { LaunchBinding } from './baseline-analysis-types.js';
import { AnalysisError } from './canonical.js';

/** What one plan freezes about the web (ADR 0110, Issue #1771). `webAccess` is absent in a plan older than policy v39. */
export interface FrozenSearchPlan {
  readonly webAccess?: WebAccessChoice;
  readonly webToolsBackend?: FrozenWebToolsBackend;
  readonly searchCredentialReference?: string;
  readonly webToolsFallback?: FrozenWebToolsFallback;
}

/** The exact model a plan is frozen on. */
export interface SearchPlanModel {
  readonly route: string;
  readonly model: string;
  readonly endpoint: string;
  readonly credentialReference: string;
  readonly scope?: 'ordinary-production' | undefined;
}

/** Whether a frozen choice lets the model use a web ability of its own. */
export function usesNativeWeb(choice: WebAccessChoice | null | undefined): choice is WebAccessChoice {
  return choice != null && (choice.search.source === 'model-native' || choice.read.source === 'model-native');
}

/**
 * The web functions of AI7 one frozen choice still registers, or nothing when the plan uses no native ability: a plan with a
 * configured service, and every earlier plan, keeps the whole pair and its recorded digests.
 */
export function frozenWebFunctions(choice: WebAccessChoice | null | undefined): { readonly webFunctions?: ReadonlyArray<'webfetch' | 'websearch'> } {
  return usesNativeWeb(choice) ? { webFunctions: webFunctionsOf(choice) } : {};
}

/** The native tools one ability set names, whole: what a digest or a request of exactly these abilities carries. */
export function nativeToolsOf(choice: WebAccessChoice, abilities: ReadonlyArray<NativeWebAbility>): NativeWebRequest {
  const search = abilities.includes('search') && choice.search.source === 'model-native' ? choice.search.tool : null;
  const read = abilities.includes('read') && choice.read.source === 'model-native' ? choice.read.tool : null;
  return { search, read, searchWithRead: search !== null && read !== null ? choice.searchWithRead : null };
}

/** The saved service a retained source is recorded under, or `null` when the model's own search found it: that source is the model route the Run Report names. */
export function evidenceServiceOf(backend: Pick<FrozenWebToolsBackend, 'backendId'> | undefined): string | null {
  return SEARCH_BACKENDS.find((entry) => entry.shipped && entry.id === backend?.backendId)?.id ?? null;
}

const SETUP_NEEDED = '当前模型渠道不自带联网搜索；请在 设置 › 联网检索 为一个检索服务保存密钥。';
/** The model can search, but not for this task or not in this plan: the sentence above would be untrue. */
const SERVICE_NEEDED = '这项任务需要联网检索，但还没有可用的检索服务；请在 设置 › 联网检索 保存一个密钥。';
const SELECTED_SERVICE_UNREADY = '你已选择始终使用所选后端，但它还没有可用密钥；请在 设置 › 联网检索 保存它的密钥，或关闭这一选项。';

/** ADR 0108 named each recording's models on this date: a recording's native choice is the launch's and has no connection row to date it. */
const RECORDING_BOUND_AT = '2026-11-24T00:00:00.000Z';

/** Whether a launch is a recording, which binds every kind to its one provider. */
export function isRecordingLaunch(launch: Pick<LaunchBinding, 'operationalScope' | 'liveForKind'>): boolean {
  return launch.operationalScope === 'developer-live' && launch.liveForKind !== undefined;
}

/**
 * What one recorded research plan searches with: the model's own ability, under the case that names the kind. ADR 0108 gives a
 * recording no outside search service, so anything else refuses here, before a plan exists and before its first request.
 */
function freezeRecordingSearch(model: SearchPlanModel, rule: unknown, taskKind: string): FrozenSearchPlan {
  const terms = nativeWebTerms(rule, taskKind), declared = nativeWebOf(model.route as RemoteExecutionRoute, model.model);
  if (terms?.search !== true || declared.search === null) throw new AnalysisError('SEARCH_CREDENTIAL_MISSING', '这次录制没有准入的检索能力，未发送任何内容。');
  if (!recordingGuardInstalled()) throw new AnalysisError('SEARCH_CREDENTIAL_MISSING', '这次录制没有发送前守卫，未发送任何内容。');
  const read = terms.read ? declared.read : null;
  return nativeSource(model, chooseWebAccess({ permission: { search: true, read: true }, settings: { connections: [], alwaysUseSelected: false },
    native: { search: declared.search, read, searchWithRead: read === null ? null : declared.searchWithRead } }), RECORDING_BOUND_AT);
}

/** The connection time of the model itself: a native search is selected together with its model. */
function modelConnectedAt(db: DatabaseSync, credentialReference: string): string | null {
  const row = db.prepare("SELECT credential_updated_at FROM model_service_connections WHERE credential_reference = ? AND credential_operation_state = 'ready'").get(credentialReference);
  return row === undefined ? null : String(row.credential_updated_at);
}

function nativeSource(model: SearchPlanModel, choice: WebAccessChoice, selectedAt: string): FrozenSearchPlan {
  const channel = modelServiceChannelOf(model.route);
  const label = channel === null ? model.route : MODEL_SERVICE_ROUTE_BINDINGS[channel].providerLabel;
  const verified = choice.search.source === 'model-native' && nativeToolVerified(choice.search.tool);
  return { webAccess: choice, searchCredentialReference: model.credentialReference,
    webToolsBackend: { backendId: model.route, host: new URL(model.endpoint).host,
      configurationDigest: nativeWebDigest(model.route as RemoteExecutionRoute, model.model, nativeToolsOf(choice, ['search', 'read'])), selectedAt,
      selectionSource: 'model-channel', sourceLabel: verified ? label : `${label}（未实测）` } };
}

/**
 * What 设置 › 联网检索 says the selected model can do by itself: the same binding, connection, rule and declaration a new plan
 * chooses from, read apart from the editor's forced service. Nothing is frozen and nothing is sent.
 */
export function nativeWebSettings(db: DatabaseSync, launch: Pick<LaunchBinding, 'live' | 'policy'>): SearchBackendSettingsProjection['nativeWeb'] {
  const { live } = launch;
  if (live?.scope !== 'ordinary-production' || modelConnectedAt(db, live.credentialReference) === null) return undefined;
  const terms = (launch.policy?.providerProcessing.admittedRules ?? [])
    .filter((rule) => rule.modelRole === 'Main Editorial Role' && rule.route === live.route && rule.model === live.model)
    .flatMap((rule) => rule.nativeWeb?.taskKinds.flatMap((kind) => nativeWebTerms(rule, kind) ?? []) ?? []);
  if (terms.length === 0) return undefined;
  const declared = nativeWebOf(live.route, live.model);
  const standing = (ability: NativeWebAbility): NativeWebStanding => {
    const tool = declared[ability];
    return tool === null || !terms.some((entry) => entry[ability]) ? 'none' : nativeToolVerified(tool) ? 'verified' : 'untested';
  };
  return { search: standing('search'), read: standing('read') };
}

/**
 * Derive the web pins of one plan whose task may research. Under policy v39 search and page reading are chosen apart for the
 * exact model: the model's own ability first, a saved service when it has none, and the editor's forced service before both.
 * A rule without the native block chooses a saved service only, exactly as its plans always did. `switched` is the editor's
 * press after a failure: the named abilities are chosen as if the model had none, in this plan alone.
 */
export function freezeSearchPlan(db: DatabaseSync, input: {
  readonly model: SearchPlanModel; readonly rule: unknown; readonly taskKind: string; readonly fallbackTerms: SearchFallbackTerms | null;
  readonly switched?: NativeWebSwitchChoice | undefined;
  /** The launch is a recording: see `freezeRecordingSearch`. */
  readonly recording?: boolean;
}): FrozenSearchPlan {
  const { model } = input;
  if (input.recording === true) return freezeRecordingSearch(model, input.rule, input.taskKind);
  const production = model.scope === 'ordinary-production';
  const connections = readSearchBackendConnections(db);
  const terms = production ? nativeWebTerms(input.rule, input.taskKind) : null;
  const connectedAt = terms === null ? null : modelConnectedAt(db, model.credentialReference);
  const declared = nativeWebOf(model.route as RemoteExecutionRoute, model.model);
  const own = (ability: NativeWebAbility): boolean => terms?.[ability] === true && connectedAt !== null && input.switched?.abilities.includes(ability) !== true;
  const search = own('search') ? declared.search : null;
  const read = own('read') ? declared.read : null;
  const choice: WebAccessChoice = { ...chooseWebAccess({ permission: { search: true, read: true },
    native: { search, read, searchWithRead: search !== null && read !== null ? declared.searchWithRead : null },
    settings: { connections, alwaysUseSelected: production && readSearchOverride(db) } }),
    ...(input.switched === undefined ? {} : { switched: { runRecordId: input.switched.runRecordId, abilities: input.switched.abilities } }) };
  const webAccess = terms === null ? {} : { webAccess: choice };
  if (choice.search.source === 'model-native') return nativeSource(model, choice, connectedAt!);
  // A development launch reads its fixed development keys, so a saved key is not what makes a service usable there.
  const configured: ConfiguredSearch = production ? choice.search as ConfiguredSearch
    : { source: 'configured-backend', backendId: (connections.find((row) => row.selected) ?? connections[0]!).backendId };
  if (configured.source === 'setup-required') throw new AnalysisError('SEARCH_CREDENTIAL_MISSING', configured.backendId === null ? declared.search === null ? SETUP_NEEDED : SERVICE_NEEDED : SELECTED_SERVICE_UNREADY);
  const row = connections.find((entry) => entry.backendId === configured.backendId)!;
  const { declaration } = searchBackend(configured.backendId);
  const fallback = production ? freezeSearchFallback(db, input.fallbackTerms, declaration.id) : undefined;
  return { ...webAccess,
    webToolsBackend: { backendId: declaration.id, host: declaration.host!, configurationDigest: searchBackendConfigurationDigest(declaration.id), selectedAt: row.selectedAt, selectionSource: 'configured-backend' },
    searchCredentialReference: production ? row.credentialReference! : CONFIGURED_DEVELOPMENT_CREDENTIAL_REFERENCES[declaration.credentialSlot],
    ...(fallback === undefined ? {} : { webToolsFallback: fallback }) };
}
