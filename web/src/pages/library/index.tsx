// 书库：找书、书目和作者责编、删掉和找回、新建、从备份恢复与合并。

import { useState } from "preact/hooks";
import type { BookId } from "../../generated/BookId";
import type { BookSummary } from "../../generated/BookSummary";
import { LegacyOffer } from "../../features/data";
import { useApp, useRead } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { useStore } from "../../shell/store";
import { ImportPage } from "../import";
import { Book, NewBook } from "./book";
import { libraryDesk, lookUp, type View } from "./desk";
import { Find } from "./find";
import "./library.css";
import { booksOp, Pages, type Query } from "./list";
import { Package } from "./package";
import { WhyShut } from "./shut";
import { useSureWrite } from "./sureWrite";
import { Unlisted } from "./unlisted";
import { STAGES, when } from "./words";

const ALL: Query = {
  search: null,
  filter: { author: null, editor: null, series: null },
  order: "recent",
  shelf: "in_use",
};

export function LibraryPage() {
  const app = useApp();
  const desk = libraryDesk(app);
  useState(() => desk.arrive());
  const view = useStore(desk.view);
  const [query, setQuery] = useState(ALL);
  const go = (next: View): void => desk.show(next);
  const back = (): void => go({ at: "list" });

  // 书库打不开时，这一页的事一件都做不成，按钮不摆出来。填着的在 `desk` 里，打得开了还在。
  // 换过服务、还没说准的不算：手里的是上一个服务说的。
  const judged = useStore(app.operations.judged);
  const shut = useStore(app.operations.system)?.data === "unavailable";
  if (judged && shut) {
    return (
      <div class="ai7-sheet ai7-library">
        <WhyShut cannot="书库现在打不开，导入、新建、恢复和合并都做不了。" />
      </div>
    );
  }

  return (
    <div class="ai7-sheet ai7-library">
      {view.at === "new" && <NewBook form={desk.fresh} onCancel={back} />}
      {view.at === "book" && (
        <Book
          key={view.book}
          form={desk.form(view.book)}
          onImport={() => go({ at: "import", book: view.book })}
          onBack={back}
        />
      )}
      {view.at === "import" && <Into book={view.book} onBack={back} />}
      {view.at === "package" && <Package onBack={() => desk.leavePackage()} />}
      {view.at === "list" && (
        <>
          <Unlisted />
          <p>
            <button
              type="button"
              class="primary"
              onClick={() => app.go({ page: "import" })}
            >
              导入新书
            </button>{" "}
            <button type="button" onClick={() => go({ at: "new" })}>
              新建一本书
            </button>{" "}
            <button type="button" onClick={() => go({ at: "package" })}>
              从备份恢复或合并
            </button>
          </p>
          <Books
            query={query}
            onQuery={setQuery}
            onBook={(book) => go({ at: "book", book })}
            onImport={(book) => go({ at: "import", book })}
          />
        </>
      )}
    </div>
  );
}

function Books({
  query,
  onQuery,
  onBook,
  onImport,
}: {
  query: Query;
  onQuery: (query: Query) => void;
  onBook: (book: BookId) => void;
  onImport: (book: BookId) => void;
}) {
  const app = useApp();
  const removed = query.shelf === "removed";
  const narrowed =
    !!query.search?.trim() ||
    Object.values(query.filter).some((one) => one !== null);
  const op = booksOp(query);
  // 只为知道书库是不是空的；和下面列表要的是同一份，只问一次。
  const { value, version } = useRead(op);

  const sure = useSureWrite();
  const bringBack = async (book: BookSummary): Promise<void> => {
    const params = { base: version!, book: book.id, shelf: "in_use" } as const;
    const catalog = () => app.cache.changed("catalog");
    await sure.write(
      { name: "library.shelve_book", params },
      {
        done: catalog,
        check: async () => {
          const there = await lookUp(app, book.id);
          return () => {
            catalog();
            if (there) return;
            app.tell(
              `《${book.info.title}》没有找回来。还要找回，就在删掉的书里再点一次“找回来”。`,
            );
          };
        },
        failed: (caught) => app.fail(caught, { refresh_compare: catalog }),
        doubt: `还不知道《${book.info.title}》找回来了没有。可能已经找回来了，也可能没有。点“查一下结果”，只去看，不会再做。`,
        unsure: `还不知道《${book.info.title}》找回来了没有。看看书库里有没有它。`,
      },
    );
  };

  const row = (book: BookSummary) => {
    const empty = book.paragraphs === 0;
    const { title, stage, volume } = book.info;
    return (
      <li key={book.id}>
        <div>
          {removed ? (
            <b>{title}</b>
          ) : (
            <button
              type="button"
              class="ai7-title"
              onClick={() => (empty ? onBook(book.id) : app.open(book))}
            >
              {title}
            </button>
          )}
          <small>
            {[
              book.authors.length && `作者 ${book.authors.join("、")}`,
              book.editors.length && `责编 ${book.editors.join("、")}`,
              book.series_name &&
                `${book.series_name}${volume ? ` 第 ${volume} 册` : ""}`,
              empty ? "还没有稿件" : stage && STAGES[stage],
              book.touched_at && `${when(book.touched_at)} 处理过`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </small>
        </div>
        {removed ? (
          <button
            type="button"
            aria-label={`找回《${title}》`}
            onClick={() => void bringBack(book)}
          >
            找回来
          </button>
        ) : (
          <>
            {empty && (
              <button
                type="button"
                class="primary"
                onClick={() => onImport(book.id)}
              >
                导入稿件
              </button>
            )}
            <button
              type="button"
              aria-label={`《${title}》的书目`}
              onClick={() => onBook(book.id)}
            >
              书目
            </button>
          </>
        )}
      </li>
    );
  };

  const nothing =
    !narrowed && !removed && value?.items.length === 0 && !value.next;
  return (
    <>
      {!nothing && <Find query={query} onChange={onQuery} />}
      <p>
        <button
          type="button"
          onClick={() =>
            onQuery({ ...ALL, shelf: removed ? "in_use" : "removed" })
          }
        >
          {removed ? "回到在用的书" : "看删掉的书"}
        </button>
      </p>
      <ul class="ai7-books">
        <Pages
          key={JSON.stringify(query)}
          op={op}
          render={(items) => items.map(row)}
          empty={
            <li>
              {narrowed
                ? "没有找到符合的书。"
                : removed
                  ? "没有删掉的书。"
                  : "还没有书。"}
            </li>
          }
        />
      </ul>
      {nothing && <LegacyOffer />}
    </>
  );
}

/** 把稿件导进一本已经建好的书。 */
function Into({ book, onBack }: { book: BookId; onBack: () => void }) {
  const op = { name: "library.book", params: { book } } as const;
  const { value, error } = useRead(op);
  /** 头一次读到时的样子：导完以后书变了，这一页还要接着说结果。 */
  const [first, setFirst] = useState<BookSummary>();
  if (value && !first) setFirst(value.summary);
  return (
    <>
      <button type="button" onClick={onBack}>
        返回书库
      </button>
      {error && !first && <ReadFailed op={op} error={error} />}
      {first && first.paragraphs === 0 && (
        <ImportPage into={first} key={first.id} onOtherBook={onBack} />
      )}
      {first && first.paragraphs !== 0 && (
        <p>
          《{first.info.title}》已经有稿件了。{" "}
          <button type="button" onClick={onBack}>
            重新选一本
          </button>
        </p>
      )}
    </>
  );
}
