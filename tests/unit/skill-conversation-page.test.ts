import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { FastRoleExecutionOwner, productionFastRoleRoutes } from '../../src/service/fast-role/fast-role-execution.js';
import { ImportedSkillError } from '../../src/service/imported-skills.js';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { SkillAuthoring } from '../../src/service/skill-authoring.js';
import { SKILL_LABEL_BESIDE, SKILL_LABEL_STATUS, SKILL_TALK_HANDOFF_CLOSED, SKILL_TALK_LEARNED, SKILL_TALK_RESULT, SKILL_TALK_STATUS, SKILL_TALK_USAGE_UNKNOWN } from '../../src/renderer/skill-conversation-labels.js';
import { mountSkillWorkbench } from '../../src/renderer/skill-conversation.js';
import { mountSkillLibrary } from '../../src/renderer/skill-library.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import type { SkillLibraryCommand } from '../../src/shared/protocol/skill-library.js';
import type { RepositoryFiles } from '../support/fake-github.js';
import { installMiniDom, miniDocument, type MiniElement } from '../support/mini-dom.js';
import { openSkillLibraryBridge, type SkillLibraryBridge } from '../support/skill-library-bridge.js';
import { expectNoTechnicalText } from '../support/technical-layer-scan.js';

// Unit (L1) suite for writing, changing and translating a Skill in the editor's own words (Issue #1772, K5f), on a minimal DOM. Every
// `skillLibrary` call of the page reaches the shipped handler, parser, library, writing service and records through the bridge, and
// the request leaves through the shipped Fast Interaction Role owner. Only the model service's socket is a stand-in: `respond` gives
// each synthetic reply, `sent` holds every body that would have left, and no test reads a network. What is asserted is what an editor
// sees, what would have been sent and when, and what the records hold afterwards.

const ADDRESS = 'https://github.com/Synthetic/Skills';
const skill = (name: string, description: string, body = 'Check every sentence.'): string => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
const FILES: RepositoryFiles = { 'checks/proofread/SKILL.md': skill('proofread', 'Proofread a manuscript for typos.') };
const WRITTEN = { schema: 'ai7.skill-writing.result/1', status: 'complete', name: 'reference-check', description: '核对参考文献格式。', instructions: '逐条核对参考文献。' };
const binding = { ...ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find((candidate) => candidate.route === 'opencode-go')!, credentialReference: randomUUID() };

let bridge: SkillLibraryBridge;
let owner: FastRoleExecutionOwner;
let uninstall: () => void;
let root: MiniElement;
let statuses: string[];
/** Every `skillLibrary` command the page sent, in order. */
let asked: SkillLibraryCommand[];
/** What the model service would have received, and what it answers; `usage` false leaves the figures out of the reply. */
let sent: { messages: { role: string; content: string }[] }[];
let respond: () => Promise<object>;
let usage: boolean;

beforeEach(async () => {
  bridge = await openSkillLibraryBridge(FILES);
  sent = []; usage = true; respond = async () => WRITTEN;
  const policy = resolveSourceCheckoutLaunchPolicySync('', 'ordinary-production', binding, binding);
  const live = productionFastRoleRoutes({ scope: 'ordinary-production', nativeFetch: async (_url, init) => {
    sent.push(JSON.parse(String(init?.body)) as (typeof sent)[number]);
    const content = JSON.stringify(await respond());
    return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }], ...(usage ? { usage: { prompt_tokens: 1200, completion_tokens: 0 } } : {}) }));
  } }, () => policy, () => binding.credentialReference, { resolve: async () => 'synthetic-placeholder' }, undefined, () => 'first');
  owner = new FastRoleExecutionOwner({ requestGovernor: new ModelRequestGovernor({ globalCapacity: 1 }), fixture: null, live });
  bridge.restart().connectModel(owner);
  uninstall = installMiniDom();
  root = miniDocument.createElement('section');
  miniDocument.body.append(root);
  statuses = []; asked = [];
});
afterEach(() => { uninstall(); owner.dispose(); bridge.close(); setTechnicalLayerVisible(false); });

const turn = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });
/** What is already under way on the page has been drawn; a request held open stays open. */
async function quiet(): Promise<void> { for (let turns = 0; turns < 12; turns += 1) await turn(); }
/** Nothing is being read or waited for any more and what it answered is on screen. */
async function settled(): Promise<void> {
  await quiet();
  // Bounded by the clock, not by turns: a busy machine takes any number of turns to answer.
  for (const until = Date.now() + 20_000; Date.now() < until && root.querySelector('[data-skill-conversation-working="true"], [data-skill-install-working="true"]') !== null;) await turn();
  await quiet();
}
const one = (selector: string): MiniElement => { const found = root.querySelector(selector); expect(found, selector).not.toBeNull(); return found!; };
const words = (selector: string): string => root.querySelector(selector)?.textContent ?? '';
async function press(selector: string): Promise<void> { const target = one(selector); expect(target.disabled, `${selector} is disabled`).toBe(false); target.click(); await settled(); }
function write(text: string, field = 'text'): void { const node = one(`[data-skill-conversation-field="${field}"]`); node.value = text; node.dispatchEvent({ type: 'input', bubbles: true }); }
const talk = (action: string): string => `[data-skill-conversation-action="${action}"]`;
const said = (status: string): string => `[data-skill-conversation-said="${status}"]`;
const draft = (action: string): string => `[data-skill-draft-action="${action}"]`;
const actions = (): string[] => asked.map((command) => command.action);
const field = (): string => one('[data-skill-conversation-field="text"]').value;
/** The editor's words, then 继续: what would leave is shown, and nothing has left. */
async function say(text: string): Promise<void> { write(text); await press(talk('proceed')); }
const api = () => ({
  skillLibrary: (command: SkillLibraryCommand) => { asked.push(command); return bridge.skillLibrary(command); },
  listBooks: async () => ({ items: [{ bookId: bridge.bookId, title: '合成图书' }], nextCursor: null }),
  inspectImportedSkills: async ({ revisionId, before }: { revisionId: string | null; before: string | null }) => JSON.parse(JSON.stringify(bridge.updates.inspect(revisionId, before))) as unknown,
  inspectImportedSkillUpdate: async ({ candidateId }: { candidateId: string }) => JSON.parse(JSON.stringify(bridge.updates.inspectCandidate(candidateId))) as unknown,
});
const setStatus = (text: string): void => { statuses.push(text); };
const errorMessage = (error: unknown, fallback: string): string => typeof (error as { message?: unknown })?.message === 'string' ? (error as { message: string }).message : fallback;
async function page(focusSkillId: string | null = null): Promise<void> {
  await mountSkillLibrary({ root: root as unknown as HTMLElement, api: api() as unknown as Parameters<typeof mountSkillLibrary>[0]['api'], setStatus, errorMessage, focusSkillId }).load();
  await settled();
}
/** proofread kept from the synthetic repository by the bridge's own calls, as an earlier session left it. */
async function kept(): Promise<{ skillId: string; revisionId: string }> {
  const found = await bridge.skillLibrary<'github-find'>({ action: 'github-find', workId: randomUUID(), text: ADDRESS });
  if (found.status !== 'found') throw Error(found.status);
  const shown = await bridge.skillLibrary<'github-preview'>({ action: 'github-preview', workId: randomUUID(), findId: found.findId, directories: ['checks/proofread'] });
  if (shown.status !== 'previewed') throw Error(shown.status);
  const { previewId, reviewDigest } = shown.previews[0]!;
  const result = await bridge.skillLibrary<'github-install'>({ action: 'github-install', workId: randomUUID(), items: [{ previewId, reviewDigest, use: null }] });
  if (result.status !== 'installed') throw Error(result.status);
  return { skillId: result.items[0]!.skillId, revisionId: result.items[0]!.revisionId! };
}
const drafts = async () => (await bridge.skillLibrary<'draft-list'>({ action: 'draft-list' })).drafts;
const keptSkills = (): number => Number(bridge.db.prepare('SELECT count(*) AS n FROM imported_skills').get()!.n);

describe('writing a Skill in words on 知识库 › 技能库', () => {
  it('shows what would leave before anything is sent, sends once on the editor\'s press and puts the answer on show as a draft', async () => {
    await page();
    write('新写一个核对参考文献格式的技能，用于学术类图书');
    expect(actions()).not.toContain('writing-preview');
    await press(talk('proceed'));
    expect(sent).toHaveLength(0);
    const shown = one('[data-skill-conversation-disclosure="write"]');
    expect(shown.querySelector('[data-skill-conversation-writes]')!.textContent).toBe('会写成：一份新技能的草稿。');
    expect(shown.querySelector('[data-skill-conversation-quote="words"]')!.textContent).toBe('新写一个核对参考文献格式的技能，用于学术类图书');
    expect(shown.textContent).toContain('不发送任何已有技能的文字。');
    expect(shown.textContent).toContain('不会发送：稿件、选中的文字、图书、审阅偏好和记忆');
    // Other words are another request: what was checked is put away, and typing asks nothing.
    write('新写一个核对参考文献格式的技能');
    expect(root.querySelector('[data-skill-conversation-disclosure]')).toBeNull();
    expect(words(said('retyped'))).toBe(SKILL_TALK_STATUS.retyped);
    expect(actions().filter((action) => action === 'writing-preview')).toHaveLength(1);
    await press(talk('proceed'));
    await press(talk('send'));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.messages.at(-1)!.content).toContain('新写一个核对参考文献格式的技能');
    const outcome = one('[data-skill-conversation-result="drafted"]');
    expect(outcome.querySelector('h5')!.textContent).toBe('已写成草稿「reference-check」第 1 版');
    expect(outcome.querySelector('[data-skill-conversation-usage="known"]')!.textContent).toBe('本次用量：输入 1,200 · 输出 0');
    expect(field()).toBe('');
    // A draft, on show in the page's own draft panel: nothing is kept as a Skill, enabled or offered to a task.
    expect(one('[data-skill-draft-panel="draft"]').dataset['skillDraft']).toBe(outcome.dataset['skillDraftId']);
    expect(keptSkills()).toBe(0);
    expect(words('[data-skill-conversation-about]')).toBe('现在打开的是草稿「reference-check」第 1 版。');
    expectNoTechnicalText(one('.skill-library-conversation'));
  });

  it('changes the exact draft in a further turn and saves it only through the draft panel\'s own review', async () => {
    await page();
    await say('新写一个核对参考文献格式的技能'); await press(talk('send'));
    const draftId = (await drafts())[0]!.draftId;
    respond = async () => ({ ...WRITTEN, instructions: '逐条核对参考文献，并标出缺少的页码。', status: 'partial', missing: ['没有加入示例。'] });
    await say('把步骤写得更具体，再加一个示例');
    expect(words('[data-skill-conversation-writes]')).toContain('会写成：草稿「reference-check」的下一个版本（现在是第 1 版）。');
    expect(one('[data-skill-conversation-file="SKILL.md"]').textContent).toMatch(/^SKILL\.md · \d+ 字$/u);
    await press(talk('send'));
    const outcome = one('[data-skill-conversation-result="drafted"]');
    expect([outcome.dataset['skillDraftId'], outcome.dataset['skillDraftVersion'], outcome.dataset['skillConversationPartial']]).toEqual([draftId, '2', 'true']);
    expect(outcome.querySelector('[data-skill-conversation-unfinished]')!.textContent).toContain('没有加入示例。');
    expect(outcome.querySelector('[data-skill-conversation-change="SKILL.md"]')!.textContent).toBe('SKILL.md · 已修改');
    expect(sent[1]!.messages.at(-1)!.content).toContain('逐条核对参考文献。');
    await press(talk('open-draft'));
    await press(draft('review'));
    expect(keptSkills()).toBe(0);
    await press(draft('save'));
    expect(one('[data-skill-detail]').dataset['skillUse']).toBe('never');
    expect([keptSkills(), sent.length]).toEqual([1, 2]);
  });

  it('asks instead of guessing and hands what already has a preview to that preview, with no request to a model', async () => {
    const { skillId } = await kept();
    await page();
    await say('更新一下');
    expect(words(said('clarify'))).toBe('要新写一个技能，还是修改已有的哪一个？');
    await say('删除这个技能');
    expect(words(said('handoff-closed'))).toBe(SKILL_TALK_HANDOFF_CLOSED.retire);
    await press(`.skill-library-entry[data-skill-id="${skillId}"] [data-skill-action="inspect"]`);
    await say('删除这个技能');
    expect(words(said('handoff'))).toBe('先查看删除会影响什么，再确认。');
    expect(one('[data-skill-retire]').textContent).toContain('删除这个技能会发生什么');
    await say('启用这个技能');
    expect(miniDocument.activeElement?.dataset['skillField']).toBe('mode');
    await say('从 https://github.com/Synthetic/Skills 安装校对技能');
    expect(one('[data-skill-install-field="text"]').value).toBe('从 https://github.com/Synthetic/Skills 安装校对技能');
    expect(field()).toBe('');
    expect(actions()).not.toContain('writing-preview');
    expect([actions().filter((action) => action === 'retire-confirm' || action === 'opt-in' || action === 'github-install'), sent, keptSkills()]).toEqual([[], [], 1]);
  });

  it('starts a draft from the open Skill, and asks once when the words read as a new Skill instead', async () => {
    const { skillId, revisionId } = await kept();
    await page(skillId);
    await say('写一个更短的版本');
    expect(words(said('clarify'))).toContain('这句话像是要新写一个技能');
    expect(actions()).not.toContain('writing-preview');
    await press(talk('proceed'));
    expect(words('[data-skill-conversation-writes]')).toBe('会写成：「proofread」新版本的草稿；已保存的版本和它的启用都不变。');
    expect(asked.findLast((command) => command.action === 'writing-preview')).toMatchObject({ request: { task: 'write', target: { kind: 'edit', revisionId } } });
    // Another target is another request: the check is put away and nothing was sent.
    const copy = one('[data-skill-conversation-target="copy"]'); copy.checked = true; copy.dispatchEvent({ type: 'change', bubbles: true }); await settled();
    expect(root.querySelector('[data-skill-conversation-disclosure]')).toBeNull();
    await press(talk('proceed')); await press(talk('send'));
    expect(one('[data-skill-draft-panel="draft"]').dataset['skillDraftSource']).toBe('copy');
    expect((await bridge.skillLibrary<'inspect'>({ action: 'inspect', skillId })).revisionId).toBe(revisionId);
    expect(sent).toHaveLength(1);
  });
});

describe('an answer that did not become a draft', () => {
  it('shows a model\'s question as text and sends the editor\'s answer only after it was checked again', async () => {
    await page();
    respond = async () => ({ schema: WRITTEN.schema, status: 'question', question: '用于哪一类图书？<b>请说明</b>' });
    await say('新写一个核对参考文献格式的技能'); await press(talk('send'));
    expect(one('[data-skill-conversation-question] [data-skill-conversation-quote="model"]').textContent).toBe('用于哪一类图书？<b>请说明</b>');
    expect(root.querySelector('b')).toBeNull();
    expect([field(), sent.length, (await drafts()).length]).toEqual(['', 1, 0]);
    respond = async () => WRITTEN;
    await say('学术类图书');
    expect(sent).toHaveLength(1);
    expect(words('[data-skill-conversation-quote="earlier"]')).toBe('新写一个核对参考文献格式的技能');
    await press(talk('send'));
    expect(asked.findLast((command) => command.action === 'writing')).toMatchObject({ request: { intent: '学术类图书', answers: { intent: '新写一个核对参考文献格式的技能', question: '用于哪一类图书？<b>请说明</b>' } } });
    expect(one('[data-skill-conversation-result="drafted"]').dataset['skillDraftVersion']).toBe('1');
  });

  it('says a refusal, an unusable answer and a lost answer apart, keeps the words and sends nothing again', async () => {
    await page();
    respond = async () => ({ schema: WRITTEN.schema, status: 'blocked', reason: '需要运行程序。' });
    await say('新写一个自动运行脚本的技能'); await press(talk('send'));
    expect(one(said('blocked')).querySelector('[data-skill-conversation-quote="model"]')!.textContent).toBe('需要运行程序。');
    respond = async () => ({ unrelated: true });
    await press(talk('proceed')); await press(talk('send'));
    expect(words(said('unusable-answer'))).toContain(SKILL_TALK_RESULT.notSent);
    respond = async () => { throw new Error('synthetic disconnect'); };
    usage = false;
    await press(talk('proceed')); await press(talk('send'));
    const lost = one(said('not-answered'));
    expect([lost.dataset['skillConversationUnknown'], lost.textContent.includes(SKILL_TALK_RESULT.unknown)]).toEqual(['true', true]);
    // Figures the model service did not give are unknown, never none.
    expect(lost.querySelector('[data-skill-conversation-usage="unknown"]')!.textContent).toBe(SKILL_TALK_USAGE_UNKNOWN);
    await settled();
    expect([field(), sent.length, (await drafts()).length]).toEqual(['新写一个自动运行脚本的技能', 3, 0]);
    expect(root.querySelector('[data-skill-conversation-disclosure]')).toBeNull();
  });

  it('stops the request it sent under the same work, once, and takes a second press of 发送 as nothing', async () => {
    await page();
    const entered = Promise.withResolvers<void>(); const finish = Promise.withResolvers<object>();
    respond = () => { entered.resolve(); return finish.promise; };
    await say('新写一个核对参考文献格式的技能');
    const send = one(talk('send'));
    send.click(); send.click();
    await entered.promise; await quiet();
    expect(one('[data-skill-conversation-field="text"]').disabled).toBe(true);
    const stop = one(talk('cancel'));
    stop.click(); stop.click();
    await settled();
    finish.resolve(WRITTEN);
    await settled();
    const { workId } = asked.find((command) => command.action === 'writing') as { workId: string };
    expect(asked.filter((command) => command.action === 'writing' || command.action === 'cancel')).toEqual([expect.objectContaining({ action: 'writing', workId }), { action: 'cancel', workId }]);
    expect(one(said('cancelled')).textContent).toContain(SKILL_TALK_RESULT.kept);
    expect([field(), sent.length, (await drafts()).length]).toEqual(['新写一个核对参考文献格式的技能', 1, 0]);
  });

  it('shows the draft as it now is when it moved on after the check, and writes nothing', async () => {
    await page();
    await say('新写一个核对参考文献格式的技能'); await press(talk('send'));
    const first = (await drafts())[0]!;
    await say('把第二步改得更具体');
    await bridge.skillLibrary<'draft-revise'>({ action: 'draft-revise', draftId: first.draftId, version: 1, change: 'revise', entries: [{ path: 'SKILL.md', text: skill('reference-check', '核对参考文献格式。', '编辑自己改过的正文。') }] });
    await press(talk('send'));
    expect(words(said('review-required'))).toContain(SKILL_TALK_RESULT.stale);
    expect([one('[data-skill-draft-panel="draft"]').dataset['skillDraftVersion'], field(), sent.length]).toEqual(['2', '把第二步改得更具体', 1]);
    expect((await drafts())[0]!.version).toBe(2);
  });

  it('says so when no model service is set, and leaves writing by hand as it was', async () => {
    bridge.restart();
    await page();
    await say('新写一个核对参考文献格式的技能');
    expect(words(said('refused'))).toContain('请先设置模型服务，也可以手动编辑。');
    expect(words(said('refused'))).toContain(SKILL_TALK_RESULT.refused);
    expect([field(), root.querySelector(talk('send'))]).toEqual(['新写一个核对参考文献格式的技能', null]);
    await press('[data-skill-action="create"]');
    expect(one('[data-skill-draft-panel="create"]').querySelector('[data-skill-draft-field="name"]')).not.toBeNull();
    expect(words('[data-skill-conversation-about]')).toContain('现在打开的是「新建技能」');
  });
});

describe('text no request sends, and translating', () => {
  it('never asks about a draft background learning proposed, which stays open to editing by hand', async () => {
    bridge.requireMemories = () => { throw new ImportedSkillError('SKILL_DRAFT_STALE', '合成：经验来源已变化。'); };
    const learned = new SkillAuthoring(bridge.db).start({ entries: [{ path: 'SKILL.md', text: skill('editorial-punctuation', '用于标点审阅。', '合成的检查步骤。') }], memories: [{ memoryId: randomUUID(), version: 2 }] });
    await page();
    await bridge.skillLibrary<'draft-view'>({ action: 'draft-view', draftId: learned.draftId, version: learned.version });
    await press('[data-skill-library-field="collection"] [data-filter-value="pending"]');
    await press('[data-skill-action="open-draft"]');
    expect(words('[data-skill-conversation-withheld]')).toBe(SKILL_TALK_LEARNED);
    await say('把第二步改得更具体');
    expect(words(said('withheld'))).toBe(SKILL_TALK_LEARNED);
    await say('翻译成英文');
    expect(words(said('withheld'))).toBe(SKILL_TALK_LEARNED);
    expect([actions().includes('writing-preview'), actions().includes('writing'), sent.length]).toEqual([false, false, 0]);
    expect(one(draft('revise')).disabled).toBe(false);
  });

  it('translates only the files the editor leaves ticked, after the smaller request was shown', async () => {
    const entries = [{ path: 'SKILL.md', text: skill('proofread', 'Proofread a manuscript for typos.', 'Read [the guide](references/guide.md) first.') }, { path: 'references/guide.md', text: 'House style guide.' }];
    const made = await bridge.skillLibrary<'draft-start'>({ action: 'draft-start', entries });
    await page();
    await press('[data-skill-library-field="collection"] [data-filter-value="pending"]');
    await press('[data-skill-action="open-draft"]');
    await say('翻译成中文');
    expect(one('[data-skill-conversation-disclosure="translate"]').querySelectorAll('[data-skill-conversation-pick]').map((box) => box.dataset['skillConversationPick'])).toEqual(['SKILL.md', 'references/guide.md']);
    const guide = one('[data-skill-conversation-pick="references/guide.md"]'); guide.checked = false; guide.dispatchEvent({ type: 'change', bubbles: true }); await settled();
    expect(root.querySelector(talk('send'))).toBeNull();
    await press(talk('reselect'));
    expect(sent).toHaveLength(0);
    expect(asked.findLast((command) => command.action === 'writing-preview')).toMatchObject({ request: { task: 'translate', target: { kind: 'draft', draftId: made.draftId, version: 1 }, paths: ['SKILL.md'] } });
    expect(root.querySelector('[data-skill-conversation-file="references/guide.md"]')).toBeNull();
    respond = async () => ({ schema: WRITTEN.schema, status: 'complete', description: '校对稿件中的错别字。', instructions: '先读[体例](references/guide.md)。' });
    await press(talk('send'));
    expect(one('[data-skill-conversation-result="drafted"]').dataset['skillDraftVersion']).toBe('2');
    expect([(await drafts())[0]!.change, sent.length, sent[0]!.messages.at(-1)!.content.includes('House style guide.')]).toEqual(['translate', 1, false]);
  });
});

describe('the Chinese name and description beside a package from GitHub', () => {
  const preview = async (): Promise<void> => {
    one('[data-skill-install-field="text"]').value = ADDRESS;
    await press('[data-skill-install-action="find"]');
  };

  it('is asked for by the editor, said before it is sent, shown beside the unchanged original and never installed', async () => {
    await page();
    await preview();
    expect(root.querySelector('[data-skill-preview-label]')).toBeNull();
    await press('[data-skill-install-action="labels"]');
    expect(sent).toHaveLength(0);
    expect(one('[data-skill-install-labels="disclosed"]').textContent).toContain('会发给模型：「proofread」的名称和简介里不是中文的部分。');
    respond = async () => ({ items: [{ n: 1, name: '校对', description: '校对稿件中的错别字。' }] });
    await press('[data-skill-install-action="labels-send"]');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.messages.at(-1)!.content).not.toContain('Check every sentence.');
    expect([words('[data-skill-preview-label="name"]'), words('[data-skill-preview-label="description"]')]).toEqual([`${SKILL_LABEL_BESIDE.name}校对`, `${SKILL_LABEL_BESIDE.description}校对稿件中的错别字。`]);
    expect([words('[data-skill-preview] h5'), words('[data-skill-preview] .skill-upstream-text')]).toEqual(['proofread', 'Proofread a manuscript for typos.']);
    await press('[data-skill-install-action="install"]');
    expect(asked.findLast((command) => command.action === 'github-install')).toMatchObject({ items: [{ use: null }] });
    const [installed] = (await bridge.skillLibrary<'list'>({ action: 'list' })).skills;
    expect([installed!.name, JSON.stringify(asked.findLast((command) => command.action === 'github-install')).includes('校对')]).toEqual(['proofread', false]);
  });

  it('keeps no Chinese for a preview read again, and installs as before when no answer comes', async () => {
    await page();
    await preview();
    respond = async () => ({ items: [{ n: 1, name: '校对', description: '校对稿件中的错别字。' }] });
    await press('[data-skill-install-action="labels"]'); await press('[data-skill-install-action="labels-send"]');
    expect(root.querySelector('[data-skill-preview-label="name"]')).not.toBeNull();
    await press('[data-skill-install-action="discard"]');
    await preview();
    expect(root.querySelector('[data-skill-preview-label]')).toBeNull();
    respond = async () => { throw new Error('synthetic disconnect'); };
    await press('[data-skill-install-action="labels"]'); await press('[data-skill-install-action="labels-send"]');
    expect(words('[data-skill-install-notice="problem"]')).toContain(SKILL_LABEL_STATUS.installStands);
    expect([root.querySelector('[data-skill-preview-label]'), sent.length]).toEqual([null, 2]);
    await press('[data-skill-install-action="install"]');
    expect(keptSkills()).toBe(1);
  });
});

describe('the same conversation where no library page is around it (AI 助手)', () => {
  it('writes, shows and saves a draft in the panel beneath it, and leaves a kept Skill to 技能库', async () => {
    const opened: string[] = [];
    mountSkillWorkbench({ root: root as unknown as HTMLElement, api: api() as never, setStatus, errorMessage, install: () => true, openSkill: (skillId) => { opened.push(skillId); } });
    await settled();
    await say('检查更新');
    expect(words(said('handoff-closed'))).toContain('知识库 › 技能库');
    await say('新写一个核对参考文献格式的技能'); await press(talk('send'));
    expect(one('[data-skill-draft-panel="draft"]').dataset['skillDraftVersion']).toBe('1');
    await press(talk('open-draft')); await press(draft('review')); await press(draft('save'));
    expect(keptSkills()).toBe(1);
    await press('[data-skill-workbench-action="open-skill"]');
    expect(opened).toEqual([String(bridge.db.prepare('SELECT skill_id FROM imported_skills').get()!.skill_id)]);
    await press('[data-skill-workbench-action="manual"]');
    expect(root.querySelector('[data-skill-draft-panel="create"]')).not.toBeNull();
  });
});
