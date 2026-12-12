import { canonicalJson, isRecord } from '../analysis/canonical.js';
import type { RemoteExecutionRoute } from './egress-gate.js';
import type { NativeWebRequest } from './native-web.js';
import { nativeWebOf, type WebAccessChoice } from './web-access.js';

/**
 * What a Provider Processing rule must say before a task may use the model's own web tools (ADR 0110 §6, Issue #1771), and
 * the exact tools one frozen choice then has. Nothing here sends or issues: the Egress Gate opens an authority from this.
 *
 * The rule's `nativeWeb` block is additive. No rule before its policy successor carries one, and a rule without it admits no
 * native tool, whatever the model has and whatever the plan asks for.
 */
export interface NativeWebTerms {
  readonly search: boolean;
  readonly read: boolean;
  /** How often one paused turn may be continued. Each continuation is a request of its own. */
  readonly continuations: number;
}

/** The most continuations any rule may name for one turn; a larger number is a malformed rule and admits nothing. */
export const NATIVE_WEB_CONTINUATION_LIMIT = 8;

/**
 * The `nativeWeb` block of the selected rule for one task kind, or `null`. The block adds to a rule that already permits the
 * web and lists the kind, and it names each kind itself: a rule's other kinds gain nothing.
 */
export function nativeWebTerms(rule: unknown, taskKind: string): NativeWebTerms | null {
  if (!isRecord(rule) || rule.webSearchToolAllowed !== true || !isRecord(rule.platformTools) || !isRecord(rule.nativeWeb)) return null;
  const { taskKinds, search, read, continuations } = rule.nativeWeb;
  if (![rule.taskKinds, taskKinds].every((kinds) => Array.isArray(kinds) && kinds.includes(taskKind))) return null;
  const override = isRecord(rule.taskKindOverrides) ? rule.taskKindOverrides[taskKind] : undefined;
  if (isRecord(override) && override.webSearch === false) return null;
  if (typeof search !== 'boolean' || typeof read !== 'boolean' || (!search && !read) ||
      !Number.isSafeInteger(continuations) || (continuations as number) < 0 || (continuations as number) > NATIVE_WEB_CONTINUATION_LIMIT) return null;
  return { search, read, continuations: continuations as number };
}

/**
 * The native tools a frozen choice may use under its rule, as the channel declares them now, or `null`. The choice only
 * narrows: a tool the rule does not name refuses the whole choice, and a frozen tool object that is no longer the declared
 * one is drift, as it is for a frozen search backend.
 */
export function admittedNativeWeb(input: { readonly rule: unknown; readonly taskKind: string; readonly choice: WebAccessChoice; readonly route: string; readonly model: string }):
  { readonly tools: NativeWebRequest; readonly continuations: number } | null {
  const terms = nativeWebTerms(input.rule, input.taskKind);
  if (terms === null || !isRecord(input.rule) || input.rule.route !== input.route || input.rule.model !== input.model) return null;
  const declared = nativeWebOf(input.route as RemoteExecutionRoute, input.model);
  const { search, read } = input.choice;
  for (const [ability, chosen] of [['search', search], ['read', read]] as const) {
    if (chosen.source === 'model-native' && (!terms[ability] || canonicalJson(chosen.tool.definition) !== canonicalJson(declared[ability]?.definition ?? null))) return null;
  }
  const tools = { search: search.source === 'model-native' ? declared.search : null, read: read.source === 'model-native' ? declared.read : null };
  if (tools.search === null && tools.read === null) return null;
  return { tools: { ...tools, searchWithRead: tools.search !== null && tools.read !== null ? declared.searchWithRead : null }, continuations: terms.continuations };
}
