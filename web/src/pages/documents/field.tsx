import type { JSX } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

/**
 * 能改的一块字。框里的字由框自己管，外面换了才写进去：输入法组字时一个字也不动它，
 * 组完了才算改过。
 */
export function Field({
  value,
  onChange,
  ...rest
}: {
  value: string;
  onChange: (value: string) => void;
} & Omit<JSX.IntrinsicElements["textarea"], "value" | "onChange">) {
  const box = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  useLayoutEffect(() => {
    const element = box.current!;
    if (!composing.current && element.value !== value) element.value = value;
    if (CSS.supports("field-sizing", "content") || !element.scrollHeight)
      return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight + 2}px`;
  });
  return (
    <textarea
      {...rest}
      ref={box}
      rows={1}
      spellcheck={false}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={(event) => {
        composing.current = false;
        // 组了一半又不要了的，不算改过。
        const now = event.currentTarget.value;
        if (now !== value) onChange(now);
      }}
      onInput={(event) => {
        if (composing.current || (event as InputEvent).isComposing) return;
        onChange(event.currentTarget.value);
      }}
    />
  );
}
