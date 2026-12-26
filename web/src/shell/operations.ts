import type { ActData } from "../generated/ActData";
import type { Operation } from "../generated/Operation";
import type { OperationId } from "../generated/OperationId";
import type { OperationReport } from "../generated/OperationReport";
import type { ServiceClient } from "../transport/client";
import { Store } from "./store";

/** 编辑点过“知道了”的，刷新页面也不再出来。 */
const SEEN = "ai7.seen-operations";

export interface Shown extends OperationReport {
  /** 是页面刷新以前要的，回话没有人收了，由外框来说结果。办成的结果在 `result` 里。 */
  late: boolean;
  /** 最近一次有动静，`performance.now()`。 */
  movedAt: number;
}

/** 服务里的长操作：正在做的、刚结束的。进展靠通知，刷新页面和漏了通知以后从状态里补。 */
export class Operations {
  readonly all = new Store<Shown[]>([]);
  readonly #client: ServiceClient;
  #seen = new Set<string>(
    JSON.parse(sessionStorage.getItem(SEEN) ?? "[]") as string[],
  );

  constructor(client: ServiceClient) {
    this.#client = client;
  }

  /**
   * 从状态里补齐。`first` 是页面刚打开：这时已经在的，都不是这个页面要的。
   * 没有读成就算了：下次接上还会再来。
   */
  async sync(first = false): Promise<void> {
    const status = await this.#client
      .read({ name: "system.status" })
      .catch(() => undefined);
    for (const { operation, result } of status?.value.operations ?? []) {
      this.#take(operation, { result, first });
    }
  }

  /** 通知来的进展。 */
  told(operation: Operation): void {
    this.#take(operation);
    const { state } = operation.status;
    // 通知里不带结果。没有人等着回话的，再从状态里取。
    if (state === "ended" && this.#find(operation)?.late) void this.sync();
  }

  /** 换了一个服务进程，上一个里的都没有了。 */
  restarted(): void {
    this.all.set([]);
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
          ? { ...one, result, late: true }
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

/** 状态只往前走，进度只增不减。 */
function isNewer(next: Operation, last: Operation): boolean {
  const order = ["running", "cancelling", "ended"];
  const [now, then] = [next, last].map(({ status }) =>
    order.indexOf(status.state),
  );
  if (now !== then) return now! > then!;
  return next.progress.done > last.progress.done;
}
