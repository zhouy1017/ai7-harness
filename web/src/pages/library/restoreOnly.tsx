// 总库坏了：别的都打不开，只剩从整个书库的备份恢复。

import { useApp } from "../../shell/context";
import { useStore } from "../../shell/store";
import "./library.css";
import { Package } from "./package";
import { packageSession } from "./session";

export function RestoreOnly() {
  const app = useApp();
  const { state } = useStore(app.link);
  // 刚恢复完、服务还没重启的这一会儿，读到的仍是坏的，不再照着说。
  const { at } = useStore(packageSession(app).state).step;
  // 停下了的不会再自己打开，上面的提示会说怎么办。
  const reopening = state !== "ready" && state !== "stopped";
  // 换上来的服务还没说准，书库也许是好的：先不说它坏了，也不叫人恢复。
  const judged = useStore(app.operations.judged);
  const checking = state === "ready" && !judged;
  return (
    <div class="ai7-sheet ai7-library">
      {checking && at !== "restored" && <p role="status">正在核对书库…</p>}
      {!checking && at !== "restored" && (
        <p class="ai7-attention">
          书库的总目录坏了或者不见了，现在打不开书稿。软件没有去改动它们。可以从一份整个书库的备份恢复。
        </p>
      )}
      {reopening && <p role="status">正在重新打开…</p>}
      <Package restoreOnly />
    </div>
  );
}
