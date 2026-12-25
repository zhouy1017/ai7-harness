import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import type { Cursor } from "../../generated/Cursor";
import type { Page } from "../../generated/Page";
import type { ReadBooks } from "../../generated/ReadBooks";
import type { ReadData } from "../../generated/ReadData";
import type { ReadOp } from "../../generated/ReadOp";
import { useRead } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";

type Paged = Extract<
  ReadOp,
  {
    name:
      | "library.books"
      | "library.people"
      | "library.credits"
      | "library.series"
      | "merge.books"
      | "merge.conflicts";
  }
>;

type ItemOf<Name extends Paged["name"]> =
  Extract<ReadData, { name: Name }>["value"] extends Page<infer Item>
    ? Item
    : never;

/**
 * 一页一页往下接。每一页自己读、自己跟着变；`render` 画一页里的东西。
 * `all` 是不等人点，把后面的页也接上（下拉框里用）。
 */
export function Pages<Name extends Paged["name"]>({
  op,
  render,
  all,
  empty,
}: {
  op: Extract<Paged, { name: Name }>;
  render: (items: ItemOf<Name>[]) => ComponentChildren;
  all?: boolean;
  /** 头一页就是空的时候放什么。 */
  empty?: ComponentChildren;
}) {
  const { value, error } = useRead(op as Paged);
  const [more, setMore] = useState(false);
  const page = value as Page<ItemOf<Name>> | undefined;
  const first = !(op.params as { after: Cursor | null }).after;
  const next = page?.next
    ? ({
        name: op.name,
        params: { ...op.params, after: page.next },
      } as typeof op)
    : undefined;
  return (
    <>
      {error && !all && <ReadFailed op={op} error={error} />}
      {page && render(page.items)}
      {page && !all && page.unreadable.length > 0 && (
        <p class="ai7-attention">
          有 {page.unreadable.length} 条记录读不出来，别的不受影响。
          可以从备份里恢复。
        </p>
      )}
      {first && page?.items.length === 0 && !page.unreadable.length && empty}
      {next && (all || more) && (
        <Pages
          key={page!.next}
          op={next}
          render={render}
          {...(all ? { all } : {})}
        />
      )}
      {next && !all && !more && (
        <button type="button" onClick={() => setMore(true)}>
          显示更多
        </button>
      )}
    </>
  );
}

export type Query = Omit<ReadBooks, "after">;

export const booksOp = (query: Query) =>
  ({
    name: "library.books",
    params: { ...query, after: null },
  }) satisfies ReadOp;
