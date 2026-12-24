import { isTauri } from "@tauri-apps/api/core";
import { tauriHost } from "../transport/tauri";
import { mountPage } from "./page";

const root = document.querySelector<HTMLElement>("#app")!;
// 只有在壳里才有服务可用。用浏览器直接打开时，就停在这里。
if (isTauri()) mountPage(root, tauriHost);
else root.textContent = "AI7";
