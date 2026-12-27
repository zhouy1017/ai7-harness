// 简报和规则的写入：没收到回话就查回执，不说成功，也不自己再点。

import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { WriteOp } from "../../generated/WriteOp";
import { useApp } from "../../shell/context";
import { useStore } from "../../shell/store";
import { toFailure } from "../../transport/host";
import { useSureWrite } from "../library/sureWrite";

export function useWrite() {
  const app = useApp();
  const sure = useSureWrite();
  const ready = useStore(app.link).state === "ready";
  const [busy, setBusy] = useState(false);
  const going = useRef(false);

  /** `stale` 是服务说看到的那一版已经过时。 */
  async function write(
    op: WriteOp,
    done?: () => unknown,
    stale?: () => unknown,
  ): Promise<void> {
    if (going.current) return;
    going.current = true;
    setBusy(true);
    await sure.write(op, {
      done: () => done?.(),
      failed: (caught) => {
        if (toFailure(caught).error.code === "EDIT_STALE") stale?.();
        app.fail(caught);
      },
      unsure:
        "和后台服务的连接断了，还不知道这次改动存上了没有。回到这里看看现在的样子。",
    });
    going.current = false;
    setBusy(false);
  }

  return { write, busy: busy || !ready };
}

/**
 * 交出去的那一刻记下眼前填的，办成时问它：还是不是那一份。存的途中、断开以后接着写过的，
 * 和这一张已经收起来的（收掉会关到后开的那一张上），都答不是：不清掉，也不关。
 */
export function useSame(typed: unknown): () => () => boolean {
  const now = useRef({ typed: "", gone: false });
  now.current.typed = JSON.stringify(typed) ?? "";
  useLayoutEffect(() => () => void (now.current.gone = true), []);
  return () => {
    const sent = now.current.typed;
    return () => !now.current.gone && now.current.typed === sent;
  };
}
