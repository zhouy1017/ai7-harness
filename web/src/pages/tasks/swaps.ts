// 恢复、合并备份会把整个书库换掉。换之前交出去的事、换之前看到的东西，换了以后不能照旧算数。

import type { App } from "../../shell/app";

/** 换库的两件事，见 `shell/operations.ts`。 */
const SWAPS: readonly string[] = ["backup.restore", "merge.apply"];

/** `count` 是可能换过几次，`sure` 是确定换过几次。 */
const swaps = new WeakMap<App, { count: number; sure: number }>();

/**
 * 现在是第几个书库。交出去以前记下，查的时候再比：中间恢复或者合并过，那时的事新库里没有记，
 * “找不到”就不等于没有做。只是可能换过的也算换过：拿它判查到的算不算数，宁可不算。
 */
export const libraryOf = (app: App): number => watched(app).count;

/**
 * 确定换过几次书库：恢复、合并真的办成了才算。没办成以后碰巧断线、换没换说不准的不算。拿它判还要不要拦着，
 * 宁可多拦。
 */
export const replacedOf = (app: App): number => watched(app).sure;

function watched(app: App): { count: number; sure: number } {
  let mine = swaps.get(app);
  if (!mine) {
    const { reopening, operations } = app;
    const now = (mine = { count: 0, sure: 0 });
    swaps.set(app, now);
    const ended = () =>
      operations.all.value
        .filter(
          ({ operation: { kind, status } }) =>
            SWAPS.includes(kind.name) &&
            status.state === "ended" &&
            status.end.result === "succeeded",
        )
        .map(({ operation }) => operation.id);
    const known = new Set(ended());
    operations.all.subscribe(() => {
      for (const id of ended()) {
        if (known.has(id)) continue;
        known.add(id);
        now.count += 1;
        now.sure += 1;
      }
    });
    reopening.subscribe(() => {
      if (reopening.value) now.count += 1;
    });
  }
  return mine;
}

/** 正在换库，或者刚换完、服务还没说准数据怎么样。这时读到的不算数。 */
export function swapping({ reopening, operations, link }: App): boolean {
  return (
    reopening.value ||
    link.value.state !== "ready" ||
    !operations.judged.value ||
    operations.all.value.some(
      ({ operation: { kind, status } }) =>
        SWAPS.includes(kind.name) && status.state !== "ended",
    )
  );
}
