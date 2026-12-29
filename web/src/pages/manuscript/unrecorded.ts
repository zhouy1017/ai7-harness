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

  /** 又改了稿件，或者窗口不关了：以前定的不算数了。原来定过没有。 */
  goOn(): boolean {
    const settled = this.#settled;
    this.#settled = false;
    return settled;
  }

  /** 又打了字，或者有字没记成。 */
  begin(): void {
    if (this.#on || this.#settled) return;
    this.#on = true;
    try {
      localStorage.setItem(this.#key, "1");
    } catch {
      // 记不下，下次就少说一句。
    }
  }

  /** 手里的字都记下来、交上去了。 */
  end(): void {
    if (!this.#on) return;
    this.#on = false;
    if (!this.#owed) this.#erase();
  }

  /**
   * 窗口答应关了，或者这本书放掉了：是编辑定的，不算突然没的。答应了也可能没关成，
   * 再打字要叫 `goOn`，接着记。
   */
  settle(): void {
    this.end();
    this.#settled = true;
  }

  #erase(): void {
    try {
      localStorage.removeItem(this.#key);
    } catch {
      // 擦不掉，下次多说一句“可能”。
    }
  }
}
