import type { RendererApi, ReviewWorkspaceProjection } from '../../shared/protocol.js';
import type { PlanEditsProjection } from '../../shared/protocol/analysis-plan.js';
import type { BookBriefProjection } from '../../shared/protocol/book-brief.js';
import type { LocalCheckOptions } from '../../shared/protocol/procedures.js';
import { REVIEW_LEDGER_READ_THROUGH, REVIEW_LEDGER_REQUIRED_SCANS } from '../../shared/protocol/review-ledger.js';
import type { ComprehensiveReviewOfferProjection } from '../../shared/protocol/whole-review.js';
import type { BriefView, StartPlan, StartRequest, WorkbenchCommands } from './contract.js';

export type WorkbenchApi = Pick<RendererApi, 'inspectReviewWorkspace' | 'previewTaskLaunch' | 'launchReviewRun' | 'continueReviewRun' |
  'offerComprehensiveReview' | 'inspectReviewLedger' | 'syncReviewLedger' | 'decideReviewLedger' | 'inspectBookBrief' | 'updateBookBrief'>;

/** The same choices 新建审阅 starts 确定性检查 from: every local table this computer has, and nothing declared for the editor. */
export function localCheckDefaults(workspace: ReviewWorkspaceProjection): LocalCheckOptions {
  return { punctuation: 'chinese-prose', numerals: 'off', publication: 'unknown', numeralRules: [], numeralsConfirmed: false, excludedRanges: [], doubledEllipsisBlockIds: [],
    tables: { characters: true, variantWords: true, ...(workspace.standardTables === undefined ? {} : { tableIds: workspace.standardTables.map((table) => table.tableId) }),
      bookTerms: workspace.localBookTerms ?? [], houseWordList: null } };
}

/** The whole-review gate's answer (#1884): the service, not the window, decides whether this manuscript may be reviewed. */
export function startPlanOf(offer: ComprehensiveReviewOfferProjection, workspace: ReviewWorkspaceProjection): StartPlan {
  if (offer.state !== 'ready') {
    return offer.state === 'blocked' ? { state: 'blocked', problems: offer.issues.map((issue) => ({ message: issue.detail, blockId: issue.blockId })) }
      : { state: 'needs-confirmation', message: offer.issues.map((issue) => issue.detail).join(''), manuscript: offer.manuscript };
  }
  const { procedureDefinition, categoryIds, scope, localCheck, confirmedWithoutChapters } = offer.launch;
  return {
    state: 'ready', procedure: procedureDefinition, categoryIds, scope, localCheck, ...(confirmedWithoutChapters === undefined ? {} : { confirmedWithoutChapters }), readThrough: categoryIds.includes(REVIEW_LEDGER_READ_THROUGH.checkId),
    checks: categoryIds.map((checkId) => {
      const category = workspace.categories.find((candidate) => candidate.categoryId === checkId);
      const label = category?.label ?? REVIEW_LEDGER_REQUIRED_SCANS.find((scan) => scan.checkId === checkId)?.label ?? REVIEW_LEDGER_READ_THROUGH.label;
      // Offline alone never refuses a check here: the start is kept and begins once the computer is online.
      const waits = workspace.connectivity === 'offline' && category?.networkUnavailable === true;
      const whole = category?.scopes.whole;
      return { checkId, label, unavailable: category === undefined || waits ? null : !category.available ? category.unavailableReason ?? '现在不能执行' : whole?.available === false ? whole.unavailableReason ?? '现在不能读全书' : null };
    }),
  };
}

export function reviewChoices(request: StartRequest) {
  const { plan } = request;
  const planEdits: Omit<PlanEditsProjection, 'evidenceAssuranceLevel'> | undefined = request.maxTotalTokens === null ? undefined
    : { removedSteps: [], disallowedAdaptations: [], runBudgetCeiling: { kind: 'tokens', maxTotalTokens: request.maxTotalTokens } };
  return { localCheck: plan.localCheck,
    ...(plan.confirmedWithoutChapters === undefined ? {} : { confirmedWithoutChapters: plan.confirmedWithoutChapters }), ...(request.brief === null ? {} : { brief: request.brief }), ...(planEdits === undefined ? {} : { planEdits }), ...(request.waitForNetwork ? { startWhen: 'when-online' as const } : {}),
    executionConfig: request.executionConfig, rememberedChoice: request.rememberedChoice };
}

function launchInput(request: StartRequest): Omit<Parameters<WorkbenchApi['launchReviewRun']>[0], 'clientCommandId'> {
  const { plan } = request;
  return { categoryIds: plan.categoryIds, scope: plan.scope, procedureDefinition: plan.procedure, ...reviewChoices(request),
    ...(request.reviewModelTiers === undefined ? {} : { reviewModelTiers: request.reviewModelTiers }) };
}

const viewed = ({ version, fields, offeredPeople }: BookBriefProjection): BriefView => ({ version, fields, offeredPeople });

/** The workbench's commands over the window's one API, each bound to this Book. */
export function workbenchCommands(api: WorkbenchApi, bookId: string): WorkbenchCommands {
  return {
    readReview: (reviewRunId) => api.inspectReviewWorkspace({ reviewRunId, findingsAfterOrdinal: Number.MAX_SAFE_INTEGER }),
    readPlan: async (workspace, confirmedWithoutChapters) => startPlanOf(await api.offerComprehensiveReview({ bookId, localCheck: localCheckDefaults(workspace), confirmedWithoutChapters }), workspace),
    // The service runs the version it offered for this one review; the Book's own procedure choices are not touched.
    previewStart: (request) => api.previewTaskLaunch({ launch: { operation: 'launchReviewRun', input: { ...launchInput(request), clientCommandId: crypto.randomUUID() } } }),
    start: (request, clientCommandId) => api.launchReviewRun({ ...launchInput(request), previewed: request.previewed, clientCommandId }),
    startLocalCheck: (workspace, clientCommandId) => api.launchReviewRun({ categoryIds: ['local-text-check'], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null },
      localCheck: localCheckDefaults(workspace), clientCommandId }),
    continueRun: (reviewRunId) => api.continueReviewRun({ reviewRunId }),
    brief: {
      read: async () => viewed((await api.inspectBookBrief({ bookId, reviewRunId: null })).brief),
      save: async (fields, expectedVersion) => viewed((await api.updateBookBrief({ bookId, expectedVersion, fields })).brief),
    },
    ledger: {
      async read({ revisionId, reviewRunId }) {
        // What cannot be written is still read: an older manuscript's ledger, or a review that has none yet (revision 0).
        let pending = false;
        try { await api.syncReviewLedger({ bookId, reviewRunId }); } catch { pending = true; }
        const ledger = (await api.inspectReviewLedger({ bookId, reviewRunId, revision: null }))?.ledger ?? null;
        if (!ledger && pending) throw new Error('本轮意见尚未同步，请重新读取。');
        if (!ledger || ledger.key.bookId !== bookId || ledger.key.manuscriptRevisionId !== revisionId ||
            ledger.key.primaryReviewRunId !== reviewRunId && !ledger.contributors.some(item => item.reviewRunId === reviewRunId)) return null;
        return pending && ledger.freshness.state === 'current' ? { ...ledger, syncPending: true } : ledger;
      },
      decide: (input) => api.decideReviewLedger({ ...input, bookId }),
    },
  };
}
