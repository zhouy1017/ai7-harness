import { copyFileSync, mkdirSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { DataDir } from "../../support/shell";

// 样稿只从两个地方拿：公开样书和自拟稿。用的是本任务 `.runtime` 里的副本，仓库里那一份不会被碰到。

const ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const SAMPLES = join(ROOT, "SampleBooks");
const FIXTURES = join(ROOT, "tests", "fixtures09");

/** `SampleBooks/` 里的一本公开样书。返回副本的路径。 */
export function publicBook(data: DataDir, name: string): string {
  return copied(data, SAMPLES, name);
}

/** `tests/fixtures09/` 里的一份自拟稿，例如 `word/revised.docx`。返回副本的路径。 */
export function fixture(data: DataDir, name: string): string {
  return copied(data, FIXTURES, name);
}

/** 放样稿和导出文件的地方，见 `DataDir.files`。`name` 只是文件名。 */
export function filePath(data: DataDir, name: string): string {
  mkdirSync(data.files, { recursive: true });
  return join(data.files, basename(name));
}

function copied(data: DataDir, from: string, name: string): string {
  const source = resolve(from, name);
  const inside = relative(from, source);
  if (inside === ".." || inside.startsWith(`..${sep}`) || inside === source) {
    throw new Error(`样稿只能用 ${from} 里的：${name}`);
  }
  const to = filePath(data, name);
  copyFileSync(source, to);
  return to;
}
