// 手改的字：打一个字就先记在这台电脑上，停一会儿交给服务，收到回执才算存上。
//
// 放在页面之外，换篇、换书、切页都照样交；关窗、崩掉、刷新以后，本机那一份读回来接着交。
// 交出去没有回音的，用原来的写号和原样的内容再交：服务认得，不会改两遍。
// 服务里已经不是改之前那一份了（AI 写了新的一版、别处改过、从备份恢复过），两份都留着，请编辑定。

import type { DocumentAt } from "../../generated/DocumentAt";
import type { DocumentId } from "../../generated/DocumentId";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { ServiceError } from "../../generated/ServiceError";
import type { WriteId } from "../../generated/WriteId";
import type { App } from "../../shell/app";
import { Store } from "../../shell/store";
import { toFailure } from "../../transport/host";
import { randomId } from "../../transport/id";
import { atOf, type Content, contentOf, older, same } from "./model";

/** 停手这么久才交。字早就记在本机了，不怕晚。 */
const WAIT_MS = 600;
/** 做“存为版本”这些事以前，最多等手头的字存这么久。 */
const SETTLE_MS = 5000;
/** 连着几次说过期，就不自己试了。 */
const MOVED_AT_MOST = 2;
const PREFIX = "ai7-document-draft ";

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
}

export interface Entry extends Kept {
  status: Status;
  error?: ServiceError;
  /** 本机记下了没有。没记下、又没存上的，关了窗口就没了。 */
  stored: boolean;
  /** 读回来的、断开过的：交以前先看服务里现在是什么。 */
  check: boolean;
  busy: boolean;
  /** 连着几次说过期。 */
  moved: number;
  timer?: ReturnType<typeof setTimeout>;
}

const keyOf = (manuscript: ManuscriptId, document: DocumentId): string =>
  `${PREFIX}${manuscript} ${document}`;

export const unsaved = (one: Entry): boolean =>
  !!one.sent || !same(one.now, one.was);

export class HandEdits {
  /** 变了就加一，画面照着重画。 */
  readonly tick = new Store(0);
  readonly #all = new Map<string, Entry>();

  constructor(readonly app: App) {
    this.#load();
    app.link.subscribe(({ state }) => {
      for (const one of this.#all.values()) {
        if (state !== "ready") one.check = true;
        else if (one.status !== "conflict") void this.#flush(one);
      }
    });
    for (const one of this.#all.values()) void this.#flush(one);
  }

  entry(manuscript: ManuscriptId, document: DocumentId): Entry | undefined {
    return this.#all.get(keyOf(manuscript, document));
  }

  /**
   * 画面上该摆哪一份：还没存上的、刚存上而读到的还是旧的，摆手里的；别的摆读到的。
   */
  shown(
    manuscript: ManuscriptId,
    document: DocumentId,
    read: { at: DocumentAt; content: Content },
  ): Content {
    const one = this.entry(manuscript, document);
    if (one && (unsaved(one) || older(read.at, one.base))) return one.now;
    return read.content;
  }

  /** 编辑动了字。`read` 是画面读到的那一份。 */
  change(
    manuscript: ManuscriptId,
    document: DocumentId,
    read: { at: DocumentAt; content: Content },
    now: Content,
  ): void {
    const key = keyOf(manuscript, document);
    let one = this.#all.get(key);
    if (!one || (!unsaved(one) && !older(read.at, one.base))) {
      one = {
        format: 1,
        manuscript,
        document,
        base: read.at,
        was: read.content,
        now,
        status: "saved",
        stored: true,
        check: false,
        busy: false,
        moved: 0,
      };
      this.#all.set(key, one);
    }
    one.now = now;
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

  /** 两份对不上，编辑说用他写的这一份：照服务里现在的样子盖上去。 */
  async overwrite(
    manuscript: ManuscriptId,
    document: DocumentId,
  ): Promise<void> {
    const one = this.entry(manuscript, document);
    if (!one) return;
    try {
      const { at, content } = await this.#latest(one);
      one.base = at;
      one.was = content;
      delete one.sent;
      one.check = false;
      one.status = "saving";
      one.moved = 0;
      delete one.error;
      this.#keep(one);
      this.#changed();
      await this.#flush(one);
    } catch (caught) {
      this.app.failReading(caught, "没有读到现在的样子，你写的字还在。");
    }
  }

  /** 编辑说了不要他写的。 */
  drop(manuscript: ManuscriptId, document: DocumentId): void {
    const key = keyOf(manuscript, document);
    const one = this.#all.get(key);
    if (!one) return;
    clearTimeout(one.timer);
    this.#all.delete(key);
    this.#erase(key);
    this.#changed();
  }

  async #latest({ manuscript, document }: Kept) {
    const params = { manuscript, document, version: null };
    const read = await this.app.client.read({ name: "documents.one", params });
    const detail = read!.value;
    return { at: atOf(detail), content: contentOf(detail) };
  }

  #later(one: Entry): void {
    clearTimeout(one.timer);
    one.timer = setTimeout(() => void this.#flush(one), WAIT_MS);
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
    this.#keep(one);
    const { id, base, content } = one.sent;
    const { manuscript, document } = one;
    const params = { manuscript, document, base, ...content };
    await this.app.client.write({ name: "documents.save", params }, id);
    if (!this.#holds(one)) return false;
    one.base = { version: base.version, edits: base.edits + 1 };
    one.was = content;
    delete one.sent;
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
      one.base = at;
      one.was = content;
      delete one.sent;
    } else if (same(content, one.was)) {
      one.base = at;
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
    return false;
  }

  #conflict(one: Entry): void {
    one.status = "conflict";
    delete one.sent;
    this.#keep(one);
  }

  #done(one: Entry): void {
    one.status = "saved";
    delete one.error;
    this.#erase(keyOf(one.manuscript, one.document));
    one.stored = true;
    this.#changed();
  }

  #keep(one: Entry): void {
    const { format, manuscript, document, base, was, now, sent } = one;
    const key = keyOf(manuscript, document);
    if (!unsaved(one)) return this.#erase(key);
    try {
      const kept: Kept = { format, manuscript, document, base, was, now };
      localStorage.setItem(key, JSON.stringify({ ...kept, sent }));
      one.stored = true;
    } catch {
      // 旧的那一份留着比没有强，但不能说记下了。
      one.stored = false;
    }
  }

  #erase(key: string): void {
    try {
      localStorage.removeItem(key);
    } catch {
      // 清不掉的，下回打开核对出已经存过，再清。
    }
  }

  #load(): void {
    for (let nth = 0; nth < localStorage.length; nth++) {
      const key = localStorage.key(nth)!;
      if (!key.startsWith(PREFIX)) continue;
      try {
        const kept = JSON.parse(localStorage.getItem(key)!) as Kept;
        if (kept.format !== 1) continue;
        this.#all.set(key, {
          ...kept,
          status: "saving",
          stored: true,
          check: true,
          busy: false,
          moved: 0,
        });
      } catch {
        // 读不懂的不动它。
      }
    }
  }

  #changed(): void {
    this.tick.set(this.tick.value + 1);
  }
}
