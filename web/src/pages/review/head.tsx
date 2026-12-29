// 页头：审到哪里了，任务能做什么，按什么标准审。

import { useState } from "preact/hooks";
import type { BriefNow } from "../../generated/BriefNow";
import type { ChapterId } from "../../generated/ChapterId";
import type { OrderStatus } from "../../generated/OrderStatus";
import type { TaskAction } from "../../generated/TaskAction";
import type { TaskChange } from "../../generated/TaskChange";
import type { TaskSummary } from "../../generated/TaskSummary";
import { useApp } from "../../shell/context";
import { useLatest } from "../../shell/tasks";
import {
  gapWords,
  stateWords,
  stoppedWords,
  TASK_ACTIONS,
} from "../../features/why/words";
import type { Session } from "../manuscript/session";
import { useRenewed } from "../tasks/dialogs";
import { detailOf, useLibrary, useTaskNow } from "../tasks/now";
import { type GoOn, useAskRestored } from "../tasks/restored";
import { useSameLibrary } from "../tasks/starts";
import { timeOf } from "../versions/state";
import type { Act } from "./act";
import {
  CHAPTER_STATES,
  type Chapters,
  chapterState,
  progressOf,
  progressWords,
  titlesOf,
} from "./data";
import {
  doubted,
  type Got,
  inHand,
  type List,
  neverReviewed,
  type Review,
  useList,
} from "./reads";
import { Say } from "./say";
import { StandardRow } from "./standard";
import type { Preset } from "./start";

interface Props {
  session: Session;
  reviews: Got<Review>;
  chapters: Chapters;
  brief: Got<BriefNow>;
  act: Act;
  open: (preset: Preset) => void;
  see: () => void;
}

export function Head(props: Props) {
  const { session, reviews, chapters, brief, act, open } = props;
  const task = inHand(reviews)?.value.task;
  const { all, done } = progressOf(chapters);
  return (
    <section class="ai7-panel" aria-label="审阅进度">
      <Say got={reviews} of="reviews" quiet={!task} />
      {task ? (
        <Running key={task.task} {...props} task={task} />
      ) : (
        <>
          <div class="ai7-row">
            <h2>
              {neverReviewed(reviews)
                ? `还没有审过${chapters.state === "sure" ? ` · 共 ${all.length} 章` : ""}`
                : reviews.state === "reading" || doubted(reviews, "more")
                  ? "正在看审到哪里了…"
                  : "审到哪里了还没读全"}
            </h2>
            <button
              type="button"
              class="primary"
              onClick={() => open({ range: "book" })}
            >
              开始审阅
            </button>
          </div>
          {done > 0 && <p>{progressWords(chapters)}。</p>}
          <Say got={chapters} of="chapters" />
          <Segments chapters={chapters} />
        </>
      )}
      <StandardRow
        session={session}
        brief={brief}
        reviews={reviews}
        act={act}
      />
    </section>
  );
}

/** 几月几日。不是今年的带上年份。 */
function dayOf(seconds: number): string {
  const at = new Date(seconds * 1000);
  const year = at.getFullYear() !== new Date().getFullYear();
  return at.toLocaleDateString("zh-CN", {
    ...(year && { year: "numeric" }),
    month: "long",
    day: "numeric",
  });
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
  const { all } = progressOf(chapters);
  if (all.length === 0) return null;
  const few = all.length <= 16;
  return (
    <ol
      class="ai7-segments"
      data-many={few ? undefined : ""}
      aria-label="各章进度"
    >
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
function stoppedAt({ items }: List<OrderStatus>): ChapterId | null {
  const first = items.find(
    ({ state }) => state !== "done" && state !== "done_with_gaps",
  );
  return first?.chapter ?? null;
}

function Running({
  task: read,
  chapters,
  act,
  open,
  see,
}: Props & { task: TaskSummary }) {
  const app = useApp();
  const task = useLatest(read);
  const { book, task: id, state } = task;
  const running = state === "running" || state === "waiting";
  const finished = state === "done" || state === "done_with_gaps";
  // 只有要说停在哪一章时才读工单。
  const halted = !running && !finished;
  const orders = useList(
    halted
      ? { name: "tasks.orders", params: { book, task: id, after: null } }
      : undefined,
  );
  const now = running ? (task.now?.chapter ?? null) : null;
  const stopped =
    halted && orders.state === "sure" ? stoppedAt(orders.value) : null;
  // 没读全、有读不出来的，前面可能还有一张没做完的，说不准就不说。
  const before =
    halted && doubted(orders, "stale", "changed") && !doubted(orders, "lost")
      ? stoppedAt(inHand(orders)!.value)
      : null;
  const titles = titlesOf(chapters);
  /** 篇名读到了才说在哪一章，不然只说任务到了哪一步。 */
  const at = (says: string, chapter: ChapterId | null) => {
    const title = chapter && titles.find(chapter);
    return title && `${says}《${title}》`;
  };
  const where =
    at("正在审", now) ||
    at("停在", stopped) ||
    at("上一次看是停在", before) ||
    stateWords(task);
  const [sure, setSure] = useState(false);
  const hand = (change: TaskChange) =>
    act.run(
      {
        name: "tasks.change",
        params: { manuscript: task.manuscript, task: id, change },
      },
      () => setSure(false),
    );
  const plan = task.plan;
  const goingOn = useAskRestored();
  const goOn = (how: GoOn) =>
    goingOn.ask({ book, task: id, read: task, how }, hand);
  const toTasks = () => app.go({ page: "tasks", task: id });
  const DO: Record<TaskAction, () => void> = {
    continue: () => goOn({ kind: "continue" }),
    continue_now: () => plan && goOn({ kind: "continue_now", plan: plan.plan }),
    cancel_plan: () => plan && hand({ kind: "cancel_plan", plan: plan.plan }),
    restore_plan: () => plan && hand({ kind: "restore_plan", plan: plan.plan }),
    cancel: () => setSure(true),
    switch_route: toTasks,
    resend: toTasks,
    set_up_model: () => app.go({ page: "settings" }),
    fill_gaps: () => open({ range: "gaps" }),
    see_result: see,
  };
  const why = task.why && gapWords(task.why);
  return (
    <>
      <div class="ai7-row">
        <h2>
          {progressWords(chapters)} · {where}
        </h2>
        <span class="ai7-pill" data-state={state}>
          {stateWords(task)}
        </span>
      </div>
      {finished && (
        <p>
          上次：{task.title}，{dayOf(task.changed_at)}。
        </p>
      )}
      <Say got={chapters} of="chapters" quiet />
      <Segments chapters={chapters} now={now} stopped={stopped} />
      {halted && <Say got={orders} of="orders" />}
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
      {goingOn.box}
      {sure && (
        <Cancel
          task={task}
          busy={act.state !== "idle"}
          onSure={() => hand({ kind: "cancel" })}
          onClose={() => setSure(false)}
        />
      )}
    </>
  );
}

/** 取消以前问一声。换过书库的，重新读过、现在还能取消才给点；开着的时候换的，看过再点才算。 */
function Cancel({
  task,
  busy,
  onSure,
  onClose,
}: {
  task: TaskSummary;
  busy: boolean;
  onSure: () => void;
  onClose: () => void;
}) {
  const { same, says: moved } = useSameLibrary(
    "没有取消。看看任务现在的样子，要取消就再点一次。",
  );
  const { library } = useLibrary();
  const now = useTaskNow(task);
  const { sure, says } = useRenewed([[detailOf(task), now]]);
  const gone = library > 0 && sure && !now.value!.actions.includes("cancel");
  return (
    <>
      <div role="group" aria-label="确认取消">
        取消以后，这个任务不再往下做；已经查出来的照样留着。正在发的请求可能照样计费。
        {moved}
        {gone && `它现在是“${stateWords(now.value!)}”，用不着取消了。`}
        <button
          type="button"
          disabled={busy || !sure || gone}
          onClick={() => same() && onSure()}
        >
          确定取消任务
        </button>
        <button type="button" onClick={onClose}>
          不取消
        </button>
      </div>
      {says}
    </>
  );
}
