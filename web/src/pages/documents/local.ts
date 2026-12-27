// 手改还没交上去的那一份，记在这台电脑上。
//
// 记两处。IndexedDB：事务做完就落到了浏览器进程外面，软件被强行结束也在，做完了才算记下。
// localStorage：当场写下，刚打完就刷新也在；它几秒才落一次盘，强行结束靠不住。
// 两处对不上的，认后记的那一份。清掉也记一笔，免得没落盘的旧字又冒出来。

const NAME = "ai7-document-drafts";
const STORE = "drafts";
const PREFIX = "ai7-document-draft ";
/** 记一次最多等多久。过了还没做完的，不算记下。 */
const LIMIT_MS = 2000;
/** 打开时最多等多久。上次没存的字多半就在里面，宁可慢一点。 */
const READ_LIMIT_MS = 30_000;
/** 没读成的，隔这么久再读，一共读几次。刚被强行结束过，头一次打开偶尔打不开。 */
const READ_AGAIN_MS = 500;
const READ_TIMES = 5;

interface Row {
  key: string;
  stamp: number;
  /** 空的是清掉了。 */
  text: string | null;
}

export class Local {
  #database: Promise<IDBDatabase> | undefined;
  #stamp = 0;

  /** 记下一份。做完了返回记下了没有。 */
  keep(key: string, value: object): Promise<boolean> {
    const stamp = this.#next();
    const text = JSON.stringify(value);
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify({ stamp, text }));
    } catch {
      // 靠另一处。
    }
    return this.#put({ key, stamp, text });
  }

  erase(key: string): void {
    const stamp = this.#next();
    try {
      localStorage.removeItem(PREFIX + key);
    } catch {
      // 清掉的那一笔记在另一处。
    }
    void this.#put({ key, stamp, text: null });
  }

  /** 记着的各份，读不懂的不动它。`whole` 是都读出来了；没有的，可能还有几份没看到。 */
  async load(): Promise<{
    found: [key: string, value: unknown][];
    whole: boolean;
  }> {
    const rows = new Map<string, Row>();
    const take = (row: Row): void => {
      if (row.stamp > (rows.get(row.key)?.stamp ?? -1)) rows.set(row.key, row);
    };
    const kept = await within(READ_LIMIT_MS, this.#all());
    kept?.forEach(take);
    for (let nth = 0; nth < localStorage.length; nth++) {
      const name = localStorage.key(nth)!;
      if (!name.startsWith(PREFIX)) continue;
      try {
        const row = JSON.parse(localStorage.getItem(name)!) as Row;
        take({ ...row, key: name.slice(PREFIX.length) });
      } catch {
        // 读不懂的不动它。
      }
    }
    const found: [string, unknown][] = [];
    for (const { key, stamp, text } of rows.values()) {
      this.#stamp = Math.max(this.#stamp, stamp);
      if (typeof text !== "string") continue;
      try {
        found.push([key, JSON.parse(text)]);
      } catch {
        // 读不懂的不动它。
      }
    }
    return { found, whole: !!kept };
  }

  #next(): number {
    this.#stamp = Math.max(Date.now(), this.#stamp + 1);
    return this.#stamp;
  }

  async #put(row: Row): Promise<boolean> {
    const done = this.#run("readwrite", (store) => store.put(row));
    return (await within(LIMIT_MS, done)) !== undefined;
  }

  async #all(): Promise<Row[] | undefined> {
    for (let nth = 1; ; nth++) {
      const asked = await this.#run("readonly", (store) => store.getAll());
      if (asked) return asked.result as Row[];
      if (nth === READ_TIMES) return undefined;
      await new Promise((resolve) => setTimeout(resolve, READ_AGAIN_MS));
    }
  }

  /** 一个事务。做完了返回那个请求，做不成是空的。先叫的先做。 */
  async #run(
    mode: IDBTransactionMode,
    work: (store: IDBObjectStore) => IDBRequest,
  ): Promise<IDBRequest | undefined> {
    try {
      this.#database ??= open();
      const database = await this.#database;
      return await new Promise<IDBRequest>((resolve, reject) => {
        // 不等刷到盘上（默认）：打字时一个字一笔，等的话排成长队，最后几个字反而没交出去。
        const transaction = database.transaction(STORE, mode);
        const asked = work(transaction.objectStore(STORE));
        transaction.oncomplete = () => resolve(asked);
        transaction.onabort = () => reject(transaction.error);
      });
    } catch {
      this.#database = undefined;
      return undefined;
    }
  }
}

function within<Value>(
  limit: number,
  work: Promise<Value>,
): Promise<Value | undefined> {
  const late = new Promise<undefined>((resolve) =>
    setTimeout(() => resolve(undefined), limit),
  );
  return Promise.race([work, late]);
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const asked = indexedDB.open(NAME, 1);
    asked.onupgradeneeded = () => {
      asked.result.createObjectStore(STORE, { keyPath: "key" });
    };
    asked.onsuccess = () => resolve(asked.result);
    asked.onerror = () => reject(asked.error);
    asked.onblocked = () => reject(new Error("blocked"));
  });
}
