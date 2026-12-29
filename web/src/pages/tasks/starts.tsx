// 叫 AI 开始一件事（`tasks.start`，要花钱）从交出去起就占着，有了结果才放开：同样的一件不能再交一次。
// 要不要拦只在这里定，各页的入口都照它。拦着的总有“查一下结果”；一直查不清的，编辑认了可能花两份钱，
// 才能“不查了”。放在页面之外：收了提示、切页、换书再回来都一样。

import { useRef, useState } from "preact/hooks";
import type { BookId } from "../../generated/BookId";
import type { DocumentId } from "../../generated/DocumentId";
import type { DocumentKind } from "../../generated/DocumentKind";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { TaskId } from "../../generated/TaskId";
import type { App } from "../../shell/app";
import { useApp } from "../../shell/context";
import type { Notice } from "../../shell/nextStep";
import { Store, useStore } from "../../shell/store";
import { type Handed, stillUnknown, taskNow, whyNot } from "./check";
import { libraryOf, replacedOf, swapping } from "./swaps";

/** 哪一件事。写成一样的就是同样的一件，不管从哪一页叫的。 */
export const jobOf = {
  /** 另写一篇：一本书的同一种文档。 */
  write: (book: BookId, what: DocumentKind) => `write ${book} ${what}`,
  /** 改这一篇，重写、只重写评语也是。 */
  revise: (document: DocumentId) => `revise ${document}`,
  /** 审阅，补查也是。 */
  review: (manuscript: ManuscriptId) => `review ${manuscript}`,
};

/** 没有等到回话以后，交它的那一处怎么接着办。 */
interface Lost {
  /** 还没查清时，上面那条提示怎么说。 */
  doubt: string;
  /** 那一处自己说的“还不知道”收走，同一件事只留一条。 */
  hush: () => void;
  /** 查清了，开始了没有。 */
  known: (started: boolean) => void;
  /** 编辑认了，不查了。 */
  dropped?: () => void;
}

/** 交出去的一次开始。 */
export class Start implements Handed {
  readonly library: number;
  /** 交的时候确定换过几次书库。 */
  readonly replaced: number;
  #lost: Lost | undefined;
  #notice: Notice | undefined;

  constructor(
    private readonly app: App,
    private readonly starts: Starts,
    readonly job: string,
    /** 叫 AI 做什么，接在“刚才叫 AI ”后面说。 */
    private readonly what: string,
    readonly book: BookId,
    readonly task: TaskId,
  ) {
    this.library = libraryOf(app);
    this.replaced = replacedOf(app);
  }

  /** 没有等到回话，不知道开始了没有。不是的就还在等回话。 */
  get lost(): boolean {
    return !!this.#lost;
  }

  /** 为什么拦着。 */
  get words(): string {
    const now = this.lost ? "有没有开始还没查清" : "还在等回话";
    return `刚才叫 AI ${this.what}，${now}，先不能再来一次，免得做两遍、花两份钱。`;
  }

  /** 有了结果，不占着了。说它的提示一起收走。 */
  over(): void {
    this.#hush();
    this.starts.remove(this);
  }

  /** 没有等到回话。照旧占着，查清了再叫 `lost.known`。 */
  unanswered(lost: Lost): void {
    this.#lost = lost;
    this.starts.changed();
  }

  /** 查一下。只看，不会再开始一次。没有查出来的返回缘由。 */
  readonly check = async (): Promise<string> => {
    let started: boolean | undefined;
    let why = "";
    try {
      started = !!(await taskNow(this.app, this));
    } catch (caught) {
      why = whyNot(caught);
    }
    // 查的这会儿，从别处已经查清了，或者说了不查。
    if (!this.starts.has(this)) return "";
    if (started === undefined) {
      this.#ask(this.#lost!.doubt, why);
      return why;
    }
    this.over();
    this.#lost!.known(started);
    return "";
  };

  /** 编辑认了可能花两份钱，不查了：放开。 */
  drop(): void {
    this.over();
    this.#lost?.dropped?.();
  }

  /** 有人又来交同样的一件：说为什么不行，能查的带着“查一下结果”。 */
  remind(): void {
    if (!this.lost) return void this.app.tell(this.words);
    this.#ask(
      `${this.words}点“查一下结果”，只去看，不会再开始一次。一直查不清，就到写着这一件的地方点“不查了”。`,
    );
  }

  #ask(words: string, why = ""): void {
    this.#hush();
    this.#notice = stillUnknown(this.app, words, why, this.check);
  }

  #hush(): void {
    this.#lost?.hush();
    this.app.withdraw(this.#notice);
    this.#notice = undefined;
  }
}

/** 交出去、还没有结果的那几件。 */
export class Starts {
  readonly tick = new Store(0);
  #all: readonly Start[] = [];

  constructor(private readonly app: App) {}

  /**
   * 占着同样的一件的那一次，有它就不能再交。确定换过书库的不拦：那一次在原来的库里，这边没有。
   * 换没换说不准的照样拦。
   */
  blocking(job: string): Start | undefined {
    const replaced = replacedOf(this.app);
    return this.#all.find(
      (one) => one.job === job && one.replaced === replaced,
    );
  }

  /** 没有等到回话的几件。 */
  get lost(): readonly Start[] {
    return this.#all.filter((one) => one.lost);
  }

  /** 这就交出去，占住。 */
  begin(job: string, what: string, book: BookId, task: TaskId): Start {
    const start = new Start(this.app, this, job, what, book, task);
    this.#all = [...this.#all, start];
    this.changed();
    return start;
  }

  has(start: Start): boolean {
    return this.#all.includes(start);
  }

  remove(start: Start): void {
    if (!this.has(start)) return;
    this.#all = this.#all.filter((one) => one !== start);
    this.changed();
  }

  changed(): void {
    this.tick.set(this.tick.value + 1);
  }
}

/**
 * 编辑是看着第 `library` 个书库决定开始的，现在还能不能照着做。换过了、正在换的返回缘由，后面接“AI 没有开始”；
 * 能的返回空。
 */
export function movedSince(app: App, library: number): string {
  if (library !== libraryOf(app)) return "中间恢复或者合并过备份";
  return swapping(app)
    ? "正在恢复备份，或者后台服务刚刚重新接上，要等一会儿"
    : "";
}

/**
 * 开着的确认框用的：打开时记下是第几个书库，交出去以前叫 `same` 核一次。换过、正在换的返回假，不要开始，
 * 框和填的都留着，`why` 摆在框里。编辑看过缘由再点的，照换过以后的书库算。
 */
export function useSameLibrary(): { same: () => boolean; why: string } {
  const app = useApp();
  const seen = useRef<number>(undefined);
  seen.current ??= libraryOf(app);
  const [why, setWhy] = useState("");
  const same = (): boolean => {
    const moved = movedSince(app, seen.current!);
    seen.current = libraryOf(app);
    setWhy(
      moved &&
        `${moved}，AI 没有开始。填的都还在，看看现在的样子，要做就再点一次。`,
    );
    return !moved;
  };
  return { same, why };
}

const all = new WeakMap<App, Starts>();

export function startsOf(app: App): Starts {
  let mine = all.get(app);
  if (!mine) all.set(app, (mine = new Starts(app)));
  return mine;
}

/** 组件里用的：有一件交了、有了结果，跟着重画。 */
export function useStarts(): Starts {
  const starts = startsOf(useApp());
  useStore(starts.tick);
  return starts;
}

/** “不查了”。先说清楚可能花两份钱，编辑认了才算。 */
export function Drop({ onDrop }: { onDrop: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" onClick={() => setAsking(true)}>
        不查了
      </button>
    );
  }
  return (
    <>
      它可能已经开始了。不查了就能再来一次，要是它真的开始了，会做两遍、花两份钱。
      <button type="button" onClick={onDrop}>
        认了，不查了
      </button>
      <button type="button" onClick={() => setAsking(false)}>
        再等等
      </button>
    </>
  );
}

/** 拦着的那一件：为什么拦，查一下，不查了。查不出来的缘由也写在这里：框开着的时候看不到上面的提示。 */
export function Blocked({ start }: { start: Start }) {
  const [why, setWhy] = useState("");
  return (
    <p role="status">
      {start.words}
      {why}
      {start.lost && (
        <>
          <button type="button" onClick={() => void start.check().then(setWhy)}>
            查一下
          </button>
          <Drop onDrop={() => start.drop()} />
        </>
      )}
    </p>
  );
}
