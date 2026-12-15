import { MiniElement, miniDocument } from './mini-dom.js';

/**
 * What Preact reads of a node beyond the mini DOM (Issue #1886): the tree by `childNodes` and siblings, text by `data`, and the
 * event properties that tell it an event's real name. `oncompositionend` is left out, as it is in every browser.
 */
export function installPreactDom(): void {
  const own = (name: string, descriptor: PropertyDescriptor & ThisType<MiniElement>): void => {
    if (!(name in MiniElement.prototype)) Object.defineProperty(MiniElement.prototype, name, { configurable: true, ...descriptor });
  };
  own('nodeType', { get() { return this.tagName === '#TEXT' ? 3 : 1; } });
  own('localName', { get() { return this.tagName.toLowerCase(); } });
  own('namespaceURI', { get: () => 'http://www.w3.org/1999/xhtml' });
  own('ownerDocument', { get: () => miniDocument });
  own('parentNode', { get() { return this.parentElement; } });
  own('childNodes', { get() { return this.children; } });
  own('firstChild', { get() { return this.children[0] ?? null; } });
  own('nextSibling', { get() { const siblings = this.parentElement?.children ?? []; return siblings[siblings.indexOf(this) + 1] ?? null; } });
  own('data', { get() { return this.textContent; }, set(value: string) { this.textContent = value; } });
  own('removeChild', { value(this: MiniElement, child: MiniElement) { child.remove(); return child; } });
  own('appendChild', { value(this: MiniElement, child: MiniElement) { this.append(child); return child; } });
  for (const name of ['onclick', 'oninput', 'onchange', 'onkeydown']) own(name, { value: null, writable: true });
}
