// 一次导出从看预览到写好的经过。放在页面之外，离开交付页照做，回来接上。

import type { DataVersion } from "../../generated/DataVersion";
import type { ExportId } from "../../generated/ExportId";
import type { ExportOptions } from "../../generated/ExportOptions";
import type { ExportPreview } from "../../generated/ExportPreview";
import type { ExportedWord } from "../../generated/ExportedWord";
import type { BookId } from "../../generated/BookId";
import type { BookSummary } from "../../generated/BookSummary";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { Mark } from "../../generated/Mark";
import type { MarkId } from "../../generated/MarkId";
import type { Operation } from "../../generated/Operation";
import type { Page } from "../../generated/Page";
import type { ParagraphId } from "../../generated/ParagraphId";
import type { Part } from "../../generated/Part";
import type { ServiceError } from "../../generated/ServiceError";
import type { VersionId } from "../../generated/VersionId";
import type { WhichMarks } from "../../generated/WhichMarks";
import type { App } from "../../shell/app";
import { errorText } from "../../shell/errorText";
import type { Notice } from "../../shell/nextStep";
import { keyOf } from "../../shell/routes";
import { Store } from "../../shell/store";
import { toFailure, type Picked } from "../../transport/host";
import { randomId } from "../../transport/id";
import { beginning } from "../manuscript/document";
import { versionsOf } from "../versions/state";
import { fileName } from "./words";

/** 选哪一版、带什么。 */
export interface Choice {
  version: VersionId | null;
  /** 版本名，只用来起文件名。 */
  named?: string;
  options: ExportOptions;
}

/** 导不出来的是哪一段。`words` 是那一段开头的字，稿件里没有了的就没有。 */
export interface Place {
  paragraph: ParagraphId | null;
  words: string | undefined;
  /** 没读成，没查出来：和查过了、稿件里没有，不是一回事。 */
  unread?: boolean;
}

/** 失败以后能做什么：原样再试、换个地方，或者重选同一处。 */
export type Again = "same" | "other" | "pick";

export interface Failure {
  text: string;
  /** 只在问题出在某一处时有。 */
  place?: Place;
  again: readonly Again[];
}

export type Phase =
  | { at: "choose" }
  | { at: "looking" }
  | { at: "seen"; preview: ExportPreview }
  | { at: "exporting" }
  | { at: "done"; result: ExportedWord; path?: string }
  | {
      at: "failed";
      failure: Failure;
      preview?: ExportPreview;
      to?: Picked;
    };

export interface View {
  choice: Choice;
  phase: Phase;
  /** 要编辑注意的一句话。 */
  note?: string;
}

/** 只记书、导出号和选的东西，刷新以后认得出。没有稿件里的字。 */
const KEY = "ai7.export";
interface Kept {
  book: BookId;
  export: ExportId;
  choice: Choice;
}

const readRecord = (): Kept | undefined => {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
};

const forget = (book: BookId): void => {
  if (readRecord()?.book === book) sessionStorage.removeItem(KEY);
};

/** 等手头的字存好，最多等这么久。 */
const SETTLE_MS = 5_000;

const UNSAVED =
  "手头还有字没有存好，先没有做。等右上角写着“已保存”，再来一次。";
const AGAIN_LOOK = "看过以后稿件或者批注又变了，下面是重新看的。";
const UNFINISHED_LOOK = "这次没有看完，再看一次。";
const LOST =
  "刷新以前那次导出写成没有，现在说不准。先到要存的地方看一看；没有的话，重新看一遍，再选同一处导出。";

/** 没有导成、人又不在这一页时，弹出来说的话，接在书名后面。 */
const TOLD = {
  unsaved: "手头还有字没有存好，没有导出。",
  changed: "看过以后又变了，没有导出，要重新看一遍。",
  unknown: "导出写成没有，现在还不知道。",
  failed: "没有导出成功。",
};

const DEFAULTS: ExportOptions = {
  suggestions: true,
  comments: true,
  notes: false,
  show_edits: true,
};

interface Desk {
  all: Map<BookId, Exporting>;
  /** 正在导出的那本。同时只做一个。 */
  busy: Store<BookId | undefined>;
}

const desks = new WeakMap<App, Desk>();

export function deskOf(app: App): Desk {
  let desk = desks.get(app);
  if (desk) return desk;
  desk = { all: new Map(), busy: new Store<BookId | undefined>(undefined) };
  desks.set(app, desk);
  const record = readRecord();
  if (record) {
    const one = new Exporting(app, desk, record.book);
    desk.all.set(record.book, one);
    void one.recover(record);
  }
  return desk;
}

export function exportingOf(app: App, book: BookId): Exporting {
  const desk = deskOf(app);
  let one = desk.all.get(book);
  if (!one) desk.all.set(book, (one = new Exporting(app, desk, book)));
  return one;
}

export class Exporting {
  readonly view = new Store<View>({
    choice: { version: null, options: DEFAULTS },
    phase: { at: "choose" },
  });
  /** 重试沿用它；选的东西变了、导成了，才换新的。 */
  #id: ExportId | undefined;
  /** 看预览时稿件是第几版。 */
  #seenAt: DataVersion | undefined;
  /** 正在看、正在存，点两下不算。 */
  #working = false;
  /** 要导的这本书。页面收掉以后，提示里的书名和“去看看”还要用。 */
  #summary: BookSummary | undefined;
  /** 收起弹过的那句话。 */
  #untell = (): void => {};

  constructor(
    readonly app: App,
    readonly desk: Desk,
    readonly book: BookId,
  ) {}

  #set(phase: Phase, note?: string): void {
    const { choice } = this.view.value;
    this.view.set({ choice, phase, ...(note !== undefined && { note }) });
  }

  choose(change: Partial<Choice>): void {
    if (this.#working) return;
    const choice = { ...this.view.value.choice, ...change };
    this.#id = undefined;
    forget(this.book);
    this.view.set({ choice, phase: { at: "choose" } });
  }

  /** 看看会带出去什么。 */
  async look(note?: string): Promise<void> {
    if (this.#working) return;
    this.#working = true;
    try {
      await this.#look(note);
    } finally {
      this.#working = false;
    }
  }

  async #look(note?: string): Promise<void> {
    const session = this.app.session(this.book);
    if (!session) return this.#set({ at: "choose" }, UNFINISHED_LOOK);
    this.#set({ at: "looking" });
    await session.settle(SETTLE_MS);
    if (session.unsaved) return this.#set({ at: "choose" }, UNSAVED);
    this.#seenAt = session.version;
    const { manuscript } = session.book.value;
    const { version, options } = this.view.value.choice;
    try {
      const params = { manuscript, version, options };
      const preview = await this.app.client.act({
        name: "export.preview",
        params,
      });
      this.#set({ at: "seen", preview }, note);
    } catch (caught) {
      const { error } = toFailure(caught);
      // 只是看，什么都没有写，不说“可能已经办了”。
      if (
        error.code === "OUTCOME_UNKNOWN" ||
        error.code === "SERVICE_INTERRUPTED"
      ) {
        return this.#set({ at: "choose" }, UNFINISHED_LOOK);
      }
      this.#set({ at: "failed", failure: await this.#failure(error) });
    }
  }

  /** 编辑看过了：选地方存。`to` 给了的，用原来选好的地方再试。 */
  async save(preview: ExportPreview, to?: Picked): Promise<void> {
    if (this.#working || this.desk.busy.value) return;
    this.#working = true;
    this.desk.busy.set(this.book);
    this.#untell();
    try {
      await this.#save(preview, to);
    } finally {
      this.#working = false;
      this.desk.busy.set(undefined);
    }
  }

  async #save(preview: ExportPreview, to?: Picked): Promise<void> {
    const session = this.app.session(this.book);
    if (!session) return;
    this.#summary = session.book.value;
    const { choice } = this.view.value;
    await session.settle(SETTLE_MS);
    if (session.unsaved) {
      this.#set({ at: "seen", preview }, UNSAVED);
      return this.#tell(TOLD.unsaved);
    }
    // 稿件这一页正在重装时还没有版本号，说不上变没变，交给服务去认（它认看过的那个号）。
    const changed =
      this.#seenAt !== undefined &&
      session.version !== undefined &&
      session.version !== this.#seenAt;
    if (choice.version === null && changed) return this.#lookAgain();
    const { manuscript, info } = session.book.value;
    let picked = to;
    try {
      picked ??= await this.app.host.pickSave(
        "word",
        fileName(info.title, choice.named),
      );
    } catch (caught) {
      this.app.fail(caught);
      return;
    }
    if (!picked) return;
    const id = (this.#id ??= randomId<ExportId>());
    const record: Kept = { book: this.book, export: id, choice };
    sessionStorage.setItem(KEY, JSON.stringify(record));
    this.#set({ at: "exporting" });
    this.#clearEnded();
    try {
      const result = await this.app.client.act({
        name: "export.word",
        params: {
          export: id,
          manuscript,
          version: choice.version,
          to: picked.token,
          options: choice.options,
          seen: preview.number,
          utc_offset: -new Date().getTimezoneOffset() * 60,
        },
      });
      this.#finish({ at: "done", result, path: picked.path });
      if (!this.#here) {
        this.app.operations.hand({ name: "export.word", value: result });
      }
    } catch (caught) {
      const { error } = toFailure(caught);
      if (error.code === "EXPORT_FAILED" && error.reason.kind === "changed") {
        forget(this.book);
        return this.#lookAgain();
      }
      await this.#failed(error, preview, picked);
    }
  }

  /** 看过以后变了，没有导：重新看一遍。 */
  async #lookAgain(): Promise<void> {
    await this.#look(AGAIN_LOOK);
    this.#tell(TOLD.changed);
  }

  /**
   * 以前结束了的导出收掉。`operations.hand` 把结果交给每一个办成了的导出，
   * 不收掉的话，角上会把旧的也再说一遍。
   */
  #clearEnded(): void {
    const { operations } = this.app;
    for (const { operation } of operations.all.value) {
      const { kind, status, id } = operation;
      if (kind.name === "export.word" && status.state === "ended") {
        operations.dismiss(id);
      }
    }
  }

  /** 现在是不是正看着这本书的交付页。 */
  get #here(): boolean {
    const route = this.app.route.value;
    return !!route && keyOf(route) === `${this.book}/delivery`;
  }

  #finish(phase: Extract<Phase, { at: "done" }>): void {
    this.#id = undefined;
    forget(this.book);
    this.#set(phase);
  }

  async #failed(
    error: ServiceError,
    preview?: ExportPreview,
    to?: Picked,
  ): Promise<void> {
    const failure = await this.#failure(error);
    // 写成没有还说不准的，刷新以后还要认得。
    if (error.code !== "OUTCOME_UNKNOWN") forget(this.book);
    this.#set({
      at: "failed",
      failure,
      ...(preview && { preview }),
      ...(to && { to }),
    });
    // 编辑自己叫停的，不用再去告诉他。
    if (error.code === "CANCELLED") return;
    this.#tell(error.code === "OUTCOME_UNKNOWN" ? TOLD.unknown : TOLD.failed);
  }

  /**
   * 没有导成而人不在这一页，弹出来说。说这话时服务可能正断开，重新接上时外框会清掉提示，
   * 所以清掉了就再摆一次，直到编辑点过，或者自己到了这一页。
   */
  #tell(words: string): void {
    const { app } = this;
    const summary = this.#summary;
    this.#untell();
    if (this.#here || !summary) return;
    const notice: Notice = {
      text: `《${summary.info.title}》${words}`,
      buttons: [
        // 这本书的页面可能已经收掉了，要能重新打开。
        ["去看看", () => app.open(summary, "delivery")],
        ["知道了", () => this.#untell()],
      ],
    };
    const offLink = app.link.subscribe(({ state }) => {
      if (state !== "ready") return;
      // 外框在通知完各处以后才清，等它清完。
      queueMicrotask(() => {
        if (!app.notice.value) app.notice.set(notice);
      });
    });
    const offRoute = app.route.subscribe(() => {
      if (this.#here) this.#untell();
    });
    this.#untell = () => {
      this.#untell = () => {};
      offLink();
      offRoute();
      // 前面可能拼了别的话：认按钮。
      app.withdraw(notice);
    };
    app.notice.set(notice);
  }

  async #failure(error: ServiceError): Promise<Failure> {
    const { what, impact, action } = errorText(error);
    const text = what + impact + action;
    // 这一处的令牌用不了了，多半是后台换过了。
    if (error.code === "NOT_FOUND" && error.reason.kind === "file") {
      return {
        text: "刚才选的存放位置用不了了，没有导出。请重新选一次同一处。",
        again: ["pick"],
      };
    }
    if (error.code === "OUTCOME_UNKNOWN") {
      return {
        text: "还不知道这次写成没有。先到要存的地方看一看；没有的话，重新选同一处再导一次。",
        again: ["pick"],
      };
    }
    if (error.code !== "EXPORT_FAILED") {
      return { text, again: ["same", "other"] };
    }
    const { reason } = error;
    if ("paragraph" in reason) {
      const { paragraph, mark } = reason;
      return { text, place: await this.#place(paragraph, mark), again: [] };
    }
    switch (reason.kind) {
      case "disk_full": {
        const free =
          reason.free_mb === null ? "" : `，现在只剩 ${reason.free_mb} MB`;
        return {
          text: `${text}大约需要 ${reason.needed_mb} MB${free}。`,
          again: ["same", "other"],
        };
      }
      case "no_original":
      case "old_reading":
      case "original_missing":
        return { text, again: [] };
      default:
        return { text, again: ["same", "other"] };
    }
  }

  /** 段落号空着的，用标记号找。 */
  async #place(
    paragraph: ParagraphId | null,
    mark: MarkId | null,
  ): Promise<Place> {
    let found = paragraph;
    try {
      const { manuscript } = await this.#book();
      found ??= mark && (await this.#paragraphOf(manuscript, mark));
      const words = found ? await this.#words(manuscript, found) : undefined;
      return { paragraph: found, words };
    } catch {
      return { paragraph: found, words: undefined, unread: true };
    }
  }

  /** 这本书。导的途中它那一页可能收掉了。 */
  async #book(): Promise<BookSummary> {
    const known = this.app.session(this.book)?.book.value ?? this.#summary;
    if (known) return (this.#summary = known);
    const params = { book: this.book };
    const read = await this.app.client.read({ name: "library.book", params });
    return (this.#summary = read!.value.summary);
  }

  /** 到稿件里的那一段。那本书的页面收掉了的，重新打开。 */
  goTo(paragraph: ParagraphId): void {
    if (!this.app.session(this.book) && this.#summary) {
      this.app.open(this.#summary, "manuscript");
    }
    goTo(this.app, this.book, paragraph);
  }

  async #paragraphOf(
    manuscript: ManuscriptId,
    mark: MarkId,
  ): Promise<ParagraphId | null> {
    const which: WhichMarks = {
      by: "matching",
      filter: { states: [], kinds: [], origins: [] },
    };
    let after: string | null = null;
    do {
      const read = await this.app.client.read({
        name: "marks.page",
        params: { manuscript, which, after },
      });
      const page: Page<Mark> = read!.value;
      const one = page.items.find(({ id }) => id === mark);
      if (one) return one.position.paragraph;
      after = page.next;
    } while (after !== null);
    return null;
  }

  /** 那一段开头的字。编辑器还没装好的，向服务读。 */
  async #words(
    manuscript: ManuscriptId,
    paragraph: ParagraphId,
  ): Promise<string | undefined> {
    const open = this.app.session(this.book)?.editor?.paragraphs();
    let text = open?.find(({ id }) => id === paragraph)?.text;
    if (!open) {
      for (const part of ["body", "footnote", "endnote"] satisfies Part[]) {
        let skip = 0;
        let total = 0;
        do {
          const read = await this.app.client.read({
            name: "manuscript.paragraphs",
            params: { manuscript, part, skip },
          });
          const { paragraphs } = read!.value;
          ({ total } = read!.value);
          text = paragraphs.find(({ id }) => id === paragraph)?.text;
          skip += paragraphs.length;
          if (text !== undefined || paragraphs.length === 0) break;
        } while (skip < total);
        if (text !== undefined) break;
      }
    }
    if (text === undefined) return undefined;
    return text.trim() ? beginning(text) : "（这一段没有字）";
  }

  /** 页面刷新过：从长操作里认那一次导出。 */
  async recover(record: Kept): Promise<void> {
    this.#id = record.export;
    this.#summary = this.app.session(this.book)?.book.value ?? this.#summary;
    this.view.set({ choice: record.choice, phase: { at: "exporting" } });
    this.desk.busy.set(this.book);
    this.#working = true;
    const settled = (): void => {
      this.#working = false;
      this.desk.busy.set(undefined);
    };
    let last:
      { operation: Operation; result: ExportedWord | undefined } | undefined;
    try {
      const status = await this.app.client.read({ name: "system.status" });
      const exports = status!.value.operations.flatMap(
        ({ operation, result }) =>
          operation.kind.name === "export.word"
            ? [
                {
                  operation,
                  result:
                    result?.name === "export.word" ? result.value : undefined,
                },
              ]
            : [],
      );
      const mine = exports.find((one) => one.result?.export === record.export);
      last = mine ?? exports.at(-1);
    } catch {
      settled();
      return this.#lost();
    }
    const state = last?.operation.status;
    const end = state?.state === "ended" ? state.end : undefined;
    if (last && !end) {
      const { id } = last.operation;
      // 还在做。结束时再认一次。
      const stop = this.app.operations.all.subscribe((all) => {
        const running = all.some(
          (one) =>
            one.operation.id === id && one.operation.status.state !== "ended",
        );
        if (running) return;
        stop();
        void this.recover(record);
      });
      return;
    }
    settled();
    if (last?.result?.export === record.export) {
      return this.#finish({ at: "done", result: last.result });
    }
    if (end?.result === "failed") {
      return this.#failed(end.error);
    }
    if (end?.result === "cancelled") {
      return this.#set({ at: "choose" }, "刷新以前那次导出停下了，没有写。");
    }
    this.#lost();
  }

  #lost(): void {
    this.#set({ at: "choose" }, LOST);
    this.#tell(TOLD.unknown);
  }
}

/**
 * 到稿件里的那一段。稿件页藏着时叫它不滚动，所以先去那一页，等它摆出来、装好了再叫。
 */
export function goTo(app: App, book: BookId, paragraph: ParagraphId): void {
  const session = app.session(book);
  if (!session) return;
  versionsOf(session).leave();
  app.go({ page: "manuscript", book });
  const wait = (): void => {
    const route = app.route.value;
    if (!route || keyOf(route) !== `${book}/manuscript`) return;
    if (session.shown && session.editor) session.jump(paragraph);
    else requestAnimationFrame(wait);
  };
  requestAnimationFrame(wait);
}
