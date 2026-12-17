import { isAbsolute } from 'node:path';
import type { ReturnedReviewOperation } from '../../shared/protocol/returned-review.js';
import { UUID_PATTERN, isRecord } from '../analysis/canonical.js';
import { validLocalOptions } from '../review/deterministic/plan.js';

/** The closed shape of each 返稿续审 request (protocol 210). What a value means, and whether it still stands, is its owner's. */
type Rule = (value: unknown) => boolean;

const matches = (pattern: RegExp): Rule => (value) => typeof value === 'string' && pattern.test(value);
const digest = matches(/^[0-9a-f]{64}$/u);
/** Only the file itself gives an exchange its identity. */
const mark = matches(/^[0-9a-f]{32}$/u);
const uuid: Rule = (value) => typeof value === 'string' && value.length === 36 && UUID_PATTERN.test(value);
const count = (minimum: number): Rule => (value) => Number.isSafeInteger(value) && (value as number) >= minimum;
const oneOf = (...values: readonly string[]): Rule => (value) => typeof value === 'string' && values.includes(value);
const flag: Rule = (value) => typeof value === 'boolean';
const text = (maximum: number, minimum = 1): Rule => (value) => typeof value === 'string' && value.length >= minimum && value.length <= maximum && value.isWellFormed();
const list = (rule: Rule, maximum: number): Rule => (value) => Array.isArray(value) && value.length <= maximum && value.every(rule);
const orNull = (rule: Rule): Rule => (value) => value === null || rule(value);
type Rules = Readonly<Record<string, Rule>>;
/** Exactly these fields; an `optional` one is left out or right, and nothing else crosses. */
const shape = (rules: Rules, optional: Rules = {}): Rule => (value) => isRecord(value) &&
  Object.keys(value).every((key) => Object.hasOwn(rules, key) || Object.hasOwn(optional, key)) &&
  Object.entries(rules).every(([key, rule]) => rule(value[key])) &&
  Object.entries(optional).every(([key, rule]) => !Object.hasOwn(value, key) || rule(value[key]));
const kinds = (key: string, rules: Rules): Rule => (value) => isRecord(value) && typeof value[key] === 'string' && Object.hasOwn(rules, value[key]) && rules[value[key]]!(value);

const MAX_ITEMS = 5_000, MAX_WORDING = 20_000;
const absolute: Rule = (value) => text(1_024)(value) && isAbsolute(value as string);
const scope = { bookId: uuid, revisionId: uuid, runId: uuid };
const ref = shape({ key: shape({ ...scope, view: oneOf('outline'), audience: oneOf('author') }), ledgerRevision: count(1), version: count(0) });
const link = { bookId: uuid, exportId: uuid, reimportRecordId: uuid, revisionId: uuid };
const subject = shape({ kind: oneOf('member', 'judgment'), id: text(200) });
const exchange = shape({ scope: shape(scope), exportId: uuid, threadId: mark });

const terms = { appliesTo: text(MAX_WORDING), exceptions: text(MAX_WORDING, 0) };
const entry = { ref: exchange, expectedRevision: count(0), clientCommandId: uuid };
const source = kinds('kind', {
  reply: shape({ kind: oneOf('reply'), replyId: digest, revision: count(1) }),
  communication: shape({ kind: oneOf('communication'), channel: oneOf('email', 'phone', 'meeting', 'message'), date: matches(/^\d{4}-\d{2}-\d{2}$/u), reference: text(1_000), words: text(MAX_WORDING) }),
});
const answered = shape({ ...entry, ...terms, source, action: oneOf('object', 'agree', 'retain', 'escalate') });

const outline = { exportId: uuid, reimportRecordId: uuid, scope: shape(scope), claims: list(shape({ lastId: text(200), toId: text(200) }), MAX_ITEMS) };
/** The start's other choices are the review's own (`validReviewExecution`); here they only may be named, and a scope may not. */
const named: Rule = () => true;
const recheck = { ...link, localCheck: validLocalOptions };
const choices = { executionConfig: named, rememberedChoice: named, brief: named, evidenceAssuranceLevel: named, planEdits: named, skills: named, startWhen: named, confirmedWithoutChapters: named };

const FRAMES: { readonly [Name in ReturnedReviewOperation]: Rule } = {
  inspectReturnedReview: shape({ bookId: uuid }),
  previewReturnedLink: shape(link),
  confirmReturnedLink: shape({ ...link, clientCommandId: uuid, doubts: list(oneOf('lineage-unconfirmed', 'later-delivery'), 2) }),
  withdrawReturnedLink: shape({ bookId: uuid, confirmationId: uuid, clientCommandId: uuid, reason: text(1_000) }),

  compareReturned: shape({ bookId: uuid, exportId: uuid, revisionId: uuid, reimportRecordId: orNull(uuid) },
    { reviewRunId: uuid, subjects: list(subject, MAX_ITEMS) }),
  readReturnedPremises: shape({ bookId: uuid, ledgerId: uuid }, { revision: count(1), targetRevisionId: uuid }),

  previewReplyOutline: ref,
  exportReplyOutline: shape({ ref, digest, destination: absolute }),
  listSentOutlines: shape({ bookId: uuid }),
  receiveReturnedOutline: shape({ bookId: uuid, path: absolute }, { exportId: uuid }),
  listReturnedReplies: shape({ bookId: uuid }, { exportId: uuid }),
  confirmReturnedReply: shape({ bookId: uuid, replyId: digest, revision: count(0),
    source: orNull(kinds('kind', { author: shape({ kind: oneOf('author') }), other: shape({ kind: oneOf('other'), label: text(200) }) })) }, { distinct: flag }),

  readAgreement: exchange,
  listLockedAgreements: shape(scope),
  listAgreedPlaces: shape({ bookId: uuid, branchId: uuid }),
  recordAgreement: kinds('action', { propose: shape({ ...entry, ...terms, action: oneOf('propose') }), object: answered, agree: answered, retain: answered, escalate: answered,
    reopen: shape({ ...entry, action: oneOf('reopen'), reason: text(MAX_WORDING) }) }),
  acknowledgeAgreement: shape({ ref: exchange, expectedRevision: count(0), changeId: digest }),

  openReturnedOutline: shape(outline),
  confirmReturnedOutline: shape({ request: shape(outline), digest, leave: list(text(200), MAX_ITEMS),
    choices: list(shape({ id: text(200), field: oneOf('topic', 'question', 'request'), use: oneOf('proposal', 'last') }), MAX_ITEMS) }),

  inspectContinuation: shape(link, { reviewRunId: uuid }),
  previewContinuation: shape(recheck, choices),
  launchContinuation: shape({ ...recheck, clientCommandId: uuid, previewed: digest }, choices),
  carryContinuation: shape({ ...link, reviewRunId: uuid, subject, expectedOldRevision: count(1), expectedRevision: count(1), clientCommandId: uuid }),
};

export function isReturnedReviewOperation(operation: string): operation is ReturnedReviewOperation {
  return Object.hasOwn(FRAMES, operation);
}
export function validReturnedReviewInput(operation: ReturnedReviewOperation, input: unknown): boolean {
  return FRAMES[operation](input);
}
