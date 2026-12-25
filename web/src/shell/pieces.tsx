import type { ReadOp } from "../generated/ReadOp";
import type { ServiceError } from "../generated/ServiceError";
import { useApp } from "./context";
import { errorNotice } from "./nextStep";

/** 还没有做的那一块。做的任务把它换掉。 */
export function Soon() {
  return <p class="ai7-soon">这一部分还没有做好。</p>;
}

/** 没读成：说清楚，给个按钮再来。 */
export function ReadFailed({ op, error }: { op: ReadOp; error: ServiceError }) {
  const { cache } = useApp();
  return (
    <div class="ai7-failed">
      <p>{errorNotice(error, {}).text}</p>
      <button type="button" onClick={() => cache.check(op)}>
        再试一次
      </button>
    </div>
  );
}
