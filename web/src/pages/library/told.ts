import { useEffect, useState } from "preact/hooks";
import { useApp } from "../../shell/context";
import type { Notice } from "../../shell/nextStep";

/**
 * 这一处摆出去的提示。提示上的按钮做的是这一处的事，编辑离开了这里就不能再做：
 * 提示跟着收走，晚到的回话看 `gone`，不再给按钮。
 */
export function useTold(): { notice: Notice | undefined; gone: boolean } {
  const app = useApp();
  const [told] = useState(() => ({
    notice: undefined as Notice | undefined,
    gone: false,
  }));
  useEffect(
    () => () => {
      told.gone = true;
      app.withdraw(told.notice);
    },
    [],
  );
  return told;
}
