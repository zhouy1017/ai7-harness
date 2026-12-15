import type { AdmittedProviderRule, LaunchPolicyProjection } from '../shared/protocol.js';
import type { ConfiguredProviderBinding, DeveloperLiveLaunch } from './launch-policy.js';
import { recordingSendObserver } from './provider/recording-send-observer.js';
import { recordingBindingFor, recordingProviderFor } from './recording-launch.js';

/**
 * The entries a recording launch shares with ordinary production (Issue #1829): the case that names each, the kinds it admits
 * and, for research, the model's own abilities it may use. A case outside this list keeps the developer-live rules it had.
 * ADR 0108 releases no outside search service to these launches, so a research kind without a case here has no search at all.
 */
interface RecordingEntry {
  readonly taskKinds: readonly string[];
  /** Page reading is the model's own only where the case says so; otherwise this computer opens the page. */
  readonly nativeWeb?: { readonly read: boolean };
  readonly importedSkill?: true;
}
const FACTUAL = ['editorial-review/factual-review', 'factual-review'], INTEGRITY = ['editorial-review/academic-integrity'];
const ENTRIES: Readonly<Record<string, RecordingEntry>> = {
  'review-finding-dialogue': { taskKinds: ['review-finding-dialogue'] },
  'automatic-learning': { taskKinds: ['learning-curation', 'learning-sample-tidying'] },
  'learning-curation': { taskKinds: ['learning-curation', 'learning-sample-tidying'] },
  'skill-writing': { taskKinds: ['skill-writing'] },
  'skill-label-translation': { taskKinds: ['skill-label-translation'] },
  'review-with-skills': { taskKinds: ['editorial-review/typos-and-usage'], importedSkill: true },
  'native-search-openai': { taskKinds: FACTUAL, nativeWeb: { read: false } },
  'native-search-claude': { taskKinds: INTEGRITY, nativeWeb: { read: false } },
  'native-read-claude': { taskKinds: FACTUAL, nativeWeb: { read: true } },
  'native-search-gemini': { taskKinds: INTEGRITY, nativeWeb: { read: false } },
  'native-read-gemini': { taskKinds: FACTUAL, nativeWeb: { read: true } },
  'factual-recheck': { taskKinds: ['factual-recheck'], nativeWeb: { read: true } },
  evaluation: { taskKinds: ['evaluation'], nativeWeb: { read: true } },
  'writing-draft': { taskKinds: ['writing'], nativeWeb: { read: true } },
  'writing-revision': { taskKinds: ['writing'], nativeWeb: { read: true } },
  'material-writing': { taskKinds: ['writing'], nativeWeb: { read: true } },
};

export function recordingEntryOf(caseId: string | undefined): RecordingEntry | null {
  return caseId !== undefined && Object.hasOwn(ENTRIES, caseId) ? ENTRIES[caseId]! : null;
}

/** The case one rule was admitted for; `null` for every rule of another launch. Only `recipes` writes it. */
export function recordingCaseOf(rule: AdmittedProviderRule | null | undefined): string | null {
  const named = (rule as { readonly recordingCase?: unknown } | null | undefined)?.recordingCase;
  return typeof named === 'string' ? named : null;
}

/**
 * Whether a recording launch may use one of these entries for `kind` now: the launch's own named identity, the approved case,
 * the case's one rule, the planned recipient and the installed guard. Anything missing refuses, and no caller may answer a
 * refusal by asking under another launch.
 */
export function recordingEntryAdmitted(launch: DeveloperLiveLaunch, policy: LaunchPolicyProjection, kind: string, binding: ConfiguredProviderBinding): boolean {
  const { recordingProvider, validation } = launch;
  if (recordingProvider === undefined || validation === null || policy.operationalScope !== 'developer-live') return false;
  try { if (recordingProviderFor(validation) !== recordingProvider) return false; } catch { return false; }
  if (recordingEntryOf(validation.case)?.taskKinds.includes(kind) !== true || recordingSendObserver(validation) === null) return false;
  const rules = policy.providerProcessing.admittedRules.filter((rule) => rule.taskKinds.includes(kind));
  const planned = recordingBindingFor(recordingProvider, kind), rule = rules[0];
  const same = (other: Pick<ConfiguredProviderBinding, 'route' | 'endpoint' | 'model' | 'credentialSlot'>): boolean =>
    other.route === planned.route && other.endpoint === planned.endpoint && other.model === planned.model && other.credentialSlot === planned.credentialSlot;
  return rules.length === 1 && recordingCaseOf(rule) === validation.case && same(rule!) && same(binding) &&
    binding.credentialReference === planned.credentialReference && binding.reasoningEffort === planned.reasoningEffort;
}

/** Both learning stages of the launch's own case, on its two planned models. */
export function recordingLearningAdmitted(launch: DeveloperLiveLaunch, policy: LaunchPolicyProjection): boolean {
  const { recordingProvider } = launch;
  return recordingProvider !== undefined && ['learning-sample-tidying', 'learning-curation'].every((kind) =>
    recordingEntryAdmitted(launch, policy, kind, recordingBindingFor(recordingProvider, kind)));
}
