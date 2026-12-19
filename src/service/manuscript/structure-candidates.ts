import type { ImportHeadingCandidateProjection } from '../../shared/protocol.js';
import { graphemeLength } from './paragraph-pieces.js';

/**
 * Candidate structure of a manuscript whose file carries no heading styles (Issue #1205; ADR 0096 §2), read from the text alone
 * by deterministic rules — no model is asked. The review lists the candidates unchecked; only what the editor confirms becomes
 * a heading. Rules, in the order a block is tested against them:
 *
 * - **numbered**: volumes, chapters and sections have a fixed relative order, even when a section comes first.
 * - **named**: standalone front or back matter sits at the root, outside the numbered hierarchy.
 * - **contents**: a line 目录 or 目次 followed by at least three short entries opens a table of contents; a later line that reads
 *   as one of its entries, leaders and page numbers aside, is a candidate. The contents lines themselves stay paragraphs.
 * - **short-line**: a line of at most 30 characters with no sentence or clause punctuation, standing between two paragraphs of
 *   at least 80 characters. It is level 1 when the file has no numbered candidate, otherwise one below the deepest numbered level.
 */
export interface CandidateSourceBlock {
  position: number;
  kind: 'title' | 'heading' | 'paragraph' | 'note';
  text: string;
  graphemeLength: number;
}

export const MAX_HEADING_CANDIDATES = 1_000;
const EXCERPT_GRAPHEMES = 40;
const NUMERALS = '一二三四五六七八九十百千万零〇两\\d０-９';
const FAMILIES: ReadonlyArray<RegExp> = [
  new RegExp('^(?:第\\s*[' + NUMERALS + ']+\\s*[卷部篇]|卷\\s*[' + NUMERALS + ']+|[上中下]卷)(?=$|[\\s：:、—·])', 'u'),
  new RegExp('^第\\s*[' + NUMERALS + ']+\\s*[章回](?=$|[\\s：:、—·])', 'u'),
  new RegExp('^第\\s*[' + NUMERALS + ']+\\s*节(?=$|[\\s：:、—·])', 'u'),
  /^[一二三四五六七八九十百千]+[、．]/u,
  /^(?:[0-9０-９]{1,3}[.．、](?![0-9０-９])|[（(][0-9０-９]{1,3}[)）])/u,
];
const NAMED = /^(?:序|序言|前言|自序|代序|序章|引言|绪论|导言|序幕|尾声|终章|结语|后记|跋|附录(?:\s*[一二三四五六七八九十百\d０-９A-ZＡ-Ｚ]+)?|致谢)(?:[\s：:—·]+.+)?$/u;
const SENTENCE_MARKS = /[。！？；，,!?;]|[.．]$/u;
const BODY_PREFIX = /^(?:第.{1,12}[章节回卷部篇]|序言|前言|后记|附录)/u;
const LEADER = /[.．·…—_-]{2,}\s*[0-9０-９ivxlcIVXLC]+$/u;
const CLAUSE_MARKS = /[。！？；，、：!?;,:…]/u;
const CONTENTS_TITLES = new Set(['目录', '目次']);
const LONG_NEIGHBOUR = 80;

/** A contents entry or a body line as the two are compared: no spaces, leaders or trailing page number. */
function contentsKey(text: string): string {
  return text.replace(/[\s　]+/gu, '').replace(/[.．·…—_-]{2,}[0-9０-９ivxlcIVXLC]*$/u, '').replace(/[0-9０-９]+$/u, '');
}

function excerpt(text: string): string {
  const line = text.split('\n')[0]!;
  return graphemeLength(line) <= EXCERPT_GRAPHEMES ? line : `${Array.from(new Intl.Segmenter('zh-CN').segment(line), (s) => s.segment).slice(0, EXCERPT_GRAPHEMES).join('')}…`;
}

function numberedFamily(block: CandidateSourceBlock): number | null {
  if (block.graphemeLength > 40 || block.text.includes('\n') || SENTENCE_MARKS.test(block.text)) return null;
  const family = FAMILIES.findIndex((pattern) => pattern.test(block.text.trim()));
  return family < 0 ? null : family;
}

/** The positions a table of contents occupies and the entry keys it lists. */
function contents(blocks: ReadonlyArray<CandidateSourceBlock>): { positions: Set<number>; keys: Set<string> } {
  const positions = new Set<number>();
  const keys = new Set<string>();
  blocks.forEach((block, index) => {
    if (!CONTENTS_TITLES.has(block.text.replace(/[\s　]+/gu, ''))) return;
    const entries: CandidateSourceBlock[] = [];
    for (let next = index + 1; next < blocks.length && blocks[next]!.graphemeLength <= 60 && !blocks[next]!.text.includes('\n'); next += 1) {
      const entry = blocks[next]!;
      if (CONTENTS_TITLES.has(entry.text.trim()) || SENTENCE_MARKS.test(entry.text)) break;
      if (entries.length && LEADER.test(entries[0]!.text) && !LEADER.test(entry.text)) break;
      if (entries.length >= 3 && contentsKey(entry.text) === contentsKey(entries[0]!.text)) break;
      entries.push(entry);
    }
    if (entries.length < 3) return;
    positions.add(block.position);
    for (const entry of entries) {
      positions.add(entry.position);
      const key = contentsKey(entry.text);
      if (key.length > 0) keys.add(key);
    }
  });
  return { positions, keys };
}

/** Whether the staged body offers candidates at all: only a file whose reading made no heading. */
export function offersHeadingCandidates(blocks: ReadonlyArray<CandidateSourceBlock>): boolean {
  return !blocks.some((block) => block.kind === 'heading');
}

export function headingCandidates(blocks: ReadonlyArray<CandidateSourceBlock>): ImportHeadingCandidateProjection[] {
  const body = blocks.filter((block) => block.kind === 'paragraph');
  if (!offersHeadingCandidates(blocks)) return [];
  const toc = contents(body);
  const families = body.map(block => toc.positions.has(block.position) ? null : numberedFamily(block));
  const order = [...new Set(families.filter(family => family !== null))].sort((a, b) => a - b);
  const shortLevel = Math.min(order.length + 1, 6);
  const candidates: ImportHeadingCandidateProjection[] = [];
  body.forEach((block, index) => {
    if (toc.positions.has(block.position)) return;
    const family = families[index]!;
    let candidate: Pick<ImportHeadingCandidateProjection, 'rule' | 'suggestedLevel'> | null = null;
    if (family !== null) candidate = { rule: 'numbered', suggestedLevel: Math.min(order.indexOf(family) + 1, 6) };
    else if (toc.keys.has(contentsKey(block.text)) && block.graphemeLength <= 60) candidate = { rule: 'contents', suggestedLevel: 1 };
    else if (block.graphemeLength <= 40 && !block.text.includes('\n') && !SENTENCE_MARKS.test(block.text) && NAMED.test(block.text.trim())) {
      candidate = { rule: 'named', suggestedLevel: 1 };
    } else if (block.graphemeLength <= 30 && block.text.trim() && !BODY_PREFIX.test(block.text.trim()) &&
      !block.text.includes('\n') && !CLAUSE_MARKS.test(block.text) &&
      (body[index - 1]?.graphemeLength ?? 0) >= LONG_NEIGHBOUR && (body[index + 1]?.graphemeLength ?? 0) >= LONG_NEIGHBOUR &&
      body[index - 1]!.position === block.position - 1 && body[index + 1]!.position === block.position + 1) {
      candidate = { rule: 'short-line', suggestedLevel: order.length === 0 ? 1 : shortLevel };
    }
    if (candidate !== null) candidates.push({ position: block.position, excerpt: excerpt(block.text), ...candidate });
  });
  return candidates;
}
