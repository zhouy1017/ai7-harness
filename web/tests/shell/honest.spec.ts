import { expect, type Page, test } from "@playwright/test";

// 出错、断开、打不开时，页面说的和真发生的一样。

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const alert = (page: Page) => page.getByRole("alert");
const bar = (page: Page) => page.locator(".ai7-bar").getByRole("status");
const corner = (page: Page) => page.locator(".ai7-corner");
const asked = (page: Page, name: string) =>
  page.evaluate(
    (name) => window.fake.calls.filter(({ op }) => op.name === name).length,
    name,
  );

/** 走到“建这本书”那一步，发出去还没有回话就断开。 */
async function createThenDrop(page: Page): Promise<void> {
  await page.goto("/tests/support/app.html");
  await expect(bar(page)).toHaveText("已保存");
  await page.evaluate(() => {
    const none = () => ({ items: [], unreadable: [], next: null });
    window.fake.on("library.series", none);
    window.fake.on("library.credits", none);
    window.fake.on("library.people", none);
    window.fake.on("library.create_book", () => {});
    window.fake.on("library.book", () => ({
      summary: window.fake.books[1]!.summary,
      people: [],
      credits: null,
      created_at: 0,
    }));
    window.fake.hold("library.create_book");
  });
  await button(page, "书库").click();
  await button(page, "新建一本书").click();
  await page.getByLabel("书名").fill("新书");
  await button(page, "建这本书").click();
  await expect.poll(() => asked(page, "library.create_book")).toBe(1);
  const before = await asked(page, "system.status");
  await page.evaluate(() => window.fake.disconnect());
  await expect.poll(() => asked(page, "system.status")).toBeGreaterThan(before);
  await expect(bar(page)).not.toContainText("正在重新连接");
}

test("重新接上以后，“还不知道办成了没有”还在，编辑收起才没有", async ({
  page,
}) => {
  await createThenDrop(page);
  await expect(alert(page)).toContainText("还不知道刚才那件事办成了没有");
  await page.waitForTimeout(300);
  await expect(alert(page)).toContainText("还不知道刚才那件事办成了没有");
  await button(page, "知道了").click();
  await expect(page.locator(".ai7-notice")).toBeHidden();
});

test("后来自己再点一次办成了，那句“还不知道”收走", async ({ page }) => {
  await createThenDrop(page);
  await expect(alert(page)).toContainText("还不知道刚才那件事办成了没有");
  await page.evaluate(() => window.fake.release("library.create_book"));
  await button(page, "建这本书").click();
  await expect(page.locator(".ai7-notice")).toBeHidden();
});

/** 服务起来时一直答“正在打开”，书目等到读请求超时。 */
async function openPreparing(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      fake.data = { data: "preparing", unlisted: null };
      fake.on("library.books", () => {
        if (fake.data.data === "ready") {
          return {
            items: fake.books.map(({ summary }) => summary),
            unreadable: [],
            next: null,
          };
        }
        if (fake.data.data === "unavailable") {
          throw window.failure(
            { code: "STORAGE_FAILED", reason: { kind: "upgrade_failed" } },
            { next: "restart_app" },
          );
        }
        throw window.failure(
          { code: "TIMED_OUT", reason: { kind: "nothing_written" } as never },
          { next: "retry", retryable: true },
        );
      });
    };
  });
  await page.goto("/tests/support/app.html");
  await expect.poll(() => asked(page, "library.books")).toBeGreaterThan(1);
}

test("打开得比读请求的时限还久：自己接着读，好了就进到书里", async ({
  page,
}) => {
  await openPreparing(page);
  await page.evaluate(() => {
    window.fake.data = { data: "ready", unlisted: null };
  });
  await expect(bar(page)).toHaveText("已保存");
  await expect(page.locator(".ai7-bar h1")).toHaveText("桂花巷");
  await expect(page.locator(".ai7-notice")).toBeHidden();
});

test("打开得久、最后没打开成：不停在“正在打开”", async ({ page }) => {
  await openPreparing(page);
  await page.evaluate(() => {
    window.fake.data = { data: "unavailable", unlisted: null };
  });
  await expect(bar(page)).toHaveText("书库打不开");
  await expect(alert(page)).toContainText("换成新格式时没有做成");
  await expect(button(page, "再试一次")).toHaveCount(0);
});

test("备份写完、结果还没取到：角上先不说写好了", async ({ page }) => {
  await page.goto("/tests/support/app.html");
  await expect(bar(page)).toHaveText("已保存");
  await page.evaluate(() => {
    window.fake.operation("a", { kind: { name: "backup.write" } });
    window.fake.hold("system.status");
    window.fake.operation("a", {
      status: { state: "ended", end: { result: "succeeded" } },
    });
  });
  await page.waitForTimeout(200);
  await expect(corner(page)).not.toContainText("备份已经写好");
  await page.evaluate(() => {
    window.fake.operation(
      "a",
      {},
      {
        name: "backup.write",
        value: { result: "written", books: 2, missing: [] } as never,
      },
    );
    window.fake.release("system.status");
  });
  await expect(corner(page)).toContainText("备份已经写好。");
});

test("建书时断开，点“查一下现在的情况”只查不建，查到了进那本书", async ({
  page,
}) => {
  await createThenDrop(page);
  await button(page, "查一下现在的情况").click();
  await expect(page.getByRole("heading", { name: "《渡口》" })).toBeVisible();
  await expect(page.locator(".ai7-notice")).toBeHidden();
  expect(await asked(page, "library.create_book")).toBe(1);
});

test("查下来没有建成：照实说，不替编辑建", async ({ page }) => {
  await createThenDrop(page);
  await page.evaluate(() =>
    window.fake.on("library.book", () => {
      throw window.failure({ code: "NOT_FOUND", reason: { kind: "book" } });
    }),
  );
  await button(page, "查一下现在的情况").click();
  await expect(alert(page)).toContainText("《新书》没有建成，可以再建一次");
  await expect(button(page, "建这本书")).toBeEnabled();
  expect(await asked(page, "library.create_book")).toBe(1);
});

test("说了不建了，那条提示和按钮一起收走，重建只多一本", async ({ page }) => {
  await createThenDrop(page);
  await page.evaluate(() => window.fake.release("library.create_book"));
  await button(page, "不建了").click();
  await button(page, "不要了，回书库").click();
  await expect(page.locator(".ai7-notice")).toBeHidden();
  await button(page, "新建一本书").click();
  await page.getByLabel("书名").fill("新书");
  await button(page, "建这本书").click();
  await expect.poll(() => asked(page, "library.create_book")).toBe(2);
  await expect(page.locator(".ai7-notice")).toBeHidden();
});

test("还在建就说不建了，随后断开：不摆会再建一次的按钮", async ({ page }) => {
  await page.goto("/tests/support/app.html");
  await expect(bar(page)).toHaveText("已保存");
  await page.evaluate(() => {
    window.fake.on("library.series", () => ({
      items: [],
      unreadable: [],
      next: null,
    }));
    window.fake.on("library.create_book", () => {});
    window.fake.hold("library.create_book");
  });
  await button(page, "书库").click();
  await button(page, "新建一本书").click();
  await page.getByLabel("书名").fill("新书");
  await button(page, "建这本书").click();
  await expect.poll(() => asked(page, "library.create_book")).toBe(1);
  await button(page, "不建了").click();
  await button(page, "不要了，回书库").click();
  await page.evaluate(() => window.fake.disconnect());
  await expect(alert(page)).toContainText("还不知道刚才那件事办成了没有");
  await expect(button(page, "查一下现在的情况")).toHaveCount(0);
});

test("这一处没有办法查的，不摆“查一下现在的情况”", async ({ page }) => {
  await page.goto("/tests/support/app.html");
  await expect(bar(page)).toHaveText("已保存");
  await page.evaluate(() => {
    window.app.fail(
      window.failure(
        { code: "OUTCOME_UNKNOWN", reason: { kind: "unanswered" } },
        { next: "check_status" },
      ),
    );
  });
  await expect(alert(page)).toContainText("还不知道刚才那件事办成了没有");
  await expect(button(page, "查一下现在的情况")).toHaveCount(0);
});

/** 状态从现在起一律超时，记下每次是什么时候问的。 */
const statusFails = (page: Page) =>
  page.evaluate(() => {
    const asked: number[] = [];
    Object.assign(window, { asked });
    window.fake.on("system.status", () => {
      asked.push(performance.now());
      throw window.failure({
        code: "TIMED_OUT",
        reason: { kind: "nothing_written", limit_ms: 30000 },
      });
    });
  });

test("还在打开时又断了一次：旧的那一轮停下，新接上的只有一串在问", async ({
  page,
}) => {
  await openPreparing(page);
  const before = await asked(page, "system.status");
  await page.evaluate(() => window.fake.disconnect());
  // 这一轮问过两次，正隔着一秒等下一次。
  await expect
    .poll(() => asked(page, "system.status"))
    .toBeGreaterThanOrEqual(before + 2);
  await statusFails(page);
  await page.evaluate(() => window.fake.disconnect());
  await page.waitForTimeout(4500);
  const times = await page.evaluate(
    () => (window as unknown as { asked: number[] }).asked,
  );
  // 接上那一下，找上次那本书的也会问一次，挨在一起。过了那一下，每次隔一秒。
  const later = times.filter((one) => one - times[0]! > 800);
  expect(later.length).toBeGreaterThan(2);
  for (let nth = 1; nth < later.length; nth += 1) {
    expect(later[nth]! - later[nth - 1]!).toBeGreaterThan(900);
  }
});

test("重连后才知道书库打不开：没等到回话的那件事还在，还能查", async ({
  page,
}) => {
  await createThenDrop(page);
  await expect(button(page, "查一下现在的情况")).toBeVisible();
  await page.evaluate(() => {
    const { fake, failure } = window;
    let left = 1;
    fake.on("system.status", () => {
      if (left-- > 0) {
        throw failure({
          code: "TIMED_OUT",
          reason: { kind: "nothing_written", limit_ms: 30000 },
        });
      }
      return {
        service_version: "0.0.0",
        library_format: 1,
        data: "unavailable" as const,
        unlisted: null,
        operations: [],
      };
    });
    fake.on("library.books", () => {
      throw failure(
        { code: "STORAGE_FAILED", reason: { kind: "upgrade_failed" } },
        { next: "restart_app" },
      );
    });
    fake.disconnect();
  });
  const notices = page.locator(".ai7-notice");
  await expect(notices.getByText("换成新格式时没有做成")).toHaveCount(1);
  await expect(notices.getByText("还不知道刚才那件事办成了没有")).toHaveCount(
    1,
  );
  await button(page, "查一下现在的情况").click();
  await expect.poll(() => asked(page, "library.book")).toBeGreaterThan(0);
  expect(await asked(page, "library.create_book")).toBe(1);
});

test("书库打不开，重连后状态一直读不成：不照旧的再说一遍，不挤掉新的提示", async ({
  page,
}) => {
  await openPreparing(page);
  await page.evaluate(() => {
    window.fake.data = { data: "unavailable", unlisted: null };
  });
  await expect(alert(page)).toContainText("换成新格式时没有做成");
  await statusFails(page);
  await page.evaluate(() => window.fake.disconnect());
  await expect
    .poll(() => page.evaluate(() => window.app.link.value.state))
    .toBe("ready");
  // 刚接上，找上次那本书时会说一次。
  await page.waitForTimeout(600);
  await page.evaluate(() => void window.app.tell("另一件事的话"));
  const books = await asked(page, "library.books");
  await page.waitForTimeout(2500);
  await expect(alert(page)).toContainText("另一件事的话");
  expect(await asked(page, "library.books")).toBe(books);
});

for (const old of ["unavailable", "restore_only"] as const) {
  for (const chosen of [false, true]) {
    test(`原来${old === "unavailable" ? "打不开" : "只能恢复"}，重连后头几次状态和书目都超时，后来好了：${chosen ? "编辑已经去了别的页，不拉回来" : "自己进到书里"}`, async ({
      page,
    }) => {
      await page.addInitScript((data) => {
        window.beforeOpen = (fake) => {
          fake.data = { data, unlisted: null };
          fake.on("library.books", () => {
            if (fake.data.data === "ready") {
              return {
                items: fake.books.map(({ summary }) => summary),
                unreadable: [],
                next: null,
              };
            }
            throw window.failure(
              { code: "STORAGE_FAILED", reason: { kind: "upgrade_failed" } },
              { next: "restart_app" },
            );
          });
        };
      }, old);
      await page.goto("/tests/support/app.html");
      const data = () =>
        page.evaluate(() => window.app.operations.system.value?.data);
      await expect.poll(data).toBe(old);
      await page.evaluate(() => {
        const { fake } = window;
        fake.data = { data: "ready", unlisted: null };
        fake.timeouts.set("system.status", 3);
        fake.timeouts.set("library.books", 1);
        fake.disconnect();
      });
      if (chosen) {
        await expect
          .poll(() => page.evaluate(() => window.app.link.value.state))
          .toBe("ready");
        await page.evaluate(() => window.app.go({ page: "library" }));
      }
      await expect.poll(data).toBe("ready");
      await expect(page.locator(".ai7-notice")).toBeHidden();
      const at = () => page.evaluate(() => window.app.route.value?.page);
      if (chosen) {
        await page.waitForTimeout(500);
        expect(await at()).toBe("library");
      } else await expect.poll(at).toBeTruthy();
    });
  }
}

for (const old of ["unavailable", "restore_only"] as const) {
  for (const now of ["ready", old] as const) {
    test(`原来${old === "unavailable" ? "打不开" : "只能恢复"}，重连后状态还没答：不照旧的说坏了、叫人恢复；答了${now === "ready" ? "是好的" : "还是坏的"}再照它摆`, async ({
      page,
    }) => {
      await page.addInitScript((data) => {
        window.beforeOpen = (fake) => {
          fake.data = { data, unlisted: null };
          fake.on("library.books", () => {
            throw window.failure(
              { code: "STORAGE_FAILED", reason: { kind: "upgrade_failed" } },
              { next: "restart_app" },
            );
          });
        };
      }, old);
      await page.goto("/tests/support/app.html");
      const broken =
        old === "unavailable"
          ? page.getByText("书库打不开", { exact: true })
          : page.getByText("书库的总目录坏了");
      const restore = button(page, "从备份恢复");
      await expect(broken).toBeVisible();
      if (old === "restore_only") await expect(restore).toBeVisible();
      await page.evaluate((data) => {
        const { fake } = window;
        fake.data = { data, unlisted: null };
        if (data === "ready") {
          fake.on("library.books", () => ({
            items: fake.books.map(({ summary }) => summary),
            unreadable: [],
            next: null,
          }));
        }
        fake.hold("system.status");
        fake.hold("library.books");
        fake.disconnect();
      }, now);
      await expect
        .poll(() => page.evaluate(() => window.app.operations.judged.value))
        .toBe(false);
      await expect
        .poll(() => page.evaluate(() => window.app.link.value.state))
        .toBe("ready");
      await expect(broken).toBeHidden();
      await expect(restore).toHaveCount(0);
      await expect(page.getByText("选一份备份包")).toHaveCount(0);
      // 还没答，又断了一次。
      const judged = () =>
        page.evaluate(() => window.app.operations.judged.value);
      await page.evaluate(() => window.fake.disconnect());
      for (let nth = 0; nth < 5; nth += 1) {
        expect(await judged()).toBe(false);
        await expect(broken).toBeHidden();
        await expect(restore).toHaveCount(0);
        await page.waitForTimeout(40);
      }
      await page.evaluate(() => {
        window.fake.release("library.books");
        window.fake.release("system.status");
      });
      if (now === "ready") {
        // 从只能恢复的画面过来的，先到书库看结果。
        const title = old === "unavailable" ? "桂花巷" : "书库";
        await expect(page.locator(".ai7-bar h1")).toHaveText(title);
      } else {
        await expect(broken).toBeVisible();
        if (old === "restore_only") await expect(restore).toBeVisible();
      }
    });
  }
}
