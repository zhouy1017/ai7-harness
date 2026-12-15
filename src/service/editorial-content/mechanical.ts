import type { BookTermEntry } from '../../shared/protocol/procedures.js';
import type {
  ConfirmedSpeaker, ContentAnchor, ContentException, ContentGap, ContentRange, EditorialRegister, ExistingFinding, KeptPassage, MechanicalExclusionReason,
  MechanicalItem, MechanicalRuleId, MechanicalScan, ProtectionDecision,
} from '../../shared/protocol/editorial-content.js';
import { canonicalJson, sha256Hex } from '../analysis/canonical.js';
import { createTextExclusions } from '../review/deterministic/exclusions.js';
import type { LibraryHit, LibraryPin } from '../review/deterministic/library-check.js';
import type { ContentGroup, ContentRule } from './catalogue.js';
import { rangesOverlap, type ManuscriptSource, type SourceParagraph } from './manuscript-source.js';
import { SpeakerProtection } from './speaker-protection.js';

/** The editor's settled facts for this Book. The caller reads them from their owners; none of them is taken from a screen. */
export interface MechanicalContext {
  readonly register: EditorialRegister | null;
  readonly speakers: readonly ConfirmedSpeaker[];
  readonly exceptions: readonly ContentException[];
  readonly keptPassages: readonly KeptPassage[];
  readonly bookTerms: readonly BookTermEntry[];
  readonly existingFindings: readonly ExistingFinding[];
  /** Paragraphs the editor has marked as verse or special layout. */
  readonly verseBlockIds: readonly string[];
}
export interface FormEvidence { readonly pins: readonly LibraryPin[]; readonly hits: ReadonlyMap<string, readonly LibraryHit[]>; readonly gaps: readonly ContentGap[] }
export interface MechanicalPlan {
  readonly pinDigest: string; readonly guard: ContentRule; readonly guardOn: boolean;
  readonly rules: readonly { readonly rule: ContentRule; readonly gaps: readonly ContentGap[] }[];
}

type Excluded = MechanicalScan['excluded'][number];
interface Found { readonly rule: ContentRule; readonly anchor: ContentAnchor; readonly proposed: string | null; readonly basis: string;
  readonly alternatives?: MechanicalItem['alternatives']; readonly peers?: readonly ContentAnchor[] }

const WORD = /^[\p{L}\p{N}·—-]+$/u;
const QUOTED = /“[^”]*(?:”|$)|‘[^’]*(?:’|$)|「[^」]*(?:」|$)|『[^』]*(?:』|$)|《[^》]*(?:》|$)/gu;
const digits = '〇零一二三四五六七八九十百千两';
const DIGIT: Readonly<Record<string, number>> = { 〇: 0, 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function numberValue(value: string): { form: 'arabic' | 'chinese'; value: number } {
  if (/^[0-9０-９]+$/u.test(value)) return { form: 'arabic', value: Number(value.normalize('NFKC')) };
  if (!/[十百千]/u.test(value)) return { form: 'chinese', value: Number([...value].map((char) => DIGIT[char]).join('')) };
  let total = 0; let current = 0;
  for (const char of value) {
    const unit = char === '十' ? 10 : char === '百' ? 100 : char === '千' ? 1000 : 0;
    if (unit === 0) current = DIGIT[char]!; else { total += (current || 1) * unit; current = 0; }
  }
  return { form: 'chinese', value: total + current };
}

/**
 * One pass of the four K02 rules over exact manuscript text. A generator, so the service can yield between paragraphs and a
 * confirmation can run the same pass whole inside its transaction. It never writes, and it sends nothing.
 */
export function* scanMechanical(source: ManuscriptSource, plan: MechanicalPlan, context: MechanicalContext, forms: FormEvidence | null): Generator<void, MechanicalScan> {
  const protection = new SpeakerProtection(plan.guard, plan.guardOn, context.speakers, { ...context, source });
  const found: Found[] = []; const excluded: Excluded[] = [];
  const runnable = new Map(plan.rules.filter((entry) => entry.gaps.length === 0).map((entry) => [entry.rule.predicate, entry.rule]));
  const skip = (rule: ContentRule, anchor: ContentAnchor | null, reason: MechanicalExclusionReason): void => {
    if (anchor !== null) excluded.push({ ruleId: rule.id as MechanicalRuleId, blockId: anchor.blockId, fromGrapheme: anchor.fromGrapheme, toGrapheme: anchor.toGrapheme, reason });
  };
  const technical = createTextExclusions();
  const verse = new Set(context.verseBlockIds);
  const leading: { paragraph: SourceParagraph; anchor: ContentAnchor; unit: string; form: 'arabic' | 'chinese'; value: number }[] = [];
  const terms = context.bookTerms.filter((term) => !/\s/u.test(term.preferred) && [...term.preferred].length >= 2);

  for (const paragraph of source.paragraphs) {
    yield;
    const { text } = paragraph;
    const codeRanges = technical(text);
    const quotedRanges = [...text.matchAll(QUOTED)].map((match) => ({ from: match.index, to: match.index + match[0].length }));
    const touches = (ranges: readonly { from: number; to: number }[], from: number, to: number): boolean => ranges.some((range) => range.from < to && from < range.to);
    const columns = /\t/u.test(text) || [...text.matchAll(/\S {2,}(?=\S)/gu)].length > 1;
    const layout = (from: number, to: number): MechanicalExclusionReason | null => paragraph.kind !== 'paragraph' ? 'not-body-text'
      : verse.has(paragraph.blockId) ? 'verse' : touches(codeRanges, from, to) ? 'code-or-address' : touches(quotedRanges, from, to) || touches(protection.speech.spans(paragraph.blockId), from, to) ? 'quoted' : null;

    const punctuation = runnable.get('repeated-separator');
    if (punctuation !== undefined) {
      const { mark, count, proposed, itemReach, joiners } = punctuation.params as { mark: string; count: number; proposed: string; itemReach: number; joiners: readonly string[] };
      for (let at = text.indexOf(mark.repeat(2)); at >= 0;) {
        let end = at; while (text.startsWith(mark, end)) end += mark.length;
        const anchor = paragraph.anchor(at, end);
        const left = /[^、，。！？；：…—\s]*$/u.exec(text.slice(0, at))![0]; const right = /^[^、，。！？；：…—\s]*/u.exec(text.slice(end))![0];
        const sentence = `${text.slice(0, at).split(/[。！？；]/u).at(-1)}${mark}${text.slice(end).split(/[。！？；]/u)[0]}`;
        // Beside the doubled mark there must be another sign of a list: one more mark, or a joining word before the last item.
        const listed = sentence.split(mark).length > 2 || joiners.some((joiner) => right.slice(1).includes(joiner));
        const reason = layout(at, end) ?? (end - at !== count * mark.length ? 'longer-run' : left !== '' && right !== '' && (right.startsWith(left) || left.endsWith(right) || [...left].at(-1) === [...right][0]) ? 'repeated-words'
          : !WORD.test(left) || !WORD.test(right) || [...right].length > itemReach || !listed ? 'not-list-items' : null);
        if (anchor !== null && reason === null) found.push({ rule: punctuation, anchor, proposed, basis: '并列词语之间只用一个顿号；这里恰好连着两个。' });
        else if (reason !== null) skip(punctuation, anchor, reason);
        at = text.indexOf(mark.repeat(2), end);
      }
    }

    const spaces = runnable.get('split-term');
    if (spaces !== undefined) {
      const { space, count } = spaces.params as { space: string; count: number };
      for (const match of text.matchAll(new RegExp(`(?<!${space})${space}{${count}}(?!${space})`, 'gu'))) {
        const gap = match.index;
        const hits = terms.flatMap((term) => [...term.preferred].flatMap((_, index, all) => {
          if (index === 0) return [];
          const head = all.slice(0, index).join(''); const from = gap - head.length; const to = from + term.preferred.length + count;
          return text.slice(from, gap) === head && text.slice(gap + count, to) === all.slice(index).join('') && from >= 0 ? [{ term, from, to }] : [];
        }));
        if (hits.length === 0) continue;
        const widest = hits.reduce((a, b) => b.to - b.from > a.to - a.from ? b : a);
        const anchor = paragraph.anchor(widest.from, widest.to);
        const edge = (char: string | undefined): boolean => char !== undefined && /[A-Za-z0-9_]/u.test(char);
        const reason = layout(widest.from, widest.to) ?? (columns ? 'columns' : widest.term.kind !== 'term' ? 'confirmed-name'
          : hits.length > 1 || edge(text[widest.from]) && edge(text[widest.from - 1]) || edge(text[widest.to - 1]) && edge(text[widest.to]) ? 'ambiguous-term' : null);
        if (anchor !== null && reason === null) found.push({ rule: spaces, anchor, proposed: anchor.quote.replace(space.repeat(count), ''), basis: `本书术语表写作“${widest.term.preferred}”。` });
        else if (reason !== null) skip(spaces, anchor, reason);
      }
    }

    const table = runnable.get('table-form');
    if (table !== undefined && forms !== null) for (const hit of forms.hits.get(paragraph.blockId) ?? []) {
      const to = hit.start + hit.literal.length; const anchor = paragraph.anchor(hit.start, to);
      const entries = hit.entries.filter((entry) => entry.discouraged.includes(hit.literal));
      if (anchor === null || entries.length === 0) continue;
      const named = context.bookTerms.some((term) => [term.preferred, ...term.variants].some((word) => {
        for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) if (at < to && hit.start < at + word.length) return true;
        return false;
      }));
      const reason = layout(hit.start, to) ?? (named ? 'confirmed-name' : entries.some((entry) => entry.condition !== null) ? 'conditional-form'
        : new Set(entries.map((entry) => entry.recommended)).size > 1 || hit.rule === 'C02' && [...entries[0]!.recommended].length > 1 ? 'several-forms' : null);
      if (reason !== null) { skip(table, anchor, reason); continue; }
      found.push({ rule: table, anchor, proposed: null, basis: '所选字表列有另一种写法，是否采用由编辑判断。', alternatives: entries.map((entry) => {
        const pin = forms.pins.find((item) => item.tableId === entry.tableId)!;
        return { form: entry.recommended, table: pin.name, edition: pin.label, condition: entry.condition };
      }) });
    }

    const numbers = runnable.get('peer-number-forms');
    if (numbers !== undefined) {
      const { units, minimumPeers } = numbers.params as { units: readonly string[]; minimumPeers: number };
      const labels = [...text.matchAll(new RegExp(`第([0-9０-９]+|[${digits}]+)(${units.join('|')})`, 'gu'))].flatMap((match) => {
        const anchor = paragraph.anchor(match.index, match.index + match[0].length);
        return anchor === null ? [] : [{ paragraph, anchor, unit: match[2]!, ...numberValue(match[1]!), from: match.index, to: match.index + match[0].length }];
      });
      const open = labels.filter((label) => layout(label.from, label.to) === null);
      const first = open.find((label) => text.slice(0, label.from).trim() === '');
      if (first !== undefined) leading.push(first);
      for (const unit of new Set(open.map((label) => label.unit))) {
        const peers = open.filter((label) => label !== first && label.unit === unit);
        if (peers.length < minimumPeers || new Set(peers.map((peer) => peer.form)).size < 2) continue;
        const odd = peers.find((peer) => peer.form !== peers[0]!.form)!;
        // Numbers of different works need not agree: a title in the paragraph means the owner of each number is not certain.
        if (/《/u.test(text)) skip(numbers, odd.anchor, 'cited-work');
        else found.push({ rule: numbers, anchor: odd.anchor, proposed: null, basis: `同段的“第…${unit}”并用汉字数字和阿拉伯数字。`, peers: peers.map((peer) => peer.anchor) });
      }
    }
  }

  const numbers = runnable.get('peer-number-forms');
  if (numbers !== undefined) {
    const minimum = Number(numbers.params.minimumPeers);
    // A run is the labels that open consecutive paragraphs, one unit, one level.
    for (let start = 0; start < leading.length;) {
      let end = start + 1;
      while (end < leading.length && leading[end]!.unit === leading[start]!.unit && leading[end]!.paragraph.position === leading[end - 1]!.paragraph.position + 1) end++;
      const run = leading.slice(start, end); start = end;
      if (run.length < minimum || new Set(run.map((label) => label.form)).size < 2) continue;
      const odd = run.find((label) => label.form !== run[0]!.form)!;
      if (run.some((label, index) => index > 0 && label.value !== run[index - 1]!.value + 1)) skip(numbers, odd.anchor, 'not-one-series');
      else found.push({ rule: numbers, anchor: odd.anchor, proposed: null, basis: `同一组“第…${odd.unit}”并用汉字数字和阿拉伯数字。`, peers: run.map((label) => label.anchor) });
    }
  }

  const items: MechanicalItem[] = [];
  for (const entry of found) {
    const { rule, anchor, proposed } = entry;
    const same = context.existingFindings.find((finding) => finding.blockId === anchor.blockId && finding.fromGrapheme === anchor.fromGrapheme && finding.toGrapheme === anchor.toGrapheme);
    const competing = context.existingFindings.some((finding) => finding !== same && rangesOverlap(finding, anchor)) || found.some((other) => other !== entry && rangesOverlap(other.anchor, anchor));
    if (competing) { skip(rule, anchor, 'competing-finding'); continue; }
    const decision = protection.decide({ anchor, ruleId: rule.id, replacement: proposed });
    items.push({
      itemId: sha256Hex(canonicalJson({ pin: plan.pinDigest, rule: rule.id, version: rule.version, anchor, paragraph: source.paragraph(anchor.blockId)!.digest, proposed })),
      ruleId: rule.id as MechanicalRuleId, ruleVersion: rule.version, anchor, proposed, handling: handlingOf(rule, decision, same !== undefined),
      basis: entry.basis, reason: decision.message, protection: decision, alternatives: entry.alternatives ?? [], peers: entry.peers ?? [], existingFindingId: same?.findingId ?? null,
    });
  }
  const order = new Map(source.paragraphs.map((paragraph, index) => [paragraph.blockId, index]));
  const byPlace = (a: ContentRange, b: ContentRange): number => order.get(a.blockId)! - order.get(b.blockId)! || a.fromGrapheme - b.fromGrapheme;
  items.sort((a, b) => byPlace(a.anchor, b.anchor)); excluded.sort(byPlace);
  const body = {
    schema: 'ai7.editorial-content.mechanical/1' as const, pinDigest: plan.pinDigest,
    source: { branchId: source.branchId, digest: source.digest, paragraphs: source.paragraphs.length },
    rules: plan.rules.map(({ rule, gaps }) => ({ ruleId: rule.id as MechanicalRuleId, version: rule.version, state: gaps.length === 0 ? 'checked' as const : 'not-run' as const,
      items: items.filter((item) => item.ruleId === rule.id).length, gaps })),
    items, excluded, unapplied: protection.unapplied(),
  };
  return { ...body, digest: sha256Hex(canonicalJson(body)) };
}

/** Only a rule limited to `batch`, at a place K01 lets through, that no other check already shows, enters a batch preview. */
function handlingOf(rule: ContentRule, decision: ProtectionDecision, shown: boolean): MechanicalItem['handling'] {
  if (decision.action === 'keep' || decision.action === 'clarify' || decision.action === 'escalate') return decision.action;
  if (rule.limit === 'advisory') return 'advisory';
  return rule.limit === 'batch' && decision.action === 'preview' && !shown ? 'batch' : 'single';
}

/** The rules of K02 with what each still lacks. A missing table or word list stops its own rule only. */
export function mechanicalRules(group: ContentGroup, enabled: (ruleId: string) => boolean, forms: FormEvidence | null, terms: readonly BookTermEntry[]): MechanicalPlan['rules'] {
  return group.rules.map((rule) => ({ rule, gaps: !enabled(rule.id) ? [{ code: 'DISABLED' as const, groupId: group.groupId, ruleId: rule.id, message: `${rule.title}：已经停用，没有检查。` }]
    : rule.predicate === 'table-form' ? forms?.gaps ?? []
    : rule.predicate === 'split-term' && terms.length === 0 ? [{ code: 'TERMS_MISSING' as const, groupId: group.groupId, ruleId: rule.id, message: `${rule.title}：本书还没有确认过的术语，没有检查。` }] : [] }));
}
