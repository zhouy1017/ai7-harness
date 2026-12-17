import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { canonicalJson } from '../../src/service/analysis/canonical.js';
import { EditorialStore } from '../../src/service/store.js';
import { resolveSourceCheckoutLaunchPolicy } from '../../src/service/launch-policy.js';
import { loadModelFixture, type ResolvedModelFixture } from '../../src/service/provider/model-fixture.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';
import { importSample1Book, pinEditorialWorkspaceProfileRevision2, recordMissingCredentialConnection } from '../support/sample1-baseline.js';

const sequence = vi.hoisted(() => ({ value: 0 }));
vi.mock('node:crypto', async original => ({ ...await original<typeof import('node:crypto')>(),
  randomUUID: () => `00000000-0000-4000-8000-${String(++sequence.value).padStart(12, '0')}` }));

/** A start since #1872 also pins the Book's brief. One that names no plan and confirms nothing records neither. Every other byte of its record stays as it was captured. */
function withoutBrief(table: string, json: string): string {
  if (table !== 'task_launch_snapshots') return json;
  const { bookBrief, ...record } = JSON.parse(json) as Record<string, unknown>;
  expect(Object.keys(record)).not.toEqual(expect.arrayContaining(['confirmedWithoutChapters']));
  expect(bookBrief).toMatchObject({ schema: 'ai7.book-brief-pin/1', version: 0, onlyThisRun: [] });
  return canonicalJson(record);
}

/**
 * The offline answers these bytes were captured beside: the authored review file and the whole it forms with the files it builds on.
 * That one file has been authored again since (#1862), which no launch choice, rule or brief did.
 */
const FIXTURE = 'sample1-review-cross-chapter-authored';
const CAPTURED_FIXTURE = { own: '43f547a554442f4727016c8b84577cb1b58dc107da31ff7003b7d503439fab67', whole: 'f0bfbefd32bbd7d3780552300cb22bee3757f9ea5579917fcea6d35550f77c6e' };
const sha256 = (json: string): string => createHash('sha256').update(json).digest('hex');
/**
 * A plan names its fixture by digest, its envelope names that plan and the approval names the envelope. The named fixture is checked to
 * be exactly the one this launch was given, and then the captured one is put in its place along that chain and nowhere else.
 */
function besideCapturedFixture(db: DatabaseSync, { sha256: whole, lineage }: Pick<ResolvedModelFixture, 'sha256' | 'lineage'>): (json: string) => string {
  const own = lineage.find((part) => part.identity === FIXTURE)!.sha256, named = new Map<string, string>();
  const renamed = (json: string): string => [...named].reduce((text, [now, then]) => text.replaceAll(now, then), json);
  const plans = (component: string) => db.prepare('SELECT canonical_json, sha256 FROM analysis_plan_records WHERE component = ? ORDER BY rowid').all(component) as Array<{ canonical_json: string; sha256: string }>;
  for (const { canonical_json: json, sha256: digest } of plans('provider-resolution-plan')) {
    expect((JSON.parse(json) as { executionRoute: object }).executionRoute).toMatchObject({ kind: 'ai7-local-deterministic', fixtureIdentity: FIXTURE, fixtureSha256: whole, fixtureLineage: lineage });
    expect([json.split(whole).length, json.split(own).length]).toEqual([2, 2]);
    named.set(digest, sha256(json.replace(whole, CAPTURED_FIXTURE.whole).replace(own, CAPTURED_FIXTURE.own)));
  }
  for (const { canonical_json: json, sha256: digest } of plans('plan-envelope')) {
    expect([json.includes(whole), json.includes(own)]).toEqual([false, false]);
    named.set(digest, sha256(renamed(json)));
  }
  return renamed;
}

// Captured on dd09959e7 before #1657 product changes. Only hashes of canonical records leave the disposable store;
// no manuscript payload is captured. Fixed time/UUIDs make the complete authorization, envelopes and snapshot reproducible.
it('keeps the no-options review launch records byte-identical to the S-tasks base (#1657)', async () => {
  sequence.value = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-21T00:00:00.000Z'));
  const roots = await createSeededServiceTestRoots('ai7-review-launch-golden-');
  let store: EditorialStore | undefined;
  try {
    const policy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot);
    const fixture = await loadModelFixture(join(roots.codeRoot, 'tests/fixtures/model'), FIXTURE);
    store = await EditorialStore.open(roots.dataRoot, roots.codeRoot, {
      induceUnprovableReconciliation: false, persistLegacyReviewedDraft: false, induceReimportProofTamper: false,
      induceAbandonObjectRemovalFailure: false, interruptAfterAbandonObjectRemoval: false, baselineAnalysisRoute: {
      fixtureIdentity: fixture.identity, fixtureSha256: fixture.sha256, fixtureLineage: fixture.lineage } });
    const book = await importSample1Book(store, roots.codeRoot, 'sample1');
    await pinEditorialWorkspaceProfileRevision2(store, book.bookId);
    recordMissingCredentialConnection(store, 'sample1');
    store.launchReviewRun({ bookId: book.bookId, clientCommandId: '10000000-0000-4000-8000-000000000001',
      categoryIds: ['typos-and-usage'], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } }, policy);
    const db = new DatabaseSync(join(roots.dataRoot, 'store/ai7.sqlite'), { readOnly: true });
    try {
      const captured = besideCapturedFixture(db, fixture);
      const digests = ['review_run_authorizations', 'analysis_plan_records', 'task_launch_snapshots'].map(table => ({ table,
        digests: db.prepare(`SELECT canonical_json FROM ${table}${table === 'analysis_plan_records' ? " WHERE component = 'plan-envelope'" : ''} ORDER BY rowid`).all().map(row =>
          sha256(captured(withoutBrief(table, String(row.canonical_json))))) }));
      expect(digests).toEqual([
        { table: 'review_run_authorizations', digests: ['4913fd71a102c074e71eb11c4d0f7198bb92e57b0779cad35050345f44503d3a'] },
        { table: 'analysis_plan_records', digests: ['d1fd2c06457050a135e4aebc0fe3661c87fef2b2c04ca7b6ca44dce2b4c366bb',
          'dc3ee2ee0362195cdc05ab2419ad4664e6cc66fa07702fd24df3b38f3c06203a'] },
        { table: 'task_launch_snapshots', digests: ['737ff0d6a1d31046c1a369d2c0d8658c088cc12ea000a4b43ed4a6d884818f5c'] },
      ]);
    } finally { db.close(); }
  } finally { store?.close(); await roots.dispose(); vi.useRealTimers(); }
});

// Also captured with the unchanged dd09959e7 product tree, before restoring the #1657 implementation.
it.each(['now', 'when-online'] as const)('keeps legacy model-free launch options byte-identical: %s (#1657)', async startWhen => {
  sequence.value = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-21T00:00:00.000Z'));
  const roots = await createSeededServiceTestRoots('ai7-local-launch-golden-');
  let store: EditorialStore | undefined;
  try {
    store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    const book = await importSample1Book(store, roots.codeRoot, 'sample1');
    await pinEditorialWorkspaceProfileRevision2(store, book.bookId);
    recordMissingCredentialConnection(store, 'sample1');
    const policy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot);
    store.launchReviewRun({ bookId: book.bookId, clientCommandId: '10000000-0000-4000-8000-000000000001',
      categoryIds: ['local-text-check'], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null },
      executionConfig: { modelId: 'legacy-choice', reasoningEffort: 'off' }, rememberedChoice: true, startWhen,
      localCheck: { punctuation: 'chinese-prose', numerals: 'off', publication: 'unknown', numeralRules: [],
        numeralsConfirmed: false, excludedRanges: [], doubledEllipsisBlockIds: [] } }, policy);
    const db = new DatabaseSync(join(roots.dataRoot, 'store/ai7.sqlite'), { readOnly: true });
    try {
      const digests = ['review_run_authorizations', 'task_launch_snapshots'].map(table => ({ table,
        digests: db.prepare(`SELECT canonical_json FROM ${table} ORDER BY rowid`).all().map(row =>
          sha256(withoutBrief(table, String(row.canonical_json)))) }));
      expect(digests).toEqual([
        { table: 'review_run_authorizations', digests: ['9342f3f8abcedc3cc22e12fa40f523bb33524d4e52cbed67b6efb43be02c7f9f'] },
        { table: 'task_launch_snapshots', digests: [startWhen === 'now'
          ? '6043352590a86e5a8440bd60b0e01811b7d451155129dfd165315215bb52259b'
          : 'f41adcb933404970a68e781ea6a4ae0a042ae6a14dfd119073c6877f59fc52ef'] },
      ]);
    } finally { db.close(); }
  } finally { store?.close(); await roots.dispose(); vi.useRealTimers(); }
});
