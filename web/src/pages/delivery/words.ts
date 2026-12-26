// 给编辑看的话。协议里加了种类而这里没有，就编译不过。

import type { ImportItem } from "../../generated/ImportItem";
import type { ImportWhat } from "../../generated/ImportWhat";
import type { LeftOutWhy } from "../../generated/LeftOutWhy";
import type { MarkKind } from "../../generated/MarkKind";

export const KINDS: Record<MarkKind, string> = {
  suggestion: "修改建议",
  comment: "批注",
  note: "备注",
  highlight: "高亮",
};

export const WHY: Record<LeftOutWhy, string> = {
  as_comment: "和另一条建议改的是同一处，改成批注带出去。",
  overlapping: "和另一条建议改的是同一处，没有选带批注，所以不带。",
  no_place: "原来那一处找不到了，或者位置待确认，不带。",
};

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

const HOW = {
  kept: "原样带出去",
  changed: "带出去会有变化",
  left_out: "带不出去",
};

export const itemLine = ({ what, how, count }: ImportItem): string =>
  `${WHAT[what]}（${count} 处）：${HOW[how]}。`;

/** 建议的文件名：书名，旧版带上版本名。文件名里不能有的字换掉。 */
export function fileName(title: string, version: string | undefined): string {
  const name = version ? `${title}（${version}）` : title;
  return `${name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")}.docx`;
}
