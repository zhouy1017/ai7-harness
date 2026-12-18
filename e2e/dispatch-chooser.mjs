/** Pointer failure metadata never reads text or attribute values. Bounds also apply to SVG names. */
export function pointerElementDescription(node) {
  if (!node) return null;
  const name = (value, limit) => String(value ?? '').replace(/[^a-zA-Z0-9_.:-]/gu, '').slice(0, limit);
  return { tag: name(node.tagName, 24).toLowerCase() || 'unknown', id: name(node.id, 64),
    classes: String(typeof node.className === 'string' ? node.className : node.className?.baseVal ?? '').split(/\s+/u).filter(Boolean).slice(0, 6).map(value => name(value, 32)),
    data: (node.getAttributeNames?.() ?? []).filter(value => /^data-[a-zA-Z0-9_.:-]+$/u.test(value)).slice(0, 6).map(value => name(value, 32)) };
}

/** Reconstruct a closed, capped payload before forwarding child output into CI. */
export function pointerFailureDetail(value) {
  if (!value || typeof value !== 'object') return null;
  if (value.unavailable === true) return { unavailable: true };
  const numbers = (items, count) => Array.isArray(items) && items.length === count && items.every(item => typeof item === 'number' && Number.isFinite(item) && Math.abs(item) <= 100_000_000) ? items : null;
  const describe = entry => entry === null ? null : pointerElementDescription({ tagName: entry?.tag, id: entry?.id,
    className: Array.isArray(entry?.classes) ? entry.classes.join(' ') : '', getAttributeNames: () => Array.isArray(entry?.data) ? entry.data.filter(item => typeof item === 'string') : [] });
  if (!numbers(value.viewport, 2) || !Array.isArray(value.frames) || value.frames.length < 1 || value.frames.length > 4) return null;
  const frames = [];
  for (const frame of value.frames) {
    if (!frame || typeof frame !== 'object' || typeof frame.contains !== 'boolean' ||
      (frame.rect !== null && !numbers(frame.rect, 4)) || (frame.point !== null && !numbers(frame.point, 2))) return null;
    frames.push({ rect: frame.rect, point: frame.point, hit: describe(frame.hit), contains: frame.contains });
  }
  const detail = { viewport: value.viewport, target: describe(value.target), frames };
  if (value.coveringAncestors !== undefined) {
    if (!Array.isArray(value.coveringAncestors) || value.coveringAncestors.length > 12) return null;
    detail.coveringAncestors = [];
    for (const ancestor of value.coveringAncestors) {
      if (!ancestor || !numbers(ancestor.rect, 4)) return null;
      detail.coveringAncestors.push({ ...describe(ancestor), rect: ancestor.rect });
    }
  }
  // Keep the structural chain and geometry first; shorten names if a heavily decorated DOM
  // would exceed the CI-safe limit. Neither text nor attribute values enter this object.
  const descriptions = [detail.target, ...frames.map(frame => frame.hit), ...(detail.coveringAncestors ?? [])].filter(Boolean);
  for (const limit of [24, 16, 12]) {
    if (JSON.stringify(detail).length <= 4096) return detail;
    for (const entry of descriptions) {
      entry.tag = entry.tag.slice(0, limit); entry.id = entry.id.slice(0, limit);
      entry.classes = entry.classes.slice(0, 1).map(name => name.slice(0, limit));
      entry.data = entry.data.slice(0, 1).map(name => name.slice(0, limit));
    }
  }
  return JSON.stringify(detail).length <= 4096 ? detail : null;
}

export async function capturePointerFailure(renderer, selector, { includeTargetAncestors = false } = {}) {
  try {
    const detail = await renderer.evaluate(`(async () => {const describe=${pointerElementDescription.toString()},frames=[],coveringAncestors=[];let target=null;for(let index=0;index<4;index++){await new Promise(resolve=>requestAnimationFrame(resolve));const node=document.querySelector(${JSON.stringify(selector)}),r=node?.getBoundingClientRect(),x=r?r.left+r.width/2:null,y=r?r.top+r.height/2:null;target=describe(node);const hit=r?document.elementFromPoint(x,y):null;if(index===0){const ancestors=[],append=(start)=>{for(let ancestor=start;ancestor&&ancestors.length<12;ancestor=ancestor.parentElement){if(!ancestors.includes(ancestor))ancestors.push(ancestor);if(ancestor.hasAttribute?.('data-screen'))break;}};if(${includeTargetAncestors})append(node?.parentElement);append(hit?.parentElement);for(const ancestor of ancestors){const box=ancestor.getBoundingClientRect();coveringAncestors.push({...describe(ancestor),rect:[box.left,box.top,box.width,box.height]});}}frames.push({rect:r?[r.left,r.top,r.width,r.height]:null,point:r?[x,y]:null,hit:describe(hit),contains:!!node&&node.contains(hit)});}return {viewport:[innerWidth,innerHeight],target,frames,coveringAncestors};})()`);
    return pointerFailureDetail(detail) ?? { unavailable: true };
  } catch { return { unavailable: true }; }
}

// One hit test at the pressed point. Only a miss may read the box, before the later diagnostic frames.
function pressedPointHit(selector, x, y) {
  const node = document.querySelector(selector);
  if (!node) return 'missing';
  if (node.contains(document.elementFromPoint(x, y)) === true) return true;
  try {
    const { left, top, right, bottom } = node.getBoundingClientRect();
    if ([x, y, left, top, right, bottom].every(Number.isFinite)) {
      return x >= left && x < right && y >= top && y < bottom ? 'inside' : 'outside';
    }
  } catch { /* The miss is still established. */ }
  return false;
}

/** A point that `expression` gives unchanged in two consecutive frames: read once, it can belong to a page still in motion (#1982). */
export async function settledPoint(renderer, waitFor, expression, name) {
  await waitFor(renderer, `new Promise(resolve=>requestAnimationFrame(()=>{const before=${expression};requestAnimationFrame(()=>{const after=${expression};
    globalThis.__settledPoint=after;resolve(before!==null&&after!==null&&before.x===after.x&&before.y===after.y);});}))`, name);
  return renderer.evaluate('globalThis.__settledPoint');
}

/** The centre of the control `selector` names, or `null` while it does not stand there topmost inside the window. */
export const controlCentre = (selector) => `(() => {const node=document.querySelector(${JSON.stringify(selector)}),r=node?.getBoundingClientRect();if(!r||r.width<=0||r.height<=0)return null;
  const x=r.left+r.width/2,y=r.top+r.height/2;return node.contains(document.elementFromPoint(x,y))?{x,y}:null;})()`;

/** Real pointer interaction: wait for layout motion, then require a visible, topmost target. */
export async function pointerClick(renderer, waitFor, selector, name, { rest = false, scroll = true, onFailure } = {}) {
  let stage = 'unknown';
  try {
    const query = JSON.stringify(selector);
    const reposition = scroll ? "node.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});" : '';
    if (scroll) await renderer.evaluate(`document.querySelector(${query})?.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})`);
    const actionable = `node && node.isConnected !== false && !node.matches?.(':disabled') && !node.closest?.('[inert],[aria-disabled="true"]')`;
    const measure = (move) => `(() => {const node=document.querySelector(${query});if(!(${actionable}))return null;${move}const r=node.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
      return r.width>0&&r.height>0&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&node.contains(document.elementFromPoint(x,y))?{x,y,width:r.width,height:r.height}:null;})()`;
    const pointExpression = measure(reposition);
    // A closed drawer changes the body's padding over several frames (#1490). A hit-test during
    // that transition can be true while its coordinates already belong to the next moving frame.
    const stableExpression = `new Promise(resolve=>requestAnimationFrame(()=>{const target=document.querySelector(${query}),before=${pointExpression};
      requestAnimationFrame(()=>{const after=${pointExpression};resolve(target===document.querySelector(${query})&&before!==null&&after!==null&&
        before.x===after.x&&before.y===after.y&&before.width===after.width&&before.height===after.height);});}))`;
    await waitFor(renderer, stableExpression, `${name}-pointer-target`);
    // The press point is read from the page as it rests, never by scrolling it once more. A control in a sticky bar that is stuck
    // to the window's edge keeps its place on screen while each scripted scroll moves the page one step, so it passes the check
    // above; the step that brings the bar to its own place moves the control at once, while a panel the page places against the
    // bar follows only on the scroll event of the next frame — measured in that instant the panel covers the control (J-11
    // `evaluation-rewrite-run`, 选项 under the open 先看计划 panel). No editor scrolls and presses within one frame.
    const ready = await renderer.evaluate(measure(''));
    if (ready === null) {
      stage = 'before-press';
      throw new Error(`${name}-target-moved-before-press`);
    }
    let point = { x: ready.x, y: ready.y };
    if (rest) {
      // As an editor's pointer does, it comes to rest on the control first, following it while the page still moves it; the page
      // keeps a control under a resting pointer in place. Once it has stayed under the pointer for two frames, it is pressed once.
      const resting = (at) => `new Promise(resolve=>requestAnimationFrame(()=>{const node=document.querySelector(${query});
        const under=()=>${actionable} && node===document.querySelector(${query}) && node.contains(document.elementFromPoint(${at.x},${at.y}));
        const before=under();requestAnimationFrame(()=>resolve(before&&under()));}))`;
      let rested = false;
      for (let moves = 0; moves < 20 && !rested; moves += 1) {
        stage = 'send';
        await renderer.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point, button: 'none', buttons: 0 });
        stage = 'unknown';
        rested = (await renderer.evaluate(resting(point))) === true;
        if (!rested) {
          const moved = await renderer.evaluate(pointExpression);
          if (moved !== null) point = { x: moved.x, y: moved.y };
        }
      }
      if (!rested) {
        stage = 'rest';
        throw new Error(`${name}-pointer-rest`);
      }
    }
    stage = 'send';
    await renderer.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 });
    stage = 'unknown';
    const hit = await renderer.evaluate(onFailure
      ? `(${pressedPointHit.toString()})(${query},${point.x},${point.y})`
      : `document.querySelector(${query})?.contains(document.elementFromPoint(${point.x},${point.y}))===true`);
    if (onFailure ? hit !== true : !hit) {
      if (hit === 'missing' || hit === 'outside' || hit === 'inside') stage = hit;
      else if (hit === false) stage = 'miss';
      throw new Error(`${name}-target-moved-after-press`);
    }
    stage = 'send';
    await renderer.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1 });
  } catch (error) {
    const detail = await capturePointerFailure(renderer, selector);
    if (error && typeof error === 'object') Object.defineProperty(error, 'pointerFailure', { value: detail, configurable: true });
    onFailure?.(error, stage);
    throw error;
  }
}

/** 思考强度's ordinary words, by the value a request carries (`off`: the request carries none). */
export const EFFORT_WORDS = Object.freeze({ off: '模型默认', none: '不启用思考', minimal: '最少', low: '低', medium: '中', high: '高', xhigh: '更高', max: '最高' });
export const EFFORT_UNKNOWN_SENTENCE = '还没有查到这个模型的可选强度。';
export const EFFORT_STALE_SENTENCE = '之前选的强度现在不可用，请重新选择。';

/**
 * A frozen `名称@档位` label as the page shows it now: ordinary mode says the level in the list's word (`名称@高`), developer mode
 * keeps the record's own level name (`名称@high`). The record itself always holds the level name.
 */
export async function frozenModelWords(renderer, label) {
  const ordinary = (await renderer.evaluate(`document.documentElement.dataset.technicalLayerVisible==='false'`)) === true;
  const at = label.lastIndexOf('@'), level = at < 0 ? '' : label.slice(at + 1);
  return ordinary && level !== 'off' && Object.hasOwn(EFFORT_WORDS, level) ? `${label.slice(0, at)}@${EFFORT_WORDS[level]}` : label;
}

/**
 * What the engine shows of an open chooser's 思考强度: the list, the value chosen, the words on its trigger, and the sentence under
 * it with whether it lies inside the window and on top. Geometry comes from `innerWidth` / `innerHeight`; nothing is scrolled.
 */
export async function dispatchEffortFacts(renderer, selector) {
  return renderer.evaluate(`(() => {const root=document.querySelector(${JSON.stringify(selector)}),panel=root?.querySelector('.dispatch-chooser-panel'),select=root?.querySelector('select[aria-label="本次任务的思考强度"]');
    if(!panel||!select)return null;
    const inside=(node)=>{const r=node.getBoundingClientRect();return r.width>0&&r.height>0&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&panel.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));};
    const trigger=select.nextElementSibling,note=panel.querySelector('.dispatch-chooser-effort-note'),sentence=note?.querySelector('[data-effort-note="reason"],[data-effort-note="stale"]');
    const shown=sentence instanceof HTMLElement&&getComputedStyle(note).display!=='none';
    return {values:Array.from(select.options).map(option=>option.value),labels:Array.from(select.options).map(option=>option.textContent),selected:select.value,state:select.dataset.effortState??null,
      shown:trigger?.matches('.ui-select-trigger')?trigger.firstElementChild.textContent:null,triggerInside:trigger instanceof HTMLElement&&inside(trigger),
      note:shown?sentence.textContent:'',noteKind:shown?sentence.dataset.effortNote:null,noteInside:shown?inside(sentence):null,noteDisplay:note instanceof HTMLElement?getComputedStyle(note).display:null,typed:panel.querySelector('input:not(.ui-select-filter)')!==null,window:[innerWidth,innerHeight]};})()`);
}

/**
 * Chooses a Task's model and 思考强度 with the real pointer. `effort: 'first'` takes the model's first own level, and leaves 模型默认
 * where the model offers no level (0.8.0 stage one); a named value or word must be offered. Before the chooser closes, its 思考强度
 * is read at engine level and checked: 模型默认 first, no typed value, its trigger in the window, and a list of 模型默认 alone always
 * with its sentence in view. `seen` receives those facts for the Journey's own assertions.
 */
export async function chooseDispatch(renderer, waitFor, selector, name, { model = 'next', effort = 'first', reset = false, press = pointerClick, excludeModel = null, seen = null } = {}) {
  const root = JSON.stringify(selector);
  if (!(await renderer.evaluate(`document.querySelector(${root})?.open===true`))) await press(renderer, waitFor, `${selector} > summary`, `${name}-open`);
  await waitFor(renderer, `(() => {const panel=document.querySelector(${root})?.querySelector('.dispatch-chooser-panel');if(!panel)return false;
    const r=panel.getBoundingClientRect();return r.width>0&&r.height>0&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&panel.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));})()`, `${name}-panel-visible`);
  const pick = async (label, choice) => {
    const select = `${selector} select[aria-label=${JSON.stringify(label)}]`;
    const index = await renderer.evaluate(`(() => {const select=document.querySelector(${JSON.stringify(select)}),options=Array.from(select.options),plain=(option)=>option.textContent.replace(/^★ /u,'');
      return ${JSON.stringify(choice)}==='next'?options.findIndex((option,index)=>!option.disabled&&index!==select.selectedIndex&&(${JSON.stringify(label)}!=='本次任务的模型'||plain(option)!==${JSON.stringify(excludeModel)})):${JSON.stringify(choice)}==='first'?options.findIndex(option=>!option.disabled&&option.value!=='off'):options.findIndex(option=>plain(option)===${JSON.stringify(choice)}||option.value===${JSON.stringify(choice)});})()`);
    if (index < 0) throw new Error(`${name}-choice-unavailable/${label}`);
    await press(renderer, waitFor, `${select} + .ui-select-trigger`, `${name}-${label}-select`);
    await press(renderer, waitFor, `${select} ~ .ui-select-popover .ui-select-option[data-index="${index}"]`, `${name}-${label}-option`);
    await waitFor(renderer, `(() => {const sheet=document.querySelector(${root})?.closest('dialog.review-sheet'),progress=sheet?.querySelector('.review-preparation-progress');return !progress||progress.hidden;})()`, `${name}-${label}-choice-settled`);
  };
  if (reset) await press(renderer, waitFor, `${selector} .dispatch-chooser-panel > button`, `${name}-reset`);
  else {
    await pick('本次任务的模型', model);
    const levels = await renderer.evaluate(`Array.from(document.querySelector(${root}).querySelector('select[aria-label="本次任务的思考强度"]').options).filter(option=>option.value!=='off').length`);
    if (effort !== 'first' || levels > 0) await pick('本次任务的思考强度', effort);
  }
  await waitFor(renderer, `(() => {const panel=document.querySelector(${root})?.querySelector('.dispatch-chooser-panel');if(!panel)return false;
    const r=panel.getBoundingClientRect();return r.width>0&&r.height>0&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight;})()`, `${name}-panel-settled`);
  const facts = await dispatchEffortFacts(renderer, selector);
  console.log(`DISPATCH_EFFORT/${name}/${JSON.stringify(facts === null ? null : { values: facts.values, selected: facts.selected, state: facts.state, noteKind: facts.noteKind, noteInside: facts.noteInside, triggerInside: facts.triggerInside, window: facts.window })}`);
  if (facts === null || facts.values[0] !== 'off' || !facts.labels[0].startsWith(EFFORT_WORDS.off) || facts.values.includes('__other') || facts.typed || facts.triggerInside !== true ||
      !facts.values.includes(facts.selected) || (facts.values.length === 1 && (facts.note === '' || facts.noteInside !== true))) throw new Error(`${name}-effort-list`);
  if (seen !== null) await seen(facts);
  const label = await renderer.evaluate(`document.querySelector(${root}).querySelector('summary').textContent`);
  await press(renderer, waitFor, `${selector} > summary`, `${name}-close`);
  return label;
}

// Issue #1673: when J-01 fails where the renderer session closed or where the import page was to offer the existing-book
// target, the failure also says what state it found, so one failed run is enough to tell a state error from a timing one.
// What it says is counts, booleans and fixed words only. A Book's title, a path, page text or anything a user typed never
// enters a field: every field is rebuilt here from its own type, so an unexpected value discards the whole state instead of
// reaching a log. The state is printed on a failure only; a passing run prints nothing of it.

const COUNT_LIMIT = 1_000;
const SCREENS = ['none', 'landing', 'book-overview', 'target', 'relationship', 'title', 'import', 'review', 'editor', 'other'];
const VALUE_CLASSES = ['none', 'existing-book', 'new-book', 'other'];

const count = (value) => Number.isInteger(value) && value >= 0 && value <= COUNT_LIMIT;
const flag = (value) => typeof value === 'boolean';
const word = (words) => (value) => words.includes(value);

// Each state names its fields and the test a value must pass, in the order its line prints them.
const SHAPES = {
  session: {
    browserConnected: flag, windowsRead: flag, windows: count, visibleWindows: count, unreadWindows: count,
    sessionsOpen: count, sessionsClosed: count, pendingAtClose: count, pendingNow: count,
  },
  target: {
    screen: word(SCREENS), choices: flag, selector: flag, options: count, existingOptions: count,
    valueClass: word(VALUE_CLASSES), hit: flag,
  },
};

/** A state rebuilt from its closed shape, or `null` when it is not one: a field of another type, value or an extra key is dropped. */
export function failureStateDetail(value) {
  if (!value || typeof value !== 'object' || !Object.hasOwn(SHAPES, value.kind)) return null;
  if (value.unavailable === true) return { kind: value.kind, unavailable: true };
  const detail = { kind: value.kind };
  for (const [field, accepts] of Object.entries(SHAPES[value.kind])) {
    if (!accepts(value[field])) return null;
    detail[field] = value[field];
  }
  return detail;
}

const bit = (value) => (value ? 1 : 0);

/** The one fixed line a rebuilt state prints. */
export function formatFailureState(detail) {
  if (detail.unavailable) return `${detail.kind}:unavailable`;
  if (detail.kind === 'target') {
    return `target:screen=${detail.screen},choices=${bit(detail.choices)},selector=${bit(detail.selector)},options=${detail.options},` +
      `existing=${detail.existingOptions},value=${detail.valueClass},hit=${bit(detail.hit)}`;
  }
  const windows = detail.windowsRead ? `windows=${detail.windows},visible=${detail.visibleWindows},unread=${detail.unreadWindows}` : 'windows=unread';
  return `session:connected=${bit(detail.browserConnected)},${windows},open=${detail.sessionsOpen},closed=${detail.sessionsClosed},` +
    `pendingAtClose=${detail.pendingAtClose},pending=${detail.pendingNow}`;
}

/** Let a failure carry its state; the controller prints it beside the stage and check lines. */
export function attachFailureState(error, detail) {
  if (error && typeof error === 'object') Object.defineProperty(error, 'stateFailure', { value: detail, configurable: true });
  return error;
}

/**
 * The page-side expression for the import target chooser, evaluated only after its wait has failed. It reads counts, the
 * class of the current option and whether that option is `choiceId`; the Book's title in an option's label is never read.
 */
export function targetStateScript(choiceId) {
  return `(() => {
    const select = document.querySelector('#import-book');
    const options = select ? Array.from(select.options) : [];
    const screen = document.querySelector('#screen')?.dataset.screen ?? '';
    const current = select?.selectedOptions[0]?.dataset.importTargetChoice;
    return {
      screen: screen === '' ? 'none' : /^import/u.test(screen) ? 'import' : ['landing', 'book-overview', 'target', 'relationship', 'title', 'review', 'editor'].includes(screen) ? screen : 'other',
      choices: document.querySelector('[data-import-relationship-choices]') !== null,
      selector: select !== null && select !== undefined,
      options: options.length,
      existingOptions: options.filter((option) => option.dataset.importTargetChoice === 'existing-book').length,
      valueClass: !select?.selectedOptions[0] ? 'none' : current === 'existing-book' || current === 'new-book' ? current : 'other',
      hit: select?.value === ${JSON.stringify(choiceId)},
    };
  })()`;
}
