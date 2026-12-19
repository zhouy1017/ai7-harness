/** Last exposed point on one words fragment, in viewport coordinates. */
export function editorialCommentStart(words: Pick<DOMRectReadOnly, 'left' | 'right' | 'top' | 'height'>, pane?: Pick<DOMRectReadOnly, 'left' | 'right' | 'top' | 'bottom'>): { x: number; y: number } | undefined {
  if (words.right <= words.left || words.height <= 0) return undefined;
  // The connector leaves the bottom edge of the words and crosses the interline space, below other glyphs.
  const y = words.top + words.height - Math.min(0.5, words.height / 2);
  if (!pane || y < pane.top || y >= pane.bottom || words.right <= pane.left || words.left >= pane.right) return { x: words.right, y };
  if (words.right > pane.right) return { x: words.right, y };
  // Keep the centre strictly inside the exposed fragment, even for a sliver.
  if (words.left < pane.left) return { x: pane.left - Math.min(1, (pane.left - words.left) / 2), y };
  return undefined;
}

/** Keep the first-line endpoint; if covered, continue through later fragments in reading order. */
export function editorialCommentStartFromFragments(words: readonly Pick<DOMRectReadOnly, 'left' | 'right' | 'top' | 'height'>[], pane?: Pick<DOMRectReadOnly, 'left' | 'right' | 'top' | 'bottom'>): { x: number; y: number } | undefined {
  const top = words[0]?.top;
  const ordered = [...words.filter(rect => rect.top === top).sort((a, b) => b.right - a.right), ...words.filter(rect => rect.top !== top)];
  for (const rect of ordered) {
    const point = editorialCommentStart(rect, pane);
    if (point) return point;
  }
  return undefined;
}

/** Measured cards stay in anchor order and remain reachable in the pane's own scroll area. */
export function stackEditorialComments<T extends { desiredTop: number; measuredHeight: number }>(items: readonly T[], selectedIndex = -1, viewport?: { top: number; height: number }): Array<T & { top: number }> {
  let bottom = 8;
  const ordered = [...items].sort((a, b) => a.desiredTop - b.desiredTop);
  const placed = ordered.map((item) => {
    const top = Math.max(item.desiredTop, bottom);
    bottom = top + item.measuredHeight + 10;
    return { ...item, top };
  });
  const selected = items[selectedIndex];
  const pivot = selected === undefined ? -1 : ordered.indexOf(selected);
  if (pivot < 0) return placed;
  const chosen = placed[pivot]!;
  chosen.top = viewport ? Math.max(viewport.top, Math.min(chosen.desiredTop, viewport.top + Math.max(0, viewport.height - chosen.measuredHeight))) : chosen.desiredTop;
  for (let i = pivot - 1; i >= 0; i--) placed[i]!.top = Math.min(placed[i]!.desiredTop, placed[i + 1]!.top - placed[i]!.measuredHeight - 10);
  for (let i = pivot + 1; i < placed.length; i++) placed[i]!.top = Math.max(placed[i]!.desiredTop, placed[i - 1]!.top + placed[i - 1]!.measuredHeight + 10);
  return placed;
}

/**
 * Where a menu asked for at a point goes so that it stays inside the window on every side. The point
 * can lie outside the window: the context-menu key speaks for a caret that may have been scrolled out
 * of view, above the window as easily as below it. A menu larger than the window starts at the margin.
 */
export function menuPlacement(
  at: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8,
): { left: number; top: number } {
  return {
    left: Math.max(margin, Math.min(at.x, viewport.width - margin - size.width)),
    top: Math.max(margin, Math.min(at.y, viewport.height - margin - size.height)),
  };
}
