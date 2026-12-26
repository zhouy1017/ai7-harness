// 总库坏了：别的都打不开，只剩从整个书库的备份恢复。

import { useApp } from "../../shell/context";
import { useStore } from "../../shell/store";
import "./library.css";
import { Package } from "./package";

export function RestoreOnly() {
  const app = useApp();
  const { state } = useStore(app.link);
  return (
    <div class="ai7-sheet ai7-library">
      <p class="ai7-attention">
        书库的总目录坏了或者不见了，现在打不开书稿。软件没有去改动它们。可以从一份整个书库的备份恢复。
      </p>
      {state !== "ready" && <p role="status">正在重新打开…</p>}
      <Package restoreOnly />
    </div>
  );
}
