// 页头：审到哪里了，任务能做什么，按什么标准审。

import { useState } from "preact/hooks";
import type { ChapterId } from "../../generated/ChapterId";
import type { Level } from "../../generated/Level";
import type { OrderStatus } from "../../generated/OrderStatus";
import type { ReviewStandard } from "../../generated/ReviewStandard";
import type { TaskAction } from "../../generated/TaskAction";
import type { TaskSummary } from "../../generated/TaskSummary";
import { useApp, useRead } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { useStore } from "../../shell/store";
import { useLatest } from "../../shell/tasks";
import {
  gapWords,
  stoppedWords,
  TASK_ACTIONS,
  TASK_STATES,
} from "../../features/why/words";
import type { Session } from "../manuscript/session";
import { timeOf } from "../versions/state";
import type { Act } from "./act";
import {
  CHAPTER_STATES,
  type Chapters,
  chapterState,
  progressOf,
  progressWords,
  type Reviews,
  titlesOf,
  useAll,
} from "./data";
import { ListFailed, ReviewsFailed, Unread } from "./unread";
import type { Preset } from "./start";
import { LEVELS } from "./words";

interface Props {
  session: Session;
  task: TaskSummary | undefined;
  reviews: Reviews;
  chapters: Chapters;
  act: Act;
  open: (preset: Preset) => void;
  see: () => void;
}

export function Head(props: Props) {
  const { task, reviews, chapters, open } = props;
  const { all, done } = progressOf(chapters?.items ?? []);
  return (
    <section class="ai7-panel" aria-label="审阅进度">
      <ReviewsFailed {...reviews} />
      {task ? (
        <Running {...props} task={task} />
      ) : (
        <>
          <div class="ai7-row">
            <h2>
              {reviews.whole
                ? `还没有审过${chapters?.whole ? ` · 共 ${all.length} 章` : ""}`
                : reviews.failed.length > 0
                  ? "审到哪里了还没读全"
                  : "正在看审到哪里了…"}
            </h2>
            <button
              type="button"
              class="primary"
              onClick={() => open({ range: "book" })}
            >
              开始审阅
            </button>
          </div>
          {done > 0 && <p>已审 {done} 章。</p>}
          <Unread chapters={chapters} />
          <Segments chapters={chapters} />
        </>
      )}
    </section>
  );
}

function Segments({
  chapters,
  now,
  stopped,
}: {
  chapters: Chapters;
  now?: ChapterId | null | undefined;
  stopped?: ChapterId | null | undefined;
}) {
  const { all } = progressOf(chapters?.items ?? []);
  if (all.length === 0) return null;
  const few = all.length <= 16;
  return (
    <ol class="ai7-segments" aria-label="各章进度">
      {all.map((chapter, nth) => {
        const state = chapterState(chapter);
        const word =
          chapter.chapter === now
            ? "在审"
            : chapter.chapter === stopped
              ? "停在这里"
              : CHAPTER_STATES[state];
        const name = `${nth + 1}　${chapter.title ?? "（无标题）"} · ${word}`;
        return (
          <li
            key={chapter.chapter}
            title={name}
            aria-label={name}
            data-state={
              chapter.chapter === now
                ? "now"
                : chapter.chapter === stopped
                  ? "stopped"
                  : state
            }
          >
            {few && nth + 1}
          </li>
        );
      })}
    </ol>
  );
}

/** 第一张没做完的工单在哪一章。 */
function stoppedAt(orders: readonly OrderStatus[]): ChapterId | null {
  const first = orders.find(
    ({ state }) => state !== "done" && state !== "done_with_gaps",
  );
  return first?.chapter ?? null;
}

function Running({
  session,
  task: read,
  chapters,
  act,
  open,
  see,
}: Props & { task: TaskSummary }) {
  const app = useApp();
  const { client } = app;
  const task = useLatest(read);
  const { book, task: id, state } = task;
  const running = state === "running" || state === "waiting";
  const finished = state === "done" || state === "done_with_gaps";
  const orderParams = { book, task: id };
  const orderOp = {
    name: "tasks.orders",
    params: { ...orderParams, after: null },
  } as const;
  const orders = useAll<OrderStatus>(
    useRead(running || finished ? undefined : orderOp),
    (after) =>
      client.read({
        name: orderOp.name,
        params: { ...orderParams, after },
      }),
  );
  const stopped =
    !running && !finished && orders?.whole ? stoppedAt(orders.items) : null;
  const now = running ? (task.now?.chapter ?? null) : null;
  const title = titlesOf(chapters);
  // 清单还没读到那一章时，不摆它的篇名。
  const named = (id: ChapterId) =>
    chapters?.whole || chapters?.items.some((one) => one.chapter === id);
  const where = running
    ? now && named(now)
      ? ` · 正在审《${title(now)}》`
      : ` · ${TASK_STATES[state]}`
    : finished
      ? ` · ${TASK_STATES[state]}`
      : stopped && named(stopped)
        ? ` · 停在《${title(stopped)}》`
        : ` · ${TASK_STATES[state]}`;
  const [sure, setSure] = useState(false);
  const change = (
    kind:
      "continue" | "cancel" | "continue_now" | "cancel_plan" | "restore_plan",
  ) => {
    const plan = task.plan?.plan;
    const made =
      kind === "continue" || kind === "cancel"
        ? { kind }
        : plan && { kind, plan };
    if (!made) return;
    act.run(
      {
        name: "tasks.change",
        params: { manuscript: task.manuscript, task: id, change: made },
      },
      () => setSure(false),
    );
  };
  const toTasks = () => app.go({ page: "tasks", task: id });
  const DO: Record<TaskAction, () => void> = {
    continue: () => change("continue"),
    continue_now: () => change("continue_now"),
    cancel_plan: () => change("cancel_plan"),
    restore_plan: () => change("restore_plan"),
    cancel: () => setSure(true),
    switch_route: toTasks,
    resend: toTasks,
    set_up_model: () => app.go({ page: "settings" }),
    fill_gaps: () => open({ range: "gaps" }),
    see_result: see,
  };
  const why = task.why && gapWords(task.why);
  const plan = task.plan;
  return (
    <>
      <div class="ai7-row">
        <h2>
          {progressWords(chapters)}
          {where}
        </h2>
        <span class="ai7-pill" data-state={state}>
          {TASK_STATES[state]}
        </span>
      </div>
      <Unread chapters={chapters} />
      <Segments chapters={chapters} now={now} stopped={stopped} />
      {/* 只有要说停在哪一章时才读工单。 */}
      {!running && !finished && (
        <ListFailed says="停在哪一章还没读全。" op={orderOp} list={orders} />
      )}
      {why && (
        <p>
          {why.what}
          {why.action}
        </p>
      )}
      {plan?.state === "scheduled" && (
        <p>到 {timeOf(plan.continue_at)} 会自动接着审。</p>
      )}
      {plan?.why && (
        <p>
          {stoppedWords(plan.why).what}
          {stoppedWords(plan.why).action}
        </p>
      )}
      <div class="ai7-row ai7-actions">
        {!running && (
          <button
            type="button"
            class={finished ? "primary" : undefined}
            onClick={() => open({ range: "book" })}
          >
            开始审阅
          </button>
        )}
        {task.actions.map((action) => (
          <button
            key={action}
            type="button"
            disabled={act.state !== "idle" && action !== "see_result"}
            onClick={DO[action]}
          >
            {TASK_ACTIONS[action]}
          </button>
        ))}
      </div>
      {sure && (
        <p role="group" aria-label="确认取消">
          取消以后，这个任务不再往下做；已经查出来的照样留着。
          <button
            type="button"
            disabled={act.state !== "idle"}
            onClick={() => change("cancel")}
          >
            确定取消任务
          </button>
          <button type="button" onClick={() => setSure(false)}>
            不取消
          </button>
        </p>
      )}
      <StandardRow session={session} task={task} act={act} />
    </>
  );
}

/** 按什么标准审、为什么。可点开改；不弹窗，也不挡着任何事。 */
function StandardRow({
  session,
  task,
  act,
}: {
  session: Session;
  task: TaskSummary;
  act: Act;
}) {
  const { manuscript } = useStore(session.book);
  const detail = useRead({
    name: "tasks.one",
    params: { book: task.book, task: task.task },
  });
  const briefOp = { name: "brief.read", params: { manuscript } } as const;
  const brief = useRead(briefOp);
  const [open, setOpen] = useState(false);
  const [level, setLevel] = useState<Level>();
  // 编辑改过的存在简报里，比任务开工时记下的新。
  const standard: ReviewStandard | null | undefined =
    brief.value?.brief.standard ?? detail.value?.standard;
  if (standard === undefined) {
    return brief.error ? <ReadFailed op={briefOp} error={brief.error} /> : null;
  }
  const save = (next: ReviewStandard | null) => {
    if (brief.version === undefined) return;
    act.run(
      {
        name: "brief.set_standard",
        params: { manuscript, base: brief.version, standard: next },
      },
      () => setOpen(false),
    );
  };
  const book = standard?.book;
  const chosen = level ?? book?.level ?? "light";
  return (
    <div class="ai7-standard">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {book
          ? `审阅标准：${LEVELS[book.level]}（${book.set_by === "editor" ? "你定的" : "AI7 判断的"}）${
              book.basis[0] ? `，因为：${book.basis[0].says}` : ""
            }`
          : "审阅标准还没有定下来，开工以后先定。"}
      </button>
      {open && (
        <form
          aria-label="改审阅标准"
          onSubmit={(event) => {
            event.preventDefault();
            save({
              parts: standard?.parts ?? [],
              book: {
                allowed: book?.allowed ?? [],
                strict: book?.strict ?? [],
                basis: book?.basis ?? [],
                level: chosen,
                set_by: "editor",
              },
            });
          }}
        >
          {book && book.basis.length > 0 && (
            <ul>
              {book.basis.map((one) => (
                <li key={one.says}>
                  {one.says}
                  {one.seen && `（稿件里：“${one.seen.quote}”）`}
                </li>
              ))}
            </ul>
          )}
          {book && book.allowed.length > 0 && (
            <p>可以保留：{book.allowed.join("、")}</p>
          )}
          {book && book.strict.length > 0 && (
            <p>从严：{book.strict.join("、")}</p>
          )}
          <label>
            全书照哪一档
            <select
              value={chosen}
              onChange={(event) => setLevel(event.currentTarget.value as Level)}
            >
              {Object.entries(LEVELS).map(([key, word]) => (
                <option key={key} value={key}>
                  {word}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" disabled={act.state !== "idle"}>
            存下
          </button>
          {book?.set_by === "editor" && (
            <button
              type="button"
              disabled={act.state !== "idle"}
              onClick={() => save(null)}
            >
              不用我定的，下次由 AI7 判断
            </button>
          )}
          <p class="ai7-faint">已经查出来的不会改，只影响以后的判断。</p>
        </form>
      )}
    </div>
  );
}
