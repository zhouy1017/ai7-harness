import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BaselineAnalysisExecutionOwner, ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { developerLiveBindingFor, resolveDeveloperLiveLaunch, resolveSourceCheckoutLaunchPolicySync, type DeveloperLiveLaunch } from '../../src/service/launch-policy.js';
import { isModelCallLine, ProviderResultCache, type ProviderLedgerLine } from '../../src/service/provider/provider-result-cache.js';
import type { RecordingProvider } from '../../src/service/recording-launch.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore } from '../../src/service/store.js';
import type { TaskSkillChoices } from '../../src/shared/protocol/skill-library.js';
import { parseValidationCase, type DevelopmentValidationIntent, type LaunchPolicyProjection } from '../../src/shared/protocol.js';
import type { Sample1Seed } from './sample1-seed.js';
import { createServiceTestRoots, type ServiceTestRoots } from './temp-data-root.js';

/** One offline send: where it went and what it carried. Nothing here reaches a network. */
export interface OfflineSend { readonly host: string; readonly url: string; readonly body: Record<string, unknown> }

/** The launch `--validation-case four-provider-recording-<provider>/<case>` resolves to, as the service entry resolves it. */
export function recordingLaunch(provider: RecordingProvider, caseId: string, providerCacheRoot: string, codeRoot = process.cwd(),
  delta: DevelopmentValidationIntent['delta'] = null): DeveloperLiveLaunch {
  const named = parseValidationCase(`four-provider-recording-${provider}/${caseId}`);
  if (named === null) throw new Error('RECORDING_REHEARSAL/case');
  return resolveDeveloperLiveLaunch({ trustedOperationalScope: 'developer-live', runBudgetCeiling: 5_000_000, validation: { ...named, delta },
    providerCacheRoot }, codeRoot);
}

/** The verified projection of one recording launch. */
export const recordingPolicy = (launch: DeveloperLiveLaunch, codeRoot = process.cwd()): LaunchPolicyProjection =>
  resolveSourceCheckoutLaunchPolicySync(codeRoot, 'developer-live', null, null, undefined, launch);

/**
 * One imported sample1 Book under a recording launch, with the real store, policy, harness, gate and protected ledger. The
 * transport is a function of the test, the credential a placeholder and the ledger root a temporary folder.
 */
export class RecordingBook {
  readonly sent: OfflineSend[] = [];
  readonly governor = new ModelRequestGovernor();
  readonly owner: BaselineAnalysisExecutionOwner;
  readonly policy: LaunchPolicyProjection;
  /** The one captured transport, for an owner the service builds beside the Run's. */
  readonly transport: typeof fetch;

  private constructor(readonly roots: ServiceTestRoots, readonly store: EditorialStore, readonly manuscript: Sample1Seed['book'], readonly launch: DeveloperLiveLaunch,
    answer: (send: OfflineSend) => Response | Promise<Response>, secret: (reference: string) => string | null) {
    const policy = this.policy = recordingPolicy(launch, roots.codeRoot);
    const binding = { operationalScope: 'developer-live' as const, policy, live: developerLiveBindingFor(launch),
      liveForKind: (kind: string) => developerLiveBindingFor(launch, kind),
      learningBinding: (role: 'underlying-pro' | 'underlying-flash') => developerLiveBindingFor(launch, role === 'underlying-pro' ? 'learning-curation' : 'learning-sample-tidying') };
    for (const ledger of [store.baselineAnalysisLedger, store.factualReviewLedger, store.initialEvaluationLedger]) ledger.bindLaunch(binding);
    this.transport = this.fetch(answer);
    this.owner = new BaselineAnalysisExecutionOwner({ requestGovernor: this.governor, ledger: store.baselineAnalysisLedger, launchPolicy: policy, fixture: null,
      secretResolver: { resolve: async (reference) => secret(reference) }, developerLive: { launch, nativeFetch: this.transport },
      retrievalIndex: (runRecordId, ledger) => store.retrievalIndexForRun(runRecordId, ledger),
      researchEvidence: (evidence) => { store.recordResearchEvidence(evidence); }, factualRunStart: (start) => { store.recordFactualRunAssurance({ ...start, offline: false }); } });
  }

  static async open(seed: Sample1Seed, launch: DeveloperLiveLaunch, answer: (send: OfflineSend) => Response | Promise<Response>,
    secret: (reference: string) => string | null = () => 'placeholder-not-a-credential',
    before: (store: EditorialStore, book: Sample1Seed['book']) => void = () => undefined): Promise<RecordingBook> {
    const roots = await createServiceTestRoots('ai7-recording-');
    seed.place(roots.dataRoot);
    const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    // What an editor did in an ordinary session before the recording one; that session has no model service and sends nothing.
    store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production', live: null, policy: resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production') });
    before(store, seed.book);
    // Any plan reads the editor's recorded connection first; a recording never sends on it.
    const reference = randomUUID();
    store.saveModelServiceConnection('合成录制连接', reference, 'needs-attention');
    store.setModelServiceCredentialState(reference, 'missing');
    return new RecordingBook(roots, store, seed.book, launch, answer, secret);
  }

  get bookId(): string { return this.manuscript.bookId; }

  fetch(answer: (send: OfflineSend) => Response | Promise<Response>): typeof fetch {
    return async (input, init) => {
      const url = String(input);
      const send = { host: new URL(url).host, url, body: init?.body === undefined ? {} : JSON.parse(String(init.body)) as Record<string, unknown> };
      this.sent.push(send);
      const { signal } = init ?? {};
      if (signal == null) return answer(send);
      // As the real fetch does: an abort ends the wait, whatever the other side still does.
      const stopped = Promise.withResolvers<never>(), abort = (): void => stopped.reject(new DOMException('aborted', 'AbortError'));
      if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
      try { return await Promise.race([answer(send), stopped.promise]); } finally { signal.removeEventListener('abort', abort); }
    };
  }

  /** Launch one review category over the whole Book and drive it to its end. */
  async review(categoryId: string, skills?: TaskSkillChoices): Promise<string> {
    const { projection } = this.store.launchReviewRun({ bookId: this.bookId, clientCommandId: randomUUID(), categoryIds: [categoryId],
      scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, ...(skills === undefined ? {} : { skills }),
      ...(categoryId === 'factual-review' ? { evidenceAssuranceLevel: 'standard' as const } : {}) }, this.policy);
    const driver = new ReviewRunDriver(this.store.reviewRunDriveSteps, this.owner);
    try { await driver.driveLaunch(projection.run!.reviewRunId); } finally { await driver.dispose(); }
    return projection.run!.reviewRunId;
  }

  async lines(): Promise<ReadonlyArray<ProviderLedgerLine>> {
    const cache = new ProviderResultCache(this.launch.providerCacheRoot);
    await cache.open();
    return cache.lines.filter(isModelCallLine);
  }

  async close(): Promise<void> {
    await this.owner.dispose(); this.store.close(); this.governor.close(); await this.governor.whenIdle(); await this.roots.dispose();
  }
}

/** A temporary ledger root outside every checkout; the caller removes it. */
export function temporaryLedger(): { readonly root: string; dispose(): void } {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'ai7-recording-ledger-'));
  return { root, dispose: () => rmSync(root, { recursive: true, force: true, maxRetries: 5 }) };
}
