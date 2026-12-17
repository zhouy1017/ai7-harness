import type { DeliveryKey, DeliveryScope, DeliveryStatus } from '../shared/protocol/delivery-drafts.js';
import {
  REVIEW_LEDGER_REQUIRED_SCANS, REVIEW_LEDGER_READ_THROUGH, REVIEW_LEDGER_SCHEMA, REVIEW_LEDGER_TERMINAL_STATES,
  type ReviewLedgerAnchor, type ReviewLedgerProjection, type ReviewLedgerStanding,
} from '../shared/protocol/review-ledger.js';
import { quotationLine } from '../shared/quotation-wording.js';
import { type DeliveryCandidate, forView } from './delivery-draft-edit.js';
import type { ReviewLedgers } from './review/review-ledger.js';
import { requireStore } from './store-records.js';

/** Always read the current projection from ReviewLedgers. Never open, refresh or decide it here. */
export type DeliveryLedgerReader = (scope: DeliveryScope) => ReviewLedgerProjection | null;

function requireLatest(scope: DeliveryScope, ledger: ReviewLedgerProjection) {
  requireStore(ledger.schema === REVIEW_LEDGER_SCHEMA, 'DELIVERY_LEDGER_MISSING', '请先打开这次全面审阅的底账。');
  const { key, revision, latestRevision } = ledger;
  requireStore(key.bookId === scope.bookId && key.manuscriptRevisionId === scope.revisionId &&
    key.primaryReviewRunId === scope.runId, 'DELIVERY_SCOPE_MISMATCH', '请回到对应图书、稿次和审阅。');
  requireStore(revision === latestRevision && Number.isSafeInteger(revision) && revision > 0,
    'DELIVERY_LEDGER_STALE', '请先打开最新的已保存底账。');
}

/** Use the host's configured ports on every read, including the last check before writing a file. */
export function deliveryLedgerReader(ledgers: ReviewLedgers): DeliveryLedgerReader {
  return scope => {
    const { bookId, revisionId, runId } = scope;
    // find() would otherwise choose the newest Run of this revision when runId is absent.
    requireStore(bookId && revisionId && runId, 'DELIVERY_SCOPE_MISMATCH', '请指定图书、稿次和审阅。');
    const saved = ledgers.find(bookId, revisionId, runId);
    if (!saved) return null;
    const ledger = ledgers.read(bookId, saved.ledgerId);
    requireLatest(scope, ledger);
    requireStore(ledger.key.ledgerId === saved.ledgerId && ledger.revision === saved.revision,
      'DELIVERY_LEDGER_STALE', '底账已变，请重新打开。');
    requireStore(ledger.freshness.state === 'current', 'DELIVERY_MANUSCRIPT_STALE', ledger.freshness.label);
    return ledger;
  };
}

export function deliveryStatus(scope: DeliveryScope, ledger: ReviewLedgerProjection): DeliveryStatus {
  requireLatest(scope, ledger);
  const { key, revision, checks, gaps, chapters, freshness, delivery } = ledger;
  const missing = new Set(delivery.blockers);
  const pending = new Set(delivery.disclosures);
  for (const gap of gaps) missing.add([gap.checkLabel, ...gap.chapterTitles, gap.reason, gap.resumeLabel].join(' · '));
  for (const required of [...REVIEW_LEDGER_REQUIRED_SCANS, REVIEW_LEDGER_READ_THROUGH]) {
    if (!checks.some(c => c.required && c.checkId === required.checkId)) missing.add(required.label + '尚无结果');
  }
  for (const check of checks) {
    if (check.state === 'needs-verification') pending.add([check.label, check.reason].filter(Boolean).join(' · '));
    if (check.required && (!REVIEW_LEDGER_TERMINAL_STATES.includes(check.state) ||
        (check.state === 'not-applicable' && !check.reason?.trim()))) {
      missing.add(check.label + ' · ' + (check.reason ?? '尚未完成'));
    }
  }
  for (const chapter of chapters) {
    if (chapter.state !== 'read') missing.add((chapter.title ?? '第' + chapter.startPosition + '段起') + ' · ' + chapter.stateLabel);
  }
  if ((!delivery.deliverable || !ledger.complete) && !missing.size) missing.add('全面审阅尚未齐备，请回到底账查看。');
  return {
    ledgerRevision: revision, revisionLabel: key.manuscriptRevisionLabel,
    current: freshness.state === 'current', gaps: [...missing], pending: [...pending],
  };
}

function verified(anchor: ReviewLedgerAnchor): anchor is ReviewLedgerAnchor & {
  blockId: string; text: string; fromGrapheme: number; toGrapheme: number;
} {
  return anchor.state === 'verbatim' && anchor.quotation.level === 'verbatim' &&
    !!anchor.text && !!anchor.blockId && anchor.position !== null &&
    anchor.fromGrapheme !== null && anchor.fromGrapheme >= 0 && anchor.toGrapheme !== null && anchor.toGrapheme > anchor.fromGrapheme;
}

function standing(item: ReviewLedgerStanding, anchor: ReviewLedgerAnchor | undefined) {
  const choice = item.decision?.choice;
  const decision: DeliveryCandidate['decision'] = choice === 'accept' ? 'accepted' : choice === 'reject' ? 'rejected'
    : choice === 'keep-here' ? 'retained' : null;
  return {
    decision, changed: item.recheck.length > 0,
    blocker: item.delivery.eligible ? null : item.delivery.reason ?? '此项暂不能交付，请回到底账核对。',
    position: anchor?.position ?? Number.MAX_SAFE_INTEGER, offset: anchor?.fromGrapheme ?? 0,
    anchor: anchor && verified(anchor) ? { blockId: anchor.blockId, fromGrapheme: anchor.fromGrapheme,
      toGrapheme: anchor.toGrapheme, quote: anchor.text } : null,
    location: anchor?.position == null ? '位置待核' : '第' + anchor.position + '段',
    verifiedExcerpt: anchor && verified(anchor) ? anchor.text : null,
    excerptReason: anchor ? quotationLine(anchor.quotation) : '缺少可核对的原文',
  };
}

const value = { must: 3, should: 2, note: 1 };

/** A positive field projection at the ledger boundary. No internal text is used as an outward fallback. */
export function deliveryCandidates(key: DeliveryKey, ledger: ReviewLedgerProjection) {
  const author = key.audience === 'author';
  const items: DeliveryCandidate[] = ledger.judgments.map(judgment => {
    const anchor = judgment.primaryAnchors.find(verified) ?? judgment.primaryAnchors[0];
    const facts = standing(judgment, anchor);
    return {
      ...facts, id: 'judgment:' + judgment.judgmentKey, judgement: true, memberIds: judgment.memberIds,
      blocker: judgment.standing === 'standing' ? facts.blocker : '判断尚未成立，请回到底账核对。',
      importance: value[judgment.severity], mechanical: false, exception: false,
      words: author ? { question: judgment.outwardWording ?? '' } : key.view === 'outline'
        ? { topic: judgment.claim, question: judgment.counterexample?.statement ?? '' } : { question: judgment.claim },
    };
  });
  if (key.view !== 'outline') {
    for (const member of ledger.members) {
      const facts = standing(member, member.anchor);
      const exception = facts.decision === 'retained' || facts.changed ||
        (!member.mechanical && ['local-text-check', 'typos-and-usage', 'style-and-format'].includes(member.checkId));
      items.push({
        ...facts, id: 'member:' + member.memberId, memberIds: [member.memberId], judgement: false,
        importance: 0, mechanical: member.mechanical, exception,
        words: author ? {} : { topic: member.handling?.written?.text ?? member.replacement ?? '', question: member.note },
      });
    }
  }
  requireStore(new Set(items.map(item => item.id)).size === items.length, 'DELIVERY_MEMBER_INVALID', '底账条目重复，请重新核对。');
  return forView(key.view, items);
}
