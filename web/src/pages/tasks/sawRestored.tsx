// 开始一件事以前，里面有从备份恢复回来的：先问一句（FR-REV-051、FR-TSK-003）。
//
// 备份以后做过、付过钱的，恢复回来看着是没有做过，也没有外发的记录，所以不能只看有没有结果不明的。

import type { ComponentChildren } from "preact";
import type { TaskSummary } from "../../generated/TaskSummary";
import { useAgreed } from "./starts";

/** 会怎样。前面接是什么。 */
export const RESTORED = "备份以后做过的可能会重新发送，再算一次钱。";

export const isRestored = ({ why }: TaskSummary): boolean =>
  why?.kind === "restored";

/** 编辑认过的，开始时带上。没有问过的不带。 */
export type Saw = { saw_restored?: true };

/**
 * `asks` 是要不要问。要问的，编辑勾了 `ready` 才是真，`saw` 跟着交出去。`look` 是眼前这一份，见 `useLook`。
 * `disabled` 是现在不能勾：照着定的那几份还没读准，看着的说不定是旧的。
 */
export function useSawRestored(
  asks: boolean,
  look: string,
  disabled = false,
): { asks: boolean; ready: boolean; saw: Saw; box: ComponentChildren } {
  const [agreed, agree] = useAgreed(look);
  return {
    asks,
    ready: !asks || agreed,
    saw: asks && agreed ? { saw_restored: true } : {},
    box: asks && (
      <div>
        <p>这里面有从备份恢复的，{RESTORED}</p>
        <label>
          <input
            type="checkbox"
            checked={agreed}
            disabled={disabled}
            onChange={(event) => agree(event.currentTarget.checked)}
          />{" "}
          知道了，还是要开始
        </label>
      </div>
    ),
  };
}
