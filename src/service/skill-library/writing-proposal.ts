import { posix } from 'node:path';
import type { SkillWritingRequest } from '../../shared/protocol/skill-writing.js';
import { normalizeLine } from '../analysis/canonical.js';
import { assessSkillText, NOTICE } from '../imported-skill-compatibility.js';
import { ImportedSkillError, isSkillFile, requireSkill } from '../imported-skills.js';
import { textPackage, type SkillTextEntry } from '../skill-authoring.js';
import { readsAsChinese, type SkillMaterial, type SkillWritingAnswer } from './writing-contract.js';

/**
 * Issue #1772 (K5d): what an answer comes to as the text of a Skill. It is put together here and never taken over whole: every front-matter
 * line the answer may not change, every file it does not name, and every licence stays byte for byte as it was.
 */

interface Field { readonly key: string; readonly text: string }
interface SkillText { readonly open: string; readonly fields: readonly Field[]; readonly close: string; readonly body: string; readonly eol: string }

/** SKILL.md as its front-matter fields, each with the exact lines it takes, and its body. A line that is no field has an empty key. */
export function splitSkillText(text: string): SkillText | null {
  const match = /^(---[ \t]*\r?\n)([\s\S]*?\r?\n)(---[ \t]*(?:\r?\n|$))/u.exec(text);
  if (match === null) return null;
  const fields: Array<{ key: string; text: string }> = [];
  for (const line of match[2]!.match(/[^\n]*\n/gu) ?? []) {
    const key = /^([A-Za-z][A-Za-z0-9_-]*):(?:[ \t]|\r?\n)/u.exec(line)?.[1]?.toLowerCase();
    const last = fields.at(-1);
    if (key === undefined && last !== undefined && last.key !== '' && /^(?:[ \t]+|-[ \t]|[ \t]*\r?\n)/u.test(line)) last.text += line;
    else fields.push({ key: key ?? '', text: line });
  }
  return { open: match[1]!, fields, close: match[3]!, body: text.slice(match[0].length), eol: match[1]!.endsWith('\r\n') ? '\r\n' : '\n' };
}

/** One line both readers of SKILL.md take as the same words, as the draft form of the library writes it. */
function quoted(value: string): string {
  if (!/["\\]/u.test(value)) return `"${value}"`;
  return value.includes("'") ? `"${value.replace(/[\\"]/gu, '\\$&')}"` : `'${value}'`;
}
/** Fields a request may never take away: who wrote it, under which terms, and the author's wish that it is used only when named. */
const KEPT_FIELDS = /^(?:name|description|license|author|metadata|homepage|version|revision|source-revision|disable-model-invocation)$/u;
const NOTICE_LINE = /©|\bcopyright\s+(?:\(c\)|\d{4})|\ball rights reserved\b|\bSPDX-License-Identifier\b|\blicen[sc]ed under\b|版权所有/iu;
const PROSE = /\.(?:md|markdown|txt)$/iu;

/** Links, sources and the files of the package a text leads to: what a translation must still hold, exactly as written. */
function anchors(text: string, paths: readonly string[]): string[] {
  const links = [...text.matchAll(/\]\([ \t]?<?([^>\s)]+)/gu), ...text.matchAll(/(https?:\/\/[^\s<>"'`，。；、！？（）)\]」』》]+)/gu), ...text.matchAll(/\b(10\.\d{4,9}\/[^\s<>"'`，。；、！？（）)\]」』》]+)/gu)]
    .map((match) => match[1]!.replace(/[.,;:!?]+$/u, ''));
  return [...new Set([...links, ...paths.filter((path) => text.includes(path))])];
}

export interface SkillTextProposal { readonly entries: readonly SkillTextEntry[]; readonly unfinished: readonly string[]; readonly notes: readonly string[] }

/** The text of one package a request is about, split the way a request sends it. */
export class SkillTextBase {
  readonly entries: readonly SkillTextEntry[];
  readonly skillPath: string;
  readonly #root: string;
  readonly #skill: SkillText | null;
  readonly #whole: string;

  constructor(entries: readonly SkillTextEntry[]) {
    this.entries = entries;
    const skill = entries.find(isSkillFile)!;
    this.skillPath = skill.path;
    this.#whole = skill.text;
    this.#root = skill.path.slice(0, -'SKILL.md'.length);
    this.#skill = splitSkillText(skill.text);
  }
  /** A path as the instructions write it, and back. */
  #inside(path: string): string { return path.slice(this.#root.length); }
  outside(path: string): string { return this.#root + path; }
  get body(): string { return this.#skill?.body ?? this.#whole; }
  /** Texts beside SKILL.md that belong to the Skill: not a licence, and not outside its directory, where AI7 uses nothing. */
  get references(): SkillTextEntry[] {
    return this.entries.filter(({ path }) => path !== this.skillPath && path.startsWith(this.#root) && !NOTICE.test(path));
  }
  get kept(): string[] {
    const sent = new Set(this.references.map(({ path }) => path));
    return this.entries.filter(({ path }) => path !== this.skillPath && !sent.has(path)).map(({ path }) => path);
  }
  static translatable(path: string): boolean { return PROSE.test(path); }

  material(task: SkillWritingRequest['task'], paths: ReadonlySet<string>): SkillMaterial {
    const { name, description } = assessSkillText(textPackage(this.entries).files);
    const files = this.references.filter(({ path }) => paths.has(path)).map(({ path, text }) => ({ path: this.#inside(path), text }));
    const declarations = (this.#skill?.fields ?? []).filter(({ key }) => key !== 'name' && key !== 'description').map(({ text }) => text.trimEnd()).filter((text) => text !== '');
    return { name, files, ...(paths.has(this.skillPath) ? { description, instructions: this.body.trim() } : {}), ...(task === 'write' ? { declarations } : {}) };
  }

  /** SKILL.md with a new name, description or body, and every other line of its front matter as it was. */
  #composed(change: { readonly name: string | null; readonly description: string | null; readonly body: string | null; readonly without: ReadonlySet<string> }): string {
    const { open, close, eol } = this.#skill ?? { open: '---\n', close: '---\n', eol: '\n' };
    let fields = (this.#skill?.fields ?? []).filter(({ key }) => !change.without.has(key));
    const put = (key: 'name' | 'description', value: string | null, at: number): void => {
      if (value === null) return;
      const field = { key, text: `${key}: ${quoted(value)}${eol}` };
      const index = fields.findIndex((item) => item.key === key);
      fields = index < 0 ? fields.toSpliced(at, 0, field) : fields.with(index, field);
    };
    put('name', change.name, 0);
    put('description', change.description, fields.findIndex(({ key }) => key === 'name') + 1);
    const blank = this.#skill === null || this.body.trim() === '';
    const [before, after] = blank ? [eol, eol] : [/^\s*/u.exec(this.body)![0], /\s*$/u.exec(this.body)![0]];
    const body = change.body === null ? this.#skill === null ? eol + this.body : this.body : before + change.body.trim().replace(/\r?\n/gu, eol) + after;
    return open + fields.map(({ text }) => text).join('') + close + body;
  }

  /**
   * The answer laid over this text. `asked` are the files the request named for translation; null lets a request to write touch every
   * text of the Skill and add to it. What is not taken is said in `unfinished` or `notes` and leaves the rest of the answer standing.
   */
  apply(answer: SkillWritingAnswer, asked: ReadonlySet<string> | null): SkillTextProposal {
    const unfinished = [...answer.missing];
    const notes = answer.ignored.length === 0 ? [] : [`回答里多出的内容没有采用：${answer.ignored.join('、')}。用在哪些书、怎样使用，由你在保存前选择。`];
    const translating = asked !== null;
    const next = new Map(this.entries.map(({ path, text }) => [path, text]));
    const known = this.references.map(({ path }) => this.#inside(path));

    /** The new text of one file with its notices put back, or null when it lost something a translation may not lose. */
    const revised = (path: string, before: string, text: string): string | null => {
      const lost = anchors(before, known).filter((anchor) => !text.includes(anchor));
      if (lost.length > 0 && translating) {
        unfinished.push(`${path}：译文里少了原文的链接或出处（${shown(lost)}），这个文件保留原文。`);
        return null;
      }
      if (lost.length > 0) notes.push(`${path}：改动后不再出现 ${shown(lost)}。`);
      const eol = before.includes('\r\n') ? '\r\n' : '\n';
      const notices = before.split(/\r?\n/u).filter((line) => NOTICE_LINE.test(line) && !text.includes(line.trim()));
      if (notices.length > 0) notes.push(`${path}：补回了原有的版权或许可说明。`);
      return [text.replace(/\r?\n/gu, eol).trimEnd(), ...(notices.length === 0 ? [] : ['', ...notices])].join(eol) + /\s*$/u.exec(before)![0];
    };
    const admit = (path: string, text: string): void => {
      try { textPackage([...new Map(next).set(path, text)].map(([at, words]) => ({ path: at, text: words }))); next.set(path, text); }
      catch (error) {
        if (!(error instanceof ImportedSkillError)) throw error;
        unfinished.push(`${this.#shownPath(path)}：没有采用。${error.message}`);
      }
    };

    // A model may hand SKILL.md back as a file. Its text counts as the instructions; its front matter never does.
    const bodyOf = (text: string): string => splitSkillText(text.trimStart())?.body ?? text;
    const own = answer.files.find(({ path }) => path === 'SKILL.md');
    const instructions = answer.instructions ?? own?.text ?? null;
    const skillAsked = asked === null || asked.has(this.skillPath);
    let body = instructions !== null && skillAsked ? bodyOf(instructions) : null;
    if (body !== null && body.trim() === '') body = null;
    if (body !== null && this.body.trim() !== '') body = revised('SKILL.md', this.body, body);

    const without = new Set<string>();
    if (!translating) {
      for (const written of answer.remove) {
        const path = this.outside(written);
        const before = next.get(path);
        if (before === undefined || path === this.skillPath) continue;
        if (NOTICE.test(path) || NOTICE_LINE.test(before)) notes.push(`${shownPath(written)}：含有版权或许可说明，没有删除。`);
        else next.delete(path);
      }
      for (const field of answer.removeFields) {
        if (!this.#skill?.fields.some(({ key }) => key === field)) continue;
        if (KEPT_FIELDS.test(field)) notes.push(`说明字段 ${field} 保持原样。`);
        else { without.add(field); notes.push(`去掉了说明字段 ${field}。`); }
      }
    }
    for (const { path: written, text } of answer.files) {
      if (written === 'SKILL.md') continue;
      const path = this.outside(written);
      const before = next.get(path);
      if (asked !== null && !asked.has(path)) { notes.push(`${shownPath(written)}：不在这次翻译的范围内，没有采用。`); continue; }
      if (NOTICE.test(path)) { notes.push(`${shownPath(written)}：许可和声明文件保持原样。`); continue; }
      const after = before === undefined ? `${text.trimEnd()}\n` : revised(written, before, text);
      if (after !== null) admit(path, after);
    }

    const name = translating || answer.name === null ? null : normalizeLine(answer.name, 60);
    const description = skillAsked ? answer.description : null;
    if (name !== null || description !== null || body !== null || without.size > 0) {
      if (this.#skill === null && this.#whole.trim() !== '') notes.push('SKILL.md 开头缺少说明信息，已按回答补上名称和简介。');
      admit(this.skillPath, this.#composed({ name, description, body, without }));
    }

    // What is named as left over is only what was not Chinese to begin with.
    const { description: described } = assessSkillText(textPackage(this.entries).files);
    for (const path of asked ?? []) {
      const skill = path === this.skillPath;
      const before = skill ? this.body : this.entries.find((entry) => entry.path === path)!.text;
      const untouched = skill ? body === null || body.trim() === before.trim() : next.get(path) === before;
      if (skill && description === null && !readsAsChinese(described)) unfinished.push('简介没有译出，保留原文。');
      if (untouched && !readsAsChinese(before) && !unfinished.some((line) => line.startsWith(`${this.#shownPath(path)}：`))) unfinished.push(`${this.#shownPath(path)}：没有译出，保留原文。`);
    }
    return { entries: this.entries.filter(({ path }) => next.has(path)).map(({ path }) => ({ path, text: next.get(path)! }))
      .concat([...next].filter(([path]) => !this.entries.some((entry) => entry.path === path)).map(([path, text]) => ({ path, text }))), unfinished, notes };
  }
  #shownPath(path: string): string { return path.startsWith(this.#root) ? shownPath(this.#inside(path)) : path; }
}

const shownPath = (path: string): string => normalizeLine(path, 120);
const shown = (items: readonly string[]): string => `${items.slice(0, 4).map((item) => normalizeLine(item, 120)).join('、')}${items.length > 4 ? ` 等 ${items.length} 处` : ''}`;

/** The text of a Skill that did not exist: a name, what it is for and instructions, or nothing to keep. */
export function newSkillEntries(answer: SkillWritingAnswer): SkillTextProposal {
  requireSkill(answer.name !== null && answer.description !== null && (answer.instructions !== null || answer.files.some(({ path }) => path === 'SKILL.md')),
    'SKILL_TEXT_INVALID', '回答里没有完整的名称、简介和正文。');
  const made = new SkillTextBase([{ path: 'SKILL.md', text: '' }]).apply(answer, null);
  requireSkill(made.entries[0]!.text !== '', 'SKILL_TEXT_INVALID', made.unfinished.at(-1) ?? '回答里没有可用的正文。');
  return made;
}

/** The relative place of a reference in the words of the editor: the package path, or the one written in the instructions. */
export function namedPaths(base: SkillTextBase, paths: readonly string[]): Set<string> {
  const known = new Set([base.skillPath, ...base.references.map(({ path }) => path)]);
  return new Set(paths.map((path) => {
    const found = known.has(path) ? path : base.outside(posix.normalize(path));
    requireSkill(known.has(found), 'SKILL_PATH_INVALID', `这个技能里没有可翻译的文件：${shownPath(path)}`);
    requireSkill(found === base.skillPath || SkillTextBase.translatable(found), 'SKILL_PATH_INVALID', `数据文件保持原样，不翻译：${shownPath(path)}`);
    return found;
  }));
}
