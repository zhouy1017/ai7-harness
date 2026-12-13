import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { acquireSkillFiles, acquireSkillPackage } from '../../src/service/imported-skills.js';
import { SkillAuthoring } from '../../src/service/skill-authoring.js';
import type { SkillDetail, SkillLibraryRendererApi } from '../../src/shared/protocol/skill-library.js';
import { openSkillLibraryBridge, serveSkillLibrary, type SkillLibraryBridge } from '../support/skill-library-bridge.js';

const text = '---\nname: synthetic\ndescription: Check style.\n---\nSee [style](refs/style.md).';
const entries = [{ path: 'SKILL.md', text }, { path: 'refs/style.md', text: '合成示例' }];
let folder: string, path: string, bridge: SkillLibraryBridge, author: SkillAuthoring;
let call: SkillLibraryRendererApi['skillLibrary'];
const picker = vi.fn<() => Promise<{ canceled: boolean; filePath: string }>>();
const inspect = (skillId: string) => call<'inspect'>({ action: 'inspect', skillId });
const command = ({ skillId, revisionId, reviewDigest }: SkillDetail) => ({ action: 'export' as const, skillId, revisionId, reviewDigest });
const save = (detail: SkillDetail) => call<'export'>(command(detail));
function confirm(source?: { kind: 'edit' | 'copy'; revisionId: string }) {
  const draft = author.start(source ? { source } : { entries });
  return author.confirm(draft, author.preview(draft).reviewDigest).revision;
}
beforeEach(async () => {
  folder = fs.mkdtempSync(join(tmpdir(), 'skill-export-'));
  path = join(folder, 'synthetic.zip');
  bridge = await openSkillLibraryBridge({});
  author = new SkillAuthoring(bridge.db);
  const library = bridge.restart(false);
  picker.mockReset().mockResolvedValue({ canceled: false, filePath: path });
  call = await serveSkillLibrary(() => library, () => bridge.requireAuthority(), picker);
});
afterEach(() => {
  vi.restoreAllMocks();
  bridge.close();
  fs.rmSync(folder, { recursive: true });
});

it.each(['local copy', 'external', 'partial'])('round-trips only the reviewed text of a %s through the ZIP importer', async kind => {
  const source = entries.map(({ path, text }) => ({ path: 'wrapped/' + path, bytes: Buffer.from(
    kind === 'partial' ? text.replace('name:', 'model: synthetic\nname:') : text) }));
  const original = author.skills.keep(acquireSkillFiles({ source: 'synthetic-source', files: source }));
  const selected = kind === 'local copy' ? confirm({ kind: 'copy', revisionId: original.revisionId }) : original;
  const detail = await inspect(selected.skillId);
  expect(detail.verdict).toBe(kind === 'partial' ? 'partial' : 'compatible');
  expect(await save(detail)).toEqual({ status: 'saved' });
  const acquired = await acquireSkillPackage(path);
  expect(acquired.files.map(file => [file.path, file.base64])).toEqual(source.map(file => [file.path.slice(8), file.bytes.toString('base64')]));
  const imported = author.skills.keep(acquired);
  expect((await inspect(imported.skillId)).use.state).toBe('never');
  expect(bridge.db.prepare('SELECT count(*) AS n FROM imported_skill_execution_events').get()!.n).toBe(0);
});

it('refuses the whole package when a referenced text is withheld', async () => {
  const files = entries.map(file => ({ path: file.path, bytes: Buffer.from(file.path === 'SKILL.md' ? text : '\x60\x60\x60bash\nrun\n\x60\x60\x60') }));
  const detail = await inspect(author.skills.keep(acquireSkillFiles({ source: 'withheld', files })).skillId);
  expect(detail.verdict).toBe('partial');
  await expect(save(detail)).rejects.toMatchObject({ code: 'SKILL_EXPORT_INVALID' });
  expect(picker).not.toHaveBeenCalled();
  expect(fs.readdirSync(folder)).toEqual([]);
});

it('refuses path injection and unsafe packages before opening a picker', async () => {
  const input = { ...command(await inspect(confirm().skillId)), path };
  await expect(call(input)).rejects.toBeDefined();
  for (const extra of ['script.js', 'image.png', 'CON.txt']) {
    const revision = author.skills.keep(acquireSkillFiles({ source: extra, files: [...entries, { path: extra, text: 'synthetic' }]
      .map(file => ({ path: file.path, bytes: Buffer.from(file.text) })) }));
    await expect(save(await inspect(revision.skillId))).rejects.toBeDefined();
  }
  expect(picker).not.toHaveBeenCalled();
  expect(fs.readdirSync(folder)).toEqual([]);
});

it.each(['cancel', 'edit', 'retire', 'authority', 'grant change', 'denied', 'unreachable'])('does not publish after %s', async change => {
  const detail = await inspect(confirm().skillId);
  picker.mockImplementationOnce(async () => {
    if (change === 'edit') confirm({ kind: 'edit', revisionId: detail.revisionId });
    if (change === 'retire') author.retire(detail.skillId, author.previewRetirement(detail.skillId).reviewDigest);
    if (change === 'grant change') await call({ ...command(detail), action: 'opt-in', mode: 'manual', scope: { kind: 'all-books' }, acceptedOmissions: [] });
    if (change === 'authority') bridge.requireAuthority = () => { throw Error('revoked'); };
    if (change === 'unreachable') throw Error(path);
    return { canceled: change === 'cancel', filePath: path };
  });
  if (change === 'denied') bridge.requireAuthority = () => { throw Error('denied'); };
  if (change === 'cancel') expect(await save(detail)).toEqual({ status: 'cancelled' });
  else await expect(save(detail)).rejects.toBeDefined();
  expect(picker).toHaveBeenCalledTimes(change === 'denied' ? 0 : 1);
  expect(fs.readdirSync(folder)).toEqual([]);
});

it.each(['../invalid.txt', 'CON.zip', 'a.zip:stream.zip', 'skill.zip.exe'])('rejects an invalid picker filename %s', async name => {
  picker.mockResolvedValueOnce({ canceled: false, filePath: name.startsWith('.') ? name : join(folder, name) });
  await expect(save(await inspect(confirm().skillId))).rejects.toMatchObject({ code: 'SKILL_EXPORT_NAME' });
  expect(fs.readdirSync(folder)).toEqual([]);
});

it('distinguishes a competing file from a write error and preserves the existing file', async () => {
  const detail = await inspect(confirm().skillId);
  vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => { throw Error(path); });
  await expect(save(detail)).rejects.toEqual({ code: 'SKILL_EXPORT_FAILED', message: '未能导出技能包，请换一个可写的本地文件夹。' });
  expect(fs.readdirSync(folder)).toEqual([]);
  const link = fs.linkSync;
  vi.spyOn(fs, 'linkSync').mockImplementationOnce((from, to) => {
    fs.writeFileSync(path, 'existing');
    link(from, to);
  });
  await expect(save(detail)).rejects.toMatchObject({ code: 'SKILL_EXPORT_EXISTS' });
  expect(fs.readdirSync(folder)).toEqual(['synthetic.zip']);
  vi.spyOn(fs, 'unlinkSync').mockImplementationOnce(() => { throw Error('cleanup'); });
  await expect(save(detail)).rejects.toMatchObject({ code: 'SKILL_EXPORT_EXISTS' });
  expect(fs.readFileSync(path, 'utf8')).toBe('existing');
});

it('still reports publication when cleanup fails', async () => {
  vi.spyOn(fs, 'unlinkSync').mockImplementationOnce(() => { throw Error('cleanup'); });
  expect(await save(await inspect(confirm().skillId))).toEqual({ status: 'saved' });
  expect((await acquireSkillPackage(path)).files).toHaveLength(2);
});
