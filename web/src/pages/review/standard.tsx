// 按什么标准审、为什么。可点开改；不弹窗，也不挡着任何事。

import { useState } from "preact/hooks";
import type { BriefNow } from "../../generated/BriefNow";
import type { Level } from "../../generated/Level";
import type { ReviewStandard } from "../../generated/ReviewStandard";
import type { TaskSummary } from "../../generated/TaskSummary";
import { useStore } from "../../shell/store";
import type { Session } from "../manuscript/session";
import type { Act } from "./act";
import { type Got, inHand, useGot } from "./reads";
import { Say } from "./say";
import { LEVELS } from "./words";

/**
 * 现在的标准在简报里。简报读到了、写着“还没有定”，才去看这个任务开工时记下的那一份，并且说明是这一次的：
 * 简报没读到时拿它顶上，编辑会把旧的当成现在的。
 *
 * 只在要写的那一份核对过时才能存：交的版本号和原样带回去的几项，都要是编辑正看着的。
 */
export function StandardRow({
  session,
  brief,
  task,
  act,
}: {
  session: Session;
  brief: Got<BriefNow>;
  task: TaskSummary | undefined;
  act: Act;
}) {
  const { manuscript } = useStore(session.book);
  const [open, setOpen] = useState(false);
  const [level, setLevel] = useState<Level>();
  const now = inHand(brief);
  const own = now?.value.brief.standard;
  const unset = !!now && !own;
  const detail = useGot(
    unset && task
      ? {
          name: "tasks.one",
          params: { book: task.book, task: task.task },
        }
      : undefined,
  );
  const asked = unset && task ? detail : undefined;
  const then = asked && inHand(asked)?.value.standard;
  const standard = own ?? then ?? null;
  // 标准是哪一份还说不上来时，不摆这一行。
  const known = !!now && (!asked || !!inHand(asked));
  const base =
    brief.state === "sure" && (!asked || asked.state === "sure")
      ? brief.version
      : undefined;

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
      },
    );
  };
  const book = standard?.book;
  const chosen = level ?? book?.level ?? "light";
  const locked = base === undefined || act.state !== "idle";
  const which =
    book &&
    `${LEVELS[book.level]}（${book.set_by === "editor" ? "你定的" : "AI7 判断的"}）${
      book.basis[0] ? `，因为：${book.basis[0].says}` : ""
    }`;
  const line = !which
    ? "审阅标准还没有定下来，开工以后先定。"
    : own
      ? `审阅标准：${which}`
      : `审阅标准：这一次照的是${which.replace(/。?$/, "。")}以后的还没有定，下次开工先定。`;
  return (
    <div class="ai7-standard">
      <Say got={brief} of="brief" />
      {asked && <Say got={asked} of="detail" />}
      {known && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {line}
        </button>
      )}
      {known && open && (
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
              value={chosen}
              disabled={act.state !== "idle"}
              onChange={(event) => setLevel(event.currentTarget.value as Level)}
            >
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
          {own?.book.set_by === "editor" && (
            <button type="button" disabled={locked} onClick={() => save(null)}>
              不用我定的，下次由 AI7 判断
            </button>
          )}
          {base === undefined && (
            <p>现在的标准还没有核对成，先不能存。上面再试一次，选好的还在。</p>
          )}
          <p class="ai7-faint">已经查出来的不会改，只影响以后的判断。</p>
        </form>
      )}
    </div>
  );
}
