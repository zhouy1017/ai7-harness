import { useEffect, useState } from "preact/hooks";
import type { BookId } from "../generated/BookId";
import type { OperationKind } from "../generated/OperationKind";
import { unlistedWords } from "../pages/library/unlisted";
import { useApp, useRead } from "./context";
import { errorText } from "./errorText";
import type { Shown } from "./operations";
import { RECENT_BOOKS } from "./recentBooks";
import type { GlobalPage } from "./routes";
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
  "export.preview": ["正在核对要导出的内容"],
  "export.word": ["正在导出", "导出的文件已经写好。"],
  "backup.open": ["正在打开备份包"],
  "backup.restore": ["正在从备份恢复", "已经从备份恢复。"],
  "merge.open": ["正在比较两边"],
  "merge.apply": ["正在合并", "已经合并好。"],
  "delivery.prepare": ["正在准备交付包", "交付包已经准备好。"],
  "delivery.export": ["正在导出交付包", "交付包已经写好。"],
  "findings.export": ["正在导出审稿意见", "导出的文件已经写好。"],
  "norms.open": ["正在读规范文件", "规范文件已经收下，等你确认条款。"],
  "words.open": ["正在读字表", "字表已经读好，等你确认。"],
  "materials.add": ["正在收资料", "资料已经收下。"],
  "skills.open": ["正在收技能", "技能已经收成草稿，还没有启用。"],
  "returned.open": ["正在拿返稿和现在的一稿比"],
  "returned.confirm": ["正在把返稿收成新的一稿", "返稿已经收成新的一稿。"],
  "clients.sign_in": ["正在等你登录官方客户端", "官方客户端已经登录。"],
  "clients.check": ["正在试用官方客户端，不带稿件", "官方客户端试过了。"],
  "clients.install": ["正在安装官方客户端", "官方客户端的安装做完了。"],
  "inspect.export_archive": ["正在导出全书资料", "全书资料已经导出。"],
};

/** 这几件的结果在哪一页上看得到。编辑不在那一页时，做完了角上说一句。 */
const HOME: Partial<Record<Name, GlobalPage>> = {
  "backup.write": "settings",
  "backup.verify": "settings",
  "legacy.import": "settings",
  "backup.restore": "library",
  "merge.apply": "library",
};

/** 没列出来的书，编辑说过知道了的。 */
const HEARD = "ai7.heard-unlisted";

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
      <UnlistedSaid />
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

/** 书库页上一直写着；别处说一次。 */
function UnlistedSaid() {
  const app = useApp();
  const route = useStore(app.route);
  const unlisted = useStore(app.operations.system)?.unlisted;
  const [heard, setHeard] = useState(() => sessionStorage.getItem(HEARD));
  if (!unlisted || route?.page === "library") return null;
  const words = unlistedWords(unlisted);
  if (heard === words) return null;
  return (
    <section aria-label="没有列出来的书">
      <p>{words}</p>
      <button
        type="button"
        onClick={() => {
          sessionStorage.setItem(HEARD, words);
          setHeard(words);
        }}
      >
        知道了
      </button>
    </section>
  );
}

function Ended({ one }: { one: Shown }) {
  const app = useApp();
  const { operations } = app;
  const route = useStore(app.route);
  const { id, kind } = one.operation;
  const home = HOME[kind.name];
  // 还没到任何一页的（只能恢复的画面），结果就在眼前。
  const away = !!home && !!route && route.page !== home;
  const seenThere = !!home && !!route && !away && !one.late;
  // 在那一页上看过了，以后离开也不再说。
  useEffect(() => {
    if (seenThere) operations.dismiss(id);
  }, [seenThere]);
  // 恢复、合并办完服务要重启。重启完还可能打不开，等它说准了再说做成了。
  const link = useStore(app.link);
  const judged = useStore(operations.judged);
  const data = useStore(operations.system)?.data;
  const swapped =
    (kind.name === "backup.restore" || kind.name === "merge.apply") &&
    one.operation.status.state === "ended" &&
    one.operation.status.end.result === "succeeded";
  const unsure = link.state !== "ready" || !judged || data === "restore_only";
  const words = swapped && unsure ? undefined : said(one, away);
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

/** 结束以后要不要说一句。有人等着回话、编辑又在那一页的，由那一页去说。 */
function said(
  { operation, result, late, lost }: Shown,
  away: boolean,
): string | undefined {
  const { kind, status } = operation;
  if (status.state !== "ended") return undefined;
  const { end } = status;
  // 升级没做成，这本书也就打不开，打开的地方会说。
  const damage = kind.name === "store.check";
  if (end.result === "failed" && (late || away || damage)) {
    if (kind.name === "store.upgrade") return undefined;
    const { what, impact, action } = errorText(end.error);
    return what + impact + action;
  }
  if (end.result !== "succeeded" || !(late || away)) return undefined;
  // 有书损坏时，备份先问过编辑才写。结果还没取到的，先不说写好了。
  if (kind.name === "backup.write" && !result) return undefined;
  // 回执还没取到的也先不说：收掉这句会把它一起收走，导入页就接不回那份回执了。再也取不到的就说。
  if (kind.name === "import.confirm" && late && !result && !lost) {
    return undefined;
  }
  if (result?.name === "backup.write" && result.value.result === "damaged") {
    return "有书的文件坏了，备份还没有写。请再备份一次。";
  }
  return WORDS[kind.name][1];
}

function BookName({ book }: { book: BookId }) {
  const app = useApp();
  const opened = app.session(book)?.book.value;
  const { value } = useRead(RECENT_BOOKS);
  const found = opened ?? value?.items.find(({ id }) => id === book);
  return <b>{found ? `《${found.info.title}》：` : "有一本书："}</b>;
}
