// 一本书的书目：看和改书名、书号、书系、谁担任什么；删掉。新建一本书用的是同一张表。
// 这里只管画。填着的和交出去的都在 `desk.ts`，这一页拆掉了也还在。

import { useLayoutEffect } from "preact/hooks";
import type { BookDetail } from "../../generated/BookDetail";
import type { BookInfo } from "../../generated/BookInfo";
import type { BookPerson } from "../../generated/BookPerson";
import type { PersonId } from "../../generated/PersonId";
import type { PersonRole } from "../../generated/PersonRole";
import { useApp, useKept, useRead } from "../../shell/context";
import type { Held } from "../../shell/held";
import { ReadFailed } from "../../shell/pieces";
import { useStore } from "../../shell/store";
import { randomId } from "../../transport/id";
import {
  type Adding,
  type BookForm,
  type Named,
  type NewForm,
  NOBODY,
} from "./desk";
import { asDraft, type Draft, NOTHING } from "./details";
import { Pages } from "./list";
import type { Seen } from "./sheet";
import { ROLES, STAGES } from "./words";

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

export function NewBook({
  form,
  onCancel,
}: {
  form: NewForm;
  onCancel: () => void;
}) {
  const draft = useStore(form.draft)?.typed ?? NOTHING;
  const busy = useStore(form.busy);
  return (
    <>
      <h2>新建一本书</h2>
      <Fields
        draft={draft}
        onChange={(next) => form.draft.type(next)}
        adding={form.adding}
      />
      <p>
        <button
          type="button"
          class="primary"
          disabled={busy || !draft.info.title.trim()}
          onClick={() => void form.build()}
        >
          建这本书
        </button>{" "}
        <button type="button" onClick={() => form.leave(BACK, onCancel)}>
          不建了
        </button>
      </p>
    </>
  );
}

export function Book({
  form,
  onImport,
  onBack,
}: {
  form: BookForm;
  onImport: () => void;
  onBack: () => void;
}) {
  const app = useApp();
  const { book } = form;
  const op = { name: "library.book", params: { book } } as const;
  const { value, version, epoch, error } = useKept(op);
  const edited = useStore(form.edited);
  const renaming = useStore(form.renaming);
  const said = useStore(form.said);
  const busy = useStore(form.busy);
  const removing = useStore(form.removing);
  const nameSaid = useStore(form.nameSaid);
  useLayoutEffect(() => {
    if (value) form.follow({ value, version, epoch });
  }, [value, version, epoch]);

  if (!value) {
    // 读不出来的，存也存不了，只问要不要。
    const { save: _, ...words } = BACK;
    return (
      <>
        <button type="button" onClick={() => form.leave(words, onBack)}>
          返回书库
        </button>
        {error ? <ReadFailed op={op} error={error} /> : <p>正在打开…</p>}
      </>
    );
  }
  const there = { value, version, epoch };
  // 断开时没读成的，接上以后会再读，断开的事另有地方说。
  const stale = error && error.code !== "SERVICE_INTERRUPTED";
  const draft = edited?.typed ?? asDraft(value);
  const named = renaming?.typed;
  /** 正改着名的那个人已经不在名单里了。同名的不是他，不能套过去。 */
  const gone =
    !!named && !value.people.some(({ person }) => person === named.id);
  const { paragraphs } = value.summary;
  const { title } = value.summary.info;
  return (
    <>
      <button type="button" onClick={() => form.leave(BACK, onBack)}>
        返回书库
      </button>
      <h2>《{title}》</h2>
      {stale && (
        <>
          <p class="ai7-attention">
            书目没有重新读成，眼前这一份可能不是最新的。
          </p>
          <ReadFailed op={op} error={error} />
        </>
      )}
      {paragraphs === 0 ? (
        <p>
          这本书还没有稿件。{" "}
          <button
            type="button"
            class="primary"
            onClick={() => form.leave(TO_IMPORT, onImport)}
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
        onChange={(next) => form.change(next, there)}
        adding={form.adding}
        off={!!removing}
        rename={{
          now: gone ? undefined : named,
          said: nameSaid,
          start: (one) => form.startName(one, there),
          type: (name) => form.typeName(name),
          stop: form.keepName,
          off: edited || gone ? "edited" : busy ? "busy" : undefined,
          go: () => void form.rename(),
        }}
      />
      {gone && (
        <div class="ai7-attention">
          <p>
            {renaming!.from.value.name}
            已经不在名单里了。你填的新名字存不进去，要留着就先复制下来。名单里有同名的也不是同一个人，要改就先点“不要这个名字”，再给他改。
          </p>
          <input aria-label="新名字" readOnly value={named.name} />{" "}
          <button type="button" onClick={form.keepName}>
            不要这个名字
          </button>
        </div>
      )}
      {said && (
        <p class="ai7-attention" role="status">
          {said}
        </p>
      )}
      <p>
        <button
          type="button"
          disabled={!edited || busy || !!removing || !draft.info.title.trim()}
          onClick={() => void form.store()}
        >
          存好修改
        </button>{" "}
        {edited && (
          <button type="button" disabled={!!removing} onClick={form.giveUp}>
            放弃修改
          </button>
        )}
      </p>
      <Remove form={form} there={there} />
    </>
  );
}

function Fields({
  draft,
  onChange,
  adding,
  off = false,
  rename,
}: {
  draft: Draft;
  onChange: (draft: Draft) => void;
  adding: Held<Adding>;
  /** 整张表现在填不了。 */
  off?: boolean;
  /** 能改人名时给。`off` 是现在改不了：有没存的修改，免得两样搅在一起；或者正在存。 */
  rename?: {
    now: Named | undefined;
    /** 框下面要说的一句。 */
    said: string | undefined;
    start: (one: BookPerson) => void;
    type: (name: string) => void;
    stop: () => void;
    off: "edited" | "busy" | undefined;
    go: () => void;
  };
}) {
  const { info, people } = draft;
  const set = (change: Partial<BookInfo>): void =>
    onChange({ ...draft, info: { ...info, ...change } });
  const renaming = rename?.now;
  return (
    <fieldset class="ai7-fields" disabled={off}>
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
                  onInput={(event) => rename.type(event.currentTarget.value)}
                />
                <button
                  type="button"
                  disabled={!!rename.off || !renaming.name.trim()}
                  onClick={rename.go}
                >
                  改名
                </button>
                <button type="button" onClick={rename.stop}>
                  不改了
                </button>
                {rename.said && (
                  <small class="ai7-attention">{rename.said}</small>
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
                {rename && rename.off !== "edited" && !renaming && (
                  <button
                    type="button"
                    aria-label={`给${one.name}改名`}
                    onClick={() => rename.start(one)}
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
        adding={adding}
        people={people}
        onAdd={(one) => onChange({ ...draft, people: [...people, one] })}
      />
    </fieldset>
  );
}

/** 添一个人。同名不一定是同一个人，所以名单里有的和新添的分开让编辑点。 */
function AddPerson({
  adding,
  people,
  onAdd,
}: {
  adding: Held<Adding>;
  people: BookPerson[];
  onAdd: (one: BookPerson) => void;
}) {
  const now = useStore(adding) ?? NOBODY;
  const { role, name } = now;
  const typed = name.trim();
  const add = (person: PersonId, name: string): void => {
    if (!people.some((one) => one.person === person && one.role === role)) {
      onAdd({ person, name, role });
    }
    adding.set({ role, name: "" });
  };
  return (
    <div class="ai7-add">
      <select
        aria-label="担任什么"
        value={role}
        onChange={(event) =>
          adding.set({ ...now, role: event.currentTarget.value as PersonRole })
        }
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
        onInput={(event) =>
          adding.set({ ...now, name: event.currentTarget.value })
        }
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
            <button
              type="button"
              onClick={() => add(randomId<PersonId>(), typed)}
            >
              新添一位叫{typed}的人
            </button>
          </li>
        </ul>
      )}
    </div>
  );
}

function Remove({ form, there }: { form: BookForm; there: Seen<BookDetail> }) {
  const { title } = there.value.summary.info;
  const asking = useStore(form.asking);
  const removing = useStore(form.removing);
  const op = { name: "library.removal", params: { book: form.book } } as const;
  const { value: impact, error } = useRead(asking ? op : undefined);

  if (!asking) {
    return (
      <button type="button" onClick={() => form.asking.set(true)}>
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
          <button
            type="button"
            disabled={!!removing}
            onClick={() => form.remove(there)}
          >
            确认删掉
          </button>{" "}
        </>
      )}
      <button type="button" disabled={removing === "sent"} onClick={form.keep}>
        不删了
      </button>
      {removing && (
        <p role="status">
          {removing === "sent"
            ? "正在删，先不能改这本书的书目。"
            : "还不知道删掉了没有，先不能改这本书的书目。要接着改，点“不删了”。"}
        </p>
      )}
    </div>
  );
}
