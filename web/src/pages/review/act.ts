// 本页要服务做的几件事：开始、接着做、取消、设默认方案、改审阅标准。

import { useRef, useState } from "preact/hooks";
import type { WriteOp } from "../../generated/WriteOp";
import type { BookId } from "../../generated/BookId";
import type { App } from "../../shell/app";
import { useApp } from "../../shell/context";
import { sorted } from "../knowledge/desk";
import { useSureWrite } from "../library/sureWrite";
import { howItWent, taskNow } from "../tasks/check";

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
  /** 说不准的那一次，查一下办成没有。只看，不会再办一次。 */
  check(): void;
  /** 编辑说不查了。办成没有，看任务本身。 */
  drop(): void;
}

/** 没有等到回话的，读一下办成没有：办成了返回真，没有的返回怎么说。只读，不再交一次。 */
async function look(
  app: App,
  book: BookId,
  op: WriteOp,
): Promise<true | string> {
  switch (op.name) {
    case "tasks.start":
      return (
        !!(await taskNow(app, book, op.params.task)) ||
        "查过了，审阅没有开始。要开始就再点一次。"
      );
    case "tasks.change": {
      const { task, change } = op.params;
      return howItWent(change, await taskNow(app, book, task));
    }
    case "brief.set_standard": {
      const { manuscript, standard } = op.params;
      const params = { manuscript };
      const read = await app.client.read({ name: "brief.read", params });
      return (
        sorted(read!.value.brief.standard) === sorted(standard) ||
        "查过了，审阅标准没有存下。要改就再存一次。"
      );
    }
    case "review.choose_scheme": {
      const { choice } = op.params;
      const params = { book };
      const read = await app.client.read({ name: "review.schemes", params });
      return (
        read!.value.current === choice.scheme ||
        "查过了，默认方案没有换。要换就再点一次。"
      );
    }
    default:
      throw new Error(`审阅页不写 ${op.name}`);
  }
}

export function useAct(book: BookId): Act {
  const app = useApp();
  const sure = useSureWrite();
  const [state, setState] = useState<Act["state"]>("idle");
  const [settled, setSettled] = useState(0);
  // 占没占着看这个，不看 `state`：连着点的第二下，来的时候页面还没有重画。
  const turn = useRef<{ sent: boolean } | undefined>(undefined);
  const checking = useRef<() => Promise<() => void>>(undefined);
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
        const check = async () => {
          const found = await look(app, book, made);
          return () => {
            release();
            if (found === true) done?.();
            else app.tell(found);
          };
        };
        checking.current = check;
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
            check,
            doubt:
              "刚才那一步还不知道办成没有。点“查一下结果”，只去看，不会再办一次。",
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
    check() {
      const mine = turn.current;
      void checking.current?.().then(
        (then) => {
          // 查的这会儿说了不查，或者从上面的提示里已经查到了。
          if (!mine || turn.current !== mine) return;
          sure.forget();
          then();
        },
        (caught) => app.fail(caught),
      );
    },
    drop() {
      sure.forget();
      release();
    },
  };
}
