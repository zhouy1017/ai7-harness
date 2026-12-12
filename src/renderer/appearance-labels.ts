import type { PalettePreference, ThemePreference } from '../shared/appearance.js';

/**
 * 设置 › 本机 › 外观's words (Issue #935, wave 11 slice 11b; V2-UX-VIS-004..010): the three Application Theme Preference
 * choices, the two Application Palette Preference choices beside them (Issue #1769), and the promise that the choice stays on
 * this computer and changes no manuscript or export.
 */
export const APPEARANCE_TITLE = '外观';
export const APPEARANCE_LEDE = '选择适合阅读的外观。系统的高对比度等辅助显示设置始终优先。';
export const APPEARANCE_LEGEND = '明暗';
export const APPEARANCE_SAVED = '外观已保存在本机。';
export const APPEARANCE_SAVE_FAILED = '外观未能保存，请重试。';
export const APPEARANCE_STATUS = '外观只保存在本机，不改变稿件或导出内容。';

export const APPEARANCE_CHOICES: ReadonlyArray<{ value: ThemePreference; label: string; description: string }> = [
  { value: 'system', label: '跟随系统', description: '随本机的浅色或深色外观自动切换。' },
  { value: 'light', label: '浅色', description: '使用冷灰外壳与微暖的稿件背景。' },
  { value: 'dark', label: '深色', description: '使用低亮度的深灰外壳与中性稿件背景。' },
];

export const PALETTE_LEGEND = '配色';
/** The one line under 配色: 素玉 is a light palette, and a dark appearance stays the dark it was. */
export const PALETTE_NOTE = '素玉是浅色配色：玉石白的界面和稿纸，墨绿只用在主按钮、选中项和当前位置。明暗为深色时，仍显示原来的深色外观。';
export const PALETTE_CHOICES: ReadonlyArray<{ value: PalettePreference; label: string }> = [
  { value: 'default', label: '默认' },
  { value: 'jade', label: '素玉' },
];
