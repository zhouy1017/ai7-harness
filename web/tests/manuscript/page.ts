// 正式的整个界面，配一个会改段落、会撤销的假服务。稿件和收过的写号放在 `sessionStorage`，
// 刷新页面就是“窗口没了又打开”，服务那边的还在。不进产品。
//
// `?rich` 是带脚注、表格和图的稿件，`?hidden` 是夹着看不见的字的。

import type { Anchor } from "../../src/generated/Anchor";
import type { Call } from "../../src/generated/Call";
import type { EditChange } from "../../src/generated/EditChange";
import type { HiddenWhy } from "../../src/generated/HiddenWhy";
import type { IntentId } from "../../src/generated/IntentId";
import type { OriginalImage } from "../../src/generated/OriginalImage";
import type { Paragraph } from "../../src/generated/Paragraph";
import type { Part } from "../../src/generated/Part";
import type { ServerMessage } from "../../src/generated/ServerMessage";
import type { TableCell } from "../../src/generated/TableCell";
import type { TextChanges } from "../../src/generated/TextChanges";
import type { WriteId } from "../../src/generated/WriteId";
import { applyAll, type Shown } from "../../src/pages/manuscript/document";
import type { App } from "../../src/shell/app";
import { mountPage } from "../../src/shell/page";
import { encodeFrame } from "../../src/transport/frame";
import { FakeService, failure, madeUpBook } from "../support/fakeService";

interface Step {
  intent: IntentId;
  /** 这一步以前、以后的稿件。 */
  before: Shown[];
  after: Shown[];
}

interface Kept {
  all: Shown[];
  version: number;
  written: WriteId[];
  done: Step[];
  undone: Step[];
}

const BOOK = "book";

class Service extends FakeService {
  /** 每一版的样子，答“改了哪几段”用。 */
  readonly #seen = new Map<number, Shown[]>();
  readonly kept: Kept;
  #down = false;
  /** 撤销一律说动过了。 */
  refuseUndo = false;

  constructor(start: Shown[]) {
    super([madeUpBook(BOOK, "样稿", [])]);
    const old = sessionStorage.getItem("service");
    this.kept = old
      ? (JSON.parse(old) as Kept)
      : { all: start, version: 1, written: [], done: [], undone: [] };
    while (this.version("text", BOOK) < this.kept.version) {
      this.change("text", BOOK, false);
    }
    this.#seen.set(this.kept.version, this.kept.all);
    this.on("manuscript.paragraphs", ({ part, skip }) => {
      const all = this.kept.all.filter((one) => one.part === part);
      return {
        total: all.length,
        paragraphs: all.slice(skip, skip + 200).map(paragraph),
      };
    });
    this.on("manuscript.commit_edit", (edit) => {
      if (this.#again(edit)) return;
      this.#check(edit.base);
      this.#step(edit.intent, this.#changed(edit.changes));
    });
    this.on("manuscript.history", () => ({
      undo: this.#listed(this.kept.done),
      redo: this.#listed(this.kept.undone),
    }));
    this.on("manuscript.undo", (undo) => {
      if (this.refuseUndo) {
        throw failure({
          code: "UNDO_REFUSED",
          reason: { kind: "changed_since" },
        });
      }
      const { done, undone } = this.kept;
      const back = done.at(-1)?.intent === undo.undoes;
      const [from, to] = back ? [done, undone] : [undone, done];
      const step = from.pop()!;
      to.push({ ...step, intent: undo.intent });
      this.#put(back ? step.before : step.after);
    });
    this.on("manuscript.changes", ({ since }): TextChanges => {
      const old = this.#seen.get(since);
      if (!old) return { kind: "everything" };
      const now = this.kept.all;
      const were = new Map(old.map((one) => [one.id, JSON.stringify(one)]));
      const changed = now.flatMap((one, nth) => {
        const before = now[nth - 1];
        const after = before?.part === one.part ? before.id : null;
        const moved =
          old[old.findIndex(({ id }) => id === one.id) - 1]?.id !== before?.id;
        if (were.get(one.id) === JSON.stringify(one) && !moved) return [];
        return [{ part: one.part, after, paragraph: paragraph(one) }];
      });
      const here = new Set(now.map(({ id }) => id));
      const removed = old.map(({ id }) => id).filter((id) => !here.has(id));
      return { kind: "some", removed, changed };
    });
    this.on("manuscript.find", ({ find, after }) => {
      const found = this.#found(find.text);
      const skip = Number(after ?? 0);
      const next = skip + 5 < found.length ? `${skip + 5}` : null;
      return {
        total: found.length,
        page: { items: found.slice(skip, skip + 5), unreadable: [], next },
      };
    });
    this.on("manuscript.replace_all", ({ base, intent, find, with: text }) => {
      this.#check(base);
      const changes = this.#found(find.text)
        .reverse()
        .map(
          ({ position }) =>
            ({
              kind: "text",
              ...position,
              text,
              before_anchors: false,
            }) as const,
        );
      this.#step(intent, this.#changed(changes));
    });
    this.on("manuscript.outline", ({ after }) => {
      const body = this.kept.all.filter(({ part }) => part === "body");
      const all = body.flatMap((one, number) =>
        one.level === 0
          ? []
          : [
              {
                paragraph: one.id,
                number,
                chapter: null,
                title: one.text,
                level: one.level,
                characters: one.text.length,
              },
            ],
      );
      const skip = Number(after ?? 0);
      const next = skip + 20 < all.length ? `${skip + 20}` : null;
      return { items: all.slice(skip, skip + 20), unreadable: [], next };
    });
    this.on("manuscript.image", ({ source }): OriginalImage =>
      source === "shown"
        ? { kind: "shown", media_type: "image/gif", data: DOT }
        : { kind: "not_shown", why: "too_large" },
    );
  }

  /** 别处改了稿件。 */
  elsewhere(changes: EditChange[], tell = false): void {
    const intent = crypto.randomUUID() as IntentId;
    this.#step(intent, this.#changed(changes));
    if (tell) {
      const version = this.kept.version as never;
      const value = { book: BOOK as never, area: "text" as const, version };
      this.event({ kind: "data_changed", value });
    }
  }

  override connect(
    onFrame: (frame: Uint8Array) => void,
    onCloseAsked: () => void,
  ): Promise<void> {
    this.#down = false;
    return super.connect(
      (frame) => onFrame(this.#stamped(frame)),
      onCloseAsked,
    );
  }

  /** 断开以后、接上以前，和真的壳一样，送不出去。 */
  override disconnect(): void {
    this.#down = true;
    super.disconnect();
  }

  override async send(frame: Uint8Array): Promise<void> {
    if (this.#down) {
      throw failure(
        { code: "SERVICE_INTERRUPTED", reason: { kind: "nothing_written" } },
        { next: "retry", retryable: true },
      );
    }
    await super.send(frame);
  }

  /** 假服务给这几样读的版本号总是 1，换成真的。 */
  #stamped(frame: Uint8Array): Uint8Array {
    if (frame.length === 0) return frame;
    const text = new TextDecoder().decode(frame.subarray(4));
    const message = JSON.parse(text) as ServerMessage;
    if (message.type !== "response") return frame;
    const { outcome } = message;
    if (outcome.status !== "read") return frame;
    const { name } = outcome.data;
    if (!["changes", "find", "outline"].includes(name.split(".")[1]!)) {
      return frame;
    }
    outcome.version = this.kept.version as never;
    return encodeFrame(message as never);
  }

  /** 上一个窗口交过的，收过就不再做。 */
  #again(params: unknown): boolean {
    const { calls, kept } = this;
    const call = calls.find(
      (one) => "params" in one.op && one.op.params === params,
    ) as Extract<Call, { mode: "write" }>;
    if (kept.written.includes(call.write_id)) return true;
    kept.written.push(call.write_id);
    return false;
  }

  #check(base: number): void {
    const { version: current } = this.kept;
    if (base === current) return;
    this.kept.written.pop();
    throw failure(
      {
        code: "EDIT_STALE",
        reason: { kind: "text_changed", base, current } as never,
      },
      { next: "refresh_compare", scope: "window" },
    );
  }

  #changed(changes: EditChange[]): Shown[] {
    return applyAll(this.kept.all, [changes]).all;
  }

  #step(intent: IntentId, after: Shown[]): void {
    const { done } = this.kept;
    const last = done.at(-1);
    if (last?.intent === intent) last.after = after;
    else done.push({ intent, before: this.kept.all, after });
    this.kept.undone = [];
    this.#put(after);
  }

  #put(all: Shown[]): void {
    this.kept.all = all;
    this.kept.version = Number(this.change("text", BOOK, false).version);
    this.#seen.set(this.kept.version, all);
    sessionStorage.setItem("service", JSON.stringify(this.kept));
  }

  #listed(steps: Step[]) {
    const step = steps.at(-1);
    return step ? { intent: step.intent, kind: "type" as const, at: 0 } : null;
  }

  #found(text: string) {
    return this.kept.all.flatMap((one) =>
      one.cell
        ? []
        : [...one.text.matchAll(new RegExp(text, "g"))].map(({ index }) => ({
            position: {
              paragraph: one.id,
              start: index,
              end: index + text.length,
            },
            before: "",
            text,
            after: "",
          })),
    );
  }
}

/** 一个点。 */
const DOT = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

function paragraph({ part: _, ...one }: Shown): Paragraph {
  return { ...one, chapter: null };
}

const id = (nth: number | string) =>
  `00000000-0000-4000-8000-${`${nth}`.padStart(12, "0")}` as never;

function line(
  nth: number | string,
  text: string,
  rest: Partial<Shown> = {},
): Shown {
  const plain = { part: "body" as Part, level: 0, anchors: [], cell: null };
  return { id: id(nth), text, ...plain, ...rest };
}

const plain = [
  line(0, "头一章", { level: 1 }),
  line(1, "院子里的桂花开了一半。"),
  line(2, "他把信又看了一遍。"),
  line(3, "明天还来吗？"),
  line(4, "第二章", { level: 1 }),
  // 每一遍正好 36 个字：窗口窄一点，一行放不下，就多折出一行。
  ...Array.from({ length: 60 }, (_, nth) =>
    line(
      nth + 5,
      `第${nth}段。河水比去年浅，船要绕到对岸才能靠。灯灭了以后，只剩下钟的声音。`.repeat(
        1 + (nth % 4),
      ),
      { level: nth % 10 === 9 ? 2 : 0 },
    ),
  ),
];

const note = (at: number, nth: string): Anchor => ({
  at,
  what: "note",
  note: id(nth),
});
const picture = (at: number, source: string): Anchor => ({
  at,
  what: "image",
  source,
  original: id("99"),
});
const cell = (row: number, column: number): TableCell => ({
  table: 0,
  rows: 2,
  columns: 2,
  row,
  column,
  row_span: 1,
  column_span: 1,
});

const rich = [
  line(0, "头一章", { level: 1 }),
  line(1, "甲乙", { anchors: [note(1, "71")] }),
  line(2, "图在这里和这里。", {
    anchors: [picture(4, "shown"), picture(7, "large"), note(8, "72")],
  }),
  line(3, "格一", { cell: cell(0, 0) }),
  line(4, "格二", { cell: cell(0, 1) }),
  line(5, "格四", { cell: cell(1, 1) }),
  line(6, "表格后面的一段。"),
  line("71", "头一条注。", { part: "footnote" }),
  line("72", "第二条注。", { part: "footnote" }),
];

const hidden = (at: number, end: number, why: HiddenWhy): Anchor => ({
  at,
  what: "hidden",
  end,
  why,
});

const unseen = [
  line(0, "头一章", { level: 1 }),
  line(1, "看得见藏起来看得见", { anchors: [hidden(3, 6, "hidden")] }),
  line(2, "白字小字零\u200b宽", {
    anchors: [
      hidden(0, 2, "same_colour"),
      hidden(2, 4, "too_small"),
      hidden(5, 6, "zero_width"),
    ],
  }),
  line(3, "格子里的字", {
    cell: cell(0, 0),
    anchors: [hidden(0, 2, "hidden")],
  }),
  line(4, "最后一段。"),
];

declare global {
  interface Window {
    service: Service;
    app: App;
    /** 打开以前先吩咐的。 */
    before?: (service: Service) => void;
  }
}

const starts: Record<string, Shown[]> = { "?rich": rich, "?hidden": unseen };
window.service = new Service(starts[location.search] ?? plain);
window.before?.(window.service);
window.app = mountPage(
  document.querySelector<HTMLElement>("#app")!,
  window.service,
);
