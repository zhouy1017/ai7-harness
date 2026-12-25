import { createHash } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { build } from "vite";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const ORIGIN = "http://tauri.localhost";
const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
};
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));

test("打包后带着原样的字体，稿件还没出来就开始装正文的", async ({ page }) => {
  const dist = join(ROOT, ".runtime", process.env.AI7_TASK_ID!, "fonts-dist");
  await build({
    root: join(ROOT, "web"),
    logLevel: "error",
    build: { outDir: dist, emptyOutDir: true },
  });
  const policy = read(join(ROOT, "desktop/tauri.conf.json")).app.security.csp;
  const served = new Map<string, string>();
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    const file = path === "/" ? "/index.html" : path;
    const body = readFileSync(join(dist, file));
    served.set(file, createHash("sha256").update(body).digest("hex"));
    return route.fulfill({
      body,
      headers: {
        "content-type": TYPES[extname(file)]!,
        "content-security-policy": policy,
      },
    });
  });
  await page.goto(`${ORIGIN}/`);
  // 这时没有稿件，正文的字体也要装好。
  const loaded = () =>
    page.evaluate(() =>
      [...document.fonts]
        .filter((face) => face.status === "loaded")
        .map((face) => `${face.family.replaceAll('"', "")} ${face.weight}`),
    );
  await expect.poll(loaded).toContain("Noto Serif SC 100 500");

  // 四个文件都用得上，内容和清单里的一样。
  await page.evaluate(() =>
    Promise.all([...document.fonts].map((face) => face.load())),
  );
  expect((await loaded()).toSorted()).toEqual([
    "Noto Sans SC 100 500",
    "Noto Sans SC 600 900",
    "Noto Serif SC 100 500",
    "Noto Serif SC 600 900",
  ]);
  const { files } = read(join(ROOT, "assets/fonts/manifest.json"));
  const fonts = [...served].filter(([file]) => file.endsWith(".woff2"));
  expect(fonts.map(([, digest]) => digest).toSorted()).toEqual(
    files.map((one: { sha256: string }) => one.sha256).toSorted(),
  );
  rmSync(dist, { recursive: true });
});
