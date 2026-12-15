import { readFileSync } from 'node:fs';
import { createContext, runInContext, runInNewContext } from 'node:vm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const controller = await import(new URL('../../e2e/controller.mjs', import.meta.url).href) as {
  SIDEBAR: { destination(name: string): string };
  journeyCheckLabel(error: unknown): string | null;
};

// Exercise the real callback and book lookup without starting the Electron entry point.
const source = readFileSync(new URL('../../e2e/run-j13.mjs', import.meta.url), 'utf8');
const helpers = ['requireJourney', 'waitFor', 'assertRenderer', 'fill', 'clickSelector', 'openFoundBook']
  .map(name => source.match(new RegExp(`^(?:async )?function ${name}\\([\\s\\S]*?^}`, 'm'))![0]).join('\n');
const toLibrary = source.match(/toLibrary:\s*(async window => \{[\s\S]*?^\s*\}),/mu)![1];

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

async function lookup(scenario: 'away' | 'restart' | 'never' | 'disabled') {
  const actions: string[] = [];
  class Button {
    constructor(readonly click: () => void, public disabled = false) {}
    closest() { return null; }
    getAttribute() { return null; }
    dataset = { navDestination: 'library' };
    querySelector() { return { textContent: '书库' }; }
  }
  class Input {
    readonly form = {};
    value = '';
    readonly find = new Button(() => actions.push('find'), true);
    dispatchEvent() {
      actions.push(this === old ? 'fill-old' : 'fill-new');
      this.find.disabled = scenario === 'disabled' || !this.value;
    }
  }
  const old = new Input();
  let current = scenario === 'restart' || scenario === 'never' ? old : null;
  const library = new Button(() => {
    actions.push('navigate');
    if (scenario !== 'never') setTimeout(() => { current = new Input(); }, 10);
  });
  const book = new Button(() => actions.push('book'));
  const screen = {};
  const document = {
    querySelector(selector: string) {
      if (selector === controller.SIDEBAR.destination('library')) return library;
      if (selector === '[data-screen="landing"]') return current && screen;
      if (selector === '[data-screen="landing"] form.book-filter') return current?.form ?? null;
      if (selector === '#book-filter-text') return current;
      if (selector === '[data-book-filter-action="find"]') return current?.find;
      if (selector === '[data-screen="landing"] button[data-book-id="member"]') return book;
      if (selector === '.editor-shell[data-book-id="member"]') return actions.includes('book');
      throw new Error('Unexpected selector');
    },
  };
  const page = createContext({ document, Event, HTMLElement: Button, HTMLButtonElement: Button, HTMLInputElement: Input });
  const renderer = {
    async evaluate(expression: string): Promise<unknown> {
      const result: unknown = await runInContext(expression, page);
      // Let a pending navigation finish between the single fill and the single find.
      if (scenario === 'restart' && current === old && old.value) await new Promise(resolve => setTimeout(resolve, 10));
      return result;
    },
  };
  const run = runInNewContext(`${helpers}
    (async () => {
      await (${toLibrary})(renderer);
      await openFoundBook(renderer, 'x', 'member', 'skill-use-review');
    })()`, { ...controller, renderer, performance, setTimeout, clearTimeout }) as Promise<void>;
  const check = run.then(() => null, error => controller.journeyCheckLabel(error) ?? 'unclassified');
  await vi.runAllTimersAsync();
  return { actions, check: await check };
}

it.each(['away', 'restart'] as const)('uses the arriving library once from %s', async scenario => {
  expect(await lookup(scenario)).toEqual({ actions: ['navigate', 'fill-new', 'find', 'book'], check: null });
});

it('rejects a library that never replaces the startup form', async () => {
  expect(await lookup('never')).toEqual({ actions: ['navigate'], check: 'skill-use-landing' });
});

it('still fails find if the new form stays disabled after input', async () => {
  expect(await lookup('disabled')).toEqual({ actions: ['navigate', 'fill-new'], check: 'skill-use-review-find' });
});
