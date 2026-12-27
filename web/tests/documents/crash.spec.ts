// 软件被强行结束（崩掉、任务管理器里结束）：打过的字重开还在。
//
// 别的用例的刷新测不出这一样：localStorage 刷新时还在，强行结束时多半还没落盘。

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Browser,
  chromium,
  expect,
  type Page,
  test,
} from "@playwright/test";
import { LINE_END } from "../support/keys";
import { left, openDoc, para as paraOf } from "./helpers";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function start(profile: string) {
  const child = spawn(
    chromium.executablePath(),
    [
      "--headless=new",
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      // 崩溃上报另起的进程不在这棵树里，会一直占着目录。
      "--disable-breakpad",
      "--disable-crash-reporter",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { detached: process.platform !== "win32" },
  );
  const address = await new Promise<string>((resolve, reject) => {
    let said = "";
    child.stderr.on("data", (chunk) => {
      said += chunk;
      const found = said.match(/DevTools listening on (ws:\S+)/);
      if (found) resolve(found[1]!);
    });
    child.on("exit", () => reject(new Error(said)));
  });
  const browser = await chromium.connectOverCDP(address);
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const session = await browser.newBrowserCDPSession();
  /** 连同它的子进程一起结束，不给收尾的机会。 */
  const kill = async (): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    // 存盘的是另外的进程：它们都没了，目录才算放开。
    const { processInfo } = await session.send("SystemInfo.getProcessInfo");
    if (process.platform === "win32") {
      // 照进程号一个个结束：taskkill 在这里要跑好几秒。
      for (const id of [child.pid!, ...processInfo.map(({ id }) => id)]) {
        // 赶在前头自己退了的会报错；都没了没有，看下面那一句。
        try {
          process.kill(id, "SIGKILL");
        } catch {}
      }
    } else process.kill(-child.pid!, "SIGKILL");
    await exited;
    await expect
      .poll(() => processInfo.filter(({ id }) => alive(id)))
      .toEqual([]);
  };
  return { browser, kill };
}

async function press(browser: Browser, base: string): Promise<Page> {
  const page = await browser.contexts()[0]!.newPage();
  await page.setViewportSize({ width: 1440, height: 900 });
  // 浏览器刚起来时，头一次打开偶尔被它自己打断。
  await expect(async () => {
    await page.goto(`${base}/tests/documents/page.html`);
  }).toPass();
  await expect(page.getByRole("status").first()).toHaveText("已保存");
  await page.evaluate(() => window.app.showsUnfinished.set(true));
  await page.getByRole("button", { name: "文档", exact: true }).click();
  await openDoc(page, "新闻稿");
  return page;
}

// 自己起一个 Chromium：项目用哪个浏览器，这一条查的都是它。
test("存不进服务时打的字，软件被强行结束再开还在", async ({ baseURL }) => {
  // 两起两杀一个浏览器，机器忙的时候半分钟不够。
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), "ai7-crash-"));
  let one = await start(profile);
  try {
    let page = await press(one.browser, baseURL!);
    await page.evaluate(() => window.fake.hold("documents.save"));
    const para = () => paraOf(page);
    await para().click();
    await para().press(LINE_END);
    await page.keyboard.type("强行结束以前打的。");
    // 说了记下了的，马上强行结束也在。
    await expect.poll(() => left(page)).toMatchObject([{ stored: true }]);
    await one.kill();

    one = await start(profile);
    page = await press(one.browser, baseURL!);
    // 刚被结束过的库，机器忙时头一次打开要等一会儿。
    await expect(para()).toHaveValue("新闻稿第二版。强行结束以前打的。", {
      timeout: 40_000,
    });
  } finally {
    await one.kill();
    // 浏览器的目录偶尔还没放开：删不掉不算这一条没过。
    try {
      rmSync(profile, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 300,
      });
    } catch {}
  }
});
