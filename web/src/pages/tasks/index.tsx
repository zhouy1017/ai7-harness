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
import { randomId } from "../../transport/id";
import { useSureWrite } from "../library/sureWrite";
import { howItWent, whyNot } from "./check";
import { Blocked, jobOf, useStarts } from "./starts";
import { libraryOf } from "./swaps";
import {
  CancelDialog,
  FillDialog,
  ResendDialog,
  SwitchDialog,
} from "./dialogs";
import { type Listing, pageOf, usePaged } from "./paged";
import { type GoOn, useAskRestored } from "./restored";
import { Row } from "./row";
import { BOOKS, BookUsage } from "./usage";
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
  /** 刚交过、服务说里面有恢复回来的、编辑没有认过的那一次补查。 */
  refused?: StartTask;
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
  /** 下面的用量本来就读着的书目：两本书名一样的，靠它分得开。 */
  const books = useRead(BOOKS).value?.items;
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
  const goingOn = useAskRestored();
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

  /** 要花钱、没有查清以前不能再来一次的：补查、重发。别的不花第二份钱，不占。 */
  const attemptsOf = (op: WriteOp, one?: TaskChange): readonly AttemptId[] =>
    op.name === "tasks.start"
      ? op.params.resend
      : one?.kind === "resend"
        ? one.attempts
        : [];
  const jobFor = (task: TaskSummary, op: WriteOp, one?: TaskChange) =>
    op.name === "tasks.start"
      ? jobOf.review(task.manuscript)
      : one?.kind === "resend"
        ? jobOf.resend(task.task)
        : undefined;

  /**
   * 办一步。`one` 是在这个任务上改什么；没有的是照它另开一个（补查）。当场就交出去：编辑点下去时看着的是
   * 哪个书库，交的就是哪个。同样的一步还没完、不能交的返回假。
   */
  const write = (task: TaskSummary, op: WriteOp, one?: TaskChange): boolean => {
    if (acting.current.has(task.task)) return false;
    const job = jobFor(task, op, one);
    const before = job && starts.blocking(job, attemptsOf(op, one));
    if (before) {
      before.remind();
      return false;
    }
    void hand(task, op, one);
    return true;
  };

  const hand = async (task: TaskSummary, op: WriteOp, one?: TaskChange) => {
    const id = task.task;
    const name = `《${task.book_title}》的“${task.title}”`;
    // 这个任务上一步还挂着“查一下结果”的话收走它：接着点了别的，那一步就不用再查。别的任务的留着。
    const starting = op.name === "tasks.start";
    const handed = { book: task.book, library: libraryOf(app) };
    const job = jobFor(task, op, one);
    if (!job) sure.forget(`task ${id}`);
    starts.changing(op);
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
    const went = () => howItWent(app, one!, { ...handed, task: id });
    const start =
      job === undefined
        ? undefined
        : starts.begin(
            {
              job,
              what: starting
                ? "补查没查到的"
                : `重发“${task.title}”里结果不明的那几次`,
              book: task.book,
              title: task.book_title,
              attempts: attemptsOf(op, one),
              known: books?.find(({ id }) => id === task.book),
              ...(!starting && { went }),
            },
            starting ? op.params.task : id,
          );
    // 补查、重发各有各的号：接着又点了什么，它们办成没有都还得查。
    const of = start ? `${job} ${randomId()}` : `task ${id}`;
    const none = `${name}：查过了，补查没有开始。要补查就再点一次。`;
    const doubt = `${name}：还不知道刚才那一步办成了没有。点“查一下结果”，只去看，不会再办一次。`;
    await sure.write(op, {
      of,
      done: () => {
        start?.over();
        if (starting) app.tell(STARTED);
      },
      check: async () => {
        try {
          if (start) return await start.look();
          const { says } = await went();
          return () => {
            reread();
            if (says) app.tell(`${name}：${says}`);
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
        // 页面没看出来有恢复回来的：再问一遍，认了才带着交。
        if (
          starting &&
          error.code === "TASK_REFUSED" &&
          error.reason.kind === "restored_unconfirmed"
        ) {
          setAsking(
            (now) => now ?? { what: "fill_gaps", task, refused: op.params },
          );
        }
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
        known: (done, says) => {
          reread();
          if (starting) app.tell(says ?? (done ? STARTED : none));
          else if (says) app.tell(`${name}：${says}`);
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
      case "continue_now": {
        const how: GoOn =
          action === "continue"
            ? { kind: action }
            : { kind: action, plan: task.plan!.plan };
        const wanted = { book: task.book, task: task.task, read: task, how };
        return goingOn.ask(wanted, (one) => change(task, one));
      }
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

  /** 框里点了确认：当场交出去，交了才收起框。没有交的，框和里面选的都留着。 */
  const sureThen = (go: () => boolean) => {
    const id = asking!.task.task;
    if (!go()) return;
    setAsking(undefined);
    requestAnimationFrame(() => cardOf(id)?.focus());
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
                blocked={(action) =>
                  (action === "fill_gaps" &&
                    !!starts.blocking(jobOf.review(one.manuscript))) ||
                  (action === "resend" &&
                    !!starts.blocking(jobOf.resend(one.task)))
                }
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
      {goingOn.box}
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
          refused={asking.refused}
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
