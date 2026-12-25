// 从备份恢复，和把一份备份合并进来。先打开备份包看清楚，编辑点了才动现在的书库。

import { useState } from "preact/hooks";
import type { BackupPreview } from "../../generated/BackupPreview";
import type { BackupScope } from "../../generated/BackupScope";
import type { BookId } from "../../generated/BookId";
import type { Cursor } from "../../generated/Cursor";
import type { MergePreview } from "../../generated/MergePreview";
import type { MergeReport } from "../../generated/MergeReport";
import type { MergeSide } from "../../generated/MergeSide";
import type { PackageId } from "../../generated/PackageId";
import type { RestoredBackup } from "../../generated/RestoredBackup";
import { useApp } from "../../shell/context";
import { ServiceFailure } from "../../transport/frame";
import { randomId } from "../../transport/id";
import { Pages } from "./list";
import {
  HERE,
  keptLine,
  missingLine,
  NO_UNDO,
  resultLine,
  WHAT,
  when,
} from "./words";

type Step =
  | { at: "choose" }
  | { at: "busy"; words: string }
  | { at: "preview" }
  /** 恢复以前再问一遍。 */
  | { at: "confirm"; scope: BackupScope; title?: string }
  | { at: "merge"; merge: MergePreview }
  /** `only` 是换下来的只有这一本书，不是整个书库。 */
  | { at: "restored"; result: RestoredBackup; only: boolean }
  | { at: "merged"; report: MergeReport };

interface Picks {
  choices: Record<string, MergeSide>;
  /** 没有逐条选的用哪边。 */
  others: MergeSide | null;
}

const NO_PICKS: Picks = { choices: {}, others: null };

export function Package({ onBack }: { onBack: () => void }) {
  const app = useApp();
  const [opened, setOpened] = useState<{
    path: string;
    preview: BackupPreview;
  }>();
  const [step, setStep] = useState<Step>({ at: "choose" });
  /** 合并时选过的。放在这里，没合成回来还在。 */
  const [picks, setPicks] = useState<Picks>(NO_PICKS);

  const close = (id: PackageId): void => {
    // 关不关得掉都不碍事：服务下次启动会清掉。
    void app.client
      .act({ name: "backup.close", params: { package: id } })
      .catch(() => {});
  };

  const leave = (): void => {
    if (opened) close(opened.preview.package);
    setOpened(undefined);
    setStep({ at: "choose" });
    onBack();
  };

  const choose = async (): Promise<void> => {
    try {
      const picked = await app.host.pickFile("package");
      if (!picked) return;
      if (opened) close(opened.preview.package);
      setOpened(undefined);
      setStep({ at: "busy", words: "正在打开备份包，先核对一遍…" });
      const params = {
        package: randomId<PackageId>(),
        file: picked.token,
      };
      const preview = await app.client.act({ name: "backup.open", params });
      setOpened({ path: picked.path, preview });
      setStep({ at: "preview" });
    } catch (caught) {
      setStep({ at: "choose" });
      app.fail(caught, {
        choose_another_package: choose,
        choose_another_file: choose,
      });
    }
  };

  /** 把这些书打开着的页面放掉。有一本还有没存好的文字，就说出来，什么都不做。 */
  const letGo = (books: BookId[]): boolean => {
    const unsaved = books.find((id) => app.session(id)?.unsaved);
    if (unsaved) {
      const { title } = app.session(unsaved)!.book.value.info;
      app.notice.set({
        text: `《${title}》还有没存好的文字，现在什么都没有动。先打开它，等存好了再来。`,
        buttons: [["知道了", () => app.notice.set(undefined)]],
      });
      return false;
    }
    for (const id of books) app.release(id);
    return true;
  };

  const restore = async (scope: BackupScope): Promise<void> => {
    const { preview } = opened!;
    const books =
      scope.kind === "book"
        ? [scope.book]
        : [
            ...preview.books.map(({ book }) => book.id),
            ...preview.only_here.map(({ id }) => id),
          ];
    if (!letGo(books)) return;
    setStep({ at: "busy", words: "正在从备份恢复，请不要关掉软件…" });
    try {
      const params = { package: preview.package, scope };
      const result = await app.client.act({ name: "backup.restore", params });
      for (const id of books) app.release(id);
      app.cache.changed("catalog");
      // 现在的书库里没有的书，要整个书库一起换，换下来的就是整个书库。
      const only =
        scope.kind === "book" &&
        preview.books.some(
          ({ book, here }) => book.id === scope.book && here !== "absent",
        );
      setStep({ at: "restored", result, only });
    } catch (caught) {
      app.cache.changed("catalog");
      setStep({ at: "preview" });
      const one = preview.books.find(
        ({ book, here }) =>
          scope.kind === "book" &&
          book.id === scope.book &&
          here === "unreadable",
      );
      // 列着的、读不出来的书换得成。换不成又说读不出来的，是没有列着的那一种。
      if (
        one &&
        caught instanceof ServiceFailure &&
        caught.error.code === "STORAGE_FAILED" &&
        caught.error.reason.kind === "unreadable"
      ) {
        app.notice.set({
          text: `《${one.book.title}》没有恢复，什么都没有动。它的文件还在，书库里却没有列着，里面可能有备份以后写的字，所以没有换掉它。先把那个文件挪到别处收好，再来恢复这一本。`,
          buttons: [["知道了", () => app.notice.set(undefined)]],
        });
        return;
      }
      app.fail(caught, { choose_another_package: choose });
    }
  };

  const compare = async (): Promise<void> => {
    setStep({ at: "busy", words: "正在比较两边…" });
    try {
      const params = { package: opened!.preview.package };
      const merge = await app.client.act({ name: "merge.open", params });
      setPicks(NO_PICKS);
      setStep({ at: "merge", merge });
    } catch (caught) {
      setStep({ at: "preview" });
      app.fail(caught, { retry: compare });
    }
  };

  const apply = async (merge: MergePreview): Promise<void> => {
    const { choices, others } = picks;
    setStep({ at: "busy", words: "正在合并，请不要关掉软件…" });
    try {
      // 合并会动到的书，打开着的页面要放掉。
      const books: BookId[] = [];
      let after: Cursor | null = null;
      do {
        const params: { package: PackageId; after: Cursor | null } = {
          package: merge.package,
          after,
        };
        const read = await app.client.read({ name: "merge.books", params });
        for (const one of read!.value.items) {
          if (["updated", "removed", "conflicts"].includes(one.result.result)) {
            books.push(one.book.id);
          }
        }
        after = read!.value.next;
      } while (after);
      if (!letGo(books)) {
        setStep({ at: "merge", merge });
        return;
      }
      const params = {
        package: merge.package,
        choices: Object.entries(choices).map(([record, take]) => ({
          record,
          take,
        })),
        others,
      };
      const report = await app.client.act({ name: "merge.apply", params });
      for (const id of books) app.release(id);
      app.cache.changed("catalog");
      setStep({ at: "merged", report });
    } catch (caught) {
      app.cache.changed("catalog");
      setStep({ at: "merge", merge });
      // 书库在比较以后又改过：重新比一遍。
      app.fail(caught, { refresh_compare: compare });
    }
  };

  return (
    <>
      <button type="button" disabled={step.at === "busy"} onClick={leave}>
        返回书库
      </button>
      <h2>从备份恢复或合并</h2>
      {step.at === "choose" && (
        <>
          <p>
            选一份备份包，先看看里面有什么、和现在差在哪里。选完以后，现在的书库还不会变。
          </p>
          <button type="button" class="primary" onClick={() => void choose()}>
            选择备份包
          </button>
        </>
      )}
      {step.at === "busy" && <p role="status">{step.words}</p>}
      {step.at === "preview" && opened && (
        <Contents
          path={opened.path}
          preview={opened.preview}
          onRestore={(scope, title) =>
            setStep({
              at: "confirm",
              scope,
              ...(title === undefined ? {} : { title }),
            })
          }
          onMerge={() => void compare()}
          onChoose={() => void choose()}
        />
      )}
      {step.at === "confirm" && opened && (
        <Confirm
          preview={opened.preview}
          scope={step.scope}
          title={step.title}
          onYes={() => void restore(step.scope)}
          onNo={() => setStep({ at: "preview" })}
        />
      )}
      {step.at === "merge" && (
        <Merge
          key={step.merge.package}
          merge={step.merge}
          picks={picks}
          onPicks={setPicks}
          onApply={() => void apply(step.merge)}
          onCancel={() => setStep({ at: "preview" })}
        />
      )}
      {step.at === "restored" && (
        <>
          <p>恢复好了，{step.result.books} 本书。</p>
          <p class="ai7-path">
            {keptLine(step.result.replaced, step.only ? "这一本书" : "书库")}
          </p>
          {step.only && (
            <p>
              以后再和别的电脑合并，那边比这份备份新的改动可能又会合进来。合并以前的比较里看得到，不想要就先别合。
            </p>
          )}
          {step.result.restarting && <Restarting />}
        </>
      )}
      {step.at === "merged" && <Report report={step.report} />}
    </>
  );
}

function Restarting() {
  return <p>书库换过了，软件要重新接上后台，稍等一下再接着做。</p>;
}

function Contents({
  path,
  preview,
  onRestore,
  onMerge,
  onChoose,
}: {
  path: string;
  preview: BackupPreview;
  onRestore: (scope: BackupScope, title?: string) => void;
  onMerge: () => void;
  onChoose: () => void;
}) {
  const { scope, books, missing, only_here, library_unreadable } = preview;
  const whole = scope.kind === "library";
  return (
    <>
      <p class="ai7-path">{path}</p>
      <p>
        {whole ? "这是整个书库的备份" : "这份备份包里只有一本书"}，
        {when(preview.created_at)}做的。
      </p>
      {missing.length > 0 && (
        <div class="ai7-attention">
          <p>做这份备份时，有些东西是坏的，没有带上：</p>
          <ul>
            {missing.map((one, at) => (
              <li key={at}>{missingLine(one)}</li>
            ))}
          </ul>
        </div>
      )}
      {library_unreadable && (
        <div class="ai7-attention">
          <p>
            现在的书库总目录坏了或者不见了，列不出现有的书，所以没法逐本比，也不能只恢复一本或者合并。
            {whole
              ? "可以用这份备份换掉整个书库。"
              : "请另选一份整个书库的备份。"}
          </p>
        </div>
      )}
      {books.length === 0 ? (
        <p>这份备份包里没有书。</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>书</th>
              <th>和现在比</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {books.map(({ book, here, removed }) => (
              <tr key={book.id}>
                <td>《{book.title}》</td>
                <td>
                  {library_unreadable ? "没法比" : HERE[here]}
                  {removed && "，现在在“删掉的书”里"}
                </td>
                <td>
                  {!library_unreadable && (
                    <button
                      type="button"
                      aria-label={`只恢复《${book.title}》`}
                      onClick={() =>
                        onRestore({ kind: "book", book: book.id }, book.title)
                      }
                    >
                      只恢复这一本
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {only_here.length > 0 && (
        <p>
          现在的书库里有、这份备份里没有的书：
          {only_here.map(({ title }) => `《${title}》`).join("")}
        </p>
      )}
      {books.length > 0 && (
        <p>
          {!library_unreadable && (
            <>
              <button type="button" class="primary" onClick={onMerge}>
                合并进现在的书库
              </button>{" "}
            </>
          )}
          {whole && (
            <button type="button" onClick={() => onRestore(scope)}>
              用这份备份换掉整个书库
            </button>
          )}
        </p>
      )}
      {!whole && <p>只有一本书的备份包，不能拿来换掉整个书库。</p>}
      <button type="button" onClick={onChoose}>
        换一份备份包
      </button>
    </>
  );
}

function Confirm({
  preview,
  scope,
  title,
  onYes,
  onNo,
}: {
  preview: BackupPreview;
  scope: BackupScope;
  title: string | undefined;
  onYes: () => void;
  onNo: () => void;
}) {
  const newer = preview.books.filter(
    ({ book, here }) =>
      (here === "newer_here" || here === "both_changed") &&
      (scope.kind === "library" || scope.book === book.id),
  );
  const brokenThere = preview.missing.flatMap((one) =>
    one.what === "book" ? [`《${one.book.title}》`] : [],
  );
  const one =
    scope.kind === "book"
      ? preview.books.find(({ book }) => book.id === scope.book)
      : undefined;
  const unreadable = preview.library_unreadable
    ? []
    : preview.books.filter(
        ({ book, here }) =>
          here === "unreadable" &&
          (scope.kind === "library" || scope.book === book.id),
      );
  return (
    <div class="ai7-attention">
      {scope.kind === "library" ? (
        <>
          <p>
            整个书库会换成备份里的样子。备份以后新加的、改过的，换完就不在书库里了。
          </p>
          {preview.library_unreadable && (
            <p>
              现在的书库总目录坏了或者不见了，说不出哪些书只有现在的书库里有。换完以后，备份里没有的书不会列在书库里。
            </p>
          )}
          {preview.only_here.length > 0 && (
            <p>
              这些书备份里没有，换完书库里就没有了：
              {preview.only_here.map((one) => `《${one.title}》`).join("")}
            </p>
          )}
          {brokenThere.length > 0 && (
            <p>
              备份里没有带上{brokenThere.join("")}
              。现在书库里的这几本要是还能读，会留下来。
            </p>
          )}
        </>
      ) : (
        <>
          <p>《{title}》会换成备份里的样子，别的书不动。</p>
          {one?.removed ? (
            <p>它现在在“删掉的书”里，恢复以后会回到书库。</p>
          ) : (
            one &&
            one.here !== "absent" && <p>书名、作者、责编和书系还用现在的。</p>
          )}
        </>
      )}
      {newer.length > 0 && (
        <p>
          注意：{newer.map(({ book }) => `《${book.title}》`).join("")}
          在现在的书库里有备份以后的改动。想两边都留着，请改用“合并进现在的书库”。
        </p>
      )}
      {unreadable.length > 0 && (
        <p>
          现在书库里的
          {unreadable.map(({ book }) => `《${book.title}》`).join("")}
          读不出来，或者有它的文件、书库里却没有列着，不知道备份以后有没有改过。
        </p>
      )}
      <p>换之前会先把现在的内容另存一份。</p>
      <button type="button" onClick={onYes}>
        确认恢复
      </button>{" "}
      <button type="button" onClick={onNo}>
        先不恢复
      </button>
    </div>
  );
}

function Lines({ lines }: { lines: MergePreview["lines"] }) {
  if (lines.length === 0) return null;
  return (
    <table>
      <thead>
        <tr>
          <th />
          <th>新增</th>
          <th>两边一样</th>
          <th>取备份里的</th>
          <th>保持现在的</th>
          <th>两边都改过</th>
        </tr>
      </thead>
      <tbody>
        {lines.map((line) => (
          <tr key={line.what}>
            <th>{WHAT[line.what]}</th>
            <td>{line.added}</td>
            <td>{line.same}</td>
            <td>{line.updated}</td>
            <td>{line.kept}</td>
            <td>{line.conflicts}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** 正文或者批注里有要选的：没选上的那边整本正文会存成版本。 */
const asksText = (lines: MergePreview["lines"]): boolean =>
  lines.some(
    ({ what, conflicts }) =>
      (what === "text" || what === "marks") && conflicts > 0,
  );

/** 可能有一本书，正文里有的段用现在的、有的段取备份里的。数是全部书加在一起的，说不准是不是同一本。 */
const mixesText = (lines: MergePreview["lines"]): boolean =>
  lines.some(
    ({ what, updated, kept, conflicts }) =>
      what === "text" && updated > 0 && kept + conflicts > 0,
  );

function Merge({
  merge,
  picks,
  onPicks,
  onApply,
  onCancel,
}: {
  merge: MergePreview;
  picks: Picks;
  onPicks: (change: (picks: Picks) => Picks) => void;
  onApply: () => void;
  onCancel: () => void;
}) {
  const { choices, others } = picks;
  const chosen = Object.keys(choices).length;
  const ready = others !== null || chosen >= merge.conflicts;
  return (
    <>
      <h3>合并以后会怎样</h3>
      <Lines lines={merge.lines} />
      {merge.left_out.includes("settings") && (
        <p>只留在本机的设置不会合过来。</p>
      )}
      <ul>
        <Pages
          op={{
            name: "merge.books",
            params: { package: merge.package, after: null },
          }}
          render={(items) =>
            items.map(({ book, result }) => (
              <li key={book.id}>
                《{book.title}》：{resultLine(result)}
              </li>
            ))
          }
        />
      </ul>
      {merge.conflicts > 0 && (
        <>
          <h3>两边都改过的 {merge.conflicts} 处，请你选</h3>
          <label>
            没有一处处选的，都
            <select
              value={others ?? ""}
              onChange={(event) => {
                const side = (event.currentTarget.value || null) as MergeSide;
                onPicks((now) => ({ ...now, others: side }));
              }}
            >
              <option value="">还没定</option>
              <option value="ours">用现在的</option>
              <option value="theirs">用备份里的</option>
            </select>
          </label>
          {asksText(merge.lines) && (
            <p>
              正文和批注里只要有一处要选，没选上的那一边，整本正文都会存成这本书的一个版本，以后找得回来。
            </p>
          )}
          <Pages
            op={{
              name: "merge.conflicts",
              params: { package: merge.package, after: null },
            }}
            render={(items) =>
              items.map((one) => (
                <fieldset key={one.record}>
                  <legend>
                    {one.book ? `《${one.book.title}》` : "全社共用"}·
                    {WHAT[one.what]}
                  </legend>
                  {(["ours", "theirs"] as const).map((side) => (
                    <label key={side}>
                      <input
                        type="radio"
                        name={one.record}
                        checked={choices[one.record] === side}
                        onChange={() =>
                          onPicks((now) => ({
                            ...now,
                            choices: { ...now.choices, [one.record]: side },
                          }))
                        }
                      />
                      {side === "ours" ? "用现在的：" : "用备份里的："}
                      <span class="ai7-side-text">{one[side] ?? "删掉了"}</span>
                    </label>
                  ))}
                  {one.what === "text" && !one.record.includes("/") && (
                    <p>
                      两边都动过这本书的正文，又不能一段对一段地比，所以整本选一边。批注和修改建议也只留选中那一边的。
                    </p>
                  )}
                </fieldset>
              ))
            }
          />
          {!ready && <p>已经选了 {chosen} 处。</p>}
        </>
      )}
      {mixesText(merge.lines) && (
        <p>
          要是一本书两边都改过字，又是一段一段合起来的，合并以前的整本正文也会存成那本书的一个版本。
        </p>
      )}
      <p>合并之前会先把现在的内容另存一份。{NO_UNDO}</p>
      <button type="button" class="primary" disabled={!ready} onClick={onApply}>
        开始合并
      </button>{" "}
      <button type="button" onClick={onCancel}>
        先不合并
      </button>
    </>
  );
}

function Report({ report }: { report: MergeReport }) {
  // 没有另存、也不用重新接上，就是什么都没有动。
  if (!report.replaced && !report.restarting) {
    return <p>没有要合进来的改动，书库没有变。</p>;
  }
  return (
    <>
      <p>合并好了。</p>
      <Lines lines={report.lines} />
      {asksText(report.lines) && (
        <p>没选上的那一边，整本正文在这本书的版本里能找到。</p>
      )}
      {mixesText(report.lines) && (
        <p>
          两边都改过字、一段一段合起来的书，合并以前的整本正文在那本书的版本里能找到。
        </p>
      )}
      <p>{NO_UNDO}</p>
      <p class="ai7-path">{keptLine(report.replaced, "书库")}</p>
      {report.restarting && <Restarting />}
    </>
  );
}
