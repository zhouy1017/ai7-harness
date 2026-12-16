import { MAX_FRAME_BYTES, type HouseReviewPreferenceUse } from '../../shared/protocol.js';
import type { BackgroundLearningMemoryVersion } from '../../shared/protocol/learning.js';
import { UNIT_BUDGET_GRAPHEMES } from '../analysis/coverage-manifest.js';
import type { EditorialLearningStoreHost } from '../house-review-preference.js';
import type { RemoteExecutionRoute } from '../provider/egress-gate.js';
import { modelProfileFor } from '../provider/model-profile.js';
import { dialogueMemoryContext, editorialMemoryOf, editorialMemoryPrompt, fitEditorialMemory, type EditorialMemorySnapshot, versionedReview } from './editorial-memory.js';
import type { ReviewSelection } from './rule-references.js';
import { activeBackgroundMemories } from './governance.js';
import { bindingBookRule, selectPreferenceLines, type PreferenceLineCandidate } from './retrieval.js';

/** A unit's own text and wrappers in UTF-8 at most: what its model context must hold besides the instructions. */
const UNIT_REQUEST_BYTES = UNIT_BUDGET_GRAPHEMES * 8;
type Route = { readonly route: RemoteExecutionRoute; readonly model: string } | null;

/** The memory library can span frames. A unit and its frozen instructions must fit even when the model context is unknown. */
export function fitUnitMemory(memory: EditorialMemorySnapshot | null, live: Route, systemPrompt: string): EditorialMemorySnapshot | null {
  return fitEditorialMemory(memory, live === null ? null : modelProfileFor(live.route, live.model)?.context.tokens,
    systemPrompt, UNIT_REQUEST_BYTES, MAX_FRAME_BYTES);
}

/**
 * The active background memories one request may consider (ADR 0109 §3): the generalized rule with its own conditions and
 * exceptions, and the version it is. Its evidence, basis and lineage stay local. A version the editor edited or restored is
 * the editor's rule. No Book reads house rules alone.
 */
export function backgroundMemoryCandidates(host: EditorialLearningStoreHost, bookId: string | null): PreferenceLineCandidate[] {
  return activeBackgroundMemories(host, bookId ?? '').map(backgroundMemoryCandidate);
}

export function backgroundMemoryCandidate(memory: BackgroundLearningMemoryVersion): PreferenceLineCandidate {
  const limits = [['适用条件', memory.conditions], ['例外', memory.exceptions]] as const;
  const clauses = limits.filter(([, entries]) => entries.length > 0).map(([label, entries]) => `${label}：${entries.join('、')}`);
  return { versionId: memory.versionId, ordinal: memory.ordinal, lineIndex: 0, bookId: memory.scope.kind === 'book' ? memory.scope.bookId : null,
    categoryId: memory.editorialDimension, active: true, confidence: 0, recordedAt: memory.recordedAt,
    text: `${memory.rule}${clauses.length === 0 ? '' : `（${clauses.join('；')}）`}`.replace(/[\p{Zl}\p{Zp}]/gu, ' ').trim(),
    ...(memory.origin === 'automatic' ? { origin: 'automatic' as const } : {}) };
}

/**
 * One category's editor-authored house lines out of the joint selection, which its Run pins by house version; the plan's own
 * memory snapshot carries the background versions chosen beside them, so the two together are one request's lines.
 */
export function reviewPreference(host: EditorialLearningStoreHost, bookId: string, categoryId: string, live: Route,
  systemPrompt: string): HouseReviewPreferenceUse | null {
  let versioned = false;
  const pin = host.memoryFacade().reviewPreference(host.baselineAnalysis.launch.operationalScope, bookId, categoryId, (house, context) => {
    const chosen = selectPreferenceLines([...house, ...backgroundMemoryCandidates(host, bookId)], context);
    versioned = versionedReview(context, chosen);
    const versions = new Set(house.map((line) => line.versionId));
    // These are two independently pinned blocks on the wire. Allow for the second header as well as its required text.
    const required = editorialMemoryOf(chosen.filter(line => !versions.has(line.versionId) && bindingBookRule(line)), versioned);
    const publication = editorialMemoryOf(chosen.filter(line => versions.has(line.versionId)), versioned);
    return fitUnitMemory(publication, live, editorialMemoryPrompt(systemPrompt, required))?.lines ?? [];
  });
  if (versioned || !pin?.editorialMemory) return pin;
  const editorialMemory: ReviewSelection = { ...pin.editorialMemory, ordinary: true };
  return { ...pin, editorialMemory };
}

/** The current memory of one task; with `frozen`, that snapshot itself while every line it carries may still be used, else none. */
export function editorialMemory(host: EditorialLearningStoreHost, bookId: string | null, taskKind: string,
  frozen?: EditorialMemorySnapshot | null): EditorialMemorySnapshot | null {
  const launch = host.baselineAnalysis.launch;
  return host.memoryFacade().request({ operationalScope: launch.operationalScope,
    providerProcessingVersion: launch.policy?.selectedPolicyIdentity?.providerProcessingVersion, bookId, taskKind },
  () => backgroundMemoryCandidates(host, bookId), frozen);
}

export function dialogueEditorialMemory(host: EditorialLearningStoreHost, dialogueId: string, frozen?: EditorialMemorySnapshot | null): EditorialMemorySnapshot | null {
  const task = host.dialogueTask(dialogueId);
  return host.editorialMemory(...dialogueMemoryContext(task == null ? null : { bookId: task.bookId, workspace: task.origin === 'agent-workspace' }), frozen);
}
