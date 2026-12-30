// 动手以前的确认框：取消任务、重发结果不明的、改用别的模型、开始补查。

import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { AccountId } from "../../generated/AccountId";
import type { AttemptId } from "../../generated/AttemptId";
import type { Need } from "../../generated/Need";
import type { ReadOp } from "../../generated/ReadOp";
import type { Reread } from "../../generated/Reread";
import type { Route } from "../../generated/Route";
import type { SendRecord } from "../../generated/SendRecord";
import type { Settings } from "../../generated/Settings";
import type { Providers } from "../../generated/Providers";
import type { TaskId } from "../../generated/TaskId";
import type { TaskRequest } from "../../generated/TaskRequest";
import type { TaskSummary } from "../../generated/TaskSummary";
import type { TierRoute } from "../../generated/TierRoute";
import type { StartTask } from "../../generated/StartTask";
import { useApp, useShown } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { useStore } from "../../shell/store";
import { randomId } from "../../transport/id";
import {
  gapWords,
  stateWords,
  TASK_ACTIONS,
  unknownWords,
  WORKS,
} from "../../features/why/words";
import { inHand, whole } from "../review/reads";
import { timeOf } from "../versions/state";
import { Modal } from "./modal";
import {
  detailOf,
  lookOf,
  type Now,
  useLibrary,
  useNow,
  useNowList,
  usePreview,
  useTaskNow,
} from "./now";
import { isRestored, RESTORED, useSawRestored } from "./sawRestored";
import { idOf, nameOf, OnlyThisTime, useRoutesMoved } from "./routes";
import {
  Blocked,
  jobOf,
  useAgreed,
  useLook,
  useSameLibrary,
  useStarts,
  useTurns,
} from "./starts";
import { chaptersWords, TIERS } from "./words";

interface Props {
  task: TaskSummary;
  onClose: () => void;
}

export const about = (task: TaskSummary) =>
  `${task.title} · 《${task.book_title}》`;

const ready = (state: string) => state === "ready";

export function useOnline(): boolean {
  return ready(useStore(useApp().link).state);
}

/** 这几份能不能照着定；没读成的说出来，能再试一次。换过书库的，等新的读回来以前也说。 */
export function useRenewed(
  read: readonly (readonly [ReadOp, Now<unknown>])[],
): {
  sure: boolean;
  says: ComponentChildren;
} {
  const { library } = useLibrary();
  const sure = read.every(([, one]) => one.sure);
  return {
    sure,
    says: (
      <>
        {read.map(
          ([op, { error, again }]) =>
            error && (
              <ReadFailed key={op.name} op={op} error={error} again={again} />
            ),
        )}
        {library > 0 && !sure && <p>中间换过书库，照现在的重新读过才能定。</p>}
      </>
    ),
  };
}

/**
 * 在已有的任务上改的几个框用的：重发哪几次、换还没做的哪几步、取消的是什么样的任务，都是照读到的定的。
 * 换过书库的，头一次点只说清楚（见 `useSameLibrary`）；`sure` 是那几份在换上来的书库里重新读过了，编辑照着
 * 再认一次，`ready` 才是真。认的是看着的 `seen`，变了要重新认，变回来也要。`version` 是任务现在什么样，给了的，
 * 开着的时候任务变了也要再认。`look` 见 `useLook`。
 */
export function useLookedAgain(
  sure: boolean,
  not: string,
  still: string,
  {
    seen = [],
    version = "",
    look = "",
  }: {
    seen?: readonly (string | undefined)[];
    version?: string;
    look?: string;
  } = {},
) {
  const { same, says, swapped } = useSameLibrary(
    `${not}。选的都还在，看看现在的样子，要做就再点一次。`,
  );
  const { library } = useLibrary();
  const [opened] = useState(library);
  const [before] = useState(version);
  const changed = version !== before;
  const turns = useTurns([version, ...seen]);
  const [agreed, agree] = useAgreed(`${library} ${turns} ${look}`);
  return {
    same,
    /** 换过书库了，下一次点先说清楚、不交。 */
    moved: library !== opened,
    ready: sure && ((!swapped && !changed) || agreed),
    /** 换没换过的话，和要重新认的那一勾。 */
    asks: (
      <>
        {says}
        {(swapped || changed) && (
          <label>
            <input
              type="checkbox"
              disabled={!sure}
              checked={agreed}
              onChange={(event) => agree(event.currentTarget.checked)}
            />{" "}
            {swapped ? "中间换过书库" : "任务刚才变了"}
            ，上面写的是现在的。我重新看过了，{still}
          </label>
        )}
      </>
    ),
  };
}

export function CancelDialog({
  task,
  onClose,
  onSure,
}: Props & { onSure: () => void }) {
  const online = useOnline();
  const { library } = useLibrary();
  const op = detailOf(task);
  const detail = useTaskNow(task);
  const { sure, says } = useRenewed([[op, detail]]);
  const { same, ready, asks } = useLookedAgain(sure, "没有取消", "还是要取消");
  // 换过书库，任务可能早就停下了：照现在的说。
  const now = library > 0 && sure ? detail.value : undefined;
  const gone = !!now && !now.actions.includes("cancel");
  return (
    <Modal title="取消这个任务？" onClose={onClose}>
      <p>{about(now ?? task)}</p>
      {now && (
        <p>
          它现在是“{stateWords(now)}”{gone && "，用不着取消了"}。
        </p>
      )}
      <p>
        已经交出来的都留着。正在发的请求可能照样计费。取消以后这个任务不会再往下做。
      </p>
      {says}
      {asks}
      <div class="ai7-ask-acts">
        <button type="button" data-first onClick={onClose}>
          先不取消
        </button>
        <button
          type="button"
          disabled={!online || !ready || gone}
          onClick={() => same() && onSure()}
        >
          {TASK_ACTIONS.cancel}
        </button>
      </div>
    </Modal>
  );
}

export function ResendDialog({
  task,
  onClose,
  onSure,
}: Props & { onSure: (attempts: AttemptId[]) => void }) {
  const online = useOnline();
  const op = {
    name: "tasks.sends",
    params: {
      book: task.book,
      task: task.task,
      unknown_only: true,
      after: null,
    },
  } as const;
  const got = useNowList(op);
  const held = useRef<{ items: readonly SendRecord[]; lost: number }>(
    undefined,
  );
  held.current = inHand(got)?.value ?? held.current;
  const list = held.current;
  /** 从头读到底、也核对过了。没有读全的不能确认：少列的那几次编辑没有看过。 */
  const all = whole(got);
  const trouble =
    got.state === "failed"
      ? got
      : got.state === "unsure"
        ? got.doubts.find((one) => "again" in one)
        : undefined;
  // 发给谁、算谁的钱，也要是现在的。没有换过书库的，名字没读到也照样能定。
  const { library } = useLibrary();
  const settingsOp = { name: "settings.read" } as const;
  const providersOp = { name: "settings.providers" } as const;
  const settings = useNow(settingsOp);
  const providers = useNow(providersOp);
  const now = useTaskNow(task);
  const { sure, says } = useRenewed(
    library > 0
      ? [
          [detailOf(task), now],
          [settingsOp, settings],
          [providersOp, providers],
        ]
      : [],
  );
  const sends = list?.items ?? [];
  const listed = sends.map(({ attempt }) => attempt);
  // 打开时列着的是哪几次。后来又多出来的，要再看一遍、另外同意；同意以后又变了，不算同意过。
  const [first, setFirst] = useState<readonly AttemptId[]>();
  useEffect(() => {
    if (all && !first) setFirst(listed);
  }, [all]);
  const grown = first ? listed.filter((one) => !first.includes(one)).length : 0;
  const job = jobOf.resend(task.task);
  const look = useLook({ job, manuscript: task.manuscript, attempts: listed }, [
    all ? listed.join() : undefined,
  ]);
  const [agreed, agree] = useAgreed(look);
  const starts = useStarts();
  const before = starts.blocking(job, listed);
  /** 列着的里面，有重发过、没查清就不查了的。 */
  const dropped = starts.drops(...listed) > 0;
  const { same, moved, ready, asks } = useLookedAgain(
    all && sure,
    "没有重发",
    "同意重发",
    { look },
  );
  /** 不是头一次看着就能定的，另外勾一次。换过书库的，那一勾在 `asks` 里。 */
  const asksMore = !moved && (grown > 0 || dropped);
  return (
    <Modal title="重发结果不明的请求？" onClose={onClose}>
      <p>{about(now.value!)}</p>
      <p>下面这些请求发出去以后，不知道结果。重发可能会多算一次钱。</p>
      {trouble && "again" in trouble && (
        <ReadFailed op={op} error={trouble.error} again={trouble.again} />
      )}
      {!all && !trouble && <p>正在读…</p>}
      {says}
      <ul>
        {sends.map((one) => (
          <Sent
            key={one.attempt}
            send={one}
            to={nameOf(one.route, settings.value, providers.value)}
          />
        ))}
      </ul>
      {dropped && (
        <p>
          上回叫它重发的那一次，有没有发出去没查清，可能已经发出去了；再重发可能花两份钱。
        </p>
      )}
      {asksMore && (
        <label>
          <input
            type="checkbox"
            checked={agreed}
            disabled={!all || !sure}
            onChange={(event) => agree(event.currentTarget.checked)}
          />{" "}
          {grown > 0
            ? `刚才又多出 ${grown} 次不知道结果的，上面已经列进来了。这几次我也看过了，同意重发`
            : `看过了，同意重发这 ${sends.length} 次`}
        </label>
      )}
      {!!list?.lost && (
        <p>另有 {list.lost} 次的记录读不出来，这次不会重发它们。</p>
      )}
      {all && sends.length === 0 && <p>现在没有要重发的了。</p>}
      {asks}
      {before && <Blocked key={before.task} start={before} />}
      <div class="ai7-ask-acts">
        <button type="button" data-first onClick={onClose}>
          先不重发
        </button>
        <button
          type="button"
          class="primary"
          disabled={
            !online ||
            !!before ||
            !ready ||
            sends.length === 0 ||
            (asksMore && !agreed)
          }
          onClick={() => same() && onSure(listed)}
        >
          看过了，重发这 {sends.length} 次
        </button>
      </div>
    </Modal>
  );
}

/** `to` 是发给谁：哪个模型、哪个账号、用密钥还是官方客户端。钱算在谁那里，看它。 */
function Sent({ send, to }: { send: SendRecord; to: string }) {
  const characters = send.sent.reduce((sum, one) => sum + one.characters, 0);
  const why = unknownWords(send.why);
  return (
    <li>
      {timeOf(send.at)}，{WORKS[send.work]}，发给 {to}，约{" "}
      {characters.toLocaleString("zh-CN")} 字。{why.what}
      {why.action}
    </li>
  );
}

/** 一条能改用的线路，和给编辑认它用的名字。 */
interface Choice {
  route: Route;
  name: string;
}

const same = (one: Route, other: Route) =>
  one.account === other.account && one.model === other.model;

/** 哪些账号配好了。没查完以前是空的。 */
function useConfigured(settings: Settings | undefined) {
  const { client } = useApp();
  const shown = useShown();
  const [found, setFound] = useState<{
    /** 照哪一份设置查的。 */
    of: Settings;
    configured: Set<AccountId>;
    failed: boolean;
  }>();
  useEffect(() => {
    if (!settings || !shown) return;
    let current = true;
    void Promise.all(
      settings.accounts.map(({ id }) =>
        client
          .read({ name: "credential.status", params: { account: id } })
          .then(
            (read) => [id, read!.value.state === "configured"] as const,
            () => [id, undefined] as const,
          ),
      ),
    ).then((all) => {
      if (!current) return;
      setFound({
        of: settings,
        configured: new Set(all.filter(([, is]) => is).map(([id]) => id)),
        failed: all.some(([, is]) => is === undefined),
      });
    });
    return () => {
      current = false;
    };
  }, [settings, shown]);
  return found;
}

/** 照设置、服务商档案和密钥状态拼出能改用的线路。没配好的、旧模型不列。 */
function choicesOf(
  settings: Settings,
  providers: Providers,
  configured: Set<AccountId>,
  need: Need | undefined,
): Choice[] {
  return settings.accounts.flatMap((account) => {
    const provider = providers.providers.find(
      ({ id }) => id === account.provider,
    );
    if (!provider || !configured.has(account.id)) return [];
    if (provider.own_address && !account.address) return [];
    return provider.models
      .filter((model) => !model.legacy)
      .filter((model) => !need || model[need])
      .map((model) => {
        const bare: Route = {
          provider: provider.id,
          track: provider.track,
          account: account.id,
          model: model.id,
          effort: null,
        };
        // 设置里正用着它的，思考强度照那里的。
        const route =
          settings.tiers.find((one) => one.route && same(one.route, bare))
            ?.route ?? bare;
        return { route, name: nameOf(route, settings, providers) };
      });
  });
}

export function SwitchDialog({
  task,
  onClose,
  onSure,
}: Props & { onSure: (routes: TierRoute[]) => void }) {
  const app = useApp();
  const online = useOnline();
  const settingsOp = { name: "settings.read" } as const;
  const providersOp = { name: "settings.providers" } as const;
  const detailOp = detailOf(task);
  const settings = useNow(settingsOp);
  const providers = useNow(providersOp);
  const detail = useNow(detailOp);
  const { library } = useLibrary();
  const { sure, says } = useRenewed([
    [settingsOp, settings],
    [providersOp, providers],
    [detailOp, detail],
  ]);
  const found = useConfigured(settings.value);
  const [chosen, setChosen] = useState<string>();
  const now = detail.value?.routes ?? [];
  // 还剩几步、缺什么，照现在的说：换线管的是现在还没做的。
  const current = detail.value?.summary ?? task;
  const choices =
    settings.value && providers.value && found && detail.value
      ? choicesOf(
          settings.value,
          providers.value,
          found.configured,
          current.why?.kind === "tool_missing" ? current.why.need : undefined,
        ).filter(
          // 每一档本来就是它的，换了等于没换。
          ({ route }) =>
            !now.every((one) => one.route && same(one.route, route)),
        )
      : undefined;
  const picked = choices?.find(({ route }) => idOf(route) === chosen);
  // 这个任务没有用到模型的，不是没有别的可换。
  const none = detail.value && now.length === 0;
  const { done, total } = current.steps;
  const {
    same: sameNow,
    ready,
    asks,
  } = useLookedAgain(
    // 哪些账号配好了，也要是照现在的设置查的。
    sure && found?.of === settings.value,
    "没有换模型",
    "还是改用它",
    {
      seen: [
        `${done}/${total} ${chosen}`,
        picked && JSON.stringify(picked.route),
      ],
    },
  );
  const gone = library > 0 && sure && !current.actions.includes("switch_route");
  return (
    <Modal title="改用别的模型" onClose={onClose}>
      <p>{about(current)}</p>
      <p>
        {total === null ? "还没做完的部分" : `还没做的 ${total - done} 步`}
        换成下面选的模型。只管这一个任务，
        {isRestored(current)
          ? `不改设置里的三档。它是从备份恢复的，接着做的时候，${RESTORED}`
          : "已经做好的不重做，不改设置里的三档。"}
      </p>
      {gone && <p>它现在是“{stateWords(current)}”，现在换不了模型。</p>}
      {says}
      {found?.failed && <p>有账号这次没能查到配没配好，没有列出来。</p>}
      {none && <p>这个任务没有要模型做的部分，换不了。</p>}
      {!none && choices?.length === 0 && (
        <p>没有别的配好的模型可以换。先去设置里配一个。</p>
      )}
      {!choices && <p>正在读能换的模型…</p>}
      {!none && choices && choices.length > 0 && (
        <fieldset>
          <legend>用哪个模型</legend>
          {choices.map(({ route, name }) => (
            <label key={idOf(route)}>
              <input
                type="radio"
                name="ai7-switch"
                checked={chosen === idOf(route)}
                onChange={() => setChosen(idOf(route))}
              />{" "}
              {name}
            </label>
          ))}
        </fieldset>
      )}
      {asks}
      <div class="ai7-ask-acts">
        <button type="button" data-first onClick={onClose}>
          先不换
        </button>
        {!none && choices?.length === 0 && (
          <button
            type="button"
            onClick={() => {
              onClose();
              app.go({ page: "settings" });
            }}
          >
            {TASK_ACTIONS.set_up_model}
          </button>
        )}
        <button
          type="button"
          class="primary"
          disabled={!online || !picked || none || !ready || gone}
          onClick={() =>
            sameNow() &&
            onSure(now.map(({ tier }) => ({ tier, route: picked!.route })))
          }
        >
          改用它
        </button>
      </div>
    </Modal>
  );
}

/** 补查缺口：另起一个只补缺口的审阅。确认框只有任务、范围、模型。 */
export function FillDialog({
  task,
  refused,
  onClose,
  onSure,
}: Props & {
  /** 刚交过的那一次：服务说有恢复回来的、编辑没有认过。选过的照旧带着。 */
  refused?: StartTask | undefined;
  onSure: (start: StartTask) => void;
}) {
  const app = useApp();
  const online = useOnline();
  // 同一个框里点几次，都是这一个任务。
  const [id] = useState(() => randomId<TaskId>());
  const request: Extract<TaskRequest, { kind: "review" }> = {
    kind: "review",
    range: { kind: "gaps", chapters: [], states: [] },
    scheme: null,
    reread: "reuse",
  };
  const op = {
    name: "tasks.preview",
    params: { manuscript: task.manuscript, request },
  } as const;
  // 是不是大改，只照沿用的问法认：带着选好的去问，服务不一定还这么说。
  const plain = usePreview(op);
  const major = !!plain.value?.review?.major;
  const [reread, setReread] = useState<Reread>();
  // 不是大改了，先前选的作废。
  useEffect(() => {
    if (plain.sure && !major) setReread(undefined);
  }, [plain.sure, major]);
  // 最后要交的。选好了怎么办的，框里写的、勾的都照它，不照沿用的那一份。
  const final = major && reread ? { ...request, reread } : request;
  const decided = useNow<"tasks.preview">(
    final === request
      ? undefined
      : {
          name: "tasks.preview",
          params: { manuscript: task.manuscript, request: final },
        },
    true,
  );
  const seen =
    final === request
      ? plain
      : {
          ...decided,
          ...(plain.error && { error: plain.error, again: plain.again }),
          sure: plain.sure && decided.sure,
        };
  const preview = seen.value;
  const { same, says: moved } = useSameLibrary();
  const job = jobOf.review(task.manuscript);
  const settingsOp = { name: "settings.read" } as const;
  const providersOp = { name: "settings.providers" } as const;
  // 账号和服务商的名字读到了，线路才认得全。
  const settings = useNow(settingsOp);
  const providers = useNow(providersOp);
  const now = useTaskNow(task);
  const { sure, says } = useRenewed([
    [op, seen],
    [settingsOp, settings],
    [providersOp, providers],
    [detailOf(task), now],
  ]);
  const name = (route: Route) => nameOf(route, settings.value, providers.value);
  const [other, setOther] = useState(() => {
    const chosen = refused?.routes[0]?.route;
    return chosen && idOf(chosen);
  });
  // 选的那一条后来没有了，就是没有选：照设置，框里也写着照设置。
  const picked = preview?.others.find((route) => idOf(route) === other);
  const unset = preview?.routes.some((one) => !one.route) && !picked;
  const lacking = preview?.missing.length && !picked;
  const unknown = preview?.unknown ?? [];
  const listed = unknown.map(({ attempt }) => attempt);
  const before = useStarts().blocking(job, listed);
  const choice = JSON.stringify([other, reread]);
  const look = useLook({ job, manuscript: task.manuscript, attempts: listed }, [
    choice,
    lookOf(preview, picked),
  ]);
  const [agreed, agree] = useAgreed(look);
  const routesMoved = useRoutesMoved(
    choice,
    preview && (picked ?? preview.routes),
  );
  // 这一次实际走的线路；走同一条的几档合成一行。
  const lines = new Map<string, string[]>();
  for (const { tier, route } of preview?.routes ?? []) {
    const used = picked ?? route;
    const line = used ? name(used) : "还没有配";
    lines.set(line, [...(lines.get(line) ?? []), TIERS[tier]]);
  }
  const restored = useSawRestored(
    !!refused || isRestored(now.value!) || !!preview?.restored,
    look,
    !sure,
  );
  return (
    <Modal title="补查没查到的" onClose={onClose}>
      <p>
        {now.value!.title} ·{" "}
        {!major
          ? restored.asks
            ? "只补没查到的部分"
            : "只补没查到的部分，别的不重做"
          : reread === "book"
            ? "补没查到的部分，全书再重新通读一遍"
            : "只补没查到的部分；稿件改动很大，全书以前的结论怎么办，在下面选"}
      </p>
      {says}
      {!preview && !seen.error && <p>正在看要做多少…</p>}
      {preview && (
        <>
          <p>
            范围：《{now.value!.book_title}》全书里没查到的{" "}
            {preview.review?.gaps ?? now.value!.gaps} 处。
          </p>
          {preview.review && <p>{chaptersWords(preview.review)}</p>}
          <OnlyThisTime
            others={preview.others}
            picked={picked}
            name={name}
            onPick={setOther}
          />
          {preview.routes.length === 0 && <p>这一次不用模型。</p>}
          <ul class="ai7-lines" aria-label="这一次用的模型">
            {[...lines].map(([line, tiers]) => (
              <li key={line}>
                {tiers.join("、")}：{line}
              </li>
            ))}
          </ul>
          {routesMoved}
          {(unset || !!lacking) && (
            <p>
              {lacking
                ? preview.missing
                    .map(
                      (need) => gapWords({ kind: "tool_missing", need }).what,
                    )
                    .join("")
                : "还没有配模型。"}
              <button
                type="button"
                onClick={() => {
                  onClose();
                  app.go({ page: "settings" });
                }}
              >
                {TASK_ACTIONS.set_up_model}
              </button>
            </p>
          )}
        </>
      )}
      {major && (
        <fieldset>
          <legend>稿件改动很大，以前的结论怎么办</legend>
          {(
            [
              ["book", "重新通读全书"],
              ["reuse_unchecked", "沿用以前的，标明没有复核"],
            ] as const
          ).map(([value, label]) => (
            <label key={value}>
              <input
                type="radio"
                name="ai7-reread"
                checked={reread === value}
                onChange={() => setReread(value)}
              />{" "}
              {label}
            </label>
          ))}
        </fieldset>
      )}
      {preview && (
        <>
          {unknown.length > 0 && (
            <>
              <p>同样的事上次发过，不知道结果。重发可能会多算一次钱。</p>
              <ul>
                {unknown.map((one) => (
                  <Sent key={one.attempt} send={one} to={name(one.route)} />
                ))}
              </ul>
              <label>
                <input
                  type="checkbox"
                  checked={agreed}
                  disabled={!sure}
                  onChange={(event) => agree(event.currentTarget.checked)}
                />{" "}
                看过了，同意重发这 {unknown.length} 次
              </label>
            </>
          )}
          {restored.box}
        </>
      )}
      {before && <Blocked key={before.task} start={before} />}
      {moved}
      <div class="ai7-ask-acts">
        <button type="button" onClick={onClose}>
          先不开始
        </button>
        <button
          type="button"
          class="primary"
          data-first
          disabled={
            !online ||
            !!before ||
            !preview ||
            !sure ||
            !restored.ready ||
            !!unset ||
            !!lacking ||
            (unknown.length > 0 && !agreed) ||
            (major && !reread)
          }
          onClick={() =>
            same() &&
            onSure({
              task: id,
              manuscript: task.manuscript,
              request: final,
              routes: picked
                ? preview!.routes.map(({ tier }) => ({ tier, route: picked }))
                : [],
              resend: unknown.map(({ attempt }) => attempt),
              ...restored.saw,
            })
          }
        >
          开始补查
        </button>
      </div>
    </Modal>
  );
}
