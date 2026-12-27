// “和 AI 改这一篇”：说一句，照这句话改。在对话里说清楚的就是授权，直接开写（FR-DOC-065）。

import type { BookId } from "../../generated/BookId";
import type { DocumentId } from "../../generated/DocumentId";
import type { DocumentSummary } from "../../generated/DocumentSummary";
import type { TaskId } from "../../generated/TaskId";
import { TASK_ACTIONS } from "../../features/why/words";
import { useApp } from "../../shell/context";
import type { Choice, Desk, Message } from "./desk";
import { TaskCard } from "./tasks";

export function Chat({
  book,
  desk,
  doc,
  docs,
  onSend,
  onChoose,
  onStop,
  onOpen,
}: {
  book: BookId;
  desk: Desk;
  doc: DocumentSummary;
  docs: readonly DocumentSummary[];
  onSend: (text: string) => void;
  onChoose: (message: Message, choice: Choice) => void;
  onStop: (task: TaskId) => void;
  onOpen: (document: DocumentId, version: number) => void;
}) {
  const app = useApp();
  const messages = desk.messages(doc.id);
  const typed = desk.typed(doc.id);
  const writing = !!doc.writing;
  const waits = writing || desk.busy(doc.id);
  const titles = new Map(docs.map(({ id, title }) => [id, title]));
  const card = (task: TaskId) => (
    <TaskCard
      key={task}
      book={book}
      task={task}
      titles={titles}
      onStop={onStop}
      onOpen={onOpen}
    />
  );
  const send = () => {
    // 现取：打完马上按回车时，画面还没有重画。
    const text = desk.typed(doc.id).trim();
    if (text && !writing && !desk.busy(doc.id)) onSend(text);
  };
  if (doc.read_only) {
    return <p>这一篇是旧版带来的，只能看。要接着写，就新写一篇。</p>;
  }
  return (
    <div class="ai7-doc-chat">
      <ol aria-label="和 AI 说过的">
        {messages.map((message, nth) => (
          <li key={nth} class={message.from === "me" ? "me" : undefined}>
            {message.task ? (
              <>
                <p>{message.text}</p>
                {card(message.task)}
              </>
            ) : (
              <p>{message.text}</p>
            )}
            {message.choices?.map((choice) => (
              <button
                key={choice.label}
                type="button"
                // 打开旧版只是看，点几次都行；别的点一次就算答过了。
                disabled={choice.open === undefined && desk.answered(message)}
                onClick={() => onChoose(message, choice)}
              >
                {choice.label}
              </button>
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
        {doc.writing && !messages.some(({ task }) => task === doc.writing) && (
          <li>{card(doc.writing)}</li>
        )}
      </ol>
      {writing && <p>这一篇正在写。写完或者取消以后，再说怎么改。</p>}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <textarea
          aria-label="和 AI 改这一篇"
          placeholder="比如：短一点；换个开头"
          rows={3}
          value={typed}
          onInput={(event) => desk.type(doc.id, event.currentTarget.value)}
          onKeyDown={(event) => {
            // 输入法组字时的回车是选字。
            if (event.key !== "Enter" || event.shiftKey) return;
            if (event.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            send();
          }}
        />
        <button type="submit" class="primary" disabled={waits || !typed.trim()}>
          发送
        </button>
      </form>
    </div>
  );
}
