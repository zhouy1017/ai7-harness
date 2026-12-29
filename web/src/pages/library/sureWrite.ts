// 书目这几件写入：回话没收到时，“查一下结果”用同一个写入号、同样的内容再交一次。
// 存过的服务认得，只答原来那份回执；没存过的这次存上。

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
   * 写的是哪一样东西。后来同一样又写成了，早先那次“还不知道”就不用再查，跟着收走；别的写入的提示
   * 一条也不动。不给就只认内容一模一样的。
   */
  of?: string;
  /** 每次交出去以前问一声，不让交就什么都不做。`again` 是在查头一次的结果。 */
  may?: (again: boolean) => boolean;
  done: () => unknown;
  /** 服务说清了没有写。 */
  failed: (caught: unknown) => unknown;
  /** 没等到回话，写没写下不知道。 */
  unknown?: () => unknown;
  /** 没等到回话、摆着“查一下结果”时怎么说。不给就说“还不知道刚才的修改存上了没有”，见 `App.fail`。 */
  doubt?: string;
  /** 编辑已经离开这里、给不出按钮时，说不准的事怎么说。 */
  unsure: string;
}

/** 一处的几件写入。`told` 说这一处还在不在，它没了就不再给按钮。 */
export class SureWriter {
  /** 说着“还不知道”的提示，照写的是哪一样分开。 */
  readonly #doubts = new Map<string, Notice[]>();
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
    let unknown: unknown;
    const send = async (): Promise<void> => {
      if (after.may && !after.may(unknown !== undefined)) return;
      try {
        await app.client.write(op, id);
      } catch (caught) {
        const { code } = toFailure(caught).error;
        if (code === "OUTCOME_UNKNOWN") unknown = caught;
        else if (!unknown || !UNSENT.includes(code)) {
          await after.failed(caught);
          return;
        }
        if (told.gone || this.#dropped.get(of) !== dropped) {
          app.failAs(unknown, after.unsure);
        } else {
          const notice = app.fail(unknown, { check_result: send }, after.doubt);
          told.notice = notice;
          this.#doubts.set(of, [...(this.#doubts.get(of) ?? []), notice]);
        }
        await after.unknown?.();
        return;
      }
      this.#settle(of);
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
    this.#settle(of);
  }

  #settle(of: string): void {
    for (const one of this.#doubts.get(of) ?? []) this.app.withdraw(one);
    this.#doubts.delete(of);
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
