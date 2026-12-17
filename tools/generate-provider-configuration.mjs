import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, posix, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { validatePolicyDocument } from './validate-policies.mjs';

/**
 * The provider configuration generator of ADR 0073 §2 (Issue #435, S55a; Issue #715).
 *
 * A provider whose request shape AI7 already implements is configured by one document under
 * `config/providers/<provider-id>.json`, validated against `provider-configuration.v1.schema.json`
 * and against the semantic rules below. From every document together this tool generates four
 * checked-in files, and nothing else may say what they say:
 *
 *   src/shared/provider-configuration.generated.ts      the closed unions (route ids, credential slots),
 *                                                        the provider labels, the development references
 *   src/service/provider/provider-profiles.generated.ts the route profiles and the model profiles
 *   tools/provider-credential-slots.generated.mjs       the enrollment helper's slot list
 *   docs/development/provider-support.md                the support page
 *
 *   node tools/generate-provider-configuration.mjs                        write the four files
 *   node tools/generate-provider-configuration.mjs --check                exit 1 naming every file that is not current
 *   node tools/generate-provider-configuration.mjs --ledger <cache root>  developer host only: compare the recorded
 *                                                                         evidence with the Provider Test Ledger;
 *                                                                         repeat `--ledger` for each further ledger
 *
 * Generation is deterministic: the same documents give the same bytes, with no clock reading and no
 * hash of the output. A document is a claim about the request shape (ADR 0073 §3): nothing generated
 * here makes a route bindable, enrolls a credential, or transmits anything. Bindability is the
 * Provider Processing policy's, and the policy bytes are not read here.
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const PROVIDERS_DIRECTORY = 'config/providers';
export const SCHEMA_FILE = 'provider-configuration.v1.schema.json';
/**
 * The evidence a document may cite that no page can supply, recorded row by row (Issue #715): the live test items the
 * ADR 0067 Provider Test Ledger holds, each with the route and model it was sent to and the UTC day it was recorded,
 * and the production route's frozen request baseline with the models whose bytes it pins. The ledger itself lives
 * outside every checkout and CI has none, so this record is its reviewed mirror: a new live item is added here, in the
 * pull request that records it, and `--ledger` compares the two on a developer host. Without it a document alone could
 * make a model readable by naming an item nobody sent, or by borrowing one sent to another row. The record and its
 * schema live in their own subdirectory because everything that reads `config/providers/*.json` (J-12 among them)
 * reads a provider document, and the record is not one.
 *
 * A ledger line is history and is never withdrawn, but a model row can leave the documents. The item then stays in the
 * record, marked `withdrawn` with the Issue that took the row out (Issue #743), so `--ledger` keeps mirroring the
 * ledger for its whole life and the support page discloses the item as a row no longer declared. The marker is
 * explicit rather than inferred from the documents: an undeclared row without it is still refused, because in CI,
 * where no ledger exists, that refusal is what catches a new item recorded under a mistyped route or model.
 */
export const RECORDED_EVIDENCE_DIRECTORY = 'recorded-evidence';
export const RECORDED_EVIDENCE_FILE = 'recorded-evidence.json';
export const RECORDED_EVIDENCE_SCHEMA_FILE = 'recorded-evidence.v1.schema.json';
/**
 * The web search backends (Issue #883; Owner decisions 24⁵): one document per vendor under their own subdirectory, validated
 * against their own schema, because everything that reads `config/providers/*.json` reads a model provider document. A
 * search backend contributes exactly one credential slot (ADR 0073 §4) and a section of the support page, and nothing else:
 * no route id, no provider label, no model profile, so the Model Role's closed unions and the 尚未支持 list are unchanged.
 */
export const SEARCH_BACKENDS_DIRECTORY = 'search-backends';
export const SEARCH_BACKEND_SCHEMA_FILE = 'search-backend.v1.schema.json';
export const OUTPUT_PATHS = Object.freeze({
  shared: 'src/shared/provider-configuration.generated.ts',
  profiles: 'src/service/provider/provider-profiles.generated.ts',
  slots: 'tools/provider-credential-slots.generated.mjs',
  support: 'docs/development/provider-support.md',
});

/** The adapter's closed capability unions (`src/service/provider/model-profile.ts`), and the value that means absent. */
export const CAPABILITY_VALUES = Object.freeze({
  requestShape: ['openai-chat-completions', 'anthropic-messages', 'openai-responses', 'google-generate-content'],
  reasoningControl: ['none', 'deepseek-thinking'],
  structuredOutput: ['none', 'json-object', 'json-schema', 'tool-call'],
  answerChannel: ['none', 'message-content-string', 'content-text-blocks', 'output-message-text', 'candidate-parts-text'],
  reasoningChannel: ['none', 'message-reasoning-content', 'content-thinking-blocks', 'output-reasoning-items', 'candidate-thought-parts'],
  usageAttribution: ['includes-reasoning', 'separate', 'unknown'],
  toolCalling: ['none', 'function'],
  webSearchTool: ['none', 'provider-tool'],
  streaming: ['none', 'chat-completions-sse', 'responses-sse', 'messages-sse', 'generate-content-sse'],
});
const CAPABILITIES = Object.keys(CAPABILITY_VALUES);
const ABSENT = Object.freeze({
  reasoningControl: 'none',
  structuredOutput: 'none',
  answerChannel: 'none',
  reasoningChannel: 'none',
  usageAttribution: 'unknown',
  toolCalling: 'none',
  webSearchTool: 'none',
  streaming: 'none',
});

/**
 * What each request shape can carry, as the adapter implements it today. A document that declares
 * anything else describes a route every assembly or every response would refuse, which is a
 * document error rather than a configuration.
 */
const SHAPE_RULES = Object.freeze({
  'openai-chat-completions': {
    answerChannel: 'message-content-string',
    reasoningChannel: 'message-reasoning-content',
    structuredOutput: ['none', 'json-object'],
    reasoningControl: ['none', 'deepseek-thinking'],
    toolCalling: ['none', 'function'],
    streaming: 'chat-completions-sse',
    requiresOutputCap: false,
    headerForms: ['authorization-bearer'],
  },
  'anthropic-messages': {
    answerChannel: 'content-text-blocks',
    reasoningChannel: 'content-thinking-blocks',
    structuredOutput: ['none'],
    reasoningControl: ['none'],
    toolCalling: ['none', 'function'],
    streaming: 'messages-sse',
    requiresOutputCap: true,
    headerForms: ['authorization-bearer', 'x-api-key'],
  },
  'openai-responses': {
    answerChannel: 'output-message-text',
    reasoningChannel: 'output-reasoning-items',
    structuredOutput: ['none'],
    reasoningControl: ['none'],
    toolCalling: ['none', 'function'],
    streaming: 'responses-sse',
    requiresOutputCap: false,
    headerForms: ['authorization-bearer'],
  },
  'google-generate-content': {
    answerChannel: 'candidate-parts-text',
    reasoningChannel: 'candidate-thought-parts',
    structuredOutput: ['none'],
    reasoningControl: ['none'],
    toolCalling: ['none', 'function'],
    streaming: 'generate-content-sse',
    requiresOutputCap: false,
    headerForms: ['x-goog-api-key', 'authorization-bearer'],
  },
});

/**
 * What the adapter implements for each protocol family (Issue #1180, ADR 0094 §1), proven by the provider-free family
 * fixtures under `tests/fixtures/model/provider-families/`. A family states `supported` or `unsupported`; a declared model is
 * `supported` for `text`, `stream` or `functionTools` only where its own capability is declared on evidence, and
 * `untested` otherwise (`src/service/provider/family-dispositions.ts` refuses every demand that is not `supported`).
 * Structured output retains the chat-completions spelling. Reasoning control and native opaque continuation are
 * implemented by each family's encoder. `providerTools` is the provider's own web search and page reading, which a family
 * carries only for a tool its route declares (ADR 0110).
 */
const FAMILY_ASPECTS = Object.freeze(['text', 'stream', 'functionTools', 'usage', 'cancellation', 'accountLimit', 'rateLimit',
  'structuredOutput', 'reasoningControl', 'reasoningContinuation', 'providerTools']);
const MODEL_ASPECTS = Object.freeze(['text', 'stream', 'functionTools']);
const CHAT_ONLY_ASPECTS = new Set(['structuredOutput']);
export const FAMILY_DISPOSITIONS = Object.freeze(Object.fromEntries(Object.keys(SHAPE_RULES).map((shape) => [shape,
  Object.freeze(Object.fromEntries(FAMILY_ASPECTS.map((aspect) => [aspect,
    CHAT_ONLY_ASPECTS.has(aspect) && shape !== 'openai-chat-completions' ? 'unsupported' : 'supported'])))])));

/** Whether one resolved model declares a per-model aspect: the same rule `family-dispositions.ts` applies at runtime. */
function declaresAspect(_model, shape, aspect) {
  return FAMILY_DISPOSITIONS[shape][aspect] === 'supported';
}

/**
 * The provider's own web search and page reading on one route (ADR 0110), or `null` where the document declares none.
 * Search and reading are separate declarations over exact model ids, each cited to a page or a live item. Where a declared
 * model row says whether a search tool exists (`webSearchTool`), the two must agree, so the support page cannot contradict
 * what a Run would choose.
 */
function resolveNativeWeb(route, models, where, cite) {
  if (route.nativeWeb === undefined) return null;
  const resolve = (kind) => {
    const tool = route.nativeWeb[kind];
    if (tool === undefined) return null;
    const at = `${where} nativeWeb.${kind}`;
    refuse(Object.keys(tool.definition).length > 0, `PROVIDER_CONFIGURATION/native-web-definition: ${at} (the tool object is empty)`);
    // Every listed model answers for the evidence: a live item proves the one model it was sent to and no other.
    const [evidence] = tool.models.map((model) => cite(tool.evidence, at, { route: route.routeId, model }));
    refuse(evidence.kind === 'vendor-documentation' || evidence.kind === 'live-test-item',
      `PROVIDER_CONFIGURATION/native-web-unverified: ${at} (a tool no page or item establishes is left undeclared)`);
    return { ...tool, evidence };
  };
  const search = resolve('search');
  const read = resolve('read');
  refuse(search !== null || read !== null, `PROVIDER_CONFIGURATION/native-web-empty: ${where}`);
  refuse((search !== null && read !== null) === (route.nativeWeb.searchWithRead !== undefined),
    `PROVIDER_CONFIGURATION/native-web-combination: ${where} (searchWithRead is stated exactly when both tools are declared)`);
  for (const model of models) {
    refuse((model.capabilities.webSearchTool === 'provider-tool') === (search !== null && search.models.includes(model.model)),
      `PROVIDER_CONFIGURATION/native-web-disagrees: ${where} model ${model.model} (webSearchTool=${model.capabilities.webSearchTool})`);
  }
  return { search, read, searchWithRead: route.nativeWeb.searchWithRead ?? null };
}

/** Route ids the product owns itself and no document may take. */
const RESERVED_ROUTE_IDS = new Set(['ai7-local-deterministic']);

/**
 * Provider-specific behaviour still spelled by the adapter rather than by configuration, and the providers it may be
 * declared for: DeepSeek's `thinking` / `reasoning_effort` pair and the DSH attribution headers belong to the production
 * route, and the `x-opencode-session` header with its developer-live User-Agent to the OpenCode Go gateway, the one
 * whose page prints the header (ADR 0080 §3; the Zen page names none). Until the header names and parameters are
 * configuration (#452), a document of any other provider may not switch them on.
 */
const DEEPSEEK_ONLY_PROVIDERS = new Set(['deepseek-open-platform']);
const SESSION_HEADER_PROVIDERS = new Set(['opencode-go']);

/**
 * Host names an endpoint may never use, whatever the schema's pattern admits: local and internal names, and the
 * names RFC 2606 and RFC 6761 reserve so that they never resolve on the public Internet.
 */
const LOCAL_HOST = /(^|\.)(localhost|local|internal|lan|home|arpa|test|example|invalid)$/u;
const IPV4_HOST = /^\d{1,3}(\.\d{1,3}){3}$/u;

/** A calendar day, not only its shape: `2023-13-45` is refused. */
function isCalendarDay(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(text)) return false;
  const day = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === text;
}

export class ProviderConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProviderConfigurationError';
  }
}

function refuse(condition, message) {
  if (!condition) throw new ProviderConfigurationError(message);
}

/**
 * Every `<id>.json` beside the schema, sorted by file name, parsed; the schema itself is returned apart, and so is the
 * recorded evidence with its own schema, read from the `recorded-evidence/` subdirectory.
 */
export function readProviderDocuments(directory = resolve(ROOT, PROVIDERS_DIRECTORY)) {
  const names = readdirSync(directory).filter((name) => name.endsWith('.json')).sort();
  refuse(names.includes(SCHEMA_FILE), `PROVIDER_CONFIGURATION/schema-absent: ${SCHEMA_FILE}`);
  const read = (name) => JSON.parse(readFileSync(resolve(directory, name), 'utf8'));
  const documents = names
    .filter((name) => name !== SCHEMA_FILE)
    .map((file) => {
      refuse(!file.endsWith('.schema.json'), `PROVIDER_CONFIGURATION/unknown-schema: ${file}`);
      return { file, data: read(file) };
    });
  const recordedEvidence = {};
  for (const [key, name] of [['schema', RECORDED_EVIDENCE_SCHEMA_FILE], ['data', RECORDED_EVIDENCE_FILE]]) {
    const path = resolve(directory, RECORDED_EVIDENCE_DIRECTORY, name);
    refuse(existsSync(path), `PROVIDER_CONFIGURATION/recorded-evidence-absent: ${RECORDED_EVIDENCE_DIRECTORY}/${name}`);
    recordedEvidence[key] = JSON.parse(readFileSync(path, 'utf8'));
  }
  const runtimeBindings = Object.fromEntries([['data', 'model-table.json'], ['schema', 'model-table.v1.schema.json']]
    .map(([key, name]) => [key, JSON.parse(readFileSync(resolve(directory, 'runtime-bindings', name), 'utf8'))]));
  return { schema: read(SCHEMA_FILE), documents, recordedEvidence, runtimeBindings, searchBackends: readSearchBackendDocuments(resolve(directory, SEARCH_BACKENDS_DIRECTORY)) };
}

/** Every search backend document beside its schema in the `search-backends/` subdirectory, sorted by file name, parsed. */
export function readSearchBackendDocuments(directory) {
  refuse(existsSync(resolve(directory, SEARCH_BACKEND_SCHEMA_FILE)), `PROVIDER_CONFIGURATION/search-backend-schema-absent: ${SEARCH_BACKENDS_DIRECTORY}/${SEARCH_BACKEND_SCHEMA_FILE}`);
  const read = (name) => JSON.parse(readFileSync(resolve(directory, name), 'utf8'));
  const documents = readdirSync(directory)
    .filter((name) => name.endsWith('.json') && name !== SEARCH_BACKEND_SCHEMA_FILE)
    .sort()
    .map((file) => {
      refuse(!file.endsWith('.schema.json'), `PROVIDER_CONFIGURATION/unknown-schema: ${SEARCH_BACKENDS_DIRECTORY}/${file}`);
      return { file, data: read(file) };
    });
  return { schema: read(SEARCH_BACKEND_SCHEMA_FILE), documents };
}

/**
 * The one optional closed candidate namespace (Issue #1055): its own evidence, every record cited and vendor-documented, a
 * public endpoint on the legacy backend's own host and credential slot, and a declaration that is never measured. It is
 * validated, not resolved: no generated output carries it, so the legacy backend's generated bytes stay what they were.
 */
function validateSearchBackendCandidate(data, where) {
  const candidate = data.candidate;
  const at = `${where} candidate`;
  refuse(data.support === 'supported' && typeof data.request.endpoint === 'string', `PROVIDER_CONFIGURATION/search-candidate: ${at} (only a supported backend declares a candidate)`);
  const cited = new Set();
  const documented = (key, field) => {
    refuse(Object.hasOwn(candidate.evidence, key), `PROVIDER_CONFIGURATION/evidence-unknown: ${at} ${field} cites ${key}`);
    const record = evidenceRecord(candidate.evidence[key], `${at} evidence ${key}`);
    refuse(record.kind === 'vendor-documentation' && isCalendarDay(candidate.evidence[key].readOn ?? ''),
      `PROVIDER_CONFIGURATION/search-backend-unverified: ${at} ${field} (a candidate fact names the vendor page and the day it was read)`);
    cited.add(key);
  };
  documented(candidate.search.evidence, 'search.evidence');
  documented(candidate.fetch.evidence, 'fetch.evidence');
  documented(candidate.price.evidence, 'price.evidence');
  const legacyHost = new URL(data.request.endpoint).hostname;
  for (const endpoint of [candidate.search.endpoint, candidate.fetch.endpoint]) {
    const url = new URL(endpoint);
    refuse(url.href === endpoint && url.hostname === legacyHost && endpoint !== data.request.endpoint,
      `PROVIDER_CONFIGURATION/search-candidate-endpoint: ${at} (${endpoint} is a distinct endpoint written as sent on the backend's own host ${legacyHost})`);
  }
  refuse(candidate.search.endpoint !== candidate.fetch.endpoint, `PROVIDER_CONFIGURATION/search-candidate-endpoint: ${at} (search and fetch are distinct endpoints)`);
  const uncited = Object.keys(candidate.evidence).filter((key) => !cited.has(key));
  refuse(uncited.length === 0, `PROVIDER_CONFIGURATION/evidence-uncited: ${at} ${uncited.join(', ')}`);
}

/**
 * Validate every search backend document and resolve it, against the slots and Credential References the provider documents
 * already took. A backend's id is `search-<service>`, its file name and its credential slot; a supported backend names a
 * documented endpoint, method and protocol, a `not-supported` one (尚未支持) names none and cites the reading that found none.
 */
function resolveSearchBackends({ schema, documents }, slots, references) {
  const services = new Set();
  return documents.map(({ file, data }) => {
    const where = `${SEARCH_BACKENDS_DIRECTORY}/${file}`;
    try {
      validatePolicyDocument(data, schema);
    } catch (error) {
      throw new ProviderConfigurationError(`PROVIDER_CONFIGURATION/search-backend-schema: ${where}: ${error instanceof Error ? error.message : String(error)}`);
    }
    refuse(file === `${data.backendId}.json` && data.backendId === `search-${data.service}`,
      `PROVIDER_CONFIGURATION/search-backend-id: ${where} declares ${data.backendId} for service ${data.service} (the id is search-<service> and the file name)`);
    refuse(!services.has(data.service), `PROVIDER_CONFIGURATION/search-backend-duplicate: ${where} ${data.service}`);
    services.add(data.service);
    const evidence = {};
    for (const [key, record] of Object.entries(data.evidence)) {
      evidence[key] = evidenceRecord(record, `${where} evidence ${key}`);
      if (record.readOn !== undefined) refuse(isCalendarDay(record.readOn), `PROVIDER_CONFIGURATION/evidence-day: ${where} evidence ${key} (${record.readOn} is not a calendar day)`);
    }
    const cited = new Set();
    const cite = (key, at) => {
      refuse(Object.hasOwn(evidence, key), `PROVIDER_CONFIGURATION/evidence-unknown: ${where} ${at} cites ${key}`);
      cited.add(key);
      return evidence[key];
    };
    const documented = (key, at) => refuse(cite(key, at).kind === 'vendor-documentation', `PROVIDER_CONFIGURATION/search-backend-unverified: ${where} ${at} (a search backend fact names the vendor page that states it)`);
    const credential = data.credential;
    refuse(credential.slot === data.backendId, `PROVIDER_CONFIGURATION/search-backend-slot: ${where} (the slot is the backend id)`);
    refuse(!slots.has(credential.slot), `PROVIDER_CONFIGURATION/slot-duplicate: ${where} ${credential.slot}`);
    slots.add(credential.slot);
    refuse(!references.has(credential.developmentCredentialReference), `PROVIDER_CONFIGURATION/reference-duplicate: ${where}`);
    references.add(credential.developmentCredentialReference);
    documented(data.supportEvidence, 'supportEvidence');
    documented(credential.evidence, 'credential.evidence');
    const priceEvidence = cite(data.price.evidence, 'price.evidence');
    // #883 review ruling: keep the historical price input if its source was lost, with an explicit consumer caveat.
    refuse(priceEvidence.kind === 'vendor-documentation' || typeof data.evidence[data.price.evidence].note === 'string',
      `PROVIDER_CONFIGURATION/search-backend-unverified: ${where} price.evidence (an unverified price needs its source limitation)`);
    documented(data.reachability.evidence, 'reachability.evidence');
    const request = data.request;
    const declared = [request.endpoint, request.method, request.protocol];
    if (data.support === 'supported') {
      refuse(declared.every((value) => value !== null), `PROVIDER_CONFIGURATION/search-backend-request: ${where} (a supported backend names its endpoint, method and protocol)`);
      documented(request.evidence, 'request.evidence');
    } else {
      refuse(declared.every((value) => value === null), `PROVIDER_CONFIGURATION/search-backend-request: ${where} (a not-supported backend names no endpoint, method or protocol)`);
      cite(request.evidence, 'request.evidence');
    }
    refuse((request.protocol === 'anthropic-messages-web-search') === (typeof credential.anthropicVersion === 'string'),
      `PROVIDER_CONFIGURATION/anthropic-version: ${where} (an anthropic-messages-web-search request and only it carries anthropicVersion)`);
    if (typeof credential.anthropicVersion === 'string') {
      refuse(isCalendarDay(credential.anthropicVersion), `PROVIDER_CONFIGURATION/anthropic-version: ${where} (${credential.anthropicVersion} is not a calendar day)`);
      refuse(credential.headerForm === 'x-api-key', `PROVIDER_CONFIGURATION/header-form: ${where} (anthropic-messages-web-search is spoken with x-api-key)`);
    }
    const endpoints = [request.endpoint, data.anonymousRequest?.endpoint].filter((endpoint) => typeof endpoint === 'string');
    for (const endpoint of endpoints) {
      const url = new URL(endpoint);
      refuse(!LOCAL_HOST.test(url.hostname) && !IPV4_HOST.test(url.hostname) && url.hostname.includes('.'),
        `PROVIDER_CONFIGURATION/endpoint-host: ${where} (${url.hostname} is a local, internal, reserved or literal address)`);
      refuse(url.href === endpoint, `PROVIDER_CONFIGURATION/endpoint-path: ${where} (${endpoint} is requested as ${url.href}; write the endpoint as it is sent, with no . or .. segment)`);
    }
    if (data.anonymousRequest !== undefined) documented(data.anonymousRequest.evidence, 'anonymousRequest.evidence');
    const uncited = Object.keys(evidence).filter((key) => !cited.has(key));
    refuse(uncited.length === 0, `PROVIDER_CONFIGURATION/evidence-uncited: ${where} ${uncited.join(', ')}`);
    if (data.candidate !== undefined) validateSearchBackendCandidate(data, where);
    return {
      backendId: data.backendId,
      service: data.service,
      displayName: data.displayName,
      support: data.support,
      request: { endpoint: request.endpoint, method: request.method, protocol: request.protocol },
      anonymousRequest: data.anonymousRequest === undefined ? null : { endpoint: data.anonymousRequest.endpoint, protocol: data.anonymousRequest.protocol, tool: data.anonymousRequest.tool },
      credential: {
        slot: credential.slot,
        developmentCredentialReference: credential.developmentCredentialReference,
        headerForm: credential.headerForm,
        anthropicVersion: credential.anthropicVersion,
        keyRequired: credential.keyRequired,
      },
      price: { amount: data.price.amount, currency: data.price.currency, per: data.price.per, basis: data.price.basis,
        sourceVerified: priceEvidence.kind === 'vendor-documentation', sourceNote: data.evidence[data.price.evidence].note ?? null },
      reachability: data.reachability.note,
      readings: Object.entries(data.evidence)
        .filter(([, entry]) => entry.kind !== 'unverified')
        .map(([key, entry]) => ({ key, record: evidence[key], note: entry.note ?? null })),
      openQuestions: [...data.openQuestions],
      notes: [...(data.notes ?? [])],
    };
  });
}

/**
 * The recorded evidence as rows: every live test item by id with the one row (route and model) it was sent to and
 * its day, every frozen request baseline by what pins it with the rows it pins. A duplicate id or baseline refuses.
 */
function resolveRecordedEvidence({ schema, data }) {
  try {
    validatePolicyDocument(data, schema);
  } catch (error) {
    throw new ProviderConfigurationError(`PROVIDER_CONFIGURATION/recorded-evidence-schema: ${RECORDED_EVIDENCE_FILE}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const items = new Map();
  for (const item of data.liveTestItems) {
    refuse(!items.has(item.itemId), `PROVIDER_CONFIGURATION/recorded-evidence-duplicate: ${RECORDED_EVIDENCE_FILE} item ${item.itemId}`);
    refuse(isCalendarDay(item.observedOn), `PROVIDER_CONFIGURATION/evidence-day: ${RECORDED_EVIDENCE_FILE} item ${item.itemId} (${item.observedOn} is not a calendar day)`);
    items.set(item.itemId, { route: item.route, model: item.model, observedOn: item.observedOn, issue: item.issue, withdrawn: item.withdrawn ?? null });
  }
  const baselines = new Map();
  for (const baseline of data.frozenRequestBaselines) {
    refuse(!baselines.has(baseline.since), `PROVIDER_CONFIGURATION/recorded-evidence-duplicate: ${RECORDED_EVIDENCE_FILE} baseline ${baseline.since}`);
    baselines.set(baseline.since, { route: baseline.route, models: [...baseline.models], issue: baseline.issue });
  }
  return { items, baselines };
}

const rowText = (row) => `${row.route}/${row.model}`;

function evidenceRecord(record, where) {
  const keys = Object.keys(record).filter((key) => key !== 'note').sort().join(',');
  switch (record.kind) {
    case 'vendor-documentation':
      refuse(keys === 'kind,readOn,source', `PROVIDER_CONFIGURATION/evidence-fields: ${where} (vendor-documentation carries source and readOn)`);
      return { kind: record.kind, source: record.source, readOn: record.readOn };
    case 'live-test-item':
      refuse(keys === 'itemIds,kind,observedOn', `PROVIDER_CONFIGURATION/evidence-fields: ${where} (live-test-item carries itemIds and observedOn)`);
      return { kind: record.kind, itemIds: [...record.itemIds], observedOn: record.observedOn };
    case 'frozen-request-baseline':
      refuse(keys === 'kind,since', `PROVIDER_CONFIGURATION/evidence-fields: ${where} (frozen-request-baseline carries since)`);
      return { kind: record.kind, since: record.since };
    default:
      refuse(keys === 'kind', `PROVIDER_CONFIGURATION/evidence-fields: ${where} (unverified carries nothing)`);
      return { kind: 'unverified' };
  }
}

/**
 * Validate every document and resolve it into the generated model: routes in document order, models
 * in route order, every capability present with its evidence, every evidence key resolved. Throws a
 * `ProviderConfigurationError` naming the first rule a document breaks.
 */
export function resolveProviderConfiguration({ schema, documents, recordedEvidence, searchBackends, runtimeBindings }) {
  const recorded = resolveRecordedEvidence(recordedEvidence);
  const routeIds = new Set();
  const declaredRows = new Set();
  const slots = new Set();
  const references = new Set();
  const providers = [];
  for (const { file, data } of documents) {
    try {
      validatePolicyDocument(data, schema);
    } catch (error) {
      throw new ProviderConfigurationError(`PROVIDER_CONFIGURATION/schema: ${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
    refuse(file === `${data.providerId}.json`, `PROVIDER_CONFIGURATION/file-name: ${file} declares ${data.providerId}`);
    const ownRoutes = new Set(data.routes.map((route) => route.routeId));
    const cited = new Set();
    const evidence = {};
    // The rows (route and model) each ledger-backed record was observed on; a page's record has none.
    const recordedRows = new Map();
    for (const [key, record] of Object.entries(data.evidence)) {
      const where = `${file} evidence ${key}`;
      evidence[key] = evidenceRecord(record, where);
      for (const day of [record.readOn, record.observedOn]) {
        if (day !== undefined) refuse(isCalendarDay(day), `PROVIDER_CONFIGURATION/evidence-day: ${where} (${day} is not a calendar day)`);
      }
      if (record.kind === 'live-test-item') {
        const rows = record.itemIds.map((id) => recorded.items.get(id));
        refuse(rows.every((row) => row !== undefined && ownRoutes.has(row.route)),
          `PROVIDER_CONFIGURATION/live-item-unrecorded: ${where} (an item the Provider Test Ledger does not hold for ${data.providerId})`);
        refuse(rows.every((row) => row.observedOn === record.observedOn),
          `PROVIDER_CONFIGURATION/live-item-day: ${where} (the ledger recorded ${record.itemIds.map((id, index) => `${id} on ${rows[index].observedOn}`).join(', ')}, not ${record.observedOn})`);
        recordedRows.set(key, rows.map((row) => ({ route: row.route, model: row.model })));
      }
      if (record.kind === 'frozen-request-baseline') {
        const baseline = recorded.baselines.get(record.since);
        refuse(baseline !== undefined && ownRoutes.has(baseline.route),
          `PROVIDER_CONFIGURATION/baseline-unrecorded: ${where} (no frozen request baseline of ${data.providerId} is ${record.since})`);
        recordedRows.set(key, baseline.models.map((model) => ({ route: baseline.route, model })));
      }
    }
    /**
     * A ledger-backed record is cited only from the row it was observed on: a route cites it for its route-wide facts
     * only when every item was sent on that route, a model only when every item was sent to that model on that route.
     * A page's record has no row and is cited from anywhere in the document.
     */
    const assertRow = (key, where, scope) => {
      const rows = recordedRows.get(key);
      if (rows === undefined || scope === undefined) return;
      refuse(rows.every((row) => row.route === scope.route && (scope.model === undefined || row.model === scope.model)),
        `PROVIDER_CONFIGURATION/evidence-row: ${file} ${where} cites ${key}, which the Provider Test Ledger recorded for ${[...new Set(rows.map(rowText))].join(', ')} and not for ${scope.model === undefined ? scope.route : rowText(scope)}`);
    };
    /** Cite an evidence key from a place, under `assertRow`'s rule. The credential is the provider's, so it cites from any of its routes. */
    const cite = (key, where, scope) => {
      refuse(Object.hasOwn(evidence, key), `PROVIDER_CONFIGURATION/evidence-unknown: ${file} ${where} cites ${key}`);
      cited.add(key);
      assertRow(key, where, scope);
      return evidence[key];
    };

    const credential = data.credential;
    refuse(!slots.has(credential.slot), `PROVIDER_CONFIGURATION/slot-duplicate: ${file} ${credential.slot}`);
    slots.add(credential.slot);
    if (credential.developmentCredentialReference !== null) {
      refuse(!references.has(credential.developmentCredentialReference), `PROVIDER_CONFIGURATION/reference-duplicate: ${file}`);
      references.add(credential.developmentCredentialReference);
    }
    refuse((credential.headerForm === 'x-api-key') === (typeof credential.anthropicVersion === 'string'),
      `PROVIDER_CONFIGURATION/anthropic-version: ${file} (the x-api-key form and only it carries anthropicVersion)`);
    if (typeof credential.anthropicVersion === 'string') {
      refuse(isCalendarDay(credential.anthropicVersion), `PROVIDER_CONFIGURATION/anthropic-version: ${file} (${credential.anthropicVersion} is not a calendar day)`);
    }
    const headerEvidence = cite(credential.headerEvidence, 'credential.headerEvidence');
    refuse(headerEvidence.kind !== 'unverified', `PROVIDER_CONFIGURATION/header-unverified: ${file} (a header form states where it came from)`);

    const routes = [];
    data.routes.forEach((route, routeIndex) => {
      const where = `${file} route ${route.routeId}`;
      refuse(routeIndex === 0 ? route.routeId === data.providerId : route.routeId.startsWith(`${data.providerId}-`),
        `PROVIDER_CONFIGURATION/route-id: ${where} (the first route is the provider id, the others extend it)`);
      refuse(!RESERVED_ROUTE_IDS.has(route.routeId) && !routeIds.has(route.routeId), `PROVIDER_CONFIGURATION/route-duplicate: ${where}`);
      routeIds.add(route.routeId);
      const shape = SHAPE_RULES[route.requestShape];
      if (route.reasoning !== undefined) {
        refuse(route.reasoning.control === route.requestShape ||
          route.requestShape === 'openai-chat-completions' && route.reasoning.control === 'deepseek-thinking',
        `PROVIDER_CONFIGURATION/reasoning-family: ${where}`);
        refuse(isCalendarDay(route.reasoning.readOn), `PROVIDER_CONFIGURATION/reasoning-day: ${where}`);
      }
      refuse(shape.headerForms.includes(credential.headerForm),
        `PROVIDER_CONFIGURATION/header-form: ${where} (${route.requestShape} is not spoken with ${credential.headerForm})`);
      refuse(!shape.requiresOutputCap || route.maxOutputTokens !== null,
        `PROVIDER_CONFIGURATION/output-cap: ${where} (${route.requestShape} requires a per-turn output cap)`);
      const routeScope = { route: route.routeId };
      const routeShapeEvidence = cite(route.requestShapeEvidence, `${route.routeId}.requestShapeEvidence`, routeScope);
      refuse(routeShapeEvidence.kind !== 'unverified', `PROVIDER_CONFIGURATION/shape-unverified: ${where}`);
      const url = new URL(route.endpoint);
      refuse(!LOCAL_HOST.test(url.hostname) && !IPV4_HOST.test(url.hostname) && url.hostname.includes('.'),
        `PROVIDER_CONFIGURATION/endpoint-host: ${where} (${url.hostname} is a local, internal, reserved or literal address)`);
      // The literal is the URL a request is sent to: a `.` or `..` segment, or anything else the URL parser rewrites, is not.
      refuse(url.href === route.endpoint,
        `PROVIDER_CONFIGURATION/endpoint-path: ${where} (${route.endpoint} is requested as ${url.href}; write the endpoint as it is sent, with no . or .. segment)`);
      const limitEvidence = cite(route.limitPolicyEvidence, `${route.routeId}.limitPolicyEvidence`, routeScope);
      const attributionEvidence = cite(route.dshAttributionEvidence, `${route.routeId}.dshAttributionEvidence`, routeScope);
      const sessionEvidence = cite(route.sessionHeaderEvidence, `${route.routeId}.sessionHeaderEvidence`, routeScope);
      refuse(!route.dshAttribution || (DEEPSEEK_ONLY_PROVIDERS.has(data.providerId) && attributionEvidence.kind !== 'unverified'),
        `PROVIDER_CONFIGURATION/dsh-attribution: ${where} (only the production route sends the DSH attribution headers, on its baseline)`);
      refuse(!route.sessionHeader || (SESSION_HEADER_PROVIDERS.has(data.providerId) && sessionEvidence.kind === 'vendor-documentation'),
        `PROVIDER_CONFIGURATION/session-header: ${where} (the OpenCode session header is sent only on an OpenCode Go route, whose page documents it)`);
      const modelIds = new Set();
      const models = route.models.map((model) => {
        const modelWhere = `${where} model ${model.modelId}`;
        refuse(!modelIds.has(model.modelId), `PROVIDER_CONFIGURATION/model-duplicate: ${modelWhere}`);
        modelIds.add(model.modelId);
        declaredRows.add(rowText({ route: route.routeId, model: model.modelId }));
        const modelScope = { route: route.routeId, model: model.modelId };
        const declared = { ...(route.routeCapabilities ?? {}), ...(model.capabilities ?? {}) };
        const capabilities = {};
        const capabilityEvidence = {};
        for (const capability of CAPABILITIES) {
          const entry = declared[capability];
          // Optional additive capability: existing profile bytes stay unchanged (Issue #833).
          if (capability === 'streaming' && entry === undefined) continue;
          if (capability === 'requestShape') {
            refuse(entry === undefined || entry.value === route.requestShape,
              `PROVIDER_CONFIGURATION/request-shape: ${modelWhere} (a model speaks its route's shape)`);
            capabilities.requestShape = route.requestShape;
            // A model that inherits the route's shape evidence inherits it under the row rule: a baseline or an item that
            // never pinned this model does not read as its evidence (the model then cites a page of its own).
            if (entry === undefined) assertRow(route.requestShapeEvidence, `${modelWhere}.requestShape`, modelScope);
            capabilityEvidence.requestShape = entry === undefined ? routeShapeEvidence : cite(entry.evidence, `${modelWhere}.requestShape`, modelScope);
            refuse(capabilityEvidence.requestShape.kind !== 'unverified', `PROVIDER_CONFIGURATION/shape-unverified: ${modelWhere}`);
            continue;
          }
          if (entry === undefined) {
            capabilities[capability] = ABSENT[capability];
            capabilityEvidence[capability] = { kind: 'unverified' };
            continue;
          }
          refuse(CAPABILITY_VALUES[capability].includes(entry.value), `PROVIDER_CONFIGURATION/capability-value: ${modelWhere} ${capability}=${entry.value}`);
          const record = cite(entry.evidence, `${modelWhere}.${capability}`, modelScope);
          // The table's one rule (Issue #310): an unverified capability is declared absent.
          refuse(entry.value === ABSENT[capability] || record.kind !== 'unverified',
            `PROVIDER_CONFIGURATION/capability-unverified: ${modelWhere} ${capability}=${entry.value}`);
          // And its converse: an absent value is absent because nobody established it — except a search
          // tool, whose absence a vendor page can affirm, which is stronger than nobody having looked (ADR 0080 §3).
          refuse(entry.value !== ABSENT[capability] || capability === 'webSearchTool' || record.kind === 'unverified',
            `PROVIDER_CONFIGURATION/absent-with-evidence: ${modelWhere} ${capability}=${entry.value} (an absent capability is unverified; leave it undeclared)`);
          capabilities[capability] = entry.value;
          capabilityEvidence[capability] = record;
        }
        refuse(capabilities.reasoningControl !== 'deepseek-thinking' || DEEPSEEK_ONLY_PROVIDERS.has(data.providerId),
          `PROVIDER_CONFIGURATION/deepseek-thinking: ${modelWhere} (DeepSeek's thinking parameters are sent to DeepSeek official alone)`);
        refuse(capabilities.streaming === undefined || capabilities.streaming === 'none' || capabilities.streaming === shape.streaming,
          `PROVIDER_CONFIGURATION/shape-capability: ${modelWhere} (${route.requestShape} streams as ${shape.streaming})`);
        refuse(capabilities.answerChannel === 'none' || capabilities.answerChannel === shape.answerChannel,
          `PROVIDER_CONFIGURATION/answer-channel: ${modelWhere} (${route.requestShape} answers on ${shape.answerChannel})`);
        refuse(capabilities.reasoningChannel === 'none' || capabilities.reasoningChannel === shape.reasoningChannel,
          `PROVIDER_CONFIGURATION/reasoning-channel: ${modelWhere} (${route.requestShape} reasons on ${shape.reasoningChannel})`);
        for (const capability of ['structuredOutput', 'reasoningControl', 'toolCalling']) {
          refuse(shape[capability].includes(capabilities[capability]),
            `PROVIDER_CONFIGURATION/shape-capability: ${modelWhere} (${route.requestShape} implements no ${capability}=${capabilities[capability]})`);
        }
        const contextEvidence = cite(model.context.evidence, `${modelWhere}.context`, modelScope);
        refuse(model.context.tokens === null || contextEvidence.kind === 'vendor-documentation',
          `PROVIDER_CONFIGURATION/context-evidence: ${modelWhere} (a context size names the vendor page that states it)`);
        if (model.reasoning !== undefined) {
          refuse(model.reasoning.control === route.requestShape || model.reasoning.control === route.reasoning?.control ||
            route.requestShape === 'google-generate-content' && model.reasoning.control === 'google-thinking-budget',
          `PROVIDER_CONFIGURATION/model-reasoning-family: ${modelWhere}`);
          refuse(isCalendarDay(model.reasoning.readOn), `PROVIDER_CONFIGURATION/model-reasoning-day: ${modelWhere}`);
        }
        refuse(model.pre114ReasoningEffort === undefined || capabilities.reasoningControl === 'deepseek-thinking', `PROVIDER_CONFIGURATION/pre114-reasoning: ${modelWhere}`);
        return {
          key: `${route.routeId}/${model.modelId}`,
          route: route.routeId,
          model: model.modelId,
          displayName: model.displayName,
          capabilities,
          ...(model.reasoning === undefined ? {} : { reasoning: model.reasoning }),
          ...(model.pre114ReasoningEffort === undefined ? {} : { pre114ReasoningEffort: model.pre114ReasoningEffort }),
          evidence: capabilityEvidence,
          context: { tokens: model.context.tokens, evidence: contextEvidence },
          note: model.note ?? null,
        };
      });
      routes.push({
        profile: {
          route: route.routeId,
          endpoint: route.endpoint,
          credentialSlot: credential.slot,
          credentialHeader: credential.headerForm,
          anthropicVersion: credential.anthropicVersion,
          limitPolicy: route.limitPolicy,
          dshAttribution: route.dshAttribution,
          sessionHeader: route.sessionHeader,
          maxOutputTokens: route.maxOutputTokens,
          ...(route.statelessReasoning === undefined ? {} : { statelessReasoning: route.statelessReasoning }),
          ...(route.reasoning === undefined ? {} : { reasoning: route.reasoning }),
          credentialHeaderEvidence: headerEvidence,
          displayName: route.displayName,
        },
        requestShape: route.requestShape,
        nativeWeb: resolveNativeWeb(route, models, where, cite),
        routeEvidence: { limitPolicy: limitEvidence, dshAttribution: attributionEvidence, sessionHeader: sessionEvidence },
        dispositions: {
          family: route.requestShape,
          supported: Object.fromEntries(MODEL_ASPECTS.map((aspect) => [aspect, FAMILY_DISPOSITIONS[route.requestShape][aspect] === 'supported'
            ? models.filter((model) => declaresAspect(model, route.requestShape, aspect)).map((model) => model.model) : []])),
        },
        note: route.note ?? null,
        models,
      });
    });
    const uncited = Object.keys(evidence).filter((key) => !cited.has(key));
    refuse(uncited.length === 0, `PROVIDER_CONFIGURATION/evidence-uncited: ${file} ${uncited.join(', ')}`);
    providers.push({
      providerId: data.providerId,
      displayName: data.displayName,
      credential: {
        slot: credential.slot,
        developmentCredentialReference: credential.developmentCredentialReference,
        headerForm: credential.headerForm,
        anthropicVersion: credential.anthropicVersion,
        headerEvidence,
      },
      routes,
      readings: Object.entries(data.evidence)
        .filter(([, entry]) => entry.kind !== 'unverified')
        .map(([key, entry]) => ({ key, record: evidence[key], note: entry.note ?? null })),
      openQuestions: [...data.openQuestions],
      notes: [...(data.notes ?? [])],
      recommendedModels: data.recommendedModels ?? null,
    });
  }
  refuse(providers.length > 0, 'PROVIDER_CONFIGURATION/no-documents');
  // After every provider has taken its slot and reference, so a backend that reused one is the backend's refusal.
  const resolvedSearchBackends = searchBackends === undefined ? [] : resolveSearchBackends(searchBackends, slots, references);
  // Every recorded row is a declared row, except a live item marked withdrawn: the record names what the documents
  // declare, never a model nobody configures, and keeps a withdrawn row's items only because the ledger keeps them.
  const recordedRows = [
    ...[...recorded.items.values()].filter((item) => item.withdrawn === null).map((item) => ({ route: item.route, model: item.model })),
    ...[...recorded.baselines.values()].flatMap((baseline) => baseline.models.map((model) => ({ route: baseline.route, model }))),
  ];
  const unknownRows = recordedRows.map(rowText).filter((row) => !declaredRows.has(row));
  refuse(unknownRows.length === 0, `PROVIDER_CONFIGURATION/recorded-evidence-row-unknown: ${RECORDED_EVIDENCE_FILE} names ${[...new Set(unknownRows)].join(', ')}, which no document declares (an item whose row left the documents is marked withdrawn)`);
  // And the converse: the marker says the row left the documents, so a row a document still declares carries none.
  const withdrawnDeclared = [...recorded.items].filter(([, item]) => item.withdrawn !== null && declaredRows.has(rowText(item))).map(([itemId]) => itemId);
  refuse(withdrawnDeclared.length === 0, `PROVIDER_CONFIGURATION/recorded-evidence-withdrawn-declared: ${RECORDED_EVIDENCE_FILE} marks ${withdrawnDeclared.join(', ')} withdrawn, but a document still declares its row`);
  const runtimeModelTable = resolveRuntimeBindings(runtimeBindings, providers);
  refuseUnservedRecommendations(providers, runtimeModelTable);
  return {
    providers,
    runtimeModelTable,
    searchBackends: resolvedSearchBackends,
    recordedEvidence: {
      liveTestItems: [...recorded.items].map(([itemId, item]) => ({ itemId, ...item })),
      frozenRequestBaselines: [...recorded.baselines].map(([since, baseline]) => ({ since, ...baseline })),
    },
  };
}

/**
 * The models a channel declares on a further route only (Issue #1582), by that route: a model id the channel's first route
 * does not list. Such a model is sent on its own route when the runtime table serves that route, and is otherwise refused.
 */
function alternateRouteModels(providers) {
  return Object.fromEntries(providers.flatMap((provider) => {
    const primary = new Set(provider.routes[0].models.map((model) => model.model));
    return provider.routes.slice(1).map((route) => [route.profile.route, route.models.map((model) => model.model).filter((model) => !primary.has(model))]);
  }));
}

/** A recommended model is one the document lists, on a route the runtime table serves (Issue #1620): never one #1582 refuses. */
function refuseUnservedRecommendations(providers, runtimeModelTable) {
  const alternate = alternateRouteModels(providers);
  // A model on two further routes of one channel has no one route to be sent on (#1582).
  for (const provider of providers) {
    const further = provider.routes.slice(1).flatMap((route) => alternate[route.profile.route]);
    const twice = further.filter((model, index) => further.indexOf(model) !== index);
    refuse(twice.length === 0, `PROVIDER_CONFIGURATION/alternate-route-ambiguous: ${provider.providerId}.json declares ${[...new Set(twice)].join(', ')} on two further routes and not on its first`);
  }
  for (const provider of providers) {
    if (provider.recommendedModels === null) continue;
    for (const [tier, role] of [['pro', 'main'], ['flash', 'fast']]) {
      const rows = runtimeModelTable.policyBaseline[role];
      for (const model of provider.recommendedModels[tier]) {
        const own = provider.routes.find((route) => route.models.some((entry) => entry.model === model));
        const served = own !== undefined && (rows.some((row) => row.model === model && provider.routes.some((route) => route.profile.route === row.route)) ||
          (own === provider.routes[0] ? rows.some((row) => row.route === provider.providerId)
            : !(alternate[own.profile.route] ?? []).includes(model) || rows.some((row) => row.route === own.profile.route)));
        refuse(served, `PROVIDER_CONFIGURATION/recommended-unserved: ${provider.providerId}.json recommends ${model} for ${tier}, which it does not list on a route the runtime table serves`);
      }
    }
  }
}

/** Resolve only reviewed, readable rows; no endpoint or credential slot is independently configurable here. */
function resolveRuntimeBindings(input, providers) {
  validatePolicyDocument(input.data, input.schema);
  // `policyBaseline` mirrors the selected policy's declared bindings, so its rows need a declared model only (#1221).
  const resolveBinding = ({ route, model }, readableRequired = true) => {
    const declared = providers.flatMap((provider) => provider.routes).find((entry) => entry.profile.route === route);
    const profile = declared?.models.find((entry) => entry.model === model);
    refuse(profile !== undefined && (!readableRequired || profile.capabilities.answerChannel !== 'none'), `PROVIDER_CONFIGURATION/runtime-binding-unreadable: ${route}/${model}`);
    return { route, endpoint: declared.profile.endpoint, model, credentialSlot: declared.profile.credentialSlot };
  };
  const resolveRoles = (roles, readableRequired = true) => Object.fromEntries(Object.entries(roles).map(([role, bindings]) => [role, bindings.map((binding) => resolveBinding(binding, readableRequired))]));
  const recordingProviders = Object.fromEntries(Object.entries(input.data.recordingProviders).map(([id, tiers]) => {
    const provider = providers.find((entry) => entry.providerId === id);
    refuse(provider?.credential.developmentCredentialReference != null, `PROVIDER_CONFIGURATION/recording-credential: ${id}`);
    return [id, Object.fromEntries(Object.entries(tiers).map(([tier, binding]) => {
      const route = provider.routes.find((route) => route.profile.route === binding.route);
      refuse(route !== undefined, `PROVIDER_CONFIGURATION/recording-route: ${id}/${tier}`);
      const { reasoningEffort } = binding;
      const reasoning = route.models.find(model => model.model === binding.model)?.reasoning;
      refuse(reasoningEffort === undefined || reasoning?.efforts.includes(reasoningEffort) === true,
        `PROVIDER_CONFIGURATION/recording-effort: ${id}/${tier}`);
      return [tier, { ...resolveBinding(binding, false), ...(reasoningEffort === undefined ? {} : { reasoningEffort }) }];
    }))];
  }));
  const result = {
    developerLive: resolveBinding(input.data.developerLive),
    recordingProviders,
    legacyDeepSeek: resolveBinding(input.data.legacyDeepSeek),
    policyBaseline: resolveRoles(input.data.policyBaseline, false),
    ordinaryProduction: resolveRoles(input.data.ordinaryProduction),
  };
  // The configuration may change bindings within the selected policy's protocol families, never add a protocol.
  const shapes = (bindings) => new Set(bindings.map((binding) => providers.flatMap((provider) => provider.routes)
    .find((route) => route.profile.route === binding.route).requestShape));
  for (const role of ['main', 'fast']) {
    const admitted = shapes(result.policyBaseline[role]);
    refuse([...shapes(result.ordinaryProduction[role])].every((shape) => admitted.has(shape)), 'PROVIDER_CONFIGURATION/runtime-binding-protocol');
  }
  return result;
}

/** A developer host, not CI: the ledger is human-attended by construction (ADR 0065, ADR 0067). */
function continuousIntegrationPresent(env) {
  return env.CI !== undefined || env.GITHUB_ACTIONS !== undefined || env.AI7_E2E_JOURNEY !== undefined;
}

const isTransmission = (line) => (line.kind === undefined || line.kind === 'model-call') && line.outcome === 'transmitted' && line.stale !== true;

/**
 * The effective transmissions of several ledgers as one list (Issue #1033). Every ledger numbers its own items and
 * invalidates its own captures, so each is read alone first: a failed call or an invalidation in one says nothing about a
 * call of the same id in another. A line two ledgers hold word for word is one send; two different sends under one id
 * cannot share one record and are refused.
 */
function effectiveTransmissions(ledgers, captureRetired) {
  const merged = new Map();
  const conflicts = new Set();
  for (const lines of ledgers) {
    const own = new Map();
    for (const line of lines) {
      if (isTransmission(line) && !captureRetired(lines, line.itemId)) own.set(line.itemId, [...(own.get(line.itemId) ?? []), line]);
    }
    for (const [itemId, sends] of own) {
      const held = merged.get(itemId);
      if (held === undefined) merged.set(itemId, sends);
      else if (!isDeepStrictEqual(held, sends)) conflicts.add(itemId);
    }
  }
  refuse(conflicts.size === 0, `PROVIDER_CONFIGURATION/ledger-conflict: ${[...conflicts].join(', ')} (two ledgers transmitted different calls under one item id)`);
  return [...merged.values()].flat();
}

/**
 * Compare the recorded live test items with the Provider Test Ledger's lines, on a developer host only: the record
 * names exactly the ledger's transmitted, non-stale model-call lines, each under the model, on the route where the line
 * carries one, and on the UTC day the ledger recorded. Returns every difference as one sentence; an empty list is
 * agreement. Reads no response, no cache entry and no clock, and refuses to run where CI is present, because CI has no
 * ledger and must never need one.
 */
export function compareRecordedEvidenceWithLedger(recordedEvidence, lines, env = process.env) {
  refuse(!continuousIntegrationPresent(env), 'PROVIDER_CONFIGURATION/ledger-on-ci (the Provider Test Ledger is compared on a developer host only)');
  const recorded = resolveRecordedEvidence(recordedEvidence);
  const transmitted = new Map();
  for (const line of lines) {
    if (!isTransmission(line)) continue;
    const held = transmitted.get(line.itemId) ?? [];
    held.push(line);
    transmitted.set(line.itemId, held);
  }
  const differences = [];
  for (const [itemId, item] of recorded.items) {
    const held = transmitted.get(itemId);
    if (held === undefined) {
      differences.push(`${itemId} is recorded but the ledger holds no transmitted line for it`);
      continue;
    }
    for (const line of held) {
      if (line.model !== item.model) differences.push(`${itemId} is recorded for ${item.model} but the ledger transmitted it to ${line.model}`);
      if (line.route !== undefined && line.route !== item.route) differences.push(`${itemId} is recorded on ${item.route} but the ledger transmitted it on ${line.route}`);
      const recordedAt = new Date(typeof line.recordedAt === 'string' ? line.recordedAt : NaN);
      const day = Number.isNaN(recordedAt.getTime()) ? 'no day' : recordedAt.toISOString().slice(0, 10);
      if (day !== item.observedOn) differences.push(`${itemId} is recorded as observed on ${item.observedOn} but the ledger recorded it on ${day}`);
    }
  }
  for (const itemId of transmitted.keys()) {
    if (!recorded.items.has(itemId)) differences.push(`${itemId} was transmitted but is not recorded`);
  }
  return differences;
}

const HEADER = (source) => [
  `// Generated by tools/generate-provider-configuration.mjs from config/providers/*.json (ADR 0073 §2). Do not edit:`,
  `// edit the provider documents and run \`node tools/generate-provider-configuration.mjs\`; \`check\` fails when`,
  `// this file is not what the documents generate. ${source}`,
];

/** A JavaScript literal in the repository's style: strings single-quoted, everything else as JSON writes it. */
function literal(value) {
  if (typeof value !== 'string') return JSON.stringify(value);
  const body = JSON.stringify(value).slice(1, -1).replaceAll('\\"', '"').replaceAll("'", "\\'");
  return `'${body}'`;
}

/**
 * One value as source text. An object `named` maps (by its JSON) is written as that constant's name,
 * which is how one evidence record cited by many capabilities is written once.
 */
function renderValue(value, indent, named = new Map()) {
  if (value === null || typeof value !== 'object') return literal(value);
  const name = Array.isArray(value) ? undefined : named.get(JSON.stringify(value));
  if (name !== undefined) return name;
  const scalar = (item) => item === null || typeof item !== 'object' || named.has(JSON.stringify(item)) ||
    (Array.isArray(item) && item.every((x) => x === null || typeof x !== 'object'));
  const pad = '  '.repeat(indent + 1);
  const close = '  '.repeat(indent);
  if (Array.isArray(value)) {
    if (value.every((item) => item === null || typeof item !== 'object')) return `[${value.map(literal).join(', ')}]`;
    return `[\n${value.map((item) => `${pad}${renderValue(item, indent + 1, named)},`).join('\n')}\n${close}]`;
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return '{}';
  const key = (entry) => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(entry) ? entry : literal(entry));
  const inline = `{ ${entries.map(([entry, item]) => `${key(entry)}: ${renderValue(item, indent + 1, named)}`).join(', ')} }`;
  if (entries.every(([, item]) => scalar(item)) && inline.length + indent * 2 <= 120) return inline;
  return `{\n${entries.map(([entry, item]) => `${pad}${key(entry)}: ${renderValue(item, indent + 1, named)},`).join('\n')}\n${close}}`;
}

function renderShared({ providers, searchBackends = [], runtimeModelTable }) {
  const routes = providers.flatMap((provider) => provider.routes.map((route) => ({ id: route.profile.route, label: provider.displayName })));
  // A search backend's slot follows the providers' (Issue #883): a slot, never a route or a label.
  const slots = [...providers.map((provider) => provider.credential), ...searchBackends.map((backend) => backend.credential)];
  const developmentSlots = slots.filter((slot) => slot.developmentCredentialReference !== null);
  return [
    ...HEADER('Shared by the protocol, the service and the renderer: identifiers and labels only.'),
    '',
    '/** Every route a provider document declares, bindable or not: the members of `RemoteProviderId` and `RemoteExecutionRoute`. */',
    `export const CONFIGURED_ROUTE_IDS = [`,
    ...routes.map((route) => `  ${literal(route.id)},`),
    '] as const;',
    'export type ConfiguredRouteId = (typeof CONFIGURED_ROUTE_IDS)[number];',
    '',
    '/** Protocol effort controls and suggested levels; custom identifiers are sent to the vendor (#1453). */',
    `export const CONFIGURED_ROUTE_REASONING = ${renderValue(Object.fromEntries(providers.flatMap((provider) => provider.routes.map((route) => [route.profile.route, route.profile.reasoning ?? null]))), 0)} as const;`,
    '',
    'export interface ConfiguredReasoningDeclaration { readonly control: string; readonly efforts: readonly string[]; readonly source: string; readonly readOn: string }',
    `export const CONFIGURED_MODEL_REASONING: Readonly<Record<string, ConfiguredReasoningDeclaration>> = ${renderValue(Object.fromEntries(providers.flatMap((provider) => provider.routes.flatMap((route) => route.models.filter((model) => model.reasoning !== undefined).map((model) => [model.key, model.reasoning])))), 0)};`,
    `export const PRE114_MODEL_REASONING_DEFAULTS: Readonly<Record<string, string>> = ${renderValue(Object.fromEntries(providers.flatMap((provider) => provider.routes.flatMap((route) => route.models.filter((model) => model.pre114ReasoningEffort !== undefined).map((model) => [model.key, model.pre114ReasoningEffort])))), 0)};`,
    '',
    '/** Reviewed bindings within declared protocol families (ADR 0095 §6); eligibility still requires the selected policy. */',
    `export const CONFIGURED_RUNTIME_MODEL_TABLE = ${renderValue(runtimeModelTable, 0)} as const;`,
    '',
    '/** The display name of each policy-baseline model, by `route/model`: the label 设置 › 模型服务 names it by (Issue #1225). */',
    'export const CONFIGURED_RUNTIME_MODEL_LABELS: Readonly<Record<string, string>> = {',
    ...[...new Set([...runtimeModelTable.policyBaseline.main, ...runtimeModelTable.policyBaseline.fast].map(({ route, model }) => `${route}/${model}`))]
      .map((key) => `  ${literal(key)}: ${literal(providers.flatMap((provider) => provider.routes).find((entry) => entry.profile.route === key.slice(0, key.indexOf('/')))
        .models.find((entry) => entry.model === key.slice(key.indexOf('/') + 1)).displayName)},`),
    '};',
    '',
    '/** The recommended Pro and Flash models of each channel (ADR 0107 §1; Issue #1620), by provider: listed first, never bound by themselves. */',
    `export const CONFIGURED_RECOMMENDED_MODELS: Readonly<Record<string, { readonly pro: readonly string[]; readonly flash: readonly string[] }>> = ${renderValue(Object.fromEntries(providers.filter((provider) => provider.recommendedModels !== null).map((provider) => [provider.providerId, provider.recommendedModels])), 0)};`,
    '',
    '/** The models a channel declares on a further route only (Issue #1582), by route: never sent on the first route of the channel. */',
    `export const CONFIGURED_ALTERNATE_ROUTE_MODELS: Readonly<Record<string, readonly string[]>> = ${renderValue(alternateRouteModels(providers), 0)};`,
    '',
    '/** One credential slot per configured provider (ADR 0073 §4): the members of `CredentialSlotId`, and the Credential Broker\'s closed set. */',
    'export const CONFIGURED_CREDENTIAL_SLOTS = [',
    ...slots.map((slot) => `  ${literal(slot.slot)},`),
    '] as const;',
    'export type ConfiguredCredentialSlot = (typeof CONFIGURED_CREDENTIAL_SLOTS)[number];',
    '',
    '/** The provider\'s name beside a model id in a plan, by route. */',
    'export const CONFIGURED_PROVIDER_LABELS: Readonly<Record<ConfiguredRouteId, string>> = {',
    ...routes.map((route) => `  ${literal(route.id)}: ${literal(route.label)},`),
    '};',
    '',
    '/** The slots whose document fixes a development Credential Reference; the production connection\'s slot has none. */',
    'export const CONFIGURED_DEVELOPMENT_SLOTS = [',
    ...developmentSlots.map((slot) => `  ${literal(slot.slot)},`),
    '] as const;',
    'export type ConfiguredDevelopmentSlot = (typeof CONFIGURED_DEVELOPMENT_SLOTS)[number];',
    '',
    '/**',
    ' * The fixed development Credential Reference of each such slot (ADR 0067, ADR 0073 §4): the Protected Secret Store entry the',
    ' * enrollment helper writes under on a developer host. A reference names a store entry and is not a secret, and it is a',
    ' * place for a key. Enrollment requires separate authorization, as in ADR 0067 and ADR 0108.',
    ' */',
    'export const CONFIGURED_DEVELOPMENT_CREDENTIAL_REFERENCES: Readonly<Record<ConfiguredDevelopmentSlot, string>> = {',
    ...developmentSlots.map((slot) => `  ${literal(slot.slot)}: ${literal(slot.developmentCredentialReference)},`),
    '};',
    '',
  ].join('\n');
}

function renderProfiles({ providers }) {
  const routes = providers.flatMap((provider) => provider.routes);
  const models = routes.flatMap((route) => route.models.map(({ note, ...model }) => model));
  // Every distinct evidence record once, in first-cited order, so the profiles cite it by name.
  const named = new Map();
  const cite = (record) => {
    const text = JSON.stringify(record);
    if (!named.has(text)) named.set(text, `EVIDENCE_${named.size + 1}`);
  };
  for (const route of routes) cite(route.profile.credentialHeaderEvidence);
  for (const model of models) {
    for (const record of Object.values(model.evidence)) cite(record);
    cite(model.context.evidence);
  }
  const nativeWeb = routes.filter((route) => route.nativeWeb !== null);
  for (const { nativeWeb: { search, read } } of nativeWeb) for (const tool of [search, read]) if (tool !== null) cite(tool.evidence);
  return [
    ...HEADER('The route and model profiles the adapter reads.'),
    '',
    "import type { ConfiguredRouteId } from '../../shared/provider-configuration.generated.js';",
    "import type { ProviderRouteProfile } from './deepseek-adapter.js';",
    "import type { FamilyDispositions, RouteDispositions } from './family-dispositions.js';",
    "import type { CapabilityEvidence, ProviderModelProfile, RequestShape } from './model-profile.js';",
    "import type { NativeWebDeclaration } from './web-access.js';",
    '',
    '/* Every evidence record the documents cite, written once. */',
    ...[...named].map(([text, name]) => `const ${name}: CapabilityEvidence = ${renderValue(JSON.parse(text), 0)};`),
    '',
    '/** How each configured route is reached: endpoint, credential slot and header form, limit reading, output cap. */',
    'export const GENERATED_ROUTE_PROFILES: Readonly<Record<ConfiguredRouteId, ProviderRouteProfile>> = {',
    ...routes.map((route) => `  ${literal(route.profile.route)}: ${renderValue(route.profile, 1, named)},`),
    '};',
    '',
    '/** How each configured model is spoken to: every capability with the evidence that established it, and its context size. */',
    'export const GENERATED_MODEL_PROFILES: ReadonlyArray<ProviderModelProfile> = [',
    ...models.map((model) => `  ${renderValue(model, 1, named)},`),
    '];',
    '',
    '/** The provider\'s own web search and page reading, by route (ADR 0110). A route that is absent declares neither. */',
    'export const GENERATED_NATIVE_WEB: Readonly<Partial<Record<ConfiguredRouteId, NativeWebDeclaration>>> = {',
    ...nativeWeb.map((route) => `  ${literal(route.profile.route)}: ${renderValue(route.nativeWeb, 1, named)},`),
    '};',
    '',
    '/** What the adapter implements for each protocol family (Issue #1180): `supported` or `unsupported`, per aspect. */',
    `export const GENERATED_FAMILY_DISPOSITIONS: Readonly<Record<RequestShape, FamilyDispositions>> = ${renderValue(FAMILY_DISPOSITIONS, 0)};`,
    '',
    '/** Catalogue rows inherit text, stream and functionTools from their implemented protocol family (#1281). */',
    'export const GENERATED_ROUTE_DISPOSITIONS: Readonly<Record<ConfiguredRouteId, RouteDispositions>> = {',
    ...routes.map((route) => `  ${literal(route.profile.route)}: ${renderValue(route.dispositions, 1)},`),
    '};',
    '',
  ].join('\n');
}

function renderSlots({ providers, searchBackends = [] }) {
  return [
    ...HEADER('The enrollment helper is plain ESM run before any build, so it reads this list rather than the TypeScript module.'),
    '',
    '/**',
    ' * [slot, development Credential Reference], one per configured provider whose document fixes one (ADR 0073 §4). A slot',
    ' * here is a place for a key. Enrollment requires separate authorization, as in ADR 0067 and ADR 0108.',
    ' */',
    'export const DEVELOPMENT_CREDENTIAL_SLOTS = Object.freeze([',
    ...providers
      .filter((provider) => provider.credential.developmentCredentialReference !== null)
      .map((provider) => `  Object.freeze([${literal(provider.credential.slot)}, ${literal(provider.credential.developmentCredentialReference)}]),`),
    ...searchBackends.map((backend) => `  Object.freeze([${literal(backend.credential.slot)}, ${literal(backend.credential.developmentCredentialReference)}]),`),
    ']);',
    '',
  ].join('\n');
}

function describeEvidence(record) {
  switch (record.kind) {
    case 'vendor-documentation': return `\`vendor-documentation\`, ${record.source}, read ${record.readOn}`;
    case 'live-test-item': return `\`live-test-item\` ${record.itemIds.map((id) => `\`${id}\``).join(', ')}, observed ${record.observedOn}`;
    case 'frozen-request-baseline': return `\`frozen-request-baseline\`, since ${record.since}`;
    default: return '`unverified`';
  }
}

const HEADER_FORM_TEXT = Object.freeze({
  'authorization-bearer': '`authorization: Bearer`',
  'x-api-key': '`x-api-key`',
  'x-goog-api-key': '`x-goog-api-key`',
});

/** A count with its thousands grouped by commas, the same on every host: no locale is read. */
function grouped(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function cell(text) {
  return String(text).replaceAll('|', '\\|');
}

const SEARCH_HEADER_FORM_TEXT = Object.freeze({
  'authorization-bearer': '`authorization: Bearer`',
  'x-api-key': '`x-api-key`',
  'x-subscription-token': '`x-subscription-token`',
});

/** A price as the vendor page states it: an amount per a number of calls, or what the vendor bills instead. */
function searchPriceText(price) {
  const amount = price.amount === null ? `no per-call price — ${price.basis}` : `${price.amount} ${price.currency} per ${grouped(price.per)} ${price.per === 1 ? 'call' : 'calls'} — ${price.basis}`;
  return price.sourceVerified ? amount : `${amount} (source unverified: ${price.sourceNote})`;
}

/** The support page's search backend section (Issue #883): the documents, their slots, and what a slot does not authorize. */
function renderSearchBackendSupport(searchBackends) {
  const lines = [
    '## Search backends',
    '',
    `Generated from the search backend documents under [\`config/providers/${SEARCH_BACKENDS_DIRECTORY}/\`](../../config/providers/${SEARCH_BACKENDS_DIRECTORY}/), validated by [\`${SEARCH_BACKEND_SCHEMA_FILE}\`](../../config/providers/${SEARCH_BACKENDS_DIRECTORY}/${SEARCH_BACKEND_SCHEMA_FILE}) (Issue #883; Owner decisions 24⁵). Each declares one vendor's web search interface, its per-call price, whether a key is required and its credential slot. The generator contributes the slot to the Credential Broker's closed set and the enrollment helper's list and nothing else: no route id, provider label or model profile, so no search backend is a Model Role binding. A document authorizes no transmission and admits no host in the Egress Gate; the measured profile, the exclusions and the ranking are the [search backend evaluation](search-backend-evaluation.md)'s.`,
    '',
    'Issue #1312: new tasks prefer a policy-admitted native backend of the Main model channel and reuse its model credential reference. Without one they use the selected keyed search backend, then any keyed backend; the default-off editor override always uses configured search. OpenAI and Claude remain unmeasured candidates; their fixed public-query connection tests use the corresponding model channel only when the selected policy admits the exact backend and credential mapping. Selected v34 admits all three fixed-public candidate probes, with corresponding model-channel credential reuse and DeepSeek direct-probe credential fallback. OpenAI and Claude native search are admitted for model-channel tasks with unmeasured disclosure, while the five ranked manual backends are unchanged; native tasks never switch to a configured backup unless the override is enabled.',
    '',
    '| Backend | Support | Endpoint | Key | Price | Slot | Development Credential Reference |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const backend of searchBackends) {
    const endpoint = backend.request.endpoint === null ? 'none' : `\`${backend.request.method} ${backend.request.endpoint}\` (\`${backend.request.protocol}\`)`;
    const key = backend.credential.keyRequired ? `required, ${SEARCH_HEADER_FORM_TEXT[backend.credential.headerForm]}${backend.credential.anthropicVersion === null ? '' : ` with \`anthropic-version: ${backend.credential.anthropicVersion}\``}` : 'not required';
    const support = backend.support === 'supported' ? 'supported' : '尚未支持';
    lines.push(`| ${cell(backend.displayName)} | ${support} | ${endpoint} | ${key} | ${cell(searchPriceText(backend.price))} | \`${backend.credential.slot}\` | \`${backend.credential.developmentCredentialReference}\` |`);
  }
  lines.push('');
  for (const backend of searchBackends) {
    lines.push(`### \`${backend.backendId}\``, '');
    lines.push(`- Document: [\`config/providers/${SEARCH_BACKENDS_DIRECTORY}/${backend.backendId}.json\`](../../config/providers/${SEARCH_BACKENDS_DIRECTORY}/${backend.backendId}.json); service name \`${backend.service}\`.`);
    if (backend.anonymousRequest !== null) lines.push(`- Keyless interface: \`${backend.anonymousRequest.endpoint}\` (\`${backend.anonymousRequest.protocol}\`, tool \`${backend.anonymousRequest.tool}\`).`);
    lines.push(`- Reachability as the vendor states it: ${backend.reachability}`);
    for (const note of backend.notes) lines.push(`- ${note}`);
    lines.push('');
    lines.push('Readings:', '');
    for (const reading of backend.readings) {
      lines.push(`- \`${reading.key}\` — ${describeEvidence(reading.record)}${reading.note === null ? '' : `. ${reading.note}`}`);
    }
    lines.push('');
    if (backend.openQuestions.length > 0) {
      lines.push('Open:', '');
      for (const question of backend.openQuestions) lines.push(`- ${question}`);
      lines.push('');
    }
  }
  lines.push('**The five search slots are enrolled for the development evaluation alone**, under the ADR 0067 amendment clause of Issue #883 (Owner authorization of 2026-10-13): the enrollment helper enrols each from its root key file by path only, no agent reads a key file, the evaluation tool reads a value only in-process on a developer host, the slots of excluded backends are cleared at wave end, and the Owner revokes unused keys at each vendor. Guests and CI hold no search key.');
  lines.push('');
  return lines;
}

/** The support page's family table (Issue #1180): what each family is implemented for, and the policy limit beside it. */
function renderFamilyDispositions() {
  const shapes = Object.keys(FAMILY_DISPOSITIONS);
  return [
    '## Protocol family dispositions',
    '',
    'All four implemented protocol families support text, streaming and function tools, including arbitrary selected model IDs (#1281). Provider-free family fixtures exercise the wire contracts; documentary and live evidence remain historical observations and do not gate runtime capabilities. The selected policy admits channels by route, endpoint host, protocol family and credential slot. Each Run still freezes its exact model, endpoint and credential reference.',
    '',
    `| Aspect | ${shapes.map((shape) => `\`${shape}\``).join(' | ')} |`,
    `| --- | ${shapes.map(() => '---').join(' | ')} |`,
    ...FAMILY_ASPECTS.map((aspect) => `| ${aspect} | ${shapes.map((shape) => FAMILY_DISPOSITIONS[shape][aspect]).join(' | ')} |`),
    '',
    '### Transport bounds (#1599)',
    '',
    'A model request is bounded by what it is waiting for, never by how long its answer is. The three bounds are the `transport` record of [`config/runtime-execution-defaults.json`](../../config/runtime-execution-defaults.json), the same for every route and model: `firstByteSeconds` (600) from the send to the first byte of the answer body, `idleSeconds` (90) of silence between received bytes after that, and `totalCeilingSeconds` (3600) as a far larger safety net; `connectionTestSeconds` (60) is the one bound of a model connection test. A streamed answer (the dialogue stream) keeps its request alive for as long as bytes keep arriving, reasoning frames and keep-alive comments included. A whole-answer request (every Review, analysis and writing unit) is not streamed and has no byte before its answer is finished: `firstByteSeconds` is the longest generation tolerated, and a unit whose answer takes minutes, such as a dense chapter at a high reasoning effort, settles inside it. A request that reaches a bound after it was sent is an unknown outcome and is never resent on its own.',
    '',
  ];
}

const COMBINATION_TEXT = Object.freeze({ 'same-request': 'in the same request', 'separate-request': 'in its own request', unverified: 'in its own request (combination unverified)' });

/** The support page's account of native web tools (ADR 0110): what a declaration means, and which routes have one. */
function renderNativeWebSupport(providers) {
  const declared = providers.flatMap((provider) => provider.routes).filter((route) => route.nativeWeb !== null);
  const line = (route, kind) => {
    const tool = route.nativeWeb[kind];
    if (tool === null) return `| \`${route.profile.route}\` | ${kind} | none declared | | | |`;
    return `| \`${route.profile.route}\` | ${kind} | \`${JSON.stringify(tool.definition)}\` | ${tool.models.map((model) => `\`${model}\``).join(', ')} | ${COMBINATION_TEXT[tool.withFunctionTools]} | ${tool.evidence.kind === 'live-test-item' ? 'live item' : `documented ${tool.evidence.readOn}, not tested live`} |`;
  };
  return [
    '## Native web tools',
    '',
    'The search and page-reading tools a provider runs itself, under [ADR 0110](../adr/0110-use-the-model-s-own-web-search-and-page-reading-first.md). Search and reading are declared apart, for one route and exact model ids. Any other model or route, every OpenCode gateway route among them, counts as having neither. A declaration activates nothing. The adapter can send these tools and read their results (`providerTools` above), and it does so only for a request whose transmission ticket admits them. No policy issues such a ticket yet, so current Runs keep the search path described under [Search backends](#search-backends) until a production policy successor admits these tools.',
    '',
    '| Route | Tool | Definition | Models | Beside AI7 function tools | Evidence |',
    '| --- | --- | --- | --- | --- | --- |',
    ...declared.flatMap((route) => [line(route, 'search'), line(route, 'read')]),
    '',
  ];
}

/** One route's per-model disposition for one aspect, as the support page states it. */
function dispositionText(route, aspect) {
  if (FAMILY_DISPOSITIONS[route.requestShape][aspect] === 'unsupported') return 'unsupported';
  const supported = route.dispositions.supported[aspect];
  if (supported.length === 0) return 'untested for every model';
  const rest = route.models.length - supported.length;
  return `supported for ${supported.map((model) => `\`${model}\``).join(', ')}${rest === 0 ? '' : `, untested for the other ${rest}`}`;
}

function renderSupport({ providers, recordedEvidence, searchBackends = [] }) {
  const lines = [
    '# Provider support',
    '',
    '<!-- Generated by tools/generate-provider-configuration.mjs from config/providers/*.json. Do not edit; edit the documents and regenerate. -->',
    '',
    'Generated from the provider documents under [`config/providers/`](../../config/providers/) (ADR 0073 §2). A provider whose request shape AI7 implements is configured by one document; the generator emits the route and model profiles (`src/service/provider/provider-profiles.generated.ts`), the closed unions, the provider labels and the credential slot sets (`src/shared/provider-configuration.generated.ts`, `tools/provider-credential-slots.generated.mjs`) and this page, and the ladder\'s `check` rung fails when any of them is not what the documents generate.',
    '',
    '## Three senses of "supported"',
    '',
    'Provider documents and the runtime model table supply catalogue defaults and labels. Unknown model IDs inherit their configured route protocol. Role defaults select the effort actually sent, independently of historical per-model capability observations. Only vendor-documented route/model controls advertise suggestions; other routes advertise none and disclose that manual entry is subject to upstream acceptance. Gemini 2.5 budgets are numeric and newer model levels are declared independently. Suggested effort identifiers are editable suggestions, never model admission lists: another bounded identifier reaches the provider, which decides whether that model accepts it. Unset or off omits the control and uses the service default; it does not promise that provider thinking is disabled. Developer-live retains its exact approved binding.',
    '',
    '- **Declared** — catalogue metadata and historical evidence for a model. Runtime text, stream and function tools inherit the implemented route protocol; optional model-specific settings remain recorded separately. The Tool calling and Web search tool columns of the model tables below are that record only: a Run sends function tools on every model of an implemented route, and uses a model\'s own search only where [Native web tools](#native-web-tools) names it.',
    '- **Live-verified** — a capability whose evidence is `live-test-item`, cited by its item ids.',
    '- **Bindable** — a configured channel supplies its route, endpoint, protocol family and credential slot. The editor chooses the exact model ID and effort, and each Run freezes that binding. An account can still reject a model or effort; adapter support is not live validation or account availability. CI and ordinary regression use no provider credentials.',
    '',
    'Task research declarations resolve to `webSearch: true` only when the task declares research, the selected rule admits platform tools, and model/search setup is ready. All four implemented protocol families support AI7 websearch/webfetch and local function tools without per-model live evidence. Existing source scopes, task research declarations, frozen search bindings and final egress checks remain enforced. Provider-free tests establish adapter behavior; they do not claim a live account result.',
    '',
    'Optional model-specific capabilities a document does not declare remain unknown. A context size is the one the vendor page states, in tokens (an input limit where the page states one separately; a page\'s "1M" is read as 1,000,000), and `none` where no page read states one.',
    '',
    ...renderFamilyDispositions(),
    ...renderNativeWebSupport(providers),
  ];
  for (const provider of providers) {
    lines.push(`## ${provider.displayName}`, '');
    lines.push('| | |', '| --- | --- |');
    lines.push(`| Document | [\`config/providers/${provider.providerId}.json\`](../../config/providers/${provider.providerId}.json) |`);
    lines.push(`| Credential slot | \`${provider.credential.slot}\` |`);
    lines.push(`| Header form | ${HEADER_FORM_TEXT[provider.credential.headerForm]}${provider.credential.anthropicVersion === null ? '' : ` with \`anthropic-version: ${provider.credential.anthropicVersion}\``} — ${describeEvidence(provider.credential.headerEvidence)} |`);
    lines.push('');
    for (const note of provider.notes) lines.push(`- ${note}`);
    if (provider.notes.length > 0) lines.push('');
    for (const route of provider.routes) {
      lines.push(`### \`${route.profile.route}\``, '');
      lines.push('| | |', '| --- | --- |');
      lines.push(`| Endpoint | \`${route.profile.endpoint}\` |`);
      lines.push(`| Request shape | \`${route.requestShape}\` |`);
      lines.push(`| Display name | ${cell(route.profile.displayName)} |`);
      lines.push(`| Limit reading | \`${route.profile.limitPolicy}\` — ${describeEvidence(route.routeEvidence.limitPolicy)} |`);
      lines.push(`| DSH attribution headers | ${route.profile.dshAttribution ? 'sent' : 'not sent'} — ${describeEvidence(route.routeEvidence.dshAttribution)} |`);
      lines.push(`| OpenCode session header | ${route.profile.sessionHeader ? 'sent' : 'not sent'} — ${describeEvidence(route.routeEvidence.sessionHeader)} |`);
      lines.push(`| Per-turn output cap | ${route.profile.maxOutputTokens === null ? 'none' : grouped(route.profile.maxOutputTokens)} |`);
      if (route.profile.reasoning !== undefined) {
        const reasoning = route.profile.reasoning;
        lines.push(`| Reasoning encoding / route hints | \`${reasoning.control}\` / ${reasoning.efforts.map((effort) => `\`${effort}\``).join(', ')} |`);
        lines.push(`| Reasoning protocol source | ${reasoning.source}, read ${reasoning.readOn} |`);
      }
      lines.push('');
      if (route.note !== null) lines.push(route.note, '');
      lines.push('| Model id | Display name | Context | Tool calling (record) | Web search tool (record) |');
      lines.push('| --- | --- | --- | --- | --- |');
      for (const model of route.models) {
        const context = model.context.tokens === null ? 'none' : grouped(model.context.tokens);
        lines.push(`| \`${model.model}\` | ${cell(model.displayName)} | ${context} | \`${model.capabilities.toolCalling}\` | \`${model.capabilities.webSearchTool}\` |`);
      }
      lines.push('');
      // Each established fact once: a fact every model on the route shares is written for the route, and
      // a fact some models share names them.
      const facts = new Map();
      const record = (subject, text) => {
        const subjects = facts.get(text) ?? [];
        subjects.push(subject);
        facts.set(text, subjects);
      };
      for (const model of route.models) {
        for (const capability of CAPABILITIES) {
          const evidence = model.evidence[capability];
          if (evidence === undefined) continue;
          if (evidence.kind === 'unverified') continue;
          record(model.model, `\`${capability}: ${model.capabilities[capability]}\` — ${describeEvidence(evidence)}`);
        }
        if (model.context.tokens !== null) record(model.model, `context ${grouped(model.context.tokens)} — ${describeEvidence(model.context.evidence)}`);
        if (model.reasoning !== undefined) record(model.model, `reasoning control ${model.reasoning.control}; documented choices ${model.reasoning.efforts.join(', ')} — ${model.reasoning.source}, read ${model.reasoning.readOn}`);
        if (model.pre114ReasoningEffort !== undefined) record(model.model, `pre-114 selected-role effective effort ${model.pre114ReasoningEffort}; retained during upgrade only`);
      }
      const every = route.models.length;
      const inert = route.models.filter((model) => model.capabilities.answerChannel === 'none').length;
      lines.push(`Dispositions (\`${route.requestShape}\`): ${MODEL_ASPECTS.map((aspect) => `${aspect} ${dispositionText(route, aspect)}`).join('; ')}.`, '');
      lines.push(`Inert: ${inert} of ${every} (no declared answer channel). Established:`, '');
      for (const [text, subjects] of facts) {
        const who = subjects.length === every && every > 1 ? 'every model' : subjects.map((subject) => `\`${subject}\``).join(', ');
        lines.push(`- ${who} · ${text}`);
      }
      for (const model of route.models) if (model.note !== null) lines.push(`- \`${model.model}\`: ${model.note}`);
      lines.push('');
    }
    lines.push('Readings:', '');
    for (const reading of provider.readings) {
      lines.push(`- \`${reading.key}\` — ${describeEvidence(reading.record)}${reading.note === null ? '' : `. ${reading.note}`}`);
    }
    lines.push('');
    if (provider.openQuestions.length > 0) {
      lines.push('Open:', '');
      for (const question of provider.openQuestions) lines.push(`- ${question}`);
      lines.push('');
    }
  }
  lines.push('## Not configured', '');
  lines.push('- **字节豆包（方舟）** — in the Owner\'s supported set (ADR 0080 §5), but its document waits on a readable API reference or a named live item: the official API reference did not render for automated reading on 2026-09-10 (ADR 0080 §3), so its endpoint, request shape and header form are a task, not an assumption.');
  lines.push('- A provider whose official API matches none of the four implemented request shapes waits for tier 2 (ADR 0073 §1, plan slot 1c.11).');
  lines.push('');
  lines.push('## Credential slots', '');
  lines.push('| Slot | Serves | Development Credential Reference |', '| --- | --- | --- |');
  for (const provider of providers) {
    const reference = provider.credential.developmentCredentialReference;
    lines.push(`| \`${provider.credential.slot}\` | ${provider.routes.map((route) => `\`${route.profile.route}\``).join(', ')} | ${reference === null ? 'none (the production connection\'s reference is per connection row)' : `\`${reference}\``} |`);
  }
  lines.push('');
  lines.push('**Only `opencode-go` enrolment is authorized** (ADR 0067). Every other slot is a place for a key, not a permission to enrol one: ADR 0073 §5 authorizes no credential and ADR 0080 §5 defers keys (「先支持后添加key」), so a slot is enrolled only once a record names it.');
  lines.push('');
  lines.push('A credential slot is a logical slot of the Main Editorial Role, one per configured provider; the Credential Broker\'s closed set and `tools/enroll-dev-credential.mjs`\'s slot list are generated from the documents, so a slot cannot exist without a reviewed document. Enrolment, where a record authorizes it, is the one way ADR 0067 established for `opencode-go`: from an untracked key file the enrollment helper alone reads, into the Protected Secret Store under the slot\'s development Credential Reference. A Credential Reference names a store entry and is not a secret. See [ADR 0067](../adr/0067-authorize-the-opencode-go-development-credential-with-live-once-testing.md) for the live-once ledger and the Provider Result Cache.');
  lines.push('');
  if (searchBackends.length > 0) lines.push(...renderSearchBackendSupport(searchBackends));
  lines.push('## Recorded evidence', '');
  lines.push(`The evidence no page can supply — the live test items the ADR 0067 Provider Test Ledger holds and the production route's frozen request baseline — is recorded row by row in [\`config/providers/${RECORDED_EVIDENCE_DIRECTORY}/${RECORDED_EVIDENCE_FILE}\`](../../config/providers/${RECORDED_EVIDENCE_DIRECTORY}/${RECORDED_EVIDENCE_FILE}), validated by [\`${RECORDED_EVIDENCE_SCHEMA_FILE}\`](../../config/providers/${RECORDED_EVIDENCE_DIRECTORY}/${RECORDED_EVIDENCE_SCHEMA_FILE}) (its own subdirectory, because the record is not a provider document and everything that reads \`config/providers/*.json\` reads one). A document cites an item or a baseline only from the row it was observed on: a route for its route-wide facts only when every item was sent on that route, a model only when every item was sent to that model on that route. The ledger itself lives outside every checkout and CI has none, so the record is its reviewed mirror: the pull request that records a new live item adds it here and runs \`node tools/generate-provider-configuration.mjs --ledger <cache root>\` on the developer host, which compares the record with the ledger's transmitted, non-stale model-call lines by item, model, UTC day and, where the line carries one, route, and prints every difference. Items held by several ledgers are compared in one run by repeating \`--ledger <cache root>\`: each ledger is read with its own invalidations first, and two different sends under one item id are refused. CI never runs it. A ledger line is never withdrawn, but a model row can leave the documents: its items then stay in the record marked \`withdrawn\` with the Issue that took the row out, are listed below as a row no longer declared, and keep \`--ledger\` comparing every transmitted line; an undeclared row without the marker is refused.`);
  lines.push('');
  lines.push('| Item | Route | Model | Observed | Stated on |', '| --- | --- | --- | --- | --- |');
  for (const item of recordedEvidence.liveTestItems) {
    const model = item.withdrawn === null ? `\`${item.model}\`` : `\`${item.model}\` (row no longer declared, withdrawn on ${item.withdrawn})`;
    lines.push(`| \`${item.itemId}\` | \`${item.route}\` | ${model} | ${item.observedOn} | ${item.issue} |`);
  }
  lines.push('');
  lines.push('| Baseline | Route | Models | Stated on |', '| --- | --- | --- | --- |');
  for (const baseline of recordedEvidence.frozenRequestBaselines) {
    lines.push(`| ${cell(baseline.since)} | \`${baseline.route}\` | ${baseline.models.map((model) => `\`${model}\``).join(', ')} | ${baseline.issue} |`);
  }
  lines.push('');
  lines.push('## How a provider is added');
  lines.push('');
  lines.push(`Write or edit one document under \`config/providers/\`, run \`node tools/generate-provider-configuration.mjs\`, and commit the document with the four generated files. A model is a row: it is admitted only when the vendor's documentation places it on a path and states its id verbatim, and an unverified capability is declared absent (Issue #310). The generator refuses a capability the request shape does not implement, a header form the shape is not spoken with, an anthropic-messages route without a per-turn output cap, a duplicate route, slot or Credential Reference, an evidence record nothing cites or whose fields or days are malformed, an endpoint on a local, internal, reserved, literal or dotless host or one written otherwise than it is requested (a \`.\` or \`..\` segment), a live test item or frozen request baseline \`${RECORDED_EVIDENCE_FILE}\` does not record, cited from any row but the one it records or under another day, DeepSeek's thinking parameters or the DSH attribution headers outside DeepSeek official, and the OpenCode session header outside an OpenCode Go route, whose page documents it. Nothing a document says authorizes a transmission: the selected policy, a reviewed binding within its declared protocol families, capability evidence and a ready credential must agree (ADR 0095 §6). See Issue #310, Issue #321, Issue #322, Issue #435 and Issue #715.`);
  lines.push('');
  return lines.join('\n');
}

/** The four generated files' bytes, by repository-relative path. */
export function renderProviderConfiguration(resolved) {
  return {
    [OUTPUT_PATHS.shared]: renderShared(resolved),
    [OUTPUT_PATHS.profiles]: renderProfiles(resolved),
    [OUTPUT_PATHS.slots]: renderSlots(resolved),
    [OUTPUT_PATHS.support]: renderSupport(resolved),
  };
}

/** Generate, or with `check` compare: returns the paths whose bytes differ from what the documents generate. */
export function generateProviderConfiguration({ root = ROOT, check = false } = {}) {
  const outputs = renderProviderConfiguration(resolveProviderConfiguration(readProviderDocuments(resolve(root, PROVIDERS_DIRECTORY))));
  const stale = [];
  for (const [path, text] of Object.entries(outputs)) {
    let current = null;
    try {
      current = readFileSync(resolve(root, path), 'utf8').replaceAll('\r\n', '\n');
    } catch {
      current = null;
    }
    if (current === text) continue;
    stale.push(path);
    if (!check) writeFileSync(resolve(root, path), text, 'utf8');
  }
  return stale;
}

/**
 * The cache root `--ledger` reads, as the platform roots it: an absolute path, and on Windows one that names its drive
 * (Issue #743). `isAbsolute('/cache')` holds on Windows, where the path then resolves against whatever drive is
 * current; a drive-relative root is refused rather than read from wherever that happens to be.
 */
export function isLedgerRoot(cacheRoot, platform = process.platform) {
  if (typeof cacheRoot !== 'string' || cacheRoot.length === 0) return false;
  if (platform !== 'win32') return posix.isAbsolute(cacheRoot);
  return win32.isAbsolute(cacheRoot) && /^[A-Za-z]:[\\/]$/u.test(win32.parse(cacheRoot).root);
}

/**
 * `--ledger <cache root>`: read the Provider Test Ledger through the ADR 0067 fixture tooling's own reader and compare
 * it with the record; several roots are merged first. A developer-host step for the pull request that records a live
 * item; never a `check` rung.
 */
async function compareWithLedgersAt(cacheRoots) {
  refuse(cacheRoots.every((cacheRoot) => isLedgerRoot(cacheRoot)), 'PROVIDER_CONFIGURATION/ledger-root (--ledger names the cache root as an absolute path, drive letter included on Windows)');
  const { captureRetired, readLedgerLines } = await import('./generate-model-fixture.mjs');
  const { recordedEvidence } = readProviderDocuments();
  const ledgers = await Promise.all(cacheRoots.map((cacheRoot) => readLedgerLines(cacheRoot)));
  const differences = compareRecordedEvidenceWithLedger(recordedEvidence, effectiveTransmissions(ledgers, captureRetired));
  return { differences, items: recordedEvidence.data.liveTestItems.length };
}

const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const ledgerRoots = args.flatMap((arg, index) => arg === '--ledger' ? [args[index + 1]] : []);
  try {
    if (ledgerRoots.length > 0) {
      const { differences, items } = await compareWithLedgersAt(ledgerRoots);
      for (const difference of differences) console.error(`PROVIDER_CONFIGURATION/ledger-differs: ${difference}`);
      if (differences.length > 0) process.exitCode = 1;
      else console.log(`PROVIDER_CONFIGURATION/ledger-agrees: ${items} items`);
    } else {
      const stale = generateProviderConfiguration({ check });
      if (check && stale.length > 0) {
        for (const path of stale) console.error(`PROVIDER_CONFIGURATION/stale: ${path}`);
        console.error('Run `node tools/generate-provider-configuration.mjs` and commit the result.');
        process.exitCode = 1;
      }
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
