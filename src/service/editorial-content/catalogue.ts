import manifest from './zh-CN/manifest.json' with { type: 'json' };
import k01 from './zh-CN/K01/1/content.json' with { type: 'json' };
import k01Checks from './zh-CN/K01/1/checks.json' with { type: 'json' };
import k02 from './zh-CN/K02/1/content.json' with { type: 'json' };
import k02Checks from './zh-CN/K02/1/checks.json' with { type: 'json' };
import k03 from './zh-CN/K03/1/content.json' with { type: 'json' };
import k03Checks from './zh-CN/K03/1/checks.json' with { type: 'json' };
import k04 from './zh-CN/K04/1/content.json' with { type: 'json' };
import k04Checks from './zh-CN/K04/1/checks.json' with { type: 'json' };
import k05 from './zh-CN/K05/1/content.json' with { type: 'json' };
import k05Checks from './zh-CN/K05/1/checks.json' with { type: 'json' };
import { EDITORIAL_CONTENT_GROUP_IDS, type ContentGap, type ContentGapCode, type ContentRuleLimit, type ContentSourceRecord,
  type DeliveryTemplate, type EditorialContentGroupId } from '../../shared/protocol/editorial-content.js';
import { canonicalJson, hasExactKeys, isRecord, sha256Hex } from '../analysis/canonical.js';

/** The interpreter's own number. A group names the engines it was written for. */
export const EDITORIAL_CONTENT_ENGINE = 1;

/** What this program can run, and the most each may ever do. Content can ask for less, never for more. */
export const CONTENT_PREDICATES: Readonly<Record<string, { readonly groupId: EditorialContentGroupId; readonly limit: ContentRuleLimit }>> = {
  'same-speaker-usage': { groupId: 'K01', limit: 'guard' },
  'repeated-separator': { groupId: 'K02', limit: 'batch' },
  'split-term': { groupId: 'K02', limit: 'single' },
  'table-form': { groupId: 'K02', limit: 'advisory' },
  'peer-number-forms': { groupId: 'K02', limit: 'advisory' },
  'knowledge-order': { groupId: 'K03', limit: 'advisory' },
  'strongest-counterexample': { groupId: 'K03', limit: 'advisory' },
  'proposition-evidence': { groupId: 'K04', limit: 'advisory' },
  'delivery-fields': { groupId: 'K05', limit: 'guard' },
};

export class EditorialContentError extends Error {
  constructor(readonly code: string, message: string, readonly gaps: readonly ContentGap[] = []) { super(message); this.name = 'EditorialContentError'; }
}

export interface ContentRule {
  readonly id: string; readonly version: number; readonly title: string; readonly predicate: string; readonly limit: ContentRuleLimit;
  readonly applies: string; readonly exclusions: readonly string[]; readonly params: Readonly<Record<string, unknown>>;
}
export interface ContentMethod { readonly id: string; readonly title: string; readonly rules: readonly string[]; readonly steps: readonly string[] }
export type ContentTemplate = Pick<DeliveryTemplate, 'version' | 'view' | 'audience' | 'title' | 'fields' | 'limits'> & { readonly id: string; readonly rules: readonly string[] };
export interface ContentCase extends Readonly<Record<string, unknown>> { readonly id: string; readonly rule: string; readonly kind: 'positive' | 'negative' }

export interface ContentGroup {
  readonly groupId: EditorialContentGroupId; readonly version: number; readonly title: string; readonly digest: string;
  readonly enabledByDefault: boolean; readonly applicability: string; readonly exceptions: readonly string[];
  readonly requires: readonly { readonly groupId: EditorialContentGroupId; readonly version: number }[];
  readonly files: readonly { readonly path: string; readonly digest: string }[];
  readonly rules: readonly ContentRule[]; readonly methods: readonly ContentMethod[]; readonly templates: readonly ContentTemplate[];
  readonly cases: readonly ContentCase[];
  /** Why this version cannot be used at all. Choices and dependencies are judged later, where they are known. */
  readonly gaps: readonly ContentGap[];
}
export interface ContentCatalogue { readonly groups: readonly ContentGroup[]; readonly sources: readonly ContentSourceRecord[] }

/**
 * Where content came from. Only the program names its own files `embedded`: they are part of the build and reviewed with it.
 * Everything else is a package, and a package needs a signature. No signature format has been agreed, so every package waits.
 */
export interface ContentCarrier {
  readonly kind: 'embedded' | 'package';
  readonly manifest: unknown;
  readonly files: Readonly<Record<string, unknown>>;
}

/** The digest of one content file: its value in the one canonical form, so line endings and a bundler change nothing. */
export function contentDigest(value: unknown): string { return sha256Hex(canonicalJson(value)); }

export function embeddedCarrier(): ContentCarrier {
  return { kind: 'embedded', manifest, files: {
    'K01/1/content.json': k01, 'K01/1/checks.json': k01Checks, 'K02/1/content.json': k02, 'K02/1/checks.json': k02Checks,
    'K03/1/content.json': k03, 'K03/1/checks.json': k03Checks, 'K04/1/content.json': k04, 'K04/1/checks.json': k04Checks,
    'K05/1/content.json': k05, 'K05/1/checks.json': k05Checks,
  } };
}

const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.isWellFormed();
const texts = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every(text);
const version = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 1;
const groupId = (value: unknown): value is EditorialContentGroupId => EDITORIAL_CONTENT_GROUP_IDS.some((id) => id === value);
const LIMIT_ORDER: readonly ContentRuleLimit[] = ['advisory', 'single', 'batch'];

function validRule(value: unknown, owner: EditorialContentGroupId): value is ContentRule {
  if (!isRecord(value) || !hasExactKeys(value, ['id', 'version', 'title', 'predicate', 'limit', 'applies', 'exclusions', 'params']) || !text(value.id) ||
      !version(value.version) || !text(value.title) || !text(value.applies) || !texts(value.exclusions) || !isRecord(value.params) || typeof value.predicate !== 'string') return false;
  const known = Object.hasOwn(CONTENT_PREDICATES, value.predicate) ? CONTENT_PREDICATES[value.predicate] : undefined;
  if (known === undefined || known.groupId !== owner) return false;
  return known.limit === 'guard' ? value.limit === 'guard'
    : LIMIT_ORDER.includes(value.limit as ContentRuleLimit) && LIMIT_ORDER.indexOf(value.limit as ContentRuleLimit) <= LIMIT_ORDER.indexOf(known.limit);
}
function validMethod(value: unknown): value is ContentMethod {
  return isRecord(value) && hasExactKeys(value, ['id', 'title', 'rules', 'steps']) && text(value.id) && text(value.title) && texts(value.rules) && texts(value.steps) && value.steps.length > 0;
}
function validTemplate(value: unknown): value is ContentTemplate {
  return isRecord(value) && hasExactKeys(value, ['id', 'version', 'view', 'audience', 'title', 'rules', 'fields', 'limits']) && text(value.id) && version(value.version) && text(value.title) &&
    ['initial-review', 'chapter-edit', 'final-proof', 'returned-work'].includes(String(value.view)) && ['internal', 'author'].includes(String(value.audience)) &&
    texts(value.rules) && texts(value.limits) && Array.isArray(value.fields) && value.fields.length > 0 && value.fields.every((field) => isRecord(field) &&
      hasExactKeys(field, ['key', 'label', 'required', 'kind']) && text(field.key) && text(field.label) && typeof field.required === 'boolean' && ['text', 'excerpt', 'place', 'list'].includes(String(field.kind)));
}
function validCase(value: unknown): value is ContentCase {
  return isRecord(value) && text(value.id) && text(value.rule) && (value.kind === 'positive' || value.kind === 'negative') && isRecord(value.expect);
}

const GAP_WORDS: Partial<Record<ContentGapCode, string>> = {
  DESIGN_ONLY: '只有设计说明，没有可以运行的内容。',
  FILE_KIND_REFUSED: '带有规则与文字以外的文件，不予使用。',
  FILE_MISSING: '缺少登记的文件。',
  FILE_UNDECLARED: '含有没有登记的文件。',
  DIGEST_MISMATCH: '文件内容与登记的不一致。',
  RIGHTS_MISSING: '没有写明来源和使用权利的依据。',
  SIGNATURE_MISSING: '没有可以核验的签名；签名格式尚未确定，外部内容包暂不使用。',
  ENGINE_INCOMPATIBLE: '不适用于这一版程序。',
  CONTENT_INVALID: '内容格式不正确。',
  REFERENCE_BROKEN: '引用了不存在的规则，或缺少正例、反例。',
};
export function contentGap(code: ContentGapCode, group: EditorialContentGroupId | null, message = GAP_WORDS[code]!, ruleId: string | null = null): ContentGap {
  return { code, groupId: group, ruleId, message: group === null ? message : `${group}：${message}` };
}

function readGroup(entry: Record<string, unknown>, id: EditorialContentGroupId, carrier: ContentCarrier): ContentGroup {
  const gaps: ContentGap[] = [];
  const miss = (code: ContentGapCode): void => { if (!gaps.some((gap) => gap.code === code)) gaps.push(contentGap(code, id)); };
  const own = Number(entry.version);
  const prefix = `${id}/${own}/`;
  const declared = isRecord(entry.files) ? entry.files : {};
  const paths = Object.keys(declared).sort();
  if (entry.status !== 'executable') miss('DESIGN_ONLY');
  if (paths.some((path) => !path.startsWith(prefix) || !path.endsWith('.json'))) miss('FILE_KIND_REFUSED');
  const rights = entry.rights;
  if (!isRecord(rights) || !text(rights.origin) || !text(rights.statement) || !texts(rights.evidence) || rights.evidence.length === 0) miss('RIGHTS_MISSING');
  if (carrier.kind !== 'embedded') miss('SIGNATURE_MISSING');
  for (const path of paths) {
    if (!Object.hasOwn(carrier.files, path)) miss('FILE_MISSING');
    else if (contentDigest(carrier.files[path]) !== declared[path]) miss('DIGEST_MISMATCH');
  }
  if (Object.keys(carrier.files).some((path) => path.startsWith(prefix) && !Object.hasOwn(declared, path))) miss('FILE_UNDECLARED');
  const engine = entry.engine;
  if (!isRecord(engine) || !version(engine.from) || !version(engine.to) || engine.from > EDITORIAL_CONTENT_ENGINE || engine.to < EDITORIAL_CONTENT_ENGINE) miss('ENGINE_INCOMPATIBLE');

  const content = carrier.files[`${prefix}content.json`];
  const checks = carrier.files[`${prefix}checks.json`];
  const requires = Array.isArray(entry.requires) && entry.requires.every((need) => isRecord(need) && groupId(need.id) && version(need.version))
    ? (entry.requires as { id: EditorialContentGroupId; version: number }[]).map((need) => ({ groupId: need.id, version: need.version })) : null;
  const read = isRecord(content) && content.schema === 'ai7.editorial-content.group/1' && isRecord(checks) && checks.schema === 'ai7.editorial-content.checks/1' &&
    Array.isArray(content.rules) && content.rules.length > 0 && content.rules.every((rule) => validRule(rule, id)) && Array.isArray(content.methods) && content.methods.every(validMethod) &&
    Array.isArray(content.templates) && content.templates.every(validTemplate) && Array.isArray(checks.cases) && checks.cases.every(validCase)
    ? { rules: content.rules as readonly ContentRule[], methods: content.methods as readonly ContentMethod[], templates: content.templates as readonly ContentTemplate[], cases: checks.cases as readonly ContentCase[] }
    : null;
  if (read === null || requires === null || !text(entry.title) || !text(entry.applicability) || !texts(entry.exceptions) || typeof entry.enabledByDefault !== 'boolean') miss('CONTENT_INVALID');
  if (read !== null) {
    const ids = read.rules.map((rule) => rule.id);
    const cited = [...read.methods, ...read.templates].flatMap((item) => item.rules).concat(read.cases.map((item) => item.rule));
    if (new Set(ids).size !== ids.length || cited.some((rule) => !ids.includes(rule)) ||
        ids.some((rule) => (['positive', 'negative'] as const).some((kind) => !read.cases.some((item) => item.rule === rule && item.kind === kind)))) miss('REFERENCE_BROKEN');
  }
  return {
    groupId: id, version: own, title: text(entry.title) ? entry.title : id, digest: contentDigest(entry), enabledByDefault: entry.enabledByDefault === true,
    applicability: text(entry.applicability) ? entry.applicability : '', exceptions: texts(entry.exceptions) ? entry.exceptions : [], requires: requires ?? [],
    files: paths.map((path) => ({ path, digest: String(declared[path]) })), rules: read?.rules ?? [], methods: read?.methods ?? [], templates: read?.templates ?? [], cases: read?.cases ?? [], gaps,
  };
}

/** Read one carrier. A group that fails is kept with its reasons, so the editor sees what is missing instead of a shorter list. */
export function readContentCatalogue(carrier: ContentCarrier): ContentCatalogue {
  const record = carrier.manifest;
  if (!isRecord(record) || record.schema !== 'ai7.editorial-content.manifest/1' || record.language !== 'zh-CN' || !Array.isArray(record.groups) || !Array.isArray(record.sources)) {
    throw new EditorialContentError('EDITORIAL_CONTENT_MANIFEST_INVALID', '内置内容清单无法读取，没有启用任何内容。');
  }
  const groups: ContentGroup[] = [];
  for (const entry of record.groups) {
    if (!isRecord(entry) || !groupId(entry.id) || !version(entry.version) || groups.some((group) => group.groupId === entry.id && group.version === entry.version)) {
      throw new EditorialContentError('EDITORIAL_CONTENT_MANIFEST_INVALID', '内置内容清单有重复或无法辨认的条目，没有启用任何内容。');
    }
    groups.push(readGroup(entry, entry.id, carrier));
  }
  const sources = record.sources.map((source): ContentSourceRecord => {
    if (!isRecord(source) || !text(source.key) || !text(source.title) || !text(source.edition) || !texts(source.facts) || !texts(source.gaps)) {
      throw new EditorialContentError('EDITORIAL_CONTENT_MANIFEST_INVALID', '内置内容清单的来源记录无法读取，没有启用任何内容。');
    }
    // A record of facts never clears itself: it stays uncleared while any gap is named.
    return { key: source.key, title: source.title, edition: source.edition, facts: source.facts, gaps: source.gaps, cleared: carrier.kind === 'embedded' && source.gaps.length === 0 };
  });
  return { groups, sources };
}

let embedded: ContentCatalogue | undefined;
export function embeddedCatalogue(): ContentCatalogue { return embedded ??= readContentCatalogue(embeddedCarrier()); }

/** The groups whose requirements form a circle, through the chosen versions. */
export function contentCycles(groups: readonly ContentGroup[]): ReadonlySet<EditorialContentGroupId> {
  const needs = new Map(groups.map((group) => [group.groupId, group.requires.map((need) => need.groupId)]));
  const reaches = (from: EditorialContentGroupId, target: EditorialContentGroupId, seen = new Set<EditorialContentGroupId>()): boolean =>
    (needs.get(from) ?? []).some((next) => next === target || !seen.has(next) && reaches(next, target, seen.add(next)));
  return new Set(groups.filter((group) => reaches(group.groupId, group.groupId)).map((group) => group.groupId));
}
