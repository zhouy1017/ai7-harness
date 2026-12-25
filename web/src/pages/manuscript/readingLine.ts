import type { Transaction } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";

/**
 * 正在读的那一行。窗口改了宽窄会重新折行，上面的段落换了内容会变高变矮，都把它放回原来的高度。
 * 有的浏览器自己会做一部分，做过了这里就不用再挪。
 */
export class ReadingLine {
  #at: { position: number; top: number } | undefined;
  #frame = 0;
  /** 上次自己挪到哪里。 */
  #kept = -1;
  readonly #sizes: ResizeObserver;
  readonly #onScroll = (): void => {
    cancelAnimationFrame(this.#frame);
    this.#frame = requestAnimationFrame(() => {
      // 自己挪的不算换了地方读，不然改几次宽窄，一次差一点，越差越远。
      if (Math.abs(scrollY - this.#kept) >= 1) this.note();
    });
  };

  constructor(
    private readonly view: EditorView,
    /** 上面盖着多高。 */
    private readonly covered: number,
  ) {
    this.#sizes = new ResizeObserver(() => this.keep());
    this.#sizes.observe(view.dom);
    addEventListener("scroll", this.#onScroll, { passive: true });
  }

  /** 记下现在最上面看得见的是哪一行。 */
  note(): void {
    const { dom } = this.view;
    const { left, top, bottom } = dom.getBoundingClientRect();
    const line = this.covered + 4;
    this.#at = undefined;
    this.#kept = -1;
    // 收起来了，或者还没滚到正文里：没有要留住的。
    if (dom.offsetHeight === 0 || top > line || bottom < line) return;
    const found = this.view.posAtCoords({ left: left + 2, top: line });
    if (!found) return;
    const position = found.pos;
    this.#at = { position, top: this.view.coordsAtPos(position).top };
  }

  /** 内容换了，那一行跟着挪到了哪里。 */
  follow({ mapping }: Transaction): void {
    if (this.#at) this.#at.position = mapping.map(this.#at.position);
  }

  /** 把它放回原来的高度。 */
  keep(): void {
    const { dom, state } = this.view;
    if (!this.#at || dom.offsetHeight === 0) return;
    const position = Math.min(this.#at.position, state.doc.content.size);
    const by = this.view.coordsAtPos(position).top - this.#at.top;
    if (Math.abs(by) < 1) return;
    scrollBy(0, by);
    this.#kept = scrollY;
  }

  destroy(): void {
    cancelAnimationFrame(this.#frame);
    this.#sizes.disconnect();
    removeEventListener("scroll", this.#onScroll);
  }
}
