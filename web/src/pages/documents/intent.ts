// “和 AI 改这一篇”里说的话，说的是哪一篇（FR-DOC-066）。只认篇和版本；怎么改由服务照原话办。
//
// 改哪一篇，按这个次序认：点了选项的、话里点了名的、正开着的。点名的和开着的不是同一篇，先问。
// 只有话里没指着别的（别的篇名、别的文种、第几篇、另一份、好几篇）才直接改开着的这篇；指着了就问。

import type { Channel } from "../../generated/Channel";
import type { DocumentKind } from "../../generated/DocumentKind";
import type { DocumentSummary } from "../../generated/DocumentSummary";
import { KINDS, WRITABLE } from "./words";

export type Intent =
  | {
      op: "new";
      kind: DocumentKind;
      audience: string | null;
      channel: Channel;
      /** 一句话要了好几篇。 */
      several: boolean;
    }
  | { op: "askKind" }
  | { op: "which"; choices: DocumentSummary[]; why: "named" | "vague" }
  | { op: "none"; kind: DocumentKind }
  | { op: "revise"; doc: DocumentSummary }
  | { op: "busy"; doc: DocumentSummary }
  | { op: "readonly"; doc: DocumentSummary }
  | { op: "oldVersion"; doc: DocumentSummary; want: number };

const WORDS: [RegExp, DocumentKind][] = [
  // 带“作者”的排在“简介”前面。
  [/作者简介/, "author_bio"],
  [/新闻稿/, "press"],
  [/简介/, "synopsis"],
  [/推荐语/, "recommendation"],
  [/书讯/, "book_news"],
  [/审稿报告|审读报告/, "editorial_report"],
  [/给作者的(审稿)?意见/, "author_report"],
  [/专项/, "itemized_report"],
];

/** 全角半角、空格不算差别。 */
const plain = (text: string): string =>
  text.normalize("NFKC").replace(/\s/g, "");

const literal = (word: string): string =>
  word.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/** 话里提到的文种。长的先认，认过的那几个字不再认第二遍。 */
function kindsIn(text: string): DocumentKind[] {
  let rest = text;
  return WORDS.flatMap(([word, kind]) => {
    if (!word.test(rest)) return [];
    rest = rest.replace(new RegExp(word, "g"), "□");
    return [kind];
  });
}

const KIND = "(?:作者简介|新闻稿|内容简介|简介|推荐语|书讯)";
const COUNT = "(?:[0-9]+|[一两二三四五六七八九十几])";
const MANY = "(?:[2-9]|[0-9]{2,}|[两二三四五六七八九十几])";
const VERB = "(?:写|起草|拟|来|出|做|要|弄|生成|给我|补)";
/** 只当“做出一篇”讲的。“要个、给我个、补个”也可能是往这一篇里加。 */
const MAKE = "(?:写|起草|拟|来|出|做|弄|生成)";
/** 后面是这些的，说的是一篇里头的一块。 */
const PART = "(?!版|的开头|的结尾)";

/** 说的就是开着的这一篇。 */
const THIS = /(?:这|本|当前的?)一?(?:[篇份则](?![幅章])|个(?=稿))/g;

/** 要的是另一篇新的。只说“再写一个结尾”“再补一则故事”的是在改。 */
const NEW = new RegExp(
  [
    "新建|(?<!重)新写|另起一?[篇份]",
    `${VERB}(?:上|出)?${COUNT}?(?:个?新的)?[篇份](?![幅章])`,
    `${VERB}(?:上|出)?${COUNT}?则(?:新的?)?${KIND}`,
    `${MAKE}(?:上|出)?${COUNT}?个(?:新的?)?${KIND}${PART}`,
    `(?:再|另外?)(?:${MAKE}|要|给我)${COUNT}?个?(?:新的)?${KIND}(?!的|版)`,
    `(?:再|另外?)${VERB}(?:${COUNT}?[篇份个则])?[吧呗。!]*$`,
    `另外?(?:写|起草|拟|做|出)(?=${COUNT}?[篇份])`,
  ].join("|"),
);

/** “给我个新闻稿”：开着的就是新闻稿时，说不清是另写还是改。 */
const MAYBE = new RegExp(
  `(?:要|给我|补|加)${COUNT}?[个则](?:新的?)?${KIND}${PART}`,
);

/** “别再写一篇了”：说的正是不要新写。 */
const REFUSED = new RegExp(
  `(?:别|不要|不用|不必|不需要|不是|甭|勿)(?:让你|叫你|给我|帮我|再|又)*(?:另外?)?(?:${VERB}|新建|新写|另起)(?:上|出)?${COUNT}?[篇份个则]?(?:新的?)?${KIND}?`,
  "g",
);

/** “末尾补一个作者简介”：加在这一篇里头的，这里的文种名不是指另一篇。 */
const ADDED = new RegExp(
  `(?:末尾|结尾|开头|文末|篇末|最后|(?:□|稿|文)的?里面?)处?(?:再|另外?|也|,)?(?:补|加|插|附|放|写|来|添)(?:上|进)?(?:${COUNT}?[个则段句](?:新的?)?${KIND}?|${KIND})`,
  "g",
);

const NUMBER = "[0-9一二三四五六七八九十两]";
/** 数字后面跟着量词的是字数，不是第几篇。 */
const AMOUNT =
  "(?![0-9零一二三四五六七八九十两百千万]*[多来几个]*(?:[字句段行百千万]|左右))";
/** 篇名后面的数字。“一下”“一点”不是数字。 */
const NUMBERED = `(?!一[下点些定起样直])\\(?${AMOUNT}${NUMBER}+`;

/** 两篇分不出时，这些话是在挑其中的一篇。 */
const QUALIFIED = new RegExp(
  [
    `的(?=${KIND}|稿)`,
    "(?:看|用)的(?=改|短|长|缩|删|压|太|也|[,。!?]|$)",
    `(?:旧|老|原来|早先)(?=${KIND})`,
  ].join("|"),
);

/** 指着开着的这篇以外的：第几篇、那一篇、另一份、新闻稿二、两个简介。 */
const OTHER = new RegExp(
  [
    "(?:[0-9一两二三四五六七八九十百几每那另哪别上下前后旧]|其他|其它|别的|另外的?|所有的?|全部的?)一?[篇份](?![幅章])",
    `(?:第${COUNT}+|另外?一?|那一?|别的那?)个(?=${KIND}|稿|改|也|短|长|[,。!?]|$)`,
    `(?:${MANY}|所有的?|全部的?|每一?)个?(?:${KIND}|稿件)`,
    // “新闻稿二”“二号新闻稿”是编号，“新闻稿八百字”不是。
    `${KIND}${NUMBERED}`,
    `${NUMBER}+号的?(?=${KIND}|稿)`,
  ].join("|"),
);

/** “十二”是 12，“二十”是 20。 */
function numberOf(word: string): number {
  if (/^[0-9]+$/.test(word)) return Number(word);
  let total = 0;
  let digit = 0;
  for (const one of word) {
    if (one === "十" || one === "百") {
      total += (digit || 1) * (one === "十" ? 10 : 100);
      digit = 0;
    } else if (one !== "零") {
      digit = one === "两" ? 2 : "一二三四五六七八九".indexOf(one) + 1;
    }
  }
  return total + digit;
}

/** 话里指的第几版：没提是 0；提了说不清是哪一版的（“上一版”）是 -1。 */
export function versionAsked(said: string): number {
  const text = plain(said);
  const found =
    text.match(/第([0-9]+|[零一两二三四五六七八九十百]+)个?版/) ??
    text.match(/(?<![a-zA-Z])[vV]\.?([0-9]+)/) ??
    // “改一版”是再出一版，不是第一版：汉字数目要有“按、照”这类字带着。
    text.match(
      /(?:按照?|照着?|回到|回|拿|打开|基于)([一二三四五六七八九十]+)版/,
    ) ??
    text.match(/(?<![第0-9出写做来改给])([0-9]+)版(?![于时社本印])/);
  if (found) return numberOf(found[1]!);
  // “本书初版于……”说的是书，不是这篇文档。
  if (/(?:初版|首版|头一版)(?![于时社本印])/.test(text)) return 1;
  return /上一版|前一版|旧版|原来那一?版|最初那一?版/.test(text) ? -1 : 0;
}

/** 某一小句里这么说了，前面没有“不、别”。返回认到的那一处。 */
function affirmed(text: string, said: RegExp): RegExpMatchArray | undefined {
  for (const clause of text.split(/[，,。.；;！!？?]/)) {
    const found = clause.match(said);
    if (!found) continue;
    if (/[不别勿甭]|无[须需]/.test(clause.slice(0, found.index))) continue;
    return found;
  }
  return undefined;
}

const INTERNAL =
  /对内(?!容)|(?:给|发给?)(?:社内|内部)(?:的?(?:人|同事|编辑))?(?:看|用|传阅|的)|(?:社内|内部)(?:用|看|传阅|参考|发布)/;
const AUTHOR = /给作者(?:本人)?(?:看|用)|发给作者/;

/**
 * 写给谁、发到哪，只从编辑明说的话里认。对外的要先筛掉内部意见（FR-DOC-024），
 * 所以认不准的、两头都说了的，一律按对外写。
 */
export function writing(
  text: string,
  kind: DocumentKind,
  several: boolean,
): Intent {
  const to = affirmed(text, /给([^\s]{1,12}?)看(?![看着])/)?.[1];
  const audience = to && !/^[我你人]|^大家/.test(to) ? to : null;
  const internal = !!affirmed(text, INTERNAL);
  const author = !!affirmed(text, AUTHOR);
  const channel =
    affirmed(text, /对外/) || internal === author
      ? "external"
      : author
        ? "author"
        : "internal";
  return { op: "new", kind, audience, channel, several };
}

/** `here` 是开着的那一篇，`target` 是编辑在追问里点的。 */
export function intentOf(
  text: string,
  all: readonly DocumentSummary[],
  here: DocumentSummary,
  target?: DocumentSummary,
): Intent {
  const normal = plain(text);
  const marked = normal.replace(THIS, "□");
  /** 说了“这篇”的，就是开着的这一篇。 */
  const pointed = marked !== normal;
  const flat = marked.replace(REFUSED, "□").replace(ADDED, "□");
  if (!target && NEW.test(flat)) {
    const kind =
      kindsIn(flat)[0] ?? (/再|另/.test(flat) ? here.kind : undefined);
    if (kind && WRITABLE.includes(kind)) {
      const several = new RegExp(`${MANY}[篇份则个]`).test(flat);
      return writing(text, kind, several);
    }
    // 要新写，可是说不清写哪一种：问一句（FR-DOC-065）。
    return { op: "askKind" };
  }
  if (!target && MAYBE.test(flat) && kindsIn(flat).includes(here.kind)) {
    return { op: "askKind" };
  }
  const want = versionAsked(text);
  let doc = target;
  if (!doc) {
    // 先认篇名，长的先认；起了别的名字的，名字里的字不再当别的意思看。
    let masked = flat;
    let rest = flat;
    const found = new Set<string>();
    const titles = [...new Set(all.map(({ title }) => title))];
    titles.sort((one, other) => plain(other).length - plain(one).length);
    for (const title of titles) {
      const word = plain(title);
      if (!word) continue;
      // “新闻稿（二）”说成“新闻稿二”也是点它的名；“新闻稿二百字”不是。
      const bare = word.replace(/[()]/g, "");
      const forms = [
        new RegExp(literal(word), "g"),
        ...(bare === word ? [] : [new RegExp(literal(bare) + AMOUNT, "g")]),
      ];
      for (const form of forms) {
        const left = rest.replace(form, "□");
        if (left === rest) continue;
        found.add(title);
        rest = left;
        if (!all.some((one) => title === KINDS[one.kind])) {
          masked = masked.replace(form, "□");
        }
      }
    }
    const vague = OTHER.test(masked);
    // “第二篇新闻稿”里的“新闻稿”说的是哪一种，不是点名。
    const named = all.filter(
      (one) =>
        found.has(one.title) && !(vague && one.title === KINDS[one.kind]),
    );
    const kinds = kindsIn(masked);
    const foreign = kinds.filter((kind) => kind !== here.kind);
    const withHere = (some: DocumentSummary[]): Intent => ({
      op: "which",
      choices: [...some.filter((one) => one.id !== here.id), here],
      why: "named",
    });
    if (named.some((one) => one.title !== here.title)) return withHere(named);
    if (vague) {
      const choices = all.filter(
        (one) => kinds.length === 0 || kinds.includes(one.kind),
      );
      if (choices.length === 0) return { op: "none", kind: kinds[0]! };
      return { op: "which", choices, why: "vague" };
    }
    if (foreign.length > 0) {
      const others = all.filter((one) => foreign.includes(one.kind));
      if (others.length === 0) return { op: "none", kind: foreign[0]! };
      return withHere(others);
    }
    // 同一个名字、同一种文档不止一篇，话里又在挑：问一句，不当成开着的这篇。
    const about = named[0]?.kind ?? kinds[0] ?? here.kind;
    const pool = all.filter(
      (one) => one.kind === about || named.some((n) => n.title === one.title),
    );
    const elsewhere = all.some(
      (one) =>
        one.id !== here.id &&
        !!one.audience &&
        flat.includes(plain(one.audience)),
    );
    if (!pointed && pool.length > 1 && (elsewhere || QUALIFIED.test(flat))) {
      return withHere(pool);
    }
    doc = here;
  }
  if (doc.writing) return { op: "busy", doc };
  if (doc.read_only) return { op: "readonly", doc };
  if (want && want !== doc.at.version) return { op: "oldVersion", doc, want };
  return { op: "revise", doc };
}
