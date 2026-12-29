// 没等到回话的写入，“查一下结果”怎么查。给了 `check` 的只读不写（第 245 条，书目这几件都是）；没给的用
// 同一个写入号、同样的内容再交一次：存过的服务认得，只答原来那份回执，没存过的这次存上。

import { useState } from "preact/hooks";
import type { WriteId } from "../../generated/WriteId";
import type { WriteOp } from "../../generated/WriteOp";
import type { App } from "../../shell/app";
import { useApp } from "../../shell/context";
import type { Notice } from "../../shell/nextStep";
import { toFailure } from "../../transport/host";
import { randomId } from "../../transport/id";
import { Told, useTold } from "./told";

/** 再交时得到这几种回答，说明这次没交成，头一次办成了没有还是不知道。 */
const UNSENT = ["SERVICE_INTERRUPTED", "TIMED_OUT"];

interface After {
  /**
   * 写的是哪一样东西。同一样写成了，这一次和更早几次的“还不知道”就不用再查，跟着收走；比它晚的、
   * 别的写入的，一条也不动。不给就只认内容一模一样的。
   */
  of?: string;
  /** 每次交出去以前问一声，不让交就什么都不做。`again` 是在查头一次的结果。 */
  may?: (again: boolean) => boolean;
  done: () => unknown;
  /** 服务说清了没有写。`again` 是查头一次的结果时说的。 */
  failed: (caught: unknown, again: boolean) => unknown;
  /**
   * 给了它，“查一下结果”就只读不写：读一遍现在的样子，返回接着怎么办，那条提示收走以后再做。读到的和
   * 交出去的一样就照存成了办，不一样就说没有存上，填的留着，由编辑自己再点一次。没读成就抛错：还算
   * 不知道，提示留着能再查。
   */
  check?: () => Promise<() => unknown>;
  /** 没等到回话，写没写下不知道，编辑也没有说不要。 */
  unknown?: () => unknown;
  /** 没等到回话、摆着“查一下结果”时怎么说。不给就说“还不知道刚才的修改存上了没有”，见 `App.fail`。 */
  doubt?: string;
  /** 编辑已经离开这里、给不出按钮时，说不准的事怎么说。 */
  unsure: string;
}

/** 一处的几件写入。`told` 说这一处还在不在，它没了就不再给按钮。 */
export class SureWriter {
  /** 说着“还不知道”的提示，照写的是哪一样分开。`nth` 是第几次写。 */
  readonly #doubts = new Map<string, { nth: number; notice: Notice }[]>();
  #writes = 0;
  /** 编辑说过几次不要写这一样了。在他说以前交出去的，回来时不再给“查一下结果”。 */
  readonly #dropped = new Map<string, number>();
  /** 各样写到第几次为止有着落了。 */
  readonly #settled = new Map<string, number>();

  constructor(
    private readonly app: App,
    private readonly told: Told,
  ) {}

  get gone(): boolean {
    return this.told.gone;
  }

  // 有的页面把它单拿出去用，所以不写成方法。
  readonly write = async (op: WriteOp, after: After): Promise<void> => {
    const { app, told } = this;
    const id = randomId<WriteId>();
    const { of = sameOp(op) } = after;
    const dropped = this.#dropped.get(of);
    const nth = (this.#writes += 1);
    const over = () => told.gone || this.#dropped.get(of) !== dropped;
    let unknown: unknown;
    /** “还不知道”已经摆出去过。 */
    let asked = false;
    /** 还不知道写没写下：给个办法查，编辑已经离开的只说一声。 */
    const unsure = async (): Promise<void> => {
      // 只读不写的，后来又写成了一次，这一次就不用再问了。
      if (after.check && this.#has(of, nth)) return;
      // 说了不要的，不再回到“还不知道”：那一处已经放开让编辑接着填了。
      // 摆出去过、他看了才说不要的，查的那一次晚到没查成，也不再说一遍。
      if (asked && this.#dropped.get(of) !== dropped) return;
      if (over()) return void app.failAs(unknown, after.unsure);
      const look = after.check ? check : send;
      const notice = app.fail(unknown, { check_result: look }, after.doubt);
      told.notice = notice;
      asked = true;
      const doubts = this.#doubts.get(of) ?? [];
      this.#doubts.set(of, [...doubts, { nth, notice }]);
      await after.unknown?.();
    };
    const send = async (): Promise<void> => {
      const again = unknown !== undefined;
      if (after.may && !after.may(again)) return;
      try {
        await app.client.write(op, id);
      } catch (caught) {
        const { code } = toFailure(caught).error;
        if (code === "OUTCOME_UNKNOWN") unknown = caught;
        else if (!unknown || !UNSENT.includes(code)) {
          await after.failed(caught, again);
          return;
        }
        return unsure();
      }
      await settled(after.done);
    };
    const check = async (): Promise<void> => {
      let then: () => unknown;
      try {
        then = await after.check!();
      } catch {
        return unsure();
      }
      // 读的这会儿说了不要的、后来又写成了一次的，读到的不算数。
      if (this.#dropped.get(of) !== dropped || this.#has(of, nth)) return;
      await settled(then);
    };
    /** 有着落了：这一次和更早的提示收走，接着办。 */
    const settled = async (then: () => unknown): Promise<void> => {
      this.#settle(of, nth);
      this.#settled.set(of, Math.max(nth, this.#settled.get(of) ?? 0));
      try {
        await then();
      } catch (caught) {
        app.fail(caught);
      }
    };
    await send();
  };

  /**
   * 编辑说不要了，或者已经用不着查了：“查一下结果”跟着收走。`of` 是只说不要这一样，
   * 不给就是这一处摆着的都不要了。
   */
  forget(of?: string): void {
    if (of === undefined) return this.told.withdraw();
    this.#dropped.set(of, (this.#dropped.get(of) ?? 0) + 1);
    this.#settle(of, Infinity);
  }

  /** 这一样，到第 `upto` 次写为止，都不用再查了。 */
  #settle(of: string, upto: number): void {
    const all = this.#doubts.get(of) ?? [];
    for (const { nth, notice } of all) {
      if (nth <= upto) this.app.withdraw(notice);
    }
    this.#doubts.set(
      of,
      all.filter(({ nth }) => nth > upto),
    );
  }

  /** 这一样的第 `nth` 次写有着落了。 */
  #has(of: string, nth: number): boolean {
    return nth <= (this.#settled.get(of) ?? 0);
  }
}

/** 除了照的是哪一版，写的都一样。 */
function sameOp({ name, params }: WriteOp): string {
  const { base: _, ...rest } = params as { base?: unknown };
  return JSON.stringify([name, rest]);
}

/** 组件里用的：组件拆掉就是编辑离开了。 */
export function useSureWrite(): SureWriter {
  const app = useApp();
  const told = useTold();
  const [sure] = useState(() => new SureWriter(app, told));
  return sure;
}
