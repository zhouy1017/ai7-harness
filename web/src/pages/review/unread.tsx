import type { Chapters } from "./data";

/** 各章清单里有读不出来的：凡是报“审了几章”的地方都要跟着说。 */
export function Unread({ chapters }: { chapters: Chapters }) {
  if (!chapters?.unreadable) return null;
  return <p>有 {chapters.unreadable} 章读不出来，没有算在里面。</p>;
}
