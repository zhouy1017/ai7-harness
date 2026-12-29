// 书库页手里的事，放在页面之外，照 `features/data/session.ts` 的办法挂在 App 上：现在看着哪一块，
// 书目、新建、改人名、添人正填着的字，和正在交的写入。
//
// 书库坏了、打不开时整个画面会换掉，回话也可能晚到。填的只有两种时候才收走：编辑说了不要；存成了，而且
// 框里还是交出去的那一份。草稿有哪几种状态、什么让它变，都在 `sheet.ts`。
//
// 每个操作开始时记下是第几稿，等过一次就核对一次：放弃以后，早先的操作一律作废，不再动草稿，也不再交
// 东西。拿来写的版本号要是现在这个服务进程读给的，不是就先重读、合过再交。
//
// 没等到回话的，“查一下结果”只读不写：读到的正是交出去的那一份，照存成了办；不是，就说没有存上，填的留着，
// 由编辑自己再点一次。

import type { BookDetail } from "../../generated/BookDetail";
import type { BookId } from "../../generated/BookId";
import type { BookInfo } from "../../generated/BookInfo";
import type { BookPerson } from "../../generated/BookPerson";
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
import {
  asDraft,
  type Draft,
  holds,
  merge,
  NOTHING,
  same,
  written,
} from "./details";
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

export const NOBODY: Adding = { role: "author", name: "" };

const sameName = (one: Named, other: Named): boolean =>
  one.id === other.id && one.name.trim() === other.name.trim();

/** 接着的是哪个服务进程。没接上就没有。 */
function epochOf(app: App): ServiceEpoch | undefined {
  const { link } = app.client;
  return link.state === "ready" ? link.epoch : undefined;
}

/** 服务里现在这本书的样子，连着是哪个进程读给的。不在书架上的就没有：没有这一本，或者删掉了。 */
export async function lookUp(
  app: App,
  book: BookId,
): Promise<Seen<BookDetail> | undefined> {
  const epoch = epochOf(app);
  try {
    const params = { book };
    const read = await app.client.read({ name: "library.book", params });
    return { ...read!, epoch };
  } catch (caught) {
    if (toFailure(caught).error.code === "NOT_FOUND") return undefined;
    throw caught;
  }
}

/** 书目里这个人换成这个名字。 */
const called = (draft: Draft, person: PersonId, name: string): Draft => ({
  ...draft,
  people: draft.people.map((one) =>
    one.person === person ? { ...one, name } : one,
  ),
});

const tellChanged = (columns: readonly string[]): string =>
  `这几栏在别处变过：${columns.join("、")}。你填的还在，没动过的栏换成了新的。看一下，再点“存好修改”。`;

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
      this.app.tell("书名还空着，存不了。先写上书名，再存。");
    } else if (adding) {
      this.app.tell(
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
  /** 交出去建过了。库里可能已经有这一本，再建以前先看。 */
  #tried = false;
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
    this.busy.set(true);
    try {
      return await this.#createNow();
    } finally {
      this.busy.set(false);
    }
  }

  async #createNow(): Promise<boolean> {
    const { app, told, draft } = this;
    const { turn } = draft.value!;
    try {
      if (this.#tried) {
        // 上次说不准建成没有，库也可能换过：已经有这一本的，拿填的去建就把它盖掉了。
        const there = await lookUp(app, this.#ids.book);
        if (!draft.is(turn)) return false;
        if (there) return this.#built(there);
      }
      this.#tried = true;
    } catch (caught) {
      if (!told.gone) told.notice = app.fail(caught, { retry: this.build });
      return false;
    }
    const sent = draft.submit(epochOf(app));
    try {
      const { info, people } = sent.value;
      const params = { ...this.#ids, info, people };
      await app.client.act({ name: "library.create_book", params });
      return this.#built({ value: sent.value });
    } catch (caught) {
      const unsure = toFailure(caught).error.code === "OUTCOME_UNKNOWN";
      if (!unsure) draft.refused(turn, sent);
      if (told.gone) app.fail(caught);
      else {
        const check_status = () => this.#check(caught, turn, sent);
        told.notice = app.fail(caught, { retry: this.build, check_status });
      }
      return false;
    }
  }

  /** 说不准建成了没有的：只读一下有没有这本书，不替编辑建。 */
  async #check(
    unsure: unknown,
    turn: number,
    sent: Sent<Draft>,
  ): Promise<void> {
    const { app, told } = this;
    let there;
    try {
      there = await lookUp(app, this.#ids.book);
    } catch {
      if (told.gone) return;
      // 这次没查成，头一次的事还是不知道。
      const again = () => this.#check(unsure, turn, sent);
      told.notice = app.fail(unsure, { check_status: again });
      return;
    }
    if (told.gone) return;
    if (there) {
      app.go(LIBRARY);
      if (this.#built(there)) this.#toBook();
      return;
    }
    this.draft.refused(turn, sent);
    const title = sent.value.info.title.trim();
    told.notice = app.tell(`《${title}》没有建成，可以再建一次。你填的还在。`);
  }

  /**
   * 这本书有了，`made` 是它现在的样子：刚建成的，或者库里本来就有的。填着的和它按栏合，还有不一样的带到
   * 那本书的书目里接着改，过去看，不拿填的盖它。没有带的、也没有要说的返回真。
   */
  #built(made: Seen<BookDetail> | { value: Draft }): boolean {
    this.app.cache.changed("catalog");
    this.told.withdraw();
    if (this.told.gone) return true;
    const { adding } = this;
    const now = "info" in made.value ? made.value : asDraft(made.value);
    const sent = this.draft.value?.sent.map(({ value }) => value) ?? [];
    const { typed, changed } = merge(this.#typed, NOTHING, sent, now);
    const more = !same(typed, now);
    const added = adding.unstored;
    const form = this.desk.form(this.#ids.book);
    if (more) form.edited.open(typed, { ...made, value: now });
    if (added) form.adding.set(adding.value);
    this.draft.stored();
    adding.stored();
    if (!more && !added && changed.length === 0) return true;
    const { title } = now.info;
    form.said.set(
      changed.length > 0
        ? `《${title}》已经在书库里了，没有再建。这几栏和你填的不一样：${changed.join("、")}。你填过的还在框里，没填的照书库里的。看一下，要改就再点“存好修改”。`
        : `《${title}》建好了。你后来填的还在，没有存。看一下，再点“存好修改”。`,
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
  /** 最近交出去的那份书目。连着几次没有回话的，靠它说清是哪一次。 */
  #latest: Sent<Draft> | undefined;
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
    const { typed, sent } = value;
    const { id } = typed;
    const one = there.value.people.find(({ person }) => person === id);
    if (!one) {
      if (!this.renaming.unstored) this.keepName();
      return;
    }
    this.#nowNamed({ ...there, value: { id, name: one.name } });
    // 交出去没等到回话的，读到已经改成了，收起来。没有交过的可能还没填完，等编辑点。
    const handed = sent.some(({ value }) => sameName(value, typed));
    if (handed && !this.renaming.unstored && !this.#saving) this.#nameDone(id);
  }

  /** 改名落定了，没有还要查的：收起来。 */
  #nameDone(id: PersonId): void {
    this.#sure.forget(`name ${id}`);
    this.renaming.stored();
    this.nameSaid.set(undefined);
  }

  /**
   * 正改着名的那个人现在叫什么。`was` 是编辑原先看到的；和它不一样、不是自己改成的、又不是正填着的，
   * 说一声，返回真。
   */
  #nowNamed(there: Seen<Named>, was = this.renaming.value!.from): boolean {
    const { typed, sent } = this.renaming.value!;
    const known = [was, { value: typed }, ...sent].some((one) =>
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
        this.app.tell(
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
    removing.set("sent");
    let base = there.version;
    if (base === undefined || !this.#fresh(there)) {
      try {
        const now = await this.#read();
        if (this.told.gone) return;
        if (!same(asDraft(now.value), asDraft(there.value))) {
          removing.set(undefined);
          app.cache.check(this.#op);
          app.tell(
            `《${title}》现在的样子，和你点删掉的时候不一样了，没有删。看一下，还要删就再点一次。`,
          );
          return;
        }
        base = now.version!;
      } catch (caught) {
        removing.set(undefined);
        app.fail(caught);
        return;
      }
    }
    const params = { base, book, shelf: "removed" } as const;
    const removed = (): void => {
      app.cache.changed("catalog");
      if (this.told.gone) return;
      this.close();
      this.desk.leaveBook(book);
    };
    await this.#sure.write(
      { name: "library.shelve_book", params },
      {
        of: "removal",
        may: () => {
          const free = this.#release(
            `《${title}》还有没存好的文字、批注或还没做完的一步，没有删掉。先打开它，等存好了再删。`,
          );
          if (!free) removing.set(undefined);
          return free;
        },
        done: removed,
        check: async () => {
          const still = await lookUp(app, book);
          return () => {
            if (still) {
              app.cache.changed("catalog");
              if (this.told.gone) return;
              removing.set(undefined);
              app.tell(
                `《${title}》没有删掉，还在书库里。还要删，就再点一次“确认删掉”。`,
              );
            } else if (
              this.#release(
                `《${title}》已经不在书库里了，可是它还有没存好的文字、批注或还没做完的一步。先打开它，把要留的另存出来。`,
              )
            ) {
              removed();
            }
          };
        },
        failed: (caught) => {
          removing.set(undefined);
          app.fail(caught, {
            refresh_compare: () => app.cache.changed("catalog"),
          });
        },
        unknown: () => removing.set("unknown"),
        doubt: `还不知道《${title}》删掉了没有。可能已经删了，也可能没有。点“查一下结果”，只去看，不会再删。`,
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

  /** 打开着的那一页先放掉。还有没落定的放不掉，照 `held` 说一声，返回假。 */
  #release(held: string): boolean {
    if (this.app.release(this.book)) return true;
    this.app.tell(held);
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

  /** 这本书不在书库里了，`what` 是没有地方存的那一样。填的留着，不交。 */
  #tellGone(title: string, what: string): void {
    this.app.cache.check(this.#op);
    this.app.tell(
      `《${title}》已经不在书库里了，${what}。填的还在，要留着就先复制下来。`,
    );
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

  /**
   * 写成了：这一页、打开着的稿件页先摆写成的样子，再去重读。没有重读成的，摆着的也不是旧的，这一页上
   * 另说一句。
   */
  async #show(change: (book: BookDetail) => BookDetail): Promise<void> {
    const { cache } = this.app;
    const now = cache.wrote(this.#op, change);
    cache.changed("catalog");
    const session = this.app.session(this.book);
    if (!session) return;
    if (now) session.book.set(now.summary);
    const found = await lookUp(this.app, this.book).catch(() => undefined);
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
    const sent = (this.#latest = edited.submit(from.epoch));
    let stored = false;
    /** 存成了 `one` 这一份。`there` 是查结果时读到的。 */
    const landed = async (
      there?: Seen<BookDetail>,
      one = sent,
    ): Promise<void> => {
      stored = edited.is(turn);
      edited.landed(
        turn,
        one,
        there && { ...there, value: asDraft(there.value) },
      );
      if (stored) this.said.set(undefined);
      await this.#show((book) => there?.value ?? written(book, one.value));
    };
    await this.#sure.write(
      { name: "library.change_book", params: { base, book, info, people } },
      {
        of: "details",
        done: () => landed(),
        check: async () => {
          const there = await lookUp(app, book);
          return () => {
            if (!there) {
              const { title } = from.value.info;
              return this.#tellGone(title, "刚才改的书目没有地方存");
            }
            const now = asDraft(there.value);
            if (holds(now, sent.value)) return landed(there);
            // 库里一直没变的不算：后来交的正好是原来的样子，存没存上看不出来。
            const later = holds(now, from.value)
              ? undefined
              : edited.later(turn, sent, (one) => holds(now, one));
            if (later) {
              const shown = landed(there, later);
              if (!edited.value) this.#sure.forget("details");
              this.said.set(
                `早先那次没有存上，后来那次存好了。${edited.unstored ? "你又填的还在，要存就再点“存好修改”。" : ""}`,
              );
              return shown;
            }
            app.cache.check(this.#op);
            const mine = edited.value;
            const changed = this.#merge(turn, there);
            if (!mine || !changed) return;
            const done = !edited.unstored;
            if (done) {
              this.#sure.forget("details");
              edited.stored();
            }
            const which = sent === this.#latest ? "刚才" : "早先";
            this.said.set(
              `${which}那次没有存上。${
                done && !same(mine.typed, mine.from.value)
                  ? "书库里已经和你填的一样了，不用再存。"
                  : changed.length > 0
                    ? tellChanged(changed)
                    : done
                      ? "书库里还是现在这个样子。"
                      : "你填的还在，要存就再点“存好修改”。"
              }`,
            );
          };
        },
        failed: async (caught) => {
          edited.refused(turn, sent);
          const stale =
            caught instanceof ServiceFailure &&
            caught.error.code === "EDIT_STALE";
          if (!stale) app.fail(caught);
          else if (edited.is(turn)) stored = await this.#rebase(turn);
        },
        unsure:
          "离开以前存的那次修改，还不知道存上了没有。看看书目，没存上就再改一次。",
      },
    );
    return stored;
  }

  /** 读到的 `there` 和第 `turn` 稿合好，往后照它改。返回在别处变过的几栏；不是这一稿了就没有。 */
  #merge(turn: number, there: Seen<BookDetail>): string[] | undefined {
    const mine = this.edited.value;
    if (mine?.turn !== turn) return undefined;
    const now = asDraft(there.value);
    const sent = mine.sent.map(({ value }) => value);
    const { typed, changed } = merge(mine.typed, mine.from.value, sent, now);
    this.edited.reread(turn, { ...there, value: now }, typed);
    return changed;
  }

  /**
   * 书目在别处变了（多半是后台刚数完字数），或者换过服务进程：重读一份，编辑填的留着，没动过的栏换成
   * 新的。表里的栏一样都没变就照着新的一版直接存。存成了返回真。
   */
  async #rebase(turn: number): Promise<boolean> {
    const { app, edited } = this;
    let there;
    try {
      there = await this.#read();
    } catch (caught) {
      if (edited.is(turn)) app.fail(caught);
      return false;
    }
    app.cache.check(this.#op);
    // 读的这会儿编辑可能又填了，也可能说了不要：照这时眼前的来，不是这一稿就算了。
    const changed = this.#merge(turn, there);
    if (!changed) return false;
    if (!edited.unstored) {
      // 库里已经是这个样子，也没有还在路上的，用不着再写，早先那几次也不用再查。
      this.#sure.forget("details");
      edited.stored();
      return true;
    }
    if (changed.length > 0) {
      this.said.set(tellChanged(changed));
      return false;
    }
    // 途中把书名清空了的，存不了，留给编辑接着填。
    return edited.value!.typed.info.title.trim() ? this.#write(turn) : false;
  }

  /** 名字改成了。改名途中又改过书目的，那一份里也换上，不当成别处改的。 */
  #nowCalled(person: PersonId, name: string): void {
    const { value } = this.edited;
    if (!value) return;
    const { typed, from } = value;
    this.edited.set({
      ...value,
      typed: called(typed, person, name),
      from: { ...from, value: called(from.value, person, name) },
    });
  }

  /**
   * 照读到的 `there` 看正改着名的那个人还在不在、现在叫什么。能接着交的返回真；不在了、在别处改过名的，
   * 说清楚，返回假。`was` 是编辑点的时候看到的：重读的这会儿页面可能先读到了，不能照那时的比。
   */
  #lookAtName(
    turn: number,
    there: Seen<BookDetail>,
    was: Seen<Named>,
  ): boolean {
    const { app, renaming } = this;
    app.cache.check(this.#op);
    if (!renaming.is(turn)) return false;
    const { typed, from } = renaming.value!;
    const { id } = typed;
    const one = there.value.people.find(({ person }) => person === id);
    if (!one) {
      app.tell(
        `${from.value.name}已经不在名单里了，“${typed.name.trim()}”存不进去。要留着就先复制下来，再点“不要这个名字”。`,
      );
      return false;
    }
    const now = { ...there, value: { id, name: one.name } };
    const told = this.#nowNamed(now, was);
    renaming.reread(turn, now, typed);
    return !told;
  }

  /** 把第 `turn` 稿填的新名字交出去。改成了返回真；没改成的，填的留着。 */
  async #rename(turn: number): Promise<boolean> {
    const { app, renaming } = this;
    this.nameSaid.set(undefined);
    if (!renaming.is(turn)) return false;
    const was = renaming.value!.from;
    // “存好再回去”时书目可能刚存过；断开过的，手里的版本不是这个进程给的。
    let seen;
    try {
      seen = await this.#read();
    } catch (caught) {
      if (renaming.is(turn)) app.fail(caught);
      return false;
    }
    if (!this.#lookAtName(turn, seen, was)) return false;
    const { title } = seen.value.summary.info;
    const { typed, from } = renaming.value!;
    const { id: person } = typed;
    const of = `name ${person}`;
    const name = typed.name.trim();
    if (!name) return false;
    if (!renaming.unstored) {
      // 他现在就叫这个名字，也没有还在路上的，早先那几次不用再查。
      this.#nameDone(person);
      return true;
    }
    // 重读以后又断了的，这一回不交。
    if (!this.#fresh(from)) {
      this.#notRenamed(turn, name, from.value.name);
      return false;
    }
    const base = from.version!;
    const sent = renaming.submit(from.epoch);
    let renamed = false;
    /** 改成了 `one` 这一份。`there` 是查结果时读到的。 */
    const landed = async (
      there?: Seen<BookDetail>,
      one = sent,
    ): Promise<void> => {
      const name = one.value.name.trim();
      renamed = renaming.is(turn);
      renaming.landed(turn, one, there && { ...there, value: one.value });
      if (renamed) this.nameSaid.set(undefined);
      this.#nowCalled(person, name);
      await this.#show(
        (book) =>
          there?.value ?? written(book, called(asDraft(book), person, name)),
      );
    };
    await this.#sure.write(
      { name: "library.rename_person", params: { base, person, name } },
      {
        of,
        done: () => landed(),
        check: async () => {
          const there = await lookUp(app, this.book);
          return () => {
            if (!there) {
              return this.#tellGone(title, "人名改成没有，在这里看不到");
            }
            const one = there.value.people.find((one) => one.person === person);
            if (one?.name === name) return landed(there);
            // 名字一直没变的不算，见 `#write`。
            const later =
              one &&
              one.name !== from.value.name &&
              renaming.later(turn, sent, (its) =>
                sameName(its, { id: person, name: one.name }),
              );
            if (later) {
              const shown = landed(there, later);
              const open = !!renaming.value;
              if (!open) this.#nameDone(person);
              (open ? this.nameSaid : this.said).set(
                `名字没有改成“${name}”，后来改的“${one.name}”存好了。${open ? "你又填的还在，要改就再点“改名”。" : ""}`,
              );
              return shown;
            }
            if (!this.#lookAtName(turn, there, from)) return;
            const now = renaming.value!;
            if (renaming.unstored || sameName(now.typed, from.value)) {
              return this.#notRenamed(turn, name, from.value.name);
            }
            this.#nameDone(person);
            this.said.set(
              `名字没有改成“${name}”。书库里已经和你填的一样了，不用再改。`,
            );
          };
        },
        failed: (caught) => {
          // 又填过的，这句话说的不是眼前的。
          const now = renaming.value;
          const shown = now?.turn === turn && sameName(now.typed, typed);
          renaming.refused(turn, sent);
          if (shown) this.#notRenamed(turn, name, from.value.name);
          app.fail(caught, {
            refresh_compare: () => app.cache.check(this.#op),
          });
        },
        doubt: `还不知道人名改成“${name}”了没有。可能已经改了，也可能没有。点“查一下结果”，只去看，不会再改。`,
        unsure:
          "离开以前改的人名，还不知道改成了没有。看看书目，没改成就再改一次。",
      },
    );
    return renamed;
  }

  /** 交出去的 `name` 没有改成。填的是原来的名字，交它是为了把前面说不准的那次定下来。`was` 是交的时候叫什么。 */
  #notRenamed(turn: number, name: string, was: string): void {
    const { value } = this.renaming;
    if (value?.turn !== turn) return;
    const { typed, from } = value;
    if (name === from.value.name) {
      this.nameSaid.set(
        `这次没有交成，名字还是${name}。要定下来，就再点一次“改名”。`,
      );
      return;
    }
    const again = sameName(typed, from.value)
      ? ""
      : "填的新名字还在，可以再点“改名”。";
    this.nameSaid.set(
      `名字没有改成“${name}”，${from.value.name === was ? "还是" : "现在是"}${from.value.name}。${again}`,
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
