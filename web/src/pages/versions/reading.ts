import { useEffect, useRef, useState } from "preact/hooks";
import type { Cursor } from "../../generated/Cursor";
import type { Page } from "../../generated/Page";
import type { ServiceError } from "../../generated/ServiceError";
import type { Reading } from "../../shell/cache";
import { useApp } from "../../shell/context";
import { toFailure } from "../../transport/host";

/** 读到底的一份清单。 */
export interface Whole<Item> {
  items: readonly Item[];
  /** 读不出来的有几条。 */
  unreadable: number;
}

/** 后面的几页读到哪里了。`of` 是哪一份头一页的后面。 */
interface Progress<Item> {
  of: Page<Item>;
  items: Item[];
  unreadable: number;
  next: Cursor | null;
}

/**
 * 头一页跟着缓存走，后面的接着读完，拼成一整份；头一页换了就从头来。头一回读完以前是空的。
 * 只给版本、稿次、各章变了多少这样短的清单用。
 *
 * `key` 是哪一份清单，给了的，重读时先摆着上一次读到的，不变空。`error` 是这一回没读成的原因，
 * 手里摆着旧的也说；`again` 交给 `ReadFailed`：后面的哪一页没读成，就从那一页接着读。
 */
export function useWhole<Item>(
  first: Reading<Page<Item>>,
  read: (
    after: Cursor,
  ) => Promise<{ value: Page<Item>; version: unknown } | undefined>,
  key?: string,
): {
  whole: Whole<Item> | undefined;
  error: ServiceError | undefined;
  again: (() => void) | undefined;
} {
  const { cache } = useApp();
  const { value, version, error } = first;
  const [rest, setRest] = useState<{
    of?: unknown;
    whole?: Whole<Item>;
    error?: ServiceError;
  }>({});
  const [turn, setTurn] = useState(0);
  const progress = useRef<Progress<Item>>(undefined);
  const last = useRef<{ key: string; whole: Whole<Item> }>(undefined);
  useEffect(() => {
    if (!value?.next) return;
    let current = true;
    if (progress.current?.of !== value) {
      progress.current = {
        of: value,
        items: [...value.items],
        unreadable: value.unreadable.length,
        next: value.next,
      };
    }
    const so = progress.current;
    const readOn = async () => {
      while (so.next) {
        const page = await read(so.next);
        if (!current) return;
        // 读到一半变了。通知不一定到，自己去核对头一页，它换了就从头来。
        if (page?.version !== version) return cache.missed();
        so.items.push(...page!.value.items);
        so.unreadable += page!.value.unreadable.length;
        so.next = page!.value.next;
      }
      const { items, unreadable } = so;
      setRest({ of: value, whole: { items, unreadable } });
    };
    readOn().catch((caught) => {
      if (current) setRest({ of: value, error: toFailure(caught).error });
    });
    return () => {
      current = false;
    };
  }, [value, turn]);

  const later = value?.next && rest.of === value ? rest : {};
  let whole = later.whole;
  if (value && !value.next) {
    const { items, unreadable } = value;
    whole = { items, unreadable: unreadable.length };
  }
  if (key !== undefined) {
    if (whole) last.current = { key, whole };
    else if (last.current?.key === key) whole = last.current.whole;
  }
  const readOn = (): void => {
    setRest({});
    setTurn((now) => now + 1);
  };
  return {
    whole,
    error: error ?? later.error,
    // 头一页没读成的，照平常那样重读。
    again: !error && later.error ? readOn : undefined,
  };
}
