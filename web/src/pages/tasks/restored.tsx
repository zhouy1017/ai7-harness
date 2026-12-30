// 接着做一个任务以前：从备份恢复回来的先问一句，别的照旧直接接着做（FR-TSK-003、ADR 0006 第 12 条）。
//
// 备份以后做过、付过钱的步骤，恢复回来的库里没有记，看着是没有做过，结果不明的也可能一次都没有。所以只认
// 任务是不是恢复回来的，不看有没有结果不明的。任务页、审阅页、审阅的框、覆盖页，凡是“接着做”都走这里。

import type { ComponentChildren } from "preact";
import { useRef, useState } from "preact/hooks";
import type { BookId } from "../../generated/BookId";
import type { TaskChange } from "../../generated/TaskChange";
import type { TaskId } from "../../generated/TaskId";
import type { TaskSummary } from "../../generated/TaskSummary";
import { gapWords, stateWords } from "../../features/why/words";
import { useApp } from "../../shell/context";
import { useLatest } from "../../shell/tasks";
import { about, useLookedAgain, useOnline, useRenewed } from "./dialogs";
import { Modal } from "./modal";
import { detailOf, useLibrary, useNow } from "./now";
import { isRestored } from "./sawRestored";
import { movedSince } from "./starts";
import { libraryOf } from "./swaps";
import "./tasks.css";

/** 编辑点的是哪一种接着做。“现在就继续”的，还有是哪一次计划。 */
export type GoOn = Extract<TaskChange, { kind: "continue" | "continue_now" }>;

/** 交出去。没有交成的返回假，框留着。 */
type Go = (change: GoOn) => unknown;

/** 要接着做的那一个。手里没有它的样子的，先读。 */
interface Wanted {
  book: BookId;
  task: TaskId;
  read?: TaskSummary;
  how: GoOn;
}

/** 任务现在还能不能照编辑点的那样接着做。换了一次计划的不是同一件事。 */
const allows = (task: TaskSummary, how: GoOn): boolean =>
  task.actions.includes(how.kind) &&
  (how.kind === "continue" || task.plan?.plan === how.plan);

/** 不能照点的那样接着做了。还有别的接着做的，由编辑重新选。 */
const cannot = (task: TaskSummary): string =>
  task.actions.some((one) => one === "continue" || one === "continue_now")
    ? `它现在是“${stateWords(task)}”，和刚才点的不一样了，没有继续。照现在的样子再选。`
    : `它现在是“${stateWords(task)}”，不用再继续了。`;

/**
 * 点了“接着做”叫 `ask`，不用问的当场叫 `go`；要问的，编辑认了才叫，说不继续就什么也不交。`go` 拿到的就是
 * 要交的，认过的带着记号。`box` 是问的那个框，摆在页面上。
 */
export function useAskRestored(): {
  ask: (wanted: Wanted, go: Go) => void;
  box: ComponentChildren;
} {
  const app = useApp();
  const [asking, setAsking] = useState<{
    task: TaskSummary;
    how: GoOn;
    go: Go;
  }>();
  const looking = useRef(false);
  const decide = (task: TaskSummary, how: GoOn, go: Go) =>
    isRestored(task) ? setAsking({ task, how, go }) : void go(how);

  const look = async ({ book, task, how }: Wanted, go: Go) => {
    if (looking.current) return;
    looking.current = true;
    const library = libraryOf(app);
    try {
      const params = { book, task };
      const read = await app.client.read({ name: "tasks.one", params });
      const moved = movedSince(app, library);
      if (moved) {
        return void app.tell(
          `${moved}，没有继续。看看任务现在的样子，要继续就再点一次。`,
        );
      }
      const now = read!.value.summary;
      if (allows(now, how)) return decide(now, how, go);
      app.tell(`${about(now)}：${cannot(now)}`);
      // 页上摆的还是原来的样子。
      app.cache.changed("tasks");
    } catch (caught) {
      app.fail(caught);
    } finally {
      looking.current = false;
    }
  };

  return {
    ask(wanted, go) {
      // 换过书库的，手里这一行可能还是原来那个书库的：是不是恢复回来的、还能不能继续，都看不出来。
      const sure = libraryOf(app) === 0 && !movedSince(app, 0);
      const { read, how } = wanted;
      if (read && (sure || isRestored(read))) decide(read, how, go);
      else void look(wanted, go);
    },
    box: asking && (
      <ContinueDialog
        task={asking.task}
        how={asking.how}
        onClose={() => setAsking(undefined)}
        onSure={(change) => {
          if (asking.go(change) !== false) setAsking(undefined);
        }}
      />
    ),
  };
}

function ContinueDialog({
  task,
  how,
  onClose,
  onSure,
}: {
  task: TaskSummary;
  how: GoOn;
  onClose: () => void;
  onSure: (change: GoOn) => void;
}) {
  const online = useOnline();
  const { library } = useLibrary();
  const op = detailOf(task);
  const detail = useNow(op);
  const read = detail.value?.summary ?? task;
  const latest = useLatest(read);
  // 推来的可能是原来那个书库的，换过以后只照读到的。
  const now = library > 0 ? read : latest;
  const { sure, says } = useRenewed([[op, detail]]);
  const { state, changed_at, steps, plan, actions } = now;
  const { same, ready, asks } = useLookedAgain(sure, "没有继续", "还是要继续", {
    version: JSON.stringify([state, changed_at, steps, plan, actions]),
  });
  const gone = !allows(now, how);
  return (
    <Modal title="继续这个任务？" onClose={onClose}>
      <p>{about(now)}</p>
      {steps.total !== null && (
        <p>
          做了 {steps.done}/{steps.total} 步。
        </p>
      )}
      {gone ? (
        <p>{cannot(now)}</p>
      ) : (
        <p>
          这是从备份恢复的任务。备份以后已经做过的步骤可能会重新发送，再算一次钱。还要继续吗？
        </p>
      )}
      {says}
      {asks}
      <div class="ai7-ask-acts">
        <button type="button" data-first onClick={onClose}>
          先不继续
        </button>
        <button
          type="button"
          class="primary"
          disabled={!online || !ready || gone}
          onClick={() =>
            same() &&
            onSure(
              how.kind === "continue" ? { ...how, saw_restored: true } : how,
            )
          }
        >
          看过了，继续
        </button>
      </div>
    </Modal>
  );
}

/** 接着做会怎样，摆在按钮旁边的一句。 */
export const continueWords = (task: TaskSummary): string =>
  isRestored(task)
    ? `接着做停下的那一次。${gapWords({ kind: "restored" }).what}${gapWords({ kind: "restored" }).action}`
    : "接着做停下的那一次，做完的不重做。";
