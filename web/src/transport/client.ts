import type { ActData } from "../generated/ActData";
import type { ActOp } from "../generated/ActOp";
import type { Call } from "../generated/Call";
import type { CancelTarget } from "../generated/CancelTarget";
import type { DataVersion } from "../generated/DataVersion";
import type { EventBody } from "../generated/EventBody";
import type { Operation } from "../generated/Operation";
import type { Outcome } from "../generated/Outcome";
import type { PartitionVersion } from "../generated/PartitionVersion";
import type { ReadData } from "../generated/ReadData";
import type { ReadOp } from "../generated/ReadOp";
import type { RequestId } from "../generated/RequestId";
import type { ServerMessage } from "../generated/ServerMessage";
import type { ServiceEpoch } from "../generated/ServiceEpoch";
import type { ServiceError } from "../generated/ServiceError";
import type { TaskSummary } from "../generated/TaskSummary";
import type { WriteId } from "../generated/WriteId";
import type { WriteOp } from "../generated/WriteOp";
import type { WriteReceipt } from "../generated/WriteReceipt";
import { encodeFrame, FrameDecoder, ServiceFailure } from "./frame";
import { type Dropped, toFailure, type Host } from "./host";
import { randomId } from "./id";

/** 每个请求的时限。初值，由 R0 实测校准（ADR 0005 第 13 条）。 */
const READ_LIMIT_MS = 10_000;
const WRITE_LIMIT_MS = 10_000;
/** 办事没有时限，服务不看这个数：要停就取消。 */
const NO_LIMIT = 0;

export type Link =
  | { state: "connecting" }
  | { state: "ready"; epoch: ServiceEpoch }
  /** 服务断了，正在重新接。 */
  | { state: "interrupted" }
  /** 不会再自己接上。 */
  | { state: "stopped"; error: ServiceError };

export interface ClientEvents {
  onLink(link: Link): void;
  /** 某个分区变了。 */
  onChanged(partition: PartitionVersion): void;
  /** 漏了通知，手里的数据可能都旧了。 */
  onMissed(): void;
  /** 服务里的长操作有了进展或者结束了，比如换新格式、异常退出后的核对。 */
  onOperation(operation: Operation): void;
  /** 一个任务走到了这一步。做得快的时候一秒几条。 */
  onTask(task: TaskSummary): void;
  onCloseAsked(): void;
  /** 服务收下了一次写。 */
  onWritten(op: WriteOp): void;
  /** 编辑拖了东西进窗口。 */
  onDropped(dropped: Dropped): void;
}

export type ReadResult<Name extends ReadData["name"]> = Extract<
  ReadData,
  { name: Name }
>["value"];

/** 办成以后带回来的。有的操作没有。 */
export type ActResult<Name extends ActData["name"]> =
  Extract<ActData, { name: Name }> extends { value: infer Value }
    ? Value
    : undefined;

/** 前端和服务说话的唯一出口。出错一律抛 `ServiceFailure`。 */
export class ServiceClient {
  readonly #host: Host;
  readonly #events: ClientEvents;
  readonly #waiting = new Map<RequestId, (outcome: Outcome) => void>();
  /** 这个页面打开以后办过哪几样事。不在里头的长操作，是页面刷新以前要的。 */
  readonly acted = new Set<string>();
  #link: Link = { state: "connecting" };
  #lastSeq: number | undefined;

  constructor(host: Host, events: ClientEvents) {
    this.#host = host;
    this.#events = events;
    void this.#connect();
  }

  get link(): Link {
    return this.#link;
  }

  /** 读一次。带上手里的版本 `known`，没变就返回 `undefined`，不重传。 */
  async read<Name extends ReadData["name"]>(
    op: Extract<ReadOp, { name: Name }>,
    known?: DataVersion,
  ): Promise<{ value: ReadResult<Name>; version: DataVersion } | undefined> {
    const call: Call = { mode: "read", op };
    if (known !== undefined) call.known = known;
    const outcome = await this.#call(call, READ_LIMIT_MS);
    if (outcome.status === "unchanged") return undefined;
    if (outcome.status !== "read" || outcome.data.name !== op.name) {
      throw toFailure("应答对不上请求");
    }
    const value = outcome.data.value as ReadResult<Name>;
    return { value, version: outcome.version };
  }

  /** 写一次。同一次写入重发时，`id` 和 `op` 都不变。 */
  async write(op: WriteOp, id: WriteId): Promise<WriteReceipt> {
    const outcome = await this.#call(
      { mode: "write", op, write_id: id },
      WRITE_LIMIT_MS,
    );
    if (outcome.status !== "written") throw toFailure("应答对不上请求");
    this.#events.onWritten(op);
    return outcome.receipt;
  }

  /**
   * 办一件事：备份、导入、导出、密钥。办完才回来，可能要几分钟，进度走 `onOperation`。
   *
   * 页面刷新以后回话就没有人收了，那时从 `system.status` 的长操作里看结果。
   */
  async act<Name extends ActOp["name"]>(
    op: Extract<ActOp, { name: Name }>,
  ): Promise<ActResult<Name>> {
    this.acted.add(op.name);
    const outcome = await this.#call({ mode: "act", op }, NO_LIMIT);
    if (outcome.status !== "done" || outcome.data.name !== op.name) {
      throw toFailure("应答对不上请求");
    }
    const { data } = outcome;
    return ("value" in data ? data.value : undefined) as ActResult<Name>;
  }

  /** 叫停。停下没有，看那个请求的应答或者那个长操作的终态。 */
  async cancel(target: CancelTarget): Promise<void> {
    try {
      await this.#host.send(encodeFrame({ type: "cancel", target }));
    } catch {
      // 服务已经没了，那件事也就停了。
    }
  }

  async #call(
    call: Call,
    limit: number,
  ): Promise<Exclude<Outcome, { status: "failed" }>> {
    const id = randomId<RequestId>();
    const frame = encodeFrame({ type: "request", id, timeout_ms: limit, call });
    const answered = new Promise<Outcome>((resolve) =>
      this.#waiting.set(id, resolve),
    );
    try {
      await this.#host.send(frame);
      const outcome = await answered;
      if (outcome.status === "failed") throw new ServiceFailure(outcome.error);
      return outcome;
    } catch (caught) {
      throw toFailure(caught);
    } finally {
      this.#waiting.delete(id);
    }
  }

  async #connect(): Promise<void> {
    const decoder = new FrameDecoder();
    let alive = true;
    const onFrame = (frame: Uint8Array) => {
      if (!alive) return;
      if (frame.length === 0) {
        alive = false;
        this.#setLink({ state: "interrupted" });
        void this.#connect();
        return;
      }
      try {
        decoder.push(frame);
        for (let one = decoder.next(); one; one = decoder.next()) {
          this.#receive(one);
        }
      } catch (caught) {
        alive = false;
        this.#stop(caught);
      }
    };
    try {
      await this.#host.connect(
        onFrame,
        () => this.#events.onCloseAsked(),
        (dropped) => this.#events.onDropped(dropped),
      );
    } catch (caught) {
      alive = false;
      this.#stop(caught);
    }
  }

  #receive(message: ServerMessage): void {
    switch (message.type) {
      case "welcome":
        this.#lastSeq = undefined;
        this.#setLink({ state: "ready", epoch: message.epoch });
        break;
      case "refused":
        throw new ServiceFailure(message.error);
      case "response":
        this.#waiting.get(message.id)?.(message.outcome);
        break;
      case "event": {
        // 上一个服务进程的通知，作废。
        if (this.#link.state !== "ready") return;
        if (message.epoch !== this.#link.epoch) return;
        const missed =
          this.#lastSeq !== undefined && message.seq !== this.#lastSeq + 1;
        this.#lastSeq = message.seq;
        if (missed) this.#events.onMissed();
        this.#told(message.body);
        break;
      }
      case "pong":
        break;
    }
  }

  #told(body: EventBody): void {
    switch (body.kind) {
      case "data_changed":
        return this.#events.onChanged(body.value);
      case "operation":
        return this.#events.onOperation(body.value);
      case "task":
        return this.#events.onTask(body.value);
    }
  }

  #stop(caught: unknown): void {
    this.#setLink({ state: "stopped", error: toFailure(caught).error });
  }

  #setLink(link: Link): void {
    this.#link = link;
    this.#events.onLink(link);
  }
}
