// 只在页面里跑的假服务：照协议答复，还能照吩咐变慢、断开、说依据过期、发通知。
// 各页的测试都可以用它，页面见 `tests/support/app.html`。不进产品。

import type { ActData } from "../../src/generated/ActData";
import type { ActOp } from "../../src/generated/ActOp";
import type { Area } from "../../src/generated/Area";
import type { BookSummary } from "../../src/generated/BookSummary";
import type { Call } from "../../src/generated/Call";
import type { ClientMessage } from "../../src/generated/ClientMessage";
import type { CommitEdit } from "../../src/generated/CommitEdit";
import { HEADER_BYTES, PROTOCOL_VERSION } from "../../src/generated/constants";
import type { EventBody } from "../../src/generated/EventBody";
import type { Operation } from "../../src/generated/Operation";
import type { OperationId } from "../../src/generated/OperationId";
import type { OperationReport } from "../../src/generated/OperationReport";
import type { Outcome } from "../../src/generated/Outcome";
import type { Paragraph } from "../../src/generated/Paragraph";
import type { PartitionVersion } from "../../src/generated/PartitionVersion";
import type { ReadData } from "../../src/generated/ReadData";
import type { ReadOp } from "../../src/generated/ReadOp";
import type { ServerMessage } from "../../src/generated/ServerMessage";
import type { ServiceError } from "../../src/generated/ServiceError";
import type { SystemStatus } from "../../src/generated/SystemStatus";
import type { WriteId } from "../../src/generated/WriteId";
import type { WriteOp } from "../../src/generated/WriteOp";
import type { WriteReceipt } from "../../src/generated/WriteReceipt";
import { encodeFrame, ServiceFailure } from "../../src/transport/frame";
import type { Host, Picked } from "../../src/transport/host";

type Op = ReadOp | WriteOp | ActOp;
type Name = Op["name"];
type Params<N extends Name> =
  Extract<Op, { name: N }> extends { params: infer P } ? P : undefined;
type Value<N extends Name> =
  Extract<ReadData | ActData, { name: N }> extends { value: infer V }
    ? V
    : void;
type Request = Extract<ClientMessage, { type: "request" }>;
/** 照着答。要答成失败，就抛 `failure(…)`。 */
type Answer<N extends Name> = (params: Params<N>) => Value<N>;

const PAGE_SIZE = 200;

export interface FakeBook {
  summary: BookSummary;
  paragraphs: Paragraph[];
}

/** 一本自拟的书。 */
export function madeUpBook(
  id: string,
  title: string,
  texts: string[],
): FakeBook {
  return {
    summary: {
      id: id as never,
      manuscript: `${id}-manuscript` as never,
      info: { title, number: null, series: null, volume: null, stage: null },
      series_name: null,
      authors: ["样例作者"],
      editors: [],
      characters: null,
      paragraphs: texts.length,
      round: null,
      touched_at: 0,
    },
    paragraphs: texts.map((text, index) => ({
      id: `${id}-p${index}` as never,
      text,
      level: 0,
      chapter: null,
      anchors: [],
      cell: null,
    })),
  };
}

type Why = ServiceError extends infer E
  ? E extends { code: infer C; reason: infer R }
    ? { code: C; reason: R }
    : never
  : never;

/** 一条失败。下一步和能不能重试，照要测的情形给。 */
export function failure(
  why: Why,
  rest: Partial<Pick<ServiceError, "next" | "retryable" | "scope">> = {},
): ServiceFailure {
  return new ServiceFailure({
    next: "dismiss",
    retryable: false,
    scope: "request",
    ...why,
    ...rest,
  });
}

/**
 * 服务没了，没答的请求真的壳怎么答：读的没有做；写的、办的说不准，不能说成没有做。
 * 照 `crates/ai7-protocol/src/write.rs` 的 `interrupted_act` 和 `interrupted_write` 写，两边要一样。
 */
function unanswered(call: Call): ServiceFailure {
  if (call.mode === "read") {
    return failure(
      { code: "SERVICE_INTERRUPTED", reason: { kind: "nothing_written" } },
      { next: "reconnect", retryable: true, scope: "service" },
    );
  }
  if (call.mode === "write") {
    return failure(
      { code: "OUTCOME_UNKNOWN", reason: { kind: "no_receipt" } },
      { next: "check_result", retryable: true },
    );
  }
  switch (call.op.name) {
    case "credential.write":
    case "credential.replace":
    case "credential.delete":
      return failure(
        { code: "CREDENTIAL_FAILED", reason: { kind: "unconfirmed" } },
        { next: "check_status" },
      );
    case "legacy.import":
      return failure(
        { code: "OUTCOME_UNKNOWN", reason: { kind: "import_unfinished" } },
        { next: "retry", retryable: true },
      );
    default:
      return failure(
        { code: "OUTCOME_UNKNOWN", reason: { kind: "unanswered" } },
        { next: "check_status" },
      );
  }
}

export class FakeService implements Host {
  /** 收到过的请求，按先后。 */
  readonly calls: Call[] = [];
  readonly cancelled: Extract<ClientMessage, { type: "cancel" }>["target"][] =
    [];
  readonly closeAnswers: boolean[] = [];
  readonly copies: string[] = [];
  /** 本机的数据怎么样、有几本书没列出来。要测别的情形就改它。 */
  data: Pick<SystemStatus, "data" | "unlisted"> = {
    data: "ready",
    unlisted: null,
  };
  /** 写成过的，各是什么回执。 */
  readonly receipts = new Map<WriteId, WriteReceipt>();
  /** 每次答复都晚这么久。 */
  delay = 5;
  /** 编辑在系统对话框里选的。空着就是取消了。 */
  picked: Picked | undefined;
  readonly #answers = new Map<Name, (params: never) => unknown>();
  readonly #held = new Map<Name, { answered: boolean }>();
  /** 收到了还没答的，和已经定下来的答复。 */
  readonly #waiting = new Map<Request, Outcome | undefined>();
  readonly #versions = new Map<string, number>();
  readonly #operations: OperationReport[] = [];
  #onFrame: (frame: Uint8Array) => void = () => {};
  #onCloseAsked = (): void => {};
  #connections = 0;
  #seq = 0;

  constructor(readonly books: FakeBook[]) {
    this.on("system.status", () => ({
      service_version: "0.0.0",
      library_format: 1,
      ...this.data,
      operations: [...this.#operations],
    }));
    this.on("library.books", () => ({
      items: this.books.map(({ summary }) => summary),
      unreadable: [],
      next: null,
    }));
    this.on("manuscript.paragraphs", ({ manuscript, part, skip }) => {
      // 自拟的书没有注。
      const { paragraphs } =
        part === "body" ? this.#find(manuscript) : { paragraphs: [] };
      return {
        total: paragraphs.length,
        paragraphs: paragraphs.slice(skip, skip + PAGE_SIZE),
      };
    });
    this.on("manuscript.commit_edit", (edit) => this.#commit(edit));
  }

  /** 这个操作以后这样答。没有吩咐过的，和服务里还没做的一样，答“尚未实现”。 */
  on<N extends Name>(name: N, answer: Answer<N>): void {
    this.#answers.set(name, answer as (params: never) => unknown);
  }

  /**
   * 这个操作先收着不答，直到 `release`。`answered` 是收到时就做完了，只是答复还在路上：
   * 读到的是那一刻的样子，写的也已经写下。
   */
  hold(name: Name, { answered = false } = {}): void {
    this.#held.set(name, { answered });
  }

  release(name: Name): void {
    this.#held.delete(name);
    for (const request of this.#waiting.keys()) {
      if (request.call.op.name === name) this.#respond(request);
    }
  }

  /** 服务没了，马上又起一个新的。没答的，照真的壳那样答。 */
  disconnect(): void {
    for (const { id, call } of this.#waiting.keys()) {
      const { error } = unanswered(call);
      this.#send({
        type: "response",
        id,
        outcome: { status: "failed", error },
      });
    }
    this.#waiting.clear();
    this.#operations.length = 0;
    const onFrame = this.#onFrame;
    setTimeout(() => onFrame(new Uint8Array()), this.delay);
  }

  /** 别处改了这个分区。默认也通知页面。 */
  change(area: Area, book: string | null, tell = true): PartitionVersion {
    const partition = book === null ? area : `${book}/${area}`;
    const version = this.version(area, book) + 1;
    this.#versions.set(partition, version);
    const changed = { book: book as never, area, version: version as never };
    if (tell) this.event({ kind: "data_changed", value: changed });
    return changed;
  }

  version(area: Area, book: string | null): number {
    return this.#versions.get(book === null ? area : `${book}/${area}`) ?? 1;
  }

  /** 发一条通知。`lost` 是在它前面丢了几条，`epoch` 可以冒充上一个服务进程。 */
  event(body: EventBody, { lost = 0, epoch = this.epoch } = {}): void {
    this.#seq += lost + 1;
    this.#send({ type: "event", epoch: epoch as never, seq: this.#seq, body });
  }

  get epoch(): string {
    return `epoch-${this.#connections}`;
  }

  /** 一个长操作有了变化：记进状态，也通知页面。 */
  operation(
    id: string,
    change: Partial<Omit<Operation, "id">>,
    result: ActData | null = null,
  ): void {
    const at = this.#operations.findIndex((one) => one.operation.id === id);
    const operation: Operation = {
      kind: { name: "import.open" },
      progress: { done: 0, total: null },
      status: { state: "running" },
      ...this.#operations[at]?.operation,
      ...change,
      id: id as OperationId,
    };
    const report = { operation, result };
    if (at < 0) this.#operations.push(report);
    else this.#operations[at] = report;
    this.event({ kind: "operation", value: operation });
  }

  askToClose(): void {
    this.#onCloseAsked();
  }

  async connect(
    onFrame: (frame: Uint8Array) => void,
    onCloseAsked: () => void,
  ): Promise<void> {
    this.#onFrame = onFrame;
    this.#onCloseAsked = onCloseAsked;
    this.#connections += 1;
    this.#seq = 0;
    this.#send({
      type: "welcome",
      protocol: PROTOCOL_VERSION,
      service_version: "0.0.0",
      epoch: this.epoch as never,
    });
  }

  async send(frame: Uint8Array): Promise<void> {
    const message = JSON.parse(
      new TextDecoder().decode(frame.subarray(HEADER_BYTES)),
    ) as ClientMessage;
    if (message.type === "cancel") this.cancelled.push(message.target);
    if (message.type !== "request") return;
    this.calls.push(message.call);
    const held = this.#held.get(message.call.op.name);
    // 照样拷一份：答复里的段落，后来可能又被改了。
    const done = held?.answered && structuredClone(this.#outcome(message.call));
    this.#waiting.set(message, done || undefined);
    if (!held) this.#respond(message);
  }

  async saveCopy(_name: string, text: string): Promise<boolean> {
    this.copies.push(text);
    return true;
  }

  pickFile = async () => this.picked;
  pickSave = async () => this.picked;

  async answerClose(close: boolean): Promise<void> {
    this.closeAnswers.push(close);
  }

  #respond(request: Request): void {
    const outcome = this.#waiting.get(request) ?? this.#outcome(request.call);
    this.#waiting.delete(request);
    this.#send({ type: "response", id: request.id, outcome });
  }

  #outcome(call: Call): Outcome {
    try {
      return this.#done(call);
    } catch (caught) {
      if (!(caught instanceof ServiceFailure)) throw caught;
      return { status: "failed", error: caught.error };
    }
  }

  #done(call: Call): Outcome {
    const { name } = call.op;
    const answer = this.#answers.get(name);
    if (!answer) {
      throw failure({ code: "NOT_IMPLEMENTED", reason: { kind: "stub" } });
    }
    const params = "params" in call.op ? call.op.params : undefined;
    if (call.mode === "read") {
      const version = this.#versionFor(call.op) as never;
      if (call.known === version) return { status: "unchanged", version };
      const data = { name, value: answer(params as never) } as ReadData;
      return { status: "read", version, data };
    }
    if (call.mode === "act") {
      const value = answer(params as never);
      return { status: "done", data: { name, value } as ActData };
    }
    // 同一次写入重发，不再做一遍，答原来那份回执：这中间别处又改过的，回执里没有，页面自己去补。
    const before = this.receipts.get(call.write_id);
    if (before) return { status: "written", receipt: before };
    answer(params as never);
    const changed: PartitionVersion[] = [];
    if (call.op.name === "manuscript.commit_edit") {
      const { id } = this.#find(call.op.params.manuscript).summary;
      const version = this.version("text", id) as never;
      changed.push({ book: id, area: "text", version });
    }
    const receipt = { write_id: call.write_id, changed };
    this.written(receipt);
    return { status: "written", receipt };
  }

  /** 写成了一次，记下回执。页面刷新以后还要认得的，在这里存。 */
  protected written(receipt: WriteReceipt): void {
    this.receipts.set(receipt.write_id, receipt);
  }

  #versionFor(op: ReadOp): number {
    if (op.name === "library.books") return this.version("catalog", null);
    if (op.name === "manuscript.paragraphs") {
      const { summary } = this.#find(op.params.manuscript);
      return this.version("text", summary.id);
    }
    // 状态每次都算变了。
    return op.name === "system.status" ? this.calls.length : 1;
  }

  #commit({ manuscript, base, changes }: CommitEdit): void {
    const { summary, paragraphs } = this.#find(manuscript);
    const current = this.version("text", summary.id) as never;
    if (base !== current) {
      throw failure(
        {
          code: "EDIT_STALE",
          reason: { kind: "text_changed", base, current },
        },
        { next: "refresh_compare", scope: "window" },
      );
    }
    for (const change of changes) {
      if (change.kind !== "text") continue;
      const one = paragraphs.find(({ id }) => id === change.paragraph)!;
      const { start, end, text } = change;
      one.text = one.text.slice(0, start) + text + one.text.slice(end);
    }
    this.change("text", summary.id, false);
  }

  #find(manuscript: string): FakeBook {
    return this.books.find((one) => one.summary.manuscript === manuscript)!;
  }

  #send(message: ServerMessage): void {
    // 分帧的格式两个方向一样。
    const frame = encodeFrame(message as unknown as ClientMessage);
    const onFrame = this.#onFrame;
    setTimeout(() => onFrame(frame), this.delay);
  }
}
