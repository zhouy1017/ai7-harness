// 批注总览的筛选：章、类别、处置到哪一步、谁提的。在手里这一份上挑，不再去读。

import type { FindingCategory } from "../../generated/FindingCategory";
import type { FindingOrigin } from "../../generated/FindingOrigin";
import type { MarkOrigin } from "../../generated/MarkOrigin";
import type { MarkState } from "../../generated/MarkState";
import type { Entry } from "./entries";
import { CATEGORIES, MARK_STATES, SOURCES } from "./words";

/** 空的是都要。 */
export interface Filter {
  chapter: string;
  /** `none` 是没有分类的：不是审阅查出来的。 */
  category: FindingCategory | "none" | "";
  /** `none` 是没有转成批注的；`gone` 是并掉、舍弃、不成立的，平时不摆，挑了才摆。 */
  state: MarkState | "none" | "gone" | "";
  origin: FindingOrigin | MarkOrigin | "";
}

export const ALL: Filter = { chapter: "", category: "", state: "", origin: "" };

export const filtering = (filter: Filter) =>
  Object.values(filter).some(Boolean);

const stateOf = ({ finding, mark }: Entry) =>
  finding ? (finding.mark_state ?? "none") : mark.state;

const originOf = ({ finding, mark }: Entry) =>
  mark ? mark.source.from : finding.model === null ? "rules" : "model";

export const passes = (filter: Filter, one: Entry): boolean =>
  (!filter.chapter || filter.chapter === one.chapter) &&
  (!filter.category || filter.category === (one.finding?.category ?? "none")) &&
  (!filter.state || filter.state === "gone" || filter.state === stateOf(one)) &&
  (!filter.origin || filter.origin === originOf(one));

export function FilterBar({
  filter,
  chapters,
  gone,
  onFilter,
}: {
  filter: Filter;
  /** 有条目的各章，照稿件先后。 */
  chapters: readonly (readonly [string, string])[];
  /** 这种看法里查得到并掉、舍弃的。 */
  gone: boolean;
  onFilter: (filter: Filter) => void;
}) {
  const pick = <Key extends keyof Filter>(
    key: Key,
    label: string,
    options: readonly (readonly [string, string])[],
  ) => (
    <label>
      {label}{" "}
      <select
        value={filter[key]}
        onChange={(event) =>
          onFilter({
            ...filter,
            [key]: event.currentTarget.value as Filter[Key],
          })
        }
      >
        <option value="">都要</option>
        {options.map(([value, word]) => (
          <option key={value} value={value}>
            {word}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div class="ai7-row ai7-filter" role="group" aria-label="筛选">
      {pick("chapter", "章", chapters)}
      {pick("category", "类别", [
        ...Object.entries(CATEGORIES),
        ["none", "没有分类的"],
      ])}
      {pick("state", "状态", [
        ...Object.entries(MARK_STATES),
        ["none", "没有转成批注的"],
        ...(gone ? [["gone", "并掉、舍弃、不成立的"] as const] : []),
      ])}
      {pick("origin", "来源", Object.entries(SOURCES))}
      {filtering(filter) && (
        <button type="button" onClick={() => onFilter(ALL)}>
          不筛了
        </button>
      )}
    </div>
  );
}
