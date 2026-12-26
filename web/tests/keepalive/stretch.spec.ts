import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { Transform } from "prosemirror-transform";
import type { EditChange } from "../../src/generated/EditChange";
import type { ParagraphId } from "../../src/generated/ParagraphId";
import {
  applyEach,
  docOf,
  evenOut,
  inStretches,
  type Shown,
  shownIn,
} from "../../src/pages/manuscript/document";
import {
  caret,
  line,
  numbers,
  paste,
  redo,
  same,
  status,
  undo,
} from "../manuscript/support";

// 正文在编辑器里一截一截地包着，百万字的稿子按键才快。包着和不包，改出来的必须一模一样。

const ANSWERS = fileURLToPath(
  new URL("../../../tests/fast/edit/carried.json", import.meta.url),
);

for (const size of [1, 3, 8]) {
  test(`${size} 段一截，随机改上两百次，和服务算的一样`, () => {
    const { start, rounds } = JSON.parse(readFileSync(ANSWERS, "utf8")) as {
      start: Shown[];
      rounds: {
        changes: EditChange[];
        order: ParagraphId[];
        changed: Shown[];
      }[];
    };
    const { doc: flat, anchors } = docOf(start);
    let doc = inStretches(flat, size);
    const expected = new Map(start.map((one) => [one.id, one]));
    rounds.forEach(({ changes, order, changed }, nth) => {
      const tr = new Transform(doc);
      applyEach(tr, anchors, changes);
      evenOut(tr, size);
      doc = tr.doc;
      doc.check();
      for (const one of changed) expected.set(one.id, one);
      expect(shownIn(doc, anchors), `第 ${nth} 次`).toEqual(
        order.map((id) => expected.get(id)),
      );
      for (const { type, childCount } of doc.children) {
        if (type.name === "stretch") {
          expect(childCount).toBeLessThanOrEqual(2 * size);
        }
      }
    });
  });
}

/** 300 段的稿子，头两条接缝在第 128、256 段前面。 */
async function openLong(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.before = (service) => {
      if (service.kept.version > 1) return;
      service.kept.all = Array.from({ length: 300 }, (_, nth) => ({
        id: `00000000-0000-4000-8000-${`${nth}`.padStart(12, "0")}` as never,
        text: `第${nth}段，船靠了岸。`,
        level: nth % 50 === 0 ? 1 : 0,
        part: "body",
        anchors: [],
        cell: null,
      }));
    };
  });
  await page.goto("/tests/manuscript/page.html");
  await expect(status(page)).toHaveText("已保存");
  await line(page, 127).scrollIntoViewIfNeeded();
}

/** 每一截里有几段。 */
const stretches = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".ai7-editor > *")].map(
      ({ children }) => children.length,
    ),
  );

test("段落分在两截里也照样并、拆、剪、贴、撤销", async ({ page }) => {
  await openLong(page);
  expect(await stretches(page)).toEqual([128, 128, 44]);
  await caret(page, 128, "start");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("并");
  let texts = await same(page);
  expect(texts[127]).toBe("第127段，船靠了岸。并第128段，船靠了岸。");
  await undo(page);
  await undo(page);
  texts = await same(page);
  expect(texts.slice(126, 130)).toEqual(
    [126, 127, 128, 129].map((nth) => `第${nth}段，船靠了岸。`),
  );
  await redo(page);
  await redo(page);
  await same(page);

  // 选区跨着后一条接缝，直接打字换掉。
  await line(page, 253).scrollIntoViewIfNeeded();
  await caret(page, 253, "end");
  for (let nth = 0; nth < 3; nth += 1) {
    await page.keyboard.press("Shift+ArrowDown");
  }
  await page.keyboard.type("换");
  await same(page);
  await paste(page, "一\n二\n三");
  await same(page);
  await undo(page);
  await undo(page);
  await undo(page);
  await same(page);
});

test("一次贴进来几百段，也分成一截一截的", async ({ page }) => {
  await openLong(page);
  await caret(page, 100, "end");
  const many = Array.from({ length: 700 }, (_, nth) => `贴${nth}`);
  await paste(page, many.join("\n"));
  const texts = await same(page);
  expect(texts).toHaveLength(300 + 699);
  expect(Math.max(...(await stretches(page)))).toBeLessThanOrEqual(256);
  await undo(page);
  expect(await same(page)).toHaveLength(300);
  await redo(page);
  expect(await same(page)).toHaveLength(300 + 699);
  expect(Math.max(...(await stretches(page)))).toBeLessThanOrEqual(256);
});

test("段距不因为分了截而变", async ({ page }) => {
  await openLong(page);
  const gaps = await page.evaluate(() => {
    const all = [...document.querySelectorAll(".ai7-editor p")];
    const gap = (nth: number) =>
      Math.round(
        (all[nth]!.getBoundingClientRect().top -
          all[nth - 1]!.getBoundingClientRect().bottom) *
          10,
      ) / 10;
    return [gap(127), gap(128), gap(129), gap(256)];
  });
  expect(new Set(gaps).size).toBe(1);
});

for (const seed of [207001, 207002, 207003]) {
  test(`在接缝两边随便改，编辑器和服务总是一样（${seed}）`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const pick = numbers(seed);
    await openLong(page);
    for (let round = 0; round < 25; round += 1) {
      const nth = 125 + pick(6);
      await caret(page, nth, pick(2) ? "start" : "end");
      switch (pick(7)) {
        case 0:
          await page.keyboard.press("Backspace");
          break;
        case 1:
          await page.keyboard.press("Delete");
          break;
        case 2:
          await page.keyboard.press("Enter");
          await page.keyboard.type("新");
          break;
        case 3:
          for (let step = pick(4); step >= 0; step -= 1) {
            await page.keyboard.press("Shift+ArrowDown");
          }
          await page.keyboard.press(pick(2) ? "Delete" : "Enter");
          break;
        case 4:
          await paste(page, "甲\n乙\n丙");
          break;
        case 5:
          await undo(page);
          break;
        default:
          await page.keyboard.type("字");
      }
      if (pick(3) === 0) await same(page);
    }
    await same(page);
  });
}
