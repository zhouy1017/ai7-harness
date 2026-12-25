import { useApp, useRead } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { RECENT_BOOKS } from "../../shell/recentBooks";

/** 书库。现在只有一页书目，点一本打开；搜索、作者责编、恢复和合并由 T-206 做。 */
export function LibraryPage() {
  const app = useApp();
  const op = RECENT_BOOKS;
  const { value, error } = useRead(op);
  return (
    <div class="ai7-sheet">
      <button
        type="button"
        class="primary"
        onClick={() => app.go({ page: "import" })}
      >
        导入新书
      </button>
      {error && <ReadFailed op={op} error={error} />}
      {value?.items.length === 0 && <p>还没有书。</p>}
      <ul class="ai7-books">
        {value?.items.map((book) => (
          <li key={book.id}>
            <button type="button" onClick={() => app.open(book)}>
              {book.info.title}
            </button>
            <small>{book.authors.join("、")}</small>
          </li>
        ))}
      </ul>
    </div>
  );
}
