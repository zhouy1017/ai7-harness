import type { DraftParagraph } from "../../generated/DraftParagraph";
import type { EditChange } from "../../generated/EditChange";
import type { ParagraphId } from "../../generated/ParagraphId";
import type { TextChange } from "../../generated/TextChange";
import { randomId } from "../../transport/id";
import { applyAll, idsOf, type Shown } from "./document";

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
  /** 每份草稿里还要做的改动，和 `drafts` 一一对应。只合到接不上的那一份为止。 */
  readonly changes: EditChange[][];
  readonly conflicts: Conflict[];
}

/** 全部合好以后的稿件。`merged` 和草稿一一对应，没有改动的是不用再交的。 */
export interface MergedAll {
  readonly all: Shown[];
  readonly merged: Unsaved[];
  readonly conflicts: Conflict[];
}

/**
 * 把几份草稿都合到 `saved` 上。后一份多半接着前一份改；接不上的，是上次没读出前一份就开始写的，
 * 前面的合好以后再合它，不把两份的位置混在一起算。`follow` 见 [`mergeDrafts`]。
 */
export function mergeAll(
  drafts: readonly Unsaved[],
  saved: readonly Shown[],
  follow = false,
): MergedAll {
  let all = [...saved];
  const merged: Unsaved[] = [];
  const conflicts: Conflict[] = [];
  while (merged.length < drafts.length) {
    const some = mergeDrafts(drafts.slice(merged.length), all, follow);
    const done = applyAll(all, some.changes);
    some.changes.forEach((changes, nth) =>
      merged.push({ changes, before: done.befores[nth]! }),
    );
    conflicts.push(...some.conflicts);
    ({ all } = done);
  }
  return { all, merged, conflicts };
}

/** 草稿这边的一段。 */
interface Ours {
  readonly id: ParagraphId;
  text: string;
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
  /** 草稿做完以后的文字，按先后；删掉的不在 `mine` 里。 */
  const ours: Ours[] = [];
  const mine = new Map<ParagraphId, Ours>();
  const created = new Set<ParagraphId>();
  const groups = new Groups();

  const text = (id: ParagraphId) => mine.get(id);
  const drop = (id: ParagraphId) => mine.delete(id);
  const add = (id: ParagraphId, words: string, nth: number): void => {
    created.add(id);
    const one = { id, text: words };
    ours.splice(nth, 0, one);
    mine.set(id, one);
  };
  const nthOf = (id: ParagraphId | null) =>
    ours.findIndex((one) => one.id === id);

  let taken = 0;
  for (const { changes, before } of drafts) {
    const seen = ({ id }: Ours) => were.has(id) || created.has(id);
    const goesOn = before.every(
      (one) => !seen(one) || text(one.id)?.text === one.text,
    );
    if (!goesOn) break;
    taken += 1;
    for (const one of before) {
      if (seen(one)) continue;
      were.set(one.id, one.text);
      const copy = { ...one };
      ours.push(copy);
      mine.set(one.id, copy);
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
          let at = nth < 0 ? ours.length : nth + 1;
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

  const these = drafts.slice(0, taken);
  const clusters = new Map<ParagraphId, EditChange[]>();
  for (const change of these.flatMap(({ changes }) => changes)) {
    const key = groups.of(idsOf(change)[0]!);
    const cluster = clusters.get(key);
    if (cluster) cluster.push(change);
    else clusters.set(key, [change]);
  }
  const kept = new Map<EditChange, EditChange[]>();
  const conflicts: Conflict[] = [];
  for (const changes of clusters.values()) {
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
    const left = ours.filter((one) => mine.get(one.id) === one);
    conflicts.push(conflictOf(ids, left, changes, saved));
  }
  return {
    changes: these.map(({ changes }) =>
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
        const adds = change.start === change.end;
        if (adds && !change.text) return [];
        // 只是加字的，照我原来打在注号哪一边。
        const before_anchors =
          adds &&
          changes.some((one) => one.kind === "text" && one.before_anchors);
        return [{ kind: "text", paragraph, ...change, before_anchors }];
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
): Omit<TextChange, "paragraph" | "before_anchors"> {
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
 * 照 `was` 改的几处，挪到已经变成 `now` 的那一段上。自己打的字都在，自己删的都删掉，对方加的字也都在；
 * 正好打在对方换掉的字里的，放在换上的字后面。每一处可能变成几处。
 */
export function slide(
  edits: readonly TextChange[],
  was: string,
  now: string,
): EditChange[][] {
  const { start, end, text } = difference(was, now);
  /** 两边的字排在一起，一个码元一格：我这边看不看得见，稿件里有没有。 */
  const slots = [
    ...units(was.slice(0, start), true, true),
    ...units(text, false, true),
    ...units(was.slice(start, end), true, false),
    ...units(was.slice(end), true, true),
  ];
  return edits.map((edit) => {
    const { paragraph, before_anchors } = edit;
    /** 我这边第几个字以后。 */
    const after = (count: number): number => {
      let nth = 0;
      for (let left = count; left > 0; nth += 1) {
        if (slots[nth]!.mine) left -= 1;
      }
      return nth;
    };
    const there = (nth: number): number =>
      slots.slice(0, nth).filter((one) => one.there).length;
    const [from, to] = [after(edit.start), after(edit.end)];
    // 只删自己看得见的，后面的先删，前面的位置才不变。
    const gone: { start: number; end: number }[] = [];
    let put = to;
    for (let nth = to - 1; nth >= from; nth -= 1) {
      const one = slots[nth]!;
      if (!one.mine) continue;
      if (one.there) {
        const at = there(nth);
        const last = gone.at(-1);
        if (last?.start === at + 1) last.start = at;
        else gone.push({ start: at, end: at + 1 });
      }
      slots.splice(nth, 1);
      put -= 1;
    }
    const at = there(put);
    slots.splice(put, 0, ...units(edit.text, true, true));
    const change = (start: number, end: number, text: string): EditChange => ({
      kind: "text",
      paragraph,
      start,
      end,
      text,
      before_anchors,
    });
    // 删的只有一处，又正好删在加字的地方，就是换字。
    const [only] = gone;
    if (gone.length === 1 && only!.start === at) {
      return [change(only!.start, only!.end, edit.text)];
    }
    const deletions = gone.map((one) => change(one.start, one.end, ""));
    return edit.text ? [...deletions, change(at, at, edit.text)] : deletions;
  });
}

const units = (text: string, mine: boolean, there: boolean) =>
  Array.from({ length: text.length }, () => ({ mine, there }));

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
