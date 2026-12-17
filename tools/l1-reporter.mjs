import { createHash } from 'node:crypto';
import { writeSync } from 'node:fs';
import { relative } from 'node:path';
import { LOCAL_ONLY_DOC, LOCAL_ONLY_HEADING_DOCX, localOnlyAvailable } from '../tests/support/local-only-manuscripts.ts';

// Reviewed definition lines and identities. A move, rename or change to the skip mechanism
// requires review. Never record a test title, dynamic skip note or unrecognized identity.
const optional = new Map([
  ['unit/source-browser', 263, '9d9fbbecc91e0bd1', 'privilege'],
  ['unit/doc-manuscript', 105, '7af35c13157cab23', LOCAL_ONLY_DOC],
  ['unit/doc-manuscript', 111, '3b4656e2e9770842', LOCAL_ONLY_DOC],
  ['unit/doc-manuscript', 120, 'a40c595e79c9fa88', LOCAL_ONLY_DOC],
  ['unit/doc-manuscript', 127, '809c528121ae5d42', LOCAL_ONLY_DOC],
  ['unit/composed-fixture', 80, '7d1cf3da2fe71c43', LOCAL_ONLY_HEADING_DOCX],
  ['unit/baseline-fixture-upgrade', 13, '4b02078273438797', 'AI7_REGENERATE_BASELINE'],
  ['unit/baseline-fixture-upgrade', 135, 'ed56839b96599a7b', 'AI7_REGENERATE_BASELINE'],
  ['service/writing-fixture-generator', 234, '4a7c4b5f63f3a6b1', 'AI7_WRITING_FIXTURE_LAYOUT'],
  ['service/writing-fixture-generator', 239, '10a4ba0a27417855', 'AI7_REGENERATE_WRITING_FIXTURE'],
  ['service/series-consistency-fixture-generator', 214, '5ba6586d94e058ec', 'AI7_REGENERATE_SERIES_CONSISTENCY_FIXTURE'],
  ['service/scoped-ai-edit', 409, 'dc152d9c87961964', 'AI7_REGENERATE_SCOPED_EDIT_FIXTURE'],
  ['service/review-fixture-generator', 820, '4d74666b8f3c5cee', 'AI7_REGENERATE_REVIEW_FIXTURE'],
  ['service/review-fixture-generator', 880, '612ed9ad0d5e4660', 'AI7_REGENERATE_REVIEW_FIXTURE'],
  ['service/readers-report-fixture-generator', 158, '9dc2f1374fb7c610', 'AI7_REGENERATE_READERS_REPORT_FIXTURE'],
  ['service/manuscript-intake', 1664, 'f822a652504e064e', LOCAL_ONLY_DOC],
  ['service/manuscript-intake', 1714, 'a933c62a892424fa', LOCAL_ONLY_DOC],
  ['service/fast-role-fixture-generator', 53, 'a1d066bfc4728a0b', 'AI7_REGENERATE_FAST_ROLE_FIXTURES'],
  ['service/evaluation-rewrite-fixture-generator', 159, 'f66da5f2839ca806', 'AI7_REGENERATE_EVALUATION_REWRITE_FIXTURE'],
  ['service/evaluation-fixture-generator', 224, 'f72c226a3a8aa402', 'AI7_REGENERATE_EVALUATION_FIXTURE'],
  ['service/custom-analysis-fixture-generator', 163, 'c149be54c2449604', 'AI7_REGENERATE_CUSTOM_ANALYSIS_FIXTURE'],
].map(([file, line, identity, condition]) => ['tests/' + file + '.test.ts:' + line, { identity, condition }]));

export function skipReason(file, line) {
  if (!Number.isSafeInteger(line)) return;
  const site = optional.get(file + ':' + line);
  if (!site) return;
  if (site.condition === 'privilege') return 'privilege';
  if (typeof site.condition === 'string') return process.env[site.condition] !== '1' ? 'opt-in' : undefined;
  return !localOnlyAvailable(site.condition) ? 'local-input' : undefined;
}

/**
 * Why one test failed, in fixed words and numbers: never its title, message or values. Cases of one table share a line, so `row`
 * counts which of them it was; `step` and `since` are the step a case said it had reached and the second it began (#1977).
 */
export function failureOf(test, tests = [test]) {
  const errors = test.result().errors ?? [];
  const kind = errors.some(error => /^(?:Test|Hook) timed out in \d+ms\./u.test(String(error?.message ?? ''))) ? 'timeout'
    : errors.some(error => error?.name === 'AssertionError') ? 'assertion' : 'error';
  const rows = tests.filter(other => Number.isSafeInteger(test.location?.line) && other.location?.line === test.location.line);
  const step = test.meta?.()?.step;
  return { line: test.location?.line, kind, seconds: Math.round((test.diagnostic?.()?.duration ?? 0) / 1000),
    ...(rows.length > 1 ? { row: rows.indexOf(test) + 1 } : {}),
    ...(Number.isSafeInteger(step?.index) && Number.isSafeInteger(step.since) ? { step: step.index, since: step.since } : {}) };
}

export function reportFile(module, collected) {
  const file = relative(process.cwd(), module.moduleId).replaceAll('\\', '/');
  const tests = [...module.children.allTests()];
  const skipped = [...module.children.allTests('skipped')];
  const skipSites = [];
  for (const test of skipped) {
    const line = test.location?.line;
    if (!skipReason(file, line) || !test.fullName || tests.filter(other => other.fullName === test.fullName).length !== 1) continue;
    // Include mode and note so a static skip cannot pose as the dynamic privilege refusal.
    const identity = createHash('sha256').update(JSON.stringify([file, test.fullName, test.options?.mode, test.result().note]))
      .digest('hex').slice(0, 16);
    if (optional.get(file + ':' + line).identity === identity) skipSites.push(line);
  }
  const count = state => [...module.children.allTests(state)].length;
  return { file, state: module.state(), total: collected ?? tests.length, passed: count('passed'), failed: count('failed'),
    skipped: skipped.length, skipSites, failedSites: [...module.children.allTests('failed')]
      .map(test => test.location?.line).filter(Number.isSafeInteger),
    failures: [...module.children.allTests('failed')].map(test => failureOf(test, tests)).filter(({ line }) => Number.isSafeInteger(line)),
    slowestSeconds: Math.round(Math.max(0, ...tests.map(test => test.diagnostic?.()?.duration ?? 0)) / 1000) };
}

export default class L1Reporter {
  #collected = new Map();

  onTestModuleCollected(module) {
    this.#collected.set(module.moduleId, [...module.children.allTests()].length);
  }

  onTestCaseReady() {
    this.coldMs ??= Math.round(process.uptime() * 1000);
  }

  onTestRunEnd(modules, errors, reason) {
    const files = modules.map(module => reportFile(module, this.#collected.get(module.moduleId)));
    const complete = reason === 'passed' && !errors.length;
    const report = JSON.stringify({ complete, files, coldMs: this.coldMs });
    // In supervised runs only the Vitest parent inherits this pipe. Neither a worker's
    // console nor an early exit with a printed L1_RESULT can complete a run.
    if (process.env.AI7_L1_PIPE === '1') writeSync(3, report);
    else process.stdout.write('\nL1_RESULT ' + report + '\n');
  }
}
