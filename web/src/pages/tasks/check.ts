// 叫任务做一件事、没有等到回话的，“查一下结果”怎么看：只读那个任务现在的样子，不再交一次（第 245 条）。

import { TASK_STATES } from "../../features/why/words";
import type { BookId } from "../../generated/BookId";
import type { TaskChange } from "../../generated/TaskChange";
import type { TaskId } from "../../generated/TaskId";
import type { TaskSummary } from "../../generated/TaskSummary";
import type { App } from "../../shell/app";
import { toFailure } from "../../transport/host";

/** 任务现在的样子，直接问服务。没有这个任务的是空的，别的没读成照样抛出来。 */
export async function taskNow(
  app: App,
  book: BookId,
  task: TaskId,
): Promise<TaskSummary | undefined> {
  try {
    const params = { book, task };
    const read = await app.client.read({ name: "tasks.one", params });
    return read!.value.summary;
  } catch (caught) {
    if (toFailure(caught).error.code !== "NOT_FOUND") throw caught;
    return undefined;
  }
}

/**
 * 看任务现在的样子，那一步办成了没有。办成了返回真；不是办成以后的样子，照实说现在是什么样：服务断过，
 * 接着做起来的也可能又停下了，不能说成没有办。
 */
export function howItWent(
  { kind }: TaskChange,
  now: TaskSummary | undefined,
): true | string {
  if (!now) return "这个任务已经不在了。";
  const { state, plan } = now;
  const going = state === "running" || state === "waiting";
  switch (kind) {
    case "cancel":
      if (state === "cancelled") return true;
      return going
        ? "没有取消，它还在做。要取消就再点一次。"
        : `没有取消，它现在是“${TASK_STATES[state]}”。`;
    case "cancel_plan":
      return (
        plan?.state === "cancelled" ||
        (going
          ? "它已经接着做起来了。"
          : "自动继续没有取消。要取消就再点一次。")
      );
    case "restore_plan":
      return (
        going ||
        plan?.state === "scheduled" ||
        plan?.state === "triggering" ||
        "自动继续没有排上。要排就再点一次。"
      );
    default:
      return (
        going ||
        `它现在没有在做，是“${TASK_STATES[state]}”。看一下为什么停着，要接着做就再点一次。`
      );
  }
}
