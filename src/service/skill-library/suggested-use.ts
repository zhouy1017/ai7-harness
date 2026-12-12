import type { GitHubSkillsFound } from '../../shared/protocol/skill-library.js';

/**
 * Issue #1772 (K4c): how and where the editor's words ask a Skill to be used. It prefills a form, so it may only ever say less than
 * they did: a mode or a scope counts where a clause plainly asks for it. Refused, quoted, conditional and contradictory words leave it
 * unset, and a narrower scope said anywhere is never widened by another phrase.
 *
 * All books and automatic use are the two wide answers. They are given only when every clause of the request is understood and none
 * limits them: a limit can be put in any words, so it is the known harmless words that are listed here, not the limits.
 */
type SuggestedUse = GitHubSkillsFound['suggestedUse'];

/** Refusals, exclusions, conditions and questions: a clause holding any of them asks for nothing. 特别, 类别 and the like are ordinary words. */
const WITHHELD = /不|勿|没|未|无需|无须|禁|避免|取消|拒绝|除|以外|之外|例外|(?<![特分类级个识区性])别(?!的|人|名)|如果|假如|若|是否|可能|也许|吗|[?？]|\b(?:not|no|never|without|except|exclud\w*|unless|avoid|cannot|dont|if|whether|maybe)\b|n['’]t\b/iu;
const ALL = /(?:所有|全部|每一?[本部])的?(?:图书(?!馆)|书稿|稿件|书(?![名架目评系店单])|(?<=[本部]))(?!\s*(?:[里中内之的（(]|当中))|\b(?:all (?:of )?(?:my |the )?books|every book)\b(?!\s+(?:in|about|by|from|of|on|that|which|with)\b)/iu;
const NARROW = /这一?[本部](?:图书|书稿|稿件|书)?|当前(?:图书|书稿)|(?<![每一两几多各\d])本书|(?:部分|某些|个别|几本|(?<!每)一本|两本|选定|指定)的?(?:图书|书稿|书)|\bthis book\b/iu;
const ONLY = /(?:只|仅|限)(?:能|可以?)?(?:用于|用在|用到|用来|给|对|适用)|限于|\bonly (?:for|in|on|to|use[ds]? (?:for|in|on))\b/iu;
const AUTOMATIC = /自动(?:启用|使用|应用|开启|选用|调用|匹配|用|模式|方式|(?=\s|$))|\b(?:automatic|automatically)\b(?!\s+(?:update|check|translat|install|download))/iu;
const MANUAL = /手动(?!更新|检查|安装|翻译|下载)|只在我|我?指定时|\bmanual(?:ly)?\b(?!\s+(?:update|check|translat|install|download))/iu;
/** Words that make a clause a request of its own. Without one, a fragment after a refusal continues the refusal. */
const ASKS = /而是|用|都|给|要|请|设|改|选|开|\b(?:for|use|in|to|please)\b/iu;
/** In place of a Skill's name or a path, and of quoted words. The first is understood; what a quotation means is not. */
const [NAME, QUOTE] = ['◆', '◇'];
const USES = [ALL, NARROW, AUTOMATIC, MANUAL, /《\d+》|◆/u].map((pattern) => new RegExp(pattern.source, 'giu'));
/** What a request about use is made of, besides its modes and scopes. No word here can limit one. */
const PLAIN = /(?:安装|装好|装完|装上)(?:了)?(?:以|之)?后|这(?:个|些|几个)?(?:技能|skills?)|成中文|为中文|翻译|改写|修改|安装|装上|装好|装|启用|开启|使用|应用|适用|用于|用在|用到|用|于|设为|设成|改为|改成|而是|选择|模式|方式|范围|麻烦|请|帮我|给我|我的|(?:github|仓库|标签|分支|目录|提交号?|版本)(?:\s*(?:是|为|[:：])?\s*[\w.◆-]+)?|从|里面?|中|给|对|在|把|将|它们?|技能|都|就|可以|要|并且?|而且|也|和|或者?|以及|及|然后|同时|一下|默认|直接|先|再|是|为|了|吧|的|谢谢|特别|适合|校对|类别|[:：]|\b(?:(?:once|after) (?:it is |they are )?installed|please|thanks?|thank you|install|use|enable|apply|it|them|for|on|to|the|this|these|and|also|then|with|mode|scope|skills?)\b/giu;
const REFUSAL = /^\s*(?:也|和|或者?|以及|及|并且?|而且|and|or)?\s*(?:请|please)?\s*(?:不要|不用|不需要|无需|无须|别|勿|do not|don['’]t)\s*/iu;
/** The only things a request may refuse and still be unlimited in its use: changing the text, a mode, and one of the Skills. */
const REFUSED = /(?:翻译|改写|修改|更新|适配)(?:它们?|成中文|为中文|原文|内容)?|安装|装|自动(?:启用|使用|用)?|手动(?:启用|使用|用)?|◆|\b(?:translate|rewrite|update|install|it|them|use|manual(?:ly)?|automatic(?:ally)?)\b/giu;
/** A clause that only says what to install may name it in any words that could not be a limit or a condition. */
const INSTALLS = /^\s*(?:请|帮我|麻烦|先|再|只|仅)*\s*(?:安?装(?!包)|下载|添加|把.*(?:装上|安装|装好)\s*$|(?:please\s+)?(?:install|add)\b)/iu;
const LIMITS = /通过|同意|确认|批准|审核|(?:只|仅)(?!安?装)|限|才|但|给|用于|针对|对于|适用|适合|后|前|时|当|等|书|稿|读物|作品|范围|《|◇|\b(?:only|but|for|once|after|when|until|before|books?)\b/iu;
const nothingLeft = (text: string): boolean => !/[\p{L}\p{N}◇]/u.test(text);

/** Whether a clause certainly puts no limit on an answer given elsewhere in the request. */
const unlimited = (clause: string): boolean => clause.split(/[，,、]/u).every(unlimitedPart);
function unlimitedPart(clause: string): boolean {
  const refusal = REFUSAL.exec(clause);
  if (refusal !== null) {
    const what = clause.slice(refusal[0].length);
    return !nothingLeft(what.replaceAll(NAME, 'x')) && nothingLeft(what.replace(REFUSED, ' ').replace(/[和或、]/gu, ' '));
  }
  if (nothingLeft(USES.reduce((text, pattern) => text.replace(pattern, ' '), clause).replace(PLAIN, ' '))) return true;
  return INSTALLS.test(clause) && !WITHHELD.test(clause) && !LIMITS.test(clause) && !USES.slice(0, 4).some((pattern) => clause.search(pattern) >= 0);
}
const TITLE = /《([^《》]{1,120})》/gu;

/** One sentence as clauses. 或…, 和… and a list after “不要：” stay with what they continue; 但… and 只用… begin something else. */
function clausesOf(sentence: string): string[] {
  if (WITHHELD.test(/^[^:：]*(?=[:：])/u.exec(sentence)?.[0] ?? '')) return [sentence];
  return sentence.replace(/(?=而是|改为|(?<!不)但|\bbut\b)/giu, '\n').replace(/(?<![不要是别能可非得想会])(?=(?:只|仅)(?:能|可以?)?(?:用|给|对|适|限))/gu, '\n')
    .split(/\n|[，,](?!\s*(?:或|和|及|以及|也|还有|并|(?:or|and|nor)\b))/iu);
}

/** `written` is without its addresses; `names` are the Skills on offer, whose own names say nothing about their use. */
export function readSuggestedUse(written: string, names: readonly string[]): SuggestedUse {
  const titles: string[] = [];
  let words = written.normalize('NFC').replace(TITLE, (_whole, title: string) => `《${titles.push(title.trim()) - 1}》`)
    .replace(/“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"]*"|`[^`]*`/gu, QUOTE).replace(/[\w.-]+(?:\/[\w.-]+)+/gu, ` ${NAME} `);
  for (const name of names) words = words.replace(new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![\\w-])`, 'giu'), ` ${NAME} `);

  const asked = { automatic: false, manual: false, all: false, narrow: false, only: false };
  const withheld = { automatic: false, manual: false, scope: false };
  const wanted = new Set<string>();
  const excluded = new Set<string>();
  let understood = true;
  for (const sentence of words.split(/(?<=[?？])|[。；;！!\n]|\.(?=\s|$)/u)) {
    let refusing = false;
    for (const clause of clausesOf(sentence)) {
      if (clause.trim() === '') continue;
      understood &&= unlimited(clause) || (REFUSAL.test(clause) && (ALL.test(clause) || /《\d+》/u.test(clause)) && !AUTOMATIC.test(clause));
      const named = [...clause.matchAll(/《(\d+)》/gu)].map(([, index]) => titles[Number(index)]!);
      const narrow = named.length > 0 || NARROW.test(clause);
      const all = ALL.test(clause);
      refusing = WITHHELD.test(clause) || (refusing && !ASKS.test(clause));
      if (refusing) {
        withheld.automatic ||= AUTOMATIC.test(clause);
        withheld.manual ||= MANUAL.test(clause);
        withheld.scope ||= all || narrow;
        for (const title of named) excluded.add(title);
        continue;
      }
      asked.automatic ||= AUTOMATIC.test(clause);
      asked.manual ||= MANUAL.test(clause);
      asked.all ||= all;
      asked.narrow ||= NARROW.test(clause);
      asked.only ||= ONLY.test(clause);
      for (const title of named) wanted.add(title);
    }
  }
  const automatic = asked.automatic && !withheld.automatic;
  const manual = asked.manual && !withheld.manual;
  const bookTitles = [...wanted].filter((title) => !excluded.has(title)).slice(0, 20);
  // A title left open may hold any of these words, so nothing wide is read out of such a text.
  const broken = /[《》]/u.test(words.replace(/《\d+》/gu, ''));
  const books = !asked.all && (asked.narrow || bookTitles.length > 0);
  const everywhere = understood && asked.all && !asked.narrow && !asked.only && wanted.size === 0 && !withheld.scope && !broken;
  return { mode: automatic === manual ? null : manual ? 'manual' : asked.manual || !understood ? null : 'automatic', scope: books ? 'books' : everywhere ? 'all-books' : null, bookTitles: books ? bookTitles : [] };
}
