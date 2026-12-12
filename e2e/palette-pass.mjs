import { SIDEBAR, sidebarNavigate } from './controller.mjs';

// 素玉 (Issue #1769): the palette chosen in 设置 › 本机 › 外观 beside the theme. The pass reads what the page really paints —
// computed styles, never a style sheet's text — and changes nothing but the two local appearance preferences, which it
// leaves at 默认 and 跟随系统. Every check is named by its caller's own `waitFor` / `assertRenderer`.

const TONES = ['neutral', 'good', 'attention', 'blocked', 'progress'];
const CATEGORIES = ['factual', 'consistency', 'literary', 'language', 'style', 'risk', 'editor', 'other'];
/** Every colour the palettes name: the 64 variables of the stylesheet's root blocks. */
const TOKEN_NAMES = Object.freeze([
  'shell', 'surface', 'surface-subdued', 'manuscript', 'text', 'text-subdued', 'boundary', 'boundary-strong', 'focus',
  'selection', 'selection-text', 'selection-boundary', ...TONES.flatMap((tone) => [`status-${tone}`, `status-${tone}-surface`]),
  'action-primary', 'action-primary-hover', 'action-primary-text', 'action-secondary', 'action-text', 'action-danger', 'shadow', 'backdrop',
  ...['suggestion', 'annotation', 'note'].flatMap((mark) => [`mark-${mark}`, `mark-${mark}-fill`]),
  'mark-highlight-1', 'mark-highlight-2', 'mark-highlight-3', 'mark-highlight-line',
  ...CATEGORIES.flatMap((category) => ['accent', 'fill', 'text'].map((part) => `mark-category-${category}-${part}`)),
]);
const TOKEN_VALUES = `${JSON.stringify(TOKEN_NAMES)}.map((name) => getComputedStyle(document.documentElement).getPropertyValue('--' + name).trim().toLowerCase())`;
/** The palette a window is showing, as one comparable string. */
export const SHOWN_PALETTE = `JSON.stringify(${TOKEN_VALUES})`;

/** 素玉's grounds, words and racing green as a computed style prints them (the accepted colour table of Issue #1769). */
const JADE = Object.freeze({ shell: 'rgb(229, 235, 228)', surface: 'rgb(243, 246, 241)', manuscript: 'rgb(245, 248, 243)', text: 'rgb(27, 36, 32)', green: 'rgb(18, 67, 47)' });
const DARK_SHELL = 'rgb(30, 30, 34)';

const save = (key, value) => `window.ai7.savePreference({ key: ${JSON.stringify(key)}, value: ${JSON.stringify(value)} }).then((saved) => saved.values[${JSON.stringify(key)}] === ${JSON.stringify(value)})`;
const shows = (theme, palette) => `document.documentElement.dataset.theme === ${JSON.stringify(theme)} && document.documentElement.dataset.palette === ${JSON.stringify(palette)} && document.documentElement.style.colorScheme === ${JSON.stringify(theme)}`;
const shellIs = (colour) => `getComputedStyle(document.body).backgroundColor === ${JSON.stringify(colour)}`;
const EDITOR_WITH_MARKS = `document.querySelector('#screen[data-screen="editor"] .editor-window') && document.querySelector('[data-testid="manuscript-editor"] .editorial-mark')`;
const PALETTE_RADIO = (value) => `document.querySelector('#screen[data-screen="appearance"] input[data-appearance-palette="${value}"]')`;

/**
 * No element of the page still paints a colour only the palette shown before had: every ground, word, line and focus ring is
 * read, and `before` is the earlier palette's values. A colour in transition starts from the old one, so callers wait on this.
 */
const noColourOf = (before) => `(() => {
  const rgb = (value) => /^#[0-9a-f]{6}$/.test(value) ? 'rgb(' + [1, 3, 5].map((at) => parseInt(value.slice(at, at + 2), 16)).join(', ') + ')' : null;
  const kept = new Set(${TOKEN_VALUES}.map(rgb));
  const old = new Set(${JSON.stringify(before)}.map(rgb).filter((value) => value !== null && !kept.has(value)));
  if (old.size === 0) return false;
  for (const node of document.querySelectorAll('body, body *')) {
    const style = getComputedStyle(node);
    const painted = [style.backgroundColor, style.color];
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) if (style['border' + side + 'Style'] !== 'none' && parseFloat(style['border' + side + 'Width']) > 0) painted.push(style['border' + side + 'Color']);
    if (style.outlineStyle !== 'none') painted.push(style.outlineColor);
    if (painted.some((value) => old.has(value))) return false;
  }
  return true;
})()`;

/** The paper is 素玉's, each kind of mark keeps a line a reader can see on it (3:1), and a highlight is not the paper. */
const MARKS_ON_JADE_PAPER = `(() => {
  const luminance = (value) => (value.match(/[\\d.]+/g) ?? []).slice(0, 3).map(Number).map((n) => { const s = n / 255; return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4; }).reduce((sum, n, at) => sum + n * [.2126, .7152, .0722][at], 0);
  const ratio = (first, second) => { const [high, low] = [luminance(first), luminance(second)].sort((a, b) => b - a); return (high + .05) / (low + .05); };
  const paper = getComputedStyle(document.querySelector('.editor-window')).backgroundColor;
  const mark = (kind) => document.querySelector('.ProseMirror .editorial-mark[data-mark-kind="' + kind + '"]');
  const lines = ['change-suggestion', 'annotation', 'editor-note'].map((kind) => mark(kind) && getComputedStyle(mark(kind)).borderBottomColor);
  const highlight = mark('personal-highlight') && getComputedStyle(mark('personal-highlight')).backgroundColor;
  return paper === ${JSON.stringify(JADE.manuscript)} && lines.every((line) => line && ratio(line, paper) >= 3) &&
    Boolean(highlight) && highlight !== paper && highlight !== 'rgba(0, 0, 0, 0)' && getComputedStyle(document.querySelector('.ProseMirror')).color === ${JSON.stringify(JADE.text)};
})()`;

async function key(renderer, event) {
  await renderer.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...event });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
}

/**
 * From a manuscript that carries marks: 浅色, then 素玉 chosen with the keyboard on 外观, the manuscript, a sheet, the dark
 * appearance and forced colours read under it. Ends on the manuscript in 浅色 and 素玉, and answers the default palette it
 * found, for `restoreDefaultPalette`.
 */
export async function chooseJadeOnMarkedManuscript({ renderer, waitFor, assertRenderer }) {
  await waitFor(renderer, EDITOR_WITH_MARKS, 'palette-manuscript-ready');
  await assertRenderer(renderer, save('appearance.theme', 'light'), 'palette-light-saved');
  await waitFor(renderer, `${shows('light', 'default')} && window.ai7.getPreferences().then((held) => held.values['appearance.palette'] === 'default')`, 'palette-default-first');
  const defaults = await renderer.evaluate(SHOWN_PALETTE);

  // 设置 › 外观: 明暗 keeps its three choices, 配色 offers two with 默认 chosen, and one line says what a dark appearance shows.
  await waitFor(renderer, sidebarNavigate(SIDEBAR.settings), 'palette-open-settings');
  await waitFor(renderer, `(() => { const button = document.querySelector('#screen .settings-navigation [data-settings-nav="appearance"]'); if (!(button instanceof HTMLButtonElement) || button.disabled) return false; button.click(); return true; })()`, 'palette-open-appearance');
  await waitFor(renderer, `(() => {
    const page = document.querySelector('#screen[data-screen="appearance"]');
    const themes = Array.from(page?.querySelectorAll('input[data-appearance-theme]') ?? []), palettes = Array.from(page?.querySelectorAll('input[data-appearance-palette]') ?? []);
    return themes.length === 3 && themes.filter((input) => input.checked).map((input) => input.value).join() === 'light' &&
      palettes.map((input) => input.value + ':' + input.checked + ':' + input.closest('label').textContent).join() === 'default:true:默认,jade:false:素玉' &&
      palettes[0].closest('fieldset').querySelector('legend').textContent === '配色' && palettes[0].closest('fieldset').querySelector('.field-note').textContent.includes('深色');
  })()`, 'palette-page');
  // The keyboard alone chooses it: focus on the chosen radio, one arrow key, and the choice is saved and shown at once.
  await assertRenderer(renderer, `(() => { ${PALETTE_RADIO('default')}.focus(); return document.activeElement === ${PALETTE_RADIO('default')}; })()`, 'palette-radio-focused');
  await key(renderer, { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, nativeVirtualKeyCode: 40 });
  await waitFor(renderer, `${shows('light', 'jade')} && ${shellIs(JADE.shell)} && window.ai7.getPreferences().then((held) => held.values['appearance.palette'] === 'jade' && held.values['appearance.theme'] === 'light')`, 'palette-jade-by-keyboard');
  await assertRenderer(renderer, `(() => {
    const chosen = ${PALETTE_RADIO('jade')}, ring = getComputedStyle(chosen), row = getComputedStyle(chosen.closest('label'));
    return chosen.checked && document.activeElement === chosen && chosen.matches(':focus-visible') && ring.outlineStyle === 'solid' && ring.outlineColor === ${JSON.stringify(JADE.green)} &&
      row.outlineStyle === 'solid' && row.outlineColor === ${JSON.stringify(JADE.green)} && getComputedStyle(document.querySelector('#screen[data-screen="appearance"] h2')).color === ${JSON.stringify(JADE.text)};
  })()`, 'palette-choice-and-focus-visible');
  await waitFor(renderer, noColourOf(JSON.parse(defaults)), 'palette-appearance-page-all-jade', 15_000);

  // The manuscript and its marks, then a sheet above it.
  await waitFor(renderer, sidebarNavigate(SIDEBAR.section('manuscript')), 'palette-return-manuscript');
  await waitFor(renderer, EDITOR_WITH_MARKS, 'palette-manuscript-back');
  await waitFor(renderer, MARKS_ON_JADE_PAPER, 'palette-paper-and-marks');
  await waitFor(renderer, noColourOf(JSON.parse(defaults)), 'palette-manuscript-all-jade', 15_000);
  await key(renderer, { key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, nativeVirtualKeyCode: 75, modifiers: process.platform === 'darwin' ? 4 : 2 });
  await waitFor(renderer, `(() => { const sheet = document.querySelector('dialog.command-palette'); if (sheet?.open !== true) return false; const style = getComputedStyle(sheet); return style.backgroundColor === ${JSON.stringify(JADE.surface)} && style.color === ${JSON.stringify(JADE.text)} && style.backgroundColor !== getComputedStyle(document.body).backgroundColor && style.borderTopStyle === 'solid'; })()`, 'palette-sheet-on-jade');
  await waitFor(renderer, noColourOf(JSON.parse(defaults)), 'palette-sheet-all-jade', 15_000);
  await key(renderer, { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await waitFor(renderer, `document.querySelector('dialog.command-palette')?.open === false`, 'palette-sheet-closed');

  // 深色 with 素玉 still chosen is the dark appearance it always was: the same colours as 深色 with 默认.
  await assertRenderer(renderer, save('appearance.theme', 'dark'), 'palette-dark-saved');
  await waitFor(renderer, `${shows('dark', 'default')} && ${shellIs(DARK_SHELL)}`, 'palette-dark-shown');
  const darkWithJade = await renderer.evaluate(SHOWN_PALETTE);
  await assertRenderer(renderer, save('appearance.palette', 'default'), 'palette-dark-default-saved');
  await waitFor(renderer, `${shows('dark', 'default')} && window.ai7.getPreferences().then((held) => held.values['appearance.palette'] === 'default')`, 'palette-dark-default-shown');
  await assertRenderer(renderer, `${SHOWN_PALETTE} === ${JSON.stringify(darkWithJade)} && ${SHOWN_PALETTE} !== ${JSON.stringify(defaults)}`, 'palette-dark-unchanged-by-jade');
  await assertRenderer(renderer, save('appearance.palette', 'jade'), 'palette-jade-saved-in-dark');
  await assertRenderer(renderer, save('appearance.theme', 'light'), 'palette-light-again');
  await waitFor(renderer, `${shows('light', 'jade')} && ${shellIs(JADE.shell)}`, 'palette-jade-again');

  // The system's forced colours still win over 素玉, and 素玉 returns when they end.
  await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
  try {
    await waitFor(renderer, `(() => {
      const page = getComputedStyle(document.body), paper = getComputedStyle(document.querySelector('.editor-window'));
      return matchMedia('(forced-colors: active)').matches && document.documentElement.dataset.palette === 'jade' && paper.backgroundColor === page.backgroundColor && paper.color === page.color &&
        page.color !== page.backgroundColor && ![${JSON.stringify(JADE.shell)}, ${JSON.stringify(JADE.manuscript)}, ${JSON.stringify(JADE.surface)}].includes(page.backgroundColor);
    })()`, 'palette-forced-colors-win');
  } finally {
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'none' }] });
  }
  await waitFor(renderer, `${shellIs(JADE.shell)} && ${MARKS_ON_JADE_PAPER}`, 'palette-jade-after-forced-colors');
  return defaults;
}

/** A relaunched window is in 素玉 from the first screen it shows, with both choices kept. */
export async function jadeKeptAcrossRestart({ renderer, assertRenderer }) {
  await assertRenderer(renderer, `${shows('light', 'jade')} && ${shellIs(JADE.shell)} && window.ai7.getPreferences().then((held) => held.values['appearance.palette'] === 'jade' && held.values['appearance.theme'] === 'light')`, 'palette-kept-across-restart');
}

/** 默认 again gives exactly the colours the Journey began with; then 跟随系统, as every Journey leaves it. */
export async function restoreDefaultPalette({ renderer, waitFor, assertRenderer, defaults }) {
  await assertRenderer(renderer, save('appearance.palette', 'default'), 'palette-default-saved');
  await waitFor(renderer, `${shows('light', 'default')} && ${SHOWN_PALETTE} === ${JSON.stringify(defaults)}`, 'palette-default-exactly-as-before');
  await assertRenderer(renderer, save('appearance.theme', 'system'), 'palette-system-saved');
  await waitFor(renderer, `document.documentElement.dataset.theme === (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') && document.documentElement.dataset.palette === 'default'`, 'palette-system-restored');
}

/** A choice made in one window is shown by every other open window at once, and so is its return to 默认. */
export async function paletteReachesEveryWindow({ chooser, other, waitFor, assertRenderer }) {
  await assertRenderer(chooser, save('appearance.theme', 'light'), 'palette-windows-light-saved');
  await assertRenderer(chooser, save('appearance.palette', 'jade'), 'palette-windows-jade-saved');
  for (const [window, label] of [[chooser, 'palette-windows-jade-in-chooser'], [other, 'palette-windows-jade-in-other']]) await waitFor(window, `${shows('light', 'jade')} && ${shellIs(JADE.shell)}`, label, 30_000);
  await assertRenderer(chooser, save('appearance.palette', 'default'), 'palette-windows-default-saved');
  await assertRenderer(chooser, save('appearance.theme', 'system'), 'palette-windows-system-saved');
  for (const [window, label] of [[chooser, 'palette-windows-default-in-chooser'], [other, 'palette-windows-default-in-other']]) await waitFor(window, `document.documentElement.dataset.palette === 'default' && !(${shellIs(JADE.shell)})`, label, 30_000);
}
