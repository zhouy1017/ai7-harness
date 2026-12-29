// 现在用的审阅标准、依据和是谁定的。AI7 定的已经生效，不用确认；改过以后以编辑的为准。

import { useId, useState } from "preact/hooks";
import type { BookSummary } from "../../generated/BookSummary";
import type { Level } from "../../generated/Level";
import type { ReviewStandard } from "../../generated/ReviewStandard";
import type { Standard } from "../../generated/Standard";
import type { StandardPart } from "../../generated/StandardPart";
import { useApp, useRead } from "../../shell/context";
import type { Held } from "../../shell/held";
import { useStore } from "../../shell/store";
import type { Seen } from "../library/sheet";
import type { BookDesk } from "./desk";
import { LEVELS } from "./words";

export function StandardPanel({
  book,
  desk,
  seen,
}: {
  book: BookSummary;
  desk: BookDesk;
  seen: Seen<ReviewStandard | null>;
}) {
  const app = useApp();
  const ready = useStore(app.link).state === "ready";
  const busy = useStore(desk.busy) || !ready;
  const [asking, setAsking] = useState(false);
  const [, redraw] = useState({});
  const { value: standard } = seen;
  const set = (next: ReviewStandard | null, done?: () => void) =>
    desk.setStandard(seen, next, done);
  // 编辑动过哪一份，那一份就是编辑定的。
  const edited = (one: Standard, change: Partial<Standard>): Standard => ({
    ...one,
    ...change,
    set_by: "editor",
  });
  const byEditor =
    !!standard &&
    [standard.book, ...standard.parts.map((one) => one.standard)].some(
      (one) => one.set_by === "editor",
    );

  return (
    <section class="ai7-set" aria-label="审阅标准">
      <h2>审阅标准</h2>
      {desk.strayWords(standard).map((word, nth) => (
        <Stray key={nth} word={word} onDrop={() => redraw({})} />
      ))}
      {!standard && (
        <>
          <p>还没有定。开始审阅时 AI7 会自己判断并直接用上，不用你确认。</p>
          <p>想自己定，点一档：</p>
          {(Object.keys(LEVELS) as Level[]).map((level) => (
            <button
              key={level}
              type="button"
              disabled={busy}
              onClick={() =>
                void set({
                  book: {
                    level,
                    allowed: [],
                    strict: [],
                    basis: [],
                    set_by: "editor",
                  },
                  parts: [],
                })
              }
            >
              {LEVELS[level]}
            </button>
          ))}
        </>
      )}
      {standard && (
        <>
          <p>改了以后，按旧标准提的问题会注明；要不要重审由你决定。</p>
          <One
            title="全书"
            book={book}
            standard={standard.book}
            word={desk.word(undefined)}
            busy={busy}
            change={(change, done) =>
              set({ ...standard, book: edited(standard.book, change) }, done)
            }
          />
          {standard.parts.map(({ part, standard: one }, index) => (
            <One
              key={JSON.stringify(part)}
              title={<PartName book={book} part={part} />}
              book={book}
              standard={one}
              word={desk.word(part)}
              busy={busy}
              change={(change, done) =>
                set(
                  {
                    ...standard,
                    parts: standard.parts.map((old, at) =>
                      at === index
                        ? { part, standard: edited(one, change) }
                        : old,
                    ),
                  },
                  done,
                )
              }
            />
          ))}
          {byEditor && !asking && (
            <button type="button" onClick={() => setAsking(true)}>
              不用我定的，下次审阅让 AI7 重新判断
            </button>
          )}
          {byEditor && asking && (
            <div class="ai7-panel">
              <p>
                你定的几档和容许的写法都会去掉，要恢复得重新定一遍。确定不用了？
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => void set(null, () => setAsking(false))}
              >
                不用我定的
              </button>
              <button type="button" onClick={() => setAsking(false)}>
                还照我定的
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** 填到一半，要加的那一处没有了：别处去掉的，或者交“不用我定的”以后才填的。 */
function Stray({ word, onDrop }: { word: Held<string>; onDrop: () => void }) {
  return (
    <p role="alert">
      现在的审阅标准里没有要容许“{word.value?.trim()}”的那一处了，没有加上。
      <button
        type="button"
        onClick={() => {
          word.set(undefined);
          onDrop();
        }}
      >
        不要了
      </button>
    </p>
  );
}

function PartName({ book, part }: { book: BookSummary; part: StandardPart }) {
  const { value } = useRead(
    part.part === "chapters"
      ? {
          name: "manuscript.outline",
          params: { manuscript: book.manuscript, after: null },
        }
      : undefined,
  );
  if (part.part === "quotations") return <>引文</>;
  if (part.part === "verse") return <>诗词</>;
  const titles = part.chapters.flatMap(
    (chapter) =>
      value?.items.find((one) => one.chapter === chapter)?.title ?? [],
  );
  return titles.length === part.chapters.length ? (
    <>{titles.join("、")}</>
  ) : (
    <>指定的 {part.chapters.length} 章</>
  );
}

function One({
  title,
  book,
  standard,
  word: held,
  busy,
  change,
}: {
  title: preact.ComponentChildren;
  book: BookSummary;
  standard: Standard;
  /** 正要加的那种写法。 */
  word: Held<string>;
  busy: boolean;
  change: (next: Partial<Standard>, done?: () => void) => unknown;
}) {
  const app = useApp();
  const word = useStore(held) ?? "";
  const name = useId();
  const { level, allowed, strict, basis, set_by } = standard;
  return (
    <fieldset class="ai7-panel">
      <legend>
        {title} · {set_by === "ai7" ? "AI7 定的" : "你定的"}
      </legend>
      <div role="radiogroup" aria-label="规范程度">
        {(Object.keys(LEVELS) as Level[]).map((one) => (
          <label key={one}>
            <input
              type="radio"
              name={name}
              checked={one === level}
              disabled={busy}
              onClick={(event) => {
                // 照读到的摆：存上了才跟着变。
                event.preventDefault();
                if (one !== level) void change({ level: one });
              }}
            />
            {LEVELS[one]}
          </label>
        ))}
      </div>
      <p>容许的写法：{!allowed.length && "没有"}</p>
      <ul class="ai7-rows">
        {allowed.map((one, index) => (
          <li key={index}>
            {one}{" "}
            <button
              type="button"
              disabled={busy}
              aria-label={`删去“${one}”`}
              onClick={() =>
                void change({
                  allowed: allowed.filter((_, at) => at !== index),
                })
              }
            >
              删去
            </button>
          </li>
        ))}
      </ul>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const next = word.trim();
          if (!next || allowed.includes(next)) return;
          // 存的途中接着打的字留着。
          void change({ allowed: [...allowed, next] }, () => {
            if (held.value === word) held.stored();
          });
        }}
      >
        <label>
          再容许一种写法
          <input
            value={word}
            onInput={(event) => held.set(event.currentTarget.value)}
          />
        </label>
        <button type="submit" disabled={busy || !word.trim()}>
          加上
        </button>
      </form>
      {!!strict.length && <p>从严的项：{strict.join("、")}</p>}
      {!!basis.length && (
        <>
          <p>{set_by === "ai7" ? "依据：" : "AI7 当时的依据："}</p>
          <ul class="ai7-rows">
            {basis.map(({ says, seen }, index) => (
              <li key={index}>
                {says}
                {seen && (
                  <>
                    <blockquote>{seen.quote}</blockquote>
                    <button
                      type="button"
                      onClick={() =>
                        void app.showPlace(book.id, seen.at, seen.quote)
                      }
                    >
                      看原文
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </fieldset>
  );
}
