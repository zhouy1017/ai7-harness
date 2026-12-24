import { render } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import type { Host } from "../transport/host";
import "./page.css";
import { type Difference, type Notice, Session } from "./session";
import { useStore } from "./store";

export function mountPage(root: HTMLElement, host: Host): void {
  render(<Page session={new Session(host)} />, root);
}

/** 骨架页面：一部稿件，一行状态，一条提示。 */
export function Page({ session }: { session: Session }) {
  const { title, status, notice } = useStore(session.view);
  return (
    <>
      <header class="ai7-bar">
        <h1>{title}</h1>
        <span role="status">{status}</span>
      </header>
      <section class="ai7-notice" role="alert" hidden={!notice}>
        {notice && <NoticeBody {...notice} />}
      </section>
      <EditorPlace element={session.element} />
    </>
  );
}

function NoticeBody({ text, buttons, differences }: Notice) {
  return (
    <>
      <p>{text}</p>
      {buttons.map(([label, act]) => (
        <button key={label} type="button" onClick={() => void act()}>
          {label}
        </button>
      ))}
      {differences && <Differences all={differences} />}
    </>
  );
}

function Differences({ all }: { all: Difference[] }) {
  return (
    <dl class="ai7-compare">
      {all.length === 0 && <dt>两边文字一样。</dt>}
      {all.map(({ paragraph, saved, draft }) => (
        <div key={paragraph}>
          <dt>已保存的</dt>
          <dd>{saved ?? "（这一段已经不在了）"}</dd>
          <dt>你的草稿</dt>
          <dd>{draft}</dd>
        </div>
      ))}
    </dl>
  );
}

/** 给编辑器留的位置。里面的东西归编辑器管，这里只放进去一次，以后重画也不碰。 */
function EditorPlace({ element }: { element: HTMLElement }) {
  const place = useRef<HTMLElement>(null);
  useLayoutEffect(() => place.current!.replaceChildren(element), [element]);
  return <main ref={place} />;
}
