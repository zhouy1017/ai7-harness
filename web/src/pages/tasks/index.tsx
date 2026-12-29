import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { AttemptId } from "../../generated/AttemptId";
import type { StartTask } from "../../generated/StartTask";
import type { TaskAction } from "../../generated/TaskAction";
import type { TaskChange } from "../../generated/TaskChange";
import type { TaskGroup } from "../../generated/TaskGroup";
import type { TaskId } from "../../generated/TaskId";
import type { TaskSummary } from "../../generated/TaskSummary";
import type { WriteOp } from "../../generated/WriteOp";
import { useApp, useRead, useShown } from "../../shell/context";
import type { Steps } from "../../shell/nextStep";
import { ReadFailed } from "../../shell/pieces";
import type { BookPage } from "../../shell/routes";
import { useStore } from "../../shell/store";
import { toFailure } from "../../transport/host";
import { useSureWrite } from "../library/sureWrite";
import { howItWent, taskNow, type Went, whyNot } from "./check";
import { Blocked, jobOf, useStarts } from "./starts";
import { libraryOf } from "./swaps";
import {
  CancelDialog,
  FillDialog,
  ResendDialog,
  SwitchDialog,
} from "./dialogs";
import { type Listing, pageOf, usePaged } from "./paged";
import { Row } from "./row";
import { BookUsage } from "./usage";
import { GROUPS } from "./words";
import "./tasks.css";

const COUNTS = { name: "tasks.counts", params: { book: null } } as const;

/**
 * 一步办完以后，清单上的按钮缓这么久（毫秒）才接受下一下点击。比系统认作双击的间隔长一点：
 * 办完以后原处会换上别的按钮，下面的行也会挪上来，第二下点着的不是编辑看见的那个。
 */
const SETTLE_MS = 600;

const STARTED = "补查开始了，在“进行中”里看得到。";

const EARLIER =
  "要看的那个任务是更早做完的，这里还没有摆出来。点“已完成”下面的“显示更多”，往后翻就看得到。";

type Asking = {
  what: "cancel" | "resend" | "switch_route" | "fill_gaps";
  task: TaskSummary;
};

const pageFor = ({ kind }: TaskSummary): BookPage =>
  kind === "review" || kind === "scan"
    ? "review"
    : kind === "report" || kind === "article"
      ? "documents"
      : "manuscript";

/** 任务页：所有书的任务分三组，要处理的当场能处理；下面是按书看的用量。 */
export function Page() {
  const app = useApp();
  const shown = useShown();
  const offline = useStore(app.link).state !== "ready";
  const route = useStore(app.route);
  const counts = useRead(COUNTS);
  const lists = {
    needs_editor: usePaged("needs_editor"),
    running: usePaged("running"),
    finished: usePaged("finished"),
  };
  const [busy, setBusy] = useState<ReadonlySet<TaskId>>(new Set());
  const [open, setOpen] = useState<ReadonlySet<TaskId>>(new Set());
  const [asking, setAsking] = useState<Asking>();
  /** 动过的那几行留在原来的位置：新动过的排最前，可编辑要在原地接着点。 */
  const [pinned, setPinned] = useState<ReadonlyMap<TaskId, number>>(new Map());
  const acting = useRef(new Set<TaskId>());
  const [settling, setSettling] = useState(false);
  const settled = useRef<number>(undefined);
  useEffect(() => () => clearTimeout(settled.current), []);
  const sure = useSureWrite();
  const starts = useStarts();
  const page = useRef<HTMLDivElement>(null);

  const rowsOf = (group: TaskGroup): readonly TaskSummary[] => {
    const items = lists[group].list?.items ?? [];
    const rows = items.filter((one) => !pinned.has(one.task));
    const held = items
      .filter((one) => pinned.has(one.task))
      .sort((a, b) => pinned.get(a.task)! - pinned.get(b.task)!);
    for (const one of held) rows.splice(pinned.get(one.task)!, 0, one);
    return rows;
  };

  const cardOf = (task: TaskId) =>
    page.current?.querySelector<HTMLElement>(`[data-task="${task}"]`);

  // 从别处点名过来的，翻到那一个；还没读到的，接着往后读。
  const wanted = route?.page === "tasks" && "task" in route && route.task;
  const found = useRef<object>(undefined);
  /** 说过“在更早的里面”的那一次。 */
  const earlier = useRef<object>(undefined);
  useEffect(() => {
    if (!wanted || !shown || found.current === route) return;
    const card = cardOf(wanted);
    if (card) {
      found.current = route!;
      setOpen((now) => new Set(now).add(wanted));
      card.scrollIntoView({ block: "start" });
      card.focus();
      return;
    }
    // 只往后翻没完的两组：已完成的会越攒越多，不为找一个整个读一遍。
    const going = [lists.needs_editor, lists.running];
    for (const { list, loadMore } of going) if (list?.more) loadMore();
    const all = [...going, lists.finished].map(({ list }) => list);
    // 各组都摆出来了还没有它：在更早做完的里面，说一声怎么找。
    if (
      all.every(Boolean) &&
      !going.some(({ list }) => list!.more) &&
      lists.finished.list!.more &&
      earlier.current !== route
    ) {
      earlier.current = route!;
      app.tell(EARLIER);
    }
  }, [route, shown, ...Object.values(lists).map(({ list }) => list)]);

  const reread = () => {
    app.cache.check(COUNTS);
    for (const [group] of GROUPS) app.cache.check(pageOf(group));
  };

  /** 办一步。`one` 是在这个任务上改什么；没有的是照它另开一个（补查）。 */
  const write = async (task: TaskSummary, op: WriteOp, one?: TaskChange) => {
    const id = task.task;
    const name = `《${task.book_title}》的“${task.title}”`;
    if (acting.current.has(id)) return;
    // 这个任务上一步还挂着“查一下结果”的话收走它：接着点了别的，那一步就不用再查。别的任务的留着。
    const starting = op.name === "tasks.start";
    const job = jobOf.review(task.manuscript);
    if (starting) {
      const before = starts.blocking(job);
      if (before) return before.remind();
    }
    const handed = { book: task.book, library: libraryOf(app) };
    if (!starting) sure.forget(`task ${id}`);
    acting.current.add(id);
    setBusy(new Set(acting.current));
    const index = GROUPS.map(([group]) =>
      rowsOf(group).findIndex((one) => one.task === id),
    ).find((at) => at >= 0);
    if (index !== undefined) setPinned((now) => new Map(now).set(id, index));
    cardOf(id)?.focus();
    const steps: Steps = {
      refresh_compare: reread,
      set_up_model: () => app.go({ page: "settings" }),
      see_sends: () => setAsking({ what: "resend", task }),
    };
    /** 上一次没有查出来的缘由。 */
    let why = "";
    const of = starting ? `start ${op.params.task}` : `task ${id}`;
    const start = starting
      ? starts.begin(
          job,
          `补查《${task.book_title}》`,
          task.book,
          op.params.task,
        )
      : undefined;
    const none = `${name}：查过了，补查没有开始。要补查就再点一次。`;
    const doubt = `${name}：还不知道刚才那一步办成了没有。点“查一下结果”，只去看，不会再办一次。`;
    const look = async (): Promise<Went> => {
      if (op.name !== "tasks.start") {
        return howItWent(app, one!, { ...handed, task: id });
      }
      const started = await taskNow(app, { ...handed, task: op.params.task });
      return {
        done: !!started,
        says: started ? STARTED : none,
      };
    };
    await sure.write(op, {
      // 另开的那一个（补查）有自己的号：接着又点了什么，它开始了没有都还得查。
      of,
      done: () => {
        start?.over();
        if (starting) app.tell(STARTED);
      },
      check: async () => {
        try {
          const { says } = await look();
          return () => {
            start?.over();
            reread();
            if (says) app.tell(starting ? says : `${name}：${says}`);
          };
        } catch (caught) {
          why = whyNot(caught);
          throw caught;
        }
      },
      // 每说一次取一次：查过没查出来的，把缘由带上。
      get doubt() {
        return doubt + why;
      },
      failed: (caught) => {
        start?.over();
        const { error } = toFailure(caught);
        const other =
          error.code === "TASK_REFUSED" &&
          error.reason.kind === "already_running"
            ? error.reason.task
            : undefined;
        app.fail(caught, {
          ...steps,
          ...(other && {
            see_task: () => app.go({ page: "tasks", task: other }),
          }),
        });
        reread();
      },
      unsure: `${name}：还不知道刚才那一步办成了没有。请看看任务现在怎么样，再决定。`,
    });
    // 没有等到回话。
    if (start && starts.has(start)) {
      start.unanswered({
        doubt,
        hush: () => sure.forget(of),
        known: (started) => {
          reread();
          app.tell(started ? STARTED : none);
        },
      });
    }
    acting.current.delete(id);
    setBusy(new Set(acting.current));
    setSettling(true);
    clearTimeout(settled.current);
    settled.current = window.setTimeout(() => setSettling(false), SETTLE_MS);
  };

  const change = (task: TaskSummary, one: TaskChange) => {
    const { manuscript, task: id } = task;
    const params = { manuscript, task: id, change: one };
    return write(task, { name: "tasks.change", params }, one);
  };

  const visit = (task: TaskSummary) =>
    void app.visit({ page: pageFor(task), book: task.book });

  /** 看结果。写出了文档的，到那一篇那一版。 */
  const seeResult = async (task: TaskSummary) => {
    if (pageFor(task) !== "documents") return visit(task);
    try {
      const { book } = task;
      const read = await app.client.read({
        name: "tasks.one",
        params: { book, task: task.task },
      });
      const made = read!.value.products.find(
        (one) => one.kind === "document" || one.kind === "score",
      );
      await app.visit({
        page: "documents",
        book,
        ...(made && { document: made.document, version: made.version }),
      });
    } catch (caught) {
      app.fail(caught);
    }
  };

  const act = (task: TaskSummary, action: TaskAction) => {
    switch (action) {
      case "continue":
        return void change(task, { kind: "continue" });
      case "continue_now":
      case "cancel_plan":
      case "restore_plan":
        return void change(task, { kind: action, plan: task.plan!.plan });
      case "set_up_model":
        return app.go({ page: "settings" });
      case "see_result":
        return void seeResult(task);
      default:
        return setAsking({ what: action, task });
    }
  };

  /** 框里点了确认：先收起框，提示和按钮才点得着。 */
  const sureThen = (go: () => unknown) => {
    const id = asking!.task.task;
    setAsking(undefined);
    requestAnimationFrame(() => {
      cardOf(id)?.focus();
      void go();
    });
  };

  const close = () => setAsking(undefined);
  const waiting = counts.value?.waiting_for_quota ?? 0;

  return (
    <div class="ai7-sheet ai7-tasks" ref={page}>
      <p>
        {waiting
          ? `◷ ${waiting} 个任务在等额度重置，到点会自己接着做。`
          : "所有书的后台工作都在这里。"}
      </p>
      {offline && (
        <p class="ai7-stale">
          和后台服务断开了，下面是断开以前读到的，可能已经过时。
        </p>
      )}
      {starts.lost.map((one) => (
        <Blocked key={one.task} start={one} />
      ))}
      {counts.error && !offline && (
        <ReadFailed op={COUNTS} error={counts.error} />
      )}
      {GROUPS.map(([group, label, empty]) => {
        const { list, error, again, loadMore } = lists[group];
        return (
          <Group
            key={group}
            id={group}
            label={label}
            count={counts.value?.[group]}
            empty={empty}
            list={list}
            onMore={loadMore}
            offline={offline}
            failed={
              error &&
              !offline && (
                <ReadFailed op={pageOf(group)} error={error} again={again} />
              )
            }
          >
            {rowsOf(group).map((one) => (
              <Row
                key={one.task}
                read={one}
                busy={settling || busy.has(one.task)}
                offline={offline}
                blocked={!!starts.blocking(jobOf.review(one.manuscript))}
                open={open.has(one.task)}
                onToggle={() =>
                  setOpen((now) => {
                    const next = new Set(now);
                    if (!next.delete(one.task)) next.add(one.task);
                    return next;
                  })
                }
                onAct={act}
                onVisit={visit}
              />
            ))}
          </Group>
        );
      })}
      <BookUsage />
      {asking?.what === "cancel" && (
        <CancelDialog
          task={asking.task}
          onClose={close}
          onSure={() => sureThen(() => change(asking.task, { kind: "cancel" }))}
        />
      )}
      {asking?.what === "resend" && (
        <ResendDialog
          task={asking.task}
          onClose={close}
          onSure={(attempts: AttemptId[]) =>
            sureThen(() => change(asking.task, { kind: "resend", attempts }))
          }
        />
      )}
      {asking?.what === "switch_route" && (
        <SwitchDialog
          task={asking.task}
          onClose={close}
          onSure={(routes) =>
            sureThen(() =>
              change(asking.task, { kind: "switch_route", routes }),
            )
          }
        />
      )}
      {asking?.what === "fill_gaps" && (
        <FillDialog
          task={asking.task}
          onClose={close}
          onSure={(start: StartTask) =>
            sureThen(() =>
              write(asking.task, { name: "tasks.start", params: start }),
            )
          }
        />
      )}
    </div>
  );
}

function Group({
  id,
  label,
  count,
  empty,
  list,
  failed,
  offline,
  onMore,
  children,
}: {
  id: TaskGroup;
  label: string;
  count: number | undefined;
  empty: string;
  list: Listing | undefined;
  failed: ComponentChildren;
  offline: boolean;
  onMore: () => void;
  children: ComponentChildren;
}) {
  return (
    <section class="ai7-panel" aria-labelledby={`ai7-tasks-${id}`}>
      <h3 id={`ai7-tasks-${id}`}>
        {label}
        {count !== undefined && `（${count}）`}
      </h3>
      {failed}
      {!list && !failed && <p>正在读…</p>}
      {list && list.items.length === 0 && !list.unreadable && <p>{empty}</p>}
      {children}
      {list && list.unreadable > 0 && (
        <p class="ai7-stale">
          有 {list.unreadable} 条任务记录读不出来，别的不受影响。
        </p>
      )}
      {list?.more && (
        <button type="button" disabled={offline} onClick={onMore}>
          显示更多
        </button>
      )}
    </section>
  );
}
