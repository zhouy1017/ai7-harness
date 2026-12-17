import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ReviewFindingIdentity } from '../../src/shared/protocol/finding-dialogue.js';
import { sha256Hex } from '../../src/service/analysis/canonical.js';
import { transact } from '../../src/service/manuscript/bounded-kernel.js';
import { workingBlock } from '../../src/service/manuscript/working-positions.js';
import { findingContext } from '../../src/service/review/finding-context.js';
import { comparisonConditions, comparisonVerdict } from '../../src/service/review/model-comparison-conditions.js';
import { latestModelComparison, recordModelComparison, recordModelComparisonResult } from '../../src/service/review/model-comparison-store.js';

/**
 * One finished 换模型试读 for the review card's Journey (#1937). A trial is sent only on an ordinary-production connection, which a
 * provider-free Journey never has, so its panel is exercised over a record written here through the service's own two writers, and
 * the real refusal separately on the product as it is. That a real one is sent and recorded is proven at the service layer.
 *
 * Only for a closed, disposable Journey data root: the caller names the passage it authored itself, and any other is refused before
 * a byte is written. Names and words are synthetic.
 */
export const SEEDED_MODELS = { first: '合成模型甲', second: '合成模型乙' } as const;

export function seedModelComparison(input: { dataRoot: string; finding: ReviewFindingIdentity; authoredPassage: string; replacement: string; note: string }): { readonly comparisonId: string } {
  const db = new DatabaseSync(resolve(input.dataRoot, 'store', 'ai7.sqlite'));
  try {
    db.exec('PRAGMA foreign_keys = ON');
    const card = findingContext(db, input.finding), { source, frozen } = card;
    const block = workingBlock(db, card.branchId, source.blockId);
    if (card.passage !== input.authoredPassage || !card.pending || card.stale || frozen === null || block === undefined || latestModelComparison(db, input.finding) !== null) {
      throw new Error('MODEL_COMPARISON_SEED_REFUSED');
    }
    const conditions = comparisonConditions({ manuscriptLabel: '第 1 稿', categoryLabel: '合成类别', passageCount: 1, omittedPassages: 0, clauses: 3, brief: false, preferences: { count: 0, current: true },
      materials: { titles: [], current: true }, skills: [], tools: { first: true, second: 'to-check' }, web: false, laterStages: false, effort: { first: null, second: 'high' }, capacity: 'to-check', budget: { first: null, second: null } });
    const comparisonId = randomUUID(), startedAt = new Date().toISOString(), recipient = (modelLabel: string, effort: string | null) => ({ providerLabel: '合成渠道', modelLabel, effort });
    transact(db, () => {
      recordModelComparison(db, { schema: 'ai7.model-comparison/1', ...input.finding, comparisonId, clientCommandId: randomUUID(), startedAt, receipt: sha256Hex(comparisonId), categoryId: source.categoryId,
        categoryLabel: '合成类别', manuscript: { manuscriptId: card.manuscriptId, branchId: card.branchId, revisionId: card.manuscriptRevisionId },
        passages: [{ blockId: source.blockId, position: block.position, role: 'disputed', digest: block.digest }], omittedPassages: 0, conditions, verdict: comparisonVerdict(conditions),
        first: { recipient: recipient(SEEDED_MODELS.first, null), runRecordId: frozen.runRecordId, taskIntentId: frozen.taskId, planEnvelopeDigest: frozen.binding.planEnvelopeDigest,
          bindingDigest: frozen.binding.bindingDigest, promptContractDigest: frozen.binding.promptContractDigest },
        second: { recipient: recipient(SEEDED_MODELS.second, 'high'), binding: { ...frozen.connection, model: 'synthetic' }, credentialUpdatedAt: startedAt,
          promptContractDigest: frozen.binding.promptContractDigest, messageDigest: sha256Hex('synthetic'), tools: [], usageCeiling: null } });
      recordModelComparisonResult(db, comparisonId, { outcome: 'completed', recordedAt: startedAt, code: null, unplaced: 0, requests: 1, usage: null, items: [{ itemId: 'synthetic-second', blockId: source.blockId,
        fromGrapheme: source.fromGrapheme, toGrapheme: source.toGrapheme, quote: source.quote, note: input.note, severityLabel: '提示', replacement: input.replacement }] });
    });
    return { comparisonId };
  } finally { db.close(); }
}
