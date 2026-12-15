/**
 * A minimal DOM for renderer unit tests that run in Node (Issue #423, slice 7a): elements with attributes, `dataset`, children,
 * form-control properties, bubbling events, focus and a small selector engine (tag, `.class`, `[attr]`, `[attr="value"]`,
 * descendant and spaced child (` > `) combinators and comma lists). It is enough to mount one renderer surface and drive it by its data attributes; it
 * lays nothing out and runs no styles. No dependency is added: the suite stays in vitest's `node` environment.
 */

type Listener = (event: MiniEvent) => void;

export interface MiniEvent {
  readonly type: string;
  readonly bubbles?: boolean;
  readonly detail?: unknown;
  readonly key?: string;
  readonly repeat?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly relatedTarget?: EventTarget | MiniElement | null;
  target?: MiniElement;
  currentTarget?: MiniElement;
  defaultPrevented?: boolean;
  preventDefault?(): void;
  stopPropagation?(): void;
}

const camelToData = (key: string): string => `data-${key.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)}`;
const dataToCamel = (name: string): string => name.slice(5).replace(/-([a-z])/gu, (_match, letter: string) => letter.toUpperCase());

export class MiniElement {
  readonly tagName: string;
  readonly attributes = new Map<string, string>();
  readonly children: MiniElement[] = [];
  parentElement: MiniElement | null = null;
  #text = '';
  #listeners = new Map<string, Listener[]>();
  getClientRects(): Array<object> { return this.hidden ? [] : [{}]; }
  hasChildNodes(): boolean { return this.children.length > 0 || this.#text.length > 0; }
  open = false;
  show(): void { this.open = true; }
  close(): void { this.open = false; this.dispatchEvent({ type: 'close' }); }
  matches(selector: string): boolean { return selector === ':hover' ? false : matches(this, selector); }
  hidden = false;
  disabled = false;
  checked = false;
  readOnly = false;
  required = false;
  value = '';
  type = '';
  name = '';
  placeholder = '';
  title = '';
  rows = 0;
  maxLength = -1;
  tabIndex = 0;
  scrollTop = 0;
  scrollLeft = 0;
  selectionStart: number | null = null;
  selectionEnd: number | null = null;
  selectionDirection: 'forward' | 'backward' | 'none' = 'none';
  setSelectionRange(start: number, end: number, direction: 'forward' | 'backward' | 'none' = 'none'): void {
    this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = direction;
  }
  readonly dataset: Record<string, string>;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    const element = this;
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_target, key) => typeof key === 'string' ? element.attributes.get(camelToData(key)) : undefined,
      set: (_target, key, value) => {
        if (typeof key === 'string') element.attributes.set(camelToData(key), String(value));
        return true;
      },
      deleteProperty: (_target, key) => {
        if (typeof key === 'string') element.attributes.delete(camelToData(key));
        return true;
      },
      has: (_target, key) => typeof key === 'string' && element.attributes.has(camelToData(key)),
      ownKeys: () => Array.from(element.attributes.keys()).filter((name) => name.startsWith('data-')).map(dataToCamel),
      getOwnPropertyDescriptor: (_target, key) => typeof key === 'string' && element.attributes.has(camelToData(key))
        ? { enumerable: true, configurable: true, value: element.attributes.get(camelToData(key)) } : undefined,
    });
  }

  get className(): string { return this.attributes.get('class') ?? ''; }
  get childElementCount(): number { return this.children.filter((child) => child.tagName !== '#TEXT').length; }
  get firstElementChild(): MiniElement | null { return this.children.find((child) => child.tagName !== '#TEXT') ?? null; }
  get lastElementChild(): MiniElement | null { return this.children.findLast((child) => child.tagName !== '#TEXT') ?? null; }
  set className(value: string) { this.attributes.set('class', value); }
  get classList(): { contains(name: string): boolean; add(...names: string[]): void; remove(...names: string[]): void } {
    return {
      contains: (name) => this.className.split(/\s+/u).includes(name),
      add: (...names) => { this.className = [...new Set([...this.className.split(/\s+/u).filter(Boolean), ...names])].join(' '); },
      remove: (...names) => { this.className = this.className.split(/\s+/u).filter((name) => name && !names.includes(name)).join(' '); },
    };
  }
  get id(): string { return this.attributes.get('id') ?? ''; }
  set id(value: string) { this.attributes.set('id', value); }
  get htmlFor(): string { return this.attributes.get('for') ?? ''; }
  set htmlFor(value: string) { this.attributes.set('for', value); }

  get textContent(): string {
    return this.children.length === 0 ? this.#text : this.#text + this.children.map((child) => child.textContent).join('');
  }
  set textContent(value: string | null) {
    for (const child of this.children) child.parentElement = null;
    this.children.length = 0;
    this.#text = value ?? '';
  }

  get isConnected(): boolean {
    let node: MiniElement | null = this;
    while (node !== null) {
      if (node === miniDocument.body) return true;
      node = node.parentElement;
    }
    return false;
  }

  setAttribute(name: string, value: string): void { this.attributes.set(name, String(value)); }
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
  removeAttribute(name: string): void { this.attributes.delete(name); }
  hasAttribute(name: string): boolean { return this.attributes.has(name); }

  append(...nodes: Array<MiniElement | string>): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        const text = new MiniElement('#text');
        text.#text = node;
        this.#adopt(text);
      } else {
        this.#adopt(node);
      }
    }
  }
  prepend(...nodes: Array<MiniElement | string>): void {
    const added = new MiniElement('fragment'); added.append(...nodes);
    const incoming = [...added.children];
    for (const node of incoming) { node.remove(); node.parentElement = this; }
    this.children.unshift(...incoming);
  }
  insertBefore(node: MiniElement, reference: MiniElement | null): MiniElement {
    if (node === reference) return node;
    node.remove();
    node.parentElement = this;
    if (reference === null) this.children.push(node);
    else this.children.splice(this.children.indexOf(reference), 0, node);
    return node;
  }
  replaceWith(...nodes: Array<MiniElement | string>): void {
    const parent = this.parentElement;
    if (parent === null) return;
    const fragment = new MiniElement('fragment'); fragment.append(...nodes);
    for (const node of [...fragment.children]) parent.insertBefore(node, this);
    this.remove();
  }
  replaceChildren(...nodes: Array<MiniElement | string>): void {
    for (const child of this.children) child.parentElement = null;
    this.children.length = 0;
    this.#text = '';
    this.append(...nodes);
  }
  remove(): void {
    const parent = this.parentElement;
    if (parent === null) return;
    parent.children.splice(parent.children.indexOf(this), 1);
    this.parentElement = null;
  }
  before(...nodes: MiniElement[]): void {
    for (const node of nodes) this.parentElement?.insertBefore(node, this);
  }
  after(...nodes: MiniElement[]): void {
    const parent = this.parentElement;
    if (parent === null) return;
    const next = parent.children[parent.children.indexOf(this) + 1] ?? null;
    for (const node of nodes) parent.insertBefore(node, next);
  }
  #adopt(node: MiniElement): void {
    node.remove();
    node.parentElement = this;
    this.children.push(node);
  }
  contains(node: unknown): boolean {
    let current = node instanceof MiniElement ? node : null;
    while (current !== null) {
      if (current === this) return true;
      current = current.parentElement;
    }
    return false;
  }
  closest(selector: string): MiniElement | null {
    let current: MiniElement | null = this;
    while (current !== null) {
      if (matches(current, selector)) return current;
      current = current.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): MiniElement[] {
    const found: MiniElement[] = [];
    const walk = (node: MiniElement): void => {
      for (const child of node.children) {
        if (child.tagName !== '#TEXT' && matches(child, selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  addEventListener(type: string, listener: Listener): void {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
  }
  removeEventListener(type: string, listener: Listener): void {
    this.#listeners.set(type, (this.#listeners.get(type) ?? []).filter((entry) => entry !== listener));
  }
  dispatchEvent(event: MiniEvent): boolean {
    let stopped = false;
    const dispatched: MiniEvent = Object.assign(event, {
      target: event.target ?? this,
      defaultPrevented: event.defaultPrevented ?? false,
      preventDefault() { dispatched.defaultPrevented = true; },
      stopPropagation() { stopped = true; },
    });
    let node: MiniElement | null = this;
    while (node !== null) {
      dispatched.currentTarget = node;
      for (const listener of node.#listeners.get(event.type) ?? []) listener.call(node, dispatched);
      if (!event.bubbles || stopped) break;
      node = node.parentElement;
    }
    return !dispatched.defaultPrevented;
  }
  click(): void {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click', bubbles: true });
  }
  focus(): void { miniDocument.activeElement = this; }
  scrollIntoView(): void { /* nothing lays out */ }
  #style: Record<string, string> | undefined;
  /** The style object a renderer writes (the page's policy refuses style attributes); nothing reads it but tests. */
  get style(): Record<string, string> { return (this.#style ??= {}); }
  set style(value: Record<string, string>) { this.#style = value; }
  /** Nothing is styled: every element counts as rendered unless a test says otherwise. */
  checkVisibility(): boolean { return true; }
  /** Nothing lays out: every box is empty at the origin unless a test gives it a place. */
  getBoundingClientRect(): { top: number; bottom: number; left: number; right: number; width: number; height: number } {
    return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
  }
}

export class MiniButton extends MiniElement {}
export class MiniInput extends MiniElement {}
export class MiniTextArea extends MiniElement {}

/** Whether `element` matches a selector list of compound selectors joined by descendant combinators. */
function matches(element: MiniElement, selector: string): boolean {
  return splitList(selector).some((complex) => {
    const parts = complex.trim().split(/\s+(?![^[]*\])/u).filter(Boolean);
    if (!compound(element, parts.at(-1)!)) return false;
    let ancestor = element.parentElement;
    for (let index = parts.length - 2; index >= 0; index -= 1) {
      // ` > `: the part before it is the very parent, not any ancestor.
      const child = parts[index] === '>';
      if (child) index -= 1;
      while (ancestor !== null && !compound(ancestor, parts[index]!)) ancestor = child ? null : ancestor.parentElement;
      if (ancestor === null) return false;
      ancestor = ancestor.parentElement;
    }
    return true;
  });
}

function splitList(selector: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const character of selector) {
    if (character === '[') depth += 1;
    if (character === ']') depth -= 1;
    if (character === ',' && depth === 0) {
      out.push(current);
      current = '';
    } else {
      current += character;
    }
  }
  out.push(current);
  return out;
}

function compound(element: MiniElement, part: string): boolean {
  if (part === "*") return element.tagName !== "#TEXT";
  const pattern = /([a-zA-Z][\w-]*)|\.([\w-]+)|\[([\w-]+)(?:="((?:[^"\\]|\\.)*)")?\]|(:[\w-]+(?:\([^)]*\))?)/gu;
  let match: RegExpExecArray | null;
  let consumed = 0;
  while ((match = pattern.exec(part)) !== null) {
    consumed += match[0].length;
    const [, tag, className, attribute, value, pseudo] = match;
    if (tag !== undefined && element.tagName !== tag.toUpperCase()) return false;
    if (className !== undefined && !element.className.split(/\s+/u).includes(className)) return false;
    if (attribute !== undefined) {
      const actual = element.getAttribute(attribute);
      if (actual === null) return false;
      if (value !== undefined && actual !== value.replace(/\\(.)/gu, '$1')) return false;
    }
    if (pseudo === ':disabled' && !element.disabled) return false;
    if (pseudo === ':checked' && !element.checked) return false;
    if (pseudo === ':not(:disabled)' && element.disabled) return false;
  }
  if (consumed !== part.length) throw new Error(`mini-dom cannot read the selector part "${part}"`);
  return true;
}

export const miniDocument = {
  visibilityState: 'visible',
  addEventListener(type: string, listener: Listener): void { miniDocument.body.addEventListener(type, listener); },
  removeEventListener(type: string, listener: Listener): void { miniDocument.body.removeEventListener(type, listener); },
  body: new MiniElement('body'),
  activeElement: null as MiniElement | null,
  adoptedStyleSheets: [] as Array<{ cssRules: Array<{ cssText: string }>; replaceSync(text: string): void }>,
  querySelector(selector: string): MiniElement | null { return miniDocument.body.querySelector(selector); },
  createElementNS(_namespace: string, tag: string): MiniElement { return new MiniElement(tag); },
  createTextNode(data: string): MiniElement { const text = new MiniElement('#text'); text.textContent = data; return text; },
  createElement(tag: string): MiniElement {
    if (tag === 'button') return new MiniButton(tag);
    if (tag === 'input') return new MiniInput(tag);
    if (tag === 'textarea') return new MiniTextArea(tag);
    return new MiniElement(tag);
  },
};

/** Install the minimal DOM as the globals a renderer module reads; answers how to take them away again. */
export function installMiniDom(): () => void {
  const globals = globalThis as Record<string, unknown>;
  const saved = ['document', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'CSS', 'CSSStyleSheet'].map((key) => [key, globals[key]] as const);
  miniDocument.body.replaceChildren();
  miniDocument.activeElement = null;
  miniDocument.adoptedStyleSheets = [];
  globals['CSSStyleSheet'] = class { cssRules: Array<{ cssText: string }> = []; replaceSync(text: string): void { this.cssRules = text ? [{ cssText: text }] : []; } };
  globals['document'] = miniDocument;
  globals['HTMLElement'] = MiniElement;
  globals['HTMLButtonElement'] = MiniButton;
  globals['HTMLInputElement'] = MiniInput;
  globals['HTMLTextAreaElement'] = MiniTextArea;
  globals['CSS'] = { escape: (value: string) => value.replace(/["\\]/gu, '\\$&') };
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete globals[key];
      else globals[key] = value;
    }
  };
}
