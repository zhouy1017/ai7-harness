// 本书简报和审阅标准。

import { useState } from "preact/hooks";
import type { BookSummary } from "../../generated/BookSummary";
import type { BriefWords } from "../../generated/BriefWords";
import type { DataVersion } from "../../generated/DataVersion";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { ReadBrief } from "../../generated/ReadBrief";
import { useRead } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { StandardPanel } from "./standard";
import { useSame, useWrite } from "./write";
import { BRIEF_FIELDS } from "./words";

export function BriefPart({ book }: { book: BookSummary }) {
  const params: ReadBrief = { manuscript: book.manuscript };
  const op = { name: "brief.read", params } as const;
  const { value, version, error } = useRead(op);
  return (
    <>
      {error && <ReadFailed op={op} error={error} />}
      {!value && !error && <p>正在读简报…</p>}
      {value && (
        <>
          <Words
            manuscript={book.manuscript}
            brief={value.brief}
            saved={value.saved_at}
            version={version!}
          />
          <StandardPanel
            book={book}
            standard={value.brief.standard}
            version={version!}
          />
        </>
      )}
    </>
  );
}

const wordsOf = (brief: BriefWords): Record<keyof BriefWords, string> =>
  Object.fromEntries(
    BRIEF_FIELDS.map(([key]) => [key, brief[key] ?? ""]),
  ) as Record<keyof BriefWords, string>;

interface Draft {
  words: Record<keyof BriefWords, string>;
  /** 动手改的时候存着的样子。 */
  from: Record<keyof BriefWords, string>;
  /** 动手改时看到的版本。空的是编辑看过现在的样子了，照最新的交。 */
  base: DataVersion | undefined;
}

function Words({
  manuscript,
  brief,
  saved,
  version,
}: {
  manuscript: ManuscriptId;
  brief: BriefWords;
  saved: number | null;
  version: DataVersion;
}) {
  const { write, busy } = useWrite();
  const [draft, setDraft] = useState<Draft>();
  const [done, setDone] = useState(false);
  const same = useSame(draft?.words);
  const now = wordsOf(brief);
  const shown = draft?.words ?? now;
  const moved =
    !!draft && BRIEF_FIELDS.some(([key]) => now[key] !== draft.from[key]);

  function change(key: keyof BriefWords, text: string): void {
    setDone(false);
    const last = draft ?? { words: now, from: now, base: version };
    setDraft({ ...last, words: { ...last.words, [key]: text } });
  }

  function save(event: Event): void {
    event.preventDefault();
    if (!draft) return;
    const words = Object.fromEntries(
      BRIEF_FIELDS.map(([key]) => [key, draft.words[key].trim() || null]),
    ) as BriefWords;
    // 简报和规则同一个版本号：简报本身没变的，按最新的交。
    const base = moved ? (draft.base ?? version) : version;
    const unchanged = same();
    void write(
      { name: "brief.save", params: { manuscript, base, words } },
      () => {
        if (unchanged()) {
          setDraft(undefined);
          setDone(true);
          return;
        }
        // 交出去以后又写过的留着，拿刚存的当底接着比。
        const from = wordsOf(words);
        setDraft((last) => last && { ...last, from, base: undefined });
      },
      () => setDraft((last) => last && { ...last, base: undefined }),
    );
  }

  return (
    <form class="ai7-set" aria-label="本书简报" onSubmit={save}>
      <h2>本书简报</h2>
      <p>给 AI7 的指示，每一项都可以不填，没填的当作你没有说。</p>
      {saved === null && !draft && <p>还没有写过。</p>}
      {BRIEF_FIELDS.map(([key, label]) => (
        <label key={key}>
          {label}
          {key === "protected_style" ? (
            <textarea
              rows={3}
              value={shown[key]}
              onInput={(event) => change(key, event.currentTarget.value)}
            />
          ) : (
            <input
              value={shown[key]}
              onInput={(event) => change(key, event.currentTarget.value)}
            />
          )}
          {moved && now[key] !== draft!.from[key] && (
            <small class="ai7-attention">
              别处改过，现在存着的是：{now[key] || "（没有填）"}
            </small>
          )}
        </label>
      ))}
      <button type="submit" class="primary" disabled={busy || !draft}>
        保存简报
      </button>
      {draft && (
        <button type="button" onClick={() => setDraft(undefined)}>
          不改了
        </button>
      )}
      {done && !draft && <span>简报存好了。</span>}
    </form>
  );
}
