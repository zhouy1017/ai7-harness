// 换库的事（恢复、合并备份）有了变化，等页面真的收到通知再往下走。通知在路上有一小会儿，那时页面还不知道，
// 点下去照样会交；快慢看机器，不等的话慢机器上就会先点了。

import { expect, type Page } from "@playwright/test";
import type { OperationStatus } from "../../src/generated/OperationStatus";

type Swap = "backup.restore" | "merge.apply";
const RUNNING: OperationStatus = { state: "running" };
const DONE: OperationStatus = {
  state: "ended",
  end: { result: "succeeded" },
};

/** 假服务说换库那件事现在这样，等页面收到。 */
export async function swapIs(
  page: Page,
  status: OperationStatus,
  name: Swap = "backup.restore",
): Promise<void> {
  await page.evaluate(
    ([name, status]) => window.fake.operation("r", { kind: { name }, status }),
    [name, status] as const,
  );
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.app.operations.all.value.find(
            ({ operation }) => operation.id === "r",
          )?.operation.status,
      ),
    )
    .toEqual(status);
}

/** 换库的那件事：正在做，或者办成了。 */
export const swapping = (page: Page, done: boolean, name?: Swap) =>
  swapIs(page, done ? DONE : RUNNING, name);
