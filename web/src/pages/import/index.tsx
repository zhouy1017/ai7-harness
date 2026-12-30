// 导入新书：选文件，看分成了哪几章、有什么会变样，改好章节，确认。确认以前什么都没有存。

import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { BookSummary } from "../../generated/BookSummary";
import type { ImportId } from "../../generated/ImportId";
import type { ImportPreview } from "../../generated/ImportPreview";
import type { ImportReceipt } from "../../generated/ImportReceipt";
import { FILE_NOT_READ } from "../../shell/app";
import { useApp } from "../../shell/context";
import { useStore } from "../../shell/store";
import { toFailure } from "../../transport/host";
import { randomId } from "../../transport/id";
import "./import.css";
import { Preview } from "./preview";
import { UnreadList } from "./unread";
import { askAboutUnsaved } from "./unsaved";
import { itemLine } from "./words";

/** 手里这一份还在不在没问成，隔多久再问。 */
const AGAIN_MS = 1000;

/** 刷新前的那一份，服务里已经没有了，或者编辑没等问准就不看了。 */
const UNSURE =
  "刷新以前看的那份稿件，说不定已经导进来了。先到书库里看看有没有它，没有再选一次文件。";

type Step =
  | { at: "choose" }
  | { at: "reading"; import: ImportId }
  /** `unsure` 是页面刷新以前读的，那时说不定已经点过确认。问过服务它还在，才让改、让确认。 */
  | { at: "preview"; preview: ImportPreview; unsure?: boolean }
  | { at: "done"; receipt: ImportReceipt };

/** 不带 `into` 是导成一本新书；带着是把稿件导进这本已经建好、还没有内容的书。 */
export function ImportPage({
  into,
  onOtherBook,
}: {
  into?: BookSummary;
  /** 选的这本书不能导时，回去另选。 */
  onOtherBook?: () => void;
  /** 页面登记表按没有参数的组件收它。 */
  children?: ComponentChildren;
}) {
  const app = useApp();
  const [step, setStep] = useState<Step>({ at: "choose" });
  const operations = useStore(app.operations.all);
  /** 放弃过的导入，晚到的结果不要了。 */
  const dropped = useRef(new Set<ImportId>());
  /** 这一页自己开的导入。导进指定的书时，别处读的文件不接过来。 */
  const mine = useRef(new Set<ImportId>());

  /** 拖进窗口的那一份正在读：外框读好了才交过来，这会儿手里已经是它了。 */
  const reading = useStore(app.readingDropped);

  // 页面刷新以后，读文件和导入的回话没人收，从长操作里取。
  const late = operations.filter((one) => one.late && one.result);
  const unsure = step.at === "preview" && !!step.unsure;
  // 中间重新接上过的，那次确认就不再标成刷新前的了。说不准的那一份，有回执就认。
  const answered = unsure ? operations : late;
  const receipts = answered.flatMap(({ operation, result }) =>
    result?.name === "import.confirm" &&
    (!into || result.value.book === into.id)
      ? [{ id: operation.id, receipt: result.value }]
      : [],
  );
  // 稿次号就是导入号：预览和回执是不是同一份，照它认。
  const isOf = (receipt: ImportReceipt, id: ImportId): boolean =>
    String(receipt.round) === String(id);
  const opened = late.flatMap(({ result, handed }) =>
    result?.name === "import.open" &&
    !dropped.current.has(result.value.import) &&
    !receipts.some(({ receipt }) => isOf(receipt, result.value.import)) &&
    (!into || mine.current.has(result.value.import))
      ? [
          {
            preview: result.value,
            // 拖进来刚读好的，这一页还没有确认过。
            unsure: !(
              handed?.name === "import.open" &&
              handed.value.import === result.value.import
            ),
          },
        ]
      : [],
  )[0];
  /** 刷新前读的那一份还没读好，或者读好了、结果还没取到。 */
  const awaited = operations.some(
    ({ operation: { kind, status }, late, result, lost }) =>
      kind.name === "import.open" &&
      late &&
      !result &&
      !lost &&
      (status.state !== "ended" || status.end.result === "succeeded"),
  );
  // 正看着的这一份导成了，接回它的回执。手里是另一份的，不去换掉：角上会说，等手里的办完再摆。
  const finished =
    step.at === "preview"
      ? receipts.find(({ receipt }) => isOf(receipt, step.preview.import))
      : step.at === "choose" && !reading && !awaited && !opened
        ? receipts[0]
        : undefined;
  useEffect(() => {
    if (finished) {
      app.operations.dismiss(finished.id);
      done(finished.receipt);
    } else if (opened && step.at === "choose") {
      setStep({ at: "preview", ...opened });
    }
  }, [finished?.id, opened?.preview.import, step.at]);

  /** 有一份正在导。 */
  const going = operations.some(
    ({ operation: { kind, status } }) =>
      kind.name === "import.confirm" && status.state !== "ended",
  );
  /** 刷新前确认的一份导成了，回执还没取到。取不到了的不等。 */
  const owed =
    unsure &&
    operations.some(
      ({ operation: { kind, status }, late, result, lost }) =>
        kind.name === "import.confirm" &&
        status.state === "ended" &&
        status.end.result === "succeeded" &&
        late &&
        !result &&
        !lost,
    );
  // 刷新前的那一份，照服务里还有没有它来定，不照外框记着的那次确认：那一条会被收起来，重新接上也会清掉。
  // 导成了的，服务当场就把预览丢了；正在导的、还没说准在做什么的，先等。
  const link = useStore(app.link);
  const judged = useStore(app.operations.judged);
  const asked =
    step.at === "preview" && unsure && !finished && !going && !owed
      ? step.preview.import
      : undefined;
  const ask = link.state === "ready" && judged ? asked : undefined;
  useEffect(() => {
    if (!ask) return;
    let left = false;
    let soon: ReturnType<typeof setTimeout> | undefined;
    const look = async (): Promise<void> => {
      try {
        const params = { import: ask, after: null };
        await app.client.read({ name: "import.chapters", params });
        if (left) return;
        setStep((now) =>
          now.at === "preview" && now.preview.import === ask
            ? { at: "preview", preview: now.preview }
            : now,
        );
      } catch (caught) {
        if (left) return;
        const { error } = toFailure(caught);
        if (error.code === "NOT_FOUND" && error.reason.kind === "import") {
          gone(ask, caught);
        } else {
          soon = setTimeout(() => void look(), AGAIN_MS);
        }
      }
    };
    void look();
    return () => {
      left = true;
      clearTimeout(soon);
    };
  }, [ask]);

  /** 服务里没有这一份了。刷新前的说不准导进来没有，请编辑先去看。 */
  const gone = (id: ImportId, caught: unknown): void => {
    dropped.current.add(id);
    forget(id);
    if (unsure) app.tell(UNSURE);
    else app.fail(caught);
    setStep({ at: "choose" });
  };

  const done = (receipt: ImportReceipt): void => {
    const used = [String(receipt.round) as ImportId];
    if (step.at === "preview") used.push(step.preview.import);
    for (const id of used) {
      dropped.current.add(id);
      forget(id);
    }
    setStep({ at: "done", receipt });
  };

  /**
   * 读这一份文件的结果用完了，刷新以后不再翻出来。别的一份不动：正在读的、有号对不上的、
   * 结果还在路上不知道是哪一份的。
   */
  const forget = (id: ImportId): void => {
    for (const { operation, result, late } of app.operations.all.value) {
      const { kind, status } = operation;
      if (kind.name !== "import.open" || status.state !== "ended") continue;
      const other =
        status.end.result === "succeeded" &&
        (result?.name === "import.open"
          ? result.value.import !== id
          : late || app.readingDropped.value);
      if (!other) app.operations.dismiss(operation.id);
    }
  };

  const choose = async (): Promise<void> => {
    const id = randomId<ImportId>();
    try {
      const picked = await app.host.pickFile("word");
      if (!picked) return;
      mine.current.add(id);
      setStep({ at: "reading", import: id });
      const params = { import: id, file: picked.token };
      const preview = await app.client.act({ name: "import.open", params });
      if (dropped.current.has(id)) return;
      app.readAgain();
      setStep({ at: "preview", preview });
    } catch (caught) {
      // 自己说了不导的，服务答“已经取消”，不用再说一遍。
      if (dropped.current.has(id)) return;
      setStep((now) => (now.at === "reading" ? { at: "choose" } : now));
      app.failReading(caught, FILE_NOT_READ, { choose_another_file: choose });
    }
  };

  const drop = (id: ImportId): void => {
    dropped.current.add(id);
    forget(id);
    setStep({ at: "choose" });
    void app.client
      .act({ name: "import.close", params: { import: id } })
      .catch((caught) => {
        // 服务断开了，这份预览跟着没了，本来就是要放弃的，不用说。
        if (toFailure(caught).error.code !== "OUTCOME_UNKNOWN")
          app.fail(caught);
      });
  };

  const stop = (id: ImportId): void => {
    for (const { operation } of app.operations.all.value) {
      if (operation.kind.name !== "import.open") continue;
      if (operation.status.state === "running") {
        app.operations.cancel(operation.id);
      }
    }
    drop(id);
  };

  if (step.at === "reading") {
    return (
      <div class="ai7-sheet">
        <p>正在读稿件文件…</p>
        <button type="button" onClick={() => stop(step.import)}>
          不导了
        </button>
      </div>
    );
  }
  if (step.at === "preview") {
    return (
      <Preview
        key={step.preview.import}
        first={step.preview}
        into={into}
        waiting={
          finished || going ? "importing" : unsure ? "checking" : undefined
        }
        onOtherBook={
          onOtherBook &&
          (() => {
            drop(step.preview.import);
            onOtherBook();
          })
        }
        onCancel={() => {
          drop(step.preview.import);
          if (unsure) app.tell(UNSURE);
        }}
        onDone={done}
        onGone={(caught) => gone(step.preview.import, caught)}
      />
    );
  }
  if (step.at === "done") {
    return (
      <Receipt
        receipt={step.receipt}
        onAnother={into ? undefined : () => setStep({ at: "choose" })}
      />
    );
  }
  return (
    <div class="ai7-sheet">
      <p>
        选一个稿件文件，先看看分成了哪几章，再决定要不要
        {into ? `导进《${into.info.title}》` : "导进来"}。
      </p>
      <p>可以选 Word 文件（.docx 或旧版 .doc）。原文件不会被改动。</p>
      <button type="button" class="primary" onClick={() => void choose()}>
        选择文件
      </button>
    </div>
  );
}

function Receipt({
  receipt,
  onAnother,
}: {
  receipt: ImportReceipt;
  onAnother?: () => void;
}) {
  const app = useApp();
  /** 导进已经打开过的书，手里那一页还是空的，放掉重新装。有没存的字就先问。 */
  const release = (): boolean =>
    app.release(receipt.book) ||
    !askAboutUnsaved(app, receipt.book, "稿件已经导进去了，那一页还没有换。");
  // 不等编辑点“打开”：他也可能从书库进去。
  useEffect(() => {
    release();
  }, []);

  const open = async (): Promise<void> => {
    try {
      const params = { book: receipt.book };
      const found = await app.client.read({ name: "library.book", params });
      if (found && release()) app.open(found.value.summary);
    } catch (caught) {
      app.fail(caught, { retry: open });
    }
  };
  return (
    <div class="ai7-sheet">
      <h2>导进来了</h2>
      <p>
        {receipt.chapters} 章，{receipt.paragraphs} 段，{receipt.characters}{" "}
        字。
        {receipt.suggestions + receipt.comments > 0 &&
          `带来 ${receipt.suggestions} 条修改建议、${receipt.comments} 条批注。`}
      </p>
      {receipt.items.length > 0 && (
        <ul>
          {receipt.items.map((item) => (
            <li key={`${item.what}-${item.how}`}>{itemLine(item)}</li>
          ))}
        </ul>
      )}
      <UnreadList found={receipt.unread_sources} />
      <button type="button" class="primary" onClick={() => void open()}>
        打开这本书
      </button>{" "}
      {onAnother && (
        <button type="button" onClick={onAnother}>
          再导一本
        </button>
      )}
    </div>
  );
}
