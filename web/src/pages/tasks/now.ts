// 要花钱、要改任务的框照着定的那几份：换过书库以后，只认换过以后才问、问回来的。
//
// 换库以前手里留着的、换库以前就问了晚到的、换库以后没读成时还摆着的，都可能是原来那个书库的：照它点下去，
// 做的就不是编辑看见的那件事。对象换没换、版本号变没变都说明不了是哪个书库的，所以换过以后不经过缓存，自己
// 问一次，照问的时候是第几个书库算。没有换过的照旧用缓存里的，不多问。

import { useRef, useState } from "preact/hooks";
import type { Cursor } from "../../generated/Cursor";
import type { DataVersion } from "../../generated/DataVersion";
import type { PreviewTask } from "../../generated/PreviewTask";
import type { ReadOp } from "../../generated/ReadOp";
import type { ServiceEpoch } from "../../generated/ServiceEpoch";
import type { ServiceError } from "../../generated/ServiceError";
import type { TaskPreview } from "../../generated/TaskPreview";
import type { TaskSummary } from "../../generated/TaskSummary";
import type { App } from "../../shell/app";
import { areasOf } from "../../shell/cache";
import { useApp, useRead } from "../../shell/context";
import { useStore } from "../../shell/store";
import { useLatest } from "../../shell/tasks";
import type { ReadResult } from "../../transport/client";
import { type Got, useFresh, useListFrom } from "../review/reads";
import { metWith } from "./check";
import { useStarts } from "./starts";
import { libraryOf, swapping } from "./swaps";

/** 现在是第几个书库，是不是正在换、还没说准。变了跟着重画。 */
export function useLibrary(): { library: number; unsettled: boolean } {
  const app = useApp();
  useStarts();
  useStore(app.link);
  useStore(app.operations.all);
  useStore(app.operations.judged);
  useStore(app.reopening);
  return { library: libraryOf(app), unsettled: swapping(app) };
}

/** 框里照着定的一份。 */
export interface Now<Value> {
  /** 摆给编辑看的。`sure` 是假的时候，是上一次读到的，也可能没有。 */
  value: Value | undefined;
  version: DataVersion | undefined;
  /** 能照着定：没有换过书库，或者是换过以后才问回来的。 */
  sure: boolean;
  /** 这一次没读成。 */
  error: ServiceError | undefined;
  /** 再试一次。 */
  again: () => void;
}

/** 接着的是哪一个服务进程。断开着的时候还是原来那个：等接上了再问。 */
export function useEpoch(): ServiceEpoch | undefined {
  const link = useStore(useApp().link);
  const last = useRef<ServiceEpoch>(undefined);
  if (link.state === "ready") last.current = link.epoch;
  return last.current;
}

/** 读一份。`op` 空着就不读。`always` 是没有换过书库的也自己问，不拿缓存里的当真。 */
export function useNow<Name extends ReadOp["name"]>(
  op: Extract<ReadOp, { name: Name }> | undefined,
  always = false,
): Now<ReadResult<Name>> {
  const { cache } = useApp();
  const { library, unsettled } = useLibrary();
  const epoch = useEpoch();
  const [tries, setTries] = useState(0);
  const swapped = always || library > 0;
  // 换过以后，缓存里的只用来听那几个分区又变了没有。每次现算的没有通知，不用听。
  const cached = useRead<Name>(
    op && (!swapped || areasOf(op)) ? op : undefined,
  );
  const waiting = library > 0 && unsettled;
  const fresh = useFresh<Name>(swapped && !waiting ? op : undefined, [
    library,
    epoch,
    tries,
    swapped && cached.version,
  ]);
  const key = JSON.stringify(op);
  const last = useRef<{ key: string; value: ReadResult<Name> }>(undefined);
  const now: Now<ReadResult<Name>> = !swapped
    ? {
        value: cached.value,
        version: cached.version,
        sure: cached.value !== undefined,
        error: cached.error,
        again: () => cache.check(op!),
      }
    : {
        value: fresh.state === "sure" ? fresh.value : undefined,
        version: fresh.state === "sure" ? fresh.version : undefined,
        sure: fresh.state === "sure",
        error: fresh.state === "failed" ? fresh.error : undefined,
        // 读成了的也真去再问一次：分页的往后读到一半，发现头一页旧了，靠它重来。
        again: () => setTries((now) => now + 1),
      };
  if (now.value !== undefined) last.current = { key, value: now.value };
  const held =
    last.current && last.current.key === key ? last.current.value : undefined;
  return { ...now, value: held } as Now<ReadResult<Name>>;
}

/**
 * 要做多少、用什么、有没有要编辑先认的。开始以前照它定，所以每开一次框都现问，问回来才算准：缓存里留着的是
 * 上回看的，服务可能刚照现在的拒绝过。
 */
export const usePreview = (op: Extract<ReadOp, { name: "tasks.preview" }>) =>
  useNow<"tasks.preview">(op, true);

/**
 * 读到的这一份是什么样，给 `useLook` 比：范围、线路、恢复回来的有几处、结果不明的是哪几次，和照它定下的
 * `used`，比如改用的那一条，五样都比。还没读到的是空的。
 */
export const lookOf = (
  preview: TaskPreview | undefined,
  ...used: unknown[]
): string | undefined =>
  preview &&
  JSON.stringify([
    preview.review,
    preview.routes,
    preview.restored ?? 0,
    preview.unknown.map(({ attempt }) => attempt).sort(),
    used,
  ]);

/**
 * 交以前又问了一次，不能照着交的缘由：编辑认过的那一份变了，只是用的线路变了，临时改用的那一条没有了，
 * 没有问成（`unread` 是碰到了什么）。
 */
export type Moved = "changed" | "routes" | "gone" | { unread: string };

/**
 * 点了开始、还要等一会儿才交的，等好了、要交了，再问一次 `params` 的预览，和点下去那一刻编辑看着的 `seen` 比。
 * 有要认的（`agreed`），那几样有一样不同，认过的就不算了。没有的，编辑看过的是用哪几条线路，只比它，别的由
 * 服务说。`used` 是实际用的线路，没有给的就是照设置的那几档，答空的是没有了。还能照着交的返回空。
 */
export async function askAgain(
  app: App,
  params: PreviewTask,
  {
    seen,
    agreed,
    used = ({ routes }) => routes,
  }: {
    seen: TaskPreview;
    agreed: boolean;
    used?: (preview: TaskPreview) => unknown;
  },
): Promise<Moved | undefined> {
  let now: TaskPreview;
  try {
    now = (await app.client.read({ name: "tasks.preview", params }))!.value;
  } catch (caught) {
    return { unread: metWith(caught) };
  }
  if (used(now) === undefined) return "gone";
  const look = (preview: TaskPreview) =>
    agreed ? lookOf(preview, used(preview)) : JSON.stringify(used(preview));
  if (look(now) === look(seen)) return undefined;
  return agreed ? "changed" : "routes";
}

type PagedOp = Extract<ReadOp, { params: { after: Cursor | null } }>;

/**
 * 分页的清单，读到底，见 `useList`。照它定重发哪几次，所以和 `usePreview` 一样现问：换过书库、服务重新接上过，
 * 头一页和后面的都重新问回来，才算读全。
 */
export function useNowList<Name extends PagedOp["name"]>(
  op: Extract<ReadOp, { name: Name }>,
): ReturnType<typeof useListFrom<Name>> {
  const { sure, value, version, error, again } = useNow<Name>(op, true);
  const first = {
    ...(sure && { value, version }),
    ...(error && { error }),
  } as Parameters<typeof useListFrom<Name>>[1];
  return useListFrom<Name>(op, first, again);
}

/** 给审阅页的说法用：说不准的那一份照旧摆着。 */
export function gotOf<Value>(now: Now<Value>): Got<Value> {
  const { value, version, sure, error, again } = now;
  if (value === undefined) {
    return error ? { state: "failed", error, again } : { state: "reading" };
  }
  if (sure && !error) return { state: "sure", value, version: version! };
  return {
    state: "unsure",
    held: value,
    doubts: [error ? { why: "stale", error, again } : { why: "changed" }],
  };
}

/**
 * 手里的这个任务现在怎样。没有换过书库的就是手里这一份，跟着推来的走；换过的重新读，读到以前 `sure` 是假。
 */
export function useTaskNow(task: TaskSummary): Now<TaskSummary> {
  const { library } = useLibrary();
  const latest = useLatest(task);
  const now = useNow(library > 0 ? detailOf(task) : undefined);
  return library > 0
    ? { ...now, value: now.value?.summary ?? task }
    : { ...now, value: latest, sure: true };
}

export const detailOf = ({ book, task }: TaskSummary) =>
  ({ name: "tasks.one", params: { book, task } }) as const;
