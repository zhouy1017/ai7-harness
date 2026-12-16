import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// Exercise the Journey's scan and the exact call after the Word import receipt.
// The old editor remains visible until the workbench resolves a sidebar request.
const source = readFileSync(new URL('../../e2e/run-j01.mjs', import.meta.url), 'utf8');
const helpers = source.slice(source.indexOf('async function rewindEditorPages('), source.indexOf('async function resolveAmbiguousIdentitiesAsNoChange('));
const afterReceipt = source.slice(source.indexOf("'word-committed');"), source.indexOf("'word-selected-baseline-exact'"));
const word = afterReceipt.match(/const selectedReading = (await collectEditorBlockIdentitySequence\([^\n;]+\));/)![1];

type Block = { id: string; text: string };

async function scan(start: 'word' | 'overview', corrupt = false) {
  let editor = start === 'word', reopening = false, opened = 0, advances = 0;
  const pages = [
    [{ id: 'first', text: '甲' }, { id: 'second', text: '乙' }],
    [{ id: 'second', text: corrupt ? '异' : '乙' }, { id: 'third', text: '丙' }],
  ];
  let index = 0;
  const renderer = {
    async evaluate(expression: string) {
      if (expression.includes('cloneNode')) return pages[index];
      if (expression.includes('向前浏览')) return index === 0;
      if (expression.includes('向后浏览')) return index === 1;
      if (expression.includes('requestAnimationFrame')) return;
      throw new Error('unexpected reader');
    },
  };
  const open = async () => {
    opened++;
    if (editor) reopening = true;
    else editor = true;
  };
  function check(ok: boolean, where: string) { if (!ok) throw new Error(where); }
  const wait = async (_: unknown, expression: string, where: string) => {
    if (expression.includes('dataset.blockId')) check(editor && index === 1, where);
    else check(editor, where);
  };
  const click = async (_: unknown, label: string) => {
    check(label === '向后浏览' && index === 0 && advances === 0, 'single forward action');
    advances++;
    // A stale window's action is lost when the new, first-page window arrives.
    if (!reopening) index++;
  };
  const call = start === 'word' ? word : "await collectEditorBlockIdentitySequence(renderer, 'reimport-ambiguous-initial')";
  const run = Function('renderer', 'SIDEBAR', 'sidebarNavigate', 'waitFor', 'clickExactButton', 'requireJourney',
    helpers + '\nreturn (async () => ' + call + ')();');
  const blocks: Block[] = await run(renderer, { section: () => 'manuscript' }, open, wait, click, check);
  return { opened, advances, blocks };
}

it.each(['word', 'overview'] as const)('reads both pages once from %s, opening the manuscript only when needed', async start => {
  const result = await scan(start);
  expect(result.opened).toBe(start === 'word' ? 0 : 1);
  expect(result.advances).toBe(1);
  expect(result.blocks.map(b => b.id)).toEqual(['first', 'second', 'third']);
  expect(result.blocks.map(b => b.text)).toEqual(['甲', '乙', '丙']);
});

it('keeps the exact overlap check after Word import', async () => {
  await expect(scan('word', true)).rejects.toThrow('word-selected-reading-editor-window-overlap-consistent');
});
