import { defineConfig, devices } from "@playwright/test";

const taskId = process.env.AI7_TASK_ID;
if (!taskId) {
  throw new Error(
    "没有设 AI7_TASK_ID，测试拒绝启动。先设成任务号，例如 AI7_TASK_ID=T-000。",
  );
}

export default defineConfig({
  testDir: "tests",
  outputDir: `../.runtime/${taskId}/playwright`,
  globalSetup: "./tests/server.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // 用例大半时间在等存盘和重连，托管机器核少，默认只开一半就成了排队。
  workers: process.env.CI ? "100%" : undefined,
  use: { baseURL: process.env.AI7_WEB_URL },
  projects: [
    { name: "chromium", use: devices["Desktop Chrome"] },
    { name: "webkit", use: devices["Desktop Safari"] },
  ],
});
