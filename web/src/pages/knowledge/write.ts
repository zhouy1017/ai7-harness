// 简报和规则的写入：没收到回话就查回执，不说成功，也不自己再点。

import { useRef, useState } from "preact/hooks";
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
