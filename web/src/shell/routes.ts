import type { FunctionComponent } from "preact";
import type { BookId } from "../generated/BookId";
import type { DocumentId } from "../generated/DocumentId";
import type { TaskId } from "../generated/TaskId";
import { DeliveryPage } from "../pages/delivery";
import { ImportPage } from "../pages/import";
import { LibraryPage } from "../pages/library";
import { ManuscriptPage } from "../pages/manuscript";
import type { Session } from "../pages/manuscript/session";
import { SettingsPage } from "../pages/settings";
import type { App } from "./app";
import { Soon } from "./pieces";

// 页面登记表。界面分两层：全局的入口在左边，书内的工作区在书名旁边（ADR 0026 第 1 条）。
//
// 标记栏（features/marks）、稿次与版本（pages/versions）和提问（features/ask）不是单独的页：
// 它们在稿件页的右栏里，见 pages/manuscript。
//
// 标着 `unfinished` 的是第三、第四阶段的页：还没有全做好，导航里不列，打开书也不会到那里，免得编辑点到
// 做不了事的地方。用例里照样 `app.go` 直接去，或者打开 `app.showsUnfinished`。一页连同它的服务都好了，去掉标记。

export type GlobalPage =
  | "library"
  | "import"
  | "tasks"
  | "knowledge"
  | "skills"
  | "series"
  | "learning"
  | "settings"
  | "appearance"
  | "developer"
  | "help";
export type BookPage =
  | "manuscript"
  | "review"
  | "factcheck"
  | "documents"
  | "returned"
  | "delivery"
  | "workspace"
  | "book-settings";
/**
 * `turn` 是从头来过几次，变了就重新装一页。
 *
 * `task`、`document` 是从别处过来时要看哪一个。一页只装一次，后来的不会再交给它：
 * 任务页、文档页自己看着 `app.route`，变了就翻到那一个。
 *
 * `version` 是那一篇的第几版，空的是最新一版：写着第几版的卡片，点开就是第几版。
 */
export type Route =
  { page: GlobalPage; turn?: number; task?: TaskId } | BookRoute;
export type BookRoute = {
  page: BookPage;
  book: BookId;
  document?: DocumentId;
  version?: number;
};

/** 书内的页都收下这本书的稿件。 */
export type BookPageProps = { session: Session };

interface Entry<Props> {
  title: string;
  Page: FunctionComponent<Props>;
  /** 还没有做好，不摆出来。 */
  unfinished?: boolean;
}

/** 各页目录里的 `index.tsx` 交出了什么。 */
type Made = Record<
  string,
  {
    Page?: FunctionComponent<never>;
    /**
     * 把本机留着、没交上的草稿接着交上去。写了这个的，软件接上服务、书库打得开了就叫一次，编辑没去过
     * 那一页也叫。以后断开再接上，由那一页自己管。
     */
    resend?: (app: App) => void;
  }
>;

/** `pages/` 下写了的都在这里。不点名：点错了名字，那一页一直是空的，也没有人知道。 */
export const MADE: Made = import.meta.glob("../pages/*/index.tsx", {
  eager: true,
});

interface Registry {
  global: Record<
    GlobalPage,
    Entry<object> & { /** 归在哪个入口下面。 */ under?: GlobalPage }
  >;
  book: Record<BookPage, Entry<BookPageProps> & { under?: BookPage }>;
}

/**
 * 登记表。标着 `unfinished` 的各页在自己的目录里做，`index.tsx` 交出 `Page` 就接上了，不用来改这里；
 * 目录还没有的先空着。
 */
export function pagesIn(made: Made): Registry {
  function at<Props>(folder: string): FunctionComponent<Props> {
    const found = made[`../pages/${folder}/index.tsx`];
    if (!found) return Soon;
    if (!found.Page) throw new Error(`pages/${folder}/index.tsx 没有交出 Page`);
    return found.Page as FunctionComponent<Props>;
  }
  const unfinished = true;
  return {
    global: {
      library: { title: "书库", Page: LibraryPage },
      import: { title: "导入新书", Page: ImportPage, under: "library" },
      knowledge: { title: "规范资料", Page: at("knowledge"), unfinished },
      skills: {
        title: "技能",
        Page: at("skills"),
        under: "knowledge",
        unfinished,
      },
      series: {
        title: "书系",
        Page: at("series"),
        under: "library",
        unfinished,
      },
      learning: {
        title: "学习",
        Page: at("learning"),
        under: "knowledge",
        unfinished,
      },
      tasks: { title: "任务", Page: at("tasks"), unfinished },
      settings: { title: "设置", Page: SettingsPage },
      appearance: {
        title: "外观",
        Page: at("appearance"),
        under: "settings",
        unfinished,
      },
      developer: {
        title: "开发者",
        Page: at("developer"),
        under: "settings",
        unfinished,
      },
      help: { title: "帮助", Page: at("help"), under: "settings", unfinished },
    },
    book: {
      manuscript: { title: "稿件", Page: ManuscriptPage },
      review: { title: "审阅", Page: at("review"), unfinished },
      factcheck: {
        title: "联网核查",
        Page: at("factcheck"),
        under: "review",
        unfinished,
      },
      documents: { title: "文档", Page: at("documents"), unfinished },
      returned: {
        title: "返稿",
        Page: at("returned"),
        under: "review",
        unfinished,
      },
      delivery: { title: "交付", Page: DeliveryPage },
      workspace: { title: "对话与专项", Page: at("workspace"), unfinished },
      "book-settings": {
        title: "本书设置",
        Page: at("book-settings"),
        unfinished,
      },
    },
  };
}

export const { global: GLOBAL_PAGES, book: BOOK_PAGES } = pagesIn(MADE);

export const keyOf = (route: Route): string =>
  "book" in route ? `${route.book}/${route.page}` : route.page;

/** 哪几页有草稿要补交，见 `Made` 的 `resend`。 */
export function pagesToResend(): [
  name: string,
  { unfinished?: boolean; resend: (app: App) => void },
][] {
  const all = { ...GLOBAL_PAGES, ...BOOK_PAGES };
  return Object.entries(all).flatMap(([name, { unfinished = false }]) => {
    const resend = MADE[`../pages/${name}/index.tsx`]?.resend;
    return resend ? [[name, { unfinished, resend }]] : [];
  });
}
