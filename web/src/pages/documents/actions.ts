// 会写下去的几件事：存为版本、恢复、让 AI 写和改、停下。
//
// 服务没有答复的，给“查一下结果”，只读不写：读到的是做成以后的样子就照做成了办，不是就说没有做，由编辑
// 自己再点（第 245 条）；不说成功，也不自己再做一遍。
// 没有做成的缘由都摆在页面最上面，哪一栏开着都看得见；和 AI 说的，右栏里也写一句。

import type { AttemptId } from "../../generated/AttemptId";
import type { BookId } from "../../generated/BookId";
import type { DocumentAt } from "../../generated/DocumentAt";
import type { DocumentDetail } from "../../generated/DocumentDetail";
import type { DocumentId } from "../../generated/DocumentId";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { Revision } from "../../generated/Revision";
import type { ScoreChange } from "../../generated/ScoreChange";
import type { ScoreSheet } from "../../generated/ScoreSheet";
import type { TaskId } from "../../generated/TaskId";
import type { TaskRequest } from "../../generated/TaskRequest";
import { useApp } from "../../shell/context";
import { errorText } from "../../shell/errorText";
import { errorNotice } from "../../shell/nextStep";
import { toFailure } from "../../transport/host";
import { randomId } from "../../transport/id";
import { epochOf } from "../knowledge/form";
import { useSureWrite } from "../library/sureWrite";
import { howItWent, metWith, sameLibrary, whyNot } from "../tasks/check";
import { askAgain } from "../tasks/now";
import { jobOf, movedSince, startsOf } from "../tasks/starts";
import { libraryOf } from "../tasks/swaps";
import { deskOf, type Wanted } from "./desk";
import type { Consent } from "./dialogs";
import { SWAPPED as RESTORED, wasKept } from "./kept";
import { atOf, contentOf } from "./model";
import { wantedWords } from "./wanted";
import { KINDS } from "./words";

const NOT_SAVED =
  "手头的字还没有存上，先没有做。等写着“手改已自动保存”再来一次。";
const UNSURE = "刚才那一步有没有做成还说不准。看看版本清单和这一篇的内容。";
const SWAPPED =
  "后台服务刚才重新接上过，先没有做。看一下现在的样子，再来一次。";

const START_DOUBT =
  "还不知道 AI 开始了没有。点“查一下结果”，只去看，不会再开始一次；没有查清以前不要重复说。";

/**
 * 没有等到回话的那一次，后来不占着了、也没有查到开始：填的、说的还给编辑。`dropped` 是没有查清、编辑说了
 * 不查，那一次可能已经开始；假的是查清了，没有开始。
 */
export type Lost = (dropped: boolean) => void;

/** 服务没有收，是因为里面有要编辑先认的：以前发过、结果不明的，或者从备份恢复的。 */
const refusedFor = (caught: unknown): Unasked | undefined => {
  const { code, reason } = toFailure(caught).error;
  if (code !== "TASK_REFUSED") return undefined;
  if (reason.kind === "restored_unconfirmed") return "restored";
  return reason.kind === "resend_unconfirmed" ? "resend" : undefined;
};
export type Unasked = "resend" | "restored";

/** 读到现在这一刻以后，换过服务进程。 */
class Swapped extends Error {}

export interface Where {
  book: BookId;
  manuscript: ManuscriptId;
  document: DocumentId;
}

export function useActions() {
  const app = useApp();
  const desk = deskOf(app);
  const sure = useSureWrite();

  /** 没有做的缘由。`rail` 是哪一篇的右栏里也要写。 */
  const refuse = (text: string, rail?: DocumentId): void => {
    if (rail) desk.say(rail, { from: "ai", text });
    app.tell(text);
  };

  /** `kept` 是手改已经先存成了哪一版：有它就不照平常说影响，那里会说修改还没有存。 */
  const failed = (caught: unknown, rail?: DocumentId, kept = ""): void => {
    if (caught instanceof Swapped) return refuse(SWAPPED, rail);
    const { error } = toFailure(caught);
    let { text } = errorNotice(error, {});
    if (kept) {
      const { what, action } = errorText(error);
      text = `${kept}AI 没有开始改：${what}${action}`;
      app.tell(text);
    } else app.fail(caught);
    if (!rail) return;
    desk.say(rail, {
      from: "ai",
      text,
      settings:
        error.code === "TASK_REFUSED" &&
        (error.reason.kind === "no_model" ||
          error.reason.kind === "tool_missing"),
    });
  };

  /** 同样的一件还占着：说清楚，不再交。 */
  const blocked = (
    job: string,
    resend: readonly AttemptId[],
    rail?: DocumentId,
  ): boolean => {
    const before = startsOf(app).blocking(job, resend);
    if (!before) return false;
    if (rail) desk.say(rail, { from: "ai", text: before.words });
    before.remind();
    return true;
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
    const epoch = epochOf(app);
    const read = await app.client.read({ name: "documents.one", params });
    if (epoch !== epochOf(app)) throw new Swapped();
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
   * 写一次，写成了返回真；服务说清了没有写的，照原样抛出来；没有回话的返回 `"unsure"`，以后查清了再叫
   * `later` 或者 `lost`。
   *
   * `of` 是写的哪一样，`check` 只读一下现在的样子：做成了返回真，没有做成返回怎么说；看不出来的抛错，
   * 缘由跟着“还不知道”一起摆出来，还能再查。交出去以后换过书库的，一律看不出来。返回函数的，自己认过
   * 换没换库，接着就照它办。
   */
  const written = async (
    op: Parameters<typeof sure.write>[0],
    {
      of,
      check,
      later = () => {},
      lost = (why) => refuse(why),
      doubt,
      unsure,
    }: {
      of: string;
      check: () => Promise<true | string | (() => void)>;
      later?: () => void;
      lost?: (why: string) => void;
      doubt: string;
      unsure: string;
    },
  ): Promise<true | "unsure"> => {
    let refusal: { caught: unknown } | undefined;
    let done = false;
    let why = "";
    const library = libraryOf(app);
    await sure.write(op, {
      of,
      done: () => {
        done = true;
      },
      failed: (caught) => {
        refusal = { caught };
      },
      check: async () => {
        try {
          const found = await check();
          if (typeof found === "function") return found;
          sameLibrary(app, library, RESTORED);
          return () => (found === true ? later() : lost(found));
        } catch (caught) {
          why = whyNot(caught);
          throw caught;
        }
      },
      // 每说一次取一次：查过没查出来的，把缘由带上。
      get doubt() {
        return doubt + why;
      },
      unsure,
    });
    if (refusal) throw refusal.caught;
    return done || "unsure";
  };

  /** 服务里现在的这一篇。 */
  const read = async ({ manuscript, document }: Where) => {
    const params = { manuscript, document, version: null };
    const found = await app.client.read({ name: "documents.one", params });
    return found!.value;
  };

  const saveVersion = (where: Where, name: string): Promise<boolean> =>
    alone(where.document, undefined, async () => {
      const now = await latest(where);
      if (!now) return false;
      const { manuscript, document } = where;
      const base = atOf(now);
      const params = { manuscript, document, base, name };
      const op = { name: "documents.save_version", params } as const;
      const later = () => desk.versionNamed(document, name);
      const done = await written(op, {
        of: `version ${document}`,
        check: async () => {
          const { version } = await read(where);
          if (version.number > base.version && version.name === name) {
            return true;
          }
          return version.number === base.version
            ? "没有存成版本，字都还在。要存就再点一次“存为版本”。"
            : `没有看到叫“${name}”的一版，现在最新的是第 ${version.number} 版。看看版本清单，要存就再点一次“存为版本”。`;
        },
        later,
        doubt: `还不知道存成了“${name}”这一版没有。点“查一下结果”，只去看，不会再存。`,
        unsure: UNSURE,
      });
      if (done === true) later();
      return done === true;
    });

  const restore = (
    where: Where,
    version: number,
    later: () => void,
  ): Promise<boolean> =>
    alone(where.document, undefined, async () => {
      const now = await latest(where);
      if (!now) return false;
      const { manuscript, document } = where;
      const base = atOf(now);
      const params = { manuscript, document, base, version };
      const op = { name: "documents.restore", params } as const;
      const done = await written(op, {
        of: `version ${document}`,
        check: async () => {
          const { version: last } = await read(where);
          return last.number > base.version && last.restored_from === version
            ? true
            : `没有恢复到第 ${version} 版，现在最新的是第 ${last.number} 版。要恢复就再点一次。`;
        },
        later,
        doubt: `还不知道恢复到第 ${version} 版了没有。点“查一下结果”，只去看，不会再恢复一次。`,
        unsure: UNSURE,
      });
      return done === true;
    });

  /**
   * 开始一个任务。开始了的，在 `rails` 各篇的右栏里留一张卡；说不准的，在头一篇里说，左栏里也一直写着
   * `asked` 是什么：上面的提示收走了，照样查得了。`again` 是查到没有开始时，接着怎么办。`job` 是哪一件
   * 事，`what` 是叫它做什么，都见 `tasks/starts.tsx`；占没占着由调用的地方先看过。`lost` 见 `Lost`。
   */
  const start = async (
    { book, manuscript }: Omit<Where, "document">,
    request: TaskRequest,
    {
      said,
      asked,
      again,
      job,
      what,
    }: {
      said: string;
      asked: string;
      again: string;
      job: string;
      what: string;
    },
    rails: DocumentId[],
    consent: Consent,
    lost: Lost,
  ): Promise<true | "unsure"> => {
    const task = randomId<TaskId>();
    const { seen: _seen, ...agreed } = consent;
    const params = { task, manuscript, request, routes: [], ...agreed };
    const tell = (text: string) => {
      for (const one of rails) desk.say(one, { from: "ai", text, task });
    };
    // 一次一个号：连着说了两遍的，后一遍开始了，前一遍有没有开始还得查。
    const of = `start ${task}`;
    const title = app.session(book)?.book.value.info.title;
    const mine = startsOf(app).begin(
      { job, what, book, title, attempts: consent.resend },
      task,
    );
    const none = `查过了，没有开始。${again}`;
    const over = () => {
      mine.over();
      desk.settled(book, mine);
    };
    const missed = (why: string, dropped: boolean) => {
      over();
      refuse(why, rails[0]);
      lost(dropped);
    };
    const done = await written(
      { name: "tasks.start", params },
      {
        of,
        check: () => mine.look(),
        doubt: START_DOUBT,
        unsure:
          "有没有开始还说不准。左边写着是哪一件，点“查一下”；没有查清以前不要重复说。",
      },
    ).catch((caught) => {
      // 服务说清了没有开始。
      over();
      throw caught;
    });
    if (done === true) {
      over();
      tell(said);
      return true;
    }
    mine.unanswered({
      doubt: START_DOUBT,
      hush: () => sure.forget(of),
      known: (started, says) => {
        if (!started) return missed(none, false);
        over();
        tell(says ?? `查到开始了。${said}`);
        if (says) app.tell(says);
      },
      dropped: () =>
        missed(`没有查清就不查了，那一次可能已经开始了。${again}`, true),
    });
    desk.waitFor(book, { start: mine, words: asked });
    if (rails[0]) {
      desk.say(rails[0], {
        from: "ai",
        text: "有没有开始还说不准。左边写着这一件，点那里的“查一下”，没有查清以前不要再说一遍。",
      });
    }
    return "unsure";
  };

  /**
   * 让 AI 接着改，只改编辑看见的那一份 `at`：别处出了新的一版、在同一版上又改过，都不动。编辑自己接着
   * 改、刚存上的，算他看见的。
   * `library` 是编辑看见它的时候是第几个书库：换过的，同一篇、同一个版号也可能是别的字。
   * 有没存成版的手改，先存成一版（FR-DOC-068），再照那一版开始；写完另出一版，原来的都不动。
   * `apart` 是有重名的那几篇怎么分得开，见 `callAll`。
   * 返回开始了没有；说不准的返回 `"unsure"`，后来不占着了、没有开始再叫 `lost`；
   * 要编辑先认的，返回要认的是什么 `ask`，和这时那一篇到了哪一版 `at`：手改可能刚存成一版，再问、再开始都照它。
   */
  const revise = async (
    where: Where,
    { title, apart }: { title: string; apart: string },
    at: DocumentAt,
    how: Revision,
    what: string,
    library: number,
    consent: Consent,
    lost: Lost,
  ): Promise<boolean | "unsure" | { ask: Unasked; at: DocumentAt }> => {
    const { manuscript, document } = where;
    const { resend } = consent;
    const job = jobOf.revise(document);
    if (blocked(job, resend, document)) return false;
    const starts = startsOf(app);
    // 编辑认过的只管一笔、只管他看着的那一份。没有要认的，别处交过不碍着。
    const agreed = resend.length > 0 || !!consent.saw_restored;
    const elsewhere = starts.watch(job, manuscript, resend);
    // 说一句话叫它改的，话放回框里；点按钮的，编辑没有说过话。
    const again =
      how.kind === "continue"
        ? "你说的还在，要改就再发一次。"
        : `要做就再点一次“${what}”。`;
    /** 手改先存成了一版的，后面不管为什么没有开始，都先说这一句：不能说成什么都没有改动。 */
    let kept = "";
    const sameBooks = (): boolean => {
      const moved = movedSince(app, library);
      if (!moved) return true;
      refuse(
        `${kept}${moved}，AI 没有开始改。看看“${title}”现在的样子。${again}`,
        document,
      );
      return false;
    };
    let unconfirmed: { ask: Unasked; at: DocumentAt } | undefined;
    const done = await alone<true | "unsure">(document, document, async () => {
      if (!sameBooks()) return false;
      let now = await latest(where, document);
      if (!now || !sameBooks()) return false;
      if (now.summary.writing) {
        refuse(
          `“${title}”正在写。等它写完，或者先取消那个任务，再说怎么改。`,
          document,
        );
        return false;
      }
      /** 读到的还是不是编辑看着的 `seen`。不是的说清楚，不往下做。 */
      const still = (now: DocumentDetail, seen: DocumentAt): boolean => {
        const { version, edits } = atOf(now);
        const mine = desk.edits.mine(manuscript, document, seen);
        if (version === mine.version && edits === mine.edits) return true;
        refuse(
          version === seen.version
            ? `${kept}“${title}”第 ${version} 版在别处又改过，和你看着的不一样了，AI 没有开始改。看看现在的样子。${again}`
            : `${kept}“${title}”刚刚到了第 ${version} 版，不是你看着的第 ${seen.version} 版了，AI 没有开始改。看看现在的样子。${again}`,
          document,
        );
        return false;
      };
      if (!still(now, at)) return false;
      if (now.edits > 0) {
        const from = atOf(now);
        const next = from.version + 1;
        const params = { manuscript, document, base: from, name: null };
        const handed = {
          manuscript,
          document,
          from,
          content: contentOf(now),
          library: libraryOf(app),
        };
        const saved = await written(
          { name: "documents.save_version", params },
          {
            of: `version ${document}`,
            check: async () => {
              const kept = await wasKept(app, handed);
              if (kept === true) return true;
              return kept
                ? `“${title}”现在有了新的第 ${next} 版，不是你手改的那份字。到版本里看一下，AI 还没有开始改。`
                : `手改没有先存成一版，AI 也没有开始改。字都还在。${again}`;
            },
            later: () =>
              desk.say(document, {
                from: "ai",
                text: `手改存成一版了，AI 还没有开始改。${again}`,
              }),
            lost: (why) => refuse(why, document),
            doubt:
              "还不知道手改先存成一版了没有，AI 还没有开始改。点“查一下结果”，只去看，不会再存。",
            unsure: UNSURE,
          },
        );
        if (saved !== true) return false;
        kept = `你的手改先存成了第 ${next} 版。`;
        if (!sameBooks()) return false;
        try {
          now = await latest(where, document);
        } catch (caught) {
          if (!sameBooks()) return false;
          const why =
            caught instanceof Swapped
              ? "。后台服务刚才重新接上过。"
              : metWith(caught);
          refuse(
            `${kept}没有读到“${title}”现在的样子${why}AI 没有开始改。${again}`,
            document,
          );
          return false;
        }
        if (!now || !sameBooks()) return false;
        if (!still(now, { version: next, edits: 0 })) return false;
      }
      const base = atOf(now);
      const request = { kind: "revise", document, base, how } as const;
      // 框已经收了，等着读、等着存的时候变没变没有人看着：在框里看过的，交以前再问一次。
      const { seen } = consent;
      const params = { manuscript, request };
      const moved = seen && (await askAgain(app, params, { seen, agreed }));
      if (!sameBooks()) return false;
      // 这中间同样的几次外发也可能在别处交过：框里那时的同意就不算了，不管有没有查清。
      if (blocked(job, resend, document)) return false;
      const went = elsewhere();
      if (went === "dropped" || (went && agreed)) {
        const which =
          resend.length > 0 ? "要重发的那几次" : "可能重新发送的那些";
        refuse(
          went === "continued"
            ? `${kept}这部稿件停下的任务在别处接着做了，“${title}”${which}可能已经发出去了，AI 没有开始改。${again}`
            : `${kept}“${title}”${which}，刚才在别处交过${went === "dropped" ? "、又没有查清" : ""}，可能已经发出去了，AI 没有开始改。${again}`,
          document,
        );
        return false;
      }
      if (moved) {
        const why =
          typeof moved === "object"
            ? `没有读到“${title}”这次用哪个模型${moved.unread}`
            : moved === "changed"
              ? `“${title}”要做的变了，和你认过的不一样了，`
              : `改“${title}”用的模型变了，和你看过的不一样了，`;
        refuse(`${kept}${why}AI 没有开始改。${again}`, document);
        return false;
      }
      const said = `${kept}在“${title}”第 ${base.version} 版上${what}，写完另出一版，原来的各版不动。`;
      try {
        const asked = `改“${title}”第 ${base.version} 版：${what}`;
        return await start(
          where,
          request,
          {
            said,
            asked,
            again,
            job,
            what: `改“${title}”${apart && `（${apart}）`}`,
          },
          [document],
          consent,
          lost,
        );
      } catch (caught) {
        // 要编辑先认的：由调用的地方问过再带上。
        const ask = refusedFor(caught);
        if (!ask) {
          failed(caught, document, kept);
          return false;
        }
        unconfirmed = { ask, at: base };
        return false;
      }
    });
    return unconfirmed ?? done;
  };

  /**
   * 新写一篇，不动已有的。开始了返回它的号，没有开始的返回假；说不准的返回 `"unsure"`，
   * 后来不占着了、没有开始再叫 `lost`。里面有从备份恢复的、编辑没有认过，服务没有收的，返回 `"unasked"`。
   * `from` 是编辑在哪一篇旁边叫的：成没成、说不说得准，都在那里说；新的那一篇里也留一份。
   */
  const create = async (
    where: Omit<Where, "document">,
    wanted: Wanted,
    asked: string | null,
    from: DocumentId | undefined,
    consent: Consent,
    lost: Lost,
  ): Promise<DocumentId | "unsure" | "unasked" | false> => {
    const job = jobOf.write(where.book, wanted.what);
    if (blocked(job, consent.resend, from)) return false;
    // 框里点的，框自己核过了；右栏里说的，正在换的时候也不能开始。
    const moved = movedSince(app, libraryOf(app));
    if (moved) {
      refuse(`${moved}，AI 没有开始写。你说的还在，要写就再来一次。`, from);
      return false;
    }
    const document = randomId<DocumentId>();
    if (asked) desk.say(document, { from: "me", text: asked });
    let unasked = false;
    const said = `好，另写一篇${wantedWords(wanted)}，不动已有的。`;
    const done = await alone(document, from, () =>
      start(
        where,
        { kind: "write", document, ...wanted, asked },
        {
          said,
          asked: `另写一篇${wantedWords(wanted)}${asked ? `，要求：${asked}` : ""}`,
          again: `你${asked ? "说" : "选"}的还在，要做就再来一次。`,
          job,
          what: `写${KINDS[wanted.what]}`,
        },
        from ? [from, document] : [document],
        consent,
        lost,
      ).catch((caught) => {
        unasked = refusedFor(caught) === "restored";
        throw caught;
      }),
    );
    if (unasked) return "unasked";
    return done === true ? document : done;
  };

  /**
   * 编辑改评分里的一样。`at` 是他看着的那一份：别处已经换了，服务不收，由他看过再定。总分、结论许不许这样选，
   * 都由服务算。`what` 是怎么跟编辑说这一样，前面接“没有把”。`later` 是查到已经改了。
   */
  const score = (
    where: Where,
    at: DocumentAt,
    change: ScoreChange,
    what: string,
    later: () => void,
  ): Promise<boolean> =>
    alone(where.document, undefined, async () => {
      const { manuscript, document } = where;
      if (!(await desk.edits.settle(manuscript, document))) {
        refuse(NOT_SAVED);
        return false;
      }
      const base = desk.edits.mine(manuscript, document, at);
      const typed =
        change.kind === "score" && change.score !== null ? "填的还留着，" : "";
      const params = { manuscript, document, base, changes: [change] };
      const done = await written(
        { name: "documents.score", params },
        {
          of: `score ${document} ${partOf(change)}`,
          check: async () => {
            const { version, score } = await read(where);
            // 别处换了一版，那一版的分是不是这一次改的，看不出来。
            if (version.number !== base.version) {
              return `报告现在是第 ${version.number} 版，不是你改分时的第 ${base.version} 版了，查不准那时有没有把${what}。${typed}看看现在的分再定。`;
            }
            return (
              has(score, change) || `查过了，没有把${what}。要改就再点一次。`
            );
          },
          later,
          doubt: `还不知道有没有把${what}。点“查一下结果”，只去看，不会再改。`,
          unsure: UNSURE,
        },
      );
      if (done === true) later();
      return done === true;
    });

  const stop = (where: Where, task: TaskId): Promise<boolean> => {
    const { book, manuscript, document } = where;
    const change = { kind: "cancel" } as const;
    const params = { manuscript, task, change };
    const op = { name: "tasks.change", params } as const;
    const handed = { book, task, library: libraryOf(app) };
    return written(op, {
      of: `stop ${task}`,
      check: async () => {
        const { done, says } = await howItWent(app, change, handed);
        return done || says!;
      },
      doubt: "还不知道取消了没有。点“查一下结果”，只去看，不会再取消一次。",
      unsure: UNSURE,
    }).then(
      (done) => done === true,
      (caught) => {
        failed(caught, document);
        return false;
      },
    );
  };

  return { saveVersion, restore, revise, create, score, stop };
}

/** 改的是评分里的哪一样。同一样后来又改过的，早先没有回话的那次就不用再查。 */
function partOf(change: ScoreChange): string {
  switch (change.kind) {
    case "score":
      return `item ${change.item}`;
    case "evidence":
      return `evidence ${change.item} ${change.number}`;
    case "risk":
      return `risk ${change.risk}`;
    case "conclude":
      return "conclusion";
  }
}

/** 读到的评分里，这一样是不是已经改成了。 */
function has(sheet: ScoreSheet | null, change: ScoreChange): boolean {
  if (!sheet) return false;
  const itemOf = (key: string) => sheet.items.find((one) => one.key === key);
  switch (change.kind) {
    case "score": {
      const item = itemOf(change.item);
      return !!item && item.edited === change.score;
    }
    case "evidence":
      return !!itemOf(change.item)?.evidence.some(
        ({ number, overruled }) =>
          number === change.number && overruled === change.overruled,
      );
    case "risk":
      return sheet.risks.some(
        ({ key, reviewed }) =>
          key === change.risk && reviewed === change.reviewed,
      );
    case "conclude":
      return (
        sheet.conclusion === change.conclusion &&
        sheet.concluded_by === "editor"
      );
  }
}
