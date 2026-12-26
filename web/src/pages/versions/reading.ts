import { useEffect, useState } from "preact/hooks";
import type { Cursor } from "../../generated/Cursor";
import type { Page } from "../../generated/Page";
import type { ServiceError } from "../../generated/ServiceError";
import type { Reading } from "../../shell/cache";
import { toFailure } from "../../transport/host";

/** 读到底的一份清单。 */
export interface Whole<Item> {
  items: readonly Item[];
  /** 读不出来的有几条。 */
  unreadable: number;
}

/**
 * 头一页跟着缓存走，后面的接着读完，拼成一整份；头一页换了就从头来。读完以前是空的。
 * 只给版本、稿次、各章变了多少这样短的清单用。
 */
export function useWhole<Item>(
  first: Reading<Page<Item>>,
  read: (
    after: Cursor,
  ) => Promise<{ value: Page<Item>; version: unknown } | undefined>,
): { whole: Whole<Item> | undefined; error: ServiceError | undefined } {
  const { value, version, error } = first;
  const [rest, setRest] = useState<{
    of?: unknown;
    whole?: Whole<Item>;
    error?: ServiceError;
  }>({});
  useEffect(() => {
    if (!value?.next) return;
    let current = true;
    const items = [...value.items];
    let unreadable = value.unreadable.length;
    const readOn = async () => {
      for (let { next } = value; next && current;) {
        const page = await read(next);
        // 读到一半变了：头一页会跟着换，那时再从头来。
        if (page?.version !== version) return;
        items.push(...page!.value.items);
        unreadable += page!.value.unreadable.length;
        next = page!.value.next;
      }
      if (current) setRest({ of: value, whole: { items, unreadable } });
    };
    readOn().catch((caught) => {
      if (current) setRest({ of: value, error: toFailure(caught).error });
    });
    return () => {
      current = false;
    };
  }, [value]);
  if (!value) return { whole: undefined, error };
  if (!value.next) {
    const { items, unreadable } = value;
    return {
      whole: { items, unreadable: unreadable.length },
      error: undefined,
    };
  }
  return rest.of === value
    ? { whole: rest.whole, error: rest.error }
    : { whole: undefined, error: undefined };
}
