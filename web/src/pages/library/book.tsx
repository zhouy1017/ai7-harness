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

  const create = async (): Promise<void> => {
    setBusy(true);
    const title = draft.info.title.trim();
    try {
      const params = { ...ids, ...draft };
      await app.client.act({ name: "library.create_book", params });
      app.cache.changed("catalog");
      app.withdraw(told.notice);
      onDone(ids.book);
    } catch (caught) {
      if (told.gone) app.fail(caught);
      else {
        const check_status = () => check(caught, title);
        told.notice = app.fail(caught, { retry: create, check_status });
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h2>新建一本书</h2>
      <Fields draft={draft} onChange={setDraft} />
      <p>
        <button
          type="button"
          class="primary"
          disabled={busy || !draft.info.title.trim()}
          onClick={() => void create()}
        >
          建这本书
        </button>{" "}
        <button type="button" onClick={onCancel}>
          不建了
        </button>
      </p>
    </>
  );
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
  const [edited, setEdited] = useState<
    Draft & { base: DataVersion; seen: Draft }
  >();
  /** 存的时候发现别处改过的几栏。 */
  const [moved, setMoved] = useState<string>();
  const [busy, setBusy] = useState(false);
  const sure = useSureWrite();
  /** “查一下结果”回来时，编辑可能又改过了。 */
  const latest = useRef(edited);
  latest.current = edited;
  const unstored = edited && !same(edited, edited.seen);
  useUnstored(
    unstored ? `《${edited.seen.info.title}》的书目资料` : undefined,
    edited,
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

  const write = async (mine: NonNullable<typeof edited>): Promise<void> => {
    const { base, info, people } = mine;
    const params = { base, book, info, people };
    await sure.write(
      { name: "library.change_book", params },
      {
        done: async () => {
          // 存的这一份以后又改过的留着，拿刚存的当底接着比。
          const saved = JSON.stringify([info, people]);
          setEdited((now) =>
            now && JSON.stringify([now.info, now.people]) !== saved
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
            const now = latest.current ?? mine;
            await rebase(now).catch((again) => app.fail(again));
          } else app.fail(caught);
        },
        unsure:
          "离开以前存的那次修改，还不知道存上了没有。看看书目，没存上就再改一次。",
      },
    );
  };

  /**
   * 书目在别处变了（多半是后台刚数完字数）：编辑填的留着，没动过的栏换成新的。
   * 表里的栏一样都没变的，照着新的一版直接再存。
   */
  const rebase = async (mine: NonNullable<typeof edited>): Promise<void> => {
    const fresh = await app.client.read(op);
    if (!fresh) return;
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
    if (changed.length === 0) await write(next);
    else setMoved(changed.join("、"));
  };

  const save = async (): Promise<void> => {
    if (!edited) return;
    setBusy(true);
    setMoved(undefined);
    try {
      await write(edited);
    } finally {
      setBusy(false);
    }
  };

  const rename = async (person: PersonId, name: string): Promise<void> => {
    const params = { base: version!, person, name };
    await sure.write(
      { name: "library.rename_person", params },
      {
        done: refreshOpen,
        failed: (caught) =>
          app.fail(caught, { refresh_compare: () => app.cache.check(op) }),
        doubt: `还不知道人名改成“${name}”了没有。可能已经改了，也可能没有。点“查一下结果”，不会改两遍。`,
        unsure:
          "离开以前改的人名，还不知道改成了没有。看看书目，没改成就再改一次。",
      },
    );
  };

  const { paragraphs } = value.summary;
  return (
    <>
      <button type="button" onClick={onBack}>
        返回书库
      </button>
      <h2>《{value.summary.info.title}》</h2>
      {paragraphs === 0 ? (
        <p>
          这本书还没有稿件。{" "}
          <button type="button" class="primary" onClick={onImport}>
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
        {...(edited ? {} : { onRename: rename })}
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

const asDraft = ({ summary, people }: BookDetail): Draft => ({
  info: summary.info,
  people,
});

function Fields({
  draft,
  onChange,
  onRename,
}: {
  draft: Draft;
  onChange: (draft: Draft) => void;
  /** 能改人名时给。有没存的修改时先不给，免得两样搅在一起。 */
  onRename?: (person: PersonId, name: string) => Promise<void>;
}) {
  const { info, people } = draft;
  const set = (change: Partial<BookInfo>): void =>
    onChange({ ...draft, info: { ...info, ...change } });
  const [renaming, setRenaming] = useState<{ id: PersonId; name: string }>();
  const was = people.find(({ person }) => person === renaming?.id)?.name;
  useUnstored(
    was !== undefined && renaming!.name !== was ? `${was}的新名字` : undefined,
    renaming,
    LIBRARY,
  );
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
            {renaming?.id === one.person ? (
              <>
                <input
                  aria-label="新名字"
                  value={renaming.name}
                  onInput={(event) =>
                    setRenaming({
                      id: one.person,
                      name: event.currentTarget.value,
                    })
                  }
                />
                <button
                  type="button"
                  disabled={!renaming.name.trim()}
                  onClick={async () => {
                    await onRename?.(one.person, renaming.name.trim());
                    setRenaming(undefined);
                  }}
                >
                  改名
                </button>
                <button type="button" onClick={() => setRenaming(undefined)}>
                  不改了
                </button>
                <small>
                  这个人参与的书都会跟着改；用原来的名字仍然搜得到。
                </small>
              </>
            ) : (
              <>
                <b>{one.name}</b>
                {onRename && (
                  <button
                    type="button"
                    aria-label={`给${one.name}改名`}
                    onClick={() =>
                      setRenaming({ id: one.person, name: one.name })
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
  onRemoved,
}: {
  book: BookId;
  title: string;
  version: DataVersion;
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
          <button type="button" onClick={() => void remove()}>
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
