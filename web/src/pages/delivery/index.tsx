import type { ExportPreview } from "../../generated/ExportPreview";
import type { ExportOptions } from "../../generated/ExportOptions";
import type { VersionId } from "../../generated/VersionId";
import { useApp, useRead } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { useStore } from "../../shell/store";
import type { Session } from "../manuscript/session";
import { useWhole } from "../versions/reading";
import { timeOf } from "../versions/state";
import {
  deskOf,
  exportingOf,
  type Exporting,
  type Failure,
  type Phase,
  type Place,
} from "./exporting";
import { itemLine, KINDS, WHY } from "./words";
import "./delivery.css";

/** 交付：导出 Word。先选、先看，确认了才选地方存。 */
export function DeliveryPage({ session }: { session: Session }) {
  const app = useApp();
  const { id: book } = useStore(session.book);
  const exporting = exportingOf(app, book);
  const { phase, note } = useStore(exporting.view);
  const busy = useStore(deskOf(app).busy);
  const working =
    phase.at === "looking" || phase.at === "exporting" || busy === book;
  return (
    <div class="ai7-sheet ai7-delivery">
      <h2>导出 Word</h2>
      <Choosing session={session} exporting={exporting} disabled={working} />
      <button
        type="button"
        class={phase.at === "seen" ? undefined : "primary"}
        disabled={working}
        onClick={() => void exporting.look()}
      >
        看看会带出去什么
      </button>
      {note && <p role="alert">{note}</p>}
      {busy && busy !== book && (
        <p>
          《{app.session(busy)?.book.value.info.title ?? "另一本书"}
          》正在导出，等它做完再导这一本。
        </p>
      )}
      <Result exporting={exporting} phase={phase} waiting={!!busy} />
    </div>
  );
}

function Choosing({
  session,
  exporting,
  disabled,
}: {
  session: Session;
  exporting: Exporting;
  disabled: boolean;
}) {
  const { client } = useApp();
  const { manuscript } = useStore(session.book);
  const { choice } = useStore(exporting.view);
  const op = {
    name: "versions.list",
    params: { manuscript, round: null, after: null },
  } as const;
  const { whole, error, again } = useWhole(
    useRead(op),
    (after) => client.read({ name: op.name, params: { ...op.params, after } }),
    manuscript,
  );
  const versions = whole?.items ?? [];
  const { options } = choice;
  const box = (key: keyof ExportOptions, label: string) => (
    <label>
      <input
        type="checkbox"
        checked={options[key]}
        disabled={disabled}
        onChange={(event) =>
          exporting.choose({
            options: { ...options, [key]: event.currentTarget.checked },
          })
        }
      />
      {label}
    </label>
  );
  return (
    <fieldset>
      <legend>选哪一版、带什么</legend>
      <label>
        导哪一版
        <select
          value={choice.version ?? ""}
          disabled={disabled}
          onChange={(event) => {
            const id = event.currentTarget.value as VersionId | "";
            const one = versions.find((version) => version.id === id);
            exporting.choose({
              version: id || null,
              ...(one ? { named: one.name } : { named: undefined }),
            });
          }}
        >
          <option value="">现在的稿件</option>
          {versions.map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}（{timeOf(one.created_at)}）
            </option>
          ))}
        </select>
      </label>
      {error && error.code !== "NOT_IMPLEMENTED" && (
        <ReadFailed op={op} error={error} again={again} />
      )}
      {box("suggestions", "修改建议（在 Word 里是修订）")}
      {box("comments", "批注")}
      {box("notes", "备注（自己记的，默认不带）")}
      {box("show_edits", "编辑已改的地方显示为修订")}
      <p>高亮不导出。</p>
    </fieldset>
  );
}

function Result({
  exporting,
  phase,
  waiting,
}: {
  exporting: Exporting;
  phase: Phase;
  waiting: boolean;
}) {
  switch (phase.at) {
    case "choose":
      return null;
    case "looking":
      return <p role="status">正在核对要导出的内容…</p>;
    case "seen":
      return (
        <Preview
          exporting={exporting}
          preview={phase.preview}
          waiting={waiting}
        />
      );
    case "exporting":
      return <p role="status">正在导出…可以去别的页，做完角上会说。</p>;
    case "done": {
      const { suggestions, comments, edits } = phase.result;
      return (
        <section aria-label="导出好了">
          <p>
            导出好了：修改建议 {suggestions} 条，批注 {comments} 条，改过的地方{" "}
            {edits} 处。
          </p>
          {phase.path && <p class="ai7-path">{phase.path}</p>}
        </section>
      );
    }
    case "failed":
      return (
        <Failed
          exporting={exporting}
          failure={phase.failure}
          preview={phase.preview}
          to={phase.to}
          waiting={waiting}
        />
      );
  }
}

function Preview({
  exporting,
  preview,
  waiting,
}: {
  exporting: Exporting;
  preview: ExportPreview;
  waiting: boolean;
}) {
  const { options } = useStore(exporting.view).choice;
  const { left_out, items, unplaced } = preview;
  // 没有作者的是服务给编辑的提醒，不是谁写的批注。
  const lost = preview.lost.filter(({ author }) => author);
  const warnings = preview.lost.filter(({ author }) => !author);
  return (
    <section aria-label="带出去会怎样">
      <h3>带出去会怎样</h3>
      <p>
        修改建议 {preview.suggestions} 条，批注 {preview.comments} 条
        {options.notes && `，备注 ${preview.notes} 条`}
        {options.show_edits && `，改过的地方 ${preview.edits} 处`}。
      </p>
      {unplaced > 0 && (
        <p>有 {unplaced} 条位置待确认，带不出去。先到批注栏里处理。</p>
      )}
      {items.length > 0 && (
        <ul>
          {items.map((one) => (
            <li key={`${one.what}-${one.how}`}>{itemLine(one)}</li>
          ))}
        </ul>
      )}
      {left_out.length > 0 && (
        <>
          <h4>没有照原样带出去的（{left_out.length} 条）</h4>
          <ul aria-label="没有照原样带出去的">
            {left_out.map((one) => (
              <li key={one.mark}>
                {KINDS[one.kind]}“{one.quote}”：{WHY[one.why]}
              </li>
            ))}
          </ul>
        </>
      )}
      {lost.length > 0 && (
        <>
          <h4>作者原来的批注，跟着没有了（{lost.length} 条）</h4>
          <ul aria-label="跟着没有了的批注">
            {lost.map((one, nth) => (
              <li key={nth}>
                {one.author}：{one.body}
              </li>
            ))}
          </ul>
        </>
      )}
      {warnings.length > 0 && (
        <>
          <h4>还有几处请看一眼（{warnings.length} 处）</h4>
          <ul aria-label="请看一眼">
            {warnings.map((one, nth) => (
              <li key={nth}>{one.body}</li>
            ))}
          </ul>
        </>
      )}
      <button
        type="button"
        class="primary"
        disabled={waiting}
        onClick={() => void exporting.save(preview)}
      >
        看过了，选存的地方
      </button>
    </section>
  );
}

function Failed({
  exporting,
  failure: { text, place, again },
  preview,
  to,
  waiting,
}: {
  exporting: Exporting;
  failure: Failure;
  preview: ExportPreview | undefined;
  to: Extract<Phase, { at: "failed" }>["to"];
  waiting: boolean;
}) {
  const button = (label: string, where?: typeof to) => (
    <button
      type="button"
      disabled={waiting}
      onClick={() => void exporting.save(preview!, where)}
    >
      {label}
    </button>
  );
  return (
    <section aria-label="没有导出">
      <p role="alert">{text}</p>
      {place && <Where exporting={exporting} place={place} />}
      {preview && (
        <p>
          {again.includes("same") && to && button("再试一次", to)}{" "}
          {again.includes("other") && button("换个地方存")}
          {again.includes("pick") && button("重新选存的位置")}
        </p>
      )}
    </section>
  );
}

/** 导不出来的是哪一段。知道是哪一段就能过去，读没读到那几个字都一样。 */
function Where({ exporting, place }: { exporting: Exporting; place: Place }) {
  const { paragraph, words, unread } = place;
  if (words === undefined && !unread) {
    return <p>在现在的稿件里认不出是哪一段。</p>;
  }
  if (!paragraph) return <p>这次没能查出是哪一段。</p>;
  return (
    <p>
      {words === undefined
        ? "这次没能读出那一段开头的字。"
        : `是这一段：“${words}”`}
      <button type="button" onClick={() => exporting.goTo(paragraph)}>
        去这一段
      </button>
    </p>
  );
}
