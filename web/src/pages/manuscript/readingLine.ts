import { TextSelection, type Transaction } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";

/**
 * 正在读的那一行。窗口改了宽窄会重新折行，上面的段落换了内容会变高变矮，提示和查找栏会把稿件往下推，
 * 都把它放回原来的高度，在画出来以前就放好。有的浏览器自己也会做一部分，`editor.css` 里关掉了：
 * 只由这里做，几种浏览器才一样。
 */
export class ReadingLine {
  #at: { position: number; top: number } | undefined;
  #frame = 0;
  /** 上次自己挪到哪里。 */
  #kept = -1;
  /** 上次记的时候有多宽。 */
  #width = 0;
  readonly #sizes: ResizeObserver;
  readonly #onScroll = (): void => {
    cancelAnimationFrame(this.#frame);
    this.#frame = requestAnimationFrame(() => {
      // 滚动和改宽窄赶在同一帧：已经照新的宽窄折了行，先放回原处，不能把现在这一行当成在读的。
      if (this.view.dom.offsetWidth !== this.#width) this.keep();
      // 自己挪的不算换了地方读，不然改几次宽窄，一次差一点，越差越远。
      else if (Math.abs(scrollY - this.#kept) >= 1) this.note();
    });
  };

  constructor(
    private readonly view: EditorView,
    /** 上面盖着多高。 */
    private readonly covered: number,
    /** 换了地方读。 */
    private readonly onMoved: () => void,
  ) {
    this.#sizes = new ResizeObserver(() => this.keep());
    this.#sizes.observe(view.dom);
    // 稿件自己没有变高，上面却多了、少了东西。
    this.#sizes.observe(document.body);
    addEventListener("scroll", this.#onScroll, { passive: true });
  }

  /** 正在读的那一行在哪里、多高。读的是最前面，或者还说不准，就没有。 */
  get place(): Readonly<{ position: number; top: number }> | undefined {
    return this.#at;
  }

  /** 从这里接着读：这一行放到这么高。稿件正收着的，等摆出来那一刻再放。 */
  resume(position: number, top: number): void {
    this.#at = { position, top };
    this.keep();
  }

  /** 记下现在最上面看得见的是哪一行。 */
  note(): void {
    const { dom } = this.view;
    const { left, top, bottom } = dom.getBoundingClientRect();
    const line = this.covered + 4;
    this.#at = undefined;
    this.#kept = -1;
    this.#width = dom.offsetWidth;
    // 收起来了，或者还没滚到正文里：没有要留住的。
    if (dom.offsetHeight > 0 && top <= line && bottom >= line) {
      const found = this.view.posAtCoords({ left: left + 2, top: line });
      if (found) {
        // 正好在两段中间的，算后面那一段的开头。
        const place = this.view.state.doc.resolve(found.pos);
        const position = TextSelection.near(place).from;
        this.#at = { position, top: this.view.coordsAtPos(position).top };
      }
    }
    this.onMoved();
  }

  /** 内容换了，那一行跟着挪到了哪里。 */
  follow({ mapping }: Transaction): void {
    if (this.#at) this.#at.position = mapping.map(this.#at.position);
  }

  /** 把它放回原来的高度。 */
  keep(): void {
    const { dom, state } = this.view;
    if (dom.offsetHeight === 0) return;
    this.#width = dom.offsetWidth;
    if (!this.#at) return;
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
