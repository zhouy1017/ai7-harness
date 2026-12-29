import type { BookId } from "../../generated/BookId";
import { LOCAL_DRAFT_FORMAT } from "../../generated/constants";
import type { LocalDraft } from "../../generated/LocalDraft";
import type { MarkId } from "../../generated/MarkId";
import type { Position } from "../../generated/Position";
import type { WriteId } from "../../generated/WriteId";

/** 手里的字在这台电脑上记得怎么样：记着了；正在记，还没有结果；没有记下来。 */
export type Kept = "stored" | "storing" | "lost";

/** 几样合起来说，照最差的那一样。 */
export const worst = (all: readonly Kept[]): Kept =>
  (["lost", "storing"] as const).find((one) => all.includes(one)) ?? "stored";

/**
 * 写到一半、还没交出去的一条批注。和草稿放在一处，格式不同，互相不认。
 */
export interface HalfComment {
  readonly book: BookId;
  /** 写在哪张卡片上。正要新加的没有，一本书只有一条。 */
  readonly mark: MarkId | null;
  /** 正交着、给接着写的让出了位置的，另有一把钥匙：原来写在哪张卡片上，新加的是空的。 */
  readonly on?: MarkId | null;
  /** 交上去以后那条批注、那条回复的号。重开时照它认出已经收下的，不再摆出来叫人交第二遍。 */
  readonly id: string;
  readonly form: string;
  readonly value: string;
  /** 卡片所在的那一段，或者新加时选中的那几处。 */
  readonly places: readonly HalfPlace[];
}

export interface HalfPlace {
  readonly position: Position;
  /** 选中的字。 */
  readonly text: string;
  /** 那一段当时的全部文字。回来时一个字都没变，才认得准还是那一处。 */
  readonly whole: string;
  /** 在表格里。 */
  readonly cell: boolean;
}

const HALF_FORMAT = "comment-1";
const halfKey = (book: BookId, mark: MarkId | null): string =>
  `comment ${book} ${mark ?? "new"}`;

const NAME = "ai7-drafts";
const STORE = "drafts";
/** 本机存不动时最多等多久。存草稿是防万一，不能反过来拦着交给服务。 */
const LIMIT_MS = 1000;
/** 打开时最多等多久。上次没存的字多半就在里面，宁可慢一点。 */
const READ_LIMIT_MS = 10_000;
/** 编辑说了不要的，最多等多久清掉。没清掉就关窗口，下次又会摆出来。 */
const CLEAR_LIMIT_MS = 5000;

/**
 * 还没有收到回执的字，在这台电脑上另存一份，窗口没了也找得回。收到回执才删。
 * 先叫的先做，一次里的几样要么都做、要么都不做。存不了就算了，返回 `false`。
 */
export class LocalDrafts {
  // 整个窗口共用一个队：一本书的页面放掉以前排着的，也先于后来的清掉做完。
  static #database: Promise<IDBDatabase> | undefined;
  static #last: Promise<unknown> = Promise.resolve();
  /** 每条写到一半的批注最近一次要存的。盘慢时排着的旧的不用再存，清掉也不用等它们。 */
  static readonly #latest = new Map<string, HalfComment>();
  /** 正排着队的，每一样最后轮到哪一次写或清。改口只认它：前面那次做成的，后面还要动。 */
  static readonly #touched = new Map<string, symbol>();

  /** 这本书留下的，按先后。别的格式的不认识，留着不动。读不出来就抛错，不能当成没有。 */
  async of(book: BookId): Promise<LocalDraft[]> {
    const found = await this.#all<LocalDraft>(book, LOCAL_DRAFT_FORMAT);
    return found.sort((one, other) => one.at - other.at);
  }

  /** 这本书写到一半的批注。读不出来就抛错。 */
  halfComments(book: BookId): Promise<HalfComment[]> {
    return this.#all<HalfComment>(book, HALF_FORMAT);
  }

  /** `late` 见 `#do`。 */
  keepHalf(one: HalfComment, late: () => void): Promise<boolean> {
    const key = halfKey(one.book, one.mark);
    LocalDrafts.#latest.set(key, one);
    return this.#do(
      "readwrite",
      (store) => {
        if (LocalDrafts.#latest.get(key) !== one) return;
        LocalDrafts.#latest.delete(key);
        store.put({ ...one, format: HALF_FORMAT, write_id: key });
      },
      LIMIT_MS,
      [key],
      late,
    );
  }

  /** 清掉这几条。等到真清掉了才返回 `true`。 */
  dropHalf(book: BookId, marks: readonly (MarkId | null)[]): Promise<boolean> {
    const keys = marks.map((mark) => halfKey(book, mark));
    for (const key of keys) LocalDrafts.#latest.delete(key);
    return this.#do(
      "readwrite",
      (store) => {
        for (const key of keys) store.delete(key);
      },
      CLEAR_LIMIT_MS,
      keys,
    );
  }

  /** 这本书写到一半的批注全清掉。书删掉了才用。 */
  async dropAllHalf(book: BookId): Promise<void> {
    const left = await this.halfComments(book);
    await this.dropHalf(
      book,
      left.map(({ mark }) => mark),
    );
  }

  async #all<One extends { book: BookId }>(
    book: BookId,
    format: unknown,
  ): Promise<One[]> {
    let found: (One & { format: unknown })[] | undefined;
    const read = (store: IDBObjectStore): void => {
      const asked = store.getAll();
      asked.onsuccess = () => (found = asked.result as typeof found);
    };
    const done = await this.#do("readonly", read, READ_LIMIT_MS);
    if (!done || !found) throw new Error("本机的草稿没有读出来");
    return found.filter((one) => one.book === book && one.format === format);
  }

  change(
    put: readonly LocalDraft[],
    remove: readonly WriteId[] = [],
    late?: (ids: readonly string[]) => void,
    limit = LIMIT_MS,
  ): Promise<boolean> {
    if (put.length + remove.length === 0) return Promise.resolve(true);
    return this.#do(
      "readwrite",
      (store) => {
        for (const id of remove) store.delete(id);
        for (const one of put) store.put(one);
      },
      limit,
      [...remove, ...put.map(({ write_id }) => write_id)],
      late,
    );
  }

  /** 编辑说了不要的这几份，等到真清掉了才返回 `true`。 */
  clear(gone: readonly WriteId[]): Promise<boolean> {
    return this.change([], gone, undefined, CLEAR_LIMIT_MS);
  }

  /**
   * 到 `limit` 还没做完就先答 `false`，活照做；后来做成了叫 `late`，好改口。`keys` 是动到的几样，
   * 给 `late` 的只有其中没有再排上别的写、别的清的；一样也不剩就不叫。
   */
  #do(
    mode: IDBTransactionMode,
    work: (store: IDBObjectStore) => void,
    limit = LIMIT_MS,
    keys: readonly string[] = [],
    late?: (keys: readonly string[]) => void,
  ): Promise<boolean> {
    const mine = Symbol();
    for (const key of keys) LocalDrafts.#touched.set(key, mine);
    const done = LocalDrafts.#last.then(async () => {
      try {
        LocalDrafts.#database ??= open();
        const database = await LocalDrafts.#database;
        await new Promise<void>((resolve, reject) => {
          const transaction = database.transaction(STORE, mode);
          transaction.oncomplete = () => resolve();
          transaction.onabort = () => reject(transaction.error);
          work(transaction.objectStore(STORE));
        });
        return true;
      } catch {
        LocalDrafts.#database = undefined;
        return false;
      }
    });
    LocalDrafts.#last = done;
    let given = false;
    const waited = new Promise<false>((resolve) =>
      setTimeout(() => {
        given = true;
        resolve(false);
      }, limit),
    );
    void done.then((stored) => {
      const last = keys.filter((key) => LocalDrafts.#touched.get(key) === mine);
      for (const key of last) LocalDrafts.#touched.delete(key);
      if (stored && given && last.length > 0) late?.(last);
    });
    return Promise.race([done, waited]);
  }
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const asked = indexedDB.open(NAME, 1);
    asked.onupgradeneeded = () => {
      asked.result.createObjectStore(STORE, { keyPath: "write_id" });
    };
    asked.onsuccess = () => resolve(asked.result);
    asked.onerror = () => reject(asked.error);
    asked.onblocked = () => reject(new Error("blocked"));
  });
}
