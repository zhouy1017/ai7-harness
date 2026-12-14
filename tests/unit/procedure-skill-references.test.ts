import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountProcedureRecommendation, ProcedureRecommendationSelection } from '../../src/renderer/procedure-choice.js';
import { mountEditableProcedureLibrary } from '../../src/renderer/procedure-library.js';
import { distinctSkillNames } from '../../src/renderer/procedure-skill-labels.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { acquireSkillFiles } from '../../src/service/imported-skills.js';
import { seedPreinstalledProcedures } from '../../src/service/procedures/definition-store.js';
import { inspectProcedureDefinition, readProcedureLibrary, saveProcedureDefinition } from '../../src/service/procedures/editable.js';
import { preinstalledProcedureDefinitions } from '../../src/service/procedures/preinstalled.js';
import { decodeRequest } from '../../src/service/request-frames.js';
import { SkillAuthoring } from '../../src/service/skill-authoring.js';
import type { ProcedureRecommendationProjection, RendererApi, SkillDetail, SkillLibraryEntry, SkillLibraryPage } from '../../src/shared/protocol.js';
import type { EditableProcedureProjection, ProcedureDefinitionDocument, ProcedureSkillReference, SaveProcedureDefinitionInput } from '../../src/shared/protocol/procedures.js';
import { installMiniDom, miniDocument, MiniElement } from '../support/mini-dom.js';
import { openSkillLibraryBridge } from '../support/skill-library-bridge.js';

// 引用的技能 on 知识库 › 工序 (Issue #1772, K6), over a minimal DOM. The 工序 are the product's own pre-installed definitions; the Skill
// library and the saved references are synthetic stand-ins shaped as the service sends them. What is asserted is what the editor reads
// and exactly what a save is sent.

const SKILL_A = '11111111-1111-4111-8111-111111111111', SKILL_B = '22222222-2222-4222-8222-222222222222', SKILL_GONE = '33333333-3333-4333-8333-333333333333';
const REVISION = (skillId: string): string => `revision-of-${skillId}`;
function entry(skillId: string, name: string, rest: Partial<SkillLibraryEntry> = {}): SkillLibraryEntry {
  return { collection: 'external', createdAt: '2026-12-01T08:00:00.000Z', revisionCreatedAt: '2026-12-01T08:00:00.000Z', skillId, revisionId: REVISION(skillId), name, description: `${name}的合成说明`,
    origin: { kind: 'local', label: '本机导入' }, verdict: 'compatible', verdictLabel: '可以使用', use: { skillId, state: 'never', revisionId: null, mode: null, scope: null, recordedAt: null },
    useLabel: '未启用', manualOnly: false, openUpdates: 0, ...rest };
}
function detail(known: SkillLibraryEntry, files: readonly string[] = []): SkillDetail {
  return { ...known, ordinal: 1, license: null, notices: [], files: [], scopeBooks: [], earlierBooks: [], reviewDigest: 'd'.repeat(64),
    compatibility: { verdict: known.verdict, label: known.verdictLabel, manualOnly: false, instructionCharacters: 200, references: files.map((path) => ({ path, characters: 40 })), tools: [], blocking: [], omissions: [], limits: [] } };
}
const saved = (skillId: string, name: string, rest: Partial<ProcedureSkillReference> = {}): ProcedureSkillReference => ({ skillId, revisionId: REVISION(skillId), name, ...rest });

const DEFINITIONS = preinstalledProcedureDefinitions();
const COMPOSITE = DEFINITIONS.find((document) => document.members !== undefined)!;
const SINGLE = DEFINITIONS.find((document) => document.id === 'ai7-procedure/review-typos-and-usage')!;
const LOCAL = DEFINITIONS.find((document) => document.id === 'ai7-procedure/local-text-check')!;
function projected(document: ProcedureDefinitionDocument, earlier: readonly ProcedureDefinitionDocument[] = []): EditableProcedureProjection {
  const pinOf = (one: ProcedureDefinitionDocument) => ({ procedureId: one.id, version: one.version, digest: String(one.version).repeat(64).slice(0, 64) });
  return { ...pinOf(document), document, executorKind: 'review', preInstalled: false, stopped: false, sourceRunId: null, versions: [...earlier, document].map(pinOf), documents: [...earlier, document], uses: 0 };
}

let restore: () => void;
let root: MiniElement;
beforeEach(() => {
  restore = installMiniDom(); setTechnicalLayerVisible(false);
  vi.stubGlobal('Option', class extends MiniElement { constructor(text: string, value: string) { super('option'); this.textContent = text; this.value = value; } });
  root = new MiniElement('section'); miniDocument.body.append(root);
});
afterEach(() => { setTechnicalLayerVisible(true); vi.unstubAllGlobals(); restore(); });
const flush = async (): Promise<void> => { for (let turn = 0; turn < 20; turn += 1) await Promise.resolve(); };
/** The real Skill library answers across its process boundary, which takes more than microtasks. */
const settle = async (): Promise<void> => { for (let turn = 0; turn < 8; turn += 1) { await new Promise<void>((resolve) => { setImmediate(resolve); }); await flush(); } };

/** The library page over `documents`, with a Skill library that keeps `known` (a page at a time when `pages` is given). */
async function library(documents: readonly EditableProcedureProjection[], known: readonly SkillDetail[] | Error, pages?: readonly SkillLibraryPage[]) {
  const all = DEFINITIONS.filter((document) => !documents.some((own) => own.procedureId === document.id)).map((document) => projected(document));
  const saves: SaveProcedureDefinitionInput[] = [];
  const skillLibrary = vi.fn(async (command: { action: string; skillId?: string; before?: string }) => {
    if (known instanceof Error) throw known;
    if (command.action === 'inspect') { const found = known.find((item) => item.skillId === command.skillId); if (found === undefined) throw Object.freeze({ code: 'IMPORTED_SKILL_NOT_FOUND', message: '这个 Skill 不存在。' }); return found; }
    if (pages !== undefined) return pages[command.before === undefined ? 0 : 1]!;
    return { counts: { all: known.length, 'built-in': 0, local: 0, external: known.length, pending: 0 }, skills: known, nextBefore: null, github: { available: false, message: null } };
  });
  const api = { listBooks: async () => ({ items: [], nextCursor: null }), skillLibrary,
    procedureLibrary: vi.fn(async (command: { action: string; input?: SaveProcedureDefinitionInput }) => { if (command.action === 'save') saves.push(command.input!); return { procedures: [...documents, ...all], completedRuns: [] }; }) } as unknown as RendererApi;
  await mountEditableProcedureLibrary(root as unknown as HTMLElement, api, vi.fn(), (error, fallback) => (error as { message?: string } | null)?.message ?? fallback);
  await flush();
  return { saves, skillLibrary };
}
const card = (procedureId: string): MiniElement => root.querySelector(`.knowledge-procedure-list [data-procedure-id="${procedureId}"]`)!;
async function rewrite(procedureId: string): Promise<MiniElement> {
  card(procedureId).querySelectorAll('button').find((button) => button.textContent === '改写为新版本')!.click(); await flush();
  return root.querySelector('[data-procedure-editor]')!;
}
async function submit(form: MiniElement): Promise<void> { form.dispatchEvent({ type: 'submit', bubbles: true }); await flush(); }
const control = (key: string): MiniElement => root.querySelector(`[data-procedure-skill-control="${key}"]`)!;
function tick(box: MiniElement, checked: boolean): void { box.checked = checked; box.dispatchEvent({ type: 'change', bubbles: true }); }
async function add(skillId: string): Promise<void> {
  const select = control('pick'); select.value = skillId; select.dispatchEvent({ type: 'change', bubbles: true });
  control('add').click(); await flush();
}

describe('引用的技能 on a 工序', () => {
  it('adds several Skills with the files that go along, and sends exactly that list', async () => {
    const { saves } = await library([projected(SINGLE)], [detail(entry(SKILL_A, '校对'), ['style.md', 'terms.md']), detail(entry(SKILL_B, '引文核对'))]);
    const form = await rewrite(SINGLE.id);
    expect(form.querySelector('[data-procedure-skills-field]')!.textContent).toContain('引用不会启用技能，也不授予任何权限');
    await add(SKILL_A); await add(SKILL_B);
    // The focus goes to the row just added, and the keyboard reaches each of its controls.
    expect(miniDocument.activeElement).toBe(control(`remove:${SKILL_B}`));
    expect(control(`remove:${SKILL_A}`).getAttribute('aria-label')).toBe('移除校对');
    tick(control(`file:${SKILL_A}:terms.md`), true);
    expect(form.querySelector(`[data-procedure-skill="${SKILL_A}"]`)!.textContent).toContain('本机导入 · 未启用 · 可以使用');
    await submit(form);
    expect(saves).toHaveLength(1);
    expect(saves[0]!.skills).toEqual([{ skillId: SKILL_A, references: ['terms.md'] }, { skillId: SKILL_B }]);
    // Nothing was enabled, opted in to or changed in the Skill library: it was only read.
    expect(root.textContent).not.toContain(SKILL_A);
  });

  it('removes a Skill, and names none with an empty list once every one is removed', async () => {
    const named = { ...SINGLE, skills: [saved(SKILL_A, '校对'), saved(SKILL_B, '引文核对')] };
    const { saves } = await library([projected(named)], [detail(entry(SKILL_A, '校对')), detail(entry(SKILL_B, '引文核对'))]);
    const form = await rewrite(SINGLE.id);
    control(`remove:${SKILL_A}`).click();
    expect(miniDocument.activeElement).toBe(control('pick'));
    await submit(form);
    expect(saves[0]!.skills).toEqual([{ skillId: SKILL_B }]);
    const again = await rewrite(SINGLE.id);
    control(`remove:${SKILL_A}`).click(); control(`remove:${SKILL_B}`).click();
    await submit(again);
    expect(saves[1]!.skills).toEqual([]);
  });

  it('leaves the Skills out of a save that changed only other fields, also when the Skill library cannot be read', async () => {
    const named = { ...SINGLE, skills: [saved(SKILL_A, '校对', { references: ['style.md'] })] };
    const { saves } = await library([projected(named)], new Error('offline'));
    const form = await rewrite(SINGLE.id);
    expect(form.querySelector('[data-procedure-skill-library]')!.textContent).toContain('已引用的技能保存时保持不变');
    expect(form.querySelector(`[data-procedure-skill="${SKILL_A}"]`)!.dataset['procedureSkillState']).toBe('unreadable');
    expect(root.querySelector('[data-procedure-skill-control="pick"]')).toBeNull();
    form.querySelector('[data-procedure-field="title"]')!.value = '只改了名称';
    await submit(form);
    expect(saves).toHaveLength(1);
    expect('skills' in saves[0]!).toBe(false);
    expect(saves[0]!.title).toBe('只改了名称');
  });

  it('sends a Skill the library no longer has exactly as it was saved, and lets it only be kept or removed', async () => {
    const [first, second] = COMPOSITE.members!;
    const named = { ...COMPOSITE, skills: [saved(SKILL_GONE, '已删除的技能', { categoryIds: [second!.categoryId], references: ['notes.md'] }), saved(SKILL_A, '校对', { references: ['old.md'] })] };
    const { saves } = await library([projected(named)], [detail(entry(SKILL_A, '校对'), ['style.md'])]);
    const form = await rewrite(COMPOSITE.id);
    const gone = form.querySelector(`[data-procedure-skill="${SKILL_GONE}"]`)!;
    expect(gone.textContent).toContain('现在读不到这个技能（这个 Skill 不存在。）。可以保留原样或移除');
    expect(gone.querySelectorAll('input')).toEqual([]);
    // A file the version names and the Skill no longer has is said so, and can only be unticked.
    const stale = control(`file:${SKILL_A}:old.md`);
    expect(stale.parentElement!.textContent).toBe('old.md（技能现在的版本里没有这个文件）');
    tick(stale, false);
    tick(control(`all:${SKILL_A}`), false); tick(control(`member:${SKILL_A}:${first!.categoryId}`), true);
    await submit(form);
    expect(saves[0]!.skills).toEqual([{ skillId: SKILL_GONE, categoryIds: [second!.categoryId], references: ['notes.md'] }, { skillId: SKILL_A, categoryIds: [first!.categoryId] }]);
  });

  it('says which members of a composite a Skill is for by their names, and holds a save that names none', async () => {
    const { saves } = await library([projected(COMPOSITE)], [detail(entry(SKILL_A, '校对'))]);
    const form = await rewrite(COMPOSITE.id);
    await add(SKILL_A);
    const members = form.querySelectorAll('[data-procedure-skill-member]');
    expect(members.map((box) => box.parentElement!.textContent)).toEqual(COMPOSITE.members!.map((member) => DEFINITIONS.find((document) => document.id === member.procedureId)!.title));
    expect([control(`all:${SKILL_A}`).checked, members.every((box) => box.disabled)]).toEqual([true, true]);
    tick(control(`all:${SKILL_A}`), false);
    expect(members.some((box) => box.disabled)).toBe(false);
    await submit(form);
    expect(saves).toEqual([]);
    expect(root.querySelector('[role="status"]')!.textContent).toBe('请为技能「校对」至少选择一个成员，或选「全部可使用技能的成员」。');
    tick(members[1]!, true);
    await submit(form);
    expect(saves[0]!.skills).toEqual([{ skillId: SKILL_A, categoryIds: [COMPOSITE.members![1]!.categoryId] }]);
  });

  it('reads the Skill library a page at a time and tells Skills of one name apart', async () => {
    const twin = entry(SKILL_B, '校对', { origin: { kind: 'github', label: 'Synthetic/Skills / proofread', repository: 'Synthetic/Skills', directory: 'proofread', commit: 'c'.repeat(40), url: 'https://github.com/Synthetic/Skills' } });
    const counts = { all: 3, 'built-in': 0, local: 0, external: 3, pending: 0 }, github = { available: false, message: null };
    const { skillLibrary } = await library([projected(SINGLE)], [detail(entry(SKILL_A, '校对')), detail(twin), detail(entry(SKILL_GONE, '引文核对'))], [
      { counts, github, skills: [entry(SKILL_A, '校对')], nextBefore: SKILL_A }, { counts, github, skills: [twin, entry(SKILL_GONE, '引文核对')], nextBefore: null }]);
    await rewrite(SINGLE.id);
    const offered = (): string[] => control('pick').querySelectorAll('option').map((option) => option.textContent);
    expect(offered()).toEqual(['校对 — 未启用 · 可以使用']);
    control('more').focus(); control('more').click(); await flush();
    expect(skillLibrary).toHaveBeenCalledWith({ action: 'list', before: SKILL_A });
    expect(offered()).toEqual(['校对 · 本机导入 — 未启用 · 可以使用', '校对 · GitHub · Synthetic/Skills / proofread — 未启用 · 可以使用', '引文核对 — 未启用 · 可以使用']);
    expect(root.querySelector('[data-procedure-skill-control="more"]')).toBeNull();
    // The last page is read: the button is gone, and the keyboard is left on the list it filled.
    expect(miniDocument.activeElement).toBe(control('pick'));
    // Skills that still read alike are numbered, so a choice is never between two identical lines.
    expect([...distinctSkillNames([entry(SKILL_A, '校对'), entry(SKILL_B, '校对')]).values()]).toEqual(['校对 · 本机导入 · 2026-12-01 保存（1）', '校对 · 本机导入 · 2026-12-01 保存（2）']);
  });

  it('shows on the card and on earlier versions what each names, for whom and how the Skill stands now, without an identifier', async () => {
    const [first] = COMPOSITE.members!;
    const earlier = { ...COMPOSITE, skills: [saved(SKILL_GONE, '已删除的技能')] };
    const now = { ...COMPOSITE, version: COMPOSITE.version + 1, skills: [saved(SKILL_A, '校对', { categoryIds: [first!.categoryId], references: ['style.md'] }), { ...saved(SKILL_B, '引文核对'), revisionId: 'an-earlier-revision' }] };
    const cards = DEFINITIONS.length;
    await library([projected(now, [earlier])], [detail(entry(SKILL_A, '校对', { useLabel: '自动使用 · 全部图书' })), detail(entry(SKILL_B, '引文核对'))]);
    const lines = card(COMPOSITE.id).querySelectorAll('[data-procedure-skill]').map((line) => line.textContent);
    const member = DEFINITIONS.find((document) => document.id === first!.procedureId)!.title;
    expect(lines).toEqual([
      `校对 · 用于：${member} · 参考文件：style.md · 自动使用 · 全部图书 · 可以使用`,
      '引文核对 · 用于：全部可使用技能的成员 · 未启用 · 可以使用 · 技能在这一版保存之后有了新版本；任务使用开始时已启用的版本。',
      '已删除的技能 · 用于：全部可使用技能的成员 · 这个 Skill 不存在。',
    ]);
    expect(card(COMPOSITE.id).querySelector('details.procedure-previous-versions')!.textContent).toContain('已删除的技能');
    for (const hidden of [SKILL_A, SKILL_B, SKILL_GONE, REVISION(SKILL_A), 'an-earlier-revision', first!.categoryId]) expect(root.textContent).not.toContain(hidden);
    // A card stays one list item: the runners count them.
    expect(root.querySelectorAll('.knowledge-procedure-list li')).toHaveLength(cards);
  });

  it('offers no Skill to a 工序 that only runs deterministic checks on this computer', async () => {
    const { saves, skillLibrary } = await library([projected(LOCAL)], [detail(entry(SKILL_A, '校对'))]);
    const form = await rewrite(LOCAL.id);
    expect(form.querySelector('[data-procedure-skills-field]')!.textContent).toBe('引用的技能确定性检查只在本机运行，不使用技能。');
    expect(skillLibrary).not.toHaveBeenCalled();
    await submit(form);
    expect('skills' in saves[0]!).toBe(false);
  });
});

describe('工序推荐 and Skills', () => {
  it('says why no Skill is a candidate only in the service\'s own sentence, once a recommendation is read', async () => {
    setTechnicalLayerVisible(true);
    const slot = new MiniElement('section'); miniDocument.body.append(slot);
    const answer = { status: 'none', note: '没有合适的工序。', candidates: [], intentDigest: 'i'.repeat(64), excludedSkillReason: '外部 Skill 是工序可以引用的方法资料，不是可运行的工序，不参与工序推荐。' } as unknown as ProcedureRecommendationProjection;
    const surface = mountProcedureRecommendation({ root: slot as unknown as HTMLElement, state: new ProcedureRecommendationSelection(), api: { recommendProcedures: async () => answer },
      input: () => ({ goal: '审阅', taskKind: 'review-run', scope: 'whole', categoryIds: [] }), choose: () => undefined, browse: () => undefined, edit: () => undefined });
    expect(slot.textContent).not.toContain('Skill');
    await surface.load();
    expect(slot.textContent).toContain(answer.excludedSkillReason);
    expect(slot.textContent).not.toContain('没有执行器');
  });
});

describe('引用的技能 saved by the product\'s own owners', () => {
  it('saves what the form sends through the request frame, keeps a deleted Skill through an edit of another, and grants nothing', async () => {
    // The Skill library and the 工序 store are the shipped ones over one in-memory database; the Skills are synthetic.
    const bridge = await openSkillLibraryBridge({});
    try {
      seedPreinstalledProcedures(bridge.db);
      const keep = (name: string): string => bridge.skills.keep(acquireSkillFiles({ source: `https://example.invalid/synthetic/${name}`, files: Object.entries({
        'SKILL.md': `---\nname: ${name}\ndescription: Synthetic.\n---\n\n先读 [体例](style.md)。\n`, 'style.md': '体例' }).map(([path, value]) => ({ path, bytes: Buffer.from(value) })) })).skillId;
      const first = keep('proofread'), second = keep('citations');
      const revision = bridge.skills.currentRevisionId(first);
      const api = { listBooks: async () => ({ items: [], nextCursor: null }), skillLibrary: bridge.skillLibrary, procedureLibrary: async (command: unknown) => {
        const request = decodeRequest(new TextEncoder().encode(JSON.stringify({ id: randomUUID(), op: 'procedureLibrary', input: command })));
        if (request.op !== 'procedureLibrary') throw new Error('unexpected operation');
        if (request.input.action === 'save') saveProcedureDefinition(bridge.db, request.input.input, new Date());
        return JSON.parse(JSON.stringify(readProcedureLibrary(bridge.db))) as unknown;
      } } as unknown as RendererApi;
      const open = async (): Promise<MiniElement> => {
        root.replaceChildren();
        await mountEditableProcedureLibrary(root as unknown as HTMLElement, api, vi.fn(), (error, fallback) => (error as { message?: string } | null)?.message ?? fallback);
        await settle();
        const form = await rewrite(SINGLE.id); await settle();
        return form;
      };
      const save = async (form: MiniElement): Promise<void> => { await submit(form); await settle(); };
      const savedSkills = () => inspectProcedureDefinition(bridge.db, SINGLE.id).document.skills;
      const granted = (): number => Number(bridge.db.prepare('SELECT count(*) AS n FROM imported_skill_execution_events').get()!.n);

      let form = await open();
      await add(first); await settle();
      tick(control(`file:${first}:style.md`), true);
      await save(form);
      expect(savedSkills()).toEqual([{ skillId: first, references: ['style.md'], revisionId: revision, name: 'proofread' }]);
      expect(card(SINGLE.id).querySelector('[data-procedure-skill]')!.textContent).toContain('proofread · 参考文件：style.md');

      // The Skill is deleted from the library: the version still names it, and adding another leaves it exactly as it was.
      const author = new SkillAuthoring(bridge.db);
      author.retire(first, author.previewRetirement(first).reviewDigest);
      form = await open();
      expect(form.querySelector(`[data-procedure-skill="${first}"]`)!.dataset['procedureSkillState']).toBe('unreadable');
      await add(second); await settle();
      await save(form);
      const both = [{ skillId: first, references: ['style.md'], revisionId: revision, name: 'proofread' }, { skillId: second, revisionId: bridge.skills.currentRevisionId(second), name: 'citations' }];
      expect(savedSkills()).toEqual(both);

      // A save that says nothing of Skills keeps them; removing every one clears them.
      form = await open();
      form.querySelector('[data-procedure-field="title"]')!.value = '只改了名称';
      await save(form);
      expect([inspectProcedureDefinition(bridge.db, SINGLE.id).document.title, savedSkills()]).toEqual(['只改了名称', both]);
      form = await open();
      control(`remove:${first}`).click(); control(`remove:${second}`).click();
      await save(form);
      expect(Object.keys(inspectProcedureDefinition(bridge.db, SINGLE.id).document)).not.toContain('skills');
      // Naming a Skill on a 工序, four saves over, enabled nothing and granted nothing.
      expect(granted()).toBe(0);
    } finally { bridge.close(); }
  });
});
