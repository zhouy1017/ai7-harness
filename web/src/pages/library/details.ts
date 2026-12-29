// 书目长什么样、两份怎么比、怎么合。只算，不读也不写。

import type { BookDetail } from "../../generated/BookDetail";
import type { BookInfo } from "../../generated/BookInfo";
import type { BookPerson } from "../../generated/BookPerson";
import type { PersonRole } from "../../generated/PersonRole";
import { STAGES } from "./words";

export interface Draft {
  info: BookInfo;
  people: BookPerson[];
}

export const NOTHING: Draft = {
  info: { title: "", number: null, series: null, volume: null, stage: null },
  people: [],
};

export const asDraft = ({ summary, people }: BookDetail): Draft => ({
  info: summary.info,
  people,
});

/** 一栏：跟编辑怎么叫它，怎么取，写的是什么。书系只有号，说不出名字。 */
interface Column {
  readonly name: string;
  of(draft: Draft): unknown;
  words?(draft: Draft): string | null | undefined;
}

const COLUMNS: Record<keyof BookInfo | "people", Column> = {
  // 两头的空，服务存的时候去掉。
  title: {
    name: "书名",
    of: ({ info }) => info.title.trim(),
    words: ({ info }) => info.title,
  },
  number: {
    name: "本社书号",
    of: ({ info }) => info.number,
    words: ({ info }) => info.number,
  },
  series: { name: "书系", of: ({ info }) => info.series },
  volume: {
    name: "第几册",
    of: ({ info }) => info.volume,
    words: ({ info }) => info.volume?.toString(),
  },
  stage: {
    name: "阶段",
    of: ({ info }) => info.stage,
    words: ({ info }) => info.stage && STAGES[info.stage],
  },
  people: {
    name: "作者、责编和其他人",
    of: ({ people }) => people,
    words: ({ people }) => people.map(({ name }) => name).join("、"),
  },
};
const KEYS = Object.keys(COLUMNS) as (keyof typeof COLUMNS)[];

const sameAt = (
  key: keyof typeof COLUMNS,
  one: Draft,
  other: Draft,
): boolean => {
  const { of } = COLUMNS[key];
  return JSON.stringify(of(one)) === JSON.stringify(of(other));
};

export const same = (one: Draft, other: Draft): boolean =>
  KEYS.every((key) => sameAt(key, one, other));

/** 库里的 `now` 是不是交出去的 `sent` 写成的。人只认号和担任什么：名字归人名那一处管，存书目改不动它。 */
export function holds(now: Draft, sent: Draft): boolean {
  const who = ({ info, people }: Draft): Draft => ({
    info,
    people: people.map((one) => ({ ...one, name: "" })),
  });
  return same(who(now), who(sent));
}

/**
 * 库里现在是 `now`，和正填着的 `typed` 按栏合。`from` 是照着改的，`sent` 是交出去还没有定的。
 *
 * - 库里这一栏没有变，或者正是自己交出去的：照编辑填的。
 * - 在别处变过：编辑动过这一栏的留他填的，没动过的换成库里的；都记进 `changed`。交出去过又改回原来的，
 *   也是动过。
 */
export function merge(
  typed: Draft,
  from: Draft,
  sent: readonly Draft[],
  now: Draft,
): { typed: Draft; changed: string[] } {
  const changed: string[] = [];
  let merged = typed;
  for (const key of KEYS) {
    const known = [typed, from, ...sent];
    if (known.some((one) => sameAt(key, one, now))) continue;
    const { name, words } = COLUMNS[key];
    const touched = known.some((one) => !sameAt(key, one, typed));
    if (touched) {
      const there = words && (words(now) || undefined);
      const says = there ? `书库里是“${there}”` : "书库里空着";
      changed.push(words ? `${name}（${says}）` : name);
    } else {
      changed.push(name);
      merged =
        key === "people"
          ? { ...merged, people: now.people }
          : { ...merged, info: { ...merged.info, [key]: now.info[key] } };
    }
  }
  return { typed: merged, changed };
}

/** 书目存成了 `draft` 以后，那本书的样子。别的栏照旧。 */
export function written(book: BookDetail, { info, people }: Draft): BookDetail {
  const named = (role: PersonRole, raw: string | undefined): string[] => {
    const names = people.filter((one) => one.role === role);
    if (names.length === 0 && raw) return [raw];
    return names.map(({ name }) => name);
  };
  const { summary, credits } = book;
  return {
    ...book,
    people,
    summary: {
      ...summary,
      info: { ...info, title: info.title.trim() },
      authors: named("author", credits?.authors),
      editors: named("editor", credits?.editors),
    },
  };
}
