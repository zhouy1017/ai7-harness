// 本书规则：加、改、停用、删除。

import type { BookRule } from "../../generated/BookRule";
import type { BookSummary } from "../../generated/BookSummary";
import type { Cursor } from "../../generated/Cursor";
import type { RuleCondition } from "../../generated/RuleCondition";
import type { RuleKind } from "../../generated/RuleKind";
import { useApp, useKept } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { Store, useStore } from "../../shell/store";
import type { Seen } from "../library/sheet";
import {
  type BookDesk,
  knowledgeDesk,
  type RuleForm,
  type RuleText,
  ruleText,
} from "./desk";
import { CONDITIONS, KINDS } from "./words";

type At = Omit<Seen<unknown>, "value">;
const NONE = new Store<RuleForm["form"]["draft"]["value"]>(undefined);

export function Rules({ book }: { book: BookSummary }) {
  const desk = knowledgeDesk(useApp()).book(book);
  return (
    <section class="ai7-set" aria-label="本书规则">
      <h2>本书规则</h2>
      <p>只管这一本书。</p>
      <RulePage desk={desk} after={null} nth={1} before={[]} />
    </section>
  );
}

function RulePage({
  desk,
  after,
  nth,
  before,
}: {
  desk: BookDesk;
  after: Cursor | null;
  /** 第几页，和前面几页的。 */
  nth: number;
  before: readonly BookRule[];
}) {
  const op = desk.rulesPage(after);
  const { value, version, epoch, error } = useKept(op);
  const pages = useStore(desk.pages);
  const at = { version, epoch };
  const listed = value ? [...before, ...value.items] : before;
  const last = !!value && (!value.next || pages <= nth);
  return (
    <>
      {error && <ReadFailed op={op} error={error} />}
      {!value && !error && <p>正在读规则…</p>}
      {value && (
        <>
          {!after && !value.items.length && !value.next && <p>还没有规则。</p>}
          {!!value.unreadable.length && (
            <p class="ai7-attention">
              有 {value.unreadable.length} 条规则读不出来，别的不受影响。
            </p>
          )}
          <ul class="ai7-rows">
            {value.items.map((rule) => (
              <Row key={rule.id} desk={desk} rule={rule} at={at} />
            ))}
          </ul>
          {value.next &&
            (pages > nth ? (
              <RulePage
                desk={desk}
                after={value.next}
                nth={nth + 1}
                before={listed}
              />
            ) : (
              <button type="button" onClick={() => desk.pages.set(nth + 1)}>
                显示更多
              </button>
            ))}
        </>
      )}
      {(last || !value) && <Loose desk={desk} listed={listed} at={at} />}
    </>
  );
}

/** 清单下面的：正改着、清单里已经没有的，和正要加的那一条。 */
function Loose({
  desk,
  listed,
  at,
}: {
  desk: BookDesk;
  listed: readonly BookRule[];
  at: At;
}) {
  const adding = useStore(desk.adding);
  const draft = useStore(adding?.form.draft ?? NONE);
  return (
    <>
      {desk.strays(listed).map((one) => (
        <Edit key={one.id} one={one} title="改这条规则" />
      ))}
      {adding && <Edit key={adding.id} one={adding} title="新的规则" />}
      {!draft && (
        <button type="button" onClick={() => desk.add(at)}>
          加一条规则
        </button>
      )}
    </>
  );
}

function Row({ desk, rule, at }: { desk: BookDesk; rule: BookRule; at: At }) {
  const app = useApp();
  const ready = useStore(app.link).state === "ready";
  const busy = useStore(desk.busy) || !ready;
  useStore(desk.adding);
  const one = desk.rule(rule.id);
  const removing = useStore(one.removing);
  const { kind, text, avoid, note, topic, scope, applies_when } = rule;
  // 刚加好又接着写的，那张表还摆在下面，不再开第二张。
  const below = one === desk.adding.value;
  return (
    <li aria-label={`${KINDS[kind].name}：${text}`}>
      <div class="ai7-line">
        <span class={rule.enabled ? "" : "ai7-off"}>
          <strong>{KINDS[kind].name}</strong> {text}
          {!!avoid.length && `（不用：${avoid.join("、")}）`}
          {!rule.enabled && " · 已停用"}
        </span>
        <button
          type="button"
          disabled={below}
          onClick={() => one.form.open({ ...at, value: ruleText(rule) })}
        >
          改
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void desk.toggle(rule, at)}
        >
          {rule.enabled ? "停用" : "启用"}
        </button>
        <button type="button" onClick={() => one.removing.set(true)}>
          删除
        </button>
      </div>
      <p class="ai7-subdued">
        {[
          note,
          topic && `主题：${topic}`,
          scope && `适用范围：${scope}`,
          applies_when && CONDITIONS[applies_when],
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {removing && (
        <div class="ai7-panel">
          <p>删掉这一条？以后的任务不再照它办。</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void desk.remove(rule, at)}
          >
            确认删除
          </button>
          <button type="button" onClick={() => desk.keep(rule)}>
            取消
          </button>
        </div>
      )}
      {!below && <Edit one={one} title="改这条规则" there={rule} />}
    </li>
  );
}

function Edit({
  one: { form },
  title,
  there,
}: {
  one: RuleForm;
  title: string;
  /** 清单里现在的样子。 */
  there?: BookRule;
}) {
  const app = useApp();
  const ready = useStore(app.link).state === "ready";
  const draft = useStore(form.draft);
  const said = useStore(form.said);
  const busy = useStore(form.busy) || !ready;
  if (!draft) return null;
  const { typed } = draft;
  const put = (change: Partial<RuleText>) =>
    form.change(change, { value: typed });
  const kind = KINDS[typed.kind];
  const moved = !!there && form.moved(ruleText(there)).length > 0;

  const field = (key: "text" | "note" | "topic" | "scope", label: string) => (
    <label>
      {label}
      <input
        value={typed[key]}
        onInput={(event) => put({ [key]: event.currentTarget.value })}
      />
    </label>
  );

  return (
    <form
      class="ai7-panel"
      aria-label={title}
      onSubmit={(event) => {
        event.preventDefault();
        if (typed.text.trim()) void form.save();
      }}
    >
      {moved && !said && (
        <p class="ai7-attention">
          这条规则在别处改过，上面是现在的样子。保存以前会先和你写的对一遍。
        </p>
      )}
      <label>
        种类
        <select
          value={typed.kind}
          onChange={(event) =>
            put({ kind: event.currentTarget.value as RuleKind })
          }
        >
          {(Object.keys(KINDS) as RuleKind[]).map((one) => (
            <option key={one} value={one}>
              {KINDS[one].name}
            </option>
          ))}
        </select>
      </label>
      {field("text", kind.text)}
      {kind.avoid && (
        <label>
          不用的写法（一行一个）
          <textarea
            rows={3}
            value={typed.avoid}
            onInput={(event) => put({ avoid: event.currentTarget.value })}
          />
        </label>
      )}
      {field("note", "依据或说明（可不填）")}
      {field("topic", "主题（可不填）")}
      {field("scope", "适用范围（可不填）")}
      <label>
        什么情况下才用
        <select
          value={typed.applies_when}
          onChange={(event) =>
            put({
              applies_when: event.currentTarget.value as RuleCondition | "",
            })
          }
        >
          <option value="">总是</option>
          {(Object.keys(CONDITIONS) as RuleCondition[]).map((one) => (
            <option key={one} value={one}>
              {CONDITIONS[one]}
            </option>
          ))}
        </select>
      </label>
      {said && (
        <p class="ai7-attention" role="alert">
          {said}
        </p>
      )}
      <button
        type="submit"
        class="primary"
        disabled={busy || !typed.text.trim()}
      >
        保存规则
      </button>
      <button type="button" onClick={form.giveUp}>
        取消
      </button>
    </form>
  );
}
