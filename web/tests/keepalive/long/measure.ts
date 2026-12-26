// 一本书的长稿实测：真的服务、真的页面、不显示窗口的浏览器。由 `tools/perf/long.py` 叫，也可以单独跑：
//
//     node web/tests/keepalive/long/measure.ts <服务程序> <数据目录> <编好的页面> [轮数] [chromium|webkit]
//
// 结果是一行 JSON。数的是毫秒和 MB。

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page, webkit } from "@playwright/test";

const ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const [program, data, dist, rounds = "1", engine = "chromium"] =
  process.argv.slice(2) as [string, string, string, string?, string?];
const protocol = Number(
  /PROTOCOL_VERSION = (\d+)/.exec(
    readFileSync(join(ROOT, "web/src/generated/constants.ts"), "utf8"),
  )![1],
);
const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
};

function framed(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message));
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  return Buffer.concat([head, body]);
}

/** 起一个服务，把它的标准输入输出接到页面上。页面一来接就起新的。 */
let service: ChildProcess | undefined;
function serve(response: ServerResponse): void {
  service = spawn(program, ["--data-dir", data], {
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  response.writeHead(200, { "content-type": "application/octet-stream" });
  service.stdout!.pipe(response);
  const hello = { type: "hello", protocol, client_version: "0.9.0" };
  service.stdin!.write(framed(hello));
}

async function stop(): Promise<void> {
  const running = service;
  if (!running || running.exitCode !== null) return;
  await new Promise((done) => {
    running.once("exit", done);
    running.stdin!.end();
  });
}

const server = createServer((request, response) => {
  if (request.url === "/frames") return serve(response);
  if (request.url === "/send") {
    const all: Buffer[] = [];
    request.on("data", (one) => all.push(one));
    request.on("end", () => {
      service!.stdin!.write(Buffer.concat(all));
      response.writeHead(204).end();
    });
    return;
  }
  try {
    const file = readFileSync(join(dist, request.url!));
    const type = TYPES[extname(request.url!)] ?? "application/octet-stream";
    response.writeHead(200, { "content-type": type }).end(file);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const { port } = server.address() as AddressInfo;
const url = `http://127.0.0.1:${port}/tests/keepalive/long/index.html`;

const at = (sorted: number[], part: number) =>
  Math.round(
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))]! * 10,
  ) / 10;
function spread(all: number[]) {
  const sorted = all.toSorted((a, b) => a - b);
  return { mid: at(sorted, 0.5), p95: at(sorted, 0.95), max: at(sorted, 1) };
}

const saved = (page: Page) =>
  page
    .getByRole("status")
    .filter({ hasText: /^已保存$/ })
    .waitFor({ timeout: 120_000 });

/** 光标放到这一段中间，滚到看得见。 */
async function goTo(page: Page, part: number): Promise<void> {
  await page.evaluate((part) => {
    const editor = window.app.current!.editor!;
    const all = editor.paragraphs();
    const one = all[Math.floor((all.length - 1) * part)]!;
    const start = Math.floor(one.text.length / 2);
    editor.reveal({ paragraph: one.id, start, end: start });
    editor.focus();
  }, part);
  await page.waitForTimeout(400);
}

/** 按 60 下，量每一下到画出来，和页面自己忙了多久。 */
async function typing(page: Page, key: string, times: number) {
  const cdp =
    engine === "chromium"
      ? await page.context().newCDPSession(page)
      : undefined;
  await cdp?.send("Performance.enable");
  const busy = async () => {
    const all = await cdp?.send("Performance.getMetrics");
    const of = (name: string) =>
      all!.metrics.find((one) => one.name === name)!.value * 1000;
    if (!all) return undefined;
    return [
      of("TaskDuration"),
      of("ScriptDuration"),
      of("LayoutDuration"),
      of("RecalcStyleDuration"),
    ];
  };
  const before = await busy();
  await page.evaluate(() => window.taken.start());
  for (let nth = 0; nth < times; nth += 1) {
    await page.keyboard.press(key);
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(100);
  const taken = await page.evaluate(() => window.taken.stop());
  const after = await busy();
  const [task, script, layout, style] = (after ?? []).map(
    (one, nth) => Math.round(((one - before![nth]!) / times) * 10) / 10,
  );
  return {
    ...(taken.length > 0 && spread(taken)),
    times: taken.length,
    ...(after && { each: { task, script, layout, style } }),
  };
}

async function rolling(page: Page) {
  await page.mouse.move(500, 400);
  await page.evaluate(() => window.taken.frames());
  for (let nth = 0; nth < 40; nth += 1) {
    await page.mouse.wheel(0, 100);
    await page.waitForTimeout(30);
  }
  return spread(await page.evaluate(() => window.taken.stop()));
}

const memory = (pids: number[]): number =>
  Number(
    execFileSync(process.platform === "win32" ? "python" : "python3", [
      join(ROOT, "tools/perf/long.py"),
      "--memory",
      ...pids.map(String),
    ]).toString(),
  );

/** 从打开页面到稿件画出来、能编辑。 */
async function open(page: Page): Promise<number> {
  await page.goto(url);
  await saved(page);
  return page.evaluate(async () => {
    await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
    return Math.round(performance.now());
  });
}

async function round() {
  const launched = await (engine === "webkit" ? webkit : chromium).launch();
  const page = await launched.newPage({
    viewport: { width: 1280, height: 800 },
  });
  page.on("pageerror", (error) => console.error("页面出错：", error));
  /** 全部进程的，和其中页面的。 */
  const used = async () => {
    if (engine !== "chromium") return undefined;
    const cdp = await launched.newBrowserCDPSession();
    const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
    const pages = processInfo.filter(({ type }) => type === "renderer");
    const all = [...processInfo.map(({ id }) => id), service!.pid!];
    return { all: memory(all), page: memory(pages.map(({ id }) => id)) };
  };
  try {
    const first = await open(page);
    const opened = await used();
    // 读稿件时用过的，浏览器想起来才回收。回收以后才是稿件自己占的。
    const cdp =
      engine === "chromium" && (await page.context().newCDPSession(page));
    if (cdp) await cdp.send("HeapProfiler.collectGarbage");
    const settled = await used();
    const size = await page.evaluate(() => {
      const all = window.app.current!.editor!.paragraphs();
      const characters = all.reduce((sum, { text }) => sum + text.length, 0);
      return { paragraphs: all.length, characters };
    });
    const keys: Record<string, unknown> = {};
    for (const [name, part] of [
      ["start", 0],
      ["middle", 0.5],
      ["end", 1],
    ] as const) {
      await goTo(page, part);
      keys[name] = await typing(page, "x", 60);
    }
    await goTo(page, 0.5);
    const enter = await typing(page, "Enter", 10);
    await saved(page);
    const wheel = await rolling(page);
    const typed = await used();
    // 页面先走，不然服务一停它就又接。
    await page.goto("about:blank");
    await stop();
    const again = await open(page);
    return {
      size,
      first,
      again,
      keys,
      enter,
      wheel,
      memory: { opened, settled, typed },
    };
  } finally {
    await launched.close();
    await stop();
  }
}

const results = [];
for (let nth = 0; nth < Number(rounds); nth += 1) results.push(await round());
console.log(JSON.stringify(results));
server.closeAllConnections();
server.close();
