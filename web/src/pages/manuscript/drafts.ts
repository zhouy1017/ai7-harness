import type { BookId } from "../../generated/BookId";
import type { DataVersion } from "../../generated/DataVersion";
import type { EditChange } from "../../generated/EditChange";
import type { IntentId } from "../../generated/IntentId";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { ServiceError } from "../../generated/ServiceError";
import type { WriteId } from "../../generated/WriteId";
import type { WriteOp } from "../../generated/WriteOp";
import type { WriteReceipt } from "../../generated/WriteReceipt";
import { toFailure } from "../../transport/host";
import { randomId } from "../../transport/id";

export type SaveState =
  | { kind: "saved" }
  | { kind: "saving" }
  /** 没存上，可以用原来的写入标识再来。服务重新接上时会自动再来一次。 */
  | { kind: "held"; error: ServiceError }
  /** 依据变了，或者修改用不上。草稿留着，不再自动提交。 */
  | { kind: "conflict"; error: ServiceError };

interface Draft {
  readonly id: WriteId;
  /** 属于哪一步。现在一次提交就是一步；连着打字分几次交的，归成一步由 T-201 做。 */
  readonly intent: IntentId;
  readonly changes: EditChange[];
  /** 发过就定下来，重发时一个字也不能变。 */
  op?: WriteOp;
}

/** 已经改了、还没确认存好的编辑，按先后一次交一份。 */
export class Drafts {
  readonly #queue: Draft[] = [];
  #state: SaveState = { kind: "saved" };
  #busy = false;
  /** 服务接上过几次。交的途中断开又接上了，就接着交。 */
  #resumed = 0;

  constructor(
    readonly manuscript: ManuscriptId,
    readonly book: BookId,
    /** 现在依据的版本：前面那些都存好以后的。 */
    private base: DataVersion,
    private readonly write: (op: WriteOp, id: WriteId) => Promise<WriteReceipt>,
    private readonly onState: (state: SaveState) => void,
  ) {}

  get version(): DataVersion {
    return this.base;
  }

  get state(): SaveState {
    return this.#state;
  }

  get unsaved(): boolean {
    return this.#queue.length > 0;
  }

  add(changes: EditChange[]): void {
    this.#queue.push({ id: randomId(), intent: randomId(), changes });
    if (this.#state.kind !== "conflict" && this.#state.kind !== "held") {
      void this.#submitAll();
    }
  }

  /** 服务重新接上了，或者编辑点了再试。 */
  resume(): void {
    this.#resumed += 1;
    if (this.#state.kind !== "conflict") void this.#submitAll();
  }

  /** 从服务里的这个版本重新开始。还没存的丢掉，由调用方先问过编辑。 */
  restart(base: DataVersion): void {
    this.#queue.length = 0;
    this.base = base;
    this.#set({ kind: "saved" });
  }

  async #submitAll(): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    for (let draft = this.#queue[0]; draft; draft = this.#queue[0]) {
      this.#set({ kind: "saving" });
      const resumed = this.#resumed;
      try {
        await this.#submit(draft);
      } catch (caught) {
        const { error } = toFailure(caught);
        if (!error.retryable) {
          this.#busy = false;
          this.#set({ kind: "conflict", error });
          return;
        }
        if (this.#resumed === resumed) {
          this.#busy = false;
          this.#set({ kind: "held", error });
          return;
        }
      }
    }
    this.#busy = false;
    this.#set({ kind: "saved" });
  }

  async #submit(draft: Draft): Promise<void> {
    draft.op ??= {
      name: "manuscript.commit_edit",
      params: {
        manuscript: this.manuscript,
        base: this.base,
        intent: draft.intent,
        changes: draft.changes,
      },
    };
    const receipt = await this.write(draft.op, draft.id);
    const text = receipt.changed.find(
      ({ book, area }) => book === this.book && area === "text",
    );
    if (text) this.base = text.version;
    this.#queue.shift();
  }

  #set(state: SaveState): void {
    this.#state = state;
    this.onState(state);
  }
}
