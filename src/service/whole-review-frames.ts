import { isAbsolute } from 'node:path';
import { REVIEW_LEDGER_DECISION_LABELS } from '../shared/protocol/review-ledger.js';
import { EDITORIAL_CONTENT_GROUP_IDS } from '../shared/protocol/editorial-content.js';
import type { WholeReviewOperation } from '../shared/protocol/whole-review.js';
import { UUID_PATTERN, hasExactKeys, isRecord } from './analysis/canonical.js';
import { validLocalOptions } from './review/deterministic/plan.js';

/** The closed shape of each whole-review request (protocol 209). What a value means, and whether it still stands, is its owner's. */
type Rule = (value: unknown) => boolean;

const digest: Rule = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);
const uuid: Rule = (value) => typeof value === 'string' && value.length === 36 && UUID_PATTERN.test(value);
const orNull = (rule: Rule): Rule => (value) => value === null || rule(value);
const count = (minimum: number): Rule => (value) => Number.isSafeInteger(value) && (value as number) >= minimum;
const oneOf = (...values: readonly string[]): Rule => (value) => typeof value === 'string' && values.includes(value);
const flag: Rule = (value) => typeof value === 'boolean';
const text = (maximum: number, minimum = 1): Rule => (value) => typeof value === 'string' && value.length >= minimum && value.length <= maximum && value.isWellFormed();
const list = (rule: Rule, maximum: number, minimum = 0): Rule => (value) => Array.isArray(value) && value.length >= minimum && value.length <= maximum && value.every(rule);
const shape = (rules: Readonly<Record<string, Rule>>): Rule => (value) => isRecord(value) && hasExactKeys(value, Object.keys(rules)) && Object.entries(rules).every(([key, rule]) => rule(value[key]));

/** A delivery point is a ledger id or a group's own id: an opaque name within this bound. */
const id = text(200);
const MAX_ITEMS = 5_000, MAX_WORDING = 20_000;
const scope = { bookId: uuid, revisionId: uuid, runId: uuid };
const key = { ...scope, view: oneOf('outline', 'chapter', 'proof'), audience: oneOf('author', 'editorial') };
const ref = shape({ key: shape(key), ledgerRevision: count(1), version: count(0) });
const field = oneOf('topic', 'question', 'request');
const changes: Readonly<Record<string, Rule>> = {
  select: shape({ kind: oneOf('select'), id, selected: flag }),
  excerpt: shape({ kind: oneOf('excerpt'), memberId: id, include: flag }),
  edit: shape({ kind: oneOf('edit'), id, field, text: text(MAX_WORDING, 0) }),
  move: shape({ kind: oneOf('move'), id, direction: (value) => value === -1 || value === 1 }),
  merge: shape({ kind: oneOf('merge'), ids: list(id, MAX_ITEMS, 2) }),
  split: shape({ kind: oneOf('split'), id }),
  undo: shape({ kind: oneOf('undo') }),
  refresh: shape({ kind: oneOf('refresh'), ledgerRevision: count(1), choices: list(shape({ id, field, use: oneOf('hand', 'proposal') }), MAX_ITEMS) }),
};
const change: Rule = (value) => isRecord(value) && typeof value.kind === 'string' && Object.hasOwn(changes, value.kind) && changes[value.kind]!(value);
const target = { bookId: uuid, ledgerId: uuid, expectedRevision: count(1) };
const lightEdit = { bookId: uuid, manuscriptId: uuid, branchId: uuid, reviewRunId: uuid };

const FRAMES: { readonly [Name in WholeReviewOperation]: Rule } = {
  offerComprehensiveReview: shape({ bookId: uuid, localCheck: validLocalOptions, confirmedWithoutChapters: orNull(digest) }),
  inspectReviewLedger: shape({ bookId: uuid, reviewRunId: orNull(uuid), revision: orNull(count(1)) }),
  syncReviewLedger: shape({ bookId: uuid, reviewRunId: uuid }),
  attachReviewLedgerRun: shape({ ...target, reviewRunId: uuid }),
  decideReviewLedger: shape({ ...target, clientCommandId: uuid, subject: shape({ kind: oneOf('member', 'judgment'), id }), choice: oneOf(...Object.keys(REVIEW_LEDGER_DECISION_LABELS)), note: orNull(text(1_000)) }),
  inspectDelivery: shape(scope),
  readDeliveryDraft: shape(key),
  changeDeliveryDraft: shape({ ref, change }),
  previewAuthorOutline: ref,
  recordAuthorDelivery: shape({ key: shape(key), exportId: uuid }),
  exportAuthorOutline: shape({ ref, digest, destination: (value) => text(1_024)(value) && isAbsolute(value as string) }),
  inspectEditorialContent: shape({ bookId: orNull(uuid) }),
  chooseEditorialContent: shape({ bookId: orNull(uuid), groupId: oneOf(...EDITORIAL_CONTENT_GROUP_IDS), version: count(1), ruleId: orNull(text(64)),
    action: oneOf('enable', 'disable', 'adopt', 'withdraw'), reason: text(1_000, 0), expectedSequence: count(0) }),
  previewLightEdit: shape(lightEdit),
  prepareLightEdit: shape({ ...lightEdit, previewId: uuid, selectedIds: list(id, MAX_ITEMS) }),
  confirmLightEdit: shape({ ...lightEdit, confirmationId: uuid }),
};

export function isWholeReviewOperation(operation: string): operation is WholeReviewOperation {
  return Object.hasOwn(FRAMES, operation);
}
export function validWholeReviewInput(operation: WholeReviewOperation, input: unknown): boolean {
  return FRAMES[operation](input);
}
