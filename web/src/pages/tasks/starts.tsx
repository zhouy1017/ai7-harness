// 叫 AI 开始一件事（`tasks.start`）、重发结果不明的那几次，都要花钱，从交出去起就占着，有了结果才放开：
// 同样的一件不能再交一次。
// 要不要拦只在这里定，各页的入口都照它。拦着的总有“查一下结果”；一直查不清的，编辑认了可能花两份钱，
// 才能“不查了”。放在页面之外：收了提示、切页、换书再回来都一样。

import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { AttemptId } from "../../generated/AttemptId";
import type { BookId } from "../../generated/BookId";
import type { BookSummary } from "../../generated/BookSummary";
import type { DocumentId } from "../../generated/DocumentId";
import type { DocumentKind } from "../../generated/DocumentKind";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { TaskId } from "../../generated/TaskId";
import type { WriteOp } from "../../generated/WriteOp";
import type { App } from "../../shell/app";
import { useApp } from "../../shell/context";
import type { Notice } from "../../shell/nextStep";
import { Store, useStore } from "../../shell/store";
import {
  type Handed,
  startedNow,
  stillUnknown,
  type Went,
  whyNot,
} from "./check";
import { libraryOf, swapping } from "./swaps";

/** 哪一件事。写成一样的就是同样的一件，不管从哪一页叫的。 */
export const jobOf = {
  /** 另写一篇：一本书的同一种文档。 */
  write: (book: BookId, what: DocumentKind) => `write ${book} ${what}`,
  /** 改这一篇，重写、只重写评语也是。 */
  revise: (document: DocumentId) => `revise ${document}`,
  /** 审阅，补查也是。 */
  review: (manuscript: ManuscriptId) => `review ${manuscript}`,
  /** 重发一个任务里结果不明的那几次。 */
  resend: (task: TaskId) => `resend ${task}`,
};

/** 接着做这部稿件上停下的一个任务。任务自己说不出是上面的哪一件，同一部稿件的都算。 */
const goOn = (manuscript: ManuscriptId) => `continue ${manuscript}`;

/** 没有等到回话以后，交它的那一处怎么接着办。 */
interface Lost {
  /** 还没查清时，上面那条提示怎么说。 */
  doubt: string;
  /** 那一处自己说的“还不知道”收走，同一件事只留一条。 */
  hush: () => void;
  /**
   * 查清了，做了没有。`says` 是另外怎么说：换过书库以后才查到开始过的，照它说，不说成刚刚开始；重发的
   * 都有。
   */
  known: (done: boolean, says?: string) => void;
  /** 编辑认了，不查了。那一次可能已经开始，不能说成没有开始。 */
  dropped?: () => void;
}

/** 要叫 AI 做的一件事。 */
export interface Job {
  /** 哪一件，见 `jobOf`。 */
  job: string;
  /** 叫 AI 做什么，接在“刚才叫 AI ”后面说。 */
  what: string;
  book: BookId;
  /** 书名：任务页上各本书的摆在一起，要认得出是哪一本。 */
  title: string | undefined;
  /** 手里有的这本书的书目。没有给的，看书打没打开。 */
  known?: BookSummary | undefined;
  /**
   * 同意重发了哪几次。这几次没有查清以前，别处带着其中一次的也不能交：不管叫它做的是哪一件，花的是
   * 同一份钱。
   */
  attempts?: readonly AttemptId[];
  /** 重发的怎么看办成没有，看不出来的抛错。没有给的是开始一个任务，看有没有那个任务。 */
  went?: () => Promise<Went>;
}

/**
 * 认得出是哪一本：书名，和手里有的作者、社里的书号。书名一样、做的也一样的，靠后面这两样分。手里没有的
 * 就不写，不为它去读。
 */
function bookName(title: string | undefined, known?: BookSummary): string {
  if (!title) return "";
  const number = known?.info.number;
  const apart = [
    ...(known?.authors ?? []),
    ...(number ? [`书号 ${number}`] : []),
  ];
  return `《${title}》${apart.length > 0 ? `（${apart.join("、")}）` : ""}：`;
}

/** 交出去的一次开始。 */
export class Start implements Handed {
  readonly job: string;
  readonly attempts: readonly AttemptId[];
  readonly book: BookId;
  readonly library: number;
  readonly #name: string;
  readonly #what: string;
  readonly #went: Job["went"];
  #lost: Lost | undefined;
  #notice: Notice | undefined;

  constructor(
    private readonly app: App,
    private readonly starts: Starts,
    { job, what, book, title, known, attempts = [], went }: Job,
    readonly task: TaskId,
  ) {
    this.job = job;
    this.attempts = attempts;
    this.book = book;
    this.library = libraryOf(app);
    this.#name = bookName(title, app.session(book)?.book.value ?? known);
    this.#what = what;
    this.#went = went;
  }

  /** 没有等到回话，不知道开始了没有。不是的就还在等回话。 */
  get lost(): boolean {
    return !!this.#lost;
  }

  /** 为什么拦着。中间换过书库的，多半查不出来了，把可能花过钱说清楚。 */
  get words(): string {
    if (this.lost && this.library !== libraryOf(this.app)) {
      return `${this.#name}刚才叫 AI ${this.#what}，有没有${this.#did}还没查清，中间又换过书库。它可能已经发出去、花过钱，先不能再来一次。`;
    }
    const now = this.lost ? `有没有${this.#did}还没查清` : "还在等回话";
    return `${this.#name}刚才叫 AI ${this.#what}，${now}，先不能再来一次，免得做两遍、花两份钱。`;
  }

  /** “不查了”以前问的。 */
  get risk(): string {
    const did = this.#did;
    return `${this.#name}叫 AI ${this.#what}的那一次，不查了吗？它可能已经${did}了。不查了就能再来一次，要是它真的${did}了，会做两遍、花两份钱。`;
  }

  get #did(): string {
    return this.#went ? "发出去" : "开始";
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

  /** 看一眼办成没有，返回接着怎么办。只看，不会再来一次。看不出来的抛错。 */
  readonly look = async (): Promise<() => void> => {
    const { done, says } = await (this.#went ?? this.#started)();
    return () => {
      // 看的这会儿，从别处已经查清了，或者说了不查。
      if (!this.starts.has(this)) return;
      this.over();
      this.#lost!.known(done, says);
    };
  };

  readonly #started = async (): Promise<Went> => {
    const found = await startedNow(this.app, this);
    if (!found?.says) return { done: !!found };
    const says = `${this.#name}刚才叫 AI ${this.#what}，${found.says}`;
    return { done: true, says };
  };

  /** 查一下。没有查出来的返回缘由，也摆成提示。 */
  readonly check = async (): Promise<string> => {
    try {
      (await this.look())();
      return "";
    } catch (caught) {
      if (!this.starts.has(this)) return "";
      const why = whyNot(caught);
      this.#ask(this.#lost!.doubt, why);
      return why;
    }
  };

  /** 编辑认了可能花两份钱，不查了：放开。 */
  drop(): void {
    this.over();
    this.starts.dropped(this);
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

/**
 * 在别处又交出去过：同样的一件或者同样的几次外发交过，交过、没有查清又说了“不查了”，只是接着做了这部稿件上
 * 停下的任务。
 */
export type Elsewhere = "handed" | "dropped" | "continued";

/** 交出去、还没有结果的那几件。 */
export class Starts {
  readonly tick = new Store(0);
  #all: readonly Start[] = [];
  /** 各件、各次外发，说过几次“不查了”。 */
  readonly #drops = new Map<string, number>();
  /** 各件、各次外发，交出去过几笔。 */
  readonly #handed = new Map<string, number>();

  constructor(private readonly app: App) {
    // 换过书库，拦着的那几件的话跟着变。
    let library = libraryOf(app);
    /** 缓存里的是照第几个书库读的。 */
    let read = library;
    const look = () => {
      if (library !== libraryOf(app)) {
        library = libraryOf(app);
        this.changed();
      }
      if (read === library || swapping(app)) return;
      read = library;
      // 版本号不能拿来比了，整份重读。
      app.cache.restarted();
    };
    app.operations.all.subscribe(look);
    app.operations.judged.subscribe(look);
    app.reopening.subscribe(look);
    app.link.subscribe(look);
  }

  /**
   * 占着同样的一件、或者带着 `attempts` 里哪一次外发的那一次，有它就不能再交。中间换过书库的也照样占着：在换上来的库里找不到它，不等于
   * 没有发出去、没有花钱。
   */
  blocking(
    job: string,
    attempts: readonly AttemptId[] = [],
  ): Start | undefined {
    return this.#all.find(
      (one) =>
        one.job === job || one.attempts.some((each) => attempts.includes(each)),
    );
  }

  /**
   * 这一件、这几次外发，一共说过几次“不查了”。以前勾的“同意重发”，说过一次就不算了，不管是从哪一处交的。
   */
  drops(...of: readonly string[]): number {
    return of.reduce((sum, one) => sum + (this.#drops.get(one) ?? 0), 0);
  }

  dropped({ job, attempts }: Start): void {
    for (const one of [job, ...attempts]) {
      this.#drops.set(one, this.drops(one) + 1);
    }
    this.changed();
  }

  /**
   * 这一件、这几次外发，一共交出去过几笔，不管从哪个入口、有没有结果；接着做这部稿件上停下的任务也算。
   * 说一次“不查了”再算一笔：那一笔可能花过钱，占着的时候勾的不知道。编辑勾过的只管一笔，多了就不算了。
   */
  handed(
    job: string,
    manuscript: ManuscriptId,
    attempts: readonly AttemptId[],
  ): number {
    return [job, goOn(manuscript), ...attempts].reduce(
      (sum, one) => sum + (this.#handed.get(one) ?? 0),
      this.drops(job, ...attempts),
    );
  }

  /**
   * 编辑认过、点了开始以后还要等一会儿才交的，从点下去起看着。返回的那一个在要交的时候问：这中间同样的又
   * 交出去过没有，是怎么交的。没有就是空的。
   */
  watch(
    job: string,
    manuscript: ManuscriptId,
    attempts: readonly AttemptId[],
  ): () => Elsewhere | undefined {
    const count = () => ({
      drops: this.drops(job, ...attempts),
      continued: this.#handed.get(goOn(manuscript)) ?? 0,
      all: this.handed(job, manuscript, attempts),
    });
    const before = count();
    return () => {
      const now = count();
      if (now.drops !== before.drops) return "dropped";
      if (now.all === before.all) return undefined;
      const continued = now.continued - before.continued;
      return now.all - before.all > continued ? "handed" : "continued";
    };
  }

  #hand(...of: readonly string[]): void {
    for (const one of of) {
      this.#handed.set(one, (this.#handed.get(one) ?? 0) + 1);
    }
    this.changed();
  }

  /** 在已有的任务上改什么，这就交出去。接着做的也花钱，记一笔；别的不记。 */
  changing(op: WriteOp): void {
    if (op.name !== "tasks.change") return;
    const { manuscript, change } = op.params;
    if (change.kind === "continue" || change.kind === "continue_now") {
      this.#hand(goOn(manuscript));
    }
  }

  /** 没有等到回话的几件。 */
  get lost(): readonly Start[] {
    return this.#all.filter((one) => one.lost);
  }

  /** 这就交出去，占住。 */
  begin(job: Job, task: TaskId): Start {
    const start = new Start(this.app, this, job, task);
    this.#all = [...this.#all, start];
    this.#hand(start.job, ...start.attempts);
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
 * 框和填的都留着，`why` 摆在框里；点了就开始的用 `says`，它把焦点从钮上移过来，按住回车不会接着交。编辑看过
 * 缘由再点的，照换过以后的书库算。`not` 是没有做什么、接着怎么办，`swapped` 是说过换了书库、现在照的不是
 * 打开时的那个了。
 */
export function useSameLibrary(
  not = "AI 没有开始。填的都还在，看看现在的样子，要做就再点一次。",
): {
  same: () => boolean;
  why: string;
  says: ComponentChildren;
  swapped: boolean;
} {
  const app = useApp();
  const seen = useRef<number>(undefined);
  seen.current ??= libraryOf(app);
  const [opened] = useState(seen.current);
  const [why, setWhy] = useState("");
  const [times, setTimes] = useState(0);
  const same = (): boolean => {
    const moved = movedSince(app, seen.current!);
    seen.current = libraryOf(app);
    setWhy(moved && `${moved}，${not}`);
    setTimes((now) => now + 1);
    return !moved;
  };
  const says = why && <Moved key={times} why={why} />;
  return { same, why, says, swapped: seen.current !== opened };
}

function Moved({ why }: { why: string }) {
  const place = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => place.current!.focus(), []);
  return (
    <p ref={place} role="alert" tabIndex={-1}>
      {why}
    </p>
  );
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

/** 这几样一共变过几次，只加不减：变回来也是又变了一次。空着的是正在读、还没有，不算变。 */
export function useTurns(parts: readonly (string | undefined)[]): number {
  const last = useRef<(string | undefined)[]>([]);
  const turns = useRef(0);
  const changed = parts.some((part, nth) => {
    const before = last.current[nth];
    return part !== undefined && before !== undefined && part !== before;
  });
  if (changed) turns.current += 1;
  last.current = parts.map((part, nth) => part ?? last.current[nth]);
  return turns.current;
}

/**
 * 编辑眼前的这一份，两种勾（同意重发、知道里面有从备份恢复的）都是给它打的，什么时候作废只在这里定。
 * `parts` 是照着定的几样：编辑自己选的，和读到的。有一样变了、换过书库、同样的一件或者带着其中一次外发的
 * 交出去过一笔，就是另一份了，勾要重新打，变回来也不算原来那一份。
 */
export function useLook(
  {
    job,
    manuscript,
    attempts,
  }: {
    job: string;
    manuscript: ManuscriptId;
    attempts: readonly AttemptId[];
  },
  parts: readonly (string | undefined)[],
): string {
  const library = libraryOf(useApp());
  const handed = useStarts().handed(job, manuscript, attempts);
  return `${library} ${handed} ${useTurns(parts)}`;
}

/** 一个勾。`look` 是眼前这一份，见 `useLook`。 */
export function useAgreed(
  look: string,
): [agreed: boolean, agree: (yes: boolean) => void] {
  const [to, setTo] = useState<string>();
  return [to === look, (yes) => setTo(yes ? look : undefined)];
}

/** “不查了”。先说清楚是哪一件、可能花两份钱，编辑认了才算。 */
export function Drop({ start }: { start: Start }) {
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
      {start.risk}
      <button type="button" onClick={() => start.drop()}>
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
          <Drop start={start} />
        </>
      )}
    </p>
  );
}
