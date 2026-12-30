// 叫任务做一件事、没有等到回话的，“查一下结果”怎么看：只读那个任务现在的样子，不再交一次（第 245 条）。
//
// 只说读到的事实。看不出办成了没有的一律抛错，还算“不知道”：提示留着能再查，不劝编辑再点，免得同一件事
// 发两遍、花两份钱。

import { stateWords } from "../../features/why/words";
import type { BookId } from "../../generated/BookId";
import type { Cursor } from "../../generated/Cursor";
import type { Page } from "../../generated/Page";
import type { ReadSends } from "../../generated/ReadSends";
import type { SendRecord } from "../../generated/SendRecord";
import type { Route } from "../../generated/Route";
import type { TaskChange } from "../../generated/TaskChange";
import type { TaskDetail } from "../../generated/TaskDetail";
import type { TaskId } from "../../generated/TaskId";
import type { TaskSummary } from "../../generated/TaskSummary";
import type { TierRoute } from "../../generated/TierRoute";
import type { App } from "../../shell/app";
import { errorText } from "../../shell/errorText";
import type { Notice } from "../../shell/nextStep";
import { ServiceFailure } from "../../transport/frame";
import { toFailure } from "../../transport/host";
import { libraryOf, swapping } from "./swaps";

/** 读到了，可是看不出那一步办成了没有。`message` 是说给编辑听的。 */
export class CannotTell extends Error {}

const SWAPPED =
  "中间恢复或者合并过备份，看不出那时的那一步办成了没有。先看看任务和发送明细，不要急着再点。";
const GONE =
  "中间恢复或者合并过备份，换过书库，现在的书库里没有这一次，它可能已经发出去、花过钱。";
const LOST =
  "有几次外发的记录读不出来，看不出重发了没有。先看看发送明细，不要急着再点。";
const MOVED = "正查着又变了，没有查全。先别再重发，过一会儿再查。";

/**
 * 查了一次、没有查出来的缘由，接在“还不知道”那句后面说。只说碰到了什么：失败的影响和怎么办说的是这次读，
 * 接在这里会当成那次写没有做成，再做一遍就花两份钱。
 */
export function whyNot(caught: unknown): string {
  const checked = "刚才查过，没有查出来";
  if (caught instanceof CannotTell) return `${checked}：${caught.message}`;
  return `${checked}${metWith(caught)}先别再做一次，过一会儿再查。`;
}

/** 读的时候碰到了什么，直接接在“没有读到”这样的话后面。 */
export function metWith(caught: unknown): string {
  const { error } = toFailure(caught);
  // 这几种的说法本来是说写的，摆在这里像是在说那一步。
  const { code, reason } = error;
  const misleads =
    code === "OUTCOME_UNKNOWN" ||
    code === "CANCELLED" ||
    (code === "STORAGE_FAILED" && reason.kind === "nothing_written");
  return misleads ? "。" : `：${errorText(error).what}`;
}

const UNKNOWN = new ServiceFailure({
  code: "OUTCOME_UNKNOWN",
  reason: { kind: "no_receipt" },
  next: "check_result",
  retryable: false,
  scope: "window",
});

/** 不经过写入器说还不知道的，留着“查一下结果”。`why` 是没有查出来的缘由。返回说的那一条。 */
export const stillUnknown = (
  app: App,
  doubt: string,
  why: string,
  again: () => unknown,
): Notice => app.fail(UNKNOWN, { check_result: again }, doubt + why);

/** 交出去的那一件：哪本书、哪个任务、交的时候是第几个书库。 */
export interface Handed {
  book: BookId;
  task: TaskId;
  library: number;
}

/**
 * 交出去以后换过书库、正在换、刚换完还没说准的，读到的和交出去的那件对不上，抛出来：找不到不等于没有做，
 * 找得到的也可能是备份里早先的样子。读完再比，读的途中换了的也算。`library` 是交的时候的第几个书库。
 */
export function sameLibrary(app: App, library: number, why = SWAPPED): void {
  if (library !== libraryOf(app) || swapping(app)) throw new CannotTell(why);
}

/**
 * 任务现在的样子，直接问服务。返回空的是说准了没有这个任务。书找不到、换过书库、没读成，都看不出有没有，
 * 抛出来。
 */
export async function taskNow(
  app: App,
  { book, task, library }: Handed,
): Promise<TaskDetail | undefined> {
  try {
    const params = { book, task };
    const read = await app.client.read({ name: "tasks.one", params });
    sameLibrary(app, library);
    return read!.value;
  } catch (caught) {
    if (caught instanceof CannotTell || !isMissing(caught)) throw caught;
    sameLibrary(app, library);
    return undefined;
  }
}

/**
 * 交出去的那次开始，查到了没有。查到了就是开始了，`says` 是换过书库的另外怎么说：恢复回来的可能早就停下了，
 * 照查到的样子说。没有换过书库、又说准了没有这个任务，才算没有开始，返回空。别的都看不出来，抛出来：
 * 换过书库的，没有它不等于没有开始。
 *
 * 查的途中换了书库的，答的是原来那个库，只说明开始过，不能说成现在的样子：在换上来的库里再查一次。
 */
export async function startedNow(
  app: App,
  { book, task, library }: Handed,
): Promise<{ says?: string } | undefined> {
  let now: TaskDetail | undefined;
  let asked: number;
  do {
    asked = libraryOf(app);
    now = undefined;
    try {
      const params = { book, task };
      now = (await app.client.read({ name: "tasks.one", params }))!.value;
    } catch (caught) {
      if (!isMissing(caught)) throw caught;
    }
    if (swapping(app)) throw new CannotTell(SWAPPED);
  } while (asked !== libraryOf(app));
  if (library === asked) return now && {};
  if (!now) throw new CannotTell(GONE);
  return {
    says: `查到它开始过。中间恢复或者合并过备份，它现在是“${stateWords(now.summary)}”，到任务页去看。`,
  };
}

/** 说准了没有这个任务。别的没读成，看不出有没有。 */
function isMissing(caught: unknown): boolean {
  const { code, reason } = toFailure(caught).error;
  return code === "NOT_FOUND" && reason.kind === "task";
}

/**
 * 那几次结果不明的外发，还有没有等着处理的。命中一次不算查完：别的几次可能在读不出来的里面，也可能在后面。
 * 同一个版本从头读到底、每一条都读得出来，才说得准；不然抛出来，还算没查清。
 */
async function anyUnsent(
  app: App,
  { book, task, library }: Handed,
  attempts: readonly string[],
): Promise<boolean> {
  let after: Cursor | null = null;
  let version: unknown;
  let found = false;
  do {
    const params: ReadSends = { book, task, unknown_only: true, after };
    const read = await app.client.read({ name: "tasks.sends", params });
    // 命中了也要先看还是不是那个书库：换过的，那里面的说的是早先。
    sameLibrary(app, library);
    // 两页对不上，中间挪了位置的可能正好漏过。
    version ??= read!.version;
    if (version !== read!.version) throw new CannotTell(MOVED);
    const { items, unreadable, next }: Page<SendRecord> = read!.value;
    found ||= items.some(({ attempt }) => attempts.includes(attempt));
    // 读不出来的里面可能就有它，看不出来。
    if (unreadable.length > 0) throw new CannotTell(LOST);
    after = next;
  } while (after !== null);
  return found;
}

const sameRoute = (one: Route | null | undefined, other: Route | null) =>
  one === other ||
  (!!one &&
    !!other &&
    one.provider === other.provider &&
    one.track === other.track &&
    one.account === other.account &&
    one.model === other.model &&
    one.effort === other.effort);

const models = (routes: readonly TierRoute[]): string =>
  [...new Set(routes.flatMap(({ route }) => route?.model ?? []))].join("、");

/** 那一步办成了没有，要不要跟编辑说一句。没有办成的都有话。 */
export interface Went {
  done: boolean;
  says?: string;
}

/**
 * 看任务现在的样子，那一步办成了没有：拿交出去的计划号、线路、哪几次外发和现在的比，对得上才算办成；
 * 对不上的，照实说现在是什么样。
 */
export async function howItWent(
  app: App,
  change: TaskChange,
  handed: Handed,
): Promise<Went> {
  const now = await taskNow(app, handed);
  if (!now) return { done: false, says: "这个任务已经不在了。" };
  const told = await compared(app, change, handed, now);
  if (told === true) return { done: true };
  return typeof told === "string" ? { done: false, says: told } : told;
}

/** 见 `howItWent`。光是办成了的返回真，没有办成的返回怎么说。 */
async function compared(
  app: App,
  change: TaskChange,
  handed: Handed,
  now: TaskDetail,
): Promise<true | string | Went> {
  const { state, plan } = now.summary;
  const going = state === "running" || state === "waiting";
  const stopped = state === "interrupted" || state === "failed";
  const like = `它现在是“${stateWords(now.summary)}”。`;
  /** 没有在做的。已经结束的不叫人再点。 */
  const idle = stopped
    ? `它现在没有在做，是“${stateWords(now.summary)}”。看一下为什么停着，要接着做就再点一次。`
    : `它已经结束了，是“${stateWords(now.summary)}”。`;
  switch (change.kind) {
    case "cancel":
      if (state === "cancelled") return true;
      return going || stopped
        ? `没有取消，${going ? "它还在做" : like.slice(0, -1)}。要取消就再点一次。`
        : `没有取消，${like}`;
    case "cancel_plan":
    case "restore_plan": {
      const cancels = change.kind === "cancel_plan";
      if (plan?.plan !== change.plan) {
        return `原来那次自动继续已经不在了，${nowPlanned(now.summary)}`;
      }
      if (cancels && plan.state === "cancelled") return true;
      if (!cancels && plan.state === "scheduled") return true;
      if (plan.state === "scheduled") {
        return "自动继续没有取消。要取消就再点一次。";
      }
      if (plan.state === "cancelled") {
        return stopped ? "自动继续没有排上。要排就再点一次。" : idle;
      }
      if (going) return "它已经接着做起来了。";
      return plan.state === "stopped"
        ? `到点没有能自动继续，${like}看一下为什么停着。`
        : idle;
    }
    case "continue_now":
      if (plan && plan.plan !== change.plan) {
        return `原来那次自动继续已经不在了，${nowPlanned(now.summary)}`;
      }
      return going || idle;
    case "switch_route": {
      const switched = change.routes.every(({ tier, route }) =>
        sameRoute(now.routes.find((one) => one.tier === tier)?.route, route),
      );
      if (switched) {
        return { done: true, says: `模型换好了，${stopped ? idle : like}` };
      }
      const using = models(now.routes);
      return `模型没有换成，现在用的${using ? `是 ${using}` : "照旧"}，${like}${
        going || stopped ? "要换就再点一次。" : ""
      }`;
    }
    case "resend":
      if (await anyUnsent(app, handed, change.attempts)) {
        return `还有几次结果不明，${like}看一下发送明细，再决定要不要重发。`;
      }
      return going
        ? { done: true, says: `那几次已经处理了，${like}` }
        : `那几次已经不用再处理了，${like}`;
    case "say":
      return now.said.includes(change.asked) || `那句话没有记上，${like}`;
    default:
      return going || idle;
  }
}

/** 换成了另一次自动继续，或者没有排着。 */
const nowPlanned = (now: TaskSummary): string =>
  now.plan?.state === "scheduled"
    ? "现在排着的是另一次，看一下是几点。"
    : `它现在是“${stateWords(now)}”。`;
