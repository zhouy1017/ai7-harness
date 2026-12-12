// Application Theme Preference (Issue #935, wave 11 slice 11b; V2-UX-VIS-004..010): the choice is the `appearance.theme`
// key of the local preferences (seam map §2); what follows is the appearance-only event the main process sends every owned
// window when the choice or the operating system's light/dark state changes. Decoration only: it is no service operation,
// carries no protocol number, and no record, export or model context reads it (VIS-009).
// Application Palette Preference (Issue #1769): `appearance.palette` is a second, independent choice — 默认 or 素玉 — sent
// in the same event. 素玉 is a light palette: while the theme resolves to dark the existing dark appearance is shown.

export type ThemePreference = 'system' | 'light' | 'dark';

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

export type PalettePreference = 'default' | 'jade';

export function isPalettePreference(value: unknown): value is PalettePreference {
  return value === 'default' || value === 'jade';
}

/** The chosen preferences and the main process's nativeTheme reading (the OS state while the choice is 跟随系统). */
export interface AppearanceState {
  readonly preference: ThemePreference;
  readonly palette: PalettePreference;
  readonly systemDark: boolean;
}

/** What a window shows: the resolved theme, and 素玉 only while that theme is light. */
export interface ShownAppearance {
  readonly theme: 'light' | 'dark';
  readonly palette: PalettePreference;
}

export function shownAppearance(state: AppearanceState): ShownAppearance {
  const theme = state.preference === 'system' ? (state.systemDark ? 'dark' : 'light') : state.preference;
  return { theme, palette: theme === 'light' ? state.palette : 'default' };
}

/**
 * A new window's own background before its page has painted: 素玉's `--shell` while 素玉 shows, otherwise the colour every
 * window has opened with. The unit suite holds the 素玉 value to the stylesheet's.
 */
export const WINDOW_BACKGROUNDS: Readonly<Record<PalettePreference, string>> = Object.freeze({ default: '#f3efe5', jade: '#e5ebe4' });

/**
 * The shown appearance a new window is created with, as one process argument its preload reads before the page is parsed,
 * so the first paint already has the chosen colours; the appearance event keeps it current afterwards.
 */
const APPEARANCE_ARGUMENT = '--ai7-appearance=';

export function appearanceArgument(shown: ShownAppearance): string {
  return `${APPEARANCE_ARGUMENT}${shown.theme}:${shown.palette}`;
}

export function appearanceFromArguments(argv: ReadonlyArray<string>): ShownAppearance | null {
  const [theme, palette] = argv.find((argument) => argument.startsWith(APPEARANCE_ARGUMENT))?.slice(APPEARANCE_ARGUMENT.length).split(':') ?? [];
  return (theme === 'light' || theme === 'dark') && isPalettePreference(palette) ? { theme, palette } : null;
}

/** Only root decoration changes: no screen replacement, focus, selection, scroll or editor transaction. */
export function decorateRoot(root: Pick<HTMLElement, 'dataset' | 'style'>, shown: ShownAppearance): void {
  root.dataset['theme'] = shown.theme;
  root.dataset['palette'] = shown.palette;
  root.style.colorScheme = shown.theme;
}

/** Main → renderer push on every change, and the renderer's one initial read of the same state. */
export const APPEARANCE_IPC_CHANNEL = 'ai7:appearance:changed';

/** The preload member beside the two preference members; main-owned, no service op. */
export interface AppearanceRendererApi {
  /** Delivers the initial main-process snapshot, then changes in every owned window; returns the unsubscribe. */
  onAppearanceChanged(listener: (state: AppearanceState) => void): () => void;
}
