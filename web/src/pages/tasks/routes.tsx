// 一条线路怎么认、怎么叫，和“只这一次改用哪个模型”的选单。补查框和开始审阅的框共用。

import type { ComponentChildren } from "preact";
import { useRef } from "preact/hooks";
import type { Providers } from "../../generated/Providers";
import type { Route } from "../../generated/Route";
import type { Settings } from "../../generated/Settings";
import { TRACKS } from "./words";

/** 哪一条线路。记的是它，不是清单里的第几个：清单重读以后会变长变短。 */
export const idOf = ({ account, model }: Route) => `${account} ${model}`;

export function nameOf(
  route: Route,
  settings: Settings | undefined,
  providers: Providers | undefined,
): string {
  const account = settings?.accounts.find(({ id }) => id === route.account);
  const provider = providers?.providers.find(({ id }) => id === route.provider);
  const model = provider?.models.find(({ id }) => id === route.model);
  return [
    model?.name ?? route.model,
    account?.name ?? (settings && "已移除的账号"),
    provider?.site ? `${provider.name}${provider.site}` : provider?.name,
    TRACKS[route.track],
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * 编辑没有改选（`choice` 没变），用的线路 `used` 自己变了：说一句。思考强度这样的，名字里看不出来。
 * `used` 空着的是还没读到。
 */
export function useRoutesMoved(
  choice: string,
  used: unknown,
): ComponentChildren {
  const last = useRef<{ choice: string; used: string }>(undefined);
  const moved = useRef(false);
  if (used !== undefined) {
    const now = { choice, used: JSON.stringify(used) };
    if (last.current?.choice !== choice) moved.current = false;
    else if (last.current.used !== now.used) moved.current = true;
    last.current = now;
  }
  return moved.current && <p role="status">用的模型设置变了，再看一眼。</p>;
}

/** 不选就照设置。选的那一条后来没有了，就是没有选。 */
export function OnlyThisTime({
  others,
  picked,
  name,
  disabled = false,
  onPick,
}: {
  others: readonly Route[];
  picked: Route | undefined;
  name: (route: Route) => string;
  disabled?: boolean;
  onPick: (id: string) => void;
}) {
  return (
    <label>
      用哪个模型{" "}
      <select
        value={picked ? idOf(picked) : ""}
        disabled={disabled}
        onChange={(event) => onPick(event.currentTarget.value)}
      >
        <option value="">照设置</option>
        {others.map((route) => (
          <option key={idOf(route)} value={idOf(route)}>
            只这一次改用 {name(route)}
          </option>
        ))}
      </select>
    </label>
  );
}
