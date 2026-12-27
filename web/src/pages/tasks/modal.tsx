import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { useShown } from "../../shell/context";

/**
 * 盖在任务页上的确认框。页面收起来时跟着收起来，不然别的页也点不动；回来还在。
 * 标着 `data-first` 的按钮一打开就停在上面。
 */
export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ComponentChildren;
}) {
  const shown = useShown();
  const box = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (!shown) return;
    const dialog = box.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-first]")?.focus();
    return () => dialog.close();
  }, [shown]);
  return (
    <dialog
      ref={box}
      class="ai7-ask"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}
