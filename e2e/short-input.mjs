import { pointerClick } from './dispatch-chooser.mjs';
import { requireShort, ShortFailure } from './short-controller.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const paint = 'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))';

export function waitShort(page, expression, reason, timeout) {
  return pollShort(() => page.evaluate(`Boolean(${expression})`), reason, timeout);
}

export async function pollShort(check, reason, timeout = 30_000) {
  const until = Date.now() + timeout;
  do {
    if (await check()) return;
    await delay(50);
  } while (Date.now() < until);
  throw new ShortFailure(reason);
}

// Like #1662, measure the real scroller and move only by a wheel event.
// Never search for an unblocked pixel when a control's centre is covered.
function measure(selector) {
  if (!document.hasFocus() || document.visibilityState !== 'visible') return { fault: 'focus' };
  const node = document.querySelector(selector);
  if (!node || node.disabled || node.getAttribute?.('aria-disabled') === 'true'
      || !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return { fault: 'outside' };
  const r = node.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  if (!(r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth)) return { fault: 'outside' };
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (parent === document.scrollingElement) break;
    const style = getComputedStyle(parent);
    const box = parent.getBoundingClientRect();
    const top = box.top + parent.clientTop, bottom = top + parent.clientHeight;
    const left = box.left + parent.clientLeft;
    if (/auto|scroll|hidden|clip/.test(style.overflowX) && (r.left < left || r.right > left + parent.clientWidth)) return { fault: 'outside' };
    if (/hidden|clip/.test(style.overflowY) && (r.top < top || r.bottom > bottom)) return { fault: 'outside' };
    if (/auto|scroll/.test(style.overflowY) && parent.scrollHeight > parent.clientHeight &&
        (r.top < top || r.bottom > bottom) && top < innerHeight && bottom > 0) {
      const wheelY = (Math.max(0, top) + Math.min(innerHeight, bottom)) / 2;
      return { wheel: { x, y: wheelY, deltaY: Math.round(y - wheelY) } };
    }
    if (style.position === 'fixed' || parent.matches(':popover-open')) break;
  }
  if (r.top < 0 || r.bottom > innerHeight) {
    const root = document.scrollingElement;
    if (root.scrollHeight <= root.clientHeight) return { fault: 'outside' };
    return { wheel: { x, y: innerHeight / 2, deltaY: Math.round(y - innerHeight / 2) } };
  }
  if (!node.contains(document.elementFromPoint(x, y))) return { fault: 'occluded' };
  return { x, y, hovered: node.matches(':hover') };
}

function observePress(selector) {
  const target = document.querySelector(selector);
  const events = [];
  const record = event => {
    events.push(event.isTrusted && target.contains(event.target) && event.button === 0 && document.hasFocus() ? event.type : 'miss');
  };
  const types = ['mousedown', 'mouseup', 'click'];
  for (const type of types) window.addEventListener(type, record, true);
  window.__shortPress = (held = false) => {
    if (held) return document.querySelector(selector) === target && events.join() === 'mousedown';
    for (const type of types) window.removeEventListener(type, record, true);
    delete window.__shortPress;
    return events.join(',') === types.join(',');
  };
}

export async function reachShort(page, selector) {
  const geometry = `(${measure.toString()})(${JSON.stringify(selector)})`;
  // The edit method menu translates while opening. Wait for that transition
  // before the first hover, never move the point or repeat a failed press.
  await page.evaluate(`(async () => {
    const node = document.querySelector(${JSON.stringify(selector)});
    for (let target = node; target; target = target.parentElement) {
      const finite = target.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime));
      await Promise.all(finite.map(a => a.finished));
    }
  })()`);
  await page.evaluate(paint);
  for (let wheels = 0; ; wheels++) {
    const point = await page.evaluate(geometry);
    if (point.fault) throw new ShortFailure(point.fault);
    if (!point.wheel) return point;
    requireShort(wheels < 8 && point.wheel.deltaY !== 0, 'unreachable');
    await page.evaluate(`(() => {
      window.__shortWheel = false;
      window.addEventListener('wheel', e => { window.__shortWheel = e.isTrusted; }, { capture: true, once: true });
    })()`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...point.wheel, deltaX: 0 });
    await waitShort(page, 'window.__shortWheel', 'untrusted', 2000);
    await page.evaluate(paint);
  }
}

export async function pressShort(page, selector, guard = 'true') {
  const { x, y } = await reachShort(page, selector);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
  const query = JSON.stringify(selector);
  const stable = async (renderer, expression) => {
    requireShort(await renderer.evaluate(expression), 'hover');
    const point = await renderer.evaluate(`(${measure.toString()})(${query})`);
    if (point.fault) throw new ShortFailure(point.fault);
    requireShort(point.hovered && point.x === x && point.y === y, 'hover');
    requireShort(await renderer.evaluate(guard), 'authorize');
    await renderer.evaluate(`(${observePress.toString()})(${query})`);
  };
  const pointer = {
    evaluate: expression => page.evaluate(expression),
    async send(method, event) {
      requireShort(event.x === x && event.y === y, 'hover');
      requireShort(await page.evaluate('document.hasFocus()'), 'focus');
      if (event.type === 'mouseReleased') {
        requireShort(await page.evaluate('window.__shortPress(true)'), 'untrusted');
        requireShort(await page.evaluate(guard), 'authorize');
      }
      await page.send(method, event);
    },
  };
  await pointerClick(pointer, stable, selector, 'short', {
    scroll: false,
    onFailure(error, stage) {
      if (error instanceof ShortFailure) throw error;
      if (['missing', 'inside', 'outside', 'miss'].includes(stage)) throw new ShortFailure('pressed-miss');
      throw new ShortFailure(stage === 'before-press' ? 'hover' : 'input');
    },
  });
  requireShort(await page.evaluate('window.__shortPress()'), 'untrusted');
}
