import type { DraftParagraph } from "../../generated/DraftParagraph";
import type { EditChange } from "../../generated/EditChange";
import type { ParagraphId } from "../../generated/ParagraphId";
import type { TextChange } from "../../generated/TextChange";
import { randomId } from "../../transport/id";
import { idsOf, type Shown } from "./document";

// 草稿撞上新的稿件时怎么合。以段为单位，祖先是草稿写下时那一段的文字：只有草稿改了的，接着用；
// 两边改成一样的，算已经存过；两边都改了的不自己挑，交给编辑。

/** 一份没存好的草稿，和它动到的各段改之前的文字。 */
export interface Unsaved {
  readonly changes: readonly EditChange[];
  readonly before: readonly DraftParagraph[];
}

/** 两边都改过、合不了的一处。 */
export interface Conflict {
  readonly paragraph: ParagraphId;
  /** 我这边的哪几项改动。 */
  readonly changes: readonly EditChange[];
  readonly draft: string;
  /** 只能两份都留下：段落对不上了，或者稿件里已经没有那一段。 */
  readonly both: boolean;
  /** 稿件里现在的文字。空的是这一段已经不在了。 */
  saved(now: readonly Shown[]): string | undefined;
  /** 选了用我的，在现在的稿件上要做的改动。 */
  mine(now: readonly Shown[]): EditChange[];
}

export interface Merged {
  /** 每份草稿里还要做的改动，和 `drafts` 一一对应。 */
  readonly changes: EditChange[][];
  readonly conflicts: Conflict[];
}

/** 段落有没有增减、挪动。 */
const isStructural = ({ kind }: EditChange): boolean =>
  kind !== "text" && kind !== "level";

/**
 * 把几份草稿依次合到 `saved` 上。
 *
 * `follow` 是稿件只被自己的撤销这一类动过：接着打的字跟着挪过去，不拿来问编辑。
 */
export function mergeDrafts(
  drafts: readonly Unsaved[],
  saved: readonly Shown[],
  follow = false,
): Merged {
  const now = new Map(saved.map((one) => [one.id, one]));
  /** 草稿动手以前的文字。 */
  const were = new Map<ParagraphId, string>();
  /** 草稿做完以后的文字，按先后；删掉的没有。 */
  const mine: { id: ParagraphId; text: string }[] = [];
  const created = new Set<ParagraphId>();
  const groups = new Groups();

  const text = (id: ParagraphId) => mine.find((one) => one.id === id);
  const drop = (id: ParagraphId): void => {
    const nth = mine.findIndex((one) => one.id === id);
    if (nth >= 0) mine.splice(nth, 1);
  };
  const add = (id: ParagraphId, words: string, nth: number): void => {
    created.add(id);
    mine.splice(nth, 0, { id, text: words });
  };
  const nthOf = (id: ParagraphId | null) =>
    mine.findIndex((one) => one.id === id);

  for (const { changes, before } of drafts) {
    for (const { id, text } of before) {
      if (were.has(id) || created.has(id)) continue;
      were.set(id, text);
      mine.push({ id, text });
    }
    for (const change of changes) {
      switch (change.kind) {
        case "text": {
          const one = text(change.paragraph);
          if (one) one.text = replaced(one.text, change);
          break;
        }
        case "split": {
          const one = text(change.paragraph);
          if (!one) break;
          const halves = [
            one.text.slice(0, change.at),
            one.text.slice(change.at),
          ];
          const front = change.kept === "front";
          one.text = halves[front ? 0 : 1]!;
          const nth = nthOf(change.paragraph) + (front ? 1 : 0);
          add(change.new, halves[front ? 1 : 0]!, nth);
          break;
        }
        case "merge": {
          const [front, rear] = [text(change.front), text(change.rear)];
          if (!front || !rear) break;
          const whole = front.text + rear.text;
          drop(change.kept === "front" ? change.rear : change.front);
          (change.kept === "front" ? front : rear).text = whole;
          break;
        }
        case "insert": {
          const { after, paragraphs } = change;
          const nth = nthOf(after);
          let at = nth < 0 ? mine.length : nth + 1;
          for (const one of paragraphs) add(one.id, one.text, at++);
          if (after && created.has(after))
            groups.join(after, paragraphs[0]!.id);
          break;
        }
        case "remove":
          drop(change.paragraph);
          break;
      }
    }
    // 动了段落的一份，要么整份用上，要么整份交给编辑。
    if (changes.some(isStructural)) {
      const [first, ...rest] = changes.flatMap(idsOf);
      for (const one of rest) groups.join(first!, one);
    }
  }

  const all = drafts.flatMap(({ changes }, nth) =>
    changes.map((change) => ({ change, nth })),
  );
  const clusters = new Map<ParagraphId, typeof all>();
  for (const one of all) {
    const key = groups.of(idsOf(one.change)[0]!);
    clusters.set(key, [...(clusters.get(key) ?? []), one]);
  }
  const kept = new Map<EditChange, EditChange[]>();
  const conflicts: Conflict[] = [];
  for (const cluster of clusters.values()) {
    const changes = cluster.map(({ change }) => change);
    const ids = [...new Set(changes.flatMap(idsOf))];
    const levels = changes.filter(
      (one) =>
        one.kind === "level" &&
        now.has(one.paragraph) &&
        now.get(one.paragraph)!.level !== one.level,
    );
    const keep = (these: EditChange[]): void => {
      for (const one of these) kept.set(one, [one]);
    };
    if (ids.every((id) => text(id)?.text === now.get(id)?.text)) {
      // 两边一样：多半是上次已经存进去了，只是没有收到回执。
      keep(levels);
      continue;
    }
    if (changes.every(({ kind }) => kind === "level")) {
      keep(levels);
      continue;
    }
    if (fits(changes, ids, were, saved, now)) {
      keep(changes);
      continue;
    }
    const words = changes.filter((one) => one.kind === "text");
    const [paragraph] = ids;
    const there = now.get(paragraph!);
    if (!changes.some(isStructural)) {
      keep(levels);
      if (there && follow) {
        const moved = slide(words, were.get(paragraph!)!, there.text);
        words.forEach((one, nth) => kept.set(one, moved[nth]!));
        continue;
      }
    }
    conflicts.push(conflictOf(ids, mine, changes, saved));
  }
  return {
    changes: drafts.map(({ changes }) =>
      changes.flatMap((change) => kept.get(change) ?? []),
    ),
    conflicts,
  };
}

/** 草稿依据的那几段，稿件里都没有动过，做得上去。 */
function fits(
  changes: readonly EditChange[],
  ids: readonly ParagraphId[],
  were: ReadonlyMap<ParagraphId, string>,
  saved: readonly Shown[],
  now: ReadonlyMap<ParagraphId, Shown>,
): boolean {
  const same = ids.every((id) => now.get(id)?.text === were.get(id));
  if (!same) return false;
  const gone = new Set(
    changes.flatMap((one) => (one.kind === "remove" ? [one.paragraph] : [])),
  );
  const added = new Set(changes.flatMap(createdBy));
  return changes.every((change) => {
    if (change.kind === "insert") {
      const { after } = change;
      return after === null || added.has(after) || now.has(after);
    }
    if (change.kind !== "merge") return true;
    const { front, rear } = change;
    if (added.has(front) || added.has(rear)) return true;
    // 中间不能有别处新加的段。
    const [from, to] = [front, rear].map((id) =>
      saved.findIndex((one) => one.id === id),
    ) as [number, number];
    return (
      from < to && saved.slice(from + 1, to).every((one) => gone.has(one.id))
    );
  });
}

function conflictOf(
  ids: readonly ParagraphId[],
  mine: readonly { id: ParagraphId; text: string }[],
  changes: readonly EditChange[],
  saved: readonly Shown[],
): Conflict {
  const ours = mine.filter(({ id }) => ids.includes(id));
  const theirs = (now: readonly Shown[]) =>
    now.filter(({ id }) => ids.includes(id));
  const lines = (all: readonly { text: string }[]) =>
    all.map(({ text }) => text).join("\n");
  const draft = lines(ours);
  const both = changes.some(isStructural) || theirs(saved).length === 0;
  return {
    paragraph: ids[0]!,
    changes,
    draft,
    both,
    saved: (now) => {
      const found = theirs(now);
      return found.length > 0 ? lines(found) : undefined;
    },
    mine: (now) => {
      const found = theirs(now);
      if (!both && found.length > 0) {
        const [{ id: paragraph, text }] = found as [Shown];
        const change = difference(text, draft);
        const same = change.start === change.end && !change.text;
        return same ? [] : [{ kind: "text", paragraph, ...change }];
      }
      // 不替编辑拼：把我的几段放在它们后面，两份都在稿件里。
      const last =
        found.at(-1) ?? now.filter(({ part }) => part === "body").at(-1);
      const paragraphs = ours
        .filter(({ text }) => text.trim())
        .map(({ text }) => ({ id: randomId<ParagraphId>(), text, level: 0 }));
      if (paragraphs.length === 0) return [];
      return [{ kind: "insert", after: last?.id ?? null, paragraphs }];
    },
  };
}

function createdBy(change: EditChange): ParagraphId[] {
  if (change.kind === "split") return [change.new];
  if (change.kind !== "insert") return [];
  return change.paragraphs.map(({ id }) => id);
}

const replaced = (
  words: string,
  { start, end, text }: Pick<TextChange, "start" | "end" | "text">,
): string => words.slice(0, start) + text + words.slice(end);

/** 从 `old` 到 `now`，中间换掉的那一截。不切开代理对。 */
export function difference(
  old: string,
  now: string,
): Omit<TextChange, "paragraph"> {
  const most = Math.min(old.length, now.length);
  let start = 0;
  while (start < most && old[start] === now[start]) start += 1;
  if (isHigh(old, start - 1)) start -= 1;
  let same = 0;
  while (
    same < most - start &&
    old[old.length - 1 - same] === now[now.length - 1 - same]
  ) {
    same += 1;
  }
  if (same > 0 && isLow(old, old.length - same)) same -= 1;
  const text = now.slice(start, now.length - same);
  return { start, end: old.length - same, text };
}

const isHigh = (text: string, at: number): boolean =>
  /[\ud800-\udbff]/.test(text[at] ?? "");
const isLow = (text: string, at: number): boolean =>
  /[\udc00-\udfff]/.test(text[at] ?? "");

/**
 * 照 `was` 改的几处，挪到已经变成 `now` 的那一段上。自己打的字都在，对方加的字也都在；
 * 正好打在对方换掉的字里的，放在换上的字后面。每一处可能变成一处或两处。
 */
export function slide(
  edits: readonly TextChange[],
  was: string,
  now: string,
): EditChange[][] {
  const theirs = difference(was, now);
  /** 对方换掉的那一截，在我这边现在的文字里从哪到哪；在对方那边有多长。 */
  let { start, end } = theirs;
  let length = theirs.text.length;
  return edits.map((edit) => {
    const { paragraph, text } = edit;
    const across = (at: number) => at - end + start + length;
    const done: EditChange[] = [];
    const put = (from: number, to: number, text: string): void => {
      if (from < to || text) {
        done.push({ kind: "text", paragraph, start: from, end: to, text });
      }
    };
    const by = text.length + edit.start - edit.end;
    if (edit.end <= start) {
      put(edit.start, edit.end, text);
      start += by;
      end += by;
    } else if (edit.start >= end) {
      put(across(edit.start), across(edit.end), text);
    } else {
      // 碰到了：只删自己看得见的字，后面的先删，前面的位置才不变。
      if (edit.end > end) put(start + length, across(edit.end), "");
      const left = Math.max(0, start - edit.start);
      if (edit.start < start) {
        put(edit.start, start, "");
      }
      const at = start - left + length;
      put(at, at, text);
      start -= left;
      length += text.length;
      end = Math.max(end, edit.end) + by;
      end = Math.max(end, start);
    }
    return done;
  });
}

/** 哪些段要一起处理。 */
class Groups {
  readonly #under = new Map<ParagraphId, ParagraphId>();

  of(id: ParagraphId): ParagraphId {
    const under = this.#under.get(id);
    return under === undefined ? id : this.of(under);
  }

  join(one: ParagraphId, other: ParagraphId): void {
    const [a, b] = [this.of(one), this.of(other)];
    if (a !== b) this.#under.set(b, a);
  }
}
