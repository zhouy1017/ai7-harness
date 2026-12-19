// Sample one glyph when movement has settled. Keep the same glyph through all frames of a
// sidebar transition, even if the paragraph wraps several times. Neither selectionchange
// nor scroll has to measure text, and ordinary browser scroll anchoring remains enabled.
export function trackReadingLine(editor: HTMLElement, prose: HTMLElement, placed: () => void, busy: () => boolean) {
  let composing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame: number | undefined;
  const sample = () => {
    if (composing || editor.scrollTop <= 0 || busy()) return;
    const view = editor.getBoundingClientRect();
    const glyph = (node: Node | null | undefined, offset: number) => {
      if (node?.nodeType !== Node.TEXT_NODE || !node.nodeValue || !prose.contains(node)) return;
      const block = node.parentElement?.closest('[data-block-id]');
      if (!block) return;
      const range = document.createRange();
      const index = Math.min(offset, node.nodeValue.length - 1);
      range.setStart(node, index);
      range.setEnd(node, index + 1);
      const box = range.getBoundingClientRect();
      if (!box.height || box.bottom <= view.top || box.top >= view.bottom) return;
      // Decorations can split text nodes without replacing the paragraph. Keep the
      // character's offset within this block only, without serialising the text.
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      let within = index;
      for (let text = walker.nextNode(); text && text !== node; text = walker.nextNode()) within += text.nodeValue!.length;
      return { block, within, node, range, top: box.top, width: view.width, scroll: editor.scrollTop };
    };
    const selection = document.getSelection();
    const caret = glyph(selection?.focusNode, selection?.focusOffset ?? 0);
    if (caret) return caret;
    const column = prose.getBoundingClientRect();
    const middle = (view.top + view.bottom) / 2;
    for (const y of [middle, middle + 24, middle - 24]) {
      const position = document.caretPositionFromPoint(column.left + 48, y);
      const line = glyph(position?.offsetNode, position?.offset ?? 0);
      if (line) return line;
    }
    return;
  };
  let line: ReturnType<typeof sample>;
  const remember = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => { frame = undefined; line = sample(); });
  };
  const cancelSample = () => {
    clearTimeout(timer);
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  };
  const reset = () => { line = undefined; remember(); };
  const settle = () => {
    // A floating form can put the pane at a page edge. This is not a reading
    // position to restore after the form and its extra height disappear.
    if (busy()) { cancelSample(); line = undefined; idle(); return; }
    if (!line || line.scroll !== editor.scrollTop) reset();
  };
  const idle = () => {
    clearTimeout(timer);
    if (!composing) timer = setTimeout(remember, 120);
  };
  const start = () => { composing = true; line = undefined; idle(); };
  const end = () => { composing = false; idle(); };
  const resize = new ResizeObserver(() => {
    if (!line || composing || busy()) return;
    // Chromium can anchor a different paragraph on a width change before delivering
    // ResizeObserver. In that case correct just the residual movement of our glyph.
    // A shorter page can also clamp the old scroll offset to its new maximum.
    const max = editor.scrollHeight - editor.clientHeight;
    const width = editor.getBoundingClientRect().width;
    if (width === line.width && line.scroll !== editor.scrollTop && !(line.scroll > max && Math.abs(editor.scrollTop - max) < 1)) return;
    line.width = width;
    line.scroll = editor.scrollTop;
    if (!prose.contains(line.block)) { reset(); return; }
    if (!prose.contains(line.node) || line.range.startContainer !== line.node || line.range.collapsed) {
      const walker = document.createTreeWalker(line.block, NodeFilter.SHOW_TEXT);
      let index = line.within;
      let text = walker.nextNode();
      while (text && index >= text.nodeValue!.length) { index -= text.nodeValue!.length; text = walker.nextNode(); }
      if (!text) { reset(); return; }
      line.node = text;
      line.range.setStart(text, index);
      line.range.setEnd(text, index + 1);
    }
    const box = line.range.getBoundingClientRect();
    const delta = box.top - line.top;
    if (!box.height || Math.abs(delta) < 0.5) return;
    const previous = editor.scrollTop;
    editor.scrollTop += delta;
    line.scroll = editor.scrollTop;
    if (previous !== line.scroll) placed();
  });
  resize.observe(editor);
  resize.observe(prose);
  const moving = () => { if (frame !== undefined) cancelSample(); line = undefined; idle(); };
  const listeners = { scrollend: settle, compositionstart: start, compositionend: end,
    input: moving, wheel: moving, touchmove: moving, pointerup: remember, keyup: idle };
  for (const [name, listener] of Object.entries(listeners)) editor.addEventListener(name, listener, { passive: true });
  remember();
  return {
    reset,
    // Closing a floating card and opening a column can happen before scrollend or
    // the pending pointerup frame. Sample the still-visible text before hiding it.
    beforeColumnChange() {
      cancelSample();
      line = sample();
    },
    destroy() {
      cancelSample();
      resize.disconnect();
      for (const [name, listener] of Object.entries(listeners)) editor.removeEventListener(name, listener);
    },
  };
}
