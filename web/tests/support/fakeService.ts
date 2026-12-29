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
import { FAILURES, REPLIES } from "../../src/generated/replies";
import type { ServerMessage } from "../../src/generated/ServerMessage";
import type { ServiceError } from "../../src/generated/ServiceError";
import type { SystemStatus } from "../../src/generated/SystemStatus";
import type { TaskSummary } from "../../src/generated/TaskSummary";
import type { WriteId } from "../../src/generated/WriteId";
import type { WriteOp } from "../../src/generated/WriteOp";
import type { WriteReceipt } from "../../src/generated/WriteReceipt";
import { areasOf } from "../../src/shell/cache";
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
/** 动了哪个分区，是哪本书的。空的是本社那一份。 */
type Touched = readonly [area: Area, book: string | null];

/** 契约里有样例应答的操作，和它的哪一份。 */
type Sample = (typeof REPLIES)[number];
type Which<N extends Name> = Extract<Sample, { data: { name: N } }>["which"];
type Refusal = (typeof FAILURES)[number];

const PAGE_SIZE = 200;
/** 只有本社一份的分区，不管问的是哪本书。 */
const SHARED: readonly Area[] = ["catalog", "settings"];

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
  readonly #touches = new Map<Name, (params: never) => readonly Touched[]>();
  /** 写成了还没回话的，回话以后要通知哪些变了。 */
  readonly #toTell = new Map<WriteId, PartitionVersion[]>();
  readonly #held = new Map<Name, { answered: boolean }>();
  /** 收到了还没答的，和已经定下来的答复。 */
  readonly #waiting = new Map<Request, Outcome | undefined>();
  readonly #versions = new Map<string, number>();
  readonly #operations: OperationReport[] = [];
  #onFrame: (frame: Uint8Array) => void = () => {};
  #onCloseAsked = (): void => {};
  #connections = 0;
  /** 这个请求接下来有几次答超时，过后照常答。 */
  readonly timeouts = new Map<Name, number>();
  /** 服务没了，页面还没有重新接上。 */
  protected down = false;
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
    this.touches("workspace.confirm_orders", ({ manuscript }) => {
      const book = this.#find(manuscript).summary.id;
      return [
        ["talks", book],
        ["tasks", book],
      ];
    });
    this.touches("review.undo_correction", ({ manuscript }) => [
      ["findings", this.#find(manuscript).summary.id],
    ]);
    this.on("manuscript.commit_edit", (edit) => this.#commit(edit));
  }

  /** 这个操作以后这样答。没有吩咐过的，和服务里还没做的一样，答“尚未实现”。 */
  on<N extends Name>(name: N, answer: Answer<N>): void {
    this.#answers.set(name, answer as (params: never) => unknown);
  }

  /**
   * 这个写操作做成以后动了哪几个分区：版本号加一，写进回执，回话以后再通知，和真的服务一样。
   * 没有吩咐过的，什么也没有变。
   */
  touches<N extends WriteOp["name"]>(
    name: N,
    which: (params: Params<N>) => readonly Touched[],
  ): void {
    this.#touches.set(name, which as (params: never) => readonly Touched[]);
  }

  /**
   * 契约里的一份样例应答，如 `fake.reply("tasks.page", "needs_editor")`。有哪几份见
   * `src/generated/replies.ts`：每种状态、每种原因、空的、很多条的都有。每次给新的一份，改了不串。
   */
  reply<N extends Name>(name: N, which: Which<N>): Value<N> {
    const found = REPLIES.find(
      (one) => one.data.name === name && one.which === which,
    );
    if (!found) throw new Error(`契约里没有这份样例应答：${name} ${which}`);
    return structuredClone(found.data.value) as unknown as Value<N>;
  }

  /** 契约里的一种失败，下一步和真的服务给的一样。拿来抛。 */
  refusal<Code extends Refusal["code"]>(
    code: Code,
    kind: Extract<Refusal, { code: Code }>["reason"]["kind"],
  ): ServiceFailure {
    const found = FAILURES.find(
      (one) => one.code === code && one.reason.kind === kind,
    );
    if (!found) throw new Error(`契约里没有这种失败：${code} ${kind}`);
    return new ServiceFailure(
      structuredClone(found) as unknown as ServiceError,
    );
  }

  /** 推一条任务进度。清单里增减了、换了组的，另用 `change` 说“任务”分区变了。 */
  task(summary: TaskSummary): void {
    this.event({ kind: "task", value: summary });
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

  /** 服务没了，马上又起一个新的。没答的，照真的壳那样答；接上以前再交的，不收。 */
  disconnect(): void {
    this.down = true;
    for (const { id, call } of this.#waiting.keys()) {
      const { error } = unanswered(call);
      this.#send({
        type: "response",
        id,
        outcome: { status: "failed", error },
      });
    }
    this.#waiting.clear();
    this.#toTell.clear();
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

  /** 服务只留最近几件长操作，这一件被挤掉了：状态里再也没有它，也不通知。 */
  evict(id: string): void {
    const at = this.#operations.findIndex((one) => one.operation.id === id);
    this.#operations.splice(at, 1);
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
    this.down = false;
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
    // 和真的壳一样当场退回，确定没有转出去，见 `desktop/src/shell.rs` 的 `send`。
    if (this.down) throw unanswered({ mode: "read" } as Call);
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
    if (outcome.status !== "written") return;
    const { write_id } = outcome.receipt;
    for (const value of this.#toTell.get(write_id) ?? []) {
      this.event({ kind: "data_changed", value });
    }
    this.#toTell.delete(write_id);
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
    const left = this.timeouts.get(name) ?? 0;
    if (left > 0) {
      this.timeouts.set(name, left - 1);
      throw failure(
        {
          code: "TIMED_OUT",
          reason: { kind: "nothing_written", limit_ms: 10000 },
        },
        { next: "retry", retryable: true },
      );
    }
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
      if (call.op.name === "review.correct") {
        this.change(
          "findings",
          this.#find(call.op.params.manuscript).summary.id,
        );
      }
      return { status: "done", data: { name, value } as ActData };
    }
    // 同一次写入重发，不再做一遍，答原来那份回执：这中间别处又改过的，回执里没有，页面自己去补。
    const before = this.receipts.get(call.write_id);
    if (before) return { status: "written", receipt: before };
    answer(params as never);
    const touched = this.#touches.get(name)?.(params as never) ?? [];
    const changed = touched.map(([area, book]) =>
      this.change(area, book, false),
    );
    this.#toTell.set(call.write_id, [...changed]);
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

  /** 照操作所属的分区算，几个分区的加起来，和真的服务一样。 */
  #versionFor(op: ReadOp): number {
    // 状态每次都算变了。
    if (op.name === "system.status") return this.calls.length;
    const areas = areasOf(op);
    // 不跟着分区走的，每次都要整份，用不着比。
    if (!areas) return 0;
    const asked = ("params" in op ? op.params : {}) as {
      book?: string | null;
      manuscript?: string;
    };
    const { manuscript } = asked;
    const book =
      manuscript === undefined
        ? (asked.book ?? null)
        : (this.#find(manuscript)?.summary.id ?? manuscript);
    const versions = areas.map((area) =>
      this.version(area, SHARED.includes(area) ? null : book),
    );
    return versions.reduce((sum, one) => sum + one, 0);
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
