import { canonicalJson, isRecord } from '../analysis/canonical.js';
import type { DeepSeekTransportResponse, DialogueStreamEvent, ProviderRouteProfile } from './deepseek-adapter.js';
import { conversationMessages, strictFunctionTools, systemPromptOf } from './family-payload.js';
import { effectiveModelReasoningEffort, type ProviderModelProfile } from './model-profile.js';
import { nativeErrorCode, nativeSource, nativeStrings, type NativeWebCall, type NativeWebCitation, type NativeWebSource, type NativeWebWire } from './native-web.js';
import { assistantToolCalls, familyReplayItems, messageText, toolResultOf, type AssembledModelPayload } from './payload.js';
import { sseFrames, streamFailure } from './stream-frames.js';

/** The methods the generateContent family appends to the model id it addresses in the path. */
const GENERATE_CONTENT_METHOD = ':generateContent' as const;
const STREAM_GENERATE_CONTENT_METHOD = ':streamGenerateContent?alt=sse' as const;
/** A model id that stands in a URL path segment as it is written; the shape that addresses one refuses anything else. */
const URL_ADDRESSABLE_MODEL_ID = /^[A-Za-z0-9._-]+$/u;
/**
 * The id AI7 gives a function call the service returned without one (Issue #1180): Gemini's `functionCall.id` is
 * optional, and the platform-tool session correlates by id. A call whose id carries this prefix was named by AI7, so its
 * `functionResponse` is sent by name alone; a provider-issued id is sent back as it came.
 */
export const GEMINI_SYNTHETIC_CALL_PREFIX = 'gemini-call-' as const;

/**
 * The Gemini generateContent family, from Google's published SDK contract read on 2026-09-08 — the source of record is
 * `googleapis/js-genai` `src/types.ts` at commit `3e1d923ef914812c1d209aa2e5461a717d03a081` (2026-08-31), with the method
 * and path from `https://ai.google.dev/api/generate-content` — and its function declarations and stream (Issue #1180).
 * The body is `{ systemInstruction?, contents, generationConfig?, tools? }`.
 *
 * The system prompt is the top-level `systemInstruction` with one text part and never a `contents` entry. `assistant` is
 * `model` here, mapped in this arm alone. `generationConfig` carries a declared cap and/or selected thinking level. The model id is
 * not in the body: this shape addresses it in the URL. Function tools travel as one `functionDeclarations` tool whose
 * schemas are the payload's JSON Schemas as `parametersJsonSchema`; structured output remains unsupported.
 * #1453 uses thinkingConfig.thinkingLevel and exact native thought signatures (official generate-content thinking
 * and thought-signatures guides, read 2026-11-14). It does not translate levels into older token-budget controls.
 * `nativeWeb` holds Google Search and URL context (official guides, read 2026-12-12). Beside functions the request must ask
 * for the server-side calls to be returned; the vendor combines the two only then.
 */
export function googleGenerateContentBody(profile: ProviderRouteProfile, model: ProviderModelProfile, payload: AssembledModelPayload, nativeWeb: ReadonlyArray<Readonly<Record<string, unknown>>> = []): string {
  if (model.capabilities.structuredOutput !== 'none') throw new Error('PROVIDER_STRUCTURED_OUTPUT_UNSUPPORTED');
  const effort = effectiveModelReasoningEffort(model, payload.reasoningEffort);
  const toolCalling = model.capabilities.toolCalling === 'function';
  if ((payload.tools ?? []).length > 0 && !toolCalling) throw new Error('PROVIDER_TOOL_CALLING_UNSUPPORTED');
  const tools = strictFunctionTools(payload, 64);
  const systemInstruction = systemPromptOf(payload);
  const budget = model.reasoning?.control === 'google-thinking-budget';
  const thinkingConfig = effort === null ? null : budget
    ? { thinkingBudget: /^\d+$/u.test(effort) ? Number(effort) : effort } : { thinkingLevel: effort };
  return canonicalJson({
    contents: toolCalling ? geminiConversation(payload, tools.map((tool) => tool.name)) : conversationMessages(payload).map((message) => ({
      role: message.role === 'assistant' ? 'model' : message.role,
      parts: [{ text: message.content }],
    })),
    ...(systemInstruction === null ? {} : { systemInstruction: { parts: [{ text: systemInstruction }] } }),
    ...(profile.maxOutputTokens === null && effort === null ? {} : { generationConfig: {
      ...(profile.maxOutputTokens === null ? {} : { maxOutputTokens: profile.maxOutputTokens }),
      ...(effort === null ? {} : { thinkingConfig: thinkingConfig }),
    } }),
    ...(tools.length + nativeWeb.length > 0 ? { tools: [...(tools.length === 0 ? [] : [{ functionDeclarations: tools.map(({ name, description, parameters }) =>
      ({ name, description, parametersJsonSchema: parameters })) }]), ...nativeWeb] } : {}),
    ...(tools.length > 0 && nativeWeb.length > 0 ? { toolConfig: { includeServerSideToolInvocations: true } } : {}),
  });
}

/**
 * The URL of one request on this shape: the route's `endpoint` is the models collection, and the method is appended to
 * the id — `:streamGenerateContent?alt=sse` for the streamed variant. A model id that cannot stand in a path segment
 * refuses rather than being escaped into one: percent encoding an id would send a request for a model nobody declared.
 */
export function googleGenerateContentUrl(profile: ProviderRouteProfile, model: ProviderModelProfile, stream: boolean): string {
  if (!URL_ADDRESSABLE_MODEL_ID.test(model.model)) throw new Error('PROVIDER_MODEL_ID_UNADDRESSABLE');
  return `${profile.endpoint}/${model.model}${stream ? STREAM_GENERATE_CONTENT_METHOD : GENERATE_CONTENT_METHOD}`;
}

/**
 * The conversation of a function-calling model: text turns as the text-only shape writes them, a call turn as one `model`
 * entry of its leading text and `functionCall` parts, and exactly the results of that batch, in order, as the next `user`
 * entry of `functionResponse` parts. Reasoning cannot travel back — Gemini's thought signatures are opaque — so a call
 * turn carrying any refuses, and an orphan or out-of-order result refuses as on the Messages shape.
 */
function geminiConversation(payload: AssembledModelPayload, offeredNames: ReadonlyArray<string>): Array<Record<string, unknown>> {
  const contents: Array<Record<string, unknown>> = [];
  for (let index = 0; index < payload.messages.length; index += 1) {
    const message = payload.messages[index]!;
    const replay = familyReplayItems(message, 'google-generate-content');
    const calls = assistantToolCalls(message);
    if (calls !== null) {
      if (calls.reasoning.length > 0 || message.content.some((block) => block.type === 'reasoning')) throw new Error('PROVIDER_REASONING_REPLAY_ABSENT');
      const parts: Array<Record<string, unknown>> = calls.text.length > 0 ? [{ text: calls.text }] : [];
      const pending = new Map<string, string>();
      for (const call of calls.calls) {
        let args: unknown;
        try { args = JSON.parse(call.arguments) as unknown; } catch { throw new Error('PROVIDER_TOOL_CALLS_INVALID'); }
        if (!isRecord(args) || !offeredNames.includes(call.name) || pending.has(call.id)) throw new Error('PROVIDER_TOOL_CALLS_INVALID');
        pending.set(call.id, call.name);
        parts.push({ functionCall: { name: call.name, args, ...(providerIssued(call.id) ? { id: call.id } : {}) } });
      }
      contents.push({ role: 'model', parts: replay ?? parts });
      const responses: Array<Record<string, unknown>> = [];
      while (pending.size > 0) {
        index += 1;
        const next = payload.messages[index];
        const result = next === undefined ? null : toolResultOf(next);
        const name = result === null ? undefined : pending.get(result.callId);
        if (result === null || name === undefined) throw new Error('PROVIDER_TOOL_CORRELATION_INVALID');
        pending.delete(result.callId);
        responses.push({ functionResponse: { name, response: result.isError ? { error: result.text } : { output: result.text },
          ...(providerIssued(result.callId) ? { id: result.callId } : {}) } });
      }
      contents.push({ role: 'user', parts: responses });
      continue;
    }
    if (message.source.kind === 'tool' || message.content.some((block) => block.type === 'tool-result')) throw new Error('PROVIDER_TOOL_CORRELATION_INVALID');
    const text = messageText(message);
    if (text === null) throw new Error('DEEPSEEK_REQUEST_NON_TEXT_CONTENT');
    if (message.role !== 'user' && message.role !== 'assistant') throw new Error('DEEPSEEK_REQUEST_ROLE_INVALID');
    contents.push({ role: message.role === 'assistant' ? 'model' : message.role, parts: replay ?? [{ text }] });
  }
  return contents;
}

/** Exact native part order and thoughtSignature bytes, including the signature on the first parallel call. */
export function geminiReplayItems(body: unknown, callIds: ReadonlySet<string>, callIdSeed: string): Record<string, unknown>[] | null {
  const candidate = isRecord(body) && Array.isArray(body.candidates) ? body.candidates[0] : null;
  if (!isRecord(candidate) || !isRecord(candidate.content) || !Array.isArray(candidate.content.parts)) return null;
  if (!candidate.content.parts.some((part) => isRecord(part) && (part.thought === true || part.thoughtSignature !== undefined || part.toolCall !== undefined))) return null;
  let ordinal = 0;
  return candidate.content.parts.filter(isRecord).filter((part) => {
    if (!isRecord(part.functionCall)) return true;
    const id = part.functionCall.id;
    ordinal += 1;
    return typeof id === 'string' ? callIds.has(id) : callIds.has(`${GEMINI_SYNTHETIC_CALL_PREFIX}${callIdSeed}-${ordinal}`);
  });
}

/** The reference spells response fields in camel case and the URL context guide prints them in snake case. */
const field = (record: Record<string, unknown>, camel: string, snake: string): unknown => record[camel] ?? record[snake];

/**
 * Read Google Search and URL context. Google ties sources to the answer and not to a search, gives each source as an address
 * of its own that redirects to the page, and measures citation ranges in UTF-8 bytes of one part. It documents no record of a
 * failed search: an answer without one was simply not grounded. Each page names its retrieval status, and only
 * `URL_RETRIEVAL_STATUS_SUCCESS` was read. The response states no billed search count.
 */
export function geminiNativeWeb(body: Record<string, unknown>): NativeWebWire {
  const candidate = Array.isArray(body.candidates) && isRecord(body.candidates[0]) ? body.candidates[0] : {};
  const parts: unknown[] = isRecord(candidate.content) && Array.isArray(candidate.content.parts) ? candidate.content.parts : [];
  const grounding = isRecord(candidate.groundingMetadata) ? candidate.groundingMetadata : {};
  const calls: NativeWebCall[] = [];
  const base: number[] = [];
  const results = new Map<unknown, Record<string, unknown>>();
  let text = '';
  for (const part of parts) {
    base.push(text.length);
    if (!isRecord(part)) continue;
    if (part.thought !== true && typeof part.text === 'string') text += part.text;
    if (isRecord(part.toolResponse)) results.set(part.toolResponse.id, isRecord(part.toolResponse.response) ? part.toolResponse.response : {});
  }
  // The server-side calls are visible only beside functions; otherwise the grounding record is the one sign of a search.
  const invoked = parts.filter(isRecord).map((part) => part.toolCall).filter(isRecord);
  for (const call of invoked.filter((item) => String(item.toolType).startsWith('GOOGLE_SEARCH'))) {
    calls.push({ id: typeof call.id === 'string' ? call.id : null, ability: 'search', action: 'search',
      queries: nativeStrings(isRecord(call.args) ? call.args.queries : null), address: null,
      outcome: results.has(call.id) ? { state: 'succeeded', sources: null } : { state: 'pending' } });
  }
  const queries = nativeStrings(grounding.webSearchQueries);
  const chunks = (Array.isArray(grounding.groundingChunks) ? grounding.groundingChunks : []).map((chunk: unknown): NativeWebSource | null =>
    isRecord(chunk) && isRecord(chunk.web) ? nativeSource(chunk.web.uri, chunk.web.title, 'provider-redirect') : null);
  const grounded = queries.length > 0 || chunks.some((chunk) => chunk !== null);
  if (calls.length === 0 && grounded) {
    calls.push({ id: null, ability: 'search', action: 'search', queries, address: null, outcome: { state: 'succeeded', sources: null } });
  }
  const metadata = field(candidate, 'urlContextMetadata', 'url_context_metadata');
  const pages = isRecord(metadata) ? field(metadata, 'urlMetadata', 'url_metadata') : invoked.filter((item) => item.toolType === 'URL_CONTEXT')
    .flatMap((item) => { const rows = field(results.get(item.id) ?? {}, 'urlMetadata', 'url_metadata'); return Array.isArray(rows) ? rows as unknown[] : []; });
  for (const page of (Array.isArray(pages) ? pages : []).filter(isRecord)) {
    const source = nativeSource(field(page, 'retrievedUrl', 'retrieved_url'), '');
    const status = field(page, 'urlRetrievalStatus', 'url_retrieval_status');
    calls.push({ id: null, ability: 'read', action: 'read', queries: [], address: source?.url ?? null,
      outcome: status === 'URL_RETRIEVAL_STATUS_SUCCESS' ? { state: 'succeeded', sources: source === null ? [] : [source] } : { state: 'failed', code: nativeErrorCode(status) } });
  }
  const citations = (Array.isArray(grounding.groundingSupports) ? grounding.groundingSupports : []).filter(isRecord).flatMap((support): NativeWebCitation[] => {
    const answer = isRecord(support.segment) ? segmentRange(parts, base, support.segment) : null;
    return (Array.isArray(support.groundingChunkIndices) ? support.groundingChunkIndices : []).flatMap((index: unknown) => {
      const source = typeof index === 'number' ? chunks[index] ?? null : null;
      return source === null ? [] : [{ source, answer }];
    });
  });
  const entry = isRecord(grounding.searchEntryPoint) ? grounding.searchEntryPoint.renderedContent : undefined;
  const html = typeof entry === 'string' ? entry : [...results.values()].map((result) => field(result, 'searchSuggestions', 'search_suggestions')).find((value) => typeof value === 'string');
  return { calls, citations, text, sources: chunks.filter((chunk) => chunk !== null), usage: { searches: null, reads: null, basis: 'not-reported' },
    searchSuggestions: typeof html === 'string' && html.length > 0 ? { state: 'provided', html } : grounded ? { state: 'missing' } : null };
}

/** One grounding segment, measured in UTF-8 bytes of one part, as a range of the answer; `null` when it is not where it says. */
function segmentRange(parts: ReadonlyArray<unknown>, base: ReadonlyArray<number>, segment: Record<string, unknown>): NativeWebCitation['answer'] {
  // An absent index or start is zero, which the wire leaves out.
  const index = segment.partIndex ?? 0;
  const from = segment.startIndex ?? 0;
  const part = typeof index === 'number' ? parts[index] : undefined;
  if (!isRecord(part) || part.thought === true || typeof part.text !== 'string' || typeof from !== 'number' || typeof segment.endIndex !== 'number' || from >= segment.endIndex) return null;
  const bytes = Buffer.from(part.text, 'utf8');
  const cited = bytes.subarray(from, segment.endIndex).toString('utf8');
  const start = bytes.subarray(0, from).toString('utf8').length;
  if (segment.endIndex > bytes.length || part.text.slice(start, start + cited.length) !== cited || (typeof segment.text === 'string' && segment.text !== cited)) return null;
  return { start: base[index as number]! + start, end: base[index as number]! + start + cited.length };
}

function providerIssued(callId: string): boolean {
  return !callId.startsWith(GEMINI_SYNTHETIC_CALL_PREFIX);
}

/**
 * Read the generateContent SSE wire (`alt=sse`): every frame is one partial response whose first candidate carries the
 * next parts, the last one its `finishReason`, and `usageMetadata` the running totals. Adjacent text parts of the same
 * kind merge, a thought part keeps its flag and never its text, and every other part — a function call, or a part
 * carrying a thought signature — is kept whole for the buffered reading to accept or refuse. The stream has no terminal
 * marker: only the end of the body after a finish reason proves a whole response. A frame carrying `error` is the
 * service's refusal after acceptance, read with the status it names.
 */
export async function* generateContentSseEvents(response: DeepSeekTransportResponse): AsyncIterable<DialogueStreamEvent> {
  const parts: Array<Record<string, unknown>> = [];
  let finishReason: unknown = null;
  let usageMetadata: unknown;
  let promptFeedback: unknown;
  let candidateSeen = false;
  try {
    for await (const { event, data } of sseFrames(response)) {
      if (event === 'ai7-buffered-response') { yield { kind: 'complete', response: JSON.parse(data) }; return; }
      let value: unknown;
      try { value = JSON.parse(data); } catch { continue; }
      if (!isRecord(value)) throw new Error('AI7_OUTCOME_UNKNOWN');
      if (isRecord(value.error)) {
        const status = Number.isSafeInteger(value.error.code) ? value.error.code as number : 500;
        yield { kind: 'error', status, body: { error: { status: value.error.status, message: value.error.message } } };
        return;
      }
      if (value.usageMetadata !== undefined) usageMetadata = value.usageMetadata;
      if (value.promptFeedback !== undefined) promptFeedback = value.promptFeedback;
      if (finishReason !== null) continue;
      if (!Array.isArray(value.candidates) || value.candidates.length === 0) continue;
      const candidate: unknown = value.candidates[0];
      if (!isRecord(candidate)) continue;
      candidateSeen = true;
      const incoming: unknown[] = isRecord(candidate.content) && Array.isArray(candidate.content.parts) ? candidate.content.parts : [];
      for (const part of incoming) {
        if (!isRecord(part)) throw new Error('AI7_OUTCOME_UNKNOWN');
        parts.push({ ...part });
        if (part.thought !== true && typeof part.text === 'string' && part.functionCall === undefined) {
          if (part.text.length > 0) yield { kind: 'text', text: part.text };
        }
      }
      if (candidate.finishReason !== undefined && candidate.finishReason !== null) finishReason = candidate.finishReason;
    }
  } catch (error) {
    throw streamFailure(error);
  }
  // A blocked prompt ends with prompt feedback and no candidate; it is as whole as the buffered body that says the same.
  if (finishReason === null && (candidateSeen || promptFeedback === undefined)) throw new Error('AI7_OUTCOME_UNKNOWN');
  yield { kind: 'complete', response: {
    candidates: candidateSeen ? [{ content: { role: 'model', parts }, finishReason }] : [],
    ...(usageMetadata === undefined ? {} : { usageMetadata }),
    ...(promptFeedback === undefined ? {} : { promptFeedback }),
  } };
}
