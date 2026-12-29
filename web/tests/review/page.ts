// 审阅页几组用例共用的：一本自拟的书、服务怎么答、怎么吩咐某一份读取出毛病。

import { expect, type Page } from "@playwright/test";
import type { BriefNow } from "../../src/generated/BriefNow";
import type { ChapterCoverage } from "../../src/generated/ChapterCoverage";
import type { Coverage } from "../../src/generated/Coverage";
import type { CoverageGap } from "../../src/generated/CoverageGap";
import type { CoverageStage } from "../../src/generated/CoverageStage";
import type { CoverageState } from "../../src/generated/CoverageState";
import type { Finding } from "../../src/generated/Finding";
import type { FindingCounts } from "../../src/generated/FindingCounts";
import type { Mark } from "../../src/generated/Mark";
import type { OutlineItem } from "../../src/generated/OutlineItem";
import type { OrderStatus } from "../../src/generated/OrderStatus";
import { REPLIES } from "../../src/generated/replies";
import type { Schemes } from "../../src/generated/Schemes";
import type { StageCoverage } from "../../src/generated/StageCoverage";
import type { TaskDetail } from "../../src/generated/TaskDetail";
import type { TaskPreview } from "../../src/generated/TaskPreview";
import type { TaskSummary } from "../../src/generated/TaskSummary";

export const BOOK = "first";
export const MANUSCRIPT = "first-manuscript";
// 第一段开头：“院子里的桂花开了一半，风一过就落在石阶上。”
export const QUOTE = "桂花开了一半";

export const sample = <Value>(name: string, which: string): Value =>
  structuredClone(
    REPLIES.find((one) => one.data.name === name && one.which === which)!.data
      .value,
  ) as Value;

export const at = (paragraph: string, start: number, end: number) => ({
  paragraph: paragraph as never,
  start,
  end,
});

export function finding(
  id: string,
  over: Partial<Finding> & Pick<Finding, "views">,
): Finding {
  const base = sample<{ items: Finding[] }>("findings.page", "every_kind")
    .items[0]!;
  return {
    ...base,
    id: id as never,
    chapter: "c1" as never,
    seen: { at: at("first-p0", 4, 10), quote: QUOTE },
    reason: `理由${id}`,
    fix: null,
    ...over,
  };
}

export const landed = (mark: string): Partial<Finding> => ({
  fate: "landed",
  mark: mark as never,
  mark_state: "open",
});

export const FINDINGS: Finding[] = [
  finding("f1", { views: ["with_author", "by_chapter"], ...landed("m1") }),
  finding("f2", {
    views: ["by_chapter", "batch"],
    ...landed("m2"),
    seen: { at: at("first-p0", 0, 2), quote: "院子" },
  }),
  finding("f3", {
    views: ["by_chapter"],
    fate: "listed",
    chapter: "c2" as never,
    seen: null,
  }),
];

export const COUNTS: FindingCounts = {
  views: [
    { view: "with_author", total: 1, open: 1 },
    { view: "by_chapter", total: 3, open: 2 },
    { view: "batch", total: 1, open: 1 },
  ],
  categories: [],
  fates: [],
  unsourced: 1,
  low: 2,
};

/** 每个阶段里，每种状态各几段。先后照写的来。 */
type Stages = Partial<
  Record<CoverageStage, Partial<Record<CoverageState, number>>>
>;

export const stages = (of: Stages): StageCoverage[] =>
  Object.entries(of).map(([stage, counts]) => ({
    stage: stage as CoverageStage,
    unit: "paragraph",
    counts: Object.entries(counts).map(([state, count]) => ({
      state: state as CoverageState,
      count,
    })),
  }));

/** 只给一种状态的，是整章 30 段都这样。真书里常见的是一章里几个阶段、几种状态都有。 */
export const chapter = (
  id: string | null,
  title: string | null,
  covered: CoverageState | Stages,
): ChapterCoverage => ({
  chapter: id as never,
  title,
  stages: stages(
    typeof covered === "string" ? { close_check: { [covered]: 30 } } : covered,
  ),
  findings: 1,
  open: id === "c1" ? 2 : 0,
});

export const CHAPTERS = [
  chapter(null, null, "checked"),
  chapter("c1", "一　桂花", "checked"),
  chapter("c2", "二　渡口", "unchecked"),
  chapter("c3", "三　信", "changed"),
];

export const span = (paragraph: string, from: number, to: number) => ({
  from: { paragraph: paragraph as never, offset: from },
  to: { paragraph: paragraph as never, offset: to },
});

export const gap = (over: Partial<CoverageGap>): CoverageGap => ({
  stage: "close_check",
  state: "unchecked",
  chapter: "c2" as never,
  spans: [span("first-p1", 0, 5)],
  why: null,
  task: "t1" as never,
  finding: null,
  mark: null,
  next: "fill",
  ...over,
});

export const GAPS = [
  gap({ why: { kind: "same_error" } }),
  gap({ state: "changed", chapter: "c3" as never, task: null }),
  gap({ state: "low", next: "fill_low" }),
];

export const COVERAGE_BOOK: Coverage = {
  whole: "kept_unchecked",
  stages: [
    {
      stage: "read",
      unit: "paragraph",
      counts: [
        { state: "checked", count: 40 },
        { state: "changed", count: 7 },
      ],
    },
  ],
  changed: 7,
  collate: 0,
  merged: 0,
  dropped: 0,
};

export const task: TaskSummary = {
  ...sample<TaskDetail>("tasks.one", "running").summary,
  task: "t1" as never,
  book: BOOK as never,
  manuscript: MANUSCRIPT as never,
  state: "interrupted",
  group: "needs_editor",
  now: null,
  actions: ["continue", "cancel"],
};

export const order = (
  key: string,
  chapterId: string,
  state: OrderStatus["state"],
): OrderStatus => ({
  order: key as never,
  work: "close_check",
  chapter: chapterId as never,
  state,
  why: null,
  stalled: 0,
  steps: { done: 1, total: 2 },
});

export const MARK: Mark = {
  id: "m1" as never,
  kind: "comment",
  position: at("first-p0", 4, 10),
  placed: true,
  conflict: null,
  quote: QUOTE,
  replacement: null,
  body: "看一下",
  state: "open",
  source: { from: "editor" } as Mark["source"],
  finding: null,
  round: null,
  bundle: null,
  returned: null,
  replies: 0,
  created_at: 0,
};

/** 第一段起是第一章，第二段起是第二章。 */
export const OUTLINE: OutlineItem[] = [
  ["first-p0", 0, "c1", "一　桂花"],
  ["first-p1", 1, "c2", "二　渡口"],
].map(([paragraph, number, chapter, title]) => ({
  paragraph: paragraph as never,
  number: number as number,
  chapter: chapter as never,
  title: title as string,
  level: 1,
  characters: 100,
}));

export const DONE_TASK: TaskSummary = {
  ...task,
  state: "done",
  group: "finished",
  actions: ["see_result"],
};
/** 早先做完的那一次。 */
export const EARLIER: TaskSummary = { ...DONE_TASK, task: "t0" as never };

export const preview = (which: string) =>
  sample<TaskPreview>("tasks.preview", which);

/**
 * 哪几份读取出毛病。名字是操作名，任务三组后面带组名，如 `tasks.page/running`；
 * 第二页再加 `+`，第三页加 `++`，如 `coverage.gaps+`。
 */
export interface Trouble {
  /** 扣着不答，直到 `unstick`。假服务的 `hold` 按操作名扣，分不出是哪一组、哪一页。 */
  stuck: string[];
  /** 答没读成。 */
  broken: string[];
  /** 中间那一条读不出来。 */
  lost: string[];
  /** 分成三页给。只分两页的话，接着往下读时把中间哪一页丢了看不出来。 */
  paged: string[];
}

/** 服务照着答的。用例里改 `window.served`，再说哪个分区变了。 */
export interface Served {
  tasks: TaskSummary[];
  detail: TaskDetail;
  orders: OrderStatus[];
  brief: BriefNow;
  schemes: Schemes;
  preview: TaskPreview;
  chapters: ChapterCoverage[];
  coverage: Coverage;
  gaps: CoverageGap[];
  findings: Finding[];
  counts: FindingCounts;
  mark: Mark;
  /** 全书的标记，页面拿它列没有对应发现的。 */
  marks: Mark[];
  /** 哪一段起是哪一章。 */
  outline: OutlineItem[];
  /** 旧版带来、没经过复审的有几条。 */
  unreviewed: number;
}

declare global {
  interface Window {
    trouble: Trouble;
    unstick: () => void;
    served: Served;
  }
}

interface Setup extends Omit<Served, "preview"> {
  /** 契约里哪一份样例。 */
  preview: string;
  /** 任务开工时记了标准没有。 */
  standard: boolean;
  trouble: Partial<Trouble>;
}

/**
 * 打开整个界面，服务照这里的答，到这本书的审阅页。
 * `arrange` 在去审阅页以前做：改服务的答法，或者先在稿件里动一动。
 */
export async function mount(
  page: Page,
  over: Partial<Setup> = {},
  arrange?: () => Promise<unknown>,
) {
  const { preview: which, standard, trouble, ...rest } = over;
  const detail = sample<TaskDetail>("tasks.one", "done");
  detail.summary = task;
  if (standard === false) detail.standard = null;
  const served: Served = {
    tasks: [task],
    detail,
    orders: [
      order("check-1", "c1", "done"),
      order("check-2", "c2", "interrupted"),
      order("check-3", "c3", "waiting"),
    ],
    brief: sample<BriefNow>("brief.read", "nothing_written"),
    schemes: sample<Schemes>("review.schemes", "house"),
    preview: preview(which ?? "review_again"),
    chapters: CHAPTERS,
    coverage: COVERAGE_BOOK,
    gaps: GAPS,
    findings: FINDINGS,
    counts: COUNTS,
    mark: MARK,
    marks: [],
    outline: OUTLINE,
    unreviewed: 0,
    ...rest,
  };
  await page.addInitScript(
    ({ served, trouble }) => {
      window.served = served;
      window.trouble = {
        stuck: [],
        broken: [],
        lost: [],
        paged: [],
        ...trouble,
      };
      window.beforeOpen = (fake) => {
        const nameOf = (op: { name: string; params?: object }) => {
          const { group, after } = (op.params ?? {}) as {
            group?: string;
            after?: string | null;
          };
          const which = op.name === "tasks.page" ? `/${group}` : "";
          const page = after === "3" ? "++" : after ? "+" : "";
          return op.name + which + page;
        };

        const kept: Uint8Array[] = [];
        const send = fake.send.bind(fake);
        fake.send = async (frame) => {
          // 前四个字节是长度。
          const text = new TextDecoder().decode(frame.subarray(4));
          const { call } = JSON.parse(text);
          if (call && window.trouble.stuck.includes(nameOf(call.op))) {
            kept.push(frame);
          } else await send(frame);
        };
        window.unstick = () => {
          window.trouble.stuck = [];
          for (const frame of kept.splice(0)) void send(frame);
        };

        const check = (name: string) => {
          if (!window.trouble.broken.includes(name)) return;
          throw window.failure({
            code: "TIMED_OUT",
            reason: { kind: "nothing_written", limit_ms: 30000 },
          });
        };
        const one =
          <Value>(name: string, value: () => Value) =>
          () => {
            check(name);
            return value();
          };
        const list =
          <Item, Params extends { after: string | null }>(
            name: string,
            all: (params: Params) => Item[],
          ) =>
          (params: Params) => {
            const mine = nameOf({ name, params });
            check(mine);
            const first = nameOf({ name, params: { ...params, after: null } });
            let items = all(params);
            const unreadable: string[] = [];
            if (window.trouble.lost.includes(first)) {
              const at = Math.floor(items.length / 2);
              items = items.filter((_, nth) => nth !== at);
              unreadable.push("x");
            }
            // 光标就是第几页。头一页是照分页给的，后面几页接着照分页给。
            if (!params.after && !window.trouble.paged.includes(first)) {
              return { items, unreadable, next: null };
            }
            const nth = Number(params.after ?? 1);
            const size = Math.ceil(items.length / 3);
            return {
              items: items.slice((nth - 1) * size, nth * size),
              unreadable: nth === 1 ? unreadable : [],
              next: nth < 3 ? String(nth + 1) : null,
            };
          };

        const { served } = window;
        fake.on(
          "findings.page",
          list("findings.page", () => served.findings),
        );
        fake.on(
          "findings.counts",
          one("findings.counts", () => served.counts),
        );
        fake.on(
          "coverage.chapters",
          list("coverage.chapters", () => served.chapters),
        );
        fake.on(
          "coverage.book",
          one("coverage.book", () => served.coverage),
        );
        fake.on(
          "coverage.gaps",
          list("coverage.gaps", () => served.gaps),
        );
        fake.on(
          "tasks.page",
          list(
            "tasks.page",
            ({ group }: { group: string; after: string | null }) =>
              served.tasks.filter((one) => one.group === group),
          ),
        );
        fake.on(
          "tasks.orders",
          list("tasks.orders", () => served.orders),
        );
        fake.on(
          "tasks.one",
          one("tasks.one", () => served.detail),
        );
        fake.on(
          "brief.read",
          one("brief.read", () => served.brief),
        );
        fake.on(
          "review.schemes",
          one("review.schemes", () => served.schemes),
        );
        fake.on("tasks.preview", ({ request }) => {
          check("tasks.preview");
          const scope = served.preview.review!;
          const gaps =
            request.kind === "review" && request.range.kind === "gaps" ? 2 : 0;
          return { ...served.preview, review: { ...scope, gaps } };
        });
        fake.on("tasks.start", () => {});
        fake.on("tasks.change", () => {});
        fake.on("brief.set_standard", () => {});
        const every = list("marks.page", () => served.marks);
        fake.on("marks.page", ({ which, after }) =>
          which.by === "matching"
            ? every({ after })
            : {
                items: [
                  served.mark,
                  ...served.marks.filter(({ id }) => id !== served.mark.id),
                ],
                unreadable: [],
                next: null,
              },
        );
        fake.on(
          "manuscript.outline",
          list("manuscript.outline", () => served.outline),
        );
        fake.on(
          "marks.counts",
          one("marks.counts", () => ({
            marks: [],
            unplaced: 0,
            conflicts: 0,
            unreviewed: served.unreviewed,
          })),
        );
        fake.on("marks.change", () => {
          served.mark.state = "resolved";
        });
        fake.on("manuscript.changes", () => ({ kind: "everything" as const }));
      };
    },
    { served, trouble },
  );
  await page.goto("/tests/support/app.html");
  await expect(page.getByRole("status")).toHaveText("已保存");
  await arrange?.();
  await visitReview(page);
}

export async function visitReview(page: Page) {
  await page.evaluate(() => {
    window.app.showsUnfinished.set(true);
    window.app.go({ page: "review", book: "first" as never });
  });
  await expect(page.locator(".ai7-review")).toBeVisible();
}

/** 该回来的都回来了，也画出来了：扣着的除外。说“页面上没有某句话”以前先等它。 */
export const settle = (page: Page) =>
  page.evaluate(async () => {
    const frame = () =>
      new Promise((done) => requestAnimationFrame(() => done(undefined)));
    // 有的要等前一份回来才去读，多走几个来回。答复按先后送到，这一个回来了，在它前面问的都回来了。
    for (let turn = 0; turn < 5; turn += 1) {
      await window.app.client.read({ name: "system.status" });
      await frame();
      await frame();
    }
  });

export const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
export const dialog = (page: Page) => page.getByRole("dialog");
export const head = (page: Page) =>
  page.getByRole("region", { name: "审阅进度" });
export const headTitle = (page: Page) => head(page).locator("h2");
export const chapterList = (page: Page) =>
  page.getByRole("region", { name: "各章" });

/** 交给服务的某一种操作，按先后。 */
export const sent = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      window.fake.calls
        .filter((call) => call.op.name === name)
        .map((call) => ({
          id: call.mode === "write" ? call.write_id : undefined,
          params: "params" in call.op ? (call.op.params as any) : undefined,
        })),
    name,
  );
