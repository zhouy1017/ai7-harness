// 一本书的书目：看和改书名、书号、书系、谁担任什么；删掉。新建一本书用的是同一张表。

import { useRef, useState } from "preact/hooks";
import type { BookDetail } from "../../generated/BookDetail";
import type { BookId } from "../../generated/BookId";
import type { BookInfo } from "../../generated/BookInfo";
import type { BookPerson } from "../../generated/BookPerson";
import type { DataVersion } from "../../generated/DataVersion";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { PersonId } from "../../generated/PersonId";
import type { PersonRole } from "../../generated/PersonRole";
import type { App, Parting } from "../../shell/app";
import { useApp, useKept, useRead, useUnstored } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { ServiceFailure } from "../../transport/frame";
import { toFailure } from "../../transport/host";
import { randomId } from "../../transport/id";
import { Pages } from "./list";
import { useSureWrite } from "./sureWrite";
import { useTold } from "./told";
import { ROLES, STAGES } from "./words";

interface Draft {
  info: BookInfo;
  people: BookPerson[];
}

const LIBRARY = { page: "library" } as const;
const same = (one: Draft, other: Draft): boolean =>
  JSON.stringify([one.info, one.people]) ===
  JSON.stringify([other.info, other.people]);

/** 离开眼前这一块以前，几个按钮上写什么，见 `App.leavePart`。 */
const BACK = {
  save: "存好再回去",
  drop: "不要了，回书库",
  stay: "先不回去",
};
const TO_IMPORT = {
  save: "存好再去导入",
  drop: "不要了，去导入",
  stay: "先不去",
};
const TO_REMOVE = { drop: "不要了，删掉", stay: "先不删" };

/** 正在改的人名。 */
interface Renaming {
  id: PersonId;
  name: string;
  /** 上一次点了没有改成。 */
  failed?: boolean;
}

const NOTHING: Draft = {
  info: {
    title: "",
    number: null,
    series: null,
    volume: null,
    stage: null,
  },
  people: [],
};

export function NewBook({
  onDone,
  onCancel,
}: {
  onDone: (book: BookId) => void;
  onCancel: () => void;
}) {
  const app = useApp();
  // 编号一开始就定下，没办成再点一次也不会多出一本。
  const [ids] = useState(() => ({
    book: randomId<BookId>(),
    manuscript: randomId<ManuscriptId>(),
  }));
  const [draft, setDraft] = useState(NOTHING);
  /** 问过以后才存的，要存那时眼前的。 */
  const latest = useRef(draft);
  latest.current = draft;
  const typed = !same(draft, NOTHING);
  useUnstored(typed ? "正要新建的那本书" : undefined, draft, LIBRARY);
  const [busy, setBusy] = useState(false);
  /** 上一次没建成时说的话。建成了、不建了都要收走。 */
  const told = useTold();

  /** 说不准建成了没有的：只读一下有没有这本书，不替编辑建。 */
  const check = async (unsure: unknown, title: string): Promise<void> => {
    try {
      const params = { book: ids.book };
      await app.client.read({ name: "library.book", params });
      if (told.gone) return;
      app.cache.changed("catalog");
      app.go({ page: "library" });
      onDone(ids.book);
    } catch (caught) {
      if (told.gone) return;
      if (toFailure(caught).error.code !== "NOT_FOUND") {
        // 这次没查成，头一次的事还是不知道。
        const again = () => check(unsure, title);
        told.notice = app.fail(unsure, { check_status: again });
        return;
      }
      told.notice = {
        text: `《${title}》没有建成，可以再建一次。`,
        buttons: [["知道了", () => app.notice.set(undefined)]],
      };
      app.notice.set(told.notice);
    }
  };

  /** 建成了返回真。 */
  const create = async (): Promise<boolean> => {
    setBusy(true);
    const draft = latest.current;
    const title = draft.info.title.trim();
    try {
      const params = { ...ids, ...draft };
      await app.client.act({ name: "library.create_book", params });
      app.cache.changed("catalog");
      app.withdraw(told.notice);
      return true;
    } catch (caught) {
      if (told.gone) app.fail(caught);
      else {
        const check_status = () => check(caught, title);
        told.notice = app.fail(caught, { retry: build, check_status });
      }
      return false;
    } finally {
      setBusy(false);
    }
  };
  /** 正在建的那一回。 */
  const building = useRef<Promise<boolean>>(undefined);
  const build = async (): Promise<void> => {
    building.current = create();
    const built = await building.current;
    building.current = undefined;
    if (built) onDone(ids.book);
  };
  const cancel = (): void =>
    app.leavePart(LIBRARY, {
      words: BACK,
      go: () => !told.gone && onCancel(),
      save: async () => {
        // 正建着的不再建一遍。建成了就到了那本书，没建成的它自己会说。
        if (building.current) return false;
        if (!latest.current.info.title.trim()) return tellUntitled(app);
        return create();
      },
    });
  return (
    <>
      <h2>新建一本书</h2>
      <Fields draft={draft} onChange={setDraft} />
      <p>
        <button
          type="button"
          class="primary"
          disabled={busy || !draft.info.title.trim()}
          onClick={() => void build()}
        >
          建这本书
        </button>{" "}
        <button type="button" onClick={cancel}>
          不建了
        </button>
      </p>
    </>
  );
}

/** 没有书名存不了。返回假，是没有存。 */
function tellUntitled(app: App): false {
  const close = (): void => app.notice.set(undefined);
  app.notice.set({
    text: "书名还空着，存不了。先写上书名，再存。",
    buttons: [["知道了", close]],
  });
  return false;
}

export function Book({
  book,
  onImport,
  onBack,
}: {
  book: BookId;
  onImport: () => void;
  onBack: () => void;
}) {
  const app = useApp();
  const op = { name: "library.book", params: { book } } as const;
  const { value, version, error } = useKept(op);
  /** 改过还没存的。`base` 是开始改时看到的那一版。 */
  const [edited, showEdited] = useState<Edited>();
  const [renaming, showRenaming] = useState<Renaming>();
  /** 存的时候发现别处改过的几栏。 */
  const [moved, setMoved] = useState<string>();
  const [busy, setBusy] = useState(false);
  const sure = useSureWrite();
  /** 眼前填的。存的途中、“查一下结果”回来时，编辑可能又改过了；不等重画，当场就是新的。 */
  const latest = useRef({ edited, renaming });
  const setEdited = (now: Edited | undefined): void => {
    latest.current.edited = now;
    showEdited(now);
  };
  const setRenaming = (now: Renaming | undefined): void => {
    latest.current.renaming = now;
    showRenaming(now);
  };
  /** 正在存的那一件，存成了返回真。 */
  const saving = useRef<Promise<boolean>>(undefined);
  useUnstored(
    isUnstored(edited) ? `《${edited.seen.info.title}》的书目资料` : undefined,
    edited,
    LIBRARY,
  );
  /** 现在的名字。那个人已经从名单里去掉了，就没有。 */
  const nameOf = (person: PersonId | undefined): string | undefined =>
    (latest.current.edited ?? value)?.people.find(
      (one) => one.person === person,
    )?.name;
  const was = nameOf(renaming?.id);
  useUnstored(
    was !== undefined && renaming!.name !== was ? `${was}的新名字` : undefined,
    renaming?.name,
    LIBRARY,
  );

  if (!value) {
    return (
      <>
        <button type="button" onClick={onBack}>
          返回书库
        </button>
        {error ? <ReadFailed op={op} error={error} /> : <p>正在打开…</p>}
      </>
    );
  }
  const draft = edited ?? asDraft(value);
  const change = (next: Draft): void =>
    setEdited({
      ...next,
      base: edited?.base ?? version!,
      seen: edited?.seen ?? asDraft(value),
    });
  const drop = (): void => {
    setEdited(undefined);
    setMoved(undefined);
  };

  /** 书名这些改了以后，打开着的那一页也要换上新的。 */
  const refreshOpen = async (): Promise<void> => {
    app.cache.changed("catalog");
    const session = app.session(book);
    if (!session) return;
    const found = await app.client.read(op);
    if (found) session.book.set(found.value.summary);
  };

  /** 存成了返回真。 */
  const write = async (mine: Edited): Promise<boolean> => {
    const { base, info, people } = mine;
    const params = { base, book, info, people };
    let stored = false;
    await sure.write(
      { name: "library.change_book", params },
      {
        done: async () => {
          // 存的这一份以后又改过的留着，拿刚存的当底接着比。
          stored = true;
          const now = latest.current.edited;
          setEdited(
            now && !same(now, mine)
              ? { ...now, seen: { info, people } }
              : undefined,
          );
          setMoved(undefined);
          await refreshOpen();
        },
        failed: async (caught) => {
          if (
            caught instanceof ServiceFailure &&
            caught.error.code === "EDIT_STALE"
          ) {
            const now = latest.current.edited ?? mine;
            stored = await rebase(now).catch((again) => {
              app.fail(again);
              return false;
            });
          } else app.fail(caught);
        },
        unsure:
          "离开以前存的那次修改，还不知道存上了没有。看看书目，没存上就再改一次。",
      },
    );
    return stored;
  };

  /**
   * 书目在别处变了（多半是后台刚数完字数）：编辑填的留着，没动过的栏换成新的。
   * 表里的栏一样都没变的，照着新的一版直接再存。
   */
  const rebase = async (mine: Edited): Promise<boolean> => {
    const fresh = await app.client.read(op);
    if (!fresh) return false;
    app.cache.check(op);
    const now = asDraft(fresh.value);
    const changed: string[] = [];
    const keep = <Value,>(
      name: string,
      seen: Value,
      typed: Value,
      there: Value,
    ): Value => {
      if (JSON.stringify(seen) === JSON.stringify(there)) return typed;
      changed.push(name);
      return JSON.stringify(seen) === JSON.stringify(typed) ? there : typed;
    };
    const info = { ...mine.info };
    for (const key of Object.keys(FIELDS) as (keyof BookInfo)[]) {
      Object.assign(info, {
        [key]: keep(
          FIELDS[key],
          mine.seen.info[key],
          mine.info[key],
          now.info[key],
        ),
      });
    }
    const people = keep(
      "作者、责编和其他人",
      mine.seen.people,
      mine.people,
      now.people,
    );
    const next = { info, people, base: fresh.version, seen: now };
    setEdited(next);
    if (changed.length === 0) return write(next);
    setMoved(changed.join("、"));
    return false;
  };

  /** 一次只存一件。 */
  const alone = (work: () => Promise<boolean>): Promise<boolean> => {
    setBusy(true);
    const one = work().finally(() => {
      saving.current = undefined;
      setBusy(false);
    });
    return (saving.current = one);
  };

  const save = async (): Promise<boolean> => {
    const mine = latest.current.edited;
    if (!mine) return true;
    setMoved(undefined);
    return alone(() => write(mine));
  };

  /** 改成了返回真。没改成的，填的新名字留着。`base` 是看到的那一版。 */
  const rename = async (base: DataVersion): Promise<boolean> => {
    const { id: person, name: typed } = latest.current.renaming!;
    const name = typed.trim();
    const params = { base, person, name };
    let renamed = false;
    /** 等的时候又改了要改成什么，不去动它。 */
    const settle = (now: Renaming | undefined): void => {
      const { renaming } = latest.current;
      if (renaming?.id === person && renaming.name === typed) setRenaming(now);
    };
    settle({ id: person, name: typed });
    await sure.write(
      { name: "library.rename_person", params },
      {
        done: async () => {
          renamed = true;
          settle(undefined);
          await refreshOpen();
        },
        failed: (caught) => {
          settle({ id: person, name: typed, failed: true });
          app.fail(caught, { refresh_compare: () => app.cache.check(op) });
        },
        doubt: `还不知道人名改成“${name}”了没有。可能已经改了，也可能没有。点“查一下结果”，不会改两遍。`,
        unsure:
          "离开以前改的人名，还不知道改成了没有。看看书目，没改成就再改一次。",
      },
    );
    return renamed;
  };

  /** 眼前没存的都存上。有一样没存成、存的途中又填了，就返回假。 */
  const saveAll = async (): Promise<boolean> => {
    // 正存着的等它，不交两遍；没存成的它自己会说，不替编辑再存。
    if (saving.current && !(await saving.current)) return false;
    const { edited } = latest.current;
    if (isUnstored(edited)) {
      if (!edited.info.title.trim()) return tellUntitled(app);
      if (!(await save())) return false;
    }
    const { renaming } = latest.current;
    const old = nameOf(renaming?.id);
    if (renaming && old !== undefined && old !== renaming.name) {
      if (!renaming.name.trim()) {
        app.notice.set({
          text: `${old}的新名字还空着，存不了。写上新名字，或者点“不改了”。`,
          buttons: [["知道了", () => app.notice.set(undefined)]],
        });
        return false;
      }
      try {
        // 书目刚存过，看到的那一版已经旧了。
        const fresh = await app.client.read(op);
        if (!(await alone(() => rename(fresh!.version)))) return false;
      } catch (caught) {
        app.fail(caught);
        return false;
      }
    }
    return !isUnstored(latest.current.edited) && !latest.current.renaming;
  };
  /** 这一块要换掉了：没存的先问。问的时候已经不在这里了，就不再走。 */
  const leave = (words: Parting["words"], go: () => void): void =>
    app.leavePart(LIBRARY, {
      words,
      go: () => !sure.gone && go(),
      save: saveAll,
    });
  const back = (): void => leave(BACK, onBack);

  const { paragraphs } = value.summary;
  return (
    <>
      <button type="button" onClick={back}>
        返回书库
      </button>
      <h2>《{value.summary.info.title}》</h2>
      {paragraphs === 0 ? (
        <p>
          这本书还没有稿件。{" "}
          <button
            type="button"
            class="primary"
            onClick={() => leave(TO_IMPORT, onImport)}
          >
            导入稿件
          </button>
        </p>
      ) : (
        <p>
          <button
            type="button"
            class="primary"
            onClick={() => app.open(value.summary)}
          >
            打开稿件
          </button>
        </p>
      )}
      {value.credits && (
        <p class="ai7-attention">
          旧版记的是一整段文字：作者“{value.credits.authors}”，责编“
          {value.credits.editors}”。在下面把人一个个添上，这段文字才会换掉。
        </p>
      )}
      <Fields
        draft={draft}
        onChange={change}
        rename={{
          now: renaming,
          set: setRenaming,
          off: edited ? "edited" : busy ? "busy" : undefined,
          go: () => void alone(() => rename(version!)),
        }}
      />
      {moved && (
        <p class="ai7-attention" role="status">
          这几栏在别处变过：{moved}
          。你填的还在，没动过的栏换成了新的。看一下，再点“存好修改”。
        </p>
      )}
      <p>
        <button
          type="button"
          disabled={!edited || busy || !draft.info.title.trim()}
          onClick={() => void save()}
        >
          存好修改
        </button>{" "}
        {edited && (
          <button
            type="button"
            onClick={() => {
              sure.forget();
              drop();
            }}
          >
            放弃修改
          </button>
        )}
      </p>
      <Remove
        book={book}
        title={value.summary.info.title}
        version={version!}
        onRemove={(go) => app.leavePart(LIBRARY, { words: TO_REMOVE, go })}
        onRemoved={onBack}
      />
    </>
  );
}

const FIELDS: Record<keyof BookInfo, string> = {
  title: "书名",
  number: "本社书号",
  series: "书系",
  volume: "第几册",
  stage: "阶段",
};

/** 改过还没存的书目资料。`seen` 是开始改时的样子。 */
type Edited = Draft & { base: DataVersion; seen: Draft };

const isUnstored = (edited: Edited | undefined): edited is Edited =>
  !!edited && !same(edited, edited.seen);

const asDraft = ({ summary, people }: BookDetail): Draft => ({
  info: summary.info,
  people,
});

function Fields({
  draft,
  onChange,
  rename,
}: {
  draft: Draft;
  onChange: (draft: Draft) => void;
  /** 能改人名时给。`off` 是现在改不了：有没存的修改，免得两样搅在一起；或者正在存。 */
  rename?: {
    now: Renaming | undefined;
    set: (now: Renaming | undefined) => void;
    off: "edited" | "busy" | undefined;
    go: () => void;
  };
}) {
  const { info, people } = draft;
  const set = (change: Partial<BookInfo>): void =>
    onChange({ ...draft, info: { ...info, ...change } });
  const renaming = rename?.now;
  return (
    <div class="ai7-fields">
      <label>
        书名
        <input
          value={info.title}
          onInput={(event) => set({ title: event.currentTarget.value })}
        />
      </label>
      <label>
        本社书号
        <input
          value={info.number ?? ""}
          onInput={(event) =>
            set({ number: event.currentTarget.value || null })
          }
        />
      </label>
      <label>
        书系
        <select
          onChange={(event) =>
            set({ series: (event.currentTarget.value || null) as never })
          }
        >
          <option value="" selected={!info.series}>
            不属于书系
          </option>
          <Pages
            all
            op={{ name: "library.series", params: { after: null } }}
            render={(items) =>
              items.map((one) => (
                <option
                  key={one.id}
                  value={one.id}
                  selected={one.id === info.series}
                >
                  {one.name}
                </option>
              ))
            }
          />
        </select>
      </label>
      <label>
        第几册
        <input
          type="number"
          min="1"
          value={info.volume ?? ""}
          onInput={(event) => {
            const volume = Number(event.currentTarget.value);
            set({ volume: volume >= 1 ? Math.floor(volume) : null });
          }}
        />
      </label>
      <label>
        阶段
        <select
          value={info.stage ?? ""}
          onChange={(event) =>
            set({
              stage: (event.currentTarget.value || null) as BookInfo["stage"],
            })
          }
        >
          <option value="">没有标</option>
          {Object.entries(STAGES).map(([stage, words]) => (
            <option key={stage} value={stage}>
              {words}
            </option>
          ))}
        </select>
      </label>

      <h3>作者、责编和其他人</h3>
      <ul class="ai7-people">
        {people.map((one) => (
          <li key={`${one.role}-${one.person}`}>
            <span>{ROLES[one.role]}</span>
            {rename && renaming?.id === one.person ? (
              <>
                <input
                  aria-label="新名字"
                  value={renaming.name}
                  onInput={(event) =>
                    rename.set({
                      id: one.person,
                      name: event.currentTarget.value,
                    })
                  }
                />
                <button
                  type="button"
                  disabled={!!rename.off || !renaming.name.trim()}
                  onClick={rename.go}
                >
                  改名
                </button>
                <button type="button" onClick={() => rename.set(undefined)}>
                  不改了
                </button>
                {renaming.failed && (
                  <small class="ai7-attention">
                    名字没有改成，还是{one.name}
                    。填的新名字还在，可以再点“改名”。
                  </small>
                )}
                {rename.off === "edited" && (
                  <small>先把上面改的存好，再改名字。</small>
                )}
                <small>
                  这个人参与的书都会跟着改；用原来的名字仍然搜得到。
                </small>
              </>
            ) : (
              <>
                <b>{one.name}</b>
                {rename && !rename.off && !renaming && (
                  <button
                    type="button"
                    aria-label={`给${one.name}改名`}
                    onClick={() =>
                      rename.set({ id: one.person, name: one.name })
                    }
                  >
                    改名
                  </button>
                )}
                <button
                  type="button"
                  aria-label={`去掉${ROLES[one.role]}${one.name}`}
                  onClick={() =>
                    onChange({
                      ...draft,
                      people: people.filter((other) => other !== one),
                    })
                  }
                >
                  去掉
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      <AddPerson
        people={people}
        onAdd={(one) => onChange({ ...draft, people: [...people, one] })}
      />
    </div>
  );
}

/** 添一个人。同名不一定是同一个人，所以名单里有的和新添的分开让编辑点。 */
function AddPerson({
  people,
  onAdd,
}: {
  people: BookPerson[];
  onAdd: (one: BookPerson) => void;
}) {
  const [role, setRole] = useState<PersonRole>("author");
  const [name, setName] = useState("");
  const typed = name.trim();
  const add = (person: PersonId, name: string): void => {
    if (!people.some((one) => one.person === person && one.role === role)) {
      onAdd({ person, name, role });
    }
    setName("");
  };
  return (
    <div class="ai7-add">
      <select
        aria-label="担任什么"
        value={role}
        onChange={(event) => setRole(event.currentTarget.value as PersonRole)}
      >
        {Object.entries(ROLES).map(([role, words]) => (
          <option key={role} value={role}>
            {words}
          </option>
        ))}
      </select>
      <input
        aria-label="姓名"
        placeholder="姓名"
        value={name}
        onInput={(event) => setName(event.currentTarget.value)}
      />
      {typed && (
        <ul>
          <Pages
            key={typed}
            op={{
              name: "library.people",
              params: { search: typed, after: null },
            }}
            render={(items) =>
              items.map((one) => (
                <li key={one.id}>
                  <button type="button" onClick={() => add(one.id, one.name)}>
                    选{one.name}
                  </button>
                  <small>
                    参与过 {one.books} 本
                    {one.former_names.length > 0 &&
                      `，以前叫${one.former_names.join("、")}`}
                  </small>
                </li>
              ))
            }
          />
          <li>
            <button type="button" onClick={() => add(randomId(), typed)}>
              新添一位叫{typed}的人
            </button>
          </li>
        </ul>
      )}
    </div>
  );
}

function Remove({
  book,
  title,
  version,
  onRemove,
  onRemoved,
}: {
  book: BookId;
  title: string;
  version: DataVersion;
  /** 点了确认，删以前先问过没存的。 */
  onRemove: (go: () => void) => void;
  onRemoved: () => void;
}) {
  const app = useApp();
  const [asking, setAsking] = useState(false);
  const op = { name: "library.removal", params: { book } } as const;
  const { value: impact, error } = useRead(asking ? op : undefined);

  const sure = useSureWrite();

  /** 打开着的那一页先放掉。还有没落定的就不交。 */
  const release = (again: boolean): boolean => {
    if (app.release(book)) return true;
    app.notice.set({
      text: again
        ? `《${title}》还有没存好的文字、批注或还没做完的一步。先打开它，等存好了，再到书库看看它删掉了没有。`
        : `《${title}》还有没存好的文字、批注或还没做完的一步，没有删掉。先打开它，等存好了再删。`,
      buttons: [["知道了", () => app.notice.set(undefined)]],
    });
    return false;
  };

  const remove = async (): Promise<void> => {
    const params = { base: version, book, shelf: "removed" } as const;
    await sure.write(
      { name: "library.shelve_book", params },
      {
        may: release,
        done: () => {
          app.cache.changed("catalog");
          if (!sure.gone) onRemoved();
        },
        failed: (caught) =>
          app.fail(caught, {
            refresh_compare: () => app.cache.changed("catalog"),
          }),
        doubt: `还不知道《${title}》删掉了没有。可能已经删了，也可能没有。点“查一下结果”，不会删两遍。`,
        unsure: `还不知道《${title}》删掉了没有。看看书库里还有没有它。`,
      },
    );
  };

  if (!asking) {
    return (
      <button type="button" onClick={() => setAsking(true)}>
        删掉这本书
      </button>
    );
  }
  return (
    <div class="ai7-attention">
      <p>删掉《{title}》？</p>
      {error && <ReadFailed op={op} error={error} />}
      {impact && (
        <>
          <p>
            这本书有 {impact.rounds} 稿、{impact.versions} 个版本、
            {impact.marks} 条批注和修改建议（{impact.open_marks} 条还没处理）。
            {impact.series_name &&
              `它在书系“${impact.series_name}”里，删掉后书系里不再列出。`}
          </p>
          <p>删掉以后，这些内容都留着，在“删掉的书”里可以找回来。</p>
          <button type="button" onClick={() => onRemove(() => void remove())}>
            确认删掉
          </button>{" "}
        </>
      )}
      <button
        type="button"
        onClick={() => {
          sure.forget();
          setAsking(false);
        }}
      >
        不删了
      </button>
    </div>
  );
}
