import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { modelRoleOfTaskKind } from '../src/shared/protocol/model-roles.ts';

/**
 * The offline plan of the ADR 0108 recording (Issue #1829) and the guard that holds a recording launch to it. Nothing here
 * sends, opens a credential, reads a ledger or names a cache root.
 *
 *   node tools/recording-plan.mjs           the call points, their estimates and the allocation
 *   node tools/recording-plan.mjs --json    the same, for a program
 *
 * A row is one named case of `--validation-case four-provider-recording-<provider>/<case>`. `sample` says what the reviewed
 * recordings in this repository still answer: `current` (nothing to record), `partial` (some turns no longer match), `stale`
 * (an earlier contract), `missing`. A task keeps its stages and tool turns with one provider, so anything but `current` is
 * recorded whole. `entry` says whether it can be recorded as things stand: `ready`, or the code of the gap in `GAPS`.
 * A blocked row has an estimate and a provider so the plan is complete, and the guard refuses it.
 *
 * Estimates come from the usage recorded in `tests/fixtures/model/`: one model's tokens, so they compare call points and do
 * not predict another provider's bill. Where nothing comparable was recorded the row carries `assume`.
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = 'tests/fixtures/model';
const MODEL_TABLE = 'config/providers/runtime-bindings/model-table.json';
const V2_REVIEW = 'sample1-recorded-v2-editorial-quality-review';

export const RATIO = Object.freeze({ 'openai-platform': 4, 'anthropic-claude': 4, 'google-gemini': 1, 'opencode-go': 1 });

/** What still keeps a case from being recorded; `docs/development/manual-model-fixture-recording.md` states what each needs. */
export const GAPS = Object.freeze({
  'recheck-enrollment-ordinary-only': 'A recording launch cannot enroll background rechecks, so no candidate is ever formed.',
  'skill-label-preview-absent': 'A label comes from a GitHub preview, and no public repository holds the fixed synthetic Skill.',
});

const recorded = (identity, contract = null) => ({ identity, contract });
/** Calls, then input and output tokens of one call. */
const assume = (calls, input, output) => ({ calls, input, output });
const row = (id, provider, kind, sample, entry, basis, extra = {}) => Object.freeze({ id, provider, kind, sample, entry, basis, input: 'sample1', ...extra });

const TYPOS = [recorded(V2_REVIEW, '4a850e60')], STYLE = [recorded(V2_REVIEW, '4befe60e')], LITERARY = [recorded(V2_REVIEW, '712a934e'), recorded(V2_REVIEW, '2360dd7d')];
const synthetic = { input: 'synthetic' };

export const CALL_POINTS = Object.freeze([
  // 前台 Pro
  row('baseline-analysis', 'anthropic-claude', 'baseline-manuscript-analysis', 'partial', 'ready', [recorded('sample1-model-clarification-live-current')]),
  row('baseline-range', 'anthropic-claude', 'baseline-manuscript-analysis', 'stale', 'ready', [recorded('sample1-recorded-v41-range')]),
  row('model-clarification', 'anthropic-claude', 'baseline-manuscript-analysis', 'current', 'ready', [recorded('sample1-model-clarification-live-ambiguous')]),
  row('custom-analysis', 'opencode-go', 'custom-analysis/recording', 'missing', 'ready', [recorded('sample1-recorded-v41-evaluation-initial')]),
  row('typos-and-usage', 'openai-platform', 'editorial-review/typos-and-usage', 'partial', 'ready', TYPOS),
  row('style-and-format', 'openai-platform', 'editorial-review/style-and-format', 'partial', 'ready', STYLE),
  row('literary-expression', 'openai-platform', 'editorial-review/literary-expression', 'partial', 'ready', LITERARY),
  row('cross-deliverable-consistency', 'anthropic-claude', 'editorial-review/cross-deliverable-consistency', 'stale', 'ready', [recorded('sample1-recorded-v41-review-cross-deliverable-consistency')]),
  row('series-consistency', 'opencode-go', 'editorial-review/series-consistency', 'missing', 'ready', STYLE),
  row('publication-risk', 'openai-platform', 'editorial-review/publication-risk', 'missing', 'ready', TYPOS),
  row('plot-consistency', 'anthropic-claude', 'editorial-review/plot-consistency', 'missing', 'ready', LITERARY),
  row('run-synthesis', 'anthropic-claude', 'editorial-review/run-synthesis', 'missing', 'ready', [assume(1, 8200, 2300)]),
  row('material-review', 'anthropic-claude', 'editorial-review/typos-and-usage', 'stale', 'ready', [recorded('sample1-recorded-v41-material-review')]),
  row('evaluation', 'openai-platform', 'evaluation', 'partial', 'ready', [recorded('sample1-recorded-v41-evaluation-initial')]),
  row('readers-report', 'openai-platform', 'readers-report', 'partial', 'ready', [recorded('sample1-recorded-v41-editorial-readers-report'), recorded('sample1-recorded-v41-evaluation-readers-report', 'reflection')]),
  row('evaluation-rewrite', 'anthropic-claude', 'evaluation-rewrite', 'stale', 'ready', [recorded('sample1-recorded-v41-evaluation-rewrite')]),
  row('writing-draft', 'anthropic-claude', 'writing', 'partial', 'ready', [recorded('sample1-recorded-v41-material-writing')]),
  row('writing-revision', 'anthropic-claude', 'writing', 'stale', 'ready', [recorded('sample1-recorded-v41-writing-revision')]),
  row('material-readers-report', 'opencode-go', 'readers-report', 'stale', 'ready', [recorded('sample1-recorded-v41-material-readers-report')]),
  row('material-writing', 'anthropic-claude', 'writing', 'stale', 'ready', [recorded('sample1-recorded-v41-material-writing')]),
  row('review-finding-dialogue', 'anthropic-claude', 'review-finding-dialogue', 'missing', 'ready', [assume(3, 900, 1500)]),
  row('review-with-skills', 'openai-platform', 'editorial-review/typos-and-usage', 'missing', 'ready', TYPOS),
  // 原生联网，搜索与读网页分别验证
  row('native-search-openai', 'openai-platform', 'factual-review', 'missing', 'ready', [assume(9, 1850, 3000), assume(4, 18000, 2500)], { native: 'search' }),
  row('native-search-claude', 'anthropic-claude', 'editorial-review/academic-integrity', 'missing', 'ready', [assume(8, 14000, 3000), assume(1, 1500, 2000)], { native: 'search' }),
  row('native-search-gemini', 'google-gemini', 'editorial-review/academic-integrity', 'missing', 'ready', [assume(8, 9000, 3000), assume(1, 1500, 2000)], { native: 'search' }),
  row('native-read-gemini', 'google-gemini', 'factual-review', 'missing', 'ready', [assume(9, 1850, 3000), assume(4, 18000, 2500)], { native: 'read' }),
  row('native-read-claude', 'anthropic-claude', 'factual-review', 'missing', 'ready', [assume(9, 1850, 3000), assume(4, 18000, 2500)], { native: 'read' }),
  row('factual-recheck', 'anthropic-claude', 'factual-recheck', 'missing', 'recheck-enrollment-ordinary-only', [assume(2, 18000, 2500)]),
  // 前台 Flash
  row('editorial-dialogue', 'google-gemini', 'editorial-dialogue', 'stale', 'ready', [recorded('sample1-dialogue-recorded-v41'), recorded('sample1-dialogue-recorded-v41-stream'), assume(2, 2500, 1500)]),
  row('agent-workspace', 'google-gemini', 'editorial-dialogue', 'missing', 'ready', [assume(3, 4000, 2000)]),
  row('global-agent-dialogue', 'google-gemini', 'global-agent-dialogue', 'missing', 'ready', [assume(1, 1200, 1500)], synthetic),
  row('global-agent-scoped-dialogue', 'google-gemini', 'global-agent-scoped-dialogue', 'missing', 'ready', [assume(3, 4000, 2000)]),
  row('editorial-polish', 'opencode-go', 'editorial-polish', 'current', 'ready', [recorded('sample1-recorded-v41-editorial-polish')]),
  row('conflict-regenerate', 'opencode-go', 'conflict-regenerate', 'current', 'ready', [recorded('sample1-recorded-v41-conflict-regenerate')]),
  row('scoped-edit', 'opencode-go', 'editorial-polish', 'missing', 'ready', [recorded('sample1-recorded-v41-polish')]),
  row('skill-writing', 'opencode-go', 'skill-writing', 'missing', 'ready', [assume(2, 1800, 5000)], synthetic),
  row('skill-label-translation', 'opencode-go', 'skill-label-translation', 'missing', 'skill-label-preview-absent', [assume(1, 600, 900)], synthetic),
  // 底层 Pro 与底层 Flash
  row('learning-curation', 'anthropic-claude', 'learning-curation', 'missing', 'ready', [assume(2, 900, 2000)], synthetic),
  row('automatic-learning', 'openai-platform', 'learning-curation', 'missing', 'ready', [assume(2, 1500, 2500)], synthetic),
  row('material-translation', 'opencode-go', 'material-translation', 'missing', 'ready', [assume(2, 2000, 3000)], synthetic),
  row('standards-table-formatting', 'opencode-go', 'standards-table-formatting', 'missing', 'ready', [assume(1, 500, 1000)], synthetic),
  row('guideline-clause-formatting', 'opencode-go', 'guideline-clause-formatting', 'missing', 'ready', [assume(1, 500, 1000)], synthetic),
  row('retrieval-query-expansion', 'opencode-go', 'retrieval-query-expansion', 'missing', 'ready', [assume(1, 400, 900)], synthetic),
  row('retrieval-rerank', 'opencode-go', 'retrieval-rerank', 'missing', 'ready', [assume(1, 700, 900)], synthetic),
  row('model-connection-test', 'opencode-go', 'model-connection-test', 'missing', 'ready', [assume(1, 60, 200)], synthetic),
]);

/** What the reduced live test (ADR 0108, use 2) runs in a provider and role cell that the recording leaves empty: the ADR's own call points. */
const LIVE_TEST = { 'foreground-pro': ['baseline-analysis', 'typos-and-usage'], 'foreground-flash': ['editorial-dialogue'], 'underlying-pro': ['learning-curation'], 'underlying-flash': ['standards-table-formatting'] };

/** The roles one case asks. Both learning stages run in one case: Flash tidies, then Pro synthesises. */
const rolesOf = (kind) => kind === 'learning-curation' ? ['underlying-flash', 'underlying-pro'] : [modelRoleOfTaskKind(kind)];

const json = (root, path) => JSON.parse(readFileSync(join(root, path), 'utf8'));

/** The usage one basis stands for: recorded calls, filtered by the start of their task contract or by their subject, or an assumption. */
function usageOf(root, basis) {
  if (basis.identity === undefined) return { calls: basis.calls, inputTokens: basis.calls * basis.input, outputTokens: basis.calls * basis.output, outputs: [], assumed: true };
  const { entries } = json(root, `${FIXTURES}/${basis.identity}.json`);
  const taken = entries.filter(({ capture, response }) => response.usage !== undefined && (basis.contract === null ||
    capture.taskPromptContractDigest.startsWith(basis.contract) || capture.subject === basis.contract));
  if (taken.length === 0) throw new Error(`RECORDING_PLAN/basis-empty ${basis.identity}`);
  const sum = (field) => taken.reduce((total, { response }) => total + response.usage[field], 0);
  return { calls: taken.length, inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'), outputs: taken.map(({ response }) => response.usage.outputTokens), assumed: false };
}

/** Each provider's two recording bindings and the most output its route lets one call return; `null` when the route states none. */
export function recordingBindings(root = ROOT) {
  const { recordingProviders } = json(root, MODEL_TABLE);
  const routes = ['openai-platform', 'anthropic-claude', 'google-gemini', 'opencode-go'].flatMap((id) => json(root, `config/providers/${id}.json`).routes);
  return Object.fromEntries(Object.entries(recordingProviders).map(([id, pair]) => [id, Object.values(pair).map(({ route, model, reasoningEffort }) => {
    const declared = routes.find((entry) => entry.routeId === route);
    if (declared === undefined) throw new Error(`RECORDING_PLAN/route-unknown ${route}`);
    return { route, model, reasoningEffort, outputLimit: declared.maxOutputTokens ?? null };
  })]));
}

/** Every call point with its estimate, what a run of it may send at most, and its measured calls that the provider's output limit would cut. */
export function recordingPlan(root = ROOT, points = CALL_POINTS) {
  const bindings = recordingBindings(root);
  const rows = points.map((point) => {
    if (bindings[point.provider] === undefined) throw new Error(`RECORDING_PLAN/provider-unknown ${point.provider}`);
    const usage = point.basis.map((basis) => usageOf(root, basis));
    const total = (field) => usage.reduce((sum, entry) => sum + entry[field], 0);
    const calls = total('calls');
    const limit = Math.min(...bindings[point.provider].map(({ outputLimit }) => outputLimit ?? Infinity));
    return { ...point, record: point.sample !== 'current', calls, callLimit: Math.ceil(calls * 1.25), tokens: total('inputTokens') + total('outputTokens'),
      inputTokens: total('inputTokens'), outputTokens: total('outputTokens'), assumed: usage.some(({ assumed }) => assumed),
      cutShort: usage.flatMap(({ outputs }) => outputs).filter((output) => output >= limit).length };
  });
  const recording = rows.filter(({ record }) => record);
  const tally = (list) => ({ cases: list.length, calls: list.reduce((sum, { calls }) => sum + calls, 0), tokens: list.reduce((sum, { tokens }) => sum + tokens, 0) });
  const all = tally(recording);
  const weight = Object.values(RATIO).reduce((sum, share) => sum + share, 0);
  const covered = recording.filter(({ entry }) => entry === 'ready').flatMap(({ provider, kind }) => rolesOf(kind).map((role) => `${provider}/${role}`));
  const liveTest = Object.keys(RATIO).flatMap((provider) => Object.entries(LIVE_TEST).filter(([role]) => !covered.includes(`${provider}/${role}`))
    .map(([role, ids]) => { const { calls, tokens } = tally(rows.filter(({ id }) => ids.includes(id))); return { provider, role, cases: ids, calls, tokens }; }));
  return { rows, liveTest, totals: { all, ready: tally(recording.filter(({ entry }) => entry === 'ready')), blocked: tally(recording.filter(({ entry }) => entry !== 'ready')), current: tally(rows.filter(({ record }) => !record)) },
    providers: Object.entries(RATIO).map(([provider, share]) => { const own = tally(recording.filter((entry) => entry.provider === provider));
      return { provider, share, ...own, actualShare: own.tokens / all.tokens * weight }; }) };
}

/** The named case, parsed as the product parses it; anything else is `null`. */
export function recordingCaseOf(value) {
  const match = /^four-provider-recording-([a-z][a-z0-9-]*)\/([a-z][a-z0-9-]*)$/u.exec(value ?? '');
  return match === null ? null : { provider: match[1], caseId: match[2] };
}

/**
 * Hold one recording launch to the plan. It is the callback `recording-send-observer.ts` reads: the transmission owner asks it
 * before it claims a new send, so a refused send leaves no claim and reaches no transport, and an exact replay never asks.
 * `stops` keeps the closed reason of every refusal. A send that ends in anything but an answer stops the launch, since more
 * calls could repeat a cost nobody has looked at.
 */
export function recordingGuard({ plan = recordingPlan(), bindings = recordingBindings(), onStop = () => undefined } = {}) {
  const sent = new Map();
  const stops = [];
  let halted = null;
  const stop = (entry) => { stops.push(entry); onStop(entry); };
  const decide = ({ family, case: caseId, model, route, effort }) => {
    if (halted !== null) return 'RECORDING_STOPPED';
    const named = recordingCaseOf(`${family}/${caseId}`);
    const point = plan.rows.find((entry) => entry.id === named?.caseId);
    if (point === undefined) return 'RECORDING_CASE_UNNAMED';
    if (point.provider !== named.provider) return 'RECORDING_PROVIDER_MISMATCH';
    if (point.entry !== 'ready') return 'RECORDING_ENTRY_MISSING';
    if (!point.record) return 'RECORDING_SAMPLE_CURRENT';
    if (!bindings[point.provider].some((entry) => entry.route === route && entry.model === model)) return 'RECORDING_BINDING_MISMATCH';
    if (effort !== 'high') return 'RECORDING_EFFORT_NOT_HIGH';
    return (sent.get(point.id) ?? 0) >= point.callLimit ? 'RECORDING_CALLS_EXCEEDED' : null;
  };
  return {
    stops,
    sent: (caseId) => sent.get(caseId) ?? 0,
    async enter(facts) {
      const code = decide(facts);
      if (code !== null) { stop({ code, case: facts.case, step: facts.step }); return null; }
      sent.set(facts.case, (sent.get(facts.case) ?? 0) + 1);
      let open = true;
      return (outcome, reason) => {
        if (!open) return;
        open = false;
        if (outcome !== 'answered') { halted = reason; stop({ code: 'RECORDING_SEND_NOT_ANSWERED', case: facts.case, step: facts.step, reason }); }
      };
    },
    refuse(code) { stop({ code: 'RECORDING_LEDGER_REFUSED', reason: code }); },
  };
}

const OBSERVER = Symbol.for('ai7.manual-recording.send-observer');

/** Install a guard for this process; returns how to remove it. CI and a Journey never install one. */
export function installRecordingGuard(guard, env = process.env) {
  if (env.CI !== undefined || env.GITHUB_ACTIONS !== undefined || env.AI7_E2E_JOURNEY !== undefined) throw new Error('RECORDING_GUARD/ci-refused');
  if (globalThis[OBSERVER] !== undefined) throw new Error('RECORDING_GUARD/already-installed');
  Object.defineProperty(globalThis, OBSERVER, { value: guard, configurable: true });
  return () => { Reflect.deleteProperty(globalThis, OBSERVER); };
}

function report(plan) {
  const line = ({ id, provider, sample, entry, calls, callLimit, tokens, assumed, cutShort }) =>
    `${id}\t${provider}\t${sample}\t${entry}\t${calls}\t${callLimit}\t${tokens}${assumed ? '~' : ''}\t${cutShort}`;
  const { all, ready, blocked, current } = plan.totals;
  return ['case\tprovider\tsample\tentry\tcalls\tcall limit\ttokens\tcut short', ...plan.rows.map(line), '',
    ...plan.providers.map(({ provider, share, cases, calls, tokens, actualShare }) => `${provider}\t${cases} cases\t${calls} calls\t${tokens} tokens\tshare ${actualShare.toFixed(2)} of ${share}`), '',
    `to record: ${all.cases} cases, ${all.calls} calls, ${all.tokens} tokens`,
    `  ready: ${ready.cases} cases, ${ready.calls} calls, ${ready.tokens} tokens`,
    `  blocked: ${blocked.cases} cases, ${blocked.calls} calls, ${blocked.tokens} tokens`,
    `still answered by reviewed samples: ${current.cases} cases`, '',
    'reduced live test, cells the ready recording leaves empty:', ...plan.liveTest.map(({ provider, role, cases, calls, tokens }) => `${provider}\t${role}\t${cases.join(', ')}\t${calls} calls\t${tokens} tokens`)].join('\n');
}

if (process.argv[1] !== undefined && existsSync(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, ...rest] = process.argv.slice(2);
  if (rest.length > 0 || mode !== undefined && mode !== '--json') { console.error('RECORDING_PLAN/arguments'); process.exitCode = 1; }
  else { const plan = recordingPlan(); console.log(mode === '--json' ? JSON.stringify(plan, null, 2) : report(plan)); }
}
