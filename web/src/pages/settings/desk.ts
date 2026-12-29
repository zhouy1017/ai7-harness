// 设置页手里的事，放在页面之外，挂在 App 上：三档、代理、账号正填着的，和正在交的密钥。写入照
// `knowledge/form.ts` 走。
//
// 密钥只在密码框里，这里一个字也不记，只记“框里有没有交的”，关窗口以前好问一声。

import type { Account } from "../../generated/Account";
import type { AccountId } from "../../generated/AccountId";
import type { ModelTier } from "../../generated/ModelTier";
import type { Provider } from "../../generated/Provider";
import type { Route } from "../../generated/Route";
import type { SecretText } from "../../generated/SecretText";
import type { ServiceEpoch } from "../../generated/ServiceEpoch";
import type { ServiceError } from "../../generated/ServiceError";
import type { SettingChange } from "../../generated/SettingChange";
import type { Settings } from "../../generated/Settings";
import type { App } from "../../shell/app";
import { Held } from "../../shell/held";
import { Store } from "../../shell/store";
import { toFailure } from "../../transport/host";
import { randomId } from "../../transport/id";
import {
  type Deed,
  doIt,
  epochOf,
  type Fields,
  Form,
  type Shape,
} from "../knowledge/form";
import type { Seen } from "../library/sheet";
import { SureWriter } from "../library/sureWrite";
import { Told } from "../library/told";
import { libraryOf, swapping } from "../tasks/swaps";
import { providerName, TIERS } from "./words";

const READ = { name: "settings.read" } as const;
const AT = { route: { page: "settings" } } as const;

export const statusOp = (account: AccountId) =>
  ({ name: "credential.status", params: { account } }) as const;

/** 设置里改了这几样以后的样子。 */
function changed(settings: Settings, changes: readonly SettingChange[]) {
  let now = settings;
  for (const change of changes) {
    if (change.kind === "bind_tier") {
      const tiers = now.tiers.map((one) =>
        one.tier === change.tier ? { ...one, route: change.route } : one,
      );
      now = { ...now, tiers };
    } else if (change.kind === "save_account") {
      const { account } = change;
      const accounts = now.accounts.some((one) => one.id === account.id)
        ? now.accounts.map((one) => (one.id === account.id ? account : one))
        : [...now.accounts, account];
      now = { ...now, accounts };
    } else if (change.kind === "remove_account") {
      const accounts = now.accounts.filter((one) => one.id !== change.account);
      now = { ...now, accounts };
    } else if (change.kind === "proxy") {
      now = { ...now, proxy: change.address };
    } else {
      now = { ...now, [change.kind]: change.on };
    }
  }
  return now;
}

const TIER_NAMES = Object.keys(TIERS) as ModelTier[];

/** 三档各用哪条，一档一栏。线路写成一串字，好比较；没有配的空着。 */
export type TierText = Record<ModelTier, string>;

const routeText = (route: Route | null | undefined): string => {
  if (!route) return "";
  const { provider, track, account, model, effort } = route;
  return JSON.stringify({ provider, track, account, model, effort });
};
export const routeOf = (text: string): Route | null =>
  text ? (JSON.parse(text) as Route) : null;

export const tierText = ({ tiers }: Settings): TierText =>
  Object.fromEntries(
    TIER_NAMES.map((tier) => [
      tier,
      routeText(tiers.find((one) => one.tier === tier)?.route),
    ]),
  ) as TierText;

/** 一档换成哪个，正挑着的。 */
export class TierForm {
  readonly form: Form<TierText>;
  readonly all = new Store(false);

  constructor(
    desk: SettingsDesk,
    readonly tier: ModelTier,
  ) {
    const { name } = TIERS[tier];
    const which = () => (this.all.value ? TIER_NAMES : [tier]);
    this.form = desk.form<TierText>({
      of: `tier ${tier}`,
      at: { ...AT, open: () => desk.editing.set(tier) },
      what: () => `${name}用哪个`,
      columns: Object.fromEntries(
        TIER_NAMES.map((one) => [
          one,
          {
            name: TIERS[one].name,
            words: (text: TierText) => routeOf(text[one])?.model ?? "",
          },
        ]),
      ) as Shape<TierText>["columns"],
      // 只管要换的那几档，别的档在别处换了不相干。
      clean: (text) => {
        const cleaned = (one: ModelTier): string => {
          const route = which().includes(one) && routeOf(text[one]);
          return route
            ? routeText({ ...route, model: route.model.trim() })
            : "";
        };
        return Object.fromEntries(
          TIER_NAMES.map((one) => [one, cleaned(one)]),
        ) as TierText;
      },
      pick: tierText,
      changes: (text) =>
        which().map((one) => ({
          kind: "bind_tier",
          tier: one,
          route: routeOf(text[one]),
        })),
      button: "就用这个",
      checked: () => desk.closeTier(tier),
    });
  }

  open(there: Seen<Settings>): void {
    if (this.form.draft.value) return;
    this.all.set(there.value.tiers.every((one) => !one.route));
    this.form.open({ ...there, value: tierText(there.value) });
  }

  /** 正挑着的那一条。 */
  get route(): Route | null {
    const { value } = this.form.draft;
    return value ? routeOf(value.typed[this.tier]) : null;
  }

  pick(route: Route | null): void {
    const text = routeText(route);
    const tiers = this.all.value ? TIER_NAMES : [this.tier];
    this.#type(Object.fromEntries(tiers.map((one) => [one, text])));
  }

  /** 三档都用这一条，或者只换这一档。 */
  setAll(all: boolean): void {
    const { typed, from } = this.form.draft.value!;
    this.all.set(all);
    this.#type({
      ...(all
        ? Object.fromEntries(TIER_NAMES.map((one) => [one, typed[this.tier]]))
        : from.value),
      [this.tier]: typed[this.tier],
    });
  }

  #type(change: Partial<TierText>): void {
    const { from } = this.form.draft.value!;
    this.form.change(change, from);
  }
}

export type AccountText = { name: string; address: string };

const accountText = ({ name, address }: Account): AccountText => ({
  name,
  address: address ?? "",
});

/** 改一个账号的名字和地址，或者新加一个。 */
export class AccountForm {
  readonly form: Form<AccountText>;
  /** 编辑核对过地址，密钥只发到那里。 */
  readonly sure: Store<boolean>;
  /** 存过了，设置里有这个账号。 */
  saved: boolean;

  constructor(
    desk: SettingsDesk,
    readonly id: AccountId,
    readonly provider: Provider,
    saved: boolean,
    checked?: () => void,
  ) {
    this.saved = saved;
    this.sure = new Store(saved);
    const accountOf = ({ name, address }: AccountText): Account => ({
      id,
      name,
      provider: provider.id,
      address: provider.own_address ? address : null,
    });
    const isSaved = () => this.saved;
    this.form = desk.form<AccountText>({
      of: `account ${id}`,
      at: AT,
      what: ({ name }) =>
        isSaved() ? `账号“${name}”` : `要添的账号（${providerName(provider)}）`,
      columns: {
        name: { name: "账号名字", words: ({ name }) => name },
        address: { name: "接口地址", words: ({ address }) => address },
      },
      clean: ({ name, address }) => ({
        name: name.trim(),
        address: provider.own_address ? address.trim() : "",
      }),
      pick: ({ accounts }) => {
        const found = accounts.find((one) => one.id === id);
        return found && accountText(found);
      },
      changes: (text) => [{ kind: "save_account", account: accountOf(text) }],
      landed: () => {
        this.saved = true;
      },
      button: "保存账号",
      gone: () =>
        isSaved()
          ? "这个账号在别处移除了。你填的还在，再点“保存账号”就把它加回来，密钥要重新填；不要了就点“取消”。"
          : undefined,
      ...(checked && { checked }),
    });
  }

  open(there: Seen<AccountText>): void {
    if (!this.form.draft.value) this.sure.set(true);
    this.form.open(there);
  }

  setAddress(address: string, there: Seen<AccountText>): void {
    this.form.change({ address }, there);
    this.sure.set(address === this.form.draft.value?.from.value.address);
  }
}

/** 一个账号的密钥：框里有没有还没交的，正交着的怎么样了。 */
export class KeySlot {
  readonly state = new Store<"idle" | "sending" | ServiceError>("idle");
  /** 框里填着还没有交，或者交了还没有回话。只记第几次动它，不记填的是什么。 */
  readonly typed: Held<number>;
  /** 是接一家的时候交的，账号刚存好。 */
  fresh = false;
  /** 已经有一把了，要用“换”的办法交。空着是照保险箱里现在的情况。 */
  swap: boolean | undefined;
  /** 上一把存上了，框里又有了没交的。 */
  readonly kept = new Store(false);
  #turn = 0;

  constructor(
    private readonly app: App,
    readonly account: AccountId,
    name: () => string,
  ) {
    this.typed = new Held<number>(app, AT, (turn) => [
      `“${name()}”的密钥`,
      turn,
    ]);
  }

  type(filled: boolean): void {
    this.typed.set(filled ? (this.#turn += 1) : undefined);
  }

  /** 交出去。存上了、框里也没有后来又填的，返回真。 */
  async send(secret: SecretText, replace: boolean): Promise<boolean> {
    const { app, account, state, typed } = this;
    const turn = (this.#turn += 1);
    typed.set(turn);
    state.set("sending");
    this.kept.set(false);
    const name = replace ? "credential.replace" : "credential.write";
    try {
      await app.client.act({ name, params: { account, secret } });
      state.set("idle");
      this.fresh = false;
      this.swap = true;
      if (typed.value === turn) typed.stored();
      else this.kept.set(typed.value !== undefined);
      return typed.value === undefined;
    } catch (caught) {
      const { error } = toFailure(caught);
      if (error.next === "use_replace") this.swap = true;
      if (typed.value === turn) typed.set(undefined);
      state.set(error);
      return false;
    } finally {
      app.cache.check(statusOp(account));
    }
  }

  /** 没存上的那句话，编辑看过了。 */
  readonly seen = (): void => {
    this.fresh = false;
    this.state.set("idle");
  };
}

/** 接一家：先存账号，再交密钥。 */
export class AddForm extends AccountForm {
  /** 还差什么，写给编辑看。 */
  readonly missing = new Store("");
  /** 账号存上了，名字、地址或者密钥还没有交。 */
  readonly later = new Store(false);
  readonly key: KeySlot;

  constructor(
    private readonly desk: SettingsDesk,
    provider: Provider,
    { version, epoch }: Seen<Settings>,
  ) {
    const id = randomId<AccountId>();
    super(desk, id, provider, false, () => this.#checked());
    this.key = desk.key(id, () => this.#name);
    this.key.fresh = true;
    const value = { name: providerName(provider), address: "" };
    this.form.open({ value, version, epoch });
  }

  get #name(): string {
    const typed = this.form.draft.value?.typed.name.trim();
    return typed || providerName(this.provider);
  }

  /** `take` 把密码框里的取出来，框当场清掉。 */
  async submit(
    filled: () => boolean,
    take: () => SecretText | undefined,
  ): Promise<void> {
    const { form, provider, missing, later } = this;
    const { name, address } = form.draft.value!.typed;
    const direct = provider.track === "direct";
    const lack = !name.trim()
      ? "给这个账号起个名字。"
      : provider.own_address && !address.trim()
        ? "先填接口地址。"
        : provider.own_address && !this.sure.value
          ? "先确认密钥只发到这个地址。"
          : direct && !filled()
            ? "先把密钥贴进来。"
            : "";
    missing.set(lack);
    if (lack) return;
    later.set(false);
    if (!(await form.save())) {
      // 存的途中又改过的，表单留着，密钥等下一次一起交。
      const { value } = form.draft;
      const sentIt = this.saved && !!value && !form.said.value;
      later.set(sentIt);
      return;
    }
    const key = direct ? take() : undefined;
    this.desk.closeAdding(provider);
    if (key) await this.key.send(key, false);
  }

  /** “查一下结果”查到账号存上了。只看，密钥等编辑再点一次才交。 */
  #checked(): void {
    const { form, provider, desk } = this;
    if (provider.track !== "direct") return desk.closeAdding(provider);
    if (!form.draft.value) {
      form.open({
        value: desk.accountNow(this.id) ?? { name: "", address: "" },
      });
    }
    this.later.set(true);
  }

  giveUp(): void {
    this.form.giveUp();
    this.key.type(false);
    this.desk.closeAdding(this.provider);
  }
}

/** 账号移除了，它的密钥还没有删掉。`error` 是删过一次没删成，`why` 是点了、可是先没有删。 */
export interface Leftover {
  account: AccountId;
  name: string;
  error?: ServiceError;
  why?: string;
}

const WAIT =
  "正在恢复或者合并备份，或者后台服务还没有接好，先没有删。弄好以后再点一次。";
const UNREAD =
  "没有读到现在有哪些账号，说不准这个号是不是又在用，先没有删。再点一次试试。";

export type Panel = "key" | "remove" | "used";

type ShapeOf<Value extends Fields> = Omit<
  Shape<Value>,
  "read" | "op" | "show" | "recheck"
> & {
  /** 设置里的这一样。 */
  pick: (settings: Settings) => Value | undefined;
  changes: (value: Value) => SettingChange[];
  landed?: () => void;
};

export class SettingsDesk {
  /** 正挑着哪一档。 */
  readonly editing = new Store<ModelTier | undefined>(undefined);
  readonly search = new Store("");
  /** 哪几个账号的哪几块打开着。 */
  readonly panels = new Store<ReadonlySet<string>>(new Set());
  readonly adding = new Store<ReadonlyMap<string, AddForm>>(new Map());
  readonly leftover = new Store<readonly Leftover[]>([]);
  /** 正在拨开关、移除账号、去掉一档。 */
  readonly busy = new Store(false);
  readonly proxy: Form<{ address: string }>;
  readonly #sure: SureWriter;
  readonly #tiers = new Map<ModelTier, TierForm>();
  readonly #accounts = new Map<AccountId, AccountForm>();
  readonly #keys = new Map<AccountId, KeySlot>();
  /** 移除交出去了没等到回话的，和交给了哪个服务进程。 */
  readonly #removing = new Map<
    AccountId,
    { name: string; epoch: ServiceEpoch | undefined }
  >();
  #now: Settings | undefined;

  constructor(private readonly app: App) {
    this.#sure = new SureWriter(app, new Told(app));
    this.proxy = this.form<{ address: string }>({
      of: "proxy",
      at: AT,
      what: () => "本机代理",
      columns: {
        address: { name: "本机代理", words: ({ address }) => address },
      },
      clean: ({ address }) => ({ address: address.trim() }),
      pick: ({ proxy }) => ({ address: proxy ?? "" }),
      changes: ({ address }) => [{ kind: "proxy", address: address || null }],
      button: "保存代理",
    });
  }

  async #read(): Promise<Seen<Settings>> {
    const epoch = epochOf(this.app);
    const read = await this.app.client.read(READ);
    return { ...read!, epoch };
  }

  #show(changes: readonly SettingChange[]): void {
    const { cache } = this.app;
    this.#now = cache.wrote(READ, (now) => changed(now, changes)) ?? this.#now;
    cache.changed("settings");
  }

  readonly #recheck = (): void => this.app.cache.check(READ);

  form<Value extends Fields>(shape: ShapeOf<Value>): Form<Value> {
    const { pick, changes, landed, ...rest } = shape;
    return new Form<Value>(this.app, this.#sure, {
      ...rest,
      read: async () => {
        const { value, ...seen } = await this.#read();
        return { ...seen, value: pick(value) };
      },
      op: (value, base) => ({
        name: "settings.change",
        params: { base, changes: changes(value) },
      }),
      show: (value) => {
        landed?.();
        this.#show(changes(value));
      },
      recheck: this.#recheck,
    });
  }

  tier(tier: ModelTier): TierForm {
    let one = this.#tiers.get(tier);
    if (!one) this.#tiers.set(tier, (one = new TierForm(this, tier)));
    return one;
  }

  closeTier(tier: ModelTier): void {
    if (this.editing.value !== tier) return;
    if (!this.tier(tier).form.draft.value) this.editing.set(undefined);
  }

  account(account: Account, provider: Provider): AccountForm {
    let one = this.#accounts.get(account.id);
    if (!one) {
      one = new AccountForm(this, account.id, provider, true);
      this.#accounts.set(account.id, one);
    }
    return one;
  }

  /** 正改着、可是设置里已经没有的账号。 */
  strays({ accounts }: Settings): AccountForm[] {
    return [...this.#accounts.values()].filter(
      ({ id, form }) =>
        form.draft.value && !accounts.some((one) => one.id === id),
    );
  }

  /** 这个账号现在记着的名字和地址。 */
  accountNow(id: AccountId): AccountText | undefined {
    const found = this.#now?.accounts.find((one) => one.id === id);
    return found && accountText(found);
  }

  key(account: AccountId, name: () => string): KeySlot {
    let one = this.#keys.get(account);
    if (!one) {
      this.#keys.set(account, (one = new KeySlot(this.app, account, name)));
    }
    return one;
  }

  add(provider: Provider, seen: Seen<Settings>): void {
    if (this.adding.value.has(provider.id)) return;
    const form = new AddForm(this, provider, seen);
    this.adding.set(new Map(this.adding.value).set(provider.id, form));
  }

  closeAdding({ id }: Provider): void {
    const rest = new Map(this.adding.value);
    rest.delete(id);
    this.adding.set(rest);
  }

  isOpen(account: AccountId, panel: Panel): boolean {
    return this.panels.value.has(`${panel} ${account}`);
  }

  toggle(account: AccountId, panel: Panel, open: boolean): void {
    const now = new Set(this.panels.value);
    if (open) now.add(`${panel} ${account}`);
    else now.delete(`${panel} ${account}`);
    this.panels.set(now);
  }

  /** 这个账号有正开着的、正填着的，找一家时照样摆着。 */
  inUse(account: AccountId): boolean {
    const key = this.#keys.get(account);
    return (
      (["key", "remove", "used"] as const).some((one) =>
        this.isOpen(account, one),
      ) ||
      !!this.#accounts.get(account)?.form.draft.value ||
      (!!key && key.state.value !== "idle")
    );
  }

  async #do<Value>(
    seen: Seen<Settings>,
    deed: Pick<Deed<Value>, "of" | "same" | "is" | "not" | "moved"> &
      Partial<Pick<Deed<Value>, "done" | "doubt" | "unknown">> & {
        pick: (settings: Settings) => Value;
        changes: SettingChange[];
      },
  ): Promise<void> {
    if (this.busy.value) return;
    this.busy.set(true);
    const { pick, changes, done, ...rest } = deed;
    const seenOf = ({ value, ...at }: Seen<Settings>): Seen<Value> => ({
      ...at,
      value: pick(value),
    });
    try {
      await doIt<Value>(this.app, this.#sure, {
        ...rest,
        seen: seenOf(seen),
        read: async () => seenOf(await this.#read()),
        op: (base) => ({ name: "settings.change", params: { base, changes } }),
        done: (now) => {
          this.#show(changes);
          return done?.(now);
        },
        recheck: this.#recheck,
      });
    } finally {
      this.busy.set(false);
    }
  }

  /** 拨一个开关。 */
  flip(
    kind: "auto_continue" | "developer",
    on: boolean,
    label: string,
    seen: Seen<Settings>,
  ): Promise<void> {
    return this.#do<boolean>(seen, {
      of: kind,
      pick: (settings) => settings[kind],
      changes: [{ kind, on }],
      same: () => true,
      is: (now) => now === on,
      moved: "",
      not: `“${label}”没有改成。要改就再点一次。`,
      doubt: `还不知道“${label}”改成了没有。点“查一下结果”，只去看，不会再改。`,
    });
  }

  /** 这一档不配了。 */
  unbind(tier: ModelTier, seen: Seen<Settings>): Promise<void> {
    const { name } = TIERS[tier];
    const pick = (settings: Settings) => tierText(settings)[tier];
    const was = pick(seen.value);
    return this.#do<string>(seen, {
      of: `tier ${tier}`,
      pick,
      changes: [{ kind: "bind_tier", tier, route: null }],
      same: (now) => now === was,
      is: (now) => !now,
      done: () => {
        this.tier(tier).form.giveUp();
        this.closeTier(tier);
      },
      moved: `${name}在别处换过了，没有去掉。看一下现在用的是哪个，还要去掉就再点一次。`,
      not: `${name}没有去掉。要去掉就再点一次“这一档不配了”。`,
      doubt: `还不知道${name}去掉了没有。点“查一下结果”，只去看，不会再改。`,
    });
  }

  /** 移除一个账号，再把它的密钥从保险箱里删掉。`direct` 是有密钥的。 */
  remove(
    account: Account,
    direct: boolean,
    seen: Seen<Settings>,
  ): Promise<void> {
    const { id, name } = account;
    const pick = ({ accounts }: Settings) =>
      JSON.stringify(accounts.find((one) => one.id === id) ?? null);
    const was = pick(seen.value);
    const epoch = epochOf(this.app);
    return this.#do<string>(seen, {
      of: `removal ${id}`,
      pick,
      changes: [{ kind: "remove_account", account: id }],
      same: (now) => now === was,
      is: (now) => now === "null",
      done: async (now) => {
        this.#removing.delete(id);
        this.#accounts.get(id)?.form.giveUp();
        for (const one of ["key", "remove", "used"] as const) {
          this.toggle(id, one, false);
        }
        if (!direct) return;
        // 是读出来的，不是刚办成的：只留个入口，不替编辑删。
        if (now) this.#leave({ account: id, name });
        else await this.dropKey({ account: id, name });
      },
      ...(direct && {
        unknown: () => void this.#removing.set(id, { name, epoch }),
      }),
      moved: `“${name}”在别处改过，没有移除。看一下现在的样子，还要移除就再点一次。`,
      not: `“${name}”没有移除。要移除就再点一次“确认移除”。`,
      doubt: `还不知道“${name}”移除了没有。点“查一下结果”，只去看，不会再移除。`,
    });
  }

  /** 不移除了。 */
  keep(account: AccountId): void {
    this.#sure.forget(`removal ${account}`);
    this.toggle(account, "remove", false);
  }

  #leave(one: Leftover): void {
    const rest = this.leftover.value.filter(
      ({ account }) => account !== one.account,
    );
    this.leftover.set([...rest, one]);
  }

  /** 不用再删了。 */
  #done(account: AccountId): void {
    this.leftover.set(
      this.leftover.value.filter((one) => one.account !== account),
    );
  }

  /**
   * 删掉一把密钥。先读一遍现在有哪些账号：恢复过备份的，同一个号可能又回来了，正用着它。还在用、没读成、
   * 正在换库的都不删，说清楚为什么。
   */
  async dropKey({ account, name }: Leftover): Promise<void> {
    const { app } = this;
    const library = libraryOf(app);
    const epoch = epochOf(app);
    const wait = () =>
      swapping(app) || library !== libraryOf(app) || epoch !== epochOf(app);
    if (wait()) return this.#leave({ account, name, why: WAIT });
    let now: Settings;
    try {
      now = (await this.#read()).value;
    } catch {
      const why = wait() ? WAIT : UNREAD;
      return this.#leave({ account, name, why });
    }
    if (now.accounts.some((one) => one.id === account)) {
      this.#done(account);
      app.tell(`账号“${name}”又在用了，它的密钥没有删。`);
      return;
    }
    if (wait()) return this.#leave({ account, name, why: WAIT });
    try {
      await this.app.client.act({
        name: "credential.delete",
        params: { account },
      });
      this.#done(account);
    } catch (caught) {
      this.#leave({ account, name, error: toFailure(caught).error });
    }
  }

  /**
   * 页面读到了新的一份。移除没等到回话、提示也收走了的，在这里看出它到底移没移除：不在了，密钥还留在
   * 保险箱里，给个入口。
   */
  readonly follow = ({ value, epoch }: Seen<Settings>): void => {
    this.#now = value;
    // 恢复备份把同一个号带回来了：密钥又在用，删它的入口马上收走。
    for (const { account } of this.leftover.value) {
      if (value.accounts.some(({ id }) => id === account)) this.#done(account);
    }
    for (const [id, one] of this.#removing) {
      if (!value.accounts.some((account) => account.id === id)) {
        this.#removing.delete(id);
        this.#leave({ account: id, name: one.name });
      } else if (epoch !== one.epoch && epoch === epochOf(this.app)) {
        this.#removing.delete(id);
      }
    }
  };
}

const desks = new WeakMap<App, SettingsDesk>();

export function settingsDesk(app: App): SettingsDesk {
  let desk = desks.get(app);
  if (!desk) desks.set(app, (desk = new SettingsDesk(app)));
  return desk;
}
