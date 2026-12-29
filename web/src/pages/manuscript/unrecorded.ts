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
  #over = false;

  constructor(book: BookId) {
    this.#key = `ai7-unrecorded ${book}`;
  }

  /** 上次突然没了，留下过这一笔。看过就擦掉，只说一次。 */
  takeLast(): boolean {
    if (this.#on) return false;
    try {
      const left = localStorage.getItem(this.#key) !== null;
      if (left) localStorage.removeItem(this.#key);
      return left;
    } catch {
      return false;
    }
  }

  begin(): void {
    if (this.#on || this.#over) return;
    this.#on = true;
    try {
      localStorage.setItem(this.#key, "1");
    } catch {
      // 记不下，下次就少说一句。
    }
  }

  end(): void {
    if (!this.#on) return;
    this.#on = false;
    try {
      localStorage.removeItem(this.#key);
    } catch {
      // 擦不掉，下次多说一句“可能”。
    }
  }

  /** 窗口答应关了，或者这本书放掉了：是编辑定的，不算突然没的，以后也不再记。 */
  close(): void {
    this.end();
    this.#over = true;
  }
}
