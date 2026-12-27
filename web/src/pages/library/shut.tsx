// 书库打不开时，哪一页做不了事，就在那一页上写着为什么。提示会被别的话顶掉，这里不会。

import { useRead } from "../../shell/context";
import { unopened } from "../../shell/nextStep";
import { RECENT_BOOKS } from "../../shell/recentBooks";

/** `cannot` 是这一页上什么做不了。 */
export function WhyShut({ cannot }: { cannot: string }) {
  // 打不开的原因只在读书目的回话里。
  const { error } = useRead(RECENT_BOOKS);
  return (
    <p class="ai7-attention">
      {cannot}
      {error && unopened(error)}
    </p>
  );
}
