import { expect, test } from "@playwright/test";
import { button, openSettings, region, row, sent } from "./open";

// 三档、连接测试、开关和代理、没收到回话。

test("挑一条：只能挑配好的；一档没配过时默认三档共用", async ({ page }) => {
  await openSettings(page, "one_model");
  await page.evaluate(() => {
    window.fake.on("credential.status", () => ({
      state: "not_configured" as const,
    }));
    // 打开时读过一次了，叫它重读，不然看到的还是改之前的。
    window.app.cache.missed();
  });
  await page.getByRole("button", { name: /^高档/ }).click();
  // 已经在用的那一条照旧能看见。
  await expect(page.getByRole("radio", { name: /社里的/ })).toBeChecked();
  await expect(page.getByLabel("三档都用这一条")).not.toBeChecked();
  await page
    .getByRole("combobox", { name: /^模型/ })
    .selectOption("sample-large");
  await button(page, "就用这个").click();
  await expect(page.getByRole("button", { name: /^高档/ })).toContainText(
    "sample-large",
  );
  const [change] = await sent(page, "settings.change");
  expect(change.changes).toEqual([
    {
      kind: "bind_tier",
      tier: "high",
      route: {
        provider: "sample-metered",
        track: "direct",
        account: "00000000-0000-4000-8000-000000000008",
        model: "sample-large",
        effort: "high",
      },
    },
  ]);
});

test("连接测试分项说，不通过的说清是哪一种", async ({ page }) => {
  await openSettings(page);
  await page.evaluate(() =>
    window.fake.on("settings.test", () =>
      window.fake.reply("settings.test", "model_missing"),
    ),
  );
  const one = row(page, "社里的");
  await one.getByRole("button", { name: "测一下连接" }).click();
  await expect(one).toContainText("账号连通：通过");
  await expect(one).toContainText("服务商没有这个模型");
  await expect(one).toContainText("生成：尚未验证");
  expect(await sent(page, "settings.test")).toEqual([
    { account: "00000000-0000-4000-8000-000000000008", model: "sample-small" },
  ]);
});

test("搜一家，两区一起筛", async ({ page }) => {
  await openSettings(page);
  await page.getByLabel("找一家").fill("官方客户端");
  await expect(region(page, "用订阅登录")).toContainText("自己的订阅");
  await expect(region(page, "用密钥接入")).toContainText("没有叫这个名字的");
});

// 第 245 条起，“查一下结果”只读不写。以前这一条测的是拿同一个写入号再交一次。
test("改设置没收到回话：不说成功，“查一下结果”只看不写，没改成的由编辑再点", async ({
  page,
}) => {
  await openSettings(page);
  const auto = page.getByRole("switch", { name: /到点自动继续/ });
  await expect(auto).not.toBeChecked();
  await page.evaluate(() => window.fake.hold("settings.change"));
  await auto.click();
  await expect(auto).not.toBeChecked();
  await page.evaluate(() => {
    window.fake.disconnect();
    window.fake.release("settings.change");
  });
  await expect(button(page, "查一下结果")).toBeVisible();
  await expect(auto).not.toBeChecked();
  const count = () =>
    page.evaluate(() =>
      window.fake.calls.flatMap((call) =>
        call.mode === "write" ? [call.write_id] : [],
      ),
    );
  expect(await count()).toHaveLength(1);
  await button(page, "查一下结果").click();
  await expect(page.locator(".ai7-notice")).toContainText("没有改成");
  await expect(auto).not.toBeChecked();
  expect(await count()).toHaveLength(1);
  await auto.click();
  await expect(auto).toBeChecked();
  expect(await count()).toHaveLength(2);
});

test("代理地址不对：填的留着，说下一步", async ({ page }) => {
  await openSettings(page);
  await page.evaluate(() =>
    window.fake.on("settings.change", () => {
      throw window.fake.refusal("SETTINGS_REFUSED", "bad_address");
    }),
  );
  const box = page.getByLabel(/本机代理/);
  await box.fill("不是地址");
  await box.press("Enter");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(box).toHaveValue("不是地址");
});

test("开发者模式只多显示：打开才读明细，明细里没有正文", async ({ page }) => {
  await openSettings(page);
  await page.evaluate(() => {
    window.fake.on("tasks.page", ({ group }) => {
      const read = window.fake.reply("tasks.page", "running");
      read.items = group === "running" ? read.items.slice(0, 1) : [];
      read.next = null;
      return read;
    });
    window.fake.on("tasks.sends", () => {
      const read = window.fake.reply("tasks.sends", "every_outcome");
      read.items[1]!.replayed = true;
      read.next = null;
      return read;
    });
    window.fake.on("tasks.usage", () =>
      window.fake.reply("tasks.usage", "some_not_reported"),
    );
  });
  await expect(region(page, "请求明细")).toHaveCount(0);
  await page.getByRole("switch", { name: "开发者模式" }).click();
  const sends = region(page, "请求明细");
  await sends.getByLabel("哪一本书").selectOption({ label: "桂花巷" });
  await sends.getByLabel("哪一个任务").selectOption({ index: 1 });
  const first = sends.getByRole("listitem").first();
  await expect(first).toContainText("发给：样例服务商（国内站） · 社里的");
  await expect(first).toContainText("稿件 4000 字");
  await expect(first).toContainText("close-check 第 3 版");
  await expect(first).toContainText("耗时 未知");
  await expect(sends.getByRole("listitem").nth(1)).toContainText(
    "回放，没有真的发送",
  );
  await expect(sends).toContainText("发出去有结果的 42 次");
  await expect(sends).not.toContainText("院子里的桂花");
  const writes = await page.evaluate(() =>
    window.fake.calls.filter((call) => call.mode !== "read"),
  );
  expect(writes).toHaveLength(1);
  expect(await sent(page, "settings.change")).toMatchObject([
    { changes: [{ kind: "developer", on: true }] },
  ]);
});

for (const [width, height] of [
  [1024, 720],
  [1920, 1080],
] as const) {
  test(`${width}×${height}：看得见点得着，不用横着滚`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openSettings(page);
    for (const tier of ["低档", "中档", "高档"]) {
      await expect(
        page.getByRole("button", { name: new RegExp(`^${tier}`) }),
      ).toBeInViewport({ ratio: 1 });
    }
    await page.getByRole("switch", { name: "开发者模式" }).click();
    await row(page, "社里的").getByRole("button", { name: "换密钥" }).click();
    await button(page, "保存密钥").click({ trial: true });
    await expect(region(page, "请求明细")).toBeAttached();
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    ).toBe(true);
  });
}

test("键盘能走通：打开一档、换模型、保存", async ({ page }) => {
  await openSettings(page);
  await page.getByRole("button", { name: /^中档/ }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("combobox", { name: /^模型/ }).focus();
  await page.keyboard.press("ArrowDown");
  await button(page, "就用这个").focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => sent(page, "settings.change")).toHaveLength(1);
});

test("没有填密钥的账号挑不了", async ({ page }) => {
  await openSettings(page);
  await page.evaluate(() => {
    window.fake.on("credential.status", ({ account }) => ({
      state: account.endsWith("051")
        ? ("not_configured" as const)
        : ("configured" as const),
    }));
    window.app.cache.missed();
  });
  await page.getByRole("button", { name: /^中档/ }).click();
  await expect(page.getByRole("radio", { name: /社里的中转/ })).toBeDisabled();
});

test("代理：存的途中、断开以后接着写的都留着", async ({ page }) => {
  await openSettings(page);
  const box = page.getByLabel(/本机代理/);
  await box.fill("http://127.0.0.1:78");
  await page.evaluate(() => window.fake.hold("settings.change"));
  await box.press("Enter");
  await box.fill("http://127.0.0.1:7890");
  await page.evaluate(() => window.fake.release("settings.change"));
  await expect(button(page, "保存代理")).toBeEnabled();
  await expect(box).toHaveValue("http://127.0.0.1:7890");
  await page.evaluate(() => window.fake.hold("settings.change"));
  await button(page, "保存代理").click();
  // 刚存过一次，要先读一遍新的一版，才轮到交。
  await expect.poll(() => sent(page, "settings.change")).toHaveLength(2);
  await page.evaluate(() => {
    window.fake.disconnect();
    window.fake.release("settings.change");
  });
  await expect(button(page, "查一下结果")).toBeVisible();
  await box.fill("http://127.0.0.1:1080");
  // 第 245 条起，只读不写：没有写下，接着写的留着。
  await button(page, "查一下结果").click();
  await expect(page.getByText("刚才那次没有存上")).toBeVisible();
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.fake.receipts.size)).toBe(1);
  await expect(box).toHaveValue("http://127.0.0.1:1080");
});

test("换模型的途中又改了选的：不收走", async ({ page }) => {
  await openSettings(page);
  await page.getByRole("button", { name: /^中档/ }).click();
  const model = page.getByRole("combobox", { name: /^模型/ });
  await page.evaluate(() => window.fake.hold("settings.change"));
  await button(page, "就用这个").click();
  await model.selectOption("sample-large");
  await page.evaluate(() => window.fake.release("settings.change"));
  await expect(button(page, "就用这个")).toBeEnabled();
  await expect(model).toHaveValue("sample-large");
});

test("这一档不配了：只拿掉这一档", async ({ page }) => {
  await openSettings(page);
  await page.getByRole("button", { name: /^高档/ }).click();
  await button(page, "这一档不配了").click();
  await expect(page.getByRole("button", { name: /^高档/ })).toContainText(
    "还没有配",
  );
  const [change] = await sent(page, "settings.change");
  expect(change).toMatchObject({
    base: 1,
    changes: [{ kind: "bind_tier", tier: "high", route: null }],
  });
});

test("离开很久、读过的被挤掉了：没存的代理和账号表单还在", async ({ page }) => {
  await openSettings(page);
  const proxy = page.getByLabel(/本机代理/);
  await proxy.fill("http://127.0.0.1:9999");
  await row(page, "自己填地址")
    .getByRole("button", { name: "再加一个账号" })
    .click();
  await page.getByLabel("接口地址").fill("https://relay.example.com/v2");
  const kept = async () => {
    await expect(proxy).toHaveValue("http://127.0.0.1:9999");
    await expect(page.getByLabel("接口地址")).toHaveValue(
      "https://relay.example.com/v2",
    );
  };

  for (const name of ["settings.read", "settings.providers"] as const) {
    await button(page, "书库").click();
    await page.evaluate((name) => {
      // 读上几百份别的东西，缓存里没人看的旧读数就被挤掉了。
      for (let at = 0; at < 250; at++) {
        const params = { search: `${at}`, after: null };
        window.app.cache.watch({ name: "library.people", params }, () => {})();
      }
      window.fake.hold(name);
    }, name);
    await button(page, "设置").click();
    await kept();
    await page.evaluate((name) => window.fake.release(name), name);
    await kept();
  }
});

test("请求明细里任务清单没读成、有读不出来的：说一声，不当成没有任务", async ({
  page,
}) => {
  await openSettings(page);
  await page.evaluate(() => {
    window.fake.on("tasks.page", ({ group }) => {
      if (group === "running") {
        throw window.fake.refusal("TASK_REFUSED", "no_model");
      }
      const unreadable = group === "finished" ? ["t1", "t2"] : [];
      return { items: [], unreadable, next: null };
    });
  });
  await page.getByRole("switch", { name: "开发者模式" }).click();
  const sends = region(page, "请求明细");
  await sends.getByLabel("哪一本书").selectOption({ label: "桂花巷" });
  await expect(sends).toContainText("“正在做”的任务没有读全");
  await expect(sends.getByRole("button", { name: "再试一次" })).toBeVisible();
  await expect(sends).toContainText("“做完的”里有 2 个任务读不出来");
});
