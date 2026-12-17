import { expect, it } from 'vitest';
import { historyCommand } from '../../src/renderer/editor.js';

it('redoes on Ctrl+Y as on Ctrl+Shift+Z, and undoes on Ctrl+Z alone (#1958)', () => {
  expect(historyCommand('z', false)).toBe('undo');
  expect(historyCommand('z', true)).toBe('redo');
  expect(historyCommand('y', false)).toBe('redo');
  for (const [key, shift] of [['y', true], ['x', false]] as const) expect(historyCommand(key, shift)).toBeNull();
});
