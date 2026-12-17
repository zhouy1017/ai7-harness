import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, expect, it } from 'vitest';
import { editorialMemoryOf } from '../../src/service/learning/editorial-memory.js';
import type { PreferenceLineCandidate } from '../../src/service/learning/retrieval.js';

type Pins = { blocks: Array<{ surface: string; block: string | null }>; snapshots: Record<string, unknown>;
  contexts: Array<{ surface: string; bookId: string | null; taskKind: string }>; events: Array<{ reviewRunId: string; unitPreferenceReferences: unknown }>;
  records: Record<string, unknown[]>; attributionLists: unknown[]; timing: { points: unknown[]; order: string }; frozen: unknown[];
  automaticDigest: string; preferenceDigests: string[] };
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Two-stage curation allocates four additional synthetic IDs before publication. The later linked records and
// digests change together. Keep the original fixture for all other fields and pin these exact successor values.
const curationPins: Record<'snapshots' | 'records', Record<string, string>> = {
  "snapshots": {
    "redactedSources": "ac285b05010022a33371daa9b4c746d45f46c061fdabd3fd0bf01d86a4629bb3",
    "curation": "61361f78bc6295687e90511de7b0557c61bc76f7ad9d133c0490aa5eb768a2d2"
  },
  "records": {
    // v37 changes only the two Word source admission digests and their enclosing signal hashes.
    "learning_signals": "7f18bc9348c51bb6981bed70b02f4acd5c3b24dc4a88a344d4e1f0124817f6c3",
    "global_editorial_memory_items": "e5c6599617b862aede804309a5b5833098393691f49dc72e86e31d8b7b20130c",
    "global_editorial_memory_item_versions": "7859e699e0af070a8f06e4ab9502735ea60dec52644983ba7764276d19407c14",
    "learning_supervision_directives": "ff7ac56360c22d33ef52b926a52ad06bfb8b9e6ac965803fa5a1d007cc588935",
    "review_run_preference_pins": "35377fd7b0e3e52b45cb69d0b91a6baa5292961049a4bbfea1ea3daf46fd434b",
    "house_review_preference_versions": "3890432e889cdb390e70c7139a275712110701bbfc1a2af8027a64aa63bb0813"
  }
};
// #1768 S3 (ADR 0109 §3) replaced the 15-line, 1200-grapheme and 64-line limits by the 20 most relevant whole lines. The base
// fixture stays as recorded: each affected value is still compared with it below, and pinned here as its exact successor.
Object.assign(curationPins.snapshots, {
  customCategory: '98579f443ca538103dfa4d9212b820092ead1233217f20bcca530160f2a83335',
  lineLimit: 'f9c9535042d9bd9269c27b9d7c61ea8f869cc31d81a1a8f2a4a8b7d23a65ba16',
  characterCount: digest(2634),
  restored: 'bd83defbafb0e5bc527b78048103f94945df434d9bb3cb693422e277018b2239',
  governanceBound: digest(Array(8).fill('accepted')),
});
// #1863 reserves the eight long Book rules before the optional factual rule. The legacy recovery
// publishes one deactivation, advancing the subsequent IDs. Review pins now carry rule revisions.
Object.assign(curationPins.snapshots, {
  characterLimit: '4390ab9973685121a75e6f679eff1d9dfdaf5845577de8cd9885f786e6619529',
  legacyPreferences: '58adba9acae81967bd396cb75767130a2e0760ec172e6667a0ff2988ea990da8',
});
Object.assign(curationPins.records, {
  learning_supervision_directives: '90e053b2137c61aaedcab99b06a396323f62e6fd35a375dfdeefe8fc875627a0',
  review_run_preference_pins: '0bb08b52521f20d01c80a4985a9b7f52a97809c8daadce3fdc614463bc5ec20a',
  house_review_preference_versions: '066a5067bab7b844185f09a961514ca123f5c58c86f1e65e26e5c83afeecb97c',
});
type Snapshot = { lines: PreferenceLineCandidate[]; block: string };
type Preference = { lines: string[]; ordinal: number; versionId: string; selection: { lineIndexes: number[] };
  editorialMemory?: { categories: string[] } };
type ReviewEvidence = { findings: unknown[]; blocks: Pins['blocks']; held: unknown[] };
type LegacyEvidence = { pins: Preference[][]; lengths: number[]; refusal: string; sent: number; otherRuns: number };
const sorted = (values: readonly unknown[]) => values.map((value) => JSON.stringify(value)).sort();
/** Every line the base carried is still carried, exactly as it was, and its own recorded block still assembles byte for byte. */
function expectCarried(key: string): void {
  const before = expected.snapshots[key] as Snapshot;
  expect(sorted((actual.snapshots[key] as Snapshot).lines)).toEqual(expect.arrayContaining(sorted(before.lines)));
  expect(editorialMemoryOf(before.lines)).toEqual(before);
}
let expected: Pins;
let actual: Pins;
let review: ReviewEvidence;
let legacy: LegacyEvidence;
// These literals were produced by the BASE, not by the facade. A future memory behaviour change must
// deliberately review/update the affected memory literals; unrelated prompts and transport bytes are not pinned.
// The full request/table packet is opt-in one-time PR evidence in .cache, never a permanent expectation.
beforeAll(async () => {
  const { base, ...pins } = JSON.parse(await readFile(resolve('tests/fixtures/database/sample1-memory-base.json'), 'utf8'));
  expect(base).toBe('73a3e75fa16e5ba48d8467c4fbb98a68f62fd90c'); expected = pins;
  const interpreter: { memoryCompatibilityPacketFrom(): Promise<Pins> } = await import(pathToFileURL(resolve('tools/memory-compatibility-packet.mjs')).href);
  actual = await interpreter.memoryCompatibilityPacketFrom();
  review = actual.snapshots.reviewAttribution as ReviewEvidence;
  legacy = actual.snapshots.legacyPreferences as LegacyEvidence;
  actual.snapshots = { ...actual.snapshots, reviewAttribution: review.findings, legacyPreferences: legacy.pins };
}, 180_000);

// A Word admission names the learning switch by the digest of its entry. That entry holds the editor's authorization, whose policy
// version and contract a successor policy changes; nothing else in these rows moves. A successor pins its own current packet, then
// adds the packet it replaces as the first predecessor.
const CURRENT_SIGNALS = '55378d6551442f138337776f57fb01726544a8d2d8709f26d203244c4db3fee3'; // v40
const SIGNAL_PREDECESSORS: ReadonlyArray<{ policy: string; packet: string; admissions: ReadonlyMap<number, string> }> = [
  { policy: 'v39', packet: '5c0e4ea38c985af756422395a97bc3f68a9e0ea375c9fa16831a9a7201b93544', admissions: new Map([
    [5, 'fee6e91120195f93c13685d11b41bfbf190a2d6e6c1d31d6cfa90afe1cb91469'],
    [6, '7f11527af8d9791c4b15539cdfd64f4da89797ae1cd33b208badff4ccb8b3d4e']]) },
  { policy: 'v38', packet: '5f2640a30b984e095e0328d3c3faf8c17c63a856c77c2907da0400fccc9f32ba', admissions: new Map([
    [5, 'e8c9dd3435728bf76e5a269cc3513d8893caf1893b70526dbbb204f72366f134'],
    [6, '45839d31b76ba0d92e21c8cf8e61918d156be9ac171806a96308b654e2bd84b7']]) },
  { policy: 'v37', packet: curationPins.records.learning_signals!, admissions: new Map([
    [5, 'c8139b69fea2b4f8fe1420b9ffe34648bb13a9b66c89ee8e0af497d9d8c2165c'],
    [6, '4864d28f6d3f18d55078c7ee1de9599eee1361262db5c9c80da6d694698069d3']]) },
];
/** The same rows with only the named Word admissions put back, each row proven against its own digest first. */
function withWordAdmissions(signals: unknown[], admissions: ReadonlyMap<number, string>): unknown[] {
  const rows = structuredClone(signals) as Array<{ canonical_json: string; sha256: string }>;
  for (const [index, admissionDigest] of admissions) {
    const row = rows[index]!;
    const signal = JSON.parse(row.canonical_json);
    expect(signal.kind).toBe('word-tracked-edit');
    expect(digest(signal)).toBe(row.sha256);
    signal.source.admissionDigest = admissionDigest;
    row.canonical_json = JSON.stringify(signal);
    row.sha256 = digest(signal);
  }
  return rows;
}
// Pin the current packet byte for byte, then prove that putting back only those references rebuilds every predecessor.
function verifySignals(signals: unknown[]): void {
  expect(digest(signals)).toBe(CURRENT_SIGNALS);
  for (const { policy, packet, admissions } of SIGNAL_PREDECESSORS) expect(digest(withWordAdmissions(signals, admissions)), policy).toBe(packet);
}

function expectPin(section: 'snapshots' | 'records', key: string): void {
  if (section === 'records' && key === 'learning_signals') return verifySignals(actual.records.learning_signals!);
  const next = curationPins[section][key];
  if (next === undefined) expect(actual[section][key]).toEqual(expected[section][key]);
  else expect(digest(actual[section][key]), key).toBe(next);
}

it('pins original rule indexes in stored category events and finding attribution (#1498)', () => {
  expect(actual.events.length).toBeGreaterThan(0);
  // Book-first attribution restores the original order as well as the exact lines and indexes.
  expect(actual.attributionLists).toEqual(expected.attributionLists);
  expect(review.held).toEqual(Array(3).fill({ output: 'annotation', replacement: null, constraintReason: expect.any(String) }));
  // Only the two repeat runs straddle the new client IDs and held annotations.
  const runIds = new Map([
    ['00000000-0000-4000-8000-00000000010b', '00000000-0000-4000-8000-000000000109'],
    ['00000000-0000-4000-8000-0000000001c7', '00000000-0000-4000-8000-0000000001c8'],
  ]);
  expect(actual.events).toEqual(expected.events.map(event => ({ ...event, reviewRunId: runIds.get(event.reviewRunId) ?? event.reviewRunId })));
  expectPin('snapshots', 'reviewAttribution');
});
it('refuses BOOK_EXCEPTION_OVERFLOW before committing a legacy run and recovers at exactly 200 graphemes (#1863)', () => {
  expect(legacy).toMatchObject({ lengths: [100, 100, 100], refusal: 'BOOK_EXCEPTION_OVERFLOW', sent: 0, otherRuns: 0 });
  const base = expected.snapshots.legacyPreferences as Preference[][];
  expect(legacy.pins.map(group => group.map(pin => pin.lines.length))).toEqual([[5, 5], [2, 2]]);
  // Both the category and synthesis still carry every previously pinned byte and original line index.
  // Version 10 is published by withdrawing the third 100-grapheme rule after the refused v9.
  expect(legacy.pins).toEqual(base.map((group, index) => group.map(pin => index === 0
    ? { ...pin, versionId: '00000000-0000-4000-8000-000000000344' }
    : { ...pin, ordinal: 10, versionId: '00000000-0000-4000-8000-00000000036a' })));
  for (const pin of legacy.pins[1]!) {
    expect(pin.selection.lineIndexes).toEqual([6, 7]);
    expect(pin.lines).toEqual([0, 1].map(i => ('长' + i + '：').padEnd(100, '字')));
  }
  expect(actual.records.review_run_preference_pins!.slice(-4)).toEqual(legacy.pins.flat());
});
it('pins whole lines past the recorded 15-line and 1200-grapheme boundaries (#1498, #1768)', () => {
  expect(expected.snapshots.characterCount).toBe(1200);
  expect(actual.snapshots.characterCount).toBeGreaterThan(1200);
  for (const key of ['lineLimit', 'characterLimit', 'restored']) { expectCarried(key); expectPin('snapshots', key); }
  expect(['lineLimit', 'characterLimit'].map((key) => [expected, actual].map((pins) => (pins.snapshots[key] as Snapshot).lines.length))).toEqual([[15, 18], [4, 20]]);
  const { lines } = actual.snapshots.characterLimit as Snapshot;
  expect(lines.slice(0, 8).map(line => line.lineIndex)).toEqual([25, 26, 27, 28, 29, 30, 31, 32]);
  expect(lines[8]!.categoryId).toBe('factual-review');
  // Moving just the optional factual line back to the front must reproduce the exact #1768 packet.
  expect(digest(editorialMemoryOf([lines[8]!, ...lines.slice(0, 8), ...lines.slice(9)]))).toBe('0d39e98318aa183064b36d928a5afa9fa623d5ee4878a83f13f24e721115d6e8');
  for (const key of ['excluded', 'disabled']) expect(actual.snapshots[key]).toEqual(expected.snapshots[key]);
});
it('pins ignored, decision, manual and both Word capture rows plus curation publication (#1498)', () => {
  expectPin('records', 'learning_signals');
  expectPin('records', 'global_editorial_memory_item_versions');
  expectPin('snapshots', 'curation');
  expect(JSON.stringify(actual.snapshots.curation)).toContain('"actor":"AI7"');
});
it('pins Global Agent name redaction and the admissions the recorded library bound refused (#1498, #1768)', () => {
  expectPin('snapshots', 'redactedSources');
  expect(JSON.stringify(actual.snapshots.redactedSources)).not.toContain('合成人名甲');
  expect(expected.snapshots.governanceBound).toContain('GLOBAL_AGENT_MEMORY_LIMIT');
  expect(actual.snapshots.governanceBound).toEqual((expected.snapshots.governanceBound as string[]).map(() => 'accepted'));
});
it('pins custom-category selection and the distinct workspace request context (#1498)', () => {
  expectCarried('customCategory'); expectPin('snapshots', 'customCategory');
  // A review category asks the same seam for its background memories; its house lines stay in its own pin.
  expect(actual.contexts.filter((context) => !context.taskKind.startsWith('editorial-review/'))).toEqual(expected.contexts);
  expect(actual.contexts).toContainEqual(expect.objectContaining({ surface: 'agent-workspace', taskKind: 'agent-workspace' }));
});
it('pins memory blocks carried by every exercised ordinary request family (#1498)', () => {
  const versioned = (entry: Pins['blocks'][number]) => entry.block?.startsWith('『本社审阅与编辑偏好』');
  expect(review.blocks.map(entry => entry.surface)).toEqual(expected.blocks.map(entry => entry.surface));
  const ordinary = expected.blocks.filter((_, index) => !versioned(review.blocks[index]!));
  expect(review.blocks.filter(entry => !versioned(entry))).toEqual(ordinary);
  expect(actual.blocks.filter(entry => entry.block !== null || entry.surface === 'curation')).toEqual(ordinary);
  // Check the new wire format against the original stored selection, independent of the prompt builder.
  const pins = (expected.records.review_run_preference_pins as Preference[]).filter(pin => pin.editorialMemory);
  // The new metadata links to the original eight directives or the ninth line's accepted memory.
  const directives = expected.records.learning_supervision_directives as Array<{ directive_id: string; canonical_json: string }>;
  const accepted = (expected.records.global_editorial_memory_item_versions as Array<{ version_id: string }>)[1]!;
  const revisions = directives.slice(0, 8).map(row => ({ bookId: JSON.parse(row.canonical_json).scope.bookId ?? null, directiveId: row.directive_id }));
  revisions.push({ bookId: null, directiveId: accepted.version_id });
  expect(actual.records.review_run_preference_pins!.slice(0, 7)).toEqual(pins.map(pin => ({ ...pin,
    editorialMemory: { ...pin.editorialMemory, rules: pin.selection.lineIndexes.map(index => revisions[index]) } })));
  const changed = review.blocks.filter(versioned);
  expect(changed).toHaveLength(7);
  expect(digest(changed)).toBe('6439bd74b5761530417b1a370de94be74d1fe92ff4e7660f270ae7ad247696c3');
  expect(changed.map(entry => entry.block!.split('\n').slice(4, -1))).toEqual(pins.map(pin => pin.lines.map((text, i) => {
    const index = pin.selection.lineIndexes[i]!;
    return `- [编辑规则·${index === 5 ? '本书' : '本社'}·${pin.editorialMemory!.categories[i]}] ${text}（v${pin.ordinal} 第${index + 1}条）`;
  })));
  for (const surface of ['analysis', 'clarification', 'review', 'review-synthesis', 'factual-first-synthesis', 'fast-role', 'scoped-edit', 'conflict-regenerate', 'dialogue', 'agent-workspace', 'global-agent', 'curation'])
    expect(actual.blocks.some(entry => entry.surface === surface)).toBe(true);
});
it('pins memory snapshots, separate digest formulas and preference records (#1498)', () => {
  for (const section of ['snapshots', 'records'] as const) {
    expect(Object.keys(actual[section]).sort()).toEqual(Object.keys(expected[section]).sort());
    for (const key of Object.keys(expected[section])) expectPin(section, key);
  }
  expect(actual.automaticDigest).toBe(expected.automaticDigest);
  expect(digest(actual.preferenceDigests)).toBe('bf34a519d843d23b90981daf99227e52ec2d23eb8806eacd6838f47879c15922');
  expect(actual.frozen).toEqual(expected.frozen);
});
// What each surface reads of the memory ledgers for the first time, in order; `*` is a read inside a transaction. How often a
// ledger is read again belongs to its caller: #1928 stopped deriving an unused current memory while it checks a frozen plan.
const READ_ORDER: ReadonlyArray<readonly [surface: string, order: string]> = [
  ['source-review', 'controls preferences preferences* directives* controls* signals* items* insert-directives* insert-preferences* directives signals items'],
  ['source-review-prepare', 'preferences* controls* directives* items* pins* insert-pins* pins'],
  ['source-review', 'pins preferences controls directives items pins* preferences* controls* directives* items* signals* insert-signals* signals versions* insert-items* insert-versions* versions insert-preferences*'],
  ['analysis-prepare', 'controls* preferences* items* versions* signals* directives*'],
  ['review-prepare', 'controls* preferences* items* versions* signals* directives* pins* insert-pins* controls preferences items versions signals directives pins'],
  ['review', 'pins preferences items versions signals controls directives pins* preferences* items* versions* signals* controls* directives*'],
  ['factual-first-prepare', 'controls* preferences* items* versions* signals* directives* pins* insert-pins* controls preferences items versions signals directives pins'],
  ['factual-first', 'pins preferences items versions signals controls directives pins* preferences* items* versions* signals* controls* directives*'],
  ['fast-role', 'controls preferences items versions signals directives'],
  ['scoped-edit', 'controls preferences items versions signals directives'],
  ['conflict-regenerate', 'controls* signals* insert-signals* controls preferences items versions signals directives'],
  ['dialogue', 'preferences* items* versions* signals* directives* controls* insert-directives* insert-preferences* preferences items versions signals directives controls'],
  ['agent-workspace', 'controls preferences items versions signals directives'],
  ['global-agent', 'preferences items versions signals directives controls preferences* items* versions* signals* directives* controls* insert-directives* insert-preferences* insert-controls* insert-versions*'],
  ['manual-write', 'controls* signals* insert-signals*'],
  ['word-write', 'controls controls* signals* insert-signals* signals'],
  ['existing-word-write', 'controls controls* signals* insert-signals* signals'],
  ['curation-accept', 'controls directives signals items versions versions* signals* controls* insert-versions* preferences* items* directives* insert-preferences* insert-directives* preferences'],
  ['redaction', 'preferences* items* versions* signals* controls* directives* insert-directives* insert-preferences* preferences items versions signals controls directives'],
  ['legacy-preference-plan', 'preferences* directives* controls* signals* items* versions* insert-directives* insert-preferences* preferences directives controls signals items versions pins pins* insert-pins*'],
  ['legacy-exception-recovery', 'preferences directives controls signals items versions preferences* directives* controls* signals* items* versions* insert-directives* insert-preferences*'],
  ['legacy-preference-plan', 'preferences controls directives items preferences* pins* insert-pins* pins'],
  ['governance-bound', 'controls directives signals items versions controls* insert-controls* directives* items* versions* signals* preferences* insert-preferences* preferences insert-directives*'],
  ['transaction-placement', 'preferences* items* versions* signals* controls* directives*'],
  ['packet-readback', 'signals controls items versions preferences directives pins'],
];
const LEDGERS: Readonly<Record<string, string>> = { editorial_learning_controls: 'controls', house_review_preference_versions: 'preferences',
  global_editorial_memory_items: 'items', global_editorial_memory_item_versions: 'versions', learning_signals: 'signals',
  learning_supervision_directives: 'directives', review_run_preference_pins: 'pins' };
type Point = { surface: string; operation: string; table: string; inTransaction: boolean };
function readOrder(points: readonly string[]): Array<[string, string]> {
  const surfaces: Array<[string, string[]]> = [];
  for (const point of points) {
    const { surface, operation, table, inTransaction } = JSON.parse(point) as Point;
    if (surfaces.at(-1)?.[0] !== surface) surfaces.push([surface, []]);
    const word = (operation === 'SELECT' ? '' : operation.toLowerCase() + '-') + LEDGERS[table]! + (inTransaction ? '*' : '');
    const order = surfaces.at(-1)![1];
    if (!order.includes(word)) order.push(word);
  }
  return surfaces.map(([surface, order]) => [surface, order.join(' ')]);
}

it('pins distinct memory read order and transaction placement (#1498)', () => {
  expect(actual.timing.points).toContainEqual(expect.objectContaining({ surface: 'transaction-placement', inTransaction: true }));
  // The open reads each memory ledger once since the baseline fold (#1634): the base's chain read two of them twice during
  // the creating open, so the open's reads are exactly the base's last six, in order. Curation now checks both recipients before reserving its two turns.
  const split = (timing: Pins['timing']) => {
    const points = timing.order.split(',').map((index) => JSON.stringify(timing.points[parseInt(index, 36)]));
    const opened = points.findIndex((point) => (JSON.parse(point) as { surface: string }).surface !== 'open');
    const curation = points.filter(point => JSON.parse(point).surface === 'curation');
    return { open: points.slice(0, opened), curation, after: points.slice(opened).filter(point => JSON.parse(point).surface !== 'curation') };
  };
  const [head, base] = [split(actual.timing), split(expected.timing)];
  expect(base.open).toHaveLength(8);
  expect(head.open).toEqual(base.open.slice(2));
  // Keep the original write order and check the two writes of the newly required recovery separately.
  const writes = (points: string[]) => points.filter((point) => {
    const { operation, surface } = JSON.parse(point) as { operation: string; surface: string };
    return operation !== 'SELECT' && surface !== 'governance-bound';
  });
  const recovery = (point: string) => JSON.parse(point).surface === 'legacy-exception-recovery';
  expect(writes(head.after).filter(recovery).map(point => JSON.parse(point))).toEqual(
    ['learning_supervision_directives', 'house_review_preference_versions'].map(table =>
      ({ surface: 'legacy-exception-recovery', operation: 'INSERT', table, inTransaction: true })));
  expect(writes(head.after).filter(point => !recovery(point))).toEqual(writes(base.after));
  // #1863 rechecks decisions before use and reads the legacy publication again on recovery.
  expect(readOrder(head.after)).toEqual(READ_ORDER);
  // Reading a ledger again changes nothing here. Two ledgers read the other way round, or a read that leaves its transaction, does.
  const altered = (surface: string, change: (point: Point) => Point) => readOrder(head.after.map((point) => {
    const read = JSON.parse(point) as Point;
    return read.surface === surface ? JSON.stringify(change(read)) : point;
  }));
  expect(readOrder(head.after.flatMap((point) => [point, point]))).toEqual(READ_ORDER);
  const other: Record<string, string> = { editorial_learning_controls: 'house_review_preference_versions', house_review_preference_versions: 'editorial_learning_controls' };
  for (const surface of ['analysis-prepare', 'review-prepare', 'fast-role', 'dialogue']) {
    expect(altered(surface, (read) => ({ ...read, table: other[read.table] ?? read.table })), surface).not.toEqual(READ_ORDER);
  }
  expect(altered('transaction-placement', (read) => ({ ...read, inTransaction: false }))).not.toEqual(READ_ORDER);
  // Excluding a material reads the controls once as before, now after its signal: the read belongs to the events it suspends.
  expect(digest(head.curation)).toBe('5194b69b5f2aa3c3c4d27baf862438f994ef488a7b31d0cf1db62c4c3397bb32');
});
