import { relative } from 'node:path';

// Keep all test names, payloads, diagnostics and stack traces inside the Vitest process.
export default class L1Reporter {
  onTestCaseReady() {
    this.coldMs ??= Math.round(process.uptime() * 1000);
  }

  onTestRunEnd(modules, errors, reason) {
    const files = modules.map(module => {
      const file = relative(process.cwd(), module.moduleId).replaceAll('\\', '/');
      const count = state => [...module.children.allTests(state)].length;
      return { file, state: module.state(), passed: count('passed'), failed: count('failed'), skipped: count('skipped') };
    });
    const complete = reason === 'passed' && !errors.length;
    process.stdout.write('\nL1_RESULT ' + JSON.stringify({ complete, files, coldMs: this.coldMs }) + '\n');
  }
}
