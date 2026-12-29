// 规范资料：本书简报、现在用的审阅标准、本书规则。本社和书系两层以后再加。

import { useState } from "preact/hooks";
import type { BookId } from "../../generated/BookId";
import type { BookSummary } from "../../generated/BookSummary";
import { ShownContext, useApp, useShown } from "../../shell/context";
import { useStore } from "../../shell/store";
import { useBooks } from "./books";
import { BriefPart } from "./brief";
import { knowledgeDesk } from "./desk";
import "./knowledge.css";
import { Rules } from "./rules";

export function Page() {
  const app = useApp();
  const shown = useShown();
  useStore(app.route);
  const { books, read, all, reading } = useBooks();
  // 摆哪本书，定下来就记住书号，书目怎么重排都不换。页面收着的时候编辑打开过哪本，换成哪本。
  const desk = knowledgeDesk(app);
  const pick = useStore(desk.pick);
  const setPick = (book: BookId) => desk.pick.set(book);
  const current = app.current?.book.value.id;
  if (!shown && current && current !== pick) setPick(current);
  // 看过的书都留着：换回去时，没存的字还在。连摘要一起记，书目分页接着读的途中也摆得出来。
  const [seen, setSeen] = useState<BookSummary[]>([]);
  const listed = (id: BookId) => books.find((one) => one.id === id);
  const find = (id: BookId) =>
    listed(id) ??
    app.session(id)?.book.value ??
    seen.find((one) => one.id === id);
  // 还没定过，或者整个书目读完了、也没开着：这本是没有了。
  const gone = pick && all && !listed(pick) && !app.session(pick);
  if (books[0] && (!pick || gone)) setPick(books[0].id);
  const book = pick && find(pick);
  if (book && !seen.some((one) => one.id === book.id)) setSeen([...seen, book]);
  const choices = book && !listed(book.id) ? [...books, book] : books;

  return (
    <div class="ai7-sheet ai7-knowledge">
      {reading}
      {!book && (!read || !all) && <p>正在读书目…</p>}
      {!book && all && !books.length && <p>书库里还没有书。</p>}
      {book && (
        <label class="ai7-set">
          哪一本书
          <select
            value={book.id}
            onChange={(event) => setPick(event.currentTarget.value as BookId)}
          >
            {choices.map((one) => (
              <option key={one.id} value={one.id}>
                {one.info.title}
              </option>
            ))}
          </select>
        </label>
      )}
      {seen.map((kept) => {
        const one = find(kept.id)!;
        return (
          <ShownContext.Provider
            key={one.id}
            value={shown && one.id === book?.id}
          >
            <div hidden={one.id !== book?.id}>
              <BriefPart book={one} />
              <Rules book={one} />
            </div>
          </ShownContext.Provider>
        );
      })}
    </div>
  );
}
