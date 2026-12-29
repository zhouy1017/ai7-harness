// 备份和旧版导入现在做到哪一步，放在页面之外。
//
// 自己点的，结果在回话里；页面刷新以前点的，回话没有人收了，从服务的长操作里接上。
// 开始以前先向服务查一遍有没有同一件事在做，不重复发起。

import type { OperationId } from "../../generated/OperationId";
import type { OperationKind } from "../../generated/OperationKind";
import type { ServiceError } from "../../generated/ServiceError";
import type { App } from "../../shell/app";
import type { Shown } from "../../shell/operations";
import { Store } from "../../shell/store";
import type { ActResult } from "../../transport/client";
import { toFailure } from "../../transport/host";

export type Kind = Extract<
  OperationKind["name"],
  "backup.write" | "backup.verify" | "legacy.preview" | "legacy.import"
>;
/** 页面上的三块，每块同时只做一件事。 */
export type Area = "write" | "verify" | "legacy";

const AREA: Record<Kind, Area> = {
  "backup.write": "write",
  "backup.verify": "verify",
  "legacy.preview": "legacy",
  "legacy.import": "legacy",
};

type Job<K extends Kind> =
  /** `one` 是服务报上来的长操作，刚点下去时还没有。 */
  | { at: "busy"; one?: Shown }
  | { at: "done"; value: ActResult<K> }
  | { at: "failed"; error: ServiceError }
  | { at: "stopped" }
  /** 和服务的连接断过，这件事办到哪里不知道。 */
  | { at: "lost" };

export type Slot = { [K in Kind]: { kind: K; job: Job<K> } }[Kind];

export interface DataState {
  write?: Slot | undefined;
  verify?: Slot | undefined;
  legacy?: Slot | undefined;
}

/** 刷新以后还要能说出是哪个文件、哪个文件夹。 */
export interface Places {
  to?: string;
  package?: string;
  folder?: string;
}

const PLACES = "ai7.data";

export class DataSession {
  readonly state = new Store<DataState>({});
  places: Places = JSON.parse(sessionStorage.getItem(PLACES) ?? "{}") as Places;
  /** 旧版文件夹那一栏正填着的。书库一时打不开，整块画面换掉再回来，填的还在。 */
  folder = "";
  /** 这个页面自己发出去、还在等回话的。 */
  readonly #asked = new Set<Area>();
  /** 已经接过结果的长操作。 */
  readonly #taken = new Set<OperationId>();

  constructor(private readonly app: App) {
    app.operations.all.subscribe((all) => this.#follow(all));
    this.#follow(app.operations.all.value);
  }

  remember(places: Places): void {
    this.places = { ...this.places, ...places };
    sessionStorage.setItem(PLACES, JSON.stringify(this.places));
  }

  /** 收起一块的结果。 */
  clear(area: Area): void {
    this.#put(area, undefined);
  }

  stop(id: OperationId): void {
    this.app.operations.cancel(id);
  }

  async run<K extends Kind>(
    kind: K,
    ask: () => Promise<ActResult<K>>,
  ): Promise<void> {
    const area = AREA[kind];
    if (this.state.value[area]?.job.at === "busy") return;
    this.#asked.add(area);
    this.#set(area, kind, { at: "busy" });
    try {
      await this.app.operations.sync();
      const running = this.app.operations.all.value.some(
        ({ operation }) =>
          isOurs(operation.kind.name) &&
          AREA[operation.kind.name] === area &&
          operation.status.state !== "ended",
      );
      if (running) return;
      const value = await ask();
      this.#set(area, kind, { at: "done", value } as Job<Kind>);
    } catch (caught) {
      const { error } = toFailure(caught);
      this.#set(area, kind, { at: "failed", error });
    } finally {
      this.#asked.delete(area);
    }
  }

  #follow(all: Shown[]): void {
    const latest = new Map<Area, [Kind, Shown]>();
    for (const one of all) {
      const { name } = one.operation.kind;
      if (isOurs(name)) latest.set(AREA[name], [name, one]);
    }
    for (const area of ["write", "verify", "legacy"] as const) {
      const found = latest.get(area);
      if (found) this.#take(area, ...found);
      else this.#vanished(area);
    }
  }

  #take(area: Area, kind: Kind, one: Shown): void {
    const { id, status } = one.operation;
    if (status.state !== "ended") {
      this.#set(area, kind, { at: "busy", one });
      return;
    }
    // 自己点的，由回话来说。
    if (!one.late || this.#taken.has(id)) return;
    const { end } = status;
    if (end.result === "succeeded") {
      // 通知里不带结果，外框会再向服务要一次。
      if (!one.result || !("value" in one.result)) {
        this.#set(area, kind, { at: "busy", one });
        return;
      }
      const { value } = one.result;
      this.#set(area, kind, { at: "done", value } as Job<Kind>);
    } else if (end.result === "failed") {
      this.#set(area, kind, { at: "failed", error: end.error });
    } else {
      this.#set(area, kind, { at: "stopped" });
    }
    this.#taken.add(id);
  }

  /** 正在做的那件事从服务里不见了：服务换过一个。 */
  #vanished(area: Area): void {
    const slot = this.state.value[area];
    if (slot?.job.at !== "busy" || !slot.job.one || this.#asked.has(area)) {
      return;
    }
    this.#set(area, slot.kind, { at: "lost" });
  }

  #set(area: Area, kind: Kind, job: Job<Kind>): void {
    this.#put(area, { kind, job } as Slot);
  }

  #put(area: Area, slot: Slot | undefined): void {
    this.state.set({ ...this.state.value, [area]: slot });
  }
}

function isOurs(name: OperationKind["name"]): name is Kind {
  return name in AREA;
}

const sessions = new WeakMap<App, DataSession>();

export function dataSession(app: App): DataSession {
  let session = sessions.get(app);
  if (!session) sessions.set(app, (session = new DataSession(app)));
  return session;
}
