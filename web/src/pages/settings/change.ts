// 改设置：带上看到的是哪一版；没收到回话就照现有页面的做法查回执，不说成功，也不自己再点。

import { useRef, useState } from "preact/hooks";
import type { DataVersion } from "../../generated/DataVersion";
import type { SettingChange } from "../../generated/SettingChange";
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
  // 同一帧里点两下，状态还没有重画，用它挡住。
  const going = useRef(false);

  async function write(
    op: WriteOp,
    done?: () => unknown,
    failed?: (code: string) => unknown,
  ): Promise<void> {
    if (going.current) return;
    going.current = true;
    setBusy(true);
    await sure.write(op, {
      done: () => done?.(),
      failed: (caught) => {
        failed?.(toFailure(caught).error.code);
        app.fail(caught);
      },
      unsure:
        "和后台服务的连接断了，还不知道这次改动存上了没有。回到这里看看现在的样子。",
    });
    going.current = false;
    setBusy(false);
  }

  return { write, busy: busy || !ready, ready };
}

export const settingsChange = (
  base: DataVersion,
  changes: SettingChange[],
): WriteOp => ({ name: "settings.change", params: { base, changes } });
