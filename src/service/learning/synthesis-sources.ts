import type { DatabaseSync } from 'node:sqlite';
import type { ReviewFindingIdentity } from '../../shared/protocol/finding-dialogue.js';
import type { LearningEventVersion, LearningEventVersionReference, LearningExplicitIntent, LearningOriginalReference } from '../../shared/protocol/learning.js';
import { REVIEW_IGNORE_DEFAULT_REASON } from '../../shared/protocol/review-runs.js';
import { graphemesOf } from '../../shared/mark-anchor.js';
import { canonicalJson, canonicalRecord, sha256Hex } from '../analysis/canonical.js';
import type { EditorialLearningStoreHost as Host } from '../house-review-preference.js';
import { learningMaterialDigest } from '../learning-eligibility.js';
import { findingContext } from '../review/finding-context.js';
import { findingHistory, readReviewFindingAdoption } from '../review/finding-dialogue.js';
import { isAuthorReturn } from './author-returns.js';
import { admissionOf, readLearningEventProcessing, readLearningMaterialEvent } from './material-events.js';
import { decisionReferences, sourcesOfMark } from './material-sources.js';
import { EditorialLearningLedger } from './ledger.js';

export class InvalidObservation extends Error {}
export function verify(ok: unknown): asserts ok {
  if (!ok) throw new InvalidObservation('LEARNING_SOURCE_OR_RESULT_INVALID');
}

export function eligibleEvent(host: Pick<Host, 'authority' | 'memoryFacade'>, ref: LearningEventVersionReference) {
  const db = host.authority;
  const found = readLearningMaterialEvent(db, ref.eventKey);
  if (!found || found.version.version !== ref.version || found.event.operationalScope !== 'ordinary-production' ||
    canonicalRecord(found.event.identity).digest !== ref.eventKey) return null;
  const { event, version } = found;
  const state = readLearningEventProcessing(db, ref.eventKey, ref.version)?.state;
  if (state !== 'processed' && state !== 'processing' && state !== 'queued') return null;
  if (isAuthorReturn(db, event)) return null;
  const standing = admissionOf(db, event.bookId, version.materials);
  if (!('admission' in standing)) return null;
  if (event.identity.kind === 'manual-edit-journal') {
    const status = host.memoryFacade().manualEditStanding(event.bookId, version.materials[0]!.materialKey);
    if (status !== 'book' && status !== 'house') return null;
  }
  return { event, version, house: standing.admission.scope === 'house' && version.admission.scope === 'house' };
}

// An editor limit anywhere in the selected prefix defeats an earlier wider instruction.
function bookOnly(words: string): boolean {
  const text = words.normalize('NFKC').replace(/\s+/gu, '');
  return /这次|本次|仅此|本书专用|本书内|本书为限|(?:仅|只|限于|限在).{0,6}(?:本书|这本|此书|该书|本册|这篇|本篇|本文|当前书|当前图书)/u.test(text) ||
    /(?:不要|不能|不可|不得|不用|禁止|切勿|勿|别|不).{0,8}(?:跨书|其他书|其他图书|全社|所有书|别的书)|(?:全社|跨书|其他书|所有书).{0,4}(?:不适用|不推广|除外)/u.test(text) ||
    /\b(?:this book only|only (?:in|for) this book|not (?:for|in) (?:other|all) books)\b/iu.test(words);
}

// The scope must govern the instruction. Negating an editing practice after the scope is valid.
export function explicitHouse(words: string): boolean {
  const text = words.normalize('NFKC').trim();
  const uncertain = /[?？]|是否|如果|假如|可能|能否|也许|看情况|酌情|建议吗|例如|比如|不确定|不一定|视情况|能不能|要不要|或许|或者|还是|\b(?:maybe|whether)\b/iu;
  const restricted = /这次|本书|此书|这本|仅限|只限|除外|例外|取消|\b(?:except|this book|only)\b/iu;
  const negatedScope = /(?:不|勿|别|禁止)(?:要|得|用|再)?(?:适用|推广|用于|应用|扩展|扩及|扩大|覆盖|限于|跨书)/u;
  if (uncertain.test(text) || restricted.test(text) || negatedScope.test(text.replace(/\s+/gu, ''))) return false;
  if (/^(?:please\s+)?(?:always\s+)?(?:for|in|across)\s+all books[,\s]+(?:always |please |do not |never )?(?:use|check|avoid|keep|prefer|replace|apply)\s+\S/iu.test(text)) return true;
  const scope = /^(?:请)?(?:以后|今后|往后|始终|每次)?[,，]?(?:全社|所有书籍?|跨书)(?:以后|今后|往后)?[,，]?(?:请)?(.+)$/u.exec(text.replace(/\s+/gu, ''));
  if (!scope) return false;
  const practice = scope[1]!;
  return /^(?:统一|都|一律|按|须|必须|应当|应该|务必|采用|使用|检查|避免|禁止|不要|不得|勿|别|保留|区分|改用|遵守|遵循|坚持|保持|优先|规范|不再|不用|不许)[\p{L}\p{N}“「『《]/u.test(practice) &&
    !/(?:这个词|一词|字样|这几个字|这两个字|不要记|不用记|不适合|不包括|并非|指的是|的意思|吗[。!]?$)/u.test(practice);
}

export function permitsHouse(source: Pick<ReturnType<typeof resolveObservation>, 'house'|'explicit'|'words'>): boolean {
  return source.house && !bookOnly(source.words) && (source.explicit === null || explicitHouse(source.words));
}

export function instruction(text: string, source: LearningOriginalReference, field: 'editor-question' | 'editor-reason'): LearningExplicitIntent | null {
  // Only complete, affirmative editor instructions. Preserve the exact range in the immutable original.
  if (!/^(?:请)?(?:以后|今后|往后|始终|一律|每次|本书以后|全社(?:以后|今后|一律|统一)|所有书都|always\b)/iu.test(text.trim()) ||
    /[?？]|是否|如果|假如|这次|可能|能否|建议吗|不要记|不用记|取消|例如|也许|看情况|酌情/u.test(text)) return null;
  return { kind: 'editor-words', source, field, fromGrapheme: 0, toGrapheme: graphemesOf(text).length };
}

/**
 * A rejection or an ignore the editor said nothing about implies no preference either way (ADR 0115 §5): no reason, no words on
 * the card and no request to remember it. The words 忽略 fills in by itself are not a reason.
 */
export function withoutPreference(db: DatabaseSync, { finalDecision, explicitIntent, originals }: LearningEventVersion): boolean {
  if (finalDecision === null || explicitIntent !== null || originals.some(({ kind }) => kind === 'finding-turn')) return false;
  return finalDecision.kind === 'rejected' ? finalDecision.reason === null : finalDecision.kind === 'ignored' &&
    db.prepare('SELECT reason FROM review_finding_dispositions WHERE disposition_id=?').get(finalDecision.decision.id)?.reason === REVIEW_IGNORE_DEFAULT_REASON;
}

/**
 * Which version of a finding now stands in the manuscript, and the text the editor wrote over it. Deciding adopts nothing until
 * it is applied, and an AI version adopted on a card that shares this mark is never passed off as the editor's words.
 */
function adoptedVersion(db: DatabaseSync, finding: ReviewFindingIdentity, decision: LearningEventVersion['finalDecision'], replacement: string | null) {
  const row = decision?.decision.kind !== 'proposal-decision' ? undefined : db.prepare(`SELECT d.disposition, d.edited_text, i.proposed_text,
    EXISTS(SELECT 1 FROM manuscript_effect_targets t WHERE t.item_id=d.item_id AND t.decision_id=d.decision_id) applied
    FROM proposal_item_decisions d JOIN proposal_change_items i USING(item_id) WHERE d.decision_id=?`).get(decision.decision.id);
  const applied = row?.applied === 1;
  const adoption = readReviewFindingAdoption(db, finding);
  const aiVersion = adoption !== null && db.prepare('SELECT 1 FROM review_finding_adoptions WHERE effect_id=? AND revision_id IS NOT NULL').get(adoption.effectId) !== undefined;
  return { original: applied && row.disposition === 'accepted' && row.proposed_text === replacement,
    revisionId: applied ? adoption?.revisionId ?? null : null,
    editorEdit: row?.disposition === 'accepted-with-edit' && !aiVersion ? { text: String(row.edited_text), adopted: applied } : null };
}

/** Resolve the immutable prefix afresh. Only the closed fields below enter the model packet. */
export function resolveObservation(host: Host, ref: LearningEventVersionReference, bookId: string) {
  const found = eligibleEvent(host, ref);
  verify(found && found.event.bookId === bookId);
  const db = host.authority;
  const { event, version } = found;
  const { identity } = event;
  const { finalDecision, originals, materials } = version;
  const body: Record<string, unknown> = {};
  verify(!version.explicitIntent || version.explicitIntent.kind === 'editor-words' ||
    (identity.kind === 'review-finding' && version.explicitIntent.kind === 'button') ||
    (identity.kind === 'supervision-directive' && version.explicitIntent.kind === 'supervision'));
  let explicit = version.explicitIntent;
  // No model or caller may pre-assert oral intent. Derive it again from the exact eligible author field.
  if (explicit?.kind === 'editor-words') explicit = null;
  let words = '';
  const editorFields: string[] = [];
  const original = (kind: LearningOriginalReference['kind'], id: string, digest: string) => {
    const source = originals.find(entry => entry.kind === kind && entry.id === id);
    verify(source?.sha256 === digest);
    return source;
  };
  if (identity.kind === 'manual-edit-journal' || identity.kind === 'word-tracked-edit') {
    verify(!explicit && !finalDecision);
    const ids = materials.map(material => {
      const row = db.prepare("SELECT signal_id FROM learning_signals WHERE book_id=? AND json_extract(canonical_json,'$.source.materialKey')=?").get(bookId, material.materialKey);
      verify(row);
      return String(row.signal_id);
    });
    const bundle = host.memoryFacade().prepareCuration(bookId, ids);
    verify(bundle.state === 'ready');
    for (const [i, { source }] of bundle.sources.entries()) {
      verify(source.materialDigest === materials[i]?.materialDigest);
      if (identity.kind === 'manual-edit-journal') {
        verify('commandGroupId' in source && source.commandGroupId === identity.commandGroupId);
        original('manual-command', identity.commandGroupId, source.evidenceDigest);
      } else {
        verify('sourceDigest' in source && source.sourceDigest === identity.sourceDigest);
        original('word-import', source.importCommitId, source.sourceDigest);
      }
    }
    body.observations = bundle.examples;
  } else if (identity.kind === 'supervision-directive') {
    const directive = host.memoryFacade().directives('ordinary-production').find(d => d.directiveId === identity.directiveId);
    verify(directive?.scope.kind === 'book' && directive.scope.bookId === bookId && directive.effect === 'guide' &&
      explicit?.kind === 'supervision' && explicit.directiveId === directive.directiveId);
    original('supervision-directive', identity.directiveId, canonicalRecord(directive).digest);
    body.editorDirective = words = directive.text;
    editorFields.push(directive.text);
  } else if (identity.kind === 'review-finding') {
    const card = findingContext(db, identity);
    verify(card.bookId === bookId && card.frozen?.scope === 'ordinary-production' && card.frozen.taskId === event.businessTaskId);
    original('finding', identity.findingId, card.digest);
    const { quote, note, replacement, blockId, fromGrapheme, toGrapheme } = card.source;
    const adopted = adoptedVersion(db, identity, finalDecision, replacement);
    body.finding = { quote, aiObservation: note, aiReplacement: replacement, adopted: adopted.original };
    body.editorEdit = adopted.editorEdit;
    const { turns, revisions } = findingHistory(db, identity);
    if (originals.some(o => o.kind === 'finding-turn')) verify(originals.some(o => o.kind === 'review-plan'));
    if (originals.some(o => o.kind === 'review-plan')) {
      original('review-plan', card.frozen.taskId, card.frozen.binding.planEnvelopeDigest);
      original('manuscript-revision', card.manuscriptRevisionId, canonicalRecord({ blockId, fromGrapheme, toGrapheme, revisionId: card.manuscriptRevisionId }).digest);
    }
    const target = explicit?.kind === 'button' ? explicit.target : null;
    let selected = false;
    const prefix = originals.filter(o => o.kind === 'finding-turn');
    verify(prefix.length <= turns.length && prefix.every((entry,i) => turns[i]?.turnId === entry.id));
    body.dialogue = turns.slice(0, prefix.length).flatMap(turn => {
      const source = original('finding-turn', turn.turnId, canonicalRecord(turn).digest);
      if (turn.outcome === 'outcome-unknown') return [];
      const revision = revisions.find(r => r.turnId === turn.turnId);
      if (revision) original('finding-revision', revision.revisionId, canonicalRecord(revision).digest);
      const marked = target?.kind === 'turn' ? target.turnId === turn.turnId : !!target && revision?.revisionId === target.revisionId;
      editorFields.push(turn.question);
      if (marked) { selected = true; words = turn.question; }
      if (finalDecision && !explicit) {
        explicit = instruction(turn.question, source, 'editor-question');
        if (explicit) words = turn.question;
      }
      return [{ ordinal: turn.ordinal, editorQuestion: turn.question, aiAnswer: turn.answer, marked: marked ? target!.kind : null,
        aiRevision: revision ? { observation: revision.observation, replacement: revision.replacement, adopted: revision.revisionId === adopted.revisionId } : null }];
    });
    verify(!target || selected);
    const adoption = readReviewFindingAdoption(db, { reviewRunId: identity.reviewRunId, findingId: identity.findingId });
    if (originals.some(o => o.kind === 'apply-effect')) {
      verify(adoption);
      original('apply-effect', adoption.effectId, canonicalRecord(adoption).digest);
    }
  } else {
    verify(finalDecision);
    for (const rev of originals.filter(o => o.kind === 'manuscript-revision')) {
      verify(db.prepare('SELECT revision_digest FROM manuscript_revisions WHERE revision_id=?').get(rev.id)?.revision_digest === rev.sha256);
    }
  }
  if (finalDecision) {
    const { decision, kind, reason } = finalDecision;
    let editorReason: string | null = null;
    if (decision.kind === 'proposal-decision') {
      const candidate = new EditorialLearningLedger(db).decisionMaterial(decision.id);
      verify(candidate && materials.some(m => m.materialKey === candidate.materialKey && m.materialDigest === learningMaterialDigest(candidate)) &&
        canonicalJson(decisionReferences(db, decision.id)) === canonicalJson({ decision, reason }));
      const current = db.prepare(`SELECT d.disposition, m.book_id, m.mark_id FROM proposal_item_decisions d JOIN proposal_change_items i USING(item_id)
        JOIN editorial_marks m USING(mark_id) WHERE d.decision_id=? AND NOT EXISTS
        (SELECT 1 FROM proposal_item_decisions newer WHERE newer.item_id=d.item_id AND newer.ordinal>d.ordinal)
        AND NOT EXISTS (SELECT 1 FROM proposal_conflict_outcomes c WHERE c.decision_id=d.decision_id)`).get(decision.id);
      verify(current?.book_id === bookId && current.disposition === kind &&
        sourcesOfMark(db, String(current.mark_id)).some(s => canonicalRecord(s.identity).digest === event.eventKey));
      const c = candidate.content as { currentText: string; proposedText: string; editedText: string|null; reason: string|null; reasonSource: string|null };
      if (identity.kind === 'proposal-decision') body.suggestion = { before: c.currentText, proposal: c.proposedText, edited: c.editedText };
      if (c.reasonSource !== 'suggested') editorReason = c.reason;
      else body.suggestedReason = c.reason;
    } else {
      verify(decision.kind === 'review-disposition' && kind === 'ignored');
      const row = db.prepare('SELECT d.* FROM review_finding_dispositions d JOIN review_runs r USING(review_run_id) WHERE d.disposition_id=? AND r.book_id=?').get(decision.id, bookId);
      verify(row && row.sha256 === decision.sha256 && sha256Hex(String(row.canonical_json)) === decision.sha256);
      verify(identity.kind === 'review-finding' && reason?.id === decision.id &&
        db.prepare(`SELECT 1 FROM review_findings a JOIN review_findings b
          ON (a.review_run_id=b.review_run_id AND a.finding_id=b.finding_id OR a.mark_id=b.mark_id)
          WHERE a.review_run_id=? AND a.finding_id=? AND b.review_run_id=? AND b.finding_id=?`)
          .get(identity.reviewRunId, identity.findingId, String(row.review_run_id), String(row.finding_id)));
      if (row.reason !== REVIEW_IGNORE_DEFAULT_REASON) editorReason = String(row.reason);
    }
    if (editorReason && reason && !explicit) {
      explicit = instruction(editorReason, reason, 'editor-reason');
      if (explicit) words = editorReason;
    }
    if (editorReason) editorFields.push(editorReason);
    body.editorReason = editorReason;
  }
  verify(identity.kind !== 'review-finding' || finalDecision || explicit?.kind === 'button');
  if (explicit?.kind === 'editor-words') {
    const intent = explicit;
    body.intentField = { field: intent.field, turn: intent.field === 'editor-question'
      ? originals.filter(o => o.kind === 'finding-turn').findIndex(o => o.id === intent.source.id) + 1 : null };
  }
  return { ...found, house: found.house && !editorFields.some(bookOnly), explicit, words, data: { kind: identity.kind, dimension: event.editorialDimension,
    disposition: finalDecision?.kind ?? null, intent: explicit?.kind ?? null, ...body } };
}
