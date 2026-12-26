import { useApp } from "../../shell/context";
import { useStore } from "../../shell/store";
import type { Session } from "../manuscript/session";

/**
 * 书名旁边写着现在是第几稿，点开是稿件页右栏里的“稿次与版本”，存版、看旧版都在那里。
 * 稿次用书目里带的，不为它多问服务。
 */
export function VersionsEntry({ session }: { session: Session }) {
  const app = useApp();
  const { id, round } = useStore(session.book);
  return (
    <button
      type="button"
      style={{ flex: "none" }}
      title="存为版本、看以前的稿次和版本"
      onClick={() => {
        app.go({ page: "manuscript", book: id });
        session.side.set("versions");
      }}
    >
      {round ? `第 ${round} 稿 · 版本` : "版本"}
    </button>
  );
}
