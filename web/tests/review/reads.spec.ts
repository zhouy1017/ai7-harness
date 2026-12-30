// 审阅页用到的每一份读取，遇上每一种情形，页面说什么、哪些按钮能点、怎么重试。
//
// 这张表就是规矩：加一份读取就加一行，每一格都跑。一次读完的没有“几条”和“第二页”，那两格不写，
// 由最后一组用例核对契约里确实没有。处理在 `web/src/pages/review/reads.ts`，说法在 `say.tsx`。

import { expect, type Page, test } from "@playwright/test";
import type { MarkCounts } from "../../src/generated/MarkCounts";
import type { Area } from "../../src/generated/Area";
import type { BriefNow } from "../../src/generated/BriefNow";
import type { Schemes } from "../../src/generated/Schemes";
import type { ServiceError } from "../../src/generated/ServiceError";
import type { TaskSummary } from "../../src/generated/TaskSummary";
import { errorText } from "../../src/shell/errorText";
import {
  button,
  dialog,
  EARLIER,
  finding,
  gap,
  GAPS,
  mount,
  sample,
  settle,
  task,
  type Trouble,
} from "./page";

const SITUATIONS = [
  "还没回来",
  "头一次就没读成",
  "读到过，后来核对没成",
  "有几条读不出来",
  "第二页以后没读成",
] as const;
type Situation = (typeof SITUATIONS)[number];

interface Cell {
  /** 页面上有这几句。 */
  says: string[];
  /** 页面上没有这几句。 */
  never?: string[];
  /** 能点的，和点不了的（灰着，或者没有摆出来）。`框里：` 开头的是确认框里的。 */
  can?: string[];
  cannot?: string[];
  /** 点哪一句旁边的“再试一次”。没有的，不用编辑动手，或者重试也没有用。 */
  retry?: string;
}

interface Row {
  /** 叫什么，和它是哪一份读取：操作名，任务三组带组名。 */
  name: string;
  read: string;
  /** 哪个分区变了，它就要重新核对。 */
  area: Area;
  setup?: Parameters<typeof mount>[1];
  /** 到用得着它的地方去。`opens` 是要它读到了才打得开的，如改标准的那张表。 */
  go?: (page: Page) => Promise<unknown>;
  opens?: (page: Page) => Promise<unknown>;
  /** 都正常的时候。每一格收拾好以后都要回到这里。 */
  fine: { says: string[]; can?: string[] };
  cells: Partial<Record<Situation, Cell>>;
}

const RUNNING: TaskSummary = {
  ...task,
  state: "running",
  group: "running",
  actions: ["cancel"],
  now: { work: "close_check", chapter: "c2" as never, number: 2 },
};
/** 同一组里排在前面的、不是审阅的那一个。分了页的，头一页只有它。 */
const report = (group: TaskSummary["group"]): TaskSummary => ({
  ...task,
  task: `report-${group}` as never,
  kind: "report",
  group,
});

/** 简报里是编辑定的“当代标准”，任务开工时记的是 AI7 判断的“轻度规范”。 */
const BY_EDITOR = sample<BriefNow>("brief.read", "standard_by_editor");
BY_EDITOR.brief.standard!.book.level = "contemporary";

const openForm = (page: Page) =>
  page.getByRole("button", { name: /^审阅标准：/ }).click();
/** 简报里没有标准时，标准那一行照任务里记下的说；是哪个任务说不准，就不说定没定过，也存不了。 */
const RECORDED = "审阅标准：这一次照的是轻度规范（AI7 判断的）";
const UNKNOWN = "这一次审阅照的是什么标准，还不知道。";
const openCoverage = (page: Page) => button(page, "覆盖与缺口").click();
const openBox = (page: Page) => button(page, "开始审阅").click();
const openRange = (name: RegExp) => async (page: Page) => {
  await openBox(page);
  await dialog(page).getByRole("radio", { name }).check();
};
const start = "框里：开始审阅";

const ROWS: Row[] = [
  {
    name: "在做的任务",
    read: "tasks.page/running",
    area: "tasks",
    setup: { tasks: [report("running"), RUNNING] },
    opens: openForm,
    fine: {
      says: ["已审 1 / 3 章 · 正在审《二　渡口》", RECORDED],
      can: ["取消任务", "存下"],
    },
    cells: {
      还没回来: {
        says: ["正在看审到哪里了…", "正在读这一次按什么标准审…"],
        never: ["还没有审过", "没读全", "还没有定下来", UNKNOWN],
        can: ["开始审阅"],
        cannot: ["取消任务"],
      },
      头一次就没读成: {
        says: [
          "审到哪里了还没读全",
          "审阅任务没有读全，这里只是读到的。",
          UNKNOWN,
        ],
        never: ["还没有审过", "还没有定下来"],
        can: ["开始审阅"],
        cannot: ["取消任务"],
        retry: "审阅任务没有读全",
      },
      "读到过，后来核对没成": {
        says: [
          "正在审《二　渡口》",
          "审阅任务没有核对成，这里是上一次读到的",
          RECORDED,
          "先不能存",
        ],
        never: ["还没有审过", "还没有定下来"],
        can: ["取消任务"],
        cannot: ["存下"],
        retry: "审阅任务没有核对成",
      },
      有几条读不出来: {
        says: [
          "审到哪里了还没读全",
          "有 1 个任务读不出来，里面可能有审阅。",
          UNKNOWN,
        ],
        never: ["还没有审过", "还没有定下来"],
        can: ["开始审阅"],
        cannot: ["取消任务"],
      },
      // 清单第二页的任务这里不读，只把话说准。
      第二页以后没读成: {
        says: ["审到哪里了还没读全", "只看了最近动过的，更早的没有看", UNKNOWN],
        never: ["还没有审过", "还没有定下来"],
        can: ["开始审阅"],
      },
    },
  },
  {
    name: "停着的任务",
    read: "tasks.page/needs_editor",
    area: "tasks",
    setup: { tasks: [EARLIER, report("needs_editor"), task] },
    opens: openForm,
    fine: {
      says: ["已审 1 / 3 章 · 停在《二　渡口》", RECORDED],
      can: ["接着做", "存下"],
    },
    cells: {
      还没回来: {
        says: ["正在看审到哪里了…", "正在读这一次按什么标准审…"],
        never: ["还没有审过", "做完了", "还没有定下来", UNKNOWN],
        can: ["开始审阅"],
        cannot: ["接着做", "看结果"],
      },
      头一次就没读成: {
        says: [
          "审到哪里了还没读全",
          "审阅任务没有读全，这里只是读到的。",
          UNKNOWN,
        ],
        never: ["还没有审过", "做完了", "还没有定下来"],
        can: ["开始审阅"],
        cannot: ["接着做", "看结果"],
        retry: "审阅任务没有读全",
      },
      "读到过，后来核对没成": {
        says: [
          "停在《二　渡口》",
          "审阅任务没有核对成，这里是上一次读到的",
          RECORDED,
          "先不能存",
        ],
        never: ["还没有审过", "做完了", "还没有定下来"],
        can: ["接着做"],
        cannot: ["存下"],
        retry: "审阅任务没有核对成",
      },
      有几条读不出来: {
        says: [
          "审到哪里了还没读全",
          "有 1 个任务读不出来，里面可能有审阅。",
          UNKNOWN,
        ],
        never: ["还没有审过", "做完了", "还没有定下来"],
        can: ["开始审阅"],
        cannot: ["接着做", "看结果"],
      },
      第二页以后没读成: {
        says: ["审到哪里了还没读全", "只看了最近动过的，更早的没有看", UNKNOWN],
        never: ["还没有审过", "做完了", "还没有定下来"],
        can: ["开始审阅"],
        cannot: ["接着做", "看结果"],
      },
    },
  },
  {
    name: "做完的任务",
    read: "tasks.page/finished",
    area: "tasks",
    setup: { tasks: [report("finished"), EARLIER] },
    opens: openForm,
    fine: {
      says: ["已审 1 / 3 章 · 做完了", RECORDED],
      can: ["看结果", "存下"],
    },
    cells: {
      还没回来: {
        says: ["正在看审到哪里了…", "正在读这一次按什么标准审…"],
        never: ["还没有审过", "还没有定下来", UNKNOWN],
        can: ["开始审阅"],
        cannot: ["看结果"],
      },
      头一次就没读成: {
        says: [
          "审到哪里了还没读全",
          "审阅任务没有读全，这里只是读到的。",
          UNKNOWN,
        ],
        never: ["还没有审过", "还没有定下来"],
        can: ["开始审阅"],
        cannot: ["看结果"],
        retry: "审阅任务没有读全",
      },
      // 另外两组核对过、都没有，上一次做完的还是那一次。
      "读到过，后来核对没成": {
        says: [
          "做完了",
          "审阅任务没有核对成，这里是上一次读到的",
          RECORDED,
          "先不能存",
        ],
        never: ["还没有审过", "还没有定下来"],
        can: ["看结果", "开始审阅"],
        cannot: ["存下"],
        retry: "审阅任务没有核对成",
      },
      有几条读不出来: {
        says: [
          "审到哪里了还没读全",
          "有 1 个任务读不出来，里面可能有审阅。",
          UNKNOWN,
        ],
        never: ["还没有审过", "还没有定下来"],
        can: ["开始审阅"],
        cannot: ["看结果"],
      },
      第二页以后没读成: {
        says: ["审到哪里了还没读全", "只看了最近动过的，更早的没有看", UNKNOWN],
        never: ["还没有审过", "还没有定下来"],
        can: ["开始审阅"],
      },
    },
  },
  {
    name: "停着的任务（框里选续审）",
    read: "tasks.page/needs_editor",
    area: "tasks",
    setup: { tasks: [task] },
    go: openRange(/续审/),
    fine: { says: ["接着做停下的那一次"], can: ["框里：接着做"] },
    cells: {
      还没回来: {
        says: ["还看不出有没有停下的审阅"],
        never: ["没有停下的审阅可以接着做"],
        cannot: ["框里：接着做"],
      },
      头一次就没读成: {
        says: ["还看不出有没有停下的审阅"],
        never: ["没有停下的审阅可以接着做"],
        cannot: ["框里：接着做"],
        retry: "审阅任务没有读全",
      },
      // 接着做由服务照任务自己的状态判断，手里的旧一点也交不错。
      "读到过，后来核对没成": {
        says: ["接着做停下的那一次", "审阅任务没有核对成"],
        never: ["没有停下的审阅可以接着做"],
        can: ["框里：接着做"],
        retry: "审阅任务没有核对成",
      },
      有几条读不出来: {
        says: ["还看不出有没有停下的审阅", "有 1 个任务读不出来"],
        never: ["没有停下的审阅可以接着做"],
        cannot: ["框里：接着做"],
      },
    },
  },
  {
    name: "任务详情：这一次按什么标准审",
    read: "tasks.one",
    area: "tasks",
    opens: openForm,
    fine: {
      says: ["审阅标准：这一次照的是轻度规范（AI7 判断的）"],
      can: ["存下"],
    },
    cells: {
      还没回来: {
        says: ["正在读这一次按什么标准审…"],
        never: ["还没有定下来", "轻度规范", UNKNOWN],
        cannot: ["存下"],
      },
      头一次就没读成: {
        says: ["这一次按什么标准审没有读出来。", UNKNOWN],
        never: ["还没有定下来", "轻度规范"],
        cannot: ["存下"],
        retry: "这一次按什么标准审没有读出来",
      },
      "读到过，后来核对没成": {
        says: [
          "审阅标准：这一次照的是轻度规范（AI7 判断的）",
          "这一次按什么标准审没有核对成，这里是上一次读到的",
          "先不能存",
        ],
        cannot: ["存下"],
        retry: "这一次按什么标准审没有核对成",
      },
    },
  },
  {
    name: "工单：停在哪一章",
    read: "tasks.orders",
    area: "tasks",
    fine: { says: ["已审 1 / 3 章 · 停在《二　渡口》"], can: ["接着做"] },
    cells: {
      还没回来: {
        says: ["已审 1 / 3 章 · 停下了", "正在看停在哪一章…"],
        never: ["停在《"],
        can: ["接着做"],
      },
      头一次就没读成: {
        says: ["已审 1 / 3 章 · 停下了", "停在哪一章没有读出来。"],
        never: ["停在《"],
        can: ["接着做"],
        retry: "停在哪一章没有读出来",
      },
      "读到过，后来核对没成": {
        says: [
          "已审 1 / 3 章 · 上一次看是停在《二　渡口》",
          "停在哪一章没有核对成，这里是上一次读到的",
        ],
        never: ["· 停在《"],
        can: ["接着做"],
        retry: "停在哪一章没有核对成",
      },
      // 读不出来的正是停下的那一步：不能说成停在它后面那一章。
      有几条读不出来: {
        says: ["已审 1 / 3 章 · 停下了", "有 1 步读不出来，说不准停在哪一章。"],
        never: ["停在《"],
        can: ["接着做"],
      },
      第二页以后没读成: {
        says: ["已审 1 / 3 章 · 停下了", "停在哪一章没有读全"],
        never: ["停在《"],
        can: ["接着做"],
        retry: "停在哪一章没有读全",
      },
    },
  },
  {
    name: "简报：现在的审阅标准",
    read: "brief.read",
    area: "rules",
    setup: { brief: BY_EDITOR },
    opens: openForm,
    fine: {
      says: ["审阅标准：当代标准（你定的）"],
      can: ["存下", "不用我定的，下次由 AI7 判断"],
    },
    cells: {
      还没回来: {
        says: ["正在读审阅标准…"],
        never: ["轻度规范", "还没有定下来"],
        cannot: ["存下"],
      },
      // 任务开工时记的那一份是旧的，不拿来顶。
      头一次就没读成: {
        says: ["审阅标准没有读出来。"],
        never: ["轻度规范", "还没有定下来"],
        cannot: ["存下"],
        retry: "审阅标准没有读出来",
      },
      "读到过，后来核对没成": {
        says: [
          "审阅标准：当代标准（你定的）",
          "审阅标准没有核对成，这里是上一次读到的",
          "先不能存",
        ],
        never: ["轻度规范（AI7"],
        cannot: ["存下", "不用我定的，下次由 AI7 判断"],
        retry: "审阅标准没有核对成",
      },
    },
  },
  {
    name: "简报：以后的标准还没有定",
    read: "brief.read",
    area: "rules",
    opens: openForm,
    fine: {
      says: ["审阅标准：这一次照的是轻度规范（AI7 判断的）"],
      can: ["存下"],
    },
    cells: {
      还没回来: {
        says: ["正在读审阅标准…"],
        never: ["轻度规范", "还没有定"],
        cannot: ["存下"],
      },
      头一次就没读成: {
        says: ["审阅标准没有读出来。"],
        never: ["轻度规范", "还没有定"],
        cannot: ["存下"],
        retry: "审阅标准没有读出来",
      },
      // 开工时记下的说明了是这一次的，照摆；以后的定没定，说清是上一次读到的。
      "读到过，后来核对没成": {
        says: [
          "审阅标准：这一次照的是轻度规范（AI7 判断的）",
          "审阅标准没有核对成，这里是上一次读到的",
          "先不能存",
        ],
        never: ["还没有定下来"],
        cannot: ["存下"],
        retry: "审阅标准没有核对成",
      },
    },
  },
  {
    name: "预览：这一次要做多少",
    read: "tasks.preview",
    // 没有哪个分区跟着它。它照着标准这些算，标准一变就要重问。
    area: "rules",
    go: openBox,
    fine: { says: ["按改动更新 3 章，重读 1 章"], can: [start] },
    cells: {
      还没回来: {
        says: ["正在算这一次要做多少…"],
        never: ["按改动更新"],
        can: ["框里：先不开始"],
        cannot: [start],
      },
      头一次就没读成: {
        says: ["这一次要做多少，没有算出来。"],
        never: ["按改动更新"],
        can: ["框里：先不开始"],
        cannot: [start],
        retry: "这一次要做多少，没有算出来",
      },
      // 旧的一个字也不摆：照它开始，做的和写的就不是一回事。
      "读到过，后来核对没成": {
        says: ["这一次要做多少，没有算出来。"],
        never: ["按改动更新"],
        cannot: [start],
        retry: "这一次要做多少，没有算出来",
      },
    },
  },
  {
    name: "审阅方案",
    read: "review.schemes",
    area: "settings",
    setup: { schemes: sample<Schemes>("review.schemes", "chosen_here") },
    go: async (page) => {
      await openBox(page);
      // 读得到的先等它摆出来；没等就看，机器一忙就选不上另一个，下面“设为本书默认”那一格等于没验。
      await settle(page);
      const select = dialog(page).getByRole("combobox", { name: /^审阅方案/ });
      if (await select.isVisible()) await select.selectOption({ index: 0 });
    },
    fine: { says: ["旧籍整理（第 2 版），本书默认"], can: [start] },
    cells: {
      还没回来: {
        says: ["正在读审阅方案…"],
        can: ["框里：先不开始"],
        cannot: [start],
      },
      头一次就没读成: {
        says: ["审阅方案没有读出来。"],
        can: ["框里：先不开始"],
        cannot: [start],
        retry: "审阅方案没有读出来",
      },
      // 要做多少是照选中的那一个现算的，能开始；设默认要交看到的版本号，先不摆。
      "读到过，后来核对没成": {
        says: ["审阅方案没有核对成，这里是上一次读到的", "按改动更新 3 章"],
        can: [start],
        cannot: ["框里：设为本书默认"],
        retry: "审阅方案没有核对成",
      },
    },
  },
  {
    name: "各章",
    read: "coverage.chapters",
    area: "findings",
    go: openCoverage,
    fine: { says: ["停在《二　渡口》", "各章：已审 1 / 3 章"] },
    cells: {
      还没回来: {
        says: ["各章还在读 · 停下了"],
        never: ["已审", "停在《", "找不到这一章"],
        can: ["开始审阅", "接着做"],
      },
      头一次就没读成: {
        says: ["各章没有读出来 · 停下了", "各章没有读出来。"],
        never: ["已审", "停在《", "找不到这一章"],
        can: ["开始审阅", "接着做"],
        retry: "各章没有读出来",
      },
      "读到过，后来核对没成": {
        says: [
          "上一次读到：已审 1 / 3 章 · 停在《二　渡口》",
          "各章没有核对成，这里是上一次读到的",
        ],
        never: ["各章：已审"],
        retry: "各章没有核对成",
      },
      有几条读不出来: {
        says: [
          "读得出来的 2 章里已审 1 章（有 1 章读不出来） · 停下了",
          "有 1 章读不出来，没有算在里面。",
        ],
        never: ["1 / ", "停在《", "找不到这一章"],
      },
      第二页以后没读成: {
        says: [
          "各章没有读全，读到的 1 章里已审 1 章 · 停下了",
          "各章没有读全，这里只是读到的。",
        ],
        never: ["1 / ", "停在《", "找不到这一章"],
        retry: "各章没有读全，这里只是读到的",
      },
    },
  },
  {
    name: "各章（框里选哪几章）",
    read: "coverage.chapters",
    area: "findings",
    go: openRange(/所选章/),
    fine: { says: ["选哪几章一　桂花二　渡口三　信"], can: [] },
    cells: {
      还没回来: {
        says: ["各章还在读。这里只能选读到的。"],
        cannot: [start],
      },
      头一次就没读成: {
        says: ["各章没有读出来。这里只能选读到的。"],
        cannot: [start],
        retry: "各章没有读出来",
      },
      "读到过，后来核对没成": {
        says: ["上一次读到：已审 1 / 3 章。这里只能选读到的。"],
        retry: "各章没有核对成",
      },
      有几条读不出来: {
        says: ["（有 1 章读不出来）。这里只能选读到的。一　桂花三　信"],
      },
      第二页以后没读成: {
        says: [
          "各章没有读全，读到的 1 章里已审 1 章。这里只能选读到的。一　桂花",
        ],
        never: ["三　信"],
        retry: "各章没有读全，这里只是读到的",
      },
    },
  },
  {
    name: "全书覆盖",
    read: "coverage.book",
    area: "findings",
    setup: { gaps: [GAPS[1]!] },
    go: openCoverage,
    fine: {
      says: [
        "全书结论：沿用旧稿结论，未复核",
        "改动以后没查的段落：7 段",
        "没有别的缺口。",
      ],
    },
    cells: {
      还没回来: {
        says: ["正在读全书查到了哪里…", "改动以后没查的段落"],
        never: ["全书结论", "7 段", "没有别的缺口"],
      },
      头一次就没读成: {
        says: ["全书查到了哪里没有读出来。", "改动以后没查的段落"],
        never: ["全书结论", "7 段", "没有别的缺口"],
        retry: "全书查到了哪里没有读出来",
      },
      "读到过，后来核对没成": {
        says: [
          "全书查到了哪里没有核对成，这里是上一次读到的",
          "全书结论：沿用旧稿结论，未复核",
          "改动以后没查的段落：上一次读到 7 段",
        ],
        never: ["没有别的缺口"],
        retry: "全书查到了哪里没有核对成",
      },
    },
  },
  {
    name: "缺口",
    read: "coverage.gaps",
    area: "findings",
    setup: { gaps: [GAPS[1]!] },
    go: openCoverage,
    fine: { says: ["没有别的缺口。"], can: ["补查没查到的"] },
    cells: {
      还没回来: {
        says: ["正在读缺口…"],
        never: ["没有别的缺口"],
        cannot: ["补查没查到的"],
      },
      头一次就没读成: {
        says: ["缺口没有读出来。"],
        never: ["没有别的缺口"],
        cannot: ["补查没查到的"],
        retry: "缺口没有读出来",
      },
      "读到过，后来核对没成": {
        says: ["缺口没有核对成，这里是上一次读到的", "三　信"],
        never: ["没有别的缺口"],
        can: ["补查没查到的"],
        retry: "缺口没有核对成",
      },
      有几条读不出来: {
        says: ["有 1 处缺口读不出来，没有算在里面。"],
        never: ["没有别的缺口"],
        can: ["补查没查到的"],
      },
      第二页以后没读成: {
        says: ["缺口没有读全，这里只是读到的。"],
        never: ["没有别的缺口"],
        can: ["补查没查到的"],
        retry: "缺口没有读全",
      },
    },
  },
  {
    name: "发现：批注总览",
    read: "findings.page",
    area: "findings",
    setup: {
      findings: ["g1", "g2", "g3"].map((id) =>
        finding(id, { views: ["by_chapter"], seen: null }),
      ),
    },
    // 这一种看法里本来就没有，读全了才能这么说。
    fine: { says: ["这一类没有了。"] },
    cells: {
      还没回来: { says: ["正在读批注…"], never: ["这一类没有了"] },
      头一次就没读成: {
        says: ["批注没有读出来。"],
        never: ["这一类没有了"],
        retry: "批注没有读出来",
      },
      "读到过，后来核对没成": {
        says: ["批注没有核对成，这里是上一次读到的"],
        never: ["这一类没有了"],
        retry: "批注没有核对成",
      },
      有几条读不出来: {
        says: ["有 1 条批注读不出来，没有算在里面。"],
        never: ["这一类没有了"],
      },
      第二页以后没读成: {
        says: ["批注没有读全，这里只是读到的。"],
        never: ["这一类没有了"],
        retry: "批注没有读全",
      },
    },
  },
  {
    name: "发现（缺口上的“看这一条”）",
    read: "findings.page",
    area: "findings",
    setup: {
      findings: [finding("g1", { views: ["batch"], seen: null })],
      gaps: [gap({ next: "see_finding", finding: "g1" as never })],
    },
    go: async (page) => {
      await openCoverage(page);
      await button(page, "看这一条").click();
    },
    fine: { says: ["理由g1"] },
    cells: {
      还没回来: {
        says: ["正在读批注…", "这一条还没有读到。"],
        never: ["已经不在了"],
      },
      头一次就没读成: {
        says: ["批注没有读出来。", "这一条还没有读到。"],
        never: ["已经不在了"],
        retry: "批注没有读出来",
      },
      "读到过，后来核对没成": {
        says: ["批注没有核对成，这里是上一次读到的", "理由g1"],
        never: ["已经不在了"],
        retry: "批注没有核对成",
      },
      有几条读不出来: {
        says: ["有 1 条批注读不出来", "这一条还没有读到。"],
        never: ["已经不在了"],
      },
      第二页以后没读成: {
        says: ["批注没有读全，这里只是读到的。"],
        never: ["已经不在了"],
        retry: "批注没有读全",
      },
    },
  },
  {
    name: "条数（批注总览）",
    read: "findings.counts",
    area: "findings",
    fine: { says: ["要和作者谈的1", "这种看法里共 1 条，还等着处置的 1 条。"] },
    cells: {
      还没回来: { says: ["正在读条数…"], never: ["共 ", "要和作者谈的1"] },
      头一次就没读成: {
        says: ["条数没有读出来。"],
        never: ["共 ", "要和作者谈的1"],
        retry: "条数没有读出来",
      },
      "读到过，后来核对没成": {
        says: [
          "条数没有核对成，这里是上一次读到的",
          "上一次读到：这种看法里共 1 条",
        ],
        retry: "条数没有核对成",
      },
    },
  },
  {
    name: "旧版带来、没有经过复审的有几条",
    read: "marks.counts",
    area: "marks",
    setup: { unreviewed: 7 },
    go: (page) => button(page, /^逐章要改的/).click(),
    fine: { says: ["另有 7 条旧版带来的检查结果"] },
    cells: {
      还没回来: { says: ["正在读旧版带来的有几条…"], never: ["另有 "] },
      头一次就没读成: {
        says: ["旧版带来、没有经过复审的有几条，没有读出来。"],
        never: ["另有 "],
        retry: "旧版带来、没有经过复审的有几条，没有读出来",
      },
      "读到过，后来核对没成": {
        says: [
          "旧版带来、没有经过复审的条数没有核对成，这里是上一次读到的",
          "上一次读到：另有 7 条旧版带来的检查结果",
        ],
        retry: "旧版带来、没有经过复审的条数没有核对成",
      },
    },
  },
  {
    name: "条数（覆盖与缺口）",
    read: "findings.counts",
    area: "findings",
    go: openCoverage,
    fine: {
      says: ["未复核的低把握 2 条没有来源、标“未核实”的 1 条"],
    },
    cells: {
      还没回来: {
        says: [
          "正在读条数…",
          "未复核的低把握：还不知道有几条",
          "没有来源、标“未核实”的：还不知道有几条",
        ],
      },
      头一次就没读成: {
        says: [
          "条数没有读出来。",
          "未复核的低把握：还不知道有几条",
          "没有来源、标“未核实”的：还不知道有几条",
        ],
        retry: "条数没有读出来",
      },
      "读到过，后来核对没成": {
        says: [
          "条数没有核对成，这里是上一次读到的",
          "未复核的低把握 2 条（上一次读到的）",
          "没有来源、标“未核实”的 1 条（上一次读到的）",
        ],
        retry: "条数没有核对成",
      },
    },
  },
];

const TROUBLE: Record<Situation, (read: string) => Partial<Trouble>> = {
  还没回来: (read) => ({ stuck: [read] }),
  头一次就没读成: (read) => ({ broken: [read] }),
  "读到过，后来核对没成": (read) => ({ broken: [read] }),
  有几条读不出来: (read) => ({ lost: [read] }),
  第二页以后没读成: (read) => ({ paged: [read], broken: [`${read}+`] }),
};

/** `page.ts` 里答的那种没读成，它的缘故和下一步。 */
const REASON = errorText({
  code: "TIMED_OUT",
  reason: { kind: "nothing_written", limit_ms: 30000 },
} as ServiceError);

const review = (page: Page) => page.locator(".ai7-review");
const failedAt = (page: Page, says: string) =>
  page.locator(".ai7-failed").filter({ hasText: says });
/** 这份读取问过几次。 */
const asked = (page: Page, read: string) =>
  page.evaluate(
    (name) => window.fake.calls.filter((call) => call.op.name === name).length,
    read.split("/")[0]!,
  );

function press(page: Page, name: string) {
  const [, inBox] = name.match(/^框里：(.*)$/) ?? [];
  return inBox
    ? dialog(page).getByRole("button", { name: inBox, exact: true })
    : // 框里外同名的，外面那个在前。
      button(page, name).first();
}

async function check(page: Page, { says, never, can, cannot }: Cell) {
  for (const one of says) await expect(review(page)).toContainText(one);
  await settle(page);
  for (const one of says) await expect(review(page)).toContainText(one);
  for (const one of never ?? []) {
    await expect(review(page)).not.toContainText(one);
  }
  for (const one of can ?? []) await expect(press(page, one)).toBeEnabled();
  for (const one of cannot ?? []) {
    const found = press(page, one);
    if ((await found.count()) > 0) await expect(found).toBeDisabled();
  }
}

for (const row of ROWS) {
  for (const situation of SITUATIONS) {
    const cell = row.cells[situation];
    if (!cell) continue;
    test(`${row.name}：${situation}`, async ({ page }) => {
      const later = situation === "读到过，后来核对没成";
      const trouble = TROUBLE[situation](row.read);
      const change = () =>
        page.evaluate(
          (area) =>
            window.fake.change(area, area === "settings" ? null : "first"),
          row.area,
        );
      await mount(page, { ...row.setup, trouble: later ? {} : trouble });
      await row.go?.(page);
      if (later) {
        await row.opens?.(page);
        await check(page, row.fine);
        await page.evaluate(
          (trouble) => Object.assign(window.trouble, trouble),
          trouble,
        );
        await change();
      }
      await check(page, cell);

      const clear = () =>
        page.evaluate(() => {
          Object.assign(window.trouble, { broken: [], lost: [], paged: [] });
          window.unstick();
        });
      if (cell.retry) {
        const failed = failedAt(page, cell.retry);
        await expect(failed).toContainText(REASON.what);
        await expect(failed).toContainText(REASON.action);
        const again = failed.getByRole("button", { name: "再试一次" });
        // 点了就真的再问；还是没读成，话和按钮都还在。
        const before = await asked(page, row.read);
        await again.click();
        await expect.poll(() => asked(page, row.read)).toBeGreaterThan(before);
        await settle(page);
        await check(page, cell);
        await clear();
        await again.click();
      } else {
        await expect(page.locator(".ai7-failed")).toHaveCount(0);
        await clear();
        // 有几条读不出来的，重试也还是读不出来，等它变了自己重读。
        if (situation !== "还没回来") await change();
      }
      if (!later) await row.opens?.(page);
      await check(page, row.fine);
      await expect(page.locator(".ai7-failed")).toHaveCount(0);
    });
  }
}

for (const row of ROWS) {
  const missing = SITUATIONS.filter((one) => !row.cells[one]);
  if (missing.length === 0) continue;
  test(`${row.name}：没有写的那几格，确实没有这种情形`, () => {
    if (row.go && row.read === "tasks.page/needs_editor") {
      // 后面几页不读，说法在“停着的任务”那一行核过。
      expect(missing).toEqual(["第二页以后没读成"]);
      return;
    }
    expect(missing).toEqual(["有几条读不出来", "第二页以后没读成"]);
    if (row.read === "marks.counts") {
      // 契约里没有它的样例应答，照类型核：不分页，也没有读不出来的单子。
      const single: Extract<
        keyof MarkCounts,
        "next" | "unreadable"
      > extends never
        ? true
        : false = true;
      expect(single).toBe(true);
      return;
    }
    const which = {
      "tasks.one": "done",
      "brief.read": "nothing_written",
      "tasks.preview": "review_again",
      "review.schemes": "house",
      "coverage.book": "read",
      "findings.counts": "some",
    }[row.read]!;
    const answer = sample<object>(row.read, which);
    expect(answer).not.toHaveProperty("unreadable");
    expect(answer).not.toHaveProperty("next");
  });
}
