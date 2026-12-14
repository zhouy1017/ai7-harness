import { MAX_FRAME_BYTES } from '../shared/protocol.js';
import { SEARCH_SUGGESTIONS_NOT_SHOWN, type SearchSuggestionsOperations } from '../shared/protocol/search-suggestions.js';
import { AnalysisError } from './analysis/canonical.js';
import { searchSuggestionsMarkup } from './analysis/native-web-source.js';
import type { NativeWebSwitchHost } from './native-web-switch.js';
import { StoreError } from './store-records.js';

/** Half a frame once written as JSON. Markup beyond it is refused whole: a part of it would be another picture. */
const MAX_MARKUP_BYTES = MAX_FRAME_BYTES / 2;

/** Google's Search Suggestions of one sealed step (ADR 0110, Issue #1771). A read for the main process; nothing is kept of it. */
export function inspectSearchSuggestions(host: Pick<NativeWebSwitchHost, 'authority'>, identity: SearchSuggestionsOperations['inspectSearchSuggestions']['input']): SearchSuggestionsOperations['inspectSearchSuggestions']['output'] {
  let html: string;
  try { html = searchSuggestionsMarkup(host.authority, identity); } catch (error) {
    if (error instanceof AnalysisError) throw new StoreError(error.code, error.message);
    throw error;
  }
  if (Buffer.byteLength(JSON.stringify(html), 'utf8') > MAX_MARKUP_BYTES) throw new StoreError('AI7_SUGGESTIONS_NOT_SHOWN', SEARCH_SUGGESTIONS_NOT_SHOWN);
  return { html };
}
