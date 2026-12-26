import { expect, type Page, test as base } from "@playwright/test";
import { buildShell, DataDir, Shell } from "../../support/shell";

// 场景测试的起步：真的服务、正式的页面、一个空书库。

/** 一个数据目录上开着的软件。`restart` 以后 `page` 和 `shell` 都换了新的。 */
export class App {
  readonly data = new DataDir();
  #running: { page: Page; shell: Shell } | undefined;

  constructor(private readonly newPage: () => Promise<Page>) {}

  get page(): Page {
    return this.#running!.page;
  }

  get shell(): Shell {
    return this.#running!.shell;
  }

  /** `sample` 是开机就装好的公开样书；不给就是数据目录里现有的，新目录里一本也没有。 */
  async start(sample: string | null = null): Promise<void> {
    const page = await this.newPage();
    const shell = new Shell(this.data, sample);
    this.#running = { page, shell };
    await shell.open(page);
    // 接上服务以后，标题栏的状态才会空下来；正开着一本书时写的是“已保存”。
    await expect(page.locator("header").getByRole("status")).toHaveText(
      /^(已保存)?$/,
      { timeout: 30_000 },
    );
  }

  /** 关掉页面、壳和服务。数据留着。 */
  async stop(): Promise<void> {
    if (!this.#running) return;
    const { page, shell } = this.#running;
    this.#running = undefined;
    await shell.close();
    await page.close();
  }

  async restart(sample: string | null = null): Promise<void> {
    await this.stop();
    await this.start(sample);
  }
}

export const test = base.extend<{ app: App }, { built: void }>({
  // 一个进程编一次。头一次要现编，单独计时。
  built: [
    async ({}, use) => {
      buildShell();
      await use();
    },
    { scope: "worker", auto: true, timeout: 600_000 },
  ],
  app: [
    async ({ context }, use) => {
      const app = new App(() => context.newPage());
      try {
        await app.start();
        await use(app);
      } finally {
        // 先关掉，不然数据目录删不掉。
        await app.stop();
        app.data.remove();
      }
    },
    { timeout: 60_000 },
  ],
});
