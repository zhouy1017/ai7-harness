// 规范资料页手里的事，放在页面之外，挂在 App 上：现在摆着哪本书，每本书正填着的简报、规则和要加的写法。
// 三样写在同一个版本号里，一处存成了，别处照旧接得上，见 `form.ts`。

import type { BookId } from "../../generated/BookId";
import type { BookRule } from "../../generated/BookRule";
import type { BookSummary } from "../../generated/BookSummary";
import type { BriefWords } from "../../generated/BriefWords";
import type { Cursor } from "../../generated/Cursor";
import type { DataVersion } from "../../generated/DataVersion";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { ReadOp } from "../../generated/ReadOp";
import type { ReviewStandard } from "../../generated/ReviewStandard";
import type { RuleCondition } from "../../generated/RuleCondition";
import type { RuleId } from "../../generated/RuleId";
import type { RuleKind } from "../../generated/RuleKind";
import type { StandardPart } from "../../generated/StandardPart";
import type { App } from "../../shell/app";
import { Held } from "../../shell/held";
import { Store } from "../../shell/store";
import type { ReadResult } from "../../transport/client";
import { randomId } from "../../transport/id";
import type { Seen } from "../library/sheet";
import { SureWriter } from "../library/sureWrite";
import { Told } from "../library/told";
import { doIt, epochOf, Form, type Shape } from "./form";
import { BRIEF_FIELDS, CONDITIONS, KINDS } from "./words";

export type BriefText = Record<keyof BriefWords, string>;

export const textOf = (brief: BriefWords): BriefText =>
  Object.fromEntries(
    BRIEF_FIELDS.map(([key]) => [key, brief[key] ?? ""]),
  ) as BriefText;

/** 一条规则填在表里的样子：不用的写法一行一个。 */
export type RuleText = Record<
  "text" | "avoid" | "note" | "topic" | "scope",
  string
> & { kind: RuleKind; applies_when: RuleCondition | ""; enabled: boolean };

export const EMPTY_RULE: RuleText = {
  kind: "preference",
  text: "",
  avoid: "",
  note: "",
  topic: "",
  scope: "",
  applies_when: "",
  enabled: true,
};

export const ruleText = (rule: BookRule): RuleText => ({
  kind: rule.kind,
  text: rule.text,
  avoid: rule.avoid.join("\n"),
  note: rule.note ?? "",
  topic: rule.topic ?? "",
  scope: rule.scope ?? "",
  applies_when: rule.applies_when ?? "",
  enabled: rule.enabled,
});

const lines = (text: string): string[] =>
  text
    .split("\n")
    .map((one) => one.trim())
    .filter(Boolean);

const cleanRule = (rule: RuleText): RuleText => ({
  ...rule,
  text: rule.text.trim(),
  avoid: KINDS[rule.kind].avoid ? lines(rule.avoid).join("\n") : "",
  note: rule.note.trim(),
  topic: rule.topic.trim(),
  scope: rule.scope.trim(),
});

const asRule = (id: RuleId, rule: RuleText): BookRule => ({
  id,
  kind: rule.kind,
  text: rule.text,
  avoid: lines(rule.avoid),
  note: rule.note || null,
  topic: rule.topic || null,
  scope: rule.scope || null,
  applies_when: rule.applies_when || null,
  enabled: rule.enabled,
});

const sameRule = (one: BookRule, other: BookRule): boolean =>
  JSON.stringify(ruleText(one)) === JSON.stringify(ruleText(other));

const RULE_COLUMNS: Shape<RuleText>["columns"] = {
  kind: { name: "种类", words: ({ kind }) => KINDS[kind].name },
  text: { name: "写法", words: ({ text }) => text },
  avoid: { name: "不用的写法", words: ({ avoid }) => lines(avoid).join("、") },
  note: { name: "依据或说明", words: ({ note }) => note },
  topic: { name: "主题", words: ({ topic }) => topic },
  scope: { name: "适用范围", words: ({ scope }) => scope },
  applies_when: {
    name: "什么情况下才用",
    words: ({ applies_when: when }) => (when ? CONDITIONS[when] : "总是"),
  },
  enabled: {
    name: "停用还是启用",
    words: ({ enabled }) => (enabled ? "启用" : "停用"),
  },
};

/** 一条规则正改着的。 */
export interface RuleForm {
  readonly id: RuleId;
  readonly form: Form<RuleText>;
  /** 点了“删除”，正问着。 */
  readonly removing: Store<boolean>;
}

type RulesOp = Extract<ReadOp, { name: "rules.book" }>;
/** 看到的是哪一版、哪个服务进程读给的。 */
type At = Omit<Seen<unknown>, "value">;

/** 一本书的。 */
export class BookDesk {
  title: string;
  readonly manuscript: ManuscriptId;
  readonly brief: Form<BriefText>;
  /** 正加着的那一条新规则。 */
  readonly adding = new Store<RuleForm | undefined>(undefined);
  /** 正在改标准、停用或删除一条规则。 */
  readonly busy = new Store(false);
  readonly #sure: SureWriter;
  readonly #rules = new Map<RuleId, RuleForm>();
  /** 规则摆出来几页了。 */
  readonly pages = new Store(1);
  readonly #afters = new Set<Cursor | null>();
  readonly #words = new Map<string, Held<string>>();
  /** 各处的写法动过几回。填回了同样的字也算又动过。 */
  readonly #touched = new Map<Held<string>, number>();
  readonly #briefOp;

  constructor(
    private readonly app: App,
    desk: Desk,
    book: BookSummary,
  ) {
    this.title = book.info.title;
    const { manuscript } = book;
    this.manuscript = manuscript;
    this.#briefOp = { name: "brief.read", params: { manuscript } } as const;
    this.#sure = new SureWriter(app, new Told(app));
    this.#at = {
      route: { page: "knowledge" },
      open: () => desk.pick.set(book.id),
    };
    this.brief = new Form<BriefText>(app, this.#sure, {
      of: "brief",
      at: this.#at,
      what: () => `《${this.title}》的本书简报`,
      columns: Object.fromEntries(
        BRIEF_FIELDS.map(([key, name]) => [
          key,
          { name, words: (brief: BriefText) => brief[key] },
        ]),
      ) as Shape<BriefText>["columns"],
      clean: (brief) =>
        Object.fromEntries(
          BRIEF_FIELDS.map(([key]) => [key, brief[key].trim()]),
        ) as BriefText,
      read: async () => {
        const { value, ...seen } = await this.#readBrief();
        return { ...seen, value: textOf(value.brief) };
      },
      op: (brief, base) => {
        const words = Object.fromEntries(
          BRIEF_FIELDS.map(([key]) => [key, brief[key] || null]),
        ) as unknown as BriefWords;
        return { name: "brief.save", params: { manuscript, base, words } };
      },
      show: (brief) => {
        app.cache.wrote(this.#briefOp, (read) => ({
          ...read,
          brief: { ...read.brief, ...nullEmpty(brief) },
          saved_at: read.saved_at ?? Math.floor(Date.now() / 1000),
        }));
        app.cache.changed("rules");
      },
      recheck: () => app.cache.check(this.#briefOp),
      button: "保存简报",
    });
  }

  readonly #at: Shape<BriefText>["at"];

  async #readBrief(): Promise<Seen<ReadResult<"brief.read">>> {
    const epoch = epochOf(this.app);
    const read = await this.app.client.read(this.#briefOp);
    return { ...read!, epoch };
  }

  readonly #rulesOp = (after: Cursor | null): RulesOp => ({
    name: "rules.book",
    params: { manuscript: this.manuscript, after },
  });

  /** 页面上要摆 `after` 后面的那一页规则。 */
  readonly rulesPage = (after: Cursor | null): RulesOp => {
    this.#afters.add(after);
    return this.#rulesOp(after);
  };

  /** 从服务读这一条规则现在的样子。读到底也没有的，不给 `value`。 */
  async #readRule(id: RuleId): Promise<At & { value?: BookRule }> {
    const epoch = epochOf(this.app);
    let first: DataVersion | undefined;
    let after: Cursor | null = null;
    for (;;) {
      const page: { value: ReadResult<"rules.book">; version: DataVersion } =
        (await this.app.client.read(this.#rulesOp(after)))!;
      const { version } = page;
      const value = page.value.items.find((one) => one.id === id);
      if (value) return { value, version, epoch };
      // 读到一半变了：前面的页可能漏了它，从头来。
      const moved = first !== undefined && version !== first;
      first = moved ? undefined : version;
      after = moved ? null : page.value.next;
      if (!after && !moved) return { version, epoch };
    }
  }

  /** 页面上摆着的规则先换成写成的样子，再去重读。 */
  #showRules(change: (rules: readonly BookRule[]) => BookRule[]): void {
    const { cache } = this.app;
    for (const after of this.#afters) {
      cache.wrote(this.#rulesOp(after), (page) => ({
        ...page,
        items: change(page.items),
      }));
    }
    cache.changed("rules");
  }

  #ruleForm(id: RuleId, fresh: boolean): RuleForm {
    let there = !fresh;
    const { manuscript } = this;
    const form = new Form<RuleText>(this.app, this.#sure, {
      of: `rule ${id}`,
      at: this.#at,
      what: ({ text }) =>
        there
          ? `《${this.title}》的规则“${text}”`
          : `《${this.title}》要加的那条规则`,
      columns: RULE_COLUMNS,
      clean: cleanRule,
      read: async () => {
        const { value, ...seen } = await this.#readRule(id);
        return { ...seen, value: value && ruleText(value) };
      },
      op: (rule, base) => ({
        name: "rules.save",
        params: { manuscript, base, rules: [asRule(id, rule)] },
      }),
      show: (text) => {
        there = true;
        const rule = asRule(id, text);
        this.#showRules((all) =>
          all.some((one) => one.id === id)
            ? all.map((one) => (one.id === id ? rule : one))
            : [...all],
        );
      },
      recheck: () => this.app.cache.changed("rules"),
      button: "保存规则",
      gone: () =>
        there
          ? "这条规则在别处删掉了。你填的还在，再点“保存规则”就把它加回来；不要了就点“取消”。"
          : undefined,
    });
    return { id, form, removing: new Store(false) };
  }

  /** 改这一条的表。刚加好、又接着写着的，还是加它的那一张。 */
  rule(id: RuleId): RuleForm {
    const { value: adding } = this.adding;
    if (adding?.id === id && adding.form.draft.value) return adding;
    let one = this.#rules.get(id);
    if (!one) this.#rules.set(id, (one = this.#ruleForm(id, false)));
    return one;
  }

  /** 正改着、可是清单里已经没有的那几条。 */
  strays(listed: readonly BookRule[]): RuleForm[] {
    return [...this.#rules.values()].filter(
      ({ id, form }) =>
        form.draft.value && !listed.some((one) => one.id === id),
    );
  }

  /** 加一条新的。上一条还开着的，就是它。 */
  add(seen: At): void {
    if (this.adding.value?.form.draft.value) return;
    // 编号一开始就定下，没存成再点一次也不会多出一条。
    const one = this.#ruleForm(randomId<RuleId>(), true);
    one.form.open({ ...seen, value: EMPTY_RULE });
    this.adding.set(one);
  }

  async #alone(work: () => Promise<unknown>): Promise<void> {
    if (this.busy.value) return;
    this.busy.set(true);
    try {
      await work();
    } finally {
      this.busy.set(false);
    }
  }

  /** 停用、启用。交的是编辑看到的整条，别的栏不动。 */
  toggle(rule: BookRule, seen: At): Promise<void> {
    const { app, manuscript } = this;
    const next: BookRule = { ...rule, enabled: !rule.enabled };
    const what = next.enabled ? "启用" : "停用";
    const isIt = (now: BookRule | undefined, one: BookRule): boolean =>
      !!now && sameRule(now, one);
    return this.#alone(() =>
      doIt<BookRule | undefined>(app, this.#sure, {
        of: `rule ${rule.id} on`,
        seen: { ...seen, value: rule },
        read: async () => {
          const { value, ...read } = await this.#readRule(rule.id);
          return { ...read, value };
        },
        same: (now) => isIt(now, rule),
        is: (now) => isIt(now, next),
        op: (base) => ({
          name: "rules.save",
          params: { manuscript, base, rules: [next] },
        }),
        done: () => {
          this.rule(rule.id).form.follow({ enabled: next.enabled });
          this.#showRules((all) =>
            all.map((one) => (one.id === rule.id ? next : one)),
          );
        },
        recheck: () => app.cache.changed("rules"),
        moved: `“${rule.text}”这条规则在别处改过或者删掉了，没有${what}。看一下现在的样子，还要${what}就再点一次。`,
        not: `“${rule.text}”这条规则没有${what}。要${what}就再点一次。`,
        doubt: `还不知道“${rule.text}”这条规则${what}了没有。点“查一下结果”，只去看，不会再改。`,
      }),
    );
  }

  /** 删掉一条。这一条正改着的，跟着不要了。 */
  remove(rule: BookRule, seen: At): Promise<void> {
    const { app, manuscript } = this;
    const { form, removing } = this.rule(rule.id);
    return this.#alone(() =>
      doIt<BookRule | undefined>(app, this.#sure, {
        of: `rule ${rule.id} removal`,
        seen: { ...seen, value: rule },
        read: async () => {
          const { value, ...read } = await this.#readRule(rule.id);
          return { ...read, value };
        },
        same: (now) => !!now && sameRule(now, rule),
        is: (now) => !now,
        op: (base) => ({
          name: "rules.remove",
          params: { manuscript, base, rules: [rule.id] },
        }),
        done: () => {
          removing.set(false);
          form.giveUp();
          this.#rules.delete(rule.id);
          this.#showRules((all) => all.filter((one) => one.id !== rule.id));
        },
        recheck: () => app.cache.changed("rules"),
        moved: `“${rule.text}”这条规则在别处改过，没有删。看一下现在的样子，还要删就再点一次“确认删除”。`,
        not: `“${rule.text}”这条规则没有删掉。要删就再点一次“确认删除”。`,
        doubt: `还不知道“${rule.text}”这条规则删掉了没有。点“查一下结果”，只去看，不会再删。`,
      }),
    );
  }

  /** 不删了。 */
  keep(rule: BookRule): void {
    this.#sure.forget(`rule ${rule.id} removal`);
    this.rule(rule.id).removing.set(false);
  }

  /**
   * 换标准。`next` 照编辑点的时候看到的那一份算。办成了返回真，这时 `done` 已经叫过。
   */
  setStandard(
    seen: Seen<ReviewStandard | null>,
    next: ReviewStandard | null,
    done?: () => void,
  ): Promise<void> {
    const { app, manuscript } = this;
    const same = (one: ReviewStandard | null, other: ReviewStandard | null) =>
      sorted(one) === sorted(other);
    // 点的时候填着的，编辑看得见，说了都不要就一起不要。以后又动过的不算，哪怕填回了同样的字。
    const filled = new Map(this.#touched);
    return this.#alone(() =>
      doIt<ReviewStandard | null>(app, this.#sure, {
        of: "standard",
        seen,
        read: async () => {
          const { value, ...read } = await this.#readBrief();
          return { ...read, value: value.brief.standard };
        },
        same: (now) => same(now, seen.value),
        is: (now) => same(now, next),
        op: (base) => ({
          name: "brief.set_standard",
          params: { manuscript, base, standard: next },
        }),
        done: () => {
          app.cache.wrote(this.#briefOp, (read) => ({
            ...read,
            brief: { ...read.brief, standard: next },
          }));
          app.cache.changed("rules");
          // 都不要了，加写法的框跟着没有了：交的时候填着的也不用再问。交出去以后填的留着，摆出来由编辑清。
          if (!next) {
            for (const [word, turn] of filled) {
              if (this.#touched.get(word) === turn) word.set(undefined);
            }
          }
          done?.();
        },
        recheck: () => app.cache.check(this.#briefOp),
        moved:
          "审阅标准在别处变过，这次没有改。看一下现在的样子，还要改就再点一次。",
        not: "审阅标准没有改成，还是现在这个样子。要改就再点一次。",
        doubt: "还不知道审阅标准改成了没有。点“查一下结果”，只去看，不会再改。",
      }),
    );
  }

  /** 填着写法、标准里却没有了的那几处：框摆不出来，由编辑来清。 */
  strayWords(standard: ReviewStandard | null): Held<string>[] {
    const shown = [
      undefined,
      ...(standard?.parts ?? []).map((one) => one.part),
    ];
    const keys = standard
      ? shown.map((part) => JSON.stringify(part ?? null))
      : [];
    return [...this.#words].flatMap(([key, word]) =>
      word.unstored && !keys.includes(key) ? word : [],
    );
  }

  /** 某一部分正要加的那种写法。`part` 空着是全书。 */
  word(part: StandardPart | undefined): Held<string> {
    const key = JSON.stringify(part ?? null);
    let held = this.#words.get(key);
    if (!held) {
      held = new Held<string>(this.app, this.#at, (word) =>
        word.trim()
          ? [`《${this.title}》要容许的写法“${word.trim()}”`, word]
          : undefined,
      );
      const mine = held;
      this.#touched.set(mine, 0);
      mine.subscribe(() =>
        this.#touched.set(mine, this.#touched.get(mine)! + 1),
      );
      this.#words.set(key, held);
    }
    return held;
  }
}

const nullEmpty = (brief: BriefText): Partial<BriefWords> =>
  Object.fromEntries(
    Object.entries(brief).map(([key, text]) => [key, text || null]),
  );

/** 和字段的先后无关。 */
export const sorted = (value: unknown): string =>
  JSON.stringify(value, (_, one: unknown) =>
    one && typeof one === "object" && !Array.isArray(one)
      ? Object.fromEntries(Object.entries(one).sort())
      : one,
  );

export class Desk {
  /** 摆着哪本书。 */
  readonly pick: Store<BookId | undefined>;
  readonly #books = new Map<ManuscriptId, BookDesk>();

  constructor(private readonly app: App) {
    this.pick = new Store(app.openBooks.at(-1));
  }

  book(book: BookSummary): BookDesk {
    let one = this.#books.get(book.manuscript);
    if (!one) {
      this.#books.set(
        book.manuscript,
        (one = new BookDesk(this.app, this, book)),
      );
    }
    one.title = book.info.title;
    return one;
  }
}

const desks = new WeakMap<App, Desk>();

export function knowledgeDesk(app: App): Desk {
  let desk = desks.get(app);
  if (!desk) desks.set(app, (desk = new Desk(app)));
  return desk;
}
