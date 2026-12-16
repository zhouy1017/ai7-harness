import type { DatabaseSync } from 'node:sqlite';
import type { DeliveryScope } from '../../shared/protocol/delivery-drafts.js';
import type {
  AcknowledgeAgreementInput, AgreementRef, AgreementSource, AgreementView, LockedAgreement, RecordAgreementInput,
} from '../../shared/protocol/returned-agreement.js';
import type { ReturnedReply, SentOutline, SentThread } from '../../shared/protocol/returned-threads.js';
import { canonicalJson, canonicalRecord, hasExactKeys, isRecord, UUID_PATTERN } from '../analysis/canonical.js';
import type { DeliveryEnvironment } from '../delivery-drafts.js';
import { transact } from '../manuscript/bounded-kernel.js';
import { ReviewLedgers } from '../review/review-ledger.js';
import { requireStore } from '../store-records.js';
import { agreementActions, nextAgreementState } from './agreement-state.js';
import { acknowledge, acknowledged, appendEntry, currentEntries, history, repeated, type SavedEntry } from './agreement-store.js';
import { readReturnedPremises } from './premises.js';
import { ReturnedThreads } from './threads.js';

export { installReturnedAgreementSchema, RETURNED_AGREEMENT_SCHEMA_SQL, RETURNED_AGREEMENT_TRIGGER_SQL } from './agreement-store.js';

const STALE = '协商记录已更新，未覆盖。请重新打开并核对最新一条。';
const CHANGED = '这条回复的认领已变，请重新核对来源和原话。原协商记录仍保留。';
const INVALID = '请写明适用范围和例外。重开时请写明原因。';
const LOST = '未能核对当时的提议、条目或原文，请先恢复本书送达时的记录。';
const text = (value: unknown, empty = false): value is string => typeof value === 'string' && value.isWellFormed() &&
  (empty || value.trim().length > 0);
const sameScope = (a: DeliveryScope, b: DeliveryScope) =>
  a.bookId === b.bookId && a.runId === b.runId && a.revisionId === b.revisionId;

function snapshot<T>(db: DatabaseSync, read: () => T): T {
  if (db.isTransaction) return read();
  db.exec('BEGIN');
  try { return read(); } finally { db.exec('ROLLBACK'); }
}

function delivered(files: readonly SentOutline[], { scope, exportId, threadId }: AgreementRef) {
  const file = files.find((sent) => sent.exportId === exportId && sameScope(sent.key, scope));
  requireStore(file?.deliveredAt && file.key.audience === 'author' && file.key.view === 'outline',
    'AGREEMENT_DELIVERY_MISSING', '请核对本书、稿次与送达记录，确认这次提纲已送达。');
  const { threads, ...delivery } = file;
  const thread = threads?.find((sent) => sent.threadId === threadId);
  requireStore(thread?.members.length, 'AGREEMENT_THREAD_MISSING', '这次送达没有这条提议，请回到送出的可回复版核对。');
  const { bookId, revisionId, runId } = delivery.key;
  return { delivery, thread, ref: { scope: { bookId, revisionId, runId }, exportId: delivery.exportId, threadId: thread.threadId } };
}

function matches(reply: ReturnedReply | undefined, ref: AgreementRef, revision: number) {
  return reply?.state === 'claimed' && reply.source?.kind === 'author' && reply.revision === revision &&
    reply.exportId === ref.exportId && reply.threadId === ref.threadId;
}

/** Look up the judgement ID in the frozen delivery revision.
 * The current-draft reader deliberately refuses the old manuscript after an edit. */
function premisesFor(db: DatabaseSync, { bookId, revisionId, runId }: DeliveryScope, revision: number, thread: SentThread) {
  const ledgers = new ReviewLedgers(db), saved = ledgers.find(bookId, revisionId, runId);
  requireStore(saved && revision <= saved.revision, 'AGREEMENT_LEDGER_MISSING', LOST);
  const ledger = ledgers.read(bookId, saved.ledgerId, revision);
  const { items } = readReturnedPremises(db, { bookId, ledgerId: saved.ledgerId, revision });
  const judgments = new Map(ledger.judgments.map((item) => ['judgment:' + item.judgmentKey, item]));
  const evidence = new Map(items.filter(({ subject }) => subject.kind === 'judgment').map((item) => [item.subject.id, item]));
  return thread.members.map(({ id, kind, memberIds, anchor }) => {
    const judgment = judgments.get(id), item = judgment && evidence.get(judgment.judgmentId);
    requireStore(kind === 'judgment' && judgment && item && canonicalJson(memberIds) === canonicalJson(judgment.memberIds) &&
      item.primary.some((p) => p.blockId === anchor.blockId && p.fromGrapheme === anchor.fromGrapheme &&
        p.toGrapheme === anchor.toGrapheme && p.text === anchor.quote), 'AGREEMENT_ITEM_MISMATCH', LOST);
    return item;
  });
}

/** Author Agreement Records (#1908). Neither receipt nor recognition of a reply makes a decision. */
export class ReturnedAgreements {
  private readonly threads: ReturnedThreads;
  constructor(private readonly db: DatabaseSync, private readonly env: DeliveryEnvironment) {
    this.threads = new ReturnedThreads(db, env);
  }

  private outlines(scope: DeliveryScope): SentOutline[] {
    requireStore(scope && text(scope.bookId) && text(scope.runId) && text(scope.revisionId),
      'AGREEMENT_DELIVERY_MISSING', '请指定送达时的图书、稿次和审阅。');
    requireStore(this.env.allowed(scope, 'read') === true && this.env.allowed(scope, 'author') === true,
      'DELIVERY_NOT_ALLOWED', '请检查本书的权限后重试。');
    return this.threads.listSentOutlines(scope.bookId);
  }

  private locks(scope: DeliveryScope, files: readonly SentOutline[]): LockedAgreement[] {
    const result: LockedAgreement[] = [];
    for (const { exportId, threadId, entry } of currentEntries(this.db, scope)) {
      const { state, revision, appliesTo, exceptions } = entry;
      if (state !== 'consensus' && state !== 'retained') continue;
      const { ref, thread } = delivered(files, { scope, exportId, threadId });
      result.push({ ...ref, revision, state, members: thread.members, appliesTo, exceptions });
    }
    return result;
  }

  listLockedAgreements(scope: DeliveryScope): LockedAgreement[] {
    return snapshot(this.db, () => this.locks(scope, this.outlines(scope)));
  }

  readAgreement(input: AgreementRef): AgreementView {
    return snapshot(this.db, () => {
      const files = this.outlines(input?.scope);
      const { ref, delivery, thread } = delivered(files, input);
      const entries = history(this.db, ref), last = entries.at(-1);
      const state = last?.state ?? null;
      const replies = entries.some((entry) => entry.source.kind === 'reply')
        ? this.threads.listReplies({ bookId: ref.scope.bookId, exportId: ref.exportId }) : [];
      const records = entries.map((entry) => {
        const source = entry.source;
        const changed = source.kind === 'reply' &&
          !matches(replies.find((reply) => reply.replyId === source.replyId), ref, source.revision);
        return { ...entry, sourceProblem: changed ? CHANGED : null };
      });
      // A fresh export, group or title still carries the locked member.
      const ids = new Set(thread.members.map((member) => member.id));
      const lockedBy = this.locks(ref.scope, files).find((lock) =>
        (lock.exportId !== ref.exportId || lock.threadId !== ref.threadId) && lock.members.some(({ id }) => ids.has(id))) ?? null;
      const premises = premisesFor(this.db, ref.scope, delivery.ledgerRevision, thread);
      const seen = acknowledged(this.db, ref);
      const reminders = last ? premises.flatMap(({ changeId }) => changeId && !seen.has(changeId) ? [changeId] : []) : [];
      return {
        ref, delivery, thread, history: records, revision: last?.revision ?? 0, state, premises, reminders,
        locked: !!lockedBy || state === 'consensus' || state === 'retained', lockedBy, actions: lockedBy ? [] : agreementActions(state),
      };
    });
  }

  private evidence(ref: AgreementRef, source: AgreementSource): SavedEntry['source'] {
    requireStore(isRecord(source), 'AGREEMENT_SOURCE_INVALID', '请选择已认领的作者回复，或注明与作者沟通的出处。');
    if (source.kind === 'reply') {
      requireStore(hasExactKeys(source, ['kind', 'replyId', 'revision']) && text(source.replyId),
        'AGREEMENT_SOURCE_INVALID', '请从本书往来记录选择一条作者回复。');
      const { reply } = this.threads.claimedReply({ bookId: ref.scope.bookId, replyId: source.replyId });
      requireStore(reply.source?.kind === 'author', 'AGREEMENT_NOT_AUTHOR', '回复人不是作者，请先核对回复来源。');
      requireStore(matches(reply, ref, source.revision), 'AGREEMENT_REPLY_MISMATCH',
        '回复的送达版本、提议或认领次数与所选不符，请重新打开这条提议核对。');
      requireStore(!reply.incomplete, 'AGREEMENT_REPLY_INCOMPLETE', '这条回复含有无法显示的内容，请核对原文件后另行沟通并注明出处。');
      const { replyId, revision, returnId, body, writtenAt } = reply;
      return { kind: 'reply', replyId, revision, returnId, body, writtenAt };
    }
    requireStore(source.kind === 'communication' && hasExactKeys(source, ['kind', 'channel', 'date', 'reference', 'words']) &&
      ['email', 'phone', 'meeting', 'message'].includes(source.channel) && text(source.reference) && text(source.words) &&
      /^\d{4}-\d{2}-\d{2}$/u.test(source.date) && Number.isFinite(Date.parse(source.date)) &&
      new Date(source.date).toISOString().slice(0, 10) === source.date,
    'AGREEMENT_SOURCE_INVALID', '请注明与作者沟通的方式、日期、可核对的出处和原话。');
    return { kind: 'communication', channel: source.channel, date: source.date, reference: source.reference, words: source.words };
  }

  recordAgreement(input: RecordAgreementInput): AgreementView {
    return transact(this.db, () => {
      const { clientCommandId, expectedRevision, action } = input;
      const fields = action === 'reopen' ? ['reason'] : action === 'propose' ? ['appliesTo', 'exceptions'] : ['appliesTo', 'exceptions', 'source'];
      requireStore(text(clientCommandId) && UUID_PATTERN.test(clientCommandId) &&
        hasExactKeys({ ...input }, ['ref', 'action', 'expectedRevision', 'clientCommandId', ...fields]),
      'AGREEMENT_COMMAND_INVALID', '协商操作有误，请从本书往来记录重新选择操作。');
      const view = this.readAgreement(input.ref), { ref } = view;
      const source: SavedEntry['source'] = action === 'propose' ? { kind: 'delivery' }
        : action === 'reopen' ? { kind: 'editor', reason: input.reason } : this.evidence(ref, input.source);
      const terms = action === 'reopen' ? view.history.at(-1) : input;
      requireStore(terms && text(terms.appliesTo) && text(terms.exceptions, true) &&
        (action !== 'reopen' || text(input.reason)), 'AGREEMENT_TERMS_INVALID', INVALID);
      const { appliesTo, exceptions } = terms;
      const digest = canonicalRecord({ ref, expectedRevision, action, source, ...(action !== 'reopen' && { appliesTo, exceptions }) }).digest;
      if (repeated(this.db, clientCommandId, source.kind === 'reply' ? source.replyId : null, digest)) return view;
      requireStore(expectedRevision === view.revision, 'AGREEMENT_STALE', STALE);
      requireStore(!view.lockedBy, 'AGREEMENT_LOCKED', '提议中已有谈定的条目，请回到原送达记录核对。如需再谈，请在那里明确重开。');
      const state = nextAgreementState(view.state, action);
      appendEntry(this.db, ref, clientCommandId, digest, { revision: expectedRevision + 1, state, action, source,
        appliesTo, exceptions, actor: '本机编辑', recordedAt: new Date().toISOString() });
      return this.readAgreement(ref);
    });
  }

  acknowledgeAgreement({ ref, changeId, expectedRevision }: AcknowledgeAgreementInput): AgreementView {
    return transact(this.db, () => {
      const view = this.readAgreement(ref);
      requireStore(expectedRevision === view.revision && view.revision > 0, 'AGREEMENT_STALE', STALE);
      requireStore(changeId && view.premises.some((item) => item.changeId === changeId),
        'AGREEMENT_CHANGE_MISSING', '依据变化与当前记录不符，请重新打开并核对变化处。');
      if (!view.reminders.includes(changeId)) return view;
      acknowledge(this.db, ref, view.revision, changeId);
      return { ...view, reminders: view.reminders.filter((id) => id !== changeId) };
    });
  }
}
