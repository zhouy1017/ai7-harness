// 正式的整个界面，配一个会存版、比较、恢复、返回、删稿次的假服务。书有两本，头一本有两稿。不进产品。
//
// 恢复怎样算对，由服务那边的测试管（`tests/fast/versions`）；这里只管界面照协议说话。

import type { Mark } from "../../src/generated/Mark";
import type { Paragraph } from "../../src/generated/Paragraph";
import type { ParagraphDifference } from "../../src/generated/ParagraphDifference";
import type { RestoreBasis } from "../../src/generated/RestoreBasis";
import type { Restored } from "../../src/generated/Restored";
import type { ReturnConflict } from "../../src/generated/ReturnConflict";
import type { RoundId } from "../../src/generated/RoundId";
import type { ServerMessage } from "../../src/generated/ServerMessage";
import type { Version } from "../../src/generated/Version";
import type { VersionId } from "../../src/generated/VersionId";
import type { VersionKind } from "../../src/generated/VersionKind";
import type { VersionSide } from "../../src/generated/VersionSide";
import type { App } from "../../src/shell/app";
import { mountPage } from "../../src/shell/page";
import { encodeFrame } from "../../src/transport/frame";
import { FakeService, failure, madeUpBook } from "../support/fakeService";

const BOOK = "first";
const PAGE = 5;

const id = (nth: number | string) =>
  `00000000-0000-4000-8000-${`${nth}`.padStart(12, "0")}` as never;

interface Kept {
  shown: Version;
  paragraphs: Paragraph[];
}

const line = (nth: number, text: string, level = 0): Paragraph => ({
  id: id(nth),
  text,
  level,
  chapter: level === 1 ? { id: id(`${nth}00`), title: text } : (null as never),
  anchors: [],
  cell: null,
});

const start = [
  line(0, "头一章", 1),
  ...Array.from({ length: 299 }, (_, nth) =>
    line(nth + 1, `第${nth + 1}段。河水比去年浅，船要绕到对岸才能靠。`),
  ),
  line(300, "第二章", 1),
  line(301, "他把信又看了一遍。"),
];

const MARKED = {
  state: "open",
  kind: "suggestion",
  origin: "editor",
} as const;

/** 带 `?marks` 的，第 2 段有一条修改建议。 */
const suggestion: Mark = {
  id: id("d1"),
  kind: "suggestion",
  position: { paragraph: id(2), start: 4, end: 6 },
  placed: true,
  conflict: null,
  quote: "河水",
  replacement: "江水",
  body: null,
  state: "open",
  source: { from: "editor" } as Mark["source"],
  finding: null,
  round: null,
  bundle: null,
  returned: null,
  replies: 0,
  created_at: 0,
};

class Service extends FakeService {
  readonly rounds = [id("r1"), id("r2")] as RoundId[];
  readonly versions: Kept[] = [];
  readonly restores: (Restored & { kept: VersionId })[] = [];
  /** 预览时要说的那几个数。 */
  counts = { reopened: 0, edited: 0, unplaced: 0 };
  conflicts: ReturnConflict[] = [];

  constructor() {
    super([
      madeUpBook(BOOK, "桂花巷", []),
      madeUpBook("second", "渡口", ["渡口的灯还亮着。"]),
    ]);
    this.books[0]!.paragraphs = structuredClone(start);
    this.books[0]!.summary.paragraphs = start.length;
    this.keep("received", "收到第 1 稿", this.rounds[0]!, [
      line(1, "旧稿的一段。"),
    ]);
    this.keep("received", "收到第 2 稿", this.rounds[1]!);
    this.#answer();
  }

  get now(): Paragraph[] {
    return this.books[0]!.paragraphs;
  }

  get basis(): RestoreBasis {
    return {
      round: this.rounds.at(-1) ?? null,
      text: this.version("text", BOOK) as never,
      marks: this.version("marks", BOOK) as never,
      versions: this.version("versions", BOOK) as never,
      last_decision: 0,
    };
  }

  keep(
    kind: VersionKind,
    name: string,
    round = this.rounds.at(-1)!,
    paragraphs = this.now,
  ): VersionId {
    const nth = this.versions.length + 1;
    this.versions.push({
      shown: {
        id: id(`e${nth}`),
        kind,
        name,
        note: null,
        round,
        is_final: false,
        characters: paragraphs.reduce((all, one) => all + one.text.length, 0),
        paragraphs: paragraphs.length,
        created_at: 1_760_000_000 + nth * 60,
      },
      paragraphs: structuredClone(paragraphs),
    });
    return id(`e${nth}`);
  }

  /** 别处改了一段。 */
  elsewhere(nth: number, text: string): void {
    this.now.find((one) => one.id === id(nth))!.text = text;
    this.change("text", BOOK);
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

  /** 假服务给这几样读的版本号总是 1，换成真的。 */
  #stamped(frame: Uint8Array): Uint8Array {
    if (frame.length === 0) return frame;
    const text = new TextDecoder().decode(frame.subarray(4));
    const message = JSON.parse(text) as ServerMessage;
    if (message.type !== "response") return frame;
    const { outcome } = message;
    if (outcome.status !== "read") return frame;
    const { name } = outcome.data;
    const versions = ["versions.list", "versions.rounds", "versions.restores"];
    if (!versions.includes(name) && name !== "manuscript.changes") return frame;
    const area = versions.includes(name) ? "versions" : "text";
    outcome.version = (this.version(area, BOOK) +
      1000 * +(area === "versions")) as never;
    return encodeFrame(message as never);
  }

  #answer(): void {
    this.on("manuscript.changes", () => ({ kind: "everything" as const }));
    if (location.search === "?marks") this.#answerMarks();
    if (location.search === "?notes") this.#answerNotes();
    this.on("manuscript.outline", () => {
      const heads = this.now.filter(({ level }) => level > 0);
      const items = heads.map(({ id: paragraph, text, level }) => ({
        ...{ paragraph, title: text, level, characters: text.length },
        chapter: null,
      }));
      return page(items as never[], null) as never;
    });
    this.on("manuscript.find", ({ find, after }) => {
      const all = this.now.flatMap((one) =>
        one.text.split(find.text).flatMap((_, nth, parts) => {
          if (nth === 0) return [];
          const start = parts.slice(0, nth).join(find.text).length;
          const end = start + find.text.length;
          const position = { paragraph: one.id, start, end };
          return [{ position, before: "", text: find.text, after: "" }];
        }),
      );
      return { total: all.length, page: page(all, after, 200) } as never;
    });
    this.on("versions.rounds", () => ({
      items: this.rounds.map((round, nth) => ({
        id: round,
        number: nth + 1,
        name: null,
        version: this.versions[nth]!.shown.id,
        source: { id: id(`f${nth}`), name: `桂花巷${nth + 1}.docx` },
        received_at: 1_760_000_000,
      })),
      unreadable: [],
      next: null,
    }));
    this.on("versions.list", ({ round, after }) => {
      const all = this.versions
        .map(({ shown }) => shown)
        .filter((one) => !round || one.round === round)
        .reverse();
      return page(all, after);
    });
    this.on("versions.text", ({ version, after }) =>
      page(this.#kept(version).paragraphs, after, 200),
    );
    this.on("versions.restores", () =>
      this.restores.map(({ kept: _, ...one }) => one).reverse(),
    );
    this.on("versions.save", ({ base, text, name }) => {
      this.#same(
        base,
        this.version("versions", BOOK) + 1000,
        "versions_changed",
      );
      this.#same(text, this.version("text", BOOK), "text_changed");
      this.keep("milestone", name);
      this.change("versions", BOOK);
    });
    this.on("versions.restore_preview", ({ version }) => ({
      basis: this.basis,
      paragraphs: different(this.now, this.#kept(version).paragraphs),
      ...this.counts,
    }));
    this.on("versions.restore", ({ version, restore, basis }) => {
      this.#unchanged(basis);
      const kept = this.keep("before_restore", "恢复以前");
      this.#put(this.#kept(version).paragraphs);
      this.restores.push({ restore, version, kept, at: 1_760_009_000 });
    });
    this.on("versions.return_preview", ({ restore }) => {
      const { kept } = this.restores.find((one) => one.restore === restore)!;
      return {
        basis: this.basis,
        paragraphs: different(this.now, this.#kept(kept).paragraphs),
        conflicts: this.conflicts,
      };
    });
    this.on("versions.return", ({ basis }) => {
      this.#unchanged(basis);
      this.keep("before_restore", "恢复以前");
      this.#put(this.#kept(this.restores.pop()!.kept).paragraphs);
    });
    this.on("versions.round_removal", ({ round }) => ({
      back_to: this.versions[0]!.shown.id,
      versions: this.versions.filter((one) => one.shown.round === round).length,
      marks: 4,
      basis: this.basis,
    }));
    this.on("versions.remove_round", ({ round, basis }) => {
      this.#unchanged(basis);
      this.rounds.pop();
      const left = this.versions.filter((one) => one.shown.round !== round);
      this.versions.splice(0, this.versions.length, ...left);
      this.#put(left.at(-1)!.paragraphs);
    });
    this.on("versions.compare", ({ old, new: now }) => {
      const [left, right] = [this.#side(old), this.#side(now)];
      const chapters = right.filter(({ level }) => level === 1);
      return page(
        chapters.map(({ chapter, text }) => {
          const all = differences(
            chapterOf(left, chapter!.id),
            chapterOf(right, chapter!.id),
          );
          const count = (kind: string) =>
            all.filter(({ change }) => change === kind).length;
          return {
            chapter: chapter!.id,
            title: text,
            change: all.some(({ change }) => change !== "same")
              ? ("changed" as const)
              : ("same" as const),
            added: count("added"),
            removed: count("removed"),
            changed: count("changed"),
          };
        }),
        null,
      );
    });
    this.on("versions.compare_chapter", ({ old, new: now, chapter, after }) =>
      page(
        differences(
          chapterOf(this.#side(old), chapter!),
          chapterOf(this.#side(now), chapter!),
        ),
        after,
        200,
      ),
    );
  }

  #answerMarks(): void {
    this.on("marks.counts", () => ({
      marks: [{ ...MARKED, count: 1 }],
      unplaced: 0,
      conflicts: 0,
      unreviewed: 0,
    }));
    this.on("marks.page", () => page([suggestion], null) as never);
    this.on("marks.change", () => this.change("marks", BOOK));
  }

  /** 第 3 段有一条脚注。 */
  #answerNotes(): void {
    this.now[3]!.anchors = [{ at: 3, what: "note", note: id(9001) }];
    const note = line(9001, "头一条注。");
    this.on("manuscript.paragraphs", ({ part, skip }) => {
      const all =
        part === "body" ? this.now : part === "footnote" ? [note] : [];
      return { total: all.length, paragraphs: all.slice(skip, skip + 200) };
    });
  }

  #kept(version: VersionId): Kept {
    return this.versions.find(({ shown }) => shown.id === version)!;
  }

  #side(side: VersionSide): Paragraph[] {
    return side.at === "now" ? this.now : this.#kept(side.version).paragraphs;
  }

  #put(paragraphs: Paragraph[]): void {
    this.books[0]!.paragraphs = structuredClone(paragraphs);
    this.change("text", BOOK);
    this.change("versions", BOOK);
    this.change("marks", BOOK);
  }

  #same(base: number, current: number, kind: string): void {
    if (base === current) return;
    throw failure(
      { code: "EDIT_STALE", reason: { kind, base, current } as never },
      { next: "refresh_compare", scope: "window" },
    );
  }

  #unchanged(seen: RestoreBasis): void {
    const { basis } = this;
    this.#same(seen.text, basis.text, "text_changed");
    this.#same(seen.marks, basis.marks, "marks_changed");
    this.#same(seen.versions, basis.versions, "versions_changed");
  }
}

function page<Item>(all: Item[], after: unknown, size = PAGE) {
  const skip = Number(after ?? 0);
  const next = skip + size < all.length ? `${skip + size}` : null;
  return { items: all.slice(skip, skip + size), unreadable: [], next };
}

function chapterOf(all: Paragraph[], chapter: string): Paragraph[] {
  const from = all.findIndex((one) => one.chapter?.id === chapter);
  if (from < 0) return [];
  const rest = all.slice(from + 1).findIndex((one) => one.chapter);
  return all.slice(from, rest < 0 ? undefined : from + 1 + rest);
}

function differences(
  old: Paragraph[],
  now: Paragraph[],
): ParagraphDifference[] {
  const before = new Map(old.map((one) => [one.id, one]));
  const after = new Set(now.map((one) => one.id));
  const kept = now.map((one): ParagraphDifference => {
    const was = before.get(one.id) ?? null;
    const change = !was ? "added" : was.text === one.text ? "same" : "changed";
    const pieces: ParagraphDifference["pieces"] =
      change === "changed"
        ? [
            { kind: "removed", text: was!.text },
            { kind: "added", text: one.text },
          ]
        : [];
    return { paragraph: one.id, change, old: was, new: one, pieces };
  });
  const gone = old
    .filter((one) => !after.has(one.id))
    .map((one): ParagraphDifference => ({
      paragraph: one.id,
      change: "removed",
      old: one,
      new: null,
      pieces: [],
    }));
  return [...kept, ...gone];
}

const different = (old: Paragraph[], now: Paragraph[]): number =>
  differences(old, now).filter(({ change }) => change !== "same").length;

declare global {
  interface Window {
    book: Service;
    app: App;
    failure: typeof failure;
  }
}

window.failure = failure;
window.book = new Service();
window.app = mountPage(
  document.querySelector<HTMLElement>("#app")!,
  window.book,
);
