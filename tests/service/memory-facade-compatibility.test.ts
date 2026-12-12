import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, expect, it } from 'vitest';
import { editorialMemoryOf } from '../../src/service/learning/editorial-memory.js';
import type { PreferenceLineCandidate } from '../../src/service/learning/retrieval.js';

type Pins = { blocks: Array<{ surface: string; block: string | null }>; snapshots: Record<string, unknown>;
  contexts: Array<{ surface: string; bookId: string | null; taskKind: string }>; events: Array<{ unitPreferenceReferences: unknown }>;
  records: Record<string, unknown[]>; attributionLists: unknown[]; timing: { points: unknown[]; order: string }; frozen: unknown[];
  automaticDigest: string; preferenceDigests: string[] };
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Two-stage curation allocates four additional synthetic IDs before publication. The later linked records and
// digests change together. Keep the original fixture for all other fields and pin these exact successor values.
const curationPins: Record<'snapshots' | 'records', Record<string, string>> = {
  "snapshots": {
    "redactedSources": "ac285b05010022a33371daa9b4c746d45f46c061fdabd3fd0bf01d86a4629bb3",
    "legacyPreferences": "32d988600c111b417f0b79f8ab1f7afb4a52f1a15540b8175d6a26c1c2944ca1",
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
  characterLimit: '0d39e98318aa183064b36d928a5afa9fa623d5ee4878a83f13f24e721115d6e8',
  characterCount: digest(2634),
  restored: 'bd83defbafb0e5bc527b78048103f94945df434d9bb3cb693422e277018b2239',
  reviewAttribution: '7ec128faeb20c3ed0e7aca758d61b7ffa592f1769d6f356d72fcf0ea8031bb2d',
  governanceBound: digest(Array(8).fill('accepted')),
});
Object.assign(curationPins.records, {
  learning_supervision_directives: '2aade6016c20b214d969c87675d0cbd7a4dfe5f2c849b13aab3a84f0b0eec1be',
  review_run_preference_pins: '22be396e8622e54fdf74834c757e36a0c55bdeb324c2ce93f240047fe452fd55',
  house_review_preference_versions: '5bea1f894c9a385494bf4aeda8f73fb060d6177a859468538238b0fb953668a7',
});
type Snapshot = { lines: PreferenceLineCandidate[]; block: string };
const sorted = (values: readonly unknown[]) => values.map((value) => JSON.stringify(value)).sort();
/** Every line the base carried is still carried, exactly as it was, and its own recorded block still assembles byte for byte. */
function expectCarried(key: string): void {
  const before = expected.snapshots[key] as Snapshot;
  expect(sorted((actual.snapshots[key] as Snapshot).lines)).toEqual(expect.arrayContaining(sorted(before.lines)));
  expect(editorialMemoryOf(before.lines)).toEqual(before);
}
let expected: Pins;
let actual: Pins;
// These literals were produced by the BASE, not by the facade. A future memory behaviour change must
// deliberately review/update the affected memory literals; unrelated prompts and transport bytes are not pinned.
// The full request/table packet is opt-in one-time PR evidence in .cache, never a permanent expectation.
beforeAll(async () => {
  const { base, ...pins } = JSON.parse(await readFile(resolve('tests/fixtures/database/sample1-memory-base.json'), 'utf8'));
  expect(base).toBe('73a3e75fa16e5ba48d8467c4fbb98a68f62fd90c'); expected = pins;
  const interpreter: { memoryCompatibilityPacketFrom(): Promise<Pins> } = await import(pathToFileURL(resolve('tools/memory-compatibility-packet.mjs')).href);
  actual = await interpreter.memoryCompatibilityPacketFrom();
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
  // The same lines keep their indexes and version; only their order follows the task's own dimension now.
  expect(actual.attributionLists.map((list) => sorted(list as unknown[]))).toEqual(expected.attributionLists.map((list) => sorted(list as unknown[])));
  expect(digest(actual.attributionLists)).toBe('81be6ea4383064b6b88814700fd577982e6b21c62a8ce2134a17bb08b42e9787');
  expect(actual.events).toEqual(expected.events);
  expectPin('snapshots', 'reviewAttribution');
});
it('pins whole lines past the recorded 15-line and 1200-grapheme boundaries (#1498, #1768)', () => {
  expect(expected.snapshots.characterCount).toBe(1200);
  expect(actual.snapshots.characterCount).toBeGreaterThan(1200);
  for (const key of ['lineLimit', 'characterLimit', 'restored']) { expectCarried(key); expectPin('snapshots', key); }
  expect(['lineLimit', 'characterLimit'].map((key) => [expected, actual].map((pins) => (pins.snapshots[key] as Snapshot).lines.length))).toEqual([[15, 18], [4, 20]]);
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
  const lines = ({ surface, block }: Pins['blocks'][number]) => [surface, block?.split('\n').sort() ?? null];
  expect(actual.blocks.map(lines)).toEqual(expected.blocks.map(lines));
  expect(digest(actual.blocks)).toBe('c76cc705d3af2bfff438c07e9e5cd39a6cfbe08b43a92dcd4c845cba10297209');
  for (const surface of ['analysis', 'clarification', 'review', 'review-synthesis', 'factual-first-synthesis', 'fast-role', 'scoped-edit', 'conflict-regenerate', 'dialogue', 'agent-workspace', 'global-agent', 'curation'])
    expect(actual.blocks.some(entry => entry.surface === surface)).toBe(true);
});
it('pins memory snapshots, separate digest formulas and preference records (#1498)', () => {
  for (const section of ['snapshots', 'records'] as const) {
    expect(Object.keys(actual[section]).sort()).toEqual(Object.keys(expected[section]).sort());
    for (const key of Object.keys(expected[section])) expectPin(section, key);
  }
  expect(actual.automaticDigest).toBe(expected.automaticDigest);
  expect(digest(actual.preferenceDigests)).toBe('fd690a477d1686425d99b4f8d2d418baadef996a23293a2e7567d4840a0ea901');
  expect(actual.frozen).toEqual(expected.frozen);
});
it('pins distinct memory read order and transaction placement (#1498)', () => {
  // Consecutive repeats are cache details; transitions and actual execution flags are memory timing.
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
  // Every memory write stands in its recorded place; only the admissions the former bound refused add any.
  const writes = (points: string[]) => points.filter((point) => {
    const { operation, surface } = JSON.parse(point) as { operation: string; surface: string };
    return operation !== 'SELECT' && surface !== 'governance-bound';
  });
  expect(writes(head.after)).toEqual(writes(base.after));
  // The reads changed with their reasons (#1768): S1's intake and S3's background memories read the learning switch first, and no
  // publication reads every directive and accepted title for a library bound any more.
  expect(digest(head.after)).toBe('635f8ca0ab26b8e8f7d839b95d4516006caaf3f290cd7d90696462bfad0e7760');
  // Excluding a material reads the controls once as before, now after its signal: the read belongs to the events it suspends.
  expect(digest(head.curation)).toBe('5194b69b5f2aa3c3c4d27baf862438f994ef488a7b31d0cf1db62c4c3397bb32');
});
