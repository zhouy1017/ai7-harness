import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBaselineSchema } from '../../src/service/baseline-schema.js';
import type { EditorialLearningStoreHost } from '../../src/service/house-review-preference.js';
import { recordBackgroundMemoryVersion } from '../../src/service/learning/background-memory.js';
import { changeMemory, inspectMemory, memoryHistory } from '../../src/service/learning/governance.js';
import { EditorialLearningLedger } from '../../src/service/learning/ledger.js';
import { recordLearningMaterialEvent, reevaluateLearningEvents, withdrawLearningDecision } from '../../src/service/learning/material-events.js';
import { recordSupervisionMaterial } from '../../src/service/learning/material-sources.js';
import { transact } from '../../src/service/manuscript/bounded-kernel.js';
import { MAX_FRAME_BYTES, type LearningSupervisionDirective } from '../../src/shared/protocol.js';
import { LEARNING_MEMORY_REFUSALS, type BackgroundLearningMemoryVersion, type LearningMemoryEvidence } from '../../src/shared/protocol/learning.js';

// What a learned rule rests on, and what a change to one is refused for (#1768 S4b, ADR 0109 §2), over synthetic records alone.

const at = (minute: number): string => new Date(Date.parse('2026-12-12T00:00:00.000Z') + minute * 60_000).toISOString();
const digest = 'a'.repeat(64);
let db: DatabaseSync;
let books: [string, string];
let directives: LearningSupervisionDirective[];
let names: () => string[];
let host: EditorialLearningStoreHost;

beforeEach(() => {
  // Passes are other owners' rows, which these records only name.
  db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  createBaselineSchema(db);
  db.exec('PRAGMA foreign_keys = OFF');
  books = [randomUUID(), randomUUID()];
  books.forEach((id, index) => db.prepare('INSERT INTO books (book_id, stable_identity, title, created_at) VALUES (?, ?, ?, ?)').run(id, id, `合成图书${index + 1}`, at(0)));
  directives = [];
  names = () => ['王小合成'];
  const ledger = new EditorialLearningLedger(db);
  host = { authority: db, transaction: transact, learningCall: (run: () => unknown) => run(), replacementFrozen: () => false,
    baselineAnalysis: { launch: { operationalScope: 'ordinary-production' } },
    learningSupervisionHost: { learningCandidates: () => [{ materialKey: 'proposal-decision:listed' }][Symbol.iterator]() },
    memoryFacade: () => ({ learningControls: () => ledger.controls(), directives: () => directives, names: () => names(), manualEditStanding: () => 'book' }) } as unknown as EditorialLearningStoreHost;
});
afterEach(() => db.close());

/** One card or suggestion the editor decided; `decision` is shared where one decision answered several cards. */
function decided(id: string, over: { decision?: string; kind?: 'accepted' | 'rejected'; bookId?: string; minute?: number; card?: boolean; weight?: LearningMemoryEvidence['weight'] } = {}): LearningMemoryEvidence {
  const { decision = id, kind = 'accepted', bookId = books[0], minute = 1, card = false, weight = 'supporting' } = over;
  const result = transact(db, () => recordLearningMaterialEvent(db, { bookId, businessTaskId: 'task', editorialDimension: 'typos-and-usage', operationalScope: 'ordinary-production',
    identity: card ? { kind: 'review-finding', reviewRunId: 'run', findingId: id } : { kind: 'proposal-decision', proposalItemId: id }, recordedAt: at(minute),
    materials: [{ materialKey: `proposal-decision:${decision}`, materialDigest: digest }], originals: [{ kind: 'finding', id, sha256: digest }],
    finalDecision: { kind, decision: { kind: 'proposal-decision', id: decision, sha256: digest },
      reason: kind === 'rejected' ? { kind: 'decision-feedback', id: decision, sha256: digest } : null }, explicitIntent: null }));
  if (result.state !== 'recorded') throw new Error(result.state);
  return { eventKey: result.event.eventKey, version: result.version.version, weight };
}
function directed(text = '以后使用统一标点。'): LearningMemoryEvidence {
  const directive: LearningSupervisionDirective = { schema: 'ai7.learning-supervision-directive/1', actor: 'editor', operation: 'supervise', effect: 'guide',
    scope: { kind: 'book', bookId: books[0] }, categoryId: 'typos-and-usage', targets: [], text, directiveId: randomUUID(), ordinal: directives.length + 1, supersedes: null,
    operationalScope: 'ordinary-production', recordedAt: at(2) };
  directives.push(directive);
  transact(db, () => recordSupervisionMaterial(db, directive));
  return { eventKey: String(db.prepare('SELECT event_key FROM learning_material_events ORDER BY rowid DESC LIMIT 1').get()!.event_key), version: 1, weight: 'supporting' };
}
function remember(evidence: LearningMemoryEvidence[], over: Partial<BackgroundLearningMemoryVersion> = {}): BackgroundLearningMemoryVersion {
  const version: BackgroundLearningMemoryVersion = { schema: 'ai7.global-editorial-memory/3', itemId: randomUUID(), versionId: randomUUID(), ordinal: 1, previousVersionId: null,
    operationalScope: 'ordinary-production', rule: '规范标点', conditions: [], exceptions: [], editorialDimension: 'typos-and-usage', scope: { kind: 'book', bookId: books[0] },
    origin: 'automatic', state: 'active', basis: { kind: 'behaviour', independentEvents: 3, eligibleBooks: 1 },
    evidence: [...evidence].sort((a, b) => a.eventKey < b.eventKey ? -1 : 1), synthesisRunId: 'pass', recordedAt: at(5), ...over };
  transact(db, () => recordBackgroundMemoryVersion(db, version));
  return version;
}
const list = (bookId: string | null = null) => inspectMemory(host, { bookId });
const history = (itemId: string, over: { beforeOrdinal?: number; sourceOffset?: number } = {}) => memoryHistory(host, { itemId, ...over });
const exclude = (bookId: string, excluded: boolean) => transact(db, () => {
  const ledger = new EditorialLearningLedger(db);
  ledger.change({ kind: 'book', bookId, excluded, expectedEntries: ledger.controls().entries });
  reevaluateLearningEvents(db, bookId, null, at(30));
});
const versions = () => Number(db.prepare('SELECT count(*) total FROM background_memory_versions').get()!.total);

describe('what a version rests on', () => {
  it('tells a decision shared by two cards from a second one, and the opposing source first', () => {
    const memory = remember([decided('card-1', { decision: 'shared', card: true, minute: 1 }), decided('card-2', { decision: 'shared', card: true, minute: 2 }),
      decided('listed', { minute: 3 }), decided('against', { kind: 'rejected', weight: 'opposing', minute: 4 })]);
    const { items, provenance } = list();
    expect(items).toEqual([memory]);
    expect(provenance).toMatchObject([{ itemId: memory.itemId, versionId: memory.versionId, observations: 4, counted: 4,
      independent: { supporting: 2, opposing: 1, books: 1 }, nextSourceOffset: null }]);
    const { sources } = provenance[0]!;
    expect(sources[0]).toEqual({ origin: 'decision', weight: 'opposing', standing: 'counted', independentGroup: expect.any(Number), eligibility: 'book', recordedAt: at(4),
      book: { bookId: books[0], title: '合成图书1' }, decision: 'rejected', explicit: null, entrance: null });
    expect(sources[1]).toMatchObject({ origin: 'decision', entrance: { kind: 'material', materialKey: 'proposal-decision:listed' } });
    const [second, first] = sources.slice(2);
    expect([second, first]).toMatchObject([{ origin: 'feedback', recordedAt: at(2) }, { origin: 'feedback', recordedAt: at(1) }]);
    expect(second).toHaveProperty('independentGroup', (first as { independentGroup: number }).independentGroup);
    // Facts only: no digest of an original, no event key and no identifier of a card leaves beside the version.
    expect(JSON.stringify(provenance)).not.toMatch(/[a-f0-9]{64}|card-|finding/u);
  });

  it('names a Book only to a reader of every Book or of that Book', () => {
    const memory = remember([directed()], { basis: { kind: 'behaviour', independentEvents: 1, eligibleBooks: 1 } });
    expect(list(books[0]).provenance[0]!.sources).toMatchObject([{ origin: 'supervision', explicit: 'supervision', book: { bookId: books[0] }, entrance: null }]);
    expect(list(books[1])).toEqual({ items: [], nextCursor: null, provenance: [] });
    // A source of the other Book supports nothing here, and nothing about that Book is said.
    const stray = remember([decided('other', { bookId: books[1] })], { origin: 'editor', basis: { kind: 'editor-action', actionId: 'action' } });
    expect(history(stray.itemId).provenance[0]!.sources).toEqual([{ origin: 'decision', weight: 'supporting', standing: 'unavailable', reason: 'unproven' }]);
    expect(history(memory.itemId).versions).toEqual([memory]);
  });

  it('says why a source stopped counting and where to find it, as it stands today, and writes nothing to say it', () => {
    const refs = ['kept', 'changed', 'taken-back', 'excluded'].map((id, minute) => decided(id, { minute }));
    const memory = remember(refs, { origin: 'editor', basis: { kind: 'editor-action', actionId: 'action' } });
    decided('changed', { decision: 'later', kind: 'rejected' });
    transact(db, () => withdrawLearningDecision(db, { kind: 'proposal-decision', proposalItemId: 'taken-back' }, { kind: 'proposal-decision', id: 'undo', sha256: digest }, at(9)));
    const before = versions();
    const reasons = () => history(memory.itemId).provenance[0]!.sources.map((source) => source.standing === 'counted' ? 'counted' : source.reason);
    expect(reasons()).toEqual(['counted', 'withdrawn', 'superseded', 'counted']);
    expect(history(memory.itemId).provenance[0]).toMatchObject({ observations: 4, counted: 2, independent: { supporting: 2 } });
    exclude(books[0], true);
    expect(reasons()).toEqual(['excluded', 'excluded', 'excluded', 'excluded']);
    expect(history(memory.itemId).provenance[0]!.sources[0]).toEqual({ origin: 'decision', weight: 'supporting', standing: 'unavailable', reason: 'excluded', recordedAt: expect.any(String), book: { bookId: books[0], title: expect.any(String) } });
    expect(list().items).toEqual([memory]);
    const ledger = new EditorialLearningLedger(db);
    ledger.change({ kind: 'switch', enabled: false, expectedEntries: ledger.controls().entries });
    expect(reasons()).toEqual(Array(4).fill('learning-off'));
    expect(versions()).toBe(before);
  });

  it('does not count an acceptance this same rule led to', () => {
    const memory = remember([decided('prompted'), decided('own', { minute: 2 })], { origin: 'editor', basis: { kind: 'editor-action', actionId: 'action' } });
    db.prepare("INSERT INTO analysis_plan_records VALUES ('task', 1, 'plan-envelope', ?, ?, ?)").run(JSON.stringify({ editorialMemory: { lines: [{ versionId: memory.versionId }] } }), digest, at(0));
    expect(history(memory.itemId).provenance[0]).toMatchObject({ observations: 2, counted: 0, sources: Array(2).fill({ standing: 'unavailable', reason: 'memory-prompted' }) });
  });

  it('keeps an earlier version as it was once an exclusion stops the rule', () => {
    const memory = remember([decided('one'), decided('two'), decided('three')]);
    exclude(books[0], true);
    expect(list()).toMatchObject({ items: [{ ordinal: 2, state: 'inactive', basis: { kind: 'withdrawal' } }], provenance: [{ observations: 0, counted: 0, sources: [] }] });
    const read = history(memory.itemId);
    expect(read.versions.map(({ ordinal }) => ordinal)).toEqual([2, 1]);
    expect(read.versions[1]).toEqual(memory);
    expect(read.provenance.map(({ versionId }) => versionId)).toEqual(read.versions.map(({ versionId }) => versionId));
    expect(read.provenance[1]).toMatchObject({ observations: 3, counted: 0, independent: { supporting: 0, opposing: 0, books: 0 } });
  });
});

describe('bounded pages', () => {
  it('pages one version’s sources by offset without moving to another version', () => {
    const memory = remember(Array.from({ length: 70 }, (_, index) => decided(`item-${index}`, { minute: index })));
    remember(memory.evidence.slice(0, 1), { itemId: memory.itemId, ordinal: 2, previousVersionId: memory.versionId });
    expect(history(memory.itemId).provenance.map(({ sources, nextSourceOffset }) => [sources.length, nextSourceOffset])).toEqual([[1, null], [8, 8]]);
    const first = history(memory.itemId, { beforeOrdinal: 2, sourceOffset: 8 }), second = history(memory.itemId, { beforeOrdinal: 2, sourceOffset: 58 });
    expect([first, second].map(({ versions: [only, ...rest], provenance }) => [only!.ordinal, rest.length, provenance[0]!.sources.length, provenance[0]!.nextSourceOffset]))
      .toEqual([[1, 0, 50, 58], [1, 0, 12, null]]);
    expect(history(memory.itemId, { beforeOrdinal: 2, sourceOffset: 70 }).provenance[0]).toMatchObject({ observations: 70, sources: [] });
  });

  it('answers whole versions within one frame and continues at the first one left out', () => {
    // Uncut rules: 20,000 characters each, so fifty of them would pass the frame several times over.
    const rule = '合成规则'.repeat(5_000);
    const known = Array.from({ length: 12 }, () => remember([directed()], { rule, origin: 'editor', basis: { kind: 'editor-action', actionId: 'action' } })).map(({ itemId }) => itemId).sort();
    const seen: string[] = [];
    for (let after: string | undefined; ;) {
      const page = inspectMemory(host, { bookId: null, ...(after === undefined ? {} : { after }) });
      expect(page.items.length).toBeGreaterThan(0);
      expect(page.provenance).toHaveLength(page.items.length);
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(MAX_FRAME_BYTES);
      seen.push(...page.items.map(({ itemId }) => itemId));
      if (page.nextCursor === null) break;
      after = page.nextCursor;
    }
    expect(seen).toEqual(known);
    const itemId = known[0]!;
    let previous = history(itemId).versions[0]!;
    for (let ordinal = 2; ordinal <= 10; ordinal++) previous = remember(previous.evidence as LearningMemoryEvidence[], { ...previous, ordinal, versionId: randomUUID(), previousVersionId: previous.versionId });
    const read: number[] = [];
    for (let beforeOrdinal: number | null = 11; beforeOrdinal !== null;) {
      const page = history(itemId, { beforeOrdinal });
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(MAX_FRAME_BYTES);
      read.push(...page.versions.map(({ ordinal }) => ordinal));
      beforeOrdinal = page.nextBeforeOrdinal;
    }
    expect(read).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  });
});

describe('a refused change', () => {
  type Change = Parameters<typeof changeMemory>[1];
  const refused = (input: unknown, code: string): void => {
    const before = versions();
    expect(() => changeMemory(host, input as Change)).toThrowError(expect.objectContaining({ code, ...(code in LEARNING_MEMORY_REFUSALS
      ? { message: LEARNING_MEMORY_REFUSALS[code as keyof typeof LEARNING_MEMORY_REFUSALS] } : {}) }));
    expect(versions()).toBe(before);
  };
  const edit = { action: 'edit', rule: '统一使用全角标点', conditions: [], exceptions: [] } as const;
  const pin = ({ itemId, versionId }: BackgroundLearningMemoryVersion) => ({ itemId, expectedVersionId: versionId });

  it('names a moved version, an unknown rule and an action its state does not take', () => {
    const memory = remember([directed()]);
    const inactive = changeMemory(host, { ...pin(memory), action: 'deactivate' });
    refused({ ...pin(memory), action: 'freeze' }, 'LEARNING_MEMORY_MOVED');
    refused({ itemId: randomUUID(), expectedVersionId: memory.versionId, action: 'freeze' }, 'LEARNING_MEMORY_NOT_FOUND');
    const retired = changeMemory(host, { ...pin(inactive), action: 'retire' });
    refused({ ...pin(retired), ...edit }, 'LEARNING_MEMORY_ACTION_UNAVAILABLE');
    const restored = changeMemory(host, { ...pin(retired), action: 'restore' });
    expect(restored).toMatchObject({ state: 'active', origin: 'editor', ordinal: 4 });
    refused({ ...pin(restored), action: 'restore' }, 'LEARNING_MEMORY_ACTION_UNAVAILABLE');
    host = { ...host, replacementFrozen: () => true };
    refused({ ...pin(restored), action: 'freeze' }, 'DATABASE_REPLACEMENT_WAITING');
  });

  it('tells wording it will not carry from evidence it cannot prove', () => {
    const memory = remember([directed('以后蓝鲸穿过纸风车河谷要统一。')]);
    for (const rule of ['', '见 https://example.invalid', '编号 123456', '保留蓝鲸穿过纸风车河谷的写法', '按王小合成的习惯']) {
      refused({ ...pin(memory), ...edit, rule }, 'LEARNING_MEMORY_CONTENT_UNFIT');
    }
    const edited = changeMemory(host, { ...pin(memory), ...edit });
    expect(edited).toMatchObject({ rule: edit.rule, state: 'active', origin: 'editor', evidence: memory.evidence });
    exclude(books[0], true);
    refused({ ...pin(edited), ...edit, rule: '统一标点' }, 'LEARNING_MEMORY_EVIDENCE_UNAVAILABLE');
    // Stopping a rule needs no evidence.
    const stopped = changeMemory(host, { ...pin(edited), action: 'deactivate' });
    refused({ ...pin(stopped), action: 'restore' }, 'LEARNING_MEMORY_EVIDENCE_UNAVAILABLE');
    exclude(books[0], false);
    refused({ ...pin(stopped), action: 'restore' }, 'LEARNING_MEMORY_EVIDENCE_UNAVAILABLE');
  });

  it('refuses a malformed request before reading anything, and an action outside the closed set', () => {
    const memory = remember([directed()]);
    for (const input of [{ ...pin(memory), action: 'explode' }, { ...pin(memory), action: ['freeze'] }, { ...pin(memory) }, { ...pin(memory), itemId: 'item', action: 'freeze' },
      { ...pin(memory), action: 'edit', rule: '标点' }, { ...pin(memory), ...edit, conditions: [1] }]) refused(input, 'LEARNING_INPUT_INVALID');
    const invalid = expect.objectContaining({ code: 'LEARNING_INPUT_INVALID' });
    for (const input of [{}, { bookId: 'book' }, { bookId: null, state: 'gone' }, { bookId: null, after: 7 }]) expect(() => inspectMemory(host, input as never)).toThrowError(invalid);
    for (const input of [{}, { itemId: memory.itemId, beforeOrdinal: 0 }, { itemId: memory.itemId, beforeOrdinal: '2' }, { itemId: memory.itemId, sourceOffset: -1 }]) {
      expect(() => memoryHistory(host, input as never)).toThrowError(invalid);
    }
  });

  it('passes a failure that is no refusal through as it is', () => {
    const memory = remember([directed()]);
    names = () => { throw new TypeError('synthetic names failure'); };
    expect(() => changeMemory(host, { ...pin(memory), ...edit })).toThrowError(new TypeError('synthetic names failure'));
    names = () => [];
    const read = host.memoryFacade;
    host = { ...host, memoryFacade: () => ({ ...read(), directives: () => { throw new RangeError('synthetic ledger failure'); } }) as never };
    expect(() => changeMemory(host, { ...pin(memory), ...edit })).toThrowError(new RangeError('synthetic ledger failure'));
    expect(versions()).toBe(1);
  });
});
