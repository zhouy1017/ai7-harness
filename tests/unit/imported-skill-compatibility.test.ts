import { describe, expect, it } from 'vitest';
import { assessSkillText, type SkillCompatibility } from '../../src/service/imported-skill-compatibility.js';
import { acquireSkillFiles } from '../../src/service/imported-skills.js';

/** Synthetic packages only: a path to its text or bytes, admitted the way any fetched package is. */
const assess = (files: Readonly<Record<string, string | Uint8Array>>): SkillCompatibility => assessSkillText(acquireSkillFiles({
  source: 'https://example.invalid/synthetic/skill', files: Object.entries(files).map(([path, text]) => ({ path, bytes: typeof text === 'string' ? Buffer.from(text) : text })),
}).files);
const skill = (body: string, fields = ''): string => `---\nname: synthetic-check\ndescription: Synthetic reference checking.\n${fields}---\n\n${body}\n`;
const codes = (assessed: SkillCompatibility): string[] => assessed.blocking.map((finding) => finding.code);

describe('what of a Skill package can be used as text (#1772 K0)', () => {
  it('accepts a text Skill with its linked, named and onward references, inside one enclosing directory', () => {
    const assessed = assess({
      'pkg/SKILL.md': skill('先读[体例](references/style.md#dates)，再按references/terms.csv核对。见 https://example.invalid/guide 。'),
      'pkg/references/style.md': '日期写法见 [dates](dates.json)。', 'pkg/references/dates.json': '{"form":"YYYY-MM-DD"}', 'pkg/references/terms.csv': 'a,b', 'pkg/LICENSE': 'MIT',
    });
    expect(assessed).toMatchObject({ verdict: 'compatible', name: 'synthetic-check', manualOnly: false, blocking: [], omissions: [], undeclared: [], tools: [] });
    expect(assessed.instructions?.path).toBe('SKILL.md');
    expect(assessed.references.map((file) => file.path)).toEqual(['references/dates.json', 'references/style.md', 'references/terms.csv']);
  });

  it('reads the front matter public Skills are written in', () => {
    const assessed = assess({ 'SKILL.md': '---\nname: "synthetic: one"\ndescription: >-\n  Checks style & grammar!\n  In two lines.\nmetadata:\n  author: synthetic\ntags: [a, b]\nallowed-tools:\n- Read\n- WebSearch\ndisable-model-invocation: true\n---\nRead it.' });
    expect(assessed).toMatchObject({ verdict: 'compatible', name: 'synthetic: one', description: 'Checks style & grammar! In two lines.', manualOnly: true });
    expect(assessed.tools).toEqual([{ declared: 'WebSearch', tool: 'websearch', required: false }]);
    expect(assess({ 'SKILL.md': skill('先用 WebSearch 检索。') }).tools).toEqual([{ declared: 'WebSearch', tool: 'websearch', required: true }]);
  });

  it('keeps the independent text of a partly usable package and names everything it goes without', () => {
    const assessed = assess({
      'SKILL.md': skill('核对引文。补充说明见 [setup](setup.md)。![示意](flow.png)', 'allowed-tools: Read, Bash(git:*), constructor\nmodel: synthetic\n'),
      'setup.md': '```bash\nrun\n```', 'scripts/extra.py': 'print(1)', 'flow.png': 'synthetic', 'notes.md': 'nothing leads here',
    });
    expect(assessed).toMatchObject({ verdict: 'partial', blocking: [], references: [], undeclared: ['notes.md'] });
    expect(assessed.omissions.map((finding) => [finding.code, finding.subject])).toEqual([
      ['field-unrecognized', 'model'], ['tool-unavailable', 'Bash(git:*)'], ['tool-unavailable', 'constructor'], ['file-withheld', 'flow.png'], ['file-withheld', 'scripts/extra.py'], ['file-withheld', 'setup.md'],
    ]);
  });

  it.each<[string, string, string, string]>([
    ['a bundled script', '运行 {baseDir}/scripts/check.py 得到结果。', '', 'script-required'],
    ['a script behind an encoded link', '见 [核对](scripts/che%63k.py)。', '', 'script-required'],
    ['the script directory', '依次运行 scripts/ 下的文件。', '', 'script-required'],
    ['a shell block', '```sh\nls\n```', '', 'command-required'],
    ['an installation', '先执行 pip install synthetic。', '', 'command-required'],
    ['a tool AI7 has not', '用 `Write` 保存结果。', '', 'tool-required'],
    ['an MCP tool', '调用 mcp__synthetic__search 检索。', '', 'tool-required'],
    ['a declared hook', '核对引文。', 'hooks: before-use\n', 'host-capability-required'],
    ['declared dependencies', '核对引文。', 'dependencies:\n  - synthetic\n', 'host-capability-required'],
  ])('refuses instructions whose steps need %s as missing a core capability', (_label, body, fields, code) => {
    const assessed = assess({ 'SKILL.md': skill(body, fields), 'scripts/check.py': 'print(1)' });
    expect(assessed.verdict).toBe('missing-core');
    expect(codes(assessed)).toContain(code);
  });

  it.each<[string, string, string, string]>([
    ['a parent directory', '[x](../other/secret.md)', '', 'reference-outside'],
    ['an encoded parent directory', '[x](%2e%2e%2f%2e%2e%2fsecret.md)', '', 'reference-outside'],
    ['an absolute path', '[x](/etc/synthetic.md)', '', 'reference-outside'],
    ['a drive path', '[x](C:/synthetic.md)', '', 'reference-outside'],
    ['a file address', '[x]\n\n[x]: file:///synthetic.md', '', 'reference-outside'],
    ['a file the package lacks', '[x](references/none.md)', '', 'reference-missing'],
    ['a missing file written as code', '见 `references/none.md` 。', '', 'reference-missing'],
    ['an outside file written as code', '见 `../shared/rules.md` 。', '', 'reference-outside'],
    ['a document AI7 cannot hand on', '填写 template.docx 。', '', 'resource-required'],
    ['stated conditions', '核对引文。', 'compatibility: Requires a synthetic host\n', 'requirement-unconfirmed'],
    ['a repeated field', '核对引文。', 'name: another\n', 'front-matter-unclear'],
  ])('asks for an adaptation when the instructions rest on %s', (_label, body, fields, code) => {
    const assessed = assess({ 'SKILL.md': skill(body, fields), 'template.docx': 'synthetic' });
    expect(assessed.verdict).toBe('needs-adaptation');
    expect(codes(assessed)).toEqual([code]);
  });

  it('refuses the whole package for hidden characters, disguised programs, bad encoding or an unclear SKILL.md', () => {
    const plain = skill('核对引文。');
    expect(codes(assess({ 'SKILL.md': skill('核对\u202e引文。') }))).toEqual(['unsafe-text']);
    expect(codes(assess({ 'SKILL.md': skill('核对引文。\u{e0041}') }))).toEqual(['unsafe-text']);
    expect(codes(assess({ 'SKILL.md': Uint8Array.of(0xff, 0xfe, 0x00) }))).toEqual(['unsafe-text']);
    expect(codes(assess({ 'SKILL.md': plain, 'guide.md': '#!/bin/sh' }))).toEqual(['disguised-executable']);
    expect(codes(assess({ 'SKILL.md': plain, 'flow.png': 'MZ synthetic' }))).toEqual(['disguised-executable']);
    expect(codes(assess({ 'a/SKILL.md': plain, 'b/SKILL.md': plain }))).toEqual(['package-invalid']);
    expect(assess({ 'SKILL.md': plain, 'guide.md': '#!/bin/sh' }).verdict).toBe('rejected');
  });

  it('gives one digest to one content, and another to any change of it', () => {
    const files = { 'SKILL.md': skill('见 note.md 。'), 'note.md': 'one' };
    expect(assess(files).digest).toBe(assess({ ...files }).digest);
    expect(assess({ ...files, 'note.md': 'two' }).digest).not.toBe(assess(files).digest);
  });

  it('admits an in-memory package under the limits a local one has', () => {
    const admit = (path: string, bytes = 1) => () => acquireSkillFiles({ source: 'https://example.invalid/r', files: [{ path: 'SKILL.md', bytes: Buffer.from('x') }, { path, bytes: new Uint8Array(bytes) }] });
    for (const path of ['../up.md', '/root.md', 'C:/x.md', 'a\\b.md', 'a//b.md', '.git/config', 'skill.MD', 'synthetic.key.txt']) expect(admit(path), path).toThrow(/不安全或重复/u);
    expect(admit('big.md', 96 * 1024)).toThrow(/上限/u);
    expect(() => acquireSkillFiles({ source: ' ', files: [] })).toThrow(/来源地址/u);
  });
});
