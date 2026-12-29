import { useEffect, useRef, useState } from "preact/hooks";
import type { BookId } from "../../generated/BookId";
import type { ReadBooks } from "../../generated/ReadBooks";
import type { TaskId } from "../../generated/TaskId";
import type { UsageTotal } from "../../generated/UsageTotal";
import { useApp, useRead } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { useWhole } from "../versions/reading";
import { USAGE } from "./words";

const number = (value: number) => value.toLocaleString("zh-CN");

function amount({ kind, sum, unreported }: UsageTotal): string {
  // 没有报过的不写 0，也不换算成钱。
  if (sum === null) return "未知";
  const text =
    kind === "elapsed_ms"
      ? sum < 1000
        ? "不到 1 秒"
        : `${number(Math.round(sum / 1000))} 秒`
      : number(sum);
  return unreported
    ? `${text}（另有 ${unreported} 次没有报，没算在里面）`
    : text;
}

/** 一个任务的，或者整本书的用量和防重。只给人看。 */
export function Usage({
  book,
  task,
  step,
}: {
  book: BookId;
  task: TaskId | null;
  /** 任务走到了哪一步。往下走一步，服务只推来那一行，用量要自己去重读。 */
  step?: string;
}) {
  const { cache } = useApp();
  const op = { name: "tasks.usage", params: { book, task } } as const;
  const seen = useRef(step);
  useEffect(() => {
    if (seen.current === step) return;
    seen.current = step;
    cache.check(op);
  }, [step]);
  const { value, error } = useRead(op);
  if (!value) {
    return error ? <ReadFailed op={op} error={error} /> : <p>正在读用量…</p>;
  }
  const { sends, totals, reused, repeats, unsettled } = value;
  return (
    <div class="ai7-usage">
      {error && <p>这是之前读到的，没能核对成新的。</p>}
      <p>发出去 {sends} 次，有了确定的结果。</p>
      {totals.length > 0 && (
        <dl>
          {totals.map((one) => (
            <div key={one.kind}>
              <dt>{USAGE[one.kind]}</dt>
              <dd>{amount(one)}</dd>
            </div>
          ))}
        </dl>
      )}
      <p>直接用了以前的结果，没有再发：{reused} 次。</p>
      <p>拦下的重复：{repeats} 次。</p>
      {unsettled.sends > 0 && (
        <p>
          可能已经计费、还不知道结果的：{unsettled.sends} 次，约发出{" "}
          {number(unsettled.sent_characters)} 字。没有算在上面。
        </p>
      )}
    </div>
  );
}

const ALL_BOOKS: Omit<ReadBooks, "after"> = {
  search: null,
  filter: { author: null, editor: null, series: null },
  order: "title",
  shelf: "in_use",
};

/** 书目的头一页。任务页上别处也看它，只问一次。 */
export const BOOKS = {
  name: "library.books",
  params: { ...ALL_BOOKS, after: null },
} as const;

/** 按书看用量。 */
export function BookUsage() {
  const { client } = useApp();
  const op = BOOKS;
  const { whole, error, again } = useWhole(useRead(op), (after) =>
    client.read({ name: op.name, params: { ...op.params, after } }),
  );
  const [chosen, setChosen] = useState<BookId>();
  const books = whole?.items ?? [];
  const book = books.find(({ id }) => id === chosen)?.id ?? books[0]?.id;
  return (
    <section class="ai7-panel" aria-labelledby="ai7-usage-title">
      <h3 id="ai7-usage-title">用量</h3>
      <p class="ai7-faint">
        只是给你看的。用量不会拦住任何任务，额度由各家服务自己管。
      </p>
      {error && <ReadFailed op={op} error={error} again={again} />}
      {whole && books.length === 0 && <p>书库里还没有书。</p>}
      {book && (
        <>
          <label>
            哪一本书{" "}
            <select
              value={book}
              onChange={(event) =>
                setChosen(event.currentTarget.value as BookId)
              }
            >
              {books.map((one) => (
                <option key={one.id} value={one.id}>
                  《{one.info.title}》
                </option>
              ))}
            </select>
          </label>
          <Usage key={book} book={book} task={null} />
        </>
      )}
    </section>
  );
}
