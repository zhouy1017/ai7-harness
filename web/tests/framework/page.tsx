// 正式的稿件页放进可以切换的外框里，旁边加一栏标记卡片。服务是假的。不进产品。

import { EditorView } from "prosemirror-view";
import { render } from "preact";
import { useState } from "preact/hooks";
import { ManuscriptPage } from "../../src/pages/manuscript";
import { App } from "../../src/shell/app";
import { AppContext, ShownContext } from "../../src/shell/context";
import { Bar, NoticePlace } from "../../src/shell/page";
import { useStore } from "../../src/shell/store";
import { FakeService, madeUpBook } from "../support/fakeService";
import { type Card, cards, removeMark, setMarks } from "./marks";
import "./page.css";

declare global {
  interface Window {
    harness: {
      calls: FakeService["calls"];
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

const texts = Array.from({ length: 400 }, (_, index) =>
  Array.from(
    { length: 1 + (index % 7) },
    (_, at) => SENTENCES[(index + at) % SENTENCES.length],
  ).join(""),
);

const host = new FakeService([madeUpBook("book", "样稿", texts)]);
const app = new App(host);
window.harness = {
  calls: host.calls,
  setMarks: (total) => setMarks(editor, total),
  redraw: () => cards.set({ ...cards.value }),
  selection: () => {
    const { from, to } = editor.state.selection;
    return { from, to };
  },
};

function Frame() {
  const [shown, show] = useState<"稿件" | "总览">("稿件");
  return (
    <>
      <nav>
        <button type="button" onClick={() => show("稿件")}>
          回稿件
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

/** 切走只是收起来。切回来以后做什么，由正式的稿件页自己管。 */
function Manuscript({ shown }: { shown: boolean }) {
  useStore(app.route);
  const session = app.current;
  return (
    <div class="view" hidden={!shown}>
      <div class="columns">
        <AppContext.Provider value={app}>
          <ShownContext.Provider value={shown}>
            <div>
              <Bar />
              <NoticePlace />
              {session && <ManuscriptPage session={session} />}
            </div>
          </ShownContext.Provider>
        </AppContext.Provider>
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

render(<Frame />, document.querySelector<HTMLElement>("#app")!);
