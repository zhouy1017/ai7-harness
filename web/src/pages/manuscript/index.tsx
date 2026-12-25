import { useLayoutEffect, useRef } from "preact/hooks";
import { MarksRail } from "../../features/marks";
import { useShown } from "../../shell/context";
import { useStore } from "../../shell/store";
import { VersionsPanel } from "../versions";
import type { Session, Side } from "./session";

/** 稿件页：工具栏、稿件，和右栏。 */
export function ManuscriptPage({ session }: { session: Session }) {
  const shown = useShown();
  const side = useStore(session.side);
  const cover = useStore(session.cover);
  const covered = useRef<number | undefined>(undefined);
  // 这时页面还没有换，读到的还是稿件滚到的地方。
  if (cover && covered.current === undefined) covered.current = scrollY;
  useLayoutEffect(() => {
    session.shown = shown;
    if (!shown) return;
    // 回到这一页：接着用原来的，再核对一次。头一次来时还在装，这两样都不做什么。
    session.focus();
    void session.refresh();
  }, [session, shown]);
  useLayoutEffect(() => {
    if (cover || covered.current === undefined) return;
    scrollTo(0, covered.current);
    covered.current = undefined;
    session.focus();
  }, [cover]);
  return (
    <>
      <div class="ai7-tools" role="toolbar" aria-label="稿件">
        <SideButton session={session} name="versions" label="稿次与版本" />
        <SideButton session={session} name="marks" label="批注" />
        <button type="button" onClick={() => print()}>
          打印
        </button>
      </div>
      <div class="ai7-columns">
        <main hidden={!!cover}>
          <EditorPlace element={session.element} />
        </main>
        {cover && <main>{cover}</main>}
        {side && (
          <aside
            class="ai7-side"
            aria-label={side === "marks" ? "批注" : "稿次与版本"}
          >
            {side === "marks" ? (
              <MarksRail session={session} />
            ) : (
              <VersionsPanel session={session} />
            )}
          </aside>
        )}
      </div>
    </>
  );
}

function SideButton({
  session,
  name,
  label,
}: {
  session: Session;
  name: Side;
  label: string;
}) {
  const open = useStore(session.side) === name;
  return (
    <button
      type="button"
      aria-pressed={open}
      onClick={() => session.side.set(open ? undefined : name)}
    >
      {label}
    </button>
  );
}

/** 给编辑器留的位置。里面的东西归编辑器管，这里只放进去一次，以后重画也不碰。 */
function EditorPlace({ element }: { element: HTMLElement }) {
  const place = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => place.current!.replaceChildren(element), [element]);
  return <div ref={place} />;
}
