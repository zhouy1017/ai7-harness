// 模型服务：三档各用哪个、用密钥接入和用订阅登录两区。
//
// 密钥只在密码框里：交给服务的那一下读出来，框当场换成新的（撤销键也找不回来），
// 不进状态、缓存和本机存储。

import type { JSX } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Account } from "../../generated/Account";
import type { AccountId } from "../../generated/AccountId";
import type { ConnectionReport } from "../../generated/ConnectionReport";
import type { CredentialStatus } from "../../generated/CredentialStatus";
import type { ModelTier } from "../../generated/ModelTier";
import type { Provider } from "../../generated/Provider";
import type { SecretText } from "../../generated/SecretText";
import type { ServiceError } from "../../generated/ServiceError";
import type { Settings } from "../../generated/Settings";
import { gapWords } from "../../features/why/words";
import { useApp, useKept, useRead } from "../../shell/context";
import { errorText } from "../../shell/errorText";
import { errorNotice } from "../../shell/nextStep";
import { ReadFailed } from "../../shell/pieces";
import { useStore } from "../../shell/store";
import type { Seen } from "../library/sheet";
import {
  type AccountForm,
  type AccountText,
  type AddForm,
  type KeySlot,
  type Panel,
  settingsDesk,
  statusOp,
} from "./desk";
import { Sends } from "./sends";
import { BILLING, CHECK_ITEMS, PROBLEMS, providerName, TIERS } from "./words";

const STATES: Record<CredentialStatus["state"], string> = {
  configured: "已配置（密钥已遮住，不再显示）",
  not_configured: "未配置",
  not_on_this_machine: "不在本机",
  unreadable: "读取失败",
};

interface Loaded {
  settings: Settings;
  /** 连着是哪一版、哪个服务进程读给的。 */
  seen: Seen<Settings>;
  providers: Provider[];
}

const useDesk = () => settingsDesk(useApp());
const useReady = () => useStore(useApp().link).state === "ready";
/** 正在拨开关、移除账号、去掉一档，或者没有接上。 */
const useBusy = () => {
  const ready = useReady();
  return useStore(useDesk().busy) || !ready;
};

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
          seen: {
            value: settings.value,
            version: settings.version,
            epoch: settings.epoch,
          },
          providers: providers.value.providers,
        }
      : undefined;
  const desk = useDesk();
  useLayoutEffect(() => {
    if (loaded) desk.follow(loaded.seen);
  }, [settings.value, settings.epoch]);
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

function Developer({ settings, seen }: Loaded) {
  const desk = useDesk();
  const label = "开发者模式";
  return (
    <>
      <section class="ai7-set" aria-label="其他">
        <h2>其他</h2>
        <Switch
          label={label}
          on={settings.developer}
          busy={useBusy()}
          set={(on) => void desk.flip("developer", on, label, seen)}
        />
        <p>打开以后多出技术细节，任务的做法和结果不变。平时用不着。</p>
      </section>
      {settings.developer && <Sends settings={settings} />}
    </>
  );
}

function Tiers(loaded: Loaded) {
  const { settings, providers } = loaded;
  const desk = useDesk();
  const editing = useStore(desk.editing);
  return (
    <section class="ai7-set" aria-label="高、中、低三档">
      <h2>高、中、低三档各用哪个</h2>
      <p>按档位分配；密钥和订阅之间不会自动换。</p>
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
              onClick={() => {
                desk.tier(tier).open(loaded.seen);
                desk.editing.set(editing === tier ? undefined : tier);
              }}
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
      {editing && <Chooser key={editing} tier={editing} {...loaded} />}
    </section>
  );
}

function Chooser({
  tier,
  settings,
  seen,
  providers,
}: Loaded & { tier: ModelTier }) {
  const desk = useDesk();
  const choice = desk.tier(tier);
  const { form } = choice;
  useStore(form.draft);
  const all = useStore(choice.all);
  const said = useStore(form.said);
  const saving = useStore(form.busy);
  const busy = useBusy() || saving;
  const [old, setOld] = useState(false);
  const now = settings.tiers.find((one) => one.tier === tier)?.route;
  const { route } = choice;
  const model = route?.model ?? "";
  const chosen = settings.accounts.find((one) => one.id === route?.account);
  const provider = providers.find((one) => one.id === chosen?.provider);
  const listed = provider?.models.filter(
    (one) => old || !one.legacy || one.id === model,
  );
  const known = provider?.models.find((one) => one.id === model);
  const typed = !!provider && (provider.own_address || !provider.models.length);

  /** 换了模型，原来的思考强度它没有的就不留。 */
  const setModel = (model: string) => {
    const efforts = provider?.models.find((one) => one.id === model)?.efforts;
    const effort = efforts?.includes(route!.effort!) ? route!.effort : null;
    choice.pick({ ...route!, model, effort });
  };
  const close = () => desk.closeTier(tier);
  const save = async () => {
    if (await form.save()) close();
  };

  return (
    <form
      class="ai7-panel"
      aria-label={`${TIERS[tier].name}用哪个`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!provider || !model.trim()) return;
        setModel(model);
        void save();
      }}
    >
      <fieldset>
        <legend>用哪一条（只列已经配好的）</legend>
        {settings.accounts.map((one) => (
          <Line
            key={one.id}
            account={one}
            provider={providers.find((p) => p.id === one.provider)}
            checked={one.id === route?.account}
            choose={({ id, track }) =>
              choice.pick({
                provider: id,
                track,
                account: one.id,
                model: "",
                effort: null,
              })
            }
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
            value={route?.effort ?? ""}
            onChange={(event) =>
              choice.pick({
                ...route!,
                effort: event.currentTarget.value || null,
              })
            }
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
        <input
          type="checkbox"
          checked={all}
          onChange={() => choice.setAll(!all)}
        />
        三档都用这一条
      </label>
      <Said said={said} />
      <button
        type="submit"
        class="primary"
        disabled={busy || !provider || !model.trim()}
      >
        就用这个
      </button>
      {now && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void desk.unbind(tier, seen)}
        >
          这一档不配了
        </button>
      )}
      <button
        type="button"
        onClick={() => {
          form.giveUp();
          close();
        }}
      >
        取消
      </button>
    </form>
  );
}

/** 表下面要说给编辑的一句。 */
function Said({ said }: { said: string | undefined }) {
  if (!said) return null;
  return (
    <p class="ai7-attention" role="alert">
      {said}
    </p>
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
  choose: (provider: Provider) => void;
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
        onChange={() => provider && choose(provider)}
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
  const desk = useDesk();
  const search = useStore(desk.search);
  const adding = useStore(desk.adding);
  const leftover = useStore(desk.leftover);
  useStore(desk.panels);

  const wanted = search.trim().toLowerCase();
  const hit = (text: string) => text.toLowerCase().includes(wanted);
  const zone = (track: Provider["track"], title: string, note: string) => {
    const mine = providers.filter((one) => one.track === track);
    const accounts = settings.accounts.flatMap((account) => {
      const provider = mine.find((one) => one.id === account.provider);
      // 正填着的不收，填的（密钥也在内）收掉就没了。
      return provider &&
        (hit(`${account.name} ${providerName(provider)}`) ||
          desk.inUse(account.id))
        ? [{ account, provider }]
        : [];
    });
    const rest = mine
      .filter((one) => hit(providerName(one)) || adding.has(one.id))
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
                  <button
                    type="button"
                    onClick={() => desk.add(provider, loaded.seen)}
                  >
                    {has ? "再加一个账号" : "添加"}
                  </button>
                </div>
                {provider.note && <p>{provider.note}</p>}
                {provider.terms && (
                  <p class="ai7-subdued">条款：{provider.terms}</p>
                )}
                {adding.has(provider.id) && (
                  <AddAccount
                    key={adding.get(provider.id)!.id}
                    add={adding.get(provider.id)!}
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
          onInput={(event) => desk.search.set(event.currentTarget.value)}
        />
      </label>
      {leftover.map((one) => (
        <div key={one.account} class="ai7-panel">
          <p>
            账号“{one.name}”已经移除，它的密钥
            {one.error ? "还没有删掉。" : "可能还留在系统的保险箱里。"}
          </p>
          {one.error && <KeyProblem account={one.account} error={one.error} />}
          {one.why && <p role="alert">{one.why}</p>}
          <button type="button" onClick={() => void desk.dropKey(one)}>
            再删一次密钥
          </button>
        </div>
      ))}
      {desk.strays(settings).map((one) => (
        <EditAccount key={one.id} edit={one} />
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

/** 密码框。`take` 读出来的同时把框换成新的。框里有没有字记在 `slot` 上，字不记。 */
function useSecret(slot: KeySlot) {
  const input = useRef<HTMLInputElement>(null);
  const [turn, setTurn] = useState(0);
  const filled = () => !!input.current?.value.trim();
  const field = (label: string): JSX.Element => (
    <label>
      {label}
      <input
        key={turn}
        ref={input}
        type="password"
        autocomplete="new-password"
        spellcheck={false}
        onInput={() => slot.type(filled())}
      />
    </label>
  );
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

function AddAccount({ add }: { add: AddForm }) {
  const { form, provider, key } = add;
  const secret = useSecret(key);
  const draft = useStore(form.draft);
  const said = useStore(form.said);
  const sure = useStore(add.sure);
  const missing = useStore(add.missing);
  const later = useStore(add.later);
  const ready = useReady();
  const busy = useStore(form.busy) || !ready;
  // 刚存成、正要交密钥的那一下，框还得在。
  const last = useRef(draft);
  if (draft) last.current = draft;
  const { typed, from } = last.current!;
  const direct = provider.track === "direct";

  return (
    <form
      class="ai7-panel"
      autocomplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        if (draft) void add.submit(secret.filled, secret.take);
      }}
    >
      <Fields edit={add} typed={typed} there={from} sure={sure} />
      {direct && secret.field(`${providerName(provider)}的密钥`)}
      {missing && <p class="ai7-attention">{missing}</p>}
      <Said said={said} />
      {later && (
        <p class="ai7-attention">
          {form.draft.unstored
            ? "账号按刚才那一份存好了，后来改的还没有存。"
            : "账号存好了，密钥还没有交。"}
          再点一次“保存账号”{direct && "，密钥这时一起交"}。
        </p>
      )}
      <button type="submit" class="primary" disabled={busy}>
        保存账号
      </button>
      <button type="button" onClick={() => add.giveUp()}>
        取消
      </button>
    </form>
  );
}

/** 账号的名字和地址。 */
function Fields({
  edit,
  typed,
  there,
  sure,
}: {
  edit: AccountForm;
  typed: AccountText;
  there: Seen<AccountText>;
  sure: boolean;
}) {
  return (
    <>
      <label>
        账号名字
        <input
          value={typed.name}
          onInput={(event) =>
            edit.form.change({ name: event.currentTarget.value }, there)
          }
        />
      </label>
      {edit.provider.own_address && (
        <Address
          address={typed.address}
          setAddress={(next) => edit.setAddress(next, there)}
          sure={sure}
          setSure={(next) => edit.sure.set(next)}
        />
      )}
    </>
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
  seen,
}: Loaded & {
  account: Account;
  provider: Provider;
}) {
  const desk = useDesk();
  const busy = useBusy();
  const ready = useReady();
  const direct = provider.track === "direct";
  const status = useRead(direct ? statusOp(account.id) : undefined);
  useStore(desk.panels);
  const isOpen = (panel: Panel) => desk.isOpen(account.id, panel);
  const open = (panel: Panel) => desk.toggle(account.id, panel, true);
  const used = settings.tiers.filter(
    (one) => one.route?.account === account.id,
  );
  const state = status.value?.state;
  const has = state === "configured" || state === "unreadable";
  const edit = desk.account(account, provider);
  const key = desk.key(account.id, () => account.name);

  return (
    <li aria-label={account.name}>
      <div class="ai7-line">
        <span>
          <strong>{account.name}</strong> {providerName(provider)} ·{" "}
          {BILLING[provider.billing]}
          {state && ` · ${STATES[state]}`}
        </span>
        {direct && (
          <button
            type="button"
            disabled={!state}
            title={state ? undefined : "还没有读到密钥现在的情况"}
            onClick={() => open("key")}
          >
            {has || !state ? "换密钥" : "填写密钥"}
          </button>
        )}
        <button
          type="button"
          onClick={() =>
            edit.open({
              ...seen,
              value: { name: account.name, address: account.address ?? "" },
            })
          }
        >
          {provider.own_address ? "改名字和地址" : "改名字"}
        </button>
        <button
          type="button"
          onClick={() => open(used.length ? "used" : "remove")}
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
      {direct && (
        <KeyPart
          slot={key}
          replace={has}
          open={isOpen("key")}
          close={() => desk.toggle(account.id, "key", false)}
        />
      )}
      <EditAccount edit={edit} />
      {isOpen("used") && !!used.length && (
        <p class="ai7-attention">
          {used.map((one) => TIERS[one.tier].name).join("、")}
          正在用它。先在上面把这几档换成别的，再移除。
        </p>
      )}
      {isOpen("remove") && !used.length && (
        <div class="ai7-panel">
          <p>
            移除“{account.name}
            ”？只是从 AI7 里拿掉，对方平台上的账号和余额不受影响。
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void desk.remove(account, direct, seen)}
          >
            确认移除
          </button>
          <button type="button" onClick={() => desk.keep(account.id)}>
            取消
          </button>
        </div>
      )}
      <Test
        key={isOpen("key") ? "changing" : "steady"}
        account={account}
        provider={provider}
        model={used[0]?.route?.model ?? null}
        ready={ready}
      />
    </li>
  );
}

/** 一个账号的密钥：填的框，和交出去以后怎么样了。框收起来了，没存上也照样说。 */
function KeyPart({
  slot,
  replace,
  open,
  close,
}: {
  slot: KeySlot;
  replace: boolean;
  open: boolean;
  close: () => void;
}) {
  const state = useStore(slot.state);
  return (
    <>
      {open && <KeyForm slot={slot} replace={replace} close={close} />}
      {state === "sending" && !open && (
        <p>{slot.fresh && "账号存好了，"}正在存密钥…</p>
      )}
      {typeof state === "object" && (
        <>
          <KeyProblem account={slot.account} error={state} />
          <p>
            {slot.fresh && "账号存好了。"}
            密钥没有留在页面里，要再试就重新贴一次。
            {!open && (
              <button type="button" onClick={slot.seen}>
                知道了
              </button>
            )}
          </p>
        </>
      )}
    </>
  );
}

function KeyForm({
  slot,
  replace,
  close,
}: {
  slot: KeySlot;
  replace: boolean;
  close: () => void;
}) {
  const secret = useSecret(slot);
  // 没接上时不收：收了也交不出去，还得重新贴。
  const ready = useReady();
  const sending = useStore(slot.state) === "sending";
  const kept = useStore(slot.kept);
  const [had] = useState(replace);
  const swap = slot.swap ?? had;
  // 交着的时候点了取消、又开了一张的，晚到的回话不收走新的这一张。
  const gone = useRef(false);
  useLayoutEffect(() => () => void (gone.current = true), []);

  async function submit(event: Event): Promise<void> {
    event.preventDefault();
    if (sending) return;
    const key = secret.take();
    if (!key) return secret.focus();
    if ((await slot.send(key, swap)) && !gone.current) close();
  }

  return (
    <form class="ai7-panel" autocomplete="off" onSubmit={submit}>
      {secret.field(swap ? "新的密钥" : "密钥")}
      {kept && <p>刚才那一把存好了。框里后来填的还没有存。</p>}
      <button type="submit" class="primary" disabled={!ready || sending}>
        保存密钥
      </button>
      <button
        type="button"
        onClick={() => {
          // 已经交出去的还在路上，登记着等它回话。
          if (!sending) slot.type(false);
          close();
        }}
      >
        取消
      </button>
    </form>
  );
}

/** 改一个账号。没有打开时什么也不摆。 */
function EditAccount({ edit }: { edit: AccountForm }) {
  const { form, provider } = edit;
  const draft = useStore(form.draft);
  const said = useStore(form.said);
  const sure = useStore(edit.sure);
  const ready = useReady();
  const busy = useStore(form.busy) || !ready;
  if (!draft) return null;
  const { typed, from } = draft;
  const lack =
    !typed.name.trim() ||
    (provider.own_address && (!sure || !typed.address.trim()));
  return (
    <form
      class="ai7-panel"
      onSubmit={(event) => {
        event.preventDefault();
        if (!lack) void form.save();
      }}
    >
      <Fields edit={edit} typed={typed} there={from} sure={sure} />
      <Said said={said} />
      <button type="submit" class="primary" disabled={busy || lack}>
        保存账号
      </button>
      <button type="button" onClick={form.giveUp}>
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

function Switches({ settings, seen }: Loaded) {
  const desk = useDesk();
  const { proxy } = desk;
  const busy = useBusy();
  const ready = useReady();
  const draft = useStore(proxy.draft);
  const said = useStore(proxy.said);
  const saving = useStore(proxy.busy) || !ready;
  const there = { ...seen, value: { address: settings.proxy ?? "" } };
  const label = "时段额度用完后，到点自动继续";
  return (
    <section class="ai7-set" aria-label="额度和代理">
      <h2>额度用完以后</h2>
      <Switch
        label={label}
        on={settings.auto_continue}
        busy={busy}
        set={(on) => void desk.flip("auto_continue", on, label, seen)}
      />
      <form
        class="ai7-panel"
        onSubmit={(event) => {
          event.preventDefault();
          void proxy.save();
        }}
      >
        <label>
          本机代理（只用于发给模型和搜索，留空是不用）
          <input
            value={(draft?.typed ?? there.value).address}
            placeholder="http://127.0.0.1:7890"
            onInput={(event) =>
              proxy.change({ address: event.currentTarget.value }, there)
            }
          />
        </label>
        <Said said={said} />
        <button type="submit" disabled={saving || !draft}>
          保存代理
        </button>
        {draft && (
          <button type="button" onClick={proxy.giveUp}>
            不改了
          </button>
        )}
      </form>
    </section>
  );
}

/** 开关照读到的样子摆：点下去先不动，存上了跟着变。正忙着时不真的关掉它：键盘拨的，焦点还要留在上面。 */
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
        aria-disabled={busy}
        onClick={(event) => {
          event.preventDefault();
          if (!busy) set(!on);
        }}
      />
      {label}
    </label>
  );
}
