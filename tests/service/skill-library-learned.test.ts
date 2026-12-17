import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { readLearningMaterialEvent } from '../../src/service/learning/material-events.js';
import { checkedPacket } from '../../src/service/learning/synthesis.js';
import { SkillAuthoring } from '../../src/service/skill-authoring.js';
import { EditorialStore } from '../../src/service/store.js';
import { graphemesOf } from '../../src/shared/mark-anchor.js';
import type { SkillDraftSummary, SkillLibraryAction, SkillLibraryActions, SkillLibraryCommand } from '../../src/shared/protocol/skill-library.js';
import { importSample1Book } from '../support/sample1-baseline.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

// #1772 K7b over the real store: background learning writes the draft from two House practices, and only the editor's reviewed
// confirmation saves it, while what it rests on still holds. The answers of the models are synthetic and nothing here can send.

let roots: ServiceTestRoots, store: EditorialStore;
let book: Awaited<ReturnType<typeof importSample1Book>>;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  roots = await createSeededServiceTestRoots('ai7-learned-skills-');
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  book = await importSample1Book(store, roots.codeRoot, '经验样书');
  const connection = store.saveModelServiceConnection('Synthetic learning transport', null, 'needs-attention', 'opencode-go');
  store.saveModelServiceConnection(connection.connectionName, connection.credentialReference, 'ready', 'opencode-go');
  store.selectModelServiceRoute('opencode-go');
  const binding = { ...ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find((entry) => entry.route === 'opencode-go')!, credentialReference: connection.credentialReference };
  const flash = { ...binding, model: 'deepseek-v4-flash', reasoningEffort: 'low' };
  const pro = { ...binding, reasoningEffort: 'high' };
  store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production',
    policy: resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', binding, binding, { pro, flash }),
    learningBinding: (role) => ({ ...(role === 'underlying-flash' ? flash : pro), scope: 'ordinary-production', runBudgetCeiling: 'unset' }),
    live: { ...binding, scope: 'ordinary-production', runBudgetCeiling: 'unset' } });
  const queue = store.backgroundLearning.inspect();
  store.backgroundLearning.authorize({ expectedEntries: queue.controlEntries, offerDigest: queue.offer!.digest, budget: { maxPasses: 4, totalTokens: 80_000, perPassTokens: 20_000 } });
});
afterEach(async () => { vi.useRealTimers(); store?.markCleanShutdown(); store?.close(); await roots.dispose(); });

const db = () => store.backgroundLearning.host.authority;
const call = <A extends SkillLibraryAction>(command: SkillLibraryCommand<A>) => store.skillLibrary.run(command as SkillLibraryCommand) as SkillLibraryActions[A]['output'];
const key = ({ draftId, version }: SkillDraftSummary) => ({ draftId, version });
const USE = { mode: 'automatic', scope: { kind: 'all-books' }, acceptedOmissions: [] } as const;
const drafts = () => call<'draft-list'>({ action: 'draft-list' }).drafts;
const recorded = () => ['imported_skills', 'imported_skill_snapshots', 'imported_skill_revisions', 'imported_skill_current_selections', 'imported_skill_execution_events', 'imported_skill_drafts']
  .map((table) => Number(db().prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n));

/** One decision the editor admits for the whole house, then the idle pass that makes a House practice of it. Answers what it rests on. */
function practise(rule: string, proposedText: string) {
  const view = store.getManuscriptWindow(book.manuscriptId, book.branchId, null);
  const { manuscriptId, branchId } = book;
  const block = view.blocks.find((entry) => entry.kind === 'paragraph' && graphemesOf(entry.text).length > 8)!;
  const windowStartBlockId = view.blocks[0]!.blockId;
  store.createEditorialMark({ manuscriptId, branchId, windowStartBlockId, clientMarkId: randomUUID(), baseRevisionId: view.revisionId,
    expectedJournalSequence: view.journalSequence, blockId: block.blockId, baseBlockDigest: block.digest, fromGrapheme: 0, toGrapheme: 2,
    selectedText: graphemesOf(block.text).slice(0, 2).join(''), kind: 'change-suggestion', highlightColor: null, body: '', proposedText, rationale: '合成理由' });
  const markId = String(db().prepare('SELECT mark_id FROM editorial_marks ORDER BY rowid DESC LIMIT 1').get()!.mark_id);
  store.recordChangeSuggestionDecision({ manuscriptId, branchId, windowStartBlockId, markId, clientDecisionId: randomUUID(),
    disposition: 'accepted-with-edit', editedText: '合成改定', reason: '以后全社统一检查标点。' });
  const eventKey = String(db().prepare('SELECT event_key FROM learning_material_events ORDER BY rowid DESC LIMIT 1').get()!.event_key);
  const { materialKey } = readLearningMaterialEvent(db(), eventKey)!.version.materials[0]!;
  const admit = (choice: 'house' | 'excluded') => {
    const { digest: materialDigest, decisions: expectedDecisions } = store.inspectLearningMaterial(book.bookId, materialKey);
    store.decideLearningMaterial({ bookId: book.bookId, materialKey, materialDigest, expectedDecisions, choice, note: null });
  };
  admit('house');
  vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
  const run = store.nextLearningCuration()!;
  const { examples } = checkedPacket(store.backgroundLearning.host, run);
  const dimension = 'typos-and-usage';
  const answer = JSON.stringify({ proposals: [{ rule, conditions: ['正文'], exceptions: ['直接引语'], dimension, scope: 'house', sources: ['e1'], explicit: 'e1', conflicts: [] }] });
  expect(store.publishLearningCuration(run, answer, examples.map(({ id, digest }) => JSON.stringify({ id, digest, dimension, weight: 'supporting' })),
    { usage: { inputTokens: 10, outputTokens: 4 } as never, transmitted: true })).toBe(1);
  return { withdraw: () => admit('excluded') };
}
function learnDraft() {
  practise('检查成对引号', '合成改写一');
  const { withdraw } = practise('核对句末标点', '合成改写二');
  const [draft, ...others] = drafts();
  expect(others).toEqual([]);
  return { draft: draft!, withdraw };
}
function review(draft: SkillDraftSummary, grant: typeof USE | null = null) {
  const shown = call<'draft-preview'>({ action: 'draft-preview', ...key(draft), grant });
  if ('status' in shown) throw new Error(shown.message);
  return shown;
}

it('shows a learned draft with a plain origin, and saves it only as the editor reviewed and allowed it', () => {
  const { draft } = learnDraft();
  expect(draft).toMatchObject({ source: null, learned: { origin: '后台学习 · 本社审阅经验', count: 2, versions: [1, 1], eligible: true, message: null } });
  const shown = review(draft, USE);
  const { memories } = new SkillAuthoring(db()).inspect(draft);
  for (const hidden of [...memories.map(({ memoryId }) => memoryId), book.bookId, '经验样书', '以后全社', '合成改写']) expect(JSON.stringify([draft, shown])).not.toContain(hidden);
  expect(recorded().slice(0, 5)).toEqual([0, 0, 0, 0, 0]);
  const saved = call<'draft-confirm'>({ action: 'draft-confirm', ...key(draft), grant: USE, reviewDigest: shown.reviewDigest });
  if (saved.status !== 'confirmed') throw new Error(saved.message);
  expect(saved.use.state).toBe('active');
  expect(new SkillAuthoring(db()).provenance(saved.revisionId).draft?.memories).toEqual(memories);
  expect(drafts()).toEqual([]);
});

it.each(['learning switched off', 'evidence withdrawn'] as const)('refuses a reviewed learned draft after %s, writes nothing and still lets it go', (change) => {
  const { draft, withdraw } = learnDraft();
  const { reviewDigest } = review(draft, USE);
  if (change === 'evidence withdrawn') withdraw();
  else store.changeEditorialLearning({ kind: 'switch', enabled: false, expectedEntries: store.backgroundLearning.inspect().controlEntries });
  const revised = call<'draft-revise'>({ action: 'draft-revise', ...key(draft), change: 'revise', entries: call<'draft-view'>({ action: 'draft-view', ...key(draft) }).entries });
  expect(drafts()).toEqual([expect.objectContaining({ ...key(revised), learned: expect.objectContaining({ count: 2, eligible: false, message: expect.any(String) }) })]);
  const before = recorded();
  for (const grant of [null, USE]) {
    expect(call<'draft-preview'>({ action: 'draft-preview', ...key(revised), grant })).toMatchObject({ status: 'review-required' });
    for (const version of [draft, revised]) expect(call<'draft-confirm'>({ action: 'draft-confirm', ...key(version), grant, reviewDigest })).toMatchObject({ status: 'review-required' });
  }
  expect(recorded()).toEqual(before);
  expect(call<'draft-discard'>({ action: 'draft-discard', ...key(revised) })).toEqual({ discarded: true });
});

it('reviews a merge against the kept text and never writes it over a Skill the editor changed meanwhile', () => {
  const own = call<'draft-start'>({ action: 'draft-start', entries: [{ path: 'SKILL.md', text: '---\nname: editorial-typos-and-usage\ndescription: 本地校对。\n---\n保留本地修订。' }] });
  const kept = call<'draft-confirm'>({ action: 'draft-confirm', ...key(own), grant: USE, reviewDigest: review(own, USE).reviewDigest });
  if (kept.status !== 'confirmed') throw new Error(kept.message);
  const source = { kind: 'edit', revisionId: kept.revisionId } as const;
  const { draft } = learnDraft();
  expect(draft).toMatchObject({ source, learned: { eligible: true } });
  const shown = review(draft, USE);
  expect(shown.base).toEqual(own.entries);
  expect(shown.draft.entries[0]!.text).toContain('检查成对引号');
  expect(shown.changes).toEqual([expect.objectContaining({ path: 'SKILL.md', change: 'upstream' })]);
  const edit = call<'draft-start'>({ action: 'draft-start', source });
  expect(call<'draft-confirm'>({ action: 'draft-confirm', ...key(edit), grant: null, reviewDigest: review(edit).reviewDigest })).toMatchObject({ status: 'confirmed', ordinal: 2 });
  const before = recorded();
  expect(call<'draft-confirm'>({ action: 'draft-confirm', ...key(draft), grant: USE, reviewDigest: shown.reviewDigest })).toMatchObject({ status: 'review-required' });
  expect(recorded()).toEqual(before);
  expect(call<'inspect'>({ action: 'inspect', skillId: kept.skillId })).toMatchObject({ ordinal: 2, use: { state: 'revision-changed' } });
  expect(drafts()).toEqual([expect.objectContaining({ ...key(draft), learned: expect.objectContaining({ eligible: true }) })]);
  const { reviewDigest, drafts: dependent } = call<'retire-preview'>({ action: 'retire-preview', skillId: kept.skillId });
  expect(dependent).toEqual([key(draft)]);
  expect(call<'retire-confirm'>({ action: 'retire-confirm', skillId: kept.skillId, reviewDigest })).toEqual({ status: 'retired' });
  expect(drafts()).toEqual([]);
});
