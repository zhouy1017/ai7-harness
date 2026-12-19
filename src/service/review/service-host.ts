import type { EditorialStore } from '../store.js';
import { modelServiceChannelOf } from '../../shared/protocol/model-service.js';
import { BaselineAnalysisStore } from '../analysis/baseline-analysis-store.js';
import { HOUSE_REVIEW_PREFERENCE_CATEGORY, resolveSourceCheckoutLaunchPolicySync } from '../launch-policy.js';
import * as learningSupervision from '../house-review-preference.js';
import * as modelSearchSettings from '../model-search-settings.js';
import { RetrievalIndex } from '../retrieval/index.js';
import { materialRetrievalSources } from '../retrieval/source-readers.js';
import { HISTORICAL_REVIEW_CATEGORY_CONFIGURATION } from './category-configuration.js';
import { ModelComparisons } from './model-comparison.js';
import { ReviewRunStore, type ReviewRunLedgers } from './review-runs.js';
import * as reviewOperations from './review-operations.js';

/** Only the store controls database lifetime. Choices and policy are read through live ports at the time of the operation. */
interface RunPorts {
  resolvedOutcomes: NonNullable<ReviewRunLedgers['resolvedOutcomes']>;
  materialOffers: NonNullable<ReviewRunLedgers['materialOffers']>;
  learning(): learningSupervision.EditorialLearningStoreHost;
  configuration: NonNullable<ConstructorParameters<typeof ReviewRunStore>[3]>;
  connections: EditorialStore['getModelServiceConnections'];
}

export function createReviewRuns(host: reviewOperations.ReviewOperationsHost, marks: ConstructorParameters<typeof ReviewRunStore>[1], ports: RunPorts): ReviewRunStore {
  return new ReviewRunStore(host.authority, marks, {
    resolvedOutcomes: ports.resolvedOutcomes,
    executionFor: binding => host.baselineAnalysis.withExecutionChoice(binding,
      resolveSourceCheckoutLaunchPolicySync(host.codeRoot, 'ordinary-production', binding)).launch,
    memoryFacade: () => host.memoryFacade(),
    ledgerOf: (entry, materials, digest, bookId, preference, version) => reviewOperations.reviewLedgerOf(host, entry, materials, digest, bookId, preference, version),
    housePreference: (bookId, categoryId, ledger, policy) => {
      const { definition: { kind }, launch } = ledger;
      // The room left for rules is measured beside every word the request carries: the procedure's and the brief's too (#1863, #1872).
      const systemPrompt = ledger instanceof BaselineAnalysisStore ? ledger.newPlanSystemPrompt(bookId) : ledger.definition.systemPrompt;
      const use = learningSupervision.reviewPreference(ports.learning(), bookId, categoryId, launch.live, systemPrompt);
      if (use === null) return null;
      // The kind's one foreground rule must name the category; the live admission asks the same again before any dispatch.
      const rules = policy.providerProcessing.admittedRules.filter((rule) => rule.backgroundOrigin !== true && rule.taskKinds.includes(kind));
      return rules.length === 1 && rules[0]!.outboundDataCategories.includes(HOUSE_REVIEW_PREFERENCE_CATEGORY) ? use : 'closed';
    },
    materialReadings: (boundary) => host.taskMaterialReadings(boundary),
    materialOffers: ports.materialOffers,
    connectionOf: (reference) => ports.connections().find((connection) => connection.credentialReference === reference)?.connectionId ?? null,
    baseline: () => host.baselineAnalysis,
  }, () => host.control.baselineAnalysisRoute?.reviewContractVersion === 1
    ? HISTORICAL_REVIEW_CATEGORY_CONFIGURATION : ports.configuration());
}

type TrialSources = Pick<EditorialStore, 'getModelServiceConnections' | 'executionLedgerForRun' | 'materialGuard' | 'learningInfluenceGuard' |
  'seriesScopeGuard' | 'manuscriptRetrievalSource' | 'readMaterialIndexForTask' | 'replacementFrozen' | 'getModelServiceModels'>;

/** The second reading is bounded by the original category, authorized materials and selected passages. */
export function createModelComparison(host: reviewOperations.ReviewOperationsHost, store: TrialSources): ModelComparisons {
  const connections = () => store.getModelServiceConnections();
  return new ModelComparisons({
    db: host.authority, codeRoot: host.codeRoot, operationalScope: host.baselineAnalysis.launch.operationalScope,
    read: (operation) => host.reviewCall(() => host.analysisCall(operation)),
    ledgerForRun: (runRecordId) => store.executionLedgerForRun(runRecordId),
    categoryEntry: (reviewRunId, categoryId) => host.reviewRuns.frozenCategory(reviewRunId, categoryId).entry,
    definitionWithout: (reviewRunId, categoryId, dropMaterials) => {
      const { entry, materials } = host.reviewRuns.frozenCategory(reviewRunId, categoryId);
      return reviewOperations.reviewLedgerOf(host, entry, dropMaterials ? undefined : materials, undefined, undefined, null).definition;
    },
    guards: { material: (runRecordId, ledger) => store.materialGuard(runRecordId, ledger)?.code ?? null, influence: (runRecordId) => store.learningInfluenceGuard(runRecordId),
      series: (runRecordId) => store.seriesScopeGuard(runRecordId) },
    retrieval: ({ bookId, manuscriptId, revisionId, blockIds, definition, sources }) => {
      // The tools of the first reading over the same pinned records, and of the manuscript only the passages this reading names.
      const manuscript = store.manuscriptRetrievalSource(bookId, manuscriptId, revisionId);
      return new RetrievalIndex([{ ...manuscript, read: () => { const reading = manuscript.read(); return { ...reading, segments: reading.segments.filter((segment) => segment.blockId !== undefined && blockIds.has(segment.blockId)) }; } },
        ...materialRetrievalSources({ bookId, references: definition.materialReferences?.sources ?? [] }, (scope, id, from) => store.readMaterialIndexForTask(scope, id, from))], sources);
    },
    preferenceLines: (taskIntentId) => host.memoryFacade().pinned(taskIntentId)?.lines.length ?? 0,
    launchChoice: (config) => host.launchChoice('main-editorial', config),
    connectionGeneration: (binding) => store.replacementFrozen() || modelSearchSettings.frozenConnectionRefusal(connections(), binding) !== null ? null
      : connections().find((entry) => entry.credentialReference === binding.credentialReference)?.credentialUpdatedAt ?? null,
    modelLabel: (route, modelId) => { const channel = modelServiceChannelOf(route); return channel === null ? modelId : store.getModelServiceModels(channel).find((model) => model.modelId === modelId)?.modelLabel ?? modelId; },
  });
}
