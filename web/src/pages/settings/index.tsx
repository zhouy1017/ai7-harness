import { useRead } from "../../shell/context";
import { useStore } from "../../shell/store";
import { theme, THEMES, type Theme, wear } from "../../theme/theme";

/** 设置。现在只有外观和版本。 */
export function SettingsPage() {
  const worn = useStore(theme);
  const { value } = useRead({ name: "system.status" });
  return (
    <div class="ai7-sheet">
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
      {value && <p>版本 {value.service_version}</p>}
    </div>
  );
}
