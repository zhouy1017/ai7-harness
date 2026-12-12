import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ReviewFindingDialogueTurn, ReviewFindingIdentity, ReviewFindingRevision } from '../../src/shared/protocol/finding-dialogue.js';
import { transact } from '../../src/service/manuscript/bounded-kernel.js';
import { findingContext } from '../../src/service/review/finding-context.js';
import { appendFindingTurn, findingHistory, readReviewFindingAdoption } from '../../src/service/review/finding-dialogue.js';

/**
 * A finding's dialogue history for the review card's Journeys (#1770 C2). A follow-up is answered only on an ordinary-production
 * connection, which a provider-free Journey never has, so the card's reading, paging, comparison, return, one Apply, remembering
 * and restart are exercised over a history written here — and the real refused send separately, on the product as it is.
 *
 * It writes what `FindingOperations.follow` writes for each exchange, through the same serializer (`appendFindingTurn`): the send
 * marker, then the completed turn with its 修正 when the reply changes the version it was asked of. The binding on every turn is
 * the finding's own frozen binding as `findingContext` reads it. It depends on the two record tables that serializer owns
 * (`review_finding_dialogue_turns`, `review_finding_revisions`) and on nothing else of the schema. It records no adoption, no
 * learning material and no remembered target: those are the editor's own presses in the Journey.
 *
 * Only for a closed, disposable Journey data root: the caller names the passage it authored itself, and a finding whose pinned
 * passage is anything else, or which is not pending, current and untouched, is refused before a byte is written.
 */
export type SeededReply =
  | { readonly kind: 'explanation'; readonly answer: string }
  | { readonly kind: 'revision'; readonly answer: string; readonly observation: string; readonly replacement: string | null }
  /** A send that was started and never answered: only its marker stands. */
  | { readonly kind: 'unknown' };

export interface SeededExchange {
  readonly question: string;
  /** The 修正 the question was asked of, by its ordinal; `null` for 原建议. */
  readonly basedOnRevision: number | null;
  readonly reply: SeededReply;
}

export interface SeededFindingDialogue {
  readonly turns: number;
  readonly revisions: number;
  readonly records: number;
  readonly unknownTurns: number;
  /** The frozen route and model the turns are bound to: what the ordinary card must never show. */
  readonly binding: { readonly route: string; readonly model: string };
}

class SeedRefused extends Error {
  constructor(code: string) { super(`FINDING_DIALOGUE_SEED_${code}`); }
}
function requireSeed(condition: unknown, code: string): asserts condition {
  if (!condition) throw new SeedRefused(code);
}

export function seedFindingDialogue(input: { dataRoot: string; finding: ReviewFindingIdentity; authoredPassage: string;
  exchanges: ReadonlyArray<SeededExchange> }): SeededFindingDialogue {
  const db = new DatabaseSync(resolve(input.dataRoot, 'store', 'ai7.sqlite'));
  try {
    db.exec('PRAGMA foreign_keys = ON');
    const { finding } = input;
    const card = findingContext(db, finding);
    requireSeed(card.passage === input.authoredPassage, 'NOT_THE_AUTHORED_PASSAGE');
    requireSeed(card.pending && !card.stale, 'FINDING_NOT_OPEN');
    requireSeed(card.frozen !== null, 'FINDING_NOT_MODEL_REVIEWED');
    requireSeed(findingHistory(db, finding).nextRecord === 1 && readReviewFindingAdoption(db, finding) === null, 'FINDING_ALREADY_HAS_HISTORY');
    const binding = card.frozen.binding;
    let unknownTurns = 0;
    transact(db, () => {
      for (const exchange of input.exchanges) {
        const history = findingHistory(db, finding);
        const base = exchange.basedOnRevision === null ? null : history.revisions.find((revision) => revision.ordinal === exchange.basedOnRevision);
        requireSeed(base !== undefined, 'UNKNOWN_BASE_REVISION');
        const common = { ...finding, clientCommandId: randomUUID(), basedOnRevisionId: base?.revisionId ?? null, question: exchange.question,
          binding, ordinal: history.turns.length + 1 };
        appendFindingTurn(db, { ...common, turnId: randomUUID(), recordedAt: new Date().toISOString(), outcome: 'outcome-unknown', answer: null },
          history.nextRecord, null, true);
        const { reply } = exchange;
        if (reply.kind === 'unknown') { unknownTurns += 1; continue; }
        const turnId = randomUUID();
        const recordedAt = new Date().toISOString();
        // As the service decides it: a reply is a 修正 only when it changes the version it was asked of.
        const changed = reply.kind === 'revision' && (reply.observation !== (base ? base.observation : card.source.note) ||
          reply.replacement !== (base ? base.replacement : card.source.replacement));
        const revision: ReviewFindingRevision | null = reply.kind === 'revision' && changed ? { ...finding, revisionId: randomUUID(),
          ordinal: history.revisions.length + 1, turnId, previousRevisionId: common.basedOnRevisionId, observation: reply.observation,
          replacement: reply.replacement, recordedAt } : null;
        requireSeed(reply.kind !== 'revision' || revision !== null, 'REVISION_CHANGES_NOTHING');
        const turn: ReviewFindingDialogueTurn = { ...common, turnId, recordedAt, usage: null, outcome: revision ? 'revision' : 'explanation', answer: reply.answer };
        appendFindingTurn(db, turn, history.nextRecord + 1, revision);
      }
    });
    const written = findingHistory(db, finding);
    const expectedRevisions = input.exchanges.filter((exchange) => exchange.reply.kind === 'revision').length;
    requireSeed(written.turns.length === input.exchanges.length && written.revisions.length === expectedRevisions &&
      written.turns.every((turn, index) => turn.ordinal === index + 1) &&
      written.turns.filter((turn) => turn.answer === null).length === unknownTurns, 'HISTORY_READS_BACK_DIFFERENTLY');
    requireSeed(db.prepare('PRAGMA foreign_key_check').all().length === 0, 'FOREIGN_KEYS');
    requireSeed(db.prepare('PRAGMA quick_check').get()?.['quick_check'] === 'ok', 'INTEGRITY');
    // Still open, current and unadopted: nothing written here decides the finding.
    const after = findingContext(db, finding);
    requireSeed(after.pending && !after.stale && readReviewFindingAdoption(db, finding) === null, 'FINDING_STATE_CHANGED');
    return { turns: written.turns.length, revisions: written.revisions.length, records: written.nextRecord - 1, unknownTurns,
      binding: { route: binding.route, model: binding.model } };
  } finally {
    db.close();
  }
}
