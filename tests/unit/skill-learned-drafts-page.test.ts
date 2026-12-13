import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SKILL_LEARNED_ACTIONS, SKILL_LEARNED_STATUS } from '../../src/renderer/skill-draft-learning.js';
import { mountSkillLibrary } from '../../src/renderer/skill-library.js';
import { SKILL_DRAFT_STATUS } from '../../src/renderer/skill-management-labels.js';
import { collectTechnicalDisclosures, setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { ImportedSkillError } from '../../src/service/imported-skills.js';
import { SkillAuthoring, type SkillDraft, type SkillTextEntry } from '../../src/service/skill-authoring.js';
import type { SkillDetail, SkillDraftSummary, SkillLibraryCommand } from '../../src/shared/protocol/skill-library.js';
import type { RepositoryFiles } from '../support/fake-github.js';
import { installMiniDom, miniDocument, type MiniElement } from '../support/mini-dom.js';
import { openSkillLibraryBridge, type SkillLibraryBridge } from '../support/skill-library-bridge.js';
import { expectNoTechnicalText } from '../support/technical-layer-scan.js';

// Unit (L1) suite for a draft background learning proposed, on 知识库 › 技能库 (Issue #1772, K7 UI), on a minimal DOM. As in
// `skill-management-page.test.ts`, every `skillLibrary` call reaches the shipped handler, parser, library and records through the
// bridge. No learning runs here: a learned draft is written straight into the records with synthetic experience references, and
// whether those still hold is the bridge's stand-in for the learning owner, which refuses until a test says otherwise. What is
// asserted is what an editor sees, which calls the page made, and what the records hold after each step.

const ADDRESS = 'https://github.com/Synthetic/Skills';
const skill = (name: string, description: string, body = '逐句核对。'): string => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
const FILES: RepositoryFiles = { 'checks/proofread/SKILL.md': skill('proofread', 'Proofread a manuscript for typos.', '先读 [体例](style.md)。'), 'checks/proofread/style.md': '体例一' };
const SUGGESTED: SkillTextEntry[] = [{ path: 'SKILL.md', text: skill('editorial-punctuation', '用于标点审阅。', '合成的检查步骤。') }];

let bridge: SkillLibraryBridge;
let uninstall: () => void;
let root: MiniElement;
let statuses: string[];
/** Every `skillLibrary` action the page asked for, in order. */
let asked: string[];
let memories: { memoryId: string; version: number }[];

beforeEach(async () => {
  bridge = await openSkillLibraryBridge(FILES);
  uninstall = installMiniDom();
  root = miniDocument.createElement('section');
  miniDocument.body.append(root);
  statuses = []; asked = [];
  memories = [{ memoryId: randomUUID(), version: 2 }, { memoryId: randomUUID(), version: 5 }];
});
afterEach(() => { uninstall(); bridge.close(); setTechnicalLayerVisible(false); });

const turn = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });
async function settled(): Promise<void> { for (let quiet = 0; quiet < 12; quiet += 1) await turn(); }
const all = (selector: string): MiniElement[] => root.querySelectorAll(selector);
const one = (selector: string): MiniElement => { const found = root.querySelector(selector); expect(found, selector).not.toBeNull(); return found!; };
const words = (selector: string): string => root.querySelector(selector)?.textContent ?? '';
async function press(selector: string): Promise<void> { const target = one(selector); expect(target.disabled, `${selector} is disabled`).toBe(false); target.click(); await settled(); }
async function tick(selector: string): Promise<void> { const box = one(selector); box.checked = true; box.dispatchEvent({ type: 'change', bubbles: true }); await settled(); }
const draft = (action: string): string => `[data-skill-draft-action="${action}"]`;
const act = (action: string): string => `[data-skill-action="${action}"]`;
const key = ({ draftId, version }: { draftId: string; version: number }) => ({ draftId, version });
const inspect = (skillId: string): Promise<SkillDetail> => bridge.skillLibrary<'inspect'>({ action: 'inspect', skillId });
const pending = async (): Promise<readonly SkillDraftSummary[]> => (await bridge.skillLibrary<'draft-list'>({ action: 'draft-list' })).drafts;
const taskSkills = async (): Promise<number> => (await bridge.skillLibrary<'task-options'>({ action: 'task-options', bookId: bridge.bookId, task: { kind: 'baseline-analysis' } })).skills.length;
/** How many Skills, versions, uses and enablings the records hold. */
const recorded = (): number[] => ['imported_skills', 'imported_skill_revisions', 'imported_skill_current_selections', 'imported_skill_execution_events']
  .map((table) => Number(bridge.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n));
/** Everything the page holds: its words and every attribute of every element. */
function everything(node: MiniElement = root): string {
  return [node.textContent, ...node.attributes.values(), ...node.children.map((child) => everything(child))].join('\n');
}
/** The experiences behind learned drafts hold, or no longer do. */
function experience(holds: boolean): void {
  bridge.requireMemories = holds ? () => undefined : () => { throw new ImportedSkillError('SKILL_DRAFT_STALE', '合成：学习授权或经验来源已变化。'); };
}
/** A draft as background learning leaves it: pending, with the experiences it rests on, a new Skill or a change of `revisionId`. */
function learned(revisionId: string | null = null, entries: readonly SkillTextEntry[] = SUGGESTED): SkillDraft {
  return new SkillAuthoring(bridge.db).start({ ...(revisionId === null ? {} : { source: { kind: 'edit' as const, revisionId } }), entries, memories });
}
/** proofread kept from the synthetic repository and enabled for all Books, and what a learned draft would make of it. */
async function proofread(): Promise<{ skillId: string; revisionId: string; merged: SkillTextEntry[] }> {
  const found = await bridge.skillLibrary<'github-find'>({ action: 'github-find', workId: randomUUID(), text: ADDRESS });
  if (found.status !== 'found') throw Error(found.status);
  const shown = await bridge.skillLibrary<'github-preview'>({ action: 'github-preview', workId: randomUUID(), findId: found.findId, directories: ['checks/proofread'] });
  if (shown.status !== 'previewed') throw Error(shown.status);
  const { previewId, reviewDigest } = shown.previews[0]!;
  const result = await bridge.skillLibrary<'github-install'>({ action: 'github-install', workId: randomUUID(), items: [{ previewId, reviewDigest, use: { mode: 'automatic', scope: { kind: 'all-books' }, acceptedOmissions: [] } }] });
  if (result.status !== 'installed') throw Error(result.status);
  const { skillId, revisionId } = result.items[0]!;
  return { skillId, revisionId: revisionId!, merged: [{ path: 'SKILL.md', text: FILES['checks/proofread/SKILL.md']! }, { path: 'style.md', text: '建议的体例' }] };
}
/** The page, read and then taken through `collections` in turn; with a Skill to open, left on that Skill. */
async function page(focusSkillId: string | null = null, collections: readonly string[] = ['待确认草稿']): Promise<void> {
  const api = {
    skillLibrary: (command: SkillLibraryCommand) => { asked.push(command.action); return bridge.skillLibrary(command); },
    listBooks: async () => ({ items: [{ bookId: bridge.bookId, title: '合成图书' }], nextCursor: null }),
    inspectImportedSkills: async ({ revisionId, before }: { revisionId: string | null; before: string | null }) => JSON.parse(JSON.stringify(bridge.updates.inspect(revisionId, before))) as unknown,
    inspectImportedSkillUpdate: async ({ candidateId }: { candidateId: string }) => JSON.parse(JSON.stringify(bridge.updates.inspectCandidate(candidateId))) as unknown,
  };
  const errorMessage = (error: unknown, fallback: string): string => typeof (error as { message?: unknown })?.message === 'string' ? (error as { message: string }).message : fallback;
  await mountSkillLibrary({ root: root as unknown as HTMLElement, api: api as unknown as Parameters<typeof mountSkillLibrary>[0]['api'], setStatus: (text) => { statuses.push(text); }, errorMessage, focusSkillId }).load();
  await settled();
  for (const label of focusSkillId === null ? collections : []) {
    all('[data-skill-library-field="collection"] button').find((choice) => choice.textContent.startsWith(label))!.click();
    await settled();
  }
}
const entry = (draftId: string): string => `.skill-draft-entry[data-skill-draft-id="${draftId}"]`;
const open = (draftId: string): Promise<void> => press(`${entry(draftId)} ${act('open-draft')}`);
/** The origin block of the draft on show (its line in the list carries the same two marks). */
const section = (): MiniElement => one('.skill-draft-learned');
const problem = (): string | undefined => root.querySelector('[data-skill-draft-learned-problem]')?.dataset['skillDraftLearnedProblem'];

describe('知识库 › 技能库, a draft background learning proposed (#1772 K7)', () => {
  it('lists it as a suggestion with its origin, count and versions and nothing that names an experience, beside a draft the editor began as before', async () => {
    experience(true);
    const suggested = learned();
    const own = await bridge.skillLibrary<'draft-start'>({ action: 'draft-start', entries: [{ path: 'SKILL.md', text: skill('own-check', '自己写的。') }] });
    await page();
    const { origin } = (await pending()).find((item) => item.draftId === suggested.draftId)!.learned!;
    expect(one(entry(suggested.draftId)).dataset).toMatchObject({ skillDraftLearned: 'new', skillDraftEligible: 'true', skillDraftSource: 'create' });
    expect(words(`${entry(suggested.draftId)} [data-skill-draft-learned-line]`)).toBe(`${origin} · 依据 2 条经验 · 建议新建`);
    expect([one(entry(own.draftId)).dataset['skillDraftLearned'], root.querySelector(`${entry(own.draftId)} [data-skill-draft-learned-line]`)]).toEqual([undefined, null]);

    await open(suggested.draftId);
    expect(section().dataset).toMatchObject({ skillDraftLearned: 'new', skillDraftEligible: 'true' });
    expect(section().textContent).toContain(`来源：${origin}`);
    expect(section().textContent).toContain('依据 2 条本社审阅经验归纳，用的分别是它们的第 2 版、第 5 版。');
    expect([problem(), root.querySelector(draft('recheck')), one(draft('review')).disabled]).toEqual([undefined, null, false]);
    for (const { memoryId } of memories) expect(everything()).not.toContain(memoryId);
    collectTechnicalDisclosures(root as unknown as HTMLElement);
    expectNoTechnicalText(root);
    // Reading the list and opening a draft read, and nothing else.
    expect([...new Set(asked)].sort()).toEqual(['draft-list', 'draft-view', 'list']);

    await press(draft('close'));
    await open(own.draftId);
    expect([root.querySelector('.skill-draft-learned'), words('[data-skill-draft-panel]').includes('新建的草稿：保存后成为一个新的「我的技能」。')]).toEqual([null, true]);
  });

  it('saves a suggested new Skill only on the editor’s reviewed confirmation, with nothing about a use chosen for them', async () => {
    experience(true);
    const suggested = learned();
    await page();
    await open(suggested.draftId);
    await press(draft('review'));
    expect(one('[data-skill-draft-panel="review"]').dataset['skillVerdict']).toBe('compatible');
    expect(section().textContent).toContain('保存和启用是两件事');
    expect(all('[data-skill-draft-mode], [data-skill-draft-scope]').map((radio) => radio.checked)).toEqual([false, false, false, false]);
    await press(draft('compare-file'));
    expect([one('[data-skill-learned-texts]').dataset['skillLearnedTexts'], all('[data-skill-learned-side] pre').map((text) => text.textContent)]).toEqual(['proposed', [SUGGESTED[0]!.text]]);
    expect(miniDocument.activeElement === one(draft('compare-file'))).toBe(true);
    // Looking, and leaving by 返回草稿, saved and enabled nothing.
    await press(draft('back'));
    expect([recorded(), asked.includes('draft-confirm'), (await pending()).length]).toEqual([[0, 0, 0, 0], false, 1]);

    await press(draft('review'));
    await press(draft('save'));
    const kept = await inspect(one('[data-skill-detail]').dataset['skillOwner']!);
    expect(kept).toMatchObject({ name: 'editorial-punctuation', collection: 'local', use: { state: 'never' } });
    expect([await taskSkills(), await pending()]).toEqual([0, []]);
    expect(new SkillAuthoring(bridge.db).provenance(kept.revisionId).draft?.memories).toEqual(memories);
  });

  it('reviews a suggested merge against the kept Skill by name, the kept text beside the suggested one, and passes no earlier enabling on', async () => {
    experience(true);
    const { skillId, revisionId, merged } = await proofread();
    const suggested = learned(revisionId, merged);
    await page();
    expect(one(entry(suggested.draftId)).dataset).toMatchObject({ skillDraftLearned: 'merge', skillDraftSource: 'edit' });
    expect(words(`${entry(suggested.draftId)} [data-skill-draft-learned-line]`)).toContain('建议合并到「proofread」');
    await open(suggested.draftId);
    await press(draft('review'));
    expect(section().dataset['skillDraftLearned']).toBe('merge');
    expect(section().textContent).toContain('建议合并到「proofread」：保存后成为它的新版本，原来的启用不会沿用到新版本。');
    expect(one('[data-skill-draft-current]').dataset['skillDraftCurrent']).toBe('active');
    expect(all('[data-skill-draft-changed="true"]').map((file) => file.dataset['skillDraftChange'])).toEqual(['style.md']);
    // Only a changed file has two texts to set side by side.
    expect(all(draft('compare-file')).map((control) => [control.textContent, control.getAttribute('aria-expanded')])).toEqual([[SKILL_LEARNED_ACTIONS.compare, 'false']]);
    await press(draft('compare-file'));
    expect(all('[data-skill-learned-side]').map((side) => [side.dataset['skillLearnedSide'], side.querySelector('pre')!.textContent])).toEqual([['current', '体例一'], ['proposed', '建议的体例']]);
    expect(all('[data-skill-draft-mode], [data-skill-draft-scope]').map((radio) => radio.checked)).toEqual([false, false, false, false]);

    await press(draft('save'));
    expect(one('[data-skill-detail]').dataset).toMatchObject({ skillOwner: skillId, skillUse: 'revision-changed' });
    expect(await bridge.skillLibrary<'read'>({ action: 'read', skillId, path: 'style.md' })).toMatchObject({ text: '建议的体例' });
    expect([(await inspect(skillId)).ordinal, await taskSkills()]).toEqual([2, 0]);
  });

  it('names the Skill a suggested merge would change on that Skill’s own page, and under 待确认草稿 when the list on screen does not hold it', async () => {
    experience(true);
    const { skillId, revisionId, merged } = await proofread();
    const suggested = learned(revisionId, merged);
    await page(skillId);
    expect(words(`[data-skill-base-drafts] [data-skill-draft-id="${suggested.draftId}"]`)).toContain('建议合并到「proofread」');
    // 我的技能 holds nothing, so the page that then lists the drafts has not read proofread.
    root.replaceChildren();
    await page(null, ['我的技能', '待确认草稿']);
    expect(words(`${entry(suggested.draftId)} [data-skill-draft-learned-line]`)).toContain('建议合并到「proofread」');
    await open(suggested.draftId);
    expect(section().textContent).toContain('建议合并到「proofread」');
  });
});

describe('知识库 › 技能库, a learned draft that can no longer be saved (#1772 K7)', () => {
  it('keeps it when its experience stops holding between the preview and the confirmation: says why, saves and enables nothing, and looks again only when asked', async () => {
    experience(true);
    const suggested = learned();
    await page();
    await open(suggested.draftId);
    await press(draft('review'));
    await tick('[data-skill-draft-mode="automatic"]');
    await tick('[data-skill-draft-scope="all-books"]');
    experience(false);
    await press(draft('save-use'));
    const [{ learned: now }] = await pending() as [SkillDraftSummary];
    expect(now).toMatchObject({ eligible: false, message: expect.any(String) });
    expect(one('[data-skill-draft-panel="draft"]').dataset).toMatchObject({ skillDraft: suggested.draftId, skillDraftVersion: '1' });
    expect([problem(), words('[data-skill-draft-learned-problem]'), words('[data-skill-draft-notice="problem"]')]).toEqual(['ineligible', now!.message, SKILL_LEARNED_STATUS.blocked]);
    expect([draft('review'), draft('save'), draft('save-use')].map((control) => root.querySelector(control))).toEqual([null, null, null]);
    expect([recorded(), await taskSkills()]).toEqual([[0, 0, 0, 0], 0]);
    // It can still be read.
    await press(draft('read'));
    expect(words('[data-skill-draft-file-text]')).toBe(SUGGESTED[0]!.text);

    await press(draft('recheck'));
    expect([one('[data-skill-draft-panel]').dataset['skillDraftPanel'], problem(), recorded()]).toEqual(['draft', 'ineligible', [0, 0, 0, 0]]);
    experience(true);
    await press(draft('recheck'));
    expect([one('[data-skill-draft-panel]').dataset['skillDraftPanel'], words('[data-skill-draft-notice="info"]')]).toEqual(['review', SKILL_LEARNED_STATUS.holds]);
    // The use chosen before the refusal is not carried into the new look.
    expect(all('[data-skill-draft-mode], [data-skill-draft-scope]').map((radio) => radio.checked)).toEqual([false, false, false, false]);
    expect([recorded(), (await pending()).length]).toEqual([[0, 0, 0, 0], 1]);
  });

  it('shows one that already cannot be saved with the service’s reason, offers no preview, and lets the editor give it up', async () => {
    const suggested = learned();
    await page();
    const [{ learned: now }] = await pending() as [SkillDraftSummary];
    expect(one(entry(suggested.draftId)).dataset['skillDraftEligible']).toBe('false');
    expect(all(`${entry(suggested.draftId)} .state-term`).map((pill) => pill.textContent)).toContain('暂时不能保存');
    await open(suggested.draftId);
    expect([problem(), words('[data-skill-draft-learned-problem]'), root.querySelector(draft('review'))]).toEqual(['ineligible', now!.message, null]);
    expect(one('[data-skill-draft-learned-problem]').getAttribute('role')).toBe('alert');
    expect(asked).not.toContain('draft-preview');
    collectTechnicalDisclosures(root as unknown as HTMLElement);
    expectNoTechnicalText(root);

    await press(draft('discard'));
    await press(draft('keep'));
    expect((await pending()).length).toBe(1);
    await press(draft('discard'));
    await press(draft('confirm-discard'));
    expect([root.querySelector('[data-skill-draft-panel]'), await pending(), recorded()]).toEqual([null, [], [0, 0, 0, 0]]);
    expect(asked).not.toContain('draft-confirm');
  });

  it('gives up a draft whose experience stopped holding after it was previewed, and the earlier review can save nothing afterwards', async () => {
    experience(true);
    const suggested = learned();
    const reviewed = await bridge.skillLibrary<'draft-preview'>({ action: 'draft-preview', ...key(suggested), grant: null });
    if ('status' in reviewed) throw Error(reviewed.message);
    await page();
    await open(suggested.draftId);
    await press(draft('review'));
    experience(false);
    await press(draft('back'));
    await press(draft('discard'));
    await press(draft('confirm-discard'));
    expect([root.querySelector('[data-skill-draft-panel]'), await pending()]).toEqual([null, []]);
    experience(true);
    expect(await bridge.skillLibrary<'draft-confirm'>({ action: 'draft-confirm', ...key(suggested), grant: null, reviewDigest: reviewed.reviewDigest })).toMatchObject({ status: 'review-required' });
    expect(recorded()).toEqual([0, 0, 0, 0]);
  });

  it('never writes a suggested merge over a Skill that moved on: says so, keeps the draft, and closes it once the Skill is deleted', async () => {
    experience(true);
    const { skillId, revisionId, merged } = await proofread();
    const suggested = learned(revisionId, merged);
    await page();
    await open(suggested.draftId);
    await press(draft('review'));
    // The editor saves an edit of their own elsewhere while the suggestion is on screen.
    const own = await bridge.skillLibrary<'draft-start'>({ action: 'draft-start', source: { kind: 'edit', revisionId } });
    const edited = await bridge.skillLibrary<'draft-revise'>({ action: 'draft-revise', ...key(own), change: 'revise', entries: own.entries.map((file) => file.path === 'style.md' ? { ...file, text: '自己改的体例' } : file) });
    const shown = await bridge.skillLibrary<'draft-preview'>({ action: 'draft-preview', ...key(edited), grant: null });
    if ('status' in shown) throw Error(shown.message);
    await bridge.skillLibrary<'draft-confirm'>({ action: 'draft-confirm', ...key(edited), grant: null, reviewDigest: shown.reviewDigest });
    const before = recorded();

    await press(draft('save'));
    expect([one('[data-skill-draft-panel]').dataset['skillDraftPanel'], problem(), section().dataset['skillDraftEligible']]).toEqual(['draft', 'target-moved', 'true']);
    expect(words('[data-skill-draft-learned-problem]')).toContain('「proofread」在这份建议提出之后有了变化');
    expect([draft('review'), draft('save')].map((control) => root.querySelector(control))).toEqual([null, null]);
    expect(await bridge.skillLibrary<'read'>({ action: 'read', skillId, path: 'style.md' })).toMatchObject({ text: '自己改的体例' });
    expect([recorded(), (await pending()).map((item) => item.learned?.eligible)]).toEqual([before, [true]]);
    await press(draft('recheck'));
    expect([problem(), recorded()]).toEqual(['target-moved', before]);

    const retiring = await bridge.skillLibrary<'retire-preview'>({ action: 'retire-preview', skillId });
    await bridge.skillLibrary<'retire-confirm'>({ action: 'retire-confirm', skillId, reviewDigest: retiring.reviewDigest });
    await press(draft('recheck'));
    expect([root.querySelector('[data-skill-draft-panel]'), statuses.at(-1), await pending()]).toEqual([null, SKILL_DRAFT_STATUS.gone, []]);
  });
});
