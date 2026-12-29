// 手改的字：打一个字就先记在这台电脑上，停一会儿（连着打就隔一会儿）交给服务，收到回执才算存上。
//
// 放在页面之外，换篇、换书、切页都照样交；关窗、崩掉、刷新以后，本机那一份读回来接着交。
// 交出去没有回音的，用原来的写号和原样的内容再交：服务认得，不会改两遍。
// 服务里已经不是改之前那一份了（AI 写了新的一版、别处改过、从备份恢复过），两份都留着，请编辑定。
// 存上了的只在换库以前算数：换了服务进程、这本书重新装过，一律照那以后读到的摆。

import type { DocumentAt } from "../../generated/DocumentAt";
import type { DocumentDetail } from "../../generated/DocumentDetail";
import type { DocumentId } from "../../generated/DocumentId";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { ServiceEpoch } from "../../generated/ServiceEpoch";
import type { ServiceError } from "../../generated/ServiceError";
import type { WriteId } from "../../generated/WriteId";
import type { BookId } from "../../generated/BookId";
import type { App } from "../../shell/app";
import { Store } from "../../shell/store";
import { toFailure } from "../../transport/host";
import type { Notice } from "../../shell/nextStep";
import { randomId } from "../../transport/id";
import type { Session } from "../manuscript/session";
import { whyNot } from "../tasks/check";
import { libraryOf, swapping } from "../tasks/swaps";
import { type HandedOver, wasKept } from "./kept";
import { Local } from "./local";
import { atOf, type Content, contentOf, older, same } from "./model";
import type { UnsavedEdit } from "./unsaved";
import { titleOf } from "./words";

/** 停手这么久才交。字早就记在本机了，不怕晚。 */
const WAIT_MS = 600;
/** 连着打字不停手，最早没交的那个字最多等这么久。 */
const AT_MOST_MS = 3000;
/** 做“存为版本”这些事以前，最多等手头的字存这么久。 */
const SETTLE_MS = 5000;
/** 连着几次说过期，就不自己试了。 */
const MOVED_AT_MOST = 2;

const NOT_OVER = "没有盖上你写的，两份都还在";
const CHANGED_AGAIN = `那边刚刚又改过，${NOT_OVER}。要用你写的，再点一次“用我写的这一份”，会先把那边现在的样子存成一版。`;
const SWAPPED = `刚才恢复或者合并过备份，书库里的已经不是原来那一份了，${NOT_OVER}。先看看再定用哪一份。`;
const KEPT_UNSURE = `还不知道那边的手改先存成一版了没有，所以${NOT_OVER}。点“查一下结果”，只去看，不会再存。`;

export type Status = "saved" | "saving" | "held" | "conflict";

interface Sent {
  id: WriteId;
  base: DocumentAt;
  content: Content;
}

interface Kept {
  format: 1;
  manuscript: ManuscriptId;
  document: DocumentId;
  /** `now` 是在服务里哪一份上改的。 */
  base: DocumentAt;
  was: Content;
  now: Content;
  sent?: Sent;
  /** 在哪本书里。早先记下的没有。 */
  book?: { id: BookId; title: string };
}

export interface Entry extends Kept {
  status: Status;
  error?: ServiceError;
  /** `base` 是哪一个服务进程那时的。 */
  epoch: ServiceEpoch | undefined;
  /** 最早一个没交的字是什么时候打的。 */
  since?: number;
  /** 上一次往本机记，记下了没有。 */
  stored: boolean;
  /** 本机记着的是哪一份字。和 `now` 是同一份，才是连最后一个字都记下了。 */
  recorded?: Content;
  /** 读回来的、断开过的：交以前先看服务里现在是什么。 */
  check: boolean;
  busy: boolean;
  /** 连着几次说过期。 */
  moved: number;
  timer?: ReturnType<typeof setTimeout>;
  /** 编辑说用他写的这一份，是在第几个书库里说的。换过库就不算数了。 */
  over?: number;
  /** 上一次没有盖上时说的。又点了、不要了就收走。 */
  notOver?: Notice | undefined;
}

const keyOf = (manuscript: ManuscriptId, document: DocumentId): string =>
  `${manuscript} ${document}`;

/** 本机记着的没有读出来时说的。 */
export const MISSED =
  "这台电脑上记着的字这次没有读出来。上次要是有没存上的字，先别在这里接着打，关掉软件再打开，多半就找得回来。";

/** 篇名。编辑清空了的也得有个叫法。 */
export const unsaved = (one: Entry): boolean =>
  !!one.sent || !same(one.now, one.was);

/** 画面读到的那一份。`fresh` 是现在这个服务进程里读的；不是的，可能比手里的还旧。 */
export interface Read {
  at: DocumentAt;
  content: Content;
  fresh: boolean;
}

export class HandEdits {
  /** 变了就加一，画面照着重画。 */
  readonly tick = new Store(0);
  /** 还没存上的各篇。外壳从 `unsaved.ts` 拿。 */
  readonly left = new Store<readonly UnsavedEdit[]>([]);
  readonly #all = new Map<string, Entry>();
  readonly #local = new Local();
  /** 各本稿件现在装着的是哪一份页面。 */
  readonly #opened = new Map<ManuscriptId, Session>();
  /** 登记给外壳的：还没有存上，这台电脑上也还没有记下。 */
  readonly #told = new Map<Entry, Content>();
  /** 没打开过文档页的，已经说过一声的。 */
  readonly #warned = new WeakSet<Entry>();
  /** 最近接上的服务进程。断开的时候还算它。 */
  #epoch: ServiceEpoch | undefined;
  /** 换过几次服务进程、有书重新装过几次。在这以前读的，不能再信。 */
  #turn = 0;
  /** 哪一份是第几次换过以后读的。 */
  readonly #fresh = new WeakMap<DocumentDetail, number>();
  /** 本机记着的读回来了没有。没读回来以前不让改，免得盖掉它们。 */
  loaded = false;
  /** 本机记着的没有读全：上次没存上的字可能还有。 */
  missed = false;
  readonly #loading: Promise<void>;

  constructor(readonly app: App) {
    const now = app.client.link;
    if (now.state === "ready") this.#epoch = now.epoch;
    app.link.subscribe((link) => {
      if (link.state === "ready") {
        if (this.#epoch && this.#epoch !== link.epoch) this.#turn += 1;
        this.#epoch = link.epoch;
      }
      for (const one of this.#all.values()) {
        if (link.state !== "ready") one.check = true;
        else if (one.status !== "conflict") void this.#flush(one);
      }
      this.#changed();
    });
    // 问关不关窗口的时候，手里还有只记在本机、书库没收下的：别的都存好了，也不能说都存好了。
    app.notice.subscribe(() => {
      if (this.left.value.some(({ stored }) => stored)) app.gaveUp();
    });
    this.#loading = this.#load();
  }

  /**
   * 页面告诉一声现在装着的是哪一份。书放掉重装过（从备份恢复了、合并了），手里存上了的就作废，
   * 没存上的交以前再对一次。
   */
  opened(manuscript: ManuscriptId, session: Session): void {
    const before = this.#opened.get(manuscript);
    this.#opened.set(manuscript, session);
    if (!before || before === session) return;
    this.#turn += 1;
    for (const [key, one] of this.#all) {
      if (one.manuscript !== manuscript) continue;
      if (!unsaved(one) && !one.busy) this.#all.delete(key);
      else {
        one.check = true;
        // 画着页面的当口叫的，等画完再交。
        if (one.status !== "conflict") queueMicrotask(() => this.#flush(one));
      }
    }
  }

  get turn(): number {
    return this.#turn;
  }

  /** 这一份是不是现在这个服务进程里读的。没有换过，就都是。 */
  isFresh(read: DocumentDetail): boolean {
    return this.#turn === 0 || this.#fresh.get(read) === this.#turn;
  }

  /** 认定这一份是现在读的。`tell` 是在画面之外认定的，要重画。 */
  markFresh(read: DocumentDetail, tell = false): void {
    this.#fresh.set(read, this.#turn);
    if (tell) this.#changed();
  }

  /**
   * 手里这一份存上了、读到的还是存上以前的。换库以后重新读到的旧，是库本来就旧；
   * 还没有重读的，照手里的摆。
   */
  ahead(one: Entry, read: Read): boolean {
    return (
      (one.epoch === this.#epoch || !read.fresh) && older(read.at, one.base)
    );
  }

  entry(manuscript: ManuscriptId, document: DocumentId): Entry | undefined {
    return this.#all.get(keyOf(manuscript, document));
  }

  /**
   * 画面上该摆哪一份：还没存上的、刚存上而读到的还是旧的，摆手里的；别的摆读到的。
   */
  shown(manuscript: ManuscriptId, document: DocumentId, read: Read): Content {
    const one = this.entry(manuscript, document);
    if (one && (unsaved(one) || this.ahead(one, read))) return one.now;
    return read.content;
  }

  /**
   * 编辑看着的是 `at` 这一份，后来他自己接着改、存上了的也算他看着的。别处改的不算：手里的几次是一次接一次
   * 存上的，别处插进来一次，这里就接不上。
   */
  mine(
    manuscript: ManuscriptId,
    document: DocumentId,
    at: DocumentAt,
  ): DocumentAt {
    const one = this.entry(manuscript, document);
    return one && one.epoch === this.#epoch && older(at, one.base)
      ? one.base
      : at;
  }

  /** 编辑动了字。`read` 是画面读到的那一份。 */
  change(
    manuscript: ManuscriptId,
    document: DocumentId,
    read: Read,
    now: Content,
  ): void {
    const key = keyOf(manuscript, document);
    const book = this.#opened.get(manuscript)?.book.value;
    let one = this.#all.get(key);
    if (!one || (!unsaved(one) && !this.ahead(one, read))) {
      one = {
        format: 1,
        manuscript,
        document,
        base: read.at,
        was: read.content,
        now,
        epoch: this.#epoch,
        status: "saved",
        stored: true,
        check: false,
        busy: false,
        moved: 0,
        ...(book && { book: { id: book.id, title: book.info.title } }),
      };
      this.#all.set(key, one);
    }
    // 照旧画面改的，交以前先对一次。
    if (!read.fresh) one.check = true;
    one.now = now;
    // 改回原来的样子，没有要存的了：没有存成什么。
    if (!unsaved(one)) this.#untell(one, false);
    one.since ??= Date.now();
    this.#keep(one);
    if (one.status !== "conflict") {
      one.status = unsaved(one) ? "saving" : "saved";
      this.#later(one);
    }
    this.#changed();
  }

  /** 编辑点了再存一次，或者正在写的那一篇写完了。 */
  retry(manuscript: ManuscriptId, document: DocumentId): void {
    const one = this.entry(manuscript, document);
    if (one) void this.#flush(one);
  }

  /** 手头的字交出去，等到有结果。全存上了返回真。 */
  async settle(
    manuscript: ManuscriptId,
    document: DocumentId,
  ): Promise<boolean> {
    await this.#loading;
    const one = this.entry(manuscript, document);
    if (!one) return true;
    const until = Date.now() + SETTLE_MS;
    void this.#flush(one);
    while ((one.busy || unsaved(one)) && Date.now() < until) {
      if (one.status === "held" || one.status === "conflict") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return !unsaved(one);
  }

  /**
   * 两份对不上，编辑说用他写的这一份：照服务里现在的样子盖上去。那边还有没存成版的手改，先替它存成一版，
   * 盖了也找得回来；没有存成、存完那边又改过、中间换过书库，都不盖。
   */
  async overwrite(
    manuscript: ManuscriptId,
    document: DocumentId,
  ): Promise<void> {
    const one = this.entry(manuscript, document);
    if (!one || one.busy) return;
    const { app } = this;
    const library = libraryOf(app);
    const swapped = () => library !== libraryOf(app) || swapping(app);
    /** 正替那边存着的那一份。存完就空了。 */
    let keeping: HandedOver | undefined;
    one.busy = true;
    this.#overSaid(one);
    try {
      let { at, content } = await this.#latest(one);
      // 等的时候编辑说了不要：那边的也不用替它存版了。
      if (!this.#holds(one)) return;
      if (at.edits > 0 && !swapped()) {
        const params = { manuscript, document, base: at, name: null };
        const next = at.version + 1;
        keeping = { manuscript, document, from: at, content, library };
        await app.client.write(
          { name: "documents.save_version", params },
          randomId(),
        );
        keeping = undefined;
        ({ at, content } = await this.#latest(one));
        // 不正好是刚存的那一版，就是那边又动过：没存成版的盖了找不回来，存成版的编辑也还没看过。
        if (!swapped() && !same(at, { version: next, edits: 0 })) {
          if (this.#holds(one)) this.#overSaid(one, app.tell(CHANGED_AGAIN));
          return;
        }
      }
      // 替那边存版的时候也可能说。
      if (!this.#holds(one)) return;
      if (swapped()) return this.#overSaid(one, app.tell(SWAPPED));
      this.#on(one, at);
      one.over = library;
      one.was = content;
      delete one.sent;
      one.check = false;
      one.status = "saving";
      one.moved = 0;
      delete one.error;
      this.#keep(one);
      this.#changed();
    } catch (caught) {
      if (!this.#holds(one)) return;
      const { code, reason } = toFailure(caught).error;
      if (code === "DOCUMENT_REFUSED" && reason.kind === "moved") {
        return this.#overSaid(one, app.tell(CHANGED_AGAIN));
      }
      if (code === "OUTCOME_UNKNOWN" && keeping) {
        return this.#keptUnsure(one, caught, keeping);
      }
      const cut = `现在的样子没有读到，${NOT_OVER}。再点一次就再来。`;
      return this.#overSaid(one, app.failReading(caught, cut));
    } finally {
      one.busy = false;
    }
    await this.#flush(one);
  }

  /** 替那边存版没有等到回话：不说存成了，也不说没有；给个办法只去看。`why` 是上一次没有查出来的缘由。 */
  #keptUnsure(
    one: Entry,
    caught: unknown,
    keeping: HandedOver,
    why = "",
  ): void {
    const look = async (): Promise<void> => {
      let words: string;
      try {
        const kept = await wasKept(this.app, keeping);
        const next = keeping.from.version + 1;
        words =
          kept === true
            ? `那边的手改存成第 ${next} 版了，你写的还没有盖上去。要用你写的，再点一次“用我写的这一份”。`
            : kept
              ? `那边现在有了新的一版，看不出是不是刚才那些手改。到版本里看一下，再定用哪一份。`
              : `那边的手改没有存成一版，${NOT_OVER}。要用你写的，再点一次“用我写的这一份”。`;
      } catch (again) {
        if (one.notOver !== notice) return;
        return this.#keptUnsure(one, caught, keeping, whyNot(again));
      }
      // 查的这会儿又点了、说了不要的，查到的用不着说了。
      if (one.notOver === notice) this.#overSaid(one, this.app.tell(words));
    };
    const doubt = KEPT_UNSURE + why;
    const notice = this.app.fail(caught, { check_result: look }, doubt);
    this.#overSaid(one, notice);
  }

  /** 换一句“没有盖上”的话。上一句说的已经过去了，收走。 */
  #overSaid(one: Entry, notice?: Notice): void {
    this.app.withdraw(one.notOver);
    one.notOver = notice;
  }

  /** 编辑说了不要他写的。 */
  drop(manuscript: ManuscriptId, document: DocumentId): void {
    const key = keyOf(manuscript, document);
    const one = this.#all.get(key);
    if (!one) return;
    clearTimeout(one.timer);
    // 正问着关不关窗口的，往后不能说都存好了。
    if (unsaved(one)) this.app.gaveUp();
    this.#untell(one, false);
    this.#overSaid(one);
    this.#all.delete(key);
    this.#local.erase(key);
    this.#changed();
  }

  #on(one: Entry, base: DocumentAt): void {
    one.base = base;
    one.epoch = this.#epoch;
  }

  async #latest({ manuscript, document }: Kept) {
    const params = { manuscript, document, version: null };
    const read = await this.app.client.read({ name: "documents.one", params });
    const detail = read!.value;
    return { at: atOf(detail), content: contentOf(detail) };
  }

  #later(one: Entry): void {
    clearTimeout(one.timer);
    const left = (one.since ?? Date.now()) + AT_MOST_MS - Date.now();
    const wait = Math.max(0, Math.min(WAIT_MS, left));
    one.timer = setTimeout(() => void this.#flush(one), wait);
  }

  async #flush(one: Entry): Promise<void> {
    clearTimeout(one.timer);
    if (one.busy || one.status === "conflict" || !this.#holds(one)) return;
    if (this.app.client.link.state !== "ready") return;
    if (!unsaved(one)) return this.#done(one);
    one.busy = true;
    one.status = "saving";
    delete one.error;
    this.#changed();
    let again: boolean;
    try {
      again = await this.#send(one);
    } catch (caught) {
      again = await this.#failed(one, toFailure(caught).error);
    }
    one.busy = false;
    this.#changed();
    if (!this.#holds(one)) return;
    // 交的时候又打了字，或者对过了可以接着交。
    if (again && unsaved(one)) void this.#flush(one);
    else if (!unsaved(one)) this.#done(one);
  }

  /** 编辑没有把这一份丢掉、换掉。 */
  #holds(one: Entry): boolean {
    return this.#all.get(keyOf(one.manuscript, one.document)) === one;
  }

  /** 交一次。返回后面还能不能接着交。 */
  async #send(one: Entry): Promise<boolean> {
    if (one.check && !(await this.#checked(one))) return false;
    if (!unsaved(one)) return false;
    one.sent ??= { id: randomId(), base: one.base, content: one.now };
    delete one.since;
    this.#keep(one);
    const { id, base, content } = one.sent;
    const { manuscript, document } = one;
    const params = { manuscript, document, base, ...content };
    const epoch = this.#epoch;
    await this.app.client.write({ name: "documents.save", params }, id);
    if (!this.#holds(one)) return false;
    one.base = { version: base.version, edits: base.edits + 1 };
    one.epoch = epoch;
    one.was = content;
    delete one.sent;
    delete one.over;
    one.moved = 0;
    this.#keep(one);
    return true;
  }

  /**
   * 看看服务里现在是什么。和改之前的、交出去的、手里的都不一样，就是别处改过了。
   * 返回能不能接着交。
   */
  async #checked(one: Entry): Promise<boolean> {
    const { at, content } = await this.#latest(one);
    one.check = false;
    if (same(content, one.now)) {
      this.#on(one, at);
      delete one.over;
      one.was = content;
      delete one.sent;
    } else if (
      same(content, one.was) &&
      (one.over === undefined || one.over === libraryOf(this.app))
    ) {
      this.#on(one, at);
      if (one.sent && !same(one.sent.base, at)) delete one.sent;
    } else if (!one.sent || !same(content, one.sent.content)) {
      // 版本号对得上也不能信：从备份恢复过的库，号一样，字不一样。
      this.#conflict(one);
      return false;
    }
    return true;
  }

  /** 没交成。返回能不能马上再交。 */
  async #failed(one: Entry, error: ServiceError): Promise<boolean> {
    if (!this.#holds(one)) return false;
    if (error.code === "DOCUMENT_REFUSED" && error.reason.kind === "moved") {
      delete one.sent;
      one.check = true;
      // 对过一样还是说过期，不来回试了，请编辑看。
      if (++one.moved > MOVED_AT_MOST) {
        this.#conflict(one);
        return false;
      }
      try {
        return await this.#checked(one);
      } catch (caught) {
        error = toFailure(caught).error;
      }
    }
    // 服务说清了没有写的，下回照那时的字另交一份。说不准的，原样留着，对过再交。
    const unsure =
      error.retryable ||
      error.code === "OUTCOME_UNKNOWN" ||
      error.code === "SERVICE_INTERRUPTED";
    if (unsure) one.check = true;
    else delete one.sent;
    one.status = "held";
    one.error = error;
    this.#keep(one);
    // 只是断开的，接上自己会再交，用不着说。
    if (!unsure) {
      this.#warn(one, "服务没有收。字还在这台电脑上，到那一篇里看一下。");
    }
    return false;
  }

  #conflict(one: Entry): void {
    one.status = "conflict";
    delete one.sent;
    delete one.over;
    this.#keep(one);
    this.#warn(
      one,
      "那一篇在别处改过了。两份都留着，到那一篇里看一下，选用哪一份。",
    );
  }

  /** 这本书的文档页没有打开着，那一页上的话编辑看不到：在上面说一声，一篇只说一次。 */
  #warn(one: Entry, why: string): void {
    if (this.#opened.has(one.manuscript) || this.#warned.has(one)) return;
    this.#warned.add(one);
    const where = one.book ? `《${one.book.title}》的` : "";
    this.app.tell(
      `上次在${where}文档“${titleOf(one.now)}”里改的字还没有存进书库：${why}`,
    );
  }

  #done(one: Entry): void {
    one.status = "saved";
    delete one.error;
    this.#local.erase(keyOf(one.manuscript, one.document));
    one.stored = true;
    this.#changed();
  }

  #keep(one: Entry): void {
    const { format, manuscript, document, base, was, now, sent, book } = one;
    const key = keyOf(manuscript, document);
    if (!unsaved(one)) return this.#local.erase(key);
    const kept: Kept = {
      format,
      manuscript,
      document,
      base,
      was,
      now,
      ...(sent && { sent }),
      ...(book && { book }),
    };
    void this.#local.keep(key, kept).then((stored) => {
      one.stored = stored;
      if (stored) one.recorded = now;
      this.#changed();
    });
  }

  async #load(): Promise<void> {
    const { found, whole } = await this.#local.load();
    this.missed = !whole;
    for (const [key, value] of found) {
      const kept = value as Kept;
      if (kept.format !== 1 || this.#all.has(key)) continue;
      this.#all.set(key, {
        ...kept,
        epoch: undefined,
        status: "saving",
        stored: true,
        recorded: kept.now,
        check: true,
        busy: false,
        moved: 0,
      });
    }
    this.loaded = true;
    if (this.missed && this.#opened.size === 0) this.app.tell(MISSED);
    this.#changed();
    for (const one of this.#all.values()) void this.#flush(one);
  }

  #changed(): void {
    this.tick.set(this.tick.value + 1);
    const left = [...this.#all.values()].filter(unsaved).map((one) => ({
      manuscript: one.manuscript,
      document: one.document,
      title: one.now.title,
      stored: one.recorded === one.now,
    }));
    if (!same(left, this.left.value)) this.left.set(left);
    for (const one of this.#all.values()) this.#tell(one);
    // 换掉了、重新装过的，留着的是另外一份。
    for (const one of [...this.#told.keys()])
      if (!this.#holds(one)) this.#untell(one, !unsaved(one));
  }

  /**
   * 还没存上、这台电脑上也没有记下的，登记给外壳：关窗口以前要问。记下了、存上了就收走。
   * 书库收下了才算存好；只是本机记下的，正问着关不关窗口也不能说都存好了。
   */
  #tell(one: Entry): void {
    if (!unsaved(one)) return this.#untell(one, true);
    if (one.recorded === one.now) return this.#untell(one, false);
    if (this.#told.get(one) === one.now) return;
    this.#told.set(one, one.now);
    const what = `文档“${titleOf(one.now)}”的手改`;
    const page = "documents" as const;
    const { document, book } = one;
    this.app.holdUnstored(one, {
      what,
      route: book ? { page, book: book.id, document } : { page: "library" },
    });
  }

  #untell(one: Entry, stored: boolean): void {
    if (!this.#told.delete(one)) return;
    this.app.holdUnstored(one, undefined, stored);
  }
}
