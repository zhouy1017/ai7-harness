import type { BookId } from "../../generated/BookId";
import { LOCAL_DRAFT_FORMAT } from "../../generated/constants";
import type { LocalDraft } from "../../generated/LocalDraft";
import type { WriteId } from "../../generated/WriteId";

const NAME = "ai7-drafts";
const STORE = "drafts";
/** 本机存不动时最多等多久。存草稿是防万一，不能反过来拦着交给服务。 */
const LIMIT_MS = 1000;

/**
 * 还没有收到回执的字，在这台电脑上另存一份，窗口没了也找得回。收到回执才删。
 * 先叫的先做，一次里的几样要么都做、要么都不做。存不了就算了，返回 `false`。
 */
export class LocalDrafts {
  #database: Promise<IDBDatabase> | undefined;
  #last: Promise<unknown> = Promise.resolve();

  /** 这本书留下的，按先后。别的格式的不认识，留着不动。 */
  async of(book: BookId): Promise<LocalDraft[]> {
    let found: LocalDraft[] = [];
    await this.#do("readonly", (store) => {
      const asked = store.getAll();
      asked.onsuccess = () => (found = asked.result as LocalDraft[]);
    });
    return found
      .filter((one) => one.book === book && one.format === LOCAL_DRAFT_FORMAT)
      .sort((one, other) => one.at - other.at);
  }

  change(
    put: readonly LocalDraft[],
    remove: readonly WriteId[] = [],
  ): Promise<boolean> {
    if (put.length + remove.length === 0) return Promise.resolve(true);
    return this.#do("readwrite", (store) => {
      for (const id of remove) store.delete(id);
      for (const one of put) store.put(one);
    });
  }

  #do(
    mode: IDBTransactionMode,
    work: (store: IDBObjectStore) => void,
  ): Promise<boolean> {
    const done = this.#last.then(async () => {
      try {
        this.#database ??= open();
        const database = await this.#database;
        await new Promise<void>((resolve, reject) => {
          const transaction = database.transaction(STORE, mode);
          transaction.oncomplete = () => resolve();
          transaction.onabort = () => reject(transaction.error);
          work(transaction.objectStore(STORE));
        });
        return true;
      } catch {
        this.#database = undefined;
        return false;
      }
    });
    this.#last = done;
    const late = new Promise<false>((resolve) =>
      setTimeout(() => resolve(false), LIMIT_MS),
    );
    return Promise.race([done, late]);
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
