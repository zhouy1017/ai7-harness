import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { DataDir } from "../../support/shell";

// 自己打开数据库文件核对存下了什么，不问产品。只读打开，写不进去。

/** 有书库文件的书号。 */
export function bookIds(data: DataDir): string[] {
  let names: string[];
  try {
    names = readdirSync(join(data.path, "books"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return names.flatMap((name) =>
    name.endsWith(".sqlite") ? [name.slice(0, -".sqlite".length)] : [],
  );
}

/** 本社库（`library`）或一本书的库（给书号）上的一次查询。 */
export function query(
  data: DataDir,
  where: "library" | { book: string },
  sql: string,
  ...params: SQLInputValue[]
): Record<string, unknown>[] {
  const file =
    where === "library"
      ? join(data.path, "library.sqlite")
      : join(data.path, "books", `${where.book}.sqlite`);
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    return database
      .prepare(sql)
      .all(...params)
      .map((row) => ({ ...row }));
  } finally {
    database.close();
  }
}
