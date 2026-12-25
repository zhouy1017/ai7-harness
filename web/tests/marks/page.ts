// 正式的整个界面，配一个会处理标记请求的假服务。稿件和标记全是自拟的。不进产品。
//
// 处置和改动在这里只做到页面看得出的程度，规则本身由 `tests/fast/marks/` 对着真服务验。

import type { ChangeMarks } from "../../src/generated/ChangeMarks";
import type { ClientMessage } from "../../src/generated/ClientMessage";
import type { Mark } from "../../src/generated/Mark";
import type { MarkCounts } from "../../src/generated/MarkCounts";
import type { MarkFilter } from "../../src/generated/MarkFilter";
import type { MarkSource } from "../../src/generated/MarkSource";
import type { ServerMessage } from "../../src/generated/ServerMessage";
import type { App } from "../../src/shell/app";
import { mountPage } from "../../src/shell/page";
import { encodeFrame } from "../../src/transport/frame";
import { FakeService, failure, madeUpBook } from "../support/fakeService";

const BOOK = "book";
export const PARAGRAPHS = 300;

const texts = Array.from(
  { length: PARAGRAPHS },
  (_, nth) => `第${nth}段。院子里的桂花开了一半，他把信又看了一遍。`,
);

export type Seed = Partial<Mark> & {
  nth: number;
  quote: string;
  unreviewed?: boolean;
};

type Held = Mark & { unreviewed: boolean };

class Service extends FakeService {
  marks: Held[] = [];
  /** 收到过的处置和改动，按先后。 */
  readonly changed: ChangeMarks[] = [];
  readonly added: unknown[] = [];
  /** 计数一律读不出来。地址带 `?broken` 时从一开始就是。 */
  countsBroken = location.search === "?broken";
  #nextId = 1;
  #order = new Map<string, number>();

  constructor() {
    super([madeUpBook(BOOK, "样稿", texts)]);
    this.paragraphs.forEach((one, nth) => this.#order.set(one.id, nth));
    this.on("manuscript.commit_edit", (edit) => {
      this.#check(edit.base, "text");
      let moved = false;
      for (const change of edit.changes) {
        if (change.kind !== "text") continue;
        const one = this.#paragraph(change.paragraph);
        const { start, end, text } = change;
        one.text = one.text.slice(0, start) + text + one.text.slice(end);
        moved =
          this.#follow(change.paragraph, start, end, text.length) || moved;
      }
      this.change("text", BOOK, false);
      if (moved) this.change("marks", BOOK);
    });
    this.on("marks.counts", () => {
      if (!this.countsBroken) return this.#counts();
      throw failure(
        { code: "STORAGE_FAILED", reason: { kind: "nothing_written" } },
        { next: "retry", retryable: true },
      );
    });
    this.on("marks.page", ({ which, after }) => {
      const found = this.marks.filter((one) => {
        switch (which.by) {
          case "paragraphs":
            return (
              !one.unreviewed &&
              which.paragraphs.includes(one.position.paragraph)
            );
          case "matching":
            return !one.unreviewed && matches(one, which.filter);
          case "unplaced":
            return (
              !one.unreviewed &&
              !one.placed &&
              !one.conflict &&
              one.state === "open"
            );
          case "conflicts":
            return !!one.conflict && one.state === "open";
          case "unreviewed":
            return one.unreviewed;
        }
      });
      this.#sort(found);
      const skip = Number(after ?? 0);
      const next = skip + 50 < found.length ? `${skip + 50}` : null;
      return {
        items: structuredClone(found.slice(skip, skip + 50)),
        unreadable: [],
        next: next as never,
      };
    });
    this.on("marks.next", ({ filter, from, backwards }) => {
      const found = this.marks.filter(
        (one) => !one.unreviewed && matches(one, filter),
      );
      this.#sort(found);
      if (backwards) found.reverse();
      const here = this.#order.get(from.paragraph)!;
      const past = found.find((one) => {
        const nth = this.#order.get(one.position.paragraph)!;
        const by = nth - here || one.position.start - from.start;
        return backwards ? by < 0 : by > 0;
      });
      return past ? structuredClone(past) : null;
    });
    this.on("marks.replies", () => ({
      items: [],
      unreadable: [],
      next: null,
    }));
    this.on("marks.decisions", () => ({
      items: [],
      unreadable: [],
      next: null,
    }));
    this.on("marks.change", (asked) => this.#change(asked));
    this.on("marks.add", (asked) => {
      this.#check(asked.text, "text");
      this.added.push(asked);
      asked.marks.forEach((one, nth) => {
        const { paragraph, start, end } = one.position;
        this.marks.push({
          ...this.#blank(),
          id: one.id,
          kind: one.kind,
          position: one.position,
          quote: this.#paragraph(paragraph).text.slice(start, end),
          replacement: one.replacement,
          body: one.body,
          bundle: asked.bundle
            ? { id: asked.bundle, place: nth + 1, size: asked.marks.length }
            : null,
        });
      });
      this.change("marks", BOOK);
    });
  }

  get paragraphs() {
    return this.books[0]!.paragraphs;
  }

  /** 放几条标记进去，告诉页面。返回它们的号。 */
  put(seeds: Seed[]): string[] {
    const ids = seeds.map(({ nth, quote, unreviewed = false, ...rest }) => {
      const one = this.paragraphs[nth]!;
      const start = one.text.indexOf(quote);
      const mark: Held = {
        ...this.#blank(),
        position: { paragraph: one.id, start, end: start + quote.length },
        quote,
        unreviewed,
        ...rest,
      };
      this.marks.push(mark);
      return mark.id;
    });
    this.change("marks", BOOK);
    return ids;
  }

  override connect(
    onFrame: (frame: Uint8Array) => void,
    onCloseAsked: () => void,
  ): Promise<void> {
    return super.connect(
      (frame) => onFrame(this.#stamped(frame)),
      onCloseAsked,
    );
  }

  override send(frame: Uint8Array): Promise<void> {
    const text = new TextDecoder().decode(frame.subarray(4));
    const message = JSON.parse(text) as ClientMessage;
    // 假服务给标记的读版本号总是 1，手里的版本不能让它拿去比。
    if (message.type === "request" && message.call.mode === "read") {
      if (message.call.op.name.startsWith("marks.")) {
        message.call.known = null as never;
        return super.send(encodeFrame(message));
      }
    }
    return super.send(frame);
  }

  #stamped(frame: Uint8Array): Uint8Array {
    if (frame.length === 0) return frame;
    const text = new TextDecoder().decode(frame.subarray(4));
    const message = JSON.parse(text) as ServerMessage;
    if (message.type !== "response") return frame;
    const { outcome } = message;
    if (outcome.status !== "read") return frame;
    if (!outcome.data.name.startsWith("marks.")) return frame;
    outcome.version = this.version("marks", BOOK) as never;
    return encodeFrame(message as never);
  }

  #blank(): Held {
    const id = `00000000-0000-4000-9000-${`${this.#nextId++}`.padStart(12, "0")}`;
    return {
      id: id as never,
      kind: "comment",
      position: { paragraph: "" as never, start: 0, end: 0 },
      placed: true,
      conflict: null,
      quote: "",
      replacement: null,
      body: "样例批注",
      state: "open",
      source: { from: "editor" } as MarkSource,
      finding: null,
      round: null,
      bundle: null,
      returned: null,
      replies: 0,
      created_at: 0,
      unreviewed: false,
    };
  }

  #paragraph(id: string) {
    return this.paragraphs[this.#order.get(id)!]!;
  }

  #sort(marks: Held[]): void {
    const at = (one: Held) => this.#order.get(one.position.paragraph)!;
    marks.sort((a, b) => at(a) - at(b) || a.position.start - b.position.start);
  }

  #counts(): MarkCounts {
    const all = new Map<string, MarkCounts["marks"][number]>();
    let unplaced = 0;
    let conflicts = 0;
    let unreviewed = 0;
    for (const one of this.marks) {
      if (one.unreviewed) {
        unreviewed += 1;
        continue;
      }
      const origin = one.source.from;
      const key = `${one.state} ${one.kind} ${origin}`;
      const known = all.get(key);
      if (known) known.count += 1;
      else
        all.set(key, {
          state: one.state,
          kind: one.kind,
          origin,
          count: 1,
        });
      if (one.state !== "open") continue;
      if (one.conflict) conflicts += 1;
      else if (!one.placed) unplaced += 1;
    }
    return { marks: [...all.values()], unplaced, conflicts, unreviewed };
  }

  #check(base: number, area: "text" | "marks"): void {
    const current = this.version(area, BOOK);
    if (base === current) return;
    throw failure(
      {
        code: "EDIT_STALE",
        reason: { kind: `${area}_changed`, base, current } as never,
      },
      { next: "refresh_compare", scope: "window" },
    );
  }

  /** 改了字，这一段里的标记跟着挪；碰到了的标成位置待确认。 */
  #follow(paragraph: string, start: number, end: number, length: number) {
    let moved = false;
    for (const one of this.marks) {
      const at = one.position;
      if (at.paragraph !== paragraph || start >= at.end) continue;
      if (end <= at.start) {
        const by = length + start - end;
        one.position = { ...at, start: at.start + by, end: at.end + by };
      } else one.placed = false;
      moved = true;
    }
    return moved;
  }

  #change(asked: ChangeMarks): void {
    this.#check(asked.base, "marks");
    this.#check(asked.text, "text");
    this.changed.push(asked);
    for (const change of asked.changes) {
      const mark = this.marks.find(({ id }) => id === change.mark)!;
      const group = mark.bundle
        ? this.marks.filter((one) => one.bundle?.id === mark.bundle!.id)
        : [mark];
      switch (change.kind) {
        case "decide":
          for (const one of group) {
            if (one.state === change.state) continue;
            one.state = change.state;
            if (change.state !== "accepted") continue;
            const at = one.position;
            const text = change.applied ?? one.replacement!;
            const paragraph = this.#paragraph(at.paragraph);
            paragraph.text =
              paragraph.text.slice(0, at.start) +
              text +
              paragraph.text.slice(at.end);
            this.#follow(at.paragraph, at.start, at.end, text.length);
            this.change("text", BOOK, false);
          }
          break;
        case "reply":
          mark.replies += 1;
          break;
        case "rewrite":
          for (const one of group) {
            one.kind = change.to;
            one.replacement = change.replacement;
            one.body = change.body;
          }
          break;
        case "place":
          mark.position = change.position;
          mark.placed = true;
          mark.conflict = null;
          break;
        case "remove":
          this.marks = this.marks.filter((one) => !group.includes(one));
          break;
      }
    }
    this.change("marks", BOOK);
  }
}

function matches(one: Mark, { states, kinds, origins }: MarkFilter): boolean {
  return (
    (states.length === 0 || states.includes(one.state)) &&
    (kinds.length === 0 || kinds.includes(one.kind)) &&
    (origins.length === 0 || origins.includes(one.source.from))
  );
}

declare global {
  interface Window {
    marksService: Service;
    app: App;
  }
}

window.marksService = new Service();
window.app = mountPage(
  document.querySelector<HTMLElement>("#app")!,
  window.marksService,
);
