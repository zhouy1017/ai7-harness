import type { ConfirmedSpeaker, ContentAnchor, ContentException, ContentRange, EditorialRegister, KeptPassage, ProtectionDecision, SpeechAttribution } from '../../shared/protocol/editorial-content.js';
import type { ContentRule } from './catalogue.js';
import { rangesOverlap, type ManuscriptSource, type SourceParagraph } from './manuscript-source.js';

interface SpeechSpan { readonly from: number; readonly to: number; readonly attribution: SpeechAttribution }
interface SpeechParams {
  readonly speechVerbs: readonly string[]; readonly addressWords: readonly string[]; readonly pronouns: readonly string[];
  /** Words that may stand before the subject, and those after a name that make someone else the subject. */
  readonly leadIns: readonly string[]; readonly notSubject: readonly string[]; readonly tagReach: number;
  readonly registers: Readonly<Record<'unset' | EditorialRegister, 'clarify' | 'review' | 'preview'>>;
}
const CLOSING: Readonly<Record<string, string>> = { '“': '”', '「': '」' };
const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const alternation = (values: readonly string[]): string => [...values].sort((a, b) => b.length - a.length).map(escape).join('|');

/**
 * Who says each quoted passage (K01). A speaker is confirmed only when a speech tag beside the quotation names one person this
 * Book has confirmed. A pronoun, an unknown or shared name, two names, or no tag leaves it uncertain. UTF-16 offsets.
 */
export class SpeechMap {
  readonly #spans = new Map<string, readonly SpeechSpan[]>();
  constructor(source: ManuscriptSource, speakers: readonly ConfirmedSpeaker[], params: SpeechParams) {
    const owners = new Map<string, Set<string>>();
    for (const speaker of speakers) for (const name of [speaker.name, ...speaker.aliases]) if (name !== '') owners.set(name, (owners.get(name) ?? new Set()).add(speaker.name));
    const verbs = alternation(params.speechVerbs);
    // What stands between the subject and the verb: no stop, no quotation.
    const tag = new RegExp(`(?:^|[。！？；：，、\\s“”「」])([^。！？；：，、\\s“”「」]{1,${params.tagReach}})$`, 'u');
    const leadIn = new RegExp(`^(?:${alternation(params.leadIns)})`, 'u');
    const before = new RegExp(`^(.{1,${params.tagReach}}?)(?:${verbs})(?:了|着)?$`, 'u');
    const after = new RegExp(`^[，,]?([^。！？；：，、“”「」]{1,${params.tagReach}}?)(?:${verbs})(?:了|着)?(?=[。！？；，,]|$)`, 'u');
    const address = new RegExp(`(?:${alternation(params.addressWords)})`, 'u');
    const named = (subject: string): SpeechAttribution => {
      const clause = subject.split(address)[0]!.replace(leadIn, '');
      // The name must be the subject itself: 「老周的儿子说」 and 「告诉老周说」 are not 老周 speaking. The longest name wins over its alias.
      const name = [...owners.keys()].filter((item) => clause.startsWith(item)).sort((a, b) => b.length - a.length)[0];
      if (name === undefined) return { state: 'uncertain', reason: params.pronouns.some((pronoun) => clause.startsWith(pronoun)) ? 'pronoun' : 'unknown-name' };
      const rest = clause.slice(name.length);
      const people = owners.get(name)!;
      if (params.notSubject.some((word) => rest.startsWith(word)) || people.size > 1 || [...owners.keys()].some((item) => rest.includes(item))) return { state: 'uncertain', reason: 'several-names' };
      return { state: 'confirmed', speaker: [...people][0]! };
    };
    let continued: SpeechAttribution | null = null;
    for (const paragraph of source.paragraphs) {
      const { text } = paragraph;
      const spans: SpeechSpan[] = [];
      let cursor = 0;
      let carried: SpeechAttribution | null = continued;
      continued = null;
      while (cursor < text.length) {
        const opened = text.slice(cursor).search(/[“「]/u);
        if (opened < 0) break;
        const from = cursor + opened;
        const closed = text.indexOf(CLOSING[text[from]!]!, from + 1);
        const to = closed < 0 ? text.length : closed + 1;
        const lead = tag.exec(text.slice(0, from).replace(/[：:，,]\s*$/u, ''));
        const clauseBefore = lead === null ? null : before.exec(lead[1]!);
        const clauseAfter = after.exec(text.slice(to));
        const left = clauseBefore === null ? null : named(clauseBefore[1]!);
        const right = clauseAfter === null ? null : named(clauseAfter[1]!);
        const attribution: SpeechAttribution = carried !== null && text.slice(0, from).trim() === '' ? carried
          // A tag that ends in a colon introduces this quotation. Otherwise two tags that disagree identify nobody.
          : left !== null && /[：:]\s*$/u.test(text.slice(0, from)) ? left
          : left !== null && right !== null && JSON.stringify(left) !== JSON.stringify(right) ? { state: 'uncertain', reason: 'several-names' }
          : left ?? right ?? { state: 'uncertain', reason: 'no-tag' };
        spans.push({ from, to, attribution });
        // A quotation left open runs on into the next paragraph when that one opens with a quotation mark again.
        if (closed < 0) continued = attribution;
        carried = null;
        cursor = to;
      }
      this.#spans.set(paragraph.blockId, spans);
    }
  }
  spans(blockId: string): readonly SpeechSpan[] { return this.#spans.get(blockId) ?? []; }
  attribution(paragraph: SourceParagraph, range: ContentRange): SpeechAttribution {
    const from = paragraph.slice(0, range.fromGrapheme).length; const to = paragraph.slice(0, range.toGrapheme).length;
    const touching = this.spans(paragraph.blockId).filter((span) => span.from < to && from < span.to);
    if (touching.length === 0) return { state: 'narration' };
    return touching.length === 1 && touching[0]!.from <= from && to <= touching[0]!.to ? touching[0]!.attribution : { state: 'uncertain', reason: 'several-names' };
  }
  /** Where one confirmed speaker says these words, apart from the place being judged. */
  usage(source: ManuscriptSource, speaker: string, words: string, except: ContentRange | null): ContentAnchor[] {
    const found: ContentAnchor[] = [];
    for (const paragraph of source.paragraphs) for (const span of this.spans(paragraph.blockId)) {
      if (span.attribution.state !== 'confirmed' || span.attribution.speaker !== speaker) continue;
      for (let at = paragraph.text.indexOf(words, span.from); at >= 0 && at + words.length <= span.to; at = paragraph.text.indexOf(words, at + words.length)) {
        const anchor = paragraph.anchor(at, at + words.length);
        if (anchor !== null && (except === null || !rangesOverlap(anchor, except))) found.push(anchor);
      }
    }
    return found;
  }
}

export interface ProtectionContext {
  readonly source: ManuscriptSource; readonly register: EditorialRegister | null;
  readonly exceptions: readonly ContentException[]; readonly keptPassages: readonly KeptPassage[];
}

/** K01: decide what may be proposed at one place. Kept passages, locks and explicit exceptions are read first and hold alone. */
export class SpeakerProtection {
  readonly speech: SpeechMap;
  readonly #params: SpeechParams;
  readonly #context: ProtectionContext;
  readonly #active: boolean;
  constructor(rule: ContentRule, active: boolean, speakers: readonly ConfirmedSpeaker[], context: ProtectionContext) {
    this.#params = rule.params as unknown as SpeechParams; this.#context = context; this.#active = active;
    this.speech = new SpeechMap(context.source, speakers, this.#params);
  }

  /** Kept passages whose words have changed, and exceptions that state no condition the program can check. */
  unapplied(): { readonly id: string; readonly reason: 'advice-only' | 'text-changed' }[] {
    return [
      ...this.#context.exceptions.filter((item) => item.ruleId === null && item.literal === null && item.range === null).map((item) => ({ id: item.exceptionId, reason: 'advice-only' as const })),
      ...this.#context.keptPassages.filter((item) => this.#context.source.unread(item) !== null).map((item) => ({ id: item.decisionId, reason: 'text-changed' as const })),
    ];
  }

  decide(issue: { readonly anchor: ContentAnchor; readonly ruleId: string; readonly replacement: string | null; readonly mandatory?: boolean }): ProtectionDecision {
    const { source, register, exceptions, keptPassages } = this.#context;
    const paragraph = source.paragraph(issue.anchor.blockId)!;
    const attribution = this.speech.attribution(paragraph, issue.anchor);
    const keep = (because: ProtectionDecision['because'], message: string, evidence: readonly ContentAnchor[] = []): ProtectionDecision => issue.mandatory === true
      ? { action: 'escalate', because, message: `${message}强制规定与此不一致，保留原文并请编辑裁定。`, attribution, evidence }
      : { action: 'keep', because, message, attribution, evidence };
    if (keptPassages.some((item) => rangesOverlap(item, issue.anchor) && source.unread(item) === null)) return keep('kept-passage', '编辑已决定本处保留。');
    if (source.locked.has(issue.anchor.blockId)) return keep('locked', '这一段已锁定，不提出改动。');
    const exception = exceptions.find((item) => (item.ruleId !== null || item.literal !== null || item.range !== null) &&
      (item.ruleId === null || item.ruleId === issue.ruleId) && (item.literal === null || issue.anchor.quote.includes(item.literal)) && (item.range === null || rangesOverlap(item.range, issue.anchor)) &&
      (item.speaker === null || (typeof item.speaker === 'string' ? attribution.state === 'confirmed' && attribution.speaker === item.speaker : attribution.state === 'narration')));
    if (exception !== undefined) return keep('book-exception', '本书例外适用于这一处。');
    const registered = register ?? 'unset';
    const answer = this.#params.registers[registered];
    const byRegister = (message: string): ProtectionDecision => ({ action: answer === 'preview' && register === 'contemporary' && issue.replacement === null ? 'suggest' : answer,
      because: `register-${registered}`, message, attribution, evidence: [] });
    if (attribution.state === 'uncertain') return { action: 'clarify', because: 'speaker-unknown', message: '不能确定这句话是谁说的，请先确认，再决定是否改动。', attribution, evidence: [] };
    if (attribution.state === 'confirmed' && this.#active) {
      const same = this.speech.usage(source, attribution.speaker, issue.anchor.quote, issue.anchor);
      const other = issue.replacement === null || issue.replacement === '' ? [] : this.speech.usage(source, attribution.speaker, issue.replacement, issue.anchor)
        // The proposed form inside the form being judged is the same writing, not a second one.
        .filter((place) => !same.some((kept) => rangesOverlap(kept, place)));
      if (same.length > 0 && other.length === 0) return keep('same-speaker', `${attribution.speaker}在别处也这样说，保留原样。`, same);
      if (same.length > 0) return { action: 'review', because: 'speaker-mixed', message: `${attribution.speaker}两种写法都用过，请编辑判断。`, attribution, evidence: [...same, ...other] };
      return { action: 'review', because: 'speaker-mixed', message: `${attribution.speaker}只在这里这样写，没有别处可比，请编辑判断。`, attribution, evidence: [] };
    }
    return byRegister(register === null ? '本书语体尺度未定，请先确认。' : register === 'preserve' ? '本书原貌保留，逐处由编辑判断。' : register === 'light' ? '本书轻度规范，无歧义的误植可以预览改正。' : '本书按当代标准，可以预览改正。');
  }
}
