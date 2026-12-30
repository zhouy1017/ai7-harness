// 替编辑（或者那边）把手改先存成一版、没有等到回话的：那一版存成了没有。只读，不再存一次。

import type { DocumentAt } from "../../generated/DocumentAt";
import type { DocumentId } from "../../generated/DocumentId";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { App } from "../../shell/app";
import { sameLibrary } from "../tasks/check";
import { type Content, contentOf, same } from "./model";

export const SWAPPED =
  "中间恢复或者合并过备份，看不出那时的那一步办成了没有。先看看这一篇现在的样子，不要急着再点。";

/** 交出去要存成版的那一份。`library` 是那时的第几个书库。 */
export interface HandedOver {
  manuscript: ManuscriptId;
  document: DocumentId;
  from: DocumentAt;
  content: Content;
  library: number;
}

/**
 * 真：下一版的字就是交出去的那份。假：还没有新的一版。`"other"`：有了新的一版，可不是那份字，
 * 别处存的。看不出来的抛错。
 */
export async function wasKept(
  app: App,
  { manuscript, document, from, content, library }: HandedOver,
): Promise<boolean | "other"> {
  const read = async (version: number | null) => {
    const params = { manuscript, document, version };
    const found = await app.client.read({ name: "documents.one", params });
    return found!.value;
  };
  const now = await read(null);
  const next =
    now.version.number > from.version && (await read(from.version + 1));
  sameLibrary(app, library, SWAPPED);
  return next && (same(contentOf(next), content) || "other");
}
