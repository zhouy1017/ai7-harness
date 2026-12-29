// 按什么标准审、为什么。可点开改；不弹窗，也不挡着任何事。

import { useState } from "preact/hooks";
import type { BriefNow } from "../../generated/BriefNow";
import type { Level } from "../../generated/Level";
import type { ReviewStandard } from "../../generated/ReviewStandard";
import { useStore } from "../../shell/store";
import type { Session } from "../manuscript/session";
import type { Act } from "./act";
import {
  doubted,
  type Got,
  inHand,
  neverReviewed,
  retryable,
  type Review,
  useGot,
} from "./reads";
import { Lasting, Say } from "./say";
import { LEVELS } from "./words";

/**
 * 现在的标准在简报里。简报读到了、写着“还没有定”，才去看这个任务开工时记下的那一份，并且说明是这一次的：
 * 简报没读到时拿它顶上，编辑会把旧的当成现在的。
 *
 * 只在要写的那一份核对过时才能存：交的版本号和原样带回去的几项，都要是编辑正看着的。简报里没有的，要先说得准
 * 是哪个任务、它记了什么，或者说得准没有任务：不然存下去，已经定好的保留、从严和各部分的标准就一声不响地没了。
 */
export function StandardRow({
  session,
  brief,
  reviews,
  act,
}: {
  session: Session;
  brief: Got<BriefNow>;
  reviews: Got<Review>;
  act: Act;
}) {
  const { manuscript } = useStore(session.book);
  const [open, setOpen] = useState(false);
  const [level, setLevel] = useState<Level>();
  const [asking, setAsking] = useState(false);
  const now = inHand(brief);
  const own = now?.value.brief.standard;
  const unset = !!now && !own;
  const task = unset ? inHand(reviews)?.value.task : undefined;
  // 没有任务，或者还不知道有没有，它一直是还没读。
  const detail = useGot(
    task && {
      name: "tasks.one",
      params: { book: task.book, task: task.task },
    },
  );
  /** 定没定过、定的是哪一份，还说不上来。 */
  const unknown = unset && (task ? !inHand(detail) : !neverReviewed(reviews));
  const reading = unknown && (task ? detail : reviews).state === "reading";
  const then = inHand(detail)?.value.standard;
  const standard = own ?? then ?? null;
  // 还在读的先不摆这一行；表单开着的不收，选好的一档和光标都还在。
  const shown = !!now && (!reading || open);
  // 手里有任务的，别处有几条读不出来不挡着：那个重试也没有用，挡住就再也改不了。
  const traced = task
    ? detail.state === "sure" &&
      !retryable(reviews) &&
      !doubted(reviews, "more")
    : reviews.state === "sure";
  const base =
    brief.state === "sure" && (!unset || traced) ? brief.version : undefined;

  const save = (next: ReviewStandard | null) => {
    if (base === undefined) return;
    act.run(
      {
        name: "brief.set_standard",
        params: { manuscript, base, standard: next },
      },
      () => {
        setOpen(false);
        setLevel(undefined);
        setAsking(false);
      },
    );
  };
  const book = standard?.book;
  const chosen = level ?? book?.level ?? "light";
  // 还不知道的时候，不替编辑摆一档。
  const blank = unknown && !level;
  const locked = base === undefined || act.state !== "idle";
  const which =
    book &&
    `${LEVELS[book.level]}（${book.set_by === "editor" ? "你定的" : "AI7 判断的"}）${
      // 编辑自己定的，不拿 AI7 当时的依据当理由。
      book.basis[0] && book.set_by !== "editor"
        ? `，因为：${book.basis[0].says}`
        : ""
    }`;
  const line = unknown
    ? "这一次审阅照的是什么标准，还不知道。"
    : !which
      ? "审阅标准还没有定下来，开工以后先定。"
      : own
        ? `审阅标准：${which}`
        : `审阅标准：这一次照的是${which.replace(/。?$/, "。")}以后的还没有定，下次开工先定。`;
  /** 存不了的时候，怎么才能存。 */
  const locks = () => {
    if ([brief, reviews, detail].some(retryable)) {
      return (
        <p>现在的标准还没有核对成，先不能存。上面再试一次，选好的还在。</p>
      );
    }
    if (!task && doubted(reviews, "lost", "beyond")) {
      return (
        <p>
          看不出以前定没定过标准，先不能存。开始审阅以后会先定标准，那时再改。
        </p>
      );
    }
    return (
      <Lasting>
        <p>现在的标准还在核对，先不能存。读到了就能存，选好的还在。</p>
      </Lasting>
    );
  };
  return (
    <div class="ai7-standard">
      <Say got={brief} of="brief" />
      {(task || reading) && <Say got={detail} of="detail" />}
      {shown && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {line}
        </button>
      )}
      {shown && open && (
        <form
          aria-label="改审阅标准"
          onSubmit={(event) => {
            event.preventDefault();
            save({
              parts: standard?.parts ?? [],
              book: {
                allowed: book?.allowed ?? [],
                strict: book?.strict ?? [],
                basis: book?.basis ?? [],
                level: chosen,
                set_by: "editor",
              },
            });
          }}
        >
          {book && book.basis.length > 0 && (
            <p>{book.set_by === "editor" ? "AI7 当时的依据：" : "依据："}</p>
          )}
          {book && book.basis.length > 0 && (
            <ul>
              {book.basis.map((one) => (
                <li key={one.says}>
                  {one.says}
                  {one.seen && `（稿件里：“${one.seen.quote}”）`}
                </li>
              ))}
            </ul>
          )}
          {book && book.allowed.length > 0 && (
            <p>可以保留：{book.allowed.join("、")}</p>
          )}
          {book && book.strict.length > 0 && (
            <p>从严：{book.strict.join("、")}</p>
          )}
          <label>
            全书照哪一档
            <select
              value={blank ? "" : chosen}
              disabled={act.state !== "idle"}
              onChange={(event) => setLevel(event.currentTarget.value as Level)}
            >
              {blank && <option value="">还不知道</option>}
              {Object.entries(LEVELS).map(([key, word]) => (
                <option key={key} value={key}>
                  {word}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" disabled={locked}>
            存下
          </button>
          {own?.book.set_by === "editor" && !asking && (
            <button
              type="button"
              disabled={locked}
              onClick={() => setAsking(true)}
            >
              不用我定的，下次由 AI7 判断
            </button>
          )}
          {own?.book.set_by === "editor" && asking && (
            <div role="group" aria-label="确认不用我定的">
              你定的几档和可以保留的写法都会去掉，要恢复得重新定一遍。确定不用了？
              <button
                type="button"
                disabled={locked}
                onClick={() => save(null)}
              >
                不用我定的
              </button>
              <button type="button" onClick={() => setAsking(false)}>
                还照我定的
              </button>
            </div>
          )}
          {base === undefined && locks()}
          <p class="ai7-faint">已经查出来的不会改，只影响以后的判断。</p>
        </form>
      )}
    </div>
  );
}
