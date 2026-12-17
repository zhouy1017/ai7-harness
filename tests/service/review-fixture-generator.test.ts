import { LOCAL_TOOL_DECLARATION_NAMES } from '../../src/service/provider/local-tools.js';
import { spawnSync } from 'node:child_process';
import { withModelClarification } from '../../src/service/provider/clarification-contract.js';
import { canonicalJson, graphemeCount, sha256Hex } from '../../src/service/analysis/canonical.js';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { synthesisMessage, type SynthesisInput } from '../../src/service/review/run-synthesis-contract.js';
import { sample1SynthesisAnswer } from '../support/review-synthesis-answer.js';
import { factualReviewKindDefinition, factualReviewLevelDefinition } from '../../src/service/analysis/kind-definition.js';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
// The generator of `sample1-review-cross-chapter-authored`, using the original #417 authored fixture as input. The findings below are
// the authored part: each was written after reading one Analysis Unit of exact `sample1` (ADR 0043), and
// each quotation is a verbatim substring of the block it names, except the four that are meant not to
// anchor. Everything else in the fixture — every request digest, and the answers to the assurance sample
// and the Run Report reflection those Runs send — depends on the four categories' frozen contracts and
// on the findings themselves, so it is derived by driving the real path until no Run asks anything new.
//
// Ordinary service tests check the committed fixture without writing, in ONE pass (a fixed-point check, see the comment at
// the check). The full derivation from the predecessor — three to four passes, until no Run asks anything new — runs behind
// AI7_FULL_REVIEW_FIXTURE_DERIVATION=1, which a change to the fixture's inputs must run once; writing implies it. After a
// clause, label or 工序 changes, explicitly write the provider-free derivation with
//   AI7_REGENERATE_REVIEW_FIXTURE=1 pnpm exec vitest run tests/service/review-fixture-generator.test.ts tests/unit/editorial-evidence.test.ts --no-file-parallelism -t 'generates the authored|refreshes the overlap|authors the synthetic|authors the stock|regeneration preserves'
// and review the fixture's diff like any other change.
import { randomUUID } from 'node:crypto';
import { cpSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, expect, it } from 'vitest';
import { EditorialStore } from '../../src/service/store.js';
import { resolveSourceCheckoutLaunchPolicy } from '../../src/service/launch-policy.js';
import { BaselineAnalysisExecutionOwner } from '../../src/service/analysis/execution.js';
import {
  ASSURANCE_SAMPLING_PROMPT_CONTRACT_DIGEST,
  assuranceSampleDigest,
  assuranceSamplingRequestDigest,
} from '../../src/service/analysis/assurance-sampling-contract.js';
import { RUN_REPORT_REFLECTION_PROMPT_CONTRACT_DIGEST, runReportReflectionRequestDigest } from '../../src/service/analysis/run-report-contract.js';
import type { AnalysisKindDefinition, AnalysisReductionResult } from '../../src/service/analysis/kind-definition.js';
import { locateQuotation } from '../../src/service/analysis/factual-review-contract.js';
import { historicalReviewCategoryDefinitions, reviewCategoryKindDefinition } from '../../src/service/review/review-category-kind.js';
import { REVIEW_CATEGORY_UNIT_RESULT_SCHEMA, REVIEW_CROSS_CHAPTER_RESULT_SCHEMA, reviewCategoryContract, reviewCategoryContractDigest, reviewCategoryRequestDigest, parseReviewCrossChapterMessage, reviewCrossChapterFixtureDigest, type ReviewUnitFinding } from '../../src/service/review/review-category-contract.js';
import { reviewBaselineSource } from '../../src/service/review/review-leads.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { fixtureEntryKey, loadModelFixture, parseModelFixture, type ModelFixtureEntry, type ResolvedModelFixture } from '../../src/service/provider/model-fixture.js';
import { BASELINE_ANALYSIS_TASK_GOAL, BASELINE_ANALYSIS_MODE_GOALS, type CoverageManifestProjection, type LaunchPolicyProjection, type ReviewCategoryProjection, type ReviewCategoryTaskRequest } from '../../src/shared/protocol.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';
import { LITERARY_EXPRESSION, PLOT_CONSISTENCY, STYLE_AND_FORMAT, TYPOS_AND_USAGE } from '../support/review-categories.js';
import { importSample1Book, pinEditorialWorkspaceProfileRevision2, recordMissingCredentialConnection, requireExactSample1 } from '../support/sample1-baseline.js';

// One explicit model-request capability per test application.
// Registered first: the stack-ordered final hook runs after existing consumer teardown.
let requestGovernor: ModelRequestGovernor;
beforeEach(() => { requestGovernor = new ModelRequestGovernor(); });
afterEach(async () => { requestGovernor.close(); await requestGovernor.whenIdle(); });

const FIXTURE_IDENTITY = 'sample1-review-cross-chapter-authored';
const FIXTURE_BASE = 'sample1-baseline-transient-retry';
const FIXTURE_PATH = resolve(fileURLToPath(new URL('../fixtures/model/', import.meta.url)), `${FIXTURE_IDENTITY}.json`);
const J04_EDIT_SUFFIX = '，J-04 结果集形成后的确认编辑';
// J-04 appends a second sentence to the same block before it opens 审阅, so the Review Run it starts
// reads unit 1 with both (Issue #417).
const J04_SECOND_EDIT_SUFFIX = '，J-04 计划版本形成后的确认编辑';
const J16_EDIT_SUFFIX = '〔离开前刚写下的字〕';
const ZERO = '一九九○年代';

const NOTE_ZERO = '汉字数字中的零应写作“〇”，不用圆圈符号“○”。';
const NOTE_SERIAL = '章节序号单独成段但未设为标题样式，与全书的标题层级体例不一致。';
const NOTE_WEEK = '对话中的时间表述需与全书的数字和时间用法保持一致。';
const NOTE_LAKE = '句末可以更凝练，收束更有余味。';

type Authored = Record<string, Record<number, ReviewUnitFinding[]>>;
const AUTHORED: Authored = {
  'typos-and-usage': {
    1: [
      { quote: '比较特别卜算', blockOrdinal: 10, severity: 'must', note: '“特别”与“卜算”之间缺少结构助词“的”。', replacement: '比较特别的卜算', clauseId: 'typos-and-usage/1' },
      { quote: ZERO, blockOrdinal: 15, severity: 'should', note: NOTE_ZERO, replacement: '一九九〇年代', clauseId: 'typos-and-usage/3' },
    ],
    2: [
      { quote: ZERO, blockOrdinal: 1, severity: 'should', note: NOTE_ZERO, replacement: '一九九〇年代', clauseId: 'typos-and-usage/3' },
      { quote: '一九八○年代', blockOrdinal: 7, severity: 'should', note: NOTE_ZERO, replacement: '一九八〇年代', clauseId: 'typos-and-usage/3' },
    ],
    3: [
      { quote: '邮证法', blockOrdinal: 18, severity: 'must', note: '“邮证法”应为“邮政法”。', replacement: '邮政法', clauseId: 'typos-and-usage/1' },
      { quote: '古怪', blockOrdinal: 18, occurrence: 2, severity: 'note', note: '同一段内“古怪”重复出现，可酌情替换其一。', replacement: '奇怪' },
      { quote: '古怪', blockOrdinal: 18, severity: 'note', note: '重复词未指定出现次序，供编辑逐条确认。', replacement: '奇异' },
    ],
    4: [{ quote: '马跃之上第一次谈恋爱', blockOrdinal: 14, severity: 'must', note: '“上”字多余，疑为衍文。', replacement: '马跃之第一次谈恋爱', clauseId: 'typos-and-usage/1' }],
    5: [{ quote: '一路上与好好聊聊天', blockOrdinal: 6, severity: 'must', note: '介词“与”后缺少宾语，句子成分残缺。', replacement: '一路上与曾本之好好聊聊天', clauseId: 'typos-and-usage/2' }],
    6: [], 7: [], 8: [],
  },
  'style-and-format': {
    1: [
      { quote: '《青铜重器》之一', blockOrdinal: 2, severity: 'note', note: '丛书名与序次的著录格式需与版权页、封面保持一致。', clauseId: 'style-and-format/3' },
      { quote: '壹', blockOrdinal: 4, severity: 'should', note: NOTE_SERIAL, clauseId: 'style-and-format/1' },
    ],
    2: [{ quote: '周一下午四点十分', blockOrdinal: 8, severity: 'note', note: '时间表述的数字用法（汉字或阿拉伯数字）需在全书范围内统一。', clauseId: 'style-and-format/2' }],
    3: [],
    4: [
      { quote: '拯之承启！', blockOrdinal: 6, severity: 'note', note: '甲骨文释文的呈现方式（是否加引号或改用其他字体）全书需统一。', clauseId: 'style-and-format/3' },
      { quote: '贰', blockOrdinal: 9, severity: 'should', note: NOTE_SERIAL, clauseId: 'style-and-format/1' },
      { quote: '上个星期', blockOrdinal: 17, severity: 'note', note: NOTE_WEEK, clauseId: 'style-and-format/2' },
    ],
    5: [{ quote: '上个星期', blockOrdinal: 1, severity: 'note', note: NOTE_WEEK, clauseId: 'style-and-format/2' }],
    6: [],
    7: [
      { quote: '一九七八年出土', blockOrdinal: 2, severity: 'note', note: '年份的数字用法需与全书体例统一。', clauseId: 'style-and-format/2' },
      { quote: '一九六六年', blockOrdinal: 17, severity: 'note', note: '年份的数字用法需与全书体例统一。', clauseId: 'style-and-format/2' },
    ],
    8: [],
  },
  'literary-expression': {
    1: [],
    2: [
      { quote: '极端少数之人', blockOrdinal: 2, severity: 'should', note: '“极端少数之人”搭配生硬，可改为更自然的说法。', replacement: '极少数人', clauseId: 'literary-expression/1' },
      { quote: '悄无声息地沉入湖底', blockOrdinal: 11, severity: 'note', note: NOTE_LAKE, replacement: '悄然沉入湖底', clauseId: 'literary-expression/2' },
    ],
    3: [
      { quote: '悄无声息地沉入湖底', blockOrdinal: 1, severity: 'note', note: NOTE_LAKE, replacement: '悄然沉入湖底', clauseId: 'literary-expression/2' },
      { quote: '秀色诱人的湖水', blockOrdinal: 2, severity: 'note', note: '“秀色诱人”略显俗套，可换用更贴合春日湖景的说法。', replacement: '波光潋滟的湖水', clauseId: 'literary-expression/2' },
    ],
    4: [],
    5: [{ quote: '更难的难题', blockOrdinal: 5, severity: 'should', note: '“更难的难题”用词重复。', replacement: '更棘手的难题', clauseId: 'literary-expression/1' }],
    6: [
      { quote: '像风一样流畅', blockOrdinal: 5, severity: 'note', note: '比喻可以更具体。', replacement: '像风一样轻快', clauseId: 'literary-expression/2' },
      { quote: '有诗意很优雅地戳着', blockOrdinal: 5, severity: 'should', note: '两个状语并列缺少连接，节奏不顺。', replacement: '既有诗意又很优雅地戳着', clauseId: 'literary-expression/1' },
    ],
    7: [{ quote: '不敢笑,又不能不笑', blockOrdinal: 18, severity: 'note', note: '此处应使用全角逗号。', replacement: '不敢笑，又不能不笑' }],
    8: [{ quote: '原样退出来', blockOrdinal: 2, severity: 'note', note: '“退出来”可改为更贴切的动词。', replacement: '原样抽出来', clauseId: 'literary-expression/1' }],
  },
  'plot-consistency': {
    1: [{ quote: '《青铜重器》之一', blockOrdinal: 2, severity: 'note', note: '系列名称首次出现；请核对后文作品称谓是否保持一致。', clauseId: 'plot-consistency/1' }],
    2: [{ quote: '一九八○年代', blockOrdinal: 7, severity: 'should', note: '死亡年份与后文来信时间需要对照；先作为未解线索保留。', clauseId: 'plot-consistency/1' }],
    3: [
      { quote: '梦中的那一声沉雷', blockOrdinal: 5, severity: 'note', note: '梦境与现场的界线尚待后文交代，请复核这条叙事线索。', clauseId: 'plot-consistency/1' },
      { quote: '他将眼前的景物', blockOrdinal: 4, severity: 'note', note: '此处观察与此前梦境的衔接需要后文核对。', clauseId: 'plot-consistency/1' },
    ],
    4: [], 5: [], 6: [], 7: [], 8: [],
  },
};

/** What each authored quotation is meant to be once Reference Integrity has looked: `unique` unless stated. */
const EXPECTED_STATE: Record<string, 'not-found' | 'ambiguous'> = {
  'typos-and-usage:3:1': 'not-found',
  'typos-and-usage:3:3': 'ambiguous',
  'style-and-format:7:1': 'not-found',
  'literary-expression:6:1': 'not-found',
};

const DEFINITIONS = [TYPOS_AND_USAGE, STYLE_AND_FORMAT, LITERARY_EXPRESSION, PLOT_CONSISTENCY].map((input) => ({ input, definition: reviewCategoryKindDefinition(input) }));
const byCategory = new Map(DEFINITIONS.map((entry) => [entry.input.categoryId, entry.definition] as const));

interface Labelled { entry: ModelFixtureEntry; group: number; order: string }
const entries = new Map<string, Labelled>();
const refreshedRequests = new Map<string, string>();
const controlRequests = new Set<string>();
const j16Keys = new Set<string>();
const j16SharedKeys = new Set<string>();
const activeFixtureEntries = new Set<Map<string, ModelFixtureEntry>>();
const emittedFiles = new Map<string, string>();
const regenerating = process.env['AI7_REGENERATE_REVIEW_FIXTURE'] === '1';
const fullDerivation = regenerating || process.env['AI7_FULL_REVIEW_FIXTURE_DERIVATION'] === '1';
async function readFixture(path: string, encoding: 'utf8'): Promise<string> {
  return emittedFiles.get(path) ?? await readFile(path, encoding);
}
async function emitFixture(path: string, contents: string, encoding: 'utf8'): Promise<void> {
  emittedFiles.set(path, contents);
  if (regenerating) await writeFile(path, contents, encoding);
}
let additions = 0;

function refreshRepeatedFinding(entry: ModelFixtureEntry): ModelFixtureEntry {
  if (entry.response.kind !== 'unit-result') return entry;
  let result;
  try { result = JSON.parse(entry.response.text); } catch { return entry; }
  if (result.unitOrdinal !== 3 || !Array.isArray(result.findings) || !result.findings.some((finding: ReviewUnitFinding) => finding.quote === '古怪' && finding.replacement === '奇怪')) return entry;
  result.findings = result.findings.map((finding: ReviewUnitFinding) => finding.quote === '古怪' && finding.replacement === '奇怪' ? { ...finding, occurrence: 2 } : finding);
  if (!result.findings.some((finding: ReviewUnitFinding) => finding.quote === '古怪' && finding.occurrence === undefined)) result.findings.push(AUTHORED['typos-and-usage']![3]![2]);
  return { ...entry, response: { ...entry.response, text: JSON.stringify(result) } };
}

function add(entry: ModelFixtureEntry, group: number, order: string): void {
  entry = refreshRepeatedFinding(entry);
  const key = fixtureEntryKey(entry.unitOrdinal, entry.requestDigest);
  if (order.startsWith('j16')) {
    j16SharedKeys.add(key);
    if (!entries.has(key)) j16Keys.add(key);
  }
  if (entries.has(key)) return;
  entries.set(key, { entry, group, order });
  fixture.entries.set(key, entry);
  for (const active of activeFixtureEntries) if (!active.has(key)) active.set(key, entry);
  additions += 1;
}

const fixture: ResolvedModelFixture & { entries: Map<string, ModelFixtureEntry> } = {
  identity: FIXTURE_IDENTITY,
  description: 'generator',
  provenance: 'authored',
  lineage: [{ identity: FIXTURE_IDENTITY, sha256: 'e'.repeat(64) }],
  entries: new Map(),
  sha256: 'f'.repeat(64),
};

function authoredFindings(categoryId: string, unitOrdinal: number, variant: string): ReviewUnitFinding[] {
  if (variant === 'j16' && categoryId === 'plot-consistency' && unitOrdinal === 1) return [{
    quote: J16_EDIT_SUFFIX, blockOrdinal: 1, severity: 'note', clauseId: 'plot-consistency/1',
    note: '新增说明与正文的叙事关系需核对；保留为编辑判断的线索。',
  }];
  return AUTHORED[categoryId]![unitOrdinal]!;
}

function unitEntry(categoryIndex: number, categoryId: string, definition: AnalysisKindDefinition, unitOrdinal: number, unitDigest: string, variant: string): void {
  const findings = authoredFindings(categoryId, unitOrdinal, variant);
  if (categoryId === 'typos-and-usage' && unitOrdinal === 1) controlRequests.add(definition.requestDigest(unitOrdinal, unitDigest));
  const category = DEFINITIONS.find((entry) => entry.input.categoryId === categoryId)!.input;
  const variants = historicalReviewCategoryDefinitions(category, 2);
  for (let index = 0; index < 2; index += 1) {
    refreshedRequests.set(variants[index + 2]!.requestDigest(unitOrdinal, unitDigest), variants[index]!.requestDigest(unitOrdinal, unitDigest));
    refreshedRequests.set(withModelClarification(variants[index + 2]!).requestDigest(unitOrdinal, unitDigest), withModelClarification(variants[index]!).requestDigest(unitOrdinal, unitDigest));
    // Authored fixtures also contain the earlier, unshipped #1471 prompt (4f46c0e8).
    // Reconstruct its exact request pin so retry stimuli remain attached after wording repairs.
    const contract = reviewCategoryContract(category, 2, index === 0 ? [] : [...LOCAL_TOOL_DECLARATION_NAMES].sort((left, right) => left.localeCompare(right, 'en')));
    const priorContract = { ...contract, systemPrompt: contract.systemPrompt.replace('只覆盖有问题的文字。', '只覆盖有问题的文字，并且在该内容块中只出现一次。') };
    const priorDigest = reviewCategoryContractDigest(priorContract);
    const prior = { ...variants[index]!, systemPrompt: priorContract.systemPrompt, promptContractDigest: priorDigest,
      requestDigest: (ordinal: number, digest: string) => reviewCategoryRequestDigest(priorDigest, categoryId, ordinal, digest) };
    refreshedRequests.set(prior.requestDigest(unitOrdinal, unitDigest), variants[index]!.requestDigest(unitOrdinal, unitDigest));
    refreshedRequests.set(withModelClarification(prior).requestDigest(unitOrdinal, unitDigest), withModelClarification(variants[index]!).requestDigest(unitOrdinal, unitDigest));
    const previousContract = { ...contract, systemPrompt: priorContract.systemPrompt
      .replace('只覆盖有问题的文字，并且在该内容块中只出现一次。', '只覆盖有问题的文字，避免无关文字。')
      .replace('优先选用在该内容块中只出现一次的引文；无法做到时，必须给出 occurrence 整数，表示第几次出现', '若引文在该内容块中出现多次，必须给出 occurrence，表示第几次出现') };
    const previousDigest = reviewCategoryContractDigest(previousContract);
    const previous = { ...variants[index]!, systemPrompt: previousContract.systemPrompt, promptContractDigest: previousDigest,
      requestDigest: (ordinal: number, digest: string) => reviewCategoryRequestDigest(previousDigest, categoryId, ordinal, digest) };
    refreshedRequests.set(previous.requestDigest(unitOrdinal, unitDigest), variants[index]!.requestDigest(unitOrdinal, unitDigest));
    refreshedRequests.set(withModelClarification(previous).requestDigest(unitOrdinal, unitDigest), withModelClarification(variants[index]!).requestDigest(unitOrdinal, unitDigest));

  }

  const requestDigest = definition.requestDigest(unitOrdinal, unitDigest);
  // The predecessor is authored input: retain its answer and usage when only its request wording changed.
  const previous = [...entries.values()].find(({ entry }) => entry.unitOrdinal === unitOrdinal && refreshedRequests.get(entry.requestDigest) === requestDigest)?.entry;
  add({
    unitOrdinal,
    requestDigest,
    attempt: null,
    contentDigest: null,
    response: previous?.response ?? {
      kind: 'unit-result',
      text: JSON.stringify({ schema: REVIEW_CATEGORY_UNIT_RESULT_SCHEMA, unitOrdinal, findings }),
      usage: { inputTokens: 1400 + unitOrdinal * 30, outputTokens: 60 + findings.length * 70 },
    },
  }, categoryIndex * 10, `${variant}:${String(unitOrdinal).padStart(2, '0')}`);
}

function manifestEntries(manifest: CoverageManifestProjection, variant: string): void {
  DEFINITIONS.forEach(({ input, definition }, index) => {
    if (variant === 'j16' && input.categoryId !== 'plot-consistency') return;
    for (const unit of manifest.units) unitEntry(index, input.categoryId, definition, unit.ordinal, unit.digest, variant);
  });
}

const SAMPLING_REASON = '引文经引文完整性逐字定位于其所声明的内容块，内容块按原样支持该发现的提法与定位。';
const REFLECTION_TEXT = JSON.stringify({
  schema: 'ai7.analysis.run-report-reflection-result/1',
  items: [
    { suggestion: '下一次运行可以维持当前的单元预算不变，本次没有任何单元因预算而失败。', basis: '账目中没有适配器失败或契约无效的缺口，计划内调整次数为 0。' },
    { suggestion: '未能形成发现的条目下一轮可要求模型给出更短、在内容块内唯一的引文，而不是重审整个单元。', basis: '账目按排除原因分别记录了未能定位的条数，已定位的发现按严重度分别计数。' },
    { suggestion: '稿件变化后优先只审改动过的单元，未改动的已审单元按血缘复用即可。', basis: '账目记录了本次提交、复用与未进入范围的单元数，复用单元不产生模型用量。' },
  ],
});

/** A committed entry no harvested Run requests must be exactly the answer the generator authors for its kind: nothing else may be kept. */
function expectKeptAnswer(entry: ModelFixtureEntry): void {
  const where = 'kept entry ' + entry.requestDigest.slice(0, 12);
  expect(entry.unitOrdinal, where).toBe(0);
  expect(entry.response.kind, where).toBe('unit-result');
  const response = entry.response as { kind: 'unit-result'; text: string; usage: { inputTokens: number; outputTokens: number } };
  const schema = (JSON.parse(response.text) as { schema?: string }).schema;
  if (schema === 'ai7.analysis.run-report-reflection-result/1') {
    expect(response, where).toEqual({ kind: 'unit-result', text: REFLECTION_TEXT, usage: { inputTokens: 900, outputTokens: 210 } });
    return;
  }
  expect(schema, where + ' is neither a reflection nor an assurance-sampling answer').toBe('ai7.analysis.assurance-sampling-result/1');
  const listed = (JSON.parse(response.text) as { dispositions: unknown[] }).dispositions.length;
  expect(listed, where).toBeGreaterThan(0);
  expect(response.text, where).toBe(JSON.stringify({ schema, dispositions: Array.from({ length: listed }, (_, index) => ({ ref: '{{ref:' + (index + 1) + '}}', disposition: '成立', reason: SAMPLING_REASON })) }));
  const unit = (response.usage.inputTokens - 1600) / 30;
  expect(Number.isInteger(unit) && unit >= 1 && unit <= 8 && response.usage.outputTokens === 40 + listed * 60, where + ' usage').toBe(true);
}

function harvest(categoryIndex: number, definition: AnalysisKindDefinition, settled: ReviewCategoryProjection, label: string, store: EditorialStore, variant: string): { closed: boolean } {
  const revision = settled.resultSetRevision!;
  const manifest = settled.coverageManifest!;
  if (definition.crossUnit?.step !== undefined) {
    const gaps = new Set(revision.gaps.map((gap) => gap.unitOrdinal));
    const outcomes = manifest.units.filter((unit) => !gaps.has(unit.ordinal)).map((unit) => {
      const parsed = definition.parseUnitResult(JSON.stringify({ schema: REVIEW_CATEGORY_UNIT_RESULT_SCHEMA, unitOrdinal: unit.ordinal,
        findings: authoredFindings(revision.category.categoryId, unit.ordinal, variant) }), unit);
      if (!parsed.ok) throw new Error('AUTHORED_UNIT_INVALID');
      return { state: 'closed' as const, unitOrdinal: unit.ordinal, result: parsed.result };
    });
    const blocks = new Map(store.baselineAnalysisLedger.readRevisionBlocks(manifest.manuscript.manuscriptId, manifest.manuscript.revisionId).map((block) => [block.blockId, block]));
    const input = parseReviewCrossChapterMessage(definition.crossUnit.step.buildMessage(outcomes, manifest.units.length, { manifest, blocks }))!;
    // Authored, bounded evidence only: compare the two numbered headings, or retain the stated dream/scene question.
    const chosen = input.evidence.filter((entry) => revision.category.categoryId === 'style-and-format'
      ? ['壹', '贰'].includes(entry.quote) : entry.quote === (variant === 'j16' ? J16_EDIT_SUFFIX : '梦中的那一声沉雷'));
    add({ unitOrdinal: 0, requestDigest: reviewCrossChapterFixtureDigest(input), attempt: null, contentDigest: null,
      response: { kind: 'unit-result', usage: { inputTokens: 800, outputTokens: 80 }, text: JSON.stringify({ schema: REVIEW_CROSS_CHAPTER_RESULT_SCHEMA,
        findings: chosen.length === 0 ? [] : [{ anchorRef: chosen[0]!.ref, evidenceRefs: chosen.map((entry) => entry.ref), severity: 'note',
          note: variant === 'j16' ? '所选段落的新添说明需与原文区分，留给编辑核对。' : revision.category.categoryId === 'style-and-format' ? '章序使用大写数字，请统一标题层级与呈现。' : '梦境与现场的衔接仍待后文交代；保留这条线索供编辑核对。',
          clauseId: `${revision.category.categoryId}/1` }] }) } }, categoryIndex * 10 + 3, label);
  }
  const candidates = definition.assurance!.candidates({ components: { findings: revision.findings } } as unknown as AnalysisReductionResult);
  expect(candidates.length).toBeLessThanOrEqual(30);
  const byUnit = new Map<number, typeof candidates[number][]>();
  for (const candidate of candidates) byUnit.set(candidate.unitOrdinal, [...(byUnit.get(candidate.unitOrdinal) ?? []), candidate]);
  for (const [unitOrdinal, listed] of [...byUnit].sort(([left], [right]) => left - right)) {
    const unit = manifest.units[unitOrdinal - 1]!;
    add({
      unitOrdinal: 0,
      requestDigest: assuranceSamplingRequestDigest(ASSURANCE_SAMPLING_PROMPT_CONTRACT_DIGEST, unitOrdinal, unit.digest, assuranceSampleDigest(listed)),
      attempt: null,
      contentDigest: null,
      response: {
        kind: 'unit-result',
        text: JSON.stringify({
          schema: 'ai7.analysis.assurance-sampling-result/1',
          dispositions: listed.map((_candidate, index) => ({ ref: `{{ref:${index + 1}}}`, disposition: '成立', reason: SAMPLING_REASON })),
        }),
        usage: { inputTokens: 1600 + unitOrdinal * 30, outputTokens: 40 + listed.length * 60 },
      },
    }, categoryIndex * 10 + 1, `${label}:${String(unitOrdinal).padStart(2, '0')}`);
  }
  const sample = revision.assuranceSample;
  const sampleFinal = sample.state === 'closed' || (sample.state === 'not-run' && candidates.length === 0);
  const report = settled.taskOutcome!.report!;
  if (sampleFinal) {
    add({
      unitOrdinal: 0,
      requestDigest: runReportReflectionRequestDigest(RUN_REPORT_REFLECTION_PROMPT_CONTRACT_DIGEST, report.accountingDigest),
      attempt: null,
      contentDigest: null,
      response: { kind: 'unit-result', text: REFLECTION_TEXT, usage: { inputTokens: 900, outputTokens: 210 } },
    }, categoryIndex * 10 + 2, label);
  }
  return { closed: sampleFinal && report.ifRedone.state === 'closed' && (definition.crossUnit === null || revision.reducerClosure.stages.some((stage) => stage.stage === 'cross-chapter-consistency' && stage.state === 'closed')) };
}

let roots: ServiceTestRoots;
let launchPolicy: LaunchPolicyProjection;

/** A case starts with nothing of an earlier one, including the maps an earlier case registered and a timed-out one never removed. */
function resetGeneratorState(): void {
  entries.clear(); refreshedRequests.clear(); controlRequests.clear(); j16Keys.clear(); j16SharedKeys.clear(); fixture.entries.clear(); emittedFiles.clear();
  activeFixtureEntries.clear();
}

beforeEach(async () => {
  resetGeneratorState();
  roots = await createSeededServiceTestRoots('ai7-s69-generate-');
  launchPolicy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot);
});
afterEach(async () => { await roots.dispose(); });

// Every scenario reads the same freshly imported sample1 Book with Revision 2 pinned and one missing-credential connection. That
// state is built once (#1537) and cloned into each scenario's own data root, so a scenario still opens its own store and no
// state is shared between scenarios; the import path itself stays proven by the many tests that run it.
let seededBook: Promise<{ seedRoots: ServiceTestRoots; imported: { bookId: string; manuscriptId: string; branchId: string; revisionId: string } }> | null = null;
function seedBook() {
  seededBook ??= (async () => {
    const seedRoots = await createSeededServiceTestRoots('ai7-s69-generate-seed-');
    const store = await EditorialStore.open(seedRoots.dataRoot, seedRoots.codeRoot);
    try {
      const imported = await importSample1Book(store, seedRoots.codeRoot, 'S69 夹具生成');
      await pinEditorialWorkspaceProfileRevision2(store, imported.bookId);
      recordMissingCredentialConnection(store, 'S69 主编辑连接');
      store.markCleanShutdown();
      return { seedRoots, imported };
    } finally { store.close(); }
  })();
  return seededBook;
}
afterAll(async () => { if (seededBook !== null) await (await seededBook.catch(() => null))?.seedRoots.dispose(); });

async function withBook<T>(body: (context: { store: EditorialStore; owner: BaselineAnalysisExecutionOwner; dataRoot: string; bookId: string; manuscriptId: string; branchId: string; revisionId: string; routedEntries: ReadonlyMap<string, ModelFixtureEntry> }) => Promise<T>, baselineFixture?: ResolvedModelFixture, inheritGeneratedEntries = true, ownProfile = false): Promise<T> {
  const seed = await seedBook();
  const scenarioRoots = await createSeededServiceTestRoots('ai7-s69-generate-scenario-');
  cpSync(seed.seedRoots.dataRoot, scenarioRoots.dataRoot, { recursive: true });
  const stockAnswers = [...entries.values()].filter(({ order }) => order === 'synthesis-leaf').map(({ entry }) => ({ ...entry, attempt: 1 }));
  const routedFixture = baselineFixture === undefined ? fixture : ownProfile
    ? { ...baselineFixture, entries: new Map([...baselineFixture.entries, ...stockAnswers.map(entry => [fixtureEntryKey(entry.unitOrdinal, entry.requestDigest, 1), entry] as const)]) }
    : inheritGeneratedEntries ? { ...fixture, entries: new Map([...fixture.entries, ...baselineFixture.entries]) } : baselineFixture;
  const store = await EditorialStore.open(scenarioRoots.dataRoot, scenarioRoots.codeRoot, {
    induceUnprovableReconciliation: false,
    persistLegacyReviewedDraft: false,
    induceReimportProofTamper: false,
    induceAbandonObjectRemovalFailure: false,
    interruptAfterAbandonObjectRemoval: false,
    baselineAnalysisRoute: { fixtureIdentity: routedFixture.identity, fixtureSha256: routedFixture.sha256, fixtureLineage: routedFixture.lineage },
  });
  const owner = new BaselineAnalysisExecutionOwner({ requestGovernor, ledger: store.baselineAnalysisLedger, launchPolicy, fixture: routedFixture, secretResolver: { resolve: async () => null } });
  // A private stock map (ownProfile) must never receive the generator's entries: they carry no attempt, which the stock fixture refuses.
  const registered = inheritGeneratedEntries && !ownProfile;
  if (registered) activeFixtureEntries.add(routedFixture.entries as Map<string, ModelFixtureEntry>);
  try {
    const result = await body({ store, owner, dataRoot: scenarioRoots.dataRoot, routedEntries: routedFixture.entries, ...seed.imported });
    store.markCleanShutdown();
    return result;
  } finally {
    await owner.dispose();
    if (registered) activeFixtureEntries.delete(routedFixture.entries as Map<string, ModelFixtureEntry>);
    store.close();
    await scenarioRoots.dispose();
  }
}

async function run(
  context: { store: EditorialStore; owner: BaselineAnalysisExecutionOwner; bookId: string },
  categoryId: string,
  request: ReviewCategoryTaskRequest,
  label: string,
  variant: string,
): Promise<{ settled: ReviewCategoryProjection; closed: boolean }> {
  const base = DEFINITIONS.find((entry) => entry.input.categoryId === categoryId)!.input;
  const definition = base.crossChapter === undefined ? byCategory.get(categoryId)!
    : reviewCategoryKindDefinition({ ...base, crossChapter: { baseline: reviewBaselineSource(context.store.inspectBaselineAnalysis(context.bookId).resultSetRevision) } });
  const categoryIndex = DEFINITIONS.findIndex((entry) => entry.input.categoryId === categoryId);
  let progress = context.store.createReviewCategoryPreparationWork(context.bookId, definition, request, launchPolicy);
  while (!progress.done) progress = context.store.advanceReviewCategoryPreparationWork(definition, progress.workId!);
  const prepared = progress.projection!;
  manifestEntries(prepared.coverageManifest!, variant);
  const authorized = context.store.authorizeReviewCategory(context.bookId, definition, prepared.taskIntent!.taskIntentId, prepared.planEnvelope!.digest);
  expect(authorized.dispatchRunRecordId).not.toBeNull();
  context.owner.admitAndDispatch(authorized.dispatchRunRecordId!, context.store.reviewCategoryLedger(definition));
  await context.owner.whenIdle();
  const settled = context.store.inspectReviewCategory(context.bookId, definition);
  expect(settled.state).toBe('settled');
  return { settled, ...harvest(categoryIndex, definition, settled, label, context.store, variant) };
}

function appendToFirstBlock(store: EditorialStore, manuscriptId: string, branchId: string, suffix = J04_EDIT_SUFFIX): void {
  const window = store.getManuscriptWindow(manuscriptId, branchId, null);
  const block = window.blocks[0]!;
  const graphemes = store.baselineAnalysisLedger.readWorkingBlocks(branchId).find((entry) => entry.blockId === block.blockId)!.graphemes;
  store.flushJournalEdit({
    clientEditId: randomUUID(), manuscriptId, branchId, baseRevisionId: window.revisionId, blockId: block.blockId,
    windowStartBlockId: block.blockId, baseBlockDigest: block.digest, expectedJournalSequence: window.journalSequence,
    fromGrapheme: graphemes, toGrapheme: graphemes, insertText: suffix,
  });
}

async function baseline(context: { store: EditorialStore; owner: BaselineAnalysisExecutionOwner; bookId: string }): Promise<void> {
  const update = context.store.inspectBaselineAnalysis(context.bookId).resultSetRevision === null ? null : { mode: 'sync-current' as const, selectedRange: null };
  let work = context.store.createBaselineAnalysisPreparationWork(context.bookId, update === null ? BASELINE_ANALYSIS_TASK_GOAL : BASELINE_ANALYSIS_MODE_GOALS[update.mode], update, launchPolicy);
  while (!work.done) work = context.store.advanceBaselineAnalysisPreparationWork(work.workId!);
  const plan = work.projection!;
  const authorized = context.store.authorizeBaselineAnalysis(context.bookId, plan.taskIntent!.taskIntentId, plan.planEnvelope!.digest);
  context.owner.admitAndDispatch(authorized.dispatchRunRecordId!);
  await context.owner.whenIdle();
  expect(context.store.inspectBaselineAnalysis(context.bookId).state).toBe('settled');
}

async function cancelBaselineAfterSecondUnit(context: { store: EditorialStore; bookId: string }, baselineFixture: ResolvedModelFixture): Promise<void> {
  const { store, bookId } = context;
  let work = store.createBaselineAnalysisPreparationWork(bookId, BASELINE_ANALYSIS_MODE_GOALS['reanalyze-book'], { mode: 'reanalyze-book', selectedRange: null }, launchPolicy);
  while (!work.done) work = store.advanceBaselineAnalysisPreparationWork(work.workId!);
  const plan = work.projection!;
  const authorized = store.authorizeBaselineAnalysis(bookId, plan.taskIntent!.taskIntentId, plan.planEnvelope!.digest);
  const cancelled = new BaselineAnalysisExecutionOwner({ requestGovernor, ledger: store.baselineAnalysisLedger, launchPolicy, fixture: baselineFixture,
    secretResolver: { resolve: async () => null }, unitHold: async (settled) => {
      if (settled === 1) {
        const runId = store.requestBaselineAnalysisCancel(bookId, plan.taskIntent!.taskIntentId);
        if (runId !== null) cancelled.cancelRun(runId);
      }
    } });
  try { cancelled.admitAndDispatch(authorized.dispatchRunRecordId!); await cancelled.whenIdle(); }
  finally { await cancelled.dispose(); }
  expect(store.inspectBaselineAnalysis(bookId).state).toBe('cancelled');
}

async function runJ16Selection(context: { store: EditorialStore; owner: BaselineAnalysisExecutionOwner; bookId: string; branchId: string }): Promise<boolean> {
  const { store, owner, bookId } = context;
  const first = store.baselineAnalysisLedger.readWorkingBlocks(context.branchId)[0]!;
  const definition = reviewCategoryKindDefinition({ ...PLOT_CONSISTENCY, crossChapter: { baseline: reviewBaselineSource(store.inspectBaselineAnalysis(bookId).resultSetRevision) } });
  let work = store.createReviewRunPreparationWork(bookId, ['plot-consistency'], { kind: 'selection', fromChapterBlockId: first.blockId, toChapterBlockId: first.blockId }, launchPolicy);
  while (!work.done) work = store.advanceReviewRunPreparationWork(work.workId!);
  const run = work.projection!.run!;
  manifestEntries(store.inspectReviewCategory(bookId, definition).coverageManifest!, 'j16');
  store.authorizeReviewRun(bookId, run.reviewRunId, run.categories.map((category) => ({ categoryId: category.categoryId, planEnvelopeDigest: category.planEnvelopeDigest! })));
  const driver = new ReviewRunDriver(store.reviewRunDriveSteps, owner);
  try { await driver.drive(run.reviewRunId); }
  finally { await driver.dispose(); }
  return harvest(3, definition, store.inspectReviewCategory(bookId, definition), 'j16-selection', store, 'j16').closed;
}

async function pass(): Promise<boolean> {
  let allClosed = true;
  const note = (closed: boolean): void => { allClosed = allClosed && closed; };
  // S1: typos — first whole review, an acknowledged edit, then only what changed.
  await withBook(async (context) => {
    const first = await run(context, 'typos-and-usage', { mode: 'review-first', selectedRange: null }, 'a-first', 'a');
    note(first.closed);
    // Every authored quotation is what it is meant to be against the committed blocks.
    const blocks = new Map(context.store.baselineAnalysisLedger.readRevisionBlocks(context.manuscriptId, context.revisionId).map((block) => [block.blockId, block] as const));
    const manifest = first.settled.coverageManifest!;
    // Refresh v1 factual unit request keys from the same committed SampleBook manifest, without a call.
    const factualPath = resolve(FIXTURE_PATH, '..', 'sample1-factual-authored.json');
    const factual = JSON.parse(await readFixture(factualPath, 'utf8'));
    const previousFactual = factualReviewKindDefinition(undefined, false);
    const currentFactual = factualReviewKindDefinition();
    const factualRequests = new Set(manifest.units.flatMap((unit) => [previousFactual, currentFactual].map((definition) => definition.requestDigest(unit.ordinal, unit.digest))));
    factual.entries = factual.entries.filter((entry: ModelFixtureEntry) => entry.unitOrdinal === 0 || factualRequests.has(entry.requestDigest));
    const verifiedPath = resolve(FIXTURE_PATH, '..', 'sample1-factual-verified.json');
    const verified = JSON.parse(await readFixture(verifiedPath, 'utf8'));
    const standard = factualReviewLevelDefinition('standard');
    for (const unit of manifest.units) {
      const entry = verified.entries.find((entry: ModelFixtureEntry) => entry.unitOrdinal === unit.ordinal);
      if (entry !== undefined) entry.requestDigest = standard.requestDigest(unit.ordinal, unit.digest);
    }
    await emitFixture(verifiedPath, `${JSON.stringify(verified, null, 2)}\n`, 'utf8');

    for (const unit of manifest.units) {
      const old = factual.entries.find((entry: ModelFixtureEntry) => entry.requestDigest === previousFactual.requestDigest(unit.ordinal, unit.digest));
      if (old !== undefined && !factual.entries.some((entry: ModelFixtureEntry) => entry.requestDigest === currentFactual.requestDigest(unit.ordinal, unit.digest))) {
        factual.entries.push({ ...old, requestDigest: currentFactual.requestDigest(unit.ordinal, unit.digest) });
      }
    }
    await emitFixture(factualPath, `${JSON.stringify(factual, null, 2)}\n`, 'utf8');

    for (const [categoryId, units] of Object.entries(AUTHORED)) {
      for (const [unitOrdinal, findings] of Object.entries(units)) {
        const unit = manifest.units[Number(unitOrdinal) - 1]!;
        const ids = [...unit.overlapBlockIds, ...unit.blockIds];
        findings.forEach((finding, index) => {
          const state = locateQuotation(blocks.get(ids[finding.blockOrdinal - 1]!)!.text, finding.quote, finding.occurrence).state;
          const expected = EXPECTED_STATE[`${categoryId}:${unitOrdinal}:${index + 1}`] ?? 'verified';
          expect(state, `${categoryId} unit ${unitOrdinal} finding ${index + 1}`).toBe(expected);
        });
      }
    }
    appendToFirstBlock(context.store, context.manuscriptId, context.branchId);
    note((await run(context, 'typos-and-usage', { mode: 'review-sync', selectedRange: null }, 'b-sync', 'b')).closed);
    // The two other categories over the edited manuscript too, so each has its edited unit 1.
    note((await run(context, 'style-and-format', { mode: 'review-first', selectedRange: null }, 'c-first-after-edit', 'b')).closed);
    note((await run(context, 'literary-expression', { mode: 'review-first', selectedRange: null }, 'c-first-after-edit', 'b')).closed);
  });
  // S2: literary — a first review of one range, then another range that carries the first forward.
  await withBook(async (context) => {
    note((await run(context, 'literary-expression', { mode: 'review-first-range', selectedRange: { startPosition: 16, endPosition: 43 } }, 'd-first-range', 'a')).closed);
    note((await run(context, 'literary-expression', { mode: 'review-range', selectedRange: { startPosition: 60, endPosition: 75 } }, 'e-range', 'a')).closed);
  });
  // S3: style — a whole first review and the whole manuscript again; literary whole as well.
  await withBook(async (context) => {
    note((await run(context, 'style-and-format', { mode: 'review-first', selectedRange: null }, 'a-first', 'a')).closed);
    note((await run(context, 'style-and-format', { mode: 'review-again', selectedRange: null }, 'f-again', 'a')).closed);
    note((await run(context, 'literary-expression', { mode: 'review-first', selectedRange: null }, 'a-first', 'a')).closed);
  });
  // S4: J-04's end state — both of its edits in the first block — reviewed whole by every category, as
  // the Review Run J-04 opens in 审阅 does. Units 2 to 8 are unchanged, so only unit 1 is new.
  await withBook(async (context) => {
    await baseline(context);
    appendToFirstBlock(context.store, context.manuscriptId, context.branchId);
    await baseline(context);
    appendToFirstBlock(context.store, context.manuscriptId, context.branchId, J04_SECOND_EDIT_SUFFIX);
    for (const categoryId of ['typos-and-usage', 'style-and-format', 'literary-expression', 'plot-consistency']) {
      note((await run(context, categoryId, { mode: 'review-first', selectedRange: null }, 'g-j04-end', 'j')).closed);
    }
  });
  await withBook(async (context) => {
    appendToFirstBlock(context.store, context.manuscriptId, context.branchId);
    appendToFirstBlock(context.store, context.manuscriptId, context.branchId, J04_SECOND_EDIT_SUFFIX);
    appendToFirstBlock(context.store, context.manuscriptId, context.branchId, '，J-04 快速开始前的确认编辑');
    note((await run(context, 'typos-and-usage', { mode: 'review-first', selectedRange: null }, 'g-j04-third', 'j')).closed);
  });
  // Current category Runs with no baseline, a matching baseline, and selection/chapter scope.
  await withBook(async (context) => {
    note((await run(context, 'plot-consistency', { mode: 'review-first', selectedRange: null }, 'h-no-baseline', 'a')).closed);
  });
  for (const selectedRange of [null, { startPosition: 1, endPosition: 2 }, { startPosition: 16, endPosition: 43 }, { startPosition: 29, endPosition: 29 }]) {
    await withBook(async (context) => {
      await baseline(context);
      for (const categoryId of ['style-and-format', 'plot-consistency']) {
        note((await run(context, categoryId, { mode: selectedRange === null ? 'review-first' : 'review-first-range', selectedRange },
          `i-baseline-${selectedRange?.startPosition ?? 'whole'}`, 'a')).closed);
      }
    });
  }
  // J-16 edits the first paragraph before selecting it; its earlier baseline remains pinned and stale there.
  const workspace = await loadModelFixture(resolve(FIXTURE_PATH, '..'), 'sample1-agent-workspace');
  for (const cancelled of [false, true]) await withBook(async (context) => {
    await baseline(context);
    if (cancelled) await cancelBaselineAfterSecondUnit(context, workspace);
    appendToFirstBlock(context.store, context.manuscriptId, context.branchId, J16_EDIT_SUFFIX);
    note(await runJ16Selection(context));
  }, workspace);
  // The final member reads only materialized SampleBook findings; exercise every supported category
  // combination both with and without the already-closed chapter synopsis chain.
  const categories = ['typos-and-usage', 'style-and-format', 'literary-expression', 'plot-consistency'];
  for (const withBaseline of [false, true]) for (let mask = 1; mask < 16; mask += 1) await withBook(async (context) => {
    if (withBaseline) await baseline(context);
    const categoryIds = categories.filter((_category, index) => (mask & (1 << index)) !== 0);
    note(await runReviewSynthesis(context, categoryIds, `synthesis-${withBaseline}-${mask}`));
  });
  const controls = await loadModelFixture(resolve(FIXTURE_PATH, '..'), 'sample1-review-contract-v2-controls');
  for (const variant of ['plain', 'baseline', 'j04', 'j04-closed-chain']) await withBook(async (context) => {
    if (variant.startsWith('j04')) appendToFirstBlock(context.store, context.manuscriptId, context.branchId);
    if (variant !== 'plain') await baseline(context);
    if (variant.startsWith('j04')) appendToFirstBlock(context.store, context.manuscriptId, context.branchId, J04_SECOND_EDIT_SUFFIX);
    // J-04 also retains a later matching baseline with recomputation gaps in the edited units.
    if (variant === 'j04-closed-chain') await baseline(context);
    note(await runReviewSynthesis(context, ['typos-and-usage', 'style-and-format', 'plot-consistency'], `synthesis-controls-${variant}`));
  }, controls);
  return allClosed;
}


async function runReviewSynthesis(context: { store: EditorialStore; owner: BaselineAnalysisExecutionOwner; dataRoot: string; bookId: string }, categoryIds: string[], label: string): Promise<boolean> {
    let work = context.store.createReviewRunPreparationWork(context.bookId, categoryIds,
      { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, launchPolicy);
    while (!work.done) work = context.store.advanceReviewRunPreparationWork(work.workId!);
    const run = work.projection!.run!;
    context.store.authorizeReviewRun(context.bookId, run.reviewRunId, run.categories.filter((category) => category.planEnvelopeDigest !== null)
      .map((category) => ({ categoryId: category.categoryId, planEnvelopeDigest: category.planEnvelopeDigest! })));
    const driver = new ReviewRunDriver(context.store.reviewRunDriveSteps, context.owner);
    try { await driver.drive(run.reviewRunId); } finally { await driver.dispose(); }
    if (label === 'synthesis-leaf') {
      const settled = context.store.inspectReviewWorkspace(context.bookId, run.reviewRunId).run!;
      expect(settled.findings.length, JSON.stringify(settled.categories)).toBeGreaterThan(0);
    }
    const db = new DatabaseSync(join(context.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
    try {
      const row = db.prepare('SELECT input_json FROM review_run_synthesis WHERE review_run_id = ?').get(run.reviewRunId);
      if (typeof row?.input_json !== 'string') return true;
      const message = synthesisMessage(JSON.parse(row.input_json) as SynthesisInput);
      const response = sample1SynthesisAnswer(message)!;
      add({ unitOrdinal: 0, requestDigest: sha256Hex(message), attempt: null, contentDigest: null, response }, 90, label);
      return context.store.inspectReviewWorkspace(context.bookId, run.reviewRunId).run?.synthesis?.state === 'completed';
    } finally { db.close(); }
}

it('generates the authored review fixture without unreachable committed entries', async () => {
  await requireExactSample1(roots.codeRoot);
  const predecessor = parseModelFixture(JSON.parse(await readFixture(resolve(FIXTURE_PATH, '..', 'sample1-review-authored.json'), 'utf8')));
  predecessor.entries.forEach((entry, index) => add(entry, -2, String(index).padStart(5, '0')));
  const base = await loadModelFixture(resolve(FIXTURE_PATH, '..'), FIXTURE_BASE);
  for (const [key, entry] of base.entries) if (!fixture.entries.has(key)) fixture.entries.set(key, entry);
  // The ordinary run checks the committed fixture C in ONE pass: the real path is driven once with C's entries served from the
  // start, and every file the pass emits must then equal the committed one byte for byte. Every entry a harvested Run requests
  // is derived through add() from the authored inputs and the responses to EARLIER requests (a request digest hashes earlier
  // responses: unit requests, then assurance sampling, then the run report's reflection), so the entries form a dependency DAG
  // and the closure from the predecessor and base is unique. The emitted files are built from the entries this pass derived,
  // not from the entries seeded here (those only reach the fixture the real path reads), so a derived entry C lacks is
  // emitted, an answer of C that differs from the derived one is replaced, and the comparison fails for a missing, altered or
  // re-keyed one. What the pass proves: every entry a harvested Run requests is byte-identical to the committed one, nothing
  // it derives is missing from C, and the Runs close (`closed` covers the harvested Runs only; Runs that `runReviewSynthesis`
  // drives are not harvested, and their unit-0 requests are answered where the committed files hold an answer).
  // What it cannot derive: the entries of C that no harvested Run requests in the closing pass — run-report reflections and
  // assurance-sampling answers that only an earlier pass of the full derivation, or a Run that is not harvested, asks for.
  // They are kept as they are, and each must be an answer the generator authors for its kind (`expectKeptAnswer`): a kept
  // reflection is pinned whole; a kept assurance-sampling answer is pinned in shape only.
  // Only the switch run (AI7_FULL_REVIEW_FIXTURE_DERIVATION=1) pins the rest: the kept entries' membership and request
  // digests, a kept sampling answer's disposition count and which unit's usage it carries, and which file a Run shared with
  // J-16 lands in, which depends on the order the full derivation first adds an entry in. A hand edit of those passes the
  // ordinary run and fails the switch run at the byte comparison.
  const committedEntries = new Map<string, readonly ModelFixtureEntry[]>();
  if (!fullDerivation) {
    for (const name of [FIXTURE_IDENTITY, 'sample1-agent-workspace-cross-chapter']) {
      const committed = parseModelFixture(JSON.parse(await readFixture(resolve(FIXTURE_PATH, '..', `${name}.json`), 'utf8')));
      committedEntries.set(name, committed.entries);
      for (const entry of committed.entries) fixture.entries.set(fixtureEntryKey(entry.unitOrdinal, entry.requestDigest), entry);
    }
  }
  let closed = false;
  for (let index = 0; index < (fullDerivation ? 6 : 1) && !closed; index += 1) {
    additions = 0;
    closed = await pass();
    // eslint-disable-next-line no-console
    console.log(`pass ${index + 1}: +${additions} entries, all closed: ${closed}`);
    if (fullDerivation && additions > 0) closed = false;
  }
  expect(closed).toBe(true);
  // One pass: the committed entries no harvested Run requested stay, after checking each (see the comment above).
  const kept = new Map<string, Array<{ unitOrdinal: number; requestDigest: string; response: ModelFixtureEntry['response'] }>>();
  if (!fullDerivation) {
    const predecessorWorkspace = new Set((JSON.parse(await readFixture(resolve(FIXTURE_PATH, '..', 'sample1-agent-workspace.json'), 'utf8')).entries as ModelFixtureEntry[])
      .map((entry) => fixtureEntryKey(entry.unitOrdinal, entry.requestDigest, entry.attempt ?? null)));
    for (const [name, committed] of committedEntries) {
      const list = [];
      for (const entry of committed) {
        if (entries.has(fixtureEntryKey(entry.unitOrdinal, entry.requestDigest))) continue;
        if (name !== FIXTURE_IDENTITY && predecessorWorkspace.has(fixtureEntryKey(entry.unitOrdinal, entry.requestDigest, entry.attempt ?? null))) continue;
        expectKeptAnswer(entry);
        list.push({ unitOrdinal: entry.unitOrdinal, requestDigest: entry.requestDigest, response: entry.response });
      }
      kept.set(name, list);
    }
  }
  const ordered = [...entries.values()].sort((left, right) => left.group - right.group || (left.order < right.order ? -1 : left.order > right.order ? 1 : 0));
  const body = {
    schema: 'ai7.model-fixture/1',
    identity: FIXTURE_IDENTITY,
    description: '公开 sample1 的人工审阅夹具：保留原三个类别的精确历史条目，增加当前体例与格式、情节逻辑与前后一致的单元答复和一次跨章综合。跨章答复只引用输入中的精确证据，分别核对章序体例、梦境与现场的衔接；支持没有基线、匹配基线、陈旧基线和选章选区。四条原有排除发现与抽样、反思保持人工编写的测试含义，不代表模型质量或事实核查结论。',
    // Layered over the baseline's J-04 fixture (Issue #417, Stage B): one launch bound to this fixture
    // runs the baseline analysis the plot-consistency leads come from and the categories beside it.
    // Baseline replay supplies exact source pins; its inherited entries are not duplicated here.
    basedOn: FIXTURE_BASE,
    provenance: 'authored',
    provider: 'ai7-local-deterministic',
    model: 'ai7-deterministic-fixture',
    entries: ordered.filter(({ entry, order }) => !j16Keys.has(fixtureEntryKey(entry.unitOrdinal, entry.requestDigest)) && !base.entries.has(fixtureEntryKey(entry.unitOrdinal, entry.requestDigest)))
      .map(({ entry }) => ({ unitOrdinal: entry.unitOrdinal, requestDigest: entry.requestDigest, response: entry.response })).concat(kept.get(FIXTURE_IDENTITY) ?? []),
  };
  await emitFixture(FIXTURE_PATH, `${JSON.stringify(body, null, 2)}\n`, 'utf8');
  // The predecessor already reaches the loader's depth ceiling. Current controls share its baseline,
  // retaining exactly the old authored retry overrides without another inheritance layer.
  const controls = JSON.parse(await readFixture(resolve(FIXTURE_PATH, '..', 'sample1-review-contract-v2-controls.json'), 'utf8'));
  const controlled = new Map(body.entries.map((entry) => [fixtureEntryKey(entry.unitOrdinal, entry.requestDigest), entry]));
  for (const entry of controls.entries) controlled.set(fixtureEntryKey(entry.unitOrdinal, entry.requestDigest, entry.attempt), entry);
  await emitFixture(resolve(FIXTURE_PATH, '..', 'sample1-review-cross-chapter-controls.json'), `${JSON.stringify({ ...body,
    identity: 'sample1-review-cross-chapter-controls', description: 'Current cross-chapter review with the identical authored v2 retry controls; historical fixtures are unchanged.',
    entries: [...controlled.values()] }, null, 2)}\n`, 'utf8');
  // The workspace predecessor is already four layers deep. Keep its exact answers in a sibling successor.
  const workspace = JSON.parse(await readFixture(resolve(FIXTURE_PATH, '..', 'sample1-agent-workspace.json'), 'utf8'));
  await emitFixture(resolve(FIXTURE_PATH, '..', 'sample1-agent-workspace-cross-chapter.json'), `${JSON.stringify({ ...workspace,
    identity: 'sample1-agent-workspace-cross-chapter',
    description: 'Current J-16 authored successor: preserves every Agent workspace/dialogue answer and adds exact plot review, one bounded synthesis and assurance for its synthetically edited first-paragraph selection.',
    entries: [...workspace.entries, ...ordered.filter(({ entry }) => j16SharedKeys.has(fixtureEntryKey(entry.unitOrdinal, entry.requestDigest))).map(({ entry }) =>
      ({ unitOrdinal: entry.unitOrdinal, requestDigest: entry.requestDigest, response: entry.response })), ...(kept.get('sample1-agent-workspace-cross-chapter') ?? [])],
  }, null, 2)}\n`, 'utf8');

  // Refresh every authored successor/control request that shares a generated unit. Captured recordings stay untouched.
  for (const name of await readdir(resolve(FIXTURE_PATH, '..'))) {
    if (!name.endsWith('.json')) continue;
    const path = resolve(FIXTURE_PATH, '..', name);
    const body = JSON.parse(await readFixture(path, 'utf8'));
    if (body.provenance !== 'authored' || !Array.isArray(body.entries)) continue;
    let changed = false;
    const deduplicated = new Map<string, unknown>();
    const originalKeys = new Set(body.entries.map((entry: ModelFixtureEntry) => `${entry.unitOrdinal}:${entry.requestDigest}:${entry.attempt ?? ''}`));
    for (const original of body.entries) {
      let entry = refreshRepeatedFinding(original);
      if (entry !== original) changed = true;
      const next = refreshedRequests.get(entry.requestDigest);
      if (next !== undefined && next !== entry.requestDigest) {
        changed = true;
        if (originalKeys.has(`${entry.unitOrdinal}:${next}:${entry.attempt ?? ''}`)) continue;
        entry = { ...entry, requestDigest: next };
      }
      deduplicated.set(`${entry.unitOrdinal}:${entry.requestDigest}:${entry.attempt ?? ''}`, entry);
    }
    if (changed) await emitFixture(path, `${JSON.stringify({ ...body, entries: [...deduplicated.values()] }, null, 2)}\n`, 'utf8');
  }

  // Seeded historical responses and newly derived responses use one stable field/entry order.
  for (const name of ['sample1-review-cross-chapter-authored', 'sample1-review-cross-chapter-controls', 'sample1-agent-workspace-cross-chapter']) {
    const path = resolve(FIXTURE_PATH, '..', `${name}.json`);
    const body = JSON.parse(await readFixture(path, 'utf8'));
    body.entries.sort((left: ModelFixtureEntry, right: ModelFixtureEntry) => left.unitOrdinal - right.unitOrdinal || left.requestDigest.localeCompare(right.requestDigest, 'en') || (left.attempt ?? 0) - (right.attempt ?? 0));
    for (const entry of body.entries) entry.response = JSON.parse(canonicalJson(entry.response));
    await emitFixture(path, `${JSON.stringify(body, null, 2)}\n`, 'utf8');
  }
  if (!regenerating) for (const [path, contents] of emittedFiles) {
    expect(await readFile(path, 'utf8') === contents, `${path} must equal fresh generator output; regenerate deliberate changes`).toBe(true);
  }
  // Replay the written workspace alone: shared unit answers must not be supplied by the generator's larger in-memory fixture.
  const generatedWorkspace = await loadModelFixture(resolve(FIXTURE_PATH, '..'), 'sample1-agent-workspace-cross-chapter');
  await withBook(async (context) => {
    await baseline(context);
    appendToFirstBlock(context.store, context.manuscriptId, context.branchId, J16_EDIT_SUFFIX);
    expect(await runJ16Selection(context)).toBe(true);
  }, generatedWorkspace, false);
  const generatedControls = parseModelFixture(JSON.parse(await readFixture(resolve(FIXTURE_PATH, '..', 'sample1-review-contract-v2-controls.json'), 'utf8')));
  for (const requestDigest of controlRequests) for (const attempt of [1, 2]) {
    expect(generatedControls.entries.some((entry) => entry.unitOrdinal === 1 && entry.requestDigest === requestDigest && entry.attempt === attempt),
      'Each generated typos unit-1 request must retain its authored retry stimulus').toBe(true);
  }
  // eslint-disable-next-line no-console
  console.log(`wrote ${ordered.length} entries: ${ordered.map((entry) => `${entry.group}/${entry.order}`).join(' ')}`);
}, 600_000);


it('keeps a late entry of an ended case out of the stock map of the next', async () => {
  // A case that timed out leaves its map registered until its callback ends; the next case's own stock map must not be filled by it.
  const stale = new Map<string, ModelFixtureEntry>();
  activeFixtureEntries.add(stale);
  resetGeneratorState();
  const late = { unitOrdinal: 1, requestDigest: 'a'.repeat(64), attempt: null, contentDigest: null,
    response: { kind: 'unit-result', text: '{}', usage: { inputTokens: 1, outputTokens: 1 } } } as const satisfies ModelFixtureEntry;
  const leaf = await loadModelFixture(resolve(FIXTURE_PATH, '..'), 'sample1-stock-typos-leaf-authored');
  await withBook(async ({ routedEntries }) => {
    const before = [...routedEntries.keys()];
    add(late, 0, 'late');
    expect([...routedEntries.keys()]).toEqual(before);
    expect(routedEntries.has(fixtureEntryKey(late.unitOrdinal, late.requestDigest))).toBe(false);
  }, leaf, true, true);
  expect(stale.size).toBe(0);
}, 120_000);

it('authors the stock review synthesis through its independent native-child fixture', async () => {
  const leafPath = resolve(FIXTURE_PATH, '..', 'sample1-stock-typos-leaf-authored.json');
  const leaf = await loadModelFixture(resolve(FIXTURE_PATH, '..'), 'sample1-stock-typos-leaf-authored');
  let closed = false;
  // The first pass authors the missing response; the second proves it closes through the same exact profile.
  for (let pass = 0; pass < 2 && !closed; pass += 1) await withBook(async context => {
    closed = await runReviewSynthesis(context, ['typos-and-usage'], 'synthesis-leaf');
  }, leaf, true, true);
  expect(closed).toBe(true);
  const body = JSON.parse(await readFixture(leafPath, 'utf8'));
  const answers = [...entries.values()].filter(({ order }) => order === 'synthesis-leaf').map(({ entry }) =>
    ({ unitOrdinal: entry.unitOrdinal, requestDigest: entry.requestDigest, attempt: 1, response: entry.response }));
  expect(answers).toHaveLength(1);
  const combined = new Map([...body.entries, ...answers].map((entry: ModelFixtureEntry) => [fixtureEntryKey(entry.unitOrdinal, entry.requestDigest, entry.attempt), entry]));
  const content = `${JSON.stringify({ ...body, entries: [...combined.values()] }, null, 2)}\n`;
  await emitFixture(leafPath, content, 'utf8');
  if (!regenerating) expect(await readFile(leafPath, 'utf8')).toBe(content);
}, 120_000);

it.runIf(process.env['AI7_REGENERATE_REVIEW_FIXTURE'] === '1')('refreshes the overlap fixture derived requests', async () => {
  const path = resolve(FIXTURE_PATH, '..', 'review-overlap-authored.json');
  const body = JSON.parse(await readFixture(path, 'utf8'));
  const loaded = await loadModelFixture(resolve(FIXTURE_PATH, '..'), 'review-overlap-authored');
  const entries = new Map(loaded.entries);
  const localFixture = { ...loaded, entries };
  const definition = reviewCategoryKindDefinition(TYPOS_AND_USAGE, 1);
  const add = (unitOrdinal: number, requestDigest: string, content: unknown) => {
    const key = fixtureEntryKey(unitOrdinal, requestDigest);
    if (!entries.has(key)) entries.set(key, { unitOrdinal, requestDigest, attempt: null, contentDigest: null,
      response: { kind: 'unit-result', text: JSON.stringify(content), usage: { inputTokens: 100, outputTokens: 40 } } });
  };
  let closed = false;
  for (let pass = 0; pass < 3 && !closed; pass += 1) {
    const scenario = await createSeededServiceTestRoots('ai7-overlap-regenerate-');
    const store = await EditorialStore.open(scenario.dataRoot, scenario.codeRoot, { induceUnprovableReconciliation: false, persistLegacyReviewedDraft: false, induceReimportProofTamper: false, induceAbandonObjectRemovalFailure: false, interruptAfterAbandonObjectRemoval: false, baselineAnalysisRoute: {
      fixtureIdentity: localFixture.identity, fixtureSha256: localFixture.sha256, fixtureLineage: localFixture.lineage, reviewContractVersion: 1 } });
    const owner = new BaselineAnalysisExecutionOwner({ requestGovernor, ledger: store.baselineAnalysisLedger, launchPolicy, fixture: localFixture, secretResolver: { resolve: async () => null } });
    try {
      const book = await importSample1Book(store, scenario.codeRoot, '合成引文夹具');
      await pinEditorialWorkspaceProfileRevision2(store, book.bookId);
      recordMissingCredentialConnection(store, '合成引文夹具');
      const paragraphs = ['甲'.repeat(1200), '开头👩‍💻Ａ　Ｂ结尾'];
      for (const [index, block] of store.baselineAnalysisLedger.readWorkingBlocks(book.branchId).entries()) {
        const replace = (fromGrapheme: number, toGrapheme: number, insertText: string) => {
          const window = store.getManuscriptWindowAt(book.manuscriptId, book.branchId, { kind: 'block', blockId: block.blockId });
          const current = window.blocks.find((entry) => entry.blockId === block.blockId)!;
          store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: book.manuscriptId, branchId: book.branchId, baseRevisionId: window.revisionId,
            blockId: block.blockId, windowStartBlockId: window.blocks[0]!.blockId, baseBlockDigest: current.digest, expectedJournalSequence: window.journalSequence,
            fromGrapheme, toGrapheme, insertText });
        };
        let remaining = graphemeCount(block.text);
        while (remaining > 0) { const from = Math.max(0, remaining - 256); replace(from, remaining, ''); remaining = from; }
        const words = paragraphs[index] ?? '';
        for (let offset = 0; offset < words.length; offset += 256) replace(offset, offset, words.slice(offset, offset + 256));
      }
      let work = store.createReviewCategoryPreparationWork(book.bookId, definition, { mode: 'review-first', selectedRange: null }, launchPolicy);
      while (!work.done) work = store.advanceReviewCategoryPreparationWork(definition, work.workId!);
      const prepared = work.projection!;
      const authorized = store.authorizeReviewCategory(book.bookId, definition, prepared.taskIntent!.taskIntentId, prepared.planEnvelope!.digest);
      owner.admitAndDispatch(authorized.dispatchRunRecordId!, store.reviewCategoryLedger(definition));
      await owner.whenIdle();
      const settled = store.inspectReviewCategory(book.bookId, definition);
      const revision = settled.resultSetRevision!;
      const candidates = definition.assurance!.candidates({ components: { findings: revision.findings } } as unknown as AnalysisReductionResult);
      for (const unit of settled.coverageManifest!.units) {
        const listed = candidates.filter((candidate) => candidate.unitOrdinal === unit.ordinal);
        if (listed.length) add(0, assuranceSamplingRequestDigest(ASSURANCE_SAMPLING_PROMPT_CONTRACT_DIGEST, unit.ordinal, unit.digest, assuranceSampleDigest(listed)), {
          schema: 'ai7.analysis.assurance-sampling-result/1', dispositions: listed.map((_candidate, index) => ({ ref: `{{ref:${index + 1}}}`, disposition: '成立', reason: '合成引文在授权单元内唯一定位。' })) });
      }
      if (revision.assuranceSample.state === 'closed') add(0, runReportReflectionRequestDigest(RUN_REPORT_REFLECTION_PROMPT_CONTRACT_DIGEST, settled.taskOutcome!.report!.accountingDigest), {
        schema: 'ai7.analysis.run-report-reflection-result/1', items: [] });
      closed = revision.assuranceSample.state === 'closed' && settled.taskOutcome!.report!.ifRedone.state === 'closed';
      store.markCleanShutdown();
    } finally { await owner.dispose(); store.close(); await scenario.dispose(); }
  }
  expect(closed).toBe(true);
  await emitFixture(path, `${JSON.stringify({ ...body, entries: [...entries.values()].map(({ unitOrdinal, requestDigest, response }) => ({ unitOrdinal, requestDigest, response })) }, null, 2)}\n`, 'utf8');
}, 600_000);

it.runIf(process.env['AI7_REGENERATE_REVIEW_FIXTURE'] === '1')('regeneration preserves committed fixtures byte for byte', () => {
  const result = spawnSync('git', ['diff', '--quiet', '--', 'tests/fixtures/model'], { cwd: roots.codeRoot, windowsHide: true });
  expect(result.status, 'Regeneration must leave the committed fixtures unchanged; review and commit deliberate updates first.').toBe(0);
});
