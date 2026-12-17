import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BaselineAnalysisExecutionOwner, ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { resolveSourceCheckoutLaunchPolicy } from '../../src/service/launch-policy.js';
import { loadModelFixture, reviewFixtureContractVersion } from '../../src/service/provider/model-fixture.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { skillJourney } from '../../src/service/skill-github/journey.js';
import { JOURNEY_CLAUSES, JOURNEY_INTENT, JOURNEY_MARKERS } from '../../src/service/skill-library/journey.js';
import { EditorialStore } from '../../src/service/store.js';
import type { SkillLibraryRendererApi } from '../../src/shared/protocol/skill-library.js';
import { recordMissingCredentialConnection } from '../support/sample1-baseline.js';
import { sample1Seed } from '../support/sample1-seed.js';
import { serveSkillLibrary } from '../support/skill-library-bridge.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

/**
 * Issue #1772 (K8b): what J-13's `j13-skill-install` preset does to one review of exact sample1, below the window. The real library,
 * selection, pins, harness, Egress Gate and review ledger run; the public source, the author and the model are the preset's own. What
 * differs between the Runs is authored: it shows that the version received can change what is displayed, not that a review got better.
 */
const FIXTURES = resolve(fileURLToPath(new URL('../fixtures/model/', import.meta.url)));
const STYLE = 'style-and-format';
const UNITS = 8;
const WHOLE = { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } as const;
const seeded = sample1Seed({ title: 'sample1 技能工序' });
let roots: ServiceTestRoots;
let governor: ModelRequestGovernor;
beforeEach(async () => { roots = await createSeededServiceTestRoots('ai7-skill-journey-'); governor = new ModelRequestGovernor(); });
afterEach(async () => { governor.close(); await governor.whenIdle(); await roots.dispose(); });

interface Unit { readonly unitOrdinal: number; readonly payloadDigest: string | null; readonly unitMessageDigest: string; readonly skillUsage?: ReadonlyArray<{ readonly pin: { readonly skillId: string; readonly revisionId: string }; readonly files: ReadonlyArray<{ readonly path: string }> }> }

it('uses the installed version, keeps it through a confirmed rewrite, then uses the new one, then none', async () => {
  const launchPolicy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot);
  const journey = skillJourney('j13-skill-install', 'J-13', 'development-ci');
  const fixture = journey.replay(await loadModelFixture(FIXTURES, journey.adapter!));
  const { book, place } = await seeded();
  place(roots.dataRoot);
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot, {
    induceUnprovableReconciliation: false, persistLegacyReviewedDraft: false, induceReimportProofTamper: false,
    induceAbandonObjectRemovalFailure: false, interruptAfterAbandonObjectRemoval: false,
    baselineAnalysisRoute: { fixtureIdentity: fixture.identity, fixtureSha256: fixture.sha256, fixtureLineage: fixture.lineage, reviewContractVersion: reviewFixtureContractVersion(fixture) },
  });
  recordMissingCredentialConnection(store, '技能工序连接');
  store.skillLibrary.connect(journey.reader!);
  store.skillLibrary.connectModel(journey.author!);
  let afterUnit: (settled: number) => Promise<void> = async () => undefined;
  const owner = new BaselineAnalysisExecutionOwner({ requestGovernor: governor, ledger: store.baselineAnalysisLedger, launchPolicy, fixture,
    secretResolver: { resolve: async () => null }, unitHold: (settled) => afterUnit(settled) });
  const driver = new ReviewRunDriver(store.reviewRunDriveSteps, owner);
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected network'));
  try {
    const api: SkillLibraryRendererApi['skillLibrary'] = await serveSkillLibrary(() => store.skillLibrary);
    const use = { mode: 'automatic', scope: { kind: 'books', bookIds: [book.bookId] }, acceptedOmissions: [] } as const;

    // The source moves once while it is being confirmed, as K8a's stage has it, so the version kept is the one shown after that.
    const find = () => api<'github-find'>({ action: 'github-find', workId: randomUUID(), text: 'https://github.com/synthetic/j13-skills' });
    await find();
    const found = await find();
    if (found.status !== 'found') throw Error(found.status);
    const shown = await api<'github-preview'>({ action: 'github-preview', workId: randomUUID(), findId: found.findId, directories: ['style'] });
    if (shown.status !== 'previewed') throw Error(shown.status);
    const install = ({ previewId, reviewDigest }: { readonly previewId: string; readonly reviewDigest: string }) =>
      api<'github-install'>({ action: 'github-install', workId: randomUUID(), items: [{ previewId, reviewDigest, use }] });
    const moved = await install(shown.previews[0]!);
    if (moved.status !== 'changed') throw Error(moved.status);
    const installed = await install(moved.previews[0]!);
    if (installed.status !== 'installed') throw Error(installed.status);
    const { skillId } = installed.items[0]!;
    const first = (await api<'inspect'>({ action: 'inspect', skillId })).revisionId;

    const review = async () => {
      const { reviewRunId } = store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [STYLE], scope: WHOLE }, launchPolicy).projection.run!;
      await driver.drive(reviewRunId);
      await owner.whenIdle();
      const run = store.inspectReviewWorkspace(book.bookId, reviewRunId).run!;
      const runRecordId = String(db.prepare('SELECT run_record_id id FROM analysis_run_records WHERE task_intent_id=?').get(run.categories[0]!.taskIntentId!)!.id);
      const json = (sql: string, id: string) => db.prepare(sql).all(id).map((row) => JSON.parse(String(row.json)) as Record<string, unknown>);
      const units = json('SELECT s.canonical_json json FROM analysis_harness_spans s JOIN analysis_execution_attempts a USING(attempt_id) WHERE a.run_record_id=? ORDER BY s.ordinal', runRecordId) as unknown as Unit[];
      const outcome = json('SELECT canonical_json json FROM analysis_task_outcomes WHERE run_record_id=?', runRecordId)[0] as { classification: string; resultSetRevisionId: string; report: { units: unknown } };
      const result = json('SELECT canonical_json json FROM analysis_result_set_revisions WHERE revision_id=?', outcome.resultSetRevisionId)[0] as { findings: { findingId: string; crossChapter?: unknown }[]; assuranceSample: { state: string; dispositions: { reason: string }[] } };
      const sample = result.assuranceSample;
      const crossed = result.findings.filter(({ crossChapter }) => crossChapter !== undefined);
      expect(crossed).toHaveLength(1);
      const { id } = db.prepare('SELECT finding_id id FROM review_findings WHERE review_run_id=? AND kind_ref=?').get(reviewRunId, crossed[0]!.findingId)!;
      // Every unit was answered from the saved fixture, under this exact Run: an absence below is never a Run that read nothing.
      expect(run.state).toBe('settled');
      expect(outcome).toMatchObject({ classification: 'completed', report: { units: { submitted: UNITS, recomputed: UNITS, gaps: 0, reused: 0 } } });
      expect(units.map(({ unitOrdinal }) => unitOrdinal)).toEqual(Array.from({ length: UNITS }, (_, index) => index + 1));
      expect(units.every(({ payloadDigest, unitMessageDigest }) => payloadDigest !== null && unitMessageDigest.length === 64)).toBe(true);
      const reasons = sample.dispositions.map(({ reason }) => reason);
      expect([sample.state, reasons.length]).toEqual(['closed', run.findings.length]);
      expect(run.synthesis?.state).toBe('completed');
      const clauses = (finding: (typeof run.findings)[number]) => finding.clauseRefs.map(({ clauseId }) => clauseId);
      const notes = run.findings.map((finding) => ({ blockId: finding.blockId, quote: finding.quote, note: finding.note, severity: finding.severity, clauses: finding.findingId === id ? null : clauses(finding) }));
      expect(notes.filter((finding) => finding.clauses === null)).toHaveLength(1);
      return { runRecordId, units, reasons, notes, source: crossed[0]!.findingId, clause: clauses(run.findings.find(({ findingId }) => findingId === id)!) };
    };
    const used = (revisionId: string, files: readonly string[], taskId: string) => [{ pin: expect.objectContaining({ taskId, skillId, revisionId }), files: files.map((path) => expect.objectContaining({ path })) }];
    const bare = (reasons: readonly string[], marker: string) => reasons.map((reason) => { expect(reason.endsWith(marker)).toBe(true); return reason.slice(0, -marker.length); });

    let second = '';
    // Between the first unit's answer and its settling, the editor asks for a change, reviews it and confirms it.
    afterUnit = async (settled) => {
      if (settled !== 0 || second !== '') return;
      const request = { task: 'write', target: { kind: 'edit', revisionId: first }, intent: JOURNEY_INTENT } as const;
      const { reviewDigest } = await api<'writing-preview'>({ action: 'writing-preview', request });
      const written = await api<'writing'>({ action: 'writing', workId: randomUUID(), request, reviewDigest });
      if (written.status !== 'drafted') throw Error(written.status);
      expect(written.usage).toBeNull();
      const { draftId, version } = written.draft;
      const reviewed = await api<'draft-preview'>({ action: 'draft-preview', draftId, version, grant: use });
      if (!('reviewDigest' in reviewed)) throw Error('draft moved');
      // Nothing is adopted by the answer itself.
      expect((await api<'inspect'>({ action: 'inspect', skillId })).revisionId).toBe(first);
      expect(await api<'draft-confirm'>({ action: 'draft-confirm', draftId, version, grant: use, reviewDigest: reviewed.reviewDigest })).toMatchObject({ status: 'confirmed', skillId });
      second = (await api<'inspect'>({ action: 'inspect', skillId })).revisionId;
    };
    const one = await review();
    expect(second).not.toBe(first);
    // The Run that was under way keeps the version it started with, in the units it sent after the new one was confirmed as well.
    for (const unit of one.units) expect(unit.skillUsage).toEqual(used(first, ['SKILL.md'], one.runRecordId));
    const plain = bare(one.reasons, JOURNEY_MARKERS.first);

    const two = await review();
    for (const unit of two.units) expect(unit.skillUsage).toEqual(used(second, ['SKILL.md', 'format.md'], two.runRecordId));
    expect(bare(two.reasons, JOURNEY_MARKERS.second)).toEqual(plain);

    await api<'withdraw'>({ action: 'withdraw', skillId });
    const three = await review();
    for (const unit of three.units) expect(unit).not.toHaveProperty('skillUsage');
    // The one cross-chapter finding is the same finding each time, and its card's 依据 follows the version that Run received.
    expect([two.source, three.source]).toEqual([one.source, one.source]);
    expect([one.clause, two.clause, three.clause]).toEqual([[JOURNEY_CLAUSES.first], [JOURNEY_CLAUSES.second], [JOURNEY_CLAUSES.none]]);
    // The same task without the Skill: the same words, places and other clauses, the same reasons, and neither mark.
    expect(three.reasons).toEqual(plain);
    expect([two.notes, three.notes]).toEqual([one.notes, one.notes]);
    for (const [index, unit] of one.units.entries()) {
      expect(new Set([unit, two.units[index]!, three.units[index]!].map(({ unitMessageDigest }) => unitMessageDigest)).size).toBe(3);
    }
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
    await driver.dispose();
    await owner.dispose();
    db.close();
    store.close();
  }
});
