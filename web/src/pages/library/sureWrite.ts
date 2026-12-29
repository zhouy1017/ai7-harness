// 书目这几件写入：回话没收到时，“查一下结果”用同一个写入号、同样的内容再交一次。
// 存过的服务认得，只答原来那份回执；没存过的这次存上。

import type { WriteId } from "../../generated/WriteId";
import type { WriteOp } from "../../generated/WriteOp";
import { useApp } from "../../shell/context";
import type { Notice } from "../../shell/nextStep";
import { toFailure } from "../../transport/host";
import { randomId } from "../../transport/id";
import { useTold } from "./told";

/** 再交时得到这几种回答，说明这次没交成，头一次办成了没有还是不知道。 */
const UNSENT = ["SERVICE_INTERRUPTED", "TIMED_OUT"];

interface After {
  /** 每次交出去以前问一声，不让交就什么都不做。`again` 是在查头一次的结果。 */
  may?: (again: boolean) => boolean;
  done: () => unknown;
  /** 服务说清了没有写。 */
  failed: (caught: unknown) => unknown;
  /** 没等到回话、摆着“查一下结果”时怎么说。不给就说“还不知道刚才的修改存上了没有”，见 `App.fail`。 */
  doubt?: string;
  /** 编辑已经离开这里、给不出按钮时，说不准的事怎么说。 */
  unsure: string;
}

export function useSureWrite() {
  const app = useApp();
  const told = useTold();

  const write = async (op: WriteOp, after: After): Promise<void> => {
    const id = randomId<WriteId>();
    let unknown: unknown;
    /** 这一件自己摆的那一条。别的写入也没等到回话的，另有一条，不去动它。 */
    let mine: Notice | undefined;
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
        if (told.gone) app.failAs(unknown, after.unsure);
        else {
          mine = app.fail(unknown, { check_result: send }, after.doubt);
          told.notice = mine;
        }
        return;
      }
      app.withdraw(mine ?? told.notice);
      try {
        await after.done();
      } catch (caught) {
        app.fail(caught);
      }
    };
    await send();
  };

  return {
    write,
    /** 编辑说不要了：“查一下结果”再交一次是会写下去的，跟着收走。 */
    forget: () => told.withdraw(),
    get gone() {
      return told.gone;
    },
  };
}
