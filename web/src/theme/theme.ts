import { Store } from "../shell/store";
import "./theme.css";

/** 只有这两种外观，素玉是默认的。颜色在 `theme.css`。 */
export const THEMES = { jade: "素玉", paper: "暖纸" } as const;
export type Theme = keyof typeof THEMES;

const KEY = "ai7.theme";

export const theme = new Store<Theme>("jade");

/** 换上，下次打开还是它。 */
export function wear(name: Theme): void {
  localStorage.setItem(KEY, name);
  document.documentElement.dataset.theme = name;
  theme.set(name);
}

/** 打开时换上次的那一种。 */
export function wearLast(): void {
  const last = localStorage.getItem(KEY) ?? "";
  wear(Object.hasOwn(THEMES, last) ? (last as Theme) : "jade");
}
