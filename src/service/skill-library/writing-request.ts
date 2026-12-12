import type { SkillHandoff, SkillRequestRoute } from '../../shared/protocol/skill-writing.js';

/**
 * Issue #1772 (K5d): what the editor's words about a Skill ask for, read with fixed rules and no model. Everything that already has a
 * preview goes on to it unchanged; only writing and translating need a model; what could be either is asked about, never guessed.
 * The route starts nothing.
 */
const ADDRESS = /(?:https?:\/\/)?(?:www\.)?github\.com\/[\w.-]+\/[\w.-]+/iu;
const LEAD = /^(?:请|麻烦|帮我|给我|替我|你|能不能|能否|可不可以|可以|我想要?|我要|想|先|再|然后|接着|最后|并且?|而且|也|顺便|把|将|the |please |can you |then |and |also |\s)+/iu;
const REFUSED = /^(?:不要|不必|不用|无需|无须|别|勿|do not |don['’]t |never )/iu;
const THIS = '(?:(?:这个|该|此|它|当前)?(?:的)?(?:技能|skill)?|this skill|it)';
const VERSIONS = '(?:版|version|差异|区别|不同|上游|原来|原文|原版|来源|之前|修改前|改动)';
const HANDOFFS: ReadonlyArray<readonly [SkillHandoff, RegExp]> = [
  ['check-update', new RegExp(`^(?:(?:检查|查看|看看|看下|查一下|有没有|有无|是否有)(?:一下)?.{0,10}(?:更新|新版)|更新到|升级(?:到|${THIS}\\s*$)|${THIS}有(?:没有)?(?:更新|新版).{0,4}$|check .{0,20}updates?\\b|upgrade\\b)`, 'iu')],
  ['compare', new RegExp(`^(?:比较|对比|比对|看看|看下|compare|diff)(?:一下)?(?:.{0,16}${VERSIONS}.{0,10})?$|^${THIS}?和.{0,16}(?:有什么|有哪些|的)(?:差异|区别|不同)`, 'iu')],
  ['rollback', /^(?:回退|回滚|roll ?back)|^(?:退回|恢复|还原|撤销|回到|revert|restore)(?:到|成|为|to)?.{0,10}(?:版|version|修改前|改动前|上次|之前|刚才|刚刚|原样)/iu],
  ['use', new RegExp(`^(?:启用|停用|禁用|enable|disable)`, 'iu')],
  ['export', /^(?:导出|export\b)/iu],
  ['retire', new RegExp(`^(?:删除|删掉|移除|卸载|delete|remove|uninstall)\\s*${THIS}\\s*$|^${THIS}\\s*(?:删除|删掉|卸载)(?:了|吧)?$`, 'iu')],
  ['install', /^(?:安装|装上|下载|install\b|download\b)/iu],
];
const MESSAGES: Readonly<Record<SkillHandoff, string>> = {
  install: '先读取这个地址并列出里面的技能，选定后再确认安装。', 'check-update': '先检查来源有没有新版本，看过差异后再决定是否采纳。', compare: '先选择要比较的两个版本。',
  rollback: '先选择要回到的版本，看过差异后再确认。', use: '先查看现在的内容，再确认使用方式和适用的书。', export: '先查看会导出的文字，再确认保存。', retire: '先查看删除会影响什么，再确认。',
};
const TRANSLATE = /^(?:(?:全文|整个|完整|全部|.{0,12}?)(?:翻译|译)(?:成|为|一下|到|这个|该|它|全文|正文|$)|汉化|translate\b)/iu;
const CREATE = /(?:新建|创建|新写|写|做|建|编|生成|制作)(?:一下)?(?:一?[个份套项条]|新的?)|^(?:新建|创建)|\b(?:create|write|make|draft)\b.{0,20}\b(?:an?|new|skill)\b/iu;
const VAGUE = new RegExp(`^(?:更新|改|修改|调整|优化|改进|完善|处理|弄|update|change|improve|fix)(?:一下|下)?\\s*${THIS}\\s*(?:一下)?[吧呀]?$`, 'iu');

const clarify = (question: string): SkillRequestRoute => ({ kind: 'clarify', question });

/** `about` is what the editor has open: a kept Skill or a draft, the form for a new one, or nothing in particular. */
export function routeSkillRequest(text: string, about: 'skill' | 'new' | null): SkillRequestRoute {
  const words = text.normalize('NFC');
  const address = ADDRESS.test(words);
  const clauses = words.replace(new RegExp(ADDRESS.source + '\\S*', 'giu'), ' ').split(/[。；;！!？?\n，,]|\.(?=\s|$)/u).map((clause) => clause.trim().replace(LEAD, '').trim())
    .filter((clause) => clause !== '' && !REFUSED.test(clause));
  if (clauses.length === 0 && !address) return clarify('请说明要新写、修改还是翻译技能，以及具体要求。');
  const handoffs = new Set<SkillHandoff>();
  let [creates, translates, writes] = [false, false, false];
  for (const clause of clauses) {
    const handoff = HANDOFFS.find(([, pattern]) => pattern.test(clause))?.[0];
    if (handoff !== undefined) handoffs.add(handoff);
    else if (CREATE.test(clause)) creates = true;
    else if (TRANSLATE.test(clause)) translates = true;
    else if (!VAGUE.test(clause)) writes = true;
  }
  // An installation keeps the original and says so: what else the words ask of it comes after.
  if (address) return creates ? clarify('要安装这个地址里的技能，还是另外新写一个？新写时不会读取这个地址。') : { kind: 'handoff', to: 'install', message: MESSAGES.install };
  // Enabling always follows a saved text, and the preview asks about it there.
  if (creates || translates || writes) handoffs.delete('use');
  if (handoffs.size > 1 || (handoffs.size === 1 && (creates || translates))) return clarify('这段话里有不止一件事。请先说要做哪一件，完成后再做下一件。');
  const [to] = handoffs;
  if (to !== undefined) return { kind: 'handoff', to, message: MESSAGES[to] };
  if (creates) return { kind: 'write' };
  if (about === null) return clarify(translates ? '要翻译哪一个技能？' : '要新写一个技能，还是修改已有的哪一个？');
  if (translates && writes) return clarify('要先翻译，还是先修改内容？请一次说一件。');
  if (translates) return about === 'skill' ? { kind: 'translate' } : clarify('要翻译哪一个技能？');
  return writes ? { kind: 'write' } : clarify(about === 'skill' ? '想改哪里？也可以说「检查更新」看看来源有没有新版本。' : '请写明这个技能做什么、什么时候用。');
}
