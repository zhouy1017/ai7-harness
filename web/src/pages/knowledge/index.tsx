// 规范资料：本书简报、现在用的审阅标准、本书规则。本社和书系两层以后再加。

import { useState } from "preact/hooks";
import type { BookId } from "../../generated/BookId";
import { ShownContext, useApp, useShown } from "../../shell/context";
import { useBooks } from "./books";
import { BriefPart } from "./brief";
import "./knowledge.css";
import { Rules } from "./rules";

export function Page() {
  const app = useApp();
  const shown = useShown();
  const { books, read, reading } = useBooks();
  // 正开着的那本书。回到这一页时它换了，跟着换过去。
  const current = app.current?.book.value.id;
  const [pick, setPick] = useState({ current, book: current });
  if (shown && pick.current !== current) setPick({ current, book: current });
  const book = books.find((one) => one.id === pick.book) ?? books[0];
  // 看过的书都留着：换回去时，没存的字还在。
  const [seen, setSeen] = useState<BookId[]>([]);
  if (book && !seen.includes(book.id)) setSeen([...seen, book.id]);

  return (
    <div class="ai7-sheet ai7-knowledge">
      {reading}
      {!read && <p>正在读书目…</p>}
      {read && !book && <p>书库里还没有书。</p>}
      {book && (
        <label class="ai7-set">
          哪一本书
          <select
            value={book.id}
            onChange={(event) =>
              setPick({
                current,
                book: event.currentTarget.value as BookId,
              })
            }
          >
            {books.map((one) => (
              <option key={one.id} value={one.id}>
                {one.info.title}
              </option>
            ))}
          </select>
        </label>
      )}
      {books
        .filter((one) => seen.includes(one.id))
        .map((one) => (
          <ShownContext.Provider
            key={one.id}
            value={shown && one.id === book?.id}
          >
            <div hidden={one.id !== book?.id}>
              <BriefPart book={one} />
              <Rules manuscript={one.manuscript} />
            </div>
          </ShownContext.Provider>
        ))}
    </div>
  );
}
