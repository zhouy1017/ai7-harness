import { createContext, runInContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Issue #1843: J-16's second return from 工作概览 made one check of five different failures, so a red Gate named none of them.
// Every reading here is synthetic: no page, Book or manuscript is read. `e2e/*.mjs` is loaded as in journey-check-markers.test.ts.
type Reading = Record<string, unknown> | null | undefined;
type Renderer = { evaluate(expression: string): Promise<unknown>; send(method: string, input: { type: string }): Promise<void> };
type WaitFor = (renderer: Renderer, expression: string, name: string) => Promise<void>;
type Check = (condition: unknown, name: string, detail?: unknown) => void;

const { readingPlaceSurvivesOverview } = (await import(new URL('../../e2e/return-places.mjs', import.meta.url).href)) as {
  readingPlaceSurvivesOverview(renderer: Renderer, waitFor: WaitFor, check: Check, name: string): Promise<void>;
};
const controller = (await import(new URL('../../e2e/controller.mjs', import.meta.url).href)) as {
  journeyCheckFailure(journey: string, check: unknown): Error;
  formatJourneyCheckLine(journey: string, location: string, error: unknown): string | null;
  collectJourneyCheck(result: { stderr: string }, journey: string, failure: { location: string; errorClass: string }): string | null;
};

const LOCATION = 'overview-return-reading-place';
const BLOCK = 'synthetic-block';
const reading = (change: Record<string, unknown> = {}) => ({
  blockId: BLOCK, top: 300, scrollTop: 900, room: 900, height: 600, window: [1008, 681], shows: true, painted: true,
  caretBlockId: BLOCK, caretShows: true, first: 'synthetic-first', wheel: { x: 400, y: 340 }, ...change,
});
// Run the same navigation as the full Journey. The two disclosures share
// one open panel, and each link is reachable only after its group opens.
function sidebar() {
  const actions: string[] = [];
  const listeners = new Map<string, (event: object) => void>();
  let active = '', hit: ReturnType<typeof control>;
  function control(name: string, group: string, toggle = false) {
    return {
      name, group, toggle, closest: () => !toggle && active !== group ? {} : null,
      querySelector: () => ({ textContent: name }),
      getAttribute: (key: string) => key === 'aria-controls' ? group : key === 'aria-expanded' ? String(group === active) : null,
      checkVisibility: () => toggle || group === active, getAnimations: () => [], matches: (selector: string) => selector !== ':disabled',
      contains(node: unknown): boolean { return this === node; },
      getBoundingClientRect() { hit = this; return { left: 5, right: 25, width: 20, top: 5, bottom: 25, height: 20 }; },
    };
  }
  const entries = new Map([
    ['#app-sidebar button[data-nav-group="records"]', control('书本档案', 'records', true)],
    ['#app-sidebar button[data-nav-group="manuscripts"]', control('文稿', 'manuscripts', true)],
    ['#app-sidebar [data-nav-book-section="overview"]', control('工作概览', 'records')],
    ['#app-sidebar [data-nav-book-section="manuscript"]', control('主稿件', 'manuscripts')],
  ]);
  const context = createContext({
    innerWidth: 1008, innerHeight: 681, requestAnimationFrame: (callback: () => void) => callback(),
    window: { addEventListener: listeners.set.bind(listeners), removeEventListener: listeners.delete.bind(listeners) },
    document: {
      hasFocus: () => true, visibilityState: 'visible', elementFromPoint: () => hit,
      querySelector: (selector: string) => entries.get(selector),
      querySelectorAll: (selector: string) => entries.has(selector) ? [entries.get(selector)] : [],
      getElementById: (id: string) => ({ contains: (node: typeof hit) => id === node.group }),
    },
  });
  const emit = (type: string) => listeners.get(type)?.({ type, target: hit, button: 0, isTrusted: true });
  return { actions, evaluate: (expression: string) => runInContext(expression, context), send: async (_method: string, event: { type: string }) => {
    if (event.type === 'mousePressed') emit('mousedown');
    if (event.type === 'mouseReleased') {
      emit('mouseup'); emit('click');
      actions.push(hit.name);
      if (hit.toggle) active = hit.group;
    }
  } };
}

/** The whole helper over five synthetic readings — the pane, the place read, both reads of the first return, the second. */
async function secondReturn(again: Reading, back: Reading = reading()) {
  const readings: Reading[] = [...Array<Reading>(2).fill(reading({ caretBlockId: 'synthetic-first', caretShows: false })), back, back, again];
  const waits: string[] = [];
  const checks: string[] = [];
  let read = 0;
  const navigation = sidebar();
  const renderer: Renderer = {
    evaluate: async (expression) => expression.includes('manuscript-editor') ? readings[read++] : navigation.evaluate(expression),
    send: navigation.send,
  };
  const check: Check = (condition, name) => {
    checks.push(name);
    if (!condition) throw controller.journeyCheckFailure('J-16', name);
  };
  let error: unknown = null;
  try {
    await readingPlaceSurvivesOverview(renderer, async (_renderer, _expression, name) => { waits.push(name); }, check, 'reading-place');
  } catch (thrown) { error = thrown; }
  expect(read).toBe(readings.length);
  expect(navigation.actions).toEqual(Array(2).fill(['书本档案', '工作概览', '文稿', '主稿件']).flat());
  const line = controller.formatJourneyCheckLine('J-16', LOCATION, error);
  // What the orchestration reads of the child: the line the controller prints, through the collector the Gate already uses.
  const label = controller.collectJourneyCheck({ stderr: `J-16/${LOCATION}\n${line}` }, 'J-16', { location: LOCATION, errorClass: 'journey-failure' });
  return { error, label, waits, checks };
}

const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
afterEach(() => { log.mockClear(); });

describe('the second return of J-16 names what was wrong with it (#1843)', () => {
  it.each([298, 300, 302])('passes a paragraph that came back within two pixels (top %i)', async (top) => {
    expect((await secondReturn(reading({ top }))).error).toBeNull();
  });

  it.each<[string, Reading, string]>([
    ['nothing read', null, 'reading-place-again-unread'],
    ['no value returned', undefined, 'reading-place-again-unread'],
    ['off the screen', reading({ shows: false }), 'reading-place-again-off-screen'],
    ['the caret in another paragraph', reading({ caretBlockId: 'synthetic-first' }), 'reading-place-again-caret-elsewhere'],
    ['no caret', reading({ caretBlockId: null }), 'reading-place-again-caret-elsewhere'],
    ['three pixels up', reading({ top: 297 }), 'reading-place-no-creep'],
    ['three pixels down', reading({ top: 303 }), 'reading-place-no-creep'],
    ['a coordinate that is no number', reading({ top: Number.NaN }), 'reading-place-again-top-unreadable'],
    ['no coordinate', reading({ top: undefined }), 'reading-place-again-top-unreadable'],
    ['an empty coordinate', reading({ top: null }), 'reading-place-again-top-unreadable'],
    ['the paragraph gone', reading({ blockId: null, shows: false, top: null }), 'reading-place-again-off-screen-top-unreadable'],
    ['the caret elsewhere, and moved', reading({ caretBlockId: null, top: 303 }), 'reading-place-again-caret-elsewhere-moved'],
    ['everything wrong', reading({ shows: false, caretBlockId: null, top: 9_000 }), 'reading-place-again-off-screen-caret-elsewhere-moved'],
  ])('fails %s under its own name', async (_case, again, label) => {
    const result = await secondReturn(again);
    expect(result.label).toBe(label);
    expect((result.error as Error).message).toBe(`J-16/${label}`);
  });

  it('prints no reading, passing or failing, and no value of one reaches the label', async () => {
    await secondReturn(reading());
    const failed = await secondReturn(reading({ blockId: 'private text', caretBlockId: 'private text', first: 'private text', top: 'private text' }));
    expect(failed.label).toBe('reading-place-again-caret-elsewhere-top-unreadable');
    const printed = log.mock.calls.flat().join('\n');
    expect(printed).not.toMatch(/READING_PLACE|private text|synthetic/u);
  });

  it('keeps both round trips, each wait and each read where they were', async () => {
    const { waits, checks } = await secondReturn(reading());
    expect(waits.filter((name) => !/-(?:leave|reopen)-/u.test(name))).toEqual([
      'reading-place-ready', 'reading-place-read', 'reading-place-first-overview', 'reading-place-first-manuscript', 'reading-place-arrived',
      'reading-place-a-second-on', 'reading-place-second-overview', 'reading-place-second-manuscript', 'reading-place-arrived-again',
    ]);
    expect(checks.at(-1)).toBe('reading-place-no-creep');
  });
});
