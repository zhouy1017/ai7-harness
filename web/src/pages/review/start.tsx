// 开始前的确认框：审哪里、用哪个方案、这次要做多少。只弹这一个。

import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { AttemptId } from "../../generated/AttemptId";
import type { ChapterId } from "../../generated/ChapterId";
import type { CoverageState } from "../../generated/CoverageState";
import type { Reread } from "../../generated/Reread";
import type { ReviewRange } from "../../generated/ReviewRange";
import type { SchemeId } from "../../generated/SchemeId";
import type { TaskPreview } from "../../generated/TaskPreview";
import type { TaskRequest } from "../../generated/TaskRequest";
import type { TaskSummary } from "../../generated/TaskSummary";
import type { WriteOp } from "../../generated/WriteOp";
import { gapWords, TASK_ACTIONS, unknownWords } from "../../features/why/words";
import { useApp, useRead } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { useStore } from "../../shell/store";
import { useLatest } from "../../shell/tasks";
import { randomId } from "../../transport/id";
import type { Session } from "../manuscript/session";
import type { Act } from "./act";
import { type Chapters, titlesOf } from "./data";
import { LEVELS, TIERS } from "./words";

export type Range = "book" | "chapters" | "changes" | "gaps" | "continue";

/** 打开时先选好什么。从一处缺口点过来的，带着要补的章和种类。 */
export interface Preset {
  range: Range;
  chapters?: ChapterId[];
  states?: CoverageState[];
}

const RANGES: [Range, string, string][] = [
  ["book", "全书", "没有改过的部分沿用以前的结果"],
  ["chapters", "所选章", "只读选中的章"],
  ["changes", "只审改动", "改过的地方，和受它牵连的"],
  ["gaps", "补查缺口", "只补没查到的地方"],
  ["continue", "续审", "接着做停下的那一次"],
];

/** 手头的字最多等这么久。 */
const SETTLE_MS = 5_000;

interface Props {
  session: Session;
  preset: Preset;
  chapters: Chapters;
  task: TaskSummary | undefined;
  /** 审阅任务读全了。 */
  whole: boolean;
  act: Act;
  close: () => void;
}

export function StartBox(props: Props) {
  const { session, preset, chapters, act, close } = props;
  const { manuscript, id: book, info } = useStore(session.book);
  const [range, setRange] = useState(preset.range);
  const [picked, setPicked] = useState<ChapterId[]>(preset.chapters ?? []);
  const [scheme, setScheme] = useState<SchemeId>();
  const [everything, setEverything] = useState(false);
  const [big, setBig] = useState<Reread>();
  // 编辑同意重发的是哪几次。预览里换了一组，就不算同意过。
  const [agreed, setAgreed] = useState<readonly AttemptId[]>();
  const [unsaved, setUnsaved] = useState(false);
  const schemesOp = { name: "review.schemes", params: { book } } as const;
  const schemes = useRead(schemesOp);
  const chosen = scheme ?? schemes.value?.current;
  const place = useRef<HTMLElement>(null);
  useEffect(() => place.current!.focus(), []);
  // 框收起来了，或者换成了另一个：还在等存盘的那一次不再交。
  useEffect(() => () => act.abandon(), []);
  const locked = act.state !== "idle";

  const request: TaskRequest | undefined = (() => {
    if (range === "continue" || !chosen) return undefined;
    let of: ReviewRange;
    switch (range) {
      case "chapters":
        if (picked.length === 0) return undefined;
        of = { kind: "chapters", chapters: picked };
        break;
      case "gaps":
        of = {
          kind: "gaps",
          chapters: preset.chapters ?? [],
          states: preset.states ?? [],
        };
        break;
      default:
        of = { kind: range };
    }
    const reread: Reread = everything ? "everything" : "reuse";
    return { kind: "review", range: of, scheme: chosen, reread };
  })();
  const previewOp = request && {
    name: "tasks.preview" as const,
    params: { manuscript, request },
  };
  const preview = useRead(previewOp);
  const scope = preview.value?.review;
  const major = !!scope?.major && !everything;
  const unknown = preview.value?.unknown ?? [];
  const resend = unknown.map(({ attempt }) => attempt);
  const seen =
    agreed?.length === resend.length &&
    resend.every((one) => agreed.includes(one));
  const nothing = range === "gaps" && scope?.gaps === 0;
  const ready =
    !!request &&
    !!scope &&
    !nothing &&
    (!major || !!big) &&
    (resend.length === 0 || seen);
  const title = range === "gaps" ? "补查缺口" : "开始审阅";

  const go = () => {
    if (!ready || request?.kind !== "review") return;
    // 交出去的就是点下去这一刻看到的；等存盘的时候各选项都锁着。
    const op: WriteOp = {
      name: "tasks.start",
      params: {
        task: randomId(),
        manuscript,
        request: major ? { ...request, reread: big! } : request,
        routes: [],
        resend,
      },
    };
    setUnsaved(false);
    // 按钮要变灰了，焦点留在框里，Esc 才还管用。
    place.current!.focus();
    act.run(
      async () => {
        await session.settle(SETTLE_MS);
        if (!session.unsaved) return op;
        setUnsaved(true);
        return undefined;
      },
      () => {
        close();
        session.say("审阅开始了。批注会边查边出来，可以先去读稿。");
      },
    );
  };

  return (
    <section
      ref={place}
      class="ai7-panel ai7-start"
      role="dialog"
      aria-label={title}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.isComposing) return;
        event.preventDefault();
        close();
      }}
    >
      <h2>
        {title}《{info.title}》
      </h2>
      <fieldset disabled={locked}>
        <legend>范围</legend>
        {RANGES.map(([key, word, more]) => (
          <label key={key}>
            <input
              type="radio"
              name={`ai7-range-${manuscript}`}
              checked={range === key}
              onChange={() => setRange(key)}
            />
            {word}
            <small>{more}</small>
          </label>
        ))}
      </fieldset>
      {range === "chapters" && (
        <fieldset disabled={locked}>
          <legend>选哪几章</legend>
          {!chapters?.whole && <p>各章还没有读全，下面只是读到的。</p>}
          {!!chapters?.unreadable && (
            <p>有 {chapters.unreadable} 章读不出来，这里选不了。</p>
          )}
          {(chapters?.items ?? []).flatMap(({ chapter, title: name }) =>
            chapter === null
              ? []
              : [
                  <label key={chapter}>
                    <input
                      type="checkbox"
                      checked={picked.includes(chapter)}
                      onChange={() =>
                        setPicked(
                          picked.includes(chapter)
                            ? picked.filter((one) => one !== chapter)
                            : [...picked, chapter],
                        )
                      }
                    />
                    {name ?? "（无标题）"}
                  </label>,
                ],
          )}
        </fieldset>
      )}
      {range === "continue" ? (
        <Resume {...props} />
      ) : (
        <>
          {range === "gaps" && preset.chapters && (
            <p>
              只补
              {preset.chapters.length > 0
                ? preset.chapters
                    .map((one) => `《${titlesOf(chapters)(one)}》`)
                    .join("、")
                : "全书里这一类"}
              。
            </p>
          )}
          {schemes.error && <ReadFailed op={schemesOp} error={schemes.error} />}
          {schemes.value && (
            <label class="ai7-row">
              审阅方案
              <select
                value={chosen}
                disabled={locked}
                onChange={(event) =>
                  setScheme(event.currentTarget.value as SchemeId)
                }
              >
                {schemes.value.schemes.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}（第 {one.version} 版）
                    {one.id === schemes.value!.current ? "，本书默认" : ""}
                  </option>
                ))}
              </select>
              {chosen !== schemes.value.current && (
                <button
                  type="button"
                  disabled={locked}
                  onClick={() =>
                    act.run({
                      name: "review.choose_scheme",
                      params: {
                        base: schemes.version!,
                        choice: { for: "book", book, scheme: chosen! },
                      },
                    })
                  }
                >
                  设为本书默认
                </button>
              )}
            </label>
          )}
          {previewOp && preview.error && (
            <ReadFailed op={previewOp} error={preview.error} />
          )}
          {previewOp && !preview.value && !preview.error && (
            <p role="status">正在算这一次要做多少…</p>
          )}
          {preview.value && <Seen preview={preview.value} range={range} />}
          {nothing && <p>没有要补的缺口。</p>}
          {major && (
            <fieldset disabled={locked}>
              <legend>全书改动很大，全书的判断怎么办</legend>
              {(
                [
                  ["book", "重新通读全书"],
                  ["reuse_unchecked", "沿用以前的，并标明没有复核"],
                ] as const
              ).map(([key, word]) => (
                <label key={key}>
                  <input
                    type="radio"
                    name={`ai7-big-${manuscript}`}
                    checked={big === key}
                    onChange={() => setBig(key)}
                  />
                  {word}
                </label>
              ))}
            </fieldset>
          )}
          {!scope?.first && (
            <label>
              <input
                type="checkbox"
                checked={everything}
                disabled={locked}
                onChange={() => setEverything(!everything)}
              />
              全部重读（换了模型想重做，也勾这里）
            </label>
          )}
          {unknown.length > 0 && (
            <div>
              <p>
                有 {unknown.length} 次以前发出去的，不知道结果。
                {[
                  ...new Set(unknown.map(({ why }) => unknownWords(why).what)),
                ].join("")}
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={seen}
                  disabled={locked}
                  onChange={() => setAgreed(seen ? undefined : resend)}
                />
                我看过了，同意重发，可能多算一次钱
              </label>
            </div>
          )}
        </>
      )}
      {unsaved && (
        <p role="alert">
          手头还有字没有存好，先没有开始。等右上角写着“已保存”，再来一次。
        </p>
      )}
      <div class="ai7-row ai7-actions">
        {range !== "continue" && (
          <button
            type="button"
            class="primary"
            disabled={!ready || locked}
            onClick={go}
          >
            {range === "gaps" ? "开始补查" : "开始审阅"}
          </button>
        )}
        <button type="button" onClick={close}>
          {act.state === "idle" || act.state === "preparing"
            ? "先不开始"
            : "关掉"}
        </button>
        {act.state === "preparing" && (
          <span role="status">正在存手头的字…</span>
        )}
        {act.state === "sending" && <span role="status">正在交给服务…</span>}
      </div>
    </section>
  );
}

/** 这一次要做多少、用什么、缺什么。 */
function Seen({ preview, range }: { preview: TaskPreview; range: Range }) {
  const app = useApp();
  const { review: scope, routes, missing } = preview;
  const unset = routes.filter((one) => !one.route);
  return (
    <div class="ai7-scope">
      {scope && (
        <p>
          {range === "gaps"
            ? `补 ${scope.gaps} 处缺口。`
            : scope.first
              ? `这本书还没有审过，要读 ${scope.reread} 章。`
              : `按改动更新 ${scope.updated} 章，重读 ${scope.reread} 章，其余 ${scope.kept} 章沿用。`}
        </p>
      )}
      {scope?.standard && (
        <p>
          审阅标准：{LEVELS[scope.standard.level]}（
          {scope.standard.set_by === "editor" ? "你定的" : "AI7 判断的"}）
        </p>
      )}
      <ul>
        {routes.map(({ tier, route }) => (
          <li key={tier}>
            {TIERS[tier]}：{route ? route.model : "还没有配模型"}
          </li>
        ))}
      </ul>
      {missing.map((need) => {
        const words = gapWords({ kind: "tool_missing", need });
        return (
          <p key={need}>
            {words.what}
            {words.action}
          </p>
        );
      })}
      {(unset.length > 0 || missing.length > 0) && (
        <button type="button" onClick={() => app.go({ page: "settings" })}>
          去设置里配模型
        </button>
      )}
    </div>
  );
}

/** 续审：接着做原来那个任务，不另起一个。 */
function Resume({ task, whole, ...rest }: Props) {
  const none = (
    <p>
      {whole
        ? "没有停下的审阅可以接着做。"
        : "这本书的审阅任务还没读全，还看不出有没有停下的审阅。"}
    </p>
  );
  return task ? <ResumeTask {...rest} task={task} none={none} /> : none;
}

function ResumeTask({
  task: read,
  act,
  close,
  session,
  none,
}: Omit<Props, "task" | "whole"> & {
  task: TaskSummary;
  none: ComponentChildren;
}) {
  const task = useLatest(read);
  const plan = task.plan?.plan;
  const change = task.actions.includes("continue")
    ? ({ kind: "continue" } as const)
    : task.actions.includes("continue_now") && plan
      ? ({ kind: "continue_now", plan } as const)
      : undefined;
  if (!change) return <>{none}</>;
  return (
    <>
      <p>接着做停下的那一次，做完的不重做。</p>
      <button
        type="button"
        class="primary"
        disabled={act.state !== "idle"}
        onClick={() =>
          act.run(
            {
              name: "tasks.change",
              params: {
                manuscript: task.manuscript,
                task: task.task,
                change,
              },
            },
            () => {
              close();
              session.say("接着审了。");
            },
          )
        }
      >
        {TASK_ACTIONS[change.kind]}
      </button>
    </>
  );
}
