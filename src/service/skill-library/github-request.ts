import type { GitHubSkillAddress, GitHubSkillsFound } from '../../shared/protocol/skill-library.js';

/**
 * Issue #1772 (K4c): what the editor wrote, read with fixed rules and no model. The address comes out of it as one exact GitHub address;
 * every other word stays here. It only ever decides ticks in a list and prefills of a form, which the editor then confirms.
 */
export type SkillRequest =
  | { readonly kind: 'address'; readonly url: string; readonly intent: string }
  | { readonly kind: 'clarify'; readonly question: string };
type SuggestedUse = GitHubSkillsFound['suggestedUse'];
export interface SkillIntent { readonly directories: ReadonlyMap<string, readonly string[]>; readonly question: string | null; readonly suggestedUse: SuggestedUse; readonly notes: readonly string[] }

const clarify = (question: string): SkillRequest => ({ kind: 'clarify', question });
const WEB = /https?:\/\/[^\s<>"'`，。；、！？）)】」』》]+|(?<![\w./@-])(?:www\.)?github\.com\/[^\s<>"'`，。；、！？）)】」』》]+/giu;
const SHORTHAND = /(?<![\w./@-])[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}(?![\w/-])/giu;
const encoded = (path: string): string => path.split('/').map(encodeURIComponent).join('/');
const trimmed = (value: string): string => value.replace(/[.,;:!?]+$/u, '');

/** The address of a spelled-out repository, ref and directory. The discovery checks every part of it again. */
function urlOf({ repository, ref, directory: written = '' }: GitHubSkillAddress): string {
  const directory = written.trim().replace(/^\.?\/+|\/+$/gu, '').replace(/(?:^|\/)SKILL\.md$/iu, '');
  const base = `https://github.com/${repository.trim()}`;
  if (ref === undefined) return directory === '' ? base : `${base}/tree/HEAD/${encoded(directory)}`;
  const name = encoded(ref.name.trim());
  if (directory !== '') return `${base}/tree/${name}/${encoded(directory)}`;
  return ref.kind === 'tag' ? `${base}/releases/tag/${name}` : ref.kind === 'commit' ? `${base}/commit/${name}` : `${base}/tree/${name}`;
}

/** What the words around a bare repository add to it: a tag, branch or commit, and a directory. */
function refinements(words: string): Pick<GitHubSkillAddress, 'ref' | 'directory'> & { readonly short: boolean } {
  const named = (label: string): string | undefined => new RegExp(`(?:${label})\\s*(?:是|为|用|[:：])?\\s*[\`"「『]?([A-Za-z0-9][\\w.+/-]*)`, 'iu').exec(words)?.[1];
  const commit = /(?<![\w])[a-f0-9]{40}(?![\w])/iu.exec(words)?.[0].toLowerCase();
  const short = commit === undefined && /^[a-f0-9]{7,39}$/iu.test(named('commit|提交号|提交') ?? '');
  const tag = named('标签|tag|release|版本号|版本');
  const branch = named('分支|branch');
  const directory = named('目录|文件夹|子目录|directory|folder|路径|path') ?? /(?<![\w./-])([\w.-]+(?:\/[\w.-]+)+)\s*(?:这个|的)?(?:目录|文件夹|路径)/u.exec(words)?.[1];
  const ref = commit !== undefined ? { kind: 'commit' as const, name: commit } : tag !== undefined ? { kind: 'tag' as const, name: trimmed(tag) }
    : branch !== undefined ? { kind: 'branch' as const, name: trimmed(branch) } : undefined;
  return { ...(ref === undefined ? {} : { ref }), ...(directory === undefined ? {} : { directory: trimmed(directory) }), short };
}

export function readSkillRequest(input: { readonly text?: string; readonly address?: GitHubSkillAddress }): SkillRequest {
  const text = (input.text ?? '').normalize('NFC');
  if (input.address !== undefined) return { kind: 'address', url: urlOf(input.address), intent: text };
  const written = [...text.matchAll(WEB)].map(([value]) => trimmed(value));
  const addresses = [...new Set(written.map((value) => value.replace(/^(?:https?:\/\/)?(?:www\.)?(?=github\.com\/)/iu, 'https://').replace(/[?#].*$/u, '').replace(/\/+$/u, '')))];
  const github = addresses.filter((value) => /^https:\/\/github\.com\//iu.test(value));
  if (github.length === 0 && addresses.length > 0) return clarify('现在只能从 GitHub 的公开仓库安装。请给出 github.com 上的仓库或目录地址。');
  if (github.length > 1) return clarify('这段话里有不止一个 GitHub 地址。请先只给一个，装好后再装下一个。');
  const words = text.replace(WEB, ' ');
  let url = github[0];
  if (url === undefined) {
    const { directory } = refinements(words);
    const named = /github|仓库|repo/iu.test(text) ? [...new Set([...words.matchAll(SHORTHAND)].map(([value]) => trimmed(value)))].filter((value) => value !== directory) : [];
    if (named.length !== 1) {
      return clarify(named.length === 0 ? '请给出这个 Skill 在 GitHub 上的地址，例如 https://github.com/所有者/仓库。' : `请说明是哪一个仓库：${named.slice(0, 4).join('、')}。`);
    }
    url = `https://github.com/${named[0]}`;
  }
  const bare = /^https:\/\/github\.com\/([^/]+\/[^/]+)$/iu.exec(url)?.[1];
  const { ref, directory, short } = refinements(words);
  if (short) return clarify('请给出完整的 40 位提交号，或这个提交在 GitHub 上的地址。');
  if (bare !== undefined) return { kind: 'address', url: urlOf({ repository: bare, ...(ref === undefined ? {} : { ref }), ...(directory === undefined ? {} : { directory }) }), intent: text };
  if (ref !== undefined && !decodeURI(url).toLowerCase().includes(ref.name.toLowerCase())) return clarify(`地址和文字说的版本不一样：文字里写的是「${ref.name.slice(0, 80)}」。请只保留要安装的那一个。`);
  return { kind: 'address', url, intent: text };
}

/** What a Chinese request calls the subjects these packages usually name in English. A hint only: such a match is always asked about. */
const CONCEPTS: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/校对|错别字/u, /proofread|copy-?edit|typo/iu], [/审稿|审阅|审读/u, /review|critique/iu], [/编辑|润色/u, /edit|polish/iu], [/翻译/u, /translat/iu],
  [/写作|撰写/u, /writ(?:e|ing)|author/iu], [/学术|论文/u, /academic|scholar|paper/iu], [/引文|引用|参考文献/u, /citation|reference|bibliograph/iu], [/核查|核实/u, /fact|verif/iu],
  [/体例|风格|文风/u, /style/iu], [/摘要|总结/u, /summar/iu], [/表格|电子表/u, /xlsx|spreadsheet|excel/iu], [/幻灯|演示/u, /pptx|slide|presentation/iu],
  [/word|文档/iu, /docx|word|document/iu], [/设计|排版/u, /design|layout|typograph/iu], [/品牌/u, /brand/iu], [/索引/u, /index/iu], [/术语/u, /terminolog|glossar/iu],
];
const ENGLISH = new Set(['skill', 'skills', 'install', 'github', 'http', 'https', 'with', 'from', 'this', 'that', 'the', 'and', 'for', 'only', 'book', 'books', 'all', 'please', 'use', 'main', 'tree', 'blob']);

/** What the words say of the Skills an address offers. `directories` are the ones they point at, each with the words that did. */
export function readSkillIntent(intent: string, skills: ReadonlyArray<{ readonly directory: string; readonly name: string; readonly description: string }>): SkillIntent {
  const words = intent.replace(WEB, ' ').toLowerCase();
  const titles = [...words.matchAll(/《([^《》]{1,120})》/gu)].map((match) => match[1]!.trim());
  const suggestedUse: SuggestedUse = {
    mode: /手动|只在我|指定时|manual/u.test(words) ? 'manual' : /自动|automatic/u.test(words) ? 'automatic' : null,
    scope: /(?:所有|全部|每一?本)的?(?:图书|书稿|书|稿件)|all (?:my )?books/u.test(words) ? 'all-books' : titles.length > 0 || /这本书|本书|这部书稿/u.test(words) ? 'books' : null,
    bookTitles: [...new Set(titles)].slice(0, 20),
  };
  const notes = /(?:翻译|译)(?:成|为|一下)|translate (?:it|them|the)|改写|改成|改一下|适配|本地化|rewrite|adapt/u.test(words)
    ? ['安装时保留原文，不翻译也不改写。装好后才能另外改写。'] : [];
  const result = (found: ReadonlyMap<string, readonly string[]>, question: string | null): SkillIntent => ({ directories: found, question, suggestedUse, notes });
  if (skills.length === 1) return result(new Map([[skills[0]!.directory, []]]), null);

  const declared = skills.map((skill) => ({ ...skill, names: [...new Set([skill.name, skill.directory.split('/').pop() ?? ''].map((value) => value.trim().toLowerCase()).filter((value) => value.length > 1))] }));
  const literal = new Map<string, string[]>();
  const refused = new Set<string>();
  for (const { directory, names } of declared) for (const name of names) {
    const at = new RegExp(`(?<![a-z0-9_-])${name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![a-z0-9_-])`, 'u').exec(words)?.index;
    if (at === undefined) continue;
    if (/(?:不要|不装|别装|不用|除了|排除|except|without|not)[^，。；,;]{0,16}$/u.test(words.slice(0, at))) refused.add(directory);
    else literal.set(directory, [...(literal.get(directory) ?? []), name]);
  }
  // 所有图书 is a scope and never a choice of every Skill.
  const everything = /(?:全部|所有|都|每个)(?:的)?(?:安?装|都?要|技能|skills?)|(?:技能|skills?)(?:全部|都)|\ball (?:of them|the skills|skills)\b|install all/u.test(words);
  if (everything && literal.size === 0) return result(new Map(skills.filter(({ directory }) => !refused.has(directory)).map(({ directory }) => [directory, ['全部']])), null);
  if (literal.size > 0) return result(literal, null);

  const english = [...new Set(words.match(/[a-z][a-z0-9-]{3,}/gu) ?? [])].filter((word) => !ENGLISH.has(word));
  const likely = new Map<string, string[]>();
  for (const { directory, name, description } of declared) {
    if (refused.has(directory)) continue;
    const says = `${name} ${description}`;
    const matched = [...english.filter((word) => says.toLowerCase().includes(word)), ...CONCEPTS.flatMap(([asked, offered]) => { const word = asked.exec(words)?.[0]; return word !== undefined && (offered.test(says) || asked.test(says)) ? [word] : []; })];
    if (matched.length > 0) likely.set(directory, [...new Set(matched)]);
  }
  return result(likely, likely.size === 0 ? `这个地址里有 ${skills.length} 个 Skill。要安装哪些？` : `按你写的内容，可能是勾选的这 ${likely.size} 个。请确认要安装哪些。`);
}
