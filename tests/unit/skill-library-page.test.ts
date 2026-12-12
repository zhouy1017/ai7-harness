import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTaskSkillChoices } from '../../src/renderer/components/task-skill-choices.js';
import { mountSkillInstall, readSkillInstallWish } from '../../src/renderer/skill-install.js';
import {
  SKILL_INSTALL_BOOKS_CHOOSE, SKILL_INSTALL_BOOKS_INCOMPLETE, SKILL_INSTALL_BOOKS_UNCONFIRMED, SKILL_INSTALL_OMISSIONS_ACCEPT, SKILL_INSTALL_PICK_NONE, SKILL_INSTALL_STATUS, SKILL_INSTALL_USE_INCOMPLETE, SKILL_LIBRARY_EMPTY, SKILL_LIBRARY_FILTER_EMPTY, TASK_SKILLS_NONE, taskSkillPreviewLines,
} from '../../src/renderer/skill-library-labels.js';
import { mountSkillLibrary } from '../../src/renderer/skill-library.js';
import { collectTechnicalDisclosures, setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import type { LaunchBinding } from '../../src/service/analysis/baseline-analysis-types.js';
import { acquireSkillFiles } from '../../src/service/imported-skills.js';
import type { RendererApi } from '../../src/shared/protocol.js';
import type { GitHubSkillInstalledItem, SkillDetail, SkillUseMode, TaskSkillsPreview } from '../../src/shared/protocol/skill-library.js';
import { FIRST, sha, type RepositoryFiles } from '../support/fake-github.js';
import { installMiniDom, miniDocument, type MiniElement } from '../support/mini-dom.js';
import { openSkillLibraryBridge, type SkillLibraryBridge } from '../support/skill-library-bridge.js';
import { expectNoTechnicalText } from '../support/technical-layer-scan.js';

// Unit (L1) suite for 知识库 › 技能库, the shared GitHub install card and a task's Skill choices (Issue #1772, K3 and K4c UI) on a minimal
// DOM. Every `skillLibrary` call goes through the K4c bridge to the shipped handler, parser, library and records; only GitHub is a
// synthetic repository held in memory. What is asserted is what an editor sees and what the records hold after each step.

const SECOND = sha('b');
const ADDRESS = 'https://github.com/Synthetic/Skills';
const skill = (name: string, description: string, body = '逐句核对。'): string => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
const FILES: RepositoryFiles = {
  'checks/proofread/SKILL.md': skill('proofread', 'Proofread a manuscript for typos.', '先读 [体例](style.md)。'), 'checks/proofread/style.md': '体例一',
  'checks/citations/SKILL.md': skill('citations', 'Check academic citations.'),
  'office/slides/SKILL.md': skill('slides', 'Make a pptx presentation.'),
};
const STYLE_GAP: RepositoryFiles = { ...FILES, 'checks/proofread/style.md': '细则见 [续](more.md)。' };
const TABLES = ['imported_skills', 'imported_skill_snapshots', 'imported_skill_revisions', 'imported_skill_current_selections', 'imported_skill_update_candidates', 'imported_skill_execution_events'];

let bridge: SkillLibraryBridge;
let uninstall: () => void;
let root: MiniElement;
let statuses: Array<[string, string | undefined]>;

beforeEach(async () => {
  bridge = await openSkillLibraryBridge(FILES);
  uninstall = installMiniDom();
  root = miniDocument.createElement('section');
  miniDocument.body.append(root);
  statuses = [];
});
afterEach(() => { uninstall(); bridge.close(); setTechnicalLayerVisible(false); });

const rows = (): number[] => TABLES.map((table) => Number(bridge.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n));
const NOTHING = [0, 0, 0, 0, 0, 0];
const turn = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });
async function until(ready: () => boolean, what: string): Promise<void> {
  for (let turns = 0; turns < 2000; turns += 1) { if (ready()) return; await turn(); }
  throw new Error(`never happened: ${what}`);
}
/** Nothing is being read any more and what it answered is on screen. */
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 12;) { await turn(); quiet = root.querySelector('[data-skill-install-working="true"]') === null ? quiet + 1 : 0; }
}
const all = (selector: string): MiniElement[] => root.querySelectorAll(selector);
const one = (selector: string): MiniElement => { const found = root.querySelector(selector); expect(found, selector).not.toBeNull(); return found!; };
const words = (selector: string): string => root.querySelector(selector)?.textContent ?? '';
async function press(selector: string): Promise<void> { const target = one(selector); expect(target.disabled, `${selector} is disabled`).toBe(false); target.click(); await settled(); }
async function tick(selector: string, checked = true): Promise<void> { const box = one(selector); box.checked = checked; box.dispatchEvent({ type: 'change', bubbles: true }); await settled(); }
const install = (action: string): string => `[data-skill-install-action="${action}"]`;
const setStatus = (text: string, tone?: string): void => { statuses.push([text, tone]); };
const errorMessage = (error: unknown, fallback: string): string => typeof (error as { message?: unknown })?.message === 'string' ? (error as { message: string }).message : fallback;
const book = () => ({ bookId: bridge.bookId, title: '合成图书' });
const listBooks = vi.fn(async () => ({ items: [book()], nextCursor: null }));
const inspect = (skillId: string): Promise<SkillDetail> => bridge.skillLibrary<'inspect'>({ action: 'inspect', skillId });

/** One Skill installed by the bridge's own calls, as an earlier session left it. */
async function kept(directory: string, mode: SkillUseMode | null = null): Promise<GitHubSkillInstalledItem> {
  const found = await bridge.skillLibrary<'github-find'>({ action: 'github-find', workId: randomUUID(), text: ADDRESS });
  if (found.status !== 'found') throw Error(found.status);
  const shown = await bridge.skillLibrary<'github-preview'>({ action: 'github-preview', workId: randomUUID(), findId: found.findId, directories: [directory] });
  if (shown.status !== 'previewed') throw Error(shown.status);
  const { previewId, reviewDigest, compatibility } = shown.previews[0]!;
  const use = mode === null ? null : { mode, scope: { kind: 'all-books' as const }, acceptedOmissions: compatibility.omissions.map(({ message }) => message) };
  const result = await bridge.skillLibrary<'github-install'>({ action: 'github-install', workId: randomUUID(), items: [{ previewId, reviewDigest, use }] });
  if (result.status !== 'installed') throw Error(result.status);
  return result.items[0]!;
}

describe('installing a Skill from GitHub (#1772 K4c UI)', () => {
  const installed = vi.fn();
  const open = vi.fn();
  function card(purpose: 'install' | 'update' = 'install', books: unknown = listBooks) {
    installed.mockClear(); open.mockClear();
    return mountSkillInstall({ root: root as unknown as HTMLElement, api: { skillLibrary: bridge.skillLibrary, listBooks: books } as unknown as Pick<RendererApi, 'skillLibrary' | 'listBooks'>, purpose, setStatus, errorMessage, installed, open });
  }
  async function find(text: string): Promise<void> { one('[data-skill-install-field="text"]').value = text; await press(install('find')); }

  it('marks what the words name without ticking it, previews the choice, and writes only what is confirmed', async () => {
    card();
    await find(`请把 ${ADDRESS} 里的 proofread 装上，只用于《合成图书》。`);
    expect(root.dataset['skillInstall']).toBe('found');
    expect(all('[data-skill-install-choice]').map((box) => [box.dataset['skillInstallChoice'], box.checked]).sort()).toEqual([['checks/citations', false], ['checks/proofread', false], ['office/slides', false]]);
    expect(all('[data-skill-install-suggested]').map((mark) => mark.dataset['skillInstallSuggested'])).toEqual(['checks/proofread']);
    await press(install('preview'));
    expect(words('[data-skill-install-notice="problem"]')).toBe(SKILL_INSTALL_PICK_NONE);
    expect(root.dataset['skillInstall']).toBe('found');

    await tick('[data-skill-install-choice="checks/proofread"]');
    await press(install('preview'));
    expect(root.dataset['skillInstall']).toBe('previewed');
    const shown = one('[data-skill-preview]');
    expect([shown.dataset['skillRelation'], shown.dataset['skillVerdict'], shown.dataset['skillInstallable']]).toEqual(['new', 'compatible', 'true']);
    expect(shown.textContent).toContain('来源：GitHub · synthetic/skills / checks/proofread（提交 aaaaaaa）');
    // The use the editor wrote is a filled form, still theirs to confirm: the Book they named is ticked, the way of using it is not chosen.
    expect(one('[data-skill-install-scope="books"]').checked).toBe(true);
    expect(one(`[data-skill-install-book="${bridge.bookId}"]`).checked).toBe(true);
    expect(all('[data-skill-install-mode]').map((radio) => radio.checked)).toEqual([false, false]);
    expect(rows()).toEqual(NOTHING);
    await press(install('install-use'));
    expect(words('[data-skill-install-notice="problem"]')).toBe(SKILL_INSTALL_USE_INCOMPLETE);
    expect(rows()).toEqual(NOTHING);

    await tick('[data-skill-install-mode="manual"]');
    await press(install('install-use'));
    expect(root.dataset['skillInstall']).toBe('installed');
    const line = one('[data-skill-installed]');
    expect(line.dataset['skillOutcome']).toBe('added');
    expect(line.textContent).toContain('proofread · 已安装 · 仅在指定时使用 · 1 本书');
    const skillId = line.dataset['skillInstalled']!;
    expect(await inspect(skillId)).toMatchObject({ use: { state: 'active', mode: 'manual', scope: { kind: 'books', bookIds: [bridge.bookId] } }, origin: { kind: 'github', commit: FIRST } });
    expect(installed).toHaveBeenCalledTimes(1);
    await press(install('open'));
    expect(open).toHaveBeenCalledWith(skillId);
    // The editor's words never left this machine, and neither did a Book's name.
    for (const [url] of bridge.github.fetch.mock.calls) expect(decodeURIComponent(url)).not.toMatch(/合成图书|装上/u);
  });

  it('keeps an installation apart from its use when the editor only installs', async () => {
    card();
    await find(`${ADDRESS}/tree/main/checks/citations`);
    // One Skill at the address is the one they named: its preview is shown at once, still with nothing written.
    expect(root.dataset['skillInstall']).toBe('previewed');
    expect(rows()).toEqual(NOTHING);
    await press(install('install'));
    expect(one('[data-skill-installed]').textContent).toContain('citations · 已安装 · 未启用');
    expect((await inspect(one('[data-skill-installed]').dataset['skillInstalled']!)).use.state).toBe('never');
  });

  it('shows the fresh preview and writes nothing when the source moved after it was shown', async () => {
    setTechnicalLayerVisible(true);
    card();
    await find(ADDRESS);
    expect(words('[data-skill-install-question]')).not.toBe('');
    await tick('[data-skill-install-choice="checks/citations"]');
    await tick('[data-skill-install-choice="checks/proofread"]');
    await press(install('preview'));
    expect(all('[data-skill-preview]')).toHaveLength(2);
    await tick('[data-skill-install-mode="automatic"]');
    await tick('[data-skill-install-scope="all-books"]');
    const before = all('[data-skill-preview]').map((shown) => shown.dataset['skillPreview']);
    bridge.github.push({ ...FILES, 'checks/proofread/style.md': '体例二' }, SECOND);
    await press(install('install-use'));
    expect(root.dataset['skillInstall']).toBe('previewed');
    expect(words('[data-skill-install-notice="problem"]')).toContain('下面是最新内容，确认后才会安装。');
    expect(rows()).toEqual(NOTHING);
    expect(installed).not.toHaveBeenCalled();
    const fresh = all('[data-skill-preview]');
    expect(fresh.map((shown) => shown.dataset['skillPreview'])).not.toEqual(before);
    for (const shown of fresh) expect(shown.textContent).toContain(`提交：${SECOND}`);
    // The second confirmation names the previews now on screen.
    await press(install('install-use'));
    expect(all('[data-skill-installed]').map((line) => line.dataset['skillOutcome'])).toEqual(['added', 'added']);
    expect(rows().slice(0, 2)).toEqual([2, 2]);
  });

  it('lists what a partly usable Skill goes without, and enables it only with those accepted', async () => {
    bridge.github.push(STYLE_GAP, SECOND);
    card();
    await find(`${ADDRESS}/tree/main/checks/proofread`);
    const shown = one('[data-skill-preview]');
    expect(shown.dataset['skillVerdict']).toBe('partial');
    expect(shown.textContent).toContain('会缺少的内容');
    expect(shown.textContent).toContain('more.md');
    await tick('[data-skill-install-mode="automatic"]');
    await tick('[data-skill-install-scope="all-books"]');
    expect(words('[data-skill-install-use]')).toContain(SKILL_INSTALL_OMISSIONS_ACCEPT);
    await press(install('install-use'));
    const detail = await inspect(one('[data-skill-installed]').dataset['skillInstalled']!);
    expect(detail).toMatchObject({ verdict: 'partial', use: { state: 'active', mode: 'automatic', scope: { kind: 'all-books' } } });
  });

  it('offers no installation of a Skill whose own steps need what AI7 does not take', async () => {
    bridge.github.push({ 'run/SKILL.md': skill('run', 'Run it.', '运行 scripts/run.py 核对。'), 'run/scripts/run.py': 'print(1)' }, SECOND);
    card();
    await find('帮我装一个校对技能');
    expect(words('[data-skill-install-notice="question"]')).not.toBe('');
    expect(bridge.github.fetch).not.toHaveBeenCalled();
    await find(`${ADDRESS}/tree/main/run`);
    const shown = one('[data-skill-preview]');
    expect([shown.dataset['skillVerdict'], shown.dataset['skillInstallable']]).toEqual(['missing-core', 'false']);
    expect(shown.textContent).toContain('不能使用的原因');
    expect(all(`${install('install')}, ${install('install-use')}, [data-skill-install-pick]`)).toEqual([]);
    await press(install('discard'));
    expect(root.dataset['skillInstall']).toBe('idle');
    expect(rows()).toEqual(NOTHING);
  });

  it('stops a reading with 取消 under the same work, keeps nothing, and can read again', async () => {
    card();
    const real = bridge.github.fetch.getMockImplementation()!;
    bridge.github.fetch.mockImplementation((_url, init) => new Promise((_resolve, reject) => { init.signal.addEventListener('abort', () => reject(init.signal.reason as Error), { once: true }); }));
    one('[data-skill-install-field="text"]').value = ADDRESS;
    one(install('find')).click();
    await until(() => bridge.github.fetch.mock.calls.length > 0, 'GitHub being read');
    expect(root.dataset['skillInstallWorking']).toBe('true');
    expect(one(install('find')).disabled).toBe(true);
    one(install('cancel')).click();
    await settled();
    expect(root.dataset['skillInstallWorking']).toBe('false');
    expect(words('[data-skill-install-notice="info"]')).not.toBe('');
    expect(root.dataset['skillInstall']).toBe('idle');
    expect(rows()).toEqual(NOTHING);
    bridge.github.fetch.mockImplementation(real);
    await press(install('find'));
    expect(root.dataset['skillInstall']).toBe('found');
  });

  const ONE = `${ADDRESS}/tree/main/checks/citations`;
  const booksNote = (): string[] => all('[data-skill-install-books] p').map((line) => line.textContent);

  it('ticks no Book when two have the title the editor wrote, and enables only for the one they tick', async () => {
    card('install', async () => ({ items: [book(), { bookId: 'another-book', title: '合成图书' }], nextCursor: null }));
    await find(`${ONE} 只用于《合成图书》`);
    expect(root.dataset['skillInstall']).toBe('previewed');
    expect(one('[data-skill-install-scope="books"]').checked).toBe(true);
    expect(all('[data-skill-install-book]').map((box) => box.checked)).toEqual([false, false]);
    expect(one('[data-skill-install-books]').dataset['skillInstallBooks']).toBe('unresolved');
    expect(booksNote()).toEqual(['书库里不止一本书叫《合成图书》，没有替你选。', SKILL_INSTALL_BOOKS_CHOOSE]);
    await tick('[data-skill-install-mode="manual"]');
    await press(install('install-use'));
    expect(words('[data-skill-install-notice="problem"]')).toBe(SKILL_INSTALL_USE_INCOMPLETE);
    expect(rows()).toEqual(NOTHING);
    // The editor's own tick is the answer: the explanation stays, the question does not.
    await tick(`[data-skill-install-book="${bridge.bookId}"]`);
    expect(one('[data-skill-install-books]').dataset['skillInstallBooks']).toBe('reviewed');
    expect(root.querySelector(install('confirm-books'))).toBeNull();
    await press(install('install-use'));
    expect(await inspect(one('[data-skill-installed]').dataset['skillInstalled']!)).toMatchObject({ use: { state: 'active', scope: { kind: 'books', bookIds: [bridge.bookId] } } });
  });

  it('does not enable for fewer Books than the editor wrote until they say so, and never takes a longer title for the one written', async () => {
    card('install', async () => ({ items: [book(), { bookId: 'longer-title', title: '另一本书（修订版）' }], nextCursor: null }));
    await find(`${ONE} 只用于《合成图书》和《另一本书》`);
    // The one title a Book has exactly is ticked; the other is said to be missing, and the Book whose title only begins with it is left alone.
    expect(all('[data-skill-install-book]').map((box) => [box.dataset['skillInstallBook'], box.checked])).toEqual([[bridge.bookId, true], ['longer-title', false]]);
    expect(booksNote()[0]).toBe('没有找到你写的图书：《另一本书》。书名要和书库里的完全一样才会替你勾选。');
    await tick('[data-skill-install-mode="manual"]');
    await press(install('install-use'));
    expect(words('[data-skill-install-notice="problem"]')).toBe(SKILL_INSTALL_BOOKS_UNCONFIRMED);
    expect(root.dataset['skillInstall']).toBe('previewed');
    expect(rows()).toEqual(NOTHING);
    await press(install('confirm-books'));
    expect(root.querySelector('[data-skill-install-notice]')).toBeNull();
    expect(one('[data-skill-install-books]').dataset['skillInstallBooks']).toBe('reviewed');
    await press(install('install-use'));
    expect(await inspect(one('[data-skill-installed]').dataset['skillInstalled']!)).toMatchObject({ use: { state: 'active', mode: 'manual', scope: { kind: 'books', bookIds: [bridge.bookId] } } });
  });

  it('matches no title when the Books cannot all be read, and says so', async () => {
    const pages = vi.fn(async () => ({ items: [book()], nextCursor: { after: 'more' } }));
    card('install', pages);
    await find(`${ONE} 只用于《合成图书》`);
    expect(pages).toHaveBeenCalledTimes(10);
    expect(all('[data-skill-install-book]').some((box) => box.checked)).toBe(false);
    expect(booksNote()[0]).toBe(SKILL_INSTALL_BOOKS_INCOMPLETE);
    expect(one('[data-skill-install-books]').dataset['skillInstallBooks']).toBe('unresolved');
  });

  it('stops while the Books are being matched, uses nothing that arrives later, and takes no second request meanwhile', async () => {
    let answer!: (page: unknown) => void;
    const slow = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
    const mounted = card('install', slow);
    expect(mounted.request(`  ${ONE} 只用于《合成图书》  `)).toBe(true);
    expect(one('[data-skill-install-field="text"]').value).toBe(`${ONE} 只用于《合成图书》`);
    await until(() => slow.mock.calls.length > 0, 'the Books being read');
    expect(words('.skill-install-working')).toContain(SKILL_INSTALL_STATUS.matchingBooks);
    expect(mounted.request(ADDRESS)).toBe(false);
    expect(one('[data-skill-install-field="text"]').value).toBe(`${ONE} 只用于《合成图书》`);
    const read = bridge.github.fetch.mock.calls.length;
    one(install('cancel')).click();
    expect(root.dataset['skillInstallWorking']).toBe('false');
    expect(words('[data-skill-install-notice="info"]')).toBe(SKILL_INSTALL_STATUS.cancelled);
    answer({ items: [book()], nextCursor: null });
    await settled();
    expect([root.dataset['skillInstall'], root.querySelector('[data-skill-preview]'), bridge.github.fetch.mock.calls.length]).toEqual(['idle', null, read]);
    expect(rows()).toEqual(NOTHING);
    // The same sentence can be asked again and now reaches its preview.
    slow.mockImplementation(async () => ({ items: [book()], nextCursor: null }));
    await press(install('find'));
    expect(root.dataset['skillInstall']).toBe('previewed');
    expect(one(`[data-skill-install-book="${bridge.bookId}"]`).checked).toBe(true);
    expect(root.querySelector('[data-skill-install-books]')).toBeNull();
    expect(card('update').request(ADDRESS)).toBe(false);
  });

  it.each([
    ['请安装 https://github.com/Synthetic/Skills 里的校对技能', 'install'],
    ['帮我装一下这个 skill：github.com/Synthetic/Skills/tree/main/checks', 'install'],
    ['Please install the skill at https://github.com/Synthetic/Skills', 'install'],
    ['把https://github.com/Synthetic/Skills的技能装上，只用于《合成图书》', 'install'],
    ['怎么安装 https://github.com/Synthetic/Skills 里的技能？', 'ask'],
    ['https://github.com/Synthetic/Skills 这个技能好用吗', 'ask'],
    ['安装 https://github.com/Synthetic/Skills', 'ask'],
    ['https://github.com/Synthetic/Skills 这个仓库是做什么的？', null],
    ['https://github.com/Synthetic/install-skills 讲了什么', null],
    ['请安装校对技能', null],
    ['GitHub 上有哪些技能可以安装？', null],
  ] as const)('reads %s as %s without reading anything else', (sentence, wish) => {
    expect(readSkillInstallWish(sentence)).toBe(wish);
    expect(bridge.github.fetch).not.toHaveBeenCalled();
  });

  it('says that this AI7 does not read GitHub, and offers nothing that would', async () => {
    bridge.restart(false);
    const mounted = card();
    await find(ADDRESS);
    const sentence = words('[data-skill-install-notice="problem"]');
    expect(sentence).not.toBe('');
    expect(one(install('find')).disabled).toBe(true);
    expect(words('[data-skill-install-unavailable]')).toBe(sentence);
    mounted.available((await bridge.skillLibrary<'list'>({ action: 'list' })).github);
    expect(one(install('find')).disabled).toBe(true);
    expect(one('[data-skill-install-field="text"]').disabled).toBe(true);
    expect(rows()).toEqual(NOTHING);
  });

  it('saves a newer version only as an update that waits, without passing the use on to it', async () => {
    const { skillId } = await kept('checks/proofread', 'automatic');
    bridge.github.push({ ...FILES, 'checks/proofread/style.md': '体例二' }, SECOND);
    const mounted = card('update');
    expect(all('[data-skill-install-field="text"]')).toEqual([]);
    await mounted.checkUpdate(skillId);
    await settled();
    expect(one('[data-skill-preview]').dataset['skillRelation']).toBe('update');
    expect(all('[data-skill-install-use], [data-skill-install-action="install-use"]')).toEqual([]);
    expect(words(install('install'))).toBe('保存更新');
    await press(install('install'));
    expect(one('[data-skill-installed]').dataset['skillOutcome']).toBe('update-waiting');
    expect(await inspect(skillId)).toMatchObject({ openUpdates: 1, use: { state: 'active' }, origin: { commit: FIRST } });
  });
});

describe('知识库 › 技能库 (#1772 K3)', () => {
  const local = (name: string) => acquireSkillFiles({ source: `synthetic-folder/${name}`, files: [{ path: 'SKILL.md', bytes: Buffer.from(skill(name, `Synthetic ${name}.`)) }] });
  const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  let picked: ReturnType<typeof acquireSkillFiles> | null = null;
  function page(focusSkillId: string | null = null) {
    const api = {
      skillLibrary: bridge.skillLibrary, listBooks,
      inspectImportedSkills: async ({ revisionId, before }: { revisionId: string | null; before: string | null }) => plain(bridge.updates.inspect(revisionId, before)),
      // The system's own picker and the staging of what it read stay in main; what they answer is the real owner's disclosure.
      importSkillPackage: async (input: { kind: string } | { keep: string }) => picked === null ? null
        : 'keep' in input ? plain({ acquisition: bridge.skills.disclose(picked, input.keep), revision: bridge.skills.keep(picked) })
          : plain({ acquisition: bridge.skills.disclose(picked, randomUUID()), revision: null }),
      validateImportedSkill: async ({ revisionId }: { revisionId: string }) => plain(bridge.skills.validate(revisionId)),
      installImportedSkill: async ({ revisionId, previewDigest }: { revisionId: string; previewDigest: string }) => plain(bridge.skills.install(revisionId, previewDigest)),
    };
    return mountSkillLibrary({ root: root as unknown as HTMLElement, api: api as unknown as Parameters<typeof mountSkillLibrary>[0]['api'], setStatus, errorMessage, focusSkillId });
  }
  const entries = (): string[] => all('.skill-library-entry strong').map((name) => name.textContent);
  const entry = (name: string): string => `.skill-library-entry[data-skill-id="${all('.skill-library-entry').find((item) => item.querySelector('strong')!.textContent === name)!.dataset['skillId']!}"]`;
  beforeEach(() => { picked = null; });

  it('starts empty, and lists only what is kept, by state, name and Book', async () => {
    await page().load();
    expect(words('[data-skill-library-empty]')).toBe(SKILL_LIBRARY_EMPTY);
    expect([root.dataset['skillCount'], root.dataset['skillGithub']]).toEqual(['0', 'true']);
    await kept('checks/proofread', 'automatic');
    await kept('checks/citations');
    root.replaceChildren();
    await page().load();
    expect(entries().sort()).toEqual(['citations', 'proofread']);
    expect(one(entry('proofread')).dataset).toMatchObject({ skillUse: 'active', skillVerdict: 'compatible', skillOrigin: 'github' });
    expect(one(entry('citations')).dataset['skillUse']).toBe('never');
    expect(one(entry('proofread')).textContent).toContain('GitHub · synthetic/skills / checks/proofread');

    const filters = all('[data-skill-library-field="filter"] button');
    filters.find((choice) => choice.textContent === '使用中')!.click();
    await settled();
    expect(entries()).toEqual(['proofread']);
    filters.find((choice) => choice.textContent === '不能使用')!.click();
    await settled();
    expect(entries()).toEqual([]);
    expect(words('[data-skill-library-empty]')).toBe(SKILL_LIBRARY_FILTER_EMPTY);
    filters.find((choice) => choice.textContent === '全部')!.click();
    const bookSelect = one('[data-skill-library-field="book"]');
    bookSelect.value = bridge.bookId; bookSelect.dispatchEvent({ type: 'change', bubbles: true });
    await settled();
    expect(entries()).toEqual(['proofread']);
  });

  it('says kept is not in use, takes the use only from the editor, and stops it on 停用', async () => {
    const { skillId } = await kept('checks/proofread');
    await page(skillId).load();
    await settled();
    const detail = (): MiniElement => one('[data-skill-detail]');
    expect(detail().dataset).toMatchObject({ skillOwner: skillId, skillUse: 'never', skillOrigin: 'github' });
    expect(words('[data-skill-authorization]')).toBe('已保存，尚未启用：任务不会使用它。');
    expect(all('[data-skill-field="mode"], [data-skill-field="scope"]').map((radio) => radio.checked)).toEqual([false, false, false, false]);
    await press('[data-skill-action="opt-in"]');
    expect(statuses.at(-1)).toEqual(['请先选择使用方式和适用图书。', 'error']);
    expect((await inspect(skillId)).use.state).toBe('never');

    await tick('[data-skill-field="mode"][data-skill-value="manual"]');
    await tick('[data-skill-field="scope"][data-skill-value="books"]');
    await tick(`[data-skill-book="${bridge.bookId}"]`);
    await press('[data-skill-action="opt-in"]');
    expect(detail().dataset['skillUse']).toBe('active');
    expect(words('[data-skill-authorization]')).toBe('已启用：只在你开始任务时选中它才会使用，适用于指定的 1 本书。');
    expect(await inspect(skillId)).toMatchObject({ use: { state: 'active', mode: 'manual', scope: { kind: 'books', bookIds: [bridge.bookId] } } });
    expect(one(entry('proofread')).dataset['skillUse']).toBe('active');

    // 说明与资源: one of its own files, as text.
    await press('[data-skill-file="style.md"] [data-skill-action="read"]');
    expect(words('[data-skill-file-text="style.md"]')).toBe('体例一');

    await press('[data-skill-action="withdraw"]');
    expect(detail().dataset['skillUse']).toBe('withdrawn');
    expect(words('[data-skill-authorization]')).toBe('已停用：任务不会使用它，记录仍然保留。');
    expect((await bridge.skillLibrary<'task-options'>({ action: 'task-options', bookId: bridge.bookId, task: { kind: 'baseline-analysis' } })).skills).toEqual([]);
  });

  it('shows an enabling an earlier AI7 recorded as a hint that permits nothing', async () => {
    const first = bridge.skills.keep(local('legacy'));
    const validated = bridge.skills.validate(first.revisionId);
    const kept = bridge.skills.install(validated.revisionId, validated.previewDigest);
    bridge.skills.enable(kept.revisionId, bridge.bookId, kept.previewDigest);
    await page(first.skillId).load();
    await settled();
    expect(one('[data-skill-detail]').dataset).toMatchObject({ skillUse: 'never', skillOrigin: 'local' });
    expect(words('[data-skill-authorization]')).toBe('已保存，尚未启用：任务不会使用它。旧版本为图书登记的「已启用」不再生效。请在这里重新启用。');
    expect(words('[data-skill-use-form]')).toContain('旧版本登记过的图书（仅供参考，不代表已授权）：《合成图书》');
    expect((await bridge.skillLibrary<'task-options'>({ action: 'task-options', bookId: bridge.bookId, task: { kind: 'baseline-analysis' } })).skills).toEqual([]);
    // An editor reads no path of this machine, no record identity and no digest.
    collectTechnicalDisclosures(root as unknown as HTMLElement);
    expect(root.textContent).not.toContain('synthetic-folder');
    expectNoTechnicalText(root);
  });

  it('imports a package from this machine without enabling it, and says when what was picked is no Skill', async () => {
    await page().load();
    picked = local('imported');
    await press('[data-skill-action="import"]');
    expect(entries()).toEqual(['imported']);
    expect(one('[data-skill-detail]').dataset).toMatchObject({ skillUse: 'never', skillOrigin: 'local' });
    expect((await bridge.skillLibrary<'list'>({ action: 'list', filter: 'in-use' })).skills).toEqual([]);
    picked = acquireSkillFiles({ source: 'synthetic-folder/notes', files: [{ path: 'notes.md', bytes: Buffer.from('合成笔记') }] });
    await press('[data-skill-action="import-directory"]');
    expect(words('[data-skill-acquisition]')).toContain('不能保存');
    expect(entries()).toEqual(['imported']);
  });

  it('offers a Skill from GitHub its own 检查更新, and none where GitHub is not read', async () => {
    const { skillId } = await kept('checks/proofread', 'automatic');
    bridge.github.push({ ...FILES, 'checks/proofread/style.md': '体例二' }, SECOND);
    await page(skillId).load();
    await settled();
    await press('[data-skill-action="check-github-update"]');
    expect(one('.skill-library-update [data-skill-preview]').dataset['skillRelation']).toBe('update');
    await press(`.skill-library-update ${install('install')}`);
    expect(one('[data-skill-detail]').textContent).toContain('有 1 个更新待处理');
    expect(one('[data-skill-detail]').dataset['skillUse']).toBe('active');

    bridge.restart(false);
    root.replaceChildren();
    await page(skillId).load();
    await settled();
    expect(root.dataset['skillGithub']).toBe('false');
    expect(one('[data-skill-action="check-github-update"]').disabled).toBe(true);
    expect(one('.skill-library-install [data-skill-install-action="find"]').disabled).toBe(true);
    expect(words('.skill-library-install [data-skill-install-unavailable]')).not.toBe('');
  });
});

describe('the Skills of one task (#1772 K3)', () => {
  const changed = vi.fn();
  const chooser = () => createTaskSkillChoices({ api: { skillLibrary: bridge.skillLibrary }, bookId: bridge.bookId, changed });
  async function choose(field: ReturnType<typeof chooser>, skillId: string, value: string): Promise<void> {
    const select = (field.element as unknown as MiniElement).querySelector(`[data-task-skill-choice="${skillId}"]`)!;
    select.value = value; select.dispatchEvent({ type: 'change', bubbles: true });
  }

  it('sends nothing about Skills while the Book has none enabled', async () => {
    await kept('checks/citations');
    const field = chooser();
    expect(field.element.hidden).toBe(true);
    await field.refresh({ kind: 'baseline-analysis' });
    expect(field.element.dataset['taskSkills']).toBe('none');
    expect(field.element.textContent).toContain(TASK_SKILLS_NONE);
    expect(field.read()).toBeUndefined();
  });

  it('names a Skill for this task, leaves one out, and hands a reference file over only when ticked', async () => {
    const manual = await kept('checks/proofread', 'manual');
    const automatic = await kept('checks/citations', 'automatic');
    const field = chooser();
    const element = field.element as unknown as MiniElement;
    await field.refresh({ kind: 'review', categoryIds: ['style-and-format'] });
    expect(element.dataset['taskSkills']).toBe('ready');
    expect(element.querySelectorAll('[data-task-skill]').map((item) => [item.dataset['taskSkill'], item.dataset['taskSkillMode']]).sort()).toEqual([[automatic.skillId, 'automatic'], [manual.skillId, 'manual']].sort());
    // A Skill used only when named cannot be left out: it is not used unless the editor says so.
    expect(element.querySelectorAll(`[data-task-skill-choice="${manual.skillId}"] option`).map((option) => option.value)).toEqual(['', 'use']);
    expect(field.read()).toEqual({ requestedSkillIds: [], excludedSkillIds: [] });
    expect(element.querySelectorAll('[data-task-skill-reference]')).toEqual([]);

    await choose(field, manual.skillId, 'use');
    await choose(field, automatic.skillId, 'skip');
    expect(field.read()).toEqual({ requestedSkillIds: [manual.skillId], excludedSkillIds: [automatic.skillId] });
    const reference = element.querySelector('[data-task-skill-reference="style.md"]')!;
    reference.checked = true; reference.dispatchEvent({ type: 'change', bubbles: true });
    expect(field.read()).toEqual({ requestedSkillIds: [manual.skillId], excludedSkillIds: [automatic.skillId], references: [{ skillId: manual.skillId, path: 'style.md' }] });
    expect(changed).toHaveBeenCalledTimes(3);

    // What stays offered keeps its choice; what the editor stopped in the library is no longer asked for.
    await bridge.skillLibrary<'withdraw'>({ action: 'withdraw', skillId: manual.skillId });
    await field.refresh({ kind: 'review', categoryIds: ['style-and-format'] });
    expect(field.read()).toEqual({ requestedSkillIds: [], excludedSkillIds: [automatic.skillId] });
  });

  it('shows the limit of a category beside the choices, and a refused plan as a problem', async () => {
    const { skillId } = await kept('checks/citations', 'manual');
    bridge.launch = { live: null, operationalScope: 'development-ci', policy: { providerProcessing: { subAgents: {} } } } as unknown as LaunchBinding;
    const field = chooser();
    const element = field.element as unknown as MiniElement;
    await field.refresh({ kind: 'review', categoryIds: ['typos-and-usage', 'style-and-format'] });
    expect(element.dataset['taskSkills']).toBe('ready');
    expect(element.querySelector('[data-task-skills-message]')!.textContent).toContain('错别字与规范用语');
    expect(element.querySelectorAll('[data-task-skill]')).toHaveLength(1);

    const limit = { skills: 4, characters: 8192 };
    const mixed: TaskSkillsPreview = { problem: null, limit, tasks: [
      { categoryId: 'typos-and-usage', usable: false, selected: [], characters: 0 },
      { categoryId: 'style-and-format', usable: true, selected: [{ skillId, name: 'citations', requested: true, references: [] }], characters: 120 },
      // The review's own closing summary is no category the editor chose: nothing is said of it.
      { categoryId: 'run-synthesis', usable: false, selected: [], characters: 0 },
    ] } as unknown as TaskSkillsPreview;
    const label = (categoryId: string): string | null => categoryId === 'typos-and-usage' ? '错别字与规范用语' : categoryId === 'style-and-format' ? '体例与格式' : null;
    field.showPreview(mixed, label);
    expect(element.querySelector('[data-task-skills-preview]')!.dataset['taskSkillsPreview']).toBe('ready');
    expect(element.querySelectorAll('[data-task-skills-preview] p').map((line) => line.textContent)).toEqual(['技能：错别字与规范用语：这项任务不能使用技能。', '技能：体例与格式：citations（你指定），共 120 字。']);

    const refused = { problem: { code: 'TASK_SKILLS_UNAVAILABLE', message: '本次任务不能使用技能。' }, limit, tasks: [] } as unknown as TaskSkillsPreview;
    field.showPreview(refused);
    const problem = element.querySelector('[data-task-skills-preview]')!;
    expect([problem.dataset['taskSkillsPreview'], problem.getAttribute('role')]).toEqual(['problem', 'alert']);
    expect(problem.textContent).toBe(taskSkillPreviewLines(refused, label)[0]);
    expect(problem.textContent).not.toContain('citations');
    // A choice made after the plan was shown takes that plan off the screen.
    await choose(field, skillId, 'use');
    expect(element.querySelector('[data-task-skills-preview]')).toBeNull();

    bridge.launch = { live: null, operationalScope: 'ordinary-production', policy: { operationalScope: 'ordinary-production', providerProcessing: { bindingState: 'setup-required' } } } as unknown as LaunchBinding;
    await field.refresh({ kind: 'baseline-analysis' });
    expect(element.dataset['taskSkills']).toBe('unavailable');
    expect(element.querySelector('[data-task-skills-message]')!.textContent).toContain('还没有配置模型服务');
    expect(field.read()).toBeUndefined();
  });
});
