import { Soon } from "../../shell/pieces";
import type { Session } from "../manuscript/session";

/**
 * 稿次与版本，在稿件页的右栏里，由 T-204 做。
 *
 * 看旧版时把只读的内容放进 `session.cover`，稿件收在下面；清空它就回到原来的位置。
 * 看完用 `session.side` 换回标记栏。
 */
export function VersionsPanel(_: { session: Session }) {
  return <Soon />;
}
