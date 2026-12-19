import type { DatabaseSync } from 'node:sqlite';
import type { DeliveryDraft, DeliveryKey, DeliveryScope } from '../../shared/protocol/delivery-drafts.js';
import type {
  ConfirmReturnedOutlineInput, ReturnedOutline, ReturnedOutlinePoint, ReturnedOutlineReason, ReturnedOutlineRequest,
} from '../../shared/protocol/returned-outline.js';
import type { ReturnedPremiseItem } from '../../shared/protocol/returned-premises.js';
import type { ReviewLedgerProjection } from '../../shared/protocol/review-ledger.js';
import { AnalysisError, canonicalJson, canonicalRecord } from '../analysis/canonical.js';
import { createDraft } from '../delivery-draft-edit.js';
import { appendDraft, loadDraft, type SavedDraft } from '../delivery-draft-store.js';
import { DeliveryDrafts, type DeliveryEnvironment } from '../delivery-drafts.js';
import { deliveryCandidates } from '../delivery-source.js';
import { EditorialContentError, EditorialContentService } from '../editorial-content/service.js';
import { transact } from '../manuscript/bounded-kernel.js';
import { pinnedEditorialContent } from '../review/read-through-content.js';
import { ReviewLedgers } from '../review/review-ledger.js';
import { ReviewLedgerError } from '../review/review-ledger-facts.js';
import { requireStore, sha256, StoreError } from '../store-records.js';
import { ReturnedIdentity } from './identity.js';
import { judgmentId, ledgerOf, OutlineLocks, type OutlineLocksPorts } from './outline-locks.js';
import { planOutline, type OutlinePlanInput } from './outline-plan.js';
import { reason, relate, sameMethod } from './outline-relations.js';
import { readReturnedPremises } from './premises.js';
import { sentOutlines } from './threads-store.js';

export { OutlineLocks, type OutlineLocksPorts } from './outline-locks.js';

/** What the editor confirmed: this import answers this delivery. Its owner checks both saved records again on every read. */
export interface ReturnLink { bookId: string; exportId: string; reimportRecordId: string; revisionId: string }
export interface ConfirmedReturn extends ReturnLink { confirmationId: string; confirmedAt: string }

export interface ReturnedOutlinePorts {
  ledgers?: OutlineLocksPorts['ledgers'];
  identity?: OutlineLocksPorts['identity'];
  premises?: typeof readReturnedPremises;
  /** Without either of these two the comparison can be read, says so, and cannot be confirmed. */
  agreements: OutlineLocksPorts['agreements'] | null;
  confirmedReturn: ((link: ReturnLink) => ConfirmedReturn | null) | null;
}

const recorded = (error: unknown): error is Error & { code: string } =>
  error instanceof StoreError || error instanceof ReviewLedgerError || error instanceof AnalysisError;
const scopeOf = ({ bookId, revisionId, runId }: DeliveryScope): DeliveryScope => ({ bookId, revisionId, runId });

/**
 * The delivered author outline beside this round's ledger (Issue #1909; ADR 0113 §5). `open` writes nothing. `confirm` reads every
 * record again inside one transaction, refuses when any of them moved, and appends one version to this round's ordinary author
 * outline, which the ordinary undo takes back. It never writes last round's outline, a delivery, a decision or the manuscript.
 */
export class ReturnedOutlines {
  private readonly drafts: DeliveryDrafts;
  private readonly ledgers: OutlineLocksPorts['ledgers'];
  private readonly identity: OutlineLocksPorts['identity'];
  private readonly premises: typeof readReturnedPremises;
  private readonly locks: OutlineLocks | null;

  constructor(private readonly db: DatabaseSync, private readonly env: DeliveryEnvironment, private readonly ports: ReturnedOutlinePorts) {
    this.drafts = new DeliveryDrafts(db, env);
    this.ledgers = ports.ledgers ?? new ReviewLedgers(db);
    this.identity = ports.identity ?? new ReturnedIdentity(db, { ledgers: this.ledgers });
    this.premises = ports.premises ?? readReturnedPremises;
    this.locks = ports.agreements && new OutlineLocks(db, { ledgers: this.ledgers, identity: this.identity, agreements: ports.agreements });
  }

  open(request: ReturnedOutlineRequest): ReturnedOutline {
    return this.read(request).view;
  }

  confirm({ request, digest, choices, leave }: ConfirmReturnedOutlineInput): DeliveryDraft {
    return transact(this.db, () => {
      const { view: { ref, ...view }, plan, saved } = this.read(request);
      requireStore(view.digest === digest, 'RETURN_OUTLINE_STALE', '对照之后有记录改动，没有写入。请重新打开对照并核对。');
      const problem = view.problems[0];
      requireStore(!problem, 'RETURN_OUTLINE_UNVERIFIED', problem ? problem.detail + problem.recovery : '');
      const { next } = planOutline(plan, choices, leave);
      if (canonicalJson(next) !== canonicalJson(plan.now)) {
        const { key, version, ledgerRevision } = ref;
        const pin = pinnedEditorialContent(this.db, key.bookId, key.runId, key.revisionId);
        requireStore(pin, 'DELIVERY_PIN_MISSING', '请先核对这次审阅使用的交付模板。');
        if (!saved) appendDraft(this.db, ref, null, plan.now, pin);
        appendDraft(this.db, { key, version: version + 1, ledgerRevision }, version, next, pin);
      }
      return this.drafts.readDeliveryDraft(ref.key);
    });
  }

  /** The delivery the editor chose, with the version that was sent and the newest saved one. */
  private delivered({ exportId, scope }: ReturnedOutlineRequest) {
    const sent = sentOutlines(this.db, scope.bookId).find((entry) => entry.exportId === exportId);
    requireStore(sent && sent.key.view === 'outline' && sent.key.audience === 'author', 'RETURN_OUTLINE_NOT_FOUND', '本书没有这份作者提纲，请重新选择。');
    for (const action of ['read', 'author'] as const) {
      requireStore(this.env.allowed(sent.key, action) === true, 'DELIVERY_NOT_ALLOWED', '当前权限不足，请检查本书的权限后重试。');
    }
    requireStore(sent.deliveredAt && (sent.outcome === 'created' || sent.outcome === 'replaced'), 'RETURN_NOT_DELIVERED', '这份提纲还没有记录送达。请先核对并记录送达。');
    requireStore(sent.key.runId !== scope.runId, 'RETURN_OUTLINE_SAME_ROUND', '所选的送达和底账属于同一次审阅。请选择返稿后的新审阅。');
    const version = loadDraft(this.db, sent.key, sent.version), last = loadDraft(this.db, sent.key);
    requireStore(version && last, 'DELIVERY_DRAFT_DAMAGED', '草稿记录不完整，请恢复后再打开。');
    return { deliveredAt: sent.deliveredAt, lastKey: sent.key, sent: version, last, before: ledgerOf(this.ledgers, sent.key) };
  }

  /** This round's own draft and ledger. Their owner checks the Book, the permission, the manuscript, the gaps and the template. */
  private current(scope: DeliveryScope) {
    const key: DeliveryKey = { ...scopeOf(scope), view: 'outline', audience: 'author' };
    // No current draft may be started from an unavailable template. Still show the delivered original
    // and the two ledgers after the draft owner has checked the book, scope and author permission.
    let draft: Pick<DeliveryDraft, 'status' | 'version' | 'ledgerRevision'>;
    try { draft = this.drafts.readDeliveryDraft(key); }
    catch (error) {
      if (!(error instanceof EditorialContentError) || error.code !== 'EDITORIAL_CONTENT_UNAVAILABLE') throw error;
      const status = this.drafts.inspectDelivery(scope);
      if (!status.contentGaps?.length) throw error;
      draft = { status, version: 0, ledgerRevision: status.ledgerRevision };
    }
    const { status } = draft, saved = loadDraft(this.db, key);
    const after = this.env.readLedger(scopeOf(scope));
    requireStore(after && after.revision === status.ledgerRevision, 'DELIVERY_LEDGER_STALE', '底账已变，请重新打开。');
    const items = deliveryCandidates(key, after);
    const problems: ReturnedOutlineReason[] = [...status.current ? [] : [reason('manuscript-stale')],
      ...status.gaps.map((gap) => ({ code: 'delivery-gap', detail: `审阅还没完成：${gap}`, recovery: '请先补齐，再重新打开对照。' })),
      ...draft.ledgerRevision === status.ledgerRevision ? [] : [reason('draft-stale')]];
    return { ref: { key, version: draft.version, ledgerRevision: draft.ledgerRevision }, status, saved, after, items, problems, now: saved?.content ?? createDraft(items) };
  }

  private read({ exportId, reimportRecordId, scope, claims }: ReturnedOutlineRequest): { view: ReturnedOutline; plan: OutlinePlanInput; saved: SavedDraft | null } {
    const request = { exportId, reimportRecordId, scope: scopeOf(scope), claims: claims.map(({ lastId, toId }) => ({ lastId, toId })) };
    const { deliveredAt, lastKey, sent, last, before } = this.delivered(request);
    const { ref, status, saved, after, items, problems, now } = this.current(scope);

    const asked = { bookId: scope.bookId, exportId, reimportRecordId, revisionId: scope.revisionId };
    const link = this.ports.confirmedReturn?.({ ...asked }) ?? null;
    if (!link?.confirmationId || !link.confirmedAt || Object.entries(asked).some(([name, value]) => link[name as keyof ReturnLink] !== value)) problems.push(reason('return-unconfirmed'));

    const judgments = new Map(before.judgments.map((judgment) => [judgmentId(judgment.judgmentKey), judgment]));
    const subjects = last.content.members.flatMap(({ id }) => judgments.has(id) ? [{ kind: 'judgment' as const, id: judgments.get(id)!.judgmentId }] : []);
    const compared = this.identity.compare({ bookId: scope.bookId, exportId, revisionId: scope.revisionId, reimportRecordId, reviewRunId: scope.runId, subjects });
    if (compared.status === 'refused') problems.push({ code: compared.code, detail: compared.reason, recovery: compared.recovery });
    const locks = this.lockState(scope, lastKey, problems), premises = this.premisesOf(before, scope);

    const relations = relate({ claims, runId: lastKey.runId, last: last.content, now, items, before, after, compared: compared.status === 'compared' ? compared : null,
      premises, compatible: !status.contentGaps?.length && sameMethod(this.db, before, after), lockLast: locks.last, lockNow: locks.now });
    const quotations = new Map(items.map(({ id, verifiedExcerpt }) => [id, verifiedExcerpt && sha256(verifiedExcerpt)]));
    const plan: OutlinePlanInput = { runId: lastKey.runId, last: last.content, sent: sent.content, now, saved: saved !== null, settled: relations.settled,
      quoted: (id, digest) => quotations.get(id) === digest,
      lockedLast: (id) => relations.locksOnLast(id).length > 0, locked: (member) => locks.now(member).length > 0, sendable: status.contentGaps?.length ? () => false : this.sendable(ref.key, before, after) };
    const { next, rows } = planOutline(plan);
    const members = new Map(next.members.map((member) => [member.id, member])), locations = new Map(items.map((item) => [item.id, item.location]));
    const points = rows.map((row): ReturnedOutlinePoint => {
      const group = row.memberIds.length > 0, single = group ? null : row.lastId, unsettled = single !== null && (row.outcome === 'aside' || row.outcome === 'left');
      const lock = (group ? row.memberIds : [row.id]).flatMap((id) => row.outcome === 'left' ? relations.locksOnLast(id) : locks.now(members.get(id)!))[0] ?? null;
      const position = single === null ? null : judgments.get(single)?.primaryAnchors[0]?.position ?? null;
      return {
        id: row.id, lastId: row.lastId, memberIds: row.memberIds, outcome: row.outcome,
        identity: single === null ? null : unsettled ? 'unsettled' : row.claimed ? 'claimed' : 'matched',
        reasons: [...row.regrouped ? [reason('regrouped')] : group && row.outcome === 'aside' ? [reason('grouped')] : [], ...row.withheld ? [reason('own-words')] : [],
          ...single === null ? [] : relations.reasons(single)],
        candidates: unsettled ? relations.candidates(single) : [],
        lastLocation: position === null ? null : `第${position}段`, location: locations.get(row.id) ?? null, selected: row.selected, lock, fields: row.fields,
      };
    });
    const view = { request, deliveredAt, sent: { key: lastKey, version: sent.version, ledgerRevision: sent.ledgerRevision },
      last: { key: lastKey, version: last.version, ledgerRevision: last.ledgerRevision }, ref, status, problems, points };
    const { digest } = canonicalRecord({ view, link, compared, premises: premises && [...premises.values()], locks: locks.all,
      drafts: [sent.id, last.id, saved?.id ?? null], ledgers: [before.revision, after.revision] });
    return { view: { ...view, digest }, plan, saved };
  }

  private lockState(scope: DeliveryScope, lastKey: DeliveryScope, problems: ReturnedOutlineReason[]) {
    const none = { last: () => [], now: () => [], all: null };
    if (!this.locks) { problems.push(reason('locks-unchecked')); return none; }
    try {
      const { locks: all, lockOf: now } = this.locks.read(scope);
      return { last: this.locks.read(lastKey).lockOf, now, all };
    } catch (error) {
      if (!recorded(error)) throw error;
      problems.push({ ...reason('locks-unchecked'), detail: error.message });
      return none;
    }
  }

  private premisesOf(before: ReviewLedgerProjection, { bookId, revisionId }: DeliveryScope): ReadonlyMap<string, ReturnedPremiseItem> | null {
    try {
      const { items } = this.premises(this.db, { bookId, ledgerId: before.key.ledgerId, targetRevisionId: revisionId });
      return new Map(items.map((item) => [item.subject.id, item]));
    } catch (error) {
      if (!recorded(error)) throw error;
      return null;
    }
  }

  /** Last round's internal words. This round's template check knows only this round's, so words taken over are checked against them here. */
  private sendable({ bookId, revisionId, runId }: DeliveryKey, before: ReviewLedgerProjection, { key: { branchId } }: ReviewLedgerProjection): OutlinePlanInput['sendable'] {
    const pin = pinnedEditorialContent(this.db, bookId, runId, revisionId), content = new EditorialContentService(this.db);
    const internal = [...before.judgments.flatMap((item) => [item.claim, item.risk, item.counterexample?.statement, item.standingReason, item.decision?.note, ...(item.premises ?? []).map(({ statement }) => statement)]),
      ...before.members.flatMap((item) => [item.note, item.stateLine, item.handling?.detail, item.decision?.note])].filter((text): text is string => !!text);
    return ({ paragraphs }) => {
      const template = pin && content.templates(pin).find(({ view, audience }) => view === 'initial-review' && audience === 'author');
      return !!template && !content.checkDeliveryItem(pin, branchId, template.templateId,
        Object.fromEntries(paragraphs.map(({ field, generated, handEdit }) => [field, handEdit ?? generated])), internal).refusals.length;
    };
  }
}
