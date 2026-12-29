import type { ComponentChildren } from "preact";
import type { BookSummary } from "../../generated/BookSummary";
import type { DataVersion } from "../../generated/DataVersion";
import type { EditChange } from "../../generated/EditChange";
import type { LocalDraft } from "../../generated/LocalDraft";
import type { ParagraphId } from "../../generated/ParagraphId";
import type { Part } from "../../generated/Part";
import type { PartitionVersion } from "../../generated/PartitionVersion";
import type { Position } from "../../generated/Position";
import type { WriteId } from "../../generated/WriteId";
import type { WriteOp } from "../../generated/WriteOp";
import type { WriteReceipt } from "../../generated/WriteReceipt";
import { marksPlugins } from "../../features/marks";
import {
  type HalfWritten,
  modelOf,
  type State,
} from "../../features/marks/model";
import type { App } from "../../shell/app";
import { bodyFontReady } from "../../shell/fonts";
import { recall, remember } from "../../shell/memory";
import {
  type Button,
  errorNotice,
  type Notice as Plain,
  type Steps,
} from "../../shell/nextStep";
import { Store } from "../../shell/store";
import type { Link } from "../../transport/client";
import { toFailure } from "../../transport/host";
import { randomId } from "../../transport/id";
import { versionsOf } from "../versions/state";
import { applyAll, beginning, changed, idsOf, type Shown } from "./document";
import { Drafts, type SaveState, type Swap, UNKNOWN } from "./drafts";
import { Editor, type EditorEvents, type Refusal } from "./editor";
import { type Kept, LocalDrafts, worst } from "./localDrafts";
import { type Conflict, mergeAll, type Unsaved } from "./merging";
import { type PageRead, readWhole, type Saved } from "./reading";
import { headsOfNotes, leftNotes } from "./structure";
import { Unrecorded } from "./unrecorded";

const REFUSALS: Record<Refusal, string> = {
  table: "表格在这里只能看，不能改，选中的文字里也不能带着表格。稿件没有变。",
  notes: "脚注、尾注和正文不能并在一起，两条注也不能并成一条。稿件没有变。",
  structure: "这样改现在还做不了。稿件没有变。",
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
  /** 按下去会改稿件的那几个按钮。看着旧版时点不动：改的是看不见的稿件。 */
  changing?: readonly string[];
}

/** 右栏放哪一样。都不放时，稿件占满。 */
export type Side = "marks" | "versions" | "outline";
const SIDES: readonly Side[] = ["marks", "versions", "outline"];

/** 两边都改过、等编辑来定的，一次问一处。 */
interface Asking {
  conflicts: Conflict[];
  /** 本机还留着的那几份，定完才删。 */
  drafts: readonly LocalDraft[];
  total: number;
  /** 那几份在本机记得怎么样。没记好的，窗口一关就没了。 */
  kept: Kept;
  storing: Promise<void>;
}

/** 打开时找没存的字，多久没找到就说一声正在找。 */
const SLOW_MS = 800;
/** 换过服务进程以后没核对成的，隔这么久自己再试，一次比一次隔得久。 */
const RECHECK_MS = 1000;
const RECHECK_AT_MOST_MS = 30_000;
/** 读到哪里、右栏和筛选，停下来多久才记。关窗口、放掉这一页时马上记。 */
const REMEMBER_MS = 1000;
/**
 * 字记好了，等这么久没有又打的，才改口说记着：打一下记一次，话不能跟着一闪一闪。
 * 一直不停手的，最多拖到 `TELL_AT_MOST_MS`。
 */
const SETTLED_MS = 300;
const TELL_AT_MOST_MS = 1000;
/** 关窗口以前，等本机记完最多等多久。比 `localDrafts.ts` 里写一次的时限长。 */
const RECORD_MS = 1500;

interface Opened {
  editor: Editor;
  drafts: Drafts;
}

/** 编辑点了、要服务来做的一步，还没有做成。本机不记，窗口一关就不做了。 */
export interface Step {
  /** 跟编辑怎么叫它。 */
  readonly name: string | undefined;
  /** 改不改稿件的字。 */
  readonly rewrites: boolean;
  /** 做的是哪一件事。没做成、又点一次的，还是这一件；说不出的空着。 */
  readonly of?: string;
}

/** 一本书还没落定的，见 `Session.unsettled`。 */
export interface Unsettled {
  /** 有没有没交上去的改动，记在本机的也算。 */
  readonly unsent: boolean;
  /** 正文、等编辑选留哪一份的、写到一半的批注，本机各记得怎么样。 */
  readonly text: Kept;
  readonly choices: Kept;
  readonly cards: Kept;
  readonly steps: readonly Step[];
}

/** 一本书没保存的，说给编辑听。 */
interface Left {
  readonly count: number;
  readonly begins: readonly string[];
  readonly kept: Kept;
  readonly steps: readonly Step[];
}

/** 问编辑要不要丢的时候，这一页手里是什么样子，见 `Session.held`。 */
export interface Held {
  readonly text: string;
  readonly cards: string;
  readonly steps: ReadonlySet<Step>;
}

/** 这几步还没有做：说得出名字的说名字。 */
export function undone(steps: readonly Step[]): string {
  const names = new Set(steps.flatMap(({ name }) => name ?? []));
  const which = [...names].map((name) => `“${name}”`).join("、");
  const count = steps.length > 1 ? `${steps.length} 步` : "一步";
  const some = steps.length > 1 ? " " : "";
  return `刚才点的${which && `${which}那${some}`}${count}还没有做完`;
}

/** 这本书有几条批注写到一半，写了些什么。没有就是空的。 */
export function tellOfCards({ halfWritten, book }: Session): string {
  const { written: all } = halfWritten;
  if (all.length === 0) return "";
  const begins = all.slice(0, 3).map((one) => `“${one}”`);
  const more = all.length > begins.length ? "等" : "";
  const { title } = book.value.info;
  return `《${title}》的批注里有 ${all.length} 处写到一半：${begins.join("、")}${more}。`;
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
  /** 光标所在那一段的标题层级，0 是正文。不能改的没有。 */
  readonly level = new Store<number | undefined>(undefined);
  /** 查找栏开着没有。 */
  readonly finding = new Store(false);
  /** 编辑器在这里面。 */
  readonly element = document.createElement("div");
  /** 页面现在看得见。由稿件页告诉它。 */
  shown = false;
  #open: Opened | undefined;
  #asking: Asking | undefined;
  /** 本机留着的草稿没有读出来，编辑还没有说不管它。 */
  #unread = false;
  /** 号码跟着正文删掉了、注文还留着的那几条注，等编辑说留不留。 */
  #leftNotes: readonly ParagraphId[] = [];
  /** 问注文留不留的那条提示。 */
  #notesNotice: Notice | undefined;
  /** 下一次编辑存进本机时，要一起换掉的。 */
  #swap: Swap | undefined;
  readonly #local = new LocalDrafts();
  #loading = false;
  /** 放掉了，不再装，也不再读。 */
  #gone = false;
  /** 看的样子变了，过一会儿记下来。 */
  #changed: ReturnType<typeof setTimeout> | undefined;
  /**
   * 该核对、还没有核对：正读着，或者有草稿。读完了、草稿存好了，再核对。
   * `#stale` 是说不清哪一版；`#told` 是通知说过的最新的一版，自己存出来的那一版不用再去读。
   */
  #stale = false;
  #told = UNKNOWN;
  /** 换过服务进程，还没有整份核对。核对以前一份草稿也不交。 */
  #restarted = false;
  /** 接上的时候正读着别的，读完马上核对。 */
  #renewNext = false;
  /** 断开、接上过几回。读完、等完发现变过了，读到的就不算数。 */
  #links = 0;
  /** 上面那次核对没做成。核对成以前这句话一直在，别的话盖不掉。 */
  #unchecked: Notice | undefined;
  #recheck: ReturnType<typeof setTimeout> | undefined;
  #rechecked = 0;
  /** 编辑点了的一步因为稿件换过没有做，还没有告诉他。 */
  #abandoned = false;
  /** 编辑说了没存的都不要、窗口正要关。手里的字不动，也不往本机添。 */
  #leaving = false;
  /** 手里还有没记下来的字，另记着的那一笔。 */
  readonly #unrecorded: Unrecorded;
  /** 上次突然没了，还没有告诉编辑，或者他还没有收起来。 */
  #crashed = false;
  /** 说这件事的那条提示。真摆到眼前了才算说过。 */
  #crashNotice: Notice | undefined;
  readonly #unwatch: (() => void)[] = [];
  /** 正文和批注，上回各是怎么告诉窗口的。分开比：一样没写成时，另一样变了也要改口。 */
  #toldKept: { text: Kept; cards: Kept } = { text: "stored", cards: "stored" };
  /** 等着改口的，和最晚拖到什么时候。 */
  #settled: ReturnType<typeof setTimeout> | undefined;
  #tellBy: number | undefined;
  /** 正把几份换成合好的。合不了的那几处一会儿才接过去，这时看着像都存好了，不能当真。 */
  #merging = false;
  /** 上回另存成文件的字。改过稿件就没有了。 */
  #copy: string | undefined;
  /** 点了还没有做成的几步，按先后。 */
  readonly #undone = new Set<Step>();
  /** 其中已经知道做不成的，不用再等。见 `end`。 */
  readonly #refused = new Set<Step>();

  constructor(app: App, book: BookSummary) {
    this.app = app;
    this.#unrecorded = new Unrecorded(book.id);
    this.book = new Store(book);
    for (const one of [this.notice, app.notice, app.outage, app.route]) {
      this.#unwatch.push(one.subscribe(() => this.#seeCrashed()));
    }
    this.#recall();
    void this.#load(() => this.#openEditor());
  }

  /** 右栏和标记栏的筛选，照上次的来，以后变了就记下。 */
  #recall(): void {
    const { side, marks } = recall(this.book.value.id);
    this.side.set(SIDES.find((one) => one === side));
    this.side.subscribe(() => this.#rememberLater());
    const model = modelOf(this);
    if (marks) model.set(marks as Pick<State, "scope" | "filter">);
    let last = model.state.value;
    model.state.subscribe((now) => {
      const { scope, filter } = now;
      if (scope !== last.scope || filter !== last.filter) {
        this.#rememberLater();
      }
      last = now;
    });
  }

  #rememberLater(): void {
    clearTimeout(this.#changed);
    this.#changed = setTimeout(() => this.remember(), REMEMBER_MS);
  }

  /** 现在看成什么样子，记下来，下次打开还是这样。稿件还没装好，就不知道读到哪里，不动它。 */
  remember(): void {
    clearTimeout(this.#changed);
    this.#changed = undefined;
    const { scope, filter } = modelOf(this).state.value;
    const look = { side: this.side.value, marks: { scope, filter } };
    const place = this.#open && { place: this.#open.editor.reading };
    remember(this.book.value.id, { ...look, ...place });
  }

  /** 装好了才有。 */
  get editor(): Editor | undefined {
    return this.#open?.editor;
  }

  /** 手里的文字对应服务里的哪一版。凡是带文字位置的写操作都要它，叫以前先 `settle`。 */
  get version(): DataVersion | undefined {
    return this.#open?.drafts.version;
  }

  /** 这一段在 `version` 那一版里的字：还没交的、手头正打的都不算。不在了就没有。 */
  textAtVersion(paragraph: ParagraphId): string | undefined {
    const { editor, drafts } = this.#open!;
    for (const { before } of drafts.waiting) {
      const was = before.find(({ id }) => id === paragraph);
      if (was) return was.text;
    }
    return editor.sentTextOf(paragraph);
  }

  /**
   * 现在还有什么没落定。关不关得了窗口、放不放得掉这一页、要不要记着那一笔、书顶怎么说，都从这里
   * 推，不另外各看各的。
   */
  get unsettled(): Unsettled {
    const open = this.#open;
    return {
      unsent: !!open && (open.drafts.unsaved || open.editor.hasPending),
      text: worst([
        open?.drafts.kept ?? "stored",
        // 刚打的、还没有开始记的，也是正在记。
        open?.editor.unhanded ? "storing" : "stored",
      ]),
      choices: this.#asking?.kept ?? "stored",
      cards: modelOf(this).kept,
      steps: [...this.#undone],
    };
  }

  /** 还有没存好的字。正等编辑来定的，本机没有存下也算：窗口一关就没了。 */
  get unsaved(): boolean {
    const { unsent, choices } = this.unsettled;
    return unsent || choices !== "stored";
  }

  /** 稿件还有没存好的字，或者没做成的一步。写到一半的批注不算，另看 `halfWritten`。 */
  get unfinished(): boolean {
    return this.unsaved || this.#undone.size > 0;
  }

  /** 现在放掉这一页就会丢东西：上面那些，和写到一半、本机还没有记下的批注。 */
  get holds(): boolean {
    return this.unfinished || this.unsettled.cards !== "stored";
  }

  /** 手里现在的样子。编辑说了不要，只算说到问他的那一刻；以后变了没有，拿 `heldMore` 比。 */
  get held(): Held {
    return {
      text: this.#open ? this.#copyText() : "",
      cards: JSON.stringify(this.halfWritten.words),
      steps: new Set(this.#undone),
    };
  }

  /** 那时以后又改了字、又写了批注、又点了别的。 */
  heldMore(then: Held): boolean {
    const { text, cards, steps } = this.held;
    return (
      text !== then.text ||
      cards !== then.cards ||
      [...steps].some((one) => !then.steps.has(one))
    );
  }

  /** 眼前的字都在另存的那份文件里，之后没有再改过。 */
  get copied(): boolean {
    return this.#copy !== undefined && this.#copy === this.#copyText();
  }

  /** 还有几处等编辑选留哪一份。 */
  get choices(): number {
    return this.#asking?.conflicts.length ?? 0;
  }

  /** 手里没交上去的字，正文、待选的和批注都算，本机记得怎么样。 */
  get kept(): Kept {
    const { text, choices, cards } = this.unsettled;
    return worst([text, choices, cards]);
  }

  /** 页面这时没了，编辑的东西找不找得回：改稿件的一步本机不记，没做成就没了。 */
  get #safe(): Kept {
    const lost = this.unsettled.steps.some(({ rewrites }) => rewrites);
    return lost ? "lost" : this.kept;
  }

  /**
   * 编辑点了要服务做的一步，从点下去起就算，不等它排上队。`name` 是跟编辑怎么叫它；`rewrites` 是
   * 改不改稿件的字：不改的，像记下批注、存版本，写的字本机另记着。`of` 见 `Step`。有了结果都要 `end`。
   */
  begin(
    name?: string,
    { rewrites = false, of }: { rewrites?: boolean; of?: string } = {},
  ): Step {
    const step = { name, rewrites, ...(of && { of }) };
    this.#undone.add(step);
    if (rewrites) this.typed();
    else {
      this.app.edited();
      this.goOn();
    }
    // 正问着关不关窗口的，马上说到它。
    this.#tellNow();
    this.#tellCopyAway();
    return step;
  }

  /**
   * 这一步有了结果。`refused` 是没有做成：平常自有一句话说明，正在关窗口时那句话给盖着，编辑看不到，
   * 就还算没做成的，等问过他再 `forgetRefused`。同一件事早先没做成的那几回，都由这一回的结果来算。
   */
  end(step: Step, { refused = false } = {}): void {
    for (const one of this.#refused) {
      if (one === step || !step.of || one.of !== step.of) continue;
      this.#refused.delete(one);
      this.#undone.delete(one);
    }
    if (refused && this.app.deciding) this.#refused.add(step);
    else if (!this.#undone.delete(step)) return;
    this.tellKept();
    this.#tellCopyAway();
  }

  /** 没有做成的那几步，编辑已经知道了。 */
  forgetRefused(): void {
    if (this.#refused.size === 0) return;
    for (const step of this.#refused) this.#undone.delete(step);
    this.#refused.clear();
    this.tellKept();
    this.#tellCopyAway();
  }

  /**
   * 编辑又改了这本书。改稿的每一条路都从这里过：打的、组着的、粘的、分段删段、换级别，撤销、采纳
   * 这一类要服务做的，写批注的也算。每改一下都叫，叫以前先让 `kept` 知道。
   */
  typed(): void {
    this.app.edited();
    this.#unrecorded.goOn();
    // 编辑选了用草稿的，盘上本来就有，换成新的是一次做完的，不算没记下。
    const onDisk =
      !!this.#swap && (this.#asking?.kept ?? "stored") === "stored";
    if (!onDisk) this.#unrecorded.begin();
    this.tellKept();
  }

  /** 窗口不关了。答应过关的话，那时没记下来的又都要算数。 */
  goOn(): void {
    if (this.#unrecorded.goOn() && this.#safe !== "stored") {
      this.#unrecorded.begin();
    }
    this.tellKept();
  }

  /**
   * 本机记得怎么样有了变化，写到一半的批注也来说。没记好的马上改口，记好了的稍等一等再说。
   */
  tellKept(): void {
    if (this.#gone || this.#merging) return;
    const old = this.#toldKept;
    const { text, choices, cards } = this.unsettled;
    const now = { text: worst([text, choices]), cards };
    // 正在写的不动那一笔：可能是新打的，也可能是盘上本来就有、再写一遍的。
    const safe = this.#safe;
    if (safe === "lost") this.#unrecorded.begin();
    else if (safe === "stored") this.#unrecorded.end();
    this.#toldKept = now;
    clearTimeout(this.#settled);
    const worse = (which: "text" | "cards") =>
      now[which] !== "stored" && now[which] !== old[which];
    if (worse("text") || worse("cards")) return this.#tellNow();
    this.#tellBy ??= performance.now() + TELL_AT_MOST_MS;
    const wait = Math.min(SETTLED_MS, this.#tellBy - performance.now());
    this.#settled = setTimeout(() => this.#tellNow(), wait);
  }

  #tellNow(): void {
    this.#tellBy = undefined;
    this.app.tellLeft();
  }

  /** 窗口答应关了：没记下来的也是编辑定的，下次不说是意外。 */
  closing(): void {
    this.#unrecorded.settle();
  }

  /**
   * 编辑手里还有没做完的事：正等他定的，写到一半的批注，正要确认的恢复。这时不能放掉这一页。
   * 正在装的也不放：本机的草稿可能正在补交。
   */
  get engaged(): boolean {
    const marks = modelOf(this);
    const { review, busy } = marks.state.value;
    const versions = versionsOf(this);
    return (
      this.#loading ||
      !!this.#asking ||
      this.#unread ||
      this.#leftNotes.length > 0 ||
      marks.drafts.size > 0 ||
      !!marks.adding.value ||
      !!review ||
      busy ||
      !!versions.asking.value ||
      versions.busy.value
    );
  }

  /** 这一页大约占多少内存，单位 MB。照长稿实测估的，见 `docs/0.9/trials/r2-long-manuscript.md`。 */
  get weight(): number {
    if (!this.#open) return 0;
    const { characters, paragraphs } = this.#open.editor.size;
    return (characters / 100_000) * 3.7 + (paragraphs / 1000) * 3.4;
  }

  /** 写到一半的批注，新加的和卡片里的都算。 */
  get halfWritten(): HalfWritten {
    return modelOf(this).halfWritten;
  }

  /** 见 `leave`：写到一半的批注。 */
  leaveHalfWritten(): Promise<boolean> {
    return modelOf(this).leave();
  }

  /** 回到写到一半的那一条。稿件页要先摆出来。 */
  resumeWriting(): void {
    this.side.set("marks");
    // 右栏一开，正文变窄，会先滚回原来读的那一行。等那一帧过去再滚到卡片那里。
    requestAnimationFrame(() =>
      requestAnimationFrame(() => modelOf(this).resumeWriting()),
    );
  }

  /** 还有没交上去的字。 */
  get #unsent(): boolean {
    return this.unsettled.unsent;
  }

  /** 光标回到稿件。 */
  focus(): void {
    this.#open?.editor.focus();
  }

  /**
   * 把手头没交的都交出去，等存好，最多等这么久。存好了没有，看 `unsaved`。`steps` 是点了的几步也
   * 等它们做完，关窗口用：那几步自己也要先等字存好，不能互相等。
   */
  async settle(limit: number, { steps = false } = {}): Promise<void> {
    await modelOf(this).settle();
    const open = this.#open;
    if (!open) return;
    await open.editor.settle();
    const until = Date.now() + limit;
    const waiting = () =>
      open.drafts.unsaved || (steps && this.#undone.size > this.#refused.size);
    while (waiting() && Date.now() < until) {
      if (open.drafts.state.kind === "conflict") break;
      if (this.app.client.link.state === "stopped") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await this.#asking?.storing;
  }

  /** 刚打的先记在本机，等有了结果，最多等 `RECORD_MS`。记下了没有，看 `kept`。 */
  async record(): Promise<void> {
    await this.#open?.editor.settle();
    const until = Date.now() + RECORD_MS;
    while (this.kept === "storing" && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  /**
   * 放掉。没存的字要先存好，见 `App.release`。没记下来的批注也跟着没了的，编辑没有说过不要：
   * 那一笔留着，下次打开说一声。
   */
  destroy(): void {
    this.#gone = true;
    clearTimeout(this.#recheck);
    clearTimeout(this.#settled);
    for (const stop of this.#unwatch) stop();
    if (modelOf(this).kept === "stored") this.#unrecorded.settle();
    if (this.#changed) this.remember();
    this.#open?.editor.destroy();
  }

  onLink(link: Link): void {
    this.#links += 1;
    clearTimeout(this.#recheck);
    this.#unchecked = undefined;
    this.#rechecked = 0;
    switch (link.state) {
      case "connecting":
        break;
      case "ready":
        this.#hideNotice();
        if (this.#open) {
          this.#restarted = true;
          this.#renewNext = this.#loading;
          void this.refresh();
        } else this.missed();
        break;
      case "interrupted":
        this.#open?.drafts.pause();
        this.#hideNotice();
        this.status.set("后台服务断开了，正在重新连接…");
        break;
      case "stopped":
        this.#open?.drafts.pause();
        this.status.set("后台服务已停下");
        break;
    }
  }

  /**
   * 没保存的有几段，头几段是怎么开头的，本机记得怎么样，还有哪几步没做成。没有就是都落定了。
   */
  get left(): Left | undefined {
    if (!this.unfinished || !this.#open) return undefined;
    const { text, choices, steps } = this.unsettled;
    const { editor, drafts } = this.#open;
    const all = [...drafts.waiting, ...(this.#asking?.drafts ?? [])];
    const ids = new Set([
      ...all.flatMap(({ edit }) => edit.changes).flatMap(idsOf),
      ...editor.typing,
    ]);
    const begins = editor
      .paragraphs()
      .filter(({ id, text }) => ids.has(id) && text.trim())
      .slice(0, 3)
      .map(({ text }) => beginning(text));
    return { count: ids.size, begins, kept: worst([text, choices]), steps };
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
    if (this.#loading || this.#gone) return;
    this.#stale = false;
    this.#told = UNKNOWN;
    const open = this.#open;
    if (open && this.#restarted) {
      clearTimeout(this.#recheck);
      this.#showSaveState(open.drafts.state);
      return this.#load(() => this.#renew(open));
    }
    return this.#load(
      open ? () => this.#check(open) : () => this.#openEditor(),
    );
  }

  /**
   * 这本书在库里换成了备份、合并里的那一份，这一页手里还有没存的，放不掉：和换过服务进程一样，
   * 整份核对过才接着交。
   */
  swapped(): void {
    if (!this.#open) return this.missed();
    this.#open.drafts.pause();
    this.#links += 1;
    this.#restarted = true;
    this.#renewNext = this.#loading;
    void this.refresh();
  }

  /**
   * 换了一个服务进程，它手里的库可能是刚从备份恢复的：版本号碰巧一样，字却不一样。所以整份读一遍，
   * 拿字来比，比完才接着交。一样的用原来的写号交，服务收过的会认出来；不一样的合上去，合不了就问编辑。
   */
  async #renew(open: Opened): Promise<void> {
    const { editor, drafts } = open;
    const saved = await this.#readSettled(open);
    // 窗口要关了，先不核对；不关了再来。
    if (this.#leaving) return;
    editor.flush();
    const { waiting } = drafts;
    const swapped =
      saved.version === drafts.version &&
      !isBase(saved.all, editor.paragraphs(), waiting);
    this.#restarted = false;
    this.#rechecked = 0;
    const told = !!this.#unchecked;
    this.#unchecked = undefined;
    if (drafts.state.kind !== "conflict") {
      // 撤销这一类是照原来那个库定的，换了库就不做了。
      if (swapped && drafts.dropErrands()) this.#abandoned = true;
      if (waiting.length === 0) {
        editor.load(saved.all);
        drafts.rebase(saved.version, [], []);
      } else if (swapped) this.#mergeInto(open, saved, { ask: true });
    }
    if (told || this.#abandoned) this.#hideNotice();
    drafts.resume();
    this.#showSaveState(drafts.state);
  }

  /** 没核对成：说清楚，过一会儿自己再试。这时一份草稿也没有交，不能只靠编辑去点。 */
  #tellUnchecked(): void {
    const again = (): void => void this.refresh();
    this.#unchecked = this.#saveCopyInstead({
      text: "后台服务重新接上了，稿件还没有核对完，正在自己再试。这时打的字先留着，核对好了自己存进去。",
      buttons: [["再试一次", again]],
    });
    this.#hideNotice();
    const wait = RECHECK_MS * 2 ** this.#rechecked;
    this.#rechecked += 1;
    clearTimeout(this.#recheck);
    this.#recheck = setTimeout(again, Math.min(wait, RECHECK_AT_MOST_MS));
  }

  /**
   * 读一份全的，等组着的字选定。读的、等的途中断开又接上过，读到的可能是换掉的那个库，重新读。
   */
  async #readSettled({ editor }: Opened): Promise<Saved> {
    for (;;) {
      const links = this.#links;
      const saved = await this.#readAll();
      await editor.quiet();
      if (links === this.#links) return saved;
    }
  }

  /** 该核对而还没有核对的，现在能不能做。每次读完、每次存好都来问一次。 */
  #checkAgain(): void {
    // 换过服务进程的，由接上的那一次来核对，没核对成的它自己再试。
    if (this.#gone || !this.shown || this.#loading || this.#restarted) return;
    if (!this.#stale && this.#told <= (this.version ?? 0)) return;
    // 有草稿就先不读：等存好了再来；依据过期的，提交时自然知道。
    if (this.#unsent) return;
    void this.refresh();
  }

  /** 收起来的装好了、存好了，看看是不是该放掉了。 */
  #maybeLeave(): void {
    if (!this.shown && !this.#gone) this.app.makeRoom();
  }

  /** 没有草稿就换成新的。有草稿就不动，留到存好以后。 */
  async #check(open: Opened): Promise<void> {
    if (!this.#unsent) {
      const saved = await this.#readNew(open);
      if (!saved) return;
      if (!this.#unsent) return this.#replace(open, saved);
    }
    this.#stale = true;
  }

  /**
   * 撤销或者重做一步。能撤什么由服务说了算，轮到它时才去问。
   *
   * 稿件没有摆在眼前就不做：在别的输入框里连按撤销，框里的撤完了，浏览器会接着撤藏着的稿件。
   */
  async history(which: "undo" | "redo"): Promise<void> {
    if (!this.shown || this.cover.value) return;
    const { manuscript } = this.book.value;
    const step = this.begin(which === "undo" ? "撤销" : "重做", {
      rewrites: true,
    });
    /** 问过了，没有可做的。没轮到就不做了的不是。 */
    let none = false;
    try {
      const receipt = await this.perform(
        async () => {
          const read = await this.app.client.read({
            name: "manuscript.history",
            params: { manuscript },
          });
          const { value, version: base } = read!;
          const step = value[which];
          none = !step;
          if (!step) return undefined;
          return {
            name: "manuscript.undo",
            params: {
              manuscript,
              base,
              intent: randomId(),
              undoes: step.intent,
            },
          };
        },
        { toChange: true, step },
      );
      if (!receipt && !this.#unsent && !this.#abandoned) {
        const word = which === "undo" ? "撤销" : "重做";
        this.status.set(`没有可以${word}的了`);
      }
      if (none) this.app.gaveUp();
      this.end(step, { refused: !receipt && !none });
    } catch (caught) {
      this.end(step, { refused: true });
      this.fail(caught);
    }
  }

  /**
   * 做一次会动稿件、又不是在编辑器里改字的写，比如撤销、全部替换、接受建议。
   *
   * 手头的字先交，排在它前面；写下以后把稿件换成新的，再轮到后面打的字。`make` 轮到它时才叫，
   * 那时 `version` 才是对的；返回空的就是没有可做的。做不成抛 `ServiceFailure`，可以交给 `fail`。
   * `step` 是早先 `begin` 的那一步，由叫的地方 `end`；不给就从现在算起。
   */
  async perform(
    make: () => Promise<WriteOp | undefined>,
    { toChange = false, step }: { toChange?: boolean; step?: Step } = {},
  ): Promise<WriteReceipt | undefined> {
    const open = this.#open;
    if (!open) return undefined;
    const own = step ? undefined : this.begin();
    let done: WriteReceipt | undefined;
    try {
      open.editor.flush();
      if (open.editor.hasPending) await open.editor.settle();
      const follow = () => this.#followOwn(open, toChange);
      return (done = await open.drafts.perform(make, follow));
    } finally {
      if (own) this.end(own, { refused: !done });
    }
  }

  /** 做不成的说清楚。正显示着更要紧的事，就不盖掉它。 */
  fail(caught: unknown): void {
    this.say(errorNotice(toFailure(caught).error, {}).text);
  }

  say(text: string): void {
    if (this.#open?.drafts.state.kind === "conflict") return;
    if (this.#unchecked || this.#asking) return;
    this.#showNotice(text, [["知道了", () => this.#hideNotice()]]);
  }

  /**
   * 到这一段，放在最上面；给了起止位置的，把那几个字选中。看着旧版时不动：回来还要在原处。
   *
   * `quote` 是当初那几个字。对不上了就到段首，说一声，不把现在的字选中当成是它；整段没了就哪里也不去。
   */
  jump(to: ParagraphId | Position, quote?: string): void {
    const editor = this.#open?.editor;
    if (!editor || this.cover.value) return;
    const at =
      typeof to === "string" ? { paragraph: to, start: 0, end: 0 } : to;
    const now = editor.textAt(at);
    if (editor.textOf(at.paragraph) === undefined) {
      this.say(
        "原来的那一段已经不在稿件里了，可能删掉了，也可能并到了别的段。",
      );
    } else if (now === undefined || (quote !== undefined && now !== quote)) {
      editor.reveal({ ...at, start: 0, end: 0 }, { top: true });
      this.say("原来的那几个字已经改过了，这里是它们所在的那一段。");
    } else editor.reveal(at, { top: true });
    this.focus();
  }

  /** 稿件被自己的一次写改了：换成新的。写的时候又打了字的，合到新的上面。 */
  async #followOwn(open: Opened, toChange: boolean): Promise<void> {
    const { editor, drafts } = open;
    const typed = () => drafts.hasEdits || editor.hasPending;
    try {
      await editor.quiet();
      if (!typed()) {
        const saved = await this.#readNew(open);
        if (!saved) return;
        if (!typed()) {
          editor.load(saved.all, { toChange });
          drafts.rebase(saved.version, [], []);
          this.#checkNotes();
          return;
        }
      }
      await this.#merge(open, true);
      this.#checkNotes();
    } catch (caught) {
      // 没读回来，手里的就是旧的了，得再核对。
      this.#stale = true;
      throw caught;
    }
  }

  /**
   * 稿件变了，手里还有没存的：读一份新的，把没存的合上去。都合得了才换，返回 `true`；
   * 有合不了的就什么也不动，返回 `false`。
   */
  async #merge(open: Opened, own: boolean): Promise<boolean> {
    const saved = await this.#readSettled(open);
    return this.#mergeInto(open, saved, { own, ask: false });
  }

  /**
   * 见 `#merge`。`ask` 是合不了的也先换成新的，再一处一处问编辑；`gone` 是编辑说了不要的那几份。
   * 不能在组字的途中叫。窗口正要关时也不动：换过的几份要重新记在本机，刚清掉的又有了。
   */
  #mergeInto(
    { editor, drafts }: Opened,
    saved: Saved,
    {
      own = false,
      ask,
      gone = new Set(),
    }: { own?: boolean; ask: boolean; gone?: ReadonlySet<WriteId> },
  ): boolean {
    if (this.#leaving) return false;
    editor.flush();
    const { waiting } = drafts;
    const wanted = waiting.filter((one) => !gone.has(one.write_id));
    const done = mergeAll(wanted.map(unsavedOf), saved.all, own);
    if (done.conflicts.length > 0 && !ask) return false;
    if (wanted.length < waiting.length) this.app.gaveUp();
    editor.load(done.all);
    const left = remaining(wanted, done.conflicts);
    const merged = done.merged.values();
    this.#merging = true;
    drafts.rebase(
      saved.version,
      waiting.map((one) =>
        gone.has(one.write_id) ? NOTHING : merged.next().value!,
      ),
      left,
    );
    this.#merging = false;
    this.#askAlso(done.conflicts, left);
    this.tellKept();
    this.#hideNotice();
    return true;
  }

  /** 又有几处要编辑来定，排在前面那些的后面。 */
  #askAlso(
    conflicts: readonly Conflict[],
    drafts: readonly LocalDraft[],
  ): void {
    if (conflicts.length === 0) return;
    const old = this.#asking;
    this.#askNext(
      [...(old?.conflicts ?? []), ...conflicts],
      [...(old?.drafts ?? []), ...drafts],
      (old?.total ?? 0) + conflicts.length,
    );
  }

  /** 还剩这几处要问。那几份在本机再存一次，只为知道存没存下。 */
  #askNext(
    conflicts: Conflict[],
    drafts: readonly LocalDraft[],
    total: number,
  ): void {
    this.#asking = undefined;
    const { drafts: open } = this.#open!;
    if (conflicts.length === 0) {
      this.tellKept();
      return this.#showSaveState(open.state);
    }
    const asking: Asking = {
      conflicts,
      drafts,
      total,
      kept: "storing",
      storing: this.#local
        .change(drafts, [], () => tell("stored"))
        .then((stored) => tell(stored ? "stored" : "lost")),
    };
    const tell = (kept: Kept): void => {
      asking.kept = kept;
      this.tellKept();
    };
    this.#asking = asking;
    this.tellKept();
    this.#showSaveState(open.state);
  }

  /** 把合不了的一处摆出来，两边都给编辑看，不替他挑。 */
  #ask({ conflicts, total }: Asking): void {
    const [one] = conflicts;
    const { paragraph, draft, both } = one!;
    const saved = one!.saved(this.#open!.editor.paragraphs());
    const nth = total - conflicts.length + 1;
    const which = total > 1 ? `一共 ${total} 处，这是第 ${nth} 处。` : "";
    const place = both
      ? saved === undefined
        ? "原来的那一段已经不在了，留下草稿就放在正文最后。"
        : "两份都留下，草稿就放在已保存的后面。"
      : "";
    this.notice.set({
      text: `有的文字上次没有存进去，稿件里的同一处后来又改过，合不到一起。${which}选一下留哪一份。${place}`,
      buttons: [
        ["用已保存的", () => this.#answer(false)],
        [both ? "把草稿也留下" : "用我的草稿", () => this.#answer(true)],
      ],
      changing: ["用已保存的", "把草稿也留下", "用我的草稿"],
      differences: [{ paragraph, saved, draft }],
    });
  }

  #answer(mine: boolean): void {
    const { editor } = this.#open!;
    const { conflicts, drafts: records, total } = this.#asking!;
    const [one, ...rest] = conflicts;
    const left = remaining(records, rest);
    this.#runInstead(mine ? one!.mine(editor.paragraphs()) : [], records, left);
    this.#askNext(rest, left, total);
    this.#hideNotice();
  }

  /**
   * 做这几项改动，顶替本机的 `old` 那几份，只留下 `left`。新的一次编辑和本机剩下的在一次里换好，
   * 重开时才不会再做一遍。
   */
  #runInstead(
    changes: readonly EditChange[],
    old: readonly LocalDraft[],
    left: readonly LocalDraft[],
  ): void {
    const { editor } = this.#open!;
    const kept = new Set(left.map((record) => record.write_id));
    const remove = old
      .map((record) => record.write_id)
      .filter((id) => !kept.has(id));
    editor.flush();
    this.#swap = { put: left, remove };
    editor.run(changes);
    if (this.#swap) void this.#local.change(left, remove);
    this.#swap = undefined;
  }

  /** 删掉的字带走了注的号码：问一声注文留不留，不挡着打字。分不清是谁的段不删，先说清楚。 */
  #askNotes(): void {
    const all = this.#open!.editor.paragraphs();
    const { unclear } = leftNotes(all, this.#leftNotes);
    const [first] = unclear;
    const kept = first
      ? `后面还有 ${unclear.length} 段没有号码，分不清是不是同一条注的，不会一起删，头一段是“${beginning(first.text)}”。`
      : "";
    const notice: Notice = {
      text: `删掉的文字里有 ${this.#leftNotes.length} 条注的号码，注文还留在稿件里。注文要不要也删掉？${kept}两步都可以撤销。`,
      buttons: [
        ["注文也删掉", () => this.#removeNotes()],
        [
          "留着注文",
          () => {
            this.#leftNotes = [];
            this.#hideNotice();
          },
        ],
      ],
      changing: ["注文也删掉"],
    };
    this.#notesNotice = notice;
    this.notice.set(notice);
  }

  #removeNotes(): void {
    const { editor } = this.#open!;
    const { own } = leftNotes(editor.paragraphs(), this.#leftNotes);
    const missing = this.#leftNotes.length - own.length;
    this.#leftNotes = [];
    this.#hideNotice();
    editor.run(own.map((paragraph) => ({ kind: "remove", paragraph })));
    if (missing === 0) return;
    this.say(
      `有 ${missing} 条注文没有删：它们已经不在稿件里，或者正文里又有了号码。`,
    );
  }

  /** 撤销把号码放回来了，就不用再问。 */
  #checkNotes(): void {
    if (this.#leftNotes.length === 0) return;
    const all = this.#open!.editor.paragraphs();
    const pointed = headsOfNotes(
      new Map(all.map(({ id, anchors }) => [id, anchors])),
    );
    this.#leftNotes = this.#leftNotes.filter((id) => !pointed.has(id));
    if (this.notice.value === this.#notesNotice) this.#hideNotice();
  }

  /**
   * 编辑说了没存的都不要、窗口正要关：下次打开不再提。本机真清掉了才返回 `true`；没清掉可以再叫，
   * 不关了就叫 `stay`。
   */
  async leave(): Promise<boolean> {
    if (!this.#open) return true;
    this.#open.editor.flush();
    this.#leaving = true;
    // 等着他选的那几处已经不在队里，本机还记着，也要清。
    const asked = this.#asking?.drafts.map((one) => one.write_id) ?? [];
    const cleared = await Promise.all([
      this.#open.drafts.leave(),
      this.#local.clear(asked),
    ]);
    return cleared.every((one) => one);
  }

  /** 窗口不关了：当什么都没有丢，字和写到一半的批注都接着来。 */
  stay(): void {
    // 本机的可能清掉了，正文、批注都记回去以前，算没记下。
    this.#unrecorded.goOn();
    this.#unrecorded.begin();
    modelOf(this).stay();
    if (!this.#leaving) return this.tellKept();
    this.#leaving = false;
    const { drafts } = this.#open!;
    drafts.stay();
    // 等着选的可能也清掉了，重新记一遍。
    if (this.#asking) {
      const { conflicts, drafts: asked, total } = this.#asking;
      this.#askNext(conflicts, asked, total);
    }
    // 这期间换过服务进程的，还没有核对。
    if (this.#restarted) void this.refresh();
    // 原来没写进去、等着编辑点的，这时也再试一次。
    else if (drafts.state.kind === "held") this.#retry();
    this.tellKept();
    this.#checkAgain();
  }

  async #openEditor(): Promise<void> {
    if (this.#open) return;
    const links = this.#links;
    const { id, manuscript } = this.book.value;
    const { client } = this.app;
    const { place } = recall(id);
    const fonts = place && bodyFontReady();
    const slow = setTimeout(
      () => this.status.set("正在找上次没存的字…"),
      SLOW_MS,
    );
    const kept = await this.#readLocal().catch(() => {
      this.#unread = true;
      return [];
    });
    clearTimeout(slow);
    let saved = await this.#readAll();
    const left = kept.length > 0 ? await this.#resend(kept, saved) : kept;
    // 刚补交进去的，要读回来。
    if (left.length < kept.length) saved = await this.#readAll();
    await fonts;
    if (this.#gone) return;
    // 途中断开又接上过，读到的可能是换掉的那个库，重新来。
    if (links !== this.#links) return this.#openEditor();
    const drafts = new Drafts(
      manuscript,
      id,
      saved.version,
      {
        write: (op, write) => client.write(op, write),
        onState: (state) => {
          this.#showSaveState(state);
          this.#checkAgain();
          if (state.kind === "saved") this.#maybeLeave();
          this.tellKept();
        },
        onKept: () => this.tellKept(),
        merge: () => this.#merge(this.#open!, false),
      },
      this.#local,
    );
    /** 手头打的这一批，交出去了没有。 */
    let handed = true;
    const pending = (has: boolean): void => {
      if (has) this.app.edited();
      // 没有交就没了的，是改回去了、组着的字不要了，不是存成了。
      else if (!handed) this.app.gaveUp();
      handed = !has;
      this.#showSaveState(drafts.state);
      this.tellKept();
      this.#checkAgain();
    };
    /** 正显示着更要紧的事，就不盖掉它。 */
    const calm = () =>
      ["saved", "saving"].includes(drafts.state.kind) &&
      client.link.state === "ready";
    const events: EditorEvents = {
      onEdit: (edit, goesOn) => {
        this.app.edited();
        handed = true;
        drafts.add(edit, goesOn, this.#swap);
        this.#swap = undefined;
      },
      onChanged: () => {
        if (this.#copy !== undefined) {
          this.#copy = undefined;
          this.#tellCopy(true);
        }
        this.typed();
      },
      onSketch: (edit, goesOn) => {
        drafts.sketch(edit, goesOn);
        this.tellKept();
      },
      onPending: pending,
      onHistory: (which) => void this.history(which),
      onLevel: (level) => this.level.set(level),
      image: async (place) => {
        const read = await client.read({
          name: "manuscript.image",
          params: { manuscript, ...place },
        });
        return read!.value;
      },
      onRefused: (what) => {
        if (calm()) this.say(REFUSALS[what]);
      },
      onLeftNotes: (heads) => {
        this.#leftNotes = [...new Set([...this.#leftNotes, ...heads])];
        if (calm()) this.#hideNotice();
      },
      onMoved: () => this.#rememberLater(),
    };
    const plugins = marksPlugins(this);
    const editor = new Editor(this.element, saved.all, events, plugins);
    this.#open = { editor, drafts };
    this.#showSaveState(drafts.state);
    if (left.length > 0) {
      drafts.restore(left);
      this.#mergeInto(this.#open, saved, { ask: true });
    }
    if (place) editor.resume(place);
    this.#crashed = this.#unrecorded.owed;
    if (this.#unread || this.#crashed) this.#hideNotice();
    if (this.shown) editor.focus();
  }

  /** 本机留着的：没交的草稿返回来，写到一半的批注放回原处。 */
  async #readLocal(): Promise<LocalDraft[]> {
    const kept = await this.#local.of(this.book.value.id);
    await modelOf(this).findHalfWritten();
    // 找回来了却收着，编辑不会知道。开着别的就不换。
    const found = this.halfWritten.written.length > 0;
    if (found && !this.side.value) this.side.set("marks");
    return kept;
  }

  /** 本机的草稿没有读出来，不能当成没有：说清楚，让编辑能再试。 */
  #tellUnread(): void {
    this.#showNotice(
      "这台电脑上另存的草稿没有读出来，上次可能有没存的字。现在看到的是已经保存的，先别急着重打，再试一次。",
      [
        ["再试一次", () => this.#readDrafts()],
        [
          "先不管",
          () => {
            this.#unread = false;
            this.#hideNotice();
          },
        ],
      ],
      ["再试一次"],
    );
  }

  /** 再读一次本机的草稿。排在正在存的后面做，途中打的字等它做完再交。 */
  async #readDrafts(): Promise<void> {
    this.#unread = false;
    this.#hideNotice();
    this.status.set("正在找上次没存的字…");
    const open = this.#open!;
    const step = this.begin("找上次没存的字");
    open.editor.flush();
    let found = false;
    try {
      await open.drafts.perform(
        async () => {
          await this.#takeBack(open);
          found = true;
          return undefined;
        },
        () => Promise.resolve(),
      );
      // 轮到它以前稿件换过，就没有去找。
      this.end(step, { refused: !found });
    } catch (caught) {
      this.end(step, { refused: true });
      this.#unread = true;
      this.fail(caught);
    }
  }

  async #takeBack(open: Opened): Promise<void> {
    const { editor, drafts } = open;
    let kept: LocalDraft[];
    try {
      kept = await this.#readLocal();
    } catch {
      this.#unread = true;
      this.#hideNotice();
      return;
    }
    const asked = new Set(this.#asking?.drafts.map((one) => one.write_id));
    kept = kept.filter(
      ({ write_id: id }) => !drafts.owns(id) && !asked.has(id),
    );
    if (kept.length === 0) {
      this.say("读出来了，没有上次没存的字。");
      return;
    }
    const left = await this.#resend(kept, await this.#readAll());
    // 刚补交进去的，先换到眼前，剩下的是接着它们改的。
    if (left.length < kept.length) await this.#followOwn(open, false);
    await editor.quiet();
    editor.flush();
    const { merged, conflicts } = mergeAll(
      left.map(unsavedOf),
      editor.paragraphs(),
    );
    const asking = remaining(left, conflicts);
    this.#runInstead(
      merged.flatMap(({ changes }) => changes),
      left,
      asking,
    );
    this.#askAlso(conflicts, asking);
    this.#hideNotice();
  }

  /**
   * 上次没有收到回执的，按先后用原来的写号再交一次：服务收过的会认出来，不再写；
   * 依据的版本没变的，这次写下。从头一份交不进去的起，后面的都是接着它改的，一份也不能再直接交，
   * 返回它们，按段合。
   *
   * 每一份都要拿它改之前的字比过才交：库从备份恢复过，版本号可能碰巧一样，字却不一样。
   */
  async #resend(
    kept: readonly LocalDraft[],
    saved: Saved,
  ): Promise<readonly LocalDraft[]> {
    const links = this.#links;
    /** 服务里现在的稿件：交进去一份，就照着改一份。 */
    let { all, version } = saved;
    for (const [nth, one] of kept.entries()) {
      const { edit, write_id } = one;
      if (links !== this.#links) return kept.slice(nth);
      const fresh = edit.base === version;
      const next = fresh ? applied(all, [one]) : undefined;
      if (edit.base === UNKNOWN || (fresh && !next)) return kept.slice(nth);
      try {
        const op = { name: "manuscript.commit_edit", params: edit } as const;
        await this.app.client.write(op, write_id);
      } catch (caught) {
        // 断开了的不算数，接上再来。
        if (toFailure(caught).error.retryable) throw caught;
        return kept.slice(nth);
      }
      if (next) {
        all = next;
        version = (version + 1) as DataVersion;
      }
      await this.#local.change([], [write_id]);
    }
    return [];
  }

  /**
   * 换成服务里的。读的途中这边又存好了字的，读到的那份比手里的旧，不能拿它盖掉新写的字，
   * 也不能把依据的版本往回调；存好的那一版别处没有再动过，手里的就是最新的。
   */
  #replace({ editor, drafts }: Opened, saved: Saved): void {
    if (saved.version < drafts.version) return;
    editor.load(saved.all);
    drafts.rebase(saved.version, [], []);
  }

  /** 读。一次只做一件；没读成就给个按钮再来。 */
  async #load(work: () => Promise<void>): Promise<void> {
    if (this.#loading) return;
    this.#loading = true;
    try {
      await work();
    } catch (caught) {
      if (this.#gone) return;
      // 断开时没读成的，重新连上以后会再读。
      if (this.app.client.link.state !== "ready") return;
      if (this.#open && this.#restarted) this.#tellUnchecked();
      else {
        const { text } = errorNotice(toFailure(caught).error, {});
        this.#showNotice(text, [
          ["再试一次", () => (this.#hideNotice(), this.#load(work))],
        ]);
      }
    } finally {
      this.#loading = false;
      if (this.#renewNext) {
        this.#renewNext = false;
        void this.refresh();
      }
      this.#checkAgain();
      this.#maybeLeave();
    }
  }

  /**
   * 稿件比手里的新，就读回来，没变就没有。能问出改了哪几段，就只取那几段；手里要没有没存的字才行。
   */
  async #readNew({ editor, drafts }: Opened): Promise<Saved | undefined> {
    const { manuscript } = this.book.value;
    const since = drafts.version;
    const links = this.#links;
    const first = await this.#readPage("body", 0, since);
    if (!first) return undefined;
    try {
      const read = await this.app.client.read({
        name: "manuscript.changes",
        params: { manuscript, since },
      });
      const { value, version } = read!;
      const typed = drafts.hasEdits || editor.hasPending;
      if (value.kind === "some" && !typed && drafts.version === since) {
        const all = changed(editor.paragraphs(), value);
        const body = all.filter(({ part }) => part === "body").length;
        // 拼出来的段数和服务里的对不上，就不用它。
        const right = version !== first.version || body === first.value.total;
        if (right) return { all, version };
      }
    } catch {
      // 说不出改了哪几段，就从头读。
    }
    // 途中断开又接上过，头一页可能是换掉的那个库的。
    return this.#readAll(links === this.#links ? first : undefined);
  }

  #readPage(part: Part, skip: number, known?: DataVersion) {
    const { manuscript } = this.book.value;
    return this.app.client.read(
      { name: "manuscript.paragraphs", params: { manuscript, part, skip } },
      known,
    );
  }

  /**
   * 读一份全的，见 `readWhole`。读的途中稿件变了、断开又接上过，就从头再读；书放掉了就不读了。
   * `first` 是已经读到的第一页。
   */
  async #readAll(first?: PageRead): Promise<Saved> {
    for (;;) {
      const links = this.#links;
      const saved = await readWhole(
        async (part, skip) => (await this.#readPage(part, skip))!,
        () => this.#gone || links !== this.#links,
        first,
      );
      if (this.#gone) throw toFailure("这本书已经放掉了");
      if (saved) return saved;
      first = undefined;
    }
  }

  /** 书顶那一句：服务连着时，存得怎么样了。 */
  #saveWords({ kind }: SaveState): string {
    if (this.#restarted) {
      return this.#unsent ? "还没存好，正在核对稿件…" : "正在核对稿件…";
    }
    if (kind === "saving") return "正在保存…";
    if (kind === "held") return "还没存好";
    if (kind === "conflict") return "没有存进去，草稿还在";
    if (this.#open?.editor.hasPending) return "有改动，马上保存…";
    return this.#asking ? "有几处要你选，选好才算存好" : "已保存";
  }

  /** 连着的时候书顶说存得怎么样，不用另说。 */
  #tellCopyAway(): void {
    if (this.app.client.link.state !== "ready") this.#tellCopy();
  }

  /** 另存过的，书顶照现在的样子说：文件里有没有眼前的字，还有没有没做成的一步。没另存过就不动。 */
  #tellCopy(changed = false): void {
    if (this.#copy === undefined && !changed) return;
    const { copied } = this;
    const { steps } = this.unsettled;
    if (copied && steps.length === 0) return this.status.set("已另存成文件");
    if (this.app.client.link.state === "ready") {
      return this.status.set(this.#saveWords(this.#open!.drafts.state));
    }
    this.status.set(
      copied
        ? `已另存成文件，${undone(steps)}，不在里面`
        : "另存以后又改过，后改的不在文件里",
    );
  }

  #showSaveState(state: SaveState): void {
    if (this.app.client.link.state !== "ready") return;
    this.status.set(this.#saveWords(state));
    if (this.#restarted) return;
    switch (state.kind) {
      case "saved":
      case "saving":
        break;
      case "held": {
        this.notice.set(
          this.#saveCopyInstead(errorNotice(state.error, this.#steps())),
        );
        break;
      }
      case "conflict":
        this.#showNotice(
          errorNotice(state.error, {}).text,
          [
            ["比较两边", () => this.#compare()],
            ["一处一处选", () => this.#choose()],
            this.#saveCopyButton(),
            ["丢掉草稿，用已保存的", () => this.#discard()],
          ],
          ["一处一处选", "丢掉草稿，用已保存的"],
        );
        break;
    }
  }

  /** 没存上时，各种下一步在这里怎么做。 */
  #steps(): Steps {
    const again = (): void => this.#retry();
    return { retry: again, reconnect: again, check_result: again };
  }

  #retry(): void {
    this.#hideNotice();
    this.#open?.drafts.resume();
  }

  /** 有字没存好，就总给一个另存的办法。 */
  #saveCopyInstead({ text, buttons }: Plain): Notice {
    const copy = this.#open ? [this.#saveCopyButton()] : [];
    return { text, buttons: [...buttons, ...copy] };
  }

  async #compare(): Promise<void> {
    const { editor } = this.#open!;
    await this.#load(async () => {
      const saved = await this.#readAll();
      const theirs = new Map(saved.all.map((one) => [one.id, one.text]));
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

  /** 合得了的合好，合不了的一处一处问。 */
  async #choose(): Promise<void> {
    const open = this.#open!;
    await this.#load(async () => {
      const saved = await this.#readSettled(open);
      this.#mergeInto(open, saved, { ask: true });
    });
  }

  /** 只丢点下去时已经有的那几份。重读的途中又打的，编辑没有说不要，合到新的上面。 */
  async #discard(): Promise<void> {
    const open = this.#open!;
    const { editor, drafts } = open;
    editor.flush();
    const gone = new Set(drafts.waiting.map((one) => one.write_id));
    await this.#load(async () => {
      const saved = await this.#readSettled(open);
      if (drafts.dropErrands()) this.#abandoned = true;
      this.#mergeInto(open, saved, { own: true, ask: true, gone });
    });
  }

  #saveCopyButton(): Button {
    return ["把文字另存成文件", () => this.saveCopy()];
  }

  /** 让编辑选个地方，把现在的全部文字存成文本文件，不经过服务。存下了返回真。 */
  async saveCopy(): Promise<boolean> {
    const text = this.#copyText();
    try {
      const { title } = this.book.value.info;
      const saved = await this.app.host.saveCopy(`${title}.txt`, text);
      if (saved) {
        this.#copy = text;
        this.#tellCopy();
        this.app.tellLeft();
      }
      return saved;
    } catch (caught) {
      this.app.fail(caught, { save_copy: () => this.saveCopy() });
      return false;
    }
  }

  #copyText(): string {
    const lines = this.#open!.editor.paragraphs().map(({ text }) => text);
    // 正等着定的，我的那份不在稿件里，另写在后面。
    for (const { draft } of this.#asking?.conflicts ?? []) {
      lines.push("", "〔没有存进去的草稿〕", draft);
    }
    return lines.map((line) => `${line}\n`).join("");
  }

  /** 点了的一步没有做，不能悄悄地算了。 */
  #tellAbandoned(): void {
    const seen = (): void => {
      this.#abandoned = false;
      this.#hideNotice();
    };
    this.#showNotice(
      "刚才点的那一步没有做：轮到它以前，稿件换过了。看一下现在的样子，还要做就再点一次。",
      [["知道了", seen]],
    );
  }

  /** 上次最后打的几个字，本机那一份也未必有。不拦着做别的，说过一次就算。 */
  #tellCrashed(): void {
    const seen = (): void => {
      this.#crashed = false;
      this.#hideNotice();
    };
    this.#showNotice(
      "页面刚才意外关了，已经接着打开。最后打的几个字可能没有记下来，请看一眼。",
      [["知道了", seen]],
    );
    this.#crashNotice = this.notice.value;
    this.#seeCrashed();
  }

  /** 那句话现在真摆在编辑眼前没有：书在后台装完的、给别的提示盖住的，都还没有看到。 */
  get #seesCrashed(): boolean {
    const { app } = this;
    return (
      !!this.#crashNotice &&
      this.notice.value === this.#crashNotice &&
      app.current === this &&
      !app.notice.value &&
      !app.outage.value
    );
  }

  /** 画出来那一帧还摆着，才算说过。 */
  #seeCrashed(): void {
    if (!this.#unrecorded.owed || !this.#seesCrashed) return;
    requestAnimationFrame(() => {
      if (!this.#gone && this.#seesCrashed) this.#unrecorded.told();
    });
  }

  #showNotice(
    text: string,
    buttons: Button[],
    changing: readonly string[] = [],
  ): void {
    this.notice.set({ text, buttons, changing });
  }

  /** 眼前的说完了。还有等编辑来定的，就接着问，要紧的在前。 */
  #hideNotice(): void {
    if (this.#unchecked) this.notice.set(this.#unchecked);
    else if (this.#asking) this.#ask(this.#asking);
    else if (this.#unread) this.#tellUnread();
    else if (this.#abandoned) this.#tellAbandoned();
    else if (this.#crashed) this.#tellCrashed();
    else if (this.#leftNotes.length > 0) this.#askNotes();
    else this.notice.set(undefined);
  }
}

/** 这几份依次做在 `all` 上是什么样子。有一份改之前的字对不上，或者做不上去，就没有。 */
function applied(
  all: readonly Shown[],
  drafts: readonly LocalDraft[],
): Shown[] | undefined {
  if (drafts.length === 0) return [...all];
  try {
    const changes = drafts.map(({ edit }) => edit.changes);
    const done = applyAll(all, changes);
    const right = drafts.every(({ before }, nth) => {
      const texts = new Map(
        done.befores[nth]!.map((one) => [one.id, one.text]),
      );
      return before.every(({ id, text }) => texts.get(id) === text);
    });
    return right ? done.all : undefined;
  } catch {
    // 要改的那一段不在，或者没有那么长。
    return undefined;
  }
}

/** 手里的稿件，是不是就是服务里的这一份加上等着交的那几份。段落的多少、次序、级别都要一样。 */
function isBase(
  saved: readonly Shown[],
  now: readonly Shown[],
  waiting: readonly LocalDraft[],
): boolean {
  const all = applied(saved, waiting);
  return (
    all?.length === now.length &&
    all.every((one, nth) => {
      const { id, text, level, part } = now[nth]!;
      return (
        one.id === id &&
        one.text === text &&
        one.level === level &&
        one.part === part
      );
    })
  );
}

const NOTHING: Unsaved = { changes: [], before: [] };

const unsavedOf = ({ edit, before }: LocalDraft): Unsaved => ({
  changes: edit.changes,
  before,
});

/** 本机还要留着的：每一份里只留还没定的那几处。 */
function remaining(
  drafts: readonly LocalDraft[],
  conflicts: readonly Conflict[],
): LocalDraft[] {
  const open = new Set<EditChange>(conflicts.flatMap((one) => one.changes));
  return drafts.flatMap((one) => {
    const changes = one.edit.changes.filter((change) => open.has(change));
    if (changes.length === 0) return [];
    return [{ ...one, edit: { ...one.edit, changes } }];
  });
}
