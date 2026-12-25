import type { Credited } from "../../generated/Credited";
import type { CreditRole } from "../../generated/CreditRole";
import { Pages, type Query } from "./list";

/** 搜索、筛选和排序。 */
export function Find({
  query,
  onChange,
}: {
  query: Query;
  onChange: (query: Query) => void;
}) {
  const filter = (change: Partial<Query["filter"]>): void =>
    onChange({ ...query, filter: { ...query.filter, ...change } });
  return (
    <div class="ai7-book-search" role="search">
      <input
        type="search"
        aria-label="搜索"
        placeholder="书名、作者、责编、书系"
        value={query.search ?? ""}
        onInput={(event) =>
          onChange({ ...query, search: event.currentTarget.value || null })
        }
      />
      <Who
        role="author"
        label="作者"
        value={query.filter.author}
        onChange={(author) => filter({ author })}
      />
      <Who
        role="editor"
        label="责编"
        value={query.filter.editor}
        onChange={(editor) => filter({ editor })}
      />
      <label>
        书系
        <select
          onChange={(event) =>
            filter({
              series: (event.currentTarget.value || null) as never,
            })
          }
        >
          <option value="" selected={!query.filter.series}>
            全部
          </option>
          <Pages
            all
            op={{ name: "library.series", params: { after: null } }}
            render={(items) =>
              items.map((one) => (
                <option
                  key={one.id}
                  value={one.id}
                  selected={one.id === query.filter.series}
                >
                  {one.name}
                </option>
              ))
            }
          />
        </select>
      </label>
      <label>
        排序
        <select
          value={query.order}
          onChange={(event) =>
            onChange({
              ...query,
              order: event.currentTarget.value as Query["order"],
            })
          }
        >
          <option value="recent">最近处理的在前</option>
          <option value="title">按书名</option>
        </select>
      </label>
    </div>
  );
}

function Who({
  role,
  label,
  value,
  onChange,
}: {
  role: CreditRole;
  label: string;
  value: Credited | null;
  onChange: (who: Credited | null) => void;
}) {
  const current = value ? JSON.stringify(value) : "";
  return (
    <label>
      {label}
      <select
        onChange={(event) => {
          const chosen = event.currentTarget.value;
          onChange(chosen ? (JSON.parse(chosen) as Credited) : null);
        }}
      >
        <option value="" selected={!current}>
          全部
        </option>
        <Pages
          all
          op={{ name: "library.credits", params: { role, after: null } }}
          render={(items) =>
            items.map((one) => {
              const who = JSON.stringify(one.who);
              return (
                <option key={who} value={who} selected={who === current}>
                  {one.name}（{one.books} 本）
                </option>
              );
            })
          }
        />
      </select>
    </label>
  );
}
