import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { SKILL_LIBRARY_FILTER_EMPTY } from '../../src/renderer/skill-library-labels.js';
import { mountSkillLibrary } from '../../src/renderer/skill-library.js';
import {
  SKILL_CREATE_INCOMPLETE, SKILL_DRAFT_STATUS, SKILL_EXPORT_RESULTS, SKILL_MERGE_CLOSED, SKILL_MERGE_UNRESOLVED, SKILL_RETIRE_CHANGED, SKILL_VIEW_EMPTY, skillRetiredLine,
} from '../../src/renderer/skill-management-labels.js';
import { collectTechnicalDisclosures, setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { IMPORTED_SKILL_UPDATE_RULE_CONFIRMATION } from '../../src/service/imported-skill-schema.js';
import { acquireSkillFiles } from '../../src/service/imported-skills.js';
import type { SkillDetail, SkillDraftView, SkillLibraryActions, SkillLibraryCommand, SkillUseMode } from '../../src/shared/protocol/skill-library.js';
import { FIRST, type RepositoryFiles } from '../support/fake-github.js';
import { installMiniDom, miniDocument, type MiniElement } from '../support/mini-dom.js';
import { openSkillLibraryBridge, serveSkillLibrary, type SkillLibraryBridge } from '../support/skill-library-bridge.js';
import { expectNoTechnicalText } from '../support/technical-layer-scan.js';

// Unit (L1) suite for managing what 知识库 › 技能库 keeps (Issue #1772, K5 UI) on a minimal DOM: the collections, drafts and their
// versions, the reviewed saving, the file-by-file merge of an update, and deleting. As in `skill-library-page.test.ts`, every
// `skillLibrary` call reaches the shipped handler, parser, library and records through the bridge; GitHub is a synthetic repository
// in memory. What is asserted is what an editor sees and what the records hold after each step. Only `export` has a typed stand-in
// (`exported`): where a file goes is the system's own dialog in main, which no test here opens and no file here is written through.

const ADDRESS = 'https://github.com/Synthetic/Skills';
const skill = (name: string, description: string, body = '逐句核对。'): string => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
const FILES: RepositoryFiles = {
  'checks/proofread/SKILL.md': skill('proofread', 'Proofread a manuscript for typos.', '先读 [体例](style.md)。'), 'checks/proofread/style.md': '体例一',
  'checks/citations/SKILL.md': skill('citations', 'Check academic citations.'),
};

let bridge: SkillLibraryBridge;
let root: MiniElement;
let statuses: string[];
type Exported = (command: SkillLibraryCommand<'export'>) => Promise<SkillLibraryActions['export']['output']>;
let exported: Exported | null;

beforeEach(async () => {
  // What this test opened is what it closes: a bridge that could not be opened leaves the one before it alone.
  const opened = await openSkillLibraryBridge(FILES);
  bridge = opened;
  const uninstall = installMiniDom();
  root = miniDocument.createElement('section');
  miniDocument.body.append(root);
  statuses = [];
  exported = null;
  return () => { uninstall(); opened.close(); setTechnicalLayerVisible(false); };
});

const turn = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });
/** Nothing is being read any more and what it answered is on screen. */
async function settled(): Promise<void> { for (let quiet = 0; quiet < 12; quiet += 1) await turn(); }
const all = (selector: string): MiniElement[] => root.querySelectorAll(selector);
const one = (selector: string): MiniElement => { const found = root.querySelector(selector); expect(found, selector).not.toBeNull(); return found!; };
const words = (selector: string): string => root.querySelector(selector)?.textContent ?? '';
/** The result the page last announced. */
const said = (): string => miniDocument.body.querySelector('.toast')?.textContent ?? '';
async function press(selector: string): Promise<void> { const target = one(selector); expect(target.disabled, `${selector} is disabled`).toBe(false); target.click(); await settled(); }
async function tick(selector: string): Promise<void> { const box = one(selector); box.checked = true; box.dispatchEvent({ type: 'change', bubbles: true }); await settled(); }
function write(selector: string, value: string): void { const field = one(selector); field.value = value; field.dispatchEvent({ type: 'input', bubbles: true }); }
/** The words typed into the search field, once the page has read with them (it waits 200 ms for the typing to stop). */
async function search(text: string): Promise<void> { write('[data-skill-library-field="query"]', text); await new Promise((resolve) => { setTimeout(resolve, 230); }); await settled(); }
const draft = (action: string): string => `[data-skill-draft-action="${action}"]`;
const act = (action: string): string => `[data-skill-action="${action}"]`;
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const inspect = (skillId: string): Promise<SkillDetail> => bridge.skillLibrary<'inspect'>({ action: 'inspect', skillId });
const refusal = (asked: Promise<unknown>): Promise<string> => asked.then(() => 'accepted', (error: { code?: string }) => error.code ?? String(error));
const taskSkills = async (): Promise<number> => (await bridge.skillLibrary<'task-options'>({ action: 'task-options', bookId: bridge.bookId, task: { kind: 'baseline-analysis' } })).skills.length;
const key = ({ draftId, version }: { draftId: string; version: number }) => ({ draftId, version });

function page(focusSkillId: string | null = null) {
  const api = {
    skillLibrary: (command: SkillLibraryCommand) => command.action === 'export' && exported !== null ? exported(command as SkillLibraryCommand<'export'>) : bridge.skillLibrary(command),
    listBooks: async () => ({ items: [{ bookId: bridge.bookId, title: '合成图书' }], nextCursor: null }),
    inspectImportedSkills: async ({ revisionId, before }: { revisionId: string | null; before: string | null }) => plain(bridge.updates.inspect(revisionId, before)),
    inspectImportedSkillUpdate: async ({ candidateId }: { candidateId: string }) => plain(bridge.updates.inspectCandidate(candidateId)),
    rollbackImportedSkill: async ({ skillId, revisionId }: { skillId: string; revisionId: string }) => plain(bridge.updates.rollback(skillId, revisionId)),
  };
  const setStatus = (text: string): void => { statuses.push(text); };
  const errorMessage = (error: unknown, fallback: string): string => typeof (error as { message?: unknown })?.message === 'string' ? (error as { message: string }).message : fallback;
  return mountSkillLibrary({ root: root as unknown as HTMLElement, api: api as unknown as Parameters<typeof mountSkillLibrary>[0]['api'], setStatus, errorMessage, focusSkillId });
}
/** One Skill installed from the synthetic repository by the bridge's own calls, as an earlier session left it. */
async function kept(directory: string, mode: SkillUseMode | null = null): Promise<{ skillId: string; revisionId: string }> {
  const found = await bridge.skillLibrary<'github-find'>({ action: 'github-find', workId: randomUUID(), text: ADDRESS });
  if (found.status !== 'found') throw Error(found.status);
  const shown = await bridge.skillLibrary<'github-preview'>({ action: 'github-preview', workId: randomUUID(), findId: found.findId, directories: [directory] });
  if (shown.status !== 'previewed') throw Error(shown.status);
  const { previewId, reviewDigest } = shown.previews[0]!;
  const use = mode === null ? null : { mode, scope: { kind: 'all-books' as const }, acceptedOmissions: [] };
  const result = await bridge.skillLibrary<'github-install'>({ action: 'github-install', workId: randomUUID(), items: [{ previewId, reviewDigest, use }] });
  if (result.status !== 'installed') throw Error(result.status);
  const { skillId, revisionId } = result.items[0]!;
  return { skillId, revisionId: revisionId! };
}
/** One Skill kept from a synthetic folder of this machine. */
const folder = (name: string, body = '逐句核对。', fields = ''): { skillId: string } => bridge.skills.keep(acquireSkillFiles({
  source: `synthetic-folder/${name}`, files: [{ path: 'SKILL.md', bytes: Buffer.from(`---\n${fields}name: ${name}\ndescription: Synthetic ${name}.\n---\n\n${body}\n`) }],
}));
const collections = (): string[] => all('[data-skill-library-field="collection"] button').map((choice) => choice.textContent);
async function collection(label: string): Promise<void> {
  all('[data-skill-library-field="collection"] button').find((choice) => choice.textContent.startsWith(label))!.click();
  await settled();
}
const entries = (): string[] => all('.skill-library-entry strong').map((name) => name.textContent);
/** Where each Skill listed says it came from. */
const origins = (): string[] => all('.skill-library-entry').map((entry) => entry.querySelector('small')!.textContent);
/** Where the Skill on show says it came from, up to when it was added. */
const source = (): string => all('[data-skill-detail] p').map((line) => line.textContent).find((line) => line.startsWith('来源：'))!.split(' · 添加于 ')[0]!;
/** 版本历史 of the Skill on show, newest first. */
const versions = (): string[] => all('[data-skill-revision] span').map((line) => line.textContent);
/** 新建技能 typed as an editor would, up to the draft it makes. */
async function typed(name: string, description = '核对引文格式时使用。', body = '逐条核对引文。'): Promise<void> {
  await press(act('create'));
  write('[data-skill-draft-field="name"]', name); write('[data-skill-draft-field="description"]', description); write('[data-skill-draft-field="body"]', body);
  await press(draft('start'));
}
/** The text of `path` in the draft on show, rewritten and kept as its next version. */
async function revise(path: string, text: string): Promise<void> {
  await press(draft('revise'));
  const row = all('[data-skill-draft-row]').find((member) => member.querySelector('legend')!.textContent === path || member.querySelector('[data-skill-draft-field="path"]')?.value === path)!;
  write(`[data-skill-draft-row="${row.dataset['skillDraftRow']!}"] [data-skill-draft-field="text"]`, text);
  await press(draft('save-revision'));
}
/** An edit of `revisionId` kept as a draft by another window. */
async function edited(revisionId: string, text = 'Local.'): Promise<SkillDraftView> {
  const started = await bridge.skillLibrary<'draft-start'>({ action: 'draft-start', source: { kind: 'edit', revisionId } });
  return bridge.skillLibrary<'draft-revise'>({ action: 'draft-revise', ...key(started), change: 'revise', entries: started.entries.map((file) => file.path === 'style.md' ? { ...file, text } : file) });
}

describe('知识库 › 技能库, the collections (#1772 K5)', () => {
  it('counts only what is kept, keeps a draft under 待确认草稿 alone, and says the built-in collection is empty', async () => {
    await kept('checks/proofread', 'automatic');
    await page().load();
    await typed('引文核对');
    expect(collections()).toEqual(['全部 1', '官方内置 0', '我的技能 0', '外部导入 1', '待确认草稿 1']);
    expect(entries()).toEqual(['proofread']);
    expect(words('[data-skill-when]')).toMatch(/^添加于 \d/u);

    await collection('待确认草稿');
    expect(root.dataset['skillView']).toBe('pending');
    expect(entries()).toEqual(['引文核对']);
    expect(one('.skill-draft-entry').dataset).toMatchObject({ skillDraftVersion: '1', skillDraftSource: 'create' });
    // A draft has no state of use and no Book: only the words narrow this list.
    expect([one('[data-skill-library-field="filter"]').hidden, one('[data-skill-library-field="book"]').hidden]).toEqual([true, true]);
    await search('proofread');
    expect([entries(), words('[data-skill-library-empty]')]).toEqual([[], SKILL_LIBRARY_FILTER_EMPTY]);

    await search('');
    await collection('官方内置');
    expect([entries(), words('[data-skill-library-empty]')]).toEqual([[], SKILL_VIEW_EMPTY['built-in']]);
    expect(one('[data-skill-library-field="filter"]').hidden).toBe(false);
    await collection('我的技能');
    expect(words('[data-skill-library-empty]')).toBe(SKILL_VIEW_EMPTY.local);
  });

  it('reads a long collection a page at a time and stays in the collection chosen', async () => {
    for (let index = 0; index < 23; index += 1) {
      bridge.skills.keep(acquireSkillFiles({ source: `synthetic-folder/${index}`, files: [{ path: 'SKILL.md', bytes: Buffer.from(skill(`skill-${index}`, `Synthetic ${index}.`)) }] }));
    }
    await page().load();
    await typed('引文核对');
    await press(draft('review'));
    await press(draft('save'));
    await press(act('close'));
    expect(collections()).toEqual(['全部 24', '官方内置 0', '我的技能 1', '外部导入 23', '待确认草稿 0']);
    await collection('外部导入');
    expect(entries()).toHaveLength(20);
    await press(act('more'));
    expect(entries()).toHaveLength(23);
    expect(entries()).not.toContain('引文核对');
    expect(root.querySelector(act('more'))).toBeNull();
  });
});

describe('知识库 › 技能库, a draft and its saving (#1772 K5)', () => {
  it('asks for all three fields, keeps what was typed as a draft no task uses, and saves it without enabling anything', async () => {
    await page().load();
    await press(act('create'));
    write('[data-skill-draft-field="name"]', '引文 "核对"');
    await press(draft('start'));
    expect(words('[data-skill-draft-notice="problem"]')).toBe(SKILL_CREATE_INCOMPLETE);
    write('[data-skill-draft-field="description"]', '核对引文格式时使用。'); write('[data-skill-draft-field="body"]', '逐条核对引文。');
    await press(draft('start'));
    expect(one('[data-skill-draft-panel="draft"]').dataset).toMatchObject({ skillDraftVersion: '1', skillDraftSource: 'create' });
    expect(one('[data-skill-draft-panel] h4').textContent).toBe('引文 "核对"');
    expect([await taskSkills(), root.dataset['skillCount']]).toEqual([0, '0']);

    await press(draft('review'));
    expect(one('[data-skill-draft-panel="review"]').dataset['skillVerdict']).toBe('compatible');
    expect(all('[data-skill-draft-change]').map((file) => file.textContent)).toEqual(['SKILL.md · 新增']);
    // Nothing about a use is chosen for the editor.
    expect(all('[data-skill-draft-mode], [data-skill-draft-scope]').map((radio) => radio.checked)).toEqual([false, false, false, false]);
    collectTechnicalDisclosures(root as unknown as HTMLElement);
    expectNoTechnicalText(root);
    await press(draft('save'));
    expect(said()).toContain(SKILL_DRAFT_STATUS.saved);
    const shown = one('[data-skill-detail]');
    expect(shown.dataset).toMatchObject({ skillUse: 'never', skillOrigin: 'local' });
    expect(await inspect(shown.dataset['skillOwner']!)).toMatchObject({ name: '引文 "核对"', collection: 'local', use: { state: 'never' } });
    expect([await taskSkills(), collections()[2], collections()[4]]).toEqual([0, '我的技能 1', '待确认草稿 0']);
  });

  it('enables on saving only with the way of using it and the Books the editor picked there', async () => {
    await page().load();
    await typed('引文核对');
    await press(draft('review'));
    await press(draft('save-use'));
    expect(words('[data-skill-draft-notice="problem"]')).toBe(SKILL_DRAFT_STATUS.useIncomplete);
    expect((await bridge.skillLibrary<'list'>({ action: 'list' })).counts).toMatchObject({ all: 0, pending: 1 });
    await tick('[data-skill-draft-mode="manual"]');
    await tick('[data-skill-draft-scope="books"]');
    await press(draft('save-use'));
    expect(words('[data-skill-draft-notice="problem"]')).toBe(SKILL_DRAFT_STATUS.useIncomplete);
    await tick(`[data-skill-draft-book="${bridge.bookId}"]`);
    await press(draft('save-use'));
    expect(said()).toContain(SKILL_DRAFT_STATUS.savedUse);
    expect(await inspect(one('[data-skill-detail]').dataset['skillOwner']!)).toMatchObject({ use: { state: 'active', mode: 'manual', scope: { kind: 'books', bookIds: [bridge.bookId] } } });
  });

  it('edits a kept Skill through versions that can be read, compared and restored, and saves a new version that is not in use', async () => {
    const { skillId } = await kept('checks/proofread', 'automatic');
    await page(skillId).load();
    await settled();
    await press(act('edit'));
    expect(one('[data-skill-draft-panel="draft"]').dataset).toMatchObject({ skillDraftVersion: '1', skillDraftSource: 'edit' });
    expect(words('[data-skill-draft-panel]')).toContain('编辑「proofread」的草稿');
    await revise('style.md', 'Local.');
    await revise('style.md', '再改一次。');
    expect(all('[data-skill-draft-earlier]').map((item) => item.dataset['skillDraftEarlier'])).toEqual(['2', '1']);
    await press(`[data-skill-draft-earlier="1"] ${draft('compare-version')}`);
    expect(all('[data-skill-draft-change]').map((file) => file.textContent)).toEqual(['SKILL.md · 未变化', 'style.md · 已修改']);
    await press(`[data-skill-draft-earlier="1"] ${draft('view-version')}`);
    expect(words('[data-skill-draft-earlier-file="style.md"] pre')).toBe('体例一');
    await press(`[data-skill-draft-earlier="2"] ${draft('restore-version')}`);
    expect(one('[data-skill-draft-panel="draft"]').dataset['skillDraftVersion']).toBe('4');
    expect(words('[data-skill-draft-panel]')).toContain('第 4 版 · 恢复自第 2 版');
    // The Skill itself is untouched so far, and says a draft of it is waiting.
    expect(await bridge.skillLibrary<'read'>({ action: 'read', skillId, path: 'style.md' })).toMatchObject({ text: '体例一' });

    await press(draft('review'));
    expect(one('[data-skill-draft-current]').dataset['skillDraftCurrent']).toBe('active');
    expect(all('[data-skill-draft-changed="true"]').map((file) => file.textContent)).toEqual(['style.md · 已修改']);
    await press(draft('save'));
    expect(one('[data-skill-detail]').dataset).toMatchObject({ skillOwner: skillId, skillUse: 'revision-changed' });
    expect(await bridge.skillLibrary<'read'>({ action: 'read', skillId, path: 'style.md' })).toMatchObject({ text: 'Local.' });
    expect([bridge.updates.inspect((await inspect(skillId)).revisionId, null).history.map((version) => version.ordinal), await taskSkills()]).toEqual([[2, 1], 0]);
  });

  it('copies a kept Skill into a new one of the editor’s own and leaves the original as it was', async () => {
    const { skillId, revisionId } = await kept('checks/proofread', 'automatic');
    await page(skillId).load();
    await settled();
    await press(act('copy'));
    expect(one('[data-skill-draft-panel="draft"]').dataset['skillDraftSource']).toBe('copy');
    await press(draft('review'));
    expect(root.querySelector('[data-skill-draft-current]')).toBeNull();
    await press(draft('save'));
    const copy = one('[data-skill-detail]').dataset['skillOwner']!;
    expect(copy).not.toBe(skillId);
    expect(await inspect(copy)).toMatchObject({ name: 'proofread', collection: 'local', use: { state: 'never' } });
    expect(await inspect(skillId)).toMatchObject({ revisionId, collection: 'external', use: { state: 'active', mode: 'automatic' } });
    expect(collections().slice(0, 4)).toEqual(['全部 2', '官方内置 0', '我的技能 1', '外部导入 1']);
  });

  it('shows the newest state and waits for a new confirmation when what was previewed no longer holds', async () => {
    const { skillId, revisionId } = await kept('checks/proofread', 'automatic');
    const waiting = await edited(revisionId);
    await page(skillId).load();
    await settled();
    expect(one('[data-skill-base-drafts]').dataset['skillBaseDrafts']).toBe('1');
    await press(`[data-skill-base-drafts] ${act('open-draft')}`);
    await press(draft('review'));
    // Its use is stopped elsewhere while the preview is on screen: the same text now rests on something else.
    await bridge.skillLibrary<'withdraw'>({ action: 'withdraw', skillId });
    await press(draft('save'));
    expect(one('[data-skill-draft-panel="review"]').dataset['skillDraftVersion']).toBe(String(waiting.version));
    expect(words('[data-skill-draft-notice="problem"]')).toContain(SKILL_DRAFT_STATUS.changed);
    expect(one('[data-skill-draft-current]').dataset['skillDraftCurrent']).not.toBe('active');
    expect(await bridge.skillLibrary<'read'>({ action: 'read', skillId, path: 'style.md' })).toMatchObject({ text: '体例一' });

    // The draft gets a newer version elsewhere: that version is shown, not saved.
    const newer = await bridge.skillLibrary<'draft-revise'>({ action: 'draft-revise', ...key(waiting), change: 'revise', entries: waiting.entries.map((file) => file.path === 'style.md' ? { ...file, text: 'Newer.' } : file) });
    await press(draft('save'));
    expect(one('[data-skill-draft-panel="draft"]').dataset['skillDraftVersion']).toBe(String(newer.version));
    expect(words('[data-skill-draft-notice="problem"]')).toBe(SKILL_DRAFT_STATUS.moved);

    // And it is given up elsewhere: nothing is left to confirm.
    await press(draft('review'));
    await bridge.skillLibrary<'draft-discard'>({ action: 'draft-discard', ...key(newer) });
    await press(draft('save'));
    expect([root.querySelector('[data-skill-draft-panel]'), statuses.at(-1)]).toEqual([null, SKILL_DRAFT_STATUS.gone]);
    expect(await bridge.skillLibrary<'read'>({ action: 'read', skillId, path: 'style.md' })).toMatchObject({ text: '体例一' });
  });
});

describe('知识库 › 技能库, the name typed and how each version was made (#1772 K5)', () => {
  it.each([String.raw`作者的 'style' "体例" \ 核对`, String.raw`it's "a\nb" \\ c`])(
    'shows the name as it was typed from the draft to the Skill saved and opened again: %s', async (name) => {
      await page().load();
      await typed(name);
      expect(one('[data-skill-draft-panel] h4').textContent).toBe(name);
      await press(draft('review'));
      await press(draft('save'));
      const skillId = one('[data-skill-detail]').dataset['skillOwner']!;
      expect([one('[data-skill-detail] h4').textContent, entries()]).toEqual([name, [name]]);

      // After a restart, on a page opened anew: the list, the Skill, and an edit of it begun and saved as it is.
      bridge.restart();
      root.replaceChildren();
      await page(skillId).load();
      await settled();
      expect([one('[data-skill-detail] h4').textContent, entries(), origins(), source()]).toEqual([name, [name], ['本地创建'], '来源：本地创建']);
      await press(act('edit'));
      expect(one('[data-skill-draft-panel] h4').textContent).toBe(name);
      expect(words('[data-skill-draft-panel]')).toContain(`编辑「${name}」的草稿`);
      await press(draft('review'));
      await press(draft('save'));
      expect([one('[data-skill-detail] h4').textContent, entries()]).toEqual([name, [name]]);
      expect(versions()).toEqual(['第 2 版 · 从草稿保存 · 当前', '第 1 版 · 从草稿保存']);
    });

  it('says a version of a GitHub Skill was saved from a draft without changing where the Skill came from, also after going back', async () => {
    const { skillId, revisionId } = await kept('checks/proofread', 'automatic');
    await page(skillId).load();
    await settled();
    const github = `来源：GitHub · synthetic/skills / checks/proofread（提交 ${FIRST.slice(0, 7)}）`;
    expect([source(), versions()]).toEqual([github, ['第 1 版 · 导入 · 当前']]);
    await press(act('edit'));
    await revise('style.md', 'Local.');
    await press(draft('review'));
    await press(draft('save'));
    const edited = one('[data-skill-detail]').dataset['skillDetail']!;
    expect([source(), origins(), versions()]).toEqual([github, ['GitHub · synthetic/skills / checks/proofread'], ['第 2 版 · 从草稿保存 · 当前', '第 1 版 · 导入']]);
    await press(`[data-skill-revision="${revisionId}"] ${act('inspect-revision')}`);
    expect(words('[data-skill-revision-view] h4')).toBe('第 1 版 · 导入');

    await press(`[data-skill-revision="${revisionId}"] ${act('rollback')}`);
    expect(one('[data-skill-detail]').dataset).toMatchObject({ skillDetail: revisionId, skillOrigin: 'github' });
    expect([source(), versions()]).toEqual([github, ['第 2 版 · 从草稿保存', '第 1 版 · 导入 · 当前']]);
    // An editor reads no record identity and no place on this machine in any of it.
    collectTechnicalDisclosures(root as unknown as HTMLElement);
    for (const hidden of [skillId, revisionId, edited, 'ai7-local', FIRST]) expect(root.textContent).not.toContain(hidden);
    expectNoTechnicalText(one('.skill-versions'));
  });

  it('tells an import, a rule’s adoption, the editor’s adoption and a saved draft apart in one history, and going back rewrites none', async () => {
    const pkg = (body: string) => acquireSkillFiles({ source: 'synthetic-folder/ruled', files: [{ path: 'SKILL.md', bytes: Buffer.from(skill('ruled', 'Synthetic ruled.', body)) }] });
    const { skillId } = bridge.skills.keep(pkg('一。'));
    bridge.updates.createRule(skillId, IMPORTED_SKILL_UPDATE_RULE_CONFIRMATION);
    bridge.updates.keep(skillId, pkg('二。'), randomUUID());
    bridge.updates.revokeRule(skillId);
    bridge.updates.keep(skillId, pkg('三。'), randomUUID());
    await page(skillId).load();
    await settled();
    expect(versions()).toEqual(['第 2 版 · 由更新规则采纳 · 当前', '第 1 版 · 导入']);
    await press(`[data-skill-candidate-status="open"] ${act('open-candidate')}`);
    await press(act('adopt'));
    await press(act('edit'));
    await revise('SKILL.md', skill('ruled', 'Synthetic ruled.', '四。'));
    await press(draft('review'));
    await press(draft('save'));
    // Kept from a folder of this machine: said once, in the service's own word, and never as the act that made a version.
    expect([origins(), source()]).toEqual([['本机导入'], '来源：本机导入']);
    expect(versions()).toEqual(['第 4 版 · 从草稿保存 · 当前', '第 3 版 · 由你采纳', '第 2 版 · 由更新规则采纳', '第 1 版 · 导入']);

    const ruled = all('[data-skill-revision]')[2]!.dataset['skillRevision']!;
    await press(`[data-skill-revision="${ruled}"] ${act('rollback')}`);
    expect(versions()).toEqual(['第 4 版 · 从草稿保存', '第 3 版 · 由你采纳', '第 2 版 · 由更新规则采纳 · 当前', '第 1 版 · 导入']);
    expect([origins(), source(), one('[data-skill-detail]').dataset['skillDetail']]).toEqual([['本机导入'], '来源：本机导入', ruled]);
    expect(root.textContent).not.toContain('synthetic-folder');
  });
});

describe('知识库 › 技能库, an update and a deletion (#1772 K5)', () => {
  /** proofread with its style edited here, and a new source that changed the same file. */
  async function conflicting(): Promise<{ skillId: string; candidateId: string }> {
    const { skillId, revisionId } = await kept('checks/proofread', 'automatic');
    const local = await edited(revisionId);
    const reviewed = await bridge.skillLibrary<'draft-preview'>({ action: 'draft-preview', ...key(local), grant: null });
    if ('status' in reviewed) throw Error(reviewed.message);
    await bridge.skillLibrary<'draft-confirm'>({ action: 'draft-confirm', ...key(local), grant: null, reviewDigest: reviewed.reviewDigest });
    const incoming = acquireSkillFiles({ source: 'synthetic-folder/newer', files: local.entries.map(({ path, text }) => ({ path, bytes: Buffer.from(path === 'style.md' ? 'Upstream.' : text) })) });
    return { skillId, candidateId: bridge.updates.keep(skillId, incoming, randomUUID()).candidate!.candidateId };
  }

  it('chooses no side of a conflicting file for the editor, shows the three texts, and adopts exactly what was picked', async () => {
    const { skillId } = await conflicting();
    await page(skillId).load();
    await settled();
    await press(act('open-candidate'));
    expect(one('[data-skill-candidate] [data-skill-file="style.md"]').dataset['skillFileChange']).toBe('conflict');
    expect(all('[data-skill-merge-choice]').map((radio) => radio.checked)).toEqual([false, false]);
    await press(act('adopt'));
    expect(words('[data-skill-merge-notice]')).toBe(SKILL_MERGE_UNRESOLVED);
    expect(one('[data-skill-candidate]').dataset['skillCandidateStatus']).toBe('open');
    await press(`[data-skill-candidate] [data-skill-file="style.md"] ${act('merge-texts')}`);
    expect(all('[data-skill-merge-texts="style.md"] pre').map((side) => side.textContent)).toEqual(['体例一', 'Local.', 'Upstream.']);
    await tick('[data-skill-merge-choice="upstream"]');
    await press(act('adopt'));
    expect(await bridge.skillLibrary<'read'>({ action: 'read', skillId, path: 'style.md' })).toMatchObject({ text: 'Upstream.' });
    expect(one('[data-skill-detail]').dataset['skillOwner']).toBe(skillId);
  });

  it('adopts nothing once the update was put aside elsewhere, and says so', async () => {
    const { skillId, candidateId } = await conflicting();
    await page(skillId).load();
    await settled();
    await press(act('open-candidate'));
    bridge.updates.dismiss(candidateId);
    await tick('[data-skill-merge-choice="upstream"]');
    await press(act('adopt'));
    expect(words('[data-skill-merge-notice]')).toContain(SKILL_MERGE_CLOSED);
    expect(await bridge.skillLibrary<'read'>({ action: 'read', skillId, path: 'style.md' })).toMatchObject({ text: 'Local.' });
  });

  it('says what a deletion does, drafts included, asks again when that changed, and keeps the records', async () => {
    const { skillId, revisionId } = await kept('checks/proofread', 'automatic');
    await edited(revisionId);
    const histories = (): number => Number(bridge.db.prepare('SELECT count(*) AS n FROM imported_skill_revisions').get()!.n);
    const before = histories();
    await page(skillId).load();
    await settled();
    await press(act('retire'));
    const impact = (): string[] => all('[data-skill-retire] li').map((line) => line.textContent);
    expect(impact()[0]).toContain('它现在已启用');
    expect(impact()[1]).toBe('基于它的 1 份待确认草稿会一并放弃：proofread（第 2 版）。');
    await bridge.skillLibrary<'withdraw'>({ action: 'withdraw', skillId });
    await press(act('retire-confirm'));
    expect(words('[data-skill-retire-notice]')).toContain(SKILL_RETIRE_CHANGED);
    expect(impact()[0]).toBe('它现在没有启用，任务本来就不会使用它。');
    expect((await inspect(skillId)).skillId).toBe(skillId);

    await press(act('retire-confirm'));
    expect([entries(), root.querySelector('[data-skill-detail]')]).toEqual([[], null]);
    expect(said()).toContain(skillRetiredLine('proofread'));
    expect(collections()).toEqual(['全部 0', '官方内置 0', '我的技能 0', '外部导入 0', '待确认草稿 0']);
    expect(await refusal(inspect(skillId))).toBe('SKILL_RETIRED');
    expect(histories()).toBe(before);
  });

  it('leaves the Skill as it was when the editor answers 不删除', async () => {
    const { skillId } = await kept('checks/citations', 'manual');
    await page(skillId).load();
    await settled();
    await press(act('retire'));
    await press(act('retire-cancel'));
    expect(root.querySelector('[data-skill-retire]')).toBeNull();
    expect(await inspect(skillId)).toMatchObject({ use: { state: 'active', mode: 'manual' } });
    expect(vi.isMockFunction(bridge.github.fetch)).toBe(true);
  });
});

describe('知识库 › 技能库, exporting a package (#1772 K5)', () => {
  let asked: Mock<Exported>;
  const result = (): [string | undefined, string] => [root.querySelector('[data-skill-export-result]')?.dataset['skillExportResult'], words('[data-skill-export-result]')];
  beforeEach(() => { asked = vi.fn<Exported>(); exported = asked; });

  it('offers a usable Skill only, says what leaves before anything is asked, and names exactly the version on screen, once', async () => {
    await page(folder('adapt', '[x](references/none.md)').skillId).load();
    await settled();
    expect(one('[data-skill-detail]').dataset['skillVerdict']).toBe('needs-adaptation');
    expect(root.querySelector(act('export'))).toBeNull();

    const { skillId } = await kept('checks/proofread', 'automatic');
    root.replaceChildren();
    await page(skillId).load();
    await settled();
    await press(act('export'));
    expect(words('[data-skill-export]')).toContain('不会带走：启用设置和适用图书、使用记录、历史版本和草稿');
    expect([root.querySelector('[data-skill-export-omissions]'), asked.mock.calls.length]).toEqual([null, 0]);
    let answer!: (value: { status: 'saved' }) => void;
    asked.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    one(act('export-confirm')).click();
    await settled();
    expect(one(act('export-confirm')).disabled).toBe(true);
    one(act('export-confirm')).click();
    await settled();
    const { revisionId, reviewDigest } = await inspect(skillId);
    expect(asked.mock.calls).toEqual([[{ action: 'export', skillId, revisionId, reviewDigest }]]);
    answer({ status: 'saved' });
    await settled();
    expect(result()).toEqual(['saved', SKILL_EXPORT_RESULTS.saved]);
    expect([root.querySelector('[data-skill-export]'), miniDocument.activeElement === one('[data-skill-export-result]')]).toEqual([null, true]);
    expect(await inspect(skillId)).toMatchObject({ revisionId, reviewDigest, use: { state: 'active' } });
  });

  it('lists what a partly usable Skill goes without before exporting, and says a cancelled choice and each refusal apart, asking again only when pressed', async () => {
    const { skillId } = folder('partial', '逐句核对。', 'model: synthetic\n');
    await page(skillId).load();
    await settled();
    expect(one('[data-skill-detail]').dataset['skillVerdict']).toBe('partial');
    await press(act('export'));
    expect(all('[data-skill-export-omissions] li').map((line) => line.textContent)).toEqual((await inspect(skillId)).compatibility.omissions.map((finding) => finding.message));
    expect(asked).not.toHaveBeenCalled();
    asked.mockResolvedValueOnce({ status: 'cancelled' });
    await press(act('export-confirm'));
    expect(result()).toEqual(['cancelled', SKILL_EXPORT_RESULTS.cancelled]);
    // The service's and main's own sentences, each as it was said: a name already taken is not a folder that cannot be written.
    for (const message of ['这个文件名已被占用，请换一个新名称。', '未能导出技能包，请换一个可写的本地文件夹。', '包中有无法安全导出的文件，请先整理技能资料。']) {
      asked.mockRejectedValueOnce({ code: 'SKILL_EXPORT_REFUSED', message });
      await press(act('export-confirm'));
      expect(result()).toEqual(['failed', message]);
      expect(miniDocument.activeElement === one(act('export-confirm'))).toBe(true);
    }
    expect(asked).toHaveBeenCalledTimes(4);
    await press(act('export-cancel'));
    expect([root.querySelector('[data-skill-export]'), root.querySelector('[data-skill-export-result]'), asked.mock.calls.length]).toEqual([null, null, 4]);
    expect(miniDocument.activeElement === one(act('export'))).toBe(true);
  });

  it('shows the Skill as it now is when it changed meanwhile, and exports only after it is looked at and asked for again', async () => {
    const { skillId } = await kept('checks/proofread', 'automatic');
    await page(skillId).load();
    await settled();
    const before = await inspect(skillId);
    await press(act('export'));
    await bridge.skillLibrary<'withdraw'>({ action: 'withdraw', skillId });
    asked.mockRejectedValueOnce({ code: 'SKILL_EXPORT_STALE', message: '技能版本或权限已变更，请重新查看。' });
    await press(act('export-confirm'));
    expect(result()).toEqual(['stale', `技能版本或权限已变更，请重新查看。 ${SKILL_EXPORT_RESULTS.stale}`]);
    expect([root.querySelector('[data-skill-export]'), one('[data-skill-detail]').dataset['skillUse'] === 'active', asked.mock.calls.length]).toEqual([null, false, 1]);
    asked.mockResolvedValueOnce({ status: 'saved' });
    await press(act('export'));
    await press(act('export-confirm'));
    const after = await inspect(skillId);
    expect(after.reviewDigest).not.toBe(before.reviewDigest);
    expect(asked.mock.calls.map(([command]) => command.reviewDigest)).toEqual([before.reviewDigest, after.reviewDigest]);
  });

  it('through the shipped handler and library: a reading that no longer holds opens no dialog, and a cancelled dialog changes nothing', async () => {
    const { skillId } = await kept('checks/proofread', 'automatic');
    const picker = vi.fn(async () => ({ canceled: true, filePath: '' }));
    const library = bridge.restart();
    exported = await serveSkillLibrary(() => library, undefined, picker);
    await page(skillId).load();
    await settled();
    await press(act('export'));
    await bridge.skillLibrary<'withdraw'>({ action: 'withdraw', skillId });
    await press(act('export-confirm'));
    expect([result()[0], picker.mock.calls.length]).toEqual(['stale', 0]);
    const rows = (): string => JSON.stringify(['imported_skills', 'imported_skill_revisions', 'imported_skill_current_selections', 'imported_skill_execution_events'].map((table) => bridge.db.prepare(`SELECT * FROM ${table}`).all()));
    const [shown, records] = [await inspect(skillId), rows()];
    await press(act('export'));
    await press(act('export-confirm'));
    expect([result(), picker.mock.calls.length]).toEqual([['cancelled', SKILL_EXPORT_RESULTS.cancelled], 1]);
    expect([await inspect(skillId), rows()]).toEqual([shown, records]);
  });
});
