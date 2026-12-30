// 读不出来的导出记录：一条一条列，写明哪一条、为什么。预览和回执都用它。

import type { UnreadSource } from "../../generated/UnreadSource";
import type { UnreadSources } from "../../generated/UnreadSources";
import { timeOf } from "../versions/state";

const WHY: Record<UnreadSource["why"], string> = {
  entry: "记录本身坏了，认不出那条批注是从这里导出去的",
  mark: "记录还在，对应的批注坏了，说不清当时是谁写的",
};

function which({ title, exported_at, entry }: UnreadSource): string {
  const when =
    exported_at === null ? "有一次导出" : `${timeOf(exported_at)} 导出`;
  return `《${title}》${when}的${entry === null ? "一条" : `第 ${entry} 条`}`;
}

export function UnreadList({ found }: { found: UnreadSources | undefined }) {
  if (!found || found.total === 0) return null;
  const rest = found.total - found.first.length;
  return (
    <section aria-label="读不出来的导出记录">
      <h2>有 {found.total} 条以前的导出记录读不出来</h2>
      <p>
        这份稿里要是有对应的批注，可能会当成作者写的收进来，请看一看署名。别的批注不受影响。
      </p>
      <ul>
        {found.first.map((one, nth) => (
          <li key={nth}>
            {which(one)}：{WHY[one.why]}。
          </li>
        ))}
        {rest > 0 && <li>另外还有 {rest} 条。</li>}
      </ul>
    </section>
  );
}
