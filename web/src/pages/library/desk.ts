// 书库页手里的事，放在页面之外，照 `features/data/session.ts` 的办法挂在 App 上：现在看着哪一块，
// 书目、新建、改人名、添人正填着的字，和正在交的写入。
//
// 书库坏了、打不开时整个画面会换掉，回话也可能晚到。填的只有两种时候才收走：编辑说了不要；存成了，而且
// 框里还是交出去的那一份。草稿有哪几种状态、什么让它变，都在 `sheet.ts`。
//
// 每个操作开始时记下是第几稿，等过一次就核对一次：放弃以后，早先的操作一律作废，不再动草稿，也不再交
// 东西。拿来写的版本号要是现在这个服务进程读给的，不是就先重读、合过再交。

import type { BookDetail } from "../../generated/BookDetail";
import type { BookId } from "../../generated/BookId";
import type { BookInfo } from "../../generated/BookInfo";
import type { BookPerson } from "../../generated/BookPerson";
import type { DataVersion } from "../../generated/DataVersion";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { PersonId } from "../../generated/PersonId";
import type { PersonRole } from "../../generated/PersonRole";
import type { ServiceEpoch } from "../../generated/ServiceEpoch";
import type { App, Parting } from "../../shell/app";
import { Held } from "../../shell/held";
import { Store } from "../../shell/store";
import { ServiceFailure } from "../../transport/frame";
import { toFailure } from "../../transport/host";
import { randomId } from "../../transport/id";
import { packageSession } from "./session";
import { type Seen, type Sent, Sheet } from "./sheet";
import { SureWriter } from "./sureWrite";
import { Told } from "./told";

export type View =
  | { at: "list" }
  | { at: "new" }
  | { at: "book"; book: BookId }
  | { at: "import"; book: BookId }
  /** `under` 是摆出恢复结果以前，正填着的那一块。 */
  | { at: "package"; under?: View };

const LIST: View = { at: "list" };
const LIBRARY = { page: "library" } as const;
/** 正在给哪本书导稿件。刷新以后还要记得。 */
const INTO = "ai7.import-into";

export interface Draft {
  info: BookInfo;
  people: BookPerson[];
}

/** 一个人和他的名字。正在改名的那一稿，填的也是这个样子。 */
export interface Named {
  id: PersonId;
  name: string;
}

/** 要添的人，还没有点是哪一位。 */
export interface Adding {
  role: PersonRole;
  name: string;
}

export const NOTHING: Draft = {
  info: { title: "", number: null, series: null, volume: null, stage: null },
  people: [],
};
export const NOBODY: Adding = { role: "author", name: "" };

export const asDraft = ({ summary, people }: BookDetail): Draft => ({
  info: summary.info,
  people,
});

const same = (one: Draft, other: Draft): boolean =>
  JSON.stringify([one.info, one.people]) ===
  JSON.stringify([other.info, other.people]);

const sameName = (one: Named, other: Named): boolean =>
  one.id === other.id && one.name.trim() === other.name.trim();

const FIELDS: Record<keyof BookInfo, string> = {
  title: "书名",
  number: "本社书号",
  series: "书系",
  volume: "第几册",
  stage: "阶段",
};

/** 接着的是哪个服务进程。没接上就没有。 */
function epochOf(app: App): ServiceEpoch | undefined {
  const { link } = app.client;
  return link.state === "ready" ? link.epoch : undefined;
}

/** 说一句，只能收起来。 */
function say(app: App, text: string): void {
  const close = (): void => app.notice.set(undefined);
  app.notice.set({ text, buttons: [["知道了", close]] });
}

/** 手里填着的一样，不管里面是什么。 */
interface Kept {
  readonly unstored: boolean;
  set(value: undefined): void;
}

/** 新建和改书目共有的：要添的人，离开以前先问，离开以后不再给按钮。 */
abstract class Form {
  readonly adding: Held<Adding>;
  protected readonly told: Told;

  constructor(
    protected readonly app: App,
    protected readonly desk: Desk,
    protected readonly at: { route: typeof LIBRARY; open: () => void },
  ) {
    this.told = new Told(app);
    this.adding = new Held<Adding>(app, at, ({ name }) =>
      name.trim() ? [`要添的人“${name.trim()}”`, name] : undefined,
    );
  }

  /** 登记着没存的几样。 */
  abstract get held(): readonly Kept[];
  /** 眼前没存的都存上，都存成了返回真。没存成的自己说清。 */
  protected abstract save(): Promise<boolean>;

  get unstored(): boolean {
    return this.held.some((one) => one.unstored);
  }

  /** 编辑说了不要，或者已经没有没存的：收走，晚到的回话不再给按钮。 */
  close(): void {
    this.told.leave();
    for (const one of this.held) one.set(undefined);
    this.desk.drop(this);
  }

  /** 这一块要换掉了：没存的先问。问的时候已经不在这里了，就不再走。 */
  leave(words: Parting["words"], go: () => void): void {
    this.app.leavePart(this.held, {
      words,
      go: () => {
        if (this.told.gone) return;
        this.close();
        go();
      },
      ...(words.save && { save: () => this.save() }),
    });
  }

  /** 存以前先看：没有书名的、要添的人还没有点是哪一位的，存不了。 */
  protected ready(info?: BookInfo): boolean {
    const adding = this.adding.value?.name.trim();
    if (info && !info.title.trim()) {
      say(this.app, "书名还空着，存不了。先写上书名，再存。");
    } else if (adding) {
      say(
        this.app,
        `“${adding}”还没有添进名单。在下面点一下是哪一位，或者把姓名清掉，再存。`,
      );
    } else return true;
    return false;
  }
}

/** 正要新建的一本。 */
export class NewForm extends Form {
  readonly draft: Sheet<Draft>;
  readonly busy = new Store(false);
  // 编号一开始就定下，没办成再点一次也不会多出一本。
  readonly #ids = {
    book: randomId<BookId>(),
    manuscript: randomId<ManuscriptId>(),
  };
  /** 正在建的那一回。 */
  #building: Promise<boolean> | undefined;

  constructor(app: App, desk: Desk) {
    super(app, desk, {
      route: LIBRARY,
      open: () => desk.show({ at: "new" }),
    });
    this.draft = new Sheet<Draft>(app, this.at, () => "正要新建的那本书", same);
    this.draft.open(NOTHING, { value: NOTHING });
  }

  /** 眼前填的。 */
  get #typed(): Draft {
    return this.draft.value?.typed ?? NOTHING;
  }

  override get held(): readonly Kept[] {
    return [this.draft, this.adding];
  }

  /** 建好了就到那本书。 */
  readonly build = async (): Promise<void> => {
    this.#building = this.#create();
    const built = await this.#building;
    this.#building = undefined;
    if (built && !this.told.gone) this.#toBook();
  };

  protected override async save(): Promise<boolean> {
    // 正建着的不再建一遍。建成了就到了那本书，没建成的它自己会说。
    if (this.#building) return false;
    if (!this.ready(this.#typed.info)) return false;
    return this.#create();
  }

  #toBook(): void {
    const { book } = this.#ids;
    this.close();
    this.desk.show({ at: "book", book });
  }

  /** 建成了返回真。建的途中又填了的，已经带到那本书的书目去了，返回假。 */
  async #create(): Promise<boolean> {
    const { app, told } = this;
    this.busy.set(true);
    const { turn } = this.draft.value!;
    const sent = this.draft.submit(epochOf(app));
    try {
      const { info, people } = sent.value;
      const params = { ...this.#ids, info, people };
      await app.client.act({ name: "library.create_book", params });
      return this.#built(sent.value);
    } catch (caught) {
      const unsure = toFailure(caught).error.code === "OUTCOME_UNKNOWN";
      if (!unsure) this.draft.refused(turn, sent);
      if (told.gone) app.fail(caught);
      else {
        const check_status = () => this.#check(caught, turn, sent);
        told.notice = app.fail(caught, { retry: this.build, check_status });
      }
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  /** 说不准建成了没有的：只读一下有没有这本书，不替编辑建。 */
  async #check(
    unsure: unknown,
    turn: number,
    sent: Sent<Draft>,
  ): Promise<void> {
    const { app, told } = this;
    try {
      const params = { book: this.#ids.book };
      const read = await app.client.read({ name: "library.book", params });
      if (told.gone) return;
      app.go(LIBRARY);
      if (this.#built(asDraft(read!.value))) this.#toBook();
    } catch (caught) {
      if (told.gone) return;
      if (toFailure(caught).error.code !== "NOT_FOUND") {
        // 这次没查成，头一次的事还是不知道。
        const again = () => this.#check(unsure, turn, sent);
        told.notice = app.fail(unsure, { check_status: again });
        return;
      }
      this.draft.refused(turn, sent);
      const title = sent.value.info.title.trim();
      told.notice = {
        text: `《${title}》没有建成，可以再建一次。`,
        buttons: [["知道了", () => app.notice.set(undefined)]],
      };
      app.notice.set(told.notice);
    }
  }

  /**
   * 这本书有了，`made` 是它现在的样子。交出去以后又填的不是那一份，建好的书里没有：带到那本书的
   * 书目里接着改，过去看。没有带的返回真。
   */
  #built(made: Draft): boolean {
    this.app.cache.changed("catalog");
    this.told.withdraw();
    if (this.told.gone) return true;
    const { adding } = this;
    const now = this.#typed;
    const more = !same(now, made);
    const added = adding.unstored;
    const form = this.desk.form(this.#ids.book);
    if (more) form.edited.open(now, { value: made });
    if (added) form.adding.set(adding.value);
    this.draft.stored();
    adding.stored();
    if (!more && !added) return true;
    form.said.set(
      `《${made.info.title}》建好了。你后来填的还在，没有存。看一下，再点“存好修改”。`,
    );
    this.#toBook();
    return false;
  }
}

/** 一本书的书目。 */
export class BookForm extends Form {
  readonly edited: Sheet<Draft>;
  readonly renaming: Sheet<Named>;
  /** 表下面要说给编辑的一句。 */
  readonly said = new Store<string | undefined>(undefined);
  /** 改名的框下面要说的一句。 */
  readonly nameSaid = new Store<string | undefined>(undefined);
  /** 正存着书目或者人名。 */
  readonly busy = new Store(false);
  /** 点了“删掉这本书”。 */
  readonly asking = new Store(false);
  /** 删这本书交出去了：还没有回话，或者断开了、不知道删掉没有。这时填的会跟着没了，先不让填。 */
  readonly removing = new Store<"sent" | "unknown" | undefined>(undefined);
  readonly #sure: SureWriter;
  readonly #op;
  /** 正在存的那一件，存成了返回真。 */
  #saving: Promise<boolean> | undefined;
  /** 编辑说过几次不要了。“存好再回去”等着的时候又说了，那一回就作废。 */
  #givenUp = 0;

  constructor(
    app: App,
    desk: Desk,
    readonly book: BookId,
  ) {
    super(app, desk, {
      route: LIBRARY,
      open: () => desk.show({ at: "book", book }),
    });
    this.#op = { name: "library.book", params: { book } } as const;
    this.#sure = new SureWriter(app, this.told);
    this.edited = new Sheet<Draft>(
      app,
      this.at,
      ({ info }) => `《${info.title}》的书目资料`,
      same,
    );
    this.renaming = new Sheet<Named>(
      app,
      this.at,
      ({ name }) => `${name.trim()}的新名字`,
      sameName,
    );
  }

  override get held(): readonly Kept[] {
    return [this.edited, this.renaming, this.adding];
  }

  /** 编辑改了书目。`there` 是页面上现在摆着的那一份，头一次改时照它。 */
  change(next: Draft, there: Seen<BookDetail>): void {
    if (this.edited.value) this.edited.type(next);
    else this.edited.open(next, { ...there, value: asDraft(there.value) });
  }

  /** 放弃修改。 */
  readonly giveUp = (): void => {
    this.#givenUp += 1;
    this.#sure.forget("details");
    this.edited.giveUp();
    this.said.set(undefined);
  };

  /** 给这个人改名。 */
  startName({ person: id, name }: BookPerson, there: Seen<BookDetail>): void {
    this.nameSaid.set(undefined);
    this.renaming.open({ id, name }, { ...there, value: { id, name } });
  }

  typeName(name: string): void {
    this.nameSaid.set(undefined);
    this.renaming.type({ ...this.renaming.value!.typed, name });
  }

  /** 不改名了。 */
  readonly keepName = (): void => {
    this.#givenUp += 1;
    const { value } = this.renaming;
    if (value) this.#sure.forget(`name ${value.typed.id}`);
    this.renaming.giveUp();
    this.nameSaid.set(undefined);
  };

  /** 页面读到了新的一份：正改着名的那个人，照新的来。他不在了，填过的名字还留着。 */
  follow(there: Seen<BookDetail>): void {
    const { value } = this.renaming;
    if (!value) return;
    const { id } = value.typed;
    const one = there.value.people.find(({ person }) => person === id);
    if (one) this.#nowNamed({ ...there, value: { id, name: one.name } });
    else if (!this.renaming.unstored) this.keepName();
  }

  /**
   * 正改着名的那个人现在叫什么。`was` 是编辑原先看到的；和它不一样、又不是自己改成的，说一声，返回真。
   */
  #nowNamed(there: Seen<Named>, was = this.renaming.value!.from): boolean {
    const known = [was, ...this.renaming.value!.sent].some((one) =>
      sameName(one.value, there.value),
    );
    this.renaming.follow(there);
    if (!known) {
      this.nameSaid.set(
        `这个人在别处改过名，现在叫${there.value.name}。你填的还在，看一下，还要改就点“改名”。`,
      );
    }
    return !known;
  }

  /** 存书目。存成了返回真。 */
  readonly store = async (): Promise<boolean> => {
    const { value } = this.edited;
    if (!value) return true;
    this.said.set(undefined);
    return this.#alone(() => this.#write(value.turn));
  };

  /** 改人名。改成了返回真。 */
  readonly rename = async (): Promise<boolean> => {
    const { value } = this.renaming;
    return !value || this.#alone(() => this.#rename(value.turn));
  };

  protected override async save(): Promise<boolean> {
    const { edited, renaming } = this;
    const before = this.#givenUp;
    /** 等的时候又说了哪一样不要：这一回作废，后来填的不替编辑交。 */
    const over = (): boolean => before !== this.#givenUp;
    // 正存着的等它，不交两遍；没存成的它自己会说，不替编辑再存。
    if (this.#saving && !(await this.#saving)) return false;
    if (over()) return false;
    const info = edited.unstored ? edited.value!.typed.info : undefined;
    if (!this.ready(info)) return false;
    if (edited.unstored && (!(await this.store()) || over())) return false;
    if (renaming.unstored) {
      const { typed, from } = renaming.value!;
      if (!typed.name.trim()) {
        say(
          this.app,
          `${from.value.name}的新名字还空着，存不了。写上新名字，或者点“不改了”。`,
        );
        return false;
      }
      if (!(await this.rename()) || over()) return false;
    }
    // 存的途中又填了的，不能走。
    return !this.unstored;
  }

  /** 删掉这本书，没存的先问过。`there` 是编辑看着点的那一份。 */
  remove(there: Seen<BookDetail>): void {
    this.app.leavePart(this.held, {
      words: { drop: "不要了，删掉", stay: "先不删" },
      go: () => !this.told.gone && this.#remove(there),
    });
  }

  /** 填着的等真删掉了才收：没删成，还能接着填。 */
  async #remove(there: Seen<BookDetail>): Promise<void> {
    const { app, book, removing } = this;
    const { title } = there.value.summary.info;
    const as = asDraft(there.value);
    const asSeen = (now: BookDetail): boolean => same(asDraft(now), as);
    const changed = (): void => {
      removing.set(undefined);
      app.cache.check(this.#op);
      say(
        app,
        `《${title}》现在的样子，和你点删掉的时候不一样了，没有删。看一下，还要删就再点一次。`,
      );
    };
    removing.set("sent");
    let base = there.version;
    if (base === undefined || !this.#fresh(there)) {
      try {
        const now = await this.#read();
        if (this.told.gone) return;
        if (!asSeen(now.value)) return changed();
        base = now.version!;
      } catch (caught) {
        removing.set(undefined);
        app.fail(caught);
        return;
      }
    }
    const seen = base;
    const params = { base, book, shelf: "removed" } as const;
    await this.#sure.write(
      { name: "library.shelve_book", params },
      {
        stands: () => this.#stands(seen, asSeen),
        moved: changed,
        of: "removal",
        may: (again) => {
          const free = this.#release(title, again);
          if (free) removing.set("sent");
          else if (!again) removing.set(undefined);
          return free;
        },
        done: () => {
          app.cache.changed("catalog");
          if (this.told.gone) return;
          this.close();
          this.desk.leaveBook(book);
        },
        failed: (caught) => {
          removing.set(undefined);
          app.fail(caught, {
            refresh_compare: () => app.cache.changed("catalog"),
          });
        },
        unknown: () => removing.set("unknown"),
        doubt: `还不知道《${title}》删掉了没有。可能已经删了，也可能没有。点“查一下结果”，不会删两遍。`,
        unsure: `还不知道《${title}》删掉了没有。看看书库里还有没有它。`,
      },
    );
  }

  /** 不删了。 */
  readonly keep = (): void => {
    this.#sure.forget("removal");
    this.removing.set(undefined);
    this.asking.set(false);
  };

  /** 打开着的那一页先放掉。还有没落定的就不交。 */
  #release(title: string, again: boolean): boolean {
    if (this.app.release(this.book)) return true;
    say(
      this.app,
      again
        ? `《${title}》还有没存好的文字、批注或还没做完的一步。先打开它，等存好了，再到书库看看它删掉了没有。`
        : `《${title}》还有没存好的文字、批注或还没做完的一步，没有删掉。先打开它，等存好了再删。`,
    );
    return false;
  }

  /** 这一份的版本号是不是现在这个服务进程给的。 */
  #fresh({ version, epoch }: Seen<unknown>): boolean {
    return version !== undefined && !!epoch && epoch === epochOf(this.app);
  }

  /** 从服务读一份最新的，连着是哪个进程给的。 */
  async #read(): Promise<Seen<BookDetail>> {
    const epoch = epochOf(this.app);
    const read = await this.app.client.read(this.#op);
    return { ...read!, epoch };
  }

  /**
   * 换过服务进程，头一次的写入能不能照原样再交。`base` 是它照着的那一版：现在的版本比它新，服务自己
   * 分得清写过没有；正好一样的，内容也要和那时看到的一样；反而旧了，就是换回了从前的库。
   */
  async #stands(
    base: DataVersion,
    asSeen: (now: BookDetail) => boolean,
  ): Promise<boolean> {
    try {
      const { value, version } = await this.#read();
      return version! > base || (version === base && asSeen(value));
    } catch (caught) {
      // 这本书不在了，再交也写不到别的上面，由服务来答。
      if (toFailure(caught).error.code === "NOT_FOUND") return true;
      throw caught;
    }
  }

  /** 一次只存一件。 */
  #alone(work: () => Promise<boolean>): Promise<boolean> {
    this.busy.set(true);
    const one = work().finally(() => {
      this.#saving = undefined;
      this.busy.set(false);
    });
    return (this.#saving = one);
  }

  /** 书名这些改了以后，打开着的那一页也要换上新的。 */
  async #refreshOpen(): Promise<void> {
    this.app.cache.changed("catalog");
    const session = this.app.session(this.book);
    if (!session) return;
    const found = await this.app.client.read(this.#op);
    if (found) session.book.set(found.value.summary);
  }

  /** 把第 `turn` 稿眼前填的存下去。存成了返回真。 */
  async #write(turn: number): Promise<boolean> {
    const { app, book, edited } = this;
    const mine = edited.value;
    if (mine?.turn !== turn) return false;
    const { from, typed } = mine;
    if (!this.#fresh(from)) return this.#rebase(turn);
    const base = from.version!;
    const { info, people } = typed;
    const sent = edited.submit(from.epoch);
    let stored = false;
    await this.#sure.write(
      { name: "library.change_book", params: { base, book, info, people } },
      {
        of: "details",
        stands: () =>
          this.#stands(base, (now) => same(asDraft(now), from.value)),
        moved: () => this.#rebase(turn, { store: false }),
        done: async () => {
          stored = edited.is(turn);
          edited.landed(turn, sent);
          if (stored) this.said.set(undefined);
          await this.#refreshOpen();
        },
        failed: async (caught, again) => {
          edited.refused(turn, sent);
          const stale =
            caught instanceof ServiceFailure &&
            caught.error.code === "EDIT_STALE";
          if (!stale) app.fail(caught);
          else if (edited.is(turn)) {
            // 只是来查结果的，不顺手把后来填的也交了。
            stored = await this.#rebase(turn, { store: !again });
          }
        },
        unsure:
          "离开以前存的那次修改，还不知道存上了没有。看看书目，没存上就再改一次。",
      },
    );
    return stored;
  }

  /**
   * 书目在别处变了（多半是后台刚数完字数），或者换过服务进程：重读一份，编辑填的留着，没动过的栏换成
   * 新的。要存的，表里的栏一样都没变就照着新的一版直接存；`store` 是假的只合不存。存成了返回真。
   */
  async #rebase(turn: number, { store = true } = {}): Promise<boolean> {
    const { app, edited } = this;
    let fresh;
    try {
      fresh = await this.#read();
    } catch (caught) {
      if (edited.is(turn)) app.fail(caught);
      return false;
    }
    app.cache.check(this.#op);
    // 读的这会儿编辑可能又填了，也可能说了不要：照这时眼前的来，不是这一稿就算了。
    const mine = edited.value;
    if (mine?.turn !== turn) return false;
    const now = asDraft(fresh.value);
    // 库里正是自己交出去的那一份，就拿它当底，不当成别处改的。
    const own = mine.sent.find((one) => same(one.value, now));
    const seen = (own ?? mine.from).value;
    const changed: string[] = [];
    const keep = <Value>(
      name: string,
      seen: Value,
      typed: Value,
      there: Value,
    ): Value => {
      const [was, mine, is] = [seen, typed, there].map((one) =>
        JSON.stringify(one),
      );
      if (was === is || mine === is) return typed;
      changed.push(name);
      return was === mine ? there : typed;
    };
    const info = { ...mine.typed.info };
    for (const key of Object.keys(FIELDS) as (keyof BookInfo)[]) {
      Object.assign(info, {
        [key]: keep(FIELDS[key], seen.info[key], info[key], now.info[key]),
      });
    }
    const people = keep(
      "作者、责编和其他人",
      seen.people,
      mine.typed.people,
      now.people,
    );
    const typed = { info, people };
    edited.reread(turn, { ...fresh, value: now }, typed);
    if (same(typed, now)) {
      // 库里已经是这个样子，用不着再写。
      edited.stored();
      return true;
    }
    if (changed.length > 0) {
      this.said.set(
        `这几栏在别处变过：${changed.join("、")}。你填的还在，没动过的栏换成了新的。看一下，再点“存好修改”。`,
      );
      return false;
    }
    if (!store) {
      this.said.set("刚才那次没有存上。你填的还在，要存就再点“存好修改”。");
      return false;
    }
    // 途中把书名清空了的，存不了，留给编辑接着填。
    return info.title.trim() ? this.#write(turn) : false;
  }

  /** 名字改成了。改名途中又改过书目的，那一份里也换上，不当成别处改的。 */
  #nowCalled(person: PersonId, name: string): void {
    const { value } = this.edited;
    if (!value) return;
    const call = (draft: Draft): Draft => ({
      ...draft,
      people: draft.people.map((one) =>
        one.person === person ? { ...one, name } : one,
      ),
    });
    const { typed, from } = value;
    this.edited.set({
      ...value,
      typed: call(typed),
      from: { ...from, value: call(from.value) },
    });
  }

  /**
   * 重读一份，看正改着名的那个人还在不在、现在叫什么。能接着交的返回真；不在了、在别处改过名的，
   * 说清楚，返回假。`was` 是编辑点的时候看到的：重读的这会儿页面可能先读到了，不能照那时的比。
   */
  async #lookAtName(
    turn: number,
    was = this.renaming.value?.from,
  ): Promise<boolean> {
    const { app, renaming } = this;
    let fresh;
    try {
      fresh = await this.#read();
    } catch (caught) {
      if (renaming.is(turn)) app.fail(caught);
      return false;
    }
    app.cache.check(this.#op);
    if (!renaming.is(turn)) return false;
    const { typed, from } = renaming.value!;
    const { id } = typed;
    const one = fresh.value.people.find(({ person }) => person === id);
    if (!one) {
      say(
        app,
        `${from.value.name}已经不在名单里了，“${typed.name.trim()}”存不进去。要留着就先复制下来，再点“不要这个名字”。`,
      );
      return false;
    }
    const there = { ...fresh, value: { id, name: one.name } };
    const told = this.#nowNamed(there, was);
    renaming.reread(turn, there, typed);
    return !told;
  }

  /** 把第 `turn` 稿填的新名字交出去。改成了返回真；没改成的，填的留着。 */
  async #rename(turn: number): Promise<boolean> {
    const { app, renaming } = this;
    this.nameSaid.set(undefined);
    // “存好再回去”时书目可能刚存过；断开过的，手里的版本不是这个进程给的。
    if (!renaming.is(turn) || !(await this.#lookAtName(turn))) return false;
    const { typed, from } = renaming.value!;
    const name = typed.name.trim();
    if (!name) return false;
    if (sameName(typed, from.value)) {
      // 他现在就叫这个名字。
      renaming.stored();
      return true;
    }
    // 重读以后又断了的，这一回不交。
    if (!this.#fresh(from)) {
      this.#notRenamed(turn);
      return false;
    }
    const { id: person } = typed;
    const base = from.version!;
    const sent = renaming.submit(from.epoch);
    let renamed = false;
    await this.#sure.write(
      { name: "library.rename_person", params: { base, person, name } },
      {
        of: `name ${person}`,
        stands: () =>
          this.#stands(base, ({ people }) =>
            people.some(
              (one) => one.person === person && one.name === from.value.name,
            ),
          ),
        moved: async () => {
          if (await this.#lookAtName(turn, from)) this.#notRenamed(turn);
        },
        done: async () => {
          renamed = renaming.is(turn);
          renaming.landed(turn, sent);
          if (renamed) this.nameSaid.set(undefined);
          this.#nowCalled(person, name);
          await this.#refreshOpen();
        },
        failed: (caught) => {
          // 又填过的，这句话说的不是眼前的。
          const now = renaming.value;
          const shown = now?.turn === turn && sameName(now.typed, typed);
          renaming.refused(turn, sent);
          if (shown) this.#notRenamed(turn);
          app.fail(caught, {
            refresh_compare: () => app.cache.check(this.#op),
          });
        },
        doubt: `还不知道人名改成“${name}”了没有。可能已经改了，也可能没有。点“查一下结果”，不会改两遍。`,
        unsure:
          "离开以前改的人名，还不知道改成了没有。看看书目，没改成就再改一次。",
      },
    );
    return renamed;
  }

  #notRenamed(turn: number): void {
    const { value } = this.renaming;
    if (value?.turn !== turn) return;
    this.nameSaid.set(
      `名字没有改成，还是${value.from.value.name}。填的新名字还在，可以再点“改名”。`,
    );
  }
}

export class Desk {
  readonly view: Store<View>;
  readonly #books = new Map<BookId, BookForm>();
  #fresh: NewForm | undefined;

  constructor(private readonly app: App) {
    const into = sessionStorage.getItem(INTO) as BookId | null;
    this.view = new Store<View>(into ? { at: "import", book: into } : LIST);
  }

  show(view: View): void {
    if (view.at === "import") sessionStorage.setItem(INTO, view.book);
    else sessionStorage.removeItem(INTO);
    this.view.set(view);
  }

  /** 摆出这一页。恢复、合并做到一半或者刚做完，回到那里，填着的那一块压在下面。 */
  arrive(): void {
    const { value } = this.view;
    const { at } = packageSession(this.app).state.value.step;
    if (at === "choose" || value.at === "package") return;
    this.show({ at: "package", under: value });
  }

  /** 恢复、合并看完了。下面压着没存的，回到那里接着填。 */
  leavePackage(): void {
    const { value } = this.view;
    const under = value.at === "package" ? value.under : undefined;
    const filling =
      under?.at === "new"
        ? this.#fresh?.unstored
        : under?.at === "book" && this.#books.get(under.book)?.unstored;
    this.show(filling ? under! : LIST);
  }

  /** 这本书删掉了，正看着它的回书库。 */
  leaveBook(book: BookId): void {
    const { value } = this.view;
    if (value.at === "book" && value.book === book) this.show(LIST);
  }

  /** 正要新建的那一本。上一本建好了、不要了，就是新的一张。 */
  get fresh(): NewForm {
    return (this.#fresh ??= new NewForm(this.app, this));
  }

  form(book: BookId): BookForm {
    let form = this.#books.get(book);
    if (!form) {
      this.#books.set(book, (form = new BookForm(this.app, this, book)));
    }
    return form;
  }

  drop(form: Form): void {
    if (form === this.#fresh) this.#fresh = undefined;
    else if (form instanceof BookForm) this.#books.delete(form.book);
  }
}

const desks = new WeakMap<App, Desk>();

export function libraryDesk(app: App): Desk {
  let desk = desks.get(app);
  if (!desk) desks.set(app, (desk = new Desk(app)));
  return desk;
}
