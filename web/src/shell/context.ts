import { createContext } from "preact";
import { useContext, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ReadOp } from "../generated/ReadOp";
import type { ReadResult } from "../transport/client";
import type { App } from "./app";
import type { Reading } from "./cache";
import type { Route } from "./routes";

export const AppContext = createContext<App | undefined>(undefined);
/** 这一页现在看得见。收起来的页不发请求，也不理键盘。 */
export const ShownContext = createContext(true);

export const useApp = (): App => useContext(AppContext)!;
export const useShown = (): boolean => useContext(ShownContext);

/**
 * 这一页填了还没有存、本机也没有记着的东西，登记上：关窗口以前会问，断开时也说得到。
 *
 * `what` 是跟编辑怎么叫它，后面接“还没有存好”；空着就是现在没有。`typed` 是现在填的样子，变一下算
 * 又改了一次。`route` 是回到哪一页能接着填。组件拆掉，填的跟着没了，登记也收走。
 */
export function useUnstored(
  what: string | undefined,
  typed: unknown,
  route: Route,
): void {
  const app = useApp();
  const [at] = useState(() => ({}));
  const now = what && JSON.stringify(typed);
  useLayoutEffect(
    () => app.holdUnstored(at, what ? { what, route } : undefined),
    [what, now],
  );
  useLayoutEffect(() => () => app.holdUnstored(at, undefined), []);
}

/**
 * 在组件里读一份数据，变了就重画。`op` 空着就不读。
 *
 * 页面收起来时停下，手里的照旧留着；回来时旧了才核对。参数换了，在新的读到以前是空的。
 */
export function useRead<Name extends ReadOp["name"]>(
  op: Extract<ReadOp, { name: Name }> | undefined,
): Reading<ReadResult<Name>> {
  const { cache } = useApp();
  const shown = useShown();
  const key = op && JSON.stringify(op);
  const [read, setRead] = useState<{
    key: string | undefined;
    reading: Reading<ReadResult<Name>>;
  }>({ key, reading: {} });
  useLayoutEffect(() => {
    if (!op || !shown) return;
    return cache.watch<Name>(op, (reading) =>
      setRead((last) =>
        last.key === key && last.reading === reading ? last : { key, reading },
      ),
    );
  }, [cache, key, shown]);
  return read.key === key ? read.reading : {};
}

/**
 * 和 `useRead` 一样，读空了的时候先给上一次读到的；`error` 总是这一次的。摆着表单的地方用它：
 * 页面收久了，缓存不再留着这一份，回来时从头读，照“读到了才画”会把没存的字连表单一起卸掉。
 * 参数换了是另一份，不拿原来的顶。
 */
export function useKept<Name extends ReadOp["name"]>(
  op: Extract<ReadOp, { name: Name }>,
): Reading<ReadResult<Name>> {
  const reading = useRead<Name>(op);
  const key = JSON.stringify(op);
  const last = useRef({ key, reading });
  if (reading.value !== undefined || last.current.key !== key) {
    last.current = { key, reading };
  }
  const { error: _, ...kept } = last.current.reading;
  return reading.error ? { ...kept, error: reading.error } : kept;
}
