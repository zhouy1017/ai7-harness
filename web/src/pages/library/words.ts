import type { BackupDamage } from "../../generated/BackupDamage";
import type { BackupWhy } from "../../generated/BackupWhy";
import type { BookHere } from "../../generated/BookHere";
import type { BookStage } from "../../generated/BookStage";
import type { MergeBookResult } from "../../generated/MergeBookResult";
import type { MergeWhat } from "../../generated/MergeWhat";
import type { PersonRole } from "../../generated/PersonRole";

export const ROLES: Record<PersonRole, string> = {
  author: "作者",
  editor: "责编",
  proofreader: "校对",
  designer: "美编",
  translator: "译者",
  reviewer: "外审",
};

export const STAGES: Record<BookStage, string> = {
  editing: "编辑中",
  published: "已出版",
};

export const HERE: Record<BookHere, string> = {
  absent: "现在的书库里没有",
  same: "两边一样",
  newer_here: "现在的书库里更新",
  newer_in_package: "备份里更新",
  both_changed: "两边都改过",
  // 服务只答一种，说不准是哪一样，所以两样都说。
  unreadable:
    "现在书库里的这一本读不出来，或者有它的文件、书库里却没有列着，没法比",
};

/** 合并改到的书，旧的撤销记录和新的稿子对不上，会清掉。 */
export const NO_UNDO =
  "合并改到的书，合并以前的改动就不能再一步步撤销了。要退回去，用合并以前另存的那一份。";

export const WHAT: Record<MergeWhat, string> = {
  books: "书",
  book_info: "书目信息",
  people: "人名",
  series: "书系",
  text: "正文",
  marks: "批注和修改建议",
  rounds: "稿次",
  versions: "版本",
  rules: "规则",
  word_lists: "词表",
  settings: "设置",
  records: "处理记录",
  documents: "文档",
  findings: "找到的问题和核查结果",
  archive: "全书资料",
  materials: "规范文件、资料和范例",
  skills: "技能",
  learning: "规则建议和习惯",
  delivery: "发稿、交付和维护记录",
  talks: "工作区的对话",
};

const WHY: Record<BackupWhy, string> = {
  missing: "文件不见了",
  unreadable: "读不出来",
  digest_mismatch: "内容和原来的不一样了",
  corrupt: "已经损坏",
};

export function missingLine(one: BackupDamage): string {
  return one.what === "book"
    ? `《${one.book.title}》整本没有带上：${WHY[one.why]}`
    : `${one.books.map(({ title }) => `《${title}》`).join("")}的 Word 原件没有带上：${WHY[one.why]}`;
}

export function resultLine(result: MergeBookResult): string {
  switch (result.result) {
    case "added":
      return "现在的书库里没有，会加进来";
    case "same":
      return "两边一样";
    case "updated":
      return "会取备份里的新改动";
    case "kept":
      return "只有现在的书库改过，不动它";
    case "removed":
      return "备份里已经删掉了，合并以后会收进“删掉的书”";
    case "unreadable":
      return "现在书库里的这一本读不出来，或者有它的文件、书库里却没有列着：不合并，也不动它";
    case "conflicts":
      return `有 ${result.count} 处要你选`;
    case "same_title":
      return "书库里有一本同名的书，但不是同一本，这一本不合并";
    case "missing":
      return "备份里这本书是坏的，跳过，现在书库里的不动";
  }
}

/** 换下来的那一份在哪里：可能是一份备份包，也可能是一个文件夹。`what` 是包里装了什么。 */
export function keptLine(path: string, what: "书库" | "这一本书"): string {
  return path.endsWith(".zip")
    ? `换之前的${what}另存成了一份备份包：${path}`
    : `换下来的内容放在这个文件夹里：${path}`;
}

export const when = (seconds: number): string =>
  seconds > 0 ? new Date(seconds * 1000).toLocaleDateString("zh-CN") : "";
