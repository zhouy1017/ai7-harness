import type { App } from "./app";
import type { Route } from "./routes";
import { Store } from "./store";

/**
 * 一页上正填着、还没有存、本机也没有记着的一份东西。放在组件之外，跟着页面的会话走：组件拆掉、画面
 * 换成别的，填的都还在。放进来就登记上（`App.holdUnstored`）：关窗口以前会问，断开时也说得到。
 *
 * 收走只有两种时候：编辑说了不要，`set(undefined)`；存成了，而且这时填的还是交出去的那一份，
 * `stored()`。正问着关不关窗口的，照这个分清怎么改口。
 */
export class Held<Value> extends Store<Value | undefined> {
  /** 登记着的那一份的样子，没有登记就是空的。变一下算又改了一次。 */
  #as: string | undefined;

  /**
   * `tell` 给两样：跟编辑怎么叫它，后面接“还没有存好”；填的是什么，变了才算又改了一次。没有改过、
   * 用不着存的给空的。
   * `open` 是到了 `route` 这一页，怎么摆出填着它的那一块。
   */
  constructor(
    private readonly app: App,
    private readonly at: { route: Route; open?: () => void },
    private readonly tell: (
      value: Value,
    ) => readonly [what: string, typed: unknown] | undefined,
  ) {
    super(undefined);
  }

  /** 有没有没存的。 */
  get unstored(): boolean {
    return this.#as !== undefined;
  }

  override set(value: Value | undefined): void {
    this.put(value, false);
  }

  /** 存成了，收走。 */
  stored(): void {
    this.put(undefined, true);
  }

  /** `stored` 是万一不用登记了，算不算存成的：重读一遍，填的已经在库里了，也算。 */
  protected put(value: Value | undefined, stored: boolean): void {
    super.set(value);
    const told = value === undefined ? undefined : this.tell(value);
    const as = told && JSON.stringify(told);
    if (as === this.#as) return;
    this.#as = as;
    const one = told && { what: told[0], ...this.at };
    this.app.holdUnstored(this, one, stored);
  }
}
