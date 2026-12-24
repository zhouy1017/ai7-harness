import { Drafts, type SaveState } from "../editor/drafts";
import { Editor, type Refusal } from "../editor/editor";
import type { DataVersion } from "../generated/DataVersion";
import type { ManuscriptSummary } from "../generated/ManuscriptSummary";
import type { Paragraph } from "../generated/Paragraph";
import type { ParagraphId } from "../generated/ParagraphId";
import type { ServiceError } from "../generated/ServiceError";
import { type Link, ServiceClient } from "../transport/client";
import { type Host, toFailure } from "../transport/host";
import { errorText } from "./errorText";
import { Store } from "./store";

/** 要关窗口时，最多等保存多久。要比壳的 `close_grace` 短，页面才来得及答复。 */
const CLOSE_WAIT_MS = 3000;

const REFUSALS: Record<Refusal, string> = {
  structure: "这一版还不能分段、并段，也不能一次粘贴好几段。稿件没有变。",
  undo: "这一版还不能撤销。稿件没有变。",
  drop: "这一版还不能拖动文字，请用剪切和粘贴。稿件没有变。",
};

export type Button = [label: string, act: () => unknown];

/** 同一段在两边的文字。`saved` 没有，就是服务里已经没有这一段了。 */
export interface Difference {
  paragraph: ParagraphId;
  saved: string | undefined;
  draft: string;
}

export interface Notice {
  text: string;
  buttons: Button[];
  differences?: Difference[];
}

/** 页面上要显示的全部内容。编辑器自己画的除外。 */
export interface View {
  title: string;
  status: string;
  notice?: Notice | undefined;
}

interface Saved {
  paragraphs: Paragraph[];
  version: DataVersion;
}

interface Opened {
  summary: ManuscriptSummary;
  editor: Editor;
  drafts: Drafts;
}

/**
 * 一部打开的稿件：连接、草稿、编辑器，都归它，不归页面。页面只把 `view` 画出来，把 `element` 摆上去；
 * 页面怎么重画、收起来还是拆掉，编辑器都还是这一个。
 */
export class Session {
  readonly view = new Store<View>({ title: "AI7", status: "正在打开…" });
  /** 编辑器在这里面。 */
  readonly element = document.createElement("div");
  readonly #host: Host;
  readonly #client: ServiceClient;
  #open: Opened | undefined;
  #loading = false;
  #closing = false;

  constructor(host: Host) {
    this.#host = host;
    this.#client = new ServiceClient(host, {
      onLink: (link) => this.#onLink(link),
      onChanged: ({ book, area, version }) => {
        const open = this.#open;
        if (!open || book !== open.summary.book || area !== "text") return;
        if (version > open.drafts.version) void this.refresh();
      },
      onMissed: () => void this.refresh(),
      onCloseAsked: () => void this.#close(),
    });
  }

  #onLink(link: Link): void {
    switch (link.state) {
      case "connecting":
        break;
      case "ready":
        this.#hideNotice();
        if (this.#open) {
          this.#showSaveState(this.#open.drafts.state);
          this.#open.drafts.resume();
          void this.refresh();
        } else {
          void this.#openFirst();
        }
        break;
      case "interrupted":
        this.#hideNotice();
        this.#show({ status: "后台服务断开了，正在重新连接…" });
        break;
      case "stopped":
        this.#show({ status: "后台服务已停下" });
        this.#showError(link.error, this.#saveCopyButtons());
        break;
    }
  }

  async #openFirst(): Promise<void> {
    await this.#load(async () => {
      const list = await this.#client.read({ name: "manuscript.list" });
      const summary = list?.value[0];
      if (!summary) {
        this.#show({ status: "还没有稿件" });
        return;
      }
      const saved = (await this.#readAll(summary))!;
      const drafts = new Drafts(
        summary.id,
        summary.book,
        saved.version,
        (op, id) => this.#client.write(op, id),
        (state) => this.#showSaveState(state),
      );
      const editor = new Editor(this.element, saved.paragraphs, {
        onEdit: (changes) => drafts.add(changes),
        onPending: () => this.#showSaveState(drafts.state),
        onRefused: (what) => {
          // 正显示着更要紧的事，就不盖掉它。
          const calm = ["saved", "saving"].includes(drafts.state.kind);
          if (calm && this.#client.link.state === "ready") {
            this.#showNotice(REFUSALS[what], [
              ["知道了", () => this.#hideNotice()],
            ]);
          }
        },
      });
      this.#show({ title: summary.title });
      this.#open = { summary, editor, drafts };
      this.#showSaveState(drafts.state);
      editor.focus();
    });
  }

  /** 服务里的内容可能变了。没有草稿就换成新的；有草稿就不动，提交时自然知道过期没有。 */
  async refresh(): Promise<void> {
    const open = this.#open;
    if (!open) return;
    const drafting = () => open.drafts.unsaved || open.editor.hasPending;
    await this.#load(async () => {
      if (drafting()) return;
      const saved = await this.#readAll(open.summary, open.drafts.version);
      if (saved && !drafting()) this.#replace(open, saved);
    });
  }

  #replace({ editor, drafts }: Opened, saved: Saved): void {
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
      if (this.#client.link.state === "ready") {
        this.#showError(toFailure(caught).error, [
          ["再试一次", () => (this.#hideNotice(), this.#load(work))],
        ]);
      }
    } finally {
      this.#loading = false;
    }
  }

  /** 读一部稿件的全部段落。版本还是 `known` 就返回 `undefined`。 */
  async #readAll(
    { id }: ManuscriptSummary,
    known?: DataVersion,
  ): Promise<Saved | undefined> {
    for (;;) {
      const paragraphs: Paragraph[] = [];
      let version: DataVersion | undefined;
      let total = 0;
      do {
        const page = await this.#client.read(
          {
            name: "manuscript.paragraphs",
            params: { manuscript: id, skip: paragraphs.length },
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
    if (this.#client.link.state !== "ready") return;
    switch (state.kind) {
      case "saved":
        this.#show({
          status: this.#open?.editor.hasPending
            ? "有改动，马上保存…"
            : "已保存",
        });
        break;
      case "saving":
        this.#show({ status: "正在保存…" });
        break;
      case "held": {
        this.#show({ status: "还没存好" });
        const label =
          state.error.next === "check_result" ? "查一下结果" : "再试一次";
        this.#showError(state.error, [
          [
            label,
            () => {
              this.#hideNotice();
              this.#open?.drafts.resume();
            },
          ],
          ...this.#saveCopyButtons(),
        ]);
        break;
      }
      case "conflict":
        this.#show({ status: "没有存进去，草稿还在" });
        this.#showError(state.error, this.#conflictButtons());
        break;
    }
  }

  #conflictButtons(): Button[] {
    return [
      ["比较两边", () => this.#compare()],
      ...this.#saveCopyButtons(),
      ["丢掉草稿，用已保存的", () => this.#discard()],
    ];
  }

  async #compare(): Promise<void> {
    const open = this.#open!;
    await this.#load(async () => {
      const saved = (await this.#readAll(open.summary))!;
      const theirs = new Map(saved.paragraphs.map((one) => [one.id, one.text]));
      const differences = open.editor
        .paragraphs()
        .map(({ id, text }) => ({
          paragraph: id,
          saved: theirs.get(id),
          draft: text,
        }))
        .filter(({ saved, draft }) => saved !== draft);
      const { notice } = this.view.value;
      if (notice) this.#show({ notice: { ...notice, differences } });
    });
  }

  async #discard(): Promise<void> {
    const open = this.#open!;
    await this.#load(async () => {
      const saved = (await this.#readAll(open.summary))!;
      this.#hideNotice();
      this.#replace(open, saved);
    });
  }

  /** 稿件打开了才有东西可存。 */
  #saveCopyButtons(): Button[] {
    const open = this.#open;
    if (!open) return [];
    return [["把文字另存成文件", () => this.#saveCopy(open)]];
  }

  async #saveCopy({ summary, editor }: Opened): Promise<void> {
    const text = editor
      .paragraphs()
      .map((one) => `${one.text}\n`)
      .join("");
    try {
      const saved = await this.#host.saveCopy(`${summary.title}.txt`, text);
      if (saved) this.#show({ status: "已另存成文件" });
    } catch (caught) {
      this.#showError(toFailure(caught).error, this.#saveCopyButtons());
    }
  }

  /** 编辑点了关闭：先把没交的交出去，存好了再关；存不了就留着窗口，让编辑定。 */
  async #close(): Promise<void> {
    if (this.#closing) return;
    this.#closing = true;
    try {
      const open = this.#open;
      await open?.editor.settle();
      const until = Date.now() + CLOSE_WAIT_MS;
      while (open?.drafts.unsaved && Date.now() < until) {
        if (open.drafts.state.kind === "conflict") break;
        if (this.#client.link.state === "stopped") break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      if (!open?.drafts.unsaved) {
        await this.#host.answerClose(true);
        return;
      }
      await this.#host.answerClose(false);
      this.#showNotice("还有文字没有保存，窗口先没有关。", [
        ...this.#saveCopyButtons(),
        ["不保存，直接关", () => this.#host.answerClose(true)],
        ["先不关", () => this.#afterStaying(open)],
      ]);
    } finally {
      this.#closing = false;
    }
  }

  /** 回到关闭之前的提示。 */
  #afterStaying({ drafts }: Opened): void {
    this.#hideNotice();
    const { link } = this.#client;
    if (link.state === "ready") this.#showSaveState(drafts.state);
    else this.#onLink(link);
  }

  #showError(error: ServiceError, buttons: Button[]): void {
    const { what, impact, action } = errorText(error);
    this.#showNotice(what + impact + action, buttons);
  }

  #showNotice(text: string, buttons: Button[]): void {
    this.#show({ notice: { text, buttons } });
  }

  #hideNotice(): void {
    this.#show({ notice: undefined });
  }

  #show(change: Partial<View>): void {
    this.view.set({ ...this.view.value, ...change });
  }
}
