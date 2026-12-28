import type { TaskId } from "../generated/TaskId";
import type { TaskSummary } from "../generated/TaskSummary";
import { useApp } from "./context";
import { Store, useStore } from "./store";

/**
 * 各个任务推来的最新样子。
 *
 * 清单有哪几行、归哪一组，照“任务”分区的通知重读；这里只让手里的那一行跟上进度，不为它重读。
 */
export class Tasks {
  readonly latest = new Store<ReadonlyMap<TaskId, TaskSummary>>(new Map());

  told(task: TaskSummary): void {
    this.latest.set(new Map(this.latest.value).set(task.task, task));
  }

  /** 漏了通知，或者换了一个服务进程：推来过的说不准还对不对，都照读到的。 */
  forget(): void {
    this.latest.set(new Map());
  }
}

/** 读到的一行，换成推来的更新的那一份。 */
export function useLatest(read: TaskSummary): TaskSummary {
  const told = useStore(useApp().tasks.latest).get(read.task);
  // 一样新的用推来的：清单是听到变化以后才去读的。
  return told && told.changed_at >= read.changed_at ? told : read;
}
