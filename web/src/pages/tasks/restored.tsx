// 接着做一个任务以前：从备份恢复回来的先问一句，别的照旧直接接着做（FR-TSK-003、ADR 0006 第 12 条）。
//
// 备份以后做过、付过钱的步骤，恢复回来的库里没有记，看着是没有做过，结果不明的也可能一次都没有。所以只认
// 任务是不是恢复回来的，不看有没有结果不明的。任务页、审阅页、审阅的框、覆盖页，凡是“接着做”都走这里。

import type { ComponentChildren } from "preact";
import { useRef, useState } from "preact/hooks";
import type { BookId } from "../../generated/BookId";
import type { TaskId } from "../../generated/TaskId";
import type { TaskSummary } from "../../generated/TaskSummary";
import { gapWords, stateWords } from "../../features/why/words";
import { useApp, useRead } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { useLatest } from "../../shell/tasks";
import { about, detailOf, useLookedAgain, useOnline } from "./dialogs";
import { Modal } from "./modal";
import { movedSince } from "./starts";
import { libraryOf } from "./swaps";
import "./tasks.css";

export const isRestored = ({ why }: TaskSummary): boolean =>
  why?.kind === "restored";

/** 交出去。没有交成的返回假，框留着。 */
type Go = () => unknown;

/** 要接着做的那一个。手里没有它的样子的，先读。 */
interface Wanted {
  book: BookId;
  task: TaskId;
  read?: TaskSummary;
}

/**
 * 点了“接着做”叫 `ask`，不用问的当场叫 `go`；要问的，编辑认了才叫，说不继续就什么也不交。`box` 是问的那个
 * 框，摆在页面上。
 */
export function useAskRestored(): {
  ask: (wanted: Wanted, go: Go) => void;
  box: ComponentChildren;
} {
  const app = useApp();
  const [asking, setAsking] = useState<{ task: TaskSummary; go: Go }>();
  const looking = useRef(false);
  const decide = (task: TaskSummary, go: Go) =>
    isRestored(task) ? setAsking({ task, go }) : void go();

  const look = async ({ book, task }: Wanted, go: Go) => {
    if (looking.current) return;
    looking.current = true;
    const library = libraryOf(app);
    try {
      const params = { book, task };
      const read = await app.client.read({ name: "tasks.one", params });
      const moved = movedSince(app, library);
      if (!moved) return decide(read!.value.summary, go);
      app.tell(`${moved}，没有继续。看看任务现在的样子，要继续就再点一次。`);
    } catch (caught) {
      app.fail(caught);
    } finally {
      looking.current = false;
    }
  };

  return {
    ask(wanted, go) {
      // 换过书库的，手里这一行可能还是原来那个书库的，看不出是不是恢复回来的。
      const sure = libraryOf(app) === 0 && !movedSince(app, 0);
      if (wanted.read && (sure || isRestored(wanted.read))) {
        decide(wanted.read, go);
      } else void look(wanted, go);
    },
    box: asking && (
      <ContinueDialog
        task={asking.task}
        onClose={() => setAsking(undefined)}
        onSure={() => {
          if (asking.go() !== false) setAsking(undefined);
        }}
      />
    ),
  };
}

function ContinueDialog({
  task,
  onClose,
  onSure,
}: {
  task: TaskSummary;
  onClose: () => void;
  onSure: () => void;
}) {
  const online = useOnline();
  const op = detailOf(task);
  const detail = useRead(op);
  const now = useLatest(detail.value?.summary ?? task);
  const { same, ready, asks } = useLookedAgain(
    [detail],
    "没有继续",
    "还是要继续",
    { version: `${now.state} ${now.changed_at}` },
  );
  const gone = !now.actions.some(
    (one) => one === "continue" || one === "continue_now",
  );
  return (
    <Modal title="继续这个任务？" onClose={onClose}>
      <p>{about(now)}</p>
      {gone ? (
        <p>它现在是“{stateWords(now)}”，不用再继续了。</p>
      ) : (
        <p>
          这是从备份恢复的任务。备份以后已经做过的步骤可能会重新发送，再算一次钱。还要继续吗？
        </p>
      )}
      {detail.error && <ReadFailed op={op} error={detail.error} />}
      {asks}
      <div class="ai7-ask-acts">
        <button type="button" data-first onClick={onClose}>
          先不继续
        </button>
        <button
          type="button"
          class="primary"
          disabled={!online || !ready || gone}
          onClick={() => same() && onSure()}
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
