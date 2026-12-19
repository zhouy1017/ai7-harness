import type { LocalCheckOptions, ProcedureDefinitionPin, ProcedureDefinitionDocument } from '../../../shared/protocol/procedures.js';
import { validateProcedureEdit } from '../../procedures/editable.js';
import { BLOCK_ID_PATTERN, canonicalJson, hasExactKeys, isRecord, sha256Hex } from '../../analysis/canonical.js';
import { graphemeCount } from '../../analysis/factual-review-contract.js';
import { LOCAL_CHECK_PROCEDURE, LOCAL_RULE_IDS, LOCAL_RULE_IDS_V2, TABLE_RULE_IDS } from './rules.js';
import type { HouseWordListDocument, HouseWordListPin } from '../../../shared/protocol/house-word-list.js';
import { validateHouseWordListSnapshot } from '../house-word-list.js';
import { localRuleHistory } from './local-rule-history.js';
import { localCheckProcedureDefinition, localCheckProcedureDefinitionV2, localCheckProcedureDefinitionV3 } from '../../procedures/preinstalled.js';
import { validLocalTables } from '../../../shared/protocol/deterministic.js';

import { validLibraryPins, type LibraryPin } from './library-check.js';

export const LOCAL_PLAN_SCHEMA = 'ai7.review.local-plan/1' as const;
export const LOCAL_PLAN_SCHEMA_V2 = 'ai7.review.local-plan/2' as const;
export interface LocalCheckBlock { readonly blockId: string; readonly position: number; readonly text: string }
export interface LocalCheckSource {
  readonly manuscriptId: string; readonly branchId: string; readonly revisionId: string;
  readonly journalSequence: number; readonly workingDigest: string;
}
export interface LocalCheckPlan {
  readonly schema: typeof LOCAL_PLAN_SCHEMA;
  readonly procedure: ProcedureDefinitionPin;
  readonly rules: readonly { readonly id: string; readonly version: number }[];
  readonly source: LocalCheckSource;
  /** Exact per-Book import boundary, so copied historical authorization cannot run in its destination. */
  readonly bookImportId: string | null;
  readonly scope: 'whole' | 'chapters' | 'selection';
  readonly options: LocalCheckOptions;
  readonly blocks: readonly LocalCheckBlock[];
  readonly digest: string;
}
export interface LocalCheckPlanV2 extends Omit<LocalCheckPlan, 'schema' | 'rules'> {
  readonly schema: typeof LOCAL_PLAN_SCHEMA_V2;
  readonly rules: readonly { readonly id: string; readonly version: number }[];
  readonly grammarVersion: 1; readonly exclusionVersion: 1;
  readonly houseWordList: { readonly pin: HouseWordListPin; readonly document: HouseWordListDocument };
}
export interface LocalCheckPlanV3 extends Omit<LocalCheckPlanV2, 'schema' | 'houseWordList'> {
  readonly schema: 'ai7.review.local-plan/3';
  readonly standardTableVersion: 1;
  readonly houseWordList: LocalCheckPlanV2['houseWordList'] | null;
}
export interface LocalCheckPlanV4 extends Omit<LocalCheckPlanV3, 'schema'> {
  readonly schema: 'ai7.review.local-plan/4';
  readonly procedureDefinition: ProcedureDefinitionDocument;
}
export interface LocalCheckPlanV5 extends Omit<LocalCheckPlanV4, 'schema' | 'standardTableVersion'> {
  readonly schema: 'ai7.review.local-plan/5';
  readonly standardTables: readonly LibraryPin[];
}
export interface LocalCheckPlanV6 extends Omit<LocalCheckPlanV5, 'schema'> {
  readonly schema: 'ai7.review.local-plan/6';
}
export type LocalCheckTablePlan = LocalCheckPlanV3 | LocalCheckPlanV4 | LocalCheckPlanV5 | LocalCheckPlanV6;
function ruleVersion(schema: unknown, id: string) {
  return schema === 'ai7.review.local-plan/5' && ['C01', 'C02', 'V01'].includes(id) ? 2 : 1;
}
export type AnyLocalCheckPlan = LocalCheckPlan | LocalCheckPlanV2 | LocalCheckTablePlan;
export function isLocalTablePlan(plan: AnyLocalCheckPlan): plan is LocalCheckTablePlan {
  return plan.schema === 'ai7.review.local-plan/3' || plan.schema === 'ai7.review.local-plan/4' || 'standardTables' in plan;
}
export class LocalCheckError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'LocalCheckError'; }
}
function requireLocal(condition: unknown): asserts condition {
  if (!condition) throw new LocalCheckError('LOCAL_PLAN_INVALID', '本地检查计划或输入无效；请重新准备。');
}
export function validLocalOptions(value: unknown): value is LocalCheckOptions {
  if (!isRecord(value) || !hasExactKeys(value, ['punctuation', 'numerals', 'publication', 'numeralRules', 'numeralsConfirmed', 'excludedRanges', 'doubledEllipsisBlockIds', ...(value.tables === undefined ? [] : ['tables'])]) ||
      value.tables !== undefined && !validLocalTables(value.tables)) return false;
  return ['chinese-prose', 'off'].includes(String(value.punctuation)) && ['off', 'national-standard', 'editor-convention'].includes(String(value.numerals)) &&
    ['within-scope', 'literary', 'reprinted-classic', 'unknown'].includes(String(value.publication)) && typeof value.numeralsConfirmed === 'boolean' &&
    Array.isArray(value.numeralRules) && value.numeralRules.length <= 2 && new Set(value.numeralRules).size === value.numeralRules.length && value.numeralRules.every((id) => id === 'N01' || id === 'N02') &&
    (value.numerals === 'off' ? value.numeralRules.length === 0 && value.numeralsConfirmed === false : value.numeralsConfirmed && value.numeralRules.length > 0) &&
    Array.isArray(value.excludedRanges) && value.excludedRanges.length <= 256 && value.excludedRanges.every((range) => isRecord(range) && hasExactKeys(range, ['blockId', 'from', 'to', 'reason']) &&
      typeof range.blockId === 'string' && BLOCK_ID_PATTERN.test(range.blockId) && Number.isSafeInteger(range.from) && Number.isSafeInteger(range.to) && Number(range.from) >= 0 && Number(range.to) > Number(range.from) && (range.reason === 'foreign' || range.reason === 'technical')) &&
    Array.isArray(value.doubledEllipsisBlockIds) && value.doubledEllipsisBlockIds.length <= 256 && new Set(value.doubledEllipsisBlockIds).size === value.doubledEllipsisBlockIds.length &&
    value.doubledEllipsisBlockIds.every((id) => typeof id === 'string' && BLOCK_ID_PATTERN.test(id));
}
export function freezeLocalPlan(input: Omit<LocalCheckPlan, 'schema' | 'rules' | 'digest'>): LocalCheckPlan {
  const body = { schema: LOCAL_PLAN_SCHEMA, ...structuredClone(input), rules: LOCAL_RULE_IDS.map((id) => ({ id, version: 1 })) };
  const plan = { ...body, digest: sha256Hex(canonicalJson(body)) };
  validateLocalPlan(plan);
  return plan;
}
export function validateLocalPlan(value: unknown): asserts value is LocalCheckPlan {
  requireLocal(isRecord(value) && hasExactKeys(value, ['schema', 'procedure', 'rules', 'source', 'bookImportId', 'scope', 'options', 'blocks', 'digest']));
  const { digest, ...body } = value;
  requireLocal(value.schema === LOCAL_PLAN_SCHEMA && typeof digest === 'string' && digest === sha256Hex(canonicalJson(body)));
  validateLocalFields(value, 1);
  requireLocal(isRecord(value.procedure) && value.procedure.digest === sha256Hex(canonicalJson(localCheckProcedureDefinition())));
}
/** Same source/options validation, with genuine versioned owner data rather than a projected v1 record. */
function validateLocalFields(value: Record<string, unknown>, version: 1 | 2 | 3): void {
  requireLocal(value.bookImportId === null || typeof value.bookImportId === 'string' && /^[0-9a-f-]{36}$/i.test(value.bookImportId));
  requireLocal(isRecord(value.procedure) && hasExactKeys(value.procedure, ['procedureId', 'version', 'digest']) &&
    (value.schema === 'ai7.review.local-plan/4' || value.schema === 'ai7.review.local-plan/5' || value.schema === 'ai7.review.local-plan/6' || value.procedure.procedureId === LOCAL_CHECK_PROCEDURE && value.procedure.version === version) &&
    typeof value.procedure.digest === 'string' && /^[0-9a-f]{64}$/.test(value.procedure.digest));
  requireLocal(canonicalJson(value.rules) === canonicalJson(localRuleHistory(value.schema as AnyLocalCheckPlan['schema'])));
  requireLocal(['whole', 'chapters', 'selection'].includes(String(value.scope)) && validLocalOptions(value.options));
  requireLocal(version === 3 ? value.options.tables !== undefined : value.options.tables === undefined);
  const source = value.source;
  requireLocal(isRecord(source) && hasExactKeys(source, ['manuscriptId', 'branchId', 'revisionId', 'journalSequence', 'workingDigest']) &&
    ['manuscriptId', 'branchId', 'revisionId'].every((key) => typeof source[key] === 'string' && /^[0-9a-f-]{36}$/i.test(source[key] as string)) &&
    Number.isSafeInteger(source.journalSequence) && Number(source.journalSequence) >= 0 && typeof source.workingDigest === 'string' && /^[0-9a-f]{64}$/.test(source.workingDigest));
  requireLocal(Array.isArray(value.blocks) && value.blocks.length > 0);
  let previous = 0;
  const ids = new Set<string>();
  for (const block of value.blocks) {
    requireLocal(isRecord(block) && hasExactKeys(block, ['blockId', 'position', 'text']) && typeof block.blockId === 'string' && BLOCK_ID_PATTERN.test(block.blockId) &&
      typeof block.text === 'string' && Number.isSafeInteger(block.position) && Number(block.position) > previous && !ids.has(block.blockId));
    previous = Number(block.position); ids.add(block.blockId);
  }
  const blocks = value.blocks as unknown as LocalCheckBlock[];
  for (const range of value.options.excludedRanges) {
    const block = blocks.find((block) => block.blockId === range.blockId);
    requireLocal(block !== undefined && range.to <= graphemeCount(block.text));
  }
  requireLocal(value.options.doubledEllipsisBlockIds.every((id) => ids.has(id)));
}

export function freezeLocalPlanV2(input: Omit<LocalCheckPlanV2, 'schema' | 'rules' | 'digest' | 'grammarVersion' | 'exclusionVersion'>): LocalCheckPlanV2 {
  const body = { schema: LOCAL_PLAN_SCHEMA_V2, ...structuredClone(input), grammarVersion: 1 as const, exclusionVersion: 1 as const,
    rules: LOCAL_RULE_IDS_V2.map((id) => ({ id, version: 1 })) };
  const plan = { ...body, digest: sha256Hex(canonicalJson(body)) };
  validateLocalPlanV2(plan); return plan;
}
export function validateLocalPlanV2(value: unknown): asserts value is LocalCheckPlanV2 {
  requireLocal(isRecord(value) && hasExactKeys(value, ['schema', 'procedure', 'rules', 'source', 'bookImportId', 'scope', 'options', 'blocks', 'digest', 'grammarVersion', 'exclusionVersion', 'houseWordList']));
  const { digest, ...body } = value;
  requireLocal(value.schema === LOCAL_PLAN_SCHEMA_V2 && typeof digest === 'string' && digest === sha256Hex(canonicalJson(body)) && value.grammarVersion === 1 && value.exclusionVersion === 1);
  validateLocalFields(value, 2);
  requireLocal(isRecord(value.procedure) && value.procedure.digest === sha256Hex(canonicalJson(localCheckProcedureDefinitionV2())));
  requireLocal(isRecord(value.houseWordList) && hasExactKeys(value.houseWordList, ['pin', 'document']));
  validateHouseWordListSnapshot(value.houseWordList.document, value.houseWordList.pin);
  requireLocal(value.houseWordList.document.entries.some((entry) => entry.enabled));
}

export function freezeLocalPlanV3(input: Omit<LocalCheckPlanV3, 'schema' | 'rules' | 'digest' | 'grammarVersion' | 'exclusionVersion' | 'standardTableVersion'>): LocalCheckPlanV3 {
  const body = { schema: 'ai7.review.local-plan/3' as const, ...structuredClone(input), grammarVersion: 1 as const, exclusionVersion: 1 as const,
    standardTableVersion: 1 as const, rules: [...LOCAL_RULE_IDS_V2, ...TABLE_RULE_IDS].map((id) => ({ id, version: 1 })) };
  const plan = { ...body, digest: sha256Hex(canonicalJson(body)) };
  validateLocalPlanV3(plan); return plan;
}
export function validateLocalPlanV3(value: unknown): asserts value is LocalCheckPlanV3 {
  requireLocal(isRecord(value) && value.schema === 'ai7.review.local-plan/3');
  validateLocalTablePlan(value);
}
export function freezeLocalPlanV4(input: Omit<LocalCheckPlanV4, 'schema' | 'rules' | 'digest' | 'grammarVersion' | 'exclusionVersion' | 'standardTableVersion'>): LocalCheckPlanV4 {
  const body = { schema: 'ai7.review.local-plan/4' as const, ...structuredClone(input), grammarVersion: 1 as const, exclusionVersion: 1 as const,
    standardTableVersion: 1 as const, rules: [...LOCAL_RULE_IDS_V2, ...TABLE_RULE_IDS].map((id) => ({ id, version: 1 })) };
  const plan = { ...body, digest: sha256Hex(canonicalJson(body)) };
  validateLocalTablePlan(plan); return plan;
}
export function freezeLocalPlanV5(input: Omit<LocalCheckPlanV5, 'schema' | 'rules' | 'digest' | 'grammarVersion' | 'exclusionVersion'>): LocalCheckPlanV5 {
  const schema = 'ai7.review.local-plan/5' as const;
  const body = { schema, ...structuredClone(input), grammarVersion: 1 as const, exclusionVersion: 1 as const,
    rules: [...LOCAL_RULE_IDS_V2, ...TABLE_RULE_IDS].map(id => ({ id, version: ruleVersion(schema, id) })) };
  const plan = { ...body, digest: sha256Hex(canonicalJson(body)) };
  validateLocalTablePlan(plan);
  return plan;
}
/** Current runs pin only explicit tables. A common-word list cannot establish that another word is wrong. */
export function freezeLocalPlanV6(input: Omit<LocalCheckPlanV6, 'schema' | 'rules' | 'digest' | 'grammarVersion' | 'exclusionVersion'>): LocalCheckPlanV6 {
  const schema = 'ai7.review.local-plan/6' as const;
  const body = { ...structuredClone(input), schema, grammarVersion: 1 as const, exclusionVersion: 1 as const,
    standardTables: input.standardTables.filter(pin => pin.kind !== 'common-words').map(pin => ({ ...pin })),
    rules: localRuleHistory(schema) };
  const plan = { ...body, digest: sha256Hex(canonicalJson(body)) };
  validateLocalTablePlan(plan);
  return plan;
}
function validateLocalTablePlan(value: Record<string, unknown>): void {
  const library = value.schema === 'ai7.review.local-plan/5' || value.schema === 'ai7.review.local-plan/6';
  const editable = library || value.schema === 'ai7.review.local-plan/4';
  requireLocal(hasExactKeys(value, ['schema', 'procedure', 'rules', 'source', 'bookImportId', 'scope', 'options', 'blocks', 'digest', 'grammarVersion', 'exclusionVersion', 'houseWordList', library ? 'standardTables' : 'standardTableVersion', ...(editable ? ['procedureDefinition'] : [])]));
  const { digest, ...body } = value;
  requireLocal((editable || value.schema === 'ai7.review.local-plan/3') && digest === sha256Hex(canonicalJson(body)) && value.grammarVersion === 1 && value.exclusionVersion === 1 && (library ? validLibraryPins(value.standardTables) : value.standardTableVersion === 1));
  if (value.schema === 'ai7.review.local-plan/6') requireLocal(validLibraryPins(value.standardTables) && value.standardTables.every(pin => pin.kind !== 'common-words'));
  validateLocalFields(value, 3);
  requireLocal(isRecord(value.procedure) && isRecord(value.options) && validLocalTables(value.options.tables));
  if (!library) requireLocal(value.options.tables.tableIds === undefined);
  if (editable) {
    requireLocal(typeof value.procedure.procedureId === 'string' && Number.isSafeInteger(value.procedure.version) && Number(value.procedure.version) > 0 &&
      isRecord(value.procedureDefinition) && value.procedureDefinition.id === value.procedure.procedureId &&
      value.procedureDefinition.version === value.procedure.version && sha256Hex(canonicalJson(value.procedureDefinition)) === value.procedure.digest);
    const document = value.procedureDefinition as unknown as ProcedureDefinitionDocument;
    validateProcedureEdit(localCheckProcedureDefinitionV3(), { procedureId: document.id, basedOn: value.procedure as unknown as ProcedureDefinitionPin,
      title: document.title, editorInstruction: document.editorInstruction, stages: document.stages });
  } else requireLocal(value.procedure.digest === sha256Hex(canonicalJson(localCheckProcedureDefinitionV3())));
  if (value.houseWordList === null) requireLocal(value.options.tables.houseWordList === null);
  else {
    requireLocal(isRecord(value.houseWordList) && hasExactKeys(value.houseWordList, ['pin', 'document']));
    validateHouseWordListSnapshot(value.houseWordList.document, value.houseWordList.pin);
    requireLocal(canonicalJson(value.houseWordList.pin) === canonicalJson(value.options.tables.houseWordList));
    requireLocal(value.houseWordList.document.entries.some((entry) => entry.enabled));
  }
}
export function validateAnyLocalPlan(value: unknown): asserts value is AnyLocalCheckPlan {
  if (isRecord(value) && (value.schema === 'ai7.review.local-plan/4' || value.schema === 'ai7.review.local-plan/5' || value.schema === 'ai7.review.local-plan/6')) validateLocalTablePlan(value);
  else if (isRecord(value) && value.schema === 'ai7.review.local-plan/3') validateLocalPlanV3(value);
  else if (isRecord(value) && value.schema === 'ai7.review.local-plan/2') validateLocalPlanV2(value);
  else validateLocalPlan(value);
}

export function numeralBasis(options: LocalCheckOptions): 'disabled' | 'out-of-applicability' | 'national-standard' | 'editor-convention' {
  return options.numerals === 'off' ? 'disabled' : options.numerals === 'national-standard' && options.publication !== 'within-scope'
    ? 'out-of-applicability' : options.numerals;
}
