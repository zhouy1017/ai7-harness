import { runShort } from './short-controller.mjs';

const [layer, ...extra] = process.argv.slice(2);
process.exitCode = await runShort(extra.length ? null : layer, process.env.AI7_E2E_WINDOW, async trace => {
  const { performShort } = await import('./short-scenes.mjs');
  await performShort(trace);
});
