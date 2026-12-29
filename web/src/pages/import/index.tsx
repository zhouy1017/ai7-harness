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

  // 页面刷新以后，读文件和导入的回话没人收，从长操作里取。
  const late = operations.filter((one) => one.late && one.result);
  const finished = late.find(
    ({ result }) =>
      result?.name === "import.confirm" &&
      (!into || result.value.book === into.id),
  );
  const opened = late.find(
    ({ result }) =>
      result?.name === "import.open" &&
      (!into || mine.current.has(result.value.import)),
  );
  // 手里正有另一份的，不去换掉它：没有收的回执角上会说，等手里的办完再摆。
  useEffect(() => {
    if (step.at !== "choose") return;
    if (finished?.result?.name === "import.confirm") {
      const receipt = finished.result.value;
      setStep({ at: "done", receipt });
      app.operations.dismiss(finished.operation.id);
      forget(receipt);
    } else if (opened?.result?.name === "import.open") {
      const preview = opened.result.value;
      if (!dropped.current.has(preview.import)) {
        setStep({ at: "preview", preview });
      }
    }
  }, [finished?.operation.id, opened?.operation.id, step.at]);

  /** 读文件的那几条结果用完了，刷新以后不再翻出来。带着回执的，只收它自己那一份：稿次号就是导入号。 */
  const forget = (receipt?: ImportReceipt): void => {
    for (const { operation, result } of app.operations.all.value) {
      const { kind, status, id } = operation;
      const other =
        receipt &&
        result?.name === "import.open" &&
        String(result.value.import) !== String(receipt.round);
      if (kind.name === "import.open" && status.state === "ended" && !other) {
        app.operations.dismiss(id);
      }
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
    forget();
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
        importing={operations.some(
          ({ operation: { kind, status } }) =>
            kind.name === "import.confirm" && status.state !== "ended",
        )}
        onOtherBook={
          onOtherBook &&
          (() => {
            drop(step.preview.import);
            onOtherBook();
          })
        }
        onCancel={() => drop(step.preview.import)}
        onDone={(receipt) => {
          forget();
          setStep({ at: "done", receipt });
        }}
        onGone={() => {
          forget();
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
