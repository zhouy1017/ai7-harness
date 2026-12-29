// 书目这几件写入：回话没收到时，“查一下结果”用同一个写入号、同样的内容再交一次。
// 存过的服务认得，只答原来那份回执；没存过的这次存上。

import { useState } from "preact/hooks";
import type { ServiceEpoch } from "../../generated/ServiceEpoch";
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
   * 换过服务进程以后，“查一下结果”再交以前先核对：现在的库还认不认得头一次照着写的那一份。库可能是
   * 恢复回来的，版本号碰巧一样，再交就盖掉了。答假的不再交，改叫 `moved`。
   */
  stands?: () => Promise<boolean>;
  moved?: () => unknown;
  /** 没等到回话，写没写下不知道。 */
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
    /** 头一次交给了哪个进程。 */
    const first = this.#epoch;
    const send = async (): Promise<void> => {
      const again = unknown !== undefined;
      let checking = again && !!after.stands && first !== this.#epoch;
      try {
        if (checking) {
          const stands = await after.stands!();
          checking = false;
          // 核对的这会儿说了不要的，不再交。
          if (over()) return;
          if (!stands) {
            this.#settle(of, nth);
            await after.moved?.();
            return;
          }
        }
        if (after.may && !after.may(again)) return;
        await app.client.write(op, id);
      } catch (caught) {
        const { code } = toFailure(caught).error;
        // 核对都没做成的，更没有交，还是不知道。
        if (code === "OUTCOME_UNKNOWN") unknown = caught;
        else if (!unknown || !(checking || UNSENT.includes(code))) {
          await after.failed(caught, again);
          return;
        }
        if (over()) {
          app.failAs(unknown, after.unsure);
        } else {
          const notice = app.fail(unknown, { check_result: send }, after.doubt);
          told.notice = notice;
          const doubts = this.#doubts.get(of) ?? [];
          this.#doubts.set(of, [...doubts, { nth, notice }]);
        }
        await after.unknown?.();
        return;
      }
      this.#settle(of, nth);
      try {
        await after.done();
      } catch (caught) {
        app.fail(caught);
      }
    };
    await send();
  };

  /**
   * 编辑说不要了：“查一下结果”再交一次是会写下去的，跟着收走。`of` 是只说不要这一样，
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

  get #epoch(): ServiceEpoch | undefined {
    const { link } = this.app.client;
    return link.state === "ready" ? link.epoch : undefined;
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
