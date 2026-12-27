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
import { Soon } from "./pieces";

// 页面登记表。界面分两层：全局的入口在左边，书内的工作区在书名旁边（ADR 0026 第 1 条）。
//
// 标记栏（features/marks）、稿次与版本（pages/versions）和提问（features/ask）不是单独的页：
// 它们在稿件页的右栏里，见 pages/manuscript。后面几段的页，做的时候再加进来。
//
// 标着 `unfinished` 的是第三阶段的四页：还没有全做好，导航里不列，打开书也不会到那里，免得编辑点到
// 做不了事的地方。用例里照样 `app.go` 直接去，或者打开 `app.showsUnfinished`。四页连同服务都好了，去掉标记。

export type GlobalPage =
  "library" | "import" | "tasks" | "knowledge" | "settings";
export type BookPage = "manuscript" | "review" | "documents" | "delivery";
/**
 * `turn` 是从头来过几次，变了就重新装一页。
 *
 * `task`、`document` 是从别处过来时要看哪一个。一页只装一次，后来的不会再交给它：
 * 任务页、文档页自己看着 `app.route`，变了就翻到那一个。
 */
export type Route =
  { page: GlobalPage; turn?: number; task?: TaskId } | BookRoute;
export type BookRoute = {
  page: BookPage;
  book: BookId;
  document?: DocumentId;
};

/** 书内的页都收下这本书的稿件。 */
export type BookPageProps = { session: Session };

interface Entry<Props> {
  title: string;
  Page: FunctionComponent<Props>;
  /** 还没有做好，不摆出来。 */
  unfinished?: boolean;
}

/** 这四页各在自己的目录里做，`index.tsx` 交出 `Page` 就接上了，不用来改这里。 */
const MADE = import.meta.glob<{ Page?: FunctionComponent<never> }>(
  "../pages/{tasks,review,documents,knowledge}/index.tsx",
  { eager: true },
);

function madeAt<Props>(folder: string): FunctionComponent<Props> {
  const made = MADE[`../pages/${folder}/index.tsx`];
  if (!made) return Soon;
  if (!made.Page) throw new Error(`pages/${folder}/index.tsx 没有交出 Page`);
  return made.Page as FunctionComponent<Props>;
}

export const GLOBAL_PAGES: Record<
  GlobalPage,
  Entry<object> & { /** 归在哪个入口下面。 */ under?: GlobalPage }
> = {
  library: { title: "书库", Page: LibraryPage },
  import: { title: "导入新书", Page: ImportPage, under: "library" },
  tasks: { title: "任务", Page: madeAt("tasks"), unfinished: true },
  knowledge: { title: "规范资料", Page: madeAt("knowledge"), unfinished: true },
  settings: { title: "设置", Page: SettingsPage },
};

export const BOOK_PAGES: Record<BookPage, Entry<BookPageProps>> = {
  manuscript: { title: "稿件", Page: ManuscriptPage },
  review: { title: "审阅", Page: madeAt("review"), unfinished: true },
  documents: { title: "文档", Page: madeAt("documents"), unfinished: true },
  delivery: { title: "交付", Page: DeliveryPage },
};

export const keyOf = (route: Route): string =>
  "book" in route ? `${route.book}/${route.page}` : route.page;
