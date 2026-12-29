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
import { askAboutUnsaved } from "./unsaved";
import { itemLine } from "./words";

/** 手里这一份还在不在没问成，隔多久再问。 */
const AGAIN_MS = 1000;

type Step =
  | { at: "choose" }
  | { at: "reading"; import: ImportId }
  | { at: "preview"; preview: ImportPreview }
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
  const receipts = late.flatMap(({ operation, result }) =>
    result?.name === "import.confirm" &&
    (!into || result.value.book === into.id)
      ? [{ id: operation.id, receipt: result.value }]
      : [],
  );
  // 稿次号就是导入号：预览和回执是不是同一份，照它认。
  const isOf = (receipt: ImportReceipt, id: ImportId): boolean =>
    String(receipt.round) === String(id);
  const opened = late.flatMap(({ result }) =>
    result?.name === "import.open" &&
    !dropped.current.has(result.value.import) &&
    !receipts.some(({ receipt }) => isOf(receipt, result.value.import)) &&
    (!into || mine.current.has(result.value.import))
      ? [result.value]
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
      setStep({ at: "preview", preview: opened });
    }
  }, [finished?.id, opened?.import, step.at]);

  // 刷新前确认的一份导成了，可回执已经取不到，不知道是不是手里这一份。去问服务：导成的那一份预览
  // 当场就没了，还在的就是另一份。
  const lost = operations.filter(
    ({ operation: { kind, status }, lost }) =>
      lost &&
      kind.name === "import.confirm" &&
      status.state === "ended" &&
      status.end.result === "succeeded",
  );
  const held = step.at === "preview" ? step.preview.import : undefined;
  const doubt =
    held && lost.length > 0
      ? [held, ...lost.map(({ operation }) => operation.id)].join(" ")
      : undefined;
  /** 问过了，手里这一份还在。 */
  const [cleared, setCleared] = useState<string>();
  useEffect(() => {
    if (!held || !doubt || doubt === cleared) return;
    let left = false;
    let soon: ReturnType<typeof setTimeout> | undefined;
    const look = async (): Promise<void> => {
      try {
        const params = { import: held, after: null };
        await app.client.read({ name: "import.chapters", params });
        if (!left) setCleared(doubt);
      } catch (caught) {
        if (left) return;
        const { error } = toFailure(caught);
        if (error.code === "NOT_FOUND" && error.reason.kind === "import") {
          // 就是这一份，已经在书库里了，角上在说。
          dropped.current.add(held);
          forget(held);
          setStep({ at: "choose" });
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
  }, [doubt]);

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
        importing={
          !!finished ||
          (!!doubt && doubt !== cleared) ||
          // 办成了、回执还没取到的也算：说不定就是这一份，这时不能再确认一次。
          operations.some(
            ({ operation: { kind, status }, late, result, lost }) =>
              kind.name === "import.confirm" &&
              (status.state !== "ended" ||
                (late &&
                  !result &&
                  !lost &&
                  status.end.result === "succeeded")),
          )
        }
        onOtherBook={
          onOtherBook &&
          (() => {
            drop(step.preview.import);
            onOtherBook();
          })
        }
        onCancel={() => drop(step.preview.import)}
        onDone={done}
        onGone={() => {
          forget(step.preview.import);
          setStep({ at: "choose" });
        }}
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
