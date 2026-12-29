// 正式的整个界面，配一个会存手改、存版、恢复、开任务的假服务。书有两本。不进产品。
//
// 存和恢复怎样算对由服务那边的测试管，这里只管界面照协议说话。

import type { DocumentBody } from "../../src/generated/DocumentBody";
import type { DocumentSummary } from "../../src/generated/DocumentSummary";
import type { DocumentVersion } from "../../src/generated/DocumentVersion";
import type { ScoreSheet } from "../../src/generated/ScoreSheet";
import type { StartTask } from "../../src/generated/StartTask";
import type { TaskDetail } from "../../src/generated/TaskDetail";
import type { App } from "../../src/shell/app";
import { mountPage } from "../../src/shell/page";
import { FakeService, failure, madeUpBook } from "../support/fakeService";

interface Doc {
  summary: DocumentSummary;
  versions: {
    meta: DocumentVersion;
    title: string;
    body: DocumentBody;
    score?: ScoreSheet | undefined;
  }[];
  /** 最新一版上的手改。 */
  working?: { title: string; body: DocumentBody };
  manuscript: string;
}

export interface Server {
  docs: Doc[];
  started: StartTask[];
  tasks: Map<string, TaskDetail>;
  /** 任务做完：在那一篇上出一版。 */
  finish(task: string, text?: string): void;
  /** 别处（或者 AI）改了这一篇，出了新的一版。`tell` 为假的，画面还不知道。 */
  elsewhere(id: string, text: string, tell?: boolean): void;
  /** 别处在同一版上又改了几个字：版没有变，改过几次变了。 */
  retouched(id: string, text: string, tell?: boolean): void;
  doc(id: string): Doc;
}

declare global {
  interface Window {
    app: App;
    fake: FakeService;
    server: Server;
    failure: typeof failure;
  }
}

export const body = (first: string): DocumentBody => ({
  sections: [
    {
      key: "lead",
      title: "导语",
      set_by: "ai7",
      blocks: [
        { kind: "paragraph", text: first },
        {
          kind: "quote",
          text: "船要绕到对岸才能靠",
          at: { paragraph: "first-p1" as never, start: 0, end: 9 },
          verified: true,
        },
        { kind: "quote", text: "核不上的一句", at: null, verified: false },
      ],
    },
  ],
});

const version = (
  number: number,
  source: DocumentVersion["source"],
  name: string | null = null,
): DocumentVersion => ({
  number,
  name,
  source,
  restored_from: null,
  round: "round-1" as never,
  manuscript_version: "v1" as never,
  made: null,
  at: 1_766_620_800 + number * 60,
});

function make(
  manuscript: string,
  id: string,
  title: string,
  kind: DocumentSummary["kind"],
  group: DocumentSummary["group"],
  texts: string[],
  extra: Partial<DocumentSummary> = {},
): Doc {
  return {
    manuscript,
    versions: texts.map((text, nth) => ({
      meta: version(nth + 1, "ai7"),
      title,
      body: body(text),
    })),
    summary: {
      id: id as never,
      kind,
      group,
      title,
      channel: group === "report" ? "internal" : "external",
      audience: null,
      at: { version: texts.length, edits: 0 },
      last_by: "ai7",
      round: "round-1" as never,
      round_number: 1,
      standing: "current",
      writing: null,
      read_only: false,
      changed_at: 1_766_620_800,
      ...extra,
    },
  };
}

const M = "first-manuscript";
const fake = new FakeService([
  madeUpBook("first", "桂花巷", ["河水比去年浅。", "船要绕到对岸才能靠。"]),
  madeUpBook("second", "渡口", ["渡口的灯还亮着。"]),
]);
window.fake = fake;

const find = (id: string) => server.docs.find((one) => one.summary.id === id)!;
const latest = (one: Doc) => one.versions.at(-1)!;
const current = (one: Doc) => one.working ?? latest(one);

/** 照手里的版本写清单上那几样。 */
function refresh(one: Doc, last: DocumentSummary["last_by"]): void {
  one.summary = {
    ...one.summary,
    title: current(one).title,
    at: {
      version: latest(one).meta.number,
      edits: one.working ? one.summary.at.edits : 0,
    },
    last_by: last,
  };
}

function checkBase(one: Doc, base: DocumentSummary["at"]): void {
  const { at, writing } = one.summary;
  if (writing) {
    throw fake.refusal("DOCUMENT_REFUSED", "writing");
  }
  if (base.version !== at.version || base.edits !== at.edits) {
    throw fake.refusal("DOCUMENT_REFUSED", "moved");
  }
}

function add(one: Doc, meta: Partial<DocumentVersion>, from = current(one)) {
  const number = latest(one) ? latest(one).meta.number + 1 : 1;
  one.versions.push({
    meta: { ...version(number, "editor"), ...meta, number },
    title: from.title,
    body: from.body,
    // 新的一版接着用上一版的分，编辑定的都带过来。
    score: latest(one)?.score,
  });
  delete one.working;
  refresh(one, meta.source ?? "editor");
}

const changed = (): void => {
  fake.change("documents", "first");
};

const server: Server = {
  docs: [
    make(M, "report", "内部审稿报告", "editorial_report", "report", [
      "报告第一版。",
    ]),
    make(M, "press", "新闻稿", "press", "publicity", [
      "新闻稿第一版。",
      "新闻稿第二版。",
    ]),
    make(M, "press2", "新闻稿（二）", "press", "publicity", ["另一篇。"], {
      standing: "changed",
    }),
    make(M, "synopsis", "内容简介", "synopsis", "publicity", ["简介。"], {
      standing: "minor_change",
    }),
    make("second-manuscript", "other", "书讯", "book_news", "publicity", [
      "渡口书讯。",
    ]),
  ],
  started: [],
  tasks: new Map(),
  doc: find,
  elsewhere(id, text, tell = true) {
    const one = find(id);
    add(one, { source: "ai7" }, { title: one.summary.title, body: body(text) });
    if (tell) changed();
  },
  retouched(id, text, tell = true) {
    const one = find(id);
    const { at } = one.summary;
    one.working = { title: current(one).title, body: body(text) };
    one.summary = { ...one.summary, at: { ...at, edits: at.edits + 1 } };
    if (tell) changed();
  },
  finish(task, text = "AI 写的新一版。") {
    const { request } = server.started.find((one) => one.task === task)!;
    if (request.kind !== "write" && request.kind !== "revise") return;
    const one = find(request.document);
    add(one, { source: "ai7" }, { title: one.summary.title, body: body(text) });
    one.summary = { ...one.summary, writing: null, standing: "current" };
    const detail = server.tasks.get(task)!;
    const summary = {
      ...detail.summary,
      state: "done" as const,
      group: "ended" as never,
      actions: [],
      changed_at: detail.summary.changed_at + 10,
    };
    const products = [
      {
        kind: "document" as const,
        document: request.document,
        version: one.summary.at.version,
      },
    ];
    server.tasks.set(task, { ...detail, summary, products });
    fake.task(summary);
    fake.change("tasks", "first");
    changed();
  },
};
window.server = server;
window.failure = failure;

fake.on("documents.page", ({ manuscript }) => ({
  items: server.docs
    .filter((one) => one.manuscript === manuscript)
    .map((one) => one.summary),
  unreadable: [],
  next: null,
}));
fake.on("documents.one", ({ document, version: wanted }) => {
  const one = find(document);
  const chosen = wanted === null ? latest(one) : one.versions[wanted - 1]!;
  const content = wanted === null ? current(one) : chosen;
  return {
    summary: one.summary,
    version: chosen.meta,
    edits: wanted === null ? one.summary.at.edits : 0,
    body: content.body,
    score: chosen.score ?? null,
  };
});
fake.on("documents.versions", ({ document }) => ({
  items: [...find(document).versions].reverse().map(({ meta }) => meta),
  unreadable: [],
  next: null,
}));
fake.on("documents.affected", () =>
  fake.reply("documents.affected", "every_reason"),
);
fake.on("versions.rounds", () => ({
  items: [
    {
      id: "round-1" as never,
      number: 1,
      name: null,
      version: "v1" as never,
      source: null,
      received_at: 1_766_000_000,
    },
  ],
  unreadable: [],
  next: null,
}));

fake.touches("documents.save", () => [["documents", "first"]]);
fake.on("documents.save", ({ document, base, title, body }) => {
  const one = find(document);
  const task = one.summary.writing;
  if (task) {
    const reason = { kind: "writing" as const, task };
    throw failure({ code: "DOCUMENT_REFUSED", reason });
  }
  checkBase(one, base);
  one.working = { title, body };
  one.summary = { ...one.summary, at: { ...base, edits: base.edits + 1 } };
  refresh(one, "editor");
});
fake.touches("documents.save_version", () => [["documents", "first"]]);
fake.on("documents.save_version", ({ document, base, name }) => {
  const one = find(document);
  checkBase(one, base);
  if (!one.working && !name) {
    throw fake.refusal("DOCUMENT_REFUSED", "nothing_changed");
  }
  add(one, { source: "editor", name });
});
// 假的评分服务，只为了页面照它答的摆。规则照 `crates/ai7-documents` 的 `calc/score.rs`（T-435）：编辑定的分
// 优先，空的退回程序算的；先改分、依据、复核，最后定结论；高风险没有复核的不能推荐出版。推翻一条扣分依据还
// 几分，真的要照要害问题和档位算，这里一律当成两分。真的服务由 T-429 接上再验。
const DEDUCTED = 20;
const FLOORS = [
  [90, "outstanding"],
  [70, "good"],
  [50, "adequate"],
  [30, "weak"],
  [0, "unfit"],
] as const;
fake.touches("documents.score", () => [["documents", "first"]]);
fake.on("documents.score", ({ document, base, changes }) => {
  const one = find(document);
  checkBase(one, base);
  const next = structuredClone(latest(one).score!);
  const itemOf = (key: string) => next.items.find((item) => item.key === key)!;
  for (const change of changes) {
    if (change.kind === "score") {
      itemOf(change.item).edited = change.score;
    } else if (change.kind === "evidence") {
      const item = itemOf(change.item);
      const found = item.evidence.find((it) => it.number === change.number)!;
      if (found.overruled !== change.overruled && item.computed !== null) {
        item.computed += change.overruled ? DEDUCTED : -DEDUCTED;
      }
      found.overruled = change.overruled;
    } else if (change.kind === "risk") {
      const risk = next.risks.find(({ key }) => key === change.risk)!;
      risk.reviewed = change.reviewed;
    }
  }
  const high = next.risks.some((it) => it.level === "high" && !it.reviewed);
  for (const change of changes) {
    if (change.kind !== "conclude") continue;
    if (change.conclusion === "recommend" && high) {
      throw fake.refusal("DOCUMENT_REFUSED", "risk_not_reviewed");
    }
    next.conclusion = change.conclusion;
    next.concluded_by = "editor";
  }
  if (next.conclusion === "recommend" && high) {
    next.conclusion = null;
    next.concluded_by = "ai7";
  }
  const all = next.items.map(({ edited, computed }) => edited ?? computed);
  next.total = all.includes(null)
    ? null
    : all.reduce<number>((sum, score) => sum + score!, 0);
  const full = next.items.reduce((sum, item) => sum + item.full, 0);
  const { total } = next;
  next.grade =
    total === null
      ? null
      : FLOORS.find(([floor]) => total * 100 >= full * floor)![1];
  latest(one).score = next;
});
fake.touches("documents.restore", () => [["documents", "first"]]);
fake.on("documents.restore", ({ document, base, version: from }) => {
  const one = find(document);
  checkBase(one, base);
  if (one.working) add(one, { source: "editor" });
  add(
    one,
    { source: "restored", restored_from: from },
    one.versions[from - 1]!,
  );
});

// 换过书库以后，用哪个模型要照现在的说，这两份读不成的不让开始。
fake.on("settings.read", () => fake.reply("settings.read", "three_tiers"));
fake.on("settings.providers", () =>
  fake.reply("settings.providers", "every_kind"),
);
fake.on("tasks.preview", () => ({
  ...fake.reply("tasks.preview", "first_review"),
  review: null,
}));
fake.touches("tasks.start", () => [
  ["tasks", "first"],
  ["documents", "first"],
]);
fake.on("tasks.start", (start) => {
  const { request, task } = start;
  if (request.kind !== "write" && request.kind !== "revise") {
    throw failure({ code: "NOT_IMPLEMENTED", reason: { kind: "stub" } });
  }
  server.started.push(start);
  let one = find(request.document);
  if (request.kind === "write") {
    one = make(M, request.document, "新的一篇", request.what, "publicity", [], {
      at: { version: 0, edits: 0 },
      writing: task,
    });
    server.docs.push(one);
  } else {
    checkBase(one, request.base);
    one.summary = { ...one.summary, writing: task };
  }
  const sample = fake.reply("tasks.one", "running");
  server.tasks.set(task, {
    ...sample,
    summary: {
      ...sample.summary,
      task,
      book: "first" as never,
      title: `写${one.summary.title}`,
      kind: "article",
    },
    products: [],
  });
});
fake.on("tasks.one", ({ task }) => {
  const found = server.tasks.get(task);
  if (!found) throw failure({ code: "NOT_FOUND", reason: { kind: "task" } });
  return found;
});
fake.touches("tasks.change", () => [
  ["tasks", "first"],
  ["documents", "first"],
]);
fake.on("tasks.change", ({ task }) => {
  const one = server.docs.find((doc) => doc.summary.writing === task)!;
  one.summary = { ...one.summary, writing: null };
  const detail = server.tasks.get(task)!;
  const summary = {
    ...detail.summary,
    state: "cancelled" as const,
    actions: [],
    changed_at: detail.summary.changed_at + 5,
  };
  server.tasks.set(task, { ...detail, summary });
});

window.app = mountPage(document.querySelector<HTMLElement>("#app")!, fake);
