import type { DatabaseSync } from 'node:sqlite';
import { graphemesOf } from '../../shared/mark-anchor.js';
import type { ContentRange, SpeechAttribution } from '../../shared/protocol/editorial-content.js';
import { STANDARD_STRENGTH_LABELS } from '../../shared/protocol/standard-tables.js';
import { RULE_NOTE_SENTENCES, type RuleNote, type RuleNoteEntry } from '../../shared/protocol/rule-note.js';
import type { AgreedPlace } from '../../shared/protocol/returned-agreement.js';
import { BookBriefs, pinnedBookBrief } from '../book-brief.js';
import { embeddedCatalogue } from '../editorial-content/catalogue.js';
import { protectsDialogueOnly } from '../editorial-content/light-edit-protections.js';
import { readManuscriptSource } from '../editorial-content/manuscript-source.js';
import { SpeechMap } from '../editorial-content/speaker-protection.js';
import { preferenceLayer, type PreferenceLineCandidate } from '../learning/retrieval.js';
import { agreedPlaces } from '../returned/agreement-places.js';
import type { LibraryPin } from '../review/deterministic/library-check.js';
import { isRecommendedTable, preinstalledDigest, preinstalledTableId, type PreinstalledTableKey } from '../standard-tables.js';
import { EVERYWHERE, RULE_LAYER, overlaps, type Arbitration, type ArbitrationPlace, type ArbitrationRule } from './arbitrate.js';

/**
 * The records behind one place's rules, read as `ArbitrationRule`s (Issue #1935; ADR 0115 §2). Only a record with a place, or an exact
 * version and issuer, becomes a rule that can act. Nothing here keeps a result: each caller reads again, the write in its own transaction.
 */
export interface PlaceRule extends ArbitrationRule {
  /** What the editor reads as its source, and the words of the rule itself. */
  readonly title: string;
  readonly text: string;
  /** Said instead of the layer's own name, for a rule of layer 6 that is not the House's. */
  readonly from?: string;
  readonly agreement?: RuleNote['agreement'];
}
type Facts = Pick<PlaceRule, 'ruleId' | 'kind' | 'layer' | 'source' | 'version' | 'title' | 'text' | 'action'> & Partial<PlaceRule>;
const ruleOf = (facts: Facts): PlaceRule => ({ authority: { force: 'editor', issuer: '本机编辑' }, scope: EVERYWHERE, exceptions: [],
  validity: { from: null, until: null, withdrawn: false }, ...facts });

const AGREED = { consensus: '双方共识', retained: '尊重作者保留' } as const;
/** What was settled with the author, wherever its words stand now. */
export function agreementRules(db: DatabaseSync, bookId: string, branchId: string): PlaceRule[] {
  return agreedPlaces(db, bookId, branchId).flatMap(({ ref, state, revision, quote, ranges, basis, appliesTo, exceptions, changed }) => ranges.map((range, index) => ruleOf({
    ruleId: `agreement:${ref.exportId}/${ref.threadId}/${range.blockId}/${range.fromGrapheme}/${index}`, kind: 'agreement', layer: RULE_LAYER['this-place'],
    source: `${ref.exportId}/${ref.threadId}`, version: String(revision), scope: { ...EVERYWHERE, bookId, range }, action: { kind: 'forbid' }, agreement: ref,
    title: AGREED[state], text: `「${quote}」。${basis}。适用范围：${appliesTo}${exceptions.trim() === '' ? '' : `；例外：${exceptions}`}${changed ? '。原话已改，先按整段保留' : ''}` })));
}

/**
 * A note recorded while its place was settled, as it reads now. The record stays as it was written; only the exchange says whether
 * the place is still settled, and a finding that is closed asks nothing more.
 */
export function settledNote(note: RuleNote, places: readonly AgreedPlace[], at: ContentRange, pending: boolean): RuleNote {
  const still = places.find(({ ranges }) => ranges.some((range) => overlaps(range, at)));
  if (still !== undefined) return pending ? { ...note, agreement: still.ref } : { ...note, reason: RULE_NOTE_SENTENCES.settled, agreement: null };
  return { ...note, reason: pending ? RULE_NOTE_SENTENCES.reopened : RULE_NOTE_SENTENCES.reopenedLater, agreement: null, entries: [] };
}

/** The editor's own decision. Its owner has already found that it covers the place, an insertion point included. */
export const decisionRule = (id: string, text: string): PlaceRule => ruleOf({ ruleId: `decision:${id}`, kind: 'local-decision',
  layer: RULE_LAYER['this-place'], source: id, version: '1', title: '编辑在本处的决定', text, action: { kind: 'forbid' } });

/** A rule the editor wrote in their own words for the Book, its author or its responsible editor: shown, and never more than advice. */
export const textRule = (line: PreferenceLineCandidate): PlaceRule => ruleOf({ ruleId: `text:${line.versionId}/${line.lineIndex}`, kind: 'preference', layer: preferenceLayer(line),
  source: line.directiveId ?? line.versionId, version: String(line.ordinal), title: '编辑写的规则', text: line.text, action: null });

/** What the editor asks for now at exactly this place. */
export const instructionRule = (result: string): PlaceRule => ruleOf({ ruleId: 'task', kind: 'task', layer: RULE_LAYER['this-place'],
  source: 'task', version: '1', title: '这次的修改', text: `改为「${result}」`, action: { kind: 'require', result } });

/** 作者风格禁区, from the brief the review was started under and the one the Book has now. Only dialogue names its own places. */
export function briefRules(db: DatabaseSync, bookId: string, reviewRunId: string): PlaceRule[] {
  const current = new BookBriefs(db).current(bookId), pinned = pinnedBookBrief(db, reviewRunId);
  return [{ id: 'current', version: current.version, text: current.fields.protectedStyle }, { id: 'pinned', version: pinned?.version ?? 0, text: pinned?.fields.protectedStyle ?? null }]
    .filter((entry, index, all) => entry.text !== null && entry.text.trim() !== '' && all.findIndex((other) => other.text === entry.text) === index)
    .map(({ id, version, text }) => ruleOf({ ruleId: `brief:${id}`, kind: 'preference', layer: RULE_LAYER.book, source: `book-brief:${bookId}`, version: String(version),
      title: '本书编辑简报 · 作者风格禁区', text: text!, scope: { ...EVERYWHERE, bookId, speech: protectsDialogueOnly(text!) ? { kind: 'dialogue' } : null },
      action: protectsDialogueOnly(text!) ? { kind: 'forbid' } : null }));
}

/** The one shipped table that is a mandatory requirement, and only as its issuer published it. */
const MANDATORY: PreinstalledTableKey = 'tgh-2013';
/** Issued as a recommendation. An edited version stays one, without its issuer's name behind it. */
const RECOMMENDED: PreinstalledTableKey = 'gf-1001-2001';
/**
 * The tables one mechanical finding rests on. Any other table marked national, an edited or imported one or 附表1 that calls itself a
 * reference, has no issuer to name for a requirement. It keeps the effect it has and is neither raised nor lowered.
 */
export function tableRules(pins: readonly LibraryPin[], tableIds: readonly string[], strengths: readonly string[], result: string | null): PlaceRule[] {
  return pins.filter((pin) => tableIds.includes(pin.tableId)).map((pin) => {
    const issued = (key: PreinstalledTableKey): boolean => preinstalledTableId(key) === pin.tableId && preinstalledDigest(key) === pin.digest;
    // Recommended by its issuer: national and discretionary, so anything the editor wrote or agreed stands over it.
    const recommended = isRecommendedTable(pin.tableId), mandatory = strengths.includes('national') && !recommended;
    return ruleOf({ ruleId: `table:${pin.tableId}`, kind: mandatory ? 'mandatory' : 'preference', layer: mandatory ? RULE_LAYER.mandatory : RULE_LAYER.house,
      source: pin.tableId, version: pin.versionId, authority: mandatory ? { force: 'mandatory', issuer: issued(MANDATORY) ? pin.source : null } : { force: 'editor', issuer: issued(RECOMMENDED) ? pin.source : '本社' },
      ...(recommended ? { from: STANDARD_STRENGTH_LABELS.recommended } : {}),
      title: `${pin.name}（${pin.label}）`, text: result === null ? '这里的写法不合这份规范。' : `写作「${result}」`, action: { kind: 'require', result: result ?? pin.tableId } });
  });
}

/** Which words of a branch are speech. The manuscript is read once, and only when a rule asks. */
export function speechReader(db: DatabaseSync, branchId: string): (range: ContentRange) => SpeechAttribution {
  let read: { source: ReturnType<typeof readManuscriptSource>; speech: SpeechMap } | null = null;
  return (range) => {
    if (read === null) {
      const rule = embeddedCatalogue().groups.find((group) => group.groupId === 'K01')!.rules.find((entry) => entry.predicate === 'same-speaker-usage')!;
      const source = readManuscriptSource(db, branchId);
      read = { source, speech: new SpeechMap(source, [], rule.params as unknown as ConstructorParameters<typeof SpeechMap>[2]) };
    }
    const paragraph = read.source.paragraph(range.blockId);
    return paragraph === undefined ? { state: 'narration' } : read.speech.attribution(paragraph, range);
  };
}

export function rulePlace(facts: Pick<ArbitrationPlace, 'bookId' | 'range'> & Partial<ArbitrationPlace>): ArbitrationPlace {
  return { people: [], seriesIds: [], genre: null, purpose: null, categoryId: null, speech: { state: 'narration' }, at: new Date().toISOString(), ...facts };
}

const WHY = { 'lower-layer': '先后在后', learned: '编辑写的在先', 'wider-scope': '范围更宽' } as const;
const LAYER_TITLES: Readonly<Record<number, string>> = { 1: '强制规定', 2: '本处决定', 3: '本书例外', 4: '作者', 5: '责编或书系', 6: '本社' };

const excerpt = (text: string): string => { const shown = graphemesOf(text); return shown.length <= 200 ? text : `${shown.slice(0, 200).join('')}…`; };

/** One ruling as the editor reads it, or `null` where nothing stands in the way. */
export function noteOf(result: Arbitration, sentence?: string): RuleNote | null {
  if (result.outcome === 'proceed') return null;
  const entry = (standing: RuleNoteEntry['standing'], why: string | null) => ({ rule }: { readonly rule: ArbitrationRule }): RuleNoteEntry => {
    const { title, text, from } = rule as PlaceRule;
    return { standing, source: `${from ?? LAYER_TITLES[rule.layer]} · ${title}`, text: excerpt(text), why };
  };
  const agreement = [...result.governing, ...result.open].flatMap(({ rule }) => (rule as PlaceRule).agreement ?? [])[0] ?? null;
  // The editor's own act is not a rule to read back to them.
  const shown = result.open.filter(({ rule }) => rule.kind !== 'task');
  const reason = result.outcome === 'escalate' ? RULE_NOTE_SENTENCES.escalate : agreement !== null ? RULE_NOTE_SENTENCES.agreed
    : result.outcome === 'check-fact' ? RULE_NOTE_SENTENCES.fact : result.outcome === 'undecided' ? RULE_NOTE_SENTENCES.undecided
    : sentence ?? (result.outcome === 'unclear' ? RULE_NOTE_SENTENCES.unclear
      : result.overridden.some(({ rule }) => rule.layer === RULE_LAYER.house && (rule as PlaceRule).from === undefined) ? RULE_NOTE_SENTENCES.overridden : RULE_NOTE_SENTENCES.kept);
  return { outcome: result.outcome, reason, agreement, entries: [
    ...result.governing.map(entry('governing', null)), ...shown.map(entry('open', '等你裁定')),
    ...result.overridden.map((item) => entry('overridden', WHY[item.reason])(item)), ...result.advice.map(entry('advice', '只作提示'))] };
}
