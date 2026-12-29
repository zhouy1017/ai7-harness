import type { ActData } from "../generated/ActData";
import type { Operation } from "../generated/Operation";
import type { OperationId } from "../generated/OperationId";
import type { OperationReport } from "../generated/OperationReport";
import type { SystemStatus } from "../generated/SystemStatus";
import type { ServiceClient } from "../transport/client";
import { Store } from "./store";

/** 编辑点过“知道了”的，刷新页面也不再出来。 */
const SEEN = "ai7.seen-operations";

export interface Shown extends OperationReport {
  /** 是页面刷新以前要的，回话没有人收了，由外框来说结果。办成的结果在 `result` 里。 */
  late: boolean;
  /** 结束了，可服务只留最近几件的结果，这一件的已经不在了，再也取不到。 */
  lost?: boolean;
  /**
   * 外框替那一页办好、刚交过来的结果，不是刷新以前的。`result` 后来可能换成状态里补来的另一份，
   * 要比一比才知道是不是它。
   */
  handed?: ActData | undefined;
  /** 最近一次有动静，`performance.now()`。 */
  movedAt: number;
}

/** 结束了、结果还没取到的，隔多久再取一次。 */
const AGAIN_MS = 1000;

/** 换库的两件事。做完服务会重启，结果要留着。 */
const SWAPS = ["backup.restore", "merge.apply"];

/** 服务里的长操作：正在做的、刚结束的。进展靠通知，刷新页面和漏了通知以后从状态里补。 */
export class Operations {
  readonly all = new Store<Shown[]>([]);
  /** 本机的数据怎么样、有几本书没列出来。跟着状态一起读来。 */
  readonly system = new Store<
    Pick<SystemStatus, "data" | "unlisted"> | undefined
  >(undefined);
  /** 换过服务进程以后，它说准了数据怎么样没有。没说准以前，换库成没成不算数。 */
  readonly judged = new Store(true);
  readonly #client: ServiceClient;
  /** 页面打开以后，状态读成过没有。 */
  #read = false;
  /** 知道结束了、状态里还没说到的：结果要从状态里取，没取到就再读。 */
  readonly #owed = new Set<OperationId>();
  #soon: ReturnType<typeof setTimeout> | undefined;
  #seen = new Set<string>(
    JSON.parse(sessionStorage.getItem(SEEN) ?? "[]") as string[],
  );

  /** `swapped` 是刚有一件换库的事结束了。 */
  constructor(
    client: ServiceClient,
    private readonly swapped: () => void = () => {},
  ) {
    this.#client = client;
  }

  /**
   * 从状态里补齐。页面打开以后头一次读成的，里头这个页面没有要过的，是刷新以前要的，回话没有人收。
   * 没有读成就算了：外框隔一会儿还会再来。
   */
  async sync(): Promise<void> {
    const status = await this.#client
      .read({ name: "system.status" })
      .catch(() => undefined);
    if (status) {
      const { data, unlisted } = status.value;
      this.system.set({ data, unlisted });
    }
    const first = !this.#read;
    this.#read ||= !!status;
    // 状态里说它结束了，或者已经没有它了，就不用再取。
    if (status) this.#owed.clear();
    for (const { operation, result } of status?.value.operations ?? []) {
      const ours = this.#client.acted.has(operation.kind.name);
      this.#take(operation, { result, first: first && !ours });
      // 答复在路上的时候才结束的：这一份里还没有结果。
      const now = this.#find(operation);
      if (operation.status.state !== "ended" && now && isOwed(now)) {
        this.#owed.add(operation.id);
      }
    }
    if (status) this.#lose(status.value.operations);
    if (status && status.value.data !== "preparing") this.judged.set(true);
    this.#askAgain();
  }

  /**
   * 状态里已经没有了的，结果取不到了。只看刷新以前要的：它们比哪一次读状态都早，不在就是被挤掉了，
   * 不是这一份状态太旧。
   */
  #lose(listed: OperationReport[]): void {
    const still = new Set(listed.map(({ operation }) => operation.id));
    const gone = ({ operation: { id, status }, late, result }: Shown) =>
      late && !result && status.state === "ended" && !still.has(id);
    if (!this.all.value.some((one) => gone(one) && !one.lost)) return;
    this.all.set(
      this.all.value.map((one) => (gone(one) ? { ...one, lost: true } : one)),
    );
  }

  /** 还有结果没取到的，隔一会儿再读一次状态。只读，不会再办一遍。断开了就不读，那些都没有了。 */
  #askAgain(): void {
    clearTimeout(this.#soon);
    if (this.#owed.size === 0) return;
    this.#soon = setTimeout(() => {
      if (this.#client.link.state === "ready") void this.sync();
    }, AGAIN_MS);
  }

  /** 通知来的进展。 */
  told(operation: Operation): void {
    this.#take(operation);
    const { state } = operation.status;
    if (state !== "ended") return;
    const { name } = operation.kind;
    if (SWAPS.includes(name)) this.swapped();
    // 通知里不带结果。没有人等着回话的，再从状态里取；备份要看结果才知道写没写。
    const now = this.#find(operation);
    if (now && isOwed(now)) {
      this.#owed.add(operation.id);
      void this.sync();
    }
  }

  /** 换了一个服务进程，上一个里的都没有了。刚做完的恢复、合并，结果还要给编辑看。 */
  restarted(): void {
    this.judged.set(false);
    this.#owed.clear();
    clearTimeout(this.#soon);
    this.all.set(
      this.all.value.filter(
        ({ operation: { kind, status } }) =>
          SWAPS.includes(kind.name) && status.state === "ended",
      ),
    );
  }

  cancel(id: OperationId): void {
    void this.#client.cancel({ kind: "operation", id });
  }

  /**
   * 外框替那一页办的事，办成了，把结果交过去。那一页没有在等回话，
   * 就和页面刷新以后一样，从长操作里取。
   */
  hand(result: ActData): void {
    this.all.set(
      this.all.value.map((one) =>
        one.operation.kind.name === result.name && isLive(one)
          ? { ...one, result, late: true, handed: result }
          : one,
      ),
    );
  }

  /** 正在读的、读好了还没有确认的那份稿件。导完、放弃了就没有。 */
  get importing(): Shown[] {
    return this.all.value.filter(
      (one) => one.operation.kind.name === "import.open" && isLive(one),
    );
  }

  /** 编辑看过了，收起来。 */
  dismiss(id: OperationId): void {
    this.#seen.add(id);
    sessionStorage.setItem(SEEN, JSON.stringify([...this.#seen]));
    this.all.set(this.all.value.filter((one) => one.operation.id !== id));
  }

  #find({ id }: Operation): Shown | undefined {
    return this.all.value.find((one) => one.operation.id === id);
  }

  #take(
    operation: Operation,
    status?: { result: OperationReport["result"]; first: boolean },
  ): void {
    if (this.#seen.has(operation.id)) return;
    const before = this.#find(operation);
    // 状态是另一路回来的，可能比刚收到的通知还旧。
    const moved = !before || !status || isNewer(operation, before.operation);
    const shown: Shown = {
      handed: before?.handed,
      operation: moved ? operation : before.operation,
      result: status?.result ?? before?.result ?? null,
      late: before?.late || !!status?.first,
      movedAt: moved ? performance.now() : before.movedAt,
    };
    this.all.set(
      before
        ? this.all.value.map((one) => (one === before ? shown : one))
        : [...this.all.value, shown],
    );
  }
}

/** 还在做，或者做成了。 */
function isLive({ operation: { status } }: Shown): boolean {
  return status.state !== "ended" || status.end.result === "succeeded";
}

/** 结束了，结果要从状态里取：没有人等着回话的，还有备份，要看结果才知道写没写。 */
function isOwed({ operation: { kind, status }, late }: Shown): boolean {
  return status.state === "ended" && (late || kind.name === "backup.write");
}

/** 状态只往前走，进度只增不减。 */
function isNewer(next: Operation, last: Operation): boolean {
  const order = ["running", "cancelling", "ended"];
  const [now, then] = [next, last].map(({ status }) =>
    order.indexOf(status.state),
  );
  if (now !== then) return now! > then!;
  return next.progress.done > last.progress.done;
}
