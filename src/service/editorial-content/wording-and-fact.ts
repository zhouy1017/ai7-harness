import type { ClaimProposition, ContentAnchor, WordingAndFact } from '../../shared/protocol/editorial-content.js';
import { sha256Hex } from '../analysis/canonical.js';
import { locateExactQuotation } from '../analysis/factual-review-contract.js';
import type { ResearchEvidenceLedger } from '../research-evidence.js';
import type { ContentRule } from './catalogue.js';
import type { ManuscriptSource } from './manuscript-source.js';

export interface ClaimToAssess {
  readonly anchor: ContentAnchor | null;
  readonly context: 'real-world' | 'fiction' | 'quotation' | 'uncertain-speaker';
  readonly propositions: readonly ClaimProposition[];
}
export interface KeptPage { readonly url: string; readonly capturedAt: string; readonly text: string }
/** A page this computer fetched in full and kept for this Book, or null. */
export type KeptPageReader = (evidenceId: string) => KeptPage | null;

/** The existing evidence ledger decides what was read: an excerpt, a failed fetch or another Book's page is not a page here. */
export function keptPagesOf(ledger: Pick<ResearchEvidenceLedger, 'source'>, bookId: string): KeptPageReader {
  return (evidenceId) => {
    let kept;
    try { kept = ledger.source(bookId, evidenceId); }
    catch (error) {
      // A damaged record must still be reported; only an id this Book does not hold reads as "not kept".
      if (error instanceof Error && 'code' in error && (error.code === 'RESEARCH_EVIDENCE_NOT_FOUND' || error.code === 'RESEARCH_EVIDENCE_INVALID')) return null;
      throw error;
    }
    return kept.captureState === 'full-text' && kept.content !== null ? { url: kept.url, capturedAt: kept.capturedAt, text: kept.content } : null;
  };
}

type PropositionResult = WordingAndFact['propositions'][number];

/**
 * K04: what the manuscript says, what is claimed, and what outside evidence shows, kept as three answers. A lead or a page that
 * was not kept settles nothing, and evidence for one proposition never settles another.
 */
export function assessWordingAndFact(rule: ContentRule, claim: ClaimToAssess, source: ManuscriptSource, readPage: KeptPageReader): WordingAndFact {
  const { anchor, context } = claim;
  const unread = anchor === null ? null : source.unread(anchor);
  const wording: WordingAndFact['wording'] = anchor === null ? { state: 'missing', reason: '没有给出原文位置。' }
    : unread === null ? { state: 'verbatim', anchor }
    : unread === 'paragraph-missing' ? { state: 'missing', reason: '所在段落已经不在这一稿里。' }
    : { state: 'context-only', reason: '只能定位到这一段，所引文字与原文不一致。' };
  const propositions = claim.propositions.map((proposition): PropositionResult => {
    if ((rule.params.notForFacts as readonly string[]).includes(context)) {
      return { propositionId: proposition.propositionId, state: 'not-applicable', independentSources: 0, evidence: [], reason: '虚构情节不按外部事实判断。' };
    }
    const supports = new Set<string>();
    const contradicts = new Set<string>();
    const evidence = proposition.evidence.map((item): PropositionResult['evidence'][number] => {
      if (item.kind === 'lead') return { evidenceId: null, level: 'lead', reason: '只是线索，原页没有读过。', url: null, capturedAt: null };
      const page = readPage(item.evidenceId);
      if (page === null) return { evidenceId: item.evidenceId, level: 'lead', reason: '本机没有留存这一页的全文，未读、未核实。', url: null, capturedAt: null };
      const found = item.passage.trim() !== '' && locateExactQuotation(page.text, item.passage).state !== 'not-found';
      // One text carried by several sites is one source.
      if (found) (item.stance === 'supports' ? supports : contradicts).add(sha256Hex(page.text.replace(/\s+/gu, '')));
      return { evidenceId: item.evidenceId, level: found ? 'passage-located' : 'page-read', url: page.url, capturedAt: page.capturedAt,
        reason: !found ? '原页已留存，但没有找到所引的段落。' : item.stance === 'supports' ? '已在留存的原页找到支持的段落。' : '已在留存的原页找到相反的段落。' };
    });
    const state = supports.size > 0 && contradicts.size > 0 ? 'conflicting' : supports.size > 0 ? 'supported' : contradicts.size > 0 ? 'contradicted' : 'unresolved';
    const reason = {
      unresolved: evidence.some((item) => item.level === 'page-read') ? '读过的页面没有相关段落，继续待核。' : '还没有读到可用的原页，继续待核。',
      conflicting: '来源互相矛盾，两边都保留。',
      contradicted: context === 'real-world' ? '留存的原页与这个命题不符。' : '来源与这句话不符；引文或说话人不明时先请编辑复核，不直接改字。',
      supported: '留存的原页支持这个命题；稿件用字另行核对。',
    }[state];
    return { propositionId: proposition.propositionId, state, independentSources: new Set([...supports, ...contradicts]).size, evidence, reason };
  });
  const complete = propositions.length > 0 && propositions.every((item) => item.state !== 'unresolved' && item.state !== 'conflicting');
  return { wording, propositions, state: complete ? 'complete' : 'partly-open', ruleVersion: rule.version };
}
