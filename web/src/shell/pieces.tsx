import type { ReadOp } from "../generated/ReadOp";
import type { ServiceError } from "../generated/ServiceError";
import { useApp } from "./context";
import { errorNotice } from "./nextStep";

/** 还没有做的那一块。做的任务把它换掉。 */
export function Soon() {
  return <p class="ai7-soon">这一部分还没有做好。</p>;
}

/** 没读成：说清楚，给个按钮再来。`again` 是怎么再来，不给就重读 `op`。 */
export function ReadFailed({
  op,
  error,
  again,
}: {
  op: ReadOp;
  error: ServiceError;
  again?: (() => void) | undefined;
}) {
  const { cache } = useApp();
  return (
    <div class="ai7-failed">
      <p>{errorNotice(error, {}).text}</p>
      <button type="button" onClick={again ?? (() => cache.check(op))}>
        再试一次
      </button>
    </div>
  );
}
