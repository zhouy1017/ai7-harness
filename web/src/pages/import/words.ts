// 给编辑看的话。协议里加了种类而这里没有，就编译不过。

import type { HiddenWhy } from "../../generated/HiddenWhy";
import type { ImportIssue } from "../../generated/ImportIssue";
import type { ImportItem } from "../../generated/ImportItem";
import type { ImportWhat } from "../../generated/ImportWhat";

const WHAT: Record<ImportWhat, string> = {
  inline_format: "有加粗、颜色等格式的段落",
  footnotes: "脚注和尾注",
  tables: "表格",
  images: "图片和图形",
  text_boxes: "文本框",
  formulas: "公式",
  fields: "页码、目录这类自动生成的内容",
  links: "链接",
  bookmarks: "书签",
  content_controls: "可填写的控件",
  numbering: "自动编号",
  ruby: "注音",
  tabs: "制表符",
  combined_characters: "分开写的字母和声调",
  headers_and_footers: "页眉页脚",
  sections: "分节和页面方向",
  embedded_files: "嵌在里面的别的文件",
  foreign_parts: "从别处插进来的整块内容",
  format_revisions: "只改了格式的修改",
  structure_revisions: "挪动、合并段落、删整段的修改",
  hidden_text: "看不见的文字",
  long_paragraphs: "特别长的段落",
  old_format: "旧格式文件的版式",
};

/** 和通常说法不一样的几种。 */
const SPECIAL: Partial<Record<ImportWhat, string>> = {
  footnotes: "注文可以改，引用的位置记着。",
  tables: "每一格的字可以看，表格里暂时不能改；导出时表格还在。",
  images: "稿件里不能改图；导出时图还在。",
  numbering: "编号不写进正文，导出时照常自动编号。",
  ruby: "只留正字，注音不进正文。",
  tabs: "变成一个空格。",
  combined_characters: "合成一个字母。",
  format_revisions: "不做成修改建议，文字不变。",
  structure_revisions: "做成批注说明，不能直接采用。",
  hidden_text: "照样进稿件，请逐处看一看。",
  long_paragraphs: "分成几段显示，导出时并回一段。",
  old_format: "字体、页面设置这些不带过来；原文件留着。",
};

export function itemLine({ what, how, count }: ImportItem): string {
  // 旧版文件里有读不了的记号，说清楚会错在哪里。
  if (what === "old_format" && how === "left_out") {
    return "这份旧格式文件是快速保存的，有些字是不是删掉了、藏起来了，可能没有认出来。请对一对原稿，或者让作者另存一份再导。";
  }
  const usual = {
    kept: "导出时原样还在。",
    changed: "稿件里的样子会变。",
    left_out: "不进稿件，原文件里还有。",
  }[how];
  // 特别的说法说的是进了稿件以后的样子，没进来的还照通常的说。
  const said = how === "left_out" ? usual : (SPECIAL[what] ?? usual);
  const many = what === "old_format" ? "" : `（${count} 处）`;
  return `${WHAT[what]}${many}：${said}`;
}

const HIDDEN: Record<HiddenWhy, string> = {
  hidden: "设成了隐藏",
  same_colour: "颜色和底色一样",
  too_small: "字小得看不见",
  zero_width: "夹着看不见的字符",
};

export function issueLine(issue: ImportIssue): string {
  switch (issue.kind) {
    case "repeated_chapter":
      return `章号和第 ${issue.first + 1} 段的重复`;
    case "missing_chapter":
      return `这一章前面缺了${issue.missing}`;
    case "empty_chapter":
      return "这一章只有标题，没有正文";
    case "garbled":
      return "像是乱码";
    case "hidden_text":
      return `看不见的文字（${HIDDEN[issue.why]}）`;
    case "number_lost":
      return "这里在 Word 里显示着一个自动的序号，没能带过来，请对着原稿补上";
  }
}
