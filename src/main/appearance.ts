import { appearanceArgument, shownAppearance, WINDOW_BACKGROUNDS, type AppearanceState } from '../shared/appearance.js';
import type { PreferenceStore } from './preferences.js';

/** The two members of Electron's `nativeTheme` the appearance owner uses. */
export interface NativeThemeReading {
  themeSource: 'system' | 'light' | 'dark';
  readonly shouldUseDarkColors: boolean;
}

/**
 * Application Theme and Palette Preference (Issue #935, VIS-004/005; Issue #1769): the chosen theme and palette with
 * nativeTheme's reading. Native frames, menus and dialogs follow the theme; under 'system' the reading is the operating
 * system's state. The palette has no native counterpart.
 */
export function readAppearance(preferences: Pick<PreferenceStore, 'read'>, native: NativeThemeReading): AppearanceState {
  const values = preferences.read().values;
  const preference = values['appearance.theme'];
  if (native.themeSource !== preference) native.themeSource = preference;
  return { preference, palette: values['appearance.palette'], systemDark: native.shouldUseDarkColors };
}

/** What a new window is created with, so that its first paint already shows the chosen appearance (Issue #1769). */
export function firstPaintAppearance(state: AppearanceState): { backgroundColor: string; argument: string } {
  const shown = shownAppearance(state);
  return { backgroundColor: WINDOW_BACKGROUNDS[shown.palette], argument: appearanceArgument(shown) };
}
