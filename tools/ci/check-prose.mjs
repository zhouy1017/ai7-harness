import { execFileSync } from 'node:child_process';
import { checkDocuments, readTrackedDocument } from '../check-docs.mjs';

// Read the tested checkout with the controller's checker. Do not execute its scripts
// or print untrusted link text, filenames or diagnostics.
export async function checkProse(root) {
  const paths = execFileSync('git', ['-C', root, 'ls-files', '-z'], {
    cwd: import.meta.dirname, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  }).split('\0');
  if (paths.pop() !== '' || !paths.length) throw new Error('empty-inventory');
  const findings = await checkDocuments(paths, path => readTrackedDocument(root, path));
  return findings.length === 0;
}

if (import.meta.main) {
  const passed = await checkProse(process.cwd()).catch(() => false);
  console.log(passed ? 'DOCS/pass' : 'DOCS/refused');
  process.exitCode = passed ? 0 : 1;
}
