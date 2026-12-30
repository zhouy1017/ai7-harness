import type { DataVersion } from "../../generated/DataVersion";
import type { ParagraphId } from "../../generated/ParagraphId";
import type { ReadOp } from "../../generated/ReadOp";
import type { RestoreBasis } from "../../generated/RestoreBasis";
import type { RestoreId } from "../../generated/RestoreId";
import type { Round } from "../../generated/Round";
import type { Version } from "../../generated/Version";
import type { VersionId } from "../../generated/VersionId";
import type { VersionSide } from "../../generated/VersionSide";
import type { WriteOp } from "../../generated/WriteOp";
import type { WriteReceipt } from "../../generated/WriteReceipt";
import { errorNotice } from "../../shell/nextStep";
import { Store } from "../../shell/store";
import { toFailure } from "../../transport/host";
import { randomId } from "../../transport/id";
import type { Session, Step } from "../manuscript/session";

/** 拿来比的一边，和它叫什么。`at` 是哪个时候的，旧的在前；现在的稿子最晚。 */
export interface Side {
  side: VersionSide;
  name: string;
  at: number;
}

/** 正盖着稿件的是什么。 */
export type Looking =
  | {
      what: "version";
      version: Version;
      /** 现在这一稿的才能恢复。以前的稿次只能看和比较。 */
      restorable: boolean;
      /** 正读着的那一段，后面跟着它前面的几段：旧版里可能还没有这一段。 */
      near: readonly ParagraphId[];
    }
  | { what: "compare"; old: Side; now: Side };

/** 正等编辑确认的一件事。三件都会换掉正文。 */
export type Asking =
  | { what: "restore"; version: Version }
  | { what: "return"; restore: RestoreId }
  | { what: "remove"; round: Round };

export const NOW: Side = {
  side: { at: "now" },
  name: "现在的稿子",
  at: Infinity,
};

export const sideOf = ({ id, name, created_at }: Version): Side => ({
  side: { at: "version", version: id },
  name,
  at: created_at,
});

/** 等手头的字存好，最多等这么久。 */
const SETTLE_MS = 5_000;

const UNSAVED =
  "手头还有字没有存好，所以先没有做，稿件没有变。等右上角写着“已保存”，再来一次。";

/** 没有做成，是哪件事没有做。 */
const NOT_DONE: Record<Asking["what"], string> = {
  restore: "没有恢复",
  return: "没有返回",
  remove: "没有删除",
};

/** 正在做的时候点关闭，跟编辑怎么叫这一步。 */
const STEP: Record<Asking["what"], string> = {
  restore: "恢复版本",
  return: "返回到恢复以前",
  remove: "删除稿次",
};

const known = new WeakMap<Session, Versions>();

/** 这部稿件的稿次与版本。跟着稿件走：右栏换成别的、收起来，正看着的旧版都还在。 */
export function versionsOf(session: Session): Versions {
  let one = known.get(session);
  if (!one) known.set(session, (one = new Versions(session)));
  return one;
}

export class Versions {
  readonly looking = new Store<Looking | undefined>(undefined);
  readonly asking = new Store<Asking | undefined>(undefined);
  /** 勾上要比较的，最多两边。 */
  readonly picked = new Store<readonly Side[]>([]);
  /** 正在存、正在恢复。这时什么都不再接。 */
  readonly busy = new Store(false);
  readonly problem = new Store<string | undefined>(undefined);

  constructor(readonly session: Session) {}

  get manuscript() {
    return this.session.book.value.manuscript;
  }

  /** 回到现在。稿件页自己把位置和光标放回原处。 */
  leave(): void {
    this.looking.set(undefined);
    this.session.cover.set(undefined);
  }

  /** 不做了。 */
  cancel(): void {
    if (this.busy.value) return;
    this.asking.set(undefined);
    this.problem.set(undefined);
  }

  /**
   * 起名存一版。`base` 是看到的那份版本清单是第几版。存下了返回真。
   *
   * 排在手头的字后面，存下的就是编辑眼前的样子。
   */
  async save(name: string, base: DataVersion): Promise<boolean> {
    return this.#alone(async () => {
      const { session, manuscript } = this;
      const params = { manuscript, base, version: randomId<VersionId>(), name };
      try {
        const step = session.begin("存版本", { of: `存版本 ${name}` });
        const receipt = await this.#perform(step, async () => ({
          name: "versions.save",
          params: { ...params, text: session.version!, note: null },
        }));
        if (!receipt) this.problem.set(UNSAVED);
        return !!receipt;
      } catch (caught) {
        const { error } = toFailure(caught);
        this.problem.set(
          error.code === "EDIT_STALE"
            ? "稿件或者版本刚刚又变过，这一版没有存下。看看手头的字存好没有，再存一次。"
            : errorNotice(error, {}).text,
        );
        return false;
      }
    });
  }

  /** 请编辑确认。预览要照存好的字算，所以先等手头的字存好。 */
  async ask(asking: Asking): Promise<void> {
    await this.#alone(async () => {
      this.asking.set(undefined);
      this.session.side.set("versions");
      if (await this.#settled()) this.asking.set(asking);
    });
  }

  /**
   * 编辑点了确认。`basis` 是他看到的那份预览的依据：有一样变了，服务就不做，这里重算一遍再问。
   * `preview` 是读那份预览的操作，`done` 是做完以后告诉他的话。
   */
  async confirm(
    preview: ReadOp,
    basis: RestoreBasis,
    done: string,
  ): Promise<void> {
    const asking = this.asking.value;
    if (!asking) return;
    await this.#alone(async () => {
      const { session } = this;
      try {
        // 排在手头的字后面。断开了会用原来的写号再来，不会做两遍。
        const op = this.#write(asking, basis);
        const name = STEP[asking.what];
        const step = session.begin(name, { rewrites: true, of: name });
        if (!(await this.#perform(step, async () => op))) {
          this.problem.set(UNSAVED);
          return;
        }
        this.asking.set(undefined);
        this.picked.set([]);
        this.leave();
        // 删掉的是现在这一稿，书名旁的稿次跟着退一稿。
        if (asking.what === "remove") {
          const round = asking.round.number - 1;
          session.book.set({ ...session.book.value, round });
        }
        session.say(done);
      } catch (caught) {
        const { error } = toFailure(caught);
        if (!(await this.#settled())) return;
        if (error.code === "EDIT_STALE") {
          const not = NOT_DONE[asking.what];
          this.problem.set(
            `稿件、批注或者版本刚刚又变过，${not}。下面是重新算的，看过再确认。`,
          );
          session.app.cache.check(preview);
        } else this.problem.set(errorNotice(error, {}).text);
      }
    });
  }

  async #perform(
    step: Step,
    make: () => Promise<WriteOp>,
  ): Promise<WriteReceipt | undefined> {
    let receipt: WriteReceipt | undefined;
    try {
      return (receipt = await this.session.perform(make, { step }));
    } finally {
      this.session.end(step, { refused: !receipt });
    }
  }

  #write(asking: Asking, basis: RestoreBasis): WriteOp {
    const { manuscript } = this;
    switch (asking.what) {
      case "restore": {
        const { id: version } = asking.version;
        const params = { manuscript, restore: randomId<RestoreId>(), version };
        return { name: "versions.restore", params: { ...params, basis } };
      }
      case "return": {
        const { restore: returns } = asking;
        const params = { manuscript, restore: randomId<RestoreId>(), returns };
        return { name: "versions.return", params: { ...params, basis } };
      }
      case "remove": {
        const { id: round } = asking.round;
        const params = { manuscript, round, basis };
        return { name: "versions.remove_round", params };
      }
    }
  }

  async #settled(): Promise<boolean> {
    await this.session.settle(SETTLE_MS);
    if (!this.session.unsaved && this.session.version !== undefined) {
      return true;
    }
    this.problem.set(UNSAVED);
    return false;
  }

  /** 一次只做一件：连点两下，第二下不算。 */
  async #alone<Value>(act: () => Promise<Value>): Promise<Value | false> {
    if (this.busy.value) return false;
    this.busy.set(true);
    this.problem.set(undefined);
    try {
      return await act();
    } finally {
      this.busy.set(false);
    }
  }
}

/** 什么时候。今年的不写年份。`exact`：写到秒，同一分钟里的几次分得开。 */
export function timeOf(seconds: number, exact = false): string {
  const at = new Date(seconds * 1000);
  const year = at.getFullYear() !== new Date().getFullYear();
  return at.toLocaleString("zh-CN", {
    ...(year && { year: "numeric" }),
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    ...(exact && { second: "2-digit" }),
    hour12: false,
  });
}
