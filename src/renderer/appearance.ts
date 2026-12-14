import { decorateRoot, isPalettePreference, isThemePreference, shownAppearance, type AppearanceRendererApi, type AppearanceState, type PalettePreference, type ThemePreference } from '../shared/appearance.js';
import type { PreferenceValue, PreferenceValues, PreferencesRendererApi } from '../shared/preferences.js';

const REDUCED_MOTION = 'ai7.reducedMotion';

/** A local display preference, independent of book data and the developer switch. */
export function reducedMotion(): boolean {
  return window.localStorage.getItem(REDUCED_MOTION) === 'true';
}

export function initializeReducedMotion(): void {
  document.documentElement.dataset['reducedMotion'] = String(reducedMotion());
}

export function chooseReducedMotion(reduce: boolean): void {
  window.localStorage.setItem(REDUCED_MOTION, String(reduce));
  initializeReducedMotion();
}

/** Only root decoration changes: no screen replacement, focus, selection, scroll or editor transaction. */
export function applyAppearance(root: Pick<HTMLElement, 'dataset' | 'style'>, state: AppearanceState): void {
  decorateRoot(root, shownAppearance(state));
}

export function createAppearance(api: Pick<PreferencesRendererApi, 'savePreference'> & AppearanceRendererApi) {
  let state: AppearanceState = { preference: 'system', palette: 'default', systemDark: false };
  let revision = 0;
  const listeners = new Set<() => void>();
  const update = (next: AppearanceState): void => {
    revision += 1;
    state = next;
    applyAppearance(document.documentElement, state);
    for (const listener of listeners) listener();
  };
  const ready = new Promise<void>((resolve) => {
    api.onAppearanceChanged((next) => { update(next); resolve(); });
  });
  // A newer cross-window event wins over this save's later acknowledgement.
  const save = async <Key extends 'appearance.theme' | 'appearance.palette'>(key: Key, value: PreferenceValue<Key>, held: (values: PreferenceValues) => AppearanceState | null): Promise<void> => {
    const requestedAt = revision;
    const saved = held((await api.savePreference({ key, value })).values);
    if (revision === requestedAt && saved) update(saved);
  };
  return {
    ready,
    get preference() { return state.preference; },
    get palette() { return state.palette; },
    subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); },
    choose: (value: ThemePreference): Promise<void> =>
      save('appearance.theme', value, (values) => isThemePreference(values['appearance.theme']) ? { ...state, preference: values['appearance.theme'] } : null),
    choosePalette: (value: PalettePreference): Promise<void> =>
      save('appearance.palette', value, (values) => isPalettePreference(values['appearance.palette']) ? { ...state, palette: values['appearance.palette'] } : null),
  };
}
