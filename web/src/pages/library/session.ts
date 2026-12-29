// 从备份恢复和合并现在做到哪一步，放在页面之外，照 `features/data/session.ts` 的办法挂在 App 上。
//
// 切页回来，状态还在这里；页面刷新以后从本地记下的一步接着来，回话没有人收了的，从服务的长操作里接。

import type { BackupPreview } from "../../generated/BackupPreview";
import type { BackupScope } from "../../generated/BackupScope";
import type { BookId } from "../../generated/BookId";
import type { Cursor } from "../../generated/Cursor";
import type { DataState } from "../../generated/DataState";
import type { MergePreview } from "../../generated/MergePreview";
import type { MergeReport } from "../../generated/MergeReport";
import type { MergeSide } from "../../generated/MergeSide";
import type { OperationKind } from "../../generated/OperationKind";
import type { PackageId } from "../../generated/PackageId";
import type { RestoredBackup } from "../../generated/RestoredBackup";
import type { ServiceEpoch } from "../../generated/ServiceEpoch";
import type { ServiceError } from "../../generated/ServiceError";
import type { App } from "../../shell/app";
import type { Button, Notice } from "../../shell/nextStep";
import type { Shown } from "../../shell/operations";
import { Store } from "../../shell/store";
import { ServiceFailure } from "../../transport/frame";
import { toFailure } from "../../transport/host";
import { randomId } from "../../transport/id";
import { type Session, tellOfCards, undone } from "../manuscript/session";

type Work = Extract<
  OperationKind["name"],
  "backup.open" | "backup.restore" | "merge.open" | "merge.apply"
>;

type Settled =
  | { at: "choose" }
  | { at: "preview" }
  /** 恢复以前再问一遍。 */
  | { at: "confirm"; scope: BackupScope; title?: string }
  | { at: "merge"; merge: MergePreview }
  /** `only` 是换下来的只有这一本书，不是整个书库。没有 `result` 的：知道做成了，细处没收到。 */
  | {
      at: "restored";
      result?: RestoredBackup;
      only: boolean;
      /** 换库时接着的那个服务进程。换了一个，就是重启完了。 */
      from?: ServiceEpoch;
    }
  | { at: "merged"; report?: MergeReport; from?: ServiceEpoch }
  /** 和服务的连接断过，恢复、合并到哪里不知道。 */
  | { at: "lost"; work: "backup.restore" | "merge.apply" };

interface Busy {
  at: "busy";
  /** `collect` 是合并以前查会动到哪些书，什么都还没有写。 */
  work: Work | "collect";
  /** 没做成回到哪一步。 */
  back: Settled;
  only?: boolean;
  /** 做完要放掉页面的书。 */
  books?: BookId[];
  /** 正在打开的备份包在哪里。 */
  path?: string;
}

export type Step = Settled | Busy;

export interface Picks {
  choices: Record<string, MergeSide>;
  /** 没有逐条选的用哪边。 */
  others: MergeSide | null;
}

export const NO_PICKS: Picks = { choices: {}, others: null };

export interface PackageState {
  step: Step;
  opened?: { path: string; preview: BackupPreview } | undefined;
  /** 合并时选过的。放在这里，没合成回来还在。 */
  picks: Picks;
}

const KEPT = "ai7.package";

export class PackageSession {
  readonly state: Store<PackageState>;
  /** 这个页面自己发出去、还在等回话。 */
  #asking = false;
  /** 刚打开或者刚接上一个服务进程，它还没说过总库好不好。 */
  #unjudged = true;

  constructor(private readonly app: App) {
    const kept = sessionStorage.getItem(KEPT);
    this.state = new Store<PackageState>(
      kept
        ? (JSON.parse(kept) as PackageState)
        : { step: { at: "choose" }, picks: NO_PICKS },
    );
    app.operations.all.subscribe((all) => this.#follow(all, false));
    app.operations.system.subscribe((system) => this.#judge(system?.data));
    this.#judge(app.operations.system.value?.data);
    this.#follow(app.operations.all.value, false);
    this.#lookAgain();
    let ready = app.link.value.state === "ready";
    app.link.subscribe(({ state }) => {
      const again = state === "ready" && !ready;
      ready = state === "ready";
      // 换了一个服务进程，打开着的备份包就没了。
      const { at } = this.state.value.step;
      if (again && (at === "preview" || at === "confirm" || at === "merge")) {
        this.#set({ step: { at: "choose" }, opened: undefined });
      }
      if (!again) return;
      this.#unjudged = true;
      this.#lookAgain();
    });
  }

  /**
   * 换了服务进程以后总库还是坏的：上一回的“好了”不作数了，从头再来。
   * 服务起来时先答“正在打开”，过一会儿才说得准，所以跟着每次读来的状态看，等到说准了为止。
   * 没换过服务进程的不看：坏库里刚恢复完、还没重启，读到的仍是坏的。
   */
  #judge(data: DataState | undefined): void {
    if (!this.#unjudged || !data || data === "preparing") return;
    this.#unjudged = false;
    const { at } = this.state.value.step;
    const done = at === "restored" || at === "merged";
    if (done && data === "restore_only") {
      this.#set({ step: { at: "choose" }, opened: undefined });
    }
  }

  /**
   * 页面刚打开，或者刚接上一个服务进程：问过它数据怎么样、有哪些事，再定手里这一步还算不算数。
   * 手里没有事的不用问，外框自己会读一遍状态。
   */
  #lookAgain(): void {
    if (this.state.value.step.at === "choose") return;
    const { operations, link } = this.app;
    void operations.sync().then(() => {
      // 问的途中又断了的，下次接上再问。
      if (link.value.state !== "ready") return;
      // 正在做的那件事服务里没有，这个页面也没在等回话，才算不知道。
      this.#follow(operations.all.value, true);
    });
  }

  to(step: Settled): void {
    this.#set({ step });
  }

  pick(change: (picks: Picks) => Picks): void {
    this.#set({ picks: change(this.state.value.picks) });
  }

  /** 离开这一块：打开着的包关掉，回到开头。 */
  leave(): void {
    this.#close();
    this.#set({ step: { at: "choose" }, opened: undefined, picks: NO_PICKS });
  }

  choose = async (): Promise<void> => {
    try {
      const picked = await this.app.host.pickFile("package");
      if (!picked) return;
      this.#close();
      const { path } = picked;
      this.#set({
        step: {
          at: "busy",
          work: "backup.open",
          back: { at: "choose" },
          path,
        },
        opened: undefined,
      });
      const params = { package: randomId<PackageId>(), file: picked.token };
      this.#asking = true;
      const preview = await this.app.client.act({
        name: "backup.open",
        params,
      });
      this.app.readAgain();
      this.#set({ step: { at: "preview" }, opened: { path, preview } });
    } catch (caught) {
      this.#set({ step: { at: "choose" } });
      this.app.failReading(
        caught,
        "这次没有读完，现在的书稿没有变。再选一次备份包。",
        {
          choose_another_package: this.choose,
          choose_another_file: this.choose,
        },
      );
    } finally {
      this.#asking = false;
    }
  };

  restore = async (scope: BackupScope): Promise<void> => {
    const { preview } = this.state.value.opened!;
    const books =
      scope.kind === "book"
        ? [scope.book]
        : // 整个书库换掉，手里开着的书都算。总库坏了时 `only_here` 列不全，
          // 备份以后才导入的书，预览里哪边都没有。
          [
            ...new Set([
              ...this.app.openBooks,
              ...preview.books.map(({ book }) => book.id),
              ...preview.only_here.map(({ id }) => id),
            ]),
          ];
    if (!this.#letGo(books, () => void this.restore(scope))) return;
    // 现在的书库里没有的书，要整个书库一起换，换下来的就是整个书库。
    const only =
      scope.kind === "book" &&
      preview.books.some(
        ({ book, here }) => book.id === scope.book && here !== "absent",
      );
    const back: Settled = { at: "preview" };
    this.#set({
      step: { at: "busy", work: "backup.restore", back, only, books },
    });
    try {
      const params = { package: preview.package, scope };
      this.#asking = true;
      const result = await this.app.client.act({
        name: "backup.restore",
        params,
      });
      this.#done(books, result.restarting);
      const from = this.#epoch;
      this.#set({ step: { at: "restored", result, only, ...from } });
    } catch (caught) {
      const one = preview.books.find(
        ({ book, here }) =>
          scope.kind === "book" &&
          book.id === scope.book &&
          here === "unreadable",
      );
      // 列着的、读不出来的书换得成。换不成又说读不出来的，是没有列着的那一种。
      const unlisted =
        one &&
        caught instanceof ServiceFailure &&
        caught.error.code === "STORAGE_FAILED" &&
        caught.error.reason.kind === "unreadable";
      this.#failed("backup.restore", back, toFailure(caught).error, () => {
        if (unlisted) {
          this.app.notice.set({
            text: `《${one.book.title}》没有恢复，什么都没有动。它的文件还在，书库里却没有列着，里面可能有备份以后写的字，所以没有换掉它。先把那个文件挪到别处收好，再来恢复这一本。`,
            buttons: [["知道了", () => this.app.notice.set(undefined)]],
          });
          return;
        }
        this.app.fail(caught, { choose_another_package: this.choose });
      });
    } finally {
      this.#asking = false;
    }
  };

  compare = async (): Promise<void> => {
    const back: Settled = { at: "preview" };
    this.#set({ step: { at: "busy", work: "merge.open", back } });
    try {
      const params = { package: this.state.value.opened!.preview.package };
      this.#asking = true;
      const merge = await this.app.client.act({ name: "merge.open", params });
      this.app.readAgain();
      this.#set({ step: { at: "merge", merge }, picks: NO_PICKS });
    } catch (caught) {
      this.#set({ step: back });
      this.app.failReading(
        caught,
        "这次没有比完，现在的书稿没有变。重新选一次备份包，再比一次。",
        { retry: this.compare },
      );
    } finally {
      this.#asking = false;
    }
  };

  apply = async (merge: MergePreview): Promise<void> => {
    const { choices, others } = this.state.value.picks;
    const back: Settled = { at: "merge", merge };
    this.#set({ step: { at: "busy", work: "collect", back } });
    this.#asking = true;
    try {
      // 合并会动到的书，打开着的页面要放掉。
      const books: BookId[] = [];
      let after: Cursor | null = null;
      do {
        const params: { package: PackageId; after: Cursor | null } = {
          package: merge.package,
          after,
        };
        const read = await this.app.client.read({
          name: "merge.books",
          params,
        });
        for (const one of read!.value.items) {
          if (["updated", "removed", "conflicts"].includes(one.result.result)) {
            books.push(one.book.id);
          }
        }
        after = read!.value.next;
      } while (after);
      if (!this.#letGo(books, () => void this.apply(merge))) {
        this.#set({ step: back });
        return;
      }
      this.#set({ step: { at: "busy", work: "merge.apply", back, books } });
      const params = {
        package: merge.package,
        choices: Object.entries(choices).map(([record, take]) => ({
          record,
          take,
        })),
        others,
      };
      const report = await this.app.client.act({ name: "merge.apply", params });
      this.#done(books, report.restarting);
      this.#set({ step: { at: "merged", report, ...this.#epoch } });
    } catch (caught) {
      // 书库在比较以后又改过：重新比一遍。
      this.#failed("merge.apply", back, toFailure(caught).error, () =>
        this.app.fail(caught, { refresh_compare: this.compare }),
      );
    } finally {
      this.#asking = false;
    }
  };

  get #epoch(): { from?: ServiceEpoch } {
    const { value } = this.app.link;
    return value.state === "ready" ? { from: value.epoch } : {};
  }

  /** 换过库了：手里读过的重新核对，打开着的页放掉。做的途中又写了字的不放，留着和换上来的核对。 */
  #done(books: BookId[], restarting: boolean): void {
    this.app.swapped(restarting);
    for (const id of books) {
      if (!this.app.release(id)) this.app.session(id)!.swapped();
    }
    this.app.cache.missed();
  }

  /** 没做成。库可能已经关掉，服务马上重启，话要留得住。 */
  #failed(
    work: "backup.restore" | "merge.apply",
    back: Settled,
    error: ServiceError,
    tell: () => void,
  ): void {
    this.app.cache.changed("catalog");
    if (error.code === "OUTCOME_UNKNOWN") {
      this.#set({ step: { at: "lost", work } });
      return;
    }
    this.app.swapped(false);
    this.#set({ step: back });
    tell();
    this.app.stick();
  }

  /**
   * 把这些书打开着的页面放掉。有一本手里还有没落定的，就说出来，什么都不做；
   * 编辑在提示里定了怎么办，再叫 `then` 接着做。
   */
  #letGo(books: BookId[], then: () => void): boolean {
    const { app } = this;
    const [first] = this.#holding(books);
    if (!first) return books.every((id) => app.release(id));
    // 总库坏了时打不开书，也存不进去，不能叫编辑先存好。
    if (app.operations.system.value?.data === "restore_only") {
      this.#askUnsaved(books, then);
    } else {
      const { title } = first.book.value.info;
      app.notice.set({
        text: `《${title}》还有没存好的文字、批注或还没做完的一步，现在什么都没有动。先打开它，等存好了再来。`,
        buttons: [["知道了", () => app.notice.set(undefined)]],
      });
    }
    return false;
  }

  /** 这些书里，现在放掉就会丢东西的。 */
  #holding(books: readonly BookId[]): Session[] {
    return books.flatMap((id) => {
      const session = this.app.session(id);
      return session?.holds ? [session] : [];
    });
  }

  /**
   * 手里没落定的都说清楚，编辑定了要不要才放掉那几页，接着做。他说的只算到问他的那一刻：
   * 以后又变了的（`again`），照最新的重新问。
   */
  #askUnsaved(books: BookId[], then: () => void, again = false): void {
    const { app } = this;
    const sessions = this.#holding(books);
    // 等的这会儿都落定了，没有要问的了。
    if (sessions.length === 0) return then();
    const agreed = new Map(sessions.map((one) => [one, one.held]));
    // 另存的文件里只有稿件的字。只剩批注时，另存帮不上忙。
    const copying = sessions.filter(({ left }) => left);
    const changed = (): boolean =>
      this.#holding(books).some((one) => !agreed.has(one)) ||
      [...agreed].some(([one, held]) => one.heldMore(held));
    const askAgain = (): void => this.#askUnsaved(books, then, true);
    const close = (): void => app.notice.set(undefined);
    let going = false;
    const go = async (save: boolean): Promise<void> => {
      if (changed()) return askAgain();
      // 全部存成了文件才往下走。有一本没存成，什么都不丢，提示还在。
      for (const session of save ? copying : []) {
        // 等着存的时候点了“先不恢复”，或者换过服务进程、备份包没了的，不接着做。
        if (!(await session.saveCopy()) || app.notice.value !== asked) return;
      }
      if (changed()) return askAgain();
      app.notice.set({
        text: "正在清掉这台电脑上记着的那一份，清完就恢复…",
        buttons: [],
      });
      // 问话里都说清了，没记下来的也是编辑定的，下次打开不说是意外。
      for (const session of sessions) session.closing();
      const ids = sessions.map(({ book }) => book.value.id);
      if (!(await app.discard(...ids))) {
        if (changed()) return askAgain();
        app.notice.set({
          text: "你说不要的那些字，这台电脑上记着的那一份没有清掉，现在还没有恢复。请再点一次“确认恢复”。",
          buttons: [["知道了", close]],
        });
        return;
      }
      close();
      // 清的途中换过服务进程的，备份包没了，从头选。
      if (this.state.value.step.at === "confirm") then();
    };
    /** 连点两下的，第二下不算。 */
    const once = (save: boolean) => async (): Promise<void> => {
      if (going) return;
      going = true;
      try {
        await go(save);
      } finally {
        going = false;
      }
    };
    const which = sessions.map((session) => {
      const { count = 0, steps = [] } = session.left ?? {};
      const { title } = session.book.value.info;
      const words = count > 0 ? `《${title}》有 ${count} 段还没保存。` : "";
      const queued = steps.length > 0 ? `《${title}》${undone(steps)}。` : "";
      return `${words}${queued}${tellOfCards(session)}`;
    });
    const words = sessions.some(({ left }) => left && left.count > 0);
    const queued = sessions.some(({ left }) => left && left.steps.length > 0);
    const cards = sessions.some(
      ({ halfWritten }) => halfWritten.written.length,
    );
    const lost = [
      queued ? "没做完的，另存的文件里没有，恢复以后也不会再做。" : "",
      !cards
        ? ""
        : copying.length > 0
          ? "批注不在另存的文件里，恢复以后就没有了。"
          : "批注恢复以后就没有了，要留的先抄到别处。",
    ].join("");
    const ask =
      copying.length > 0
        ? "恢复以前，要不要把稿件的文字另存成文件？"
        : "还要不要恢复？";
    const asked: Notice = {
      text: `${again ? "刚才又有变化，还没有恢复。" : ""}${which.join("")}现在打不开书，这些存不进书库。${lost}${ask}`,
      buttons: [
        ...(copying.length > 0
          ? [["另存成文件，再恢复", once(true)] satisfies Button]
          : []),
        [
          words || cards ? "不要这些字，直接恢复" : "不做了，直接恢复",
          once(false),
        ],
        ["先不恢复", close],
      ],
    };
    app.notice.set(asked);
  }

  #close(): void {
    const { opened } = this.state.value;
    if (!opened) return;
    // 关不关得掉都不碍事：服务下次启动会清掉。
    void this.app.client
      .act({
        name: "backup.close",
        params: { package: opened.preview.package },
      })
      .catch(() => {});
  }

  /** 回话没有人收的那一步，从长操作里接。`synced` 是刚问过服务有哪些。 */
  #follow(all: Shown[], synced: boolean): void {
    const { step } = this.state.value;
    if (this.#asking) return;
    // 做成了但细处当时没收到的，后来收到了补上。
    const bare =
      (step.at === "restored" && !step.result) ||
      (step.at === "merged" && !step.report);
    if (step.at !== "busy" && !bare) return;
    const work =
      step.at === "busy"
        ? step.work
        : step.at === "restored"
          ? "backup.restore"
          : "merge.apply";
    const found = all.findLast(({ operation }) => operation.kind.name === work);
    if (!found) {
      // 从服务里不见了：服务换过一个，或者根本没有发出去。
      if (step.at === "busy" && synced) this.#vanished(step);
      return;
    }
    const { status } = found.operation;
    if (status.state !== "ended") return;
    const value =
      found.result && "value" in found.result ? found.result.value : undefined;
    const { end } = status;
    if (step.at !== "busy") {
      if (!value) return;
      if (step.at === "restored") {
        this.#set({ step: { ...step, result: value as RestoredBackup } });
      } else if (step.at === "merged") {
        this.#set({ step: { ...step, report: value as MergeReport } });
      }
      return;
    }
    if (end.result !== "succeeded") {
      this.#set({ step: step.back });
      if (end.result === "failed") {
        this.app.swapped(false);
        this.app.fail(new ServiceFailure(end.error));
        this.app.stick();
      }
      return;
    }
    if (work === "backup.restore") {
      const result = value as RestoredBackup | undefined;
      this.#done(step.books ?? [], result?.restarting ?? false);
      const only = !!step.only;
      this.#set({
        step: {
          at: "restored",
          ...(result && { result }),
          only,
          ...this.#epoch,
        },
      });
    } else if (work === "merge.apply") {
      const report = value as MergeReport | undefined;
      this.#done(step.books ?? [], report?.restarting ?? false);
      this.#set({
        step: { at: "merged", ...(report && { report }), ...this.#epoch },
      });
    } else if (!value) {
      return;
    } else if (work === "backup.open") {
      const preview = value as BackupPreview;
      const opened = { path: step.path ?? "", preview };
      this.#set({ step: { at: "preview" }, opened });
    } else {
      const merge = value as MergePreview;
      this.#set({ step: { at: "merge", merge }, picks: NO_PICKS });
    }
  }

  #vanished(step: Busy): void {
    const { work, back } = step;
    if (work === "backup.restore" || work === "merge.apply") {
      this.#set({ step: { at: "lost", work } });
    } else this.#set({ step: back });
  }

  #set(change: Partial<PackageState>): void {
    const next = { ...this.state.value, ...change };
    try {
      sessionStorage.setItem(KEPT, JSON.stringify(next));
    } catch {
      // 记不下就只在页面里留着。
    }
    this.state.set(next);
  }
}

const sessions = new WeakMap<App, PackageSession>();

export function packageSession(app: App): PackageSession {
  let session = sessions.get(app);
  if (!session) sessions.set(app, (session = new PackageSession(app)));
  return session;
}
