import { useApp } from "../../shell/context";
import { useStore } from "../../shell/store";
import type { Session } from "../manuscript/session";

/**
 * 书名旁边：点开就是稿件页右栏里的“稿次与版本”，存版、看旧版都在那里。
 *
 * 不写现在是第几稿：书目里没有这个数，为它打开每本书都要多问服务一句。
 */
export function VersionsEntry({ session }: { session: Session }) {
  const app = useApp();
  const { id } = useStore(session.book);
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
      版本
    </button>
  );
}
