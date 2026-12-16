import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ReturnedTraceGap } from '../../shared/protocol/returned-identity.js';
import type {
  ConfirmedReturn, ConfirmReturnInput, ReturnedConfirmation, ReturnedLinkDoubt, ReturnedLinkKey, ReturnedLinkPreview, ReturnedLinkProblem, ReturnedRoundReview, WithdrawReturnInput,
} from '../../shared/protocol/returned-review.js';
import { canonicalJson, canonicalRecord } from '../analysis/canonical.js';
import { appendOnly } from '../append-only.js';
import type { DeliveryEnvironment } from '../delivery-drafts.js';
import { transact } from '../manuscript/bounded-kernel.js';
import { asString, requireStore, sha256, StoreError, type SqlRow } from '../store-records.js';
import { deliveredScope, ReturnedRefusal, returnedScope } from './identity-scope.js';

/**
 * The editor's word that one reimport answers one delivery (Issue #1912; ADR 0113 §5). The import records can agree with that and never
 * prove it. Both relations hang on the saved delivery and reimport, so they follow their Book; nothing else is written here, and a
 * withdrawal touches no decision, agreement or draft.
 */
export const RETURNED_REVIEW_SCHEMA_SQL = {
  returned_review_confirmations: `CREATE TABLE returned_review_confirmations (
    confirmation_id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL REFERENCES books(book_id),
    export_id TEXT NOT NULL REFERENCES author_outline_deliveries(export_id),
    reimport_record_id TEXT NOT NULL REFERENCES manuscript_reimport_records(reimport_record_id),
    revision_id TEXT NOT NULL REFERENCES manuscript_revisions(revision_id),
    client_command_id TEXT NOT NULL UNIQUE,
    request_sha256 TEXT NOT NULL CHECK(length(request_sha256) = 64),
    actor TEXT NOT NULL CHECK(actor = '本机编辑'),
    confirmed_at TEXT NOT NULL,
    canonical_json TEXT NOT NULL,
    sha256 TEXT NOT NULL CHECK(length(sha256) = 64)
  ) STRICT`,
  returned_review_withdrawals: `CREATE TABLE returned_review_withdrawals (
    confirmation_id TEXT PRIMARY KEY REFERENCES returned_review_confirmations(confirmation_id),
    client_command_id TEXT NOT NULL UNIQUE,
    reason TEXT NOT NULL CHECK(length(reason) >= 1),
    actor TEXT NOT NULL CHECK(actor = '本机编辑'),
    withdrawn_at TEXT NOT NULL
  ) STRICT`,
} as const;

export const RETURNED_REVIEW_TRIGGER_SQL = appendOnly(Object.fromEntries(
  Object.keys(RETURNED_REVIEW_SCHEMA_SQL).map((table) => [table, 'RETURNED_LINK_IMMUTABLE'])));

/** The records the relation rests on, as they read when the editor confirmed. They have to read the same for it to stand. */
interface LinkFacts {
  readonly delivered: { readonly revisionId: string; readonly reviewRunId: string; readonly ledgerRevision: number; readonly deliveredAt: string };
  readonly returned: { readonly importedAt: string; readonly revisionId: string };
}
interface SavedLink extends ConfirmedReturn {
  /** `null` when the record is not the one that was written, or its columns name another relation. It bears nothing out then. */
  readonly facts: LinkFacts | null;
  readonly doubts: readonly ReturnedLinkDoubt[];
  readonly withdrawn: { readonly at: string; readonly reason: string } | null;
}

const CONTRADICTED: Partial<Record<ReturnedTraceGap, string>> = {
  'lineage-elsewhere': '导入时已选定另一来源。请改选与它对应的送达，或重新导入并选对来源版本。',
  'delivered-not-ancestor': '请改选这份工作稿所依据的送达，或回到送达稿之后的稿次再重新导入。',
};
const problem = (code: string, detail: string, recovery: string): ReturnedLinkProblem => ({ code, detail, recovery });
const DAMAGED = problem('record-damaged', '确认时的记录与现在读到的不一致。', '请恢复本书数据后重试；已有决定和协商没有改动。');

export class ReturnedLinks {
  constructor(private readonly db: DatabaseSync, private readonly env: Pick<DeliveryEnvironment, 'allowed'>) {}

  /** For every consumer of the relation (#1909, #1911). Anything missing, doubtful or withdrawn is `null`, never a weaker yes. */
  confirmedReturn(key: ReturnedLinkKey): ConfirmedReturn | null {
    const link = this.#standing(key.bookId, key.reimportRecordId);
    if (link === null || link.exportId !== key.exportId || this.#problemOf(link, key.revisionId) !== null) return null;
    return { bookId: link.bookId, exportId: link.exportId, reimportRecordId: link.reimportRecordId, revisionId: key.revisionId, confirmationId: link.confirmationId, confirmedAt: link.confirmedAt };
  }

  preview(input: ReturnedLinkKey): ReturnedLinkPreview {
    const key = keyOf(input), standing = this.#standing(key.bookId, key.reimportRecordId);
    const { problems, doubts } = this.#check(key);
    return { key, problems, doubts, standing: standing && confirmedOf(standing) };
  }

  confirm(input: ConfirmReturnInput): void {
    transact(this.db, () => {
      const key = keyOf(input), doubts = [...input.doubts].sort(), request = canonicalRecord({ key, doubts }).digest;
      const repeated = this.db.prepare('SELECT request_sha256 FROM returned_review_confirmations WHERE client_command_id = ?').get(input.clientCommandId);
      if (repeated !== undefined) {
        requireStore(repeated.request_sha256 === request, 'RETURN_LINK_CONFLICT', '这次确认已用于另一组记录，没有写入。请重新打开后再确认。');
        return;
      }
      const checked = this.#check(key), refused = checked.problems[0];
      requireStore(refused === undefined && checked.facts !== null, 'RETURN_LINK_REFUSED', refused ? refused.detail + refused.recovery : DAMAGED.detail);
      const standing = this.#standing(key.bookId, key.reimportRecordId);
      if (standing !== null) {
        requireStore(standing.exportId === key.exportId, 'RETURN_LINK_STANDING', '这次返稿已确认对应另一次送达。需要更正时，请先撤回原来的确认。');
        // Saying it again adds nothing, unless what was confirmed no longer holds.
        requireStore(this.#problemOf(standing, key.revisionId) === null, 'RETURN_LINK_STANDING', '原来的确认已存疑。请先撤回，再重新确认。');
        return;
      }
      requireStore(canonicalJson(doubts) === canonicalJson(checked.doubts.map(({ code }) => code).sort()),
        'RETURN_LINK_DOUBTS', '还有需要你核对的疑点，或疑点已变。请重新查看后再确认。');
      const record = canonicalRecord({ key, facts: checked.facts, doubts });
      this.db.prepare(`INSERT INTO returned_review_confirmations
        (confirmation_id,book_id,export_id,reimport_record_id,revision_id,client_command_id,request_sha256,actor,confirmed_at,canonical_json,sha256)
        VALUES (?,?,?,?,?,?,?,'本机编辑',?,?,?)`).run(randomUUID(), key.bookId, key.exportId, key.reimportRecordId, key.revisionId,
        input.clientCommandId, request, new Date().toISOString(), record.json, record.digest);
    });
  }

  withdraw({ bookId, confirmationId, clientCommandId, reason }: WithdrawReturnInput): void {
    transact(this.db, () => {
      requireStore(this.db.prepare('SELECT 1 FROM returned_review_confirmations WHERE confirmation_id = ? AND book_id = ?').get(confirmationId, bookId) !== undefined,
        'RETURN_LINK_NOT_FOUND', '本书没有这条确认，请重新打开后再选。');
      const command = this.db.prepare('SELECT confirmation_id, reason FROM returned_review_withdrawals WHERE client_command_id = ?').get(clientCommandId);
      requireStore(command === undefined || (command.confirmation_id === confirmationId && command.reason === reason), 'RETURN_LINK_CONFLICT',
        '这次撤回已用于另一条确认，没有写入。请重新打开后再撤回。');
      // The first withdrawal and its reason stay; there is nothing left to take back.
      if (this.db.prepare('SELECT 1 FROM returned_review_withdrawals WHERE confirmation_id = ?').get(confirmationId) !== undefined) return;
      requireStore(reason.trim().length > 0, 'RETURN_LINK_REASON', '请写明撤回的原因。');
      this.db.prepare(`INSERT INTO returned_review_withdrawals(confirmation_id,client_command_id,reason,actor,withdrawn_at) VALUES (?,?,?,'本机编辑',?)`)
        .run(confirmationId, clientCommandId, reason, new Date().toISOString());
    });
  }

  list(bookId: string): ReturnedConfirmation[] {
    return this.#links('c.book_id = ?', bookId).map((link): ReturnedConfirmation => {
      const shown = { ...confirmedOf(link), doubts: link.doubts, withdrawn: link.withdrawn, latestRevisionId: link.revisionId, reviews: [] };
      if (link.withdrawn !== null) return { ...shown, state: 'withdrawn', problem: null };
      const found = this.#problemOf(link, link.revisionId);
      if (found !== null || link.facts === null) return { ...shown, state: 'doubtful', problem: found };
      return { ...shown, state: 'standing', problem: null, latestRevisionId: this.#round(link.facts)[0]!, reviews: this.#reviews(link.bookId, link.facts) };
    });
  }

  /** What the saved records say of a relation now. A refusal of either owner is an answer here, not an error. */
  #check(key: ReturnedLinkKey): { facts: LinkFacts | null; problems: ReturnedLinkProblem[]; doubts: ReturnedLinkPreview['doubts'] } {
    const refused = (found: ReturnedLinkProblem) => ({ facts: null, problems: [found], doubts: [] });
    try {
      const delivered = deliveredScope(this.db, key.bookId, key.exportId), scope = { bookId: key.bookId, revisionId: delivered.revision.revisionId, runId: delivered.reviewRunId };
      if (this.env.allowed(scope, 'read') !== true) return refused(problem('not-allowed', '当前权限不足，不能读取这次送达。', '请检查本书的权限后重试。'));
      const { importedAt, trace } = returnedScope(this.db, delivered, key.revisionId, key.reimportRecordId);
      const imported = this.db.prepare('SELECT coalesce(resulting_revision_id, previous_revision_id) id FROM manuscript_reimport_records WHERE reimport_record_id = ? AND book_id = ?')
        .get(key.reimportRecordId, key.bookId);
      if (importedAt === null || imported === undefined) return refused(DAMAGED);
      const facts: LinkFacts = { delivered: { revisionId: scope.revisionId, reviewRunId: scope.runId, ledgerRevision: delivered.ledgerRevision, deliveredAt: delivered.deliveredAt },
        returned: { importedAt, revisionId: asString(imported.id) } };
      const problems = trace.gaps.flatMap(({ code, detail }) => CONTRADICTED[code] === undefined ? [] : [problem(code, detail, CONTRADICTED[code])]);
      if (!this.#round(facts).includes(key.revisionId)) problems.push(problem('another-return', '所选稿次之后又重新导入过别的稿件，不再只是这份返稿。', '请选那一次导入，或选这次导入之后、下次导入之前的稿次。'));
      return { facts, problems, doubts: trace.gaps.flatMap(({ code, detail }) => code === 'lineage-unconfirmed' || code === 'later-delivery' ? [{ code, detail }] : []) };
    } catch (error) {
      if (error instanceof ReturnedRefusal) return refused(problem(error.refusal.code, error.refusal.reason, error.refusal.recovery));
      if (error instanceof StoreError) return refused(DAMAGED);
      throw error;
    }
  }

  /** Reads both owners again. A doubt the editor never saw makes the confirmation doubtful too. */
  #problemOf(link: SavedLink, revisionId: string): ReturnedLinkProblem | null {
    const { facts, problems, doubts } = this.#check({ ...keyOf(link), revisionId });
    if (problems.length > 0) return problems[0]!;
    if (canonicalJson(facts) !== canonicalJson(link.facts)) return DAMAGED;
    const unseen = doubts.find(({ code }) => !link.doubts.includes(code));
    return unseen === undefined ? null : problem(unseen.code, unseen.detail, '请核对后撤回，再重新确认。');
  }

  /** The revisions made from this return and from no later one, newest first: the manuscript this round is about. */
  #round({ returned }: LinkFacts): string[] {
    return this.db.prepare(`WITH RECURSIVE round(id) AS (SELECT ? UNION SELECT r.revision_id FROM round JOIN manuscript_revisions r ON r.parent_revision_id = round.id
      WHERE NOT EXISTS (SELECT 1 FROM manuscript_reimport_records x WHERE x.resulting_revision_id = r.revision_id))
      SELECT r.revision_id id FROM round JOIN manuscript_revisions r ON r.revision_id = round.id ORDER BY r.ordinal DESC`).all(returned.revisionId).map((row) => asString(row.id));
  }

  #reviews(bookId: string, facts: LinkFacts): ReturnedRoundReview[] {
    const round = new Set(this.#round(facts));
    return this.db.prepare(`SELECT r.review_run_id, l.ledger_id, r.manuscript_revision_id, v.revision_label FROM review_runs r JOIN review_ledgers l ON l.primary_review_run_id = r.review_run_id
      JOIN manuscript_revisions v ON v.revision_id = r.manuscript_revision_id WHERE r.book_id = ? AND r.created_at > ? ORDER BY r.ordinal DESC`).all(bookId, facts.returned.importedAt)
      .filter((row) => round.has(asString(row.manuscript_revision_id)))
      .map((row) => ({ reviewRunId: asString(row.review_run_id), ledgerId: asString(row.ledger_id), revisionId: asString(row.manuscript_revision_id), revisionLabel: asString(row.revision_label) }));
  }

  /** At most one confirmation stands for a return: {@link confirm} writes another only once it is withdrawn. */
  #standing(bookId: string, reimportRecordId: string): SavedLink | null {
    return this.#links('c.book_id = ? AND c.reimport_record_id = ? AND w.confirmation_id IS NULL', bookId, reimportRecordId)[0] ?? null;
  }

  #links(where: string, ...values: string[]): SavedLink[] {
    return this.db.prepare(`SELECT c.*, w.withdrawn_at, w.reason FROM returned_review_confirmations c LEFT JOIN returned_review_withdrawals w USING(confirmation_id)
      WHERE ${where} ORDER BY c.rowid DESC`).all(...values).map(savedLink);
  }
}

const keyOf = ({ bookId, exportId, reimportRecordId, revisionId }: ReturnedLinkKey): ReturnedLinkKey => ({ bookId, exportId, reimportRecordId, revisionId });
const confirmedOf = ({ confirmationId, confirmedAt, ...key }: ConfirmedReturn): ConfirmedReturn => ({ ...keyOf(key), confirmationId, confirmedAt });

function savedLink(row: SqlRow): SavedLink {
  const key: ReturnedLinkKey = { bookId: asString(row.book_id), exportId: asString(row.export_id), reimportRecordId: asString(row.reimport_record_id), revisionId: asString(row.revision_id) };
  const link = { ...key, confirmationId: asString(row.confirmation_id), confirmedAt: asString(row.confirmed_at),
    withdrawn: row.withdrawn_at === null ? null : { at: asString(row.withdrawn_at), reason: asString(row.reason) } };
  const json = asString(row.canonical_json);
  if (sha256(json) !== row.sha256) return { ...link, facts: null, doubts: [] };
  const saved = JSON.parse(json) as { key: ReturnedLinkKey; facts: LinkFacts; doubts: ReturnedLinkDoubt[] };
  return { ...link, facts: canonicalJson(saved.key) === canonicalJson(key) ? saved.facts : null, doubts: saved.doubts };
}
