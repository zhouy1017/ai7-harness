// “和 AI 改这一篇”里说的话，要不要先问一句（FR-DOC-066）。
//
// 改哪一篇哪一版写在框旁边，发出去的永远是那一篇那一版，不从话里猜。这里只认三样说得清的：明说新写一篇、
// 点了书里另一篇的名、说了另一个版本号。认出来先问，认不出来照框旁边写的做。不往这里加词。

import type { DocumentSummary } from "../../generated/DocumentSummary";
import { KINDS } from "./words";

export type Doubt =
  | { about: "new" }
  /** 点了名的别的几篇。 */
  | { about: "other"; docs: DocumentSummary[] }
  | { about: "version"; want: number };

const NUMBER = "[0-9零一二两三四五六七八九十百几]";
const NEW = new RegExp(`(?:写|新建)${NUMBER}*篇`);
const VERSION = new RegExp(`第(${NUMBER}+)个?版`, "g");

/** 全角半角、空格不算差别。 */
const plain = (text: string): string =>
  text.normalize("NFKC").replace(/\s/g, "");

/** 比名字时标点也不算：“新闻稿二”说的就是“新闻稿（二）”。 */
const bare = (name: string): string =>
  plain(name).replace(/[^\p{L}\p{N}]/gu, "");

/** 话里点了名的几篇：说篇名，或者说它是哪一种。长的先认，“新闻稿（二）”不算也点了“新闻稿”。 */
function named(
  text: string,
  all: readonly DocumentSummary[],
): DocumentSummary[] {
  const names = new Map<string, DocumentSummary[]>();
  const add = (name: string, one: DocumentSummary) =>
    names.set(name, [...(names.get(name) ?? []), one]);
  for (const one of all) add(bare(one.title), one);
  const titles = new Set(names.keys());
  for (const one of all) {
    // 有一篇就叫“新闻稿”，说“新闻稿”就是它，不是所有的新闻稿。
    const kind = bare(KINDS[one.kind]);
    if (!titles.has(kind)) add(kind, one);
  }
  names.delete("");
  let rest = bare(text);
  const found = new Set<DocumentSummary>();
  const longest = [...names].sort(([a], [b]) => b.length - a.length);
  for (const [name, docs] of longest) {
    if (!rest.includes(name)) continue;
    rest = rest.replaceAll(name, " ");
    for (const one of docs) found.add(one);
  }
  return [...found];
}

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

/**
 * 照框旁边写的 `here` 做以前，要不要先问。`chosen` 是哪一篇已经问过了，只再核版本：
 * 追问里选了篇也照样核。
 */
export function doubtOf(
  text: string,
  all: readonly DocumentSummary[],
  here: DocumentSummary,
  chosen = false,
): Doubt | undefined {
  const said = plain(text);
  if (!chosen) {
    if (NEW.test(said)) return { about: "new" };
    // 重名的，点了一篇也就点了另一篇。
    const docs = named(text, all).filter(({ id }) => id !== here.id);
    if (docs.length > 0) return { about: "other", docs };
  }
  const want = [...said.matchAll(VERSION)]
    .map(([, number]) => numberOf(number!))
    .find((one) => one > 0 && one !== here.at.version);
  return want === undefined ? undefined : { about: "version", want };
}
