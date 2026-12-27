// 会写下去的几件事：存为版本、恢复、让 AI 写和改、停下。
//
// 服务没有答复的，给“查一下结果”，用原来的写号查；不说成功，也不自己再做一遍。

import type { BookId } from "../../generated/BookId";
import type { DocumentAt } from "../../generated/DocumentAt";
import type { DocumentDetail } from "../../generated/DocumentDetail";
import type { DocumentId } from "../../generated/DocumentId";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { TaskId } from "../../generated/TaskId";
import type { TaskRequest } from "../../generated/TaskRequest";
import type { TierRoute } from "../../generated/TierRoute";
import type { AttemptId } from "../../generated/AttemptId";
import { useApp } from "../../shell/context";
import { errorNotice } from "../../shell/nextStep";
import { toFailure } from "../../transport/host";
import { randomId } from "../../transport/id";
import { useSureWrite } from "../library/sureWrite";
import { deskOf, type Message } from "./desk";
import { atOf } from "./model";

const NOT_SAVED =
  "手头的字还没有存上，先没有做。等写着“手改已自动保存”再来一次。";
const UNSURE = "刚才那一步有没有做成还说不准。看看版本清单和这一篇的内容。";

export interface Where {
  book: BookId;
  manuscript: ManuscriptId;
  document: DocumentId;
}

export function useActions() {
  const app = useApp();
  const desk = deskOf(app);
  const { write } = useSureWrite();

  const refused = (caught: unknown): string =>
    errorNotice(toFailure(caught).error, {}).text;

  /** 手头的字存上，读服务里最新的一版。存不上、读不到就是没有。 */
  const latest = async ({
    manuscript,
    document,
  }: Where): Promise<DocumentDetail | undefined> => {
    if (!(await desk.edits.settle(manuscript, document))) {
      desk.say(document, { from: "ai", text: NOT_SAVED });
      return undefined;
    }
    const params = { manuscript, document, version: null };
    const read = await app.client.read({ name: "documents.one", params });
    return read!.value;
  };

  /** 占住这一篇做一件事；说清了没有做的，写在右栏里。 */
  const alone = async <Result>(
    where: Where,
    act: () => Promise<Result | false>,
  ): Promise<Result | false> => {
    if (!desk.take(where.document)) return false;
    try {
      return await act();
    } catch (caught) {
      desk.say(where.document, { from: "ai", text: refused(caught) });
      app.fail(caught);
      return false;
    } finally {
      desk.free(where.document);
    }
  };

  /** 写一次，写成了返回真。没回话的，以后查到写成了再叫 `later`。 */
  const written = async (
    where: Where,
    op: Parameters<typeof write>[0],
    later: () => void = () => {},
  ): Promise<boolean> => {
    let done = false;
    let left = false;
    await write(op, {
      done: () => {
        done = true;
        if (left) later();
      },
      failed: (caught) => {
        desk.say(where.document, { from: "ai", text: refused(caught) });
        app.fail(caught);
      },
      unsure: UNSURE,
    });
    left = true;
    return done;
  };

  const saveVersion = (where: Where, name: string): Promise<boolean> =>
    alone(where, async () => {
      const now = await latest(where);
      if (!now) return false;
      const { manuscript, document } = where;
      const params = { manuscript, document, base: atOf(now), name };
      return written(where, { name: "documents.save_version", params });
    });

  const restore = (where: Where, version: number): Promise<boolean> =>
    alone(where, async () => {
      const now = await latest(where);
      if (!now) return false;
      const { manuscript, document } = where;
      const params = { manuscript, document, base: atOf(now), version };
      return written(where, { name: "documents.restore", params });
    });

  const start = async (
    where: Where,
    request: TaskRequest,
    said: Message,
    extra: { routes?: TierRoute[]; resend?: AttemptId[] } = {},
  ): Promise<boolean | "unsure"> => {
    const task = randomId<TaskId>();
    const { manuscript, document } = where;
    const started = (): void =>
      desk.say(document, { from: "ai", text: said.text, task });
    let failed: unknown;
    let done = false;
    let left = false;
    await write(
      {
        name: "tasks.start",
        params: {
          task,
          manuscript,
          request,
          routes: extra.routes ?? [],
          resend: extra.resend ?? [],
        },
      },
      {
        done: () => {
          done = true;
          started();
          if (left) desk.say(document, { from: "ai", text: "查到开始了。" });
        },
        failed: (caught) => {
          failed = caught;
        },
        unsure:
          "有没有开始还说不准。到任务里看一看，没有的话再说一次；没有查清以前不要重复说。",
      },
    );
    left = true;
    if (failed) {
      const { error } = toFailure(failed);
      desk.say(document, {
        from: "ai",
        text: refused(failed),
        settings:
          error.code === "TASK_REFUSED" &&
          (error.reason.kind === "no_model" ||
            error.reason.kind === "tool_missing"),
      });
      // 以前发出去过、结果不明的：由调用的地方问过编辑再带上。
      throw failed;
    }
    if (done) return true;
    desk.say(document, { from: "ai", text: "有没有开始还说不准。" });
    return "unsure";
  };

  /**
   * 让 AI 接着改。有没存成版的手改，先存成一版（FR-DOC-068），再照那一版开始。
   * 返回开始了没有；说不准的返回 `"unsure"`；以前发过、要编辑同意重发的返回 `"resend"`。
   */
  const revise = async (
    where: Where,
    request: (base: DocumentAt) => TaskRequest,
    said: string,
    extra: { resend?: AttemptId[] } = {},
  ): Promise<boolean | "unsure" | "resend"> => {
    let resend = false;
    const done = await alone<boolean | "unsure">(where, async () => {
      let now = await latest(where);
      if (!now) return false;
      if (now.summary.writing) {
        desk.say(where.document, {
          from: "ai",
          text: "这一篇正在写。等它写完，或者先取消那个任务，再说怎么改。",
        });
        return false;
      }
      const { manuscript, document } = where;
      if (now.edits > 0) {
        const params = { manuscript, document, base: atOf(now), name: null };
        const kept = await written(
          where,
          { name: "documents.save_version", params },
          () =>
            desk.say(document, {
              from: "ai",
              text: "手改存成一版了，AI 还没有开始改。要改就再说一次。",
            }),
        );
        if (!kept) return false;
        now = await latest(where);
        if (!now) return false;
      }
      try {
        return await start(
          where,
          request(atOf(now)),
          { from: "ai", text: said },
          extra,
        );
      } catch (caught) {
        const { error } = toFailure(caught);
        resend =
          error.code === "TASK_REFUSED" &&
          error.reason.kind === "resend_unconfirmed";
        return false;
      }
    });
    return resend ? "resend" : done;
  };

  /** 新写一篇，返回它的号。“再写一篇”也走这里，不动已有的。 */
  const create = async (
    where: Omit<Where, "document">,
    request: (document: DocumentId) => TaskRequest,
    said: string,
    from: DocumentId | undefined,
    extra: { resend?: AttemptId[] } = {},
  ): Promise<DocumentId | undefined> => {
    const document = randomId<DocumentId>();
    const at = { ...where, document };
    const done = await alone<boolean | "unsure">(at, async () => {
      try {
        return await start(
          at,
          request(document),
          { from: "ai", text: said },
          extra,
        );
      } catch (caught) {
        if (from) desk.say(from, { from: "ai", text: refused(caught) });
        else app.fail(caught);
        return false;
      }
    });
    return done === true ? document : undefined;
  };

  const stop = (where: Where, task: TaskId): Promise<boolean> =>
    written(where, {
      name: "tasks.change",
      params: {
        manuscript: where.manuscript,
        task,
        change: { kind: "cancel" },
      },
    });

  return { saveVersion, restore, revise, create, stop };
}

export type Actions = ReturnType<typeof useActions>;
