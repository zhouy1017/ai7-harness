import type { ComponentChildren } from "preact";
import type { BookSummary } from "../../generated/BookSummary";
import type { DataVersion } from "../../generated/DataVersion";
import type { Paragraph } from "../../generated/Paragraph";
import type { ParagraphId } from "../../generated/ParagraphId";
import type { PartitionVersion } from "../../generated/PartitionVersion";
import { marksPlugins } from "../../features/marks";
import type { App } from "../../shell/app";
import {
  type Button,
  errorNotice,
  type Notice as Plain,
  type Steps,
} from "../../shell/nextStep";
import { Store } from "../../shell/store";
import type { Link } from "../../transport/client";
import { toFailure } from "../../transport/host";
import { Drafts, type SaveState } from "./drafts";
import { Editor, type EditorEvents, type Refusal } from "./editor";

const REFUSALS: Record<Refusal, string> = {
  structure: "这一版还不能分段、并段，也不能一次粘贴好几段。稿件没有变。",
  undo: "这一版还不能撤销。稿件没有变。",
  drop: "这一版还不能拖动文字，请用剪切和粘贴。稿件没有变。",
};

/** 同一段在两边的文字。`saved` 没有，就是服务里已经没有这一段了。 */
export interface Difference {
  paragraph: ParagraphId;
  saved: string | undefined;
  draft: string;
}

export interface Notice extends Plain {
  differences?: Difference[];
}

/** 右栏放哪一样。都不放时，稿件占满。 */
export type Side = "marks" | "versions";

interface Saved {
  paragraphs: Paragraph[];
  version: DataVersion;
}

interface Opened {
  editor: Editor;
  drafts: Drafts;
}

/**
 * 一部打开的稿件：草稿、编辑器都归它，不归页面。页面只把状态画出来，把 `element` 摆上去；
 * 页面怎么重画、收起来还是拆掉，编辑器都还是这一个。
 *
 * 标记栏和稿次与版本也通过它和稿件打交道，不直接碰编辑器页面。
 */
export class Session {
  readonly app: App;
  /** 这本书在书目上的样子。改了书名的地方要把新的放进来。 */
  readonly book: Store<BookSummary>;
  /** 保存得怎么样了，一句话。 */
  readonly status = new Store("正在打开…");
  readonly notice = new Store<Notice | undefined>(undefined);
  readonly side = new Store<Side | undefined>(undefined);
  /**
   * 暂时盖住稿件的东西，如正在看的旧版。编辑器收在下面，不拆；清空就回到原来读到的地方。
   */
  readonly cover = new Store<ComponentChildren>(undefined);
  /** 编辑器在这里面。 */
  readonly element = document.createElement("div");
  /** 页面现在看得见。由稿件页告诉它。 */
  shown = false;
  #open: Opened | undefined;
  #loading = false;
  /**
   * 该核对、还没有核对：正读着，或者有草稿。读完了、草稿存好了，再核对。
   * `#stale` 是说不清哪一版；`#told` 是通知说过的最新的一版，自己存出来的那一版不用再去读。
   */
  #stale = false;
  #told = 0 as DataVersion;

  constructor(app: App, book: BookSummary) {
    this.app = app;
    this.book = new Store(book);
    void this.#load(() => this.#openEditor());
  }

  /** 装好了才有。 */
  get editor(): Editor | undefined {
    return this.#open?.editor;
  }

  /** 手里的文字对应服务里的哪一版。凡是带文字位置的写操作都要它，叫以前先 `settle`。 */
  get version(): DataVersion | undefined {
    return this.#open?.drafts.version;
  }

  /** 还有没存好的字。 */
  get unsaved(): boolean {
    const open = this.#open;
    return !!open && (open.drafts.unsaved || open.editor.hasPending);
  }

  /** 光标回到稿件。 */
  focus(): void {
    this.#open?.editor.focus();
  }

  /** 把手头没交的都交出去，等存好，最多等这么久。存好了没有，看 `unsaved`。 */
  async settle(limit: number): Promise<void> {
    const open = this.#open;
    if (!open) return;
    await open.editor.settle();
    const until = Date.now() + limit;
    while (open.drafts.unsaved && Date.now() < until) {
      if (open.drafts.state.kind === "conflict") break;
      if (this.app.client.link.state === "stopped") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  destroy(): void {
    this.#open?.editor.destroy();
  }

  onLink(link: Link): void {
    switch (link.state) {
      case "connecting":
        break;
      case "ready":
        this.#hideNotice();
        if (this.#open) {
          this.#showSaveState(this.#open.drafts.state);
          // 没交上去的字，收起来了也要接着交。
          this.#open.drafts.resume();
        }
        this.missed();
        break;
      case "interrupted":
        this.#hideNotice();
        this.status.set("后台服务断开了，正在重新连接…");
        break;
      case "stopped":
        this.status.set("后台服务已停下");
        this.notice.set(
          this.#saveCopyInstead(errorNotice(link.error, this.#steps())),
        );
        break;
    }
  }

  /** 这本书的某个分区变了。 */
  changed({ area, version }: PartitionVersion): void {
    if (area !== "text") return;
    if (version > this.#told) this.#told = version;
    this.#checkAgain();
  }

  /** 可能漏了通知。收起来的不去读，回来时会核对。 */
  missed(): void {
    this.#stale = true;
    this.#checkAgain();
  }

  /** 向服务核对一次，还没装好的接着装。正读着就不用了：读的途中变了的，另外记着。 */
  async refresh(): Promise<void> {
    if (this.#loading) return;
    this.#stale = false;
    this.#told = 0 as DataVersion;
    const open = this.#open;
    return this.#load(
      open ? () => this.#check(open) : () => this.#openEditor(),
    );
  }

  /** 该核对而还没有核对的，现在能不能做。每次读完、每次存好都来问一次。 */
  #checkAgain(): void {
    if (!this.shown || this.#loading) return;
    if (!this.#stale && this.#told <= (this.version ?? 0)) return;
    // 有草稿就先不读：等存好了再来；依据过期的，提交时自然知道。
    if (this.unsaved) return;
    void this.refresh();
  }

  /** 没有草稿就换成新的。有草稿就不动，留到存好以后。 */
  async #check(open: Opened): Promise<void> {
    if (!this.unsaved) {
      const saved = await this.#readAll(open.drafts.version);
      if (!saved) return;
      if (!this.unsaved) return this.#replace(open, saved);
    }
    this.#stale = true;
  }

  /** 编辑要关窗口，可是还有字没存上。 */
  askBeforeClosing(): void {
    const drafts = this.#open!.drafts;
    this.#showNotice("还有文字没有保存，窗口先没有关。", [
      this.#saveCopyButton(),
      ["不保存，直接关", () => this.app.host.answerClose(true)],
      ["先不关", () => this.#afterStaying(drafts)],
    ]);
  }

  async #openEditor(): Promise<void> {
    if (this.#open) return;
    const { id, manuscript } = this.book.value;
    const { client } = this.app;
    const saved = (await this.#readAll())!;
    const drafts = new Drafts(
      manuscript,
      id,
      saved.version,
      (op, write) => client.write(op, write),
      (state) => {
        this.#showSaveState(state);
        this.#checkAgain();
      },
    );
    const events: EditorEvents = {
      onEdit: (changes) => drafts.add(changes),
      onPending: () => {
        this.#showSaveState(drafts.state);
        this.#checkAgain();
      },
      onRefused: (what) => {
        // 正显示着更要紧的事，就不盖掉它。
        const calm = ["saved", "saving"].includes(drafts.state.kind);
        if (calm && client.link.state === "ready") {
          this.#showNotice(REFUSALS[what], [
            ["知道了", () => this.#hideNotice()],
          ]);
        }
      },
    };
    const plugins = marksPlugins(this);
    const editor = new Editor(this.element, saved.paragraphs, events, plugins);
    this.#open = { editor, drafts };
    this.#showSaveState(drafts.state);
    if (this.shown) editor.focus();
  }

  /**
   * 换成服务里的。读的途中这边又存好了字的，读到的那份比手里的旧，不能拿它盖掉新写的字，
   * 也不能把依据的版本往回调；存好的那一版别处没有再动过，手里的就是最新的。
   */
  #replace({ editor, drafts }: Opened, saved: Saved): void {
    if (saved.version < drafts.version) return;
    editor.load(saved.paragraphs);
    drafts.restart(saved.version);
  }

  /** 读。一次只做一件；没读成就给个按钮再来。 */
  async #load(work: () => Promise<void>): Promise<void> {
    if (this.#loading) return;
    this.#loading = true;
    try {
      await work();
    } catch (caught) {
      // 断开时没读成的，重新连上以后会再读。
      if (this.app.client.link.state === "ready") {
        const { text } = errorNotice(toFailure(caught).error, {});
        this.#showNotice(text, [
          ["再试一次", () => (this.#hideNotice(), this.#load(work))],
        ]);
      }
    } finally {
      this.#loading = false;
      this.#checkAgain();
    }
  }

  /** 读一部稿件的全部段落。版本还是 `known` 就返回 `undefined`。 */
  async #readAll(known?: DataVersion): Promise<Saved | undefined> {
    const { manuscript } = this.book.value;
    for (;;) {
      const paragraphs: Paragraph[] = [];
      let version: DataVersion | undefined;
      let total = 0;
      do {
        const page = await this.app.client.read(
          {
            name: "manuscript.paragraphs",
            params: { manuscript, part: "body", skip: paragraphs.length },
          },
          paragraphs.length === 0 ? known : undefined,
        );
        if (!page) return undefined;
        // 读到一半稿件变了，前后两页对不上，从头再读。
        if (version !== undefined && page.version !== version) {
          version = undefined;
          break;
        }
        ({ version } = page);
        ({ total } = page.value);
        paragraphs.push(...page.value.paragraphs);
      } while (paragraphs.length < total);
      if (version !== undefined) return { paragraphs, version };
    }
  }

  #showSaveState(state: SaveState): void {
    if (this.app.client.link.state !== "ready") return;
    switch (state.kind) {
      case "saved":
        this.status.set(
          this.#open?.editor.hasPending ? "有改动，马上保存…" : "已保存",
        );
        break;
      case "saving":
        this.status.set("正在保存…");
        break;
      case "held": {
        this.status.set("还没存好");
        this.notice.set(
          this.#saveCopyInstead(errorNotice(state.error, this.#steps())),
        );
        break;
      }
      case "conflict":
        this.status.set("没有存进去，草稿还在");
        this.#showNotice(errorNotice(state.error, {}).text, [
          ["比较两边", () => this.#compare()],
          this.#saveCopyButton(),
          ["丢掉草稿，用已保存的", () => this.#discard()],
        ]);
        break;
    }
  }

  /** 没存上时，各种下一步在这里怎么做。 */
  #steps(): Steps {
    const again = (): void => {
      this.#hideNotice();
      this.#open?.drafts.resume();
    };
    return { retry: again, reconnect: again, check_result: again };
  }

  /** 有字没存好，就总给一个另存的办法。 */
  #saveCopyInstead({ text, buttons }: Plain): Notice {
    const copy = this.#open ? [this.#saveCopyButton()] : [];
    return { text, buttons: [...buttons, ...copy] };
  }

  async #compare(): Promise<void> {
    const { editor } = this.#open!;
    await this.#load(async () => {
      const saved = (await this.#readAll())!;
      const theirs = new Map(saved.paragraphs.map((one) => [one.id, one.text]));
      const differences = editor
        .paragraphs()
        .map(({ id, text }) => ({
          paragraph: id,
          saved: theirs.get(id),
          draft: text,
        }))
        .filter(({ saved, draft }) => saved !== draft);
      const notice = this.notice.value;
      if (notice) this.notice.set({ ...notice, differences });
    });
  }

  async #discard(): Promise<void> {
    const open = this.#open!;
    await this.#load(async () => {
      const saved = (await this.#readAll())!;
      this.#hideNotice();
      this.#replace(open, saved);
    });
  }

  #saveCopyButton(): Button {
    return ["把文字另存成文件", () => this.#saveCopy()];
  }

  async #saveCopy(): Promise<void> {
    const text = this.#open!.editor.paragraphs()
      .map((one) => `${one.text}\n`)
      .join("");
    try {
      const { title } = this.book.value.info;
      const saved = await this.app.host.saveCopy(`${title}.txt`, text);
      if (saved) this.status.set("已另存成文件");
    } catch (caught) {
      const { error } = toFailure(caught);
      this.#showNotice(errorNotice(error, {}).text, [this.#saveCopyButton()]);
    }
  }

  /** 回到关闭之前的提示。 */
  #afterStaying(drafts: Drafts): void {
    this.#hideNotice();
    const { link } = this.app.client;
    if (link.state === "ready") this.#showSaveState(drafts.state);
    else this.onLink(link);
  }

  #showNotice(text: string, buttons: Button[]): void {
    this.notice.set({ text, buttons });
  }

  #hideNotice(): void {
    this.notice.set(undefined);
  }
}
