import { useEffect, useState } from "preact/hooks";
import type { ServiceError } from "../../generated/ServiceError";
import type { TaskGroup } from "../../generated/TaskGroup";
import type { TaskSummary } from "../../generated/TaskSummary";
import { useApp, useRead, useShown } from "../../shell/context";
import { toFailure } from "../../transport/host";

export interface Listing {
  items: readonly TaskSummary[];
  /** 读不出来的有几条。 */
  unreadable: number;
  more: boolean;
}

export const pageOf = (group: TaskGroup) =>
  ({
    name: "tasks.page",
    params: { book: null, group, after: null },
  }) as const;

/**
 * 一组任务，读到要看的那么多页为止。头一页跟着缓存走，后面的接着读；
 * 新的读齐以前，手里的照旧摆着。
 */
export function usePaged(group: TaskGroup): {
  list: Listing | undefined;
  error: ServiceError | undefined;
  /** 后面哪一页没读成的，从那里再读；头一页没读成的是空的，照平常那样重读。 */
  again: (() => void) | undefined;
  loadMore: () => void;
} {
  const { client } = useApp();
  const shown = useShown();
  const op = pageOf(group);
  const { value, error } = useRead(op);
  const [pages, setPages] = useState(1);
  const [tries, setTries] = useState(0);
  const [read, setRead] = useState<{ list?: Listing; error?: ServiceError }>(
    {},
  );
  useEffect(() => {
    if (!value || !shown) return;
    let current = true;
    const readOn = async () => {
      const items = [...value.items];
      let unreadable = value.unreadable.length;
      let { next } = value;
      for (let page = 1; page < pages && next && current; page++) {
        const after = next;
        const more = await client.read({
          name: op.name,
          params: { ...op.params, after },
        });
        items.push(...more!.value.items);
        unreadable += more!.value.unreadable.length;
        next = more!.value.next;
      }
      // 读的途中挪了页的，同一条会出现两次。
      const once = new Map(items.map((one) => [one.task, one]));
      const list = { items: [...once.values()], unreadable, more: !!next };
      if (current) setRead({ list });
    };
    readOn().catch((caught) => {
      if (current) {
        setRead((last) => ({ ...last, error: toFailure(caught).error }));
      }
    });
    return () => {
      current = false;
    };
  }, [value, pages, shown, tries]);
  return {
    list: read.list,
    error: error ?? read.error,
    again: !error && read.error ? () => setTries((now) => now + 1) : undefined,
    loadMore: () => setPages((now) => now + 1),
  };
}
