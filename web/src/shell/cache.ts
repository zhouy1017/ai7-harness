import type { Area } from "../generated/Area";
import type { DataVersion } from "../generated/DataVersion";
import type { ReadOp } from "../generated/ReadOp";
import type { ServiceEpoch } from "../generated/ServiceEpoch";
import type { ServiceError } from "../generated/ServiceError";
import type { ReadResult, ServiceClient } from "../transport/client";
import { toFailure } from "../transport/host";
import { Store } from "./store";

/** 读到的样子。两样都没有就是还在读；两样都有，是手里这份还能看，但没能核对成新的。 */
export interface Reading<Value> {
  value?: Value;
  /** `value` 是第几版。写操作要带“看到的是哪一版”时用它。 */
  version?: DataVersion;
  /**
   * 哪个服务进程读给的。断开以后手里这份还留着，要到重读回来才换：版本号只能和同一个进程的比，
   * 库可能是刚恢复的。
   */
  epoch?: ServiceEpoch | undefined;
  error?: ServiceError;
}

/** 从服务读到的一份。 */
type Fresh<Value> = Required<Pick<Reading<Value>, "value" | "version">> &
  Pick<Reading<Value>, "epoch">;

/** 哪几个分区变了就过期。空的是永远不过期。 */
type Areas = readonly Area[];

/**
 * 每种读操作跟着哪些分区走，和应答里的版本号是一回事。
 * 没有的，服务不会通知它变了，每次重新用到都要再问一次。
 */
const AREAS: Record<
  Exclude<
    ReadOp["name"],
    "versions.compare" | "versions.compare_chapter" | "returned.notes"
  >,
  Areas | undefined
> = {
  "system.status": undefined,
  "library.books": ["catalog"],
  "library.book": ["catalog"],
  "library.people": ["catalog"],
  "library.credits": ["catalog"],
  "library.series": ["catalog"],
  "library.removal": undefined,
  "manuscript.paragraphs": ["text"],
  "manuscript.changes": ["text"],
  "manuscript.outline": ["text"],
  "manuscript.find": ["text"],
  // 最后一步可能只动了标记，那也是一步。
  "manuscript.history": ["text", "marks"],
  "manuscript.image": [],
  "versions.list": ["versions"],
  "versions.rounds": ["versions"],
  "versions.text": [],
  "versions.restores": ["versions"],
  "versions.restore_preview": undefined,
  "versions.return_preview": undefined,
  "versions.round_removal": undefined,
  "marks.page": ["marks"],
  "marks.next": ["marks"],
  "marks.counts": ["marks"],
  "marks.decisions": ["marks"],
  "marks.replies": ["marks"],
  "import.chapters": undefined,
  "import.issues": undefined,
  "import.text": undefined,
  "import.receipt": ["versions"],
  "merge.books": undefined,
  "merge.conflicts": undefined,
  "credential.status": undefined,
  "legacy.find": undefined,
  "tasks.page": ["tasks"],
  "tasks.counts": ["tasks"],
  "tasks.one": ["tasks"],
  "tasks.orders": ["tasks"],
  "tasks.preview": undefined,
  "tasks.sends": ["tasks"],
  "tasks.usage": ["tasks"],
  "review.schemes": ["settings"],
  // 稿件一改，位置、改动后未查的、文档过没过时，都跟着变；处置一条标记，还剩几条、哪几处待重新定位也变。
  "findings.page": ["findings", "marks", "text"],
  "findings.counts": ["findings", "marks"],
  "coverage.book": ["findings", "marks", "text"],
  "coverage.chapters": ["findings", "marks", "text"],
  "coverage.gaps": ["findings", "marks", "text"],
  "documents.page": ["documents", "text"],
  "documents.one": ["documents", "text"],
  "documents.versions": ["documents"],
  "documents.affected": ["documents", "text"],
  "asides.page": ["findings", "text"],
  "brief.read": ["rules"],
  "rules.book": ["rules"],
  "settings.read": ["settings"],
  // 随软件带来的，不会变。
  "settings.providers": [],

  // 能写哪几种，看有没有全书资料、在不在书系里、标没标“本书不做”。
  "documents.kinds": ["documents", "findings", "settings", "catalog"],
  "documents.entries": ["documents", "text"],
  "evaluation.page": ["settings"],
  "evaluation.versions": ["settings"],
  "evaluation.outcomes": ["settings"],
  // 要看各本书的评分，那些变了不通知这里。
  "evaluation.calibration": undefined,
  // 发稿以后稿件改没改过，跟着稿件变。
  "delivery.finals": ["versions", "text"],
  "delivery.preview": undefined,
  "delivery.packages": ["versions", "text"],
  "delivery.package": ["versions", "text"],
  "maintenance.page": ["versions", "text"],
  "rules.layer": ["rules"],
  "rules.versions": ["rules"],
  "rules.clashes": ["rules"],
  // 条款确认以后成了规则。
  "norms.page": ["materials", "rules"],
  "norms.clauses": ["materials", "rules"],
  "words.lists": ["rules"],
  "words.entries": ["rules"],
  "words.draft": ["rules"],
  "materials.page": ["materials"],
  "materials.text": ["materials"],
  "materials.find": ["materials"],
  // 引用它的可能在别的书里。
  "materials.uses": undefined,
  "examples.page": ["materials"],
  "examples.one": ["materials"],
  "skills.page": ["skills"],
  "skills.one": ["skills"],
  "skills.versions": ["skills"],
  "skills.impact": undefined,
  "skills.drafts": ["skills"],
  "skills.draft": ["skills"],
  "review.corrections": ["findings"],
  "review.scheme_issues": ["settings", "skills"],
  "learning.state": ["learning"],
  "learning.suggestions": ["learning"],
  "learning.evidence": ["learning"],
  "learning.habits": ["learning"],
  "learning.influences": ["learning"],
  "release.candidates": ["learning", "skills"],
  "release.comparison": ["learning"],
  "release.cards": ["learning"],
  "release.history": ["learning"],
  "release.impact": undefined,
  "series.one": ["catalog"],
  "series.impact": undefined,
  "series.conflicts": ["catalog"],
  "series.grants": ["catalog"],
  "series.corrections": ["catalog"],
  // 还没有确认的返稿，和导入的预览一样。
  "returned.chapters": undefined,
  "returned.unplaced": undefined,
  "returned.result": ["versions", "findings", "text"],
  "returned.premises": ["versions", "findings", "text"],
  "agreements.page": ["versions"],
  "factcheck.counts": ["findings", "text"],
  "factcheck.claims": ["findings", "text"],
  "factcheck.claim": ["findings", "text"],
  "search.settings": ["settings"],
  // 每次现查这台电脑。
  "clients.page": undefined,
  "clients.plan": undefined,
  "settings.quotas": ["settings"],
  "settings.pools": ["settings"],
  "settings.addresses": ["settings"],
  "upkeep.state": ["settings", "tasks"],
  "connectors.page": ["settings"],
  "inspect.archive": undefined,
  "inspect.candidates": ["findings"],
  "inspect.sample": ["findings"],
  "workspace.conversations": ["talks"],
  "workspace.turns": ["talks"],
  "workspace.folders": undefined,
  "workspace.files": ["talks"],
  "workspace.file": ["talks"],
  "workspace.proposals": ["talks", "marks", "text"],
};

export function areasOf(op: ReadOp): Areas | undefined {
  switch (op.name) {
    case "versions.compare":
    case "versions.compare_chapter": {
      // 存下的版本不会变；有一边是现在的稿件，就跟着稿件走。
      const { old, new: now } = op.params;
      return [old, now].some(({ at }) => at === "now") ? ["text"] : [];
    }
    case "returned.notes":
      // 还没有确认的是预览；收下以后的，指认过、看过都会变。
      return op.params.of.kind === "import"
        ? undefined
        : ["versions", "marks", "text"];
    default:
      return AREAS[op.name];
  }
}

/** 现在没有人看的，最多留几份。初值。 */
const UNUSED = 200;

/**
 * 从服务读来的数据，按操作和参数各存一份，页面只是看它。
 *
 * 同一份数据几处同时要，只问一次；变了的通知来了，正有人看的马上带着手里的版本去核对，
 * 没人看的等再用到时核对；核对下来没变，就不动，页面也不重画。
 */
export class Cache {
  readonly #client: ServiceClient;
  readonly #entries = new Map<string, Entry<unknown>>();

  constructor(client: ServiceClient) {
    this.#client = client;
  }

  /** 看着这份数据，直到叫返回的那个函数。`onReading` 当场先叫一次。 */
  watch<Name extends ReadOp["name"]>(
    op: Extract<ReadOp, { name: Name }>,
    onReading: (reading: Reading<ReadResult<Name>>) => void,
  ): () => void {
    const entry = this.#entry(op);
    const stop = entry.watch(onReading);
    return () => {
      stop();
      this.#trim();
    };
  }

  /** 再问一次，比如编辑点了“再试一次”。 */
  check(op: ReadOp): void {
    this.#entry(op).outdated();
  }

  /** 这个分区变了。不按书细分：多核对一次只是一个很短的来回。 */
  changed(area: Area): void {
    for (const entry of this.#entries.values()) {
      if (entry.areas?.includes(area)) entry.outdated();
    }
  }

  /**
   * 刚写成了，手里这一份照写成的换：重读没读成，摆着的也不是旧的。随后照样要叫 `changed` 去核对。
   * 返回换成的样子；手里没有这一份的不动。
   */
  wrote<Name extends ReadOp["name"]>(
    op: Extract<ReadOp, { name: Name }>,
    change: (value: ReadResult<Name>) => ReadResult<Name>,
  ): ReadResult<Name> | undefined {
    return this.#entry(op).wrote(change);
  }

  /** 漏了通知，哪一份都可能旧了。 */
  missed(): void {
    for (const entry of this.#entries.values()) entry.outdated();
  }

  /** 换了一个服务进程。库可能是刚恢复的，版本号不能再拿来比，整份重读。 */
  restarted(): void {
    for (const entry of this.#entries.values()) entry.outdated(true);
  }

  #entry<Name extends ReadOp["name"]>(
    op: Extract<ReadOp, { name: Name }>,
  ): Entry<ReadResult<Name>> {
    const key = JSON.stringify(op);
    const known = this.#entries.get(key) as unknown as
      Entry<ReadResult<Name>> | undefined;
    const entry =
      known ??
      new Entry<ReadResult<Name>>(op.name, areasOf(op), async (version) => {
        const { link } = this.#client;
        const fresh = await this.#client.read<Name>(op, version);
        const epoch = link.state === "ready" ? link.epoch : undefined;
        return fresh && { ...fresh, epoch };
      });
    // 重新放一次，排到最近用过的那一头。
    this.#entries.delete(key);
    this.#entries.set(key, entry as unknown as Entry<unknown>);
    return entry;
  }

  #trim(): void {
    for (const [key, entry] of this.#entries) {
      // 一张图可以有几兆，不看了就不留。
      const large = entry.name === "manuscript.image";
      if (large && !entry.watched) this.#entries.delete(key);
    }
    const unused = [...this.#entries].filter(([, entry]) => !entry.watched);
    for (const [key] of unused.slice(0, -UNUSED)) this.#entries.delete(key);
  }
}

class Entry<Value> {
  readonly #store = new Store<Reading<Value>>({});
  #watchers = 0;
  #version: DataVersion | undefined;
  /** 手里的可能旧了。 */
  #old = true;
  /** 说过几次“旧了”。 */
  #told = 0;
  #reading = false;
  /** 照写成的换过几次。换以前就在路上的，读到的可能还是旧的。 */
  #writes = 0;

  constructor(
    readonly name: ReadOp["name"],
    readonly areas: Areas | undefined,
    private readonly ask: (
      known: DataVersion | undefined,
    ) => Promise<Fresh<Value> | undefined>,
  ) {}

  get watched(): boolean {
    return this.#watchers > 0;
  }

  watch(onReading: (reading: Reading<Value>) => void): () => void {
    this.#watchers += 1;
    onReading(this.#store.value);
    const stop = this.#store.subscribe(onReading);
    if (this.#old) void this.#read();
    return () => {
      stop();
      this.#watchers -= 1;
      if (!this.watched && !this.areas) this.#old = true;
    };
  }

  outdated(forget = false): void {
    this.#old = true;
    this.#told += 1;
    if (forget) this.#version = undefined;
    if (this.watched) void this.#read();
  }

  /** 见 `Cache.wrote`。没有对过版本，不带版本号。 */
  wrote(change: (value: Value) => Value): Value | undefined {
    const { value, epoch } = this.#store.value;
    if (value === undefined) return undefined;
    this.#writes += 1;
    this.#version = undefined;
    this.#old = true;
    this.#told += 1;
    const now = change(value);
    this.#store.set({ value: now, epoch });
    return now;
  }

  async #read(): Promise<void> {
    if (this.#reading) return;
    this.#reading = true;
    try {
      // 问的途中又变了，回来的可能还是旧的，再问一次。
      while (this.#old && this.watched) {
        this.#old = false;
        const told = this.#told;
        if ((await this.#ask()) || told !== this.#told) continue;
        // 没读成的不自己一直试，等通知、等重新接上，或者等编辑点“再试一次”。
        this.#old = true;
        return;
      }
    } finally {
      this.#reading = false;
    }
  }

  async #ask(): Promise<boolean> {
    const writes = this.#writes;
    try {
      // 不跟着分区走的，版本号说明不了变没变，每次都要整份。
      const fresh = await this.ask(this.areas ? this.#version : undefined);
      if (writes !== this.#writes) return true;
      if (fresh) {
        this.#version = fresh.version;
        this.#store.set(fresh);
      } else if (this.#store.value.error) {
        const { error: _, ...kept } = this.#store.value;
        this.#store.set(kept);
      }
      return true;
    } catch (caught) {
      const { error } = toFailure(caught);
      this.#store.set({ ...this.#store.value, error });
      return false;
    }
  }
}
