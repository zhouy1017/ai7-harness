import type { SearchBackendConnectionProjection } from '../../shared/protocol.js';
import type { RemoteExecutionRoute } from './egress-gate.js';
import type { CapabilityEvidence } from './model-profile.js';
import { GENERATED_NATIVE_WEB } from './provider-profiles.generated.js';
import { SEARCH_BACKENDS } from './search-backends.js';

/**
 * Where a task that may use the web gets its search and its page reading (ADR 0110): one pure decision over the route's
 * declaration, the task's own permission and the editor's settings. Nothing here sends, admits a tool or reads a
 * credential. A caller passes only what a selected policy already permits and freezes the answer with the plan.
 */

/** Whether one request may carry two things at once. Only a stated `same-request` is sent together. */
export type WebCombination = 'same-request' | 'separate-request' | 'unverified';

/** One provider-run tool, as its document under `config/providers/` declares it. */
export interface NativeWebTool {
  /** The tool object the route's request shape takes, joined to the request's tools unchanged. */
  readonly definition: Readonly<Record<string, unknown>>;
  /** The exact model ids the evidence names. */
  readonly models: ReadonlyArray<string>;
  readonly evidence: CapabilityEvidence;
  readonly withFunctionTools: WebCombination;
  readonly withStructuredOutput: WebCombination;
}

export interface NativeReadTool extends NativeWebTool {
  /** Where an address must stand for the tool to read it. */
  readonly addresses: 'conversation' | 'last-user-message';
  readonly maxAddresses: number | null;
}

export interface NativeWebDeclaration {
  readonly search: NativeWebTool | null;
  readonly read: NativeReadTool | null;
  readonly searchWithRead: WebCombination | null;
}

const NONE_DECLARED: NativeWebDeclaration = Object.freeze({ search: null, read: null, searchWithRead: null });

/** What this exact model has on this exact route. The same model behind a gateway has only what the gateway declares. */
export function nativeWebOf(route: RemoteExecutionRoute, model: string): NativeWebDeclaration {
  const declared = GENERATED_NATIVE_WEB[route];
  if (declared === undefined) return NONE_DECLARED;
  const search = declared.search?.models.includes(model) === true ? declared.search : null;
  const read = declared.read?.models.includes(model) === true ? declared.read : null;
  return { search, read, searchWithRead: search !== null && read !== null ? declared.searchWithRead : null };
}

/** A declared tool counts as verified only once a recorded live item exercised it. Documentation alone does not. */
export function nativeToolVerified(tool: NativeWebTool): boolean {
  return tool.evidence.kind === 'live-test-item';
}

/** The editor's saved search services, and whether 始终使用所选后端 is on. */
export interface SearchSettings {
  readonly connections: ReadonlyArray<SearchBackendConnectionProjection>;
  readonly alwaysUseSelected: boolean;
}

export type ConfiguredSearch =
  | { readonly source: 'configured-backend'; readonly backendId: string }
  /** Nothing usable is saved. `backendId` names the service the editor insisted on, when there is one. */
  | { readonly source: 'setup-required'; readonly backendId: string | null };

export type SearchSource = { readonly source: 'not-permitted' } | { readonly source: 'model-native'; readonly tool: NativeWebTool } | ConfiguredSearch;

/** `this-computer` is AI7's own page reading under its existing `fetch-public-source` authorization. It is not an outside search service. */
export type ReadSource = { readonly source: 'not-permitted' } | { readonly source: 'model-native'; readonly tool: NativeReadTool } | { readonly source: 'this-computer' };

export interface WebAccessChoice {
  readonly search: SearchSource;
  readonly read: ReadSource;
  /**
   * Who keeps the original text of a cited page. A provider's citation, snippet or summary is never that text, so a native
   * search or reading changes nothing here. `none` only where the task may not open a page at all.
   */
  readonly originalPages: 'this-computer' | 'none';
  readonly searchWithRead: WebCombination | null;
  /** The editor's switch this plan was started with; absent in every other plan. */
  readonly switched?: Omit<NativeWebSwitchChoice, 'kind'>;
}

/** 改用 after a failure (ADR 0110 §3): the Run whose own search or reading failed, its task kind, and what goes elsewhere in the new plan. */
export interface NativeWebSwitchChoice {
  readonly runRecordId: string;
  readonly kind: string;
  readonly abilities: ReadonlyArray<NativeWebAbility>;
}

const usable = (row: SearchBackendConnectionProjection): boolean => row.credentialOperationState === 'ready' && row.credentialReference !== null;

/**
 * The saved service a search goes to when the model's own search is not used: the selected one, then any other with a key in
 * the default order. A service the editor insisted on has no substitute.
 */
export function configuredSearch({ connections, alwaysUseSelected }: SearchSettings): ConfiguredSearch {
  const selected = connections.find((row) => row.selected);
  if (selected !== undefined && usable(selected)) return { source: 'configured-backend', backendId: selected.backendId };
  if (alwaysUseSelected) return { source: 'setup-required', backendId: selected?.backendId ?? null };
  const next = SEARCH_BACKENDS.find((backend) => backend.shipped && connections.some((row) => row.backendId === backend.id && usable(row)));
  return next === undefined ? { source: 'setup-required', backendId: null } : { source: 'configured-backend', backendId: next.id };
}

/**
 * Choose both sources. `permission` is the task's own frozen permission to search and to open pages: no model ability, saved
 * key or setting adds to it. Search and reading are decided apart, so a model with one of them uses that one.
 */
export function chooseWebAccess(input: {
  readonly permission: { readonly search: boolean; readonly read: boolean };
  /** What `nativeWebOf` reads for the task's exact route and model. */
  readonly native: NativeWebDeclaration;
  readonly settings: SearchSettings;
}): WebAccessChoice {
  const { native } = input;
  const search: SearchSource = !input.permission.search ? { source: 'not-permitted' }
    : native.search !== null && !input.settings.alwaysUseSelected ? { source: 'model-native', tool: native.search }
    : configuredSearch(input.settings);
  const read: ReadSource = !input.permission.read ? { source: 'not-permitted' }
    : native.read !== null ? { source: 'model-native', tool: native.read } : { source: 'this-computer' };
  return { search, read, originalPages: input.permission.read ? 'this-computer' : 'none',
    searchWithRead: search.source === 'model-native' && read.source === 'model-native' ? native.searchWithRead : null };
}

export type NativeWebAbility = 'search' | 'read';

/**
 * The web functions of AI7 that a choice still offers the model. An ability the model has itself is never offered twice, so
 * a native search leaves no function that could reach a saved service.
 */
export function webFunctionsOf(choice: WebAccessChoice): ReadonlyArray<'webfetch' | 'websearch'> {
  return [...(choice.read.source === 'this-computer' ? ['webfetch' as const] : []), ...(choice.search.source === 'configured-backend' ? ['websearch' as const] : [])];
}

/**
 * How a step's native tools travel beside what the task's request already carries. Whatever the vendor does not state to
 * combine goes in a request of its own, still with the native tool.
 */
export function nativeRequests(choice: WebAccessChoice, task: { readonly functionTools: boolean; readonly structuredOutput: boolean }): {
  readonly withTask: ReadonlyArray<NativeWebAbility>;
  readonly onTheirOwn: ReadonlyArray<ReadonlyArray<NativeWebAbility>>;
} {
  const together = choice.searchWithRead === 'same-request';
  const withTask: NativeWebAbility[] = [];
  const apart: NativeWebAbility[] = [];
  for (const ability of ['search', 'read'] as const) {
    const chosen = choice[ability];
    if (chosen.source !== 'model-native') continue;
    const joins = (!task.functionTools || chosen.tool.withFunctionTools === 'same-request') &&
      (!task.structuredOutput || chosen.tool.withStructuredOutput === 'same-request') && (withTask.length === 0 || together);
    (joins ? withTask : apart).push(ability);
  }
  return { withTask, onTheirOwn: together && apart.length > 0 ? [apart] : apart.map((ability) => [ability]) };
}

/** What the editor may switch to once the model's own search or reading has failed: never used until they ask for it. */
export type EditorAlternative = ConfiguredSearch | { readonly source: 'this-computer' };

export type AfterNativeFailure =
  | { readonly next: 'retry-native' }
  /** Finish what needs no web, mark the rest 未能联网核实, and offer the switch. */
  | { readonly next: 'continue-unverified'; readonly offer: EditorAlternative }
  | { readonly next: 'switch'; readonly to: EditorAlternative };

/**
 * What follows `failures` consecutive failures of the model's own ability: one retry of the same ability, then no web.
 * Having no such ability is `chooseWebAccess`'s case and needs no question. A failure is not that case, so a saved service
 * is reached only with `editorSwitched`, which is the editor's press after the failure and never a setting.
 */
export function afterNativeFailure(input: {
  readonly choice: WebAccessChoice;
  readonly ability: NativeWebAbility;
  readonly failures: number;
  readonly editorSwitched: boolean;
  readonly settings: SearchSettings;
}): AfterNativeFailure {
  if (input.choice[input.ability].source !== 'model-native' || !Number.isSafeInteger(input.failures) || input.failures < 1) throw new Error('WEB_ACCESS_NOT_A_NATIVE_FAILURE');
  if (input.failures === 1) return { next: 'retry-native' };
  const offer: EditorAlternative = input.ability === 'search' ? configuredSearch(input.settings) : { source: 'this-computer' };
  return input.editorSwitched && offer.source !== 'setup-required' ? { next: 'switch', to: offer } : { next: 'continue-unverified', offer };
}
