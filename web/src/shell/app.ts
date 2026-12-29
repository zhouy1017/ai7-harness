import type { BookId } from "../generated/BookId";
import type { BookSummary } from "../generated/BookSummary";
import type { ImportId } from "../generated/ImportId";
import type { Position } from "../generated/Position";
import type { ServiceError } from "../generated/ServiceError";
import { packageSession } from "../pages/library/session";
import { type Kept, LocalDrafts, worst } from "../pages/manuscript/localDrafts";
import {
  Session,
  type Step,
  tellOfCards,
  undone,
} from "../pages/manuscript/session";
import { versionsOf } from "../pages/versions/state";
import { type Link, ServiceClient } from "../transport/client";
import { ServiceFailure } from "../transport/frame";
import {
  type Dropped,
  type Host,
  type Picked,
  toFailure,
} from "../transport/host";
import { randomId } from "../transport/id";
import { Cache } from "./cache";
import { recall, remember } from "./memory";
import { errorText } from "./errorText";
import {
  type Button,
  errorNotice,
  type Notice,
  type Steps,
  unopened,
} from "./nextStep";
import { Operations } from "./operations";
import { RECENT_BOOKS } from "./recentBooks";
import {
  BOOK_PAGES,
  type BookPage,
  type BookRoute,
  keyOf,
  pagesToResend,
  type Route,
} from "./routes";
import { Store } from "./store";
import { Tasks } from "./tasks";

/** 要关窗口时，最多等保存多久。要比壳的 `close_grace` 短，页面才来得及答复。 */
const CLOSE_WAIT_MS = 3000;
/** 恢复、合并结束后这么久以内断开的，是换库重启。 */
const SWAP_MS = 5000;
/** 断开这么久还没接上，才弹出来说。平常一下就接上了，不去打扰。 */
const OUTAGE_MS = 1500;
/** 服务还在打开数据时，一次没读到，隔这么久再读。 */
const PREPARING_MS = 1000;
/**
 * 同时留着几本书的页面，连刚看过的那本在内；收起来的一共最多占多少内存，单位 MB，是估的。
 * 定这两个数的依据见 `docs/0.9/trials/r2-long-manuscript.md`（FR-MS-037）。
 */
const KEPT_BOOKS = 3;
const KEPT_MB = 60;

export const FILE_NOT_READ = "这次没有读完，原文件没有动。再选一次文件。";

const STAYING =
  "窗口先不关了。眼前的字都会接着存，刚才说不要的也在内，不想要的可以撤销。";

/** 书目读不成时说的话。重启前留下的话写在 `before`，后面的字变了重说时不丢。 */
interface Unread {
  error: ServiceError;
  before: string;
  notice: Notice;
}

/** 一次关窗口的问话。照最新的情形重说时换 `notice`，还是这一次。 */
interface Asked {
  notice: Notice;
  /** 点了“另存后关闭”，正做着。 */
  closing: boolean;
  /** 问着的时候，有一样没存的不是存成的，见 `App.gaveUp`。这时不能说都存好了。 */
  dropped: boolean;
  /** 编辑选了保住，稿件那边已经照他选的办好了，见 `App.#leaveKeeping`。 */
  kept?: Keeping;
}

interface Keeping {
  /** 选的是另存成文件，不是只留在本机。 */
  copied: boolean;
  /** 选的时候还没做成、没存的，见 `App.#leave`。 */
  decided: ReadonlySet<Step | Unstored>;
}

/** 一页上填了还没有存、本机也没有记着的东西。每改一下换一个新的，见 `App.holdUnstored`。 */
export interface Unstored {
  /** 跟编辑怎么叫它，后面接“还没有存好”。 */
  readonly what: string;
  /** 回到哪一页能接着填。 */
  readonly route: Route;
  /** 到了那一页，把填着它的那一块摆出来。 */
  readonly open?: () => void;
}

/** 一页里眼前这一块要换掉了，见 `App.leavePart`。 */
export interface Parting {
  /** 没有没存的，或者编辑说了不要：走。 */
  go: () => unknown;
  /** 存一下，都存成了返回真，才走；没存成的由它自己说清。这里存不了的不给。 */
  save?: () => Promise<boolean>;
  /** 三个按钮上写什么。 */
  words: { save?: string; drop: string; stay: string };
}

interface Leaving {
  sessions: ReadonlySet<Session>;
  cleared: boolean;
  /** 说了以后编辑又改了稿件、又写了批注。 */
  edited: boolean;
  asked?: Notice;
}

/**
 * 整个窗口的状态，放在组件之外：连接、缓存、长操作、打开着的书，和现在在哪一页。
 * 组件只把它画出来。各页用 `useApp()` 拿到它。
 */
export class App {
  readonly host: Host;
  /** 写和办事直接找它；读用 `useRead`，走缓存。 */
  readonly client: ServiceClient;
  readonly cache: Cache;
  readonly operations: Operations;
  readonly tasks = new Tasks();
  /**
   * 还没做好的入口摆不摆出来，见 `routes.ts` 的 `unfinished`。产品里没有地方打开它，只有用例打开。
   * 做好的页里还没做好的那一块，也照它藏着。
   */
  readonly showsUnfinished = new Store(false);
  readonly link = new Store<Link>({ state: "connecting" });
  /** 现在在哪一页。头一次还没读到书目时没有。 */
  readonly route = new Store<Route | undefined>(undefined);
  /** 去过的页，一直留着，只收起来（ADR 0004 第 3 条）。 */
  readonly visited = new Store<Route[]>([]);
  /** 和哪本书都没有关系的提示。书自己的在 `Session` 里，这一条盖在它上面。 */
  readonly notice = new Store<Notice | undefined>(undefined);
  /**
   * 早先几件写入没等到回话、还没有着落的提示。后来又有一件也没等到，`notice` 让给它，它们跟在后面，
   * 哪一条都看得到。
   */
  readonly doubts = new Store<readonly Notice[]>([]);
  /** 后台服务断开了、停下了：出了什么事，哪些没保存，怎么办。只有这一处说（FR-MS-060）。 */
  readonly outage = new Store<Notice | undefined>(undefined);
  #outageSoon: ReturnType<typeof setTimeout> | undefined;
  /** 因为换了库，服务正在重启。不当成出错说。 */
  readonly reopening = new Store(false);
  #swappedAt = -Infinity;
  #willRestart = false;
  /** 重新接上以后也不收走的提示。 */
  #sticky: Notice | undefined;
  /**
   * 说着被断开打断的那件事的提示的按钮：重新接上也不收。
   * 记按钮不记整条：前面拼了别的话，还是这一条。
   */
  #unsettled: Button[] | undefined;
  /** 读、比的时候被断开，说着“没做完”的那一条。下回做成了收走。 */
  #cut: Notice | undefined;
  /** 接上过几次。 */
  #linked = 0;
  #unread: Unread | undefined;
  /** 进过只能恢复的画面，好了以后到书库看结果。 */
  #restoreOnly = false;
  /** 这次接上以后，数据说准以前书目没读成：说准了要补读。 */
  #booksMissed = false;
  /** 留着的书，刚看过的在最后。 */
  readonly #sessions = new Map<BookId, Session>();
  /** 换过服务进程，作废了，字存好就放掉的。先回到那本书的，已经整份核对过，就接着用。 */
  #voided = new Set<Session>();
  /** 各页登记的没存的东西，一处一份，照头一次登记的先后。 */
  readonly #unstored = new Map<object, Unstored>();
  /** 眼前正问着要不要离开的那一块。 */
  #parting: { notice: Notice; ask: () => void } | undefined;
  /** 各页滚到了哪里。 */
  readonly #scroll = new Map<string, number>();
  #connected = false;
  /** 已经叫过去补交草稿的页，见 `routes.ts` 的 `resend`。 */
  readonly #resent = new Set<string>();
  #opening = false;
  /** 拖进来的稿件，第几份。 */
  #droppedIn = 0;
  /** 拖进窗口的那一份正在读，还没有交给导入页。 */
  readonly readingDropped = new Store(false);
  #closing = false;
  /**
   * 眼前正问着关不关窗口。收起来了、给别的话盖掉了，就是撤销了，不再有。凡是等过一会儿才答应关的，
   * 答以前都要核对还是不是原来那一次。
   */
  #asked: Asked | undefined;
  /**
   * 编辑说了不要，窗口正要关：清掉了没有。没清掉，问他怎么办的那条提示是 `asked`；
   * 它一收起来，不管是点了“先不关”、又改了稿件，还是给别的话盖掉，就是不关了。
   */
  #leaving: Leaving | undefined;

  constructor(host: Host) {
    this.host = host;
    this.notice.subscribe((now) => {
      if (this.#asked && now !== this.#asked.notice) {
        this.#asked = undefined;
        this.#forgetRefused();
      }
      if (this.#parting && now !== this.#parting.notice) {
        this.#parting = undefined;
      }
      const asked = this.#leaving?.asked;
      if (!asked || now === asked) return;
      this.#stay();
      // 给别的话盖掉的，两句一起说。这时还正在通知各处，等通知完再换。
      queueMicrotask(() => {
        if (this.notice.value !== now) return;
        this.notice.set(
          now ? { ...now, text: `${STAYING}${now.text}` } : this.#staying,
        );
      });
    });
    this.client = new ServiceClient(host, {
      onLink: (link) => this.#onLink(link),
      onChanged: (partition) => {
        this.cache.changed(partition.area);
        const { book } = partition;
        if (book) this.#sessions.get(book)?.changed(partition);
      },
      onMissed: () => {
        this.cache.missed();
        this.tasks.forget();
        void this.operations.sync();
        for (const session of this.#sessions.values()) session.missed();
      },
      onOperation: (operation) => this.operations.told(operation),
      onTask: (task) => this.tasks.told(task),
      onCloseAsked: () => void this.#close(),
      onWritten: (op) => {
        // 书删掉了，写到一半的批注也不要了，找回来时不再摆出来。
        const removed =
          op.name === "library.shelve_book" && op.params.shelf === "removed";
        if (!removed) return;
        void new LocalDrafts().dropAllHalf(op.params.book).catch(() => {});
      },
      onDropped: (dropped) => this.#takeDropped(dropped),
    });
    this.cache = new Cache(this.client);
    this.operations = new Operations(this.client, () => this.swapped(false));
    this.showsUnfinished.subscribe(() => this.#resend());
  }

  /** 叫各页把本机留着、没交上的草稿接着交，没去过的也叫。每页一次，还收着的等摆出来。 */
  #resend(): void {
    if (this.link.value.state !== "ready") return;
    const { judged, system } = this.operations;
    if (!judged.value || system.value?.data !== "ready") return;
    for (const [name, entry] of pagesToResend()) {
      if (this.#resent.has(name) || !this.offers(entry)) continue;
      this.#resent.add(name);
      entry.resend(this);
    }
  }

  /** 一次恢复或合并结束了。`restarting` 是服务说了马上重启。 */
  swapped(restarting: boolean): void {
    this.#swappedAt = performance.now();
    this.#willRestart ||= restarting;
  }

  /** 眼前这条提示，服务重启以后还要看得到。 */
  stick(): void {
    this.#sticky = this.notice.value;
  }

  /** 到这一页。记下离开的那一页滚到哪里，回来时还在原处。 */
  go(route: Route): void {
    const from = this.route.value;
    if (from) this.#scroll.set(keyOf(from), scrollY);
    const key = keyOf(route);
    if (!this.visited.value.some((one) => keyOf(one) === key)) {
      this.visited.set([...this.visited.value, route]);
    }
    this.route.set(route);
    if (!("book" in route)) return;
    const { book, page } = route;
    remember(book, { page });
    const session = this.#sessions.get(book);
    if (!session) return;
    this.#voided.delete(session);
    this.#sessions.delete(book);
    this.#sessions.set(book, session);
    this.makeRoom();
  }

  scrollOf(route: Route): number {
    return this.#scroll.get(keyOf(route)) ?? 0;
  }

  /**
   * 打开一本书，回到上次的那个工作区（FR-LIB-004），没有记过就是稿件；`page` 是指定去哪里。
   * 已经开着的不重新装。
   */
  open(book: BookSummary, page?: BookPage): void {
    if (!this.#sessions.has(book.id)) {
      this.#sessions.set(book.id, new Session(this, book));
    }
    const last = recall(book.id).page;
    const known = (Object.keys(BOOK_PAGES) as BookPage[]).find(
      (one) => one === last && this.offers(BOOK_PAGES[one]),
    );
    this.go({ page: page ?? known ?? "manuscript", book: book.id });
  }

  /** 这个入口现在摆不摆出来。 */
  offers({ unfinished }: { unfinished?: boolean }): boolean {
    return !unfinished || this.showsUnfinished.value;
  }

  /** 到一本书里的这一页。书还没打开的先打开；没打开成，告诉编辑，哪里也不去。 */
  async visit(route: BookRoute): Promise<Session | undefined> {
    const { book } = route;
    if (!this.session(book)) {
      try {
        const op = { name: "library.book" as const, params: { book } };
        const read = await this.client.read(op);
        this.open(read!.value.summary, route.page);
      } catch (caught) {
        this.fail(caught);
        return;
      }
    }
    this.go(route);
    return this.session(book);
  }

  /**
   * 到稿件里的这一处，把那几个字选中。任务、审阅、文档各页跳回稿件都用它。
   *
   * 稿件页藏着时叫它不滚动，所以先去那一页，等它摆出来、装好了再叫。`quote` 是原来的那几个字，
   * 见 `Session.jump`。
   */
  async showPlace(book: BookId, at: Position, quote?: string): Promise<void> {
    const session = await this.visit({ page: "manuscript", book });
    if (!session) return;
    versionsOf(session).leave();
    const wait = (): void => {
      // 等的时候编辑去了别处，就算了。
      if (this.current !== session) return;
      if (this.route.value!.page !== "manuscript") return;
      if (session.shown && session.editor) session.jump(at, quote);
      else requestAnimationFrame(wait);
    };
    requestAnimationFrame(wait);
  }

  session(book: BookId): Session | undefined {
    return this.#sessions.get(book);
  }

  /** 手里留着页面的书，收起来的也算。 */
  get openBooks(): BookId[] {
    return [...this.#sessions.keys()];
  }

  /** 现在这一页是哪本书的。 */
  get current(): Session | undefined {
    const route = this.route.value;
    return route && "book" in route ? this.session(route.book) : undefined;
  }

  /**
   * 放掉一本书的页面，下次打开时重新装。书删掉了、从备份恢复了，手里的就作废了，都要叫它。
   * 正看着它的话先回书库。还有没存的字、批注还没有记在本机时不放，返回 `false`，由调用方先问过编辑。
   */
  release(book: BookId): boolean {
    const session = this.#sessions.get(book);
    if (!session) return true;
    if (session.holds) return false;
    this.#forget(session);
    return true;
  }

  /**
   * 和 `release` 一样，只是编辑说了手里的都不要了（或者字已经另存过）：没存的字、写到一半的批注、
   * 排着的几步。本机记着的先清。
   *
   * 几本要么都放，要么都不放：有一本没清掉，或者等的时候又改了、又点了别的，就返回 `false`，
   * 当什么都没有丢，由调用方再问。
   */
  async discard(...books: BookId[]): Promise<boolean> {
    const sessions = books.flatMap((id) => this.#sessions.get(id) ?? []);
    const agreed = sessions.map((session) => session.held);
    const cleared = await Promise.all(
      sessions.flatMap((one) => [one.leave(), one.leaveHalfWritten()]),
    );
    const more = sessions.some((one, nth) => one.heldMore(agreed[nth]!));
    if (more || !cleared.every((one) => one)) {
      for (const session of sessions) session.stay();
      return false;
    }
    for (const session of sessions) this.#forget(session);
    return true;
  }

  #forget(session: Session): void {
    if (this.current === session) this.go({ page: "library" });
    // 里面的东西换过了，再来时先看稿件。
    remember(session.book.value.id, { page: undefined });
    const held = this.#left.includes(session) || this.#half.includes(session);
    this.#drop(session);
    if (!held) return;
    this.gaveUp();
    this.tellLeft();
  }

  #drop(session: Session): void {
    const { id } = session.book.value;
    this.visited.set(
      this.visited.value.filter((one) => !("book" in one) || one.book !== id),
    );
    this.#sessions.delete(id);
    this.#voided.delete(session);
    session.destroy();
  }

  /** 留得太多了。只有一本时总是留着：去书库转一圈再回来，不重新装。 */
  get #crowded(): boolean {
    const parked = [...this.#sessions.values()].slice(0, -1);
    const weight = parked.reduce((sum, { weight }) => sum + weight, 0);
    return parked.length >= KEPT_BOOKS || weight > KEPT_MB;
  }

  /**
   * 从最久没用的放起，放到不挤为止。字没存上的、编辑手里还有事的先留着。
   * 换书时叫；收起来的书装好了、存好了也叫，所以不用在这里等。
   */
  makeRoom(): void {
    // 没接上时放掉了，就装不回来，断开期间也看不了。接上以后还会再来。
    if (this.client.link.state !== "ready") return;
    const mayGo = (session: Session) => !session.holds && !session.engaged;
    for (const session of [...this.#voided].filter(mayGo)) this.#drop(session);
    for (const session of [...this.#sessions.values()].slice(0, -1)) {
      if (!this.#crowded) return;
      if (mayGo(session)) this.#drop(session);
    }
  }

  /**
   * 把一次失败告诉编辑。`steps` 是各种下一步在调用的地方怎么做。
   * 返回说的那一条：同一件事后来办成了，拿它去 `withdraw`。
   *
   * `doubt` 是没等到回话时这一处自己的说法，替下平常那句“还不知道刚才的修改存上了没有”，要自己说全
   * 接着怎么办。按钮照旧。
   */
  fail(caught: unknown, steps: Steps = {}, doubt?: string): Notice {
    const { error } = toFailure(caught);
    const again: Steps = {};
    for (const [step, act] of Object.entries(steps)) {
      again[step as keyof Steps] = () => {
        this.withdraw(notice);
        return act();
      };
    }
    const { text, buttons } = errorNotice(error, again);
    const notice: Notice =
      error.code === "OUTCOME_UNKNOWN"
        ? this.#doubt(doubt ?? text, buttons)
        : this.#say(text, buttons);
    return notice;
  }

  /**
   * 读文件、比较这类什么都不写的事没做成。被断开打断的就是没做成，不说“可能已经办了”，
   * 照 `cut` 说，留到编辑收起或者下回做成（`readAgain`）。别的失败和 `fail` 一样。
   */
  failReading(caught: unknown, cut: string, steps: Steps = {}): Notice {
    const notice = this.failAs(caught, cut, steps);
    if (toFailure(caught).error.code === "OUTCOME_UNKNOWN") this.#cut = notice;
    return notice;
  }

  /**
   * 被断开打断的事，照这一处自己的话 `unsure` 说，不带按钮，留到编辑收起。
   * 别的失败和 `fail` 一样。
   */
  failAs(caught: unknown, unsure: string, steps: Steps = {}): Notice {
    if (toFailure(caught).error.code !== "OUTCOME_UNKNOWN") {
      return this.fail(caught, steps);
    }
    return this.#doubt(unsure);
  }

  /** 说一件没等到回话的事。眼前那条也是的，不盖掉它，让它跟在后面；一字不差、又没有事可做的不重说。 */
  #doubt(text: string, buttons: Button[] = []): Notice {
    const now = this.notice.value;
    if (now?.text !== text || now.buttons.length > 1) this.#setAside();
    const notice = this.#say(text, buttons);
    this.#unsettled = notice.buttons;
    return notice;
  }

  /** 眼前那条说的是没等到回话的事：挪到后面，不给新来的盖掉。 */
  #setAside(): void {
    const now = this.notice.value;
    if (now && now.buttons === this.#unsettled) {
      this.doubts.set([now, ...this.doubts.value]);
    }
  }

  /** 读成了、比好了：上回说没做完的那一句收走。 */
  readAgain(): void {
    this.withdraw(this.#cut);
  }

  #say(text: string, buttons: Button[] = []): Notice {
    const close = (): void => this.withdraw(notice);
    const notice: Notice = { text, buttons: [...buttons, ["知道了", close]] };
    this.notice.set(notice);
    return notice;
  }

  /** 说一句，只能收起来。眼前那条说的是没等到回话的事的，不盖掉，让它跟在后面。 */
  tell(text: string): Notice {
    this.#setAside();
    return this.#say(text);
  }

  /** 这条提示说的事有结果了，还摆着就收走。 */
  withdraw(notice: Notice | undefined): void {
    if (!notice) return;
    const other = ({ buttons }: Notice) => buttons !== notice.buttons;
    if (this.notice.value && !other(this.notice.value)) {
      this.notice.set(undefined);
    }
    if (!this.doubts.value.every(other)) {
      this.doubts.set(this.doubts.value.filter(other));
    }
  }

  /** 这条提示，重新接上以后要不要留着。 */
  #lasts(notice: Notice | undefined): boolean {
    return (
      !!notice &&
      (notice === this.#sticky || notice.buttons === this.#unsettled)
    );
  }

  #onLink(link: Link): void {
    if (link.state === "interrupted") {
      if (this.#willRestart || performance.now() - this.#swappedAt < SWAP_MS) {
        this.reopening.set(true);
      }
    } else if (link.state !== "connecting") {
      if (this.reopening.value) this.#willRestart = false;
      this.reopening.set(false);
    }
    this.link.set(link);
    // 上一个服务那时的原因。断开的事另有地方说，不能盖着它。
    if (link.state !== "ready" && this.#saying) this.notice.set(undefined);
    if (link.state === "ready") {
      this.#linked += 1;
      // 正问着关不关窗口的也留着，照接上以后的情形重说。
      const asking = this.#leaving ?? this.#asked;
      if (!asking && !this.#lasts(this.notice.value)) {
        this.notice.set(undefined);
      }
      if (this.#connected) {
        this.cache.restarted();
        this.tasks.forget();
        this.operations.restarted();
        // 收起来的页都作废，下次打开照新的数据装（FR-MS-036）。
        this.#voided = new Set(this.#sessions.values());
        if (this.current) this.#voided.delete(this.current);
        this.makeRoom();
      }
      this.#booksMissed = false;
      void this.#settle();
      this.#connected = true;
      if (!this.route.value) void this.#openLast();
    }
    for (const session of this.#sessions.values()) session.onLink(link);
    clearTimeout(this.#outageSoon);
    if (link.state === "interrupted") {
      this.#outageSoon = setTimeout(() => this.#tellOutage(), OUTAGE_MS);
    } else if (link.state === "stopped") this.#tellOutage();
    else this.outage.set(undefined);
    this.#askAgain();
  }

  /**
   * 读一遍状态。服务还在打开数据的，一直读到它说准了为止：读请求有时限，打开可能比它久，
   * 状态变了也没有通知。
   */
  async #lookAtData(): Promise<void> {
    const live = this.#sameLink();
    await this.operations.sync();
    if (!live()) return;
    while (this.operations.system.value?.data === "preparing") {
      const read = await this.client.read(RECENT_BOOKS).catch(() => undefined);
      if (!live()) return;
      this.#booksMissed ||= !read;
      await this.operations.sync();
      if (!live()) return;
      if (this.operations.system.value?.data !== "preparing") break;
      await new Promise((resolve) => setTimeout(resolve, PREPARING_MS));
      if (!live()) return;
    }
    // 这一次没有读成，手里的是上一个服务的：不照它说书库打不打得开。
    if (!this.operations.judged.value) return;
    // 等的时候没读成的，现在再读。
    if (this.#booksMissed && !this.#shut) {
      this.#booksMissed = false;
      if (this.#saying) this.notice.set(undefined);
      this.cache.missed();
      if (!this.route.value) void this.#openLast();
    }
    // 书库打不开的原因只在读书目的回话里。停在哪一页都要说。
    if (!this.#shut) return;
    await this.client.read(RECENT_BOOKS).catch((caught) => {
      if (live()) this.#tellUnread(toFailure(caught).error);
    });
  }

  /** 还是现在这次接上的没有。又断了、换了服务的，由接上的那一次接着做，旧的那一轮停下。 */
  #sameLink(): () => boolean {
    const turn = this.#linked;
    return () => turn === this.#linked && this.link.value.state === "ready";
  }

  /**
   * 接上以后做到数据说准了为止。状态没读成的隔一会儿再读：没说准以前，叫 AI 改这些事都不开始，
   * 各页留着的草稿也不交。
   */
  async #settle(): Promise<void> {
    const live = this.#sameLink();
    const { judged, system } = this.operations;
    for (;;) {
      await this.#lookAtData();
      if (!live()) return;
      const sure = judged.value && !!system.value;
      if (sure) this.#resend();
      // 书库打不打得开，这时才知道。
      this.#askAgain();
      if (sure) return;
      await new Promise((resolve) => setTimeout(resolve, PREPARING_MS));
      if (!live()) return;
    }
  }

  /** 眼前这条是不是 `#tellUnread` 摆的。 */
  get #saying(): boolean {
    const now = this.notice.value;
    return !!now && now === this.#unread?.notice;
  }

  /** 书目读不成：说原因和下一步。还有没存的字时，另存的办法跟着摆在这里。 */
  #tellUnread(error: ServiceError): void {
    // 断开时没读成的，重新连上以后会再读。正问着关不关窗口的，不去盖掉。
    if (this.link.value.state !== "ready" || this.#leaving || this.#asked)
      return;
    // 没等到回话的那件事还要能查：连按钮一起挪到后面，不拼进这一条。
    const now = this.notice.value;
    const doubt = !!now && now.buttons === this.#unsettled;
    if (doubt) this.#setAside();
    const kept = !doubt && this.#lasts(now) ? now!.text : "";
    const before = this.#saying ? this.#unread!.before : kept;
    // 书库没打开成的，服务不会再开第二次；被别的程序占着的，再读也是一样。都要重开软件。
    const shut = this.#shut;
    const held =
      shut ||
      (error.code === "STORAGE_FAILED" && error.reason.kind === "in_use");
    const again = (): void => {
      this.notice.set(undefined);
      void this.#lookAtData();
      void this.#openLast();
    };
    const notice: Notice = {
      text: `${before}${shut ? unopened(error) : errorNotice(error, {}).text}${this.#aboutHeld}`,
      buttons: [
        ...(held ? [] : [["再试一次", again] satisfies Button]),
        ...copyButtons(this.#left),
      ],
    };
    this.#unread = { error, before, notice };
    this.notice.set(notice);
  }

  /** 书库这次没打开成。换过服务、还没说准的不算：手里的是上一个服务说的。 */
  get #shut(): boolean {
    const { judged, system } = this.operations;
    return judged.value && system.value?.data === "unavailable";
  }

  /** 本机记着的字什么时候存进去。服务自己接得上的，接上就存；接不上的要重开软件。 */
  get #laterWords(): string {
    if (this.#shut) {
      return "现在存不进书库，要等书库打得开、重新打开本软件以后才能接着存。";
    }
    return this.link.value.state === "stopped"
      ? "重新打开本软件以后接着存。"
      : "接上以后自己存进去，只存一次。";
  }

  #tellOutage(): void {
    const link = this.link.value;
    const stopped = link.state === "stopped" && errorText(link.error);
    const { what, action } = stopped || {
      what: "后台服务断开了，正在自己重新接上。",
      action: "一般等一会儿就好，不放心就先另存。",
    };
    const left = this.#left;
    const reopening = this.reopening.value;
    // 换库重启，没有会丢的字就用不着另说。
    const safe =
      left.length + this.#unstored.size === 0 &&
      keptOf(this.#half) === "stored";
    if (reopening && safe) return this.outage.set(undefined);
    const words = this.#aboutHeld || "没有还没保存的字。";
    const { current } = this;
    const saving = left.length > 0 || !current?.editor ? left : [current];
    this.outage.set({
      text: reopening
        ? `正在重新打开。${words}`
        : `${what}稿件照样能看、能改，窗口也能关。${words}${action}`,
      buttons: copyButtons(saving),
    });
  }

  /**
   * 没保存的字、写到一半的批注有了变化：又打了、存好了、本机记下了、没记成。正说着它们的那几句，
   * 断开的、书目读不成的、问关不关窗口的，都照最新的情形重说。没有说着就什么也不做。
   */
  tellLeft(): void {
    if (this.#saying) this.#tellUnread(this.#unread!.error);
    if (this.outage.value) this.#tellOutage();
    this.#parting?.ask();
    this.#askAgain();
  }

  /**
   * 哪一页填了东西还没有存、本机又没有记着，就来登记，存好了、不要了就收走（`one` 空着）。关窗口以前
   * 问到它，断开时也说到它。`at` 是哪一处；每改一下都要拿新的一份来，才分得出哪些是问过以后又改的。
   * `stored` 是收走的时候真存成了；不要了、改回去了的不是。平常不用直接叫它，填着的放进 `Held` 就
   * 登记上了。
   */
  holdUnstored(at: object, one: Unstored | undefined, stored = false): void {
    if (one) {
      this.#unstored.set(at, one);
      this.edited();
    } else if (!this.#unstored.delete(at)) return;
    else if (!stored) this.gaveUp();
    this.tellLeft();
  }

  /**
   * 有一样没存的就这么没了，不是存成的：编辑不要了、改回去了，点了的一步没有可做的。各页登记的、
   * 稿件的字、写到一半的批注都算。正问着关不关窗口的，往后不说都存好了。要在 `tellLeft` 以前叫。
   */
  gaveUp(): void {
    if (this.#asked) this.#asked.dropped = true;
  }

  /**
   * 手里还没有存好的，一样一样都说出来：稿件的字和没做成的几步、写到一半的批注、各页登记的。
   * 没有就是空的。关窗口时问的也是这几样，两处不能说得不一样。
   */
  get #aboutHeld(): string {
    const [left, half] = [this.#left, this.#half];
    const words = left.length > 0 ? tellOf(left, this.#laterWords) : "";
    const cards = half.length > 0 ? tellOfHalf(half) : "";
    return `${words}${cards}${this.#aboutUnstored}`;
  }

  /** 各页登记的没存的东西，说给编辑听。没有就是空的。 */
  get #aboutUnstored(): string {
    return this.#tellUnstored([...this.#unstored.values()], "关了窗口");
  }

  #tellUnstored(all: readonly Unstored[], when: string): string {
    if (all.length === 0) return "";
    const which = [...new Set(all.map(({ what }) => what))].join("、");
    return `${which}还没有存好，这台电脑上没有记，${when}就没了。`;
  }

  /**
   * 页面里眼前这一块要换成别的，填着的就不要了：`part` 里有登记着没存的先问，没有就直接走。
   * 收走填着的由 `go` 来做。只是去别的页不用叫它，那一页收着，填的都在。
   */
  leavePart(part: readonly object[], { go, save, words }: Parting): void {
    const ask = (): void => {
      const all = [...this.#unstored].flatMap(([at, one]) =>
        part.includes(at) ? one : [],
      );
      // 问着的时候存好了、改回去了，问话收走，不替编辑走。
      if (all.length === 0) return this.withdraw(this.#parting?.notice);
      const text = this.#tellUnstored(all, "离开这里");
      if (text === this.#parting?.notice.text) return;
      const close = (act?: () => unknown) => () => {
        this.withdraw(notice);
        return act?.();
      };
      const notice: Notice = {
        text,
        buttons: [
          ...(save
            ? [
                [
                  words.save ?? "存好再回去",
                  close(async () => (await save()) && go()),
                ] satisfies Button,
              ]
            : []),
          [words.drop, close(go)],
          [words.stay, close()],
        ],
      };
      if (!this.#parting) this.#setAside();
      this.#parting = { notice, ask };
      this.notice.set(notice);
    };
    this.#parting = undefined;
    ask();
    if (!this.#parting) go();
  }

  /** 还有字没保存、有一步没做成的那几本。 */
  get #left(): Session[] {
    return this.#inOrder.filter(({ unfinished }) => unfinished);
  }

  /** 关了就没了、本机没有记着的：各本书点了还没有做成的几步，各页登记的没存的东西。 */
  get #unkept(): ReadonlySet<Step | Unstored> {
    const all = [...this.#sessions.values()];
    return new Set([
      ...all.flatMap(({ unsettled }) => unsettled.steps),
      ...this.#unstored.values(),
    ]);
  }

  /** 有批注写到一半的那几本。 */
  get #half(): Session[] {
    return this.#inOrder.filter(
      ({ halfWritten: { written } }) => written.length > 0,
    );
  }

  /** 照头一次打开的先后。`#sessions` 的次序跟着看哪本变，同一句话重说时不能换来换去。 */
  get #inOrder(): Session[] {
    const at = ({ book }: Session): number =>
      this.visited.value.findIndex(
        (one) => "book" in one && one.book === book.value.id,
      );
    return [...this.#sessions.values()].sort((a, b) => at(a) - at(b));
  }

  /** 编辑点了关闭，正问着、正照他说的在做，还没有答应：这时书里别的话给盖着，他看不到。 */
  get deciding(): boolean {
    const clearing = !!this.#leaving && !this.#leaving.cleared;
    return this.#closing || !!this.#asked || clearing;
  }

  #forgetRefused(): void {
    for (const session of this.#sessions.values()) session.forgetRefused();
  }

  /** 那时以后又点了别的还没有做成，或者又填了别的还没有存。 */
  #addedSince(then: ReadonlySet<Step | Unstored>): boolean {
    return [...this.#unkept].some((one) => !then.has(one));
  }

  /** 接着上次的书做：最近处理过的那一本。一本也没有，就到书库。 */
  async #openLast(): Promise<void> {
    if (this.#opening) return;
    this.#opening = true;
    try {
      const books = await this.client.read(RECENT_BOOKS);
      const last = books?.value.items[0];
      if (this.route.value) return;
      // 从只能恢复的画面过来的，先到书库看结果；页面刷新时恢复、合并还没完的，回那里接着看。
      const swapping = packageSession(this).state.value.step.at === "busy";
      if (this.#restoreOnly || swapping) this.go({ page: "library" });
      else if (last) this.open(last);
      else this.go({ page: "library" });
    } catch (caught) {
      // 断开时没读成的，重新连上以后会再读。
      if (this.link.value.state === "ready") {
        const { judged, system } = this.operations;
        await this.operations.sync();
        this.#booksMissed ||= !judged.value;
        // 总库坏了：外框换成只能恢复的画面，不在这里说。
        if (system.value?.data === "restore_only") {
          this.#restoreOnly ||= judged.value;
          return;
        }
        this.#tellUnread(toFailure(caught).error);
      }
    } finally {
      this.#opening = false;
    }
  }

  /** 编辑拖了东西进窗口（FR-LIB-008）。不能收的只说一句，手里的事不动。 */
  #takeDropped(dropped: Dropped): void {
    if ("error" in dropped) {
      this.fail(new ServiceFailure(dropped.error));
      return;
    }
    const close = (): void => this.notice.set(undefined);
    if ("refused" in dropped) {
      const why = {
        several: "一次只能拖一个稿件文件进来，这几个都没有读。",
        not_word: "只能拖 Word 文件（.docx 或旧版 .doc）进来，这个没有读。",
      }[dropped.refused];
      const text = `${why}原文件没有动。`;
      this.notice.set({ text, buttons: [["知道了", close]] });
      return;
    }
    const { importing } = this.operations;
    if (importing.length === 0) return void this.#import(dropped.file);
    this.notice.set({
      text: "上一份稿件还没有导完，新拖进来的先没有读。",
      buttons: [
        [
          "不要那一份，读新拖的",
          () => {
            for (const { operation } of importing) {
              if (operation.status.state !== "ended") {
                this.operations.cancel(operation.id);
              }
              this.operations.dismiss(operation.id);
            }
            return this.#import(dropped.file);
          },
        ],
        ["先导完那一份", close],
      ],
    });
  }

  /** 到导入页，从头来，读好了由那一页摆出预览。 */
  async #import({ token }: Picked): Promise<void> {
    this.notice.set(undefined);
    const turn = (this.#droppedIn += 1);
    this.visited.set(
      this.visited.value.filter(({ page }) => page !== "import"),
    );
    this.go({ page: "import", turn });
    this.#scroll.delete("import");
    const id = randomId<ImportId>();
    this.readingDropped.set(true);
    try {
      const params = { import: id, file: token };
      const value = await this.client.act({ name: "import.open", params });
      if (turn === this.#droppedIn) {
        this.readAgain();
        this.operations.hand({ name: "import.open", value });
        return;
      }
      // 没读完编辑就换了一份，晚到的不要了，也不留在服务里。
      await this.client.act({ name: "import.close", params: { import: id } });
    } catch (caught) {
      if (turn === this.#droppedIn) this.failReading(caught, FILE_NOT_READ);
    } finally {
      if (turn === this.#droppedIn) this.readingDropped.set(false);
    }
  }

  /** 编辑点了关闭：先把没交的交出去，存好了再关；存不了就留着窗口，让编辑定。 */
  async #close(): Promise<void> {
    if (this.#closing) return;
    this.#closing = true;
    try {
      const sessions = [...this.#sessions.values()];
      for (const session of sessions) session.remember();
      const asked = this.#leaving ?? this.#asked;
      await Promise.all(
        sessions.map((session) =>
          session.settle(CLOSE_WAIT_MS, { steps: true }),
        ),
      );
      // 又点关闭时本来就问着的：等的这会儿编辑点了“先不关”，或者另选了怎么办，就照后点的来。
      if (asked && asked !== (this.#leaving ?? this.#asked)) {
        return await this.host.answerClose(false);
      }
      // 说了不要、正在清的，清完自己会关；没清掉的正问着他。都不另问一遍，也不能没清完就关。
      const leaving = this.#leaving;
      if (leaving) {
        // 答应过关、又打了字的，早就不算在清了，见 `edited`。
        if (leaving.cleared) return await this.#leave();
        return await this.host.answerClose(false);
      }
      const left = this.#left;
      if (this.#allStored) return await this.#leave();
      await this.host.answerClose(false);
      if (left.length > 0 && !this.#asChosen) {
        const { current } = this;
        const at = current && left.includes(current) ? current : left[0]!;
        this.open(at.book.value, "manuscript");
      }
      this.#ask();
    } finally {
      this.#closing = false;
      if (!this.deciding) this.#forgetRefused();
    }
  }

  /**
   * 答应关窗口。从这里起页面没了是编辑定的，下次打开不说是意外。
   *
   * `decided` 是编辑决定的时候还没做成、没存的那几样，他知道关了就没了。等着的时候又点的，他没有说过不要，
   * 本机也不记：答应以前再看一遍，有就留住窗口，照最新的重新问。再选一次就算说过了。
   */
  async #leave(decided = this.#unkept): Promise<void> {
    if (this.#addedSince(decided)) {
      if (this.#leaving) this.#stay();
      return this.#ask();
    }
    for (const session of this.#sessions.values()) session.closing();
    await this.host.answerClose(true);
  }

  /** 问关不关窗口。本来就问着的，还是那一次。 */
  #ask(): void {
    const notice = this.#question();
    if (this.#asked) this.#asked.notice = notice;
    else {
      this.#setAside();
      this.#asked = { notice, closing: false, dropped: false };
    }
    this.notice.set(notice);
  }

  /** 正问着关不关窗口：照最新的情形重说这一条，不另弹一条。话没变就不动。 */
  #askAgain(): void {
    if (this.#asked && this.#question().text !== this.#asked.notice.text) {
      this.#ask();
    }
  }

  /** 编辑说了先不关：窗口接着用，字照平常的来记，没记下来就没了的下次要说。 */
  #keepOpen(): void {
    if (this.#leaving) this.#stay();
    for (const session of this.#sessions.values()) session.goOn();
    this.notice.set(undefined);
  }

  /** 关窗口以前问什么：照现在手里还有什么没存好来定。按下去也照按的那一刻来做。 */
  #question(): Notice {
    const [left, half] = [this.#left, this.#half];
    if (this.#asChosen) {
      if (this.#unstored.size > 0) return this.#aboutPages();
      if (left.length + half.length > 0) return this.#aboutChosen();
    }
    if (left.length > 0) return this.#aboutText(left, half);
    if (half.length > 0) return this.#aboutCards(half);
    if (this.#unstored.size > 0) return this.#aboutPages();
    return this.#aboutNothing();
  }

  /** 手里什么都没有，关了不丢东西。 */
  get #allStored(): boolean {
    return (
      this.#left.length + this.#half.length === 0 && this.#unstored.size === 0
    );
  }

  /**
   * 稿件的字、写到一半的批注，关了窗口找不找得回：另存成文件的不算，别的看本机记得怎么样。
   */
  get #keptSafe(): Kept {
    const left = this.#left.filter(({ copied }) => !copied);
    return worst([keptOf(this.#half), ...left.map(({ left }) => left!.kept)]);
  }

  /**
   * 稿件那边还是照编辑选的保住了。选了另存、又写了文件里没有的字；又写了字没记下来；又点了一步：
   * 他没有说过怎么办，都不算，回头再问稿件。
   */
  get #asChosen(): boolean {
    const kept = this.#asked?.kept;
    if (!kept) return false;
    if (kept.copied && this.#left.some(({ copied }) => !copied)) return false;
    const steps = [...this.#sessions.values()].flatMap(
      ({ unsettled }) => unsettled.steps,
    );
    const told = steps.every((one) => kept.decided.has(one));
    return told && this.#keptSafe !== "lost";
  }

  /**
   * 编辑选的是保住：稿件那边办好了，各页还有没存的就不关，接着问，不能跟着窗口没了。
   */
  async #leaveKeeping(kept: Keeping): Promise<void> {
    if (this.#unstored.size === 0) return this.#leave(kept.decided);
    this.#asked!.kept = kept;
    this.#askAgain();
  }

  /** 各页没存的存好了，或者编辑说了不要：稿件那边没有还没说到的就关。刚打的字先等本机记下来。 */
  async #leaveChosen(): Promise<void> {
    const asked = this.#asked;
    if (!asked || asked.closing) return;
    if (this.#left.length + this.#half.length === 0) return this.#leave();
    if (!this.#asChosen) return this.#askAgain();
    asked.closing = true;
    const decided = this.#unkept;
    try {
      await this.#recorded();
      if (this.#asked !== asked) return;
      if (!this.#asChosen || this.#keptSafe !== "stored") {
        return this.#askAgain();
      }
      await this.#leave(decided);
    } finally {
      asked.closing = false;
    }
  }

  /** 各页没存的后来存好了、不要了，稿件那边早就照编辑选的保住了：不从头问。 */
  #aboutChosen(): Notice {
    return {
      text: `${CHOSEN}没有别的要存的了，窗口先没有关。`,
      buttons: [
        ["关闭窗口", () => this.#leaveChosen()],
        ["先不关", () => this.#keepOpen()],
      ],
    };
  }

  /** 稿件和批注都存好了，或者照编辑选的保住了，只剩哪一页上填了没存的。 */
  #aboutPages(): Notice {
    const { page } = this.route.value!;
    const all = [...this.#unstored.values()];
    const at = all.find(({ route }) => route.page === page) ?? all[0]!;
    // 书库打不开、只能恢复的时候，那几页摆不出来，没有地方接着填。
    const { data } = this.operations.system.value ?? {};
    const shut = data === "unavailable" || data === "restore_only";
    const back = (): void => {
      this.#keepOpen();
      this.go(at.route);
      at.open?.();
    };
    return {
      text: `${this.#asChosen ? CHOSEN : ""}${this.#aboutUnstored}${shut ? "书库现在打不开，这些先存不进去。" : ""}窗口先没有关。`,
      buttons: [
        ...(shut ? [] : [["回去接着填", back] satisfies Button]),
        ["不要这些改动，直接关", () => this.#leaveChosen()],
        ["先不关", () => this.#keepOpen()],
      ],
    };
  }

  /** 问着的时候都存好了，或者不要了。 */
  #aboutNothing(): Notice {
    const choices = this.#inOrder
      .filter((session) => session.choices > 0)
      .map(
        ({ choices, book }) =>
          `《${book.value.info.title}》还有 ${choices} 处要你选留哪一份，这台电脑上记着，下次打开接着选。`,
      );
    const settled = this.#asked?.dropped
      ? "现在没有要存的了，"
      : "刚才没存好的，现在都存好了，";
    const all = choices.join("") || settled;
    return {
      text: `${all}窗口先没有关。`,
      buttons: [
        [
          "关闭窗口",
          () => (this.#allStored ? this.#leave() : this.#askAgain()),
        ],
        ["先不关", () => this.#keepOpen()],
      ],
    };
  }

  /** 稿件都存好了，只剩写到一半的批注。本机记下了的，关了下次还在。 */
  #aboutCards(half: Session[]): Notice {
    const { current } = this;
    const at = current && half.includes(current) ? current : half[0]!;
    const kept = keptOf(half);
    /** 刚又打了字、还没来得及改口的，先改口，不能照旧话就关了。 */
    const unless =
      (changed: () => boolean, act: () => unknown): (() => unknown) =>
      () =>
        changed() ? this.#askAgain() : act();
    const more = (): boolean => this.#left.length > 0;
    return {
      text: `${tellOfHalf(half)}${this.#aboutUnstored}窗口先没有关。`,
      buttons: [
        [
          "回去接着写",
          () => {
            this.#keepOpen();
            this.open(at.book.value, "manuscript");
            at.resumeWriting();
          },
        ],
        ...(kept === "stored"
          ? [
              [
                "先关，下次接着写",
                unless(
                  () => more() || keptOf(this.#half) !== "stored",
                  () =>
                    this.#leaveKeeping({
                      copied: false,
                      decided: this.#unkept,
                    }),
                ),
              ] satisfies Button,
            ]
          : []),
        [
          "不要这些字，直接关",
          unless(more, () => this.#clearAndClose([], this.#half)),
        ],
      ],
    };
  }

  /**
   * 编辑说了不要：等本机真清掉了才关，不然下次又会摆出来。清不掉就说清楚，由他定。
   * 手里的到窗口没了才算丢。
   */
  async #clearAndClose(left: Session[], half: Session[]): Promise<void> {
    const decided = this.#unkept;
    this.#leaving = undefined;
    this.notice.set({
      text: "正在清掉这台电脑上记着的那一份，清完就关…",
      buttons: [],
    });
    const clearing = Promise.all([
      ...left.map((session) => session.leave()),
      ...half.map((session) => session.leaveHalfWritten()),
    ]);
    // 上面先交了手头的，那不是又改的，所以到这里才记。
    const sessions = new Set([...left, ...half]);
    const leaving: Leaving = { sessions, cleared: false, edited: false };
    this.#leaving = leaving;
    const cleared = await clearing;
    const all = cleared.every((one) => one);
    const recorded = !leaving.edited || (await this.#recorded());
    // 等的时候已经不算在清了，就不能再答应关。
    if (this.#leaving !== leaving) return;
    const fresh = this.#addedSince(decided);
    // 清的时候又打的，编辑没有说不要：本机记下了照样关，没记下就不关。
    if (leaving.edited && !fresh && !(all && recorded)) return this.#goOn();
    if (all || fresh) {
      leaving.cleared = all;
      return this.#leave(decided);
    }
    leaving.asked = {
      text: "你说不要的那些字，这台电脑上记着的那一份还没有清掉，窗口先没有关。现在就关的话，下次打开可能还会看到它们，到时再丢掉就行。",
      buttons: [
        ["再清一次", () => this.#clearAndClose(left, half)],
        ["就这样关", () => this.#leave()],
        ["先不关", () => this.#keepOpen()],
      ],
    };
    this.notice.set(leaving.asked);
  }

  /** 每本书手里的都记在本机了：后打的不一定在说了不要的那几本里。 */
  async #recorded(): Promise<boolean> {
    const all = () => [...this.#sessions.values()];
    await Promise.all(all().map((session) => session.record()));
    return all().every(({ kept }) => kept === "stored");
  }

  /**
   * 编辑又改了稿件、又写了批注。正问着怎么办的、答应了关却没有关掉的，就是不关了：不去分哪几个字是
   * 后来打的，都接着存。正在清的等有了结果再说。
   */
  edited(): void {
    if (!this.#leaving) return;
    this.#leaving.edited = true;
    if (this.#leaving.asked || this.#leaving.cleared) this.#goOn();
  }

  #goOn(): void {
    this.#stay();
    this.#forgetRefused();
    this.notice.set(this.#staying);
  }

  get #staying(): Notice {
    const close = (): void => this.notice.set(undefined);
    return { text: STAYING, buttons: [["知道了", close]] };
  }

  /** 说了不要，窗口却不关了：当什么都没有丢，接着存。 */
  #stay(): void {
    const { sessions } = this.#leaving!;
    this.#leaving = undefined;
    for (const session of sessions) session.stay();
  }

  /** 几本书的一次说全。另存了的、不要了的，都不用先存进服务，窗口总能关。 */
  #aboutText(left: Session[], half: Session[]): Notice {
    /** 一本一本来，有一本取消了就停下。 */
    const saveAll = async (): Promise<boolean> => {
      for (const session of this.#left) {
        if (!(await session.saveCopy())) return false;
      }
      return true;
    };
    /**
     * 文件里有了正文，窗口还不一定能关：批注不在里面，要本机记下了；存的时候又打的字也不在里面。
     * 正在记的等一等，没记成就不关，这条话照最新的重说。等的时候点了“先不关”，就不关了。书目这些
     * 填了没存的，文件里、本机都没有，接着问。
     */
    const saveAndClose = async (): Promise<void> => {
      const asked = this.#asked;
      if (!asked || asked.closing) return;
      asked.closing = true;
      // 又打了字再来一遍的，这一遍办完才算照他选的留好了。
      delete asked.kept;
      const decided = this.#unkept;
      try {
        const uncopied = this.#left.filter((session) => !session.copied);
        for (const session of uncopied) {
          if (!(await session.saveCopy()) || this.#asked !== asked) return;
        }
        await this.#recorded();
        if (this.#asked !== asked) return;
        if (this.#keptSafe !== "stored") return this.#askAgain();
        // 本机记着的那份不删：编辑没有说不要，下次打开接着存进去。
        await this.#leaveKeeping({ copied: true, decided });
      } finally {
        asked.closing = false;
      }
    };
    const words = left.some((session) => session.left!.count > 0);
    const copied = half.length > 0 && left.every((session) => session.copied);
    const how: Record<Kept, string> = {
      stored:
        "这台电脑上记着，另存后关闭的，下次打开还在；不保存直接关，就一起不要了。",
      storing: STORING,
      lost: "这台电脑上没有记下来，关了就没了。",
    };
    const cards =
      half.length > 0
        ? `${half.map(tellOfCards).join("")}另存的文件里没有它们，${how[keptOf(half)]}`
        : "";
    return {
      text: `${copied ? "文字已经另存成文件了，" : words ? "还有文字没有保存，" : "还有没做完的，"}窗口先没有关。${tellOf(left, this.#laterWords)}${cards}${this.#aboutUnstored}`,
      buttons: [
        ["另存后关闭", saveAndClose],
        ["把文字另存成文件", saveAll],
        ["不保存，直接关", () => this.#clearAndClose(this.#left, this.#half)],
        ["先不关", () => this.#keepOpen()],
      ],
    };
  }
}

/** 把手里的字另存成文件，一本书一个按钮。 */
function copyButtons(sessions: readonly Session[]): Button[] {
  return sessions.map((session) => [
    sessions.length > 1
      ? `把《${session.book.value.info.title}》的文字另存成文件`
      : "把文字另存成文件",
    () => session.saveCopy(),
  ]);
}

const CHOSEN = "稿件那边已经照你选的留好了。";

/** 还没有结果的，不能先说记着，也不说没有。 */
const STORING = "这台电脑上正在记，还没有记完。";

const keptOf = (sessions: readonly Session[]): Kept =>
  worst(sessions.map(({ halfWritten }) => halfWritten.kept));

/** 哪几本书的批注写到一半，本机记得怎么样。 */
function tellOfHalf(half: readonly Session[]): string {
  const how: Record<Kept, string> = {
    stored: "这台电脑上记着，关了下次打开还在原处。",
    storing: STORING,
    lost: "这台电脑上没有记下来，关了这些字就没了。",
  };
  return `${half.map(tellOfCards).join("")}${how[keptOf(half)]}`;
}

/** 每本书有哪些没保存，本机记得怎么样。`later` 是记下的什么时候存进去。 */
function tellOf(sessions: readonly Session[], later: string): string {
  const books = sessions.flatMap((session) => {
    const { left, book } = session;
    if (!left) return [];
    const { count, begins, kept, steps } = left;
    const which = begins.map((one) => `“${one}”`).join("、");
    const more = count > begins.length ? "等" : "";
    const safe = {
      stored: `这台电脑上记着，${later}`,
      storing: STORING,
      lost: session.copied
        ? "这台电脑上没有记下来，另存的文件里有。"
        : "这台电脑上也没有记下来，关了窗口就没了，请现在就另存。",
    }[kept];
    const { title } = book.value.info;
    // 撤销、全部替换这一类点了还没轮到的，本机不记。
    const undoneYet =
      steps.length > 0 ? `${undone(steps)}，关了窗口就不做了。` : "";
    if (count === 0) return undoneYet && `《${title}》${undoneYet}`;
    const words = `《${title}》有 ${count} 段还没保存${which && `：${which}${more}`}。${safe}`;
    return undoneYet ? `${words}另外${undoneYet}` : words;
  });
  return books.join("");
}
