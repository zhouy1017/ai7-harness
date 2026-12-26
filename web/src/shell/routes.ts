import type { FunctionComponent } from "preact";
import type { BookId } from "../generated/BookId";
import { DeliveryPage } from "../pages/delivery";
import { ImportPage } from "../pages/import";
import { LibraryPage } from "../pages/library";
import { ManuscriptPage } from "../pages/manuscript";
import type { Session } from "../pages/manuscript/session";
import { SettingsPage } from "../pages/settings";

// 页面登记表。界面分两层：全局的入口在左边，书内的工作区在书名旁边（ADR 0026 第 1 条）。
//
// 这里是 R2 的全部页面。标记栏（features/marks）和稿次与版本（pages/versions）不是单独的页：
// 它们在稿件页的右栏里，见 pages/manuscript。规范资料、任务、审阅、文档、对话与专项、本书设置
// 还没有内容，做的时候再加进来，不先摆一个点不动的入口。

export type GlobalPage = "library" | "import" | "settings";
export type BookPage = "manuscript" | "delivery";
export type Route =
  /** `turn` 是从头来过几次，变了就重新装一页。 */
  { page: GlobalPage; turn?: number } | { page: BookPage; book: BookId };

export const GLOBAL_PAGES: Record<
  GlobalPage,
  {
    title: string;
    Page: FunctionComponent;
    /** 归在哪个入口下面。 */ under?: GlobalPage;
  }
> = {
  library: { title: "书库", Page: LibraryPage },
  import: { title: "导入新书", Page: ImportPage, under: "library" },
  settings: { title: "设置", Page: SettingsPage },
};

export const BOOK_PAGES: Record<
  BookPage,
  { title: string; Page: FunctionComponent<{ session: Session }> }
> = {
  manuscript: { title: "稿件", Page: ManuscriptPage },
  delivery: { title: "交付", Page: DeliveryPage },
};

export const keyOf = (route: Route): string =>
  "book" in route ? `${route.book}/${route.page}` : route.page;
