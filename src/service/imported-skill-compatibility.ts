import { posix } from 'node:path';
import type { ImportedSkillFile } from '../shared/protocol.js';
import { canonicalJson, sha256Hex } from './analysis/canonical.js';
import { type SkillOrigin, hasExecutableBytes, isCodePath, isSkillFile, MAX_SKILL_DECLARATION_CHARACTERS } from './imported-skills.js';

/**
 * Issue #1772 (K0): what of one exact Skill package AI7 can use as text, decided without a model, a network or running anything.
 *
 * The checks below say whether the instructions can be followed with what AI7 offers. They are not what keeps a Skill harmless:
 * that is the loader, which only ever hands out text and has nothing that could run, fetch or write on a Skill's behalf. A change to
 * these rules gets a new contract name, which puts every earlier opt-in back to the editor.
 */
export const SKILL_TEXT_CONTRACT = 'ai7.skill-text/2';

/** Only `compatible` and `partial` may be opted in to; the other three name why not. */
export type SkillCompatibilityVerdict = 'compatible' | 'partial' | 'needs-adaptation' | 'missing-core' | 'rejected';

export interface SkillFinding {
  readonly code:
    | 'package-invalid' | 'disguised-executable' | 'unsafe-text'
    | 'script-required' | 'command-required' | 'tool-required' | 'host-capability-required'
    | 'front-matter-unclear' | 'requirement-unconfirmed' | 'reference-missing' | 'reference-outside' | 'resource-required'
    | 'source-gap' | 'file-withheld' | 'tool-unavailable' | 'field-unrecognized';
  /** The part of the package the finding is about: a path, a tool or a front-matter field. */
  readonly subject: string;
  readonly message: string;
}

export interface SkillTextFile { readonly path: string; readonly sha256: string; readonly bytes: number; readonly characters: number }
/** One tool the Skill names and the AI7 tool of the same meaning; `required` when its instructions ask for it by name. */
export interface SkillToolNeed { readonly declared: string; readonly tool: 'webfetch' | 'websearch'; readonly required: boolean }

export interface SkillCompatibility {
  readonly contract: typeof SKILL_TEXT_CONTRACT;
  readonly verdict: SkillCompatibilityVerdict;
  readonly name: string;
  readonly description: string;
  /** The author asks that the Skill is used only when the editor names it. */
  readonly manualOnly: boolean;
  readonly instructions: SkillTextFile | null;
  /** The reference files its instructions lead to and that may be handed on, by path inside the package. */
  readonly references: readonly SkillTextFile[];
  /** Text files nothing in the instructions leads to: kept, never loaded. */
  readonly undeclared: readonly string[];
  readonly tools: readonly SkillToolNeed[];
  /** Why the verdict is not usable; empty for `compatible` and `partial`. */
  readonly blocking: readonly SkillFinding[];
  /** What a usable Skill goes without. Opting in to a `partial` one names every one of these lines back. */
  readonly omissions: readonly SkillFinding[];
  readonly digest: string;
}

const TEXT_RESOURCE = /\.(?:md|markdown|txt|json|ya?ml|csv|tsv)$/iu;
const NOTICE = /(?:^|\/)(?:LICENSE|NOTICE|COPYING)(?:\.[^/]*)?$/iu;
/** Controls, bidirectional overrides and tag characters: text a reader cannot see as the model would read it. */
const HIDDEN = /[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}]/u;
const SHELL_FENCE = /^[ \t]*(?:`{3,}|~{3,})[ \t]*(?:bash|sh|shell|zsh|console|shell-session|powershell|pwsh|ps1|cmd|bat)\b/imu;
const INSTALL_COMMAND = /\b(?:pip3?|npm|pnpm|yarn|brew|apt|apt-get|uv|cargo|gem)[ \t]+(?:install|add|tool install)\b|\b(?:npx|uvx)[ \t]+\S/iu;
const TOOL_FIELDS = /^(?:allowed-tools|tools)$/u;
const HOST_REQUIREMENTS = /^(?:permissions?|hooks?|subagents?|agents?|runtime|dependencies|scripts|mcp|mcp-servers|network|provider|paths?|data[-_]scope|host[-_]behaviou?r|analysis[-_]contracts?|schemas?|reducers?|budgets?|schedules?)$/u;
const INFORMATIVE = new Set(['name', 'description', 'version', 'revision', 'source-revision', 'license', 'metadata', 'author', 'tags', 'keywords', 'category', 'homepage', 'when_to_use', 'when-to-use']);
const NONE = /^(?:|\[\s*\]|\{\s*\}|none|false|null|~)$/iu;
/** Tools a Skill may name whose meaning AI7 already offers. `Read` is how a Skill opens its own references, which the loader does. */
const SAME_MEANING: ReadonlyMap<string, SkillToolNeed['tool']> = new Map([['WebFetch', 'webfetch'], ['WebSearch', 'websearch']]);
const KNOWN_TOOLS = ['Bash', 'Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep', 'LS', 'Task', 'Agent', 'WebFetch', 'WebSearch'];

interface FrontMatter { readonly fields: ReadonlyMap<string, string>; readonly body: string; readonly problems: readonly string[] }

/** The scalars, block texts and lists a Skill's front matter is written in; anything else is reported, never guessed. */
function readFrontMatter(text: string): FrontMatter {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(text);
  if (match === null) return { fields: new Map(), body: text, problems: ['SKILL.md 开头缺少名称和简介等说明信息。'] };
  const fields = new Map<string, string>();
  const problems: string[] = [];
  const lines = match[1]!.split(/\r?\n/u);
  for (let index = 0; index < lines.length;) {
    const line = lines[index++]!;
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const field = /^([A-Za-z][A-Za-z0-9_-]*):(?:[ \t]+(.*))?$/u.exec(line);
    if (field === null) { problems.push(`说明信息里有一行无法确定含义：${line.trim().slice(0, 80)}`); continue; }
    const key = field[1]!.toLowerCase();
    const nested: string[] = [];
    while (index < lines.length && /^(?:[ \t]+|-[ \t]|[ \t]*$)/u.test(lines[index]!)) nested.push(lines[index++]!.trim());
    while (nested.at(-1) === '') nested.pop();
    if (fields.has(key)) { problems.push(`说明信息的字段重复：${key}`); continue; }
    const value = (field[2] ?? '').trim();
    const block = /^[|>][+-]?[1-9]?[+-]?(?:[ \t]+#.*)?$/u.test(value);
    const quoted = /^(["'])([\s\S]*)\1(?:[ \t]+#.*)?$/u.exec([value, ...nested].join(' ').trim());
    if (block) fields.set(key, nested.join(value.startsWith('|') ? '\n' : ' ').trim());
    else if (/^["']/u.test(value)) {
      if (quoted === null) problems.push(`说明信息的引号没有闭合：${key}`);
      else fields.set(key, quoted[1] === '"' ? quoted[2]!.replace(/\\(["\\])/gu, '$1') : quoted[2]!.replaceAll("''", "'"));
    } else {
      if (/^[&*!%@`]/u.test(value)) problems.push(`说明信息的写法无法确定含义：${key}`);
      fields.set(key, [value.replace(/(?:^|[ \t])#.*$/u, '').trimEnd(), ...nested].join(' ').trim());
    }
  }
  return { fields, body: text.slice(match[0].length), problems };
}

function readText(file: ImportedSkillFile): string | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(file.base64, 'base64'));
    return HIDDEN.test(text) ? null : text;
  } catch { return null; }
}

/** The instruction text of a SKILL.md, without its front matter. Callers read it only after `assessSkillText` found it usable. */
export function skillInstructions(file: ImportedSkillFile): string {
  return readFrontMatter(readText(file) ?? '').body.trim();
}
export function skillReferenceText(file: ImportedSkillFile): string { return readText(file) ?? ''; }

const escaped = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
/** Paths and tool names are ASCII words here, so a Chinese sentence written right up against one still names it. */
const names = (text: string, value: string): boolean => new RegExp(`(?<![A-Za-z0-9_-])${escaped(value)}${value.endsWith('/') ? '' : '(?![A-Za-z0-9_-])'}`, 'iu').test(text);

/** Whether a text asks for a tool by name. Common words that are also tool names count only where they are written as a tool. */
function asksFor(text: string, tool: string): boolean {
  if (!text.includes(tool)) return false;
  if (/^(?:Bash|WebFetch|WebSearch|MultiEdit|NotebookEdit)$/u.test(tool)) return new RegExp(`(?<![A-Za-z0-9_])${escaped(tool)}(?![A-Za-z0-9_])`, 'u').test(text);
  return new RegExp(`\`${escaped(tool)}(?:\\([^\`]{0,200}\\))?\`|(?<![A-Za-z0-9_])${escaped(tool)}(?:\\(| tool\\b| ?工具)`, 'u').test(text);
}

interface LinkReading { readonly targets: readonly string[]; readonly outside: readonly string[] }
/** The package paths a Markdown text links to, or writes as code in the usual resource directories, and the links that leave the package or cannot be resolved inside it. Web addresses are neither. */
function readLinks(text: string, from: string, root: string): LinkReading {
  const targets: string[] = [];
  const outside: string[] = [];
  const found = [...text.matchAll(/\]\([ \t]?(?:<([^>\n]{0,1024})>|([^\s)]{1,1024}))/gu), ...text.matchAll(/^[ \t]*\[[^\]\n]{1,1024}\]:[ \t]*(?:<([^>\n]{0,1024})>|(\S{1,1024}))/gmu),
    ...text.matchAll(/`((?:\.\.\/|(?:\.\/)?(?:references?|resources?|assets?|docs?|examples?|templates?)\/)[^`\s*<>{}$]{1,240})`/gu)];
  for (const match of found) {
    const written = (match[1] ?? match[2] ?? '').trim();
    let target = written.replace(/[?#].*$/u, '');
    if (target === '') continue;
    try { target = decodeURIComponent(target); } catch { outside.push(written); continue; }
    if (/^(?:https?|mailto):/iu.test(target)) continue;
    if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/|~)|\\/u.test(target)) { outside.push(written); continue; }
    const resolved = posix.normalize(posix.join(posix.dirname(from), target)).replace(/\/$/u, '');
    if (root !== '' && resolved === root || resolved === '.') continue;
    if (resolved.startsWith('../') || resolved === '..' || (root !== '' && !resolved.startsWith(`${root}/`))) outside.push(written);
    else targets.push(resolved);
  }
  return { targets: [...new Set(targets)], outside: [...new Set(outside)] };
}

export function assessSkillText(files: readonly ImportedSkillFile[], origin: SkillOrigin | null = null): SkillCompatibility {
  const blocking: SkillFinding[] = [];
  const omissions: SkillFinding[] = [];
  const add = (list: SkillFinding[], code: SkillFinding['code'], subject: string, message: string): void => {
    if (!list.some((finding) => finding.code === code && finding.subject === subject)) list.push({ code, subject, message });
  };
  const finish = (verdict: SkillCompatibilityVerdict, rest: Partial<SkillCompatibility> = {}): SkillCompatibility => {
    for (const gap of origin?.gaps ?? []) {
      const severity = gap.core ? isCodePath(gap.path) ? 'missing-core' : 'needs-adaptation' : 'partial';
      const order = ['compatible', 'partial', 'needs-adaptation', 'missing-core', 'rejected'];
      if (order.indexOf(severity) > order.indexOf(verdict)) verdict = severity;
      (gap.core ? blocking : omissions).push({ code: 'source-gap', subject: gap.path,
        message: `${gap.path}：${gap.neededBy} 用到了它，${gap.reason === 'missing' ? '来源里没有这个文件' : '没有一并取得'}。` });
    }
    const assessed = {
      contract: SKILL_TEXT_CONTRACT, verdict, name: '', description: '', manualOnly: false, instructions: null, references: [], undeclared: [], tools: [],
      ...rest, blocking, omissions,
    } as const;
    return { ...assessed, digest: sha256Hex(canonicalJson({ ...assessed, origin, files: files.map(({ path, sha256 }) => ({ path, sha256 })) })) };
  };

  // The whole package is refused when what it is cannot be trusted: no single SKILL.md, code under a text or media name, hidden characters.
  const skillFiles = files.filter(isSkillFile);
  const skill = skillFiles.length === 1 ? skillFiles[0]! : null;
  if (skill === null) add(blocking, 'package-invalid', 'SKILL.md', '包里必须正好有一份 SKILL.md。');
  for (const file of files) {
    if (hasExecutableBytes(file) && !isCodePath(file.path) && posix.extname(file.path) !== '') add(blocking, 'disguised-executable', file.path, `${file.path} 的内容是程序或脚本，却用了别的文件类型。`);
  }
  const skillText = skill === null ? null : readText(skill);
  if (skill !== null && skillText === null) add(blocking, 'unsafe-text', skill.path, 'SKILL.md 不是有效的 UTF-8 文本，或含有看不见的控制字符。');
  if (skill === null || skillText === null || blocking.length > 0) return finish('rejected');

  const root = posix.dirname(skill.path) === '.' ? '' : posix.dirname(skill.path);
  const inside = (path: string): string => root !== '' && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
  const texts = new Map<string, string>();
  const withheld = new Map<string, { core: boolean; message: string }>();
  for (const file of files) {
    if (file === skill || NOTICE.test(file.path)) continue;
    if (hasExecutableBytes(file) || isCodePath(file.path)) withheld.set(file.path, { core: true, message: `${file.path}：脚本、代码或安装配置，不会运行，也不会提供给 AI。` });
    else if (root !== '' && !file.path.startsWith(`${root}/`)) withheld.set(file.path, { core: false, message: `${file.path}：在 SKILL.md 所在目录之外，不会使用。` });
    else if (!TEXT_RESOURCE.test(file.path)) withheld.set(file.path, { core: false, message: `${file.path}：不是文字资料，不会使用。` });
    else {
      const text = readText(file);
      if (text === null) withheld.set(file.path, { core: false, message: `${file.path}：不是有效的 UTF-8 文本，或含有看不见的控制字符，不会使用。` });
      else texts.set(file.path, text);
    }
  }

  const { fields, body, problems } = readFrontMatter(skillText);
  for (const problem of problems) add(blocking, 'front-matter-unclear', problem, problem);
  const name = (fields.get('name') ?? '').slice(0, 120);
  const description = fields.get('description') ?? '';
  if (problems.length === 0 && (name === '' || description === '')) add(blocking, 'front-matter-unclear', 'name', 'SKILL.md 需要写明名称和简介。');
  if (body.trim() === '') add(blocking, 'front-matter-unclear', 'body', 'SKILL.md 没有正文。');
  const declaredTools = new Set<string>();
  for (const [key, value] of fields) {
    if (value.length > MAX_SKILL_DECLARATION_CHARACTERS) add(blocking, 'front-matter-unclear', key, `说明信息过长（上限 ${MAX_SKILL_DECLARATION_CHARACTERS} 字）：${key}`);
    else if (TOOL_FIELDS.test(key)) for (const tool of value.match(/[A-Za-z][\w-]*(?:\([^)]{0,200}\))?/gu) ?? []) declaredTools.add(tool);
    else if (key === 'compatibility') { if (!NONE.test(value)) add(blocking, 'requirement-unconfirmed', key, `作者写明了使用条件，需要先确认：${value.slice(0, 200)}`); }
    else if (HOST_REQUIREMENTS.test(key)) { if (!NONE.test(value)) add(blocking, 'host-capability-required', key, `需要 AI7 不提供的能力：${key}`); }
    else if (!INFORMATIVE.has(key) && key !== 'disable-model-invocation') add(omissions, 'field-unrecognized', key, `没有识别的说明字段，不起作用：${key}`);
  }

  // What each text asks for that AI7 will not do. In the instructions it is a missing core step; in a reference it withholds that reference.
  const scriptDirectories = [...new Set([...withheld].filter(([, entry]) => entry.core).map(([path]) => posix.dirname(inside(path))).filter((path) => path !== '.'))]
    .filter((directory) => ![...texts.keys()].some((path) => inside(path).startsWith(`${directory}/`)));
  const unavailable = [...new Set([...declaredTools, ...KNOWN_TOOLS])].filter((tool) => tool !== 'Read' && !/^Read\(/u.test(tool) && !SAME_MEANING.has(tool));
  const coreNeeds = (text: string, from: string): SkillFinding[] => {
    const linked = readLinks(text, from, root).targets;
    const needs: SkillFinding[] = [];
    for (const [path, entry] of withheld) {
      if (entry.core && (linked.includes(path) || names(text, inside(path)) || names(text, posix.basename(path)))) add(needs, 'script-required', path, `步骤要用到不会运行的文件：${path}`);
    }
    for (const directory of scriptDirectories) if (names(text, `${directory}/`)) add(needs, 'script-required', `${directory}/`, `步骤要用到不会运行的目录：${directory}/`);
    if (SHELL_FENCE.test(text) || INSTALL_COMMAND.test(text)) add(needs, 'command-required', 'command', '步骤要求运行命令或安装软件，AI7 不会这样做。');
    for (const tool of new Set(unavailable.map((declared) => declared.replace(/\(.*$/u, '')))) {
      if (!SAME_MEANING.has(tool) && asksFor(text, tool)) add(needs, 'tool-required', tool, `步骤要用到 AI7 没有的工具：${tool}`);
    }
    for (const [tool] of text.matchAll(/(?<![A-Za-z0-9_])mcp__[A-Za-z0-9_-]{1,120}/gu)) add(needs, 'tool-required', tool, `步骤要用到 AI7 没有的工具：${tool}`);
    return needs;
  };
  for (const need of coreNeeds(body, skill.path)) blocking.push(need);

  // An embedded picture is an illustration; any other mention of a file AI7 cannot hand on leaves the step incomplete.
  const prose = body.replace(/!\[[^\]\n]{0,1024}\]\([^)\n]{0,1024}\)/gu, '');
  const links = readLinks(prose, skill.path, root);
  for (const link of links.outside) add(blocking, 'reference-outside', link, `引用了包以外的内容：${link}`);
  const exists = (target: string): boolean => files.some((file) => file.path === target || file.path.startsWith(`${target}/`));
  for (const target of links.targets) if (!exists(target)) add(blocking, 'reference-missing', inside(target), `引用的文件不在包里：${inside(target)}`);
  for (const [path, entry] of withheld) if (!entry.core && (links.targets.includes(path) || names(prose, inside(path)))) add(blocking, 'resource-required', path, `正文用到了不能使用的文件。${entry.message}`);

  // References are what the instructions lead to, directly or through another reference that can itself be handed on.
  const reached = new Set<string>();
  const follow = (text: string, from: string): void => {
    const linked = readLinks(text, from, root).targets;
    for (const [path, content] of texts) {
      if (reached.has(path) || !(linked.includes(path) || names(text, inside(path)) || names(text, posix.relative(posix.dirname(from), path)))) continue;
      reached.add(path);
      const needs = coreNeeds(content, path);
      if (needs.length === 0) follow(content, path);
      else withheld.set(path, { core: false, message: `${path}：${needs[0]!.message}` });
    }
  };
  follow(body, skill.path);

  const tools: SkillToolNeed[] = [];
  const asked = [body, ...[...reached].filter((path) => !withheld.has(path)).map((path) => texts.get(path)!)];
  for (const [declared, tool] of SAME_MEANING) {
    const required = asksFor(body, declared);
    if (required || declaredTools.has(declared) || asked.some((text) => asksFor(text, declared))) tools.push({ declared, tool, required });
  }
  for (const tool of declaredTools) if (unavailable.includes(tool)) add(omissions, 'tool-unavailable', tool, `声明了 AI7 没有的工具，不会提供：${tool}`);
  for (const [path, entry] of withheld) add(omissions, 'file-withheld', path, entry.message);

  const described = (file: ImportedSkillFile, text: string): SkillTextFile => ({ path: inside(file.path), sha256: file.sha256, bytes: file.bytes, characters: [...text].length });
  const handed = files.filter((file) => reached.has(file.path) && !withheld.has(file.path));
  const core = blocking.some((finding) => finding.code.endsWith('-required') && finding.code !== 'resource-required');
  return finish(core ? 'missing-core' : blocking.length > 0 ? 'needs-adaptation' : omissions.length > 0 ? 'partial' : 'compatible', {
    name, description, manualOnly: /^true$/iu.test(fields.get('disable-model-invocation') ?? ''),
    instructions: described(skill, body.trim()), references: handed.map((file) => described(file, texts.get(file.path)!)),
    undeclared: [...texts.keys()].filter((path) => !reached.has(path)).map(inside), tools,
  });
}
