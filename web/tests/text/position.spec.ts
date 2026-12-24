import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type * as Position from "../../src/text/position";

// 和 `tests/fast/text/positions.rs` 用同一批样例、同一个期望文件。
const fixture = (name: string) =>
  readFileSync(
    new URL(`../../../tests/fixtures09/text/${name}`, import.meta.url),
    "utf8",
  );

interface Sample {
  name: string;
  unit: string;
  repeat: number;
  ranges: [number, number][];
}

const MODULE = "/src/text/position.ts";

test("和服务对同一批位置算出同样的结果", async ({ page }) => {
  await page.goto("/");
  const samples = JSON.parse(fixture("positions.json")) as Sample[];
  const output = await page.evaluate(
    async ({ samples, module }) => {
      const { checkRange, sliceRange } = (await import(
        module
      )) as typeof Position;
      const lines: string[] = [];
      for (const { name, unit, repeat, ranges } of samples) {
        const text = unit.repeat(repeat);
        lines.push(`${name} ${text.length}`);
        for (const [start, end] of ranges) {
          const range = { start, end };
          const error = checkRange(text, range);
          const units = error
            ? [error]
            : [
                "ok",
                ...sliceRange(text, range)
                  .split("")
                  .map((unit) =>
                    unit.charCodeAt(0).toString(16).padStart(4, "0"),
                  ),
              ];
          lines.push(`  ${start}..${end} ${units.join(" ")}`);
        }
      }
      return lines.map((line) => `${line}\n`).join("");
    },
    { samples, module: MODULE },
  );
  expect(output).toBe(fixture("positions.expected.txt"));
});

test("不能用的位置不给文字，也不自动修正", async ({ page }) => {
  await page.goto("/");
  const results = await page.evaluate(async (module) => {
    const { sliceRange } = (await import(module)) as typeof Position;
    return [
      [3, 1],
      [0, 9],
      [-1, 1],
      [0.5, 1],
      [Number.NaN, 1],
      [0, 2],
    ].map(([start, end]) => {
      try {
        return sliceRange("甲𠮷", { start: start!, end: end! });
      } catch (error) {
        return (error as Error).message;
      }
    });
  }, MODULE);
  expect(results).toEqual([
    "reversed",
    "out_of_bounds",
    "out_of_bounds",
    "out_of_bounds",
    "out_of_bounds",
    "splits_surrogate",
  ]);
});
