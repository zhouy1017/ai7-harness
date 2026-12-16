import { REVEAL_OBSTACLES, type ContentAnchor, type EvidencePlace, type KnowledgeEntry, type KnowledgeTimeline, type PremiseRecheck, type RevealCandidate, type RevealJudgement, type RevealObstacle } from '../../shared/protocol/editorial-content.js';
import type { ContentRule } from './catalogue.js';
import type { ManuscriptSource } from './manuscript-source.js';

/**
 * K03: who learned what, and when. Every entry is read back from the manuscript first. What the reader knows is kept apart from
 * what a person in the story knows, and a person's own statement or an inference never confirms anything.
 */
export function knowledgeTimeline(rule: ContentRule, entries: readonly KnowledgeEntry[], source: ManuscriptSource): KnowledgeTimeline {
  const confirming = rule.params.confirmingModes as readonly string[];
  const pending: KnowledgeTimeline['pending'][number][] = [];
  const placed = entries.flatMap((entry) => {
    const reason = source.unread(entry.anchor);
    if (reason !== null) { pending.push({ entryId: entry.entryId, reason }); return []; }
    return [{ entry, place: { entryId: entry.entryId, position: source.paragraph(entry.anchor.blockId)!.position, anchor: entry.anchor } satisfies EvidencePlace }];
  }).sort((a, b) => a.place.position - b.place.position || a.place.anchor.fromGrapheme - b.place.anchor.fromGrapheme);
  const waiting = new Set(pending.map((item) => item.entryId));
  return {
    pending,
    matters: [...new Set(entries.map((entry) => entry.matter))].map((matter) => {
      const own = placed.filter((item) => item.entry.matter === matter);
      const confirms = (entry: KnowledgeEntry): boolean => entry.role === 'confirmation' && confirming.includes(entry.mode);
      const reader = own.filter((item) => item.entry.holder.kind === 'reader');
      const names = [...new Set(entries.flatMap((entry) => entry.matter === matter && entry.holder.kind === 'character' ? [entry.holder.name] : []))];
      return {
        matter,
        reader: { firstClue: reader.find((item) => item.entry.role !== 'use')?.place ?? null, confirmed: reader.find((item) => confirms(item.entry))?.place ?? null },
        characters: names.map((name) => {
          const holds = (entry: KnowledgeEntry): boolean => entry.holder.kind === 'character' && entry.holder.name === name;
          const person = own.filter((item) => holds(item.entry));
          const learned = person.find((item) => confirms(item.entry));
          const firstUse = person.find((item) => item.entry.role === 'use');
          const open = entries.some((entry) => entry.matter === matter && holds(entry) && waiting.has(entry.entryId));
          const early = firstUse !== undefined && (learned === undefined || person.indexOf(firstUse) < person.indexOf(learned));
          return { name, learned: learned?.place ?? null, firstUse: firstUse?.place ?? null,
            state: open ? 'pending' as const : early ? 'used-before-learned' as const : 'consistent' as const };
        }),
      };
    }),
  };
}

const OBSTACLE_WORDS: Readonly<Record<RevealObstacle, string>> = { 'restricted-viewpoint': '受限视角', misdirection: '有意误导', 'delayed-revelation': '延迟揭示' };

/** K03: a claim about timing is raised only after its passages are read back and no counterexample stands. */
export function judgeReveal(rule: ContentRule, candidate: RevealCandidate, source: ManuscriptSource): RevealJudgement {
  const passages = [
    { role: 'primary' as const, anchor: candidate.primary },
    ...candidate.premises.map((anchor) => ({ role: 'premise' as const, anchor })),
    ...candidate.counterexamples.flatMap((item) => item.anchor === null ? [] : [{ role: 'counterexample' as const, anchor: item.anchor }]),
  ];
  const words = { primary: '主依据', premise: '远处前提', counterexample: '反例' };
  const open: string[] = [];
  if (candidate.readFrom === 'summary') open.push('只读到摘要，需要读回原文。');
  if (candidate.premises.length === 0) open.push('没有写明远处前提。');
  for (const passage of passages) {
    const reason = source.unread(passage.anchor);
    if (reason !== null) open.push(`${words[passage.role]}${reason === 'paragraph-missing' ? '所在段落已经不在' : '与原文不一致'}。`);
  }
  for (const kind of (rule.params.obstacles as readonly RevealObstacle[]).filter((item) => REVEAL_OBSTACLES.includes(item))) {
    if (!candidate.counterexamples.some((item) => item.kind === kind && item.reason.trim() !== '')) open.push(`还没有用“${OBSTACLE_WORDS[kind]}”反驳过。`);
  }
  const evidence = passages.filter((passage) => source.unread(passage.anchor) === null)
    .map((passage) => ({ ...passage.anchor, role: passage.role, paragraphDigest: source.paragraph(passage.anchor.blockId)!.digest }));
  const result = (state: RevealJudgement['state'], reasons: readonly string[]): RevealJudgement => ({ state, reasons, candidate, evidence, ruleVersion: rule.version });
  if (open.length > 0) return result('pending', open);
  const standing = candidate.counterexamples.filter((item) => item.result === 'stands');
  if (standing.length > 0) return result('keep', standing.map((item) => `${OBSTACLE_WORDS[item.kind]}仍能解释：${item.reason}`));
  const missing = ([['claim', '判断'], ['smallestChange', '最小改法'], ['costOfLeaving', '不改的代价'], ['authorQuestion', '给作者的问题']] as const)
    .filter(([key]) => candidate[key].trim() === '');
  return missing.length > 0 ? result('pending', missing.map(([, label]) => `还没有写明${label}。`))
    : result('raise', candidate.counterexamples.map((item) => `${OBSTACLE_WORDS[item.kind]}已有回答：${item.reason}`));
}

/** K03 on return: compare the passages a judgement rested on with the returned text. It asks for review and releases nothing. */
export function recheckPremises(judgement: Pick<RevealJudgement, 'evidence'>, source: ManuscriptSource): PremiseRecheck {
  const changed = judgement.evidence.flatMap((item): PremiseRecheck['changed'][number][] => {
    const anchor: ContentAnchor = { blockId: item.blockId, fromGrapheme: item.fromGrapheme, toGrapheme: item.toGrapheme, quote: item.quote };
    const paragraph = source.paragraph(item.blockId);
    if (paragraph === undefined) return [{ role: item.role, anchor, reason: 'paragraph-missing' }];
    if (!paragraph.text.includes(item.quote)) return [{ role: item.role, anchor, reason: 'passage-removed' }];
    return paragraph.digest === item.paragraphDigest ? [] : [{ role: item.role, anchor, reason: 'paragraph-changed' }];
  });
  return { state: changed.length === 0 ? 'unchanged' : 'review', changed, unlocks: false };
}
