import { useEffect, useRef } from "preact/hooks";
import type { DocumentDetail } from "../../generated/DocumentDetail";
import type { ReadOp } from "../../generated/ReadOp";
import type { ServiceError } from "../../generated/ServiceError";
import { useApp, useShown } from "../../shell/context";
import type { Whole } from "../versions/reading";
import type { HandEdits } from "./edits";
import { same } from "./model";

/** 清单重读、还没有拼齐的时候，先照上一份摆，不然正打字的框会跟着拆掉。换了 `of` 不算。 */
export function useSteady<Item>(
  now: Whole<Item> | undefined,
  of: string,
): Whole<Item> | undefined {
  const last = useRef<{ of: string; whole: Whole<Item> } | undefined>(
    undefined,
  );
  if (now) last.current = { of, whole: now };
  return last.current?.of === of ? last.current.whole : undefined;
}

/**
 * 读到的这一份，是不是现在这个服务进程里读的。换了进程、这本书重新装过以后，手里先摆着的是旧的那份，
 * 缓存说不出它是什么时候读的：等它换上新的，或者另读一次对上了，才算数。
 */
export function useFresh(
  edits: HandEdits,
  op: Extract<ReadOp, { name: "documents.one" }>,
  value: DocumentDetail | undefined,
  error: ServiceError | undefined,
): boolean {
  const { client } = useApp();
  const shown = useShown();
  const { turn } = edits;
  const first = useRef<{ turn: number; value: DocumentDetail } | undefined>(
    undefined,
  );
  if (value && first.current?.turn !== turn) first.current = { turn, value };
  // 眼看着换上来的，一定是现在读的。
  if (value && value !== first.current!.value) edits.markFresh(value);
  const fresh = !value || edits.isFresh(value);
  useEffect(() => {
    if (fresh || !shown) return;
    let current = true;
    const check = async () => {
      const read = await client.read(op);
      if (current && same(read!.value, value)) edits.markFresh(value, true);
    };
    // 没读成的，下次接上、重读时再来。
    check().catch(() => {});
    return () => {
      current = false;
    };
  }, [fresh, shown, turn, value, error]);
  return fresh;
}
