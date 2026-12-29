// 书库页手里的事，放在页面之外，照 `features/data/session.ts` 的办法挂在 App 上：现在看着哪一块，
// 书目、新建、改人名、添人正填着的字，和正在交的写入。
//
// 书库坏了、打不开时整个画面会换掉，回话也可能晚到。填的只有两种时候才收走：编辑说了不要；存成了，而且
// 框里还是交出去的那一份。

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

/** 改过还没存的书目资料。 */
type Edited = Draft & {
  /** 开始改时的样子。 */
  seen: Draft;
  /** 照的是哪一版。没有就是还没有对过现在的，存以前先对一遍。 */
  base?: DataVersion;
  /** 那一版是哪个服务进程给的。换过一个，书库可能是恢复回来的，版本号一样也不算数。 */
  epoch?: ServiceEpoch;
};

/** 正在改的人名。 */
export interface Renaming {
  id: PersonId;
  name: string;
  /** 现在的名字。那个人已经从名单里去掉了，就没有。 */
  was?: string;
  /** 上一次点了没有改成。 */
  failed?: boolean;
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

const FIELDS: Record<keyof BookInfo, string> = {
  title: "书名",
  number: "本社书号",
  series: "书系",
  volume: "第几册",
  stage: "阶段",
};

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
      name.trim() ? `要添的人“${name.trim()}”` : undefined,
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
  readonly draft: Held<Draft>;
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
    this.draft = new Held<Draft>(app, this.at, (draft) =>
      same(draft, NOTHING) ? undefined : "正要新建的那本书",
    );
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
    if (!this.ready((this.draft.value ?? NOTHING).info)) return false;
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
    const sent = this.draft.value ?? NOTHING;
    const title = sent.info.title.trim();
    try {
      const { info, people } = sent;
      const params = { ...this.#ids, info, people };
      await app.client.act({ name: "library.create_book", params });
      return this.#built(sent);
    } catch (caught) {
      if (told.gone) app.fail(caught);
      else {
        const check_status = () => this.#check(caught, title);
        told.notice = app.fail(caught, { retry: this.build, check_status });
      }
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  /** 说不准建成了没有的：只读一下有没有这本书，不替编辑建。 */
  async #check(unsure: unknown, title: string): Promise<void> {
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
        const again = () => this.#check(unsure, title);
        told.notice = app.fail(unsure, { check_status: again });
        return;
      }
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
    const [now, adding] = [this.draft.value, this.adding];
    if (!now || (same(now, made) && !adding.unstored)) return true;
    const form = this.desk.form(this.#ids.book);
    if (!same(now, made)) form.edited.set({ ...now, seen: made });
    form.adding.set(adding.value);
    form.said.set(
      `《${made.info.title}》建好了。你后来填的还在，没有存。看一下，再点“存好修改”。`,
    );
    this.#toBook();
    return false;
  }
}

/** 一本书的书目。 */
export class BookForm extends Form {
  readonly edited: Held<Edited>;
  readonly renaming: Held<Renaming>;
  /** 表下面要说给编辑的一句。 */
  readonly said = new Store<string | undefined>(undefined);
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
    this.edited = new Held<Edited>(app, this.at, (edited) =>
      same(edited, edited.seen)
        ? undefined
        : `《${edited.seen.info.title}》的书目资料`,
    );
    this.renaming = new Held<Renaming>(app, this.at, ({ name, was }) =>
      was === undefined || name === was ? undefined : `${was}的新名字`,
    );
  }

  override get held(): readonly Kept[] {
    return [this.edited, this.renaming, this.adding];
  }

  /** 编辑改了书目。`value` 是现在存着的，照的是 `version` 这一版。 */
  change(next: Draft, value: BookDetail, version: DataVersion): void {
    const { base, epoch, seen } = this.edited.value ?? {
      base: version,
      epoch: this.#epoch,
      seen: asDraft(value),
    };
    const { info, people } = next;
    this.edited.set({ info, people, base, epoch, seen });
  }

  /** 放弃修改。 */
  readonly giveUp = (): void => {
    this.#sure.forget("details");
    this.edited.set(undefined);
    this.said.set(undefined);
  };

  /** 不改名了。 */
  readonly keepName = (): void => {
    const { value } = this.renaming;
    if (value) this.#sure.forget(`name ${value.id}`);
    this.renaming.set(undefined);
  };

  /** 名单换了新的：正改着的那个人现在叫什么，跟着换。 */
  follow(people: readonly BookPerson[]): void {
    const { value } = this.renaming;
    const was = people.find(({ person }) => person === value?.id)?.name;
    if (value && value.was !== was) this.renaming.set({ ...value, was });
  }

  /** 存书目。存成了返回真。 */
  readonly store = async (): Promise<boolean> => {
    if (!this.edited.value) return true;
    this.said.set(undefined);
    return this.#alone(() => this.#write());
  };

  /** 改人名，`base` 是看到的那一版。改成了返回真。 */
  readonly rename = (base: DataVersion): Promise<boolean> =>
    this.#alone(() => this.#rename(base));

  protected override async save(): Promise<boolean> {
    // 正存着的等它，不交两遍；没存成的它自己会说，不替编辑再存。
    if (this.#saving && !(await this.#saving)) return false;
    const { edited } = this;
    if (!this.ready(edited.unstored ? edited.value!.info : undefined)) {
      return false;
    }
    if (edited.unstored && !(await this.store())) return false;
    const { value: renaming } = this.renaming;
    if (renaming && this.renaming.unstored) {
      if (!renaming.name.trim()) {
        say(
          this.app,
          `${renaming.was}的新名字还空着，存不了。写上新名字，或者点“不改了”。`,
        );
        return false;
      }
      try {
        // 书目刚存过，看到的那一版已经旧了。
        const fresh = await this.app.client.read(this.#op);
        if (!(await this.rename(fresh!.version))) return false;
      } catch (caught) {
        this.app.fail(caught);
        return false;
      }
    }
    // 存的途中又填了的，不能走。
    return !this.unstored;
  }

  /** 删掉这本书，没存的先问过。`version` 是看到的那一版。 */
  remove(title: string, version: DataVersion): void {
    this.app.leavePart(this.held, {
      words: { drop: "不要了，删掉", stay: "先不删" },
      go: () => !this.told.gone && this.#remove(title, version),
    });
  }

  /** 填着的等真删掉了才收：没删成，还能接着填。 */
  async #remove(title: string, version: DataVersion): Promise<void> {
    const { app, book, removing } = this;
    const params = { base: version, book, shelf: "removed" } as const;
    await this.#sure.write(
      { name: "library.shelve_book", params },
      {
        of: "removal",
        may: (again) => {
          const free = this.#release(title, again);
          if (free) removing.set("sent");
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

  /** 接着的是哪个服务进程。 */
  get #epoch(): ServiceEpoch | undefined {
    const link = this.app.link.value;
    return link.state === "ready" ? link.epoch : undefined;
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

  /** 把眼前填的存下去。存成了返回真。 */
  async #write(): Promise<boolean> {
    const { app, book } = this;
    const mine = this.edited.value!;
    const { base, info, people } = mine;
    if (base === undefined || mine.epoch !== this.#epoch) {
      return this.#rebase();
    }
    let stored = false;
    await this.#sure.write(
      { name: "library.change_book", params: { base, book, info, people } },
      {
        of: "details",
        done: async () => {
          // 存的这一份以后又改过的留着，拿刚存的当底接着比。
          stored = true;
          const now = this.edited.value;
          this.edited.set(
            now && !same(now, mine)
              ? { ...now, seen: { info, people } }
              : undefined,
          );
          this.said.set(undefined);
          await this.#refreshOpen();
        },
        failed: async (caught) => {
          const stale =
            caught instanceof ServiceFailure &&
            caught.error.code === "EDIT_STALE";
          if (stale) stored = await this.#rebase();
          else app.fail(caught);
        },
        unsure:
          "离开以前存的那次修改，还不知道存上了没有。看看书目，没存上就再改一次。",
      },
    );
    return stored;
  }

  /**
   * 书目在别处变了（多半是后台刚数完字数）：编辑填的留着，没动过的栏换成新的。
   * 表里的栏一样都没变的，照着新的一版直接再存。
   */
  async #rebase(): Promise<boolean> {
    const { app } = this;
    let fresh;
    try {
      fresh = await app.client.read(this.#op);
    } catch (caught) {
      app.fail(caught);
      return false;
    }
    app.cache.check(this.#op);
    // 读的这会儿编辑可能又填了，也可能说了不要：照这时眼前的来。
    const mine = this.edited.value;
    if (!fresh || !mine) return false;
    const now = asDraft(fresh.value);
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
    const info = { ...mine.info };
    for (const key of Object.keys(FIELDS) as (keyof BookInfo)[]) {
      Object.assign(info, {
        [key]: keep(
          FIELDS[key],
          mine.seen.info[key],
          mine.info[key],
          now.info[key],
        ),
      });
    }
    const people = keep(
      "作者、责编和其他人",
      mine.seen.people,
      mine.people,
      now.people,
    );
    const base = fresh.version;
    this.edited.set({ info, people, base, epoch: this.#epoch, seen: now });
    if (changed.length > 0) {
      this.said.set(
        `这几栏在别处变过：${changed.join("、")}。你填的还在，没动过的栏换成了新的。看一下，再点“存好修改”。`,
      );
      return false;
    }
    // 途中把书名清空了的，存不了，留给编辑接着填。
    return info.title.trim() ? this.#write() : false;
  }

  /** 名字改成了。改名途中又改过书目的，那一份里也换上，不当成别处改的。 */
  #nowCalled(person: PersonId, name: string): void {
    const { value } = this.edited;
    if (!value) return;
    const call = (people: BookPerson[]) =>
      people.map((one) => (one.person === person ? { ...one, name } : one));
    const { people, seen } = value;
    this.edited.set({
      ...value,
      people: call(people),
      seen: { ...seen, people: call(seen.people) },
    });
  }

  /** 没改成的，填的新名字留着。 */
  async #rename(base: DataVersion): Promise<boolean> {
    const { app } = this;
    const sent = this.renaming.value!;
    const { id: person } = sent;
    const name = sent.name.trim();
    let renamed = false;
    /** 框里还是交出去的那一份才动它。 */
    const settle = (change: (now: Renaming) => Renaming | undefined): void => {
      const now = this.renaming.value;
      if (now?.id === person && now.name === sent.name) {
        this.renaming.set(change(now));
      }
    };
    settle((now) => ({ ...now, failed: undefined }));
    await this.#sure.write(
      { name: "library.rename_person", params: { base, person, name } },
      {
        of: `name ${person}`,
        done: async () => {
          renamed = true;
          settle(() => undefined);
          this.#nowCalled(person, name);
          await this.#refreshOpen();
        },
        failed: (caught) => {
          settle((now) => ({ ...now, failed: true }));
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
