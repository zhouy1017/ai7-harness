import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPreferenceStore } from '../../src/main/preferences.js';
import { firstPaintAppearance, readAppearance } from '../../src/main/appearance.js';
import { applyAppearance, createAppearance } from '../../src/renderer/appearance.js';
import { appearanceFromArguments, WINDOW_BACKGROUNDS, type AppearanceState } from '../../src/shared/appearance.js';
import type { PreferencesProjection } from '../../src/shared/preferences.js';
import { renderDocxExport, type DocxExportInput } from '../../src/service/docx-export.js';
import { renderMarkdownExport, renderPdfHtmlExport } from '../../src/service/text-export.js';
import { DEFAULT_MANUSCRIPT_EXPORT_OPTIONS } from '../../src/shared/protocol.js';
import { installMiniDom, miniDocument } from '../support/mini-dom.js';

// #935 / VIS-004..009: local preferences and decoration never enter manuscript/export state.
const directories: string[] = [];
afterEach(async () => { for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true }); vi.unstubAllGlobals(); });

async function darkPassNavigation() {
  const navigation = await import(new URL('../../e2e/short-navigation.mjs', import.meta.url).href) as {
    openDestination(page: unknown, selector: string): Promise<void>;
    SIDEBAR: { settings: string; destination(key: string): string };
  };
  return { open: vi.spyOn(navigation, 'openDestination').mockResolvedValue(undefined), sidebar: navigation.SIDEBAR };
}

describe('application appearance', () => {
  it('defaults to system through the shared preferences owner and restores a validated choice after relaunch', async () => {
    const path = await mkdtemp(join(tmpdir(), 'ai7-appearance-')); directories.push(path);
    const preferences = createPreferenceStore(path);
    expect(preferences.read().values['appearance.theme']).toBe('system');
    preferences.save({ key: 'appearance.theme', value: 'dark' });
    expect(createPreferenceStore(path).read().values['appearance.theme']).toBe('dark');
    const stored = JSON.parse(await readFile(join(path, 'preferences.json'), 'utf8'));
    expect(stored.version).toBe(1); expect(stored.values['appearance.theme']).toBe('dark');
    expect(() => preferences.save({ key: 'appearance.theme', value: 'custom' })).toThrow(expect.objectContaining({ code: 'AI7_PREFERENCE_VALUE_INVALID' }));
    expect(createPreferenceStore(path).read().values['appearance.theme']).toBe('dark');
    await writeFile(join(path, 'preferences.json'), '{broken');
    expect(createPreferenceStore(path).read().values['appearance.theme']).toBe('system');
  });

  it('follows main-process system changes across windows without replacing focused editing content', async () => {
    const uninstall = installMiniDom();
    try {
      const root = { dataset: {} as Record<string, string>, style: { colorScheme: '' } };
      const secondRoot = { dataset: {} as Record<string, string>, style: { colorScheme: '' } };
      const editor = miniDocument.createElement('textarea');
      editor.value = '合成编辑状态'; miniDocument.body.append(editor); editor.focus();
      const state = { scrollTop: 275, selectionStart: 2, selectionEnd: 5, journalSequence: 7 };
      Object.assign(editor, state);
      vi.stubGlobal('document', { ...miniDocument, documentElement: root });
      let notify: (state: AppearanceState) => void = () => undefined;
      const save = vi.fn(async ({ value }: { key: string; value: unknown }) => ({ values: { 'appearance.theme': value } }) as unknown as PreferencesProjection);
      const appearance = createAppearance({ savePreference: save,
        onAppearanceChanged: (listener) => { notify = (next) => { listener(next); applyAppearance(secondRoot as unknown as HTMLElement, next); }; return () => undefined; } });
      notify({ preference: 'system', palette: 'default', systemDark: false }); await appearance.ready;
      notify({ preference: 'system', palette: 'default', systemDark: true });
      expect(root.dataset['theme']).toBe('dark'); expect(root.style.colorScheme).toBe('dark');
      expect(secondRoot.dataset['theme']).toBe('dark');
      expect(miniDocument.activeElement).toBe(editor); expect(miniDocument.body.children[0]).toBe(editor);
      expect(editor.value).toBe('合成编辑状态'); expect(editor).toMatchObject(state);
      expect(save).not.toHaveBeenCalled();
      await appearance.choose('light');
      notify({ preference: 'light', palette: 'default', systemDark: true });
      expect(root.dataset['theme']).toBe('light');
      await appearance.choose('system');
      expect(root.dataset['theme']).toBe('dark');
    } finally { uninstall(); }
  });

  it('runs the J-14 dark pass from every runner exactly once, on a named representative screen', () => {
    const e2e = new URL('../../e2e/', import.meta.url);
    const runners = readdirSync(e2e).filter((name) => /^run-j\d\d\.mjs$/u.test(name));
    expect(runners).toHaveLength(15);
    for (const runner of runners) {
      const source = readFileSync(new URL(runner, e2e), 'utf8');
      const calls = source.match(/await runJ14DarkPass\(\{[^\n]*/gu) ?? [];
      expect(calls, runner).toHaveLength(1);
      expect(calls[0], runner).toContain(`journey: 'J-${runner.slice(5, 7)}'`);
    }
  });

  it('starts the J-14 dark pass from its painted screen and names the screen it found when a check passes its bound', async () => {
    // The hosted J-08 failure: product-ready came before the first screen, and 设置 opened then was replaced by 书库.
    const controller = (await import(new URL('../../e2e/controller.mjs', import.meta.url).href)) as {
      runJ14DarkPass(options: object): Promise<void>;
      journeyCheckLabel(error: unknown): string | null;
    };
    const representative = '#screen[data-screen="landing"] > .page-content';
    const { open, sidebar } = await darkPassNavigation();
    const painted = `Promise.resolve(document.querySelector(${JSON.stringify(representative)})).then(Boolean)`;
    const labelOf = async (evaluate: (expression: string) => Promise<unknown>) => {
      const outcome = controller.runJ14DarkPass({ renderer: { evaluate, send: async () => undefined }, journey: 'J-08', at: () => undefined, representative })
        .then(() => null, (error: unknown) => controller.journeyCheckLabel(error));
      await vi.runAllTimersAsync();
      return outcome;
    };
    const screenWord = (word: string | Error) => async (expression: string) => {
      if (expression.includes('#screen\')?.dataset.screen')) { if (word instanceof Error) throw word; return word; }
      return false;
    };
    vi.useFakeTimers();
    try {
      expect(await labelOf(screenWord('none'))).toBe('j14-dark-pass-ready-on-none');
      expect(await labelOf(screenWord(new Error('J-08/renderer-evaluate')))).toBe('j14-dark-pass-ready-on-none');
      expect(open).not.toHaveBeenCalled();
      const landing = screenWord('landing');
      const paintedLanding = async (expression: string) => expression === painted || landing(expression);
      open.mockRejectedValueOnce(new Error('navigation'));
      expect(await labelOf(paintedLanding)).toBe('j14-dark-pass-open-settings');
      expect(await labelOf(paintedLanding)).toBe('j14-dark-pass-settings-on-landing');
      expect(open.mock.calls.map(([, selector]) => selector)).toEqual([sidebar.settings, sidebar.settings]);
    } finally {
      open.mockRestore();
      vi.useRealTimers();
    }
  });

  it('hands the Journey back from the restored theme only once the representative screen has settled', async () => {
    // The hosted J-02 failure: the restore re-rendered the editor and the next read found its pane still scrolling.
    const controller = (await import(new URL('../../e2e/controller.mjs', import.meta.url).href)) as {
      runJ14DarkPass(options: object): Promise<void>;
      journeyCheckLabel(error: unknown): string | null;
    };
    const { open, sidebar } = await darkPassNavigation();
    const run = async (probe: (call: number) => string) => {
      open.mockClear();
      let calls = 0;
      const locations: string[] = [];
      const evaluate = async (expression: string): Promise<unknown> => {
        if (expression.includes('#screen\')?.dataset.screen')) return 'editor';
        if (expression.includes('__j14Seen')) return probe(calls++);
        return true;
      };
      const outcome = controller.runJ14DarkPass({ renderer: { evaluate, send: async () => undefined }, journey: 'J-02', at: (location: string) => locations.push(location), representative: '.editor-window' })
        .then(() => null, (error: unknown) => controller.journeyCheckLabel(error));
      await vi.runAllTimersAsync();
      const label = await outcome;
      expect(open.mock.calls.map(([, selector]) => selector)).toEqual(Array(3).fill([sidebar.settings, sidebar.destination('library')]).flat());
      return { label, locations, calls };
    };
    vi.useFakeTimers();
    try {
      const settled = await run((call) => (call === 0 ? 'new' : 'stable'));
      expect(settled.label).toBeNull();
      expect(settled.locations.at(-1)).toBe('j14-dark-pass-settled');
      // A pane that scrolls for a few reads, then rests, is waited out rather than failed.
      const resting = await run((call) => (call < 5 ? 'scrolling' : call === 5 ? 'new' : 'stable'));
      expect(resting.label).toBeNull();
      expect(resting.calls).toBeGreaterThan(20);
      expect((await run(() => 'scrolling')).label).toBe('j14-dark-pass-restored-settled-on-editor');
      expect((await run(() => 'absent')).label).toBe('j14-dark-pass-restored-settled-on-editor');
    } finally {
      open.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps the theme and the preference file out of every service module, so no record, export or model context can read them', () => {
    const service = new URL('../../src/service/', import.meta.url);
    const files = readdirSync(service, { recursive: true, encoding: 'utf8' }).filter((path) => path.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(readFileSync(new URL(file.replaceAll('\\', '/'), service), 'utf8'), file).not.toMatch(/shared\/preferences|preferences\.json|appearance\.theme|data-theme|dataset\.theme|nativeTheme/u);
    }
  });

  it('keeps DOCX, Markdown and PDF-page export digests identical across light and dark decoration', () => {
    const root = { dataset: {}, style: { colorScheme: '' } } as unknown as HTMLElement;
    const block = { blockId: 'blk_' + 'a'.repeat(24), position: 1, kind: 'paragraph' as const, level: null, text: '合成外观回归内容。' };
    const input: DocxExportInput = { title: '合成图书', blocks: [{ ...block,
      digest: createHash('sha256').update(JSON.stringify({ kind: block.kind, level: block.level, text: block.text })).digest('hex') }], marks: [], options: DEFAULT_MANUSCRIPT_EXPORT_OPTIONS,
      source: { kind: 'fresh', reason: 'no-mapping', scan: null, converter: null } };
    const digest = (bytes: Uint8Array | null) => createHash('sha256').update(bytes!).digest('hex');
    const exports = () => [renderDocxExport(input, { emit: true }), renderMarkdownExport(input, { emit: true }), renderPdfHtmlExport(input, { emit: true })].map((result) => digest(result.bytes));
    applyAppearance(root, { preference: 'light', palette: 'default', systemDark: true }); const light = exports();
    applyAppearance(root, { preference: 'dark', palette: 'default', systemDark: false }); expect(exports()).toEqual(light);
  });

  it('keeps a newer cross-window theme when an older save acknowledgement arrives later', async () => {
    const root = { dataset: {} as Record<string, string>, style: { colorScheme: '' } };
    vi.stubGlobal('document', { documentElement: root });
    let notify!: (state: AppearanceState) => void;
    let complete!: (projection: PreferencesProjection) => void;
    const appearance = createAppearance({
      savePreference: () => new Promise((resolve) => { complete = resolve; }),
      onAppearanceChanged: (listener) => { notify = listener; return () => undefined; } });
    notify({ preference: 'system', palette: 'default', systemDark: false }); await appearance.ready;
    const saving = appearance.choose('dark');
    notify({ preference: 'dark', palette: 'default', systemDark: false });
    notify({ preference: 'light', palette: 'default', systemDark: true });
    complete({ values: { 'appearance.theme': 'dark' } } as unknown as PreferencesProjection); await saving;
    expect(appearance.preference).toBe('light');
    expect(root.dataset['theme']).toBe('light');
  });

  it('defines every color in a root token and leaves forced-colors independent of theme tokens', () => {
    const css = readFileSync(new URL('../../src/renderer/styles.css', import.meta.url), 'utf8');
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//gu, '');
    const roots = [...withoutComments.matchAll(/:root(?:\[data-theme="dark"\])?\s*\{([^}]+)\}/gu)].slice(0, 2).map((match) => match[1]!);
    const names = roots.map((root) => [...root.matchAll(/(--[\w-]+):/gu)].map((match) => match[1]!).filter((name) => name !== '--font-serif').sort());
    expect(names[0]).toEqual(names[1]);
    const luminance = (hex: string) => {
      const channels = hex.slice(1).match(/../gu)!.map((part) => {
        const value = Number.parseInt(part, 16) / 255;
        return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
      });
      return channels[0]! * .2126 + channels[1]! * .7152 + channels[2]! * .0722;
    };
    for (const root of roots) {
      const tokens = Object.fromEntries([...root.matchAll(/(--[\w-]+):\s*(#[\da-f]{6})/gu)].map((match) => [match[1]!, match[2]!]));
      const pairs = ['surface', 'surface-subdued', 'manuscript', 'shell'].flatMap((surface) => [['text', surface], ['text-subdued', surface]]);
      pairs.push(['action-primary-text', 'action-primary'], ['selection-text', 'selection']);
      for (const status of ['neutral', 'good', 'attention', 'blocked', 'progress']) pairs.push([`status-${status}`, `status-${status}-surface`]);
      for (const [foreground, background] of pairs) {
        const l1 = luminance(tokens[`--${foreground}`]!), l2 = luminance(tokens[`--${background}`]!);
        expect((Math.max(l1, l2) + .05) / (Math.min(l1, l2) + .05), `${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
      }
      // Non-text contrast (3:1) for the boundaries that identify a control or a chosen/current item.
      for (const boundary of ['boundary-strong', 'selection-boundary']) {
        for (const surface of ['surface', 'surface-subdued', 'manuscript', 'shell']) {
          const l1 = luminance(tokens[`--${boundary}`]!), l2 = luminance(tokens[`--${surface}`]!);
          expect((Math.max(l1, l2) + .05) / (Math.min(l1, l2) + .05), `${boundary} on ${surface}`).toBeGreaterThanOrEqual(3);
        }
      }
    }
    const components = withoutComments.replace(/:root(?:\[data-(?:theme="dark"|palette="jade")\])?\s*\{[^}]+\}/gu, '');
    expect(components).not.toMatch(/#[a-f\d]{3,8}\b|rgba?\(|:\s*(?:white|black)\b/iu);
    // A checked, current, selected or pressed item marked by a line keeps a visible one, never only the faint boundary or shadow.
    for (const [, selector, body] of components.matchAll(/([^{}]*(?::checked|aria-current|aria-selected|aria-pressed)[^{}]*)\{([^}]*)\}/gu)) {
      const lines = body!.split(';').filter((item) => /^\s*(?:border|box-shadow)/u.test(item));
      if (!lines.some((line) => line.includes('var(--'))) continue; // none, or forced system colours
      expect(lines.join(';'), selector!.trim()).not.toMatch(/box-shadow:[^;]*var\(--shadow\)/u);
      expect(lines.some((line) => /var\(--(?!boundary\)|shadow\))[\w-]+\)/u.test(line)), selector!.trim()).toBe(true);
    }
    let blocks = 0;
    for (let start = css.indexOf('@media (forced-colors: active)'); start >= 0; start = css.indexOf('@media (forced-colors: active)', start + 1)) {
      let depth = 1; let end = css.indexOf('{', start) + 1;
      for (; depth > 0; end += 1) { if (css[end] === '{') depth += 1; if (css[end] === '}') depth -= 1; }
      expect(css.slice(start, end)).not.toMatch(/var\(--|data-theme|data-palette/gu);
      blocks += 1;
    }
    expect(blocks).toBeGreaterThan(0);
    expect(css.slice(css.indexOf('@media (forced-colors: active)'))).toContain('background: Canvas');
  });
});

// #1769: 素玉 is a second, independent choice; it is a light palette and never changes the dark appearance.
describe('素玉 palette', () => {
  const css = readFileSync(new URL('../../src/renderer/styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
  /** Every colour a selector's own top-level blocks declare, by token name. */
  const tokensOf = (selector: string): Record<string, string> => Object.fromEntries([...css.matchAll(/([^{}]+)\{([^}]*)\}/gu)]
    .filter((block) => block[1]!.split(';').at(-1)!.trim() === selector)
    .flatMap((block) => [...block[2]!.matchAll(/(--[\w-]+):\s*(#[\da-f]{6}|rgba\([^)]*\))\s*;/giu)].map((token) => [token[1]!.slice(2), token[2]!.toLowerCase()])));
  const rgb = (hex: string): number[] => hex.slice(1).match(/../gu)!.map((part) => Number.parseInt(part, 16));
  const luminance = (channels: number[]): number => channels.map((channel) => {
    const value = channel / 255;
    return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
  }).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index]!, 0);
  const contrast = (first: number[], second: number[]): number => {
    const [high, low] = [luminance(first), luminance(second)].sort((a, b) => b - a) as [number, number];
    return (high + .05) / (low + .05);
  };
  const jade = tokensOf(':root[data-palette="jade"]');

  it('defaults to 默认, keeps a chosen 素玉 across a relaunch beside the theme, and refuses any other value', async () => {
    const path = await mkdtemp(join(tmpdir(), 'ai7-palette-')); directories.push(path);
    const preferences = createPreferenceStore(path);
    expect(preferences.read().values['appearance.palette']).toBe('default');
    preferences.save({ key: 'appearance.palette', value: 'jade' });
    preferences.save({ key: 'appearance.theme', value: 'light' });
    expect(createPreferenceStore(path).read().values).toMatchObject({ 'appearance.palette': 'jade', 'appearance.theme': 'light' });
    expect(() => preferences.save({ key: 'appearance.palette', value: 'racing-green' })).toThrow(expect.objectContaining({ code: 'AI7_PREFERENCE_VALUE_INVALID' }));
    expect(createPreferenceStore(path).read().values['appearance.palette']).toBe('jade');
  });

  it('shows 素玉 only while the theme resolves to light, and leaves a dark window exactly as dark was', () => {
    const shown = (state: AppearanceState) => {
      const root = { dataset: {} as Record<string, string>, style: { colorScheme: '' } };
      applyAppearance(root as unknown as HTMLElement, state);
      return `${root.dataset['theme']}/${root.dataset['palette']}/${root.style.colorScheme}`;
    };
    expect(shown({ preference: 'light', palette: 'jade', systemDark: true })).toBe('light/jade/light');
    expect(shown({ preference: 'system', palette: 'jade', systemDark: false })).toBe('light/jade/light');
    expect(shown({ preference: 'dark', palette: 'jade', systemDark: false })).toBe('dark/default/dark');
    expect(shown({ preference: 'system', palette: 'jade', systemDark: true })).toBe('dark/default/dark');
    expect(shown({ preference: 'light', palette: 'default', systemDark: false })).toBe('light/default/light');
    // The stylesheet has no rule that could bring 素玉 to a dark root: its one block is the root's own palette mark.
    expect(css.match(/[^{}]*data-palette[^{}]*\{/gu)?.map((selector) => selector.trim())).toEqual([':root[data-palette="jade"] {']);
  });

  it('saves the palette on its own key and applies it to this window and to every other one', async () => {
    const root = { dataset: {} as Record<string, string>, style: { colorScheme: '' } };
    const other = { dataset: {} as Record<string, string>, style: { colorScheme: '' } };
    vi.stubGlobal('document', { documentElement: root });
    let notify!: (state: AppearanceState) => void;
    const save = vi.fn(async ({ key, value }: { key: string; value: unknown }) => ({ values: { [key]: value } }) as unknown as PreferencesProjection);
    const appearance = createAppearance({ savePreference: save,
      onAppearanceChanged: (listener) => { notify = (next) => { listener(next); applyAppearance(other as unknown as HTMLElement, next); }; return () => undefined; } });
    notify({ preference: 'light', palette: 'default', systemDark: false }); await appearance.ready;
    await appearance.choosePalette('jade');
    expect(save).toHaveBeenCalledWith({ key: 'appearance.palette', value: 'jade' });
    expect([appearance.palette, appearance.preference, root.dataset['palette']]).toEqual(['jade', 'light', 'jade']);
    notify({ preference: 'light', palette: 'jade', systemDark: false });
    expect(other.dataset['palette']).toBe('jade');
    await appearance.choose('dark');
    expect([appearance.palette, root.dataset['theme'], root.dataset['palette']]).toEqual(['jade', 'dark', 'default']);
    await appearance.choosePalette('default'); await appearance.choose('light');
    expect([root.dataset['theme'], root.dataset['palette']]).toEqual(['light', 'default']);
  });

  it('opens a window already in the shown appearance: its own background and the argument its preload reads', () => {
    const native = { themeSource: 'system' as 'system' | 'light' | 'dark', shouldUseDarkColors: true };
    const held = (theme: string, palette: string) => ({ read: () => ({ values: { 'appearance.theme': theme, 'appearance.palette': palette } }) }) as unknown as Parameters<typeof readAppearance>[0];
    const opening = (theme: string, palette: string) => firstPaintAppearance(readAppearance(held(theme, palette), native));
    expect(opening('light', 'jade')).toEqual({ backgroundColor: jade['shell'], argument: '--ai7-appearance=light:jade' });
    expect(native.themeSource).toBe('light');
    expect(WINDOW_BACKGROUNDS.jade).toBe(jade['shell']);
    // A dark window, and every default window, opens as it always has.
    expect(opening('system', 'jade')).toEqual({ backgroundColor: WINDOW_BACKGROUNDS.default, argument: '--ai7-appearance=dark:default' });
    expect(opening('light', 'default')).toEqual({ backgroundColor: '#f3efe5', argument: '--ai7-appearance=light:default' });
    expect(appearanceFromArguments(['electron', '--type=renderer', '--ai7-appearance=light:jade'])).toEqual({ theme: 'light', palette: 'jade' });
    for (const argv of [[], ['--ai7-appearance=system:jade'], ['--ai7-appearance=light:green'], ['--ai7-appearance=']]) expect(appearanceFromArguments(argv)).toBeNull();
  });

  it('gives 素玉 a value for every colour the default palette names, and no other', () => {
    expect(Object.keys(jade).sort()).toEqual(Object.keys(tokensOf(':root')).sort());
    expect(Object.keys(jade)).toHaveLength(64);
    expect(Object.keys(tokensOf(':root[data-theme="dark"]')).sort()).toEqual(Object.keys(jade).sort());
  });

  it('keeps text at 4.5:1 and meaningful lines at 3:1 on jade, computed from the stylesheet', () => {
    const grounds = ['shell', 'surface', 'surface-subdued', 'manuscript'], tones = ['neutral', 'good', 'attention', 'blocked', 'progress'];
    const marks = ['suggestion', 'annotation', 'note'], categories = ['factual', 'consistency', 'literary', 'language', 'style', 'risk', 'editor', 'other'];
    const text: Array<[string, string]> = [...grounds.flatMap((ground) => [['text', ground], ['text-subdued', ground], ['action-text', ground]] as Array<[string, string]>),
      ['action-text', 'action-secondary'], ['action-primary-text', 'action-primary'], ['action-primary-text', 'action-primary-hover'], ['selection-text', 'selection'], ['shell', 'text'],
      ...tones.map((tone): [string, string] => [`status-${tone}`, `status-${tone}-surface`]), ...tones.slice(1).map((tone): [string, string] => [`status-${tone}`, 'surface']),
      ...marks.map((mark): [string, string] => ['text', `mark-${mark}-fill`]), ...[1, 2, 3].map((n): [string, string] => ['text', `mark-highlight-${n}`]),
      ...categories.map((category): [string, string] => [`mark-category-${category}-text`, `mark-category-${category}-fill`])];
    const lines: Array<[string, string]> = [...grounds.flatMap((ground) => [['boundary-strong', ground], ['focus', ground]] as Array<[string, string]>),
      ['selection-boundary', 'selection'], ['selection-boundary', 'shell'], ['action-primary', 'surface'], ['action-primary', 'shell'],
      ...marks.map((mark): [string, string] => [`mark-${mark}`, 'manuscript']), ...categories.map((category): [string, string] => [`mark-category-${category}-accent`, 'surface-subdued'])];
    for (const [foreground, background] of text) expect(contrast(rgb(jade[foreground]!), rgb(jade[background]!)), `${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
    for (const [foreground, background] of lines) expect(contrast(rgb(jade[foreground]!), rgb(jade[background]!)), `${foreground} on ${background}`).toBeGreaterThanOrEqual(3);
    // A 批注栏 card's own ground is 28% of its category fill over the surface, as the stylesheet mixes it.
    expect(css).toContain('color-mix(in srgb, var(--category-fill) 28%, var(--surface))');
    for (const category of categories) {
      const fill = rgb(jade[`mark-category-${category}-fill`]!), surface = rgb(jade['surface']!);
      const card = fill.map((channel, index) => Math.round(channel * .28 + surface[index]! * .72));
      expect(contrast(rgb(jade['text']!), card), `text on the ${category} card`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps 完成, the primary action and the chosen item apart, and no mark, highlight or category in the racing green', () => {
    // 完成 is a pale moss pill with dark moss words; the primary action is the one solid dark block; a chosen item is a pale
    // green ground inside a dark green line. The three grounds differ, and 完成's moss is not the racing green.
    expect(new Set([jade['status-good-surface'], jade['action-primary'], jade['selection']]).size).toBe(3);
    expect([jade['action-primary'], jade['selection-boundary'], jade['focus']]).not.toContain(jade['status-good']);
    expect(contrast(rgb(jade['status-good-surface']!), rgb(jade['action-primary']!))).toBeGreaterThanOrEqual(3);
    const told = ['mark-suggestion', 'mark-annotation', 'mark-note', 'mark-highlight-1', 'mark-highlight-2', 'mark-highlight-3',
      ...['factual', 'consistency', 'literary', 'language', 'style', 'risk', 'editor', 'other'].map((category) => `mark-category-${category}-accent`)];
    expect(new Set(told.map((name) => jade[name])).size).toBe(told.length);
    for (const name of told) expect([jade['action-primary'], jade['focus'], jade['selection'], jade['manuscript']], name).not.toContain(jade[name]);
    // The selection ground is a step deeper than the green highlight, so a selected passage is not read as highlighted.
    expect(luminance(rgb(jade['selection']!))).toBeLessThan(luminance(rgb(jade['mark-highlight-3']!)));
  });
});
