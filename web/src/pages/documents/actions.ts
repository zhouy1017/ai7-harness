// 会写下去的几件事：存为版本、恢复、让 AI 写和改、停下。
//
// 服务没有答复的，给“查一下结果”，用原来的写号查；不说成功，也不自己再做一遍。
// 没有做成的缘由都摆在页面最上面，哪一栏开着都看得见；和 AI 说的，右栏里也写一句。

import type { AttemptId } from "../../generated/AttemptId";
import type { BookId } from "../../generated/BookId";
import type { DocumentAt } from "../../generated/DocumentAt";
import type { DocumentDetail } from "../../generated/DocumentDetail";
import type { DocumentId } from "../../generated/DocumentId";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { Revision } from "../../generated/Revision";
import type { TaskId } from "../../generated/TaskId";
import type { TaskRequest } from "../../generated/TaskRequest";
import { useApp } from "../../shell/context";
import { errorNotice } from "../../shell/nextStep";
import { toFailure } from "../../transport/host";
import { randomId } from "../../transport/id";
import { useSureWrite } from "../library/sureWrite";
import { deskOf, type Wanted } from "./desk";
import { atOf } from "./model";
import { wantedWords } from "./wanted";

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

  /** 没有做的缘由。`rail` 是哪一篇的右栏里也要写。 */
  const refuse = (text: string, rail?: DocumentId): void => {
    if (rail) desk.say(rail, { from: "ai", text });
    const close = () => app.notice.set(undefined);
    app.notice.set({ text, buttons: [["知道了", close]] });
  };

  const failed = (caught: unknown, rail?: DocumentId): void => {
    app.fail(caught);
    if (!rail) return;
    const { error } = toFailure(caught);
    desk.say(rail, {
      from: "ai",
      text: errorNotice(error, {}).text,
      settings:
        error.code === "TASK_REFUSED" &&
        (error.reason.kind === "no_model" ||
          error.reason.kind === "tool_missing"),
    });
  };

  /** 手头的字存上，读服务里最新的一版。存不上就是没有。 */
  const latest = async (
    { manuscript, document }: Where,
    rail?: DocumentId,
  ): Promise<DocumentDetail | undefined> => {
    if (!(await desk.edits.settle(manuscript, document))) {
      refuse(NOT_SAVED, rail);
      return undefined;
    }
    const params = { manuscript, document, version: null };
    const read = await app.client.read({ name: "documents.one", params });
    return read!.value;
  };

  /** 占住这一篇做一件事。没有做成的，说清楚，返回假。 */
  const alone = async <Result>(
    document: DocumentId,
    rail: DocumentId | undefined,
    act: () => Promise<Result | false>,
  ): Promise<Result | false> => {
    if (!desk.take(document)) return false;
    try {
      return await act();
    } catch (caught) {
      failed(caught, rail);
      return false;
    } finally {
      desk.free(document);
    }
  };

  /**
   * 写一次，写成了返回真；服务说清了没有写的，照原样抛出来；没有回话的返回 `"unsure"`，
   * 以后查到写成了再叫 `later`，查到没有写成再叫 `lost`。
   */
  const written = async (
    op: Parameters<typeof write>[0],
    unsure: string,
    later: () => void = () => {},
    lost: (caught: unknown) => void = failed,
  ): Promise<true | "unsure"> => {
    let refusal: { caught: unknown } | undefined;
    let done = false;
    let left = false;
    await write(op, {
      done: () => {
        done = true;
        if (left) later();
      },
      failed: (caught) => {
        if (left) lost(caught);
        else refusal = { caught };
      },
      unsure,
    });
    left = true;
    if (refusal) throw refusal.caught;
    return done || "unsure";
  };

  const saveVersion = (where: Where, name: string): Promise<boolean> =>
    alone(where.document, undefined, async () => {
      const now = await latest(where);
      if (!now) return false;
      const { manuscript, document } = where;
      const params = { manuscript, document, base: atOf(now), name };
      const op = { name: "documents.save_version", params } as const;
      return (await written(op, UNSURE)) === true;
    });

  const restore = (where: Where, version: number): Promise<boolean> =>
    alone(where.document, undefined, async () => {
      const now = await latest(where);
      if (!now) return false;
      const { manuscript, document } = where;
      const params = { manuscript, document, base: atOf(now), version };
      const op = { name: "documents.restore", params } as const;
      return (await written(op, UNSURE)) === true;
    });

  /** 开始一个任务。开始了的，在 `rails` 各篇的右栏里留一张卡；说不准的，在头一篇里说。 */
  const start = async (
    manuscript: ManuscriptId,
    request: TaskRequest,
    said: string,
    rails: DocumentId[],
    resend: AttemptId[],
    lost: () => void,
  ): Promise<true | "unsure"> => {
    const task = randomId<TaskId>();
    const params = { task, manuscript, request, routes: [], resend };
    const tell = (text: string) => {
      for (const one of rails) desk.say(one, { from: "ai", text, task });
    };
    const done = await written(
      { name: "tasks.start", params },
      "有没有开始还说不准。到任务里看一看，没有的话再说一次；没有查清以前不要重复说。",
      () => tell(`查到开始了。${said}`),
      (caught) => {
        failed(caught, rails[0]);
        lost();
      },
    );
    if (done === true) tell(said);
    else if (rails[0]) {
      desk.say(rails[0], {
        from: "ai",
        text: "有没有开始还说不准。先点页面上面的“查一下结果”，没有查清以前不要再说一遍。",
      });
    }
    return done;
  };

  /**
   * 让 AI 接着改，只改编辑看见的那一版 `version`：已经不是它了就不动。
   * 有没存成版的手改，先存成一版（FR-DOC-068），再照那一版开始；写完另出一版，原来的都不动。
   * 返回开始了没有；说不准的返回 `"unsure"`，后来查到没有开始再叫 `lost`；
   * 以前发过、要编辑同意重发的返回 `"resend"`。
   */
  const revise = async (
    where: Where,
    title: string,
    version: number,
    how: Revision,
    what: string,
    resend: AttemptId[],
    lost: () => void,
  ): Promise<boolean | "unsure" | "resend"> => {
    const { manuscript, document } = where;
    let unconfirmed = false;
    const done = await alone<true | "unsure">(document, document, async () => {
      let now = await latest(where, document);
      if (!now) return false;
      if (now.summary.writing) {
        refuse(
          `“${title}”正在写。等它写完，或者先取消那个任务，再说怎么改。`,
          document,
        );
        return false;
      }
      const moved = (at: DocumentAt): false => {
        refuse(
          `“${title}”刚刚到了第 ${at.version} 版，不是你看着的第 ${version} 版了，AI 没有开始改。看看现在的样子，再发一次。`,
          document,
        );
        return false;
      };
      if (now.version.number !== version) return moved(atOf(now));
      let kept = "";
      if (now.edits > 0) {
        const params = { manuscript, document, base: atOf(now), name: null };
        const saved = await written(
          { name: "documents.save_version", params },
          UNSURE,
          () =>
            desk.say(document, {
              from: "ai",
              text: "手改存成一版了，AI 还没有开始改。要改就再说一次。",
            }),
        );
        if (saved !== true) return false;
        now = await latest(where, document);
        if (!now) return false;
        if (now.version.number !== version + 1) return moved(atOf(now));
        kept = `你的手改先存成了第 ${version + 1} 版。`;
      }
      const base = atOf(now);
      const request = { kind: "revise", document, base, how } as const;
      const said = `${kept}在“${title}”第 ${base.version} 版上${what}，写完另出一版，原来的各版不动。`;
      try {
        return await start(manuscript, request, said, [document], resend, lost);
      } catch (caught) {
        // 以前发出去过、结果不明的：由调用的地方问过编辑再带上。
        const { error } = toFailure(caught);
        unconfirmed =
          error.code === "TASK_REFUSED" &&
          error.reason.kind === "resend_unconfirmed";
        if (unconfirmed) return false;
        throw caught;
      }
    });
    return unconfirmed ? "resend" : done;
  };

  /**
   * 新写一篇，不动已有的。开始了返回它的号，没有开始的返回假；说不准的返回 `"unsure"`，
   * 后来查到没有开始再叫 `lost`。
   * `from` 是编辑在哪一篇旁边叫的：成没成、说不说得准，都在那里说；新的那一篇里也留一份。
   */
  const create = async (
    { manuscript }: Omit<Where, "document">,
    wanted: Wanted,
    asked: string | null,
    from: DocumentId | undefined,
    resend: AttemptId[],
    lost: () => void,
  ): Promise<DocumentId | "unsure" | false> => {
    const document = randomId<DocumentId>();
    if (asked) desk.say(document, { from: "me", text: asked });
    const said = `好，另写一篇${wantedWords(wanted)}，不动已有的。`;
    const done = await alone(document, from, () =>
      start(
        manuscript,
        { kind: "write", document, ...wanted, asked },
        said,
        from ? [from, document] : [document],
        resend,
        lost,
      ),
    );
    return done === true ? document : done;
  };

  const stop = (where: Where, task: TaskId): Promise<boolean> => {
    const { manuscript, document } = where;
    const params = { manuscript, task, change: { kind: "cancel" } } as const;
    const op = { name: "tasks.change", params } as const;
    return written(op, UNSURE).then(
      (done) => done === true,
      (caught) => {
        failed(caught, document);
        return false;
      },
    );
  };

  return { saveVersion, restore, revise, create, stop };
}
