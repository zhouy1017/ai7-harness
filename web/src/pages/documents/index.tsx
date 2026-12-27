// 文档页：看报告和文章，手改，存为版本，恢复，让 AI 接着改。
//
// 左边是这本书的文档，中间是开着的那一篇，右边是“和 AI 改这一篇”或者版本清单。

import { useEffect, useLayoutEffect, useState } from "preact/hooks";
import type { AttemptId } from "../../generated/AttemptId";
import type { BookId } from "../../generated/BookId";
import type { DocumentId } from "../../generated/DocumentId";
import type { DocumentSummary } from "../../generated/DocumentSummary";
import type { Revision } from "../../generated/Revision";
import type { TaskId } from "../../generated/TaskId";
import type { TaskRequest } from "../../generated/TaskRequest";
import { useApp, useRead, useShown } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { useStore } from "../../shell/store";
import type { Session } from "../manuscript/session";
import { useWhole } from "../versions/reading";
import { timeOf } from "../versions/state";
import { useActions } from "./actions";
import { Chat } from "./chat";
import { type Choice, deskOf, type Message } from "./desk";
import { ConfirmRevise, NewDocument, type Wanted } from "./dialogs";
import { unsaved } from "./edits";
import { type Intent, intentOf, writing } from "./intent";
import { Reader } from "./reader";
import { VersionsRail } from "./versions";
import {
  CHANNELS,
  GROUPS,
  KINDS,
  roundWords,
  SOURCES,
  standingFlag,
  WRITABLE,
} from "./words";
import "./documents.css";

type Rail = "ai" | "versions" | undefined;

/** 窗口够宽，右栏一开始就摆着。 */
const WIDE = 1280;

/** 追问里能点的几篇。重名的写明第几版、给谁看、什么时候改的，好认。 */
function choicesOf(
  some: readonly DocumentSummary[],
  here: DocumentId,
): Choice[] {
  const used = new Set<string>();
  return some.map((one) => {
    const twins = some.filter(({ title }) => title === one.title);
    const about = [
      `第 ${one.at.version} 版`,
      ...(one.audience ? [`给${one.audience}看`] : []),
      `${timeOf(one.changed_at)} 改过`,
    ];
    const name =
      twins.length > 1 ? `${one.title}（${about.join("，")}）` : one.title;
    let label = one.id === here ? `改开着的这篇：${name}` : name;
    for (let nth = 2; used.has(label); nth++) label = `${name} ${nth}`;
    used.add(label);
    return { label, doc: one.id };
  });
}

export function Page({ session }: { session: Session }) {
  const app = useApp();
  const shown = useShown();
  const { id: book, manuscript } = useStore(session.book);
  const desk = deskOf(app);
  useStore(desk.tick);
  useStore(desk.edits.tick);
  desk.edits.opened(manuscript, session);
  const actions = useActions();
  const op = {
    name: "documents.page",
    params: { manuscript, after: null },
  } as const;
  const list = useWhole(useRead(op), (after) =>
    app.client.read({ name: op.name, params: { manuscript, after } }),
  );
  const docs = list.whole?.items ?? [];
  const chosen = desk.current(book);
  const found = docs.find(({ id }) => id === chosen);
  // 刚叫写的那一篇，清单里还没有。
  const starting =
    !found && !!chosen && desk.messages(chosen).some(({ task }) => task);
  const stead = docs.find(({ id }) => id === desk.stead(book));
  const doc = found ?? (starting ? undefined : (stead ?? docs[0]));
  // 摆出来的就记住：编辑多半不会先去清单里点它。要赶在他能打字以前。
  useLayoutEffect(() => {
    if (!doc || found) return;
    if (!chosen) desk.select(book, doc.id);
    else if (doc.id !== desk.stead(book)) desk.standIn(book, doc.id);
  }, [book, doc?.id, chosen]);

  // `picked` 是编辑在版本清单里点的：就是要看那一版存下的样子，最新一版也一样。
  const [view, setView] = useState<{
    of: DocumentId;
    version: number;
    picked?: boolean;
  }>();
  const version = view && view.of === doc?.id ? view.version : undefined;
  const [rail, setRail] = useState<Rail>(() =>
    innerWidth >= WIDE ? "ai" : undefined,
  );
  const [creating, setCreating] = useState(false);
  const [confirming, setConfirming] = useState<{
    doc: DocumentSummary;
    name: string;
    how: Revision;
    said: string;
  }>();

  // 从别处过来指着哪一篇、第几版的，照它打开。离开这一页，旧版就收起来。
  useLayoutEffect(() => {
    const arrive = () => {
      const route = app.route.value;
      if (
        !route ||
        !("book" in route) ||
        route.page !== "documents" ||
        route.book !== book
      ) {
        setView(undefined);
        return;
      }
      if (!route.document) return;
      desk.select(book, route.document);
      setView(
        route.version === undefined
          ? undefined
          : { of: route.document, version: route.version },
      );
    };
    arrive();
    return app.route.subscribe(arrive);
  }, [book]);

  /** 那一篇上有没有还没存成版的手改，手里还没交出去的也算。 */
  const dirty = (target: DocumentSummary): boolean => {
    const entry = desk.edits.entry(manuscript, target.id);
    return target.at.edits > 0 || (!!entry && unsaved(entry));
  };

  // 写着第几版就开第几版。最新那一版上没有手改的，就是现在的样子。
  const look = (
    target: DocumentId,
    wanted: number | undefined,
    picked = false,
  ) => {
    const to = docs.find(({ id }) => id === target);
    const now = !picked && !!to && to.at.version === wanted && !dirty(to);
    desk.select(book, target);
    setView(
      wanted === undefined || now
        ? undefined
        : { of: target, version: wanted, picked },
    );
  };
  // 从卡片、别处指过来的版本，清单到了再看是不是就是现在的样子。
  useEffect(() => {
    if (!doc || view?.picked || version !== doc.at.version) return;
    if (!dirty(doc)) setView(undefined);
  }, [version, doc?.at.version, doc?.at.edits]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || !shown) return;
      if (event.defaultPrevented || document.querySelector("dialog[open]")) {
        return;
      }
      setView(undefined);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [shown]);

  const where = (target: DocumentId) => ({
    book: book as BookId,
    manuscript,
    document: target,
  });

  const revise = async (
    target: DocumentSummary,
    how: Revision,
    said: string,
    name: string,
    resend: AttemptId[] = [],
  ) => {
    setView(undefined);
    const done = await actions.revise(
      where(target.id),
      (base) => ({ kind: "revise", document: target.id, base, how }),
      said,
      { resend },
    );
    if (done === "resend") {
      setConfirming({ doc: target, name, how, said });
    } else if (done && how.kind === "continue") {
      desk.sent(target.id, how.asked);
    }
    return done;
  };

  const create = async (
    wanted: Wanted,
    said: string,
    from: DocumentId | undefined,
    resend: AttemptId[] = [],
  ) => {
    const made = await actions.create(
      { book, manuscript },
      (id) => ({ kind: "write", document: id, ...wanted }),
      said,
      from,
      { resend },
    );
    if (made) look(made, undefined);
  };

  /** 右栏里说的一句话，或者点了追问里的一样。 */
  const send = (text: string, choice?: Choice) => {
    if (!doc) return;
    const target = docs.find(({ id }) => id === choice?.doc);
    const intent: Intent = choice?.kind
      ? writing(text, choice.kind, false)
      : intentOf(text, docs, doc, target);
    // 说的是另一篇的，话和卡片记在那一篇名下。
    const at = target?.id ?? doc.id;
    if (at !== doc.id) look(at, undefined);
    const say = (reply: Omit<Message, "from">) =>
      desk.say(at, { from: "ai", ...reply });
    // 认错了的时候，一点就回到开着的这一篇。
    const keepHere: Choice = { label: "就改开着的这篇", doc: doc.id };
    desk.say(at, { from: "me", text });
    desk.sent(doc.id, text);
    switch (intent.op) {
      case "new": {
        const { kind, audience, channel, several } = intent;
        const said = `好，另写一篇${KINDS[kind]}，不动已有的。${
          audience ? `给${audience}看，` : "按"
        }${CHANNELS[channel]}${audience ? "用" : "来写"}。${
          several ? "一次写一篇，还要的话再说一次。" : ""
        }`;
        const wanted = { what: kind, audience, channel, asked: text };
        void create(wanted, said, at);
        return;
      }
      case "askKind":
        return say({
          text: "要写哪一种？",
          asked: text,
          choices: [
            ...WRITABLE.map((kind) => ({ label: KINDS[kind], kind })),
            keepHere,
          ],
        });
      case "which": {
        const clash = intent.why === "named";
        return say({
          text: clash
            ? "你开着的和话里指的不是同一篇。改哪一篇？"
            : "改哪一篇？",
          asked: text,
          choices: choicesOf(intent.choices, doc.id),
        });
      }
      case "none":
        return say({
          text: `这本书还没有${KINDS[intent.kind]}。要改哪一篇，点名告诉我；要新写，说“写一篇${KINDS[intent.kind]}”。`,
          asked: text,
          choices: [keepHere],
        });
      case "busy":
        return say({
          text: `“${intent.doc.title}”正在写。等它写完，或者先取消那个任务，再说怎么改。`,
        });
      case "readonly":
        return say({
          text: `“${intent.doc.title}”是旧版带来的，只能看。要接着写，就新写一篇。`,
        });
      case "oldVersion": {
        const { doc: it, want } = intent;
        if (!choice?.anyVersion) {
          const asked = want > 0 ? `第 ${want} 版` : "上一版";
          return say({
            text: `你说的是${asked}，“${it.title}”现在是第 ${it.at.version} 版。我只在现在的样子上改，不动旧版。要从旧版改起，先打开它，点“恢复到这一版”。`,
            asked: text,
            choices: [
              {
                label: `就在现在的第 ${it.at.version} 版上改`,
                doc: it.id,
                anyVersion: true,
              },
              ...(want > 0 && want < it.at.version
                ? [{ label: `打开第 ${want} 版`, doc: it.id, open: want }]
                : []),
            ],
          });
        }
        return reviseBy(it, text);
      }
      case "revise":
        return reviseBy(intent.doc, text);
    }
  };

  const reviseBy = (target: DocumentSummary, text: string) => {
    const said = `在“${target.title}”现在的样子上改：${text}`;
    const how: Revision = { kind: "continue", asked: text };
    void revise(target, how, said, "接着改这一篇").then((started) => {
      // 确定没有开始的，话放回框里，不用重打。说不准的不放，免得顺手又发一遍。
      const back = started === false || started === "resend";
      if (back && !desk.typed(target.id)) desk.type(target.id, text);
    });
  };

  const choose = (message: Message, choice: Choice) => {
    if (choice.open !== undefined) return look(choice.doc!, choice.open);
    if (!desk.answer(message)) return;
    send(message.asked!, choice);
  };

  const stop = (target: DocumentSummary, task: TaskId) =>
    void actions.stop(where(target.id), task);

  const jump = (at: Parameters<typeof app.showPlace>[1]) =>
    void app.showPlace(book, at);

  const openCard = (target: DocumentId, wanted: number) => look(target, wanted);

  const request = (target: DocumentSummary, how: Revision): TaskRequest => ({
    kind: "revise",
    document: target.id,
    base: target.at,
    how,
  });

  return (
    <div class={`ai7-documents${rail && doc ? " has-rail" : ""}`}>
      <aside aria-label="这本书的文档">
        <header>
          <h2>这本书的文档</h2>
          <button
            type="button"
            class="primary"
            onClick={() => setCreating(true)}
          >
            新建
          </button>
        </header>
        {list.error && <ReadFailed op={op} error={list.error} />}
        {!list.whole && !list.error && <p>正在读…</p>}
        {list.whole && docs.length === 0 && (
          <p>还没有文档。要写新闻稿、内容简介这一类，点“新建”。</p>
        )}
        {(Object.keys(GROUPS) as (keyof typeof GROUPS)[]).map((group) => {
          const rows = docs.filter((one) => one.group === group);
          if (rows.length === 0) return null;
          return (
            <section key={group}>
              <h3>{GROUPS[group]}</h3>
              <ul aria-label={GROUPS[group]}>
                {rows.map((one) => {
                  const edited = desk.edits.entry(manuscript, one.id);
                  const flag = standingFlag(one);
                  return (
                    <li key={one.id}>
                      <button
                        type="button"
                        aria-current={one.id === doc?.id ? "true" : undefined}
                        onClick={() => look(one.id, undefined)}
                      >
                        <span>{one.title}</span>
                        <small>
                          {one.at.version === 0
                            ? "在写…"
                            : `第 ${one.at.version} 版 · ${SOURCES[one.last_by]} · ${roundWords(one.round_number)}`}
                          {one.writing && one.at.version > 0 && " · 在改…"}
                        </small>
                        {flag && <em>{flag}</em>}
                        {edited && unsaved(edited) && <em>手改还没存上</em>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
        {!!list.whole?.unreadable && (
          <p>有 {list.whole.unreadable} 篇读不出来，别的照常。</p>
        )}
      </aside>
      <main>
        {chosen && list.whole && !found && !starting && (
          <p role="status">要看的那一篇已经不在了。</p>
        )}
        {starting && (
          <p class="ai7-doc-in" role="status">
            正在开始写…
          </p>
        )}
        {doc && (
          <Reader
            key={doc.id}
            manuscript={manuscript}
            desk={desk}
            doc={doc}
            version={version}
            rail={rail}
            onRail={setRail}
            onLook={(wanted) => look(doc.id, wanted, true)}
            onRevise={(name, how) =>
              setConfirming({ doc, name, how, said: `${name}。` })
            }
            onRestore={(wanted) =>
              void actions
                .restore(where(doc.id), wanted)
                .then((done) => done && setView(undefined))
            }
            onStop={() => doc.writing && stop(doc, doc.writing)}
            onJump={jump}
          />
        )}
      </main>
      {rail && doc && (
        <section
          class="ai7-doc-rail"
          aria-label={rail === "ai" ? "和 AI 改这一篇" : "全部版本"}
        >
          <header>
            <h2>{rail === "ai" ? "和 AI 改这一篇" : "全部版本"}</h2>
            <button type="button" onClick={() => setRail(undefined)}>
              收起
            </button>
          </header>
          {rail === "ai" ? (
            <Chat
              key={doc.id}
              book={book}
              desk={desk}
              doc={doc}
              docs={docs}
              onSend={send}
              onChoose={choose}
              onStop={(task) => stop(doc, task)}
              onOpen={openCard}
            />
          ) : (
            <VersionsRail
              key={doc.id}
              manuscript={manuscript}
              doc={doc}
              looking={version}
              canSave={!doc.read_only && !doc.writing && !desk.busy(doc.id)}
              onSave={(name) => actions.saveVersion(where(doc.id), name)}
              onLook={(wanted) => look(doc.id, wanted, true)}
            />
          )}
        </section>
      )}
      {creating && (
        <NewDocument
          manuscript={manuscript}
          onClose={() => setCreating(false)}
          onStart={(wanted, resend) =>
            void create(
              wanted,
              `好，写一篇${KINDS[wanted.what]}。`,
              undefined,
              resend,
            )
          }
        />
      )}
      {confirming && (
        <ConfirmRevise
          manuscript={manuscript}
          name={confirming.name}
          title={confirming.doc.title}
          request={request(confirming.doc, confirming.how)}
          onClose={() => setConfirming(undefined)}
          onStart={(resend) =>
            void revise(
              confirming.doc,
              confirming.how,
              confirming.said,
              confirming.name,
              resend,
            )
          }
        />
      )}
    </div>
  );
}
