import { createContext } from "preact";
import { useContext, useLayoutEffect, useState } from "preact/hooks";
import type { ReadOp } from "../generated/ReadOp";
import type { ReadResult } from "../transport/client";
import type { App } from "./app";
import type { Reading } from "./cache";

export const AppContext = createContext<App | undefined>(undefined);
/** 这一页现在看得见。收起来的页不发请求，也不理键盘。 */
export const ShownContext = createContext(true);

export const useApp = (): App => useContext(AppContext)!;
export const useShown = (): boolean => useContext(ShownContext);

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
