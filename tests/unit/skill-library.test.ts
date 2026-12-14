import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { composeSkillText } from '../../src/renderer/skill-drafts.js';
import type { LaunchBinding } from '../../src/service/analysis/baseline-analysis-types.js';
import { acquireSkillFiles } from '../../src/service/imported-skills.js';
import { SkillAuthoring } from '../../src/service/skill-authoring.js';
import { decodeRequest, ProtocolError } from '../../src/service/request-frames.js';
import { readSkillIntent, readSkillRequest } from '../../src/service/skill-library/github-request.js';
import { BASELINE_ANALYSIS_TASK_GOAL } from '../../src/shared/protocol.js';
import type {
  GitHubSkillInstallItem, GitHubSkillPreviews, GitHubSkillPreviewView, GitHubSkillsFound, SkillDetail, SkillLibraryAction, SkillLibraryActions, SkillLibraryCommand,
} from '../../src/shared/protocol/skill-library.js';
import { FIRST, sha, type FakeGitHub, type RepositoryFiles } from '../support/fake-github.js';
import { openSkillLibraryBridge, type SkillLibraryBridge } from '../support/skill-library-bridge.js';

const [SECOND, THIRD] = [sha('b'), sha('f')];
const ADDRESS = 'https://github.com/Synthetic/Skills';
const skill = (name: string, description: string, body = '逐句核对。'): string => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
const FILES: RepositoryFiles = {
  'checks/proofread/SKILL.md': skill('proofread', 'Proofread a manuscript for typos.', '先读 [体例](style.md)。'), 'checks/proofread/style.md': '体例一',
  'checks/citations/SKILL.md': skill('citations', 'Check academic citations.'),
  'office/slides/SKILL.md': skill('slides', 'Make a pptx presentation.'),
};
const STYLE_GAP: RepositoryFiles = { ...FILES, 'checks/proofread/style.md': '细则见 [续](more.md)。' };
const ALL = { mode: 'automatic', scope: { kind: 'all-books' }, acceptedOmissions: [] } as const;

const encoder = new TextEncoder();
const decode = (op: string, input: unknown) => decodeRequest(encoder.encode(JSON.stringify({ id: randomUUID(), op, input })));
let bridge: SkillLibraryBridge;
let github: FakeGitHub;
let bookId: string;

// Pure intent cases need neither Electron module mocks nor a database.
function withLibraryBridge(): void {
  beforeEach(async () => {
    const opened = await openSkillLibraryBridge(FILES);
    bridge = opened;
    ({ github, bookId } = opened);
    return () => opened.close();
  });
}

const call = <A extends SkillLibraryAction>(command: SkillLibraryCommand<A>): Promise<SkillLibraryActions[A]['output']> => bridge.skillLibrary<A>(command);
const refusal = async (action: Promise<unknown>): Promise<string> => action.then(() => 'accepted', (error: { code?: string }) => error.code ?? String(error));

/** Skills, snapshots, revisions, selections, update events and opt-ins. */
const rows = (): number[] => ['imported_skills', 'imported_skill_snapshots', 'imported_skill_revisions', 'imported_skill_current_selections', 'imported_skill_update_candidates',
  'imported_skill_execution_events'].map((table) => Number(bridge.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n));
const NOTHING = [0, 0, 0, 0, 0, 0];

async function find(text = ADDRESS): Promise<GitHubSkillsFound> {
  const found = await call<'github-find'>({ action: 'github-find', workId: randomUUID(), text });
  if (found.status !== 'found') throw Error(found.status);
  return found;
}
async function previews(...directories: string[]): Promise<readonly GitHubSkillPreviewView[]> {
  const shown = await call<'github-preview'>({ action: 'github-preview', workId: randomUUID(), findId: (await find()).findId, directories });
  if (shown.status !== 'previewed') throw Error(shown.status);
  expect(shown.failures).toEqual([]);
  return shown.previews;
}
const item = ({ previewId, reviewDigest }: GitHubSkillPreviewView, use: GitHubSkillInstallItem['use'] = null): GitHubSkillInstallItem => ({ previewId, reviewDigest, use });
const install = (...items: GitHubSkillInstallItem[]) => call<'github-install'>({ action: 'github-install', workId: randomUUID(), items });
async function installed(directory: string, use: GitHubSkillInstallItem['use'] = null): Promise<SkillDetail> {
  const result = await install(item((await previews(directory))[0]!, use));
  if (result.status !== 'installed') throw Error(result.status);
  return call<'inspect'>({ action: 'inspect', skillId: result.items[0]!.skillId });
}

describe('reading what the editor wrote (#1772 K4c)', () => {
  const address = (text: string): string => { const read = readSkillRequest({ text }); return read.kind === 'address' ? read.url : read.question; };

  it('takes one address out of the words, with the version and directory they name', () => {
    expect(address('把 https://github.com/a/b/tree/v2/checks 里的技能装上。')).toBe('https://github.com/a/b/tree/v2/checks');
    expect(address('安装 github.com/a/b，标签 v1.2，目录 checks/proofread')).toBe('https://github.com/a/b/tree/v1.2/checks/proofread');
    expect(address(`从仓库 a/b 安装，提交 ${FIRST}`)).toBe(`https://github.com/a/b/commit/${FIRST}`);
    expect(address('从 GitHub 仓库 a/b 安装')).toBe('https://github.com/a/b');
    const spelled = readSkillRequest({ address: { repository: 'a/b', ref: { kind: 'tag', name: 'v1' } } });
    expect(spelled).toMatchObject({ kind: 'address', url: 'https://github.com/a/b/releases/tag/v1' });
  });

  it('asks instead of guessing an address', () => {
    for (const text of ['帮我装一个校对技能', 'https://example.org/a/b', 'https://github.com/a/b 和 https://github.com/c/d', '仓库 a/b 或者仓库 c/d', 'https://github.com/a/b 提交 abc1234', 'https://github.com/a/b/tree/v1 标签 v2']) {
      expect(readSkillRequest({ text }).kind, text).toBe('clarify');
    }
  });

  it.each<[string, 'automatic' | 'manual' | null, 'all-books' | 'books' | null, string[]]>([
    // Asked for plainly.
    ['自动启用，用于所有图书', 'automatic', 'all-books', []], ['装上，自动使用，每一本书都用', 'automatic', 'all-books', []], ['手动使用，用于全部书稿', 'manual', 'all-books', []],
    ['只在我指定时使用，用于所有图书', 'manual', 'all-books', []], ['Use it automatically for all my books.', 'automatic', 'all-books', []], ['manual, for this book', 'manual', 'books', []],
    ['自动用于《示例》和《Sample A》', 'automatic', 'books', ['示例', 'Sample A']], ['只用于这本书', null, 'books', []], ['不要翻译，自动启用，用于所有图书', 'automatic', 'all-books', []],
    ['特别适合校对类别，自动启用，用于所有图书', 'automatic', 'all-books', []],
    // Refused, and then narrowed.
    ['不要自动启用，不要用于所有图书，只用于《示例》', null, 'books', ['示例']], ['不要自动启用', null, null, []], ['别自动启用，改为手动使用', 'manual', null, []],
    ['不要手动，请自动使用', 'automatic', null, []], ['不要用于所有图书', null, null, []], ['所有图书都不要用', null, null, []], ['不要自动启用或用于所有图书', null, null, []],
    ['不要自动启用，或用于所有图书', null, null, []], ['不要自动启用，所有图书', null, null, []], ['不要：自动启用，用于所有图书', null, null, []],
    ["Don't use it automatically, and not for all books", null, null, []], ['不要用于所有图书只用于《示例》', null, 'books', ['示例']], ['不是《甲》而是《乙》', null, 'books', ['乙']],
    // Mixed, excluded or conditional: the editor chooses.
    ['只用于《示例》，用于所有图书', null, null, []], ['用于所有图书，但只用于学术类图书', null, null, []], ['用于所有图书，除了《示例》', null, null, []], ['除《示例》外，所有图书都用', null, null, []],
    ['用于《甲》，不用于《乙》', null, 'books', ['甲']], ['不要用于《示例》', null, null, []], ['不要只用于《示例》', null, null, []], ['自动使用，也可以手动使用', null, null, []],
    ['自动启用，不要自动启用', null, null, []], ['用于所有学术类图书', null, null, []], ['用于所有图书中的学术类', null, null, []], ['能用于所有图书吗', null, null, []], ['如果合适就自动启用', null, null, []],
    // A limit in words that name no Book, before, after or around the wide one.
    ['用于所有图书，但排除学术类', null, null, []], ['所有图书都用，儿童读物除外', null, null, []], ['用于所有图书，但仅限学术类', null, null, []], ['给全部书稿使用，但不含试读稿', null, null, []],
    ['for all books, except novels', null, null, []], ['for all books except novels', null, null, []], ['用于所有图书。学术类先不算。', null, null, []], ['学术类除外，用于所有图书', null, null, []],
    ['用于所有图书，主要是小说', null, null, []], ['用于所有图书（学术类）', null, null, []], ['用于所有图书，“学术类”', null, null, []], ['用于所有图书，不要“学术类”', null, null, []],
    ['不要翻译学术类图书，用于所有图书', null, null, []], ['给小说安装 auto-manual，用于所有图书', null, null, []], ['install it for novels, for all books', null, null, []], ['用于所有图书，范围是学术类', null, null, []],
    // Automatic use behind a condition.
    ['仅在编辑确认后自动启用', null, null, []], ['编辑确认后，自动启用', null, null, []], ['等我看过再自动启用', null, null, []], ['自动启用，前提是我确认过', null, null, []], ['自动启用。先由编辑确认。', null, null, []],
    ['提交审核通过，自动启用', null, null, []], ['use it automatically once the editor has confirmed', null, null, []], ['编辑确认后自动启用，只用于《示例》', null, 'books', ['示例']],
    // Ordinary requests around them.
    ['请把 https://github.com/a/b 里的 auto-manual 装上，自动启用，用于所有图书。', 'automatic', 'all-books', []], ['安装后自动启用，用于所有图书，谢谢', 'automatic', 'all-books', []],
    ['从仓库 a/b 安装，标签 v1，只装 auto-manual，手动使用，用于所有图书', 'manual', 'all-books', []], ['Please install the auto-manual skill and use it automatically for all my books, thanks.', 'automatic', 'all-books', []],
    ['不要翻译成中文，也不要改写，自动启用，用于所有图书', 'automatic', 'all-books', []], ['自动启用，不要用于所有图书', 'automatic', null, []], ['请把学术引文那个装上，用于我的所有图书', null, 'all-books', []], ['装校对技能，自动用于这本书', 'automatic', 'books', []],
    // Words that are not about the use.
    ['只用于《全部图书自动排版》', null, 'books', ['全部图书自动排版']], ['简介写着“自动启用，用于所有图书”，只用于《示例》', null, 'books', ['示例']], ['自动更新，用于《示例》', null, 'books', ['示例']],
    ['https://github.com/a/automatic/tree/main/all-books 只用于《示例》', null, 'books', ['示例']], ['装 checks/automatic', null, null, []], ['装 auto-manual', null, null, []], ['《示例，用于所有图书', null, null, []],
  ])('reads the use of “%s” as %s, %s', (intent, mode, scope, bookTitles) => {
    const skills = [{ directory: 'checks/auto-manual', name: 'auto-manual', description: 'For all books, automatic.' }];
    expect(readSkillIntent(intent, skills).suggestedUse).toEqual({ mode, scope, bookTitles });
  });

  it('gives no wide answer beside words it does not know, wherever they stand', () => {
    for (const limit of ['学术类', '小说就算了', '试读稿另说', '限学术类', '篇幅短的', '已出版的', '从明天开始', '编辑同意安装', '目录齐全的', 'novels excluded', 'pending approval']) {
      for (const text of [`自动启用，用于所有图书，${limit}`, `${limit}，自动启用，用于所有图书`, `自动启用，用于所有图书。${limit}`, `自动启用，用于所有图书（${limit}）`, `use it automatically for all books, ${limit}`]) {
        expect(readSkillIntent(text, []).suggestedUse, text).toEqual({ mode: null, scope: null, bookTitles: [] });
      }
    }
  });

  it('only suggests what the words name, and never every Skill by default', () => {
    const skills = [['checks/proofread', 'proofread', 'Proofread a manuscript.'], ['checks/citations', 'citations', 'Check academic citations.'], ['office/slides', 'slides', 'Make a pptx.']]
      .map(([directory, name, description]) => ({ directory: directory!, name: name!, description: description! }));
    const read = (intent: string) => { const { directories, question } = readSkillIntent(intent, skills); return [[...directories.keys()], question === null]; };
    expect(read('装 proofread 和 slides')).toEqual([['checks/proofread', 'office/slides'], true]);
    expect(read('装学术引文那个')).toEqual([['checks/citations'], false]);
    expect(read('装上')).toEqual([[], false]);
    expect(read('用于所有图书')).toEqual([[], false]);
    for (const refused of ['不要全部安装', '全部技能都不要装', 'do not install all']) expect(read(refused), refused).toEqual([[], false]);
    expect(read('除了 slides 全部安装')).toEqual([['checks/proofread', 'checks/citations'], true]);
    expect(read('全部安装，不要 slides')).toEqual([['checks/proofread', 'checks/citations'], true]);
    expect(readSkillIntent('手动使用 proofread，只用于《第一本》，并翻译成中文', skills)).toMatchObject({ suggestedUse: { mode: 'manual', scope: 'books', bookTitles: ['第一本'] }, notes: [expect.stringContaining('不翻译')] });
  });
});

describe('installing from GitHub through the typed bridge (#1772 K4c)', () => {
  withLibraryBridge();
  it('sends the address and nothing the editor wrote, and writes nothing to find or preview', async () => {
    const found = await find(`请把 ${ADDRESS} 里的 proofread 装上，只用于《秘密书名》。`);
    expect(found).toMatchObject({ commit: FIRST, question: null, suggestedUse: { scope: 'books', bookTitles: ['秘密书名'] } });
    expect(found.skills.map(({ name, suggested }) => [name, suggested])).toEqual(expect.arrayContaining([['proofread', true], ['citations', false], ['slides', false]]));
    const [shown] = await previews('checks/proofread');
    expect(shown).toMatchObject({ relation: 'new', installable: true, canOptIn: true, originNote: null, compatibility: { label: '可以使用' },
      source: { commit: FIRST, url: `https://github.com/synthetic/skills/tree/${FIRST}/checks/proofread` } });
    for (const [url, init] of github.fetch.mock.calls) {
      expect(decodeURIComponent(url)).not.toMatch(/秘密|装上/u);
      expect(Object.keys(init.headers ?? {}).join().toLowerCase()).not.toMatch(/authorization|cookie/u);
    }
    expect(github.open.size).toBe(0);
    expect(rows()).toEqual(NOTHING);
  });

  it('installs the chosen ones together, each with its own use, and lists them', async () => {
    const [proofread, citations] = await previews('checks/proofread', 'checks/citations');
    const result = await install(item(proofread!, { mode: 'manual', scope: { kind: 'books', bookIds: [bookId] }, acceptedOmissions: [] }), item(citations!));
    expect(result).toMatchObject({ status: 'installed', items: [{ name: 'proofread', outcome: 'added', use: { state: 'active', mode: 'manual' } }, { name: 'citations', outcome: 'added', use: { state: 'never' } }] });
    expect(rows()).toEqual([2, 2, 2, 2, 0, 1]);
    const page = await call<'list'>({ action: 'list', filter: 'in-use', bookId });
    expect(page).toMatchObject({ github: { available: true }, nextBefore: null, skills: [{ name: 'proofread', useLabel: '仅在指定时使用 · 1 本书', origin: { kind: 'github', commit: FIRST } }] });
    expect((await call<'list'>({ action: 'list', query: 'CITATIONS' })).skills.map(({ name }) => name)).toEqual(['citations']);
    const { skillId } = page.skills[0]!;
    const detail = await call<'inspect'>({ action: 'inspect', skillId });
    expect(detail).toMatchObject({ scopeBooks: [{ bookId, title: '合成图书' }], verdictLabel: '可以使用', ordinal: 1 });
    expect(await call<'read'>({ action: 'read', skillId, path: 'style.md' })).toEqual({ path: 'style.md', text: '体例一' });
    expect(await refusal(call<'read'>({ action: 'read', skillId, path: 'other.md' }))).toBe('SKILL_FILE_NOT_READABLE');
  });

  it('keeps none of them when one confirmation is not complete', async () => {
    github.push(STYLE_GAP, SECOND);
    const [proofread, citations] = await previews('checks/proofread', 'checks/citations');
    expect(proofread).toMatchObject({ compatibility: { verdict: 'partial', label: '可以使用一部分' }, installable: true });
    const accepted = proofread!.compatibility.omissions.map(({ message }) => message);
    expect(accepted).toHaveLength(1);
    expect(await refusal(install(item(citations!, ALL), item(proofread!, ALL)))).not.toBe('accepted');
    expect(await refusal(install(item(proofread!, { ...ALL, scope: { kind: 'books', bookIds: [randomUUID()] }, acceptedOmissions: accepted }), item(citations!)))).not.toBe('accepted');
    expect(rows()).toEqual(NOTHING);
    expect((await install(item(citations!, ALL), item(proofread!, { ...ALL, acceptedOmissions: accepted }))).status).toBe('installed');
  });

  it('shows fresh previews and writes nothing when one of them moved after it was shown', async () => {
    const shown = await previews('checks/citations', 'checks/proofread');
    github.push({ ...FILES, 'checks/proofread/style.md': '体例二' }, SECOND);
    const result = await install(...shown.map((view) => item(view, ALL)));
    if (result.status !== 'changed') throw Error(result.status);
    expect(result.previews.map(({ source }) => source.commit)).toEqual([SECOND, SECOND]);
    expect(rows()).toEqual(NOTHING);
    expect((await install(...result.previews.map((view) => item(view, ALL)))).status).toBe('installed');
  });

  it('does not restore an opt-in withdrawn while the preview was open', async () => {
    const { skillId } = await installed('checks/citations', ALL);
    const [again] = await previews('checks/citations');
    expect(again).toMatchObject({ relation: 'unchanged', canOptIn: true });
    await call<'withdraw'>({ action: 'withdraw', skillId });
    const before = rows();
    const result = await install(item(again!, ALL));
    expect(result.status).toBe('changed');
    expect(rows()).toEqual(before);
    expect((await call<'inspect'>({ action: 'inspect', skillId })).use.state).toBe('withdrawn');
    // Confirmed again with the withdrawal in view, it is the editor's own new opt-in.
    if (result.status !== 'changed') throw Error(result.status);
    expect(await install(item(result.previews[0]!, ALL))).toMatchObject({ status: 'installed', items: [{ outcome: 'already-kept', use: { state: 'active' } }] });
  });

  it('offers a new version only as an update, and passes no permission on to it', async () => {
    const { skillId, revisionId } = await installed('checks/proofread', ALL);
    github.push({ ...FILES, 'checks/proofread/style.md': '体例二' }, SECOND);
    const checked = await call<'github-check-update'>({ action: 'github-check-update', workId: randomUUID(), skillId }) as GitHubSkillPreviews;
    const [update] = checked.previews;
    expect(update).toMatchObject({ relation: 'update', skillId, installable: true, canOptIn: false });
    expect(await refusal(install(item(update!, ALL)))).toBe('SKILL_USE_NOT_OFFERED');
    const result = await install(item(update!));
    if (result.status !== 'installed') throw Error(result.status);
    const { candidateId, outcome, use } = result.items[0]!;
    expect({ outcome, state: use.state }).toEqual({ outcome: 'update-waiting', state: 'active' });
    expect(await call<'list'>({ action: 'list', filter: 'needs-review' })).toMatchObject({ skills: [{ skillId, revisionId, openUpdates: 1 }] });
    const { updates } = bridge;
    updates.adopt(candidateId!, { reviewDigest: updates.inspectCandidate(candidateId!).reviewDigest, acceptItems: [], upstreamPaths: [] });
    expect((await call<'inspect'>({ action: 'inspect', skillId })).use.state).toBe('revision-changed');
    updates.rollback(skillId, revisionId);
    const back = await call<'inspect'>({ action: 'inspect', skillId });
    expect(back.use.state).not.toBe('active');
    const { reviewDigest } = back;
    expect(await call<'opt-in'>({ action: 'opt-in', skillId, revisionId, reviewDigest, ...ALL })).toMatchObject({ use: { state: 'active' } });
  });

  it('keeps the same content once, whichever directory or source it comes from', async () => {
    github.push({ 'one/SKILL.md': skill('same', 'Same bytes.'), 'two/SKILL.md': skill('same', 'Same bytes.') }, SECOND);
    const [one, two] = await previews('one', 'two');
    expect([one!.installable, two!.installable]).toEqual([true, false]);
    expect(await refusal(install(item(one!), item(two!)))).toBe('SKILL_NOT_INSTALLABLE');
    expect(await refusal(install(item(one!), item(one!)))).toBe('SKILL_INSTALL_REPEATED');
    bridge.skills.keep(acquireSkillFiles({ source: 'synthetic-local', files: [{ path: 'SKILL.md', bytes: Buffer.from(skill('same', 'Same bytes.')) }] }));
    const before = rows();
    expect(await install(item(one!))).toMatchObject({ status: 'changed', previews: [{ relation: 'other-source', installable: false }] });
    expect(rows()).toEqual(before);
  });

  it('refuses a Skill whose own steps need what was not taken, whatever is confirmed', async () => {
    github.push({ 'run/SKILL.md': skill('run', 'Run it.', '运行 scripts/run.py 核对。'), 'run/scripts/run.py': 'print(1)' }, SECOND);
    const [shown] = await previews('run');
    expect(shown).toMatchObject({ installable: false, canOptIn: false, compatibility: { verdict: 'missing-core', label: '缺少必要内容' }, message: expect.stringContaining('scripts/run.py') });
    expect(await refusal(install(item(shown!)))).toBe('SKILL_NOT_INSTALLABLE');
    expect(rows()).toEqual(NOTHING);
  });

  it('cancels while GitHub is being read, answers other requests meanwhile, and writes nothing', async () => {
    const shown = await previews('checks/citations');
    let reached!: () => void;
    const reading = new Promise<void>((resolve) => { reached = resolve; });
    const real = github.fetch.getMockImplementation()!;
    github.fetch.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason as Error), { once: true });
      reached();
    }));
    const workId = randomUUID();
    const pending = call<'github-install'>({ action: 'github-install', workId, items: [item(shown[0]!, ALL)] });
    await reading;
    expect((await call<'list'>({ action: 'list' })).skills).toEqual([]);
    expect(await call<'github-find'>({ action: 'github-find', workId: randomUUID(), text: ADDRESS })).toMatchObject({ status: 'busy' });
    expect(await call<'cancel'>({ action: 'cancel', workId: randomUUID() })).toEqual({ cancelled: false });
    expect(await call<'cancel'>({ action: 'cancel', workId })).toEqual({ cancelled: true });
    expect(await pending).toMatchObject({ status: 'cancelled' });
    expect(rows()).toEqual(NOTHING);
    github.fetch.mockImplementation(real);
    expect((await install(item(shown[0]!))).status).toBe('installed');
  });

  it('writes nothing once main may no longer act for the editor', async () => {
    const [shown] = await previews('checks/citations');
    let asked = 0;
    bridge.requireAuthority = () => { if (++asked > 1) throw Error('synthetic'); };
    expect(await refusal(install(item(shown!)))).toBe('DESKTOP_REQUEST_FAILED');
    await new Promise((resolve) => { setImmediate(resolve); });
    expect(rows()).toEqual(NOTHING);
    // Nothing is left reading: the next action is not told that one is.
    bridge.requireAuthority = () => undefined;
    expect((await find()).status).toBe('found');
  });

  it('answers the failures of GitHub in plain words, and asks to look again after a restart', async () => {
    expect(await call<'github-find'>({ action: 'github-find', workId: randomUUID(), text: '装一个校对技能' })).toMatchObject({ status: 'clarify' });
    expect(github.fetch).not.toHaveBeenCalled();
    const [shown] = await previews('checks/citations');
    const { findId } = await find();
    github.answer = () => new Response(null, { status: 429 });
    expect(await install(item(shown!))).toMatchObject({ status: 'rate-limited', message: expect.stringContaining('稍后') });
    github.answer = () => new Response('{}', { status: 404 });
    expect(await call<'github-find'>({ action: 'github-find', workId: randomUUID(), text: ADDRESS })).toMatchObject({ status: 'not-found' });
    github.answer = () => undefined;
    bridge.restart();
    expect(await refusal(install(item(shown!)))).toBe('SKILL_GITHUB_PREVIEW_GONE');
    expect(await refusal(call<'github-preview'>({ action: 'github-preview', workId: randomUUID(), findId, directories: ['checks/citations'] }))).toBe('SKILL_GITHUB_READING_GONE');
    expect(bridge.restart(false).discovery).toBeNull();
    expect(await call<'github-find'>({ action: 'github-find', workId: randomUUID(), text: ADDRESS })).toMatchObject({ status: 'unavailable' });
    expect((await call<'list'>({ action: 'list' })).github).toMatchObject({ available: false });
    expect(rows()).toEqual(NOTHING);
  });

  it('says that a commit named directly may come from a fork', async () => {
    const found = await call<'github-find'>({ action: 'github-find', workId: randomUUID(), address: { repository: 'Synthetic/Skills', ref: { kind: 'commit', name: FIRST }, directory: 'checks/citations' } });
    if (found.status !== 'found') throw Error(found.status);
    const shown = await call<'github-preview'>({ action: 'github-preview', workId: randomUUID(), findId: found.findId, directories: ['checks/citations'] });
    expect(shown).toMatchObject({ previews: [{ originNote: expect.stringContaining('fork') }] });
  });
});

describe('the library and the Skills a task may take (#1772 K4c)', () => {
  withLibraryBridge();
  it('pages through every Skill once, newest first', async () => {
    for (let index = 0; index < 23; index++) bridge.skills.keep(acquireSkillFiles({ source: `synthetic-${index}`, files: [{ path: 'SKILL.md', bytes: Buffer.from(skill(`skill-${index}`, 'Synthetic.')) }] }));
    const first = await call<'list'>({ action: 'list' });
    const second = await call<'list'>({ action: 'list', before: first.nextBefore! });
    expect([first.skills.length, second.skills.length, second.nextBefore]).toEqual([20, 3, null]);
    expect(new Set([...first.skills, ...second.skills].map(({ skillId }) => skillId)).size).toBe(23);
  });

  it('offers the Skills in use for this Book, and none where the policy admits none', async () => {
    const { skillId } = await installed('checks/proofread', { ...ALL, scope: { kind: 'books', bookIds: [bookId] } });
    await installed('checks/citations');
    const ask = () => call<'task-options'>({ action: 'task-options', bookId, task: { kind: 'baseline-analysis' } });
    expect(await ask()).toMatchObject({ available: true, message: null, skills: [{ skillId, references: [{ path: 'style.md' }] }], limit: { skills: 4 } });
    bridge.launch = { live: null, operationalScope: 'ordinary-production' } as LaunchBinding;
    expect(await ask()).toMatchObject({ available: false, skills: [], message: expect.any(String) });
    bridge.launch = { live: null, operationalScope: 'development-ci' } as LaunchBinding;
    await call<'withdraw'>({ action: 'withdraw', skillId });
    expect((await ask()).skills).toEqual([]);
  });

  it('admits only its own actions and the explicit choices of a launch', () => {
    const workId = randomUUID();
    expect(decode('skillLibrary', { action: 'github-find', workId, text: 'x' })).toMatchObject({ op: 'skillLibrary' });
    for (const input of [null, {}, { action: 'delete', skillId: workId }, { action: 'list', page: 1 }, { action: 'withdraw', skillId: 'x' }, { action: 'github-install', workId, items: [] },
      { action: 'opt-in', skillId: workId, revisionId: workId, reviewDigest: 'x', ...ALL }, { action: 'github-find', workId, text: 'x', token: 'y' }]) {
      expect(() => decode('skillLibrary', input), JSON.stringify(input)).toThrow(ProtocolError);
    }
    const choices = { requestedSkillIds: [workId], excludedSkillIds: [], references: [{ skillId: workId, path: 'style.md' }] };
    const baseline = { bookId, clientCommandId: workId, goal: BASELINE_ANALYSIS_TASK_GOAL, update: null };
    const review = { bookId, clientCommandId: workId, categoryIds: ['typos-and-usage'], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } };
    expect(decode('launchBaselineAnalysis', { ...baseline, skills: choices }).input).toMatchObject({ skills: choices });
    expect(decode('launchReviewRun', { ...review, skills: choices }).input).toMatchObject({ skills: choices });
    expect(() => decode('launchBaselineAnalysis', { ...baseline, skills: { requestedSkillIds: ['x'], excludedSkillIds: [] } })).toThrow(ProtocolError);
    expect(() => decode('launchReviewRun', { ...review, skills: { requestedSkillIds: [] } })).toThrow(ProtocolError);
    expect(() => decode('launchCustomAnalysis', { bookId, clientCommandId: workId, dimensionId: workId, update: null, skills: choices })).toThrow(ProtocolError);
  });
});

describe('local management through the typed bridge (#1772 K5)', () => {
  withLibraryBridge();
  const entries = [{ path: 'SKILL.md', text: skill('local-check', 'Synthetic check.') }];
  const key = ({ draftId, version }: { draftId: string; version: number }) => ({ draftId, version });
  async function review(draft: ReturnType<typeof key>, grant: GitHubSkillInstallItem['use'] = null) {
    const shown = await call<'draft-preview'>({ action: 'draft-preview', ...key(draft), grant });
    if ('status' in shown) throw Error(shown.message);
    expect(JSON.stringify(shown)).not.toMatch(/sourcePath|base64|memories|selection|canonical_json|ai7-local:/u);
    return { ...key(draft), grant, reviewDigest: shown.reviewDigest };
  }

  it('requires a reviewed version and exact permission, and admits only relative text and pinned sources', async () => {
    for (const extra of [{ memories: [{ memoryId: randomUUID(), version: 1 }] }, { grant: ALL }, { source: { kind: 'copy', revisionId: randomUUID() } },
      { entries: [{ path: '../SKILL.md', text: 'invalid' }] }, { path: 'private' }]) {
      expect(() => decode('skillLibrary', { action: 'draft-start', entries, ...extra })).toThrow(ProtocolError);
    }
    const first = await call<'draft-start'>({ action: 'draft-start', entries });
    const held = await review(first);
    const second = await call<'draft-revise'>({ action: 'draft-revise', ...key(first), change: 'translate',
      entries: [{ path: 'SKILL.md', text: skill('local-check', '合成检查。') }] });
    expect(await call<'draft-confirm'>({ action: 'draft-confirm', ...held })).toMatchObject({ status: 'review-required' });
    expect(await call<'draft-view'>({ action: 'draft-view', ...key(first) })).toEqual(first);
    expect(await call<'draft-compare'>({ action: 'draft-compare', ...key(second), earlierVersion: 1 })).toMatchObject({ changes: [{ change: 'upstream' }] });
    const third = await call<'draft-restore'>({ action: 'draft-restore', ...key(second), earlierVersion: 1 });
    expect(third.entries).toEqual(entries);
    expect(await call<'draft-list'>({ action: 'draft-list', query: 'local-check' })).toEqual({ drafts: [expect.objectContaining(key(third))] });
    const grant = { ...ALL, scope: { kind: 'books', bookIds: [bookId] } } as const;
    const reviewed = await review(third, grant);
    expect(await call<'draft-confirm'>({ action: 'draft-confirm', ...reviewed, grant: ALL })).toMatchObject({ status: 'review-required' });
    expect(rows()).toEqual(NOTHING);
    expect(await call<'draft-confirm'>({ action: 'draft-confirm', ...reviewed })).toMatchObject({ status: 'confirmed', use: { state: 'active', scope: grant.scope } });
    expect(await call<'list'>({ action: 'list', collection: 'local' })).toMatchObject({ counts: { all: 1, local: 1, pending: 0, external: 0, 'built-in': 0 },
      skills: [{ collection: 'local', createdAt: expect.any(String), revisionCreatedAt: expect.any(String) }] });
  });

  it.each([String.raw`作者的 'style' "体例" \ 核对`, String.raw`it's "a\nb" \\ c`, String.raw`'\"`, String.raw`"it's\\"`, `it's "x" # 1`, '"x"', String.raw`a\"b`, String.raw`a\'b`])(
    'keeps the name the editor typed from the draft to the tasks: %s', async (name) => {
      const draft = await call<'draft-start'>({ action: 'draft-start', entries: [{ path: 'SKILL.md', text: composeSkillText({ name, description: name, body: '逐句核对。' }) }] });
      expect(draft).toMatchObject({ name, description: name });
      const saved = await call<'draft-confirm'>({ action: 'draft-confirm', ...await review(draft, ALL) });
      if (saved.status !== 'confirmed') throw Error(saved.message);
      bridge.restart(true);
      const { skillId, revisionId } = saved;
      expect(await call<'inspect'>({ action: 'inspect', skillId })).toMatchObject({ name, description: name });
      expect((await call<'list'>({ action: 'list', query: name })).skills).toEqual([expect.objectContaining({ skillId, name })]);
      expect((await call<'task-options'>({ action: 'task-options', bookId, task: { kind: 'baseline-analysis' } })).skills).toEqual([expect.objectContaining({ skillId, name })]);
      // Opened again as a draft and saved unchanged, it is read once more from the same text and gathers no escapes.
      const again = await call<'draft-start'>({ action: 'draft-start', source: { kind: 'edit', revisionId } });
      expect(again).toMatchObject({ name, entries: draft.entries });
      expect(await call<'draft-confirm'>({ action: 'draft-confirm', ...await review(again) })).toMatchObject({ status: 'confirmed', ordinal: 2 });
      expect(await call<'inspect'>({ action: 'inspect', skillId })).toMatchObject({ name });
    });

  it('says of a learned draft only where it came from and whether it can still be saved, and takes none of that as input', async () => {
    const author = new SkillAuthoring(bridge.db, () => undefined);
    const memories = [{ memoryId: randomUUID(), version: 3 }, { memoryId: randomUUID(), version: 1 }];
    const learned = { origin: '后台学习 · 本社审阅经验', count: 2, versions: [3, 1], eligible: true, message: null };
    const draft = author.start({ entries, memories });
    bridge.requireMemories = () => undefined;
    const first = await call<'draft-view'>({ action: 'draft-view', ...key(draft) });
    expect(first).toMatchObject({ source: null, learned });
    const second = await call<'draft-revise'>({ action: 'draft-revise', ...key(first), change: 'revise', entries: [{ path: 'SKILL.md', text: skill('local-check', 'Edited.') }] });
    const third = await call<'draft-restore'>({ action: 'draft-restore', ...key(second), earlierVersion: 1 });
    const held = await review(third, ALL);
    expect([second.learned, third.learned]).toEqual([learned, learned]);
    bridge.requireMemories = () => { throw new Error('synthetic'); };
    const { drafts } = await call<'draft-list'>({ action: 'draft-list' });
    expect(drafts).toEqual([expect.objectContaining({ learned: { ...learned, eligible: false, message: expect.any(String) } })]);
    for (const { memoryId } of memories) expect(JSON.stringify([drafts, first, third])).not.toContain(memoryId);
    expect(await refusal(call<'draft-confirm'>({ action: 'draft-confirm', ...held }))).not.toBe('accepted');
    expect(rows()).toEqual(NOTHING);
    expect(await call<'draft-discard'>({ action: 'draft-discard', ...key(third) })).toEqual({ discarded: true });
    expect(() => decode('skillLibrary', { action: 'draft-start', entries, learned })).toThrow(ProtocolError);
    expect(await call<'draft-start'>({ action: 'draft-start', entries })).toMatchObject({ learned: null });
  });

  it('blocks held confirmations and reads after retirement, preserving an independent local copy', async () => {
    const { skillId, revisionId, reviewDigest } = await installed('checks/proofread', ALL);
    const held = item((await previews('checks/proofread'))[0]!, ALL);
    const copy = await call<'draft-start'>({ action: 'draft-start', source: { kind: 'copy', revisionId } });
    const saved = await call<'draft-confirm'>({ action: 'draft-confirm', ...await review(copy) });
    if (saved.status !== 'confirmed') throw Error(saved.message);
    const preview = () => call<'retire-preview'>({ action: 'retire-preview', skillId });
    const stale = await preview();
    const edit = await call<'draft-start'>({ action: 'draft-start', source: { kind: 'edit', revisionId } });
    const pending = await review(edit);
    expect(await call<'retire-confirm'>({ action: 'retire-confirm', skillId, reviewDigest: stale.reviewDigest })).toMatchObject({ status: 'review-required' });
    const shown = await preview();
    expect(shown.drafts).toEqual([key(edit)]);
    await call<'retire-confirm'>({ action: 'retire-confirm', skillId, reviewDigest: shown.reviewDigest });
    expect(await refusal(install(held))).toBe('SKILL_RETIRED');
    bridge.restart(true);
    expect(await call<'draft-confirm'>({ action: 'draft-confirm', ...pending })).toMatchObject({ status: 'review-required' });
    expect(await refusal(call<'inspect'>({ action: 'inspect', skillId }))).toBe('SKILL_RETIRED');
    expect(await refusal(call<'read'>({ action: 'read', skillId, path: 'SKILL.md' }))).toBe('SKILL_RETIRED');
    expect(await refusal(call<'opt-in'>({ action: 'opt-in', skillId, revisionId, reviewDigest, ...ALL }))).toBe('SKILL_RETIRED');
    expect(await refusal(call<'github-check-update'>({ action: 'github-check-update', skillId, workId: randomUUID() }))).toBe('SKILL_RETIRED');
    expect(await call<'inspect'>({ action: 'inspect', skillId: saved.skillId })).toMatchObject({ collection: 'local', use: { state: 'never' } });
    expect(await call<'list'>({ action: 'list', collection: 'external' })).toMatchObject({ skills: [], counts: { pending: 0, external: 0, local: 1 } });
  });

  it('compares a local edit with both sources and resolves only the reviewed conflict without exposing a file locator', async () => {
    const { skillId, revisionId } = await installed('checks/proofread', ALL);
    const draft = await call<'draft-start'>({ action: 'draft-start', source: { kind: 'edit', revisionId } });
    const local = await call<'draft-revise'>({ action: 'draft-revise', ...key(draft), change: 'revise',
      entries: draft.entries.map(file => file.path === 'style.md' ? { ...file, text: 'Local.' } : file) });
    const saved = await call<'draft-confirm'>({ action: 'draft-confirm', ...await review(local) });
    expect(saved).toMatchObject({ status: 'confirmed', skillId, ordinal: 2, use: { state: 'revision-changed' } });
    const incoming = acquireSkillFiles({ source: 'synthetic-private-locator', files: draft.entries.map(({ path, text }) => ({
      path, bytes: Buffer.from(path === 'style.md' ? 'Upstream.' : text),
    })) });
    const candidateId = bridge.updates.keep(skillId, incoming, randomUUID()).candidate!.candidateId;
    const shown = await call<'update-preview'>({ action: 'update-preview', candidateId });
    if ('status' in shown) throw Error(shown.message);
    expect(JSON.stringify(shown)).not.toContain('synthetic-private-locator');
    expect(shown.conflicts).toEqual(['style.md']);
    expect([shown.original, shown.local, shown.upstream].map(files => files.find(file => file.path === 'style.md')!.text)).toEqual(['体例一', 'Local.', 'Upstream.']);
    const resolve = { action: 'update-resolve', candidateId, reviewDigest: shown.reviewDigest, acceptItems: shown.acceptItems } as const;
    expect(await refusal(call<'update-resolve'>({ ...resolve, resolutions: [] }))).toBe('SKILL_CONFLICT_UNRESOLVED');
    expect(await call<'update-resolve'>({ ...resolve, resolutions: [{ path: 'style.md', choice: 'local' }] })).toMatchObject({ status: 'adopted' });
    expect(await call<'read'>({ action: 'read', skillId, path: 'style.md' })).toMatchObject({ text: 'Local.' });
  });

  it('filters retirements before both the page size and the cursor', async () => {
    for (let i = 0; i < 23; i++) bridge.skills.keep(acquireSkillFiles({ source: 'synthetic-' + i,
      files: [{ path: 'SKILL.md', bytes: Buffer.from(skill('test-' + i, 'Synthetic.')) }] }));
    const ordered = bridge.db.prepare('SELECT skill_id FROM imported_skills ORDER BY skill_id DESC').all().map(row => String(row.skill_id));
    for (const skillId of ordered.splice(1, 2)) {
      const { reviewDigest } = await call<'retire-preview'>({ action: 'retire-preview', skillId });
      await call<'retire-confirm'>({ action: 'retire-confirm', skillId, reviewDigest });
    }
    const page = await call<'list'>({ action: 'list' });
    expect(page.counts.external).toBe(21);
    expect(page.skills.map(row => row.skillId)).toEqual(ordered.slice(0, 20));
    expect(page.nextBefore).toBe(ordered[19]);
    expect(await call<'list'>({ action: 'list', before: page.nextBefore! })).toMatchObject({ skills: [{ skillId: ordered[20] }], nextBefore: null });
  });
});
