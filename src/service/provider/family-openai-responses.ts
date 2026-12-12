import { canonicalJson, isRecord } from '../analysis/canonical.js';
import type { DeepSeekTransportResponse, DialogueStreamEvent, ProviderRouteProfile } from './deepseek-adapter.js';
import { conversationMessages, functionToolOf, systemPromptOf } from './family-payload.js';
import { effectiveModelReasoningEffort, type ProviderModelProfile } from './model-profile.js';
import { codePointRange, nativeCount, nativeSearchOutcome, nativeSource, nativeStrings, type NativeWebCall, type NativeWebCitation, type NativeWebWire } from './native-web.js';
import { assistantToolCalls, familyReplayItems, messageText, toolResultOf, type AssembledModelPayload } from './payload.js';
import { sseFrames, streamFailure } from './stream-frames.js';

/**
 * The OpenAI Responses family: the text/function body, rechecked against the official function-calling guide and Create
 * Response reference on 2026-10-22 (Issue #1038), and its stream (Issue #1180):
 * https://developers.openai.com/api/docs/guides/function-calling
 * https://developers.openai.com/api/reference/resources/responses/methods/create
 * The stream reader reads that reference's streaming event names and nothing else; no route declares it until a live
 * item observes it. Flat functions explicitly retain non-strict schemas; call_id correlates calls and outputs.
 *
 * The system prompt is the top-level `instructions` and never an input item. `max_output_tokens` is optional here, so
 * the route's declaration decides: a number sends the field, `null` sends nothing, and no cap is invented.
 *
 * Selected effort uses `reasoning.effort` (#1453, official reasoning guide read 2026-11-14).
 * Native output items, including encrypted reasoning and message phase, stay in adapter-private replay state.
 * Structured output remains unsupported on this family.
 * `nativeWeb` holds OpenAI's own web search (official web search guide, read 2026-12-12). Its sources come back only when
 * `include` asks for them.
 */
export function openaiResponsesBody(profile: ProviderRouteProfile, model: ProviderModelProfile, payload: AssembledModelPayload, nativeWeb: ReadonlyArray<Readonly<Record<string, unknown>>> = []): string {
  if (model.capabilities.structuredOutput !== 'none') throw new Error('PROVIDER_STRUCTURED_OUTPUT_UNSUPPORTED');
  const effort = effectiveModelReasoningEffort(model, payload.reasoningEffort);
  const tools = payload.tools ?? [];
  const toolCalling = model.capabilities.toolCalling === 'function';
  if (tools.length > 0 && !toolCalling) throw new Error('PROVIDER_TOOL_CALLING_UNSUPPORTED');
  const instructions = systemPromptOf(payload);
  const include = [...(profile.statelessReasoning === true ? ['reasoning.encrypted_content'] : []), ...(nativeWeb.length > 0 ? ['web_search_call.action.sources'] : [])];
  return canonicalJson({
    model: model.model,
    ...(effort === null ? {} : { reasoning: { effort } }),
    ...(profile.statelessReasoning === true ? { store: false } : {}),
    ...(include.length > 0 ? { include } : {}),
    ...(instructions === null ? {} : { instructions }),
    input: toolCalling ? openaiResponsesConversation(payload) : conversationMessages(payload),
    ...(profile.maxOutputTokens === null ? {} : { max_output_tokens: profile.maxOutputTokens }),
    // Responses defaults can tighten the existing schemas; retain their non-strict semantics explicitly.
    ...(tools.length + nativeWeb.length > 0 ? { tools: [...tools.map((tool) => ({ type: 'function', ...functionToolOf(tool), strict: false })), ...nativeWeb] } : {}),
  });
}

/** The streamed variant: the same body with `stream` on; the completed response arrives whole in its terminal event. */
export function openaiResponsesStreamBody(body: string): string {
  return canonicalJson({ ...JSON.parse(body), stream: true });
}

/** Native replay precedes canonical text/function fallback; signed state is never invented from text. */
function openaiResponsesConversation(payload: AssembledModelPayload): Array<Record<string, unknown>> {
  const items: Array<Record<string, unknown>> = [];
  for (const message of payload.messages) {
    const replay = familyReplayItems(message, 'openai-responses');
    if (replay !== null) { items.push(...replay); continue; }
    const calls = assistantToolCalls(message);
    if (calls !== null) {
      if (message.content.some((block) => block.type === 'reasoning')) throw new Error('PROVIDER_REASONING_REPLAY_ABSENT');
      if (calls.text.length > 0) items.push({ role: 'assistant', content: calls.text });
      for (const call of calls.calls) {
        items.push({ type: 'function_call', call_id: call.id, name: call.name, arguments: call.arguments });
      }
      continue;
    }
    const result = toolResultOf(message);
    if (result !== null) {
      items.push({ type: 'function_call_output', call_id: result.callId, output: result.text });
      continue;
    }
    const text = messageText(message);
    if (text === null) throw new Error('DEEPSEEK_REQUEST_NON_TEXT_CONTENT');
    if (message.role !== 'user' && message.role !== 'assistant') throw new Error('DEEPSEEK_REQUEST_ROLE_INVALID');
    items.push({ role: message.role, content: text });
  }
  return items;
}

/** Stateless Responses replays complete output items, including encrypted reasoning and message phase, in native order. */
export function responsesReplayItems(body: unknown, callIds: ReadonlySet<string>): Record<string, unknown>[] | null {
  if (!isRecord(body) || !Array.isArray(body.output)) return null;
  if (!body.output.some((item) => isRecord(item) && (item.type === 'reasoning' || item.type === 'web_search_call' || item.phase !== undefined))) return null;
  return body.output.filter(isRecord).filter((item) => item.type === 'reasoning' || item.type === 'web_search_call' || item.type === 'message' && item.role === 'assistant' ||
    item.type === 'function_call' && typeof item.call_id === 'string' && callIds.has(item.call_id));
}

/**
 * Read OpenAI's own web search: one `web_search_call` item per action, its `status` the action's outcome, and the answer's
 * `url_citation` annotations. Opening a page and finding text in one are part of the search and are not billed as one.
 */
export function responsesNativeWeb(body: Record<string, unknown>): NativeWebWire {
  const calls: NativeWebCall[] = [];
  const citations: NativeWebCitation[] = [];
  let text = '';
  for (const item of (Array.isArray(body.output) ? body.output : []).filter(isRecord)) {
    if (item.type === 'web_search_call') {
      const action = isRecord(item.action) ? item.action : {};
      const kind = action.type === 'open_page' ? 'open-page' : action.type === 'find_in_page' ? 'find-in-page' : 'search';
      const page = nativeSource(action.url, '');
      calls.push({ id: typeof item.id === 'string' ? item.id : null, ability: 'search', action: kind,
        queries: Array.isArray(action.queries) ? nativeStrings(action.queries) : nativeStrings([action.query]), address: page?.url ?? null,
        outcome: item.status !== 'completed' ? { state: 'failed', code: item.status === 'failed' ? 'failed' : 'unfinished' }
          : kind === 'search' ? nativeSearchOutcome(action.sources) : { state: 'succeeded', sources: page === null ? [] : [page] } });
    }
    if (item.type !== 'message' || !Array.isArray(item.content)) continue;
    for (const part of item.content.filter(isRecord)) {
      if ((part.type !== 'output_text' && part.type !== 'text') || typeof part.text !== 'string') continue;
      for (const note of (Array.isArray(part.annotations) ? part.annotations : []).filter(isRecord)) {
        const source = note.type === 'url_citation' ? nativeSource(note.url, note.title) : null;
        if (source !== null) citations.push({ source, answer: codePointRange(part.text, note.start_index, note.end_index, text.length) });
      }
      text += part.text;
    }
  }
  const billed = isRecord(body.tool_usage) && isRecord(body.tool_usage.web_search) ? nativeCount(body.tool_usage.web_search.num_requests) : null;
  return { calls, citations, text, usage: billed !== null ? { searches: billed, reads: null, basis: 'provider-reported' }
    : { searches: calls.filter((call) => call.action === 'search').length, reads: null, basis: 'counted-calls' } };
}

/** The HTTP status a Responses error code stands for, so an in-stream failure classifies as the same refusal would. */
function responsesErrorStatus(code: unknown): number {
  if (code === 'rate_limit_exceeded' || code === 'insufficient_quota') return 429;
  if (code === 'context_length_exceeded') return 400;
  return 500;
}

/**
 * Read the Responses SSE wire. Text arrives as `response.output_text.delta`; the whole response — output items and usage,
 * exactly the buffered body — arrives in `response.completed` (or `response.incomplete`), which alone proves a whole
 * response. Its final text supersedes streamed deltas, with a mismatch recorded. `response.failed` and `error` are the service's
 * refusal after acceptance, read as an error with the status its code stands for. Reasoning deltas are never read.
 */
export async function* responsesSseEvents(response: DeepSeekTransportResponse): AsyncIterable<DialogueStreamEvent> {
  let streamed = '';
  try {
    for await (const { event, data } of sseFrames(response)) {
      if (event === 'ai7-buffered-response') { yield { kind: 'complete', response: JSON.parse(data) }; return; }
      let value: unknown;
      try { value = JSON.parse(data); } catch { continue; }
      if (!isRecord(value) || typeof value.type !== 'string') continue;
      if (value.type === 'response.output_text.delta') {
        if (typeof value.delta !== 'string') throw new Error('AI7_OUTCOME_UNKNOWN');
        if (value.delta.length === 0) continue;
        streamed += value.delta;
        yield { kind: 'text', text: value.delta };
        continue;
      }
      if (value.type === 'error') {
        yield { kind: 'error', status: responsesErrorStatus(value.code), body: { error: { code: value.code, message: value.message } } };
        return;
      }
      if (value.type === 'response.failed') {
        const error = isRecord(value.response) && isRecord(value.response.error) ? value.response.error : {};
        yield { kind: 'error', status: responsesErrorStatus(error.code), body: { error: { code: error.code, message: error.message } } };
        return;
      }
      if (value.type === 'response.completed' || value.type === 'response.incomplete') {
        if (!isRecord(value.response)) continue;
        if (!Array.isArray(value.response.output) && typeof value.response.output_text !== 'string') value.response = { ...value.response, output_text: streamed };
        const final = value.response as Record<string, unknown>;
        const finalText = typeof final.output_text === 'string' ? final.output_text : (final.output as unknown[]).filter(isRecord)
          .flatMap((item) => Array.isArray(item.content) ? item.content : []).filter(isRecord)
          .filter((part) => part.type === 'output_text' && typeof part.text === 'string').map((part) => part.text).join('');
        if (finalText !== streamed) value.response = { ...final, ai7StreamTextMismatch: true };
        // The completed body is authoritative, even when a gateway revises its deltas.
        yield { kind: 'complete', response: value.response };
        return;
      }
      // Every other event — created, in_progress, item and part boundaries, argument and reasoning deltas — carries
      // nothing the completed response does not carry whole.
    }
  } catch (error) {
    throw streamFailure(error);
  }
  throw new Error('AI7_OUTCOME_UNKNOWN');
}
