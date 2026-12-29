import { DataSettings } from "../../features/data";
import { ModelSettings } from "./models";
import "./settings.css";
import { useApp, useRead } from "../../shell/context";
import { useStore } from "../../shell/store";
import { theme, THEMES, type Theme, wear } from "../../theme/theme";

/**
 * 设置。先后照样稿：模型和账号、外观、数据与备份、开发者模式。
 *
 * 头尾两块的服务还没有做好，平常收着，也不去问，见 `App.showsUnfinished`。
 */
export function SettingsPage() {
  const app = useApp();
  const worn = useStore(theme);
  const { value } = useRead({ name: "system.status" });
  // 书库打不开时，设置也读写不了，原因由数据那一块说。
  const shut = useStore(app.operations.system)?.data === "unavailable";
  const models = useStore(app.showsUnfinished) && !shut;
  return (
    <div class="ai7-sheet ai7-settings">
      {models && <ModelSettings part="models" />}
      <fieldset>
        <legend>外观</legend>
        {(Object.keys(THEMES) as Theme[]).map((name) => (
          <label key={name}>
            <input
              type="radio"
              name="theme"
              checked={worn === name}
              onChange={() => wear(name)}
            />
            {THEMES[name]}
          </label>
        ))}
      </fieldset>
      <DataSettings />
      {models && <ModelSettings part="developer" />}
      {value && <p>版本 {value.service_version}</p>}
    </div>
  );
}
