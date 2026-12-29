import { useEffect, useState } from "preact/hooks";
import type { App } from "../../shell/app";
import { useApp } from "../../shell/context";
import type { Notice } from "../../shell/nextStep";

/**
 * 这一处摆出去的提示。提示上的按钮做的是这一处的事，编辑离开了这里就不能再做：
 * 提示跟着收走，晚到的回话看 `gone`，不再给按钮。
 */
export class Told {
  gone = false;
  /** 摆出去过的，还摆不摆着不管。 */
  readonly #all: Notice[] = [];

  constructor(private readonly app: App) {}

  /** 最近的一条。 */
  get notice(): Notice | undefined {
    return this.#all.at(-1);
  }

  set notice(one: Notice | undefined) {
    if (one) this.#all.push(one);
  }

  /** 还摆着的都收走。 */
  withdraw(): void {
    for (const one of this.#all.splice(0)) this.app.withdraw(one);
  }

  /** 编辑离开了这一处。 */
  leave(): void {
    this.gone = true;
    this.withdraw();
  }
}

export function useTold(): Told {
  const app = useApp();
  const [told] = useState(() => new Told(app));
  useEffect(() => () => told.leave(), []);
  return told;
}
