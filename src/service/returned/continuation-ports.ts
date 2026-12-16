import type { LaunchPolicyProjection } from '../../shared/protocol.js';
import type { DeliveryScope } from '../../shared/protocol/delivery-drafts.js';
import type { ContinuationKey } from '../../shared/protocol/returned-continuation.js';
import type { SentMember } from '../../shared/protocol/returned-threads.js';
import type { DeliveryEnvironment } from '../delivery-drafts.js';
import type { ReviewLedgers } from '../review/review-ledger.js';
import type { EditorialStore } from '../store.js';

export interface ContinuationLock {
  readonly scope: DeliveryScope;
  readonly exportId: string;
  readonly threadId: string;
  readonly revision: number;
  readonly state: 'consensus' | 'retained';
  readonly members: readonly SentMember[];
}

/** All reads and the existing launch owner share the constructor's authority connection. */
export interface ContinuationPorts {
  confirmedReturn(key: ContinuationKey): (ContinuationKey & { confirmationId: string; confirmedAt: string }) | null;
  listLockedAgreements(scope: DeliveryScope): readonly ContinuationLock[];
  readonly allowed: DeliveryEnvironment['allowed'];
  readonly ledgers?: ReviewLedgers;
  readonly store: Pick<EditorialStore, 'previewTaskLaunch' | 'launchReviewRun'>;
  readonly policy: LaunchPolicyProjection;
}
