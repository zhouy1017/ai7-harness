import { useEffect, useState } from "preact/hooks";
import type { LegacyCategory } from "../../generated/LegacyCategory";
import type { LegacyFound } from "../../generated/LegacyFound";
import type { LegacyLine } from "../../generated/LegacyLine";
import type { LegacyPreview } from "../../generated/LegacyPreview";
import type { LegacyReport } from "../../generated/LegacyReport";
import type { ServiceError } from "../../generated/ServiceError";
import { useApp, useShown } from "../../shell/context";
import { errorText } from "../../shell/errorText";
import { useStore } from "../../shell/store";
import { Running, size, useData } from "./pieces";

/**
 * 这台电脑上有没有旧版，有没有没导完的。`again` 变了就再问一次。
 */
export function useFound(again: unknown) {
  const app = useApp();
  const shown = useShown();
  const link = useStore(app.link);
  const [found, setFound] = useState<LegacyFound | "failed">();
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!shown || link.state !== "ready") return;
    let gone = false;
    app.client.read({ name: "legacy.find", params: {} }).then(
      (read) => !gone && read && setFound(read.value),
      () => !gone && setFound("failed"),
    );
    return () => {
      gone = true;
    };
  }, [app, shown, link, again, asked]);
  return { found, retry: () => setAsked(asked + 1) };
}

/** 从旧版导入：找到、预览、导入、对账。 */
export function Legacy() {
  const { app, session, state, ready } = useData();
  const slot = state.legacy;
  const busy = slot?.job.at === "busy";
  const { found, retry } = useFound(slot?.job.at);
  const [folder, setTyped] = useState(session.folder);
  const setFolder = (now: string): void => setTyped((session.folder = now));

  const preview = async (from: string): Promise<void> => {
    session.remember({ folder: from });
    await session.run("legacy.preview", () =>
      app.client.act({ name: "legacy.preview", params: { folder: from } }),
    );
  };
  const start = async (from: string): Promise<void> => {
    await session.run("legacy.import", () =>
      app.client.act({ name: "legacy.import", params: { folder: from } }),
    );
  };
  const choose = async (): Promise<void> => {
    try {
      const picked = await app.host.pickFolder?.();
      if (picked === undefined) return;
      setFolder(picked);
      // 看一看什么也不写，不用再点一次。
      await preview(picked);
    } catch (caught) {
      app.fail(caught);
    }
  };
  // 从资源管理器复制来的路径带着引号。
  const typed = folder.trim().replace(/^"(.*)"$/, "$1");
  const known = found === "failed" ? undefined : found;
  const off = !ready || busy;

  return (
    <section class="ai7-data" aria-labelledby="ai7-legacy">
      <h2 id="ai7-legacy">从旧版导入</h2>
      <p>把旧版里的书稿和记录带进新版。旧版的内容原样保留，不会改动。</p>
      {found === "failed" && (
        <p>
          没能查到这台电脑上有没有旧版。
          <button type="button" disabled={!ready} onClick={retry}>
            再查一次
          </button>
        </p>
      )}
      {known?.unfinished && !busy && (
        <div class="ai7-attention">
          <p>上次从旧版导入没有导完。已经导进来的都在，接着导会从那里继续。</p>
          <p class="ai7-path">{known.unfinished}</p>
          <button
            type="button"
            disabled={off}
            onClick={() => void preview(known.unfinished!)}
          >
            看看还剩什么
          </button>
        </div>
      )}
      {known?.found && (
        <div>
          <p>在这台电脑上找到了旧版的书稿：</p>
          <p class="ai7-path">{known.found}</p>
          <button
            type="button"
            class="primary"
            disabled={off}
            onClick={() => void preview(known.found!)}
          >
            看看能导入什么
          </button>
        </div>
      )}
      {known && !known.found && !known.unfinished && (
        <p>没有找到旧版的书稿。放在别处的话，在下面选它的文件夹。</p>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (typed && !off) void preview(typed);
        }}
      >
        <label>
          旧版放数据的文件夹
          <input
            value={folder}
            placeholder="在文件夹窗口里复制地址，粘贴到这里"
            onInput={(event) => setFolder(event.currentTarget.value)}
          />
        </label>
        <button type="button" disabled={off} onClick={() => void choose()}>
          选文件夹
        </button>
        <button type="submit" disabled={off || !typed}>
          看看这个文件夹
        </button>
      </form>
      <div aria-live="polite">
        <Progress
          off={off}
          start={() => {
            const from = session.places.folder;
            if (from) void start(from);
          }}
        />
      </div>
    </section>
  );
}

function Progress({ off, start }: { off: boolean; start(): void }) {
  const { session, state } = useData();
  const slot = state.legacy;
  if (slot?.kind === "legacy.preview") {
    const { job } = slot;
    if (job.at === "busy") {
      return <Running words="正在看旧版里有些什么" one={job.one} />;
    }
    if (job.at === "done") {
      return (
        <Preview
          preview={job.value}
          from={session.places.folder}
          off={off}
          start={start}
          drop={() => session.clear("legacy")}
        />
      );
    }
    // 看一看什么也不写。
    if (
      job.at !== "failed" ||
      job.error.code === "OUTCOME_UNKNOWN" ||
      job.error.code === "CANCELLED"
    ) {
      return <p>这次没有看完。要导入的话，请再看一次。</p>;
    }
    return <p class="ai7-attention">{words(job.error)}</p>;
  }
  if (slot?.kind !== "legacy.import") return null;
  const { job } = slot;
  if (job.at === "busy") {
    return <Running words="正在导入旧版的内容" one={job.one} />;
  }
  if (job.at === "done") return <Report report={job.value} />;
  if (job.at === "stopped") {
    return <p>导入停下了。已经导进来的都在，再导一次会接着做。</p>;
  }
  if (job.at === "lost") {
    return (
      <p class="ai7-attention">
        和后台服务的连接断过，还不知道导到哪里。已经导进来的都在，再导一次会接着做。
      </p>
    );
  }
  return <p class="ai7-attention">{importStopped(job.error)}</p>;
}

/** 这几种是做到中间停下的，要说已经导进来的还在。 */
const HALFWAY = [
  "LEGACY_CANCELLED",
  "LEGACY_DISK_LOW",
  "LEGACY_WRITE_FAILED",
  "LEGACY_BOOK_UNFINISHED",
  "LEGACY_BROKEN_LINK",
];

function importStopped(error: ServiceError): string {
  if (error.code === "LEGACY_IMPORT" && HALFWAY.includes(error.reason.code)) {
    const { why, next } = error.reason;
    return `${why}已经导进来的都在，旧版的内容没有改动。${next}`;
  }
  return words(error);
}

function words(error: ServiceError): string {
  const { what, impact, action } = errorText(error);
  return what + impact + action;
}

/** 服务给的原话里夹着给开发者看的字眼（字段名、需求编号），去掉再给编辑看。 */
function plain(text: string): string {
  return text
    .replace(/（FR-[A-Z]+-\d+）/g, "")
    .split(/(?=[；。])/)
    .filter((part) => !/[a-z]+_[a-z]|destination|folder/.test(part))
    .join("")
    .replace("旧表", "旧记录");
}

/** 说法一样的并成一行。有一项说不出条数，整行就不说。 */
function lines(all: LegacyLine[]): [string, number | null][] {
  const found = new Map<string, number | null>();
  for (const { what, count } of all) {
    const name = plain(what);
    const before = found.has(name) ? found.get(name)! : 0;
    found.set(name, before === null || count === null ? null : before + count);
  }
  return [...found];
}

function Lines({ all }: { all: LegacyLine[] }) {
  return (
    <ul>
      {lines(all).map(([what, count]) => (
        <li key={what}>
          {what}
          {count !== null && `（${count} 条）`}
        </li>
      ))}
    </ul>
  );
}

function Preview({
  preview,
  from,
  off,
  start,
  drop,
}: {
  preview: LegacyPreview;
  from: string | undefined;
  off: boolean;
  start(): void;
  drop(): void;
}) {
  const { books_present: present, books_deleted: deleted } = preview;
  return (
    <div>
      <h3>导入以前先看一看</h3>
      {from && <p class="ai7-path">看的是：{from}</p>}
      <p>
        这次会带进来 {preview.books} 本书、{preview.manuscripts} 份稿件、
        {preview.marks} 条标记。
      </p>
      {present > 0 && <p>另有 {present} 本书新版里已经有了，这次不动。</p>}
      {deleted > 0 && <p>另有 {deleted} 本书在新版里删掉过，这次不再建。</p>}
      <p>大约要占 {size(preview.needed_bytes)} 磁盘空间。</p>
      {!preview.enough_room && (
        <p class="ai7-attention">
          磁盘空间不够，现在不能导入。请腾出空间，再看一次。
        </p>
      )}
      <button
        type="button"
        class="primary"
        disabled={off || !from || !preview.enough_room}
        onClick={start}
      >
        开始导入
      </button>
      <button type="button" onClick={drop}>
        先不导
      </button>
      {preview.staying.length > 0 && (
        <>
          <h4>不会带过来的（留在旧版的原件里）</h4>
          <Lines all={preview.staying} />
        </>
      )}
      {preview.coming.length > 0 && (
        <details>
          <summary>会带过来的各类内容</summary>
          <Lines all={preview.coming} />
        </details>
      )}
    </div>
  );
}

interface Row {
  total: number;
  came: number;
  gone: number;
  reasons: Map<string, number>;
}

/** 对账的行：说法一样的合在一起。新版自己重新生成的不列。 */
function rows(categories: LegacyCategory[]): [string, Row][] {
  const found = new Map<string, Row>();
  for (const one of categories) {
    if (one.rebuilt > 0 || (one.total === 0 && one.gone === 0)) continue;
    const name = plain(one.what);
    const row = found.get(name) ?? {
      total: 0,
      came: 0,
      gone: 0,
      reasons: new Map<string, number>(),
    };
    found.set(name, row);
    row.total += one.total;
    row.came += one.imported + one.merged;
    row.gone += one.gone;
    const stayed = [
      ...Object.entries(one.kept),
      ...Object.entries(one.unmapped),
    ];
    for (const [why, count] of stayed) {
      const reason = plain(why);
      row.reasons.set(reason, (row.reasons.get(reason) ?? 0) + count);
    }
  }
  return [...found];
}

function Report({ report }: { report: LegacyReport }) {
  const rebuilt = report.categories.some((one) => one.rebuilt > 0);
  return (
    <div>
      <h3>导入完了</h3>
      <table>
        <thead>
          <tr>
            <th>内容</th>
            <th>旧版里（条）</th>
            <th>进来了</th>
            <th>没进来</th>
            <th>没进来的原因</th>
          </tr>
        </thead>
        <tbody>
          {rows(report.categories).map(([name, row]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              <td>{row.total}</td>
              <td>{row.came}</td>
              <td>{[...row.reasons.values()].reduce((a, b) => a + b, 0)}</td>
              <td>
                {[...row.reasons].map(([why, count]) => (
                  <div key={why}>
                    {why}（{count} 条）
                  </div>
                ))}
                {row.gone > 0 && (
                  <div>
                    另有 {row.gone} 条是以前带来、旧版后来删改过的，新版里还留着
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {rebuilt && <p>目录、搜索用的索引由新版自己重新生成，不用搬。</p>}
      <ul>
        {Object.entries(report.notes).map(([note, count]) => (
          <li key={note}>
            {plain(note)}
            {count > 1 && `（共 ${count}）`}
          </li>
        ))}
      </ul>
    </div>
  );
}
