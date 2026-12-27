// 挑一本书。规范资料页和设置页的请求明细都用它。

import { useLayoutEffect, useState } from "preact/hooks";
import type { BookSummary } from "../../generated/BookSummary";
import type { Cursor } from "../../generated/Cursor";
import type { Page } from "../../generated/Page";
import { useRead } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { RECENT_BOOKS } from "../../shell/recentBooks";

type Got = Pick<Page<BookSummary>, "items" | "next">;

/** 所有的书，一页页接着读完。`reading` 要摆在页面上，读靠它。 */
export function useBooks() {
  const [pages, setPages] = useState<Record<string, Got>>({});
  const books: BookSummary[] = [];
  // 顺着游标接：书目变了以后，接不上的旧页自然不算数。
  let last: Got | undefined;
  for (let at = pages[""]; at; at = at.next ? pages[at.next] : undefined) {
    books.push(...at.items);
    last = at;
  }
  return {
    books,
    read: !!pages[""],
    /** 接到了最后一页。没接到时，书目里没有的书不见得是没有了。 */
    all: last?.next === null,
    reading: (
      <BookPage
        after={null}
        got={(key, page) => setPages((all) => ({ ...all, [key]: page }))}
      />
    ),
  };
}

function BookPage({
  after,
  got,
}: {
  after: Cursor | null;
  got: (key: string, page: Got) => void;
}) {
  const op = { ...RECENT_BOOKS, params: { ...RECENT_BOOKS.params, after } };
  const { value, error } = useRead(op);
  useLayoutEffect(() => {
    if (value) got(after ?? "", value);
  }, [value]);
  return (
    <>
      {error && <ReadFailed op={op} error={error} />}
      {value?.next && <BookPage after={value.next} got={got} />}
    </>
  );
}
