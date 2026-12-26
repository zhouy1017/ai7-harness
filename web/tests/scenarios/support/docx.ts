import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import type { Page } from "@playwright/test";

// 解开一个 .docx，看里面的段落、修订和批注。自己解，不用产品的代码，导出写错了才看得出来。

export interface Docx {
  /** 接受全部修订以后的各段，空段不算。 */
  accepted: string[];
  /** 拒绝全部修订以后的各段，空段不算。 */
  rejected: string[];
  revisions: Revision[];
  comments: Comment[];
}

export interface Revision {
  kind: "ins" | "del" | "moveFrom" | "moveTo" | "format";
  author: string;
  /** 动到的字。段落标记的和只改格式的是空的。 */
  text: string;
}

export interface Comment {
  author: string;
  text: string;
  /** 批注框住的字，删掉的和插入的都在内；跨段的用换行隔开。 */
  quote: string;
}

/** XML 交给页面里的浏览器去读，随便哪个页面都行。 */
export async function readDocx(page: Page, path: string): Promise<Docx> {
  const parts = unzip(readFileSync(path));
  const text = (name: string) => parts.get(name)?.toString("utf8");
  const document = text("word/document.xml");
  if (document === undefined) throw new Error(`里面没有正文：${path}`);
  return page.evaluate(parse, {
    document,
    comments: text("word/comments.xml"),
  });
}

/** 只认 Word 文件用得到的：不分卷、不超过 4 GB，存着或压缩着。 */
function unzip(zip: Buffer): Map<string, Buffer> {
  const end = zip.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  if (end < 0) throw new Error("不是压缩包");
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const parts = new Map<string, Buffer>();
  for (let i = 0; i < count; i += 1) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error("压缩包目录坏了");
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    const start =
      local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    if (method !== 0 && method !== 8) throw new Error(`解不开：${name}`);
    parts.set(name, method === 0 ? data : inflateRawSync(data));
    at +=
      46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return parts;
}

/** 在页面里跑，用不了外面的东西。 */
function parse(xml: { document: string; comments?: string }): Docx {
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const read = (source: string) => {
    const tree = new DOMParser().parseFromString(source, "application/xml");
    if (tree.querySelector("parsererror")) throw new Error("XML 读不出来");
    return tree;
  };
  const attribute = (node: Element, name: string) =>
    node.getAttributeNS(W, name) ?? "";
  /** 这个节点写出来是什么字。 */
  const written = (node: Element): string => {
    if (node.namespaceURI !== W) return "";
    switch (node.localName) {
      case "t":
      case "delText":
        return node.textContent ?? "";
      case "tab":
        // 段落属性里的 tab 是制表位，不是字。
        return node.parentElement?.localName === "r" ? "\t" : "";
      case "br":
      case "cr":
        return "\n";
      default:
        return "";
    }
  };
  const kinds = ["ins", "del", "moveFrom", "moveTo"] as const;
  type Kind = (typeof kinds)[number];
  const kindOf = (node: Element): Kind | undefined =>
    node.namespaceURI === W
      ? kinds.find((kind) => kind === node.localName)
      : undefined;
  const gone = {
    accepted: new Set<Kind>(["del", "moveFrom"]),
    rejected: new Set<Kind>(["ins", "moveTo"]),
  };

  const result: Docx = {
    accepted: [],
    rejected: [],
    revisions: [],
    comments: [],
  };
  const open = new Set<string>();
  const quotes = new Map<string, string>();
  const quote = (text: string) => {
    for (const id of open) quotes.set(id, (quotes.get(id) ?? "") + text);
  };
  /** 还没收尾的一段：段落标记在这个读法里没了，就和下一段接上。 */
  const pending = { accepted: "", rejected: "" };

  /** 走一遍一段里面的东西：分进两种读法，顺带记下批注框住了什么。 */
  const walk = (node: Element, inside: readonly Kind[]): void => {
    // 文本框和注音另算，不混进这一段。
    if (node.localName === "txbxContent" || node.localName === "rt") return;
    if (node.namespaceURI === W && node.localName === "commentRangeStart") {
      open.add(attribute(node, "id"));
    }
    if (node.namespaceURI === W && node.localName === "commentRangeEnd") {
      open.delete(attribute(node, "id"));
    }
    const text = written(node);
    if (text) {
      quote(text);
      for (const view of ["accepted", "rejected"] as const) {
        if (!inside.some((kind) => gone[view].has(kind))) pending[view] += text;
      }
    }
    const kind = kindOf(node);
    const within = kind ? [...inside, kind] : inside;
    for (const child of node.children) walk(child, within);
  };

  const body = read(xml.document);
  const paragraphs = [...body.getElementsByTagNameNS(W, "p")].filter((one) => {
    for (let up = one.parentElement; up; up = up.parentElement) {
      if (up.localName === "txbxContent") return false;
    }
    return true;
  });
  for (const paragraph of paragraphs) {
    if (open.size) quote("\n");
    const properties = [...paragraph.children].find(
      (child) => child.localName === "pPr",
    );
    const mark = [...(properties?.children ?? [])].find(
      (child) => child.localName === "rPr",
    );
    const marked = [...(mark?.children ?? [])].flatMap(
      (child) => kindOf(child) ?? [],
    );
    for (const child of paragraph.children) {
      if (child !== properties) walk(child, []);
    }
    for (const view of ["accepted", "rejected"] as const) {
      if (marked.some((kind) => gone[view].has(kind))) continue;
      if (pending[view]) result[view].push(pending[view]);
      pending[view] = "";
    }
  }
  for (const view of ["accepted", "rejected"] as const) {
    if (pending[view]) result[view].push(pending[view]);
  }

  const all = (node: Element): string =>
    written(node) + [...node.children].map(all).join("");
  for (const node of body.getElementsByTagNameNS(W, "*")) {
    const kind =
      kindOf(node) ??
      (/^(rPr|pPr)Change$/.test(node.localName) ? "format" : undefined);
    if (!kind) continue;
    result.revisions.push({
      kind,
      author: attribute(node, "author"),
      text: kind === "format" ? "" : all(node),
    });
  }
  if (xml.comments !== undefined) {
    const tree = read(xml.comments);
    for (const node of tree.getElementsByTagNameNS(W, "comment")) {
      result.comments.push({
        author: attribute(node, "author"),
        text: [...node.getElementsByTagNameNS(W, "p")].map(all).join("\n"),
        quote: quotes.get(attribute(node, "id")) ?? "",
      });
    }
  }
  return result;
}
