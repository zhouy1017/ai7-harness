import { useEffect, useState } from "preact/hooks";
import type { BookId } from "../generated/BookId";
import type { OperationKind } from "../generated/OperationKind";
import { useApp, useRead } from "./context";
import { errorText } from "./errorText";
import type { Shown } from "./operations";
import { useStore } from "./store";

/** 多久没有动静，就换一句话，免得编辑以为卡住了。导入旧书最久停过约 1.2 秒。 */
const QUIET_MS = 2000;

type Name = OperationKind["name"];

/** 正在做时说什么，页面刷新掉以后做成了说什么。不用说的空着。 */
const WORDS: Record<Name, [doing: string, done?: string]> = {
  "store.upgrade": ["正在把旧内容换成新格式"],
  "store.check": ["上次没有正常关闭，正在看看内容有没有损坏"],
  "backup.write": ["正在写备份", "备份已经写好。"],
  "backup.verify": ["正在核对备份包", "备份包核对过了，是好的。"],
  "legacy.preview": ["正在看旧版里有些什么"],
  "legacy.import": ["正在导入旧版的内容", "旧版的内容已经导进来了。"],
  "import.open": ["正在读稿件文件"],
  "import.confirm": ["正在把稿件导进来", "稿件已经导进来了，在书库里。"],
  "export.word": ["正在导出", "导出的文件已经写好。"],
  "backup.open": ["正在打开备份包"],
  "backup.restore": ["正在从备份恢复", "已经从备份恢复。"],
  "merge.open": ["正在比较两边"],
  "merge.apply": ["正在合并", "已经合并好。"],
};

/**
 * 角落里的长操作：正在做的、页面刷新掉没等到结果的，和查出来的损坏。
 * 浮在角落，不占正文的地方：它出来、收走，读到的那一行都不动。
 */
export function OperationsCorner() {
  const { operations } = useApp();
  const all = useStore(operations.all);
  return (
    <div class="ai7-corner" aria-live="polite">
      {all.map((one) => {
        const { id, status } = one.operation;
        if (status.state !== "ended") return <Running key={id} one={one} />;
        return <Ended key={id} one={one} />;
      })}
    </div>
  );
}

function Running({ one }: { one: Shown }) {
  const { operations } = useApp();
  const { id, kind, progress, status } = one.operation;
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    setQuiet(false);
    const timer = setTimeout(() => setQuiet(true), QUIET_MS);
    return () => clearTimeout(timer);
  }, [one.movedAt]);
  const stopping = status.state === "cancelling";
  const { done, total } = progress;
  return (
    <section aria-label={WORDS[kind.name][0]}>
      <p>
        {"book" in kind && kind.book && <BookName book={kind.book} />}
        {stopping ? "正在停下" : WORDS[kind.name][0]}
        {quiet ? "，还在做，没有停住…" : "…"}
      </p>
      <progress {...(total ? { value: done, max: total } : {})} />
      {!stopping && kind.name !== "store.upgrade" && (
        <button type="button" onClick={() => operations.cancel(id)}>
          停下
        </button>
      )}
    </section>
  );
}

function Ended({ one }: { one: Shown }) {
  const { operations } = useApp();
  const { id, kind } = one.operation;
  const words = said(one);
  if (!words) return null;
  return (
    <section aria-label="刚才的结果">
      <p>
        {"book" in kind && kind.book && <BookName book={kind.book} />}
        {words}
      </p>
      <button type="button" onClick={() => operations.dismiss(id)}>
        知道了
      </button>
    </section>
  );
}

/** 结束以后要不要说一句。有人等着回话的，由那一页去说。 */
function said({ operation, result, late }: Shown): string | undefined {
  const { kind, status } = operation;
  if (status.state !== "ended") return undefined;
  const { end } = status;
  // 升级没做成，这本书也就打不开，打开的地方会说。
  const damage = kind.name === "store.check";
  if (end.result === "failed" && (late || damage)) {
    if (kind.name === "store.upgrade") return undefined;
    const { what, impact, action } = errorText(end.error);
    return what + impact + action;
  }
  if (end.result !== "succeeded" || !late) return undefined;
  // 有书损坏时，备份先问过编辑才写。
  if (result?.name === "backup.write" && result.value.result === "damaged") {
    return "有书的文件坏了，备份还没有写。请再备份一次。";
  }
  return WORDS[kind.name][1];
}

function BookName({ book }: { book: BookId }) {
  const app = useApp();
  const opened = app.session(book)?.book.value;
  const { value } = useRead({
    name: "library.books",
    params: { search: null, order: "recent", shelf: "in_use", after: null },
  });
  const found = opened ?? value?.items.find(({ id }) => id === book);
  return <b>{found ? `《${found.info.title}》：` : "有一本书："}</b>;
}
