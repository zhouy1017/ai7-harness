/**
 * Issue #1867, on the review card's precedent (#1592): a control the editor is pressing is never replaced under the pointer or the
 * key. While a primary-button press, or a Space key on a button, that began inside `scope` is down, a draw waits: only the newest
 * waiting draw is made, once, in the task after the release, so the press's own click (which the browser sends to the node the
 * press began on) has already reached the control. A release anywhere, a cancelled press and the window losing focus end the hold.
 * Nothing is timed: the draw is not postponed by a delay, only by the press itself.
 */
export interface PressHold {
  /** Draw now; while a press inside the scope is down, draw once after its release instead (the newest draw asked for). */
  draw(paint: () => void): void;
  /** Run `step` once what is on screen has been drawn: at once, or after the draw a press is holding back. */
  afterDraw(step: () => void): void;
}

export function holdWhilePressed(scope: HTMLElement): PressHold {
  let down = false;
  let waiting: (() => void) | null = null;
  let steps: Array<() => void> = [];
  const flush = (): void => {
    if (down) return;
    const paint = waiting; const later = steps;
    waiting = null; steps = [];
    paint?.();
    for (const step of later) step();
  };
  const finish = (): void => {
    if (!down) return;
    down = false;
    document.removeEventListener('pointerup', finish, true);
    document.removeEventListener('pointercancel', finish, true);
    document.removeEventListener('keyup', keyEnd, true);
    if (typeof window !== 'undefined') window.removeEventListener('blur', finish);
    if (waiting !== null || steps.length > 0) setTimeout(flush, 0);
  };
  function keyEnd(event: KeyboardEvent): void { if (event.key === ' ') finish(); }
  const begin = (): void => {
    if (down) return;
    down = true;
    document.addEventListener('pointerup', finish, true);
    document.addEventListener('pointercancel', finish, true);
    document.addEventListener('keyup', keyEnd, true);
    if (typeof window !== 'undefined') window.addEventListener('blur', finish);
  };
  scope.addEventListener('pointerdown', (event) => { if ((event as PointerEvent).button === 0) begin(); }, true);
  scope.addEventListener('keydown', (event) => {
    const key = event as KeyboardEvent; const target = key.target as HTMLElement | null;
    if (key.key === ' ' && !key.repeat && target !== null && (target.tagName === 'BUTTON' || target.tagName === 'SUMMARY')) begin();
  }, true);
  return {
    draw(paint): void {
      if (down) { waiting = paint; return; }
      waiting = null;
      paint();
      flush();
    },
    afterDraw(step): void {
      if (waiting === null) step(); else steps.push(step);
    },
  };
}
