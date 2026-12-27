// 备份和旧版导入的界面。设置页用 `DataSettings`；书库页没有书时用 `LegacyOffer`。

import { WhyShut } from "../../pages/library/shut";
import { useApp } from "../../shell/context";
import { useStore } from "../../shell/store";
import { Backup } from "./backup";
import "./data.css";
import { Legacy, useFound } from "./legacy";

export function DataSettings() {
  const { operations } = useApp();
  // 书库打不开时，备份和导入一件都做不成，按钮不摆出来。
  if (useStore(operations.system)?.data === "unavailable") {
    return <WhyShut cannot="书库现在打不开，备份和从旧版导入都做不了。" />;
  }
  return (
    <>
      <Backup />
      <Legacy />
    </>
  );
}

/** 书库里一本书也没有时：带编辑到设置页从旧版导入（FR-LIB-029）。 */
export function LegacyOffer() {
  const app = useApp();
  const { found } = useFound(undefined);
  const known = found === "failed" ? undefined : found;
  const words = known?.unfinished
    ? "上次从旧版导入没有导完。已经导进来的都在，可以接着导。"
    : known?.found
      ? "在这台电脑上找到了旧版的书稿，可以带进新版。"
      : "用过旧版？可以把旧版的书稿带进来。";
  return (
    <div class="ai7-data">
      <p>{words}</p>
      <button type="button" onClick={() => app.go({ page: "settings" })}>
        从旧版导入
      </button>
    </div>
  );
}
