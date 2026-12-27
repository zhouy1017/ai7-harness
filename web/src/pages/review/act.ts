// 本页要服务做的几件事：开始、接着做、取消、设默认方案、改审阅标准。

import { useState } from "preact/hooks";
import type { WriteOp } from "../../generated/WriteOp";
import { useApp } from "../../shell/context";
import { useSureWrite } from "../library/sureWrite";

export interface Act {
  /** 交了还没有回话。`unsure` 是说不准办成没有：提示里可以查结果。 */
  state: "idle" | "sending" | "unsure";
  /** 正忙着时不接新的：点两下只算一下，也不自己再点。办成了才叫 `done`。 */
  run(op: WriteOp, done?: () => void): void;
  /** 编辑说不查了。办成没有，看任务本身。 */
  drop(): void;
}

export function useAct(): Act {
  const app = useApp();
  const sure = useSureWrite();
  const [state, setState] = useState<Act["state"]>("idle");
  return {
    state,
    run(op, done) {
      if (state !== "idle") return;
      setState("sending");
      let answered = false;
      void sure
        .write(op, {
          done: () => {
            answered = true;
            setState("idle");
            done?.();
          },
          failed: (caught) => {
            answered = true;
            setState("idle");
            app.fail(caught);
          },
          unsure: "刚才那一步还不知道办成没有。看一看任务现在的样子再决定。",
        })
        .then(() => {
          if (!answered) setState("unsure");
        });
    },
    drop() {
      sure.forget();
      setState("idle");
    },
  };
}
