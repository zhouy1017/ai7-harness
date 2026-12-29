// 开发者模式下的请求明细：发给了谁、发了哪几类内容各多少字、用量和耗时、用了哪些版本。
// 只读，不显示正文。

import { useState } from "preact/hooks";
import type { BookId } from "../../generated/BookId";
import type { Cursor } from "../../generated/Cursor";
import type { SendRecord } from "../../generated/SendRecord";
import type { Settings } from "../../generated/Settings";
import type { TaskGroup } from "../../generated/TaskGroup";
import type { TaskId } from "../../generated/TaskId";
import { WORKS } from "../../features/why/words";
import { useRead } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { useBooks } from "../knowledge/books";
import {
  amount,
  CONTENTS,
  outcomeWords,
  providerName,
  sendKind,
  USAGE,
  USAGE_KINDS,
} from "./words";

const GROUPS: Record<TaskGroup, string> = {
  running: "正在做",
  needs_editor: "等你处理",
  finished: "做完的",
};

export function Sends({ settings }: { settings: Settings }) {
  const { books, reading } = useBooks();
  const [book, setBook] = useState<BookId>();
  const [task, setTask] = useState<TaskId>();
  return (
    <section class="ai7-set" aria-label="请求明细">
      <h2>请求明细</h2>
      <p>每个任务发给了谁、发了哪几类内容和各多少字。不显示正文。</p>
      {reading}
      <label>
        哪一本书
        <select
          value={book ?? ""}
          onChange={(event) => {
            setBook((event.currentTarget.value || undefined) as BookId);
            setTask(undefined);
          }}
        >
          <option value="">请选</option>
          {books.map((one) => (
            <option key={one.id} value={one.id}>
              {one.info.title}
            </option>
          ))}
        </select>
      </label>
      {book && (
        <label key={book}>
          哪一个任务
          <select
            value={task ?? ""}
            onChange={(event) =>
              setTask((event.currentTarget.value || undefined) as TaskId)
            }
          >
            <option value="">请选</option>
            {(Object.keys(GROUPS) as TaskGroup[]).map((group) => (
              <Tasks key={group} book={book} group={group} after={null} />
            ))}
          </select>
        </label>
      )}
      {book &&
        (Object.keys(GROUPS) as TaskGroup[]).map((group) => (
          <Missed
            key={`${book} ${group}`}
            book={book}
            group={group}
            after={null}
          />
        ))}
      {book && task && (
        <div key={`${book} ${task}`}>
          <Usage book={book} task={task} />
          <Records book={book} task={task} after={null} settings={settings} />
        </div>
      )}
    </section>
  );
}

/** 下拉里的一组任务，一页页接着读完。 */
function Tasks({
  book,
  group,
  after,
}: {
  book: BookId;
  group: TaskGroup;
  after: Cursor | null;
}) {
  const { value } = useRead({
    name: "tasks.page",
    params: { book, group, after },
  });
  if (!value) return null;
  return (
    <>
      {!!value.items.length && (
        <optgroup label={GROUPS[group]}>
          {value.items.map((one) => (
            <option key={one.task} value={one.task}>
              {one.title} · {new Date(one.started_at * 1000).toLocaleString()}
            </option>
          ))}
        </optgroup>
      )}
      {value.next && <Tasks book={book} group={group} after={value.next} />}
    </>
  );
}

/** 下拉里摆不了话，这一组哪一页没读成、有几条读不出来，在下面说。 */
function Missed({
  book,
  group,
  after,
}: {
  book: BookId;
  group: TaskGroup;
  after: Cursor | null;
}) {
  const op = { name: "tasks.page", params: { book, group, after } } as const;
  const { value, error } = useRead(op);
  return (
    <>
      {error && (
        <>
          <p>“{GROUPS[group]}”的任务没有读全，上面列的可能少几个。</p>
          <ReadFailed op={op} error={error} />
        </>
      )}
      {!!value?.unreadable.length && (
        <p class="ai7-attention">
          “{GROUPS[group]}”里有 {value.unreadable.length} 个任务读不出来。
        </p>
      )}
      {value?.next && <Missed book={book} group={group} after={value.next} />}
    </>
  );
}

function Usage({ book, task }: { book: BookId; task: TaskId }) {
  const op = { name: "tasks.usage", params: { book, task } } as const;
  const { value, error } = useRead(op);
  return (
    <>
      {error && <ReadFailed op={op} error={error} />}
      {value && (
        <p>
          发出去有结果的 {value.sends} 次；直接用了以前结果的 {value.reused}{" "}
          次；拦下的重复 {value.repeats} 次；结果不明的 {value.unsettled.sends}{" "}
          次。
          {value.totals.map(({ kind, sum, unreported }) => (
            <span key={kind}>
              {" "}
              {USAGE[kind]} {amount(kind, sum)}
              {unreported > 0 && `（${unreported} 次没有报）`}；
            </span>
          ))}
        </p>
      )}
    </>
  );
}

function Records({
  book,
  task,
  after,
  settings,
}: {
  book: BookId;
  task: TaskId;
  after: Cursor | null;
  settings: Settings;
}) {
  const op = {
    name: "tasks.sends",
    params: { book, task, unknown_only: false, after },
  } as const;
  const { value, error } = useRead(op);
  const providers = useRead({ name: "settings.providers" }).value?.providers;
  const [more, setMore] = useState(false);
  const who = ({ route }: SendRecord) => {
    const provider = providers?.find((one) => one.id === route.provider);
    const account = settings.accounts.find((one) => one.id === route.account);
    return [
      provider ? providerName(provider) : route.provider,
      account?.name ?? "已移除的账号",
      route.model,
      route.effort && `思考强度 ${route.effort}`,
      route.track === "direct" ? "用密钥接入" : "用订阅登录",
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return (
    <>
      {error && <ReadFailed op={op} error={error} />}
      {!value && !error && <p>正在读…</p>}
      {value && !after && !value.items.length && (
        <p>这个任务还没有发过请求。</p>
      )}
      {!!value?.unreadable.length && (
        <p class="ai7-attention">
          有 {value.unreadable.length} 条记录读不出来，别的不受影响。
        </p>
      )}
      <ul class="ai7-rows">
        {value?.items.map((one) => (
          <li key={one.attempt}>
            <p>
              <strong>
                {WORKS[one.work]} · 第 {one.number} 次
              </strong>{" "}
              {new Date(one.at * 1000).toLocaleString()} · {sendKind(one)}
            </p>
            <p>发给：{who(one)}</p>
            <p>结果：{outcomeWords(one)}</p>
            <p>
              发了：
              {one.sent
                .map((s) => `${CONTENTS[s.kind]} ${s.characters} 字`)
                .join("、") || "无"}
            </p>
            <p>
              用量：
              {USAGE_KINDS.map(
                (kind) => `${USAGE[kind]} ${amount(kind, one.usage[kind])}`,
              ).join("；")}
            </p>
            <p>
              技能和规则版本：
              {one.versions
                .map((v) => `${v.name} 第 ${v.version} 版`)
                .join("、") || "无"}
            </p>
            {one.note && (
              <p class="ai7-subdued">
                服务商记号：状态 {one.note.status ?? "无"} · 原因码{" "}
                {one.note.code ?? "无"} · 请求标识 {one.note.request ?? "无"}
              </p>
            )}
          </li>
        ))}
      </ul>
      {value?.next &&
        (more ? (
          <Records
            book={book}
            task={task}
            after={value.next}
            settings={settings}
          />
        ) : (
          <button type="button" onClick={() => setMore(true)}>
            显示更多
          </button>
        ))}
    </>
  );
}
