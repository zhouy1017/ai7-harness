import { useState } from "preact/hooks";
import type { Cursor } from "../../generated/Cursor";
import { useRead } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { useStore } from "../../shell/store";
import type { Session } from "./session";

/** 目录：每一章、每一个标题，点了跳过去。一次读一页。 */
export function Outline({ session }: { session: Session }) {
  return (
    <nav class="ai7-outline" aria-label="目录">
      <OutlinePage session={session} after={null} />
    </nav>
  );
}

function OutlinePage({
  session,
  after,
}: {
  session: Session;
  after: Cursor | null;
}) {
  const { manuscript } = useStore(session.book);
  const [more, setMore] = useState(false);
  const op = {
    name: "manuscript.outline",
    params: { manuscript, after },
  } as const;
  const { value, error } = useRead(op);
  if (!value) return error ? <ReadFailed op={op} error={error} /> : null;
  const { items, next } = value;
  if (after === null && items.length === 0) {
    return <p class="ai7-soon">稿件里还没有章，也没有标题。</p>;
  }
  return (
    <>
      {items.map(({ paragraph, title, level, characters }) => (
        <button
          key={paragraph}
          type="button"
          data-level={Math.min(Math.max(level, 1), 4)}
          onClick={() => session.jump(paragraph)}
        >
          <span>{title.trim() || "（没有名字）"}</span>
          <small>{characters} 字</small>
        </button>
      ))}
      {next &&
        (more ? (
          <OutlinePage session={session} after={next} />
        ) : (
          <button type="button" onClick={() => setMore(true)}>
            后面还有，接着列
          </button>
        ))}
    </>
  );
}
