import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountSkillInstall } from '../../src/renderer/skill-install.js';
import type { RendererApi } from '../../src/shared/protocol.js';
import { installMiniDom, miniDocument, type MiniElement } from '../support/mini-dom.js';

// Issue #1867: the install card draws again when the Skill library's first answer arrives (`available`). An editor who pressed
// 查找 just before it arrives has the button replaced between the press and the release, and the browser sends no click to either
// node. A real press (down, then up on whatever button then stands there) must start exactly one reading.

const AVAILABLE = { available: true, message: null } as const;
let uninstall: () => void;
let root: MiniElement;
beforeEach(() => {
  uninstall = installMiniDom();
  root = miniDocument.createElement('section');
  miniDocument.body.append(root);
});
afterEach(() => { vi.useRealTimers(); uninstall(); });

function mount() {
  // A reading that finds nothing to choose from: a question is all it answers, so the card stays on its first page.
  const skillLibrary = vi.fn(async (_command: { action: string }) => ({ status: 'clarify', question: '要装哪一个？' }));
  const mounted = mountSkillInstall({ root: root as unknown as HTMLElement, api: { skillLibrary, listBooks: vi.fn() } as unknown as Pick<RendererApi, 'skillLibrary' | 'listBooks'>,
    setStatus: vi.fn(), errorMessage: (_error, fallback) => fallback });
  root.querySelector('[data-skill-install-field="text"]')!.value = 'https://github.com/Synthetic/Skills';
  return { mounted, readings: () => skillLibrary.mock.calls.filter(([command]) => command.action === 'github-find').length };
}
const findButton = (): MiniElement => root.querySelector('[data-skill-install-action="find"]')!;
const pointer = (node: MiniElement, type: 'pointerdown' | 'pointerup'): void => { node.dispatchEvent(Object.assign({ type, bubbles: true }, { button: 0 })); };
/** What a browser does: a click reaches a button only when the press and the release met the same node. */
function release(pressed: MiniElement): void {
  const under = findButton();
  pointer(under, 'pointerup');
  if (under === pressed) pressed.click();
}
const afterRelease = async (): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, 5); }); };

describe('查找 pressed while the library\'s first answer arrives (#1867)', () => {
  it.each(['before the press', 'while the button is down', 'after the click'] as const)('starts one reading when the answer arrives %s', async (when) => {
    const { mounted, readings } = mount();
    if (when === 'before the press') mounted.available(AVAILABLE);
    const pressed = findButton();
    pointer(pressed, 'pointerdown');
    if (when === 'while the button is down') mounted.available(AVAILABLE);
    release(pressed);
    await afterRelease();
    if (when === 'after the click') mounted.available(AVAILABLE);
    await afterRelease();
    expect(readings()).toBe(1);
    expect(root.querySelector('[data-skill-install-notice="question"]')?.textContent).toBe('要装哪一个？');
  });

  it('draws what arrived while the button was down once it is released, and does not read for a source that stopped being readable', async () => {
    const { mounted, readings } = mount();
    const pressed = findButton();
    pointer(pressed, 'pointerdown');
    mounted.available({ available: false, message: '当前运行方式不读取 GitHub。' });
    // The button stays under the pointer, but the words are not drawn over it while it is held.
    expect(findButton()).toBe(pressed);
    release(pressed);
    await afterRelease();
    expect(readings()).toBe(0);
    expect(findButton().disabled).toBe(true);
    expect(root.querySelector('[data-skill-install-unavailable]')?.textContent).toBe('当前运行方式不读取 GitHub。');
  });
});
