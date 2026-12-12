import type { GitHubSkillsFound } from '../../shared/protocol/skill-library.js';

/**
 * Issue #1772 (K4c): how and where the editor's words ask a Skill to be used. It prefills a form, so it may only ever say less than
 * they did: a mode or a scope counts where a clause plainly asks for it. Refused, quoted, conditional and contradictory words leave it
 * unset, and a narrower scope said anywhere is never widened by another phrase.
 */
type SuggestedUse = GitHubSkillsFound['suggestedUse'];

/** Refusals, exclusions, conditions and questions: a clause holding any of them asks for nothing. 特别, 类别 and the like are ordinary words. */
const WITHHELD = /不|勿|没|未|无需|无须|禁|避免|取消|拒绝|除|以外|之外|例外|(?<![特分类级个识区性])别(?!的|人|名)|如果|假如|若|是否|可能|也许|吗|[?？]|\b(?:not|no|never|without|except|exclud\w*|unless|avoid|cannot|dont|if|whether|maybe)\b|n['’]t\b/iu;
const ALL = /(?:所有|全部|每一?[本部])的?(?:图书(?!馆)|书稿|稿件|书(?![名架目评系店单])|(?<=[本部]))(?!\s*(?:[里中内之的（(]|当中))|\b(?:all (?:of )?(?:my |the )?books|every book)\b(?!\s+(?:in|about|by|from|of|on|that|which|with)\b)/iu;
const NARROW = /这一?[本部]|当前(?:图书|书稿)|(?<![每一两几多各\d])本书|(?:部分|某些|个别|几本|(?<!每)一本|两本|选定|指定)的?(?:图书|书稿|书)|\bthis book\b/iu;
const ONLY = /(?:只|仅|限)(?:能|可以?)?(?:用于|用在|用到|用来|给|对|适用)|限于|\bonly (?:for|in|on|to|use[ds]? (?:for|in|on))\b/iu;
const AUTOMATIC = /自动(?:启用|使用|应用|开启|选用|调用|匹配|用|模式|方式|(?=\s|$))|\b(?:automatic|automatically)\b(?!\s+(?:update|check|translat|install|download))/iu;
const MANUAL = /手动(?!更新|检查|安装|翻译|下载)|只在我|我?指定时|\bmanual(?:ly)?\b(?!\s+(?:update|check|translat|install|download))/iu;
/** Words that make a clause a request of its own. Without one, a fragment after a refusal continues the refusal. */
const ASKS = /而是|用|都|给|要|请|设|改|选|开|\b(?:for|use|in|to|please)\b/iu;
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
    .replace(/“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"]*"|`[^`]*`/gu, ' ').replace(/[\w.-]+(?:\/[\w.-]+)+/gu, ' ');
  for (const name of names) words = words.replace(new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![\\w-])`, 'giu'), ' ');

  const asked = { automatic: false, manual: false, all: false, narrow: false, only: false };
  const withheld = { automatic: false, manual: false, scope: false };
  const wanted = new Set<string>();
  const excluded = new Set<string>();
  for (const sentence of words.split(/(?<=[?？])|[。；;！!\n]|\.(?=\s|$)/u)) {
    let refusing = false;
    for (const clause of clausesOf(sentence)) {
      if (clause.trim() === '') continue;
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
  const everywhere = asked.all && !asked.narrow && !asked.only && wanted.size === 0 && !withheld.scope && !broken;
  return { mode: automatic === manual ? null : manual ? 'manual' : asked.manual ? null : 'automatic', scope: books ? 'books' : everywhere ? 'all-books' : null, bookTitles: books ? bookTitles : [] };
}
