// “和 AI 改这一篇”里说的话，说的是哪一篇（FR-DOC-066）。只认篇和版本；怎么改由服务照原话办。
//
// 改哪一篇，按这个次序认：点了选项的、话里点了名的、正开着的。点名的和开着的不是同一篇，先问。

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

const kindIn = (text: string): DocumentKind | undefined =>
  WORDS.find(([word]) => word.test(text))?.[1];

/** 要的是另一篇新的：“写一篇”“再写一篇”“来一份”。只说“再写一个结尾”的是在改。 */
const NEW =
  /(写|起草|拟|来|出)(一)?[篇份则]|另起一篇|(写|起草|来|出)(一)?个(新闻稿|内容简介|作者简介|推荐语|书讯)|再写$|另写$/;
const VAGUE =
  /第\s*[0-9一二三四五六七八九十]+\s*篇|另一篇|另外一篇|另外那篇|那一篇|那篇|上一篇|前一篇|后一篇|下一篇|别的那篇/;
const DIGITS = "一二三四五六七八九十";

/** 话里指的第几版：没提是 0；提了说不清是哪一版的（“上一版”）是 -1。 */
export function versionAsked(text: string): number {
  const found = text.match(/第\s*([0-9]+|[一二三四五六七八九十])\s*版/);
  if (found) return Number(found[1]) || DIGITS.indexOf(found[1]!) + 1;
  return /上一版|前一版|旧版|原来那一?版|最初那一?版/.test(text) ? -1 : 0;
}

function writing(text: string, kind: DocumentKind): Intent {
  const audience = text.match(/给([^，。,.！!\s]{1,12}?)看/)?.[1] ?? null;
  const channel = /给作者/.test(text)
    ? "author"
    : /对内|社内|内部/.test(text)
      ? "internal"
      : "external";
  return { op: "new", kind, audience, channel };
}

/** `here` 是开着的那一篇，`target` 是编辑在追问里点的。 */
export function intentOf(
  text: string,
  all: readonly DocumentSummary[],
  here: DocumentSummary,
  target?: DocumentSummary,
): Intent {
  const kind = kindIn(text);
  if (!target && NEW.test(text)) {
    const wanted = kind ?? (/再|另/.test(text) ? here.kind : undefined);
    if (wanted && WRITABLE.includes(wanted)) return writing(text, wanted);
    // 要新写，可是说不清写哪一种：问一句（FR-DOC-065）。
    return { op: "askKind" };
  }
  const want = versionAsked(text);
  let doc = target;
  if (!doc) {
    // “第二篇新闻稿”里的“新闻稿”说的是哪一种，不是点名。
    const vague = VAGUE.test(text);
    const titled = all.filter(
      (one) =>
        text.includes(one.title) && !(vague && one.title === KINDS[one.kind]),
    );
    const longest = Math.max(0, ...titled.map((one) => one.title.length));
    const named = titled.filter((one) => one.title.length === longest);
    if (named.length > 0 && !named.some((one) => one.id === here.id)) {
      return { op: "which", choices: [...named, here], why: "named" };
    }
    if (named.length > 0) doc = here;
    else if (vague) {
      const choices = all.filter((one) => !kind || one.kind === kind);
      if (kind && choices.length === 0) return { op: "none", kind };
      return { op: "which", choices, why: "vague" };
    } else if (kind && kind !== here.kind) {
      const others = all.filter((one) => one.kind === kind);
      if (others.length === 0) return { op: "none", kind };
      return { op: "which", choices: [...others, here], why: "named" };
    } else doc = here;
  }
  if (doc.writing) return { op: "busy", doc };
  if (doc.read_only) return { op: "readonly", doc };
  if (want && want !== doc.at.version) return { op: "oldVersion", doc, want };
  return { op: "revise", doc };
}
