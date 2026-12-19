/** A control's identity across a re-render: what it does, and the finding, category, Run or field it belongs to. */
export function focusKeyOf(node: HTMLElement): string {
  return [
    node.tagName,
    node.dataset['reviewAction'] ?? '',
    node.dataset['evidenceFocus'] ?? '',
    node.closest<HTMLElement>('[data-review-filter]')?.dataset['reviewFilter'] ?? '',
    node.dataset['filterValue'] ?? '',
    node.dataset['reviewField'] ?? '',
    node.closest<HTMLElement>('[data-finding-id]')?.dataset['findingId'] ?? '',
    node.closest<HTMLElement>('[data-review-category]')?.dataset['reviewCategory'] ?? '',
    node.closest<HTMLElement>('[data-review-run-id]')?.dataset['reviewRunId'] ?? '',
    node.closest<HTMLElement>('[data-review-page]')?.dataset['reviewPage'] ?? '',
  ].join('|');
}

export function trackReviewPlace(host: HTMLElement, card: () => HTMLElement | undefined, scroller: () => Element | null) {
  /**
   * What stays where it stands on screen when the card is drawn again (Issues #1525, #1526): the control under the editor's
   * resting pointer inside the card — findings arriving above it must not walk it out from under the pointer — otherwise
   * the caller's own anchor (the focused card). Measured before the draw, put back once after it by one relative scroll; nothing
   * when it is off screen, gone, hidden or not the only control of its kind. The last input wins: a pointer move over the card
   * arms the pointer's place, and leaving the card, the window losing focus, a key or the wheel disarm it until the next move
   * (not `pointerover`, which a still pointer receives whenever what lies under it changes).
   */
  let pointerAt: { x: number; y: number } | null = null;
  const trackPointer = (event: PointerEvent): void => { pointerAt = { x: event.clientX, y: event.clientY }; };
  const leavePointer = (): void => { pointerAt = null; };
  host.addEventListener('pointermove', trackPointer, true);
  host.addEventListener('pointerleave', leavePointer);
  document.addEventListener('keydown', leavePointer, true);
  document.addEventListener('wheel', leavePointer, true);
  window.addEventListener('blur', leavePointer);
  const PLACE_CONTROLS = 'button, select, textarea, input, summary, a';
  const sameControls = (key: string): HTMLElement[] =>
    Array.from(card()?.querySelectorAll<HTMLElement>(PLACE_CONTROLS) ?? []).filter((candidate) => focusKeyOf(candidate) === key);
  function screenPlace(fallback: HTMLElement | null = null): () => void {
    const hit = pointerAt === null ? null : document.elementFromPoint(pointerAt.x, pointerAt.y);
    const under = hit instanceof HTMLElement && card()?.contains(hit) === true ? hit.closest<HTMLElement>(PLACE_CONTROLS) : null;
    const key = under === null ? null : focusKeyOf(under);
    const control = key !== null && sameControls(key).length === 1 ? under : null;
    const held = control ?? fallback;
    const box = held?.getBoundingClientRect();
    if (held === null || box === undefined || box.bottom <= 0 || box.top >= window.innerHeight) return () => undefined;
    return () => {
      const matches = control === null ? (held.isConnected ? [held] : []) : sameControls(key!);
      const page = scroller();
      if (matches.length !== 1 || !matches[0]!.checkVisibility() || page === null) return;
      const drift = matches[0]!.getBoundingClientRect().top - box.top;
      if (Math.abs(drift) >= 1) page.scrollTop += drift;
    };
  }

  return { screenPlace, destroy() {
    host.removeEventListener('pointermove', trackPointer, true);
    host.removeEventListener('pointerleave', leavePointer);
    document.removeEventListener('keydown', leavePointer, true);
    document.removeEventListener('wheel', leavePointer, true);
    window.removeEventListener('blur', leavePointer);
  } };
}
