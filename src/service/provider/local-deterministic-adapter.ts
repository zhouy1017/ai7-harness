import type { CallId, LlmAdapter, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk, GenerateOptions } from '@deepseek-ai/dsh-llm';
import { isRecord, canonicalJson } from '../analysis/canonical.js';
import { taskSynopsisMessageRequestDigest } from '../analysis/baseline-synopsis.js';
import { localToolsFromProjection, type LocalToolsRule } from '../retrieval/local-rule.js';
import { DIALOGUE_RETRIEVAL_PROMPT_CONTRACT_DIGEST, parseDialogueMessage, dialogueQuestionDigest, type DialogueMessageInput } from '../dialogue/contract.js';
import { scopedDialogueRecordingKey } from '../dialogue/recording-scope.js';
import { sha256Hex } from '../analysis/canonical.js';
import { clarificationMessageRequestDigest } from './clarification-contract.js';
import {
  ASSURANCE_SAMPLING_PROMPT_CONTRACT_DIGEST,
  assuranceSamplingRequestDigest,
  parseAssuranceSamplingListedRefs,
  parseAssuranceSamplingMessageHeader,
} from '../analysis/assurance-sampling-contract.js';
import { BASELINE_PROMPT_CONTRACT, parseUnitMessageHeader, unitRequestDigest } from '../analysis/contract.js';
import {
  BASELINE_CROSS_UNIT_PROMPT_CONTRACT_DIGEST,
  crossUnitRequestDigest,
  parseCrossUnitCitedBlocks,
  parseCrossUnitMessageHeader,
} from '../analysis/cross-unit-contract.js';
import { parseFactualReviewUnitMessageHeader } from '../analysis/factual-review-contract.js';
import {
  RUN_REPORT_REFLECTION_PROMPT_CONTRACT_DIGEST,
  parseRunReportReflectionMessageHeader,
  runReportReflectionRequestDigest,
} from '../analysis/run-report-contract.js';
import { parseReviewCategoryUnitMessageHeader, reviewCategoryRequestDigest, parseReviewCrossChapterMessage, reviewCrossChapterFixtureDigest, reviewUnitFixtureDigest } from '../review/review-category-contract.js';
import {
  initialEvaluationRequestDigest,
  initialEvaluationSynthesisRequestDigest,
  parseInitialEvaluationSynthesisMessageHeader,
  parseInitialEvaluationUnitMessageHeader,
} from '../evaluation/initial-evaluation-contract.js';
import { DIALOGUE_PROMPT_CONTRACT_DIGEST, dialogueRequestDigest, parseDialogueMessageHeader } from '../dialogue/contract.js';
import {
  EDITORIAL_POLISH_PROMPT_CONTRACT_DIGEST,
  editorialPolishRequestDigest,
  parseEditorialPolishMessageHeader,
} from '../fast-role/polish-contract.js';
import { SCOPED_EDIT_PROMPT_CONTRACT_DIGEST, parseScopedEditMessageHeader, scopedEditRequestDigest } from '../fast-role/scoped-edit-contract.js';
import {
  CONFLICT_REGENERATE_PROMPT_CONTRACT_DIGEST,
  conflictRegenerateRequestDigest,
  parseConflictRegenerateMessageHeader,
} from '../fast-role/conflict-regenerate-contract.js';
import {
  parseReadersReportSynthesisMessageHeader,
  parseReadersReportUnitMessageHeader,
  readersReportRequestDigest,
  readersReportSynthesisRequestDigest,
} from '../evaluation/readers-report-contract.js';
import {
  evaluationRewriteRequestDigest,
  evaluationRewriteSynthesisRequestDigest,
  parseEvaluationRewriteSynthesisMessageHeader,
  parseEvaluationRewriteUnitMessageHeader,
} from '../evaluation/evaluation-rewrite-contract.js';
import {
  parseWritingSynthesisMessageHeader,
  parseWritingUnitMessageHeader,
  writingRequestDigest,
  writingSynthesisRequestDigest,
} from '../writing/writing-contract.js';
import { AI7_FAILURE_CODES, type DshFailureCodes } from './classification.js';
import { LOCAL_DETERMINISTIC_MODEL, LOCAL_DETERMINISTIC_ROUTE } from './egress-gate.js';
import { lastUserMessageText, messageText, toolResultOf } from './payload.js';
import { normalizeToolExchange, substituteToolIdPlaceholders, toolExchangeOf, toolTurnRequestDigest } from './tool-turn-digest.js';
import { fixtureEntryKey, resolveFixtureEntry, fixtureReplayContentKey, resolveReplayCompatibleFixtureEntry, type LocalFixtureExecutionContext, type LocalFixturePolicyCatalog,
  type ModelFixtureEntry, type ResolvedModelFixture } from './model-fixture.js';

/** Explicit authored fixture stimulus only; recorded fixtures and every remote route remain outside this stub. */
export function dialogueRetrievalFixtureRule(fixture: ResolvedModelFixture, message: DialogueMessageInput): LocalToolsRule | null {
  if (fixture.provenance !== 'authored') return null;
  const key = dialogueRequestDigest(DIALOGUE_RETRIEVAL_PROMPT_CONTRACT_DIGEST, message.kind, dialogueQuestionDigest(message.question));
  const entry = resolveFixtureEntry(fixture.entries, 0, key, 1);
  if (entry?.capture !== undefined || entry?.response.kind !== 'unit-result') return null;
  try {
    const value: unknown = JSON.parse(entry.response.text);
    return isRecord(value) && value.schema === 'ai7.local-retrieval-stimulus/1' && value.query === 'selected-words' ? localToolsFromProjection(value) : null;
  } catch { return null; }
}

/**
 * The AI7 local deterministic model adapter: replays an admitted fixture in-process and
 * transmits nothing. It is the bound adapter in every supported development launch and in the E2E
 * Gate. Each request is matched by the pair of the unit ordinal parsed from the unit message header
 * and the request digest recomputed from the frozen prompt contract and the manifest unit digest, so
 * one fixture identity serves successive manifests of the same Book; a request the fixture does not
 * describe fails closed as a fixture mismatch, which the Run records as a gap. The adapter counts
 * how often each pair has been served within its own lifetime (one adapter per Run), so an
 * attempt-specific fixture entry answers exactly the n-th request of the same unit and digest and
 * the any-attempt entry answers the rest.
 *
 * A fixture response may name a block of the unit it answers with `{{block:N}}` (the N-th own block
 * listed in the unit message, 1-based). Block identities are minted per import, so a hand-written
 * fixture cannot know them; the placeholder lets a synthetic response cite exact in-unit ranges
 * while echoing nothing of the manuscript beyond those identities.
 *
 * A factual-review unit message (Issue #53) is recognized by its own header and answered from the
 * same fixture format under its own prompt-contract digest. Its responses need no placeholder: that
 * contract anchors a quotation by the block's 1-based position in the message, and the service
 * locates the quotation in the committed block itself.
 *
 * A review-category unit message (Issue #417) is recognized the same way, by the header only that
 * family writes. Its header also names the category, and so does its request digest: one fixture
 * answers several categories, and an entry is still keyed by unit ordinal and request digest — the
 * digest is simply that category's own. Like the factual contract it anchors by block position, so
 * its responses need no placeholder either.
 *
 * The Run's one cross-unit reduction (ADR 0066) is matched the same way under unit ordinal `0`: its
 * header names the closed unit set, and its request digest is a function of the frozen cross-unit
 * prompt contract and that set. Its responses cite blocks as `{{unit:U:block:N}}` — unit U's N-th
 * cited block in the message's own cited-blocks section — so one synthetic finding can cite exact
 * ranges of two units without a fixture author ever knowing a minted identity. Content-digest mode
 * keys entries by a unit's own block texts, which the reduction has none of, so it never answers
 * there; that mode exists for `tests/` and the reduction simply records a gap under it.
 *
 * The Run Report's one reflection turn (S44) is matched the same way under unit ordinal `0`: its
 * header names the Run and carries the digest of that Run's own accounting, and its request digest is
 * a function of the frozen reflection contract and that accounting alone. Its responses need no
 * placeholder — the request carried no block and no finding, so the answer can name none — and
 * content-digest mode never answers one, for the same reason it never answers the other two.
 *
 * Each assurance sampling turn (S43) is matched the same way under unit ordinal `0`: its header names
 * the anchor unit and carries that unit's content digest and the digest of the findings the turn
 * listed, so its request digest is a function of the frozen sampling contract, the blocks carried, and
 * the findings listed. Its responses name a finding as `{{ref:N}}` — the N-th finding listed in the
 * message — because the factual kind mints a `findingId` from a committed block identity and no
 * fixture author can know one. Content-digest mode never answers a sampling turn, for the same reason
 * it never answers the reduction.
 *
 * A test may instead construct the adapter with `resolveBy: 'content-digest'`, which keys the same
 * fixture by the unit's own block texts rather than by the request digest. Block identities are
 * minted per import, so a fixture generated from one import of a text cannot answer a fresh import
 * of the same text under a request digest; the content digest does not move with the identities, so
 * it can. Production and the J-04 Journey stay on request digests: the mode exists for `tests/`.
 *
 * An Interactive Editorial Dialogue turn (Issue #52, S17a) is recognized by the header only a dialogue message writes, and
 * matched the same way under unit ordinal `0`: its request digest is a function of the frozen dialogue contract, whether the
 * turn asks or goes on with a stopped answer, and the question — never the selected words, whose identities are the Book's.
 * Its `answer-chunks` response streams one text delta per chunk, and a launch that names J-16's answer hold waits before a
 * chunk the hold has not released yet, so the Journey can watch an answer in flight with a sentence cut in two.
 *
 * 润色这段 and 基于当前稿件重新生成建议 (Issue #842) are recognized by the header only their messages write and matched under
 * unit ordinal `0` as well: a polish request digest is a function of its frozen contract, the selected words' digest and their
 * context's, and a regeneration's of its frozen contract and the conflict unit's digest. Each answers one `unit-result` text —
 * the contract's JSON — or a failure, and `outcome-unknown` stands for a request sent whose answer never came back whole.
 *
 * Structurally an `LlmAdapter`; the class is not extended so that no DSH runtime value is imported
 * before the service installs network denial.
 */
const BLOCK_PLACEHOLDER = /\{\{block:(\d+)\}\}/gu;
const CROSS_UNIT_BLOCK_PLACEHOLDER = /\{\{unit:(\d+):block:(\d+)\}\}/gu;
const SAMPLING_REF_PLACEHOLDER = /\{\{ref:(\d+)\}\}/gu;
const SAMPLING_BLOCK_PLACEHOLDER = /\{\{sample-block:(\d+)\}\}/gu;
const BLOCK_LINE = /^(?:\[[1-9][0-9]*\] )?\[(blk_[0-9a-f]{24})\] /u;
/** The `({kind}{level})` marker the prompt contract writes between a block's identity and its text. */
const BLOCK_KIND_MARKER = /^\((?:title|heading|paragraph)(?: h[1-6])?\) /u;

/** How a request is matched to a fixture entry: by the request digest, or by the unit's own text alone. */
export type FixtureResolution = 'request-digest' | 'content-digest';

/** Tool ids are minted per replay; the next authored entry binds ordered result bytes, not those ids. */
export function fixtureToolResultDigest(results: readonly { readonly text: string; readonly isError: boolean }[]): string {
  return sha256Hex(canonicalJson(results.map(({ text, isError }) => ({ text, isError }))));
}

/**
 * The own blocks of a unit message, in order: the `[blk_…]` lines after its kind's own-blocks header — the baseline's, the
 * factual and review kinds' own, or the one the evaluation and writing kinds share — so a `{{block:N}}` a converted capture of
 * any of them carries is filled from the unit it answers (Issue #808).
 */
function ownBlockLinesOf(unitMessage: string): Array<{ id: string; rest: string }> {
  const lines = unitMessage.split('\n');
  const start = lines.findIndex((line) => [
    BASELINE_PROMPT_CONTRACT.ownHeader,
    '以下为本单元需要核查的内容块：',
    '以下为本单元需要审阅的内容块：',
    '以下为本单元的内容块：',
  ].includes(line));
  if (start === -1) return [];
  const blocks: Array<{ id: string; rest: string }> = [];
  for (const line of lines.slice(start + 1)) {
    const match = BLOCK_LINE.exec(line);
    if (match !== null) blocks.push({ id: match[1]!, rest: line.slice(match[0].length) });
  }
  return blocks;
}

/** Own block identities of a unit message, in order: the `[blk_…]` lines after the own-blocks header. */
export function ownBlockIdsOf(unitMessage: string): string[] {
  return ownBlockLinesOf(unitMessage).map((block) => block.id);
}

/**
 * Own block texts of a unit message, in order and positionally matching {@link ownBlockIdsOf}: each
 * own block line with its identity and its kind marker removed, so what is left is the block text
 * the prompt contract's `blockLine` interpolated and nothing the import minted.
 */
export function ownBlockTextsOf(unitMessage: string): string[] {
  return ownBlockLinesOf(unitMessage).map((block) => block.rest.replace(BLOCK_KIND_MARKER, ''));
}

/**
 * The content key of one Analysis Unit: SHA-256 over its own block texts joined by a newline. It is
 * a function of the manuscript text alone — no block identity, no unit digest, no prompt contract —
 * which is exactly why a fixture keyed by it survives a re-import of the same manuscript.
 */
export function unitContentDigest(ownBlockTexts: ReadonlyArray<string>): string {
  return sha256Hex(ownBlockTexts.join('\n'));
}

/** The entries reachable in content mode, keyed by content digest; an entry without one is unreachable. */
function contentDigestEntries(fixture: ResolvedModelFixture): Map<string, ModelFixtureEntry> {
  const entries = new Map<string, ModelFixtureEntry>();
  for (const entry of fixture.entries.values()) {
    if (entry.contentDigest !== null) entries.set(fixtureEntryKey(entry.unitOrdinal, entry.contentDigest, entry.attempt), entry);
  }
  return entries;
}

/** Substitute `{{block:N}}` placeholders; an out-of-range placeholder is left for the contract to reject. */
export function substituteBlockPlaceholders(text: string, ownBlockIds: ReadonlyArray<string>): string {
  return text.replace(BLOCK_PLACEHOLDER, (placeholder, index: string) => ownBlockIds[Number(index) - 1] ?? placeholder);
}

/** Substitute `{{unit:U:block:N}}` placeholders from the cross-unit message's own cited-blocks section. */
export function substituteCrossUnitBlockPlaceholders(text: string, citedBlocks: ReadonlyMap<number, ReadonlyArray<string>>): string {
  return text.replace(CROSS_UNIT_BLOCK_PLACEHOLDER, (placeholder, unit: string, index: string) =>
    citedBlocks.get(Number(unit))?.[Number(index) - 1] ?? placeholder);
}

/** Substitute `{{ref:N}}` placeholders with the N-th finding a sampling turn listed, 1-based. */
export function substituteAssuranceSamplingRefPlaceholders(text: string, listedRefs: ReadonlyArray<string>): string {
  return text.replace(SAMPLING_REF_PLACEHOLDER, (placeholder, index: string) => listedRefs[Number(index) - 1] ?? placeholder);
}

/** Sampling can cite its own and overlap blocks in free-text reasons; neither identity survives re-import. */
export function substituteAssuranceSamplingBlockPlaceholders(text: string, message: string): string {
  const ids = message.split('\n').flatMap((line) => { const match = BLOCK_LINE.exec(line); return match === null ? [] : [match[1]!]; });
  return text.replace(SAMPLING_BLOCK_PLACEHOLDER, (placeholder, index: string) => ids[Number(index) - 1] ?? placeholder);
}

/** J-16's answer hold: awaited before a dialogue chunk with how many were streamed and whether the turn was interrupted. */
export type AnswerHold = (chunksStreamed: number, interrupted: () => boolean) => Promise<void>;

export class Ai7LocalDeterministicAdapter implements LlmAdapter {
  readonly #profileEntryKeys: ReadonlySet<string> | null;
  readonly #fixture: ResolvedModelFixture;
  readonly #promptContractDigest: string;
  /** The sampling contract the Run's kind binds (Issue #826): its turns are keyed by it, never by another's. */
  readonly #assurancePromptContractDigest: string;
  readonly #crossUnitPromptContractDigest: string;
  readonly #codes: DshFailureCodes;
  readonly #resolveBy: FixtureResolution;
  readonly #entries: ReadonlyMap<string, ModelFixtureEntry>;
  readonly #servedByKey = new Map<string, number>();
  readonly #sourceDigest: string | null;
  readonly #attemptsBefore: ReadonlyMap<number, number>;
  readonly #answerHold: AnswerHold | null;
  #served = 0;

  constructor(
    fixture: ResolvedModelFixture,
    promptContractDigest: string,
    codes: DshFailureCodes,
    options: {
      readonly localFixture?: { readonly catalog: LocalFixturePolicyCatalog; readonly execution: LocalFixtureExecutionContext };
      readonly resolveBy?: FixtureResolution;
      readonly sourceDigest?: string;
      /**
       * What each unit attempted in the Run's earlier executions (Issue #422, S76d): a continuation's attempts carry on
       * from there, so a retry made after the Run stopped is still that unit's second attempt.
       */
      readonly attemptsBefore?: ReadonlyMap<number, number>;
      /**
       * J-16's answer hold (Issue #52, S17a): awaited before each dialogue chunk with how many were already streamed; it
       * resolves at once when the turn is interrupted.
       */
      readonly answerHold?: AnswerHold | null;
      /**
       * The assurance sampling contract the Run's kind binds (Issue #826): the current baseline's /2, else /1. A sampling turn
       * is keyed by it, so an entry recorded or authored under one sampling contract never answers a question asked under
       * another. Absent, /1 — the contract every other kind binds.
       */
      readonly assurancePromptContractDigest?: string;
      /** The frozen stage contract, including tasks wrapped by clarification, memory or procedures. */
      readonly crossUnitPromptContractDigest?: string;
    } = {},
  ) {
    this.#fixture = fixture;
    this.#sourceDigest = options.sourceDigest ?? options.localFixture?.execution.sourceDigest ?? null;
    if (options.localFixture !== undefined && options.resolveBy === 'content-digest')
      throw new Error('LOCAL_FIXTURE_PROFILE_REQUIRES_EXACT_REQUEST_KEYS');
    this.#profileEntryKeys = options.localFixture?.catalog.entriesFor(options.localFixture.execution, fixture, promptContractDigest) ?? null;
    this.#promptContractDigest = promptContractDigest;
    this.#assurancePromptContractDigest = options.assurancePromptContractDigest ?? ASSURANCE_SAMPLING_PROMPT_CONTRACT_DIGEST;
    this.#crossUnitPromptContractDigest = options.crossUnitPromptContractDigest ?? BASELINE_CROSS_UNIT_PROMPT_CONTRACT_DIGEST;
    this.#codes = codes;
    this.#attemptsBefore = options.attemptsBefore ?? new Map();
    this.#answerHold = options.answerHold ?? null;
    this.#resolveBy = options.resolveBy ?? 'request-digest';
    this.#entries = this.#resolveBy === 'content-digest' ? contentDigestEntries(fixture) : fixture.entries;
  }

  /** Replayed requests so far; there is never a transmission count. */
  get servedRequests(): number {
    return this.#served;
  }

  /**
   * The entry, unless it was converted from a capture made inside another task (Issue #808): a reduction, sampling turn or
   * reflection is keyed by its own contract alone, so the enclosing task contract its capture recorded is what keeps one
   * task's captured answer from answering another's.
   */
  #answering(entry: ModelFixtureEntry | undefined): ModelFixtureEntry | undefined {
    if (entry !== undefined && this.#profileEntryKeys !== null &&
        !this.#profileEntryKeys.has(fixtureEntryKey(entry.unitOrdinal, entry.requestDigest, entry.attempt))) return undefined;
    const task = entry?.capture?.taskPromptContractDigest ?? null;
    return task === null || task === this.#promptContractDigest ? entry : undefined;
  }

  /** One dialogue turn, answered from the fixture by its request key; an `answer-chunks` answer streams chunk by chunk. */
  async *#dialogue(
    header: { kind: 'ask' | 'continue'; questionDigest: string },
    options: GenerateOptions,
    failure: (code: string, message: string, status?: number) => StreamChunk,
  ): AsyncIterable<StreamChunk> {
    const requestDigest = dialogueRequestDigest(DIALOGUE_PROMPT_CONTRACT_DIGEST, header.kind, header.questionDigest);
    const pairKey = fixtureEntryKey(0, requestDigest);
    const attempt = (this.#servedByKey.get(pairKey) ?? 0) + 1;
    this.#servedByKey.set(pairKey, attempt);
    const entry = this.#answering(resolveFixtureEntry(this.#entries, 0, requestDigest, attempt));
    if (entry === undefined) {
      yield failure(AI7_FAILURE_CODES.FIXTURE_MISMATCH, `夹具 ${this.#fixture.identity} 没有这个提问（问题摘要 ${header.questionDigest}）的对应回答。`);
      return;
    }
    const response = entry.response;
    if (response.kind === 'tool-calls') { yield failure(AI7_FAILURE_CODES.FIXTURE_MISMATCH, '工具脚本只答复分析单元。'); return; }
    if (response.kind === 'outcome-unknown') {
      yield failure(AI7_FAILURE_CODES.FIXTURE_MISMATCH, '结果待确认的夹具响应只答复分析单元。');
      return;
    }
    if (response.kind === 'adapter-failure' || response.kind === 'interrupted' || response.kind === 'quota-exceeded') {
      yield response.kind === 'quota-exceeded'
        ? failure(this.#codes.QUOTA_EXCEEDED_CODE, response.message, response.status)
        : response.kind === 'interrupted'
          ? failure(AI7_FAILURE_CODES.INTERRUPTED, response.message)
          : failure(response.code, response.message, response.status ?? undefined);
      return;
    }
    const chunks = response.kind === 'answer-chunks' ? response.chunks : [response.text];
    const interrupted = (): boolean => options.signal?.aborted === true;
    yield { type: 'block-start', index: 0, blockType: 'text' };
    let streamed = '';
    for (const [index, chunk] of chunks.entries()) {
      if (this.#answerHold !== null) await this.#answerHold(index, interrupted);
      if (interrupted()) {
        yield failure(AI7_FAILURE_CODES.INTERRUPTED, '回答已停止。');
        return;
      }
      streamed += chunk;
      yield { type: 'text-delta', index: 0, text: chunk };
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: streamed } };
    yield { type: 'usage', usage: { inputTokens: response.usage.inputTokens, outputTokens: response.usage.outputTokens } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }

  /** One fast-role request (Issue #842), answered from the fixture by its request key under ordinal `0`. */
  async *#fastRole(
    requestDigest: string,
    subject: string,
    failure: (code: string, message: string, status?: number) => StreamChunk,
    scopedIdentities?: ReadonlyArray<string>,
  ): AsyncIterable<StreamChunk> {
    const pairKey = fixtureEntryKey(0, requestDigest);
    const attempt = (this.#servedByKey.get(pairKey) ?? 0) + 1;
    this.#servedByKey.set(pairKey, attempt);
    const entry = this.#answering(resolveFixtureEntry(this.#entries, 0, requestDigest, attempt));
    if (entry === undefined) {
      yield failure(AI7_FAILURE_CODES.FIXTURE_MISMATCH, `夹具 ${this.#fixture.identity} 没有这次${subject}（请求摘要 ${requestDigest}）的对应响应。`);
      return;
    }
    const response = entry.response;
    switch (response.kind) {
      case 'tool-calls':
        if (entry.capture?.subject === 'scoped-global-dialogue' && scopedIdentities !== undefined) {
          const args = response.calls.map(call => substituteToolIdPlaceholders(JSON.stringify(call.arguments), scopedIdentities));
          if (args.some(value => value.includes('{{tool-id:'))) { yield failure(AI7_FAILURE_CODES.FIXTURE_MISMATCH, '范围对话夹具的工具标识缺失。'); return; }
          for (const [index, call] of response.calls.entries()) {
            const id = `fixture-${this.#served}-${index}` as CallId;
            yield { type: 'block-start', index, blockType: 'tool-call' };
            yield { type: 'tool-call-delta', index, id, name: call.name, argumentsDelta: args[index]! };
            yield { type: 'block-end', index, block: { type: 'tool-call', id, name: call.name, arguments: args[index]! } };
          }
          yield { type: 'usage', usage: response.usage };
          yield { type: 'finish', reason: { kind: 'tool-calls' } };
          return;
        }
        yield failure(AI7_FAILURE_CODES.FIXTURE_MISMATCH, '工具脚本只答复分析单元。');
        return;
      case 'unit-result': {
        const text = scopedIdentities === undefined ? response.text : substituteToolIdPlaceholders(response.text, scopedIdentities);
        if (scopedIdentities !== undefined && text.includes('{{tool-id:')) { yield failure(AI7_FAILURE_CODES.FIXTURE_MISMATCH, '范围对话夹具的工具标识缺失。'); return; }
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text };
        yield { type: 'block-end', index: 0, block: { type: 'text', text } };
        yield { type: 'usage', usage: { inputTokens: response.usage.inputTokens, outputTokens: response.usage.outputTokens } };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }
      case 'answer-chunks':
        yield failure(AI7_FAILURE_CODES.FIXTURE_MISMATCH, '分段回答只答复编辑对话。');
        return;
      case 'adapter-failure':
        yield failure(response.code, response.message, response.status ?? undefined);
        return;
      case 'quota-exceeded':
        yield failure(this.#codes.QUOTA_EXCEEDED_CODE, response.message, response.status);
        return;
      case 'interrupted':
        yield failure(AI7_FAILURE_CODES.INTERRUPTED, response.message);
        return;
      case 'outcome-unknown':
        yield failure(AI7_FAILURE_CODES.OUTCOME_UNKNOWN, response.message);
        return;
    }
  }

  providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: 'AI7 本地确定性模型适配器' };
  }

  providerRetryPolicy(): undefined {
    return undefined;
  }

  listModels(): Promise<readonly never[]> {
    return Promise.resolve([]);
  }

  resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: 'AI7 确定性夹具', inputModalities: ['text'] });
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.#served += 1;
    const failure = (code: string, message: string, status?: number): StreamChunk => ({
      type: 'finish',
      reason: { kind: code === AI7_FAILURE_CODES.INTERRUPTED ? 'aborted' : 'error', failure: { code, message, ...(status === undefined ? {} : { status }) } },
    });
    if (options.provider !== LOCAL_DETERMINISTIC_ROUTE || options.model !== LOCAL_DETERMINISTIC_MODEL) {
      yield failure(AI7_FAILURE_CODES.FIXTURE_MISMATCH, '确定性适配器只服务本地确定性路由。');
      return;
    }
    if (this.#promptContractDigest === DIALOGUE_RETRIEVAL_PROMPT_CONTRACT_DIGEST) {
      const first = options.messages.find((message) => message.role === 'user' && message.source.kind === 'user');
      const original = first === undefined ? null : messageText(first);
      const message = original === null ? null : parseDialogueMessage(original);
      // The stimulus entry is keyed by the retrieval contract, as dialogueRetrievalFixtureRule reads it; the profile partition must hold that entry.
      const stimulus = message === null ? undefined : this.#answering(resolveFixtureEntry(this.#fixture.entries, 0,
        dialogueRequestDigest(DIALOGUE_RETRIEVAL_PROMPT_CONTRACT_DIGEST, message.kind, dialogueQuestionDigest(message.question)), 1));
      if (message !== null && stimulus !== undefined && dialogueRetrievalFixtureRule(this.#fixture, message) !== null) {
        const last = options.messages.at(-1);
        const result = last === undefined ? null : toolResultOf(last);
        let value: unknown = null;
        try { value = result === null ? null : JSON.parse(result.text); } catch { /* Refusal produces an incomplete answer. */ }
        const candidate = Array.isArray(value) ? value[0] as unknown : null;
        const exact = isRecord(value) && isRecord(value.candidate) ? value.candidate : null;
        if (result === null || (isRecord(candidate) && typeof candidate.candidateId === 'string')) {
          const name = result === null ? 'retrieve' : 'exact_fetch';
          const id = `local-retrieval-${result === null ? '1' : '2'}` as CallId;
          const args = JSON.stringify(result === null ? { query: message.selection.slice(0, 1_000), k: 1, sourceKinds: ['manuscript'] } : { candidateId: (candidate as { candidateId: string }).candidateId });
          yield { type: 'block-start', index: 0, blockType: 'tool-call' };
          yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args };
          yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } };
          yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } };
          yield { type: 'finish', reason: { kind: 'tool-calls' } };
          return;
        }
        const answer = exact !== null && typeof exact.candidateId === 'string' ? `已找到相关段落。[retrieval:${exact.candidateId}]` : '检索未完成。';
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text: answer };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: answer } };
        yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }
    }
    const originalUser = options.messages.findLast((message) => message.role === 'user' && message.source?.kind === 'user');
    const text = originalUser === undefined ? lastUserMessageText(options) : messageText(originalUser);
    if (text !== null) {
      const index = originalUser === undefined ? -1 : options.messages.indexOf(originalUser);
      const scoped = index < 0 ? null : scopedDialogueRecordingKey(text, this.#promptContractDigest);
      if (scoped !== null) {
        const rounds = toolExchangeOf(options.messages, index);
        const exchange = rounds === null ? null : normalizeToolExchange(rounds, [], scoped.identities);
        const key = exchange === null ? scoped.digest : toolTurnRequestDigest(scoped.digest, exchange);
        if ((exchange !== null || index === options.messages.length - 1) && this.#entries.get(fixtureEntryKey(0, key))?.capture?.subject === 'scoped-global-dialogue') {
          yield* this.#fastRole(key, '范围对话', failure, exchange?.foreign ?? scoped.identities);
          return;
        }
      }
      const key = sha256Hex(canonicalJson({ contract: this.#promptContractDigest, message: text }));
      if (this.#entries.get(fixtureEntryKey(0, key))?.capture?.subject === 'recording-task') {
        yield* this.#fastRole(key, '录制任务', failure);
        return;
      }
    }
    const parsedDialogue = text === null ? null : parseDialogueMessage(text);
    const dialogue = parsedDialogue?.followUp === true
      ? { kind: parsedDialogue.kind, questionDigest: dialogueQuestionDigest(parsedDialogue.question) }
      : text === null ? null : parseDialogueMessageHeader(text);
    if (dialogue !== null) {
      yield* this.#dialogue(dialogue, options, failure);
      return;
    }
    const polish = text === null ? null : parseEditorialPolishMessageHeader(text);
    if (polish !== null) {
      yield* this.#fastRole(editorialPolishRequestDigest(EDITORIAL_POLISH_PROMPT_CONTRACT_DIGEST, polish.selectionDigest, polish.contextDigest), '润色', failure);
      return;
    }
    const scoped = text === null ? null : parseScopedEditMessageHeader(text);
    if (scoped !== null) {
      yield* this.#fastRole(scopedEditRequestDigest(SCOPED_EDIT_PROMPT_CONTRACT_DIGEST, scoped.instructionDigest, scoped.scopeDigest), '局部修改', failure);
      return;
    }
    const regeneration = text === null ? null : parseConflictRegenerateMessageHeader(text);
    if (regeneration !== null) {
      yield* this.#fastRole(conflictRegenerateRequestDigest(CONFLICT_REGENERATE_PROMPT_CONTRACT_DIGEST, regeneration.regionDigest), '重新生成建议', failure);
      return;
    }
    // The headers are disjoint and are tried in turn, so a unit message of one analysis kind can never
    // be read as another kind's, as the reduction's, or as a sampling turn's. Which kind a request
    // belongs to is decided by its header alone; its request digest is then keyed by that kind's
    // contract digest, which the adapter was constructed with.
    if (text !== null) {
      let input: unknown;
      try { input = JSON.parse(text); } catch { input = null; }
      if (isRecord(input) && input.schema === 'ai7.review.run-synthesis-input/1') {
        yield* this.#fastRole(sha256Hex(text), '全书审阅统合总结', failure);
        return;
      }
    }
    const crossUnit = text === null ? null : parseCrossUnitMessageHeader(text);
    const reviewSynthesis = text === null ? null : parseReviewCrossChapterMessage(text);
    // AI7 初评's book-level synthesis (Issue #429, S81b1) is answered as the reduction is, under ordinal `0`, keyed by the
    // observations its header names under the evaluation contract this adapter was built with.
    const synthesis = text === null || crossUnit !== null ? null : parseInitialEvaluationSynthesisMessageHeader(text);
    // 审稿意见's book-level synthesis (Issue #429, S81c) likewise, keyed by the passages its header names.
    const report = text === null || crossUnit !== null || synthesis !== null ? null : parseReadersReportSynthesisMessageHeader(text);
    // 按我的评分重写评语's book-level synthesis (Issue #429, S81b2) likewise, keyed by the observations its header names.
    const rewrite = text === null || crossUnit !== null || synthesis !== null || report !== null ? null : parseEvaluationRewriteSynthesisMessageHeader(text);
    // 写作任务's book-level synthesis (Issue #432, S84a) likewise, keyed by the passages its header names.
    const drafting = text === null || crossUnit !== null || synthesis !== null || report !== null || rewrite !== null ? null : parseWritingSynthesisMessageHeader(text);
    const sampling = text === null || crossUnit !== null || synthesis !== null || report !== null || rewrite !== null || drafting !== null
      ? null
      : parseAssuranceSamplingMessageHeader(text);
    const reflection = text === null || crossUnit !== null || synthesis !== null || report !== null || rewrite !== null || drafting !== null || sampling !== null
      ? null
      : parseRunReportReflectionMessageHeader(text);
    const named = reviewSynthesis !== null || crossUnit !== null || synthesis !== null || report !== null || rewrite !== null || drafting !== null || sampling !== null || reflection !== null;
    // A review-category unit is a unit like the two others, and its header additionally names the
    // category, which its request digest carries as well. An evaluation unit is one too, under its own header.
    const review = text === null || named ? null : parseReviewCategoryUnitMessageHeader(text);
    const evaluation = text === null || named || review !== null ? null : parseInitialEvaluationUnitMessageHeader(text);
    const readers = text === null || named || review !== null || evaluation !== null ? null : parseReadersReportUnitMessageHeader(text);
    const rewriting = text === null || named || review !== null || evaluation !== null || readers !== null ? null : parseEvaluationRewriteUnitMessageHeader(text);
    const writing = text === null || named || review !== null || evaluation !== null || readers !== null || rewriting !== null
      ? null
      : parseWritingUnitMessageHeader(text);
    const header = text === null || named
      ? null
      : review ?? evaluation ?? readers ?? rewriting ?? writing ?? parseUnitMessageHeader(text) ?? parseFactualReviewUnitMessageHeader(text);
    if (!named && header === null) {
      yield failure(AI7_FAILURE_CODES.FIXTURE_MISMATCH, '请求不含可识别的分析单元消息头。');
      return;
    }
    // Ordinal 0 is not a unit: it is the reduction's entry, keyed by the closed unit set its header
    // names, a sampling turn's, keyed by the anchor unit and the findings its header names, or the Run
    // Report reflection's, keyed by the Run's own accounting. None can collide, because each digest is
    // taken over its own frozen contract digest as well as its own key set.
    const ordinal = named ? 0 : header!.ordinal;
    const lastUserIndex = options.messages.findLastIndex((message) => message.role === 'user' && (message.source?.kind ?? 'user') === 'user');
    const lastAssistantIndex = options.messages.findLastIndex((message) => message.role === 'assistant');
    const toolResults = options.messages.slice(Math.max(lastUserIndex, lastAssistantIndex) + 1).flatMap((message) => {
      const result = message.source?.kind === 'tool' ? toolResultOf(message) : null; return result === null ? [] : [result];
    });
    const unitDigest = reviewSynthesis !== null ? reviewCrossChapterFixtureDigest(reviewSynthesis) : (text === null || named ? null : clarificationMessageRequestDigest(text)) ?? (crossUnit !== null
      ? crossUnitRequestDigest(this.#crossUnitPromptContractDigest, crossUnit.unitSetDigest)
      : synthesis !== null
        ? initialEvaluationSynthesisRequestDigest(this.#promptContractDigest, synthesis.setDigest)
        : report !== null
          ? readersReportSynthesisRequestDigest(this.#promptContractDigest, report.setDigest)
        : rewrite !== null
          ? evaluationRewriteSynthesisRequestDigest(this.#promptContractDigest, rewrite.setDigest)
        : drafting !== null
          ? writingSynthesisRequestDigest(this.#promptContractDigest, drafting.setDigest)
        : sampling !== null
          ? assuranceSamplingRequestDigest(this.#assurancePromptContractDigest, sampling.unitOrdinal, sampling.unitDigest, sampling.sampleDigest)
          : reflection !== null
            ? runReportReflectionRequestDigest(RUN_REPORT_REFLECTION_PROMPT_CONTRACT_DIGEST, reflection.accountingDigest)
            : this.#resolveBy === 'content-digest'
              ? unitContentDigest(ownBlockTextsOf(text!))
              : review !== null
                ? reviewCategoryRequestDigest(reviewUnitFixtureDigest(text!) ?? this.#promptContractDigest, review.categoryId, review.ordinal, review.unitDigest)
                : evaluation !== null
                  ? initialEvaluationRequestDigest(this.#promptContractDigest, evaluation.ordinal, evaluation.unitDigest)
                  : readers !== null
                    ? readersReportRequestDigest(this.#promptContractDigest, readers.ordinal, readers.unitDigest)
                    : rewriting !== null
                      ? evaluationRewriteRequestDigest(this.#promptContractDigest, rewriting.ordinal, rewriting.unitDigest)
                      : writing !== null
                        ? writingRequestDigest(this.#promptContractDigest, writing.ordinal, writing.unitDigest)
                        : unitRequestDigest(this.#promptContractDigest, header!.ordinal, header!.unitDigest));
    // A continuation turn (Issue #1598) is keyed by its whole carried exchange under the unit's request digest; an exchange this
    // cannot read keeps the older key over the result bytes alone, which only authored scripts use.
    const rounds = toolResults.length > 0 && !named && reviewSynthesis === null ? toolExchangeOf(options.messages, lastUserIndex) : null;
    const exchange = rounds === null ? null : normalizeToolExchange(rounds, ownBlockIdsOf(text!));
    const scriptDigest = toolResults.length > 0 && reviewSynthesis === null ? fixtureToolResultDigest(toolResults) : null;
    // The request is keyed by its result bytes alone exactly when it carries results and no exchange this reads.
    const keyedByScript = exchange === null && scriptDigest !== null;
    let expectedDigest = exchange !== null ? toolTurnRequestDigest(unitDigest, exchange) : scriptDigest ?? unitDigest;
    const originalDigest = expectedDigest;
    if (text !== null && (synthesis !== null || report !== null || rewrite !== null || drafting !== null))
      expectedDigest = taskSynopsisMessageRequestDigest(expectedDigest, text);
    const hasSynopsisContext = originalDigest !== expectedDigest;
    const pairKey = fixtureEntryKey(ordinal, expectedDigest);
    const attempt = (this.#servedByKey.get(pairKey) ?? (ordinal > 0 ? this.#attemptsBefore.get(ordinal) ?? 0 : 0)) + 1;
    this.#servedByKey.set(pairKey, attempt);
    // The older key over the result bytes alone answers capture-less entries only (authored scripts): a captured entry is keyed by its
    // unit or its whole exchange, so one found under the result bytes is not its answer, whether this request's exchange is readable or not.
    const found = resolveFixtureEntry(this.#entries, ordinal, expectedDigest, attempt);
    const script = exchange !== null && scriptDigest !== null && this.#fixture.provenance === 'authored' ? resolveFixtureEntry(this.#entries, ordinal, scriptDigest, attempt) : undefined;
    const exact = (keyedByScript && found?.capture !== undefined ? undefined : found) ?? (script?.capture === undefined ? script : undefined);
    const stage = crossUnit !== null ? 'reduction' : drafting !== null ? 'writing-synthesis' : reflection !== null ? 'reflection' : null;
    const stageContractDigest = crossUnit !== null ? this.#crossUnitPromptContractDigest : drafting !== null ? this.#promptContractDigest : RUN_REPORT_REFLECTION_PROMPT_CONTRACT_DIGEST;
    const compatible = exact === undefined && !hasSynopsisContext && stage !== null && this.#sourceDigest !== null
      ? resolveReplayCompatibleFixtureEntry(this.#fixture, stage, fixtureReplayContentKey(this.#sourceDigest, this.#promptContractDigest, { stageContractDigest }), attempt)
      : undefined;
    const entry = this.#answering(exact ?? compatible);
    if (entry === undefined) {
      const label =!named && this.#resolveBy === 'content-digest' ? '内容摘要' : '请求摘要';
      const subject = crossUnit !== null ? '跨单元归纳'
        : synthesis !== null ? 'AI7 初评的全书综合'
        : report !== null ? '审稿意见的全书综合'
        : rewrite !== null ? '评语重写的全书综合'
        : drafting !== null ? '写作任务的全书综合'
        : sampling !== null ? `单元 ${sampling.unitOrdinal} 的保证抽样`
          : reflection !== null ? '运行反思'
            : `单元 ${ordinal}`;
      // The reflection's key is the Run's own accounting and nothing minted, so naming it here is
      // what lets a fixture author add the one missing entry without re-deriving anything.
      const key = reflection === null ? '' : `（账目摘要 ${reflection.accountingDigest}）`;
      yield failure(AI7_FAILURE_CODES.FIXTURE_MISMATCH, `夹具 ${this.#fixture.identity} 没有${subject}${key}在当前${label}下的对应响应。`);
      return;
    }
    const response = entry.response;
    switch (response.kind) {
      case 'tool-calls': {
        if (entry.capture === undefined && this.#fixture.provenance !== 'authored') {
          yield failure(AI7_FAILURE_CODES.FIXTURE_MISMATCH, '只接受显式编写的工具脚本。'); return;
        }
        const filled = response.calls.map((call) => substituteToolIdPlaceholders(substituteBlockPlaceholders(JSON.stringify(call.arguments), ownBlockIdsOf(text!)), exchange?.foreign ?? []));
        // A placeholder no carried exchange could fill is never handed to the product as if it were an identity.
        if (filled.some((args) => args.includes('{{tool-id:'))) { yield failure(AI7_FAILURE_CODES.FIXTURE_MISMATCH, '夹具响应的工具标识占位符没有对应的工具交换。'); return; }
        for (const [index, call] of response.calls.entries()) {
          const id = `fixture-${this.#served}-${index}` as CallId;
          const args = filled[index]!;
          yield { type: 'block-start', index, blockType: 'tool-call' };
          yield { type: 'tool-call-delta', index, id, name: call.name, argumentsDelta: args };
          yield { type: 'block-end', index, block: { type: 'tool-call', id, name: call.name, arguments: args } };
        }
        yield { type: 'usage', usage: response.usage };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      case 'unit-result': {
        // A sampling response names each finding by `{{ref:N}}` — the N-th finding its turn listed —
        // because the factual kind mints a `findingId` per import and a fixture cannot know one. A
        // reflection response needs no placeholder at all: it names no finding and no block, because
        // its request carried neither.
        const replay = reflection !== null || synthesis !== null || report !== null || rewrite !== null
          ? response.text
          : sampling !== null
            ? substituteAssuranceSamplingBlockPlaceholders(substituteAssuranceSamplingRefPlaceholders(response.text, parseAssuranceSamplingListedRefs(text!)), text!)
            : crossUnit === null
              ? substituteToolIdPlaceholders(substituteBlockPlaceholders(response.text, ownBlockIdsOf(text!)), exchange?.foreign ?? [])
              : substituteCrossUnitBlockPlaceholders(response.text, parseCrossUnitCitedBlocks(text!));
        if (replay.includes('{{tool-id:')) { yield failure(AI7_FAILURE_CODES.FIXTURE_MISMATCH, '夹具响应的工具标识占位符没有对应的工具交换。'); return; }
        // The lookup above never sees the echo: a request is keyed by what it says, and only the answer leaving here may be marked.
        const answer = this.#fixture.skillEcho === undefined ? replay : this.#fixture.skillEcho(options.messages.flatMap((message) => message.role === 'user' ? [messageText(message) ?? ''] : []), replay);
        if (answer === null) { yield failure(AI7_FAILURE_CODES.FIXTURE_MISMATCH, '请求携带的技能资料不在合成答复之内。'); return; }
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text: answer };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: answer } };
        yield { type: 'usage', usage: { inputTokens: response.usage.inputTokens, outputTokens: response.usage.outputTokens } };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }
      case 'answer-chunks':
        yield failure(AI7_FAILURE_CODES.FIXTURE_MISMATCH, '分段回答只答复编辑对话。');
        return;
      case 'adapter-failure':
        yield failure(response.code, response.message, response.status ?? undefined);
        return;
      case 'quota-exceeded':
        yield failure(this.#codes.QUOTA_EXCEEDED_CODE, response.message, response.status);
        return;
      case 'interrupted':
        yield failure(AI7_FAILURE_CODES.INTERRUPTED, response.message);
        return;
      // 结果待确认 (Issue #51, S16c): the request was sent and its answer never came back whole — a unit's, the reduction's, a
      // sample's or the reflection's alike.
      case 'outcome-unknown':
        yield failure(AI7_FAILURE_CODES.OUTCOME_UNKNOWN, response.message);
        return;
    }
  }
}
