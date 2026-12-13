import type { ModelServiceRouteId } from '../../src/shared/protocol/model-service.js';

/**
 * The wire of each route whose model has its own web tools (ADR 0110, #1771), read and written the way the vendors document
 * it. Every answer is synthetic, no address is opened and no provider is called.
 */
export type NativeRoute = Extract<ModelServiceRouteId, 'openai-platform' | 'anthropic-claude' | 'google-gemini' | 'deepseek-open-platform' | 'opencode-go'>;
type Json = Record<string, unknown>;

export interface WireRequest {
  readonly system: string;
  /** The last message of the user's own words, the results of functions left out. */
  readonly user: string;
  readonly functions: readonly string[];
  /** The provider's own tools the request names. */
  readonly native: readonly string[];
  /** The request continues a turn the provider paused: its last message is the model's own. */
  readonly continues: boolean;
  readonly functionResults: number;
}

/** What one answer reports about the provider's own search; `none` answers without calling it. */
export type NativeOutcome = 'found' | 'empty' | 'failed' | 'none';
export interface WireAnswer {
  readonly text?: string;
  readonly call?: { readonly id: string; readonly name: string; readonly arguments: Json };
  readonly native?: NativeOutcome;
  readonly page?: string;
  readonly paused?: boolean;
  /** Google's Search Suggestions, when not the ordinary synthetic ones. */
  readonly suggestions?: string;
}
/** Every answer of these transports costs the same, so a whole Run's tokens are its requests times this. */
export const WIRE_USAGE = { input: 40, output: 20 } as const;

const textOf = (content: unknown): string => typeof content === 'string' ? content
  : Array.isArray(content) ? (content as Json[]).map((part) => typeof part.text === 'string' ? part.text : '').join('') : '';

export function readWire(route: NativeRoute, body: Json): WireRequest {
  const tools = (body.tools ?? []) as Json[];
  if (route === 'google-gemini') {
    const contents = body.contents as Array<{ role: string; parts: Json[] }>;
    return { system: textOf((body.systemInstruction as { parts: Json[] }).parts), user: textOf(contents.findLast((entry) => entry.role === 'user' && entry.parts.some((part) => 'text' in part))!.parts),
      functions: tools.flatMap((tool) => ((tool.functionDeclarations ?? []) as Json[]).map((entry) => String(entry.name))),
      native: tools.flatMap((tool) => Object.keys(tool).filter((key) => key !== 'functionDeclarations')),
      continues: contents.at(-1)!.role === 'model', functionResults: contents.flatMap((entry) => entry.parts).filter((part) => 'functionResponse' in part).length };
  }
  if (route === 'openai-platform') {
    const input = body.input as Json[];
    return { system: String(body.instructions ?? textOf(input.find((entry) => entry.role === 'system' || entry.role === 'developer')?.content)),
      user: textOf(input.findLast((entry) => entry.role === 'user')!.content),
      functions: tools.filter((tool) => tool.type === 'function').map((tool) => String(tool.name)), native: tools.filter((tool) => tool.type !== 'function').map((tool) => String(tool.type)),
      continues: false, functionResults: input.filter((entry) => entry.type === 'function_call_output').length };
  }
  const messages = body.messages as Array<{ role: string; content: unknown }>;
  if (route === 'anthropic-claude') {
    const blocks = messages.flatMap((entry) => Array.isArray(entry.content) ? entry.content as Json[] : []);
    return { system: textOf(body.system), user: textOf(messages.findLast((entry) => entry.role === 'user' && textOf(entry.content) !== '')!.content),
      functions: tools.filter((tool) => 'input_schema' in tool).map((tool) => String(tool.name)), native: tools.filter((tool) => !('input_schema' in tool)).map((tool) => String(tool.name)),
      continues: messages.at(-1)!.role === 'assistant', functionResults: blocks.filter((block) => block.type === 'tool_result').length };
  }
  return { system: textOf(messages[0]!.content), user: textOf(messages.findLast((entry) => entry.role === 'user')!.content),
    functions: tools.filter((tool) => tool.type === 'function').map((tool) => String((tool.function as Json).name)), native: tools.filter((tool) => tool.type !== 'function').map((tool) => String(tool.type)),
    continues: false, functionResults: messages.filter((entry) => entry.role === 'tool').length };
}

export function answerWire(route: NativeRoute, model: string, { text = '', call, native = 'none', page = '', paused = false, suggestions = '<div>合成建议</div>' }: WireAnswer): Response {
  const { input, output } = WIRE_USAGE;
  const searches = native === 'none' ? 0 : 1;
  if (route === 'openai-platform') return Response.json({ model, status: 'completed', output: [
    ...(native === 'none' ? [] : [{ type: 'web_search_call', id: 'ws_1', status: native === 'failed' ? 'failed' : 'completed', action: { type: 'search', query: '合成查询', ...(native === 'failed' ? {} : { sources: native === 'empty' ? [] : [{ type: 'url', url: page }] }) } }]),
    ...(call === undefined ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations: native === 'found' ? [{ type: 'url_citation', url: page, title: '合成页面', start_index: 0, end_index: 1 }] : [] }] }]
      : [{ type: 'function_call', id: `fc_${call.id}`, call_id: call.id, name: call.name, arguments: JSON.stringify(call.arguments) }]),
  ], usage: { input_tokens: input, output_tokens: output }, tool_usage: { web_search: { num_requests: searches } } });
  if (route === 'anthropic-claude') {
    const asked = { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: '合成查询' } };
    return Response.json({ model, role: 'assistant', stop_reason: paused ? 'pause_turn' : call === undefined ? 'end_turn' : 'tool_use', content: paused ? [asked] : [
      ...(native === 'none' ? [] : [asked, { type: 'web_search_tool_result', tool_use_id: 's1', content: native === 'failed' ? { type: 'web_search_tool_result_error', error_code: 'unavailable' }
        : native === 'empty' ? [] : [{ type: 'web_search_result', url: page, title: '合成页面', encrypted_content: 'ENCRYPTED' }] }]),
      ...(call === undefined ? [{ type: 'text', text, ...(native === 'found' ? { citations: [{ type: 'web_search_result_location', url: page, title: '合成页面', cited_text: 'CITED', encrypted_index: 'ENCRYPTED' }] } : {}) }]
        : [{ type: 'tool_use', id: call.id, name: call.name, input: call.arguments }]),
    ], usage: { input_tokens: input, output_tokens: output, server_tool_use: { web_search_requests: paused ? 1 : searches, web_fetch_requests: 0 } } });
  }
  if (route === 'google-gemini') return Response.json({ modelVersion: model, candidates: [{ finishReason: 'STOP',
    content: { role: 'model', parts: call === undefined ? [{ text }] : [{ functionCall: { id: call.id, name: call.name, args: call.arguments } }] },
    ...(native === 'none' ? {} : { groundingMetadata: { webSearchQueries: ['合成查询'], groundingChunks: native === 'found' ? [{ web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/synthetic', title: 'museum.example.org' } }] : [],
      searchEntryPoint: { renderedContent: suggestions } } }),
    ...(native === 'found' ? { urlContextMetadata: { urlMetadata: [{ retrievedUrl: page, urlRetrievalStatus: 'URL_RETRIEVAL_STATUS_SUCCESS' }] } } : {}) }],
  usageMetadata: { promptTokenCount: input, candidatesTokenCount: output, totalTokenCount: input + output } });
  return Response.json({ model, choices: [{ finish_reason: call === undefined ? 'stop' : 'tool_calls', message: { role: 'assistant', reasoning_content: '合成推理通道。',
    content: call === undefined ? text : null, ...(call === undefined ? {} : { tool_calls: [{ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] }),
    ...(native === 'none' ? {} : { server_tool_calls: [{ calls: [{ id: 'd1', type: 'deepseek_web_search', action: { type: 'search', queries: ['合成查询'] }, ...(native === 'failed' ? { status: 'failed', error: { code: 'unavailable' } }
      : { status: 'completed', sources: native === 'empty' ? [] : [{ url: page, title: '合成页面' }] }) }] }],
    ...(native === 'found' ? { annotations: [{ type: 'url_citation', url_citation: { url: page, title: '合成页面', start_index: 0, end_index: 1 } }] } : {}) }) } }],
  usage: { prompt_tokens: input, completion_tokens: output, server_tool_use: { tool_search: searches, tool_fetch: 0 } } });
}
