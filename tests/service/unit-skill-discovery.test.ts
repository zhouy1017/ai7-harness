import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { driveLaunchedLedgerRun, ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { readTaskSkillUsage } from '../../src/service/analysis/unit-skills.js';
import { ImportedSkillExecution } from '../../src/service/imported-skill-execution.js';
import { acquireSkillFiles, ImportedSkills } from '../../src/service/imported-skills.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { withTaskSkillUsage } from '../../src/service/task-skill-usage.js';
import { EditorialStore } from '../../src/service/store.js';
import { BASELINE_ANALYSIS_TASK_GOAL } from '../../src/shared/protocol.js';
import { capturedOrdinaryExecution } from '../support/captured-ordinary-transport.js';
import { pinEditorialWorkspaceProfileRevision2 } from '../support/sample1-baseline.js';
import { buildSyntheticDocx } from '../support/synthetic-docx.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

async function syntheticRun(retry = false) {
  const roots = await createSeededServiceTestRoots('ai7-unit-discovery-');
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const governor = new ModelRequestGovernor();
  await mkdir(roots.inputRoot, { recursive: true });
  const path = join(roots.inputRoot, 'synthetic.docx');
  const paragraphs = Array.from({ length: 60 }, (_, i) => ({ text: String(i) + '甲'.repeat(350) + (i === 59 ? ' citations footnotes' : '') }));
  await writeFile(path, buildSyntheticDocx({ paragraphs, coreTitle: '合成测试' }));
  const staged = await store.stageSelectedManuscript(randomUUID(), path);
  const review = store.prepareNewBookReview(staged.draftId, staged.draftVersion,
    { kind: 'new-book', choiceId: 'new-book', confirmedTitle: '合成测试' }, false);
  const commitId = randomUUID();
  const { bookId } = await store.commitNewBookImport({ draftId: staged.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest!, commitId });
  await store.acknowledgeImportCompletion(commitId);
  await pinEditorialWorkspaceProfileRevision2(store, bookId);
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
  const use = new ImportedSkillExecution(db, new ImportedSkills(db), () => null);
  const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, (request, message) =>
    retry && request.attemptIndex === 1 && message.includes('ReferenceMarker')
      ? { kind: 'adapter-failure', code: 'PROVIDER_ERROR', message: '合成临时故障', status: 503 }
      : { kind: 'outcome-unknown', message: '合成中断' });
  function install(name: string, description: string, method: string, mode: 'manual' | 'automatic' = 'automatic') {
    const files = { 'SKILL.md': '---\nname: ' + name + '\ndescription: ' + description + '\n---\n' + method + ' [a](footnotes.md) [b](glossary.md)',
      'footnotes.md': 'ReferenceMarker', 'glossary.md': 'UnusedMarker' };
    const { skillId } = use.skills.keep(acquireSkillFiles({ source: 'https://example.invalid/' + randomUUID(),
      files: Object.entries(files).map(([path, text]) => ({ path, bytes: Buffer.from(text) })) }));
    const shown = use.preview(skillId);
    use.optIn({ ...shown, mode, scope: { kind: 'books', bookIds: [bookId] }, acceptedOmissions: [] });
    return { skillId, revisionId: shown.revisionId };
  }
  const launch = (excludedSkillIds: string[] = [], requestedSkillIds: string[] = []) => store.launchBaselineAnalysis({
    bookId, clientCommandId: randomUUID(), goal: BASELINE_ANALYSIS_TASK_GOAL, update: null, skills: { requestedSkillIds, excludedSkillIds },
  }, capture.policy);
  return { store, db, bookId, use, capture, install, launch, async dispose() {
    await capture.owner.dispose(); governor.close(); await governor.whenIdle(); db.close(); store.close(); await roots.dispose();
  } };
}

it('links only the later unit’s declared resource to its captured request even when the reply is lost', async () => {
  const run = await syntheticRun();
  const { capture, bookId, db, install } = run;
  try {
    const chosen = install('bibliography', 'Validate citations', 'MethodMarker');
    install('citations', 'ambiguous', 'AmbiguousMarker');
    install('citations', 'ambiguous', 'OtherMarker');
    install('manual', 'citations', 'ManualMarker', 'manual');
    install('oversized', 'citations', 'LargeMarker' + '字'.repeat(8200));
    const excluded = install('excluded', 'citations', 'ExcludedMarker');
    const launch = run.launch([excluded.skillId]);
    install('late', 'citations', 'LateMarker');
    driveLaunchedLedgerRun(capture.owner, launch);
    await capture.owner.whenIdle();
    capture.assertMatched();
    const units = capture.requests.filter(request => request.stage === 'units');
    expect(units.length).toBeGreaterThan(1);
    const last = units.at(-1)!;
    const runId = capture.runRecordIds.get(last.requestId)!;
    const usage = readTaskSkillUsage(db, runId, bookId);
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ ...chosen, runRecordId: runId, unitOrdinal: last.unitOrdinal, requestId: last.requestId,
      payloadDigest: last.payloadDigest, unitMessageDigest: last.messageDigest, files: [{ path: 'SKILL.md' }, { path: 'footnotes.md' }] });
    expect(readTaskSkillUsage(db, runId, randomUUID())).toEqual([]);
    expect(JSON.stringify(usage)).not.toContain('Marker');
    for (const [i, wire] of capture.wireRequests.entries()) {
      const text = JSON.stringify(wire);
      expect(text.includes('MethodMarker')).toBe(capture.requests[i] === last);
      expect(text.includes('ReferenceMarker')).toBe(capture.requests[i] === last);
      expect(/(Ambiguous|Other|Unused|Manual|Excluded|Late|Large)Marker/u.test(text)).toBe(false);
    }
  } finally { await run.dispose(); }
});

it('does not report preparation as transmission when a required grant is withdrawn', async () => {
  const run = await syntheticRun();
  try {
    const { skillId } = run.install('manual', 'citations', 'ManualMarker', 'manual');
    const launch = run.launch([], [skillId]);
    run.use.withdraw(skillId);
    driveLaunchedLedgerRun(run.capture.owner, launch);
    await run.capture.owner.whenIdle();
    expect(run.capture.requests).toHaveLength(0);
    expect(readTaskSkillUsage(run.db, launch.runRecordId, run.bookId)).toEqual([]);
  } finally { await run.dispose(); }
});

it('keeps the version and resources on the same unit across a safe retry', async () => {
  const run = await syntheticRun(true);
  try {
    const chosen = run.install('bibliography', 'Validate citations', 'MethodMarker');
    const launch = run.launch();
    driveLaunchedLedgerRun(run.capture.owner, launch);
    await run.capture.owner.whenIdle();
    run.capture.assertMatched();
    const usage = readTaskSkillUsage(run.db, launch.runRecordId, run.bookId);
    expect(usage.map(entry => entry.attemptIndex)).toEqual([1, 2]);
    expect(usage[0]).toMatchObject(chosen);
    expect(usage[1]).toMatchObject({ ...chosen, files: usage[0]!.files, unitMessageDigest: usage[0]!.unitMessageDigest });
    expect(usage[1]!.requestId).not.toBe(usage[0]!.requestId);
    run.use.withdraw(chosen.skillId);
    const plan = { bookId: run.bookId, ref: launch.taskIntentId, kind: 'baseline-analysis' } as const;
    const work = run.store.inspectTaskPlan(plan).work!;
    expect(work.finished?.skillUsage).toEqual({ truncated: false, entries: [
      { name: 'bibliography', version: 1, runOrdinal: 1, categoryLabel: null, files: ['SKILL.md', 'footnotes.md'] },
    ] });
    const summary = run.store.inspectTaskOverview(() => null, 2, () => null, false).groups.flatMap(group => group.items)
      .find(item => item.target.kind === 'analysis' && item.target.taskIntentId === launch.taskIntentId)!.work!;
    expect(summary.finished?.skillUsage).toBeUndefined();
    expect(withTaskSkillUsage(run.db, { ...plan, bookId: randomUUID() }, summary)).toBe(summary);
  } finally { await run.dispose(); }
}, 30000);

it('groups ended review usage within each category and omits unproven requests', async () => {
  const run = await syntheticRun();
  const driver = new ReviewRunDriver(run.store.reviewRunDriveSteps, run.capture.owner);
  try {
    const { skillId } = run.install('bibliography', 'Validate citations', 'MethodMarker', 'manual');
    const { reviewRunId } = run.store.launchReviewRun({ bookId: run.bookId, clientCommandId: randomUUID(),
      categoryIds: ['typos-and-usage', 'style-and-format'], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null },
      skills: { requestedSkillIds: [skillId], excludedSkillIds: [] },
    }, run.capture.policy).projection.run!;
    const read = () => run.store.inspectTaskPlan({ kind: 'review-run', bookId: run.bookId, ref: reviewRunId }).work?.finished?.skillUsage;
    expect(read()).toBeUndefined();
    await driver.drive(reviewRunId);
    await run.capture.owner.whenIdle();
    run.capture.assertMatched();
    run.use.withdraw(skillId);
    const expected = { name: 'bibliography', version: 1, runOrdinal: 1, files: ['SKILL.md'] };
    expect(read()).toEqual({ truncated: false, entries: [
      { ...expected, categoryLabel: '错别字与规范用语' }, { ...expected, categoryLabel: '体例与格式' },
    ] });
  } finally { await driver.dispose(); await run.dispose(); }
});
