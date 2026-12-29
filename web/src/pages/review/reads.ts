// 审阅页的每一份读取，都在这里处理好再给出去，别处不直接碰缓存的应答。
//
// 缓存给的可能是空的、旧的、半截的。只看其中一样，就会拿旧的当现在的、把没读到当成没有。所以这里给的是
// `Got`：先看是哪一种，才拿得到内容；手里那份说不准的叫 `held`，和为什么说不准绑在一起，写操作要的版本号
// 也只有核对过的才有。把情形说出来、给“再试一次”的是 `say.tsx`。
//
// 每一份在每种情形下页面说什么、哪些按钮能点，见 `web/tests/review/reads.spec.ts` 的那张表。

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "preact/hooks";
import type { BookId } from "../../generated/BookId";
import type { Cursor } from "../../generated/Cursor";
import type { DataVersion } from "../../generated/DataVersion";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { Page } from "../../generated/Page";
import type { ReadOp } from "../../generated/ReadOp";
import type { ServiceError } from "../../generated/ServiceError";
import type { TaskGroup } from "../../generated/TaskGroup";
import type { TaskSummary } from "../../generated/TaskSummary";
import type { Reading } from "../../shell/cache";
import { useApp, useRead, useShown } from "../../shell/context";
import type { ReadResult } from "../../transport/client";
import { toFailure } from "../../transport/host";

interface Trouble {
  error: ServiceError;
  /** 编辑点了“再试一次”。 */
  again: () => void;
}

/** 手里这一份为什么说不准。 */
export type Doubt =
  /** `stale`：读到过，后来核对没成，手里是上一次的。`broken`：只读到一部分，别的没读成。 */
  | ({ why: "stale" | "broken" } & Trouble)
  /**
   * `more`：别的还在读。`changed`：变了，正在重新读，手里是上一次的。
   * `beyond`：后面还有，这里不往下读。
   */
  | { why: "more" | "changed" | "beyond" }
  /** 有几条读不出来。 */
  | { why: "lost"; count: number };

/** 一份读取，处理好的样子。 */
export type Got<Value> =
  | { state: "reading" }
  /** 没读成，手里什么也没有。 */
  | ({ state: "failed" } & Trouble)
  | { state: "unsure"; held: Value; doubts: readonly Doubt[] }
  | { state: "sure"; value: Value; version: DataVersion };

const READING = { state: "reading" } as const;

/** 手里有的内容，连同说不说得准：两样一起拿。什么也没有的是空的。 */
export function inHand<Value>(
  got: Got<Value>,
): { value: Value; sure: boolean } | undefined {
  if (got.state === "sure") return { value: got.value, sure: true };
  if (got.state === "unsure") return { value: got.held, sure: false };
  return undefined;
}

/** 是不是因为这几样之一说不准。 */
export const doubted = (got: Got<unknown>, ...whys: Doubt["why"][]): boolean =>
  got.state === "unsure" && got.doubts.some(({ why }) => whys.includes(why));

/** 旁边摆着“再试一次”的那几种。 */
export const retryable = (got: Got<unknown>): boolean =>
  got.state === "failed" || doubted(got, "stale", "broken");

/** 有一条说不准的就是 `unsure`。 */
const weigh = <Value>(
  value: Value,
  version: DataVersion,
  why: readonly Doubt[],
): Got<Value> =>
  why.length > 0
    ? { state: "unsure", held: value, doubts: why }
    : { state: "sure", value, version };

/** 一次读完的那几种。`op` 空着就不读，一直是还没读。 */
export function useGot<Name extends ReadOp["name"]>(
  op: Extract<ReadOp, { name: Name }> | undefined,
): Got<ReadResult<Name>> {
  const { cache } = useApp();
  const { value, version, error } = useRead<Name>(op);
  return useMemo(() => {
    const trouble = error && { error, again: () => cache.check(op!) };
    if (value === undefined) {
      return trouble ? { state: "failed", ...trouble } : READING;
    }
    return weigh(
      value,
      version!,
      trouble ? [{ why: "stale", ...trouble }] : [],
    );
  }, [value, version, error]);
}

/** 从头读到底、也核对过了。有几条读不出来的另外说，不算没读全。 */
export const whole = (got: Got<unknown>): boolean =>
  got.state === "sure" ||
  (got.state === "unsure" && got.doubts.every(({ why }) => why === "lost"));

export interface List<Item> {
  items: readonly Item[];
  /** 读不出来的有几条，不在 `items` 里。 */
  lost: number;
}

type PagedOp = Extract<ReadOp, { params: { after: Cursor | null } }>;
type ItemOf<Name extends PagedOp["name"]> =
  ReadResult<Name> extends Page<infer Item> ? Item : never;

/** 头一页后面的，读到了哪里。一页一块收着，要摆的时候才铺成一份：每翻一页都铺，条数翻倍要做四倍的事。 */
interface Rest<Item> {
  /** 接在哪一份头一页后面。头一页换了，它就作废。 */
  of: Page<Item>;
  pages: readonly Item[][];
  lost: number;
  next: Cursor | null;
}

/**
 * 分页的清单，一直读到底。头一页一到就先给出来；变了重读的时候，读齐以前照摆上一次读全的那一份。
 * `op` 是头一页的读法，换了一个，上一个的什么也不留。
 */
export function useList<Name extends PagedOp["name"]>(
  op: Extract<ReadOp, { name: Name }> | undefined,
): Got<List<ItemOf<Name>>> {
  const { cache } = useApp();
  return useListFrom<Name>(op, useRead<Name>(op), () => cache.check(op!));
}

/** 同上，头一页是别处读来的 `first`；`check` 是把头一页再问一次。 */
export function useListFrom<Name extends PagedOp["name"]>(
  op: Extract<ReadOp, { name: Name }> | undefined,
  first: Reading<ReadResult<Name>>,
  check: () => void,
): Got<List<ItemOf<Name>>> {
  type Item = ItemOf<Name>;
  const { client } = useApp();
  const shown = useShown();
  const page = first.value as Page<Item> | undefined;
  const { version, error } = first;
  /** 能摆的：读齐了，或者读到一半没读成。正往下读着的不摆，免得翻一页重画一遍。 */
  const [read, setRead] = useState<Rest<Item> & { error?: ServiceError }>();
  /** 正读到哪里。中途收起页面，回来接着它读。 */
  const going = useRef<Rest<Item>>(undefined);
  const [tries, setTries] = useState(0);
  const rest = read?.of === page ? read : undefined;
  const key = JSON.stringify(op);
  const last = useRef<{ key: string; list: List<Item> }>(undefined);

  // 收起页面时同步停下。等到绘制后才清理，刚回来的应答还会追问下一页。
  useLayoutEffect(() => {
    // 后面没有了，或者已经读到底了。
    if (!shown || !(rest ? rest.next : page?.next)) return;
    let current = true;
    let at: Rest<Item> =
      going.current?.of === page
        ? going.current!
        : { of: page!, pages: [], lost: 0, next: page!.next };
    const pages = [...at.pages];
    const { name, params } = op as PagedOp;
    const readOn = async () => {
      // 又读起来了，上回没读成的话收走。
      if (rest?.error) setRead(at);
      while (at.next) {
        const more = await client.read({
          name,
          params: { ...params, after: at.next },
        } as PagedOp);
        // 换了一份头一页：那时再从头来。
        if (!current) return;
        // 读的途中变了。通知不一定到，自己去核对头一页，它换了就从头来。
        if (more?.version !== version) return check();
        const { items, unreadable, next } = more!
          .value as unknown as Page<Item>;
        pages.push(items);
        const lost = at.lost + unreadable.length;
        at = going.current = { of: page!, pages, lost, next };
      }
      setRead(at);
    };
    readOn().catch((caught) => {
      if (current) setRead({ ...at, error: toFailure(caught).error });
    });
    return () => {
      current = false;
    };
  }, [page, tries, shown]);

  return useMemo(() => {
    if (!page) {
      return error ? { state: "failed", error, again: check } : READING;
    }
    let list: List<Item> = {
      items: rest ? [page.items, ...rest.pages].flat() : page.items,
      lost: page.unreadable.length + (rest?.lost ?? 0),
    };
    const why: Doubt[] = [];
    if (error) why.push({ why: "stale", error, again: check });
    if (rest?.error) {
      const again = () => setTries((now) => now + 1);
      why.push({ why: "broken", error: rest.error, again });
    } else if (rest ? rest.next : page.next) {
      const before = last.current?.key === key ? last.current.list : undefined;
      why.push({ why: before ? "changed" : "more" });
      list = before ?? list;
    } else last.current = { key, list };
    if (list.lost > 0) why.push({ why: "lost", count: list.lost });
    return weigh(list, version!, why);
  }, [page, version, error, rest, key]);
}

/**
 * 每次现算的那一种：缓存不管它旧没旧。照着算的那几样（`from`）变了一样，页面收起来过，
 * 这一次的答案就作废，重问回来以前是还没读，不给旧的。
 */
export function useFresh<Name extends ReadOp["name"]>(
  op: Extract<ReadOp, { name: Name }> | undefined,
  from: readonly unknown[],
): Got<ReadResult<Name>> {
  const { client } = useApp();
  const shown = useShown();
  const [tries, setTries] = useState(0);
  // 问一次就换一个。答案对不上现在这一次的，不算。
  const turn = useMemo(() => ({}), [JSON.stringify(op), shown, tries, ...from]);
  const [answer, setAnswer] = useState<{
    turn: object;
    got: Got<ReadResult<Name>>;
  }>();
  useEffect(() => {
    if (!op || !shown) return;
    let current = true;
    client.read<Name>(op).then(
      (read) => {
        if (!current) return;
        setAnswer({ turn, got: { state: "sure", ...read! } });
      },
      (caught) => {
        if (!current) return;
        const { error } = toFailure(caught);
        const again = () => setTries((now) => now + 1);
        setAnswer({ turn, got: { state: "failed", error, again } });
      },
    );
    return () => {
      current = false;
    };
  }, [turn]);
  return answer?.turn === turn ? answer.got : READING;
}

/** 这部稿件现在的审阅：在审的、停着的、最近做完的，先有哪一个算哪一个。 */
export interface Review {
  /** 说得准的时候空着，就是还没有审过。 */
  task: TaskSummary | undefined;
}

/** 说得准还没有审过。只是变了、正在重新读的，照上一次的说，页面不闪。 */
export function neverReviewed(reviews: Got<Review>): boolean {
  if (inHand(reviews)?.value.task) return false;
  return (
    reviews.state === "sure" ||
    (reviews.state === "unsure" &&
      reviews.doubts.every(({ why }) => why === "changed"))
  );
}

/**
 * 任务分三组读，只看每组最近动过的那一页，合起来才知道现在是哪一个审阅。
 *
 * “做完了”“还没有审过”“没有停下的”都是说别的组里没有，要那几组都读到、核对过、一条不缺才算数。
 */
export function useReviews(
  book: BookId,
  manuscript: ManuscriptId,
): Got<Review> {
  const { cache } = useApp();
  const group = (group: TaskGroup) =>
    ({ name: "tasks.page", params: { book, group, after: null } }) as const;
  const running = useRead(group("running"));
  const needs = useRead(group("needs_editor"));
  const finished = useRead(group("finished"));
  const of = `${book}/${manuscript}`;
  const last = useRef<{ of: string; review: Review; why: readonly Doubt[] }>(
    undefined,
  );
  return useMemo(() => {
    type Group = Reading<Page<TaskSummary>>;
    const groups: [TaskGroup, Group][] = [
      ["running", running],
      ["needs_editor", needs],
      ["finished", finished],
    ];
    const all = groups.map(([, one]) => one);
    const fresh = all.filter(({ value, error }) => value && !error);
    // 三组跟着同一个分区走。版本号不一样，就是有的还在路上：那一个正挪着组，拼起来看哪一组都没有它。
    const settled =
      all.every(({ value, error }) => value || error) &&
      new Set(fresh.map(({ version }) => version)).size <= 1;

    const why: Doubt[] = [];
    const failed = groups.filter(([, { error }]) => error);
    if (failed.length > 0) {
      const { error } = failed[0]![1];
      const again = () => failed.forEach(([name]) => cache.check(group(name)));
      if (all.every(({ value, error }) => error && !value)) {
        return { state: "failed", error: error!, again };
      }
      const held = all.every(({ value }) => value);
      why.push({ why: held ? "stale" : "broken", error: error!, again });
    }
    if (!settled && last.current?.of === of) {
      const before = last.current;
      return weigh(before.review, 0, [...before.why, { why: "changed" }]);
    }

    const reviewIn = ({ value, error }: Group) => {
      const one = value?.items.find(
        ({ kind, manuscript: its }) => kind === "review" && its === manuscript,
      );
      // 没核对成的那一组里还写着它，它其实已经挪到了核对过的那一组。
      const moved =
        error &&
        fresh.some((other) =>
          other.value!.items.some(({ task }) => task === one?.task),
        );
      return moved ? undefined : one;
    };
    /** 这一组里没有的，就是真的没有。 */
    const whole = ({ value, error }: Group) =>
      !!value && !error && !value.next && value.unreadable.length === 0;
    const task =
      reviewIn(running) ??
      reviewIn(needs) ??
      (settled && whole(running) && whole(needs)
        ? reviewIn(finished)
        : undefined);
    const lost = all.reduce(
      (sum, { value }) => sum + (value?.unreadable.length ?? 0),
      0,
    );
    if (lost > 0) why.push({ why: "lost", count: lost });
    if (!task && all.some(({ value }) => value?.next)) {
      why.push({ why: "beyond" });
    }
    if (settled) last.current = { of, review: { task }, why };
    else if (task || why.length > 0) why.push({ why: "more" });
    else return READING;
    return weigh({ task }, running.version ?? 0, why);
  }, [running, needs, finished, of]);
}
