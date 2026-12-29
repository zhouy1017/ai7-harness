// 本页要服务做的几件事：开始、接着做、取消、设默认方案、改审阅标准。

import { useRef, useState } from "preact/hooks";
import type { WriteOp } from "../../generated/WriteOp";
import type { BookId } from "../../generated/BookId";
import type { App } from "../../shell/app";
import { useApp } from "../../shell/context";
import type { Notice } from "../../shell/nextStep";
import { toFailure } from "../../transport/host";
import { sorted } from "../knowledge/desk";
import { useSureWrite } from "../library/sureWrite";
import {
  howItWent,
  sameLibrary,
  stillUnknown,
  type Went,
  whyNot,
} from "../tasks/check";
import { jobOf, type Start, startsOf } from "../tasks/starts";
import { libraryOf } from "../tasks/swaps";

export interface Act {
  /**
   * `preparing` 是点了、还在等能交（手头的字在存）；`sending` 是交了还没有回话；
   * `unsure` 是说不准办成没有：提示里可以查结果。
   */
  state: "idle" | "preparing" | "sending" | "unsure";
  /** 了结过几件：办成了、被拒绝了、编辑说不查了都算。照着现算的东西，过了一件就要重算。 */
  settled: number;
  /** 刚才那一次被拒绝，是因为里面有从备份恢复的、编辑没有认过。又交了就清掉。 */
  unasked: boolean;
  /**
   * 从点下去起就占着，正忙着时不接新的：点两下只算一下，也不自己再点。办成了才叫 `done`。
   * 要先等一等才能交的，`op` 给一个函数；它答空的就不交。`says` 是换过书库以后才查到开始过的，照它说。
   */
  run(
    op: WriteOp | (() => Promise<WriteOp | undefined>),
    done?: (says?: string) => void,
  ): void;
  /** 还在等、没有交出去的那一次不做了。交出去了的不受影响。 */
  abandon(): void;
  /** 说不准的那一次，查一下办成没有。只看，不会再办一次。 */
  check(): void;
  /** 编辑说不查了。办成没有，看任务本身。 */
  drop(): void;
  /** 说不准的是开始审阅、补查的那一次：要花钱的，只有编辑认了才能不查。别的返回空。 */
  costs(): Start | undefined;
}

/** 写的是哪一样，见 `SureWriter` 的 `of`：同一样又写成了，早先那句“还不知道”就收走，别的不动。 */
function thingOf(book: BookId, op: WriteOp): string {
  switch (op.name) {
    case "tasks.start":
      return `start ${op.params.task}`;
    case "tasks.change":
      return `task ${op.params.task}`;
    default:
      return `${op.name} ${book}`;
  }
}

const NOT_STARTED = "查过了，审阅没有开始。要开始就再点一次。";

const DOUBT =
  "刚才那一步还不知道办成没有。点“查一下结果”，只去看，不会再办一次。";

const told = (done: boolean, not: string): Went =>
  done ? { done } : { done, says: not };

/** 没有等到回话的，读一下办成没有。只读，不再交一次。开始审阅、补查的见 `Start.look`。 */
async function look(
  app: App,
  book: BookId,
  op: WriteOp,
  library: number,
): Promise<Went> {
  switch (op.name) {
    case "tasks.change": {
      const { task, change } = op.params;
      return howItWent(app, change, { book, task, library });
    }
    case "brief.set_standard": {
      const { manuscript, standard } = op.params;
      const params = { manuscript };
      const read = await app.client.read({ name: "brief.read", params });
      sameLibrary(app, library);
      return told(
        sorted(read!.value.brief.standard) === sorted(standard),
        "查过了，审阅标准没有存下。要改就再存一次。",
      );
    }
    case "review.choose_scheme": {
      const { choice } = op.params;
      const params = { book };
      const read = await app.client.read({ name: "review.schemes", params });
      sameLibrary(app, library);
      return told(
        read!.value.current === choice.scheme,
        "查过了，默认方案没有换。要换就再点一次。",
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
  const [unasked, setUnasked] = useState(false);
  // 占没占着看这个，不看 `state`：连着点的第二下，来的时候页面还没有重画。
  const turn = useRef<{ sent: boolean; start?: Start } | undefined>(undefined);
  /** 交出去的那一次：怎么查，写的是哪一样。 */
  const asked = useRef<{ of: string; check: () => Promise<() => void> }>(
    undefined,
  );
  /** 页里点“查一下”没有查出来时说的那一条。 */
  const doubted = useRef<Notice>(undefined);
  const release = () => {
    app.withdraw(doubted.current);
    turn.current?.start?.over();
    if (turn.current?.sent) setSettled((now) => now + 1);
    turn.current = undefined;
    setState("idle");
  };
  const checkNow = (): void => {
    const mine = turn.current;
    if (mine?.start) return void mine.start.check();
    const { of, check } = asked.current!;
    // 查的这会儿说了不查，或者从别处已经查到了的，不算。
    const still = () => !!mine && turn.current === mine;
    void check().then(
      (then) => {
        if (!still()) return;
        sure.forget(of);
        then();
      },
      (caught) => {
        if (!still()) return;
        // 同一件事只留一句，换成带缘由的。
        sure.forget(of);
        app.withdraw(doubted.current);
        doubted.current = stillUnknown(app, DOUBT, whyNot(caught), checkNow);
      },
    );
  };
  return {
    state,
    settled,
    unasked,
    run(op, done) {
      if (turn.current) return;
      const mine: { sent: boolean; start?: Start } = { sent: false };
      turn.current = mine;
      const send = (made: WriteOp) => {
        if (made.name === "tasks.start") {
          const { manuscript, task, resend } = made.params;
          const starts = startsOf(app);
          const job = jobOf.review(manuscript);
          const before = starts.blocking(job, resend);
          if (before) {
            release();
            return before.remind();
          }
          const { request } = made.params;
          const gaps =
            request.kind === "review" && request.range.kind === "gaps";
          const what = gaps ? "补查缺口" : "审阅这本书";
          const title = app.session(book)?.book.value.info.title;
          mine.start = starts.begin(
            { job, what, book, title, attempts: resend },
            task,
          );
        }
        startsOf(app).changing(made);
        mine.sent = true;
        setState("sending");
        setUnasked(false);
        let answered = false;
        const of = thingOf(book, made);
        const library = libraryOf(app);
        const check = async () => {
          if (mine.start) return mine.start.look();
          const went = await look(app, book, made, library);
          return () => {
            release();
            if (went.done) done?.();
            if (went.says) app.tell(went.says);
          };
        };
        asked.current = { of, check };
        let why = "";
        void sure
          .write(made, {
            of,
            done: () => {
              answered = true;
              release();
              done?.();
            },
            failed: (caught) => {
              answered = true;
              release();
              const { code, reason } = toFailure(caught).error;
              setUnasked(
                code === "TASK_REFUSED" &&
                  reason.kind === "restored_unconfirmed",
              );
              app.fail(caught);
            },
            check: async () => {
              try {
                return await check();
              } catch (caught) {
                why = whyNot(caught);
                throw caught;
              }
            },
            get doubt() {
              return DOUBT + why;
            },
            unsure: "刚才那一步还不知道办成没有。看一看任务现在的样子再决定。",
          })
          .then(() => {
            if (answered) return;
            setState("unsure");
            // 这一页放掉了，那一次也还占着：从别处照样能查。
            mine.start?.unanswered({
              doubt: DOUBT,
              hush: () => sure.forget(of),
              known: (started, says) => {
                release();
                if (started) done?.(says);
                else app.tell(NOT_STARTED);
              },
              dropped: release,
            });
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
    check: checkNow,
    drop() {
      const start = turn.current?.start;
      if (start) return start.drop();
      if (asked.current) sure.forget(asked.current.of);
      release();
    },
    costs: () => turn.current?.start,
  };
}
