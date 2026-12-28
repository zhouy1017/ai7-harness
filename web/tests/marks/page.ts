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
  /** 原处在第 `nth` 段后面、页面上没有的一段。 */
  gone?: boolean;
};

type Held = Mark & {
  unreviewed: boolean;
  /** 转成批注以前的改法，和里头原件看不见的几处。 */
  aside?: Pick<Mark, "replacement" | "hidden">;
};

class Service extends FakeService {
  marks: Held[] = [];
  /** 收到过的处置和改动，按先后。 */
  readonly changed: ChangeMarks[] = [];
  readonly added: unknown[] = [];
  /** 计数一律读不出来。地址带 `?broken` 时从一开始就是。 */
  countsBroken = location.search === "?broken";
  /** 按条件列整部稿件时一律读不出来。 */
  matchingBroken = false;
  /** 处置和改动一律说别处动过了。 */
  refused = false;
  /** 正文每一版的样子，答“改了哪几段”用。 */
  readonly #seen = new Map<number, string[]>();
  #found: MarkCounts | undefined;
  #nextId = 1;
  #order = new Map<string, number>();

  constructor() {
    super([madeUpBook(BOOK, "样稿", texts)]);
    this.paragraphs.forEach((one, nth) => this.#order.set(one.id, nth));
    // 带 `?table` 的，最后两段是一张表格。
    if (location.search === "?table") {
      this.paragraphs.slice(-2).forEach((one, column) => {
        one.cell = {
          table: 0,
          rows: 1,
          columns: 2,
          row: 0,
          column,
          row_span: 1,
          column_span: 1,
        };
      });
    }
    this.#remember();
    this.on("manuscript.changes", ({ since }) => {
      const old = this.#seen.get(since);
      if (!old) return { kind: "everything" as const };
      const changed = this.paragraphs.flatMap((paragraph, nth) =>
        paragraph.text === old[nth]
          ? []
          : [
              {
                part: "body" as const,
                after: this.paragraphs[nth - 1]?.id ?? null,
                paragraph: structuredClone(paragraph),
              },
            ],
      );
      return { kind: "some" as const, removed: [], changed };
    });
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
      this.#wrote();
      if (moved) this.change("marks", BOOK);
    });
    this.on("marks.counts", () => {
      if (!this.countsBroken) return this.#counts();
      broken();
    });
    this.on("marks.page", ({ which, after }) => {
      if (which.by === "matching" && this.matchingBroken) broken();
      // 按段取的走索引，花的时间只看这几段有几条。整段删掉的，跟着前面那一段一起答，只答还没办的。
      const index = which.by === "paragraphs" ? this.#index() : undefined;
      const among =
        which.by === "paragraphs"
          ? which.paragraphs.flatMap((id) => [
              ...(index!.get(id) ?? []),
              ...(index!.get(`gone-${this.#order.get(id)}`) ?? []).filter(
                ({ state }) => state === "open",
              ),
            ])
          : this.marks;
      const found = among.filter((one) => {
        switch (which.by) {
          case "paragraphs":
            return !one.unreviewed;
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
        items: found.slice(skip, skip + 50).map((one) => this.#shown(one)),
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
      return past ? this.#counted(past) : null;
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
      this.#found = undefined;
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
            ? {
                id: asked.bundle,
                place: nth + 1,
                size: asked.marks.length,
                written: 0,
              }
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
    this.#found = undefined;
    const ids = seeds.map(({ nth, quote, unreviewed = false, ...seed }) => {
      const { gone, ...rest } = seed;
      const one = this.paragraphs[nth]!;
      const start = one.text.indexOf(quote);
      const paragraph = gone ? (`gone-${nth}` as typeof one.id) : one.id;
      if (gone) this.#order.set(paragraph, nth + 0.5);
      const mark: Held = {
        ...this.#blank(),
        position: { paragraph, start, end: start + quote.length },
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

  /** 读出去的样子：整段删掉的，报在前面那一段的末尾。 */
  #shown(one: Held): Mark {
    const { position } = one;
    if (!position.paragraph.startsWith("gone-")) return this.#counted(one);
    const nth = Math.floor(this.#order.get(position.paragraph)!);
    const { id, text } = this.paragraphs[nth]!;
    const at = { paragraph: id, start: text.length, end: text.length };
    return { ...this.#counted(one), position: at };
  }

  /** 一组里已经写进稿件的有几条，读的时候数。 */
  #counted({ aside: _, unreviewed: __, ...one }: Held): Mark {
    const mark: Mark = structuredClone(one);
    if (mark.bundle) {
      mark.bundle.written = this.#group(one).filter(applied).length;
    }
    return mark;
  }

  #group(mark: Mark): Held[] {
    const { bundle } = mark;
    if (!bundle) return this.marks.filter(({ id }) => id === mark.id);
    return this.marks.filter((one) => one.bundle?.id === bundle.id);
  }

  #indexed: { of: Held[]; size: number; by: Map<string, Held[]> } | undefined;

  #index(): Map<string, Held[]> {
    const { marks } = this;
    const known = this.#indexed;
    if (known?.of === marks && known.size === marks.length) return known.by;
    const by = new Map<string, Held[]>();
    for (const one of marks) {
      const list = by.get(one.position.paragraph);
      if (list) list.push(one);
      else by.set(one.position.paragraph, [one]);
    }
    this.#indexed = { of: marks, size: marks.length, by };
    return by;
  }

  #remember(): void {
    const texts = this.paragraphs.map((one) => one.text);
    this.#seen.set(this.version("text", BOOK), texts);
  }

  /** 这次写改了正文：涨一版。一次写改了几段也只涨一版。 */
  #wrote(): void {
    this.change("text", BOOK, false);
    this.#remember();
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
    const { name } = outcome.data;
    if (name === "manuscript.changes") {
      outcome.version = this.version("text", BOOK) as never;
    } else if (name.startsWith("marks.")) {
      outcome.version = this.version("marks", BOOK) as never;
    } else return frame;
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
    if (this.#found) return this.#found;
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
    const marks = [...all.values()];
    this.#found = { marks, unplaced, conflicts, unreviewed };
    return this.#found;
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
    // 只走这一段的：假服务花的时间也记在页面头上。
    for (const one of this.#index().get(paragraph) ?? []) {
      const at = one.position;
      if (start >= at.end) continue;
      if (end <= at.start) {
        const by = length + start - end;
        one.position = { ...at, start: at.start + by, end: at.end + by };
      } else {
        one.placed = false;
        this.#found = undefined;
      }
      moved = true;
    }
    return moved;
  }

  /** 真服务一条不行就整批不做，所以先都看过。 */
  #allowed({ base, changes }: ChangeMarks): void {
    const stale = () =>
      failure(
        {
          code: "EDIT_STALE",
          reason: { kind: "marks_changed", base, current: base } as never,
        },
        { next: "refresh_compare", scope: "window" },
      );
    const unseen = () =>
      failure({ code: "MARK_REFUSED", reason: { kind: "hidden_text" } });
    for (const change of changes) {
      const mark = this.marks.find(({ id }) => id === change.mark)!;
      const group = this.#group(mark);
      if (change.kind === "decide" && change.state === "accepted") {
        if (new Set(group.map(({ state }) => state)).size > 1) throw stale();
        if (group.some((one) => !applied(one) && one.hidden)) throw unseen();
      }
      if (change.kind === "rewrite") {
        const old = mark.hidden ? mark : mark.aside;
        const { replacement: words } = change;
        if (old?.hidden && words !== null && words !== old.replacement) {
          throw unseen();
        }
      }
    }
  }

  #change(asked: ChangeMarks): void {
    if (this.refused) this.#check(-1, "marks");
    this.#check(asked.base, "marks");
    this.#check(asked.text, "text");
    this.#allowed(asked);
    this.changed.push(asked);
    this.#found = undefined;
    let wrote = false;
    for (const change of asked.changes) {
      const mark = this.marks.find(({ id }) => id === change.mark)!;
      const group = this.#group(mark);
      switch (change.kind) {
        case "decide":
          for (const one of group) {
            // 没有点到的，写进了稿件就留着。
            if (one !== mark && applied(one)) continue;
            if (one.state === change.state) continue;
            one.state = change.state;
            one.returned = null;
            if (change.state !== "accepted") continue;
            const at = one.position;
            // 改过的字只套给点的那一条，同组别的照原来的改法。
            const own = one === mark ? change.applied : null;
            const text = own ?? one.replacement!;
            const paragraph = this.#paragraph(at.paragraph);
            paragraph.text =
              paragraph.text.slice(0, at.start) +
              text +
              paragraph.text.slice(at.end);
            this.#follow(at.paragraph, at.start, at.end, text.length);
            wrote = true;
          }
          break;
        case "reply":
          mark.replies += 1;
          break;
        case "rewrite":
          for (const one of group) {
            const { replacement, hidden, aside } = one;
            if (one.kind === "suggestion" && change.to === "comment") {
              one.aside = { replacement, ...(hidden && { hidden }) };
              delete one.hidden;
            } else if (one.kind === "comment" && change.to === "suggestion") {
              delete one.aside;
              if (aside?.hidden) one.hidden = aside.hidden;
            }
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
    if (wrote) this.#wrote();
    this.change("marks", BOOK);
  }
}

const applied = (one: Mark): boolean =>
  one.kind === "suggestion" && one.state === "accepted";

function broken(): never {
  throw failure(
    { code: "STORAGE_FAILED", reason: { kind: "nothing_written" } },
    { next: "retry", retryable: true },
  );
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
