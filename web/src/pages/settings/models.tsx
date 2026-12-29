// 模型服务：三档各用哪个、用密钥接入和用订阅登录两区。
//
// 密钥只在密码框里：交给服务的那一下读出来，框当场换成新的（撤销键也找不回来），
// 不进状态、缓存和本机存储。

import type { JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import type { Account } from "../../generated/Account";
import type { AccountId } from "../../generated/AccountId";
import type { ConnectionReport } from "../../generated/ConnectionReport";
import type { CredentialStatus } from "../../generated/CredentialStatus";
import type { DataVersion } from "../../generated/DataVersion";
import type { ModelTier } from "../../generated/ModelTier";
import type { Provider } from "../../generated/Provider";
import type { Route } from "../../generated/Route";
import type { SecretText } from "../../generated/SecretText";
import type { ServiceError } from "../../generated/ServiceError";
import type { Settings } from "../../generated/Settings";
import { gapWords } from "../../features/why/words";
import { useApp, useRead, useKept } from "../../shell/context";
import { errorText } from "../../shell/errorText";
import { errorNotice } from "../../shell/nextStep";
import { ReadFailed } from "../../shell/pieces";
import { useStore } from "../../shell/store";
import { toFailure } from "../../transport/host";
import { randomId } from "../../transport/id";
import { useSame } from "../knowledge/write";
import { settingsChange, useWrite } from "./change";
import { Sends } from "./sends";
import { BILLING, CHECK_ITEMS, PROBLEMS, providerName, TIERS } from "./words";

const statusOp = (account: AccountId) =>
  ({ name: "credential.status", params: { account } }) as const;

const STATES: Record<CredentialStatus["state"], string> = {
  configured: "已配置（密钥已遮住，不再显示）",
  not_configured: "未配置",
  not_on_this_machine: "不在本机",
  unreadable: "读取失败",
};

interface Loaded {
  settings: Settings;
  version: DataVersion;
  providers: Provider[];
}

/** `part` 是画哪一段：模型和账号在最前，开发者开关在最后。 */
export function ModelSettings({ part }: { part: "models" | "developer" }) {
  const settings = useKept({ name: "settings.read" });
  const providers = useKept({ name: "settings.providers" });
  const failed = settings.error
    ? ({ name: "settings.read" } as const)
    : providers.error
      ? ({ name: "settings.providers" } as const)
      : undefined;
  const loaded: Loaded | undefined =
    settings.value && providers.value
      ? {
          settings: settings.value,
          version: settings.version!,
          providers: providers.value.providers,
        }
      : undefined;
  return (
    <>
      {failed && part === "models" && (
        <ReadFailed op={failed} error={(settings.error ?? providers.error)!} />
      )}
      {!loaded && !failed && part === "models" && <p>正在读设置…</p>}
      {loaded && part === "models" && (
        <>
          <Tiers {...loaded} />
          <Accounts {...loaded} />
          <Switches {...loaded} />
        </>
      )}
      {loaded && part === "developer" && <Developer {...loaded} />}
    </>
  );
}

function Developer({ settings, version }: Loaded) {
  const { write, busy } = useWrite();
  return (
    <>
      <section class="ai7-set" aria-label="其他">
        <h2>其他</h2>
        <Switch
          label="开发者模式"
          on={settings.developer}
          busy={busy}
          set={(on) =>
            void write(settingsChange(version, [{ kind: "developer", on }]))
          }
        />
        <p>打开以后多出技术细节，任务的做法和结果不变。平时用不着。</p>
      </section>
      {settings.developer && <Sends settings={settings} />}
    </>
  );
}

function Tiers({ settings, version, providers }: Loaded) {
  const [editing, setEditing] = useState<ModelTier>();
  return (
    <section class="ai7-set" aria-label="高、中、低三档">
      <h2>高、中、低三档各用哪个</h2>
      <p>按档位分配；两条通道之间不会自动换。</p>
      <div class="ai7-tiers">
        {settings.tiers.map(({ tier, route }) => {
          const account = settings.accounts.find(
            (a) => a.id === route?.account,
          );
          const provider = providers.find((p) => p.id === route?.provider);
          return (
            <button
              key={tier}
              type="button"
              class="ai7-tier"
              aria-expanded={editing === tier}
              onClick={() => setEditing(editing === tier ? undefined : tier)}
            >
              <strong>
                {TIERS[tier].name} · {TIERS[tier].use}
              </strong>
              {route ? (
                <>
                  <span>{account?.name ?? "已移除的账号"}</span>
                  <span>
                    {route.model}
                    {route.effort && ` · 思考强度 ${route.effort}`}
                  </span>
                  <small>
                    扣：{provider ? providerName(provider) : route.provider}的
                    {BILLING[provider?.billing ?? "unknown"]}
                  </small>
                </>
              ) : (
                <span>还没有配</span>
              )}
            </button>
          );
        })}
      </div>
      {editing && (
        <Chooser
          key={editing}
          tier={editing}
          settings={settings}
          version={version}
          providers={providers}
          close={() => setEditing(undefined)}
        />
      )}
    </section>
  );
}

function Chooser({
  tier,
  settings,
  version,
  providers,
  close,
}: Loaded & { tier: ModelTier; close: () => void }) {
  const { write, busy } = useWrite();
  const route = settings.tiers.find((one) => one.tier === tier)?.route;
  const [account, setAccount] = useState(route?.account);
  const [model, setModel] = useState(route?.model ?? "");
  const [effort, setEffort] = useState(route?.effort ?? "");
  const [old, setOld] = useState(false);
  const [all, setAll] = useState(settings.tiers.every((one) => !one.route));
  const chosen = settings.accounts.find((one) => one.id === account);
  const provider = providers.find((one) => one.id === chosen?.provider);
  const listed = provider?.models.filter(
    (one) => old || !one.legacy || one.id === model,
  );
  const known = provider?.models.find((one) => one.id === model);
  const typed = !!provider && (provider.own_address || !provider.models.length);
  const same = useSame([account, model, effort, all]);

  function save(next: Route | null) {
    const tiers = next && all ? settings.tiers.map((one) => one.tier) : [tier];
    const unchanged = same();
    void write(
      settingsChange(
        version,
        tiers.map((one) => ({ kind: "bind_tier", tier: one, route: next })),
      ),
      // 存的途中又改了选的，不收走。
      () => unchanged() && close(),
    );
  }

  return (
    <form
      class="ai7-panel"
      aria-label={`${TIERS[tier].name}用哪个`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!provider || !model.trim()) return;
        save({
          provider: provider.id,
          track: provider.track,
          account: chosen!.id,
          model: model.trim(),
          effort: known?.efforts.includes(effort) ? effort : null,
        });
      }}
    >
      <fieldset>
        <legend>用哪一条（只列已经配好的）</legend>
        {settings.accounts.map((one) => (
          <Line
            key={one.id}
            account={one}
            provider={providers.find((p) => p.id === one.provider)}
            checked={one.id === account}
            choose={() => {
              setAccount(one.id);
              setModel("");
              setEffort("");
            }}
          />
        ))}
        {!settings.accounts.length && <p>还没有接入账号，先在下面添加一个。</p>}
      </fieldset>
      {provider && !typed && (
        <label>
          模型
          <select
            value={model}
            onChange={(event) => setModel(event.currentTarget.value)}
          >
            <option value="">请选</option>
            {listed!.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {typed && (
        <label>
          模型名或部署号
          <input
            value={model}
            onInput={(event) => setModel(event.currentTarget.value)}
          />
        </label>
      )}
      {provider?.models.some((one) => one.legacy) && (
        <label>
          <input type="checkbox" checked={old} onChange={() => setOld(!old)} />
          也列出旧模型
        </label>
      )}
      {!!known?.efforts.length && (
        <label>
          思考强度
          <select
            value={effort}
            onChange={(event) => setEffort(event.currentTarget.value)}
          >
            <option value="">默认</option>
            {known.efforts.map((one) => (
              <option key={one}>{one}</option>
            ))}
          </select>
        </label>
      )}
      {known && !known.tool_loop && (
        <p class="ai7-attention">
          {gapWords({ kind: "tool_missing", need: "tool_loop" }).what}
        </p>
      )}
      <label>
        <input type="checkbox" checked={all} onChange={() => setAll(!all)} />
        三档都用这一条
      </label>
      <button
        type="submit"
        class="primary"
        disabled={busy || !provider || !model.trim()}
      >
        就用这个
      </button>
      {route && (
        <button type="button" disabled={busy} onClick={() => save(null)}>
          这一档不配了
        </button>
      )}
      <button type="button" onClick={close}>
        取消
      </button>
    </form>
  );
}

function Line({
  account,
  provider,
  checked,
  choose,
}: {
  account: Account;
  provider: Provider | undefined;
  checked: boolean;
  choose: () => void;
}) {
  const direct = provider?.track === "direct";
  const { value } = useRead(direct ? statusOp(account.id) : undefined);
  const usable = !!provider && (!direct || value?.state === "configured");
  return (
    <label>
      <input
        type="radio"
        name="line"
        checked={checked}
        disabled={!usable && !checked}
        onChange={choose}
      />
      {account.name}
      {provider &&
        ` · ${providerName(provider)} · ${BILLING[provider.billing]}`}
      {value &&
        value.state !== "configured" &&
        `（密钥${STATES[value.state]}）`}
    </label>
  );
}

function Accounts(loaded: Loaded) {
  const { settings, providers } = loaded;
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState<string>();
  const [leftover, setLeftover] = useState<
    { account: AccountId; error: ServiceError }[]
  >([]);
  const app = useApp();

  async function dropKey(account: AccountId): Promise<void> {
    let error: ServiceError | undefined;
    try {
      await app.client.act({ name: "credential.delete", params: { account } });
    } catch (caught) {
      error = toFailure(caught).error;
    }
    setLeftover((all) => [
      ...all.filter((one) => one.account !== account),
      ...(error ? [{ account, error }] : []),
    ]);
  }

  const wanted = search.trim().toLowerCase();
  const hit = (text: string) => text.toLowerCase().includes(wanted);
  const zone = (track: Provider["track"], title: string, note: string) => {
    const mine = providers.filter((one) => one.track === track);
    const accounts = settings.accounts.flatMap((account) => {
      const provider = mine.find((one) => one.id === account.provider);
      return provider && hit(`${account.name} ${providerName(provider)}`)
        ? [{ account, provider }]
        : [];
    });
    const rest = mine
      .filter((one) => hit(providerName(one)))
      .sort((a, b) => Number(a.own_address) - Number(b.own_address));
    return (
      <section class="ai7-set" aria-label={title}>
        <h2>{title}</h2>
        <p>{note}</p>
        <ul class="ai7-rows">
          {accounts.map(({ account, provider }) => (
            <AccountRow
              key={account.id}
              account={account}
              provider={provider}
              dropKey={dropKey}
              {...loaded}
            />
          ))}
          {rest.map((provider) => {
            const has = settings.accounts.some(
              (one) => one.provider === provider.id,
            );
            return (
              <li key={provider.id} aria-label={providerName(provider)}>
                <div class="ai7-line">
                  <span>
                    <strong>{providerName(provider)}</strong> {!has && "未配置"}
                  </span>
                  <button type="button" onClick={() => setAdding(provider.id)}>
                    {has ? "再加一个账号" : "添加"}
                  </button>
                </div>
                {provider.note && <p>{provider.note}</p>}
                {provider.terms && (
                  <p class="ai7-subdued">条款：{provider.terms}</p>
                )}
                {adding === provider.id && (
                  <AddAccount
                    provider={provider}
                    version={loaded.version}
                    close={() => setAdding(undefined)}
                  />
                )}
              </li>
            );
          })}
        </ul>
        {!accounts.length && !rest.length && <p>这一区没有叫这个名字的。</p>}
      </section>
    );
  };

  return (
    <>
      <label class="ai7-set">
        找一家
        <input
          type="search"
          value={search}
          onInput={(event) => setSearch(event.currentTarget.value)}
        />
      </label>
      {leftover.map(({ account, error }) => (
        <div key={account} class="ai7-panel">
          <p>账号已经移除，它的密钥还没有删掉。</p>
          <KeyProblem account={account} error={error} />
          <button type="button" onClick={() => void dropKey(account)}>
            再删一次密钥
          </button>
        </div>
      ))}
      {zone(
        "direct",
        "用密钥接入",
        "到对方的开放平台申请一把密钥，贴进来就能用。密钥存在系统的保险箱里，这里不再显示。",
      )}
      {zone(
        "official_client",
        "用订阅登录",
        "用你自己买的订阅。登录在对方的程序里完成，AI7 不经手你的密码。",
      )}
    </>
  );
}

/**
 * 密钥没办成，写在原位：页面顶上的提示一重新接上就收走了，这一句得留着。
 */
function KeyProblem({
  account,
  error,
}: {
  account: AccountId;
  error: ServiceError;
}) {
  const app = useApp();
  const { text, buttons } = errorNotice(error, {
    check_status: () => app.cache.check(statusOp(account)),
  });
  return (
    <p class="ai7-attention" role="alert">
      {text}
      {buttons.map(([label, act]) => (
        <button key={label} type="button" onClick={() => void act()}>
          {label}
        </button>
      ))}
    </p>
  );
}

/** 密码框。`take` 读出来的同时把框换成新的。 */
function useSecret() {
  const input = useRef<HTMLInputElement>(null);
  const [turn, setTurn] = useState(0);
  const field = (label: string): JSX.Element => (
    <label>
      {label}
      <input
        key={turn}
        ref={input}
        type="password"
        autocomplete="new-password"
        spellcheck={false}
      />
    </label>
  );
  const filled = () => !!input.current?.value.trim();
  const take = (): SecretText | undefined => {
    const element = input.current;
    const secret = element?.value.trim();
    if (!element || !secret) return;
    element.value = "";
    setTurn((one) => one + 1);
    return secret as SecretText;
  };
  return { field, filled, take, focus: () => input.current?.focus() };
}

function AddAccount({
  provider,
  version,
  close,
}: {
  provider: Provider;
  version: DataVersion;
  close: () => void;
}) {
  const app = useApp();
  const { write, busy } = useWrite();
  const secret = useSecret();
  const [id] = useState(() => randomId<AccountId>());
  const [name, setName] = useState(providerName(provider));
  const [address, setAddress] = useState("");
  const [sure, setSure] = useState(false);
  const [missing, setMissing] = useState("");
  // 账号存上以后交密钥：正在交，或者没办成。
  const [keyed, setKeyed] = useState<"sending" | ServiceError>();
  /** 账号存上了，名字或地址后来又改过。 */
  const [later, setLater] = useState(false);
  const same = useSame([name, address]);
  const direct = provider.track === "direct";

  function submit(event: Event) {
    event.preventDefault();
    const lack = !name.trim()
      ? "给这个账号起个名字。"
      : provider.own_address && !address.trim()
        ? "先填接口地址。"
        : provider.own_address && !sure
          ? "先确认密钥只发到这个地址。"
          : direct && !secret.filled()
            ? "先把密钥贴进来。"
            : "";
    setMissing(lack);
    if (lack) return;
    const account: Account = {
      id,
      name: name.trim(),
      provider: provider.id,
      address: provider.own_address ? address.trim() : null,
    };
    setLater(false);
    const unchanged = same();
    void write(
      settingsChange(version, [{ kind: "save_account", account }]),
      async () => {
        // 存的途中又改过的，表单留着，密钥等下一次一起交。
        if (!unchanged()) return setLater(true);
        const key = secret.take();
        if (!key) return close();
        setKeyed("sending");
        try {
          await app.client.act({
            name: "credential.write",
            params: { account: id, secret: key },
          });
          close();
        } catch (caught) {
          setKeyed(toFailure(caught).error);
        }
        app.cache.check(statusOp(id));
      },
    );
  }

  if (keyed) {
    return (
      <div class="ai7-panel">
        {keyed === "sending" ? (
          <p>账号存好了，正在存密钥…</p>
        ) : (
          <>
            <p>账号存好了。密钥要再填的话，在这个账号那一行重新贴一次。</p>
            <KeyProblem account={id} error={keyed} />
            <button type="button" onClick={close}>
              知道了
            </button>
          </>
        )}
      </div>
    );
  }

  return (
    <form class="ai7-panel" autocomplete="off" onSubmit={submit}>
      <label>
        账号名字
        <input
          value={name}
          onInput={(event) => setName(event.currentTarget.value)}
        />
      </label>
      {provider.own_address && (
        <Address
          address={address}
          setAddress={(next) => {
            setAddress(next);
            setSure(false);
          }}
          sure={sure}
          setSure={setSure}
        />
      )}
      {direct && secret.field(`${providerName(provider)}的密钥`)}
      {missing && <p class="ai7-attention">{missing}</p>}
      {later && (
        <p class="ai7-attention">
          账号按刚才那一份存好了，后来改的还没有存。再点一次“保存账号”
          {direct && "，密钥这时一起交"}。
        </p>
      )}
      <button type="submit" class="primary" disabled={busy}>
        保存账号
      </button>
      <button type="button" onClick={close}>
        取消
      </button>
    </form>
  );
}

function Address({
  address,
  setAddress,
  sure,
  setSure,
}: {
  address: string;
  setAddress: (next: string) => void;
  sure: boolean;
  setSure: (next: boolean) => void;
}) {
  return (
    <>
      <label>
        接口地址
        <input
          value={address}
          placeholder="https://…/v1"
          onInput={(event) => setAddress(event.currentTarget.value)}
        />
      </label>
      <label>
        <input type="checkbox" checked={sure} onChange={() => setSure(!sure)} />
        我核对过地址：密钥只发到这里
      </label>
    </>
  );
}

function AccountRow({
  account,
  provider,
  settings,
  version,
  dropKey,
}: Loaded & {
  account: Account;
  provider: Provider;
  dropKey: (account: AccountId) => Promise<void>;
}) {
  const { write, busy, ready } = useWrite();
  const direct = provider.track === "direct";
  const status = useRead(direct ? statusOp(account.id) : undefined);
  const [panel, setPanel] = useState<"key" | "edit" | "remove" | "used">();
  const used = settings.tiers.filter(
    (one) => one.route?.account === account.id,
  );
  const state = status.value?.state;

  return (
    <li aria-label={account.name}>
      <div class="ai7-line">
        <span>
          <strong>{account.name}</strong> {providerName(provider)} ·{" "}
          {BILLING[provider.billing]}
          {state && ` · ${STATES[state]}`}
        </span>
        {direct && (
          <button type="button" onClick={() => setPanel("key")}>
            {state === "configured" || state === "unreadable"
              ? "换密钥"
              : "填写密钥"}
          </button>
        )}
        <button type="button" onClick={() => setPanel("edit")}>
          {provider.own_address ? "改名字和地址" : "改名字"}
        </button>
        <button
          type="button"
          onClick={() => setPanel(used.length ? "used" : "remove")}
        >
          移除
        </button>
      </div>
      {status.error && (
        <ReadFailed op={statusOp(account.id)} error={status.error} />
      )}
      {status.value?.state === "unreadable" && (
        <p class="ai7-attention">
          {Object.values(
            errorText({
              code: "CREDENTIAL_FAILED",
              reason: status.value.problem,
              next: "check_status",
              retryable: false,
              scope: "request",
            }),
          ).join("")}
        </p>
      )}
      {panel === "key" && (
        <KeyForm
          account={account.id}
          replace={state === "configured" || state === "unreadable"}
          close={() => setPanel(undefined)}
        />
      )}
      {panel === "edit" && (
        <EditAccount
          account={account}
          provider={provider}
          version={version}
          close={() => setPanel(undefined)}
        />
      )}
      {panel === "used" && (
        <p class="ai7-attention">
          {used.map((one) => TIERS[one.tier].name).join("、")}
          正在用它。先在上面把这几档换成别的，再移除。
        </p>
      )}
      {panel === "remove" && (
        <div class="ai7-panel">
          <p>
            移除“{account.name}
            ”？只是从 AI7 里拿掉，对方平台上的账号和余额不受影响。
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void write(
                settingsChange(version, [
                  { kind: "remove_account", account: account.id },
                ]),
                () => (direct ? dropKey(account.id) : undefined),
              )
            }
          >
            确认移除
          </button>
          <button type="button" onClick={() => setPanel(undefined)}>
            取消
          </button>
        </div>
      )}
      <Test
        key={panel === "key" ? "changing" : "steady"}
        account={account}
        provider={provider}
        model={used[0]?.route?.model ?? null}
        ready={ready}
      />
    </li>
  );
}

function KeyForm({
  account,
  replace,
  close,
}: {
  account: AccountId;
  replace: boolean;
  close: () => void;
}) {
  const app = useApp();
  const secret = useSecret();
  // 没接上时不收：收了也交不出去，还得重新贴。
  const ready = useStore(app.link).state === "ready";
  const [state, setState] = useState<"idle" | "sending" | ServiceError>("idle");
  const [swap, setSwap] = useState(replace);
  /** 上一把存上了，框里又有了没交的。 */
  const [kept, setKept] = useState(false);
  const same = useSame(account);

  async function submit(event: Event): Promise<void> {
    event.preventDefault();
    if (state === "sending") return;
    const key = secret.take();
    if (!key) return secret.focus();
    setState("sending");
    setKept(false);
    const here = same();
    try {
      await app.client.act({
        name: swap ? "credential.replace" : "credential.write",
        params: { account, secret: key },
      });
      app.cache.check(statusOp(account));
      if (secret.filled()) {
        // 存的途中又贴了一把：框不收走。
        setState("idle");
        setSwap(true);
        setKept(true);
      } else if (here()) close();
    } catch (caught) {
      const { error } = toFailure(caught);
      setState(error);
      if (error.next === "use_replace") setSwap(true);
      app.cache.check(statusOp(account));
    }
  }

  return (
    <form class="ai7-panel" autocomplete="off" onSubmit={submit}>
      {secret.field(swap ? "新的密钥" : "密钥")}
      {kept && <p>刚才那一把存好了。框里后来填的还没有存。</p>}
      {typeof state === "object" && (
        <>
          <KeyProblem account={account} error={state} />
          <p>密钥没有留在页面里，要再试就重新贴一次。</p>
        </>
      )}
      <button
        type="submit"
        class="primary"
        disabled={!ready || state === "sending"}
      >
        保存密钥
      </button>
      <button type="button" onClick={close}>
        取消
      </button>
    </form>
  );
}

function EditAccount({
  account,
  provider,
  version,
  close,
}: {
  account: Account;
  provider: Provider;
  version: DataVersion;
  close: () => void;
}) {
  const { write, busy } = useWrite();
  const [name, setName] = useState(account.name);
  const [address, setAddress] = useState(account.address ?? "");
  const [sure, setSure] = useState(true);
  const same = useSame([name, address]);
  return (
    <form
      class="ai7-panel"
      onSubmit={(event) => {
        event.preventDefault();
        const unchanged = same();
        void write(
          settingsChange(version, [
            {
              kind: "save_account",
              account: {
                ...account,
                name: name.trim(),
                address: provider.own_address ? address.trim() : null,
              },
            },
          ]),
          () => unchanged() && close(),
        );
      }}
    >
      <label>
        账号名字
        <input
          value={name}
          onInput={(event) => setName(event.currentTarget.value)}
        />
      </label>
      {provider.own_address && (
        <Address
          address={address}
          setAddress={(next) => {
            setAddress(next);
            setSure(next === account.address);
          }}
          sure={sure}
          setSure={setSure}
        />
      )}
      <button
        type="submit"
        class="primary"
        disabled={
          busy ||
          !name.trim() ||
          (provider.own_address && (!sure || !address.trim()))
        }
      >
        保存账号
      </button>
      <button type="button" onClick={close}>
        取消
      </button>
    </form>
  );
}

function Test({
  account,
  provider,
  model,
  ready,
}: {
  account: Account;
  provider: Provider;
  model: string | null;
  ready: boolean;
}) {
  const app = useApp();
  const typed = provider.own_address || !provider.models.length;
  const [deployment, setDeployment] = useState("");
  const [testing, setTesting] = useState(false);
  const [report, setReport] = useState<ConnectionReport>();

  async function test(): Promise<void> {
    setTesting(true);
    setReport(undefined);
    try {
      setReport(
        await app.client.act({
          name: "settings.test",
          params: { account: account.id, model: deployment.trim() || model },
        }),
      );
    } catch (caught) {
      app.fail(caught);
    }
    setTesting(false);
  }

  return (
    <div class="ai7-test">
      {typed && (
        <label>
          部署号（可不填）
          <input
            value={deployment}
            onInput={(event) => setDeployment(event.currentTarget.value)}
          />
        </label>
      )}
      <button type="button" disabled={testing || !ready} onClick={test}>
        测一下连接
      </button>
      {testing && <span>在测…（不发稿件）</span>}
      {report && (
        <ul>
          {report.checks.map(({ item, result }) => (
            <li key={item}>
              {CHECK_ITEMS[item]}：
              {result.result === "passed"
                ? "通过"
                : result.result === "not_tested"
                  ? "尚未验证"
                  : `没有通过。${PROBLEMS[result.why].what}${PROBLEMS[result.why].action}`}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Switches({ settings, version }: Loaded) {
  const { write, busy } = useWrite();
  const [proxy, setProxy] = useState<string>();
  const shown = proxy ?? settings.proxy ?? "";
  return (
    <section class="ai7-set" aria-label="额度和代理">
      <h2>额度用完以后</h2>
      <Switch
        label="时段额度用完后，到点自动继续"
        on={settings.auto_continue}
        busy={busy}
        set={(on) =>
          void write(settingsChange(version, [{ kind: "auto_continue", on }]))
        }
      />
      <form
        class="ai7-panel"
        onSubmit={(event) => {
          event.preventDefault();
          void write(
            settingsChange(version, [
              { kind: "proxy", address: shown.trim() || null },
            ]),
            // 存的途中接着写的留着。
            () => setProxy((now) => (now === proxy ? undefined : now)),
          );
        }}
      >
        <label>
          本机代理（只用于发给模型和搜索，留空是不用）
          <input
            value={shown}
            placeholder="http://127.0.0.1:7890"
            onInput={(event) => setProxy(event.currentTarget.value)}
          />
        </label>
        <button type="submit" disabled={busy}>
          保存代理
        </button>
      </form>
    </section>
  );
}

/** 开关照读到的样子摆：点下去先不动，存上了跟着变。 */
export function Switch({
  label,
  on,
  busy,
  set,
}: {
  label: string;
  on: boolean;
  busy: boolean;
  set: (on: boolean) => void;
}) {
  return (
    <label>
      <input
        type="checkbox"
        role="switch"
        checked={on}
        disabled={busy}
        onClick={(event) => {
          event.preventDefault();
          set(!on);
        }}
      />
      {label}
    </label>
  );
}
