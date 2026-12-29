// 照着服务里的一份填、填完交回去的表，和点一下就办的一件事。规范资料页和设置页都用它，放在组件之外。
//
// 草稿照 `library/sheet.ts` 记，先后照 `library/desk.ts` 走：拿来写的版本号要是现在这个服务进程读给的，不是
// 就先重读、合过再交；放弃以后，早先的操作一律作废；没等到回话的，“查一下结果”只读不写。

import type { DataVersion } from "../../generated/DataVersion";
import type { ServiceEpoch } from "../../generated/ServiceEpoch";
import type { WriteOp } from "../../generated/WriteOp";
import type { App } from "../../shell/app";
import type { Route } from "../../shell/routes";
import { Store } from "../../shell/store";
import { toFailure } from "../../transport/host";
import { type Seen, type Sent, Sheet } from "../library/sheet";
import type { SureWriter } from "../library/sureWrite";

/** 一张表填的，一栏一个。 */
export type Fields = Readonly<Record<string, string | boolean>>;

/** 接着的是哪个服务进程。没接上就没有。 */
export function epochOf(app: App): ServiceEpoch | undefined {
  const { link } = app.client;
  return link.state === "ready" ? link.epoch : undefined;
}

/** 这一份的版本号是不是现在这个服务进程给的。 */
const isFresh = (app: App, { version, epoch }: Seen<unknown>): boolean =>
  version !== undefined && !!epoch && epoch === epochOf(app);

const isStale = (caught: unknown): boolean =>
  toFailure(caught).error.code === "EDIT_STALE";

const UNSURE =
  "和后台服务的连接断了，还不知道离开以前那次改动存上了没有。回到这里看看现在的样子。";

/** 一栏：跟编辑怎么叫它；写的是什么，说不成一句话的不给。 */
export interface Column<Value> {
  readonly name: string;
  readonly words?: (value: Value) => string;
}

export interface Shape<Value extends Fields> {
  /** 写的是哪一样，见 `SureWriter` 的 `of`。 */
  readonly of: string;
  readonly at: { route: Route; open?: () => void };
  /** 跟编辑怎么叫它，后面接“还没有存好”。 */
  readonly what: (from: Value) => string;
  readonly columns: Readonly<Record<keyof Value, Column<Value>>>;
  /** 服务存下的样子：去掉两头的空这一类。拿它比，也拿它交。 */
  readonly clean: (value: Value) => Value;
  /** 从服务读现在的一份。没有这一样的不给 `value`。 */
  readonly read: () => Promise<
    Omit<Seen<Value>, "value"> & { value?: Value | undefined }
  >;
  readonly op: (value: Value, base: DataVersion) => WriteOp;
  /** 写成了，或者读到已经是这样：摆着的先换过来，再去重读。编辑早就不要了的也叫。 */
  readonly show: (value: Value) => void;
  /** 重新读一遍页面上摆着的。 */
  readonly recheck: () => void;
  /** 保存的按钮上写什么。 */
  readonly button: string;
  /** 正改着的这一样在别处没有了，怎么说。填的都留着，再点就照新的交。 */
  readonly gone?: () => string | undefined;
  /** “查一下结果”查到存上了。平常当场存成的不叫。 */
  readonly checked?: () => void;
}

/** 一张表。没有打开时 `draft` 是空的。 */
export class Form<Value extends Fields> {
  readonly draft: Sheet<Value>;
  /** 表下面要说给编辑的一句。 */
  readonly said = new Store<string | undefined>(undefined);
  /** 存好了，还没有再动过。 */
  readonly done = new Store(false);
  readonly busy = new Store(false);
  /** 最近交出去的那份。连着几次没有回话的，靠它说清是哪一次。 */
  #latest: Sent<Value> | undefined;
  readonly #keys: readonly (keyof Value & string)[];

  constructor(
    private readonly app: App,
    private readonly sure: SureWriter,
    private readonly shape: Shape<Value>,
  ) {
    this.#keys = Object.keys(shape.columns) as (keyof Value & string)[];
    this.draft = new Sheet<Value>(app, shape.at, shape.what, (one, other) =>
      this.#same(one, other),
    );
  }

  #sameAt(key: keyof Value, one: Value, other: Value): boolean {
    const { clean } = this.shape;
    return clean(one)[key] === clean(other)[key];
  }

  #same(one: Value, other: Value): boolean {
    return this.#keys.every((key) => this.#sameAt(key, one, other));
  }

  /** 打开来改。已经打开着的不动。 */
  open(there: Seen<Value>): void {
    if (this.draft.value) return;
    this.#quiet();
    this.draft.open(there.value, there);
  }

  /** 编辑改了几栏。`there` 是页面上现在摆着的那一份，头一次改时照它。 */
  change(change: Partial<Value>, there: Seen<Value>): void {
    this.done.set(false);
    this.open(there);
    this.draft.type({ ...this.draft.value!.typed, ...change });
  }

  readonly giveUp = (): void => {
    this.sure.forget(this.shape.of);
    this.draft.giveUp();
    this.#quiet();
  };

  #quiet(): void {
    this.said.set(undefined);
    this.done.set(false);
  }

  /** 编辑在这一页的别处改成了这几栏：正填着的跟着换，不当成别处改的。 */
  follow(change: Partial<Value>): void {
    const { value } = this.draft;
    if (!value) return;
    const { from } = value;
    this.draft.set({
      ...value,
      typed: { ...value.typed, ...change },
      from: { ...from, value: { ...from.value, ...change } },
    });
  }

  /** 正填着的，和页面上现在摆着的 `there` 比，哪几栏在别处变过。 */
  moved(there: Value): (keyof Value & string)[] {
    const { value } = this.draft;
    if (!value) return [];
    const known = [value.from, ...value.sent].map((one) => one.value);
    return this.#keys.filter(
      (key) =>
        !this.#sameAt(key, there, value.typed) &&
        !known.some((one) => this.#sameAt(key, one, there)),
    );
  }

  /** 存下去。存成了、框里也还是那一份，返回真。 */
  readonly save = async (): Promise<boolean> => {
    const { value } = this.draft;
    if (!value || this.busy.value) return false;
    this.#quiet();
    this.busy.set(true);
    try {
      return await this.#write(value.turn);
    } finally {
      this.busy.set(false);
    }
  };

  /** `again` 是刚因为过时重读过一遍：再说过时就不自己再来了。 */
  async #write(turn: number, again = false): Promise<boolean> {
    const { app, sure, draft, shape } = this;
    const mine = draft.value;
    if (mine?.turn !== turn) return false;
    const { from } = mine;
    if (!isFresh(app, from)) return this.#rebase(turn, again);
    const sent = (this.#latest = draft.submit(from.epoch));
    let stored = false;
    const landed = (there?: Seen<Value>, one = sent): void => {
      stored = draft.is(turn);
      draft.landed(turn, one, there);
      if (stored) this.done.set(!draft.value);
      shape.show(shape.clean(there?.value ?? one.value));
    };
    await sure.write(shape.op(shape.clean(sent.value), from.version!), {
      of: shape.of,
      done: () => landed(),
      failed: async (caught) => {
        draft.refused(turn, sent);
        if (!isStale(caught) || !draft.is(turn)) app.fail(caught);
        else if (again) {
          shape.recheck();
          app.fail(caught);
        } else stored = await this.#rebase(turn, true);
      },
      check: async () => {
        const { value, ...seen } = await shape.read();
        return () =>
          this.#checked(turn, sent, value && { ...seen, value }, landed);
      },
      unsure: UNSURE,
    });
    return stored && !draft.value;
  }

  /** “查一下结果”读到了 `there`。只看，不替编辑交。 */
  #checked(
    turn: number,
    sent: Sent<Value>,
    there: Seen<Value> | undefined,
    landed: (there: Seen<Value>, one?: Sent<Value>) => void,
  ): void {
    const { draft, sure, shape } = this;
    const from = draft.value?.from.value;
    if (there && this.#same(there.value, sent.value)) {
      landed(there);
      return shape.checked?.();
    }
    // 一直没变的不算：后来交的正好是原来的样子，存没存上看不出来。
    const later =
      there && !(from && this.#same(there.value, from))
        ? draft.later(turn, sent, (one) => this.#same(one, there.value))
        : undefined;
    if (there && later) {
      landed(there, later);
      if (!draft.value) sure.forget(shape.of);
      this.said.set(
        `早先那次没有存上，后来那次存好了。${draft.unstored ? `你又填的还在，要存就再点“${shape.button}”。` : ""}`,
      );
      return shape.checked?.();
    }
    shape.recheck();
    const mine = draft.value;
    if (mine?.turn !== turn) return;
    const which = sent === this.#latest ? "刚才" : "早先";
    if (!there) {
      draft.refused(turn, sent);
      this.said.set(
        `${which}那次没有存上。你填的还在，要存就再点“${shape.button}”。`,
      );
      return;
    }
    const changed = this.#merge(turn, there);
    const settled = !draft.unstored;
    if (settled) {
      sure.forget(shape.of);
      draft.stored();
    }
    this.said.set(
      `${which}那次没有存上。${
        settled
          ? this.#same(mine.typed, mine.from.value)
            ? "现在存着的还是原来的样子。"
            : "现在存着的已经和你填的一样，不用再存。"
          : changed.length > 0
            ? this.#tell(changed)
            : `你填的还在，要存就再点“${shape.button}”。`
      }`,
    );
  }

  #tell(changed: readonly string[]): string {
    return `这几栏在别处变过：${changed.join("、")}。你填的还在，没动过的换成了新的。看一下，再点“${this.shape.button}”。`;
  }

  /**
   * 读到的 `there` 和正填着的按栏合，往后照它改。返回在别处变过的几栏。编辑动过的一栏留他填的，没动过的
   * 换成新的；交出去过又改回原来的，也是动过。
   */
  #merge(turn: number, there: Seen<Value>): string[] {
    const { typed, from, sent } = this.draft.value!;
    const known = [typed, from.value, ...sent.map(({ value }) => value)];
    const now = there.value;
    const changed: string[] = [];
    let merged = typed;
    for (const key of this.#keys) {
      if (known.some((one) => this.#sameAt(key, one, now))) continue;
      const { name, words } = this.shape.columns[key];
      if (known.some((one) => !this.#sameAt(key, one, typed))) {
        const says = words?.(now);
        changed.push(
          words ? `${name}（${says ? `现在是“${says}”` : "现在空着"}）` : name,
        );
      } else {
        changed.push(name);
        merged = { ...merged, [key]: now[key] };
      }
    }
    this.draft.reread(turn, there, merged);
    return changed;
  }

  /** 在别处变了，或者换过服务进程：重读一份合好。一栏也没变的照着新的一版直接存。 */
  async #rebase(turn: number, again: boolean): Promise<boolean> {
    const { app, draft, sure, shape } = this;
    let there;
    try {
      there = await shape.read();
    } catch (caught) {
      if (draft.is(turn)) app.fail(caught);
      return false;
    }
    shape.recheck();
    // 读的这会儿编辑可能又填了，也可能说了不要。
    const mine = draft.value;
    if (mine?.turn !== turn) return false;
    const { value } = there;
    if (value === undefined) {
      draft.reread(turn, { ...there, value: mine.from.value }, mine.typed);
      const gone = shape.gone?.();
      this.said.set(gone);
      return gone ? false : this.#write(turn, again);
    }
    const changed = this.#merge(turn, { ...there, value });
    if (!draft.unstored) {
      // 已经是这个样子，也没有还在路上的，用不着再写，早先那几次也不用再查。
      sure.forget(shape.of);
      draft.stored();
      this.done.set(true);
      return true;
    }
    if (changed.length > 0) {
      this.said.set(this.#tell(changed));
      return false;
    }
    return this.#write(turn, again);
  }
}

/** 点一下就办的一件事：停用、删除、拨开关、换一档标准。没有要填的，写的是照点的时候看到的那一份算。 */
export interface Deed<Value> {
  readonly of: string;
  /** 编辑点的时候看到的。 */
  readonly seen: Seen<Value>;
  readonly read: () => Promise<Seen<Value>>;
  /** 还是点的时候的样子：版本号因为别的东西变了，照样能办。 */
  readonly same: (now: Value) => boolean;
  /** 已经是要的样子了。 */
  readonly is: (now: Value) => boolean;
  readonly op: (base: DataVersion) => WriteOp;
  /** 办成了。`now` 是查结果时读到的。 */
  readonly done: (now?: Seen<Value>) => unknown;
  /** 重新读一遍页面上摆着的。 */
  readonly recheck: () => void;
  /** 编辑点的时候看到的，和现在的不一样了，没有办，怎么说。 */
  readonly moved: string;
  /** 查到没有办成，怎么说。 */
  readonly not: string;
  readonly doubt?: string;
  /** 没等到回话。 */
  readonly unknown?: () => unknown;
}

/** 办一件。办成了返回真。 */
export async function doIt<Value>(
  app: App,
  sure: SureWriter,
  deed: Deed<Value>,
): Promise<boolean> {
  let { seen } = deed;
  let ok = false;
  /** 重读一份，能接着办返回真。 */
  const reread = async (): Promise<boolean> => {
    try {
      seen = await deed.read();
    } catch (caught) {
      app.fail(caught);
      return false;
    }
    if (deed.is(seen.value)) {
      ok = true;
      await deed.done(seen);
      return false;
    }
    if (deed.same(seen.value)) return true;
    deed.recheck();
    app.tell(deed.moved);
    return false;
  };
  const write = async (again: boolean): Promise<void> => {
    await sure.write(deed.op(seen.version!), {
      of: deed.of,
      done: () => {
        ok = true;
        return deed.done();
      },
      failed: async (caught) => {
        if (!isStale(caught) || again) {
          deed.recheck();
          app.fail(caught);
        } else if (await reread()) await write(true);
      },
      check: async () => {
        const now = await deed.read();
        return () => {
          if (deed.is(now.value)) return deed.done(now);
          deed.recheck();
          app.tell(deed.not);
        };
      },
      ...(deed.unknown && { unknown: deed.unknown }),
      ...(deed.doubt && { doubt: deed.doubt }),
      unsure: UNSURE,
    });
  };
  if (isFresh(app, seen) || (await reread())) await write(false);
  return ok;
}
