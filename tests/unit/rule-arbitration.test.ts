import { describe, expect, it } from 'vitest';
import { noteOf, tableRules } from '../../src/service/rules/place-rules.js';
import { preinstalledDigest, preinstalledTableId, type PreinstalledTableKey } from '../../src/service/standard-tables.js';
import { arbitrate, EVERYWHERE, RULE_LAYER, type ArbitrationPlace, type ArbitrationRule, type RuleScope } from '../../src/service/rules/arbitrate.js';

const AT = '2026-12-17T08:00:00.000Z';
const place: ArbitrationPlace = { bookId: 'book-a', people: [], seriesIds: [], genre: null, purpose: null, categoryId: 'style-and-format',
  speech: { state: 'narration' }, range: { blockId: 'p1', fromGrapheme: 4, toGrapheme: 6 }, at: AT };
const standard = { kind: 'require', result: '普通话' } as const, keep = { kind: 'forbid' } as const;

function rule(ruleId: string, layer: ArbitrationRule['layer'], action: ArbitrationRule['action'], scope: Partial<RuleScope> = {}, more: Partial<ArbitrationRule> = {}): ArbitrationRule {
  return { ruleId, kind: 'preference', layer, source: ruleId, version: '1', authority: { force: 'editor', issuer: '本机编辑' },
    scope: { ...EVERYWHERE, ...scope }, action, exceptions: [], validity: { from: null, until: null, withdrawn: false }, ...more };
}
const ids = (entries: readonly { readonly rule: ArbitrationRule }[]) => entries.map((entry) => entry.rule.ruleId);
/** The same rules in every order must read the same, word for word. */
function settled(rules: readonly ArbitrationRule[], at: ArbitrationPlace = place) {
  const answer = arbitrate(rules, at);
  for (let turn = 1; turn < rules.length; turn += 1) expect(arbitrate([...rules.slice(turn), ...rules.slice(0, turn)], at)).toEqual(answer);
  expect(arbitrate([...rules].reverse(), at)).toEqual(answer);
  return answer;
}

describe('six layers', () => {
  it.each([
    [1, 2], [2, 3], [3, 4], [4, 5], [5, 6],
  ] as const)('lets layer %i govern over layer %i', (higher, lower) => {
    const force = higher === 1 ? { authority: { force: 'mandatory', issuer: '国家语委' } } as const : {};
    const answer = settled([rule('low', lower, standard), rule('high', higher, { kind: 'require', result: '别样' }, {}, force)]);
    expect(answer.outcome).toBe('proceed');
    expect(ids(answer.governing)).toEqual(['high']);
    expect(answer.overridden).toEqual([expect.objectContaining({ rule: expect.objectContaining({ ruleId: 'low' }), by: 'high', reason: 'lower-layer' })]);
  });

  it('names six layers in the decided order', () => {
    expect(RULE_LAYER).toEqual({ mandatory: 1, 'this-place': 2, book: 3, author: 4, 'editor-or-series': 5, house: 6 });
  });

  it('applies rules that do not conflict together', () => {
    const answer = settled([rule('house', 6, standard), rule('book', 3, standard)]);
    expect(answer.outcome).toBe('proceed');
    expect(ids(answer.governing)).toEqual(['book', 'house']);
    expect(answer.overridden).toEqual([]);
  });
});

describe('the House prefers standard Mandarin, the Book keeps dialect, the task covers narration', () => {
  const rules = [rule('house', 6, standard), rule('brief', 3, keep, { speech: { kind: 'dialogue' } }),
    rule('task', 2, standard, { speech: { kind: 'narration' } }, { kind: 'task' })];
  it('keeps dialogue and checks narration', () => {
    const dialogue = settled(rules, { ...place, speech: { state: 'confirmed', speaker: '老周' } });
    expect(dialogue.outcome).toBe('hold');
    expect(ids(dialogue.governing)).toEqual(['brief']);
    expect(dialogue.overridden).toMatchObject([{ by: 'brief', rule: { ruleId: 'house' } }]);
    expect(dialogue.excluded).toMatchObject([{ reason: 'other-speech', rule: { ruleId: 'task' } }]);
    const narration = settled(rules);
    expect(narration.outcome).toBe('proceed');
    expect(ids(narration.governing)).toEqual(['task', 'house']);
  });
  it('does not act where it cannot tell who speaks', () => {
    const uncertain = settled([rule('house', 6, standard), rule('zhou', 3, keep, { speech: { kind: 'speaker', name: '老周' } })],
      { ...place, speech: { state: 'uncertain', reason: 'pronoun' } });
    expect(uncertain.outcome).toBe('unclear');
    expect(uncertain.advice).toMatchObject([{ reason: 'speaker-unknown', rule: { ruleId: 'zhou' } }]);
    // All speech is protected whoever speaks, so a quotation without a speaker still is.
    expect(settled(rules, { ...place, speech: { state: 'uncertain', reason: 'pronoun' } }).outcome).toBe('hold');
  });
});

describe('what is left out before any layer is read', () => {
  const confirmed = { role: 'author', state: 'confirmed', personId: 'person-1', signatures: ['林野'], records: [{ personId: 'person-1', rulesFrom: null }] } as const;
  const author = rule('author', 4, keep, { person: { role: 'author', personId: 'person-1', attachedAt: AT } });
  it.each([
    ['another Book', rule('x', 3, keep, { bookId: 'book-b' }), 'other-book'],
    ['another check', rule('x', 3, keep, { categoryId: 'punctuation' }), 'other-check'],
    ['another genre', rule('x', 3, keep, { genre: '童书' }), 'other-genre'],
    ['another purpose', rule('x', 3, keep, { purpose: 'marketing' }), 'other-purpose'],
    ['another Series', rule('x', 5, keep, { seriesId: 'series-1' }), 'other-series'],
    ['another passage', rule('x', 2, keep, { range: { blockId: 'p1', fromGrapheme: 6, toGrapheme: 9 } }), 'other-place'],
    ['a withdrawn rule', rule('x', 3, keep, {}, { validity: { from: null, until: null, withdrawn: true } }), 'withdrawn'],
    ['an expired rule', rule('x', 3, keep, {}, { validity: { from: null, until: '2026-12-01T00:00:00.000Z', withdrawn: false } }), 'expired'],
    ['a rule not yet in force', rule('x', 3, keep, {}, { validity: { from: '2027-01-01T00:00:00.000Z', until: null, withdrawn: false } }), 'not-in-force'],
    ['a case the rule excepts', rule('x', 3, keep, {}, { exceptions: [{ ...EVERYWHERE, range: place.range }] }), 'excepted'],
    ['an author nobody confirmed', author, 'person-unconfirmed'],
  ] as const)('%s', (_name, excluded, reason) => {
    const answer = settled([excluded, rule('house', 6, standard)]);
    expect(answer.outcome).toBe('proceed');
    expect(answer.excluded).toMatchObject([{ reason, rule: { ruleId: excluded.ruleId } }]);
    expect(ids(answer.governing)).toEqual(['house']);
  });

  it('follows one confirmed person and no equal name', () => {
    expect(settled([author, rule('house', 6, standard)], { ...place, people: [confirmed] })).toMatchObject({ outcome: 'hold', governing: [{ rule: { ruleId: 'author' } }] });
    const namesake = { ...confirmed, personId: 'person-2', records: [{ personId: 'person-2', rulesFrom: null }] };
    expect(settled([author, rule('house', 6, standard)], { ...place, people: [namesake] })).toMatchObject({ outcome: 'proceed', excluded: [{ reason: 'other-person' }] });
    for (const state of ['withdrawn', 'ambiguous', 'coauthors-unclear', 'unlinked'] as const) {
      expect(settled([author], { ...place, people: [{ role: 'author', state, reason: '' }] }).excluded).toMatchObject([{ reason: 'person-unconfirmed' }]);
    }
  });
  it('leaves a rule attached before a merge with the Books it had', () => {
    const joined = { ...confirmed, records: [{ personId: 'person-1', rulesFrom: '2026-12-18T00:00:00.000Z' }] };
    expect(settled([author], { ...place, people: [joined] }).excluded).toMatchObject([{ reason: 'other-person' }]);
  });
});

describe('within one layer', () => {
  it('lets the narrower scope govern', () => {
    const answer = settled([rule('wide', 3, standard, { bookId: 'book-a' }), rule('narrow', 3, keep, { bookId: 'book-a', categoryId: 'style-and-format' })]);
    expect(answer).toMatchObject({ outcome: 'hold', governing: [{ rule: { ruleId: 'narrow' } }], overridden: [{ by: 'narrow', reason: 'wider-scope' }] });
  });
  it('lets an editor rule precede a learned one even where the learned one is narrower', () => {
    const answer = settled([rule('learned', 6, standard, { categoryId: 'style-and-format' }, { authority: { force: 'learned', issuer: null } }), rule('editor', 6, keep)]);
    expect(answer).toMatchObject({ outcome: 'hold', governing: [{ rule: { ruleId: 'editor' } }], overridden: [{ by: 'editor', reason: 'learned' }] });
  });
  it('leaves two opposite rules open whatever their age', () => {
    const older = rule('older', 5, standard, {}, { validity: { from: '2025-01-01T00:00:00.000Z', until: null, withdrawn: false } });
    const newer = rule('newer', 5, keep, {}, { version: '9', validity: { from: '2026-12-16T00:00:00.000Z', until: null, withdrawn: false } });
    const answer = settled([older, newer, rule('house', 6, standard)]);
    expect(answer.outcome).toBe('undecided');
    expect(ids(answer.open)).toEqual(['newer', 'older']);
    expect(answer.governing).toEqual([]);
  });
  it('does not call two overlapping scopes the narrower of each other', () => {
    const check = rule('check', 5, standard, { categoryId: 'style-and-format' }), speech = rule('speech', 5, keep, { speech: { kind: 'narration' } });
    expect(settled([check, speech]).outcome).toBe('undecided');
  });
  it('leaves two different results open and lets one shared result stand', () => {
    expect(settled([rule('a', 5, standard), rule('b', 5, { kind: 'require', result: '方言' })]).outcome).toBe('undecided');
    expect(settled([rule('a', 5, standard), rule('b', 5, standard)]).outcome).toBe('proceed');
  });
  it('is not undone by a higher rule that settles the place', () => {
    const answer = settled([rule('a', 5, standard), rule('b', 5, keep), rule('book', 3, keep)]);
    expect(answer).toMatchObject({ outcome: 'hold', governing: [{ rule: { ruleId: 'book' } }, { rule: { ruleId: 'b' } }], open: [] });
  });
});

describe('cases with their own outcome', () => {
  const national = rule('national', 1, { kind: 'require', result: '规范字' }, {}, { kind: 'mandatory', authority: { force: 'mandatory', issuer: '国家语委' } });
  it('keeps the words and asks the editor when a mandatory rule meets a protected place', () => {
    expect(settled([national, rule('kept', 2, keep, {}, { kind: 'local-decision' })])).toMatchObject({ outcome: 'escalate', governing: [{ rule: { ruleId: 'national' } }], open: [{ rule: { ruleId: 'kept' } }] });
    expect(settled([national, rule('house', 6, keep)]).outcome).toBe('proceed');
  });
  it('counts only 《通用规范汉字表》 as it was issued as mandatory, and lets every editor rule stand over a recommended table', () => {
    const pin = (key: PreinstalledTableKey, digest = preinstalledDigest(key)) => ({ tableId: preinstalledTableId(key), versionId: key, digest, kind: 'word-forms', name: key, label: '版本', source: '发布机构' }) as const;
    const table = (entry: ReturnType<typeof pin>) => tableRules([entry], [entry.tableId], ['national'], '推荐写法')[0]!;
    const protectors = [rule('kept', 2, keep, {}, { kind: 'local-decision' }), rule('agreement', 2, keep, {}, { kind: 'agreement' }), rule('brief', 3, keep)];
    for (const protector of protectors) {
      expect(settled([table(pin('tgh-2013')), protector]).outcome).toBe('escalate');
      expect(settled([table(pin('gf-1001-2001')), protector])).toMatchObject({ outcome: 'hold', governing: [{ rule: { ruleId: protector.ruleId } }], overridden: [{ by: protector.ruleId, reason: 'lower-layer' }], unowned: [] });
    }
    // Neither a requirement nor the House's: the sentence says only that the Book's own rule holds.
    expect(noteOf(arbitrate([table(pin('gf-1001-2001')), rule('brief', 3, keep)], place))!.reason).toBe('按本书例外保留，这处先不改。');
    expect(table(pin('gf-1001-2001'))).toMatchObject({ layer: 6, kind: 'preference', authority: { issuer: '发布机构' } });
    // An edited version stays discretionary, and the issuer is not named for words that are no longer its own.
    expect(table(pin('gf-1001-2001', 'edited'))).toMatchObject({ layer: 6, kind: 'preference', authority: { force: 'editor', issuer: '本社' } });
    for (const changed of [pin('tgh-2013', 'edited'), pin('tgh-2013-annex-1')]) expect(settled([table(changed), protectors[0]!])).toMatchObject({ outcome: 'hold', unowned: [{ rule: { layer: 1 } }] });
  });
  it('asks before reopening what was agreed with the author', () => {
    const agreement = rule('agreement', 2, keep, {}, { kind: 'agreement' }), task = rule('task', 2, standard, {}, { kind: 'task' });
    expect(settled([agreement, task])).toMatchObject({ outcome: 'ask-reopen', governing: [{ rule: { ruleId: 'agreement' } }] });
    expect(settled([agreement, rule('house', 6, standard)])).toMatchObject({ outcome: 'hold', governing: [{ rule: { ruleId: 'agreement' } }] });
  });
  it('asks before replacing a local decision with an instruction for the same place', () => {
    const kept = rule('kept', 2, keep, { range: place.range }, { kind: 'local-decision' });
    expect(settled([kept, rule('task', 2, standard, { range: place.range }, { kind: 'task' })]).outcome).toBe('ask-replace');
    // A general instruction leaves a settled place alone.
    expect(settled([kept, rule('task', 2, standard, {}, { kind: 'task' })])).toMatchObject({ outcome: 'hold', overridden: [{ by: 'kept', rule: { ruleId: 'task' } }] });
  });
  it('checks a fact and rewrites nothing', () => {
    const fact = rule('fact', 1, { kind: 'require', result: '1949年' }, {}, { kind: 'external-fact', authority: { force: 'mandatory', issuer: '来源核查' } });
    expect(settled([fact, rule('house', 6, standard)])).toMatchObject({ outcome: 'check-fact', governing: [{ rule: { ruleId: 'fact' } }] });
  });
});

describe('what cannot act', () => {
  it('shows free text as advice and never as a hard constraint', () => {
    const text = rule('text', 3, null);
    expect(settled([text, rule('house', 6, standard)])).toMatchObject({ outcome: 'unclear', governing: [{ rule: { ruleId: 'house' } }], advice: [{ reason: 'no-action', rule: { ruleId: 'text' } }] });
    // Optional House wording never stops an item by itself.
    expect(settled([rule('house', 6, null)])).toMatchObject({ outcome: 'proceed', advice: [{ reason: 'no-action' }] });
  });
  it('lists a mandatory claim without an issuer and leaves it out of layer 1', () => {
    const claimed = rule('claimed', 1, standard, {}, { authority: { force: 'mandatory', issuer: null } });
    expect(settled([claimed, rule('kept', 2, keep)])).toMatchObject({ outcome: 'hold', unowned: [{ rule: { ruleId: 'claimed' } }] });
  });
  it('lists what was left out, shown or set aside in one order, whatever order it came in', () => {
    const answer = settled([rule('b', 3, keep, { bookId: 'book-b' }), rule('a', 3, keep, { bookId: 'book-c' }), rule('d', 3, null), rule('c', 4, null), rule('f', 6, standard), rule('e', 6, standard), rule('g', 3, keep)]);
    expect([ids(answer.excluded), ids(answer.advice), ids(answer.overridden)]).toEqual([['a', 'b'], ['d', 'c'], ['e', 'f']]);
  });
  it('proceeds where nothing applies', () => {
    expect(arbitrate([], place)).toEqual({ outcome: 'proceed', governing: [], overridden: [], excluded: [], open: [], advice: [], unowned: [] });
  });
});
