// “和 AI 改这一篇”：说一句，照框旁边写着的做。在对话里说清楚的就是授权，直接开写（FR-DOC-065）。

import { useLayoutEffect, useRef } from "preact/hooks";
import type { BookId } from "../../generated/BookId";
import type { DocumentId } from "../../generated/DocumentId";
import type { DocumentSummary } from "../../generated/DocumentSummary";
import type { TaskId } from "../../generated/TaskId";
import { TASK_ACTIONS } from "../../features/why/words";
import { useApp } from "../../shell/context";
import { Aim, stuckWords } from "./aim";
import type { Choice, Desk, Message, Wanted } from "./desk";
import { TaskCard } from "./tasks";
import type { Called } from "./words";

export interface ChatProps {
  book: BookId;
  desk: Desk;
  doc: DocumentSummary;
  docs: readonly DocumentSummary[];
  called: ReadonlyMap<DocumentId, Called>;
  dirty: boolean;
  looking: number | undefined;
  /** 编辑刚换了篇、换了做什么：画好以后光标该在哪里。 */
  focus: { current: "box" | "fields" | undefined };
  onSend: (text: string) => void;
  onDraft: (draft: Wanted | "start" | undefined, moved: boolean) => void;
  onSwitch: (document: DocumentId) => void;
  onChoose: (message: Message, choice: Choice) => void;
  onStop: (task: TaskId) => void;
  onOpen: (document: DocumentId, version: number) => void;
}

export function Chat(props: ChatProps) {
  const { book, desk, doc, docs, focus, onSend } = props;
  const app = useApp();
  const messages = desk.messages(doc.id);
  const typed = desk.typed(doc.id);
  const draft = desk.draft(doc.id);
  const writing = !!doc.writing;
  const talk = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  // 说了新的一句，就翻到最后：回话和追问不能落在看不见的地方。头朝下的框，最后一句在零处。
  useLayoutEffect(() => {
    talk.current?.scrollTo(0, 0);
  }, [messages.length]);
  useLayoutEffect(() => {
    if (!focus.current) return;
    const field =
      focus.current === "box" ? "textarea" : ".ai7-doc-wanted input:checked";
    form.current?.querySelector<HTMLElement>(field)?.focus();
    focus.current = undefined;
  });

  if (doc.read_only) {
    return <p>这一篇是旧版带来的，只能看。要接着写，就新写一篇。</p>;
  }
  // 头一版没有写成就停下了的，没有哪一版可以改。
  const nothing = doc.at.version === 0;
  /** 改这一篇的，正在写、还没有写成过、上一件还没有回话时不收；另写一篇不碍着它。 */
  const waits = () =>
    !desk.draft(doc.id) && (writing || nothing || desk.busy(doc.id));
  const send = (byKey: boolean) => {
    // 现取：打完马上按回车时，画面还没有重画。
    const text = desk.typed(doc.id).trim();
    // 另写一篇可以不提要求，但是要点按钮：空框里碰一下回车不算。
    if (!text && (byKey || !desk.draft(doc.id))) return;
    if (!waits()) onSend(text);
  };
  const titles = new Map(docs.map(({ id, title }) => [id, title]));
  const card = (task: TaskId) => (
    <TaskCard
      key={task}
      book={book}
      task={task}
      titles={titles}
      onStop={props.onStop}
      onOpen={props.onOpen}
    />
  );
  return (
    <div class="ai7-doc-chat">
      <div class="ai7-doc-talk" ref={talk} tabIndex={0}>
        <ol aria-label="和 AI 说过的">
          {messages.map((message, nth) => (
            <li key={nth} class={message.from === "me" ? "me" : undefined}>
              <p>{message.text}</p>
              {message.task && card(message.task)}
              {message.ask?.choices.map((choice, at) => (
                <Pick
                  key={at}
                  {...props}
                  message={message}
                  choice={choice}
                  answered={desk.answered(message)}
                />
              ))}
              {message.settings && (
                <button
                  type="button"
                  onClick={() => app.go({ page: "settings" })}
                >
                  {TASK_ACTIONS.set_up_model}
                </button>
              )}
            </li>
          ))}
          {doc.writing &&
            !messages.some(({ task }) => task === doc.writing) && (
              <li>{card(doc.writing)}</li>
            )}
        </ol>
      </div>
      <form
        ref={form}
        onSubmit={(event) => {
          event.preventDefault();
          send(false);
        }}
      >
        <Aim {...props} draft={draft} />
        {writing && !draft && (
          <p>这一篇正在写。写完或者取消以后，再说怎么改。</p>
        )}
        {!writing && nothing && !draft && (
          <p>
            这一篇还没有写成任何一版，没有可以改的。
            <button type="button" onClick={() => props.onDraft("start", true)}>
              另写一篇
            </button>
          </p>
        )}
        <textarea
          aria-label="和 AI 改这一篇"
          placeholder={
            draft
              ? "有什么要求，可以不写。比如：五百字以内"
              : "比如：短一点；换个开头"
          }
          rows={2}
          value={typed}
          onInput={(event) =>
            desk.type(book, doc.id, event.currentTarget.value)
          }
          onKeyDown={(event) => {
            // 输入法组字时的回车是选字。
            if (event.key !== "Enter" || event.shiftKey) return;
            if (event.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            send(true);
          }}
        />
        <button
          type="submit"
          class="primary"
          disabled={waits() || (!draft && !typed.trim())}
        >
          {draft ? "开始写" : "发送"}
        </button>
      </form>
    </div>
  );
}

/** 追问里的一样。字照清单现写：写着第几版，点了改的就是第几版。 */
function Pick({
  desk,
  doc,
  docs,
  called,
  message,
  choice,
  answered,
  onChoose,
}: ChatProps & { message: Message; choice: Choice; answered: boolean }) {
  let words = "另写一篇";
  let stuck = answered;
  if (choice.do === "open") {
    // 只是看，点几次都行。
    words = `打开第 ${choice.version} 版`;
    stuck = false;
  } else if (choice.do === "revise") {
    const to = docs.find(({ id }) => id === choice.document);
    const here = choice.document === doc.id ? "就改开着的这篇：" : "";
    words = to
      ? `${here}${called.get(to.id)!.whole}${stuckWords(to)}`
      : "这一篇已经不在了";
    stuck ||= !to || !!stuckWords(to) || desk.busy(to.id);
  }
  return (
    <button
      type="button"
      disabled={stuck}
      onClick={() => onChoose(message, choice)}
    >
      {words}
    </button>
  );
}
