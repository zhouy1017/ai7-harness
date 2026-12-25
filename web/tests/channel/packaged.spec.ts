import { readFileSync, rmSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { build } from "vite";
import { LINE_END } from "../support/keys";
import type { FromPage, ToPage } from "../support/shell";
import { buildShell, DataDir, Shell } from "../support/shell";

// 打包后的页面放在窗口里的那个地址下，带上正式的内容安全策略，经正式的 `tauriHost` 说话。
// 只有 Tauri 塞进页面的 `__TAURI_INTERNALS__` 是仿的。

const WEB = fileURLToPath(new URL("../..", import.meta.url));
const ORIGIN = "http://tauri.localhost";
const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
};

test("打包后的页面在正式的限制下能编辑保存，联不了网", async ({ page }) => {
  test.setTimeout(600_000);
  buildShell();
  const data = new DataDir();
  const dist = join(data.path, "dist");
  await build({ root: WEB, logLevel: "error", build: { outDir: dist } });
  const { app } = JSON.parse(
    readFileSync(join(WEB, "../desktop/tauri.conf.json"), "utf8"),
  );
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    const file = path === "/" ? "/index.html" : path;
    return route.fulfill({
      body: readFileSync(join(dist, file)),
      headers: {
        "content-type": TYPES[extname(file)]!,
        "content-security-policy": app.security.csp,
      },
    });
  });
  await page.addInitScript(fakeInternals);
  const violations: string[] = [];
  await page.exposeFunction("violated", (what: string) =>
    violations.push(what),
  );

  const shell = new Shell(data);
  await shell.attach(page);
  await page.goto(`${ORIGIN}/`);
  const status = page.getByRole("status");
  await expect(status).toHaveText("已保存");
  const title = page.locator(".ai7-editor p").first();
  await title.click();
  await page.keyboard.press(LINE_END);
  await page.keyboard.insertText("，打包后");
  await expect.poll(() => shell.commits.length).toBe(1);
  await expect(status).toHaveText("已保存");
  await expect(title).toHaveText("朝花夕拾，打包后");
  await expect(title).toHaveCSS("white-space", "pre-wrap");
  shell.askToClose();
  await expect.poll(() => shell.closeAnswers).toEqual([true]);
  expect(violations).toEqual([]);

  const reached = await page.evaluate(() =>
    fetch("http://127.0.0.1/").then(
      () => true,
      () => false,
    ),
  );
  expect(reached).toBe(false);
  await expect.poll(() => violations).toEqual(["connect-src"]);

  await shell.close();
  rmSync(dist, { recursive: true });
  data.remove();
});

/** 在页面里跑。接法照 `@tauri-apps/api` 的 `core.js`。 */
function fakeInternals(): void {
  const page = window as unknown as {
    isTauri: boolean;
    toShell: FromPage;
    fromShell: ToPage;
    violated(what: string): void;
    __TAURI_INTERNALS__: unknown;
  };
  document.addEventListener("securitypolicyviolation", (event) =>
    page.violated(event.effectiveDirective),
  );
  const callbacks = new Map<number, (message: unknown) => void>();
  const sent = new Map<number, number>();
  const deliver = (channel: number, message: unknown) => {
    const index = sent.get(channel) ?? 0;
    sent.set(channel, index + 1);
    callbacks.get(channel)!({ message, index });
  };
  let closeAsked = 0;
  page.fromShell = {
    frame: (connection, frame) =>
      deliver(connection, Uint8Array.from(frame).buffer),
    askToClose: () => deliver(closeAsked, null),
  };
  const channel = (text: string) => Number(text.replace("__CHANNEL__:", ""));
  const run = (command: string, args: unknown) => {
    if (command === "send") {
      return page.toShell({
        command,
        frame: Array.from(args as Uint8Array),
      });
    }
    const plain = JSON.parse(JSON.stringify(args));
    if (command === "connect") {
      closeAsked = channel(plain.closeAsked);
      return page.toShell({ command, connection: channel(plain.frames) });
    }
    return page.toShell({ command, ...plain });
  };
  page.isTauri = true;
  page.__TAURI_INTERNALS__ = {
    transformCallback(callback: (message: unknown) => void) {
      callbacks.set(callbacks.size + 1, callback);
      return callbacks.size;
    },
    unregisterCallback: (id: number) => callbacks.delete(id),
    async invoke(command: string, args: unknown) {
      const { error, value } = await run(command, args);
      if (error) throw error;
      return value;
    },
  };
}
