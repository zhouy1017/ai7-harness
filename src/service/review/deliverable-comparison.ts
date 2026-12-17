import type { DatabaseSync } from 'node:sqlite';
import type { ReviewDeliverableCoverageProjection, ReviewDeliverablePlace } from '../../shared/protocol.js';
import { REVIEW_SCOPE_LABELS } from '../../shared/protocol.js';
import { canonicalJson, isRecord, parseCanonicalJson, sha256Hex } from '../analysis/canonical.js';
import type { ReviewDeliverableParticipant, ReviewDeliverableReading } from '../production-documents.js';

/**
 * 跨交付物一致性 over whole finalized texts (Issue #1938). A document is its paragraphs in order, cut into sections that cover it
 * exactly once. One request still carries at most what it always did of one document: a short one whole, a long one as the
 * section whose turn it is and the paragraphs that share the most leads with the manuscript text beside them. What each closed
 * request carried is recorded with its result, so the result states what was compared and never what was merely planned.
 */

/** What one request carries of one document. */
export const PAGE_GRAPHEMES = 10_000;
export const PAGE_PARAGRAPHS = 64;
/** The longest paragraph the request of a short document has ever carried; a longer one takes the sectioned form. */
const SHORT_PARAGRAPH_GRAPHEMES = 2_000;
export const MAX_REVIEW_DELIVERABLES = 16;
/** What one request carries of all documents together. */
const REQUEST_GRAPHEMES = MAX_REVIEW_DELIVERABLES * PAGE_GRAPHEMES;
/** Half a page: the other half is for the leads. */
const SECTION_GRAPHEMES = PAGE_GRAPHEMES / 2;
const SECTION_PARAGRAPHS = PAGE_PARAGRAPHS / 2;

type Paragraph = ReviewDeliverableParticipant['paragraphs'][number];

/** One section of one finalized version: where it starts and ends, its words counted, and their digest. */
export interface ReviewDeliverableSection {
  readonly ordinal: number;
  /** Every paragraph of the document from here to there, the empty and the unreadable ones included. */
  readonly startPosition: number;
  readonly endPosition: number;
  /** Its readable paragraphs, as places in the participant's list: the first, and the one after the last. */
  readonly from: number;
  readonly to: number;
  readonly graphemes: number;
  readonly digest: string;
}

const sectionDigest = (paragraphs: readonly Paragraph[]): string => sha256Hex(canonicalJson(paragraphs.map(({ position, text }) => ({ position, text }))));

export function deliverableSections(paragraphs: readonly Paragraph[], totalPositions: number): ReviewDeliverableSection[] {
  const graphemes = paragraphs.map((paragraph) => paragraph.graphemes!);
  const starts: number[] = [];
  let size = 0;
  paragraphs.forEach((_paragraph, index) => {
    if (index === 0 || size + graphemes[index]! > SECTION_GRAPHEMES || index - starts.at(-1)! >= SECTION_PARAGRAPHS) { starts.push(index); size = 0; }
    size += graphemes[index]!;
  });
  return starts.map((from, index) => {
    const to = starts[index + 1] ?? paragraphs.length;
    return { ordinal: index + 1, startPosition: index === 0 ? 1 : paragraphs[from]!.position, endPosition: to === paragraphs.length ? totalPositions : paragraphs[to]!.position - 1,
      from, to, graphemes: graphemes.slice(from, to).reduce((total, count) => total + count, 0), digest: sectionDigest(paragraphs.slice(from, to)) };
  });
}

/** Whether every request carries the whole document, in the exact form requests have had since the category began. */
function shortDocument({ sections, paragraphs }: ReviewDeliverableParticipant): boolean {
  return sections === undefined || (paragraphs.length <= PAGE_PARAGRAPHS && paragraphs.every((paragraph) => paragraph.graphemes! <= SHORT_PARAGRAPH_GRAPHEMES) &&
    sections.reduce((total, section) => total + section.graphemes, 0) <= PAGE_GRAPHEMES);
}
/** Requests differ from one another only when some document does not fit whole. */
export function deliverablesPaged(documents: readonly ReviewDeliverableParticipant[]): boolean {
  return documents.some((document) => !shortDocument(document));
}

/** The frozen words are the sections' words: each section covers the next paragraphs and nothing twice. */
export function sectionsAreExact(document: ReviewDeliverableParticipant): boolean {
  const { sections, paragraphs } = document;
  return sections !== undefined && sections.length > 0 && sections.at(-1)!.to === paragraphs.length && sections.every((section, index) =>
    section.ordinal === index + 1 && section.from === (sections[index - 1]?.to ?? 0) && section.to > section.from &&
    section.startPosition === (sections[index - 1]?.endPosition ?? 0) + 1 && section.digest === sectionDigest(paragraphs.slice(section.from, section.to)));
}

// ---- frozen words by their digest --------------------------------------------------------------------

/** Everything under a record read back, so that what is remembered about it stays true of it. */
export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) { Object.freeze(value); for (const entry of Object.values(value)) deepFreeze(entry); }
  return value;
}
const digests = new WeakMap<readonly ReviewDeliverableParticipant[], string>();
/** The digest of the participants' words. One list is hashed once, when nothing can change it any more. */
export function deliverablesDigest(documents: readonly ReviewDeliverableParticipant[]): string {
  const known = digests.get(documents);
  if (known !== undefined) return known;
  const digest = sha256Hex(JSON.stringify(documents));
  if (Object.isFrozen(documents) && documents.every((document) => Object.isFrozen(document) && Object.isFrozen(document.paragraphs))) digests.set(documents, digest);
  return digest;
}

// ---- which paragraphs one request carries ------------------------------------------------------------

/** How many sections one request takes in turn, so that every section has one when the requests are few. */
function sectionsPerRequest(documents: number, sections: number, requests: number): number {
  const most = Math.floor(REQUEST_GRAPHEMES / documents / SECTION_GRAPHEMES) - 1;
  return Math.min(most, Math.ceil(sections / requests));
}
/** The sections, as list places, whose turn it is in the request of one unit. */
function sectionsInTurn(documents: number, sections: number, unitOrdinal: number, requests: number): number[] {
  const each = sectionsPerRequest(documents, sections, requests);
  return [...new Set(Array.from({ length: each }, (_, index) => ((unitOrdinal - 1) * each + index) % sections))];
}

/**
 * The leads of one text: its names and claims as runs of two and three characters and as words, and every time and number by
 * what it counts, so 「三千册」 meets 「五千册」. Which of them matter is their rarity in the document, not a list of names.
 */
function leadsOf(text: string): Set<string> {
  const words = text.normalize('NFKC').toLowerCase(), leads = new Set<string>();
  for (const [run] of words.matchAll(/\p{Script=Han}+/gu)) {
    for (let at = 0; at + 1 < run.length; at += 1) { leads.add(run.slice(at, at + 2)); if (at + 2 < run.length) leads.add(run.slice(at, at + 3)); }
  }
  for (const [word] of words.matchAll(/[\p{Script=Latin}\p{N}]{2,}/gu)) leads.add(word);
  for (const [, counted] of words.matchAll(/(?:[0-9]+|[〇零一二两三四五六七八九十百千万亿]+)\s*([\p{Script=Han}%])/gu)) leads.add(`#${counted}`);
  return leads;
}

/** The manuscript text of one unit, block by block: what the leads are looked for with. */
export interface ComparedUnitText { readonly ordinal: number; readonly texts: readonly string[] }

/** A paragraph cut over two records stands open; its other half belongs beside it. */
const standsOpen = (text: string): boolean => !/[。！？!?.…；;：:”’」』）)]\s*$/u.test(text);

/**
 * For each document, the places of the paragraphs one request carries, in order. It depends on the frozen words alone, so the
 * same plan always sends the same paragraphs, and a repeated request after a failure sends exactly what the failed one did.
 */
export function comparedParagraphs(documents: readonly ReviewDeliverableParticipant[]): (unit: ComparedUnitText, requests: number) => ReadonlyArray<readonly number[]> {
  const indexes = documents.map((document) => {
    if (shortDocument(document)) return null;
    const places = new Map<string, number[]>();
    document.paragraphs.forEach((paragraph, place) => {
      for (const lead of leadsOf(paragraph.text)) { const held = places.get(lead); if (held === undefined) places.set(lead, [place]); else held.push(place); }
    });
    return places;
  });
  return (unit, requests) => {
    const leads = unit.texts.map(leadsOf);
    return documents.map((document, at) => {
      const { paragraphs, sections } = document, places = indexes[at];
      if (places == null || sections === undefined) return paragraphs.map((_paragraph, place) => place);
      const turn = sectionsInTurn(documents.length, sections.length, unit.ordinal, requests);
      const taken = new Set<number>();
      let room = turn.length * SECTION_GRAPHEMES + SECTION_GRAPHEMES, left = turn.length * SECTION_PARAGRAPHS + SECTION_PARAGRAPHS;
      const take = (place: number): void => {
        if (taken.has(place) || paragraphs[place] === undefined || left === 0 || paragraphs[place].graphemes! > room) return;
        taken.add(place); left -= 1; room -= paragraphs[place].graphemes!;
      };
      const withHalves = (place: number): void => {
        take(place);
        if (place > 0 && standsOpen(paragraphs[place - 1]!.text)) take(place - 1);
        if (standsOpen(paragraphs[place]!.text)) take(place + 1);
      };
      for (const index of turn) for (let place = sections[index]!.from; place < sections[index]!.to; place += 1) take(place);
      const total = new Map<number, number>(), best: Array<readonly [number, number]> = [];
      for (const block of leads) {
        const scores = new Map<number, number>();
        for (const lead of block) {
          const holders = places.get(lead);
          if (holders !== undefined) for (const place of holders) scores.set(place, (scores.get(place) ?? 0) + Math.log(1 + paragraphs.length / holders.length));
        }
        for (const [place, score] of scores) total.set(place, (total.get(place) ?? 0) + score);
        const first = [...scores].sort(byScore)[0];
        if (first !== undefined) best.push(first);
      }
      // Each manuscript paragraph has its closest counterpart first; then whatever the unit shares most with.
      for (const [place] of [...best.sort(byScore), ...[...total].sort(byScore)]) { if (left === 0) break; withHalves(place); }
      return [...taken].sort((one, other) => one - other);
    });
  };
}
const byScore = (left: readonly [number, number], right: readonly [number, number]): number => right[1] - left[1] || left[0] - right[0];

/** Consecutive places as ranges, which is how a unit's result records what its request carried. */
export function placeRanges(places: readonly number[]): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const place of places) {
    const last = ranges.at(-1);
    if (last !== undefined && last[1] === place - 1) last[1] = place; else ranges.push([place, place]);
  }
  return ranges;
}

/**
 * One conflict told twice is one finding: the same or the next paragraph of the same document, cited for overlapping words.
 * It joins what a section's end, or a paragraph cut over two records, took apart.
 */
export function sameDeliverablePlace(documents: readonly ReviewDeliverableParticipant[]): (left: string | null, right: string | null) => boolean {
  const at = new Map(documents.flatMap((document, index) => document.paragraphs.map((paragraph, place) => [paragraph.ref, [index, place] as const] as const)));
  return (left, right) => {
    const one = left === null ? undefined : at.get(left), other = right === null ? undefined : at.get(right);
    return one !== undefined && other !== undefined && one[0] === other[0] && Math.abs(one[1] - other[1]) <= 1;
  };
}

// ---- what was compared -------------------------------------------------------------------------------

/** One unit of a settled result: whether its request closed, why not, and which paragraphs it carried. */
export interface ComparedUnit {
  readonly ordinal: number;
  readonly code: string | null;
  /** Absent where every request carried every paragraph. */
  readonly compared?: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
}

const NOT_FINISHED = '这一部分所在的比对没有完成';
const GAP_REASONS: Readonly<Record<string, string>> = { 'outcome-unknown': '这一部分所在的比对结果还没有确认', 'not-attempted': '这次停下之前还没有比对到这里' };
const OUT_OF_SCOPE = '这次选的稿件范围没有轮到这一部分', BEYOND = '超出一次审阅能比对的总量';

/** `units: null` is a check that has not ended: nothing is claimed either way. */
export function deliverableCoverage(reading: ReviewDeliverableReading, units: readonly ComparedUnit[] | null): ReviewDeliverableCoverageProjection {
  const { participants } = reading;
  const open = units?.filter((unit) => unit.code !== null && unit.code !== 'out-of-scope') ?? [];
  const closed = units?.filter((unit) => unit.code === null) ?? [];
  let outOfScope = false, beyond = false, cutBefore = false;
  const documents = participants.map((document, at) => {
    const carried = new Set<number>();
    for (const unit of closed) {
      for (const [from, to] of unit.compared?.[at] ?? [[0, document.paragraphs.length - 1]]) for (let place = from; place <= to; place += 1) carried.add(place);
    }
    const reasonOf = (place: number): string => {
      const { sections } = document;
      if (sections === undefined || shortDocument(document) || units === null || units.length === 0) return GAP_REASONS[open[0]?.code ?? ''] ?? NOT_FINISHED;
      const section = sections.findIndex((entry) => place < entry.to);
      const owners = units.filter((unit) => sectionsInTurn(participants.length, sections.length, unit.ordinal, units.length).includes(section));
      const lost = owners.find((unit) => unit.code !== null && unit.code !== 'out-of-scope');
      if (lost !== undefined) return GAP_REASONS[lost.code!] ?? NOT_FINISHED;
      if (owners.some((unit) => unit.code === 'out-of-scope')) { outOfScope = true; return OUT_OF_SCOPE; }
      beyond = true;
      return BEYOND;
    };
    const missing: ReviewDeliverablePlace[] = [];
    if (units !== null) document.paragraphs.forEach((paragraph, place) => {
      if (carried.has(place)) return;
      const last = missing.at(-1), reason = reasonOf(place);
      if (last !== undefined && last.reason === reason && !carried.has(place - 1)) missing[missing.length - 1] = { ...last, to: paragraph.position };
      else missing.push({ from: paragraph.position, to: paragraph.position, reason });
    });
    // A record from before whole texts were compared says what it read then, whatever the document holds (it is never filled in).
    const cut = document.paragraphs.filter((paragraph) => paragraph.truncated);
    if (cut.length > 0 || document.omittedParagraphs > 0) cutBefore = true;
    missing.push(...cut.map(({ position }) => ({ from: position, to: position, reason: '当时只读了这一段的开头' })));
    if (document.omittedParagraphs > 0) missing.push({ from: document.paragraphs.at(-1)!.position + 1, to: null, reason: `当时没有读后面的 ${document.omittedParagraphs} 段` });
    return { title: document.title, typeLabel: document.typeLabel, versionLabel: document.versionLabel,
      sections: document.sections?.length ?? null, picked: !shortDocument(document),
      comparedSections: document.sections === undefined ? null : document.sections.filter((section) => Array.from({ length: section.to - section.from }, (_, index) => section.from + index).every((place) => carried.has(place))).length,
      missing, unreadable: (document.unreadable ?? []).map((position) => ({ from: position, to: position, reason: '这一段的记录已损坏，无法读取' })) };
  });
  const owed = reading.leftOut.filter((entry) => entry.owed === true);
  const unreadable = documents.some((document) => document.unreadable.length > 0);
  const beyondRetry = units !== null && (outOfScope || beyond || cutBefore || unreadable || owed.length > 0);
  const complete = units !== null && closed.length > 0 && open.length === 0 && owed.length === 0 && documents.every((document) => document.missing.length === 0 && document.unreadable.length === 0);
  const next = units === null || complete ? null : [
    ...(open.length > 0 || closed.length === 0 ? [closed.length === 0 ? '可以再审一次，从头比对。' : `可以再审一次，范围选「${REVIEW_SCOPE_LABELS.changed}」，只补没有完成的部分。`] : []),
    ...(outOfScope ? [`范围选「${REVIEW_SCOPE_LABELS.whole}」再审一次，可以比对其余部分。`] : []),
    ...(cutBefore ? ['重新审阅时会比对全文。'] : []),
    ...(beyond || owed.some((entry) => entry.reason === OVER_LIMIT) ? ['要让其余的也参加，先把这次不需要比对的交付物标为「本书不做」。'] : []),
    ...(unreadable || owed.some((entry) => entry.reason !== OVER_LIMIT) ? ['无法读取的部分需要人工核对。'] : []),
  ].join('');
  return { ended: units !== null, complete, openParts: open.length, beyondRetry, documents, leftOut: reading.leftOut.map(({ title, reason, owed }) => ({ title, reason, owed: owed === true })), next };
}
/** Why a document past the sixteenth takes no part. */
export const OVER_LIMIT = `一次最多比对 ${MAX_REVIEW_DELIVERABLES} 份交付物，这一份没有参与`;

/** The category's own line where its result states one: how many sections were compared, and what was not. */
export function deliverableCoverageLine(coverage: ReviewDeliverableCoverageProjection): string {
  const counted = coverage.documents.filter((document) => document.sections !== null);
  const total = counted.reduce((sum, document) => sum + document.sections!, 0), compared = counted.reduce((sum, document) => sum + document.comparedSections!, 0);
  // With everything that took part compared, what is missing is a document or a paragraph that could not.
  const rest = total > 0 && compared === total, apart = coverage.leftOut.filter((entry) => entry.owed).length, unread = coverage.documents.reduce((sum, document) => sum + document.unreadable.length, 0);
  return `交付物没有比完${total === 0 ? '' : rest ? `：参加比对的 ${total} 节都已比对` : `：已比对 ${compared}/${total} 节`}${apart === 0 ? '' : `，另有 ${apart} 份没能参与`}${unread === 0 ? '' : `，有 ${unread} 段读不出来`}${coverage.openParts === 0 ? '' : `，稿件还有 ${coverage.openParts} 处没有完成比对`}。`;
}

/** The coverage of one category of one Review Run, from its Run's own result. */
export function readDeliverableCoverage(db: DatabaseSync, reading: ReviewDeliverableReading, runRecordId: string | null, ended: boolean): ReviewDeliverableCoverageProjection {
  if (!ended) return deliverableCoverage(reading, null);
  const revision = runRecordId === null ? undefined : db.prepare('SELECT revision_id FROM analysis_result_set_revisions WHERE run_record_id = ? ORDER BY ordinal DESC LIMIT 1').get(runRecordId);
  if (revision === undefined) return deliverableCoverage(reading, []);
  return deliverableCoverage(reading, db.prepare('SELECT unit_ordinal, state, canonical_json FROM analysis_unit_results WHERE revision_id = ? ORDER BY unit_ordinal').all(revision.revision_id!).map((row) => {
    const record = parseCanonicalJson(String(row.canonical_json));
    const gap = isRecord(record) && isRecord(record.gap) ? String(record.gap.code) : null;
    return { ordinal: Number(row.unit_ordinal), code: row.state === 'closed' ? null : gap ?? 'not-attempted',
      ...(isRecord(record) && Array.isArray(record.compared) ? { compared: record.compared as ReadonlyArray<ReadonlyArray<readonly [number, number]>> } : {}) };
  }));
}
