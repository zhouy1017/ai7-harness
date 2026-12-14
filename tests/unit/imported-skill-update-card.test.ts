import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ImportedSkillAcquisitionProjection, ImportedSkillHistoryEntry, ImportedSkillRevisionProjection, ImportedSkillsProjection, ImportedSkillUpdateCandidateProjection,
  ImportedSkillUpdateCheckProjection, ImportedSkillUpdateRuleProjection, RendererApi, SkillUpdateReview,
} from '../../src/shared/protocol.js';
import { mountSkillVersions } from '../../src/renderer/imported-skills.js';
import {
  IMPORTED_SKILL_RULE_CREATE_LABEL, IMPORTED_SKILL_UPDATE_ACCEPT_LABEL, IMPORTED_SKILL_UPDATE_CHECK_LABEL, IMPORTED_SKILL_UPDATE_DISPOSITION_LABELS, importedSkillHistoryLine,
} from '../../src/renderer/imported-skill-labels.js';
import { SKILL_MERGE_UNRESOLVED } from '../../src/renderer/skill-management-labels.js';
import { installMiniDom, miniDocument, type MiniElement } from '../support/mini-dom.js';
import { collectTechnicalDisclosures, setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { expectNoTechnicalText } from '../support/technical-layer-scan.js';

// Unit (L1) suite for a Skill's 版本与更新 under 知识库 › 技能库 (Issue #89; ADR 0090 §3; Issue #1772) on a minimal DOM: what 检查更新 discloses before keeping,
// the candidate's three-way report and the side the editor picks for each conflicting file (K5), an adoption of a candidate that is
// not clean waiting for the editor's confirmation, the rule waiting for its confirmation line, and 回到此版本 offered on every
// revision but the current one. The reviewed reading (`update-preview`) is a typed stand-in here; the real one is read in
// `skill-management-page.test.ts`.

const SKILL = randomUUID();
const [FIRST, SECOND] = [randomUUID(), randomUUID()];
const CANDIDATE = randomUUID();
const CONFIRMATION = '自动采纳无冲突、校验通过、未扩权的更新';
const CEILING = { requestedCapabilities: [], executor: false, runSourceScope: 'none', provider: false, effect: false, credentials: false, network: false, backgroundAnalysis: false, apply: false } as const;
const REPORT = { preserved: ['SKILL.md'], mapped: [], reviewRequired: [], unsupported: [] };
const file = { path: 'SKILL.md', bytes: 4, sha256: 'a'.repeat(64), base64: Buffer.from('文本').toString('base64') };

function revision(revisionId: string, ordinal: number, state: ImportedSkillRevisionProjection['state'] = 'pending-validation'): ImportedSkillRevisionProjection {
  return {
    skillId: SKILL, revisionId, ordinal, name: 'synthetic-style-review', sourceRevision: `1.${ordinal}.0`, kind: 'DSH Skill', state, stateLabel: state === 'pending-validation' ? '待验证' : '已启用',
    snapshotId: randomUUID(), previousRevisionId: ordinal === 1 ? null : FIRST, sourcePath: '/synthetic/skill', snapshotSha256: 'b'.repeat(64), workingSha256: 'c'.repeat(64),
    files: [file], workingFiles: [file], license: null, notices: [], conversion: REPORT, reasons: [], enabledBooks: [], ceiling: CEILING, previewDigest: 'd'.repeat(64), createdAt: '2026-10-17T00:00:00.000Z',
  };
}
const history = (current: string): ImportedSkillHistoryEntry[] => [[SECOND, 2], [FIRST, 1]].map(([revisionId, ordinal]) => ({
  revisionId: revisionId as string, ordinal: ordinal as number, state: 'pending-validation', stateLabel: '待验证', sourceRevision: `1.${ordinal}.0`, previousRevisionId: ordinal === 1 ? null : FIRST,
  createdAt: '2026-10-17T00:00:00.000Z', current: revisionId === current, origin: ordinal === 1 ? 'import' : 'adopt', selectedReason: revisionId === current ? 'adopt' : null,
}));
function candidate(disposition: ImportedSkillUpdateCandidateProjection['disposition'], over: Partial<ImportedSkillUpdateCandidateProjection> = {}): ImportedSkillUpdateCandidateProjection {
  const conflict = disposition === 'conflict';
  return {
    candidateId: CANDIDATE, skillId: SKILL, disposition, status: 'open', stale: false, adoptedBy: null, adoptedRevisionId: null, incomingName: 'synthetic-style-review', incomingSourceRevision: '1.9.0',
    createdAt: '2026-10-17T00:00:00.000Z', prior: { snapshotId: randomUUID(), sha256: 'e'.repeat(64), sourceRevision: '1.0.0' }, working: { revisionId: SECOND, ordinal: 2, sha256: 'f'.repeat(64) },
    incoming: { snapshotId: randomUUID(), sha256: '9'.repeat(64), sourcePath: '/synthetic/v9' },
    files: [{ path: 'SKILL.md', change: conflict ? 'conflict' : 'upstream', priorSha256: 'a'.repeat(64), workingSha256: conflict ? 'b'.repeat(64) : 'a'.repeat(64), incomingSha256: 'c'.repeat(64) },
      { path: 'resources/note.md', change: 'unchanged', priorSha256: null, workingSha256: null, incomingSha256: null }],
    validator: { state: 'validated', reasons: [] }, authorityChanges: disposition === 'authority-change' ? ['新增资源类别：scripts/'] : [], conflicts: conflict ? ['SKILL.md'] : [],
    acceptItems: disposition === 'clean' ? [] : conflict ? ['文件冲突：SKILL.md'] : ['新增资源类别：scripts/'], reviewDigest: '8'.repeat(64), ...over,
  };
}
const READING = '7'.repeat(64);
/** `skillLibrary` as far as this card uses it: the reviewed reading of `read`, and `resolved` for the adoption. */
function library(read: ImportedSkillUpdateCandidateProjection, resolved: unknown = { status: 'adopted', revisionId: randomUUID() }) {
  const side = (text: string) => [{ path: 'SKILL.md', text }];
  const reading: SkillUpdateReview = {
    skillId: read.skillId, revisionId: SECOND, original: side('原文'), local: side('本地'), upstream: side('上游'), changes: read.files, conflicts: read.conflicts, acceptItems: read.acceptItems, reviewDigest: READING,
  };
  return vi.fn(async (command: { action: string }) => command.action === 'update-preview' ? reading : resolved);
}
const rule = (active: boolean): ImportedSkillUpdateRuleProjection => ({ active, ruleId: active ? randomUUID() : null, confirmation: CONFIRMATION, since: active ? '2026-10-17T08:30:00.000Z' : null, history: active ? [{ action: 'create', recordedAt: '2026-10-17T08:30:00.000Z' }] : [] });

let uninstall: () => void;
let root: MiniElement;
beforeEach(() => { uninstall = installMiniDom(); root = miniDocument.createElement('section'); miniDocument.body.append(root); });
afterEach(() => { uninstall(); });

const flush = async (): Promise<void> => { for (let index = 0; index < 8; index += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };
const text = (selector: string): string => root.querySelector(selector)?.textContent ?? '';
const button = (action: string, within = ''): MiniElement | null => root.querySelector(`${within} [data-skill-action="${action}"]`.trim());
async function click(action: string, within = ''): Promise<void> {
  const target = button(action, within);
  expect(target, `button ${action}`).not.toBeNull();
  target!.click();
  await flush();
}
async function mount(page: Partial<ImportedSkillsProjection>, api: Record<string, unknown> = {}) {
  const current = revision(SECOND, 2);
  const projection: ImportedSkillsProjection = {
    skills: [{ skillId: SKILL, revisionId: SECOND, ordinal: 2, name: current.name, sourceRevision: current.sourceRevision, kind: 'DSH Skill', state: current.state, stateLabel: current.stateLabel }],
    nextBefore: null, revision: current, history: history(SECOND), candidates: [], rule: rule(false), ...page,
  };
  const calls: Array<[string, unknown]> = [];
  const wrapped = new Proxy({
    inspectImportedSkills: async () => projection, listBooks: async () => ({ items: [], nextCursor: null }), skillLibrary: library(candidate('clean')), ...api,
  } as Record<string, unknown>, { get: (target, key: string) => typeof target[key] === 'function' ? async (input: unknown) => { calls.push([key, input]); return (target[key] as (value: unknown) => unknown)(input); } : target[key] });
  const statuses: string[] = [];
  const changed = vi.fn();
  const mounted = mountSkillVersions({ root: root as unknown as HTMLElement, api: wrapped as unknown as RendererApi, setStatus: (value) => { statuses.push(value); }, errorMessage: (error, fallback) => error instanceof Error ? error.message : fallback, changed });
  await mounted.load(current.revisionId);
  await flush();
  return { calls, statuses, changed };
}

describe('the foreign Skill card: history and the way back (REUSE-035)', () => {
  it('shows an editor the versions without the record identities, digests or the path on this machine', async () => {
    setTechnicalLayerVisible(false);
    try {
      await mount({});
      collectTechnicalDisclosures(root as unknown as HTMLElement);
      expect(root.textContent).toContain('版本历史');
      expect(root.textContent).not.toContain('/synthetic/skill');
      expect(root.textContent).not.toContain('SHA-256');
      expect(root.textContent).not.toContain('字节');
      expectNoTechnicalText(root);
    } finally { setTechnicalLayerVisible(true); }
  });
  it('marks the current revision, offers 回到此版本 on every other one, and says what it does not restore', async () => {
    const { calls } = await mount({});
    expect(root.querySelectorAll('[data-skill-revision]').map((item) => [item.dataset['skillRevision'], item.dataset['skillCurrent']])).toEqual([[SECOND, 'true'], [FIRST, 'false']]);
    expect(text(`[data-skill-revision="${SECOND}"]`)).toContain(importedSkillHistoryLine(history(SECOND)[0]!));
    expect(text(`[data-skill-revision="${SECOND}"]`)).toContain('当前');
    expect(button('rollback', `[data-skill-revision="${SECOND}"]`)).toBeNull();
    expect(text('[data-skill-updates]')).toContain('不改写历史，也不恢复它之前的启用');
    await click('rollback', `[data-skill-revision="${FIRST}"]`);
    // (a rollback answers a revision the service returns; this fake has none, so only the call is asserted)
    expect(calls.map(([name]) => name)).toContain('inspectImportedSkills');
  });

  it('calls the rollback with the Skill and the revision chosen, then reads that revision', async () => {
    const rollback = vi.fn(async (input: { skillId: string; revisionId: string }) => revision(input.revisionId, 1));
    const { calls, changed } = await mount({}, { rollbackImportedSkill: rollback });
    await click('rollback', `[data-skill-revision="${FIRST}"]`);
    expect(rollback).toHaveBeenCalledWith({ skillId: SKILL, revisionId: FIRST });
    expect(calls.at(-1)).toEqual(['inspectImportedSkills', { revisionId: FIRST, before: null }]);
    // The page reads the Skill again: a use confirmed for the version left behind no longer stands.
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('shows an earlier version\'s own files as text with 查看此修订, and offers no validation, installation or enabling of its own', async () => {
    const { calls, changed } = await mount({});
    await click('inspect-revision', `[data-skill-revision="${FIRST}"]`);
    expect(calls.at(-1)).toEqual(['inspectImportedSkills', { revisionId: FIRST, before: null }]);
    expect(text('[data-skill-revision-view]')).toContain('文本');
    expect(button('validate') ?? button('install') ?? button('enable')).toBeNull();
    expect(changed).not.toHaveBeenCalled();
  });

  it('heads a version whose history row is no longer at hand with its number alone, and never calls it an import', async () => {
    let rows = history(SECOND);
    const read = async ({ revisionId }: { revisionId: string | null }): Promise<ImportedSkillsProjection> => ({
      skills: [], nextBefore: null, revision: revisionId === FIRST ? revision(FIRST, 1) : revision(SECOND, 2), history: rows, candidates: [], rule: rule(false),
    });
    setTechnicalLayerVisible(false);
    try {
      await mount({}, { inspectImportedSkills: read, createImportedSkillUpdateRule: async () => rule(true) });
      await click('inspect-revision', `[data-skill-revision="${FIRST}"]`);
      expect(text('[data-skill-revision-view] h4')).toBe('第 1 版 · 导入');
      // The records are read again and no longer list that version: what is still on screen says only which version it is.
      rows = rows.slice(0, 1);
      await click('rule-create');
      expect(text('[data-skill-revision-view] h4')).toBe('第 1 版');
    } finally { setTechnicalLayerVisible(true); }
  });
});

describe('the foreign Skill card: checking an update from a file (REUSE-032)', () => {
  const disclosure = (relation: ImportedSkillUpdateCheckProjection['relation']): ImportedSkillUpdateCheckProjection => ({
    skillId: SKILL, relation, candidate: null,
    acquisition: {
      acquisitionId: randomUUID(), name: 'synthetic-style-review', sourceRevision: '1.9.0', kind: 'DSH Skill', sourcePath: '/synthetic/v9', contentSha256: '7'.repeat(64), license: 'MIT', notices: [],
      files: [{ path: 'SKILL.md', bytes: 4, sha256: 'a'.repeat(64) }], conversion: REPORT, ceiling: CEILING, problems: [], keepable: true, keptRevisionId: null,
    } satisfies ImportedSkillAcquisitionProjection,
  });

  it('keeps a newer package as an inert candidate as soon as the file is chosen (Issue #1410 item 27)', async () => {
    const read = disclosure('newer');
    const check = vi.fn(async (input: { skillId: string; kind?: string; keep?: string }) => 'keep' in input ? { ...read, candidate: candidate('clean') } : read);
    await mount({}, { checkImportedSkillUpdate: check });
    expect(button('check-update')?.textContent).toBe(IMPORTED_SKILL_UPDATE_CHECK_LABEL);
    expect(text('[data-skill-updates]')).toContain('不联网，不读取图书内容，不运行任何内容');
    await click('check-update');
    expect(check).toHaveBeenNthCalledWith(1, { skillId: SKILL, kind: 'zip' });
    expect(check).toHaveBeenLastCalledWith({ skillId: SKILL, keep: read.acquisition.acquisitionId });
    expect(root.querySelector('[data-skill-update-check]')).toBeNull();
    expect(root.querySelector('[data-skill-candidate]')?.dataset['skillDisposition']).toBe('clean');
  });

  it.each(['same-as-current', 'already-kept'] as const)('shows %s and does not offer to keep it', async (relation) => {
    await mount({}, { checkImportedSkillUpdate: async () => disclosure(relation) });
    await click('check-update-directory');
    expect(button('keep-update')?.disabled).toBe(true);
    expect(text('[data-skill-update-check]')).not.toContain('这是一个新的版本');
  });

  it('does nothing when the picker is cancelled', async () => {
    await mount({}, { checkImportedSkillUpdate: async () => null });
    await click('check-update');
    expect(root.querySelector('[data-skill-update-check]')).toBeNull();
  });
});

describe('the foreign Skill card: a candidate and its adoption (REUSE-033)', () => {
  const summary = (read: ImportedSkillUpdateCandidateProjection) => ({
    candidateId: read.candidateId, skillId: read.skillId, disposition: read.disposition, status: read.status, stale: read.stale, adoptedBy: read.adoptedBy, adoptedRevisionId: read.adoptedRevisionId,
    incomingName: read.incomingName, incomingSourceRevision: read.incomingSourceRevision, createdAt: read.createdAt,
  });

  it('adopts a clean candidate in one act over its reviewed reading, and says the new version does not carry the earlier use over', async () => {
    const clean = candidate('clean');
    const adopted = candidate('clean', { status: 'adopted', adoptedBy: 'editor', adoptedRevisionId: randomUUID() });
    const skills = library(clean);
    await mount({ candidates: [summary(clean)] }, { inspectImportedSkillUpdate: vi.fn().mockResolvedValueOnce(clean).mockResolvedValue(adopted), skillLibrary: skills });
    await click('open-candidate');
    expect(text('[data-skill-candidate]')).toContain('三方对照');
    expect(text('[data-skill-candidate]')).toContain('不会沿用原来的启用');
    expect(root.querySelector('[data-skill-field="accept"]')).toBeNull();
    expect(button('adopt')?.disabled).toBe(false);
    await click('adopt');
    expect(skills).toHaveBeenLastCalledWith({ action: 'update-resolve', candidateId: CANDIDATE, reviewDigest: READING, acceptItems: [], resolutions: [] });
    expect(root.querySelector('[data-skill-candidate]')?.dataset['skillCandidateStatus']).toBe('adopted');
  });

  it('lists each file with its change and says what 采纳 accepts on a candidate that is not clean, with no box to tick first', async () => {
    const risky = candidate('authority-change');
    const skills = library(risky);
    await mount({ candidates: [summary(risky)] }, { inspectImportedSkillUpdate: async () => risky, skillLibrary: skills });
    await click('open-candidate');
    expect(text('[data-skill-candidate]')).toContain(IMPORTED_SKILL_UPDATE_DISPOSITION_LABELS['authority-change']);
    expect(text('[data-skill-candidate]')).toContain('新增资源类别：scripts/');
    expect(text('[data-skill-candidate]')).toContain('校验结果：通过');
    expect(root.querySelectorAll('[data-skill-file]').map((item) => [item.dataset['skillFile'], item.dataset['skillFileChange']])).toEqual([['SKILL.md', 'upstream'], ['resources/note.md', 'unchanged']]);
    expect(root.querySelector('[data-skill-field="accept"]')).toBeNull();
    expect(text('[data-skill-candidate]')).toContain(IMPORTED_SKILL_UPDATE_ACCEPT_LABEL);
    expect(button('adopt')?.disabled).toBe(false);
    await click('adopt');
    expect(skills).toHaveBeenLastCalledWith({ action: 'update-resolve', candidateId: CANDIDATE, reviewDigest: READING, acceptItems: ['新增资源类别：scripts/'], resolutions: [] });
  });

  it('gives a conflicting file no side until the editor picks one, shows its three texts, and adopts with exactly that choice', async () => {
    const conflict = candidate('conflict');
    const skills = library(conflict);
    await mount({ candidates: [summary(conflict)] }, { inspectImportedSkillUpdate: async () => conflict, skillLibrary: skills });
    await click('open-candidate');
    expect(text('[data-skill-candidate]')).toContain('不会自动合并，也不替你选');
    expect(root.querySelectorAll('[data-skill-merge-choice]').map((radio) => [radio.dataset['skillMergeChoice'], radio.checked])).toEqual([['local', false], ['upstream', false]]);
    await click('adopt');
    expect(text('[data-skill-merge-notice]')).toBe(SKILL_MERGE_UNRESOLVED);
    expect(skills.mock.calls.map(([command]) => command.action)).toEqual(['update-preview']);
    await click('merge-texts', '[data-skill-file="SKILL.md"]');
    expect(root.querySelectorAll('[data-skill-merge-texts="SKILL.md"] pre').map((side) => side.textContent)).toEqual(['原文', '本地', '上游']);
    const upstream = root.querySelector('[data-skill-merge-choice="upstream"]')!;
    upstream.checked = true; upstream.dispatchEvent({ type: 'change', bubbles: true });
    await click('adopt');
    expect(skills).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'update-resolve', acceptItems: ['文件冲突：SKILL.md'], resolutions: [{ path: 'SKILL.md', choice: 'upstream' }] }));
  });

  it.each(['open', 'stale', 'adopted'] as const)('says that the source changed without the place on this machine on an %s card, and keeps every other warning', async (state) => {
    // An invented place: the record of a local file put in place of a GitHub source names it, and only the technical layer reads it.
    const recorded = '来源改变：github.com/synthetic/skills/checks/proofread → D:/Invented-Place/编辑部/skills/newer';
    const moved = candidate('authority-change', {
      authorityChanges: ['新增资源类别：scripts/', recorded], acceptItems: ['新增资源类别：scripts/', recorded],
      ...(state === 'stale' ? { stale: true } : state === 'adopted' ? { status: 'adopted' as const, adoptedBy: 'editor' as const, adoptedRevisionId: randomUUID() } : {}),
    });
    const skills = library({ ...moved, acceptItems: ['新增资源类别：scripts/', '来源改变：从 GitHub 改为本机文件'] });
    setTechnicalLayerVisible(false);
    try {
      await mount({ candidates: [summary(moved)] }, { inspectImportedSkillUpdate: async () => moved, skillLibrary: skills });
      await click('open-candidate');
      collectTechnicalDisclosures(root as unknown as HTMLElement);
      const card = root.querySelector('[data-skill-candidate]')!;
      expect(card.textContent).toContain('来源改变：从 GitHub 改为本机文件');
      expect(card.textContent).toContain('新增资源类别：scripts/');
      const said = [root.textContent, ...root.querySelectorAll('*').flatMap((node) => [...node.attributes.values()])].join('\n');
      expect(said).not.toMatch(/Invented-Place|编辑部/u);
      if (state === 'open') {
        // What 采纳 accepts is the reviewed reading's own list, sent back as it was read.
        await click('adopt');
        expect(skills).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'update-resolve', reviewDigest: READING, acceptItems: ['新增资源类别：scripts/', '来源改变：从 GitHub 改为本机文件'] }));
      } else expect(button('adopt')).toBeNull();
    } finally { setTechnicalLayerVisible(true); }
    await mount({ candidates: [summary(moved)] }, { inspectImportedSkillUpdate: async () => moved, skillLibrary: skills });
    await click('open-candidate');
    expect(text('[data-skill-candidate]')).toContain(recorded);
  });

  it('offers neither adoption nor a choice on a stale, adopted or dismissed candidate, and dismisses with a record kept', async () => {
    const stale = candidate('clean', { stale: true });
    const dismiss = vi.fn(async () => candidate('clean', { status: 'dismissed' }));
    await mount({ candidates: [summary(stale)] }, { inspectImportedSkillUpdate: async () => stale, dismissImportedSkillUpdate: dismiss });
    await click('open-candidate');
    expect(button('adopt')).toBeNull();
    expect(text('[data-skill-candidate]')).toContain('需重新检查更新');
    const open = candidate('clean');
    await mount({ candidates: [summary(open)] }, { inspectImportedSkillUpdate: async () => open, dismissImportedSkillUpdate: dismiss });
    await click('open-candidate');
    await click('dismiss');
    expect(dismiss).toHaveBeenCalledWith({ candidateId: CANDIDATE });
  });
});

describe('the foreign Skill card: the Artifact Update Rule (REUSE-034)', () => {
  it('states the confirmation line beside 创建 and creates the rule in one click, and revokes it with 撤销', async () => {
    const create = vi.fn(async () => rule(true));
    const revoke = vi.fn(async () => rule(false));
    await mount({ rule: rule(false) }, { createImportedSkillUpdateRule: create, revokeImportedSkillUpdateRule: revoke });
    expect(root.querySelector('[data-skill-rule]')?.dataset['skillRule']).toBe('inactive');
    expect(button('rule-create')?.textContent).toBe(IMPORTED_SKILL_RULE_CREATE_LABEL);
    expect(button('rule-create')?.disabled).toBe(false);
    expect(root.querySelector('[data-skill-field="rule-confirm"]')).toBeNull();
    expect(text('[data-skill-rule]')).toContain(`我确认：${CONFIRMATION}`);
    expect(text('[data-skill-rule]')).toContain('不会启用任何东西');
    await click('rule-create');
    expect(create).toHaveBeenCalledWith({ skillId: SKILL, confirmation: CONFIRMATION });
    await mount({ rule: rule(true) }, { createImportedSkillUpdateRule: create, revokeImportedSkillUpdateRule: revoke });
    expect(root.querySelector('[data-skill-rule]')?.dataset['skillRule']).toBe('active');
    expect(button('rule-create')).toBeNull();
    await click('rule-revoke');
    expect(revoke).toHaveBeenCalledWith({ skillId: SKILL });
  });
});
