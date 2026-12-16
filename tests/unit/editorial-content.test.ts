import { describe, expect, it } from 'vitest';
import { contentDigest, embeddedCarrier, embeddedCatalogue, readContentCatalogue, type ContentCarrier, type ContentCase, type ContentRule } from '../../src/service/editorial-content/catalogue.js';
import { checkDeliveryItem, deliveryTemplates } from '../../src/service/editorial-content/delivery-templates.js';
import { ManuscriptSource, SourceParagraph } from '../../src/service/editorial-content/manuscript-source.js';
import { mechanicalRules, scanMechanical, type FormEvidence, type MechanicalContext } from '../../src/service/editorial-content/mechanical.js';
import { judgeReveal, knowledgeTimeline, recheckPremises } from '../../src/service/editorial-content/reveal-timing.js';
import { SpeakerProtection } from '../../src/service/editorial-content/speaker-protection.js';
import { assessWordingAndFact } from '../../src/service/editorial-content/wording-and-fact.js';
import { PREINSTALLED_TABLE_KEYS, preinstalledEntries } from '../../src/service/standard-tables.js';
import type { ContentAnchor, EditorialRegister, KnowledgeEntry, MechanicalScan, RevealCandidate } from '../../src/shared/protocol/editorial-content.js';

// Issue #1882: the interpreters over authored synthetic sentences only. No manuscript, no table data, no network, no model.
const blockId = (position: number): string => `blk_${String(position).padStart(24, '0')}`;
function sourceOf(paragraphs: readonly string[], locked: readonly number[] = []): ManuscriptSource {
  return new ManuscriptSource('branch', paragraphs.map((text, index) => new SourceParagraph(blockId(index + 1), index + 1, 'paragraph', text)), new Set(locked.map(blockId)));
}
function anchorIn(source: ManuscriptSource, position: number, quote: string): ContentAnchor {
  const paragraph = source.paragraph(blockId(position))!;
  const at = paragraph.text.indexOf(quote);
  return paragraph.anchor(at, at + quote.length)!;
}
const CONTEXT: MechanicalContext = { register: 'light', speakers: [], exceptions: [], keptPassages: [], bookTerms: [], existingFindings: [], verseBlockIds: [] };
const group = (id: string) => embeddedCatalogue().groups.find((entry) => entry.groupId === id)!;
const rule = (predicate: string): ContentRule => embeddedCatalogue().groups.flatMap((entry) => entry.rules).find((entry) => entry.predicate === predicate)!;
function scan(source: ManuscriptSource, context: Partial<MechanicalContext> = {}, forms: FormEvidence | null = null): MechanicalScan {
  const full = { ...CONTEXT, ...context };
  const pass = scanMechanical(source, { pinDigest: 'a'.repeat(64), guard: rule('same-speaker-usage'), guardOn: true, rules: mechanicalRules(group('K02'), () => true, forms, full.bookTerms) }, full, forms);
  let step = pass.next();
  while (!step.done) step = pass.next();
  return step.value;
}

/** Run one shipped case through the same interpreter the product calls. */
function runCase(item: ContentCase): void {
  const source = sourceOf(item.paragraphs as string[]);
  const expected = item.expect as Record<string, unknown>;
  const predicate = embeddedCatalogue().groups.flatMap((entry) => entry.rules).find((entry) => entry.id === item.rule)!.predicate;
  if (predicate === 'same-speaker-usage') {
    const probe = item.probe as { paragraph: number; quote: string; replacement: string };
    const guard = new SpeakerProtection(rule(predicate), true, (item.speakers as string[]).map((name) => ({ name, aliases: [] })), { ...CONTEXT, register: item.register as EditorialRegister, source });
    expect(guard.decide({ anchor: anchorIn(source, probe.paragraph, probe.quote), ruleId: 'PUNC-01', replacement: probe.replacement })).toMatchObject(expected);
  } else if (group('K02').rules.some((entry) => entry.id === item.rule)) {
    const table = item.table as { kind: 'word-forms'; entries: [string, string[], string | null][] } | undefined;
    const forms: FormEvidence | null = table === undefined ? null : {
      pins: [{ tableId: 't', versionId: 'v', digest: '', kind: table.kind, name: '合成词表', label: '2026年合成版', source: '合成来源' }], gaps: [],
      hits: new Map(source.paragraphs.map((paragraph) => [paragraph.blockId, table.entries.flatMap(([recommended, discouraged, condition]) => discouraged.filter((word) => paragraph.text.includes(word)).map((literal) => ({
        rule: 'V01' as const, start: paragraph.text.indexOf(literal), literal, entries: [{ tableId: 't', recommended, discouraged, condition, source: null, strength: 'house' as const }] })))])),
    };
    const result = scan(source, { register: item.register as EditorialRegister, bookTerms: (item.terms ?? []) as MechanicalContext['bookTerms'] }, forms);
    const found = result.items.filter((entry) => entry.ruleId === item.rule);
    if (expected.excluded === undefined) expect(found).toMatchObject([{ anchor: { quote: expected.quote }, proposed: expected.proposed, handling: expected.handling }]);
    else { expect(found).toEqual([]); expect(result.excluded).toMatchObject([{ ruleId: item.rule, reason: expected.excluded }]); }
  } else if (predicate === 'knowledge-order') {
    const entries = (item.entries as { holder: string | null; role: 'use'; mode: 'narration'; paragraph: number; quote: string }[]).map((entry, index): KnowledgeEntry => ({ entryId: `e${index}`, matter: '信的来历',
      holder: entry.holder === null ? { kind: 'reader' } : { kind: 'character', name: entry.holder }, role: entry.role, mode: entry.mode, anchor: anchorIn(source, entry.paragraph, entry.quote) }));
    expect(knowledgeTimeline(rule(predicate), entries, source).matters[0]!.characters).toMatchObject([{ name: expected.character, state: expected.state }]);
  } else if (predicate === 'strongest-counterexample') {
    expect(judgeReveal(rule(predicate), candidateIn(source, item.stands as string | null), source).state).toBe(expected.state);
  } else if (predicate === 'proposition-evidence') {
    const pages = new Map((item.pages as { id: string; text: string }[]).map((page) => [page.id, { url: 'https://example.org', capturedAt: '2026-12-15T00:00:00.000Z', text: page.text }]));
    const evidence = (item.evidence as { page?: string; passage?: string; stance?: 'supports'; lead?: 'search-hit' }[]).map((entry) => entry.lead !== undefined
      ? { kind: 'lead' as const, from: entry.lead, note: '' } : { kind: 'page' as const, evidenceId: entry.page!, passage: entry.passage!, stance: entry.stance! });
    const result = assessWordingAndFact(rule(predicate), { anchor: anchorIn(source, 1, item.quote as string), context: 'real-world', propositions: [{ propositionId: 'p', statement: '', time: null, place: null, evidence }] }, source, (id) => pages.get(id) ?? null);
    expect(result.propositions[0]!.state).toBe(expected.state);
  } else {
    const template = deliveryTemplates(group('K05')).find((entry) => entry.templateId === item.template)!;
    expect(checkDeliveryItem(rule(predicate), template, item.values as Record<string, unknown>, source).state).toBe(expected.state);
  }
}
function candidateIn(source: ManuscriptSource, stands: string | null): RevealCandidate {
  return { claim: '合成判断', primary: anchorIn(source, 1, '合成主依据'), premises: [anchorIn(source, 2, '合成前提')], readFrom: 'manuscript',
    counterexamples: (['restricted-viewpoint', 'misdirection', 'delayed-revelation'] as const).map((kind) => ({ kind, result: kind === stands ? 'stands' : 'answered', reason: '合成理由', anchor: null })),
    smallestChange: '合成改法', costOfLeaving: '合成代价', authorQuestion: '合成问题？' };
}

describe('the shipped content proves each of its rules', () => {
  it.each(embeddedCatalogue().groups.flatMap((entry) => entry.cases.map((item) => [`${entry.groupId} ${item.id}`, item] as const)))('%s', (_, item) => { runCase(item); });

  it('admits all five groups, and clears none of the four existing tables', () => {
    const catalogue = embeddedCatalogue();
    expect(catalogue.groups.map((entry) => [entry.groupId, entry.gaps])).toEqual([['K01', []], ['K02', []], ['K03', []], ['K04', []], ['K05', []]]);
    expect(catalogue.sources.map((source) => [source.key, source.cleared])).toEqual(PREINSTALLED_TABLE_KEYS.map((key) => [key, false]));
    expect(catalogue.sources.every((source) => source.facts.length > 0 && source.gaps.length > 0)).toBe(true);
    // The recorded counts are those of the data itself.
    expect(preinstalledEntries('tgh-2013')).toHaveLength(8105);
    expect(preinstalledEntries('gf-1001-2001').filter((entry) => entry[4] !== null)).toHaveLength(44);
    expect(preinstalledEntries('gf-1001-2001')).toHaveLength(338 + 44);
  });
});

describe('content that cannot be trusted stays out, with its reason', () => {
  function altered(change: (carrier: { kind: ContentCarrier['kind']; manifest: any; files: Record<string, any> }) => void): ReturnType<typeof readContentCatalogue>['groups'][number] {
    const carrier = structuredClone(embeddedCarrier()) as { kind: ContentCarrier['kind']; manifest: any; files: Record<string, any> };
    change(carrier);
    return readContentCatalogue(carrier).groups.find((entry) => entry.groupId === 'K02')!;
  }
  const entry = (carrier: { manifest: any }) => carrier.manifest.groups.find((item: { id: string }) => item.id === 'K02');
  const resealed = (change: (content: any) => void) => (carrier: { manifest: any; files: Record<string, any> }): void => {
    change(carrier.files['K02/1/content.json']);
    entry(carrier).files['K02/1/content.json'] = contentDigest(carrier.files['K02/1/content.json']);
  };
  it.each([
    ['a design without content', 'DESIGN_ONLY', (c: any) => { entry(c).status = 'design'; }],
    ['a script', 'FILE_KIND_REFUSED', (c: any) => { entry(c).files['K02/1/run.js'] = ''; }],
    ['no statement of rights', 'RIGHTS_MISSING', (c: any) => { delete entry(c).rights; }],
    ['rights without evidence', 'RIGHTS_MISSING', (c: any) => { entry(c).rights.evidence = []; }],
    ['an unsigned package', 'SIGNATURE_MISSING', (c: any) => { c.kind = 'package'; }],
    ['a missing file', 'FILE_MISSING', (c: any) => { delete c.files['K02/1/checks.json']; }],
    ['an extra file', 'FILE_UNDECLARED', (c: any) => { c.files['K02/1/more.json'] = {}; }],
    ['changed words', 'DIGEST_MISMATCH', (c: any) => { c.files['K02/1/content.json'].rules[0].title = '改过的标题'; }],
    ['another engine', 'ENGINE_INCOMPATIBLE', (c: any) => { entry(c).engine = { from: 2, to: 3 }; }],
    ['a rule asking for more than it may', 'CONTENT_INVALID', resealed((content) => { content.rules[3].limit = 'batch'; })],
    ['a rule no program runs', 'CONTENT_INVALID', resealed((content) => { content.rules[0].predicate = 'model-says-so'; })],
    ['a rule without its counterexample', 'REFERENCE_BROKEN', resealed((content) => { content.rules[0].id = 'PUNC-09'; })],
  ] as const)('%s', (_, code, change) => { expect(altered(change).gaps.map((gap) => gap.code)).toContain(code); });

  it('keeps a package from clearing its own table sources', () => {
    const carrier = structuredClone(embeddedCarrier()) as any;
    carrier.kind = 'package'; carrier.manifest.sources[0].gaps = [];
    expect(readContentCatalogue(carrier).sources[0]!.cleared).toBe(false);
  });
});

describe('K01 keeps a person’s way of speaking apart from everything else', () => {
  const decide = (source: ManuscriptSource, anchor: ContentAnchor, context: Partial<MechanicalContext> & { mandatory?: boolean } = {}, on = true) =>
    new SpeakerProtection(rule('same-speaker-usage'), on, [{ name: '老周', aliases: ['周师傅'] }, { name: '小李', aliases: [] }], { ...CONTEXT, ...context, source })
      .decide({ anchor, ruleId: 'PUNC-01', replacement: '我', mandatory: context.mandatory === true });
  const TALK = ['老周说：“俺晓得。”', '周师傅摆手道：“俺不去。”', '小李问：“俺也去吗？”', '俺字写在墙上。', '他说：“俺来。”', '老周的儿子说：“俺来。”', '告诉老周说：“俺来。”'];

  it('protects the speaker who is consistent, through an alias, and nobody else', () => {
    const source = sourceOf(TALK);
    expect(decide(source, anchorIn(source, 1, '俺'))).toMatchObject({ action: 'keep', because: 'same-speaker', attribution: { state: 'confirmed', speaker: '老周' }, evidence: [{ blockId: blockId(2), quote: '俺' }] });
    expect(decide(source, anchorIn(source, 3, '俺'))).toMatchObject({ action: 'review', because: 'speaker-mixed', evidence: [] });
    expect(decide(source, anchorIn(source, 4, '俺'))).toMatchObject({ action: 'preview', attribution: { state: 'narration' } });
  });
  it.each([[5, 'pronoun'], [6, 'several-names'], [7, 'unknown-name']] as const)('asks when paragraph %i does not say who speaks (%s)', (position, reason) => {
    const source = sourceOf(TALK);
    expect(decide(source, anchorIn(source, position, '俺'))).toMatchObject({ action: 'clarify', because: 'speaker-unknown', attribution: { state: 'uncertain', reason } });
  });
  it('gives an unset register a question, and 原貌保留 an individual look', () => {
    const source = sourceOf(TALK);
    expect(decide(source, anchorIn(source, 4, '俺'), { register: null })).toMatchObject({ action: 'clarify', because: 'register-unset' });
    expect(decide(source, anchorIn(source, 4, '俺'), { register: 'preserve' })).toMatchObject({ action: 'review', because: 'register-preserve' });
  });
  it('escalates a mandatory rule against protected words instead of changing them', () => {
    const source = sourceOf(TALK);
    expect(decide(source, anchorIn(source, 1, '俺'), { mandatory: true })).toMatchObject({ action: 'escalate', because: 'same-speaker' });
  });
  it('holds kept passages and locks with the method off, and drops a kept passage whose words changed', () => {
    const source = sourceOf(TALK, [2]);
    const kept = { ...anchorIn(source, 1, '俺'), decisionId: 'd1' };
    expect(decide(source, kept, { keptPassages: [kept] }, false)).toMatchObject({ action: 'keep', because: 'kept-passage' });
    expect(decide(source, anchorIn(source, 2, '俺'), {}, false)).toMatchObject({ action: 'keep', because: 'locked' });
    const edited = sourceOf(['老周说：“我晓得。”']);
    const guard = new SpeakerProtection(rule('same-speaker-usage'), true, [], { ...CONTEXT, keptPassages: [kept], source: edited });
    expect(guard.unapplied()).toEqual([{ id: 'd1', reason: 'text-changed' }]);
  });
  it('limits an exception to its speaker, and reports one that names no condition', () => {
    const source = sourceOf(TALK);
    const exceptions = [{ exceptionId: 'x1', ruleId: null, literal: '俺', range: null, speaker: '小李' }, { exceptionId: 'x2', ruleId: null, literal: null, range: null, speaker: null }];
    expect(decide(source, anchorIn(source, 3, '俺'), { exceptions })).toMatchObject({ action: 'keep', because: 'book-exception' });
    expect(decide(source, anchorIn(source, 4, '俺'), { exceptions })).toMatchObject({ action: 'preview' });
    expect(scan(source, { exceptions }).unapplied).toEqual([{ id: 'x2', reason: 'advice-only' }]);
  });
});

describe('K02 says what it left alone', () => {
  it.each([
    ['repeated-words', '那、、那个、这个都行。'], ['not-list-items', '他停了停、、走了。'], ['code-or-address', '`苹果、、梨、桃`。'], ['longer-run', '苹果、、、、梨、桃。'],
  ] as const)('PUNC-01: %s', (reason, text) => {
    const result = scan(sourceOf([text]));
    expect(result.items).toEqual([]);
    expect(result.excluded).toMatchObject([{ ruleId: 'PUNC-01', reason }]);
  });
  it('leaves verse, locked text and a place another check already shows out of the batch', () => {
    const text = '苹果、、梨、桃。';
    expect(scan(sourceOf([text]), { verseBlockIds: [blockId(1)] }).excluded).toMatchObject([{ reason: 'verse' }]);
    expect(scan(sourceOf([text], [1])).items).toMatchObject([{ handling: 'keep', protection: { because: 'locked' } }]);
    const at = anchorIn(sourceOf([text]), 1, '、、');
    expect(scan(sourceOf([text]), { existingFindings: [{ ...at, findingId: 'f1', ruleId: 'H01' }] }).items).toMatchObject([{ handling: 'single', existingFindingId: 'f1' }]);
    expect(scan(sourceOf([text]), { existingFindings: [{ ...at, toGrapheme: at.toGrapheme + 1, findingId: 'f2', ruleId: 'H01' }] })).toMatchObject({ items: [], excluded: [{ reason: 'competing-finding' }] });
  });
  it('joins only a confirmed term, across exactly two ordinary spaces, outside columns', () => {
    const bookTerms = [{ kind: 'term' as const, preferred: '合成术语', variants: ['合成朮语'] }];
    for (const text of ['合成 术语', '合成   术语', '合成　　术语', '另外  词语']) expect(scan(sourceOf([text]), { bookTerms })).toMatchObject({ items: [], excluded: [] });
    expect(scan(sourceOf(['甲  乙  合成  术语']), { bookTerms }).excluded).toMatchObject([{ reason: 'columns' }]);
    expect(scan(sourceOf(['合成  术语']), { bookTerms, register: 'preserve' }).items).toMatchObject([{ handling: 'single', proposed: '合成术语' }]);
  });
  it('never turns a rule that could not run into a clean result', () => {
    expect(scan(sourceOf(['合成  术语'])).rules.find((entry) => entry.ruleId === 'SPACE-01')).toMatchObject({ state: 'not-run', items: 0, gaps: [{ code: 'TERMS_MISSING' }] });
  });
  it('compares only peers: not dates, not numbers of different works, not a quotation', () => {
    expect(scan(sourceOf(['第一条 甲。', '第2年 乙。', '第三条 丙。'])).items).toEqual([]);
    expect(scan(sourceOf(['依《合成甲法》第3条、第四条和《合成乙法》第5条。'])).excluded).toMatchObject([{ ruleId: 'NUM-01', reason: 'cited-work' }]);
    expect(scan(sourceOf(['他念：“第3条、第四条和第5条。”'])).items).toEqual([]);
    expect(scan(sourceOf(['依照第3条、第四条和第5条办理。'])).items).toMatchObject([{ ruleId: 'NUM-01', anchor: { quote: '第四条' }, proposed: null, handling: 'advisory' }]);
  });
  it('counts places in whole graphemes', () => {
    const result = scan(sourceOf(['👨‍👩‍👧苹果。苹果、、梨和桃。']));
    expect(result.items[0]!.anchor).toEqual({ blockId: blockId(1), fromGrapheme: 6, toGrapheme: 8, quote: '、、' });
  });
});

describe('K03 separates the reader from the people in the story', () => {
  const entry = (source: ManuscriptSource, entryId: string, holder: string | null, role: KnowledgeEntry['role'], position: number, quote: string, mode: KnowledgeEntry['mode'] = 'narration'): KnowledgeEntry =>
    ({ entryId, matter: '信', holder: holder === null ? { kind: 'reader' } : { kind: 'character', name: holder }, role, mode, anchor: anchorIn(source, position, quote) });
  const STORY = ['桌上有封信。', '合成乙说信是假的。', '信确实是假的。'];
  it('keeps the first clue, the confirmation and a statement apart', () => {
    const source = sourceOf(STORY);
    const result = knowledgeTimeline(rule('knowledge-order'), [entry(source, 'c', null, 'confirmation', 3, '信确实是假的'), entry(source, 'b', null, 'confirmation', 2, '信是假的', 'testimony'), entry(source, 'a', null, 'clue', 1, '有封信')], source);
    expect(result.matters[0]!.reader).toMatchObject({ firstClue: { entryId: 'a', position: 1 }, confirmed: { entryId: 'c', position: 3 } });
  });
  it('holds a person pending while one of their passages cannot be read back', () => {
    const source = sourceOf(STORY);
    const lost = { ...entry(source, 'x', '合成乙', 'confirmation', 1, '有封信'), anchor: { blockId: blockId(1), fromGrapheme: 0, toGrapheme: 4, quote: '摘要里的话' } };
    const result = knowledgeTimeline(rule('knowledge-order'), [lost, entry(source, 'y', '合成乙', 'use', 2, '信是假的')], source);
    expect(result).toMatchObject({ pending: [{ entryId: 'x', reason: 'text-differs' }], matters: [{ characters: [{ state: 'pending' }] }] });
  });
  it('waits for the passages themselves and for every counterexample', () => {
    const source = sourceOf(['合成主依据在这里。', '合成前提在这里。']);
    const full = candidateIn(source, null);
    const judge = (change: Partial<RevealCandidate>) => judgeReveal(rule('strongest-counterexample'), { ...full, ...change }, source);
    expect(judge({ readFrom: 'summary' }).state).toBe('pending');
    expect(judge({ premises: [] }).state).toBe('pending');
    expect(judge({ counterexamples: full.counterexamples.slice(1) })).toMatchObject({ state: 'pending', reasons: ['还没有用“受限视角”反驳过。'] });
    expect(judge({ authorQuestion: '' })).toMatchObject({ state: 'pending', reasons: ['还没有写明给作者的问题。'] });
    expect(judge({ primary: { ...full.primary, quote: '改写过的话' } }).state).toBe('pending');
  });
  it('asks for review when a premise leaves the returned text, and unlocks nothing', () => {
    const source = sourceOf(['合成主依据在这里。', '合成前提在这里。']);
    const judgement = judgeReveal(rule('strongest-counterexample'), candidateIn(source, null), source);
    expect(recheckPremises(judgement, source)).toEqual({ state: 'unchanged', changed: [], unlocks: false });
    expect(recheckPremises(judgement, sourceOf(['合成主依据在这里。', '这里改写了。']))).toMatchObject({ state: 'review', unlocks: false, changed: [{ role: 'premise', reason: 'passage-removed' }] });
    expect(recheckPremises(judgement, sourceOf(['合成主依据在这里。']))).toMatchObject({ changed: [{ role: 'premise', reason: 'paragraph-missing' }] });
  });
});

describe('K04 keeps wording, propositions and outside evidence apart', () => {
  const source = sourceOf(['合成塔建于1950年，高五十米。']);
  const pages: Record<string, string> = { a: '合成塔建成于1950年。', copy: '合成塔建成于\n1950年。', b: '合成塔实际建成于1952年。', c: '另一座塔的介绍。' };
  const page = (evidenceId: string, passage: string, stance: 'supports' | 'contradicts' = 'supports') => ({ kind: 'page' as const, evidenceId, passage, stance });
  const proposition = (propositionId: string, evidence: readonly ReturnType<typeof page>[]) => ({ propositionId, statement: '合成命题', time: null, place: null, evidence });
  const assess = (propositions: ReturnType<typeof proposition>[], context: 'real-world' | 'fiction' | 'quotation' = 'real-world', anchor: ContentAnchor | null = anchorIn(source, 1, '合成塔建于1950年')) =>
    assessWordingAndFact(rule('proposition-evidence'), { anchor, context, propositions }, source, (id) => pages[id] === undefined ? null : { url: 'https://example.org/' + id, capturedAt: '2026-12-15T00:00:00.000Z', text: pages[id]! });
  it('leaves the rest of a claim open when only one part is supported', () => {
    expect(assess([proposition('year', [page('a', '建成于1950年')]), proposition('height', [])])).toMatchObject({ state: 'partly-open', propositions: [{ state: 'supported' }, { state: 'unresolved' }] });
  });
  it('shows contradiction, counts one copied text once, and tells a read page from a located passage', () => {
    expect(assess([proposition('year', [page('a', '建成于1950年'), page('b', '建成于1952年', 'contradicts')])]).propositions[0]).toMatchObject({ state: 'conflicting', independentSources: 2 });
    expect(assess([proposition('year', [page('a', '建成于1950年'), page('copy', '建成于1950年')])]).propositions[0]).toMatchObject({ state: 'supported', independentSources: 1 });
    expect(assess([proposition('year', [page('c', '建成于1950年')])]).propositions[0]).toMatchObject({ state: 'unresolved', evidence: [{ level: 'page-read' }] });
  });
  it('never lets a supported fact supply missing words, nor exact words prove a fact', () => {
    const paraphrase = { ...anchorIn(source, 1, '合成塔建于1950年'), quote: '合成塔一九五〇年建成' };
    expect(assess([proposition('year', [page('a', '建成于1950年')])], 'real-world', paraphrase)).toMatchObject({ wording: { state: 'context-only' }, propositions: [{ state: 'supported' }] });
    expect(assess([proposition('year', [])])).toMatchObject({ wording: { state: 'verbatim' }, state: 'partly-open' });
  });
  it('does not judge fiction by outside facts', () => {
    expect(assess([proposition('year', [page('b', '建成于1952年', 'contradicts')])], 'fiction').propositions[0]).toMatchObject({ state: 'not-applicable' });
  });
});

describe('K05 keeps the internal analysis inside', () => {
  const source = sourceOf(['合成原文在这里。']);
  const templates = deliveryTemplates(group('K05'));
  const check = (templateId: string, values: Record<string, unknown>, internal: string[] = []) => checkDeliveryItem(rule('delivery-fields'), templates.find((entry) => entry.templateId === templateId)!, values, source, internal);
  const AUTHOR = { topic: '开篇的节奏', question: '想留给读者什么印象？', location: '第1段' };
  it('serves the three views and returned work, each naming what the editor decides', () => {
    expect(new Set(templates.map((entry) => entry.view))).toEqual(new Set(['initial-review', 'chapter-edit', 'final-proof', 'returned-work']));
    expect(templates.every((entry) => entry.editorDecides.length === 4)).toBe(true);
  });
  it('takes original words from the manuscript only, and leaves out a chapter item it cannot verify', () => {
    const verified = anchorIn(source, 1, '合成原文');
    expect(check('T-INITIAL-AUTHOR', { ...AUTHOR, verifiedExcerpt: verified }).fields).toContainEqual({ key: 'verifiedExcerpt', label: '原文', value: '合成原文' });
    expect(check('T-INITIAL-AUTHOR', { ...AUTHOR, verifiedExcerpt: '随手写的原文' })).toMatchObject({ state: 'refused', refusals: [{ code: 'FIELD_INVALID' }] });
    const wrong = { ...verified, quote: '改过的原文' };
    expect(check('T-INITIAL-AUTHOR', { ...AUTHOR, verifiedExcerpt: wrong })).toMatchObject({ state: 'ready', notices: ['原文与这一稿核对不上，没有带出。'] });
    expect(check('T-CHAPTER-AUTHOR', { topic: '说明', request: '请核对', location: '第1段', verifiedExcerpt: wrong })).toMatchObject({ state: 'omitted', fields: [] });
  });
  it('refuses text copied from the internal analysis', () => {
    const internal = ['这一段的动机不可信，作者没有想清楚。'];
    expect(check('T-INITIAL-AUTHOR', { ...AUTHOR, request: '请看：这一段的动机不可信，作者没有想清楚。' }, internal)).toMatchObject({ state: 'refused', fields: [], refusals: [{ code: 'INTERNAL_TEXT', field: 'request' }] });
    expect(check('T-INITIAL-AUTHOR', AUTHOR, internal).state).toBe('ready');
  });
});
