// 动手以前的确认框：取消任务、重发结果不明的、改用别的模型、开始补查。

import { useEffect, useState } from "preact/hooks";
import type { AccountId } from "../../generated/AccountId";
import type { AttemptId } from "../../generated/AttemptId";
import type { Need } from "../../generated/Need";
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
import { useApp, useRead, useShown } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { useStore } from "../../shell/store";
import { randomId } from "../../transport/id";
import { gapWords, TASK_ACTIONS, unknownWords } from "../../features/why/words";
import { useWhole } from "../versions/reading";
import { timeOf } from "../versions/state";
import { Modal } from "./modal";
import { TIERS, TRACKS, WORK } from "./words";

interface Props {
  task: TaskSummary;
  onClose: () => void;
}

const about = (task: TaskSummary) => `${task.title} · 《${task.book_title}》`;

const ready = (state: string) => state === "ready";

function useOnline(): boolean {
  return ready(useStore(useApp().link).state);
}

export function CancelDialog({
  task,
  onClose,
  onSure,
}: Props & { onSure: () => void }) {
  const online = useOnline();
  return (
    <Modal title="取消这个任务？" onClose={onClose}>
      <p>{about(task)}</p>
      <p>
        已经交出来的都留着。正在发的请求可能照样计费。取消以后这个任务不会再往下做。
      </p>
      <div class="ai7-ask-acts">
        <button type="button" data-first onClick={onClose}>
          先不取消
        </button>
        <button type="button" disabled={!online} onClick={onSure}>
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
  const { client } = useApp();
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
  const { whole, error } = useWhole(useRead(op), (after) =>
    client.read({ name: op.name, params: { ...op.params, after } }),
  );
  const settings = useRead({ name: "settings.read" }).value;
  const providers = useRead({ name: "settings.providers" }).value;
  const sends = whole?.items ?? [];
  const listed = sends.map(({ attempt }) => attempt);
  // 打开时列着的是哪几次。后来又多出来的，要再看一遍、另外同意；同意以后又变了，不算同意过。
  const [first, setFirst] = useState<readonly AttemptId[]>();
  const [agreedTo, setAgreedTo] = useState<string>();
  useEffect(() => {
    if (whole && !first) setFirst(listed);
  }, [whole]);
  const grown = first ? listed.filter((one) => !first.includes(one)).length : 0;
  const agreed = agreedTo === listed.join();
  return (
    <Modal title="重发结果不明的请求？" onClose={onClose}>
      <p>{about(task)}</p>
      <p>下面这些请求发出去以后，不知道结果。重发可能会多算一次钱。</p>
      {error && <ReadFailed op={op} error={error} />}
      {!whole && !error && <p>正在读…</p>}
      <ul>
        {sends.map((one) => (
          <Sent
            key={one.attempt}
            send={one}
            to={nameOf(one.route, settings, providers)}
          />
        ))}
      </ul>
      {grown > 0 && (
        <label>
          <input
            type="checkbox"
            checked={agreed}
            onChange={(event) =>
              setAgreedTo(
                event.currentTarget.checked ? listed.join() : undefined,
              )
            }
          />{" "}
          刚才又多出 {grown}{" "}
          次不知道结果的，上面已经列进来了。这几次我也看过了，同意重发
        </label>
      )}
      {whole && whole.unreadable > 0 && (
        <p>另有 {whole.unreadable} 次的记录读不出来，这次不会重发它们。</p>
      )}
      {whole && sends.length === 0 && <p>现在没有要重发的了。</p>}
      <div class="ai7-ask-acts">
        <button type="button" data-first onClick={onClose}>
          先不重发
        </button>
        <button
          type="button"
          class="primary"
          disabled={!online || sends.length === 0 || (grown > 0 && !agreed)}
          onClick={() => onSure(listed)}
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
      {timeOf(send.at)}，{WORK[send.work]}，发给 {to}，约{" "}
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

/** 哪一条线路。记的是它，不是清单里的第几个：清单重读以后会变长变短。 */
const idOf = ({ account, model }: Route) => `${account} ${model}`;

function nameOf(
  route: Route,
  settings: Settings | undefined,
  providers: Providers | undefined,
): string {
  const account = settings?.accounts.find(({ id }) => id === route.account);
  const provider = providers?.providers.find(({ id }) => id === route.provider);
  const model = provider?.models.find(({ id }) => id === route.model);
  return [
    model?.name ?? route.model,
    account?.name ?? (settings && "已移除的账号"),
    provider?.site ? `${provider.name}${provider.site}` : provider?.name,
    TRACKS[route.track],
  ]
    .filter(Boolean)
    .join(" · ");
}

/** 哪些账号配好了。没查完以前是空的。 */
function useConfigured(settings: Settings | undefined) {
  const { client } = useApp();
  const shown = useShown();
  const [found, setFound] = useState<{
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
  const detailOp = {
    name: "tasks.one",
    params: { book: task.book, task: task.task },
  } as const;
  const settings = useRead(settingsOp);
  const providers = useRead(providersOp);
  const detail = useRead(detailOp);
  const found = useConfigured(settings.value);
  const [chosen, setChosen] = useState<string>();
  const now = detail.value?.routes ?? [];
  const choices =
    settings.value && providers.value && found && detail.value
      ? choicesOf(
          settings.value,
          providers.value,
          found.configured,
          task.why?.kind === "tool_missing" ? task.why.need : undefined,
        ).filter(
          // 每一档本来就是它的，换了等于没换。
          ({ route }) =>
            !now.every((one) => one.route && same(one.route, route)),
        )
      : undefined;
  const picked = choices?.find(({ route }) => idOf(route) === chosen);
  // 这个任务没有用到模型的，不是没有别的可换。
  const none = detail.value && now.length === 0;
  const { done, total } = task.steps;
  return (
    <Modal title="改用别的模型" onClose={onClose}>
      <p>{about(task)}</p>
      <p>
        {total === null ? "还没做完的部分" : `还没做的 ${total - done} 步`}
        换成下面选的模型。只管这一个任务，已经做好的不重做，不改设置里的三档。
      </p>
      {settings.error && <ReadFailed op={settingsOp} error={settings.error} />}
      {providers.error && (
        <ReadFailed op={providersOp} error={providers.error} />
      )}
      {detail.error && <ReadFailed op={detailOp} error={detail.error} />}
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
          disabled={!online || !picked || none}
          onClick={() =>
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
  onClose,
  onSure,
}: Props & { onSure: (start: StartTask) => void }) {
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
  const { value: preview, error } = useRead(op);
  const settingsOp = { name: "settings.read" } as const;
  const providersOp = { name: "settings.providers" } as const;
  const settings = useRead(settingsOp);
  const providers = useRead(providersOp);
  // 账号和服务商的名字读到了，线路才认得全。
  const named = settings.value && providers.value;
  const name = (route: Route) => nameOf(route, settings.value, providers.value);
  const [other, setOther] = useState<string>();
  /** 勾“同意重发”时看着的是哪几次。清单变了就不算同意过。 */
  const [agreedTo, setAgreedTo] = useState<string>();
  const [reread, setReread] = useState<Reread>();
  // 选的那一条后来没有了，就是没有选：照设置，框里也写着照设置。
  const picked = preview?.others.find((route) => idOf(route) === other);
  const unset = preview?.routes.some((one) => !one.route) && !picked;
  const lacking = preview?.missing.length && !picked;
  const unknown = preview?.unknown ?? [];
  const listed = unknown.map(({ attempt }) => attempt).join();
  const agreed = agreedTo === listed;
  // 这一次实际走的线路；走同一条的几档合成一行。
  const lines = new Map<string, string[]>();
  for (const { tier, route } of preview?.routes ?? []) {
    const used = picked ?? route;
    const line = used ? name(used) : "还没有配";
    lines.set(line, [...(lines.get(line) ?? []), TIERS[tier]]);
  }
  const major = preview?.review?.major;
  return (
    <Modal title="补查没查到的" onClose={onClose}>
      <p>
        {task.title} ·{" "}
        {!major
          ? "只补没查到的部分，别的不重做"
          : reread === "book"
            ? "补没查到的部分，全书再重新通读一遍"
            : "只补没查到的部分；稿件改动很大，全书以前的结论怎么办，在下面选"}
      </p>
      {error && <ReadFailed op={op} error={error} />}
      {settings.error && <ReadFailed op={settingsOp} error={settings.error} />}
      {providers.error && (
        <ReadFailed op={providersOp} error={providers.error} />
      )}
      {!preview && !error && <p>正在看要做多少…</p>}
      {preview && (
        <>
          <p>
            范围：《{task.book_title}》全书里没查到的{" "}
            {preview.review?.gaps ?? task.gaps} 处。
          </p>
          <label>
            用哪个模型{" "}
            <select
              value={picked ? idOf(picked) : ""}
              onChange={(event) => setOther(event.currentTarget.value)}
            >
              <option value="">照设置</option>
              {preview.others.map((route) => (
                <option key={idOf(route)} value={idOf(route)}>
                  只这一次改用 {name(route)}
                </option>
              ))}
            </select>
          </label>
          {preview.routes.length === 0 && <p>这一次不用模型。</p>}
          <ul class="ai7-lines" aria-label="这一次用的模型">
            {[...lines].map(([line, tiers]) => (
              <li key={line}>
                {tiers.join("、")}：{line}
              </li>
            ))}
          </ul>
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
                  onChange={(event) =>
                    setAgreedTo(
                      event.currentTarget.checked ? listed : undefined,
                    )
                  }
                />{" "}
                看过了，同意重发这 {unknown.length} 次
              </label>
            </>
          )}
        </>
      )}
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
            !preview ||
            !named ||
            !!unset ||
            !!lacking ||
            (unknown.length > 0 && !agreed) ||
            (major && !reread)
          }
          onClick={() =>
            onSure({
              task: id,
              manuscript: task.manuscript,
              request: { ...request, reread: reread ?? "reuse" },
              routes: picked
                ? preview!.routes.map(({ tier }) => ({ tier, route: picked }))
                : [],
              resend: unknown.map(({ attempt }) => attempt),
            })
          }
        >
          开始补查
        </button>
      </div>
    </Modal>
  );
}
