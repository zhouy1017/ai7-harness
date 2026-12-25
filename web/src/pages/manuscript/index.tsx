import { useLayoutEffect, useRef } from "preact/hooks";
import { MarksRail } from "../../features/marks";
import { useShown } from "../../shell/context";
import { useStore } from "../../shell/store";
import { VersionsPanel } from "../versions";
import { FindBar } from "./find";
import { Outline } from "./outline";
import type { Session, Side } from "./session";

const SIDES: Record<Side, string> = {
  outline: "目录",
  versions: "稿次与版本",
  marks: "批注",
};

/** 稿件页：工具栏、稿件，和右栏。 */
export function ManuscriptPage({ session }: { session: Session }) {
  const shown = useShown();
  const side = useStore(session.side);
  const cover = useStore(session.cover);
  const finding = useStore(session.finding);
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
        <HistoryButton session={session} which="undo" label="撤销" />
        <HistoryButton session={session} which="redo" label="重做" />
        <LevelSelect session={session} />
        <button
          type="button"
          aria-pressed={finding}
          onClick={() => session.finding.set(!finding)}
        >
          查找替换
        </button>
        {(Object.keys(SIDES) as Side[]).map((name) => (
          <SideButton key={name} session={session} name={name} />
        ))}
        <button type="button" onClick={() => print()}>
          打印
        </button>
        {finding && !cover && <FindBar session={session} />}
      </div>
      <div class="ai7-columns">
        <main hidden={!!cover}>
          <EditorPlace element={session.element} />
        </main>
        {cover && <main>{cover}</main>}
        {side && (
          <aside class="ai7-side" aria-label={SIDES[side]}>
            {side === "outline" && <Outline session={session} />}
            {side === "marks" && <MarksRail session={session} />}
            {side === "versions" && <VersionsPanel session={session} />}
          </aside>
        )}
      </div>
    </>
  );
}

/** 点它不抢走稿件里的光标。没有可撤的由服务说，所以一直点得动。 */
function HistoryButton({
  session,
  which,
  label,
}: {
  session: Session;
  which: "undo" | "redo";
  label: string;
}) {
  return (
    <button
      type="button"
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => void session.history(which)}
    >
      {label}
    </button>
  );
}

/** Word 的标题有九级，原件里是几级就显示几级。 */
const LEVELS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

function LevelSelect({ session }: { session: Session }) {
  const level = useStore(session.level);
  return (
    <select
      aria-label="标题层级"
      disabled={level === undefined}
      value={level ?? 0}
      onChange={(event) => {
        session.editor?.setLevel(Number(event.currentTarget.value));
        session.focus();
      }}
    >
      {LEVELS.map((one) => (
        <option key={one} value={one}>
          {one === 0 ? "正文" : `标题 ${one}`}
        </option>
      ))}
    </select>
  );
}

function SideButton({ session, name }: { session: Session; name: Side }) {
  const open = useStore(session.side) === name;
  return (
    <button
      type="button"
      aria-pressed={open}
      onClick={() => session.side.set(open ? undefined : name)}
    >
      {SIDES[name]}
    </button>
  );
}

/** 给编辑器留的位置。里面的东西归编辑器管，这里只放进去一次，以后重画也不碰。 */
function EditorPlace({ element }: { element: HTMLElement }) {
  const place = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => place.current!.replaceChildren(element), [element]);
  return <div ref={place} />;
}
