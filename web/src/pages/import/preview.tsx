// 一份还没确认的导入：改章节、看问题、定书名，确认。

import { useEffect, useRef, useState } from "preact/hooks";
import type { BookId } from "../../generated/BookId";
import type { BookSummary } from "../../generated/BookSummary";
import type { Cursor } from "../../generated/Cursor";
import type { ImportChange } from "../../generated/ImportChange";
import type { ImportChapter } from "../../generated/ImportChapter";
import type { ImportIssue } from "../../generated/ImportIssue";
import type { ImportPreview } from "../../generated/ImportPreview";
import type { ImportReceipt } from "../../generated/ImportReceipt";
import type { ImportText } from "../../generated/ImportText";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { Page } from "../../generated/Page";
import type { RevisionChoice } from "../../generated/RevisionChoice";
import { useApp } from "../../shell/context";
import type { Steps } from "../../shell/nextStep";
import { toFailure } from "../../transport/host";
import { randomId } from "../../transport/id";
import { useTold } from "../library/told";
import { UnreadList } from "./unread";
import { askAboutUnsaved } from "./unsaved";
import { issueLine, itemLine } from "./words";

/** 正文一页多少段，和服务一致。 */
const PAGE = 200;

interface Lists {
  chapters: ImportChapter[];
  issues: ImportIssue[];
}

export function Preview({
  first,
  into: target,
  waiting,
  onOtherBook,
  onCancel,
  onDone,
  onGone,
}: {
  first: ImportPreview;
  /** 导进这本书；不带就是新书。 */
  into?: BookSummary;
  /**
   * 先不能改、不能确认：`importing` 是服务里有一份正在导，`checking` 是刷新以前读的，还没问准
   * 它是不是已经导进去了，这时可以不等。
   */
  waiting?: "importing" | "checking" | undefined;
  onOtherBook?: (() => void) | undefined;
  onCancel: () => void;
  onDone: (receipt: ImportReceipt) => void;
  /** 服务里已经没有这一份了，带着它的回答。 */
  onGone: (caught: unknown) => void;
}) {
  const app = useApp();
  const id = first.import;
  const [preview, setPreview] = useState(first);
  const [lists, setLists] = useState<Lists>();
  const [text, setText] = useState<{ skip: number; page: ImportText }>();
  const [title, setTitle] = useState(first.title);
  const [revisions, setRevisions] = useState<RevisionChoice>("as_marks");
  const [confirming, setConfirming] = useState(false);
  /** 正看着正文的哪一段。 */
  const [at, setAt] = useState(0);
  const skip = Math.floor(at / PAGE) * PAGE;
  // 新书和稿件的号定一次：确认没成再点，还是这两个。
  const [ids] = useState(() => ({
    book: randomId<BookId>(),
    manuscript: randomId<ManuscriptId>(),
  }));
  /** 改动一个接一个做，确认排在最后。 */
  const queue = useRef(Promise.resolve());
  const shown = useRef(skip);
  shown.current = skip;

  /** 上一次没办成时说的话。办成了、这一份不在眼前了都要收走。 */
  const told = useTold();

  /** `cut` 是这件事什么都不写的，被断开打断时说的话。 */
  const failed = (caught: unknown, steps: Steps = {}, cut?: string): void => {
    const { error } = toFailure(caught);
    const closed = error.code === "NOT_FOUND" && error.reason.kind === "import";
    // 这一份已经不在眼前了：什么都不写的事不用说，确认没成的照说，不带按钮。
    if (told.gone) {
      if (!cut && !closed) app.fail(caught);
      return;
    }
    // 预览没了，回去重新选。话由那一页说，不带这一份的按钮。
    if (closed) {
      onGone(caught);
      return;
    }
    const offered: Steps = {
      choose_another_file: onCancel,
      ...(onOtherBook && { choose_another_book: onOtherBook }),
      ...steps,
    };
    told.notice = cut
      ? app.failReading(caught, cut, offered)
      : app.fail(caught, offered);
  };

  const all = async <Item,>(
    name: "import.chapters" | "import.issues",
  ): Promise<Item[]> => {
    const items: Item[] = [];
    let after: Cursor | null = null;
    do {
      const params: { import: typeof id; after: Cursor | null } = {
        import: id,
        after,
      };
      const read = await app.client.read({ name, params });
      const page = read!.value as unknown as Page<Item>;
      items.push(...page.items);
      after = page.next;
    } while (after !== null);
    return items;
  };

  const readText = async (from: number): Promise<void> => {
    const params = { import: id, skip: from };
    const read = await app.client.read({ name: "import.text", params });
    if (from === shown.current) setText({ skip: from, page: read!.value });
  };

  const reload = async (): Promise<void> => {
    const [chapters, issues] = await Promise.all([
      all<ImportChapter>("import.chapters"),
      all<ImportIssue>("import.issues"),
    ]);
    setLists({ chapters, issues });
    await readText(shown.current);
  };

  useEffect(() => {
    void reload().catch(failed);
  }, []);
  useEffect(() => {
    if (lists) void readText(skip).catch(failed);
  }, [skip]);

  const adjust = (change: ImportChange): Promise<void> => {
    queue.current = queue.current.then(async () => {
      try {
        const params = { import: id, changes: [change] };
        setPreview(await app.client.act({ name: "import.adjust", params }));
        app.readAgain();
        await reload();
      } catch (caught) {
        failed(caught, {}, "刚才这处章节没有改成，什么都没有存。");
      }
    });
    return queue.current;
  };

  const confirm = async (): Promise<void> => {
    if (target && askAboutUnsaved(app, target.id, "现在什么都没有导进去。")) {
      return;
    }
    setConfirming(true);
    await queue.current;
    try {
      const into = target
        ? { kind: "empty_book" as const, manuscript: target.manuscript }
        : { kind: "new_book" as const, ...ids, title: title.trim() };
      const params = { import: id, into, revisions };
      const receipt = await app.client.act({ name: "import.confirm", params });
      app.withdraw(told.notice);
      onDone(receipt);
    } catch (caught) {
      setConfirming(false);
      // 说不准导成了没有的，照样再确认一次：服务换过一个，预览没有了，导过的答那一份回执，没导过的导不了。
      failed(caught, { retry: confirm, check_status: confirm });
    }
  };

  const see = (paragraph: number): void => {
    setAt(paragraph);
    requestAnimationFrame(() =>
      document
        .getElementById(`import-p${paragraph}`)
        ?.scrollIntoView({ block: "center" }),
    );
  };

  const busy = confirming || !!waiting;
  const marked = preview.revisions + preview.comments > 0;
  return (
    <div class="ai7-sheet ai7-import">
      {/* 正在导的时候改的都用不上，导完就没了，所以先不让改。 */}
      <fieldset class="ai7-import-form" disabled={busy}>
        <p>
          {preview.file_name}：{lists?.chapters.length ?? preview.chapters} 章，
          {preview.paragraphs} 段，
          {preview.characters} 字。
          {preview.converted && "这是旧格式的文件，已经转换过。"}
          确认以前什么都没有存。
        </p>
        {target ? (
          <p>导进《{target.info.title}》。</p>
        ) : (
          <label class="ai7-import-title">
            书名
            <input
              value={title}
              onInput={(event) => setTitle(event.currentTarget.value)}
            />
          </label>
        )}

        {marked && (
          <fieldset>
            <legend>
              原稿里有 {preview.revisions} 处修改、{preview.comments} 条批注
            </legend>
            {preview.own_comments > 0 && (
              <p>其中 {preview.own_comments} 条批注是从这里导出去的。</p>
            )}
            {(
              [
                ["as_marks", "转成修改建议和批注，逐条处理"],
                ["into_text", "修改直接并进正文，批注不带"],
              ] as const
            ).map(([value, label]) => (
              <label key={value}>
                <input
                  type="radio"
                  name="revisions"
                  checked={revisions === value}
                  onChange={() => setRevisions(value)}
                />
                {label}
              </label>
            ))}
          </fieldset>
        )}

        {preview.items.length > 0 && (
          <section aria-label="带进来会怎样">
            <h2>带进来会怎样</h2>
            <ul>
              {preview.items.map((item) => (
                <li key={`${item.what}-${item.how}`}>{itemLine(item)}</li>
              ))}
            </ul>
          </section>
        )}

        <UnreadList found={preview.unread_sources} />

        {lists && lists.issues.length > 0 && (
          <section aria-label="请看一看">
            <h2>请看一看（{lists.issues.length} 处）</h2>
            <ul>
              {lists.issues.map((issue, nth) => (
                <li key={nth}>
                  <button type="button" onClick={() => see(issue.paragraph)}>
                    第 {issue.paragraph + 1} 段
                  </button>{" "}
                  {issueLine(issue)}
                  {issue.excerpt && <q>{issue.excerpt}</q>}
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-label="章节">
          <h2>章节</h2>
          <button type="button" onClick={() => adjust({ kind: "one_chapter" })}>
            整本作为一章
          </button>
          {!lists && <p>正在读…</p>}
          <ol class="ai7-chapters">
            {lists?.chapters.map((chapter, nth) => (
              <li key={chapter.paragraph}>
                <ChapterName
                  label={`第 ${nth + 1} 项章名`}
                  title={chapter.title}
                  rename={(title) =>
                    adjust({
                      kind: "rename",
                      paragraph: chapter.paragraph,
                      title,
                    })
                  }
                />
                <small>
                  第 {chapter.paragraph + 1} 段起，{chapter.paragraphs} 段，
                  {chapter.characters} 字
                  {!chapter.styled && "，原稿里没有设标题样式"}
                </small>
                <button type="button" onClick={() => see(chapter.paragraph)}>
                  看看这里
                </button>
                {nth > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      adjust({ kind: "join", paragraph: chapter.paragraph })
                    }
                  >
                    并到上一章
                  </button>
                )}
              </li>
            ))}
          </ol>
        </section>

        <section aria-label="正文">
          <h2>正文</h2>
          {text && (
            <Pager
              skip={text.skip}
              total={text.page.total}
              go={(to) => see(to)}
            />
          )}
          <div class="ai7-import-text">
            {text?.page.paragraphs.map((paragraph, index) => {
              const nth = text.skip + index;
              return (
                <div
                  key={nth}
                  id={`import-p${nth}`}
                  data-opens={paragraph.opens || undefined}
                >
                  <small>{nth + 1}</small>
                  <p data-level={paragraph.level || undefined}>
                    {paragraph.text}
                  </p>
                  <span>
                    <button
                      type="button"
                      onClick={() =>
                        adjust({
                          kind: paragraph.opens ? "join" : "open",
                          paragraph: nth,
                        })
                      }
                    >
                      {paragraph.opens ? "不从这里分章" : "从这里分章"}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        adjust({
                          kind: "level",
                          paragraph: nth,
                          level: paragraph.level ? 0 : 1,
                        })
                      }
                    >
                      {paragraph.level ? "取消标题" : "设为标题"}
                    </button>
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      </fieldset>
      <div class="ai7-import-end">
        <button
          type="button"
          class="primary"
          disabled={busy || (!target && !title.trim()) || !lists}
          onClick={() => void confirm()}
        >
          {!confirming && waiting === "checking"
            ? "正在核对导进去没有…"
            : busy
              ? "正在导进来…"
              : "确认导入"}
        </button>
        <button
          type="button"
          disabled={confirming || waiting === "importing"}
          onClick={onCancel}
        >
          取消
        </button>
      </div>
    </div>
  );
}

function Pager({
  skip,
  total,
  go,
}: {
  skip: number;
  total: number;
  go: (paragraph: number) => void;
}) {
  if (total <= PAGE) return null;
  return (
    <p>
      <button
        type="button"
        disabled={skip === 0}
        onClick={() => go(skip - PAGE)}
      >
        上一页
      </button>{" "}
      第 {skip + 1} 到 {Math.min(skip + PAGE, total)} 段，共 {total} 段{" "}
      <button
        type="button"
        disabled={skip + PAGE >= total}
        onClick={() => go(skip + PAGE)}
      >
        下一页
      </button>
    </p>
  );
}

/** 正在改的章名自己记着：别的改动刷新了预览，也不盖掉打到一半的字。 */
function ChapterName({
  label,
  title,
  rename,
}: {
  label: string;
  title: string;
  rename: (title: string) => Promise<void>;
}) {
  const [typed, setTyped] = useState<string>();
  return (
    <input
      aria-label={label}
      value={typed ?? title}
      onInput={(event) => setTyped(event.currentTarget.value)}
      onChange={(event) => {
        const sent = event.currentTarget.value;
        // 改完或没改成都照服务里的；这期间又接着打的留着。
        void rename(sent).then(() =>
          setTyped((now) => (now === sent ? undefined : now)),
        );
      }}
    />
  );
}
