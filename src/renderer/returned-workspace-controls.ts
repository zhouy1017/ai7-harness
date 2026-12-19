import type { ReturnedConfirmation, ReturnedLinkKey } from '../shared/protocol/returned-review.js';
import type { WorkbenchStore } from './workbench/store.js';

import { localInstantLabel } from './plan-preview-labels.js';

/** Preserve a date without a timezone as written by the author. */
export const returnTime = (value: string | null | undefined): string =>
  value && /T.*(?:Z|[+-]\d\d:\d\d)$/iu.test(value) ? localInstantLabel(value) : value ?? '';

export type Action = () => Promise<string | void> | void;
export interface ReturnPane {
  api: NonNullable<WorkbenchStore['host']['returned']>;
  store: WorkbenchStore;
  link: ReturnedConfirmation;
  key: ReturnedLinkKey;
  run(action: Action): void;
  /** A closed Book cannot initiate the next call in a chain. */
  current(): boolean;
  settle(): Promise<boolean>;
  focusTitle(): void;
  draftChanged(): void;
  invalidate(): void;
}

export function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}
export const note = (text: string) => node('p', text, 'workbench-note');
export const problem = (text: string) => node('p', text, 'workbench-problem');
export function section(title: string, ...children: HTMLElement[]) {
  const el = node('section', '', 'workbench-section');
  el.append(node('h4', title), ...children);
  return el;
}
export function row(...children: HTMLElement[]) {
  const el = node('div', '', 'workbench-row');
  el.append(...children);
  return el;
}
export function button(name: string, label: string, press: () => void, disabled = false) {
  const el = node('button', label, 'btn secondary');
  el.type = 'button';
  el.dataset.returned = name;
  el.disabled = disabled;
  el.addEventListener('click', press);
  return el;
}
export function toggle(name: string, label: string, selected: boolean, press: () => void) {
  const el = button(name, label, press);
  el.setAttribute('aria-pressed', String(selected));
  return el;
}

/** Only unsent words go into the existing Book memory. Sources, locks, permissions and decisions are read again. */
export function field(store: WorkbenchStore, id: string, label: string, initial = '') {
  const el = node('label', '', 'workbench-field');
  const input = node('textarea');
  input.rows = 2;
  input.dataset.returnedField = id;
  const key = 'return:' + id;
  input.value = store.draft(key, initial);
  input.addEventListener('input', () => store.setDraft(key, input.value, true));
  el.append(node('span', label), input);
  return { el, read: () => input.value.trim(), clear: () => store.setDraft(key, '') };
}

export function choice(label: string, options: readonly string[]) {
  const el = node('label', '', 'workbench-field');
  const select = node('select');
  select.append(node('option', '请选择'));
  options.forEach((name, index) => {
    const option = node('option', name);
    option.value = String(index);
    select.append(option);
  });
  el.append(node('span', label), select);
  return { el, index: () => select.selectedIndex - 1 };
}

export function locate(store: WorkbenchStore, blockId: string, label = '到这一处') {
  return button('locate', label, () => void store.host.jump(blockId));
}

export function safeProblem(store: WorkbenchStore, error: unknown) {
  const fallback = '暂时无法核对结果。请重新读取记录，确认后再试。';
  const words = store.host.errorMessage(error, fallback);
  return /[\\/]|[A-Z_]{4,}|[a-z]{5,}/u.test(words) ? fallback : words;
}
