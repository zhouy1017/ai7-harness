import type { BookId } from "../../generated/BookId";

/**
 * 页面手里有没有还没记在本机的字。打头一个字时同步记一笔，记下来、交上去就擦掉；重新载入时这一笔
 * 还在，上次就是突然没的。只记是哪本书，不记写了什么。
 *
 * 放在 `localStorage`：只有它在打字的当口就能写完，页面进程没了也还在。
 */
export class Unrecorded {
  readonly #key: string;
  #on = false;
  /** 上次留下的那一笔还没有说给编辑听。这时自己记好了字，也不能把它擦掉。 */
  #owed = false;
  /** 编辑已经定了怎么办，手里剩下的不算突然没的。 */
  #settled = false;

  constructor(book: BookId) {
    this.#key = `ai7-unrecorded ${book}`;
    try {
      this.#owed = localStorage.getItem(this.#key) !== null;
    } catch {
      // 读不出，这次就不说。
    }
  }

  /** 上次突然没了，还没有告诉编辑。 */
  get owed(): boolean {
    return this.#owed;
  }

  /** 编辑看到了，只说这一次。 */
  told(): void {
    this.#owed = false;
    if (!this.#on) this.#erase();
  }

  /** 又打了字，或者窗口不关了：以前定的不算数了。 */
  goOn(): void {
    this.#settled = false;
  }

  /** 手里的字是不是都记下来、交上去了。 */
  follow(recorded: boolean): void {
    if (this.#on === !recorded || (!recorded && this.#settled)) return;
    this.#on = !recorded;
    if (this.#on) this.#mark();
    else if (!this.#owed) this.#erase();
  }

  /**
   * 窗口答应关了，或者这本书放掉了：是编辑定的，不算突然没的。答应了也可能没关成，
   * 再打字要叫 `goOn`，接着记。
   */
  settle(): void {
    this.follow(true);
    this.#settled = true;
  }

  #mark(): void {
    try {
      localStorage.setItem(this.#key, "1");
    } catch {
      // 记不下，下次就少说一句。
    }
  }

  #erase(): void {
    try {
      localStorage.removeItem(this.#key);
    } catch {
      // 擦不掉，下次多说一句“可能”。
    }
  }
}
