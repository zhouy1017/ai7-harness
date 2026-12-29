// 一个写作任务走到了哪里：在做、停下，写成了给一张卡，写着存成哪一篇第几版。

import type { BookId } from "../../generated/BookId";
import type { DocumentId } from "../../generated/DocumentId";
import type { TaskDetail } from "../../generated/TaskDetail";
import type { TaskId } from "../../generated/TaskId";
import type { TaskState } from "../../generated/TaskState";
import { gapWords, TASK_ACTIONS, TASK_STATES } from "../../features/why/words";
import { useApp, useRead } from "../../shell/context";
import { errorText } from "../../shell/errorText";
import { useLatest } from "../../shell/tasks";

const STOPPED: readonly TaskState[] = [
  "interrupted",
  "failed",
  "done_with_gaps",
];

export function TaskCard(props: {
  book: BookId;
  task: TaskId;
  titles: ReadonlyMap<DocumentId, string>;
  onStop: (task: TaskId) => void;
  onOpen: (document: DocumentId, version: number) => void;
}) {
  const { book, task } = props;
  const op = { name: "tasks.one", params: { book, task } } as const;
  const { cache } = useApp();
  const { value, error } = useRead(op);
  if (!value) {
    return (
      <div class="ai7-doc-card">
        {error ? (
          <>
            {/* 读失败的影响和怎么办说的是这次读，摆在任务旁边会当成任务没有做，再叫一遍。 */}
            <p>这个任务现在怎么样，没有读出来。{errorText(error).what}</p>
            <button type="button" onClick={() => cache.check(op)}>
              再看一次
            </button>
          </>
        ) : (
          "正在开始…"
        )}
      </div>
    );
  }
  return <Card detail={value} {...props} />;
}

function Card({
  detail,
  titles,
  onStop,
  onOpen,
}: {
  detail: TaskDetail;
  titles: ReadonlyMap<DocumentId, string>;
  onStop: (task: TaskId) => void;
  onOpen: (document: DocumentId, version: number) => void;
}) {
  const app = useApp();
  const task = useLatest(detail.summary);
  const why = task.why && gapWords(task.why);
  return (
    <div class="ai7-doc-card">
      <p>
        <strong>{task.title}</strong> · {TASK_STATES[task.state]}
      </p>
      {why && (
        <p>
          {why.what}
          {why.action}
        </p>
      )}
      {task.actions.includes("cancel") &&
        (task.state === "running" || task.state === "waiting") && (
          <button type="button" onClick={() => onStop(task.task)}>
            {TASK_ACTIONS.cancel}
          </button>
        )}
      {/* 停下了怎么接着做、要不要重发，都在任务那里办。 */}
      {(why || STOPPED.includes(task.state)) && (
        <button
          type="button"
          onClick={() => app.go({ page: "tasks", task: task.task })}
        >
          看那个任务
        </button>
      )}
      {task.state === "cancelled" && <p>没有存成版本，原来的各版都没动。</p>}
      {detail.products.map(
        (one) =>
          one.kind === "document" && (
            <p key={`${one.document} ${one.version}`}>
              已存至文档 · {titles.get(one.document) ?? "这一篇"} · 第{" "}
              {one.version} 版{" "}
              <button
                type="button"
                onClick={() => onOpen(one.document, one.version)}
              >
                打开第 {one.version} 版
              </button>
            </p>
          ),
      )}
    </div>
  );
}
