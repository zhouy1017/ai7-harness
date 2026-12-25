import type { BookId } from "../generated/BookId";
import type { BookSummary } from "../generated/BookSummary";
import { Session } from "../pages/manuscript/session";
import { type Link, ServiceClient } from "../transport/client";
import { type Host, toFailure } from "../transport/host";
import { Cache } from "./cache";
import { errorNotice, type Notice, type Steps } from "./nextStep";
import { Operations } from "./operations";
import { keyOf, type Route } from "./routes";
import { Store } from "./store";

/** 要关窗口时，最多等保存多久。要比壳的 `close_grace` 短，页面才来得及答复。 */
const CLOSE_WAIT_MS = 3000;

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
  readonly link = new Store<Link>({ state: "connecting" });
  /** 现在在哪一页。头一次还没读到书目时没有。 */
  readonly route = new Store<Route | undefined>(undefined);
  /** 去过的页，一直留着，只收起来（ADR 0004 第 3 条）。 */
  readonly visited = new Store<Route[]>([]);
  /** 和哪本书都没有关系的提示。书自己的在 `Session` 里，这一条盖在它上面。 */
  readonly notice = new Store<Notice | undefined>(undefined);
  readonly #sessions = new Map<BookId, Session>();
  /** 各页滚到了哪里。 */
  readonly #scroll = new Map<string, number>();
  #connected = false;
  #opening = false;
  #closing = false;

  constructor(host: Host) {
    this.host = host;
    this.client = new ServiceClient(host, {
      onLink: (link) => this.#onLink(link),
      onChanged: (partition) => {
        this.cache.changed(partition.area);
        const { book } = partition;
        if (book) this.#sessions.get(book)?.changed(partition);
      },
      onMissed: () => {
        this.cache.missed();
        void this.operations.sync();
        for (const session of this.#sessions.values()) session.missed();
      },
      onOperation: (operation) => this.operations.told(operation),
      onCloseAsked: () => void this.#close(),
    });
    this.cache = new Cache(this.client);
    this.operations = new Operations(this.client);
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
  }

  scrollOf(route: Route): number {
    return this.#scroll.get(keyOf(route)) ?? 0;
  }

  /** 打开一本书的稿件。已经开着的就回到那里，不重新装。 */
  open(book: BookSummary): void {
    if (!this.#sessions.has(book.id)) {
      this.#sessions.set(book.id, new Session(this, book));
    }
    this.go({ page: "manuscript", book: book.id });
  }

  session(book: BookId): Session | undefined {
    return this.#sessions.get(book);
  }

  /** 现在这一页是哪本书的。 */
  get current(): Session | undefined {
    const route = this.route.value;
    return route && "book" in route ? this.session(route.book) : undefined;
  }

  /**
   * 放掉一本书的页面，下次打开时重新装。书删掉了、从备份恢复了，手里的就作废了，都要叫它。
   * 正看着它的话先回书库。还有没存的字时不放，返回 `false`，由调用方先问过编辑。
   */
  release(book: BookId): boolean {
    const session = this.#sessions.get(book);
    if (!session) return true;
    if (session.unsaved) return false;
    if (this.current === session) this.go({ page: "library" });
    this.visited.set(
      this.visited.value.filter((one) => !("book" in one) || one.book !== book),
    );
    this.#sessions.delete(book);
    session.destroy();
    return true;
  }

  /** 把一次失败告诉编辑。`steps` 是各种下一步在调用的地方怎么做。 */
  fail(caught: unknown, steps: Steps = {}): void {
    const { error } = toFailure(caught);
    const again: Steps = {};
    for (const [step, act] of Object.entries(steps)) {
      again[step as keyof Steps] = () => {
        this.notice.set(undefined);
        return act();
      };
    }
    const { text, buttons } = errorNotice(error, {
      check_status: () => void this.operations.sync(),
      ...again,
    });
    const close = (): void => this.notice.set(undefined);
    this.notice.set({ text, buttons: [...buttons, ["知道了", close]] });
  }

  #onLink(link: Link): void {
    this.link.set(link);
    if (link.state === "ready") {
      this.notice.set(undefined);
      if (this.#connected) {
        this.cache.restarted();
        this.operations.restarted();
      }
      void this.operations.sync(!this.#connected);
      this.#connected = true;
      if (!this.route.value) void this.#openLast();
    }
    if (link.state === "stopped" && this.#sessions.size === 0) {
      this.notice.set(errorNotice(link.error, {}));
    }
    for (const session of this.#sessions.values()) session.onLink(link);
  }

  /** 接着上次的书做：最近处理过的那一本。一本也没有，就到书库。 */
  async #openLast(): Promise<void> {
    if (this.#opening) return;
    this.#opening = true;
    try {
      const books = await this.client.read({
        name: "library.books",
        params: { search: null, order: "recent", shelf: "in_use", after: null },
      });
      const last = books?.value.items[0];
      if (this.route.value) return;
      if (last) this.open(last);
      else this.go({ page: "library" });
    } catch (caught) {
      // 断开时没读成的，重新连上以后会再读。
      if (this.link.value.state === "ready") {
        const { error } = toFailure(caught);
        const { text } = errorNotice(error, {});
        const again = (): void => {
          this.notice.set(undefined);
          void this.#openLast();
        };
        this.notice.set({ text, buttons: [["再试一次", again]] });
      }
    } finally {
      this.#opening = false;
    }
  }

  /** 编辑点了关闭：先把没交的交出去，存好了再关；存不了就留着窗口，让编辑定。 */
  async #close(): Promise<void> {
    if (this.#closing) return;
    this.#closing = true;
    try {
      const sessions = [...this.#sessions.values()];
      await Promise.all(
        sessions.map((session) => session.settle(CLOSE_WAIT_MS)),
      );
      const left = sessions.find((session) => session.unsaved);
      await this.host.answerClose(!left);
      if (!left) return;
      this.open(left.book.value);
      left.askBeforeClosing();
    } finally {
      this.#closing = false;
    }
  }
}
