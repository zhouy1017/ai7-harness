// 正式的页面放进可以切换的外框里，旁边加一栏标记卡片。服务是假的。不进产品。

import { EditorView } from "prosemirror-view";
import { render } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Paragraph } from "../../src/generated/Paragraph";
import { Page } from "../../src/shell/page";
import { Session } from "../../src/shell/session";
import { useStore } from "../../src/shell/store";
import { FakeHost } from "./fakeHost";
import { type Card, cards, removeMark, setMarks } from "./marks";
import "./page.css";

declare global {
  interface Window {
    harness: {
      calls: FakeHost["calls"];
      setMarks(total: number): void;
      /** 不经编辑，让框架把卡片全部重画一遍。 */
      redraw(): void;
      /** 编辑器心里的选区，和页面上显示的分开看。 */
      selection(): { from: number; to: number };
    };
  }
}

/** `Editor` 不交出里面的东西；聚焦时从旁边记下来，不为测试改它。 */
let editor: EditorView;
const { focus } = EditorView.prototype;
EditorView.prototype.focus = function () {
  editor = this;
  focus.call(this);
};

const SENTENCES = [
  "院子里的桂花开了一半，风一过就落在石阶上。",
  "他把信又看了一遍，折好，放回抽屉最里面。",
  "“明天还来吗？”她站在门口问。",
  "河水比去年浅，船要绕到对岸才能靠。",
  "灯灭了以后，屋里只剩下钟的声音。",
];

function madeUp(): Paragraph[] {
  return Array.from({ length: 400 }, (_, index) => ({
    id: `p${index}` as never,
    text: Array.from(
      { length: 1 + (index % 7) },
      (_, at) => SENTENCES[(index + at) % SENTENCES.length],
    ).join(""),
  }));
}

const host = new FakeHost(madeUp());
const session = new Session(host);
window.harness = {
  calls: host.calls,
  setMarks: (total) => setMarks(editor, total),
  redraw: () => cards.set({ ...cards.value }),
  selection: () => {
    const { from, to } = editor.state.selection;
    return { from, to };
  },
};

function App() {
  const [shown, show] = useState<"稿件" | "总览">("稿件");
  return (
    <>
      <nav>
        <button type="button" onClick={() => show("稿件")}>
          稿件
        </button>
        <button type="button" onClick={() => show("总览")}>
          总览
        </button>
      </nav>
      <Manuscript shown={shown === "稿件"} />
      <div class="view" hidden={shown !== "总览"}>
        <Overview />
      </div>
    </>
  );
}

/** 切走只是收起来；切回来接着用，向服务核对一次。 */
function Manuscript({ shown }: { shown: boolean }) {
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
    } else if (shown) {
      editor.focus();
      void session.refresh();
    }
  }, [shown]);
  return (
    <div class="view" hidden={!shown}>
      <div class="columns">
        <div>
          <Page session={session} />
        </div>
        <Rail />
      </div>
    </div>
  );
}

function Rail() {
  const { total, visible } = useStore(cards);
  return (
    <aside class="rail" aria-label="标记">
      <p>一共 {total} 条</p>
      {visible.map((card) => (
        <MarkCard key={card.id} card={card} />
      ))}
    </aside>
  );
}

function MarkCard({ card }: { card: Card }) {
  const [reply, setReply] = useState("");
  return (
    <article>
      <q>{card.text}</q>
      <input
        aria-label={`改成 ${card.id}`}
        value={reply}
        onInput={(event) => setReply(event.currentTarget.value)}
      />
      <span class="reply">{reply}</span>
      <button
        type="button"
        onClick={() => {
          removeMark(editor, card.id);
          editor.focus();
        }}
      >
        接受 {card.id}
      </button>
    </article>
  );
}

function Overview() {
  const { total } = useStore(cards);
  return <input aria-label="查找" placeholder={`在 ${total} 条里找`} />;
}

render(<App />, document.querySelector<HTMLElement>("#app")!);
