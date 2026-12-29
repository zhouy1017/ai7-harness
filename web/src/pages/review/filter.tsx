// 批注总览的筛选：章、类别、处置到哪一步、谁找到的。在手里这一份上挑，不再去读。

import type { Finding } from "../../generated/Finding";
import type { FindingCategory } from "../../generated/FindingCategory";
import type { FindingOrigin } from "../../generated/FindingOrigin";
import type { MarkState } from "../../generated/MarkState";
import { CATEGORIES, MARK_STATES, ORIGINS } from "./words";

/** 空的是都要。 */
export interface Filter {
  chapter: string;
  category: FindingCategory | "";
  /** `none` 是没有转成批注的。 */
  state: MarkState | "none" | "";
  origin: FindingOrigin | "";
}

export const ALL: Filter = { chapter: "", category: "", state: "", origin: "" };

export const filtering = (filter: Filter) =>
  Object.values(filter).some(Boolean);

/** 没有章号的分两种：第一章以前的，和没能定位的。 */
export const chapterOf = ({ chapter, seen }: Finding): string =>
  chapter ?? (seen ? "front" : "lost");

export const passes = (filter: Filter, one: Finding): boolean =>
  (!filter.chapter || filter.chapter === chapterOf(one)) &&
  (!filter.category || filter.category === one.category) &&
  (!filter.state || filter.state === (one.mark_state ?? "none")) &&
  (!filter.origin ||
    filter.origin === (one.model === null ? "rules" : "model"));

export function FilterBar({
  filter,
  chapters,
  onFilter,
}: {
  filter: Filter;
  /** 有条目的各章，照稿件先后。 */
  chapters: readonly (readonly [string, string])[];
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
      {pick("chapter", "篇章", chapters)}
      {pick("category", "类别", Object.entries(CATEGORIES))}
      {pick("state", "状态", [
        ...Object.entries(MARK_STATES),
        ["none", "没有转成批注的"],
      ])}
      {pick("origin", "来源", Object.entries(ORIGINS))}
      {filtering(filter) && (
        <button type="button" onClick={() => onFilter(ALL)}>
          不筛了
        </button>
      )}
    </div>
  );
}
