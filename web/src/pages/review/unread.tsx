import type { ReadOp } from "../../generated/ReadOp";
import { useApp } from "../../shell/context";
import { errorNotice } from "../../shell/nextStep";
import type { All, Chapters } from "./data";

/** 一份分几页的清单没读全：说是哪一份，给个按钮把没读到的读来。 */
export function ListFailed<Item>({
  says,
  op,
  list,
}: {
  says: string;
  /** 这份清单头一页的读法。 */
  op: ReadOp;
  list: All<Item> | undefined;
}) {
  const { cache } = useApp();
  if (!list?.error) return null;
  return (
    <div class="ai7-failed">
      <p>
        {says}
        {errorNotice(list.error, {}).text}
      </p>
      <button type="button" onClick={list.again ?? (() => cache.check(op))}>
        再试一次
      </button>
    </div>
  );
}

/** 各章清单里有读不出来的：凡是报“审了几章”的地方都要跟着说。 */
export function Unread({ chapters }: { chapters: Chapters }) {
  if (!chapters?.unreadable) return null;
  return <p>有 {chapters.unreadable} 章读不出来，没有算在里面。</p>;
}
