import type { BookId } from "../../generated/BookId";
import { LOCAL_DRAFT_FORMAT } from "../../generated/constants";
import type { DataVersion } from "../../generated/DataVersion";
import type { IntentId } from "../../generated/IntentId";
import type { LocalDraft } from "../../generated/LocalDraft";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { ServiceError } from "../../generated/ServiceError";
import type { WriteId } from "../../generated/WriteId";
import type { WriteOp } from "../../generated/WriteOp";
import type { WriteReceipt } from "../../generated/WriteReceipt";
import { ServiceFailure } from "../../transport/frame";
import { toFailure } from "../../transport/host";
import { randomId } from "../../transport/id";
import type { Kept, LocalDrafts } from "./localDrafts";
import type { Unsaved } from "./merging";

export type SaveState =
  | { kind: "saved" }
  | { kind: "saving" }
  /** 没存上，可以用原来的写入标识再来。服务重新接上时会自动再来一次。 */
  | { kind: "held"; error: ServiceError }
  /** 依据变了，或者修改用不上。草稿留着，不再自动提交。 */
  | { kind: "conflict"; error: ServiceError };

/** 从来没有发过、说不准依据哪一版的草稿，本机记这个版本。服务里没有它。 */
export const UNKNOWN = 0 as DataVersion;

/** 一次编辑，等着交。 */
interface Draft extends Unsaved {
  readonly kind: "draft";
  readonly id: WriteId;
  /** 属于哪一步。连着打字分几次交的，用同一个。 */
  readonly intent: IntentId;
  readonly at: number;
  /** 发过就定下来，重发时一个字也不能变。 */
  op?: WriteOp;
  /** 本机存下的是依据哪一版的。没存成就没有。 */
  stored?: Promise<DataVersion | undefined>;
}

/** 不是改字的一次写，比如撤销。和改字排在一个队里，先后不乱。 */
interface Errand {
  readonly kind: "errand";
  readonly id: WriteId;
  /** 轮到它才定做什么：前面的都存好了，依据的版本才是对的。没有可做的就返回空的。 */
  make(): Promise<WriteOp | undefined>;
  op?: WriteOp;
  receipt?: WriteReceipt;
  /** 写下了，把稿件换成新的。做完才轮到后面的。没读成会再叫一次。 */
  done(): Promise<void>;
  resolve(receipt: WriteReceipt | undefined): void;
  reject(failure: ServiceFailure): void;
}

/** 本机存的草稿，要和一份新的在一次里换好的。 */
export interface Swap {
  put: readonly LocalDraft[];
  remove: readonly WriteId[];
}

export interface DraftsHost {
  write(op: WriteOp, id: WriteId): Promise<WriteReceipt>;
  onState(state: SaveState): void;
  /** 本机记得怎么样变了：开始记、记成了、没记成。 */
  onKept(): void;
  /** 稿件在别处变了。把等着的合到新的上面，用 `rebase` 换掉；合不了返回 `false`。 */
  merge(): Promise<boolean>;
}

/** 已经改了、还没确认存好的编辑，按先后一次交一份。没收到回执的，本机都另有一份。 */
export class Drafts {
  #queue: (Draft | Errand)[] = [];
  #state: SaveState = { kind: "saved" };
  #busy = false;
  /** 服务接上过几次。交的途中断开又接上了，就接着交。 */
  #resumed = 0;
  /** 先不交：断开了，或者接上了还没核对过。收下的照样排着、记在本机。 */
  #paused = false;
  /** 编辑器手里还没交出来的，先在本机记着。交出来时用同一个写号，正好盖掉。 */
  #sketch: { id: WriteId; intent: IntentId; at: number } | undefined;
  #lastAt = 0;
  #lastIntent: IntentId | undefined;
  /** 编辑说了不要、窗口正要关：手里的一份不丢，也一份不交。没关成就 `stay`。 */
  #leaving = false;
  /** 本机没记下的那几份。排在它们后面的重开时不能照先后直接交，中间会缺一份。 */
  readonly #missing = new Set<WriteId>();
  /** 正往本机写、还没有结果的，各是最近的哪一次。 */
  readonly #writing = new Map<WriteId, Promise<boolean>>();

  constructor(
    readonly manuscript: ManuscriptId,
    readonly book: BookId,
    /** 现在依据的版本：前面那些都存好以后的。 */
    private base: DataVersion,
    private readonly host: DraftsHost,
    private readonly local: LocalDrafts,
  ) {}

  get version(): DataVersion {
    return this.base;
  }

  get state(): SaveState {
    return this.#state;
  }

  get unsaved(): boolean {
    return this.#queue.length > 0;
  }

  /** 没交上去的，还在打、已经交到这里的也算，本机记得怎么样。 */
  get kept(): Kept {
    const ids = this.#drafts.map(({ id }) => id);
    if (this.#sketch) ids.push(this.#sketch.id);
    if (ids.some((id) => this.#missing.has(id))) return "lost";
    return ids.some((id) => this.#writing.has(id)) ? "storing" : "stored";
  }

  /** 还在打的字，先在本机记过一份没有。 */
  get sketching(): boolean {
    return !!this.#sketch;
  }

  /** 有没有等着交的编辑。撤销这些不算。 */
  get hasEdits(): boolean {
    return this.#drafts.length > 0;
  }

  /** 等着交的编辑，按先后。 */
  get waiting(): readonly LocalDraft[] {
    return this.#drafts.map((one) => this.#record(one, UNKNOWN));
  }

  get #drafts(): Draft[] {
    return this.#queue.filter((one) => one.kind === "draft");
  }

  /** 收下一次编辑。`goesOn` 是接着上一次打的，算同一步。`swap` 是本机要一起换掉的。 */
  add(edit: Unsaved, goesOn: boolean, swap?: Swap): void {
    const sketch = this.#sketch ?? this.#next(goesOn);
    this.#sketch = undefined;
    const { changes, before } = edit;
    const draft: Draft = { kind: "draft", ...sketch, changes, before };
    this.#queue.push(draft);
    this.#keep(draft, this.#expected(draft), swap);
    this.#go();
  }

  /** 还在打的字，先在本机记一份。`undefined` 是又改回去了，不用记了。 */
  sketch(edit: Unsaved | undefined, goesOn: boolean): void {
    if (edit) {
      this.#sketch ??= this.#next(goesOn);
      const draft = { kind: "draft", ...this.#sketch, ...edit } as const;
      void this.#keep(draft, this.#expected(draft));
    } else if (this.#sketch) {
      void this.local.change([], [this.#sketch.id]);
      this.#sketch = undefined;
    }
  }

  /**
   * 排队做一次不是改字的写，返回回执；没有可做的就没有。`done` 在写下以后、轮到后面的以前做。
   * 做不成就抛 `ServiceFailure`；断开的不算，接上以后用原来的写号再来。
   */
  perform(
    make: Errand["make"],
    done: Errand["done"],
  ): Promise<WriteReceipt | undefined> {
    if (this.#state.kind === "conflict") {
      return Promise.reject(new ServiceFailure(this.#state.error));
    }
    return new Promise((resolve, reject) => {
      const id = randomId<WriteId>();
      this.#queue.push({ kind: "errand", id, make, done, resolve, reject });
      this.#go();
    });
  }

  /** 服务断开了。接上以后也要等核对过，再叫 `resume`。 */
  pause(): void {
    this.#paused = true;
    // 没存上是因为断开，接上以后会自己再来，不用再留着那条“再试一次”。
    if (this.#state.kind === "held") this.#state = { kind: "saving" };
  }

  /** 服务重新接上、核对过了，或者编辑点了再试。 */
  resume(): void {
    this.#paused = false;
    this.#resumed += 1;
    if (this.#state.kind !== "conflict") void this.#submitAll();
  }

  /** 上次留下、交不进去的排进来。它们依据的是旧稿件，`rebase` 以前一份也不能交。 */
  restore(left: readonly LocalDraft[]): void {
    for (const { write_id: id, edit, before, at } of left) {
      const { intent, changes } = edit;
      this.#lastAt = Math.max(this.#lastAt, at);
      this.#queue.push({ kind: "draft", id, intent, changes, before, at });
    }
    this.#set({ kind: "conflict", error: STALE });
  }

  /**
   * 等着交的都合到了 `base` 这一版上，`merged` 和 `waiting` 一一对应，没有改动的就不用交了。
   * `leftover` 是还要编辑来定的，留在本机，用原来的写号。换掉旧的和存下新的在一次里做完：
   * 只做一半的话，下次打开会把同一处改两遍。
   */
  rebase(
    base: DataVersion,
    merged: readonly Unsaved[],
    leftover: readonly LocalDraft[],
  ): void {
    this.base = base;
    const old = this.#drafts;
    const fresh = new Map<Draft | Errand, Draft>();
    merged.forEach(({ changes, before }, nth) => {
      if (changes.length === 0) return;
      const { intent, at } = old[nth]!;
      const id = randomId<WriteId>();
      fresh.set(old[nth]!, { kind: "draft", id, intent, at, changes, before });
    });
    this.#queue = this.#queue.flatMap<Draft | Errand>((one) =>
      one.kind === "errand" ? [one] : (fresh.get(one) ?? []),
    );
    const kept = new Set(leftover.map((one) => one.write_id));
    const all = [...fresh.values()].map((one) => ({
      one,
      base: this.#expected(one),
    }));
    const done = this.local.change(
      [...all.map(({ one, base }) => this.#record(one, base)), ...leftover],
      old.map(({ id }) => id).filter((id) => !kept.has(id)),
      (ids) => this.#recorded(ids),
    );
    for (const { one, base } of all) one.stored = this.#stored(done, one, base);
    if (this.#state.kind === "conflict") this.#set({ kind: "saved" });
    this.#go();
  }

  /** 这一份是不是这里正管着的，排着队的、还在打的都算。 */
  owns(id: WriteId): boolean {
    return (
      this.#sketch?.id === id || this.#queue.some((draft) => draft.id === id)
    );
  }

  /** 排着队的撤销这一类不做了。有没有这样的。 */
  dropErrands(): boolean {
    const errands = this.#queue.filter((one) => one.kind === "errand");
    this.#queue = this.#drafts;
    for (const one of errands) one.resolve(undefined);
    return errands.length > 0;
  }

  /**
   * 编辑说了都不要、窗口正要关：本机的删掉，真删掉了才返回 `true`，没有就可以再叫一次。
   * 手里的都留着，只是不再交：窗口没关成的话，眼前还是这些字，队里缺了哪一份都会写错地方。
   */
  leave(): Promise<boolean> {
    this.#leaving = true;
    const gone = this.#drafts.map(({ id }) => id);
    if (this.#sketch) gone.push(this.#sketch.id);
    return this.local.clear(gone);
  }

  /** 窗口不关了，接着交。本机可能清掉了几份，迟到的还会再清，照手里的重新记一遍，排在它后面。 */
  stay(): void {
    if (!this.#leaving) return;
    this.#leaving = false;
    // 发过的那一份，本机要照发的时候记，重开才认得出。
    const all = this.#drafts.map((one) => ({
      one,
      base: one.op ? this.base : this.#expected(one),
    }));
    const done = this.local.change(
      all.map(({ one, base }) => this.#record(one, base)),
      [],
      (ids) => this.#recorded(ids),
    );
    for (const { one, base } of all) one.stored = this.#stored(done, one, base);
    this.#go();
  }

  #next(goesOn: boolean): { id: WriteId; intent: IntentId; at: number } {
    if (!goesOn || !this.#lastIntent) this.#lastIntent = randomId<IntentId>();
    // 同一毫秒里的两份也要分得出先后。
    this.#lastAt = Math.max(Date.now(), this.#lastAt + 1);
    return { id: randomId(), intent: this.#lastIntent, at: this.#lastAt };
  }

  #go(): void {
    const { kind } = this.#state;
    if (kind !== "conflict" && kind !== "held") void this.#submitAll();
  }

  async #submitAll(): Promise<void> {
    // 这时交不了的，也不能还说着“已保存”。
    if (this.unsaved && this.#state.kind === "saved") {
      this.#set({ kind: "saving" });
    }
    if (this.#busy || this.#paused) return;
    this.#busy = true;
    for (let one = this.#queue[0]; one; one = this.#queue[0]) {
      if (this.#paused || this.#leaving) {
        this.#busy = false;
        return;
      }
      this.#set({ kind: "saving" });
      const resumed = this.#resumed;
      try {
        await (one.kind === "draft" ? this.#submit(one) : this.#perform(one));
      } catch (caught) {
        const failure = await this.#merged(one, toFailure(caught));
        if (!failure) continue;
        // 窗口要关了，合不合得了、要不要再试都先不定：不关了再用原来的写号交一次。
        if (this.#leaving && one.kind === "draft") continue;
        const { error } = failure;
        if (error.retryable) {
          // 断开的那一头统一来说，这里不另外提示。
          if (this.#paused || this.#resumed !== resumed) continue;
          this.#busy = false;
          this.#set({ kind: "held", error });
          return;
        }
        if (one.kind === "errand") {
          this.#remove(one);
          one.reject(failure);
          continue;
        }
        // 等的时候编辑可能已经不要它了。
        if (!this.#queue.includes(one)) continue;
        this.#busy = false;
        this.#set({ kind: "conflict", error });
        return;
      }
    }
    this.#busy = false;
    this.#set({ kind: "saved" });
  }

  /** 一份没做成。改字的依据过期了，就合到新的上面，合好了就没有失败。 */
  async #merged(
    one: Draft | Errand,
    failure: ServiceFailure,
  ): Promise<ServiceFailure | undefined> {
    if (one.kind === "errand" || !isStale(failure.error)) return failure;
    try {
      return (await this.host.merge()) ? undefined : failure;
    } catch (caught) {
      // 只是没读成，不能说成合不了，再来一次就好。断开时，这个可能比断开的消息先到。
      const unread = toFailure(caught);
      return unread.error.retryable ? unread : failure;
    }
  }

  async #submit(draft: Draft): Promise<void> {
    if (!draft.op) {
      if ((await draft.stored) !== this.base) {
        await this.#keep(draft, this.base);
      }
      // 等的时候不要它了，就不能再交；断开了，接上也要先核对过。
      if (this.#paused || this.#leaving || !this.#queue.includes(draft)) return;
      draft.op = {
        name: "manuscript.commit_edit",
        params: this.#edit(draft, this.base),
      };
    }
    const receipt = await this.host.write(draft.op, draft.id);
    this.#written(receipt);
    this.#remove(draft);
    void this.local.change([], [draft.id]);
  }

  async #perform(errand: Errand): Promise<void> {
    if (!errand.op) {
      const op = await errand.make();
      // 等的时候断开过，这是照原来那个库定的；接上、核对过再定一次。
      if (this.#paused || this.#leaving || !this.#queue.includes(errand)) {
        return;
      }
      if (!op) {
        this.#remove(errand);
        errand.resolve(undefined);
        return;
      }
      errand.op = op;
    }
    errand.receipt ??= await this.host.write(errand.op, errand.id);
    try {
      // 依据的版本由它换：手里的文字还是旧的，换成新的以前不能说是新版本，也不能交后面的。
      await errand.done();
    } catch (caught) {
      // 断开了就等接上再读。别的毛病读不回来，后面再交会报过期，那时再合。
      if (toFailure(caught).error.retryable) throw caught;
    }
    // 窗口要关时不往新的稿件上合，不关了再做一遍。
    if (this.#leaving) return;
    this.#remove(errand);
    errand.resolve(errand.receipt);
  }

  #written({ changed }: WriteReceipt): void {
    const text = changed.find(
      ({ book, area }) => book === this.book && area === "text",
    );
    if (text) this.base = text.version;
  }

  #remove(one: Draft | Errand): void {
    this.#queue = this.#queue.filter((other) => other !== one);
  }

  /** 本机存一份。交出去以前要先存好：交了没有回音的，重开时才认得出。 */
  #keep(
    draft: Draft,
    base: DataVersion,
    { put, remove }: Swap = { put: [], remove: [] },
  ): Promise<unknown> {
    const done = this.local.change(
      [this.#record(draft, base), ...put],
      remove,
      (ids) => this.#recorded(ids),
    );
    draft.stored = this.#stored(done, draft, base);
    return draft.stored;
  }

  async #stored(
    done: Promise<boolean>,
    { id }: Draft,
    base: DataVersion,
  ): Promise<DataVersion | undefined> {
    this.#writing.set(id, done);
    this.host.onKept();
    const stored = await done;
    // 又写了一遍的，成没成看后面那一次。
    const last = this.#writing.get(id) === done;
    if (last) this.#writing.delete(id);
    if (stored) this.#recorded([id]);
    else if (last) {
      this.#missing.add(id);
      this.host.onKept();
    }
    return stored ? base : undefined;
  }

  /** 这几份记下了。页面上说过的话要跟着改。 */
  #recorded(ids: readonly string[]): void {
    for (const id of ids) this.#missing.delete(id as WriteId);
    this.host.onKept();
  }

  /** 轮到它时会依据哪一版。前面有说不准的，就是 [`UNKNOWN`]，重开时按段合，不直接交。 */
  #expected(draft: Unsaved): DataVersion {
    const nth = this.#queue.indexOf(draft as Draft);
    const ahead = nth < 0 ? this.#queue : this.#queue.slice(0, nth);
    if (ahead.some(({ id }) => this.#missing.has(id))) return UNKNOWN;
    if (ahead.some((one) => one.kind === "errand")) return UNKNOWN;
    return (this.base + ahead.length) as DataVersion;
  }

  #edit({ intent, changes }: Draft, base: DataVersion) {
    return { manuscript: this.manuscript, base, intent, changes: [...changes] };
  }

  #record(draft: Draft, base: DataVersion): LocalDraft {
    return {
      format: LOCAL_DRAFT_FORMAT,
      book: this.book,
      write_id: draft.id,
      edit: this.#edit(draft, base),
      before: [...draft.before],
      at: draft.at,
    };
  }

  #set(state: SaveState): void {
    this.#state = state;
    this.host.onState(state);
  }
}

const STALE: ServiceError = {
  code: "EDIT_STALE",
  reason: { kind: "text_changed", base: UNKNOWN, current: UNKNOWN },
  next: "refresh_compare",
  retryable: false,
  scope: "window",
};

function isStale(error: ServiceError): boolean {
  return error.code === "EDIT_STALE" && error.reason.kind === "text_changed";
}
