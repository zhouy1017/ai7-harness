// 本书简报和审阅标准。

import type { BookSummary } from "../../generated/BookSummary";
import type { ReadBrief } from "../../generated/ReadBrief";
import { useApp, useKept } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { useStore } from "../../shell/store";
import type { Seen } from "../library/sheet";
import { type BookDesk, type BriefText, knowledgeDesk, textOf } from "./desk";
import { StandardPanel } from "./standard";
import { BRIEF_FIELDS } from "./words";

export function BriefPart({ book }: { book: BookSummary }) {
  const app = useApp();
  const params: ReadBrief = { manuscript: book.manuscript };
  const op = { name: "brief.read", params } as const;
  const { value, version, epoch, error } = useKept(op);
  const desk = knowledgeDesk(app).book(book);
  return (
    <>
      {error && <ReadFailed op={op} error={error} />}
      {!value && !error && <p>正在读简报…</p>}
      {value && (
        <>
          <Words
            desk={desk}
            there={{ value: textOf(value.brief), version, epoch }}
            written={value.saved_at !== null}
          />
          <StandardPanel
            book={book}
            desk={desk}
            seen={{ value: value.brief.standard, version, epoch }}
          />
        </>
      )}
    </>
  );
}

function Words({
  desk: { brief: form },
  there,
  written,
}: {
  desk: BookDesk;
  there: Seen<BriefText>;
  written: boolean;
}) {
  const app = useApp();
  const ready = useStore(app.link).state === "ready";
  const draft = useStore(form.draft);
  const said = useStore(form.said);
  const done = useStore(form.done);
  const busy = useStore(form.busy) || !ready;
  const shown = draft?.typed ?? there.value;
  const moved = form.moved(there.value);

  return (
    <form
      class="ai7-set"
      aria-label="本书简报"
      onSubmit={(event) => {
        event.preventDefault();
        void form.save();
      }}
    >
      <h2>本书简报</h2>
      <p>给 AI7 的指示，每一项都可以不填，没填的当作你没有说。</p>
      {!written && !draft && <p>还没有写过。</p>}
      {BRIEF_FIELDS.map(([key, label]) => {
        const field = {
          value: shown[key],
          onInput: (event: { currentTarget: { value: string } }) =>
            form.change({ [key]: event.currentTarget.value }, there),
        };
        return (
          <label key={key}>
            {label}
            {key === "protected_style" ? (
              <textarea rows={3} {...field} />
            ) : (
              <input {...field} />
            )}
            {moved.includes(key) && (
              <small class="ai7-attention">
                别处改过，现在存着的是：{there.value[key] || "（没有填）"}
              </small>
            )}
          </label>
        );
      })}
      {said && (
        <p class="ai7-attention" role="alert">
          {said}
        </p>
      )}
      <button type="submit" class="primary" disabled={busy || !draft}>
        保存简报
      </button>
      {draft && (
        <button type="button" onClick={form.giveUp}>
          不改了
        </button>
      )}
      {done && !draft && <span>简报存好了。</span>}
    </form>
  );
}
