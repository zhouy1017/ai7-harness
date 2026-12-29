// 正式的整个界面，配一个有好几本书、能停下、能换库的假服务。书和收过的写号放在 `localStorage`，
// 页面刷新、页面进程没了，服务那边的都还在。稿件全是自拟的。不进产品。
//
// `?wide` 是每本书都很大，用来看内存上限。

import type { EditChange } from "../../src/generated/EditChange";
import type { ImportPreview } from "../../src/generated/ImportPreview";
import type { Mark } from "../../src/generated/Mark";
import type { MarkChange } from "../../src/generated/MarkChange";
import type { MarkReply } from "../../src/generated/MarkReply";
import type { NewMark } from "../../src/generated/NewMark";
import type { Paragraph } from "../../src/generated/Paragraph";
import type { ClientMessage } from "../../src/generated/ClientMessage";
import type { ServerMessage } from "../../src/generated/ServerMessage";
import type { Part } from "../../src/generated/Part";
import type { WriteId } from "../../src/generated/WriteId";
import type { WriteReceipt } from "../../src/generated/WriteReceipt";
import type { App } from "../../src/shell/app";
import { mountPage } from "../../src/shell/page";
import { encodeFrame } from "../../src/transport/frame";
import type { Dropped } from "../../src/transport/host";
import { FakeService, failure, madeUpBook } from "../support/fakeService";

interface Kept {
  /** 每本书现在的字，和第几版。 */
  books: Record<string, { texts: string[]; version: number }>;
  receipts: WriteReceipt[];
  /** 每本书的批注。 */
  marks: Record<string, Mark[]>;
  /** 每条批注下的回复。 */
  replies: Record<string, MarkReply[]>;
}

export const TITLES = ["甲书", "乙书", "丙书", "丁书", "戊书"];
const idOf = (nth: number) => `book-${nth}`;
const WIDE = location.search === "?wide";

const texts = (nth: number): string[] =>
  WIDE
    ? Array.from(
        { length: 40 },
        (_, at) => `${TITLES[nth]}第${at}段。${"河水比去年浅。".repeat(3500)}`,
      )
    : Array.from(
        { length: 120 },
        (_, at) =>
          `${TITLES[nth]}第${at}段。${"院子里的桂花开了一半，风一过就落在石阶上。".repeat(1 + (at % 4))}`,
      );

const BLANK = {
  kind: "comment",
  placed: true,
  conflict: null,
  replacement: null,
  state: "open",
  finding: null,
  round: null,
  bundle: null,
  returned: null,
  replies: 0,
  created_at: 0,
} as const;

/** 服务断开时的样子：先不让接上，等 `comeBack`。 */
type Away = { back: () => void; wait: Promise<void> };

class Service extends FakeService {
  readonly kept: Kept;
  /** 每一版的字，答“改了哪几段”用。 */
  readonly #seen = new Map<string, string[]>();
  /** 收下的写，按先后。 */
  readonly commits: {
    id: WriteId;
    book: string;
    changes: EditChange[];
    at: number;
  }[] = [];
  /** 另存出来的文件，页面没了也还在，和真的一样。 */
  readonly saved: { name: string; text: string }[] = JSON.parse(
    localStorage.getItem("files") ?? "[]",
  ) as { name: string; text: string }[];
  /** 新加的批注，和对批注做的事。 */
  readonly added: NewMark[] = [];
  readonly handled: MarkChange[] = [];
  /** 问“改了哪几段”的那几次请求，各问的是哪部稿件。 */
  readonly #asked = new Map<string, string>();
  /** 壳报来编辑拖进窗口的东西。 */
  dropIn: (dropped: Dropped) => void = () => {};
  /** 另存时编辑选了取消。 */
  refuseCopy = false;
  /** 答应关窗口的那一刻页面就没了，和真的壳一样：后面一步也不再跑。见 `gone`。 */
  endsOnClose = false;
  /** 恢复旧版时，哪几段换成什么字。 */
  oldVersion: Record<number, string> = {};
  /** 接下来这几次读稿件都说超时，链路还好好的。 */
  unreadable = 0;
  /** 从第 `skip` 段起的那一页给几段，答复在路上走多久。 */
  page: (skip: number) => { count: number; ms?: number } = () => ({
    count: 200,
  });
  /** 答过一页就叫一次，用来在读到一半时动手脚。 */
  onPage: (skip: number) => void = () => {};
  /** 要过的正文各页从哪里起，同时最多有几页在路上。 */
  readonly pages: number[] = [];
  together = 0;
  readonly #slow = new Map<string, number>();
  /** 下一次读稿件的这一部分，答好了先扣在路上，等 `arrive`。 */
  late: Part | undefined;
  #onTheWay: { id: string; frame?: Uint8Array } | undefined;
  #deliver: (frame: Uint8Array) => void = () => {};
  #down = false;
  #away: Away | undefined;
  #stopped = false;

  constructor() {
    super(TITLES.map((title, nth) => madeUpBook(idOf(nth), title, texts(nth))));
    const old = WIDE ? null : localStorage.getItem("service");
    this.kept = old
      ? (JSON.parse(old) as Kept)
      : { books: {}, receipts: [], marks: {}, replies: {} };
    for (const receipt of this.kept.receipts) super.written(receipt);
    for (const { summary, paragraphs } of this.books) {
      const { texts, version } = (this.kept.books[summary.id] ??= {
        texts: paragraphs.map(({ text }) => text),
        version: 1,
      });
      paragraphs.forEach((one, nth) => (one.text = texts[nth]!));
      while (this.version("text", summary.id) < version) {
        this.change("text", summary.id, false);
      }
      this.#remember(summary.id);
    }
    this.on("manuscript.commit_edit", (edit) => {
      const { manuscript, base, changes } = edit;
      const { summary, paragraphs } = this.#of(manuscript);
      // 几本书同时交的，照请求认，不能拿最近的那一个。
      const id = this.calls.flatMap((call) =>
        call.mode === "write" && "params" in call.op && call.op.params === edit
          ? [call.write_id]
          : [],
      )[0]!;
      this.commits.push({
        id,
        book: summary.id,
        changes,
        at: performance.now(),
      });
      const current = this.version("text", summary.id) as never;
      if (base !== current) {
        throw failure(
          {
            code: "EDIT_STALE",
            reason: { kind: "text_changed", base, current },
          },
          { next: "refresh_compare", scope: "window" },
        );
      }
      for (const change of changes) {
        if (change.kind === "level") {
          paragraphs.find(({ id }) => id === change.paragraph)!.level =
            change.level;
          continue;
        }
        if (change.kind !== "text") throw new Error("这里只收改字和级别");
        const { paragraph, start, end, text } = change;
        const one = paragraphs.find(({ id }) => id === paragraph)!;
        one.text = one.text.slice(0, start) + text + one.text.slice(end);
      }
      this.change("text", summary.id, false);
      this.#remember(summary.id);
    });
    this.on("manuscript.paragraphs", ({ manuscript, part, skip }) => {
      if (this.unreadable > 0) {
        this.unreadable -= 1;
        throw failure(
          {
            code: "TIMED_OUT",
            reason: { kind: "nothing_written", limit_ms: 10_000 },
          },
          { next: "retry", retryable: true },
        );
      }
      const all = part === "body" ? this.#of(manuscript).paragraphs : [];
      const paragraphs = all.slice(skip, skip + this.page(skip).count);
      const page = { total: all.length, paragraphs };
      if (part === "body") queueMicrotask(() => this.onPage(skip));
      return structuredClone(page);
    });
    this.on("manuscript.changes", ({ manuscript, since }) => {
      const { summary, paragraphs } = this.#of(manuscript);
      const old = this.#seen.get(`${summary.id} ${since}`);
      if (!old) return { kind: "everything" as const };
      const changed = paragraphs.flatMap((paragraph, nth) =>
        paragraph.text === old[nth]
          ? []
          : [
              {
                part: "body" as const,
                after: (paragraphs[nth - 1]?.id ?? null) as never,
                paragraph: structuredClone(paragraph),
              },
            ],
      );
      return { kind: "some" as const, removed: [], changed };
    });
    // 和真的服务一样，读稿件是一件长操作，回话以前先报开始和结束。文件名就是令牌。
    this.on("import.open", ({ import: id, file }) => {
      const value: ImportPreview = {
        import: id,
        file_name: file,
        title: file,
        converted: false,
        chapters: 0,
        paragraphs: 2,
        characters: 20,
        revisions: 0,
        comments: 0,
        own_comments: 0,
        issues: 0,
        items: [],
      };
      this.operation(`open ${file}`, {});
      if (file.startsWith("坏的")) {
        const failed = failure(
          { code: "IMPORT_REFUSED", reason: { kind: "damaged" } },
          { next: "choose_another_file" },
        );
        const end = { result: "failed" as const, error: failed.error };
        this.operation(`open ${file}`, { status: { state: "ended", end } });
        throw failed;
      }
      this.operation(
        `open ${file}`,
        { status: { state: "ended", end: { result: "succeeded" } } },
        { name: "import.open", value },
      );
      return value;
    });
    const none = () => ({ items: [], unreadable: [], next: null });
    this.on("import.chapters", none);
    this.on("import.issues", none);
    this.on("import.text", () => ({ total: 0, paragraphs: [] }));
    this.on("import.close", () => {});
    this.on("import.confirm", ({ import: id }) => {
      const value = {
        import: id,
        book: idOf(1),
        chapters: 0,
        paragraphs: 2,
        characters: 20,
        suggestions: 0,
        comments: 0,
        items: [],
      };
      return value as never;
    });
    this.on("marks.counts", () => ({
      marks: [],
      unplaced: 0,
      conflicts: 0,
      unreviewed: 0,
    }));
    this.on("marks.page", ({ manuscript, which }) => {
      const { paragraphs } = this.#of(manuscript);
      const has = <One>(wanted: readonly One[], one: One) =>
        wanted.length === 0 || wanted.includes(one);
      const items = this.#marksOf(manuscript).filter((one) => {
        const { state, kind, source, placed, position } = one;
        switch (which.by) {
          case "paragraphs":
            // 段删掉了的，按段只答还没办的。
            return (
              which.paragraphs.includes(position.paragraph) &&
              (state === "open" ||
                paragraphs.some(({ id }) => id === position.paragraph))
            );
          case "matching":
            return (
              has(which.filter.states, state) &&
              has(which.filter.kinds, kind) &&
              has(which.filter.origins, source.from)
            );
          case "unplaced":
            return state === "open" && !placed;
          default:
            return false;
        }
      });
      return { items: structuredClone(items), unreadable: [], next: null };
    });
    this.on("marks.add", ({ manuscript, text: seen, marks }) => {
      const { summary, paragraphs } = this.#of(manuscript);
      this.#check(summary.id, seen);
      this.added.push(...marks);
      for (const { id, kind, position, body, replacement } of marks) {
        const { start, end } = position;
        const { text } = paragraphs.find(
          (one) => one.id === position.paragraph,
        )!;
        const quote = text.slice(start, end);
        const source = { from: "editor" } as const;
        const own = { id, kind, position, body, replacement, quote, source };
        this.#marksOf(manuscript).push({ ...BLANK, ...own });
      }
      this.#remember(summary.id);
    });
    this.on("marks.change", ({ manuscript, text: seen, changes }) => {
      this.#check(this.#of(manuscript).summary.id, seen);
      const all = this.#marksOf(manuscript);
      for (const change of changes) {
        const one = all.find(({ id }) => id === change.mark);
        if (!one) {
          throw failure({ code: "NOT_FOUND", reason: { kind: "mark" } });
        }
        this.handled.push(change);
        if (change.kind === "decide") one.state = change.state;
        if (change.kind === "remove") all.splice(all.indexOf(one), 1);
        if (change.kind !== "reply") continue;
        const { reply: id, body, mark } = change;
        (this.kept.replies[mark] ??= []).push({
          id,
          body,
          author: "编辑",
          at: 0,
        });
      }
      this.#remember(this.#of(manuscript).summary.id);
    });
    // 恢复旧版：这几段换成那一版的字。
    this.on("versions.restore", ({ manuscript }) => {
      const nth = this.books.indexOf(this.#of(manuscript));
      for (const [at, text] of Object.entries(this.oldVersion)) {
        this.elsewhere(nth, Number(at), text);
      }
    });
    this.on("library.shelve_book", () => {});
    this.on("manuscript.find", ({ manuscript, find: { text } }) => {
      const { paragraphs } = this.#of(manuscript);
      const items = paragraphs.flatMap(({ id: paragraph, text: all }) => {
        const start = all.indexOf(text);
        const position = { paragraph, start, end: start + text.length };
        return start < 0 ? [] : [{ position, before: "", text, after: "" }];
      });
      const page = { items, unreadable: [], next: null };
      return { total: items.length, page } as never;
    });
    this.on("manuscript.history", () => {
      const step = { intent: "上一步" };
      return { undo: step, redo: step } as never;
    });
    // 收下就算，字不动：用例只看交没交。
    this.on("manuscript.undo", () => {});
    this.on("manuscript.replace_all", () => {});
    this.on("marks.decisions", none);
    this.on("marks.replies", ({ mark }) => ({
      items: [...(this.kept.replies[mark] ?? [])],
      unreadable: [],
      next: null,
    }));
  }

  /** 服务那边的回执，页面没了也还在。 */
  protected override written(receipt: WriteReceipt): void {
    super.written(receipt);
    this.kept.receipts.push(receipt);
    this.#store();
  }

  /** 这本书的这一段上有一条作者批注。 */
  comment(book: number, nth: number, body: string): void {
    const { summary, paragraphs } = this.books[book]!;
    const { id: paragraph, text } = paragraphs[nth]!;
    this.#marksOf(summary.manuscript).push({
      ...BLANK,
      id: `mark-${book}-${nth}` as never,
      position: { paragraph, start: 0, end: 2 },
      quote: text.slice(0, 2),
      body,
      source: { from: "author", name: "作者" },
    });
    this.#remember(summary.id);
    this.change("marks", summary.id);
  }

  /** 这本书的这一段上有一条还没有处理的修改建议，把开头两个字换掉。 */
  suggest(book: number, nth: number, replacement: string): void {
    const { summary } = this.books[book]!;
    this.comment(book, nth, "");
    Object.assign(this.#marksOf(summary.manuscript).at(-1)!, {
      kind: "suggestion",
      body: null,
      replacement,
    });
    this.#remember(summary.id);
    this.change("marks", summary.id);
  }

  #marksOf(manuscript: string): Mark[] {
    const { id } = this.#of(manuscript).summary;
    return (this.kept.marks[id] ??= []);
  }

  /** 那条批注在别处办完了，或者删掉了。 */
  settled(book: number, nth: number, how: "done" | "removed"): void {
    const { id, manuscript } = this.books[book]!.summary;
    const all = this.#marksOf(manuscript);
    const at = all.findIndex((one) => one.id === `mark-${book}-${nth}`);
    if (how === "removed") all.splice(at, 1);
    else all[at]!.state = "resolved";
    this.#remember(id);
    this.change("marks", id);
  }

  /** 给位置时看的那一版不是现在的，和真的服务一样不收。 */
  #check(book: string, base: number): void {
    const current = this.version("text", book) as never;
    if (base === current) return;
    throw failure(
      {
        code: "EDIT_STALE",
        reason: { kind: "text_changed", base: base as never, current },
      },
      { next: "refresh_compare", scope: "window" },
    );
  }

  textOf(book: number, nth: number): string {
    return this.books[book]!.paragraphs[nth]!.text;
  }

  /** 别处改了一段。 */
  elsewhere(book: number, nth: number, text: string, tell = false): void {
    const { summary, paragraphs } = this.books[book]!;
    paragraphs[nth]!.text = text;
    this.change("text", summary.id, tell);
    this.#remember(summary.id);
  }

  /**
   * 库换成了从备份恢复的：字不一样，版本号碰巧一样。`rest` 动别的：段落多了少了、换了次序、
   * 标题级别不一样。
   */
  restored(
    book: number,
    changes: Record<number, string>,
    rest?: (paragraphs: Paragraph[]) => void,
  ): void {
    const { summary, paragraphs } = this.books[book]!;
    for (const [nth, text] of Object.entries(changes)) {
      paragraphs[Number(nth)]!.text = text;
    }
    rest?.(paragraphs);
    this.#remember(summary.id);
  }

  /** 服务没了，也不马上再起来，等 `comeBack`。 */
  goAway(): void {
    let back = (): void => {};
    const wait = new Promise<void>((resolve) => (back = resolve));
    this.#away = { back, wait };
    this.disconnect();
  }

  comeBack(): void {
    this.#away?.back();
    this.#away = undefined;
  }

  /** 扣在路上的那份到了。 */
  arrive(): void {
    const { frame } = this.#onTheWay!;
    this.#onTheWay = undefined;
    this.#deliver(frame!);
  }

  /** 扣着的那份答好了没有。 */
  get answeredLate(): boolean {
    return !!this.#onTheWay?.frame;
  }

  /** 接连没了，壳不再启动它。 */
  stop(): void {
    this.#stopped = true;
    this.disconnect();
  }

  override disconnect(): void {
    this.#down = true;
    super.disconnect();
  }

  override async connect(
    onFrame: (frame: Uint8Array) => void,
    onCloseAsked: () => void,
    onDropped?: (dropped: Dropped) => void,
  ): Promise<void> {
    this.dropIn = onDropped ?? this.dropIn;
    await this.#away?.wait;
    if (this.#stopped) {
      throw failure(
        { code: "SERVICE_STOPPED", reason: { kind: "keeps_failing" } },
        { next: "save_copy", scope: "service" },
      );
    }
    this.#down = false;
    this.#deliver = onFrame;
    await super.connect((frame) => {
      const stamped = this.#stamped(frame);
      const held = this.#onTheWay;
      const id = idOfResponse(stamped);
      const slow = id && this.#slow.get(id);
      if (id) this.#slow.delete(id);
      if (held && !held.frame && id === held.id) held.frame = stamped;
      else if (slow) setTimeout(() => onFrame(stamped), slow);
      else onFrame(stamped);
    }, onCloseAsked);
  }

  /** 断开以后、接上以前，和真的壳一样，送不出去。 */
  override async send(frame: Uint8Array): Promise<void> {
    if (this.#down) {
      throw failure(
        { code: "SERVICE_INTERRUPTED", reason: { kind: "nothing_written" } },
        { next: "retry", retryable: true },
      );
    }
    const text = new TextDecoder().decode(frame.subarray(4));
    const message = JSON.parse(text) as ClientMessage;
    if (message.type === "request") {
      const { op } = message.call;
      if (op.name === "manuscript.changes") {
        this.#asked.set(message.id, op.params.manuscript);
      }
      if (op.name === "manuscript.paragraphs" && op.params.part === this.late) {
        this.late = undefined;
        this.#onTheWay = { id: message.id };
      }
      if (op.name === "manuscript.paragraphs" && op.params.part === "body") {
        this.pages.push(op.params.skip);
        const { ms } = this.page(op.params.skip);
        if (ms) this.#slow.set(message.id, ms);
        this.together = Math.max(this.together, this.#slow.size);
      }
      // 假服务给标记的读版本号总是 1，手里的版本不能让它拿去比。
      if (message.call.mode === "read" && op.name.startsWith("marks.")) {
        message.call.known = null as never;
        return super.send(encodeFrame(message));
      }
    }
    await super.send(frame);
  }

  override async answerClose(close: boolean): Promise<void> {
    await super.answerClose(close);
    if (!close || !this.endsOnClose) return;
    console.log("窗口没了");
    for (;;);
  }

  override async saveCopy(name: string, text: string): Promise<boolean> {
    if (this.refuseCopy) return false;
    this.saved.push({ name, text });
    localStorage.setItem("files", JSON.stringify(this.saved));
    return true;
  }

  /** 假服务答“改了哪几段”时版本号总是 1，换成真的。 */
  #stamped(frame: Uint8Array): Uint8Array {
    if (frame.length === 0) return frame;
    const text = new TextDecoder().decode(frame.subarray(4));
    const message = JSON.parse(text) as ServerMessage;
    if (message.type !== "response") return frame;
    const { outcome } = message;
    if (outcome.status !== "read") return frame;
    if (outcome.data.name !== "manuscript.changes") return frame;
    const { summary } = this.#of(this.#asked.get(message.id)!);
    outcome.version = this.version("text", summary.id) as never;
    return encodeFrame(message as never);
  }

  #remember(book: string): void {
    const { paragraphs } = this.books.find(
      ({ summary }) => summary.id === book,
    )!;
    const texts = paragraphs.map(({ text }: Paragraph) => text);
    const version = this.version("text", book);
    this.#seen.set(`${book} ${version}`, texts);
    this.kept.books[book] = { texts, version };
    this.#store();
  }

  #store(): void {
    if (!WIDE) localStorage.setItem("service", JSON.stringify(this.kept));
  }

  #of(manuscript: string) {
    return this.books.find((one) => one.summary.manuscript === manuscript)!;
  }
}

function idOfResponse(frame: Uint8Array): string | undefined {
  if (frame.length === 0) return undefined;
  const text = new TextDecoder().decode(frame.subarray(4));
  const message = JSON.parse(text) as ServerMessage;
  return message.type === "response" ? message.id : undefined;
}

declare global {
  interface Window {
    library: Service;
    app: App;
    failure: typeof failure;
    storedAt?: number;
    /** 本机最近开始写的那一样，见 `disk`。 */
    writing?: string;
    /** 本机开始写过几样，见 `disk`。 */
    puts?: number;
    letFontsCome?: () => void;
    go?: () => void;
  }
}

window.failure = failure;
window.library = new Service();
window.app = mountPage(
  document.querySelector<HTMLElement>("#app")!,
  window.library,
);
