import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { canonicalJson } from '../../src/service/analysis/canonical.js';
import { readNativeWebReport } from '../../src/service/analysis/native-web-record.js';
import { nativeWebOf, type WebAccessChoice } from '../../src/service/provider/web-access.js';
import type { NativeWebAbilityState, NativeWebStepRecord } from '../../src/shared/protocol/native-web.js';

// #1771 W3: the Run Report's account, folded from what each execution of one Run recorded.

const model = 'claude-opus-5', declared = nativeWebOf('anthropic-claude', model);
const choice: WebAccessChoice = { search: { source: 'model-native', tool: declared.search! }, read: { source: 'model-native', tool: declared.read! }, searchWithRead: declared.searchWithRead, originalPages: 'this-computer' };
let db: DatabaseSync;
beforeEach(() => {
  db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE analysis_execution_attempts(attempt_id TEXT, run_record_id TEXT, ordinal INTEGER);
    CREATE TABLE analysis_harness_spans(attempt_id TEXT, ordinal INTEGER, unit_ordinal INTEGER, canonical_json TEXT);`);
});
afterEach(() => db.close());

/** One turn of one unit in one execution: a step that searched and ended as `search`. */
function turn(execution: number, ordinal: number, unitOrdinal: number, search: NativeWebAbilityState, retries?: ReadonlyArray<'search'>): void {
  if (ordinal === 1) db.prepare('INSERT INTO analysis_execution_attempts VALUES (?, ?, ?)').run(`e${execution}`, 'run', execution);
  const step: NativeWebStepRecord = { step: 'with-task', states: { search }, failures: search === 'failed' ? [{ ability: 'search', code: 'unavailable', address: null }] : [], sources: [], citations: [],
    searchSuggestions: null, charges: { searches: 1, reads: 0, basis: 'provider-reported' }, continuations: 0, ...(retries === undefined ? {} : { retries }) };
  db.prepare('INSERT INTO analysis_harness_spans VALUES (?, ?, ?, ?)').run(`e${execution}`, ordinal, unitOrdinal, canonicalJson({ attemptIndex: ordinal, nativeWeb: { steps: [step] } }));
}
const report = () => readNativeWebReport(db, { runRecordId: 'run', choice, route: 'anthropic-claude', model });

it('judges a unit a resumed Run began again by its last execution and charges every execution once', () => {
  turn(1, 1, 1, 'worked'); turn(1, 2, 2, 'failed');
  turn(2, 1, 2, 'failed'); turn(2, 2, 2, 'worked', ['search']);
  expect(report()).toMatchObject({ search: { state: 'worked' }, unverified: [], charges: { searches: 4, reads: 0 } });
  expect(report().steps).toHaveLength(4);
});

it('leaves a unit unverified when its last execution failed again, whatever an earlier one brought', () => {
  turn(1, 1, 1, 'worked');
  turn(2, 1, 1, 'failed'); turn(2, 2, 1, 'failed', ['search']);
  expect(report()).toMatchObject({ search: { state: 'failed' }, unverified: [{ ability: 'search', reason: 'failed', retried: true, unitOrdinal: 1, claimId: null }] });
});
