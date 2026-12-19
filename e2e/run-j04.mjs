import { IMPORT_LANDING, importHistory } from './short-navigation.mjs';
import { chooseImportTarget } from './import-page.mjs';
import { checkRetainedFindingSources } from './retained-finding-sources.mjs';
import { findingFeedbackJourney } from './finding-feedback.mjs';
import { modelComparisonJourney } from './model-comparison.mjs';
import { pressReachable } from './task-card-reach.mjs';
import { findingsTextReturnsToFindings } from './return-places.mjs';
import { checkNoNativeWeb } from './native-web-boundary.mjs';
import { checkSuggestionsStrip } from './native-web-suggestions-ui.mjs';
import { capturePointerFailure, chooseDispatch, frozenModelWords, pointerClick, EFFORT_UNKNOWN_SENTENCE } from './dispatch-chooser.mjs';
import { ORDINARY_VIEWPORTS, atBothSizes, buttonRowsAtOneEdge, setDeveloperMode, typeInto } from './ordinary-pages.mjs';
import { launchTaskFromBar, chooseLaunchOption, openLaunchOptions } from './launch-task-bar.mjs';
import { planViewExpression, statusCardExpression } from './task-status-card.mjs';
import { launchReviewFromSheet, pressReviewControl } from './launch-review-sheet.mjs';
import { annotationCard, applicableTypo, sampleFinding, secondOccurrence } from './review-quotation.mjs';
import { commentsModelFilter } from './comments-pane.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { arch, platform, release, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { strFromU8, unzipSync } from 'fflate';
import { DIRECT_EDIT, CAPTURE_JOURNAL_EDIT, journalEditPersisted, MANUSCRIPT_JOURNAL_SEQUENCE, attachProductOutput, installJourneyCancellationCleanup, journeyCheckFailure, localDebugEnabled, recordDebugDetail, reportJourneyFailure, settleOnBrowserDisconnect, SIDEBAR, sidebarNavigate, SIDEBAR_LIBRARY_READY, SIDEBAR_ICONS_ONLY, runJ14DarkPass } from './controller.mjs';
import { assertSecretsAbsentFromDataRoot, recoverSyntheticCredentialCleanupState, removeSyntheticCredentialWithElectron } from './credential-cleanup.mjs';

// Supported-journey scenario: J-04 covered baseline manuscript analysis (Issue #92, bounded S36 slice)
// extended in place by Issue #93 (S37): after the acknowledged edit, the three Analysis Update
// Controls each append a successor Result Set Revision through the same real path, and the Analysis
// Result Revision History keeps every earlier revision reachable, immutable, and bound to its pin.
// Issue #48 (S13) extends it again: the product relaunches with a second fixture identity so one unit's
// transient first-attempt failure is retried once in-envelope as a recorded `safe-retry` Plan
// Adaptation, and a prepared `重新分析所选范围` Task whose range changes before authorization is
// superseded by a Plan Revision, refuses its stale version, takes the way back to the version it froze,
// and is reconfirmed as version 2.
// Issue #387 adds a separate fresh Book replaying the reviewed 2026-10-12 V4.1 capture, including its
// seven recovered string notes in unit 1 under the retained prompt contract /1 it was asked under. Issue #826 then
// relaunches that Book under the current contracts and replays the reviewed 2026-10-13 range recomputation of units
// 1 and 2: eight units closed, six of them reused from the /1 revision. Existing authored/synthetic retry and
// incremental scenarios remain intact.
// Inputs: exact ADR 0079 §5 SampleBooks/sample1.docx and reviewed fixtures under tests/fixtures/model/.
// Every Run uses the in-process ai7-local-deterministic route; recorded tokens are replayed accounting,
// and neither the product nor this Journey makes a new Provider transmission.

// The Book's title as the import confirms it, and the 审阅报告's exported file (Issue #500, S64b part 2).
const J04_BOOK_TITLE = 'J-04 sample1 基线稿件分析';
const REPORT_EXPORT_FILE = '审阅报告.md';
const BOOK_REPORT_EXPORT_FILE = '书稿_审阅报告.docx';
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SAMPLE1_PATH = resolve(ROOT, 'SampleBooks', 'sample1.docx');
const SAMPLE1_INPUT = await readFile(resolve(ROOT, 'SampleBooks', 'sample1.docx'));
const SAMPLE1_BYTES = SAMPLE1_INPUT.length;
const SAMPLE1_SHA256 = createHash('sha256').update(SAMPLE1_INPUT).digest('hex');
const SAMPLE1_BLOCKS = 97;
const SAMPLE1_UNITS = 8;
const SAMPLE1_UNIT_RANGES = [[1, 15], [16, 25], [26, 43], [44, 59], [60, 68], [69, 75], [76, 92], [93, 97]];
const SIDECAR_REVISION_2_DIGEST = '980b565f25bdff29e539365e17344346017b05146a45cfea35c8ed7d528a1bff';
const NATIVE_CARRIER_DIGEST = 'ae485040c8fa602ab2e98ec91dd122201d40a8be41d8a4f86f7cd55ddb1e434d';
/** Current ordinal citations (/3); the historical range replay retains /2. */
const PROMPT_CONTRACT_DIGEST = '0873454949bb92adc50284fb102baaf7e1759565f5841724ac38446988d2688d';
const RETAINED_V2_PROMPT_CONTRACT_DIGEST = '89776b1b5ca2e4d3ef529b0be6b2380bfc0cb5addf0426e815df7aa195c7d386';
/** Prompt contract /1, which the recorded 2026-10-12 Run was asked under and its replay asks again. */
const RECORDED_PROMPT_CONTRACT_DIGEST = '4ba25b2f848b99213336f67dc2b7960c942bfbcf6213a0d3fd91c427efb57eb5';
/** The baseline's sampling contract /2 (Issue #826), which a current plan pins. */
const SAMPLING_CONTRACT_DIGEST = '1bfd29ecb6ba5d9bdbd1e1d097da4de6a0d1c9e6319c5f2318d2ca8c5eeb112c';
const TASK_GOAL = '对当前书稿执行基线稿件分析，形成覆盖全部结构单元的结果集修订版。';
const SYNC_GOAL = '将基线稿件分析同步到当前稿件：复用内容一致的兼容单元，仅重算失效闭包，追加一个结果集修订版。';
const RANGE_GOAL = '重新分析所选范围：绕过所选内容块范围及其重叠闭包的既有模型结果，复用其余兼容单元，追加一个结果集修订版。';
const BOOK_GOAL = '重新分析全书：绕过全部既有模型结果，按当前覆盖清单重算每个分析单元，追加一个结果集修订版。';
const REUSE_PLAN_SCHEMA = 'ai7.baseline-manuscript-analysis.reuse-plan/1';
/** Every button the settled card may carry: navigation, the three update controls, history, the plan-revision controls, and the hidden cancel. */
// Synchronized delta (#406): ②A's tabs, the four sentences' shortcuts to the tab their next action is
// taken on, and each update mode's own button with the two ways to begin behind it.
// Synchronized delta with Issue #417: 可信程度's pointer at 审阅 is a working `打开审阅` now (V2-UX-REV-011).
// Synchronized delta with Issue #418 (S72 D4): the plan is one line and `查看计划`, which opens the Task Drawer.
// Synchronized delta with Issue #420 (S74a A4, A5): `查看计划修订` and `重新确认计划` moved into the drawer's
// authorization bar with the start itself, so the card never carries them again.
// Synchronized delta with Issue #94 (S38): every item of a revision offers `反馈…`, and its Analysis Feedback Card, when
// open, `记录反馈` and `取消`; J-11 walks the card, and this Journey never opens it.
const ANALYSIS_ACTIONS = ['return-to-range', 'sync-current', 'reanalyze-range', 'reanalyze-book', 'open-revision', 'close-revision', 'cancel-preparation',
  'select-tab', 'go-history', 'go-chapters', 'quick-sync-current', 'quick-reanalyze-range', 'quick-reanalyze-book',
  'open-review', 'view-plan', 'open-feedback', 'record-feedback', 'cancel-feedback',
  // Synchronized delta with Issue #922 (slice 7f): the 自定义 tab's 运行, 查看计划 and each answer's quotation link.
  'custom-run', 'custom-open-plan', 'custom-jump',
  // #1543: 分析 › 自定义 offers writing a dimension in place.
  'custom-create', 'custom-stop'];
/** Every button on screen and in the drawer whose words name 授权: AUTH-002 keeps the word off every start (ADR 0077). */
const AUTHORIZE_LABELED_BUTTONS = `Array.from(document.querySelectorAll('#screen button, #task-drawer button')).filter((button)=>/授权/u.test(button.textContent??'')).length`;
/** The words the authorization bar says before every start (AUTH-003 as ADR 0077 revised it). */
// Synchronized delta with Issue #408: the renderer now carries exactly one Apply surface — AI7 Apply for
// a Change Suggestion on the manuscript — and the analysis still gains none. Anything else named like an
// execution, effect, apply or export member remains a failure here.
// Synchronized delta with Issue #417: the batch confirmation strip of 审阅's results gives the batch
// Apply its renderer member, `applyChangeSuggestionBatch` — 确认应用 over exactly the suggestions the
// strip listed, one Effect, all or none. It is the same Apply surface, so it joins this allow-list.
// Synchronized delta with Issue #902: the four-state Apply Effect Receipt (`inspectApplyReceipt`) and Reverse Apply
// Preparation (`prepareReverseApply`) read the same Apply records and dispatch nothing, so they join this allow-list.
const CHANGE_SUGGESTION_APPLY_MEMBERS = ['applyChangeSuggestion', 'applyChangeSuggestionBatch', 'getManuscriptApplyOutcome', 'inspectApplyReceipt', 'prepareReverseApply'];
// Synchronized delta with Issue #413: 交付物's four 导出 members, the only ones named like an export. They reach
// no Provider, session or scheduler: a local file the system dialog chose, approved per file.
// Synchronized delta with Issue #416 (S67b): a 图书交付包 version's export adds three — the same ledger's files in a folder
// the system dialog chose, approved per file.
// Synchronized delta with Issue #95 (S39): 后台分析登记's three members — its read, 登记 and 撤销登记. They read, record or revoke
// the editor's standing decision for the route's Book; 登记 also asks the service's dispatcher to look at once, and every Run
// it may start is its own exact Task, plan and Run Authorization. J-09 proves them; here the Book has none and no Run of it.
// Synchronized delta with Issue #864: its fourth, `暂停` / `续行` of an Enrollment in force, which holds or releases what it would start.
const ENROLLMENT_MEMBERS = ['inspectBackgroundAnalysisEnrollment', 'enrollBackgroundAnalysis', 'revokeBackgroundAnalysisEnrollment', 'holdBackgroundAnalysisEnrollment'];
const EXPORT_MEMBERS = [
  'chooseAuthorOutlineExport', 'chooseReplyOutlineExport', 'reviewManuscriptExport', 'chooseManuscriptExportDestination', 'approveManuscriptExport', 'revealManuscriptExport',
  'approveBookDeliveryPackageArchiveExport', 'cancelBookDeliveryPackageArchiveExport',
  'reviewBookDeliveryPackageExport', 'chooseBookDeliveryPackageExportFolder', 'approveBookDeliveryPackageExport', 'cancelBookDeliveryPackageExport',
  // Synchronized delta with Issue #434 (S86a): 导出数据库's three, house-wide, and since its review 取消导出, which only stops one.
  'chooseDatabaseExportDestination', 'approveDatabaseExport', 'inspectDatabaseExports', 'cancelDatabaseExport',
  // Synchronized delta with Issue #938: 诊断's folder export, main-only, of crash records and redacted metadata, never a manuscript.
  'exportDiagnosticsBundle',
  // Synchronized delta with Issue #936: local usage CSV, numbers and ids only, never manuscript text or Run authority.
  'exportUsageCsv',
];
// Synchronized delta with Issue #417: 审阅's seven members. None is named like an execution, effect,
// apply or export member, so the two pins below hold them without an exception.
const REVIEW_MEMBERS = ['inspectReviewWorkspace', 'prepareReviewRun', 'authorizeReviewRun', 'continueReviewRun',
  'recordReviewFindingDisposition', 'generateReviewReport', 'inspectReviewFindingOfMark'];
const ONLY_ANALYSIS_ACTIONS = `Array.from(card.querySelectorAll('button')).every((button)=>button.closest('.task-launch-bar')!==null||${JSON.stringify(ANALYSIS_ACTIONS)}.includes(button.dataset.analysisAction))`;
/** The 分析 destination's own persistent actions, in the order it builds them (#406, V2-UX-LAYER-005). */
/** ②A's tabs in the specification's order (editor-surfaces §3); 自定义 since Issue #922 (slice 7f; ADR 0090 item 4). */
const ANALYSIS_TAB_LABELS = ['梗概', '人物与名称', '事件', '关系', '设定', '各章', '自定义', '历史与更新'];
/** The four sentences' headings in the order V2-UX-ANALYSIS-025 fixes. */
const ANALYSIS_SENTENCE_HEADINGS = ['覆盖范围', '全书综合', '与当前稿件', '可信程度'];
const ASSURANCE_STATEMENT = '仅为模型输出的结构化归纳；不构成事实判定、编辑评审或稿件变更。';
/**
 * The reducer stages in the order the Run performs them. Synchronized delta (#274): the model-driven
 * `cross-unit-reduction` sits between the deterministic contradiction pass it post-filters and the
 * synthesis it precedes. Synchronized delta (#275): `assurance-sampling` closes the list, because the
 * sample is drawn over what the reduction and the synthesis already produced.
 */
const REDUCER_STAGES = ['unit-validation', 'section-reduction', 'contradiction-continuity', 'cross-unit-reduction', 'book-synthesis', 'assurance-sampling'];
/**
 * Synchronized delta (#275): every Run of this Journey performs exactly one assurance sampling turn.
 * Both cross-unit findings are anchored in unit 1 — a finding's anchor is its first side's unit — and
 * exact `sample1` is one structural section, so the sample is one stratum drawn to one turn.
 */
const SAMPLING_TURNS = 1;

/**
 * The service's canonical JSON form and its digest, restated here on purpose. The Journey recomputes
 * the sample's seed from what the revision itself discloses — its manifest digest and its own findings
 * — rather than from the product's own function, which is the only way the assertion means anything.
 */
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256Hex(text) {
  return createHash('sha256').update(text).digest('hex');
}
/** The four typed cross-unit finding kinds; this fixture reports the two the deterministic pass cannot reach. */
const CROSS_UNIT_FINDING_KINDS = ['contradiction', 'continuity-break', 'alias-identity-divergence', 'chronology-conflict'];
/**
 * The Decision Layer's label for every conflict kind this fixture reports, keyed by the reducer token the
 * record keeps. Synchronized delta with Issue #417: ②A no longer lists the conflicts; these are the words
 * a lead 批注 of 审阅's 情节逻辑与前后一致 names its kind in (`【线索 · <label>】`), for the 审阅 stages.
 */
const CONFLICT_KIND_LABELS = {
  'unit-reported': '单元内报告',
  'alias-collision': '别名冲突',
  'entity-kind-divergence': '实体类别分歧',
  'setting-claim-divergence': '设定声明分歧',
};
const FIXTURES_ROOT = resolve(ROOT, 'tests', 'fixtures', 'model');
const FIXTURE_IDENTITY = 'sample1-baseline-one-unit-failure';
const FIXTURE_BASE_IDENTITY = 'sample1-baseline-happy';
/** The Issue #48 variant: unit 5's first attempt answers a transient PROVIDER_ERROR 503; layered over the one-unit-failure fixture. */
const RETRY_FIXTURE_IDENTITY = 'sample1-baseline-transient-retry';
// The authored review fixture (Issue #417) layers over the transient-retry fixture: one launch answers
// every request the earlier stages froze and the review categories' requests over the manuscript as this
// Journey leaves it — all three of its edits in the first block (#1084: the v2 controls fixture keys that state, pinned by
// tests/service/review-runs.test.ts).
const REVIEW_FIXTURE_IDENTITY = 'sample1-review-cross-chapter-controls';
// Issue #901: contract /2 at 标准核查, layered on sample1-factual-authored; provider-free, nothing fetched.
const FACTUAL_FIXTURE_IDENTITY = 'sample1-factual-verified';
// Issue #922 (slice 7f): one synthetic 自定义分析维度 on a fresh sample1 Book, layered on sample1-baseline-happy; provider-free.
const CUSTOM_FIXTURE_IDENTITY = 'sample1-custom-analysis-authored';
const CUSTOM_DIMENSION_TITLE = '单元开篇';
const CUSTOM_DIMENSION_TEMPLATE = '{本单元}是从哪个场景或事件开始写的？用一两句话概括开篇写了什么，并引用最能说明这一点的一句原文。';
const RECORDED_FIXTURE_IDENTITY = 'sample1-recorded-v41-baseline';
/** The reviewed recorded range recomputation of units 1 and 2 under the current contracts (Issue #826). */
const RECORDED_RANGE_FIXTURE_IDENTITY = 'sample1-recorded-v41-range';
/** The material fields of the Plan Boundary Split, in the order the canonical envelope lists them. */
const PLAN_MATERIAL_FIELDS = [
  'providerBinding.providerId', 'providerBinding.modelId', 'providerBinding.adapterRevision', 'providerBinding.configurationRevision', 'providerBinding.credentialReference',
  'artifactPin.identity', 'artifactPin.version', 'artifactPin.nativeCarrierSha256', 'artifactPin.sidecarRevision', 'artifactPin.sidecarSha256',
  'selectedRange', 'predecessorRevision', 'runBudgetCeiling', 'outboundDataCategory', 'expectedOutcome',
  'selectedPolicyIdentity', 'localFixtureProfile',
];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;
const DEBUG_SELECTORS = new Set(['DEBUG', 'DEBUG_FILE', 'PWDEBUG', 'PWDEBUGIMPL']);
const BROWSER_CLOSE_TIMEOUT_MS = 25_000;
const BROWSER_CLOSE_TIMEOUT = journeyCheckFailure('J-04', 'browser-close-timeout');
let location = 'entry';
let runnerLifecycleIncomplete = false;

function at(next) {
  location = next;
  if (localDebugEnabled()) recordDebugDetail('J-04', `at ${next}`);
}
function requireJourney(condition, name, detail) {
  if (condition) return;
  const error = journeyCheckFailure('J-04', name);
  if (detail !== undefined) error.detail = detail;
  throw error;
}
function inside(parent, child) {
  const relation = relative(parent, child);
  return relation === '' || (!relation.startsWith(`..${sep}`) && relation !== '..' && !isAbsolute(relation));
}

function parseJourney() {
  const args = process.argv.slice(2);
  if (args[0] === '--') args.shift();
  requireJourney(args.length === 2 && args[0] === '--journey' && args[1] === 'J-04', 'cli');
  requireJourney(process.versions.node === '24.18.1', 'node-runtime');
  requireJourney(
    (platform() === 'win32' && arch() === 'x64' && Number(release().split('.')[2]) >= 26_100) ||
      (platform() === 'darwin' && arch() === 'arm64' && Number(release().split('.')[0]) >= 24),
    'host-runtime',
  );
  requireJourney(localDebugEnabled() || !Object.keys(process.env).some((name) => DEBUG_SELECTORS.has(name.toUpperCase())), 'debug-environment');
}

function productEnvironment(executable) {
  const selected = { AI7_E2E_JOURNEY: 'J-04' };
  if (process.env.AI7_E2E_WINDOW !== undefined) selected.AI7_E2E_WINDOW = process.env.AI7_E2E_WINDOW;
  const names = process.platform === 'win32'
    ? ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT', 'ComSpec', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE']
    : ['HOME', 'TMPDIR', 'LANG', 'LC_ALL'];
  for (const name of names) if (process.env[name] !== undefined) selected[name] = process.env[name];
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
    requireJourney(systemRoot && isAbsolute(systemRoot), 'product-environment');
    selected.PATH = [dirname(executable), resolve(systemRoot, 'System32'), resolve(systemRoot)].join(delimiter);
  } else selected.PATH = [dirname(executable), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter);
  return selected;
}

async function digestFile(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

/** The product pins the resolved fixture as sha256 over its lineage lines, leaf first; recompute it from the tracked files. */
async function expectedFixtureDigest(identities = [FIXTURE_IDENTITY, FIXTURE_BASE_IDENTITY]) {
  const line = async (identity) => `${identity}:${await digestFile(resolve(FIXTURES_ROOT, `${identity}.json`))}`;
  const lineage = [];
  for (const identity of identities) lineage.push(await line(identity));
  return createHash('sha256').update(lineage.join('\n'), 'utf8').digest('hex');
}

async function awaitFixedOperation(operation, timeoutMs, timeoutError) {
  operation.catch(() => undefined);
  let timeout;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(timeoutError), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

async function createLoopbackSentinel() {
  let observedRequests = 0;
  let runtimeFault = false;
  let closed = false;
  const server = createServer((_request, response) => {
    observedRequests += 1;
    response.writeHead(204);
    response.end();
  });
  server.on('error', () => { runtimeFault = true; });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', () => rejectListen(journeyCheckFailure('J-04', 'loopback-listen')));
    server.listen(0, '127.0.0.1', resolveListen);
  });
  server.unref();
  return {
    healthy: () => server.listening && !runtimeFault,
    observedRequests: () => observedRequests,
    close: async () => {
      if (closed) return;
      closed = true;
      await new Promise((resolveClose, rejectClose) => server.close((error) => error ? rejectClose(error) : resolveClose()));
    },
  };
}

async function createRendererManager(browser) {
  const guard = (request) => settleOnBrowserDisconnect(browser, request);
  const root = await guard(browser.newBrowserCDPSession());
  const renderers = new Map();
  const pending = new Map();
  let nextId = 1;
  root.on('Target.receivedMessageFromTarget', ({ sessionId, message }) => {
    let response;
    try { response = JSON.parse(message); } catch { return; }
    if (typeof response.id !== 'number') return;
    const key = `${sessionId}:${response.id}`;
    const completion = pending.get(key);
    if (!completion) return;
    pending.delete(key);
    if (response.error) completion.reject(journeyCheckFailure('J-04', 'renderer-cdp-response'));
    else completion.resolve(response.result);
  });
  const attach = async (target) => {
    if (renderers.has(target.targetId)) return renderers.get(target.targetId);
    const { sessionId } = await guard(root.send('Target.attachToTarget', { targetId: target.targetId, flatten: false }));
    const send = async (method, params = {}) => {
      const id = nextId++;
      const key = `${sessionId}:${id}`;
      const response = new Promise((resolveResponse, rejectResponse) => {
        const timeout = setTimeout(() => {
          pending.delete(key);
          rejectResponse(journeyCheckFailure('J-04', 'renderer-cdp-timeout'));
        }, 60_000);
        timeout.unref();
        pending.set(key, {
          resolve: (value) => { clearTimeout(timeout); resolveResponse(value); },
          reject: (error) => { clearTimeout(timeout); rejectResponse(error); },
        });
      });
      await guard(root.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }));
      return response;
    };
    const renderer = {
      send,
      evaluate: async (expression) => {
        const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        requireJourney(!response.exceptionDetails, `renderer-evaluate-${location}`);
        return response.result.value;
      },
    };
    renderers.set(target.targetId, renderer);
    await send('Runtime.enable');
    return renderer;
  };
  return async () => {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const targets = (await guard(root.send('Target.getTargets'))).targetInfos.filter((item) => item.type === 'page');
      const current = await Promise.all(targets.map(attach));
      if (current.length === 1) return current[0];
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
    throw journeyCheckFailure('J-04', 'renderer-window');
  };
}

/** #988: wire summaries keep their digest; exact membership is fetched through the bounded read op. */
async function readBaseline(renderer, revisionId = null) {
  const projection = await renderer.evaluate(`window.ai7.inspectBaselineAnalysis(${revisionId === null ? '' : JSON.stringify({ revisionId })})`);
  if (projection.coverageManifest !== null) {
    const units = [];
    let afterOrdinal = 0;
    do {
      const page = await renderer.evaluate(`window.ai7.getCoverageManifestUnits(${JSON.stringify({ taskIntentId: projection.taskIntent.taskIntentId, afterOrdinal })})`);
      requireJourney(page.manifestDigest === projection.coverageManifest.digest && page.units.length > 0, 'coverage-manifest-page');
      units.push(...page.units);
      afterOrdinal = page.next;
    } while (afterOrdinal !== null);
    projection.coverageManifest = { ...projection.coverageManifest, units };
    const { digest, ...body } = projection.coverageManifest;
    requireJourney(sha256Hex(canonicalJson(body)) === digest, 'coverage-manifest-page-digest');
  }
  for (const key of ['resultSetRevision', 'inspectedRevision']) {
    const revision = projection[key];
    if (revision?.overviewPage === undefined || revision.synthesis !== undefined) continue;
    const chunks = [];
    let cursor = 0;
    do {
      const page = await renderer.evaluate(`window.ai7.getAnalysisRevisionOverview(${JSON.stringify({ revisionId: revision.revisionId, afterIndex: cursor })})`);
      requireJourney(page.revisionId === revision.revisionId && (page.next === null || page.next > cursor), 'analysis-overview-page');
      chunks.push(page.text);
      cursor = page.next;
    } while (cursor !== null && chunks.length < revision.overviewPage.chunkCount);
    const text = chunks.join('');
    requireJourney(cursor === null && chunks.length === revision.overviewPage.chunkCount && [...text].length === revision.overviewPage.totalLength &&
      sha256Hex(text) === revision.overviewPage.sha256, 'analysis-overview-digest');
    projection[key] = { ...revision, ...JSON.parse(text) };
  }
  return projection;
}

/** Read-only custody evidence for a real paused Run; no public projection exposes individual in-progress checkpoints. */
function pausedCheckpointRows(dataRoot, runRecordId) {
  const database = new DatabaseSync(resolve(dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try {
    const rows = database.prepare('SELECT unit_ordinal, canonical_json, sha256 FROM analysis_unit_checkpoints WHERE run_record_id = ? ORDER BY unit_ordinal').all(runRecordId);
    requireJourney(rows.every((row) => sha256Hex(row.canonical_json) === row.sha256), 'recorded-paused-checkpoint-digests');
    return rows;
  } finally { database.close(); }
}

const pausedHistoricalFacts = (projection) => ({ run: projection.run, taskIntent: projection.taskIntent,
  checkpoint: projection.checkpoint, planEnvelope: projection.planEnvelope, executionPlan: projection.executionPlan,
  history: projection.history, resultSetRevision: projection.resultSetRevision, taskOutcome: projection.taskOutcome });

async function assertRenderer(renderer, expression, name) {
  requireJourney(await renderer.evaluate(`Promise.resolve(${expression}).then((value)=>Boolean(value))`), name);
}

/**
 * Synchronized delta (#406): the analysis is its own destination under the manuscript's 资料与记录
 * group (editor-surfaces §3); 工作概览 no longer hosts the card, it names the analysis in one line.
 */
async function openAnalysisDestination(renderer, name) {
  await sidebarNavigate(renderer, SIDEBAR.section('analysis'), name);
  await waitFor(renderer, `document.querySelector('[data-screen="book-analysis"] .book-analysis .baseline-analysis-card')`, `${name}-destination`);
}

// Opening the drawer also animates the page's reserved space (Issue #1664).
async function waitForOfflineDrawerSettled(renderer, name) {
  await waitFor(renderer, `new Promise(resolve => {
    let previous;
    const frame = () => {
      const drawer=document.querySelector('#task-drawer');
      const tab=document.querySelector('.baseline-analysis-card [data-analysis-tab="history"]');
      if(!drawer || !tab){resolve(false);return;}
      const owners=[drawer,document.body];
      const animating=owners.some(node=>node.getAnimations().some(animation=>animation.playState!=='finished'));
      const rectangle=JSON.stringify([...owners,tab].map(node=>{
        const r=node.getBoundingClientRect();return [r.x,r.y,r.width,r.height];
      }));
      if(!animating && rectangle===previous){resolve(true);return;}
      if(previous!==undefined || animating){resolve(false);return;}
      previous=rectangle;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  })`, name);
}

async function assertOfflineControlReachable(renderer, selector, name) {
  try {
    await assertRenderer(renderer, `(() => {
    const control=document.querySelector(${JSON.stringify(selector)});
    if(!control)return false;
    const r=control.getBoundingClientRect();
    if(r.width<=0||r.height<=0||r.left<0||r.right>innerWidth||r.top<0||r.bottom>innerHeight)return false;
    for(let parent=control.parentElement;parent;parent=parent.parentElement){
      const style=getComputedStyle(parent),box=parent.getBoundingClientRect();
      if(/auto|scroll|hidden|clip/.test(style.overflowX)&&(r.left<box.left||r.right>box.right))return false;
      if(/auto|scroll|hidden|clip/.test(style.overflowY)&&(r.top<box.top||r.bottom>box.bottom))return false;
    }
    return control.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    })()`, name);
  } catch (error) {
    Object.defineProperty(error, 'pointerFailure', { value: await capturePointerFailure(renderer, selector, { includeTargetAncestors: true }) });
    throw error;
  }
}

// The history panel is longer than the window. Reach its controls with real wheel
// input before asserting visibility; pointerClick's scripted scroll is not evidence.
async function scrollToOfflineControl(renderer, selector, name) {
  for (let step=0;step<24;step++) {
    const wheel=await renderer.evaluate(`(() => {
      const control=document.querySelector(${JSON.stringify(selector)});
      if(!control)return null;
      const r=control.getBoundingClientRect();
      if(r.top>=0&&r.bottom<=innerHeight)return null;
      const page=document.querySelector('#screen').getBoundingClientRect();
      return {x:Math.max(1,Math.min(innerWidth-1,page.left+Math.min(80,page.width/2))),
        y:innerHeight/2,deltaY:Math.max(-500,Math.min(500,r.top+r.height/2-innerHeight/2))};
    })()`);
    if(wheel===null)break;
    await renderer.send('Input.dispatchMouseEvent', {type:'mouseWheel',deltaX:0,...wheel});
    await renderer.evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
  }
  await assertOfflineControlReachable(renderer, selector, name);
}

/**
 * Each ordinary update opens the execution chooser and starts from its bar. Its optional estimate is read-only;
 * after launch the frozen plan remains readable. Quick starts retain the Default Execution Rule owner.
 */
async function startUpdate(renderer, mode, label, name, launch = true, settleOfflineDrawer = false) {
  void label;
  // The previous Run's 查看结果 window may have opened over the page when it finished; the editor closes it first.
  if (await renderer.evaluate(`!!document.querySelector('.task-result-window')`)) {
    if (settleOfflineDrawer) await assertOfflineControlReachable(renderer, '.task-result-window [data-task-result-action="close"]', `${name}-result-close-reachable`);
    await pointerClick(renderer, waitFor, '.task-result-window [data-task-result-action="close"]', `${name}-result-close`);
  }
  if (settleOfflineDrawer) await waitForOfflineDrawerSettled(renderer, `${name}-drawer-settled`);
  // Below 1120 px the Task Drawer overlays the page: when it covers the history tab, the editor closes it first.
  const tabCovered = `(() => { const tab=document.querySelector('.baseline-analysis-card [data-analysis-tab="history"]'); if(!tab)return false; ${settleOfflineDrawer ? '' : "tab.scrollIntoView({block:'center',behavior:'instant'});"} const r=tab.getBoundingClientRect(); return !tab.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)) && !!document.querySelector('#task-drawer:not([hidden])')?.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)); })()`;
  if (await renderer.evaluate(tabCovered)) {
    // Only the overlay form is closed away: a docked drawer (the page made room for it) over the tab is a defect of the page.
    requireJourney(await renderer.evaluate(`Number.parseFloat(getComputedStyle(document.body).paddingRight)===0`) === true, `${name}-docked-drawer-covers-tab`);
    if (settleOfflineDrawer) await assertOfflineControlReachable(renderer, '#task-drawer [data-task-drawer-control="close"]', `${name}-drawer-close-reachable`);
    await pointerClick(renderer, waitFor, '#task-drawer [data-task-drawer-control="close"]', `${name}-drawer-close`);
    await waitFor(renderer, `document.querySelector('#task-drawer')?.hidden===true`, `${name}-drawer-closed`);
  }
  if (settleOfflineDrawer) {
    await waitForOfflineDrawerSettled(renderer, `${name}-page-settled`);
    await assertOfflineControlReachable(renderer, '.baseline-analysis-card [data-analysis-tab="history"]', `${name}-history-tab-reachable`);
  }
  await pointerClick(renderer, waitFor, '.baseline-analysis-card [data-analysis-tab="history"]', `${name}-history-tab`);
  const choice = `.baseline-analysis-card [data-analysis-action="${mode}"]`;
  await waitFor(renderer, `document.querySelector(${JSON.stringify(choice)})?.disabled===false`, `${name}-selected-plan-ready`);
  if (settleOfflineDrawer) await scrollToOfflineControl(renderer, choice, `${name}-mode-reachable`);
  await pointerClick(renderer, waitFor, choice, `${name}-mode`);
  if (settleOfflineDrawer) {
    await waitForOfflineDrawerSettled(renderer, `${name}-launch-drawer-settled`);
    await scrollToOfflineControl(renderer, '.analysis-update-controls .task-launch-estimate > summary', `${name}-plan-reachable`);
  }
  await pointerClick(renderer, waitFor, '.analysis-update-controls .task-launch-estimate > summary', `${name}-plan`);
  if (!launch) return;
  await launchTaskFromBar(renderer, waitFor, name);
  await reviewAction(renderer, '#task-drawer [data-task-drawer-control="mode-full"]', `${name}-read-full-plan`);
}

/**
 * 快速开始 from ②A (Issue #421, plan slice S75): the mode's own button opens its two ways to begin, and the quick start
 * — offered because the Book has a 默认执行规则 for the mode in force — prepares the Task exactly as 先看计划 does and
 * starts it under the rule, or stops at its plan with the reason.
 */
async function quickStart(renderer, mode, label, ruleName, name) {
  await assertRenderer(renderer, `(() => { const card=document.querySelector('.baseline-analysis-card'); const tab=card?.querySelector('[role="tab"][data-analysis-tab="history"]'); if(!(tab instanceof HTMLButtonElement))return false; tab.click(); return tab.getAttribute('aria-selected')==='true' && !card.querySelector('[data-analysis-panel="history"]').hidden; })()`, `${name}-history-tab`);
  void label;
  await assertRenderer(renderer, `(() => {
    const block=document.querySelector('.baseline-analysis-card [data-update-action=${JSON.stringify(mode)}]');
    const quick=block?.querySelector('.analysis-actions [data-analysis-action=${JSON.stringify(`quick-${mode}`)}]');
    if(!(quick instanceof HTMLButtonElement)||quick.disabled) return false;
    const note=document.getElementById(quick.getAttribute('aria-describedby')??'');
    if(!quick.dataset.ruleVersionId) return false;
    quick.click();
    return true;
  })()`, name);
}

/** 设为快速开始默认's section of 完整, as an editor reads it: the rule named beside it, the action, and what the rule binds. */
async function readDefaultRule(renderer) {
  return renderer.evaluate(`(() => {
    const section=document.querySelector('#task-drawer [data-task-plan-default-rule]');
    if(!(section instanceof HTMLElement))return null;
    const action=section.querySelector('[data-task-drawer-control="default-rule"]');
    const described=action?.getAttribute('aria-describedby')??null;
    const confirm=section.querySelector('details.task-plan-default-rule-detail');
    return {
      offered:section.dataset.taskPlanDefaultRule, current:section.querySelector('.task-plan-default-rule-current')?.textContent??null,
      currentState:section.querySelector('.task-plan-default-rule-current')?.dataset.defaultRuleState??null,
      action:action===null?null:{ text:action.textContent, disabled:action.disabled, expanded:action.getAttribute('aria-expanded'), reason:described===null?null:(document.getElementById(described)?.textContent??null) },
      confirm:confirm===null?null:{
        hidden:!confirm.open, heading:confirm.querySelector('summary')?.textContent, lead:confirm.querySelector(':scope > p')?.textContent,
        binds:Object.fromEntries(Array.from(confirm.querySelectorAll('[data-default-rule-bind]')).map((node)=>[node.dataset.defaultRuleBind,node.textContent])),
        buttons:Array.from(confirm.querySelectorAll('button')).map((node)=>node.dataset.taskDrawerControl+':'+node.textContent),
      },
    };
  })()`);
}

/**
 * Reach 审阅 the way an editor does from the manuscript: the 工作 group's entry (Issue #417,
 * editor-surfaces §0.3 — 审阅 is 工作, not 资料与记录). The destination answers with its card once the
 * workspace has been read.
 */
async function openReviewDestination(renderer, name) {
  await sidebarNavigate(renderer, SIDEBAR.section('review'), `${name}-entry`);
  await waitFor(renderer, `document.querySelector('[data-screen="book-review"] .book-review .review-workspace-card')`, `${name}-card`);
}

/** Press one 审阅 action by its data attribute, refusing one that is missing or disabled. */
async function reviewAction(renderer, selector, name) {
  await assertRenderer(renderer, `(() => { const button=document.querySelector(${JSON.stringify(selector)}); if(!(button instanceof HTMLButtonElement)||button.disabled)return false; const more=button.closest('details.editorial-mark-more'); if(more&&!more.open)more.querySelector('summary').click(); button.click(); return true; })()`, name);
}

/**
 * Issue #1683: a control a stage names is brought into view by real wheel input only, then required inside the window and topmost
 * at its centre — read before the press, with no scripted scroll — and pressed by a real pointer. Each read waits two frames.
 */
function measureControl(node) {
  if (!node) return null;
  const r = node.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  let inside = r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  for (let parent = node.parentElement; inside && parent && parent !== document.scrollingElement; parent = parent.parentElement) {
    const style = getComputedStyle(parent), bounds = parent.getBoundingClientRect();
    const left = bounds.left + parent.clientLeft, top = bounds.top + parent.clientTop;
    if (style.overflowX !== 'visible') inside &&= r.left >= left && r.right <= left + parent.clientWidth;
    if (style.overflowY !== 'visible') inside &&= r.top >= top && r.bottom <= top + parent.clientHeight;
  }
  return { x, y, top: r.top, left: r.left, width: innerWidth, height: innerHeight, inside: inside && node.contains(document.elementFromPoint(x, y)) };
}
const controlInWindow = (selector) => `new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve((${measureControl})(document.querySelector(${JSON.stringify(selector)}))))))`;
async function wheelIntoWindow(renderer, selector, name) {
  for (let move = 0; move < 16; move += 1) {
    const state = await renderer.evaluate(controlInWindow(selector));
    requireJourney(state !== null, `${name}-present`);
    if (state.inside) return state;
    const deltaY = Math.round(state.y - state.height / 2);
    await renderer.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(Math.min(state.width - 8, Math.max(8, state.x))), y: Math.round(state.height / 2), deltaX: 0, deltaY: deltaY === 0 ? 1 : deltaY });
  }
  requireJourney(false, `${name}-in-window`);
}
async function pressInWindow(renderer, selector, name) {
  const { x, y } = await wheelIntoWindow(renderer, selector, name);
  const point = { x, y, button: 'left', clickCount: 1 };
  await renderer.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, buttons: 1 });
  await renderer.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, buttons: 0 });
}
/** Between a source row and its category, the one element that draws a border or its own background (Issue #1683 item 7). */
const SOURCE_ROW_FRAMES = `((row) => {const framed=(node)=>{const s=getComputedStyle(node);
  const transparent=(color)=>color==='transparent'||color.startsWith('rgba(')&&parseFloat(color.slice(color.lastIndexOf(',')+1))===0;
  const border=['Top','Right','Bottom','Left'].some(side=>parseFloat(s['border'+side+'Width'])>0&&s['border'+side+'Style']!=='none'&&!transparent(s['border'+side+'Color']));
  return border||!transparent(s.backgroundColor)||s.backgroundImage!=='none';};
  const ancestors=[];for(let node=row.parentElement;node&&!node.matches('section.review-group');node=node.parentElement)if(framed(node))ancestors.push(node.className);
  return {row:framed(row),ancestors};})`;

async function openMarkMore(renderer, markId, name) {
  await waitFor(renderer, `document.querySelector('[data-mark-card="'+CSS.escape(${JSON.stringify(markId)})+'"] .editorial-mark-more')`, `${name}-ready`, 30_000);
  await assertRenderer(renderer, `(() => { const more=document.querySelector('[data-mark-card="'+CSS.escape(${JSON.stringify(markId)})+'"] .editorial-mark-more'); if(!(more instanceof HTMLDetailsElement))return false; if(!more.open)more.querySelector('summary').click(); return more.open; })()`, name);
}

/**
 * The Task Drawer as an editor reads it (Issue #418, S72): its state, the goal block, the rows of 精简 or
 * the sections of 完整, the two columns, a changed plan's diff, every exact identity of 查看技术详情 by
 * its key, and the mode this renderer remembers. Since Issue #420 (S74a) it also reads the authorization
 * bar in the footer: its state, summary, statement, note and status, and each action with whether it is
 * available and, when it is not, the reason it names.
 */
async function readDrawer(renderer) {
  return renderer.evaluate(`(() => {
    const drawer=document.querySelector('#task-drawer');
    if(!(drawer instanceof HTMLElement))return null;
    const pairs=(selector,key)=>Object.fromEntries(Array.from((selector.includes('technical') ? document : drawer).querySelectorAll(selector)).map((node)=>[node.dataset[key],node.textContent]));
    const texts=(selector)=>Array.from(drawer.querySelectorAll(selector)).map((node)=>node.textContent);
    const pill=drawer.querySelector('.task-drawer-pill');
    const drift=drawer.querySelector('[data-task-plan-drift]');
    let stored;
    try { stored=localStorage.getItem('ai7.taskDrawer.mode'); } catch { stored='unavailable'; }
    return {
      hidden:drawer.hidden, kind:drawer.dataset.taskPlanKind, ref:drawer.dataset.taskPlanRef, state:drawer.dataset.taskPlanState,
      version:drawer.dataset.taskPlanVersion??null, mode:drawer.dataset.taskDrawerMode, stored, pill:pill?.textContent,
      sentence:drawer.querySelector('.task-plan-sentence-text')?.textContent,
      chips:pairs('[data-task-plan-chip]','taskPlanChip'), saved:drawer.querySelector('.task-plan-saved')?.textContent??null,
      drift:drift===null?null:{
        kind:drift.dataset.taskPlanDrift, heading:drift.querySelector('h3')?.textContent,
        text:Array.from(drift.querySelectorAll(':scope > p')).map((node)=>node.textContent),
        rows:Array.from(drift.querySelectorAll('tr[data-drift-field]')).map((row)=>[row.dataset.driftField,row.dataset.driftMateriality,...Array.from(row.cells).map((cell)=>cell.textContent)]),
        tableHidden:drift.querySelector('table')?.hidden??null,
      },
      rows:pairs('[data-task-plan-row]','taskPlanRow'), terms:pairs('[data-task-plan-term]','taskPlanTerm'),
      references:texts('[data-task-plan-term="允许参考"] li'), sections:texts('[data-task-plan-section] > h3'),
      steps:Array.from(drawer.querySelectorAll('.task-plan-steps > li')).map((item)=>item.querySelector('.task-plan-step')?.textContent+' '+item.querySelector('.task-plan-step-result')?.textContent),
      participation:texts('.task-plan-participation > li'), outcomes:texts('[data-task-plan-term="可能产生"] li'), notDo:texts('.task-plan-not-do > li'),
      columns:Array.from(drawer.querySelectorAll('.task-plan-boundary h4'), (node) => node.firstChild?.textContent ?? ''), adaptable:texts('[data-task-plan-boundary="adaptable"] li'), askFirst:texts('[data-task-plan-boundary="ask-first"] li'),
      technical:pairs('[data-task-plan-technical]','taskPlanTechnical'), footer:drawer.querySelector('.task-drawer-footer')?.textContent,
      actions:drawer.querySelectorAll('[data-analysis-action], [data-review-action], [data-task-authorization-action]').length,
      bar:(() => {
        const bar=drawer.querySelector('.task-drawer-bar');
        if(!(bar instanceof HTMLElement)||bar.hidden)return null;
        const text=(selector)=>bar.querySelector(selector)?.textContent??null;
        return {
          state:bar.dataset.taskBar, start:drawer.dataset.taskPlanStart??null,
          summary:text('.task-bar-summary'), statement:text('.task-bar-statement'), note:text('.task-bar-note'),
          status:text('.task-bar-status'), refusal:text('.task-bar-refusal'),
          actions:Array.from(bar.querySelectorAll('button[data-task-drawer-control]')).map((node)=>{
            const described=node.getAttribute('aria-describedby');
            return { name:node.dataset.taskDrawerControl, text:node.getAttribute('aria-label')??node.textContent, disabled:node.disabled, reason:described===null?null:(document.getElementById(described)?.textContent??null) };
          }),
        };
      })(),
    };
  })()`);
}

/** The bar's actions by name, text and availability, as `readDrawer` reads them. */
function barActions(drawer) {
  return (drawer?.bar?.actions ?? []).map((action) => `${action.name}:${action.text}:${action.disabled ? 'disabled' : 'enabled'}`).join('|');
}

/**
 * The editable plan as the editor reads it (Issue #419, S73): each step and adaptation with whether it is left out,
 * its 你改的 mark, and the control beside it — `remove`, named for what it does, or `restore` — with the notes that say
 * what takes no edit and the line that records the last edit.
 */
async function readEditable(renderer) {
  return renderer.evaluate(`(() => {
    const drawer=document.querySelector('#task-drawer');
    if(!(drawer instanceof HTMLElement))return null;
    const items=Array.from(drawer.querySelectorAll('[data-task-plan-item]')).map((item)=>{
      const control=item.querySelector('[data-task-plan-edit]');
      return { id:item.dataset.taskPlanItem, removed:item.classList.contains('task-plan-item-removed'), tag:item.querySelector('.task-plan-edit-tag')?.textContent??null,
        control:control?.dataset.taskPlanEdit??null, name:control===null?null:(control.getAttribute('aria-label')??control.textContent) };
    });
    return { items, notes:Array.from(drawer.querySelectorAll('.task-plan-edit-note')).map((note)=>note.textContent), record:drawer.querySelector('.task-plan-edit-record')?.textContent??null };
  })()`);
}

/** Tab and Enter as a keyboard sends them (J-14): only a key that carries its text activates the focused control. */
async function pressTab(renderer) {
  const tab = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 };
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...tab });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...tab });
}
async function pressEnter(renderer) {
  const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...enter, text: '\r', unmodifiedText: '\r' });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
}

/** One key as a keyboard sends it (J-14). */
async function pressKey(renderer, key, windowsVirtualKeyCode) {
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode });
}

/**
 * 新建审阅's body at the window's own size (Issue #1679): each category is one line high (at most one line of its text plus its own
 * padding and border), and the switch, 事实核查 and 开始审阅 are on screen with the body unscrolled. Run in the page.
 */
function reviewFormGeometry() {
  const sheet = document.querySelector('dialog.review-sheet'), body = sheet.querySelector('.sheet-body'), view = body.getBoundingClientRect();
  const rect = (node) => node?.getBoundingClientRect() ?? null;
  const inBody = (node) => { const r = rect(node); return r !== null && r.width > 0 && r.height > 0 && r.top >= view.top - 0.5 && r.bottom <= view.bottom + 0.5 && r.left >= view.left - 0.5 && r.right <= view.right + 0.5; };
  const inWindow = (node) => { const r = rect(node); return r !== null && r.width > 0 && r.height > 0 && r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; };
  const rows = Array.from(sheet.querySelectorAll('[data-review-category-option]')).filter((row) => row.getClientRects().length > 0).map((row) => {
    const style = getComputedStyle(row), extra = ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth'].reduce((sum, key) => sum + parseFloat(style[key]), 0);
    const checkbox = row.querySelector('input'), boxStyle = getComputedStyle(checkbox);
    const boxHeight = checkbox.getBoundingClientRect().height + parseFloat(boxStyle.marginTop) + parseFloat(boxStyle.marginBottom);
    const lines = Array.from(row.querySelectorAll('.review-category-name,.review-category-reason,.review-category-basis,.review-category-calls')).filter(node => node.getClientRects().length).map(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const fragments = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
      const wraps = Math.max(...fragments.map(rect => rect.top)) >= Math.min(...fragments.map(rect => rect.bottom));
      const probe = document.createElement('span');
      probe.style.cssText = 'position:absolute;visibility:hidden;display:block;width:max-content;white-space:nowrap;font:inherit;line-height:inherit';
      probe.textContent = node.textContent;
      node.append(probe);
      const height = probe.getBoundingClientRect().height;
      probe.remove();
      return { height, wraps };
    });
    const lineHeight = Math.max(...lines.map(line => line.height));
    return { id: row.dataset.reviewCategoryOption, height: row.getBoundingClientRect().height, boxHeight, lineHeight, extra,
      limit: Math.max(boxHeight, lineHeight) + extra, wraps: lines.some(line => line.wraps) };
  });
  const switchBox = sheet.querySelector('input[name="review-category"][value="local-text-check"]');
  return { width: innerWidth, height: innerHeight, scrollTop: body.scrollTop, scrollHeight: body.scrollHeight, clientHeight: body.clientHeight, rows: rows.length,
    oneLine: rows.every((row) => !row.wraps && row.height <= row.limit + 1), firstRow: rows[0], tall: rows.filter((row) => row.wraps || row.height > row.limit + 1), switchIn: inBody(switchBox) && inBody(switchBox?.closest('label')),
    factualIn: inBody(sheet.querySelector('[data-review-category-option="factual-review"]')), startIn: inWindow(sheet.querySelector('[data-review-action="start"]')),
    wholeIn: inBody(sheet.querySelector('[data-review-scope-option="whole"]')) };
}


/** Wait for the drawer to show one Task's plan in one state, then read it. */
/**
 * What a range plan reads again, as the plan names it (Issue #423 review, P2-1): each recomputed reading range from the
 * paragraphs it repeats as context, merged where they meet.
 */
function readSpansLabel(reusePlan, manifest) {
  const spans = reusePlan.units.filter((unit) => unit.disposition === 'recomputed').map((unit) => {
    const range = manifest.units.find((entry) => entry.ordinal === unit.unitOrdinal);
    const overlap = range?.overlapBlockIds.length ?? 0;
    return [Math.max(1, range.startPosition - overlap), range.endPosition];
  }).sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  const merged = [];
  for (const [start, end] of spans) {
    const last = merged.at(-1);
    if (last !== undefined && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return `段落 ${merged.map(([start, end]) => start === end ? `${start}` : `${start}–${end}`).join('、')}`;
}

async function drawerShowing(renderer, ref, state, name) {
  await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanRef===${JSON.stringify(ref)} && document.querySelector('#task-drawer')?.dataset.taskPlanState===${JSON.stringify(state)}`, name);
  return readDrawer(renderer);
}

/** A count with its thousands grouped, as the drawer writes it. */
function groupedCount(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/gu, ',');
}

/** One reuse plan as 查看技术详情 names it: the digest, then every unit's disposition and reason. */
function reusePlanReading(digest, plan) {
  return `${digest} · ${plan.units.map((unit) => `单元 ${unit.unitOrdinal} ${unit.disposition}（${unit.reason}）`).join('；')}`;
}

function predecessorUnitsReading(plan) {
  return plan.predecessorUnits.map((unit) => `单元 ${unit.unitOrdinal} ${unit.disposition}`).join('；');
}

/** The editor's words for the one adaptation class the analysis envelopes declare, and the three locked groups. */
const SAFE_RETRY_ADAPTATION = '模型服务暂时出错时，同一个阅读范围安全地再试一次';
const LOCKED_BOUNDARY = ['固定要做的事、处理范围、参考范围与所用工序', '固定模型服务、发送内容类别、预算上限', '固定结果类型、受控动作'];

async function clickSelector(renderer, selector, name) {
  await assertRenderer(renderer, `(() => { const button=document.querySelector(${JSON.stringify(selector)}); if(!(button instanceof HTMLButtonElement)||button.disabled)return false;button.click();return true;})()`, name);
}

async function click(renderer, label, name) {
  if (label === '保存') { await renderer.evaluate(`document.querySelector('[data-testid="manuscript-editor"]').dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }))`); return; }
  await assertRenderer(
    renderer,
    `(() => { const node=Array.from(document.querySelectorAll('button')).find((item)=>(item.textContent===${JSON.stringify(label)}||item.getAttribute('aria-label')===${JSON.stringify(label)}) && item.getClientRects().length>0); if(!(node instanceof HTMLButtonElement)||node.disabled)return false; node.click(); return true; })()`,
    name,
  );
}

async function fill(renderer, selector, value, name) {
  await assertRenderer(
    renderer,
    `(() => { const input=document.querySelector(${JSON.stringify(selector)}); if(!(input instanceof HTMLInputElement))return false; input.value=${JSON.stringify(value)}; input.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`,
    name,
  );
}

async function waitFor(renderer, expression, name, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    // Await before testing truth: DOM expressions and asynchronous service reads share the same predicate semantics.
    if (await renderer.evaluate(`Promise.resolve(${expression}).then((value)=>Boolean(value))`).catch(() => false)) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  throw journeyCheckFailure('J-04', name);
}

async function importSample1(renderer, cancellation, distinct = false) {
  await click(renderer, '导入稿件', 'import-open');
  try { await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'import-target'); }
  catch (error) {
    const state = await renderer.evaluate(`({screen:document.querySelector('#screen')?.dataset.screen,status:document.querySelector('#persistence-status')?.textContent})`);
    process.stderr.write(`J04_IMPORT_STATE/${JSON.stringify(state)}\n`);
    throw error;
  }
  at('sample1-import-target');
  await chooseImportTarget(renderer, waitFor, 'new-book', 'import-target-explicit');
  await waitFor(renderer, `document.querySelector('[data-import-relationship-choices]')`, 'import-relationship-screen');
  at('sample1-import-relationship');
  await assertRenderer(renderer, `(() => { const radio=document.querySelector('input[aria-label="作为首份稿件导入"]'); if(!(radio instanceof HTMLInputElement))return false; radio.click(); return radio.checked; })()`, 'import-relationship-explicit');
  await waitFor(renderer, `document.querySelector('[data-screen="title"]')`, 'import-title-screen');
  at('sample1-import-title');
  await assertRenderer(renderer, `document.querySelector('[data-source-sha256]')?.textContent===${JSON.stringify(SAMPLE1_SHA256)} && document.querySelector('[data-source-bytes]')?.textContent===${JSON.stringify(String(SAMPLE1_BYTES))}`, 'import-exact-source');
  await fill(renderer, '#book-title', J04_BOOK_TITLE, 'import-title');
  cancellation.throwIfRequested();
  await click(renderer, '查看导入详情', 'import-review');
  await waitFor(renderer, `document.querySelector('[data-screen="review"]')`, 'import-review-ready');
  at('sample1-import-review');
  cancellation.throwIfRequested();
  // Synchronized delta with Issue #410 (ADR 0086): sample1's inline styles and its one section are
  // retained with the file, so its review asks for no Import Degradation Decision.
  await waitFor(renderer, `!document.querySelector('#accept-import-degradation')&&Array.from(document.querySelectorAll('button')).some((button)=>button.textContent==='新建图书并导入稿件'&&!button.disabled)`, 'import-review-clean');
  cancellation.throwIfRequested();
  await click(renderer, '新建图书并导入稿件', 'import-commit');
  await waitFor(renderer, IMPORT_LANDING, 'import-completed', 180_000);
  at('sample1-import-completed');
  await waitFor(renderer, `document.documentElement.dataset.ai7ImportCompletionAcknowledged==='true'`, 'import-acknowledged', 180_000);
  await importHistory(renderer);
  const identity = await renderer.evaluate(`(() => ({
    bookId:document.querySelector('.book-overview')?.dataset.bookId,
    sourceVersionId:document.querySelector('button[data-record-kind="source"]')?.dataset.recordId,
    revisionId:document.querySelector('button[data-record-kind="revision"]')?.dataset.recordId
  }))()`);
  requireJourney(UUID_PATTERN.test(identity?.bookId) && UUID_PATTERN.test(identity?.sourceVersionId) && UUID_PATTERN.test(identity?.revisionId), 'import-identities');
  return identity;
}

async function saveEditorSuffix(renderer, suffix, expectedSequence, cancellation) {
  cancellation.throwIfRequested();
  await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'edit-open');
  await waitFor(renderer, `document.querySelector('[data-screen="editor"] [data-testid="manuscript-editor"]')`, 'edit-ready');
  cancellation.throwIfRequested();
  const before = await renderer.evaluate(CAPTURE_JOURNAL_EDIT);
  requireJourney(before !== null, 'edit-scope');
  await assertRenderer(renderer, `(() => { const block=document.querySelector('[data-testid="manuscript-editor"] [data-block-id]'); if(!(block instanceof HTMLElement))return false; block.focus(); const range=document.createRange(); range.selectNodeContents(block); range.collapse(false); const selection=getSelection(); selection.removeAllRanges(); selection.addRange(range); ${DIRECT_EDIT} && document.execCommand('insertText',false,${JSON.stringify(suffix)}); return block.textContent?.endsWith(${JSON.stringify(suffix)}); })()`, 'edit-inserted');
  cancellation.throwIfRequested();
  await waitFor(renderer, `!(document.querySelector('[data-editor-persistence]')?.dataset.editorPersistence === 'confirmed')`, 'edit-dirty');
  cancellation.throwIfRequested();
  await click(renderer, '保存', 'edit-save');
  await waitFor(renderer, journalEditPersisted(before, suffix), 'edit-durable', 120_000);
  cancellation.throwIfRequested();
  await assertRenderer(renderer, `${MANUSCRIPT_JOURNAL_SEQUENCE} === ${expectedSequence}`, 'edit-sequence');
  await openAnalysisDestination(renderer, 'edit-return');
}

function sameRange(unit, expected) {
  return unit.startPosition === expected[0] && unit.endPosition === expected[1] && unit.blockIds.length === expected[1] - expected[0] + 1;
}

/** Flat-record equality independent of key order; projections arrive with canonical (sorted) keys. */
function sameRecord(actual, expected) {
  if (actual === null || typeof actual !== 'object') return false;
  const keys = Object.keys(expected);
  return Object.keys(actual).length === keys.length && keys.every((key) => actual[key] === expected[key]);
}

/** Two values the same however deep, whatever order their keys read back in (a stored record is canonical JSON). */
function sameValue(actual, expected) {
  const canonical = (value) => Array.isArray(value)
    ? value.map(canonical)
    : value !== null && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
      : value;
  return JSON.stringify(canonical(actual)) === JSON.stringify(canonical(expected));
}

function requireRevisionShape(revision, prepared, attempt, fixtureDigest, name) {
  const checkpoint = prepared.checkpoint;
  const manifest = prepared.coverageManifest;
  requireJourney(UUID_PATTERN.test(revision?.resultSetId) && UUID_PATTERN.test(revision?.revisionId) && revision?.ordinal === 1 &&
    DIGEST_PATTERN.test(revision?.digest) && revision?.contractVersion === 'ai7.baseline-manuscript-analysis/1' &&
    revision?.manuscriptPin?.revisionId === checkpoint.revisionId && revision?.manuscriptPin?.revisionDigest === checkpoint.revisionDigest &&
    revision?.manuscriptPin?.bookId === prepared.bookId && revision?.coverageManifestDigest === manifest.digest &&
    DIGEST_PATTERN.test(revision?.schemaDigest) && DIGEST_PATTERN.test(revision?.reducerDigest) &&
    revision?.adapterPin?.route === 'ai7-local-deterministic' && revision?.adapterPin?.model === 'ai7-deterministic-fixture' &&
    revision?.adapterPin?.fixtureIdentity === FIXTURE_IDENTITY && revision?.adapterPin?.fixtureSha256 === fixtureDigest &&
    revision?.bindingPin?.attemptId === attempt.attemptId && revision?.bindingPin?.bindingDigest === attempt.executionBinding.bindingDigest &&
    revision?.bindingPin?.harnessSessionId === attempt.executionBinding.harnessSessionId &&
    revision?.bindingPin?.promptContractDigest === PROMPT_CONTRACT_DIGEST &&
    // Synchronized delta with Issue #1163: selected active set v22; new local Plans use Provider Processing v1.
    sameRecord(revision?.policyPin, { operationalScope: 'development-ci', providerProcessingVersion: 'v1', activePolicySetVersion: 'no-policy-lock', liveTransmissions: 0 }) &&
    revision?.provenance?.taskIntentId === prepared.taskIntent.taskIntentId && revision?.provenance?.attemptId === attempt.attemptId &&
    // Synchronized delta (#274, #275): eight unit turns, the reduction's, and the sample's.
    revision?.usage?.requests === SAMPLE1_UNITS + 1 + SAMPLING_TURNS, `${name}-identity`, { fixtureDigest, revision: revision === null || revision === undefined ? revision : { ...revision, units: undefined, sections: undefined, synthesis: undefined } });
  requireJourney(revision.coverage?.axis === 'coverage' && revision.coverage?.state === 'partial' && revision.coverage?.unitsTotal === SAMPLE1_UNITS &&
    revision.coverage?.unitsClosed === SAMPLE1_UNITS - 1 && revision.coverage?.gapCount === 1 && typeof revision.coverage?.label === 'string' &&
    revision.reducerClosure?.axis === 'reducer-closure' && revision.reducerClosure?.state === 'closed-with-gaps' &&
    JSON.stringify(revision.reducerClosure?.stages?.map((stage) => stage.stage)) === JSON.stringify(REDUCER_STAGES) &&
    revision.freshness?.axis === 'freshness' && revision.freshness?.boundRevisionId === checkpoint.revisionId &&
    revision.freshness?.boundRevisionDigest === checkpoint.revisionDigest && revision.freshness?.comparison === 'local-deterministic' &&
    revision.assurance?.axis === 'assurance' && revision.assurance?.state === 'qualified-with-open-conflicts' &&
    revision.assurance?.unresolvedConflictCount === revision.conflicts?.length && revision.assurance?.statement === ASSURANCE_STATEMENT &&
    !JSON.stringify(revision).includes('"complete":'), `${name}-axes`, { coverage: revision.coverage, reducerClosure: revision.reducerClosure, freshness: revision.freshness, assurance: revision.assurance });
  requireJourney(revision.gaps?.length === 1 && revision.gaps[0].unitOrdinal === 2 && revision.gaps[0].code === 'adapter-failure' &&
    revision.gaps[0].startPosition === SAMPLE1_UNIT_RANGES[1][0] && revision.gaps[0].endPosition === SAMPLE1_UNIT_RANGES[1][1] &&
    revision.gaps[0].blockCount === SAMPLE1_UNIT_RANGES[1][1] - SAMPLE1_UNIT_RANGES[1][0] + 1 &&
    revision.gaps[0].blockCount === manifest.units[1].blockIds.length && revision.gaps[0].firstBlockId === manifest.units[1].blockIds[0] && revision.gaps[0].lastBlockId === manifest.units[1].blockIds.at(-1) &&
    JSON.stringify(revision.conflicts?.map((conflict) => conflict.kind)) === JSON.stringify(['unit-reported', 'alias-collision', 'entity-kind-divergence', 'setting-claim-divergence']) &&
    revision.conflicts.every((conflict) => conflict.sourceRanges.every((range) => manifest.units.some((unit) => unit.blockIds.includes(range.blockId)))) &&
    JSON.stringify(revision.units?.map((unit) => unit.state)) === JSON.stringify(['closed', 'gap', 'closed', 'closed', 'closed', 'closed', 'closed', 'closed']) &&
    revision.units.every((unit, index) => unit.unitOrdinal === index + 1 && DIGEST_PATTERN.test(unit.requestDigest)) &&
    revision.sections?.length === 1 && JSON.stringify(revision.sections[0].gapUnitOrdinals) === JSON.stringify([2]) &&
    revision.synthesis?.entities?.some((entity) => entity.name === '合成之城'), `${name}-content`, { gaps: revision.gaps, conflictKinds: revision.conflicts?.map((conflict) => conflict.kind), unitStates: revision.units?.map((unit) => unit.state), sections: revision.sections?.map((section) => section.gapUnitOrdinals) });
}

/** The product's content-exact, position-independent unit key, recomputed here from the manifest alone. */
function unitContentKeys(manifest) {
  return manifest.units.map((unit, index) => {
    const previous = index === 0 ? null : manifest.units[index - 1];
    const overlapBlockDigests = unit.overlapBlockIds.map((blockId) => previous.blockDigests[previous.blockIds.indexOf(blockId)]);
    return createHash('sha256').update(JSON.stringify({ blockDigests: unit.blockDigests, overlapBlockDigests }), 'utf8').digest('hex');
  });
}

/**
 * The runner's own derivation of the reuse plan from the two manifests and the predecessor's unit
 * states: reused only when a closed predecessor unit shares the key and the mode does not bypass it;
 * 重新分析所选范围 bypasses the intersecting units plus their overlap dependants; 重新分析全书 bypasses all.
 */
function deriveExpectedPlan(previous, previousStates, next, mode, range) {
  const previousKeys = unitContentKeys(previous);
  const nextKeys = unitContentKeys(next);
  const closedByKey = new Map();
  previous.units.forEach((unit, index) => {
    if (previousStates[index] !== 'closed') return;
    closedByKey.set(previousKeys[index], [...(closedByKey.get(previousKeys[index]) ?? []), unit.ordinal]);
  });
  const intersecting = new Set(range === null ? [] : next.units.filter((unit) => unit.endPosition >= range.startPosition && unit.startPosition <= range.endPosition).map((unit) => unit.ordinal));
  const closure = new Set(intersecting);
  for (const unit of next.units) {
    if (unit.overlapBlockIds.length === 0) continue;
    if (next.units.some((candidate) => intersecting.has(candidate.ordinal) && unit.overlapBlockIds.every((id) => candidate.blockIds.includes(id)))) closure.add(unit.ordinal);
  }
  const consumed = new Map();
  const dispositions = next.units.map((unit, index) => {
    const candidate = (closedByKey.get(nextKeys[index]) ?? []).find((ordinal) => !consumed.has(ordinal)) ?? null;
    const bypassed = mode === 'reanalyze-book' || (mode === 'reanalyze-range' && closure.has(unit.ordinal));
    if (candidate !== null) consumed.set(candidate, bypassed ? 'bypassed' : 'reused');
    return candidate !== null && !bypassed ? 'reused' : 'recomputed';
  });
  return {
    counts: {
      reused: dispositions.filter((item) => item === 'reused').length,
      recomputed: dispositions.filter((item) => item === 'recomputed').length,
      invalidated: previous.units.length - consumed.size,
      bypassed: Array.from(consumed.values()).filter((item) => item === 'bypassed').length,
    },
    dispositions,
    recomputed: next.units.filter((_unit, index) => dispositions[index] === 'recomputed').map((unit) => unit.ordinal),
    closure: Array.from(closure).sort((left, right) => left - right),
  };
}

function withoutKey(value, key) {
  const copy = { ...value };
  delete copy[key];
  return copy;
}

/** Records read back from canonical JSON carry sorted keys, so a range compares by fields, never by text. */
function sameNullableRecord(actual, expected) {
  return actual === null || expected === null ? actual === expected : sameRecord(actual, expected);
}

/** A successor revision: the same Result Set, the next ordinal, the exact update facts and per-unit lineage, usage for recomputed units only. */
function requireSuccessorShape(revision, expected, attempt, fixtureDigest, name) {
  const unitLineageExact = (unit, index) => unit.unitOrdinal === index + 1 && unit.lineage?.kind === expected.lineage[index] &&
    (unit.lineage.kind === 'recomputed' || (unit.lineage.revisionId === expected.predecessor.revisionId &&
      unit.lineage.revisionOrdinal === expected.predecessor.ordinal && unit.lineage.unitOrdinal === index + 1));
  requireJourney(UUID_PATTERN.test(revision?.revisionId) && revision?.resultSetId === expected.resultSetId && revision?.ordinal === expected.ordinal &&
    DIGEST_PATTERN.test(revision?.digest) && revision?.contractVersion === 'ai7.baseline-manuscript-analysis/1' &&
    revision?.manuscriptPin?.revisionId === expected.boundRevisionId && revision?.coverageManifestDigest === expected.manifestDigest &&
    revision?.adapterPin?.fixtureIdentity === FIXTURE_IDENTITY && revision?.adapterPin?.fixtureSha256 === fixtureDigest &&
    revision?.bindingPin?.attemptId === attempt.attemptId && revision?.bindingPin?.bindingDigest === attempt.executionBinding.bindingDigest &&
    revision?.bindingPin?.promptContractDigest === PROMPT_CONTRACT_DIGEST &&
    // Synchronized delta with Issue #1163: selected active set v22; new local Plans use Provider Processing v1.
    sameRecord(revision?.policyPin, { operationalScope: 'development-ci', providerProcessingVersion: 'v1', activePolicySetVersion: 'no-policy-lock', liveTransmissions: 0 }) &&
    revision?.update?.mode === expected.mode && revision?.update?.modeLabel === expected.modeLabel &&
    sameRecord(revision?.update?.predecessor, expected.predecessor) && revision?.update?.reusePlanDigest === expected.reusePlanDigest &&
    sameRecord(revision?.update?.counts, expected.counts) && sameNullableRecord(revision?.update?.selectedRange ?? null, expected.selectedRange) &&
    JSON.stringify(revision?.lineage?.map((entry) => entry.kind)) === JSON.stringify(expected.lineage) &&
    revision?.units?.length === SAMPLE1_UNITS && revision.units.every(unitLineageExact) &&
    // Synchronized delta (#274, #275): the recomputed units, the reduction's turn, and the sample's.
    revision?.usage?.requests === expected.counts.recomputed + 1 + SAMPLING_TURNS &&
    revision?.coverage?.unitsTotal === SAMPLE1_UNITS && revision?.coverage?.unitsClosed === SAMPLE1_UNITS - 1 &&
    revision?.coverage?.unitsReused === expected.counts.reused && revision?.coverage?.gapCount === 1 &&
    revision?.freshness?.state === expected.freshness && revision?.freshness?.boundRevisionId === expected.boundRevisionId &&
    revision?.assurance?.state === 'qualified-with-open-conflicts' && revision?.gaps?.length === 1 && revision.gaps[0].unitOrdinal === 2 &&
    // Synchronized delta (#274): every successor Run reduces across its own complete new unit set —
    // reused units included — so the reduction closes here too, over the same seven closed units.
    JSON.stringify(revision?.reducerClosure?.stages?.map((stage) => stage.stage)) === JSON.stringify(REDUCER_STAGES) &&
    sameRecord(revision?.reducerClosure?.stages?.[3], { stage: 'cross-unit-reduction', state: 'closed', inputCount: SAMPLE1_UNITS - 1 }) &&
    revision?.crossUnitReduction?.state === 'closed' && revision?.crossUnitReduction?.reason === null &&
    revision?.crossUnitFindings?.length === revision?.crossUnitReduction?.findingCount &&
    revision?.assurance?.crossUnitFindingCount === revision?.crossUnitFindings?.length &&
    // Synchronized delta (#275): the sample closes in every successor Run too, over that Run's own
    // findings, and its dispositions never move one of them.
    revision?.assuranceSample?.state === 'closed' && revision?.assuranceSample?.size === revision?.crossUnitFindings?.length &&
    sameRecord(revision?.reducerClosure?.stages?.[5], { stage: 'assurance-sampling', state: 'closed', inputCount: revision?.crossUnitFindings?.length }) &&
    JSON.stringify(revision?.conflicts?.map((conflict) => conflict.kind)) === JSON.stringify(['unit-reported', 'alias-collision', 'entity-kind-divergence', 'setting-claim-divergence']) &&
    JSON.stringify(revision?.units?.map((unit) => unit.state)) === JSON.stringify(['closed', 'gap', 'closed', 'closed', 'closed', 'closed', 'closed', 'closed']),
  `${name}-successor`, { expected, revision: revision === null || revision === undefined ? revision : { ...revision, units: undefined, sections: undefined, synthesis: undefined } });
}

/**
 * Synchronized delta with Issue #420 (S74a): every Run starts from the drawer's bar, and once it settles the
 * same region of the bar reads `已完成` beside the way to the Run's surface — nothing that starts it again.
 */
async function settleLaunchedRun(renderer, name) {
  await waitFor(renderer, `['settled','failed','interrupted'].includes(document.querySelector('.baseline-analysis-card')?.dataset.analysisState)`, `${name}-settled`, 180_000);
  await assertRenderer(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, `${name}-settled-state`);
  await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanStart==='started' && document.querySelector('#task-drawer .task-bar-status')?.textContent==='已完成' && document.querySelector('#task-drawer [data-task-drawer-control="run-link"]')?.textContent==='查看运行' && !document.querySelector('#task-drawer [data-task-drawer-control="start"]')`, `${name}-bar-settled`);
  return readBaseline(renderer);
}

async function main() {
  parseJourney();
  let browser;
  let browserAcquisition;
  let renderer;
  let loopback;
  let loopbackAcquisition;
  let runRoot;
  let browserRecordPath;
  const browserRecord = () => readFile(browserRecordPath, 'utf8').catch((error) => { if (error?.code === 'ENOENT') return ''; throw error; });
  let runRootAcquisition;
  let tempParent;
  let dataRoot;
  let unitHoldPath;
  let launchForCleanup;
  let electronExecutableForCleanup;
  let credentialMutationReached = false;
  let credentialRemoved = false;
  let credentialReferenceForCleanup;
  let syntheticSecret;
  let cleanupFailure;
  let credentialCleanupFailure;
  let cleanupPromise;
  let finalCleanupRequested = false;
  let activeBrowserClose;
  let browserCloseRejected = false;
  const closeBrowserBounded = async (ownedBrowser) => {
    if (ownedBrowser === undefined || !ownedBrowser.isConnected()) return;
    if (activeBrowserClose !== undefined) return activeBrowserClose;
    const closePromise = ownedBrowser.close();
    closePromise.catch(() => undefined);
    const boundedClose = awaitFixedOperation(closePromise, BROWSER_CLOSE_TIMEOUT_MS, BROWSER_CLOSE_TIMEOUT);
    activeBrowserClose = boundedClose;
    try {
      await boundedClose;
    } catch (error) {
      browserCloseRejected = true;
      runnerLifecycleIncomplete = true;
      throw error;
    } finally {
      if (activeBrowserClose === boundedClose) activeBrowserClose = undefined;
    }
    if (ownedBrowser.isConnected()) {
      browserCloseRejected = true;
      runnerLifecycleIncomplete = true;
      throw journeyCheckFailure('J-04', 'browser-close-unconfirmed');
    }
  };
  const closeOwnedBrowser = async () => {
    const ownedBrowser = browser;
    const ownedAcquisition = browserAcquisition;
    let acquiredBrowser = ownedBrowser;
    if (acquiredBrowser === undefined && ownedAcquisition !== undefined) {
      try {
        acquiredBrowser = await ownedAcquisition;
      } catch {
        if (browserAcquisition === ownedAcquisition) browserAcquisition = undefined;
        renderer = undefined;
        return;
      }
    }
    await closeBrowserBounded(acquiredBrowser);
    if (browser === acquiredBrowser) browser = undefined;
    if (browserAcquisition === ownedAcquisition) browserAcquisition = undefined;
    renderer = undefined;
  };
  const closeOwnedBrowserForCleanup = async () => {
    try {
      await closeOwnedBrowser();
      return true;
    } catch (error) {
      cleanupFailure ??= error;
      return false;
    }
  };
  const removeCredentialThroughProduct = async () => {
    if (!credentialMutationReached || credentialRemoved) return credentialRemoved;
    if (renderer === undefined) return false;
    const state = await renderer.evaluate(`window.ai7.getModelServiceSettings().then((settings)=>settings.roles.find((role)=>role.roleId==='main-editorial')?.connection??null)`);
    if (UUID_PATTERN.test(state?.credentialReference)) {
      requireJourney(credentialReferenceForCleanup === undefined || credentialReferenceForCleanup === state.credentialReference,
        'credential-cleanup-reference');
      credentialReferenceForCleanup = state.credentialReference;
    }
    if (state === null || state.credentialOperationState === 'missing') {
      credentialRemoved = true;
      return true;
    }
    await renderer.evaluate(`window.ai7.removeModelServiceCredential()`);
    const after = await renderer.evaluate(`window.ai7.getModelServiceSettings().then((settings)=>settings.roles.find((role)=>role.roleId==='main-editorial')?.connection??null)`);
    if (UUID_PATTERN.test(after?.credentialReference)) {
      requireJourney(credentialReferenceForCleanup === undefined || credentialReferenceForCleanup === after.credentialReference,
        'credential-cleanup-reference');
      credentialReferenceForCleanup = after.credentialReference;
    }
    credentialRemoved = after === null || after.credentialOperationState === 'missing';
    requireJourney(credentialRemoved, 'credential-cleanup-state');
    return true;
  };
  const cleanup = () => (cleanupPromise ??= (async () => {
    if (unitHoldPath !== undefined) {
      try { await writeFile(unitHoldPath, 'release'); } catch (error) { cleanupFailure ??= error; }
    }
    if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-04', 'browser-cleanup-failed');
    if (credentialMutationReached && !credentialRemoved) {
      try {
        await removeCredentialThroughProduct();
      } catch (error) {
        credentialCleanupFailure ??= error;
      }
      if (!credentialRemoved && launchForCleanup !== undefined) {
        const closedForRetry = await closeOwnedBrowserForCleanup();
        if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-04', 'browser-cleanup-failed');
        if (closedForRetry) {
          try {
            await launchForCleanup(true);
            await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true'`, 'credential-cleanup-ready');
            await removeCredentialThroughProduct();
          } catch (error) {
            credentialCleanupFailure ??= error;
          }
        }
      }
      if (!credentialRemoved) {
        if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-04', 'browser-cleanup-failed');
        const closedForFallback = await closeOwnedBrowserForCleanup();
        if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-04', 'browser-cleanup-failed');
        if (closedForFallback && credentialReferenceForCleanup === undefined && dataRoot !== undefined && runRoot !== undefined) {
          try {
            const recovered = await recoverSyntheticCredentialCleanupState('J-04', dataRoot, runRoot);
            if (recovered.kind === 'not-started' || recovered.kind === 'removed') credentialRemoved = true;
            else credentialReferenceForCleanup = recovered.credentialReference;
          } catch (error) {
            credentialCleanupFailure ??= error;
          }
        }
        if (closedForFallback && !credentialRemoved && credentialReferenceForCleanup !== undefined) {
          try {
            requireJourney(electronExecutableForCleanup !== undefined, 'credential-direct-cleanup-executable');
            await removeSyntheticCredentialWithElectron('J-04', electronExecutableForCleanup, productEnvironment(electronExecutableForCleanup), credentialReferenceForCleanup);
            credentialRemoved = true;
          } catch (error) {
            credentialCleanupFailure ??= error;
          }
        }
      }
    }
    if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-04', 'browser-cleanup-failed');
    const browserClosed = await closeOwnedBrowserForCleanup();
    if (!browserClosed) throw cleanupFailure ?? journeyCheckFailure('J-04', 'browser-cleanup-failed');
    const ownedLoopback = loopback ?? (loopbackAcquisition === undefined ? undefined : await loopbackAcquisition.catch(() => undefined));
    try { await ownedLoopback?.close(); } catch (error) { cleanupFailure ??= error; }
    loopback = undefined;
    if (credentialMutationReached && !credentialRemoved) {
      throw credentialCleanupFailure ?? journeyCheckFailure('J-04', 'credential-cleanup-failed');
    }
    const ownedRoot = runRoot ?? (runRootAcquisition === undefined ? undefined : await runRootAcquisition.catch(() => undefined));
    if (ownedRoot !== undefined) {
      if (syntheticSecret !== undefined && dataRoot !== undefined) {
        try { await assertSecretsAbsentFromDataRoot('J-04', dataRoot, [syntheticSecret]); } catch (error) { cleanupFailure ??= error; }
      }
      try {
        requireJourney(tempParent !== undefined && dirname(ownedRoot) === tempParent && basename(ownedRoot).startsWith('ai7-j04-e2e-') && (await realpath(ownedRoot)) === ownedRoot, 'cleanup-target');
        await rm(ownedRoot, { recursive: true, force: true });
        runRoot = undefined;
      } catch (error) {
        cleanupFailure ??= error;
      }
    }
    if (cleanupFailure !== undefined) throw cleanupFailure;
  })());
  const interruptOwnedBrowser = async () => {
    if (finalCleanupRequested) return;
    await closeOwnedBrowser();
  };
  const cancellation = installJourneyCancellationCleanup(cleanup, interruptOwnedBrowser);
  try {
    at('controller-loopback');
    cancellation.throwIfRequested();
    loopbackAcquisition = createLoopbackSentinel();
    loopback = await loopbackAcquisition;
    cancellation.throwIfRequested();
    at('controller-imports');
    const denial = resolve(ROOT, 'dist', 'shared', 'network-denial.mjs');
    (await import(pathToFileURL(denial).href)).installNodeNetworkDenial();
    const { electronExecutable } = await import('../tools/electron-runtime.mjs');
    const { createCanonicalExternalDataRoot, ensureCanonicalDataDirectory } = await import(pathToFileURL(resolve(ROOT, 'dist', 'shared', 'data-root.mjs')).href);
    const { chromium } = await import('playwright-core');
    tempParent = await realpath(tmpdir());
    const checkout = await realpath(ROOT);
    requireJourney(!inside(checkout, tempParent) && !inside(tempParent, checkout), 'temp-boundary');
    cancellation.throwIfRequested();
    runRootAcquisition = mkdtemp(join(tempParent, 'ai7-j04-e2e-'));
    runRoot = await runRootAcquisition;
    cancellation.throwIfRequested();
    dataRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'data'), checkout);
    let shellRoot = await ensureCanonicalDataDirectory(dataRoot, 'shell');
    const executable = electronExecutable();
    electronExecutableForCleanup = executable;
    // The bound fixture identity is a launch control; the Issue #48 stages relaunch with the transient-retry variant.
    let modelAdapterIdentity = FIXTURE_IDENTITY;
    // J-04's connectivity control (Issue #502): the service reads this file's word as the device's connectivity, and
    // the deterministic route as one that reaches its model over the network. Absent, the reading is online, so
    // every stage before Connectivity Wait's reads exactly as it always has.
    const connectivityPath = resolve(runRoot, 'connectivity');
    unitHoldPath = resolve(runRoot, 'retained-v1-unit-hold');
    await writeFile(unitHoldPath, 'release');
    // Issue #500 (S64b part 2): the Save dialog's one answer per launch, for the 审阅报告's export, in a folder beside
    // the data and outside it. No other stage opens the dialog, so every launch may carry it.
    const exportsRoot = resolve(runRoot, 'exports');
    await mkdir(exportsRoot);
    const reportExportPath = resolve(exportsRoot, REPORT_EXPORT_FILE);
    // Issue #1430: the overlap relaunch answers its Save dialog with the one-step 导出审阅报告（DOCX）'s file instead.
    const bookReportExportPath = resolve(exportsRoot, BOOK_REPORT_EXPORT_FILE);
    let saveAnswerPath = reportExportPath;
    // Issue #1641: under the bare --j04-browser-record switch, 在浏览器中打开 appends each address it hands over to this fixed
    // file the main process places inside the data root, instead of opening the system browser.
    browserRecordPath = resolve(dataRoot, 'e2e-browser-record', 'addresses.txt');
    const launchArgs = () => [
      '--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--disable-domain-reliability',
      '--disable-sync', '--metrics-recording-only', '--no-first-run', '--remote-debugging-pipe', `--user-data-dir=${shellRoot}`,
      resolve(ROOT, 'dist', 'main', 'index.cjs'), '--data-root', dataRoot, '--launcher-pid', String(process.pid),
      '--j04-picker-path', SAMPLE1_PATH, '--j04-model-adapter', modelAdapterIdentity, '--j04-connectivity-path', connectivityPath,
      '--j04-save-path', saveAnswerPath, '--j10-unit-hold-path', unitHoldPath,
      '--j04-browser-record', 'on',
    ];
    requireJourney(!launchArgs().some((argument) => /--inspect|--remote-debugging-port|^https?:|^wss?:/i.test(argument)), 'pipe-only-product-transport');
    launchForCleanup = async (forCleanup = false) => {
      // Every ordinary/cleanup relaunch starts released, including after cancellation of the paused subcase.
      await writeFile(unitHoldPath, 'release');
      if (!forCleanup) cancellation.throwIfRequested();
      const acquisition = chromium.launch({
        executablePath: executable,
        headless: false,
        ignoreDefaultArgs: true,
        args: launchArgs(),
        env: productEnvironment(executable),
        timeout: 60_000,
      });
      browserAcquisition = acquisition;
      const acquiredBrowser = await acquisition;
      attachProductOutput('J-04', acquiredBrowser, forCleanup ? 'cleanup' : 'launch');
      if (browserAcquisition === acquisition) {
        browser = acquiredBrowser;
        browserAcquisition = undefined;
      }
      if (!forCleanup) cancellation.throwIfRequested();
      renderer = await (await createRendererManager(acquiredBrowser))();
      if (!forCleanup) cancellation.throwIfRequested();
      return renderer;
    };

    at('exact-sample1');
    const sample = await lstat(SAMPLE1_PATH);
    requireJourney(sample.isFile() && !sample.isSymbolicLink() && sample.size === SAMPLE1_BYTES &&
      (await digestFile(SAMPLE1_PATH)) === SAMPLE1_SHA256, 'sample1-identity');
    const fixtureDigest = await expectedFixtureDigest();
    await launchForCleanup();
    cancellation.throwIfRequested();

    at('renderer-ready');
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'ready');
    await assertRenderer(renderer, SIDEBAR_LIBRARY_READY, 'sidebar-library-entry');
    at('renderer-api-boundary');
    await assertRenderer(renderer, `typeof globalThis.process==='undefined' && typeof globalThis.require==='undefined'`, 'renderer-isolation');
    at('renderer-analysis-api');
    await assertRenderer(renderer, `typeof window.ai7.inspectBaselineAnalysis==='function' &&
      typeof window.ai7.prepareBaselineAnalysis==='function' &&
      typeof window.ai7.authorizeBaselineAnalysis==='function' &&
      typeof window.ai7.inspectTaskPlan==='function' &&
      ${JSON.stringify(REVIEW_MEMBERS)}.every((key)=>typeof window.ai7[key]==='function')`, 'renderer-analysis-api');
    at('renderer-zero-execution-api');
    await assertRenderer(renderer, `!Object.keys(window.ai7).some((key)=>/provider|session|scheduler|payload|egress/i.test(key))`, 'renderer-zero-execution-api');

    at('sample1-import');
    cancellation.throwIfRequested();
    const imported = await importSample1(renderer, cancellation);
    cancellation.throwIfRequested();

    at('analysis-prerequisites-unavailable');
    // Synchronized delta (#406): on 工作概览 the analysis is one line, not the card.
    await waitFor(renderer, `document.querySelector('.book-overview .book-analysis-summary[data-analysis-state="unavailable"]') && !document.querySelector('.baseline-analysis-card')`, 'analysis-unavailable-before-prerequisites');
    await assertRenderer(renderer, `!document.querySelector('[data-analysis-action]:not([data-analysis-action="open-analysis"])') && !Array.from(document.querySelectorAll('button')).some((button)=>button.textContent==='开始基线稿件分析')`, 'analysis-no-premature-prepare');

    at('model-setup-remove');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'model-return-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'model-library');
    await sidebarNavigate(renderer, SIDEBAR.settings, 'model-open-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'model-open-settings-hub');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] [data-model-role="main-editorial"]')`, 'model-ready');
    at('model-settings-ready');
    cancellation.throwIfRequested();
    syntheticSecret = randomBytes(48).toString('base64url');
    await renderer.evaluate(`document.querySelector('[data-model-channel="deepseek-open-platform"] input').click()`);
    await fill(renderer, '#main-editorial-connection-name', 'J-04 主编辑连接', 'model-name');
    cancellation.throwIfRequested();
    await fill(renderer, '#main-editorial-credential', syntheticSecret, 'model-secret');
    cancellation.throwIfRequested();
    credentialMutationReached = true;
    await click(renderer, '保存并获取模型', 'model-save');
    await waitFor(renderer, `document.querySelector('[data-model-role="main-editorial"]')?.dataset.modelRoleStatus==='available' && document.querySelector('[data-credential-state="ready"]')`, 'model-saved');
    at('model-credential-saved');
    const readyConnection = await renderer.evaluate(`window.ai7.getModelServiceSettings().then((settings)=>settings.roles.find((role)=>role.roleId==='main-editorial')?.connection)`);
    requireJourney(UUID_PATTERN.test(readyConnection?.credentialReference) && readyConnection?.credentialOperationState === 'ready', 'model-ready-reference');
    credentialReferenceForCleanup = readyConnection.credentialReference;
    cancellation.throwIfRequested();
    await click(renderer, '移除密钥', 'model-remove');
    await waitFor(renderer, `document.querySelector('[data-model-role="main-editorial"]')?.dataset.modelRoleStatus==='setup-required' && document.querySelector('[data-credential-state="missing"]')`, 'model-removed');
    at('model-credential-removed');
    const missingConnection = await renderer.evaluate(`window.ai7.getModelServiceSettings().then((settings)=>settings.roles.find((role)=>role.roleId==='main-editorial')?.connection)`);
    requireJourney(missingConnection?.credentialReference === readyConnection.credentialReference && missingConnection?.credentialOperationState === 'missing', 'model-missing-stable-reference');
    credentialRemoved = true;
    cancellation.throwIfRequested();
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'model-back');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'model-back-library');

    at('procedure-library-starts');
    const openLibraryProcedure = async (kind, name) => {
      await sidebarNavigate(renderer, SIDEBAR.destination('knowledge'), `${name}-knowledge`);
      await waitFor(renderer, `document.querySelector('[data-screen="knowledge-base"]')`, `${name}-knowledge-ready`);
      await click(renderer, '工序与规则', `${name}-rules`);
      await waitFor(renderer, `document.querySelector('.knowledge-procedure-list li h4')`, `${name}-library-ready`);
      const id=await renderer.evaluate(`window.ai7.procedureLibrary({action:'inspect'}).then(page=>page.procedures.find(entry=>entry.executorKind===${JSON.stringify(kind)})?.procedureId)`);
      requireJourney(typeof id==='string', `${name}-definition-present`);
      await assertRenderer(renderer, `(() => { const card=document.querySelector('.knowledge-procedure-list li[data-procedure-id='+CSS.escape(${JSON.stringify(id)})+']'); const run=Array.from(card?.querySelectorAll('button')??[]).find(button=>button.textContent==='运行此工序…'); if(!(run instanceof HTMLButtonElement)||run.disabled)return false;run.click();return true;})()`, `${name}-run`);
      await waitFor(renderer, `document.querySelector('[data-procedure-field="book"]')`, `${name}-book`);
      await click(renderer, '打开任务', `${name}-open`);
    };
    await openLibraryProcedure('editorial-review/style-and-format', 'singleton');
    await waitFor(renderer, `document.querySelector('[data-screen="book-review"]') && document.querySelector('dialog.review-sheet')?.open===true && document.querySelector('input[name="review-category"][value="style-and-format"]')?.checked===true`, 'singleton-review-preselected');
    await clickSelector(renderer, 'dialog.review-sheet [data-review-action="close-sheet"]', 'singleton-review-close');
    await openLibraryProcedure('baseline-manuscript-analysis', 'baseline-library');
    await waitFor(renderer, `document.querySelector('[data-screen="book-analysis"]') && !document.querySelector('[data-screen="book-review"]')`, 'baseline-library-analysis-destination');

    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'procedure-library-return');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'procedure-library-returned');

    at('book-reopen');
    cancellation.throwIfRequested();
    await assertRenderer(renderer, `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(imported.bookId)}]'); if(!(button instanceof HTMLButtonElement))return false; button.click(); return true; })()`, 'book-reopen');
    // Synchronized delta with Issue #405: the Book route enters the manuscript now (V2-UX-RET-002),
    // and 工作概览 is reached back through the manuscript's 资料与记录 group (V2-UX-IA-012).
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(imported.bookId)}]')`, 'book-reopened-manuscript');
    // Synchronized delta (#406): 工作概览 still opens from 资料与记录 and now names the analysis in one
    // line that leads to its destination; the card itself is reached through 分析.
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'book-reopened-to-overview');
    await waitFor(renderer, `document.querySelector('.book-overview[data-book-id=${JSON.stringify(imported.bookId)}] .book-analysis-summary[data-analysis-state="available"] [data-analysis-action="open-analysis"]') && !document.querySelector('.baseline-analysis-card')`, 'book-reopened');
    await sidebarNavigate(renderer, SIDEBAR.section('analysis'), 'book-reopened-open-analysis');
    await waitFor(renderer, `document.querySelector('[data-screen="book-analysis"] .book-analysis[data-book-id=${JSON.stringify(imported.bookId)}]')`, 'book-reopened-analysis');
    // J-14 dark pass (#935): 深色 through 设置 › 外观, this screen checked, then 跟随系统 again; back through the sidebar.
    await runJ14DarkPass({ renderer, journey: 'J-04', at, representative: '#screen[data-screen="book-analysis"] > .page-content', returnTo: SIDEBAR.section('analysis') });
    await waitFor(renderer, `document.querySelector('[data-screen="book-analysis"] .book-analysis[data-book-id=${JSON.stringify(imported.bookId)}]')`, 'book-reopened-analysis-after-dark-pass');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card[data-analysis-state="available"]')`, 'analysis-available');
    await assertRenderer(renderer, `(() => { const card=document.querySelector('.baseline-analysis-card'); const goal=card?.querySelector('#j04-analysis-goal'); const start=card?.querySelector('[data-analysis-action="prepare"]'); return goal instanceof HTMLInputElement && goal.readOnly && goal.value===${JSON.stringify(TASK_GOAL)} && start instanceof HTMLButtonElement && !start.disabled && start.textContent==='先看计划' && !card.querySelector('[data-analysis-action="authorize"]'); })()`, 'analysis-available-surface');

    at('j14-reflow-forced-colors');
    await renderer.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 800, deviceScaleFactor: 2, mobile: false });
    // The sidebar shows icons only at this width, every row keeping its name (Issue #934; §0.3).
    await waitFor(renderer, SIDEBAR_ICONS_ONLY, 'sidebar-icons-only', 10_000);
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    await assertRenderer(renderer, `document.documentElement.scrollWidth<=document.documentElement.clientWidth+2 && getComputedStyle(document.querySelector('.baseline-analysis-card')).overflowX!=='scroll'`, 'zoom-reflow');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    // The first-analysis form has no state heading; its card and start control retain their outlines without colour.
    await assertRenderer(renderer, `matchMedia('(forced-colors: active)').matches && getComputedStyle(document.querySelector('.baseline-analysis-card')).boxShadow==='none' && getComputedStyle(document.querySelector('.baseline-analysis-card')).borderStyle!=='none' && !document.querySelector('.baseline-analysis-card .analysis-state') && getComputedStyle(document.querySelector('.baseline-analysis-card [data-analysis-action="start"]')).borderStyle!=='none'`, 'forced-colors');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'none' }] });
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await renderer.send('Emulation.clearDeviceMetricsOverride');

    at('coverage-manifest');
    cancellation.throwIfRequested();
    await clickSelector(renderer, '.baseline-analysis-card [data-analysis-action="prepare"]', 'prepare-click');
    // Issue #1772 (K3): no Skill is enabled for this Book, so 选项 only says so, names none, and the start goes exactly as before.
    await waitFor(renderer, `(() => { const field=document.querySelector('.task-launch-options [data-task-skills]'); return field?.dataset.taskSkills==='none' && !field.querySelector('[data-task-skill], [data-task-skills-preview]') && field.textContent.includes('这本书还没有启用的技能'); })()`, 'baseline-no-skills-said');
    await launchTaskFromBar(renderer, waitFor, 'baseline');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, 'prepared', 120_000);
    // A result still has a state pill, whose outline must survive forced colours as before.
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    await assertRenderer(renderer, `matchMedia('(forced-colors: active)').matches && getComputedStyle(document.querySelector('.baseline-analysis-card .analysis-state')).borderStyle!=='none'`, 'result-forced-colors');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'none' }] });
    cancellation.throwIfRequested();
    const prepared = await readBaseline(renderer);
    const manifest = prepared?.coverageManifest;
    requireJourney(prepared?.state === 'settled' && prepared.bookId === imported.bookId && prepared.kind === 'baseline-manuscript-analysis' &&
      prepared.contractVersion === 'ai7.baseline-manuscript-analysis/1' && UUID_PATTERN.test(prepared.taskIntent?.taskIntentId) &&
      prepared.taskIntent?.goal === TASK_GOAL && prepared.checkpoint?.revisionId === imported.revisionId &&
      prepared.checkpoint?.revisionLabel === 'r1' && prepared.checkpoint?.createdForDirtyJournal === false && prepared.checkpoint?.journalSequence === 0 &&
      prepared.checkpoint?.purpose === 'Task Input / 任务输入' && DIGEST_PATTERN.test(prepared.checkpoint?.revisionDigest) &&
      prepared.manuscriptPin?.revisionId === prepared.checkpoint.revisionId && prepared.manuscriptPin?.sourceVersionId === imported.sourceVersionId &&
      prepared.manuscriptPin?.sourceDigest === SAMPLE1_SHA256 && prepared.artifactPin?.nativeCarrierSha256 === NATIVE_CARRIER_DIGEST &&
      prepared.artifactPin?.sidecarRevision === 2 && prepared.artifactPin?.sidecarSha256 === SIDECAR_REVISION_2_DIGEST &&
      prepared.runSourceScope?.bookId === imported.bookId && prepared.runSourceScope?.taskInputRevision?.revisionId === prepared.checkpoint.revisionId,
    'prepared-exact-pins', prepared);
    requireJourney(manifest?.schema === 'ai7.coverage-manifest/1' && manifest.manuscript?.revisionId === prepared.checkpoint.revisionId &&
      manifest.manuscript?.revisionDigest === prepared.checkpoint.revisionDigest && manifest.parameters?.unitBudgetGraphemes === 1200 &&
      manifest.parameters?.overlapBlocks === 1 && manifest.totalBlocks === SAMPLE1_BLOCKS && manifest.sectionCount === 1 &&
      manifest.units?.length === SAMPLE1_UNITS && DIGEST_PATTERN.test(manifest.digest) &&
      manifest.units.every((unit, index) => unit.ordinal === index + 1 && sameRange(unit, SAMPLE1_UNIT_RANGES[index]) &&
        unit.graphemes <= manifest.parameters.unitBudgetGraphemes && DIGEST_PATTERN.test(unit.digest) &&
        unit.overlapBlockIds.length === (index === 0 ? 0 : 1) &&
        (index === 0 || unit.overlapBlockIds[0] === manifest.units[index - 1].blockIds.at(-1))) &&
      new Set(manifest.units.flatMap((unit) => unit.blockIds)).size === SAMPLE1_BLOCKS,
    'coverage-manifest-exact', manifest);
    const plan = prepared.providerResolutionPlan;
    requireJourney(plan?.role === 'Main Editorial Role' && plan.capabilities?.length === 0 &&
      plan.remoteBinding?.providerId === 'deepseek-open-platform' && plan.remoteBinding?.modelId === 'deepseek-v4-pro' &&
      plan.remoteBinding?.adapterRevision === 1 && plan.remoteBinding?.configurationRevision === 1 && plan.remoteBinding?.approvedFallbackChain?.length === 0 &&
      plan.remoteBinding?.credentialSlot === 'deepseek-api-key' && plan.remoteBinding?.credentialReference === readyConnection.credentialReference &&
      plan.remoteBinding?.credentialReadiness === 'missing' &&
      sameRecord(plan.remoteBinding?.providerProcessing, { operationalScope: 'development-ci', version: 'v1', decision: 'deny', authorizedLiveTransmissionCount: 0 }) &&
      plan.executionRoute?.kind === 'ai7-local-deterministic' && plan.executionRoute?.model === 'ai7-deterministic-fixture' &&
      plan.executionRoute?.fixtureIdentity === FIXTURE_IDENTITY && plan.executionRoute?.fixtureSha256 === fixtureDigest &&
      JSON.stringify(plan.executionRoute?.fixtureLineage?.map((link) => link.identity)) === JSON.stringify([FIXTURE_IDENTITY, FIXTURE_BASE_IDENTITY]) &&
      plan.outboundDataCategory === 'public-or-synthetic' && plan.runBudgetCeiling === 'unset' &&
      prepared.executionPlan?.effects?.length === 0 && prepared.executionPlan?.unitCount === SAMPLE1_UNITS &&
      prepared.planEnvelope?.dispatchAllowed === true && prepared.planEnvelope?.providerStatus === 'remote-denied-local-deterministic' &&
      DIGEST_PATTERN.test(prepared.planEnvelope?.digest) && prepared.planEnvelope?.promptContractDigest === PROMPT_CONTRACT_DIGEST &&
      DIGEST_PATTERN.test(prepared.planEnvelope?.behaviorCompositionDigest) && prepared.planEnvelope?.compositionVersion === 2 &&
      prepared.authorization !== null && prepared.run !== null && prepared.resultSetRevision !== null && prepared.taskOutcome !== null &&
      prepared.actions?.canPrepare === false && prepared.actions?.canAuthorize === false,
    'prepared-exact-envelope', { fixtureDigest, plan, executionPlan: prepared.executionPlan, planEnvelope: prepared.planEnvelope, actions: prepared.actions });
    // Synchronized delta with Issue #418 (S72 D4): ②A names the plan in one line. The eight manifest units,
    // the manifest digest, the fixture route and the policy reading the card used to list read in the Task
    // Drawer the preparation opened, asserted in the next stage. Synchronized delta with Issue #420 (S74a
    // A5): the start left the card for the drawer's bar, so the card's one action reads 查看计划并开始, and
    // the plan versions are its closed technical layer.
    await assertRenderer(renderer, `(() => { const card=document.querySelector('.baseline-analysis-card'); const open=card?.querySelector('.analysis-plan-summary [data-analysis-action="view-plan"]'); const versions=card?.querySelector('details.analysis-plan-versions-technical'); return card?.dataset.coverageManifestDigest===${JSON.stringify(manifest.digest)} && card.dataset.analysisUnits===${JSON.stringify(String(SAMPLE1_UNITS))} && card.dataset.planEnvelopeDigest===${JSON.stringify(prepared.planEnvelope.digest)} && card.querySelector('.analysis-plan-summary .task-plan-summary-line')?.textContent===${JSON.stringify(`计划：首次基线分析 · 全书 · ${SAMPLE1_UNITS} 个阅读范围 · 任务输入修订版 r1 · 计划版本 1`)} && open instanceof HTMLButtonElement && !open.disabled && open.textContent==='查看计划' && open.dataset.taskPlanOpen==='baseline-analysis' && !card.querySelector('[data-manifest-unit], [data-reuse-plan-unit], .analysis-plan-boundary') && !card.querySelector('[data-analysis-action="authorize"], [data-analysis-action="prepare"]') && versions instanceof HTMLDetailsElement && (!versions.open || versions.hidden) && versions.querySelector('.analysis-plan-versions [data-plan-version-ordinal="1"][data-plan-version-state="bound"]')!==null && ${AUTHORIZE_LABELED_BUTTONS}===0; })()`, 'prepared-preview');

    at('analysis-plan-drawer');
    // The plan the preparation froze, in the drawer beside ②A: 精简 first, then 完整, whose 查看技术详情
    // holds each identity the card used to list, exactly as the plan froze it (Issue #418, S72 D5-D7).
    const bookName = 'J-04 sample1 基线稿件分析';
    const wholeCount = groupedCount(manifest.totalGraphemes);
    const firstDrawer = await drawerShowing(renderer, prepared.taskIntent.taskIntentId, 'settled', 'analysis-drawer-opened');
    const firstPlan = await renderer.evaluate(`window.ai7.inspectTaskPlan({kind:'baseline-analysis',ref:${JSON.stringify(prepared.taskIntent.taskIntentId)}})`);
    requireJourney(firstDrawer?.hidden === false && firstDrawer.kind === 'baseline-analysis' && firstDrawer.version === '1' && firstDrawer.mode === 'compact' &&
      firstDrawer.stored === null && firstDrawer.pill === '已完成 · 1/8 个单元未读成' && firstDrawer.sentence === '为这本书做基线分析：梗概、人物与名称、事件、关系、设定和各章' &&
      JSON.stringify(firstDrawer.chips) === JSON.stringify({ book: bookName, position: '全书', selected: `已选 ${wholeCount} 字`, revision: '任务输入修订版 r1', procedure: '工序「基线分析」' }) &&
      firstDrawer.saved === null && firstDrawer.drift === null &&
      firstPlan.estimate?.parts === SAMPLE1_UNITS && firstPlan.estimate.fewestRequests === SAMPLE1_UNITS + 1 &&
      JSON.stringify(firstDrawer.rows) === JSON.stringify({
        处理: '只处理任务卡所列范围，不参考其他材料。',
        发送: '不发送，无模型用量。',
        预计: firstPlan.estimate.sentence,
        会得到: '一份基线分析。',
        不会: '不改稿、导出发布、存里程碑、读书外内容、作事实判定。',
        中途: '预计无需参与，可随时暂停或取消。',
      }) && firstDrawer.actions === 0 && firstDrawer.footer === '计划说明，不是运行授权', 'analysis-drawer-compact', firstDrawer);
    await reviewAction(renderer, '#task-drawer [data-task-drawer-control="mode-full"]', 'analysis-drawer-full');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskDrawerMode==='full' && document.querySelectorAll('#task-drawer [data-task-plan-section]').length===6`, 'analysis-drawer-full-mode');
    const firstFull = await readDrawer(renderer);
    const firstTechnical = firstFull?.technical ?? {};
    requireJourney(firstFull?.stored === 'full' &&
      JSON.stringify(firstFull.steps) === JSON.stringify(['逐章读取 → 各章摘要', '汇总全书 → 梗概与人物、事件、关系、设定', '核对与抽检 → 可信程度说明']) &&
      firstFull.terms['提供方'] === 'DeepSeek 开放平台' &&
      // Since #744 the decision line carries the research status; the deterministic route froze no search backend.
      firstFull.terms['提供方状态'] === '远程模型服务被拒绝（development-ci · v1：0 次实时传输）；由 AI7 本地确定性模型适配器执行 · 未联网核查' &&
      firstFull.terms['用量上限'] === '不发送，没有模型用量' && firstFull.terms['预算上限'] === '未设置任务预算上限' && firstFull.terms['账户限额'] === '未知 · 提供方未返回' &&
      JSON.stringify(firstFull.columns) === JSON.stringify(['运行中 AI7 可以自己调整', '这些一变就先停下来问你']) &&
      JSON.stringify(firstFull.adaptable) === JSON.stringify([SAFE_RETRY_ADAPTATION]) && JSON.stringify(firstFull.askFirst) === JSON.stringify(LOCKED_BOUNDARY) &&
      firstTechnical.goal === TASK_GOAL && firstTechnical.mode === '首次基线分析 · first-baseline' &&
      firstTechnical['coverage-manifest'] === `${SAMPLE1_UNITS} 个分析单元 · 1 个结构段 · ${SAMPLE1_BLOCKS} 个段落 · ${manifest.totalGraphemes} 字素 · ${manifest.digest}` &&
      firstTechnical['manifest-units'] === manifest.units.map((unit) => `单元 ${unit.ordinal} · 段落 ${unit.startPosition}–${unit.endPosition} · ${unit.graphemes} 字素`).join('；') &&
      firstTechnical['execution-route'] === `ai7-local-deterministic · ai7-deterministic-fixture · 夹具 ${FIXTURE_IDENTITY} · ${fixtureDigest}` &&
      firstTechnical['provider-binding'] === 'deepseek-open-platform · deepseek-v4-pro · adapter r1 · config r1 · 凭据 missing' &&
      firstTechnical['credential-reference'] === readyConnection.credentialReference &&
      firstTechnical['provider-processing'] === 'development-ci · v1 · 拒绝 · 0 次实时传输' &&
      firstTechnical['prompt-contract'] === PROMPT_CONTRACT_DIGEST && firstTechnical['plan-envelope'] === prepared.planEnvelope.digest &&
      firstTechnical['material-fields'] === PLAN_MATERIAL_FIELDS.join('、') &&
      firstTechnical['plan-versions'] === `版本 1 · bound · ${prepared.planEnvelope.digest}` &&
      firstTechnical['not-do'] === prepared.namedNonEffects.join('；') &&
      firstTechnical['selected-range'] === undefined && firstTechnical['reuse-plan'] === undefined,
    'analysis-drawer-full-plan', firstFull);

    await assertRenderer(renderer, `${AUTHORIZE_LABELED_BUTTONS}===0`, 'analysis-bar-no-authorize-label');

    at('authorize-dispatch');
    cancellation.throwIfRequested();
    // Synchronized delta with Issue #420 (S74a A2): one activation of the bar's 开始任务 records the
    // authorization and the Run and hands it to the execution owner's governor; ②A beside the drawer follows the Run.
    await waitFor(renderer, `['settled','failed','interrupted'].includes(document.querySelector('.baseline-analysis-card')?.dataset.analysisState)`, 'run-settled', 180_000);
    await assertRenderer(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, 'run-settled-state');
    cancellation.throwIfRequested();

    at('result-set-revision');
    const settled = await readBaseline(renderer);
    requireJourney(settled?.state === 'settled' && settled.stateLabel === '已形成结果集修订版' && settled.taskIntent?.taskIntentId === prepared.taskIntent.taskIntentId &&
      settled.checkpoint?.revisionId === prepared.checkpoint.revisionId && settled.planEnvelope?.digest === prepared.planEnvelope.digest &&
      UUID_PATTERN.test(settled.authorization?.authorizationId) && settled.authorization?.origin === 'standard-direct' &&
      settled.authorization?.authority === 'standard-direct-dispatch' && settled.authorization?.planEnvelopeDigest === prepared.planEnvelope.digest &&
      UUID_PATTERN.test(settled.run?.runRecordId) && settled.run?.state === 'completed-with-gaps' && settled.run?.stateLabel === '已完成 · 1/8 个单元未读成' &&
      JSON.stringify(settled.run?.transitions?.map((transition) => transition.state)) === JSON.stringify(['authorized', 'admitted', 'executing', 'completed-with-gaps']) &&
      settled.run?.blockedReasons === null && settled.actions?.canPrepare === false && settled.actions?.canAuthorize === false,
    'settled-run-record', { state: settled?.state, stateLabel: settled?.stateLabel, authorization: settled?.authorization, run: settled?.run, actions: settled?.actions });
    const attempt = settled.run.attempt;
    requireJourney(UUID_PATTERN.test(attempt?.attemptId) &&
      sameRecord(attempt?.credentialReadinessCheck, { slot: 'deepseek-api-key', readiness: 'missing', valueReleased: false }) &&
      attempt?.executionBinding?.attemptId === attempt.attemptId && DIGEST_PATTERN.test(attempt.executionBinding?.bindingDigest) &&
      UUID_PATTERN.test(attempt.executionBinding?.harnessSessionId) && attempt.executionBinding?.route === 'ai7-local-deterministic' &&
      attempt.executionBinding?.model === 'ai7-deterministic-fixture' && attempt.executionBinding?.fixtureIdentity === FIXTURE_IDENTITY &&
      attempt.executionBinding?.fixtureSha256 === fixtureDigest && attempt.executionBinding?.promptContractDigest === PROMPT_CONTRACT_DIGEST &&
      attempt.executionBinding?.planEnvelopeDigest === prepared.planEnvelope.digest && attempt.executionBinding?.coverageManifestDigest === manifest.digest &&
      attempt.executionBinding?.behaviorCompositionDigest === prepared.planEnvelope.behaviorCompositionDigest && attempt.executionBinding?.compositionVersion === 2 &&
      attempt.executionBinding?.nativeCarrierSha256 === NATIVE_CARRIER_DIGEST && attempt.executionBinding?.sidecarRevision === 2 &&
      attempt.spans?.length === SAMPLE1_UNITS &&
      JSON.stringify(attempt.spans.map((span) => span.unitOrdinal)) === JSON.stringify([1, 2, 3, 4, 5, 6, 7, 8]) &&
      attempt.spans.every((span) => span.harnessSessionId === attempt.executionBinding.harnessSessionId && span.endSeq > span.startSeq),
    'settled-execution-binding', { fixtureDigest, attempt });
    const revision = settled.resultSetRevision;
    requireRevisionShape(revision, prepared, attempt, fixtureDigest, 'revision');
    requireJourney(revision.freshness.state === 'current' && revision.freshness.currentRevisionId === prepared.checkpoint.revisionId &&
      revision.freshness.currentJournalSequence === 0 && revision.provenance.runRecordId === settled.run.runRecordId, 'revision-current');
    requireJourney(UUID_PATTERN.test(settled.taskOutcome?.outcomeId) && settled.taskOutcome?.classification === 'completed-with-gaps' &&
      settled.taskOutcome?.label === '已完成 · 1/8 个单元未读成' && settled.taskOutcome?.resultSetRevisionId === revision.revisionId &&
      typeof settled.taskOutcome?.safeNextAction === 'string' && settled.taskOutcome.safeNextAction.length > 0, 'settled-task-outcome', settled.taskOutcome);
    // Synchronized delta with Issue #418: the drawer beside ②A followed the Task to its end, reading the
    // plan again as the Run moved, and now states the authorization and the Run it bound.
    const settledDrawer = await drawerShowing(renderer, prepared.taskIntent.taskIntentId, 'settled', 'analysis-drawer-settled');
    requireJourney(settledDrawer?.pill === '已完成 · 1/8 个单元未读成' && settledDrawer.version === '1' &&
      settledDrawer.technical.authorization?.startsWith(`${settled.authorization.authorizationId} · standard-direct · standard-direct-dispatch · `) &&
      settledDrawer.technical['run-record']?.startsWith(`${settled.run.runRecordId} · completed-with-gaps · `) &&
      settledDrawer.technical['plan-versions'] === `版本 1 · bound · ${prepared.planEnvelope.digest}`, 'analysis-drawer-settled-plan', settledDrawer);
    await assertRenderer(renderer, `(() => {
      const card=document.querySelector('.baseline-analysis-card');
      if(!card) return false;
      const axis=(name)=>card.querySelector('[data-analysis-axis='+JSON.stringify(name)+']')?.dataset.axisState;
      const buttons=Array.from(card.querySelectorAll('button'));
      return card.dataset.runState==='completed-with-gaps' && card.dataset.resultRevisionId===${JSON.stringify(revision.revisionId)} &&
        card.dataset.resultRevisionDigest===${JSON.stringify(revision.digest)} && card.dataset.taskOutcomeId===${JSON.stringify(settled.taskOutcome.outcomeId)} &&
        card.dataset.freshnessState==='current' && card.dataset.gapCount==='1' && card.dataset.conflictCount==='4' &&
        card.querySelectorAll('[data-analysis-axis]').length===4 && axis('coverage')==='partial' && axis('reducer-closure')==='closed-with-gaps' &&
        axis('freshness')==='current' && axis('assurance')==='qualified-with-open-conflicts' &&
        card.querySelectorAll('[data-analysis-gap-unit]').length===1 && card.querySelector('[data-analysis-gap-unit="2"][data-analysis-gap-code="adapter-failure"]')!==null &&
        !card.querySelector('.analysis-conflict-list, .analysis-unresolved-list, [data-analysis-conflict-kind]') &&
        card.querySelector('[data-analysis-axis="assurance"] button[data-analysis-action="open-review"]')?.textContent==='打开审阅' &&
        card.querySelectorAll('[data-analysis-unit]').length===${SAMPLE1_UNITS} && card.querySelector('[data-analysis-unit="2"][data-analysis-unit-state="gap"]')!==null &&
        card.querySelectorAll('[data-analysis-unit][data-analysis-unit-state="closed"]').length===${SAMPLE1_UNITS - 1} &&
        card.textContent.includes(${JSON.stringify(ASSURANCE_STATEMENT)}) && card.textContent.includes(${JSON.stringify(revision.revisionId)}) &&
        card.textContent.includes(${JSON.stringify(revision.digest)}) && card.textContent.includes('已完成 · 1/8 个单元未读成') &&
        buttons.length>0 && buttons.some((button)=>button.dataset.analysisAction==='return-to-range') && ${ONLY_ANALYSIS_ACTIONS} &&
        card.querySelector('[data-update-action="sync-current"][data-update-available="false"]')!==null &&
        card.querySelector('[data-update-action="reanalyze-book"][data-update-available="true"]')!==null &&
        card.querySelector('.analysis-history')?.dataset.historyCount==='1' &&
        !card.querySelector('[data-analysis-action="prepare"], [data-analysis-action="authorize"]');
    })()`, 'settled-overview-surface');

    // Synchronized delta (#406), V2-UX-ANALYSIS-025 and V2-UX-LAYER-008: the settled revision reads as
    // ②A's seven tabs with 梗概 selected, four sentences in editorial Chinese under their fixed
    // headings, and the contradictions counted and pointed at 审阅 rather than listed. The decision
    // layer of 梗概 carries no block identifier, digest or unit name; the technical layer, closed, still
    // carries every exact value the assertion above pins. It stays inside `result-set-revision`:
    // reading the settled revision's own surface is what that stage already is.
    // Synchronized delta with Issue #417 (V2-UX-REV-011): the leads are listed in neither layer any more —
    // 审阅's 情节逻辑与前后一致 makes each one a 批注 — and ②A keeps their counts: the card's
    // data-conflict-count, the 可信程度 sentence, the technical assurance row, and a working 打开审阅.
    const leads = revision.assurance.unresolvedConflictCount + revision.assurance.crossUnitFindingCount;
    await assertRenderer(renderer, `(() => {
      const card=document.querySelector('.baseline-analysis-card');
      const tabs=Array.from(card?.querySelectorAll('[role="tablist"] > [role="tab"]')??[]);
      const panels=Array.from(card?.querySelectorAll('[role="tabpanel"]')??[]);
      if(JSON.stringify(tabs.map((tab)=>tab.textContent))!==${JSON.stringify(JSON.stringify(ANALYSIS_TAB_LABELS))} || panels.length!==8) return false;
      if(tabs.filter((tab)=>tab.getAttribute('aria-selected')==='true').length!==1 || tabs[0].getAttribute('aria-selected')!=='true' || card.dataset.analysisTab!=='synopsis') return false;
      if(panels.filter((panel)=>!panel.hidden).length!==1 || panels[0].hidden || tabs.some((tab,index)=>tab.getAttribute('aria-controls')!==panels[index].id || (tab.tabIndex===0)!==(index===0))) return false;
      const synopsis=card.querySelector('[data-analysis-panel="synopsis"]');
      const axes=Array.from(synopsis.querySelectorAll('[data-analysis-axis]'));
      if(JSON.stringify(axes.map((axis)=>axis.querySelector('h5')?.textContent))!==${JSON.stringify(JSON.stringify(ANALYSIS_SENTENCE_HEADINGS))}) return false;
      const sentence=(axis)=>axes.find((item)=>item.dataset.analysisAxis===axis)?.querySelector('.analysis-axis-sentence')?.textContent??'';
      const technical=synopsis.querySelector('details.analysis-revision-technical');
      if(!(technical instanceof HTMLDetailsElement) || (technical.open && !technical.hidden)) return false;
      const decision=synopsis.cloneNode(true);
      for(const details of decision.querySelectorAll('details')) details.remove();
      return sentence('coverage')===${JSON.stringify(`全稿分成 ${revision.coverage.unitsTotal} 个阅读范围，已读完 ${revision.coverage.unitsClosed} 个；还有 ${revision.coverage.gapCount} 个没有读成，在「各章」里标为尚未分析。`)} &&
        sentence('freshness')===${JSON.stringify(`这份分析读的是 ${revision.manuscriptPin.revisionLabel}，稿件此后没有改动。`)} &&
        sentence('reducer-closure').includes('没有读成的范围不在其中') &&
        sentence('assurance').startsWith(${JSON.stringify(ASSURANCE_STATEMENT)}) &&
        sentence('assurance').includes(${JSON.stringify(`另有 ${leads} 处前后不一致的线索、${revision.assurance.unresolvedItemCount} 项未决事项，归入审阅的「情节逻辑与前后一致」`)}) &&
        axes.every((axis)=>!axis.querySelector('.analysis-axis-next')) &&
        decision.querySelector('.analysis-synopsis')?.textContent===${JSON.stringify(revision.synthesis.synopsis)} &&
        !/blk_|[0-9a-f]{64}/u.test(decision.textContent) && !/单元|Revision|归约|reducer|摘要/u.test(axes.map((axis)=>axis.textContent).join('')) &&
        !decision.querySelector('.analysis-conflict-list, .analysis-unresolved-list, [data-analysis-conflict-kind]') &&
        !technical.querySelector('.analysis-conflict-list, .analysis-unresolved-list, [data-analysis-conflict-kind]') &&
        technical.textContent.includes(${JSON.stringify(`${revision.assurance.unresolvedConflictCount} 处未解决冲突 · ${revision.assurance.unresolvedItemCount} 项未解决事项`)}) &&
        axes.find((axis)=>axis.dataset.analysisAxis==='assurance')?.querySelector('button[data-analysis-action="open-review"]')?.textContent==='打开审阅' &&
        technical.textContent.includes(${JSON.stringify(revision.digest)}) && technical.textContent.includes(${JSON.stringify(revision.coverageManifestDigest)}) &&
        card.querySelectorAll('[data-analysis-panel="chapters"] [data-analysis-unit] > h5').length===${SAMPLE1_UNITS} &&
        card.querySelector('[data-analysis-panel="chapters"] [data-analysis-unit="2"] .attention-note')?.textContent.startsWith('尚未分析：') &&
        card.querySelectorAll('[data-analysis-panel="events"] .analysis-event-list > li').length===${revision.synthesis.events.length || 1} &&
        card.querySelectorAll('[data-analysis-panel="relationships"] .analysis-relationship-list > li').length===${revision.synthesis.relationships.length || 1} &&
        card.querySelectorAll('[data-analysis-panel="settings"] .analysis-setting-list > li').length===${revision.synthesis.settingClaims.length || 1};
    })()`, 'analysis-decision-layer-surface');

    // A tab is chosen with the keyboard as a tab list is (arrow keys, one tab stop), and the choice
    // survives the card's next re-render; the first tab is restored so the rest of the Journey reads
    // the card exactly as an editor who never touched the tabs would.
    await assertRenderer(renderer, `(() => {
      const card=document.querySelector('.baseline-analysis-card');
      const first=card?.querySelector('[role="tab"][data-analysis-tab="synopsis"]');
      if(!(first instanceof HTMLButtonElement)) return false;
      first.focus();
      first.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));
      const second=card.querySelector('[role="tab"][data-analysis-tab="entities"]');
      const moved=document.activeElement===second && second.getAttribute('aria-selected')==='true' && card.dataset.analysisTab==='entities' &&
        !card.querySelector('[data-analysis-panel="entities"]').hidden && card.querySelector('[data-analysis-panel="synopsis"]').hidden;
      second.dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true,cancelable:true}));
      return moved && document.activeElement===first && card.dataset.analysisTab==='synopsis';
    })()`, 'analysis-tabs-keyboard');

    // V2-UX-LAYER-006 and 008 on the card's provenance lists (#333). The Decision Layer reads an entity's
    // provenance as its units and a block count, so no identifier wall interrupts the list; the exact
    // ranges are still carried, unabridged, in the one disclosure the list closes with. Synchronized
    // delta with Issue #417 (V2-UX-REV-011): the conflict list this assertion also read is gone from ②A —
    // each conflict is a lead 批注 of 审阅's 情节逻辑与前后一致 now, whose body names its kind in the
    // same CONFLICT_KIND_LABELS words — so only the entity half remains here.
    const provenanceEntity = revision.synthesis.entities.find((entity) => entity.sourceRanges.length > 0);
    const provenanceBlockId = provenanceEntity?.sourceRanges[0]?.blockId;
    const provenanceUnits = [...new Set(provenanceEntity?.unitOrdinals ?? [])].sort((left, right) => left - right).join('、');
    const provenanceBlocks = new Set((provenanceEntity?.sourceRanges ?? []).map((range) => range.blockId)).size;
    requireJourney(provenanceEntity !== undefined && provenanceUnits.length > 0 && revision.conflicts.length > 0,
      'provenance-projection', { entity: provenanceEntity, conflict: revision.conflicts[0] });
    await assertRenderer(renderer, `(() => {
      const card=document.querySelector('.baseline-analysis-card');
      const entityList=card?.querySelector('[data-analysis-panel="entities"] .analysis-entity-list');
      const entity=Array.from(entityList?.children??[]).find((item)=>item.textContent.startsWith(${JSON.stringify(`${provenanceEntity.name}（`)}));
      const entityExact=entityList?.nextElementSibling;
      if(!(entity instanceof HTMLElement) || !(entityExact instanceof HTMLDetailsElement)) return false;
      return entity.querySelector('span')?.textContent.trimEnd().endsWith(${JSON.stringify(`）· 来自单元 ${provenanceUnits} · ${provenanceBlocks} 个段落`)}) &&
        !entity.textContent.includes('person') && entity.textContent.includes('（') &&
        !entityList.textContent.includes('blk_') && (!entityExact.open || entityExact.hidden) &&
        entityExact.querySelector('dl > dd.technical-identity')!==null &&
        entityExact.textContent.includes(${JSON.stringify(provenanceBlockId)}) &&
        !card.querySelector('.analysis-conflict-list, [data-analysis-conflict-kind]');
    })()`, 'analysis-provenance-surface');

    await assertRenderer(renderer, `!document.querySelector('.book-analysis .workbench-actions') && !!document.querySelector('[data-nav-book-section="manuscript"]') && !!document.querySelector('[data-nav-book-section="overview"]')`, 'workbench-sidebar-navigation');

    // The Run Liveness Signal, asserted where this Journey is deterministic: after settlement. While
    // the card is `executing` the runner may see the signal line, but a deterministic Run settles too
    // fast to require catching it, so the pass never depends on that. What must hold once the Run has
    // stopped is that the signal ended with it, that no status toast still claims the Run entered the
    // scheduler, and that the Run Record answers "when" in local time with the exact instant beside it.
    // It stays inside the `result-set-revision` stage: `e2e/controller.mjs` pins this Journey's stage
    // names, and reading the settled Run's own surface is what that stage already is.
    const lastTransition = settled.run.transitions[settled.run.transitions.length - 1];
    await assertRenderer(renderer, `(() => {
      const card=document.querySelector('.baseline-analysis-card');
      if(!card) return false;
      const row=card.querySelector('[data-run-last-transition-at]');
      const exact=row?.querySelector('.technical-identity');
      if(!(row instanceof HTMLElement) || !(exact instanceof HTMLElement)) return false;
      const decision=row.textContent.replace(exact.textContent,'');
      return !card.querySelector('.analysis-progress') &&
        !(document.querySelector('#persistence-status')?.textContent ?? '').includes('已进入调度器') &&
        row.dataset.runLastTransitionAt===${JSON.stringify(lastTransition.recordedAt)} &&
        exact.textContent===${JSON.stringify(lastTransition.recordedAt)} &&
        decision!==${JSON.stringify(lastTransition.recordedAt)} &&
        /^\\d{4}\\/\\d{2}\\/\\d{2}\\s\\d{2}:\\d{2}:\\d{2}\\s·\\s${lastTransition.state}$/u.test(decision);
    })()`, 'run-liveness-settled-surface');

    // V2-UX-LAYER-004 on the Run timeline, asserted on both layers as V2-UX-LAYER-008 requires: every
    // entry reads as local date and time, and the exact instant it was recorded at is still carried
    // beside it in the technical layer. Transition entries are filtered by kind and stay in sequence
    // order, because the timeline sorts by recorded instant and breaks ties by sequence.
    await assertRenderer(renderer, `(() => {
      const items=Array.from(document.querySelectorAll('.analysis-timeline [data-timeline-kind="transition"]'));
      const exact=${JSON.stringify(settled.run.transitions.map((transition) => transition.recordedAt))};
      if(items.length!==exact.length) return false;
      return items.every((item,index)=>{
        const instant=item.querySelector('.technical-identity');
        if(!(instant instanceof HTMLElement) || instant.textContent!==exact[index]) return false;
        const decision=item.textContent.replace(instant.textContent,'');
        return /\\d{4}\\/\\d{2}\\/\\d{2}\\s\\d{2}:\\d{2}:\\d{2}/u.test(decision) && !decision.includes(exact[index]);
      });
    })()`, 'run-timeline-local-time-with-exact-instant');

    at('analysis-bar-started');
    // Issue #420 (S74a, AUTH-007): once started, the bar is the Run's state — `已完成` now — with the way to
    // the Run's surface and nothing that would start it again; the status line never claims a state the
    // Run has left (V2-UX-LIVE-004).
    const startedDrawer = await drawerShowing(renderer, prepared.taskIntent.taskIntentId, 'settled', 'analysis-bar-started-drawer');
    requireJourney(startedDrawer?.bar?.state === 'started' && startedDrawer.bar.start === 'started' && startedDrawer.bar.status === '已完成' &&
      startedDrawer.bar.statement === null && barActions(startedDrawer) === 'redo:重新开始…:enabled|run-link:查看运行:enabled' && startedDrawer.actions === 0,
    'analysis-bar-started', startedDrawer?.bar);
    await assertRenderer(renderer, `!['正在开始任务…','已进入调度器'].some((text)=>(document.querySelector('#persistence-status')?.textContent??'').includes(text))`, 'analysis-bar-status-settled');

    // Synchronized delta (#274): after the unit stage, the same Run asked the model once more about
    // the whole book and recorded typed cross-unit findings beside the three deterministic kinds. The
    // Overview's rendering of them is S42b, so everything asserted here is at the projection level.
    at('cross-unit-reduction');
    cancellation.throwIfRequested();
    requireJourney(revision.crossUnitReduction?.state === 'closed' && revision.crossUnitReduction?.reason === null &&
      DIGEST_PATTERN.test(revision.crossUnitReduction?.requestDigest) &&
      revision.crossUnitReduction?.usage?.inputTokens > 0 && revision.crossUnitReduction?.usage?.outputTokens > 0 &&
      revision.crossUnitFindings?.length === revision.crossUnitReduction.findingCount && revision.crossUnitFindings.length > 0 &&
      revision.assurance?.crossUnitFindingCount === revision.crossUnitFindings.length,
    'cross-unit-reduction-closed', { crossUnitReduction: revision.crossUnitReduction, findingCount: revision.crossUnitFindings?.length });
    // The stage is the fourth of five, closed over the seven units that closed, and the deterministic
    // pass before it kept its three kinds in their order.
    requireJourney(JSON.stringify(revision.reducerClosure.stages.map((stage) => stage.stage)) === JSON.stringify(REDUCER_STAGES) &&
      sameRecord(revision.reducerClosure.stages[3], { stage: 'cross-unit-reduction', state: 'closed', inputCount: SAMPLE1_UNITS - 1 }) &&
      JSON.stringify(revision.conflicts.map((conflict) => conflict.kind)) === JSON.stringify(['unit-reported', 'alias-collision', 'entity-kind-divergence', 'setting-claim-divergence']) &&
      revision.assurance.unresolvedConflictCount === revision.conflicts.length,
    'cross-unit-reduction-stage', { stages: revision.reducerClosure.stages, conflictKinds: revision.conflicts.map((conflict) => conflict.kind) });
    // Every finding is one of the four kinds, names two distinct units of this manifest, and cites only
    // blocks those units own — the fixture wrote positions, and the Run resolved this import's identities.
    const crossUnitUnits = new Set();
    requireJourney(revision.crossUnitFindings.every((finding) => {
      if (!CROSS_UNIT_FINDING_KINDS.includes(finding.kind) || typeof finding.description !== 'string' || finding.description.length === 0) return false;
      if (!['high', 'medium', 'low'].includes(finding.confidence)) return false;
      const sideUnits = finding.sides.map((side) => side.unitOrdinal);
      if (finding.sides.length < 2 || new Set(sideUnits).size < 2) return false;
      if (JSON.stringify(finding.unitOrdinals) !== JSON.stringify(Array.from(new Set(sideUnits)).sort((left, right) => left - right))) return false;
      for (const side of finding.sides) {
        const unit = manifest.units[side.unitOrdinal - 1];
        if (unit === undefined || !revision.units.some((item) => item.unitOrdinal === side.unitOrdinal && item.state === 'closed')) return false;
        if (side.sourceRanges.length === 0 || !side.sourceRanges.every((range) => unit.blockIds.includes(range.blockId))) return false;
        crossUnitUnits.add(side.unitOrdinal);
      }
      return true;
    }) && crossUnitUnits.size >= 2 && !revision.crossUnitFindings.some((finding) => JSON.stringify(finding).includes('{{unit:')),
    'cross-unit-finding-lineage', { findings: revision.crossUnitFindings });
    // A model-driven finding never joined the conflict list and never touched a unit result: the two
    // readings stay separate records of separate passes.
    requireJourney(revision.conflicts.every((conflict) => !CROSS_UNIT_FINDING_KINDS.includes(conflict.kind)) &&
      revision.units.every((unit) => !JSON.stringify(unit).includes('crossUnit')), 'cross-unit-findings-are-not-conflicts');

    // Synchronized delta (#275): after the reduction the same Run re-read each of its findings against
    // the blocks of the unit that finding is anchored in, and recorded a disposition for each. The
    // Overview's rendering of them is S42b, so everything asserted here is at the projection level.
    at('assurance-sampling');
    cancellation.throwIfRequested();
    // The findings as they stand before the sampling component is considered at all; the sample must
    // leave them byte-identical, which is ADR 0066's "never edits, deletes, or reorders findings".
    const findingsBeforeSampling = JSON.stringify(revision.crossUnitFindings);
    const assuranceSample = revision.assuranceSample;
    requireJourney(assuranceSample?.state === 'closed' && assuranceSample?.reason === null && DIGEST_PATTERN.test(assuranceSample?.seed) &&
      assuranceSample?.size === revision.crossUnitFindings.length && assuranceSample?.candidateCount === revision.crossUnitFindings.length &&
      assuranceSample?.usage?.inputTokens > 0 && assuranceSample?.usage?.outputTokens > 0 &&
      sameRecord(revision.reducerClosure.stages[5], { stage: 'assurance-sampling', state: 'closed', inputCount: assuranceSample.candidateCount }),
      'assurance-sample-closed', { assuranceSample, stages: revision.reducerClosure.stages });

    // The seed is reproducible from content alone — the manifest's unit content digests in ordinal
    // order and the revision's own findings at their positions, never a minted identity or a `ref`
    // (revision 3). An editor holding only what the revision discloses can redraw the identical sample
    // and check that this is the set that was asked about.
    const unitDigests = manifest.units.map((unit) => unit.digest);
    const candidates = revision.crossUnitFindings.map((finding, index) => ({
      position: index + 1, unitOrdinal: finding.sides[0].unitOrdinal, tier: finding.confidence, text: finding.description,
    }));
    const findingsDigest = sha256Hex(canonicalJson(candidates));
    requireJourney(assuranceSample.seed === sha256Hex(canonicalJson({ unitDigests, findingsDigest })) &&
      !JSON.stringify(candidates).includes('blk_'),
      'assurance-sample-seed-redrawn', { seed: assuranceSample.seed, unitDigests, findingsDigest });

    // Exact sample1 is one structural section, so the stratum is one; every section holding a finding
    // contributes at least one disposition, and here that is the whole sample.
    const sections = new Set(revision.crossUnitFindings.map((finding) => manifest.units[finding.sides[0].unitOrdinal - 1].sectionOrdinal));
    requireJourney(assuranceSample.strata.length === sections.size &&
      assuranceSample.strata.every((stratum) => sections.has(stratum.sectionOrdinal) && stratum.sampled >= 1 && stratum.sampled <= stratum.candidates) &&
      assuranceSample.strata.reduce((total, stratum) => total + stratum.sampled, 0) === assuranceSample.size &&
      [...sections].every((sectionOrdinal) => assuranceSample.dispositions.some((entry) =>
        manifest.units[entry.unitOrdinal - 1].sectionOrdinal === sectionOrdinal)),
      'assurance-sample-strata', { strata: assuranceSample.strata, sections: [...sections] });

    // One disposition per drawn finding, each naming its finding by `ref` at that finding's own anchor
    // unit and tier, and exactly one of them is the fixture-driven `需降级` with a stated reason.
    const downgraded = assuranceSample.dispositions.filter((entry) => entry.disposition === '需降级');
    requireJourney(assuranceSample.dispositions.length === assuranceSample.size &&
      new Set(assuranceSample.dispositions.map((entry) => entry.ref)).size === assuranceSample.size &&
      assuranceSample.dispositions.every((entry) => {
        const finding = revision.crossUnitFindings[Number(entry.ref)];
        if (finding === undefined || !['成立', '需降级', '应删除'].includes(entry.disposition)) return false;
        if (typeof entry.reason !== 'string' || entry.reason.length === 0) return false;
        return entry.unitOrdinal === finding.sides[0].unitOrdinal && entry.tier === finding.confidence;
      }) &&
      downgraded.length === 1 && downgraded[0].reason.length > 0 &&
      revision.crossUnitFindings[Number(downgraded[0].ref)]?.kind === 'continuity-break',
      'assurance-sample-dispositions', { dispositions: assuranceSample.dispositions });

    // Estimated precision per tier of the sampled set: upheld over sampled, `成立` only, two decimals.
    requireJourney(assuranceSample.precision.length > 0 &&
      assuranceSample.precision.every((entry) => {
        const ofTier = assuranceSample.dispositions.filter((disposition) => disposition.tier === entry.tier);
        const upheld = ofTier.filter((disposition) => disposition.disposition === '成立').length;
        return entry.sampled === ofTier.length && entry.upheld === upheld &&
          entry.estimate === Math.round((upheld / ofTier.length) * 100) / 100;
      }) &&
      assuranceSample.precision.reduce((total, entry) => total + entry.sampled, 0) === assuranceSample.size &&
      revision.assurance.sampledPrecision?.size === assuranceSample.size &&
      revision.assurance.sampledPrecision?.upheld === assuranceSample.dispositions.filter((entry) => entry.disposition === '成立').length &&
      revision.assurance.label.includes(`· 抽样 ${assuranceSample.size} 条 · 估计精度 ${revision.assurance.sampledPrecision.estimate.toFixed(2)}`),
      'assurance-sample-precision', { precision: assuranceSample.precision, sampledPrecision: revision.assurance.sampledPrecision, label: revision.assurance.label });

    // No finding was edited, deleted, reordered, or re-ranked by a disposition, and the axis state the
    // reducers gave this Run is untouched: a sample is evidence about findings, never a verdict.
    const revisionAgain = (await readBaseline(renderer)).resultSetRevision;
    requireJourney(JSON.stringify(revisionAgain.crossUnitFindings) === findingsBeforeSampling &&
      revisionAgain.assurance.state === 'qualified-with-open-conflicts' &&
      revisionAgain.assurance.crossUnitFindingCount === revision.crossUnitFindings.length &&
      revisionAgain.assurance.unresolvedConflictCount === revision.conflicts.length &&
      !JSON.stringify(revisionAgain.crossUnitFindings).includes('disposition') &&
      revisionAgain.units.every((unit) => !JSON.stringify(unit).includes('assurance')),
      'assurance-sample-edits-nothing', { crossUnitFindings: revisionAgain.crossUnitFindings });

    // Synchronized delta (#276): the same Run left one durable Run Report inside its Task Outcome.
    // Opening it from the Overview and the Task Outcome is S44b, so everything asserted here is at the
    // projection level. No request-count pin moves: the reflection turn dispatches after the revision
    // is persisted, so `revision.usage.requests` stays at SAMPLE1_UNITS + 1 + SAMPLING_TURNS.
    at('run-report');
    cancellation.throwIfRequested();
    const report = settled.taskOutcome?.report;
    requireJourney(report?.schema === 'ai7.analysis.run-report/1' && settled.taskOutcome?.reportAbsentReason === null &&
      report.runRecordId === settled.run.runRecordId && report.taskIntentId === settled.taskIntent.taskIntentId &&
      report.attemptId === attempt.attemptId && report.resultSetRevisionId === revision.revisionId &&
      report.classification === 'completed-with-gaps' && typeof report.recordedAt === 'string',
      'run-report-bound', { report: report === undefined ? null : { ...report, unitRows: undefined } });

    // The four declared stages, each with the instants the execution owner itself took. Nothing here
    // comes from the Harness Session Ledger, which is the boundary this slice's stop condition draws.
    requireJourney(canonicalJson(report.stages.map((stage) => stage.stage)) ===
        canonicalJson(['units', 'cross-unit-reduction', 'assurance-sampling', 'reduction']) &&
      canonicalJson(report.stages.map((stage) => stage.state)) ===
        canonicalJson(['closed-with-gaps', 'closed', 'closed', 'closed']) &&
      report.stages.every((stage) => Number.isInteger(stage.wallMs) && stage.wallMs >= 0 &&
        typeof stage.startedAt === 'string' && typeof stage.settledAt === 'string'),
      'run-report-stages', { stages: report.stages });

    // Usage per stage reconciles with the revision field by field, and the reflection's own sits beside
    // it rather than inside it: the revision was persisted before that turn was ever dispatched.
    const summedUsage = ['units', 'cross-unit-reduction', 'assurance-sampling'].reduce((total, stage) => ({
      requests: total.requests + report.usagePerStage[stage].requests,
      inputTokens: total.inputTokens + report.usagePerStage[stage].inputTokens,
      outputTokens: total.outputTokens + report.usagePerStage[stage].outputTokens,
    }), { requests: 0, inputTokens: 0, outputTokens: 0 });
    requireJourney(sameRecord(summedUsage, {
      requests: revision.usage.requests, inputTokens: revision.usage.inputTokens, outputTokens: revision.usage.outputTokens,
    }) &&
      revision.usage.requests === SAMPLE1_UNITS + 1 + SAMPLING_TURNS &&
      report.usagePerStage.units.requests === SAMPLE1_UNITS &&
      report.usagePerStage['cross-unit-reduction'].requests === 1 &&
      report.usagePerStage['assurance-sampling'].requests === SAMPLING_TURNS &&
      report.usagePerStage['run-report-reflection'].requests === 1,
      'run-report-usage-reconciles', { usagePerStage: report.usagePerStage, revisionUsage: revision.usage });

    // The unit accounting is the revision's own coverage and lineage, counted rather than restated.
    const reusedUnits = revision.lineage.filter((entry) => entry.kind === 'reused').length;
    requireJourney(sameRecord(report.units, {
      submitted: SAMPLE1_UNITS, reused: reusedUnits, recomputed: SAMPLE1_UNITS - reusedUnits,
      gaps: revision.gaps.length, retried: 0,
    }) &&
      report.units.reused === revision.coverage.unitsReused && report.units.gaps === revision.coverage.gapCount &&
      report.unitRows.length === revision.coverage.unitsTotal &&
      canonicalJson(report.unitRows.map((row) => [row.unitOrdinal, row.state, row.lineage])) ===
        canonicalJson(revision.units.map((unit, index) => [unit.unitOrdinal, unit.state, revision.lineage[index].kind])),
      'run-report-unit-accounting', { units: report.units, coverage: revision.coverage, unitRows: report.unitRows });

    // Every gap the revision carries appears exactly once, named by its stage and its classified code.
    requireJourney(canonicalJson(report.failures) ===
      canonicalJson(revision.gaps.map((gap) => ({ stage: 'units', code: gap.code, reason: gap.reason }))),
      'run-report-failures', { failures: report.failures, gaps: revision.gaps });

    // The assurance section is a copy of the revision's own sample, never a second draw.
    requireJourney(report.assurance.state === assuranceSample.state && report.assurance.seed === assuranceSample.seed &&
      report.assurance.size === assuranceSample.size && report.assurance.candidateCount === assuranceSample.candidateCount &&
      canonicalJson(report.assurance.precision) === canonicalJson(assuranceSample.precision) &&
      report.assurance.upheld === assuranceSample.dispositions.filter((entry) => entry.disposition === '成立').length,
      'run-report-assurance', { assurance: report.assurance, sample: assuranceSample });

    // The `if redone` list closed from its fixture entry, and names no block, no finding, and no
    // quotation — the message it answered carried none of the three, only counts and codes.
    requireJourney(report.ifRedone.state === 'closed' && report.ifRedone.reason === null &&
      report.ifRedone.items.length >= 1 && report.ifRedone.items.length <= 10 &&
      report.ifRedone.items.every((item) => typeof item.suggestion === 'string' && item.suggestion.length > 0 &&
        typeof item.basis === 'string' && item.basis.length > 0 &&
        !/blk_[0-9a-f]{24}/u.test(`${item.suggestion}${item.basis}`) &&
        revision.crossUnitFindings.every((finding) =>
          !item.suggestion.includes(finding.description) && !item.basis.includes(finding.description))),
      'run-report-if-redone', { ifRedone: report.ifRedone });

    // The report's own digest is over its own canonical JSON, wall times and instants included. The
    // accounting digest beside it is over the stable part alone — and the proof that the clocks are
    // out of it is that the reflection closed at all: the fixture entry was keyed by a digest minted
    // from a different Run, on a different host, whose wall times were not these.
    const { reportDigest, modelLabel: _modelLabel, ...reportBody } = report;
    const reportJson = canonicalJson(reportBody);
    requireJourney(DIGEST_PATTERN.test(reportDigest) && reportDigest === sha256Hex(reportJson) &&
      DIGEST_PATTERN.test(report.accountingDigest) && report.accountingDigest !== reportDigest &&
      reportJson.includes('"wallMs"') && reportJson.includes('"startedAt"') && reportJson.includes('"settledAt"'),
      'run-report-digests', { reportDigest, accountingDigest: report.accountingDigest });

    // Synchronized delta (#406): the report is no longer readable only through the service. The Task
    // Outcome opens it under 历史与更新: closed by default, its decision layer in the editor's words —
    // the four stages by name and state, the reading ranges as one sentence of the record's own counts,
    // the sample, the failures, the adjustments and the `if redone` list — and its technical layer, one
    // step further, carrying both digests, the instants, the usage per stage and every per-range row.
    await assertRenderer(renderer, `(() => {
      const card=document.querySelector('.baseline-analysis-card');
      const outcome=card?.querySelector('[data-analysis-panel="history"] .analysis-outcome');
      const opened=outcome?.querySelector(':scope > details.analysis-run-report');
      if(!(opened instanceof HTMLDetailsElement) || opened.open) return false;
      const exact=opened.querySelector(':scope > details.technical-details');
      if(!(exact instanceof HTMLDetailsElement) || (exact.open && !exact.hidden)) return false;
      const decision=opened.cloneNode(true);
      for(const details of decision.querySelectorAll('details')) details.remove();
      const stages=Array.from(opened.querySelectorAll('[data-run-report-stage]'));
      return opened.dataset.runReportDigest===${JSON.stringify(reportDigest)} && opened.dataset.runReportRun===${JSON.stringify(report.runRecordId)} &&
        opened.dataset.runReportClassification==='completed-with-gaps' &&
        opened.querySelector(':scope > summary')?.textContent.startsWith('查看运行报告 · 已完成 · 1/8 个单元未读成 · ') &&
        JSON.stringify(stages.map((stage)=>[stage.dataset.runReportStage, stage.dataset.runReportStageState]))===${JSON.stringify(JSON.stringify(report.stages.map((stage) => [stage.stage, stage.state])))} &&
        stages[0].textContent.startsWith('逐个阅读范围分析：完成，有没读成的部分') && stages[1].textContent.startsWith('跨范围比对：完成') &&
        opened.querySelector('.analysis-run-report-units')?.textContent===${JSON.stringify(`共 ${report.units.submitted} 个阅读范围：沿用上一份 ${report.units.reused} 个，重新分析 ${report.units.recomputed} 个，其中 ${report.units.gaps} 个没有读成，${report.units.retried} 个安全重试过。`)} &&
        opened.querySelector('[data-run-report-if-redone]')?.dataset.runReportIfRedone===${JSON.stringify(report.ifRedone.state)} &&
        !/[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-|T\\d{2}:\\d{2}:\\d{2}/u.test(decision.textContent) &&
        exact.textContent.includes(${JSON.stringify(reportDigest)}) && exact.textContent.includes(${JSON.stringify(report.accountingDigest)}) &&
        exact.textContent.includes(${JSON.stringify(report.recordedAt)}) && exact.textContent.includes(${JSON.stringify(report.runRecordId)}) &&
        exact.textContent.includes(${JSON.stringify(`${report.usagePerStage.units.requests} 次模型请求 · 输入 ${report.usagePerStage.units.inputTokens} · 输出 ${report.usagePerStage.units.outputTokens}`)}) &&
        !outcome.querySelector(':scope > p.technical-identity') &&
        outcome.querySelector(':scope > details.technical-details')?.textContent.includes(${JSON.stringify(settled.taskOutcome.outcomeId)});
    })()`, 'run-report-surface');

    at('return-to-range');
    cancellation.throwIfRequested();
    const gapBlockId = revision.gaps[0].firstBlockId;
    await assertRenderer(renderer, `(() => { const button=document.querySelector('[data-analysis-gap-unit="2"] [data-analysis-action="return-to-range"]'); if(!(button instanceof HTMLButtonElement)||button.disabled||button.dataset.analysisBlockId!==${JSON.stringify(gapBlockId)})return false; button.click(); return true; })()`, 'return-to-range-click');
    await waitFor(renderer, `document.querySelector('[data-screen="editor"] [data-testid="manuscript-editor"] [data-block-id=${JSON.stringify(gapBlockId)}]')`, 'return-to-range-editor', 120_000);
    // Synchronized delta with Issue #409: the manuscript's position rail marks the range this analysis left
    // unread, on the chapter side of the track, and says why; a Book never analysed shows no such lane.
    await waitFor(renderer, `(() => { const track = document.querySelector('.rail-track'); const gaps = Array.from(track?.querySelectorAll('.rail-gap[data-rail-gap="uncovered"]') ?? []); return track?.dataset.railAnalysed === 'true' && gaps.length === 1 && gaps[0].title.startsWith('分析未覆盖：') && gaps[0].getBoundingClientRect().height >= 3; })()`, 'rail-marks-the-unread-range', 30_000);
    cancellation.throwIfRequested();
    await openAnalysisDestination(renderer, 'return-to-range-back');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, 'return-to-range-overview');
    const afterReturn = await readBaseline(renderer);
    requireJourney(JSON.stringify(afterReturn) === JSON.stringify(settled), 'return-to-range-read-only');

    at('restart-immutable');
    await closeOwnedBrowser();
    cancellation.throwIfRequested();
    // Reconstruct the accepted reader-93 encoding on an isolated copy, using the migration suite's
    // predecessor writer. This is historical fixture construction, not damage to a product record.
    at('historical-policy-fixture');
    const currentDataRoot = dataRoot;
    const currentShellRoot = shellRoot;
    const historicalDataRoot = resolve(runRoot, 'historical-policy-reader');
    await cp(currentDataRoot, historicalDataRoot, { recursive: true, filter: (source) => source !== currentShellRoot });
    const historicalHelper = resolve(runRoot, 'historical-policy-fixture.mjs');
    await build({ entryPoints: [resolve(ROOT, 'tests/support/pre94-policy-encoding.ts')], bundle: true,
      platform: 'node', format: 'esm', outfile: historicalHelper, logLevel: 'silent' });
    const { constructPre94PolicyEncoding } = await import(pathToFileURL(historicalHelper).href);
    const historicalDatabase = new DatabaseSync(resolve(historicalDataRoot, 'store', 'ai7.sqlite'));
    try { constructPre94PolicyEncoding(historicalDatabase); } finally { historicalDatabase.close(); }
    dataRoot = historicalDataRoot;
    try {
      shellRoot = await ensureCanonicalDataDirectory(dataRoot, 'shell');
      at('historical-policy-startup');
      await launchForCleanup();
      await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'historical-policy-ready');
      try {
        for (const [width, height, viewport] of [[1280, 800, 'wide'], [1008, 681, 'gate']]) {
          at(`historical-policy-result-${viewport}`);
          await renderer.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
          if (viewport === 'gate') {
            await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'historical-policy-return-library');
            await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'historical-policy-library');
          }
          await assertRenderer(renderer, `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(imported.bookId)}]'); if(!(button instanceof HTMLButtonElement))return false;button.click();return true; })()`, `historical-policy-open-${viewport}`);
          await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(imported.bookId)}]')`, `historical-policy-manuscript-${viewport}`);
          await openAnalysisDestination(renderer, `historical-policy-analysis-${viewport}`);
          await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, `historical-policy-visible-${viewport}`);
          const historical = await readBaseline(renderer);
          requireJourney(historical.resultSetRevision.revisionId === revision.revisionId &&
            sameRecord(historical.resultSetRevision.policyPin, { operationalScope: 'development-ci', providerProcessingVersion: 'v1', activePolicySetVersion: 'v19', liveTransmissions: 0 }) &&
            sameValue(historical.resultSetRevision.units, revision.units) && loopback.observedRequests() === 0, `historical-policy-read-${viewport}`);
        }
      } finally { await renderer.send('Emulation.clearDeviceMetricsOverride'); }
      await closeOwnedBrowser();
    } finally { dataRoot = currentDataRoot; shellRoot = currentShellRoot; }
    at('restart-immutable');
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'restart-ready');
    await assertRenderer(renderer, `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(imported.bookId)}]'); if(!(button instanceof HTMLButtonElement))return false; button.click(); return true; })()`, 'restart-open-book');
    // Synchronized delta with Issue #405: the Book route enters the manuscript now
    // (V2-UX-RET-002); since #406 this card lives on 资料与记录 › 分析, reached from the manuscript.
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(imported.bookId)}]')`, 'restart-open-book-manuscript');
    await openAnalysisDestination(renderer, 'restart-open-book-to-overview');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, 'restart-record-visible');
    const restarted = await readBaseline(renderer);
    requireJourney(JSON.stringify(restarted) === JSON.stringify(settled), 'restart-record-immutable');
    // Synchronized delta (#276): the Run Report is durable state, not a live computation, so it reads
    // back byte for byte — its own digest included — after the product has been closed and reopened.
    const restartedReport = restarted.taskOutcome?.report;
    requireJourney(restartedReport !== undefined && restartedReport !== null &&
      canonicalJson({ ...restartedReport, reportDigest: undefined, modelLabel: undefined }) === reportJson && restartedReport.modelLabel === report.modelLabel &&
      restartedReport.reportDigest === reportDigest && restarted.taskOutcome?.reportAbsentReason === null,
      'restart-run-report-identical', { reportDigest: restartedReport?.reportDigest, expected: reportDigest });
    cancellation.throwIfRequested();

    at('acknowledged-edit-stale');
    await saveEditorSuffix(renderer, '，J-04 结果集形成后的确认编辑', 1, cancellation);
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled' && document.querySelector('.baseline-analysis-card')?.dataset.freshnessState==='stale'`, 'stale-after-edit');
    const stale = await readBaseline(renderer);
    const staleRevision = stale?.resultSetRevision;
    requireRevisionShape(staleRevision, prepared, attempt, fixtureDigest, 'stale-revision');
    requireJourney(stale.checkpoint?.revisionId === settled.checkpoint.revisionId && stale.checkpoint?.revisionDigest === settled.checkpoint.revisionDigest &&
      stale.run?.runRecordId === settled.run.runRecordId && stale.taskOutcome?.outcomeId === settled.taskOutcome.outcomeId &&
      staleRevision.revisionId === revision.revisionId && staleRevision.digest === revision.digest &&
      staleRevision.freshness.state === 'stale' && staleRevision.freshness.boundRevisionId === revision.freshness.boundRevisionId &&
      staleRevision.freshness.boundRevisionDigest === revision.freshness.boundRevisionDigest &&
      staleRevision.freshness.currentJournalSequence === 1 && staleRevision.freshness.currentWorkingDigest !== revision.freshness.currentWorkingDigest &&
      JSON.stringify(staleRevision.coverage) === JSON.stringify(revision.coverage) &&
      JSON.stringify(staleRevision.reducerClosure) === JSON.stringify(revision.reducerClosure) &&
      JSON.stringify(staleRevision.assurance) === JSON.stringify(revision.assurance) &&
      JSON.stringify(staleRevision.gaps) === JSON.stringify(revision.gaps) && JSON.stringify(staleRevision.conflicts) === JSON.stringify(revision.conflicts) &&
      stale.actions?.canPrepare === false && stale.actions?.canAuthorize === false,
    'stale-independent-axis', { checkpoint: stale?.checkpoint, freshness: staleRevision?.freshness, previousFreshness: revision.freshness, actions: stale?.actions });
    await assertRenderer(renderer, `(() => { const card=document.querySelector('.baseline-analysis-card'); const axis=(name)=>card?.querySelector('[data-analysis-axis='+JSON.stringify(name)+']')?.dataset.axisState; return axis('freshness')==='stale' && axis('coverage')==='partial' && axis('reducer-closure')==='closed-with-gaps' && axis('assurance')==='qualified-with-open-conflicts' && card.dataset.resultRevisionId===${JSON.stringify(revision.revisionId)}; })()`, 'stale-overview-surface');

    at('update-controls-disclosed');
    cancellation.throwIfRequested();
    const controlsStale = stale.updateControls;
    // #988: an option's expected counts are derived only when it is picked, so each is read the way the chooser reads it.
    const staleRangePlans = [];
    for (const option of controlsStale?.actions?.['reanalyze-range']?.options ?? []) {
      staleRangePlans.push(await renderer.evaluate(`window.ai7.getBaselineAnalysisRangePlan(${JSON.stringify({ unitOrdinal: option.unitOrdinal })})`));
    }
    requireJourney(controlsStale?.target?.revisionId === revision.revisionId && controlsStale.target.ordinal === 1 && controlsStale.target.digest === revision.digest &&
      controlsStale.target.freshness === 'stale' && controlsStale.blockedByActiveRun === false &&
      controlsStale.working?.totalBlocks === SAMPLE1_BLOCKS && controlsStale.working?.unitCount === SAMPLE1_UNITS && controlsStale.working?.sectionCount === 1 &&
      controlsStale.working?.journalSequence === 1 && controlsStale.working?.branchId === settled.checkpoint.branchId &&
      controlsStale.working?.workingDigest === staleRevision.freshness.currentWorkingDigest &&
      controlsStale.actions?.['sync-current']?.available === true && controlsStale.actions['sync-current'].unavailableReason === null &&
      controlsStale.actions['sync-current'].goal === SYNC_GOAL && controlsStale.actions['sync-current'].label === '同步到当前稿件' &&
      sameRecord(controlsStale.actions['sync-current'].expected, { reused: 6, recomputed: 2, invalidated: 2, bypassed: 0 }) &&
      controlsStale.actions['reanalyze-range']?.available === true && controlsStale.actions['reanalyze-range'].expected === null &&
      controlsStale.actions['reanalyze-range'].goal === RANGE_GOAL && controlsStale.actions['reanalyze-range'].options?.length === SAMPLE1_UNITS &&
      controlsStale.actions['reanalyze-range'].options.every((option, index) => option.unitOrdinal === index + 1 &&
        option.startPosition === SAMPLE1_UNIT_RANGES[index][0] && option.endPosition === SAMPLE1_UNIT_RANGES[index][1] && option.sectionOrdinal === 1 &&
        typeof option.label === 'string' && !('expected' in option) &&
        sameRecord(staleRangePlans[index]?.selectedRange, { startPosition: option.startPosition, endPosition: option.endPosition }) &&
        staleRangePlans[index].expected.recomputed >= 2) &&
      // Against revision 1 the edited unit 1 and the gap unit 2 recompute in every mode; a range over unit 3 adds units 3 and 4.
      sameRecord(staleRangePlans[2]?.expected, { reused: 4, recomputed: 4, invalidated: 2, bypassed: 2 }) &&
      controlsStale.actions['reanalyze-book']?.available === true && controlsStale.actions['reanalyze-book'].goal === BOOK_GOAL &&
      sameRecord(controlsStale.actions['reanalyze-book'].expected, { reused: 0, recomputed: 8, invalidated: 2, bypassed: 6 }) &&
      controlsStale.providerConsequence.includes('0 次实时传输') && controlsStale.providerConsequence.includes('public-or-synthetic') &&
      controlsStale.successorBehavior.includes('后继修订版'),
    'update-controls-projection', controlsStale);
    await assertRenderer(renderer, `(() => {
      const section=document.querySelector('.baseline-analysis-card .analysis-update-controls');
      if(!section) return false;
      const action=(mode)=>section.querySelector('[data-update-action='+JSON.stringify(mode)+']');
      const sync=action('sync-current'), range=action('reanalyze-range'), whole=action('reanalyze-book');
      const radios=Array.from(section.querySelectorAll('input[name="analysis-range"]'));
      return section.dataset.updateTargetOrdinal==='1' && section.dataset.updateTargetRevisionId===${JSON.stringify(revision.revisionId)} &&
        section.dataset.updateTargetFreshness==='stale' && section.dataset.updateBlocked==='false' && section.dataset.workingUnits==='8' && section.dataset.workingBlocks==='97' &&
        sync?.dataset.updateAvailable==='true' && sync.dataset.expectedReused==='6' && sync.dataset.expectedRecomputed==='2' && sync.dataset.expectedInvalidated==='2' && sync.dataset.expectedBypassed==='0' &&
        sync.querySelector('[data-analysis-action="sync-current"]') instanceof HTMLButtonElement && !sync.querySelector('[data-analysis-action="sync-current"]').disabled &&
        range?.dataset.updateAvailable==='true' && radios.length===8 && radios.every((radio)=>!radio.checked && !radio.disabled) && !range.dataset.selectedRange &&
        range.querySelector('[data-analysis-action="reanalyze-range"]')?.disabled===true && range.querySelectorAll('.analysis-range-option label').length===8 &&
        whole?.dataset.updateAvailable==='true' && whole.dataset.expectedReused==='0' && whole.dataset.expectedRecomputed==='8' && whole.dataset.expectedInvalidated==='2' && whole.dataset.expectedBypassed==='6' &&
        !whole.querySelector('[data-analysis-action="reanalyze-book"]').disabled &&
        section.textContent.includes('0 次实时传输') && section.textContent.includes('public-or-synthetic') && section.textContent.includes(${JSON.stringify(revision.revisionId)}) &&
        section.textContent.includes(${JSON.stringify(SYNC_GOAL)}) && section.textContent.includes(${JSON.stringify(RANGE_GOAL)}) && section.textContent.includes(${JSON.stringify(BOOK_GOAL)}) &&
        section.textContent.includes('后继修订版') && !document.querySelector('[data-analysis-action="prepare"], [data-analysis-action="authorize"]');
    })()`, 'update-controls-surface');

    at('sync-current-prepare');
    cancellation.throwIfRequested();
    await startUpdate(renderer, 'sync-current', '同步到当前稿件', 'sync-click');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, 'sync-prepared', 120_000);
    const preparedSync = await readBaseline(renderer);
    const syncManifest = preparedSync?.coverageManifest;
    const syncExpected = deriveExpectedPlan(manifest, revision.units.map((unit) => unit.state), syncManifest, 'sync-current', null);
    const syncPlan = preparedSync?.update?.reusePlan;
    requireJourney(preparedSync?.state === 'settled' && preparedSync.taskIntent?.mode === 'sync-current' && preparedSync.taskIntent?.goal === SYNC_GOAL &&
      preparedSync.taskIntent?.taskIntentId !== prepared.taskIntent.taskIntentId && preparedSync.checkpoint?.revisionId !== prepared.checkpoint.revisionId &&
      syncManifest?.totalBlocks === SAMPLE1_BLOCKS && syncManifest.units?.length === SAMPLE1_UNITS && syncManifest.manuscript?.revisionId === preparedSync.checkpoint.revisionId &&
      syncManifest.digest !== manifest.digest && syncManifest.units[0].digest !== manifest.units[0].digest &&
      syncManifest.units.slice(1).every((unit, index) => unit.digest === manifest.units[index + 1].digest && sameRange(unit, SAMPLE1_UNIT_RANGES[index + 1])) &&
      sameRecord(syncExpected.counts, { reused: 6, recomputed: 2, invalidated: 2, bypassed: 0 }) &&
      preparedSync.update?.mode === 'sync-current' && preparedSync.update.modeLabel === '同步到当前稿件' && preparedSync.update.predecessorCurrent === false && preparedSync.update.selectedRange === null &&
      preparedSync.update.predecessor?.revisionId === revision.revisionId && preparedSync.update.predecessor.ordinal === 1 && preparedSync.update.predecessor.digest === revision.digest &&
      preparedSync.update.predecessor.manuscriptPin?.revisionId === revision.manuscriptPin.revisionId &&
      DIGEST_PATTERN.test(preparedSync.update.reusePlanDigest) && syncPlan?.schema === REUSE_PLAN_SCHEMA && syncPlan.mode === 'sync-current' &&
      syncPlan.coverageManifestDigest === syncManifest.digest && syncPlan.predecessor?.revisionId === revision.revisionId && syncPlan.predecessor.coverageManifestDigest === manifest.digest &&
      sameRecord(syncPlan.counts, syncExpected.counts) && sameRecord(syncPlan.counts, controlsStale.actions['sync-current'].expected) &&
      JSON.stringify(syncPlan.units.map((unit) => unit.disposition)) === JSON.stringify(syncExpected.dispositions) &&
      syncPlan.units[0].reason === 'no-compatible-predecessor' && syncPlan.units[1].reason === 'predecessor-gap' &&
      syncPlan.units.slice(2).every((unit, index) => unit.reason === 'compatible' && unit.reusedFrom?.revisionId === revision.revisionId && unit.reusedFrom?.revisionOrdinal === 1 && unit.reusedFrom?.unitOrdinal === index + 3) &&
      JSON.stringify(syncPlan.predecessorUnits.map((unit) => unit.disposition)) === JSON.stringify(['invalidated', 'invalidated', 'reused', 'reused', 'reused', 'reused', 'reused', 'reused']) &&
      JSON.stringify(preparedSync.runSourceScope?.unitScope?.recomputedUnitOrdinals) === JSON.stringify(syncExpected.recomputed) &&
      JSON.stringify(preparedSync.runSourceScope?.unitScope?.reusedUnitOrdinals) === JSON.stringify([3, 4, 5, 6, 7, 8]) &&
      preparedSync.executionPlan?.unitCount === SAMPLE1_UNITS && preparedSync.executionPlan?.recomputedUnitCount === syncExpected.counts.recomputed &&
      preparedSync.executionPlan?.reusedUnitCount === syncExpected.counts.reused &&
      preparedSync.planEnvelope?.digest !== prepared.planEnvelope.digest && preparedSync.planEnvelope?.dispatchAllowed === true &&
      preparedSync.planEnvelope?.promptContractDigest === PROMPT_CONTRACT_DIGEST && preparedSync.planEnvelope?.behaviorCompositionDigest === prepared.planEnvelope.behaviorCompositionDigest &&
      preparedSync.providerResolutionPlan?.executionRoute?.fixtureIdentity === FIXTURE_IDENTITY && preparedSync.providerResolutionPlan?.executionRoute?.fixtureSha256 === fixtureDigest &&
      preparedSync.providerResolutionPlan?.remoteBinding?.providerProcessing?.decision === 'deny' &&
      preparedSync.update.predecessor.revisionId === revision.revisionId && preparedSync.authorization !== null && preparedSync.run !== null && preparedSync.taskOutcome !== null &&
      preparedSync.actions?.canPrepare === false && preparedSync.actions?.canAuthorize === false,
    'sync-prepared-plan', { syncExpected, update: preparedSync?.update, unitScope: preparedSync?.runSourceScope?.unitScope, executionPlan: preparedSync?.executionPlan, actions: preparedSync?.actions });
    // Synchronized delta with Issue #418 (S72 D4): the card keeps the reuse plan's counts and digests as its
    // own data and names the plan in one line; the plan unit by unit, the goal and the predecessor it names
    // read in the Task Drawer, which opened in 完整 — the mode chosen before the restart (PLAN-010).
    await assertRenderer(renderer, `(() => { const card=document.querySelector('.baseline-analysis-card'); return card?.dataset.planUpdateMode==='sync-current' && card.dataset.planReused==='6' && card.dataset.planRecomputed==='2' && card.dataset.planInvalidated==='2' && card.dataset.planBypassed==='0' && card.dataset.reusePlanDigest===${JSON.stringify(preparedSync.update.reusePlanDigest)} && card.dataset.planEnvelopeDigest===${JSON.stringify(preparedSync.planEnvelope.digest)} && card.dataset.coverageManifestDigest===${JSON.stringify(syncManifest.digest)} && card.querySelector('.analysis-plan-summary .task-plan-summary-line')?.textContent===${JSON.stringify(`计划：同步到当前稿件 · 全书 · 重新分析 2 个阅读范围，沿用 6 个 · 任务输入修订版 ${preparedSync.checkpoint.revisionLabel} · 计划版本 1`)} && card.querySelector('[data-task-plan-open="baseline-analysis"]')?.textContent==='查看计划' && !card.querySelector('[data-analysis-action="authorize"], [data-analysis-action="prepare"]'); })()`, 'sync-plan-preview');
    const syncDrawer = await drawerShowing(renderer, preparedSync.taskIntent.taskIntentId, 'settled', 'sync-drawer');
    requireJourney(syncDrawer?.mode === 'full' && syncDrawer.stored === 'full' && syncDrawer.chips.position === '全书' &&
      syncDrawer.chips.revision === `任务输入修订版 ${preparedSync.checkpoint.revisionLabel}` &&
      syncDrawer.saved === (preparedSync.checkpoint.createdForDirtyJournal ? `已为任务保存修订版 ${preparedSync.checkpoint.revisionLabel}，之后的编辑不影响这项任务。` : null) &&
      syncDrawer.sentence === '把基线分析同步到当前稿件：只重新分析改动过的阅读范围，其余沿用上一份' &&
      syncDrawer.terms['要处理'] === `《${bookName}》全书 · ${groupedCount(syncManifest.totalGraphemes)} 字 · 重新分析 2 个阅读范围，沿用 6 个` &&
      JSON.stringify(syncDrawer.references) === JSON.stringify([`上一份基线分析（第 1 份，读的是 ${revision.manuscriptPin.revisionLabel}）`]) &&
      syncDrawer.steps[0] === '逐章读取（重新读取 2 个阅读范围，沿用 6 个） → 各章摘要' &&
      JSON.stringify(syncDrawer.outcomes) === JSON.stringify(['新的一份基线分析，接在第 1 份之后；之前的每一份原样保留', '这次运行的运行报告']) &&
      syncDrawer.technical.goal === SYNC_GOAL && syncDrawer.technical.predecessor === `Revision 1 · ${revision.revisionId} · ${revision.digest}` &&
      syncDrawer.technical['reuse-plan'] === reusePlanReading(preparedSync.update.reusePlanDigest, syncPlan) &&
      syncDrawer.technical['reuse-plan-predecessors'] === predecessorUnitsReading(syncPlan) &&
      predecessorUnitsReading(syncPlan) === '单元 1 invalidated；单元 2 invalidated；单元 3 reused；单元 4 reused；单元 5 reused；单元 6 reused；单元 7 reused；单元 8 reused' &&
      syncDrawer.technical['plan-envelope'] === preparedSync.planEnvelope.digest && syncDrawer.actions === 0,
    'sync-drawer-plan', syncDrawer);

    at('sync-current-dispatch');
    cancellation.throwIfRequested();
    const settledSync = await settleLaunchedRun(renderer, 'sync');

    at('sync-current-revision');
    const revision2 = settledSync?.resultSetRevision;
    const attemptSync = settledSync?.run?.attempt;
    requireJourney(settledSync?.state === 'settled' && settledSync.taskIntent?.taskIntentId === preparedSync.taskIntent.taskIntentId &&
      settledSync.run?.state === 'completed-with-gaps' && settledSync.run.runRecordId !== settled.run.runRecordId &&
      JSON.stringify(settledSync.run.transitions?.map((transition) => transition.state)) === JSON.stringify(['authorized', 'admitted', 'executing', 'completed-with-gaps']) &&
      JSON.stringify(attemptSync?.spans?.map((span) => span.unitOrdinal)) === JSON.stringify(syncExpected.recomputed) &&
      attemptSync.executionBinding?.planEnvelopeDigest === preparedSync.planEnvelope.digest && attemptSync.executionBinding?.coverageManifestDigest === syncManifest.digest &&
      attemptSync.executionBinding?.harnessSessionId !== attempt.executionBinding.harnessSessionId &&
      settledSync.taskOutcome?.resultSetRevisionId === revision2?.revisionId && settledSync.taskOutcome?.classification === 'completed-with-gaps' &&
      settledSync.update?.reusePlanDigest === preparedSync.update.reusePlanDigest,
    'sync-settled-run', { run: settledSync?.run, taskOutcome: settledSync?.taskOutcome });
    requireSuccessorShape(revision2, {
      resultSetId: revision.resultSetId, ordinal: 2, mode: 'sync-current', modeLabel: '同步到当前稿件',
      predecessor: { revisionId: revision.revisionId, ordinal: 1, digest: revision.digest }, reusePlanDigest: preparedSync.update.reusePlanDigest,
      counts: syncExpected.counts, selectedRange: null, lineage: syncExpected.dispositions, boundRevisionId: preparedSync.checkpoint.revisionId,
      manifestDigest: syncManifest.digest, freshness: 'current',
    }, attemptSync, fixtureDigest, 'sync-revision');
    // A reused unit is the predecessor's result copied by lineage; a recomputed unit carries a new request digest.
    requireJourney(JSON.stringify(withoutKey(revision2.units[2], 'lineage')) === JSON.stringify(withoutKey(revision.units[2], 'lineage')) &&
      revision2.units[0].requestDigest !== revision.units[0].requestDigest && revision2.units[2].requestDigest === revision.units[2].requestDigest &&
      revision2.freshness.currentRevisionId === preparedSync.checkpoint.revisionId && revision2.manuscriptPin.revisionDigest === staleRevision.freshness.currentWorkingDigest &&
      revision2.usage.inputTokens < revision.usage.inputTokens, 'sync-reused-unit-copy', { reused: revision2.units[2], usage: revision2.usage });
    // The predecessor is unchanged and reachable read-only while the latest stays the latest.
    const olderView = await readBaseline(renderer, revision.revisionId);
    requireJourney(olderView?.inspectedRevision?.readOnly === true && olderView.inspectedRevision.current === false &&
      olderView.inspectedRevision.revision?.freshness?.state === 'superseded' && olderView.inspectedRevision.revision.freshness.boundRevisionId === revision.manuscriptPin.revisionId &&
      JSON.stringify(withoutKey(olderView.inspectedRevision.revision, 'freshness')) === JSON.stringify(withoutKey(revision, 'freshness')) &&
      olderView.resultSetRevision?.revisionId === revision2.revisionId && olderView.history?.entries?.length === 2,
    'sync-predecessor-immutable', { inspected: olderView?.inspectedRevision === undefined ? undefined : { ...olderView.inspectedRevision, revision: { ...olderView.inspectedRevision.revision, units: undefined, sections: undefined, synthesis: undefined } } });
    await assertRenderer(renderer, `(() => {
      const card=document.querySelector('.baseline-analysis-card');
      const axis=(name)=>card?.querySelector('[data-analysis-axis='+JSON.stringify(name)+']')?.dataset.axisState;
      const history=card?.querySelector('.analysis-history');
      return card?.dataset.resultRevisionOrdinal==='2' && card.dataset.resultRevisionId===${JSON.stringify(revision2.revisionId)} && card.dataset.resultRevisionDigest===${JSON.stringify(revision2.digest)} &&
        card.dataset.updateMode==='sync-current' && card.dataset.reusedCount==='6' && card.dataset.recomputedCount==='2' && card.dataset.invalidatedCount==='2' && card.dataset.bypassedCount==='0' &&
        card.dataset.freshnessState==='current' && card.dataset.gapCount==='1' && card.dataset.conflictCount==='4' && axis('freshness')==='current' && axis('coverage')==='partial' &&
        card.querySelectorAll('[data-analysis-unit]').length===8 && card.querySelector('[data-analysis-unit="3"][data-analysis-unit-lineage="reused"][data-analysis-unit-reused-from="1/3"]')!==null &&
        card.querySelector('[data-analysis-unit="1"][data-analysis-unit-lineage="recomputed"]')!==null && card.querySelectorAll('[data-analysis-unit-lineage="reused"]').length===6 &&
        card.textContent.includes('后继于 Revision 1') && card.textContent.includes('复用 6') && card.textContent.includes(${JSON.stringify(preparedSync.update.reusePlanDigest)}) &&
        history?.dataset.historyCount==='2' && history.dataset.historyLatestOrdinal==='2' &&
        history.querySelector('[data-history-ordinal="1"][data-history-current="false"][data-history-freshness="superseded"][data-history-mode="first-baseline"]')!==null &&
        history.querySelector('[data-history-ordinal="2"][data-history-current="true"][data-history-freshness="current"][data-history-mode="sync-current"][data-history-predecessor-ordinal="1"]')!==null &&
        card.querySelector('[data-update-action="sync-current"][data-update-available="false"]')!==null && ${ONLY_ANALYSIS_ACTIONS};
    })()`, 'sync-overview-surface');

    at('reanalyze-range-select');
    cancellation.throwIfRequested();
    const rangeOption = settledSync.updateControls?.actions?.['reanalyze-range']?.options?.[2];
    if (rangeOption) Object.assign(rangeOption, await renderer.evaluate(`window.ai7.getBaselineAnalysisRangePlan(${JSON.stringify({ unitOrdinal: rangeOption.unitOrdinal })})`));
    requireJourney(settledSync.updateControls?.target?.ordinal === 2 && settledSync.updateControls.target.revisionId === revision2.revisionId &&
      settledSync.updateControls.target.freshness === 'current' && settledSync.updateControls.actions['sync-current'].available === false &&
      rangeOption?.unitOrdinal === 3 && rangeOption.startPosition === SAMPLE1_UNIT_RANGES[2][0] && rangeOption.endPosition === SAMPLE1_UNIT_RANGES[2][1] &&
      sameRecord(rangeOption.expected, { reused: 5, recomputed: 3, invalidated: 1, bypassed: 2 }), 'range-option', settledSync.updateControls);
    const selectedRange = { startPosition: rangeOption.startPosition, endPosition: rangeOption.endPosition };
    await assertRenderer(renderer, `(() => {
      const block=document.querySelector('.baseline-analysis-card [data-update-action="reanalyze-range"]');
      const radios=Array.from(block?.querySelectorAll('input[name="analysis-range"]')??[]);
      const radio=block?.querySelector('#analysis-range-3');
      const start=block?.querySelector('[data-analysis-action="reanalyze-range"]');
      if(!(radio instanceof HTMLInputElement)||radios.length!==8||radios.some((item)=>item.checked)||!(start instanceof HTMLButtonElement)||!start.disabled||block.dataset.selectedRange) return false;
      radio.click(); return radio.checked && radios.filter((item)=>item.checked).length===1;
    })()`, 'range-select-input');
    await waitFor(renderer, `(() => {
      const block=document.querySelector('.baseline-analysis-card [data-update-action="reanalyze-range"]');
      const radios=Array.from(block?.querySelectorAll('input[name="analysis-range"]')??[]);
      const radio=block?.querySelector('#analysis-range-3');
      const start=block?.querySelector('[data-analysis-action="reanalyze-range"]');
      if(!(radio instanceof HTMLInputElement)||!(start instanceof HTMLButtonElement)) return false;
      return radio.checked && radios.filter((item)=>item.checked).length===1 && block.dataset.selectedRange===${JSON.stringify(`${selectedRange.startPosition}-${selectedRange.endPosition}`)} &&
        block.dataset.expectedReused==='5' && block.dataset.expectedRecomputed==='3' && block.dataset.expectedInvalidated==='1' && block.dataset.expectedBypassed==='2' && !start.disabled &&
        block.textContent.includes(${JSON.stringify(`段落 ${selectedRange.startPosition}–${selectedRange.endPosition}`)});
    })()`, 'range-select');

    at('reanalyze-range-prepare');
    cancellation.throwIfRequested();
    await startUpdate(renderer, 'reanalyze-range', '重新分析所选范围', 'range-click');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, 'range-prepared', 120_000);
    const preparedRange = await readBaseline(renderer);
    const rangeManifest = preparedRange?.coverageManifest;
    const rangeExpected = deriveExpectedPlan(syncManifest, revision2.units.map((unit) => unit.state), rangeManifest, 'reanalyze-range', selectedRange);
    const rangePlan = preparedRange?.update?.reusePlan;
    requireJourney(preparedRange?.state === 'settled' && preparedRange.taskIntent?.mode === 'reanalyze-range' && preparedRange.taskIntent?.goal === RANGE_GOAL &&
      rangeManifest?.digest === syncManifest.digest && preparedRange.checkpoint?.revisionId === preparedSync.checkpoint.revisionId &&
      sameRecord(preparedRange.update?.selectedRange, selectedRange) && preparedRange.update.predecessor?.revisionId === revision2.revisionId &&
      preparedRange.update.predecessor.ordinal === 2 && preparedRange.update.predecessor.digest === revision2.digest && preparedRange.update.predecessorCurrent === false &&
      sameRecord(rangeExpected.counts, { reused: 5, recomputed: 3, invalidated: 1, bypassed: 2 }) && JSON.stringify(rangeExpected.closure) === JSON.stringify([3, 4]) &&
      rangePlan?.mode === 'reanalyze-range' && sameRecord(rangePlan.selectedRange, selectedRange) && JSON.stringify(rangePlan.recomputeClosure) === JSON.stringify(rangeExpected.closure) &&
      sameRecord(rangePlan.counts, rangeExpected.counts) && sameRecord(rangePlan.counts, rangeOption.expected) &&
      JSON.stringify(rangePlan.units.map((unit) => unit.disposition)) === JSON.stringify(rangeExpected.dispositions) &&
      JSON.stringify(rangePlan.units.map((unit) => unit.reason)) === JSON.stringify(['compatible', 'predecessor-gap', 'bypassed-selected-range', 'bypassed-selected-range', 'compatible', 'compatible', 'compatible', 'compatible']) &&
      rangePlan.units[0].reusedFrom?.revisionId === revision2.revisionId && rangePlan.units[0].reusedFrom?.unitOrdinal === 1 &&
      JSON.stringify(rangePlan.predecessorUnits.map((unit) => unit.disposition)) === JSON.stringify(['reused', 'invalidated', 'bypassed', 'bypassed', 'reused', 'reused', 'reused', 'reused']) &&
      JSON.stringify(preparedRange.runSourceScope?.unitScope?.recomputedUnitOrdinals) === JSON.stringify(rangeExpected.recomputed) &&
      preparedRange.executionPlan?.recomputedUnitCount === 3 && preparedRange.executionPlan?.reusedUnitCount === 5 &&
      preparedRange.planEnvelope?.digest !== preparedSync.planEnvelope.digest && preparedRange.actions?.canAuthorize === false,
    'range-prepared-plan', { rangeExpected, update: preparedRange?.update, unitScope: preparedRange?.runSourceScope?.unitScope });
    // Synchronized delta with Issue #418 (S72 D4, D5): the plan names the range as the paragraphs it holds;
    // the exact block range and the plan unit by unit read in the drawer's 查看技术详情.
    await assertRenderer(renderer, `(() => { const card=document.querySelector('.baseline-analysis-card'); return card?.dataset.planUpdateMode==='reanalyze-range' && card.dataset.planReused==='5' && card.dataset.planRecomputed==='3' && card.dataset.planInvalidated==='1' && card.dataset.planBypassed==='2' && card.querySelector('.analysis-plan-summary .task-plan-summary-line')?.textContent===${JSON.stringify(`计划：重新分析所选范围 · 第 ${selectedRange.startPosition}–${selectedRange.endPosition} 段 · 重新分析 3 个阅读范围，沿用 5 个 · 任务输入修订版 ${preparedRange.checkpoint.revisionLabel} · 计划版本 1`)} && card.querySelector('[data-task-plan-open="baseline-analysis"]')?.textContent==='查看计划' && !card.querySelector('[data-analysis-action="authorize"]'); })()`, 'range-plan-preview');
    const rangeDrawer = await drawerShowing(renderer, preparedRange.taskIntent.taskIntentId, 'settled', 'range-drawer');
    const rangeSpans = readSpansLabel(rangePlan, rangeManifest);
    requireJourney(rangeDrawer?.chips.position === `第 ${selectedRange.startPosition}–${selectedRange.endPosition} 段` && /^已选 [\d,]+ 字$/u.test(rangeDrawer.chips.selected ?? '') &&
      rangeDrawer.sentence === '重新分析所选范围，其余阅读范围沿用上一份' && rangeDrawer.technical.goal === RANGE_GOAL &&
      rangeDrawer.technical['selected-range'] === `段落 ${selectedRange.startPosition}–${selectedRange.endPosition}` &&
      rangeDrawer.technical['reuse-plan'] === reusePlanReading(preparedRange.update.reusePlanDigest, rangePlan) &&
      rangeDrawer.technical['reuse-plan-predecessors'] === predecessorUnitsReading(rangePlan) &&
      predecessorUnitsReading(rangePlan) === '单元 1 reused；单元 2 invalidated；单元 3 bypassed；单元 4 bypassed；单元 5 reused；单元 6 reused；单元 7 reused；单元 8 reused' &&
      rangeDrawer.notDo.includes(`不重新读取${rangeSpans}以外的正文`) && !rangeDrawer.notDo.includes('不重新读取所选范围以外的正文') && rangeDrawer.technical.predecessor === `Revision 2 · ${revision2.revisionId} · ${revision2.digest}`,
    'range-drawer-plan', rangeDrawer);

    at('reanalyze-range-dispatch');
    cancellation.throwIfRequested();
    const settledRange = await settleLaunchedRun(renderer, 'range');

    at('reanalyze-range-revision');
    const revision3 = settledRange?.resultSetRevision;
    const attemptRange = settledRange?.run?.attempt;
    requireJourney(settledRange?.state === 'settled' && settledRange.run?.state === 'completed-with-gaps' &&
      JSON.stringify(attemptRange?.spans?.map((span) => span.unitOrdinal)) === JSON.stringify(rangeExpected.recomputed) &&
      settledRange.taskOutcome?.resultSetRevisionId === revision3?.revisionId, 'range-settled-run', settledRange?.run);
    requireSuccessorShape(revision3, {
      resultSetId: revision.resultSetId, ordinal: 3, mode: 'reanalyze-range', modeLabel: '重新分析所选范围',
      predecessor: { revisionId: revision2.revisionId, ordinal: 2, digest: revision2.digest }, reusePlanDigest: preparedRange.update.reusePlanDigest,
      counts: rangeExpected.counts, selectedRange, lineage: rangeExpected.dispositions, boundRevisionId: preparedSync.checkpoint.revisionId,
      manifestDigest: rangeManifest.digest, freshness: 'current',
    }, attemptRange, fixtureDigest, 'range-revision');
    requireJourney(JSON.stringify(withoutKey(revision3.units[0], 'lineage')) === JSON.stringify(withoutKey(revision2.units[0], 'lineage')) &&
      revision3.units[2].requestDigest === revision2.units[2].requestDigest && revision3.manuscriptPin.revisionId === revision2.manuscriptPin.revisionId &&
      JSON.stringify(revision3.synthesis) === JSON.stringify(revision2.synthesis), 'range-reused-and-recomputed-content');
    await assertRenderer(renderer, `(() => { const card=document.querySelector('.baseline-analysis-card'); const history=card?.querySelector('.analysis-history'); return card?.dataset.resultRevisionOrdinal==='3' && card.dataset.updateMode==='reanalyze-range' && card.dataset.reusedCount==='5' && card.dataset.recomputedCount==='3' && card.dataset.invalidatedCount==='1' && card.dataset.bypassedCount==='2' && card.dataset.freshnessState==='current' && card.querySelector('[data-analysis-unit="1"][data-analysis-unit-lineage="reused"][data-analysis-unit-reused-from="2/1"]')!==null && card.querySelector('[data-analysis-unit="3"][data-analysis-unit-lineage="recomputed"]')!==null && card.textContent.includes(${JSON.stringify(`段落 ${selectedRange.startPosition}–${selectedRange.endPosition}`)}) && history?.dataset.historyCount==='3' && history.querySelector('[data-history-ordinal="3"][data-history-current="true"][data-history-mode="reanalyze-range"][data-history-predecessor-ordinal="2"]')!==null && history.querySelector('[data-history-ordinal="2"][data-history-current="false"][data-history-freshness="superseded"]')!==null && ${ONLY_ANALYSIS_ACTIONS}; })()`, 'range-overview-surface');

    at('reanalyze-book-prepare');
    cancellation.throwIfRequested();
    await assertRenderer(renderer, `(() => { const whole=document.querySelector('.baseline-analysis-card [data-update-action="reanalyze-book"]'); return whole?.dataset.updateAvailable==='true' && whole.dataset.expectedReused==='0' && whole.dataset.expectedRecomputed==='8' && whole.dataset.expectedInvalidated==='1' && whole.dataset.expectedBypassed==='7' && !whole.querySelector('[data-analysis-action="reanalyze-book"]').disabled; })()`, 'book-control');
    await startUpdate(renderer, 'reanalyze-book', '重新分析全书', 'book-click');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, 'book-prepared', 120_000);
    const preparedBook = await readBaseline(renderer);
    const bookManifest = preparedBook?.coverageManifest;
    const bookExpected = deriveExpectedPlan(rangeManifest, revision3.units.map((unit) => unit.state), bookManifest, 'reanalyze-book', null);
    const bookPlan = preparedBook?.update?.reusePlan;
    requireJourney(preparedBook?.state === 'settled' && preparedBook.taskIntent?.mode === 'reanalyze-book' && preparedBook.taskIntent?.goal === BOOK_GOAL &&
      bookManifest?.digest === rangeManifest.digest && preparedBook.update?.predecessor?.revisionId === revision3.revisionId && preparedBook.update.predecessor.ordinal === 3 &&
      preparedBook.update.selectedRange === null && sameRecord(bookExpected.counts, { reused: 0, recomputed: 8, invalidated: 1, bypassed: 7 }) &&
      bookPlan?.mode === 'reanalyze-book' && sameRecord(bookPlan.counts, bookExpected.counts) &&
      bookPlan.units.every((unit) => unit.disposition === 'recomputed' && unit.reason === 'bypassed-whole-book' && unit.reusedFrom === null) &&
      JSON.stringify(bookPlan.predecessorUnits.map((unit) => unit.disposition)) === JSON.stringify(['bypassed', 'invalidated', 'bypassed', 'bypassed', 'bypassed', 'bypassed', 'bypassed', 'bypassed']) &&
      JSON.stringify(preparedBook.runSourceScope?.unitScope?.recomputedUnitOrdinals) === JSON.stringify([1, 2, 3, 4, 5, 6, 7, 8]) &&
      preparedBook.executionPlan?.recomputedUnitCount === 8 && preparedBook.executionPlan?.reusedUnitCount === 0 && preparedBook.actions?.canAuthorize === false,
    'book-prepared-plan', { bookExpected, update: preparedBook?.update });
    // Synchronized delta with Issue #418 (S72 D4): the plan unit by unit reads in the drawer.
    await assertRenderer(renderer, `(() => { const card=document.querySelector('.baseline-analysis-card'); return card?.dataset.planUpdateMode==='reanalyze-book' && card.dataset.planReused==='0' && card.dataset.planRecomputed==='8' && card.dataset.planInvalidated==='1' && card.dataset.planBypassed==='7' && card.querySelector('.analysis-plan-summary .task-plan-summary-line')?.textContent===${JSON.stringify(`计划：重新分析全书 · 全书 · 重新分析 8 个阅读范围，沿用 0 个 · 任务输入修订版 ${preparedBook.checkpoint.revisionLabel} · 计划版本 1`)}; })()`, 'book-plan-preview');
    const bookDrawer = await drawerShowing(renderer, preparedBook.taskIntent.taskIntentId, 'settled', 'book-drawer');
    requireJourney(bookDrawer?.chips.position === '全书' && bookDrawer.sentence === '重新分析全书，不沿用以前的结果' && bookDrawer.technical.goal === BOOK_GOAL &&
      bookDrawer.technical['reuse-plan'] === reusePlanReading(preparedBook.update.reusePlanDigest, bookPlan) &&
      bookPlan.units.every((unit) => unit.disposition === 'recomputed' && unit.reason === 'bypassed-whole-book') &&
      bookDrawer.technical['reuse-plan-predecessors'] === predecessorUnitsReading(bookPlan) &&
      predecessorUnitsReading(bookPlan) === '单元 1 bypassed；单元 2 invalidated；单元 3 bypassed；单元 4 bypassed；单元 5 bypassed；单元 6 bypassed；单元 7 bypassed；单元 8 bypassed',
    'book-drawer-plan', bookDrawer);

    at('reanalyze-book-dispatch');
    cancellation.throwIfRequested();
    const settledBook = await settleLaunchedRun(renderer, 'book');

    at('reanalyze-book-revision');
    const revision4 = settledBook?.resultSetRevision;
    const attemptBook = settledBook?.run?.attempt;
    requireJourney(settledBook?.state === 'settled' && settledBook.run?.state === 'completed-with-gaps' &&
      JSON.stringify(attemptBook?.spans?.map((span) => span.unitOrdinal)) === JSON.stringify([1, 2, 3, 4, 5, 6, 7, 8]) &&
      settledBook.taskOutcome?.resultSetRevisionId === revision4?.revisionId, 'book-settled-run', settledBook?.run);
    requireSuccessorShape(revision4, {
      resultSetId: revision.resultSetId, ordinal: 4, mode: 'reanalyze-book', modeLabel: '重新分析全书',
      predecessor: { revisionId: revision3.revisionId, ordinal: 3, digest: revision3.digest }, reusePlanDigest: preparedBook.update.reusePlanDigest,
      counts: bookExpected.counts, selectedRange: null, lineage: bookExpected.dispositions, boundRevisionId: preparedSync.checkpoint.revisionId,
      manifestDigest: bookManifest.digest, freshness: 'current',
    }, attemptBook, fixtureDigest, 'book-revision');
    // No mode mutated the manuscript: every successor pins the working state the acknowledged edit produced.
    // Synchronized delta (#274, #275): eight recomputed units, the reduction's turn, and the sample's.
    requireJourney(JSON.stringify(revision4.synthesis) === JSON.stringify(revision3.synthesis) && revision4.usage.requests === SAMPLE1_UNITS + 1 + SAMPLING_TURNS &&
      revision4.manuscriptPin.revisionId === revision2.manuscriptPin.revisionId && revision4.manuscriptPin.revisionDigest === staleRevision.freshness.currentWorkingDigest &&
      settledBook.updateControls?.working?.workingDigest === staleRevision.freshness.currentWorkingDigest && settledBook.updateControls.working.totalBlocks === SAMPLE1_BLOCKS,
    'book-no-manuscript-mutation', { pin: revision4.manuscriptPin, working: settledBook?.updateControls?.working });
    await assertRenderer(renderer, `(() => { const card=document.querySelector('.baseline-analysis-card'); return card?.dataset.resultRevisionOrdinal==='4' && card.dataset.updateMode==='reanalyze-book' && card.dataset.reusedCount==='0' && card.dataset.recomputedCount==='8' && card.dataset.bypassedCount==='7' && card.querySelectorAll('[data-analysis-unit-lineage="recomputed"]').length===8 && card.querySelectorAll('[data-analysis-unit-lineage="reused"]').length===0 && ${ONLY_ANALYSIS_ACTIONS}; })()`, 'book-overview-surface');

    at('revision-history');
    const history = settledBook.history;
    requireJourney(history?.resultSetId === revision.resultSetId && history.kind === 'baseline-manuscript-analysis' && history.latestOrdinal === 4 && history.entries?.length === 4 &&
      JSON.stringify(history.entries.map((entry) => [entry.ordinal, entry.mode, entry.modeLabel, entry.current, entry.freshness, entry.predecessor?.ordinal ?? null, entry.usage.requests, entry.gapCount, entry.conflictCount, entry.unitsClosed])) ===
        // Synchronized delta (#274, #275): every Run's request count carries its one cross-unit
        // reduction turn and its one assurance sampling turn beside its unit turns.
        JSON.stringify([[1, 'first-baseline', '首次基线分析', false, 'superseded', null, 10, 1, 4, 7], [2, 'sync-current', '同步到当前稿件', false, 'superseded', 1, 4, 1, 4, 7], [3, 'reanalyze-range', '重新分析所选范围', false, 'superseded', 2, 5, 1, 4, 7], [4, 'reanalyze-book', '重新分析全书', true, 'current', 3, 10, 1, 4, 7]]) &&
      JSON.stringify(history.entries.map((entry) => entry.revisionId)) === JSON.stringify([revision.revisionId, revision2.revisionId, revision3.revisionId, revision4.revisionId]) &&
      JSON.stringify(history.entries.map((entry) => entry.digest)) === JSON.stringify([revision.digest, revision2.digest, revision3.digest, revision4.digest]) &&
      history.entries.every((entry, index) => sameRecord(entry.counts, [revision.update.counts, syncExpected.counts, rangeExpected.counts, bookExpected.counts][index])) &&
      JSON.stringify(history.entries.map((entry) => entry.reusePlanDigest)) === JSON.stringify([null, preparedSync.update.reusePlanDigest, preparedRange.update.reusePlanDigest, preparedBook.update.reusePlanDigest]) &&
      history.entries[0].manuscriptPin.revisionId === revision.manuscriptPin.revisionId && history.entries[0].manuscriptPin.revisionLabel === 'r1' &&
      history.entries.slice(1).every((entry) => entry.manuscriptPin.revisionId === revision2.manuscriptPin.revisionId) &&
      history.entries.every((entry) => UUID_PATTERN.test(entry.producingRun?.runRecordId) && entry.producingRun.classification === 'completed-with-gaps' &&
        DIGEST_PATTERN.test(entry.manuscriptPin.revisionDigest) && DIGEST_PATTERN.test(entry.coverageManifestDigest) && typeof entry.freshnessLabel === 'string') &&
      history.entries[1].producingRun.runRecordId === settledSync.run.runRecordId && history.entries[3].producingRun.attemptId === attemptBook.attemptId,
    'history-projection', history);
    await assertRenderer(renderer, `(() => {
      const section=document.querySelector('.baseline-analysis-card .analysis-history');
      const entries=Array.from(section?.querySelectorAll('[data-history-ordinal]')??[]);
      return section?.dataset.historyCount==='4' && section.dataset.historyLatestOrdinal==='4' && section.dataset.historyResultSetId===${JSON.stringify(revision.resultSetId)} &&
        entries.map((entry)=>entry.dataset.historyOrdinal).join(',')==='1,2,3,4' && entries.map((entry)=>entry.dataset.historyMode).join(',')==='first-baseline,sync-current,reanalyze-range,reanalyze-book' &&
        entries.map((entry)=>entry.dataset.historyCurrent).join(',')==='false,false,false,true' && entries.map((entry)=>entry.dataset.historyFreshness).join(',')==='superseded,superseded,superseded,current' &&
        entries.map((entry)=>entry.dataset.historyPredecessorOrdinal).join(',')===',1,2,3' &&
        entries.every((entry)=>entry.querySelector('[data-analysis-action="open-revision"]') instanceof HTMLButtonElement && !entry.querySelector('[data-analysis-action="open-revision"]').disabled) &&
        section.textContent.includes(${JSON.stringify(revision.revisionId)}) && section.textContent.includes(${JSON.stringify(revision4.digest)}) && section.textContent.includes('首次基线分析') && section.textContent.includes('已被后来的分析取代 · 按原样保留') &&
        !section.querySelector('[data-analysis-action="close-revision"]');
    })()`, 'history-surface');

    // V2-UX-LAYER-001 and 008 on the history (#333): how many revisions there are, which is latest,
    // what each one is and what it cost stay at full rank, while each entry's two identity lines and
    // the set's own identity each sit in exactly one disclosure — still exact, still in the DOM, one
    // step below the entry they belong to (V2-UX-LAYER-007).
    await assertRenderer(renderer, `(() => {
      const section=document.querySelector('.baseline-analysis-card .analysis-history');
      const entries=Array.from(section?.querySelectorAll('[data-history-ordinal]')??[]);
      const setExact=section?.querySelector(':scope > details.technical-details');
      const first=entries[0];
      if(entries.length!==4 || !(setExact instanceof HTMLDetailsElement) || !(first instanceof HTMLElement)) return false;
      const firstExact=first.querySelector('details.technical-details');
      if(!(firstExact instanceof HTMLDetailsElement)) return false;
      return !section.querySelector('.field-note.technical-identity') &&
        section.querySelectorAll(':scope > details.technical-details').length===1 && (!setExact.open || setExact.hidden) &&
        setExact.textContent.includes(${JSON.stringify(revision.resultSetId)}) && setExact.textContent.includes('baseline-manuscript-analysis') &&
        section.querySelector(':scope > h4')?.textContent==='历次分析 · 共 4 份 · 最新第 4 份' &&
        // Synchronized delta (#406): an entry's two readings speak of 份 and 阅读范围; Revision ordinals,
        // lineage counts and the exact creation instant are in the entry's own disclosure.
        entries.every((entry)=>{ const lines=Array.from(entry.querySelectorAll(':scope > p')); const exact=entry.querySelector(':scope > details.technical-details'); return lines[0].textContent.startsWith('第 '+entry.dataset.historyOrdinal+' 份 · ') && !/Revision|单元|pin/u.test(lines[0].textContent) && exact.textContent.includes('Revision '+entry.dataset.historyOrdinal+' · ') && exact.textContent.includes('复用 '); }) &&
        entries.every((entry)=>entry.querySelectorAll(':scope > details.technical-details').length===1 && entry.querySelectorAll(':scope > p').length===1) &&
        // Synchronized delta (#406): each entry also opens the report of the Run that produced it — its
        // own Run's, bound to its own revision, closed by default — so the entry's own identity
        // disclosure is counted as a direct child and the report's is its own.
        entries.every((entry)=>{ const opened=entry.querySelector(':scope > details.analysis-run-report'); return opened instanceof HTMLDetailsElement && !opened.open && /^[0-9a-f]{64}$/u.test(opened.dataset.runReportDigest??'') && opened.querySelector('details.technical-details')?.textContent.includes(entry.dataset.historyRevisionId); }) &&
        new Set(entries.map((entry)=>entry.querySelector(':scope > details.analysis-run-report')?.dataset.runReportDigest)).size===entries.length &&
        firstExact.textContent.includes(${JSON.stringify(revision.revisionId)}) && firstExact.textContent.includes(${JSON.stringify(revision.digest)}) &&
        !first.querySelector(':scope > p').textContent.includes(${JSON.stringify(revision.revisionId)});
    })()`, 'history-identity-disclosure-surface');

    at('history-open-read-only');
    cancellation.throwIfRequested();
    await assertRenderer(renderer, `(() => { const button=document.querySelector('[data-analysis-action="open-revision"][data-analysis-revision-ordinal="1"]'); if(!(button instanceof HTMLButtonElement)||button.disabled)return false; button.click(); return true; })()`, 'history-open-click');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.inspectedRevisionOrdinal==='1'`, 'history-open-rendered');
    const historical = await readBaseline(renderer, revision.revisionId);
    requireJourney(historical?.inspectedRevision?.readOnly === true && historical.inspectedRevision.current === false &&
      historical.inspectedRevision.revision?.ordinal === 1 && historical.inspectedRevision.revision.digest === revision.digest &&
      historical.inspectedRevision.revision.freshness.state === 'superseded' && historical.inspectedRevision.revision.freshness.boundRevisionId === revision.manuscriptPin.revisionId &&
      JSON.stringify(withoutKey(historical.inspectedRevision.revision, 'freshness')) === JSON.stringify(withoutKey(revision, 'freshness')) &&
      historical.resultSetRevision?.ordinal === 4 && historical.history?.entries?.length === 4, 'history-open-projection');
    await assertRenderer(renderer, `(() => {
      const card=document.querySelector('.baseline-analysis-card');
      const axis=(name)=>card?.querySelector('[data-analysis-axis='+JSON.stringify(name)+']')?.dataset.axisState;
      return card?.dataset.inspectedRevisionOrdinal==='1' && card.dataset.inspectedRevisionId===${JSON.stringify(revision.revisionId)} && card.dataset.inspectedCurrent==='false' &&
        card.dataset.resultRevisionOrdinal==='4' && card.dataset.resultRevisionId===${JSON.stringify(revision4.revisionId)} && card.dataset.updateMode==='first-baseline' &&
        card.querySelectorAll('[data-analysis-axis]').length===4 && axis('freshness')==='superseded' && axis('coverage')==='partial' && axis('reducer-closure')==='closed-with-gaps' && axis('assurance')==='qualified-with-open-conflicts' &&
        card.querySelectorAll('[data-analysis-unit]').length===8 && card.querySelectorAll('[data-analysis-unit-lineage="recomputed"]').length===8 &&
        card.querySelector('[data-analysis-gap-unit="2"] [data-analysis-action="return-to-range"]') instanceof HTMLButtonElement &&
        card.textContent.includes('历史分析结果 · Revision 1 · 只读') && card.textContent.includes('已被后续修订版取代') && card.textContent.includes(${JSON.stringify(revision.digest)}) &&
        card.querySelector('[data-analysis-action="close-revision"]') instanceof HTMLButtonElement &&
        card.querySelector('[data-analysis-action="open-revision"][data-analysis-revision-ordinal="1"]')?.disabled===true && ${ONLY_ANALYSIS_ACTIONS};
    })()`, 'history-open-surface');
    // 回到稿件范围 from the historical view opens the ordinary editor at the referenced block; the Overview then returns to the latest.
    await assertRenderer(renderer, `(() => { const button=document.querySelector('[data-analysis-gap-unit="2"] [data-analysis-action="return-to-range"]'); if(!(button instanceof HTMLButtonElement)||button.disabled||button.dataset.analysisBlockId!==${JSON.stringify(gapBlockId)})return false; button.click(); return true; })()`, 'history-return-to-range-click');
    await waitFor(renderer, `document.querySelector('[data-screen="editor"] [data-testid="manuscript-editor"] [data-block-id=${JSON.stringify(gapBlockId)}]')`, 'history-return-to-range-editor', 120_000);
    cancellation.throwIfRequested();
    await openAnalysisDestination(renderer, 'history-return-back');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, 'history-return-overview');
    await assertRenderer(renderer, `(() => { const card=document.querySelector('.baseline-analysis-card'); return !card?.dataset.inspectedRevisionOrdinal && card?.dataset.resultRevisionOrdinal==='4'; })()`, 'history-latest-restored');
    // Opening another revision and closing it explicitly returns to the latest as well.
    await assertRenderer(renderer, `(() => { const button=document.querySelector('[data-analysis-action="open-revision"][data-analysis-revision-ordinal="2"]'); if(!(button instanceof HTMLButtonElement)||button.disabled)return false; button.click(); return true; })()`, 'history-open-second-click');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.inspectedRevisionOrdinal==='2' && document.querySelector('.baseline-analysis-card')?.dataset.updateMode==='sync-current'`, 'history-open-second-rendered');
    // Synchronized delta (#406): the action speaks of 份, as the history it sits under does.
    await click(renderer, '返回最新的一份', 'history-close-click');
    await waitFor(renderer, `!document.querySelector('.baseline-analysis-card')?.dataset.inspectedRevisionOrdinal && document.querySelector('.baseline-analysis-card')?.dataset.resultRevisionOrdinal==='4' && document.querySelector('.baseline-analysis-card')?.dataset.updateMode==='reanalyze-book'`, 'history-closed');
    const afterHistory = await readBaseline(renderer);
    requireJourney(JSON.stringify(afterHistory) === JSON.stringify(settledBook), 'history-read-only');

    at('restart-history');
    await closeOwnedBrowser();
    cancellation.throwIfRequested();
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'restart-history-ready');
    await assertRenderer(renderer, `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(imported.bookId)}]'); if(!(button instanceof HTMLButtonElement))return false; button.click(); return true; })()`, 'restart-history-open-book');
    // Synchronized delta with Issue #405: the Book route enters the manuscript now
    // (V2-UX-RET-002); since #406 this card lives on 资料与记录 › 分析, reached from the manuscript.
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(imported.bookId)}]')`, 'restart-history-open-book-manuscript');
    await openAnalysisDestination(renderer, 'restart-history-open-book-to-overview');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled' && document.querySelector('.baseline-analysis-card')?.dataset.resultRevisionOrdinal==='4'`, 'restart-history-visible');
    const restartedHistory = await readBaseline(renderer);
    requireJourney(JSON.stringify(restartedHistory) === JSON.stringify(settledBook), 'restart-history-immutable');
    for (const [ordinal, expectedRevision] of [[1, revision], [2, revision2], [3, revision3]]) {
      const reopened = await readBaseline(renderer, expectedRevision.revisionId);
      requireJourney(reopened?.inspectedRevision?.revision?.ordinal === ordinal && reopened.inspectedRevision.current === false &&
        reopened.inspectedRevision.revision.freshness.state === 'superseded' &&
        JSON.stringify(withoutKey(reopened.inspectedRevision.revision, 'freshness')) === JSON.stringify(withoutKey(expectedRevision, 'freshness')),
      `restart-history-revision-${ordinal}`);
    }
    await assertRenderer(renderer, `document.querySelector('.baseline-analysis-card .analysis-history')?.dataset.historyCount==='4'`, 'restart-history-surface');
    cancellation.throwIfRequested();

    // ---- Issue #48: the Plan Envelope as an authority-bearing boundary --------------------------------
    at('safe-retry-relaunch');
    await closeOwnedBrowser();
    cancellation.throwIfRequested();
    modelAdapterIdentity = RETRY_FIXTURE_IDENTITY;
    const retryFixtureDigest = await expectedFixtureDigest([RETRY_FIXTURE_IDENTITY, FIXTURE_IDENTITY, FIXTURE_BASE_IDENTITY]);
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'safe-retry-ready');
    await assertRenderer(renderer, `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(imported.bookId)}]'); if(!(button instanceof HTMLButtonElement))return false; button.click(); return true; })()`, 'safe-retry-open-book');
    // Synchronized delta with Issue #405: the Book route enters the manuscript now
    // (V2-UX-RET-002); since #406 this card lives on 资料与记录 › 分析, reached from the manuscript.
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(imported.bookId)}]')`, 'safe-retry-open-book-manuscript');
    await openAnalysisDestination(renderer, 'safe-retry-open-book-to-overview');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled' && document.querySelector('.baseline-analysis-card')?.dataset.resultRevisionOrdinal==='4'`, 'safe-retry-book-visible');
    const relaunched = await readBaseline(renderer);
    requireJourney(JSON.stringify(relaunched) === JSON.stringify(settledBook), 'safe-retry-relaunch-immutable');

    at('safe-retry-prepare');
    cancellation.throwIfRequested();
    // 重新分析所选范围 over unit 5 against revision 4: its closure [5, 6] plus the predecessor gap unit 2 recompute.
    const retryOption = settledBook.updateControls?.actions?.['reanalyze-range']?.options?.[4];
    if (retryOption) Object.assign(retryOption, await renderer.evaluate(`window.ai7.getBaselineAnalysisRangePlan(${JSON.stringify({ unitOrdinal: retryOption.unitOrdinal })})`));
    requireJourney(retryOption?.unitOrdinal === 5 && retryOption.startPosition === SAMPLE1_UNIT_RANGES[4][0] && retryOption.endPosition === SAMPLE1_UNIT_RANGES[4][1] &&
      sameRecord(retryOption.expected, { reused: 5, recomputed: 3, invalidated: 1, bypassed: 2 }), 'safe-retry-option', settledBook.updateControls);
    const retryRange = { startPosition: retryOption.startPosition, endPosition: retryOption.endPosition };
    await assertRenderer(renderer, `(() => { const radio=document.querySelector('.baseline-analysis-card [data-update-action="reanalyze-range"] #analysis-range-5'); if(!(radio instanceof HTMLInputElement))return false; radio.click(); return radio.checked; })()`, 'safe-retry-range-select');
    await startUpdate(renderer, 'reanalyze-range', '重新分析所选范围', 'safe-retry-range-click');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, 'safe-retry-prepared', 120_000);
    const preparedRetry = await readBaseline(renderer);
    const retryBoundary = preparedRetry?.planEnvelope?.boundary;
    // #1311 H1 synchronized delta: every kind declares a separate completed-not-json retry.
    requireJourney(preparedRetry?.state === 'settled' && preparedRetry.taskIntent?.mode === 'reanalyze-range' && sameRecord(preparedRetry.update?.selectedRange, retryRange) &&
      preparedRetry.update?.predecessor?.revisionId === revision4.revisionId && sameRecord(preparedRetry.update?.reusePlan?.counts, retryOption.expected) &&
      preparedRetry.providerResolutionPlan?.executionRoute?.fixtureIdentity === RETRY_FIXTURE_IDENTITY && preparedRetry.providerResolutionPlan?.executionRoute?.fixtureSha256 === retryFixtureDigest &&
      JSON.stringify(preparedRetry.providerResolutionPlan?.executionRoute?.fixtureLineage?.map((link) => link.identity)) === JSON.stringify([RETRY_FIXTURE_IDENTITY, FIXTURE_IDENTITY, FIXTURE_BASE_IDENTITY]) &&
      preparedRetry.planEnvelope?.planVersion === 1 && preparedRetry.planVersion?.ordinal === 1 && preparedRetry.planVersion?.state === 'bound' && preparedRetry.planVersion?.planRevisionId === null &&
      preparedRetry.planVersion?.planEnvelopeDigest === preparedRetry.planEnvelope.digest && preparedRetry.planVersions?.length === 1 && preparedRetry.planRevisions?.length === 0 && preparedRetry.planRevision === null &&
      JSON.stringify(retryBoundary?.adaptable?.map((entry) => entry.adaptationClass)) === JSON.stringify(['safe-retry', 'contract-retry']) &&
      JSON.stringify(retryBoundary?.material?.map((entry) => entry.field)) === JSON.stringify(PLAN_MATERIAL_FIELDS) &&
      retryBoundary?.participation?.expected === false && retryBoundary.participation.statement === '预计无需中途参与' &&
      sameRecord(preparedRetry.planVersion?.materialInputs?.selectedRange, retryRange) && preparedRetry.planVersion?.materialInputs?.predecessorRevision?.revisionId === revision4.revisionId &&
      preparedRetry.planVersion?.materialInputs?.providerBinding?.credentialReference === readyConnection.credentialReference &&
      preparedRetry.planVersion?.materialInputs?.runBudgetCeiling === 'unset' && preparedRetry.planVersion?.materialInputs?.outboundDataCategory === 'public-or-synthetic' &&
      preparedRetry.actions?.canAuthorize === false && preparedRetry.actions?.canReconfirmPlan === false,
    'safe-retry-prepared-plan', { update: preparedRetry?.update, planVersion: preparedRetry?.planVersion, boundary: retryBoundary, route: preparedRetry?.providerResolutionPlan?.executionRoute, actions: preparedRetry?.actions });
    // Synchronized delta with Issue #418 (S72 D6, PLAN-012): the Plan Boundary Split reads in the drawer as
    // its two columns — what AI7 may adjust during the Run, and what makes it stop and ask, each locked —
    // with the fifteen fields whose change suspends the plan and the fixture route in 查看技术详情.
    // Synchronized delta with Issue #420 (S74a A4, A5): the plan versions are ②A's closed technical layer,
    // and the start is the drawer bar's, so the card's one action reads 查看计划并开始.
    await assertRenderer(renderer, `(() => {
      const card=document.querySelector('.baseline-analysis-card');
      const open=card?.querySelector('[data-task-plan-open="baseline-analysis"]');
      const versions=card?.querySelector('details.analysis-plan-versions-technical');
      return card?.dataset.planVersion==='1' && card.dataset.planVersionCount==='1' && card.dataset.planRevisionPending==='false' &&
        !card.querySelector('.analysis-plan-boundary') && versions instanceof HTMLDetailsElement && (!versions.open || versions.hidden) &&
        versions.querySelector('.analysis-plan-versions')?.dataset.planVersionCount==='1' && card.querySelector('[data-plan-version-ordinal="1"][data-plan-version-state="bound"]')!==null &&
        !card.querySelector('.analysis-plan-drift-note') && !card.querySelector('[data-analysis-action="view-plan-revision"], [data-analysis-action="reconfirm-plan"], [data-analysis-action="authorize"]') &&
        open instanceof HTMLButtonElement && !open.disabled && open.textContent==='查看计划';
    })()`, 'safe-retry-plan-preview');
    const retryDrawer = await drawerShowing(renderer, preparedRetry.taskIntent.taskIntentId, 'settled', 'safe-retry-drawer');
    requireJourney(retryDrawer?.version === '1' && JSON.stringify(retryDrawer.columns) === JSON.stringify(['运行中 AI7 可以自己调整', '这些一变就先停下来问你']) &&
      JSON.stringify(retryDrawer.adaptable) === JSON.stringify([SAFE_RETRY_ADAPTATION]) && JSON.stringify(retryDrawer.askFirst) === JSON.stringify(LOCKED_BOUNDARY) &&
      JSON.stringify(retryDrawer.participation) === JSON.stringify(['预计无需中途参与']) && retryDrawer.footer === '计划说明，不是运行授权' &&
      retryDrawer.technical['material-fields'] === PLAN_MATERIAL_FIELDS.join('、') &&
      retryDrawer.technical['execution-route'] === `ai7-local-deterministic · ai7-deterministic-fixture · 夹具 ${RETRY_FIXTURE_IDENTITY} · ${retryFixtureDigest}` &&
      retryDrawer.technical['plan-versions'] === `版本 1 · bound · ${preparedRetry.planEnvelope.digest}` && retryDrawer.actions === 0,
    'safe-retry-drawer-plan', retryDrawer);

    at('safe-retry-dispatch');
    cancellation.throwIfRequested();
    const settledRetry = await settleLaunchedRun(renderer, 'safe-retry');

    at('safe-retry-adaptation');
    const revision5 = settledRetry?.resultSetRevision;
    const attemptRetry = settledRetry?.run?.attempt;
    const adaptation = settledRetry?.run?.adaptations?.[0];
    const retrySpans = attemptRetry?.spans ?? [];
    requireJourney(settledRetry?.state === 'settled' && settledRetry.run?.state === 'completed-with-gaps' &&
      settledRetry.authorization?.planEnvelopeDigest === preparedRetry.planEnvelope.digest && settledRetry.authorization?.planVersionOrdinal === 1 &&
      settledRetry.planVersion?.state === 'bound' &&
      JSON.stringify(retrySpans.map((span) => [span.unitOrdinal, span.attemptIndex])) === JSON.stringify([[2, 1], [5, 1], [5, 2], [6, 1]]) &&
      retrySpans.every((span) => DIGEST_PATTERN.test(span.payloadDigest) && span.harnessSessionId === attemptRetry.executionBinding.harnessSessionId) &&
      retrySpans[1].payloadDigest !== retrySpans[2].payloadDigest &&
      // Issue #286: the payloads differ by construction on the one Session, and the unit message repeats byte for byte.
      retrySpans.every((span) => DIGEST_PATTERN.test(span.unitMessageDigest)) && retrySpans[1].unitMessageDigest === retrySpans[2].unitMessageDigest &&
      settledRetry.run.adaptations?.length === 1 && adaptation?.unitOrdinal === 5 && adaptation.adaptationClass === 'safe-retry' && adaptation.attemptIndex === 2 && adaptation.ordinal === 1 &&
      adaptation.failureCode === 'PROVIDER_ERROR' && adaptation.failureStatus === 503 && adaptation.failureClass === 'adapter-failure' && adaptation.classifiedReason.includes('PROVIDER_ERROR') &&
      adaptation.label === `计划内调整 · 单元 5 安全重试 1 次 · ${adaptation.classifiedReason}` &&
      adaptation.planEnvelopeDigest === preparedRetry.planEnvelope.digest && adaptation.bindingDigest === attemptRetry.executionBinding.bindingDigest &&
      adaptation.attemptId === attemptRetry.attemptId && adaptation.runRecordId === settledRetry.run.runRecordId && adaptation.firstPayloadDigest === retrySpans[1].payloadDigest &&
      adaptation.firstUnitMessageDigest === retrySpans[1].unitMessageDigest && adaptation.repetition === 'byte-identical' &&
      adaptation.retry?.spanOrdinal === retrySpans[2].ordinal && adaptation.retry.unitMessageDigest === retrySpans[2].unitMessageDigest &&
      adaptation.retry.payloadDigest === retrySpans[2].payloadDigest &&
      UUID_PATTERN.test(adaptation.adaptationId) && DIGEST_PATTERN.test(adaptation.requestDigest) && typeof adaptation.recordedAt === 'string' &&
      // Synchronized delta (#274, #275): three recomputed units, unit 5's safe retry, the reduction's
      // turn, and the sample's.
      revision5?.ordinal === 5 && revision5.usage?.requests === 5 + SAMPLING_TURNS && revision5.units?.[4]?.state === 'closed' && revision5.units[4].lineage?.kind === 'recomputed' &&
      revision5.units[1]?.state === 'gap' && revision5.gaps?.length === 1 && revision5.gaps[0].unitOrdinal === 2 && !revision5.gaps[0].reason.includes('安全重试') &&
      JSON.stringify(revision5.provenance?.adaptations) === JSON.stringify({ count: 1, unitOrdinals: [5] }) && revision5.provenance?.planVersion === 1 &&
      revision5.provenance?.runRecordId === settledRetry.run.runRecordId && revision5.bindingPin?.bindingDigest === attemptRetry.executionBinding.bindingDigest &&
      revision5.adapterPin?.fixtureIdentity === RETRY_FIXTURE_IDENTITY && revision5.adapterPin?.fixtureSha256 === retryFixtureDigest &&
      sameRecord(revision5.update?.counts, retryOption.expected) && revision5.coverage?.unitsClosed === SAMPLE1_UNITS - 1 && revision5.coverage?.gapCount === 1 &&
      // Synchronized delta (#276): this Run's report counts the adaptation, and its reflection closed
      // from the fixture entry keyed by this Run's own accounting.
      settledRetry.taskOutcome?.report?.units?.retried === 1 && settledRetry.taskOutcome?.report?.ifRedone?.state === 'closed',
    'safe-retry-record', { run: settledRetry?.run === undefined ? undefined : { ...settledRetry.run, attempt: undefined }, adaptation, spans: retrySpans, provenance: revision5?.provenance, usage: revision5?.usage });
    await assertRenderer(renderer, `(() => {
      const card=document.querySelector('.baseline-analysis-card');
      const timeline=card?.querySelector('.analysis-timeline');
      const entry=timeline?.querySelector('[data-timeline-kind="adaptation"][data-adaptation-unit="5"][data-adaptation-class="safe-retry"]');
      return card?.dataset.resultRevisionOrdinal==='5' && card.dataset.adaptationCount==='1' && card.querySelector('.analysis-run')?.dataset.runAdaptations==='1' &&
        timeline?.dataset.timelineAdaptations==='1' && timeline.querySelectorAll('[data-timeline-kind="transition"]').length===4 && entry!==null &&
        entry.textContent.includes(${JSON.stringify(adaptation.label)}) && entry.textContent.includes(${JSON.stringify(adaptation.bindingDigest)}) &&
        card.querySelector('[data-analysis-adaptation-unit="5"][data-analysis-adaptation-class="safe-retry"]')?.textContent===${JSON.stringify(adaptation.label)} &&
        card.querySelector('[data-analysis-unit="5"][data-analysis-unit-state="closed"][data-analysis-unit-adaptations="1"]')!==null &&
        card.querySelectorAll('[data-analysis-unit-adaptations]').length===1 && card.textContent.includes('计划版本 1') && ${ONLY_ANALYSIS_ACTIONS};
    })()`, 'safe-retry-overview-surface');

    // Ordinary starts choose sampling/retry in the first plan; retained prepared-plan controls are exercised below.
    at('reanalyze-range-prepare');
    await assertRenderer(renderer, `(() => { const radio=document.querySelector('.baseline-analysis-card #analysis-range-8');if(!(radio instanceof HTMLInputElement)||radio.disabled)return false;radio.click();return radio.checked;})()`, 'current-range-selection');
    await startUpdate(renderer, 'reanalyze-range', '重新分析所选范围', 'current-range-open', false);
    try {
      for (const [width,height] of [[1280,800],[1008,681]]) {
        at(width===1280?'launch-options-wide':'launch-options-gate');
        await renderer.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
        // With the Task Drawer docked the page makes room for it by a transition of its padding: once the new width has settled, the
        // editor brings the bar back into view, and its open 选项 panel follows it.
        await waitFor(renderer,`document.body.getAnimations().length===0`,`launch-options-settled-${width}`);
        await renderer.evaluate(`document.querySelector('[data-task-launch-kind] .task-launch-options > summary')?.scrollIntoView({block:'center',behavior:'instant'})`);
        if (!(await renderer.evaluate(`document.querySelector('[data-task-launch-kind] .task-launch-options').open`))) await pointerClick(renderer,waitFor,'[data-task-launch-kind] .task-launch-options > summary','launch-options-open');
        await pointerClick(renderer,waitFor,'[data-task-launch-kind] [data-task-launch-option="sampling"]','launch-without-sampling');
        const retry='[data-task-launch-kind] [data-task-launch-option="retry"]';
        const chooseRetry=async value=>{
          const index=await renderer.evaluate(`Array.from(document.querySelector(${JSON.stringify(retry)}).options).findIndex(option=>option.value===${JSON.stringify(value)})`);
          await pointerClick(renderer,waitFor,`${retry} + .ui-select-trigger`,'launch-retry-open');
          await pointerClick(renderer,waitFor,`${retry} ~ .ui-select-popover [data-index="${index}"]`,'launch-retry-option');
        };
        await chooseRetry('never');
        requireJourney(await renderer.evaluate(`!document.querySelector('[data-task-launch-kind] [data-task-launch-option="sampling"]').checked && document.querySelector('[data-task-launch-kind] [data-task-launch-option="retry"]').value==='never'`),'launch-options-selected');
        if(width===1280){await pointerClick(renderer,waitFor,'[data-task-launch-kind] [data-task-launch-option="sampling"]','launch-restore-sampling');await chooseRetry('auto');}
      }
    } finally {await renderer.send('Emulation.clearDeviceMetricsOverride');}
    at('plan-revision-dispatch'); // This start freezes options in version 1; no ordinary prepared-plan revision exists.
    await launchTaskFromBar(renderer,waitFor,'current-range-launch');
    const settledDrift = await settleLaunchedRun(renderer, 'current-range');
    const revision6 = settledDrift.resultSetRevision;
    requireJourney(revision6.ordinal===6 && revision6.update.mode==='reanalyze-range', 'current-range-result');
    requireJourney(settledDrift.planVersion.edits.removedSteps.includes('assurance-sampling') && settledDrift.planVersion.edits.disallowedAdaptations.includes('safe-retry'),'launch-options-frozen');
    const nextSequence = settledDrift.updateControls.working.journalSequence + 1;
    await saveEditorSuffix(renderer, '，J-04 计划版本形成后的确认编辑', nextSequence, cancellation);
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.freshnessState==='stale'`, 'current-range-edited');
    at('plan-revision-edit-unchanged');
    requireJourney((await readBaseline(renderer)).planEnvelope.digest===settledDrift.planEnvelope.digest,'launch-plan-unchanged-after-edit');
    at('sync-current-prepare');
    at('connectivity-offline-bar');
    await writeFile(connectivityPath, 'offline');
    await startUpdate(renderer, 'sync-current', '同步到当前稿件', 'offline-sync-open', false, true);
    // A new start has no prepared record; the optional timing choice and launch remain keyboard reachable.
    try {
      for(const [width,height] of [[1280,800],[1008,681]]) {
        await renderer.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
        await openLaunchOptions(renderer, waitFor, '[data-task-launch-kind]', `offline-options-${width}`);
        await pointerClick(renderer, waitFor, '[data-task-launch-kind] [data-task-start-when] + .ui-select-trigger', `offline-timing-${width}`);
        await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        requireJourney(await renderer.evaluate(`(() => {const focus=document.activeElement,rect=focus.getBoundingClientRect();return rect.left>=0&&rect.right<=innerWidth&&rect.top>=0&&rect.bottom<=innerHeight;})()`)===true, `offline-launch-timing-${width}`);
      }
    } finally {await renderer.send('Emulation.clearDeviceMetricsOverride');}
    await chooseLaunchOption(renderer, waitFor, '[data-task-launch-kind] [data-task-start-when]', 'when-online', 'offline-launch-choice');
    at('connectivity-start-when-online');
    const offlineIntent = await launchTaskFromBar(renderer, waitFor, 'offline-sync');
    const waitingDrawer = await drawerShowing(renderer,offlineIntent,'waiting','offline-sync-waiting');
    const waitingAnalysis = await readBaseline(renderer);
    requireJourney(waitingDrawer.bar.status==='等待网络' && waitingAnalysis.run.state==='awaiting-connectivity' && waitingAnalysis.run.attempt===null && waitingAnalysis.taskOutcome===null,
      'offline-launch-no-send',waitingDrawer.bar);
    requireJourney(waitingDrawer.pill==='等待网络' && waitingDrawer.bar.state==='started' && waitingDrawer.bar.statement===null &&
      waitingDrawer.bar.note==='已记录这次授权。联网、并确认计划没有变化后会自动开始；在此之前不会发送任何内容' &&
      barActions(waitingDrawer)==='cancel-wait:取消任务:enabled|run-link:查看运行:enabled','offline-launch-waiting-bar',waitingDrawer.bar);
    requireJourney(waitingAnalysis.authorization.origin==='standard-direct' && waitingAnalysis.authorization.authority==='standard-direct-dispatch' &&
      waitingAnalysis.run.progress===null && waitingAnalysis.run.stateLabel==='等待网络 · 未启动' &&
      sameValue(waitingAnalysis.run.transitions.map(transition=>transition.state),['authorized','awaiting-connectivity']),'offline-launch-waiting-record');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card .analysis-state')?.textContent==='等待网络 · 未启动'`,'offline-launch-waiting-card');
    const offlineAttention=await renderer.evaluate(`window.ai7.inspectGlobalAttention()`);
    requireJourney(offlineAttention.groups.flatMap(group=>group.items).some(item=>item.target.kind==='analysis'&&item.target.taskIntentId===offlineIntent&&item.group==='active'&&item.state==='analysis-waiting-network'),'offline-launch-waiting-attention');
    at('connectivity-cancel');
    try {
      for(const [width,height] of [[1280,800],[1008,681]]) {
        await renderer.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
        await waitFor(renderer, `(() => {if(innerWidth!==${width}||innerHeight!==${height})return false;const button=document.querySelector('#task-drawer [data-task-drawer-control="cancel-wait"]');button.scrollIntoView({block:'center',behavior:'instant'});button.focus({preventScroll:true});const rect=button.getBoundingClientRect();return !button.disabled && document.activeElement===button && rect.left>=0&&rect.right<=innerWidth&&rect.top>=0&&rect.bottom<=innerHeight;})()`, `offline-launch-cancel-${width}`);
      }
    } finally {await renderer.send('Emulation.clearDeviceMetricsOverride');}
    await reviewAction(renderer,'#task-drawer [data-task-drawer-control="cancel-wait"]','offline-launch-cancel');
    const cancelledDrawer = await drawerShowing(renderer,offlineIntent,'cancelled','offline-launch-cancelled');
    const waitingSource = await renderer.evaluate(`window.ai7.inspectTaskPlan({kind:'baseline-analysis',ref:${JSON.stringify(offlineIntent)}})`);
    const waitingActions = waitingSource.relaunch ? 'redo:重新开始…:enabled|run-link:查看运行:enabled' : 'run-link:查看运行:enabled';
    requireJourney(cancelledDrawer.pill==='已取消' && cancelledDrawer.bar.status==='已取消 · 未发送任何内容' && barActions(cancelledDrawer)===waitingActions,'offline-launch-cancelled-no-send',cancelledDrawer.bar);
    const cancelledAnalysis=await readBaseline(renderer);
    requireJourney(cancelledAnalysis.run.state==='cancelled'&&cancelledAnalysis.run.stateLabel==='已取消 · 未启动'&&cancelledAnalysis.run.attempt===null&&cancelledAnalysis.taskOutcome===null&&
      sameValue(cancelledAnalysis.run.transitions.map(transition=>transition.state),['authorized','awaiting-connectivity','cancelled']),'offline-launch-cancelled-record');
    await reviewAction(renderer,'#task-drawer [data-task-drawer-control="close"]','offline-launch-close');
    at('connectivity-wait-again');
    await startUpdate(renderer, 'sync-current', '同步到当前稿件', 'current-sync-launch');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanState==='waiting'`,'current-sync-waits-offline');
    at('connectivity-online-dispatch');
    await writeFile(connectivityPath,'online');
    const onlineSettled = await settleLaunchedRun(renderer, 'current-sync');
    const againIntent = onlineSettled.taskIntent.taskIntentId;
    requireJourney(onlineSettled.resultSetRevision.ordinal===7 && onlineSettled.resultSetRevision.update.mode==='sync-current', 'current-sync-result');
    requireJourney(sameValue(onlineSettled.run.transitions.slice(0,4).map(transition=>transition.state),['authorized','awaiting-connectivity','admitted','executing']) &&
      onlineSettled.run.attempt!==null && onlineSettled.taskOutcome.resultSetRevisionId===onlineSettled.resultSetRevision.revisionId,'offline-launch-reconnected-record');

    at('quick-start-set-rule');
    cancellation.throwIfRequested();
    const ruleInputs = onlineSettled.planVersion.materialInputs;
    const ruleBinds = {
      模型服务: `DeepSeek 开放平台 · ${ruleInputs.providerBinding.modelId}（凭据引用 ${ruleInputs.providerBinding.credentialReference}）`,
      工序: `基线分析 · ${ruleInputs.artifactPin.identity} ${ruleInputs.artifactPin.version}（方案修订 ${ruleInputs.artifactPin.sidecarRevision}）`,
      预算上限: '未设置任务预算上限',
      发送内容类别: '公开或合成材料',
      会得到: ruleInputs.expectedOutcome,
    };
    await assertRenderer(renderer, `(() => { const full=document.querySelector('#task-drawer [data-task-drawer-control="mode-full"]'); if(!(full instanceof HTMLButtonElement))return false; if(full.getAttribute('aria-pressed')!=='true')full.click(); return true; })()`, 'rule-drawer-full');
    await waitFor(renderer, `document.querySelector('#task-drawer [data-task-plan-default-rule="offered"] [data-task-drawer-control="default-rule"]')?.disabled===false`, 'rule-offered');
    const offeredRule = await readDefaultRule(renderer);
    // Offered on the settled plan, nothing set yet: the standard start set no rule (AUTH-009). What the rule binds is one
    // closed disclosure beside the action, and the one click sets it (Issue #1410 item 19).
    requireJourney(offeredRule?.current === null && offeredRule.action?.text === '设为快速开始默认' && offeredRule.confirm?.hidden === true &&
      offeredRule.confirm.heading === '这条默认规则会绑定的内容' &&
      offeredRule.confirm.lead === '以后用快速开始更新这本书的分析时，AI7 会先准备计划：计划与下面这些一致时直接开始，不再停下来等你确认；有任何不同都会停在计划上，等你看过再开始。规则不会自己开始任何任务。' &&
      JSON.stringify(offeredRule.confirm.binds) === JSON.stringify(ruleBinds) && JSON.stringify(offeredRule.confirm.buttons) === '[]' &&
      JSON.stringify((await renderer.evaluate(`window.ai7.inspectDefaultExecutionRules()`))?.rules) === '[]', 'rule-offered-closed', offeredRule);
    await reviewAction(renderer, '#task-drawer [data-task-drawer-control="default-rule"]', 'rule-set');
    await waitFor(renderer, `document.querySelector('#task-drawer .task-plan-default-rule-current')?.dataset.defaultRuleState==='active'`, 'rule-set-shown');
    const setRule = await readDefaultRule(renderer);
    requireJourney(setRule?.current === '这本书的默认执行规则：开始同步 · 第 1 版（使用中，由这份计划设定）' && setRule.offered === 'unavailable' &&
      setRule.action?.disabled === true && setRule.action.reason === '默认执行规则「开始同步 · 第 1 版」就是由这份计划设定的，正在使用。', 'rule-set-drawer', setRule);
    const rulesAfterSet = await renderer.evaluate(`window.ai7.inspectDefaultExecutionRules()`);
    const rule = rulesAfterSet?.rules?.[0];
    requireJourney(rulesAfterSet?.rules?.length === 1 && rule?.name === '开始同步 · 第 1 版' && rule.pattern === 'sync-current' && rule.state === 'active' &&
      rule.sourceTaskIntentId === againIntent && rule.sourcePlanEnvelopeDigest === onlineSettled.planEnvelope.digest &&
      JSON.stringify(Object.fromEntries(rule.binds.map((row) => [row.label, row.value]))) === JSON.stringify(ruleBinds) &&
      rulesAfterSet.statement === '默认执行规则只在你点快速开始时使用：它不会自己开始任何任务；每次开始都会留下那一次的计划和运行授权，并写明按哪一版规则开始。',
    'rule-set-record', rulesAfterSet);
    const ruleSettled = await readBaseline(renderer);
    // The manuscript has not moved since the sync, so 同步 has nothing to read: its quick start names the rule and waits.
    const syncQuick = ruleSettled?.updateControls?.actions?.['sync-current']?.quickStart;
    requireJourney(syncQuick?.available === false && syncQuick.reason === '结果集修订版仍绑定当前稿件；只有在已确认编辑使精确修订版新鲜度为“已过期”后才可同步到当前稿件。' &&
      sameRecord(syncQuick.rule, { ruleId: rule.ruleId, ruleVersionId: rule.ruleVersionId, ordinal: 1, name: '开始同步 · 第 1 版' }),
    'rule-sync-waits-for-an-edit', syncQuick);

    at('quick-start-fallback');
    cancellation.throwIfRequested();
    await saveEditorSuffix(renderer, '，J-04 快速开始前的确认编辑', ruleSettled.updateControls.working.journalSequence + 1, cancellation);
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.freshnessState==='stale'`, 'quick-stale');
    await writeFile(connectivityPath, 'offline');
    await quickStart(renderer, 'sync-current', '同步到当前稿件', '开始同步 · 第 1 版', 'quick-offline');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='prepared' && document.querySelector('#task-drawer .task-bar-refusal')`, 'quick-offline-prepared', 120_000);
    const fellBack = await readBaseline(renderer);
    // It stopped at the plan and recorded nothing: no authorization, no Run (TASK-026).
    requireJourney(fellBack?.state === 'prepared' && fellBack.taskIntent?.mode === 'sync-current' && fellBack.authorization === null && fellBack.run === null,
      'quick-offline-nothing-recorded', { state: fellBack?.state, authorization: fellBack?.authorization, run: fellBack?.run });
    const fellBackIntent = fellBack.taskIntent.taskIntentId;
    const fellBackDrawer = await drawerShowing(renderer, fellBackIntent, 'offline', 'quick-offline-drawer');
    requireJourney(fellBackDrawer?.bar?.refusal === '快速开始没有开始这项任务：离线：这份计划要连到模型服务，而这台设备现在没有网络；可以在计划里选择联网后开始任务。' &&
      barActions(fellBackDrawer) === 'start-when-online:联网后开始任务:enabled|save-draft:仅保存任务草稿:enabled|revise:返回修改:enabled',
    'quick-offline-bar', fellBackDrawer?.bar);

    at('quick-start-started');
    cancellation.throwIfRequested();
    await writeFile(connectivityPath, 'online');
    await quickStart(renderer, 'sync-current', '同步到当前稿件', '开始同步 · 第 1 版', 'quick-online');
    await waitFor(renderer, `['settled','failed','interrupted'].includes(document.querySelector('.baseline-analysis-card')?.dataset.analysisState) && document.querySelector('.baseline-analysis-card')?.dataset.resultRevisionOrdinal==='8'`, 'quick-settled', 180_000);
    const quickSettled = await readBaseline(renderer);
    const quickStates = quickSettled?.run?.transitions?.map((transition) => transition.state) ?? [];
    // The Task the stop left prepared is prepared again — unchanged, so revised in place (#48) — and started exactly as
    // 开始任务 records it: its own authorization, its origin the rule, naming the version the editor started under
    // (TASK-020, TASK-028).
    requireJourney(quickSettled?.state === 'settled' && quickSettled.taskIntent?.taskIntentId === fellBackIntent && quickSettled.taskIntent?.mode === 'sync-current' &&
      quickSettled.authorization?.origin === 'default-execution-rule' && quickSettled.authorization.ruleVersionId === rule.ruleVersionId &&
      quickSettled.authorization.authority === 'standard-direct-dispatch' && quickSettled.authorization.planEnvelopeDigest === quickSettled.planEnvelope?.digest &&
      JSON.stringify(quickStates.slice(0, 3)) === JSON.stringify(['authorized', 'admitted', 'executing']) &&
      quickSettled.run?.transitions?.[0]?.detail === '快速开始按默认执行规则记录了运行授权。' &&
      quickSettled.resultSetRevision?.ordinal === 8 && quickSettled.resultSetRevision?.update?.mode === 'sync-current',
    'quick-started-run', { state: quickSettled?.state, authorization: quickSettled?.authorization, transitions: quickStates });
    const quickDrawer = await drawerShowing(renderer, quickSettled.taskIntent.taskIntentId, 'settled', 'quick-started-drawer');
    await assertRenderer(renderer, `(() => { const notice=document.querySelector('#task-drawer .task-plan-quick-started'); return notice?.dataset.taskPlanQuickStarted===${JSON.stringify(rule.ruleVersionId)} && notice.textContent==='已按默认执行规则「开始同步 · 第 1 版」快速开始 · 查看规则'; })()`, 'quick-started-notice');
    requireJourney(quickDrawer?.bar?.status === '已完成' && quickDrawer.bar.refusal === null, 'quick-started-bar', quickDrawer?.bar);

    at('quick-start-rules-page');
    cancellation.throwIfRequested();
    await reviewAction(renderer, '#task-drawer [data-task-drawer-control="view-rules"]', 'rules-open');
    await waitFor(renderer, `document.querySelector('[data-screen="knowledge-base"] .knowledge-base')?.dataset.ruleCount==='1'`, 'rules-page');
    const readRuleCard = () => renderer.evaluate(`(() => {
      const card=document.querySelector('.knowledge-base .default-rule-card');
      if(!(card instanceof HTMLElement))return null;
      return {
        id:card.dataset.ruleId, state:card.dataset.ruleState, pattern:card.dataset.rulePattern, ordinal:card.dataset.ruleOrdinal,
        heading:card.querySelector('h3')?.textContent, pill:card.querySelector('.status-pill')?.textContent, does:card.querySelector(':scope > p')?.textContent,
        binds:Object.fromEntries(Array.from(card.querySelectorAll('[data-rule-bind]')).map((node)=>[node.dataset.ruleBind,node.textContent])),
        view:card.querySelector('[data-rule-action="view"]')?.textContent, deactivate:card.querySelector('[data-rule-action="deactivate"]')?.textContent??null,
      };
    })()`);
    const ruleCard = await readRuleCard();
    requireJourney(ruleCard?.id === rule.ruleId && ruleCard.state === 'active' && ruleCard.pattern === 'sync-current' && ruleCard.ordinal === '1' &&
      ruleCard.heading === `《J-04 sample1 基线稿件分析》 · 开始同步 · 第 1 版` && ruleCard.pill === '使用中' &&
      ruleCard.does === '点「开始同步」后，AI7 先准备计划：计划与这条规则一致时直接开始，只重新分析改动过的部分，其余沿用；有任何不同都停在计划上，等你看过再开始。' &&
      JSON.stringify(ruleCard.binds) === JSON.stringify(ruleBinds) && ruleCard.view === '查看' && ruleCard.deactivate === '停用', 'rules-card', ruleCard);
    await reviewAction(renderer, '.knowledge-base .default-rule-card [data-rule-action="deactivate"]', 'rules-deactivate');
    await waitFor(renderer, `document.querySelector('.knowledge-base .default-rule-card')?.dataset.ruleState==='deactivated'`, 'rules-deactivated');
    const offCard = await readRuleCard();
    const rulesAfterOff = await renderer.evaluate(`window.ai7.inspectDefaultExecutionRules()`);
    // 停用 keeps the rule and its version on record; quick start no longer uses it.
    requireJourney(offCard?.pill === '已停用' && offCard.deactivate === null && rulesAfterOff?.rules?.length === 1 &&
      rulesAfterOff.rules[0].state === 'deactivated' && rulesAfterOff.rules[0].ruleVersionId === rule.ruleVersionId, 'rules-off', { offCard, rules: rulesAfterOff?.rules });

    // A rule-stopped quick start still produces a prepared task. Its editor keeps the pre-existing revision controls.
    // Use a separate admitted sample1 Book so the ordinary launch history above stays independent.
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'legacy-plan-import-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'legacy-plan-import-library-ready');
    const legacyBook = await importSample1(renderer, cancellation, true);
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'legacy-plan-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'legacy-plan-library-ready');
    await reviewAction(renderer, `button[data-book-id="${legacyBook.bookId}"]`, 'legacy-plan-book');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id="${legacyBook.bookId}"]')`, 'legacy-plan-book-ready');
    await openAnalysisDestination(renderer, 'legacy-plan-analysis');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card [data-analysis-action="start"]')?.disabled===false`, 'legacy-plan-first-ready');
    await pointerClick(renderer,waitFor,'.baseline-analysis-card [data-analysis-action="prepare"]','legacy-plan-first');
    await launchTaskFromBar(renderer,waitFor,'legacy-plan-first'); await settleLaunchedRun(renderer,'legacy-plan-first');
    await reviewAction(renderer,'#task-drawer [data-task-drawer-control="close"]','legacy-plan-first-close');
    await startUpdate(renderer,'reanalyze-book','重新分析全书','legacy-plan-book-run'); await settleLaunchedRun(renderer,'legacy-plan-book-run');
    if(await renderer.evaluate(`!!document.querySelector('.task-result-window')`)) await pointerClick(renderer,waitFor,'.task-result-window [data-task-result-action="close"]','legacy-plan-result-close');
    await reviewAction(renderer,'#task-drawer [data-task-drawer-control="mode-full"]','legacy-plan-rule-full');
    await waitFor(renderer, `document.querySelector('#task-drawer [data-task-drawer-control="default-rule"]')?.disabled===false`,'legacy-plan-rule-ready');
    await reviewAction(renderer,'#task-drawer [data-task-drawer-control="default-rule"]','legacy-plan-rule');
    const legacyRule = (await renderer.evaluate(`window.ai7.inspectDefaultExecutionRules()`)).rules.find(rule=>rule.bookId===legacyBook.bookId&&rule.pattern==='reanalyze-book');
    requireJourney(legacyRule?.state==='active','legacy-plan-rule-record');
    await reviewAction(renderer,'#task-drawer [data-task-drawer-control="close"]','legacy-plan-rule-close');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card [data-analysis-action="quick-reanalyze-book"]')?.dataset.ruleVersionId===${JSON.stringify(legacyRule.ruleVersionId)}`,'legacy-plan-rule-projected');
    await assertRenderer(renderer, `(() => {document.querySelector('.baseline-analysis-card [data-analysis-tab="history"]').click();document.querySelector('.baseline-analysis-card #analysis-range-3').click();return true;})()`, 'legacy-plan-quick-range');
    await writeFile(connectivityPath,'offline');
    await quickStart(renderer,'reanalyze-book','重新分析全书',legacyRule.name,'legacy-plan-quick-offline');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='prepared' && document.querySelector('#task-drawer')?.dataset.taskPlanStart==='offline'`,'legacy-plan-prepared');
    await writeFile(connectivityPath,'online');
    // Prepared work is read on opening its plan; unlike a queued Run it has no reconnect transition to follow.
    await pointerClick(renderer,waitFor,'#task-drawer [data-task-drawer-control="close"]','legacy-plan-online-close');
    await pointerClick(renderer,waitFor,'.baseline-analysis-card [data-task-plan-open="baseline-analysis"]','legacy-plan-online-open');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanStart==='ready'`,'legacy-plan-online');
    // Changing this retained prepared task's mode opens the same legacy editor with a fresh range Task.
    await pointerClick(renderer,waitFor,'#task-drawer [data-task-drawer-control="close"]','legacy-plan-initial-close');
    await pointerClick(renderer,waitFor,'.baseline-analysis-card [data-analysis-tab="history"]','legacy-plan-initial-history');
    await pointerClick(renderer,waitFor,'.baseline-analysis-card #analysis-range-3','legacy-plan-initial-range');
    await pointerClick(renderer,waitFor,'.baseline-analysis-card [data-analysis-action="reanalyze-range"]','legacy-plan-initial-read');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanStart==='ready' && window.ai7.inspectBaselineAnalysis().then(plan=>plan.update?.mode==='reanalyze-range' && plan.run===null)`,'legacy-plan-initial-ready');
    const legacyTask = (await readBaseline(renderer)).taskIntent.taskIntentId;
    const prepareLegacyRange = async unit => {
      const expected=await renderer.evaluate(`window.ai7.getBaselineAnalysisRangePlan(${JSON.stringify({unitOrdinal:unit})})`);
      if(await renderer.evaluate(`document.querySelector('#task-drawer')?.dataset.taskDrawer==='open'`)) await pointerClick(renderer,waitFor,'#task-drawer [data-task-drawer-control="close"]','legacy-plan-close');
      await pointerClick(renderer,waitFor,'.baseline-analysis-card [data-analysis-tab="history"]','legacy-plan-history');
      await pointerClick(renderer,waitFor,`.baseline-analysis-card #analysis-range-${unit}`,'legacy-plan-select-range');
      await pointerClick(renderer,waitFor,'.baseline-analysis-card [data-analysis-action="reanalyze-range"]','legacy-plan-read-range');
      await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskDrawer==='open' && document.querySelector('#task-drawer')?.dataset.taskPlanRef===${JSON.stringify(legacyTask)} && ['ready','changed'].includes(document.querySelector('#task-drawer')?.dataset.taskPlanStart) && window.ai7.inspectBaselineAnalysis().then(plan=>{const range=plan.planRevision?.proposed?.selectedRange??plan.update?.selectedRange;return range?.startPosition===${expected.selectedRange.startPosition}&&range.endPosition===${expected.selectedRange.endPosition};})`,'legacy-plan-updated');
    };
    try {
      for(const [width,height] of [[1280,800],[1008,681]]) {
        await renderer.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
        at('plan-revision-prepare');
        await prepareLegacyRange(3);
        if((await readBaseline(renderer)).planRevision!==null){await pointerClick(renderer,waitFor,'#task-drawer [data-task-drawer-control="reconfirm-plan"]','legacy-plan-initial-reconfirm');await waitFor(renderer,`document.querySelector('#task-drawer')?.dataset.taskPlanStart==='ready'`,'legacy-plan-initial-current');}
        const before=await readBaseline(renderer), digest=before.planEnvelope.digest;
        at('plan-revision-drift');
        await prepareLegacyRange(8);
        const changed=await readBaseline(renderer);
        requireJourney(changed.taskIntent.taskIntentId===legacyTask && changed.authorization===null && changed.run===null && changed.planRevision?.changedFields.includes('selectedRange'),'legacy-plan-material-drift');
        at('second-book-plan-revision');
        const attention=await renderer.evaluate(`window.ai7.inspectGlobalAttention()`);
        const decision=attention.groups.flatMap(group=>group.items).find(item=>item.target.kind==='analysis-plan'&&item.target.taskIntentId===legacyTask);
        requireJourney(decision?.group==='decisions'&&decision.state==='analysis-plan-revision'&&decision.nextStep==='reconfirm-plan','legacy-plan-attention-decision');
        at('open-plan-revision');
        await pointerClick(renderer,waitFor,'#task-drawer [data-task-drawer-control="close"]','legacy-plan-attention-close');
        await sidebarNavigate(renderer, SIDEBAR.destination('attention'), 'legacy-plan-attention-open');
        await pointerClick(renderer,waitFor,`[data-attention-open="${decision.itemId}"]`,'legacy-plan-attention-item');
        await waitFor(renderer,`document.querySelector('[data-screen="global-attention"]') && document.querySelector('#task-drawer')?.dataset.taskPlanRef===${JSON.stringify(legacyTask)} && document.querySelector('#task-drawer')?.dataset.taskPlanState==='changed'`,'legacy-plan-attention-target');
        const stillPending=await renderer.evaluate(`window.ai7.taskOverviewCall(${JSON.stringify({operation:'inspectBaselineAnalysis',bookId:legacyBook.bookId,input:{revisionId:null}})})`);
        requireJourney(stillPending.taskIntent.taskIntentId===legacyTask&&stillPending.planRevision?.state==='pending','legacy-plan-attention-open-read-only');
        await pointerClick(renderer,waitFor,'#task-drawer [data-task-drawer-control="close"]','legacy-plan-attention-return');
        await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'legacy-plan-return-library');
        await waitFor(renderer,`document.querySelector('[data-screen="landing"]')`,'legacy-plan-return-library-ready');
        await reviewAction(renderer,`button[data-book-id="${legacyBook.bookId}"]`,'legacy-plan-return-book');
        await waitFor(renderer,`document.querySelector('.editor-shell[data-book-id="${legacyBook.bookId}"]')`,'legacy-plan-return-book-ready');
        await openAnalysisDestination(renderer,'legacy-plan-return-analysis');
        await pointerClick(renderer,waitFor,'.baseline-analysis-card [data-task-plan-open="baseline-analysis"]','legacy-plan-return-drawer');
        at('plan-revision-drawer-diff');
        await pointerClick(renderer,waitFor,'#task-drawer [data-task-drawer-control="view-plan-revision"]','legacy-plan-diff-open');
        await waitFor(renderer, `!document.querySelector('#task-drawer .task-plan-drift-table')?.hidden`,'legacy-plan-diff-visible');
        at('plan-revision-bar');
        requireJourney(await renderer.evaluate(`!document.querySelector('#task-drawer [data-task-drawer-control="start"]') && document.querySelector('#task-drawer [data-task-drawer-control="reconfirm-plan"]')?.disabled===false`),'legacy-plan-reconfirm-gate');
        at('plan-revision-stale-authorize');
        // The legacy drawer still owns authorization; a stale digest cannot start that retained task.
        const refused=await renderer.evaluate(`window.ai7.authorizeBaselineAnalysis(${JSON.stringify({taskIntentId:legacyTask,planEnvelopeDigest:digest})}).then(()=>null,error=>error.code)`);
        requireJourney(refused==='ANALYSIS_PLAN_REVISION_REQUIRED' && (await readBaseline(renderer)).run===null,'legacy-plan-stale-refused');
        at('plan-revision-revert');
        await prepareLegacyRange(3);
        requireJourney((await readBaseline(renderer)).planEnvelope.digest===digest && (await readBaseline(renderer)).planRevision===null,'legacy-plan-reverted');
        at('plan-revision-reconfirm');
        await prepareLegacyRange(8);
        await pointerClick(renderer,waitFor,'#task-drawer [data-task-drawer-control="reconfirm-plan"]','legacy-plan-reconfirm');
        await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanStart==='ready'`,'legacy-plan-current');
        at('plan-revision-drawer-range');
        await pointerClick(renderer,waitFor,'#task-drawer [data-task-drawer-control="mode-full"]','legacy-plan-range-full');
        const current=await readBaseline(renderer), range=current.update.selectedRange;
        requireJourney(current.taskIntent.taskIntentId===legacyTask && current.planVersion.ordinal>before.planVersion.ordinal && (await readDrawer(renderer)).terms['要处理'].includes(`第 ${range.startPosition}–${range.endPosition} 段`),'legacy-plan-range-shown');
        at('plan-edit-open');
        await pointerClick(renderer,waitFor,'#task-drawer [data-task-drawer-control="revise"]','legacy-plan-revise');
        at('plan-edit-remove');
        for(const item of ['assurance-sampling','safe-retry'])await pointerClick(renderer,waitFor,`#task-drawer [data-task-plan-item="${item}"] [data-task-plan-edit="remove"]`,'legacy-plan-remove');
        requireJourney((await readDrawer(renderer)).bar.note==='你改了 2 处','legacy-plan-unsaved-edits');
        at('plan-edit-discard');
        await pointerClick(renderer,waitFor,'#task-drawer [data-task-drawer-control="discard-edits"]','legacy-plan-discard');
        requireJourney((await readBaseline(renderer)).planEnvelope.digest===current.planEnvelope.digest,'legacy-plan-discard-unwritten');
        at('j14-plan-edit-keyboard');
        await renderer.evaluate(`document.querySelector('#task-drawer [data-task-drawer-control="revise"]').focus()`); await pressEnter(renderer);
        await waitFor(renderer, `document.activeElement?.dataset.taskPlanEdit==='remove' && document.activeElement.closest('[data-task-plan-item]')?.dataset.taskPlanItem==='assurance-sampling' && document.activeElement.matches(':focus-visible')`,'legacy-plan-keyboard-focused');
        await pressEnter(renderer);
        await waitFor(renderer, `document.activeElement?.dataset.taskPlanEdit==='restore' && document.activeElement.closest('[data-task-plan-item]')?.dataset.taskPlanItem==='assurance-sampling' && document.activeElement.matches(':focus-visible')`,'legacy-plan-keyboard-restored-focus');
        await pressTab(renderer);
        await waitFor(renderer, `document.activeElement?.dataset.taskPlanEdit==='budget' && document.activeElement.matches(':focus-visible')`,'legacy-plan-keyboard-budget');
        await pressTab(renderer);
        await waitFor(renderer, `document.activeElement?.dataset.taskPlanEdit==='remove' && document.activeElement.closest('[data-task-plan-item]')?.dataset.taskPlanItem==='safe-retry' && document.activeElement.matches(':focus-visible')`,'legacy-plan-keyboard-retry');
        await pressEnter(renderer);
        await waitFor(renderer, `document.activeElement?.dataset.taskPlanEdit==='restore' && document.activeElement.closest('[data-task-plan-item]')?.dataset.taskPlanItem==='safe-retry' && document.querySelector('#task-drawer .task-bar-note')?.textContent==='你改了 2 处'`,'legacy-plan-keyboard-edited');
        at('plan-edit-update');
        await pointerClick(renderer,waitFor,'#task-drawer [data-task-drawer-control="update-plan"]','legacy-plan-save');
        await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanVersion===${JSON.stringify(String(current.planVersion.ordinal+1))}`,'legacy-plan-saved');
        const saved=await readBaseline(renderer);
        requireJourney(saved.planVersion.edits.removedSteps.includes('assurance-sampling') && saved.planVersion.edits.disallowedAdaptations.includes('safe-retry') && saved.authorization===null && saved.run===null,'legacy-plan-first-authority-unchanged');
        // Restore the same two options before the other viewport repeats this retained workflow.
        for(const item of ['assurance-sampling','safe-retry'])await pointerClick(renderer,waitFor,`#task-drawer [data-task-plan-item="${item}"] [data-task-plan-edit="restore"]`,'legacy-plan-restore');
        await pointerClick(renderer,waitFor,'#task-drawer [data-task-drawer-control="update-plan"]','legacy-plan-save-restored');
        await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanVersion===${JSON.stringify(String(saved.planVersion.ordinal+1))}`,'legacy-plan-restored');
      }
    } finally {await renderer.send('Emulation.clearDeviceMetricsOverride');}
    // The prepared task is deliberately left unstarted: unlike an ordinary launch, this legacy product path still has one.

    // ---- 审阅 (Issue #417, plan slice S69; editor-surfaces §4; V2-UX-REV-001 to REV-013, MARK-010) ----
    at('review-relaunch');
    await closeOwnedBrowser();
    cancellation.throwIfRequested();
    modelAdapterIdentity = REVIEW_FIXTURE_IDENTITY;
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'review-ready');
    // #1374: use the real persisted mode switch so this configuration regression exercises the ordinary UI branch.
    await sidebarNavigate(renderer, SIDEBAR.settings, 'review-memory-ordinary-mode-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'review-memory-ordinary-mode-settings-ready');
    await click(renderer, '帮助', 'review-memory-ordinary-mode-help');
    await waitFor(renderer, `document.querySelector('.help-developer-mode input')?.checked===true && document.querySelector('.help-developer-mode input')?.disabled===false`, 'review-memory-ordinary-mode-toggle-ready');
    await assertRenderer(renderer, `(() => { const toggle=document.querySelector('.help-developer-mode input'); if(!(toggle instanceof HTMLInputElement)||toggle.disabled)return false; toggle.click(); return true; })()`, 'review-memory-ordinary-mode-toggle');
    await waitFor(renderer, `document.documentElement.dataset.technicalLayerVisible==='false' && localStorage.getItem('ai7.technicalLayerVisible')==='false'`, 'review-memory-ordinary-mode');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'review-memory-ordinary-mode-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'review-memory-ordinary-mode-library-ready');
    await assertRenderer(renderer, `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(imported.bookId)}]'); if(!(button instanceof HTMLButtonElement))return false; button.click(); return true; })()`, 'review-open-book');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(imported.bookId)}]')`, 'review-open-book-manuscript');

    at('review-destination');
    await openReviewDestination(renderer, 'review-destination');
    // C1: no coverage, records or bare controls before the first review.
    await assertRenderer(renderer, `(() => { const card=document.querySelector('.review-workspace-card'); return card?.dataset.reviewState==='empty' && card.classList.contains('surface-empty') && card.querySelector('h2')?.textContent==='审阅' && card.querySelector('.state-term')?.textContent==='尚未审阅' && card.querySelector('.lede')?.textContent==='按类别审读稿件，发现会同步到原文。' && card.querySelector('[data-review-action="new-review"]') && !card.querySelector('table, select, .review-coverage, .review-runs-section, [data-list-position]'); })()`, 'review-empty-card');

    // #1370: exercise the actual review navigation in ordinary mode. The deterministic review route
    // needs no provider search, but selecting a search category still offers its configuration entry.
    await assertRenderer(renderer, `document.documentElement.dataset.technicalLayerVisible==='false' && localStorage.getItem('ai7.technicalLayerVisible')==='false'`, 'review-search-ordinary-mode');
    await openReviewDestination(renderer, 'review-search-ordinary-review');
    await reviewAction(renderer, '[data-review-action="new-review"]', 'review-search-new');
    await waitFor(renderer, `document.querySelector('dialog.review-sheet')?.open===true`, 'review-search-sheet');
    // #1371: the ordinary configuration entry and selected-set identity remain visible under CI's provider-free policy.
    // The real v34 Main-channel freeze for all three official routes is covered by search-backend-freeze service composition.
    requireJourney(await renderer.evaluate(`window.ai7.getModelServiceSettings().then(settings => settings.launchPolicy.activePolicySetVersion==='no-policy-lock' && settings.launchPolicy.providerProcessing.version==='v1')`), 'review-search-selected-set');
    await assertRenderer(renderer, `document.documentElement.dataset.technicalLayerVisible==='false' && document.querySelector('input[name="review-category"][value="factual-review"]')?.disabled===false`, 'review-search-ordinary-category-available');

    await pointerClick(renderer, waitFor, 'input[name="review-category"][value="factual-review"]', 'review-search-category');
    await waitFor(renderer, `document.querySelector('input[name="review-category"][value="factual-review"]')?.checked===true && document.querySelector('[data-review-action="open-search-settings"]')?.hidden===false`, 'review-search-category-selected');
    await reviewAction(renderer, '[data-review-action="open-search-settings"]', 'review-search-settings-action');
    await waitFor(renderer, `(() => { const heading=document.querySelector('[data-screen="model-service"] [data-search-backends="true"] h3'); if(!(heading instanceof HTMLElement))return false; const box=heading.getBoundingClientRect(); return document.activeElement===heading && box.top>=0 && box.bottom<=innerHeight && document.querySelector('[data-model-service-proxy]') && document.documentElement.dataset.technicalLayerVisible==='false'; })()`, 'review-search-settings-focused-visible');
    await openReviewDestination(renderer, 'review-search-return');

    at('review-sheet');
    await reviewAction(renderer, '[data-review-action="new-review"]', 'review-new');
    await waitFor(renderer, `document.querySelector('dialog.review-sheet')?.open===true`, 'review-sheet-open');
    await assertRenderer(renderer, `(() => { const sheet=document.querySelector('[data-sheet].review-sheet'); return sheet.open && !sheet.matches(':modal') && sheet.getAttribute('aria-modal')==='false' && sheet.querySelector('.sheet-bar') && sheet.querySelector('.sheet-body') && sheet.querySelector('.sheet-foot') && !document.querySelector('.review-filters select'); })()`, 'review-shared-nonmodal-sheet');
    // The model list gains 按章通读 (#1884). 本地文字检查 remains a separate, reversible switch.
    const modelReviewIds = [
      'typos-and-usage', 'style-and-format', 'plot-consistency', 'factual-review', 'academic-integrity',
      'publication-risk', 'literary-expression', 'series-consistency', 'cross-deliverable-consistency', 'read-through',
    ];
    await assertRenderer(renderer, `(() => {
      const row = document.querySelector('dialog.review-sheet fieldset.review-category-options [data-review-category-option="read-through"]');
      const box = row?.querySelector('input[type="checkbox"][name="review-category"][value="read-through"]');
      return row?.querySelector('.review-category-name')?.textContent === '按章通读' &&
        box?.disabled === false && !box.checked && !box.dataset.unavailableReason;
    })()`, 'review-sheet-read-through');
    // In ordinary mode the consequences are what it reads, sends and costs. 不会做 belongs to the technical layer.
    await assertRenderer(renderer, `(() => {
      const sheet = document.querySelector('dialog.review-sheet');
      const boxes = Array.from(sheet.querySelectorAll('input[name="review-category"]'));
      const models = Array.from(sheet.querySelectorAll('fieldset.review-category-options input[name="review-category"]'));
      const expected = ${JSON.stringify(modelReviewIds)};
      const local = boxes.find(box => box.value === 'local-text-check');
      const disabled = boxes.filter(box => box.disabled);
      const scopes = Array.from(sheet.querySelectorAll('input[name="review-scope"]'));
      const start = sheet.querySelector('[data-review-action="start"]');
      return boxes.length === expected.length + 1 && models.length === expected.length &&
        models.every((box, index) => box.value === expected[index] && box.closest('[data-review-category-option]')?.dataset.reviewCategoryOption === box.value) &&
        boxes.filter(box => box.checked).map(box => box.value).join(',') === 'typos-and-usage' &&
        local && !local.checked && !local.disabled && local.getAttribute('role') === 'switch' &&
        local.closest('fieldset.review-category-options') === null && sheet.querySelector('.sheet-body input, .sheet-body select, .sheet-body button') === local &&
        JSON.stringify(disabled.map(box => box.value).sort()) === JSON.stringify(['cross-deliverable-consistency', 'series-consistency']) &&
        disabled.every(box => {
          const reason = box.closest('[data-review-category-option]').querySelector('.review-category-reason');
          return reason?.hidden === false && reason.textContent.trim().length > 0 && box.dataset.unavailableReason?.trim().length > 0;
        }) &&
        scopes.length === 4 && scopes.find(scope => scope.value === 'whole')?.checked === true &&
        sheet.querySelector('[data-review-action="quick-start"]') === null &&
        JSON.stringify(Array.from(sheet.querySelectorAll('dl.review-consequences dt'), dt => dt.textContent)) === '["会读取","会发送","费用"]' &&
        sheet.querySelector('[data-consequence="not-do"]') === null && sheet.querySelector('[data-consequence="cost"]')?.textContent.match(/约 [0-9]+ 次模型调用/u) &&
        start instanceof HTMLButtonElement && start.textContent === '开始审阅' && sheet.querySelector('.task-launch-estimate > summary')?.textContent === '先看计划' &&
        sheet.querySelector('.task-launch-estimate [data-review-action="prepare"]')?.textContent === '更新计划';
    })()`, 'review-sheet-contract');
    at('review-sheet-form');
    // 0.7.4 (I-2): 本地文字检查 is a switch above the categories, the model categories take one line each, and 核查力度 sits under
    // 事实核查. Everything below is measured at the window's own size (no emulation), once the sheet has stopped loading.
    await waitFor(renderer, `(() => { const sheet=document.querySelector('dialog.review-sheet'); return sheet?.open===true && sheet.querySelector('.review-preparation-progress')?.hidden===true && sheet.querySelector('[data-review-action="start"]')?.disabled===false; })()`, 'review-form-settled');
    // Issue #1772 (K3): the review sheet's 选项 says the same of this Book: no Skill enabled, none named, nothing added to the start.
    await waitFor(renderer, `(() => { const field=document.querySelector('dialog.review-sheet [data-task-skills]'); return field?.dataset.taskSkills==='none' && !field.querySelector('[data-task-skill], [data-task-skills-preview]') && field.textContent.includes('这本书还没有启用的技能') && document.querySelectorAll('dialog.review-sheet .review-skill-plan p').length===0; })()`, 'review-form-no-skills-said');
    const formGeometry = await renderer.evaluate(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve((${reviewFormGeometry.toString()})()))))`);
    process.stderr.write(`REVIEW_FORM_GEOMETRY/${JSON.stringify(formGeometry)}\n`);
    requireJourney(formGeometry.scrollTop === 0 && formGeometry.rows === modelReviewIds.length && formGeometry.oneLine && formGeometry.switchIn && formGeometry.factualIn && formGeometry.startIn, 'review-form-geometry', formGeometry);
    // At the larger window the whole of 审阅范围's first choice is on screen with the body unscrolled; the smaller one scrolls for it.
    requireJourney(formGeometry.width < 1100 || formGeometry.wholeIn, 'review-form-whole-in-body', formGeometry);
    const SWITCH = 'dialog.review-sheet input[name="review-category"][value="local-text-check"]';
    const FACTUAL = 'dialog.review-sheet input[name="review-category"][value="factual-review"]';
    const LEVEL_TRIGGER = 'dialog.review-sheet select[data-review-field="evidenceAssuranceLevel"] + .ui-select-trigger';
    const formRows = (hidden) => `(() => {
      const rows = Array.from(document.querySelectorAll('dialog.review-sheet [data-review-category-option]'));
      const expected = ${JSON.stringify(modelReviewIds)};
      return rows.length === expected.length && rows.every((row, index) =>
        row.dataset.reviewCategoryOption === expected[index] && (row.getClientRects().length === 0) === ${hidden});
    })()`;
    await pressReviewControl(renderer, waitFor, SWITCH, 'review-form-switch-on', '.sheet-body', { reachable: 'review-form-switch-reachable' });
    await waitFor(renderer, `(() => { const sheet=document.querySelector('dialog.review-sheet'); const line=sheet.querySelector('.review-local-only-line'); const box=sheet.querySelector('input[name="review-category"][value="local-text-check"]'); return box.checked && line.getClientRects().length>0 && line.textContent==='本次只做本地文字检查；关闭后恢复已选的审阅类别。' && ${formRows(true)} && Array.from(sheet.querySelectorAll('[data-review-category-option] input')).every((input)=>input.disabled && !input.checked) && sheet.querySelector('[data-local-check-options]')?.hidden===false; })()`, 'review-form-switch-on-state');
    await pressReviewControl(renderer, waitFor, SWITCH, 'review-form-switch-off', '.sheet-body', { reachable: 'review-form-switch-off-reachable' });
    await waitFor(renderer, `(() => { const sheet=document.querySelector('dialog.review-sheet'); const checked=Array.from(sheet.querySelectorAll('[data-review-category-option] input:checked'), (input)=>input.value).join(','); return !sheet.querySelector('input[name="review-category"][value="local-text-check"]').checked && sheet.querySelector('.review-local-only-line').getClientRects().length===0 && ${formRows(false)} && checked==='typos-and-usage' && sheet.querySelector('[data-local-check-options]')?.hidden===true; })()`, 'review-form-switch-off-state');
    await pressReviewControl(renderer, waitFor, FACTUAL, 'review-form-factual-tick', '.sheet-body', { reachable: 'review-form-factual-reachable' });
    await waitFor(renderer, `(() => { const sheet=document.querySelector('dialog.review-sheet'); const row=sheet.querySelector('[data-review-category-option="factual-review"]'); const level=sheet.querySelector('.review-evidence-assurance'); if(!row||!level||level.hidden||level.getClientRects().length===0)return false; const a=row.getBoundingClientRect(), b=level.getBoundingClientRect(), after=row.nextElementSibling===level && level.nextElementSibling?.getBoundingClientRect().top>=b.bottom-0.5; return after && b.top>=a.bottom-0.5 && b.left>a.left+8 && level.querySelector('select[data-review-field="evidenceAssuranceLevel"]')?.value==='standard'; })()`, 'review-form-level-under-factual');
    // The level is chosen on the control the select is enhanced into, with the keys of a list: Down to 严格核查, Up to 标准核查 and to 快速整理.
    // The form is left at 快速整理 for the 取消 check below.
    for (const [key, code, value] of [['ArrowDown', 40, 'strict'], ['ArrowUp', 38, 'standard'], ['ArrowUp', 38, 'quick']]) {
      await pressReviewControl(renderer, waitFor, LEVEL_TRIGGER, `review-form-level-open-${value}`, '.sheet-body', { wheel: true, reachable: `review-form-level-reachable-${value}` });
      await pressKey(renderer, key, code);
      await pressKey(renderer, 'Enter', 13);
      await waitFor(renderer, `document.querySelector('dialog.review-sheet select[data-review-field="evidenceAssuranceLevel"]')?.value===${JSON.stringify(value)} && document.activeElement?.matches('.ui-select-trigger') && !!document.querySelector('.review-evidence-assurance .field-note')?.textContent`, `review-form-level-${value}`);
    }
    await pressReviewControl(renderer, waitFor, FACTUAL, 'review-form-factual-untick', '.sheet-body', { reachable: 'review-form-factual-untick-reachable' });
    await waitFor(renderer, `(() => { const level=document.querySelector('dialog.review-sheet .review-evidence-assurance'); return level?.hidden===true && level.getClientRects().length===0; })()`, 'review-form-level-hidden-without-factual');

    await assertRenderer(renderer, `(() => { const sheet=document.querySelector('dialog.review-sheet'); const before=sheet.querySelector('[data-consequence="cost"]').textContent; sheet.querySelector('input[value="style-and-format"]').click(); const after=sheet.querySelector('[data-consequence="cost"]').textContent; sheet.querySelector('input[value="style-and-format"]').click(); return before!==after && sheet.querySelector('.sheet-foot .review-sheet-procedure') && !sheet.querySelector('.review-materials') && !sheet.querySelector('.similar-materials') && [...sheet.querySelectorAll('.review-category-basis')].every(node=>!/第\s*[0-9]+\s*版|\bv[0-9]+|version/iu.test(node.textContent)); })()`, 'review-reactive-consequences');
    await assertRenderer(renderer, `(() => { const sheet=document.querySelector('dialog.review-sheet'); const box=(id)=>sheet.querySelector('input[name="review-category"][value="'+id+'"]'); box('style-and-format').click(); const before=sheet.querySelector('[data-consequence="cost"]').textContent; const scope=(kind)=>sheet.querySelector('input[name="review-scope"][value="'+kind+'"]').click(); scope('changed'); if(!box('style-and-format').disabled||box('style-and-format').checked||sheet.querySelector('[data-consequence="cost"]').textContent===before)return false; scope('whole'); if(!box('typos-and-usage').checked||!box('style-and-format').checked)return false; box('local-text-check').click(); if(!box('style-and-format').disabled||box('style-and-format').checked)return false; box('local-text-check').click(); const kept=box('typos-and-usage').checked&&box('style-and-format').checked; box('style-and-format').click(); return kept; })()`, 'review-category-selection-round-trip');
    await assertRenderer(renderer, `(() => { const sheet=document.querySelector('dialog.review-sheet'); const page=document.querySelector('#screen'); const scroll=document.querySelector('.content') ?? page; const before=scroll?.scrollTop; if(scroll)scroll.scrollTop=scroll.scrollHeight; const scrollable=!scroll || scroll.scrollHeight<=scroll.clientHeight || scroll.scrollTop!==before || before>0; sheet.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return !sheet.open && scrollable && !page?.inert; })()`, 'review-sheet-escape-and-page');
    // 取消 keeps no level: the form was left at 快速整理, and nothing was started or planned with 事实核查 (Issue #1679).
    requireJourney(await renderer.evaluate(`window.ai7.getPreferences().then((preferences)=>preferences.values['review.evidenceAssuranceLevel']==='standard')`), 'review-form-level-not-kept-on-cancel');
    await sidebarNavigate(renderer, SIDEBAR.settings, 'review-memory-development-restored-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'review-memory-development-restored-settings-ready');
    await click(renderer, '帮助', 'review-memory-development-restored-help');
    await waitFor(renderer, `document.querySelector('.help-developer-mode input')?.checked===false && document.querySelector('.help-developer-mode input')?.disabled===false`, 'review-memory-development-restored-toggle-ready');
    await assertRenderer(renderer, `(() => { const toggle=document.querySelector('.help-developer-mode input'); if(!(toggle instanceof HTMLInputElement)||toggle.disabled)return false; toggle.click(); return true; })()`, 'review-memory-development-restored-toggle');
    await waitFor(renderer, `document.documentElement.dataset.technicalLayerVisible==='true' && localStorage.getItem('ai7.technicalLayerVisible')==='true'`, 'review-memory-development-restored');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'review-memory-development-restored-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'review-memory-development-restored-library-ready');
    await assertRenderer(renderer, `(() => { document.querySelector('button[data-book-id=${JSON.stringify(imported.bookId)}]').click(); return true; })()`, 'review-memory-book-reopen');
    await waitFor(renderer, `document.querySelector('.editor-shell')`, 'review-memory-book-ready');
    await openReviewDestination(renderer, 'review-memory-return');
    await reviewAction(renderer, '[data-review-action="new-review"]', 'review-sheet-reopen');
    await waitFor(renderer, `document.querySelector('dialog.review-sheet')?.open===true`, 'review-sheet-reopened');

    at('review-prepare');
    // F-05 part 2a (Issue #1109 revisions 6-7): a real governed house rule for this category exists before the review, made through
    // the public governance action. Fixture requests keep the development-ci v1 policy, which admits no preference excerpt, so the
    // Run must pin none and disclose none; only the local ask is exercised, at 经常.
    await renderer.evaluate(`window.ai7.recordLearningSupervision({operation:'create',targets:[],scope:{kind:'house'},categoryId:'typos-and-usage',text:'统一编辑用语，保留有意的节奏。',effect:'guide'}).then(() => true)`);
    const governedPreference = await renderer.evaluate(`window.ai7.inspectHouseReviewPreference()`);
    requireJourney(governedPreference?.current?.lines?.some((line) => line.categoryId === 'typos-and-usage' && line.bookId === null && line.text === '统一编辑用语，保留有意的节奏。') === true,
      'review-governed-preference-exists', governedPreference?.current?.lines);
    await renderer.evaluate(`window.ai7.savePreference({key:'learning.askFrequency',value:'often'})`);
    await assertRenderer(renderer, `(() => { const sheet=document.querySelector('dialog.review-sheet'); for (const id of ['typos-and-usage','style-and-format','plot-consistency']) { const box=sheet.querySelector('input[name="review-category"][value="'+id+'"]'); if(!(box instanceof HTMLInputElement)||box.disabled)return false; if(!box.checked)box.click(); } const whole=sheet.querySelector('input[name="review-scope"][value="whole"]'); if(!(whole instanceof HTMLInputElement)||whole.disabled)return false; whole.click(); const prepare=sheet.querySelector('[data-review-action="prepare"]'); if(!(prepare instanceof HTMLButtonElement)||prepare.disabled)return false; prepare.click(); return true; })()`, 'review-prepare-start');
    at('review-bar-ready');
    // The former prepared-plan bar cannot occur on a sheet start: its estimate is read-only and Start is the launch.
    requireJourney(await renderer.evaluate(`window.ai7.inspectReviewWorkspace().then(page=>page.run===null)`), 'review-estimate-no-prepared-record');
    await assertRenderer(renderer, `document.querySelector('dialog.review-sheet [data-review-action="start"]')?.disabled===false && /^预计.+；(?:用时暂无可靠估计|按最近同类任务，.+)。$/u.test(document.querySelector('dialog.review-sheet .review-consequences [data-consequence="cost"]')?.textContent ?? '') && !document.querySelector('#task-drawer [data-task-drawer-control="start"]')`, 'review-one-step-ready');
    at('review-offline-bar');
    await writeFile(connectivityPath, 'offline');
    await closeOwnedBrowser(); await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'review-offline-restart');
    await renderer.evaluate(`document.querySelector('button[data-book-id="${imported.bookId}"]').click()`);
    await waitFor(renderer, `document.querySelector('.editor-shell')`, 'review-offline-book');
    await openReviewDestination(renderer, 'review-offline-destination');
    await reviewAction(renderer, '[data-review-action="new-review"]', 'review-offline-sheet');
    await waitFor(renderer, `document.querySelector('dialog.review-sheet')?.open===true`, 'review-offline-sheet-open');
    await assertRenderer(renderer, `(() => {const sheet=document.querySelector('dialog.review-sheet');for(const box of sheet.querySelectorAll('input[name="review-category"]'))if(box.checked!==['typos-and-usage','style-and-format','plot-consistency'].includes(box.value)&&!box.disabled)box.click();sheet.querySelector('input[name="review-scope"][value="whole"]').click();return sheet.querySelector('[data-review-action="start"]').textContent==='联网后开始任务';})()`, 'review-offline-offers-queue');
    at('review-start-when-online');
    await launchReviewFromSheet(renderer, waitFor);
    const preparedReview = (await renderer.evaluate(`window.ai7.inspectReviewWorkspace()`))?.run;
    requireJourney(UUID_PATTERN.test(preparedReview?.reviewRunId ?? '') && preparedReview.categories.length === 3 && preparedReview.state==='waiting' && preparedReview.authorization!==null, 'review-launched-waiting-run');
    const waitingReviewDrawer = await drawerShowing(renderer, preparedReview.reviewRunId, 'waiting', 'review-waiting-drawer');
    requireJourney(waitingReviewDrawer?.bar?.status==='等待网络' && barActions(waitingReviewDrawer)==='cancel-wait:取消任务:enabled|run-link:查看审阅:enabled', 'review-waiting-cancellable', waitingReviewDrawer?.bar);
    const waitingReview = await renderer.evaluate(`window.ai7.inspectReviewWorkspace()`);
    requireJourney(waitingReview.run?.reviewRunId===preparedReview.reviewRunId && waitingReview.run.canContinue===false &&
      waitingReview.run.categories.every(category=>category.state==='waiting') && waitingReview.newReview.available===false,
      'review-waiting-no-new-or-continue');
    await assertRenderer(renderer, `!document.querySelector('[data-review-action="continue"]') && document.querySelector('[data-review-action="new-review"]')?.disabled===true`, 'review-waiting-actions');
    const waitingAttention = await renderer.evaluate(`window.ai7.inspectGlobalAttention()`);
    const waitingItem = waitingAttention.groups.flatMap(group=>group.items).find(item=>item.itemId===`review:${preparedReview.reviewRunId}`);
    requireJourney(waitingItem?.group==='active' && waitingItem.state==='analysis-waiting-network' && waitingItem.nextStep==='view-review', 'review-waiting-attention', waitingItem);
    at('review-online-dispatch');
    // #1510: exercise the focused hosted completion path on the background guest too.
    await renderer.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await assertRenderer(renderer, `document.hasFocus() && localStorage.getItem('ai7.task-overview.auto-result')!=='off'`, 'review-completion-focused-preference-on');
    await renderer.evaluate(`(() => {const probe=window.__j04ReviewCompletion={noticed:false,opened:false};const record=()=>{if(document.querySelector('.task-result-window[data-task-result-kind="review"]'))probe.opened=true;const toast=document.querySelector('[data-toast]');if(toast?.dataset.tone==='review-completed'&&!probe.noticed){const drawer=document.querySelector('#task-drawer');probe.context={drawerView:drawer?.dataset.taskDrawerView,drawerRef:drawer?.dataset.taskPlanRef,workspaceRun:document.querySelector('.review-run')?.dataset.reviewRunId};probe.noticed=true;}};probe.observer=new MutationObserver(record);probe.observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['data-tone','data-task-result-kind']});record();})()`);
    await writeFile(connectivityPath, 'online');
    at('review-authorize');
    // The sheet launched the Run directly; each category starts from its frozen plan at its driver turn.
    await waitFor(renderer, `document.querySelector('.review-workspace-card')?.dataset.reviewState==='settled'`, 'review-settled', 180_000);
    const reviewed = await renderer.evaluate(`window.ai7.inspectReviewWorkspace()`);
    const reviewedCategories = reviewed?.run?.categories ?? [];
    // Each category settled on its own; a quotation that could not be anchored stays out of the marks, and
    // every other finding of a model-read category became a mark on the manuscript (V2-UX-REV-008, MARK-010).
    requireJourney(reviewed?.run?.state === 'settled' &&
      reviewedCategories.map((category) => `${category.categoryId}:${category.state}`).join('|') === 'typos-and-usage:settled|style-and-format:settled|plot-consistency:settled' &&
      reviewedCategories[0].findingsCount > 0 && reviewedCategories[0].excludedCount === 0 && reviewedCategories[1].findingsCount > 0 && reviewedCategories[1].excludedCount === 0 &&
      reviewed.run.findings.filter((finding) => finding.categoryId !== 'plot-consistency').every((finding) => finding.markId !== null && finding.status === 'pending') &&
      reviewed.run.findings.filter((finding) => finding.categoryId === 'typos-and-usage').every((finding) => finding.output === 'change-suggestion' && finding.replacement !== null || finding.output === 'annotation' && finding.replacement === null),
    'review-run-settled', { state: reviewed?.run?.state, categories: reviewedCategories.map((category) => [category.categoryId, category.state, category.findingsCount, category.excludedCount]) });
    // The retry keeps the unmatched sibling as paragraph context and the valid
    // suggestion in the same unit. The model's invented words are never a quote.
    const contextOnly = sampleFinding(reviewed.run.findings, 'typos-and-usage', 1, 'context');
    const typosFinding = sampleFinding(reviewed.run.findings, 'typos-and-usage', 10, 'verbatim');
    requireJourney(reviewed.run.excluded.length === 0 && contextOnly && !JSON.stringify(reviewed.run.findings).includes('合成的无效发现') &&
      applicableTypo(typosFinding) && typosFinding.blockPosition <= SAMPLE1_UNIT_RANGES[0][1],
    'review-v2-rejected-sibling');
    await assertRenderer(renderer, `document.querySelector('details.review-excluded')===null && document.querySelectorAll('article.review-finding').length>0`, 'review-v2-visible-excluded');
    await assertRenderer(renderer, annotationCard(contextOnly), 'review-v2-context-only');
    await assertRenderer(renderer, `document.querySelectorAll('ol.review-progress > li[data-category-state="settled"]').length===3 && Array.from(document.querySelectorAll('section.review-group[data-review-category]')).filter(group=>group.querySelector('article.review-finding')).length>=2`, 'review-groups');
    // The drawer beside ②B read the plan again as the Run moved; it now states the Run's end.
    const settledReviewDrawer = await drawerShowing(renderer, preparedReview.reviewRunId, 'settled', 'review-drawer-settled');
    requireJourney(settledReviewDrawer?.pill === '已完成' && settledReviewDrawer.drift === null && typeof settledReviewDrawer.technical.authorization === 'string' &&
      settledReviewDrawer.bar?.state === 'started' && settledReviewDrawer.bar.status === '已完成' && barActions(settledReviewDrawer) === 'redo:重新开始…:enabled|run-link:查看审阅:enabled',
      'review-drawer-settled-plan', settledReviewDrawer);

    // Completion is a quiet 查看 notice while the editor is working in 审阅, even with the preference on.
    await renderer.evaluate(`window.dispatchEvent(new Event('focus'))`);
    await waitFor(renderer, `window.__j04ReviewCompletion?.noticed===true`, 'review-completion-quiet-notice');
    const completionContext = await renderer.evaluate(`window.__j04ReviewCompletion.context`);
    requireJourney(completionContext.drawerView==='plan' && completionContext.drawerRef===preparedReview.reviewRunId && completionContext.workspaceRun===preparedReview.reviewRunId, 'review-completion-own-result-context', completionContext);
    await assertRenderer(renderer, `window.__j04ReviewCompletion.opened===false && !document.querySelector('.task-result-window')`, 'review-completion-no-popup');
    await renderer.evaluate(`window.__j04ReviewCompletion.observer.disconnect();delete window.__j04ReviewCompletion`);
    await renderer.send('Emulation.setFocusEmulationEnabled', { enabled: false });

    // #1433: the compact book summary leaves the first actionable finding visible and its evidence opens the passage.
    const synthesisDatabase = new DatabaseSync(resolve(dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
    let synthesisDiagnostics;
    try { synthesisDiagnostics = {
      events: synthesisDatabase.prepare("SELECT canonical_json FROM review_run_category_events WHERE review_run_id=? AND category_id='run-synthesis' ORDER BY sequence").all(reviewed.run.reviewRunId),
      input: synthesisDatabase.prepare('SELECT input_json FROM review_run_synthesis WHERE review_run_id=?').get(reviewed.run.reviewRunId),
    }; } finally { synthesisDatabase.close(); }
    requireJourney(reviewed.run.synthesis?.state === 'completed' && reviewed.run.synthesis.summary.recurringProblems.length > 0,
      'review-synthesis-produced', synthesisDiagnostics);
    if (await renderer.evaluate(`document.querySelector('#task-drawer')?.dataset.taskDrawer==='open'`))
      await pointerClick(renderer, waitFor, '[data-task-drawer-control="close"]', 'review-synthesis-close-drawer');
    await pointerClick(renderer, waitFor, SIDEBAR.settings, 'review-synthesis-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'review-synthesis-settings-ready');
    await pointerClick(renderer, waitFor, '.settings-navigation [data-settings-nav="help"]', 'review-synthesis-help');
    await waitFor(renderer, `document.querySelector('.help-developer-mode input')?.checked===true && !document.querySelector('.help-developer-mode input').disabled`, 'review-synthesis-mode-ready');
    await pointerClick(renderer, waitFor, '.help-developer-mode input', 'review-synthesis-ordinary');
    await waitFor(renderer, `document.documentElement.dataset.technicalLayerVisible==='false'`, 'review-synthesis-ordinary-ready');
    await sidebarNavigate(renderer, SIDEBAR.section('review'), 'review-synthesis-return');
    const synthesisEvidence = reviewed.run.synthesis.evidence.find(evidence => evidence.blockId !== null &&
      reviewed.run.synthesis.summary.recurringProblems.some(problem => problem.evidenceRefs.includes(evidence.ref)));
    requireJourney(synthesisEvidence !== undefined, 'review-synthesis-linked-evidence');
    const synthesisLayouts = [];
    const synthesisNativeViewport = await renderer.evaluate(`({width: innerWidth, height: innerHeight})`);
    try {
      for (const [width, height, viewport] of [[1280, 800, 'wide'], [1008, 681, 'gate']]) {
        at(`review-synthesis-${viewport}`);
        await renderer.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await waitFor(renderer, `innerWidth===${width} && innerHeight===${height}`, `review-synthesis-${viewport}-viewport`);
        await waitFor(renderer, `document.querySelector('details.review-synthesis')?.dataset.synthesisState==='completed'`, `review-synthesis-${viewport}-ready`);
        if (await renderer.evaluate(`document.querySelector('details.review-synthesis')?.open===true`)) {
          await pointerClick(renderer, waitFor, 'details.review-synthesis > summary', `review-synthesis-${viewport}-collapse`);
          await waitFor(renderer, `document.querySelector('details.review-synthesis').open===false`, `review-synthesis-${viewport}-collapsed`);
        }
        await renderer.evaluate(`scrollTo(0, 0)`);
        await assertRenderer(renderer, `scrollY === 0`, `review-first-card-${viewport}-unscrolled`);
        const synthesisLayout = await renderer.evaluate(`(() => {const root=document.querySelector('details.review-synthesis'),card=document.querySelector('article.review-finding'),r=card?.getBoundingClientRect(),box=root?.getBoundingClientRect(),header=root?.querySelector('summary'),line=header?parseFloat(getComputedStyle(header).lineHeight):0,previous=root?.previousElementSibling,next=root?.nextElementSibling,baselineGap=previous&&next?Math.max(parseFloat(getComputedStyle(previous).marginBottom)||0,parseFloat(getComputedStyle(next).marginTop)||0):0,cost=previous&&next?next.getBoundingClientRect().top-previous.getBoundingClientRect().bottom-baselineGap:null;return {top:r?.top,bottom:r?.bottom,cardWidth:r?.width,scrollY,height:innerHeight,width:innerWidth,headerHeight:box?.height,headerCost:cost,withoutSummaryBottom:r&&cost!==null?r.bottom-cost:null,oneLine:!!header&&header.getBoundingClientRect().height<=line,ok:!!(root&&!root.open&&header.textContent.includes('组共性问题')&&!/rvf_|blk_|[0-9a-f]{8}-[0-9a-f]{4}-/u.test(root.textContent))};})()`);
        synthesisLayouts.push(synthesisLayout);
        requireJourney(synthesisLayout.top <= synthesisLayout.height * .45 && synthesisLayout.bottom <= synthesisLayout.height,
          `review-first-card-${viewport}-geometry-${[synthesisLayout.top,synthesisLayout.bottom,synthesisLayout.cardWidth].map(n=>Math.round(n)).join('-')}`, synthesisLayout);
        // 查看计划 is in the Run's header, above the findings (#1706): on the header's one row — level with 导出 at its end — and
        // inside the window with the page unscrolled, then pressed.
        requireJourney(await renderer.evaluate(`(() => {const centre=(node)=>{const box=node.getBoundingClientRect();return box.top+box.height/2;},plan=document.querySelector('.review-run-heading > [data-review-action="view-plan"]'),last=document.querySelector('.review-run-heading > .review-header-export > summary');
          return !!plan&&!!last&&Math.abs(centre(plan)-centre(last))<plan.getBoundingClientRect().height/2;})()`) === true, `review-first-card-${viewport}-header-one-row`);
        await pressReviewControl(renderer, waitFor, '.review-run-heading > [data-review-action="view-plan"]', `review-first-card-${viewport}-open-drawer`, null);
        await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskDrawer==='open'`, `review-first-card-${viewport}-drawer`);
        await renderer.evaluate(`scrollTo(0, 0)`);
        await waitFor(renderer, `(async () => {const card=document.querySelector('article.review-finding'),width=card.getBoundingClientRect().width;await new Promise(requestAnimationFrame);const next=card.getBoundingClientRect().width;await new Promise(requestAnimationFrame);const padding=parseFloat(getComputedStyle(document.body).paddingRight),target=innerWidth>=1120?document.querySelector('#task-drawer').getBoundingClientRect().width:0;return scrollY===0&&Math.abs(width-next)<.1&&Math.abs(next-card.getBoundingClientRect().width)<.1&&Math.abs(padding-target)<1;})()`, `review-first-card-${viewport}-drawer-stable`);
        const dockedLayout = await renderer.evaluate(`(() => {const card=document.querySelector('article.review-finding'),r=card.getBoundingClientRect(),main=card.querySelector('.review-finding-main').getBoundingClientRect(),actions=card.querySelector('.review-finding-actions').getBoundingClientRect();return {width:innerWidth,height:innerHeight,scrollY,docked:innerWidth>=1120,top:r.top,bottom:r.bottom,cardWidth:r.width,textWidth:main.width,actionsBelow:actions.top>=main.bottom};})()`);
        requireJourney(dockedLayout.top <= dockedLayout.height * .45 && dockedLayout.bottom <= dockedLayout.height && dockedLayout.scrollY === 0 && dockedLayout.textWidth > Math.min(300, dockedLayout.cardWidth * .7) && (dockedLayout.docked ? dockedLayout.cardWidth < synthesisLayout.cardWidth - 1 && dockedLayout.actionsBelow : Math.abs(dockedLayout.cardWidth-synthesisLayout.cardWidth)<1), `review-first-card-${viewport}-${dockedLayout.docked ? 'docked' : 'overlay'}-geometry-${[dockedLayout.top,dockedLayout.bottom,dockedLayout.cardWidth,dockedLayout.textWidth,dockedLayout.actionsBelow?1:0].map(n=>Math.round(n)).join('-')}`, dockedLayout);
        await pointerClick(renderer, waitFor, '#task-drawer [data-task-drawer-control="close"]', `review-first-card-${viewport}-close-drawer`);
        requireJourney(synthesisLayout.ok, `review-synthesis-${viewport}-compact-ordinary`, synthesisLayout);
        requireJourney(synthesisLayout.oneLine && synthesisLayout.headerCost > 0 && synthesisLayout.headerCost <= 48, `review-synthesis-${viewport}-header-bound`, synthesisLayout);
        await assertRenderer(renderer, `(() => {const meta=document.querySelector('.review-run > .review-run-heading > .review-run-meta'),basis=document.querySelector('article.review-finding .review-finding-basis');return !!(meta&&meta.getClientRects().length&&meta.firstChild.textContent.includes(${JSON.stringify(reviewed.run.scope.label.replaceAll('内容块', '段落'))})&&meta.firstChild.textContent.includes('创建于')&&!meta.closest('details')&&basis&&basis.getClientRects().length&&!basis.closest('details:not([open])'));})()`, `review-synthesis-${viewport}-base-metadata-basis`);
        await pointerClick(renderer, waitFor, 'details.review-synthesis > summary', `review-synthesis-${viewport}-access-expand`);
        await waitFor(renderer, `document.querySelector('details.review-synthesis').open===true`, `review-synthesis-${viewport}-access-expanded`);
        await pressTab(renderer);
        await assertRenderer(renderer, `document.activeElement?.matches('[data-synthesis-evidence]')===true`, `review-synthesis-${viewport}-access-evidence`);
        for (const type of ['keyDown', 'keyUp']) await renderer.send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
        await assertRenderer(renderer, `document.activeElement?.matches('details.review-synthesis > summary')===true`, `review-synthesis-${viewport}-keyboard-header`);
        const findingScroll = await renderer.evaluate(`(() => {const r=document.querySelector('article.review-finding').getBoundingClientRect();return {x:Math.min(innerWidth-24,r.left+r.width/2),y:innerHeight-48,deltaY:Math.max(0,r.bottom-innerHeight+24)};})()`);
        await renderer.send('Input.dispatchMouseEvent', { type: 'mouseWheel', deltaX: 0, ...findingScroll });
        await waitFor(renderer, `(() => {const r=document.querySelector('article.review-finding').getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight;})()`, `review-synthesis-${viewport}-expanded-scroll-card`);
        await pointerClick(renderer, waitFor, 'details.review-synthesis > summary', `review-synthesis-${viewport}-access-collapse`);
        await pressEnter(renderer);
        await waitFor(renderer, `document.querySelector('details.review-synthesis').open===true`, `review-synthesis-${viewport}-keyboard-expand`);
        // The card itself is a Tab stop since #1525 (A / R / Enter act on a focused card); Tab on to the first control inside it.
        for (let tab = 0; tab < 128 && !(await renderer.evaluate(`(() => {const card=document.querySelector('article.review-finding');return card.contains(document.activeElement)&&document.activeElement!==card;})()`)); tab += 1) await pressTab(renderer);
        await assertRenderer(renderer, `(() => {const card=document.querySelector('article.review-finding'),active=document.activeElement,r=active?.getBoundingClientRect();return card.contains(active)&&active!==card&&r.top>=0&&r.bottom<=innerHeight;})()`, `review-synthesis-${viewport}-expanded-keyboard-card`);
        await pointerClick(renderer, waitFor, 'details.review-synthesis > summary', `review-synthesis-${viewport}-access-reset`);
        await waitFor(renderer, `document.querySelector('details.review-synthesis').open===false`, `review-synthesis-${viewport}-access-reset-closed`);
        const citedFinding = reviewed.run.findings.find(finding => finding.findingId === synthesisEvidence.findingId);
        const hiddenSeverity = citedFinding?.severity === 'note' ? 'must' : 'note';
        // 审阅 keeps its filters for the Book across the sidebar return (#1525), so the second form may find the pill already pressed;
        // pressing it again would only re-read the page under the steps that follow.
        if (await renderer.evaluate(`document.querySelector('[data-review-filter="severity"] [data-filter-value="${hiddenSeverity}"]')?.getAttribute('aria-pressed')!=='true'`)) {
          await pointerClick(renderer, waitFor, `[data-review-filter="severity"] [data-filter-value="${hiddenSeverity}"]`, `review-synthesis-${viewport}-filter-away`);
        }
        await waitFor(renderer, `document.querySelector('article.review-finding[data-finding-id="${synthesisEvidence.findingId}"]')===null`, `review-synthesis-${viewport}-filtered-citation`);
        await pointerClick(renderer, waitFor, 'details.review-synthesis > summary', `review-synthesis-${viewport}-expand`);
        await waitFor(renderer, `document.querySelector('details.review-synthesis').open===true`, `review-synthesis-${viewport}-expanded`);
        await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
        await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
        await assertRenderer(renderer, `document.activeElement?.matches('[data-synthesis-evidence]')===true`, `review-synthesis-${viewport}-keyboard-evidence`);
        await pointerClick(renderer, waitFor, `[data-synthesis-evidence="${synthesisEvidence.ref}"]`, `review-synthesis-${viewport}-citation`);
        await waitFor(renderer, `(() => { const selection=getSelection(), anchor=selection?.anchorNode instanceof Element ? selection.anchorNode : selection?.anchorNode?.parentElement; return anchor?.closest('[data-block-id]')?.dataset.blockId===${JSON.stringify(synthesisEvidence.blockId)}; })()`, `review-synthesis-${viewport}-passage`);
        const synthesisMarkId = reviewed.run.findings.find(finding => finding.findingId === synthesisEvidence.findingId)?.markId;
        if (synthesisMarkId != null) await waitFor(renderer, `document.querySelector('[data-mark-card="${synthesisMarkId}"]')!==null`, `review-synthesis-${viewport}-finding-card`);
        await sidebarNavigate(renderer, SIDEBAR.section('review'), `review-synthesis-${viewport}-back`);
        await waitFor(renderer, `document.querySelector('[data-screen="book-review"] details.review-synthesis')?.dataset.synthesisState==='completed'`, `review-synthesis-${viewport}-returned`);
      }
    } finally {
      await renderer.send('Emulation.clearDeviceMetricsOverride');
      await waitFor(renderer, `innerWidth===${synthesisNativeViewport.width} && innerHeight===${synthesisNativeViewport.height}`, 'review-synthesis-native-viewport');
    }
    requireJourney(synthesisLayouts.every(layout => layout.oneLine && layout.headerCost > 0 && layout.headerCost <= 48), 'review-synthesis-base-layout-geometry', synthesisLayouts);
    await pointerClick(renderer, waitFor, SIDEBAR.settings, 'review-synthesis-restore-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')!==null`, 'review-synthesis-restore-settings-ready');
    await pointerClick(renderer, waitFor, '.settings-navigation [data-settings-nav="help"]', 'review-synthesis-restore-help');
    await waitFor(renderer, `document.querySelector('.help-developer-mode input')?.checked===false && !document.querySelector('.help-developer-mode input').disabled`, 'review-synthesis-restore-mode-ready');
    await pointerClick(renderer, waitFor, '.help-developer-mode input', 'review-synthesis-restore-mode');
    await waitFor(renderer, `document.documentElement.dataset.technicalLayerVisible==='true'`, 'review-synthesis-restored-ready');
    await sidebarNavigate(renderer, SIDEBAR.section('review'), 'review-synthesis-restore-review');

    at('book-findings-center');
    const centerBeforeDisposition = await renderer.evaluate(`window.ai7.inspectBookFindings()`);
    const centerReview = centerBeforeDisposition?.items?.find((item) => item.target.kind === 'review');
    requireJourney(centerBeforeDisposition.total > 0 && centerReview !== undefined && centerBeforeDisposition.groups.some((group) => group.category.startsWith('review:')), 'book-findings-source-counts');
    await sidebarNavigate(renderer, SIDEBAR.section('findings'), 'book-findings-open');
    await waitFor(renderer, `document.querySelector('.findings-center')?.dataset.findingsState==='ready'`, 'book-findings-ready');
    await assertRenderer(renderer, `(() => { const root=document.querySelector('.findings-center'); return root.querySelectorAll('[data-findings-filter]').length===3 && !root.querySelector('select') && root.querySelector('.finding-row .finding-body .finding-why') && root.querySelector('.finding-row .finding-location'); })()`, 'findings-filter-row-layout');
    // 回到原文 from a row leaves the way back to 待办汇总, said as 待办汇总 (0.7.9 review, BUG-18).
    await findingsTextReturnsToFindings(renderer, waitFor, requireJourney, 'book-findings-text');
    await assertRenderer(renderer, `(() => { const root=document.querySelector('.findings-center'); const row=root?.querySelector('[data-finding-id='+CSS.escape(${JSON.stringify(centerReview.id)})+']'); const open=row?.querySelector('button'); if(root?.dataset.findingsTotal!==${JSON.stringify(String(centerBeforeDisposition.total))} || !(open instanceof HTMLButtonElement))return false; open.click(); return true; })()`, 'book-findings-record-link');
    await waitFor(renderer, `document.querySelector('article.review-finding[data-finding-id="${centerReview.target.findingId}"]')`, 'book-findings-exact-review');

    at('review-marks-on-manuscript');
    // A finding of 审阅 is the mark on the manuscript: 回到原文 opens the text at it with its card, which
    // names the category that produced it (MARK-008, MARK-010).
    const typoCard = `[data-mark-card="${typosFinding.markId}"]`;
    await assertRenderer(renderer, `document.querySelectorAll('article.review-finding[data-finding-id="${typosFinding.findingId}"][data-mark-id="${typosFinding.markId}"] [data-review-action="accept-apply"]:enabled').length===1`, 'review-typos-finding-marked');
    // development-ci v1 admits no preference excerpt: the governed rule above was pinned by no category, and neither lineage nor a
    // chip may imply it was sent.
    requireJourney(reviewed.run.influence.length === 0 && reviewed.run.findings.every((finding) => (finding.referencedRuleVersions?.length ?? 0) === 0),
      'review-no-preference-references-under-ci', reviewed.run.influence);
    await assertRenderer(renderer, `document.querySelectorAll('article.review-finding [data-referenced-rules]').length===0`, 'review-no-referenced-rules-chip-under-ci');
    await reviewAction(renderer, `article.review-finding[data-finding-id="${typosFinding.findingId}"] [data-review-action="go-to-text"]`, 'review-go-to-text');
    await waitFor(renderer, `document.querySelector('[data-testid="manuscript-editor"] [data-mark-id="${typosFinding.markId}"]')?.dataset.markSource==='ai7' && document.querySelector('${typoCard} [data-mark-source]')?.textContent.startsWith('AI7 本地检查 · ') && document.querySelector('${typoCard} [data-mark-source]')?.textContent.includes('审阅「错别字与规范用语」')`, 'review-mark-and-card', 30_000);
    await assertRenderer(renderer, `(() => {
      const buttons=document.querySelectorAll('${typoCard} [data-mark-action="reject"]');
      if(buttons.length!==1 || !(buttons[0] instanceof HTMLButtonElement) || buttons[0].disabled)return false;
      buttons[0].click();return true;
    })()`, 'review-learning-reject');
    await waitFor(renderer, `document.querySelector('${typoCard} [data-learning-reason-ask]') !== null`, 'review-learning-ask');
    await assertRenderer(renderer, `(() => {const ask=document.querySelector('${typoCard} [data-learning-reason-ask]');return ask.querySelectorAll('input[type="radio"]').length===3&&ask.querySelectorAll('input:checked').length===0&&ask.querySelector('textarea')?.value===''&&ask.querySelector('[data-learning-ask-answer]')?.disabled===true&&document.querySelector('${typoCard} [data-mark-action="withdraw"]')?.disabled===false;})()`, 'review-learning-ask-unselected-nonblocking');
    await assertRenderer(renderer, `(() => {document.querySelector('${typoCard} [data-learning-ask-dismiss]').click();return !document.querySelector('[data-learning-reason-ask]');})()`, 'review-learning-ask-dismiss');
    await openReviewDestination(renderer, 'review-destination-again');
    await waitFor(renderer, `document.querySelector('.review-workspace-card')?.dataset.reviewState==='settled'`, 'review-destination-again-settled');

    at('review-batch-apply');
    // The one rejection leaves five exact proposals. The two context notes and
    // the unpinned repeat are annotations, outside the batch and its skipped count.
    const beforeBatch = await renderer.evaluate(`window.ai7.inspectReviewWorkspace()`);
    const typos = beforeBatch.run.findings.filter(f => f.categoryId === 'typos-and-usage');
    const rejected = typos.filter(f => f.findingId === typosFinding.findingId);
    requireJourney(rejected.length === 1 && rejected[0].markId === typosFinding.markId &&
      rejected[0].status === 'handled' && rejected[0].markStatus === 'resolved', 'review-learning-rejection-recorded');
    const batchable = typos.filter(applicableTypo);
    const pinnedRepeated = sampleFinding(typos, 'typos-and-usage', 42, 'verbatim');
    const guessedRepeated = sampleFinding(typos, 'typos-and-usage', 42, 'candidates');
    requireJourney(!beforeBatch.run.findingsTruncated && beforeBatch.run.reviewRunId === reviewed.run.reviewRunId &&
      typos.length === 9 && typos.filter(f => f.status === 'pending' && f.output === 'change-suggestion').length === batchable.length &&
      batchable.map(f => f.blockPosition).sort((a, b) => a - b).join() === '15,21,42,56,64' &&
      new Set(batchable.map(f => f.markId)).size === batchable.length && new Set(typos.map(f => f.findingId)).size === typos.length &&
      sampleFinding(typos, 'typos-and-usage', 1, 'context')?.findingId === contextOnly.findingId &&
      sampleFinding(typos, 'typos-and-usage', 42, 'context') && pinnedRepeated && guessedRepeated,
    'review-batch-candidates', { count: batchable.length });
    const repeatedBlockBefore = await renderer.evaluate(`(async()=>{const page=await window.ai7.getManuscriptWindowAt({manuscriptId:${JSON.stringify(beforeBatch.manuscript.manuscriptId)},branchId:${JSON.stringify(beforeBatch.manuscript.branchId)},target:{kind:'block',blockId:${JSON.stringify(pinnedRepeated.blockId)}}});return page.blocks.find(block=>block.blockId===${JSON.stringify(pinnedRepeated.blockId)}).text;})()`);
    const expectedRepeated = secondOccurrence(repeatedBlockBefore, pinnedRepeated, guessedRepeated);
    requireJourney(expectedRepeated !== null, 'review-repeat-exact-range');
    try {
      for (const [width, height, viewport] of [[1280, 800, 'wide'], [1008, 681, 'gate']]) {
        at(`review-guessed-position-tag-${viewport}`);
        await renderer.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await assertRenderer(renderer, annotationCard(guessedRepeated), 'review-candidates-without-apply');
        await reviewAction(renderer, `article.review-finding[data-finding-id="${guessedRepeated.findingId}"] [data-review-action="go-to-text"]`, 'review-guessed-go-to-text');
        await waitFor(renderer, `(() => {
          const cards = document.querySelectorAll('[data-mark-card="${guessedRepeated.markId}"]');
          return cards.length === 1 && [...cards[0].querySelectorAll('.editorial-mark-note-tag')].some(tag=>tag.textContent==='位置待确认') &&
            cards[0].querySelector('[data-mark-body="annotation"]')?.textContent.includes('改为「奇异」；选定位置前不能直接应用') &&
            !cards[0].querySelector('[data-mark-action="accept-and-apply"], [data-mark-action="accept-with-edit"]');
        })()`, 'review-guessed-position-tag');
        await openReviewDestination(renderer, 'review-guessed-back-to-review');
        await waitFor(renderer, `document.querySelector('.review-workspace-card')?.dataset.reviewState==='settled'`, 'review-guessed-return-settled');
      }
    } finally { await renderer.send('Emulation.clearDeviceMetricsOverride'); }
    at('review-batch-apply');
    // 接受并应用全部 applies in one step (Issue #1410 item 5): the result names the count and offers 撤销本批应用.
    await reviewAction(renderer, 'section.review-group[data-review-category="typos-and-usage"] [data-review-action="batch-prepare"]', 'review-batch-prepare');
    await waitFor(renderer, `(() => { const ids=${JSON.stringify(batchable.map((finding) => finding.findingId))}; return ids.every((id)=>document.querySelector('article.review-finding[data-finding-id="'+id+'"]')?.dataset.status==='handled'); })()`, 'review-batch-handled', 60_000);
    await assertRenderer(renderer, `(() => { const strip=document.querySelector('section.review-batch-applied[data-review-category="typos-and-usage"]'); return strip?.dataset.reviewBatchState==='applied' && strip.querySelector('.review-batch-scope')?.textContent==='已把 ${batchable.length} 条修改建议写入稿件。' && strip.querySelector('[data-review-action="batch-undo"]:enabled')?.textContent==='撤销本批应用' && document.querySelector('[data-review-action="batch-confirm"]')===null; })()`, 'review-batch-applied-with-undo');
    const afterBatch = await renderer.evaluate(`window.ai7.inspectReviewWorkspace()`);
    requireJourney(afterBatch?.manuscript?.journalSequence === beforeBatch.manuscript.journalSequence + 1 &&
      batchable.every((finding) => afterBatch.run.findings.find((after) => after.findingId === finding.findingId)?.markStatus === 'applied'),
    'review-batch-one-effect', { before: beforeBatch.manuscript.journalSequence, after: afterBatch?.manuscript?.journalSequence });
    requireJourney(beforeBatch.run.findings.filter(f => !batchable.includes(f)).every(f => {
      const matches = afterBatch.run.findings.filter(after => after.findingId === f.findingId);
      return matches.length === 1 && matches[0].markId === f.markId && matches[0].markStatus === f.markStatus &&
        matches[0].markStatus !== 'applied' && matches[0].status === f.status;
    }), 'review-batch-preserves-annotations');

    at('review-repeated-occurrence-result');
    const repeatedBlockAfter = await renderer.evaluate(`(async()=>{const page=await window.ai7.getManuscriptWindowAt({manuscriptId:${JSON.stringify(afterBatch.manuscript.manuscriptId)},branchId:${JSON.stringify(afterBatch.manuscript.branchId)},target:{kind:'block',blockId:${JSON.stringify(pinnedRepeated.blockId)}}});return page.blocks.find(block=>block.blockId===${JSON.stringify(pinnedRepeated.blockId)}).text;})()`);
    requireJourney(repeatedBlockAfter === expectedRepeated, 'review-batch-second-occurrence-only');

    at('review-ignore-with-reason');
    // 忽略并说明 needs a reason, recorded as a Quality Signal, and the finding reads 已忽略 (V2-UX-REV-004).
    const ignorable = sampleFinding(afterBatch.run.findings, 'style-and-format', 2, 'verbatim');
    requireJourney(ignorable?.output === 'annotation' && ignorable.replacement === null, 'review-ignorable');
    const ignoreReason = '体例由编辑部统一处理，这一处保留作者原样。';
    await pointerClick(renderer, waitFor, `article.review-finding[data-finding-id="${ignorable.findingId}"] .review-card-more > summary`, 'review-ignore-more');
    await pointerClick(renderer, waitFor, `article.review-finding[data-finding-id="${ignorable.findingId}"] [data-review-action="ignore"]`, 'review-ignore');
    await assertRenderer(renderer, `(() => { const field=document.querySelector('article.review-finding[data-finding-id="${ignorable.findingId}"] textarea[data-review-field="ignore-reason"]'); if(!(field instanceof HTMLTextAreaElement))return false; field.value=${JSON.stringify(ignoreReason)}; field.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`, 'review-ignore-reason');
    await reviewAction(renderer, `article.review-finding[data-finding-id="${ignorable.findingId}"] [data-review-action="ignore-confirm"]`, 'review-ignore-confirm');
    await waitFor(renderer, `document.querySelector('article.review-finding[data-finding-id="${ignorable.findingId}"]')?.dataset.status==='ignored'`, 'review-ignored');
    const afterIgnore = await renderer.evaluate(`window.ai7.inspectReviewWorkspace()`);
    const ignored = afterIgnore?.run?.findings?.find((finding) => finding.findingId === ignorable.findingId);
    requireJourney(ignored?.status === 'ignored' && ignored.ignoreReason === ignoreReason && ignored.markStatus === 'removed', 'review-ignored-recorded', { status: ignored?.status, markStatus: ignored?.markStatus });

    at('book-findings-disposition');
    const remainingFindings = [];
    let findingsOffset = 0;
    for (;;) {
      const page = await renderer.evaluate(`window.ai7.inspectBookFindings({offset:${findingsOffset}})`);
      remainingFindings.push(...page.items);
      if (page.next === null) break;
      findingsOffset = page.next;
    }
    requireJourney(!remainingFindings.some((item) => item.id === ignorable.findingId) && remainingFindings.some((item) => item.target.kind === 'review'), 'book-findings-disposition-reflected');
    await sidebarNavigate(renderer, SIDEBAR.settings, 'findings-poll-ordinary-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'findings-poll-ordinary-settings-ready');
    await click(renderer, '帮助', 'findings-poll-ordinary-help');
    await assertRenderer(renderer, `(() => {const input=document.querySelector('.help-developer-mode input');if(!input?.checked||input.disabled)return false;input.click();return true;})()`, 'findings-poll-ordinary-mode');
    await sidebarNavigate(renderer, SIDEBAR.section('findings'), 'book-findings-reopen');
    await waitFor(renderer, `document.querySelector('.findings-center')?.dataset.findingsState==='ready' && document.documentElement.dataset.technicalLayerVisible==='false'`, 'book-findings-reread');
    await assertRenderer(renderer, `!document.querySelector('.findings-center [data-finding-id="${ignorable.findingId}"]')`, 'book-findings-disposed-absent');
    // Stage re-check (0.7.9): in ordinary mode a part that was not read gives its reason without the failure's code in brackets.
    await assertRenderer(renderer, `(() => { const text=document.querySelector('.findings-center')?.innerText??''; return text.includes('确定性夹具没有该单元与请求摘要对应的响应。') && !/（[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+）/u.test(text); })()`, 'book-findings-gap-reason-words');
    const pollFindings=remainingFindings.filter(item=>item.target.kind==='review').slice(0,2);
    requireJourney(pollFindings.length===2,'findings-poll-two-records');
    await renderer.evaluate(`document.querySelector('[data-findings-filter="category"] [data-filter-value=""]').focus()`);
    for(const item of pollFindings) {
      await renderer.evaluate(`globalThis.__j04PollFindings=document.querySelector('.findings-filters');globalThis.__j04PollTotal=Number(document.querySelector('.findings-center').dataset.findingsTotal)`);
      await renderer.evaluate(`window.ai7.recordReviewFindingDisposition({reviewRunId:${JSON.stringify(item.target.reviewRunId)},findingId:${JSON.stringify(item.target.findingId)},disposition:'ignored',reason:'公开测试：轮询期间保留筛选焦点'})`);
      await new Promise(resolve=>setTimeout(resolve,2200));
      await waitFor(renderer, `document.querySelector('.findings-filters')!==globalThis.__j04PollFindings && Number(document.querySelector('.findings-center').dataset.findingsTotal)===globalThis.__j04PollTotal-1 && document.activeElement===document.querySelector('[data-findings-filter="category"] [data-filter-value=""]')`, 'findings-filter-changed-poll-survival');
    }
    await sidebarNavigate(renderer, SIDEBAR.settings, 'findings-poll-developer-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'findings-poll-developer-settings-ready');
    await click(renderer,'帮助','findings-poll-developer-help');
    await assertRenderer(renderer, `(() => {const input=document.querySelector('.help-developer-mode input');if(input?.checked!==false||input.disabled)return false;input.click();return true;})()`, 'findings-poll-developer-mode');
    await sidebarNavigate(renderer, SIDEBAR.section('review'), 'book-findings-return-review');
    await waitFor(renderer, `document.querySelector('section.review-run')`, 'book-findings-review-ready');

    at('review-report');
    // The versioned 审阅报告 with its parts, and 导出… of the version on show (V2-UX-REV-009; Issue #500). Synchronized delta with
    // Issue #1174 (ADR 0095 §5): a /2 record adds 章节与类别统计 and 发现详单 between 必须处理的事项 and 各类别摘要.
    await reviewAction(renderer, '[data-review-action="generate-report"]', 'review-report-generate');
    await waitFor(renderer, `document.querySelector('section.review-report')?.dataset.reportVersion==='1'`, 'review-report-version');
    await assertRenderer(renderer, `(() => { const report=document.querySelector('section.review-report'); const parts=Array.from(report.querySelectorAll('section.review-report-part[data-report-part] > h6')).map((heading)=>heading.firstChild?.textContent); const exporter=document.querySelector('.review-header-export > summary'); return JSON.stringify(parts)===JSON.stringify(['概览表','必须处理的事项','章节与类别统计','发现详单','各类别摘要','附录']) && report.querySelector('table.review-report-statistics tbody tr:last-child th')?.textContent==='合计' && exporter instanceof HTMLElement && exporter.tagName==='SUMMARY' && exporter.textContent==='导出 ▾' && exporter.dataset.reportVersion==='1' && document.querySelector('.review-header-export [data-export-format-action="markdown"]')?.disabled===false; })()`, 'review-report-parts');

    await assertRenderer(renderer, `(() => {const summary=document.querySelector('section.review-report .review-synthesis');return summary?.dataset.synthesisState==='completed' && summary.textContent.includes('总体评价：') && summary.textContent.includes('[e1]') && summary.textContent.includes('「');})()`, 'review-report-synthesis-evidence');

    at('review-report-export');
    // Issue #500 (S64b part 2; ADR 0079 §3.4): 导出… opens ④ 导出's own card in the report — the report's own review of
    // its parts, all kept, with no mark to include — and the Markdown 备用格式 chosen reviews again, its table 降级导出.
    // This launch's Save-dialog answer is the destination, and choosing it writes the file (Issue #1410). The runner reads it back:
    // the Book's title, the Run and version it reports, the 概览表 as a table with a row per category the page lists,
    // and the four parts in order.
    const reportCard = `document.querySelector('section.review-report .review-report-export-slot > section.manuscript-export')`;
    const runHeading = await renderer.evaluate(`document.querySelector('section.review-run .review-run-heading h4')?.textContent ?? ''`);
    requireJourney(/^第 \d+ 次审阅$/u.test(runHeading ?? ''), 'report-export-run-heading', runHeading);
    const reportLabel = `审阅报告 · ${runHeading} · 第 1 版`;
    await assertRenderer(renderer, `document.querySelector('.review-header-export > summary')?.getAttribute('aria-label')===${JSON.stringify(`导出「${reportLabel}」…`)} && ${reportCard}===null`, 'report-export-named');
    const exportNativeViewport = await renderer.evaluate(`({width:innerWidth,height:innerHeight})`);
    try {
      for (const [width,height,form] of [[1280,800,'wide'],[1008,681,'gate']]) {
        at(`review-report-export-${form}`);
        await renderer.send('Emulation.setDeviceMetricsOverride', {width,height,deviceScaleFactor:1,mobile:false});
        await waitFor(renderer, `innerWidth===${width}&&innerHeight===${height}`, `report-export-${form}-viewport`);
        await pointerClick(renderer, waitFor, '.review-header-export > summary', `report-header-export-menu-${form}`);
        await waitFor(renderer, `document.querySelector('.review-header-export').open===true`, `report-header-menu-open-${form}`);
        if (width === 1280) {
          // The Save-dialog answer is single-use per launch: the wide form makes the one real export, the gate form only proves the menu is reachable.
          await pointerClick(renderer, waitFor, '.review-header-export [data-export-format-action="markdown"]', `report-export-open-${form}`);
          await assertRenderer(renderer, `document.querySelector('.review-header-export').open===false`, `report-header-menu-closed-${form}`);
          await waitFor(renderer, `${reportCard}?.dataset.exportPhase==='done' && ${reportCard}.querySelector('.export-receipt')?.dataset.exportOutcome==='created'`, `report-export-written-${form}`, 60_000);
          await pointerClick(renderer, waitFor, 'section.review-report .review-report-export-slot [data-export-action="close"]', `report-export-close-${form}`);
          await waitFor(renderer, `${reportCard}===null && document.activeElement===document.querySelector('.review-header-export > summary')`, `report-export-closed-focus-returns-${form}`, 10_000);
        } else {
          // The menu controls place the panel in the toggle task after the click: measure once it has settled, as pointerClick does.
          await renderer.evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
          const menuReach = await renderer.evaluate(`(() => {const button=document.querySelector('.review-header-export [data-export-format-action="markdown"]'),r=button.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2),panel=button.closest('.export-menu-body')?.getBoundingClientRect(),summary=document.querySelector('.review-header-export > summary').getBoundingClientRect();return {width:innerWidth,height:innerHeight,scrollY,left:r.left,top:r.top,right:r.right,bottom:r.bottom,hit:hit?.tagName+'.'+hit?.className,contains:button.contains(hit),disabled:button.disabled,panel:panel&&{left:panel.left,top:panel.top,right:panel.right,bottom:panel.bottom},summary:{left:summary.left,top:summary.top,right:summary.right,bottom:summary.bottom},details:(box=>({left:box.left,right:box.right,width:box.width,display:getComputedStyle(document.querySelector('.review-header-export')).display}))(document.querySelector('.review-header-export').getBoundingClientRect()),heading:(box=>({left:box.left,right:box.right,width:box.width}))(document.querySelector('.review-run-heading').getBoundingClientRect()),root:{scrollWidth:document.documentElement.scrollWidth},style:(panel=>{const c=getComputedStyle(panel),op=panel.offsetParent?.getBoundingClientRect();return {position:c.position,left:c.left,right:c.right,top:c.top,transform:c.transform,width:c.width,parent:panel.offsetParent?.className,parentRect:op&&{left:op.left,right:op.right},animations:panel.getAnimations().length,className:panel.className,tag:panel.parentElement.tagName};})(document.querySelector('.review-header-export .export-menu-body, .review-header-export .ui-menu-panel'))};})()`);
          requireJourney(menuReach.width > 0 && menuReach.left >= 0 && menuReach.top >= 0 && menuReach.right <= menuReach.width && menuReach.bottom <= menuReach.height && menuReach.contains && !menuReach.disabled, `report-export-menu-reachable-${form}`, menuReach);
          await pointerClick(renderer, waitFor, '.review-header-export > summary', `report-header-export-menu-close-${form}`);
          await waitFor(renderer, `document.querySelector('.review-header-export').open===false`, `report-header-menu-closed-${form}`);
        }
      }
    } finally {
      await renderer.send('Emulation.clearDeviceMetricsOverride');
      await waitFor(renderer, `innerWidth===${exportNativeViewport.width}&&innerHeight===${exportNativeViewport.height}`, 'report-export-native-viewport');
    }
    const reportMarkdown = await readFile(reportExportPath, 'utf8');
    const reportBlocks = reportMarkdown.slice(0, -1).split('\n\n');
    const overviewRows = await renderer.evaluate(`document.querySelectorAll('section.review-report table.review-report-table:not(.review-report-statistics) tbody tr').length`);
    const statisticsRows = await renderer.evaluate(`document.querySelectorAll('section.review-report table.review-report-statistics tbody tr').length`);
    const listedFindings = await renderer.evaluate(`document.querySelectorAll('section.review-report ol.review-report-findings > li').length`);
    const table = reportBlocks[reportBlocks.indexOf('## 概览表') + 1] ?? '';
    const statistics = reportBlocks[reportBlocks.indexOf('## 章节与类别统计') + 1] ?? '';
    const findingHeadings = reportBlocks.slice(reportBlocks.indexOf('## 发现详单') + 1, reportBlocks.indexOf('## 各类别摘要')).filter((block) => block.startsWith('### '));
    requireJourney(reportMarkdown.endsWith('\n') && reportBlocks[0] === `# ${J04_BOOK_TITLE} · 审阅报告` && (reportBlocks[1] ?? '').startsWith(`${runHeading} · `) &&
      (reportBlocks[1] ?? '').includes(' · 报告第 1 版 · 生成于 ') &&
      JSON.stringify(reportBlocks.filter((block) => block.startsWith('## '))) === JSON.stringify(['## 全书审阅统合总结', '## 概览表', '## 必须处理的事项', '## 章节与类别统计', '## 发现详单', '## 各类别摘要', '## 附录']) &&
      table.startsWith('| 类别 | 状态 | 发现 |\n| --- | --- | --- |\n') && table.split('\n').length === 2 + overviewRows && overviewRows > 0 &&
      statistics.startsWith('| 章节 | ') && statistics.split('\n').length === 2 + statisticsRows && statistics.split('\n').at(-1).startsWith('| 合计 | ') &&
      findingHeadings.length === listedFindings && listedFindings > 0 && findingHeadings.every((block, index) => block.startsWith(`### 第 ${index + 1} 条 · `)),
    'report-export-file-reads-as-the-report', { blocks: reportBlocks.length, headings: reportBlocks.filter((block) => block.startsWith('#')).length, rows: overviewRows, statisticsRows, listedFindings });
    requireJourney(JSON.stringify(await readdir(exportsRoot)) === JSON.stringify([REPORT_EXPORT_FILE]), 'report-export-folder-holds-one-file');

    at('review-coverage-moves');
    // The batch wrote the manuscript, so what those two categories read is no longer the current text and
    // both need review; the row offers only what changed (V2-UX-REV-007).
    await assertRenderer(renderer, `(() => {
      const row = id => document.querySelector('.review-coverage-card[data-review-category="' + id + '"]');
      const grid = document.querySelector('ul.review-coverage');
      const expected = ${JSON.stringify(modelReviewIds)};
      return grid !== null && getComputedStyle(grid).display === 'grid' && grid.children.length === expected.length &&
        Array.from(grid.children).every((card, index) => card.dataset.reviewCategory === expected[index] &&
          card.querySelector('.state-term') && card.querySelector('.review-coverage-counts')) &&
        row('typos-and-usage')?.dataset.coverage === 'needs-review' && row('style-and-format')?.dataset.coverage === 'needs-review' &&
        row('typos-and-usage').querySelector('[data-review-action="rereview-changed"]')?.textContent === '只审改动过的章';
    })()`, 'review-coverage-needs-review');

    // ---- 来源与证据 (Issue #425, plan slice S70; V2-UX-SRC-013, IA-012) ----
    // Synchronized delta with Issue #425: 资料与记录 gains 来源与证据 between 分析 and 工作概览. This Book's Runs read on the
    // deterministic route, which has no research path, so nothing was retained: the source view and the service's reading
    // both say so, list no source and no researched range, and offer nothing to save. Retention itself — a citation 对应,
    // 部分对应 or 未能对应, 来源仅片段, 可能已过期 and 保存为来源材料 — is proven over the real store, owner, harness and gate on a
    // socket-free transport by tests/service/research-evidence-run.test.ts.
    at('research-evidence-source-view');
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'sources-open-manuscript');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(imported.bookId)}]')`, 'sources-manuscript');
    await sidebarNavigate(renderer, SIDEBAR.section('sources'), 'sources-entry');
    await waitFor(renderer, `document.querySelector('[data-screen="book-sources"] .research-evidence')?.dataset.evidenceCount==='0'`, 'sources-view');
    const sources = await renderer.evaluate(`window.ai7.inspectResearchEvidence({ bookId: ${JSON.stringify(imported.bookId)} })`);
    requireJourney(sources?.bookId === imported.bookId && sources.staleAfterDays === 90 && sources.records.length === 0 && sources.next === null &&
      sources.units.length === 0 && sources.findings.length === 0 && sources.statement === '这本书还没有留存的外部来源：外部来源只在联网核查的运行中留存。',
    'sources-provider-free-reading', sources);
    await assertRenderer(renderer, `(() => { const view=document.querySelector('[data-screen="book-sources"]'); return view?.querySelector('.research-evidence-statement')?.textContent===${JSON.stringify(sources.statement)} && view.querySelectorAll('.research-evidence-card, [data-evidence-action="save-as-material"]').length===0 && !view.querySelector('.workbench-actions') && !!document.querySelector('[data-nav-book-section="manuscript"]'); })()`, 'sources-nothing-to-save');
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'sources-back-to-manuscript');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(imported.bookId)}]')`, 'sources-back-manuscript');
    await openReviewDestination(renderer, 'sources-back-to-review');
    await waitFor(renderer, `document.querySelector('.review-workspace-card')?.dataset.reviewState==='settled'`, 'sources-back-to-review-settled');
    cancellation.throwIfRequested();

    at('review-return-to-analysis');
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'review-open-manuscript');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(imported.bookId)}]')`, 'review-manuscript');
    await openAnalysisDestination(renderer, 'review-return-analysis');
    cancellation.throwIfRequested();

    at('zero-activity');
    // Synchronized delta with Issue #418: the Task Drawer, open beside ②A since 审阅, holds no action of
    // the surfaces that raise a Task — the plan authorizes nothing (PLAN-007). Synchronized delta with Issue
    // #420: its only start is its own bar's, and no card anywhere carries one. Since #502 the Run that waited for
    // the network settled a seventh Result Set Revision before 审阅, so the card ends there.
    await assertRenderer(renderer, `(() => { const card=document.querySelector('.baseline-analysis-card'); return card?.dataset.analysisState==='settled' && card.dataset.resultRevisionOrdinal==='8' && ${ONLY_ANALYSIS_ACTIONS} && !document.querySelector('[data-analysis-action="prepare"], [data-analysis-action="authorize"]') && !document.querySelector('#task-drawer [data-analysis-action], #task-drawer [data-review-action], #task-drawer [data-task-authorization-action]') && !Object.keys(window.ai7).some((key)=>/provider|session|scheduler|payload|egress|effect|enrol|apply|export/i.test(key) && ![...${JSON.stringify(CHANGE_SUGGESTION_APPLY_MEMBERS)}, ...${JSON.stringify(EXPORT_MEMBERS)}, ...${JSON.stringify(ENROLLMENT_MEMBERS)}].includes(key)); })()`, 'no-execution-surface');
    // The old `/enrol/` guard's intent kept (#713 review, P3-9): this Book was never enrolled, and nothing was started by an Enrollment.
    await assertRenderer(renderer, `window.ai7.inspectBackgroundAnalysisEnrollment().then((enrollment) => enrollment.state === 'none' && enrollment.enrollment === null && enrollment.startedRunCount === 0 && enrollment.historyCount === 0)`, 'no-background-enrollment');
    requireJourney(loopback.healthy() && loopback.observedRequests() === 0, 'zero-network-provider-session');

    // #1022 observed-bug variation: authored synthetic tester edits on a fresh admitted sample1
    // lineage. Two nonempty paragraphs split at the budget; unit 2 reports its own ordinal 1,
    // omitting the leading overlap. The resolved finding must become a mark and survive real Apply.
    at('review-overlap-relaunch');
    await closeOwnedBrowser();
    cancellation.throwIfRequested();
    modelAdapterIdentity = 'review-overlap-authored';
    saveAnswerPath = bookReportExportPath;
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'overlap-launch-ready');
    const overlapBook = await importSample1(renderer, cancellation, true);
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'overlap-return-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'overlap-library');
    await assertRenderer(renderer, `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(overlapBook.bookId)}]'); if(!(button instanceof HTMLButtonElement))return false; button.click(); return true; })()`, 'overlap-open-book');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(overlapBook.bookId)}]')`, 'overlap-manuscript-ready');
    at('review-overlap-synthetic-edits');
    await assertRenderer(renderer, `(async () => {
      const workspace=await window.ai7.inspectReviewWorkspace();
      const {manuscriptId,branchId}=workspace.manuscript;
      const byId=new Map(); let cursor=null;
      do { const page=await window.ai7.getManuscriptWindow({manuscriptId,branchId,cursor}); for(const block of page.blocks)byId.set(block.blockId,block); cursor=page.nextCursor; } while(cursor!==null);
      const blocks=[...byId.values()];
      if(blocks.length!==97)return false;
      const paragraphs=['甲'.repeat(1200),'开头👩‍💻Ａ　Ｂ结尾'];
      const segmenter=new Intl.Segmenter('zh',{granularity:'grapheme'});
      for(const [index,block] of blocks.entries()) {
        const replace=async(fromGrapheme,toGrapheme,insertText)=>{
          const page=await window.ai7.getManuscriptWindowAt({manuscriptId,branchId,target:{kind:'block',blockId:block.blockId}});
          const current=page.blocks.find(item=>item.blockId===block.blockId);
          await window.ai7.flushJournalEdit({clientEditId:crypto.randomUUID(),manuscriptId,branchId,baseRevisionId:page.revisionId,windowStartBlockId:page.blocks[0].blockId,expectedJournalSequence:page.journalSequence,blockId:block.blockId,baseBlockDigest:current.digest,fromGrapheme,toGrapheme,insertText});
        };
        let remaining=Array.from(segmenter.segment(block.text)).length;
        while(remaining>0){const from=Math.max(0,remaining-256);await replace(from,remaining,'');remaining=from;}
        const words=paragraphs[index]??'';
        for(let offset=0;offset<words.length;offset+=256)await replace(offset,offset,words.slice(offset,offset+256));
      }
      return true;
    })()`, 'overlap-synthetic-edits');
    await openReviewDestination(renderer, 'overlap-review-destination');
    await reviewAction(renderer, '[data-review-action="new-review"]', 'overlap-new-review');
    await waitFor(renderer, `document.querySelector('dialog.review-sheet')?.open===true`, 'overlap-sheet');
    // 开始审阅 (ADR 0096 §3, #1177): one action prepares the plan and, while it is ready, records its Run Authorization; the drawer
    // stays optional while the visible Run settles; nothing waits on the drawer's 开始任务.
    await assertRenderer(renderer, `(() => { const sheet=document.querySelector('dialog.review-sheet'); for(const value of Array.from(sheet.querySelectorAll('input[name="review-category"]:checked'), input=>input.value))sheet.querySelector('input[name="review-category"][value="'+value+'"]').click(); sheet.querySelector('input[name="review-category"][value="typos-and-usage"]').click(); sheet.querySelector('input[name="review-scope"][value="whole"]').click(); const start=sheet.querySelector('[data-review-action="start"]'); if(!(start instanceof HTMLButtonElement)||start.disabled||start.textContent!=='开始审阅'||!start.classList.contains('primary'))return false; start.click(); return true; })()`, 'overlap-prepare');
    await waitFor(renderer, `document.querySelector('dialog.review-sheet')?.open!==true && ['running','settled'].includes(document.querySelector('.review-workspace-card')?.dataset.reviewState)`, 'overlap-prepared', 120_000);
    const overlapPrepared = (await renderer.evaluate(`window.ai7.inspectReviewWorkspace()`)).run;
    requireJourney(overlapPrepared.authorization !== null && overlapPrepared.categories.length === 1 && overlapPrepared.categories[0].categoryId === 'typos-and-usage', 'overlap-one-action-authorized', { authorization: overlapPrepared.authorization, categories: overlapPrepared.categories.map((category) => category.categoryId) });
    await waitFor(renderer, `document.querySelector('.review-workspace-card')?.dataset.reviewState==='settled'`, 'overlap-settled', 180_000);
    const overlapReviewed = await renderer.evaluate(`window.ai7.inspectReviewWorkspace()`);
    const overlapFinding = overlapReviewed.run.findings[0];
    requireJourney(overlapReviewed.run.findings.length === 1 && overlapFinding.anchorState === 'exact' && overlapFinding.markId !== null &&
      overlapFinding.fromGrapheme === 3 && overlapFinding.toGrapheme === 6 && overlapReviewed.run.categories[0].excludedCount === 1,
    'overlap-resolved-finding');
    await reviewAction(renderer, `article.review-finding[data-finding-id="${overlapFinding.findingId}"] [data-review-action="go-to-text"]`, 'overlap-go-to-text');
    await waitFor(renderer, `document.querySelector('[data-testid="manuscript-editor"] [data-mark-id="${overlapFinding.markId}"]')?.dataset.markSource==='ai7'`, 'overlap-mark-visible');
    await assertRenderer(renderer, `(async()=>{const work=${JSON.stringify(overlapReviewed.manuscript)};const card=await window.ai7.getEditorialMarkCard({manuscriptId:work.manuscriptId,branchId:work.branchId,markId:${JSON.stringify(overlapFinding.markId)}});return card.pinnedText==='Ａ　Ｂ';})()`, 'overlap-mark-exact-text');
    await assertRenderer(renderer, `(async()=>{const work=${JSON.stringify(overlapReviewed.manuscript)};const page=await window.ai7.getManuscriptWindowAt({manuscriptId:work.manuscriptId,branchId:work.branchId,target:{kind:'block',blockId:${JSON.stringify(overlapFinding.blockId)}}});return !page.marksTruncated && page.marks.length===1 && page.marks[0].markId===${JSON.stringify(overlapFinding.markId)};})()`, 'overlap-partial-grapheme-has-no-mark');
    await openReviewDestination(renderer, 'overlap-back-to-review');
    // One step (Issue #1410 item 5): the batch is applied as soon as it is gathered.
    await reviewAction(renderer, 'section.review-group[data-review-category="typos-and-usage"] [data-review-action="batch-prepare"]', 'overlap-apply-prepare');
    await waitFor(renderer, `document.querySelector('article.review-finding[data-finding-id="${overlapFinding.findingId}"]')?.dataset.status==='handled'`, 'overlap-applied');
    await assertRenderer(renderer, `(async()=>{const work=${JSON.stringify(overlapReviewed.manuscript)};const page=await window.ai7.getManuscriptWindowAt({manuscriptId:work.manuscriptId,branchId:work.branchId,target:{kind:'block',blockId:${JSON.stringify(overlapFinding.blockId)}}});return page.blocks[1].blockId===${JSON.stringify(overlapFinding.blockId)} && page.blocks[1].text==='开头👩‍💻丙结尾' && page.blocks[0].text==='甲'.repeat(1200);})()`, 'overlap-apply-resolved-block-only');
    await reviewAction(renderer, `article.review-finding[data-finding-id="${overlapFinding.findingId}"] [data-review-action="go-to-text"]`, 'overlap-applied-go-to-text');
    const overlapCard = `.editorial-mark-card[data-mark-card="${overlapFinding.markId}"]`;
    // 撤销本次修改 is one click (Issue #1410 item 7).
    await waitFor(renderer, `document.querySelector('${overlapCard} [data-mark-action="reverse-revision"]')?.disabled===false`, 'overlap-reversal-available');
    await reviewAction(renderer, `${overlapCard} [data-mark-action="reverse-revision"]`, 'overlap-reversal-one-click');
    await waitFor(renderer, `(async()=>{const work=${JSON.stringify(overlapReviewed.manuscript)};const page=await window.ai7.getManuscriptWindowAt({manuscriptId:work.manuscriptId,branchId:work.branchId,target:{kind:'block',blockId:${JSON.stringify(overlapFinding.blockId)}}});return page.blocks[1].blockId===${JSON.stringify(overlapFinding.blockId)} && page.blocks[1].text==='开头👩‍💻Ａ　Ｂ结尾' && page.blocks[0].text==='甲'.repeat(1200);})()`, 'overlap-reversal-restored-exactly');
    // The store commits before the renderer finishes its Apply refresh. As in J-05, wait for the
    // reopened suggestion before closing this browser, so the transition cannot race an active write.
    await waitFor(renderer, `document.querySelector('${overlapCard} [data-mark-state]')?.textContent==='待处理' && document.querySelector('[data-testid="manuscript-editor"] [data-mark-id="${overlapFinding.markId}"]')?.dataset.markStatus==='open'`, 'overlap-reversal-renderer-settled');

    // #1506: 生成统合总结 on the overlap Book, whose summary its fixture leaves 暂缺. The offer row is clicked for real at both
    // sizes; the one summary-only request is the stage's own bytes, so this fixture answers it as it answered the stage
    // (FIXTURE_MISMATCH): the Run reads 暂缺 again, its findings unchanged and the offer back. Completion, the summary's model
    // mark and its travel through export and merge are proven by tests/service/review-synthesis-only.test.ts.
    at('review-synthesis-only');
    await openReviewDestination(renderer, 'synthesis-only-review');
    if (await renderer.evaluate(`document.querySelector('#task-drawer')?.dataset.taskDrawer==='open'`))
      await pointerClick(renderer, waitFor, '[data-task-drawer-control="close"]', 'synthesis-only-close-drawer');
    await waitFor(renderer, `document.querySelector('details.review-synthesis')?.dataset.synthesisState==='missing' && document.querySelector('.review-synthesis-generate [data-review-action="generate-synthesis"]')!==null`, 'synthesis-only-offered');
    const synthesisOnlyBefore = (await renderer.evaluate(`window.ai7.inspectReviewWorkspace()`)).run;
    requireJourney(synthesisOnlyBefore.reviewRunId === overlapReviewed.run.reviewRunId && synthesisOnlyBefore.synthesis?.canGenerate === true &&
      synthesisOnlyBefore.synthesis.summary === null && synthesisOnlyBefore.findings.length === 1, 'synthesis-only-eligible', { synthesis: synthesisOnlyBefore.synthesis?.state });
    const synthesisOnlyRequests = () => {
      const db = new DatabaseSync(resolve(dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
      try {
        const row = db.prepare("SELECT json_extract(summary_json, '$.attempt.category.task.taskIntentId') task FROM review_run_synthesis WHERE review_run_id=?").get(overlapReviewed.run.reviewRunId);
        if (typeof row?.task !== 'string') return { task: null, runs: 0, sent: null, events: [] };
        // The fixture route records no request admission; the Run's own outcome counts every request it made.
        const runs = db.prepare('SELECT count(*) n FROM analysis_run_records WHERE task_intent_id=?').get(row.task).n;
        const outcome = db.prepare('SELECT canonical_json FROM analysis_task_outcomes WHERE task_intent_id=?').get(row.task);
        const stages = typeof outcome?.canonical_json === 'string' ? JSON.parse(outcome.canonical_json).report?.usagePerStage : undefined;
        const sent = stages === undefined || stages === null ? null : Object.values(stages).reduce((sum, stage) => sum + (typeof stage?.requests === 'number' ? stage.requests : 0), 0);
        const events = db.prepare(`SELECT state FROM review_run_category_events WHERE review_run_id=? AND category_id='run-synthesis'
          AND json_extract(canonical_json, '$.synthesisAttempt')=? ORDER BY sequence`).all(overlapReviewed.run.reviewRunId, row.task).map(entry => entry.state);
        return { task: row.task, runs: Number(runs), sent, events };
      } finally { db.close(); }
    };
    requireJourney(synthesisOnlyRequests().task === null, 'synthesis-only-none-before');
    const synthesisOnlyViewport = await renderer.evaluate(`({width: innerWidth, height: innerHeight})`);
    try {
      for (const [width, height, viewport] of [[1280, 800, 'wide'], [1008, 681, 'gate']]) {
        at(`review-synthesis-only-${viewport}`);
        await renderer.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await waitFor(renderer, `innerWidth===${width} && innerHeight===${height}`, `synthesis-only-${viewport}-viewport`);
        await pointerClick(renderer, waitFor, '.review-synthesis-generate details.dispatch-chooser > summary', `synthesis-only-${viewport}-chooser-open`);
        await waitFor(renderer, `document.querySelector('.review-synthesis-generate details.dispatch-chooser')?.open===true`, `synthesis-only-${viewport}-chooser-opened`);
        await assertRenderer(renderer, `(() => {const panel=document.querySelector('.review-synthesis-generate .dispatch-chooser-panel');if(panel.hidden)return true;const r=panel.getBoundingClientRect();return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight;})()`, `synthesis-only-${viewport}-chooser-in-window`);
        await pointerClick(renderer, waitFor, '.review-synthesis-generate details.dispatch-chooser > summary', `synthesis-only-${viewport}-chooser-close`);
        await waitFor(renderer, `document.querySelector('.review-synthesis-generate details.dispatch-chooser')?.open===false`, `synthesis-only-${viewport}-chooser-closed`);
        await assertRenderer(renderer, `(() => {const row=document.querySelector('.review-synthesis-generate'),r=row.getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth&&!/rvf_|blk_|[0-9a-f]{8}-[0-9a-f]{4}-/u.test(row.textContent);})()`, `synthesis-only-${viewport}-row-fits`);
      }
      // This run retained the connection whose credential was removed earlier. Refuse it, then
      // explicitly return to the offline default. Neither refusing nor resetting may create a task.
      const generator = '.review-synthesis-generate';
      await pointerClick(renderer, waitFor, generator + ' [data-review-action="generate-synthesis"]', 'synthesis-only-lost');
      await waitFor(renderer, `document.querySelector('.review-synthesis-generate .task-bar-refusal')?.textContent.includes('现在不能使用')`, 'synthesis-only-refused');
      requireJourney(synthesisOnlyRequests().task === null, 'synthesis-only-lost-no-task');
      await pointerClick(renderer, waitFor, generator + ' details.dispatch-chooser > summary', 'synthesis-only-choose-again');
      const reset = generator + ' .dispatch-chooser-panel > button:not([data-dispatch-reread])';
      await waitFor(renderer, `document.querySelector(${JSON.stringify(reset)})?.textContent==='恢复默认'`, 'synthesis-only-reset-visible');
      await pointerClick(renderer, waitFor, reset, 'synthesis-only-reset');
      await waitFor(renderer, `document.querySelector('.review-synthesis-generate .task-bar-refusal')?.textContent===''`, 'synthesis-only-reset-ready');
      await pointerClick(renderer, waitFor, generator + ' details.dispatch-chooser > summary', 'synthesis-only-close-reset');
      requireJourney(synthesisOnlyRequests().task === null, 'synthesis-only-reset-no-task');
      // The one request, at the gate size the hosted runner uses.
      await pointerClick(renderer, waitFor, '.review-synthesis-generate [data-review-action="generate-synthesis"]', 'synthesis-only-generate');
      await waitFor(renderer, `(() => {const state=document.querySelector('details.review-synthesis')?.dataset.synthesisState;return state==='missing' && document.querySelector('.review-synthesis-generate [data-review-action="generate-synthesis"]')?.disabled===false;})()`, 'synthesis-only-settled', 120_000);
      await waitFor(renderer, `(async () => (await window.ai7.inspectReviewWorkspace()).run?.state==='settled')()`, 'synthesis-only-run-settled', 60_000);
    } finally {
      await renderer.send('Emulation.clearDeviceMetricsOverride');
      await waitFor(renderer, `innerWidth===${synthesisOnlyViewport.width} && innerHeight===${synthesisOnlyViewport.height}`, 'synthesis-only-native-viewport');
    }
    const synthesisOnlySent = synthesisOnlyRequests();
    const synthesisOnlyAfter = (await renderer.evaluate(`window.ai7.inspectReviewWorkspace()`)).run;
    requireJourney(synthesisOnlySent.task !== null && synthesisOnlySent.runs === 1 && synthesisOnlySent.sent === 1 &&
      synthesisOnlySent.events.filter(state => state === 'dispatched').length === 1 && ['materialized', 'failed'].includes(synthesisOnlySent.events.at(-1)),
      `synthesis-only-sent-once-${synthesisOnlySent.runs}-${synthesisOnlySent.sent??'none'}-${synthesisOnlySent.events.length}-${synthesisOnlyBefore.synthesis.runChoice?'chosen':'default'}-${await renderer.evaluate(`(() => {const t=document.querySelector('.review-synthesis-generate .task-bar-refusal')?.textContent;return !t?'clear':t.includes('现在不能使用')?'lost':'blocked'})()`)}`, synthesisOnlySent);
    requireJourney(synthesisOnlyAfter.synthesis?.state === 'missing' && synthesisOnlyAfter.synthesis.canGenerate === true && synthesisOnlyAfter.state === 'settled' &&
      JSON.stringify(synthesisOnlyAfter.findings) === JSON.stringify(synthesisOnlyBefore.findings), 'synthesis-only-findings-unchanged', { synthesis: synthesisOnlyAfter.synthesis?.state, state: synthesisOnlyAfter.state });

    at('review-report-docx-one-step');
    // Issue #1430: 导出审阅报告（DOCX） in 审阅's header is one click — the Book's report is recorded, this launch's Save
    // answer is the destination, the file is written and the toast names where. The runner opens the DOCX: the title block,
    // the four parts, the statistics table and the one finding's banner above its four-row table.
    await openReviewDestination(renderer, 'docx-report-review');
    await pointerClick(renderer, waitFor, '.review-header-export > summary', 'docx-report-menu');
    await pointerClick(renderer, waitFor, '.review-header-export [data-review-action="export-docx-report"]', 'docx-report-export');
    await waitFor(renderer, `Array.from(document.querySelectorAll('[data-toast]')).some((toast)=>toast.textContent.includes(${JSON.stringify(`审阅报告已导出至 ${bookReportExportPath}`)}))`, 'docx-report-exported-toast', 60_000);
    const bookReportXml = strFromU8(unzipSync(await readFile(bookReportExportPath))['word/document.xml']);
    const bookReportTables = bookReportXml.match(/<w:tbl>.*?<\/w:tbl>/gsu) ?? [];
    requireJourney(bookReportXml.includes('审阅报告</w:t>') && ['一、审阅说明', '二、问题统计', '三、建议优先处理的重点问题', '四、逐项问题清单'].every((part) => bookReportXml.includes(`>${part}</w:t>`)) &&
      bookReportTables.length === 2 && bookReportTables[0].includes('w:fill="DCE6F1"') && bookReportTables[0].includes('>合计</w:t>') &&
      bookReportXml.match(/w:fill="F7F7F7"/gu)?.length === 1 && bookReportXml.includes('<w:color w:val="2E86C1"/>') && bookReportTables[1].match(/<w:tr>/gu)?.length === 4,
    'docx-report-file-reads-as-the-published-report', { bytes: bookReportXml.length, tables: bookReportTables.length });

    // #1770 C2: 审阅卡片的反馈 on the overlap Book's own synthetic words (e2e/finding-feedback.mjs says what is real and what is seeded).
    const feedback = findingFeedbackJourney({ requireJourney, waitFor, assertRenderer, pressTab, page: () => renderer,
      close: async () => { await closeOwnedBrowser(); cancellation.throwIfRequested(); }, launch: async () => { await launchForCleanup(); },
      openReview: openReviewDestination, action: reviewAction },
    { dataRoot, runRoot, codeRoot: ROOT, bookId: overlapBook.bookId, authoredPassage: 'Ａ　Ｂ', textWith: (passage) => `开头👩‍💻${passage}结尾`,
      alsoSeed: () => comparison.seed(dataRoot, runRoot, ROOT, 'Ａ　Ｂ') });
    // #1937: 换模型试读 on the same finding, its real refusal before the seeded record and the two results after it.
    const comparison = modelComparisonJourney({ requireJourney, waitFor, page: () => renderer }, feedback.shown);
    at('finding-feedback-review');
    await feedback.review();
    at('finding-feedback-refused-send');
    await feedback.refusedSend();
    at('model-comparison-refused');
    await comparison.refused();
    at('finding-feedback-seed');
    await feedback.seed();
    at('finding-feedback-history');
    await feedback.history();
    at('model-comparison-result');
    await comparison.result();
    at('finding-feedback-remember');
    await feedback.remember();
    at('finding-feedback-restart');
    await feedback.restart();
    at('finding-feedback-themes');
    await feedback.themes();
    at('finding-feedback-stale');
    await feedback.stale();
    at('finding-feedback-apply');
    await feedback.apply();
    at('finding-feedback-undone');
    await feedback.undone();

    // ---- 事实核查 at its Evidence Assurance Levels (Issue #901; FACT, EVID, EASSURE, FREV, CORR) ----
    // Synchronized delta with Issue #901: a fresh, unedited sample1 Book on the provider-free `sample1-factual-verified` fixture,
    // which answers contract /2 at 标准核查 and layers v1's own answers beneath it. The deterministic route fetches nothing, so
    // every relation the fixture states stays 候选来源 · 尚未核对 and no result can be 证据支持 or 疑似错误 here; checked
    // evidence, 严格核查's independence gate, the offline downgrade and Apply/reversal of a Correction Proposal are proven over
    // the real store on a socket-free transport by tests/service/factual-verification.test.ts.
    at('factual-level-plan');
    await closeOwnedBrowser();
    cancellation.throwIfRequested();
    modelAdapterIdentity = FACTUAL_FIXTURE_IDENTITY;
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'factual-launch-ready');
    const factualBook = await importSample1(renderer, cancellation, true);
    at('factual-level-plan');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'factual-return-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'factual-library');
    await assertRenderer(renderer, `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(factualBook.bookId)}]'); if(!(button instanceof HTMLButtonElement))return false; button.click(); return true; })()`, 'factual-open-book');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(factualBook.bookId)}]')`, 'factual-manuscript-ready');
    await openReviewDestination(renderer, 'factual-review-destination');
    await reviewAction(renderer, '[data-review-action="new-review"]', 'factual-review-new');
    await waitFor(renderer, `document.querySelector('dialog.review-sheet')?.open===true`, 'factual-sheet-open');
    await assertRenderer(renderer, `(() => { const sheet=document.querySelector('dialog.review-sheet'); for(const value of Array.from(sheet.querySelectorAll('input[name="review-category"]:checked'), input=>input.value))sheet.querySelector('input[name="review-category"][value="'+value+'"]').click(); const box=sheet.querySelector('input[name="review-category"][value="factual-review"]'); if(!(box instanceof HTMLInputElement)||box.disabled||box.checked)return false; box.click(); const whole=sheet.querySelector('input[name="review-scope"][value="whole"]'); if(!(whole instanceof HTMLInputElement)||whole.disabled)return false; whole.click(); const prepare=sheet.querySelector('[data-review-action="prepare"]'); if(!(prepare instanceof HTMLButtonElement)||prepare.disabled)return false; prepare.click(); return true; })()`, 'factual-prepare-start');
    try {
      for (const [width,height] of [[1280,800],[1008,681]]) {
        await renderer.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
        // The level is remembered from the last 先看计划 or 开始审阅 with 事实核查 (Issue #1679). No factual start or plan precedes this sheet
        // in this profile, so it opens at 标准核查; the loop below ends there too, so the second size opens at it as well.
        await assertRenderer(renderer, `(() => {const select=document.querySelector('dialog.review-sheet select[data-review-field="evidenceAssuranceLevel"]');if(!select||select.disabled||select.value!=='standard')return false;select.scrollIntoView({block:'nearest'});const focus=select.nextElementSibling?.matches('.ui-select-trigger')?select.nextElementSibling:select;focus.focus();return document.activeElement===focus && Array.from(select.options).map(option=>option.value).join('|')==='quick|standard|strict';})()`, `factual-selector-${width}`);
        for(const level of ['strict','quick','standard']) {
          await assertRenderer(renderer, `(() => {const select=document.querySelector('dialog.review-sheet select[data-review-field="evidenceAssuranceLevel"]');select.value=${JSON.stringify(level)};select.dispatchEvent(new Event('change',{bubbles:true}));return select.value===${JSON.stringify(level)} && !!document.querySelector('.review-evidence-assurance .field-note')?.textContent;})()`, `factual-level-${level}-${width}`);
        }
        requireJourney(await renderer.evaluate(`window.ai7.inspectReviewWorkspace().then(page=>page.run===null)`), 'factual-level-selection-not-prepared');
      }
    } finally { await renderer.send('Emulation.clearDeviceMetricsOverride'); }
    // Strict and quick choices enter the first frozen plan, without executing a different fixture contract.
    // Their full ordinary-production execution is covered by the real-store captured-transport tests.
    await writeFile(connectivityPath,'offline');
    const reopenFactualSheet = async (name, rememberedLevel) => {
      await closeOwnedBrowser(); await launchForCleanup();
      await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, `${name}-landing`);
      await renderer.evaluate(`document.querySelector('button[data-book-id="${factualBook.bookId}"]').click()`);
      await waitFor(renderer, `document.querySelector('.editor-shell')`, `${name}-book`);
      await openReviewDestination(renderer, `${name}-review`);
      await reviewAction(renderer,'[data-review-action="new-review"]',`${name}-new`);
      await waitFor(renderer, `document.querySelector('dialog.review-sheet')?.open===true`, `${name}-sheet`);
      await assertRenderer(renderer, `(() => {const sheet=document.querySelector('dialog.review-sheet');for(const box of sheet.querySelectorAll('input[name="review-category"]'))if(box.checked!==(box.value==='factual-review')&&!box.disabled)box.click();sheet.querySelector('input[name="review-scope"][value="whole"]').click();return true;})()`, `${name}-category`);
      // After a restart the sheet opens at the level the editor last planned or started with, never at the default (Issue #1679).
      await assertRenderer(renderer, `document.querySelector('dialog.review-sheet select[data-review-field="evidenceAssuranceLevel"]')?.value===${JSON.stringify(rememberedLevel)}`, `${name}-remembered-level`);
    };
    // 先看计划 at 标准核查 was the last press before this restart.
    await reopenFactualSheet('factual-level-offline', 'standard');
    for(const level of ['strict','quick']) {
      await assertRenderer(renderer, `(() => {const select=document.querySelector('dialog.review-sheet [data-review-field="evidenceAssuranceLevel"]');select.value=${JSON.stringify(level)};select.dispatchEvent(new Event('change',{bubbles:true}));return select.value===${JSON.stringify(level)};})()`, `factual-freeze-${level}`);
      const queuedId=await launchReviewFromSheet(renderer,waitFor);
      const queuedPlan=await renderer.evaluate(`window.ai7.inspectTaskPlan({kind:'review-run',ref:${JSON.stringify(queuedId)}})`);
      requireJourney(queuedPlan.edit.assurance?.level===level && queuedPlan.state.key==='waiting', `factual-first-plan-${level}`);
      await reviewAction(renderer,'#task-drawer [data-task-drawer-control="cancel-wait"]',`factual-cancel-${level}`);
      const cancelled=await drawerShowing(renderer,queuedId,'stopped',`factual-cancelled-${level}`);
      requireJourney(cancelled.pill==='已取消' && cancelled.bar.status==='已取消', `factual-cancelled-label-${level}`, cancelled.bar);
      await reviewAction(renderer,'#task-drawer [data-task-drawer-control="close"]',`factual-close-${level}`);
      await waitFor(renderer, `document.querySelector('.review-workspace-card')?.dataset.reviewState==='cancelled'`, `factual-card-cancelled-${level}`);
      await reviewAction(renderer,'[data-review-action="new-review"]',`factual-new-after-${level}`);
      await waitFor(renderer, `document.querySelector('dialog.review-sheet')?.open===true`, `factual-next-sheet-${level}`);
    }
    await writeFile(connectivityPath,'online');
    // The last start before this restart was at 快速整理, and the sheet shows it; the editor then chooses 标准核查 with the pointer, so this plan
    // is the standard one and the recorded factual answer it consumes is unchanged.
    await reopenFactualSheet('factual-standard-start', 'quick');
    await pressReviewControl(renderer, waitFor, LEVEL_TRIGGER, 'factual-standard-start-level-open', '.sheet-body', { wheel: true });
    const standardIndex = await renderer.evaluate(`Array.from(document.querySelector('dialog.review-sheet select[data-review-field="evidenceAssuranceLevel"]').options).findIndex(option=>option.value==='standard')`);
    await pressReviewControl(renderer, waitFor, `${LEVEL_TRIGGER} ~ .ui-select-popover .ui-select-option[data-index="${standardIndex}"]`, 'factual-standard-start-level-choose', '.ui-select-options', { wheel: true });
    await waitFor(renderer, `document.querySelector('dialog.review-sheet select[data-review-field="evidenceAssuranceLevel"]').value==='standard'`, 'factual-standard-start-level-current');
    await launchReviewFromSheet(renderer, waitFor);
    const factualPrepared = (await renderer.evaluate(`window.ai7.inspectReviewWorkspace()`))?.run;
    await waitFor(renderer, `document.querySelector('.review-workspace-card')?.dataset.reviewState==='settled'`, 'factual-settled', 180_000);
    cancellation.throwIfRequested();

    at('factual-evidence-workspace');
    // The Fact-check Lens inside 事实核查's group: the three states in their own columns, the level the Run executed, over the
    // service's cursor; no result here is 证据支持 or 疑似错误, because nothing was checked (FACT-004, FACT-005, FACT-007).
    await waitFor(renderer, `document.querySelectorAll('section.review-group[data-review-category="factual-review"] .fact-lens .fact-lens-row').length > 0`, 'factual-lens');
    const lens = await renderer.evaluate(`window.ai7.inspectFactualVerification({ bookId: ${JSON.stringify(factualBook.bookId)}, reviewRunId: ${JSON.stringify(factualPrepared.reviewRunId)}, after: null, chapterBlockId: null, outcome: null, severity: null, sourceCondition: null, actionNeed: null })`);
    const sourced = (lens?.results ?? []).find((result) => result.sourceCounts.candidates === 3);
    requireJourney(lens?.total > 0 && lens.results.every((result) => result.level === 'standard' && result.states.referenceIntegrity === 'verified' &&
      ['待核查', '证据不足'].includes(result.states.factualVerification) && result.policyPin.document === 'docs/policies/factual-verification-policy.md') &&
      sourced?.states.factualVerification === '证据不足' && sourced.sourceCounts.checked === 0 && lens.run?.plannedLevel === 'standard' && lens.run.disclosure === null,
    'factual-lens-results', { total: lens?.total, counts: lens?.counts });
    await assertRenderer(renderer, `(() => { const row=document.querySelector('.fact-lens-row[data-fact-result-id=${JSON.stringify(sourced.resultId)}]'); return row?.dataset.outcome==='证据不足' && row.querySelector('article.fact-card')?.dataset.factCard==='collapsed' && JSON.stringify(Array.from(row.querySelectorAll('[data-state-term]')).map((cell)=>[cell.dataset.stateTerm,cell.textContent]))===JSON.stringify([['事实核查','证据不足']]); })()`, 'factual-lens-columns');
    await assertRenderer(renderer, `(() => { const group=document.querySelector('section.review-group[data-review-category="factual-review"]'); const rows=Array.from(group.querySelectorAll('.fact-lens-row')); return rows.length>0 && group.querySelectorAll(':scope > details.review-category-fold > article.review-finding').length===0 && rows.every(row=>row.querySelectorAll('.review-finding-quote').length===1); })()`, 'factual-results-not-duplicated');
    at('factual-card-evidence');
    // Synchronized delta with Issue #1174 (ADR 0095 §5): the finding's card lists the sources the Evidence Workspace holds for its
    // result, none excluded here — each with its note and, for a web source, its address; a candidate is never quoted. Its mark
    // card on the manuscript lists the same rows.
    const attached = await renderer.evaluate(`window.ai7.inspectEvidenceWorkspace({ bookId: ${JSON.stringify(factualBook.bookId)}, resultId: ${JSON.stringify(sourced.resultId)}, sourcesAfter: null })`);
    const expectedEvidence = JSON.stringify((attached?.sources ?? []).filter((source) => source.excluded !== true)
      .map((source) => [`${source.checkLabel} · ${source.relation}`, source.sourceKind === 'web' ? source.sourceRef : null, false]));
    requireJourney(attached?.sources?.length === 3 && UUID_PATTERN.test(sourced.markId ?? ''), 'factual-card-evidence-sources', attached?.sources);
    // Issue #1641: 在浏览器中打开 hands exactly the address the service recorded for a card to the opener — the record file stands
    // in for the system browser — and answers its host; a source no record holds, by either identity, opens nothing.
    const webCard = attached.sources.find((source) => source.sourceKind === 'web');
    const openSource = (input) => renderer.evaluate(`window.ai7.openSourceInBrowser(${JSON.stringify(input)}).then((result)=>({ok:true,result}),(error)=>({ok:false,code:error?.code}))`);
    const recordBefore = await browserRecord();
    const opened = await openSource({ bookId: factualBook.bookId, resultId: sourced.resultId, cardId: webCard?.cardId });
    requireJourney(opened?.ok === true && opened.result.host === new URL(webCard.sourceRef).host && await browserRecord() === `${recordBefore}${webCard.sourceRef}
`,
      'source-open-in-browser', { opened });
    const unknownCard = await openSource({ bookId: factualBook.bookId, resultId: sourced.resultId, cardId: `src_${'0'.repeat(20)}` });
    const unknownEvidence = await openSource({ bookId: factualBook.bookId, evidenceId: '00000000-0000-4000-8000-000000000000' });
    requireJourney(unknownCard?.code === 'FACTUAL_VERIFICATION_SOURCE_NOT_FOUND' && unknownEvidence?.code === 'RESEARCH_EVIDENCE_NOT_FOUND' &&
      await browserRecord() === `${recordBefore}${webCard.sourceRef}
`, 'source-open-in-browser-unknown-refused', { unknownCard, unknownEvidence });
    const evidenceRows = (root) => `(() => { const list=${root}?.querySelector('.finding-evidence'); return list ? JSON.stringify(Array.from(list.querySelectorAll('li.finding-evidence-source')).map((item)=>[item.querySelector('.finding-evidence-note')?.textContent ?? '', item.querySelector('.finding-evidence-url')?.textContent ?? null, item.querySelector('.finding-evidence-snippet')!==null])) : null; })()`;
    const factualCard = `document.querySelector('article.review-finding[data-finding-id="${sourced.reviewFindingId}"]')`;
    // Issue #1683 item 11: collapsed, the fact card lists no source; its rows live in 为这句核对的来源 once it is expanded.
    await waitFor(renderer, `${factualCard}?.dataset.factCard==='collapsed' && ${factualCard}.querySelector('.finding-evidence')===null`, 'factual-card-evidence', 30_000);
    // The ordinary successful fixture belongs to the fact lens. Retention without a verification result is exercised
    // separately at retained-finding-sources, through the real retained-before-verification write ordering.
    await assertRenderer(renderer, `!!${factualCard}?.closest('.fact-lens')`, 'factual-source-list-fixture-in-fact-lens');
    await reviewAction(renderer, `article.review-finding[data-finding-id="${sourced.reviewFindingId}"] [data-review-action="go-to-text"]`, 'factual-card-go-to-text');
    await openMarkMore(renderer, sourced.markId, 'factual-mark-card-more');
    await waitFor(renderer, `${evidenceRows(`document.querySelector('[data-mark-card="${sourced.markId}"]')`)}===${JSON.stringify(expectedEvidence)}`, 'factual-mark-card-evidence', 30_000);
    // The 批注栏 card keeps its list and gains each web source's 复制链接 and 在浏览器中打开 · <域名> (Issue #1683 item 12.1).
    const expectedControls = JSON.stringify((attached?.sources ?? []).filter((source) => source.excluded !== true)
      .map((source) => source.sourceKind === 'web' ? [true, `在浏览器中打开 · ${new URL(source.sourceRef).host}`] : [false, null]));
    await assertRenderer(renderer, `JSON.stringify(Array.from(document.querySelectorAll('[data-mark-card="${sourced.markId}"] li.finding-evidence-source'), (item)=>[item.querySelector('[data-source-action="copy-link"]')!==null, item.querySelector('[data-source-action="open-in-browser"]')?.textContent ?? null]))===${JSON.stringify(expectedControls)}`, 'factual-mark-card-source-controls');
    await openReviewDestination(renderer, 'factual-card-evidence-back');
    await waitFor(renderer, `document.querySelectorAll('section.review-group[data-review-category="factual-review"] .fact-lens .fact-lens-row').length > 0`, 'factual-card-evidence-lens', 60_000);

    at('factual-card-ordinary');
    // Issue #1683 item 12.2, in ordinary mode and before any decision: the collapsed card is one badge with its place, the wording in
    // two lines at most, one sentence and its row of controls, all in the window; 展开 shows 结论 → 来源 → 你的决定, and exactly one
    // element frames a source row — the card. Every rectangle is read from this window's own innerWidth / innerHeight.
    await setDeveloperMode(renderer, waitFor, false, 'factual-card-ordinary-mode', pressInWindow);
    await sidebarNavigate(renderer, SIDEBAR.section('review'), 'factual-card-ordinary-review');
    const factRow = `.fact-lens-row[data-fact-result-id=${JSON.stringify(sourced.resultId)}]`;
    const factToggle = `${factRow} [data-fact-action="fact-workspace"]`;
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${factRow} article.fact-card`)})?.dataset.factCard==='collapsed'`, 'factual-card-ordinary-lens', 60_000);
    await wheelIntoWindow(renderer, `${factRow} article.fact-card`, 'factual-card-ordinary-card');
    const collapsed = await renderer.evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{const card=document.querySelector(${JSON.stringify(`${factRow} article.fact-card`)});
      const box=(node)=>node.getBoundingClientRect(),style=getComputedStyle(card),px=(value)=>parseFloat(value)||0,line=(node)=>{const s=getComputedStyle(node);return px(s.lineHeight)||px(s.fontSize)*1.5;};
      const quote=card.querySelector(':scope > .review-finding-quote'),q=getComputedStyle(quote),sentence=card.querySelector('.fact-card-sentence');
      const parts=['.fact-card-head .fact-card-badge',':scope > .review-finding-quote','.fact-card-sentence','[data-fact-action="fact-workspace"]',
        '.fact-card-actions [data-review-action="go-to-text"]','.fact-card-actions [data-review-action="ignore-now"]',
        '.fact-card-actions [data-review-action="keep-usage"]'].map(selector=>(${measureControl})(card.querySelector(selector))?.inside);
      const vertical=(s)=>px(s.paddingTop)+px(s.paddingBottom)+px(s.borderTopWidth)+px(s.borderBottomWidth);
      const bound=vertical(style)+box(card.querySelector('.fact-card-head')).height+2*line(quote)+vertical(q)+px(q.marginTop)+px(q.marginBottom)+line(sentence)+box(card.querySelector('.fact-card-actions')).height+3*px(style.rowGap)+2;
      resolve({width:innerWidth,height:innerHeight,parts,card:box(card).height,bound,quote:box(quote).height,quoteBound:2*line(quote)+vertical(q)+1,
        address:card.textContent.includes(${JSON.stringify(sourced.quote)}) && !card.textContent.includes('http://') && !card.textContent.includes('https://'),badges:card.querySelectorAll('[data-state-term]').length,
        buttons:Array.from(card.querySelectorAll('button'),(button)=>button.textContent)});})))`);
    requireJourney(collapsed.parts.every(Boolean) && collapsed.card <= collapsed.bound && collapsed.quote <= collapsed.quoteBound && collapsed.address && collapsed.badges === 1 &&
      JSON.stringify(collapsed.buttons) === JSON.stringify(['展开', '回到原文', '忽略', '保留用法']), 'factual-card-ordinary-collapsed', collapsed);
    // The Task Drawer beside or over the card: docked, 展开 stays topmost; overlaid, closing it by pointer gives the card its place back.
    await pressInWindow(renderer, '.review-run-heading > [data-review-action="view-plan"]', 'factual-card-ordinary-open-drawer');
    await waitFor(renderer, `(async () => {const drawer=document.querySelector('#task-drawer');if(drawer?.dataset.taskDrawer!=='open')return false;const before=drawer.getBoundingClientRect().left;await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
      const padding=parseFloat(getComputedStyle(document.body).paddingRight),target=innerWidth>=1120?drawer.getBoundingClientRect().width:0;return Math.abs(before-drawer.getBoundingClientRect().left)<.1&&Math.abs(padding-target)<1;})()`, 'factual-card-ordinary-drawer-settled');
    const docked = await renderer.evaluate(`innerWidth>=1120`);
    // Docked, the card keeps its 展开 topmost beside the drawer; overlaid, the drawer moves nothing, so closing it gives the card its place back.
    const covered = docked ? await wheelIntoWindow(renderer, factToggle, 'factual-card-ordinary-docked-expand') : await renderer.evaluate(controlInWindow(factToggle));
    await pressInWindow(renderer, '#task-drawer [data-task-drawer-control="close"]', 'factual-card-ordinary-close-drawer');
    await waitFor(renderer, `(async () => {if(document.querySelector('#task-drawer')?.dataset.taskDrawer==='open')return false;const before=parseFloat(getComputedStyle(document.body).paddingRight);await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);return before===0&&parseFloat(getComputedStyle(document.body).paddingRight)===0;})()`, 'factual-card-ordinary-drawer-closed');
    const uncovered = await renderer.evaluate(controlInWindow(factToggle));
    requireJourney(docked ? covered?.inside === true : Math.abs(uncovered.top - covered.top) < 1 && Math.abs(uncovered.left - covered.left) < 1, `factual-card-ordinary-drawer-${docked ? 'docked' : 'overlay'}`, { covered, uncovered });
    await pressInWindow(renderer, factToggle, 'factual-card-ordinary-expand');
    const workspaceInRow = `${factRow} .evidence-workspace`;
    await waitFor(renderer, `document.querySelectorAll(${JSON.stringify(`${workspaceInRow} .evidence-card`)}).length===3 && document.querySelector(${JSON.stringify(factToggle)})?.getAttribute('aria-expanded')==='true'`, 'factual-card-ordinary-expanded');
    const expanded = await renderer.evaluate(`(() => {const card=document.querySelector(${JSON.stringify(`${factRow} article.fact-card`)}),sections=Array.from(card.querySelectorAll('[data-fact-section]'));
      return {order:sections.map((node)=>node.dataset.factSection),headings:sections.map((node)=>node.querySelector('.fact-section-heading')?.textContent??''),tops:sections.map((node)=>node.getBoundingClientRect().top),
        frames:Array.from(card.querySelectorAll('.evidence-card'),${SOURCE_ROW_FRAMES}),address:${JSON.stringify(attached.sources.map((source) => source.sourceRef))}.some((ref)=>card.textContent.includes(ref))};})()`);
    requireJourney(JSON.stringify(expanded.order) === JSON.stringify(['conclusion', 'sources', 'decision']) && JSON.stringify(expanded.headings) === JSON.stringify(['结论', '为这句核对的来源', '你的决定']) &&
      expanded.tops[0] < expanded.tops[1] && expanded.tops[1] < expanded.tops[2] && expanded.frames.length === 3 &&
      expanded.frames.every(({ row, ancestors }) => !row && ancestors.length === 1 && ancestors[0].split(/\s+/u).includes('fact-card')) &&
      !expanded.address, 'factual-card-ordinary-expanded-order', expanded);
    cancellation.throwIfRequested();

    at('factual-card-source-open');
    // 0.7.9 wording follow-up (#1616): in ordinary mode the open fact card names what it goes by as 事实核查规则, never 契约.
    await assertRenderer(renderer, `(() => { const text=document.querySelector('[data-screen="book-review"]')?.innerText??''; return document.documentElement.dataset.technicalLayerVisible==='false' && text.includes('依据：事实核查规则 · 断言列举与引文定位') && !text.includes('依据：事实核查契约'); })()`, 'factual-card-basis-words');
    // Issue #1683 item 12.1: 在浏览器中打开 on the web source's row by a real pointer press hands exactly the recorded address to the
    // opener — the record file stands in for the system browser — once per press sequence, even for two presses before the answer;
    // 复制链接 puts exactly that address on the clipboard. The label's host is the address's own.
    const webRow = `${workspaceInRow} .evidence-card[data-card-id=${JSON.stringify(webCard.cardId)}]`;
    const openControl = `${webRow} [data-source-action="open-in-browser"]`;
    requireJourney(await renderer.evaluate(`document.querySelector(${JSON.stringify(openControl)})?.textContent`) === `在浏览器中打开 · ${new URL(webCard.sourceRef).host}`, 'factual-card-source-open-label');
    const pressedBefore = await browserRecord();
    await pressInWindow(renderer, openControl, 'factual-card-source-open-press');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(openControl)})?.disabled===false && document.querySelector(${JSON.stringify(`${webRow} .source-link-status`)})?.textContent==='已在浏览器中打开。'`, 'factual-card-source-opened');
    requireJourney(await browserRecord() === `${pressedBefore}${webCard.sourceRef}\n`, 'factual-card-source-open-record');
    const twiceBefore = await browserRecord();
    const twice = await wheelIntoWindow(renderer, openControl, 'factual-card-source-open-twice');
    requireJourney(twice.inside === true, 'factual-card-source-open-twice-in-window');
    const point = { x: twice.x, y: twice.y, button: 'left' };
    await Promise.all([
      renderer.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, buttons: 1, clickCount: 1 }),
      renderer.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, buttons: 0, clickCount: 1 }),
      renderer.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, buttons: 1, clickCount: 2 }),
      renderer.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, buttons: 0, clickCount: 2 }),
    ]);
    await waitFor(renderer, `document.querySelector(${JSON.stringify(openControl)})?.disabled===false`, 'factual-card-source-open-twice-answered');
    requireJourney(await browserRecord() === `${twiceBefore}${webCard.sourceRef}\n`, 'factual-card-source-open-twice-once');
    await renderer.evaluate(`(() => {window.__j04Copied=[];window.__j04CopyListener=(event)=>{const field=event.target;window.__j04Copied.push(field instanceof HTMLTextAreaElement?field.value.slice(field.selectionStart,field.selectionEnd):String(getSelection()));};document.addEventListener('copy',window.__j04CopyListener,true);})()`);
    try {
      await pressInWindow(renderer, `${webRow} [data-source-action="copy-link"]`, 'factual-card-source-copy');
      await waitFor(renderer, `document.querySelector(${JSON.stringify(`${webRow} .source-link-status`)})?.textContent==='已复制链接。'`, 'factual-card-source-copied');
      requireJourney(JSON.stringify(await renderer.evaluate(`window.__j04Copied`)) === JSON.stringify([webCard.sourceRef]), 'factual-card-source-copy-text');
    } finally { await renderer.evaluate(`document.removeEventListener('copy',window.__j04CopyListener,true)`); }
    at('factual-native-web-none');
    await checkNoNativeWeb({ renderer, waitFor, assertRenderer, requireJourney }, { bookId: factualBook.bookId, reviewRunId: factualPrepared.reviewRunId, result: sourced }, browserRecord);
    at('native-web-suggestions-ui');
    await checkSuggestionsStrip({ renderer, waitFor, requireJourney }, { codeRoot: ROOT, bookId: factualBook.bookId }, browserRecord);
    await setDeveloperMode(renderer, waitFor, true, 'factual-card-developer-mode', pressInWindow);
    await sidebarNavigate(renderer, SIDEBAR.section('review'), 'factual-card-developer-review');
    await waitFor(renderer, `document.querySelectorAll('section.review-group[data-review-category="factual-review"] .fact-lens .fact-lens-row').length > 0`, 'factual-card-developer-lens', 60_000);
    cancellation.throwIfRequested();
    at('factual-evidence-workspace');
    await reviewAction(renderer, `.fact-lens-row[data-fact-result-id=${JSON.stringify(sourced.resultId)}] [data-fact-action="fact-workspace"]`, 'factual-workspace-open');
    await waitFor(renderer, `(() => { const row=document.querySelector('.fact-lens-row[data-fact-result-id=${JSON.stringify(sourced.resultId)}]'); return row.querySelector('.evidence-workspace')!==null && row.querySelector('.finding-evidence')===null; })()`, 'factual-evidence-not-duplicated');
    const workspaceSelector = `.evidence-workspace[data-result-id=${JSON.stringify(sourced.resultId)}]`;
    await waitFor(renderer, `document.querySelectorAll('${workspaceSelector} .evidence-card').length===3`, 'factual-workspace-cards');
    // Candidates only: never quoted, never counted, each check a discrete state; the summary labelled 非证据 (EVID-003/004/010).
    await assertRenderer(renderer, `(() => { const ws=document.querySelector(${JSON.stringify(workspaceSelector)}); const cards=Array.from(ws.querySelectorAll('.evidence-card')); return cards.every((card)=>card.dataset.checkState==='candidate' && card.querySelector('.evidence-excerpt')===null && card.querySelector('.evidence-card-check')?.textContent===' · 候选来源 · 尚未核对 · '+card.dataset.relation) && JSON.stringify(cards.map((card)=>card.dataset.relation))===JSON.stringify(['支持','反驳','仅提供背景']) && ws.querySelector('.evidence-sources > .evidence-summary:last-child')?.dataset.label==='非证据' && ws.querySelector('.evidence-summary h6')?.textContent==='AI7 小结 · 非证据' && ws.querySelector('.evidence-quote')?.textContent===${JSON.stringify(sourced.quote)} && ws.querySelector('.evidence-matrix')===null; })()`, 'factual-workspace-candidates');
    // Two cards pinned make the comparison; reading and comparing write nothing (EVID-006, EVID-012).
    for (const index of [0, 1]) {
      await assertRenderer(renderer, `(() => { const pin=document.querySelectorAll('${workspaceSelector} [data-evidence-pin]')[${index}]; if(!(pin instanceof HTMLInputElement)||pin.disabled)return false; pin.click(); return true; })()`, `factual-pin-${index}`);
    }
    await waitFor(renderer, `document.querySelector('${workspaceSelector} .evidence-matrix')?.dataset.pinnedCount==='2' && document.querySelectorAll('${workspaceSelector} .evidence-matrix-table tr:first-child th').length===3`, 'factual-matrix');
    const lensAgain = await renderer.evaluate(`window.ai7.inspectFactualVerification({ bookId: ${JSON.stringify(factualBook.bookId)}, reviewRunId: ${JSON.stringify(factualPrepared.reviewRunId)}, after: null, chapterBlockId: null, outcome: null, severity: null, sourceCondition: null, actionNeed: null })`);
    requireJourney(JSON.stringify(lensAgain?.results) === JSON.stringify(lens.results), 'factual-workspace-no-mutation');
    cancellation.throwIfRequested();

    at('factual-review-decision');
    // One decision row under 你的决定 (Issue #1683 item 10): 采纳结论 and 要补充证据 direct, the other three under ⋯, none preselected
    // and no separate 记录 button; 维持未决 from ⋯ with one reason taken as suggested in 写理由 is recorded once, bound to the version
    // read (FREV-004, FREV-005, FREV-006, FREV-009). Every named control is pressed by a real pointer once it is in the window.
    await assertRenderer(renderer, `(() => { const row=document.querySelector('${workspaceSelector} .evidence-decision-row'); const choices=Array.from(row?.querySelectorAll('[data-decision-choice]') ?? []); return JSON.stringify(choices.map((choice)=>[choice.dataset.decisionChoice, choice.closest('.evidence-decision-more')!==null]))===JSON.stringify([['accept',false],['request-evidence',false],['decline',true],['keep-pending',true],['own-words',true]]) && document.querySelector('${workspaceSelector} [data-evidence-action="record-decision"]')===null; })()`, 'factual-decision-unselected');
    await pressInWindow(renderer, `${workspaceSelector} .evidence-decision-reasons-fold > summary`, 'factual-reason-fold');
    await waitFor(renderer, `document.querySelector('${workspaceSelector} .evidence-decision-reasons-fold')?.open===true`, 'factual-reason-fold-open');
    await pressInWindow(renderer, `${workspaceSelector} [data-evidence-action="reason-suggestion"]`, 'factual-reason-suggestion');
    await waitFor(renderer, `document.querySelector('${workspaceSelector} [data-evidence-action="reason-suggestion"][aria-pressed="true"]') !== null`, 'factual-reason-selected');
    await pressInWindow(renderer, `${workspaceSelector} .evidence-decision-more > summary`, 'factual-decision-more');
    await waitFor(renderer, `document.querySelector('${workspaceSelector} .evidence-decision-more')?.open===true`, 'factual-decision-more-open');
    // Recording a decision reads 审阅 again and draws its whole card anew. 准备更正提案 must stand where it stood when the decision
    // showed as recorded: the watcher reads its top at that moment and again once the card has been replaced.
    const prepareSelector = `${workspaceSelector} .evidence-decision-row [data-evidence-action="prepare-correction"]`;
    await renderer.evaluate(`(() => { const seen = { card: null, top: null, repainted: false }; globalThis.__j04PreparePlace = seen;
      new MutationObserver((_records, observer) => {
        const card = document.querySelector('.review-workspace-card'), button = document.querySelector(${JSON.stringify(prepareSelector)});
        if (seen.top === null) { if (button !== null && document.querySelector(${JSON.stringify(`${workspaceSelector} .evidence-decision-recorded`)}) !== null) { seen.card = card; seen.top = button.getBoundingClientRect().top; } }
        else if (card !== seen.card) { seen.repainted = true; observer.disconnect(); }
      }).observe(document.body, { childList: true, subtree: true });
      return true; })()`);
    await pressInWindow(renderer, `${workspaceSelector} [data-decision-choice="keep-pending"]`, 'factual-decision-record');
    await waitFor(renderer, `document.querySelector('${workspaceSelector} .evidence-decision-recorded')?.dataset.superseded==='false' && document.querySelector('${workspaceSelector} [data-decision-choice]')===null`, 'factual-decision-recorded');
    const decided = await renderer.evaluate(`window.ai7.inspectEvidenceWorkspace({ bookId: ${JSON.stringify(factualBook.bookId)}, resultId: ${JSON.stringify(sourced.resultId)}, sourcesAfter: null })`);
    requireJourney(decided?.decisions?.length === 1 && decided.decisions[0].disposition === 'keep-pending' && decided.decisions[0].boundVersion === 1 &&
      decided.decisions[0].reason?.state === 'selected' && decided.result.pendingReview === false && decided.result.correctionAvailable === true, 'factual-decision-bound', decided?.decisions);
    cancellation.throwIfRequested();

    at('factual-correction-proposal');
    // 准备更正提案 on a result below the formal gate: the Run's two variants and 自行编辑, the first chosen (Issue #1410 item 18); the range set holds the
    // finding's own words, included; saving makes one ordinary 修改建议 whose card keeps 证据核查未完成 (CORR-001 to CORR-011,
    // EASSURE-012).
    await waitFor(renderer, `globalThis.__j04PreparePlace?.repainted === true`, 'factual-decision-repainted');
    const preparePlace = await renderer.evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => { const button = document.querySelector(${JSON.stringify(prepareSelector)});
      resolve({ recorded: globalThis.__j04PreparePlace.top, repainted: button?.getBoundingClientRect().top ?? null, window: [innerWidth, innerHeight] }); })))`);
    console.log(`FACT_PREPARE_PLACE/${JSON.stringify(preparePlace)}`);
    requireJourney(typeof preparePlace.recorded === 'number' && typeof preparePlace.repainted === 'number' && Math.abs(preparePlace.repainted - preparePlace.recorded) < 1, 'factual-correction-place-kept', preparePlace);
    await pressInWindow(renderer, prepareSelector, 'factual-correction-prepare');
    await waitFor(renderer, `document.querySelectorAll('${workspaceSelector} [data-correction-variant]').length===3`, 'factual-correction-draft');
    await assertRenderer(renderer, `(() => { const ws=document.querySelector(${JSON.stringify(workspaceSelector)}); const variants=Array.from(ws.querySelectorAll('[data-correction-variant]')); const ranges=Array.from(ws.querySelectorAll('[data-correction-range]')); return JSON.stringify(variants.map((input)=>input.dataset.correctionVariant))===JSON.stringify(['v1','v2','own-edit']) && variants.map((input)=>input.checked).join()==='true,false,false' && ws.querySelector('.correction-assurance-label')?.textContent.startsWith('证据核查未完成 · 尚缺：') && ranges.some((input)=>input.dataset.primary==='true' && input.checked) && ranges.filter((input)=>input.checked).length===1 && ws.querySelector('[data-evidence-action="save-correction"]')?.disabled===false; })()`, 'factual-correction-first-variant-chosen');
    await assertRenderer(renderer, `(() => { const input=document.querySelector('${workspaceSelector} [data-correction-variant="v1"]'); if(!(input instanceof HTMLInputElement)||input.disabled)return false; input.click(); return true; })()`, 'factual-correction-choose');
    await waitFor(renderer, `document.querySelector('${workspaceSelector} [data-evidence-action="save-correction"]')?.disabled===false`, 'factual-correction-ready');
    await reviewAction(renderer, `${workspaceSelector} [data-evidence-action="save-correction"]`, 'factual-correction-save');
    await waitFor(renderer, `(document.querySelector('${workspaceSelector} .correction-saved')?.dataset.markIds ?? '').length===36`, 'factual-correction-saved');
    const correctionMarkId = await renderer.evaluate(`document.querySelector('${workspaceSelector} .correction-saved')?.dataset.markIds`);
    // The manuscript is unchanged: the proposal waits for the editor's own decision and Apply. Its card is an ordinary 修改建议
    // from 事实核查 · 更正提案, nothing decided, and its 依据与核查 keeps 证据核查未完成 with the result it came from.
    await reviewAction(renderer, `${workspaceSelector} [data-evidence-action="go-to-correction"]`, 'factual-correction-go');
    const correctionCardSelector = `.editorial-mark-card[data-mark-card=${JSON.stringify(correctionMarkId)}]`;
    await openMarkMore(renderer, correctionMarkId, 'factual-correction-card-more');
    await waitFor(renderer, `document.querySelector('${correctionCardSelector} .editorial-mark-factual-incomplete')?.textContent==='证据核查未完成'`, 'factual-correction-card');
    await assertRenderer(renderer, `(() => { const card=document.querySelector('${correctionCardSelector}'); const lineage=card?.querySelector('.editorial-mark-factual'); return card?.dataset.markKind==='change-suggestion' && lineage?.dataset.markFactualResult===${JSON.stringify(sourced.resultId)} && lineage.dataset.markFactualVersion==='1' && (card.querySelector('.editorial-mark-source')?.textContent ?? '').includes('事实核查 · 更正提案'); })()`, 'factual-correction-mark');
    cancellation.throwIfRequested();

    // #1401: first factual chapter review in ordinary mode, with no preceding whole-book result.
    at('factual-evidence-workspace');
    // Like every section that imports, this one starts from a fresh launch of the same factual fixture.
    await closeOwnedBrowser();
    cancellation.throwIfRequested();
    modelAdapterIdentity = FACTUAL_FIXTURE_IDENTITY;
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'factual-range-launch-ready');
    const rangeBook = await importSample1(renderer, cancellation, true);
    await sidebarNavigate(renderer, SIDEBAR.settings, 'factual-range-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'factual-range-settings-ready');
    await click(renderer, '帮助', 'factual-range-help');
    await waitFor(renderer, `document.querySelector('.help-developer-mode input')?.disabled===false`, 'factual-range-toggle-ready');
    await assertRenderer(renderer, `(() => { const toggle=document.querySelector('.help-developer-mode input'); if(!(toggle instanceof HTMLInputElement))return false; if(toggle.checked)toggle.click(); return true; })()`, 'factual-range-ordinary');
    await waitFor(renderer, `document.documentElement.dataset.technicalLayerVisible==='false'`, 'factual-range-ordinary-ready');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'factual-range-library');
    await waitFor(renderer, `document.querySelector('button[data-book-id=${JSON.stringify(rangeBook.bookId)}]')`, 'factual-range-library-ready');
    await assertRenderer(renderer, `(() => { document.querySelector('button[data-book-id=${JSON.stringify(rangeBook.bookId)}]').click(); return true; })()`, 'factual-range-book');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(rangeBook.bookId)}]')`, 'factual-range-book-ready');
    await openReviewDestination(renderer, 'factual-range-review');
    for (let pass = 0; pass < 2; pass += 1) {
      await reviewAction(renderer, '[data-review-action="new-review"]', `factual-range-new-${pass}`);
      await waitFor(renderer, `document.querySelector('dialog.review-sheet')?.open===true`, `factual-range-sheet-${pass}`);
      await assertRenderer(renderer, `(() => {
        const sheet=document.querySelector('dialog.review-sheet');
        for(const value of Array.from(sheet.querySelectorAll('input[name="review-category"]:checked'), input=>input.value))sheet.querySelector('input[name="review-category"][value="'+value+'"]').click();
        const factual=sheet.querySelector('input[name="review-category"][value="factual-review"]');
        if(!factual||factual.disabled)return false; factual.click();
        const scope=kind=>sheet.querySelector('input[name="review-scope"][value="'+kind+'"]');
        scope('chapters').click();
        const from=sheet.querySelector('[data-review-chapter="from"]'), to=sheet.querySelector('[data-review-chapter="to"]');
        if(!from||!to||from.options.length<2)return false;
        from.value=from.options[1].value; from.dispatchEvent(new Event('change',{bubbles:true}));
        to.value=from.value; to.dispatchEvent(new Event('change',{bubbles:true}));
        const chosen=from.value; scope('whole').click(); scope('chapters').click();
        const remembered=sheet.querySelector('input[name="review-category"][value="factual-review"]');
        if(!remembered.checked||remembered.disabled||from.value!==chosen||to.value!==chosen||document.documentElement.dataset.technicalLayerVisible!=='false')return false;
        const prepare=sheet.querySelector('[data-review-action="prepare"]'); if(!prepare||prepare.disabled)return false; prepare.click(); return true;
      })()`, `factual-range-memory-prepare-${pass}`);
      await launchReviewFromSheet(renderer, waitFor);
      const rangePrepared = (await renderer.evaluate(`window.ai7.inspectReviewWorkspace()`))?.run;
      requireJourney(rangePrepared?.scope.selectedRange.startPosition===1 && rangePrepared.scope.selectedRange.endPosition===15 &&
        rangePrepared.categories.length===1 && rangePrepared.categories[0].plan.recomputed===1 && rangePrepared.categories[0].plan.unreviewed===7,
        `factual-range-plan-${pass}`);
      await waitFor(renderer, `document.querySelector('.review-workspace-card')?.dataset.reviewState==='settled'`, `factual-range-settled-${pass}`, 180_000);
      const ranged = (await renderer.evaluate(`window.ai7.inspectReviewWorkspace()`))?.run;
      requireJourney(ranged?.ordinal===pass+1 && ranged.scope.selectedRange.startPosition===1 && ranged.scope.selectedRange.endPosition===15 &&
        ranged.categories.length===1 && ranged.categories[0].state==='settled' && ranged.categories[0].plan.recomputed===1 &&
        ranged.categories[0].plan.unreviewed===7, `factual-range-exact-${pass}`);
      if (pass === 1) {
        const finding = ranged.findings.find(entry => entry.markId !== null);
        requireJourney(finding !== undefined, 'factual-range-author-finding');
        await reviewAction(renderer, `article.review-finding[data-finding-id="${finding.findingId}"] [data-review-action="go-to-text"]`, 'factual-range-author-open');
        // This producing route is the local fixture. It must not invent a remote model or reasoning effort.
        await waitFor(renderer, `(() => { const author=document.querySelector('[data-mark-card="${finding.markId}"] [data-mark-source]')?.textContent ?? ''; return document.documentElement.dataset.technicalLayerVisible==='false' && author.startsWith('AI7 本地检查 · ') && !author.includes('@high'); })()`, 'factual-range-producing-author', 30_000);
        await commentsModelFilter(renderer, requireJourney, waitFor, finding.markId);
      }
    }
    cancellation.throwIfRequested();

    await sidebarNavigate(renderer, SIDEBAR.settings, 'factual-range-restore-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'factual-range-restore-ready');
    await click(renderer, '帮助', 'factual-range-restore-help');
    await waitFor(renderer, `document.querySelector('.help-developer-mode input')?.disabled===false`, 'factual-range-restore-toggle');
    await assertRenderer(renderer, `(() => { const toggle=document.querySelector('.help-developer-mode input'); if(!(toggle instanceof HTMLInputElement))return false; if(!toggle.checked)toggle.click(); return true; })()`, 'factual-range-restore-development');
    await waitFor(renderer, `document.documentElement.dataset.technicalLayerVisible==='true'`, 'factual-range-restored');

    // ---- 自定义分析维度 (Issue #922, slice 7f; ADR 0090 item 4) ----
    // Synchronized delta with Issue #922: a fresh, unedited sample1 Book on the provider-free `sample1-custom-analysis-authored`
    // fixture, layered on `sample1-baseline-happy`, running the dimension before any baseline on this Book and reading the one
    // synthetic dimension 「单元开篇」 the fixture answers. The dimension is written in place in ②A › 自定义 (#1543) and run from ②A through
    // the ordinary plan and 开始任务; nothing reaches a network.
    at('custom-dimension-define');
    await closeOwnedBrowser();
    cancellation.throwIfRequested();
    modelAdapterIdentity = CUSTOM_FIXTURE_IDENTITY;
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'custom-launch-ready');
    const customBook = await importSample1(renderer, cancellation, true);
    at('custom-dimension-define');
    // #1543: 分析 › 自定义 writes a dimension in place — no trip to 知识库 — as an ordinary editor, at both window forms, with real
    // presses and typing. At 1280×800 「单元开篇」 is created and enabled; at 1008×681 a second one is created, enabled and stopped on its
    // card. In development mode 知识库 › 工序与规则 then still lists them and creates a third.
    await setDeveloperMode(renderer, waitFor, false, 'custom-ordinary');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'custom-return-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'custom-library');
    await pointerClick(renderer, waitFor, `button[data-book-id=${JSON.stringify(customBook.bookId)}]`, 'custom-open-book-first');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(customBook.bookId)}]')`, 'custom-manuscript-first', 120_000);
    await sidebarNavigate(renderer, SIDEBAR.section('analysis'), 'custom-analysis-first');
    await waitFor(renderer, `document.querySelector('[data-screen="book-analysis"] .book-analysis .baseline-analysis-card')`, 'custom-analysis-first-destination');
    await pointerClick(renderer, waitFor, '.baseline-analysis-card [role="tab"][data-analysis-tab="custom"]', 'custom-tab-first');
    const customPanel = '.baseline-analysis-card [data-analysis-panel="custom"]';
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${customPanel} [data-custom-empty="no-dimension"]`)})`, 'custom-tab-empty');
    // The empty state no longer sends the editor to 知识库: it offers the one primary action, here.
    await assertRenderer(renderer, `(() => { const empty=document.querySelector(${JSON.stringify(`${customPanel} [data-custom-empty="no-dimension"]`)}); const create=empty?.querySelector('[data-custom-action="create"]'); return create?.textContent==='新建自定义分析维度…' && create.classList.contains('primary') && !empty.textContent.includes('知识库') && !empty.textContent.includes('工序与规则'); })()`, 'custom-tab-empty-offer');
    const secondTitle = '人物出场';
    await atBothSizes(renderer, waitFor, 'custom-in-place', async (viewport) => {
      const first = viewport === ORDINARY_VIEWPORTS[0];
      const size = first ? 'wide' : 'gate';
      const title = first ? CUSTOM_DIMENSION_TITLE : secondTitle;
      const offer = first ? `${customPanel} [data-custom-action="create"]` : `${customPanel} .custom-head [data-custom-action="create"]`;
      await assertRenderer(renderer, buttonRowsAtOneEdge(customPanel), `custom-list-row-${size}`);
      await pointerClick(renderer, waitFor, offer, `custom-create-${size}`);
      await waitFor(renderer, `document.querySelector(${JSON.stringify(`${customPanel} [data-custom-form="new"]`)}) && document.activeElement?.name==='title'`, `custom-form-${size}`);
      await assertRenderer(renderer, buttonRowsAtOneEdge(customPanel), `custom-form-row-${size}`);
      await typeInto(renderer, waitFor, `${customPanel} [data-custom-form="new"] input[name="title"]`, title, `custom-title-${size}`);
      await typeInto(renderer, waitFor, `${customPanel} [data-custom-form="new"] textarea[name="questionTemplate"]`, first ? CUSTOM_DIMENSION_TEMPLATE : '本部分有哪些人物出场？', `custom-template-${size}`);
      await pointerClick(renderer, waitFor, `${customPanel} [data-custom-form="new"] [data-custom-action="save"]`, `custom-save-${size}`);
      // The card of what was just written is drawn, and holds the editor's place.
      await waitFor(renderer, `!document.querySelector(${JSON.stringify(`${customPanel} [data-custom-form="new"]`)}) && document.activeElement?.matches('.custom-dimension-card') && document.activeElement.querySelector('h3')?.textContent===${JSON.stringify(title)}`, `custom-card-${size}`);
      await assertRenderer(renderer, `document.querySelector(${JSON.stringify(`${customPanel} .custom-head [data-custom-action="create"]`)})?.classList.contains('secondary')===true && !/(?<!发稿)版本|AI7 初评/u.test(document.querySelector(${JSON.stringify(customPanel)}).textContent)`, `custom-offer-above-list-${size}`);
      await assertRenderer(renderer, buttonRowsAtOneEdge(customPanel), `custom-card-row-${size}`);
      if (!first) {
        // 停用 on the card the editor is on, pressed, after the one question: the dimension never ran on this Book, so its card goes.
        // The question is the app's own confirm; the Journey answers it yes and gives the window its own back.
        await renderer.evaluate("window.__j04Confirm = window.confirm; window.__j04Asked = []; window.confirm = (question) => { window.__j04Asked.push(String(question)); return true; }");
        await pointerClick(renderer, waitFor, `${customPanel} .custom-dimension-card:focus-within [data-custom-action="stop"]`, `custom-stop-${size}`);
        await waitFor(renderer, `!Array.from(document.querySelectorAll(${JSON.stringify(`${customPanel} .custom-dimension-card`)})).some((node) => node.querySelector('h3')?.textContent===${JSON.stringify(secondTitle)})`, `custom-stopped-${size}`);
        await waitFor(renderer, `(document.querySelector('[data-toast]')?.textContent ?? '').includes('已停用「${secondTitle}」')`, `custom-stopped-status-${size}`);
        const asked = JSON.parse(await renderer.evaluate("(() => { const asked = window.__j04Asked; window.confirm = window.__j04Confirm; delete window.__j04Asked; delete window.__j04Confirm; return JSON.stringify(asked); })()"));
        requireJourney(asked.length === 1 && asked[0].includes(secondTitle) && asked[0].includes('所有图书') && asked[0].includes('不能撤销'), `custom-stop-asked-${size}`, asked);
        const stoppedService = await renderer.evaluate(`window.ai7.inspectCustomAnalysisDimensions({ forBook: false }).then((page) => JSON.stringify(page.dimensions.filter((entry) => entry.title === ${JSON.stringify(secondTitle)}).map((entry) => [entry.enabledVersion, entry.versions[0].state])))`);
        requireJourney(stoppedService === JSON.stringify([[null, 'stopped']]), `custom-stopped-service-${size}`, stoppedService);
      }
    });
    await setDeveloperMode(renderer, waitFor, true, 'custom-developer');
    // 知识库 › 工序与规则 still lists the house's dimensions, with what AI7 fixes beside the template, and still writes one.
    await sidebarNavigate(renderer, SIDEBAR.destination('knowledge'), 'custom-knowledge-open');
    await click(renderer, '工序与规则', 'custom-knowledge-rules');
    await waitFor(renderer, `document.querySelector('.knowledge-custom-dimensions')?.dataset.dimensionCount==='2'`, 'custom-knowledge-two');
    await assertRenderer(renderer, `Array.from(document.querySelectorAll('.knowledge-custom-dimensions .custom-dimension-fixed li')).map((item)=>item.textContent).join('').includes('不打分') && document.querySelector('.knowledge-custom-dimensions')?.textContent.includes('名称只在本机显示，不会发送')`, 'custom-knowledge-fixed');
    await pointerClick(renderer, waitFor, '.knowledge-custom-dimensions [data-custom-action="new"]', 'custom-new');
    await waitFor(renderer, `document.querySelector('.knowledge-custom-dimensions [data-custom-form="new"]')`, 'custom-new-form');
    await typeInto(renderer, waitFor, '.knowledge-custom-dimensions [data-custom-form="new"] input[name="title"]', '开篇场景', 'custom-new-title');
    await typeInto(renderer, waitFor, '.knowledge-custom-dimensions [data-custom-form="new"] textarea[name="questionTemplate"]', '本部分开篇写了什么场景？', 'custom-new-template');
    await pointerClick(renderer, waitFor, '.knowledge-custom-dimensions [data-custom-form="new"] [data-custom-action="save"]', 'custom-save');
    await waitFor(renderer, `document.querySelector('.knowledge-custom-dimensions')?.dataset.dimensionCount==='3' && Array.from(document.querySelectorAll('.knowledge-custom-dimensions .custom-dimension-version')).filter((node)=>node.dataset.versionState==='enabled').length===2`, 'custom-saved');
    const defined = await renderer.evaluate(`window.ai7.inspectCustomAnalysisDimensions({ forBook: false })`);
    const customDimension = defined?.dimensions?.find((entry) => entry.title === CUSTOM_DIMENSION_TITLE);
    requireJourney(defined?.dimensions?.length === 3 && customDimension !== undefined && customDimension.kind === `custom-analysis/${customDimension.dimensionId}` &&
      customDimension.enabledVersion?.version === 1 && customDimension.versions[0].questionTemplate === CUSTOM_DIMENSION_TEMPLATE &&
      customDimension.versions[0].supersedes === null && DIGEST_PATTERN.test(customDimension.versions[0].documentDigest) &&
      defined.dimensions.find((entry) => entry.title === secondTitle)?.versions[0].state === 'stopped', 'custom-defined', defined);
    cancellation.throwIfRequested();

    at('custom-dimension-run');
    // 自定义 is its own kind: the tab and its Run require no baseline Result Set Revision on this Book.
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'custom-knowledge-back');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'custom-back-library');
    await assertRenderer(renderer, `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(customBook.bookId)}]'); if(!(button instanceof HTMLButtonElement))return false; button.click(); return true; })()`, 'custom-open-book');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(customBook.bookId)}]')`, 'custom-manuscript-ready');
    await openAnalysisDestination(renderer, 'custom-analysis');
    await reviewAction(renderer, '.baseline-analysis-card [role="tab"][data-analysis-tab="custom"]', 'custom-tab-open');
    const dimensionCard = `.baseline-analysis-card [data-analysis-panel="custom"] .custom-dimension-card[data-dimension-id=${JSON.stringify(customDimension.dimensionId)}]`;
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${dimensionCard} [data-custom-empty="not-run"]`)})?.textContent==='尚未运行' && document.querySelector(${JSON.stringify(`${dimensionCard} [data-analysis-action="custom-run"]`)})?.disabled===false`, 'custom-tab-not-run');
    // 运行 runs in one step (Issue #1410 item 13): the plan is prepared and started at once; 查看计划 stays beside the result.
    await pointerClick(renderer, waitFor, `${dimensionCard} [data-analysis-action="custom-preview"]`, 'custom-run');
    // Since #1543 the tab shows a card per enabled dimension, each with its own bar: every step here is this dimension's bar.
    const dimensionBar = `${dimensionCard} [data-task-launch-kind]`;
    await waitFor(renderer, `document.querySelector(${JSON.stringify(dimensionBar)})?.dataset.taskLaunchKind==='custom-analysis'`, 'custom-launch-options');
    await openLaunchOptions(renderer, waitFor, dimensionBar, 'custom-launch-options-open');
    await chooseLaunchOption(renderer, waitFor, `${dimensionBar} [data-task-launch-option="retry"]`, 'never', 'custom-withdraw-safe-retry');
    await launchTaskFromBar(renderer, waitFor, 'custom-analysis', undefined, [], null, dimensionBar);
    await waitFor(renderer, `window.ai7.inspectCustomAnalysisDimensions({ forBook: true }).then((value) => (([entry]) => entry?.book?.latest !== null && entry?.book?.taskState?.state === 'settled')(value.dimensions.filter((item) => item.dimensionId === ${JSON.stringify(customDimension.dimensionId)})))`, 'custom-settled', 180_000);
    const customTask = (await renderer.evaluate(`window.ai7.inspectCustomAnalysisDimensions({ forBook: true })`)).dimensions.find((item) => item.dimensionId === customDimension.dimensionId).book.taskState;
    // The plan it ran: the dimension's exact version as its procedure, and nothing sent here.
    const customPlanRecord = await renderer.evaluate(`window.ai7.inspectTaskPlan({ kind: 'baseline-analysis', ref: ${JSON.stringify(customTask.taskIntentId)} })`);
    requireJourney(customPlanRecord?.scope?.send === `不发送任何内容；实时运行时会一并发送该维度第 1 版的提问模板「${CUSTOM_DIMENSION_TEMPLATE}」` &&
      customPlanRecord.boundary.adaptable.some(entry=>entry.id==='safe-retry'&&entry.removed===true) &&
      customPlanRecord.technical?.some((row) => row.key === 'custom-analysis-dimension' && row.value.startsWith(customDimension.versions[0].versionId)), 'custom-plan-record', customPlanRecord?.scope);
    cancellation.throwIfRequested();

    at('custom-dimension-tab');
    // The tab refreshes itself after the drawer starts the Run, without leaving and returning: coverage, freshness, per-unit answers, each located
    // quotation a link back to the manuscript, the one the fixture meant not to be found said so, and no 分析反馈 offered.
    await waitFor(renderer, `document.querySelectorAll(${JSON.stringify(`${dimensionCard} .custom-row`)}).length===9`, 'custom-tab-rows');
    const builtInAfterCustom = await renderer.evaluate('window.ai7.inspectBaselineAnalysis().then((value) => value.resultSetRevision === null)');
    requireJourney(builtInAfterCustom === true, 'custom-built-in-unchanged');
    const customTab = await renderer.evaluate(`(() => {
      const card=document.querySelector(${JSON.stringify(dimensionCard)});
      const section=card?.querySelector('.custom-revision');
      return {
        coverage:section?.dataset.coverage, freshness:section?.dataset.freshness,
        anchors:Array.from(card?.querySelectorAll('.custom-row') ?? [], (row)=>[row.dataset.unitOrdinal, row.dataset.anchorState]),
        links:card?.querySelectorAll('.custom-row [data-analysis-action="custom-jump"]').length ?? 0,
        counts:section?.querySelector('.custom-counts')?.firstChild?.textContent ?? null,
        feedback:document.querySelector('.custom-feedback-note')?.textContent ?? null,
        judged:card?.querySelectorAll('[data-analysis-action="open-feedback"]').length ?? 0,
        state:card?.querySelector('.custom-task-state')?.dataset.taskState ?? null,
      };
    })()`);
    requireJourney(customTab?.coverage === 'complete' && customTab.freshness === 'current' && customTab.links === 8 &&
      JSON.stringify(customTab.anchors) === JSON.stringify([['1', 'located'], ['2', 'located'], ['3', 'located'], ['3', 'not-found'], ['4', 'located'], ['5', 'located'], ['6', 'located'], ['7', 'located'], ['8', 'located']]) &&
      customTab.counts === '8 个单元作答 · 9 条回答 · 8 条已定位原文 · 1 条未能定位' && customTab.feedback === '自定义维度的回答暂不提供分析反馈。' &&
      customTab.judged === 0 && customTab.state === 'settled', 'custom-tab-result', customTab);
    // The hidden history panel still offers the Book's first baseline; constrain this assertion to the custom result surface.
    await assertRenderer(renderer, `(() => { const card=document.querySelector('.baseline-analysis-card [data-analysis-panel="custom"]'); return card!==null && ${ONLY_ANALYSIS_ACTIONS}; })()`, 'custom-tab-actions');
    // A quotation link opens the manuscript at its paragraph.
    const jumpBlock = await renderer.evaluate(`document.querySelector(${JSON.stringify(`${dimensionCard} .custom-row [data-analysis-action="custom-jump"]`)})?.dataset.blockId ?? null`);
    await reviewAction(renderer, `${dimensionCard} .custom-row [data-analysis-action="custom-jump"]`, 'custom-jump');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(customBook.bookId)}] [data-block-id=${JSON.stringify(jumpBlock)}]')`, 'custom-jump-manuscript');
    requireJourney(loopback.healthy() && loopback.observedRequests() === 0, 'custom-zero-network');
    cancellation.throwIfRequested();

    // S41-f1 (#387): a fresh, unedited sample1 Book keeps the real recorded result independent of
    // every synthetic retry/update above. Launch, import, prepare and start all use the product path.
    at('sample1-import');
    await closeOwnedBrowser();
    modelAdapterIdentity = RECORDED_FIXTURE_IDENTITY;
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'recorded-launch-ready');
    const recordedFixture = JSON.parse(await readFile(resolve(FIXTURES_ROOT, `${RECORDED_FIXTURE_IDENTITY}.json`), 'utf8'));
    const recordedFixtureDigest = await expectedFixtureDigest([RECORDED_FIXTURE_IDENTITY]);
    const sourceRecordedUsage = recordedFixture.entries.reduce((sum, entry) => ({
      requests: sum.requests + 1, inputTokens: sum.inputTokens + entry.response.usage.inputTokens,
      outputTokens: sum.outputTokens + entry.response.usage.outputTokens,
    }), { requests: 0, inputTokens: 0, outputTokens: 0 });
    requireJourney(recordedFixture.entries.length === 12 && recordedFixture.entries.every((entry, index) =>
      entry.capture.itemId === `S40/first-baseline/${index + 9}` && entry.capture.model === 'deepseek-v4.1-flash' &&
      entry.capture.route === 'opencode-go' && entry.capture.evidenceScope === 'namespaced' &&
      entry.capture.capturedAt.startsWith('2026-10-12') && entry.capture.taskPromptContractDigest === RECORDED_PROMPT_CONTRACT_DIGEST) &&
      sameRecord(sourceRecordedUsage, { requests: 12, inputTokens: 38287, outputTokens: 113041 }), 'recorded-source-provenance');
    const recordedBook = await importSample1(renderer, cancellation, true);
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'recorded-return-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'recorded-library');
    await assertRenderer(renderer, `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(recordedBook.bookId)}]'); if(!(button instanceof HTMLButtonElement))return false; button.click(); return true; })()`, 'recorded-open-book');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(recordedBook.bookId)}]')`, 'recorded-manuscript-ready');
    await openAnalysisDestination(renderer, 'recorded-open-analysis');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card[data-analysis-state="available"]')`, 'recorded-analysis-available');
    await reviewAction(renderer, '[data-analysis-action="prepare"]', 'recorded-prepare');
    await launchTaskFromBar(renderer, waitFor, 'recorded');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, 'recorded-prepared', 120_000);
    const recordedPrepared = await readBaseline(renderer);
    // The replay asks what the recorded Run asked: prompt contract /1, whose plan pins no sampling contract (sampling /1).
    requireJourney(recordedPrepared?.bookId === recordedBook.bookId && recordedPrepared.coverageManifest?.units?.length === 8 &&
      recordedPrepared.providerResolutionPlan?.executionRoute?.fixtureIdentity === RECORDED_FIXTURE_IDENTITY &&
      recordedPrepared.planEnvelope?.promptContractDigest === RECORDED_PROMPT_CONTRACT_DIGEST &&
      recordedPrepared.executionPlan !== null && !('assurancePromptContractDigest' in recordedPrepared.executionPlan), 'recorded-prepared-binding');
    await waitFor(renderer, `['settled','failed','interrupted'].includes(document.querySelector('.baseline-analysis-card')?.dataset.analysisState)`, 'recorded-settled', 180_000);
    await assertRenderer(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, 'recorded-settled-state');
    at('result-set-revision');
    const recorded = await readBaseline(renderer);
    const realRevision = recorded?.resultSetRevision;
    const realReport = recorded?.taskOutcome?.report;
    requireJourney(recorded?.run?.state === 'completed' && recorded.taskOutcome?.classification === 'completed' &&
      realRevision?.ordinal === 1 && realRevision.units.every((unit) => unit.state === 'closed') && realRevision.gaps.length === 0 &&
      realRevision.units[0].unresolved.length === 7 && realRevision.units[0].salvaged?.filter((entry) => entry.reason === 'string-note-wrapped').length === 7 &&
      realRevision.coverage.state === 'complete' && realRevision.coverage.unitsClosed === 8 && realRevision.coverage.unitsTotal === 8, 'recorded-salvaged-unit-closure');
    requireJourney(realRevision.synthesis?.synopsis?.includes('曾本之') && realRevision.synthesis.entities.length === 93 &&
      realRevision.synthesis.events.length === 69 && realRevision.synthesis.relationships.length === 60 &&
      realRevision.synthesis.settingClaims.length === 76 && realRevision.synthesis.entities.some((entity) => entity.name === '郑雄') &&
      realRevision.synthesis.relationships.some((relationship) => relationship.subject === '郑雄' && relationship.object === '曾本之') &&
      realRevision.crossUnitFindings.length === 3 && realRevision.crossUnitReduction?.state === 'closed' &&
      realRevision.assuranceSample?.state === 'closed' && realRevision.assuranceSample.dispositions.length === 3 &&
      realRevision.assuranceSample.dispositions.filter((item) => item.disposition === '需降级').length === 2 &&
      realRevision.assuranceSample.dispositions.filter((item) => item.disposition === '应删除').length === 1,
    'recorded-durable-business-results');
    requireJourney(sameRecord(realRevision.usage, { requests: 11, inputTokens: 37205, outputTokens: 110667 }) &&
      realReport?.usagePerStage?.units?.requests === 8 && realReport.usagePerStage['cross-unit-reduction']?.requests === 1 &&
      realReport.usagePerStage['assurance-sampling']?.requests === 2 && realReport.usagePerStage['run-report-reflection']?.requests === 1 &&
      realReport.ifRedone?.state === 'closed' && realReport.ifRedone.items.length === 9 &&
      sameRecord(Object.values(realReport.usagePerStage).reduce((sum, usage) => ({ requests: sum.requests + usage.requests,
        inputTokens: sum.inputTokens + usage.inputTokens, outputTokens: sum.outputTokens + usage.outputTokens }),
      { requests: 0, inputTokens: 0, outputTokens: 0 }), sourceRecordedUsage), 'recorded-source-usage-replayed');
    // Source-recorded usage above remains nonzero. The actual execution pin and denied networking
    // establish zero newly incurred remote transmissions; replay is never another live validation.
    requireJourney(recorded.run.attempt?.executionBinding?.promptContractDigest === RECORDED_PROMPT_CONTRACT_DIGEST &&
      realRevision.bindingPin?.promptContractDigest === RECORDED_PROMPT_CONTRACT_DIGEST,
    'recorded-binds-prompt-contract-1');
    requireJourney(recorded.run.attempt?.executionBinding?.route === 'ai7-local-deterministic' &&
      recorded.run.attempt.executionBinding.model === 'ai7-deterministic-fixture' &&
      realRevision.adapterPin?.fixtureIdentity === RECORDED_FIXTURE_IDENTITY &&
      realRevision.adapterPin.fixtureSha256 === recordedFixtureDigest &&
      recorded.run.attempt.credentialReadinessCheck?.valueReleased === false && loopback.observedRequests() === 0,
    'recorded-zero-new-incurred-transmissions');
    await assertRenderer(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.runState==='completed' && document.querySelectorAll('[data-analysis-unit][data-analysis-unit-state="closed"]').length===8 && document.querySelector('[data-analysis-unit="1"]')?.textContent.includes('string-note-wrapped')`, 'recorded-visible-salvage');
    at('restart-immutable');
    await closeOwnedBrowser();
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'recorded-restart-ready');
    await assertRenderer(renderer, `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(recordedBook.bookId)}]'); if(!(button instanceof HTMLButtonElement))return false; button.click(); return true; })()`, 'recorded-restart-open');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(recordedBook.bookId)}]')`, 'recorded-restart-manuscript');
    await openAnalysisDestination(renderer, 'recorded-restart-analysis');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, 'recorded-restart-visible');
    const recordedReopened = await readBaseline(renderer);
    requireJourney(JSON.stringify(recordedReopened) === JSON.stringify(recorded) && loopback.healthy() && loopback.observedRequests() === 0,
      'recorded-restart-preserves-result-and-report');

    // #1161 rev6: a separate, unedited sample1 Book owns the genuine paused-/1 execution formerly simulated in L2.
    // Keep the completed recorded Book above intact. This replay keeps all three units closed and unit 1's salvage metadata.
    at('recorded-retained-pause');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'recorded-paused-return-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'recorded-paused-library');
    const recordedPausedBook = await importSample1(renderer, cancellation, true);
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'recorded-paused-open-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'recorded-paused-open-ready');
    await assertRenderer(renderer, `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(recordedPausedBook.bookId)}]'); if(!(button instanceof HTMLButtonElement))return false; button.click(); return true; })()`, 'recorded-paused-open-book');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(recordedPausedBook.bookId)}]')`, 'recorded-paused-manuscript');
    await openAnalysisDestination(renderer, 'recorded-paused-analysis');
    await reviewAction(renderer, '[data-analysis-action="prepare"]', 'recorded-paused-prepare');
    let recordedPaused;
    let recordedPausedCheckpoints;
    try {
      await writeFile(unitHoldPath, '2');
      await launchTaskFromBar(renderer, waitFor, 'recorded-paused');
    const recordedPausedPrepared = await readBaseline(renderer);
    requireJourney(recordedPausedPrepared.bookId !== recordedBook.bookId && recordedPausedPrepared.checkpoint?.journalSequence === 0 &&
      recordedPausedPrepared.planEnvelope?.promptContractDigest === RECORDED_PROMPT_CONTRACT_DIGEST &&
      recordedPausedPrepared.executionPlan !== null && !('assurancePromptContractDigest' in recordedPausedPrepared.executionPlan),
    'recorded-paused-absent-sampling-pin');

      await waitFor(renderer, `window.ai7.inspectBaselineAnalysis().then((analysis)=>analysis?.run?.state==='executing' && analysis.run.progress?.unitsSettled===2 && analysis.run.progress.currentUnitOrdinal===3)`, 'recorded-paused-third-in-flight', 180_000);
      const inFlight = await readBaseline(renderer);
      await reviewAction(renderer, '#task-drawer [data-task-drawer-control="pause"]', 'recorded-paused-pause');
      await waitFor(renderer, `window.ai7.inspectBaselineAnalysis().then((analysis)=>analysis?.run?.state==='pausing' && analysis.run.runRecordId===${JSON.stringify(inFlight.run.runRecordId)})`, 'recorded-paused-pausing');
      // Release the in-flight unit before awaiting paused; otherwise this would wait for the bounded hold timeout.
      await writeFile(unitHoldPath, '3');
      await waitFor(renderer, `window.ai7.inspectBaselineAnalysis().then((analysis)=>analysis?.run?.state==='paused')`, 'recorded-paused-settled');
      recordedPaused = await readBaseline(renderer);
      recordedPausedCheckpoints = pausedCheckpointRows(dataRoot, recordedPaused.run.runRecordId);
      const kept = recordedPausedCheckpoints.map((row) => JSON.parse(row.canonical_json).unit);
      requireJourney(recordedPaused.run.runRecordId === inFlight.run.runRecordId &&
        recordedPaused.run.attempt?.executionBinding?.promptContractDigest === RECORDED_PROMPT_CONTRACT_DIGEST &&
        recordedPaused.run.attempt.executionBinding.fixtureIdentity === RECORDED_FIXTURE_IDENTITY &&
        recordedPaused.run.attempt.executionBinding.fixtureSha256 === recordedFixtureDigest &&
        sameRecord(recordedPaused.run.attempt.spans.map((span) => span.unitOrdinal), [1, 2, 3]) &&
        sameRecord(kept.map((unit) => unit.unitOrdinal), [1, 2, 3]) &&
        kept.every((unit) => unit.closed.state === 'closed') && kept[0].closed.result.salvaged?.length === 7 &&
        recordedPaused.resultSetRevision === null && recordedPaused.taskOutcome === null,
      'recorded-paused-authentic-retained-checkpoints');
    } finally { await writeFile(unitHoldPath, 'release'); }

    // Issue #826: the same Book under the current contracts. 重新分析所选范围 over unit 1 recomputes its closure, units 1
    // and 2 (unit 2 reads unit 1's last block as overlap), and reuses the other six /1 results by lineage. The six entries
    // replayed are the reviewed real captures of that recomputation — units 1 and 2 and the reduction from the first
    // repair, the three sampling /2 turns from the second — so unit 1 closes under /2 with six typed notes. No recorded
    // reflection was ever asked with this replay's accounting (the real Run replayed its units from the development cache
    // and recorded no usage for them), so the reflection settles as the disclosed fixture mismatch it is.
    at('reanalyze-range-select');
    await closeOwnedBrowser();
    modelAdapterIdentity = RECORDED_RANGE_FIXTURE_IDENTITY;
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'range-recorded-launch-ready');
    const rangeFixture = JSON.parse(await readFile(resolve(FIXTURES_ROOT, `${RECORDED_RANGE_FIXTURE_IDENTITY}.json`), 'utf8'));
    const rangeFixtureDigest = await expectedFixtureDigest([RECORDED_RANGE_FIXTURE_IDENTITY]);
    const rangeSourceUsage = (subjects) => rangeFixture.entries.filter((entry) => subjects.includes(entry.capture.subject)).reduce((sum, entry) => ({
      requests: sum.requests + 1, inputTokens: sum.inputTokens + entry.response.usage.inputTokens,
      outputTokens: sum.outputTokens + entry.response.usage.outputTokens,
    }), { requests: 0, inputTokens: 0, outputTokens: 0 });
    requireJourney(rangeFixture.basedOn === null && rangeFixture.entries.length === 6 &&
      JSON.stringify(rangeFixture.entries.map((entry) => entry.capture.itemId)) ===
        JSON.stringify([2, 3, 4, 12, 13, 14].map((item) => `S40/reanalyze-range/${item}`)) &&
      JSON.stringify(rangeFixture.entries.map((entry) => entry.capture.subject)) === JSON.stringify(['unit', 'unit', 'reduction', 'sampling', 'sampling', 'sampling']) &&
      rangeFixture.entries.every((entry) => entry.capture.model === 'deepseek-v4.1-flash' && entry.capture.route === 'opencode-go' &&
        entry.capture.evidenceScope === 'namespaced' && entry.capture.capturedAt.startsWith('2026-10-13') &&
        entry.capture.taskPromptContractDigest === RETAINED_V2_PROMPT_CONTRACT_DIGEST) &&
      rangeFixture.entries.filter((entry) => entry.capture.subject === 'sampling').every((entry) => entry.capture.promptContractDigest === SAMPLING_CONTRACT_DIGEST),
    'range-recorded-source-provenance');

    // This actual /1 -> /2 relaunch also changes fixture/composition. It proves historical incompatibility;
    // L2 separately isolates sampling-only causality with every persisted field fixed.
    await assertRenderer(renderer, `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(recordedPausedBook.bookId)}]'); if(!(button instanceof HTMLButtonElement))return false; button.click(); return true; })()`, 'recorded-paused-current-open');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(recordedPausedBook.bookId)}]')`, 'recorded-paused-current-manuscript');
    await openAnalysisDestination(renderer, 'recorded-paused-current-analysis');
    const pausedUnderCurrent = await readBaseline(renderer);
    requireJourney(sameValue(pausedHistoricalFacts(pausedUnderCurrent), pausedHistoricalFacts(recordedPaused)) &&
      sameValue(pausedCheckpointRows(dataRoot, recordedPaused.run.runRecordId), recordedPausedCheckpoints),
    'recorded-paused-current-immutable-history');
    await reviewAction(renderer, '.baseline-analysis-card [data-task-plan-open="baseline-analysis"]', 'recorded-paused-current-plan');
    const pausedPlan = await renderer.evaluate(`window.ai7.inspectTaskPlan(${JSON.stringify({ kind: 'baseline-analysis', ref: recordedPaused.taskIntent.taskIntentId })})`);
    requireJourney(pausedPlan.runControl?.runRecordId === recordedPaused.run.runRecordId &&
      typeof pausedPlan.runControl.resume?.reason === 'string' && pausedPlan.runControl.resume.reason.length > 0,
    'recorded-paused-current-blocker');
    await assertRenderer(renderer, `(() => { const button=document.querySelector('#task-drawer [data-task-drawer-control="resume"]'); return button instanceof HTMLButtonElement && button.disabled; })()`, 'recorded-paused-current-resume-disabled');
    const refusedResume = await renderer.evaluate(`(async()=>{try{await window.ai7.resumeBaselineAnalysisRun(${JSON.stringify({ taskIntentId: recordedPaused.taskIntent.taskIntentId })});return null;}catch(error){return {code:error.code,message:error.message};}})()`);
    requireJourney(refusedResume?.code === 'ANALYSIS_RESUME_BLOCKED' && refusedResume.message.length > 0,
      'recorded-paused-current-resume-refused');
    const pausedAfterRefusal = await readBaseline(renderer);
    requireJourney(sameValue(pausedHistoricalFacts(pausedAfterRefusal), pausedHistoricalFacts(recordedPaused)) &&
      sameValue(pausedCheckpointRows(dataRoot, recordedPaused.run.runRecordId), recordedPausedCheckpoints) &&
      loopback.healthy() && loopback.observedRequests() === 0,
    'recorded-paused-refusal-no-new-work');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'recorded-paused-current-return-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'recorded-paused-current-library');
    await assertRenderer(renderer, `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(recordedBook.bookId)}]'); if(!(button instanceof HTMLButtonElement))return false; button.click(); return true; })()`, 'range-recorded-open-book');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(recordedBook.bookId)}]')`, 'range-recorded-manuscript');
    await openAnalysisDestination(renderer, 'range-recorded-analysis');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, 'range-recorded-predecessor-visible');
    const rangeBefore = await readBaseline(renderer);
    // The /1 revision reads exactly as it was recorded under the launch that asks /2.
    const recordedRangeOption = rangeBefore?.updateControls?.actions?.['reanalyze-range']?.options?.[0];
    if (recordedRangeOption) Object.assign(recordedRangeOption, await renderer.evaluate(`window.ai7.getBaselineAnalysisRangePlan(${JSON.stringify({ unitOrdinal: recordedRangeOption.unitOrdinal })})`));
    requireJourney(JSON.stringify(rangeBefore?.resultSetRevision) === JSON.stringify(realRevision) &&
      rangeBefore.updateControls?.target?.revisionId === realRevision.revisionId && recordedRangeOption?.unitOrdinal === 1 &&
      recordedRangeOption.startPosition === SAMPLE1_UNIT_RANGES[0][0] && recordedRangeOption.endPosition === SAMPLE1_UNIT_RANGES[0][1] &&
      sameRecord(recordedRangeOption.expected, { reused: 6, recomputed: 2, invalidated: 0, bypassed: 2 }), 'range-recorded-predecessor-readable');
    const recordedSelectedRange = { startPosition: recordedRangeOption.startPosition, endPosition: recordedRangeOption.endPosition };
    await assertRenderer(renderer, `(() => {
      const block=document.querySelector('.baseline-analysis-card [data-update-action="reanalyze-range"]');
      const radio=block?.querySelector('#analysis-range-1');
      if(!(radio instanceof HTMLInputElement)) return false;
      radio.click(); return radio.checked;
    })()`, 'range-recorded-select-input');
    await waitFor(renderer, `(() => {
      const block=document.querySelector('.baseline-analysis-card [data-update-action="reanalyze-range"]');
      const radio=block?.querySelector('#analysis-range-1');
      if(!(radio instanceof HTMLInputElement)) return false;
      return radio.checked && block.dataset.selectedRange===${JSON.stringify(`${SAMPLE1_UNIT_RANGES[0][0]}-${SAMPLE1_UNIT_RANGES[0][1]}`)};
    })()`, 'range-recorded-select');

    at('reanalyze-range-prepare');
    await startUpdate(renderer, 'reanalyze-range', '重新分析所选范围', 'range-recorded-click');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, 'range-recorded-prepared', 120_000);
    const rangeRecordedPrepared = await readBaseline(renderer);
    const rangeRecordedPlan = rangeRecordedPrepared?.update?.reusePlan;
    requireJourney(rangeRecordedPrepared?.state === 'settled' && rangeRecordedPrepared.taskIntent?.mode === 'reanalyze-range' &&
      sameRecord(rangeRecordedPrepared.update?.selectedRange, recordedSelectedRange) &&
      rangeRecordedPrepared.update.predecessor?.revisionId === realRevision.revisionId && rangeRecordedPrepared.update.predecessorCurrent === false &&
      JSON.stringify(rangeRecordedPlan?.recomputeClosure) === JSON.stringify([1, 2]) &&
      sameRecord(rangeRecordedPlan.counts, { reused: 6, recomputed: 2, invalidated: 0, bypassed: 2 }) &&
      JSON.stringify(rangeRecordedPlan.units.map((unit) => unit.disposition)) ===
        JSON.stringify(['recomputed', 'recomputed', 'reused', 'reused', 'reused', 'reused', 'reused', 'reused']) &&
      rangeRecordedPrepared.providerResolutionPlan?.executionRoute?.fixtureIdentity === RECORDED_RANGE_FIXTURE_IDENTITY &&
      rangeRecordedPrepared.planEnvelope?.promptContractDigest === RETAINED_V2_PROMPT_CONTRACT_DIGEST &&
      rangeRecordedPrepared.executionPlan?.assurancePromptContractDigest === SAMPLING_CONTRACT_DIGEST &&
      rangeRecordedPrepared.actions?.canAuthorize === false, 'range-recorded-prepared-plan');

    at('reanalyze-range-dispatch');
    const rangeRecorded = await settleLaunchedRun(renderer, 'range-recorded');

    at('reanalyze-range-revision');
    const rangeRevision = rangeRecorded?.resultSetRevision;
    const rangeReport = rangeRecorded?.taskOutcome?.report;
    requireJourney(rangeRecorded?.run?.state === 'completed' && rangeRecorded.taskOutcome?.classification === 'completed' &&
      rangeRevision?.ordinal === 2 && rangeRecorded.taskOutcome.resultSetRevisionId === rangeRevision.revisionId &&
      JSON.stringify(rangeRecorded.run.attempt?.spans?.map((span) => span.unitOrdinal)) === JSON.stringify([1, 2]) &&
      rangeRecorded.run.attempt?.executionBinding?.promptContractDigest === RETAINED_V2_PROMPT_CONTRACT_DIGEST &&
      rangeRevision.adapterPin?.fixtureIdentity === RECORDED_RANGE_FIXTURE_IDENTITY && rangeRevision.adapterPin.fixtureSha256 === rangeFixtureDigest,
    'range-recorded-settled-run');
    // Eight units closed: units 1 and 2 recomputed from the recorded /2 answers, the other six reused from the /1 revision.
    requireJourney(rangeRevision.units.every((unit) => unit.state === 'closed') && rangeRevision.gaps.length === 0 &&
      rangeRevision.coverage.unitsClosed === 8 && rangeRevision.coverage.unitsTotal === 8 &&
      JSON.stringify(rangeRevision.units.map((unit) => unit.lineage.kind)) ===
        JSON.stringify(['recomputed', 'recomputed', 'reused', 'reused', 'reused', 'reused', 'reused', 'reused']) &&
      rangeRevision.units.slice(2).every((unit, index) => unit.lineage.revisionId === realRevision.revisionId && unit.lineage.unitOrdinal === index + 3) &&
      rangeRevision.units[0].unresolved.length === 6 && rangeRevision.units[0].unresolved.every((note) => typeof note.description === 'string' && Array.isArray(note.sourceRanges)),
    'range-recorded-unit1-closed');
    requireJourney(rangeRevision.crossUnitReduction?.state === 'closed' && rangeRevision.crossUnitReduction.findingCount === 3 &&
      rangeRevision.crossUnitFindings.length === 3 && rangeRevision.assuranceSample?.state === 'closed' &&
      rangeRevision.assuranceSample.dispositions.length === 3 &&
      rangeRevision.assuranceSample.dispositions.every((item) => item.disposition === '应删除'), 'range-recorded-reduction-and-sampling');
    // The reflection was asked and has no recorded answer for this accounting: a disclosed gap, never an authored stand-in.
    requireJourney(rangeReport?.ifRedone?.state === 'gap' && rangeReport.ifRedone.items.length === 0 &&
      rangeReport.ifRedone.reason.includes('AI7_FIXTURE_MISMATCH') && rangeReport.usagePerStage['run-report-reflection']?.requests === 1 &&
      rangeReport.usagePerStage['run-report-reflection'].inputTokens === 0 && rangeReport.usagePerStage['run-report-reflection'].outputTokens === 0 &&
      sameRecord(rangeReport.units, { submitted: 2, reused: 6, recomputed: 2, gaps: 0, retried: 0 }),
    'range-recorded-reflection-not-recorded');
    requireJourney(sameRecord(rangeReport.usagePerStage.units, rangeSourceUsage(['unit'])) &&
      sameRecord(rangeReport.usagePerStage['cross-unit-reduction'], rangeSourceUsage(['reduction'])) &&
      sameRecord(rangeReport.usagePerStage['assurance-sampling'], rangeSourceUsage(['sampling'])) &&
      sameRecord(rangeRevision.usage, rangeSourceUsage(['unit', 'reduction', 'sampling'])) &&
      rangeRecorded.run.attempt?.executionBinding?.route === 'ai7-local-deterministic' &&
      rangeRecorded.run.attempt.credentialReadinessCheck?.valueReleased === false && loopback.observedRequests() === 0,
    'range-recorded-source-usage-replayed');

    at('restart-immutable');
    await closeOwnedBrowser();
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'range-recorded-restart-ready');
    await assertRenderer(renderer, `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(recordedBook.bookId)}]'); if(!(button instanceof HTMLButtonElement))return false; button.click(); return true; })()`, 'range-recorded-restart-open');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(recordedBook.bookId)}]')`, 'range-recorded-restart-manuscript');
    await openAnalysisDestination(renderer, 'range-recorded-restart-analysis');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='settled'`, 'range-recorded-restart-visible');
    const rangeReopened = await readBaseline(renderer);
    requireJourney(JSON.stringify(rangeReopened?.resultSetRevision) === JSON.stringify(rangeRevision) &&
      JSON.stringify(rangeReopened.taskOutcome) === JSON.stringify(rangeRecorded.taskOutcome) && loopback.healthy() && loopback.observedRequests() === 0,
    'range-recorded-restart-preserves-result');

    at('evaluation-relaunch-references');
    // A source with no series in its saved scope. The window stays on its original Book while editing the other Book's references.
    await writeFile(connectivityPath, 'offline');
    await sidebarNavigate(renderer, SIDEBAR.destination('tasks'), 'evaluation-reference-tasks');
    const referenceBook = recordedPausedBook.bookId;
    const priorBook = await renderer.evaluate(`window.ai7.getBookWorkbenchRoute().then(route => route?.bookId ?? null)`);
    requireJourney(priorBook === recordedBook.bookId && priorBook !== referenceBook, 'evaluation-reference-foreign-book');
    const fixture = await renderer.evaluate(`(async () => {
      const bookId = ${JSON.stringify(referenceBook)};
      await window.ai7.inspectTaskOverview();
      const { seriesId } = await window.ai7.createSeries({ title: '初评参考书系', note: '' });
      const change = { seriesId, bookId, kind: 'add' };
      const { previewDigest } = await window.ai7.previewSeriesMembershipChange(change);
      await window.ai7.changeSeriesMembership({ ...change, previewDigest });
      const run = await window.ai7.taskOverviewCall({ operation: 'launchInitialEvaluation', bookId, input: { clientCommandId: crypto.randomUUID(), startWhen: 'when-online' } });
      return { seriesId, ref: run.taskIntentId };
    })()`);
    const referenceCard = `[data-task-item=${JSON.stringify('task:' + fixture.ref)}] .task-overview-card-title strong`;
    await pressReachable(renderer, waitFor, requireJourney, referenceCard, 'evaluation-reference-source');
    const drawerButton = name => `#task-drawer [data-task-drawer-control=${JSON.stringify(name)}]:not(:disabled)`;
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanRef === ${JSON.stringify(fixture.ref)}`, 'evaluation-reference-source-open');
    await pressReachable(renderer, waitFor, requireJourney, drawerButton('cancel-wait'), 'evaluation-reference-cancel-wait');
    await pressReachable(renderer, waitFor, requireJourney, drawerButton('redo'), 'evaluation-reference-redo');
    const options = '#task-drawer .task-launch-options > summary';
    await pressReachable(renderer, waitFor, requireJourney, options, 'evaluation-reference-options');
    const series = '#task-drawer select[aria-label="本次任务的书系参考"]';
    await waitFor(renderer, `document.querySelector(${JSON.stringify(series)})?.value === ''`, 'evaluation-reference-original-book-only');
    const choice = await renderer.evaluate(`Array.from(document.querySelector(${JSON.stringify(series)}).options).findIndex(o => o.value === ${JSON.stringify(fixture.seriesId)})`);
    requireJourney(choice > 0, 'evaluation-reference-target-series');
    const chooseSeries = async (index, value, label) => {
      await pressReachable(renderer, waitFor, requireJourney, series + ' + .ui-select-trigger', `evaluation-reference-${label}-chooser`);
      await pressReachable(renderer, waitFor, requireJourney, series + ` ~ .ui-select-popover [data-index="${index}"]`, `evaluation-reference-${label}-choice`);
      await waitFor(renderer, `document.querySelector(${JSON.stringify(series)})?.value === ${JSON.stringify(value)}`, `evaluation-reference-${label}-selected`);
    };
    const closeOptions = async label => {
      await pressReachable(renderer, waitFor, requireJourney, options, `evaluation-reference-${label}-close`);
      await waitFor(renderer, `(() => { const node = document.querySelector('#task-drawer .task-launch-options'); return node?.open === false && !node.querySelector(':popover-open'); })()`, `evaluation-reference-${label}-closed`);
    };
    await chooseSeries(choice, fixture.seriesId, 'series');
    await closeOptions('series');
    await pressReachable(renderer, waitFor, requireJourney, drawerButton('launch'), 'evaluation-reference-series-start');
    // This provider-free policy refuses evaluation with series knowledge. It must retain the chosen series after refusal.
    await waitFor(renderer, `document.querySelector('#task-drawer .task-bar-refusal')?.textContent.includes('书系') && document.querySelector(${JSON.stringify(series)})?.value === ${JSON.stringify(fixture.seriesId)}`, 'evaluation-reference-series-refusal');
    await pressReachable(renderer, waitFor, requireJourney, options, 'evaluation-reference-options-reopen');
    await chooseSeries(0, '', 'book');
    await closeOptions('book');
    await pressReachable(renderer, waitFor, requireJourney, drawerButton('launch'), 'evaluation-reference-start');
    await waitFor(renderer, `(() => { const drawer = document.querySelector('#task-drawer'); return drawer?.dataset.taskPlanKind === 'initial-evaluation' && drawer.dataset.taskPlanRef && drawer.dataset.taskPlanRef !== ${JSON.stringify(fixture.ref)}; })()`, 'evaluation-reference-new-run');
    await pressReachable(renderer, waitFor, requireJourney, drawerButton('cancel-wait'), 'evaluation-reference-settle');
    await waitFor(renderer, `(async () => {
      const ref = document.querySelector('#task-drawer')?.dataset.taskPlanRef;
      if (!ref || ref === ${JSON.stringify(fixture.ref)}) return false;
      const plan = await window.ai7.taskOverviewCall({ operation: 'inspectTaskPlan', bookId: ${JSON.stringify(referenceBook)}, input: { kind: 'initial-evaluation', ref } });
      const route = await window.ai7.getBookWorkbenchRoute();
      return plan.state.key === 'cancelled' && plan.relaunch?.operation === 'launchInitialEvaluation' && !Object.hasOwn(plan.relaunch.input, 'seriesId') && (route?.bookId ?? null) === ${JSON.stringify(priorBook)};
    })()`, 'evaluation-reference-saved-book-only');
    await writeFile(connectivityPath, 'online');

    // #1169: a standalone authored stock review, through the normal UI and the same native unit-child
    // composition the service test verifies by its eight distinct child Session spans. No capture is inherited.
    at('review-relaunch');
    await closeOwnedBrowser();
    cancellation.throwIfRequested();
    modelAdapterIdentity = 'sample1-stock-typos-leaf-authored';
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'stock-leaf-launch-ready');
    const leafBook = await importSample1(renderer, cancellation, true);
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'stock-leaf-return-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'stock-leaf-library');
    await assertRenderer(renderer, `(() => { const button=document.querySelector('button[data-book-id=${JSON.stringify(leafBook.bookId)}]'); if(!(button instanceof HTMLButtonElement))return false; button.click(); return true; })()`, 'stock-leaf-open-book');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(leafBook.bookId)}]')`, 'stock-leaf-manuscript-ready');
    await openReviewDestination(renderer, 'stock-leaf-review-destination');
    await reviewAction(renderer, '[data-review-action="new-review"]', 'stock-leaf-new-review');
    await waitFor(renderer, `document.querySelector('dialog.review-sheet')?.open===true`, 'stock-leaf-sheet');
    await assertRenderer(renderer, `(() => { const sheet=document.querySelector('dialog.review-sheet'); for(const value of Array.from(sheet.querySelectorAll('input[name="review-category"]:checked'), input=>input.value))sheet.querySelector('input[name="review-category"][value="'+value+'"]').click(); sheet.querySelector('input[name="review-category"][value="typos-and-usage"]').click(); sheet.querySelector('input[name="review-scope"][value="whole"]').click(); sheet.querySelector('[data-review-action="prepare"]').click(); return true; })()`, 'stock-leaf-prepare');
    await launchReviewFromSheet(renderer, waitFor);
    const leafPrepared = (await renderer.evaluate(`window.ai7.inspectReviewWorkspace()`)).run;
    requireJourney(leafPrepared.categories.length === 1 && leafPrepared.categories[0].plan.units === SAMPLE1_UNITS &&
      leafPrepared.categories[0].plan.recomputed === SAMPLE1_UNITS && leafPrepared.influence.length === 0, 'stock-leaf-complete-scope');
    await waitFor(renderer, `document.querySelector('.review-workspace-card')?.dataset.reviewState==='settled'`, 'stock-leaf-settled', 180_000);
    const leafReviewed = (await renderer.evaluate(`window.ai7.inspectReviewWorkspace()`)).run;
    requireJourney(leafReviewed.findings.length === 2 && leafReviewed.findings.every((finding) => finding.anchorState === 'exact' && finding.markId !== null) &&
      leafReviewed.categories[0].excludedCount === 0, 'stock-leaf-validated-findings');
    const leafUsage = await renderer.evaluate(`window.ai7.inspectUsage({range:'all',groupBy:'book'})`);
    const leafRuns = leafUsage.rows.find((row) => row.key === leafBook.bookId).runs;
    const leafSourceRun = leafRuns.find(run => run.taskIntentId === leafPrepared.categories[0].taskIntentId);
    requireJourney(leafRuns.length === 1 && leafSourceRun !== undefined &&
      leafRuns.every(run => run.reviewRunId === leafPrepared.reviewRunId) && leafReviewed.synthesis?.state === 'completed',
    'stock-leaf-category-and-final-summary', leafRuns);
    const leafDetail = await renderer.evaluate(`window.ai7.inspectUsage({range:'all',groupBy:'book',runRecordId:${JSON.stringify(leafSourceRun.runRecordId)}})`);
    const leafReport = leafDetail.detail.report;
    requireJourney(leafReport.units.submitted === SAMPLE1_UNITS && leafReport.units.gaps === 0 && leafReport.units.retried === 0 &&
      leafReport.usagePerStage.units.requests === SAMPLE1_UNITS + 1 && leafReport.usagePerStage['assurance-sampling'].requests === 2 &&
      leafReport.usagePerStage['run-report-reflection'].requests === 1 && leafReport.assurance.state === 'closed' && leafReport.ifRedone.state === 'closed' &&
      loopback.observedRequests() === 0, 'stock-leaf-tools-and-parent-stages');

    at('dispatch-model-choice');
    // The fixture remains local. Chosen binding → actual card attribution is proved by captured ordinary L2 transport.
    await sidebarNavigate(renderer, SIDEBAR.settings, 'dispatch-choice-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'dispatch-choice-settings-ready');
    await waitFor(renderer, `document.querySelector('#main-editorial-credential')`, 'dispatch-choice-credential');
    await renderer.evaluate(`document.querySelector('[data-model-channel="${readyConnection.binding.providerId}"] input').click()`);
    syntheticSecret = randomBytes(48).toString('base64url');
    await fill(renderer, '#main-editorial-credential', syntheticSecret, 'dispatch-choice-placeholder');
    credentialMutationReached = true; credentialRemoved = false;
    await click(renderer, '保存并获取模型', 'dispatch-choice-enroll');
    await waitFor(renderer, `window.ai7.getModelServiceSettings().then(settings=>settings.roles.find(role=>role.roleId==='main-editorial')?.connection?.credentialOperationState==='ready')`, 'dispatch-choice-ready');
    // The official channel currently declares one offline model. As J-12 does, add an independently selected custom
    // fast-role model through Settings, so the chooser has a real second catalogue entry before taking the defaults below.
    await waitFor(renderer, `document.querySelector('[data-custom-flash-model-id]')`, 'dispatch-choice-custom-model');
    await fill(renderer, '[data-custom-flash-model-id]', 'account-future-model', 'dispatch-choice-catalogue-model');
    await assertRenderer(renderer, `(() => { const button=document.querySelector('[data-action="select-fast-role-model"]');if(!(button instanceof HTMLButtonElement)||button.disabled)return false;button.click();return true; })()`, 'dispatch-choice-catalogue-add');
    await waitFor(renderer, `window.ai7.getModelServiceSettings().then(settings=>settings.roles.find(role=>role.roleId==='fast-interaction')?.binding?.modelId==='account-future-model')`, 'dispatch-choice-catalogue-ready');
    const dispatchDefaults = await renderer.evaluate(`window.ai7.getModelServiceSettings().then(settings=>JSON.stringify(settings.roles.map(role=>[role.roleId,role.binding])))`);
    try {
      for (const [width, height] of [[1280, 800], [1008, 681]]) {
        // The admitted native file picker is one-use per product lifetime; renew that existing picker owner for each import.
        await closeOwnedBrowser();
        await launchForCleanup();
        await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'dispatch-choice-restart-ready');
        // Startup already owns this library paint. Navigating to the same destination starts another asynchronous
        // paint, which can remove the just-clicked import screen while its file has been staged.
        // The stock unit-child fixture admits first reviews. Each viewport starts a fresh Book, rather than asking that
        // composition to update the Book the preceding stock review already completed.
        const choiceBook = await importSample1(renderer, cancellation, true);
        at('dispatch-model-choice');
        await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'dispatch-choice-import-return');
        await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'dispatch-choice-import-library');
        await renderer.evaluate(`document.querySelector('button[data-book-id="${choiceBook.bookId}"]').click()`);
        await waitFor(renderer, `document.querySelector('[data-screen="editor"]')`, 'dispatch-choice-book');
        await renderer.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await openReviewDestination(renderer, 'dispatch-choice-review');
        await reviewAction(renderer, '[data-review-action="new-review"]', 'dispatch-choice-new');
        await waitFor(renderer, `document.querySelector('dialog.review-sheet')?.open===true && document.querySelector('dialog.review-sheet .dispatch-chooser select[aria-label="本次任务的模型"]')?.options.length>1`, 'dispatch-choice-sheet');
        await renderer.evaluate(`(() => {const sheet=document.querySelector('dialog.review-sheet');
          for(const box of sheet.querySelectorAll('input[name="review-category"]'))if(box.checked!==(box.value==='typos-and-usage')&&!box.disabled)box.click();
          sheet.querySelector('input[name="review-scope"][value="whole"]').click();})()`);
        // 0.8.0 stage one: the hand-typed account model has no level on record (模型默认 alone, its sentence in view); the model with
        // levels on record lists its own, and the level chosen for this review — a different one at each size — is what its launch freezes.
        const levelModel = await renderer.evaluate(`window.ai7.getModelServiceSettings().then(settings=>{const binding=settings.roles.find(role=>role.roleId==='main-editorial').binding,model=settings.channels.find(channel=>channel.route===binding.providerId).models.find(model=>model.modelId===binding.modelId);
          return {modelId:model.modelId,label:model.modelLabel,levels:model.supportedEfforts?.status==='supported'?model.supportedEfforts.levels:[]};})`);
        requireJourney(levelModel.levels.length>1, 'dispatch-choice-model-has-levels', levelModel);
        const level = levelModel.levels[width===1280 ? 0 : levelModel.levels.length-1];
        let unknownSeen = null, levelSeen = null;
        const unknownLabel = await chooseDispatch(renderer, waitFor, 'dialog.review-sheet .dispatch-chooser', 'dispatch-review-unknown', { model: 'account-future-model', seen: (facts) => { unknownSeen = facts; } });
        requireJourney(unknownLabel.includes('account-future-model') && !unknownLabel.includes('@') && JSON.stringify(unknownSeen.values)==='["off"]' && unknownSeen.selected==='off' &&
          unknownSeen.note===EFFORT_UNKNOWN_SENTENCE && unknownSeen.noteInside===true, 'dispatch-choice-unknown-default-only', unknownSeen);
        const chosenLabel = (await chooseDispatch(renderer, waitFor, 'dialog.review-sheet .dispatch-chooser', 'dispatch-review-pointer', { model: levelModel.label, effort: level, seen: (facts) => { levelSeen = facts; } })).replace(/^模型 .+? · /u,'').replace(/ ▾$/u,'');
        // The chooser's summary says the level as this mode shows a frozen label: its word in ordinary mode, its recorded name in developer mode.
        requireJourney(chosenLabel===await frozenModelWords(renderer, `${levelModel.label}@${level}`) && JSON.stringify(levelSeen.values)===JSON.stringify(['off', ...levelModel.levels]) && levelSeen.selected===level && levelSeen.note==='', 'dispatch-choice-model-and-effort', levelSeen);
        await waitFor(renderer, `document.querySelector('dialog.review-sheet [data-review-action="start"]')?.disabled===false`, 'dispatch-choice-selected-ready');
        await assertRenderer(renderer, `(() => {const button=document.querySelector('dialog.review-sheet [data-review-action="start"]'), bounds=button.getBoundingClientRect();return bounds.left>=0&&bounds.right<=innerWidth&&bounds.top>=0&&bounds.bottom<=innerHeight;})()`, 'dispatch-choice-start-visible');
        const before = new DatabaseSync(join(dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
        let snapshotsBefore;
        try { snapshotsBefore=before.prepare('SELECT count(*) n FROM task_launch_snapshots').get().n; } finally { before.close(); }
        const reviewRunId=await launchReviewFromSheet(renderer, waitFor, { width, height });
        await waitFor(renderer, `document.querySelector('.review-workspace-card')?.dataset.reviewState==='settled'`, 'dispatch-choice-settled', 180_000);
        const after = new DatabaseSync(join(dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
        try {
          requireJourney(after.prepare('SELECT count(*) n FROM task_launch_snapshots').get().n===snapshotsBefore+1 && after.prepare('SELECT count(*) n FROM task_launch_snapshots WHERE run_id=?').get(reviewRunId).n===1, 'dispatch-choice-one-launch');
          const frozen=JSON.parse(after.prepare('SELECT canonical_json FROM task_launch_snapshots WHERE run_id=?').get(reviewRunId).canonical_json);
          requireJourney(frozen.executionConfig.reasoningEffort===level && frozen.executionConfig.modelId===levelModel.modelId && frozen.binding.model===frozen.executionConfig.modelId, 'dispatch-choice-frozen');
        } finally { after.close(); }
        requireJourney(await renderer.evaluate(`window.ai7.getModelServiceSettings().then(settings=>JSON.stringify(settings.roles.map(role=>[role.roleId,role.binding])))`)===dispatchDefaults, 'dispatch-choice-role-defaults-unchanged');
        if(width===1008) {
          await reviewAction(renderer,'#task-drawer [data-task-drawer-control="close"]','dispatch-plan-close');
          await sidebarNavigate(renderer, SIDEBAR.settings, 'dispatch-plan-settings');
          await waitFor(renderer,`document.querySelector('[data-screen="model-service"] .settings-navigation')`,'dispatch-plan-settings-ready');
          await click(renderer,'帮助','dispatch-plan-help');
          await assertRenderer(renderer,`(() => {const input=document.querySelector('.help-developer-mode input');if(!input||input.disabled)return false;if(input.checked)input.click();return document.documentElement.dataset.technicalLayerVisible==='false';})()`,'dispatch-plan-ordinary');
          await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'dispatch-plan-library');
          await waitFor(renderer,`document.querySelector('[data-screen="landing"]')`,'dispatch-plan-library-ready');
          await renderer.evaluate(`document.querySelector('button[data-book-id="${choiceBook.bookId}"]').click()`);
          await waitFor(renderer,`document.querySelector('.editor-shell')`,'dispatch-plan-book');
          await openReviewDestination(renderer,'dispatch-plan-review');
          // 查看计划 replaces the former prepared card's plan route; after launch it reads editorial content only.
          for(const [planWidth,planHeight] of [[1280,800],[1008,681]]) {
            await renderer.send('Emulation.setDeviceMetricsOverride',{width:planWidth,height:planHeight,deviceScaleFactor:1,mobile:false});
            await reviewAction(renderer,'[data-review-action="view-plan"]',`dispatch-plan-open-${planWidth}`);
            await waitFor(renderer,`document.querySelector('#task-drawer')?.dataset.taskPlanRef===${JSON.stringify(reviewRunId)}`,`dispatch-plan-read-${planWidth}`);
            await assertRenderer(renderer,`(() => {const drawer=document.querySelector('#task-drawer'),text=drawer.innerText;return document.documentElement.dataset.technicalLayerVisible==='false' && !/[0-9a-f]{8}-[0-9a-f-]{27}/iu.test(text) && !/https?:\\/\\//u.test(text) && !drawer.querySelector('[data-task-drawer-control="start"],[data-task-drawer-control="update-plan"]');})()`,`dispatch-plan-editorial-only-${planWidth}`);
            // 状态卡 (Issue #1527): the finished Task in ordinary mode is its result in one sentence, how long it took, the model it ran on and
            // 查看结果 — at the wide window and at the Gate's. 查看结果 opens the result, and closing it brings the drawer back on the same Task.
            at('task-status-finished');
            await pointerClick(renderer,waitFor,'#task-drawer [data-task-drawer-mode="compact"]',`task-status-finished-run-view-${planWidth}`);
            await waitFor(renderer,statusCardExpression({ ended: true, model: await frozenModelWords(renderer, `${levelModel.label}@${level}`) }),`task-status-finished-card-${planWidth}`,30_000);
            // The card's own controls, by pointer: 查看计划 and 运行 go to the plan and back, and 查看结果 opens the result.
            await pointerClick(renderer,waitFor,'#task-drawer [data-task-drawer-control="full-link"]',`task-status-finished-plan-${planWidth}`);
            await waitFor(renderer,planViewExpression({ running: false }),`task-status-finished-plan-view-${planWidth}`,30_000);
            // #1616 (stage-4/5 rework R6): the review plan's 统合 step reads in the editor's words — 部分, 未完成的部分, 审阅偏好.
            await assertRenderer(renderer,`(() => {const text=document.querySelector('#task-drawer').innerText;return document.documentElement.dataset.technicalLayerVisible==='false' && text.includes('若覆盖多个部分') && text.includes('并说明未完成的部分、缩短与省略数量') && !/阅读范围|缺口|本社审阅偏好/u.test(text);})()`,`task-status-finished-plan-words-${planWidth}`);
            // 0.7.9 wording follow-up: the disclosure under 设为快速开始默认 says what it lists in the editor's words.
            await assertRenderer(renderer,`(() => {const summary=document.querySelector('#task-drawer .task-plan-default-rule-detail > summary');return summary instanceof HTMLElement && summary.getClientRects().length>0 && summary.innerText.trim()==='设为默认后会沿用哪些设置';})()`,`task-status-finished-default-rule-words-${planWidth}`);
            // Stage re-check (0.7.9): a Task that has run shows no PLAN-007 line to an ordinary editor.
            await assertRenderer(renderer,`(() => {const drawer=document.querySelector('#task-drawer'),footer=drawer.querySelector('.task-drawer-footer');return footer instanceof HTMLElement && getComputedStyle(footer).display==='none' && !/运行授权|这里只是计划/u.test(drawer.innerText);})()`,`task-status-finished-no-plan-line-${planWidth}`);
            await pointerClick(renderer,waitFor,'#task-drawer [data-task-drawer-mode="compact"]',`task-status-finished-back-to-run-${planWidth}`);
            await waitFor(renderer,statusCardExpression({ ended: true, model: await frozenModelWords(renderer, `${levelModel.label}@${level}`) }),`task-status-finished-card-again-${planWidth}`,30_000);
            await pointerClick(renderer,waitFor,'#task-drawer [data-task-drawer-control="view-result"]',`task-status-finished-result-${planWidth}`);
            await waitFor(renderer,`document.querySelector('.task-result-window [data-task-result-action="close"]') && document.querySelector('#task-drawer')?.hidden===true`,`task-status-finished-result-open-${planWidth}`);
            await pointerClick(renderer,waitFor,'.task-result-window [data-task-result-action="close"]',`task-status-finished-result-close-${planWidth}`);
            await waitFor(renderer,`document.querySelector('#task-drawer')?.hidden===false && document.querySelector('#task-drawer')?.dataset.taskPlanRef===${JSON.stringify(reviewRunId)} && document.querySelector('.task-result-window')===null`,`task-status-finished-back-${planWidth}`);
            await reviewAction(renderer,'#task-drawer [data-task-drawer-control="close"]',`dispatch-plan-close-${planWidth}`);
          }
          await renderer.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
        }
        await sidebarNavigate(renderer, SIDEBAR.destination('tasks'), 'dispatch-choice-tasks');
        await waitFor(renderer, `Array.from(document.querySelectorAll('.task-overview-card')).some(card=>card.dataset.taskItem?.includes('${reviewRunId}')&&card.querySelector('.task-overview-model')?.textContent===${JSON.stringify(await frozenModelWords(renderer, `${levelModel.label}@${level}`))})`, 'dispatch-choice-frozen-task-row');
        // #1616 (stage-4/5 rework R6): on 任务, in ordinary mode, a finished analysis that left parts unread counts them in the editor's words.
        if (width===1008) await waitFor(renderer, `(() => { const text=document.querySelector('[data-screen="task-overview"]')?.innerText??''; return document.documentElement.dataset.technicalLayerVisible==='false' && /已完成 · \\d+ 个部分中有 \\d+ 个没有读成/u.test(text) && !text.includes('单元未读成'); })()`, 'dispatch-choice-task-card-words');
      }
    } finally { await renderer.send('Emulation.clearDeviceMetricsOverride'); }

    at('retained-finding-sources');
    await checkRetainedFindingSources({ renderer, waitFor, assertRenderer, requireJourney, press: pressInWindow }, dataRoot, ROOT, runRoot, browserRecord);
  } finally {
    finalCleanupRequested = true;
    try { await cancellation.cleanup(); } finally { cancellation.dispose(); }
  }
}

await main().catch((error) => {
  reportJourneyFailure('J-04', location, error);
  if (runnerLifecycleIncomplete) process.stderr.write('', () => process.exit(1));
});
