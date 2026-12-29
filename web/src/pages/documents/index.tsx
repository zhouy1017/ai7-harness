// 文档页：看报告和文章，手改，存为版本，恢复，让 AI 接着改。
//
// 左边是这本书的文档，中间是开着的那一篇，右边是“和 AI 改这一篇”或者版本清单。

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "preact/hooks";
import type { BookId } from "../../generated/BookId";
import type { DocumentAt } from "../../generated/DocumentAt";
import type { DocumentId } from "../../generated/DocumentId";
import type { DocumentSummary } from "../../generated/DocumentSummary";
import type { Revision } from "../../generated/Revision";
import type { TaskId } from "../../generated/TaskId";
import type { TaskState } from "../../generated/TaskState";
import type { TaskRequest } from "../../generated/TaskRequest";
import type { App } from "../../shell/app";
import { useApp, useRead, useShown } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { useStore } from "../../shell/store";
import type { Session } from "../manuscript/session";
import { Drop, jobOf } from "../tasks/starts";
import { libraryOf } from "../tasks/swaps";
import { useWhole } from "../versions/reading";
import { type Lost, useActions } from "./actions";
import type { Jump } from "./body";
import { Chat } from "./chat";
import {
  type Choice,
  deskOf,
  type Message,
  type Wanted,
  type Written,
} from "./desk";
import { ConfirmRevise, type Consent, NewDocument } from "./dialogs";
import { unsaved } from "./edits";
import { useSteady } from "./fresh";
import { type Doubt, doubtOf } from "./intent";
import { atOf, older } from "./model";
import { Reader } from "./reader";
import { VersionsRail } from "./versions";
import { tidy, wantedFor } from "./wanted";
import {
  callAll,
  GROUPS,
  roundWords,
  SOURCES,
  standingFlag,
  titleOf,
} from "./words";
import "./documents.css";

type Rail = "ai" | "versions" | undefined;

const NONE: readonly DocumentSummary[] = [];

/** 写到这几样就不会再写下去了，除非编辑去任务那里接着做。 */
const OVER: readonly (TaskState | undefined)[] = [
  "cancelled",
  "failed",
  "interrupted",
];

/** 窗口够宽，右栏一开始就摆着。 */
const WIDE = 1280;

/** 软件一打开就把本机留着的手改接着交，不用等编辑来这一页（`routes.ts`）。 */
export const resend = (app: App): void => void deskOf(app);

/**
 * 右栏的下沿贴着窗口的下沿。上面多出一条提示时也一样：不然说话的框正好给挤到窗口外面。
 */
function useFit(on: boolean) {
  const box = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const rail = box.current;
    if (!rail || !on) return;
    const fit = () => {
      const { top } = rail.getBoundingClientRect();
      rail.style.height = `${innerHeight - top}px`;
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(document.body);
    addEventListener("resize", fit);
    addEventListener("scroll", fit);
    return () => {
      watch.disconnect();
      removeEventListener("resize", fit);
      removeEventListener("scroll", fit);
    };
  }, [on]);
  return box;
}

export function Page({ session }: { session: Session }) {
  const app = useApp();
  const shown = useShown();
  const { id: book, manuscript } = useStore(session.book);
  const desk = deskOf(app);
  useStore(desk.tick);
  useStore(desk.edits.tick);
  useStore(desk.creating(book));
  desk.edits.opened(manuscript, session);
  const actions = useActions();
  const op = {
    name: "documents.page",
    params: { manuscript, after: null },
  } as const;
  const list = useWhole(useRead(op), (after) =>
    app.client.read({ name: op.name, params: { manuscript, after } }),
  );
  const whole = useSteady(list.whole, manuscript);
  const docs = whole?.items ?? NONE;
  const called = useMemo(() => callAll(docs), [docs]);
  const chosen = desk.current(book);
  const found = docs.find(({ id }) => id === chosen);
  // 刚叫写的那一篇，清单里还没有。那个任务已经停下、取消了的，不会再有了。
  const making =
    !found && chosen
      ? desk.messages(chosen).findLast(({ task }) => task)?.task
      : undefined;
  const made = useRead(
    making && { name: "tasks.one", params: { book, task: making } },
  );
  const starting =
    !!making &&
    made.error?.code !== "NOT_FOUND" &&
    !OVER.includes(made.value?.summary.state);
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
  const railBox = useFit(shown && !!rail && !!doc);
  // 正摆着的那一篇现在的样子。清单和它不一定同时读到。
  const drawn = useRead(
    doc && doc.at.version > 0 && version === undefined
      ? {
          name: "documents.one",
          params: { manuscript, document: doc.id, version: null },
        }
      : undefined,
  ).value;
  /** 编辑看着的是哪一份：清单上写的和正文摆着的不一样，照旧的那一份算。 */
  const seenAt = (target: DocumentSummary): DocumentAt => {
    const at = target.id === doc?.id && drawn && atOf(drawn);
    return at && older(at, target.at) ? at : target.at;
  };
  // 问关不关窗口时编辑说回来接着填的：把填着的那一处摆出来。
  const place = useStore(desk.place);
  useLayoutEffect(() => {
    if (place?.book !== book) return;
    desk.place.set(undefined);
    desk.select(book, place.document);
    setView(undefined);
    if (place.rail) setRail(place.rail);
  }, [place, book]);
  const creating = desk.creating(book).value;
  /** 正请编辑确认的。`whole` 是打开时那一版的样子：写着哪一版，开始的就是哪一版。 */
  const [confirming, setConfirming] = useState<{
    doc: DocumentSummary;
    whole: string;
    name: string;
    how: Revision;
    /** 打开时是第几个书库：换过的，框里写着的那一版就不是那边的了。 */
    library: number;
    /** 刚交过一次，服务说里面有从备份恢复的、编辑没有认过。 */
    refused: boolean;
  }>();
  const focus = useRef<"box" | "fields" | undefined>(undefined);
  const unstarted = desk.unstarted(book);
  // 有没开始写的，把框再摆出来。编辑正在打字、开着别的框的不打断：左栏写着，点“新建”就是它。
  useEffect(() => {
    if (!unstarted.length || !shown || document.querySelector("dialog[open]"))
      return;
    if (!document.activeElement?.matches("textarea, input")) {
      desk.openNew(book);
    }
  }, [unstarted.length, shown]);
  // 没有等到回话的，清单里看得出已经在写了，就不用编辑自己去查。
  const waiting = desk.pending(book);
  useEffect(() => {
    for (const { start } of waiting) {
      if (docs.some(({ writing }) => writing === start.task)) {
        void start.check();
      }
    }
  }, [docs, waiting]);
  /** 现在开着哪一篇。等回话的时候编辑可能换了篇。 */
  const open = useRef<DocumentId | undefined>(undefined);
  open.current = doc?.id;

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

  const confirm = (
    target: DocumentSummary,
    how: Revision,
    name: string,
    library: number,
    refused = false,
  ) => {
    // 手改刚存成一版的，清单还没有重读：照要改的那一版写。
    const now = docs.map((one) => (one.id === target.id ? target : one));
    const whole = callAll(now).get(target.id)?.whole ?? titleOf(target);
    setConfirming({ doc: target, whole, name, how, library, refused });
  };

  /** 照编辑看见的那一篇那一版 `target` 改。`library` 是他看见的时候是第几个书库。 */
  const revise = async (
    target: DocumentSummary,
    how: Revision,
    name: string,
    library: number,
    consent: Consent = { resend: [] },
  ) => {
    setView(undefined);
    const asked = how.kind === "continue" ? how.asked : undefined;
    // 没有开始的，话放回框里，不用重打。说不准的先不放，免得顺手又发一遍。
    const back = () => {
      if (asked !== undefined) desk.back(book, target.id, asked);
    };
    const done = await actions.revise(
      where(target.id),
      { title: titleOf(target), apart: called.get(target.id)?.apart ?? "" },
      target.at,
      how,
      asked === undefined ? name : `改：${asked}`,
      library,
      consent,
      back,
    );
    const asking = typeof done === "object";
    if (asking) {
      const refused = done.ask === "restored";
      confirm({ ...target, at: done.at }, how, name, library, refused);
    }
    if (!done || asking) back();
    else if (asked !== undefined) desk.sent(target.id, asked);
  };

  /** 编辑没有在写别的，才可以替他换到新的一篇。 */
  const idle = (from: DocumentId | undefined): boolean => {
    const route = app.route.value;
    const here =
      !!route &&
      "book" in route &&
      route.book === book &&
      route.page === "documents";
    const at = document.activeElement;
    const typing =
      !!at?.matches("textarea, input") && !at.closest(".ai7-doc-chat");
    const saying = !!from && (!!desk.typed(from) || !!desk.draft(from));
    return (
      here &&
      open.current === from &&
      !typing &&
      !saying &&
      !document.querySelector("dialog[open]")
    );
  };

  /**
   * 另写一篇，照编辑选好的写。没有开始成的，由 `back` 把选的和说的还回叫它的地方；没有查清就不查了的也还，
   * 见 `Lost`。
   */
  const create = async (
    { wanted, asked, unsure }: Written,
    back: Lost,
    consent: Consent = { resend: [] },
  ) => {
    const from = doc?.id;
    const made = await actions.create(
      { book, manuscript },
      tidy(wanted),
      asked || null,
      from,
      consent,
      back,
    );
    // 要编辑先认的，在“新建”的框里问：填的都带过去。
    if (made === "unasked") {
      desk.leave(book, {
        wanted,
        asked,
        ...(unsure && { unsure }),
        refused: true,
      });
      return desk.openNew(book);
    }
    if (!made) return back(false);
    if (made === "unsure" || !idle(from)) return;
    // 光标在说话的框里的，跟到新的一篇那里。
    if (document.activeElement?.closest(".ai7-doc-chat")) focus.current = "box";
    look(made, undefined);
  };

  /** 框换成另写一篇，或者换回来。 */
  const aim = (draft: Wanted | "start" | undefined, moved: boolean) => {
    if (!doc) return;
    if (moved) focus.current = draft ? "fields" : "box";
    desk.aim(
      book,
      doc.id,
      draft === "start" ? wantedFor(desk.typed(doc.id), doc) : draft,
    );
  };

  /** 换成别的篇：打开那一篇，框里的话带过去。那边本来就有没发的话，两边的都留着。 */
  const switchTo = (target: DocumentId) => {
    if (!doc) return;
    const text = desk.typed(doc.id);
    if (text && !desk.typed(target)) {
      desk.type(book, target, text);
      desk.type(book, doc.id, "");
    }
    // 点的是“改那一篇”：那边先前选着另写一篇的，换回来，不然发出去做的是另一件事。
    desk.aim(book, target);
    focus.current = "box";
    look(target, undefined);
  };

  /** 右栏里说的一句话。做的就是框旁边写着的；话里明说了别的，先问。 */
  const send = (text: string) => {
    if (!doc) return;
    const draft = desk.draft(doc.id);
    // 点按钮发的，按钮跟着就灰了，光标回到框里。
    focus.current = "box";
    if (text) desk.say(doc.id, { from: "me", text });
    desk.sent(doc.id, text);
    if (!draft) return consider(doc, text);
    desk.aimed(doc.id);
    void create({ wanted: draft, asked: text }, () =>
      desk.back(book, doc.id, text, draft),
    );
  };

  const consider = (
    target: DocumentSummary,
    text: string,
    asked?: Doubt["about"],
  ) => {
    // 问过版本的不再问；问过是哪一篇的，还要再核版本。
    const doubt =
      asked === "version"
        ? undefined
        : doubtOf(text, docs, target, asked !== undefined);
    if (doubt) return ask(target, text, doubt);
    void revise(
      { ...target, at: seenAt(target) },
      { kind: "continue", asked: text },
      "接着改这一篇",
      libraryOf(app),
    );
  };

  const ask = (target: DocumentSummary, text: string, doubt: Doubt) => {
    const { about } = doubt;
    const here: Choice = { do: "revise", document: target.id };
    const say = (words: string, choices: Choice[]) =>
      desk.say(target.id, {
        from: "ai",
        text: words,
        ask: { about, text, choices },
      });
    switch (about) {
      case "new":
        return say(
          "听着是要另写一篇。要另写，点“另写一篇”，在框上面选好再开始；要改的就是开着的这篇，点后一个。",
          [{ do: "write" }, here],
        );
      case "other":
        return say("话里提到了书里的另一篇。这句话对哪一篇做？", [
          ...doubt.docs.map(({ id }): Choice => ({
            do: "revise",
            document: id,
          })),
          here,
        ]);
      case "version": {
        const { want } = doubt;
        const { id, title, at } = target;
        return say(
          `你说了第 ${want} 版，“${title}”现在是第 ${at.version} 版。AI 只在现在的样子上改，不动旧版。要从旧版改起，先打开它，点“恢复到这一版”。`,
          [
            here,
            ...(want < at.version
              ? [{ do: "open", document: id, version: want } as const]
              : []),
          ],
        );
      }
    }
  };

  const choose = (message: Message, choice: Choice) => {
    if (!doc || !message.ask) return;
    if (choice.do === "open") return look(choice.document, choice.version);
    if (!desk.answer(message)) return;
    const { about, text } = message.ask;
    if (choice.do === "write") {
      const typed = desk.typed(doc.id);
      desk.type(book, doc.id, typed ? `${text}\n${typed}` : text);
      focus.current = "fields";
      return desk.aim(book, doc.id, desk.draft(doc.id) ?? wantedFor(text, doc));
    }
    focus.current = "box";
    const target = docs.find(({ id }) => id === choice.document);
    if (!target) return;
    if (target.id !== doc.id) {
      look(target.id, undefined);
      desk.say(target.id, { from: "me", text });
    }
    consider(target, text, about);
  };

  const stop = (target: DocumentSummary, task: TaskId) =>
    void actions.stop(where(target.id), task);

  const jump: Jump = (at, quote) => void app.showPlace(book, at, quote);

  const request = (target: DocumentSummary, how: Revision): TaskRequest => ({
    kind: "revise",
    document: target.id,
    base: target.at,
    how,
  });

  return (
    <div
      class={`ai7-documents${rail && doc ? " has-rail" : ""}`}
      onInput={() => {
        // 在顶上来的那一篇上动了手，就认它：要看的那一篇这时才到，也不能把它换走。
        if (doc && !found) desk.select(book, doc.id);
      }}
    >
      <aside aria-label="这本书的文档">
        <header>
          <h2>这本书的文档</h2>
          <button
            type="button"
            class="primary"
            onClick={() => desk.openNew(book)}
          >
            新建
          </button>
        </header>
        {unstarted.length > 0 && (
          <p role="status">
            {unstarted.some(({ unsure }) => unsure)
              ? "“新建”里填的还留着。有没有开始没查清，可能已经开始写了；要再写，点“新建”接着填。"
              : "上回“新建”里填的没有开始写，还留着。点“新建”接着填。"}
          </p>
        )}
        {waiting.map(({ start, words }) => (
          <p key={start.task} role="status">
            有没有开始还说不准：{words}
            <button type="button" onClick={() => void start.check()}>
              查一下
            </button>
            <Drop start={start} />
          </p>
        ))}
        {list.error && (
          <ReadFailed op={op} error={list.error} again={list.again} />
        )}
        {!whole && !list.error && <p>正在读…</p>}
        {whole && docs.length === 0 && (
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
                  const apart = called.get(one.id)?.apart;
                  return (
                    <li key={one.id}>
                      <button
                        type="button"
                        aria-current={one.id === doc?.id ? "true" : undefined}
                        onClick={() => look(one.id, undefined)}
                      >
                        <span>{titleOf(one)}</span>
                        {apart && <small>{apart}</small>}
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
        {!!whole?.unreadable && (
          <p>有 {whole.unreadable} 篇读不出来，别的照常。</p>
        )}
      </aside>
      <main>
        {chosen && whole && !found && !starting && (
          <p role="status">
            {making && made.value
              ? "刚才叫写的那一篇停下了，没有写成。别的几篇都没动。"
              : "要看的那一篇已经不在了。"}
          </p>
        )}
        {starting && (
          <p class="ai7-doc-in" role="status">
            正在开始写…
          </p>
        )}
        {doc && (
          <Reader
            key={doc.id}
            book={book}
            manuscript={manuscript}
            desk={desk}
            doc={doc}
            version={version}
            rail={rail}
            onRail={setRail}
            onLook={(wanted) => look(doc.id, wanted, true)}
            onRevise={(name, how) =>
              confirm({ ...doc, at: seenAt(doc) }, how, name, libraryOf(app))
            }
            onScore={(at, change, what, later) =>
              void actions.score(where(doc.id), at, change, what, later)
            }
            onRestore={(wanted) => {
              // 等的时候又去看别的篇的旧版了，不去收它。
              const back = () =>
                setView((now) => (now?.of === doc.id ? undefined : now));
              void actions
                .restore(where(doc.id), wanted, back)
                .then((done) => done && back());
            }}
            onStop={() => doc.writing && stop(doc, doc.writing)}
            onJump={jump}
          />
        )}
      </main>
      {rail && doc && (
        <section
          ref={railBox}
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
              called={called}
              dirty={dirty(doc)}
              looking={version}
              focus={focus}
              onSend={send}
              onDraft={aim}
              onSwitch={switchTo}
              onChoose={choose}
              onStop={(task) => stop(doc, task)}
              onOpen={look}
            />
          ) : (
            <VersionsRail
              key={doc.id}
              manuscript={manuscript}
              doc={doc}
              looking={version}
              name={desk.versionName(doc.id)}
              onName={(name) => desk.nameVersion(book, doc.id, name)}
              canSave={!doc.read_only && !doc.writing && !desk.busy(doc.id)}
              onSave={(name) => void actions.saveVersion(where(doc.id), name)}
              onLook={(wanted) => look(doc.id, wanted, true)}
            />
          )}
        </section>
      )}
      {creating && (
        <NewDocument
          manuscript={manuscript}
          filling={creating}
          job={jobOf.write(book, creating.wanted.what)}
          onChange={(next) => desk.creating(book).set(next)}
          onClose={() => desk.closeNew(book)}
          onLeave={() => desk.leaveNew(book)}
          onStart={(written, consent) => {
            desk.closeNew(book, true);
            void create(
              { ...written, ...(creating.unsure && { unsure: true }) },
              (dropped) =>
                desk.leave(book, {
                  ...written,
                  unsure: creating.unsure || dropped,
                }),
              consent,
            );
          }}
        />
      )}
      {confirming && (
        <ConfirmRevise
          manuscript={manuscript}
          name={confirming.name}
          whole={confirming.whole}
          request={request(confirming.doc, confirming.how)}
          job={jobOf.revise(confirming.doc.id)}
          refused={confirming.refused}
          onClose={() => setConfirming(undefined)}
          onStart={(consent) =>
            void revise(
              confirming.doc,
              confirming.how,
              confirming.name,
              confirming.library,
              consent,
            )
          }
        />
      )}
    </div>
  );
}
