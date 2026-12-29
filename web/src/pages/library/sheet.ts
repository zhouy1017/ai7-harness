import type { DataVersion } from "../../generated/DataVersion";
import type { ServiceEpoch } from "../../generated/ServiceEpoch";
import { Held } from "../../shell/held";

/**
 * 从服务读到的一份：什么样子、第几版、哪个服务进程读给的。三样一起走，不拆开。换过进程，库可能是恢复
 * 回来的，版本号一样也不算数。
 *
 * 没有版本或者进程的，是只知道样子、没有对过版本：刚存成的、刚建好的。拿它去写以前要重读。
 */
export interface Seen<Value> {
  readonly value: Value;
  readonly version?: DataVersion | undefined;
  readonly epoch?: ServiceEpoch | undefined;
}

/** 交出去了、还没有定下来的一份：库里可能已经是它。 */
export interface Sent<Value> {
  readonly value: Value;
  /** 交给了哪个服务进程。 */
  readonly epoch: ServiceEpoch | undefined;
}

/** 正填着的一稿。 */
export interface Turn<Value> {
  /** 第几稿。放弃了再填就是另一稿，早先的操作拿着旧号，认得出自己作废了。 */
  readonly turn: number;
  readonly typed: Value;
  /** 照着哪一份改的。 */
  readonly from: Seen<Value>;
  readonly sent: readonly Sent<Value>[];
}

/**
 * 一样东西的草稿：书目、一个人名、要新建的书，各有一份。只有三种状态：
 *
 * - 空着：没有在填，不登记。
 * - 没改：填的和 `from` 一样，也和每一份 `sent` 一样。不登记。
 * - 没存：和其中哪一份不一样。登记着，关窗口要问。
 *
 * 让它变的只有这几个方法：`open` 起一稿，`type` 接着填，`submit` 交出去；交出去的有了着落，存成了
 * 叫 `landed`，没有写叫 `refused`，重读过叫 `reread`；`stored`、`giveUp` 收走。查结果只读不写，读到的也
 * 只经 `landed`、`reread` 进来。`turn` 是操作开始时的第几稿，对不上的什么都不做。
 */
export class Sheet<Value> extends Held<Turn<Value>> {
  #turns = 0;

  constructor(
    app: ConstructorParameters<typeof Held>[0],
    at: ConstructorParameters<typeof Held>[1],
    /** 跟编辑怎么叫它，给的是照着改的那一份。 */
    what: (from: Value) => string,
    private readonly same: (one: Value, other: Value) => boolean,
  ) {
    super(app, at, ({ typed, from, sent }) =>
      [from, ...sent].every(({ value }) => same(typed, value))
        ? undefined
        : [what(from.value), typed],
    );
  }

  /** 还是这一稿。 */
  is(turn: number): boolean {
    return this.value?.turn === turn;
  }

  /** 新起一稿。 */
  open(typed: Value, from: Seen<Value>): void {
    this.set({ turn: (this.#turns += 1), typed, from, sent: [] });
  }

  /** 编辑接着填。 */
  type(typed: Value): void {
    if (this.value) this.set({ ...this.value, typed });
  }

  /** 眼前填的交出去了。 */
  submit(epoch: ServiceEpoch | undefined): Sent<Value> {
    const now = this.value!;
    const one = { value: now.typed, epoch };
    this.set({ ...now, sent: [...now.sent, one] });
    return one;
  }

  /**
   * 交出去的这一份存成了，比它早的也就定了。框里还是它的，这一稿到此为止；又填过的留着，拿它当底接着比。
   * `there` 是查结果时读到的那一份。
   */
  landed(
    turn: number,
    one: Sent<Value>,
    there: Seen<Value> = { value: one.value },
  ): void {
    const now = this.value;
    if (now?.turn !== turn) return;
    if (this.same(now.typed, one.value)) return this.stored();
    this.#read(now, { ...now, from: there, sent: this.#after(now, one) });
  }

  /** 比 `one` 晚交出去、还没有定的里头，最后一份照 `is` 看是的。 */
  later(
    turn: number,
    one: Sent<Value>,
    is: (value: Value) => boolean,
  ): Sent<Value> | undefined {
    const now = this.value;
    if (now?.turn !== turn) return undefined;
    return this.#after(now, one)
      .filter(({ value }) => is(value))
      .at(-1);
  }

  #after({ sent }: Turn<Value>, one: Sent<Value>): readonly Sent<Value>[] {
    return sent.slice(sent.indexOf(one) + 1);
  }

  /**
   * 照读到的换成 `next`。这就不用登记了的，看原先填的是什么：改过的，是库里已经有了，算存成；早就改
   * 回原样的，没有存过什么，不算。
   */
  #read(now: Turn<Value>, next: Turn<Value>): void {
    this.put(next, !this.same(now.typed, now.from.value));
  }

  /** 服务说清了这一份没有写。 */
  refused(turn: number, one: Sent<Value>): void {
    const now = this.value;
    if (now?.turn !== turn) return;
    this.set({ ...now, sent: now.sent.filter((other) => other !== one) });
  }

  /**
   * 重读过了，往后照新的一份改；`typed` 是和它合过以后的。交给早先那个进程的，写没写下都在新的
   * 这一份里了，不再算没定；交给眼前这个进程的可能还在路上，读完才写下，仍算没定。
   */
  reread(turn: number, from: Seen<Value>, typed: Value): void {
    const now = this.value;
    if (now?.turn !== turn) return;
    const sent = now.sent.filter(({ epoch }) => epoch === from.epoch);
    this.#read(now, { ...now, typed, from, sent });
  }

  /** 照着改的那一份，页面又读到了新的。填的、交出去的都不动。 */
  follow(from: Seen<Value>): void {
    if (this.value) this.#read(this.value, { ...this.value, from });
  }

  /** 编辑说了不要。 */
  giveUp(): void {
    this.set(undefined);
  }
}
