// 本页要服务做的几件事：开始、接着做、取消、设默认方案、改审阅标准。

import { useRef, useState } from "preact/hooks";
import type { WriteOp } from "../../generated/WriteOp";
import { useApp } from "../../shell/context";
import { useSureWrite } from "../library/sureWrite";

export interface Act {
  /**
   * `preparing` 是点了、还在等能交（手头的字在存）；`sending` 是交了还没有回话；
   * `unsure` 是说不准办成没有：提示里可以查结果。
   */
  state: "idle" | "preparing" | "sending" | "unsure";
  /** 了结过几件：办成了、被拒绝了、编辑说不查了都算。照着现算的东西，过了一件就要重算。 */
  settled: number;
  /**
   * 从点下去起就占着，正忙着时不接新的：点两下只算一下，也不自己再点。办成了才叫 `done`。
   * 要先等一等才能交的，`op` 给一个函数；它答空的就不交。
   */
  run(
    op: WriteOp | (() => Promise<WriteOp | undefined>),
    done?: () => void,
  ): void;
  /** 还在等、没有交出去的那一次不做了。交出去了的不受影响。 */
  abandon(): void;
  /** 编辑说不查了。办成没有，看任务本身。 */
  drop(): void;
}

export function useAct(): Act {
  const app = useApp();
  const sure = useSureWrite();
  const [state, setState] = useState<Act["state"]>("idle");
  const [settled, setSettled] = useState(0);
  // 占没占着看这个，不看 `state`：连着点的第二下，来的时候页面还没有重画。
  const turn = useRef<{ sent: boolean } | undefined>(undefined);
  const release = () => {
    if (turn.current?.sent) setSettled((now) => now + 1);
    turn.current = undefined;
    setState("idle");
  };
  return {
    state,
    settled,
    run(op, done) {
      if (turn.current) return;
      const mine: { sent: boolean } = { sent: false };
      turn.current = mine;
      const send = (made: WriteOp) => {
        mine.sent = true;
        setState("sending");
        let answered = false;
        void sure
          .write(made, {
            done: () => {
              answered = true;
              release();
              done?.();
            },
            failed: (caught) => {
              answered = true;
              release();
              app.fail(caught);
            },
            unsure: "刚才那一步还不知道办成没有。看一看任务现在的样子再决定。",
          })
          .then(() => {
            if (!answered) setState("unsure");
          });
      };
      if (typeof op !== "function") return send(op);
      setState("preparing");
      op().then(
        (made) => {
          if (turn.current !== mine) return;
          if (made) send(made);
          else release();
        },
        (caught) => {
          if (turn.current !== mine) return;
          release();
          app.fail(caught);
        },
      );
    },
    abandon() {
      if (turn.current && !turn.current.sent) release();
    },
    drop() {
      sure.forget();
      release();
    },
  };
}
