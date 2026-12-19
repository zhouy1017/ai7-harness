import { hasKeys, canonicalJson, isRecord, sha256Hex } from '../analysis/canonical.js';
import { isPublicHostName } from '../../shared/network-denial.js';
import { RETRIEVAL_LEXICAL } from '../retrieval/index.js';
import { GLOBAL_AGENT_SCOPED_TOOL_NAMES, LOCAL_TOOL_DECLARATION_NAMES, type LocalToolsRule } from './local-tools.js';

/**
 * AI7's platform tools, `websearch` and `webfetch` (ADR 0080 §7, Issue #473 S87-f3a): what a Provider Processing rule must
 * say for them to exist, the exact schemas the model sees, the canonical form of their arguments, and the breakers against
 * loops (§7.4). Nothing here reaches a network or registers a tool. Every identifier of the search service — its name, its
 * host, its tool — is read from the rule's `platformTools` block. A rule that names none yields `null`, and every consumer
 * of this module refuses on `null`; selected v18/v19 (like v16/v17 before them) name tools only for review, writing and evaluation.
 */

/** The two tool names, sorted: the exact set a payload's tools must equal (ADR 0080 §7.2). */
export const PLATFORM_TOOL_NAMES = ['webfetch', 'websearch'] as const;

/** Text citations preserve balanced URL parentheses, but leave enclosing Markdown/prose punctuation outside the address. */
function httpsAddressRanges(text: string): Array<{ start: number; end: number }> {
  return [...text.matchAll(/https:\/\/[^\s<>"'[\]{}，。；：！？、（）《》「」“”]+/gu)].map((match) => {
    let depth = 0;
    let end = match[0].length;
    for (let index = 0; index < end; index += 1) {
      const character = match[0][index];
      if (character === '(') depth += 1;
      else if (character === ')') {
        if (depth === 0) { end = index; break; }
        depth -= 1;
      }
    }
    while (end > 0 && '.,;:!?'.includes(match[0][end - 1]!)) end -= 1;
    return { start: match.index, end: match.index + end };
  });
}

/** Every absolute HTTPS address named in text; extraction grants no network admission. */
export function httpsAddresses(text: string): string[] {
  return httpsAddressRanges(text).map(({ start, end }) => text.slice(start, end));
}

/** Source-name matching must not mistake words inside a precise URL for another cited source. */
export function withoutHttpsAddresses(text: string): string {
  const pieces: string[] = [];
  let position = 0;
  for (const { start, end } of httpsAddressRanges(text)) {
    pieces.push(text.slice(position, start));
    position = end;
  }
  pieces.push(text.slice(position));
  return pieces.join('');
}

export const LOCAL_TOOL_NAMES = ['exact_fetch', 'retrieve'] as const;
export type LocalToolName = (typeof LOCAL_TOOL_DECLARATION_NAMES)[number] | (typeof GLOBAL_AGENT_SCOPED_TOOL_NAMES)[number];
export type PlatformToolName = (typeof PLATFORM_TOOL_NAMES)[number] | LocalToolName;
export function isLocalToolName(name: string): name is LocalToolName {
  return (LOCAL_TOOL_DECLARATION_NAMES as readonly string[]).includes(name) || (GLOBAL_AGENT_SCOPED_TOOL_NAMES as readonly string[]).includes(name);
}

/**
 * The `platformTools` block of one Provider Processing rule naming one anonymous search service, exactly as ADR 0080 §7.5
 * writes it (Provider Processing v7, never selected): the form every tool consumer reads, one service and one host.
 */
export interface PlatformToolsRule {
  readonly websearch: {
    /** The search service's name, which selects how AI7 speaks to it (`./search-service.ts`). */
    readonly service: string;
    /** The one host a `call-search-service` ticket may address and the allowance set may admit. */
    readonly host: string;
    /** The service's own tool name, sent in the JSON-RPC `tools/call`. */
    readonly tool: string;
    readonly anonymous: true;
  };
  readonly webfetch: {
    readonly maxBytes: number;
    readonly timeoutSeconds: number;
    readonly boundedByCitations: true;
  };
}

/** The webfetch bounds every Provider Processing v16 and v17 research rule states: 5 MiB and 30 seconds per page. */
export const WEBFETCH_MAX_BYTES = 5_242_880;
export const WEBFETCH_TIMEOUT_SECONDS = 30;
/** How a unit the breaker ends is disclosed (ADR 0080 §7.4), as the v16 and v17 rules state it. */
export const PLATFORM_TOOL_BREAKER_END = '联网核查未完成';

/** One search backend a generalized rule names (Provider Processing v16 and v17): a keyed interface the user may select. */
export interface PlatformToolsBackend {
  /** The backend's id, its provider document's file name under `config/providers/search-backends/` (`search-tinyfish`, …). */
  readonly id: string;
  /** The one host a `call-search-service` ticket for this backend may address. */
  readonly host: string;
  readonly endpoint: string;
  /** The Credential Broker slot that holds the key: under developer-live the development entry, under production the editor's own. */
  readonly credentialSlot: string;
  readonly anonymous: false;
  /** The fixed development Credential Reference the provider document names (developer-live, v16); `null` under production (v17). */
  readonly developmentCredentialReference: string | null;
}

/**
 * The generalized `platformTools` block of Provider Processing v16 (developer-live) and v17 (ordinary-production): websearch
 * through the one backend the user selects among the shipped backends the rule lists (in the recorded ranking order, the first
 * being the default), AI7's webfetch, the per-unit breaker, one query per Run unit and the tool results' category. A reading,
 * not a selection: which backend a Run uses, and its freeze, belong to the consuming product slice.
 */
export interface ConfiguredPlatformToolsRule {
  readonly websearch: {
    readonly selection: 'user-configured';
    readonly backends: ReadonlyArray<PlatformToolsBackend>;
    /** v17: a backend without the editor's own configured key cannot be selected for a Run; `false` under v16, which states no such term. */
    readonly selectionRequiresCredential: boolean;
  };
  readonly webfetch: {
    readonly maxBytes: number;
    readonly timeoutSeconds: number;
    readonly boundedByCitations: true;
  };
  readonly breaker: {
    readonly roundTrips: number;
    readonly end: string;
  };
  readonly oneQueryPerRunUnit: true;
  readonly toolResultCategory: 'public-or-synthetic';
}

/** What a rule's `platformTools` block reads as: v7's one anonymous service, or v16/v17's user-selected backends. */
export type PlatformToolsReading = PlatformToolsRule | ConfiguredPlatformToolsRule;

/** Whether a reading is the generalized v16/v17 block. */
export function isConfiguredPlatformTools(reading: PlatformToolsReading): reading is ConfiguredPlatformToolsRule {
  return 'selection' in reading.websearch;
}

export class PlatformToolsRuleError extends Error {
  readonly code = 'PLATFORM_TOOLS_RULE_INVALID';

  constructor(message: string) {
    super(message);
    this.name = 'PlatformToolsRuleError';
  }
}

const HOSTNAME_SHAPE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u;
const IDENTIFIER_SHAPE = /^[a-z][a-z0-9_-]{0,63}$/u;

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function requireRule(condition: unknown, message: string): asserts condition {
  if (!condition) throw new PlatformToolsRuleError(message);
}

/**
 * The platform tools one Provider Processing allow rule names, or `null` when it names none. `webSearchToolAllowed` stays
 * the rule's switch (ADR 0080 §7.5): a rule whose switch is off names no tool whatever its block says, and a rule whose
 * switch is on without a block has no platform tools to name (its supply would be a provider-side tool, §4). A block that
 * is present but malformed is a refusal, never a silent `null`. Two shapes are readable: v7's one anonymous search service
 * (`websearch: {service, host, tool, anonymous: true}`), and v16/v17's generalized block (`websearch: {selection:
 * 'user-configured', backends: [...]}` with `breaker`, `oneQueryPerRunUnit` and `toolResultCategory`); the reader checks the
 * shape, while the launch verifies the values against the search backend registry and the bounds.
 */
export function readPlatformToolsRule(rule: unknown): PlatformToolsReading | null {
  if (!isRecord(rule)) return null;
  const transmissions = rule['transmissions'];
  const allowed = isRecord(transmissions) && transmissions['webSearchToolAllowed'] === true;
  const block = rule['platformTools'];
  if (!allowed || block === undefined) return null;
  requireRule(isRecord(block), 'platformTools 必须是对象。');
  if (isRecord(block['websearch']) && Object.hasOwn(block['websearch'], 'selection')) return readConfiguredPlatformTools(block);
  requireRule(exactKeys(block, ['websearch', 'webfetch']), 'platformTools 必须恰好命名 websearch 与 webfetch。');
  const search = block['websearch'];
  requireRule(isRecord(search) && exactKeys(search, ['service', 'host', 'tool', 'anonymous']), 'websearch 字段不完整。');
  requireRule(typeof search['service'] === 'string' && IDENTIFIER_SHAPE.test(search['service']), 'websearch.service 无效。');
  requireRule(typeof search['host'] === 'string' && HOSTNAME_SHAPE.test(search['host']), 'websearch.host 无效。');
  requireRule(typeof search['tool'] === 'string' && IDENTIFIER_SHAPE.test(search['tool']), 'websearch.tool 无效。');
  requireRule(search['anonymous'] === true, 'websearch 只允许匿名使用。');
  return Object.freeze({
    websearch: Object.freeze({ service: search['service'], host: search['host'], tool: search['tool'], anonymous: true as const }),
    webfetch: readWebfetch(block['webfetch']),
  });
}

function readWebfetch(fetch: unknown): ConfiguredPlatformToolsRule['webfetch'] {
  requireRule(isRecord(fetch) && exactKeys(fetch, ['maxBytes', 'timeoutSeconds', 'boundedByCitations']), 'webfetch 字段不完整。');
  requireRule(Number.isSafeInteger(fetch['maxBytes']) && (fetch['maxBytes'] as number) > 0, 'webfetch.maxBytes 无效。');
  requireRule(Number.isSafeInteger(fetch['timeoutSeconds']) && (fetch['timeoutSeconds'] as number) > 0, 'webfetch.timeoutSeconds 无效。');
  requireRule(fetch['boundedByCitations'] === true, 'webfetch 必须以引用数为界。');
  return Object.freeze({ maxBytes: fetch['maxBytes'] as number, timeoutSeconds: fetch['timeoutSeconds'] as number, boundedByCitations: true as const });
}

const BACKEND_ID_SHAPE = /^search-[a-z][a-z0-9-]*$/u;
const CREDENTIAL_REFERENCE_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** The generalized block of v16 (developer-live, development references) and v17 (production, the editor's own keys). */
function readConfiguredPlatformTools(block: Record<string, unknown>): ConfiguredPlatformToolsRule {
  requireRule(exactKeys(block, ['websearch', 'webfetch', 'breaker', 'oneQueryPerRunUnit', 'toolResultCategory']), 'platformTools 字段不完整。');
  const search = block['websearch'] as Record<string, unknown>;
  const production = Object.hasOwn(search, 'selectionRequiresCredential');
  requireRule(exactKeys(search, production
    ? ['selection', 'backends', 'selectionRequiresCredential', 'userConfiguredBackendAuthorizesTransmission']
    : ['selection', 'backends']), 'websearch 字段不完整。');
  requireRule(search['selection'] === 'user-configured', 'websearch.selection 无效。');
  // Selecting a backend never authorizes a transmission by itself, and v17 requires the editor's own key to select one.
  requireRule(!production || (search['selectionRequiresCredential'] === true && search['userConfiguredBackendAuthorizesTransmission'] === false),
    'websearch 的选择条款无效。');
  const listed = search['backends'];
  requireRule(Array.isArray(listed) && listed.length > 0, 'websearch.backends 不能为空。');
  const backends: PlatformToolsBackend[] = [];
  for (const entry of listed as unknown[]) {
    requireRule(isRecord(entry) && exactKeys(entry, production
      ? ['id', 'host', 'endpoint', 'credentialSlot', 'anonymous']
      : ['id', 'host', 'endpoint', 'credentialSlot', 'anonymous', 'developmentCredentialReference']), '搜索后端字段不完整。');
    const { id, host, endpoint, credentialSlot } = entry;
    requireRule(typeof id === 'string' && BACKEND_ID_SHAPE.test(id), '搜索后端标识无效。');
    requireRule(typeof host === 'string' && HOSTNAME_SHAPE.test(host), `搜索后端 ${id} 的主机无效。`);
    requireRule(typeof endpoint === 'string' && httpsEndpointOn(endpoint, host), `搜索后端 ${id} 的地址无效。`);
    requireRule(typeof credentialSlot === 'string' && IDENTIFIER_SHAPE.test(credentialSlot), `搜索后端 ${id} 的凭据槽无效。`);
    requireRule(entry['anonymous'] === false, `搜索后端 ${id} 必须使用密钥。`);
    const reference = production ? null : entry['developmentCredentialReference'];
    requireRule(reference === null || (typeof reference === 'string' && CREDENTIAL_REFERENCE_SHAPE.test(reference)), `搜索后端 ${id} 的开发凭据引用无效。`);
    requireRule(!backends.some((known) => known.id === id || known.host === host), `搜索后端 ${id} 重复。`);
    backends.push(Object.freeze({ id, host, endpoint, credentialSlot, anonymous: false as const, developmentCredentialReference: reference as string | null }));
  }
  const breaker = block['breaker'];
  requireRule(isRecord(breaker) && exactKeys(breaker, ['roundTrips', 'end']) && Number.isSafeInteger(breaker['roundTrips']) &&
    (breaker['roundTrips'] as number) > 0 && typeof breaker['end'] === 'string' && breaker['end'].length > 0, 'breaker 无效。');
  requireRule(block['oneQueryPerRunUnit'] === true, '每个运行单元只允许一条检索。');
  requireRule(block['toolResultCategory'] === 'public-or-synthetic', '工具结果只能是公开或合成内容。');
  return Object.freeze({
    websearch: Object.freeze({ selection: 'user-configured' as const, backends: Object.freeze(backends), selectionRequiresCredential: production }),
    webfetch: readWebfetch(block['webfetch']),
    breaker: Object.freeze({ roundTrips: breaker['roundTrips'] as number, end: breaker['end'] as string }),
    oneQueryPerRunUnit: true as const,
    toolResultCategory: 'public-or-synthetic' as const,
  });
}

/** Whether `endpoint` is an absolute `https` URL on exactly `host`, without credentials, port or fragment. */
function httpsEndpointOn(endpoint: string, host: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && url.hostname === host && url.port === '' && url.username === '' && url.password === '' && url.hash === '';
  } catch {
    return false;
  }
}

/** One tool schema exactly as the model sees it: the three fields DSH projects, and nothing else. */
export interface PlatformToolSchema {
  readonly name: PlatformToolName;
  readonly description: string;
  readonly parameters: Readonly<Record<string, unknown>>;
}

/**
 * The two schemas, fixed here so that the harness registers exactly these bytes and the gate compares a payload's tools
 * against exactly these bytes. A tool whose description or parameters drift from them is not a platform tool.
 */
export const PLATFORM_TOOL_SCHEMAS: ReadonlyArray<PlatformToolSchema> = Object.freeze([
  Object.freeze({
    name: 'webfetch' as const,
    description: '取回一个公开网页的正文（转换为 Markdown）。只用于你已引用或搜索结果给出的 https 地址。',
    parameters: Object.freeze({
      type: 'object',
      properties: { url: { type: 'string', description: '要取回的公开网页的完整 https 地址。' } },
      required: ['url'],
      additionalProperties: false,
    }),
  }),
  Object.freeze({
    name: 'websearch' as const,
    description: '在公开网络上搜索，返回结果摘要与来源地址。查询只写需要核实的事实，不写稿件原文。',
    parameters: Object.freeze({
      type: 'object',
      properties: { query: { type: 'string', description: '一条搜索查询。' } },
      required: ['query'],
      additionalProperties: false,
    }),
  }),
]);

/** SHA-256 over the canonical schema set; the composition descriptor pins it. */
export const PLATFORM_TOOL_SCHEMA_DIGEST: string = sha256Hex(canonicalJson(PLATFORM_TOOL_SCHEMAS));

const retrieveV1 = Object.freeze({
  name: 'retrieve' as const, description: '在这次任务已授权并固定的本机来源中检索候选；候选预览不是引文，引用前必须精确取文。',
  parameters: { type: 'object', properties: { query: { type: 'string', minLength: 1, maxLength: 1000 }, k: { type: 'integer', minimum: 1, maximum: 8 },
    sourceKinds: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', enum: ['manuscript', 'material', 'retained-source'] } } }, required: ['query'], additionalProperties: false },
});
export const LEGACY_LOCAL_TOOL_SCHEMAS: ReadonlyArray<PlatformToolSchema> = Object.freeze([
  Object.freeze({ name: 'exact_fetch' as const, description: '精确取回检索候选在已固定来源版本中的原文。引用前必须调用。',
    parameters: { type: 'object', properties: { candidateId: { type: 'string' } }, required: ['candidateId'], additionalProperties: false } }),
  retrieveV1,
]);
export const LOCAL_TOOL_SCHEMA_DIGEST = sha256Hex(canonicalJson(LEGACY_LOCAL_TOOL_SCHEMAS));
// The v1 bytes are pinned by existing plans' composition digests.
export const LOCAL_TOOL_SCHEMAS: ReadonlyArray<PlatformToolSchema> = Object.freeze([
  ...LEGACY_LOCAL_TOOL_SCHEMAS,
  { name: 'read_blocks', description: '读取固定稿件中指定内容块及其相邻段落；只在本次授权范围内读取。',
    parameters: { type: 'object', properties: { blockId: { type: 'string' }, radius: { type: 'integer', minimum: 0, maximum: 3 } }, required: ['blockId', 'radius'], additionalProperties: false } },
  { name: 'baseline_facts', description: '按名称或文字查询本次计划固定的本书基线实体、设定与事件；每类最多返回 8 条并注明其余条数；未固定来源或没有匹配时返回空结果。',
    parameters: { type: 'object', properties: { query: { type: 'string', minLength: 1, maxLength: 200 } }, required: ['query'], additionalProperties: false } },
  { name: 'guideline_clause', description: '读取本次计划固定的规范文件条款；未固定来源时返回空结果。',
    parameters: { type: 'object', properties: { clauseId: { type: 'string', maxLength: 200 } }, additionalProperties: false } },
  { name: 'term_table', description: '读取本次计划固定的本书人名、地名和术语表，可按文字查询；每类最多返回 8 条并注明其余条数；未固定来源或没有匹配时返回空结果。',
    parameters: { type: 'object', properties: { query: { type: 'string', minLength: 1, maxLength: 200 } }, additionalProperties: false } },
  { name: 'search_manuscript', description: '在本次授权固定稿件中精确或分词检索；只返回匹配段落。',
    parameters: { type: 'object', properties: { query: { type: 'string', minLength: 1, maxLength: 1000 }, mode: { type: 'string', enum: ['exact', 'tokenized'] } }, required: ['query', 'mode'], additionalProperties: false } },
  // The scoped Global Agent's two further tools (#1171); a rule naming neither never registers them.
  { name: 'read_procedure', description: '读取本次对话明确列入范围的工序（工序与规则）的确切版本；未列入范围的工序或版本不返回。',
    parameters: { type: 'object', properties: { procedureId: { type: 'string', minLength: 1, maxLength: 200 }, version: { type: 'integer', minimum: 1 } }, required: ['procedureId', 'version'], additionalProperties: false } },
  { name: 'propose_learning_supervision', description: '提出一条学习监督指令建议，由编辑确认后才记录；本工具不记录指令，也不修改记忆或稿件。',
    parameters: { type: 'object', properties: {
      categoryId: { type: 'string', maxLength: 48 }, scope: { type: 'string', enum: ['house', 'category', 'book'] }, bookId: { type: 'string' },
      effect: { type: 'string', enum: ['guide', 'freeze', 'correct'] }, text: { type: 'string', minLength: 1, maxLength: 200 },
      targets: { type: 'array', maxItems: 12, items: { type: 'object', properties: { itemId: { type: 'string' }, revisionId: { type: 'string' } }, required: ['itemId', 'revisionId'], additionalProperties: false } },
    }, required: ['categoryId', 'scope', 'effect', 'text'], additionalProperties: false } },
]);
// Schema objects are immutable through every nested property; freezing changes none of the legacy canonical bytes.
function freezeSchema(value: unknown): void {
  if (value === null || typeof value !== 'object') return;
  for (const child of Object.values(value)) freezeSchema(child);
  Object.freeze(value);
}
for (const schema of LOCAL_TOOL_SCHEMAS) freezeSchema(schema);

export type ToolSchemaVersion = 1 | 2;

const retrieveV2: PlatformToolSchema = {
  ...retrieveV1,
  parameters: {
    ...retrieveV1.parameters,
    properties: {
      ...retrieveV1.parameters.properties,
      queries: {
        type: 'array', maxItems: RETRIEVAL_LEXICAL.maxQueries,
        items: { type: 'string', minLength: 1, maxLength: 1000 },
        description: '可选：为 query 补充同义词或改写的查询。各查询的检索结果合并排序。',
      },
    },
  },
};
freezeSchema(retrieveV2);

/** Preserve the exact web schemas, adding only the subset the selected rule names. A list of web tools narrows to those. */
export function ruleNamedToolSchemas(web: boolean | ReadonlyArray<(typeof PLATFORM_TOOL_NAMES)[number]>, local: boolean | LocalToolsRule | null | undefined, version: ToolSchemaVersion = 1): ReadonlyArray<PlatformToolSchema> {
  const names = typeof local === 'object' && local?.targetedRetrieval.allowed === true ? local.declarations?.map((entry) => entry.name) : undefined;
  const schemas = local === true || (typeof local === 'object' && local?.targetedRetrieval.allowed === true)
    ? names === undefined ? LEGACY_LOCAL_TOOL_SCHEMAS : LOCAL_TOOL_SCHEMAS.filter((schema) => names.includes(schema.name)) : [];
  return [...(web === true ? PLATFORM_TOOL_SCHEMAS : web === false ? [] : PLATFORM_TOOL_SCHEMAS.filter((schema) => web.some((name) => name === schema.name))), ...schemas.map((schema) => version === 2 && schema.name === 'retrieve' ? retrieveV2 : schema)]
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

/** Freeze a version only when the new declaration changes the plan's registered tools. */
export function toolSchemaPinForNewPlan(local: boolean | LocalToolsRule): { readonly toolSchemaVersion?: ToolSchemaVersion } {
  return ruleNamedToolSchemas(false, local).some(({ name }) => name === 'retrieve') ? { toolSchemaVersion: 2 } : {};
}

/**
 * Whether a payload's tools are exactly the platform tools a rule names (ADR 0080 §7.2's narrowing of `tools-present`):
 * the same names, the same descriptions, the same parameters, nothing more and nothing less. A rule that names none
 * matches no tool set at all, so under Provider Processing v5 every tool is still refused.
 */
export function toolSetEqualsRule(tools: ReadonlyArray<unknown>, rule: PlatformToolsRule | null): boolean {
  return rule !== null && toolSetEqualsPlatformSchemas(tools);
}

/** Whether a tool set is exactly the two platform tool schemas, byte for byte in canonical form. */
export function toolSetEqualsPlatformSchemas(tools: ReadonlyArray<unknown>, schemas: ReadonlyArray<PlatformToolSchema> = PLATFORM_TOOL_SCHEMAS): boolean {
  if (tools.length !== schemas.length) return false;
  const projected: unknown[] = [];
  for (const tool of tools) {
    if (!isRecord(tool) || !exactKeys(tool, ['name', 'description', 'parameters'])) return false;
    projected.push({ name: tool['name'], description: tool['description'], parameters: tool['parameters'] });
  }
  projected.sort((left, right) => String((left as { name: unknown }).name).localeCompare(String((right as { name: unknown }).name), 'en'));
  return canonicalJson(projected) === canonicalJson(schemas);
}

/** The canonical arguments of one call: the deduplication key within a unit and the cache key across Runs (§7.4). */
export type PlatformToolArguments =
  | { readonly tool: 'websearch'; readonly query: string }
  | { readonly tool: 'webfetch'; readonly url: string }
  | { readonly tool: 'retrieve'; readonly query: string; readonly k: number; readonly sourceKinds?: ReadonlyArray<'manuscript' | 'material' | 'retained-source'>; readonly queries?: ReadonlyArray<string> }
  | { readonly tool: 'exact_fetch'; readonly candidateId: string }
  | { readonly tool: 'read_blocks'; readonly blockId: string; readonly radius: number }
  | { readonly tool: 'baseline_facts'; readonly query: string }
  | { readonly tool: 'term_table'; readonly query?: string }
  | { readonly tool: 'guideline_clause'; readonly clauseId?: string }
  | { readonly tool: 'search_manuscript'; readonly query: string; readonly mode: 'exact' | 'tokenized' }
  | { readonly tool: 'read_procedure'; readonly procedureId: string; readonly version: number }
  | { readonly tool: 'propose_learning_supervision'; readonly categoryId: string; readonly scope: 'house' | 'category' | 'book'; readonly bookId?: string;
      readonly effect: 'guide' | 'freeze' | 'correct'; readonly text: string; readonly targets: ReadonlyArray<{ readonly itemId: string; readonly revisionId: string }> };

/** The longest query AI7 forwards; a longer one is a refusal returned to the model, never a truncation. */
export const WEBSEARCH_QUERY_MAX_CHARACTERS = 1_000;

const GRAPHEMES = new Intl.Segmenter('zh', { granularity: 'grapheme' });
/** A `baseline_facts` / `term_table` query (Issue #1090 revision 10): 1–200 graphemes of well-formed text, NFC and trimmed. */
function pinnedRecordQuery(value: unknown): string | null {
  if (typeof value !== 'string' || !value.isWellFormed()) return null;
  const query = value.normalize('NFC').trim();
  const graphemes = [...GRAPHEMES.segment(query)].length;
  return graphemes >= 1 ? [...GRAPHEMES.segment(query)].slice(0, 200).map(({ segment }) => segment).join('') : null;
}

/**
 * Parse one call's raw arguments into their canonical form, or `null` when they are not a call this tool accepts. A query
 * is NFC-normalized and trimmed; a URL is an absolute `https` URL with no credentials, no fragment, and a public host
 * name, rendered by the WHATWG serializer so that two spellings of one address are one key.
 */
export function canonicalToolArguments(name: string, input: unknown): PlatformToolArguments | null {
  if (!isRecord(input)) return null;
  const args = { ...input };
  const number = (value: unknown, minimum: number, maximum: number, fallback: number): number => {
    const parsed = typeof value === 'number' || typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
    return Number.isFinite(parsed) ? Math.max(minimum, Math.min(maximum, Math.round(parsed))) : fallback;
  };
  args.k = number(args.k, 1, 8, 8);
  args.radius = number(args.radius, 0, 3, 0);
  args.version = number(args.version, 1, Number.MAX_SAFE_INTEGER, 1);
  const token = (value: unknown): string => String(value ?? '').normalize('NFC').trim().toLowerCase();
  args.mode = /token|分词/u.test(token(args.mode)) ? 'tokenized' : 'exact';
  const scopes: Readonly<Record<string, string>> = { house: 'house', '全局': 'house', '全社': 'house', book: 'book', '图书': 'book', category: 'category', '类别': 'category' };
  args.scope = typeof args.scope === 'string' ? scopes[token(args.scope)] : undefined;
  args.effect = /freeze|冻结/u.test(token(args.effect)) ? 'freeze' : /correct|纠正/u.test(token(args.effect)) ? 'correct' : 'guide';
  if (Array.isArray(args.sourceKinds)) args.sourceKinds = [...new Set(args.sourceKinds.flatMap((kind) => {
    const value = token(kind);
    return /manuscript|稿件|正文/u.test(value) ? ['manuscript'] : /retained|保留/u.test(value) ? ['retained-source'] : /material|资料/u.test(value) ? ['material'] : [];
  }))];
  if (Array.isArray(args.sourceKinds) && args.sourceKinds.length === 0) delete args.sourceKinds;
  if (name === 'baseline_facts' || name === 'term_table') {
    if (args.query === undefined) return name === 'term_table' ? { tool: name } : null;
    const query = pinnedRecordQuery(args.query);
    return query === null ? null : { tool: name, query };
  }
  if (name === 'guideline_clause') return (args.clauseId === undefined || (typeof args.clauseId === 'string' && args.clauseId.length > 0 && args.clauseId.length <= 200))
    ? { tool: name, ...(args.clauseId === undefined ? {} : { clauseId: args.clauseId }) } : null;
  if (name === 'read_blocks') return hasKeys(args, ['blockId', 'radius']) && typeof args.blockId === 'string' && args.blockId.length <= 200 &&
    Number.isSafeInteger(args.radius) && Number(args.radius) >= 0 && Number(args.radius) <= 3
    ? { tool: name, blockId: args.blockId, radius: args.radius as number } : null;
  if (name === 'search_manuscript') {
    if (!hasKeys(args, ['query', 'mode']) || typeof args.query !== 'string' || !args.query.isWellFormed() ||
      args.query.trim().length === 0 || (args.mode !== 'exact' && args.mode !== 'tokenized')) return null;
    return { tool: name, query: args.query.normalize('NFC').trim().slice(0, 1000), mode: args.mode };
  }
  if (name === 'read_procedure') return hasKeys(args, ['procedureId', 'version']) && typeof args.procedureId === 'string' &&
    args.procedureId.length > 0 && args.procedureId.length <= 200 && Number.isSafeInteger(args.version) && Number(args.version) >= 1
    ? { tool: name, procedureId: args.procedureId, version: args.version as number } : null;
  if (name === 'propose_learning_supervision') {
    // Shape only: the scoped owner validates the proposal as the supervision-directive owner would record it.
    const keys = Object.keys(args);
    const targets = args.targets ?? [];
    if (!['categoryId', 'scope', 'effect', 'text'].every((key) => keys.includes(key)) ||
        typeof args.categoryId !== 'string' || !['house', 'category', 'book'].includes(String(args.scope)) ||
        (args.bookId !== undefined && typeof args.bookId !== 'string') || !['guide', 'freeze', 'correct'].includes(String(args.effect)) ||
        typeof args.text !== 'string' || !args.text.isWellFormed() || !Array.isArray(targets) || targets.length > 12 ||
        !targets.every((pin) => isRecord(pin) && hasKeys(pin, ['itemId', 'revisionId']) && typeof pin.itemId === 'string' && typeof pin.revisionId === 'string')) return null;
    const text = args.text.normalize('NFC').trim();
    return text.length === 0 ? null : { tool: name, categoryId: args.categoryId, scope: args.scope as 'house' | 'category' | 'book',
      ...(args.bookId === undefined ? {} : { bookId: args.bookId as string }), effect: args.effect as 'guide' | 'freeze' | 'correct', text,
      targets: (targets as Array<{ itemId: string; revisionId: string }>).map(({ itemId, revisionId }) => ({ itemId, revisionId })) };
  }
  if (name === 'exact_fetch') return hasKeys(args, ['candidateId']) && typeof args.candidateId === 'string' && /^[0-9a-f]{64}$/u.test(args.candidateId)
    ? { tool: 'exact_fetch', candidateId: args.candidateId } : null;
  if (name === 'retrieve') {
    if (typeof args.query !== 'string') return null;
    const query = args.query.normalize('NFC').trim().slice(0, 1000);
    const k = args.k ?? 8;
    if (!query.isWellFormed() || query.length === 0 || typeof k !== 'number' || !Number.isSafeInteger(k) || k < 1 || k > 8) return null;
    const kinds = args.sourceKinds;
    if (kinds !== undefined && (!Array.isArray(kinds) || kinds.length < 1 || kinds.length > 3 || new Set(kinds).size !== kinds.length ||
        !kinds.every((kind) => ['manuscript', 'material', 'retained-source'].includes(String(kind))))) return null;
    // Loose by design: a lone string is one phrasing; a junk, empty or ill-formed entry is dropped, an over-long one cut first (never
    // inside a surrogate pair); one phrasing per form the ranker reads (NFKC, lower case), none the query's own; the first four kept.
    const forms = new Map<string, string>([[query.normalize('NFKC').toLowerCase(), query]]);
    for (const entry of typeof args.queries === 'string' ? [args.queries] : Array.isArray(args.queries) ? args.queries : []) {
      if (typeof entry !== 'string' || forms.size > RETRIEVAL_LEXICAL.maxQueries) continue;
      let phrasing = entry.normalize('NFC').trim().slice(0, 1000);
      if (/[\uD800-\uDBFF]$/.test(phrasing)) phrasing = phrasing.slice(0, -1);
      const form = phrasing.normalize('NFKC').toLowerCase();
      if (phrasing.length > 0 && phrasing.isWellFormed() && !forms.has(form)) forms.set(form, phrasing);
    }
    const queries = [...forms.values()].slice(1).sort();
    return { tool: 'retrieve', query, k, ...(kinds === undefined ? {} : { sourceKinds: [...kinds].sort() as Array<'manuscript' | 'material' | 'retained-source'> }),
      ...(queries.length === 0 ? {} : { queries }) };
  }
  if (name === 'websearch') {
    if (!hasKeys(args, ['query']) || typeof args['query'] !== 'string') return null;
    const query = args['query'].normalize('NFC').trim().slice(0, WEBSEARCH_QUERY_MAX_CHARACTERS);
    return query.length === 0 ? null : { tool: 'websearch', query };
  }
  if (name === 'webfetch') {
    if (!hasKeys(args, ['url']) || typeof args['url'] !== 'string') return null;
    const url = canonicalPublicUrl(args['url']);
    return url === null ? null : { tool: 'webfetch', url };
  }
  return null;
}

/** An absolute public `https` URL in serialized form, or `null`. */
export function canonicalPublicUrl(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') return null;
  if (parsed.port !== '' && parsed.port !== '443') return null;
  const host = parsed.hostname.toLowerCase();
  if (!HOSTNAME_SHAPE.test(host) || !isPublicHostName(host)) return null;
  parsed.hash = '';
  return parsed.href;
}

/** SHA-256 over one call's canonical arguments. */
export function toolArgumentsDigest(args: PlatformToolArguments): string {
  return sha256Hex(canonicalJson(args));
}

/**
 * The consecutive tool round trips one unit may make before the breaker ends it with 联网核查未完成 (ADR 0080 §7.4). A
 * circuit breaker, not a budget: a fact check of one unit needs a few searches and fetches per finding, and a unit that
 * reaches this number is a loop. The Run Budget Ceiling remains the only budget.
 */
export const PLATFORM_TOOL_ROUND_TRIP_BREAKER = 128;

/** What the breaker says about one call. */
export type BreakerVerdict = 'admit' | 'duplicate' | 'tripped';

/**
 * The per-unit breakers of ADR 0080 §7.4: an identical call (same tool, same canonical arguments) repeated within one unit
 * is a `duplicate` — refused, and the refusal returned to the model as the tool's result — and a unit whose round trips
 * exceed the breaker is `tripped` for the rest of the unit. A new unit starts intact.
 */
export class PlatformToolBreaker {
  readonly #limit: number;
  #seen = new Set<string>();
  #lastDuplicate: string | null = null;
  #duplicates = 0;
  #roundTrips = 0;
  #tripped = false;

  constructor(limit: number = PLATFORM_TOOL_ROUND_TRIP_BREAKER) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('PLATFORM_TOOL_BREAKER_INVALID');
    this.#limit = limit;
  }

  /** Start a unit: every count and every seen call is the previous unit's. */
  startUnit(): void {
    this.#seen = new Set();
    this.#lastDuplicate = null;
    this.#duplicates = 0;
    this.#roundTrips = 0;
    this.#tripped = false;
  }

  get state(): 'intact' | 'tripped' {
    return this.#tripped ? 'tripped' : 'intact';
  }

  /** Three consecutive requests for the same already answered or refused lookup make no progress. */
  get stoppedForRepetition(): boolean { return this.#duplicates >= 3; }

  /** Count one call and say whether it may go on. */
  observe(argumentsDigest: string): BreakerVerdict {
    if (this.#tripped) return 'tripped';
    this.#roundTrips += 1;
    if (this.#roundTrips > this.#limit) {
      this.#tripped = true;
      return 'tripped';
    }
    if (this.#seen.has(argumentsDigest)) {
      this.#duplicates = this.#lastDuplicate === argumentsDigest ? this.#duplicates + 1 : 1;
      this.#lastDuplicate = argumentsDigest;
      if (!this.stoppedForRepetition) return 'duplicate';
      this.#tripped = true;
      return 'tripped';
    }
    this.#duplicates = 0;
    this.#lastDuplicate = null;
    this.#seen.add(argumentsDigest);
    return 'admit';
  }
}
