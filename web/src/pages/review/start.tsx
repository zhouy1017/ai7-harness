// 开始前的确认框：审哪里、用哪个方案、这次要做多少。只弹这一个。

import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { BriefNow } from "../../generated/BriefNow";
import type { ChapterId } from "../../generated/ChapterId";
import type { CoverageState } from "../../generated/CoverageState";
import type { Reread } from "../../generated/Reread";
import type { ReviewRange } from "../../generated/ReviewRange";
import type { Route } from "../../generated/Route";
import type { SchemeId } from "../../generated/SchemeId";
import type { TaskPreview } from "../../generated/TaskPreview";
import type { TaskRequest } from "../../generated/TaskRequest";
import type { TaskSummary } from "../../generated/TaskSummary";
import type { WriteOp } from "../../generated/WriteOp";
import { gapWords, TASK_ACTIONS, unknownWords } from "../../features/why/words";
import { useApp } from "../../shell/context";
import { useStore } from "../../shell/store";
import { useLatest } from "../../shell/tasks";
import { randomId } from "../../transport/id";
import type { Session } from "../manuscript/session";
import { idOf, nameOf, OnlyThisTime, useRoutesMoved } from "../tasks/routes";
import {
  askAgain,
  gotOf,
  lookOf,
  type Moved,
  useEpoch,
  useLibrary,
  useNow,
} from "../tasks/now";
import { useRenewed } from "../tasks/dialogs";
import { continueWords, type GoOn, useAskRestored } from "../tasks/restored";
import { isRestored, useSawRestored } from "../tasks/sawRestored";
import {
  Blocked,
  type Elsewhere,
  jobOf,
  useAgreed,
  useLook,
  useSameLibrary,
  useStarts,
  useTurns,
} from "../tasks/starts";
import type { Act } from "./act";
import { type Chapters, progressWords, titlesOf } from "./data";
import { type Got, inHand, type Review, useFresh } from "./reads";
import { Say } from "./say";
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

/** 点了开始、还没有交出去的时候，又不能照着交了：为什么，接着怎么办。 */
const STALE: Record<Elsewhere | "changed" | "routes" | "gone", string> = {
  handed:
    "同样的一件在别处交过，那一次可能已经开始了，所以这次 AI 没有开始。要做就重新看过，再点一次。",
  dropped:
    "同样的一件在别处交过、又说了“不查了”，那一次可能已经开始了，所以这次 AI 没有开始。要做就重新看过，再点一次。",
  continued:
    "这部稿件停下的任务在别处接着做了，你认过的那些可能已经发出去了，所以这次 AI 没有开始。要做就重新看过，再点一次。",
  changed:
    "要做的变了，和你认过的不一样了，所以这次 AI 没有开始。看看现在的样子，重新勾过再点一次。",
  routes:
    "用的模型变了，和你看过的不一样了，所以这次 AI 没有开始。看看现在用的是哪一个，要做就再点一次。",
  gone: "你选的那一条没有了，现在照设置，所以这次 AI 没有开始。看看现在用的是哪一个，有要勾的重新勾过，再点一次。",
};
const staleWords = (stale: Elsewhere | Moved): string =>
  typeof stale === "object"
    ? `AI 没有开始：要交的时候再看一遍做多少、用哪个模型，没有读到${stale.unread}勾的和选的都还在，过一会儿再点一次。`
    : `点了开始、还没有交出去的时候，${STALE[stale]}`;

/** 手头的字最多等这么久。 */
const SETTLE_MS = 5_000;

interface Props {
  session: Session;
  preset: Preset;
  chapters: Chapters;
  reviews: Got<Review>;
  brief: Got<BriefNow>;
  act: Act;
  /** 上一次审阅、补查还占着，见 `tasks/starts.tsx`。 */
  blocked: boolean;
  close: () => void;
}

export function StartBox(props: Props) {
  const { session, preset, chapters, reviews, brief, act, blocked, close } =
    props;
  const app = useApp();
  const { manuscript, id: book, info } = useStore(session.book);
  const [range, setRange] = useState(preset.range);
  const [picked, setPicked] = useState<ChapterId[]>(preset.chapters ?? []);
  const [scheme, setScheme] = useState<SchemeId>();
  const [everything, setEverything] = useState(false);
  const [big, setBig] = useState<Reread>();
  const [unsaved, setUnsaved] = useState(false);
  /** 点了开始、还没有交出去的时候，又不能照着交了，是哪一种。 */
  const [stale, setStale] = useState<Elsewhere | Moved>();
  /** 字存好了，正在再问一次预览。 */
  const [asking, setAsking] = useState(false);
  /** 交以前问到的和框里的不一样了几次：框里的也要重问，编辑才看得见现在的。 */
  const [outdated, setOutdated] = useState(0);
  const starts = useStarts();
  const { same, why } = useSameLibrary();
  const [other, setOther] = useState("");
  const { library, unsettled } = useLibrary();
  const settingsOp = { name: "settings.read" } as const;
  const providersOp = { name: "settings.providers" } as const;
  const settings = useNow(settingsOp);
  const providers = useNow(providersOp);
  const name = (route: Route) => nameOf(route, settings.value, providers.value);
  const schemesNow = useNow({ name: "review.schemes", params: { book } });
  const schemes = gotOf(schemesNow);
  // 停着的审阅里有没有恢复回来的，和页头看的是同一份。
  const haltedOp = {
    name: "tasks.page",
    params: { book, group: "needs_editor", after: null },
  } as const;
  const halted = useNow(haltedOp);
  // 换过书库的，这几样要是现在的才能开始。没有换过的，名字没读到也照样能开始。
  const renewed = useRenewed(
    library > 0
      ? [
          [settingsOp, settings],
          [providersOp, providers],
          [haltedOp, halted],
        ]
      : [],
  );
  const choices = inHand(schemes)?.value;
  // 摆得出来的才交：选过的方案、勾过的章后来没有了，就不算选了。
  const chosen =
    choices?.schemes.find(({ id }) => id === scheme)?.id ?? choices?.current;
  const titles = titlesOf(chapters);
  const picks = picked.filter((one) => titles.find(one) !== undefined);
  const place = useRef<HTMLElement>(null);
  useEffect(() => place.current!.focus(), []);
  // 框收起来了，或者换成了另一个：还在等存盘的那一次不再交。
  useEffect(() => () => act.abandon(), []);
  const locked = act.state !== "idle";

  // 补查只补缺口，没有“全部重读”；在别的范围里勾过的，到这里不算。
  const all = everything && range !== "gaps";
  const request: TaskRequest | undefined = (() => {
    if (range === "continue" || !chosen) return undefined;
    let of: ReviewRange;
    switch (range) {
      case "chapters":
        if (picks.length === 0) return undefined;
        of = { kind: "chapters", chapters: picks };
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
    const reread: Reread = all ? "everything" : "reuse";
    return { kind: "review", range: of, scheme: chosen, reread };
  })();
  // 标准、方案、覆盖、这个审阅变了一样，或者刚办完一件事（改了标准，开始被拒绝），都要重算。
  // 别的任务往下走一步，任务那几组也会重读，不为它重算。
  const mine = JSON.stringify(inHand(reviews)?.value.task);
  // 服务重新接上过也要重算，不等上面那几样先读回来：那以前旧的还能照着交。
  const epoch = useEpoch();
  const from = [
    brief,
    schemesNow.value,
    schemesNow.version,
    schemesNow.error,
    chapters,
    mine,
    act.settled,
    library,
    epoch,
    outdated,
  ];
  const ask = (request: TaskRequest | undefined) =>
    request && !(library > 0 && unsettled)
      ? ({ name: "tasks.preview", params: { manuscript, request } } as const)
      : undefined;
  // 是不是大改，只照沿用的问法认：带着选好的去问，服务不一定还这么说。同一种范围正在重问的，照上一次的，
  // 那一栏不闪、焦点不丢。
  const plain = useFresh(ask(request), from);
  const answered =
    plain.state === "sure" && !all ? plain.value.review : undefined;
  const wasMajor = useRef<Range>(undefined);
  if (answered) wasMajor.current = answered.major ? range : undefined;
  const major = !!request && !all && wasMajor.current === range;
  // 不是大改了，先前选的作废，换回来也要重新选。
  useEffect(() => {
    if (answered && !answered.major) setBig(undefined);
  }, [answered]);
  // 最后要交的。选好了怎么办的，框里写的、勾的、交以前核的都照它，不照沿用的那一份。
  const final: TaskRequest | undefined =
    request?.kind === "review" && major && big
      ? { ...request, reread: big }
      : request;
  const decided = useFresh(final === request ? undefined : ask(final), from);
  const preview = final === request || plain.state !== "sure" ? plain : decided;
  const seen = preview.state === "sure" ? preview.value : undefined;
  const scope = seen?.review;
  const pick = ({ others }: TaskPreview) =>
    others.find((route) => idOf(route) === other);
  const only = seen && pick(seen);
  // 头一次审没有旧结果，用不着问重不重读。重算的时候照上一次的，免得勾选框闪一下。
  const first = useRef(true);
  if (scope) first.current = scope.first;
  const unknown = seen?.unknown ?? [];
  const resend = unknown.map(({ attempt }) => attempt);
  // 编辑同意重发的是哪几次。预览里换了一组，就不算同意过。
  const job = jobOf.review(manuscript);
  // 编辑自己选的几样，点一下就算；照它读到的，读回来再比。还没读准的不能勾。
  const choice = JSON.stringify([
    range,
    picked,
    scheme,
    everything,
    big,
    other,
  ]);
  // 交以前查出过不同的，认过的也作废：框里重问又读回原来的样子，也不算原来那一份。
  const parts = [choice, lookOf(seen, final, only), `${outdated}`];
  const look = useLook({ job, manuscript, attempts: resend }, parts);
  const [allowed, allow] = useAgreed(look);
  /**
   * 眼前的变过几次。点下去以后还要等一会儿才交，等到了拿它和点的时候比。不拿 `look` 比：正在重读的时候没有
   * 尝试号，别处交过几笔数不全，什么也没变也不一样；那几笔另外数。
   */
  const turns = useTurns(parts);
  const latest = useRef(turns);
  latest.current = turns;
  const routesMoved = useRoutesMoved(choice, seen && (only ?? seen.routes));
  const sure = renewed.sure && (library === 0 || schemesNow.sure);
  /** 别处交的一件带着同样的几次，还没查清。同样是审阅的，写在这一页上面了。 */
  const held = blocked ? undefined : starts.blocking(job, resend);
  // 服务说过有没认的，就一直问，不看这一页看没看出来。
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    if (act.unasked) setRefused(true);
  }, [act.unasked]);
  const restored = useSawRestored(
    !!seen &&
      (refused ||
        !!seen.restored ||
        !!halted.value?.items.some(
          (one) =>
            one.kind === "review" &&
            one.manuscript === manuscript &&
            isRestored(one),
        )),
    look,
    locked || !sure,
  );
  const nothing = range === "gaps" && scope?.gaps === 0;
  const ready =
    !!final &&
    !!scope &&
    sure &&
    restored.ready &&
    !nothing &&
    (!major || !!big) &&
    (resend.length === 0 || allowed);
  const title = range === "gaps" ? "补查缺口" : "开始审阅";

  const go = () => {
    if (!ready || !seen) return;
    // 交出去的就是点下去这一刻看到的；等存盘的时候各选项都锁着。
    const op: WriteOp = {
      name: "tasks.start",
      params: {
        task: randomId(),
        manuscript,
        request: final,
        // 只管这一次，不改设置。
        routes: only
          ? seen.routes.map(({ tier }) => ({ tier, route: only }))
          : [],
        resend,
        ...restored.saw,
      },
    };
    setUnsaved(false);
    setStale(undefined);
    // 编辑认过的只管一笔、只管他看着的那一份。没有要认的，别处交过由服务说。
    const agreed = resend.length > 0 || restored.asks;
    const elsewhere = starts.watch(job, manuscript, resend);
    // 按钮要变灰了，焦点留在框里，Esc 才还管用。
    place.current!.focus();
    act.run(
      async () => {
        await session.settle(SETTLE_MS);
        if (session.unsaved) {
          setUnsaved(true);
          return undefined;
        }
        setAsking(true);
        const moved = await askAgain(
          app,
          { manuscript, request: final },
          { seen, agreed, used: (now) => (only ? pick(now) : now.routes) },
        );
        setAsking(false);
        // 问的这会儿又打了字。
        if (session.unsaved) {
          setUnsaved(true);
          return undefined;
        }
        // 问回来、要交了才核：等的时候可能换了书库；也可能在任务页交过同样的一件，那时的同意就不算了。
        const went = elsewhere();
        if (went === "dropped" || (went && agreed)) {
          setStale(went);
          return undefined;
        }
        if (!same()) return undefined;
        // 画面上变过又变回来的，勾已经掉了，也算变过。
        const now = moved ?? (agreed && latest.current !== turns && "changed");
        if (now) {
          setStale(now);
          if (typeof now === "string") setOutdated((times) => times + 1);
          return undefined;
        }
        return op;
      },
      (says) => {
        close();
        if (says) return void app.tell(says);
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
          {chapters.state !== "sure" && (
            <p>{progressWords(chapters)}。这里只能选读到的。</p>
          )}
          {(inHand(chapters)?.value.items ?? []).flatMap(
            ({ chapter, title: name }) =>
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
                    .map((one) => `《${titles.of(one)}》`)
                    .join("、")
                : "全书里这一类"}
              。
            </p>
          )}
          <Say got={schemes} of="schemes" />
          {choices && (
            <label class="ai7-row">
              审阅方案
              <select
                value={chosen}
                disabled={locked}
                onChange={(event) =>
                  setScheme(event.currentTarget.value as SchemeId)
                }
              >
                {choices.schemes.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}（第 {one.version} 版）
                    {one.id === choices.current ? "，本书默认" : ""}
                  </option>
                ))}
              </select>
              {schemes.state === "sure" && chosen !== choices.current && (
                <button
                  type="button"
                  disabled={locked}
                  onClick={() =>
                    act.run({
                      name: "review.choose_scheme",
                      params: {
                        base: schemes.version,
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
          <div class="ai7-scope">
            {request && <Say got={preview} of="preview" />}
            {seen && (
              <Seen preview={seen} range={range} only={only} name={name}>
                {seen.others.length > 0 && (
                  <OnlyThisTime
                    others={seen.others}
                    picked={only}
                    name={name}
                    disabled={locked}
                    onPick={setOther}
                  />
                )}
              </Seen>
            )}
            {routesMoved}
            {renewed.says}
          </div>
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
          {range !== "gaps" && !first.current && (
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
                  checked={allowed}
                  disabled={locked || !sure}
                  onChange={() => allow(!allowed)}
                />
                我看过了，同意重发，可能多算一次钱
              </label>
            </div>
          )}
          {restored.box}
        </>
      )}
      {held && !locked && <Blocked key={held.task} start={held} />}
      {why && <p role="alert">{why}</p>}
      {stale && <p role="alert">{staleWords(stale)}</p>}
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
            disabled={!ready || locked || blocked || !!held}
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
          <span role="status">
            {asking ? "正在核对做多少、用哪个模型…" : "正在存手头的字…"}
          </span>
        )}
        {act.state === "sending" && <span role="status">正在交给服务…</span>}
      </div>
    </section>
  );
}

/** 这一次要做多少、用什么、缺什么。 */
function Seen({
  preview,
  range,
  only,
  name,
  children,
}: {
  preview: TaskPreview;
  range: Range;
  /** 只这一次改用的那一个。 */
  only: Route | undefined;
  name: (route: Route) => string;
  children: ComponentChildren;
}) {
  const app = useApp();
  const { review: scope } = preview;
  const routes = preview.routes.map(({ tier, route }) => ({
    tier,
    route: only ?? route,
  }));
  // 缺什么是照设置里的模型说的，改用别的就不算数了。
  const missing = only ? [] : preview.missing;
  const unset = routes.filter((one) => !one.route);
  return (
    <>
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
      {children}
      <ul>
        {routes.map(({ tier, route }) => (
          <li key={tier}>
            {TIERS[tier]}：{route ? name(route) : "还没有配模型"}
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
    </>
  );
}

/** 续审：接着做原来那个任务，不另起一个。 */
function Resume({ reviews, ...rest }: Props) {
  const task = inHand(reviews)?.value.task;
  const none = (
    <p>
      {reviews.state === "sure"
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
}: Omit<Props, "reviews"> & {
  task: TaskSummary;
  none: ComponentChildren;
}) {
  const task = useLatest(read);
  const plan = task.plan?.plan;
  const goingOn = useAskRestored();
  const how: GoOn | undefined = task.actions.includes("continue")
    ? { kind: "continue" }
    : task.actions.includes("continue_now") && plan
      ? { kind: "continue_now", plan }
      : undefined;
  // 问着的时候任务变了，框还要在：由它说清楚。
  if (!how) {
    return (
      <>
        {none}
        {goingOn.box}
      </>
    );
  }
  const go = (change: GoOn) =>
    act.run(
      {
        name: "tasks.change",
        params: { manuscript: task.manuscript, task: task.task, change },
      },
      () => {
        close();
        session.say("接着审了。");
      },
    );
  return (
    <>
      <p>{continueWords(task)}</p>
      <button
        type="button"
        class="primary"
        disabled={act.state !== "idle"}
        onClick={() =>
          goingOn.ask({ book: task.book, task: task.task, read: task, how }, go)
        }
      >
        {TASK_ACTIONS[how.kind]}
      </button>
      {goingOn.box}
    </>
  );
}
