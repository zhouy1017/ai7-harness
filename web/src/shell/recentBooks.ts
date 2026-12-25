import type { ReadOp } from "../generated/ReadOp";

/** 不搜也不筛，最近处理过的在前，第一页。几处要的都是它，写法一样才只问一次。 */
export const RECENT_BOOKS = {
  name: "library.books",
  params: {
    search: null,
    filter: { author: null, editor: null, series: null },
    order: "recent",
    shelf: "in_use",
    after: null,
  },
} satisfies ReadOp;
