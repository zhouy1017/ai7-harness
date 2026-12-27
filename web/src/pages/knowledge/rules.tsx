// 本书规则：加、改、停用、删除。

import { useState } from "preact/hooks";
import type { BookRule } from "../../generated/BookRule";
import type { Cursor } from "../../generated/Cursor";
import type { DataVersion } from "../../generated/DataVersion";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { RuleCondition } from "../../generated/RuleCondition";
import type { RuleId } from "../../generated/RuleId";
import type { RuleKind } from "../../generated/RuleKind";
import { useRead } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { randomId } from "../../transport/id";
import { useSame, useWrite } from "./write";
import { CONDITIONS, KINDS } from "./words";

export function Rules({ manuscript }: { manuscript: ManuscriptId }) {
  const [adding, setAdding] = useState(false);
  return (
    <section class="ai7-set" aria-label="本书规则">
      <h2>本书规则</h2>
      <p>只管这一本书。</p>
      <RulePage
        manuscript={manuscript}
        after={null}
        adding={adding}
        close={() => setAdding(false)}
      />
      {!adding && (
        <button type="button" onClick={() => setAdding(true)}>
          加一条规则
        </button>
      )}
    </section>
  );
}

function RulePage({
  manuscript,
  after,
  adding,
  close,
}: {
  manuscript: ManuscriptId;
  after: Cursor | null;
  adding: boolean;
  close: () => void;
}) {
  const op = { name: "rules.book", params: { manuscript, after } } as const;
  const { value, version, error } = useRead(op);
  const [more, setMore] = useState(false);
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
              <Row
                key={rule.id}
                manuscript={manuscript}
                rule={rule}
                version={version!}
              />
            ))}
          </ul>
          {value.next &&
            (more ? (
              <RulePage
                manuscript={manuscript}
                after={value.next}
                adding={false}
                close={close}
              />
            ) : (
              <button type="button" onClick={() => setMore(true)}>
                显示更多
              </button>
            ))}
          {adding && (
            <Edit manuscript={manuscript} version={version!} close={close} />
          )}
        </>
      )}
    </>
  );
}

function Row({
  manuscript,
  rule,
  version,
}: {
  manuscript: ManuscriptId;
  rule: BookRule;
  version: DataVersion;
}) {
  const { write, busy } = useWrite();
  const [mode, setMode] = useState<"edit" | "remove">();
  const { kind, text, avoid, note, topic, scope, applies_when } = rule;
  return (
    <li aria-label={`${KINDS[kind].name}：${text}`}>
      <div class="ai7-line">
        <span class={rule.enabled ? "" : "ai7-off"}>
          <strong>{KINDS[kind].name}</strong> {text}
          {!!avoid.length && `（不用：${avoid.join("、")}）`}
          {!rule.enabled && " · 已停用"}
        </span>
        <button type="button" onClick={() => setMode("edit")}>
          改
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void write({
              name: "rules.save",
              params: {
                manuscript,
                base: version,
                rules: [{ ...rule, enabled: !rule.enabled }],
              },
            })
          }
        >
          {rule.enabled ? "停用" : "启用"}
        </button>
        <button type="button" onClick={() => setMode("remove")}>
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
      {mode === "edit" && (
        <Edit
          manuscript={manuscript}
          rule={rule}
          version={version}
          close={() => setMode(undefined)}
        />
      )}
      {mode === "remove" && (
        <div class="ai7-panel">
          <p>删掉这一条？以后的任务不再照它办。</p>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void write({
                name: "rules.remove",
                params: { manuscript, base: version, rules: [rule.id] },
              })
            }
          >
            确认删除
          </button>
          <button type="button" onClick={() => setMode(undefined)}>
            取消
          </button>
        </div>
      )}
    </li>
  );
}

/** 一条规则存着的样子，和字段的先后无关。 */
const stamp = (rule: BookRule | undefined) =>
  rule && JSON.stringify(Object.entries(rule).sort());

function Edit({
  manuscript,
  rule,
  version,
  close,
}: {
  manuscript: ManuscriptId;
  rule?: BookRule;
  version: DataVersion;
  close: () => void;
}) {
  const { write, busy } = useWrite();
  // 打开时的样子和版本。
  const [from, setFrom] = useState(() => stamp(rule));
  const [base, setBase] = useState<DataVersion | undefined>(version);
  const [id] = useState(() => rule?.id ?? randomId<RuleId>());
  const [draft, setDraft] = useState(() => ({
    kind: rule?.kind ?? ("preference" as RuleKind),
    text: rule?.text ?? "",
    avoid: rule?.avoid.join("\n") ?? "",
    note: rule?.note ?? "",
    topic: rule?.topic ?? "",
    scope: rule?.scope ?? "",
    applies_when: rule?.applies_when ?? ("" as RuleCondition | ""),
    enabled: rule?.enabled ?? true,
  }));
  const put = (change: Partial<typeof draft>) =>
    setDraft({ ...draft, ...change });
  const same = useSame(draft);
  const kind = KINDS[draft.kind];
  const moved = !!rule && stamp(rule) !== from;

  function save(event: Event): void {
    event.preventDefault();
    if (!draft.text.trim()) return;
    const next: BookRule = {
      id,
      kind: draft.kind,
      text: draft.text.trim(),
      avoid: kind.avoid
        ? draft.avoid
            .split("\n")
            .map((one) => one.trim())
            .filter(Boolean)
        : [],
      note: draft.note.trim() || null,
      topic: draft.topic.trim() || null,
      scope: draft.scope.trim() || null,
      applies_when: draft.applies_when || null,
      enabled: draft.enabled,
    };
    const unchanged = same();
    void write(
      {
        name: "rules.save",
        params: {
          manuscript,
          // 加新的、这一条在别处没动过的，按最新的交。
          base: moved ? (base ?? version) : version,
          rules: [next],
        },
      },
      () => {
        if (unchanged()) return close();
        // 交出去以后又写过的，表单不关：刚存的是自己这一份，下回改同一条。
        setFrom(stamp(next));
        setBase(undefined);
      },
      () => setBase(undefined),
    );
  }

  const field = (key: "text" | "note" | "topic" | "scope", label: string) => (
    <label>
      {label}
      <input
        value={draft[key]}
        onInput={(event) => put({ [key]: event.currentTarget.value })}
      />
    </label>
  );

  return (
    <form
      class="ai7-panel"
      aria-label={rule ? "改这条规则" : "新的规则"}
      onSubmit={save}
    >
      {moved && (
        <p class="ai7-attention">
          这条规则在别处改过，上面是现在的样子。保存会用你这里写的换掉它。
        </p>
      )}
      <label>
        种类
        <select
          value={draft.kind}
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
            value={draft.avoid}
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
          value={draft.applies_when}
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
      <button
        type="submit"
        class="primary"
        disabled={busy || !draft.text.trim()}
      >
        保存规则
      </button>
      <button type="button" onClick={close}>
        取消
      </button>
    </form>
  );
}
