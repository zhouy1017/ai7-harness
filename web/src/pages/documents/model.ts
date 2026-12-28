// 文档内容上的几件小事：两份一样不一样、哪个更新、改了一处记成编辑改定、两版差在哪里。

import type { Block } from "../../generated/Block";
import type { DocumentAt } from "../../generated/DocumentAt";
import type { DocumentBody } from "../../generated/DocumentBody";
import type { DocumentDetail } from "../../generated/DocumentDetail";
import type { Section } from "../../generated/Section";

export interface Content {
  title: string;
  body: DocumentBody;
}

export const contentOf = ({ summary, body }: DocumentDetail): Content => ({
  title: summary.title,
  body,
});

export const atOf = ({ version, edits }: DocumentDetail): DocumentAt => ({
  version: version.number,
  edits,
});

export const older = (one: DocumentAt, other: DocumentAt): boolean =>
  one.version < other.version ||
  (one.version === other.version && one.edits < other.edits);

/** 一样不一样。不看字段的先后。 */
export function same(one: unknown, other: unknown): boolean {
  if (one === other) return true;
  if (typeof one !== "object" || typeof other !== "object") return false;
  if (!one || !other) return false;
  const keys = Object.keys(one);
  return (
    keys.length === Object.keys(other).length &&
    keys.every((key) =>
      same(
        (one as Record<string, unknown>)[key],
        (other as Record<string, unknown>)[key],
      ),
    )
  );
}

/** 换掉第几节的第几块。动过的那一节记成编辑改定的，AI 重写时原样留着。 */
export function changeBlock(
  body: DocumentBody,
  section: number,
  block: number,
  next: Block,
): DocumentBody {
  return changeSection(body, section, (one) => ({
    ...one,
    blocks: one.blocks.map((old, nth) => (nth === block ? next : old)),
  }));
}

export function changeSection(
  body: DocumentBody,
  section: number,
  change: (one: Section) => Section,
): DocumentBody {
  return {
    ...body,
    sections: body.sections.map((one, nth) =>
      nth === section ? { ...change(one), set_by: "editor" } : one,
    ),
  };
}

/** 一行一行地摊开，用来比较和另存。 */
export function lines({ title, body }: Content): string[] {
  const all = [title];
  for (const section of body.sections) {
    if (section.title) all.push(section.title);
    for (const block of section.blocks) {
      switch (block.kind) {
        case "paragraph":
          all.push(block.text);
          break;
        case "list":
          all.push(...block.items);
          break;
        case "quote":
          all.push(`“${block.text}”`);
          break;
        case "item":
          all.push(
            block.seen ? `“${block.seen.quote}” ${block.text}` : block.text,
          );
          break;
        case "table":
          all.push(...[block.columns, ...block.rows].map((r) => r.join("　")));
      }
    }
  }
  return all;
}

export type Change = [how: "same" | "gone" | "new", text: string];

/** 按行比：去掉的、加上的、没动的。文档短，直接算最长公共部分。 */
export function compare(before: string[], after: string[]): Change[] {
  const n = before.length;
  const m = after.length;
  const best = Array.from({ length: n + 1 }, () => new Array<number>(m + 1));
  for (let i = n; i >= 0; i--) {
    for (let j = m; j >= 0; j--) {
      best[i]![j] =
        i === n || j === m
          ? 0
          : before[i] === after[j]
            ? best[i + 1]![j + 1]! + 1
            : Math.max(best[i + 1]![j]!, best[i]![j + 1]!);
    }
  }
  const all: Change[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && before[i] === after[j]) {
      all.push(["same", before[i]!]);
      i++;
      j++;
    } else if (i < n && (j === m || best[i + 1]![j]! >= best[i]![j + 1]!)) {
      all.push(["gone", before[i++]!]);
    } else all.push(["new", after[j++]!]);
  }
  return all;
}
